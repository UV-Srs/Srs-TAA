"""per-template rules: lot size, samples per lot, frequency; spot checks per template drive the review

Revision ID: 0010
Revises: 0009
Create Date: 2026-12-07

The template's Rules section (admin Templates screen) now saves four values:
- lot_size: the standard number of parts in a lot; pre-filled when a batch is created (editable per batch).
- samples_per_lot: how many sample parts the supervisor measures for every supervisor dimension. NULL keeps
  each dimension's own number of sample columns (templates saved before this migration).
- frequency: free text, e.g. "Visual: 100% (IFM 200%). Dimensions: 5 per lot (IFM 10)."
- spot_check_count (existing column): now the number of measured spot checks the supervisor must do before
  saving a lot. The review used a fixed 3 until now, so every existing template is set to 3 and keeps
  behaving exactly as before; new templates also default to 3.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = '0010'
down_revision: Union[str, Sequence[str], None] = '0009'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('sheet_templates', sa.Column('lot_size', sa.Integer(), nullable=False, server_default='250'))
    op.add_column('sheet_templates', sa.Column('samples_per_lot', sa.Integer(), nullable=True))
    op.add_column('sheet_templates', sa.Column('frequency', sa.String(length=500), nullable=True))
    # The review required 3 spot checks for every lot; keep that for every existing template.
    op.execute("UPDATE sheet_templates SET spot_check_count = 3")
    op.alter_column('sheet_templates', 'spot_check_count', server_default='3')


def downgrade() -> None:
    op.alter_column('sheet_templates', 'spot_check_count', server_default='5')
    op.drop_column('sheet_templates', 'frequency')
    op.drop_column('sheet_templates', 'samples_per_lot')
    op.drop_column('sheet_templates', 'lot_size')
