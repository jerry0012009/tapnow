# Companion 0.1.27 兼容性与视口快照回归

2026-12-15 在 Windows 上构建 Companion 0.1.27。正式安装包为 [tapnow-companion-0.1.27-chrome.zip](../releases/tapnow-companion-0.1.27-chrome.zip)，SHA-256 为 `F2AFAA049690EEBC68D7D14C055F4C10FDF5A0590A05A568597F8CB101E5BE7C`。构建脚本逐条目核对 ZIP 与 13 个输出文件。解压副本位于 `artifacts/private/final-0.1.27`，对应本机安装目录为 `C:\Users\wzr00\TapNow-WorkRally-0.1.23`。

## 自动化回归

- `npm test` 通过 83 项。包含 TapNow 快照接口 401、403、404、无效 JSON、关系接口部分失败、保留快照并记录关系错误、节点关系映射等测试。
- `npm run backup:typecheck` 通过。
- `npm run companion:test-compat -- releases/tapnow-companion-0.1.27-chrome.zip` 使用 Chrome for Testing 加载正式 ZIP 通过。覆盖 TapNow 经典与新版路由、API 来源和计数、未渲染上游文本及连线、关系失败、快照失败时标为 DOM 且不报告隐藏上游、跨画布切换、请求只读 GET、桌面与移动侧栏布局。
- `npm run companion:test-viewport` 通过。脱敏 DOM 夹具由局部视图开始，展开全景后回到局部视图，结果保留去重后的 5 个节点、5 段提示词和 4 条连线。HTML 文件和搜索摘要包含所有夹具节点及提示词，选中节点仍排在前面。夹具输出位于 `artifacts/private/viewport-replay`。

## 证据边界

TapNow 与 WorkRally 的授权登录页当前无法从本次 Windows 会话接入，因此 0.1.27 未在真实登录画布中实测。WorkRally 局部→全景→局部行为和 HTML 完整性是脱敏 DOM 回放，不是站点 UI 实测。0.1.26 在 WorkRally 已登录画布上测得 4 张原图与平台原生下载的 SHA-256 全部一致，该项为既有 0.1.26 证据，未在 0.1.27 重复下载。节点审阅只验证本地 fixture 捕获上下文，未请求模型，模型质量未验收。

本次测试未读取或导出登录凭证，未向模型发送内容，也未对真实画布进行写入。运行兼容回归时对页面请求进行拦截，测试数据为合成夹具。
