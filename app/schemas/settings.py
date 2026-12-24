from sqlalchemy import ARRAY, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.services.db import Base


class Settings(Base):
    __tablename__ = "settings"

    id: Mapped[int] = mapped_column(primary_key=True, default=1)
    search_cursor: Mapped[str] = mapped_column(default="aa")
    # longer prefixes under a search that hit the result limit, the last one goes next
    search_queue: Mapped[list[str]] = mapped_column(
        ARRAY(Text), default=list, server_default="{}"
    )
