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
from urllib.parse import urlsplit

FIXTURE = re.compile(r"http://127\.0\.0\.1:[1-9][0-9]{0,4}/fixture/[a-z0-9-]+")
LIVE = re.compile(r"https://chatgpt\.com/c/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
OUTCOMES = {"NOT_SENT", "CLICKED_UNVERIFIED", "UNKNOWN"}
TERMINAL = OUTCOMES | {"EXPIRED", "CANCELLED"}
TAB_GATES = {"TARGET_CLOSED", "TARGET_URL_NOT_VISIBLE", "TARGET_URL_CHANGED",
             "TARGET_STILL_ACTIVE", "TARGET_DISCARDED", "TARGET_LOADING",
             "DUPLICATE_TARGET_TABS", "TARGET_NOT_UNIQUE", "EDITOR_INITIALIZING",
             "EDITOR_PROBE_REJECTED", "EDITOR_WAIT_EXPIRED"}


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
    if "target" not in {row["name"] for row in db.execute("PRAGMA table_info(jobs)")}:
        db.execute("BEGIN IMMEDIATE")
        if "target" not in {row["name"] for row in db.execute("PRAGMA table_info(jobs)")}:
            db.execute("ALTER TABLE jobs ADD COLUMN target TEXT")
        db.commit()
    return db


def direct_target(value):
    """Resolve a ChatGPT conversation link, never an arbitrary web destination."""
    if not isinstance(value, str) or not value or len(value) > 4096 or any(
            char.isspace() or ord(char) < 32 or ord(char) == 127 for char in value):
        raise ValueError("expected an https://chatgpt.com conversation URL")
    parts = urlsplit(value)
    if parts.scheme != "https" or parts.netloc.lower() != "chatgpt.com":
        raise ValueError("expected an https://chatgpt.com conversation URL")
    path = parts.path.lower()
    project_link = re.fullmatch(r"/g/[a-z0-9_-]+(/c/[0-9a-f-]+)", path)
    if project_link:
        path = project_link[1]
    result = "https://chatgpt.com" + path
    if not LIVE.fullmatch(result):
        raise ValueError("expected an existing ChatGPT conversation URL, not a share link")
    return result


def target_allowed(cfg, url):
    if cfg.get("direct_url") is True:
        return isinstance(url, str) and LIVE.fullmatch(url) is not None
    return url in (cfg.get("routes") or {"default": cfg["url"]}).values()


def config(state):
    value = json.loads((state / "config.json").read_text(encoding="utf-8"))
    mode, url = value["mode"], value["url"]
    pattern = {"fixture": FIXTURE, "live": LIVE}.get(mode)
    if not pattern or not pattern.fullmatch(url):
        raise ValueError("invalid configured destination")
    if "direct_url" in value and (value["direct_url"] is not True or mode != "live" or
                                  value.get("background_tab") is not True or value.get("continuous") is not True):
        raise ValueError("direct URLs require live background continuous mode")
    if "routes" in value:
        routes = value["routes"]
        if not (value.get("background_tab") is True and value.get("continuous") is True):
            raise ValueError("named destinations require explicit background continuous mode")
        if not isinstance(routes, dict) or not routes or len(routes) > 100:
            raise ValueError("invalid address book")
        if any(not re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,59}", name) or not isinstance(path, str)
               or not pattern.fullmatch(path) for name, path in routes.items()):
            raise ValueError("invalid alias or destination URL")
        if len(set(routes.values())) != len(routes) or url not in routes.values():
            raise ValueError("duplicate or missing default destination")
    return value


def expire(db):
    now = time.time()
    db.execute("""UPDATE jobs SET status='EXPIRED',text=NULL,finished=?,reason='NO_CLAIM'
        WHERE status='QUEUED' AND expires<=?""", (now, now))
    db.execute("""UPDATE jobs SET status='UNKNOWN',text=NULL,finished=?,reason='NO_RESULT'
        WHERE status='CLAIMED' AND claimed<=?""", (now, now - 45))


def operate(state, request, arm):
    cfg = config(state)
    op = request.get("op")
    if op == "arm":
        if arm:
            return {"ok": False}
        if cfg.get("background_tab") is True:
            pattern = "https://chatgpt.com/*" if cfg["mode"] == "live" else "http://127.0.0.1/*"
            if request.get("origin") != pattern or request.get("version") != 6:
                return {"ok": False}
            continuous = cfg.get("continuous") is True
            arm.update(url=cfg["url"], until=float("inf") if continuous else time.monotonic() + 120,
                       lazy=True, continuous=continuous, routes=cfg.get("routes"), direct=cfg.get("direct_url"))
            heartbeat(state, arm, "WAITING_FOR_JOB")
            return {"ok": True, "backgroundUrl": cfg["url"], "continuous": continuous}
        if request.get("url") != cfg["url"]:
            return {"ok": False}
        arm.update(url=cfg["url"], until=time.monotonic() + 120)
        heartbeat(state, arm, "ARMED")
        return {"ok": True}
    if (not arm or cfg["url"] != arm.get("url") or cfg.get("routes") != arm.get("routes") or
            cfg.get("direct_url") != arm.get("direct")):
        return {"ok": False}
    target = arm.get("activeTarget", cfg["url"])
    if request.get("url") != (cfg["url"] if op == "pending" else target):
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
        if op == "pending" and arm.get("lazy") and not arm.get("job") and time.monotonic() < arm["until"]:
            heartbeat(state, arm, "WAITING_FOR_JOB")
            row = db.execute("SELECT id,target FROM jobs WHERE status='QUEUED'").fetchone()
            if not row:
                return {"ok": True, "pendingId": None}
            destination = row["target"] or cfg["url"]
            if not target_allowed(cfg, destination):
                return {"ok": False}
            if (arm.get("routes") or arm.get("direct")) and not row["target"]:
                return {"ok": False}
            arm["pendingId"] = row["id"]
            arm["activeTarget"] = destination
            return {"ok": True, "pendingId": row["id"], "pendingUrl": destination}
        if op == "claim":
            if arm.get("job") or time.monotonic() >= arm["until"]:
                return {"ok": False}
            heartbeat(state, arm, "TARGET_READY")
            row = db.execute("SELECT id,text,target FROM jobs WHERE status='QUEUED'").fetchone()
            if arm.get("lazy") and (not row or row["id"] != request.get("expectedId") or row["id"] != arm.get("pendingId")
                                    or (row["target"] or cfg["url"]) != target):
                return {"ok": True, "pendingChanged": True}
            if not row:
                return {"ok": True}
            key = uuid.uuid4().hex
            db.execute("UPDATE jobs SET status='CLAIMED',lease=?,claimed=? WHERE id=?",
                       (key, time.time(), row["id"]))
            arm["job"] = row["id"]
            return {"ok": True, "job": {"id": row["id"], "text": row["text"], "lease": key}}
        if op == "receipt" and arm.get("job") == request.get("id") and arm.get("job"):
            row = db.execute("SELECT id FROM jobs WHERE id=? AND lease=? AND status='CLAIMED'",
                             (arm["job"],request.get("lease"))).fetchone()
            if not row:
                return {"ok":False}
            marker = state / ("confirmed-" + row["id"] + ".json")
            value = json.loads(marker.read_text(encoding="utf-8")) if marker.exists() else {}
            return {"ok":True,"confirmed":value.get("url") == target}
        if op == "finish" and request.get("id") == arm.get("job") and arm.get("job"):
            outcome, reason = request.get("outcome"), request.get("reason")
            if outcome not in OUTCOMES or not isinstance(reason, str) or not re.fullmatch(r"[A-Z_]{1,48}", reason):
                return {"ok": False}
            cur = db.execute("""UPDATE jobs SET status=?,reason=?,finished=?,text=NULL
                WHERE id=? AND lease=? AND status='CLAIMED'""",
                (outcome, reason, time.time(), request["id"], request.get("lease")))
            repeat = cur.rowcount == 1 and arm.get("continuous") is True and (
                outcome == "CLICKED_UNVERIFIED" and reason == "BACKGROUND_TAB_CLOSED")
            if repeat:
                arm.pop("job", None)
                arm.pop("activeTarget", None)
                arm.pop("pendingId", None)
                heartbeat(state, arm, "WAITING_FOR_JOB")
            return {"ok": cur.rowcount == 1, "repeat": repeat}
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


def enqueue(state, message, alias=None, *, url=None):
    if not message.strip() or len(message.encode("utf-8")) > 8192 or "\x00" in message:
        raise ValueError("message must contain 1–8192 UTF-8 bytes and no NUL")
    cfg = config(state)
    routes = cfg.get("routes")
    if url is not None:
        if cfg.get("direct_url") is not True or alias is not None:
            raise ValueError("select direct mode and provide just one recipient")
        destination = direct_target(url)
    elif routes is not None:
        if not isinstance(alias, str) or alias.lower() not in routes:
            raise ValueError("select a registered recipient alias or pass --url")
        destination = routes[alias.lower()]
    elif alias is not None:
        raise ValueError("address book is not configured")
    elif cfg.get("direct_url") is True:
        raise ValueError("pass --url to select a recipient")
    else:
        destination = cfg["url"]
    with contextlib.closing(database(state)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        expire(db)
        if db.execute("SELECT 1 FROM jobs WHERE status IN ('QUEUED','CLAIMED')").fetchone():
            raise ValueError("one request is already in progress")
        key, now = uuid.uuid4().hex, time.time()
        db.execute("INSERT INTO jobs(id,text,status,expires,queued,target) VALUES(?,?,'QUEUED',?,?,?)",
                   (key, message, now + 90, now, destination))
        return {"id": key, "status": "QUEUED", "target": destination}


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
    target = send.add_mutually_exclusive_group()
    target.add_argument("--to", help="Optional recipient alias from the local address book")
    target.add_argument("--url", help="ChatGPT conversation URL (no address book lookup)")
    sub.add_parser("contacts")
    confirm = sub.add_parser("confirm-delivery")
    confirm.add_argument("id")
    confirm.add_argument("url")
    confirm.add_argument("user_message_id")
    confirm.add_argument("assistant_message_id")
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
            result = enqueue(state, raw.decode("utf-8"), args.to, url=args.url)
        elif args.action == "contacts":
            result = {"contacts":config(state).get("routes",{})}
        elif args.action == "confirm-delivery":
            cfg = config(state)
            if (not re.fullmatch(r"[a-f0-9]{32}",args.id) or not target_allowed(cfg, args.url)
                or args.user_message_id == args.assistant_message_id):
                raise ValueError("invalid delivery confirmation")
            for ident in (args.user_message_id,args.assistant_message_id):
                if str(uuid.UUID(ident)) != ident:
                    raise ValueError("expected canonical message ID")
            with contextlib.closing(database(state)) as db, db:
                db.execute("BEGIN IMMEDIATE")
                expire(db)
                row = db.execute("SELECT target FROM jobs WHERE id=? AND status='CLAIMED'",(args.id,)).fetchone()
                if not row or (row["target"] or cfg["url"]) != args.url:
                    raise ValueError("request is no longer in progress")
                tmp = state / ("confirmation-" + uuid.uuid4().hex + ".tmp")
                with tmp.open("x", encoding="utf-8") as file:
                    json.dump({"url":args.url,"user":args.user_message_id,"assistant":args.assistant_message_id},file)
                tmp.replace(state / ("confirmed-" + args.id + ".json"))
            result = {"confirmed":args.id}
        else:
            result = status(state, args.id, args.action == "cancel")
        print(json.dumps(result, ensure_ascii=True))
    except (OSError, ValueError, sqlite3.Error, KeyError, TypeError) as err:
        parser.exit(2, f"{err}\n")


if __name__ == "__main__":
    main()
