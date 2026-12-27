from datetime import datetime

from sqlalchemy.orm import Mapped, mapped_column

from app.services.db import Base


class Activity(Base):
    """What the scrapers saved in an hour, every save counts, not only the last
    one of a row: the admin charts"""

    __tablename__ = "activity"

    hour: Mapped[datetime] = mapped_column(primary_key=True)
    users_found: Mapped[int] = mapped_column(default=0, server_default="0")
    users_updated: Mapped[int] = mapped_column(default=0, server_default="0")
    posts_found: Mapped[int] = mapped_column(default=0, server_default="0")
    posts_updated: Mapped[int] = mapped_column(default=0, server_default="0")
    comments_found: Mapped[int] = mapped_column(default=0, server_default="0")
