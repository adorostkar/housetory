import { ChevronRight, Focus } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";

import type { BulkSelection } from "@/components/bulk-item-selection";
import { ItemCard, ItemRow, ItemRowCheckbox, ItemRowThumbnail, TakenOutLabels, leaveList } from "@/components/item-card";
import { itemLocationPath, useItemPathScope } from "@/components/item-location-path";
import { LocationIcon, roomIcon } from "@/components/room-card";
import { Button } from "@/components/ui/button";
import type { ItemsView } from "@/components/view-toggle";
import { itemHref, type ItemOrigin } from "@/lib/navigation";
import type { useItemContents } from "@/lib/queries";
import { mergeRecentItems, type RecentItemsMap } from "@/lib/recent-items";
import type { ItemListEntry, LocationBrief, Room, StorageLocation } from "@/lib/types";
import { cn, locationLabel, roomPath } from "@/lib/utils";

interface Branch {
  key: string;
  place: Room | StorageLocation | LocationBrief;
  owner?: ItemListEntry;
  children?: Level;
  pending?: boolean;
  retry?: () => void;
}

type Level = Array<ItemListEntry | Branch>;

export function useInventoryExpansion(key: string) {
  const [expanded, setExpanded] = useState(() => {
    try {
      const saved: unknown = JSON.parse(sessionStorage.getItem(key) ?? "[]");
      if (Array.isArray(saved)) return new Set(saved.filter((id): id is string => typeof id === "string"));
    } catch {
      // This tab may not allow storage.
    }
    return new Set<string>();
  });
  const toggle = (id: string) => {
    const next = new Set(expanded);
    if (!next.delete(id)) next.add(id);
    setExpanded(next);
    try {
      sessionStorage.setItem(key, JSON.stringify([...next]));
    } catch {
      // Keep the open branches in memory when storage is unavailable.
    }
  };
  return { expanded, toggle };
}

export function roomInventory(
  roomId: string,
  locationId: string | null,
  rooms: Room[],
  locations: StorageLocation[],
  items: ItemListEntry[],
  expanded: Set<string>,
  flat: boolean,
) {
  if (flat) return { root: items, visible: items };

  const levels = new Map<string, Level>();
  const level = (key: string): Level => {
    const existing = levels.get(key);
    if (existing) return existing;
    const created: Level = [];
    levels.set(key, created);
    return created;
  };
  const parentKey = (room: string, location?: string | null) =>
    location ? `place:${location}` : `room:${room}`;
  const owned = new Map<string, StorageLocation>();
  for (const place of locations) {
    if (place.owner_item) owned.set(place.owner_item.id, place);
  }
  // Substitute the expandable place at the owning item's position in the sorted list.
  for (const item of items) {
    const place = owned.get(item.id);
    if (place) {
      level(parentKey(place.room_id, place.parent_id)).push({
        key: `place:${place.id}`, place, owner: item,
      });
      owned.delete(item.id);
    } else if (item.location) {
      level(`place:${item.location.id}`).push(item);
    } else if (item.room) {
      level(`room:${item.room.id}`).push(item);
    }
  }
  for (const room of rooms) {
    if (!room.parent_id) continue;
    level(`room:${room.parent_id}`).push({ key: `room:${room.id}`, place: room });
  }
  for (const place of locations) {
    if (place.owner_item && !owned.has(place.owner_item.id)) continue;
    level(parentKey(place.room_id, place.parent_id)).push({ key: `place:${place.id}`, place });
  }

  const visible: ItemListEntry[] = [];
  const visit = (key: string): Level => {
    const current = level(key);
    for (const entry of current) {
      if ("place" in entry) {
        if (entry.owner) visible.push(entry.owner);
        if (expanded.has(entry.key)) entry.children = visit(entry.key);
      } else {
        visible.push(entry);
      }
    }
    return current;
  };
  return { root: visit(parentKey(roomId, locationId)), visible };
}

// Expansion keys include the owner chain so a closed parent doesn't fetch its open descendants.
export function openOwners(roots: ItemListEntry[], expanded: Set<string>) {
  const loaded = new Set(roots.filter((item) => item.owned_location).map((item) => item.id));
  const owners = new Set<string>();
  for (const key of expanded) {
    const chain = key.split("/");
    if (!loaded.has(chain[0]!)) continue;
    if (chain.every((_, index) => expanded.has(chain.slice(0, index + 1).join("/")))) {
      owners.add(chain[chain.length - 1]!);
    }
  }
  return [...owners];
}

export function itemInventory(
  items: ItemListEntry[],
  contents: ReturnType<typeof useItemContents>,
  openedAt: RecentItemsMap,
) {
  const visible: ItemListEntry[] = [];
  const seen = new Set<string>();
  let pending = false;
  function visit(entries: ItemListEntry[], prefix = ""): Level {
    const level: Level = [];
    for (const item of entries) {
      // Independently refreshed pages may briefly disagree after an item moves.
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      visible.push(item);
      if (!item.owned_location) {
        level.push(item);
        continue;
      }
      const branch: Branch = { key: prefix + item.id, place: item.owned_location, owner: item };
      level.push(branch);
      const query = contents.get(item.id);
      if (query) {
        if (query.isPending) {
          pending = true;
          branch.pending = true;
        } else if (query.isError) {
          branch.retry = () => void query.refetch();
        } else {
          const children = query.data;
          branch.children = visit(mergeRecentItems(children, children, openedAt, false), `${branch.key}/`);
        }
      }
    }
    return level;
  }
  const root = visit(items);
  return { root, visible, pending };
}

export function InventoryTree({
  root, rooms = [], locations = [], origin, view, selection, toggle, mode,
}: {
  root: Level;
  rooms?: Room[];
  locations?: StorageLocation[];
  origin: ItemOrigin | null;
  view: ItemsView;
  selection: BulkSelection;
  toggle: (key: string) => void;
  mode: "items" | "room" | "search" | "focused";
}) {
  const Item = view === "grid" ? ItemCard : ItemRow;
  const scope = useItemPathScope();
  function placesFor(item: ItemListEntry, parent?: string) {
    const path = item.location_path.length ? item.location_path : item.location ? [item.location] : [];
    // The tree already names the owner. Keep the room and any plain places inside it.
    return parent ? path.slice(path.findIndex((place) => place.id === parent) + 1) : path;
  }
  function searchPath(item: ItemListEntry) {
    const roomId = item.room?.id ?? locations.find((place) => place.id === item.location?.id)?.room_id;
    return [
      ...roomPath(rooms, roomId ?? "").map((room) => room.name),
      ...placesFor(item).map(locationLabel),
    ].join(" / ");
  }

  function renderLevel(level: Level, depth: number, parent?: string) {
    return (
      <div className={cn(
        "min-w-0",
        view === "grid"
          ? "grid grid-cols-[repeat(auto-fill,minmax(min(100%,8.5rem),1fr))] gap-3 py-2 sm:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))]"
          : "divide-y divide-border/60",
        depth > 0 && depth <= 5 && "ml-3 border-l border-border pl-1 sm:ml-5 sm:pl-2",
      )}>
        {!level.length && (
          <p className="col-span-full px-4 py-3 text-xs text-muted-foreground">Nothing here yet.</p>
        )}
        {level.map((entry) => {
          if (!("place" in entry)) {
            return (
              <Item
                key={entry.id}
                item={entry}
                origin={origin}
                selection={selection.itemSelection(entry)}
                pathLabel={mode === "search" ? searchPath(entry) : undefined}
                inTree={mode === "room"}
                places={mode === "items" ? placesFor(entry, parent) : undefined}
              />
            );
          }
          const { key, place, owner, children, pending, retry } = entry;
          const location = "kind" in place ? place : null;
          const Icon = roomIcon(place.name);
          const name = owner?.name ?? place.name;
          const checkbox = owner && selection.itemSelection(owner);
          const path = mode === "items" && owner
            ? itemLocationPath(owner, scope, placesFor(owner, parent))
            : null;
          const open = Boolean(children || pending || retry);
          return (
            <div key={key} className="col-span-full min-w-0">
              <div className={cn("flex min-w-0 items-center rounded-xl", checkbox?.selected && "bg-sage-soft/45")}>
                {owner && checkbox && <ItemRowCheckbox item={owner} selection={checkbox} />}
                <button
                  type="button"
                  className={cn(
                    "flex min-h-12 min-w-0 flex-1 items-center gap-2 rounded-xl px-2 py-2 text-left text-sm font-medium hover:bg-secondary/60 focus-visible:outline-ring",
                    owner && "flex-wrap",
                  )}
                  aria-expanded={open}
                  onClick={() => toggle(key)}
                >
                  <ChevronRight className={cn("size-4 shrink-0", open && "rotate-90")} />
                  {owner ? (
                    <ItemRowThumbnail
                      item={owner}
                      decorative
                      className={view === "grid" ? "size-14 sm:size-20" : "size-12"}
                    />
                  ) : location ? (
                    <LocationIcon kind={location.kind} className="size-4 shrink-0 text-muted-foreground" />
                  ) : (
                    <Icon className="size-4 shrink-0 text-muted-foreground" />
                  )}
                  <span className={cn("min-w-0 [overflow-wrap:anywhere]", owner && "grow basis-20")}>
                    {name}
                    {location?.identifier && location.identifier !== name && (
                      <span className="ml-2 text-2xs font-normal text-muted-foreground">{location.identifier}</span>
                    )}
                    {owner && !owner.primary_photo && owner.representative_image && (
                      <span className="block text-2xs font-normal text-muted-foreground">{owner.representative_image.label}</span>
                    )}
                    {owner && <TakenOutLabels item={owner} />}
                    {Boolean(owner?.on_loan_quantity) && (
                      <span className="mt-1 block text-xs text-brass">On loan</span>
                    )}
                    {path && (
                      <span className="mt-0.5 block text-2xs font-normal text-muted-foreground" title={path.full}>
                        {path.short || "No location"}
                      </span>
                    )}
                  </span>
                </button>
                {owner && (
                  <Button asChild size="sm" variant="ghost" className="px-2">
                    <Link
                      to={itemHref(owner.id, origin, owner.household?.id)}
                      onClick={() => leaveList(origin)}
                      aria-label={`Details for ${name}`}
                    >
                      Details
                    </Link>
                  </Button>
                )}
                {mode !== "items" && "room_id" in place ? (
                  <Button asChild size="icon-sm" variant="ghost" className="shrink-0 text-muted-foreground">
                    <Link
                      to={`/rooms/${place.room_id}?location_id=${place.id}`}
                      aria-label={`Show only ${name}`}
                      title={`Show only ${name}`}
                    >
                      <Focus />
                    </Link>
                  </Button>
                ) : !location && (
                  <Button asChild size="sm" variant="ghost" className="px-3">
                    <Link to={`/rooms/${place.id}`} aria-label={`Open ${name}`}>Open</Link>
                  </Button>
                )}
              </div>
              {pending && <p role="status" className="px-6 py-3 text-xs">Loading contents…</p>}
              {retry && (
                <div role="alert" className="px-6 text-xs">
                  Couldn't load contents. <Button variant="ghost" onClick={retry}>Try again</Button>
                </div>
              )}
              {children && renderLevel(children, depth + 1, place.id)}
            </div>
          );
        })}
      </div>
    );
  }
  return <div className={cn((mode !== "items" || view === "list") && "surface p-1")}>{renderLevel(root, 0)}</div>;
}
