"""Approximate registration days.

итд lost the exact registration time of most users: only the month is kept,
the time is noon of the 1st in UTC. A user registered not later than their
first known trace, so when that trace falls in the registration month its day
stands in for the lost one.
"""

from dataclasses import dataclass
from datetime import date, datetime, time, timezone
from typing import Literal
from uuid import UUID

from sqlalchemy import bindparam, text
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.dialects.postgresql import UUID as PG_UUID

from app.schemas import User
from app.services.db import Session

PLACEHOLDER = time(12, 0)
Source = Literal["post", "comment", "history", "found"]

# the indexes on (author_id, created_at) and (user_id, recorded_at) give each
# minimum with a single index probe
EARLIEST = text(
    """
    select ids.id,
        (select min(created_at) from posts where author_id = ids.id),
        (select min(created_at) from comments where author_id = ids.id),
        least(
            (select min(recorded_at) from user_snapshots where user_id = ids.id),
            (select min(recorded_at) from user_profile_snapshots
                where user_id = ids.id)
        )
    from unnest(:ids) as ids(id)
    """
).bindparams(bindparam("ids", type_=ARRAY(PG_UUID(as_uuid=True))))


@dataclass
class Registration:
    day: date
    source: Source  # the first trace the day comes from


def registration_month(created_at: datetime | None) -> date | None:
    """First day of the month when only the month is known"""
    if created_at is None:
        return None
    # older rows keep the placeholder as is, newer ones in the local time
    for value in (created_at, created_at.astimezone(timezone.utc)):
        if value.day == 1 and value.time() == PLACEHOLDER:
            return date(value.year, value.month, 1)
    return None


def next_month(day: date) -> date:
    return date(day.year + day.month // 12, day.month % 12 + 1, 1)


def approximate_registrations(
    db: Session, users: list[User]
) -> dict[UUID, Registration]:
    months = {
        user.user_id: month
        for user in users
        if (month := registration_month(user.created_at)) is not None
    }
    if not months:
        return {}
    found = {user.user_id: user.found_at for user in users}
    rows = db.execute(EARLIEST, {"ids": list(months)}).all()

    result = {}
    for user_id, post, comment, history in rows:
        traces: list[tuple[datetime, Source]] = [
            (value, source)
            for value, source in (
                (post, "post"),
                (comment, "comment"),
                (history, "history"),
                (found[user_id], "found"),
            )
            if value is not None
        ]
        at, source = min(traces, key=lambda trace: trace[0])
        month = months[user_id]
        if at.date() >= next_month(month):
            continue  # only the month is known
        # a trace hours before the month is a time zone shift, not a day
        result[user_id] = Registration(max(at.date(), month), source)
    return result
