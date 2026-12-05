"""Explicitly register this separate Native Messaging host for one extension ID."""
import argparse
import json
import os
import re
import shlex
import sys
from pathlib import Path

from bridge import config

HOST = "com.sirrosa.clementine_cc_lite"
KEY = rf"Software\Google\Chrome\NativeMessagingHosts\{HOST}"


def install(state, extension, manifest):
    config(state)
    if not re.fullmatch(r"[a-p]{32}", extension):
        raise ValueError("use the exact extension ID shown by Chrome")
    bridge = Path(__file__).with_name("bridge.py").resolve()
    exe = str(Path(sys.executable).resolve())
    args = [exe, str(bridge), "--state", str(state), "native"]
    if os.name == "nt":
        if any(re.search(r'[%!"&^|\r\n<>]', s) for s in args):
            raise ValueError("Windows launcher paths may not contain shell metacharacters")
        launcher = state / "cclite-native.cmd"
        launcher_text = '@echo off\r\n' + " ".join('"' + a + '"' for a in args) + "\r\n"
        import winreg
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, KEY) as key:
                if Path(winreg.QueryValueEx(key, "")[0]).resolve() != manifest:
                    raise ValueError("another CC Lite registration already exists")
        except FileNotFoundError:
            pass
    else:
        launcher = state / "cclite-native"
        launcher_text = "#!/bin/sh\nexec " + shlex.join(args) + "\n"
    body = json.dumps({
        "name": HOST, "description": "Clementine CC Lite one-shot transport",
        "path": str(launcher), "type": "stdio",
        "allowed_origins": [f"chrome-extension://{extension}/"],
    }, indent=2) + "\n"
    manifest.parent.mkdir(parents=True, exist_ok=True)
    for path, data in ((launcher, launcher_text), (manifest, body)):
        if path.exists() and path.read_bytes() != data.encode("utf-8"):
            raise ValueError(f"refusing to overwrite {path}")
    for path, data in ((launcher, launcher_text), (manifest, body)):
        if not path.exists():
            with path.open("xb") as file:
                file.write(data.encode("utf-8"))
    if os.name == "nt":
        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, KEY) as key:
            winreg.SetValueEx(key, "", 0, winreg.REG_SZ, str(manifest))
    else:
        launcher.chmod(0o700)


def unregister(manifest):
    if os.name != "nt":
        raise ValueError("remove only the installed host manifest from the browser profile")
    import winreg
    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, KEY) as key:
        if Path(winreg.QueryValueEx(key, "")[0]).resolve() != manifest:
            raise ValueError("registration points to a different host manifest")
    winreg.DeleteKey(winreg.HKEY_CURRENT_USER, KEY)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--state", required=True, type=Path)
    p.add_argument("--manifest", type=Path, help="override path, useful for an isolated Chromium profile")
    p.add_argument("--extension-id")
    p.add_argument("--unregister", action="store_true")
    a = p.parse_args()
    state = a.state.resolve()
    default = state / f"{HOST}.json" if os.name == "nt" else (
        Path.home() / ".config/google-chrome/NativeMessagingHosts" / f"{HOST}.json")
    manifest = (a.manifest or default).resolve()
    if a.unregister:
        unregister(manifest)
    else:
        install(state, a.extension_id or "", manifest)
    print(manifest)
