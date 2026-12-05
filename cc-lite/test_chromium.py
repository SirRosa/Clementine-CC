"""Real Chromium MV3 integration against a local, non-ChatGPT fixture."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

from bridge import enqueue, status
from register_host import HOST, install

ROOT = Path(__file__).parent.resolve()
TEMPLATE = """<!doctype html><meta charset=utf-8><title>CC Lite test only</title>
<form>%%EDITOR%%
<button type=button %%BUTTON%% disabled>Send</button></form>
<script>
const box = document.querySelector('.test-editor');
const button = document.querySelector('button');
const value = () => box.tagName === 'TEXTAREA' ? box.value : box.innerText;
box.addEventListener('input', () => {button.disabled = !value().trim();});
button.onclick = () => {
  fetch(location.pathname, {method:'POST', body:value()});
  if(box.tagName === 'TEXTAREA') box.value = ''; else box.textContent = '';
  button.disabled = true;
};
</script>"""


def wait_for(get, until, timeout=15):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        v = get()
        if until(v):
            return v
        time.sleep(0.08)
    raise AssertionError(f"condition not met; last status: {v}")


def run(kind):
    editor = ('<textarea class=test-editor data-testid=composer-input></textarea>' if kind == "textarea"
              else '<div class=test-editor id=prompt-textarea contenteditable=true></div>')
    button = 'aria-label="Send prompt"' if kind == "textarea" else 'data-testid=send-button'
    html = TEMPLATE.replace("%%EDITOR%%", editor).replace("%%BUTTON%%", button).encode()
    received = []

    class Fixture(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.send_header("Content-Type", "text/html;charset=utf-8")
            self.end_headers()
            self.wfile.write(html)

        def do_POST(self):
            received.append((self.path, self.rfile.read(int(self.headers["Content-Length"])).decode()))
            self.send_response(204)
            self.end_headers()

        def log_message(self, *_):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Fixture)
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    try:
        base = f"http://127.0.0.1:{server.server_port}"
        url = base + "/fixture/authorized"
        with tempfile.TemporaryDirectory() as tmp, sync_playwright() as p:
            top = Path(tmp)
            state, home, ext = top / "state", top / "home", top / "ext"
            subprocess.run([sys.executable, str(ROOT / "bridge.py"), "--state", str(state), "init", url],
                           check=True, stdout=subprocess.DEVNULL)
            shutil.copytree(ROOT / "extension", ext)
            manifest_path = ext / "manifest.json"
            manifest = json.loads(manifest_path.read_text())
            manifest["host_permissions"] = ["http://127.0.0.1/*"]
            manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
            ctx = p.chromium.launch_persistent_context(
                top / "profile", executable_path=os.environ.get("CHROMIUM_BIN", p.chromium.executable_path),
                headless=not bool(os.environ.get("DISPLAY")), env={**os.environ, "HOME": str(home), "XDG_CONFIG_HOME": str(home / ".config")},
                args=[f"--disable-extensions-except={ext}", f"--load-extension={ext}"],
                ignore_default_args=["--disable-extensions"],
            )
            try:
                worker = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker")
                ext_id = worker.url.split("/")[2]
                install(state, ext_id, top / "profile" / "NativeMessagingHosts" / f"{HOST}.json")
                target = ctx.new_page()
                target.goto(url)
                foreground = ctx.new_page()
                foreground.goto(base + "/fixture/other")
                # Playwright emulates focus on every managed page by default. Test real Chrome focus.
                focus_sessions = [ctx.new_cdp_session(page) for page in (target, foreground)]
                for session in focus_sessions:
                    session.send("Emulation.setFocusEmulationEnabled", {"enabled": False})

                def arm(dest):
                    # Only the toolbar's permission/gesture prompt is replaced in the fixture.
                    worker.evaluate("async url => connectArmed((await chrome.tabs.query({})).find(t => t.url === url))", dest)

                def active_url():
                    return worker.evaluate("async () => (await chrome.tabs.query({active:true}))[0].url")

                def activate(dest):
                    worker.evaluate("async url => { const t = (await chrome.tabs.query({})).find(t => t.url === url); await chrome.tabs.update(t.id, {active:true}); }", dest)

                activate(url)
                arm(url)
                wait_for(lambda: worker.evaluate("() => current?.stage"), lambda stage: stage == "idle")
                msg = "CC Lite — real Chrome fixture; raz"
                job = enqueue(state, msg)["id"]
                assert status(state, job)["status"] == "QUEUED"
                time.sleep(0.6)
                assert status(state, job)["status"] == "QUEUED", "active tab must not be sent to"
                start = time.time()
                activate(base + "/fixture/other")
                result = wait_for(lambda: status(state, job), lambda x: x["status"] not in {"QUEUED", "CLAIMED"})
                assert result["status"] == "CLICKED_UNVERIFIED", (result, active_url(), target.evaluate("document.hasFocus()"), target.url)
                wait_for(lambda: received, bool)
                assert received == [("/fixture/authorized", msg)], received
                assert active_url() == base + "/fixture/other"
                assert not target.evaluate("document.hasFocus()"), "The recipient acquired real document focus"
                assert foreground.locator(".test-editor").evaluate("(el) => el.tagName === 'TEXTAREA' ? el.value : el.innerText") == ""

                target.locator(".test-editor").evaluate("(el) => { if(el.tagName === 'TEXTAREA') el.value = 'do not overwrite'; else el.textContent = 'do not overwrite'; }")
                activate(url)
                arm(url)
                wait_for(lambda: worker.evaluate("() => current?.stage"), lambda stage: stage == "idle")
                activate(base + "/fixture/other")
                job2 = enqueue(state, "must not send")["id"]
                result2 = wait_for(lambda: status(state, job2), lambda x: x["status"] not in {"QUEUED", "CLAIMED"})
                assert (result2["status"], result2["reason"]) == ("NOT_SENT", "DRAFT_PRESENT"), result2
                assert target.locator(".test-editor").evaluate("(el) => el.tagName === 'TEXTAREA' ? el.value : el.innerText") == "do not overwrite"
                assert received == [("/fixture/authorized", msg)]

                arm(base + "/fixture/other")
                time.sleep(0.6)
                assert worker.evaluate("() => current === null")
                assert len(received) == 1
                print(f"PASS [{kind}]: native pipe, background delivery, exact target, foreground unchanged, draft preserved, unconfigured target refused")
                print(f"background-to-click in Chromium: {(result['finished'] - start)*1000:.0f} ms, excluding intentional foreground delay (local fixture only)")
            finally:
                ctx.close()
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    run("editable")
    run("textarea")
