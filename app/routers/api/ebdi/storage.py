"""Saving scraped posts and comments, shared by the websocket and refresh endpoints"""

from collections.abc import Iterator
from uuid import UUID

from sqlalchemy import func, literal_column
from sqlalchemy.dialects.postgresql import insert

from app.routers.api.ebdi.protocol import CommentBody
from app.schemas import Comment, Post
from app.services import activity
from app.services.db import Session
from app.services.revoke import RECHECK_CREATED
from app.services.user_content import set_user_exists  # noqa: F401, re-exported


def flatten_comments(
    comments: list[CommentBody], post_id: UUID, parent_id: UUID | None = None
) -> Iterator[dict]:
    # parents always go before their replies so the parent_id fk is satisfied
    for comment in comments:
        replies_count = comment.replies_count
        if replies_count is None:
            replies_count = len(comment.replies)
        yield {
            **comment.model_dump(exclude={"replies"}),
            "replies_count": replies_count,
            "post_id": post_id,
            "parent_id": parent_id
        }
        yield from flatten_comments(comment.replies, post_id, comment.comment_id)


# written on insert only, a row keeps the client that found it
INSERT_ONLY = {"found_app_id"}


def upsert(db: Session, model: type[Post] | type[Comment], key: str, rows: list[dict]):
    inserted = 0
    # chunks keep a single statement below the postgres bind parameters limit
    for i in range(0, len(rows), 1000):
        stmt = insert(model).values(rows[i : i + 1000])
        result = db.execute(
            stmt.on_conflict_do_update(
                index_elements=[key],
                set_={
                    c: stmt.excluded[c]
                    for c in rows[0]
                    if c != key and c not in INSERT_ONLY
                }
            # xmax is 0 only in a freshly inserted row
            ).returning(literal_column("xmax = 0"))
        )
        inserted += sum(1 for (new,) in result if new)
    table = "posts" if model is Post else "comments"
    activity.add(db, f"{table}_found", inserted)
    if model is Post:
        activity.add(db, "posts_updated", len(rows) - inserted)


def save_comments(
    db: Session,
    post_id: UUID,
    comments: list[CommentBody],
    complete: bool,
    app_id: int | None = None,
) -> int:
    """Upsert the comment tree, returns how many stored comments were marked deleted.

    complete means the tree holds every comment of the post, so stored comments
    missing in it were deleted. app_id is the client that sent the tree.
    """
    # same comment can come twice (pagination shifts), one insert
    # with duplicate keys fails, so keep the first occurrence
    rows: dict[UUID, dict] = {}
    for row in flatten_comments(comments, post_id):
        rows.setdefault(
            row["comment_id"],
            {
                **row,
                "exists": True,
                "deleted_at": None,
                "app_id": app_id,
                "found_app_id": app_id,
                "updated_at": func.now(),
                "recheck": None,
            },
        )
    upsert(db, Comment, "comment_id", list(rows.values()))
    if not complete:
        return 0
    missing = (
        db.query(Comment)
        .where(Comment.post_id == post_id)
        .where(Comment.comment_id.not_in(rows.keys()))
    )
    # a comment a revoked app made up is removed, there is nothing to keep
    missing.where(Comment.recheck == RECHECK_CREATED).delete(synchronize_session=False)
    missing.where(Comment.recheck.is_not(None)).update(
        {Comment.recheck: None}, synchronize_session=False
    )
    return missing.where(Comment.exists.is_(True)).update(
        {
            Comment.exists: False,
            Comment.deleted_at: func.now(),
            Comment.app_id: app_id,
            Comment.updated_at: func.now(),
        },
        synchronize_session=False,
    )
