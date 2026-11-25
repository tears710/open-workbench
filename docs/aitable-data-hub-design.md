# Open Workbench 全量 AI 表格化总体方案

## 1. 目标与边界

目标是把 Open Workbench 当前分散在本机 JSON/JS、中间文件和外部系统中的业务数据，统一沉淀为可维护、可审计、可增量更新的钉钉 AI 表格数据中心。第一阶段由本地 QoderWake 负责鲲鹏/devata/CRD/Aone/Obsidian 等内部数据的采集和入表；ECS QoderWake 负责钉钉与运行数据、AI 表格快照物化和云端发布，不触发依赖本机登录态的内部系统。

AI 表格是工作台的“结构化运营数据层”，但不取代上游权威系统：

- 客户与消费数据仍以鲲鹏/devata/企典为权威源。
- 商务项目仍以鲲鹏 PPL 为权威源。
- OKR 仍以 CRD 为权威源。
- 钉钉会话、知识库、待办仍以钉钉为权威源。
- Aone/Codeup、Obsidian、QoderWake 各自保持原系统权威性。
- AI 表格保存经白名单筛选后的结构化镜像、人工补充字段、运营状态和同步审计。

非目标：

- 不把聊天原文、Cookie、Token、API Key 或完整浏览历史写入 AI 表格。
- 不用 AI 表格代替日志、指标数据库或对象存储。
- 不让 HTML 直接请求 AI 表格 API；前端继续只读静态 JS 快照。
- 不因 AI 表格中的人工编辑自动回写 CRM/CRD/PPL；外部写回仍需单独审批。

### 当前实施进度（2026-10-10）

Phase 1 已落地：现有业务 Base 新增客户主数据、客户标识映射、客户经营快照_FY27、商务项目四表；本地“SA数据中枢”Waker 已配置客户每日与 PPL 小时自动化。当前保持双跑影子模式，页面仍读原客户/PPL 快照，AI 表格完成 7 天对账后再切物化源。

## 2. 核心架构决策

### 2.1 三类 Base，而不是一张大表

推荐按权限和保留周期拆成三个 Base：

1. `Open Workbench·业务数据`：客户、经营指标、PPL、OKR、工作记录、知识和代码资产。
2. `Open Workbench·协作运营`：会话索引、行动中心、群运营摘要。
3. `Open Workbench·运行治理`：服务状态、健康变更、数字员工、采集配置、同步水位和运行审计。

现有 Base `Open Workbench 数据` 可作为第一类业务 Base 继续扩展，不需要迁移已上线的“历史工作记录”。协作数据和运行数据单独建 Base，避免仅为看客户盘面就获得聊天或系统运维信息。

跨 Base 不做关联字段事务，统一使用稳定字符串外键（`customerKey/projectId/objectiveId/conversationId/sourceId`），并在子表冗余客户名、项目名等显示字段；物化时以稳定键关联。若当前租户无法实现足够的表级/字段级权限隔离，则把“变更申请”进一步拆成第四个 `Open Workbench·变更审批` Base，避免普通业务表编辑者获得外部系统写回入口。

### 2.2 AI 表格是数据 Hub，静态快照仍是页面契约

```
权威源
├─ 鲲鹏 / devata / 企典 / PPL / CRD
├─ 钉钉 DWS（聊天、待办、Wiki、AI 表格）
├─ Aone / Codeup / Obsidian
└─ QoderWake / HTTP 探针 / 本机 Chrome
          │
          ▼
QoderWake 双采集平面（第一阶段独立调度）
├─ ECS：钉钉、QoderWake、HTTP 端点、AI 表格物化
└─ 本地：BUC Cookie、Chrome CDP、a1、Obsidian、鲲鹏/devata/CRD/PPL
          │
          ▼  各数据域固定单写入方
规范化 + 幂等 Upsert + 写后回读
          │
          ▼
三个 AI 表格 Base（结构化事实 + 人工运营字段 + 同步状态）
          │
          ▼
快照物化器（按已提交同步批次读取）
          │
          ├─ data/data.js / data.json
          ├─ data/sysstatus.js
          ├─ data/okr.js / okr.json
          ├─ data/cust_profiles.js
          ├─ data/ppl.js / presales.js / ops.js
          ├─ data/dingtalk.js / dingtalk.json
          └─ data/worklog.js / worklog-status.js
          │
          ▼
纯静态 HTML（file:// 与 ECS Basic Auth 站点均可）
```

HTML 保持现有全局变量契约，不感知 Base、Table、Field ID。AI 表格不可用时，页面继续读取上次成功快照。

### 2.3 第一阶段：本地采内部系统，ECS 采云端系统

ECS 无法触发鲲鹏、devata、CRD 等内部系统，也不能读取 Mac Chrome Cookie、CDP 9222、Obsidian Vault 和 NCS/a1 登录态。第一阶段不做“ECS 远程触发本机采集”，而是让两个 QoderWake 平面独立定时、按数据域各自写表：

- **本地 QoderWake**：负责鲲鹏/devata/企典/PPL/CRD、Aone、Chrome CDP、Obsidian；直接写业务 Base 中自己拥有的 sourceOwned 字段，并提交对应同步水位。
- **ECS QoderWake**：负责钉钉会话/待办/Wiki、QoderWake daemon/automation、HTTP 端点；写协作 Base 和运行治理 Base。
- **ECS 物化器**：只从 AI 表格读取已提交数据，生成 `data/*.js` 并发布 `/open-workbench/`；不调用内部系统，也不判断本地 Waker 是否在线。
- **单写入方按表/字段确定**：同一张表的同一 sourceOwned 字段只能由一个 Waker 写；humanOwned 字段只能人工维护。不存在“本地和 ECS 都可写”的模糊状态。
- **离线策略**：本地 Mac 关机或登录态失效时，本地作业标 degraded，AI 表格和 ECS 页面继续使用 last-good 数据并展示新鲜度；恢复后下一轮完整扫描自动收敛。
- **未来演进**：本地采集稳定后，才考虑由 ECS WakerFlow 通过 QoderWake remote employee 触发本地任务；触发方式变化不改变字段所有权和同步协议。
- 不整体搬迁现有 `refresh.js` 到 ECS；先把其采集函数逐域抽为本地 collector，旧 refresh 保留作回滚通道。
- 所有 Waker 脚本优先使用各自 QoderWake 托管 launcher；ECS 侧为 `QODERWAKE_DWS_CLI_PATH`，不能直接绑定 `/usr/local/bin/dws`。

## 3. 数据域与表设计

### 3.1 Base A：Open Workbench·业务数据

| 表 | 主键/幂等键 | 主要内容 | 权威源 | 更新方式 |
|---|---|---|---|---|
| 客户主数据 | `customerKey`（内部稳定 UUID） | 名称、GC、行业、区域、客户层级、画像评分、HR/技术招聘摘要、兴趣标签、账号数 | 鲲鹏/企典/devata | 稳定键 upsert |
| 客户标识映射 | `idType:idValue` | customerKey、ecid、cid、工商全称、短名、历史别名、来源 | 各客户源 | alias upsert；不因名称变化换主键 |
| 客户经营快照 | `customerKey:metricDate` | lmGAAP、日 GAAP、日环比、MC/业务标签、统计日期 | devata/DataMate | 每日 append；同日 upsert |
| 客户融资事件 | `ecid:eventHash` | 轮次、金额、时间、投资方 | 企典/鲲鹏 | 全扫 hash diff，缺失归档 |
| 商务项目 | `projectId` | 客户、阶段、金额、赢率、类别、预计 GAAP、商务负责人、池内关联 | 鲲鹏 PPL | projectId upsert |
| OKR 节点 | `crdNodeId` | O/KR 类型、父 O、标题、描述、权重、目标值、单位、进度、周期、状态 | CRD | externalId upsert |
| OKR 证据 | `evidenceKey` | O/KR、述职章节、证据标题、来源、资产引用、匹配方式 | CRD + okr_mount | hash/upsert |
| 变更申请 | `changeRequestId` | 目标系统、实体、字段、from/to、冲突状态、审批状态、执行结果 | 人工/AI 建议 | 人工审批后执行 |
| AI 建议队列 | `suggestionKey` | 对象、字段、当前值、建议值、理由、模型、采纳状态 | LLM | append + 状态更新 |
| 工作记录 | `sourceKey` | 已上线的四阶段九环节历史工作、分类来源、置信度、交付物 | AI 表格人工维护 + Qoder | 现有全扫 hash diff |
| 知识资产 | `sourceType:sourceId` | Obsidian 笔记元数据、钉钉 Wiki 节点、QMind 概要、标签、更新时间、URL | Obsidian/钉钉/QMind | 全扫 hash diff |
| 代码仓库 | `provider:path` | 仓库名、路径、描述、最后活跃时间、URL、分类 | Aone/Codeup | path upsert |

客户画像中只有用于筛选和运营的字段应展开成列。低频、不可检索的残余结构可放 `extraJson` 文本，但禁止把整个原始 API 响应作为 JSON 直接落表。

### 3.2 Base B：Open Workbench·协作运营

| 表 | 主键/幂等键 | 主要内容 | 权威源 | 更新方式 |
|---|---|---|---|---|
| 会话索引 | `conversationId` | 会话名、类型、客户、KA/BTE/活跃标签、最近消息时间、成员计数 | 钉钉 DWS | conversationId upsert；定向扫描缺失不代表删除 |
| 行动中心 | `actionKey`（优先 `conversationId:messageId:actionType`） | 类型（待办/机会/风险）、客户、会话、文本摘要、负责人、期限、状态、来源 | 钉钉提取/ops AI/PPL/人工 | 幂等 upsert + 人工状态 |
| 群运营周期 | `conversationId:windowEnd` | 时间窗、消息数、最后活跃、AI 概要、机会/风险/待办计数、模型版本 | 钉群 + LLM | 每周期 append |
| 运营关注配置 | `configKey` | BTE、群关键词、客户群映射、扫描窗口、启停状态 | 人工 | 人工维护 |

安全红线：

- `contextMsgs` 和钉群原始消息不进入 AI 表格。
- 会话表只存会话元数据；行动中心只存经过裁剪的行动摘要。
- 群运营摘要保留 AI 输出和统计，不保留生成摘要所用原文。
- 定向搜索、置顶会话和窗口消息的并集不是全量会话清单；本轮未发现某会话时只更新 `lastSeenAt`，禁止据此归档或删除。
- 原始消息只驻当前进程内存，禁止进入 debug 日志、失败转储、离线重试包和模型缓存。
- Base 权限仅开放给确有客户运营职责的人员。

### 3.3 Base C：Open Workbench·运行治理

| 表 | 主键/幂等键 | 主要内容 | 更新方式 | 保留策略 |
|---|---|---|---|---|
| 服务注册 | `serviceId` | 服务名、环境、URL、负责人、探测方式、修复建议、是否启用 | 人工配置 | 长期 |
| 服务状态最新 | `serviceId:collectorId` | status、HTTP、note、checkedAt、来源 Waker | 每次 upsert | 只保留最新 |
| 服务状态变更 | `serviceId:eventAt` | from/to、持续时长、错误摘要、runId | 仅状态变化时 append | 90 天 |
| 服务日汇总 | `serviceId:statDate` | 探测次数、成功率、不可达时长、最后状态 | 每日汇总 upsert | 当前月 + 12 月 |
| 数字员工与自动化 | `agentId` / `triggerId` | Waker、角色、位置、在线状态、定时策略、最近运行结果 | QoderWake | upsert |
| 数据源目录 | `sourceId` | 权威源、采集器、目标表、频率、SLO、字段所有权、保留期 | 人工配置 | 长期 |
| 同步水位 | `sourceId:scope` | watermark、lastSuccessAt、lastHash、记录数、状态、错误、Waker/runId | 每次同步最后写 | 最新 + 审计 |
| 同步运行审计 | `runId:sourceId` | 计划/实际、create/update/archive/unchanged、耗时、质量门禁 | 失败/异常逐次记录，成功按日汇总 | 90 天 |

健康状态不能按 5 分钟全量 append，否则会快速产生大量低价值记录。每次探测只 upsert“最新”，历史表仅在状态变化时 append，并每日计算可用性摘要。完整高频运行日志保留在 QoderWake/SLS，AI 表格只保留异常事件和日汇总。

## 4. 现有快照到目标表的映射

| 当前快照 | AI 表格目标 | 页面物化结果 | 特殊处理 |
|---|---|---|---|
| `data/data.js/json` | 代码仓库、知识资产、数字员工、服务状态最新 | 保持 `__SA_DATA__` | Chrome Tab 标题/URL 默认不入云；仅存 CDP 可用状态 |
| `data/sysstatus.js` | 服务状态最新、服务状态变更 | 保持 `__SYS_STATUS__` | 不保存 Cookie 数值之外的任何凭据内容 |
| `data/okr.js/json` | OKR 节点、OKR 证据、同步水位 | 保持 `__OKR__` | CRD 仍为权威；回写走变更申请 |
| `data/okr_suggest.js` | AI 建议队列 | 保持 `__OKR_SUGGEST__` | 建议不直接改 OKR |
| `data/okr_edits.json` | 变更申请 | 页面导出改为新增申请 | 逐项人工确认、冲突检测不变 |
| `data/cust_profiles.js` | 客户主数据、客户经营快照、客户融资事件 | 保持三个客户全局变量 | 画像宽表扁平化，指标单独留历史 |
| `data/ppl.js` | 商务项目 | 保持 `__PPL__` | PPL 阶段/金额等源字段禁止人工覆盖；人工备注分列 |
| `data/presales.js` | 服务注册/状态、知识资产 | 保持 `__PRESALES__` | Obsidian 只存元数据，不存正文 |
| `data/ops.js` | 群运营周期、行动中心 | 保持 `__OPS__` | 原始消息仍只驻进程内 |
| `data/dingtalk.js/json` | 会话索引、行动中心、运营关注配置 | 保持 `__DINGTALK__` | `contextMsgs` 仅本地短期缓存，不中央化 |
| `data/worklog.js/json` | 工作记录 | 保持 `__WORKLOG__` | 沿用现有成功模式 |
| `*-status.js` | 同步水位、同步运行审计 | 新增统一 `__SOURCE_STATUS__`，兼容原 sidecar | 业务快照失败保旧 |

## 5. 统一增量同步框架

### 5.1 采集器标准输出

每个数据源采集器输出统一 envelope：

```json
{
  "sourceId": "ppl",
  "runId": "...",
  "collectedAt": "...",
  "watermark": "...",
  "complete": true,
  "records": [],
  "stats": { "fetched": 0, "partial": false },
  "errors": []
}
```

只有 `complete=true` 且质量门禁通过，才能进入写表阶段。

### 5.2 四类增量策略

1. **稳定外部 ID Upsert**：客户、PPL、OKR、会话、Waker、仓库。按 externalId 查询并更新，字段 ID 来自运行时 schema，不写中文字段名。PPL/OKR 当前没有可依赖的 changefeed，仍需完整分页取数后按 externalId/hash 规划 upsert；只有完整扫描成功后才能判断源记录缺失。
2. **全扫 + Hash 差异**：知识资产、工作记录、融资事件、无 changefeed 的目录。全量分页后比较 hash；只处理新增/变化/缺失。
3. **周期快照**：客户经营指标、群运营周期。主键带统计日期或 windowEnd；同周期幂等更新。
4. **变化事件**：系统健康。最新状态每次 upsert，只有状态发生变化才 append 历史。

AI 表格 CLI 单页最多 100 条，所有写入按 100 条分片并逐批回读。分页 cursor 只用于本次完整遍历，不作为永久增量游标；表级 changefeed 不可用时不能假装“只拉更新记录”。

### 5.3 字段所有权

每张表将字段分为三类：

- `sourceOwned`：上游权威字段，例如 PPL 金额/阶段、CRD 目标、CRM 客户层级；同步可覆盖。
- `humanOwned`：人工运营字段，例如客户策略、备注、负责人、人工分类；同步永不覆盖。
- `derived`：模型摘要、评分、关联状态；由指定任务更新，并记录模型/规则版本。

每次 upsert 只提交当前采集器拥有的字段，禁止整行覆盖。

### 5.4 删除与归档

- 默认不用 hard delete；源记录消失后先写 `sourceMissingAt`，连续两次完整扫描仍缺失再标记 `archived=true`。
- 同步水位中保留 tombstone，防止后续上推意外复活。
- AI 表格人工归档与上游源删除分开记录。
- 真正删除必须人工确认，并保留导出备份。

### 5.5 多表一致性

AI 表格没有跨表事务，采用“数据先写、同步水位最后提交”的方式：

1. 为每批记录写入 `syncRunId`。
2. 逐表分片 upsert 并回读。
3. 完成所有表后更新 `同步水位.lastCommittedRunId`。
4. 快照物化器只接受已提交 runId 或各表已通过质量检查的最新记录。
5. 中途失败时 AI 表格可能有局部新数据，但旧页面快照不覆盖；下一轮幂等收敛。

## 6. QoderWake 编排设计

### 6.1 Waker 分工

| Waker | 执行位置 | 职责 | 权限原则 |
|---|---|---|---|
| Local Business Collector | 本地 Mac | 鲲鹏、devata、企典、PPL、CRD | 只读源系统；独占写业务 Base 客户/PPL/OKR sourceOwned 字段 |
| Local Asset Collector | 本地 Mac | Aone、Obsidian、Chrome CDP、本地知识元数据 | 只读本机/Aone；独占写资产表；Chrome Tab 明细不入云 |
| Collaboration Collector | ECS | 钉钉会话、待办、Wiki、群运营摘要 | DWS 精细命令白名单；独占写协作 Base |
| Ops Health | ECS | 服务探活、QoderWake agent/automation、状态变更 | 网络探测；独占写运行治理 Base |
| Snapshot Publisher | ECS | 读取三个 Base、质量校验、物化快照、发布站点 | AI 表格只读；写 `/opt/open-workbench/data` |

第一阶段各 Waker 独立定时，不建立 ECS→本地强依赖。Snapshot Publisher 每 15 分钟读取已提交水位并物化；某域未刷新只显示 stale/degraded，不阻断其他域。第二阶段再评估用 WakerFlow 聚合运行状态，而不是用它替代本地采集登录态。

### 6.2 调度矩阵

| 作业 | 建议频率 | 运行位置 | SLO |
|---|---|---|---|
| 服务状态最新 | 每 5 分钟 | ECS | 10 分钟内 |
| 钉钉会话/行动中心 | 工作日 08:00-20:00 每 30 分钟 | ECS | 45 分钟内 |
| PPL | 工作日每小时 | Mac 边缘 | 2 小时内 |
| OKR | 工作日每小时；会话失效则降级 | Mac 边缘 | 2 小时内 |
| 客户经营指标 | 每日 08:15；必要时午间补刷 | Mac 边缘 | 当日 09:00 前 |
| 客户画像 | 每日或每周，按字段变化频率拆分 | Mac 边缘 | 24 小时内 |
| 知识资产/Aone 仓库 | 每 6 小时 | Mac 边缘 | 8 小时内 |
| 历史工作记录 | 每小时第 7 分钟 | ECS | 2 小时内 |
| 群运营 AI 摘要 | 工作日每 2 小时或群活跃后 | ECS | 3 小时内 |
| 快照物化与发布 | 每 15 分钟 | ECS | AI 表格提交后 20 分钟内 |
| 本地业务全量对账 | 每日 03:20 或本机首次在线后 | 本地 Mac | 当日完成 |
| ECS 协作/治理对账 | 每日 03:40 | ECS | 当日完成 |

避免所有任务整点同时启动；按 5/7/12/17/23 分钟错峰。禁止让每个域各自重新全量读取相同客户或会话数据；本地 Customer/Asset Collector 共享同一轮客户与登录态检查结果，ECS Collaboration/Ops Collector 共享同一轮 DWS/服务状态。

### 6.3 自动化执行约束

- QoderWake automation 绑定明确 workspace，不使用临时目录。
- 文件权限按域最小化；命令 allowlist 只包含实际需要的 node/python/dws/npm 子集。
- ECS 侧 DWS 必须走 `QODERWAKE_DWS_CLI_PATH` 托管 launcher。
- 同一 sourceId 使用 `preventOverlap` 或分布式锁，上一轮未结束不启动下一轮。
- 每次运行记录 QoderWake `triggerId/runId/sessionId` 到同步审计表。
- 每个 collector/normalizer/materializer 都要有契约测试（schema、主键、字段所有权、敏感扫描、空表/分页中断、last-good 降级）。
- 采集器或质量门禁失败必须返回非 0，让 QoderWake 正确判失败；顶层全域编排可继续其他域，但不能沿用旧 refresh“所有失败恒退出 0”的语义。
- 成功静默；连续两次失败、数量突降、schema drift 才通知。

## 7. 快照物化与前端兼容

新增统一物化层，而不是让每个采集器直接写页面文件：

```
tools/datahub/
├─ catalog.json.example          # Base/Table/Field 映射、sourceId、SLO、保留期
├─ sync-core.js                  # DWS schema 校验、分页、hash、upsert、回读
├─ collectors/                   # 各权威源采集器
├─ normalizers/                  # 外部结构 → 表记录
├─ materializers/                # AI 表格 → 现有 window.__XXX__ 快照
└─ validators/                   # 数量、唯一键、关联完整性、敏感字段扫描
```

物化器职责：

- 从 AI 表格完整读取当前有效数据。
- 按已提交同步水位组装现有 `window.__XXX__` 结构。
- 写 `.tmp`，校验后 rename。
- 每个数据域独立保存 last-good 快照与状态；单域失败只更新 `data/source-status.js` 对应项，不重写该域业务快照，也不阻断其他域物化。
- 不要求一次性改造前端页面。

建议统一状态结构：

```js
window.__SOURCE_STATUS__ = {
  customers: {status:'ok', checkedAt:'...', lastSuccessAt:'...', records:62},
  ppl: {status:'degraded', lastSuccessAt:'...', note:'沿用旧快照'},
  okr: {status:'ok', records:15}
};
```

ECS 是云端快照主产地；本地开发环境可以直接从相同 AI 表格重新物化，不通过复制 ECS 文件获得数据。

## 8. 容量与保留策略

当前主要规模约为：工作记录 836、PPL 217、客户池 62、画像客户 26、知识元数据约 254、OKR 节点不足 50、仓库约 20。业务主数据总量远低于 AI 表格压力边界。

需要控制的是时序和协作数据：

- 服务状态只在变化时 append，90 天后汇总或归档。
- 62 户客户若按日保存两年约 4.5 万行，不应长期堆在单表：按财年分表（如 `客户经营快照_FY27`），当前财年保留日粒度，上一财年转月汇总；高频指标若继续增长则转 SLS/数据库。
- 群运营周期按 2 小时保存仅保留 90 天，之后转日汇总或 SLS；原始消息不保存。
- 行动中心完成项保留 180 天后归档。
- 工作记录按财年字段分区视图；单表有效记录接近 4000 时按 FY 分表或归档。
- 查询使用 `--field-ids`，避免读取不需要的宽表字段。

AI 表格不承担高频指标和原始事件流；如果后续健康/消息数据达到万级/日，应切换到 SLS/数据库，只把最新状态和日汇总同步到 AI 表格。

## 9. 安全与治理

- 三个 Base 分开授权，默认不公开分享。
- 业务 Base：本人和指定 SA 可读，人工运营字段可写。
- 协作 Base：仅客户运营相关人员可见。
- 运行治理 Base：仅本人/运维 Waker 可写。
- Base/Table/Field ID 不是凭据，可写入本机配置；OAuth、Cookie、Key 仍由 DWS/credctl 管理。
- 同步前执行敏感模式扫描；命中未脱敏 token/password/cookie/手机号时拒绝落表。
- 所有人工修改依赖 AI 表格变更历史审计。
- 外部系统写回统一进入“变更申请”表，状态机为：草稿 → 待确认 → 已批准 → 执行中 → 成功/失败/冲突。
- CRD、CRM、PPL 写操作保持人工门禁，不因 QoderWake 定时任务自动落笔。

## 10. 迁移路径

### Phase 0：数据目录与同步框架

建立三个 Base 的表目录、字段所有权、主键规范、sourceId、保留期和权限；先实测当前租户的 Base/Table/记录数、分页、并发、频控和批量写限制；实现通用 schema 校验、分页、hash、upsert、回读和 `__SOURCE_STATUS__`。现有工作记录作为参考实现。本阶段同时在本地 QoderWake 建立独立 workspace、最小命令白名单和同步状态，不配置 ECS 触发内部系统。

### Phase 1：本地 QoderWake 客户与 PPL（最高价值）

先在本地 QoderWake 迁移客户主数据、客户经营快照、融资事件和商务项目：本地任务直接使用现有 Chrome/鲲鹏/NCS 登录态，写业务 Base，ECS 仅物化展示。双写旧快照与 AI 表格 7 天，对比客户数、PPL 数、金额合计、Top 客户和关联完整性；通过后页面改由 AI 表格物化。本机离线时不补造数据，只显示 last-good 和 stale。

### Phase 2：OKR 与知识资产

迁移 OKR 节点/证据、AI 建议、知识资产和代码仓库。CRD 回写改为“变更申请”驱动，但仍保留逐项确认。

### Phase 3：钉钉协作与运营

迁移会话索引、行动中心和群运营周期；不迁移原始消息。验证待办去重、客户匹配、负责人/期限和群摘要质量。

### Phase 4：运行治理

迁移服务注册、最新状态、状态变更、数字员工和同步审计。健康页改为读取治理 Base 的物化快照。

### Phase 5：统一编排与旧链路退场

上线 ECS Snapshot Publisher，统一从 AI 表格物化并发布；本地与 ECS Collector 继续按域独立运行。后续如需统一观测，可增加 DataHub Coordinator WakerFlow 汇总运行状态，但不由 ECS 直接触发鲲鹏/CRD 等内部采集。旧脚本保留为 collector 或回滚通道。连续两周无差异后，停止各页面独立抓取，但不删除旧脚本和迁移前快照。

每个域提供独立物化源开关（`direct | aitable`）。回滚时先禁用该域 QoderWake automation，再切回 direct 物化并恢复迁移前 last-good 快照；不得回滚/删除 AI 表格中的人工字段。Base 在迁移验收前保留导出备份。

## 11. 质量门禁与验收

每个数据域切换前必须满足：

- 唯一键无重复；关联外键无孤儿。
- AI 表格有效记录数与源系统在允许差异范围内。
- 关键汇总值一致：客户/PPL 金额、OKR O/KR 数、知识条目数、工作记录总数。
- 全分页完成，`hasMore/cursor` 已清空；部分结果不得提交水位。
- 人工字段在重复同步后不被覆盖。
- 源记录消失只归档，不误删。
- Schema 漂移、空表、数量突降超过阈值时拒绝覆盖旧快照。
- AI 表格或单个采集器故障时，云端页面仍能读取上次成功快照。
- `file://` 本地打开仍可用；HTML 中无 OAuth/Cookie/Key。
- ECS Basic Auth 未关闭，匿名访问保持 401。
- QoderWake 运行记录可追溯到 sourceId、runId、记录数与错误。

## 12. 推荐实施顺序

优先级建议：

1. 本地 QoderWake 通用同步框架、同步水位和 last-good 降级。
2. 本地客户主数据 + PPL。
3. 本地 OKR + Aone/Obsidian 知识资产。
4. ECS 行动中心 + 会话/运营摘要。
5. ECS 系统健康、数字员工治理和 Snapshot Publisher。
6. 统一数据质量看板；可选增加只做观测的 WakerFlow，逐域退场旧链路。

先做客户/PPL，而不是先迁移健康状态：它们直接改善客户经营和商机推进，字段稳定、规模小、验收口径清晰；健康时序和钉钉协作涉及更复杂的保留与权限，应在通用框架稳定后迁移。
