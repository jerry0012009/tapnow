# Companion & Backup 0.1.35 整合与回归验收记录

2026-12-15 在 Windows 上完成 TapNow 单站 `0.1.34` 与双站 `0.1.27` 的代码整合、打包与自动化回归。本次仅提交到 `jerry0012009/tapnow` PR（分支 `feat/companion-0.1.35` → `main`），未改动生产数据，未向 `jerry0012009/acu-tapnow` 推送 tag 或激活 `runtime-channel.json`，未调用任何付费模型。

## 单站 0.1.34 真实来源与功能盘点

- **来源仓库与提交**：`jerry0012009/acu-tapnow` tag `v0.1.34`（提交 `e27a8cd80643255b34edde89e58b89601eccc467`），与当前双站 `0.1.27`（`origin/main` `2c79fa2`）的共同祖先为 `f3df6c6`（`v0.1.22`）。
- **已确认的 0.1.34 核心功能清单**：
  - **固定扩展身份与双版本构建**：`extension-identities.json` 固定 Companion（`illffggofpdcjmdcenajnbmnokoclabh`）与 Backup（`lohhkeighnafehcjelhlimegfgpelghg`）公钥与派生 ID，支持 `scripts/build-editions.mjs` 校验与打包。
  - **ACU Runtime 原生连接与配置流**：新增 `entrypoints/connect/*`、`utils/runtime-native.ts`、`utils/runtime-popup.ts`、`utils/runtime-config.ts`、`utils/acu-endpoint.ts`，支持通过 `com.acucompute.tapnow` 原生消息通道领取 5 分钟授权并本地落盘校验回读；Popup 内直接发起原生连接并提供高级 JSON 导入回退；强制校验官方 `acucompute.com` / `acu.best` / `openai.com` HTTPS 端点。
  - **TapNow 国际站与国内站支持**：`utils/tapnow-site.ts` 统一 `https://app.tapnow.ai/*` 与 `https://app.tapnow.media/*` 匹配规则及同源 API/媒体 Referer 校验。
  - **视频素材读取与本地证据**：`utils/video.ts` 与 `entrypoints/background.ts` 支持视频节点与上游视频素材识别、通过本地 `com.acucompute.video` 抽帧与音频证据收集（235s 超时保护、结果视频身份变更失效保护）。
  - **创作记忆召回**：`utils/creative-memory.ts` 接入 `/private-acu/creative-assist` 召回，按服务端顺序展示前 5 条并转义来源内容。
  - **ACU 深色视觉体系**：`viewer/acu-theme.css`、`utils/acu-popup.css`、`utils/companion-panel.css`、`entrypoints/backup/style.css`、Lucide 图标与 Popup「常用设置 / API 配置」分页。
  - **备份与查看器增强**：`utils/backup/payload.ts`、`utils/backup/source.ts`、`entrypoints/backup/main.ts`、`editions/backup/*`、`viewer/graph.js` 增强分页节点抓取、跨站来源失效校验与增量复用。
  - **ACU Runtime 分发工具链**：`scripts/export-runtime-source.mjs`、`scripts/runtime-channel.mjs`、`distribution/runtime-release.yml`、`.github/workflows/release.yml`。

## 0.1.35 整合变更

- **版本升级**：`package.json`、`package-lock.json` 与双版 manifest 统一升至 `0.1.35`，不内置试用 Key。
- **双站与 WorkRally 完整保留**：
  - `wxt.config.ts` 与 `scripts/build-editions.mjs` 保留 `https://workrally.qq.com/*` 权限与内容脚本匹配、`sidePanel` 权限、`entrypoints/sidepanel/*` 及 `companion-public/`（含 `WorkRally-LICENSE.txt`、`zip-js-LICENSE.txt`）。
  - `entrypoints/tapnow.content.ts` 合并 `0.1.34` 的 ACU 深色面板、视频素材处理、创作记忆渲染与 `0.1.27` 的双站路由（`dockRoute`）、WorkRally 隐藏「节点审阅」仅留「副驾驶」侧栏入口（`tapnow:open-panel`）、`readTapNowSnapshot` 同源快照/关系降级、`.cv2-node-running__prompt` 及 `browser.storage.onChanged?.` 守卫。
  - `entrypoints/popup/main.ts` 合并 `0.1.34` 的 ACU 深色分页与 Runtime 原生连接，同时保留「打开侧栏」入口（`#openPanel`）。
- **分发导出脚本更新**：`scripts/export-runtime-source.mjs` 白名单补充 `companion-public`，确保导出到 `acu-tapnow` 时完整包含 WorkRally 侧栏静态资源与许可证，且继续排除 `.git`、历史包与私钥。
- **发布工作流与导出顺序修复**：`.github/workflows/release.yml`、`distribution/runtime-release.yml` 及 `docs/RUNTIME_AGENT.md` 均调整为先执行 `npm run extension:zip` 生成并核对 `.output/*/chrome-mv3` 产物，再执行 `npm test` 与 `npm audit --audit-level=high`，确保干净导出目录在无预置 `.output` 时保留全部产物断言并通过。
- **新增集成回归测试**：`test/companion-0135-integration.test.mjs` 校验 `0.1.35` 双版构建产物 manifest（固定 ID、双站匹配、`sidePanel`、`nativeMessaging`、`connect.html`、许可证文件）、`export-runtime-source.mjs` 白名单/排除项（含导出 `release.yml` 中 `extension:zip` 先于 `npm test` 的顺序断言）与端点校验。

## 发布包与 SHA-256

| 产物 | 文件数 | 大小 (Bytes) | SHA-256 |
| --- | ---: | ---: | --- |
| `releases/tapnow-companion-0.1.35-chrome.zip` | 20 | 118,633 | `cf857c66ba98a81d9e3fa489ab52327ba58b778dc295b7c59d677f81c7cd65ab` |
| `releases/tapnow-backup-0.1.35-chrome.zip` | 26 | 198,720 | `6f0a2944792850d4701260d40bf3df509e88c3bd4891ad6773b4896202931b4e` |

两份 ZIP 均已写入 `releases/SHA256SUMS.txt` 并通过 `scripts/build-editions.mjs zip` 逐条目完整性校验。

## 自动化回归与校验结果

- `npm run backup:typecheck`：通过（exit 0）。
- `npm test`：通过 **111 / 111**（0 失败，包含 `test/companion-0135-integration.test.mjs`、Runtime 原生连接、视频证据、创作记忆、TapNow API/路由、WorkRally 原图下载与本地查看器）。
- `npm audit --audit-level=high`：通过（0 漏洞）。
- `npm run extension:zip`：通过，生成并逐文件核对 20 个 Companion 文件与 26 个 Backup 文件。
- `node scripts/check-acu-ui.mjs`：通过（0 `pageerror`，覆盖键盘开关/折叠、设置保存/错误/连接状态、备份扫描守卫、响应式备份、图谱查看器与注入副驾驶面板；截图证据在 `artifacts/private/acu-ui`）。
- `npm run companion:test-viewport`：通过（脱敏 DOM 局部→全景→局部回放保留 5 节点、4 连线、`htmlBytes: 1215`；证据在 `artifacts/private/viewport-replay`）。
- `TAPNOW_LIFECYCLE=1 npm run companion:test-compat`：通过（原生 MV3 注入、经典/V2 路由、实时编辑、提及、缓存画布、SPA 切换、异步竞态、只读 GET、桌面/移动布局、重绘、快速 A-B-A 失效、后台审阅去重、重挂载与重注入清理；证据在 `artifacts/private/companion-compat/latest-run.json`）。
- `node scripts/check-backup-flow.mjs international` 与 `node scripts/check-backup-flow.mjs domestic`：双站点均通过（双扩展真实 MV3 注入、新旧画布、分页备份、站点专属媒体 Referer、SHA-256/回读校验、增量复用与跨站来源失效；证据在 `artifacts/private/backup-flow/international` 与 `artifacts/private/backup-flow/domestic`）。
- `node scripts/runtime-channel.mjs`：校验生成字段与上述两份 ZIP 的 SHA-256 及字节数完全一致（未在 `tapnow` 仓库提交未跟踪的 `runtime-channel.json`）。
- **干净环境与干净导出复核**：
  - 清理仓库 `.output` 后依次执行 `npm run extension:zip`（exit 0）→ `npm test`（**111 / 111**，exit 0）→ `node scripts/runtime-channel.mjs`（exit 0，双 ZIP SHA-256 与上表完全一致）。
  - 通过 `node scripts/export-runtime-source.mjs <EMPTY_TEMP_DIR>` 导出干净目录（导出前无 `.output`），在临时目录依次执行 `npm ci` → `npm run extension:zip`（20/26 文件逐项核对通过）→ `npm test`（**111 / 111**）→ `node scripts/runtime-channel.mjs`（生成双 ZIP SHA-256 与上表完全一致），随后清理临时目录。

## ACU Runtime 发布路径（待人工触发）

1. 本 PR 合入 `jerry0012009/tapnow` `main` 后，在干净目录运行：
   ```sh
   npm ci
   npm run extension:zip
   npm test
   node scripts/runtime-channel.mjs
   node scripts/export-runtime-source.mjs <EMPTY_EXPORT_DIR>
   ```
2. 将 `<EMPTY_EXPORT_DIR>` 同步到分发仓库 `jerry0012009/acu-tapnow`（遵循 `docs/RUNTIME_AGENT.md` 与 `distribution/runtime-release.yml`）。
3. 在 `jerry0012009/acu-tapnow` 推送 `v0.1.35` tag，触发工作流构建、校验并发布 `tapnow-companion-0.1.35-chrome.zip`、`tapnow-backup-0.1.35-chrome.zip` 与 `runtime-channel.json`。
4. 确认 Release 资产 URL 可下载且 SHA-256 匹配后，在 `acu-tapnow` `main` 激活 `runtime-channel.json`。

## 仍未验收项与证据边界

- **真实登录画布实测**：本次未接入真实登录的 TapNow 国际站、国内站或 WorkRally 在线画布；WorkRally 视口扫描与原图打包本次通过脱敏 DOM 回放与单元测试覆盖（真实画布 4 张原图 SHA-256 一致性仍沿用 `0.1.26` 既有记录）。
- **真实付费模型与视频 MCP 实测**：按要求未调用付费模型，后台审阅、创作记忆与视频证据均通过本地夹具/单元测试验证，未验收真实模型输出质量与真实 `com.acucompute.video` 宿主端到端调用。
- **实机 Chrome 与 ACU Runtime 加载门禁**：Windows/macOS 真实 Chrome「加载已解压的扩展程序」、从旧版升级后的本地存储保留，以及 ACU Runtime 当前用户 Native Messaging 宿主注册与 `connect.html` 端到端连接待发布前实机验收。
