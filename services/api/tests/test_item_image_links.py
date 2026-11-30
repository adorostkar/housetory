"""A picture the user gives for an item: the picture of a product link, or a picture
file. It is shown before it is saved: in the review of an import, and on a card of the
assistant. No test opens a real page."""

import io
import uuid

from PIL import Image
from sqlalchemy import select

from housetory_api.db import SessionLocal
from housetory_api.models import ItemImage, Job
from housetory_api.services import ai, product_pages
from housetory_api.services.enrichment import run_enhancement
from housetory_api.services.import_pipeline import process_import_batch
from housetory_api.services.item_image_generation import run_new_item_job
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
<meta name="twitter:image" content="http://[broken/t.jpg">
<link rel="image_src" href="javascript:alert(1)">
<script type="application/ld+json">{"@type":"Product","name":"Dreame cleaning solution",
"brand":{"name":"Dreame"},"image":["https://cdn.shop.example/main.jpg"]}</script>
</head><body>
<img id="landingImage" data-old-hires="" data-a-dynamic-image='{
"https://cdn.shop.example/s.jpg":[342,342],"https://cdn.shop.example/l.jpg":[679,679]}'>
<img itemprop="image" src="data:image/png;base64,AAAA">
</body></html>"""


def png(size=(720, 520), color=(30, 90, 140)):
    output = io.BytesIO()
    Image.new("RGB", size, color).save(output, format="PNG")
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


def upload(client, path, content=None):
    return client.post(path, files={"file": ("picture.png", content or png(), "image/png")})


def link_import(client):
    """Add by link with the Add items box, up to the review."""
    batch = client.post("/api/v1/imports", data={"product_url": PAGE_URL}).json()
    process_import_batch(batch["id"])
    detail = client.get(f"/api/v1/imports/{batch['id']}").json()
    assert detail["status"] == "review" and len(detail["entries"]) == 1, detail
    return detail


def approve(client, detail):
    """Add the one item of a review and return it."""
    before = {item["id"] for item in client.get("/api/v1/items").json()["items"]}
    applied = client.post(
        f"/api/v1/imports/{detail['id']}/apply",
        json={"entries": [{"id": detail["entries"][0]["id"], "action": "import"}]},
    )
    assert applied.status_code == 200 and applied.json()["created"] == 1, applied.text
    (item,) = [i for i in client.get("/api/v1/items").json()["items"] if i["id"] not in before]
    return item


def test_picture_links_of_a_page_are_read_best_first_and_bad_ones_are_skipped():
    page = product_pages.parse_product_page(PAGE, PAGE_URL)
    # The product's own picture, then the largest listed size, then the sharing picture.
    # A link that is not a link at all is skipped: the others and the details stay.
    assert page.image_urls == (SMALL, LARGE, "https://shop.example/img/og.jpg")
    assert page.fields["name"] == "Dreame cleaning solution 1 l"
    assert page.fields["brand"] == "Dreame"


def test_link_import_shows_its_picture_in_the_review_and_saves_what_the_user_kept(
    owner_client, monkeypatch
):
    client = owner_client
    calls = web(monkeypatch)

    # The review has the picture: the first one is too small, so the next one is shown.
    detail = link_import(client)
    shown = detail["metadata"]["product_picture"]
    assert shown["origin"] == "link" and shown["source_name"] == "shop.example"
    assert "_product_picture" not in detail["metadata"]
    preview = client.get(f"/api/v1/imports/{detail['id']}/picture")
    assert preview.status_code == 200 and preview.headers["content-type"] == "image/jpeg"
    assert calls == [PAGE_URL, SMALL, LARGE]

    # Kept: the item gets exactly that picture, with nothing fetched after approval.
    kept = picture(client, approve(client, detail)["id"])
    assert kept["permission_basis"] == "user_link" and kept["source_page_url"] == PAGE_URL
    assert kept["source_url"] == LARGE and calls == [PAGE_URL, SMALL, LARGE]
    # The picture belongs to the review. Once the item is added it cannot be changed here.
    assert upload(client, f"/api/v1/imports/{detail['id']}/picture").status_code == 409

    # Removed: the item is added without a picture.
    detail = link_import(client)
    removed = client.delete(f"/api/v1/imports/{detail['id']}/picture")
    assert removed.status_code == 200 and "product_picture" not in removed.json()["metadata"]
    assert client.get(f"/api/v1/imports/{detail['id']}/picture").status_code == 404
    assert picture(client, approve(client, detail)["id"]) is None

    # Replaced by a picture the user chose or pasted: that one is saved, as a file.
    detail = link_import(client)
    replaced = upload(client, f"/api/v1/imports/{detail['id']}/picture", png((300, 200)))
    assert replaced.status_code == 200, replaced.text
    assert replaced.json()["metadata"]["product_picture"]["origin"] == "upload"
    own = picture(client, approve(client, detail)["id"])
    assert own["permission_basis"] == "user_file" and own["source_page_url"] is None
    assert (own["width"], own["height"]) == (300, 200)

    # A text file is not a picture, and the review keeps the picture it had.
    detail = link_import(client)
    refused = client.post(
        f"/api/v1/imports/{detail['id']}/picture",
        files={"file": ("note.txt", b"not a picture", "text/plain")},
    )
    assert refused.status_code == 422
    assert client.get(f"/api/v1/imports/{detail['id']}/picture").status_code == 200


def test_an_item_is_added_only_with_the_picture_the_user_looked_at(owner_client, monkeypatch):
    client = owner_client
    web(monkeypatch)

    def add(detail, version):
        return client.post(
            f"/api/v1/imports/{detail['id']}/apply",
            json={
                "entries": [{"id": detail["entries"][0]["id"], "action": "import"}],
                "product_picture_version": version,
            },
        )

    # The page shows one picture. Another tab puts a different one in its place.
    detail = link_import(client)
    seen = detail["metadata"]["product_picture"]["version"]
    other = upload(client, f"/api/v1/imports/{detail['id']}/picture", png((300, 200))).json()
    for stale in (seen, None):
        refused = add(detail, stale)
        assert refused.status_code == 409, refused.text
        assert refused.json()["detail"]["code"] == "product_picture_changed"
    # Nothing was added, and the row still waits for the user to look again.
    assert client.get("/api/v1/items").json()["total"] == 0
    assert client.get(f"/api/v1/imports/{detail['id']}").json()["status"] == "review"
    added = add(detail, other["metadata"]["product_picture"]["version"])
    assert added.status_code == 200 and added.json()["created"] == 1, added.text
    saved = picture(client, client.get("/api/v1/items").json()["items"][0]["id"])
    assert (saved["width"], saved["height"]) == (300, 200)

    # The same holds when the picture was removed: "no picture" is what the user saw.
    detail = link_import(client)
    client.delete(f"/api/v1/imports/{detail['id']}/picture")
    assert add(detail, detail["metadata"]["product_picture"]["version"]).status_code == 409
    assert add(detail, None).json()["created"] == 1


def test_link_import_without_a_usable_picture_stays_usable_and_takes_a_pasted_one(
    owner_client, monkeypatch
):
    client = owner_client
    web(monkeypatch, {PAGE_URL: ("text/html", PAGE), SMALL: ("image/png", png((90, 90)))})
    detail = link_import(client)
    # The product's details were read. Only the picture is missing, and the review says why.
    assert detail["entries"][0]["proposed"]["brand"] == "Dreame"
    assert "product_picture" not in detail["metadata"]
    assert "too small" in detail["metadata"]["product_picture_note"]
    pasted = upload(client, f"/api/v1/imports/{detail['id']}/picture")
    assert pasted.status_code == 200, pasted.text
    assert "product_picture_note" not in pasted.json()["metadata"]
    assert picture(client, approve(client, detail)["id"])["permission_basis"] == "user_file"


def test_a_picture_the_user_gave_is_kept_by_lookups_and_never_covers_a_real_photo(
    owner_client,
):
    client = owner_client
    client.patch("/api/v1/household", json={"item_image_auto_reference": True})
    item = new_item(client, brand="Dreame")
    saved = upload(client, f"/api/v1/items/{item['id']}/image/upload")
    assert saved.status_code == 200, saved.text
    mine = saved.json()["selected"]
    assert mine["source_type"] == "reference" and mine["permission_basis"] == "user_file"

    # No lookup replaces it by itself: not the one for new items, not the one for many.
    household_id = client.get("/api/v1/auth/session").json()["household"]["id"]
    skipped = run_new_item_job({"household_id": household_id, "item_id": item["id"]})
    assert skipped["status"] == "skipped" and "the user gave" in skipped["reason"]
    kept = client.post(f"/api/v1/items/{item['id']}/image/find", json={"force": False})
    assert kept.status_code == 200 and kept.json()["selected"]["id"] == mine["id"]

    # A real photo always comes first: no reference picture is added over it.
    photo = client.post(
        f"/api/v1/items/{item['id']}/photos", files={"files": ("own.png", png(), "image/png")}
    )
    assert photo.status_code == 201, photo.text
    refused = upload(client, f"/api/v1/items/{item['id']}/image/upload")
    assert refused.status_code == 409
    assert refused.json()["detail"]["code"] == "actual_photo_exists"


def test_assistant_shows_the_picture_and_the_item_and_saves_only_on_apply(
    owner_client, configured_ai, monkeypatch
):
    client = owner_client
    item = new_item(client)
    tool = "attach_item_image_from_link"
    proposals = "/api/v1/assistant/actions/proposals"

    def ask(query, **arguments):
        run, _ = converse(client, monkeypatch, query, [call(tool, **arguments), ANSWER])
        return run["steps"][0]["result"]

    def staged():
        with SessionLocal() as db:
            return db.scalars(select(ItemImage.id).where(ItemImage.status == "pending")).all()

    calls = web(monkeypatch)
    # A link the model brings itself is never opened, and neither is a missing one.
    refused = ask("Use the picture of the shop page", item_id=item["id"], url=LARGE)
    assert refused["error"] == "link_not_from_user"
    assert ask("Get a picture for it", item_id=item["id"])["error"] == "link_required"
    assert calls == [] and staged() == []

    # The user's own link: a card with the picture and the item. Nothing is saved yet.
    card = ask(f"Add photo from this link to the item {PAGE_URL}", item_id=item["id"])
    proposal = card["proposal"]
    assert card["error"] is None and card["facts"]["applied"] is False
    assert proposal["kind"] == "attach_item_image" and proposal["state"] == "ready"
    assert proposal["targets"] == [{"id": item["id"], "name": item["name"]}]
    assert proposal["changes"]["source_name"] == "shop.example"
    assert proposal["before"]["image"] is None
    assert client.get(proposal["changes"]["thumbnail_url"]).status_code == 200
    assert picture(client, item["id"]) is None and len(staged()) == 1

    # Cancel: the item is as it was, and the picture that waited is gone.
    assert client.post(f"{proposals}/{proposal['id']}/cancel").status_code == 200
    assert picture(client, item["id"]) is None and staged() == []
    assert client.get(proposal["changes"]["thumbnail_url"]).status_code == 404

    # Apply: now the picture is the item's reference image.
    proposal = ask(f"Add photo from this link to the item {PAGE_URL}", item_id=item["id"])[
        "proposal"
    ]
    applied = client.post(
        f"{proposals}/{proposal['id']}/apply", json={"request_id": str(uuid.uuid4())}
    )
    assert applied.status_code == 200, applied.text
    assert item["name"] in applied.json()["message"]
    saved = picture(client, item["id"])
    assert saved["id"] == proposal["changes"]["image_id"]
    assert saved["permission_basis"] == "user_link" and saved["source_page_url"] == PAGE_URL

    # Another picture for the same item says what Apply would replace. A newer card
    # takes the place of one the user has not answered.
    first = ask(f"Use this picture instead {LARGE}", item_id=item["id"])["proposal"]
    assert first["before"]["image"] == "a reference image"
    second = ask(f"No, this one {LARGE}", item_id=item["id"])["proposal"]
    assert len(staged()) == 1
    late = client.post(f"{proposals}/{first['id']}/apply", json={"request_id": str(uuid.uuid4())})
    assert late.status_code == 409
    assert picture(client, item["id"])["id"] == saved["id"]
    assert client.post(f"{proposals}/{second['id']}/cancel").status_code == 200

    # An item that was added from a link: "the link" is that link, read once.
    detail = link_import(client)
    client.delete(f"/api/v1/imports/{detail['id']}/picture")
    added = approve(client, detail)
    calls.clear()
    card = ask("Get the image from the link and attach it", item_id=added["id"])
    assert card["error"] is None and card["proposal"]["state"] == "ready", card
    assert calls == [SMALL, LARGE]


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
    assert detail["entries"][0]["proposed"]["room"]["matched_id"] == room["id"]
    assert detail["metadata"]["product_picture"]["origin"] == "link"
    assert picture(client, approve(client, detail)["id"])["source_page_url"] == PAGE_URL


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
    assert "product_picture" not in batch["metadata"]
