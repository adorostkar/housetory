# Scoped place management

Room, storage-place and container item lists reuse the Items-tab bulk selection
and action workflow. The same item rows and cards, checkboxes (shown after
**Select** is pressed), `Move`, `Tags`, `Category`,
`Images` and evidence-export actions are used rather than a second implementation.

## All items

Rooms and plain storage places appear in the location label. Open an item that
provides storage to see its contents, or choose **Details** to open the item
itself. Nested items appear under their nearest storage item. Items without a
place or a linked owner stay in the main list.

The main list loads 24 rows at a time. Opening a storage item loads its own
level, not the whole household. Sorting applies within each level. Search and
filters show a flat list with paths, so a match is visible even when its owner
does not match. Clearing the filters restores the open branches.

## Scoped selection

- A place view selects only items returned by its own bounded query.
- **Direct only** selects items assigned exactly to the room/fixed place/container.
- **Include nested** includes items in nested storage places, and for a room, its
  sub-rooms. The active scope is kept in the URL.
- Search and sort are also kept in the URL. Changing scope, search, sort, filters
  or source clears the selection.
- Only loaded, non-archived items can be selected. Counts state loaded vs total so
  a place view never silently selects household-wide inventory.
- Large selections stay intact. The bar shows which actions need fewer items:
  up to 50 for images, 100 to organise or review, and 500 for evidence export.

## Origin-aware item navigation

Item cards opened from a room, container/place, or filtered Items page carry a
safe, same-app `from` path and display label. Item detail then shows
**Back to [origin]**. On a wide desktop screen (1200 px and more) the item opens
in a panel beside that page, and the control reads **Close**. Edit, Save, Cancel and Back preserve that origin even after
the item is moved to another room/place. Standard Items navigation still works.

Only relative same-app paths are accepted. External URLs, protocol-relative URLs,
scheme URLs, control characters and overlong labels are rejected. A best-effort
scroll position is remembered for the originating list.

## Emptying and deleting

The same transactional backend workflow powers:

- **Move all contents**: removes every item/nested place from a source while
  keeping the source.
- **Move contents and delete**: moves first, verifies the source is empty, then
  deletes it inside the same transaction. Storage places become recoverable
  tombstones; room deletion remains the explicit irreversible operation.

Preview includes direct and nested item counts, units, archived items, active
loans, nested places, child rooms, active borrowed placements and source photos.
It lists representative items/places and explains warnings and blockers.

Rules:

- Inventory is never deleted by these workflows.
- Nested storage places keep their IDs, identifiers, hierarchy and contents.
- A room's sub-rooms are reparented under the destination room. Room-content
  moves require a destination in the same property; existing whole-root-room
  property moves remain the separate property workflow.
- Destination self/descendant/cycle and cross-household references are rejected.
- A stale preview fingerprint, changed counts or concurrent hierarchy mutation
  returns `409 place_contents_changed` and writes nothing.
- Active borrowed-record placement references follow the contents. Historical
  snapshots on returned/cancelled records are not rewritten.
- Item loans are unchanged; only the item's home room/place moves.
- Item metadata, quantities, documents, photos, purchases and warranties are
  untouched.
- A failed post-move verification rolls the entire transaction back.
- Empty storage-place deletion is recoverable: the place row, identity, room,
  parent, identifier, photos and deletion snapshot are retained as a tombstone.
  Earlier individual item moves can offer **Restore container and undo move…** for
  one eligible item at a time. This is not a whole-container undo.
- Room deletion remains irreversible and stays blocked while genuinely active
  places, items, borrowed placements or child rooms remain. If only historical
  tombstones remain, deletion is allowed after an explicit preview warning that
  detaches those tombstones from the room; their audit, snapshots and photos are
  retained, but their item-move restoration becomes unavailable.
- Storage-place photos are retained with a tombstone and return if the place is
  restored. Room photos are deleted with the room. Photos on moved nested places
  remain with those places.

## Recoverable deleted storage places

Deleting an empty storage place now writes a household-scoped tombstone rather
than removing the row. Tombstones:

- are excluded from active lists, counts, search, selection, label generation,
  new move destinations and QR lookups;
- keep their stable ID and QR identifier, so a later restore does not create a
  duplicate or steal a reassigned identifier;
- are not automatically purged. No retention purge job was added;
- retain their photos and deletion snapshot, including room, parent, property,
  path, identifier and photo count;
- are visible as an honest `410 container_deleted` / `location_deleted` state when
  an old QR or detail link is opened.

An item move whose original place is a tombstone shows a distinct restore action
in item history. The preview lists the original container identity, parent/room,
identifier and the one item that will be returned. Confirmation atomically
restores the tombstone and moves that one item back, then records a
`container.restored` event and an `item.move_undone` compensating event.

The restore is blocked rather than guessed when:

- the item moved again after the recorded move;
- the original room or parent place is missing or also deleted;
- the original property/room metadata is inconsistent;
- an active place now uses the same name in that room/parent, or the legacy
  identifier is now used elsewhere;
- the item is archived or no longer exists;
- recovery metadata points to another household or the user lacks write access.

Previously hard-deleted legacy places have no tombstone. Their history shows that
they predate recoverable deletion and cannot be recreated safely; Housetory does
not invent a room, parent or identity from incomplete snapshots. Room hierarchy
restoration and whole-bulk reversal remain deferred.

### Deleting parents with historical tombstones

Room and parent-container deletion is not permanently vetoed by hidden history:

- An otherwise empty room may be deliberately deleted when only tombstones refer
  to it. A preview/confirmation warns that the tombstones will be detached from
  the room and their item-move restoration will become unavailable.
- Detachment keeps the tombstone row, stable identity, deletion snapshot, audit
  events and location photos. It clears only the live room reference and records
  `detached_at` / `detached_reason`; the immutable snapshot retains the original
  room, property and parent path.
- A parent container may be deleted when it has only tombstoned nested places.
  The child tombstone remains; a later restore is blocked honestly because the
  original parent is deleted.
- Active child places, active items, active borrowed placements and child rooms
  still block or use the existing move-contents workflow. No active content is
  detached or discarded.
- Old QR/detail links still return the honest recoverable-deleted state after
  detachment, and the tombstone remains excluded from active lists/counts/search.
- No automatic purge is introduced. Room photos are still deleted with the room;
  storage-place photos remain with their tombstones.

## Containers list and detail

Containers now expose consistent delete actions:

- Empty: confirmation, then delete.
- Nonempty: **Move contents and delete** destination preview and confirmation.
- **Move contents** remains available separately to empty a container without
  deleting it.

The existing room-place menu uses the same dialogs and transaction.

## Room and container page layout

A room is a place in the room rail, so its page is the everyday list of what is
in that room.

- **Contents first.** The title row has the name, the counts, **Select** and the
  ⋯ menu. In a room, search is always visible. It finds items even in closed
  branches and shows their paths. Clear the search to return to the same open
  branches. **Filters** has sort and **Direct only**. Container pages keep
  search in **Filters** and sort beside it.
- **Selection on request.** Checkboxes and "Select all" appear only after
  **Select** is pressed. The Contents tab of an item that stores things works
  the same way.
- **One room list.** Items sit beside the sub-rooms and storage places at their
  level. Open several branches at once. A toolbox that holds items appears once:
  its name opens its contents and **Details** opens the item. Select all acts on
  visible items, not items in closed branches. Use **Show only** to focus on a
  place and make it the destination for **Add**. The focused place has **Open**
  and a ⋯ menu. A place linked to an item cannot be deleted here.
- **One ⋯ menu.** Add a place, add a sub-room, add photo, edit, move contents,
  move to property, containers, export evidence and delete are in "Room
  options". A container has "Container options" with edit, add photo, move
  container, move contents, ownership, QR code, print label, export evidence and
  delete. Adding items uses the Add button in the bottom bar, which knows the
  room or container.
- **Below the contents.** Notes, photographs (a strip of thumbnails; **Manage**
  opens the large view with reorder, cover and delete), the stocktake line,
  borrowed items kept here, and for containers the identity line with QR,
  related documents and the movement history (closed until opened).
- **Empty photo area.** Nothing is shown. "Add photo" in the ⋯ menu opens a small
  upload row.
- **Back.** A top-level room has no Back link; the rail is the way around. A
  sub-room links back to its parent room. A container links back to the place
  or room that holds it.

Delete and move still open the same previews and confirmations with the full
consequences.

## Permissions

The new routes use the existing household write guard and `require_auth`
convention. Viewers remain read-only. Members and owners can perform the same
write/delete operations they could already perform on empty rooms/places. No
delete permission was broadened. Source, destination, items, borrowed records and
history remain household-scoped; cross-household IDs are not reachable.

## Known limitations

- Room-content destination rooms must be in the same property.
- Transfer operations are synchronous. Very large households may take longer; no
  background job/cancel UI is provided.
- Historical borrowed records that already have a returned/cancelled status keep
  their historical snapshots even if their old room/place is later deleted.
- Room photos and room deletion remain irreversible.
- There is no whole-place or whole-bulk undo. A recoverable storage-place
  tombstone can restore only one eligible item move at a time; it does not bring
  back other former contents.
- Tombstones are retained without an automatic purge job. A future explicit
  retention lifecycle is required before any permanent cleanup.

## Walkthrough screenshots

These are older screens. The room and container pages now have the layout
described in “Room and container page layout”.

- [Box item list with scoped selection](walkthrough/place-management/01-box-bulk-selection.png)
- [Move selected items to a room](walkthrough/place-management/02-box-move-dialog.png)
- [Item origin preserved after edit, save and move](walkthrough/place-management/03-origin-after-save.png)
- [Move all contents preview](walkthrough/place-management/04-move-contents-preview.png)
- [Move contents and delete preview](walkthrough/place-management/05-move-and-delete-preview.png)
- [Room deletion with child-room reparenting preview](walkthrough/place-management/06-room-delete-preview.png)
- [Restore-assisted undo preview](walkthrough/restore-assisted-undo/01-preview.png)
- [Restored container and returned item](walkthrough/restore-assisted-undo/02-restored.png)
- [Room deletion warning for recoverable places](walkthrough/restore-assisted-undo/03-room-delete-warning.png)
- [Honest missing-room blocker after detachment](walkthrough/restore-assisted-undo/04-detached-blocker.png)
