import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

async function createRoom(request: APIRequestContext, name: string) {
  const response = await request.post("/api/v1/rooms", { data: { name } });
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as { id: string; name: string };
}

async function createContainer(request: APIRequestContext, roomId: string, name: string) {
  const response = await request.post("/api/v1/containers", {
    data: { room_id: roomId, container_type: "box", name },
  });
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as { id: string; identifier: string };
}

async function createItem(
  request: APIRequestContext,
  name: string,
  roomId: string,
  locationId: string | null,
  quantity: number,
) {
  const response = await request.post("/api/v1/items", {
    data: {
      name,
      room_id: roomId,
      quantity,
      ...(locationId ? { storage_location_id: locationId } : {}),
    },
  });
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as { item: { id: string } };
}

test("take out a toolbox, find it in its usual room, and put it back", async ({ request, page }) => {
  const room = await createRoom(request, `Storage ${Date.now()}`);
  const { item } = await createItem(request, "Toolbox", room.id, null, 1);
  const owner = (await (await request.get("/api/v1/auth/session")).json()).user.name;
  const place = page.getByRole("region", { name: "Place and availability" });
  await page.goto(`/items/${item.id}`);
  await page.getByRole("button", { name: "Take out", exact: true }).click();
  await expect(place.getByText(`Taken out by ${owner}`, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Lend", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Add whereabouts" }).click();
  await page.getByRole("textbox", { name: "Whereabouts" }).fill("in the garage");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(place.getByText("in the garage", { exact: true })).toBeVisible();
  await page.reload();
  await expect(place.getByText("in the garage", { exact: true })).toBeVisible();
  await page.getByTestId("item-location-row").getByRole("link", { name: room.name }).click();
  const row = page.getByRole("link").filter({ hasText: "Toolbox" }).filter({ hasText: "in the garage" });
  await expect(row).toContainText(`Taken out by ${owner}`);
  await row.click();
  await page.getByRole("button", { name: "Put back" }).click();
  await expect(page.getByRole("button", { name: "Take out", exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Lend", exact: true })).toBeVisible();
  await expect(place.getByText(`Taken out by ${owner}`)).toHaveCount(0);
});

test("take out a toolbox from its storage page; only the tools inside go with it", async ({ request, page }) => {
  const stamp = Date.now();
  const room = await createRoom(request, `Shed ${stamp}`);
  const toolbox = `Toolbox ${stamp}`;
  const { item } = await createItem(request, toolbox, room.id, null, 1);
  const storage = await request.post(`/api/v1/items/${item.id}/storage`, { data: {} });
  expect(storage.ok()).toBeTruthy();
  const box = (await storage.json()).item.storage.location_id as string;
  const hammer = `Hammer ${stamp}`;
  await createItem(request, hammer, room.id, box, 1);
  const saw = await createItem(request, `Saw ${stamp}`, room.id, box, 1);
  const loan = await request.post("/api/v1/loans", {
    data: { item_id: saw.item.id, borrower_name: "Sam", quantity: 1, lent_on: "2026-10-01", request_id: crypto.randomUUID() },
  });
  expect(loan.ok()).toBeTruthy();
  const owner = (await (await request.get("/api/v1/auth/session")).json()).user.name;
  const marked = `With ${toolbox}, taken out by ${owner}`;
  const row = (name: string) => page.getByRole("link").filter({ hasText: name });

  await page.goto(`/containers/${box}`);
  await expect(page.getByText("1 item inside goes with it. 1 more is already away and stays as it is.")).toBeVisible();
  await page.getByRole("button", { name: "Take out", exact: true }).click();
  await expect(page.getByText(`Taken out by ${owner}`, { exact: true })).toBeVisible();
  await expect(page.getByText("1 item inside is with it. 1 more is away on its own.")).toBeVisible();
  await expect(row(hammer)).toContainText(marked);
  await expect(row(`Saw ${stamp}`)).not.toContainText("taken out by");

  await page.goto(`/items?q=${encodeURIComponent(hammer)}`);
  await expect(row(hammer)).toContainText(marked);
  await row(hammer).click();
  await expect(page.getByRole("link", { name: toolbox })).toBeVisible();

  await page.goto(`/containers/${box}`);
  await page.reload();
  await expect(row(hammer)).toContainText(marked);
  await page.getByRole("button", { name: "Put back" }).click();
  await expect(page.getByRole("button", { name: "Take out", exact: true })).toBeVisible();
  await expect(row(hammer)).not.toContainText("taken out by");
});

async function undoFirstMatching(page: Page, text: string) {
  const item = page.locator("li").filter({ hasText: text }).first();
  await expect(item).toBeVisible();
  await item.getByRole("button", { name: "Undo" }).click();
  await page.getByRole("button", { name: "Undo safely" }).click();
}

test("lends partially, records returns, shows it on the loans list and undoes a return", async ({
  page,
  request,
}) => {
  const suffix = Date.now().toString().slice(-6);
  const borrower = `E2E Borrower ${suffix}`;
  const office = await createRoom(request, `Lending office ${suffix}`);
  const container = await createContainer(request, office.id, `Lending box ${suffix}`);
  const item = await createItem(
    request,
    `Projector ${suffix}`,
    office.id,
    container.id,
    3,
  );

  await page.goto(`/items/${item.item.id}`);
  await page.getByRole("button", { name: "Lend" }).first().click();
  await page.getByLabel("Borrower").fill(borrower);
  await page.getByLabel("Quantity", { exact: true }).fill("2");
  // Dates and notes are optional and sit under "More options".
  await page.getByRole("button", { name: /More options/ }).click();
  await page.getByLabel("Lent on").fill("2026-01-01");
  await page.getByLabel("Due back").fill("2026-01-10");
  await page.getByRole("button", { name: /Record loan/ }).click();
  await expect(page.getByText(/on loan 2/i).first()).toBeVisible();
  await expect(page.getByText(/at home 1/i).first()).toBeVisible();

  await page.goto("/loans");
  await expect(page.getByText(borrower)).toBeVisible();
  await expect(page.getByText("Past due").first()).toBeVisible();
  await expect(page.getByRole("link", { name: `Projector ${suffix}` })).toBeVisible();
  const loanRow = page
    .locator('[data-testid="loan-row"]')
    .filter({ hasText: borrower });
  await expect(loanRow.getByRole("link", { name: "View details" })).toBeVisible();
  await expect(
    page.getByRole("link", { name: borrower, exact: true }),
  ).toHaveCount(0);

  await loanRow.getByRole("button", { name: "Record return" }).click();
  await page.getByLabel("Quantity").fill("1");
  await page.getByRole("button", { name: /Record return/ }).click();
  await expect(page.getByText("Partially returned").first()).toBeVisible();
  await loanRow.getByRole("link", { name: "View details" }).click();
  await expect(page.getByRole("heading", { name: "1 of 2 still out" })).toBeVisible();

  // The item's history has its own tab.
  await page.goto(`/items/${item.item.id}`);
  await page.getByRole("tab", { name: "History" }).click();
  await undoFirstMatching(
    page,
    `Returned 1 of 2 × Projector ${suffix} from ${borrower}`,
  );
  await expect(page.getByText(/on loan 2/i).first()).toBeVisible();
});

test("item and container move history can be undone from the UI", async ({
  page,
  request,
}) => {
  const suffix = Date.now().toString().slice(-6);
  const office = await createRoom(request, `Move office ${suffix}`);
  const garage = await createRoom(request, `Move garage ${suffix}`);
  const container = await createContainer(request, office.id, `Move box ${suffix}`);
  const item = await createItem(
    request,
    `Lantern ${suffix}`,
    office.id,
    container.id,
    2,
  );

  await request.patch(`/api/v1/items/${item.item.id}`, {
    data: { room_id: garage.id, storage_location_id: null },
  });
  await page.goto(`/items/${item.item.id}`);
  await page.getByRole("tab", { name: "History" }).click();
  await undoFirstMatching(page, "Moved Lantern");
  await expect(page.getByRole("link", { name: office.name }).first()).toBeVisible();

  await request.post(`/api/v1/containers/${container.id}/move`, {
    data: { room_id: garage.id, parent_id: null },
  });
  await page.goto(`/containers/${container.id}`);
  await page.getByRole("button", { name: "Movement history" }).click();
  await expect(page.getByText(/moved with it/i).first()).toBeVisible();
  await undoFirstMatching(page, "Moved container");
  await expect(page.getByRole("link", { name: office.name }).first()).toBeVisible();
});


test("creates a loan from the Loans page, blocks over-lending and reports stale stock", async ({
  page,
  request,
}) => {
  const suffix = Date.now().toString().slice(-6);
  const office = await createRoom(request, `New loan office ${suffix}`);
  const item = await createItem(
    request,
    `Tent ${suffix}`,
    office.id,
    null,
    2,
  );

  await page.goto("/loans");
  const newLoan = page.getByRole("button", { name: "New loan" }).first();
  await newLoan.click();
  await expect(page.getByRole("heading", { name: "New loan" })).toBeVisible();
  const itemSearch = page.getByLabel("Search inventory for a loan");
  await itemSearch.fill(`Missing ${suffix}`);
  await expect(page.getByText("No active items match that search.")).toBeVisible();
  await itemSearch.fill(`Tent ${suffix}`);
  await expect(
    page.getByRole("button", { name: `Choose Tent ${suffix} for a new loan` }),
  ).toBeVisible();
  await page.getByRole("button", { name: `Choose Tent ${suffix} for a new loan` }).click();
  await expect(page.getByTestId("loan-item-chosen")).toContainText(`Tent ${suffix}`);

  await page.getByLabel("Borrower").fill(`Mohsen ${suffix}`);
  await page.getByRole("button", { name: /Record loan/ }).click();
  const createdRow = page
    .locator('[data-testid="loan-row"]')
    .filter({ hasText: `Mohsen ${suffix}` });
  await expect(createdRow).toBeVisible();
  await createdRow.scrollIntoViewIfNeeded();
  await expect(createdRow.getByText(/of 1 out/)).toBeVisible();

  // Reload so the picker cannot open with a still-invalidated inventory cache
  // immediately after the first loan mutation.
  await page.reload();
  await newLoan.click();
  await itemSearch.fill(`Tent ${suffix}`);
  await page.getByRole("button", { name: `Choose Tent ${suffix} for a new loan` }).click();
  await page.getByLabel("Borrower").fill(`Alex ${suffix}`);
  await page.getByLabel("Quantity").fill("2");
  const record = page.getByRole("button", { name: /Record loan/ });
  await expect(record).toBeDisabled();
  await page.getByLabel("Quantity").fill("1");

  const raced = await request.post("/api/v1/loans", {
    data: {
      item_id: item.item.id,
      borrower_name: "Race borrower",
      quantity: 1,
      lent_on: "2026-01-01",
      request_id: crypto.randomUUID(),
    },
  });
  expect(raced.ok()).toBeTruthy();
  await record.click();
  await expect(page.getByText(/Only 0 unit\(s\) are available at home/i)).toBeVisible();

  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(newLoan).toBeFocused();
});
