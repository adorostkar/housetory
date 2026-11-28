import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight,
  Check,
  ChevronDown,
  ClipboardCheck,
  Eye,
  Filter,
  Search,
  Undo2,
} from "lucide-react";
import * as React from "react";
import { createSearchParams, Link, useSearchParams, type SetURLSearchParams } from "react-router-dom";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { CaptureReviewQueue } from "@/components/capture-review-queue";
import { ReviewRow, type ReviewValue } from "@/components/review-row";
import { EmptyState } from "@/components/empty-state";
import { FormError } from "@/components/form-field";
import { PageHeader } from "@/components/page-header";
import { SectionNav } from "@/components/section-nav";
import { ReviewSchedulePanel } from "@/components/review-schedule-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { api, ApiError, getApiErrorMessage } from "@/lib/api";
import { copyConflicts, DraftConflictNotice, DraftSaveNotice, useDraftAutosave } from "@/lib/review-drafts";
import {
  appendOrigin,
  itemOrigin,
  readOrigin,
  rememberListScroll,
  useRestoreListScroll,
} from "@/lib/navigation";
import {
  queryKeys,
  useAiStatus,
  useCanWrite,
  useCategories,
  useInvalidateInventory,
  useLocations,
  useProperties,
  useReviewScopeItems,
  useReviewSuggestions,
  useReviewSummary,
  useRooms,
  useSession,
} from "@/lib/queries";
import type {
  ItemSummary,
  ReviewBulkAcceptResult,
  ReviewDecision,
  ReviewRun,
  ReviewScopeType,
  ReviewSuggestion,
  ReviewSuggestionStatus,
  ReviewSuggestionType,
} from "@/lib/types";
import {
  cn,
  flattenLocations,
  locationLabel,
  locationPath,
  pluralize,
  roomPath,
} from "@/lib/utils";
import {
  SCOPES,
  STATUS_VALUES,
  TYPE_LABELS,
  TYPE_VALUES,
  aiRunSummary,
  existingCategoryKey,
  groupBySharedCategory,
  newCategoryKey,
  organisationTagNames,
  reviewScopeLabel,
  stringField,
  stringList,
  timestamp,
} from "@/pages/review-page-helpers";
import { ItemPickerDialog, ItemReference, ReviewAiConsent, SuggestionStatusBadge } from "@/pages/review-page-parts";

export function InventoryReview({
  initialRun, assistantRunId,
}: { initialRun?: ReviewRun; assistantRunId?: string } = {}) {
  const embedded = Boolean(initialRun);
  const initialRunId = initialRun?.id;
  const [urlParams, setUrlParams] = useSearchParams();
  const [localParams, setLocalParams] = React.useState(() => {
    const params = new URLSearchParams({ scope_type: initialRun?.scope_type ?? "household" });
    if (initialRun?.scope_id) params.set("scope_id", initialRun.scope_id);
    if (initialRun?.scope_item_ids?.length) params.set("item_ids", initialRun.scope_item_ids.join(","));
    return params;
  });
  const searchParams = embedded ? localParams : urlParams;
  const setSearchParams: SetURLSearchParams = embedded
    ? (next) => setLocalParams((previous) => createSearchParams(
        typeof next === "function" ? next(previous) : next,
      ))
    : setUrlParams;
  const canWrite = useCanWrite();
  const session = useSession();
  const isOwner = session.data?.role === "owner";
  const queryClient = useQueryClient();
  const invalidateInventory = useInvalidateInventory();
  const propertiesQuery = useProperties();
  const roomsQuery = useRooms();
  const locationsQuery = useLocations();
  const categoriesQuery = useCategories();
  const summaryQuery = useReviewSummary();
  const aiStatus = useAiStatus("assistant", {
    refetchOnMount: false,
  });

  const initialItemIds = (searchParams.get("item_ids") ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean)
    .slice(0, 100);
  const requestedScope = searchParams.get("scope_type");
  const [scopeType, setScopeType] = React.useState<ReviewScopeType>(
    requestedScope && SCOPES.some((entry) => entry.value === requestedScope)
      ? (requestedScope as ReviewScopeType)
      : initialItemIds.length
        ? "items"
        : "household",
  );
  const [scopeId, setScopeId] = React.useState(searchParams.get("scope_id") ?? "");
  const [selectedItemIds, setSelectedItemIds] = React.useState<string[]>(initialItemIds);
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [includeAi, setIncludeAi] = React.useState(false);
  const [aiConfirmOpen, setAiConfirmOpen] = React.useState(false);
  const [reviewAgain, setReviewAgain] = React.useState(false);
  const [reconsiderDismissed, setReconsiderDismissed] = React.useState(false);
  const [requestId, setRequestId] = React.useState(() => crypto.randomUUID());
  const [lastRun, setLastRun] = React.useState<ReviewRun | null>(null);
  const selectedRunId = lastRun?.id ?? initialRunId ?? urlParams.get("run_id") ?? undefined;
  const runQuery = useQuery({
    queryKey: queryKeys.reviewRun(selectedRunId),
    queryFn: () => api.get<ReviewRun>(`/inventory-review/runs/${selectedRunId}`),
    enabled: Boolean(selectedRunId),
    refetchInterval: (query) => query.state.data?.background_active ? 1000 : false,
  });
  React.useEffect(() => {
    if (embedded && runQuery.data) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.reviewSuggestionsAll });
      void queryClient.invalidateQueries({ queryKey: queryKeys.reviewSummary });
    }
  }, [embedded, runQuery.data, queryClient]);
  const [runError, setRunError] = React.useState<string | null>(null);
  const stopReview = React.useRef(false);
  const [cancelRequested, setCancelRequested] = React.useState(false);
  const mounted = React.useRef(true);
  React.useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; stopReview.current = true; };
  }, []);
  const rawStatusFilter = searchParams.get("status");
  const statusFilter: ReviewSuggestionStatus = STATUS_VALUES.includes(
    rawStatusFilter as ReviewSuggestionStatus,
  )
    ? (rawStatusFilter as ReviewSuggestionStatus)
    : "pending";
  const rawTypeFilter = searchParams.get("suggestion_type");
  const typeFilter: ReviewSuggestionType | "" =
    rawTypeFilter && TYPE_VALUES.includes(rawTypeFilter as ReviewSuggestionType)
      ? (rawTypeFilter as ReviewSuggestionType)
      : "";
  const qParam = (searchParams.get("q") ?? "").slice(0, 160);
  const filtersActive = statusFilter !== "pending" || Boolean(typeFilter) || Boolean(qParam);
  const [filtersOpen, setFiltersOpen] = React.useState(filtersActive);
  // Once a filter is in use the panel stays open, so clearing it never unmounts the control in use.
  if (filtersActive && !filtersOpen) setFiltersOpen(true);
  const [suggestionSearch, setSuggestionSearch] = React.useState(qParam);
  const [suggestionOffset, setSuggestionOffset] = React.useState(0);
  const debouncedQuery = useDebouncedValue(qParam, 250);
  const [selectedSuggestionIds, setSelectedSuggestionIds] = React.useState<Set<string>>(
    new Set(),
  );
  const [editTarget, setEditTarget] = React.useState<ReviewSuggestion | null>(null);
  const [editName, setEditName] = React.useState("");
  const [editCategoryId, setEditCategoryId] = React.useState("");
  const [compareTarget, setCompareTarget] = React.useState<ReviewSuggestion | null>(
    null,
  );

  React.useEffect(() => {
    const nextScope = searchParams.get("scope_type");
    const nextIds = (searchParams.get("item_ids") ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean)
      .slice(0, 100);
    if (nextIds.length) {
      setScopeType("items");
      setSelectedItemIds(nextIds);
    } else if (nextScope && SCOPES.some((entry) => entry.value === nextScope)) {
      setScopeType(nextScope as ReviewScopeType);
    }
    const nextScopeId = searchParams.get("scope_id");
    if (nextScopeId) setScopeId(nextScopeId);
  }, [searchParams]);

  React.useEffect(() => {
    setSuggestionSearch(qParam);
  }, [qParam]);

  const queueFilterSignature = `${statusFilter}|${typeFilter}|${qParam}|${scopeType}|${selectedItemIds.join(",")}`;
  const previousQueueFilterSignature = React.useRef(queueFilterSignature);
  React.useEffect(() => {
    if (previousQueueFilterSignature.current === queueFilterSignature) return;
    previousQueueFilterSignature.current = queueFilterSignature;
    setSelectedSuggestionIds(new Set());
    setSuggestionOffset(0);
  }, [queueFilterSignature]);

  const suggestionsQuery = useReviewSuggestions({
    status: statusFilter,
    suggestion_type: typeFilter || undefined,
    q: debouncedQuery.trim() || undefined,
    limit: 50,
    offset: suggestionOffset,
    item_ids: scopeType === "items" ? selectedItemIds : undefined,
    review_run_id: embedded ? selectedRunId : undefined,
  });
  const scopeItemsQuery = useReviewScopeItems(
    selectedItemIds,
    scopeType === "items",
  );
  const scopeItems = scopeItemsQuery.data?.items ?? [];
  const properties = propertiesQuery.data?.items ?? [];
  const rooms = roomsQuery.data?.items ?? [];
  const locations = locationsQuery.data?.items ?? [];
  const flatLocations = flattenLocations(locations);
  const categories = categoriesQuery.data?.items ?? [];
  const selectedProperty = properties.find((entry) => entry.id === scopeId);
  const selectedRoom = rooms.find((entry) => entry.id === scopeId);
  const selectedLocation = locations.find((entry) => entry.id === scopeId);
  const selectedLocationLabel = selectedLocation
    ? selectedLocation.identifier ?? selectedLocation.name
    : null;
  const scopeLabel = reviewScopeLabel({
    scopeType,
    propertyName: selectedProperty?.name ?? null,
    roomName: selectedRoom?.name ?? null,
    containerLabel: selectedLocationLabel,
    selectedCount: selectedItemIds.length,
  });
  const originParams = new URLSearchParams();
  const returnOrigin = readOrigin(searchParams);
  if (returnOrigin) {
    originParams.set("from", returnOrigin.path);
    originParams.set("from_label", returnOrigin.label);
  }
  originParams.set("scope_type", scopeType);
  originParams.set("status", statusFilter);
  if (typeFilter) originParams.set("suggestion_type", typeFilter);
  if (qParam) originParams.set("q", qParam);
  if (scopeType === "items" && selectedItemIds.length) {
    originParams.set("item_ids", selectedItemIds.join(","));
  } else if (scopeType !== "household" && scopeType !== "items" && scopeId) {
    originParams.set("scope_id", scopeId);
  }
  const origin = itemOrigin(`/review?${originParams.toString()}`, "Review");
  const aiReady = Boolean(aiStatus.data?.configured);
  const aiProvider = aiReady
    ? aiStatus.data?.provider_label ??
      aiStatus.data?.provider ??
      "the Assistant task"
    : "the Assistant task";

  const updateUrlScope = (nextType: ReviewScopeType, nextId: string) => {
    setScopeType(nextType);
    setScopeId(nextId);
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.set("scope_type", nextType);
        next.delete("run_id");
        if (nextId) next.set("scope_id", nextId);
        else next.delete("scope_id");
        next.delete("item_ids");
        return next;
      },
      { replace: true },
    );
  };

  const updateQueueFilter = (
    key: "status" | "suggestion_type",
    value: string,
  ) => {
    setSelectedSuggestionIds(new Set());
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      if (
        (key === "status" && value === "pending") ||
        (key === "suggestion_type" && !value)
      ) {
        next.delete(key);
      } else {
        next.set(key, value);
      }
      return next;
    });
  };

  const refreshReview = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.reviewSummary });
    void queryClient.invalidateQueries({
      queryKey: queryKeys.reviewSuggestionsAll,
    });
    void queryClient.invalidateQueries({ queryKey: queryKeys.aiStatus });
  };

  const runReview = useMutation({
    mutationFn: async (request: { resume?: ReviewRun; reviewAgain?: boolean; includeAi?: boolean }) => {
      if (!canWrite) throw new Error("Review changes require write access.");
      stopReview.current = false;
      setCancelRequested(false);
      const resume = request.resume;
      let run = resume ? await api.post<ReviewRun>(`/inventory-review/runs/${resume.id}/continue`, {
        version: resume.batch_version, resume: true, ...(embedded ? { background: true } : {}),
      }) : await api.post<ReviewRun>("/inventory-review/runs", {
        scope_type: scopeType,
        scope_id: scopeType === "items" || scopeType === "household" ? null : scopeId,
        item_ids: scopeType === "items" ? selectedItemIds : null,
        include_ai: request.includeAi ?? includeAi,
        // In the conversation, confirming or retrying keeps what the review was asked to do.
        review_again: Boolean(request.reviewAgain ?? (embedded && displayedRun?.review_again)),
        reconsider_dismissed: Boolean(request.reviewAgain === undefined && embedded
          ? displayedRun?.reconsider_dismissed
          : request.reviewAgain && reconsiderDismissed),
        request_id: requestId,
        ...(assistantRunId ? { assistant_run_id: assistantRunId, assistant_review_id: initialRunId } : {}),
        ...(embedded ? { background: true } : {}),
      });
      if (embedded) return run;
      while (true) {
        if (mounted.current) setLastRun(run);
        refreshReview();
        if (!run.resumable || !run.remaining_item_count || run.ai_error ||
            run.batch_state === "cancelled" || !mounted.current) break;
        if (stopReview.current) {
          run = await api.post<ReviewRun>(`/inventory-review/runs/${run.id}/cancel`, {
            version: run.batch_version,
          });
          break;
        }
        run = await api.post<ReviewRun>(`/inventory-review/runs/${run.id}/continue`, {
          version: run.batch_version,
        });
      }
      return run;
    },
    onSuccess: (run) => {
      setLastRun(run);
      setRunError(null);
      setRequestId(crypto.randomUUID());
      setSelectedSuggestionIds(new Set());
      refreshReview();
      if (assistantRunId) void queryClient.invalidateQueries({ queryKey: queryKeys.assistantRunsAll });
      const prefix = run.background_active ? "Review queued" : run.status === "partial" ? "Review paused" : "Review complete";
      toast.success(
        `${prefix}: ${pluralize(run.created_suggestion_count, "new suggestion")}, ${run.existing_suggestion_count} already queued.`,
      );
    },
    onError: (error) => {
      setRunError(getApiErrorMessage(error));
      if (error instanceof ApiError &&
          ["review_provider_changed", "review_capability_changed", "review_request_reused"].includes(error.code)) {
        setRequestId(crypto.randomUUID());
      }
      refreshReview();
      toast.error(getApiErrorMessage(error));
    },
  });

  // An edit that was started under "Edit first" but not applied. It is kept when the
  // dialog closes. The server keeps it too: by itself a short moment later, and with
  // Skip. It comes back with a reload and with Restore.
  // An edit that is kept for later is also kept on the server, without Skip or Apply.
  const autosave = useDraftAutosave({ kind: "inventory", id: "suggestions" });
  const [editDrafts, setEditDrafts] = React.useState<Record<string, { name?: string; categoryId?: string }>>({});
  const editRequest = (id: string, body: unknown) => ({
    path: `/inventory-review/suggestions/${id}/draft`,
    body,
    // The answer is the suggestion as the server has it now.
    revisionOf: (answer: unknown) => (answer as ReviewSuggestion | null)?.draft_revision,
    // The list is read again, so that it has the kept edit when this review is
    // opened again. The edit on the page stays as it is.
    onSaved: () => void queryClient.invalidateQueries({ queryKey: queryKeys.reviewSuggestionsAll }),
    // Another device edited the suggestion in the meantime. The row shows what the
    // server has now, and the edit of this device waits beside it.
    onConflict: () => {
      setEditDrafts((current) => {
        const next = { ...current };
        delete next[id];
        return next;
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.reviewSuggestionsAll });
    },
  });
  const editOf = (kept: { name?: unknown; category_id?: unknown }) => ({
    ...(typeof kept.name === "string" && kept.name ? { name: kept.name } : {}),
    ...(typeof kept.category_id === "string" && kept.category_id ? { categoryId: kept.category_id } : {}),
  });
  const proposedEdit = (suggestion: ReviewSuggestion) => ({
    name: stringField(suggestion.after, "name") ?? "",
    categoryId: suggestion.category_id ?? stringField(suggestion.after, "category_id") ?? "",
  });
  const editDraftFor = (suggestion: ReviewSuggestion): { name?: string; categoryId?: string } | null => {
    if (suggestion.id in editDrafts) return editDrafts[suggestion.id] ?? null;
    const kept = (suggestion.evidence ?? {}).review_draft as
      { name?: string; category_id?: string } | undefined;
    if (!kept || typeof kept !== "object") return null;
    return {
      ...(kept.name ? { name: kept.name } : {}),
      ...(kept.category_id ? { categoryId: kept.category_id } : {}),
    };
  };
  // No draft at all sends nothing and leaves a kept edit alone. An empty draft
  // is sent as such: it tells the server to forget the edit it kept.
  const dismissBody = (draft: { name?: string; categoryId?: string } | null) =>
    draft
      ? { draft: { ...(draft.name ? { name: draft.name } : {}), ...(draft.categoryId ? { category_id: draft.categoryId } : {}) } }
      : {};

  const applyMutation = useMutation({
    mutationFn: ({
      suggestion,
      name,
      categoryId,
    }: {
      suggestion: ReviewSuggestion;
      name?: string;
      categoryId?: string;
    }) =>
      api.post<ReviewDecision>(
        `/inventory-review/suggestions/${suggestion.id}/accept`,
        {
          ...(name ? { name } : {}),
          ...(categoryId ? { category_id: categoryId } : {}),
        },
      ),
    // The decision carries the edit itself. An edit that still waits to be kept is dropped.
    onMutate: ({ suggestion }) => autosave.cancel(suggestion.id),
    onSuccess: (result, { suggestion }) => {
      invalidateInventory();
      refreshReview();
      setEditTarget(null);
      if (result.status === "applied") {
        // The edit is applied now; it is no longer a draft.
        autosave.forget(suggestion.id);
        setEditDrafts((current) => {
          const next = { ...current };
          delete next[suggestion.id];
          return next;
        });
      }
      if (result.status === "applied") toast.success(result.message);
      else toast.error(result.message);
    },
    onError: (error) => toast.error(getApiErrorMessage(error)),
  });

  const dismissMutation = useMutation({
    mutationFn: (suggestion: ReviewSuggestion) =>
      api.post<ReviewDecision>(
        `/inventory-review/suggestions/${suggestion.id}/dismiss`,
        dismissBody(editDraftFor(suggestion)),
      ),
    onMutate: (suggestion) => autosave.cancel(suggestion.id),
    onSuccess: (result, suggestion) => {
      // The skip carried the edit, so the copy on this device is not needed. The
      // server keeps the edit as it is on this page, one revision on. Restore then
      // brings back that same edit.
      autosave.forget(suggestion.id);
      autosave.trackStep(suggestion.id, result.suggestion?.draft_revision);
      refreshReview();
      // Skip is remembered. Undo here, or Restore under Skipped, brings the row back.
      toast.success(`Skipped: ${suggestion.title}`, {
        description: "Nothing was changed. It will not come back by itself.",
        action: { label: "Undo", onClick: () => undoMutation.mutate(suggestion) },
      });
      void result;
    },
    onError: (error) => toast.error(getApiErrorMessage(error)),
  });

  const undoMutation = useMutation({
    mutationFn: (suggestion: ReviewSuggestion) =>
      api.post<ReviewDecision>(
        `/inventory-review/suggestions/${suggestion.id}/undo`,
        {},
      ),
    onSuccess: (result) => {
      invalidateInventory();
      refreshReview();
      if (result.status === "applied") toast.success(result.message);
      else toast.error(result.message);
    },
    onError: (error) => toast.error(getApiErrorMessage(error)),
  });

  const bulkAcceptMutation = useMutation({
    mutationFn: (ids: string[]) => {
      // A selected suggestion that has an "Edit first" edit is applied with that edit.
      const edits = Object.fromEntries(ids.flatMap((id) => {
        const suggestion = suggestions.find((entry) => entry.id === id);
        const draft = suggestion ? editDraftFor(suggestion) : null;
        const edit = suggestion?.type === "category"
          ? (draft?.categoryId ? { category_id: draft.categoryId } : null)
          : (draft?.name ? { name: draft.name } : null);
        return edit ? [[id, edit]] : [];
      }));
      return api.post<ReviewBulkAcceptResult>(
        "/inventory-review/suggestions/bulk-accept",
        { suggestion_ids: ids, ...(Object.keys(edits).length ? { edits } : {}) },
      );
    },
    onMutate: (ids) => ids.forEach((id) => autosave.cancel(id)),
    onSuccess: (result) => {
      invalidateInventory();
      refreshReview();
      // Only what was applied leaves the selection. The rest stays selected.
      const applied = new Set(
        result.results.filter((entry) => entry.status === "applied").map((entry) => entry.suggestion_id),
      );
      setSelectedSuggestionIds((current) => new Set([...current].filter((id) => !applied.has(id))));
      for (const id of applied) autosave.forget(id);
      const summary = `${result.applied_count} applied, ${result.stale_count} stale, ${result.unsupported_count} advisory/skipped`;
      if (result.applied_count && !result.stale_count && !result.unsupported_count) {
        toast.success(`Bulk review applied: ${summary}.`);
      } else if (result.applied_count) {
        toast.warning(`Bulk review finished: ${summary}.`);
      } else {
        toast.error(`No bulk changes applied: ${summary}.`);
      }
    },
    onError: (error) => toast.error(getApiErrorMessage(error)),
  });

  const suggestions = suggestionsQuery.data?.items ?? [];
  // An edit of an earlier visit can still be on this device: its request was lost, or
  // it arrived but the page was gone before the answer. It was made on one revision
  // of the kept edit. When its suggestion is in the loaded list and the server has
  // no newer edit from another device, the row shows it again and it is sent again;
  // the server checks the revision once more. When another device edited the
  // suggestion since, the row shows what the server has, and the edit of this device
  // waits beside it for the person to choose. Nothing is applied by this.
  const recoveredEdits = autosave.recovered;
  const saveEdit = autosave.save;
  const forgetEdit = autosave.forget;
  const markConflict = autosave.markConflict;
  const trackRevision = autosave.track;
  const loadedSuggestions = suggestionsQuery.data?.items;
  React.useEffect(() => {
    if (!loadedSuggestions || recoveredEdits.size === 0) return;
    for (const [id, local] of [...recoveredEdits]) {
      const suggestion = loadedSuggestions.find((entry) => entry.id === id);
      // A suggestion that is not in this list waits until a list has it.
      if (!suggestion) continue;
      recoveredEdits.delete(id);
      const kept = (local.body as { draft?: { name?: string; category_id?: string } } | null)?.draft;
      if (suggestion.status !== "pending" || !kept || typeof kept !== "object") {
        forgetEdit(id);
        continue;
      }
      if (copyConflicts(local, { revision: suggestion.draft_revision, writer: suggestion.draft_writer })) {
        if (!local.conflict) markConflict(id);
        continue;
      }
      setEditDrafts((current) => id in current ? current : { ...current, [id]: editOf(kept) });
      trackRevision(id, suggestion.draft_revision);
      saveEdit(id, editRequest(id, local.body));
    }
    // `editRequest` reads nothing that changes between renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [forgetEdit, loadedSuggestions, markConflict, recoveredEdits, saveEdit, trackRevision]);

  // The person chose their own edit of a suggestion that another device edited. It
  // goes back into the row and is saved, on top of what the server has now. The
  // suggestion is not applied or skipped by this.
  const conflictNotice = (suggestion: ReviewSuggestion) => {
    const mine = autosave.conflicts.get(suggestion.id);
    const kept = (mine?.body as { draft?: { name?: string; category_id?: string } } | null | undefined)?.draft;
    if (!mine || suggestion.status !== "pending" || !kept || typeof kept !== "object") return null;
    const category = kept.category_id
      ? categories.find((entry) => entry.id === kept.category_id)?.name ?? "another category" : "";
    const yours = kept.name ? `«${kept.name}»` : category ? `category «${category}»` : "the proposal as it was";
    return (
      <DraftConflictNotice
        subject="suggestion"
        yours={yours}
        className="mt-2 rounded-lg border border-brass/40 bg-brass-soft/40 px-3 py-2 text-xs leading-relaxed"
        disabled={applyMutation.isPending || dismissMutation.isPending}
        onUseMine={() => {
          setEditDrafts((current) => ({ ...current, [suggestion.id]: editOf(kept) }));
          // The edit is sent on the revision of the suggestion as it is shown now.
          trackRevision(suggestion.id, suggestion.draft_revision);
          autosave.takeMine(suggestion.id);
          saveEdit(suggestion.id, editRequest(suggestion.id, mine.body));
        }}
        onKeepOther={() => forgetEdit(suggestion.id)}
      />
    );
  };
  // Remembered across loading states so paging or rescoping does not collapse the filters.
  const [hadSuggestions, setHadSuggestions] = React.useState(false);
  if (!suggestionsQuery.isPending && hadSuggestions !== suggestions.length > 0) {
    setHadSuggestions(suggestions.length > 0);
  }
  const filterToggleShown = !hadSuggestions && !filtersActive;
  useRestoreListScroll(suggestions.length > 0, origin);
  const actionableIds = new Set(
    suggestions
      .filter(
        (suggestion) =>
          suggestion.status === "pending" &&
          suggestion.action_kind !== "advisory",
      )
      .map((suggestion) => suggestion.id),
  );
  const actionableIdsKey = [...actionableIds].sort().join("|");
  React.useEffect(() => {
    setSelectedSuggestionIds((current) => {
      const next = new Set([...current].filter((id) => actionableIds.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [actionableIdsKey]);
  const actionableSuggestions = suggestions.filter(
    (suggestion) =>
      suggestion.status === "pending" && suggestion.action_kind !== "advisory",
  );
  const selectedActionable = actionableSuggestions.filter((suggestion) =>
    selectedSuggestionIds.has(suggestion.id),
  );
  const allActionableSelected =
    actionableSuggestions.length > 0 &&
    actionableSuggestions.every((suggestion) =>
      selectedSuggestionIds.has(suggestion.id),
    );
  // The page runs a review batch by batch and keeps the newest state in lastRun. The
  // loaded copy of the same run can be older, so the newer of the two is shown.
  const loadedRun = runQuery.data;
  const currentRun = loadedRun && lastRun && loadedRun.id === lastRun.id &&
    (lastRun.batch_version ?? 0) > (loadedRun.batch_version ?? 0) ? lastRun : loadedRun ?? lastRun;
  const displayedRun = currentRun ?? (embedded ? null : summaryQuery.data?.last_run) ?? null;
  const cancelBackground = async () => {
    if (!displayedRun) return;
    setCancelRequested(true);
    try {
      const result = await api.post<ReviewRun>(`/inventory-review/runs/${displayedRun.id}/cancel`, {
        version: displayedRun.batch_version,
      });
      setLastRun(result);
      queryClient.setQueryData(queryKeys.reviewRun(result.id), result);
      refreshReview();
    } catch (error) {
      setRunError(getApiErrorMessage(error));
    } finally {
      setCancelRequested(false);
    }
  };
  const scopeMissing =
    scopeType !== "household" &&
    scopeType !== "items" &&
    !scopeId;
  const itemsScopeMissing = scopeType === "items" && selectedItemIds.length === 0;
  const canRun = canWrite && !scopeMissing && !itemsScopeMissing;

  const toggleSuggestion = (id: string) => {
    setSelectedSuggestionIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const startRun = (again = false) => {
    setRunError(null);
    setReviewAgain(again);
    if (includeAi) {
      setAiConfirmOpen(true);
      return;
    }
    runReview.mutate({ reviewAgain: again });
  };

  const openEdit = (suggestion: ReviewSuggestion) => {
    // The edit starts from the suggestion as it is shown. Without an edit of this
    // visit that is what the server has now, with its revision.
    trackRevision(suggestion.id, suggestion.draft_revision, !(suggestion.id in editDrafts));
    const draft = editDraftFor(suggestion);
    const proposed = proposedEdit(suggestion);
    setEditTarget(suggestion);
    setEditName(draft?.name ?? proposed.name);
    setEditCategoryId(draft?.categoryId ?? proposed.categoryId);
  };
  const closeEdit = () => {
    if (editTarget) {
      const proposed = proposedEdit(editTarget);
      const name = editName.trim();
      const changed = editTarget.type === "category"
        ? (editCategoryId && editCategoryId !== proposed.categoryId ? { categoryId: editCategoryId } : null)
        : (name && name !== proposed.name ? { name } : null);
      setEditDrafts((current) => {
        const next = { ...current };
        // An empty entry says "no edit". Without it, an edit kept by the server
        // from an earlier Skip would come back.
        next[editTarget.id] = changed ?? {};
        return next;
      });
      // Kept on the server too, so that a reload shows it. An empty draft tells the
      // server to forget an edit it kept. Nothing is sent when nothing changed.
      const before = editDraftFor(editTarget) ?? {};
      const after = changed ?? {};
      if (canWrite && editTarget.status === "pending" && JSON.stringify(before) !== JSON.stringify(after)) {
        const id = editTarget.id;
        autosave.save(id, editRequest(id, dismissBody(after)));
      }
    }
    setEditTarget(null);
  };

  const scopeOptions = () => {
    if (scopeType === "property") {
      return (
        <Select
          aria-label="Property scope"
          value={scopeId}
          onChange={(event) => updateUrlScope("property", event.target.value)}
        >
          <option value="">Choose a property</option>
          {properties.map((property) => (
            <option key={property.id} value={property.id}>
              {property.name}
            </option>
          ))}
        </Select>
      );
    }
    if (scopeType === "room") {
      return (
        <Select
          aria-label="Room scope"
          value={scopeId}
          onChange={(event) => updateUrlScope("room", event.target.value)}
        >
          <option value="">Choose a room</option>
          {rooms.map((room) => (
            <option key={room.id} value={room.id}>
              {[room.property?.name, ...roomPath(rooms, room.id).map((entry) => entry.name)]
                .filter(Boolean)
                .join(" / ")}
            </option>
          ))}
        </Select>
      );
    }
    if (scopeType === "container") {
      return (
        <Select
          aria-label="Container or place scope"
          value={scopeId}
          onChange={(event) => updateUrlScope("container", event.target.value)}
        >
          <option value="">Choose a container or place</option>
          {flatLocations.map(({ location }) => (
            <option key={location.id} value={location.id}>
              {[
                location.identifier ? `${location.identifier} · ${location.name}` : location.name,
                ...locationPath(locations, location.id)
                  .slice(0, -1)
                  .map((entry) => locationLabel(entry)),
              ]
                .filter(Boolean)
                .join(" / ")}
            </option>
          ))}
        </Select>
      );
    }
    if (scopeType === "items") {
      return (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" onClick={() => setPickerOpen(true)}>
            Choose items
          </Button>
          <span className="text-2xs text-muted-foreground">
            {selectedItemIds.length
              ? pluralize(selectedItemIds.length, "selected item")
              : "No items selected"}
          </span>
        </div>
      );
    }
    return null;
  };
  const consent = <ReviewAiConsent checked={includeAi}
    disabled={runReview.isPending || Boolean(displayedRun?.background_active)}
    isOwner={isOwner} aiReady={aiReady} provider={aiProvider}
    onChange={setIncludeAi} background={embedded} detailsOnly={embedded} />;
  const waitingCount = suggestionsQuery.data?.total ?? 0;
  // In a conversation the suggestions stay behind one quiet line until they are asked for.
  const [embeddedOpen, setEmbeddedOpen] = React.useState(false);
  const suggestionsId = React.useId();
  const analysisDone = Boolean(displayedRun && !displayedRun.background_active
    && !displayedRun.remaining_item_count && displayedRun.status === "completed");
  const workspaceParams = new URLSearchParams(localParams);
  if (selectedRunId) workspaceParams.set("run_id", selectedRunId);

  const renderSuggestion = (suggestion: ReviewSuggestion) => {
    const actionable =
      suggestion.status === "pending" &&
      suggestion.action_kind !== "advisory";
    const categoryName =
      stringField(suggestion.after, "category_name") ??
      stringField(suggestion.after, "name");
    const beforeName = stringField(suggestion.before, "name");
    const proposedTags =
      suggestion.type === "organisation"
        ? organisationTagNames(suggestion.after)
        : [];
    const evidence = suggestion.evidence ?? {};
    const missingFields = stringList(evidence.missing_fields);
    const mentionedRoom = stringField(evidence, "mentioned_room");
    const assignedRoom = stringField(evidence, "assigned_room");
    const beforeCategory = stringField(suggestion.before, "category_name");
    // An existing record shows what it has now and what it would get.
    const editable = suggestion.status === "pending" && (
      suggestion.action_kind === "apply_category" || suggestion.action_kind === "apply_name"
    );
    const editDraft = editable || suggestion.status === "dismissed"
      ? editDraftFor(suggestion) : null;
    const editedValue = editDraft?.name
      ?? categories.find((category) => category.id === editDraft?.categoryId)?.name;
    const values: ReviewValue[] = [
      ...(suggestion.type === "name" && categoryName
        ? [{ label: "Name", before: beforeName ?? undefined, value: categoryName }]
        : []),
      ...(suggestion.type !== "name" && categoryName
        ? [{
            label: "Category",
            before: suggestion.action_kind === "advisory" ? undefined : beforeCategory ?? "none",
            // A category that was created since the proposal is not new any more.
            value: `${categoryName}${suggestion.after.category_is_new === true
              && !suggestion.resolved_category_id ? " (new)" : ""}`,
          }]
        : []),
      // What the person entered instead of the proposal. The row applies this.
      ...(editedValue ? [{ label: "Your edit", value: editedValue }] : []),
      ...(proposedTags.length > 0 ? [{ label: "Tags", value: proposedTags.join(", ") }] : []),
      ...(missingFields.length > 0
        ? [{ label: "Missing", value: missingFields.join(", ") }]
        : []),
      ...(mentionedRoom && assignedRoom
        ? [{ label: "Room", before: assignedRoom, value: `${mentionedRoom} is mentioned`, uncertain: true }]
        : []),
      ...(suggestion.type === "possible_duplicate"
        ? [{
            label: "Match",
            value: evidence.serial_match === true ? "Matching serial" : "Same name/brand/model",
            uncertain: evidence.serial_match !== true,
          }]
        : []),
    ];
    const applies = suggestion.status === "pending" && (
      suggestion.action_kind === "apply_category" ||
      suggestion.action_kind === "apply_name" ||
      suggestion.action_kind === "apply_organisation"
    );
    return (
      <li key={suggestion.id}>
        <ReviewRow
          title={suggestion.title}
          className={suggestion.status === "stale" ? "border-destructive/25" : undefined}
          values={values}
          selection={!embedded && actionable && canWrite
            ? {
                checked: selectedSuggestionIds.has(suggestion.id),
                onChange: () => toggleSuggestion(suggestion.id),
                label: `Select ${suggestion.title}`,
              }
            : undefined}
          badges={embedded ? (
            <span className="text-2xs text-muted-foreground">
              {suggestion.run_id === displayedRun?.id ? "New this review" : "Already pending"}
            </span>
          ) : <SuggestionStatusBadge suggestion={suggestion} />}
          extra={
            <>
              <p className="max-w-3xl text-xs leading-relaxed text-muted-foreground">
                {suggestion.explanation}
              </p>
              {(suggestion.item || suggestion.secondary_item) && (
                <p className="flex flex-wrap items-center gap-2 text-xs">
                  {suggestion.item && (
                    <span className="rounded-lg border border-border/60 bg-card/45 px-2.5 py-1.5">
                      <ItemReference item={suggestion.item} origin={origin} />
                    </span>
                  )}
                  {suggestion.secondary_item && (
                    <span className="rounded-lg border border-border/60 bg-card/45 px-2.5 py-1.5">
                      Compare with{" "}
                      <ItemReference item={suggestion.secondary_item} origin={origin} />
                    </span>
                  )}
                </p>
              )}
              {suggestion.status === "accepted" &&
                !suggestion.can_undo &&
                suggestion.undo_blocked_reason && (
                  <p className="text-xs text-muted-foreground">
                    {suggestion.undo_blocked_reason}
                  </p>
                )}
            </>
          }
          primary={applies ? {
            label: suggestion.action_kind === "apply_organisation" ? "Apply changes" : "Apply change",
            // With an edit of your own, the row applies that edit.
            onClick: () => applyMutation.mutate({ suggestion, ...(editable ? editDraft ?? {} : {}) }),
            disabled: !canWrite || applyMutation.isPending,
          } : undefined}
          onSkip={canWrite && (suggestion.status === "pending" || suggestion.status === "stale")
            ? () => dismissMutation.mutate(suggestion)
            : undefined}
          skipLabel={suggestion.status === "stale" ? "Skip stale" : "Skip"}
          actions={
            <>
              {editable && (
                <Button size="sm" variant="outline" className="min-h-11 lg:min-h-9"
                  disabled={!canWrite} onClick={() => openEdit(suggestion)}>
                  Edit first
                </Button>
              )}
              {suggestion.status === "pending" &&
                suggestion.action_kind === "advisory" &&
                suggestion.type === "possible_duplicate" && (
                  <Button size="sm" variant="outline" className="min-h-11 lg:min-h-9"
                    onClick={() => setCompareTarget(suggestion)}>
                    <Eye />
                    Compare
                  </Button>
                )}
              {suggestion.item && (
                <Button size="sm" variant="ghost" className="min-h-11 lg:min-h-9" asChild>
                  <Link
                    to={appendOrigin(`/items/${suggestion.item.id}`, origin)}
                    onClick={() => rememberListScroll(origin ?? null)}
                  >
                    Open item
                    <ArrowRight />
                  </Link>
                </Button>
              )}
              {suggestion.status === "accepted" && suggestion.can_undo && (
                <Button size="sm" variant="outline" className="min-h-11 lg:min-h-9"
                  disabled={!canWrite || undoMutation.isPending}
                  onClick={() => undoMutation.mutate(suggestion)}>
                  <Undo2 />
                  Undo
                </Button>
              )}
              {suggestion.status === "dismissed" && canWrite && (
                <Button size="sm" variant="outline" className="min-h-11 lg:min-h-9"
                  aria-label={`Restore ${suggestion.title}`}
                  disabled={undoMutation.isPending}
                  onClick={() => undoMutation.mutate(suggestion)}>
                  <Undo2 />
                  Restore
                </Button>
              )}
              {!embedded && (
                <span className="ml-auto text-2xs text-muted-foreground">
                  {timestamp(suggestion.created_at)}
                </span>
              )}
            </>
          }
        />
        {conflictNotice(suggestion)}
      </li>
    );
  };

  // A category under another one is named with its parents, so that two categories
  // with the same name can be told apart.
  const categoryPathLabel = (id: string) => {
    const names: string[] = [];
    let entry = categories.find((category) => category.id === id);
    while (entry && names.length < 8) {
      names.unshift(entry.name);
      const parentId = entry.parent_id;
      entry = parentId ? categories.find((category) => category.id === parentId) : undefined;
    }
    return names.length ? names.join(" / ") : null;
  };
  // Waiting proposals that lead to the same category are shown together. An existing
  // category is known by its id, a category that does not exist yet by its name. A
  // proposal made by name belongs to the category it would get on apply, which the
  // server names once that category exists. A row with an edit of your own goes with
  // the category it would really get.
  const suggestionEntries = groupBySharedCategory(suggestions, (suggestion) => {
    if (suggestion.status !== "pending") return null;
    const proposedName = stringField(suggestion.after, "category_name");
    const proposedId = suggestion.resolved_category_id
      ?? suggestion.category_id ?? stringField(suggestion.after, "category_id");
    if (suggestion.action_kind === "apply_category") {
      const edited = editDraftFor(suggestion)?.categoryId;
      const id = edited ?? proposedId;
      const label = id ? categoryPathLabel(id) ?? (edited ? null : proposedName) : null;
      return id && label ? { key: existingCategoryKey(id), label } : null;
    }
    if (suggestion.action_kind !== "apply_organisation" || !proposedName) return null;
    return proposedId
      ? { key: existingCategoryKey(proposedId), label: categoryPathLabel(proposedId) ?? proposedName }
      : { key: newCategoryKey(proposedName), label: proposedName };
  });

  return (
    <div className={embedded ? "min-w-0 space-y-3 [&_button]:min-h-11" : "animate-fade-up"}>
      {embedded && <section aria-label="Inventory review" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-medium">Review · {initialRun?.scope_label}</h3>
          <Link className="inline-flex min-h-11 items-center text-xs underline"
            to={`/review?${workspaceParams}`}>Full Review workspace</Link>
        </div>
        {runQuery.isError ? <div role="alert" className="space-y-2 text-sm">
          <p>Could not load live review progress. Your completed work is retained.</p>
          <Button variant="outline" className="min-h-11"
            onClick={() => void runQuery.refetch()}>Retry loading review</Button>
        </div> : !displayedRun ? <p role="status" className="text-sm">Loading live review…</p> : <>
          <div role="status" className="space-y-1">
            <p className="text-sm font-medium">{displayedRun.background_active
              ? displayedRun.include_ai ? "Analysing with AI…" : "Checking items…"
              : displayedRun.batch_state === "cancelled" ? "Analysis stopped"
              : analysisDone ? displayedRun.include_ai ? "Analysis finished" : "Local checks finished"
              : "Analysis needs attention"}</p>
            <p className="text-xs">Checked {displayedRun.item_count_scanned}
              {` of ${displayedRun.total_item_count}`} items.</p>
            {analysisDone && suggestionsQuery.data && <p className="text-xs">
              {waitingCount
                ? "Nothing has been changed yet."
                : "No suggestions. Nothing has been changed."}
            </p>}
            <p className="text-xs text-muted-foreground">
              This run: {pluralize(displayedRun.created_suggestion_count, "new suggestion")} ·{" "}
              {displayedRun.existing_suggestion_count} already pending.
            </p>
            {displayedRun.include_ai && <p className="text-xs text-muted-foreground">
              AI reviewed {pluralize(displayedRun.ai_reviewed_count ?? 0, "item")} this run
              {displayedRun.ai_coverage_recorded
                ? ` of ${displayedRun.ai_eligible_count ?? 0} eligible` : ""}.
              {Boolean(displayedRun.ai_reused_count) &&
                ` Earlier AI coverage reused for ${pluralize(displayedRun.ai_reused_count ?? 0, "unchanged item")}.`}
              {analysisDone && !displayedRun.ai_error && displayedRun.ai_coverage_recorded
                && !displayedRun.ai_eligible_count && !displayedRun.ai_reused_count &&
                " Every item here already has a category and tags, so there was nothing for AI to suggest. Ask me to review them again to reassess."}
            </p>}
          </div>
          {displayedRun.background_active && <>
            <progress className="h-2 w-full" aria-label="Review coverage"
              max={Math.max(1, displayedRun.total_item_count)} value={displayedRun.item_count_scanned} />
            <Button className="min-h-11" variant="outline" disabled={!canWrite || cancelRequested}
              onClick={() => void cancelBackground()}>
              {cancelRequested ? "Cancelling review…" : "Cancel review"}
            </Button>
          </>}
          {!displayedRun.background_active && Boolean(displayedRun.remaining_item_count) &&
            <Button className="min-h-11" variant="outline"
              disabled={!canWrite || runReview.isPending || (displayedRun.include_ai && !isOwner)}
              onClick={() => runReview.mutate({ resume: displayedRun })}>Resume review</Button>}
          {displayedRun.ai_error && <p role="alert" className="text-xs text-destructive">
            AI analysis did not finish. Completed work is saved; resume or retry below.
          </p>}
          {(!displayedRun.include_ai || displayedRun.ai_error) && !displayedRun.background_active
            && <div className="space-y-2 border-t pt-3 text-xs" aria-label="AI analysis">
            {isOwner && aiReady ? <>
              <p>AI can {displayedRun.review_again ? "reassess and suggest" : "suggest"} categories and tags for {pluralize(displayedRun.total_item_count, "item")}:
                about {pluralize(Math.max(1, Math.ceil(displayedRun.total_item_count / 40)), "request")} to {aiProvider}.
                Usage charges may apply.</p>
              <Button className="min-h-11" disabled={!canRun || runReview.isPending}
                onClick={() => { setRunError(null); runReview.mutate({ includeAi: true }); }}>
                {displayedRun.ai_error ? "Retry AI analysis" : "Run AI analysis"}</Button>
              {consent}
            </> : <p className="text-muted-foreground">
              {isOwner
                ? <>AI analysis isn’t set up, so only local checks ran. They find naming, duplicate and
                  missing-detail issues but can’t suggest categories from meaning.{" "}
                  <Link to="/settings/ai" className="underline">Set up AI</Link></>
                : "Only the household owner can run AI analysis. Local checks ran instead."}
            </p>}
          </div>}
        </>}
        {waitingCount > 0 && (
          <button type="button" aria-expanded={embeddedOpen} aria-controls={suggestionsId}
            onClick={() => setEmbeddedOpen((open) => !open)}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-md text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40">
            <span>{pluralize(waitingCount, "possible correction")}</span>
            <span aria-hidden="true">·</span>
            <span className="font-medium underline underline-offset-4">
              {embeddedOpen ? "Hide suggestions" : "View suggestions"}
            </span>
          </button>
        )}
        {runError && <p role="alert" className="text-xs text-destructive">{runError}</p>}
        {!canWrite && <p className="text-xs text-muted-foreground">Read-only. Changes require member access.</p>}
      </section>}
      {!embedded && <>
      <PageHeader
        eyebrow="Inventory care"
        title="Review"
        backTo={returnOrigin?.path}
        backLabel={returnOrigin ? `Back to ${returnOrigin.label}` : undefined}
        description="On-demand inventory suggestions. Rule-based checks work offline; AI review is optional and bounded."
        actions={
          <Badge variant="outline">
            <ClipboardCheck className="size-3" />
            {summaryQuery.data?.pending_count ?? 0} pending
          </Badge>
        }
      />

      <CaptureReviewQueue />

      <SectionNav
        sections={[
          { id: "review-scope", label: "Run a review" },
          ...(displayedRun ? [{ id: "latest-review", label: "Latest review" }] : []),
          { id: "review-schedule", label: "Schedule" },
          { id: "review-suggestions", label: "Suggestions" },
        ]}
      />

      <section id={embedded ? undefined : "review-scope"} className="surface mb-5 scroll-mt-32 p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-[1.35rem] tracking-[-0.02em]">
              Review scope
            </h2>
            <p className="mt-1 text-2xs leading-relaxed text-muted-foreground">
              Nothing changes until you accept a suggestion, and past decisions stay in history.
            </p>
          </div>
          <Badge variant={canWrite ? "sage" : "outline"}>
            {canWrite ? "Can review and apply" : "Read-only"}
          </Badge>
        </div>
        <div className="mt-4 grid gap-3 lg:grid-cols-[220px_minmax(0,1fr)_auto] lg:items-end">
          <label className="space-y-1.5 text-2xs">
            <span className="field-label">Scope</span>
            <Select
              aria-label="Review scope type"
              value={scopeType}
              disabled={!canWrite || runReview.isPending}
              onChange={(event) =>
                updateUrlScope(event.target.value as ReviewScopeType, "")
              }
            >
              {SCOPES.map((scope) => (
                <option key={scope.value} value={scope.value}>
                  {scope.label}
                </option>
              ))}
            </Select>
          </label>
          <div className="space-y-1.5 text-2xs">
            <span className="field-label">Scope detail</span>
            {scopeOptions()}
          </div>
          <Button
            type="button"
            disabled={!canRun || runReview.isPending || displayedRun?.background_active}
            onClick={() => startRun()}
          >
            {runReview.isPending ? <Spinner /> : <ClipboardCheck />}
            {runReview.isPending
              ? "Reviewing…"
              : includeAi
                ? "Review with AI"
                : "Find suggestions"}
          </Button>
        </div>
        <details className="mt-3 text-xs">
        <summary className="min-h-11 cursor-pointer py-3 text-muted-foreground">Review again options</summary>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="outline" className="min-h-11"
            disabled={!canRun || runReview.isPending || displayedRun?.background_active} onClick={() => startRun(true)}>
            Review again
          </Button>
          <p className="text-2xs text-muted-foreground">
            Normal reviews reuse successful AI coverage for unchanged information.
            Review again reassesses this scope.
          </p>
        </div>
        <label className="mt-3 flex items-start gap-2.5 text-xs">
          <input type="checkbox" className="mt-0.5 size-4 accent-primary"
            checked={reconsiderDismissed} disabled={!canWrite || runReview.isPending}
            onChange={(event) => setReconsiderDismissed(event.target.checked)} />
          <span>Reconsider dismissed suggestions
            <span className="mt-0.5 block text-2xs text-muted-foreground">
              Only with Review again. May create new proposals for dismissed findings.
              Accepted changes are not reopened.
            </span>
          </span>
        </label>
        </details>
        {(runReview.isPending || displayedRun?.background_active) && (
          <div className="mt-3">
          <p className="text-2xs text-muted-foreground" aria-live="polite">
            {displayedRun?.background_active ? "Review queued or processing in the background. Completed work is saved." : "Reviewing a bounded batch. Completed work is saved."}
          </p>
          <Button variant="outline" className="mt-2 min-h-11" disabled={cancelRequested}
            onClick={() => {
              if (displayedRun?.background_active) void cancelBackground();
              else { stopReview.current = true; setCancelRequested(true); }
            }}>
            {displayedRun?.background_active
              ? cancelRequested ? "Cancelling review…" : "Cancel review"
              : cancelRequested ? "Cancelling after current batch…" : "Cancel after current batch"}
          </Button>
          </div>
        )}

        {scopeType === "items" && scopeItems.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {scopeItems.slice(0, 8).map((item) => (
              <Badge key={item.id} variant="secondary">
                {item.name}
              </Badge>
            ))}
            {scopeItems.length > 8 && (
              <Badge variant="outline">+{scopeItems.length - 8} more</Badge>
            )}
          </div>
        )}

        <div className="mt-4 rounded-xl border border-border/60 bg-background/35 p-3.5">{consent}</div>
        {!canWrite && (
          <p className="mt-3 rounded-xl border border-brass/25 bg-brass-soft/35 px-3.5 py-2.5 text-2xs leading-relaxed text-muted-foreground">
            Viewers can read suggestions but cannot run reviews, apply, dismiss or undo.
          </p>
        )}
        {runError && <div className="mt-3"><FormError message={runError} /></div>}
      </section>

      {displayedRun && (
        <section id="latest-review" className="surface mb-5 scroll-mt-32 p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="text-2xs font-semibold uppercase tracking-[0.1em] text-muted-foreground">
                Latest review
              </p>
              <p className="mt-1 text-xs font-medium">
                {displayedRun.scope_label} · {timestamp(displayedRun.completed_at ?? displayedRun.created_at)}
              </p>
            </div>
            <Badge
              variant={
                displayedRun.status === "completed"
                  ? "sage"
                  : displayedRun.status === "partial"
                    ? "brass"
                    : "destructive"
              }
            >
              {displayedRun.status}
            </Badge>
          </div>
          <p className="mt-3 text-sm font-medium" role="status">
            Reviewed {displayedRun.item_count_scanned}
            {displayedRun.item_count_scanned < displayedRun.total_item_count
              ? ` of ${displayedRun.total_item_count}` : ""} items locally ·{" "}
            {displayedRun.created_suggestion_count + displayedRun.existing_suggestion_count} suggestions
          </p>
          <p className="mt-1 text-2xs text-muted-foreground">
            {displayedRun.include_ai
              ? displayedRun.ai_coverage_recorded
                ? displayedRun.ai_reused_count
                  ? `AI coverage: ${(displayedRun.ai_reviewed_count ?? 0) + displayedRun.ai_reused_count} of ${displayedRun.ai_eligible_count} eligible items scanned so far; ${displayedRun.ai_reused_count} unchanged, previously reviewed; ${displayedRun.ai_reviewed_count} reviewed now.`
                  : `AI reviewed ${displayedRun.ai_reviewed_count} of ${displayedRun.ai_eligible_count} eligible items scanned so far.`
                : `AI reviewed ${displayedRun.ai_reviewed_count ?? (displayedRun.ai_error ? 0 : displayedRun.ai_item_count)} items. Full AI eligibility was not recorded for this older run.`
              : "AI not included. Local checks only."}
          </p>
          {displayedRun.resumable && (
            <div className="mt-3 space-y-2">
              <progress className="h-2 w-full" aria-label="Local review coverage"
                max={Math.max(1, displayedRun.total_item_count)}
                value={displayedRun.item_count_scanned} />
              <p className="text-2xs text-muted-foreground">
                {displayedRun.completed_batch_count ?? 0} batches completed ·{" "}
                {displayedRun.remaining_item_count ?? 0} items unfinished.
                {" "}Progress is saved. {embedded
                  ? "Background review continues when you leave."
                  : "Leaving this page pauses after the current batch."}
              </p>
              {!runReview.isPending && !displayedRun.background_active && Boolean(displayedRun.remaining_item_count) && (
                <Button variant="outline" className="min-h-11"
                  disabled={!canWrite || (displayedRun.include_ai && !isOwner)}
                  onClick={() => runReview.mutate({ resume: displayedRun })}>Resume review</Button>
              )}
            </div>
          )}
          <details className="mt-2 text-2xs text-muted-foreground">
            <summary className="min-h-11 cursor-pointer py-3">Review details</summary>
            <p>{aiRunSummary(displayedRun)}.</p>
            <p>
            Suggestions: {displayedRun.created_suggestion_count} new ·{" "}
            {displayedRun.existing_suggestion_count} already queued ·{" "}
            {displayedRun.suppressed_suggestion_count} previously resolved ·{" "}
            {displayedRun.stale_suggestion_count} marked stale.
            </p>
            <p>{displayedRun.ai_item_count} input records selected across AI batch attempts,
              including failed or retried batches.
              {" "}{displayedRun.unavailable_item_count ?? 0} items became unavailable.</p>
          </details>
          {displayedRun.partial_reason && (
            <p className="mt-2 rounded-lg border border-brass/25 bg-brass-soft/35 px-3 py-2 text-2xs leading-relaxed text-muted-foreground">
              Partial scan: {displayedRun.partial_reason}
            </p>
          )}
          {displayedRun.ai_error && (
            <p className="mt-2 rounded-lg border border-destructive/20 bg-destructive/[0.05] px-3 py-2 text-2xs leading-relaxed text-destructive">
              AI review: {displayedRun.ai_error}
            </p>
          )}
        </section>
      )}

      {!embedded && summaryQuery.data?.unfinished_runs?.some((run) => run.id !== displayedRun?.id) && (
        <section className="surface mb-5 space-y-3 p-4 sm:p-5" aria-label="Unfinished reviews">
          <h2 className="text-sm font-medium">Unfinished reviews</h2>
          {summaryQuery.data.unfinished_runs.filter((run) => run.id !== displayedRun?.id).map((run) => (
            <div key={run.id} className="flex flex-wrap items-center justify-between gap-2 text-2xs">
              <span>{run.scope_label} · {run.item_count_scanned} of {run.total_item_count} scanned locally</span>
              <Button variant="outline" className="min-h-11" disabled={runReview.isPending || !canWrite || (run.include_ai && !isOwner)}
                onClick={() => runReview.mutate({ resume: run })}>Resume review</Button>
            </div>
          ))}
        </section>
      )}

      {!embedded && <div id="review-schedule" className="scroll-mt-32">
      {summaryQuery.isPending || summaryQuery.data?.schedule?.configured ? (
        <ReviewSchedulePanel
          isOwner={isOwner}
          schedule={summaryQuery.data?.schedule}
          onChanged={refreshReview}
        />
      ) : (
        <details
          className="group surface mb-5 p-4 sm:p-5"
          data-testid="review-schedule-advanced"
        >
          <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 text-2xs font-semibold uppercase tracking-[0.12em] text-muted-foreground transition-colors hover:text-foreground coarse:min-h-11">
            <span className="flex items-center gap-2">
              Advanced · Scheduled review
              <Badge variant="outline">Off by default</Badge>
            </span>
            <ChevronDown className="size-3.5 transition-transform group-open:rotate-180" />
          </summary>
          <div className="mt-3">
            <ReviewSchedulePanel
              isOwner={isOwner}
              schedule={summaryQuery.data?.schedule}
              onChanged={refreshReview}
              embedded
            />
          </div>
        </details>
      )}
      </div>}
      </>}
      <section id={embedded ? suggestionsId : "review-suggestions"}
        hidden={embedded && !embeddedOpen}
        className={embedded ? "min-w-0 space-y-3" : "surface scroll-mt-32 p-4 sm:p-5"}>
        {!embedded && scopeType === "items" && selectedItemIds.length > 0 && (
          <p className="mb-3 text-2xs text-muted-foreground">
            Showing suggestions only for the selected {pluralize(selectedItemIds.length, "item")}.
          </p>
        )}
        {!embedded && filterToggleShown && (
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            aria-expanded={filtersOpen}
            aria-controls="review-filters"
            onClick={() => setFiltersOpen((open) => !open)}
          >
            <Filter />
            Filter
          </Button>
        )}
        {!embedded && (filtersOpen || hadSuggestions) && <div id="review-filters"
          className={cn("flex flex-wrap items-end gap-3", filterToggleShown && "mt-3")}>
          <label className="space-y-1.5 text-2xs">
            <span className="field-label">Status</span>
            <Select
              aria-label="Filter suggestions by status"
              value={statusFilter}
              onChange={(event) =>
                updateQueueFilter("status", event.target.value)
              }
            >
              <option value="pending">Pending</option>
              <option value="accepted">Accepted</option>
              <option value="dismissed">Dismissed</option>
              <option value="stale">Stale</option>
              <option value="reverted">Undone</option>
            </Select>
          </label>
          <label className="space-y-1.5 text-2xs">
            <span className="field-label">Type</span>
            <Select
              aria-label="Filter suggestions by type"
              value={typeFilter}
              onChange={(event) =>
                updateQueueFilter("suggestion_type", event.target.value)
              }
            >
              <option value="">All types</option>
              {Object.entries(TYPE_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          </label>
          <div className="relative min-w-[180px] flex-1">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={suggestionSearch}
              maxLength={160}
              onChange={(event) => {
                const value = event.target.value.slice(0, 160);
                setSuggestionSearch(value);
                setSelectedSuggestionIds(new Set());
                setSearchParams(
                  (previous) => {
                    const next = new URLSearchParams(previous);
                    if (value) next.set("q", value);
                    else next.delete("q");
                    return next;
                  },
                  { replace: true },
                );
              }}
              placeholder="Search suggestions"
              aria-label="Search suggestions"
              className="pl-10"
            />
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setSelectedSuggestionIds(new Set());
              setSuggestionSearch("");
              setSearchParams((previous) => {
                const next = new URLSearchParams(previous);
                next.delete("status");
                next.delete("suggestion_type");
                next.delete("q");
                return next;
              });
            }}
          >
            <Filter />
            Reset filters
          </Button>
        </div>}

        {suggestionsQuery.isPending ? (
          <div className="mt-4 space-y-2">
            <Skeleton className="h-24 rounded-xl" />
            <Skeleton className="h-24 rounded-xl" />
          </div>
        ) : suggestionsQuery.isError ? (
          <div className="mt-4">
            <FormError message={getApiErrorMessage(suggestionsQuery.error)} />
          </div>
        ) : suggestions.length === 0 ? (
          embedded ? <p className="py-2 text-xs text-muted-foreground">
            {displayedRun?.background_active ? "Suggestions will appear here as batches finish."
              : "No pending suggestions in this scope."}
          </p> : <EmptyState
            title={filtersActive ? "No suggestions match." : "Nothing waiting for review."}
            description={
              filtersActive
                ? "Try another status, type or search, or reset the filters."
                : "Run an on-demand review after inventory changes. Repeating an unchanged review will not flood the queue."
            }
            className="py-12"
          />
        ) : (
          <>
            <DraftSaveNotice show={autosave.unsaved} className="mt-3 px-1 text-xs text-muted-foreground" />
            {!embedded && actionableSuggestions.length > 0 && canWrite && (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-brass/25 bg-brass-soft/25 px-3.5 py-3 text-2xs">
                <label className="flex min-h-11 items-center gap-2">
                  <input
                    type="checkbox"
                    className="size-5 rounded-none accent-primary"
                    checked={allActionableSelected}
                    onChange={() =>
                      setSelectedSuggestionIds(
                        allActionableSelected
                          ? new Set()
                          : new Set(actionableSuggestions.map((entry) => entry.id)),
                      )
                    }
                  />
                  <span>
                    Select all ({actionableSuggestions.length})
                  </span>
                </label>
                <Button
                  type="button"
                  size="sm"
                  disabled={
                    selectedActionable.length === 0 || bulkAcceptMutation.isPending
                  }
                  onClick={() =>
                    bulkAcceptMutation.mutate(
                      selectedActionable.map((entry) => entry.id),
                    )
                  }
                >
                  {bulkAcceptMutation.isPending ? <Spinner /> : <Check />}
                  {selectedActionable.length === 0
                    ? "Apply selected changes"
                    : `Apply ${selectedActionable.length} selected ${selectedActionable.length === 1 ? "change" : "changes"}`}
                </Button>
              </div>
            )}

            <ul className="mt-4 space-y-3">
              {suggestionEntries.map((entry) => entry.kind === "single"
                ? renderSuggestion(entry.suggestion)
                : (
                  <li key={`group-${entry.key}`}>
                    <section aria-label={`${entry.category} group`}
                      className="rounded-2xl border border-border/60 bg-background/35 p-2.5 sm:p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 px-1 pb-2.5">
                        <div className="min-w-0">
                          <h3 className="break-words text-sm font-medium">
                            {entry.category}
                            {entry.key === newCategoryKey(entry.category) ? " (new)" : ""}
                          </h3>
                          <p className="text-2xs text-muted-foreground">
                            {entry.suggestions.length} related items would share this category.
                            Review each one, or apply the group. Nothing changes until you apply.
                          </p>
                        </div>
                        {canWrite && (
                          <Button type="button" size="sm" className="min-h-11 lg:min-h-9"
                            disabled={bulkAcceptMutation.isPending}
                            onClick={() => bulkAcceptMutation.mutate(entry.suggestions.map((suggestion) => suggestion.id))}>
                            {bulkAcceptMutation.isPending ? <Spinner /> : <Check />}
                            Apply group ({entry.suggestions.length})
                          </Button>
                        )}
                      </div>
                      <ul className="space-y-2">{entry.suggestions.map(renderSuggestion)}</ul>
                    </section>
                  </li>
                ))}
            </ul>
            {!embedded && statusFilter === "pending" && (summaryQuery.data?.status_counts.dismissed ?? 0) > 0 && (
              // Skipped suggestions wait here after the Undo message is gone.
              <div className="mt-3 flex min-h-11 flex-wrap items-center justify-between gap-2 rounded-xl border border-border/60 px-3.5 py-1.5 text-xs">
                <span>Skipped ({summaryQuery.data?.status_counts.dismissed})</span>
                <Button size="sm" variant="ghost" className="min-h-11 lg:min-h-9"
                  onClick={() => updateQueueFilter("status", "dismissed")}>
                  View and restore
                </Button>
              </div>
            )}
            {(!embedded || (suggestionsQuery.data?.total ?? 0) > 50) &&
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-2xs text-muted-foreground">
              <span>{suggestionOffset + 1}–{suggestionOffset + suggestions.length} of {suggestionsQuery.data?.total ?? suggestions.length} suggestions</span>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" className="min-h-11" disabled={suggestionOffset === 0 || suggestionsQuery.isFetching}
                  onClick={() => { setSuggestionOffset((value) => Math.max(0, value - 50)); setSelectedSuggestionIds(new Set()); }}>
                  Previous suggestions
                </Button>
                <Button variant="outline" className="min-h-11"
                  disabled={suggestionOffset + suggestions.length >= (suggestionsQuery.data?.total ?? 0) || suggestionsQuery.isFetching}
                  onClick={() => { setSuggestionOffset((value) => value + 50); setSelectedSuggestionIds(new Set()); }}>
                  Next suggestions
                </Button>
              </div>
            </div>}
          </>
        )}
      </section>

      <ConfirmDialog
        open={aiConfirmOpen}
        onOpenChange={setAiConfirmOpen}
        title="Include AI suggestions?"
        description={`${reviewAgain ? "Review again" : "Review"} ${scopeLabel} with your configured provider, ${aiProvider}, in batches of up to 40 eligible items. ${reviewAgain ? "Unchanged items will be reassessed. " : ""}${reviewAgain && reconsiderDismissed ? "Previously dismissed findings may return as new proposals. " : ""}Usage charges may apply for each batch. ${embedded ? "You can cancel unfinished work and resume later." : "You can cancel after the current batch and resume later."}`}
        confirmLabel="Run review with AI"
        onConfirm={async () => {
          runReview.mutate({ reviewAgain });
        }}
      />

      <Dialog
        open={Boolean(editTarget)}
        onOpenChange={(open) => {
          if (!open) closeEdit();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit before accepting</DialogTitle>
            <DialogDescription>
              The server rechecks the item version and proposed values before applying.
              Closing keeps what you entered with this suggestion.
            </DialogDescription>
          </DialogHeader>
          {editTarget?.type === "category" ? (
            <label className="space-y-1.5 text-xs">
              <span className="field-label">Category</span>
              <Select
                aria-label="Proposed category"
                value={editCategoryId}
                onChange={(event) => setEditCategoryId(event.target.value)}
              >
                <option value="">Choose a category</option>
                {categories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.name}
                  </option>
                ))}
              </Select>
            </label>
          ) : (
            <label className="space-y-1.5 text-xs">
              <span className="field-label">Proposed name</span>
              <Input
                aria-label="Proposed name"
                value={editName}
                maxLength={200}
                onChange={(event) => setEditName(event.target.value)}
              />
            </label>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={closeEdit}>
              Keep for later
            </Button>
            <Button
              type="button"
              disabled={applyMutation.isPending}
              onClick={() => {
                if (!editTarget) return;
                applyMutation.mutate({
                  suggestion: editTarget,
                  ...(editTarget.type === "category"
                    ? { categoryId: editCategoryId }
                    : { name: editName.trim() }),
                });
              }}
            >
              {applyMutation.isPending ? <Spinner /> : <Check />}
              Apply
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(compareTarget)}
        onOpenChange={(open) => {
          if (!open) setCompareTarget(null);
        }}
      >
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Compare possible duplicates</DialogTitle>
            <DialogDescription>
              Housetory does not merge inventory from this review. Compare quantities,
              serials, condition, placement and active loans, then edit records individually.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            {[compareTarget?.item, compareTarget?.secondary_item].filter(
              (item): item is ItemSummary => Boolean(item),
            ).map((item) => (
              <div
                key={item.id}
                className="rounded-xl border border-border/60 bg-background/35 p-3.5 text-2xs"
              >
                <p className="font-medium">{item.name}</p>
                <dl className="mt-2 space-y-1 text-muted-foreground">
                  <div>Quantity: {item.quantity}</div>
                  <div>Brand/model: {[item.brand, item.model].filter(Boolean).join(" · ") || "None"}</div>
                  <div>Place: {[item.room?.name, item.location?.name].filter(Boolean).join(" / ") || "None"}</div>
                  <div>On loan: {item.on_loan_quantity ?? 0}</div>
                  <div>Category: {item.category?.name ?? "Uncategorised"}</div>
                </dl>
                <Button size="sm" variant="outline" asChild className="mt-3">
                  <Link
                    to={appendOrigin(`/items/${item.id}`, origin)}
                    onClick={() => {
                      rememberListScroll(origin ?? null);
                      // On a wide screen the item opens in a panel beside this page,
                      // so this dialog would stay open over it.
                      setCompareTarget(null);
                    }}
                  >
                    Open item
                  </Link>
                </Button>
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button type="button" onClick={() => setCompareTarget(null)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ItemPickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        selectedIds={selectedItemIds}
        onConfirm={(ids) => {
          setSelectedItemIds(ids);
          setScopeType("items");
          setSearchParams(
            (previous) => {
              const next = new URLSearchParams(previous);
              next.set("scope_type", "items");
              next.delete("scope_id");
              if (ids.length) next.set("item_ids", ids.join(","));
              else next.delete("item_ids");
              return next;
            },
            { replace: true },
          );
        }}
      />
    </div>
  );
}
