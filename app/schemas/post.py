from datetime import datetime
from typing import TYPE_CHECKING
from uuid import UUID

from sqlalchemy import ARRAY, Index, Integer, Text, func, text, true
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.services.db import Base

if TYPE_CHECKING:
    from app.schemas.comment import Comment


class Post(Base):
    __tablename__ = "posts"
    __table_args__ = (
        Index(
            "ix_posts_content_trgm",
            "content",
            postgresql_using="gin",
            postgresql_ops={"content": "gin_trgm_ops"}
        ),
        # the first trace of a user, for approximate registration days
        Index("ix_posts_author_id_created_at", "author_id", "created_at"),
        # the feed shows the newest first and the posts without a date last
        Index("ix_posts_created_at_desc", text("created_at desc nulls last")),
        Index(
            "ix_posts_poll_updated_at",
            "poll_updated_at",
            postgresql_where=text("poll_question is not null"),
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True, index=True)
    post_id: Mapped[UUID] = mapped_column(unique=True)
    author_id: Mapped[UUID] = mapped_column(index=True)
    created_at: Mapped[datetime | None] = mapped_column()
    edited_at: Mapped[datetime | None]
    found_at: Mapped[datetime] = mapped_column(server_default=func.now(), index=True)
    updated_at: Mapped[datetime] = mapped_column(
        server_default=func.now(), onupdate=func.now()
    )
    content: Mapped[str] = mapped_column(Text, default="")
    red_pens: Mapped[list] = mapped_column(JSONB, default=list)
    red_pen_authors: Mapped[list[str]] = mapped_column(ARRAY(Text))
    correctors: Mapped[list] = mapped_column(JSONB, default=list)
    spans: Mapped[list] = mapped_column(JSONB, default=list)
    attachments: Mapped[list] = mapped_column(JSONB, default=list)
    # indexed for the popular feed sorts
    likes_count: Mapped[int] = mapped_column(default=0, index=True)
    comments_count: Mapped[int] = mapped_column(default=0, index=True)
    reposts_count: Mapped[int] = mapped_column(default=0, index=True)
    views_count: Mapped[int] = mapped_column(default=0, index=True)
    poll_question: Mapped[str | None] = mapped_column(Text)
    poll_options: Mapped[list[str] | None] = mapped_column(ARRAY(Text))
    poll_multiple: Mapped[bool | None]
    # votes of each option in the order of poll_options, without the site
    # account's own vote; None until the site read them (services/polls.py)
    poll_votes: Mapped[list[int] | None] = mapped_column(ARRAY(Integer))
    poll_total_votes: Mapped[int | None]  # voters, below the sum in multiple choice
    poll_updated_at: Mapped[datetime | None]  # the poll votes queue order
    dominant: Mapped[str | None]  # dominant emoji
    original_post_id: Mapped[UUID | None] = mapped_column(
        index=True
    )  # posts.post_id, for reposts
    wall_recipient_id: Mapped[UUID | None] = mapped_column(index=True)
    exists: Mapped[bool] = mapped_column(default=True, server_default=true())
    deleted_at: Mapped[datetime | None]  # when exists became false
    # apps.id of the client that last created or changed it, None for the site
    app_id: Mapped[int | None] = mapped_column(index=True)
    found_app_id: Mapped[int | None]  # the client that sent it first, never changes
    # set by revoking that app until an honest client sees it again:
    # "created" is removed when missing, "changed" is marked deleted
    recheck: Mapped[str | None]

    # top-level comments only, replies are available via Comment.replies
    comments: Mapped[list["Comment"]] = relationship(
        primaryjoin="and_(Post.post_id == Comment.post_id, Comment.parent_id.is_(None))",
        order_by="Comment.created_at",
        viewonly=True
    )
