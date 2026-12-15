# 逐风 Windlane 1.0.3 · 上游与第三方声明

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

其他 Rust 依赖的名称与版本记录在源码的 `Cargo.lock` 中，各依赖保留自身的许可。

## 桌面组件

- 窗口使用 Tao，托盘使用 tray-icon，Windows 界面使用 WRY。这三个组件由 Tauri Programme 和各自的贡献者开发，随附 Apache License 2.0 全文。
- Windows 单文件包包含 Microsoft WebView2Loader.dll，来自 Cargo 锁定的 webview2-com-sys 包。Windows 运行时由 Microsoft 提供，详见 [WebView2 发行说明](https://learn.microsoft.com/microsoft-edge/webview2/concepts/distribution)。
- Linux 动态使用系统 GTK、WebKitGTK 和 Ayatana AppIndicator。
