# 逐风开发说明

## 目录约定

- `src/main.rs` 只负责进程入口，`src/cli/args.rs` 解析命令，`src/cli/mod.rs` 调度执行。命令行交互与报表分别在 `terminal.rs` 和 `reports.rs`。
- `src/web/listener.rs` 管理监听和桌面启动，`gateway.rs` 统一检查访问权限与请求来源，`dispatch.rs` 分派路由，`routes/` 负责具体处理。
- `modules/settings` 与 `modules/protocol` 是两个独立的 Rust 工作区成员。原有的 `PACE_*`、本机目录及存储键用于兼容旧版本。


- `console/src/index.html` 管理页面外壳，`sections/` 存放登录、规划面板、记录、地图、弹窗和 SVG 图标。
- `styles/` 按界面分区。公共色板和基础控件在 `base.css`，响应式规则跟随组件。
- `lib/` 包含请求客户端与格式化方法。 `features/identity`、`session`、`geo`、`records`、`preferences` 分别管理身份、表单、地图、记录和设置。`workspace.js` 负责页面切换、弹层与记录筛选，`planner.js` 让可视化选择器与原生字段保持同步。
- `console/build.mjs` 声明组装顺序。保留现有脚本间的函数调用，在单一私有闭包中执行。新增模块要在启动模块之前加入清单。SVG 图标以页内 symbol 提供，插画位于 `console/src/art/sunrise.png`。
- `src/web/assets.rs` 将 `console/dist` 资源嵌入 Rust，发布时只需带程序和随附文件。
- 主包、库、命令和发布工具入口均使用 `windlane`。原项目的历史记录见 `docs/notes` 与 `docs/release-notes`。

## 构建与回归

在项目根目录运行以下命令。前端构建用 Node.js 内置模块，无需下载 npm 依赖。静态对照与打包校验使用 Python 3.12。Rust 首次构建需准备锁文件中的依赖。

```sh
node console/build.mjs
node console/test.mjs
python3 tools/check_frontend.py
cargo fmt --all -- --check
cargo test --locked --workspace
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo build --locked --release
```

`console/controls-0.1.14.json` 来自上游 0.1.14 控制台 的结构快照。检查器核对字段类型、范围、默认值、选项和接口字面路径。它不检查真实账号是否能登录。请勿用真实账号做自动回归测试。

### 发布包

Windows x64 使用 `x86_64-pc-windows-gnu`（MinGW-w64）或 `x86_64-pc-windows-msvc`，Linux x64 静态包使用 `x86_64-unknown-linux-musl`。以下示例在已安装对应 Rust 目标和链接器的环境执行。

```sh
version=$(python3 tools/package_release.py version)
revision=$(git rev-parse HEAD)
for target in x86_64-pc-windows-gnu x86_64-unknown-linux-musl
do
    cargo build --locked --release --target "$target" || exit 1
    python3 tools/package_release.py package --target "$target" --tag "v$version" --revision "$revision" --output-dir release || exit 1
done
```

发布时将对应版本的压缩包和同名校验文件作为 GitHub Release 附件，`release/` 不纳入源码提交。

本机 Linux x86_64 GNU 构建可以使用 `python3 tools/package_release.py package --target x86_64-unknown-linux-gnu` 生成压缩包。在与目标平台相同的系统上把生成的归档路径传给 `python3 tools/verify_release.py` 做离线检查。该脚本会在临时目录运行解压出的程序，只对可信的本地构建使用。

浏览器样例、界面与构建细节见 [本次改版记录](docs/windlane/changes.md)。

### 平台入口与签名

图标源文件为 `packaging/brand/windlane.svg`。修改后用 PyGObject 和 librsvg 运行 `python3 packaging/brand/render.py`，再运行 `node console/build.mjs`。Windows GNU 构建需要 MinGW 的 windres，可用 `WINDRES` 指定路径。将 release 目录中的 windlane.exe 复制为单文件下载项即可。

Linux 桌面包使用静态构建。在仓库根目录执行下列命令。

```sh
binary="${CARGO_TARGET_DIR:-target}/x86_64-unknown-linux-musl/release/windlane"
python3 packaging/linux/build_deb.py --binary "$binary" --output-dir release
python3 packaging/linux/verify_deb.py "release/windlane_$(python3 tools/package_release.py version)_amd64.deb" --binary "$binary"
```

Android 需要 JDK 17、SDK 35 或更新版本、NDK r28 或更新版本和两个 Rust Android 目标。在 Linux 上设置 `ANDROID_JAR`、`BUILD_TOOLS` 和 `ANDROID_NDK_HOME`，并将各目标的 CC 与 AR 指向 NDK 中对应的 API 26 clang 与 llvm-ar。发布密钥放在仓库外，通过 `WINDLANE_KEYSTORE` 和 `WINDLANE_STORE_PASS` 交给签名脚本，后续升级沿用相同证书。更新版本时同步递增 Android 的 VERSION_CODE 与 iOS 的 CFBundleVersion。

```sh
cargo build --locked --release -p windlane-mobile --target aarch64-linux-android --target x86_64-linux-android
python3 packaging/android/build.py --target-dir "${CARGO_TARGET_DIR:-target}" --output-dir release
```

iPhone 设备包可用装有 Xcode 和 rustup 的 Mac 执行 `bash packaging/ios/build.sh`。产物只供编译验证，不包含 Apple 签名和描述文件。仓库的 iPhone 构建工作流只接受手动触发。
