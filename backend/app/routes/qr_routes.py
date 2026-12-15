import json
import re
from urllib.parse import urlparse, parse_qs
from typing import Optional, Dict, Any, Tuple
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func
from sqlalchemy.orm import Session

from backend.app.database import get_db
from backend.app.models import User, SheetTemplate, InspectionBatch
from backend.app.schemas import QRResolveResponse
from backend.app.auth import get_current_user, can_create_lots_and_templates
from backend.app import quota, lot_claim, lot_start
from backend.app.lot_barcode import parse_lot_barcode
from backend.app.qr_engine import generate_qr_base64, generate_barcode_base64

router = APIRouter(prefix="/api/qr", tags=["QR & Barcode Engine"])

def parse_scan_code(raw: str) -> Tuple[str, str]:
    """
    FR-018: Multi-format barcode/QR parser.
    Detects plain codes, QR JSON, QR URLs, and GS1 barcodes (AI 10).
    Returns (normalized_code, format_name).
    """
    raw_str = raw.strip()
    if not raw_str:
        return "", "Unknown"

    format_name = "Plain code"
    extracted_id = None

    # 1. Try QR JSON payload
    try:
        data = json.loads(raw_str)
        if isinstance(data, dict):
            extracted_id = data.get("batch") or data.get("batchId") or data.get("b") or data.get("sheet") or data.get("sheet_id")
            format_name = "QR with JSON payload"
    except Exception:
        pass

    # 2. Try QR URL
    if not extracted_id and (raw_str.startswith("http://") or raw_str.startswith("https://")):
        try:
            parsed = urlparse(raw_str)
            qs = parse_qs(parsed.query)
            if "batch" in qs:
                extracted_id = qs["batch"][0]
            elif "b" in qs:
                extracted_id = qs["b"][0]
            elif "sheet" in qs:
                extracted_id = qs["sheet"][0]
            else:
                extracted_id = parsed.path.strip("/").split("/")[-1]
            format_name = "QR with URL"
        except Exception:
            pass

    # 3. Try GS1 barcode with AI 10 (lot number)
    if not extracted_id:
        gs1_match = re.search(r"\(10\)([A-Za-z0-9-_]+)", raw_str)
        if gs1_match:
            extracted_id = gs1_match.group(1)
            format_name = "GS1 barcode (lot, AI 10)"

    if not extracted_id:
        extracted_id = raw_str

    # Normalize code
    code = extracted_id.strip()
    return code, format_name

@router.get("/resolve/{code:path}", response_model=QRResolveResponse)
def resolve_code(
    code: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    """
    FR-017, FR-018, FR-020, FR-021, FR-021A:
    Resolves any barcode/QR format to an inspection sheet or batch.
    Enforces read-only locks on finalized batches.
    Returns 404 with NOT_REGISTERED if unknown code.
    """
    clean_code, format_detected = parse_scan_code(code)

    # Lot barcode (5 characters + 11-character part number + 9 characters): one lot per barcode.
    barcode = parse_lot_barcode(clean_code)
    if barcode is not None:
        batch = lot_start.find_lot(db, barcode.lot_number)
        if batch is not None:
            return _batch_result(db, batch, current_user, "Lot barcode")
        template = lot_start.template_for_part(db, barcode.part_no)
        if template is None:
            raise lot_start.no_template_error(barcode.part_no, barcode.lot_number, current_user.role)
        # No lot yet: only an operator starts it (the screen then asks for the number of parts in the lot).
        if current_user.role != lot_start.OPERATOR:
            raise _batch_not_created()
        # Say now, at the scan, when the operator has no daily slot left for a new lot (uses no slot itself).
        quota.check(db, current_user, quota.action_for(current_user), None)
        return {
            "type": "NEW_LOT",
            "sheet_id": template.sheet_id,
            "batch_id": None,
            "read_only": False,
            "status": None,
            "format_detected": "Lot barcode",
            "data": lot_start.new_lot_info(template, barcode),
        }

    batch: Optional[InspectionBatch] = None
    template: Optional[SheetTemplate] = None

    # Prefix checks
    if clean_code.startswith("TAA:BATCH:"):
        b_id_str = clean_code.replace("TAA:BATCH:", "")
        try:
            batch = db.query(InspectionBatch).filter(InspectionBatch.batch_id == int(b_id_str)).first()
        except ValueError:
            pass
    elif clean_code.startswith("TAA:SHEET:"):
        s_id = clean_code.replace("TAA:SHEET:", "")
        template = db.query(SheetTemplate).filter(SheetTemplate.sheet_id == s_id).first()
    elif clean_code.startswith("TAA-"):
        # Could be batch like TAA-B-24117 or template like TAA-18351M62Q50-IFM
        candidate = clean_code.replace("TAA-", "")
        batch = db.query(InspectionBatch).filter(
            (InspectionBatch.lot_number == clean_code) | (InspectionBatch.lot_number == candidate)
        ).first()
        if not batch:
            template = db.query(SheetTemplate).filter(
                (SheetTemplate.sheet_id == clean_code) | (SheetTemplate.sheet_id == candidate)
            ).first()

    # Query by lot_number directly (e.g. B-24117, LOT-2026-495A)
    if not batch and not template:
        batch = db.query(InspectionBatch).filter(
            (InspectionBatch.lot_number == clean_code) | (InspectionBatch.lot_number == f"TAA-{clean_code}")
        ).first()

    # Query by template QR or barcode value
    if not batch and not template:
        template = db.query(SheetTemplate).filter(
            (SheetTemplate.qr_code_value == clean_code) | (SheetTemplate.barcode_value == clean_code)
        ).first()

    # Query by batch_id directly (int)
    if not batch and not template:
        try:
            batch = db.query(InspectionBatch).filter(InspectionBatch.batch_id == int(clean_code)).first()
        except ValueError:
            pass

    # Query by sheet_id directly (str)
    if not batch and not template:
        template = db.query(SheetTemplate).filter(SheetTemplate.sheet_id == clean_code).first()

    # Part labels commonly contain the part number rather than the internal sheet ID.
    # Match the scanned value to the admin-created template's part_no.
    if not batch and not template:
        template = db.query(SheetTemplate).filter(
            func.lower(func.trim(SheetTemplate.part_no)) == clean_code.lower()
        ).first()

    # A template code or part number on its own no longer opens a lot: every lot has its own lot barcode.
    if not template and not batch:
        raise HTTPException(
            status_code=404,
            detail={
                "code": "NOT_REGISTERED",
                "scanned_code": clean_code,
                "format": format_detected,
                "message": f"{clean_code} isn't registered yet."
            }
        )

    if batch:
        return _batch_result(db, batch, current_user, format_detected)

    # A template without a lot: the Admin gets the template back (to open it in Templates). Everyone else
    # is told the lot is not created yet (operators create lots by scanning the lot barcode).
    if not can_create_lots_and_templates(current_user.role):
        raise _batch_not_created()
    return {
        "type": "TEMPLATE",
        "sheet_id": template.sheet_id,
        "batch_id": None,
        "read_only": False,
        "status": None,
        "format_detected": format_detected,
        "data": {
            "document_title": template.document_title,
            "part_no": template.part_no,
            "part_name": template.part_name
        }
    }


def _batch_result(db: Session, batch: InspectionBatch, current_user: User, format_detected: str) -> dict:
    """Open an existing lot: lock, daily slot and read-only rules."""
    # Another operator already has this sheet in progress: say so at the scan.
    lot_claim.ensure_free(db, batch, current_user)
    # Tell the user now, at the scan, when they have no daily slot left for this lot (uses no slot itself).
    # Finished lots a supervisor only views are not limited.
    if not (current_user.role == "supervisor" and batch.status in ("APPROVED", "REJECTED")):
        quota.check(db, current_user, quota.action_for(current_user), batch)
    # FR-021A: Rescan Read-Only Rule
    read_only = False
    if current_user.role == "operator" and batch.operator_submitted_at is not None:
        read_only = True
    elif batch.supervisor_submitted_at is not None or batch.status in ["APPROVED", "REJECTED"]:
        read_only = True

    return {
        "type": "BATCH",
        "sheet_id": batch.sheet_id,
        "batch_id": batch.batch_id,
        "read_only": read_only,
        "status": batch.status,
        "format_detected": format_detected,
        "data": {
            "lot_number": batch.lot_number,
            "lot_quantity": batch.lot_quantity,
            "inspection_mode": batch.inspection_mode,
            "round": batch.round,
            "product_name": batch.product_name or (batch.template.part_name if batch.template else None),
            "line_name": batch.line_name,
            "part_no": batch.template.part_no if batch.template else None,
            "part_name": batch.template.part_name if batch.template else None
        }
    }

def _batch_not_created() -> HTTPException:
    return HTTPException(status_code=404, detail={"code": "BATCH_NOT_CREATED", "message": "Batch not created."})


@router.get("/codes/{sheet_id}")
def get_template_codes(
    sheet_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    template = db.query(SheetTemplate).filter(SheetTemplate.sheet_id == sheet_id).first()
    if not template:
        raise HTTPException(status_code=404, detail="Sheet template not found")

    qr_b64 = generate_qr_base64(template.qr_code_value)
    barcode_b64 = generate_barcode_base64(template.barcode_value)

    return {
        "sheet_id": template.sheet_id,
        "qr_code_value": template.qr_code_value,
        "barcode_value": template.barcode_value,
        "qr_image_url": f"data:image/png;base64,{qr_b64}",
        "barcode_image_url": f"data:image/png;base64,{barcode_b64}",
        "qr_base64": qr_b64,
        "barcode_base64": barcode_b64
    }
