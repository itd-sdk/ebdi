"""index the users' found and updated dates, the list sorts by them

Revision ID: a6d2f8b4c3e9
Revises: f4b8c2d6e1a7
Create Date: 2026-12-13

"""

from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a6d2f8b4c3e9"
down_revision: Union[str, Sequence[str], None] = "f4b8c2d6e1a7"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_index("ix_users_found_at", "users", ["found_at"])
    op.create_index("ix_users_updated_at", "users", ["updated_at"])


def downgrade() -> None:
    op.drop_index("ix_users_updated_at", table_name="users")
    op.drop_index("ix_users_found_at", table_name="users")
