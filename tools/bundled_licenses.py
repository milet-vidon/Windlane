#!/usr/bin/env python3
"""Regenerate third-party notices from locally cached, locked crates (Python 3.11+)."""

from collections import defaultdict
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tomllib

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "THIRD-PARTY-LICENSES/Bundled-dependencies.txt"
CACHE = Path(os.environ.get("CARGO_HOME", Path.home() / ".cargo")) / "registry/cache"
TARGETS = {
    "x86_64-unknown-linux-gnu": "windlane",
    "x86_64-pc-windows-gnu": "windlane",
    "aarch64-linux-android": "windlane-mobile",
    "x86_64-linux-android": "windlane-mobile",
}


def dependency_names(local_packages):
    packages = set()
    for target, package in TARGETS.items():
        tree = subprocess.check_output(
            ["cargo", "tree", "--frozen", "--target", target, "-p", package,
             "-e", "normal", "--prefix", "none", "--format", "{p}"],
            cwd=ROOT, text=True,
        )
        for line in tree.splitlines():
            name, version, *_ = line.split()
            if (name, version.removeprefix("v")) not in local_packages:
                packages.add((name, version.removeprefix("v")))
    return sorted(packages)


def archive_for(stem, checksum):
    for path in sorted(CACHE.glob(f"*/{stem}.crate")):
        if hashlib.sha256(path.read_bytes()).hexdigest() == checksum:
            return path
    raise RuntimeError(f"Missing or mismatched local Cargo archive for {stem}")


def render():
    locked = tomllib.loads((ROOT / "Cargo.lock").read_text())["package"]
    sums = {(p["name"], p["version"]): p["checksum"] for p in locked if "checksum" in p}
    texts = defaultdict(list)
    index = []
    local = {(p["name"], p["version"]) for p in locked if "source" not in p}
    for name, version in dependency_names(local):
        stem = f"{name}-{version}"
        with tarfile.open(archive_for(stem, sums[name, version])) as archive:
            data = archive.extractfile(f"{stem}/Cargo.toml").read().decode()
            package = tomllib.loads(data)["package"]
            found = False
            for item in sorted(archive, key=lambda entry: entry.name):
                leaf = Path(item.name).name.lower()
                if not item.isfile() or not leaf.startswith(
                    ("license", "licence", "notice", "copyright", "copying", "unlicense")
                ) or leaf.endswith((".rs", ".py", ".js", ".sh")):
                    continue
                text = archive.extractfile(item).read().decode("utf-8-sig")
                text = "\n".join(line.rstrip() for line in text.splitlines()).strip("\n")
                if text:
                    texts[text].append(item.name)
                    found = True
            license_id = package.get("license") or package["license-file"]
            suffix = "" if found else " [manifest only]"
            index.append(f"{name} {version} | {license_id}{suffix} | https://crates.io/crates/{name}/{version}")
            if not found:
                print(f"No separate notice file: {stem}", file=sys.stderr)

    lines = [
        "Windlane — Rust dependency notices",
        "",
        "Generated offline by tools/bundled_licenses.py using Cargo.lock.",
        "The index covers normal dependencies of the Linux and Windows desktop",
        "builds and the Android library. Individual binaries use subsets.",
        "Each version link identifies the corresponding crate and its source.",
        "License expressions come from the crate manifests. Identical texts are",
        "grouped below, with line endings and trailing whitespace normalized.",
        "A [manifest only] entry has no separate license file in its crate.",
        "For option-ext, source is also available directly from",
        "https://crates.io/api/v1/crates/option-ext/0.2.0/download under MPL 2.0.",
        "",
        *index,
    ]
    for text, paths in texts.items():
        lines.extend(["", "=" * 72, *paths, "", text])
    return ("\n".join(lines) + "\n").encode()


if __name__ == "__main__":
    result = render()
    if sys.argv[1:] == ["--check"]:
        if OUTPUT.read_bytes() != result:
            raise SystemExit("Bundled dependency notices are out of date")
    elif len(sys.argv) == 1:
        OUTPUT.write_bytes(result)
    else:
        raise SystemExit("Usage: bundled_licenses.py [--check]")
