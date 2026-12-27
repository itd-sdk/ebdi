"""index posts and comments by creation, newest first and undated last

The feeds sort by created_at desc nulls last, the plain index read backwards
gives nulls first, so postgres sorted the whole table on every page.

Revision ID: f1c8a4e6b2d9
Revises: d2a6f8c3e1b7
Create Date: 2026-12-27

"""

from typing import Sequence, Union

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "f1c8a4e6b2d9"
down_revision: Union[str, Sequence[str], None] = "d2a6f8c3e1b7"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

TABLES = ("posts", "comments")


def upgrade() -> None:
    # concurrently, the scrapers keep writing while the big tables are indexed
    with op.get_context().autocommit_block():
        for table in TABLES:
            op.create_index(
                f"ix_{table}_created_at_desc",
                table,
                [sa.text("created_at desc nulls last")],
                postgresql_concurrently=True,
                if_not_exists=True,
            )
            op.drop_index(
                f"ix_{table}_created_at",
                table_name=table,
                postgresql_concurrently=True,
                if_exists=True,
            )


def downgrade() -> None:
    with op.get_context().autocommit_block():
        for table in TABLES:
            op.create_index(
                f"ix_{table}_created_at",
                table,
                ["created_at"],
                postgresql_concurrently=True,
                if_not_exists=True,
            )
            op.drop_index(
                f"ix_{table}_created_at_desc",
                table_name=table,
                postgresql_concurrently=True,
                if_exists=True,
            )
