import uuid
from datetime import datetime
from typing import Any, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, Field, field_validator, model_validator

from .common import DraftRevision, DraftWriter, trimmed


class CaptureReviewOut(BaseModel):
    id: uuid.UUID
    kind: Literal["document", "import", "photo"]
    title: str
    status: str
    generation: str
    dismissal_id: uuid.UUID | None = None
    notify: bool = True
    retry: Literal["processing", "enhancement"] | None = None


class CaptureReviewDismissRequest(BaseModel):
    generation: trimmed(1, 200)


class CaptureReviewUndoRequest(BaseModel):
    dismissal_id: uuid.UUID | None = None


ReviewScopeType = Literal["items", "room", "container", "property", "household"]
ReviewSuggestionType = Literal[
    "category",
    "name",
    "organisation",
    "possible_duplicate",
    "missing_detail",
    "location_conflict",
]
ReviewSuggestionStatus = Literal["pending", "accepted", "dismissed", "stale", "reverted"]
ReviewActionKind = Literal["apply_category", "apply_name", "apply_organisation", "advisory"]
ReviewRunTrigger = Literal["manual", "scheduled"]
ReviewScheduleScopeType = Literal["household", "property", "room", "container"]
ReviewScheduleFrequency = Literal["weekly", "monthly"]
ReviewScheduleLastStatus = Literal[
    "never",
    "queued",
    "running",
    "completed",
    "partial",
    "failed",
    "skipped",
    "disabled",
]
ReviewScheduleState = Literal[
    "disabled",
    "not_configured",
    "consent_needed",
    "ai_not_configured",
    "scheduled",
    "attention",
]


class ReviewRunRequest(BaseModel):
    assistant_run_id: uuid.UUID | None = None
    assistant_review_id: uuid.UUID | None = None
    scope_type: ReviewScopeType
    scope_id: uuid.UUID | None = None
    item_ids: list[uuid.UUID] | None = Field(default=None, max_length=100)
    include_ai: bool = False
    background: bool = False
    review_again: bool = False
    reconsider_dismissed: bool = False
    request_id: uuid.UUID

    @model_validator(mode="after")
    def _scope_shape(self) -> "ReviewRunRequest":
        if self.reconsider_dismissed and not self.review_again:
            raise ValueError("Reconsidering dismissed suggestions requires Review again.")
        if self.scope_type == "items":
            if not self.item_ids:
                raise ValueError("Select at least one item to review.")
            if self.scope_id is not None:
                raise ValueError("A selected-items review does not take a scope id.")
            if len(self.item_ids) != len(set(self.item_ids)):
                raise ValueError("Each selected item must appear once.")
        elif self.scope_type == "household":
            if self.scope_id is not None or self.item_ids:
                raise ValueError("A household review does not take a scope id or items.")
        else:
            if self.scope_id is None:
                raise ValueError("Choose the property, room or container to review.")
            if self.item_ids:
                raise ValueError("A place review uses one scope id, not item ids.")
        return self


class ReviewRunOut(BaseModel):
    id: uuid.UUID
    request_id: uuid.UUID
    trigger_type: ReviewRunTrigger = "manual"
    schedule_id: uuid.UUID | None = None
    scope_type: ReviewScopeType
    scope_id: uuid.UUID | None = None
    scope_label: str
    include_ai: bool
    status: Literal["completed", "partial", "failed"]
    total_item_count: int
    item_count_scanned: int
    created_suggestion_count: int
    existing_suggestion_count: int
    stale_suggestion_count: int
    suppressed_suggestion_count: int
    ai_used: bool
    ai_item_count: int = 0
    ai_eligible_count: int = 0
    ai_reviewed_count: int = 0
    # Sent to the model but left without a usable answer; still uncovered.
    ai_unanswered_count: int = 0
    ai_reused_count: int = 0
    background_active: bool = False
    review_again: bool = False
    reconsider_dismissed: bool = False
    scope_item_ids: list[uuid.UUID] = Field(default_factory=list)
    ai_coverage_recorded: bool = False
    resumable: bool = False
    batch_state: Literal["paused", "running", "cancelled", "completed"] | None = None
    batch_version: int = 0
    completed_batch_count: int = 0
    remaining_item_count: int = 0
    unavailable_item_count: int = 0
    ai_provider_label: str | None = None
    ai_model: str | None = None
    ai_error: str | None = None
    partial_reason: str | None = None
    created_at: datetime
    completed_at: datetime | None = None


class ReviewBatchRequest(BaseModel):
    version: int = Field(ge=0)
    resume: bool = False
    background: bool = False


class ReviewSuggestionOut(BaseModel):
    id: uuid.UUID
    run_id: uuid.UUID | None = None
    type: ReviewSuggestionType
    action_kind: ReviewActionKind
    status: ReviewSuggestionStatus
    source: str
    priority: int
    title: str
    explanation: str
    scope_type: ReviewScopeType
    scope_id: uuid.UUID | None = None
    item_id: uuid.UUID | None = None
    secondary_item_id: uuid.UUID | None = None
    category_id: uuid.UUID | None = None
    # The existing category a waiting proposal would use if applied now. A proposal
    # made by name gets one as soon as a category with that name exists.
    resolved_category_id: uuid.UUID | None = None
    before: dict[str, Any] = Field(default_factory=dict)
    after: dict[str, Any] = Field(default_factory=dict)
    evidence: dict[str, Any] = Field(default_factory=dict)
    # How often the kept "Edit first" edit changed, and the device that kept it.
    draft_revision: int = 0
    draft_writer: str | None = None
    fingerprint: str
    created_at: datetime
    updated_at: datetime
    accepted_at: datetime | None = None
    applied_at: datetime | None = None
    dismissed_at: datetime | None = None
    reverted_at: datetime | None = None
    can_undo: bool = False
    undo_blocked_reason: str | None = None
    item: dict[str, Any] | None = None
    secondary_item: dict[str, Any] | None = None


class ReviewSuggestionListOut(BaseModel):
    items: list[ReviewSuggestionOut]
    total: int
    pending_count: int
    status_counts: dict[str, int] = Field(default_factory=dict)
    type_counts: dict[str, int] = Field(default_factory=dict)


class ReviewScheduleSummaryOut(BaseModel):
    configured: bool = False
    enabled: bool = False
    state: ReviewScheduleState = "not_configured"
    state_detail: str = "No scheduled review has been configured."
    scope_type: ReviewScheduleScopeType = "household"
    scope_label: str = "Whole household"
    frequency: ReviewScheduleFrequency = "weekly"
    timezone: str = "UTC"
    weekday: int = 0
    monthly_day: int = 1
    local_hour: int = 9
    max_items: int = 200
    max_runs_per_day: int = 1
    provider_request_cap: int = 1
    include_ai: bool = False
    ai_consent_valid: bool = False
    assistant_configured: bool = False
    assistant_provider_label: str | None = None
    assistant_model: str | None = None
    last_run_at: datetime | None = None
    last_run_status: ReviewScheduleLastStatus = "never"
    last_run_detail: str | None = None
    next_due_at: datetime | None = None


class ReviewSummaryOut(BaseModel):
    pending_count: int = 0
    status_counts: dict[str, int] = Field(default_factory=dict)
    type_counts: dict[str, int] = Field(default_factory=dict)
    last_run: ReviewRunOut | None = None
    unfinished_runs: list[ReviewRunOut] = Field(default_factory=list)
    schedule: ReviewScheduleSummaryOut | None = None


class ReviewScheduleUpdate(BaseModel):
    enabled: bool = False
    scope_type: ReviewScheduleScopeType = "household"
    scope_id: uuid.UUID | None = None
    frequency: ReviewScheduleFrequency = "weekly"
    timezone: str = Field(default="UTC", min_length=1, max_length=64)
    weekday: int = Field(default=0, ge=0, le=6)
    monthly_day: int = Field(default=1, ge=1, le=28)
    local_hour: int = Field(default=9, ge=0, le=23)
    max_items: int = Field(default=200, ge=1, le=500)
    max_runs_per_day: int = Field(default=1, ge=1, le=4)
    include_ai: bool = False
    ai_consent: bool | None = None

    @field_validator("timezone")
    @classmethod
    def _valid_timezone(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Choose a timezone.")
        try:
            ZoneInfo(value)
        except (ZoneInfoNotFoundError, ValueError):
            raise ValueError("Choose a valid IANA timezone, for example Europe/London.") from None
        return value

    @model_validator(mode="after")
    def _scope_shape(self) -> "ReviewScheduleUpdate":
        if self.scope_type == "household":
            if self.scope_id is not None:
                raise ValueError("A household schedule does not take a scope id.")
        elif self.scope_id is None:
            raise ValueError("Choose the property, room or container to review.")
        return self


class ReviewScheduleOut(ReviewScheduleSummaryOut):
    id: uuid.UUID
    household_id: uuid.UUID
    scope_id: uuid.UUID | None = None
    ai_consent: bool = False
    ai_consent_at: datetime | None = None
    ai_consent_reason: str | None = None
    ai_consent_provider_label: str | None = None
    ai_consent_model: str | None = None
    assistant_task: str = "assistant"
    assistant_mode: str = "disabled"
    assistant_error: str | None = None
    last_run_id: uuid.UUID | None = None
    last_run_job_id: uuid.UUID | None = None
    last_dispatch_at: datetime | None = None
    created_at: datetime
    updated_at: datetime


class ReviewAcceptRequest(BaseModel):
    category_id: uuid.UUID | None = None
    name: trimmed(1, 200) | None = None


class ReviewBulkAcceptRequest(BaseModel):
    suggestion_ids: list[uuid.UUID] = Field(min_length=1, max_length=50)
    # The "Edit first" edit of a selected suggestion, by its id. It is applied in place
    # of the proposal, as the single accept does.
    edits: dict[uuid.UUID, ReviewAcceptRequest] = Field(default_factory=dict, max_length=50)

    @model_validator(mode="after")
    def _unique(self) -> "ReviewBulkAcceptRequest":
        if len(self.suggestion_ids) != len(set(self.suggestion_ids)):
            raise ValueError("Each suggestion must appear once.")
        return self


class ReviewDecisionOut(BaseModel):
    suggestion_id: uuid.UUID
    status: Literal["applied", "stale", "skipped", "unsupported"]
    message: str
    suggestion: ReviewSuggestionOut | None = None


class ReviewBulkAcceptOut(BaseModel):
    applied_count: int
    skipped_count: int
    stale_count: int
    unsupported_count: int
    results: list[ReviewDecisionOut] = Field(default_factory=list)


class ReviewScopeItemsOut(BaseModel):
    items: list[dict[str, Any]] = Field(default_factory=list)


class ReviewDismissDraft(BaseModel):
    """What the person had entered under "Edit first" before skipping the suggestion."""

    name: trimmed(1, 200) | None = None
    category_id: uuid.UUID | None = None


class ReviewDismissRequest(BaseModel):
    reason: trimmed(0, 300) | None = None
    draft: ReviewDismissDraft | None = None


class ReviewDraftRequest(BaseModel):
    """An "Edit first" edit of a suggestion that still waits. An empty draft forgets it.

    ``expected_revision`` is the revision the edit was made on, and ``writer`` is the
    device that sends it.
    """

    draft: ReviewDismissDraft
    expected_revision: DraftRevision
    writer: DraftWriter


__all__ = [
    "ReviewAcceptRequest",
    "ReviewActionKind",
    "ReviewBulkAcceptOut",
    "ReviewBulkAcceptRequest",
    "ReviewDecisionOut",
    "ReviewDismissRequest",
    "ReviewDraftRequest",
    "ReviewRunOut",
    "ReviewRunRequest",
    "ReviewRunTrigger",
    "ReviewScopeItemsOut",
    "ReviewScopeType",
    "ReviewScheduleFrequency",
    "ReviewScheduleLastStatus",
    "ReviewScheduleOut",
    "ReviewScheduleScopeType",
    "ReviewScheduleState",
    "ReviewScheduleSummaryOut",
    "ReviewScheduleUpdate",
    "ReviewSuggestionListOut",
    "ReviewSuggestionOut",
    "ReviewSuggestionStatus",
    "ReviewSuggestionType",
    "ReviewSummaryOut",
]
