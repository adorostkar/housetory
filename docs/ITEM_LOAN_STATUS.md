# Item-detail loan status and compact photo follow-up

This follow-up makes loan state visible at the top of item detail without
replacing the existing shell, lending card, history/undo or gallery behaviour.
It does not add borrower accounts, reminders, schema changes or later milestone
work.

## Title-area loan state

Under the title the item page has one place row (see "Usual home location").
For any item with open loans a loan line under it states the loan in text.
There are no "Lives in" and "Right now" labels any more (issue #3):

- **Fully loaned, one borrower:** “On loan to Mohsen”, then “Lent (date) · due
  (date)” or “no return date”. When more than one unit is owned, the line also
  shows the owned, here and on-loan counts.
- **Partially loaned:** an accurate quantity summary such as “1 of 3 on loan to
  Mohsen”, plus owned, here and on-loan counts.
- **Multiple borrowers/loans:** a total summary (“2 of 3 on loan” or “All 3
  units on loan”) plus one row per open loan with
  borrower name, outstanding quantity and dates; no single borrower is
  shown as holding all stock. At most four rows are shown; a link opens all
  open loans of the item.
- **Overdue:** an explicit “Past due” text badge on a single loan, and
  “· past due” in the row of each overdue loan when there are several.
- **Returned/cancelled or no open loan:** there is no loan line. The page no
  longer says “Here”. The **Loans** tab and history retain the closed loan.
- **No return date:** shown as “no return date”, never guessed.
- Private borrower notes are not rendered in the loan line.

The line has one **Return** action when exactly one loan is open.
When several loans are open, each loan row has its own
**Return** action (labelled “Return from [borrower]” for screen readers), so the
user chooses the relevant loan.
Both paths reuse `ReturnLoanDialog`, the existing backend quantity validation,
partial returns, idempotency and history/undo. **Lend** is in the place row,
beside **Move**, while at least one unit is here. Viewers see the loan state
but no return, lend, move or edit controls.

## Usual home location

The **Usual home location** label was removed with the new item page. The
recorded place is always shown in one row: a pin, then room › container (each
a link), then **Move** and **Lend**. The property comes first only when the
household has more than one. On a narrow screen the buttons go under a long
place. Where lent units are is said by the loan line under it.

The item is not moved to a fictitious borrower location.

## Photo beside the name

One image tile stands beside the name and quantity (112 px on a phone, 128 px
on wider screens, 96 px on a 320 px screen):

- with photos, the tile is the cover. A tap opens the photos full screen (the
  lightbox). A small “+N” says how many more there are;
- without a photo, the tile shows the reference image, and a tap opens that
  image full size under its own name. Without any image it is the **Add
  photo** tile with a camera button and a library button. A viewer sees “No
  photograph yet”;
- **Manage photos** opens the row of thumbnails with the Add photo tile, the
  cover/order controls, removal and the image source; they are closed by
  default.

## Verification

This is the record of the original follow-up. The counts are from that time.
The current tests are in `item-loan-status.test.tsx`, `photo-gallery.test.tsx`,
`item-detail-page.test.tsx` and `e2e/item-status.spec.ts`.

- 267 PostgreSQL tests (existing lending validation unchanged)
- 114 Vitest tests, including title status for fully/partially/multiple loaned
  items, return-choice callbacks, viewer restrictions, overdue text, note privacy,
  and empty/populated photo control counts
- 30 disposable-stack Playwright workflows, including isolated fully/partially/
  multiple-borrower/item-status fixtures, authorized return, returned state, no
  due date, usual-home label, viewer restrictions, empty/populated galleries and
  all previous flows
- Ruff, strict TypeScript typecheck, production build and migration checks pass
- No real Heavy drill/Mohsen loan or other household record was used as a test
  fixture

The texts above this section describe the page after issue #3. Its checks are
recorded in [`ITEM_FORM_AND_FILES.md`](ITEM_FORM_AND_FILES.md), "Easier to scan".

Screenshots are under `docs/walkthrough/item-status-followup/` (older screens: before/after,
light/dark, desktop/mobile, full/partial/multiple states, empty and populated
photos).

## Remaining limits

- Multiple open loans use one return action per loan; there is no bulk return.
- Due dates are recorded facts, not return guarantees or reminders.
- Borrower accounts, contact details and automatic notifications remain out of
  scope.
- The next lending-usability follow-up (Loans-page new-loan entry and point-of-use
  actions) has not been started here; manuals and later milestones remain later.
