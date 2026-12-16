# 逐风开发说明

## 目录约定

- `src/main.rs` 只负责进程入口，`src/cli/args.rs` 解析命令，`src/cli/mod.rs` 调度执行。命令行交互与报表分别在 `terminal.rs` 和 `reports.rs`。
- `src/web/listener.rs` 管理本机监听，`gateway.rs` 统一检查访问权限与请求来源，`dispatch.rs` 分派路由，`routes/` 负责具体处理。
- `modules/settings`、`modules/protocol` 和 `modules/run-metrics` 分别负责设置、协议与步态模拟。原有的 `PACE_*`、本机目录及存储键用于兼容旧版本。


- `console/src/index.html` 管理页面外壳，`sections/` 存放登录、规划面板、记录、地图、弹窗和 SVG 图标。
- `styles/` 按界面分区。公共色板和基础控件在 `base.css`，响应式规则跟随组件。
- `lib/` 包含请求客户端与格式化方法。 `features/identity`、`session`、`geo`、`records`、`preferences` 分别管理身份、表单、地图、记录和设置。`workspace.js` 负责页面切换、弹层与记录筛选，`planner.js` 让可视化选择器与原生字段保持同步。
- `console/build.mjs` 声明组装顺序。保留现有脚本间的函数调用，在单一私有闭包中执行。新增模块要在启动模块之前加入清单。SVG 图标以页内 symbol 提供，插画位于 `console/src/art/sunrise.png`。
- `src/web/assets.rs` 将 `console/dist` 资源嵌入 Rust，发布时只需带程序和随附文件。
- 主包、库、命令和发布工具入口均使用 `windlane`。原项目的历史记录见 `docs/notes` 与 `docs/release-notes`。

- `src/desktop/` 管理桌面窗口、托盘和重复启动。Windows 使用 Tao、WRY 和 WebView2，Linux 使用 Tao、GTK 3 和 WebKitGTK。命令 `windlane web` 仍然可以显式启动 HTTP 服务。
- `modules/mobile/` 为 Android 提供本地入口。桌面和 Android 都在本进程内启动受保护的回环监听器。启动密钥放在请求头中，禁止写入 URL 或日志。

## 构建与回归

Linux 构建需要 GTK 3、WebKitGTK 4.1、Ayatana AppIndicator 的开发包及 pkg-config。仅构建命令行版本可使用 `cargo build --no-default-features --features cli`。

在项目根目录运行以下命令。前端构建用 Node.js 内置模块，无需下载 npm 依赖。静态对照与打包校验使用 Python 3.12。Rust 首次构建需准备锁文件中的依赖。

```sh
node console/build.mjs
node console/test.mjs
python3 tools/check_frontend.py
python3 -B -m unittest discover -s tools -p 'test_*.py'
cargo fmt --all -- --check
cargo test --locked --workspace
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo build --locked --release
```

`console/controls-0.1.14.json` 来自上游 0.1.14 控制台 的结构快照。检查器核对字段类型、范围、默认值、选项和接口字面路径。它不检查真实账号是否能登录。请勿用真实账号做自动回归测试。

### 凭据和安装包检查

运行 `python3 -B tools/check_secrets.py --staged` 可检查即将提交的文件。要在本地提交时自动执行，请先确认仓库没有其他提交钩子，并审阅对应脚本。Linux 可运行 `git config --local core.hooksPath .githooks`，Git for Windows 可运行 `git config --local core.hooksPath .githooks/windows`，后者需要能用 `python` 调用 Python 3。

在装有 Python 3.11 或更高版本及 `dpkg-deb` 的 Linux 上，可运行以下命令检查完整发布目录。默认目录为 `release/`，也可传入其他目录路径。

```sh
python3 -B tools/check_release_privacy.py
```

目录应包含 Windows EXE、Linux 便携包和 DEB、Android APK 以及对应的 SHA256SUMS 文件，另可保留 APK 的单独摘要。工具只读检查摘要、归档文件清单、两个 Linux 主程序的一致性，以及常见凭据、用户目录和内嵌源码映射。Windows EXE 仅检查摘要和可直接读取的字节。发现异常时命令以非零状态退出。

检查范围有限。摘要只能核对文件与清单是否一致，无法证明发布者身份。内嵌网页仍可能被读取，检查通过也无法保证程序不能被反编译。

### 发布版本与许可

对外版本、Cargo 和前端包版本均为 `1.0.6`。发布前运行 `python3 tools/package_release.py version --tag v1.0.6`，核对标签与应用显示一致。Debian 版本保留 epoch `1:`，以便覆盖升级此前发布的包。

依赖变更后在已下载各目标依赖的环境中运行 `python3 tools/bundled_licenses.py`，再执行 `node console/build.mjs` 生成应用内声明。发布前用 `python3 tools/bundled_licenses.py --check` 校验，并人工复核没有独立许可文件的条目。

### 桌面发布

图标源文件为 `packaging/brand/windlane.svg`。修改后用 PyGObject 和 librsvg 运行 `python3 packaging/brand/render.py`，再运行 `node console/build.mjs`。

Linux x64 的打包脚本同时生成 DEB 和便携归档。后者依赖目标机上的 GTK 和 WebKitGTK。

```sh
cargo build --locked --release --bin windlane --target x86_64-unknown-linux-gnu
binary="${CARGO_TARGET_DIR:-target}/x86_64-unknown-linux-gnu/release/windlane"
python3 packaging/linux/build_deb.py --binary "$binary" --output-dir release
python3 packaging/linux/verify_deb.py "release/windlane_$(python3 tools/package_release.py version)_amd64.deb" --binary "$binary"
```

Windows x64 交叉构建需要 MinGW-w64、windres、Python 3.11+ 和 Rust 的 GNU 目标。发布脚本将桌面程序与锁定版本的 WebView2Loader.dll 一起封装。单独复制中间目录的二进制会漏掉 DLL。测试工作流只接受手动触发，并在运行前核对 GitHub Release 附件的 SHA-256。

```sh
cargo build --locked --release --bin windlane --target x86_64-pc-windows-gnu
python3 packaging/windows/build.py --output-dir release
```

### Android

Android 需要 JDK 17、SDK 35 或更新版本、NDK r28 或更新版本和两个 Rust Android 目标。在 Linux 上设置 `ANDROID_JAR`、`BUILD_TOOLS` 和 `ANDROID_NDK_HOME`，并将各目标的 CC 与 AR 指向 NDK 中对应的 API 26 clang 与 llvm-ar。发布密钥放在仓库外，用 `WINDLANE_KEYSTORE` 指定密钥库，用 `WINDLANE_STORE_PASS_FILE` 指定仓库外仅本人可读的口令文件。签名脚本也兼容 `WINDLANE_STORE_PASS` 环境变量。后续升级沿用相同证书。更新版本时同步递增 Android 的 VERSION_CODE。

```sh
cargo build --locked --release -p windlane-mobile --target aarch64-linux-android --target x86_64-linux-android
python3 packaging/android/build.py --target-dir "${CARGO_TARGET_DIR:-target}" --output-dir release
```
