# 逐风 Windlane 1.0.4 · 上游与第三方声明

## 工程来源与改动

逐风基于 [IRmsk/pace-forge](https://github.com/IRmsk/pace-forge) 0.1.14 的本地源码副本改编。上游项目的 MIT 版权声明如下，授权条款和免责声明见随附的 [LICENSE](LICENSE)。

> Copyright (c) 2026 IRmsk

本次改版将 Rust 主包与可执行文件命名为 `windlane`，将前端工程命名为 `windlane-console`。新版工作台重新设计了登录页、路线规划、跑步记录、地图和设置界面，并调整了前端构建、命令行提示、启动脚本与发行包校验。原有的配置环境变量与用户数据目录保持兼容。逐风自 1.0.0 起独立编号，重新组织了前端工程、控制台服务与命令行入口，增加了里程图表与快速记录切换。

## NekoSportsWorldTool

上游 `docs/release-notes/v0.1.14.md` 的许可说明及以下四个文件的头部注释注明，其中包含衍生自 **NekoSportsWorldTool** 的代码，适用 [知识共享署名－非商业性使用 4.0 国际许可协议（CC BY-NC 4.0）](https://creativecommons.org/licenses/by-nc/4.0/)。

- `src/api/gt4.rs`
- `src/api/gt4image.rs`
- `src/api/cheat.rs`
- `src/api/guard.rs`

逐风沿用这四个文件及其来源说明，未修改其中的代码。随附的 [CC BY-NC 4.0 全文](THIRD-PARTY-LICENSES/NekoSportsWorldTool-CC-BY-NC-4.0.txt) 包含署名、非商业性使用和标明修改等条款。上游 MIT 许可不能替代这些条款。

根据 [Pace Forge v0.1.14 的第三方声明](https://github.com/IRmsk/pace-forge/blob/v0.1.14/THIRD-PARTY.md)，[NekoSportsWorldTool](https://github.com/YanamiNeko/NekoSportsWorldTool) 的原作者为 **YanamiNeko**。上游同时提供了[代码镜像](https://github.com/GAN1112233131/NekoSportsWorldTool)。上述四个文件沿用上游改写或复用的版本。请保留署名，遵循 CC BY-NC 4.0 的非商业性使用要求。

## Leaflet 1.9.4

逐风随程序嵌入 [Leaflet](https://leafletjs.com/) 的脚本、样式和图标。其 BSD 2-Clause 许可证保留以下版权声明。

> Copyright (c) 2010-2023, Volodymyr Agafonkin  
> Copyright (c) 2010-2011, CloudMade  
> All rights reserved.

## 许可文件位置

下列路径均从源码目录或解压后的发行包根目录起算。请保留相应的版权声明、许可全文及免责声明。

| 组件 | 源码目录 | 二进制发行包 |
| --- | --- | --- |
| pace-forge 的 MIT 部分 | `LICENSE` | `LICENSE` |
| NekoSportsWorldTool 衍生代码 | `THIRD-PARTY-LICENSES/NekoSportsWorldTool-CC-BY-NC-4.0.txt` | `THIRD-PARTY-LICENSES/NekoSportsWorldTool-CC-BY-NC-4.0.txt` |
| Leaflet | `console/src/vendor/leaflet/LICENSE` | `THIRD-PARTY-LICENSES/Leaflet-BSD-2-Clause.txt` |
| Rust 依赖及内嵌数据 | `THIRD-PARTY-LICENSES/Bundled-dependencies.txt` | `THIRD-PARTY-LICENSES/Bundled-dependencies.txt` |

独立可执行文件可在应用内查看声明。Android 安装包将声明放在 `assets/` 下。Linux 安装包将声明放在 `/usr/share/doc/windlane/` 下。

## Rust 依赖与数据

[随附的依赖声明](THIRD-PARTY-LICENSES/Bundled-dependencies.txt) 汇集了各目标平台的常规依赖、源码链接及相应软件包提供的许可文件。各平台实际使用其中一部分。版本由 `Cargo.lock` 锁定。标有 `[manifest only]` 的包未附独立许可文件，索引列出其清单声明和来源。

- `webpki-roots` 提供的信任根数据采用 CDLA-Permissive-2.0，随附协议全文。
- `subtle` 使用 BSD-3-Clause，`rustls-webpki` 和 `untrusted` 使用 ISC。ICU4X 等组件适用 Unicode License v3。各组件的许可原文及版权声明见随附文件。
- Linux 托盘依赖链中的 `option-ext` 采用 MPL 2.0，可获取[对应版本的源码](https://crates.io/api/v1/crates/option-ext/0.2.0/download)。

开发者可在本地已缓存各平台所需 Cargo 包的环境中运行 `python3 tools/bundled_licenses.py` 重新生成声明，用 `python3 tools/bundled_licenses.py --check` 校验。

## 桌面组件

- 窗口使用 Tao，托盘使用 tray-icon，Windows 界面使用 WRY。这三个组件由 Tauri Programme 和各自的贡献者开发，随附 Apache License 2.0 全文。
- Windows 单文件包包含 Microsoft WebView2Loader.dll，来自 Cargo 锁定的 webview2-com-sys 包。Windows 运行时由 Microsoft 提供，详见 [WebView2 发行说明](https://learn.microsoft.com/microsoft-edge/webview2/concepts/distribution)。
- Linux 动态使用系统 GTK、WebKitGTK 和 Ayatana AppIndicator。
