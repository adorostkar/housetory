"""Worker-side product URL retrieval for ordinary text imports."""

from __future__ import annotations

from sqlalchemy.orm import Session

from ..models import ImportBatch
from . import product_picture, storage
from .product_pages import (
    ProductPageError,
    fetch_product_page,
    render_product_details,
    render_product_note,
)


def refresh_product_source(db: Session, batch: ImportBatch) -> None:
    metadata = batch.metadata_json or {}
    url = str(metadata.get("product_url") or "").strip()
    if not url:
        return
    # Set only for a link in a conversation: the user's own request, kept as it was sent.
    request_text = metadata.get("product_request_text")
    in_conversation = isinstance(request_text, str)
    try:
        page = fetch_product_page(url)
    except ProductPageError as exc:
        if not in_conversation:
            raise
        # The user's own words are still extracted; the review says the page was not read.
        # What an earlier attempt read from the page is kept as it is.
        if not metadata.get("product_page_url"):
            batch.metadata_json = {**metadata, "product_link_error": str(exc)[:500]}
        return
    purchase_date = metadata.get("purchase_date")
    if in_conversation:
        text = f"{request_text.rstrip()}\n\n{render_product_details(page)}"
    else:
        text = render_product_note(page, str(purchase_date) if purchase_date else None)
    stored = storage.store_import_text(batch.household_id, batch.id, text)
    previous_key = batch.storage_key
    batch.storage_key = stored.storage_key
    batch.byte_size = stored.byte_size
    if not in_conversation:
        batch.original_filename = "product-page.txt"
    batch.content_type = "text/plain"
    if batch.title == "Product link":
        batch.title = page.title[:200]
    batch.metadata_json = {
        **{key: value for key, value in metadata.items() if key != "product_link_error"},
        "product_page_url": page.final_url,
        "product_title": page.title[:200],
        "product_image_urls": list(page.image_urls),
    }
    storage.delete_import_key(previous_key)
    # The review shows the picture, so the user can keep, remove or replace it.
    product_picture.stage_from_page(batch, page)


__all__ = ["refresh_product_source"]
