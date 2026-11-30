"""The product picture of an import that waits for review.

An item added from a product link shows the picture of that page in its review, before
anything is saved. The user can remove it or put another picture in its place. What the
review shows at approval is what the item gets, as a labelled reference image.

The picture is kept with the import, because the item does not exist yet. It is only
used when the import is about one item.
"""

from __future__ import annotations

import logging
import uuid
from typing import Any

from sqlalchemy.orm import Session

from ..api.errors import ApiError
from ..models import ImportBatch, Item
from . import storage
from .item_image_search import link as link_images
from .product_pages import ProductPage

logger = logging.getLogger("housetory.imports")

PUBLIC = "product_picture"
# Hidden from the client: where the file is.
STORED = "_product_picture"
NOTE = "product_picture_note"
# True once the user removed or replaced the picture: reading the page again keeps that.
REVIEWED = "product_picture_reviewed"


def _set(batch: ImportBatch, content: bytes, public: dict[str, Any]) -> None:
    data, content_type, width, height = storage.normalize_item_image_bytes(content)
    extension = "png" if content_type == "image/png" else "jpg"
    stored = storage.store_import_file(
        batch.household_id,
        batch.id,
        f"product-picture.{extension}",
        data,
        content_type,
        kind_dir="picture",
    )
    metadata = dict(batch.metadata_json or {})
    previous = (metadata.get(STORED) or {}).get("storage_key")
    metadata[STORED] = {"storage_key": stored.storage_key, "content_type": content_type}
    # ``version`` changes with every picture, so the review never shows an old one.
    metadata[PUBLIC] = {**public, "width": width, "height": height, "version": uuid.uuid4().hex}
    metadata.pop(NOTE, None)
    batch.metadata_json = metadata
    storage.delete_import_key(previous)


def stage_from_page(batch: ImportBatch, page: ProductPage) -> None:
    """Download the page's picture for the review. A page without a usable picture
    leaves a note; the import goes on."""
    metadata = dict(batch.metadata_json or {})
    if metadata.get(REVIEWED):
        return
    try:
        if not page.image_urls:
            raise ApiError(422, "link_image_unavailable", "The page shows no product picture.")
        found = link_images.fetch_link_picture(page.final_url, page.image_urls)
        _set(
            batch,
            found.content,
            {
                "origin": "link",
                "source_name": link_images._host(found.page_url or found.source_url) or None,
                "source_url": found.source_url,
                "page_url": found.page_url,
            },
        )
    except ApiError as exc:
        batch.metadata_json = {**metadata, NOTE: exc.message[:500]}


def replace(batch: ImportBatch, content: bytes) -> None:
    """Use a picture the user gave in the review in place of the page's picture."""
    _set(batch, content, {"origin": "upload", "source_name": None})
    batch.metadata_json = {**batch.metadata_json, REVIEWED: True}


def remove(batch: ImportBatch) -> None:
    """The user wants no picture from this import."""
    metadata = dict(batch.metadata_json or {})
    previous = (metadata.pop(STORED, None) or {}).get("storage_key")
    metadata.pop(PUBLIC, None)
    metadata.pop(NOTE, None)
    metadata[REVIEWED] = True
    batch.metadata_json = metadata
    storage.delete_import_key(previous)


def stored(batch: ImportBatch) -> dict[str, str] | None:
    """The file of the staged picture: its storage key and content type, or None."""
    metadata = batch.metadata_json or {}
    record = metadata.get(STORED)
    if not metadata.get(PUBLIC) or not isinstance(record, dict) or not record.get("storage_key"):
        return None
    return record


def version(batch: ImportBatch) -> str | None:
    """What names the picture the review shows now, or None when it shows none."""
    if stored(batch) is None:
        return None
    return ((batch.metadata_json or {}).get(PUBLIC) or {}).get("version")


def attach(db: Session, batch: ImportBatch, item: Item) -> None:
    """Give a new item the picture its review showed. A picture that cannot be used
    never stops the item from being added."""
    record = stored(batch)
    if record is None or not link_images.one_entry(db, batch):
        return
    public = (batch.metadata_json or {}).get(PUBLIC) or {}
    from_link = public.get("origin") == "link"
    savepoint = db.begin_nested()
    try:
        content = storage.resolve_import_key(record["storage_key"]).read_bytes()
        link_images.save_reference(
            db,
            batch.household_id,
            item,
            content,
            basis=link_images.USER_LINK if from_link else link_images.USER_FILE,
            actor_user_id=None,
            source_url=public.get("source_url") if from_link else None,
            page_url=public.get("page_url") if from_link else None,
        )
        savepoint.commit()
    except (ApiError, OSError) as exc:
        savepoint.rollback()
        logger.warning("Import %s: the product picture was not attached (%s)", batch.id, exc)
