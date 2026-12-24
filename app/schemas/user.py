from datetime import datetime
from uuid import UUID

from sqlalchemy import ARRAY, Index, false, func
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.services.db import Base


class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        # who follows a user: their id inside the other users' arrays
        Index("ix_users_following_gin", "following", postgresql_using="gin"),
        Index("ix_users_followers_gin", "followers", postgresql_using="gin"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, index=True)
    user_id: Mapped[UUID] = mapped_column(unique=True)
    found_at: Mapped[datetime] = mapped_column(server_default=func.now(), index=True)
    updated_at: Mapped[datetime] = mapped_column(
        server_default=func.now(), onupdate=func.now(), index=True
    )
    created_at: Mapped[datetime | None]
    username: Mapped[str] = mapped_column(index=True)
    display_name: Mapped[str]
    followers_count: Mapped[int]
    following_count: Mapped[int]
    posts_count: Mapped[int] = mapped_column(index=True)
    verified: Mapped[bool]
    has_itdp: Mapped[bool] = mapped_column(default=False)
    following: Mapped[list[UUID]] = mapped_column(ARRAY(PG_UUID(as_uuid=True)))
    followers: Mapped[list[UUID]] = mapped_column(ARRAY(PG_UUID(as_uuid=True)))
    avatar: Mapped[str] = mapped_column(default="?")
    exists: Mapped[bool] = mapped_column(default=True)
    deleted_at: Mapped[datetime | None]  # when exists became false
    bio: Mapped[str | None]
    banner: Mapped[str | None]
    last_seen: Mapped[str | None]
    posts_updated_at: Mapped[datetime | None] = mapped_column(index=True)
    # a revoked app touched posts on the profile, the next pass is a full one
    posts_recheck: Mapped[bool] = mapped_column(default=False, server_default=false())
