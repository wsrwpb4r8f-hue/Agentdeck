# AgentDeck 架构说明（ARCHITECTURE）

## 1. 技术选型对比与结论

| 维度 | Electron 30+（本方案） | Tauri 2 | 单独 Chrome 多开 |
| --- | --- | --- | --- |
| 每账号独立 Cookie / LocalStorage / IndexedDB / 缓存 | ✅ `session.fromPartition('persist:acc_xxx')`，三平台一致 | ⚠️ `profileIdentifier`（2.13+）仅 macOS 14+/Win（WebView2 101+），**Linux/Android 不支持**；`dataDirectory` macOS 不支持 | ✅ 每目录独立，但无统一 UI |
| 每账号独立 HTTP / SOCKS5 代理 | ✅ `session.setProxy` + `webContents.on('login')` 代理认证 | ⚠️ 平台差异大（Linux WebKitGTK 需环境变量/额外库） | 需扩展或命令行 |
| Cookie 导入/导出 API | ✅ `session.cookies.get/set` | ❌ 无统一 API（需原生代码） | 需 DevTools/扩展 |
| 登录弹窗（OAuth） | ✅ `setWindowOpenHandler` 同分区弹出 `BrowserWindow` | ⚠️ 需自行处理 | ✅ |
| 跨平台打包 | ✅ electron-builder：NSIS `.exe` / `.dmg` / `.AppImage`，GH Actions 成熟 | ✅ 但需要 Rust 工具链，移动端另算 | ❌ |
| 生态与资料 | ✅ 大量先例（多账号浏览器等） | 一般 | — |
| 体积 / 内存 | ⚠️ 较大（Electron ~ 100MB+，受限但可接受） | ✅ 小 | — |

**结论**：为满足「下载即用、三平台一致、零串号、每号独立代理、Cookie 可导入导出、GitHub Actions 一次编译通过」的目标，选择 **Electron + React 19 + Vite 7 + TypeScript 5.9**，核心逻辑写成**零 Electron 依赖的纯 TypeScript**（`src/core`），因此：
- 同一套核心既用于 Electron 主进程，也用于纯 Node 的 **AgentDeck Lite** 浏览器模式（`npm run start:node`）；
- 单元测试（Vitest）完全不需要启动 Electron/显示器；
- 渲染进程通过 `contextBridge` 暴露的白名单 API（不开启 `nodeIntegration`，开启 `contextIsolation`）与主进程通信。

## 2. 目录结构

```
agentdeck/
├── src/
│   ├── core/                 # 纯 TS 核心（无 Electron / 无 renderer 依赖）
│   │   ├── types.ts          # 数据模型
│   │   ├── presets.ts        # 11 个网页平台、9 个文本 API 预设（含免费层标注）、4 个生图通道预设
│   │   ├── templates.ts      # 5 个内置提示词模板 + 自定义模板
│   │   ├── store.ts          # JSON 原子写存储（tmp+rename, 0600, 损坏文件备份恢复, schema 兼容）
│   │   ├── crypto.ts         # scrypt + AES-256-GCM；恒定时间比较
│   │   ├── backup.ts         # .agentdeck.json 导出（脱敏/含密钥/加密）与合并/覆盖恢复
│   │   ├── quota.ts          # 额度评估、平台融合、智能选号（3 策略）、QuotaAdapter 注册表
│   │   ├── quota-probe.ts    # v0.2：只读额度探针执行器（manual / 自定义 http-json / 官方余额复用；原生平台保持 unsupported）
│   │   ├── usage.ts          # v0.2：用量账本汇总、本地价格表估算、预算阈值告警、排行榜聚合
│   │   ├── shortcut.ts       # v0.2：全局快捷键校验/格式化、应用内 Ctrl/Cmd+K 判定
│   │   ├── attachments.ts    # v0.3：图片/文本附件校验与 OpenAI 多模态消息构造
│   │   ├── fingerprint.ts    # v0.3：指纹预设、时区/语言/屏幕解析、出口时区对齐
│   │   ├── proxy-subscription.ts # v0.3：代理订阅解析、节点去重、拥挤预警、出口 IP 地区/时区
│   │   ├── video.ts          # v0.3：可插拔视频通道（REST 同步/异步轮询），未配置不发请求
│   │   ├── scheduler.ts      # v0.3：定时任务时间计算与执行（结果存笔记）
│   │   ├── plugins.ts        # v0.3：本地插件 manifest 校验、静态拒绝清单、Node vm 沙箱执行（默认禁用）
│   │   ├── sync.ts           # v0.3：WebDAV 端到端加密同步（ETag/If-Match 冲突检测、合并/覆盖）
│   │   ├── diagnostics.ts    # v0.3：脱敏诊断包（正则守卫）
│   │   ├── failover.ts       # API 自动切号引擎（isQuotaFailure / selectCandidate / runWithAutoSwitch）
│   │   ├── balance.ts        # DeepSeek/Kimi/OpenRouter/SiliconFlow 余额只读查询
│   │   ├── sse.ts            # 增量 SSE 解析器 + OpenAI 流式读取
│   │   ├── llm.ts            # OpenAI 兼容流式调用、模型列表、端点规范化
│   │   ├── orchestrator.ts   # 4 种群聊模式编排（注入 ModelCaller，便于测试）
│   │   ├── image.ts          # Pollinations / OpenAI Images / Gemini Imagen 生图
│   │   ├── cookie.ts         # Cookie 多格式解析、校验、域名过滤、Electron 适配
│   │   ├── proxy.ts          # 代理 URL 解析/脱敏/Electron 配置；纯 Node HTTP CONNECT + SOCKS5 探针
│   │   ├── mcp.ts            # 本地 MCP Server（JSON-RPC over HTTP，127.0.0.1 + Bearer + Host/Origin 校验）
│   │   └── host.ts           # AgentDeckHost：所有 action 的统一分发（IPC 与 HTTP 共用）
│   ├── main/                 # Electron 主进程
│   │   ├── main.ts           # 窗口、IPC、菜单、生命周期
│   │   └── account-views.ts  # 每账号隔离 WebContentsView + 独立窗口 + Cookie/会话操作
│   ├── preload/preload.ts    # contextBridge 白名单 API
│   ├── server/server.ts      # AgentDeck Lite（纯 Node HTTP，服务 dist/renderer + 本机 token API + SSE）
│   └── renderer/             # React UI（v0.3：总览/账号/创作/视频画布/用量/定时任务/模板/笔记/设置 + 命令面板 + i18n）
├── tests/                    # 31 个测试文件 / 235 个用例（Vitest）：核心单测、本地桩（HTTP 代理/SOCKS5/SSE/Mock LLM/WebDAV/生图/视频/额度探针）、MCP、Host 集成、Renderer jsdom 冒烟、Workflow 校验
├── scripts/                  # esbuild 打包、静态 lint、端到端 verify
├── docs/                     # ARCHITECTURE.md / RESEARCH.md
├── build/icon.png            # 应用图标（512×512）
├── electron-builder.yml      # NSIS / DMG / AppImage 打包配置
└── .github/workflows/build.yml
```

## 3. 数据模型与持久化

- 单文件 `agentdeck.json`（schemaVersion 1）保存：`accounts`、`providers`、`imageChannels`、`templates`、`notes`、`imageTasks`、`settings`、`meta`，以及 v0.2/v0.3 新增的 `usageLedger`、`pricing`、`ratings`、`proxyNodes`、`proxySubscriptions`、`videoChannels`、`storyboards`、`schedules`、`scheduleRuns`、`plugins`。
- **原子写**：`writeFile(tmp, 0600)` → `rename`；写前浅拷贝（copy-on-write），mutator 抛错不污染内存态。
- **损坏恢复**：解析失败时保留 `.corrupt-<ts>.json` 并回到默认数据。
- **Cookie 不落此文件**：网页账号的 Cookie/Storage 存在 Electron 分区目录 `userData/Partitions/acc_xxx`；`agentdeck.json` 只有元数据（因此 MCP 即使读取全部账号也拿不到 Cookie）。
- **MCP Token**：存于 `settings.mcpToken`（随机 24 字节 hex），永不进入备份。
- **WebDAV 凭据**：`settings.sync`（地址/账号/密码或 Bearer/加密口令）仅存本机，永不写入备份或远程同步文件；备份永远强制插件 `enabled: false`（恢复后需本地重新开启）。

## 4. 隔离与安全模型

### 4.1 网页账号隔离（Electron）

```
AccountViewManager
 ├─ persist:acc_<id>  ← session.fromPartition()
 │    ├─ cookies / localStorage / IndexedDB / cache / Service Worker 独立
 │    ├─ ses.setProxy(fixed_servers http(s)/socks5://host:port, bypass <local>)
 │    ├─ ses.setUserAgent(去掉 Electron/AgentDeck 标识)
 │    ├─ setPermissionRequestHandler：仅 clipboard-sanitized-write / fullscreen / pointerLock
 │    └─ 代理认证：webContents.on('login') → authInfo.isProxy && host/port 匹配 → 回调账号密码
 ├─ WebContentsView（内嵌主窗口；位置由 renderer 的 getBoundingClientRect 经 setBounds 同步）
 ├─ BrowserWindow（「独立窗口」按钮；同 partition）
 ├─ setWindowOpenHandler：http(s) 弹窗同 partition 打开（OAuth 兼容），非 http(s) 拒绝
 └─ Cookie 导入：parseCookieImport → 过滤 → toElectronCookie → ses.cookies.set
    Cookie 导出：ses.cookies.get → 脱敏字段 JSON
```

- 主窗口：`contextIsolation: true`、`nodeIntegration: false`、preload 仅暴露白名单方法；`setWindowOpenHandler` 将外链交给系统浏览器。
- 切换代理后调用 `ses.closeAllConnections()` 避免旧连接复用；清理会话 `ses.clearStorageData()` + `clearCache()`。
- **Google 登录被拦的兜底**：Cookie 导入（支持 Chrome 扩展 JSON 数组、Playwright storageState、Netscape `cookies.txt`、`name=value` 头）。
- 局限（如实说明）：同一台机器上各账号共用设备指纹（屏幕/字体/时区），分区只隔离站点存储与代理出口，不等同于反关联指纹浏览器。

### 4.2 本地 HTTP API（Node Lite）

- 只监听 `127.0.0.1`，拒绝非回环 `Host` 头（防 DNS 重绑定）；不设 CORS。
- 每次启动生成 32 位 hex 本地 token，注入 `index.html`；`POST /api/action` 需 `X-AgentDeck-Token`，`GET /api/events`（SSE）需 `?token=`；比较用恒定时间函数。

### 4.3 本地 MCP Server

- 仅 `POST /mcp`；`Authorization: Bearer <settings.mcpToken>`；Host 必须为 `127.0.0.1/localhost/[::1]:<port>`，Origin 若非空必须是同端口回环。
- JSON-RPC 2.0：`initialize`（协议 2025-06-18 / 2025-03-26 / 2024-11-05）、`notifications/*`→202、`ping`、`tools/list`、`tools/call`；支持 batch；请求体 ≤ 1MB。
- 工具集：6 个只读（list_accounts / quota_fusion / list_providers / list_notes / get_note / search_notes）+ 1 个受控 `run_broadcast`（最多 8 个端点、prompt ≤ 8000 字）。返回内容经 `sanitizeAccount`：代理密码打码，不含任何 Cookie/API Key。

### 4.4 备份加密

- `scrypt(password, salt16, N=16384, r=8, p=1, keyLen=32)` → `AES-256-GCM`（12 字节 IV，16 字节 auth tag）。
- 密文格式 `agentdeck-encrypted-v1`（含 KDF 参数白名单校验，防参数注入 DoS）。
- 口令错误 / 密文被篡改均得到统一错误「备份口令错误，或文件已被篡改」。

## 5. 额度融合与自动切号

### 5.1 额度状态机（`evaluateQuota`）

```
unknown（无记录）
  ├─ remaining<=0 且 reset 未到 → empty（不可用）
  ├─ reset 已过 且 remaining<=0 或 percent<=阈值 → due（待刷新，可用）
  ├─ percent<=warnPercent → low
  └─ 其他 → ok
usable = !disabled && !cooldownActive && state !== 'empty'
```

- `fuseQuotas` 按平台聚合：`totalRemaining / totalCapacity / percent / usableCount / lowCount / emptyCount / dueCount / nextResetAt`；账号排序：优先 → 状态权重 → 剩余比例。
- 所有数值来自用户手动记录或官方 API；`listQuotaAdapters()` 中仅 `manual` 为 `supported: true`，其余为 v0.2 预留占位，**不编造数据**。

### 5.2 网页账号自动切号（`pickBestAccount` + `host.accountAutoSwitch`）

- 策略：`remaining_desc`（剩余比例最大；并列取更早重置）｜`soonest_reset`（重置时间最早；已过重置视为最先）｜`round_robin`（按账号顺序，从游标 `rrCursorAccounts[platformId]` 之后循环取第一个可用）。
- 跳过：`disabled`、冷却中（`cooldownUntil > now`）、`empty`、`excludeIds`（当前账号）；冷却到期自动恢复（纯函数按 `now` 计算，无定时器）。
- `account.markExhausted`：设 `quotaRemaining=0`，若 `quotaResetAt` 在未来则冷却到重置时间，否则冷却 `cooldownMinutes` 分钟；随后按策略自动切换、把新账号设为平台优先、记录轮询游标，返回 `SwitchResult {from,to,reason,message,eligibleCount}`。
- `account.autoSwitch`：手动「智能选号 / 切下一个可用号」同样走此逻辑（`manual: true` 可绕过「自动切号已关闭」开关）。

### 5.3 API 端点自动切号（`runWithAutoSwitch`）

```
pool = 同 group 端点；若未设 group → 同 presetId 端点（始终包含起始端点）
loop（最多 maxRetries 次切换）:
  尝试当前端点
  成功 → 返回 { result, used, attempts, switches }
  失败:
    非限额错误 → 直接抛出（401/403/500/网络错误不切号）
    限额错误（status 429/402 或 code/message 匹配 insufficient_quota / quota / rate limit / 余额不足…）
      → onCooldown(当前端点, now+cooldownMs)   # 写入 provider.cooldownUntil
      → 从候选中排除当前端点，selectCandidate 按策略选下一个（跳过 disabled / ready=false / 冷却中）
      → onSwitch 事件（UI toast + 卡片 note：「已从 A 自动切换至 B（原因：…）」）
      → 重试；无候选或达到 maxRetries → AllEndpointsExhaustedError（附已尝试列表与最后错误）
```

- 若「起始端点」本身处于冷却/停用状态，会先直接选用可用备用端点（不再白打一次 429）。
- 冷却到期后由 `isCoolingDown(candidate, now)` 自动恢复，无需手动操作（设置里也可「清除冷却」）。
- 生图通道复用同一引擎（`buildImageChannelPool`：同 group 或同 kind 互为备用）。

## 6. 创作工作台

### 6.1 群聊编排（`runOrchestration`）

```
broadcast : targets × 并行，各自 baseMessages(prompt, systemPrompt)
discussion: targets × 并行 → host 收到「问题 + 各模型回答」→ 输出「共识/分歧/遗漏风险/综合建议」
review    : draft → reviewers × 并行（正确性/完整性/可执行性/表达清晰度 1-10 分 + 必改点）→ reviser（终稿 + 采纳说明）
relay     : step0..n 串行，step i 收到「原始任务 + 上一步输出」并要求输出更新后的完整结果
```

- 事件流：`stage → start* → delta* → switch* → done | error → complete`，经 IPC（Electron）或 SSE（Node）推送给渲染进程。
- 单个参与者失败不影响其他参与者（结果中 `error` 字段标记）；`AbortSignal` 取消；`complete.results` 汇总所有 `ChatResult`（耗时/字数/Tokens/是否切换）。
- 渲染进程按参与者聚合卡片，支持复制、存笔记、复制/下载 Markdown 对比报告。

### 6.2 生图

| 通道类型 | 请求 | 响应解析 |
| --- | --- | --- |
| `pollinations` | `GET <base>/prompt/<encoded>?width=&height=&model=&seed=&nologo=true&negative_prompt=` | 二进制 → base64（校验 Content-Type 为 `image/*`） |
| `openai-images` | `POST <base>/images/generations` `{model,prompt,n,size}`（`dall-e*` 附加 `response_format: b64_json`；若 400 提到该字段则自动去重重试） | `data[].b64_json` 或 `data[].url`、`revised_prompt` |
| `gemini-imagen` | `imagen*`：`POST /v1beta/models/<m>:predict` `{instances:[{prompt}], parameters:{sampleCount, aspectRatio}}`；`gemini-*-image`：`POST /models/<m>:generateContent` `{contents, generationConfig:{responseModalities:['TEXT','IMAGE']}}` | `predictions[].bytesBase64Encoded` / `candidates[0].content.parts[].inlineData.data` |

- 成功结果自动写入 `images/img_<id>_N.<ext>` 并记录到 `imageTasks`；失败记录 `status:'error'`。
- 网页额度模式：记录任务（`status:'opened_web'`）并调用 `openWeb(accountId)` 打开该账号隔离窗口；非桌面版则退回系统浏览器并明确提示「无隔离」。

## 7. 构建与发布

- `npm run build`：`tsc --noEmit` → `vite build`（renderer → `dist/renderer`）→ `esbuild`（main/preload → `dist/main/main.cjs`, `dist/preload/preload.cjs`）。
- `npm run build:web` / `node scripts/build-server.mjs`：`dist/server/server.cjs`（Node Lite）。
- `electron-builder.yml`：`files: dist/**/* + package.json`（`npmRebuild: false`，无原生模块）；Windows `nsis`（x64，可选安装目录/桌面快捷方式）；macOS `dmg`（x64 + arm64，`identity: null` 未签名）；Linux `AppImage`（x64）。
- `.github/workflows/build.yml`：
  1. `test`（ubuntu）：`npm ci → lint → test → build → build-server → verify`；
  2. `build`（matrix：windows-latest / macos-latest / ubuntu-latest）：`npm ci → npm run build → npx electron-builder <平台参数> --publish never` → upload-artifact；
  3. `release`（仅 `v*` tag）：下载全部 artifact → 生成并校验 `SHA256SUMS.txt` → `softprops/action-gh-release@v2` 发布。

## 8. 已知边界与后续演进

- 无原生代码逆向（不实现 Muse/Hark/Dot 私有协议），群聊统一走 OpenAI 兼容 API；网页账号间协作通过隔离窗口 + 手动/API 混合完成。
- v0.2 / v0.3 已落地：只读额度探针、用量账本+预算、全局快捷键+命令面板、评分/收藏、代理订阅/拥挤预警/时区对齐、视频分镜画布、WebDAV E2E 同步、定时任务、附件多模态、指纹隔离、本地插件沙箱、脱敏诊断包、401/403 健康守卫；仍未做：浏览器侧栏扩展、移动端、托盘/休眠、钥匙串（见 `docs/RESEARCH.md` 第五章与第七章）。
- 未在本次沙盒实测：Windows NSIS / macOS DMG 产物与真实 GUI 启动（见 README「已知未验证边界」）。
