"""Optional proposals from persisted local results; never applies inventory changes."""

import hashlib
import json
import logging
import time
import uuid
from dataclasses import asdict
from datetime import UTC, datetime, timedelta

from pydantic import TypeAdapter
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..api.errors import ApiError
from ..db import SessionLocal
from ..domain import AiTask, DocumentType, ImportStatus
from ..jobs import enqueue
from ..models import Document, ImportBatch, ImportEntry, ImportSourceFile, Job
from ..schemas.extraction import LineMatch
from ..schemas.imports import ImportEnhancementEntry, ProposedItem
from . import ai
from .ai_runtime import AiRuntimeConfig
from .import_row_drafts import carry_draft_over, public_proposed, source_proposed

TASK = "ai.enrich"
DOCUMENT_AI_QUEUE = "ai-documents"
# A manual is the assistant's to interpret. Its ordinary enhancement waits for that.
ASSISTANT_FIRST = "assistant_first"
logger = logging.getLogger("housetory.enrichment")


def fingerprint(value) -> str:
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, default=str, separators=(",", ":")).encode()
    ).hexdigest()


def source_version(db: Session, source: Document | ImportBatch) -> str:
    if isinstance(source, Document):
        metadata = source.extracted_metadata or {}
        return fingerprint(
            {
                # Generation one retains the fingerprint of pre-generation proposals.
                **(
                    {"generation": source.source_generation} if source.source_generation > 1 else {}
                ),
                "text": source.extracted_text,
                "base": metadata.get("extraction"),
                "applied": metadata.get("extraction_applied"),
                "merchant": source.merchant,
                "date": source.document_date,
            }
        )
    entries = db.scalars(
        select(ImportEntry).where(ImportEntry.batch_id == source.id).order_by(ImportEntry.id)
    ).all()
    return fingerprint(
        {
            "status": source.status,
            "context": {
                k: v
                for k, v in (source.metadata_json or {}).items()
                if k.startswith("context_") or k in {"context", "hierarchy", "product_url"}
            },
            "entries": [
                {
                    "id": entry.id,
                    # A correction that is only kept for a waiting row is not part of
                    # the source: the row counts as it was read.
                    "proposed": source_proposed(entry.proposed),
                    "status": entry.status,
                    "parent": entry.parent_entry_id,
                    "type": entry.entity_type,
                    "identifier": entry.legacy_identifier,
                }
                for entry in entries
            ],
        }
    )


def _metadata(source: Document | ImportBatch) -> dict:
    return dict(
        (source.extracted_metadata if isinstance(source, Document) else source.metadata_json) or {}
    )


def _write(source: Document | ImportBatch, state: dict) -> None:
    metadata = _metadata(source)
    metadata["enhancement"] = state
    if isinstance(source, Document):
        source.extracted_metadata = metadata
    else:
        source.metadata_json = metadata


def _is_primary_capture(source: Document | ImportBatch) -> bool:
    return (
        isinstance(source, ImportBatch)
        and bool((source.metadata_json or {}).get("assistant_capture"))
        and source.status == ImportStatus.PROCESSING.value
    )


def _primary_capture_fallback(
    db: Session,
    batch: ImportBatch,
    state: dict,
    *,
    reason: str,
    message: str,
    status: str,
) -> dict:
    batch.status = ImportStatus.REVIEW.value
    batch.completed_at = None
    metadata = _metadata(batch)
    metadata.update(
        ai_used=False,
        ai_error=message,
        progress={
            "stage": "review",
            "message": "Review the deterministic item description fallback",
        },
    )
    warning = {"type": "ai_fallback", "message": message}
    warnings = batch.warnings or []
    if warning not in warnings:
        batch.warnings = [*warnings, warning]
    snapshot = metadata.get("_enhancement_snapshot")
    if snapshot:
        metadata["_enhancement_snapshot"] = {
            **snapshot,
            "version": source_version(db, batch),
        }
    state = {
        **state,
        "status": status,
        "reason": reason,
        "ai_succeeded": False,
        "error": message,
    }
    metadata["enhancement"] = state
    batch.metadata_json = metadata
    return state


def recover_interrupted_primary_capture(db: Session, batch: ImportBatch) -> bool:
    if not _is_primary_capture(batch):
        return False
    metadata = _metadata(batch)
    state = metadata.get("enhancement") or {}
    if state.get("status") not in {"queued", "running"}:
        return False
    try:
        job_id = uuid.UUID(str(state["job_id"])) if state.get("job_id") else None
    except (TypeError, ValueError):
        job_id = None
    job = db.get(Job, job_id) if job_id is not None else None
    now = datetime.now(UTC)
    deadline_at = job.payload.get("deadline_at") if job is not None else None
    expired = False
    if deadline_at:
        try:
            deadline = datetime.fromisoformat(deadline_at)
            if deadline.tzinfo is None:
                deadline = deadline.replace(tzinfo=UTC)
            expired = deadline.astimezone(UTC) <= now
        except (TypeError, ValueError):
            expired = True
    interrupted = job is None or job.status in {"failed", "cancelled", "succeeded"}
    if not expired and not interrupted:
        return False
    reason = "deadline_exceeded" if expired else "worker_interrupted"
    message = (
        "AI extraction expired; deterministic proposals are ready to review or retry."
        if expired
        else "AI extraction was interrupted; deterministic proposals are ready to review or retry."
    )
    _primary_capture_fallback(
        db,
        batch,
        state,
        reason=reason,
        message=message,
        status="failed",
    )
    if job is not None and job.status == "queued":
        job.status = "cancelled"
        job.finished_at = now
    db.commit()
    return True


def _task(source: Document | ImportBatch) -> str:
    return AiTask.DOCUMENTS.value if isinstance(source, Document) else AiTask.IMPORTS.value


def enhancement_state(
    db: Session,
    source: Document | ImportBatch,
    *,
    document_matches: list[LineMatch] | None = None,
) -> dict | None:
    state = _metadata(source).get("enhancement")
    if (
        state
        and state.get("status") == "ready"
        and state.get("version") != source_version(db, source)
    ):
        return {**state, "status": "skipped", "reason": "source_changed"}
    if (
        isinstance(source, Document)
        and state
        and state.get("status") == "ready"
        and state.get("proposal")
    ):
        from .document_refinement import refinement_has_changes

        if not refinement_has_changes(db, source, state["proposal"], matches=document_matches):
            return {**state, "status": "skipped", "reason": "no_changes", "proposal": None}
    if (
        isinstance(source, ImportBatch)
        and _is_primary_capture(source)
        and recover_interrupted_primary_capture(db, source)
    ):
        return _metadata(source).get("enhancement")
    if not state or state.get("status") not in {"queued", "running"}:
        return state
    job = db.get(Job, uuid.UUID(state["job_id"]))
    if job is None or job.status in {"failed", "cancelled"}:
        return {
            **state,
            "status": "failed",
            "reason": "worker_interrupted",
            "error": "AI enhancement was interrupted. Local results are unchanged; retry AI only.",
        }
    return state


def _lock_source(db: Session, source: Document | ImportBatch):
    model = type(source)
    locked = db.scalar(
        select(model)
        .where(model.id == source.id, model.household_id == source.household_id)
        .with_for_update()
        .execution_options(populate_existing=True),
    )
    if locked is None:
        raise ApiError(404, "source_not_found", "The source no longer exists.")
    return locked


def cancel_enhancement(db: Session, source: Document | ImportBatch) -> None:
    source = _lock_source(db, source)
    state = _metadata(source).get("enhancement") or {}
    if state.get("status") not in {"queued", "running", "ready"}:
        raise ApiError(409, "enhancement_not_active", "No active suggestions to cancel.")
    if isinstance(source, Document):
        processing = _metadata(source).get("processing") or {}
        if processing.get("stage") in {"waiting", "reading", "interpreting"}:
            from .document_processing import cancel_processing

            cancel_processing(db, source)
            return
    if isinstance(source, Document):
        _write(source, {**state, "status": "skipped", "reason": "cancelled"})
        metadata = _metadata(source)
        refinements = dict(metadata.get("extraction_refinements") or {})
        before = set(state.get("refinement_versions_before") or [])
        remove = set(refinements) - before
        if not before:
            remove = {
                version
                for version, refinement in refinements.items()
                if refinement.get("source_version") == state.get("version")
            }
        for version in remove:
            refinements.pop(version, None)
        if refinements:
            metadata["extraction_refinements"] = refinements
        else:
            metadata.pop("extraction_refinements", None)
        if remove:
            invalidated = list(metadata.get("cancelled_refinement_versions") or [])
            metadata["cancelled_refinement_versions"] = list(
                dict.fromkeys([*invalidated, *sorted(remove)])
            )[-50:]
        source.extracted_metadata = metadata
    elif _is_primary_capture(source):
        _primary_capture_fallback(
            db,
            source,
            state,
            reason="cancelled",
            message=(
                "AI extraction was cancelled; deterministic proposals are ready to review or retry."
            ),
            status="skipped",
        )
    else:
        _write(source, {**state, "status": "skipped", "reason": "cancelled"})
    job = db.get(Job, uuid.UUID(state["job_id"])) if state.get("job_id") else None
    if job is not None and job.status == "queued":
        job.status = "cancelled"
        job.finished_at = datetime.now(UTC)
    db.commit()


def schedule_enhancement(
    db: Session,
    source: Document | ImportBatch,
    *,
    kind: str,
    inputs: dict | None = None,
    actor_user_id: uuid.UUID | None = None,
    operation: str = "interpret",
) -> None:
    if isinstance(source, ImportBatch) and inputs is not None:
        source.metadata_json = {
            **_metadata(source),
            "_enhancement_snapshot": {
                "version": source_version(db, source),
                "inputs": inputs,
            },
        }
    config = ai.config_for(db, source.household_id, _task(source))
    state = {
        "status": "off",
        "reason": (
            "consent_required"
            if config.mode == "cloud" and not config.cloud_consent
            else "disabled"
            if not config.enabled
            else "not_configured"
        ),
        "provider": config.provider,
        "model": config.model,
        "ai_attempted": False,
        "ai_succeeded": False,
    }
    processing = _metadata(source).get("processing") if isinstance(source, Document) else None
    deadline_at = None
    if isinstance(source, ImportBatch) and (source.metadata_json or {}).get("assistant_capture"):
        timeout = ai._settings().ai_timeout_seconds
        deadline_at = (datetime.now(UTC) + timedelta(seconds=max(180, timeout + 60))).isoformat()
    if isinstance(source, Document):
        state["operation"] = operation
        state["refinement_versions_before"] = list(
            (_metadata(source).get("extraction_refinements") or {}).keys()
        )
    if config.configured:
        if config.mode == "cloud" and not config.cloud_consent:
            state["reason"] = "consent_required"
        else:
            version = source_version(db, source)
            job = enqueue(
                db,
                TASK,
                {},
                queue=(
                    DOCUMENT_AI_QUEUE
                    if isinstance(source, Document)
                    and (processing or {}).get("mode") != "background"
                    else "ai"
                ),
                commit=False,
                max_attempts=1,
            )
            db.flush()
            job.payload = {
                "kind": kind,
                "source_id": str(source.id),
                "household_id": str(source.household_id),
                "version": version,
                "config": fingerprint(asdict(config)),
                "inputs": inputs or {},
                "job_id": str(job.id),
                "deadline_at": deadline_at,
            }
            if isinstance(source, Document) and processing:
                job.payload.update(
                    household_id=str(source.household_id),
                    actor_user_id=str(actor_user_id) if actor_user_id else None,
                    correlation_id=processing.get("correlation_id"),
                    deadline_at=processing.get("deadline_at"),
                    mode=processing.get("mode", "interactive"),
                    source_generation=processing.get("source_generation"),
                    operation=operation,
                )
            state.update(status="queued", reason=None, version=version, job_id=str(job.id))
    _write(source, state)


def schedule_after_reading(
    db: Session, document: Document, *, actor_user_id: uuid.UUID | None = None
) -> None:
    """Enhancement of a document whose text was just read.

    A manual goes to the assistant first, when one is set up: its pages are read and
    mapped with the assistant's model, and nothing else asks a model about it meanwhile.
    The ordinary enhancement runs for a manual only when that fails
    (``enhance_after_assistant``). Without an assistant, and for every other document,
    the ordinary enhancement is scheduled at once, as before.
    """
    if document.document_type == DocumentType.MANUAL.value:
        from .document_pages import assistant_configured

        if assistant_configured(db, document.household_id):
            _write(
                document,
                {
                    "status": "skipped",
                    "reason": ASSISTANT_FIRST,
                    "ai_attempted": False,
                    "ai_succeeded": False,
                },
            )
            return
    schedule_enhancement(db, document, kind="document", actor_user_id=actor_user_id)


def enhance_after_assistant(db: Session, document: Document) -> bool:
    """Run the ordinary enhancement of a manual that the assistant could not read or map.

    True when it was queued. It starts a fresh processing attempt, like a retry does,
    because the time limit of the first attempt has passed by now. Nothing is committed.
    """
    state = _metadata(document).get("enhancement") or {}
    if state.get("status") != "skipped" or state.get("reason") != ASSISTANT_FIRST:
        return False
    from .document_processing import initialize_processing, update_processing

    previous = _metadata(document).get("processing") or {}
    if previous:
        current = initialize_processing(document, page_count=previous.get("page_count"))
        timings = dict(current["timings"])
        for key in ("upload_ms", "local_preprocess_ms", "local_queue_ms", "local_processing_ms"):
            timings[key] = (previous.get("timings") or {}).get(key)
        update_processing(document, timings=timings)
    schedule_enhancement(db, document, kind="document")
    queued = (_metadata(document).get("enhancement") or {}).get("status") == "queued"
    if previous and queued:
        update_processing(document, stage="interpreting", reason=None, can_retry=False)
    elif previous:
        # Nothing runs after all: the outcome of the first attempt stands.
        metadata = _metadata(document)
        metadata["processing"] = previous
        document.extracted_metadata = metadata
    return queued


def retry_enhancement(
    db: Session,
    source: Document | ImportBatch,
    *,
    actor_user_id: uuid.UUID | None = None,
) -> None:
    source = _lock_source(db, source)
    state = enhancement_state(db, source) or {}
    if state.get("status") in {"queued", "running", "accepted"}:
        raise ApiError(409, "enhancement_not_retryable", "This enhancement cannot be retried yet.")
    inputs = None
    if isinstance(source, ImportBatch):
        if source.status != "review":
            raise ApiError(409, "import_not_reviewable", "Only unapplied imports can be enhanced.")
        snapshot = _metadata(source).get("_enhancement_snapshot")
        if snapshot is None:
            raise ApiError(
                409,
                "enhancement_source_unavailable",
                "This older import has no saved enhancement snapshot. "
                "Local review remains available.",
            )
        if source_version(db, source) != snapshot["version"]:
            raise ApiError(409, "enhancement_stale", "The import changed. Keep the current review.")
        inputs = dict(snapshot["inputs"])
        if (source.metadata_json or {}).get("assistant_capture"):
            inputs["entry_ids"] = [
                str(entry.id)
                for entry in db.scalars(
                    select(ImportEntry)
                    .where(ImportEntry.batch_id == source.id)
                    .order_by(ImportEntry.position)
                ).all()
            ]
            inputs["primary_extraction"] = True
    from .capture_reviews import reset_review_dismissal

    reset_review_dismissal(source)
    if isinstance(source, ImportBatch):
        source.metadata_json = {**_metadata(source), "processing_attempt": uuid.uuid4().hex}
    schedule_enhancement(
        db,
        source,
        kind="document" if isinstance(source, Document) else "import",
        inputs=inputs,
        actor_user_id=actor_user_id,
    )
    db.commit()


def _load(db: Session, payload: dict, *, lock: bool = False):
    model = Document if payload["kind"] == "document" else ImportBatch
    query = (
        select(model)
        .where(
            model.id == uuid.UUID(payload["source_id"]),
            model.household_id == uuid.UUID(payload["household_id"]),
        )
        .execution_options(populate_existing=True)
    )
    return db.scalar(query.with_for_update() if lock else query)


def _guard(db: Session, source, payload: dict) -> str | None:
    if isinstance(source, Document) and payload.get("correlation_id"):
        processing = _metadata(source).get("processing") or {}
        if (
            processing.get("correlation_id") != payload["correlation_id"]
            or processing.get("stage") == "cancelled"
        ):
            return "superseded"
    if (
        isinstance(source, Document)
        and payload.get("source_generation") is not None
        and source.source_generation != payload["source_generation"]
    ):
        return "source_changed"
    if source_version(db, source) != payload["version"]:
        return "source_changed"
    config = ai.config_for(db, source.household_id, _task(source))
    if fingerprint(asdict(config)) != payload["config"]:
        return "configuration_changed"
    if not config.configured or (config.mode == "cloud" and not config.cloud_consent):
        return "consent_or_configuration_required"
    return None


def _import_proposals(db: Session, batch: ImportBatch, inputs: dict, config: AiRuntimeConfig):
    from .import_hierarchy import HierarchyResult
    from .import_matching import build_index, to_proposed_item
    from .import_parse import ProposalDraft
    from .import_pipeline.ai_enrichment import _apply_ai_enhancement, _apply_ai_hierarchy
    from .import_pipeline.apply import _apply_context_destination, _context_property
    from .import_types import ParsedDocument, SourceBundle

    ids = inputs["entry_ids"]
    entries = {
        str(entry.id): entry
        for entry in db.scalars(select(ImportEntry).where(ImportEntry.batch_id == batch.id))
    }
    index = build_index(db, batch.household_id, property_id=_context_property(db, batch).id)
    proposals = []
    if inputs.get("hierarchy") is not None:
        hierarchy = TypeAdapter(HierarchyResult).validate_python(inputs["hierarchy"])
        metadata = _apply_ai_hierarchy(db, batch.household_id, hierarchy, config=config)
        for entry_id, value in zip(ids, [*hierarchy.nodes, *hierarchy.items], strict=True):
            entry = entries[entry_id]
            proposed = ProposedItem.model_validate(source_proposed(entry.proposed))
            is_item = hasattr(value, "draft")
            proposed = proposed.model_copy(
                update={
                    "name": value.draft.name if is_item else value.name,
                    "quantity": value.draft.quantity if is_item else proposed.quantity,
                }
            )
            if not is_item:
                proposed.relationships = {
                    **proposed.relationships,
                    "container_type": value.container_type,
                }
            proposals.append(
                ImportEnhancementEntry(
                    entry_id=entry.id,
                    proposed=proposed,
                    entity_type=entry.entity_type if is_item else value.entity_type,
                    legacy_identifier=entry.legacy_identifier
                    if is_item
                    else value.legacy_identifier,
                )
            )
    else:
        primary_extraction = bool(inputs.get("primary_extraction"))
        drafts = (
            []
            if primary_extraction
            else TypeAdapter(list[ProposalDraft]).validate_python(inputs["drafts"])
        )
        files = {
            file.relative_path: file.id
            for file in db.scalars(
                select(ImportSourceFile).where(ImportSourceFile.batch_id == batch.id),
            )
        }
        bundle = SourceBundle(documents=[ParsedDocument(**item) for item in inputs["documents"]])
        drafts, metadata = _apply_ai_enhancement(
            db,
            batch.household_id,
            bundle,
            drafts,
            draft_keys=ids,
            # A product link alone is one item. In a conversation the user's own words
            # are in the source too and may name more.
            single_subject=bool((batch.metadata_json or {}).get("product_url"))
            and not primary_extraction,
            config=config,
            chunks=[(document.relative_path, document.text) for document in bundle.documents],
            primary_extraction=primary_extraction,
            conversation_interpretation=(batch.metadata_json or {})
            .get("context", {})
            .get("assistant_interpretation"),
            authorized_places=inputs.get("authorized_places"),
        )
        for position, draft in enumerate(drafts):
            proposed = to_proposed_item(draft, index)
            proposed = _apply_context_destination(db, batch, proposed)
            entry_id = ids[position] if position < len(ids) else None
            if entry_id is not None:
                original = ProposedItem.model_validate(
                    source_proposed(entries[entry_id].proposed)
                )
                if original.field_sources.get("purchase_date") == "explicit" and original.purchase:
                    if proposed.purchase:
                        proposed.purchase.purchase_date = original.purchase.purchase_date
                    else:
                        proposed.purchase = original.purchase
            proposals.append(
                ImportEnhancementEntry(
                    entry_id=entry_id,
                    proposed=proposed,
                    source_path=draft.source_path,
                    source_excerpt=draft.source_excerpt,
                    source_file_id=files.get(draft.source_file_path),
                )
            )
    if not (metadata.get("ai_used") or metadata.get("ai_consulted")):
        raise ai.AiUnavailable(
            metadata.get("ai_error") or "AI did not produce suggestions.",
            code=metadata.get("ai_reason") or "invalid_output",
        )
    changed = []
    for proposal in proposals:
        original = entries.get(str(proposal.entry_id)) if proposal.entry_id else None
        if original is not None:
            fields = proposal.proposed.model_dump(
                mode="json", exclude={"confidence", "field_sources"}
            )
            base = {
                key: value
                for key, value in source_proposed(original.proposed).items()
                if key not in {"confidence", "field_sources"}
            }
            if (
                fingerprint(fields) == fingerprint(base)
                and proposal.entity_type == original.entity_type
                and proposal.legacy_identifier == original.legacy_identifier
            ):
                continue
        changed.append(proposal.model_dump(mode="json"))
    return changed


def _document_match_proposal(db: Session, source: Document) -> dict:
    from ..schemas.extraction import ExtractionRefinementOut
    from .document_extraction import extraction_review
    from .document_matching import match_lines
    from .document_refinement import _match_inputs

    review = extraction_review(db, source)
    inputs = _match_inputs(review.fields, review.lines)
    household_id = source.household_id
    db.commit()
    matches, status, ai_used, warnings = match_lines(db, household_id, inputs, use_ai=True)
    if any(warning.startswith("AI ranking failed") for warning in warnings):
        raise ai.AiUnavailable(
            "Document ranking did not complete.",
            code=ai.last_request_error_code() or "invalid_output",
        )
    return ExtractionRefinementOut(
        document_id=review.document_id,
        base_version=review.version,
        version=review.version,
        source_artifact=review.source_artifact,
        generated_at=datetime.now(UTC),
        fields=review.fields,
        lines=review.lines,
        warnings=[*review.warnings, *warnings],
        financial_validation=review.financial_validation,
        matches=matches,
        ai_status=status,
        ai_used=ai_used,
    ).model_dump(mode="json")


def _publish_primary_import(db: Session, batch: ImportBatch, proposals: list[dict]) -> None:
    from .import_matching import find_duplicates

    parsed = [ImportEnhancementEntry.model_validate(item) for item in proposals]
    if not parsed or any(item.entity_type != "item" for item in parsed):
        raise ValueError("AI extraction did not return valid item proposals.")
    for entry in db.scalars(select(ImportEntry).where(ImportEntry.batch_id == batch.id)).all():
        db.delete(entry)
    db.flush()
    for position, proposal in enumerate(parsed):
        duplicates = find_duplicates(db, batch.household_id, proposal.proposed)
        db.add(
            ImportEntry(
                batch_id=batch.id,
                source_file_id=proposal.source_file_id,
                source_path=proposal.source_path,
                source_excerpt=proposal.source_excerpt,
                proposed=proposal.proposed.model_dump(mode="json"),
                field_sources=proposal.proposed.field_sources,
                confidence=proposal.proposed.confidence,
                duplicate_candidates=[
                    candidate.model_dump(mode="json") for candidate in duplicates
                ],
                entity_type="item",
                position=position,
            )
        )
    metadata = _metadata(batch)
    metadata.pop("enhancement", None)
    metadata.pop("_enhancement_snapshot", None)
    metadata.update(
        ai_used=True,
        ai_error=None,
        ignored_notes=[],
        progress={"stage": "review", "message": "AI item proposals are ready for review"},
    )
    batch.metadata_json = metadata
    batch.warnings = [
        warning
        for warning in batch.warnings
        if warning.get("type") not in {"no_entries", "ai_fallback"}
    ]
    batch.total_entries = len(parsed)
    batch.imported_entries = 0
    batch.skipped_entries = 0
    batch.failed_entries = 0
    batch.status = ImportStatus.REVIEW.value
    batch.completed_at = None


def run_enhancement(payload: dict) -> dict:
    started = time.monotonic()
    with SessionLocal() as db:
        source = _load(db, payload, lock=True)
        if source is None:
            return {"status": "skipped", "reason": "source_deleted"}
        state = _metadata(source).get("enhancement") or {}
        if state.get("job_id") != payload["job_id"] or state.get("status") != "queued":
            return {"status": "skipped", "reason": "superseded"}
        processing = _metadata(source).get("processing") if isinstance(source, Document) else None
        correlation_id = payload.get("correlation_id")
        if (
            isinstance(source, Document)
            and processing
            and correlation_id
            and processing.get("correlation_id") != correlation_id
        ):
            return {"status": "skipped", "reason": "superseded"}
        reason = _guard(db, source, payload)
        if reason:
            if _is_primary_capture(source):
                if reason == "source_changed":
                    message = (
                        "The capture changed; deterministic proposals are ready to review or retry."
                    )
                elif reason == "configuration_changed":
                    message = (
                        "AI settings changed; deterministic proposals are ready to review or retry."
                    )
                else:
                    message = (
                        "AI settings or household consent changed; deterministic proposals are "
                        "ready to review or retry."
                    )
                _primary_capture_fallback(
                    db,
                    source,
                    state,
                    reason=reason,
                    message=message,
                    status="skipped",
                )
            else:
                _write(source, {**state, "status": "skipped", "reason": reason})
            db.commit()
            return {"status": "skipped", "reason": reason}
        state = {**state, "status": "running", "reason": None}
        _write(source, state)
        config = ai.config_for(db, source.household_id, _task(source))
        if isinstance(source, Document) and processing:
            from .document_processing import update_processing

            timings = dict(processing.get("timings") or {})
            job = db.get(Job, uuid.UUID(payload["job_id"]))
            if job is not None:
                timings["ai_queue_ms"] = (
                    max(0, int((job.locked_at - job.created_at).total_seconds() * 1000))
                    if job.locked_at
                    else None
                )
            update_processing(
                source,
                correlation_id=correlation_id,
                stage="interpreting",
                reason=None,
                ai_started_at=datetime.now(UTC).isoformat(),
                timings=timings,
            )
        state["ai_attempted"] = True
        _write(source, state)
        db.commit()
        error = None
        result = None
        provider_ms = None
        validation_ms = None
        deadline_at = payload.get("deadline_at")
        remaining = None
        if deadline_at:
            try:
                deadline = datetime.fromisoformat(deadline_at)
                if deadline.tzinfo is None:
                    deadline = deadline.replace(tzinfo=UTC)
                remaining = (deadline.astimezone(UTC) - datetime.now(UTC)).total_seconds()
            except (TypeError, ValueError):
                remaining = 0
        if remaining is not None and remaining <= 0:
            error = "deadline_exceeded"
        try:
            if error is None:
                with ai.bounded_request_deadline(remaining or 90):
                    try:
                        if isinstance(source, Document):
                            if payload.get("operation", "interpret") == "matches":
                                result = _document_match_proposal(db, source)
                            else:
                                from .document_refinement import refine_extraction

                                result = refine_extraction(
                                    db,
                                    source.household_id,
                                    source,
                                    config=config,
                                    expected_job_id=payload["job_id"],
                                ).model_dump(mode="json")
                        else:
                            result = _import_proposals(db, source, payload["inputs"], config)
                    finally:
                        provider_ms = ai.last_request_duration_ms()
                        validation_ms = ai.last_validation_duration_ms()
        except ai.AiError as exc:
            error = exc.code
        except ApiError as exc:
            error = exc.__cause__.code if isinstance(exc.__cause__, ai.AiError) else exc.code
        except ValueError:
            error = "invalid_output"
        db.rollback()
        source = _load(db, payload, lock=True)
        if source is None:
            return {"status": "skipped", "reason": "source_deleted"}
        current = _metadata(source).get("enhancement") or {}
        if current.get("job_id") != payload["job_id"] or current.get("status") != "running":
            return {"status": "skipped", "reason": "superseded"}
        if isinstance(source, Document) and isinstance(result, dict):
            version = result.get("version")
            metadata = _metadata(source)
            invalidated_versions = set(metadata.get("cancelled_refinement_versions") or [])
            if version in invalidated_versions:
                refinements = dict(metadata.get("extraction_refinements") or {})
                refinements.pop(version, None)
                if refinements:
                    metadata["extraction_refinements"] = refinements
                else:
                    metadata.pop("extraction_refinements", None)
                source.extracted_metadata = metadata
                error = "refinement_version_invalidated"
                result = None
        reason = _guard(db, source, payload)
        primary_capture = _is_primary_capture(source)
        if primary_capture and reason:
            if reason == "source_changed":
                message = (
                    "The capture changed during extraction; deterministic proposals are ready "
                    "to review or retry."
                )
            elif reason == "configuration_changed":
                message = (
                    "AI settings changed during extraction; deterministic proposals are ready "
                    "to review or retry."
                )
            else:
                message = (
                    "AI settings or household consent changed; deterministic proposals are "
                    "ready to review or retry."
                )
            _primary_capture_fallback(
                db,
                source,
                current,
                reason=reason,
                message=message,
                status="skipped",
            )
            db.commit()
            return {"status": "skipped", "reason": reason}
        if primary_capture:
            if error is None and result:
                try:
                    _publish_primary_import(db, source, result)
                except ValueError:
                    error = "invalid_output"
                else:
                    db.commit()
                    logger.info(
                        "Primary assistant extraction provider=%s status=ready duration_ms=%d",
                        config.provider,
                        (time.monotonic() - started) * 1000,
                    )
                    return {"status": "ready", "reason": None}
            elif error is None:
                error = "no_items"
            _primary_capture_fallback(
                db,
                source,
                {**current, "ai_attempted": True},
                reason=error or "invalid_output",
                message=(
                    "AI extraction did not produce item proposals; deterministic proposals "
                    "are ready to review or retry."
                ),
                status="failed",
            )
            db.commit()
            return {"status": "failed", "reason": error}
        state = {
            **current,
            "status": "skipped" if reason else "failed" if error else "ready",
            "reason": reason or error,
            "ai_attempted": True,
            "ai_succeeded": result is not None,
            "error": (
                "AI suggestions could not be completed. Local results are unchanged."
                if error
                else None
            ),
        }
        if not reason and (
            result == []
            or (isinstance(source, Document) and result is not None and not result.get("ai_used"))
        ):
            if isinstance(source, Document):
                state["status"] = "skipped"
            state["reason"] = "no_changes"
        if (
            not reason
            and result is not None
            and (not isinstance(source, Document) or state["reason"] != "no_changes")
        ):
            state["proposal" if isinstance(source, Document) else "proposals"] = result
        _write(source, state)
        if isinstance(source, Document) and correlation_id:
            from .document_processing import update_processing

            processing = _metadata(source).get("processing") or {}
            timings = dict(processing.get("timings") or {})
            timings["provider_ms"] = provider_ms
            timings["validation_ms"] = validation_ms
            financial = (
                (result or {}).get("financial_validation") if isinstance(result, dict) else None
            ) or ((_metadata(source).get("extraction") or {}).get("financial_validation") or {})
            needs_attention = financial.get("status") in {
                "needs_attention",
                "insufficient_evidence",
            }
            terminal_stage = "needs_attention" if reason or error or needs_attention else "ready"
            reason_code = (
                reason
                or error
                or (
                    "financial_review_needed"
                    if needs_attention
                    else "no_changes"
                    if state["reason"] == "no_changes"
                    else None
                )
            )
            update_processing(
                source,
                correlation_id=correlation_id,
                stage=terminal_stage,
                reason=reason_code,
                can_retry=bool(error),
                timings=timings,
            )
        db.commit()
        logger.info(
            "Enhancement kind=%s provider=%s status=%s reason=%s duration_ms=%d",
            payload["kind"],
            config.provider,
            state["status"],
            state["reason"],
            (time.monotonic() - started) * 1000,
        )
        return {"status": state["status"], "reason": state["reason"]}


def accept_import_enhancement(db: Session, batch: ImportBatch) -> None:
    batch = db.scalar(
        select(ImportBatch)
        .where(
            ImportBatch.id == batch.id,
            ImportBatch.household_id == batch.household_id,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    state = _metadata(batch).get("enhancement") or {}
    if state.get("status") != "ready" or state.get("version") != source_version(db, batch):
        raise ApiError(409, "enhancement_stale", "These suggestions are no longer current.")
    entries = {
        entry.id: entry
        for entry in db.scalars(select(ImportEntry).where(ImportEntry.batch_id == batch.id))
    }
    position = max((entry.position for entry in entries.values()), default=-1) + 1
    total = len(entries)
    from .import_matching import find_duplicates

    for data in state.get("proposals") or []:
        proposal = ImportEnhancementEntry.model_validate(data)
        entry = entries.get(proposal.entry_id) if proposal.entry_id else None
        if entry is None:
            entry = ImportEntry(
                batch_id=batch.id,
                position=position,
                status="proposed",
                entity_type="item",
                proposed={},
                field_sources={},
                source_path=proposal.source_path,
                source_excerpt=proposal.source_excerpt,
                source_file_id=proposal.source_file_id,
            )
            db.add(entry)
            position += 1
            total += 1
        suggested = proposal.proposed.model_dump(mode="json")
        # A waiting row with a kept correction keeps it: the fields the person changed
        # keep the person's value, the rest take the suggestion, and the choices of the
        # row stay. A skipped or decided row is replaced as before.
        entry.proposed = (
            carry_draft_over(entry.proposed, suggested)
            if entry.status in {"proposed", "approved", "failed"}
            else suggested
        )
        entry.field_sources = proposal.proposed.field_sources
        entry.confidence = proposal.proposed.confidence
        entry.entity_type = proposal.entity_type
        entry.legacy_identifier = proposal.legacy_identifier
        entry.duplicate_candidates = [
            candidate.model_dump(mode="json")
            for candidate in find_duplicates(
                db,
                batch.household_id,
                ProposedItem.model_validate(public_proposed(entry.proposed)),
            )
        ]
    db.flush()
    batch.total_entries = total
    _write(batch, {**state, "status": "accepted"})
    db.commit()
