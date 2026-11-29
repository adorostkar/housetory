import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { readRecentItems } from "@/lib/recent-items";
import { ItemDetailPage } from "@/pages/item-detail-page";

const query = (data: unknown) => ({
  data,
  isPending: false,
  isError: false,
  refetch: vi.fn(),
});

const baseItem = {
  id: "item-1",
  name: "Hammer drill",
  quantity: 1,
  on_loan_quantity: 0,
  condition: "good",
  description: "A solid drill",
  brand: "Makita",
  model: "HP-2",
  tags: [],
  is_archived: false,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T00:00:00Z",
  purchase: null,
  purchase_info_status: "unrecorded",
  purchase_info_missing_fields: [],
  warranty: null,
  category: { id: "category-1", name: "Tools", color: null },
  room: { id: "room-1", name: "Workshop" },
  location: null,
  location_path: [],
  household: null,
  property: null,
  photos: [],
  documents: [{ id: "document-1" }, { id: "document-2" }],
  import_source: null,
  storage: null as null | Record<string, unknown>,
};

const loan = {
  id: "loan-1",
  item_id: "item-1",
  borrower_name: "Mohsen",
  quantity: 1,
  returned_quantity: 0,
  outstanding_quantity: 1,
  status: "outstanding",
  lent_on: "2026-10-01",
  due_on: null,
  overdue: false,
};

const state = vi.hoisted(() => ({
  item: null as unknown,
  loans: null as unknown,
  properties: [] as Array<{ id: string; name: string }>,
}));

vi.mock("@/lib/queries", () => ({
  useCanWrite: () => true,
  useInvalidateInventory: () => vi.fn(),
  useSession: () => query({ user: { id: "user-1" }, household: { id: "house-1" } }),
  useRooms: () => query({ items: [] }),
  useProperties: () => query({ items: state.properties }),
  useLocations: () => query({ items: [] }),
  useItemHistory: () => query({ items: [] }),
  useItemLoans: () => query(state.loans),
  useItem: () => query({ item: state.item }),
}));
vi.mock("@/components/loan-dialogs", () => ({
  LendLoanDialog: ({ open }: { open: boolean }) => (open ? <div>lend dialog</div> : null),
  ReturnLoanDialog: ({ loan: returning }: { loan: { borrower_name: string } }) => (
    <div>return dialog for {returning.borrower_name}</div>
  ),
}));
vi.mock("@/components/bulk-organise-dialogs", () => ({
  BulkMoveDialog: ({
    open,
    items,
    itemName,
  }: {
    open: boolean;
    items: { id: string }[];
    itemName: string;
  }) => (open ? <div>move dialog for {itemName} ({items.map((item) => item.id).join()})</div> : null),
}));
vi.mock("@/components/item-disposition-dialog", () => ({
  ItemDispositionDialog: () => null,
}));
vi.mock("@/components/item-image-controls", () => ({
  ItemImageControls: () => null,
}));
vi.mock("@/components/item-storage-section", () => ({
  ItemStorageSection: ({ item }: { item: { storage: unknown } }) =>
    item.storage ? <div>contents panel</div> : <div>storage offer</div>,
}));
vi.mock("@/components/item-documents-manuals", () => ({
  ItemDocumentsAndManuals: () => <div>documents panel</div>,
}));
vi.mock("@/components/activity-timeline", () => ({
  ActivityTimeline: () => <div>timeline panel</div>,
}));

function Search() {
  return <output data-testid="search">{useLocation().search}</output>;
}

function renderPage(entry = "/items/item-1", presentation?: "page" | "panel") {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route
            path="/items/:itemId"
            element={
              <>
                <ItemDetailPage presentation={presentation} />
                <Search />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  state.item = baseItem;
  state.properties = [{ id: "property-1", name: "Town flat" }];
  state.loans = {
    on_loan_quantity: 0,
    available_quantity: 1,
    loans: [],
    outstanding_loan_count: 0,
  };
});

describe("ItemDetailPage", () => {
  it("switches panels, updates ?tab= and supports arrow keys", async () => {
    const user = userEvent.setup();
    renderPage();

    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Info", "Documents2", "Loans", "History",
    ]);
    expect(screen.getByRole("tab", { name: "Info" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("heading", { name: "Item details" })).toBeInTheDocument();
    expect(screen.getByText("storage offer")).toBeInTheDocument();
    expect(screen.queryByText("documents panel")).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /Documents/ }));
    expect(screen.getByText("documents panel")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Item details" })).not.toBeInTheDocument();
    expect(screen.getByTestId("search")).toHaveTextContent("?tab=documents");
    expect(screen.getByRole("tabpanel")).toHaveAccessibleName(/Documents/);

    screen.getByRole("tab", { name: /Documents/ }).focus();
    await user.keyboard("{ArrowRight}{ArrowRight}");
    expect(screen.getByRole("tab", { name: "History" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("timeline panel")).toBeInTheDocument();
    expect(screen.getByTestId("search")).toHaveTextContent("?tab=history");
  });

  it("keeps old ?tab=details links working and puts Contents first for storage items", () => {
    const plain = renderPage("/items/item-1?tab=details");
    expect(screen.getByRole("tab", { name: "Info" })).toHaveAttribute("aria-selected", "true");
    plain.unmount();

    state.item = { ...baseItem, storage: { active: true, item_count: 3 } };
    renderPage();
    expect(screen.getAllByRole("tab")[0]).toHaveTextContent("Contents3");
    expect(screen.getAllByRole("tab")[0]).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("contents panel")).toBeInTheDocument();
    expect(screen.queryByText("storage offer")).not.toBeInTheDocument();
  });

  it("shows the name beside the photo and one place row with Move and Lend", async () => {
    renderPage("/items/item-1?from=%2Fitems%3Fq%3Ddrill&from_label=Items");
    const photos = screen.getByTestId("item-photos");
    expect(within(photos).getByRole("heading", { level: 1, name: "Hammer drill" })).toBeVisible();
    expect(within(photos).getByText("1 piece · Tools · Makita HP-2")).toBeVisible();
    expect(within(photos).getByRole("button", { name: "Manage photos" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Back to Items" })).toHaveAttribute(
      "href", "/items?q=drill",
    );
    expect(screen.getByRole("link", { name: "Edit" })).toHaveAttribute(
      "href", expect.stringMatching(/^\/items\/item-1\/edit\?from=/),
    );

    const place = screen.getByRole("region", { name: "Place and availability" });
    expect(within(place).getByRole("link", { name: "Workshop" })).toHaveAttribute(
      "href", "/rooms/room-1",
    );
    // No labels and no "Here": an item that is not lent says nothing about loans.
    expect(place).not.toHaveTextContent("Lives in");
    expect(place).not.toHaveTextContent("Right now");
    expect(place).not.toHaveTextContent("Here");
    expect(place).not.toHaveTextContent("on loan");

    await userEvent.click(within(place).getByRole("button", { name: "Move" }));
    expect(screen.getByText("move dialog for Hammer drill (item-1)")).toBeVisible();
    await userEvent.click(within(place).getByRole("button", { name: "Lend" }));
    expect(screen.getByText("lend dialog")).toBeVisible();

    // Opening the item is remembered on this device for the Recent order.
    expect(Object.keys(readRecentItems({ userId: "user-1", householdId: "house-1" }))).toEqual([
      "item-1",
    ]);
  });

  it("names the property in the place row only when the household has several", () => {
    state.item = {
      ...baseItem,
      household: { id: "house-1", name: "Our household" },
      property: { id: "property-1", name: "Town flat" },
    };
    const one = renderPage();
    const single = screen.getByTestId("item-location-row");
    expect(single).toHaveTextContent("Workshop");
    expect(single).not.toHaveTextContent("Town flat");
    expect(single).not.toHaveTextContent("Our household");
    one.unmount();

    state.properties = [
      { id: "property-1", name: "Town flat" },
      { id: "property-2", name: "Summer house" },
    ];
    renderPage();
    const several = screen.getByTestId("item-location-row");
    expect(several).toHaveTextContent("Town flat");
    expect(several).toHaveTextContent("Workshop");
    expect(several).not.toHaveTextContent("Our household");
  });

  it("says who the item is on loan to and returns it from the same place", async () => {
    state.item = { ...baseItem, on_loan_quantity: 1 };
    state.loans = {
      on_loan_quantity: 1,
      available_quantity: 0,
      loans: [loan],
      outstanding_loan_count: 1,
    };
    renderPage();
    const place = screen.getByRole("region", { name: "Place and availability" });
    expect(place).toHaveTextContent("On loan to Mohsen");
    // Nothing is left to lend, so only Move stays beside the place.
    expect(screen.getByRole("button", { name: "Move" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Lend" })).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Loans/ })).toHaveTextContent("Loans1");

    await userEvent.click(screen.getByRole("button", { name: "Return" }));
    expect(screen.getByText("return dialog for Mohsen")).toBeVisible();
  });

  it("keeps Lend beside the place while some units are still here", () => {
    state.item = { ...baseItem, quantity: 3, on_loan_quantity: 1 };
    state.loans = {
      on_loan_quantity: 1,
      available_quantity: 2,
      loans: [{ ...loan, quantity: 1 }],
      outstanding_loan_count: 1,
    };
    renderPage();
    const place = screen.getByRole("region", { name: "Place and availability" });
    expect(place).toHaveTextContent("1 of 3 on loan to Mohsen");
    expect(place).toHaveTextContent("owned 3 · here 2 · on loan 1");
    expect(within(place).getByRole("button", { name: "Lend" })).toBeEnabled();
  });

  it("shows Condition only when one is recorded", () => {
    const recorded = renderPage();
    expect(screen.getByText("Condition")).toBeVisible();
    expect(screen.getByText("Good")).toBeVisible();
    recorded.unmount();

    state.item = { ...baseItem, condition: "unknown" };
    renderPage();
    expect(screen.getByText("Quantity")).toBeVisible();
    expect(screen.queryByText("Condition")).not.toBeInTheDocument();
    expect(screen.queryByText("Not set")).not.toBeInTheDocument();
  });

  it("reads Close in the side panel", () => {
    renderPage("/items/item-1", "panel");
    expect(screen.getByRole("link", { name: "Close" })).toHaveAttribute("href", "/items");
    expect(screen.queryByRole("link", { name: "All items" })).not.toBeInTheDocument();
  });
});
