"""drop variation selectors from the clans of old users

Users created before the avatar was normalized, or restored from backups,
keep their clan with VS15/VS16 and do not match the same clan without them.

Revision ID: f4b8c2d6e1a7
Revises: e9a3c5d7b2f4
Create Date: 2026-12-13

"""

from typing import Sequence, Union

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "f4b8c2d6e1a7"
down_revision: Union[str, Sequence[str], None] = "e9a3c5d7b2f4"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # translate drops the characters that have no replacement
    op.get_bind().execute(
        sa.text(
            "UPDATE users SET avatar = translate(avatar, :selectors, '') "
            "WHERE avatar <> translate(avatar, :selectors, '')"
        ),
        {"selectors": "︎️"},
    )


def downgrade() -> None:
    # the original forms are not kept, they are the same clans anyway
    pass
