# Companion 0.1.36 画布图文审阅

## 范围和授权

在 TapNow 画布选中节点，打开「节点审阅」，点击「检测」。0.1.35 在筛选准备好的图片时跳过了所有 `focused-node-output`，因此即使预检显示产物可读，只有产物图的节点也只会发文字。

节点审阅以当前 Key 无缓存请求 ACU 的 `GET /v1/private-acu/tapnow-capabilities`。只有版本 1、团队 GYZ、模型 `gpt-6.3-astra`、强度 high 和布尔 `canWrite` 全部匹配才进入团队流程。团队模型只用于本次请求，不改本机或同步设置。非成员、受限 Key、旧服务和无有效授权时仍用用户配置，保留原参考图范围和模型调用次数，面板注明未发送的产物。非 ACU 不探测团队能力。关闭图片时不发送图，也不开放图文反馈。混合视频沿用原采样流程。

## 请求和反馈

1. 在页面内读取活动节点的实时目标、上游文本、参考绑定、已有结果和版本。去除预览参数后请求原图，按解码尺寸记录原始与准备后字节、缩放、实际发送尺寸和版本摘要。单图 8 MB 以内保留原始字节，超过时最长边压至 2048 并编码 JPEG。上限 32 图、合计 2000 万 data URL 字符、请求 28 MB。文本预算按字符计算，不能据此推断实际 token 数。读取、解码或预算失败会明确提示并停止不完整的团队审阅。
2. 团队审阅先用 Astra high 提取按图编号的视觉事实，将模型观察和当前用户目标分开传入 `creative-assist`。正式审阅再次带图，以当前目标为先，按可见证据选择团队经验并提出下一次生成的具体改法。已有结果没有当前目标的生成证明。观察或召回不可用时明确提示，并保留直接图文审阅。两次模型请求都使用 `review_v1`。
3. 仅具备写入权限且正式响应同时包含 `X-ACU-TapNow-Feedback: gyz_v1` 及 `X-ACU-TapNow-Review` 时显示团队反馈。提交会再次核对画布、目标、节点、图片版本、账号、配置和写权限。原图任务、原始 assistant 文本、用户原话依次作为三条消息发送，关联同一 review UUID 和 Router 审阅请求 ID。每条新反馈使用单独的 feedback UUID，手动重试同一条时复用。仅接受 1 至 8 张 PNG、JPEG 或 WebP，单个 data URL 不超过 400 万字符，合计不超过 6 MB。原任务、原审阅和反馈分别限制 64000、16000 和 2000 字符，超出不截断提交。
4. 仅 HTTP 2xx 且 `X-ACU-TapNow-Feedback: submitted_v1` 表示已提交评估。清空可撤销未提交文字，更新另交原话。没有写入、删除或覆盖旧记忆的保证。点击检测、重新生成、面板开关和清空均不代表认可。

## 存储和验证

原图来自 TapNow。扩展以 `no-store` 读取，原图、审阅和反馈在当前页面的内容脚本和处理请求的 service worker 内存中使用。关闭面板、切换画布、重新审阅或卸载页面会释放原审阅关联，已发出的在途请求可能继续至结束或超时。插件不将审阅图写入 Chrome 扩展存储、备份目录或普通控制台日志。站点自身的页面缓存、独立备份、已发往模型及 Private ACU 的数据受各自策略管理。关闭面板不删除服务端记录。

从干净目录执行 `npm ci`、`npm run extension:zip`、`npm test`、`npm run backup:typecheck` 和 `npm audit --audit-level=high`。装好 Playwright Chromium 后运行 `npm run companion:test-visual`、`node scripts/check-acu-ui.mjs`、`node scripts/check-backup-flow.mjs`、`node scripts/check-backup-flow.mjs domestic` 和 `npm run companion:test-viewport`。桌面浏览器环境另执行 `TAPNOW_LIFECYCLE=1 npm run companion:test-compat`。稳定版 Chrome 可用 `TAPNOW_UI_INSTALL=1` 在独立配置中加载解压目录。

本地 120 项测试通过，依赖审计 0 漏洞。以 d89268b 为基线的 Companion 类型检查双方均零诊断。Chrome 157.0.8103.78 原生加载候选 ZIP 的解压目录，经典版、V2、桌面、移动、快速切换画布和重挂载通过。首次直接使用 root 启动兼容性检查被沙箱拒绝，稳定版命令行也未注入扩展，改用普通用户和扩展管理页加载后通过。首次合成色图截图失败后改为 Canvas 生成相同尺寸的 PNG，保留面板截图。真实 MV3 使用离线网络夹具核对同文异图、可见建议、重放、重试、更新、换稿、权限、换账号、缺回执和关图。合成结果仅证明协议和交互，真实建议质量及服务端学习需独立联测。

### 节点审阅追加回归

两个站点的侧栏只展示网页备份与设置，点击备份时才采集页面。TapNow 画布浮条保留节点审阅。选区不明确时禁止提交。切换节点或画布会清除旧建议和反馈，正式审阅与反馈发送前再次核对选区、文字和图片版本。请求已经发往服务器后无法撤回，旧响应不展示到新节点。同一稿件重新检测失败时保留上次成功建议并标注来源。

有写权限的 GYZ 成员在检测前可见自动评估告知。只有符合条件的当前输入、运行中提示或节点保存提示对应的正式审阅带 `metadata.acu_tapnow_learn=prompt_v1`。视觉提取、助手产出、上游生成文本、只读用户和手动反馈不带学习标记。文字审阅不做视觉提取，关图时发送零张图。带视频采样的审阅由服务端只评估原提示，成功完成、身份和写入均需服务端核验。受信审阅失败不自动重发，用户可以手动重试。普通用户和显式自定义提示保留原有约束。

`node scripts/check-node-review.mjs` 使用离线 Chromium MV3 核对双站侧栏、手动备份、纯文字自动评估标记、失败保留建议、召回期间换稿和反馈期间切换节点。`npm run companion:test-visual` 另核对原图顺序、只读权限、预提取与人工反馈不带学习标记、关图和历史回归。测试使用模拟服务，不证明服务器已写入经验。

### 文本节点的生成正文

`ec8b13f` 对同一文本节点的原提示和生成正文分别取值时，普通请求携带正文，GYZ 请求丢失正文。`node --import tsx --test test/review-text-output.test.ts` 可复验。修复后两条路径都只发一次正式审阅，`prompt` 保留原提示，`focus_node.text` 携带当前节点的生成正文。GYZ 沿用单项 20000 字符上限，超长时标记 `text_truncated`。正文单独作为审阅材料，自动学习的文字依据仍为符合来源要求的原提示。人工反馈重放原审阅输入，最后一条只放用户纠偏原话。

`node scripts/check-node-review.mjs` 还覆盖关闭图片、带图纠偏及节点 ID 和更新时间不变时更换正文。正文变化会使原审阅与反馈绑定失效，包括只改动截断位置之后的文字。

### 普通审阅缺图回归

开启图片发送并填写有效目标，使用 `gpt-6.1-sol` Responses。第二张参考图返回 HTTP 404 时，基线 `d89268b` 预期及实测为一次审阅、只发第一张图。`fa138f2` 错误地在读取失败时阻断了普通审阅，实测零次请求。修复后 `npm run companion:test-visual` 在真实 Chromium MV3 画布上复验如下。所有模型返回均由离线夹具提供。

| 输入 | 普通账号实际结果 | 授权 GYZ 实际结果 |
| --- | --- | --- |
| 两张参考图，第二张 404 | 一次审阅，只发第 1 张，显示建议并提示第 2 张未发送 | 提示第 2 张读取失败，零次 POST |
| 两张约 7.7 MB 的参考图和一张小图 | 一次审阅，只发第 1、3 张，保留编号并提示第 2 张超预算 | 提示超限，零次 POST |
| 一张小参考图和两张约 7.7 MB 的产物图 | 一次审阅，仅发小参考图 | 提示超限，零次 POST |

同笔脱敏响应在修复后的画布路径回放成功。首条助手消息只有空格，第二条为推理项，界面显示第三条 `final_answer` 的摘要及建议，全程一次本机模拟模型响应。

追加回归覆盖普通用户参考图未超限但产物图超限的场景。权限核验最长 20 秒，失败时显示降级提示。生成前分别定位可直接改词的地方和需要先修的参考图局部。无素材和可用上下文时，单字符占位输入在调用模型前拦截。短提示有图或可用文字时仍可审阅。

`node scripts/replay-review-response.mjs SANITIZED_JSON EXTENSION_DIR MODE` 可使用本机净化后的 Responses 外壳离线复验。`legacy-error` 复现旧版取到首项空白，`skip` 验证无可审内容时零模型请求，`valid` 验证有可审内容时读取 `final_answer` 的正式摘要和建议。未完成、拒答和字段不完整的答复不生成审阅，不因解析失败自动重试。响应文件不入库。

`scripts/check-visual-review.mjs` 导出 `runReview({ extensionDir, canvasId, nodeId, prompt, referenceImages, image, feedback, account, request })`。`referenceImages` 按原顺序接受文件路径或 Buffer，`image` 是可选已有结果，`feedback` 可省略。异步 `request(method, path, body, headers, account)` 接收去除授权头的请求，返回 `{ status, headers, body }`。浏览器侧拦截出站，回调由隔离联测环境提供。返回的 `requests` 含完整测试输入及图像，不得记录到普通日志或上传。禁止向真实账号写入合成记忆。

## 发布依赖

Console 能力判别和 Router 专用请求、团队权限、反馈回执及召回支持先通过独审并上线，再由发行负责人分发 Companion。沿用固定扩展 ID，保留 Backup 已验证的渠道条目。仓库双版构建生成的测试 ZIP 不会自动激活渠道。回滚时恢复上一个已验证的 Companion 条目，无法撤回已提交的服务器数据。
