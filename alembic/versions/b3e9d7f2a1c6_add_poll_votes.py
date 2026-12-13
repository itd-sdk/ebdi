"""add poll votes

Revision ID: b3e9d7f2a1c6
Revises: a6d2f8b4c3e9
Create Date: 2026-12-05

"""

from typing import Sequence, Union

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "b3e9d7f2a1c6"
down_revision: Union[str, Sequence[str], None] = "a6d2f8b4c3e9"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("posts", sa.Column("poll_votes", postgresql.ARRAY(sa.Integer())))
    op.add_column("posts", sa.Column("poll_total_votes", sa.Integer()))


def downgrade() -> None:
    op.drop_column("posts", "poll_total_votes")
    op.drop_column("posts", "poll_votes")
