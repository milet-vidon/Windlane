#!/usr/bin/env python3
"""Check a trusted local Windlane .deb offline. Never installs or runs its binary."""

import argparse
from pathlib import Path
import subprocess
import tempfile
import time
import tomllib


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
FAKE_APP = """#!/usr/bin/python3 -I
from pathlib import Path
import fcntl
import signal
import subprocess

with (Path.home() / "owner").open("a") as lock:
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        owner = True
    except BlockingIOError:
        owner = False
    subprocess.run(["xdg-open", "http://127.0.0.1:9999/"], check=True)
    if owner:
        signal.pause()
"""
FAKE_BROWSER = """#!/bin/sh
printf '%s\\n' "$1" >> "$HOME/opened"
"""


def check_menu(root: Path) -> None:
    launcher = root / "usr/lib/windlane/desktop-launch"
    binary = root / "usr/bin/windlane"
    if launcher.read_bytes() != (HERE / "desktop-launch").read_bytes():
        raise ValueError("the launcher differs from the checked-out version")
    home = root / "Temporary profile"
    home.mkdir()
    browser = home / "xdg-open"
    browser.write_text(FAKE_BROWSER)
    browser.chmod(0o755)
    binary.write_text(FAKE_APP)
    env = {"HOME": str(home), "PATH": str(home)}

    def wait_for(count: int) -> None:
        for _ in range(100):
            log = home / "opened"
            if log.exists() and log.read_text().splitlines() == ["http://127.0.0.1:9999/"] * count:
                return
            time.sleep(0.05)
        raise RuntimeError("browser activation timed out")

    def menu(action: str) -> None:
        subprocess.run([launcher, action], env=env, check=True, timeout=6)

    menu("stop")
    with subprocess.Popen([launcher, "start"], env=env) as desktop:
        try:
            wait_for(1)
            menu("start")
            wait_for(2)
            if desktop.poll() is not None:
                raise RuntimeError("desktop session exited during repeat activation")
            menu("stop")
            if desktop.wait(timeout=5):
                raise RuntimeError("desktop session failed to stop cleanly")
        finally:
            if desktop.poll() is None:
                desktop.terminate()
    # A process started outside the menu must outlive the desktop stop action.
    with subprocess.Popen([binary], env=env) as other:
        try:
            wait_for(3)
            menu("start")
            wait_for(4)
            menu("stop")
            if other.poll() is not None:
                raise RuntimeError("stop affected an independently started process")
        finally:
            other.terminate()


def verify(package: Path, binary: Path) -> None:
    version = tomllib.loads((ROOT / "Cargo.toml").read_text(encoding="utf-8"))["package"]["version"]
    for field, value in (("Package", "windlane"), ("Version", version), ("Architecture", "amd64")):
        actual = subprocess.check_output(["dpkg-deb", "-f", package, field], text=True).strip()
        if actual != value:
            raise ValueError(f"invalid {field} in package")
    with tempfile.TemporaryDirectory(prefix="windlane-deb-") as tmp:
        root = Path(tmp)
        subprocess.run(["dpkg-deb", "--raw-extract", package, root], check=True)
        subprocess.run(["md5sum", "--check", "--quiet", "DEBIAN/md5sums"], cwd=root, check=True)
        desktop = root / "usr/share/applications/windlane.desktop"
        subprocess.run(["desktop-file-validate", desktop], check=True)
        for dst, src in (
            (root / "usr/bin/windlane", binary),
            (desktop, HERE / "windlane.desktop"),
            (root / "usr/share/icons/hicolor/scalable/apps/windlane.svg", HERE.parent / "brand/windlane.svg"),
        ):
            if dst.read_bytes() != src.read_bytes():
                raise ValueError(f"incorrect package content at {dst}")
        check_menu(root)
    print("Verified Debian metadata, files, desktop menu, repeated activation and isolated shutdown.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("package", type=Path)
    parser.add_argument("--binary", type=Path, required=True)
    args = parser.parse_args()
    verify(args.package, args.binary)
