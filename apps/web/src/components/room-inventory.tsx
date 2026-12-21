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

interface Level {
  items: ItemListEntry[];
  branches: Branch[];
}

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
  if (flat) return { root: { items, branches: [] }, visible: items };

  const levels = new Map<string, Level>();
  const level = (key: string): Level => {
    const existing = levels.get(key);
    if (existing) return existing;
    const created = { items: [], branches: [] };
    levels.set(key, created);
    return created;
  };
  const parentKey = (room: string, location?: string | null) =>
    location ? `place:${location}` : `room:${room}`;
  const remaining = new Map(items.map((item) => [item.id, item]));
  for (const room of rooms) {
    if (!room.parent_id) continue;
    level(`room:${room.parent_id}`).branches.push({ key: `room:${room.id}`, place: room });
  }
  for (const place of locations) {
    const owner = place.owner_item ? remaining.get(place.owner_item.id) : undefined;
    if (owner) remaining.delete(owner.id);
    level(parentKey(place.room_id, place.parent_id)).branches.push({
      key: `place:${place.id}`, place, owner,
    });
  }
  // Only items without a linked storage branch still need a row of their own.
  for (const item of remaining.values()) {
    if (item.location) level(`place:${item.location.id}`).items.push(item);
    else if (item.room) level(`room:${item.room.id}`).items.push(item);
  }

  const visible: ItemListEntry[] = [];
  const visit = (key: string): Level => {
    const current = level(key);
    visible.push(...current.items);
    for (const branch of current.branches) {
      if (branch.owner) visible.push(branch.owner);
      if (expanded.has(branch.key)) branch.children = visit(branch.key);
    }
    return current;
  };
  return { root: visit(parentKey(roomId, locationId)), visible };
}

export function RoomInventory({
  root, rooms, locations, origin, view, selection, toggle, search,
}: {
  root: Level;
  rooms: Room[];
  locations: StorageLocation[];
  origin: ItemOrigin | null;
  view: ItemsView;
  selection: BulkSelection;
  toggle: (key: string) => void;
  search: boolean;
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
      <div className={cn("min-w-0 divide-y divide-border/60", depth > 0 && depth <= 5 && "ml-3 border-l border-border pl-1 sm:ml-5 sm:pl-2")}>
        {!level.items.length && !level.branches.length && (
          <p className="px-4 py-3 text-xs text-muted-foreground">Nothing here yet.</p>
        )}
        {level.items.length > 0 && (
          <div className={view === "grid"
            ? "grid grid-cols-[repeat(auto-fill,minmax(min(100%,8.5rem),1fr))] gap-3 p-2 sm:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))]"
            : "divide-y divide-border/60"}
          >
            {level.items.map((item) => (
              <Item
                key={item.id}
                item={item}
                origin={origin}
                selection={selection.itemSelection(item)}
                pathLabel={search ? searchPath(item) : ""}
              />
            ))}
          </div>
        )}
        {level.branches.map(({ key, place, owner, children }) => {
          const location = "room_id" in place ? place : null;
          const Icon = roomIcon(place.name);
          const name = owner?.name ?? place.name;
          const checkbox = owner && selection.itemSelection(owner);
          return (
            <div key={key}>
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
