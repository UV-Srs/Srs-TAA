import os
import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional, List
from fastapi import APIRouter, Depends, HTTPException, Query, status, UploadFile, File, Form
from sqlalchemy import case, func, or_
from sqlalchemy.orm import Session, object_session

from backend.app.database import get_db
from backend.app.models import (
    User, SheetTemplate, TemplateControlItem, InspectionBatch,
    BatchCellResponse, InspectionDecision, InspectionAttachment, AuditLog
)
from backend.app.schemas import (
    InspectionBatchResponse, InspectionBatchDetail, CellResponseItem, AttachmentResponse,
    HoldReleaseRequest, OperatorLotsPage, LotStartRequest
)
from backend.app.auth import get_current_user, require_any_authenticated, ADMIN_ROLES
from backend.app.config import UPLOAD_DIR, MAX_UPLOAD_MB
from backend.app.upload_security import detect_image_type, sign_upload_url
from backend.app.notifications import check_overdue_holds, send_notification
from backend.app.audit import log_audit
from backend.app.live_sync import notify_live
from backend.app import quota, lot_claim, lot_start
from backend.app.supervisor_workspace import get_review, spot_check_progress
from backend.app.dashboard import IST

router = APIRouter(prefix="/api/batches", tags=["Batches & Cells"])

def bad_item_counts(db: Session, batch_ids: Optional[List[int]] = None) -> dict:
    """Items the operator marked bad, per lot: {batch_id: count}.

    The operator screen saves one cell per item and check (column_key = item number "1".."N").
    An item is bad when any of the operator's pass/fail checks on it is "Fail". The rule for which
    checks count matches is_visual / is_operator_item in supervisor_workspace.py. One query for all lots.
    """
    q = (
        db.query(BatchCellResponse.batch_id, BatchCellResponse.column_key)
        .join(TemplateControlItem, TemplateControlItem.item_id == BatchCellResponse.item_id)
        .join(InspectionBatch, InspectionBatch.batch_id == BatchCellResponse.batch_id)
        .add_columns(InspectionBatch.lot_quantity)
        .filter(
            or_(TemplateControlItem.row_mode == "SERIAL_TICKBOX",
                TemplateControlItem.html_input_type.in_(["checkbox", "pf"])),
            func.coalesce(TemplateControlItem.assigned_role, "operator").notin_(["supervisor", "admin"]),
            or_(TemplateControlItem.editable_by_operator.is_(None), TemplateControlItem.editable_by_operator.is_(True)),
            or_(TemplateControlItem.visible_to_operator.is_(None), TemplateControlItem.visible_to_operator.is_(True)),
            func.lower(func.trim(BatchCellResponse.cell_value)).in_(["fail", "false", "0"]),
        )
        .distinct()
    )
    if batch_ids is not None:
        q = q.filter(BatchCellResponse.batch_id.in_(batch_ids))
    counts: dict = {}
    for batch_id, col, qty in q.all():
        c = str(col).strip()
        if not c.isdigit():  # item numbers only, not lot-level columns like "val"
            continue
        if qty and int(c) > qty:  # stale mark from before the lot quantity was reduced
            continue
        counts[batch_id] = counts.get(batch_id, 0) + 1
    return counts


def format_batch_response(b: InspectionBatch, bad_count: Optional[int] = None) -> dict:
    now = datetime.utcnow()
    if bad_count is None:
        db = object_session(b)
        bad_count = bad_item_counts(db, [b.batch_id]).get(b.batch_id, 0) if db else 0
    is_overdue = bool(b.status == "ON_HOLD" and b.hold_due_at and b.hold_due_at <= now)

    decisions_list = []
    for d in b.decisions:
        decisions_list.append({
            "decision_id": d.decision_id,
            "round": d.round,
            "stage": d.stage,
            "decided_by": d.decided_by,
            "role": d.role,
            "decision": d.decision,
            "rejected_fields": d.rejected_fields,
            "rejected_item_ids": d.rejected_item_ids,
            "remarks": d.remarks,
            "decided_at": d.decided_at,
            "decided_by_name": d.user.full_name if d.user else (f"User #{d.decided_by}" if d.decided_by else None)
        })

    return {
        "batch_id": b.batch_id,
        "sheet_id": b.sheet_id,
        "lot_number": b.lot_number,
        "product_name": b.product_name or (b.template.part_name if b.template else None),
        "line_name": b.line_name or "Line 1",
        "lot_quantity": b.lot_quantity,
        "inspection_mode": b.inspection_mode,
        "round": b.round or 1,
        "status": b.status,
        "operator_decision": b.operator_decision,
        "operator_rejected_fields": b.operator_rejected_fields,
        "supervisor_reviews": b.supervisor_reviews or {},
        "hold_reason": b.hold_reason,
        "hold_note": b.hold_note,
        "hold_by": b.hold_by,
        "hold_at": b.hold_at,
        "hold_due_at": b.hold_due_at,
        "hold_alerted": b.hold_alerted,
        "is_overdue": is_overdue,
        "operator_submitted_at": b.operator_submitted_at,
        "supervisor_submitted_at": b.supervisor_submitted_at,
        "prepared_by": b.prepared_by,
        "checked_by": b.checked_by,
        "approved_by": b.approved_by,
        "operator_clearance": b.operator_clearance,
        "operator_clearance_note": b.operator_clearance_note,
        "bad_item_count": bad_count,
        "created_at": b.created_at,
        "updated_at": b.updated_at,
        "template": b.template,
        "decisions": decisions_list,
        "attachments": b.attachments,
        "prepared_user_name": b.prepared_user.full_name if b.prepared_user else None,
        "checked_user_name": b.checked_user.full_name if b.checked_user else None,
        "approved_user_name": b.approved_user.full_name if b.approved_user else None,
        "hold_user_name": b.hold_user.full_name if b.hold_user else None,
    }

@router.get("", response_model=List[InspectionBatchResponse])
def list_batches(
    db: Session = Depends(get_db),
    current_user: User = Depends(require_any_authenticated)
):
    check_overdue_holds(db)
    batches = db.query(InspectionBatch).order_by(InspectionBatch.created_at.desc()).all()
    bad = bad_item_counts(db)
    return [format_batch_response(b, bad.get(b.batch_id, 0)) for b in batches]

# Lots the operator still has to finish come first on their home screen.
OPERATOR_WAITING = ["CREATED_PENDING_OPERATOR", "OPERATOR_IN_PROGRESS", "pending", "op_progress"]


@router.get("/mine", response_model=OperatorLotsPage)
def list_my_lots(
    page: int = Query(1, ge=1),
    page_size: int = Query(25, ge=1, le=100),
    q: Optional[str] = Query(None, max_length=100, description="Barcode, part or line"),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_any_authenticated),
):
    """The operator home's "Your recent lots": only lots this user scanned (prepared_by), one page at a time.
    Unfinished lots first, then the most recently changed. `today` is the Today card (India time)."""
    check_overdue_holds(db)
    base = db.query(InspectionBatch).filter(InspectionBatch.prepared_by == current_user.user_id)

    # Today card: over all of this user's lots, not just the page.
    d = datetime.now(timezone.utc).astimezone(IST).date()
    start = datetime.combine(d, datetime.min.time(), tzinfo=IST).astimezone(timezone.utc).replace(tzinfo=None)
    done = base.filter(InspectionBatch.operator_submitted_at >= start,
                       InspectionBatch.operator_submitted_at < start + timedelta(days=1)).all()
    bad_today = bad_item_counts(db, [b.batch_id for b in done]) if done else {}
    today = {
        "lots": len(done),
        "items": sum(b.lot_quantity or 0 for b in done),
        "bad": sum(bad_today.get(b.batch_id, 0) for b in done),
        "total": base.count(),
    }

    query = base
    if q and q.strip():
        like = f"%{q.strip()}%"
        query = query.outerjoin(SheetTemplate, SheetTemplate.sheet_id == InspectionBatch.sheet_id).filter(or_(
            InspectionBatch.lot_number.ilike(like), InspectionBatch.product_name.ilike(like),
            SheetTemplate.part_name.ilike(like), InspectionBatch.line_name.ilike(like),
        ))
    total = query.count()
    waiting_first = case((InspectionBatch.status.in_(OPERATOR_WAITING), 0), else_=1)
    rows = (
        query.order_by(waiting_first, func.coalesce(InspectionBatch.updated_at, InspectionBatch.created_at).desc(),
                       InspectionBatch.batch_id.desc())
        .offset((page - 1) * page_size).limit(page_size).all()
    )
    bad = bad_item_counts(db, [b.batch_id for b in rows]) if rows else {}
    return {"items": [format_batch_response(b, bad.get(b.batch_id, 0)) for b in rows],
            "total": total, "page": page, "page_size": page_size, "today": today}


@router.get("/find")
def find_batch(
    code: str = Query(..., min_length=1, max_length=100),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_any_authenticated),
):
    """The lot with exactly this barcode (header notifications open a lot by its code)."""
    b = db.query(InspectionBatch).filter(func.upper(InspectionBatch.lot_number) == code.strip().upper()) \
        .order_by(InspectionBatch.created_at.desc()).first()
    if not b:
        raise HTTPException(status_code=404, detail="Lot not found")
    return {"batch_id": b.batch_id, "lot_number": b.lot_number, "status": b.status}


@router.get("/{batch_id}", response_model=InspectionBatchDetail)
def get_batch_detail(
    batch_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_any_authenticated)
):
    check_overdue_holds(db)
    batch = db.query(InspectionBatch).filter(InspectionBatch.batch_id == batch_id).first()
    if not batch:
        raise HTTPException(status_code=404, detail="Batch not found")
    lot_claim.ensure_free(db, batch, current_user)  # another operator has it in progress

    cells = db.query(BatchCellResponse).filter(BatchCellResponse.batch_id == batch_id).all()
    resp = format_batch_response(batch)
    resp["cell_responses"] = cells
    return resp

@router.post("/start")
def start_lot_from_barcode(
    payload: LotStartRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Operator: create the lot for a scanned lot barcode, with the number of parts in the lot, and open it.
    If the lot already exists (scanned again, or another device was quicker) that lot is opened instead."""
    batch, created = lot_start.start_lot(db, current_user, payload.code, payload.lot_quantity)
    if created:
        notify_live("BATCH_CREATED", {"batch_id": batch.batch_id, "sheet_id": batch.sheet_id, "lot_number": batch.lot_number})
    return {"batch_id": batch.batch_id, "created": created, "lot_number": batch.lot_number}

@router.post("/{batch_id}/open")
def open_batch_workflow(
    batch_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_any_authenticated)
):
    """
    Transitions status upon user opening/scanning a batch:
    - Operator opening PENDING -> OPERATOR_IN_PROGRESS
    - Supervisor opening OPERATOR_APPROVED/OPERATOR_REJECTED -> SUPERVISOR_IN_PROGRESS
    """
    batch = db.query(InspectionBatch).filter(InspectionBatch.batch_id == batch_id).first()
    if not batch:
        raise HTTPException(status_code=404, detail="Batch not found")

    # Another operator already has this sheet in progress: refuse before anything (even a quota slot) is used.
    lot_claim.ensure_free(db, batch, current_user)

    # Daily lot quota: the first time an operator or supervisor opens a lot today uses one of their slots.
    # Opening it again today is free, and so is viewing a finished lot.
    if not (current_user.role == "supervisor" and batch.status in ("APPROVED", "REJECTED")):
        if quota.consume(db, current_user, quota.action_for(current_user), batch):
            db.commit()  # keep the used slot even when opening changes nothing else

    changed = False
    # Record which operator scanned the lot, so it shows in that operator's recent lots
    # before it is submitted. The first operator to scan it keeps it.
    if current_user.role == "operator" and batch.operator_submitted_at is None and batch.prepared_by is None:
        batch.prepared_by = current_user.user_id
        changed = True
    if current_user.role == "operator" and batch.status in ["CREATED_PENDING_OPERATOR", "pending"]:
        batch.status = "OPERATOR_IN_PROGRESS"
        lot_claim.claim(batch, current_user)  # the operator who starts the sheet owns it until they submit
        changed = True
        log_audit(
            db=db, user_id=current_user.user_id, role=current_user.role,
            action_type="OPERATOR_STARTED_INSPECTION", sheet_id=batch.sheet_id, batch_id=batch.batch_id,
            details={"round": batch.round}
        )
    elif current_user.role in ["supervisor", *ADMIN_ROLES] and batch.status in ["OPERATOR_APPROVED", "OPERATOR_REJECTED", "op_approved", "op_rejected"]:
        batch.status = "SUPERVISOR_IN_PROGRESS"
        changed = True
        log_audit(
            db=db, user_id=current_user.user_id, role=current_user.role,
            action_type="SUPERVISOR_OPENED_REVIEW", sheet_id=batch.sheet_id, batch_id=batch.batch_id,
            details={"round": batch.round}
        )

    if changed:
        db.commit()
        db.refresh(batch)
        notify_live("BATCH_UPDATED", {"batch_id": batch.batch_id, "status": batch.status, "round": batch.round})

    return format_batch_response(batch)

@router.patch("/{batch_id}/cell")
def update_cell_response(
    batch_id: int,
    payload: CellResponseItem,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_any_authenticated)
):
    """
    Live real-time cell response update.
    Supervisor attempting to modify cell responses is rejected with 403 Forbidden.
    """
    batch = db.query(InspectionBatch).filter(InspectionBatch.batch_id == batch_id).first()
    if not batch:
        raise HTTPException(status_code=404, detail="Batch not found")

    if current_user.role == "operator" and batch.operator_submitted_at is not None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Forbidden: This sheet has already been submitted and is locked for edits."
        )

    item = db.query(TemplateControlItem).filter(TemplateControlItem.item_id == payload.item_id).first()
    if not item:
        raise HTTPException(status_code=404, detail="Control item not found")

    # Operators cannot edit supervisor-assigned fields
    if current_user.role == "operator" and (item.editable_by_operator is False or item.assigned_role == "supervisor"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Forbidden: Operators cannot edit fields assigned to Supervisors."
        )

    # Supervisors can only edit their own assigned fields (operator fields are locked after op submission)
    if current_user.role == "supervisor" and item.assigned_role != "supervisor":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Forbidden: Supervisors cannot modify Operator checksheet measurements."
        )

    # Supervisor fields are only open once operator has submitted
    if current_user.role == "supervisor" and batch.operator_submitted_at is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Forbidden: Operator must submit the inspection before supervisor fields can be filled."
        )

    # A pass/fail mark must belong to a part item inside the lot quantity
    ck = str(payload.column_key).strip()
    if (batch.lot_quantity and ck.isdigit() and int(ck) > batch.lot_quantity
            and (item.row_mode == "SERIAL_TICKBOX" or item.html_input_type in ("checkbox", "pf"))):
        raise HTTPException(
            status_code=422,
            detail=f"Part item {ck} is outside the lot quantity ({batch.lot_quantity}).",
        )

    lot_claim.ensure_free(db, batch, current_user)  # another operator has this sheet in progress

    # Daily lot quota: saving a reading is working on the lot, so a lot the user never opened takes a slot
    # (or is refused when none are left). A lot they already opened is not charged again.
    quota.ensure_can_work(db, current_user, quota.action_for(current_user), batch)

    is_spec = True
    if payload.cell_value is not None and str(payload.cell_value).strip() != "":
        val_str = str(payload.cell_value).strip()
        if item.row_mode == "NUMERIC_SAMPLE" or item.html_input_type == "number":
            try:
                num = float(val_str)
                if item.min_val is not None and num < item.min_val:
                    is_spec = False
                if item.max_val is not None and num > item.max_val:
                    is_spec = False
            except ValueError:
                is_spec = False
        elif item.html_input_type == "pf" or val_str in ["Pass", "Fail"]:
            if val_str.lower() == "fail":
                is_spec = False

    resp = db.query(BatchCellResponse).filter(
        BatchCellResponse.batch_id == batch_id,
        BatchCellResponse.item_id == payload.item_id,
        BatchCellResponse.column_key == payload.column_key
    ).first()

    if resp:
        resp.cell_value = payload.cell_value
        resp.is_within_spec = is_spec
        if payload.checker_initials:
            resp.checker_initials = payload.checker_initials
        resp.entered_by = current_user.user_id
        resp.updated_at = datetime.utcnow()
    else:
        resp = BatchCellResponse(
            batch_id=batch_id,
            item_id=payload.item_id,
            column_key=payload.column_key,
            cell_value=payload.cell_value,
            is_within_spec=is_spec,
            checker_initials=payload.checker_initials,
            entered_by=current_user.user_id,
            client_mutation_id=payload.client_mutation_id or str(uuid.uuid4())
        )
        db.add(resp)

    # Auto-progress to IN_PROGRESS if pending
    if batch.status in ["CREATED_PENDING_OPERATOR", "pending"]:
        batch.status = "OPERATOR_IN_PROGRESS"
        lot_claim.claim(batch, current_user)
    if current_user.role == "operator" and batch.prepared_by is None:
        batch.prepared_by = current_user.user_id

    db.commit()
    db.refresh(resp)

    notify_live("CELL_UPDATED", {
        "batch_id": resp.batch_id,
        "item_id": resp.item_id,
        "column_key": resp.column_key,
        "cell_value": resp.cell_value,
        "is_within_spec": resp.is_within_spec,
        "checker_initials": resp.checker_initials,
        "updated_at": str(resp.updated_at)
    })

    return {
        "status": "success",
        "response_id": resp.response_id,
        "batch_id": resp.batch_id,
        "item_id": resp.item_id,
        "column_key": resp.column_key,
        "cell_value": resp.cell_value,
        "is_within_spec": resp.is_within_spec,
        "updated_at": resp.updated_at
    }

@router.post("/{batch_id}/release-hold")
def release_batch_hold(
    batch_id: int,
    payload: HoldReleaseRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_any_authenticated)
):
    """
    FR-057 & FR-058: Release a hold.
    Outcomes:
    - 'approve': Batch becomes APPROVED.
    - 'reject': Batch becomes REJECTED.
    - 'reinspect': Increments round, returns to CREATED_PENDING_OPERATOR, preserves sign-off history.
    """
    if current_user.role not in ["supervisor", *ADMIN_ROLES]:
        raise HTTPException(status_code=403, detail="Only Supervisors and Admins can release a hold.")

    batch = db.query(InspectionBatch).filter(InspectionBatch.batch_id == batch_id).first()
    if not batch:
        raise HTTPException(status_code=404, detail="Batch not found")

    if batch.status != "ON_HOLD":
        raise HTTPException(status_code=400, detail="Batch is not currently on hold.")

    outcome = payload.outcome.lower()
    if outcome not in ["approve", "reject", "reinspect"]:
        raise HTTPException(status_code=400, detail="Invalid outcome. Must be 'approve', 'reject', or 'reinspect'.")

    if not payload.release_note.strip():
        raise HTTPException(status_code=422, detail="Release note is required.")

    # Approving or rejecting a held lot finishes it, so the supervisor's mandatory spot checks must be done
    # (same rule as the supervisor's Save). Sending it back for re-inspection is always allowed.
    if outcome in ("approve", "reject"):
        sp = spot_check_progress(batch, get_review(db, batch))
        if sp["message"]:
            raise HTTPException(status_code=422, detail=sp["message"])

    now = datetime.utcnow()
    decision_label = {
        "approve": "Approved",
        "reject": "Rejected",
        "reinspect": "Sent for reinspection"
    }[outcome]

    # Save sign-off record
    signoff = InspectionDecision(
        batch_id=batch_id,
        round=batch.round,
        stage="Hold released",
        decided_by=current_user.user_id,
        role=current_user.role,
        decision=decision_label,
        rejected_item_ids=payload.rejected_item_ids if outcome == "reject" else None,
        remarks=payload.release_note.strip(),
        decided_at=now
    )
    db.add(signoff)

    holder_id = batch.hold_by
    batch.hold_reason = None
    batch.hold_note = None
    batch.hold_due_at = None
    batch.hold_alerted = False

    if outcome == "approve":
        batch.status = "APPROVED"
        batch.approved_by = current_user.user_id
        batch.supervisor_submitted_at = now
    elif outcome == "reject":
        batch.status = "REJECTED"
        batch.supervisor_submitted_at = now
    else:  # reinspect
        batch.status = "CREATED_PENDING_OPERATOR"
        batch.round = (batch.round or 1) + 1
        batch.operator_decision = None
        batch.operator_rejected_fields = None
        batch.supervisor_reviews = {}
        batch.operator_submitted_at = None
        batch.supervisor_submitted_at = None

    batch.updated_at = now

    # Dispatch notifications
    notify_roles = ["op", "operator"] if outcome == "reinspect" else ["op", "operator", "admin"]
    notif_msg = f"{current_user.full_name} released hold on {batch.lot_number}: {decision_label.lower()}."
    if outcome == "reinspect":
        notif_msg += f" Round {batch.round} is ready for inspection."

    send_notification(
        db=db,
        roles=["operator", "admin"],
        text=notif_msg,
        batch_id=batch.batch_id,
        batch_code=batch.lot_number,
        user_ids=[holder_id] if holder_id and holder_id != current_user.user_id else None,
        kind="hold",
        severity="warn" if outcome != "reinspect" else "info",
    )

    log_audit(
        db=db,
        user_id=current_user.user_id,
        role=current_user.role,
        action_type=f"HOLD_RELEASED_{outcome.upper()}",
        sheet_id=batch.sheet_id,
        batch_id=batch.batch_id,
        details={"outcome": outcome, "note": payload.release_note, "round": batch.round}
    )

    db.commit()
    db.refresh(batch)

    notify_live("BATCH_UPDATED", {"batch_id": batch.batch_id, "status": batch.status, "round": batch.round})

    return format_batch_response(batch)

@router.post("/{batch_id}/attachments")
async def upload_attachment(
    batch_id: int,
    file: UploadFile = File(...),
    capture_source: str = Form("TFT_CAMERA"),
    item_id: Optional[int] = Form(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_any_authenticated)
):
    batch = db.query(InspectionBatch).filter(InspectionBatch.batch_id == batch_id).first()
    if not batch:
        raise HTTPException(status_code=404, detail="Batch not found")
    if capture_source not in ("TFT_CAMERA", "FILE_UPLOAD"):
        raise HTTPException(status_code=422, detail="capture_source must be TFT_CAMERA or FILE_UPLOAD")
    lot_claim.ensure_free(db, batch, current_user)
    quota.ensure_can_work(db, current_user, quota.action_for(current_user), batch)

    # Read at most MAX_UPLOAD_MB (+1 byte to notice an oversized file) and accept images only, judged by
    # the file's real content, not its name.
    limit = MAX_UPLOAD_MB * 1024 * 1024
    contents = await file.read(limit + 1)
    if len(contents) > limit:
        raise HTTPException(status_code=413, detail=f"File is too large. The limit is {MAX_UPLOAD_MB} MB.")
    kind = detect_image_type(contents)
    if kind is None:
        raise HTTPException(status_code=415, detail="Only JPG, PNG or WebP images can be uploaded.")

    unique_filename = f"batch_{batch_id}_{uuid.uuid4().hex[:10]}.{kind}"
    target_path = os.path.join(UPLOAD_DIR, unique_filename)
    with open(target_path, "wb") as f:
        f.write(contents)

    rel_path = f"/uploads/{unique_filename}"
    attachment = InspectionAttachment(
        batch_id=batch_id,
        item_id=item_id,
        uploaded_by=current_user.user_id,
        capture_source=capture_source,
        file_path=rel_path,
        file_name=(file.filename or "")[:255] or None
    )
    db.add(attachment)

    log_audit(
        db=db,
        user_id=current_user.user_id,
        role=current_user.role,
        action_type="ATTACHMENT_UPLOADED",
        sheet_id=batch.sheet_id,
        batch_id=batch_id,
        details={"file_name": file.filename, "source": capture_source, "path": rel_path}
    )

    db.commit()
    db.refresh(attachment)

    return {
        "status": "success",
        "attachment_id": attachment.attachment_id,
        "file_path": sign_upload_url(attachment.file_path),
        "file_name": attachment.file_name,
        "capture_source": attachment.capture_source
    }
