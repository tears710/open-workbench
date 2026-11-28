# Open Workbench · 数据清单与数据治理方案

> 基线：2026-11-03 代码现状（`assets/models/datasource-model.js`、`data/` 快照、`scripts/lib/aitable_schemas.js`、`tools/aitable_business_schema.json`）
> 目的：回答三个问题——**现在有哪些数据、哪些该变成结构化表、怎么管住它们**。
> 约束：本文只描述结构与口径，不落任何真实客户名、金额与消息正文。

---

## 0. 结论先行

1. **现状是「快照导向」，不是「数仓导向」。** 工作台的主链路是：外部源 → 采集脚本/常驻桥 → `data/*.js|json` 物化快照 → 页面直接读全局变量。它解决的是「页面打开就有数据」，不是「跨期可分析」。
2. **不要把所有数据表化。** 56 个数据源里，真正值得进结构化表的只有 **客户/商机/群/待办/工作记录/OKR/案例** 这几类有稳定业务键、需要跨期比较、且有多个消费方的数据；AI 输出、运行状态、凭据、消息正文都不该进表。
3. **表化的正确姿势是「旁路派生」，不是「替换快照」。** 快照继续作为应用层物化视图；新增一层本地结构化库（SQLite/DuckDB），由快照派生。这样页面、MCP、分身三条消费链都不用改。
4. **治理的最小闭环是六件事**：唯一注册表（目录）、数据契约（schema + 语义 + 分级 + SLA）、质量规则（七类校验）、血缘（source → 表 → 消费方）、权限分级（L1/L2/L3）、变更与事故流程。缺任何一件，表化只会把混乱从 JSON 搬到 SQL。
5. **现有 AI 表格影子层不是主库。** `Open Workbench 数据` base 的定位是「协作视图 / 对外可见缓冲」，主库应留在本地；否则等于把客户主数据和经营指标托管到一个没有事务、没有版本、没有回滚的表格里。
6. **目录计数已收口**：以 `assets/models/datasource-model.js` 为唯一事实源，实测 **56 源 / 24 组 / 30 能力 / 8 通道**；README、架构文档与本文统一采用该口径，并由 `npm run lint:counts` 在 CI 中防漂移。

---

## 1. 现状盘点口径

### 1.1 数据链路四段

```
外部系统               采集层                    物化层                 消费层
─────────            ─────────                ─────────              ─────────
鲲鹏/CRD/钉钉    →   scripts/lib/*.js      →   data/*.js   (GLOBAL)  →  页面 <script src>
Aone/OSS/本机        scripts/bridge.js         data/*.json (原始)       /mcp/service (只读)
百炼/Obsidian        launchd + supervisor      data/*.state.json        sa-ontology (stdio MCP)
                     refresh 分组调度          data/*-status.js         数字分身（规划中）
```

关键事实：

- 页面**不轮询 API**，只读快照；刷新由 `npm run refresh` 或常驻桥按组触发。
- 快照写入是**原子替换**，失败时保留上一版并打 `status/degraded/note`。
- 每个快照带 `_fetchedAt`、`_owner`（或 `fetchedAt`、`generatedAt`），这是现有的事实上的血缘字段。

### 1.2 规模与分布

| 维度 | 实测值 | 说明 |
|---|---|---|
| 刷新组 | **24** | `data/cust/custusage/custfiles/leads/ainews/relations/ppl/okr/presales/ops/dingtalk/todo/wechat/worklog/cases/industry/qwc/campaign/aitable/crs/team/ledger/ontology` |
| 数据源条目 | **56** | 注册在 `datasource-model.js` 的 `sources` |
| 快照文件 | **43 个 `.js` + 44 个 `.json`** | 含 `.example` 模板与 `.state.json` 状态文件 |
| 采集通道 | **8** | `cookie`(9) / `aitable`(8) / `dws`(9) / `local`(18) / `cli`(4) / `probe`(8) / `llm`(2) / `static`(4)；合计 62 条通道归属，5 个源跨多通道 |
| 能力开关 | **30** | `caps` 列表，未配置即隐藏 |
| AI 表格契约 | 8 组 schema + 4 张业务表 | `scripts/lib/aitable_schemas.js`、`tools/aitable_business_schema.json` |

### 1.3 文件命名约定（现有事实，建议固化）

| 后缀 | 含义 | 是否进结构化库 |
|---|---|---|
| `*.js` | 浏览器全局变量，`window.__XXX__ = {...}` | 是（作为源） |
| `*.json` | 同内容原始 JSON，供脚本/MCP 读 | 是（作为源） |
| `*.state.json` | 采集游标、去重集、锁、水位 | 否（运行态） |
| `*-status.js` | 轻量状态（如 `leads-status`、`worklog-status`） | 否（派生自状态） |
| `*.example` | 模板 | 否 |
| `ledger/YYYY-MM-DD.jsonl` | 追加型触发账本 | 是（事件表） |
| `live-cache/` | 上游实时查询缓存 | 否（缓存） |

### 1.4 已修正的目录漂移

| 位置 | 原声明 | 实际 | 处置 |
|---|---|---|---|
| README 快照章节 | 「九刷新组」 | 24 组 | 已改为实测口径，并由 `scripts/lint/check-counts.js` 校验 |
| `datasource-model.js` 注释 | 「十二组」 | 24 组 | 已更新注释，同上 |
| README 数据源说明 | 「40+ 源」 | 56 条 | 已改为实测口径，同上 |
| 快照表 | 未收录 `campaign`、`ontology`、`ledger`、`worklog-live` 等 | 已产出 | 补全或改为生成 |

> 治理含义：**任何手写的清单都会过期**。目录必须从代码注册表生成，文档只做解读。

---

## 2. 目标数据分层

在现有「快照」之上补五层，旁路两层。不要推翻现有链路。

| 层 | 前缀 | 内容 | 载体建议 |
|---|---|---|---|
| 原始层 | `ods_` | 每次采集的原始载荷 + 哈希 + 状态 | 本地表 / 压缩文件 |
| 明细层 | `dwd_` / `fact_` | 规范化后的事实，一条业务事件一行 | 本地 SQLite/DuckDB |
| 维度层 | `dim_` | 客户、员工、群、产品、阶段等缓慢变化维 | 同上 |
| 汇总层 | `ads_` | 日/周/月指标，供看板与分身直接读 | 同上 |
| 服务层 | （快照） | 现有 `data/*.js|json`，应用物化视图 | 保持不变 |
| AI 输出层 | `ai_` | 摘要、分类、判定，带输入引用与模型版本 | 本地表，不存正文 |
| 配置元数据层 | `cfg_` | 源注册、刷新组、能力开关、TTL、页面可见性 | 由代码生成 |
| 运行状态层 | `ops_` | 刷新运行、健康检查、漂移、事故 | 本地表 |
| 凭据层 | — | `~/.open-workbench/credentials.enc` | 维持加密库，永不入库 |

分层的判断标准只有一句：**这一层能不能被别的消费者复用**。只能被一个页面用的，留在快照即可。

---

## 3. 完整数据清单

按业务域组织。`敏感级` 沿用分身需求的三级定义：L1 可对客、L2 内部受控、L3 个人私有。

### 3.1 客户与商机域

| 数据集 | 源 / 通道 | 快照 | 组 / 节奏 | 粒度与主键 | 快照样本量 | 消费方 | 敏感级 | 表化 |
|---|---|---|---|---|---|---|---|---|
| 我的客户池 | 鲲鹏 devata / cookie | `cust_profiles.js` → `__CUST_POOL__` | cust / 36h | 客户 × 当前归属，键 `ecid` | 40 | lifecycle、cockpit、分身 | L2 | **必表** |
| 客户画像 | 鲲鹏 ECID + 企典 / cookie | `cust_profiles.js` → `__CUST_PROFILES__` | cust / 36h | 客户，键 `ecid` | 40 | lifecycle、cases、分身 | L2 | **必表**（宽表 + 变更历史） |
| 客户标识映射 | 本地 `tools/cust_map.json` + 采集推导 | `cust_profiles.js`、`entity_alias.js` | cust | 标识，键 `(type,value)` | — | 全站 | L2 | **必表** |
| 商务项目 PPL | 鲲鹏 opportunity / cookie | `ppl.js` → `__PPL__` | ppl / 12h | 项目，键 `projectId` | 212 | lifecycle、cockpit、分身 | L2 | **必表**（SCD2） |
| 客户经营快照 | 鲲鹏 / DataMate | 影子表 `customerMetrics` | — | 客户 × 日期 | — | 经营看板 | L2 | **必表** |
| 客户台账（团队 + 员工维度） | 钉钉电子表格 / dws | `customer_ledger.js|json` | ledger / 12h | 台账条目，键 `id` | 215 | 客户运营、团队 | L2 | **必表** |
| 客户云资源用量（七大件） | FBI 616045 明细 / cookie | `cust_usage.js|json` + inbox `cust_usage_cache.json`（history 保留 130 天） | custusage / 24h | 客户 × 数据日，键 `cid`；周 / 月 / 季度环比分别对比 7 / 30 / 90 天前同数据日，缺基数不推算；行带逐期趋势序列 | 52 | lifecycle（云资源用量 / 资源台账） | L2 | 可表（按客户 × 日期日快照）；达阈值下降经消息中心逐户提醒（id 含数据日，幂等） |
| 客户文件清单 | 钉钉 AI 表格 / aitable | `cust_files.js|json` | custfiles / 24h | 文件，键 `(客户,文件名)` | — | lifecycle | L2 | 可表 |
| 客户组织关系 | 本地/采集 | `cust_org.json` | cust | 客户 × 组织节点 | — | lifecycle | L2 | 可表 |
| 战役盘面分层 | 人工 `tools/campaign.json` | `campaign.js` → `__CAMPAIGN__` | campaign / 12h | 分层定义 + 关注项 | 4 层 / 6 关注 | cockpit、strategy | L2 | 可表（配置表） |

### 3.2 组织与人域

| 数据集 | 源 / 通道 | 快照 | 组 / 节奏 | 粒度与主键 | 样本量 | 消费方 | 敏感级 | 表化 |
|---|---|---|---|---|---|---|---|---|
| 协作关系表 | 钉钉 AI 表格 / aitable | `relations.js|json` | relations / 24h | 人，键 `姓名/花名` | 90 | 客户运营、分身路由 | L2 | **必表** |
| 团队成员与日报 | 钉钉日志 / dws | `team.js|json` | team / 12h | 人 × 报告，键 `reportId` | 16 人 / 80 报 | team、cockpit | L3 | **必表**（报告正文不入库） |
| 身份解析 | OA / cookie | `~/.open-workbench/users/<工号>/profile.json` | 按需 | 员工，键 `工号` | 1 | 全站 | L2 | 可表（仅本人） |
| 组织架构 | 钉钉通讯录 / dws | `cust_org.json` 等 | 按需 | 部门，键 `deptId` | — | 团队视图 | L2 | 可表 |

### 3.3 沟通与协作域

| 数据集 | 源 / 通道 | 快照 | 组 / 节奏 | 粒度与主键 | 样本量 | 消费方 | 敏感级 | 表化 |
|---|---|---|---|---|---|---|---|---|
| 群目录 | 钉钉 / dws | `dingtalk.js` `groups` | dingtalk / 3h | 群，键 `openConversationId` | 781 | 客户运营、分身入驻 | L2 | **必表** |
| 会话台账 | 钉钉 / dws | `dingtalk.js` `conversations` | dingtalk / 3h | 会话，键 `openConversationId` | 369 | cockpit、分身 | L3 | **必表**（仅元数据） |
| 会话统计 | 同上 | `dingtalk.js` `stats` | dingtalk / 3h | 会话 × 窗口 | — | cockpit | L3 | 汇总表 |
| 待办候选 | 钉钉 + 本地规则 | `dingtalk.js` `todos` | dingtalk / 3h | 消息，键 `convId+time+sender` | 60 | todo、cockpit | L3 | **必表** |
| 钉钉任务 | 钉钉待办 / dws | `dingtalk.js` `tasks` | dingtalk / 3h | 任务，键 `taskId` | 5 | todo | L3 | **必表** |
| 实时待办 | 钉钉事件长连接 | `dingtalk-todos.js|json` | 实时 | 事件，键消息 ID | — | todo | L3 | **必表** |
| 当日活跃会话 | 钉钉 / dws | `dingtalk-today.js|json` | 增量轮询 | 会话 × 日 | — | cockpit | L3 | 可表 |
| 日历日程 | 钉钉日历 / dws | `dingtalk.js` `calendarEvents` | dingtalk / 3h | 事件，键 `eventId` | 7 | cockpit、分身 | L3 | **必表** |
| 日志/日报事件 | 钉钉日志 / dws | `dingtalk.js` `reportEvents` | dingtalk / 3h | 报告，键 `reportId` | 14 | team、report | L3 | **必表**（摘要 ≤120 字） |
| 统一待办中心 | 多源聚合 / local | `todo.js|json` | todo / 2h | 待办，键 `id` | 21 | cockpit、todo 页 | L3 | **必表** |
| 工作记录（历史） | 钉钉 AI 表格 / aitable | `worklog.js|json` | worklog / 6h | 工作项，键 `recordId/sourceKey` | 876 | lifecycle、分身、日报 | L2 | **必表** |
| 本地 LIVE 采集 | 本机会话库 / local | `worklog-live.js|json` | 桥常驻 | 会话片段，键 `key` | 54 | 工作记录 | L3 | 可表（仅标题/标签） |
| 对话建议候选 | 本机生成 | `reply-candidates.json` | 按需 | 候选，键 `candidateId` | — | 建议回复 | L3 | 不表（正文内存） |
| 微信只读数据 | 本地解密库 / local | `wechat.js|json` | wechat / 6h | 会话/联系人元数据 | — | 本体、分身素材 | L3 | 不表（仅元数据/索引） |

### 3.4 知识资产域

| 数据集 | 源 / 通道 | 快照 | 组 / 节奏 | 粒度与主键 | 样本量 | 消费方 | 敏感级 | 表化 |
|---|---|---|---|---|---|---|---|---|
| 案例库 | Code + OSS + 本机 / cli,local | `cases.js|json` | cases / 72h | 案例，键 `id/key` | 75 | cases、分身 | L1/L2 | **必表** |
| 案例视频挂载 | 本机 + 桥 | `cases.js` `videos` | cases / 72h | 视频，键 token | 6 | cases | L1/L2 | 可表 |
| 行业内容 | 本机/外部 / local | `industry.js|json` | industry / 72h | 条目，键 `id` | — | cases 行业 tab | L1/L2 | 可表 |
| 千问办公案例 | 表格 + 素材树 / local | `qwc.js|json` | qwc / 72h | 案例，键 `id` | — | cases qwc tab | L1/L2 | 可表 |
| 知识库索引 | 四源适配 / local | 无快照（在线检索） | kb / 按需 | 文档块，键 `source+docId+chunk` | — | ask、分身 | L1/L2/L3 | 可选（向量索引） |
| 个人本体图 | 钉钉+微信构建 / local | `ontology_graph.json`、`ontology.js` | ontology / 24h | 实体 + 关系 | — | ontology 页、sa-ontology MCP、分身 | L2/L3 | **必表**（图结构另存） |
| 本体编辑与审计 | 人工编辑 | `ontology_edits.json`、`ontology_audit.jsonl`、`ontology_timeline.json` | 实时 | 变更事件 | — | ontology | L3 | **必表**（审计） |

### 3.5 目标与经营域

| 数据集 | 源 / 通道 | 快照 | 组 / 节奏 | 粒度与主键 | 样本量 | 消费方 | 敏感级 | 表化 |
|---|---|---|---|---|---|---|---|---|
| OKR 目标与 KR | CRD / cookie | `okr.js|json` | okr / 24h | Objective + KR + 进展 | 5 目标 | okr 页、cockpit、分身（内部） | L3 | **必表** |
| OKR 周期 | CRD | `okr.json` `periodsFY` | okr / 24h | 周期，键 `id` | 10 | okr | L2 | **必表**（维度） |
| OKR AI 建议 | LLM / llm | `okr_suggest.js|json` | 显式触发 | 建议，键 `objectiveId` | — | okr | L3 | 不表（保留最近一次） |
| Agent&MaaS 日报 | 钉钉 AI 表格 / aitable | `aitable_daily.js` | aitable / 1h | 数据类别 × 板块 × 日期 | trend 4 / 明细 10+ | cockpit、strategy | L2 | **必表**（长表） |
| CRS 资源报备 | 宿主 MCP / cookie | `crs_reports.js` | crs / 12h | 报备计划，键 `demandPlanId` | 8 | cockpit、crs | L2 | **必表** |
| 群运营概要 | 群消息 + LLM / dws,llm | `ops.js` | ops / 12h | 群 × 窗口 | 20 群 | 客户运营 | L2 | 可表（仅结论） |
| 战略方向 | 人工 | `strategy.js` | 手动 | 条目 | — | cockpit、strategy | L2 | 不表（文档） |
| 经营指标口径 | 人工 `tools/campaign.json` | `campaign.js` | campaign / 12h | 指标定义 | — | cockpit | L2 | 配置表 |

### 3.6 拓新与市场域

| 数据集 | 源 / 通道 | 快照 | 组 / 节奏 | 粒度与主键 | 样本量 | 消费方 | 敏感级 | 表化 |
|---|---|---|---|---|---|---|---|---|
| 拓新企业清单 | 钉钉 AI 表格 / aitable | `leads.js|json` | leads / 12h | 企业，键 `ecid` 或 `id` | 112 | leads、分身 | L2 | **必表** |
| 拓新信号新闻 | 钉钉 AI 表格 / aitable | `ai-news.js|json` | ainews / 6h | 新闻，键 `id` | 400 | leads、cockpit | L1/L2 | **必表** |
| 新闻 AI 分类 | LLM / llm | 写入 `ai-news` 字段 | ainews / 6h | 新闻 × 标签 | — | leads | L2 | 随主表 |

### 3.7 平台运行域

| 数据集 | 源 / 通道 | 快照 | 组 / 节奏 | 粒度 | 消费方 | 敏感级 | 表化 |
|---|---|---|---|---|---|---|---|
| 系统健康总览 | probe / probe | `data.js|json` | data / 30min | 探针 × 时间点 | 首页、health | L2 | 可表（趋势） |
| 三类健康 | CLI/MCP/Cookie / probe | `health.js|json` | data | 检查项 × 时间点 | health | L2 | 可表 |
| 登录态 | 本地探测 / probe | `sysstatus.js|json` | data | 平台 × 时间点 | 全站 | L3 | 可表 |
| Chrome 标签页 | 本机 / local | `data.js` `chromeTabs` | data | 标签页 | 首页 | L3 | 不表 |
| Aone 代码库 | Aone / cli | `data.js` `aoneRepos` | data | 仓库 | 首页、presales | L2 | 可表 |
| Daemon 状态 | QoderWake / local | `data.js` `daemons` | data | 实例 × 时间点 | 数字员工 | L2 | 可表 |
| 端点探活 | probe | `presales.js` `endpoints` | presales / 6h | 端点 × 时间点 | presales | L2 | 可表 |
| 触发账本 | 桥 / local | `ledger/YYYY-MM-DD.jsonl` | 实时 | 事件 | 审计 | L2 | **必表** |
| 刷新运行记录 | 桥 | 无持久快照 | — | 运行 | 运维 | L2 | **必表**（新增） |

### 3.8 配置与凭据域

| 数据集 | 位置 | 形态 | 敏感级 | 表化 |
|---|---|---|---|---|
| 源与刷新组注册表 | `assets/models/datasource-model.js` | 代码常量 | L2 | 生成 `cfg_source` / `cfg_group` |
| 能力开关 | `data/_caps.js`、`__SA_CAPS__` | 生成 | L2 | `cfg_cap` |
| 页面可见性 | `_site.js`、plugin 层 | 生成 | L2 | `cfg_page` |
| 客户短名映射 | `tools/cust_map.json` | JSON | L2 | 进 `dim_customer_alias` |
| 钉钉关注配置 | `tools/dingtalk_watch.json` | JSON | L2 | `cfg_watch` |
| 生命周期编排 | `tools/lifecycle.json` | JSON | L2 | `cfg_lifecycle` |
| 战役口径 | `tools/campaign.json` | JSON | L2 | `cfg_metric` |
| AI 表格 schema | `aitable_schemas.js` / `business_schema.json` | 代码 | L2 | 契约源 |
| 运行期配置 | `~/.open-workbench/config.json` | JSON 0600 | L3 | 不入库 |
| 加密凭据库 | `~/.open-workbench/credentials.enc` | AES-256-GCM | L3 | **永不入库** |

### 3.9 分身与治理域（本期新增，需求见 `docs/business/twin-management-requirements.md`）

| 数据集 | 粒度 | 键 | 敏感级 | 说明 |
|---|---|---|---|---|
| `twin` 分身 | 一个分身 | `twinId` | L2 | 名称、人格、状态 |
| `twin_version` 分身版本 | 版本 | `twinId + version` | L2 | 不可变，发布/回滚 |
| `context_pack` 上下文包 | 目录 | `packId + version` | L2 | 可挂载条目集合 |
| `binding` 入驻绑定 | 分身 × 群 × 渠道 | `bindingId` | L2 | 含授权档位、挂载子集 |
| `qa_event` 问答事件 | 一问一答 | `eventId` | L3 | 不存客户消息正文，存引用 |
| `answer_citation` 引用 | 答案 × 来源 | `eventId + rank` | L2 | 回答可追溯 |
| `audit_event` 审计 | 动作 | `auditId` | L2 | 接管、放行、改档、退群 |

---

## 4. 结构化表判定

### 4.1 判定标准（六条，满足 ≥3 条才建议表化）

1. 有**稳定业务键**（不是「标题 + 时间」拼出来的伪键）。
2. 需要**跨期比较或聚合**（趋势、环比、留存、积压）。
3. 有**多个消费方**（页面 + MCP + 分身 + 报表）。
4. 会被**回写或需要审计**（人工修改、状态流转）。
5. 有**明确的敏感级与保留要求**。
6. 数据量**会持续增长**（不是一次性清单）。

### 4.2 判定结果

| 结论 | 数据集 |
|---|---|
| **必表（14 类）** | 客户池、客户画像、客户标识映射、商务项目、客户经营快照、客户台账、协作关系、群目录、会话台账、待办、日历、工作记录、案例、OKR、拓新企业、新闻、CRS 报备、本体、审计 |
| **可表（10 类）** | 客户文件、客户组织、团队成员/日报、身份、当日活跃会话、案例视频、行业内容、千问办公案例、经营指标口径、健康趋势 |
| **不表（8 类）** | 消息正文、知识库原文、OKR AI 建议、对话建议候选、微信原始数据、Chrome 标签页、运行期配置、加密凭据 |

> 注意：「不表」不等于「不管」。它们仍要进目录、定分级、定保留期，只是不进结构化表。

---

## 5. 目标表设计

### 5.1 命名与键规范

- 前缀：`ods_` 原始、`dim_` 维度、`fact_` 事实、`ads_` 汇总、`ai_` 输出、`cfg_` 配置、`ops_` 运行。
- 表名：小写下划线，单数，域前缀可选（`fact_customer_metric_daily`）。
- 主键：`<entity>_sk` 代理键（自增或哈希）+ `<business_key>` 业务键，二者都建唯一约束。
- 时间：统一 UTC 存储，展示层转本地；日期分区字段 `dt`（`YYYY-MM-DD`）。
- 金额：统一 `DECIMAL`，字段后缀 `_cny`；比率用 0–1 小数，后缀 `_pct`。
- 布尔：`is_` / `has_` 前缀，不用 0/1 裸值。
- 枚举：落中文 `*_desc` + 英文/代码 `*_code` 双列，避免口径漂移。

### 5.2 维度表

| 表 | 粒度 | 主键 | 关键字段 | 更新方式 |
|---|---|---|---|---|
| `dim_customer` | 客户 | `customer_sk` / `customer_key` | 名称、ECID、CID、工商全称、行业、区域、层级、价值分、GC、业务标签、来源、生效期 | SCD2（`valid_from/valid_to/is_current`） |
| `dim_customer_alias` | 客户标识 | `(alias_type, alias_value)` | customer_key、别名类型（ECID/CID/全称/短名/历史）、来源、是否有效 | 追加 + 失效标记 |
| `dim_employee` | 员工 | `employee_sk` / `emp_id` | 姓名、花名、部门、角色、内外、负责领域 | SCD2 |
| `dim_group` | 群 | `group_sk` / `conversation_id` | 群名、客户键、成员数、我的角色、创建时间、活跃窗口 | SCD2 |
| `dim_product` | 产品线 | `product_sk` / `product_code` | 产品名、代际（MaaS/Agent/Qoder/千问办公） | 手工维护 |
| `dim_stage` | 阶段 | `stage_sk` / `stage_code` | 生命周期环节、阶段中文、排序 | 手工维护 |
| `dim_org` | 组织 | `org_sk` / `dept_id` | 部门名、上级、层级 | SCD2 |
| `dim_date` | 日期 | `dt` | 年、季、月、周、财年、工作日 | 预生成 |

### 5.3 事实表

| 表 | 粒度 | 主键 | 关键字段 | 分区 / 保留 |
|---|---|---|---|---|
| `fact_customer_metric_daily` | 客户 × 日 | `(customer_key, dt)` | 上月 GAAP、日 GAAP、日环比、GC、标签、区域、来源、sync_run_id | 日分区；3 年 |
| `fact_opportunity_snapshot` | 项目 × 快照日 | `(project_id, dt)` | 阶段、阶段中文、金额、类别、赢率、预计 GAAP 日、负责人、是否池内 | 日分区；SCD2；3 年 |
| `fact_okr_objective` | 目标 × 周期 | `(objective_id, period_id)` | 类型、权重、状态、标题、进度、对齐数、脱敏标记 | 周期分区；3 年 |
| `fact_okr_kr` | KR × 周期 | `(kr_id, period_id)` | 所属目标、权重、进度、状态 | 同上 |
| `fact_okr_progress` | 进展 × 周期 | `(objective_id, period_id, seq)` | 进度值、记录时间、来源 | 同上 |
| `fact_group_activity_daily` | 群 × 日 | `(conversation_id, dt)` | 消息数、未回复数、未回复条数、@我数、最后发言人、最近消息时间 | 日分区；2 年 |
| `fact_conversation_daily` | 会话 × 日 | `(conversation_id, dt)` | 未读、消息数、标签、关联客户、BTE、推断标记 | 日分区；1 年 |
| `fact_todo` | 待办 | `todo_id` | 来源、渠道、标题、客户、截止、优先级、@我、状态、指纹 | 2 年 |
| `fact_task` | 任务 | `task_id` | 标题、截止、优先级、客户、状态 | 2 年 |
| `fact_calendar_event` | 日程 | `event_id` | 标题、开始/结束、全天、客户 | 2 年 |
| `fact_report_event` | 日志/日报 | `report_id` | 发送人、部门、模板、标题、时间、摘要长度、客户 | 2 年 |
| `fact_worklog` | 工作项 | `record_id`（+`source_key`） | 日期、标题、客户、原始分类、主题、环节、置信度、重复模式、来源渠道、状态、交付物 | 3 年 |
| `fact_lead` | 企业 | `ecid` | 名称、全称、官网、省/市、赛道、合作要点、信号时间、优先级、销售关联、MaaS/Qoder/千问/Agent 等级 | 2 年 |
| `fact_ai_news` | 新闻 | `news_id` | 标题、摘要、来源、发布时间、地区、公司、处理状态、方向、标签 | 1 年 |
| `fact_case` | 案例 | `case_id` | 标题、描述、类型、客户、可见范围、来源、页数、对客标记 | 不过期（版本化） |
| `fact_crs_plan` | 报备计划 | `demand_plan_id` | 客户、模型、资源类型、地域、限流、配额、审批状态、交付状态 | 2 年 |
| `fact_team_report` | 人 × 报告 | `report_id` | 发送人、部门、模板、标题、章节数、字数 | 2 年 |
| `fact_customer_ledger_item` | 台账条目 | `item_id` | 客户、标题、负责人、状态、首次出现、最近进展、停滞天数、报价、跨负责人 | 3 年 |
| `fact_ops_summary` | 群 × 窗口 | `(conversation_id, window_start)` | 消息数、最后活跃、AI 概要、机会、风险、待办数 | 1 年 |
| `fact_source_check` | 源 × 时间 | `(source_id, checked_at)` | 状态、HTTP、延迟、错误类型 | 90 天 |

### 5.4 原始与运行表

| 表 | 作用 | 关键字段 |
|---|---|---|
| `ods_snapshot` | 每次采集原始载荷 | `source_id, group_id, fetched_at, payload_json, sha256, status, degraded, note, sync_run_id` |
| `ods_message_meta` | 消息元数据（**不含正文**） | `conversation_id, msg_id_hash, sender_hash, at, kind, has_mention, len_bucket` |
| `ops_refresh_run` | 刷新运行 | `run_id, group_id, started_at, ended_at, ok, items, error_code, trigger` |
| `ops_health_check` | 健康检查 | `check_id, kind(cli/mcp/cookie), target, ok, latency_ms, checked_at` |
| `ops_schema_drift` | 模式漂移 | `source_id, field, change_type(add/remove/type), first_seen, sample_hash` |
| `ops_incident` | 事故 | `incident_id, kind, severity, started_at, resolved_at, root_cause, action` |
| `ledger_event` | 触发账本 | `event_id, at, kind, actor, target, payload_hash` |

### 5.5 AI 输出表

| 表 | 作用 | 约束 |
|---|---|---|
| `ai_summary` | 群/文档/案例摘要 | 存 `input_ref`（快照或文档 ID）、`model`、`prompt_version`、`output`、`created_at`；**不存输入正文** |
| `ai_classification` | 工作记录分类、新闻分类、待办判定 | 同上；保留置信度与规则版本 |
| `ai_suggestion` | OKR 建议、回复候选 | 只保留最近 N 版；正文不落 `data/` |
| `ai_eval` | 评测结果（分身需求用） | `twin_version, case_id, score, reviewer, at` |

### 5.6 分身表（与需求文档对齐）

| 表 | 主键 | 关键字段 |
|---|---|---|
| `twin` | `twin_id` | 名称、描述、状态、owner、当前版本 |
| `twin_version` | `(twin_id, version)` | 人格、口径、工具集、模型、创建人、创建时间、发布状态 |
| `context_pack` | `(pack_id, version)` | 名称、描述、条目数、敏感级上限 |
| `context_item` | `(pack_id, version, item_id)` | 类型（本体/知识/案例/群/文件）、引用、敏感级、是否可变 |
| `binding` | `binding_id` | twin_id、twin_version、conversation_id、渠道、授权档（草稿/自动）、挂载子集、生效期 |
| `session_map` | `binding_id` | QCA agent_id、environment_id、session_id、事件游标 |
| `qa_event` | `event_id` | binding_id、问题引用、答案引用、模式（草稿/自动/接管）、耗时、状态 |
| `answer_citation` | `(event_id, rank)` | 来源类型、来源 ID、片段哈希、是否命中 L1 |
| `audit_event` | `audit_id` | 动作、操作人、对象、前后值哈希、时间 |

> 分身的 `context_item` 只存**引用**，不复制数据；运行时按引用去取，权限在取数时校验。这是第 2 轮讨论的结论：**能力声明 ⊇ 部署授权 ⊇ 实际上下文**。

---

## 6. 不表化的数据及理由

| 数据 | 理由 | 正确做法 |
|---|---|---|
| 钉钉/微信消息正文 | 合规与隐私红线；正文只在内存流转 | 只存元数据、摘要、计数；引用用哈希 |
| 知识库文档原文 | 四源异构、更新频繁、体积大 | 保留在源系统；本地只建索引与引用 |
| 凭据 | 泄露即事故 | 维持 `credctl` AES-256-GCM，永不入库 |
| `.state.json` 游标/去重集 | 高频写、无分析价值 | 保留文件；仅在需要排障时采样 |
| Chrome 标签页、探针瞬时值 | 无跨期价值 | 只保留趋势聚合 |
| OKR AI 建议、回复候选 | 一次性生成，正文敏感 | 只保留最近一版 + 评测结论 |
| 运行期配置 | 本机私有 | 不入库，只做只读快照 |

---

## 7. 数据治理

### 7.1 角色与责任

| 角色 | 职责 | 本仓对应 |
|---|---|---|
| 数据 Owner | 定口径、批变更、对数据正确性负责 | 各业务域负责人（客户/商机/团队/知识） |
| 数据 Steward | 维护契约、质量规则、目录 | 工作台维护者 |
| 平台 Owner | 采集、调度、存储、权限 | 桥与脚本维护者 |
| 消费方 | 按契约使用，不私改口径 | 页面、MCP、分身 |

单人维护时角色可兼任，但**变更必须留痕**，不能既是提案人又是唯一审批人还不记录。

### 7.2 唯一注册表（目录）

- `assets/models/datasource-model.js` 是**唯一事实源**：源、通道、刷新组、快照路径、全局变量、页面、能力开关、TTL 都在这里。
- 由它生成：`docs/data-catalog.md`（人读）、`cfg_source`/`cfg_group`/`cfg_cap`（机读）、页面「数据来源」区块。
- 禁止在 README 手写组数、源数；改为生成时注入。
- 新增数据源必须同时补：`sources` 条目、`caps`（如需要）、`FRESH_TTL`、快照文件名、消费页面、敏感级、保留期。

### 7.3 数据契约

每个数据集一份契约，最小字段：

```
id, name, domain, owner, steward
grain, business_key, surrogate_key
schema_version, fields[{name,type,required,semantic,sensitivity}]
source{channel, endpoint, auth}, snapshot{path, globals}
refresh{group, ttl_warn, ttl_hard}
sla{freshness, availability, completeness}
quality_rules[]
retention{days, archive}
lineage{upstream[], downstream[]}
```

契约放 `config/contracts/<dataset>.yaml`（建议），由 CI/刷新脚本校验快照是否符合 schema。

### 7.4 命名与主键

- 客户主键统一 `customer_key`，ECID/CID/全称/短名全部进 `dim_customer_alias`。
- 群主键统一 `openConversationId`，不要用群名。
- 人主键统一 `emp_id`（工号），花名只作展示。
- 消息只有 `msg_id_hash`，不存原始 ID（与 `dttask` 现有口径一致）。
- 时间一律带时区或显式 UTC；日期分区用 `dt`，不用「今天」这类相对值。

### 7.5 血缘

每个事实行必须能回答「这条数据从哪来、什么时候来、经过谁」：

| 字段 | 来源 |
|---|---|
| `source_id` / `group_id` | 注册表 |
| `sync_run_id` | 刷新运行 |
| `fetched_at` | 快照 `_fetchedAt` |
| `snapshot_hash` | `ods_snapshot.sha256` |
| `transform_version` | 派生脚本版本 |

消费侧反向登记：`lineage.downstream` 记录页面、MCP 工具、分身绑定。删除一个字段前先查下游。

### 7.6 新鲜度 SLA

复用现有 `FRESH_TTL` 三档（warn / hard / auto），补一张对外 SLA 表：

| 域 | warn | hard | 超时行为 |
|---|---|---|---|
| 客户/商机 | 36h / 12h | 60h / 24h | 页面打「数据可能过期」，分身禁用该源 |
| 钉钉/待办 | 3h / 2h | 8h / 6h | 降级为只读，不生成新建议 |
| 工作记录 | 6h | 24h | 保留上一版，标注 |
| 案例/知识 | 72h | 120h | 只读，不阻断 |
| 本体 | 24h | 48h | 分身上下文降级为 L1 |

规则：**超 hard 不得自动对外发送**（分身草稿也标红），这是现有 `status/degraded` 机制的延伸。

### 7.7 质量规则（七类）

| 类型 | 检查 | 示例 |
|---|---|---|
| 唯一性 | 业务键不重复 | 同一 `ecid` 不得出现两行当前归属 |
| 完整性 | 必填非空率 | `customer_key` 非空 ≥ 99.5% |
| 有效性 | 枚举/格式/范围 | 阶段必须在 `dim_stage`；金额 > 0 |
| 一致性 | 跨表对账 | `fact_opportunity.customer_key` 必须存在于 `dim_customer` |
| 参照完整性 | 外键存在 | 群的 `customer_key` 可空但不得指向已删除客户 |
| 量级异常 | 环比阈值 | 行数较昨日下降 > 50% 触发告警（历史「腰斩」事故） |
| 模式漂移 | 字段集合变化 | 新增/缺失/类型变化写入 `ops_schema_drift` |

执行：刷新后跑校验，结果写入 `ops_quality_result`；页面顶部只在 hard 失败时提示，避免噪音。

### 7.8 权限与分级

| 级别 | 定义 | 典型数据 | 客户群 | 内部群 | 分身 |
|---|---|---|---|---|---|
| L1 | 可对客公开 | 官网文档、对外案例、公开新闻 | 可用 | 可用 | 可用 |
| L2 | 内部受控 | 客户画像、商机、群台账、工作记录 | 需审核后引用 | 可用 | 按绑定授权 |
| L3 | 个人私有 | OKR、日报、单聊、同事关系、未发布判断、报价成本 | **禁用** | 需 owner 显式开启 | 默认禁用 |

落地三条硬规则：

1. **客户群上下文只允许 L1 + 经审核 L2**，L3 在取数层直接拒绝，不靠提示词约束。
2. **导出即授权**：任何导出、发消息、写 AI 表格都记 `audit_event`。
3. **凭据与正文永不进快照**，维持现有 `docs/architecture.md` 的隐私决策。

### 7.9 保留与删除

| 数据 | 在线保留 | 归档 | 删除触发 |
|---|---|---|---|
| 事实表 | 2–3 年 | 冷存储 | 超期 |
| 原始快照 | 90 天 | 抽样归档 | 超期 |
| AI 输出 | 180 天 | 仅留评测结论 | 超期 |
| 审计 | 3 年 | 不删 | 合规要求 |
| 消息元数据 | 1 年 | 聚合后删除明细 | 超期 |
| 分身问答 | 180 天 | 仅留指标 | 超期或客户解约 |

删除必须可执行：客户解约 → 按 `customer_key` 级联删 `fact_*`、`dim_customer` 失效、`binding` 停用、缓存清除，并留删除审计。

### 7.10 变更管理

| 变更 | 要求 |
|---|---|
| 加字段 | 向后兼容，快照与表同时加，页面可忽略 |
| 改字段语义 | 新字段 + 双写一个周期 + 迁移，禁止原地改 |
| 删字段 | 先查 `lineage.downstream`，公告 + 版本号 + 迁移脚本 |
| 改刷新节奏 | 更新 `FRESH_TTL` 与 SLA 文档，观察一周 |
| 改敏感级 | 必须 owner 审批，同步更新分身绑定权限 |
| AI 表格 schema | 与本地契约同版本；双向同步需单写者 + 幂等键，防环 |

### 7.11 事故响应

| 类型 | 识别 | 处置 |
|---|---|---|
| 口径错 | 指标与源系统对不上 | 冻结相关表与分身自动回复；回溯 `transform_version`；出更正说明 |
| 量级腰斩 | 行数环比骤降 | 先判采集失败还是源变更；保留上一版快照；不覆盖 |
| 串号 | 客户/群错配 | 停用 `dim_customer_alias` 相关映射；按 `sync_run_id` 回滚；人工复核 |
| 泄露 | 正文/凭据出现在快照或日志 | 立即轮换凭据；删除快照；审计导出记录；通知 owner |
| 分身越权 | 客户群引用了 L3 | 停用绑定；回放 `answer_citation`；修 ACL 后灰度恢复 |

### 7.12 审计与元数据

- 借鉴 `ontology_audit.jsonl` 的追加式审计：任何人工修改本体、合并客户、改口径，都写一条不可变记录。
- 审计字段：`at, actor, action, object_type, object_id, before_hash, after_hash, reason`。
- 审计本身不进快照，只进本地库与导出。

---

## 8. 与现有实现的衔接

### 8.1 AI 表格影子层的定位

现状：`Open Workbench 数据` base 下有 8 组 schema（leads/relations/daily/worklog/custfiles/dttask/daily_report/business）与 4 张业务表（customers/customerAliases/customerMetrics/ppl）。

建议定位：

| 用途 | 是否合适 |
|---|---|
| 团队协作、手工补录、移动端查看 | 合适 |
| 对外可见的轻量视图 | 合适（需脱敏） |
| 主数据主库 | **不合适**（无事务、无版本、无回滚、无外键） |
| 指标计算源 | **不合适**（口径易漂移） |
| 分身上下文来源 | 谨慎（需先同步到本地并校验） |

原则：**本地库为主，AI 表格为视图**。同步方向默认「本地 → 表格」；反向只允许白名单字段（如人工补录的备注），并带幂等键。

### 8.2 与 MCP 服务的关系

`/mcp/service` 的 scope（`live/snapshot/kb/report/meta`）已经是事实上的权限层。表化后：

- `snapshot` scope 继续读快照，不破坏现有 20 个工具。
- 新增 `table` scope 读结构化表，用于聚合与趋势。
- 分身走独立凭证，只拿 `kb` + 受限 `table`，不拿 `report` 与写入。

### 8.3 与分身需求的关系

分身不进「全量数据」，只挂载 `context_pack` 的子集。表化让挂载可以按 `customer_key` / `conversation_id` 精确切片，而不是整包快照。这正是第 2 轮讨论的落点。

---

## 9. 分期路线

| 阶段 | 周期 | 交付 | 验收 |
|---|---|---|---|
| P0 目录与契约 | 1 周 | 由注册表生成 `data-catalog.md`；修正 24 组/56 源口径；补 `ops_schema_drift`；6 份核心契约 | 目录与实际一致；漂移检查能报出人为改字段 |
| P1 核心六表 | 2–3 周 | 本地 SQLite/DuckDB；`dim_customer`、`dim_customer_alias`、`fact_customer_metric_daily`、`fact_opportunity_snapshot`、`dim_group`、`fact_worklog` | 与快照逐条对账一致；页面无改动 |
| P2 协作与目标域 | 2–3 周 | 待办、日历、会话日汇总、OKR、案例、拓新；质量看板 | 质量规则命中可解释；超时降级生效 |
| P3 服务与分身 | 2 周 | `table` scope、MCP 新工具、分身上下文按切片挂载 | 客户群只出 L1/L2；引用可追溯 |
| P4 指标层 | 按需 | `ads_*` 日/周/月指标；评估是否上云 | 指标与源系统对账通过 |

原则：**每一期都不改现有页面读取方式**。表化是加法，不是重写。

---

## 10. 验收清单

- [ ] 目录由注册表生成，不再手写组数/源数。
- [ ] 56 个源全部有 owner、敏感级、保留期、SLA。
- [ ] 14 类必表数据集全部有契约与业务键。
- [ ] 七类质量规则至少各有一条可执行校验。
- [ ] 每个事实行可回溯到 `source_id + sync_run_id + fetched_at + snapshot_hash`。
- [ ] 客户群上下文在取数层拒绝 L3（有测试）。
- [ ] 表与快照逐条对账通过，页面零改动。
- [ ] 删除流程可执行并留审计。
- [ ] 事故五类各有一页处置手册。

---

## 11. 待拍板

1. **本地结构化库选型**：SQLite 单文件（简单、够用、易备份）还是 DuckDB（分析快、列存）。建议先 SQLite，P4 再评估。
2. **AI 表格的边界**：是否接受「表格只做视图、不做主库」。若不接受，需要先补事务与版本能力。
3. **消息元数据的保留期**：1 年是否够；是否需要按客户解约立即删除。
4. **分身可挂载的最高敏感级**：客户群是否永久禁 L2 未审核内容，还是允许「审核后 L2」。
5. **契约的存放形式**：YAML 文件 vs 代码常量（建议 YAML，便于非开发者审阅）。
6. **是否引入外部数仓**：当前单机规模不需要；若团队扩到多人共享，再评估。
7. **目录的审批人**：单人维护时谁对「新增数据源」做二次确认。
8. **历史快照的归档位置**：本地冷存 vs OSS；涉及成本与合规。
