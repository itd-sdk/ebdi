"""add poll updated at

Revision ID: c7d1e5a9f3b2
Revises: b3e9d7f2a1c6
Create Date: 2026-12-23

"""

from typing import Sequence, Union

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "c7d1e5a9f3b2"
down_revision: Union[str, Sequence[str], None] = "b3e9d7f2a1c6"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("posts", sa.Column("poll_updated_at", sa.DateTime()))
    # votes sent by scraper clients included their own vote, the site reads them again
    op.execute("update posts set poll_votes = null, poll_total_votes = null")
    op.create_index(
        "ix_posts_poll_updated_at",
        "posts",
        ["poll_updated_at"],
        postgresql_where=sa.text("poll_question is not null"),
    )


def downgrade() -> None:
    op.drop_index("ix_posts_poll_updated_at", table_name="posts")
    op.drop_column("posts", "poll_updated_at")
