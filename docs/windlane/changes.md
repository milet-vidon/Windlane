# Windlane 1.0.0 改版记录

## 版本基线

基于 Pace Forge 0.1.14 开始独立维护。沿用原 API、授权检查、提交确认、会话目录、浏览器本地路线键与数据格式。上游账号、网络协议和路线计算不随品牌更名而重写。

界面从原来的长表单拆成工作台、记录面板及独立对话框。手绘、选点和禁区编辑互斥。查看记录时退出编辑状态，保留已画内容。快速切换记录时只显示最近一次选择的结果。账号身份变化时重新载入工作台，避免显示其他账号的详情。计时显示先取整再拆分分钟与秒。

## 工作台和工程结构

桌面端采用侧边导航、地图和独立参数面板。窄屏使用底部导航。里程柱状图根据加载的记录排序，保留原列表索引，选柱后同步轨迹详情。快速查找只在当前页面的菜单和已加载记录里搜索。搜索结果只能导航，不触发提交或修改账号。

`console/` 同时管理前端源码、测试与可嵌入的静态文件。构建时检查前端版本与主程序版本一致。CLI 参数解析与命令调度分离，Web 服务在业务路由前统一检查来源。模块分工及构建方法见[开发说明](../../CONTRIBUTING.md)。

## 交付与验收

发行包支持 Windows x86_64 和 Linux x86_64。无参数启动会在本机监听成功后尝试打开默认浏览器。显式使用 web 命令时仍由用户手动访问。离线测试覆盖原 119 个静态 ID、26 项下拉选项、22 条接口路径以及账号选择、登录表单、口令、正常工作台、窄屏操作。样例中的校园、地图、记录和账号均为虚构内容，不能用于评估真实学校的政策或实际联网表现。

源码目录的 `tools/preview/` 包含离线演示与开发用的模拟服务。运行 `python3 tools/preview/build_demo.py` 生成单文件交互预览。生产程序不读取样例。原始许可、来源与署名见 [第三方说明](../../THIRD-PARTY.md)。

## 历史路线选段

新增 `features/geo/route-shape.js` 和 `features/records/route-focus.js`，分别处理折线投影、开闭路线裁剪以及地图、点位和表单同步。从记录复用、载入收藏或切回历史路线时默认使用记分跑，默认不生成操场环线。选段支持回放、收藏与重置，点击相距过远的点不会更改选择。进入记录页时暂时隐藏选段，返回后恢复。点位查询与预览忽略切换路线之前发出的过期响应。自定义路径末点与设置终点吻合时，不再自动补回起点的直线。

选取起终点时允许离原线 50 米。查点后显示各点到所选折线的距离，15 米内的数量仅供地图对照。点位数量和位置以服务端为准。演示数据不关联真实账号，运行 `node console/test.mjs` 可复查路线几何及原界面的兼容性。

## 重叠围栏和点位查询

前端在本地按围栏边界切分历史线段，以场内长度占比推荐打卡区域。多个场地都覆盖至少 85% 的路线时，优先选择面积较小的场地。小场地的重心在围栏内且距路线不超过 50 米时，可用作查点中心。其他情况使用场内靠近所选路程中点的位置。「地图选中心」支持手动覆盖，「恢复自动」重新推荐。路线与所有已配置的围栏都不重合时，不自动查询其他场地。

`features/records/route-venue.js` 管理选区、中心和自动查询。选段、选场地或改中心后等待 400 毫秒，只查询最后一次选择。查点中心和历史路线的起终点独立。户外跑跳过自动查询和预览中的打卡统计。仅接受当前账号围栏列表中的场地，显式选择失效时返回错误。查点和规划共用场地、查点中心、目标距离与同一份短时缓存，区分账号及学校。点位查询失败时显示错误，防止把网络问题误判为没有点位。界面分别说明围栏归属和与路线的距离，不删除区域外的点。点位由平台分配，客户端无法保证一定在指定范围内。

查点时在进入缓存前将内部的 BD-09 查询坐标还原为 GCJ-02。普通选场使用起点，沿历史路线选点时使用选定的中心。围栏判断和内部几何统一用 BD-09，地图展示用 GCJ-02。保留平台分配的全部点、点名与顺序。对于选定具体场地的记分跑，如果有场外点，先于轨迹规划中止，预览显示原始点位与场内数量。未指定场地、无围栏以及户外跑继续沿用各自的选区规则。全程不自动重试查点。

热量字段检查使用离线构造记录进行，未做真实提交。当前单人网页提交沿用默认 68 kg，提交页的手动体重没有传入实际运行参数。本次仅检查，未修改热量字段和体重处理。

## 美术资源

登录页使用内置图像生成工具 imagegen 生成的原创插画。源路径为 `console/src/art/sunrise.png`，构建路径为 `console/dist/assets/sunrise.png`。图标和标志由页面内 SVG 定义。下方保留生成插画时使用的完整提示词。

> An original and very beautiful graphic art print for an upscale athletics running app login screen. No text anywhere. Portrait 4:5 full bleed. A single athletic adult woman with windblown long black tied ponytail, light ivory sports tank, dark navy running shorts, tiny tangerine racing shoes, in a powerful full-body running stride to the right, seen slightly from behind in profile, normal athletic proportions. Place her at 54% across and 54% down, about 35% of the image height. She is running on a sweeping vermilion orange-red outdoor athletics track with dramatically curving foreshortened ivory parallel lane lines, at sunrise next to a calm lake. Long navy shadow sweeping to lower left. Large pale golden circular sun disk at right, layered distant rows of indigo and blue misty foothills, a few tall dark pines on left, rolling horizon, a little light catching lake. Cream apricot sunlit sky above, fine horizontal streak clouds, a few distant bird silhouettes. Top left has quiet open sky. Dynamic, energetic, powerful, optimistically cinematic. Compose like a gorgeous vintage Japanese graphic travel poster crossed with a sophisticated contemporary sports editorial illustration, sharp simple geometric shapes with subtle tactile screenprint grain and rich light, gradations and depth, high contrast. Restrained palette of vivid vermilion, dark midnight ink blue, apricot cream and cool dusky periwinkle blue. Artwork covers all edges, absolutely no letters, words, lane numbers, logos, signs, frames or watermarks. No UI, not a mockup.
