"""per-sheet number of supervisor spot checks

Revision ID: 0006
Revises: 0005
Create Date: 2026-11-30

sheet_templates.spot_check_count is how many good items the supervisor must spot check per lot
(configurable by the admin, e.g. 5 or 10). It used to be a fixed 3 in the code, so existing sheets are
backfilled with 3 and keep behaving as before; sheets created afterwards default to 5.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = '0006'
down_revision: Union[str, Sequence[str], None] = '0005'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # Existing rows get 3 (the old fixed value); then the default for new sheets becomes 5.
    op.add_column('sheet_templates', sa.Column('spot_check_count', sa.Integer(), nullable=False, server_default='3'))
    op.alter_column('sheet_templates', 'spot_check_count', server_default='5')


def downgrade() -> None:
    op.drop_column('sheet_templates', 'spot_check_count')
