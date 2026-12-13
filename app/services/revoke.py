"""Revoking a client app: its token and what it wrote, all or since a moment.

A snapshot holds the whole state, not a difference, so undoing an app is
removing its snapshots and returning each user to the latest one left,
unless a later snapshot of another app already replaced the app's state.

Posts and comments keep no earlier versions, so the ones the app saved wait
for a recheck by honest clients: the profiles they are shown on get a full
pass. What the app made up is hidden at once and removed if the recheck does
not find it, what existed before is marked deleted as usual.
"""

from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

from sqlalchemy import and_, case, func, not_, true

from app.schemas import Comment, Post, User, UserProfileSnapshot, UserSnapshot
from app.services.db import Session
from app.services.history import PROFILE_FIELDS
from app.services.user_content import set_user_exists

CHUNK = 5000
RECHECK_CREATED = "created"  # made up by the revoked app if the recheck misses it
RECHECK_CHANGED = "changed"  # existed before, a missing one was deleted


@dataclass
class RevokeResult:
    snapshots: int = 0  # history records removed
    restored: int = 0  # users returned to an earlier state
    deleted: int = 0  # users the app created that nobody else confirmed
    posts: int = 0  # posts waiting for a recheck
    comments: int = 0  # comments waiting for a recheck
    removed: int = 0  # made up posts and comments no client can recheck, removed
    profiles: int = 0  # profiles queued for a full pass


def restore_counters(db: Session, user: User, snapshot: UserSnapshot) -> None:
    user.followers_count = snapshot.followers_count
    user.following_count = snapshot.following_count
    user.posts_count = snapshot.posts_count
    if user.exists != snapshot.exists:
        # the user's posts and comments follow, as on a real deletion
        set_user_exists(db, user, snapshot.exists, snapshot.recorded_at)


def restore_profile(db: Session, user: User, snapshot: UserProfileSnapshot) -> None:
    for field in PROFILE_FIELDS:
        if field in snapshot.data:  # old backups lack some fields
            setattr(user, field, snapshot.data[field])


def chunks(items: list) -> list[list]:
    return [items[i : i + CHUNK] for i in range(0, len(items), CHUNK)]


def latest_snapshots(db: Session, model, user_ids: list[UUID]) -> dict:
    rows = (
        db.query(model)
        .distinct(model.user_id)
        .where(model.user_id.in_(user_ids))
        .order_by(model.user_id, model.recorded_at.desc())
    )
    return {row.user_id: row for row in rows}


def flag_content(db: Session, app_id: int, since: datetime | None) -> tuple[int, int]:
    """Mark what the app saved for a recheck, returns (posts, comments)"""
    now = datetime.now()
    counts = []
    for model in (Post, Comment):
        touched = db.query(model).where(model.app_id == app_id)
        found = model.found_app_id == app_id
        if since is not None:
            touched = touched.where(model.updated_at >= since)
            found = and_(found, model.found_at >= since)
        # made up content disappears at once, the recheck brings back what is real
        hidden = touched.where(found).update(
            {
                model.recheck: RECHECK_CREATED,
                model.deleted_at: case((model.exists, now), else_=model.deleted_at),
                model.exists: False,
            },
            synchronize_session=False,
        )
        changed = touched.where(not_(found)).update(
            {model.recheck: RECHECK_CHANGED}, synchronize_session=False
        )
        counts.append(hidden + changed)
    return counts[0], counts[1]


def queue_rechecks(db: Session, app_id: int) -> tuple[int, int]:
    """Give the profiles of the flagged content a full pass.

    Returns (profiles queued, made up posts and comments removed because
    their profile can not be checked).
    """
    owner = func.coalesce(Post.wall_recipient_id, Post.author_id)
    flagged_posts = db.query(owner).where(
        Post.app_id == app_id, Post.recheck.is_not(None)
    )
    flagged_comments = (
        db.query(owner)
        .join(Comment, Comment.post_id == Post.post_id)
        .where(Comment.app_id == app_id, Comment.recheck.is_not(None))
    )
    owners = [row[0] for row in flagged_posts.union(flagged_comments)]
    reachable: set[UUID] = set()
    for chunk in chunks(owners):
        reachable.update(
            user_id
            for (user_id,) in db.query(User.user_id)
            .where(User.user_id.in_(chunk))
            .where(User.exists.is_(True))
        )
        db.query(User).where(User.user_id.in_(chunk)).where(
            User.exists.is_(True)
        ).update({User.posts_recheck: True}, synchronize_session=False)

    # no pass can confirm content on a missing profile
    unreachable = [user_id for user_id in owners if user_id not in reachable]
    removed = 0
    for chunk in chunks(unreachable):
        on_profiles = db.query(Post.post_id).where(owner.in_(chunk)).scalar_subquery()
        for query in (
            db.query(Comment).where(Comment.post_id.in_(on_profiles)),
            db.query(Post).where(owner.in_(chunk)),
        ):
            model = query.column_descriptions[0]["entity"]
            query = query.where(model.app_id == app_id, model.recheck.is_not(None))
            removed += query.where(model.recheck == RECHECK_CREATED).delete(
                synchronize_session=False
            )
            query.update({model.recheck: None}, synchronize_session=False)
    return len(reachable), removed


def revoke_app(db: Session, app_id: int, since: datetime | None = None) -> RevokeResult:
    """Undo what the app wrote since `since` (everything for None) in the
    session, the caller commits"""
    result = RevokeResult()
    restored: set[UUID] = set()
    without_records: set[UUID] = set()
    for model, restore in (
        (UserSnapshot, restore_counters),
        (UserProfileSnapshot, restore_profile),
    ):
        window = model.recorded_at >= since if since is not None else true()
        revoked_at = dict(
            db.query(model.user_id, func.max(model.recorded_at))
            .where(model.app_id == app_id, window)
            .group_by(model.user_id)
        )
        result.snapshots += (
            db.query(model)
            .where(model.app_id == app_id, window)
            .delete(synchronize_session=False)
        )
        for chunk in chunks(list(revoked_at)):
            latest = latest_snapshots(db, model, chunk)
            users = db.query(User).where(User.user_id.in_(chunk))
            for user in users:
                snapshot = latest.get(user.user_id)
                if snapshot is None:
                    without_records.add(user.user_id)
                elif snapshot.recorded_at < revoked_at[user.user_id]:
                    restore(db, user, snapshot)
                    restored.add(user.user_id)

    # a user is created with both kinds of records, one left by another app
    # means it confirmed the user exists
    created = []
    for chunk in chunks(list(without_records)):
        confirmed = {
            user_id
            for model in (UserSnapshot, UserProfileSnapshot)
            for (user_id,) in db.query(model.user_id).where(model.user_id.in_(chunk))
        }
        created.extend(user_id for user_id in chunk if user_id not in confirmed)
    for chunk in chunks(created):
        result.deleted += (
            db.query(User)
            .where(User.user_id.in_(chunk))
            .delete(synchronize_session=False)
        )
    restored.difference_update(created)

    # the update time goes back to the last state that stays, so the
    # scrapers refresh these users soon
    for chunk in chunks(list(restored)):
        last: dict[UUID, datetime] = {}
        for model in (UserSnapshot, UserProfileSnapshot):
            for user_id, moment in (
                db.query(model.user_id, func.max(model.recorded_at))
                .where(model.user_id.in_(chunk))
                .group_by(model.user_id)
            ):
                last[user_id] = max(moment, last.get(user_id, moment))
        for user in db.query(User).where(User.user_id.in_(chunk)):
            if user.user_id in last:
                user.updated_at = last[user.user_id]
    result.restored = len(restored)

    result.posts, result.comments = flag_content(db, app_id, since)
    result.profiles, result.removed = queue_rechecks(db, app_id)
    return result
