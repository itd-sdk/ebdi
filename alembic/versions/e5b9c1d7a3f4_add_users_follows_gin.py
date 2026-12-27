"""add gin indexes on users follows

Revision ID: e5b9c1d7a3f4
Revises: a9e2c6f4d8b1
Create Date: 2026-12-25

"""

from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "e5b9c1d7a3f4"
down_revision: Union[str, Sequence[str], None] = "a9e2c6f4d8b1"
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
