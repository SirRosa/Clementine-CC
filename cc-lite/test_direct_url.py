import contextlib
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from bridge import enqueue, operate, status

HOME = "https://chatgpt.com/c/00000000-0000-0000-0000-000000000001"
FIRST = "https://chatgpt.com/c/00000000-0000-0000-0000-000000000002"
SECOND = "https://chatgpt.com/c/00000000-0000-0000-0000-000000000003"
USER_ID = "00000000-0000-0000-0000-000000000004"
REPLY_ID = "00000000-0000-0000-0000-000000000005"


class DirectURLTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=Path(__file__).parent)
        self.addCleanup(temp.cleanup)
        self.state = Path(temp.name)
        self.configure()

    def configure(self, direct=True, routes=None):
        value = {"url": HOME, "mode": "live", "background_tab": True, "continuous": True}
        if direct:
            value["direct_url"] = True
        if routes is not None:
            value["routes"] = routes
        (self.state / "config.json").write_text(json.dumps(value), encoding="utf-8")

    def op(self, arm, operation, url=HOME, **args):
        return operate(self.state, dict(op=operation, url=url, **args), arm)

    def cli(self, *args, data=None):
        return subprocess.run(
            [sys.executable, "-B", str(Path(__file__).with_name("bridge.py")), "--state", str(self.state), *args],
            input=data, capture_output=True, check=False)

    def test_two_unregistered_destinations_one_arm(self):
        arm = {}
        self.assertTrue(self.op(arm, "arm", origin="https://chatgpt.com/*", version=6)["ok"])
        for url, given, body in [
            (FIRST, FIRST + "?messageId=" + USER_ID, "Hello\nline 2."),
            (SECOND, SECOND.replace("/c/", "/g/g-p-example/c/") + "#latest", "Zażółć gęślą jaźń 🌿"),
        ]:
            queued = self.cli("send", "--url", given, data=body.encode("utf-8"))
            self.assertEqual(queued.returncode, 0, queued.stderr)
            key = json.loads(queued.stdout)["id"]
            self.assertEqual(self.op(arm, "pending"), {"ok": True, "pendingId": key, "pendingUrl": url})
            self.assertFalse(self.op(arm, "claim", HOME, expectedId=key)["ok"])
            self.assertTrue(self.op(arm, "claim", url, expectedId="wrong")["pendingChanged"])
            job = self.op(arm, "claim", url, expectedId=key)["job"]
            self.assertEqual(job["text"], body)
            self.assertNotEqual(self.cli("confirm-delivery", key, HOME, USER_ID, REPLY_ID).returncode, 0)
            self.assertEqual(self.cli("confirm-delivery", key, url, USER_ID, REPLY_ID).returncode, 0)
            self.assertTrue(self.op(arm, "receipt", url, id=key, lease=job["lease"])["confirmed"])
            self.assertTrue(self.op(arm, "finish", url, id=key, lease=job["lease"],
                                    outcome="CLICKED_UNVERIFIED", reason="BACKGROUND_TAB_CLOSED")["repeat"])
            self.assertEqual(status(self.state, key)["reason"], "BACKGROUND_TAB_CLOSED")
        self.assertIsNone(self.op(arm, "pending")["pendingId"])

    def test_refuses_foreign_and_nonconversation_links(self):
        tail = FIRST.split("/c/")[1]
        bad = ["https://example.com/c/" + tail, HOME.replace("https:", "http:"),
               HOME.replace("chatgpt.com", "chatgpt.com.evil.example"), HOME.replace("/c/", "/share/"),
               HOME.replace("chatgpt.com", "someone@chatgpt.com"), HOME.replace("chatgpt.com", "chatgpt.com:443"),
               HOME + "/extra", HOME + "\n", "https://chatgpt.com/", "javascript:alert(1)"]
        for url in bad:
            with self.subTest(url=url), self.assertRaises(ValueError):
                enqueue(self.state, "message", url=url)

    def test_alias_mode_remains_optional_and_direct_mode_explicit(self):
        self.configure(False, {"test": HOME})
        self.assertNotEqual(self.cli("send", "--url", FIRST, data=b"x").returncode, 0)
        self.assertEqual(enqueue(self.state, "message", "test")["target"], HOME)

    def test_direct_never_falls_back_to_home(self):
        with self.assertRaises(ValueError):
            enqueue(self.state, "message")
        with self.assertRaises(ValueError):
            enqueue(self.state, "message", "test", url=FIRST)

    def test_database_target_is_checked_again(self):
        arm = {}
        self.op(arm, "arm", origin="https://chatgpt.com/*", version=6)
        key = enqueue(self.state, "message", url=FIRST)["id"]
        import sqlite3
        with contextlib.closing(sqlite3.connect(self.state / "jobs.db")) as db, db:
            db.execute("UPDATE jobs SET target=? WHERE id=?", ("https://example.com", key))
        self.assertFalse(self.op(arm, "pending")["ok"])


if __name__ == "__main__":
    unittest.main()
