import { ChevronRight, Focus } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";

import type { BulkSelection } from "@/components/bulk-item-selection";
import { ItemCard, ItemRow, ItemRowCheckbox, TakenOutLabels, leaveList } from "@/components/item-card";
import { LocationIcon, roomIcon } from "@/components/room-card";
import { Button } from "@/components/ui/button";
import type { ItemsView } from "@/components/view-toggle";
import { itemHref, type ItemOrigin } from "@/lib/navigation";
import type { ItemListEntry, Room, StorageLocation } from "@/lib/types";
import { cn, locationLabel, roomPath } from "@/lib/utils";

interface Branch {
  key: string;
  place: Room | StorageLocation;
  owner?: ItemListEntry;
  children?: Level;
}

type Level = Array<ItemListEntry | Branch>;

export function useRoomExpansion(roomId: string) {
  const key = `housetory:room-expanded:${roomId}`;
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

export function RoomInventory({
  root, rooms, locations, origin, view, selection, toggle, search, focused,
}: {
  root: Level;
  rooms: Room[];
  locations: StorageLocation[];
  origin: ItemOrigin | null;
  view: ItemsView;
  selection: BulkSelection;
  toggle: (key: string) => void;
  search: boolean;
  focused: boolean;
}) {
  const Item = view === "grid" ? ItemCard : ItemRow;
  function searchPath(item: ItemListEntry) {
    const roomId = item.room?.id ?? locations.find((place) => place.id === item.location?.id)?.room_id;
    const places = item.location_path.length ? item.location_path : item.location ? [item.location] : [];
    return [
      ...roomPath(rooms, roomId ?? "").map((room) => room.name),
      ...places.map(locationLabel),
    ].join(" / ");
  }

  function renderLevel(level: Level, depth: number) {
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
                pathLabel={search ? searchPath(entry) : undefined}
                inTree={!search && !focused}
              />
            );
          }
          const { key, place, owner, children } = entry;
          const location = "room_id" in place ? place : null;
          const Icon = roomIcon(place.name);
          const name = owner?.name ?? place.name;
          const checkbox = owner && selection.itemSelection(owner);
          return (
            <div key={key} className="col-span-full min-w-0">
              <div className={cn("flex min-w-0 items-center rounded-xl", checkbox?.selected && "bg-sage-soft/45")}>
                {owner && checkbox && <ItemRowCheckbox item={owner} selection={checkbox} />}
                <button
                  type="button"
                  className="flex min-h-12 min-w-0 flex-1 items-center gap-2 rounded-xl px-2 py-2 text-left text-sm font-medium hover:bg-secondary/60 focus-visible:outline-ring"
                  aria-expanded={Boolean(children)}
                  onClick={() => toggle(key)}
                >
                  <ChevronRight className={cn("size-4 shrink-0", children && "rotate-90")} />
                  {location
                    ? <LocationIcon kind={location.kind} className="size-4 shrink-0 text-muted-foreground" />
                    : <Icon className="size-4 shrink-0 text-muted-foreground" />}
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {name}
                    {location?.identifier && location.identifier !== name && (
                      <span className="ml-2 text-2xs font-normal text-muted-foreground">{location.identifier}</span>
                    )}
                    {owner && <TakenOutLabels item={owner} />}
                    {Boolean(owner?.on_loan_quantity) && (
                      <span className="mt-1 block text-xs text-brass">On loan</span>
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
                {location ? (
                  <Button asChild size="icon-sm" variant="ghost" className="shrink-0 text-muted-foreground">
                    <Link
                      to={`/rooms/${location.room_id}?location_id=${location.id}`}
                      aria-label={`Show only ${name}`}
                      title={`Show only ${name}`}
                    >
                      <Focus />
                    </Link>
                  </Button>
                ) : (
                  <Button asChild size="sm" variant="ghost" className="px-3">
                    <Link to={`/rooms/${place.id}`} aria-label={`Open ${name}`}>Open</Link>
                  </Button>
                )}
              </div>
              {children && renderLevel(children, depth + 1)}
            </div>
          );
        })}
      </div>
    );
  }
  return <div className="surface p-1">{renderLevel(root, 0)}</div>;
}
