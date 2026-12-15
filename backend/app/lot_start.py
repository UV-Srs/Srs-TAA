"""Operators create lots by scanning the lot barcode.

1. The operator scans a lot barcode. If a lot with that number exists it opens (lock and read-only rules as
   before). Otherwise the scan finds the template for the part number in the barcode and the screen asks
   for the number of parts in the lot (GET /api/qr/resolve answers type NEW_LOT).
2. The operator enters the quantity and starts the lot (POST /api/batches/start). The lot is created
   in progress, owned by that operator, and uses one of their daily lot slots.

Lot numbers are unique in the database, so two devices starting the same barcode at the same moment
still end up with one lot: the second request gets the lot the first one created.
"""
from typing import Optional, Tuple

from fastapi import HTTPException
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from backend.app import lot_claim, quota
from backend.app.audit import log_audit
from backend.app.lot_barcode import LotBarcode, lot_key, parse_lot_barcode
from backend.app.models import InspectionBatch, SheetTemplate, User

OPERATOR = "operator"


def find_lot(db: Session, lot_number: str) -> Optional[InspectionBatch]:
    """The lot with this number (compared trimmed, in capitals), or None."""
    key = lot_key(lot_number)
    if not key:
        return None
    return (db.query(InspectionBatch).filter(InspectionBatch.lot_number == key).first()
            or db.query(InspectionBatch).filter(func.upper(func.trim(InspectionBatch.lot_number)) == key).first())


def template_for_part(db: Session, part_no: str) -> Optional[SheetTemplate]:
    return db.query(SheetTemplate).filter(
        func.upper(func.trim(SheetTemplate.part_no)) == (part_no or "").strip().upper()
    ).first()


def no_template_error(part_no: str, lot_number: str, role: Optional[str] = None) -> HTTPException:
    # Only the Admin creates templates; everyone else (the Super Admin only views them) asks the Admin.
    if role == "admin":
        message = f"No template for part {part_no} yet. Create one in Templates with part number {part_no}."
    else:
        message = f"No template for part {part_no}. Ask the Admin to create one."
    return HTTPException(status_code=404, detail={
        "code": "NO_TEMPLATE_FOR_PART",
        "message": message,
        "part_no": part_no, "lot_number": lot_number,
    })


def not_a_lot_barcode(code: str) -> HTTPException:
    return HTTPException(status_code=422, detail={
        "code": "NOT_A_LOT_BARCODE",
        "message": f"“{code}” is not a lot barcode. A lot barcode has 25 letters and digits.",
    })


def quantity_error(max_qty: int) -> HTTPException:
    return HTTPException(status_code=422, detail={
        "code": "BAD_LOT_QUANTITY",
        "message": f"Enter the number of parts in the lot: a whole number from 1 to {max_qty}.",
        "max_lot_quantity": max_qty,
    })


def new_lot_info(template: SheetTemplate, barcode: LotBarcode) -> dict:
    """What the 'new lot' screen shows before the operator enters the quantity."""
    return {
        "lot_number": barcode.lot_number,
        "part_no": barcode.part_no,
        "document_title": template.document_title,
        "part_name": template.part_name,
        "max_lot_quantity": template.max_lot_quantity or 5000,
    }


def _open_existing(db: Session, batch: InspectionBatch, user: User) -> Tuple[InspectionBatch, bool]:
    """Someone already created this lot: open it, under the usual lock and daily-slot rules."""
    lot_claim.ensure_free(db, batch, user)
    quota.consume(db, user, quota.action_for(user), batch)
    db.commit()
    return batch, False


def start_lot(db: Session, user: User, code: str, lot_quantity: Optional[int]) -> Tuple[InspectionBatch, bool]:
    """Create the lot for a scanned lot barcode. Returns (lot, created). Operators only."""
    if user.role != OPERATOR:
        raise HTTPException(status_code=403, detail="Only operators start new lots, by scanning the lot barcode.")
    barcode = parse_lot_barcode(code)
    if barcode is None:
        raise not_a_lot_barcode((code or "").strip())

    existing = find_lot(db, barcode.lot_number)
    if existing is not None:
        return _open_existing(db, existing, user)

    template = template_for_part(db, barcode.part_no)
    if template is None:
        raise no_template_error(barcode.part_no, barcode.lot_number, user.role)
    max_qty = template.max_lot_quantity or 5000
    if not isinstance(lot_quantity, int) or isinstance(lot_quantity, bool) or not 1 <= lot_quantity <= max_qty:
        raise quantity_error(max_qty)

    batch = InspectionBatch(
        sheet_id=template.sheet_id,
        lot_number=barcode.lot_number,
        lot_quantity=lot_quantity,
        product_name=template.part_name or template.document_title,
        status=lot_claim.IN_PROGRESS,
        round=1,
    )
    lot_claim.claim(batch, user)  # the operator who starts the sheet owns it until they submit
    db.add(batch)
    try:
        db.flush()
    except IntegrityError:
        # Another device created this lot a moment ago: use that one. Nothing else has been written in this
        # request yet (only reads), so rolling the whole transaction back loses nothing.
        db.rollback()
        existing = find_lot(db, barcode.lot_number)
        if existing is None:
            raise
        return _open_existing(db, existing, user)

    quota.consume(db, user, quota.action_for(user), batch)  # refuses (and rolls the lot back) when no slot is left
    log_audit(
        db=db, user_id=user.user_id, role=user.role, action_type="BATCH_CREATED",
        sheet_id=template.sheet_id, batch_id=batch.batch_id,
        details={"lot_number": batch.lot_number, "part_no": barcode.part_no, "lot_quantity": lot_quantity,
                 "created_by": "operator scan"},
    )
    db.commit()
    db.refresh(batch)
    return batch, True
