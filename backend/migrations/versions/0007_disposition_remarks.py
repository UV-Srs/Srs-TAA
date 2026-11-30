"""reasons for Conditionally OK decisions on the supervisor review

Revision ID: 0007
Revises: 0006
Create Date: 2026-11-30

supervisor_lot_reviews.disposition_remarks holds {sample column key: text}: why the supervisor made an
item the operator marked bad Conditionally OK. Nullable, so existing reviews are unchanged.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = '0007'
down_revision: Union[str, Sequence[str], None] = '0006'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('supervisor_lot_reviews', sa.Column('disposition_remarks', sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column('supervisor_lot_reviews', 'disposition_remarks')
