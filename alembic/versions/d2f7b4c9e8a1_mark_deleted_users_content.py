"""mark the posts and comments of deleted users as deleted

Revision ID: d2f7b4c9e8a1
Revises: c8e4a2f6d1b3
Create Date: 2026-12-06

"""

from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "d2f7b4c9e8a1"
down_revision: Union[str, Sequence[str], None] = "c8e4a2f6d1b3"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # posts were not marked before, comments only at the moment of deletion;
    # users deleted without a known time are skipped, they could not be
    # restored precisely
    for table in ("posts", "comments"):
        op.execute(
            f"""
            UPDATE {table} AS content
            SET "exists" = false, deleted_at = users.deleted_at
            FROM users
            WHERE content.author_id = users.user_id
              AND users."exists" = false
              AND users.deleted_at IS NOT NULL
              AND content."exists" = true
            """
        )


def downgrade() -> None:
    # the marks can not be told apart from real deletions at the same time
    pass
