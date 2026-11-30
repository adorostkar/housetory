import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { RoomRail, useRailModel } from "@/components/shell/room-rail";
import { api } from "@/lib/api";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, api: { ...actual.api, get: vi.fn() } };
});

const room = (id: string, name: string, parent_id: string | null = null) => ({
  id,
  name,
  parent_id,
  description: null,
  sort_order: 0,
  item_count: 1,
  location_count: 0,
  total_item_count: 2,
  total_location_count: 0,
  created_at: "",
  updated_at: "",
});

function Rail({ onNavigate }: { onNavigate?: () => void }) {
  return <RoomRail model={useRailModel()} onNavigate={onNavigate} />;
}

function renderRail(path: string, onNavigate?: () => void) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Rail onNavigate={onNavigate} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  vi.mocked(api.get).mockReset();
  vi.mocked(api.get).mockImplementation(async (path: string) => {
    if (path.startsWith("/properties")) return { items: [] };
    if (path.startsWith("/rooms")) {
      return { items: [room("garage", "Garage"), room("bench", "Bench corner", "garage"), room("attic", "Attic")] };
    }
    if (path.startsWith("/loans")) {
      return { items: [], total: 0, limit: 1, offset: 0, outstanding_count: 3, overdue_count: 1, on_loan_quantity: 3 };
    }
    throw new Error(`Unexpected request ${path}`);
  });
});

describe("RoomRail", () => {
  it("lists top-level rooms and marks the room an item was opened from", async () => {
    renderRail("/items/item-1?from=%2Frooms%2Fbench&from_label=Bench");
    const rail = screen.getByRole("navigation", { name: "Rooms" });

    // The nested room is not a tile; its top-level room is the current place.
    expect(await within(rail).findByRole("link", { name: "Garage" })).toHaveAttribute("aria-current", "page");
    expect(within(rail).queryByRole("link", { name: "Bench corner" })).not.toBeInTheDocument();
    expect(within(rail).getByRole("link", { name: "All" })).not.toHaveAttribute("aria-current");
    expect(await within(rail).findByRole("link", { name: /On loan.*1.*overdue/ })).toBeInTheDocument();
  });

  it("rolls the other destinations up over the rooms and back down", async () => {
    renderRail("/items");
    const rail = screen.getByRole("navigation", { name: "Rooms" });
    await within(rail).findByRole("link", { name: "Attic" });

    await userEvent.click(within(rail).getByRole("button", { name: "More" }));
    const choices = within(rail).getByTestId("rail-more");
    expect(within(choices).getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
      "/rooms", "/documents", "/purchases", "/insurance", "/stocktake", "/review", "/settings",
    ]);
    // The rooms under the choices cannot be reached.
    expect(within(rail).getByRole("link", { name: "Attic", hidden: true }).closest("[inert]")).not.toBeNull();

    await userEvent.click(within(rail).getByRole("button", { name: "Close" }));
    expect(within(rail).getByRole("button", { name: "More" })).toHaveAttribute("aria-expanded", "false");
  });

  it("starts with the More choices up on one of their pages, with the open one marked", async () => {
    renderRail("/documents");
    const rail = screen.getByRole("navigation", { name: "Rooms" });

    const choices = within(rail).getByTestId("rail-more");
    expect(within(choices).getByRole("link", { name: "Docs" })).toHaveAttribute("aria-current", "page");
    // Close brings the rooms back.
    await userEvent.click(within(rail).getByRole("button", { name: "Close" }));
    expect(within(rail).getByRole("button", { name: "More" })).toHaveAttribute("aria-expanded", "false");
  });

  it("reports a tap on a destination, also the open one, but not on More", async () => {
    const onNavigate = vi.fn();
    renderRail("/items", onNavigate);
    const rail = screen.getByRole("navigation", { name: "Rooms" });

    await userEvent.click(await within(rail).findByRole("link", { name: "Attic" }));
    expect(onNavigate).toHaveBeenCalledTimes(1);
    // The room is open now. A second tap on it still counts.
    await userEvent.click(within(rail).getByRole("link", { name: "Attic" }));
    expect(onNavigate).toHaveBeenCalledTimes(2);

    await userEvent.click(within(rail).getByRole("button", { name: "More" }));
    expect(onNavigate).toHaveBeenCalledTimes(2);
    await userEvent.click(within(within(rail).getByTestId("rail-more")).getByRole("link", { name: "Docs" }));
    expect(onNavigate).toHaveBeenCalledTimes(3);
    await userEvent.click(within(rail).getByRole("button", { name: "Close" }));
    expect(onNavigate).toHaveBeenCalledTimes(3);
  });
});
