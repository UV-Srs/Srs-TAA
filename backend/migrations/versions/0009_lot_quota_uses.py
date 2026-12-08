"""daily lot quota ledger

Revision ID: 0009
Revises: 0008
Create Date: 2026-12-02

lot_quota_uses has one row each time a user uses one of their daily lot slots: operators and supervisors
the first time they open a lot that day, admins each time they create a lot. The unique key means opening
the same lot again the same day is free. quota_day is the India-time calendar day.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = '0009'
down_revision: Union[str, Sequence[str], None] = '0008'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'lot_quota_uses',
        sa.Column('use_id', sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column('user_id', sa.Integer(), sa.ForeignKey('users.user_id', ondelete='SET NULL'), nullable=True),
        sa.Column('username', sa.String(100), nullable=True),
        sa.Column('role', sa.String(20), nullable=True),
        sa.Column('action', sa.String(10), nullable=False),
        sa.Column('batch_id', sa.Integer(), sa.ForeignKey('inspection_batches.batch_id', ondelete='SET NULL'), nullable=True),
        sa.Column('lot_number', sa.String(100), nullable=True),
        sa.Column('quota_day', sa.Date(), nullable=False),
        sa.Column('created_at', sa.DateTime(), nullable=True),
        sa.UniqueConstraint('user_id', 'action', 'batch_id', 'quota_day', name='uq_lot_quota_user_action_batch_day'),
    )
    op.create_index('ix_lot_quota_uses_user_id', 'lot_quota_uses', ['user_id'])
    op.create_index('ix_lot_quota_uses_quota_day', 'lot_quota_uses', ['quota_day'])


def downgrade() -> None:
    op.drop_index('ix_lot_quota_uses_quota_day', table_name='lot_quota_uses')
    op.drop_index('ix_lot_quota_uses_user_id', table_name='lot_quota_uses')
    op.drop_table('lot_quota_uses')
