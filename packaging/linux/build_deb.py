#!/usr/bin/env python3
"""Package the static amd64 executable as a reproducible Debian desktop package.

Requires Python 3.12+. The binary is inspected but never run during packaging.
"""

import argparse
import hashlib
import io
import os
from pathlib import Path
import re
import struct
import tarfile
import tempfile
import tomllib
import xml.etree.ElementTree as ET


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
DOC = "usr/share/doc/windlane"
LEAFLET = "THIRD-PARTY-LICENSES/Leaflet-BSD-2-Clause.txt"
NEKO = "THIRD-PARTY-LICENSES/NekoSportsWorldTool-CC-BY-NC-4.0.txt"


def check_binary(data: bytes) -> None:
    """Require a Linux x86-64 executable without a dynamic interpreter."""
    if len(data) < 64 or data[:7] != b"\x7fELF\x02\x01\x01":
        raise ValueError("expected a 64-bit little-endian ELF executable")
    kind, machine = struct.unpack_from("<HH", data, 16)
    offset = struct.unpack_from("<Q", data, 32)[0]
    stride, count = struct.unpack_from("<HH", data, 54)
    if kind not in (2, 3) or machine != 62:
        raise ValueError("expected an x86-64 executable")
    if stride < 56 or not count or offset + count * stride > len(data):
        raise ValueError("invalid ELF program headers")
    types = {struct.unpack_from("<I", data, offset + i * stride)[0] for i in range(count)}
    if 1 not in types or 3 in types:
        raise ValueError("use the static x86_64-unknown-linux-musl build")


def payload(binary: Path) -> dict[str, tuple[bytes, int]]:
    program = binary.read_bytes()
    check_binary(program)
    icon = (HERE.parent / "brand/windlane.svg").read_bytes()
    if ET.fromstring(icon).tag != "{http://www.w3.org/2000/svg}svg":
        raise ValueError("invalid application icon")
    files = {
        "usr/bin/windlane": (program, 0o755),
        "usr/lib/windlane/desktop-launch": ((HERE / "desktop-launch").read_bytes(), 0o755),
        "usr/share/applications/windlane.desktop": ((HERE / "windlane.desktop").read_bytes(), 0o644),
        "usr/share/icons/hicolor/scalable/apps/windlane.svg": (icon, 0o644),
    }
    docs = {
        "README.md": ROOT / "README.md",
        "LICENSE": ROOT / "LICENSE",
        "THIRD-PARTY.md": ROOT / "THIRD-PARTY.md",
        NEKO: ROOT / NEKO,
        LEAFLET: ROOT / "console/src/vendor/leaflet/LICENSE",
    }
    for name, source in docs.items():
        files[f"{DOC}/{name}"] = source.read_bytes(), 0o644
    copyright_text = b"\n\n".join(
        files[f"{DOC}/{name}"][0] for name in ("THIRD-PARTY.md", "LICENSE", NEKO, LEAFLET)
    )
    files[f"{DOC}/copyright"] = copyright_text, 0o644
    return files


def metadata(version: str, files: dict[str, tuple[bytes, int]]) -> dict[str, tuple[bytes, int]]:
    installed_size = sum((len(data) + 1023) // 1024 for data, _ in files.values())
    control = f"""Package: windlane
Version: {version}
Section: non-free/utils
Priority: optional
Architecture: amd64
Maintainer: Windlane <milet-vidon@users.noreply.github.com>
Installed-Size: {installed_size}
Depends: python3 (>= 3.9), xdg-utils, ca-certificates
Recommends: www-browser, hicolor-icon-theme
Homepage: https://github.com/milet-vidon/Windlane
Description: Windlane desktop route planner and activity history
 Open Windlane in the default browser from the application menu.
 Use its desktop action to stop the session started by this launcher.
"""
    checksums = "".join(
        f"{hashlib.md5(data, usedforsecurity=False).hexdigest()}  {name}\n"
        for name, (data, _) in sorted(files.items())
    )
    return {"control": (control.encode(), 0o644), "md5sums": (checksums.encode(), 0o644)}


def tar_xz(files: dict[str, tuple[bytes, int]]) -> bytes:
    """Use fixed order, owner and timestamp independent of the build host."""
    buffer = io.BytesIO()
    directories = {parent for path in files for parent in Path(path).parents}
    with tarfile.open(fileobj=buffer, mode="w:xz", format=tarfile.GNU_FORMAT, preset=6) as tar:
        for directory in sorted(directories):
            entry = tarfile.TarInfo("." if directory == Path(".") else f"./{directory}")
            entry.type = tarfile.DIRTYPE
            entry.mode = 0o755
            entry.uname = entry.gname = "root"
            tar.addfile(entry)
        for name, (contents, mode) in sorted(files.items()):
            entry = tarfile.TarInfo(f"./{name}")
            entry.size, entry.mode = len(contents), mode
            entry.uname = entry.gname = "root"
            tar.addfile(entry, io.BytesIO(contents))
    return buffer.getvalue()


def build(binary: Path, output_dir: Path) -> Path:
    version = tomllib.loads((ROOT / "Cargo.toml").read_text(encoding="utf-8"))["package"]["version"]
    if not re.fullmatch(r"[0-9]+[.][0-9]+[.][0-9]+", version):
        raise ValueError("expected a stable x.y.z package version in Cargo.toml")
    files = payload(binary)
    members = [
        ("debian-binary", b"2.0\n"),
        ("control.tar.xz", tar_xz(metadata(version, files))),
        ("data.tar.xz", tar_xz(files)),
    ]
    output_dir.mkdir(parents=True, exist_ok=True)
    destination = output_dir / f"windlane_{version}_amd64.deb"
    with tempfile.TemporaryDirectory(dir=output_dir) as folder:
        temp = Path(folder) / destination.name
        # Debian format 2.0 uses ar framing with a 60-byte header and even alignment.
        with temp.open("wb") as package:
            package.write(b"!<arch>\n")
            for name, contents in members:
                header = f"{name:<16}{0:<12}{0:<6}{0:<6}{'100644':<8}{len(contents):<10}`\n"
                package.write(header.encode("ascii"))
                package.write(contents)
                if len(contents) % 2:
                    package.write(b"\n")
        temp.chmod(0o644)
        os.replace(temp, destination)
    return destination


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    args = parser.parse_args()
    try:
        print(build(args.binary, args.output_dir))
    except (OSError, ValueError, KeyError, ET.ParseError) as error:
        parser.exit(1, f"error: {error}\n")


if __name__ == "__main__":
    main()
