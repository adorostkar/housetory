"""The picture of a product link: read from the page, attached after approval, and
attached by the assistant on request. No test opens a real page."""

import io
import uuid

import pytest
from PIL import Image
from sqlalchemy import select

from housetory_api.api.errors import ApiError
from housetory_api.db import SessionLocal
from housetory_api.models import Item, Job
from housetory_api.services import ai, product_pages
from housetory_api.services.enrichment import run_enhancement
from housetory_api.services.import_pipeline import process_import_batch
from housetory_api.services.item_image_generation import (
    LINK_TASK,
    run_link_job,
    run_new_item_job,
)
from housetory_api.services.item_image_search import link
from housetory_api.services.manual_web import ManualFetchError
from tests.test_assistant_manuals import converse
from tests.test_assistant_tools import call

ANSWER = {"kind": "answer", "message": "Done."}
PAGE_URL = "https://shop.example/p/1"
SMALL = "https://cdn.shop.example/main.jpg"
LARGE = "https://cdn.shop.example/l.jpg"
PAGE = b"""<html><head><title>Dreame cleaning solution 1 l : Shop.example</title>
<meta property="og:image" content="/img/og.jpg">
<link rel="image_src" href="javascript:alert(1)">
<script type="application/ld+json">{"@type":"Product","name":"Dreame cleaning solution",
"brand":{"name":"Dreame"},"image":["https://cdn.shop.example/main.jpg"]}</script>
</head><body>
<img id="landingImage" data-old-hires="" data-a-dynamic-image='{
"https://cdn.shop.example/s.jpg":[342,342],"https://cdn.shop.example/l.jpg":[679,679]}'>
<img itemprop="image" src="data:image/png;base64,AAAA">
</body></html>"""


def png(size=(720, 520)):
    output = io.BytesIO()
    Image.new("RGB", size, (30, 90, 140)).save(output, format="PNG")
    return output.getvalue()


def web(monkeypatch, pages=None):
    """Answer requests from a table of links. Any other link is a refused address."""
    if pages is None:
        pages = {
            PAGE_URL: ("text/html", PAGE),
            SMALL: ("image/png", png((90, 90))),
            LARGE: ("image/png", png()),
        }
    calls = []

    def request(url, **_kwargs):
        calls.append(url)
        if url not in pages:
            raise ManualFetchError("The manual source resolves to a private address.")
        content_type, body = pages[url]
        return 200, {"content-type": content_type}, body, url

    monkeypatch.setattr(link, "_request_following_redirects", request)
    monkeypatch.setattr(product_pages, "_request_following_redirects", request)
    return calls


def new_item(client, name="Dreame cleaning solution", **fields):
    room = client.post("/api/v1/rooms", json={"name": f"Room {uuid.uuid4().hex[:6]}"}).json()
    created = client.post("/api/v1/items", json={"name": name, "room_id": room["id"], **fields})
    assert created.status_code == 201, created.text
    return created.json()["item"]


def picture(client, item_id):
    return client.get(f"/api/v1/items/{item_id}/image").json()["selected"]


def attach(client, item_id, url, **kwargs):
    household_id = uuid.UUID(client.get("/api/v1/auth/session").json()["household"]["id"])
    with SessionLocal() as db:
        link.attach_reference_from_link(
            db, household_id, db.get(Item, uuid.UUID(item_id)), url, actor_user_id=None, **kwargs
        )
        db.commit()


def link_job(item_id):
    with SessionLocal() as db:
        job = db.scalar(
            select(Job).where(Job.task == LINK_TASK, Job.payload["item_id"].astext == item_id)
        )
        return dict(job.payload) if job is not None else None


def test_picture_links_of_a_page_are_read_best_first_and_unsafe_ones_are_dropped():
    page = product_pages.parse_product_page(PAGE, PAGE_URL)
    # The product's own picture, then the largest listed size, then the sharing picture.
    assert page.image_urls == (SMALL, LARGE, "https://shop.example/img/og.jpg")


def test_link_picture_is_a_labelled_reference_and_never_covers_a_real_photo(
    owner_client, monkeypatch
):
    client = owner_client
    client.patch("/api/v1/household", json={"item_image_auto_reference": True})
    item = new_item(client, brand="Dreame")
    calls = web(monkeypatch)

    # A page: its first picture is too small, so the next one is used.
    attach(client, item["id"], PAGE_URL)
    saved = picture(client, item["id"])
    assert calls == [PAGE_URL, SMALL, LARGE]
    assert saved["source_type"] == "reference" and saved["permission_basis"] == "user_link"
    assert saved["source_page_url"] == PAGE_URL and saved["source_url"] == LARGE
    assert saved["source_name"] == "shop.example" and saved["exact_model_confirmed"] is False

    # The automatic search never replaces a picture the user chose.
    household_id = client.get("/api/v1/auth/session").json()["household"]["id"]
    skipped = run_new_item_job({"household_id": household_id, "item_id": item["id"]})
    assert skipped["status"] == "skipped" and "link" in skipped["reason"]
    # Neither does a lookup that is not an explicit change, such as the one for many items.
    kept = client.post(f"/api/v1/items/{item['id']}/image/find", json={"force": False})
    assert kept.status_code == 200 and kept.json()["selected"]["id"] == saved["id"]

    # A link that is a picture itself replaces it. A refused address changes nothing.
    attach(client, item["id"], LARGE)
    direct = picture(client, item["id"])
    assert direct["id"] != saved["id"] and direct["source_page_url"] is None
    for refused in ("https://intranet.example/x.png", SMALL, "ftp://shop.example/x.png"):
        with pytest.raises(ApiError) as failure:
            attach(client, item["id"], refused)
        assert failure.value.code in {"link_image_unavailable", "invalid_link"}
        assert "manual" not in failure.value.message.lower()
    assert picture(client, item["id"])["id"] == direct["id"]

    # A real photo always comes first: no link picture is added over it.
    photo = client.post(
        f"/api/v1/items/{item['id']}/photos", files={"files": ("own.png", png(), "image/png")}
    )
    assert photo.status_code == 201, photo.text
    with pytest.raises(ApiError) as failure:
        attach(client, item["id"], LARGE)
    assert failure.value.code == "actual_photo_exists"


def add_by_link(client, monkeypatch):
    """Add an item from a product link with the Add items box, and approve it."""
    calls = web(monkeypatch)
    batch = client.post("/api/v1/imports", data={"product_url": PAGE_URL}).json()
    process_import_batch(batch["id"])
    detail = client.get(f"/api/v1/imports/{batch['id']}").json()
    assert detail["metadata"]["product_image_urls"][:2] == [SMALL, LARGE]
    # The review only names the picture: nothing is downloaded before approval.
    assert calls == [PAGE_URL]
    applied = client.post(
        f"/api/v1/imports/{batch['id']}/apply",
        json={"entries": [{"id": detail["entries"][0]["id"], "action": "import"}]},
    )
    assert applied.status_code == 200 and applied.json()["created"] == 1, applied.text
    return client.get("/api/v1/items").json()["items"][0], calls


def test_item_added_from_a_link_gets_the_page_picture_after_approval(owner_client, monkeypatch):
    item, calls = add_by_link(owner_client, monkeypatch)
    # The household's automatic lookup is off: the picture comes because of the link.
    payload = link_job(item["id"])
    assert payload["url"] == PAGE_URL
    assert run_link_job(payload) == {"status": "reference"}
    saved = picture(owner_client, item["id"])
    assert saved["permission_basis"] == "user_link" and saved["source_page_url"] == PAGE_URL
    # The page was read once, for the review. Only its pictures are fetched now.
    assert calls == [PAGE_URL, SMALL, LARGE]

    # A deleted item ends the job without an error.
    owner_client.delete(f"/api/v1/items/{item['id']}")
    assert run_link_job(payload)["status"] == "skipped"


def test_assistant_attaches_the_picture_of_a_link_only_from_the_users_own_words(
    owner_client, configured_ai, monkeypatch
):
    client = owner_client
    item = new_item(client)
    tool = "attach_item_image_from_link"

    def ask(query, **arguments):
        run, _ = converse(client, monkeypatch, query, [call(tool, **arguments), ANSWER])
        return run["steps"][0]["result"]

    calls = web(monkeypatch)
    # A link the model brings itself is never opened, and neither is a missing one.
    refused = ask("Use the picture of the shop page", item_id=item["id"], url=LARGE)
    assert refused["error"] == "link_not_from_user"
    assert ask("Get a picture for it", item_id=item["id"])["error"] == "link_required"
    assert calls == [] and picture(client, item["id"]) is None

    # The user's own link is used without the model having to copy it.
    done = ask(f"Add photo from this link to the item {PAGE_URL}", item_id=item["id"])
    assert done["error"] is None and done["facts"]["applied"] is True
    assert done["references"][0]["id"] == item["id"]
    assert picture(client, item["id"])["source_page_url"] == PAGE_URL

    # An item that was added from a link: "the link" is that link.
    added, _ = add_by_link(client, monkeypatch)
    assert picture(client, added["id"]) is None
    done = ask("Get the image from the link and attach it", item_id=added["id"])
    assert done["error"] is None, done
    assert picture(client, added["id"])["source_page_url"] == PAGE_URL


def test_adding_an_item_in_a_conversation_opens_the_users_link_and_keeps_their_words(
    owner_client, configured_ai, monkeypatch
):
    client = owner_client
    room = client.post("/api/v1/rooms", json={"name": "Kitchen"}).json()
    web(monkeypatch)
    query = f"Add this to Kitchen {PAGE_URL}"

    # A link the user did not write is refused. The user's own link needs no argument.
    run, _ = converse(
        client,
        monkeypatch,
        query,
        [call("prepare_item_capture", product_url=LARGE), call("prepare_item_capture"), ANSWER],
    )
    assert run["steps"][0]["result"]["error"] == "link_not_from_user"
    capture = run["steps"][1]["result"]["capture"]
    process_import_batch(capture["id"])
    batch = client.get(f"/api/v1/imports/{capture['id']}").json()
    assert batch["status"] == "processing" and batch["metadata"]["product_url"] == PAGE_URL

    prompts = []

    def extract(system, prompt, **kwargs):
        prompts.append(prompt)
        return {
            "refinements": [],
            "items": [{"name": "Dreame cleaning solution", "brand": "Dreame", "room": "Kitchen"}],
            "warnings": [],
        }

    monkeypatch.setattr(ai, "complete_json", extract)
    with SessionLocal() as db:
        payload = db.get(Job, uuid.UUID(batch["enhancement"]["job_id"])).payload
    assert run_enhancement(payload)["status"] == "ready"
    # The extraction saw the user's words and, after them, the page as marked page data.
    assert query in prompts[0]
    assert "Details read from the product page" in prompts[0] and "Brand: Dreame" in prompts[0]

    detail = client.get(f"/api/v1/imports/{capture['id']}").json()
    (entry,) = detail["entries"]
    assert entry["proposed"]["room"]["matched_id"] == room["id"]
    applied = client.post(
        f"/api/v1/imports/{capture['id']}/apply",
        json={"entries": [{"id": entry["id"], "action": "import"}]},
    )
    assert applied.status_code == 200, applied.text
    item = client.get("/api/v1/items").json()["items"][0]
    assert run_link_job(link_job(item["id"])) == {"status": "reference"}
    assert picture(client, item["id"])["source_page_url"] == PAGE_URL


def test_a_link_that_cannot_be_read_in_a_conversation_leaves_the_users_words(
    owner_client, configured_ai, monkeypatch
):
    web(monkeypatch, pages={})
    run, _ = converse(
        owner_client,
        monkeypatch,
        f"Add a kettle from {PAGE_URL}",
        [call("prepare_item_capture"), ANSWER],
    )
    capture = run["steps"][0]["result"]["capture"]
    process_import_batch(capture["id"])
    batch = owner_client.get(f"/api/v1/imports/{capture['id']}").json()
    # The capture goes on with the user's words, and the review says the page was not read.
    assert batch["status"] == "processing"
    assert [warning["type"] for warning in batch["warnings"]] == ["product_link"]
    assert "product_image_urls" not in batch["metadata"]
