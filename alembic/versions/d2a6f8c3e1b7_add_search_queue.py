"""add search queue

Revision ID: d2a6f8c3e1b7
Revises: c7d1e5a9f3b2
Create Date: 2026-12-24

"""

from typing import Sequence, Union

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "d2a6f8c3e1b7"
down_revision: Union[str, Sequence[str], None] = "c7d1e5a9f3b2"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "settings",
        sa.Column(
            "search_queue",
            postgresql.ARRAY(sa.Text()),
            server_default="{}",
            nullable=False,
        ),
    )


def downgrade() -> None:
    op.drop_column("settings", "search_queue")
