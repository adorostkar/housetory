"""Persistent, rule-first inventory review suggestions.

Analysis never changes inventory. Only explicit accept actions mutate compatible
category/name/organisation suggestions; duplicate and missing-detail findings stay advisory.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import String, and_, case, cast, func, literal, or_, select, text
from sqlalchemy.orm import Session

from ...api.errors import ApiError
from ...domain import ActivityAction, AiTask
from ...models import (
    Category,
    InventoryReviewRun,
    InventoryReviewSuggestion,
    Item,
)
from ...schemas.inventory_review import (
    ReviewRunOut,
    ReviewRunRequest,
    ReviewScopeItemsOut,
    ReviewSuggestionListOut,
    ReviewSummaryOut,
)
from .. import ai, history, lending
from ..serializers import item_load_options, item_summary
from . import coverage
from .candidates import (
    _advisory_candidates,
    _ai_organisation_candidates,
    _Candidate,
    _candidate_fingerprint,
    _category_candidates,
    _create_suggestion,
    _duplicate_candidates,
    _name_candidates,
    _stored_candidate,
)
from .decisions import accept_suggestion as accept_suggestion
from .decisions import bulk_accept as bulk_accept
from .decisions import dismiss_suggestion as dismiss_suggestion
from .decisions import save_suggestion_draft as save_suggestion_draft
from .decisions import undo_suggestion as undo_suggestion
from .scope import (
    MAX_ADVISORY_SUGGESTIONS,
    MAX_SCAN_ITEMS,
    _hash,
    _item_evidence,
    _load_scope,
    _normalized,
    _Scope,
)
from .scope import _scope_conditions as _scope_conditions
from .suggestion_out import root_category_named, serialize_suggestion


def _request_fingerprint(payload: ReviewRunRequest) -> str:
    return _hash(
        {
            "scope_type": payload.scope_type,
            "scope_id": str(payload.scope_id) if payload.scope_id else None,
            "item_ids": sorted(str(value) for value in (payload.item_ids or [])),
            "include_ai": payload.include_ai,
            **({"review_again": True} if payload.review_again else {}),
            **({"reconsider_dismissed": True} if payload.reconsider_dismissed else {}),
        }
    )


def _note_decision(outcomes: dict[str, dict[str, Any]], candidate, decision: str) -> None:
    """Record that an AI proposal was not shown as new, and why."""
    if candidate.source == "ai" and candidate.item_id and str(candidate.item_id) in outcomes:
        outcomes[str(candidate.item_id)]["not_shown_as_new"] = decision


def _run_out(run: InventoryReviewRun) -> ReviewRunOut:
    result = ReviewRunOut.model_validate(run, from_attributes=True)
    progress = run.progress_json or {}
    result.ai_coverage_recorded = "remaining" in progress or "ai_eligible_ids" in progress
    if not result.ai_coverage_recorded and run.ai_used and not run.ai_error:
        result.ai_reviewed_count = run.ai_item_count
    result.ai_unanswered_count = len(progress.get("ai_unanswered_ids", []))
    request = progress.get("payload") or {}
    result.review_again = bool(request.get("review_again"))
    result.reconsider_dismissed = bool(request.get("reconsider_dismissed"))
    if "remaining" in progress:
        result.scope_item_ids = [
            uuid.UUID(value) for value in progress.get("payload", {}).get("item_ids") or []
        ]
        result.resumable = True
        result.batch_state = progress["state"]
        result.background_active = (
            bool(progress.get("background_active"))
            and (progress["state"] != "cancelled")
            and bool(progress["remaining"] or progress.get("retry_ids"))
        )
        result.batch_version = progress["version"]
        result.completed_batch_count = progress.get("completed_batches", 0)
        result.remaining_item_count = len(progress["remaining"]) + len(
            progress.get("retry_ids", [])
        )
        result.unavailable_item_count = progress.get("unavailable", 0)
    return result


def run_review(
    db: Session,
    household_id: uuid.UUID,
    payload: ReviewRunRequest,
    *,
    actor_user_id: uuid.UUID | None,
    actor_name: str | None,
    allow_ai: bool,
    max_items: int = MAX_SCAN_ITEMS,
    prioritize_since: datetime | None = None,
    scan_offset: int = 0,
    trigger_type: str = "manual",
    schedule_id: uuid.UUID | None = None,
    ai_skip_note: str | None = None,
    scope_override: _Scope | None = None,
    local_checks: bool = True,
    comparison_scope: _Scope | None = None,
    ai_inference=None,
    context_conditions: list[Any] | None = None,
) -> ReviewRunOut:
    db.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
        {"key": f"inventory-review:{household_id}"},
    )
    request_fingerprint = _request_fingerprint(payload)
    existing = db.scalar(
        select(InventoryReviewRun).where(
            InventoryReviewRun.household_id == household_id,
            InventoryReviewRun.request_id == payload.request_id,
        )
    )
    if existing is not None:
        if existing.request_fingerprint != request_fingerprint:
            raise ApiError(
                409,
                "review_request_reused",
                "That review request id was used for a different scope.",
            )
        return _run_out(existing)
    scope = scope_override or _load_scope(
        db,
        household_id,
        payload,
        max_items=max_items,
        prioritize_since=prioritize_since,
        scan_offset=scan_offset,
    )
    run = InventoryReviewRun(
        household_id=household_id,
        request_id=payload.request_id,
        request_fingerprint=request_fingerprint,
        trigger_type=trigger_type,
        schedule_id=schedule_id,
        scope_type=payload.scope_type,
        scope_id=scope.scope_id,
        scope_label=scope.label,
        include_ai=payload.include_ai,
        total_item_count=scope.total_count,
        item_count_scanned=len(scope.items),
        created_by_user_id=actor_user_id,
    )
    db.add(run)
    db.flush()
    targets = {item.id for item in scope.items}
    comparisons = comparison_scope or scope
    candidates = (
        [
            *[c for c in _category_candidates(comparisons) if c.item_id in targets],
            *[c for c in _name_candidates(comparisons) if c.item_id in targets],
            *_duplicate_candidates(comparisons, targets),
            *_advisory_candidates(
                scope,
                db,
                household_id,
                limit=None if scope_override is not None else MAX_ADVISORY_SUGGESTIONS,
            ),
        ]
        if local_checks
        else []
    )
    existing_targets = {c.item_id for c in candidates if c.type == "category"}
    eligible_ids = [
        str(item.id)
        for item in scope.items
        if (payload.review_again or item.category_id is None or not item.tags)
        and item.id not in existing_targets
    ]
    eligible_count = len(eligible_ids)
    run.progress_json = {"ai_eligible_ids": eligible_ids}
    ai_meta: dict[str, Any] = {}
    ai_error = None
    ai_partial = None
    ai_used = False
    if payload.include_ai:
        if not allow_ai:
            ai_error = "Only the household owner can run the optional AI review pass."
        elif ai_skip_note:
            ai_error = ai_skip_note
            status = ai.status_for(db, household_id, AiTask.ASSISTANT.value, probe=False)
            ai_meta = {
                "provider": status.provider_label or status.provider,
                "model": status.model,
                "item_count": 0,
            }
        else:
            already_targeted = {
                candidate.item_id
                for candidate in candidates
                if candidate.type == "category" and candidate.item_id
            }
            ai_candidates, ai_meta, ai_partial, ai_error = _ai_organisation_candidates(
                db,
                household_id,
                scope,
                already_targeted,
                review_again=payload.review_again,
                ai_inference=ai_inference,
                context_conditions=context_conditions,
                # Scheduled consent covers the reviewed items and the household
                # taxonomy. A scheduled request stays as it was: no scope context.
                include_scope_context=trigger_type != "scheduled",
            )
            ai_used = bool(ai_meta.get("attempted"))
            candidates.extend(ai_candidates)
    elif ai_skip_note:
        ai_error = ai_skip_note
    partial_reason = ai_partial
    if len(scope.items) < scope.total_count:
        reason = f"Reviewed {len(scope.items)} of {scope.total_count} items in this bounded scan."
        partial_reason = f"{partial_reason} {reason}".strip() if partial_reason else reason
    run.partial_reason = partial_reason
    run.ai_error = ai_error
    run.ai_used = ai_used
    run.ai_item_count = int(ai_meta.get("item_count", 0))
    run.ai_eligible_count = eligible_count
    run.ai_reviewed_count = int(ai_meta.get("reviewed_count", 0))
    run.ai_reused_count = len(ai_meta.get("reused_ids", []))
    successful_inputs = ai_meta.get("reviewed_inputs", {})
    coverage.remember(db, household_id, run.id, successful_inputs)
    ai_outcomes: dict[str, dict[str, Any]] = dict(ai_meta.get("outcomes", {}))
    for item_id in ai_meta.get("reused_ids", []):
        ai_outcomes.setdefault(item_id, {"result": "unchanged_since_last_analysis"})
    for item in scope.items:
        if payload.include_ai and item.id in existing_targets:
            ai_outcomes.setdefault(str(item.id), {"result": "local_category_suggestion"})
    run.progress_json = {
        **run.progress_json,
        "ai_successful_inputs": successful_inputs,
        "ai_unanswered_ids": ai_meta.get("unanswered_ids", []),
        "ai_diagnostics": ai_meta.get("diagnostics", []),
        "ai_eligible_ids": ai_meta.get("eligible_ids", eligible_ids),
    }
    run.ai_provider_label = ai_meta.get("provider")
    run.ai_model = ai_meta.get("model")

    existing_rows = list(
        db.scalars(
            select(InventoryReviewSuggestion)
            .where(
                InventoryReviewSuggestion.household_id == household_id,
                or_(
                    InventoryReviewSuggestion.item_id.in_(targets),
                    InventoryReviewSuggestion.secondary_item_id.in_(targets),
                ),
            )
            .order_by(InventoryReviewSuggestion.created_at.desc(), InventoryReviewSuggestion.id)
        ).all()
    )
    current_items = {item.id: item for item in scope.items}
    for row in existing_rows:
        if row.status != "pending" or row.source != "ai":
            continue
        if str(row.item_id) not in ai_meta.get("reused_ids", []):
            continue
        item = current_items.get(row.item_id)
        if item is None or row.evidence_json.get("review_input") != coverage.item_input(item):
            continue
        before = row.before_json
        if before.get("category_id") != (str(item.category_id) if item.category_id else None):
            continue
        if sorted(before.get("tag_ids", [])) != sorted(str(tag.id) for tag in item.tags):
            continue
        candidate = _stored_candidate(row)
        candidate.before = {**before, "item_updated_at": item.updated_at.isoformat()}
        candidate.evidence = {**row.evidence_json, "item": _item_evidence(item)}
        candidates.append(candidate)
    fingerprints: dict[str, _Candidate] = {}
    for candidate in candidates:
        fingerprints[_candidate_fingerprint(candidate)] = candidate
    existing_by_fingerprint: dict[str, list[InventoryReviewSuggestion]] = {}
    legacy_by_fingerprint: dict[str, list[InventoryReviewSuggestion]] = {}
    for row in existing_rows:
        stored = _stored_candidate(row)
        existing_by_fingerprint.setdefault(_candidate_fingerprint(stored), []).append(row)
        if row.source == "ai" and "review_input" not in row.evidence_json:
            # Older evidence omitted descriptions. Preserve its decisions conservatively.
            legacy_by_fingerprint.setdefault(
                _candidate_fingerprint(stored, include_description=False), []
            ).append(row)
    created = 0
    existing_count = 0
    suppressed = 0
    pending_fingerprints = []
    matched_rows = set()
    refreshed_stale = 0
    for fingerprint, candidate in fingerprints.items():
        prior_rows = existing_by_fingerprint.get(fingerprint, []) or legacy_by_fingerprint.get(
            _candidate_fingerprint(candidate, include_description=False), []
        )
        prior = min(
            prior_rows,
            key=lambda row: {"pending": 0, "accepted": 1, "dismissed": 2}.get(row.status, 3),
            default=None,
        )
        if prior is not None:
            if prior.status == "pending":
                if candidate.action_kind != "advisory" and (
                    prior.before_json.get("item_updated_at")
                    != (candidate.before or {}).get("item_updated_at")
                ):
                    prior.status = "stale"
                    prior.status_changed_at = datetime.now(UTC)
                    refreshed_stale += 1
                else:
                    existing_count += 1
                    pending_fingerprints.append(fingerprint)
                    matched_rows.add(prior.id)
                    _note_decision(ai_outcomes, candidate, "already_pending")
                    continue
            if prior.status == "accepted" or (
                prior.status == "dismissed" and not payload.reconsider_dismissed
            ):
                suppressed += 1
                _note_decision(ai_outcomes, candidate, f"previously_{prior.status}")
                continue
        _create_suggestion(db, household_id, run, candidate, fingerprint)
        pending_fingerprints.append(fingerprint)
        created += 1

    scanned_ids = [item.id for item in scope.items]
    pending_rows = list(
        db.scalars(
            select(InventoryReviewSuggestion).where(
                InventoryReviewSuggestion.household_id == household_id,
                InventoryReviewSuggestion.status == "pending",
                InventoryReviewSuggestion.item_id.in_(scanned_ids),
            )
        ).all()
    )
    stale = refreshed_stale
    for row in pending_rows:
        if row.status != "pending":
            continue
        if row.id in matched_rows:
            continue
        if (
            row.source == "ai"
            and (
                ai_error
                or not payload.include_ai
                # No answer is not a withdrawal: the earlier proposal stays until a real one.
                or str(row.item_id) in ai_meta.get("unanswered_ids", [])
            )
        ) or (row.source != "ai" and not local_checks):
            continue
        if row.source == "ai" and str(row.item_id) in ai_meta.get("reused_ids", []):
            existing_count += 1
            pending_fingerprints.append(row.fingerprint)
            continue
        if row.fingerprint in fingerprints:
            continue
        if row.type == "possible_duplicate":
            first = db.get(Item, row.item_id) if row.item_id else None
            second = db.get(Item, row.secondary_item_id) if row.secondary_item_id else None
            if first and second and not first.is_archived and not second.is_archived:
                serial_match = bool(_normalized(first.serial_number)) and (
                    _normalized(first.serial_number) == _normalized(second.serial_number)
                )
                identity_match = all(
                    _normalized(getattr(first, field)) == _normalized(getattr(second, field))
                    for field in ("name", "brand", "model")
                )
                # A bounded candidate list must not invalidate an unchanged pair.
                if serial_match or identity_match:
                    continue
        row.status = "stale"
        row.status_changed_at = datetime.now(UTC)
        stale += 1
    run.created_suggestion_count = created
    run.existing_suggestion_count = existing_count
    run.stale_suggestion_count = stale
    run.suppressed_suggestion_count = suppressed
    run.progress_json = {
        **run.progress_json,
        "pending_fingerprints": pending_fingerprints,
        "ai_outcomes": ai_outcomes,
    }
    run.status = "partial" if run.partial_reason or run.ai_error else "completed"
    run.completed_at = datetime.now(UTC)
    history.record_event(
        db,
        household_id,
        actor_user_id=actor_user_id,
        actor_name=actor_name,
        action=ActivityAction.INVENTORY_REVIEW_COMPLETED.value,
        entity_type="batch",
        entity_id=run.id,
        summary=(
            f"Inventory review {run.status} for {scope.label}: "
            f"{created} new suggestion(s), {existing_count} existing, "
            f"{stale} stale, {suppressed} previously resolved"
        ),
        details={
            "run_id": str(run.id),
            "scope_type": run.scope_type,
            "scope_id": str(run.scope_id) if run.scope_id else None,
            "scope_label": run.scope_label,
            "total_item_count": run.total_item_count,
            "item_count_scanned": run.item_count_scanned,
            "created_suggestion_count": created,
            "existing_suggestion_count": existing_count,
            "stale_suggestion_count": stale,
            "suppressed_suggestion_count": suppressed,
            "ai_used": run.ai_used,
            "ai_item_count": run.ai_item_count,
            "ai_error": run.ai_error,
            "partial_reason": run.partial_reason,
        },
    )
    db.flush()
    return _run_out(run)


def list_suggestions(
    db: Session,
    household_id: uuid.UUID,
    *,
    status: str | None,
    suggestion_type: str | None,
    scope_type: str | None,
    scope_id: uuid.UUID | None,
    q: str | None,
    limit: int,
    offset: int,
    item_ids: list[uuid.UUID] | None = None,
    review_run_id: uuid.UUID | None = None,
) -> ReviewSuggestionListOut:
    conditions = [InventoryReviewSuggestion.household_id == household_id]
    if status:
        conditions.append(InventoryReviewSuggestion.status == status)
    if suggestion_type:
        conditions.append(InventoryReviewSuggestion.type == suggestion_type)
    if scope_type:
        conditions.append(InventoryReviewSuggestion.scope_type == scope_type)
    if scope_id:
        conditions.append(InventoryReviewSuggestion.scope_id == scope_id)
    if item_ids:
        conditions.append(
            or_(
                InventoryReviewSuggestion.item_id.in_(item_ids),
                InventoryReviewSuggestion.secondary_item_id.in_(item_ids),
            )
        )
    if review_run_id:
        selected_run = db.scalar(
            select(InventoryReviewRun).where(
                InventoryReviewRun.id == review_run_id,
                InventoryReviewRun.household_id == household_id,
            )
        )
        if selected_run is None:
            raise ApiError(404, "review_run_not_found", "Review not found.")
        targets = [
            uuid.UUID(value) for value in (selected_run.progress_json or {}).get("snapshot_ids", [])
        ]
        conditions.append(
            or_(
                InventoryReviewSuggestion.item_id.in_(targets),
                InventoryReviewSuggestion.secondary_item_id.in_(targets),
            )
        )
    term = (q or "").strip()
    if term:
        search = f"%{term}%"
        conditions.append(
            or_(
                InventoryReviewSuggestion.title.ilike(search),
                InventoryReviewSuggestion.explanation.ilike(search),
            )
        )
    total = int(db.scalar(select(func.count(InventoryReviewSuggestion.id)).where(*conditions)) or 0)
    # Waiting proposals for the same category are listed together, at the place of the
    # best one. Every other row is a group of its own and keeps its place. An existing
    # category is known by its id, because two categories can have the same name; a kept
    # "Edit first" choice counts instead of the proposal. A proposal made by name belongs
    # to the category Apply would use: the root category with that name once it exists.
    # Only a category that does not exist yet is known by its name.
    after = InventoryReviewSuggestion.after_json
    kept_edit = InventoryReviewSuggestion.evidence_json["review_draft"]["category_id"].as_string()
    proposed_name = func.regexp_replace(
        func.trim(after["category_name"].as_string()), r"\s+", " ", "g"
    )
    existing_category = case(
        (
            InventoryReviewSuggestion.type == "category",
            func.coalesce(func.nullif(kept_edit, ""), after["category_id"].as_string()),
        ),
        else_=func.coalesce(
            func.nullif(after["category_id"].as_string(), ""),
            root_category_named(household_id, proposed_name)
            .with_only_columns(cast(Category.id, String))
            .scalar_subquery(),
        ),
    )
    new_category = func.lower(proposed_name)
    shared_category = func.coalesce(
        literal("id:").concat(func.nullif(existing_category, "")),
        literal("new:").concat(func.nullif(new_category, "")),
    )
    group = case(
        (
            and_(
                InventoryReviewSuggestion.status == "pending",
                InventoryReviewSuggestion.type.in_(("category", "organisation")),
                shared_category.is_not(None),
            ),
            shared_category,
        ),
        else_=cast(InventoryReviewSuggestion.id, String),
    )
    rows = list(
        db.scalars(
            select(InventoryReviewSuggestion)
            .where(*conditions)
            .order_by(
                case((InventoryReviewSuggestion.status == "pending", 0), else_=1),
                func.max(InventoryReviewSuggestion.priority).over(partition_by=group).desc(),
                func.max(InventoryReviewSuggestion.created_at).over(partition_by=group).desc(),
                group,
                InventoryReviewSuggestion.priority.desc(),
                InventoryReviewSuggestion.created_at.desc(),
                InventoryReviewSuggestion.id,
            )
            .limit(limit)
            .offset(offset)
        ).all()
    )
    status_counts = {
        str(status_value): int(count)
        for status_value, count in db.execute(
            select(InventoryReviewSuggestion.status, func.count())
            .where(InventoryReviewSuggestion.household_id == household_id)
            .group_by(InventoryReviewSuggestion.status)
        ).all()
    }
    type_counts = {
        str(type_value): int(count)
        for type_value, count in db.execute(
            select(InventoryReviewSuggestion.type, func.count())
            .where(InventoryReviewSuggestion.household_id == household_id)
            .group_by(InventoryReviewSuggestion.type)
        ).all()
    }
    return ReviewSuggestionListOut(
        items=[serialize_suggestion(db, row) for row in rows],
        total=total,
        pending_count=status_counts.get("pending", 0),
        status_counts=status_counts,
        type_counts=type_counts,
    )


def review_summary(db: Session, household_id: uuid.UUID) -> ReviewSummaryOut:
    status_counts = {
        str(status): int(count)
        for status, count in db.execute(
            select(InventoryReviewSuggestion.status, func.count())
            .where(InventoryReviewSuggestion.household_id == household_id)
            .group_by(InventoryReviewSuggestion.status)
        ).all()
    }
    type_counts = {
        str(type_value): int(count)
        for type_value, count in db.execute(
            select(InventoryReviewSuggestion.type, func.count())
            .where(InventoryReviewSuggestion.household_id == household_id)
            .group_by(InventoryReviewSuggestion.type)
        ).all()
    }
    last_run = db.scalar(
        select(InventoryReviewRun)
        .where(InventoryReviewRun.household_id == household_id)
        .where(InventoryReviewRun.progress_json["parent_id"].as_string().is_(None))
        .order_by(InventoryReviewRun.created_at.desc())
        .limit(1)
    )
    from ..inventory_review_schedule import schedule_summary

    return ReviewSummaryOut(
        pending_count=status_counts.get("pending", 0),
        status_counts=status_counts,
        type_counts=type_counts,
        last_run=_run_out(last_run) if last_run else None,
        unfinished_runs=[
            _run_out(run)
            for run in db.scalars(
                select(InventoryReviewRun)
                .where(
                    InventoryReviewRun.household_id == household_id,
                    InventoryReviewRun.progress_json["state"]
                    .as_string()
                    .in_(["paused", "cancelled"]),
                )
                .order_by(InventoryReviewRun.created_at.desc())
            )
        ],
        schedule=schedule_summary(db, household_id),
    )


def scope_items(
    db: Session, household_id: uuid.UUID, item_ids: list[uuid.UUID]
) -> ReviewScopeItemsOut:
    if len(item_ids) > 100:
        raise ApiError(422, "review_scope_too_large", "Select at most 100 items.")
    items = list(
        db.scalars(
            select(Item)
            .options(*item_load_options())
            .where(Item.household_id == household_id, Item.id.in_(item_ids))
            .order_by(func.lower(Item.name))
        ).all()
    )
    if len(items) != len(set(item_ids)):
        raise ApiError(
            404, "review_items_unavailable", "One or more selected items are unavailable."
        )
    loans = lending.loan_quantities_for_items(db, household_id, [item.id for item in items])
    return ReviewScopeItemsOut(
        items=[
            item_summary(item, on_loan_quantity=loans.get(item.id, 0)).model_dump(mode="json")
            for item in items
        ]
    )


__all__ = [
    "accept_suggestion",
    "bulk_accept",
    "dismiss_suggestion",
    "list_suggestions",
    "review_summary",
    "run_review",
    "save_suggestion_draft",
    "scope_items",
    "serialize_suggestion",
    "undo_suggestion",
]
