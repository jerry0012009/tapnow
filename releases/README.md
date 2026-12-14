# TapNow Chrome 扩展

## Companion & Backup 0.1.35 双站 + ACU Runtime 整合版

[下载 Companion Chrome ZIP](tapnow-companion-0.1.35-chrome.zip) · [下载 Backup Chrome ZIP](tapnow-backup-0.1.35-chrome.zip) · [查看整合与回归验收记录](../docs/COMPANION_WORKRALLY_ACCEPTANCE-0.1.35.md)

将单站 `0.1.34`（来自 `jerry0012009/acu-tapnow` tag `v0.1.34`）的全部功能并入当前双站 `0.1.27`：保留固定 Runtime 扩展 ID、TapNow 国际/国内站与 WorkRally 双站兼容、WorkRally 侧栏与原图 ZIP 备份能力，同时整合 ACU Runtime 原生连接（`connect.html` / `com.acucompute.tapnow`）、ACU 深色界面与设置分页、创作记忆召回、视频素材本地抽帧与音频证据（`com.acucompute.video`）以及跨站/分页备份流。不包含任何试用 Key。Windows 自动化单元测试（111/111）、UI 检查、视口快照回放、MV3 兼容与生命周期回归、国际/国内备份流均通过；真实登录画布、付费模型及 ACU Runtime 实机加载仍待人工验收，边界见验收记录。

## Companion 0.1.27 双站版

[下载 Chrome ZIP](tapnow-companion-0.1.27-chrome.zip) · [查看兼容性与视口快照回归](../docs/COMPANION_WORKRALLY_ACCEPTANCE-0.1.27.md)

修复 TapNow API 请求的同源认证，并在快照或关系请求失败时记录错误和降级来源。WorkRally 备份会在视口扫描期间合并去重节点、提示词和连线，HTML 摘要及搜索内容覆盖已扫描视口。Windows Chrome for Testing 的双站兼容、失败降级和脱敏视口回放通过。真实登录画布和模型审阅未在 0.1.27 验收，边界见验收记录。

## Companion 0.1.26 双站版

[下载 Chrome ZIP](tapnow-companion-0.1.26-chrome.zip) · [查看登录画布实测记录](../docs/COMPANION_WORKRALLY_ACCEPTANCE-0.1.26.md)

如果同时安装了 TapNow 单站版，TapNow 画布中请点击绿色「双站副驾驶」。两个扩展的浮条独立显示，设置和备份各自保存。

按下方步骤安装后，刷新已打开的页面。在 TapNow 工作空间或 WorkRally 无限画布中打开具体画布，选中一个节点，点击浮条「副驾驶」→「读取当前页」。切换节点后重新读取。TapNow 浮条还提供「节点审阅」。

WorkRally 画布中点击「网页备份」→「备份当前页」，保持侧栏打开。扩展会调整画布视图，用小地图查找尚未显示的节点，按地址去重并自动下载一个原图 ZIP。备份卡片会列出扫描范围和打包结果，可逐张重试或重新打包。TapNow 在卡片中逐张下载。离线 HTML 使用长边最多 1200 像素的预览图。

本地简报、镜头草案、交接稿、备份与导出可直接使用。问答和模型检测需要在「设置」中配置模型及 API Key。问答会发送当前上下文，检测可能发送节点文字和图片，服务商可能收费。

## 历史版本

试用版 [Companion 0.1.21 下载](https://github.com/jerry0012009/tapnow/releases/download/v0.1.21/tapnow-companion-0.1.21-chrome.zip)。
默认模型 `gpt-6.1-sol`，LLM 和图片素材发送默认启用，不需要勾选；内置发布者授权
分发的限额试用 Key。点击“检测”才会发送节点文字和图片，可能产生费用。
已有用户 Key 和自定义模型保留，旧默认模型自动迁移。试用 Key 随安装包可被提取，
不承诺永久可用。真实账号、真实模型和真站新旧画布仍待本地 PC 验收。

本地候选：[Companion 0.1.20](tapnow-companion-0.1.20-chrome.zip)。补修编辑器重绘、
快速画布切换及重挂载/重新注入清理。构建 bundle 和 CfT 原生 MV3 本地回归均通过，
真实账号/真站验收仍未完成。见 [本轮验收边界](../docs/COMPANION_LOCAL_INTEGRATION_2026-11-12.md)。

本地候选包：[Companion 0.1.19](tapnow-companion-0.1.19-chrome.zip)。修复新版画布
路由、缓存画布焦点与实时提示词读取，保留旧版支持。自动化回归已通过，
但主站安全检查阻止了登录实测，尚不能作为完整兼容验收版本。
详见 [兼容排查报告](../docs/COMPANION_COMPAT_2026-11-12.md)。

两个独立插件，按需安装：

- [Backup v0.1.16 下载](https://github.com/jerry0012009/tapnow/releases/tag/v0.1.16)：资产备份、本地画布查看、完整性核对。
- [Companion v0.1.15 下载](https://github.com/jerry0012009/tapnow/releases/tag/v0.1.15)：副驾驶、节点检测、可选 LLM 审阅。

Backup 0.1.15 的 ZIP 存在查看器图标初始化错误，请使用 0.1.16。
0.1.14 下载的备份不需要为此重新下载。修复原因与最终 ZIP 实测见
[v0.1.16 说明](v0.1.16.md)。

## 安装与更新

1. 下载所需扩展 ZIP，解压到固定目录。
2. 打开 `chrome://extensions`，启用“开发者模式”。
3. 点击“加载已解压的扩展程序”，选择解压目录。
4. 更新时可替换原扩展目录中的代码，再点击重新加载；或停用旧版并加载新目录，避免重复启用同一插件。
5. 关闭旧扩展页面，重新打开。备份目录不需要删除或重建。

这是个人试用预发布包，不是 Chrome Web Store 安装包。
普通用户无需安装 Node.js 或运行构建命令。

## 资产备份

登录并打开目标 TapNow 画布，点击“备份此画布”，确认备份页显示的画布名称、ID 和来源标签页。
项目列表只是入口，需要打开具体画布。选择本地目录并授权，扫描后设置本轮新增上限，
点击“开始 / 增量补齐”，保持 Chrome 与备份页打开。

单资源失败会记录并继续；再次选择相同目录扫描可复核、复用和补漏。
备份不依赖 LLM，不压缩原文件。当前支持单画布，尚不是完整工作空间枚举产品。

## 本地资产库

Backup 内置“查看本地备份”，选择备份总目录、`tapnow-backup` 或具体画布目录，
即可浏览节点、连线、文字、提示词、引用和资源状态。
图片、视频、音频从本地文件按需加载，不需要登录 TapNow，也不需要启动服务器。

点击“核对完整性”重新读取文件并验证大小和 SHA-256，可导出 JSON 核对报告。
清单保存比例不是本次重新核对的结果；本地核对也不证明云端没有遗漏。

服务器版查看器仍可使用，见 [部署与数据格式](../docs/BACKUP_VIEWER.md)。

## 副驾驶

Companion 包含网页备份、离线 HTML 预览和 WorkRally、TapNow 双站画布读取。原图下载只接受已识别的两站图片地址，并在保存前核对实际返回的图片尺寸。旧备份可以继续查看和导出，新备份才会记录原图下载入口。
LLM 默认关闭；API Key 保存在本机扩展存储，不上传本仓库。
