"""operators create lots: max lot quantity per template, one lot per lot number

Revision ID: 0012
Revises: 0011
Create Date: 2026-12-15

Operators now create a lot by scanning its lot barcode (5 characters + 11-character part number +
9 characters). The whole barcode is the lot number, so lot numbers must be unique.

- sheet_templates.max_lot_quantity: the most parts an operator may enter as a lot's quantity (Rules
  section). Every existing template gets 5000.
- inspection_batches.lot_number becomes unique. Lot numbers that already appear more than once (compared
  trimmed, in capitals) are renamed first: the oldest lot keeps its number, the others get "-2", "-3" ...
  The old and new numbers are printed, and written to the audit log.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = '0012'
down_revision: Union[str, Sequence[str], None] = '0011'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

LOT_NUMBER_MAX = 100


def _rename_duplicate_lot_numbers(conn) -> None:
    rows = conn.execute(sa.text(
        "SELECT batch_id, lot_number FROM inspection_batches ORDER BY created_at NULLS FIRST, batch_id"
    )).fetchall()
    taken = {(r.lot_number or '').strip().upper() for r in rows}
    seen = set()
    for batch_id, lot_number in rows:
        key = (lot_number or '').strip().upper()
        if key not in seen:
            seen.add(key)
            continue
        base = (lot_number or '').strip()
        n = 2
        while True:
            suffix = f"-{n}"
            candidate = base[:LOT_NUMBER_MAX - len(suffix)] + suffix
            if candidate.upper() not in taken:
                break
            n += 1
        taken.add(candidate.upper())
        conn.execute(sa.text("UPDATE inspection_batches SET lot_number = :n WHERE batch_id = :id"),
                     {"n": candidate, "id": batch_id})
        conn.execute(sa.text(
            "INSERT INTO audit_logs (action_type, batch_id, details, actor_name, created_at) "
            "VALUES ('LOT_NUMBER_RENAMED', :id, :details, 'System (database update)', CURRENT_TIMESTAMP)"
        ).bindparams(sa.bindparam("details", type_=sa.JSON)),
            {"id": batch_id, "details": {"from": lot_number, "to": candidate,
                                         "reason": "duplicate lot number (migration 0012)"}})
        print(f"0012: lot {batch_id}: duplicate lot number '{lot_number}' renamed to '{candidate}'")


def upgrade() -> None:
    op.add_column('sheet_templates', sa.Column('max_lot_quantity', sa.Integer(), nullable=False, server_default='5000'))

    _rename_duplicate_lot_numbers(op.get_bind())
    op.drop_index(op.f('ix_inspection_batches_lot_number'), table_name='inspection_batches')
    op.create_index(op.f('ix_inspection_batches_lot_number'), 'inspection_batches', ['lot_number'], unique=True)


def downgrade() -> None:
    # Renamed lot numbers stay renamed (the audit log has the old ones).
    op.drop_index(op.f('ix_inspection_batches_lot_number'), table_name='inspection_batches')
    op.create_index(op.f('ix_inspection_batches_lot_number'), 'inspection_batches', ['lot_number'], unique=False)
    op.drop_column('sheet_templates', 'max_lot_quantity')
