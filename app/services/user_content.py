"""Deleting and restoring a user together with their posts and comments.

Nothing is removed from the database: the user's posts and comments are marked
deleted with the user's own deleted_at. Restoring the user clears only the
marks with that exact time, content deleted before the user stays deleted.
"""

from datetime import datetime
from uuid import UUID

from app.schemas import Comment, Post, User
from app.services.db import Session

CONTENT = (Post, Comment)


def hide_user_content(db: Session, user_id: UUID, at: datetime) -> int:
    hidden = 0
    for model in CONTENT:
        hidden += (
            db.query(model)
            .where(model.author_id == user_id)
            .where(model.exists.is_(True))
            .update(
                {model.exists: False, model.deleted_at: at}, synchronize_session=False
            )
        )
    return hidden


def restore_user_content(db: Session, user_id: UUID, at: datetime) -> int:
    restored = 0
    for model in CONTENT:
        restored += (
            db.query(model)
            .where(model.author_id == user_id)
            .where(model.exists.is_(False))
            .where(model.deleted_at == at)
            .update(
                {model.exists: True, model.deleted_at: None}, synchronize_session=False
            )
        )
    return restored


def set_user_exists(
    db: Session, user: User, exists: bool, at: datetime | None = None
) -> None:
    """Keep deleted_at and the user's content in step with exists.

    at is when the user was deleted, now by default.
    """
    if exists:
        if not user.exists and user.deleted_at is not None:
            restore_user_content(db, user.user_id, user.deleted_at)
        user.deleted_at = None
    else:
        if user.exists or user.deleted_at is None:
            user.deleted_at = at or datetime.now()
        # content saved after the deletion gets the same mark
        hide_user_content(db, user.user_id, user.deleted_at)
    user.exists = exists
