"""One-shot, local Native Messaging bridge. Standard library only."""
import argparse
import contextlib
import json
import re
import sqlite3
import struct
import sys
import time
import uuid
from pathlib import Path

FIXTURE = re.compile(r"http://127\.0\.0\.1:[1-9][0-9]{0,4}/fixture/[a-z0-9-]+")
LIVE = re.compile(r"https://chatgpt\.com/c/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
OUTCOMES = {"NOT_SENT", "CLICKED_UNVERIFIED", "UNKNOWN"}
TERMINAL = OUTCOMES | {"EXPIRED", "CANCELLED"}
TAB_GATES = {"TARGET_CLOSED", "TARGET_URL_NOT_VISIBLE", "TARGET_URL_CHANGED",
             "TARGET_STILL_ACTIVE", "TARGET_DISCARDED", "TARGET_LOADING",
             "DUPLICATE_TARGET_TABS", "TARGET_NOT_UNIQUE"}


def heartbeat(state, arm, reason, min_interval=1):
    """Write codes only; no addresses, conversation content or tab identifiers."""
    now = time.time()
    if arm.get("last_reason") == reason and now - arm.get("last_report", 0) < min_interval:
        return
    row = {"state": reason, "at": now}
    tmp = state / ("readiness-" + uuid.uuid4().hex + ".tmp")
    try:
        with tmp.open("x", encoding="utf-8") as file:
            json.dump(row, file)
        tmp.replace(state / "readiness.json")
    except OSError:
        with contextlib.suppress(OSError):
            tmp.unlink(missing_ok=True)
        return
    arm.update(last_reason=reason, last_report=now)


def database(state):
    if not state.is_dir():
        raise ValueError("use init to create an explicit local state directory")
    db = sqlite3.connect(state / "jobs.db", timeout=3)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA secure_delete=ON")
    db.execute("""CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY, text TEXT, status TEXT NOT NULL, expires REAL NOT NULL,
        lease TEXT, queued REAL NOT NULL, claimed REAL, finished REAL, reason TEXT
    )""")
    return db


def config(state):
    value = json.loads((state / "config.json").read_text(encoding="utf-8"))
    mode, url = value["mode"], value["url"]
    pattern = {"fixture": FIXTURE, "live": LIVE}.get(mode)
    if not pattern or not pattern.fullmatch(url):
        raise ValueError("invalid configured destination")
    return value


def expire(db):
    now = time.time()
    db.execute("""UPDATE jobs SET status='EXPIRED',text=NULL,finished=?,reason='NO_CLAIM'
        WHERE status='QUEUED' AND expires<=?""", (now, now))
    db.execute("""UPDATE jobs SET status='UNKNOWN',text=NULL,finished=?,reason='NO_RESULT'
        WHERE status='CLAIMED' AND claimed<=?""", (now, now - 20))


def operate(state, request, arm):
    cfg = config(state)
    op = request.get("op")
    if op == "arm":
        if arm or request.get("url") != cfg["url"]:
            return {"ok": False}
        arm.update(url=cfg["url"], until=time.monotonic() + 120)
        heartbeat(state, arm, "ARMED")
        return {"ok": True}
    if not arm or request.get("url") != arm.get("url") or cfg["url"] != arm.get("url"):
        return {"ok": False}
    if op == "inspect":
        reason = request.get("reason")
        if reason not in TAB_GATES or time.monotonic() >= arm["until"]:
            return {"ok": False}
        heartbeat(state, arm, reason)
        return {"ok": True}
    with contextlib.closing(database(state)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        expire(db)
        if op == "claim":
            if arm.get("job") or time.monotonic() >= arm["until"]:
                return {"ok": False}
            heartbeat(state, arm, "TARGET_READY")
            row = db.execute("SELECT id,text FROM jobs WHERE status='QUEUED'").fetchone()
            if not row:
                return {"ok": True}
            key = uuid.uuid4().hex
            db.execute("UPDATE jobs SET status='CLAIMED',lease=?,claimed=? WHERE id=?",
                       (key, time.time(), row["id"]))
            arm["job"] = row["id"]
            return {"ok": True, "job": {"id": row["id"], "text": row["text"], "lease": key}}
        if op == "finish" and request.get("id") == arm.get("job") and arm.get("job"):
            outcome, reason = request.get("outcome"), request.get("reason")
            if outcome not in OUTCOMES or not isinstance(reason, str) or not re.fullmatch(r"[A-Z_]{1,48}", reason):
                return {"ok": False}
            cur = db.execute("""UPDATE jobs SET status=?,reason=?,finished=?,text=NULL
                WHERE id=? AND lease=? AND status='CLAIMED'""",
                (outcome, reason, time.time(), request["id"], request.get("lease")))
            return {"ok": cur.rowcount == 1}
    return {"ok": False}


def native(state):
    arm = {}
    reader, writer = sys.stdin.buffer, sys.stdout.buffer
    while True:
        size = reader.read(4)
        if not size:
            return
        if len(size) != 4:
            raise ValueError("invalid native message header")
        length, = struct.unpack("=I", size)
        if not 0 < length <= 64 * 1024:
            raise ValueError("native message exceeds limit")
        data = reader.read(length)
        if len(data) != length:
            raise ValueError("incomplete native message")
        try:
            request = json.loads(data)
            result = operate(state, request, arm) if isinstance(request, dict) else {"ok": False}
        except (OSError, ValueError, sqlite3.Error, KeyError, TypeError):
            result = {"ok": False}
        reply = json.dumps(result, ensure_ascii=True).encode("ascii")
        writer.write(struct.pack("=I", len(reply)) + reply)
        writer.flush()


def enqueue(state, message):
    if not message.strip() or len(message.encode("utf-8")) > 8192 or "\x00" in message:
        raise ValueError("message must contain 1–8192 UTF-8 bytes and no NUL")
    cfg = config(state)
    with contextlib.closing(database(state)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        expire(db)
        if db.execute("SELECT 1 FROM jobs WHERE status IN ('QUEUED','CLAIMED')").fetchone():
            raise ValueError("one request is already in progress")
        key, now = uuid.uuid4().hex, time.time()
        db.execute("INSERT INTO jobs(id,text,status,expires,queued) VALUES(?,?,'QUEUED',?,?)",
                   (key, message, now + 90, now))
        return {"id": key, "status": "QUEUED", "target": cfg["url"]}


def status(state, key, cancel=False):
    with contextlib.closing(database(state)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        expire(db)
        if cancel:
            db.execute("""UPDATE jobs SET status='CANCELLED',text=NULL,finished=?,reason='USER_CANCELLED'
                WHERE id=? AND status='QUEUED'""", (time.time(), key))
        row = db.execute("SELECT id,status,queued,claimed,finished,reason FROM jobs WHERE id=?", (key,)).fetchone()
        if not row:
            raise ValueError("unknown request")
        return dict(row)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--state", required=True, type=Path)
    sub = parser.add_subparsers(dest="action", required=True)
    init = sub.add_parser("init")
    init.add_argument("url")
    init.add_argument("--live", action="store_true")
    sub.add_parser("native")
    sub.add_parser("ready")
    send = sub.add_parser("send")
    send.add_argument("--file", type=Path, help="UTF-8 message file, defaults to stdin")
    for action in ("status", "cancel"):
        sub.add_parser(action).add_argument("id")
    args = parser.parse_args()
    state = args.state.resolve()
    try:
        if args.action == "init":
            mode, pattern = ("live", LIVE) if args.live else ("fixture", FIXTURE)
            if not pattern.fullmatch(args.url):
                raise ValueError("expected exact configured test URL for this mode, without query or fragment")
            state.mkdir(mode=0o700, parents=True, exist_ok=True)
            with (state / "config.json").open("x", encoding="utf-8") as file:
                json.dump({"mode": mode, "url": args.url}, file)
            result = {"configured": mode, "target": args.url}
        elif args.action == "native":
            native(state)
            return
        elif args.action == "ready":
            file = state / "readiness.json"
            result = json.loads(file.read_text(encoding="utf-8")) if file.exists() else {"state": "NO_ARM_CONTACT"}
            if "at" in result:
                result["age_seconds"] = round(time.time() - result["at"], 1)
        elif args.action == "send":
            if args.file is not None:
                with args.file.open("rb") as file:
                    raw = file.read(8193)
            else:
                raw = sys.stdin.buffer.read(8193)
            result = enqueue(state, raw.decode("utf-8"))
        else:
            result = status(state, args.id, args.action == "cancel")
        print(json.dumps(result, ensure_ascii=True))
    except (OSError, ValueError, sqlite3.Error, KeyError, TypeError) as err:
        parser.exit(2, f"{err}\n")


if __name__ == "__main__":
    main()
