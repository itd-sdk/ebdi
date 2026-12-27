"""Poll votes, read with the site's own ИТД account

ИТД shows the votes only to an account that voted, so the site account
votes once for a random option and its own vote is taken out of the counts.
"""

from dataclasses import dataclass
from datetime import datetime, timedelta
from os import getenv
from random import choice
from threading import Event, Thread

from itd import Post as ItdPost
from itd.exceptions import NotFoundError, TargetUserBannedError
from sqlalchemy import func, or_, select

from app.logger import get_logger
from app.schemas import Post
from app.services.db import new_session

l = get_logger("polls")


@dataclass
class PollVotes:
    options: list[str]
    votes: list[int]  # per option, without the site's vote
    total: int  # voters, without the site


def poll_votes(itd_post: ItdPost) -> PollVotes | None:
    """Votes of the post's poll, voting first when the site account has not yet"""
    poll = itd_post.poll
    if poll is None:
        return None
    if not poll.is_voted:
        # a random option, always the first one would skew every poll the same way;
        # through the poll itself: Post.vote asserts the poll, and an unvoted Poll is
        # falsy (its __bool__ is is_voted), so it always failed with "No poll"
        poll.vote(choice(poll.options), client=itd_post.client)
        itd_post.refresh()
        poll = itd_post.poll
        if poll is None or not poll.is_voted:
            return None
    own = set(poll.voted_option_ids)
    return PollVotes(
        options=[option.text for option in poll.options],
        votes=[option.votes - int(option.id in own) for option in poll.options],
        total=max(0, poll.total_votes - 1),
    )


def save_poll_votes(post: Post, votes: PollVotes | None) -> None:
    if votes is None:
        return
    # options are stored in the order the votes come in
    post.poll_options = votes.options
    post.poll_votes = votes.votes
    post.poll_total_votes = votes.total
    post.poll_updated_at = datetime.now()


# --- the background queue, separate from the scraper clients


def worker_enabled() -> bool:
    return getenv("EBDI_POLLS", "1") != "0"


def recheck_after() -> timedelta:
    return timedelta(hours=float(getenv("EBDI_POLLS_RECHECK_HOURS", "6")))


def request_delay() -> float:
    return float(getenv("EBDI_POLLS_DELAY", "10"))


def next_poll_post(db) -> Post | None:
    """A poll never read first (newest found first), then the longest unread one"""
    stale = datetime.now() - recheck_after()
    return db.scalars(
        select(Post)
        .where(Post.poll_question.is_not(None), Post.exists.is_(True))
        .where(or_(Post.poll_updated_at.is_(None), Post.poll_updated_at < stale))
        .order_by(Post.poll_updated_at.asc().nulls_first(), Post.found_at.desc())
        .limit(1)
    ).first()


def update_next_poll() -> bool:
    """Read one poll, False when the queue is empty"""
    with new_session() as db:
        post = next_poll_post(db)
        if post is None:
            return False
        try:
            save_poll_votes(post, poll_votes(ItdPost(post.post_id)))
        except (NotFoundError, TargetUserBannedError):
            pass  # the scrapers mark the post deleted, here it only leaves the queue
        except Exception as error:
            l.warning("poll of post %s failed: %r", post.post_id, error)
        # read or not, the post goes to the end of the queue
        post.poll_updated_at = func.now()
        db.commit()
        return True


stop_worker = Event()


def run_worker() -> None:
    l.info("poll votes worker started")
    while not stop_worker.is_set():
        try:
            busy = update_next_poll()
        except Exception as error:  # the database went away, try again later
            l.warning("poll votes worker: %r", error)
            busy = False
        stop_worker.wait(request_delay() if busy else 60)


def start_worker() -> None:
    if worker_enabled():
        Thread(target=run_worker, name="poll-votes", daemon=True).start()
