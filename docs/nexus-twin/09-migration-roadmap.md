# 09 · 迁移与落地路线

> 目标不是「把两个仓库合并」，而是把三份实现里**已经验证过的能力**沉到一套契约与一套运行时上，然后分阶段替换。本文给出能力映射、冲突裁决、目标仓库结构、分期、验收与指标。

## 1. 现状盘点

### 1.1 `local-nexus`（基座）

已具备且直接继承：

| 能力 | 位置（参考） | 处理 |
|---|---|---|
| 插件生命周期 / worker 隔离 / lockfile | `src/host/` | 原样保留 |
| 权限、数据分级、审批、审计 | `src/` 治理模块 | 原样保留，补 `Binding`/`Twin` 对象 |
| MCP stdio + HTTP、per-agent token | `src/mcp/` | 保留，补 scope → 工具白名单 |
| Context Pack v1 | `src/twin/pipeline.js`、`template.js` | 升级 v2；模块改名 `context/` |
| 蒸馏（draft→reviewed→published） | `src/twin/` | 保留，`twin` → `context` 命名收敛 |
| 签名模板 + 市场 + 撤回级联 | `src/twin/template.js`、`src/catalog/` | 升级模板 v2（加 `toolPolicy`、`harness`、`skills`） |
| outbox（确认、幂等、发送闸） | `src/outbox/` | 保留，接 IM 渲染器与 AI 标识 |
| 多 Agent 路由 | `src/routing/` | 并入 Harness 注册表，保留任务级 token ≤900s |
| runtime 适配器 | `src/runtime/` | 保留，补 `backend` 元数据与能力标签 |
| 企业网关（只出不进） | `src/internal/` | 保留，作为可选出口 |

需要改的：

- `twin` 目录语义拆分：`context/`（证据、结论、包）与 `twin/`（分身版本）；
- Context Pack 从「检索结果包」升级为「带授权、引用、预算、哈希的契约包」；
- 模板从 v1 升 v2，新增 `bindable`、`skills`、`harness`、`limits`，禁止 `send`；
- 路由从「按 agent 名分发」升级为「按能力标签 + 分级 + 配额匹配」。

### 1.2 `im-monitor`（IM 运行面）

已具备且直接继承：

| 能力 | 位置（参考） | 处理 |
|---|---|---|
| AgentRuntime 端口 + 故障转移 | collector `runtime` 包 | 保留：`Execute(ctx, RuntimeRequest, Observer)`、`cloud_first/cloud_only/qodercli_only`、熔断、预算切分 |
| 人格工作区（SOUL/AGENTS/MEMORY/skills） | collector persona | 升级为 `PersonaVersion` + 编译产物；文件格式保持兼容 |
| AgentReport 协议 | collector agent report | 原样保留，落为 `nexus.agent-report/1` |
| IM 采集 → 决策 → 草稿 → 投递 | collector agent loop | 保留链路，状态机对齐 `QA` 与 `outbox` |
| 去重、reconcile、补偿扫描 | collector | 保留；`(channel, message_id)` 唯一约束 |
| 43 个内置技能 | skills/ | 按通用/业务拆包；业务技能移出核心 |
| 记忆与回执（agent_memories） | collector | 归入 Context 的 `timeline`/`preference` 层，保留回执语义 |
| 回复审计（28 字段） | collector | 合并为 `AuditEvent` + `QA` 字段，不保留第二套表 |
| 运行节点长轮询、runtime-lock | collector | 保留，补 enrollment 与签名 bundle |
| 多渠道适配（钉钉/飞书/微信只读） | collector channels | 保留，抽为 `ChannelAdapter` 接口 |

需要剥离的：

- TAM 业务技能、工单、听记、工时、客户画像业务规则；
- 内网 SLS 埋点、KeyCenter、固定 AppKey 读取；
- 与 `agent_group_configs` 绑定的业务默认值（行业话术、KPI）。

### 1.3 `open-workbench`（上下文与策略参考）

只取机制，不取业务：

| 机制 | 处理 |
|---|---|
| 三层收窄（能力 ⊇ 部署 ⊇ 运行时） | 升为不变量 I5，写进 Policy |
| 分级挂载（public/internal/personal/secret） | 升为数据分级与四出口矩阵 |
| 引用校验、口径拦截、demo 别名 | 并入 Guard 链 G1–G8 |
| 本体 + 只读 MCP | 作为 `domain` 层上下文来源之一 |
| 知识库联邦 + RRF | 保留为 Context Pack 检索策略 |
| magpie 适配（模型/配额/用量/切换） | 抽为 `ModelGateway`，控制面调用 |
| 桥安全模型（token、来源校验） | 并入 Control Plane 认证 |
| 脱敏词典 | 并入 SecretBroker 与 renderer |
| 业务页面与内网 CRM/DevOps 数据面 | 不进核心，最多做连接器示例 |

## 2. 冲突裁决

| 冲突 | 现状 | 裁决 |
|---|---|---|
| `twin` 语义 | local-nexus = 结论集合；im-monitor = 人格+群配置；open-workbench = 分身 | 结论集合改名 **Context**；可部署资产叫 **Twin**；群内运行叫 **Binding** |
| 出站发送 | local-nexus outbox、im-monitor reply_logs/投递、open-workbench reply/workflow | 只留 **outbox** 一套；`reply_logs` 仅作查询视图，不再写入 |
| 路由 | local-nexus routing、im-monitor SwitchableRuntimeFactory、magpie 切换 | 路由归 **HarnessRegistry**；magpie 只做 **ModelGateway**；工厂保留为实现细节 |
| 任务/作业 | local-nexus jobs、im-monitor agent_task_executions、magpie jobs | 统一为 **Run**；旧表提供只读迁移视图 |
| 审计 | 三套 audit 表 | 统一为 **AuditEvent**；旧表只读归档 |
| 人格 | im-monitor 人格=DB 行+工作区；open-workbench 三文件 | **PersonaVersion** 以三文件为源，DB 存元数据与哈希 |
| 记忆 | im-monitor agent_memories；local-nexus evidence/conclusion | 记忆是上下文的一种来源；保留「记忆回执」字段，但存储归 Context |
| 群配置 | im-monitor agent_group_configs | 拆为 **Binding**（群×分身×模式）+ **Mount**（挂载子集） |
| 会话 | im-monitor 以群为主键；im-monitor 有 session 概念 | **Session** 以 `binding + thread` 为主键，版本钉住 |
| 技能 | im-monitor 43 个内置目录 | 每个技能 = **SkillPack**（声明、权限、脚本、数据级） |
| 凭据 | im-monitor 每群 Vault；open-workbench credctl | 统一 **SecretBroker**：句柄 + 短路令牌 + 轮换 |
| 配置 | 三套 env / JSON / YAML | 单一 `config.yaml` + 环境变量覆盖 + 密钥只存句柄 |

裁决原则：**保留数据最全、语义最接近不变量的一套实现**；其余实现只保留读取兼容，不双写。

## 3. 目标仓库结构

建议新仓 `nexus-twin`（可先作为 local-nexus 的分支/子包演进）：

```
nexus-twin/
├── package.json
├── config/
│   ├── default.yaml
│   └── schema.json
├── src/
│   ├── host/            # 插件生命周期、worker、lockfile、projection
│   ├── store/           # SQLite (WAL) + 迁移 + 资产文件
│   ├── context/         # evidence / conclusion / distiller / pack / ontology / kb
│   ├── persona/         # 三文件、工作区编译、预设
│   ├── twin/            # TwinVersion、评测门禁、冻结
│   ├── binding/         # Binding、Mount、触发、限流、健康
│   ├── im/              # ingest、trigger、guard、draft、render、send
│   │   └── channels/    # dingtalk / feishu / wechat(read) / webhook
│   ├── harness/         # registry、profile、router、fallback、run
│   ├── gateway/         # ModelGateway（magpie 适配）
│   ├── outbox/          # 确认、幂等、发送闸
│   ├── policy/          # 分级、审批、脱敏、口径、身份
│   ├── audit/           # 事件、查询、报表、导出
│   ├── distribute/      # template v2、签名、市场、安装、撤回
│   ├── node/            # enrollment、heartbeat、bundle、drain
│   ├── mcp/             # 工具面、token、scope
│   ├── api/             # /v1 控制面与运行面
│   └── cli/             # nexus 命令
├── schemas/             # 与 docs/nexus-twin/schemas 同源
├── test/
│   ├── fixtures/        # 合法/非法样例
│   ├── invariants/      # I1–I14
│   └── e2e/             # 黄金链路
└── docs/
```

运行节点可复用 collector 的 Go 可执行（或 Node 薄封装），但其**契约以 `/v1/runtime/*` 为准**，不复用 im-monitor 的 HTTP 路由。

## 4. 分期

### P0 · 契约与骨架（2–3 周）

交付：

- 冻结 8 份 Schema 与 `nexus.*/1` 版本；
- SQLite 迁移框架（从 im-monitor 的「CREATE IF NOT EXISTS + columnExists」升级为版本化迁移，并保留兼容检测）；
- `nexus` CLI 骨架：`init / doctor / context / persona / twin / bind / qa / run / template / node / audit`；
- `ModelGateway` 只读适配：`state/agents/profiles/models/quota/usage`；
- 测试基线：Schema 校验 + 不变量拒绝路径。

退出标准：

- `nexus init` 在空 HOME 可用，生成 `~/.nexus-twin/`；
- 8 份 Schema 均可通过 `ajv` 严格校验；
- 不变量 I1–I14 均有至少一条拒绝测试；
- magpie 只读接口在无 magpie 时优雅降级（`HARNESS_BACKEND_UNAVAILABLE`）。

### P1 · 上下文与人格（3–4 周）

交付：

- 证据接入：session、文件、IM（只读）、MCP；证据不落正文；
- 蒸馏 → 复核 → 发布 → 撤回级联；置信度衰减；
- Context Pack v2：预算、引用、哈希、脱敏、RRF；
- PersonaVersion：三文件 + 工作区编译 + 预设 + 试问；
- MCP 供给：`context.search/fetch/pack`；
- Console：上下文时间线、结论复核、人格编辑。

退出标准：

- 同一结论可由 ≥2 条证据合并，置信度符合公式；
- 撤回一条证据后，依赖结论在下次取数不可见；
- 上下文包可复现（同输入同 hash）；
- 人格试问不触达任何真实渠道。

### P2 · 分身与入驻（4–5 周）

交付：

- TwinVersion 冻结与评测门禁；
- Binding + Mount：能力 → 挂载 → 运行时三层收窄；
- 钉钉入站：验签、去重、归一化、事务写入、触发门；
- Guard G1–G8、AgentReport、草稿状态机；
- outbox：逐条确认、contentHash、幂等键、发送总闸（默认关）；
- 接管/交还、超时升级、失败重试分类；
- 运行节点：长轮询、心跳、结果回传、runtime-lock；
- Harness：注册表、路由、fallback、熔断、模型切换租约。

退出标准（黄金链路 1）：

- 客户群一条 @ 消息 → ≥2s 内 ack → ≤10s 出草稿 → 人工放行 → 发送 → 审计可回放；
- 未确认不可发送；发送闸关闭时一律拦截；
- 两个群并发回答互不串上下文（Session 隔离）；
- 切换模型并发时只有一个持有租约，其余 `HARNESS_SWITCH_LEASE_DENIED`。

### P3 · 分发与节点规模化（3–4 周）

交付：

- Twin Template v2 导出/安装：签名、完整性、收窄、重新分级、冲突处理；
- 本地市场 + 团队产物仓（只交换签名产物）；
- 模板撤回级联：keep / disable；
- SkillPack 安装与撤回；
- 运行节点 enrollment（一次性 token）、bundle 升级、回滚、排空；
- MacMini / ECS 双节点验证；
- 审计报表与合规导出。

退出标准（黄金链路 2）：

- 机器 A 导出模板 → 机器 B 安装 → 授权只能收窄 → 无法获得 `send`；
- 篡改模板任一字段 → 安装失败 `TEMPLATE_INTEGRITY`；
- 撤回模板 → 依赖绑定进入 `disabled`，不删除历史；
- 节点断网 24h 后恢复，消息补偿不重复、不丢失。

### P4 · 候选（不承诺）

- 飞书全量（当前次之）；
- 微信只读正式化；
- 邮件 / webhook 渠道；
- 移动端只读 Console；
- 团队共享上下文（只共享结论，不共享证据正文）。

## 5. 工单拆分建议

P0 至少拆成以下可并行工单：

| 工单 | 产出 | 依赖 |
|---|---|---|
| T-01 Schema 与 fixtures | 8 份 Schema、20 条合法/非法样例 | 无 |
| T-02 迁移框架 | `store/migrate`、版本表、兼容检测 | T-01 |
| T-03 CLI 骨架 | 命令树、配置加载、doctor | T-02 |
| T-04 magpie 只读适配 | `ModelGateway` 读接口、降级 | T-03 |
| T-05 审计与分级基座 | `AuditEvent` 写入、分级校验中间件 | T-02 |
| T-06 不变量测试 | I1–I14 拒绝路径 | T-01、T-05 |

P1/P2 工单在 P0 评审后再拆，避免契约未冻结就并行开发。

## 6. 验收矩阵

| 维度 | 验收项 | 证据 |
|---|---|---|
| 契约 | Schema + 错误码 + 事件类型冻结 | `schemas/`、`test/fixtures` |
| 安全 | `personal/secret` 不出现在模板/市场/模型上下文 | 四出口测试 |
| 授权 | 能力 ⊇ 挂载 ⊇ 运行时 | 越权取数测试 |
| 身份 | 群内消息带 AI 标识 | renderer 快照测试 |
| 发送 | 未确认不可发；总闸默认关 | outbox 测试 |
| 切换 | 租约、回读、漂移检测 | 并发切换测试 |
| 分发 | 签名、完整性、收窄、撤回级联 | 模板链路测试 |
| 节点 | 注册、心跳、升级、回滚、补偿 | 双节点联调 |
| 审计 | 关键动作必记、可回放 | 审计回放脚本 |
| 净版 | 空 HOME、零插件、无内网标识 | CI 容器测试 |

## 7. 指标

上线后按周观察，不追求连接器数量：

| 指标 | 定义 | 目标（首季度） |
|---|---|---|
| 草稿采纳率 | 确认发送 / 生成草稿 | ≥ 55% |
| 拦截率 | 命中口径/敏感/身份拦截 / 生成草稿 | 5%–15%（过低说明门太松） |
| 首响 | 入站 → ack | P95 ≤ 2s |
| 出稿 | 入站 → 草稿 | P95 ≤ 10s |
| 串群 | 跨群上下文污染事件 | 0 |
| 越权 | 运行时取到未授权条目 | 0 |
| 切换成功率 | 切换成功 / 请求（排除目标不可用） | ≥ 99% |
| 漂移 | 回读不一致 | 0 |
| 补偿重复 | 去重后重复处理 | 0 |
| 模板事故 | 验签/完整性/越权失败逃逸 | 0 |
| 审计覆盖 | 必记事件有记录比例 | 100% |

## 8. 风险与对策

| 风险 | 影响 | 对策 |
|---|---|---|
| 契约过早冻结导致返工 | 中 | P0 只冻结「不变量相关」字段；其余标 `experimental` |
| magpie 全局模型变更影响并发 | 高 | Desired State + 租约；隔离优先级 1–4；漂移检测 |
| 两套 SQLite 历史数据冲突 | 中 | 只读迁移视图；一次性导入脚本 + 校验和；不双写 |
| 渠道 API 变更 | 中 | `ChannelAdapter` 隔离；能力矩阵显式声明不支持项 |
| 自动回复越界 | 高 | 默认草稿；三重门（评测、客户同意、白名单）；总闸 |
| 节点成为数据泄露点 | 高 | 节点只拿挂载子集；发送仍回控制面确认；审计双写 |
| 团队模板传播敏感内容 | 高 | T1–T8；安装端重新分级；扫描器与拒绝清单 |
| 单人维护成本 | 中 | 单一实现原则；能删的表不保留；文档与测试同仓 |

## 9. 迁移步骤（一次性）

1. **导出**：从 im-monitor 导出 `agent_qoder_profiles`、`agent_group_configs`、`personas` 工作区、`agent_memories`、`reply_configs`；从 local-nexus 导出 template v1 与 context pack v1。
2. **映射**：群配置 → Binding + Mount（默认 `mention + draft`）；人格行 → PersonaVersion（v1）；模板 v1 → v2（补 `bindable`、`harness`、`limits`，删除任何 `send`）。
3. **重分级**：所有导入条目默认 `internal`；含个人信息降为 `personal`；无法判定的进隔离区，人工复核。
4. **校验**：条目数、哈希、引用完整性；失败项不阻断整体，进入差异报告。
5. **切换**：先影子运行（只读双跑 3 天），再切主；旧表保留 30 天只读。
6. **复盘**：对照指标与事故记录，确认无回归后归档旧代码。

迁移脚本必须满足：可重复执行、幂等、失败可续跑、输出差异报告、不修改源库。

## 10. 不做的事（迁移期同样适用）

- 不为了「兼容」保留第二套发送、路由、审计实现；
- 不把业务技能、客户数据、内网依赖带进核心；
- 不在迁移中放宽任何分级或授权；
- 不以「迁移完成」为由关闭旧的审计与撤回能力。
