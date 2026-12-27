"""add activity, the saves of the scrapers per hour

The admin charts counted the rows by their last update, a row updated again
left its earlier hour, so the past hours shrank and waved.

Revision ID: a9e2c6f4d8b1
Revises: f1c8a4e6b2d9
Create Date: 2026-12-27

"""

from typing import Sequence, Union

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a9e2c6f4d8b1"
down_revision: Union[str, Sequence[str], None] = "f1c8a4e6b2d9"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

FIELDS = ("users_found", "users_updated", "posts_found", "posts_updated", "comments_found")


def upgrade() -> None:
    op.create_table(
        "activity",
        sa.Column("hour", sa.DateTime(), primary_key=True),
        *(sa.Column(field, sa.Integer(), server_default="0", nullable=False) for field in FIELDS),
    )


def downgrade() -> None:
    op.drop_table("activity")
