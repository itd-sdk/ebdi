"""add the app that wrote each snapshot

Revision ID: c8e4a2f6d1b3
Revises: a2f8c6e1d4b7
Create Date: 2026-12-06

"""

from typing import Sequence, Union

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "c8e4a2f6d1b3"
down_revision: Union[str, Sequence[str], None] = "a2f8c6e1d4b7"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

TABLES = ("user_snapshots", "user_profile_snapshots")


def upgrade() -> None:
    for table in TABLES:
        op.add_column(table, sa.Column("app_id", sa.Integer()))
        op.create_index(f"ix_{table}_app_id", table, ["app_id"])


def downgrade() -> None:
    for table in TABLES:
        op.drop_index(f"ix_{table}_app_id", table_name=table)
        op.drop_column(table, "app_id")
