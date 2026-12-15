"""Lot barcodes printed on each lot.

A lot barcode is 25 letters and digits:

    5 random characters + 11-character part number + 9 random characters
    e.g. B4077 18569M75T30 191126C57  ->  part number 18569M75T30

The whole 25-character code is the lot number (one lot sheet per barcode). The part number in the middle
finds the template the Admin created for that part.
"""
import re
from typing import NamedTuple, Optional

LOT_BARCODE_LENGTH = 25
PART_NO_START, PART_NO_END = 5, 16  # characters 6 to 16
PART_NO_LENGTH = PART_NO_END - PART_NO_START  # 11

_LOT_BARCODE_RE = re.compile(r"[A-Z0-9]{%d}" % LOT_BARCODE_LENGTH)
PART_NO_RE = re.compile(r"[A-Z0-9]{%d}" % PART_NO_LENGTH)


class LotBarcode(NamedTuple):
    lot_number: str  # the full code, in capitals
    part_no: str     # characters 6 to 16


def clean_code(raw: Optional[str]) -> str:
    """Capitals, with spaces and anything a scanner adds (tabs, line ends, control characters) removed."""
    return re.sub(r"[\s\x00-\x1f\x7f]+", "", raw or "").upper()


def parse_lot_barcode(raw: Optional[str]) -> Optional[LotBarcode]:
    """The lot number and part number in a scanned lot barcode, or None when the code is not one."""
    code = clean_code(raw)
    if not _LOT_BARCODE_RE.fullmatch(code):
        return None
    return LotBarcode(lot_number=code, part_no=code[PART_NO_START:PART_NO_END])


def lot_key(lot_number: Optional[str]) -> str:
    """How lot numbers are compared (and kept unique): trimmed, in capitals."""
    return (lot_number or "").strip().upper()
