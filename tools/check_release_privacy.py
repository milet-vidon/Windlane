#!/usr/bin/env python3
"""Read-only audit of a local Windlane release. No installation or app execution."""

from __future__ import annotations

import argparse
import hashlib
import io
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
import sys
import tarfile
import zipfile

if __package__:
    from .check_secrets import PATTERNS
    from .package_release import LEAFLET_LICENSE, NEKO_LICENSE, REPO_ROOT, package_version
else:
    from check_secrets import PATTERNS
    from package_release import LEAFLET_LICENSE, NEKO_LICENSE, REPO_ROOT, package_version


NOTICES = {
    "LICENSE", "THIRD-PARTY.md", NEKO_LICENSE, LEAFLET_LICENSE,
    "THIRD-PARTY-LICENSES/Apache-2.0.txt",
    "THIRD-PARTY-LICENSES/Bundled-dependencies.txt",
}
PORTABLE = NOTICES | {"windlane", "windlane.svg", "README.md"}
DEBIAN = {
    "usr/bin/windlane", "usr/share/applications/windlane.desktop",
    "usr/share/icons/hicolor/scalable/apps/windlane.svg",
    *(f"usr/share/doc/windlane/{name}" for name in NOTICES | {"copyright", "README.md"}),
}
APK = {
    "AndroidManifest.xml", "resources.arsc", "classes.dex",
    "res/drawable/brand_inset.xml", "res/drawable-nodpi-v4/brand.png",
    "res/mipmap-anydpi-v26/launcher.xml", "res/xml/extraction_rules.xml",
    "res/xml/network_security.xml", "lib/arm64-v8a/libwindlane.so",
    "lib/x86_64/libwindlane.so", "META-INF/MANIFEST.MF",
    "META-INF/WINDLANE.RSA", "META-INF/WINDLANE.SF",
    *(f"assets/{name}" for name in NOTICES),
}
# The normal text scanner skips binaries. Check high-confidence credential formats
# here too, but not arbitrary phone-like numbers in binary data or license texts.
RULES = [
    (re.compile(rx.pattern.encode("ascii")), label)
    for rx, label in PATTERNS if label not in {"手机号", "私钥"}
] + [
    (re.compile(rb"-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----\s+[A-Za-z0-9+/]{24,}"), "私钥"),
    (re.compile(rb"sourceMappingURL\s*=\s*data:", re.I), "内嵌源码映射"),
    (re.compile(rb"(?:/(?:home|Users)/|[a-z]:[\\/]Users[\\/])[^\x00\r\n\\/]{1,80}[\\/]", re.I),
     "完整用户目录"),
]


class AuditError(ValueError):
    """An audit diagnostic safe to display without disclosing the matching data."""


def inspect_content(content: bytes) -> None:
    """Do not include a matching value, user path or unknown filename in diagnostics."""
    for pattern, label in RULES:
        if pattern.search(content):
            raise AuditError(f"疑似含有{label}，请在本机复核")


def check_members(entries, expected: set[str]) -> dict[str, str]:
    """Check the exact file inventory, rejecting links, path aliases and duplicates."""
    parents = {str(p) for name in expected for p in PurePosixPath(name).parents}
    seen: set[str] = set()
    digests = {}
    for raw, kind, size, read in entries:
        if not raw or raw.startswith("/") or "\\" in raw or "//" in raw:
            raise AuditError("归档含有异常路径")
        name = raw.removeprefix("./") or "."
        if kind == "directory":
            name = name.removesuffix("/")
        if name in seen:
            raise AuditError("归档内有重名条目")
        seen.add(name)
        if kind == "directory" and name in parents and size == 0:
            continue
        if kind != "file" or name not in expected:
            raise AuditError("归档含有清单外的文件、链接或特殊条目")
        if not 0 < size <= 64 * 1024 * 1024:
            raise AuditError("归档成员大小异常")
        data = read()
        if len(data) != size:
            raise AuditError("归档成员长度不符")
        inspect_content(data)
        digests[name] = hashlib.sha256(data).hexdigest()
    if digests.keys() != expected:
        raise AuditError("归档缺少必要文件")
    return digests


def tar_entries(bundle: tarfile.TarFile):
    for entry in bundle:
        kind = "directory" if entry.isdir() else "file" if entry.isfile() else "special"
        yield entry.name, kind, entry.size, lambda e=entry: bundle.extractfile(e).read()


def apk_entries(bundle: zipfile.ZipFile):
    for entry in bundle.infolist():
        mode = stat.S_IFMT(entry.external_attr >> 16)
        if mode not in {0, stat.S_IFDIR if entry.is_dir() else stat.S_IFREG}:
            raise AuditError("APK 含有链接或特殊条目")
        kind = "directory" if entry.is_dir() else "file"
        yield entry.filename, kind, entry.file_size, lambda e=entry: bundle.read(e)


def verify_checksums(directory: Path, manifest: str, expected: set[str]) -> None:
    checked = set()
    for line in (directory / manifest).read_text(encoding="utf-8").splitlines():
        digest, _, name = line.partition("  ")
        if name in checked or name not in expected or not re.fullmatch("[0-9a-f]{64}", digest):
            raise AuditError("摘要清单含有不允许的文件名、重复项或无效摘要")
        with (directory / name).open("rb") as file:
            if hashlib.file_digest(file, "sha256").hexdigest() != digest:
                raise AuditError(f"{name} 摘要不匹配")
        checked.add(name)
    if checked != expected:
        raise AuditError("摘要清单不完整")


def audit(directory: Path) -> None:
    version = package_version()
    windows = f"windlane-v{version}-windows-x86_64.exe"
    portable = f"windlane-v{version}-linux-x86_64"
    archive = portable + ".tar.gz"
    deb = f"windlane_{version}_amd64.deb"
    apk = f"windlane-v{version}-android.apk"
    checksum = f"SHA256SUMS-v{version}.txt"
    names = {windows, archive, deb, apk}
    extra = apk + ".sha256"
    for path in directory.iterdir():
        if path.name not in names | {checksum, extra} or path.is_symlink() or not path.is_file():
            raise AuditError("发布目录有清单外的文件、目录或链接")
    verify_checksums(directory, checksum, names)
    if (directory / extra).exists():
        verify_checksums(directory, extra, {apk})

    inspect_content((directory / windows).read_bytes())
    with zipfile.ZipFile(directory / apk) as bundle:
        check_members(apk_entries(bundle), APK)
    with tarfile.open(directory / archive, mode="r:gz") as bundle:
        files = check_members(tar_entries(bundle), {f"{portable}/{name}" for name in PORTABLE})
    for option, allowed in [("--ctrl-tarfile", {"control", "md5sums"}), ("--fsys-tarfile", DEBIAN)]:
        result = subprocess.run(["dpkg-deb", option, str((directory / deb).resolve())],
                                check=True, capture_output=True, timeout=45)
        with tarfile.open(fileobj=io.BytesIO(result.stdout), mode="r:") as bundle:
            members = check_members(tar_entries(bundle), allowed)
            if option == "--fsys-tarfile" and members["usr/bin/windlane"] != files[f"{portable}/windlane"]:
                raise AuditError("两个 Linux 包内的程序不一致")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", nargs="?", type=Path, default=REPO_ROOT / "release")
    try:
        audit(parser.parse_args().directory)
    except AuditError as exc:
        print(f"检查未通过，{exc}", file=sys.stderr)
        sys.exit(1)
    except (OSError, ValueError, subprocess.SubprocessError, tarfile.TarError, zipfile.BadZipFile,
            RuntimeError, EOFError) as exc:
        print(f"无法完成发布检查，请检查安装包和本机工具（{type(exc).__name__}）。", file=sys.stderr)
        sys.exit(1)
    print("4 个安装包的摘要匹配，归档清单与 Linux 双包一致，未命中所查泄露模式。")
