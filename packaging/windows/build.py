"""Build a one-file Windows GUI launcher from the locked x64 GNU desktop build."""
from pathlib import Path
import argparse
import hashlib
import json
import os
import subprocess
import tempfile
import tomllib

ROOT = Path(__file__).resolve().parents[2]
TARGET = 'x86_64-pc-windows-gnu'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--target-dir', type=Path,
                        default=Path(os.environ.get('CARGO_TARGET_DIR', 'target')))
    parser.add_argument('--output-dir', type=Path, default=Path('release'))
    args = parser.parse_args()
    binary = args.target_dir.resolve() / TARGET / 'release/windlane.exe'
    semver = tomllib.loads((ROOT / 'Cargo.toml').read_text())['package']['version']
    version = '1.0' if semver == '1.0.0' else semver
    metadata = json.loads(subprocess.check_output(
        ['cargo', 'metadata', '--locked', '--offline', '--format-version', '1',
         '--filter-platform', TARGET], cwd=ROOT))
    manifest, = [Path(p['manifest_path']) for p in metadata['packages']
                 if p['name'] == 'webview2-com-sys']
    loader = manifest.parent / 'x64/WebView2Loader.dll'
    program = binary.read_bytes()
    if b'webview2loader.dll' not in program.lower() or b'wd-mark' not in program:
        raise SystemExit('Expected the embedded Windlane desktop executable')
    digest = hashlib.sha256(program + loader.read_bytes()).hexdigest()[:16]
    env = dict(os.environ, WINDLANE_EXE=str(binary), WINDLANE_LOADER=str(loader),
               WINDLANE_BUILD=f'{version}-{digest}')
    args.output_dir.mkdir(parents=True, exist_ok=True)
    destination = args.output_dir.resolve() / f'windlane-v{version}-windows-x86_64.exe'
    with tempfile.TemporaryDirectory() as temp:
        rc = Path(temp) / 'windlane.o'
        defines = [f'-DWL_{key}={val}' for key, val in zip(
            ('MAJOR', 'MINOR', 'PATCH'), semver.split('.'), strict=True)]
        subprocess.run([env.get('WINDRES', 'x86_64-w64-mingw32-windres'),
                        '--codepage=65001', '--output-format=coff', *defines,
                        f'-DWL_VERSION={version}', 'packaging/windows/windlane.rc', rc],
                       cwd=ROOT, check=True)
        subprocess.run(['rustc', '--edition=2024', '--target', TARGET, '-Copt-level=s',
                        '-Cstrip=symbols', '-Cpanic=abort', f'-Clink-arg={rc}',
                        '--remap-path-prefix', f'{ROOT}=/windlane',
                        'packaging/windows/portable.rs', '-o', destination],
                       env=env, check=True, cwd=ROOT)
    print(destination)


if __name__ == '__main__':
    main()
