import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { AddItemsProvider } from "@/components/add-items";
import { api, ApiError } from "@/lib/api";
import { createToolRun } from "@/lib/assistant-tools";
import { SearchSessionProvider, useSearchSession } from "@/lib/search-session";
import { AssistantConversationProvider } from "@/lib/assistant-conversation";
import { useRegisterAssistantPageContext } from "@/lib/assistant-page-context";
import type { AiStatus, ItemSummary, SearchQueryResponse } from "@/lib/types";
import { AssistantPage } from "@/pages/assistant-page";
import { toast } from "sonner";

vi.mock("@/lib/queries", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/queries")>(),
  useCaptureReviews: () => ({ data: [], isError: false }),
}));

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      get: vi.fn(),
      post: vi.fn(),
      postForm: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

vi.mock("@/lib/assistant-tools", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/assistant-tools")>(),
  createToolRun: vi.fn(),
}));

vi.mock("@/components/assistant-document-review", () => ({
  AssistantDocumentReview: ({ id }: { id: string }) => <div>Document review {id}</div>,
}));

vi.mock("@/components/assistant-import-review", () => ({
  AssistantImportReview: ({ id }: { id: string }) => <div>Item review {id}</div>,
}));

const aiStatus: AiStatus = {
  provider: "ollama",
  mode: "local",
  source: "database",
  task: "assistant",
  provider_id: null,
  provider_label: "Local Ollama",
  capabilities: ["text", "structured"],
  model: "local-model",
  configured: true,
  available: true,
  catalog_checked: true,
  catalog_count: 1,
  cloud_enabled: false,
  cloud_consent: false,
  data_leaves_server: false,
  error: null,
  privacy_note:
    "Local inference is used. Household content stays on this host.",
};

const unconfiguredAiStatus: AiStatus = {
  ...aiStatus, configured: false, available: false, model: null,
  error: "Configure an Assistant model to use AI for typed requests.",
};

const item: ItemSummary = {
  id: "item-drill",
  name: "Heavy drill",
  description: null,
  brand: "Makita",
  model: "HP-2",
  quantity: 2,
  on_loan_quantity: 1,
  condition: "good",
  is_archived: false,
  room: { id: "room-1", name: "Workshop" },
  location: {
    id: "box-1",
    name: "Power tools",
    kind: "box",
    parent_id: null,
    identifier: "BOX-006",
    container_type: "box",
    is_container: true,
  },
  location_path: [
    {
      id: "box-1",
      name: "Power tools",
      kind: "box",
      parent_id: null,
      identifier: "BOX-006",
      container_type: "box",
      is_container: true,
    },
  ],
  category: null,
  tags: [],
  primary_photo: null,
  purchase: null,
  purchase_info_status: "unrecorded",
  purchase_info_missing_fields: [],
  warranty: null,
  current_value_cents: null,
  current_value_currency: "USD",
  current_value_basis: null,
  current_value_total_cents: null,
  current_value_estimated_at: null,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

const firstAnswer: SearchQueryResponse = {
  query: "where is my heavy drill",
  mode: "direct",
  ai_used: false,
  ai_attempted: false,
  direct_match: true,
  ambiguous: false,
  needs_clarification: false,
  answer:
    "Alex has 1 of your 2 units of Makita Heavy drill. Due 15 Nov 2026. The other 1 is at home in Workshop → BOX-006 · Power tools.",
  answer_kind: "locate_item",
  interpretation: "item: heavy drill",
  filters: {
    q: "heavy drill",
    property_id: null,
    room_id: null,
    room_name: null,
    exclude_room_id: null,
    location_id: null,
    location_name: null,
    category_id: null,
    category_name: null,
    tag: null,
    missing_purchase: false,
    missing_purchase_date: false,
    missing_purchase_price: false,
    purchase_info_status: null,
    missing_serial: false,
    warranty_status: null,
    purchased_after: null,
    purchased_before: null,
    min_purchase_cents: null,
    max_purchase_cents: null,
    sort: "relevance",
  },
  items: [item],
  quick_results: [],
  borrowed: [],
  borrowed_total: 0,
  total: 1,
  documents: [],
  locations: [],
  references: [
    {
      type: "item",
      id: "item-drill",
      title: "Heavy drill",
      subtitle: "Workshop",
      url: "/items/item-drill",
    },
    {
      type: "loan",
      id: "loan-1",
      title: "Heavy drill loan to Alex",
      subtitle: "1 on loan",
      url: "/loans/loan-1",
    },
  ],
  notices: [],
  facts: { total: 1 },
  tool: "locate_item",
  ai_status: aiStatus,
  context: {
    scope_key: "|",
    last_query: "where is my heavy drill",
    resolved_items: [{ id: "item-drill", name: "Heavy drill" }],
    candidate_items: [{ id: "item-drill", name: "Heavy drill" }],
    loans: [
      {
        id: "loan-1",
        item_id: "item-drill",
        item_name: "Heavy drill",
        borrower_name: "Alex",
      },
    ],
  },
  scope_label: "All my places",
  households: [],
  property: null,
};

const secondAnswer: SearchQueryResponse = {
  ...firstAnswer,
  query: "when is it due?",
  answer: "That loan is recorded as due on 2026-11-15.",
  mode: "ai",
  ai_used: true,
  ai_attempted: true,
  tool: "locate_item",
};

const sessionState = {
  authenticated: true,
  setup_required: false,
  user: {
    id: "user-1",
    name: "Owner",
    email: "owner@example.com",
    created_at: "2026-01-01T00:00:00Z",
  },
  household: {
    id: "house-1",
    name: "Home",
    default_currency: "USD",
    warranty_reminder_days: 30,
  },
  role: "owner",
  households: [],
};

function renderPage(
  entry: string,
  initialRequest?: NonNullable<React.ComponentProps<typeof AssistantPage>>["initialRequest"],
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <SearchSessionProvider>
          <AssistantConversationProvider>
            <AddItemsProvider>
              <AssistantPage
                embedded={Boolean(initialRequest)}
                initialRequest={initialRequest}
                onInitialRequestHandled={() => undefined}
              />
            </AddItemsProvider>
          </AssistantConversationProvider>
        </SearchSessionProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  // These existing journeys exercise the retained local/offline conversation flow.
  vi.mocked(createToolRun).mockReset().mockRejectedValue(
    new ApiError(409, "assistant_tools_unavailable", "AI is unavailable; use local controls."),
  );
  window.sessionStorage.clear();
  window.localStorage.removeItem("housetory-search-scope");
  vi.mocked(api.get).mockReset();
  vi.mocked(api.post).mockReset();
  vi.mocked(api.get).mockImplementation(async (path) => {
    if (path.startsWith("/assistant/runs")) return [];
    if (path.startsWith("/search/scopes")) return { items: [] };
    if (path.startsWith("/auth/session")) return sessionState;
    return aiStatus;
  });
  vi.mocked(api.post)
    .mockResolvedValueOnce(firstAnswer)
    .mockResolvedValueOnce(secondAnswer);
  vi.mocked(api.postForm).mockReset();
});

describe("AssistantPage", () => {
  it("links the located item and carrier without treating separate loans or take-outs as contents", async () => {
    const query = "Where are the cables?";
    const cable = { type: "item", id: "cable", title: "USB cables", url: "/items/cable" };
    vi.mocked(createToolRun).mockResolvedValue({
      id: "location", parent_id: null, household_id: "home", property_id: null,
      query, state: "completed", generation: 1, message: "Your cables are in three places.",
      model_calls: 3, max_model_calls: 8, can_retry: false, worker_available: null,
      steps: [{
        call: { name: "search_items", arguments: {} },
        result: { summary: "Matches", references: [cable, { ...cable, id: "other", title: "Cable ties" }] },
      }, {
        call: { name: "locate_item", arguments: { item_id: cable.id } },
        result: { summary: "Located", references: [cable], facts: { whereabouts: {
          item_id: cable.id, owned_quantity: 4, at_home_quantity: 0, home_path: "Old shelf",
          with_container: { item_id: "case", location_id: "storage", name: "Case", quantity: 2,
            actor_name: "Pat", whereabouts: "Office" },
          take_outs: [{ quantity: 1, actor_name: "Pat", whereabouts: "Car" }],
          on_loan_quantity: 1, loans: [{ borrower_name: "Sam", outstanding_quantity: 1 }],
        } } },
      }],
    });
    renderPage("/assistant", { id: "where", text: query });
    expect(await screen.findByText("2 × Office → Case")).toBeVisible();
    expect(screen.getByText("1 × Car")).toBeVisible();
    expect(screen.getByText("1 × On loan to Sam")).toBeVisible();
    expect(screen.queryByText(/Old shelf/)).toBeNull();
    expect(screen.getByRole("link", { name: "View item" })).toHaveAttribute("href", "/items/cable?household_id=home");
    expect(screen.getByRole("link", { name: "View case" })).toHaveAttribute("href", "/items/case?household_id=home");
  });

  it("reopens a prepared action from the proposal itself when its conversation is not loaded", async () => {
    const proposal = {
      id: "old-proposal", kind: "edit_item", state: "ready", scope_label: "Home",
      targets: [{ id: "item-drill", name: "Heavy drill" }], before: { name: "Heavy drill" },
      changes: { name: "Cordless drill" }, destination: null,
    };
    vi.mocked(api.get).mockImplementation(async (path) => {
      if (path === "/assistant/actions/proposals/old-proposal") return proposal;
      if (path.startsWith("/assistant/runs")) return [];
      if (path.startsWith("/search/scopes")) return { items: [] };
      if (path.startsWith("/auth/session")) return sessionState;
      return aiStatus;
    });
    vi.mocked(api.post).mockReset().mockResolvedValue({ message: "Item updated." });
    renderPage("/assistant", {
      id: "reopen-old", text: "", capture: { kind: "action", id: "old-proposal" },
    });
    const card = await screen.findByLabelText("Action review");
    expect(card).toHaveTextContent("Heavy drill");
    expect(createToolRun).not.toHaveBeenCalled();
    expect(api.post).not.toHaveBeenCalled();
    await userEvent.click(within(card).getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(
      "/assistant/actions/proposals/old-proposal/apply",
      { request_id: "old-proposal" }, expect.anything(),
    ));
    expect(await within(card).findByText("Item updated.")).toBeVisible();
    expect(createToolRun).not.toHaveBeenCalled();
  });

  it("shows the source of a manual to save and carries on by itself once it is applied", async () => {
    const proposal = {
      id: "save-1", kind: "save_manual", state: "ready", scope_label: "Home",
      targets: [{ id: "item-meter", name: "Multimeter" }], destination: null,
      before: { manufacturer: "AstroAI", model_identifier: "M6K0R", variant: null },
      changes: {
        item_id: "item-meter", candidate_id: "candidate-1", title: "AstroAI M6K0R user manual",
        publisher: "AstroAI", model_coverage: ["M6K0R"],
        source_url: "https://www.astroai.example/support/M6K0R",
        file_url: "https://www.astroai.example/files/M6K0R-EN.pdf",
      },
    };
    const source = { title: "AstroAI M6K0R user manual", url: proposal.changes.source_url, publisher: "AstroAI" };
    const run = {
      id: "run-1", parent_id: null, household_id: "house-1", property_id: null,
      query: "How do I check the amp?", state: "awaiting_approval", generation: 1,
      message: "I found the manual online.", answer: "I found the manual online.",
      steps: [
        { call: { name: "find_manuals_online", arguments: {} },
          result: { summary: "1 online candidate.", references: [], web_sources: [source] } },
        { call: { name: "prepare_action", arguments: {} },
          result: { summary: "Proposal ready.", references: [], proposal } },
      ],
      model_calls: 3, max_model_calls: 8, can_retry: false, worker_available: null,
    };
    vi.mocked(createToolRun).mockResolvedValue(run);
    vi.mocked(api.post).mockReset().mockResolvedValue({ message: "Saved the manual." });
    renderPage("/assistant", { id: "manual-online", text: run.query });
    const card = await screen.findByLabelText("Action review");
    expect(card).toHaveTextContent("Check that this manual is for your exact model");
    expect(card).toHaveTextContent("AstroAI M6K0R");
    expect(within(card).getByRole("link", { name: proposal.changes.file_url }))
      .toHaveAttribute("href", proposal.changes.file_url);
    // A manual proposal has nothing to edit: it is applied or cancelled.
    expect(within(card).queryByRole("button", { name: /Edit/ })).not.toBeInTheDocument();
    expect(within(screen.getByLabelText("Online sources")).getByRole("link", { name: source.title }))
      .toHaveAttribute("href", source.url);
    vi.mocked(createToolRun).mockResolvedValue({
      ...run, id: "run-2", parent_id: "run-1", query: "Continue.", state: "completed",
      message: "Connect the meter in series.", answer: "Connect the meter in series.", steps: [],
    });
    await userEvent.click(within(card).getByRole("button", { name: "Apply" }));
    expect(await within(card).findByText("Saved the manual.")).toBeVisible();
    await waitFor(() => expect(createToolRun).toHaveBeenLastCalledWith(
      expect.objectContaining({ parent_id: "run-1", query: "Continue.", applied_proposal_id: "save-1" }),
      expect.any(AbortSignal),
    ));
    expect(await screen.findByText("Connect the meter in series.")).toBeVisible();
  });

  it("shows the picture and the item of a picture proposal, and saves nothing before Apply", async () => {
    const proposal = {
      id: "picture-1", kind: "attach_item_image", state: "ready", scope_label: "Home",
      targets: [{ id: "item-drill", name: "Heavy drill" }], destination: null,
      before: { image: "a reference image" },
      changes: {
        item_id: "item-drill", image_id: "image-9",
        thumbnail_url: "/api/v1/item-images/image-9/thumbnail",
        source_name: "shop.example", source_page_url: "https://shop.example/p/1",
      },
    };
    const run = {
      id: "run-picture", parent_id: null, household_id: "house-1", property_id: null,
      query: "Add photo from this link to the item", state: "awaiting_approval", generation: 1,
      message: "The picture is ready to check.", answer: "The picture is ready to check.",
      steps: [{
        call: { name: "attach_item_image_from_link", arguments: { item_id: "item-drill" } },
        result: { summary: "Picture ready.", references: [], proposal },
      }],
      model_calls: 2, max_model_calls: 8, can_retry: false, worker_available: null,
    };
    vi.mocked(createToolRun).mockResolvedValue(run);
    vi.mocked(api.post).mockReset().mockResolvedValue({ message: "Added the picture to Heavy drill." });
    renderPage("/assistant", { id: "picture", text: run.query });
    const card = await screen.findByLabelText("Action review");
    // The picture, the item it is for, where it is from and what it replaces.
    expect(within(card).getByRole("img", { name: "The picture for Heavy drill" }))
      .toHaveAttribute("src", proposal.changes.thumbnail_url);
    expect(within(card).getByRole("link", { name: "Heavy drill" })).toHaveAttribute("href", "/items/item-drill");
    expect(within(card).getByRole("link", { name: "shop.example" }))
      .toHaveAttribute("href", "https://shop.example/p/1");
    expect(card).toHaveTextContent("a reference image on the item");
    expect(card).toHaveTextContent("Nothing is saved before that.");
    // Nothing to edit: the picture is applied or cancelled.
    expect(within(card).queryByRole("button", { name: /Edit/ })).not.toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Cancel proposal" })).toBeEnabled();
    // The picture is applied only after this browser has shown it.
    expect(within(card).getByRole("button", { name: "Apply" })).toBeDisabled();
    fireEvent.load(within(card).getByRole("img", { name: "The picture for Heavy drill" }));
    expect(api.post).not.toHaveBeenCalled();
    await userEvent.click(within(card).getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(
      "/assistant/actions/proposals/picture-1/apply", expect.anything(), expect.anything(),
    ));
    expect(await within(card).findByText("Added the picture to Heavy drill.")).toBeVisible();
  });

  it("does not apply a picture proposal whose picture could not be shown", async () => {
    const proposal = {
      id: "picture-2", kind: "attach_item_image", state: "ready", scope_label: "Home",
      targets: [{ id: "item-drill", name: "Heavy drill" }], destination: null, before: { image: null },
      changes: { item_id: "item-drill", image_id: "image-9", thumbnail_url: "/api/v1/item-images/image-9/thumbnail", source_name: "shop.example" },
    };
    vi.mocked(createToolRun).mockResolvedValue({
      id: "run-picture-2", parent_id: null, household_id: "house-1", property_id: null,
      query: "Add photo from this link to the item", state: "awaiting_approval", generation: 1,
      message: "The picture is ready to check.", answer: "The picture is ready to check.",
      steps: [{
        call: { name: "attach_item_image_from_link", arguments: { item_id: "item-drill" } },
        result: { summary: "Picture ready.", references: [], proposal },
      }],
      model_calls: 2, max_model_calls: 8, can_retry: false, worker_available: null,
    });
    vi.mocked(api.post).mockReset().mockResolvedValue({ id: "picture-2", state: "cancelled" });
    renderPage("/assistant", { id: "picture-2", text: "Add photo from this link to the item" });
    const card = await screen.findByLabelText("Action review");
    fireEvent.error(within(card).getByRole("img", { name: "The picture for Heavy drill" }));
    expect(within(card).getByRole("alert")).toHaveTextContent("The picture could not be shown, so it cannot be applied.");
    expect(within(card).getByRole("button", { name: "Apply" })).toBeDisabled();
    fireEvent.click(within(card).getByRole("button", { name: "Apply" }));
    expect(api.post).not.toHaveBeenCalled();
    // The proposal can still be cancelled.
    await userEvent.click(within(card).getByRole("button", { name: "Cancel proposal" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(
      "/assistant/actions/proposals/picture-2/cancel", undefined, expect.anything(),
    ));
  });

  it.each([
    ["Product picture (shown as a reference image)", "/items/item-drill/image/upload", "file"],
    ["My own photo of this item", "/items/item-drill/photos", "files"],
  ])("puts a pasted image on the item of the page only after a confirmation: %s", async (kind, path, field) => {
    const user = userEvent.setup();
    // The test browser cannot make a preview address for a file, so one is stood in.
    const original = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
    URL.createObjectURL = vi.fn(() => "blob:pasted");
    URL.revokeObjectURL = vi.fn();
    onTestFinished(() => {
      URL.createObjectURL = original.create;
      URL.revokeObjectURL = original.revoke;
    });
    function ItemPage() {
      useRegisterAssistantPageContext([{ kind: "item", id: item.id, name: item.name }]);
      return <AssistantPage embedded onInitialRequestHandled={() => undefined} />;
    }
    vi.mocked(api.postForm).mockResolvedValue({});
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={[`/items/${item.id}`]}>
          <SearchSessionProvider>
            <AssistantConversationProvider>
              <AddItemsProvider><ItemPage /></AddItemsProvider>
            </AssistantConversationProvider>
          </SearchSessionProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const input = await screen.findByRole("textbox", { name: "Ask the Housetory assistant" });
    const pasted = new File(["png"], "copied.png", { type: "image/png" });
    fireEvent.paste(input, { clipboardData: { files: [pasted] } });
    await user.click(await screen.findByRole("radio", { name: `Picture for ${item.name}` }));
    await user.click(screen.getByRole("button", { name: "Send question" }));

    // The picture and the item are shown first. Nothing is sent yet.
    const confirm = await screen.findByRole("group", { name: "Confirm the picture for this item" });
    expect(within(confirm).getByRole("img", { name: `The picture that will be added to ${item.name}` }))
      .toHaveAttribute("src", "blob:pasted");
    expect(within(confirm).getByRole("link", { name: item.name })).toHaveAttribute("href", `/items/${item.id}`);
    expect(api.postForm).not.toHaveBeenCalled();

    // Cancel: nothing is saved, and the image is still attached.
    await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("group", { name: "Confirm the picture for this item" })).not.toBeInTheDocument();
    expect(api.postForm).not.toHaveBeenCalled();
    expect(screen.getByText("copied.png")).toBeVisible();

    // Confirm: saved on that item, as the kind the user chose.
    await user.click(screen.getByRole("button", { name: "Send question" }));
    const again = await screen.findByRole("group", { name: "Confirm the picture for this item" });
    await user.click(within(again).getByRole("radio", { name: kind }));
    // The picture is saved only after this browser has shown it.
    expect(within(again).getByRole("button", { name: "Add picture" })).toBeDisabled();
    fireEvent.load(within(again).getByRole("img"));
    await user.click(within(again).getByRole("button", { name: "Add picture" }));
    await waitFor(() => expect(api.postForm).toHaveBeenCalledWith(path, expect.any(FormData)));
    expect((vi.mocked(api.postForm).mock.calls[0]?.[1] as FormData).get(field)).toBeInstanceOf(File);
    await waitFor(() => expect(screen.queryByText("copied.png")).not.toBeInTheDocument());
    expect(createToolRun).not.toHaveBeenCalled();
  });

  it("does not put an image on the item when it cannot be shown first", async () => {
    const user = userEvent.setup();
    const original = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
    URL.createObjectURL = vi.fn(() => "blob:unreadable");
    URL.revokeObjectURL = vi.fn();
    onTestFinished(() => {
      URL.createObjectURL = original.create;
      URL.revokeObjectURL = original.revoke;
    });
    function ItemPage() {
      useRegisterAssistantPageContext([{ kind: "item", id: item.id, name: item.name }]);
      return <AssistantPage embedded onInitialRequestHandled={() => undefined} />;
    }
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={[`/items/${item.id}`]}>
          <SearchSessionProvider>
            <AssistantConversationProvider>
              <AddItemsProvider><ItemPage /></AddItemsProvider>
            </AssistantConversationProvider>
          </SearchSessionProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const input = await screen.findByRole("textbox", { name: "Ask the Housetory assistant" });
    fireEvent.paste(input, { clipboardData: { files: [new File(["heic"], "copied.heic", { type: "image/heic" })] } });
    await user.click(await screen.findByRole("radio", { name: `Picture for ${item.name}` }));
    await user.click(screen.getByRole("button", { name: "Send question" }));
    const confirm = await screen.findByRole("group", { name: "Confirm the picture for this item" });
    fireEvent.error(within(confirm).getByRole("img"));
    expect(within(confirm).getByRole("alert")).toHaveTextContent("This picture cannot be shown here");
    expect(within(confirm).getByRole("button", { name: "Add picture" })).toBeDisabled();
    fireEvent.click(within(confirm).getByRole("button", { name: "Add picture" }));
    expect(api.postForm).not.toHaveBeenCalled();
    expect(within(confirm).getByRole("button", { name: "Cancel" })).toBeEnabled();
  });

  it("shows a prepared proposal only when the request has ended, and says that work goes on", async () => {
    const proposal = {
      id: "identity-1", kind: "confirm_manual_identity", state: "ready", scope_label: "Home",
      targets: [{ id: "item-meter", name: "Multimeter" }], destination: null,
      before: { item_brand: "AstroAI", item_model: "M6K0R" },
      changes: { item_id: "item-meter", manufacturer: "AstroAI", model_identifier: "M6K0R", variant: null },
    };
    // The proposal is prepared while the assistant still writes its answer.
    const running = {
      id: "run-1", parent_id: null, household_id: "house-1", property_id: null,
      query: "How do I check the amp?", state: "running", generation: 1,
      message: "The model needs more time. Still working (attempt 2 of 4).", answer: null,
      steps: [{ call: { name: "find_manuals_online", arguments: {} },
        result: { summary: "Not confirmed.", references: [], proposal } }],
      model_calls: 3, max_model_calls: 8, continued: 1, can_retry: false, worker_available: true,
    };
    let runs: unknown[] = [];
    vi.mocked(api.get).mockImplementation(async (path) => {
      if (path.startsWith("/assistant/runs")) return runs;
      if (path.startsWith("/search/scopes")) return { items: [] };
      if (path.startsWith("/auth/session")) return sessionState;
      return aiStatus;
    });
    vi.mocked(createToolRun).mockResolvedValue(running);
    vi.mocked(api.post).mockReset().mockResolvedValue({ message: "Confirmed AstroAI M6K0R." });
    renderPage("/assistant", { id: "manual-running", text: running.query });
    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent("Working on your request…");
    expect(status).toHaveTextContent("A proposal is prepared. It appears for your review when the assistant has finished.");
    expect(status).toHaveTextContent("This takes longer than usual.");
    expect(screen.queryByLabelText("Action review")).not.toBeInTheDocument();
    // The request ends. Only now the card is there.
    runs = [{ ...running, state: "awaiting_approval", answer: "Please check the card.", message: "Please check the card." }];
    const card = await screen.findByLabelText("Action review", {}, { timeout: 5000 });
    expect(card).toHaveTextContent("Applying confirms this as the exact product");
    expect(screen.queryByText("Working on your request…")).not.toBeInTheDocument();
    vi.mocked(createToolRun).mockResolvedValue({
      ...running, id: "run-2", parent_id: "run-1", query: "Continue.", state: "completed",
      message: "I found the manual.", answer: "I found the manual.", steps: [], continued: 0,
    });
    await userEvent.click(within(card).getByRole("button", { name: "Apply" }));
    expect(await within(card).findByText("Confirmed AstroAI M6K0R.")).toBeVisible();
    await waitFor(() => expect(createToolRun).toHaveBeenLastCalledWith(
      expect.objectContaining({ parent_id: "run-1", query: "Continue.", applied_proposal_id: "identity-1" }),
      expect.any(AbortSignal),
    ));
  });

  it("waits for a newer running request to end before it carries on after Apply of an earlier card", async () => {
    const proposal = {
      id: "identity-1", kind: "confirm_manual_identity", state: "ready", scope_label: "Home",
      targets: [{ id: "item-meter", name: "Multimeter" }], destination: null,
      before: { item_brand: "AstroAI", item_model: "M6K0R" },
      changes: { item_id: "item-meter", manufacturer: "AstroAI", model_identifier: "M6K0R", variant: null },
    };
    const earlier = {
      id: "run-1", parent_id: null, household_id: "house-1", property_id: null,
      query: "How do I check the amp?", state: "awaiting_approval", generation: 1,
      message: "Please check the card.", answer: "Please check the card.",
      steps: [{ call: { name: "find_manuals_online", arguments: {} },
        result: { summary: "Not confirmed.", references: [], proposal } }],
      model_calls: 3, max_model_calls: 8, can_retry: false, worker_available: true,
    };
    const newer = {
      ...earlier, id: "run-2", parent_id: "run-1", query: "Where is the meter?", state: "running",
      message: "Working.", answer: null, steps: [],
    };
    let runs: unknown[] = [earlier];
    vi.mocked(api.get).mockImplementation(async (path) => {
      if (path.startsWith("/assistant/runs")) return runs;
      if (path.startsWith("/search/scopes")) return { items: [] };
      if (path.startsWith("/auth/session")) return sessionState;
      return aiStatus;
    });
    vi.mocked(createToolRun).mockImplementation(async () => {
      runs = [earlier, newer];
      return newer;
    });
    vi.mocked(api.post).mockReset().mockResolvedValue({ message: "Confirmed AstroAI M6K0R." });
    renderPage("/assistant", { id: "manual-newer", text: newer.query });
    const card = await screen.findByLabelText("Action review");
    await waitFor(() => expect(screen.getByText("Working on your request…")).toBeVisible());
    await userEvent.click(within(card).getByRole("button", { name: "Apply" }));
    expect(await within(card).findByText("Confirmed AstroAI M6K0R.")).toBeVisible();
    expect(createToolRun).toHaveBeenCalledTimes(1);
    // The newer request ends. Only now the conversation goes on.
    vi.mocked(createToolRun).mockResolvedValue({
      ...newer, id: "run-3", parent_id: "run-2", query: "Continue.", state: "completed",
      message: "I found the manual.", answer: "I found the manual.",
    });
    runs = [earlier, { ...newer, state: "completed", message: "In the garage.", answer: "In the garage." }];
    await waitFor(() => expect(createToolRun).toHaveBeenLastCalledWith(
      expect.objectContaining({ query: "Continue.", applied_proposal_id: "identity-1" }),
      expect.any(AbortSignal),
    ), { timeout: 5000 });
  });

  it("opens a notification's exact capture inline without submitting another request or showing the capture queue", async () => {
    renderPage("/assistant", {
      id: "notification-older", text: "", capture: { kind: "items", id: "older-import" },
    });
    expect(await screen.findByText("Item review older-import")).toBeVisible();
    expect(screen.getByLabelText("Assistant capture status")).toContainElement(
      screen.getByText("Item review older-import"),
    );
    expect(screen.queryByText("Pending captures", { exact: true })).not.toBeInTheDocument();
    expect(createToolRun).not.toHaveBeenCalled();
    expect(api.postForm).not.toHaveBeenCalled();
  });

  it("uses durable tools directly, retains panel context and isolates fresh header topics", async () => {
    const user = userEvent.setup();
    const toolRun = {
      id: "run-1", parent_id: null, household_id: "house-1", property_id: null,
      query: "Where is my drill?", state: "completed", generation: 1,
      message: "The drill is in Workshop.", steps: [],
      model_calls: 2, max_model_calls: 8, can_retry: false, worker_available: null,
    };
    vi.mocked(createToolRun).mockResolvedValue(toolRun);
    renderPage("/assistant", { id: "tools-header", text: toolRun.query });
    expect(await screen.findByText("The drill is in Workshop.")).toBeVisible();
    expect(createToolRun).toHaveBeenCalledWith(
      expect.objectContaining({ require_review: true }), expect.any(AbortSignal),
    );
    expect(vi.mocked(createToolRun).mock.calls[0]?.[0]).not.toHaveProperty("parent_id");
    expect(api.post).not.toHaveBeenCalled();
    expect(createToolRun).toHaveBeenCalledWith(
      expect.not.objectContaining({ capture_context: expect.anything() }), expect.any(AbortSignal),
    );
    vi.mocked(createToolRun).mockResolvedValue({ ...toolRun, id: "run-2", query: "What about its history?" });
    const input = screen.getByRole("textbox", { name: "Ask the Housetory assistant" });
    await user.type(input, "What about its history?");
    await user.click(screen.getByRole("button", { name: "Send question" }));
    await waitFor(() => expect(createToolRun).toHaveBeenLastCalledWith(
      expect.objectContaining({ parent_id: "run-1", query: "What about its history?" }), expect.any(AbortSignal),
    ));
    expect(api.post).not.toHaveBeenCalled();
  });

  it.each([
    ["the current household", "house-1"],
    ["another household of the account", "house-2"],
  ])("opens a found manual as the file itself, with page citations, for %s", async (_label, household) => {
    const manual = {
      document_id: "doc-manual", title: "ASIM6K0R-EN-v2", url: "/documents/doc-manual/view",
      download_url: "/api/v1/documents/doc-manual/file", details_url: "/documents/doc-manual",
      state: "readable" as const, pages: 25, pages_read: 20,
    };
    const scan = {
      document_id: "doc-scan", title: "Quick start scan", url: "/documents/doc-scan/view",
      download_url: "/api/v1/documents/doc-scan/file", details_url: "/documents/doc-scan",
      state: "ocr_failed" as const,
    };
    const references = [
      { id: "item-meter", title: "Multimeter", url: "/items/item-meter" },
      { id: "doc-manual", title: "ASIM6K0R-EN-v2", url: "/documents/doc-manual" },
      { id: "doc-scan", title: "Quick start scan", url: "/documents/doc-scan" },
    ];
    const answer = "Turn the dial to the A setting and use the 10 A terminal (ASIM6K0R-EN-v2, page 11).";
    vi.mocked(createToolRun).mockResolvedValue({
      id: "run-manual", parent_id: null, household_id: household, property_id: null,
      query: "How do I check amperage?", state: "completed", generation: 1,
      message: answer, answer,
      steps: [{
        call: { name: "read_manual", arguments: { item_id: "item-meter" } },
        result: {
          summary: "Returned pages 1-20 of ASIM6K0R-EN-v2.", references,
          manuals: [manual, scan],
          // A run stored by an earlier version kept its citations with the step.
          citations: [{
            document_id: "doc-manual", document_title: "ASIM6K0R-EN-v2", page: null,
            section: "Excerpt 2", excerpt: "Connect the leads in series with the load.",
            url: "/api/v1/documents/doc-manual/file",
          }],
        },
      }],
      // The pages the answer rests on: one with words quoted from the page, one without.
      citations: [{
        document_id: "doc-manual", document_title: "ASIM6K0R-EN-v2", page: 11, section: null,
        excerpt: "Connect the meter in series to the circuit being tested",
        url: "/documents/doc-manual/view?page=11",
      }, {
        document_id: "doc-older", document_title: "Quick guide", page: 3, section: null,
        excerpt: "", url: "/documents/doc-older/view?page=3",
      }],
      model_calls: 2, max_model_calls: 8, can_retry: false, worker_available: null,
    });
    renderPage("/assistant", { id: "manual-question", text: "How do I check amperage?" });
    expect(await screen.findByText(answer)).toBeVisible();

    // Everything the answer rests on is in one closed list: two manuals, one page read
    // in an earlier turn and one record. Nothing is shown as a separate card.
    const sources = screen.getByRole("group", { name: "Sources" });
    expect(sources).not.toHaveAttribute("open");
    await userEvent.click(within(sources).getByText("Sources (4)"));
    expect(sources).toHaveAttribute("open");
    // Open is the page that shows the file. The document page is a separate link.
    const manuals = screen.getByRole("list", { name: "Manuals" });
    expect(within(manuals).getByRole("link", { name: "Open ASIM6K0R-EN-v2" }))
      .toHaveAttribute("href", `/documents/doc-manual/view?household_id=${household}`);
    expect(within(manuals).getByRole("link", { name: "Details of ASIM6K0R-EN-v2" }))
      .toHaveAttribute("href", `/documents/doc-manual?household_id=${household}`);
    expect(within(manuals).getByText("20 of 25 pages read")).toBeVisible();
    // A manual whose text could not be read is still one click away.
    expect(within(manuals).getByText("Text could not be read")).toBeVisible();
    expect(within(manuals).getByRole("link", { name: "Open Quick start scan" }))
      .toHaveAttribute("href", `/documents/doc-scan/view?household_id=${household}`);
    // The stored file is only served for the household that is open now.
    await waitFor(() => expect(
      within(manuals).queryAllByRole("link", { name: /^Download / }).map((link) => link.getAttribute("href")),
    ).toEqual(household === "house-1"
      ? ["/api/v1/documents/doc-manual/file", "/api/v1/documents/doc-scan/file"] : []));

    // A citation opens the same viewer at its page.
    const citations = screen.getByRole("list", { name: "Manual citations" });
    expect(within(citations).getByRole("link", { name: "ASIM6K0R-EN-v2, page 11" }))
      .toHaveAttribute("href", `/documents/doc-manual/view?page=11&household_id=${household}`);
    expect(within(citations).getByText("“Connect the meter in series to the circuit being tested”"))
      .toBeVisible();
    // A page read in an earlier turn is linked too, though its manual is not listed here.
    expect(within(citations).getByRole("link", { name: "Quick guide, page 3" }))
      .toHaveAttribute("href", `/documents/doc-older/view?page=3&household_id=${household}`);
    expect(within(citations).getByRole("link", { name: "ASIM6K0R-EN-v2, Excerpt 2" }))
      .toHaveAttribute("href", `/documents/doc-manual/view?household_id=${household}`);
    expect(within(citations).getAllByRole("listitem")).toHaveLength(3);

    // Manuals are not repeated as generic record chips, and no review is opened.
    expect(within(screen.getByLabelText("Tool source records")).getAllByRole("link")
      .map((link) => link.textContent)).toEqual(["Multimeter"]);
    expect(screen.queryByLabelText("Assistant capture status")).not.toBeInTheDocument();
    expect(screen.queryByText(/Document review/)).not.toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalled();
    expect(api.postForm).not.toHaveBeenCalled();
  });

  it("restores a queued tool task without submitting it again and exposes cancellation", async () => {
    const run = {
      id: "restored-run", parent_id: null, household_id: "house-1", property_id: null,
      query: "Review these items", state: "queued", generation: 1, steps: [],
      message: "Waiting for the AI worker.", model_calls: 0, max_model_calls: 8,
      can_retry: false, worker_available: false,
    };
    vi.mocked(api.get).mockImplementation(async (path) => {
      if (path.startsWith("/assistant/runs")) return [run];
      if (path.startsWith("/search/scopes")) return { items: [] };
      if (path.startsWith("/auth/session")) return sessionState;
      return aiStatus;
    });
    renderPage("/assistant");
    expect(await screen.findByText("Review these items")).toBeVisible();
    expect(await screen.findByRole("button", { name: "Stop assistant" })).toBeVisible();
    expect(screen.getByText(/AI worker is unavailable/)).toBeVisible();
    expect(createToolRun).not.toHaveBeenCalled();
    expect(api.post).not.toHaveBeenCalled();
  });

  it("sends a typed message to the running request, and a typed stop ends it", async () => {
    const user = userEvent.setup();
    let run: Record<string, unknown> = {
      id: "active-run", parent_id: null, household_id: "house-1", property_id: null,
      query: "Where is my camping gear?", state: "running", generation: 1, steps: [],
      message: "Using search_items.", progress: "Searching your items",
      model_calls: 1, max_model_calls: 8, can_retry: false, worker_available: true,
    };
    vi.mocked(api.get).mockImplementation(async (path) => {
      if (path.startsWith("/assistant/runs")) return [run];
      if (path.startsWith("/search/scopes")) return { items: [] };
      if (path.startsWith("/auth/session")) return sessionState;
      return aiStatus;
    });
    vi.mocked(api.post).mockReset().mockImplementation(async (path, body) => {
      run = path.endsWith("/steer")
        ? { ...run, steers: [{ id: "steer-1", text: (body as { message: string }).message }] }
        : {
          ...run, state: "cancelled", generation: 2, can_retry: true, progress: null,
          message: "Stopped. Nothing more will be done. Finished before the stop: 1 lookup.",
        };
      return run;
    });
    renderPage("/assistant");
    // The progress line is the real state of the request, not a fixed sentence.
    expect(await screen.findByText("Searching your items…")).toBeVisible();
    expect(screen.queryByText("Sending your request…")).not.toBeInTheDocument();

    const input = screen.getByRole("textbox", { name: "Ask the Housetory assistant" });
    const send = screen.getByRole("button", { name: "Send question" });
    await user.type(input, "Only the tent");
    expect(send).toBeEnabled();
    await user.click(send);
    expect(api.post).toHaveBeenCalledWith(
      "/assistant/runs/active-run/steer",
      { request_id: expect.any(String), message: "Only the tent" },
    );
    // It joins the same request as the user's own words, and the draft is used up.
    expect(await screen.findByText("Only the tent")).toBeVisible();
    expect(input).toHaveValue("");
    expect(screen.getByRole("button", { name: "Stop assistant" })).toBeVisible();

    await user.type(input, "Stop.");
    await user.click(send);
    expect(api.post).toHaveBeenLastCalledWith("/assistant/runs/active-run/cancel", {});
    expect(await screen.findByText(/Finished before the stop: 1 lookup/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Stop assistant" })).not.toBeInTheDocument();
    expect(createToolRun).not.toHaveBeenCalled();
  });

  it("shows a change the application applied with Undo, and says why an undo is refused", async () => {
    const user = userEvent.setup();
    const proposal = {
      id: "proposal-direct", kind: "edit_item", state: "applied", scope_label: "Home",
      targets: [{ id: "item-drill", name: "Hammer drill" }], destination: null,
      changes: { name: "Hammer drill" }, before: { name: "Heavy drill" },
      applied_directly: true, message: "Updated Hammer drill.",
      undo: { available: true, undone: false },
    };
    vi.mocked(createToolRun).mockResolvedValue({
      id: "run-direct", parent_id: null, household_id: "house-1", property_id: null,
      query: "Rename the heavy drill to Hammer drill", state: "completed", generation: 1,
      message: "Renamed it.", answer: "Renamed it.",
      steps: [{
        call: { name: "prepare_action", arguments: {} },
        result: { summary: "Applied: Updated Hammer drill.", references: [], proposal },
      }],
      model_calls: 2, max_model_calls: 8, can_retry: false, worker_available: null,
    });
    vi.mocked(api.post).mockReset()
      .mockRejectedValueOnce(new ApiError(
        409, "undo_not_safe",
        "The name of Dad's drill changed again after this edit, so Undo would overwrite the newer value. Nothing was changed.",
      ))
      .mockResolvedValueOnce({ message: "Undone. Heavy drill is as it was before." });
    renderPage("/assistant", { id: "direct", text: "Rename the heavy drill to Hammer drill" });

    const card = await screen.findByLabelText("Action review");
    // Nothing is left to approve: the card says what was done and offers Undo.
    expect(card).toHaveTextContent("Done. This change was applied for you.");
    expect(within(card).getByRole("status")).toHaveTextContent("Updated Hammer drill.");
    expect(within(card).queryByRole("button", { name: "Apply" })).not.toBeInTheDocument();
    const undo = within(card).getByRole("button", { name: "Undo this change" });

    await user.click(undo);
    expect(await within(card).findByRole("alert")).toHaveTextContent("changed again after this edit");
    expect(within(card).getByRole("status")).toHaveTextContent("Updated Hammer drill.");
    await user.click(within(card).getByRole("button", { name: "Undo this change" }));
    await waitFor(() => expect(within(card).getByRole("status"))
      .toHaveTextContent("Undone. Heavy drill is as it was before."));
    expect(within(card).queryByRole("button", { name: "Undo this change" })).not.toBeInTheDocument();
    expect(within(card).queryByRole("alert")).not.toBeInTheDocument();
    const calls = vi.mocked(api.post).mock.calls;
    expect(calls.map(([path]) => path)).toEqual([
      "/assistant/actions/proposals/proposal-direct/undo",
      "/assistant/actions/proposals/proposal-direct/undo",
    ]);
    // A repeated press is the same undo for the server.
    expect(calls[0]?.[1]).toEqual(calls[1]?.[1]);
  });

  it("keeps polling a just-submitted task when initial history predates the submission", async () => {
    const queued = {
      id: "new-run", parent_id: null, household_id: "house-1", property_id: null,
      query: "Where is my drill?", state: "queued", generation: 1, steps: [],
      message: "New task waiting.", model_calls: 0, max_model_calls: 8,
      can_retry: false, worker_available: true,
    };
    let resolveHistory!: (runs: unknown[]) => void;
    let historyCalls = 0;
    vi.mocked(createToolRun).mockResolvedValue(queued);
    vi.mocked(api.get).mockImplementation(async (path) => {
      if (path.startsWith("/assistant/runs")) {
        historyCalls++;
        if (historyCalls === 1) return new Promise((resolve) => { resolveHistory = resolve; });
        return [{ ...queued, state: "completed", model_calls: 3, message: "New task finished." }];
      }
      if (path.startsWith("/search/scopes")) return { items: [] };
      if (path.startsWith("/auth/session")) return sessionState;
      return aiStatus;
    });
    renderPage("/assistant", { id: "late-history", text: queued.query });
    expect(await screen.findByText("Working on your request…")).toBeVisible();
    await act(async () => resolveHistory([]));
    expect(await screen.findByText("New task finished.", {}, { timeout: 3000 })).toBeVisible();
    const input = screen.getByRole("textbox", { name: "Ask the Housetory assistant" });
    await userEvent.type(input, "And its history?");
    expect(screen.getByRole("button", { name: "Send question" })).toBeEnabled();
  });

  it("replaces header capture buttons with composer attachments and previews", async () => {
    const user = userEvent.setup();
    renderPage("/assistant");

    expect(screen.queryByRole("button", { name: "Add items" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add document" })).not.toBeInTheDocument();
    await screen.findByRole("textbox", { name: "Ask the Housetory assistant" });
    const file = new File(["invoice"], "invoice.pdf", { type: "application/pdf" });
    await user.upload(document.querySelector('input[type="file"]')!, file);

    expect(screen.getByText("invoice.pdf")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Remove attachment" }));
    expect(screen.queryByText("invoice.pdf")).not.toBeInTheDocument();
  });

  it("asks the image intent before sending and attaches typed context to the photo", async () => {
    const user = userEvent.setup();
    vi.mocked(api.postForm).mockResolvedValue({ id: "recognition-1" });
    renderPage("/assistant");
    await screen.findByRole("textbox", { name: "Ask the Housetory assistant" });
    const file = new File(["photo"], "shelf.jpg", { type: "image/jpeg" });
    await user.upload(document.querySelector('input[type="file"]')!, file);
    await user.type(screen.getByRole("textbox", { name: "Ask the Housetory assistant" }), "Add these to inventory");
    await user.click(screen.getByRole("button", { name: "Send question" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("inventory photo or a document");
    expect(api.postForm).not.toHaveBeenCalled();

    await user.click(screen.getByRole("radio", { name: "Inventory photo" }));
    await user.click(screen.getByRole("button", { name: "Send question" }));
    await waitFor(() => expect(api.postForm).toHaveBeenCalledWith("/ai/recognitions", expect.any(FormData)));
    const form = vi.mocked(api.postForm).mock.calls[0]?.[1] as FormData;
    expect(form.get("text")).toBe("Add these to inventory");
    expect(await screen.findByText("Interpreting the inventory photo. Review the item proposal here before applying it.")).toBeVisible();
  });

  it.each([
    "I bought three Ethernet cables; put them in box 2.",
    "Move the drill to the garage",
    "Lend the drill to Sam",
    "Delete the old lamp",
    "Review my inventory",
  ])("only searches typed text when no assistant model is configured: %s", async (text) => {
    const user = userEvent.setup();
    vi.mocked(api.get).mockImplementation(async (path) => {
      if (path.startsWith("/assistant/runs")) return [];
      if (path.startsWith("/search/scopes")) return { items: [] };
      if (path.startsWith("/auth/session")) return sessionState;
      return unconfiguredAiStatus;
    });
    renderPage("/assistant");
    const input = await screen.findByRole("textbox", { name: "Ask the Housetory assistant" });
    await user.type(input, text);
    await user.click(screen.getByRole("button", { name: "Send question" }));

    await waitFor(() => expect(api.post).toHaveBeenCalledWith(
      "/search/query", expect.objectContaining({ query: text }), expect.anything(),
    ));
    expect(await screen.findByText(firstAnswer.answer ?? "")).toBeVisible();
    // Nothing is interpreted, proposed, imported or reviewed on the user's behalf.
    expect(vi.mocked(api.post).mock.calls.map(([path]) => path)).toEqual(["/search/query"]);
    expect(api.postForm).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /Apply|Approve/ })).not.toBeInTheDocument();
    expect(screen.getByRole("note", { name: "Local search mode" })).toHaveTextContent(
      "Local search mode. Typed actions need the AI assistant; use the item's buttons, or set up AI in Settings.",
    );
  });

  it("shows the local-search-mode notice from configuration alone, before anything is typed", async () => {
    vi.mocked(api.get).mockImplementation(async (path) => {
      if (path.startsWith("/assistant/runs")) return [];
      if (path.startsWith("/search/scopes")) return { items: [] };
      if (path.startsWith("/auth/session")) return sessionState;
      return unconfiguredAiStatus;
    });
    renderPage("/assistant");
    const notice = await screen.findByRole("note", { name: "Local search mode" });
    expect(within(notice).getByRole("link", { name: "set up AI in Settings" })).toHaveAttribute(
      "href", "/settings/ai",
    );
  });

  it("refreshes captures and prepared actions as soon as an assistant task changes", async () => {
    const invalidate = vi.spyOn(QueryClient.prototype, "invalidateQueries");
    const run = {
      id: "run-capture", parent_id: null, household_id: "house-1", property_id: null,
      query: "Add a lamp", state: "completed", generation: 1, steps: [],
      message: "Prepared.", model_calls: 1, max_model_calls: 8, can_retry: false, worker_available: null,
    };
    vi.mocked(api.get).mockImplementation(async (path) => {
      if (path.startsWith("/assistant/runs")) return [run];
      if (path.startsWith("/search/scopes")) return { items: [] };
      if (path.startsWith("/auth/session")) return sessionState;
      return aiStatus;
    });
    renderPage("/assistant");
    await waitFor(() => {
      const keys = invalidate.mock.calls.map(([filters]) => JSON.stringify(filters?.queryKey));
      expect(keys).toContain(JSON.stringify(["inventory-review", "captures"]));
      expect(keys).toContain(JSON.stringify(["assistant-pending-actions"]));
    });
  });

  describe("local-search notice follows the selected household", () => {
    const localNote = () => screen.queryByRole("note", { name: "Local search mode" });
    const chooseNote = () => screen.queryByRole("note", { name: "Choose a household" });
    const statusRequests = () => vi.mocked(api.get).mock.calls
      .map(([path]) => path).filter((path) => path.startsWith("/ai/status"));

    // House A (house-1) has an Assistant model; house B (house-2) has none.
    function twoHouseholds(activeHouseholdId: string) {
      vi.mocked(api.get).mockImplementation(async (path) => {
        if (path.startsWith("/assistant/runs")) return [];
        if (path.startsWith("/search/scopes")) {
          return { items: [
            { id: "house-1", name: "House A", properties: [] },
            { id: "house-2", name: "House B", properties: [] },
          ] };
        }
        if (path.startsWith("/auth/session")) {
          return { ...sessionState, household: { ...sessionState.household, id: activeHouseholdId } };
        }
        if (path.startsWith("/ai/status")) {
          const household = new URL(path, "http://localhost").searchParams.get("household_id")
            ?? activeHouseholdId;
          return household === "house-1" ? aiStatus : unconfiguredAiStatus;
        }
        return aiStatus;
      });
    }

    it.each(["house-1", "house-2"])(
      "shows each selected household's own state whichever is active (%s active)",
      async (activeHouseholdId) => {
        const user = userEvent.setup();
        twoHouseholds(activeHouseholdId);
        renderPage("/assistant");
        const scope = await screen.findByLabelText("Search scope");
        await waitFor(() => expect(scope.querySelector('option[value="household:house-2"]')).not.toBeNull());

        // All my places with several households: neutral guidance, no local-only claim.
        expect(await screen.findByRole("note", { name: "Choose a household" })).toHaveTextContent(
          "Choose one household in the scope picker to use the AI assistant for typed actions.",
        );
        expect(localNote()).toBeNull();
        expect(statusRequests()).toEqual([]);

        await user.selectOptions(scope, "household:house-2");
        expect(await screen.findByRole("note", { name: "Local search mode" })).toBeVisible();
        expect(chooseNote()).toBeNull();

        await user.selectOptions(scope, "household:house-1");
        await waitFor(() => expect(localNote()).toBeNull());
        expect(chooseNote()).toBeNull();

        await user.selectOptions(scope, "household:house-2");
        expect(await screen.findByRole("note", { name: "Local search mode" })).toBeVisible();

        expect(new Set(statusRequests())).toEqual(new Set([
          "/ai/status?task=assistant&household_id=house-1",
          "/ai/status?task=assistant&household_id=house-2",
        ]));
      },
    );

    it.each([
      ["configured", aiStatus, false],
      ["not configured", unconfiguredAiStatus, true],
    ])("uses the only household for All my places when it is %s", async (_label, status, local) => {
      vi.mocked(api.get).mockImplementation(async (path) => {
        if (path.startsWith("/assistant/runs")) return [];
        if (path.startsWith("/search/scopes")) {
          return { items: [{ id: "house-1", name: "Home", properties: [] }] };
        }
        if (path.startsWith("/auth/session")) return sessionState;
        return status;
      });
      renderPage("/assistant");
      await waitFor(() => expect(statusRequests()).toEqual([
        "/ai/status?task=assistant&household_id=house-1",
      ]));
      if (local) expect(await screen.findByRole("note", { name: "Local search mode" })).toBeVisible();
      else await waitFor(() => expect(localNote()).toBeNull());
      expect(chooseNote()).toBeNull();
    });
  });

  it("uses the tool engine unchanged, with no notice, when the assistant model is configured", async () => {
    const user = userEvent.setup();
    vi.mocked(createToolRun).mockReset().mockResolvedValue({
      id: "run-configured", parent_id: null, household_id: "house-1", property_id: null,
      query: "Move the drill to the garage", state: "completed", generation: 1, steps: [],
      message: "I prepared the move for your review.", model_calls: 1, max_model_calls: 8,
      can_retry: false, worker_available: null,
    });
    renderPage("/assistant");
    const input = await screen.findByRole("textbox", { name: "Ask the Housetory assistant" });
    await user.type(input, "Move the drill to the garage");
    await user.click(screen.getByRole("button", { name: "Send question" }));

    await waitFor(() => expect(createToolRun).toHaveBeenCalledWith(
      expect.objectContaining({ query: "Move the drill to the garage" }), expect.any(AbortSignal),
    ));
    expect(await screen.findByText("I prepared the move for your review.")).toBeVisible();
    expect(api.post).not.toHaveBeenCalledWith("/search/query", expect.anything(), expect.anything());
    expect(screen.queryByRole("note", { name: "Local search mode" })).not.toBeInTheDocument();
  });

  it("submits a header assistant request through the existing conversation service", async () => {
    renderPage("/assistant", { id: "header-question", text: "Where is my drill?" });
    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith(
        "/search/query",
        expect.objectContaining({ query: "Where is my drill?" }),
        expect.anything(),
      ),
    );
    expect(await screen.findByText("Where is my drill?")).toBeVisible();
  });

  it("answers with the all-places search when an assistant task needs one household", async () => {
    vi.mocked(createToolRun).mockReset().mockRejectedValue(new ApiError(
      409, "assistant_household_required", "Choose one household for this tool conversation.",
    ));
    const info = vi.spyOn(toast, "info");
    const error = vi.spyOn(toast, "error");
    renderPage("/assistant", { id: "header-question", text: "Where is my drill?" });
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(
      "/search/query",
      expect.objectContaining({ query: "Where is my drill?" }),
      expect.anything(),
    ));
    expect(vi.mocked(api.post).mock.calls[0]?.[1]).not.toHaveProperty("household_id");
    expect(await screen.findByText(firstAnswer.answer ?? "")).toBeVisible();
    await waitFor(() => expect(info).toHaveBeenCalledWith(
      "Searched all your places.", expect.objectContaining({ description: expect.stringContaining("one household") }),
    ));
    expect(error).not.toHaveBeenCalled();
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it("hands a header attachment to the existing assistant composer without sending it", async () => {
    const file = new File(["invoice"], "invoice.pdf", { type: "application/pdf" });
    renderPage("/assistant", { id: "header-file", text: "Check this invoice", file });
    expect(await screen.findByText("invoice.pdf")).toBeVisible();
    expect(
      screen.getByRole("textbox", { name: "Ask the Housetory assistant" }),
    ).toHaveValue("Check this invoice");
    expect(api.postForm).not.toHaveBeenCalled();
  });

  it("requires an explicit household when a capture starts in All my places", async () => {
    const user = userEvent.setup();
    vi.mocked(api.get).mockImplementation(async (path) => {
      if (path.startsWith("/assistant/runs")) return [];
      if (path.startsWith("/search/scopes")) {
        return {
          items: [
            { id: "house-1", name: "Home", properties: [] },
            { id: "house-2", name: "Cabin", properties: [] },
          ],
        };
      }
      if (path.startsWith("/auth/session")) return sessionState;
      return aiStatus;
    });
    vi.mocked(api.postForm).mockResolvedValue({ id: "doc-1", title: "invoice" });
    renderPage("/assistant");
    await screen.findByRole("textbox", { name: "Ask the Housetory assistant" });
    await user.upload(
      document.querySelector('input[type="file"]')!,
      new File(["invoice"], "invoice.pdf", { type: "application/pdf" }),
    );
    const send = screen.getByRole("button", { name: "Send question" });
    await user.selectOptions(screen.getByLabelText("Document type"), "invoice");
    await user.click(send);
    expect(await screen.findByRole("alert")).toHaveTextContent("Choose the household");
    expect(api.postForm).not.toHaveBeenCalled();

    await user.selectOptions(screen.getByRole("combobox", { name: "Destination household" }), "house-1");
    await user.click(send);
    await waitFor(() => expect(api.postForm).toHaveBeenCalledWith("/documents", expect.any(FormData)));
  });

  it("saves an attached document without asking for its type, and a manual without a review", async () => {
    const user = userEvent.setup();
    vi.mocked(api.postForm).mockResolvedValue({ id: "doc-1", title: "notes" });
    renderPage("/assistant");
    await screen.findByRole("textbox", { name: "Ask the Housetory assistant" });
    await user.upload(
      document.querySelector('input[type="file"]')!,
      new File(["notes"], "notes.pdf", { type: "application/pdf" }),
    );
    await user.click(screen.getByRole("button", { name: "Send question" }));
    await waitFor(() => expect(api.postForm).toHaveBeenCalledWith("/documents", expect.any(FormData)));
    expect((vi.mocked(api.postForm).mock.calls[0]![1] as FormData).get("document_type")).toBe("other");
    expect(screen.queryByText(/Choose the document type/)).not.toBeInTheDocument();
    expect(await screen.findByText(/Document saved/)).toBeVisible();

    vi.mocked(api.postForm).mockClear();
    vi.mocked(api.postForm).mockResolvedValue({ id: "doc-2", title: "drill" });
    await user.upload(
      document.querySelector('input[type="file"]')!,
      new File(["manual"], "drill.pdf", { type: "application/pdf" }),
    );
    await user.selectOptions(screen.getByLabelText("Document type"), "manual");
    await user.click(screen.getByRole("button", { name: "Send question" }));
    await waitFor(() => expect(api.postForm).toHaveBeenCalledWith("/documents", expect.any(FormData)));
    expect(await screen.findByText(/Manual saved to the library/)).toBeVisible();
    // Only the first document opened its review; the manual did not.
    expect(vi.mocked(api.get).mock.calls.some(([path]) => String(path).startsWith("/documents/doc-2"))).toBe(false);
  });

  it("explains the selection limit and allows clearing it without submitting a partial selection", async () => {
    function LargeSelection() {
      useRegisterAssistantPageContext(
        Array.from({ length: 13 }, (_, index) => ({
          kind: "item", id: `item-${index}`, name: `Item ${index}`,
        })),
      );
      return <AssistantPage embedded />;
    }
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/items"]}>
          <SearchSessionProvider>
            <AssistantConversationProvider>
              <AddItemsProvider><LargeSelection /></AddItemsProvider>
            </AssistantConversationProvider>
          </SearchSessionProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const input = await screen.findByRole("textbox", { name: "Ask the Housetory assistant" });
    await userEvent.type(input, "Where are these?");
    expect(await screen.findByRole("alert")).toHaveTextContent("at most 12");
    expect(screen.getByRole("button", { name: "Send question" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Where is my heavy drill?" })).toBeDisabled();
    expect(api.post).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Clear assistant context" }));
    await userEvent.click(screen.getByRole("button", { name: "Send question" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.post).mock.calls[0]?.[1]).not.toHaveProperty("page_context");
  });

  it("keeps the page as the subject of a request handed over from the bar", async () => {
    // With a real model, "Find the manual for this" typed in the bar on an item page
    // reached the assistant without the item, and it asked "Which item do you mean?".
    function ItemPageWithBarRequest() {
      useRegisterAssistantPageContext([{ kind: "item", id: item.id, name: item.name }]);
      return (
        <AssistantPage
          embedded
          initialRequest={{ id: "from-bar", text: "Find the manual for this" }}
          onInitialRequestHandled={() => undefined}
        />
      );
    }
    vi.mocked(createToolRun).mockReset().mockResolvedValue({
      id: "run-bar", parent_id: null, household_id: "house-1", property_id: null,
      query: "Find the manual for this", state: "queued", generation: 1, steps: [],
      message: "Waiting.", model_calls: 0, max_model_calls: 8, can_retry: false,
      worker_available: true,
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/items/${item.id}`]}>
          <SearchSessionProvider>
            <AssistantConversationProvider>
              <AddItemsProvider><ItemPageWithBarRequest /></AddItemsProvider>
            </AssistantConversationProvider>
          </SearchSessionProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(createToolRun).toHaveBeenCalledTimes(1));
    const sent = vi.mocked(createToolRun).mock.calls[0]?.[0];
    // A new topic: no earlier turn. But the page the user is on goes with it.
    expect(sent).not.toHaveProperty("parent_id");
    expect(sent?.page_context).toEqual([{ kind: "item", id: item.id }]);
  });

  it("sends the visible page target by ID and retains it across a full-page handoff", async () => {
    function ContextFixture() {
      const navigate = useNavigate();
      const [target, setTarget] = React.useState(item);
      useRegisterAssistantPageContext([{ kind: "item", id: target.id, name: target.name }]);
      return (
        <>
          <button onClick={() => setTarget({ ...item, id: "item-ladder", name: "Ladder" })}>
            Change page target
          </button>
          <button onClick={() => navigate("/assistant")}>Full page</button>
          <AssistantPage embedded />
        </>
      );
    }
    let resolveAnswer!: (response: SearchQueryResponse) => void;
    vi.mocked(api.post).mockReset()
      .mockImplementationOnce(() => new Promise((resolve) => { resolveAnswer = resolve; }))
      .mockResolvedValueOnce(secondAnswer);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/items/item-drill"]}>
          <SearchSessionProvider>
            <AssistantConversationProvider>
              <AddItemsProvider><ContextFixture /></AddItemsProvider>
            </AssistantConversationProvider>
          </SearchSessionProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    expect(await screen.findByLabelText("Current assistant context")).toHaveTextContent("item: Heavy drill");
    const input = screen.getByRole("textbox", { name: "Ask the Housetory assistant" });
    await user.type(input, "Where is it?");
    await user.click(screen.getByRole("button", { name: "Send question" }));
    expect(vi.mocked(api.post).mock.calls[0]?.[1]).toEqual(expect.objectContaining({
      page_context: [{ kind: "item", id: "item-drill" }],
    }));
    await user.click(screen.getByRole("button", { name: "Change page target" }));
    expect(screen.getByLabelText("Current assistant context")).toHaveTextContent("Ladder");
    await act(async () => resolveAnswer(firstAnswer));
    await user.click(screen.getByRole("button", { name: "Full page" }));
    expect(screen.getByLabelText("Current assistant context")).toHaveTextContent("Ladder");
    await user.click(screen.getByRole("button", { name: /Regenerate/ }));
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.post).mock.calls[1]?.[1]).toEqual(expect.objectContaining({
      page_context: [{ kind: "item", id: "item-drill" }],
    }));
  });

  it("keeps a pending request and edited draft when the view is reopened", async () => {
    let resolveAnswer!: (response: SearchQueryResponse) => void;
    vi.mocked(api.post).mockReset().mockImplementation(
      () => new Promise((resolve) => { resolveAnswer = resolve; }),
    );
    function SwitchView() {
      const [visible, setVisible] = React.useState(true);
      return (
        <>
          <button onClick={() => setVisible((current) => !current)}>Toggle view</button>
          {visible && <AssistantPage />}
        </>
      );
    }
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/assistant"]}>
          <SearchSessionProvider>
            <AssistantConversationProvider>
              <AddItemsProvider><SwitchView /></AddItemsProvider>
            </AssistantConversationProvider>
          </SearchSessionProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    const input = await screen.findByRole("textbox", { name: "Ask the Housetory assistant" });
    await user.type(input, "where is my heavy drill");
    await user.click(screen.getByRole("button", { name: "Send question" }));
    await user.clear(input);
    await user.type(input, "A new draft");
    await user.click(screen.getByRole("button", { name: "Toggle view" }));
    await user.click(screen.getByRole("button", { name: "Toggle view" }));
    expect(screen.getByText("Sending your request…")).toBeVisible();
    expect(screen.getByRole("button", { name: "Send question" })).toBeDisabled();
    await act(async () => resolveAnswer(firstAnswer));
    expect(await screen.findByText(/Alex has 1 of your 2 units/)).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Ask the Housetory assistant" }))
      .toHaveValue("A new draft");
  });

  it("keeps a late answer in its original scope and sends its own history on return", async () => {
    let resolveAnswer!: (response: SearchQueryResponse) => void;
    vi.mocked(api.get).mockImplementation(async (path) => {
      if (path.startsWith("/assistant/runs")) return [];
      if (path.startsWith("/search/scopes")) {
        return { items: [{ id: "house-1", name: "Home", properties: [] }] };
      }
      if (path.startsWith("/auth/session")) return sessionState;
      return aiStatus;
    });
    vi.mocked(api.post).mockReset()
      .mockImplementationOnce(() => new Promise((resolve) => { resolveAnswer = resolve; }))
      .mockResolvedValueOnce(secondAnswer);
    renderPage("/assistant");
    const user = userEvent.setup();
    const input = await screen.findByRole("textbox", { name: "Ask the Housetory assistant" });
    await screen.findByRole("option", { name: "Home — all properties" });
    await user.type(input, "where is my heavy drill");
    await user.click(screen.getByRole("button", { name: "Send question" }));
    await user.selectOptions(screen.getByLabelText("Search scope"), "household:house-1");
    await act(async () => resolveAnswer(firstAnswer));
    expect(screen.queryByText(/Alex has 1 of your 2 units/)).toBeNull();
    await user.selectOptions(screen.getByLabelText("Search scope"), "all");
    expect(await screen.findByText(/Alex has 1 of your 2 units/)).toBeVisible();
    await user.type(screen.getByRole("textbox", { name: "Ask the Housetory assistant" }), "when is it due?");
    await user.click(screen.getByRole("button", { name: "Send question" }));
    await screen.findByText("That loan is recorded as due on 2026-11-15.");
    expect(vi.mocked(api.post).mock.calls[1]?.[1]).toEqual(expect.objectContaining({
      history: [
        { role: "user", content: "where is my heavy drill" },
        { role: "assistant", content: firstAnswer.answer },
      ],
      context: firstAnswer.context,
    }));
  });

  it("does not record an assistant answer into a different page search scope", async () => {
    vi.mocked(api.get).mockImplementation(async (path) => {
      if (path.startsWith("/assistant/runs")) return [];
      if (path.startsWith("/search/scopes")) {
        return { items: [
          { id: "house-1", name: "Home", properties: [] },
          { id: "house-2", name: "Cabin", properties: [] },
        ] };
      }
      if (path.startsWith("/auth/session")) return sessionState;
      return aiStatus;
    });
    function SearchSessionProbe() {
      const session = useSearchSession();
      return <>
        <button onClick={() => session.record("page A lookup", firstAnswer)}>Record page search</button>
        <output aria-label="Page search history">{session.turns.map((turn) => turn.content).join(" / ")}</output>
      </>;
    }
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/search?household_id=house-1"]}>
          <SearchSessionProvider>
            <AssistantConversationProvider>
              <AddItemsProvider><SearchSessionProbe /><AssistantPage embedded /></AddItemsProvider>
            </AssistantConversationProvider>
          </SearchSessionProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    await screen.findByRole("option", { name: "Cabin — all properties" });
    await user.click(screen.getByRole("button", { name: "Record page search" }));
    const pageHistory = screen.getByLabelText("Page search history").textContent;
    expect(pageHistory).toContain("page A lookup");
    await user.selectOptions(screen.getByLabelText("Search scope"), "household:house-2");
    await user.type(screen.getByRole("textbox", { name: "Ask the Housetory assistant" }), "where is my heavy drill");
    await user.click(screen.getByRole("button", { name: "Send question" }));
    await screen.findByText(/Alex has 1 of your 2 units/, { selector: "p" });
    expect(screen.getByLabelText("Page search history").textContent).toBe(pageHistory);
    await user.click(screen.getByRole("button", { name: "New conversation" }));
    expect(screen.getByLabelText("Page search history").textContent).toBe(pageHistory);
  });

  it("initializes scope from the current page when first opened after navigation", async () => {
    vi.mocked(api.get).mockImplementation(async (path) => {
      if (path.startsWith("/assistant/runs")) return [];
      if (path.startsWith("/search/scopes")) {
        return { items: [{ id: "house-1", name: "Home", properties: [] }] };
      }
      if (path.startsWith("/auth/session")) return sessionState;
      return aiStatus;
    });
    function OpenAfterNavigation() {
      const navigate = useNavigate();
      const [open, setOpen] = React.useState(false);
      return <>
        <button onClick={() => navigate("/search?household_id=house-1")}>Navigate</button>
        <button onClick={() => setOpen(true)}>Open assistant</button>
        {open && <AssistantPage embedded />}
      </>;
    }
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/items"]}>
          <SearchSessionProvider>
            <AssistantConversationProvider>
              <AddItemsProvider><OpenAfterNavigation /></AddItemsProvider>
            </AssistantConversationProvider>
          </SearchSessionProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Navigate" }));
    await user.click(screen.getByRole("button", { name: "Open assistant" }));
    await screen.findByRole("option", { name: "Home — all properties" });
    expect(screen.getByLabelText("Search scope")).toHaveValue("household:house-1");
  });

  it("revalidates a retained property scope when available scopes change", async () => {
    vi.mocked(api.get).mockImplementation(async (path) => {
      if (path.startsWith("/assistant/runs")) return [];
      if (path.startsWith("/search/scopes")) {
        return { items: [{ id: "house-1", name: "Home", properties: [{ id: "property-1", name: "Cabin" }] }] };
      }
      if (path.startsWith("/auth/session")) return sessionState;
      return aiStatus;
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/search?household_id=house-1&property_id=property-1"]}>
          <SearchSessionProvider>
            <AssistantConversationProvider>
              <AddItemsProvider><AssistantPage embedded /></AddItemsProvider>
            </AssistantConversationProvider>
          </SearchSessionProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const scope = await screen.findByLabelText("Search scope");
    await screen.findByRole("option", { name: "Home · Cabin" });
    expect(scope).toHaveValue("household:house-1|property:property-1");
    act(() => {
      client.setQueryData(["search", "scopes"], {
        items: [{ id: "house-1", name: "Home", properties: [] }],
      });
    });
    await waitFor(() => expect(scope).toHaveValue("household:house-1"));
    await userEvent.type(screen.getByRole("textbox", { name: "Ask the Housetory assistant" }), "where is my heavy drill");
    await userEvent.click(screen.getByRole("button", { name: "Send question" }));
    expect(vi.mocked(api.post).mock.calls[0]?.[1]).toEqual(expect.objectContaining({ household_id: "house-1" }));
    expect(vi.mocked(api.post).mock.calls[0]?.[1]).not.toHaveProperty("property_id");
  });

  it("keeps the question editable after a network failure", async () => {
    vi.mocked(api.post).mockReset().mockRejectedValueOnce(new Error("offline"));
    renderPage("/assistant");
    const user = userEvent.setup();
    const input = await screen.findByRole("textbox", { name: "Ask the Housetory assistant" });
    await user.type(input, "where is my drill");
    await user.click(screen.getByRole("button", { name: "Send question" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Send question" })).toBeEnabled());
    expect(input).toHaveValue("where is my drill");
  });

  it("does not silently widen a saved scope when scope loading fails", async () => {
    window.localStorage.setItem("housetory-search-scope", JSON.stringify({
      householdId: "house-1", propertyId: "",
    }));
    vi.mocked(api.get).mockImplementation(async (path) => {
      if (path.startsWith("/assistant/runs")) return [];
      if (path.startsWith("/search/scopes")) throw new Error("offline");
      if (path.startsWith("/auth/session")) return sessionState;
      return aiStatus;
    });
    renderPage("/assistant");
    const select = await screen.findByLabelText("Search scope");
    await screen.findByRole("option", { name: "Selected household (unavailable)" });
    expect(select).toHaveValue("household:house-1");
    const input = screen.getByRole("textbox", { name: "Ask the Housetory assistant" });
    await userEvent.type(input, "Where is my drill?");
    expect(input).toHaveValue("Where is my drill?");
    window.localStorage.removeItem("housetory-search-scope");
  });

  it("preserves the visible answer and unsent draft when the view is remounted", async () => {
    function SwitchView() {
      const [visible, setVisible] = React.useState(true);
      return (
        <>
          <button onClick={() => setVisible((current) => !current)}>Toggle view</button>
          {visible && <AssistantPage />}
        </>
      );
    }
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/assistant"]}>
          <SearchSessionProvider>
            <AssistantConversationProvider>
              <AddItemsProvider><SwitchView /></AddItemsProvider>
            </AssistantConversationProvider>
          </SearchSessionProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    const input = await screen.findByRole("textbox", { name: "Ask the Housetory assistant" });
    await user.type(input, "where is my heavy drill");
    await user.click(screen.getByRole("button", { name: "Send question" }));
    await screen.findByText(/Alex has 1 of your 2 units/);
    await user.type(input, "Unsent follow-up");
    await user.click(screen.getByRole("button", { name: "Toggle view" }));
    await user.click(screen.getByRole("button", { name: "Toggle view" }));
    expect(screen.getByText(/Alex has 1 of your 2 units/)).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Ask the Housetory assistant" }))
      .toHaveValue("Unsent follow-up");
  });

  it("answers a handed-off question through the shared submit endpoint", async () => {
    renderPage(`/assistant?q=${encodeURIComponent("where is my heavy drill")}`);
    expect(await screen.findByText(/Alex has 1 of your 2 units/)).toBeVisible();
    expect(api.post).toHaveBeenCalledWith(
      "/search/query",
      expect.objectContaining({
        query: "where is my heavy drill",
        explicit_ask: true,
        history: [],
        limit: 40,
      }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(
      screen.getByRole("button", { name: /Privacy & model/ }),
    ).toBeVisible();
    expect(screen.getByText("Direct lookup")).toBeVisible();
    // The record the answer rests on is one press away, in a single closed list.
    await userEvent.click(screen.getByText(/^Sources \(\d+\)$/));
    expect(screen.getByText("Heavy drill loan to Alex")).toBeVisible();
    expect(api.patch).not.toHaveBeenCalled();
    expect(api.delete).not.toHaveBeenCalled();
  });

  it("continues the conversation with bounded prior turns and context", async () => {
    renderPage(`/assistant?q=${encodeURIComponent("where is my heavy drill")}`);
    await screen.findByText(/Alex has 1 of your 2 units/);
    const input = screen.getByRole("textbox", {
      name: "Ask the Housetory assistant",
    });
    await userEvent.type(input, "when is it due?");
    await userEvent.click(
      screen.getByRole("button", { name: "Send question" }),
    );
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2));
    const secondCall = vi.mocked(api.post).mock.calls[1] as [
      string,
      {
        query: string;
        explicit_ask: boolean;
        history: Array<{ role: string; content: string }>;
        context?: { resolved_items: Array<{ id: string }> };
      },
    ];
    expect(secondCall[0]).toBe("/search/query");
    expect(secondCall[1].query).toBe("when is it due?");
    expect(secondCall[1].explicit_ask).toBe(true);
    expect(secondCall[1].history).toEqual([
      { role: "user", content: "where is my heavy drill" },
      {
        role: "assistant",
        content: firstAnswer.answer,
      },
    ]);
    expect(secondCall[1].context?.resolved_items[0]?.id).toBe("item-drill");
    expect(
      await screen.findByText("That loan is recorded as due on 2026-11-15."),
    ).toBeVisible();
    expect(screen.getByText("AI-assisted")).toBeVisible();
  });

  it("keeps the composer outside the scrolling log and shows privacy info on demand", async () => {
    const user = userEvent.setup();
    renderPage("/assistant");
    const log = await screen.findByRole("log", { name: "Conversation" });
    const composer = screen.getByLabelText("Ask the Housetory assistant");
    expect(log).not.toContainElement(composer);
    expect(
      screen.getByRole("button", { name: "Where is my heavy drill?" }),
    ).toBeVisible();
    expect(screen.queryByText(/Changes require your review and explicit Apply/)).toBeNull();
    await user.click(screen.getByRole("button", { name: /Privacy & model/ }));
    expect(screen.getByText(/Changes require your review and explicit Apply/)).toBeVisible();
  });

  it("copies an answer to the clipboard", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    renderPage(`/assistant?q=${encodeURIComponent("where is my heavy drill")}`);
    await screen.findByText(/Alex has 1 of your 2 units/);
    await userEvent.click(screen.getByRole("button", { name: /Copy answer/ }));
    expect(writeText).toHaveBeenCalledWith(firstAnswer.answer);
  });

  it("offers follow-up chips that ask a new question", async () => {
    renderPage(`/assistant?q=${encodeURIComponent("where is my heavy drill")}`);
    await screen.findByText(/Alex has 1 of your 2 units/);
    await userEvent.click(screen.getByRole("button", { name: "Who owns it?" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.post).mock.calls[1]?.[1]).toEqual(
      expect.objectContaining({ query: "Who owns it?" }),
    );
  });

  it("regenerates the latest answer in place without duplicating it", async () => {
    renderPage(`/assistant?q=${encodeURIComponent("where is my heavy drill")}`);
    await screen.findByText(/Alex has 1 of your 2 units/);
    await userEvent.click(screen.getByRole("button", { name: /Regenerate/ }));
    expect(
      await screen.findByText("That loan is recorded as due on 2026-11-15."),
    ).toBeVisible();
    expect(screen.queryByText(/Alex has 1 of your 2 units/)).toBeNull();
    expect(screen.getAllByRole("button", { name: /Regenerate/ })).toHaveLength(1);
    expect(vi.mocked(api.post).mock.calls[1]?.[1]).toEqual(
      expect.objectContaining({ query: "where is my heavy drill", history: [] }),
    );
  });
});
