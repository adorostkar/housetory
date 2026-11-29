"""A reference image that the user gave: the picture behind a link, or a picture file.

The user chose the source, so there is no search and no ranking. A link is opened like
a found reference image: a public address only, pinned connections, bounded redirects
and downloads, a real decode and the quality floor. Every picture is stored as a
re-encoded private copy with its source. A real photo always comes first.

The assistant never saves such a picture by itself. It stages the picture (a row that
waits, ``pending``) and prepares a proposal; the user sees the picture and the item,
and applies or cancels it.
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
from ...models import AssistantActionProposal, ImportBatch, ImportEntry, Item, ItemImage
from .. import storage
from ..item_images import active_image, clear_active_images, delete_item_image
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
USER_FILE = "user_file"
# The kind of the assistant's proposal to put a staged picture on an item.
PROPOSAL_KIND = "attach_item_image"
IMAGE_ACCEPT = "image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8"
LINK_ACCEPT = f"text/html,application/xhtml+xml,{IMAGE_ACCEPT}"
LICENSE_NOTES = {
    USER_LINK: (
        "Taken from a link that a household member gave. No license metadata or reuse "
        "permission was checked; review the source's terms before reuse. This is a "
        "reference image, not a user photo, and is not a legal determination."
    ),
    USER_FILE: (
        "A picture file that a household member gave as a product picture. Its source "
        "is not recorded, and no license or reuse permission was checked. This is a "
        "reference image, not a photo of the household's own item."
    ),
}
PHOTO_FIRST = (
    "This item already has a real photo, which is always shown first. A reference "
    "picture is only used when the item has no real photo."
)


@dataclass(frozen=True)
class ItemLink:
    """The product link an item was added from, with the picture links of that page."""

    page_url: str
    image_urls: tuple[str, ...] = ()


@dataclass(frozen=True)
class LinkPicture:
    """A picture that was downloaded and checked, with where it came from."""

    content: bytes
    source_url: str
    page_url: str | None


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
    try:
        return (urlparse(url or "").hostname or "").removeprefix("www.")
    except ValueError:
        return ""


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


def fetch_link_picture(url: str, image_urls: tuple[str, ...] = ()) -> LinkPicture:
    """Download the picture behind ``url``: a picture, or the first usable picture of a
    product page. ``image_urls`` are the picture links already read from that page, so
    the page is not fetched again. Nothing is stored here.
    """
    link = public_http_url(url)
    if link is None:
        raise ApiError(
            422,
            "invalid_link",
            "Give a public http or https link, without a user name or password in it.",
        )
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
        raise _unavailable(f"The picture of that page could not be used ({detail}).")
    return LinkPicture(picture[0], picture[1], page_url)


def save_reference(
    db: Session,
    household_id: uuid.UUID,
    item: Item,
    content: bytes,
    *,
    basis: str,
    actor_user_id: uuid.UUID | None,
    source_url: str | None = None,
    page_url: str | None = None,
    status: str = "active",
) -> ItemImage:
    """Store a picture the user gave as a reference image of the item.

    ``status`` is ``active`` to show it now, or ``pending`` to keep it for the user's
    review: a picture that waits changes nothing on the item.
    """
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
    stored = storage.store_item_image_bytes(household_id, item.id, content, source_type="reference")
    try:
        if status == "active":
            clear_active_images(db, item.id)
        image = ItemImage(
            household_id=household_id,
            item_id=item.id,
            created_by_user_id=actor_user_id,
            source_type="reference",
            status=status,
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
            license_note=LICENSE_NOTES[basis],
            permission_basis=basis,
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


def stage_reference_from_link(
    db: Session,
    household_id: uuid.UUID,
    item: Item,
    url: str,
    *,
    actor_user_id: uuid.UUID | None,
    image_urls: tuple[str, ...] = (),
) -> ItemImage:
    """Download the picture behind a link and keep it for the user's review."""
    if item.photos:
        raise ApiError(409, "actual_photo_exists", PHOTO_FIRST)
    found = fetch_link_picture(url, image_urls)
    return save_reference(
        db,
        household_id,
        item,
        found.content,
        basis=USER_LINK,
        actor_user_id=actor_user_id,
        source_url=found.source_url,
        page_url=found.page_url,
        status="pending",
    )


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
    if batch is None or not one_entry(db, batch):
        return None
    metadata = batch.metadata_json or {}
    page_url = public_http_url(str(metadata.get("product_page_url") or "")) or public_http_url(
        str(metadata.get("product_url") or "")
    )
    if page_url is None:
        return None
    images = metadata.get("product_image_urls")
    known = [public_http_url(str(value)) for value in images] if isinstance(images, list) else []
    return ItemLink(page_url, tuple(url for url in known if url)[:MAX_PRODUCT_IMAGE_URLS])


def one_entry(db: Session, batch: ImportBatch) -> bool:
    """True when an import is about one item only.

    With several entries nothing says which one a product page shows, so none gets its
    picture.
    """
    entries = db.scalars(
        select(ImportEntry.id).where(ImportEntry.batch_id == batch.id).limit(2)
    ).all()
    return len(entries) == 1


# ---- The assistant's proposal. Nothing on the item changes before the user applies it. --


def _staged(
    db: Session, household_id: uuid.UUID, item_id: uuid.UUID, image_id: str
) -> ItemImage | None:
    return db.scalar(
        select(ItemImage).where(
            ItemImage.id == uuid.UUID(str(image_id)),
            ItemImage.household_id == household_id,
            ItemImage.item_id == item_id,
            ItemImage.status == "pending",
            ItemImage.permission_basis == USER_LINK,
        )
    )


def prepare_proposal(
    db: Session, household_id: uuid.UUID, item: Item, values: dict
) -> tuple[dict, dict]:
    """Check a staged picture and return what the user reviews: (changes, before)."""
    image = _staged(db, household_id, item.id, values["image_id"])
    if image is None:
        raise ApiError(
            409, "proposal_stale", "The picture that was prepared is gone. Ask for it again."
        )
    prefix = get_settings().api_prefix
    current = active_image(item)
    changes = {
        "item_id": str(item.id),
        "image_id": str(image.id),
        "thumbnail_url": f"{prefix}/item-images/{image.id}/thumbnail",
        "source_name": image.source_name,
        "source_page_url": image.source_page_url,
        "source_url": image.source_url,
        "width": image.width,
        "height": image.height,
    }
    before = {
        # What Apply replaces, so the user is told before it happens.
        "image": (
            "an AI illustration"
            if current is not None and current.source_type == "ai"
            else "a reference image"
            if current is not None
            else None
        )
    }
    return changes, before


def apply_proposal(db: Session, household_id: uuid.UUID, item: Item, changes: dict) -> str:
    """Make the reviewed picture the item's reference image. Returns the user's message."""
    db.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
        {"key": f"housetory-item-image-{item.id}"},
    )
    db.expire(item, ["photos", "images"])
    image = _staged(db, household_id, item.id, changes["image_id"])
    if image is None:
        raise ApiError(
            409, "proposal_stale", "The picture that was prepared is gone. Ask for it again."
        )
    if item.photos:
        raise ApiError(409, "actual_photo_exists", PHOTO_FIRST)
    clear_active_images(db, item.id)
    image.status = "active"
    db.flush()
    db.expire(item, ["images"])
    return (
        f"Added the picture from {image.source_name or 'the link'} to {item.name} as a "
        "reference image."
    )


def discard_staged(db: Session, household_id: uuid.UUID, changes: dict) -> None:
    """Remove the picture of a proposal that will not be applied."""
    try:
        item_id = uuid.UUID(str(changes.get("item_id")))
        image = _staged(db, household_id, item_id, str(changes.get("image_id")))
    except ValueError:
        return
    if image is not None:
        delete_item_image(db, household_id, item_id, image.id)


def discard_waiting(
    db: Session, household_id: uuid.UUID, actor_user_id: uuid.UUID, item_id: uuid.UUID
) -> None:
    """A new picture for an item takes the place of one this user has not answered."""
    waiting = db.scalars(
        select(AssistantActionProposal).where(
            AssistantActionProposal.household_id == household_id,
            AssistantActionProposal.actor_user_id == actor_user_id,
            AssistantActionProposal.kind == PROPOSAL_KIND,
            AssistantActionProposal.item_id == item_id,
            AssistantActionProposal.state == "ready",
        )
    ).all()
    for proposal in waiting:
        proposal.state = "cancelled"
        discard_staged(db, household_id, proposal.changes)
