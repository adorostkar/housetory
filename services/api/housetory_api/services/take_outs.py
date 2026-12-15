"""Contents of an owned container that was taken out.

A take-out is stored only for the owned item itself, for example a toolbox. The things inside
get no take-out record of their own. This module works out, each time it is asked, which units
are with a taken-out container. It is the one place for this rule.

- Only units that are really inside go along: owned, minus on loan, minus taken out by itself.
- The nearest owned container that is away decides. If it was taken out, the units are with it.
  If it is on loan, the units are not marked: they are not said to be with anyone.
"""

import uuid
from collections.abc import Iterable, Mapping

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import Item, StorageLocation
from ..models.inventory import ItemTakeOut
from ..schemas.items import TakeOutContentsOut, WithContainerOut


def _taken_out_containers(
    db: Session, household_id: uuid.UUID
) -> dict[uuid.UUID, WithContainerOut]:
    rows = db.execute(
        select(
            StorageLocation.id,
            Item.id,
            Item.name,
            ItemTakeOut.actor_name,
            ItemTakeOut.whereabouts,
        )
        .join(Item, Item.id == StorageLocation.owner_item_id)
        .join(ItemTakeOut, ItemTakeOut.item_id == Item.id)
        .where(
            StorageLocation.household_id == household_id,
            StorageLocation.active(),
            Item.household_id == household_id,
        )
        .order_by(ItemTakeOut.created_at.asc())
    ).all()
    taken: dict[uuid.UUID, WithContainerOut] = {}
    for location_id, item_id, name, actor_name, whereabouts in rows:
        taken.setdefault(
            location_id,
            WithContainerOut(
                item_id=item_id,
                location_id=location_id,
                name=name,
                quantity=0,
                actor_name=actor_name,
                whereabouts=whereabouts,
            ),
        )
    return taken


def with_container_map(
    db: Session,
    household_id: uuid.UUID,
    items: Iterable[Item],
    *,
    on_loan: Mapping[uuid.UUID, int] | None = None,
    assume_taken_out: uuid.UUID | None = None,
) -> dict[uuid.UUID, WithContainerOut]:
    """Map item id to the taken-out container its present units are with.

    ``assume_taken_out`` is a storage place to treat as taken out. It answers "what would go
    with it" before the owner is taken out. ``items`` need their ``take_outs`` loaded.
    """
    from .lending import loan_quantities_for_items

    candidates = [item for item in items if item.storage_location_id and not item.is_archived]
    if not candidates:
        return {}
    taken = _taken_out_containers(db, household_id)
    if assume_taken_out is not None and assume_taken_out not in taken:
        owner = db.execute(
            select(Item.id, Item.name)
            .join(StorageLocation, StorageLocation.owner_item_id == Item.id)
            .where(StorageLocation.id == assume_taken_out, Item.household_id == household_id)
        ).first()
        if owner is not None:
            taken[assume_taken_out] = WithContainerOut(
                item_id=owner[0],
                location_id=assume_taken_out,
                name=owner[1],
                quantity=0,
                actor_name="",
            )
    if not taken:
        return {}
    parent: dict[uuid.UUID, uuid.UUID | None] = {}
    owner_of: dict[uuid.UUID, uuid.UUID] = {}
    for location_id, parent_id, owner_item_id in db.execute(
        select(StorageLocation.id, StorageLocation.parent_id, StorageLocation.owner_item_id).where(
            StorageLocation.household_id == household_id, StorageLocation.active()
        )
    ):
        parent[location_id] = parent_id
        if owner_item_id is not None:
            owner_of[location_id] = owner_item_id
    owners_on_loan = {
        owner_id
        for owner_id, quantity in loan_quantities_for_items(
            db, household_id, list(owner_of.values())
        ).items()
        if quantity > 0
    }

    def carrier(location_id: uuid.UUID) -> WithContainerOut | None:
        cursor: uuid.UUID | None = location_id
        seen: set[uuid.UUID] = set()
        while cursor is not None and cursor not in seen:
            seen.add(cursor)
            if cursor in taken:
                return taken[cursor]
            if owner_of.get(cursor) in owners_on_loan:
                return None
            cursor = parent.get(cursor)
        return None

    carried = {
        item.id: box
        for item in candidates
        if (box := carrier(item.storage_location_id)) is not None  # type: ignore[arg-type]
    }
    if not carried:
        return {}
    if on_loan is None:
        on_loan = loan_quantities_for_items(db, household_id, list(carried))
    result: dict[uuid.UUID, WithContainerOut] = {}
    for item in candidates:
        box = carried.get(item.id)
        if box is None:
            continue
        present = item.available_quantity(on_loan.get(item.id, 0))
        if present > 0:
            result[item.id] = box.model_copy(update={"quantity": present})
    return result


def carried_quantities(
    db: Session,
    household_id: uuid.UUID,
    items: Iterable[Item],
    *,
    on_loan: Mapping[uuid.UUID, int] | None = None,
) -> dict[uuid.UUID, int]:
    """Units of each item that are away inside a taken-out container. They are not at home."""
    return {
        item_id: mark.quantity
        for item_id, mark in with_container_map(db, household_id, items, on_loan=on_loan).items()
    }


def contents_going_with(
    db: Session,
    household_id: uuid.UUID,
    location_id: uuid.UUID,
    contents: list[Item],
) -> TakeOutContentsOut:
    """Count the items that go with this place's owner when it is taken out, and the rest.

    ``contents`` are the active items in the place and its nested places.
    """
    marks = with_container_map(db, household_id, contents, assume_taken_out=location_id)
    going = sum(
        1 for item in contents if (mark := marks.get(item.id)) and mark.location_id == location_id
    )
    return TakeOutContentsOut(going=going, away=len(contents) - going)


__all__ = ["carried_quantities", "contents_going_with", "with_container_map"]
