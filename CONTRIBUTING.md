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
