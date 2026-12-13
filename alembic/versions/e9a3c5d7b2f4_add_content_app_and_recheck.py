"""add the apps that found and last saved posts and comments, and rechecks

Revision ID: e9a3c5d7b2f4
Revises: d2f7b4c9e8a1
Create Date: 2026-12-06

"""

from typing import Sequence, Union

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "e9a3c5d7b2f4"
down_revision: Union[str, Sequence[str], None] = "d2f7b4c9e8a1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    for table in ("posts", "comments"):
        op.add_column(table, sa.Column("app_id", sa.Integer()))
        op.add_column(table, sa.Column("found_app_id", sa.Integer()))
        op.add_column(table, sa.Column("recheck", sa.String()))
        op.create_index(f"ix_{table}_app_id", table, ["app_id"])
        op.create_index(
            f"ix_{table}_recheck",
            table,
            ["recheck"],
            postgresql_where=sa.text("recheck IS NOT NULL"),
        )
    # nullable, so existing comments are not rewritten
    op.add_column("comments", sa.Column("updated_at", sa.DateTime()))
    op.add_column(
        "users",
        sa.Column(
            "posts_recheck", sa.Boolean(), nullable=False, server_default=sa.false()
        ),
    )
    op.create_index(
        "ix_users_posts_recheck",
        "users",
        ["posts_recheck"],
        postgresql_where=sa.text("posts_recheck"),
    )


def downgrade() -> None:
    op.drop_index("ix_users_posts_recheck", table_name="users")
    op.drop_column("users", "posts_recheck")
    op.drop_column("comments", "updated_at")
    for table in ("posts", "comments"):
        op.drop_index(f"ix_{table}_recheck", table_name=table)
        op.drop_index(f"ix_{table}_app_id", table_name=table)
        op.drop_column(table, "recheck")
        op.drop_column(table, "found_app_id")
        op.drop_column(table, "app_id")
