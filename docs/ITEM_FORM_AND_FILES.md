# Item form, files and image-source disclosure

This simplification keeps the existing item model and APIs. It changes grouping,
default disclosure and the item-page file presentation so routine capture stays
focused on the essentials.

## Item create/edit

The heading is short: **Add item** or **Edit item**, with no instructions under
it. (Duplicate keeps one line that says what is copied.) The first card has no
heading. It contains only what is needed to add an item:

1. name;
2. quantity;
3. the place, including the contextual place supplied by **Add items**. The
   place is one line (home › room › storage place) with **Change**. It opens the
   property, room and storage-location fields. It starts open when no room is
   known yet, and a place error opens it.

The form is one narrow column. Save and Cancel stay at the bottom of the screen
while the form scrolls, above the bottom bar and the keyboard. On a wide desktop
screen (1200 px and more) the new and edit forms open in the side panel, next
to the page they were opened from.

Brand, model, serial number, description, condition, category and tags are
grouped in one optional **Item details** section (before issue #3: "Identity &
organisation", with Condition in the first card). Purchase and Warranty are
separate optional cards stacked below it at every viewport width. If an older
value exists, a read-only **Earlier estimate** card links to Insurance instead
of offering current-value editing. All optional cards start collapsed and
expand in place, so purchase details get the full form width instead of a
narrow desktop side column. The item page uses the same names for its cards:
**Item details**, **Purchase** and **Warranty**.

**Condition** can be left empty. Its first choice is **Not set**, and a new
item starts there. An item without a condition is stored as `unknown`; the
database column did not change. The item page shows a Condition row only when
one is recorded. Items made before this change were stored as "Good" by
default, so they still show "Good" until someone clears it.

![Edit form, collapsed optional sections](walkthrough/simplification2/07-after-item-form.png)

The screenshots in this file are older screens. The form and the item page are
now one narrow column, and the item page has tabs.

Each optional card shows a compact summary before expansion, such as
`Stanley Pro-Stack · Good condition · Tools`, `Shared purchase · receipt linked`,
`$50 per unit · $50 for 1 unit` or `Stanley · ends 2028-02-01`. An empty card
says `No item details recorded.`, `No purchase recorded.` or
`No warranty recorded.` Collapsed fields remain in
React state and are still submitted, so changing only the name does not clear:

- brand/model/serial/description/condition/category/tags;
- shared purchase membership, original transaction total, receipt link or
  unknown/not-applicable purchase status;
- an earlier estimate, which remains read-only and is preserved by omitting all
  current-value keys from the payload rather than resubmitting them;
- warranty provider, dates, reminder, notes or document link;
- existing item documents/manuals.

![Collapsed summaries with preserved purchase, value and warranty](walkthrough/simplification2/03-collapsed-summaries.png)

Expanding a section exposes the same existing fields and validation. There is no
new wizard and no confirmation step. For a non-shared item with quantity greater
than one, Purchase offers **Total paid for package** or **Price per unit**; the
form calculates the other value and always stores the package total. Shared
purchases and reviewed allocation lines stay total-only. A derived per-unit
value is view-only until explicitly edited, so rounding or quantity transitions
cannot silently rewrite the original package total. The item page shows the
package total plus an effective per-unit amount derived from the item quantity.

### Contextual Add items

The shared Add items chooser now carries both the destination and an origin back
to the source page. Manual item creation therefore keeps the room/container/
owned-storage place and after save offers **Back to** the originating room,
container or owning item.

The Room selector also offers **New room or sub-room…**. It opens the ordinary
room dialog without unmounting the item draft, preselects the current room as
parent when one is chosen, and selects the newly created room on save.

### Duplicate an item

**Duplicate item** opens a new-item form with the source name, description,
brand, model, condition, category, tags and place. Quantity always starts at 1 so
separately located physical copies can have independent loans, histories and
future moves. Serial number, actual photos, purchase details, current value and
warranty start empty; storage capability and document links are not copied.

New purchase entries and insurance lists start with the household's **Default
currency** from Settings. Existing item/purchase currencies and currencies
extracted from documents remain explicit and are never rewritten by that default.

### No longer owned

**Mark as no longer owned** archives an item with an outcome (`sold`,
`given_away`, `donated`, `discarded`, `lost`, `consumed` or `other`), a date and
an optional note. The record, photos, documents and history remain available
under Archived while active inventory, stocktake, lending and current totals
exclude it. Restoring clears the outcome. Permanent deletion remains a separate
action for mistakes, with the existing loan/storage safeguards.

![New item form opened from a container](walkthrough/simplification2/01-item-form-essentials.png)

## Documents & manuals

The item page has one **Documents & manuals** surface, on its **Documents**
tab, instead of a separate
Manuals card and Documents card. It lists every attached document once, including
manuals that also appear in the manual API.

![Before: separate Manuals & help and Documents surfaces](walkthrough/simplification2/00-before-documents.png)

![After: one Documents & manuals surface](walkthrough/simplification2/08-after-documents-manuals.png)

Available actions are context-sensitive:

- empty item: one compact entry surface with Upload document, Add manual,
  Scan pages, Link existing, Find manual and Ask about this item;
- non-empty item: Upload document, Scan pages, Link existing, Library, Add manual,
  Find manual and Ask about this item;
- Link existing opens the household document library and links one existing
  receipt, warranty certificate, manual or other document without uploading a
  copy;
- Ask about this item opens the assistant and remains available to all
  household roles when the assistant is set up; writes remain
  owner/member only.

**Add manual** and **Upload document** save the file as soon as it is chosen,
attached to the current item, and offer **Undo**. The dialog then shows
“Attached to: (item name)”. Title and notes (and for a document the type,
merchant and date) are an optional **Add details** step. Add manual does
not show a second compatible-item selector and does not require make/model fields.
Additional compatible items can be linked later through **Link existing** on those
items. The global Documents upload and ordinary item document upload retain their
existing item selectors and fields.

Existing `Document` rows and `item_documents` links are reused. No attachment is
copied, duplicated or deleted by the merge. Manual answers still use actual stored
manual text with page/section citations. **Find manual** on the item page still requires a
deliberately confirmed exact manufacturer/model and a configured provider; an
uploaded or linked manual does not require make/model fields. The assistant
uses the brand and model recorded on the item when they are complete; see
[`ITEM_MANUALS.md`](ITEM_MANUALS.md). Ordinary offline
documents remain in the same library. On a manual's detail page, extracted text
stays available while purchase-style extraction review is an optional collapsed
advanced action; other document types keep the existing review presentation.

## Image source disclosure

Image-source labels remain honest:

- actual photo takes priority;
- reference image says whether the exact model is confirmed;
- existing AI illustration says **not a photo** and remains removable;
- category icon appears when no photo or selected image exists.

The primary line keeps concise attribution and the exact-model distinction.
License evidence, full source/image URLs, permission basis, stored dimensions,
provider/model metadata, retrieval date and technical status are inside an
accessible **Image details** disclosure. The Find/Change online image and Use icon
buttons remain visible.

![Reference image with compact source and collapsed details](walkthrough/simplification2/11-after-reference-source.png)

![Existing AI illustration details expanded](walkthrough/simplification2/10-after-image-source-details.png)

No illustration Generate/Generate another UI, AI headline control or saved summary
workflow returns. Public reference lookup remains optional and does not require a
domain list.

## Limits

- Optional sections are disclosure groups, not separate tabs or wizard steps.
- Summaries are derived from the same form state; they do not create new stored
  fields.
- Linking an existing document requires a deliberate choice. There is no automatic
  merge by title, merchant or manual text.
- Online manual discovery is still restricted to an exact model and a
  configured search provider; this change does not add a provider.
- Technical image provenance is available on demand rather than removed.
- Actual item photographs remain separate from reference/AI display images and
  document attachments.

## Easier to scan (issue #3)

Done on 29 Nov 2026. The item page and the item form were made shorter to read.
The data model did not change, and there is no migration.

### What changed

| Place | Before | Now |
| --- | --- | --- |
| Item page, top | name; "Lives in / Right now" card; photo strip under it | cover photo beside the name and quantity; one place row; a loan line only while units are lent |
| Photo | 96 px thumbnails in a strip | one cover tile: 112 px on a phone, 128 px on wider screens, 96 px on a 320 px screen. A tap opens the photos full screen. A reference image or AI illustration opens full size too, named as what it is |
| Photo management | add tile in the strip, the rest under "Manage photos" | all under "Manage photos": thumbnails, add, order, cover, delete, image source. Without any image the tile beside the name adds the first photo |
| Place | "Lives in" card with household › property › room › place | pin, room › place, **Move** and **Lend**. The property comes first only when the household has more than one |
| Loan | "Right now": "With Mohsen" or "Here" | "On loan to Mohsen", with quantities for a part loan, and Return. Nothing when no unit is lent |
| Lend | shown, and disabled when nothing was left | shown beside Move only while a unit is here |
| Info tab | "About this item"; "1 · Good" in the Quantity row | "Item details"; Quantity alone; a Condition row only when one is recorded |
| Form heading | the item name or "Add something to your home", with a paragraph | "Edit item" or "Add item", no paragraph |
| Form, first card | "The essentials" with a paragraph; name, quantity, condition, place | no heading; name, quantity, place |
| Form sections | "Identity & organisation" | "Item details", with Condition in it. First choice "Not set" |
| Empty summaries | three different sentences | "No item details recorded." / "No purchase recorded." / "No warranty recorded." |

### Condition

- A new item has no condition. This is also true for items made by imports, by
  the assistant and by quick add: the API default changed from `good` to
  `unknown`.
- Saved values are kept. Editing another field does not change the condition.
- Items made before this change have "Good", because that was the default. The
  item page shows it until someone picks "Not set".
- The web search for a value estimate no longer adds "unknown condition" to
  its words.

### Save bar

Two faults were found and fixed. Both were on `main` before this change.

1. **A field that got the focus could stop under the Save bar.** Seen with the
   Tab key on desktop: up to 41 px of a 44 px field was covered (Brand, Model,
   Condition, Purchase notes, warranty dates). The page now keeps more room at
   the bottom while the Save bar is there, and so does the item panel.
2. **With the phone keyboard open, the first tap on Save did nothing.** Found
   in Mobile Safari on the iOS Simulator, after typing in the last field. The
   tap took the focus from the field, the keyboard began to close, the bar
   moved, and the tap was lost. A tap on the Save bar now leaves the focus in
   the field, as it already did for a phone held sideways.

Scrolling the last section to the end was already right: it ends 20 px above
the Save bar on every profile below. A test now holds that.

### Checks

| Check | Result |
| --- | --- |
| Web type check and production build | clean |
| Web unit tests | 90 files, 733 tests, all pass |
| API tests (PostgreSQL) | 944 pass, 1 skipped, 2 fail. The 2 are in `test_actual_inventory.py` and fail on `main` too |
| Ruff | clean |
| End-to-end, desktop Chrome, each of the 56 files on a fresh database | 233 tests: 197 pass, 28 skipped, 8 fail in the first pass. See below |
| The 11 files that touch the item page or form, on the final build | 65 of 65 pass |
| Issue checks on seven device profiles (see below) | 28 of 28 pass |
| Real Mobile Safari on the iOS Simulator, two iPhones | 10 of 10 pass |

The 8 end-to-end failures of the first pass:

- 2 in `touch-targets.spec.ts`: a small link in the Documents tab ("Confirm the
  exact model to unlock it"), shown when online manual search is set up. It
  fails on `main` too. It was made 44 px high here, and the file now passes.
- 1 in `inventory-review.spec.ts` and 1 in `release-stabilisation.spec.ts`:
  they fail the same way on `main`. Not changed here.
- 1 in `navigation.spec.ts` (the Close button of Add items): failed once here
  and once on `main`, and passed on the final build. Not changed here.
- 2 in `assistant-unified-capture.spec.ts`: failed while other checks ran at
  the same time. The file passed alone (35 of 35), as it does on `main`.
- 1 in `voice.spec.ts`: fails right after the stack starts and passes on the
  next run.

Device profiles, production build behind nginx:

| Profile | Engine | Cover | Notes |
| --- | --- | --- | --- |
| Desktop 1440 × 900 (item panel) | Chrome | 128 px | Move and Lend beside the place |
| Desktop 1000 × 800 | Chrome | 128 px | place row 44 px high |
| Pixel 7 | Chrome | 112 px | 44 px buttons, under a long place |
| iPhone 13 | Chrome | 112 px | same |
| iPhone 15 | WebKit | 112 px | same |
| iPhone SE (320 × 568) | WebKit | 96 px | same |
| Desktop 1440 × 900 | WebKit | 128 px | as Chrome |

Each profile checked: photo beside the name, the place row, the lightbox,
"Manage photos", three loan states, the form headings, clearing Condition, and
the last section above the Save bar. No page was wider than the screen.

iOS Simulator, real Mobile Safari, real touches and the real keyboard (an
Xcode UI test, kept outside the repository):

- iPhone 17, iOS 27.0, 402 × 874 points.
- iPhone SE (3rd generation), iOS 26.5, 375 × 667 points.

On both: the photo and place layout, the lightbox and "Manage photos", a full
loan, a part loan and two borrowers, the last field above the Save bar with
and without the keyboard, Save on the first tap with the keyboard open, and
clearing Condition in the native picker.

### After the review of the pull request

One point was raised: a reference image beside the name could not be opened. A
photo opened full screen, but the reference image was a plain tile. An item
that has only a reference image is common (an item added from a product link).

- The tile is now a button, "Reference image: view full size" (or "AI
  illustration: …"). It opens the image in the same viewer as a photo.
- The viewer names it "Reference image of …" and never says "photograph".
  There is one image, so there are no next and previous buttons. A reference
  image stands on white there too.
- When the viewer closes, the focus goes back to the tile that opened it. This
  is also true for the photo cover now; before, the focus was lost.
- A viewer (read-only member) can open it too.

Checks for this point, on the final code:

| Check | Result |
| --- | --- |
| Web type check and production build | clean |
| Web unit tests | 90 files, 736 tests, all pass (3 new for the reference image) |
| End-to-end, 6 files that touch the item page, each on a fresh database | 34 of 34 pass |
| Reference-only item on five profiles (WebKit iPhone 15, iPhone SE, desktop; Chrome Pixel 7, desktop) | 5 of 5 pass |
| Real Mobile Safari, iOS Simulator, iPhone 17 (iOS 27.0), a stored reference image | pass: tile 112 pt, opened image 370 pt wide, closes back to the item |

The API did not change in this step, so its tests were not run again.

One more finding from the touch audit, not changed here: on the Review page
the item name in a suggestion is a link 17 px high. The audit reports it only
in some runs (2 of 4 here, 1 of 6 on `main`), because the suggestions do not
always arrive before the audit looks. It fails three tests of
`touch-targets.spec.ts` when it shows.

### Not checked

- No phone in the hand. The Simulator has no camera, so taking a photo from
  the tile was not tried there; the tile and its two buttons were.
- The installed app (Home Screen icon) was not run for this change.
- Android was checked only as the Pixel 7 profile in desktop Chrome, not on
  the Android emulator.
- A household with several properties was checked in a unit test only.
- The reference image in the Simulator was put into the test database by hand,
  because the online image search needs a provider. The search itself was not
  run.
- The walkthrough screenshots in `docs/walkthrough/` were not made again. They
  show the older screens.
