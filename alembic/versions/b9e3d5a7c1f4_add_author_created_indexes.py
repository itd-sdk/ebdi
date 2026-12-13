"""index posts and comments by author and creation, for registration days

The first post and comment of a user bound the day they registered when итд
keeps only its month.

Revision ID: b9e3d5a7c1f4
Revises: a6d2f8b4c3e9
Create Date: 2026-12-13

"""

from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "b9e3d5a7c1f4"
down_revision: Union[str, Sequence[str], None] = "a6d2f8b4c3e9"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

TABLES = ("posts", "comments")


def upgrade() -> None:
    # concurrently, the scrapers keep writing while the big tables are indexed
    with op.get_context().autocommit_block():
        for table in TABLES:
            op.create_index(
                f"ix_{table}_author_id_created_at",
                table,
                ["author_id", "created_at"],
                postgresql_concurrently=True,
                if_not_exists=True,
            )


def downgrade() -> None:
    with op.get_context().autocommit_block():
        for table in TABLES:
            op.drop_index(
                f"ix_{table}_author_id_created_at",
                table_name=table,
                postgresql_concurrently=True,
                if_exists=True,
            )
