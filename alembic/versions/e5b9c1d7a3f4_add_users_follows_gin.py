"""add gin indexes on users follows

Revision ID: e5b9c1d7a3f4
Revises: d2a6f8c3e1b7
Create Date: 2026-12-25

"""

from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "e5b9c1d7a3f4"
down_revision: Union[str, Sequence[str], None] = "d2a6f8c3e1b7"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # the graph side panel lists who follows a user: their id in others' arrays
    op.create_index(
        "ix_users_following_gin", "users", ["following"], postgresql_using="gin"
    )
    op.create_index(
        "ix_users_followers_gin", "users", ["followers"], postgresql_using="gin"
    )


def downgrade() -> None:
    op.drop_index("ix_users_followers_gin", table_name="users")
    op.drop_index("ix_users_following_gin", table_name="users")
