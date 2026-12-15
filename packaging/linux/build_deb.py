#!/usr/bin/env python3
"""Package the native Windlane desktop binary for Debian and portable Linux.

Build tools: Python 3.11+, GNU readelf and dpkg-deb. Does not launch the binary.
"""

import argparse
import gzip
import hashlib
import io
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile
import xml.etree.ElementTree as ET


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
DOC = "usr/share/doc/windlane"
ICON = "usr/share/icons/hicolor/scalable/apps/windlane.svg"
MENU = "usr/share/applications/windlane.desktop"
LICENSE_DIR = "THIRD-PARTY-LICENSES"
LEAFLET = f"{LICENSE_DIR}/Leaflet-BSD-2-Clause.txt"
REQUIRED_LICENSES = {
    f"{LICENSE_DIR}/Apache-2.0.txt",
    f"{LICENSE_DIR}/Bundled-dependencies.txt",
    f"{LICENSE_DIR}/NekoSportsWorldTool-CC-BY-NC-4.0.txt",
}
# Ayatana is loaded at runtime by the tray integration, so readelf alone misses it.
DEPENDS = (
    "libc6 (>= 2.35), libgcc-s1, libgtk-3-0t64 | libgtk-3-0, "
    "libglib2.0-0t64 | libglib2.0-0, libcairo2, libgdk-pixbuf-2.0-0, "
    "libwebkit2gtk-4.1-0 (>= 2.38), libjavascriptcoregtk-4.1-0, "
    "libsoup-3.0-0, libayatana-appindicator3-1, ca-certificates"
)
Files = dict[str, tuple[bytes, int]]


def version() -> str:
    value = subprocess.check_output(
        [sys.executable, ROOT / "tools/package_release.py", "version"], text=True
    ).strip()
    if not re.fullmatch(r"[0-9]+[.][0-9]+(?:[.][0-9]+)?", value):
        raise ValueError("expected a stable x.y or x.y.z release version")
    return value


def debian_version(release: str) -> str:
    # Keep the epoch on future updates so 1.0 upgrades the original 1.0.3.
    return f"1:{release}"


def license_sources() -> dict[str, Path]:
    sources = {}
    for path in sorted((ROOT / LICENSE_DIR).rglob("*")):
        if path.is_symlink():
            raise ValueError(f"unexpected license symlink: {path}")
        if path.is_file() and not any(p.startswith(".") for p in path.relative_to(ROOT).parts):
            sources[path.relative_to(ROOT).as_posix()] = path
    missing = REQUIRED_LICENSES - sources.keys()
    if missing:
        raise ValueError(f"missing license files: {', '.join(sorted(missing))}")
    leaflet = ROOT / "console/src/vendor/leaflet/LICENSE"
    if LEAFLET in sources and sources[LEAFLET].read_bytes() != leaflet.read_bytes():
        raise ValueError("conflicting copies of the Leaflet license")
    sources[LEAFLET] = leaflet
    return sources


def check_binary(binary: Path) -> None:
    """Reject the old server-only build and binaries above our glibc baseline."""
    info = subprocess.check_output(
        ["readelf", "-W", "-h", "-l", "-d", "-V", binary.resolve()],
        text=True, env={**os.environ, "LC_ALL": "C"},
    )
    if "X86-64" not in info or "/lib64/ld-linux-x86-64.so.2" not in info:
        raise ValueError("expected a dynamically linked x86_64-unknown-linux-gnu executable")
    needed = set(re.findall(r"Shared library: \[([^]]+)\]", info))
    if not {"libgtk-3.so.0", "libwebkit2gtk-4.1.so.0", "libsoup-3.0.so.0"} <= needed:
        raise ValueError("missing GTK, WebKitGTK or libsoup desktop linkage")
    if "(RPATH)" in info or "(RUNPATH)" in info:
        raise ValueError("do not ship local library search paths")
    versions = re.findall(r"Name: GLIBC_([0-9.]+)", info)
    if not versions or any(tuple(map(int, v.split("."))) > (2, 35) for v in versions):
        raise ValueError("build with glibc symbol requirements no newer than 2.35")


def payload(binary: Path) -> Files:
    check_binary(binary)
    icon = (HERE.parent / "brand/windlane.svg").read_bytes()
    if ET.fromstring(icon).tag != "{http://www.w3.org/2000/svg}svg":
        raise ValueError("invalid application icon")
    files = {
        "usr/bin/windlane": (binary.read_bytes(), 0o755),
        MENU: ((HERE / "windlane.desktop").read_bytes(), 0o644),
        ICON: (icon, 0o644),
    }
    notices = {
        "THIRD-PARTY.md": ROOT / "THIRD-PARTY.md",
        "LICENSE": ROOT / "LICENSE",
        **license_sources(),
    }
    files[f"{DOC}/README.md"] = (ROOT / "README.md").read_bytes(), 0o644
    for name, source in notices.items():
        data = source.read_bytes()
        if not data.strip():
            raise ValueError(f"empty license or notice: {name}")
        files[f"{DOC}/{name}"] = data, 0o644
    files[f"{DOC}/copyright"] = b"\n\n".join(files[f"{DOC}/{name}"][0] for name in notices), 0o644
    return files


def metadata(release: str, files: Files) -> Files:
    installed_size = sum((len(data) + 1023) // 1024 for data, _ in files.values())
    control = f"""Package: windlane
Version: {debian_version(release)}
Section: non-free/utils
Priority: optional
Architecture: amd64
Maintainer: Windlane <milet-vidon@users.noreply.github.com>
Installed-Size: {installed_size}
Depends: {DEPENDS}
Recommends: hicolor-icon-theme
Homepage: https://github.com/milet-vidon/Windlane
Description: Windlane desktop route planner and activity history
 Plan running routes and review activity history in a dedicated GTK window.
 The app uses WebKitGTK to display its built-in interface.
"""
    checksums = "".join(
        f"{hashlib.md5(data, usedforsecurity=False).hexdigest()}  {name}\n"
        for name, (data, _) in sorted(files.items())
    )
    return {"control": (control.encode(), 0o644), "md5sums": (checksums.encode(), 0o644)}


def portable_files(files: Files) -> Files:
    portable = {"windlane": files["usr/bin/windlane"], "windlane.svg": files[ICON]}
    for name, value in files.items():
        if name.startswith(f"{DOC}/") and name != f"{DOC}/copyright":
            portable[name.removeprefix(f"{DOC}/")] = value
    return portable


def write_portable(path: Path, files: Files) -> None:
    prefix = path.name.removesuffix(".tar.gz")
    with path.open("wb") as output, gzip.GzipFile(filename="", mode="wb", fileobj=output, mtime=0) as gz:
        with tarfile.open(fileobj=gz, mode="w", format=tarfile.GNU_FORMAT) as archive:
            directories = {parent for name in files for parent in Path(name).parents}
            for parent in sorted(directories):
                directory = (Path(prefix) / parent).as_posix()
                entry = tarfile.TarInfo(directory)
                entry.type = tarfile.DIRTYPE
                entry.mode = 0o755
                archive.addfile(entry)
            for name, (data, mode) in sorted(files.items()):
                entry = tarfile.TarInfo(f"{prefix}/{name}")
                entry.size = len(data)
                entry.mode = mode
                archive.addfile(entry, io.BytesIO(data))


def build(binary: Path, output_dir: Path) -> tuple[Path, Path]:
    release = version()
    files = payload(binary)
    output_dir.mkdir(parents=True, exist_ok=True)
    deb = output_dir / f"windlane_{release}_amd64.deb"
    portable = output_dir / f"windlane-v{release}-linux-x86_64.tar.gz"
    with tempfile.TemporaryDirectory(dir=output_dir) as folder:
        stage = Path(folder)
        root = stage / "package"
        control = {f"DEBIAN/{k}": v for k, v in metadata(release, files).items()}
        for name, (contents, mode) in (files | control).items():
            path = root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(contents)
            path.chmod(mode)
        # Normalize modes and dates so the package is independent of umask and clock.
        for directory in [root, *(p for p in root.rglob("*") if p.is_dir())]:
            directory.chmod(0o755)
        subprocess.run(
            ["dpkg-deb", "--root-owner-group", "-Zxz", "-z6", "--build", root, stage / deb.name],
            env={**os.environ, "SOURCE_DATE_EPOCH": "0"}, check=True, stdout=subprocess.DEVNULL,
        )
        write_portable(stage / portable.name, portable_files(files))
        for destination in (deb, portable):
            temp = stage / destination.name
            temp.chmod(0o644)
            os.replace(temp, destination)
    return deb, portable


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    args = parser.parse_args()
    try:
        for output in build(args.binary, args.output_dir):
            print(output)
    except (OSError, ValueError, KeyError, ET.ParseError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"error: {error}\n")
