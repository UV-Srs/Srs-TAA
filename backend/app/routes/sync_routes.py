from datetime import datetime
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from backend.app.database import get_db
from backend.app.models import (
    User, InspectionBatch, BatchCellResponse, TemplateControlItem, InspectionDecision
)
from backend.app.schemas import OfflineSyncPayload
from backend.app.auth import require_operator
from backend.app.audit import log_audit
from backend.app import quota, lot_claim

router = APIRouter(prefix="/api/sync", tags=["Offline Wi-Fi Sync"])

@router.post("/offline-queue")
def sync_offline_queue(
    payload: OfflineSyncPayload,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_operator)
):
    """
    FR-041A: Batch-processes queued IndexedDB cell edits, photos, and decisions
    after factory Wi-Fi reconnects, using idempotency keys.
    """
    processed_count = 0
    duplicate_count = 0

    # Daily lot quota: edits for a lot this operator already opened (even on an earlier day) always sync.
    # An edit for a lot they never opened takes a slot, or is skipped when none are left.
    action = quota.action_for(current_user)
    lot_ok = {}
    refused_lots = set()
    in_progress_lots = set()

    def allowed(batch_id) -> bool:
        if batch_id is None:
            return True
        if batch_id not in lot_ok:
            lot = db.query(InspectionBatch).filter(InspectionBatch.batch_id == batch_id).first()
            if lot is None:
                lot_ok[batch_id] = True
            elif lot_claim.holder_of(db, lot, current_user) is not None:
                # Another operator has this sheet in progress: their edits are not applied.
                lot_ok[batch_id] = False
                in_progress_lots.add(lot.lot_number or str(batch_id))
            elif action is None:
                lot_ok[batch_id] = True
            else:
                lot_ok[batch_id] = quota.try_consume(db, current_user, action, lot)
                if not lot_ok[batch_id]:
                    refused_lots.add(lot.lot_number or str(batch_id))
        return lot_ok[batch_id]

    for m in payload.mutations:
        if not allowed(m.batch_id):
            continue
        # Check idempotency key
        if m.client_mutation_id:
            exists = db.query(BatchCellResponse).filter(
                BatchCellResponse.client_mutation_id == m.client_mutation_id
            ).first()
            if exists:
                duplicate_count += 1
                continue

        # Look up item specification for numeric validation
        item = db.query(TemplateControlItem).filter(TemplateControlItem.item_id == m.item_id).first()
        if not item or (item.editable_by_operator is False or item.assigned_role == "supervisor"):
            continue
        is_spec = True
        if item and item.row_mode == "NUMERIC_SAMPLE" and m.cell_value:
            try:
                num = float(m.cell_value)
                if item.min_val is not None and num < item.min_val:
                    is_spec = False
                if item.max_val is not None and num > item.max_val:
                    is_spec = False
            except ValueError:
                is_spec = False
        elif m.cell_value and str(m.cell_value).strip().lower() in ("fail", "false"):
            # Pass/fail and tick-box results: a "Fail" is out of spec (matches PATCH /cell)
            is_spec = False

        # Auto-progress to IN_PROGRESS on the first synced result (matches PATCH /cell)
        target_batch = db.query(InspectionBatch).filter(InspectionBatch.batch_id == m.batch_id).first()
        if target_batch and target_batch.status in ["CREATED_PENDING_OPERATOR", "pending"]:
            target_batch.status = "OPERATOR_IN_PROGRESS"
            lot_claim.claim(target_batch, current_user)
        if target_batch and current_user.role == "operator" and target_batch.prepared_by is None:
            target_batch.prepared_by = current_user.user_id

        # Upsert cell response
        resp = db.query(BatchCellResponse).filter(
            BatchCellResponse.batch_id == m.batch_id,
            BatchCellResponse.item_id == m.item_id,
            BatchCellResponse.column_key == str(m.column_key)
        ).first()

        if resp:
            resp.cell_value = m.cell_value
            resp.is_within_spec = is_spec
            if m.checker_initials:
                resp.checker_initials = m.checker_initials
            resp.client_mutation_id = m.client_mutation_id
            resp.entered_by = current_user.user_id
            resp.updated_at = datetime.utcnow()
        else:
            resp = BatchCellResponse(
                batch_id=m.batch_id,
                item_id=m.item_id,
                column_key=str(m.column_key),
                cell_value=m.cell_value,
                is_within_spec=is_spec,
                checker_initials=m.checker_initials,
                client_mutation_id=m.client_mutation_id,
                entered_by=current_user.user_id
            )
            db.add(resp)

        processed_count += 1

    # Process any queued decisions if present
    decisions_processed = 0
    if payload.decisions:
        for d in payload.decisions:
            batch_id = d.get("batch_id")
            dec_type = d.get("decision", "").upper()
            batch = db.query(InspectionBatch).filter(InspectionBatch.batch_id == batch_id).first()
            if batch and not allowed(batch_id):
                continue
            if batch and not batch.operator_submitted_at:
                now = datetime.utcnow()
                batch.operator_submitted_at = now
                batch.prepared_by = current_user.user_id
                batch.status = "OPERATOR_APPROVED" if dec_type == "APPROVE" else "OPERATOR_REJECTED"
                
                rec = InspectionDecision(
                    batch_id=batch_id,
                    decided_by=current_user.user_id,
                    role="operator",
                    decision=dec_type,
                    rejected_item_ids=d.get("rejected_item_ids", []),
                    remarks=d.get("remarks"),
                    decided_at=now
                )
                db.add(rec)
                decisions_processed += 1

    db.commit()

    if refused_lots:
        log_audit(db=db, user_id=current_user.user_id, role=current_user.role, action_type="QUOTA_EXCEEDED",
                  details={"source": "offline-sync", "action": action, "lots_skipped": sorted(refused_lots)})

    return {
        "success": True,
        "processed_mutations": processed_count,
        "duplicate_mutations": duplicate_count,
        "decisions_processed": decisions_processed,
        # Lots whose offline edits were not saved because the user is over their daily lot limit.
        "quota_refused_lots": sorted(refused_lots),
        # Lots another operator has in progress: their offline edits were not applied.
        "in_progress_lots": sorted(in_progress_lots),
        "synced_at": datetime.utcnow().isoformat()
    }
