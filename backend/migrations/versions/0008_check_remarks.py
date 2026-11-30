"""per-check remarks on the supervisor review (replace the per-item Conditionally OK reason)

Revision ID: 0008
Revises: 0007
Create Date: 2026-11-30

supervisor_lot_reviews.check_remarks holds {sample column key: {check id: text}}: why the supervisor
changed an operator's answer on that check. It replaces disposition_remarks (one reason per item), which
was never released.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = '0008'
down_revision: Union[str, Sequence[str], None] = '0007'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('supervisor_lot_reviews', sa.Column('check_remarks', sa.JSON(), nullable=True))
    op.drop_column('supervisor_lot_reviews', 'disposition_remarks')


def downgrade() -> None:
    op.add_column('supervisor_lot_reviews', sa.Column('disposition_remarks', sa.JSON(), nullable=True))
    op.drop_column('supervisor_lot_reviews', 'check_remarks')
