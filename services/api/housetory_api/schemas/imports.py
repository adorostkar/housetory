import uuid
from datetime import date, datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from ..schemas.common import Description, DraftRevision, DraftWriter, ORMModel, trimmed
from .enrichment import EnhancementState


class SourceRegion(BaseModel):
    """Where a recognised thing is on the photo the review shows.

    All four numbers are fractions of that photo. x and y are the top-left corner.
    """

    model_config = ConfigDict(extra="forbid")

    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    width: float = Field(gt=0, le=1)
    height: float = Field(gt=0, le=1)

    @model_validator(mode="after")
    def _inside_photo(self) -> "SourceRegion":
        if self.x + self.width > 1 + 1e-9 or self.y + self.height > 1 + 1e-9:
            raise ValueError("The region must lie inside the photo.")
        return self


class LocationCandidate(BaseModel):
    id: uuid.UUID
    name: str
    identifier: str | None = None
    kind: str | None = None
    room_id: uuid.UUID | None = None
    parent_id: uuid.UUID | None = None
    score: int = 0


class LocationProposal(BaseModel):
    text: str
    entity_type: Literal["room", "storage_location"]
    identifier: str | None = None
    status: Literal["matched", "ambiguous", "missing", "none"] = "none"
    matched_id: uuid.UUID | None = None
    name: str | None = None
    room_id: uuid.UUID | None = None
    parent_id: uuid.UUID | None = None
    suggested_parent_id: uuid.UUID | None = None
    candidates: list[LocationCandidate] = Field(default_factory=list)


class NamedMatch(BaseModel):
    text: str
    status: Literal["matched", "ambiguous", "missing", "none"] = "none"
    matched_id: uuid.UUID | None = None
    name: str | None = None
    candidates: list[LocationCandidate] = Field(default_factory=list)


class ProposedPurchase(BaseModel):
    purchase_date: date | None = None
    price_cents: int | None = Field(default=None, ge=0, le=10**12)
    currency: str | None = Field(default=None, pattern=r"^[A-Z]{3}$")
    merchant: trimmed(1, 160) | None = None
    order_number: trimmed(1, 120) | None = None
    notes: Description | None = None


class ProposedWarranty(BaseModel):
    provider: trimmed(1, 160) | None = None
    start_date: date | None = None
    duration_months: int | None = Field(default=None, ge=1, le=1200)
    end_date: date | None = None
    notes: Description | None = None


class ProposedItem(BaseModel):
    name: trimmed(1, 200)
    description: Description | None = None
    quantity: int = Field(default=1, ge=0, le=1_000_000)
    category: NamedMatch | None = None
    brand: trimmed(1, 120) | None = None
    model: trimmed(1, 120) | None = None
    serial_number: trimmed(1, 200) | None = None
    room: LocationProposal | None = None
    storage_location: LocationProposal | None = None
    purchase: ProposedPurchase | None = None
    warranty: ProposedWarranty | None = None
    tags: list[str] = Field(default_factory=list, max_length=50)
    notes: Description | None = None
    collection: trimmed(1, 200) | None = None
    relationships: dict[str, Any] = Field(default_factory=dict)
    field_sources: dict[str, str] = Field(default_factory=dict)
    confidence: int | None = Field(default=None, ge=0, le=100)

    @field_validator("tags")
    @classmethod
    def _clean_tags(cls, value: list[str]) -> list[str]:
        seen: set[str] = set()
        cleaned: list[str] = []
        for tag in value:
            name = tag.strip().lstrip("#")[:60]
            if name and name.lower() not in seen:
                seen.add(name.lower())
                cleaned.append(name)
        return cleaned[:50]


class DuplicateCandidate(BaseModel):
    item_id: uuid.UUID
    name: str
    brand: str | None = None
    model: str | None = None
    serial_number: str | None = None
    room_name: str | None = None
    location_name: str | None = None
    purchase_date: date | None = None
    score: int = 0
    reasons: list[str] = Field(default_factory=list)


class ImportSourceBrief(BaseModel):
    batch_id: uuid.UUID
    title: str
    source_path: str | None
    note_title: str | None
    source_excerpt: str | None
    created_at: datetime
    url: str


class ImportSourceFileOut(ORMModel):
    id: uuid.UUID
    relative_path: str
    kind: str
    content_type: str
    byte_size: int
    is_referenced: bool
    url: str


class ImportEntryOut(ORMModel):
    id: uuid.UUID
    source_file_id: uuid.UUID | None
    source_path: str | None
    source_excerpt: str | None
    note_title: str | None
    proposed: ProposedItem
    field_sources: dict[str, str]
    confidence: int | None
    status: str
    duplicate_candidates: list[DuplicateCandidate]
    duplicate_resolution: str | None
    matched_item_id: uuid.UUID | None
    imported_item_id: uuid.UUID | None
    entity_type: str = "item"
    parent_entry_id: uuid.UUID | None = None
    created_room_id: uuid.UUID | None = None
    created_location_id: uuid.UUID | None = None
    legacy_identifier: str | None = None
    error: str | None
    position: int
    source_region: SourceRegion | None = None
    # How often the kept correction of this row changed, and the device that kept it.
    draft_revision: int = 0
    draft_writer: str | None = None


class ImportBatchOut(ORMModel):
    id: uuid.UUID
    title: str
    source_type: str
    status: str
    original_filename: str | None
    content_type: str | None
    byte_size: int | None
    error: str | None
    warnings: list[Any]
    total_entries: int
    imported_entries: int
    skipped_entries: int
    failed_entries: int
    created_at: datetime
    updated_at: datetime
    completed_at: datetime | None
    source_url: str | None
    entry_count: int = 0


class ImportBatchList(BaseModel):
    items: list[ImportBatchOut]
    total: int
    limit: int
    offset: int


class ImportEnhancementEntry(BaseModel):
    entry_id: uuid.UUID | None = None
    proposed: ProposedItem
    entity_type: Literal["item", "room", "container", "location"] = "item"
    legacy_identifier: str | None = None
    source_path: str | None = None
    source_excerpt: str | None = None
    source_file_id: uuid.UUID | None = None


class ImportEnhancement(EnhancementState):
    proposals: list[ImportEnhancementEntry] = Field(default_factory=list)


class ImportBatchDetail(ImportBatchOut):
    enhancement: ImportEnhancement | None = None
    entries: list[ImportEntryOut]
    files: list[ImportSourceFileOut]
    vault_tree: list[dict[str, Any]]
    ignored_notes: list[dict[str, Any]]
    broken_links: list[dict[str, Any]]
    metadata: dict[str, Any]


class ImportProposedInput(ProposedItem):
    pass


# The proposal fields a person can change on a row. The draft names the ones that were
# changed by hand, so that accepting newer suggestions later does not undo them.
EDITABLE_PROPOSAL_FIELDS = Literal[
    "name",
    "description",
    "quantity",
    "category",
    "brand",
    "model",
    "serial_number",
    "room",
    "storage_location",
    "purchase",
    "warranty",
    "tags",
    "notes",
    "collection",
    "relationships",
]


class ImportApplyEntry(BaseModel):
    id: uuid.UUID
    action: Literal["import", "skip", "reject", "merge"]
    entity_type: Literal["item", "room", "container", "location"] | None = None
    parent_entry_id: uuid.UUID | None = None
    legacy_identifier: str | None = None
    allow_duplicate: bool = False
    proposed: ImportProposedInput | None = None
    merge_item_id: uuid.UUID | None = None
    merge_fields: list[
        Literal[
            "name",
            "description",
            "brand",
            "model",
            "serial_number",
            "quantity",
            "category",
            "room",
            "storage_location",
            "purchase",
            "warranty",
            "tags",
            "notes",
        ]
    ] = Field(default_factory=list)
    # The fields that were changed by hand, when the review knows them. They are kept
    # with a skipped row. Without them, the ones that were kept before stay.
    edited_fields: list[EDITABLE_PROPOSAL_FIELDS] | None = Field(default=None, max_length=15)


# A proposal has two open maps. This is the bound for a whole stored row draft.
MAX_ROW_DRAFT_CHARS = 60_000


class ImportEntryDraftRequest(BaseModel):
    """The corrections of a row that still waits: the edited proposal and the choices.

    Nothing is decided by it. A body with no row field forgets the choices that were
    kept. ``expected_revision`` is the revision the correction was made on, and
    ``writer`` is the device that sends it.
    """

    expected_revision: DraftRevision
    writer: DraftWriter
    action: Literal["import", "merge"] = "import"
    entity_type: Literal["item", "room", "container", "location"] | None = None
    parent_entry_id: uuid.UUID | None = None
    legacy_identifier: trimmed(0, 120) | None = None
    allow_duplicate: bool = False
    proposed: ImportProposedInput | None = None
    merge_item_id: uuid.UUID | None = None
    merge_fields: list[
        Literal[
            "name",
            "description",
            "brand",
            "model",
            "serial_number",
            "quantity",
            "category",
            "room",
            "storage_location",
            "purchase",
            "warranty",
            "tags",
            "notes",
        ]
    ] = Field(default_factory=list, max_length=13)
    edited_fields: list[EDITABLE_PROPOSAL_FIELDS] = Field(default_factory=list, max_length=15)

    @model_validator(mode="after")
    def _bounded(self) -> "ImportEntryDraftRequest":
        if self.proposed is not None and (
            len(self.proposed.model_dump_json()) > MAX_ROW_DRAFT_CHARS
        ):
            raise ValueError("The row draft is too large to keep.")
        return self


class ImportApplyRequest(BaseModel):
    entries: list[ImportApplyEntry] = Field(min_length=1, max_length=1000)
    # The version of the product picture the user saw in the review, or null when the
    # review showed none. When it is sent, an item is added only if that is still the
    # picture of the import.
    product_picture_version: str | None = Field(default=None, max_length=64)


class ImportApplyFailure(BaseModel):
    entry_id: uuid.UUID
    message: str


class ImportApplyResult(BaseModel):
    batch: ImportBatchDetail
    created: int
    merged: int
    skipped: int
    rejected: int
    failed: int
    failures: list[ImportApplyFailure]
