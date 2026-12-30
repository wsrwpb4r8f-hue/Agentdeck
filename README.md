# AgentDeck

> **本地优先的多 AI 账号隔离工作台 · 多模型并行群聊 · 生图工坊 · 视频分镜画布 · 额度融合看板与自动切号 · 用量账本与预算 · 定时任务 · 加密 WebDAV 同步 · 本地 MCP 工具台**
> **v0.4.0** ｜ 开源免费（Apache-2.0）· 零遥测 · 100% 本地数据 · 中英双语 · 暗/亮双主题

AgentDeck 把 **Muse、Hark、Cue (Manus)、ChatGPT、Claude、Gemini、DeepSeek、Kimi、Grok、豆包、Perplexity** 等网页 AI 账号装进同一个应用：每个账号有**独立持久化 Session 分区**（Cookie / LocalStorage / IndexedDB / 缓存完全隔离，互不串号，升级不丢登录）和**独立 HTTP/SOCKS5 代理**；再把所有账号的**免费/订阅额度融合在一张看板里**，支持**额度用完自动切号**（网页账号 + API 端点双模 Failover）；同时提供**统一创作工作台**（多 AI 群发/讨论/评审/接力 + 生图工坊 + 回答评分收藏/排行榜 + 失败项单独重试 + 附件多模态）、**视频分镜画布**、**用量账本与费用仪表盘**、**定时任务**、**WebDAV 端到端加密同步**、**命令面板与全局快捷键**、**代理订阅/节点拥挤预警/指纹隔离**、**本地插件沙箱** 与 **本地 MCP Server**。

> 这是**完全原创**的干净实现（不包含 `ldjx7/multi-agent-account-manager`「叠号」的任何闭源 Pro 扩展、遥测或代码），仅参考了社区公开的多账号产品理念。参见 [docs/RESEARCH.md](docs/RESEARCH.md)。

---

## 🆕 v0.4 新增（智能额度池 2.0 · 本机网关 · 知识库 RAG · 隐私盾）

| 模块 | 说明 | 位置 |
| --- | --- | --- |
| 🧠 智能额度池 2.0 | **Soonest-Reset-First**（按 5h/日/周窗口优先消耗即将刷新的额度）、**Session Affinity 黏性会话**（同一会话固定路由到同一健康账号保 prompt cache，切号必带原因）、**429 + 502/503/504 全量可重试故障转移**（指数退避，401/403 仍是硬守卫）、**耗尽速率预测**（基于真实快照，数据不足时明确「数据不足，暂不预测」）、**严格正序额度排行**（有专门单测锁死防反排） | `src/core/router.ts`、新「智能路由」页 |
| 🌐 统一本机代理网关 | 把全部 API 端点池化成**一个 OpenAI-compatible 本机端点**（`127.0.0.1` + Bearer Token），外部工具（Cherry Studio / Chatbox / Cline 等）直接接入；流式/非流式都透出切号信息（`X-AgentDeck-*` 响应头与 `agentdeck` 字段） | `src/core/gateway.ts`、设置页 |
| 🖥️ 本机工作台兜底（双项目打通） | 云端生图/生视频遇 429/额度耗尽时**自动 failover 到本机 lowvram-ai-studio v2.0.0**（RTX 8GB 兜底）；契约：`GET /api/v2/bridge/health`、`GET /capabilities`、`POST /images`、`POST /videos`、`GET /jobs/{id}`；默认关闭、仅回环、未配置时给清晰中文提示不崩溃 | `src/core/local-studio-bridge.ts` |
| 🧠 统一思考深度控制 | `off / low / medium / high / auto` 按提供商/模型族自动映射（DeepSeek `thinking.type`、OpenAI `reasoning_effort`、GLM / Kimi / Qwen、OpenRouter、Ollama…）；未知端点用「透传附加参数 JSON」手动指定（防原型污染/保留键） | `src/core/thinking.ts`、创作工作台 |
| 📚 本地知识库 RAG | **纯 TS BM25 + 中文 bigram 倒排**（零原生依赖，Win/Mac/Linux `npm ci` 零编译失败），按集合绑定对话，检索注入并显示 `[1][2]` 引用出处 | `src/core/knowledge.ts`、新「知识库」页 |
| 📜 滚动摘要 | 长对话超阈值时把早期消息压缩成可编辑摘要，保留最近上下文不爆窗 | `src/core/knowledge.ts`（`planRollingSummary`） |
| 🛡️ PII 隐私盾 | 发送云端前自动脱敏手机号 / 邮箱 / 身份证（校验位验证）/ `sk-` 等密钥 / 自定义词，占位符流式回填；默认关闭 | `src/core/pii.ts` |
| 🗺️ 实时路由地图 | 每次调用记录策略 / 目标 / 耗时 / 是否切号 / 原因（绝不含密钥），拓扑视图直观呈现 | 「智能路由」页 |
| 🧩 产物预览 | 代码块 / Mermaid / **HTML（`iframe sandbox=""` 禁脚本防 XSS）** 右侧预览 + 一键下载 | `ArtifactPane.tsx` |
| 🎯 多模型预设 | 保存常用模型组合 / 系统提示词 / 思考深度 / 知识库绑定 / MCP 开关，一键切换 | `ModelPreset` |
| 📎 严格附件 MIME | 扩展名 + **文件魔数**双校验，PDF/MP4/ZIP/EXE 发送前拦截并给中文原因，伪装格式的图片被纠正而不是误发 | `src/core/mime.ts` |
| 🖼️ 成员头像 | 外部 API / 自定义成员可设本地图片（自动转 data URL）或公开 https 链接；拒绝路径穿越 / 内网地址（防 SSRF） | `src/core/avatar.ts` |
| ⚡ 原子写盘 + 数据目录迁移 | 全部核心存储改为 `write tmp → fsync → atomic rename`；启动前检查磁盘剩余空间；支持迁移到非 C 盘（指针文件 + 复制式迁移，保留原件） | `src/core/fs-atomic.ts` |
| 🪟 单窗口复位 | 菜单「视图 → 复位窗口布局 / 关闭浮动子窗」与 `Ctrl/Cmd+Alt+R`，一键找回主窗口 | `src/main/main.ts` |
| 🔌 MCP 2.0 | **按对话单独开关 MCP 工具**；每次 MCP / 网关调用自动创建**独立旁聊会话（Side-Thread）**；新增 `agentdeck_pick_account` / `agentdeck_forecast_quota` / `agentdeck_search_knowledge`；返回体带 `selectedAccountId / strategy / failoverOccurred / failoverReason`，**绝不含 Key/Cookie/Token** | `src/core/mcp.ts` |

> 每项的调研来源 URL 与「未验证」边界见 [docs/V0.4_NOTES.md](docs/V0.4_NOTES.md)。

## ✨ 功能一览（v0.3 全部真实可用）

### 1. 🗂️ 多平台账号隔离工作台
- **11 个内置平台预设 + 自定义 AI 网址**：Muse、Hark、Cue (Manus)、ChatGPT、Claude、Gemini、DeepSeek、Kimi、Grok、豆包、Perplexity。
- 每个账号：备注名、分组、标签、**独立代理**（`http://` / `https://` / `socks5://`，支持账号密码）、**代理连通性测速 + 出口 IP**（真实 HTTP CONNECT / SOCKS5 握手探针）、手动记录额度/重置时间、复制启动信息。
- **内嵌隔离网页窗口**（Electron `WebContentsView` + `persist:acc_xxx` 分区）一键切换，也可开「独立窗口」；内置工具栏（后退/前进/刷新/回首页/系统浏览器）。
- **Cookie 导入/导出**：Chrome 扩展 JSON 数组、Playwright storageState、Netscape `cookies.txt`（含 `#HttpOnly_`）、`name=value` 头；自动过滤无关域名、校验字段与长度。解决 Google 登录被拦（`This browser or app may not be secure`）。

### 2. 📊 多账号额度融合总览（Quota Fusion）
- 首页按平台聚合：**合计剩余 / 总容量 / 百分比、账号数、可用账号数、低额度/已用完/待刷新数量、最快重置时间与倒计时**。
  例如：`Muse · 3 个账号 · 可用 2 · 合计剩余 235 / 300 次 · 最快重置 18:30（1小时20分）`。
- 单号紧凑进度条 + 重置倒计时 + 状态徽标（正常/低额度/已用完/待刷新/冷却中）。
- 一键操作：**设为当前优先**、**智能选号**（按策略自动挑最佳账号并打开）、**切下一个可用号**、**标为已用完并切号**、**更新额度**（弹窗支持 +1h / +5h / +1d / +7d 快捷设置重置时间）。
- **诚实的数据来源（v0.2/v0.3 已实装只读 `QuotaAdapter`）**：
  - 默认「手动记录」；**Muse / Hark / ChatGPT 等没有经核实的公开只读额度接口 → 保持 `supported:false`，绝不抓取私有协议、绝不伪造数值**；
  - 可为任意账号配置 **自定义 HTTP/JSON 只读探针**（GET + JSON 路径提取 remaining/total/reset，支持倍率/单位/自定义头），或复用 **官方余额 API**（DeepSeek / Kimi / OpenRouter / SiliconFlow）；探针失败会保留原值并记录时间戳与错误原因；
  - 首页与账号页均支持「刷新额度（单号 / 全部）」、自动刷新间隔（分钟，0=关闭）；
  - API 端点内置**半自动余额查询**（同上 4 家官方只读接口）。

### 3. 🔁 额度自动切号（双模 Failover）
- **网页账号模式**：标为「已用完」或点「切下一个可用号」时，按策略自动切换同平台下一个有额度的隔离账号并打开窗口；界面提示「已从「A」自动切换至「B」（原因：…）」。
  - 策略：`remaining_desc` 优先剩余最多 ｜ `soonest_reset` 优先最快重置 ｜ `round_robin` 轮询均摊。
  - 自动跳过：已停用、冷却中、额度为 0 的账号；**冷却到期自动恢复可用**。
- **API 端点模式**：调用遇到 `429` / `402` / `insufficient_quota` / `quota exceeded` / `rate limit` / 余额不足 等限额错误时，自动把当前端点标记冷却（默认 10 分钟，可调），并切换到**同组**（未设组则**同预设类型**）下一个可用端点重试；有**最大重试次数上限**防止死循环；界面事件清晰提示「已从账号 A 自动切换至账号 B，原因：…」；非限额错误（401/500/网络）**不会**切号。
- 生图通道同样支持 429/限额自动切换备用通道。
- 自动切号总开关 + 策略/冷却/重试参数可在「额度总览」或「设置」中调整。

### 4. 🧪 统一创作工作台
**多 AI 群聊（真实 SSE 流式，OpenAI 兼容 API）**，4 种协作模式：
| 模式 | 流程 |
| --- | --- |
| 📣 一键群发 Broadcast | 同一提示词并发发给多个模型，分栏实时对比输出、耗时与字数 |
| 🗣️ 并行讨论 Discussion | 各模型独立回答 → 「主持模型」交叉总结（共识 / 分歧 / 遗漏风险 / 综合结论） |
| 🧐 评审流 Review Chain | 主答初稿 → 评审模型并行按维度打分挑刺 → 修订模型输出终稿 |
| 🔗 A2A 接力 Relay | 按顺序把上一步输出作为下一步上下文，链式推进 |

- 每条回答：耗时、字数、Tokens（若 API 返回）、自动切换提示；一键复制、**存入笔记**。
- **一键复制 / 导出 Markdown 对比报告**。
- 工作台顶部固定显示各平台**当前活跃（优先）账号 + 可用备选数**，支持「打开」与「切下一个」。
- **端点管理**：OpenAI / DeepSeek / Claude 兼容网关 / Gemini（OpenAI 兼容）/ Kimi / **OpenRouter（`:free` 免费模型）** / **SiliconFlow** / **Ollama 本地** / 自定义端点；支持「测试 / 获取模型列表 / 查询余额」、备用组、冷却状态与清除冷却。免费层均在界面标注「具体额度与限制以各平台实时规则为准」。

**生图工坊**：
- **API 生图（直连模型）**：
  - `Pollinations · Flux` —— **免费、无需 Key**（已实测可用）；
  - `OpenAI Images API 兼容`：`POST /v1/images/generations`（DALL·E 3 / gpt-image-1 / 任意兼容网关；支持 b64 与 URL 结果）；
  - `Gemini Imagen`：`imagen-*:predict` 与 `gemini-*-image:generateContent`；
  - 支持负向提示词、尺寸、张数、Seed、模型覆盖；结果预览 + **保存到本地 `images/`** + 最近任务记录。
- **网页额度生图（用账号自带免费额度）**：选择平台与已登录账号 → 一键打开其**隔离窗口**直用平台免费/订阅额度，并同步记录任务（非桌面版会明确提示无隔离并改用系统浏览器）。
- 提示：AgentDeck 不代理/不拦截平台页面，是否支持生图与免费额度规则以平台为准。

### 5. 📝 提示词模板 & 📒 本地 Markdown 笔记
- 内置 **比价排雷、代码评审、翻译润色、头脑风暴、文档总结** 5 个模板；支持自定义新增/编辑/删除/恢复内置、一键套用到工作台（`{{input}}` 占位）。
- 本地 Markdown 笔记：搜索、自动保存、预览、导出单篇/全部 `.md`；各 AI 回答一键存入笔记。

### 6. 🔐 脱敏 / 加密备份（`.agentdeck.json`）
- 导出选项：① 脱敏（自动移除全部 API Key 与 MCP Token）；② 含 API Key 明文；③ **口令加密**（`scrypt N=16384,r=8,p=1` + `AES-256-GCM`）。
- 恢复：支持**合并**（按 id 更新/新增；不会用脱敏备份清空本地 API Key；保持每平台仅一个优先账号）与**覆盖**；错误口令/篡改/非法文件均给出明确报错。

### 7. 🔌 本地 MCP Server（可选开关）
- 仅监听 `127.0.0.1`，随机 **Bearer Token**（可显示/复制/轮换），校验 `Host`/`Origin` 防 DNS 重绑定；不设 CORS。
- 暴露 **8 个工具**：
  - 只读：`agentdeck_list_accounts`、`agentdeck_quota_fusion`、`agentdeck_list_providers`、`agentdeck_list_notes`、`agentdeck_get_note`、`agentdeck_search_notes`、`agentdeck_usage_summary`（用量账本聚合，零密钥）
  - 受控：`agentdeck_run_broadcast`（把提示词并发发给指定端点，最多 8 个）
- **绝不暴露 Cookie、API Key 或代理密码明文**（代理地址自动打码）。
- 客户端配置示例（设置页可一键复制）：
```json
{
  "mcpServers": {
    "agentdeck": {
      "type": "http",
      "url": "http://127.0.0.1:17861/mcp",
      "headers": { "Authorization": "Bearer <你的 MCP Token>" }
    }
  }
}
```

### 8. 🆕 v0.2 / v0.3 新增能力

- **⚡ 命令面板（`Ctrl/Cmd+K`）**：应用内随时唤起，模糊/子串搜索并快速跳转页面、打开/更新网页账号、按平台智能选号、启动群发/讨论/评审/接力/生图、打开评分排行榜、打开笔记/套用模板、刷新全部额度。**全局快捷键**（Electron `globalShortcut`，默认 `CommandOrControl+Shift+Space`，可在「设置 → 全局快捷键」开关与自定义 Accelerator；被系统占用时如实显示注册失败原因，不影响应用内 `Ctrl/Cmd+K`）。
- **📈 用量账本 + 费用仪表盘 + 预算告警**：每次 LLM 调用只要 API 返回 `usage` 就记录（`prompt/completion/total tokens`、端点、模型、模式、时间）；**缺失 usage 明确标记「缺失 usage（不计为 0）」**，失败调用单独统计；本地可编辑价格表（每 100 万 tokens，USD/CNY 显示与可编辑汇率，`*` 通配兜底，标注为用户估算）；今日 / 近 7 天 / 本月 / 累计 + 最近 14 天柱状图 + 按模型/端点/模式拆分；日/月预算阈值（预警 80% / 超支 100%）→ 应用内横幅 + 可选桌面通知。MCP 新增只读工具 `agentdeck_usage_summary`（零密钥）。备份/恢复包含账本与价格表。
- **⭐ 回答对比评分 / 标签 / 收藏**：创作工作台每条回答可 1–5 星、收藏、快捷/自定义标签（如「准确」「简洁」「有幻觉」），本地持久化；「收藏 / 排行榜」页签支持按标签/模型/文本搜索、只看收藏、每模型平均星级/评分数/收藏数/高频标签；Markdown 对比报告包含评分。
- **🛠️ 创作工作台增强**：每个失败回答可**单独重试该模型**（保留原端点 + 原模型，不影响其他回答）；「重试失败项（N）」并发重试所有失败项；停止 / 立即重试会先 `chat.abort` 取消旧的流式请求，回答不会串流；标签栏吸顶 + 一键「汇总共识与分歧」；输入草稿自动保存并在下次恢复；导出/复制成功有轻提示；对比报告顶部带 **Markdown 汇总表**（`# | Model | 耗时 | Tokens | 评分 | 状态`）；**附件/多模态**：图片（≤4 张、单张 ≤4 MB，以 OpenAI 兼容 `image_url` 发送，需所选端点支持视觉模型）+ 文本文件（`.txt/.md/.json/.csv` 等；PDF/Word 等二进制没有本地解析器，会明确提示而不是假装解析）。
- **🛡️ API Key 401/403 健康守卫**：同一端点连续 2 次返回 401/403 → 标记 `auth_error · 需检查 Key`，并**暂时移出自动切换重试池**（此时若有备用端点会直接切换；无备用则明确报错「认证失败，请重新测试或编辑」）；点「测试」成功、编辑保存或手动「清除认证错误标记」后恢复。
- **🎬 视频分镜画布（多参考图）**：纯 React/SVG 无限画布（滚轮缩放、拖拽平移、场景卡片拖拽、连线分镜、每分镜最多 4 张参考图）；可插拔的视频通道（自定义 REST / OpenAI 兼容 / 可灵 / 即梦 / Runway 预设，路径/模型/JSON 路径均可编辑）。**未配置 Key/URL 时不会发请求、不会伪造视频**，明确返回「未配置」；可灵/即梦/Runway 预设未在真实厂商接口上验证。
- **⏰ 定时任务 / 自动群发**：按「每日 HH:MM」或「每隔 N 分钟」运行提示词模板（`{{input}}`），可选端点或备用组、群发/讨论模式与主持模型；结果自动存入本地笔记（来源「定时任务」），保留运行历史与错误日志；应用关闭期间不运行，重开后会补跑到期任务。
- **☁️ 端到端加密云同步（WebDAV）**：PUT / GET / HEAD（Basic 或 Bearer 鉴权），远程文件使用与加密备份相同的 `scrypt + AES-256-GCM`；ETag / Last-Modified 冲突检测，支持「加密推送 / 拉取并合并 / 拉取并覆盖 / 冲突时强制覆盖」；自动同步间隔；WebDAV 密码与加密口令只保存在本机，绝不写入备份或远程文件；拒绝非加密的远程文件。
- **🧩 本地插件沙箱**：本地 JS 插件（manifest：id / name / version / description / permissions / entry），**默认全部禁用**，逐项开启；只读权限（`quota:read / usage:read / notes:read / text:transform`），Node `vm` 沙箱 + 静态拒绝清单（require / import / process / child_process / 网络 / eval）+ 严格超时（默认 500ms，上限 2s）。内置 `quota-formatter`、`word-counter` 两个示例。**vm 不是操作系统级安全边界，只应运行你信任的插件**。
- **🩺 脱敏诊断包导出**：仅含版本、系统、功能开关、数量统计、最近失败元数据（错误码/耗时）与端点健康状态；不含提示词、回答、笔记、API Key、Token、Cookie、密码，并再经正则脱敏守卫（`sk-…`、Bearer、Cookie/Authorization 头、apiKey/token/password 字段、长十六进制 Token）。

### 9. 🌗 体验
- 暗色 / 亮色 / 跟随系统主题；简体中文 / English 全量切换（zh/en 零缺失键校验）；友好空状态与新手引导。
- **两种运行形态**：
  - **桌面版（Electron）**：全部功能（隔离网页窗口、Cookie、代理隔离、独立窗口）；
  - **AgentDeck Lite（纯 Node 浏览器模式）**：无需 Electron，`npm run start:node` 后用浏览器打开即可使用额度看板、群聊、生图、用量账本、视频画布（通道配置）、定时任务、笔记、备份、MCP、插件（隔离网页窗口、Cookie 导入、代理隔离、全局快捷键与 CDP 指纹覆盖仅桌面版提供，界面会明确提示）。

---

## 🆚 与「叠号」的差异（一句话）

| | 叠号（ldjx7/multi-agent-account-manager） | AgentDeck |
| --- | --- | --- |
| 隔离底座 | Tauri 2（Rust） | Electron 分区 Session（三平台一致） |
| 开源/许可 | Apache-2.0；官方版含闭源 Pro + 默认开启遥测 | **纯 Apache-2.0，无闭源扩展，零遥测** |
| 网页群聊 | 原生协议逆向（Muse/Hark/Dot/小豆）+ 内置大脑（平台一改易坏） | **OpenAI 兼容 API**（官方/免费层/本地 Ollama/网关）稳定可靠 |
| 额度自动切号 | 额度展示 + 群聊自动切号（Pro/协议） | **网页账号 3 策略切号 + API 端点 429 Failover**（带冷却与重试上限） |
| 生图 | Pro 创作台/无限画布 | **免费 Pollinations / OpenAI Images / Gemini Imagen + 网页额度模式** |
| 其他 | 代理池 sing-box、移动端、云同步、消息通道、浏览器侧栏扩展 | 独立代理 + 订阅/测速/拥挤预警/地区时区对齐、WebDAV E2E 加密同步、定时任务、视频画布、本地插件沙箱、指纹隔离、MCP、加密备份（浏览器侧栏扩展与移动端仍在 Roadmap） |

---

## 🚀 快速上手

### 方式一：安装 GitHub Actions 自动编译的安装包（推荐给普通用户）

推送 `v*` 标签后，Actions 会生成并在 Releases 发布：
- Windows：`AgentDeck-0.3.0-win-x64-setup.exe`（NSIS，x64）
- macOS：`AgentDeck-0.3.0-mac-x64.dmg` / `AgentDeck-0.3.0-mac-arm64.dmg`
- Linux：`AgentDeck-0.3.0-linux-x86_64.AppImage`
- `SHA256SUMS.txt`（校验和）

**未签名安装包的首次启动（必读）**：
- **Windows SmartScreen**：点「更多信息」→「仍要运行」。
- **macOS**：把 App 拖进「应用程序」后执行：
  ```bash
  xattr -rd com.apple.quarantine /Applications/AgentDeck.app
  ```
  若提示「已损坏」同理。
- **Linux AppImage**：
  ```bash
  chmod +x AgentDeck-0.3.0-linux-x86_64.AppImage && ./AgentDeck-0.3.0-linux-x86_64.AppImage
  ```

### 方式二：源码运行（需要 Node.js 20+，推荐 22）

```bash
git clone <你的仓库地址> agentdeck && cd agentdeck
npm ci                 # 若失败可试 npm install --legacy-peer-deps
npm run dev            # 构建并启动 Electron 桌面版
```

**纯 Node 浏览器模式（无需 Electron 图形环境）**：
```bash
npm run build:web      # 或 npm run build && node scripts/build-server.mjs
npm run start:node     # 打开 http://127.0.0.1:17860
```
Windows 可直接双击 `start-windows.bat`，macOS/Linux 运行 `bash start-macos-linux.sh`（自动安装依赖、构建并打开浏览器）。

### 方式三：自己构建安装包
```bash
npm run dist:win       # Windows NSIS .exe（需在 Windows 上）
npm run dist:mac       # macOS .dmg（x64 + arm64，需在 macOS 上）
npm run dist:linux     # Linux .AppImage
```

---

## 🧭 使用指南

### 添加账号 & 登录
1. 「额度总览」或「账号工作台」→ **新增账号** → 选平台预设（或自定义网址）→ 填备注名、分组/标签、代理（可选）、额度与重置时间。
2. 点「打开网页」→ 内嵌隔离窗口加载该平台；登录态保存在 `persist:acc_xxx` 分区，**升级与重启不丢**。
3. **Google 登录被拦？** 在 Chrome 里登录好 → 用扩展导出 Cookie（JSON 数组 / `cookies.txt`）→ 在账号「编辑」里粘贴 → **导入 Cookie**（自动过滤无关域名并校验）。也支持在独立窗口里完成 OAuth 弹窗登录。

### 代理配置
- 账号编辑 → 代理地址：`http://user:pass@host:port`、`https://…`、`socks5://user:pass@host:port`（无密码可省略 user:pass；支持 `socks5h`/`socks` 与 IPv6）。留空 = 直连。
- 点「测试」会**真实经过该代理**请求 `https://api.ipify.org/?format=json`，显示延迟与出口 IP（直连时也会显示本机出口 IP）。
- **代理订阅与节点（v0.3）**：「账号工作台 → 代理订阅与节点」拉取订阅地址或粘贴明文 / Base64 的 `http/https/socks5` 节点列表 → 解析去重 → 一键测速并读取出口地区 / 时区（默认 `https://ipwho.is/`，经节点查询）→ 在账号编辑里绑定节点。同一节点被 ≥3 个账号共用会显示「拥挤预警」；删除节点会自动解除绑定。
- **时区对齐 / 指纹隔离（v0.3）**：账号编辑 → 指纹隔离（开关、预设 `chrome-win / chrome-mac / safari-mac / chrome-linux`、User-Agent、时区、语言、屏幕宽高）；打开网页时通过 Electron User-Agent 覆盖 + CDP `Emulation.setTimezoneOverride` / `setDeviceMetricsOverride` 生效。启用「时区自动对齐代理出口地区」后，浏览器时区跟随该节点出口时区。**仅用于合法的多账号隔离管理**。

### 额度与自动切号
- 在「额度总览」给每个账号记录剩余/总额/单位/重置时间（或点「更新额度」）。
- 「额度总览」顶部可开关自动切号并选择策略；每个平台卡片有「⚡ 智能选号」与「⏭ 下一个」。
- 账号用完时点「🚫 已用完并切号」：自动冷却该账号（到重置时间；无重置时间则冷却 `cooldownMinutes` 分钟）→ 按策略切到下一个可用账号并打开其隔离窗口。
- API 端点触发限额时：自动冷却并在同组/同类型端点间切换重试，Toast 与卡片会提示「已从 A 自动切换至 B（原因：…）」。

### 备份与恢复
「设置 → 备份与恢复」：勾选是否包含 API Key、可选填加密口令（≥4 位）→ 导出 `.agentdeck.json`。恢复时选择文件/粘贴内容、输入口令（若加密）、选择合并或覆盖。**MCP Token 永远不导出**；脱敏备份不会清空本地已保存的 API Key。

### 生图
「创作工作台 → 生图工坊」：
- API 模式：选通道（默认 Pollinations 免费 Flux 立即可用）→ 填提示词 → 开始生图 → 结果自动保存到本地 `images/`。
- 网页模式：选平台与账号 → 填提示词 → 「打开隔离窗口生图」→ 在该平台中生成（使用其免费/订阅额度），任务自动记录。

---

## 🛠️ 开发、测试与验证

```bash
npm run typecheck     # tsc --noEmit
npm run lint          # typecheck + 静态安全守卫（遥测/ eval / nodeIntegration / core 引入 electron 等）
npm test              # Vitest：31 个测试文件，235 个用例（含本地 HTTP 代理/WebDAV/生图/视频/额度探针桩）
npm run build         # renderer + main + preload
npm run build:web     # renderer + Node 服务端
npm run verify        # lint + test + build + 端到端 Node 模式冒烟（含 MCP/备份/自动切号）
```

测试覆盖（`tests/`）：
- `crypto.test.ts` AES-256-GCM 加解密、错误口令、篡改检测、KDF 参数上限
- `backup.test.ts` 脱敏/含密钥/加密导出、合并/覆盖、保留本地 Key、优先账号归一
- `store.test.ts` 原子写、损坏文件恢复、schema 兼容、copy-on-write
- `quota.test.ts` 状态机、平台融合、3 种选号策略、冷却恢复、适配器诚实注册表
- `quota-probe.test.ts` JSON 路径提取、自定义 HTTP/JSON 只读探针（成功/HTTP 错误/坏 JSON/超时/缺路径）、官方余额复用、原生探针 `unsupported`、`quota.refresh` / `refreshAll` 时间戳与错误记录、自动刷新设置校验
- `usage.test.ts` usage 归一化与缺失 usage 诚实处理、价格匹配/换算/估算、日/周/月/累计与多维拆分、预算 80%/100% 告警、host 真实 usage 落账与价格表增删改
- `ratings.test.ts` 评分/收藏/标签持久化与更新、排行榜聚合、v0.2/v0.3 备份/恢复往返（同步密钥与插件默认禁用）
- `command-palette.test.ts` 命令项构建、子串/子序列模糊搜索与排序、动作分发、快捷键 Accelerator 校验与显示
- `studio-state.test.ts` 草稿自动保存/恢复/容错、失败项收集、单模型重试请求保留端点+模型、共识提示词、Markdown 汇总表报告
- `auth-guard.test.ts` 连续 2 次 401/403 → `auth_error` 并移出自动切换、测试成功/编辑保存/清除标记后恢复、无备用端点明确报错
- `attachments.test.ts` 图片 data URL 大小校验、文本文件与二进制拒绝提示、OpenAI 多模态 parts、host 附件校验与请求体
- `fingerprint.test.ts` 指纹预设、时区/语言/UA 校验、出口时区对齐、屏幕参数
- `proxy-subscription.test.ts` 明文/Base64 订阅解析、去重、节点拥挤预警（≥3）、出口 IP 地区/时区（本地目标）、真实本地 HTTP CONNECT 代理桩测节点
- `video.test.ts` 视频通道预设、未配置不发请求、同步/异步轮询生成、失败/空响应/HTTP 错误、分镜校验与场景状态回写
- `sync.test.ts` WebDAV 头/URL 辅助、本地 WebDAV 桩（ETag/If-Match/412/401）、E2E 加密、推送/拉取/合并/覆盖/冲突/错误口令/拒绝明文、`sync.test/push/pull/auto` 集成
- `scheduler.test.ts` 时间/规则校验与下次运行时间、任务执行（存笔记/失败不存）、host `schedule.save/runNow/toggle/runDueSchedules/group/discussion/delete/clearHistory`
- `plugins.test.ts` manifest/权限校验、默认禁用、内置示例、超时、静态拒绝清单与 vm 缺失全局、host 插件动作
- `diagnostics.test.ts` 正则脱敏守卫（sk-/Bearer/Cookie/apiKey/password/长 hex）、诊断报告不含提示词/回答/笔记/密钥
- `i18n.test.ts` zh/en 键完全对齐、无空翻译、变量插值
- `failover.test.ts` 429/限额触发切号、maxRetries 防死循环、全耗尽、冷却恢复、策略优先级、非限额不切
- `cookie.test.ts` 多格式解析、域名过滤、校验、去重、Electron 适配
- `proxy.test.ts` URL 解析/脱敏；本地 HTTP 代理桩与 SOCKS5 桩做真实连接测速（含 407/认证失败）
- `sse.test.ts` / `llm.test.ts` 分块 SSE、多行 data、usage、stream_options 重试、429 错误、Abort、listModels
- `orchestrator.test.ts` 4 模式并行/顺序、主持总结与评审上下文、失败隔离、取消
- `image.test.ts` Pollinations / OpenAI Images / Gemini Imagen 请求与响应、重试、错误
- `mcp.test.ts` 401/403（Host/Origin）/404/405、JSON-RPC、8 工具、脱敏、未知方法
- `host.test.ts` 动作分发集成：账号/额度融合/网页切号/端点测试与余额/聊天 Failover/取消/生图与保存/备份/笔记/模板/MCP 生命周期
- `renderer-smoke.test.tsx`（jsdom）各视图挂载（含用量、视频画布、定时任务、设置新卡片）、命令面板 `Ctrl/Cmd+K` 搜索与关闭、无崩溃
- `workflow.test.ts` `.github/workflows/build.yml` / `electron-builder.yml` / 开源文件完整性校验

---

## 📦 发布到你自己的 GitHub 并自动编译安装包

1. 修改 `package.json` 的 `homepage`（可选）、`electron-builder.yml` 的 `appId`/`productName`。
2. 创建空仓库并推送：
   ```bash
   git init && git add . && git commit -m "feat: AgentDeck v0.3.0"
   git branch -M main
   git remote add origin https://github.com/<你的用户名>/agentdeck.git
   git push -u origin main
   ```
3. 推 `main` 后 Actions 会运行 `test` + 三平台 `build`（产物在本次运行的 Artifacts 中）。
4. 打标签发版：
   ```bash
   git tag v0.3.0 && git push origin v0.3.0
   ```
   `release` job 会汇总 `.exe` / `.dmg` / `.AppImage`，生成并校验 `SHA256SUMS.txt`，发布到 GitHub Release。
5. 无需任何付费签名证书；若将来要签名，在仓库 Secrets 配置 `CSC_LINK` 等并在工作流中引用即可。

---

## 🔒 数据与隐私

- 所有数据仅保存在本机（桌面版 `app.getPath('userData')`；Lite 模式 `~/.agentdeck`）。
- 无遥测、无统计、无账号体系；**云同步完全可选且由你自己配置 WebDAV**，上传内容始终为端到端加密信封；完整出站请求清单见 [PRIVACY.md](PRIVACY.md)。
- 网页 Cookie 只存在 Electron 账号分区中；MCP 与备份均不会导出 Cookie / MCP Token；脱敏诊断包不含提示词/回答/笔记/任何密钥。

## ⚠️ 已知未验证边界（如实说明）

- 本次在 **Linux 无图形沙盒**中构建与验证：单元测试、Node Lite 端到端 `scripts/verify.mjs`、jsdom 渲染冒烟、构建产物均通过；**Electron 桌面 GUI 未能实际启动**（无显示环境），因此 `globalShortcut` 注册 / 窗口显示聚焦、CDP 指纹覆盖（`setTimezoneOverride` / `setDeviceMetricsOverride`）、内嵌网页窗口等 Electron 运行时行为只做了类型检查/单元测试，未在真实桌面上验证；**NSIS `.exe` 与 `.dmg` 需由 GitHub Actions 的 Windows/macOS runner 实际产出**。
- **网页平台原生额度探针**：Muse / Hark / ChatGPT 等没有经核实的公开只读额度 API，它们的 `probe-*` 适配器保持 `supported:false`，不会抓取私有协议；自定义 HTTP/JSON 探针与官方余额复用已在本地 HTTP 桩上验证，但**真实第三方接口的字段/鉴权未逐一在沙盒中实测**。
- **视频生成通道**：只在本地 HTTP 桩上验证了同步/异步轮询与错误处理；可灵 / 即梦 / Runway 等使用各家签名协议，上述预设仅提供可编辑的 REST 默认值，**未对真实厂商 API 验证**；未配置 Key/URL 时明确返回 `unconfigured`，绝不伪造视频。
- **WebDAV 云同步**：使用本地 WebDAV 桩验证了 Basic/Bearer、ETag/If-Match、412/401、合并/覆盖/冲突/明文拒绝；**未对真实第三方 WebDAV 服务（坚果云/Nextcloud 等）做联网验证**。
- **代理出口地区/时区查询**默认请求 `https://ipwho.is/`（经所选节点）——这是与 AI 无关的第三方地理查询，可在设置/调用中自定义目标；已在本地目标桩上验证解析，未保证第三方服务长期可用。
- **本地插件沙箱**基于 Node `vm` + 静态拒绝清单 + 超时，不是操作系统级隔离；**只应运行你信任的插件**。
- **指纹隔离**在打开网页时通过 User-Agent 与 CDP Emulation 覆盖时区/屏幕参数（不注入页面脚本、不修改 Canvas/WebGL 指纹）；仅在合法多账号隔离场景使用。
- 第三方登录（Google 等）的反内嵌策略随时可能变化；AgentDeck 采用顶层 WebContentsView + 去除 Electron UA + 同分区弹窗 + Cookie 导入兜底。
- Pollinations 免费接口在早前版本实测可用，但公共免费服务可能限流/变更。
- 网页平台的「免费额度」具体数值与规则由平台决定并可能变化；AgentDeck 不伪造实时额度。

## 🗺️ Roadmap

- **v0.2 ✅ 已发布**：全局快捷键 + 命令面板、QuotaAdapter 只读探针（手动/自定义 HTTP-JSON/官方余额复用）、用量账本 + 费用仪表盘 + 预算提醒、回答评分/标签/收藏与排行榜。
- **v0.3 ✅ 已发布**：代理订阅解析 + 出口 IP 地区/时区对齐 + 节点拥挤预警、多参考图视频分镜画布、端到端加密 WebDAV 同步、定时任务、多模态/文本附件、指纹隔离、本地插件沙箱、请求失败项单独重试/停止/草稿/共识汇总/对比表导出、401/403 健康守卫、脱敏诊断包。
- **v0.4 ✅ 已发布**：智能额度池 2.0（临近刷新优先 / 黏性会话 / 429+5xx 全量故障转移 / 耗尽预测 / 实时路由地图）、统一本机 OpenAI-compatible 代理网关、本机 lowvram-ai-studio 兜底桥接、统一思考深度控制、本地知识库 RAG + 滚动摘要、PII 隐私盾、产物预览（沙盒 iframe）、多模型预设、严格附件 MIME、成员头像、原子写盘 + 非 C 盘数据目录迁移、单窗口复位、MCP 2.0（按对话开关 + Side-Thread + 3 个新工具）。
- **后续计划**：浏览器侧栏伴侣扩展（Chrome）、移动端、系统托盘与额度重置通知、视图休眠/内存优化、登录态体检、API Key 迁入系统钥匙串、批量导入。
- 详细依据与优先级见 [docs/RESEARCH.md](docs/RESEARCH.md) 第五章。

## 📄 许可证

[Apache-2.0](LICENSE) © 2026 AgentDeck Contributors
