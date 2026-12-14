"""super admin role: at most one Super Admin account

Revision ID: 0011
Revises: 0010
Create Date: 2026-12-11

users.role is a free string, so the new 'super_admin' value needs no column change. This migration only
adds a partial unique index so the database itself refuses a second Super Admin account.
The first Super Admin is created with: python backend/scripts/create_super_admin.py
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = '0011'
down_revision: Union[str, Sequence[str], None] = '0010'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_index(
        'uq_users_one_super_admin', 'users', ['role'], unique=True,
        postgresql_where=sa.text("role = 'super_admin'"), sqlite_where=sa.text("role = 'super_admin'"),
    )


def downgrade() -> None:
    op.drop_index('uq_users_one_super_admin', table_name='users')
