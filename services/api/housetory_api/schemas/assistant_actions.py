import uuid
from datetime import date
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from ..domain import ItemCondition
from .borrowed import BorrowedCreate, BorrowedReturnCreate
from .bulk import BULK_ITEM_LIMIT
from .common import Description, trimmed
from .lending import LoanCreate, LoanReturnCreate


class ItemEditChanges(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: trimmed(1, 200) | None = None
    description: Description | None = None
    brand: trimmed(1, 120) | None = None
    model: trimmed(1, 120) | None = None
    serial_number: trimmed(1, 200) | None = None
    quantity: int | None = Field(default=None, ge=0, le=1_000_000)
    condition: ItemCondition | None = None

    @model_validator(mode="after")
    def require_changes(self) -> "ItemEditChanges":
        if not self.model_fields_set:
            raise ValueError("Choose at least one change.")
        if any(
            field in self.model_fields_set and getattr(self, field) is None
            for field in ("name", "quantity", "condition")
        ):
            raise ValueError("Name, quantity and condition cannot be empty.")
        return self


class ItemEditProposalRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["edit_item"]
    household_id: uuid.UUID | None = None
    scope_property_id: uuid.UUID | None = None
    item_id: uuid.UUID
    changes: ItemEditChanges


class ItemMoveProposalRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["move_items"]
    household_id: uuid.UUID | None = None
    scope_property_id: uuid.UUID | None = None
    item_ids: list[uuid.UUID] = Field(min_length=1, max_length=BULK_ITEM_LIMIT)
    room_id: uuid.UUID
    storage_location_id: uuid.UUID | None = None

    @field_validator("item_ids")
    @classmethod
    def unique_items(cls, value: list[uuid.UUID]) -> list[uuid.UUID]:
        if len(set(value)) != len(value):
            raise ValueError("Each selected item must appear once.")
        return value


class LendingProposalRequest(LoanCreate):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["lend"]
    household_id: uuid.UUID | None = None
    scope_property_id: uuid.UUID | None = None
    include_contents: Literal[False] = False
    request_id: uuid.UUID = Field(default_factory=uuid.uuid4, exclude=True)


class LoanReturnProposalRequest(LoanReturnCreate):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["return_loan"]
    household_id: uuid.UUID | None = None
    scope_property_id: uuid.UUID | None = None
    loan_id: uuid.UUID
    request_id: uuid.UUID = Field(default_factory=uuid.uuid4, exclude=True)


class BorrowingProposalRequest(BorrowedCreate):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["borrow"]
    household_id: uuid.UUID | None = None
    scope_property_id: uuid.UUID | None = None
    request_id: uuid.UUID = Field(default_factory=uuid.uuid4, exclude=True)


class BorrowedReturnProposalRequest(BorrowedReturnCreate):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["return_borrowed"]
    household_id: uuid.UUID | None = None
    scope_property_id: uuid.UUID | None = None
    record_id: uuid.UUID
    request_id: uuid.UUID = Field(default_factory=uuid.uuid4, exclude=True)


# The exact product an item is, for the user to check against its label. Applying it
# stores the confirmed identity that online manual search needs. It never edits the
# item's own brand or model. (A comment, not a docstring: a docstring would be sent
# to the model with every request.)
class ManualIdentityProposalRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["confirm_manual_identity"]
    household_id: uuid.UUID | None = None
    scope_property_id: uuid.UUID | None = None
    item_id: uuid.UUID
    manufacturer: trimmed(2, 120)
    model_identifier: trimmed(2, 120) = Field(description="As printed on the product.")
    variant: trimmed(1, 120) | None = Field(default=None, description="Only when known.")


# One reviewed online candidate to download and attach to the item as its manual.
class ManualSaveProposalRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["save_manual"]
    household_id: uuid.UUID | None = None
    scope_property_id: uuid.UUID | None = None
    item_id: uuid.UUID
    candidate_id: uuid.UUID


# A picture that was downloaded for an item and waits for the user's review. Only the
# tool that downloaded it prepares this, so it is not in the list below: neither the
# proposal route nor the model can make one from a picture of their own choice.
class ItemImageProposalRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["attach_item_image"]
    household_id: uuid.UUID | None = None
    scope_property_id: uuid.UUID | None = None
    item_id: uuid.UUID
    image_id: uuid.UUID


# Every change the assistant can prepare for the user to review. This is the one list:
# the proposal route accepts it and the assistant's prepare_action tool offers it.
ProposalRequest = (
    ItemEditProposalRequest
    | ItemMoveProposalRequest
    | LendingProposalRequest
    | LoanReturnProposalRequest
    | BorrowingProposalRequest
    | BorrowedReturnProposalRequest
    | ManualIdentityProposalRequest
    | ManualSaveProposalRequest
)


class AssistantActionTarget(BaseModel):
    id: uuid.UUID
    name: str


class AssistantActionUndo(BaseModel):
    """Whether an applied change can be undone, and whether it was."""

    available: bool = False
    undone: bool = False


class AssistantActionProposalOut(BaseModel):
    id: uuid.UUID
    kind: str
    state: str
    scope_label: str
    targets: list[AssistantActionTarget]
    changes: dict
    before: dict = Field(default_factory=dict)
    destination: AssistantActionTarget | None = None
    # True when the application applied the change itself, without a review.
    applied_directly: bool = False
    # What was applied or undone, once that has happened.
    message: str | None = None
    undo: AssistantActionUndo | None = None


class ItemEditReviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    changes: ItemEditChanges


class ItemMoveReviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    room_id: uuid.UUID
    storage_location_id: uuid.UUID | None = None


class LendingReviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    borrower_name: trimmed(1, 120)
    quantity: int = Field(ge=1, le=1_000_000)
    lent_on: date
    due_on: date | None = None

    @model_validator(mode="after")
    def dates_in_order(self) -> "LendingReviewRequest":
        if self.due_on is not None and self.due_on < self.lent_on:
            raise ValueError("The due date cannot be before the lent date.")
        return self


class BorrowingReviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    item_name: trimmed(1, 200)
    owner_name: trimmed(1, 120)
    quantity: int = Field(ge=1, le=1_000_000)
    borrowed_on: date
    due_on: date | None = None

    @model_validator(mode="after")
    def dates_in_order(self) -> "BorrowingReviewRequest":
        if self.due_on is not None and self.due_on < self.borrowed_on:
            raise ValueError("The due date cannot be before the borrowed date.")
        return self


class ReturnReviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    quantity: int = Field(ge=1, le=1_000_000)
    returned_on: date


class AssistantMoveDestination(BaseModel):
    room_id: uuid.UUID
    storage_location_id: uuid.UUID | None
    name: str


class AssistantMoveDestinationList(BaseModel):
    items: list[AssistantMoveDestination]


class AssistantActionApplyRequest(BaseModel):
    request_id: uuid.UUID


class AssistantActionApplyOut(BaseModel):
    proposal_id: uuid.UUID
    request_id: uuid.UUID
    message: str


class AssistantActionUndoOut(BaseModel):
    proposal_id: uuid.UUID
    request_id: uuid.UUID
    message: str


class AssistantActionStateOut(BaseModel):
    id: uuid.UUID
    state: str


class AssistantPendingActionList(BaseModel):
    items: list[AssistantActionProposalOut]
    total: int
    limit: int
    offset: int
