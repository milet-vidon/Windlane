#!/usr/bin/env python3
"""Check the local Windlane Debian package and portable tarball without launching either."""

import argparse
import configparser
from pathlib import Path
import stat
import subprocess
import tarfile
import tempfile

from build_deb import DEPENDS, MENU, Files, debian_version, payload, portable_files, version


def check_menu(path: Path) -> None:
    subprocess.run(["desktop-file-validate", path], check=True)
    desktop = configparser.ConfigParser(interpolation=None)
    desktop.read(path, encoding="utf-8")
    entry = desktop["Desktop Entry"]
    required = {
        "Exec": "/usr/bin/windlane",
        "TryExec": "/usr/bin/windlane",
        "Icon": "windlane",
        "Terminal": "false",
        "StartupWMClass": "Windlane",
    }
    if any(entry.get(k) != v for k, v in required.items()) or "Actions" in entry:
        raise ValueError("expected a direct graphical desktop launch")


def check_debian(package: Path, release: str, expected: Files) -> None:
    fields = {
        "Package": "windlane",
        "Version": debian_version(release),
        "Architecture": "amd64",
        "Depends": DEPENDS,
    }
    for field, value in fields.items():
        actual = subprocess.check_output(["dpkg-deb", "-f", package, field], text=True).strip()
        if actual != value:
            raise ValueError(f"invalid {field} in package")
    subprocess.run(["dpkg", "--compare-versions", fields["Version"], "gt", "1.0.3"], check=True)
    with tempfile.TemporaryDirectory(prefix="windlane-deb-") as tmp:
        root = Path(tmp)
        subprocess.run(["dpkg-deb", "--raw-extract", package, root], check=True)
        names = {p.relative_to(root).as_posix() for p in root.rglob("*") if not p.is_dir() or p.is_symlink()}
        if names != set(expected) | {"DEBIAN/control", "DEBIAN/md5sums"}:
            raise ValueError("unexpected package or control files")
        for name, (contents, mode) in expected.items():
            path = root / name
            if path.lstat().st_mode != stat.S_IFREG | mode or path.read_bytes() != contents:
                raise ValueError(f"invalid Debian payload at {name}")
        subprocess.run(["md5sum", "--check", "--quiet", "DEBIAN/md5sums"], cwd=root, check=True)
        check_menu(root / MENU)


def check_portable(package: Path, release: str, expected: Files) -> None:
    prefix = f"windlane-v{release}-linux-x86_64"
    files = {f"{prefix}/{name}": value for name, value in expected.items()}
    dirs = {(Path(prefix) / parent).as_posix() for name in expected for parent in Path(name).parents}
    with tarfile.open(package, "r:gz") as archive:
        for item in archive:
            if item.name in dirs and item.isdir() and item.mode == 0o755:
                dirs.remove(item.name)
                continue
            if not item.isfile() or item.name not in files:
                raise ValueError(f"unexpected portable archive entry {item.name}")
            data, mode = files.pop(item.name)
            if item.size != len(data) or item.mode != mode or archive.extractfile(item).read() != data:
                raise ValueError(f"invalid portable payload at {item.name}")
        if dirs or files:
            raise ValueError("incomplete portable archive")


def verify(package: Path, binary: Path) -> None:
    release = version()
    portable = package.with_name(f"windlane-v{release}-linux-x86_64.tar.gz")
    files = payload(binary)
    check_debian(package, release, files)
    check_portable(portable, release, portable_files(files))
    print(f"Verified Linux {release} (Debian {debian_version(release)}), desktop entry, icons, dependencies and licenses.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("package", type=Path)
    parser.add_argument("--binary", type=Path, required=True)
    args = parser.parse_args()
    verify(args.package, args.binary)
