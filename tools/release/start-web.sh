#!/bin/sh
set -eu
script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cd "$script_dir"
if [ ! -x ./windlane ]; then
  printf '%s\n' '请完整解压软件包，并确认 windlane 具有执行权限。' >&2
  exit 1
fi
printf '%s\n' '若浏览器未自动打开，请访问 http://127.0.0.1:9999/'
printf '%s\n' 'Windlane 逐风运行期间请保留此终端，按 Ctrl+C 停止。'
exec ./windlane
