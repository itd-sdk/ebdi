"""Hourly counters of what the scrapers saved, for the admin charts

Counts gather in memory and go to the database at most once a minute, in the
session of the save that brings them, so they commit together with it.
"""

from collections import Counter, defaultdict
from datetime import datetime, timedelta
from threading import Lock

from sqlalchemy.dialects.postgresql import insert

from app.schemas import Activity
from app.services.db import Session

FLUSH_EVERY = timedelta(minutes=1)
FIELDS = ("users_found", "users_updated", "posts_found", "posts_updated", "comments_found")

pending: defaultdict[datetime, Counter] = defaultdict(Counter)
flushed_at = datetime.now()
lock = Lock()


def add(db: Session, field: str, amount: int = 1) -> None:
    global flushed_at
    if amount <= 0:
        return
    assert field in FIELDS, field
    now = datetime.now()
    with lock:
        pending[now.replace(minute=0, second=0, microsecond=0)][field] += amount
        if now - flushed_at < FLUSH_EVERY:
            return
        rows = [{"hour": hour, **counts} for hour, counts in pending.items()]
        pending.clear()
        flushed_at = now
    for row in rows:
        stmt = insert(Activity).values({field: 0 for field in FIELDS} | row)
        db.execute(
            stmt.on_conflict_do_update(
                index_elements=["hour"],
                set_={f: getattr(Activity, f) + stmt.excluded[f] for f in row if f != "hour"},
            )
        )
