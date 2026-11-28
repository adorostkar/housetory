import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api, ApiError } from "@/lib/api";
import { writerId } from "@/lib/review-draft-store";
import type {
  Category,
  ItemSummary,
  ReviewRun,
  ReviewSuggestion,
  ReviewSummary,
} from "@/lib/types";
import { InventoryReview } from "@/components/inventory-review";
import { ReviewPage } from "@/pages/review-page";

vi.mock("@/components/capture-review-queue", () => ({
  CaptureReviewQueue: () => null,
}));

function item(overrides: Partial<ItemSummary> & { id: string; name: string }): ItemSummary {
  return {
    description: null,
    brand: null,
    model: null,
    quantity: 1,
    on_loan_quantity: 0,
    condition: "good",
    is_archived: false,
    room: { id: "room-1", name: "Workshop" },
    location: null,
    location_path: [],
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
    ...overrides,
  };
}

const drill = item({ id: "item-drill", name: "Cordless drill" });
const duplicate = item({ id: "item-copy", name: "Cordless drill" });

const categorySuggestion: ReviewSuggestion = {
  id: "suggestion-category",
  run_id: "run-1",
  type: "category",
  action_kind: "apply_category",
  status: "pending",
  source: "rules",
  priority: 70,
  title: "Assign category “Tools”",
  explanation: "Exact-name items already use Tools.",
  scope_type: "household",
  scope_id: null,
  item_id: drill.id,
  secondary_item_id: null,
  category_id: "category-tools",
  before: { category_id: null, category_name: null },
  after: { category_id: "category-tools", category_name: "Tools" },
  evidence: { category_name: "Tools" },
  fingerprint: "fingerprint-category",
  created_at: "2026-11-06T12:00:00Z",
  updated_at: "2026-11-06T12:00:00Z",
  accepted_at: null,
  applied_at: null,
  dismissed_at: null,
  reverted_at: null,
  can_undo: false,
  undo_blocked_reason: null,
  item: drill,
  secondary_item: null,
};

const organisationSuggestion: ReviewSuggestion = {
  ...categorySuggestion,
  id: "suggestion-organisation",
  type: "organisation",
  action_kind: "apply_organisation",
  source: "ai",
  title: "Organise as “Camping equipment” with 3 tags",
  explanation: "AI-assisted organisation suggestion for camping and cooking.",
  category_id: null,
  before: { category_id: null, category_name: null, tag_ids: [] },
  after: {
    category_id: null,
    category_name: "Camping equipment",
    category_is_new: true,
    tags: [
      { id: "tag-outdoors", name: "outdoors", is_new: false },
      { id: null, name: "camping", is_new: true },
      { id: null, name: "cooking", is_new: true },
    ],
  },
  fingerprint: "fingerprint-organisation",
};

const duplicateSuggestion: ReviewSuggestion = {
  ...categorySuggestion,
  id: "suggestion-duplicate",
  type: "possible_duplicate",
  action_kind: "advisory",
  status: "pending",
  title: "Possible duplicate: Cordless drill",
  explanation: "These records share a name, brand and model.",
  item_id: drill.id,
  secondary_item_id: duplicate.id,
  category_id: null,
  before: {},
  after: {},
  evidence: { serial_match: true },
  fingerprint: "fingerprint-duplicate",
  secondary_item: duplicate,
};

const summary: ReviewSummary = {
  pending_count: 2,
  status_counts: { pending: 2 },
  type_counts: { category: 1, possible_duplicate: 1 },
  last_run: null,
  schedule: null,
};

function reviewRun(overrides: Partial<ReviewRun> = {}): ReviewRun {
  return {
    id: "run-latest",
    request_id: "request-latest",
    trigger_type: "manual",
    schedule_id: null,
    scope_type: "household",
    scope_id: null,
    scope_label: "Whole household",
    include_ai: true,
    status: "completed",
    total_item_count: 12,
    item_count_scanned: 12,
    created_suggestion_count: 3,
    existing_suggestion_count: 2,
    stale_suggestion_count: 1,
    suppressed_suggestion_count: 0,
    ai_used: true,
    ai_item_count: 8,
    ai_provider_label: "OpenAI household",
    ai_model: "gpt-test",
    ai_error: null,
    partial_reason: null,
    created_at: "2026-11-06T12:00:00Z",
    completed_at: "2026-11-06T12:00:01Z",
    ...overrides,
  };
}

let canWrite = true;
let signedIn = false;
// Who stores a draft from this browser: the device, and the person when one is signed in.
const thisWriter = () => writerId(signedIn ? "user-1" : null);
let owner = true;
let suggestions = [categorySuggestion, duplicateSuggestion];
let categoryList: Category[] = [];

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

vi.mock("@/lib/queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/queries")>();
  return {
    ...actual,
    useCanWrite: () => canWrite,
    useSession: () => ({
      data: {
        role: owner ? "owner" : "member",
        // Without a signed-in user there is no copy of an edit on this device.
        ...(signedIn ? { user: { id: "user-1" }, household: { id: "house-1" } } : {}),
      },
      isPending: false,
    }),
    useAiStatus: () => ({
      data: {
        provider: "openai",
        provider_label: "OpenAI household",
        model: "gpt-test",
        configured: true,
        mode: "cloud",
        data_leaves_server: true,
        error: null,
      },
      isPending: false,
    }),
    useProperties: () => ({ data: { items: [] }, isPending: false }),
    useRooms: () => ({ data: { items: [] }, isPending: false }),
    useLocations: () => ({ data: { items: [] }, isPending: false }),
    useCategories: () => ({ data: { items: categoryList }, isPending: false }),
    useReviewSummary: () => ({ data: summary, isPending: false }),
    useReviewSchedule: () => ({
      data: null,
      isPending: false,
      isError: false,
      error: null,
    }),
    useReviewSuggestions: () => ({
      data: {
        items: suggestions,
        total: suggestions.length,
        pending_count: suggestions.length,
        status_counts: { pending: suggestions.length },
        type_counts: {},
      },
      isPending: false,
      isError: false,
      error: null,
    }),
    useReviewScopeItems: () => ({ data: { items: [] }, isPending: false }),
    useInvalidateInventory: () => vi.fn(),
  };
});

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      put: vi.fn(async (path: string) => {
        if (path === "/inventory-review/schedule") {
          return {
            id: "schedule-1",
            household_id: "household-1",
            enabled: true,
            state: "scheduled",
            state_detail: "Next run 2026-11-09 09:00 UTC.",
            scope_type: "household",
            scope_id: null,
            scope_label: "Whole household",
            frequency: "weekly",
            timezone: "UTC",
            weekday: 0,
            monthly_day: 1,
            local_hour: 9,
            max_items: 200,
            max_runs_per_day: 1,
            provider_request_cap: 1,
            include_ai: false,
            ai_consent: false,
            ai_consent_at: null,
            ai_consent_valid: false,
            ai_consent_reason: null,
            ai_consent_provider_label: null,
            ai_consent_model: null,
            assistant_task: "assistant",
            assistant_configured: true,
            assistant_provider_label: "OpenAI household",
            assistant_model: "gpt-test",
            assistant_mode: "cloud",
            assistant_error: null,
            last_run_at: null,
            last_run_status: "never",
            last_run_detail: null,
            last_run_id: null,
            last_run_job_id: null,
            last_dispatch_at: null,
            next_due_at: "2026-11-09T09:00:00Z",
            created_at: "2026-11-06T12:00:00Z",
            updated_at: "2026-11-06T12:00:00Z",
          };
        }
        // An edit of a waiting suggestion that is kept for later.
        if (path.endsWith("/draft")) return {};
        throw new Error(`Unexpected PUT ${path}`);
      }),
      post: vi.fn(async (path: string) => {
        if (path.endsWith("/accept")) {
          return {
            suggestion_id: categorySuggestion.id,
            status: "applied",
            message: "Suggestion applied to the item.",
            suggestion: {
              ...categorySuggestion,
              status: "accepted",
              can_undo: true,
            },
          };
        }
        if (path.endsWith("/dismiss")) {
          return {
            suggestion_id: duplicateSuggestion.id,
            status: "skipped",
            message: "Suggestion dismissed.",
            suggestion: {
              ...duplicateSuggestion,
              status: "dismissed",
            },
          };
        }
        if (path.endsWith("/undo")) {
          return {
            suggestion_id: categorySuggestion.id,
            status: "applied",
            message: "Applied review change reverted.",
            suggestion: {
              ...categorySuggestion,
              status: "reverted",
            },
          };
        }
        if (path.endsWith("/bulk-accept")) {
          return { applied_count: 2, skipped_count: 0, stale_count: 0, unsupported_count: 0, results: [] };
        }
        if (path === "/inventory-review/runs") {
          return {
            id: "run-new",
            request_id: "request-new",
            scope_type: "household",
            scope_id: null,
            scope_label: "Whole household",
            include_ai: true,
            status: "completed",
            total_item_count: 2,
            item_count_scanned: 2,
            created_suggestion_count: 0,
            existing_suggestion_count: 2,
            stale_suggestion_count: 0,
            suppressed_suggestion_count: 0,
            ai_used: true,
            ai_item_count: 2,
            ai_provider_label: "OpenAI household",
            ai_model: "gpt-test",
            ai_error: null,
            partial_reason: null,
            created_at: "2026-11-06T12:10:00Z",
            completed_at: "2026-11-06T12:10:01Z",
          };
        }
        return {};
      }),
    },
  };
});

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location-search">{location.search}</div>;
}

function renderPage(initialEntry = "/review") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <ReviewPage />
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function originFromHref(href: string) {
  const from = new URL(href, "http://test").searchParams.get("from");
  expect(from).toBeTruthy();
  return new URL(from!, "http://test").searchParams;
}

beforeEach(() => {
  canWrite = true;
  owner = true;
  signedIn = false;
  localStorage.clear();
  suggestions = [categorySuggestion, duplicateSuggestion];
  categoryList = [];
  summary.last_run = null;
  summary.unfinished_runs = [];
  vi.mocked(api.post).mockClear();
  vi.mocked(api.put).mockClear();
});

describe("ReviewPage", () => {
  it("keeps explicit re-review and reconsideration separate and off by default", async () => {
    renderPage();
    const reconsider = screen.getByRole("checkbox", { name: /Reconsider dismissed suggestions/ });
    expect(reconsider).not.toBeChecked();
    await userEvent.click(screen.getByRole("button", { name: "Review again" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(
      "/inventory-review/runs", expect.objectContaining({
        review_again: true, reconsider_dismissed: false, include_ai: false,
      }),
    ));
    await waitFor(() => expect(reconsider).toBeEnabled());
    await userEvent.click(reconsider);
    await userEvent.click(screen.getByRole("button", { name: "Find suggestions" }));
    await waitFor(() => expect(api.post).toHaveBeenLastCalledWith(
      "/inventory-review/runs", expect.objectContaining({
        review_again: false, reconsider_dismissed: false,
      }),
    ));
    await waitFor(() => expect(reconsider).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Review again" }));
    await waitFor(() => expect(api.post).toHaveBeenLastCalledWith(
      "/inventory-review/runs", expect.objectContaining({
        review_again: true, reconsider_dismissed: true,
      }),
    ));
  });

  it("closes AI confirmation while the first batch is running and exposes cancellation", async () => {
    let finish!: (run: ReviewRun) => void;
    vi.mocked(api.post).mockImplementationOnce(
      () => new Promise<ReviewRun>((resolve) => { finish = resolve; }),
    );
    renderPage();
    await userEvent.click(screen.getByRole("checkbox", { name: /Include AI suggestions/ }));
    await userEvent.click(screen.getByRole("button", { name: "Review with AI" }));
    await userEvent.click(screen.getByRole("button", { name: "Run review with AI" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await userEvent.click(screen.getByRole("button", { name: "Cancel after current batch" }));
    finish(reviewRun());
    await waitFor(() => expect(screen.getByRole("button", { name: "Review with AI" })).toBeEnabled());
  });

  it("can resume an unfinished manual review after a newer scheduled review", async () => {
    const paused = reviewRun({
      id: "paused-manual", include_ai: false, status: "partial", resumable: true,
      batch_state: "cancelled", batch_version: 2, remaining_item_count: 40,
      total_item_count: 80, item_count_scanned: 40,
    });
    summary.last_run = reviewRun({ trigger_type: "scheduled", resumable: false });
    summary.unfinished_runs = [paused];
    vi.mocked(api.post).mockResolvedValueOnce({
      ...paused, status: "completed", batch_state: "completed", remaining_item_count: 0,
      item_count_scanned: 80, batch_version: 3,
    });
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Resume review" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(
      "/inventory-review/runs/paused-manual/continue", { version: 2, resume: true },
    ));
    expect(await screen.findByRole("status")).toHaveTextContent("Reviewed 80 items locally");
  });

  it("cancels after the in-flight batch and resumes saved progress without starting a new run", async () => {
    let finishBatch!: (run: ReviewRun) => void;
    const first = reviewRun({
      include_ai: false, status: "partial", resumable: true, batch_state: "paused",
      total_item_count: 120, item_count_scanned: 40, batch_version: 1,
      completed_batch_count: 1, remaining_item_count: 80,
    });
    const second = { ...first, item_count_scanned: 80, batch_version: 2,
      completed_batch_count: 2, remaining_item_count: 40 };
    const cancelled = { ...second, batch_state: "cancelled" as const, batch_version: 3 };
    const completed = { ...second, status: "completed" as const, batch_state: "completed" as const,
      item_count_scanned: 120, batch_version: 4, completed_batch_count: 3, remaining_item_count: 0 };
    vi.mocked(api.post)
      .mockResolvedValueOnce(first)
      .mockImplementationOnce(() => new Promise<ReviewRun>((resolve) => { finishBatch = resolve; }))
      .mockResolvedValueOnce(cancelled)
      .mockResolvedValueOnce(completed);
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Find suggestions" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2));
    await userEvent.click(screen.getByRole("button", { name: "Cancel after current batch" }));
    expect(screen.getByRole("button", { name: /Cancelling after current batch/ })).toBeDisabled();
    finishBatch(second);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(
      `/inventory-review/runs/${first.id}/cancel`, { version: 2 },
    ));
    await userEvent.click(await screen.findByRole("button", { name: "Resume review" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Reviewed 120 items locally"));
    expect(api.post).toHaveBeenLastCalledWith(
      `/inventory-review/runs/${first.id}/continue`, { version: 3, resume: true },
    );
    expect(api.post).toHaveBeenCalledTimes(4);
  });

  it("restores unfinished coverage silently and makes data sharing expandable", async () => {
    summary.last_run = reviewRun({
      status: "partial", resumable: true, batch_state: "paused", total_item_count: 240,
      item_count_scanned: 80, ai_coverage_recorded: true, ai_eligible_count: 65,
      ai_reviewed_count: 40, ai_item_count: 65, remaining_item_count: 160, batch_version: 2,
    });
    renderPage();
    expect(screen.getByText("AI reviewed 40 of 65 eligible items scanned so far.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Resume review" })).toBeVisible();
    expect(api.post).not.toHaveBeenCalled();
    expect(screen.getByText(/Descriptions may contain personal information/)).not.toBeVisible();
    await userEvent.click(screen.getByText("What gets sent?"));
    expect(screen.getByText(/Descriptions may contain personal information/)).toBeVisible();
  });

  it("keeps the optional schedule behind Advanced when none is configured", () => {
    renderPage();
    expect(screen.getByText("Advanced · Scheduled review")).toBeVisible();
    expect(screen.getByTestId("review-schedule-advanced")).not.toHaveAttribute(
      "open",
    );
    expect(
      screen.getByRole("heading", { name: "Scheduled review" }),
    ).not.toBeVisible();
  });

  it("renders persisted suggestions without making AI calls on open", () => {
    renderPage();
    expect(screen.getByText("Assign category “Tools”")).toBeVisible();
    expect(screen.getByText("Possible duplicate: Cordless drill")).toBeVisible();
    expect(screen.getByText("2 pending")).toBeVisible();
    expect(api.post).not.toHaveBeenCalled();
  });

  it("accepts a category suggestion and exposes undo on accepted results", async () => {
    renderPage();
    const card = screen.getByText("Assign category “Tools”").closest("li");
    expect(card).not.toBeNull();
    await userEvent.click(within(card!).getByRole("button", { name: "Apply change" }));
    await waitFor(() =>
      expect(vi.mocked(api.post)).toHaveBeenCalledWith(
        "/inventory-review/suggestions/suggestion-category/accept",
        {},
      ),
    );
  });

  it("starts with nothing selected and names the bulk action exactly", async () => {
    renderPage();
    const bulk = screen.getByRole("button", { name: "Apply selected changes" });
    expect(bulk).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "Select Assign category “Tools”" })).not.toBeChecked();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Assign category “Tools”" }));
    expect(screen.getByRole("button", { name: "Apply 1 selected change" })).toBeEnabled();
  });

  it("Skip offers Undo, and a skipped suggestion can be restored later", async () => {
    renderPage();
    const card = screen.getByText("Possible duplicate: Cordless drill").closest("li");
    await userEvent.click(within(card!).getByRole("button", { name: "Skip" }));
    await waitFor(() =>
      expect(vi.mocked(api.post)).toHaveBeenCalledWith(
        "/inventory-review/suggestions/suggestion-duplicate/dismiss",
        {},
      ),
    );
    const { toast } = await import("sonner");
    const options = vi.mocked(toast.success).mock.calls.at(-1)?.[1] as {
      action: { label: string; onClick: () => void };
    };
    expect(options.action.label).toBe("Undo");
    options.action.onClick();
    await waitFor(() =>
      expect(vi.mocked(api.post)).toHaveBeenCalledWith(
        "/inventory-review/suggestions/suggestion-duplicate/undo",
        {},
      ),
    );

    // After the message is gone, the dismissed row itself can be restored.
    cleanup();
    vi.mocked(api.post).mockClear();
    suggestions = [{ ...duplicateSuggestion, status: "dismissed" }];
    renderPage("/review?status=dismissed");
    await userEvent.click(
      screen.getByRole("button", { name: "Restore Possible duplicate: Cordless drill" }),
    );
    await waitFor(() =>
      expect(vi.mocked(api.post)).toHaveBeenCalledWith(
        "/inventory-review/suggestions/suggestion-duplicate/undo",
        {},
      ),
    );
  });

  it("shows one quiet line in a conversation and opens the suggestions on request", async () => {
    const run = reviewRun();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    client.setQueryData(["inventory-review", "run", run.id], run);
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <InventoryReview initialRun={run} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const toggle = await screen.findByRole("button", { name: /2 possible corrections.*View suggestions/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    // No row and no form is put into the conversation until it is asked for.
    expect(screen.queryByText("Assign category “Tools”")).not.toBeVisible();
    expect(screen.queryByRole("button", { name: "Apply change" })).not.toBeInTheDocument();
    await userEvent.click(toggle);
    expect(screen.getByText("Assign category “Tools”")).toBeVisible();
    expect(screen.getByRole("button", { name: "Apply change" })).toBeVisible();
  });

  it("keeps an edit that was not applied through Skip, a reload and Restore", async () => {
    const nameSuggestion: ReviewSuggestion = {
      ...categorySuggestion, id: "suggestion-name", type: "name", action_kind: "apply_name",
      title: "Tidy the name of cordless drill", category_id: null,
      before: { name: "cordless drill" }, after: { name: "Cordless drill" }, evidence: {},
    };
    suggestions = [nameSuggestion];
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Edit first" }));
    const field = screen.getByRole("textbox", { name: "Proposed name" });
    await userEvent.clear(field);
    await userEvent.type(field, "Cordless drill 18V");
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Keep for later" }));
    // The edit is not lost when the dialog closes, and Skip sends it to be kept.
    const card = screen.getByText("Tidy the name of cordless drill").closest("li")!;
    expect(within(card).getByText("Cordless drill 18V").closest("li")).toHaveTextContent("Your edit: Cordless drill 18V");
    await userEvent.click(within(card).getByRole("button", { name: "Skip" }));
    await waitFor(() =>
      expect(vi.mocked(api.post)).toHaveBeenCalledWith(
        "/inventory-review/suggestions/suggestion-name/dismiss",
        { draft: { name: "Cordless drill 18V" } },
      ),
    );

    // After a reload and Restore the server gives the kept edit back with the row.
    cleanup();
    vi.mocked(api.post).mockClear();
    suggestions = [{ ...nameSuggestion, evidence: { review_draft: { name: "Cordless drill 18V" } } }];
    renderPage();
    const restored = screen.getByText("Tidy the name of cordless drill").closest("li")!;
    expect(within(restored).getByText("Cordless drill 18V")).toBeVisible();
    await userEvent.click(within(restored).getByRole("button", { name: "Edit first" }));
    expect(screen.getByRole("textbox", { name: "Proposed name" })).toHaveValue("Cordless drill 18V");
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Keep for later" }));
    // The row's own button applies the edit, not the first proposal.
    await userEvent.click(within(restored).getByRole("button", { name: "Apply change" }));
    await waitFor(() =>
      expect(vi.mocked(api.post)).toHaveBeenCalledWith(
        "/inventory-review/suggestions/suggestion-name/accept",
        { name: "Cordless drill 18V" },
      ),
    );
  });

  it("forgets a kept edit when the proposal is put back", async () => {
    const nameSuggestion: ReviewSuggestion = {
      ...categorySuggestion, id: "suggestion-name", type: "name", action_kind: "apply_name",
      title: "Tidy the name of cordless drill", category_id: null,
      before: { name: "cordless drill" }, after: { name: "Cordless drill" }, evidence: {},
    };
    suggestions = [{ ...nameSuggestion, evidence: { review_draft: { name: "Cordless drill 18V" } } }];
    renderPage();
    const row = screen.getByText("Tidy the name of cordless drill").closest("li")!;
    await userEvent.click(within(row).getByRole("button", { name: "Edit first" }));
    const field = screen.getByRole("textbox", { name: "Proposed name" });
    await userEvent.clear(field);
    await userEvent.type(field, "Cordless drill");
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Keep for later" }));

    expect(within(row).queryByText(/Your edit/)).toBeNull();
    // Skip tells the server to forget the edit it kept.
    await userEvent.click(within(row).getByRole("button", { name: "Skip" }));
    await waitFor(() =>
      expect(vi.mocked(api.post)).toHaveBeenCalledWith(
        "/inventory-review/suggestions/suggestion-name/dismiss",
        { draft: {} },
      ),
    );
  });

  describe("an edit that is kept for later", () => {
    afterEach(() => vi.useRealTimers());
    const nameSuggestion: ReviewSuggestion = {
      ...categorySuggestion, id: "suggestion-name", type: "name", action_kind: "apply_name",
      title: "Tidy the name of cordless drill", category_id: null,
      before: { name: "cordless drill" }, after: { name: "Cordless drill" }, evidence: {},
    };
    const draftPath = "/inventory-review/suggestions/suggestion-name/draft";
    const note = "Your corrections are not saved yet. Trying again.";
    const pass = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
    const card = () => screen.getByText("Tidy the name of cordless drill").closest("li")!;
    const keep = (value: string) => {
      fireEvent.click(within(card()).getByRole("button", { name: "Edit first" }));
      fireEvent.change(screen.getByRole("textbox", { name: "Proposed name" }), { target: { value } });
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Keep for later" }));
    };
    const drafts = () => vi.mocked(api.put).mock.calls.filter(([path]) => path === draftPath);
    // An edit that the server keeps is revision 1 of it here, kept by this device
    // unless the test says that another one kept it.
    const withEdit = (kept?: string, writer: string = thisWriter()): ReviewSuggestion => ({
      ...nameSuggestion,
      evidence: kept ? { review_draft: { name: kept } } : {},
      ...(kept ? { draft_revision: 1, draft_writer: writer } : {}),
    });
    const load = (kept?: string) => {
      suggestions = [withEdit(kept)];
      renderPage();
      vi.useFakeTimers();
    };
    /** An edit as it is sent: with the revision it was made on and the name of this device. */
    const sent = (draft: object, revision = 0) => ({ draft, expected_revision: revision, writer: thisWriter() });
    const notice = () => within(card()).getByRole("group", { name: "Two corrections" });
    const conflict = () => new ApiError(409, "draft_conflict", "This row was also corrected on another device.");

    it("is kept on the server a short moment later, without Skip or Apply, and a reload shows it", async () => {
      load();
      // Typing is not sent. Only the edit that was kept is, once, a short moment later.
      fireEvent.click(within(card()).getByRole("button", { name: "Edit first" }));
      fireEvent.change(screen.getByRole("textbox", { name: "Proposed name" }), { target: { value: "Cordless" } });
      await pass(2000);
      expect(drafts()).toHaveLength(0);
      fireEvent.change(screen.getByRole("textbox", { name: "Proposed name" }), { target: { value: "Cordless drill 18V" } });
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Keep for later" }));
      await pass(599);
      expect(drafts()).toHaveLength(0);
      await pass(1);
      expect(drafts()).toEqual([[draftPath, sent({ name: "Cordless drill 18V" }), undefined]]);
      // Nothing was decided: no Skip and no Apply was sent, and the row is still there.
      expect(api.post).not.toHaveBeenCalled();
      expect(within(card()).getByText("Cordless drill 18V").closest("li")).toHaveTextContent("Your edit: Cordless drill 18V");
      // Opening the edit again and keeping the same value sends nothing.
      keep("Cordless drill 18V");
      await pass(2000);
      expect(drafts()).toHaveLength(1);

      // A reload has only what the server kept.
      cleanup();
      vi.useRealTimers();
      vi.mocked(api.put).mockClear();
      load("Cordless drill 18V");
      expect(within(card()).getByText("Cordless drill 18V").closest("li")).toHaveTextContent("Your edit: Cordless drill 18V");
      await pass(2000);
      expect(drafts()).toHaveLength(0);
      // The row's own button applies the edit, not the first proposal.
      fireEvent.click(within(card()).getByRole("button", { name: "Apply change" }));
      await pass(0);
      expect(api.post).toHaveBeenCalledWith(
        "/inventory-review/suggestions/suggestion-name/accept", { name: "Cordless drill 18V" },
      );
    });

    it("tells the server to forget the edit when the proposal is put back", async () => {
      load("Cordless drill 18V");
      keep("Cordless drill");
      await pass(600);
      // It is sent on the revision of the edit that the row showed.
      expect(drafts()).toEqual([[draftPath, sent({}, 1), undefined]]);
      expect(within(card()).queryByText(/Your edit/)).toBeNull();
    });

    it("is sent at once when the page is hidden and when the review goes away", async () => {
      load();
      keep("Cordless drill 18V");
      window.dispatchEvent(new Event("pagehide"));
      expect(drafts()).toEqual([[draftPath, sent({ name: "Cordless drill 18V" }), { keepalive: true }]]);
      keep("Cordless drill 20V");
      cleanup();
      expect(drafts()).toHaveLength(2);
      expect(drafts()[1]).toEqual([draftPath, sent({ name: "Cordless drill 20V" }), { keepalive: true }]);
    });

    it("says quietly when it could not be kept, tries again, and never blocks Apply or Skip", async () => {
      load();
      vi.mocked(api.put).mockRejectedValueOnce(new ApiError(0, "network_error", "No connection."));
      keep("Cordless drill 18V");
      await pass(600);
      expect(screen.getByText(note)).toHaveAttribute("role", "status");
      expect(within(card()).getByText("Cordless drill 18V")).toBeVisible();
      expect(within(card()).getByRole("button", { name: "Apply change" })).toBeEnabled();
      expect(within(card()).getByRole("button", { name: "Skip" })).toBeEnabled();
      await pass(5000);
      expect(drafts()).toHaveLength(2);
      expect(screen.queryByText(note)).not.toBeInTheDocument();
    });

    it("is shown again after a reload when its request was lost, is sent again, and applies nothing", async () => {
      signedIn = true;
      const copy = "housetory:review-draft:v2:user-1:house-1:inventory:suggestions:suggestion-name";
      vi.mocked(api.put).mockRejectedValueOnce(new ApiError(0, "network_error", "No connection."));
      load();
      keep("Cordless drill 18V");
      // The copy is on this device before anything is sent.
      expect(drafts()).toHaveLength(0);
      expect(JSON.parse(localStorage.getItem(copy)!)).toEqual(
        expect.objectContaining({ path: draftPath, body: { draft: { name: "Cordless drill 18V" } } }),
      );
      await pass(600);
      expect(drafts()).toHaveLength(1);
      expect(localStorage.getItem(copy)).not.toBeNull();

      // A reload: the server never got the edit, so its list has the row without it.
      cleanup();
      vi.useRealTimers();
      vi.mocked(api.put).mockClear();
      suggestions = [nameSuggestion];
      renderPage();
      expect(within(card()).getByText("Cordless drill 18V").closest("li")).toHaveTextContent("Your edit: Cordless drill 18V");
      // The suggestion still waits. Putting the edit back applied and skipped nothing.
      expect(within(card()).getByRole("button", { name: "Apply change" })).toBeEnabled();
      expect(api.post).not.toHaveBeenCalled();
      // It is sent again by itself. When the server has it, the copy is gone.
      await waitFor(() => expect(drafts()).toEqual(
        [[draftPath, expect.objectContaining({ draft: { name: "Cordless drill 18V" } }), undefined]],
      ), { timeout: 3000 });
      await waitFor(() => expect(localStorage.getItem(copy)).toBeNull());
      expect(api.post).not.toHaveBeenCalled();
    });

    it("waits beside a suggestion that another device edited, and the person chooses", async () => {
      signedIn = true;
      const copy = "housetory:review-draft:v2:user-1:house-1:inventory:suggestions:suggestion-name";
      // No request of this visit reaches the server.
      vi.mocked(api.put).mockRejectedValue(new ApiError(0, "network_error", "No connection."));
      load();
      keep("Cordless drill 18V");
      await pass(600);
      // The copy says which revision of the kept edit it was made on: none yet.
      expect(JSON.parse(localStorage.getItem(copy)!)).toEqual(expect.objectContaining({ baseRevision: 0 }));
      cleanup();
      vi.useRealTimers();
      vi.mocked(api.put).mockReset();
      // Before this device is opened again, the suggestion gets another edit on a laptop.
      suggestions = [withEdit("Drill from the laptop", "laptop-0123456789")];
      renderPage();
      // The row shows what the server has. The edit of this device is not lost: it
      // waits in one plain notice beside the row, and is not sent by itself.
      expect(within(card()).getByText("Drill from the laptop").closest("li")).toHaveTextContent("Your edit: Drill from the laptop");
      expect(within(notice()).getByRole("status")).toHaveTextContent(
        "This suggestion was also edited on another device. Yours: «Cordless drill 18V».",
      );
      await new Promise((resolve) => setTimeout(resolve, 800));
      expect(drafts()).toHaveLength(0);
      expect(localStorage.getItem(copy)).not.toBeNull();

      // "Use mine": the edit goes back into the row and is saved on the revision the
      // server has now. The suggestion still waits: nothing is applied or skipped.
      vi.mocked(api.put).mockResolvedValueOnce({ ...withEdit("Cordless drill 18V"), draft_revision: 2 });
      fireEvent.click(within(notice()).getByRole("button", { name: "Use mine" }));
      expect(within(card()).getByText("Cordless drill 18V").closest("li")).toHaveTextContent("Your edit: Cordless drill 18V");
      expect(within(card()).queryByRole("group", { name: "Two corrections" })).toBeNull();
      await waitFor(() => expect(drafts()).toEqual(
        [[draftPath, sent({ name: "Cordless drill 18V" }, 1), undefined]],
      ), { timeout: 3000 });
      await waitFor(() => expect(localStorage.getItem(copy)).toBeNull());
      expect(api.post).not.toHaveBeenCalled();
    });

    it("shows the other device's edit when a save meets a newer one, and drops this one when the person keeps the other", async () => {
      signedIn = true;
      const copy = "housetory:review-draft:v2:user-1:house-1:inventory:suggestions:suggestion-name";
      load();
      // Both devices have the review open. The laptop keeps its edit first.
      vi.mocked(api.put).mockRejectedValueOnce(conflict());
      keep("Cordless drill 18V");
      suggestions = [withEdit("Drill from the laptop", "laptop-0123456789")];
      await pass(600);
      await pass(0);
      expect(drafts()).toEqual([[draftPath, sent({ name: "Cordless drill 18V" }), undefined]]);
      // The row shows the laptop's edit, with the edit of this device beside it.
      expect(within(card()).getByText("Drill from the laptop")).toBeVisible();
      expect(within(notice()).getByRole("status")).toHaveTextContent("Yours: «Cordless drill 18V».");
      expect(screen.queryByText(note)).not.toBeInTheDocument();
      // It is not sent again by itself.
      await pass(60_000);
      expect(drafts()).toHaveLength(1);
      // Apply takes the row as it is shown. The edit that waits is not part of it.
      // "Keep the other": the copy is removed and nothing is sent.
      fireEvent.click(within(notice()).getByRole("button", { name: "Keep the other" }));
      expect(within(card()).queryByRole("group", { name: "Two corrections" })).toBeNull();
      expect(localStorage.getItem(copy)).toBeNull();
      fireEvent.click(within(card()).getByRole("button", { name: "Apply change" }));
      await pass(0);
      expect(api.post).toHaveBeenCalledWith(
        "/inventory-review/suggestions/suggestion-name/accept", { name: "Drill from the laptop" },
      );
      expect(drafts()).toHaveLength(1);
    });

    it("goes on from an edit that this page skipped, without a question", async () => {
      load();
      vi.mocked(api.put).mockResolvedValueOnce(withEdit("Cordless drill 18V"));
      keep("Cordless drill 18V");
      await pass(600);
      expect(drafts()).toHaveLength(1);
      // Skip keeps the edit with the suggestion, one revision on, from no device.
      vi.mocked(api.post).mockResolvedValueOnce({
        suggestion_id: "suggestion-name", status: "skipped", message: "Suggestion dismissed.",
        suggestion: { ...withEdit("Cordless drill 18V"), status: "dismissed", draft_revision: 2, draft_writer: null },
      });
      fireEvent.click(within(card()).getByRole("button", { name: "Skip" }));
      await pass(0);
      // The suggestion waits again (Undo). The next edit is made on the revision
      // the skip left, so the server keeps it and nothing is asked.
      keep("Cordless drill 20V");
      await pass(600);
      expect(drafts().at(-1)).toEqual([draftPath, sent({ name: "Cordless drill 20V" }, 2), undefined]);
    });

    it("is kept when an older edit of this browser reached the server without an answer", async () => {
      signedIn = true;
      const copy = "housetory:review-draft:v2:user-1:house-1:inventory:suggestions:suggestion-name";
      // A slow link: the request reaches the server, but its answer never reaches the page.
      vi.mocked(api.put).mockImplementationOnce(() => new Promise(() => undefined));
      load();
      keep("Cordless drill 18V");
      await pass(600);
      expect(drafts()).toHaveLength(1);
      // The person changes the edit again. The tab dies before that is sent.
      keep("Cordless drill 20V");
      expect(JSON.parse(localStorage.getItem(copy)!)).toEqual(expect.objectContaining({
        body: { draft: { name: "Cordless drill 20V" } }, baseRevision: 0,
      }));
      vi.mocked(api.put).mockRejectedValueOnce(new ApiError(0, "network_error", "No connection."));
      cleanup();
      vi.useRealTimers();
      vi.mocked(api.put).mockClear();
      // The review is opened again. The server keeps the first edit, which this
      // browser sent itself, so the newer one is still good: it is shown and sent.
      suggestions = [withEdit("Cordless drill 18V")];
      renderPage();
      expect(within(card()).getByText("Cordless drill 20V").closest("li")).toHaveTextContent("Your edit: Cordless drill 20V");
      await waitFor(() => expect(drafts()).toEqual(
        [[draftPath, sent({ name: "Cordless drill 20V" }, 1), undefined]],
      ), { timeout: 3000 });
      await waitFor(() => expect(localStorage.getItem(copy)).toBeNull());
      expect(api.post).not.toHaveBeenCalled();
    });

    it("goes with Apply and with the bulk action, and a waiting save does no harm", async () => {
      load();
      keep("Cordless drill 18V");
      fireEvent.click(within(card()).getByRole("button", { name: "Apply change" }));
      await pass(0);
      expect(api.post).toHaveBeenCalledWith(
        "/inventory-review/suggestions/suggestion-name/accept", { name: "Cordless drill 18V" },
      );
      await pass(5000);
      expect(drafts()).toHaveLength(0);

      // The bulk action applies a selected suggestion with its kept edit as well.
      cleanup();
      vi.useRealTimers();
      vi.mocked(api.post).mockClear();
      load("Cordless drill 18V");
      vi.mocked(api.post).mockResolvedValueOnce({
        applied_count: 1, skipped_count: 0, stale_count: 0, unsupported_count: 0,
        results: [{ suggestion_id: "suggestion-name", status: "applied", message: "Applied." }],
      });
      fireEvent.click(screen.getByRole("checkbox", { name: "Select Tidy the name of cordless drill" }));
      fireEvent.click(screen.getByRole("button", { name: "Apply 1 selected change" }));
      await pass(0);
      expect(api.post).toHaveBeenCalledWith("/inventory-review/suggestions/bulk-accept", {
        suggestion_ids: ["suggestion-name"], edits: { "suggestion-name": { name: "Cordless drill 18V" } },
      });
    });
  });

  it("keeps duplicate findings advisory and opens a comparison", async () => {
    renderPage();
    const card = screen.getByText("Possible duplicate: Cordless drill").closest("li");
    expect(card).not.toBeNull();
    expect(within(card!).queryByRole("button", { name: "Apply change" })).toBeNull();
    await userEvent.click(within(card!).getByRole("button", { name: "Compare" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/does not merge inventory/i)).toBeVisible();
    expect(within(dialog).getAllByText("Cordless drill").length).toBeGreaterThan(1);
  });

  it("requires confirmation before the optional AI pass and sends the selected scope", async () => {
    renderPage();
    await userEvent.click(
      screen.getByRole("checkbox", {
        name: /Include AI suggestions/,
      }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Review with AI" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/Usage charges may apply/i)).toBeVisible();
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Run review with AI" }),
    );
    await waitFor(() =>
      expect(vi.mocked(api.post)).toHaveBeenCalledWith(
        "/inventory-review/runs",
        expect.objectContaining({
          scope_type: "household",
          scope_id: null,
          item_ids: null,
          include_ai: true,
        }),
      ),
    );
    await userEvent.click(screen.getByText("Review details"));
    expect(
      await screen.findByText(/AI used via OpenAI household · gpt-test · 2 items selected for AI/),
    ).toBeVisible();
  });

  it("round-trips URL-backed pending status, type and search through item origins", async () => {
    renderPage(
      "/review?scope_type=household&status=pending&suggestion_type=category&q=Tools",
    );
    expect(screen.getByLabelText("Filter suggestions by status")).toHaveValue(
      "pending",
    );
    expect(screen.getByLabelText("Filter suggestions by type")).toHaveValue(
      "category",
    );
    expect(screen.getByLabelText("Search suggestions")).toHaveValue("Tools");

    const itemLink = screen.getAllByRole("link", { name: "Cordless drill" })[0]!;
    const from = originFromHref(itemLink.getAttribute("href")!);
    expect(from.get("scope_type")).toBe("household");
    expect(from.get("status")).toBe("pending");
    expect(from.get("suggestion_type")).toBe("category");
    expect(from.get("q")).toBe("Tools");

    await userEvent.selectOptions(
      screen.getByLabelText("Filter suggestions by status"),
      "accepted",
    );
    await waitFor(() =>
      expect(screen.getByTestId("location-search")).toHaveTextContent(
        "status=accepted",
      ),
    );
    const acceptedLink = screen.getAllByRole("link", { name: "Cordless drill" })[0]!;
    expect(originFromHref(acceptedLink.getAttribute("href")!).get("status")).toBe(
      "accepted",
    );

    await userEvent.selectOptions(
      screen.getByLabelText("Filter suggestions by type"),
      "name",
    );
    await waitFor(() =>
      expect(screen.getByTestId("location-search")).toHaveTextContent(
        "suggestion_type=name",
      ),
    );
    await userEvent.clear(screen.getByLabelText("Search suggestions"));
    await userEvent.type(screen.getByLabelText("Search suggestions"), "Bench");
    await waitFor(
      () =>
        expect(screen.getByTestId("location-search")).toHaveTextContent("q=Bench"),
      { timeout: 1500 },
    );
  });

  it("resets filters to validated defaults without losing scope", async () => {
    renderPage(
      "/review?scope_type=room&scope_id=room-1&status=not-a-status&suggestion_type=not-a-type&q=stale",
    );
    expect(screen.getByLabelText("Filter suggestions by status")).toHaveValue(
      "pending",
    );
    expect(screen.getByLabelText("Filter suggestions by type")).toHaveValue("");
    await userEvent.click(screen.getByRole("button", { name: "Reset filters" }));
    await waitFor(() =>
      expect(screen.getByTestId("location-search")).not.toHaveTextContent("status="),
    );
    const search = screen.getByTestId("location-search").textContent ?? "";
    expect(search).not.toContain("suggestion_type=");
    expect(search).not.toContain("q=");
    expect(search).toContain("scope_type=room");
    expect(search).toContain("scope_id=room-1");
    expect(screen.getByLabelText("Search suggestions")).toHaveValue("");
  });

  it("collapses the filters behind a keyboard-operable toggle when there is nothing to filter", async () => {
    suggestions = [];
    renderPage();
    expect(screen.queryByLabelText("Filter suggestions by status")).toBeNull();
    expect(screen.queryByRole("button", { name: "Reset filters" })).toBeNull();
    const toggle = screen.getByRole("button", { name: "Filter" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");

    toggle.focus();
    await userEvent.keyboard("{Enter}");
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const status = screen.getByLabelText("Filter suggestions by status");
    expect(status.closest(`#${toggle.getAttribute("aria-controls")}`)).not.toBeNull();
    expect(screen.getByLabelText("Filter suggestions by type")).toBeVisible();
    expect(screen.getByLabelText("Search suggestions")).toBeVisible();

    await userEvent.click(toggle);
    expect(screen.queryByLabelText("Filter suggestions by status")).toBeNull();
  });

  it("shows the filters without a toggle when suggestions exist", () => {
    renderPage();
    expect(screen.getByLabelText("Filter suggestions by status")).toBeVisible();
    expect(screen.getByLabelText("Filter suggestions by type")).toBeVisible();
    expect(screen.getByLabelText("Search suggestions")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Filter" })).toBeNull();
  });

  it("keeps a visible reset when an active filter returns nothing, and stays open after clearing", async () => {
    suggestions = [];
    renderPage("/review?suggestion_type=name");
    expect(screen.getByText("No suggestions match.")).toBeVisible();
    expect(screen.getByLabelText("Filter suggestions by type")).toHaveValue("name");

    await userEvent.click(screen.getByRole("button", { name: "Reset filters" }));
    await waitFor(() =>
      expect(screen.getByTestId("location-search")).not.toHaveTextContent(
        "suggestion_type=",
      ),
    );
    expect(screen.getByLabelText("Filter suggestions by type")).toHaveValue("");
    expect(screen.getByText("Nothing waiting for review.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Filter" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  it("says that nothing changes without approval exactly once", async () => {
    renderPage();
    await userEvent.click(screen.getByText("Review again options"));
    const reassurance =
      /nothing (is |has been )?(changes|changed|renamed)|never changes|until you|read-only|past decisions|decisions (stay|remain)/i;
    expect(screen.getAllByText(reassurance)).toHaveLength(1);
    expect(
      screen.getByText(
        "Nothing changes until you accept a suggestion, and past decisions stay in history.",
      ),
    ).toBeVisible();
  });

  it("preserves selected-item scope and queue filters in comparison links", async () => {
    suggestions = [duplicateSuggestion];
    renderPage(
      "/review?scope_type=items&item_ids=item-drill,item-copy&status=pending&suggestion_type=possible_duplicate&q=Cordless",
    );
    expect(screen.getByLabelText("Review scope type")).toHaveValue("items");
    const duplicateCard = screen
      .getByText("Possible duplicate: Cordless drill")
      .closest("li");
    expect(duplicateCard).not.toBeNull();
    await userEvent.click(
      within(duplicateCard!).getByRole("button", { name: "Compare" }),
    );
    const dialog = screen.getByRole("dialog");
    const comparisonLinks = within(dialog).getAllByRole("link", {
      name: "Open item",
    });
    expect(comparisonLinks).toHaveLength(2);
    for (const link of comparisonLinks) {
      const from = originFromHref(link.getAttribute("href")!);
      expect(from.get("scope_type")).toBe("items");
      expect(from.get("item_ids")).toBe("item-drill,item-copy");
      expect(from.get("status")).toBe("pending");
      expect(from.get("suggestion_type")).toBe("possible_duplicate");
      expect(from.get("q")).toBe("Cordless");
    }
  });

  it("keeps viewers read-only while still showing the queue", () => {
    canWrite = false;
    owner = false;
    renderPage();
    expect(screen.getByText("Assign category “Tools”")).toBeVisible();
    expect(screen.getByRole("button", { name: "Apply change" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Find suggestions" })).toBeDisabled();
    expect(
      screen.getByRole("checkbox", {
        name: /Include AI suggestions/,
      }),
    ).toBeDisabled();
  });

  it("labels organisation category and tags and accepts the combined suggestion", async () => {
    suggestions = [organisationSuggestion];
    renderPage("/review?suggestion_type=organisation");
    expect(screen.getByLabelText("Filter suggestions by type")).toHaveValue(
      "organisation",
    );
    const card = screen
      .getByText("Organise as “Camping equipment” with 3 tags")
      .closest("li");
    expect(card).not.toBeNull();
    expect(within(card!).getByText("Organisation")).toBeVisible();
    // The row shows what the item has now and what it would get.
    expect(within(card!).getByText("Camping equipment (new)").closest("li")).toHaveTextContent(
      /^Category: .* changes to Camping equipment \(new\)$/,
    );
    expect(within(card!).getByText("outdoors, camping, cooking").closest("li")).toHaveTextContent(
      "Tags: outdoors, camping, cooking",
    );
    await userEvent.click(
      within(card!).getByRole("button", { name: "Apply changes" }),
    );
    await waitFor(() =>
      expect(vi.mocked(api.post)).toHaveBeenCalledWith(
        "/inventory-review/suggestions/suggestion-organisation/accept",
        {},
      ),
    );
  });

  it("shows proposals for one category together, with single review and a group apply", async () => {
    const proposal = (id: string, name: string, category: string): ReviewSuggestion => ({
      ...organisationSuggestion,
      id,
      title: `Categorise ${name}`,
      item_id: `item-${id}`,
      item: item({ id: `item-${id}`, name }),
      after: { category_id: null, category_name: category, category_is_new: true, tags: [] },
      fingerprint: `fingerprint-${id}`,
    });
    // The duplicate finding sits between the two related proposals in the list.
    suggestions = [
      proposal("tent", "Family tent", "Camping & Hiking"),
      duplicateSuggestion,
      proposal("pillows", "Camp pillows", "camping &  hiking"),
      categorySuggestion,
    ];
    renderPage();
    const group = screen.getByRole("region", { name: "Camping & Hiking group" });
    expect(within(group).getByRole("heading", { name: "Camping & Hiking (new)" })).toBeVisible();
    expect(within(group).getAllByRole("article").map((row) => row.getAttribute("aria-label"))).toEqual([
      "Categorise Family tent",
      "Categorise Camp pillows",
    ]);
    // Each proposal can still be decided by itself.
    expect(within(group).getAllByRole("button", { name: "Apply changes" })).toHaveLength(2);
    expect(within(group).getAllByRole("button", { name: "Skip" })).toHaveLength(2);
    // A category that one suggestion proposes is not a group.
    expect(screen.queryByRole("region", { name: "Tools group" })).toBeNull();
    // Showing the group applies nothing.
    expect(api.post).not.toHaveBeenCalled();

    await userEvent.click(within(group).getByRole("button", { name: "Apply group (2)" }));
    await waitFor(() =>
      expect(vi.mocked(api.post)).toHaveBeenCalledWith(
        "/inventory-review/suggestions/bulk-accept",
        { suggestion_ids: ["tent", "pillows"] },
      ),
    );
  });

  it("groups an existing category by its record, not by its name, and follows a kept edit", async () => {
    const category = (id: string, name: string, parent_id: string | null): Category => ({
      id, name, parent_id, color: null, description: null, sort_order: 0, item_count: 0,
      created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
    });
    categoryList = [
      category("camping", "Camping", null),
      category("camping-accessories", "Accessories", "camping"),
      category("workshop", "Workshop", null),
      category("workshop-accessories", "Accessories", "workshop"),
    ];
    const proposal = (id: string, categoryId: string): ReviewSuggestion => ({
      ...organisationSuggestion,
      id,
      title: `Categorise ${id}`,
      category_id: categoryId,
      after: { category_id: categoryId, category_name: "Accessories", category_is_new: false, tags: [] },
      fingerprint: `fingerprint-${id}`,
    });
    suggestions = [
      proposal("headlamp", "camping-accessories"),
      proposal("vise", "workshop-accessories"),
      // Proposed for Tools, but the person chose the camping category under "Edit first".
      { ...categorySuggestion, evidence: { review_draft: { category_id: "camping-accessories" } } },
    ];
    renderPage();
    const group = screen.getByRole("region", { name: "Camping / Accessories group" });
    expect(within(group).getAllByRole("article").map((row) => row.getAttribute("aria-label"))).toEqual([
      "Categorise headlamp",
      "Assign category “Tools”",
    ]);
    // The other "Accessories" is another category. It is not put in this group.
    expect(screen.getAllByRole("region", { name: / group$/ })).toHaveLength(1);
    expect(within(group).queryByText("Categorise vise")).toBeNull();
    expect(screen.getByText("Categorise vise")).toBeVisible();

    await userEvent.click(within(group).getByRole("button", { name: "Apply group (2)" }));
    await waitFor(() =>
      expect(vi.mocked(api.post)).toHaveBeenCalledWith(
        "/inventory-review/suggestions/bulk-accept",
        {
          suggestion_ids: ["headlamp", "suggestion-category"],
          edits: { "suggestion-category": { category_id: "camping-accessories" } },
        },
      ),
    );
  });

  it("keeps a proposal made by name with proposals for the category once it exists", () => {
    // The stove was proposed for a new category. An approval created it since, and the
    // pillows proposal carries its id. Both apply to the one category.
    const stove: ReviewSuggestion = {
      ...organisationSuggestion,
      id: "stove",
      title: "Categorise Camp stove",
      resolved_category_id: "camping-hiking",
      after: { category_id: null, category_name: "Camping & Hiking", category_is_new: true, tags: [] },
      fingerprint: "fingerprint-stove",
    };
    const pillows: ReviewSuggestion = {
      ...organisationSuggestion,
      id: "pillows",
      title: "Categorise Camp pillows",
      category_id: "camping-hiking",
      resolved_category_id: "camping-hiking",
      after: { category_id: "camping-hiking", category_name: "Camping & Hiking", category_is_new: false, tags: [] },
      fingerprint: "fingerprint-pillows",
    };
    suggestions = [stove, duplicateSuggestion, pillows];
    renderPage();
    const group = screen.getByRole("region", { name: "Camping & Hiking group" });
    expect(within(group).getAllByRole("article").map((row) => row.getAttribute("aria-label"))).toEqual([
      "Categorise Camp stove",
      "Categorise Camp pillows",
    ]);
    expect(within(group).getByRole("button", { name: "Apply group (2)" })).toBeEnabled();
    // The category exists, so neither the group nor the stove row calls it new.
    expect(within(group).getByRole("heading", { name: "Camping & Hiking" })).toBeVisible();
    expect(within(group).queryByText(/\(new\)/)).toBeNull();
  });

  it("shows failed AI coverage plainly and keeps provider diagnostics expandable", async () => {
    summary.last_run = reviewRun({
      status: "partial",
      ai_item_count: 5,
      ai_error: "AI organisation review failed: provider timed out. Offline suggestions were kept.",
      partial_reason: "AI provider access failed.",
    });
    renderPage();
    expect(screen.getByText(/AI reviewed 0 items. Full AI eligibility was not recorded/)).toBeVisible();
    await userEvent.click(screen.getByText("Review details"));
    expect(
      screen.getByText(
        /AI failed via OpenAI household · gpt-test · 5 items selected for AI · offline suggestions kept/,
      ),
    ).toBeVisible();
    expect(screen.getByText(/Suggestions: 3 new · 2 already queued/)).toBeVisible();
    expect(screen.getByText(/AI review: .*provider timed out/)).toBeVisible();
  });

  it("distinguishes an AI skip with no eligible items from a completed request", async () => {
    summary.last_run = reviewRun({
      ai_used: false,
      ai_item_count: 0,
      ai_provider_label: null,
      ai_model: null,
    });
    renderPage();
    await userEvent.click(screen.getByText("Review details"));
    expect(
      screen.getByText(/AI skipped · no eligible items need organisation · 0 items selected for AI/),
    ).toBeVisible();
    expect(screen.queryByText(/AI used via/)).toBeNull();
  });
});
