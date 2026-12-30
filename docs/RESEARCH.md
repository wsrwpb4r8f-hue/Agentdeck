# AgentDeck 调研报告：用户痛点与增强方案

> 调研时间：2026-12-29 ｜ 方法：公开 README / Issues / Releases / 官方文档 / 社区评测检索（web_search + web_fetch）。
> 目标：为「AgentDeck v0.1」的功能取舍提供一手证据，并给出一份可挑选优先级的增强路线。
> **2026-12-29 更新（v0.3.0）**：第五章 v0.2 / v0.3 建议除「浏览器侧栏伴侣扩展」「移动端」外已全部落地，实现状态与未验证边界见文末「七」。
> **2026-12-30 更新（v0.4.0）**：v0.4 五大块（智能额度池 2.0 / 双项目打通 / 多模型体验 / RAG+记忆+隐私盾 / MCP 2.0+工程稳健）全部落地，逐项来源与状态见 [V0.4_NOTES.md](V0.4_NOTES.md) 与文末「八」。

---

## 一、参考项目：叠号（`ldjx7/multi-agent-account-manager`）

- 仓库：<https://github.com/ldjx7/multi-agent-account-manager>（2,408 stars，Apache-2.0，创建于 2026-11-18，Tauri 2 + Rust + TypeScript）
- Releases：<https://github.com/ldjx7/multi-agent-account-manager/releases/tag/v0.9.19>（截至 2026-12-29 已迭代到 v0.9.19；提供**官方版**（Pro 私有扩展 + 官方遥测默认开启）与**纯开源社区版**两种构建）
- DeepWiki 架构概览：<https://deepwiki.com/ldjx7/multi-agent-account-manager>
- 图文教程：<https://diehao.ldjx7.qzz.io/guide>

**它的核心卖点**（来自 README / guide）：
1. 多平台（Muse/Hark/Cue(Manus)/豆包/ChatGPT Dot/Gemini）+ 自定义站点，各账号独立隔离容器、升级保留登录态。
2. 实时额度展示（5 小时/周限额、Credits、积分），紧凑进度条 + 悬浮详情。
3. 多 AI 群聊（并行讨论 / 评审流 / A2A 接力 / 指挥官派活）与「一键群发」。
4. 四端代理池（内置 sing-box）：订阅解析、按平台直测 RTT、绕过系统 TUN、粘性 IP `{account}/{session}`、动态 `{rand}`。
5. 端到端加密同步（局域网扫码、WebDAV、`.maam` 加密备份）、移动端、浏览器侧栏扩展、消息通道（微信/QQ 机器人）。
6. 本地 `127.0.0.1` Bearer 鉴权 MCP 服务（不暴露 Cookie），可被外部 Agent 调用。
7. 扩展/创作工作台（Pro）：参考图生视频、无限画布等。

**我们从它身上学到的、值得保留的体验**：一账号一隔离容器、额度进度条 + 重置倒计时、群聊 4 模式、一键群发、`127.0.0.1` MCP Bearer、`.agentdeck.json` 加密备份思路。
**我们不照搬的部分**：闭源 Pro 扩展、官方遥测（默认开启）、原生协议逆向（Muse Noise/Protobuf、Hark/Dot 私有协议）、sing-box 代理内核、移动端同步。AgentDeck 采用**完全原创实现、Apache-2.0、零遥测、纯本地**。

---

## 二、技术可行性调研

### 1. 多账号隔离：Electron vs Tauri 2 vs 独立 Chrome 配置目录

| 方案 | 隔离机制 | 现状（2026-12） | 结论 |
| --- | --- | --- | --- |
| **Electron `session.fromPartition('persist:acc_xxx')`** | 每个 partition 拥有完全独立的 cookie / localStorage / IndexedDB / Service Worker / HTTP 缓存 / **代理设置** / 权限处理器 | 官方文档：<https://www.electronjs.org/docs/latest/api/session>；主流多账号浏览器如 `PZRvm/multi-session-browser` 即用 `persist:sess-<id>` + `WebContentsView`：<https://github.com/PZRvm/multi-session-browser>；实践总结：<https://entalogics.com/blog/electron-session-partitions-multi-account-apps> | ✅ **选它**。跨平台一致（Win/macOS/Linux），可 per-session `setProxy` + `webContents.on('login')` 处理代理用户名密码（<https://proxyhub.me/en/post-electron-views-can-have-separate-http-proxy-accounts.html>），且 `session.cookies` API 让 Cookie 导入导出非常直接 |
| Tauri 2 `dataDirectory` / `profileIdentifier` | 2.9 起有 `dataDirectory`（macOS 不支持）；2.13 起有 `profileIdentifier`（16 字节 UUID → macOS WKWebsiteDataStore / Windows WebView2 profile；**Linux / Android 不支持**） | 官方 API：<https://v2.tauri.app/reference/javascript/api/namespacewebview/>；配置：<https://v2.tauri.app/reference/config/>；feature request #9285 讨论了多年：<https://github.com/tauri-apps/tauri/issues/9285>；2.13 解读：<https://code404zero.com/en/tauri-2-13-webview-profiles-window-open/> | ⚠️ Linux 无法隔离，代理/UA/Cookie 导入导出能力弱，需要 Rust 工具链；叠号的「独立容器」实际靠 Rust 侧分别处理各平台 |
| Chrome `--user-data-dir` 多开 | 每个目录一个浏览器进程 | 无法内嵌统一 UI、窗口管理割裂、代理仍需系统/扩展 | ❌ |

**Electron 的已知坑与我们的应对**：
- **Google 登录被拦**：Google 把 `<webview>` 等内嵌浏览器判为不安全（electron#22346；`bmilioli/pinp` 与 `xidik12/oculo` 的实践：<https://github.com/bmilioli/pinp>、<https://github.com/xidik12/oculo/commit/725198ceb614eb8b2c8c2f68fed1d821fce6187e>）。应对：① 用**顶层 `WebContentsView`** 加载（而非 `<webview>` 标签）并去掉 UA 里的 `Electron/` 标识；② 登录弹窗在同一 partition 里以独立 `BrowserWindow` 打开；③ 仍被拦时提供**Cookie 导入**（支持 JSON 数组 / Playwright storageState / Netscape `cookies.txt` / `name=value` 头，自动过滤无关域名）。
- **代理认证**：Chromium 的 `setProxy` 规则不能带账号密码，需配合 `webContents.on('login')` 在 `authInfo.isProxy` 时回调用户名密码；切换代理后要 `closeAllConnections()` 防止旧连接复用。
- **权限处理器**：每个 partition 的 session 需单独注册 `setPermissionRequestHandler`，只放行 `clipboard-sanitized-write / fullscreen / pointerLock`，拒绝摄像头/麦克风/定位/通知。
- **WebContentsView 与渲染器的层叠**：原生视图永远盖在 DOM 之上，因此用「容器 `getBoundingClientRect()` → `setBounds`」同步位置，打开模态框时先把视图 detach（我们的 `AccountViewManager` 与 `WebWorkspace` 已实现）。
- **升级不丢登录态**：partition 落在 `userData/Partitions/acc_xxx`，应用升级（换版本安装）不会清除 `userData`；与叠号 `v0.8+` 的 SQLite 保登录思路一致。

### 2. 多模型客户端可借鉴的体验

- **Open WebUI**：Compare Models（同发多模型并排对比）+ **Merge Responses**（把多模型回答交给强模型合并）：<https://docs.openwebui.com/features/chat/>；对比 LibreChat：<https://docs.openwebui.com/alternatives/librechat/>
- **LibreChat**（MIT，48.7k stars）：多 provider 配置、Presets（系统提示词/模型预设）、Artifacts、Custom Endpoints：<https://github.com/LibreChat-AI/LibreChat>
- **Cherry Studio**：桌面端、300+ 预设助手、多模型并排回答、Ollama/LM Studio 本地模型（<https://faun.dev/toolbox/cherry-studio-vs-librechat/>）
- **ChatBox**：上下文/token 用量统计诉求（issue #859）：<https://github.com/chatboxai/chatbox/issues/859>

→ 设计映射：我们的 4 种群聊模式 = Broadcast（对比）+ Discussion（Merge/Meta-review）+ Review Chain（评审流）+ Relay（接力）。

### 3. GitHub Actions 免费跨平台打包（未签名）

- electron-builder 官方 GH Actions 指南：<https://www.electron.build/docs/features/github-actions/>（`matrix.os` + `npx electron-builder --publish never/always`，用 `GITHUB_TOKEN`）。
- 社区现行做法：**每个平台 job 只上传 artifact，再由单独 release job 统一创建 Release**（避免并行 `--publish always` 竞争产生重复 draft）：<https://github.com/kevinmcaleer/Snakie/blob/master/.github/workflows/release.yml>、<https://github.com/supermarsx/standard-red-notes/blob/45e862b44c9f361d69266ae4e2fbfb2300e3239e/.github/workflows/srn-desktop.yml>。
- 无付费签名：设 `CSC_IDENTITY_AUTO_DISCOVERY: false`、mac `identity: null`；产物名与 SHA256SUMS 由 release job 生成（`sha256sum`）。
- 行动版本：`actions/checkout@v4`、`actions/setup-node@v4`（`node-version: 22`, `cache: npm`）、`actions/upload-artifact@v4`、`actions/download-artifact@v4`、`softprops/action-gh-release@v2` —— 均为长期稳定、广泛使用的版本。

### 4. 本地 MCP Server

- MCP TypeScript SDK 的 Streamable HTTP 指南（2026）：<https://ts.sdk.modelcontextprotocol.io/v2/serving/http>；鉴权：<https://ts.sdk.modelcontextprotocol.io/v2/serving/authorization>
- 关键安全要点：**必须**在 handler 前做 `Host` 校验（防 DNS 重绑定）与 `Origin` 校验、Bearer 校验（`WWW-Authenticate`）；SDK 的 `createMcpHandler` 本身不验 token。
- 我们的实现（`src/core/mcp.ts`）：纯 `node:http` 零依赖 JSON-RPC 2.0，`POST /mcp`（GET→405），`initialize` 支持 `2025-06-18 / 2025-03-26 / 2024-11-05`，`notifications/*` 返回 202，7 个工具（6 只读 + 1 受控 `run_broadcast`）；Bearer 用 SHA-256 + `timingSafeEqual` 恒定时间比较；`Host` 只允许 `127.0.0.1/localhost/[::1]:port`，`Origin` 仅允许同端口回环；请求体上限 1MB。

---

## 三、真实用户需求与高频痛点（证据驱动）

### A. 叠号 Issues / Releases 里暴露的用户痛点（附 issue 号）

| 主题 | 证据（issue / 发布说明） | 说明 |
| --- | --- | --- |
| 登录态脆弱 & Cookie 误伤 | #27「Gemini 网页端导入 Cookie 后还是未登录」#129「导入 .maam 后误删 `.deferred-sync-cookies.json`，账号全报未读取到登录 Cookie」#140「账号失效后误登另一账号，列表出现重复账号」 | 账号/登录态管理是最高频事故源；用户需要**清晰的隔离边界 + 手动 Cookie 导入/导出 + 可恢复** |
| 代理配置门槛高 | #49「iOS 代理隧道测速正常、发送报 Connection refused」#92「按代理出口 IP 自动识别时区 + 代理池节点绑定/测活状态改进」 | 代理池强大但复杂；普通用户只想要「一个账号一个代理 + 一键测速看出口 IP」 |
| 额度与重置不清 | #120「Dot 账号解析 Codex 额度条」#92（节点测活） | 额度是核心决策数据；用户希望一眼看到**还剩多少、何时重置、该用哪个号** |
| 群聊/协议稳定性 | #95「Muse 审批活动码误判中断群聊」#135「内置大脑转发附件 HTTP 400」#152「小豆返回 Ineligible user」#45「ChatGPT Dot 群聊找不到输入框」#83「小豆首条消息参数错误」 | 直接逆向原生协议 → 平台一改就坏；纯 OpenAI 兼容 API + 隔离网页更稳 |
| 性能与窗口 | #136「Window 太卡」#111「Win11 安装后无法移动窗口/卡死」#151「子窗口把主窗口盖住，没法用」 | 多 WebView 内存与窗口层级是实际痛点；需要可关闭视图、可休眠（roadmap） |
| 信任与透明 | #123「在一篇文章看见的，这是真的吗？」（对官方遥测/赞助商的疑虑） | 用户对「默认遥测/闭源 Pro」敏感 → **零遥测、开源可审计**是差异化卖点 |
| 国际化 | #44「英文模式下仍有中文 UI 字符串」#16「English UI localization」 | 双语要彻底（我们所有界面文案走 i18n 字典） |
| 平台覆盖诉求 | #19「Feature Request: Support Grok」#24「什么时候支持 Dot 的网页」#57「自定义站点内置 Gemini 预设」#6「把新出的 cue 也加上」 | 预设要覆盖 Muse/Hark/Cue/ChatGPT/Claude/Gemini/DeepSeek/Kimi/Grok/豆包/Perplexity，且「自定义网址」永远可用 |
| 本地 MCP 体验 | #138「MCP 跳过桌面/笔记隐式指令注入、高并发性能优化」#147「Win11 配置了 MCP 但群聊成员无法识别」 | MCP 是真实需求，但需要**清晰文档 + 可复制配置 + 不暴露密钥** |
| 安装门槛 | README：`xattr -rd com.apple.quarantine`、SmartScreen「更多信息→仍要运行」、Win10 精简版需装 WebView2 | 未签名安装包首启弹窗必须写进 README（我们已写） |

### B. 通用多账号工作台（Rambox / Wavebox / Ferdium）的痛点

来源：<https://rambox.app/features/>、<https://spacedeck.app/learn/rambox-alternative-for-mac/>、<https://spacedeck.app/learn/wavebox-browser-review/>、<https://terachat.co/blog/franz-vs-rambox-vs-ferdium/>

- **会话隔离被收费墙挡住**：Rambox 免费版两个同服务实例共享会话（同一收件箱），会话隔离属于 Pro（$7/月）；Wavebox 免费版限 2 组。→ AgentDeck 完全免费开源、每个账号天然隔离。
- **内存占用高**：每个隔离服务一个进程；需要休眠/按需加载（hibernation）。→ v0.1 先做到「关闭视图即释放、可随时销毁」，v0.2 计划休眠策略。
- **找不到账号/切换慢**：几十个会话靠眼睛扫侧栏；用户想要快捷键唤起、编号切换、命令面板。→ v0.2 计划全局快捷键 + 命令面板。
- **通知/应用切换聚合**：macOS 上一个图标、通知混在一起。→ roadmap 讨论托盘/独立通知。

### C. 多模型客户端（Cherry Studio / ChatBox / LibreChat / Open WebUI）的痛点

| 需求 | 证据 | 我们的落地 |
| --- | --- | --- |
| Token / 费用仪表盘、预算告警 | Cherry Studio #16170（daily/weekly/total usage dashboard，本地计算、缺数据要标"不可用"而不是 0）、#14892（跨模型 usage dashboard + 可选排行榜）、#10742（成本追踪/预测/实时告警）、#25063（每会话预估成本 + 本地余额）；ChatBox #859（token 统计页） | v0.1 在每条回答上显示 Tokens（若 API 返回 usage）/耗时/字数；v0.2 做本地用量账本 + 价格表 + 预算提醒（<https://github.com/CherryHQ/cherry-studio/issues/16170> 等） |
| 对比多个模型并合并结论 | Open WebUI Compare + Merge Responses | v0.1 已实现：一键群发并排对比 + 并行讨论主持总结 + 评审流 + 接力，一键复制 Markdown 对比报告 |
| 提示词模板 | LibreChat Presets / Cherry 助手 | v0.1 内置 5 个 + 自定义保存 + 一键套用工作台 |
| 免费额度用起来 | 社区讨论 / OpenRouter `:free`、Gemini 免费层 | v0.1 预设标注免费层（OpenRouter `:free`、Gemini、SiliconFlow、Pollinations 免费生图、Ollama 本地），并注明「具体额度与限制以各平台实时规则为准」 |

### D. 其他多号工具印证的需求

- `weidu12123/agy-route` 的痛点表（<https://github.com/weidu12123/agy-route>）：出口串号/系统代理污染、验证申诉串环境、**额度看不清与切号打断任务**、CLI 多号并发隔离 + MCP。→ 印证「独立出口 + 额度全景 + 耗尽自动接力切号 + 只读护栏」是硬需求。
- `Johnnyzhang1985/taoqi-ai-account-helper`（<https://github.com/Johnnyzhang1985/taoqi-ai-account-helper>）：多账号搞混、误充错号、Cookie 跨子域丢失、缺少用前体检。→ 印证「备注名/分组/标签 + 额度重置时间 + Cookie 校验过滤」的必要性。

---

## 四、AgentDeck v0.1 已落地的增强方案（与代码一一对应）

> 原则：所有声称能力都有真实可运行代码 + 单元测试；不伪造任何未核实的「实时额度」。

| # | 能力 | v0.1 实现位置 | 状态 |
| --- | --- | --- | --- |
| 1 | **多平台网页账号隔离**：11 个预设（Muse、Hark、Cue/Manus、ChatGPT、Claude、Gemini、DeepSeek、Kimi、Grok、豆包、Perplexity）+ 自定义网址 | `src/core/presets.ts`、`src/main/account-views.ts` | ✅ 已实现（Electron `persist:acc_xxx` 分区） |
| 2 | 账号卡片：备注名 / 分组 / 标签 / 独立 HTTP·HTTPS·SOCKS5 代理 / 连通性与出口 IP 测速 / 复制启动信息 | `src/core/proxy.ts`（真实 CONNECT + SOCKS5 握手探针）、`AccountsView.tsx` | ✅ 已实现并单测（含本地代理桩） |
| 3 | Cookie 导入/导出（JSON 数组 / Playwright storageState / Netscape cookies.txt / name=value 头；域名过滤、字段校验、数量/长度上限） | `src/core/cookie.ts` | ✅ 已实现并单测 |
| 4 | **多账号额度融合总览（Quota Fusion Dashboard）**：按平台聚合「合计剩余 / 总容量 / 可用账号 / 低额度 / 已用完 / 最快重置」+ 单号进度条与倒计时 + 一键「设为优先」「智能选号」「切下一个可用号」「标为已用完并切号」 | `src/core/quota.ts`（`evaluateQuota` / `fuseQuotas` / `pickBestAccount`）、`OverviewView.tsx` | ✅ 已实现并单测 |
| 5 | **额度自动切号（网页账号模式）**：3 种策略 `remaining_desc / soonest_reset / round_robin`；跳过已停用、冷却中、额度为 0 的账号；冷却到期自动恢复；`account.markExhausted` 自动切到最佳账号并打开其隔离窗口；工作台顶部显示各平台当前活跃（优先）账号与可用备选数 | `src/core/quota.ts`、`src/core/host.ts`、`OverviewView.tsx`、`StudioView.tsx`（`WebAccountStrip`） | ✅ 已实现并单测 |
| 6 | **额度自动切号（API 模式 Failover）**：429 / 402 / `insufficient_quota` / `quota exceeded` / `rate limit` / 余额不足等触发冷却并切换同组（未设组则同预设类型）备用端点重试；`maxRetries` 上限防死循环；冷却到期自动恢复；界面事件明确提示「已从 A 自动切换至 B（原因：…）」；非限额错误（401/500/网络）不切号 | `src/core/failover.ts`、`src/core/host.ts`、`src/core/llm.ts` | ✅ 已实现并单测（含全耗尽、冷却恢复、策略优先级） |
| 7 | **API 余额半自动查询**：DeepSeek / Kimi / OpenRouter / SiliconFlow（只读官方接口，失败回退提示手动记录） | `src/core/balance.ts` | ✅ 已实现并单测（注入 fetch 模拟） |
| 8 | **统一创作工作台 · 多 AI 群聊**：真实 SSE 流式；一键群发（并发 + 分栏对比 + 耗时/字数/Tokens）；并行讨论（主持模型交叉总结）；评审流（主答→并行评审打分→修订终稿）；A2A 接力（链式上下文）；一键复制/导出 Markdown 对比报告；每条回答可复制、存入笔记 | `src/core/sse.ts`、`src/core/llm.ts`、`src/core/orchestrator.ts`、`StudioView.tsx` | ✅ 已实现并单测 |
| 9 | **统一创作工作台 · 生图工坊**：API 生图通道 —— Pollinations（免费无需 Key，已实测联网可用）、OpenAI Images 兼容 `POST /v1/images/generations`（DALL·E / gpt-image / 兼容网关，`b64_json` 与 `url` 均支持）、Gemini Imagen `:predict` 与 `gemini-*-image :generateContent`；真实调用 → 预览 → 自动保存到本地 `images/` → 任务记录；生图同样享受 429/限额自动切换备用通道；**网页额度模式**：选择已登录账号 → 打开其隔离窗口（直用平台免费/订阅额度）并同步记录任务 | `src/core/image.ts`、`src/core/host.ts`、`ImageStudio.tsx` | ✅ 已实现并单测 + 冒烟 |
| 10 | **免费网页额度 + API 密钥双模**：网页账号走隔离 Session 用平台免费/订阅额度；API 端点在「端点管理」统一配置（预设含免费层标注）；两套额度在同一总览里融合（网页合计 + API 端点/生图通道数） | `OverviewView.tsx`、`EndpointsPanel.tsx` | ✅ 已实现 |
| 11 | **提示词模板库**：内置比价排雷 / 代码评审 / 翻译润色 / 头脑风暴 / 文档总结 + 自定义增删改 + 恢复内置 + 一键套用工作台 | `src/core/templates.ts`、`TemplatesView.tsx` | ✅ 已实现并单测 |
| 12 | **本地 Markdown 笔记**：搜索、自动保存、Markdown 预览、导出单篇 / 全部 `.md`、从回答一键保存 | `NotesView.tsx`、`host.ts` | ✅ 已实现 |
| 13 | **备份与恢复（.agentdeck.json）**：脱敏导出（不含任何 API Key / MCP Token）、含密钥导出、口令加密导出（scrypt N=16384,r=8,p=1 + AES-256-GCM 12 字节 IV + 16 字节 Tag）；导入支持合并（保留本地 API Key）与覆盖；错误口令/篡改/非法文件明确报错 | `src/core/crypto.ts`、`src/core/backup.ts`、`SettingsView.tsx` | ✅ 已实现并单测 |
| 14 | **本地 MCP Server**：可选开关、仅 `127.0.0.1`、随机 48 位 hex Bearer Token、Host/Origin 校验防 DNS 重绑定；工具：`agentdeck_list_accounts`、`agentdeck_quota_fusion`、`agentdeck_list_providers`、`agentdeck_list_notes`、`agentdeck_get_note`、`agentdeck_search_notes`、`agentdeck_run_broadcast`（受控）；绝不含 Cookie / API Key / 代理密码；支持 Token 轮换 | `src/core/mcp.ts`、`SettingsView.tsx` | ✅ 已实现并单测 + E2E 冒烟 |
| 15 | **QuotaAdapter 预留接口**：明确的只读适配器注册表，v0.1 仅 `manual` 支持，其余平台为 `supported:false` 占位（不伪造数据） | `src/core/quota.ts`（`listQuotaAdapters`） | ✅ 已实现（诚实占位） |
| 16 | **开箱即用与体验**：Electron 桌面版（内嵌 `WebContentsView` + 独立窗口 + Cookie 工具）与 **纯 Node「AgentDeck Lite」浏览器模式**（同一套核心与 UI，`npm run start:node`）；暗/亮双主题 + 中英双语；空状态新手引导；`start-windows.bat` / `start-macos-linux.sh` | 整个 `src/`、`scripts/` | ✅ 已实现（UI 冒烟测试通过） |
| 17 | **开源规范与 CI**：Apache-2.0 LICENSE、README、PRIVACY、docs/ARCHITECTURE、docs/RESEARCH、`.github/workflows/build.yml`（test → 三平台打包 → tag 发布 Release + SHA256SUMS.txt）、electron-builder.yml、`.gitignore` | 仓库根目录 | ✅ 已实现并测试 YAML 结构 |

---

## 五、后续可加功能建议（按优先级给出，供挑选）

### v0.2（高价值、中等工作量）

| 建议 | 解决什么痛点 | 实现思路（v0.1 已预留的钩子） |
| --- | --- | --- |
| **全局快捷键唤起 + 命令面板**（`Ctrl/Cmd+K`：搜账号 / 切平台 / 发群发） | 多账号「找不到、切得慢」（Rambox/Wavebox 评测高频抱怨） | Electron `globalShortcut` + 现有 `account.openWeb` / `account.autoSwitch` 动作 |
| **网页账号原生额度探针（QuotaAdapter 实装）** | 手动记额度繁琐（叠号 #120 等） | 实现 `listQuotaAdapters()` 里 `probe-*` 的 `refresh()`；按平台逐个上，失败/未知明确标注，不猜数据 |
| **用量账本 + 费用仪表盘 + 预算告警** | Cherry Studio #16170/#14892/#10742/#25063、ChatBox #859 | 在 `OrchestrationEvent.done` 落库 `usage` 记录（含 usage 才记），加模型单价表与本地估算、每日/每周/累计与按模型拆分、超预算系统通知 |
| **回答对比评分 / 标签 / 收藏** | 用户想挑「哪个模型答得好」（Open WebUI Compare 的延伸） | 每条 `ChatResult` 加点赞/1-5 星/标签，存本地 SQLite/JSON，支持「最佳回答排行榜」 |
| **系统托盘 + 额度到期/重置提醒通知** | 额度重置了忘记用、低额度提醒 | Electron `Tray` + `Notification`，按 `quotaResetAt` 与 `quotaWarnPercent` 触发；可配合 `scheduled-actions` 做静默检查 |
| **会话休眠 / 内存优化** | #136「Window 太卡」、Wavebox/Rambox 内存痛点 | 视图空闲 N 分钟自动 `close()` 或转向内存更小的轻量窗口；设置里可调 |
| **账户登录态体检 + 一键重登修复** | #27/#129/#140（Cookie 失效、误登） | 用隐藏视图访问站点首页检测是否被重定向到登录页，显示「登录有效 / 已失效」，引导 Cookie 导入 |
| **安全存储升级：API Key / MCP Token 迁入系统钥匙串** | 明文 json 安全隐患 | Electron `safeStorage.encryptString` 或 OS keychain；备份时用口令重新加密 |
| **批量导入 / 导出账号（CSV/JSON 模板）** | 多号用户手工建号慢 | 现有 `account.save` + `backup.import` 已可复用 |

### v0.3（更大工程或生态能力）

| 建议 | 说明 |
| --- | --- |
| **代理订阅解析 + 出口 IP 地区/时区自动对齐 + 拥挤度预警** | 借鉴叠号代理池与 agy-route 的拥挤预警：订阅 URL → 节点列表 → 一键测活 → 绑定；「一节点绑 ≥3 个号」高亮提醒 |
| **多参考图生视频 / 无限画布创作台** | 叠号 Pro 的创作台；可接可灵/即梦/Runway 等 OpenAI 兼容或自定义 API，支持参考图 + 分镜（不在闭源范围，纯自研 UI） |
| **端到端加密云同步（自建/WebDAV）** | 多设备同步账号配置与笔记（`.agentdeck.json` 已自带加密格式可作同步单元） |
| **移动端（React Native / Capacitor 或独立应用）** | 复用同一套核心 API 与 MCP；iOS 需自签流程文档 |
| **浏览器侧栏伴侣扩展** | 一键把当前 Chrome 已登录 Cookie（经用户确认）导入对应的 AgentDeck 账号分区 |
| **定时任务 / 自动群发** | 每日定时用指定端点/模板跑群发或讨论，结果存入笔记（可结合 `scheduled-actions` 思路） |
| **附件与多模态输入** | 文本 + 图片（OpenAI vision / Gemini）、PDF/Word 文本抽取后入群聊 |
| **指纹隔离（User-Agent / 时区 / 语言 / 屏幕）** | Electron `webContents.setUserAgent`、`Emulation.setTimezoneOverride`、`setLocale`；注意合规，仅用于合法多账号管理 |
| **插件/脚本市场（本地）** | 允许用户用 JS 写额度探针 / 自定义工具，沙箱执行并默认关闭 |

---

## 六、风险与明确未验证的边界

1. **未在真实 Windows / macOS 上运行安装包**：本次构建在 Linux 沙盒完成，Electron GUI 需要图形/显示环境与系统库，无法在此启动；`electron-builder` 的 NSIS / DMG 产物需由 GitHub Actions 的 `windows-latest` / `macos-latest` 真实产出（工作流与配置已通过 YAML/单测校验）。
2. **Google 等第三方登录的拦截策略随时可变**：我们已采取「顶层 WebContentsView + 去 Electron UA + 同分区弹窗 + Cookie 导入兜底」，但无法在沙盒内验证真实 Google 登录流程。
3. **Pollinations 免费接口**：已在本沙盒实测可返回图片（HTTP 200 image/jpeg），但公共免费服务可能限流或变更；失败时请配置 OpenAI Images / Gemini Imagen 通道。
4. **各平台「免费额度」的具体数值与规则**由平台单方面决定、随时变化；AgentDeck 只在预设中标注「免费层」，不承诺固定额度。
5. **网页账号的额度自动切号**依赖你手动记录/标记「已用完」或点击「切下一个可用号」触发；**v0.2/v0.3 已实装只读 `QuotaAdapter`**：默认手动，支持自定义 HTTP/JSON 只读探针与官方余额复用；Muse / Hark / ChatGPT 等没有经核实的公开只读接口 → 保持 `supported:false`（不抓取私有协议、不伪造数据）。
6. **API 余额查询**支持 DeepSeek / Kimi / OpenRouter / SiliconFlow 的公开接口；若厂商调整接口字段，界面会提示查询失败并回退为手动记录。

---

## 七、v0.2 / v0.3 实现状态（v0.3.0，2026-12-29）

| 路线图条目 | 状态 | 实现位置 / 诚实边界 |
| --- | --- | --- |
| 全局快捷键 + 命令面板（`Ctrl/Cmd+K`） | ✅ 已实现 | `src/core/shortcut.ts`、`src/renderer/lib/command-palette.ts`、`CommandPalette.tsx`、`src/main/main.ts`（`globalShortcut`，默认 `CommandOrControl+Shift+Space`，占用时如实报错）；Electron GUI 未在无显示沙盒中启动，仅类型检查 + 单测 + jsdom 冒烟 |
| 网页账号原生额度探针（QuotaAdapter 实装） | ✅ 已实现（诚实版） | `src/core/quota-probe.ts`：`manual`、自定义 `http-json`（JSON 路径/倍率/单位/自定义头）、`provider-balance`（复用 4 家官方只读余额）；`probe-muse / probe-hark / probe-chatgpt` 等保持 `supported:false`；刷新单号/全部 + 自动刷新间隔 |
| 用量账本 + 费用仪表盘 + 预算告警 | ✅ 已实现 | `src/core/usage.ts`、`UsageView.tsx`、`host.ts`（仅记录 API 返回的真实 usage，缺失标「缺失 usage（不计为 0）」）；本地可编辑价格表（USD/CNY + 汇率）、日/月预算 80%/100% 横幅 + 可选桌面通知；MCP `agentdeck_usage_summary` |
| 回答对比评分 / 标签 / 收藏 | ✅ 已实现 | `host.ts`（`rating.*`）、`StudioView.tsx`（Saved / Leaderboard）、`buildLeaderboard`；Markdown 导出包含评分 |
| 代理订阅解析 + 出口 IP 地区/时区对齐 + 拥挤度预警 | ✅ 已实现 | `src/core/proxy-subscription.ts`（明文/Base64、去重、≥3 账号共用预警、`ipwho.is` 地区/时区）、`AccountsView.tsx`；已在本地 HTTP CONNECT 代理桩上验证 |
| 多参考图生视频 / 无限画布 | ✅ 已实现（通道预设未对真实厂商验证） | `src/core/video.ts`、`VideoCanvasView.tsx`（纯 React/SVG 画布、参考图、连线、同步/异步任务轮询）；未配置 Key/URL 返回 `unconfigured` 且不发请求 |
| 端到端加密云同步（WebDAV） | ✅ 已实现 | `src/core/sync.ts`（Basic/Bearer、ETag/If-Match、冲突中止/合并/覆盖、拒绝明文、自动同步）；本地 WebDAV 桩验证，真实服务未联网验证 |
| 定时任务 / 自动群发 | ✅ 已实现 | `src/core/scheduler.ts`、`SchedulerView.tsx`（每日 HH:MM / 间隔 N 分钟，结果存笔记 + 运行历史）；应用关闭期间不运行 |
| 附件与多模态输入 | ✅ 已实现（文本类） | `src/core/attachments.ts`（图片 `image_url`、`.txt/.md/.json/.csv` 文本；PDF/Word 等二进制明确提示无本地解析器，不假装解析） |
| 指纹隔离（UA / 时区 / 语言 / 屏幕） | ✅ 已实现（仅打开时覆盖） | `src/core/fingerprint.ts`、`src/main/account-views.ts`（User-Agent/语言头 + CDP `Emulation.setTimezoneOverride` / `setDeviceMetricsOverride`）；仅用于合法多账号隔离，未在真实 GUI 验证 |
| 插件 / 脚本（本地沙箱） | ✅ 已实现 | `src/core/plugins.ts`（Node `vm`、静态拒绝清单、超时、只读权限、默认全部禁用）；`vm` 非 OS 级安全边界 |
| 浏览器侧栏伴侣扩展 | ❌ 本次明确不做 | 按要求排除，保留在 Roadmap |
| 移动端 | ❌ 未做 | 保留在 Roadmap |
| 额外增强（用户追加要求） | ✅ 已实现 | 失败项单独重试 / 重试失败项（N）/ 取消旧流 / 草稿自动保存 / 标签栏吸顶 / 一键共识汇总 / 对比表 Markdown 导出；401/403 健康守卫（连续 2 次标记 `auth_error` 并移出自动切换，测试或编辑后恢复）；脱敏诊断包导出 + 正则脱敏守卫单测 |

---

## 八、v0.4 实现状态（v0.4.0，2026-12-30）

| v0.4 目标 | 状态 | 实现位置 / 诚实边界 |
| --- | --- | --- |
| 智能额度池 2.0（Soonest-Reset-First / Session Affinity / 全量故障转移 / 耗尽预测 / Live Routing Map） | ✅ 已实现 | `src/core/router.ts` + 新「智能路由」页；5h/日/周窗口经 `account.setQuotaWindows` 录入，快照经 `quota.snapshot`/额度刷新自动记录；预测基于真实快照，数据不足返回「数据不足，暂不预测」；排行严格正序有单测锁死 |
| 统一本机 OpenAI-compatible 代理网关 | ✅ 已实现 | `src/core/gateway.ts`：`127.0.0.1` + Bearer + Host/Origin 校验 + 流式/非流式 + 切号信息透出；已在本地端到端验证层覆盖（单测 + verify） |
| 双项目打通：本机 lowvram-ai-studio v2.0.0 兜底 | ✅ 已实现（契约对齐，未连真实工作台联调） | `src/core/local-studio-bridge.ts`：health/capabilities/images/videos/jobs；生图/生视频 429/额度耗尽自动 failover；默认关闭、仅回环；**未与真实 lowvram-ai-studio v2.0.0 实例联网联调**（该侧契约以 `lowvram-ai-studio/RESEARCH_V2.md` 为准） |
| 多模型体验（思考深度 / 预设 / TPS+TTFT / 思考折叠区 / 产物预览 / 严格 MIME / 拖拽排序 + 头像） | ✅ 已实现 | `src/core/thinking.ts`、`src/core/artifacts.ts`、`src/core/mime.ts`、`src/core/avatar.ts`、`src/renderer/components/*`；TPS 基于**真实流式计时 + 上游 usage**，无 usage 时标「字符估算」，非流式标「不可用」 |
| 本地知识库 RAG + 滚动摘要 + PII 隐私盾 | ✅ 已实现 | `src/core/knowledge.ts`（BM25 + 中文 bigram，零原生依赖）、`src/core/pii.ts`（流式占位符回填）；隐私盾默认关闭 |
| MCP 2.0（按对话开关 / Side-Thread / 切号透明回传 / 原子写盘 / 非 C 盘迁移 / 单窗口复位） | ✅ 已实现 | `src/core/mcp.ts`、`src/core/fs-atomic.ts`、`src/main/main.ts`；返回体含 selectedAccountId/strategy/failoverOccurred/failoverReason，绝无 Key/Cookie/Token（单测断言） |

**v0.4 未验证边界**：所有真实的厂商思考参数（`reasoning_effort` / `thinking.type` / `enable_thinking` 等）映射基于公开 API 文档编写，**未对 DeepSeek / OpenAI / GLM / Kimi / Qwen 真实端点联调**，首次使用某个端点时建议用单条消息测试；本机网关与桥接仅在本地桩/端到端 Node 模式验证；Electron GUI、真实拖拽排序、Windows `.exe` / macOS `.dmg`（GitHub Actions）仍未在真实环境实测（见上方 v0.3 边界，v0.4 同样适用）。

**v0.3 未验证边界**：Linux 无显示沙盒未能启动 Electron GUI（`globalShortcut`、窗口聚焦、CDP 指纹覆盖仅类型检查/单测/jsdom 冒烟）；Windows `.exe` / macOS `.dmg` 仍由 GitHub Actions 产出；真实第三方视频/额度/WebDAV 服务未逐一联网验证；`vm` 插件沙箱不是 OS 级隔离；`ipwho.is` 为第三方地理查询默认目标（可自定义）。
