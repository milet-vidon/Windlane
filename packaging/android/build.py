#!/usr/bin/env python3
"""Link the two Windlane Rust static libraries and sign a universal Android APK.

Needs a Linux host with Java, an Android SDK (platform 35+), an NDK (r28+),
and Python 3.11+. Set ANDROID_JAR, BUILD_TOOLS, ANDROID_NDK_HOME,
WINDLANE_KEYSTORE and either WINDLANE_STORE_PASS_FILE or WINDLANE_STORE_PASS.
"""
from __future__ import annotations

import argparse
import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import tomllib
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
MIN_API = '26'
TARGET_API = '35'
# Keep increasing this independently of the public version (1.0.2 used 10002).
VERSION_CODE = '10004'
ABIS = {
    'arm64-v8a': 'aarch64-linux-android',
    'x86_64': 'x86_64-linux-android',
}
SIGNING_PASSWORD = 'WINDLANE_STORE_PASS'
SIGNING_PASSWORD_FILE = 'WINDLANE_STORE_PASS_FILE'
SIGNING_STORE = 'WINDLANE_KEYSTORE'


def run(*args, signing=False):
    # Only the signer needs the password. Keep it out of command lines and child logs.
    env = os.environ.copy()
    if not signing or env.get(SIGNING_PASSWORD_FILE):
        env.pop(SIGNING_PASSWORD, None)
    env.pop(SIGNING_PASSWORD_FILE, None)
    env.pop(SIGNING_STORE, None)
    subprocess.run(args, env=env, stdin=subprocess.DEVNULL, check=True)


def required_path(key):
    value = os.environ.get(key)
    if not value:
        raise SystemExit(f'Missing environment variable {key}')
    return Path(value).expanduser().resolve(strict=True)


def link(work, ndk, target_dir, abi, triple):
    tools = ndk / 'toolchains/llvm/prebuilt/linux-x86_64/bin'
    archive = target_dir / triple / 'release/libwindlane_mobile.a'
    if not archive.is_file():
        raise SystemExit(f'Missing Rust archive: {archive}')
    lib = work / 'lib' / abi / 'libwindlane.so'
    lib.parent.mkdir(parents=True)
    run(tools / f'{triple}{MIN_API}-clang', '-shared', '-fPIC', '-fvisibility=hidden',
        '-Wall', '-Wextra', '-Werror', '-Oz', '-Wl,-soname,libwindlane.so',
        '-Wl,-z,relro,-z,now,-z,noexecstack,-z,max-page-size=16384',
        '-Wl,--gc-sections,--no-undefined,--exclude-libs,ALL',
        '-Wl,--version-script=' + str(HERE / 'exports.map'),
        HERE / 'bridge.c', archive, '-llog', '-landroid', '-ldl', '-lm', '-o', lib)
    run(tools / 'llvm-strip', '--strip-unneeded', lib)
    return lib


def build(work, target_dir, version):
    jar = required_path('ANDROID_JAR')
    sdk = required_path('BUILD_TOOLS')
    ndk = required_path('ANDROID_NDK_HOME')
    resources = work / 'res'
    shutil.copytree(HERE / 'res', resources)
    (resources / 'drawable-nodpi').mkdir()
    shutil.copyfile(HERE.parent / 'brand/icon.png', resources / 'drawable-nodpi/brand.png')
    compiled = work / 'compiled.zip'
    unsigned = work / 'unsigned.apk'
    run(sdk / 'aapt2', 'compile', '--dir', resources, '-o', compiled)
    run(sdk / 'aapt2', 'link', '-o', unsigned, '-I', jar,
        '--manifest', HERE / 'AndroidManifest.xml',
        '--min-sdk-version', MIN_API, '--target-sdk-version', TARGET_API,
        '--version-code', VERSION_CODE, '--version-name', version, compiled)

    classes = work / 'classes'
    dex = work / 'dex'
    classes.mkdir()
    dex.mkdir()
    boot = os.pathsep.join(map(str, (sdk / 'core-lambda-stubs.jar', jar)))
    run('javac', '-encoding', 'UTF-8', '-source', '8', '-target', '8',
        '-Xlint:-options', '-bootclasspath', boot, '-d', classes,
        *sorted((HERE / 'src').rglob('*.java')))
    run(sdk / 'd8', '--release', '--min-api', MIN_API, '--lib', jar,
        '--output', dex, *sorted(classes.rglob('*.class')))

    with ZipFile(unsigned, 'a', compression=ZIP_DEFLATED) as apk:
        apk.write(dex / 'classes.dex', 'classes.dex')
        for abi, triple in ABIS.items():
            lib = link(work, ndk, target_dir, abi, triple)
            apk.write(lib, lib.relative_to(work).as_posix(), compress_type=ZIP_STORED)
        for name in ('LICENSE', 'THIRD-PARTY.md',
                     'THIRD-PARTY-LICENSES/Apache-2.0.txt',
                     'THIRD-PARTY-LICENSES/Bundled-dependencies.txt',
                     'THIRD-PARTY-LICENSES/NekoSportsWorldTool-CC-BY-NC-4.0.txt'):
            apk.write(ROOT / name, f'assets/{name}')
        apk.write(ROOT / 'console/src/vendor/leaflet/LICENSE',
                  'assets/THIRD-PARTY-LICENSES/Leaflet-BSD-2-Clause.txt')

    aligned = work / 'aligned.apk'
    signed = work / 'signed.apk'
    run(sdk / 'zipalign', '-P', '16', '-f', '4', unsigned, aligned)
    # apksigner reuses the store password for the key and reads the file only once.
    password = ('file:' + str(required_path(SIGNING_PASSWORD_FILE))
                if os.environ.get(SIGNING_PASSWORD_FILE) else 'env:' + SIGNING_PASSWORD)
    run(sdk / 'apksigner', 'sign', '--ks', required_path(SIGNING_STORE),
        '--ks-key-alias', 'windlane', '--ks-pass', password, '--v4-signing-enabled', 'false',
        '--out', signed, aligned, signing=True)
    run(sdk / 'zipalign', '-P', '16', '-c', '4', signed)
    run(sdk / 'apksigner', 'verify', '--verbose', '--print-certs', signed)
    return signed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--target-dir', required=True, type=Path)
    parser.add_argument('--output-dir', required=True, type=Path)
    args = parser.parse_args()
    if os.environ.get(SIGNING_PASSWORD_FILE):
        required_path(SIGNING_PASSWORD_FILE)
    elif not os.environ.get(SIGNING_PASSWORD):
        parser.error(f'{SIGNING_PASSWORD_FILE} or {SIGNING_PASSWORD} is required')
    required_path(SIGNING_STORE)
    with (ROOT / 'Cargo.toml').open('rb') as file:
        semver = tomllib.load(file)['package']['version']
    if not re.fullmatch(r'[0-9]+[.][0-9]+[.][0-9]+', semver):
        parser.error('Expected a numeric semantic version')
    version = '1.0' if semver == '1.0.0' else semver
    args.output_dir.mkdir(parents=True, exist_ok=True)
    output = args.output_dir / f'windlane-v{version}-android.apk'
    with tempfile.TemporaryDirectory(prefix='.apk-', dir=args.output_dir) as temp:
        signed = build(Path(temp).resolve(), args.target_dir.resolve(), version)
        digest = hashlib.sha256(signed.read_bytes()).hexdigest()
        signed.chmod(0o644)
        signed.replace(output)
    output.with_suffix('.apk.sha256').write_text(f'{digest}  {output.name}\n', encoding='ascii')
    print(output)


if __name__ == '__main__':
    main()
