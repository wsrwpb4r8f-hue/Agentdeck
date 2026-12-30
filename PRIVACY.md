# AgentDeck 隐私说明（PRIVACY）

**一句话：AgentDeck 是 100% 本地运行的开源软件 —— 零遥测、零统计、零账号体系，没有官方云端后端；云同步仅在你自己配置 WebDAV 并主动点击/开启自动同步时工作，且上传内容始终为端到端加密信封。**

- 没有注册/登录，没有云端后端，没有崩溃上报（无 Sentry / GA / PostHog / Segment 等）。
- 源码中任何对外请求都不携带你的 Cookie、账号备注或笔记内容；API Key 只会发送给**你自己配置的端点/服务**（你可以用 `src/core/mcp.ts`、`src/core/llm.ts`、`src/core/image.ts`、`src/core/video.ts`、`src/core/quota-probe.ts`、`src/core/sync.ts`、`src/core/proxy.ts` 核对）。
- 仓库包含静态检查脚本 `npm run lint`：若 `src/` 中出现遥测域名、`eval`、`nodeIntegration: true`、远程脚本等模式，构建会直接失败。

## 数据存在哪里

| 数据 | 位置（桌面版） | 位置（Node 浏览器模式 / AgentDeck Lite） |
| --- | --- | --- |
| 账号、端点、模板、笔记、设置、用量账本、价格表、回答评分、代理节点/订阅、视频通道、分镜画布、定时任务与运行历史、本地插件（`agentdeck.json`，权限 0600） | `app.getPath('userData')/agentdeck.json`（macOS：`~/Library/Application Support/AgentDeck/`；Windows：`%APPDATA%/AgentDeck/`；Linux：`~/.config/AgentDeck/`） | `~/.agentdeck/agentdeck.json`（可用 `AGENTDECK_DATA_DIR` 覆盖） |
| 生成的图片 | `userData/images/` | `~/.agentdeck/images/` |
| 每个网页账号的 Cookie / LocalStorage / IndexedDB / 缓存 | Electron 分区 `persist:acc_xxx`（`userData/Partitions/acc_xxx`） | 仅桌面版提供隔离网页窗口 |
| API Key | 仅保存在 `agentdeck.json` 中，界面上默认遮罩显示；导出备份时不勾选「包含 API Key」会自动脱敏，勾选口令则整份备份使用 scrypt + AES-256-GCM 加密 | 同左 |

> MCP Token 永不写入备份文件；导出时也会被排除。WebDAV 密码 / Bearer Token / 加密口令只保存在本机 `agentdeck.json`，**绝不写入备份文件或远程同步文件**。脱敏诊断包不含提示词、回答、笔记、API Key、Token、Cookie 或密码（并再经正则脱敏守卫）。

## 出站请求完整清单

AgentDeck 只会在以下情况发起网络请求，全部由你主动触发、由你开启的定时/自动功能触发，或由你打开的平台页面产生：

1. **AI 文本 API（OpenAI 兼容）** —— 当你点击「开始协作」、定时任务到点、或本地 MCP 客户端调用 `agentdeck_run_broadcast` 时，向你在「端点管理」中配置的 Base URL 发送 `POST …/chat/completions`（以及点击「测试 / 获取模型列表」时的 `GET …/models`）。附件中的图片会以 `image_url` 多模态内容发送给所选端点。
2. **API 余额查询（半自动）** —— 当你点击「查询余额」或在账号探针中选择「复用官方余额接口」时，向以下官方接口发起只读 GET：DeepSeek `api.deepseek.com/user/balance`、Kimi（Moonshot）`api.moonshot.cn/v1/users/me/balance`、OpenRouter `/api/v1/credits`、SiliconFlow `/v1/user/info`。
3. **自定义额度探针（只读）** —— 仅当你为某个账号配置了「自定义 HTTP/JSON 只读探针」并点击「刷新额度」或开启自动刷新间隔时，向**你填写的探针 URL** 发起 GET；探针请求头只保存在本机。未配置的账号（包括 Muse / Hark / ChatGPT 等）**不会**被后台访问。
4. **生图 API** —— 当你点击「开始生图」时，向所选生图通道的地址发起请求：
   - Pollinations（免费）：`GET https://image.pollinations.ai/prompt/...`（不带 Key，Prompt 会出现在 URL 中）；
   - OpenAI Images 兼容：`POST <baseUrl>/images/generations`；
   - Gemini Imagen / Gemini 图像模型：`POST https://generativelanguage.googleapis.com/v1beta/models/...`。
5. **视频生成 API** —— 当你点击「生成视频」时，向所选视频通道的 Base URL 发起请求（按通道配置的提交路径 / 任务查询路径；未配置 Key/URL 时不发请求）。参考图会作为请求内容发送给该视频服务。
6. **代理连通性测速与出口地区查询** —— 当你点击「测试代理」时，通过该代理（或直连）请求 `https://api.ipify.org/?format=json` 以测量延迟并读取出口 IP（可在调用参数中自定义目标地址）；点击节点「测速/地区」时会经该节点请求 `https://ipwho.is/` 获取出口地区与时区（可在调用参数中自定义 `geoTarget`）。这是与 AI 无关的外部请求。
7. **代理订阅拉取** —— 仅当你点击「拉取订阅」时，向你填写的**订阅地址**发起 GET（或直接解析你粘贴的文本，不联网）。
8. **WebDAV 云同步（可选）** —— 仅当你配置 WebDAV 并点击「测试 / 推送 / 拉取」或开启自动同步时，向你填写的 **WebDAV 服务器**发起 HEAD / GET / PUT；上传内容为 `scrypt + AES-256-GCM` 加密信封，不含明文 API Key、笔记或 Cookie。
9. **网页账号的内嵌隔离窗口** —— 网页内容由你在该账号中打开的 AI 平台（如 muse.ai、chatgpt.com 等）自行加载，其请求行为受该平台隐私政策约束；AgentDeck 不注入脚本、不拦截或上传页面内容。启用「指纹隔离 / 时区对齐」时只覆盖 User-Agent、语言头、时区与屏幕尺寸参数。
10. **本地回环请求** —— 可选开启的本地 MCP Server 仅监听 `127.0.0.1:<端口>`（随机 Bearer Token + Host/Origin 校验）；Node 浏览器模式下的前端与后端通过 `127.0.0.1` 本机 API 通信，并带每次启动随机生成的本地 Token。
11. **通知** —— 预算告警桌面通知由本机系统通知接口显示，不经过任何服务器。

## v0.4 新增的出站请求（全部默认关闭或仅回环）

- **本机 OpenAI-compatible 代理网关**（默认关闭）：开启后只在 `127.0.0.1:<port>` 监听，供**你本机的其他工具**调用你已配置的 API 端点；它本身不产生新的对外域名，只复用你在「端点管理」里配置的地址。
- **本机 lowvram-ai-studio 桥接兜底**（默认关闭）：仅在「设置 → 本机工作台兜底」开启且云端生图/生视频触发 429/额度耗尽时，向 `http://127.0.0.1:8765/api/v2/bridge/*`（默认端口，可改）发送生图/生视频/任务查询请求，并携带你从工作台复制的 Bridge Token；默认**仅允许回环地址**，开启「允许非回环」前会明确拒绝内网目标。
- **PII 隐私盾**（默认关闭）：开启后，发送给云端 LLM 的文本会先在本机完成脱敏（占位符替换），回答返回后自动还原；原始敏感值**只留在本机内存中**，绝不写入备份/诊断包。
- **知识库 / 路由日志 / 旁聊会话**：全部纯本地，不产生任何网络请求；MCP 工具返回体已扩展（selectedAccountId / strategy / failover 原因），仍**绝不含 Cookie、API Key 或 Token**。
- **成员头像**：本地图片自动转为 data URL 保存在本机；填写公开 http(s) 链接时，图片由你的客户端按该 URL 加载（不接受内网/回环地址，防 SSRF）。

## 我们不会做的事

- 不会在后台轮询任何 AI 平台额度：Muse / Hark / ChatGPT 等没有公开只读接口的平台保持 `supported:false`，不会抓取私有协议或伪造「实时剩余额度」；仅当你为账号配置只读探针并开启自动刷新时才会按你设置的间隔请求该探针 URL。
- 不会上传账号 Cookie 到任何服务器；Cookie 只在桌面版本机 Electron 分区中保存，导出 JSON 由你主动点击才会生成。
- 不会在备份或云同步文件中包含 MCP Token 或 WebDAV 口令；不会把 API Key 写入日志或诊断包。
- 不会启用任何插件，除非你显式开启；插件在受限 Node `vm` 中运行，禁用 `require/import/process/child_process/eval` 与网络全局对象，并带超时（注意：`vm` 不是操作系统级安全边界，只应运行你信任的插件）。
- 不收集匿名统计、设备指纹或使用时长。

## 我们不会做的事

- 不会在后台轮询任何 AI 平台额度（v0.1 的网页额度完全来自你的手动记录或你看到的官方页面；不会伪造「实时剩余额度」）。
- 不会上传账号 Cookie 到任何服务器；Cookie 只在桌面版本机 Electron 分区中保存，导出 JSON 由你主动点击才会生成。
- 不会在备份中包含 MCP Token；不会把 API Key 写入日志。
- 不收集匿名统计、设备指纹或使用时长。

## 你可以如何验证

```bash
npm run lint        # 静态检查：遥测域名 / eval / nodeIntegration 等
npm test            # 单元测试：加密、脱敏备份、MCP 鉴权、Failover 等（含安全断言）
node scripts/verify.mjs  # 启动本地 server 做端到端冒烟验证
```

在桌面版里，打开开发者工具（`View → Toggle Developer Tools`）的 Network 面板即可确认：除你触发的 API 调用与对应网页外，没有任何其他外连。
