import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";

import { api, buildQuery, setActiveHouseholdId } from "@/lib/api";
import { captureInProgress, type CaptureReview } from "@/lib/assistant-task-events";
import {
  getOfflineStatus,
  offlineSessionChanged,
  removeOfflineCopyOnSignOut,
  signOutOffline,
  useOfflineStatus,
  whileHouseholdChanges,
} from "@/lib/offline/controller";
import { setStoredPropertyId } from "@/lib/property-filter-store";
import { localDateISO } from "@/lib/utils";
import type {
  AiRecognition,
  AiSettings,
  BorrowedDetail,
  BorrowedFilters,
  BorrowedList,
  InvitationList,
  InvitationPublic,
  MemberList,
  AiStatus,
  CategoryList,
  ContainerDetail,
  ContainerList,
  DocumentSummaryList,
  DocumentRecord,
  DocumentText,
  DocumentRelations,
  EvidenceExportList,
  EvidenceExportRecord,
  EvidenceOptions,
  EvidencePreview,
  EvidenceScope,
  ItemManuals,
  ManualCandidateList,
  ImportBatchDetail,
  ImportBatchList,
  ItemDetailResponse,
  ItemImageState,
  ItemListEntry,
  ItemSummaryList,
  LabelTemplateList,
  Overview,
  PhotoList,
  PropertyList,
  PurchaseList,
  QuickSearchResponse,
  RoomList,
  SearchScopeList,
  OnlineSearchSettings,
  ItemSummary,
  PlaceTransferPreview,
  ReviewSchedule,
  ReviewSummary,
  ReviewSuggestionList,
  SessionState,
  SystemStatus,
  SystemStatusSummary,
  StocktakeScopeSummary,
  StocktakeReview,
  StocktakeSessionDetail,
  StocktakeSessionList,
  StorageLocationList,
  TagList,
  VoiceConfig,
  VoiceNote,
  ActivityHistory,
  ItemLoanSummary,
  LoanDetail,
  LoanFilterStatus,
  LoanList,
  LoanOptions,
  LoanPersonList,
  WarrantyList,
  WarrantyStatus,
} from "@/lib/types";
import { queryKeys } from "@/lib/query-keys";

export { queryKeys } from "@/lib/query-keys";

export function applyHouseholdSession(
  queryClient: ReturnType<typeof useQueryClient>,
  state: SessionState,
) {
  const previous = queryClient.getQueryData<SessionState>(queryKeys.session)?.household?.id;
  setActiveHouseholdId(state.household?.id ?? null);
  // The offline copy hears of the new household now, not one render later: a
  // download that is still open for the old household must not become the copy.
  offlineSessionChanged(state);
  void queryClient.cancelQueries();
  queryClient.clear();
  queryClient.setQueryData(queryKeys.session, state);
  try {
    setStoredPropertyId("");
    const stored = window.localStorage.getItem("housetory-search-scope");
    if (stored) {
      const scope = JSON.parse(stored) as { householdId?: string; propertyId?: string };
      if (scope.householdId && scope.householdId === previous) {
        window.localStorage.removeItem("housetory-search-scope");
      }
    }
  } catch {
    // Local remembered filters are best effort.
  }
}

export interface SearchScopeValue {
  householdId: string;
  propertyId: string;
}

export interface LoanFilters {
  status?: LoanFilterStatus;
  item_id?: string;
  q?: string;
  person?: string;
  overdue?: boolean;
  on_date?: string;
}

export function useLoans(filters: LoanFilters = {}, limit = 50) {
  return useQuery({
    queryKey: [...queryKeys.loans, filters, limit],
    queryFn: () =>
      api.get<LoanList>(
        `/loans${buildQuery({
          status: filters.status ?? "open",
          item_id: filters.item_id,
          q: filters.q,
          person: filters.person,
          overdue: filters.overdue ? "true" : undefined,
          on_date: filters.on_date ?? localDateISO(),
          limit,
        })}`,
      ),
    placeholderData: keepPreviousData,
  });
}

export function useLoanPeople(q: string, enabled = true, limit = 8) {
  return useQuery({
    queryKey: [...queryKeys.loanPeople, q, limit],
    queryFn: () =>
      api.get<LoanPersonList>(
        `/loans/people${buildQuery({
          q: q.trim() || undefined,
          limit,
        })}`,
      ),
    enabled,
    staleTime: 30_000,
  });
}

export function useBorrowedList(filters: BorrowedFilters = {}, limit = 50, enabled = true) {
  return useQuery({
    queryKey: [...queryKeys.borrowed, filters, limit],
    queryFn: () =>
      api.get<BorrowedList>(
        `/borrowed${buildQuery({
          status: filters.status ?? "open",
          q: filters.q,
          person: filters.person,
          overdue: filters.overdue ? "true" : undefined,
          property_id: filters.property_id,
          room_id: filters.room_id,
          storage_location_id: filters.storage_location_id,
          on_date: filters.on_date ?? localDateISO(),
          limit,
        })}`,
      ),
    enabled,
    placeholderData: keepPreviousData,
  });
}

export function useBorrowedRecord(recordId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.borrowedRecord(recordId ?? ""),
    queryFn: () =>
      api.get<BorrowedDetail>(
        `/borrowed/${recordId}${buildQuery({ on_date: localDateISO() })}`,
      ),
    enabled: Boolean(recordId),
  });
}

export function useLoan(loanId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.loan(loanId ?? ""),
    queryFn: () =>
      api.get<LoanDetail>(`/loans/${loanId}${buildQuery({ on_date: localDateISO() })}`),
    enabled: Boolean(loanId),
  });
}

export function useItemLoans(itemId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: queryKeys.itemLoans(itemId ?? ""),
    queryFn: ({ signal }) =>
      api.get<ItemLoanSummary>(
        `/items/${itemId}/loans${buildQuery({ on_date: localDateISO() })}`,
        { signal },
      ),
    enabled: Boolean(itemId) && enabled,
  });
}

export function useItemLoanOptions(itemId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: queryKeys.itemLoanOptions(itemId ?? ""),
    queryFn: () =>
      api.get<LoanOptions>(
        `/items/${itemId}/loan-options${buildQuery({ on_date: localDateISO() })}`,
      ),
    enabled: Boolean(itemId) && enabled,
  });
}

export function useItemManuals(itemId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.itemManuals(itemId ?? ""),
    queryFn: () => api.get<ItemManuals>(`/items/${itemId}/manuals`),
    enabled: Boolean(itemId),
  });
}

export function useEvidenceExports(enabled = true) {
  return useQuery({
    queryKey: queryKeys.evidenceExports,
    queryFn: () => api.get<EvidenceExportList>("/evidence-exports?limit=20"),
    enabled,
  });
}

export function useEvidenceExport(exportId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: queryKeys.evidenceExport(exportId ?? ""),
    queryFn: () => api.get<EvidenceExportRecord>(`/evidence-exports/${exportId}`),
    enabled: Boolean(exportId) && enabled,
    refetchInterval: (query) => {
      const status = (query.state.data as EvidenceExportRecord | undefined)?.status;
      return status === "queued" || status === "running" ? 1500 : false;
    },
  });
}

export function useEvidencePreview(
  scope: EvidenceScope | null,
  includeArchived: boolean,
  options: EvidenceOptions,
  enabled: boolean,
) {
  return useQuery({
    queryKey: [
      "evidence-exports",
      "preview",
      scope,
      includeArchived,
      options,
    ],
    queryFn: () =>
      api.post<EvidencePreview>("/evidence-exports/preview", {
        scope,
        include_archived: includeArchived,
        options,
      }),
    enabled: enabled && Boolean(scope),
    retry: false,
    staleTime: 0,
  });
}

export function useManualCandidates(itemId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: queryKeys.itemManualCandidates(itemId ?? ""),
    queryFn: () => api.get<ManualCandidateList>(`/items/${itemId}/manual-search`),
    enabled: Boolean(itemId) && enabled,
  });
}

export function useItemHistory(itemId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: queryKeys.itemHistory(itemId ?? ""),
    queryFn: ({ signal }) => api.get<ActivityHistory>(`/items/${itemId}/history`, { signal }),
    enabled: Boolean(itemId) && enabled,
  });
}

export function useContainerHistory(containerId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.containerHistory(containerId ?? ""),
    queryFn: () => api.get<ActivityHistory>(`/containers/${containerId}/history`),
    enabled: Boolean(containerId),
  });
}

export function useSession() {
  return useQuery({
    queryKey: queryKeys.session,
    queryFn: ({ signal }) => api.get<SessionState>("/auth/session", { skipUnauthorizedEvent: true, signal }),
    staleTime: 30_000,
    retry: false,
  });
}

export function useDefaultCurrency() {
  return useSession().data?.household?.default_currency ?? "USD";
}

export function useCreateHousehold() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: { name: string; property_name?: string }) =>
      whileHouseholdChanges(() => api.post<SessionState>("/households", payload)),
    onSuccess: (state) => applyHouseholdSession(queryClient, state),
  });
}

export function useSelectHousehold() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (householdId: string) =>
      whileHouseholdChanges(() => api.post<SessionState>(`/households/${householdId}/select`)),
    onSuccess: (state) => applyHouseholdSession(queryClient, state),
  });
}

export function useSearchScopes(enabled = true) {
  return useQuery({
    queryKey: queryKeys.searchScopes,
    queryFn: () => api.get<SearchScopeList>("/search/scopes"),
    staleTime: 30_000,
    enabled,
  });
}

export function useOverview(includeFinancial = false) {
  return useQuery({
    queryKey: [...queryKeys.overview, includeFinancial],
    queryFn: ({ signal }) => api.get<Overview>(
      `/overview${buildQuery({ include_financial: includeFinancial ? true : undefined })}`,
      { signal },
    ),
  });
}

export function useProperties(includeArchived = false) {
  return useQuery({
    queryKey: [...queryKeys.properties, includeArchived],
    queryFn: () =>
      api.get<PropertyList>(`/properties${buildQuery({ include_archived: includeArchived })}`),
  });
}

export function useRooms(propertyId?: string, enabled = true) {
  return useQuery({
    queryKey: [...queryKeys.rooms, propertyId ?? "all"],
    queryFn: ({ signal }) => api.get<RoomList>(`/rooms${buildQuery({ property_id: propertyId })}`, { signal }),
    enabled,
  });
}

export function useLocations(roomId?: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.locations(roomId),
    queryFn: ({ signal }) =>
      api.get<StorageLocationList>(
        `/storage-locations${buildQuery({ room_id: roomId })}`,
        { signal },
      ),
    enabled,
  });
}

export function useCategories(enabled = true) {
  return useQuery({
    queryKey: queryKeys.categories,
    queryFn: () => api.get<CategoryList>("/categories"),
    enabled,
  });
}

export function useTags(enabled = true) {
  return useQuery({
    queryKey: queryKeys.tags,
    queryFn: () => api.get<TagList>("/tags"),
    enabled,
  });
}

export interface ItemFilters {
  item_parent?: string;
  q?: string;
  property_id?: string;
  room_id?: string;
  location_id?: string;
  category_id?: string;
  tag_id?: string;
  purchase_info?: string;
  include_archived?: boolean;
  include_descendants?: boolean;
  sort?:
    | "created_desc"
    | "created_asc"
    | "name_asc"
    | "name_desc"
    | "updated_desc"
    | "location_asc";
}

function itemPage(filters: ItemFilters, limit: number, offset: number, signal: AbortSignal) {
  return api.get<ItemSummaryList>(
    `/items${buildQuery({ ...filters, limit, offset, representation: "summary" })}`,
    { signal },
  );
}

async function allItemPages(filters: ItemFilters, signal: AbortSignal) {
  const items: ItemListEntry[] = [];
  while (true) {
    const page = await itemPage(filters, 100, items.length, signal);
    items.push(...page.items);
    if (items.length >= page.total) return items;
    if (!page.items.length) throw new Error("The inventory was incomplete.");
  }
}

export function useItemContents(ownerIds: string[], sort: ItemFilters["sort"]) {
  const queries = useQueries({
    queries: ownerIds.map((item_parent) => ({
      queryKey: [...queryKeys.items, "contents", item_parent, sort],
      queryFn: ({ signal }: { signal: AbortSignal }) => allItemPages({ item_parent, sort }, signal),
    })),
  });
  return new Map(queries.map((query, index) => [ownerIds[index]!, query]));
}

// An owner and its contents can be on different pages. Publish the room as one result.
export function useRoomItems(filters: ItemFilters & { room_id: string }) {
  return useQuery({
    queryKey: [...queryKeys.items, "room", filters],
    queryFn: async ({ signal }) => {
      const items = await allItemPages(filters, signal);
      // A room filter without descendants still includes every place in that room.
      return filters.include_descendants || filters.location_id
        ? items
        : items.filter((item) => !item.location);
    },
  });
}

export function useItems(filters: ItemFilters, limit = 24, enabled = true) {
  return useInfiniteQuery({
    queryKey: [...queryKeys.items, "summary", filters, limit],
    queryFn: ({ pageParam, signal }) => itemPage(filters, limit, pageParam, signal),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => {
      const nextOffset = lastPage.offset + lastPage.items.length;
      return nextOffset < lastPage.total ? nextOffset : undefined;
    },
    enabled,
  });
}

/** The given items (at most 100) that also match the filters. Used for recently opened items. */
export function useItemsByIds(filters: ItemFilters, ids: string[], enabled = true) {
  return useQuery({
    queryKey: [...queryKeys.items, "summary", "ids", filters, ids],
    queryFn: ({ signal }) =>
      api.get<ItemSummaryList>(
        `/items${buildQuery({ ...filters, limit: 100, representation: "summary" })}${ids
          .map((id) => `&ids=${encodeURIComponent(id)}`)
          .join("")}`,
        { signal },
      ),
    enabled: enabled && ids.length > 0,
  });
}

export function useQuickSearch(
  q: string,
  limit = 4,
  enabled = true,
  scope?: SearchScopeValue,
) {
  const term = q.trim();
  return useQuery({
    queryKey: [
      ...queryKeys.quickSearch,
      term,
      limit,
      scope?.householdId ?? "",
      scope?.propertyId ?? "",
    ],
    queryFn: ({ signal }) =>
      api.get<QuickSearchResponse>(
        `/search/quick${buildQuery({
          q: term,
          limit,
          household_id: scope?.householdId,
          property_id: scope?.propertyId,
        })}`,
        { signal },
      ),
    enabled: enabled && term.length >= 2,
    staleTime: 10_000,
  });
}

export function useItem(itemId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.item(itemId ?? ""),
    queryFn: () => api.get<ItemDetailResponse>(`/items/${itemId}`),
    enabled: Boolean(itemId),
  });
}

export function useItemImage(itemId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.itemImage(itemId ?? ""),
    queryFn: () => api.get<ItemImageState>(`/items/${itemId}/image`),
    enabled: Boolean(itemId),
    staleTime: 10_000,
  });
}

export interface DocumentFilters {
  q?: string;
  type?: string;
  item_id?: string;
  merchant?: string;
  date_from?: string;
  date_to?: string;
  ocr_status?: string;
  sort?: "created_desc" | "created_asc" | "document_date_desc" | "title_asc";
}

export function useDocuments(filters: DocumentFilters = {}, limit = 100, enabled = true) {
  return useQuery({
    queryKey: [...queryKeys.documents, "summary", filters, limit],
    queryFn: ({ signal }) =>
      api.get<DocumentSummaryList>(
        `/documents${buildQuery({ ...filters, limit, representation: "summary" })}`,
        { signal },
      ),
    enabled,
  });
}

export function useDocumentRelations(documentId: string | undefined) {
  return useQuery({
    queryKey: [...queryKeys.document(documentId ?? ""), "relations"],
    queryFn: () => api.get<DocumentRelations>(`/documents/${documentId}/related-items`),
    enabled: Boolean(documentId),
    staleTime: 30_000,
  });
}

export function useDocument(documentId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: queryKeys.document(documentId ?? ""),
    queryFn: () => api.get<DocumentRecord>(`/documents/${documentId}`),
    enabled: Boolean(documentId) && enabled,
    refetchInterval: (query) => {
      const status = (query.state.data as DocumentRecord | undefined)?.ocr_status;
      return status === "queued" || status === "processing" ? 2000 : false;
    },
  });
}

/** The stored text of every page read so far. Loaded only when asked for. */
export function useDocumentText(documentId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: [...queryKeys.document(documentId ?? ""), "text"],
    queryFn: () => api.get<DocumentText>(`/documents/${documentId}/text`),
    enabled: Boolean(documentId) && enabled,
    refetchInterval: (query) =>
      (query.state.data as DocumentText | undefined)?.reading ? 3000 : false,
  });
}

export interface PurchaseFilters {
  q?: string;
  item_id?: string;
  currency?: string;
  date_from?: string;
  date_to?: string;
  sort?: "purchase_date_desc" | "purchase_date_asc" | "created_desc" | "price_desc";
}

export function usePurchases(filters: PurchaseFilters = {}, limit = 100) {
  return useQuery({
    queryKey: [...queryKeys.purchases, filters, limit],
    queryFn: () =>
      api.get<PurchaseList>(`/purchases${buildQuery({ ...filters, limit })}`),
  });
}

export function useWarranties(status: WarrantyStatus | "all" = "all") {
  return useQuery({
    queryKey: queryKeys.warrantyList(status),
    queryFn: () => api.get<WarrantyList>(`/warranties${buildQuery({ status })}`),
  });
}

export function useImports(limit = 50) {
  return useQuery({
    queryKey: [...queryKeys.imports, limit],
    queryFn: () => api.get<ImportBatchList>(`/imports${buildQuery({ limit })}`),
  });
}

export function useImportBatch(batchId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.importBatch(batchId ?? ""),
    queryFn: () => api.get<ImportBatchDetail>(`/imports/${batchId}`),
    enabled: Boolean(batchId),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      const enhancement = query.state.data?.enhancement?.status;
      return status === "queued" || status === "processing" ||
        enhancement === "queued" || enhancement === "running" ? 2000 : false;
    },
  });
}

export function useVoiceConfig(options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: queryKeys.voiceConfig,
    queryFn: () => api.get<VoiceConfig>("/voice/config"),
    enabled: options.enabled ?? true,
    staleTime: 60_000,
    retry: false,
  });
}

export function useVoiceNote(noteId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.voiceNote(noteId ?? ""),
    queryFn: () => api.get<VoiceNote>(`/voice/${noteId}`),
    enabled: Boolean(noteId),
    refetchInterval: (query) => {
      const status = (query.state.data as VoiceNote | undefined)?.status;
      return status === "queued" ||
        status === "transcribing" ||
        status === "interpreting" ||
        status === "applying"
        ? 1500
        : false;
    },
  });
}

/**
 * AI status for a task. Without `householdId` it describes the active household;
 * with one, that household (the caller must be a member), cached separately.
 */
export function useAiStatus(
  task = "assistant",
  options: {
    enabled?: boolean;
    refetchOnMount?: boolean | "always";
    householdId?: string;
  } = {},
) {
  const { householdId } = options;
  return useQuery({
    queryKey: householdId
      ? [...queryKeys.aiStatus, task, householdId]
      : [...queryKeys.aiStatus, task],
    queryFn: () => api.get<AiStatus>(
      `/ai/status${buildQuery({ task, household_id: householdId })}`,
    ),
    enabled: options.enabled ?? true,
    staleTime: 30_000,
    refetchOnMount: options.refetchOnMount ?? true,
    retry: false,
  });
}

export function useRecognition(recognitionId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.recognition(recognitionId ?? ""),
    queryFn: () => api.get<AiRecognition>(`/ai/recognitions/${recognitionId}`),
    enabled: Boolean(recognitionId),
    refetchInterval: (query) => {
      const status = (query.state.data as AiRecognition | undefined)?.status;
      return status === "queued" || status === "processing" ? 1500 : false;
    },
  });
}

const inventoryResources = [
  "overview", "rooms", "properties", "locations", "items", "item", "categories",
  "tags", "documents", "document", "purchases", "purchase", "warranties",
  "imports", "containers", "stocktake", "inventory-review",
  "loans", "borrowed", "photos", "search",
] as const;

export type InventoryResource = typeof inventoryResources[number];

export function useInvalidateInventory(
  resources: readonly InventoryResource[] = inventoryResources,
) {
  const queryClient = useQueryClient();
  return () => {
    for (const resource of new Set(resources)) {
      void queryClient.invalidateQueries({ queryKey: [resource] });
    }
  };
}

export function useLogout() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (): Promise<"server" | "device"> => {
      if (getOfflineStatus().online) {
        try {
          await api.post<void>("/auth/logout");
          return "server";
        } catch (error) {
          // The request itself found the server gone, and a copy is on the device.
          if (getOfflineStatus().online) throw error;
        }
      }
      // No server to tell. The copy goes now; the session ends at the next contact.
      await signOutOffline();
      return "device";
    },
    onSuccess: async (how) => {
      await removeOfflineCopyOnSignOut();
      queryClient.removeQueries({
        predicate: (query) => query.queryKey[0] !== "session",
      });
      if (how === "server") {
        void queryClient.invalidateQueries({ queryKey: queryKeys.session });
        return;
      }
      queryClient.setQueryData<SessionState>(queryKeys.session, {
        authenticated: false,
        setup_required: false,
        user: null,
        household: null,
        role: null,
        households: [],
      });
    },
  });
}

export interface ContainerFilters {
  q?: string;
  property_id?: string;
  room_id?: string;
  container_type?: string;
  empty?: boolean;
  include_fixed?: boolean;
  include_owned?: boolean;
}

export function useContainers(filters: ContainerFilters = {}, limit = 200) {
  return useQuery({
    queryKey: [...queryKeys.containers, filters, limit],
    queryFn: () =>
      api.get<ContainerList>(`/containers${buildQuery({ ...filters, limit })}`),
  });
}

export function useStocktakeSessions(
  filters: { roomId?: string; containerId?: string; status?: string } = {},
  enabled = true,
) {
  return useQuery({
    queryKey: [...queryKeys.stocktakeSessions, filters],
    queryFn: () =>
      api.get<StocktakeSessionList>(
        `/stocktake/sessions${buildQuery({
          room_id: filters.roomId,
          container_id: filters.containerId,
          status: filters.status,
          limit: 20,
        })}`,
      ),
    enabled,
  });
}

export function useStocktakeSession(sessionId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: queryKeys.stocktakeSession(sessionId ?? ""),
    queryFn: () => api.get<StocktakeSessionDetail>(`/stocktake/sessions/${sessionId}`),
    enabled: Boolean(sessionId) && enabled,
    staleTime: 0,
  });
}

export function useStocktakeScopeSummary(
  scope: { roomId?: string; containerId?: string },
  enabled = true,
) {
  const scopeKey = scope.roomId ? `room:${scope.roomId}` : `container:${scope.containerId}`;
  return useQuery({
    queryKey: queryKeys.stocktakeSummary(scopeKey),
    queryFn: () =>
      api.get<StocktakeScopeSummary>(
        `/stocktake/summary${buildQuery({
          room_id: scope.roomId,
          container_id: scope.containerId,
        })}`,
      ),
    enabled: enabled && Boolean(scope.roomId || scope.containerId),
    staleTime: 0,
  });
}

export function useStocktakeReview(sessionId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: [...queryKeys.stocktakeSession(sessionId ?? ""), "review"],
    queryFn: () => api.get<StocktakeReview>(`/stocktake/sessions/${sessionId}/review`),
    enabled: Boolean(sessionId) && enabled,
    staleTime: 0,
  });
}

export function useContainer(containerId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.container(containerId ?? ""),
    queryFn: () => api.get<ContainerDetail>(`/containers/${containerId}`),
    enabled: Boolean(containerId),
  });
}

export function usePlaceTransferPreview(
  kind: "location" | "room",
  id: string | undefined,
  destinationRoomId: string,
  destinationLocationId: string,
  enabled = true,
) {
  const params = new URLSearchParams();
  if (destinationRoomId) params.set("destination_room_id", destinationRoomId);
  if (destinationLocationId) params.set("destination_location_id", destinationLocationId);
  const query = params.toString();
  return useQuery({
    queryKey: queryKeys.placeTransferPreview(
      kind,
      id ?? "",
      destinationRoomId,
      destinationLocationId,
    ),
    queryFn: () =>
      api.get<PlaceTransferPreview>(
        `/place-management/${kind === "room" ? "rooms" : "locations"}/${id}/preview${
          query ? `?${query}` : ""
        }`,
      ),
    enabled: Boolean(id) && enabled,
    staleTime: 0,
  });
}

export function useLabelTemplates() {
  return useQuery({
    queryKey: queryKeys.labelTemplates,
    queryFn: () => api.get<LabelTemplateList>("/labels/templates"),
    staleTime: 5 * 60_000,
  });
}

export function useAiSettings(enabled = true) {
  return useQuery({
    queryKey: queryKeys.aiSettings,
    queryFn: () => api.get<AiSettings>("/ai/settings"),
    enabled,
    staleTime: 15_000,
  });
}

export function useOnlineSearchSettings(enabled = true) {
  return useQuery({
    queryKey: queryKeys.onlineSearchSettings,
    queryFn: () => api.get<OnlineSearchSettings>("/settings/online-search"),
    enabled,
    staleTime: 10_000,
  });
}

export function useReviewSummary(enabled = true) {
  return useQuery({
    queryKey: queryKeys.reviewSummary,
    queryFn: () => api.get<ReviewSummary>("/inventory-review/summary"),
    enabled,
    staleTime: 10_000,
  });
}

/** How often app-wide status queries poll while nothing is queued or running. */
export const IDLE_POLL_MS = 30_000;
const CAPTURE_ACTIVE_POLL_MS = 1500;
const PENDING_ACTIONS_ACTIVE_POLL_MS = 5000;

export function fetchCaptureReviews(dismissed: boolean, signal?: AbortSignal) {
  return api.get<CaptureReview[]>(
    `/inventory-review/captures${dismissed ? "?dismissed=true" : ""}`, { signal },
  );
}

/**
 * Active captures poll quickly only while one is queued or processing; otherwise
 * slowly, on window focus, and not at all while the tab is hidden. The dismissed
 * list never polls: mount it only where that list is shown.
 */
export function useCaptureReviews(dismissed = false) {
  const session = useSession();
  const householdId = session.data?.household?.id;
  return useQuery({
    queryKey: queryKeys.captureReviews(householdId, dismissed),
    queryFn: ({ signal }) => fetchCaptureReviews(dismissed, signal),
    enabled: Boolean(householdId),
    staleTime: 0,
    refetchInterval: dismissed ? false : (query) =>
      query.state.data?.some(captureInProgress) ? CAPTURE_ACTIVE_POLL_MS : IDLE_POLL_MS,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: false,
  });
}

export const PENDING_ACTIONS_PAGE = 20;

/** One page of prepared actions; `total` is the exact number outstanding. */
export function usePendingActions(offset = 0) {
  const session = useSession();
  const householdId = session.data?.household?.id;
  const queryClient = useQueryClient();
  // Prepared actions come from assistant tasks and captures, so only those being
  // queued or running make a new one likely within seconds.
  const workInProgress = () =>
    queryClient.getQueriesData<{ state: string }[]>({ queryKey: queryKeys.assistantRunsAll })
      .some(([, runs]) => Array.isArray(runs)
        && runs.some((run) => run.state === "queued" || run.state === "running"))
    || Boolean(queryClient.getQueryData<CaptureReview[]>(queryKeys.captureReviews(householdId))
      ?.some(captureInProgress));
  return useQuery({
    queryKey: queryKeys.pendingActions(householdId, offset),
    queryFn: ({ signal }) => api.get<{
      items: { id: string; kind: string; state: string; targets: { id: string; name: string }[] }[];
      total: number;
    }>(
      `/assistant/actions/proposals/pending?household_id=${householdId}&limit=${PENDING_ACTIONS_PAGE}&offset=${offset}`,
      { signal },
    ),
    placeholderData: (previous) => previous,
    enabled: Boolean(householdId),
    staleTime: 0,
    refetchInterval: () => (workInProgress() ? PENDING_ACTIONS_ACTIVE_POLL_MS : IDLE_POLL_MS),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: false,
  });
}

export function useReviewSchedule(enabled = true) {
  return useQuery({
    queryKey: queryKeys.reviewSchedule,
    queryFn: () => api.get<ReviewSchedule | null>("/inventory-review/schedule"),
    enabled,
    staleTime: 10_000,
  });
}

export function useReviewSuggestions(
  filters: {
    status?: string;
    suggestion_type?: string;
    q?: string;
    limit?: number;
    offset?: number;
    item_ids?: string[];
    review_run_id?: string;
  },
  enabled = true,
) {
  const params = {
    status: filters.status ?? "",
    suggestion_type: filters.suggestion_type ?? "",
    q: filters.q ?? "",
    limit: String(filters.limit ?? 50),
    offset: String(filters.offset ?? 0),
    item_ids: filters.item_ids?.join(",") ?? "",
    review_run_id: filters.review_run_id ?? "",
  };
  return useQuery({
    queryKey: queryKeys.reviewSuggestions(params),
    queryFn: () => {
      const query = new URLSearchParams(buildQuery({
          status: filters.status || undefined,
          suggestion_type: filters.suggestion_type || undefined,
          q: filters.q || undefined,
          limit: filters.limit ?? 50,
          offset: filters.offset ?? 0,
          review_run_id: filters.review_run_id,
      }).replace(/^\?/, ""));
      for (const id of filters.item_ids ?? []) query.append("item_ids", id);
      return api.get<ReviewSuggestionList>(`/inventory-review/suggestions?${query}`);
    },
    enabled,
    staleTime: 5_000,
  });
}

export function useReviewScopeItems(itemIds: string[], enabled = true) {
  return useQuery({
    queryKey: queryKeys.reviewScopeItems(itemIds),
    queryFn: () => {
      const params = new URLSearchParams();
      for (const itemId of itemIds) params.append("item_ids", itemId);
      return api.get<{ items: ItemSummary[] }>(
        `/inventory-review/scope-items?${params.toString()}`,
      );
    },
    enabled: enabled && itemIds.length > 0,
    staleTime: 30_000,
  });
}

export function useSystemStatusSummary(enabled = true) {
  return useQuery({
    queryKey: queryKeys.systemStatusSummary,
    queryFn: () => api.get<SystemStatusSummary>("/system/status/summary"),
    enabled,
    staleTime: 10_000,
  });
}

export function useSystemStatus(enabled = true) {
  return useQuery({
    queryKey: queryKeys.systemStatus,
    queryFn: () => api.get<SystemStatus>("/system/status"),
    enabled,
    staleTime: 15_000,
  });
}

export function useRoomPhotos(roomId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.roomPhotos(roomId ?? ""),
    queryFn: () => api.get<PhotoList>(`/rooms/${roomId}/photos`),
    enabled: Boolean(roomId),
  });
}

export function useLocationPhotos(locationId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.locationPhotos(locationId ?? ""),
    queryFn: () => api.get<PhotoList>(`/locations/${locationId}/photos`),
    enabled: Boolean(locationId),
  });
}

/** The role allows changes. True also while offline; see `useCanWrite`. */
export function useIsWriter() {
  const session = useSession();
  return session.data?.role === "owner" || session.data?.role === "member";
}

/** Changes can be made now: the role allows them and the server can be reached. */
export function useCanWrite() {
  const writer = useIsWriter();
  const { online } = useOfflineStatus();
  return writer && online;
}

export function useHouseholdMembers() {
  return useQuery({
    queryKey: queryKeys.householdMembers,
    queryFn: () => api.get<MemberList>("/household/members"),
  });
}

export function useHouseholdInvitations() {
  return useQuery({
    queryKey: queryKeys.householdInvitations,
    queryFn: () => api.get<InvitationList>("/household/invitations"),
  });
}

export function useInvitation(token: string | undefined) {
  return useQuery({
    queryKey: queryKeys.invitation(token ?? ""),
    queryFn: () => api.get<InvitationPublic>(`/invitations/${encodeURIComponent(token ?? "")}`),
    enabled: Boolean(token),
    retry: false,
  });
}
