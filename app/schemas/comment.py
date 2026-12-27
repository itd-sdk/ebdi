from datetime import datetime
from uuid import UUID

from sqlalchemy import ForeignKey, Index, Text, func, text, true
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.services.db import Base


class Comment(Base):
    __tablename__ = "comments"
    __table_args__ = (
        Index(
            "ix_comments_content_trgm",
            "content",
            postgresql_using="gin",
            postgresql_ops={"content": "gin_trgm_ops"}
        ),
        # the first trace of a user, for approximate registration days
        Index("ix_comments_author_id_created_at", "author_id", "created_at"),
        # the feed shows the newest first and the comments without a date last
        Index("ix_comments_created_at_desc", text("created_at desc nulls last")),
    )

    id: Mapped[int] = mapped_column(primary_key=True, index=True)
    comment_id: Mapped[UUID] = mapped_column(unique=True)
    post_id: Mapped[UUID] = mapped_column(
        ForeignKey("posts.post_id", ondelete="CASCADE"), index=True
    )
    parent_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("comments.comment_id", ondelete="CASCADE"), index=True
    )  # set for replies
    author_id: Mapped[UUID] = mapped_column(index=True)
    reply_to_id: Mapped[UUID | None] = mapped_column(
        index=True
    )  # user being replied to
    created_at: Mapped[datetime | None] = mapped_column()
    found_at: Mapped[datetime] = mapped_column(server_default=func.now(), index=True)
    content: Mapped[str] = mapped_column(Text, default="")
    attachments: Mapped[list] = mapped_column(JSONB, default=list)
    likes_count: Mapped[int] = mapped_column(default=0, index=True)
    replies_count: Mapped[int] = mapped_column(default=0, index=True)
    exists: Mapped[bool] = mapped_column(default=True, server_default=true())
    deleted_at: Mapped[datetime | None]  # when exists became false
    updated_at: Mapped[datetime | None]  # last saved by a client, None before 2026-12
    # apps.id of the client that last created or changed it, None for the site
    app_id: Mapped[int | None] = mapped_column(index=True)
    found_app_id: Mapped[int | None]  # the client that sent it first, never changes
    # set by revoking that app until an honest client sees it again:
    # "created" is removed when missing, "changed" is marked deleted
    recheck: Mapped[str | None]

    replies: Mapped[list["Comment"]] = relationship(
        order_by="Comment.created_at", viewonly=True
    )
