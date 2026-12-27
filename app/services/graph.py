"""Follow graph of the users, packed into a binary for the graph page

Layout, little-endian:
    header   magic "EBDG", version, nodes, edges, strings length (uint32 each)
    ids      int32[nodes]
    followers, following   int32[nodes]
    edges    uint32[edges * 2], pairs of node indices
    verified uint8[nodes]
    strings  utf-8, per node: username US display_name US avatar RS
"""

import gzip
from array import array
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from os import getenv, replace
from pathlib import Path
from struct import pack
from threading import Lock, Thread
from time import time

from sqlalchemy import text

from app.services.db import Session, new_session

MAGIC = b"EBDG"
VERSION = 1
UNIT_SEPARATOR = "\x1f"
RECORD_SEPARATOR = "\x1e"
BATCH = 5000

# users with at least one follow, the same set the full graph is built from
ACTIVE = "(followers_count > 0 or following_count > 0)"
NODE_COLUMNS = (
    "{p}id, {p}username, {p}display_name, {p}followers_count, {p}following_count, "
    "{p}verified, {p}avatar"
)


@dataclass
class GraphNode:
    id: int
    username: str | None
    display_name: str | None
    followers: int
    following: int
    verified: bool
    avatar: str | None


def clean(value: str | None) -> str:
    return (value or "").replace(UNIT_SEPARATOR, " ").replace(RECORD_SEPARATOR, " ")


class GraphWriter:
    """Packs nodes and edges into flat arrays, the full graph has millions of edges"""

    def __init__(self) -> None:
        self.ids = array("i")
        self.followers = array("i")
        self.following = array("i")
        self.verified = bytearray()
        self.strings: list[str] = []
        self.edges = array("I")

    def add_nodes(self, rows: Iterable[Sequence]) -> None:
        for id, username, display_name, followers, following, verified, avatar in rows:
            self.ids.append(id)
            self.followers.append(followers or 0)
            self.following.append(following or 0)
            self.verified.append(1 if verified else 0)
            self.strings.append(
                clean(username) + UNIT_SEPARATOR + clean(display_name)
                + UNIT_SEPARATOR + clean(avatar) + RECORD_SEPARATOR
            )

    def add_edges(self, pairs: Iterable[Sequence[int]]) -> None:
        for source, target in pairs:
            self.edges.append(source)
            self.edges.append(target)

    def to_bytes(self) -> bytes:
        for values in (self.ids, self.followers, self.following, self.edges):
            assert values.itemsize == 4
        strings = "".join(self.strings).encode()
        header = pack(
            "<4s4I", MAGIC, VERSION, len(self.ids), len(self.edges) // 2, len(strings)
        )
        # array() is native-endian, every server this runs on is little-endian
        return b"".join(
            (
                header,
                self.ids.tobytes(),
                self.followers.tobytes(),
                self.following.tobytes(),
                self.edges.tobytes(),
                bytes(self.verified),
                strings,
            )
        )


# --- the full graph, rebuilt in the background and kept as a gzipped file

# users linked by follows, each pair once, with the node indices the binary uses
FULL_EDGES = f"""
    create temp table graph_edges on commit drop as
    with active as (
        select id, user_id, following, followers from users where {ACTIVE}
    )
    select distinct least(a.id, b.id) as source, greatest(a.id, b.id) as target
    from active a
    cross join lateral unnest(a.following || a.followers) as linked(user_id)
    join active b on b.user_id = linked.user_id
    where a.id <> b.id
"""
FULL_NODES = """
    create temp table graph_nodes on commit drop as
    select id, (row_number() over (order by id) - 1)::int as index
    from (select source as id from graph_edges union select target from graph_edges) ids
"""


def build_full_graph(db: Session) -> bytes:
    db.execute(text(FULL_EDGES))
    db.execute(text(FULL_NODES))
    writer = GraphWriter()
    nodes = db.execute(
        text(
            f"select {NODE_COLUMNS.format(p='u.')} "
            "from graph_nodes n join users u on u.id = n.id order by n.index"
        ),
        execution_options={"yield_per": BATCH},
    )
    for rows in nodes.partitions(BATCH):
        writer.add_nodes(rows)
    edges = db.execute(
        text(
            "select s.index, t.index from graph_edges e "
            "join graph_nodes s on s.id = e.source "
            "join graph_nodes t on t.id = e.target"
        ),
        execution_options={"yield_per": BATCH},
    )
    for rows in edges.partitions(BATCH):
        writer.add_edges(rows)
    db.rollback()  # drops the temp tables
    return writer.to_bytes()


def cache_file() -> Path:
    # read on use, .env is loaded after the routers are imported
    return Path(getenv("EBDI_GRAPH_CACHE", "cache/graph.bin.gz"))


def cache_ttl() -> int:
    return int(getenv("EBDI_GRAPH_TTL", "3600"))


build_lock = Lock()


def rebuild_cache() -> None:
    with build_lock, new_session() as db:
        data = gzip.compress(build_full_graph(db), compresslevel=6)
    path = cache_file()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_bytes(data)
    replace(tmp, path)


def rebuild_in_background() -> None:
    if build_lock.locked():
        return
    Thread(target=rebuild_cache, daemon=True).start()


def warm_cache() -> None:
    path = cache_file()
    if not path.exists() or time() - path.stat().st_mtime > cache_ttl():
        rebuild_in_background()


def full_graph_file() -> Path:
    """The cached graph file, a stale one is served while a fresh one is built"""
    path = cache_file()
    if not path.exists():
        # the first request waits for the build, the ones during it wait on the lock
        if build_lock.locked():
            with build_lock:
                pass
        if not path.exists():
            rebuild_cache()
    elif time() - path.stat().st_mtime > cache_ttl():
        rebuild_in_background()
    return path


# --- the graph around one user, built on request

DEPTH = 3
# an account with more links than this is popular: it is shown, but its own
# links are not followed, they would pull in most of the graph
HUB_LINKS = 300
MAX_NODES = 3000

NEIGHBOURS = """
    select distinct b.id, b.followers_count
    from users a
    cross join lateral unnest(a.following || a.followers) as linked(user_id)
    join users b on b.user_id = linked.user_id
    where a.id = any(:ids) and b.id <> a.id
        and (b.followers_count > 0 or b.following_count > 0)
"""
AROUND_EDGES = """
    with picked as (
        select id, user_id, following, followers from users where id = any(:ids)
    )
    select distinct least(a.id, b.id), greatest(a.id, b.id)
    from picked a
    cross join lateral unnest(a.following || a.followers) as linked(user_id)
    join picked b on b.user_id = linked.user_id
    where a.id <> b.id
"""


@dataclass
class Around:
    data: bytes
    depth: int  # levels actually reached
    limited: bool  # MAX_NODES cut the last level


def links_count(db: Session, ids: list[int]) -> dict[int, int]:
    rows = db.execute(
        text(
            "select id, coalesce(cardinality(following), 0) "
            "+ coalesce(cardinality(followers), 0) from users where id = any(:ids)"
        ),
        {"ids": ids},
    )
    return {id: count for id, count in rows}


def build_around(db: Session, root_id: int) -> Around:
    picked = [root_id]
    seen = {root_id}
    frontier = [root_id]
    depth = 0
    limited = False
    while depth < DEPTH and frontier:
        rows = db.execute(text(NEIGHBOURS), {"ids": frontier}).all()
        level = [(id, followers) for id, followers in rows if id not in seen]
        if not level:
            break
        depth += 1
        room = MAX_NODES - len(picked)
        if len(level) > room:
            # the most followed users of the level stay, the rest is cut
            level.sort(key=lambda row: row[1], reverse=True)
            level = level[:room]
            limited = True
        added = [id for id, _ in level]
        picked.extend(added)
        seen.update(added)
        if limited:
            break
        counts = links_count(db, added)
        frontier = [id for id in added if counts.get(id, 0) <= HUB_LINKS]

    index = {id: i for i, id in enumerate(picked)}
    nodes = db.execute(
        text(f"select {NODE_COLUMNS.format(p='')} from users where id = any(:ids)"),
        {"ids": picked},
    ).all()
    nodes.sort(key=lambda row: index[row[0]])
    writer = GraphWriter()
    writer.add_nodes(nodes)
    edges = db.execute(text(AROUND_EDGES), {"ids": picked})
    writer.add_edges((index[a], index[b]) for a, b in edges)
    return Around(gzip.compress(writer.to_bytes(), compresslevel=6), depth, limited)
