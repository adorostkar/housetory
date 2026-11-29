"""A reference image from a link the user gave: a product page or a picture.

The user chose the source, so there is no search and no ranking. Everything else is
the same as for a found reference image: a public address only, pinned connections,
bounded redirects and downloads, a real decode, the quality floor and a re-encoded
private copy. The link is kept as provenance. A real photo always comes first.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from urllib.parse import urlparse

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from ...api.errors import ApiError
from ...config import get_settings
from ...models import ImportBatch, ImportEntry, Item, ItemImage
from .. import storage
from ..item_images import clear_active_images
from ..manual_web import ManualFetchError, _request_following_redirects
from ..product_pages import (
    MAX_PRODUCT_IMAGE_URLS,
    MAX_PRODUCT_PAGE_BYTES,
    ProductPageError,
    parse_product_page,
    public_http_url,
)
from . import _image_attempt_reason
from .ranking import _reference_dimensions_ok

USER_LINK = "user_link"
IMAGE_ACCEPT = "image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8"
LINK_ACCEPT = f"text/html,application/xhtml+xml,{IMAGE_ACCEPT}"
LICENSE_NOTE = (
    "Taken from a link that a household member gave. No license metadata or reuse "
    "permission was checked; review the source's terms before reuse. This is a "
    "reference image, not a user photo, and is not a legal determination."
)
PHOTO_FIRST = (
    "This item already has a real photo, which is always shown first. A picture from "
    "a link is only used when the item has no real photo."
)


@dataclass(frozen=True)
class ItemLink:
    """The product link an item was added from, with the picture links of that page."""

    page_url: str
    image_urls: tuple[str, ...] = ()


def _unavailable(message: str) -> ApiError:
    return ApiError(422, "link_image_unavailable", message)


def _reason(exc: Exception) -> str:
    """The safe fetcher's reason, without its wording about manuals."""
    words = str(exc)
    for old, new in (
        ("Manual URLs", "Links"),
        ("manual URL", "link"),
        ("manual source", "source"),
        ("manual file", "file"),
        ("configured upload limit", "size limit for pictures"),
    ):
        words = words.replace(old, new)
    return words[:240]


def _host(url: str | None) -> str:
    return (urlparse(url or "").hostname or "").removeprefix("www.")


def _checked_picture(body: bytes) -> None:
    """Raise ManualFetchError when the bytes are not a picture of reference quality."""
    try:
        _format, width, height, _alpha = storage.inspect_item_image_bytes(body)
    except ApiError as exc:
        raise ManualFetchError(_image_attempt_reason(exc)) from exc
    if not _reference_dimensions_ok(width, height):
        raise ManualFetchError(f"the picture is only {width}x{height}, which is too small")


def _download_picture(url: str) -> tuple[bytes, str]:
    settings = get_settings()
    status, headers, body, final_url = _request_following_redirects(
        url,
        timeout=settings.manual_search_timeout_seconds,
        max_bytes=settings.item_image_max_download_bytes,
        accept=IMAGE_ACCEPT,
    )
    if status != 200 or not body:
        raise ManualFetchError(f"the picture source returned HTTP {status}")
    content_type = (headers.get("content-type") or "").split(";", 1)[0].strip().lower()
    if content_type and not content_type.startswith("image/"):
        raise ManualFetchError("the source did not return a picture")
    _checked_picture(body)
    return body, final_url


def _open_link(url: str) -> tuple[tuple[bytes, str] | None, ItemLink | None]:
    """Open a link once. It is either a picture, or a page that names its pictures."""
    settings = get_settings()
    try:
        status, headers, body, final_url = _request_following_redirects(
            url,
            timeout=settings.manual_search_timeout_seconds,
            max_bytes=settings.item_image_max_download_bytes,
            accept=LINK_ACCEPT,
        )
    except ManualFetchError as exc:
        raise _unavailable(f"The link could not be opened safely: {_reason(exc)}") from exc
    if status != 200 or not body:
        raise _unavailable(
            f"The link returned HTTP {status}, so its picture could not be read. Some "
            "shops block automatic reading."
        )
    content_type = (headers.get("content-type") or "").split(";", 1)[0].strip().lower()
    if content_type in {"text/html", "application/xhtml+xml"} or (
        not content_type.startswith("image/") and body.lstrip().startswith(b"<")
    ):
        try:
            page = parse_product_page(body[:MAX_PRODUCT_PAGE_BYTES], final_url)
        except ProductPageError as exc:
            raise _unavailable("No product picture was found on that page.") from exc
        if not page.image_urls:
            raise _unavailable("No product picture was found on that page.")
        return None, ItemLink(page.final_url, page.image_urls)
    try:
        _checked_picture(body)
    except ManualFetchError as exc:
        raise _unavailable(f"The link is not a usable picture: {_reason(exc)}.") from exc
    return (body, final_url), None


def item_link(db: Session, household_id: uuid.UUID, item_id: uuid.UUID) -> ItemLink | None:
    """The product link this item was added from, when it was the only item of that add."""
    batch = db.scalar(
        select(ImportBatch)
        .join(ImportEntry, ImportEntry.batch_id == ImportBatch.id)
        .where(
            ImportEntry.imported_item_id == item_id,
            ImportBatch.household_id == household_id,
        )
    )
    return batch_link(db, batch) if batch is not None else None


def batch_link(db: Session, batch: ImportBatch) -> ItemLink | None:
    """The product link of an import, when the import is about one item only.

    With several entries nothing says which one the page shows, so none gets its picture.
    """
    metadata = batch.metadata_json or {}
    page_url = public_http_url(str(metadata.get("product_page_url") or "")) or public_http_url(
        str(metadata.get("product_url") or "")
    )
    if page_url is None:
        return None
    entries = db.scalars(
        select(ImportEntry.id).where(ImportEntry.batch_id == batch.id).limit(2)
    ).all()
    if len(entries) != 1:
        return None
    images = metadata.get("product_image_urls")
    known = [public_http_url(str(value)) for value in images] if isinstance(images, list) else []
    return ItemLink(page_url, tuple(url for url in known if url)[:MAX_PRODUCT_IMAGE_URLS])


def attach_reference_from_link(
    db: Session,
    household_id: uuid.UUID,
    item: Item,
    url: str,
    *,
    actor_user_id: uuid.UUID | None,
    image_urls: tuple[str, ...] = (),
) -> ItemImage:
    """Make the picture behind ``url`` the item's reference image.

    ``url`` is a picture or a product page. ``image_urls`` are the picture links already
    read from that page, so the page is not fetched again.
    """
    link = public_http_url(url)
    if link is None:
        raise ApiError(
            422,
            "invalid_link",
            "Give a public http or https link, without a user name or password in it.",
        )
    # Serialize image decisions for one item.
    db.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
        {"key": f"housetory-item-image-{item.id}"},
    )
    db.expire(item, ["photos", "images"])
    if item.household_id != household_id:
        raise ApiError(404, "item_not_found", "Item not found.")
    if item.photos:
        raise ApiError(409, "actual_photo_exists", PHOTO_FIRST)

    picture: tuple[bytes, str] | None = None
    page_url: str | None = None
    candidates = tuple(filter(None, (public_http_url(value) for value in image_urls)))
    if candidates:
        page_url = link
    else:
        picture, page = _open_link(link)
        if page is not None:
            page_url, candidates = page.page_url, page.image_urls
    reasons: list[str] = []
    for candidate in candidates[:MAX_PRODUCT_IMAGE_URLS]:
        try:
            picture = _download_picture(candidate)
            break
        except ManualFetchError as exc:
            reasons.append(f"{_host(candidate) or 'source'}: {_reason(exc)}")
    if picture is None:
        detail = "; ".join(dict.fromkeys(reasons))[:400]
        raise _unavailable(
            f"The picture of that page could not be used ({detail}). You can add your own "
            "photo to the item instead."
        )
    content, source_url = picture

    # Recheck after the network calls so a real photo cannot be covered.
    db.refresh(item, attribute_names=["photos", "updated_at"])
    if item.photos:
        raise ApiError(409, "actual_photo_exists", PHOTO_FIRST)
    stored = storage.store_item_image_bytes(household_id, item.id, content, source_type="reference")
    try:
        clear_active_images(db, item.id)
        image = ItemImage(
            household_id=household_id,
            item_id=item.id,
            created_by_user_id=actor_user_id,
            source_type="reference",
            status="active",
            storage_key=stored.storage_key,
            thumbnail_key=stored.thumbnail_key,
            original_filename=stored.original_filename,
            content_type=stored.content_type,
            byte_size=stored.byte_size,
            width=stored.width,
            height=stored.height,
            source_url=source_url,
            source_name=(_host(page_url) or _host(source_url))[:200] or None,
            source_page_url=page_url,
            license_note=LICENSE_NOTE,
            permission_basis=USER_LINK,
            retrieved_at=datetime.now(UTC),
            exact_model_confirmed=False,
        )
        db.add(image)
        db.flush()
    except Exception:
        storage.delete_key(stored.storage_key)
        storage.delete_key(stored.thumbnail_key)
        raise
    db.expire(item, ["images"])
    return image
