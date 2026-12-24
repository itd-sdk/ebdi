from datetime import date, datetime, timedelta
from enum import Enum
from time import time
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from itd import User as ItdUser
from itd.exceptions import NotFoundError, TargetUserBannedError
from pydantic import BaseModel
from sqlalchemy import and_, func, or_
from sqlalchemy.dialects.postgresql import array

from app.routers.api.ebdi.dates import LocalDatetime
from app.routers.api.ebdi.protocol import NewUserBody
from app.routers.api.ebdi.storage import set_user_exists
from app.schemas import User, UserProfileSnapshot, UserSnapshot
from app.services.db import Session, get_db
from app.services.emoji import normalize_emoji
from app.services.graph import build_around, full_graph_file
from app.services.history import PROFILE_FIELDS, record_changes, user_state
from app.services.limiter import get_limiter
from app.services.registration import Source, approximate_registrations

router = APIRouter(prefix="/users")


class UserResponse(NewUserBody):
    id: int
    user_id: UUID
    created_at: LocalDatetime | None = None
    found_at: LocalDatetime
    updated_at: LocalDatetime | None = None
    has_itdp: bool
    exists: bool
    position: int = 0
    rank: int | None = None
    # set when итд keeps only the month of created_at: the day of the first
    # trace in that month, the user registered on it or earlier
    registered_approx: date | None = None
    registered_approx_by: Source | None = None


def user_responses(db: Session, users: list[User]) -> list[UserResponse]:
    registrations = approximate_registrations(db, users)
    result = []
    for user in users:
        response = UserResponse.model_validate(user, from_attributes=True)
        if (registration := registrations.get(user.user_id)) is not None:
            response.registered_approx = registration.day
            response.registered_approx_by = registration.source
        result.append(response)
    return result


class UserRankResponse(BaseModel):
    total: int
    place: int | None = None
    to_next: int | None = None
    to_top_100: int | None = None


class UserRanksResponse(BaseModel):
    followers: UserRankResponse
    following: UserRankResponse
    posts: UserRankResponse


class UserOrder(Enum):
    followers = "followers_count"
    following = "following_count"
    posts_count = "posts_count"
    found_at = "found_at"
    updated_at = "updated_at"


def apply_filters(query, clan, verified, has_itdp, exists):
    if clan:
        query = query.where(User.avatar == normalize_emoji(clan))
    if verified is not None:
        query = query.where(User.verified == verified)
    if has_itdp is not None:
        query = query.where(User.has_itdp == has_itdp)
    if exists is not None:
        query = query.where(User.exists == exists)
    return query


def order_column(order: UserOrder):
    """The list always goes from the biggest value, the columns are never empty"""
    return getattr(User, order.value).desc()


def build_users_query(
    db: Session,
    order: UserOrder,
    clan: str | None,
    verified: bool | None,
    has_itdp: bool | None,
    exists: bool | None
):
    query = apply_filters(db.query(User), clan, verified, has_itdp, exists)
    return query.order_by(order_column(order), User.id)


def rank_users(
    db: Session,
    users: list[User],
    order: UserOrder,
    offset: int,
    clan: str | None = None,
    verified: bool | None = None,
    has_itdp: bool | None = None,
    exists: bool | None = None
) -> list[UserResponse]:
    col = getattr(User, order.value)
    first = users[0]
    value = getattr(first, order.value)
    # rows ahead of the batch, ties broken by id to match the ordering
    ahead = or_(col > value, and_(col == value, User.id < first.id))
    base = (
        apply_filters(
            db.query(func.count(User.id)).where(User.exists.is_(True)),
            clan,
            verified,
            has_itdp,
            exists
        )
        .where(ahead)
        .scalar()
    )

    result = user_responses(db, users)
    rank = base + 1
    for i, (user, response) in enumerate(zip(users, result)):
        response.position = offset + i + 1
        if user.exists:
            response.rank = rank
            rank += 1
    return result


@router.get("", response_model=list[UserResponse])
@get_limiter().limit("15/minute")
def api_get_ebdi_users(
    request: Request,
    offset: int = 0,
    order: UserOrder = UserOrder.followers,
    clan: str | None = None,
    verified: bool | None = None,
    has_itdp: bool | None = None,
    exists: bool | None = None,
    db: Session = Depends(get_db)
):
    start = time()
    query = build_users_query(db, order, clan, verified, has_itdp, exists)
    users = query.offset(offset).limit(100).all()
    if not users:
        return []

    res = rank_users(
        db, users, order, offset, clan, verified, has_itdp, exists
    )
    print(time() - start)
    return res


class Connections(Enum):
    followers = "followers"
    following = "following"


class ConnectionUser(BaseModel):
    id: int
    username: str
    display_name: str
    avatar: str
    verified: bool
    followers_count: int


class ConnectionsResponse(BaseModel):
    total: int
    users: list[ConnectionUser]


@router.get("/{id}/connections", response_model=ConnectionsResponse)
@get_limiter().limit("60/minute")
def api_get_ebdi_user_connections(
    request: Request,
    id: int,
    kind: Connections,
    offset: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
    db: Session = Depends(get_db)
):
    """Followers or follows, from both sides like the graph edges: a follow is
    kept in the follower's `following` or in the followed one's `followers`"""
    user = db.query(User).where(User.id == id).first()
    if user is None:
        raise HTTPException(404, "user not found")
    if kind == Connections.followers:
        linked = or_(
            User.user_id.in_(user.followers),
            User.following.op("@>")(array([user.user_id]))
        )
    else:
        linked = or_(
            User.user_id.in_(user.following),
            User.followers.op("@>")(array([user.user_id]))
        )
    query = db.query(User).where(linked).where(User.id != user.id)
    users = (
        query.order_by(User.followers_count.desc(), User.id)
        .offset(offset)
        .limit(limit)
        .all()
    )
    return ConnectionsResponse(
        total=query.count(),
        users=[ConnectionUser.model_validate(u, from_attributes=True) for u in users]
    )


@router.get("/{id}/ranks")
@get_limiter().limit("20/minute")
def api_get_ebdi_user_ranks(request: Request, id: int, db: Session = Depends(get_db)):
    start = time()
    user = db.query(User).where(User.id == id).first()
    if user is None:
        raise HTTPException(detail="not found", status_code=404)

    if not user.exists:
        return UserRanksResponse(
            followers=UserRankResponse(total=user.followers_count),
            following=UserRankResponse(total=user.following_count),
            posts=UserRankResponse(total=user.posts_count)
        )

    def rank_for(column, value: int) -> UserRankResponse:
        # ties broken by id to match the list ordering
        ahead = (
            db.query(func.count(User.id))
            .where(User.exists.is_(True))
            .where(or_(column > value, and_(column == value, User.id < id)))
            .scalar()
        )
        next_value = (
            db.query(func.min(column))
            .where(User.exists.is_(True))
            .where(column > value)
            .scalar()
        )
        place = ahead + 1
        top_100 = None
        if place > 100:
            top_100 = (
                db.query(column)
                .where(User.exists.is_(True))
                .order_by(column.desc(), User.id)
                .offset(99)
                .limit(1)
                .scalar()
            )
        return UserRankResponse(
            total=value,
            place=place,
            to_next=(next_value - value) if next_value is not None else None,
            to_top_100=(top_100 - value) if top_100 is not None else None
        )

    print(time() - start)

    return UserRanksResponse(
        followers=rank_for(User.followers_count, user.followers_count),
        following=rank_for(User.following_count, user.following_count),
        posts=rank_for(User.posts_count, user.posts_count)
    )


@router.post("/{id}/refresh")
@get_limiter().limit("5/minute")
def api_post_ebdi_users_refresh(
    request: Request, id: int, db: Session = Depends(get_db)
):
    db_user = db.query(User).where(User.id == id).first()
    if not db_user:
        return JSONResponse({"detail": "user not found"}, 404)

    before = user_state(db_user)
    try:
        user = ItdUser(db_user.user_id)
        for i in NewUserBody.model_fields:
            if i in ("followers", "following", "created_at", "avatar"):
                continue
            if i == "last_seen" and user.last_seen:
                db_user.last_seen = user.last_seen.unit.value
            elif i == "user_id":
                db_user.user_id = user.id
            else:
                setattr(db_user, i, getattr(user, i))
    except (NotFoundError, TargetUserBannedError):
        set_user_exists(db, db_user, False)
    else:
        set_user_exists(db, db_user, True)
    finally:
        now = datetime.now()
        db_user.updated_at = now
        record_changes(db, db_user, before, now)
        db.commit()
    return user_responses(db, [db_user])[0]


class HistoryPoint(BaseModel):
    t: LocalDatetime
    followers: int
    following: int
    posts: int
    exists: bool


class HistoryResponse(BaseModel):
    points: list[HistoryPoint]
    # last time the user was seen existing and the first time it was gone
    deleted_between: tuple[LocalDatetime | None, LocalDatetime] | None = None


@router.get("/{id}/history", response_model=HistoryResponse)
@get_limiter().limit("20/minute")
def api_get_ebdi_user_history(request: Request, id: int, db: Session = Depends(get_db)):
    user = db.query(User).where(User.id == id).first()
    if not user:
        return JSONResponse({"detail": "user not found"}, 404)

    points = [
        HistoryPoint(
            t=s.recorded_at,
            followers=s.followers_count,
            following=s.following_count,
            posts=s.posts_count,
            exists=s.exists
        )
        for s in db.query(UserSnapshot)
        .where(UserSnapshot.user_id == user.user_id)
        .order_by(UserSnapshot.recorded_at)
    ]
    # the current state is the last known point even if it was never snapshotted
    # points carry the server offset, the column is naive local time
    updated_at = user.updated_at.astimezone()
    if not points or points[-1].t < updated_at:
        points.append(
            HistoryPoint(
                t=user.updated_at,
                followers=user.followers_count,
                following=user.following_count,
                posts=user.posts_count,
                exists=user.exists
            )
        )

    deleted_between = None
    if not user.exists:
        alive = [point.t for point in points if point.exists]
        last_alive = alive[-1] if alive else None
        first_gone = next(
            (
                point.t
                for point in points
                if not point.exists and (last_alive is None or point.t > last_alive)
            ),
            updated_at
        )
        deleted_between = (last_alive, first_gone)
    return HistoryResponse(points=points, deleted_between=deleted_between)


class ProfileChange(BaseModel):
    field: str  # username, display_name, bio or banner
    old: str | None
    new: str | None


class ProfileEvent(BaseModel):
    t: LocalDatetime
    changes: list[ProfileChange]


class ProfileState(BaseModel):
    t: LocalDatetime
    username: str | None = None
    display_name: str | None = None
    avatar: str | None = None  # the clan never changes, it is the current one
    bio: str | None = None
    banner: str | None = None
    # from the earliest counter snapshot
    followers: int | None = None
    following: int | None = None
    posts: int | None = None


class ProfileHistoryResponse(BaseModel):
    events: list[ProfileEvent]  # newest first
    initial: ProfileState  # the earliest known value of every field


def same_value(old: str | None, new: str | None) -> bool:
    return (old or "") == (new or "")


@router.get("/{id}/profile-history", response_model=ProfileHistoryResponse)
@get_limiter().limit("20/minute")
def api_get_ebdi_user_profile_history(
    request: Request, id: int, db: Session = Depends(get_db)
):
    user = db.query(User).where(User.id == id).first()
    if not user:
        return JSONResponse({"detail": "user not found"}, 404)

    first_counters = (
        db.query(UserSnapshot)
        .where(UserSnapshot.user_id == user.user_id)
        .order_by(UserSnapshot.recorded_at)
        .first()
    )
    counters = {
        "followers": (first_counters or user).followers_count,
        "following": (first_counters or user).following_count,
        "posts": (first_counters or user).posts_count
    }
    snapshots = (
        db.query(UserProfileSnapshot)
        .where(UserProfileSnapshot.user_id == user.user_id)
        .order_by(UserProfileSnapshot.recorded_at)
        .all()
    )
    if not snapshots:
        current = {field: getattr(user, field) for field in PROFILE_FIELDS}
        initial = ProfileState(
            t=user.updated_at, avatar=user.avatar, **current, **counters
        )
        return ProfileHistoryResponse(events=[], initial=initial)

    known: dict[str, str | None] = {}
    first: dict[str, str | None] = {}
    events = []
    for snapshot in snapshots:
        changes = []
        # a backup without a field says nothing about it, the field keeps its value
        for field in PROFILE_FIELDS:
            if field not in snapshot.data:
                continue
            value = snapshot.data[field]
            if field not in known:
                first[field] = value
            elif not same_value(known[field], value):
                changes.append(ProfileChange(field=field, old=known[field], new=value))
            known[field] = value
        if changes:
            events.append(ProfileEvent(t=snapshot.recorded_at, changes=changes))
    events.reverse()
    initial = ProfileState(
        t=snapshots[0].recorded_at, avatar=user.avatar, **first, **counters
    )
    return ProfileHistoryResponse(events=events, initial=initial)


@router.get("/search")
def api_get_ebdi_user_search(
    query: str,
    order: UserOrder = UserOrder.followers,
    db: Session = Depends(get_db)
):
    pattern = f"%{query.replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_')}%"
    col = getattr(User, order.value)
    users = (
        db.query(User)
        .where(
            or_(
                User.username.ilike(pattern, escape="\\"),
                User.display_name.ilike(pattern, escape="\\")
            )
        )
        .order_by(order_column(order), User.id)
        .limit(20)
        .all()
    )

    result = user_responses(db, users)
    for user, response in zip(users, result):
        value = getattr(user, order.value)
        ahead = col > value
        # search results are scattered across the list, each needs its own count
        condition = or_(ahead, and_(col == value, User.id < user.id))
        response.position = db.query(func.count(User.id)).where(condition).scalar() + 1
        if user.exists:
            response.rank = (
                db.query(func.count(User.id))
                .where(User.exists.is_(True))
                .where(condition)
                .scalar()
                + 1
            )
    return {"results": result}


@router.get("/count")
def api_get_user_count(request: Request, db: Session = Depends(get_db)):
    if datetime.now() - request.app.state.users_count_updated_at > timedelta(hours=1):
        request.app.state.users_count = db.query(User).count()
        request.app.state.users_count_updated_at = datetime.now()
    return {"count": request.app.state.users_count}


GRAPH_HEADERS = {"Content-Encoding": "gzip", "Cache-Control": "no-cache"}


@router.get("/graph")
def api_get_users_graph(
    request: Request, user: str | None = None, db: Session = Depends(get_db)
):
    """Binary graph (see services/graph.py): every user, or the ones around `user`"""
    if user is not None:
        root = (
            db.query(User.id)
            .where(func.lower(User.username) == user.lower())
            .where(or_(User.followers_count > 0, User.following_count > 0))
            .first()
        )
        if root is None:
            raise HTTPException(404, "user not in graph")
        around = build_around(db, root.id)
        return Response(
            around.data,
            media_type="application/octet-stream",
            headers={
                **GRAPH_HEADERS,
                "X-Graph-Depth": str(around.depth),
                "X-Graph-Limited": "1" if around.limited else "0",
            },
        )

    path = full_graph_file()
    stat = path.stat()
    etag = f'"{stat.st_mtime_ns:x}-{stat.st_size:x}"'
    # the browser keeps the graph and only asks whether it changed
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers={"ETag": etag, **GRAPH_HEADERS})
    return FileResponse(
        path,
        media_type="application/octet-stream",
        headers={"ETag": etag, **GRAPH_HEADERS},
    )


# after the fixed paths (/search, /count, /graph), an int id would swallow them
@router.get("/{id}", response_model=UserResponse)
@get_limiter().limit("60/minute")
def api_get_ebdi_user(request: Request, id: int, db: Session = Depends(get_db)):
    user = db.query(User).where(User.id == id).first()
    if user is None:
        raise HTTPException(404, "user not found")
    return user_responses(db, [user])[0]
