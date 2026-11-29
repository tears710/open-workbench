# Open Workbench · MCP 服务（只读数据面 + 白名单任务）

把工作台的**只读数据面**封装成一个 MCP 服务，挂在本地桥（`scripts/bridge.js`）的
`POST|DELETE /mcp/service` 上，供 Qoder / DeepSeek Harness / Codex 等外部智能体通过
**API KEY** 接入。除数据读取外，只有显式授予 `task` scope 的 key 能提交/查询/取消三类白名单长任务；
快照刷新、OKR 同步、凭据 / 账号 / 连接器管理等写操作仍然一律不暴露。

- 传输：零依赖自实现的 **Streamable HTTP 子集**（POST JSON-RPC 单端点 + `Mcp-Session-Id` 会话；GET SSE 第一期不做，405 + `Allow`，spec 允许）
- 鉴权主门：`Authorization: Bearer owk_…`（`?key=` 兜底）；桥的 `X-Open-Workbench` 头对该路由豁免，Bearer 是唯一门——**不依赖回环信任**，为部署到 MacMini / 服务器留好口子（见「部署」节）
- 目录：**26 个工具**（22 个只读 + 4 个任务面），由 `scripts/lib/live/registry.js`（7 个 live 通道）与静态清单（快照 / 知识库 / 日周报 / 元信息 / 任务）运行时生成，单一事实源
- 开关：`config.json` → `mcp.service.enabled`（默认 `auto`＝有未吊销 key 即开，无则 404 隐藏）

模块边界：[scripts/lib/mcpserver/](../scripts/lib/mcpserver/)（index / protocol / tools / keys / audit），
桥是唯一常驻进程（[docs/archive/live-architecture-plan.md](archive/live-architecture-plan.md) §2.3），不新建第二服务。

## 快速接入（三步）

```bash
npm run bridge                             # 1) 起桥（已发过 key 时启动横幅会打出「MCP 服务：POST /mcp/service …」；
                                           #    首枚 key 用下一步 add 后服务自动开启，用下方 curl 或 /health.mcpService 验证）
node scripts/mcpkeys.js add --name qoder   # 2) 发 key：明文 owk_… 只显示这一次，应答里的 snippet 可直接粘贴
```

3) 把 snippet 粘进宿主的 MCP 配置（如 `~/.qoder/settings.json` 的 `mcpServers`）：

```json
{
  "mcpServers": {
    "open-workbench": {
      "type": "http",
      "url": "http://127.0.0.1:8765/mcp/service",
      "headers": { "Authorization": "Bearer owk_…" }
    }
  }
}
```

端口取自 `~/.open-workbench/bridge.pid` 的实际监听值（8765-8769 占用会顺延，`mcpkeys snippet` 自动读对）；
无 `Authorization` 头能力的宿主可改用 `url` 追加 `?key=owk_…`。
接入后宿主里出现 `sa_*` 工具，先调 `sa_freshness` 验证链路。

### curl 三步走（不装宿主也能验收）

```bash
KEY=owk_…; SID=$(curl -sS -D - -o /dev/null -X POST http://127.0.0.1:8765/mcp/service \
  -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"curl","version":"0"}}}' \
  | tr -d '\r' | awk -F': ' 'tolower($1)=="mcp-session-id"{print $2}')
curl -sS -X POST http://127.0.0.1:8765/mcp/service -H "Authorization: Bearer $KEY" \
  -H 'Content-Type: application/json' -H "Mcp-Session-Id: $SID" \
  -d '{"jsonrpc":"2.0","method":"notifications/initialized"}' -o /dev/null -w '%{http_code}\n'   # 202
curl -sS -X POST http://127.0.0.1:8765/mcp/service -H "Authorization: Bearer $KEY" \
  -H 'Content-Type: application/json' -H "Mcp-Session-Id: $SID" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"sa_freshness","arguments":{}}}'
```

核对：`node scripts/mcpkeys.js audit` 应出现刚才三次调用（审计在 `~/.open-workbench/mcp-audit/current.jsonl`）。

## 协议

| 请求 | 行为 |
|---|---|
| `POST /mcp/service` + `initialize` | 建会话，协商协议版本，回 `Mcp-Session-Id` 响应头 |
| `POST` + `notifications/initialized` | 202（无 body）；会话就此就绪 |
| `POST` + `tools/list` | 按 key 的 scope 过滤后的工具目录 |
| `POST` + `tools/call` | 调工具，结果包在 `result.content[0].text`（JSON 字符串） |
| `POST` + `ping` | `{}`（唯一不需要会话的方法） |
| `DELETE /mcp/service` + `Mcp-Session-Id` | 终结会话：204；未知会话 404 |
| `GET /mcp/service` | 405 + `Allow: POST, DELETE`（无 SSE） |

- 协议版本：`2024-11-05` / `2025-03-26` / `2025-06-18`；不在列表回落到 canonical `2024-11-05`（与内置客户端 [scripts/lib/mcp.js](../scripts/lib/mcp.js) 对齐）
- 会话：TTL 30 分钟（懒过期 + 5 分钟清扫）、上限 512，`tools/*` 必须先 initialize → notifications/initialized
- 不支持 batch 数组（`-32600`）；请求体上限 256KB；`Content-Type` 必须含 `application/json`（否则 415）
- 未知方法 `-32601`，未知工具 `-32602`

### 错误码表

| JSON-RPC code | HTTP | 含义 |
|---|---|---|
| `-32700` | 400 | 请求体非 JSON |
| `-32600` | 400 | invalid Request（缺 jsonrpc/method、batch 等） |
| `-32601` | 200 | 未知方法 |
| `-32602` | 200 | 参数不合法 / 未知工具 |
| `-32001` | 404 | 会话不存在或已过期（重新 initialize） |
| `-32002` | 400 | 未初始化 / 未完成 initialized 通知 |
| `-32003` | 403 | key 的 scope 不含该工具 |
| `-32004` | 401 | API KEY 缺失或无效（带 `WWW-Authenticate: Bearer realm="open-workbench-mcp"`） |
| `-32005` | 429 | 每 key 令牌桶限流（带 `Retry-After: 5`） |

## 工具目录（26 个：22 只读 + 4 任务面）

live 六工具直连 `/live` 网关（缓存 / 上游 MCP / 降级链与页面口径完全一致），返回统一包络
`{ok, id, via: live|cache|stale|offline, at, ageMs, ttlMs, channel, data, note}`，`via` 标注数据新鲜度来源；
上游 401（OAuth 未授权等）如实回传，不伪造数据。

| 工具 | scope | 参数（必填加粗） | 底层 |
|---|---|---|---|
| `sa_live_cust_base` | live | **ecid**, force? | 鲲鹏企业基本信息 |
| `sa_live_cust_value` | live | **ecid**, force? | 价值评分 / 客户分层 |
| `sa_live_cust_overview` | live | force? | 客户概览指标 |
| `sa_live_okr_mine` | live | **executorWorkNo**, force? | 我的 OKR（需 OAuth 授权，未授权回 401 口径） |
| `sa_live_ppl_myProjects` | live | pageSize?, force? | 我的商务项目（需 OAuth） |
| `sa_live_ppl_custPipe` | live | **customer**, size?, force? | 客户销售管线 |
| `sa_live_dingtalk_recentDocs` | live | force? | 钉钉近期文档 |
| `sa_snapshot_list` | snapshot | — | 快照清单：文件 / mtime / 大小 / missing |
| `sa_snapshot_read` | snapshot | **file**, path? | 读 `data/*.js` 快照（vm 沙箱求值；`path` 点路径取子树；512KB 截断指引用 path 细分） |
| `sa_collections` | snapshot | kind?, present? | 统一数据目录 v1：核心快照 / CSV-JSON 连接器 / IM 待办 / 插件数据集（文件、行数、就位、`schema` 指针与插件 `signed/trusted/keyId` 来源，不含行内容）；页面经 `GET /collections` 复用同一实现 |
| `sa_kb_search` | kb | **q**, sources?[] | 知识库联邦检索 |
| `sa_kb_read` | kb | **source**, **id** | 读知识库文档 |
| `sa_kb_list` | kb | **source**, space?, parent? | 列知识库目录 |
| `sa_kb_sources` | kb | — | 知识源清单 |
| `sa_report_state` | report | — | 日周报状态 |
| `sa_report_weeklies` | report | — | 双周报目录 |
| `sa_report_weekly` | report | **node**（白名单） | 单篇双周报正文 |
| `sa_notify_state` | report | — | 消息中心状态 |
| `sa_health_state` | meta | — | 三类健康快照（CLI / MCP / Cookie） |
| `sa_freshness` | meta | — | 快照与 live 缓存新鲜度 |
| `sa_router_plan` | meta | **text**, limit?, capabilities?[] | Router-Worker v0 只读规划：任务描述 → 候选 Worker（不执行、不回显原文） |
| `sa_catalog` | meta | — | 本服务目录自述（live 面 + 快照 + scope 清单） |
| `sa_task_submit` | task | **kind**, ref?, priority?, by?, approval? | 提交白名单长任务（同 kind + ref 去重），返回 job.id；`tasks.confirmKinds` 命中时须带审批令牌 |
| `sa_task_get` | task | **id** | 查询 Agent 提交的长任务状态 / 进度 / 结果 |
| `sa_task_cancel` | task | **id**, by? | 取消排队中 / 执行中的 Agent 任务 |
| `sa_task_list` | task | state?, limit? | 列本机 Agent 任务（默认 20 条，≤50） |

**明确不暴露**：`/sync-dry|confirm`、`/okr-progress`、auth / profile、AgentLoop 凭据、`/users`、
MCP 连接器管理（`/mcp/server`）、`/live/auth`、`kb/config` PUT、`report/save|draft|send`、`notify/read|test`，
以及任何未在下列白名单内的任务 kind。
出站纪律：note / 错误串过 `redact()`，单次文本 ≤512KB。

## 任务面（scope: task）

外部 Agent 只能提交桥内**已注册执行器**的三类任务；资源租约由 kind 推导，调用方不能自选
（避免占住 refresh / login 等共享写路径）：

| kind | 资源 | 动作 |
|---|---|---|
| `reply.triage.run` | qodercli | 待回复候选 triage 全量重跑 |
| `crs.scan` | dws | CRS 自动报备扫描 |
| `report.weekly` | dws + qodercli | 双周报生成 / 发送（BUSY 时让路） |

- 去重：同 `kind + ref` 的 queued / running 任务直接返回已有 job，吸收 Agent 重试风暴。
- 隔离：`by` 统一加 `agent:` 前缀，`get / cancel / list` 只作用于 Agent 任务，本机页面任务不外露。
- `ref` 只是 ≤200 字业务引用标签，正文与凭据不落 `jobs.json`；结果结构由执行器回写（≤4KB）。
- 数据库开关沿用 `OW_JOBS=off` / `jobs.mode:'off'`；关停时任务工具返回 `disabled`，只读面不受影响。
- 突发流量由 key 的令牌桶兜底（`--capacity` / `--refill`），单 key 默认 20 次 / 0.2 次每秒。

### 人工审批令牌（写类任务）

在 `config.json` 的 `tasks.confirmKinds` 里列出的 kind（建议含对外发送的 `report.weekly`），
Agent 提交时必须附带一次性审批令牌；其余 kind 行为不变（默认空数组 = 不强制）。

```bash
node scripts/approvals.js issue --kind report.weekly --ref W47   # 操作者在终端签发
# 输出 apr_xxx；有效期默认 10 分钟（--ttl 分钟，上限 30），单次消费
```

- Agent 把 `apr_xxx` 作为 `sa_task_submit` 的 `approval` 传入；校验通过后置 `used`，重放返回 `need_approval`。
- 签发时给了 `--ref` / `--by` 即绑定这两项；kind 始终绑定。过期 / 吊销 / 类型或引用不符都拒绝。
- 账本 `~/.open-workbench/approvals.json`（0600，`config.secureWrite`）：只记 kind / ref / by / 时间 / 状态，
  不放正文与凭据；`list` / `revoke` 可回看与收回。
- 拒绝响应带 `hint`，直接给出可复制的签发命令；`reason` 区分 `expired` / `used` / `kind_mismatch` 等。

## Router-Worker v0（只读规划）

`sa_router_plan` 把「任务描述」映射到三类白名单 Worker，供外部 Agent 在提交前选路：
关键词命中计分、能力标签（`capabilities`）加分、同分按注册表顺序，纯确定性、不调模型。

- Worker 注册表在 `scripts/lib/router/index.js`：`kind` 必须在 `tasks/inbound` 白名单内，
  资源由 kind 推导；新增 Worker = 注册声明 + 让 inbound 提供同名 kind。
- `config.router.off`（数组，worker id 或 kind）可关闭指定 Worker：规划里仍可见，
  但 `allowed/executable` 为 false，提交直接拒绝。
- 应答只含固定词表命中，**不回显任务正文**；规划不执行，真正提交仍走 `sa_task_submit`（task scope）。

## KEY 模型（多 key + scope + 审计）

- 存储 `~/.open-workbench/mcp-keys.json`（0600，`config.secureWrite`）：只存 **sha256 哈希 + 前 8 位 hint**，明文仅 add 时输出一次；手工损坏容错（坏记录丢弃，不拖垮其余 key）
- 热重载：桥按 mtime 缓存 key 文件，**CLI 吊销 / 新增下一请求即生效**，无需重启桥。
  `enabled=auto`（默认）下吊销**最后一枚**有效 key 后服务回到 404 隐藏（整个端点不可见）；要让端点恒在、吊销后恒 401，设 `mcp.service.enabled: true`
- scope 六枚举 `live / snapshot / kb / report / meta / task`（缺省全量）：`tools/list` 按 scope 过滤，越权调用 403 + `-32003`
- 限流：每 key 独立令牌桶（默认 capacity 20 / refill 0.2/s，`--capacity` / `--refill` 可调）；与页面 /live 面的桶分层
- 审计 `~/.open-workbench/mcp-audit/current.jsonl`：每行 `{at, k(keyId), n(名称), m(方法), t(工具), ok, http, ms}`；
  401 失败尝试也记（`k:null`）；不含任何 key 材料；>2MB 轮转保 5 份
- 桥 `/health` 的 `mcpService` 字段给出 `enabled / tools / keys.active / sessions` 现状

```bash
node scripts/mcpkeys.js add --name deepseek --scopes snapshot,kb --note '只读快照与知识库'
node scripts/mcpkeys.js add --name agent --scopes task --note '只允许提交白名单长任务'
node scripts/mcpkeys.js list                      # 人读表格；--json 给脚本
node scripts/mcpkeys.js revoke qoder              # id / hint / 完整 key / 名称皆可
node scripts/mcpkeys.js audit --key 2 --limit 50  # 按 keyId 过滤追溯
node scripts/mcpkeys.js snippet --key owk_…       # 再出一次接入片段（不发明文者出占位）
```

设置页「技能与 MCP」也走同一套 key 库（仅回环桥 + `X-Open-Workbench: 1`）：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/mcp/keys` | 列出 key（只含 hint 与元数据，**内存与应答都不回显明文**）、`state` 与 scope 枚举 |
| POST | `/mcp/key` | `{name, scopes?, taskAck?}`；缺省只读五项 `live/snapshot/kb/report/meta`；带 `task` 必须 `taskAck:true`；响应一次性返回 `key` 与可粘贴的 `snippet` |
| DELETE | `/mcp/key` | `{id}` 或 `{key}`；吊销后下一请求即拒绝，无法恢复 |

页面只在签发后的内存里展示一次明文，刷新即消失；不写 `config`、不进健康快照、不落日志。

## 安全设计

- **X-Open-Workbench 豁免的边界**：`/mcp/service` 在桥的 `allowedReq`（Host / Origin 回环检查）之后、
  `X-Open-Workbench` 检查之前短路（同 `/events` 先例）——豁免的只是浏览器自定义头检查，因为命令行客户端带不了；
  Bearer 成为唯一主门，无 key 恒 401。
- **浏览器跨源三重拦截**：无 key 401；CORS 预检 `Access-Control-Allow-Headers` 不回显 `Authorization`（跨源预检必失败）；
  非 `application/json` 的 Content-Type 415。再加上桥的 Origin 回环检查，网页侧无法静默拿到数据。
- **只读红线**：工具目录是白名单制；写面只有 `task` scope 的 4 个任务工具，策略在 `scripts/lib/tasks/inbound.js`（kind 白名单 + 资源推导 + agent 隔离），测试反向断言数据面不含写工具、任务面不含其它写面（`test/core/mcpserver_tools.test.js`）。
- **快照沙箱**：`vm.createContext({window:{}})` 求值自产 `data/*.js`，1s 超时，无 require / process；
  `path` 点取不穿透原型链。
- **隐私边界（重要）**：一枚 key ＝ 授予该工作台**全部只读数据面**（客户画像 / OKR / 商务项目 / 知识库 / 日周报）；勾上 `task` 时另含三条白名单长任务的提交权。
  对外发放前用 `--scopes` 最小化、`revoke` 可随时收回，审计可逐次追溯。key 文件、审计日志都在 `~/.open-workbench/`（仓库外）。

## 部署（MacMini / 服务器）

P1 默认只挂主桥回环监听。推到常驻部署时，在 `config.json` 打开专用 listener：

```json
{ "mcp": { "service": { "enabled": "auto", "bind": "0.0.0.0", "port": 8780 } } }
```

- `bind` / `port` 设置即启用同进程专用监听（`mcpsvc.listen`；默认 `127.0.0.1`，端口建议避开 8765-8769 主桥与 8770-8779 ECS 反代段，选 8780）
- 非回环 bind 时桥启动横幅会打出告警；**TLS 由反代终结**（nginx / caddy 反代到 `127.0.0.1:8780`），
  公网暴露前务必加反代与访问控制——服务本身强度等价于 key 的强度
- 接入片段换地址：`node scripts/mcpkeys.js snippet --url https://<host>/mcp`（仍可无 Authorization 头的宿主用 `?key=`，但**不推荐：URL 会进日志**）
- 主桥的 `allowedReq` 与默认绑定不受影响；专用 listener 与主桥共用同一套 key / 审计 / 会话

## 已知限制（P3 候选）

- GET SSE 流不做（405 + `Allow`，spec 允许）；部分只走 SSE 的宿主客户端可能不兼容
- batch 数组不支持
- key 管理只有 CLI（settings.html 可视化页未做）

## 测试

- 单测：`test/core/mcpserver_protocol.test.js`（错误码 / 会话 / 版本协商）、`test/core/mcpserver_keys.test.js`（哈希存储 / 热重载 / 越权 / 429）、`test/core/mcpserver_tools.test.js`（目录与 registry 严格一一对应防漂移 / vm 沙箱）
- e2e：`test/core/mcpserver_e2e.test.js`——spawn 真桥 + 把服务登记进工作台自有源（`config.json mcpServers`），
  用内置客户端 `mcp.handshake / callTool` 走**真实客户端代码路径**自环：握手 20 工具 → 调用快照 / 新鲜度 / 目录 →
  scope 过滤与 403 → 令牌桶 429 → DELETE 会话 → 吊销热生效 → 审计落盘
- 隐私护栏：`test/core/no_personal.test.js` 对本服务全部过绿（文档 / 片段一律 `<YOUR_API_KEY>` 占位）
