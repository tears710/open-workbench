# 02 · 领域模型与不变量

> 本文是数据与状态机的契约来源。字段的机器可读定义见 [schemas/](schemas/)；冲突时以 Schema 为准，语义以本文为准。

## 1. 实体总览

```
Workspace 1 ──< Connector
Workspace 1 ──< Evidence 1 ──< Conclusion
Workspace 1 ──< Persona 1 ──< PersonaVersion
PersonaVersion 1 ──< TwinVersion >── 1 ContextGrant
Twin 1 ──< TwinVersion
TwinVersion 1 ──< Binding >── 1 Conversation
Binding 1 ──< BindingMount >── 1 ContextItem
Binding 1 ──< Session
Binding 1 ──< QA 1 ──< Run
TwinVersion 1 ──< EvalSuite / EvalRun
Workspace 1 ──< TemplateInstall >── 1 TwinTemplate
Workspace 1 ──< RuntimeNode
Workspace 1 ──< AuditEvent / Approval / Token
```

## 2. 核心实体

### 2.1 Workspace

个人或团队的数据边界。

| 字段 | 说明 |
|---|---|
| `workspaceId` | `ws_<24hex>` |
| `name` | 显示名 |
| `boundaryId` | `bdry_<24hex>`，首次生成；用于模板跨边界判断 |
| `owner` | 负责人 |
| `dataClassCeiling` | 默认 `internal`；个人机可设 `personal` |
| `createdAt` / `updatedAt` | 时间 |

> Workspace 不是租户。v1 一个部署只有一个 workspace；团队通过模板交换，不共享 workspace。

### 2.2 Evidence / Conclusion（上下文）

沿用 local-nexus 的证据模型，字段有增补：

```text
evidence     id(ev_*), connector, sourceHash, contentHash, fetchedAt,
             dataClass, summary, retention, revokedAt
conclusion   id(ctx_*), layer, key, statement, evidenceIds[], derivedFrom[],
             dataClass, confidence, baseConfidence, verifiedAt, validUntil,
             status(draft|reviewed|published|rejected|revoked|invalid|expired),
             conflictWith[], provenance{template?}
```

- 证据只存来源 hash 与摘要，不存正文；
- 结论必须至少绑定一条证据；
- `personal` 证据只在本机参与蒸馏；`secret` 证据永不进入结论与导出；
- 结论默认按层分级：`identity/preference/timeline → personal`，`domain/sop → internal`；
- 置信度按半衰期衰减；查询返回衰减值；
- 同键不同表述保留冲突，不静默覆盖。

### 2.3 Persona / PersonaVersion

| 字段 | 说明 |
|---|---|
| `personaId` | `per_<24hex>` |
| `name` / `avatar` / `role` | 群内展示名、头像、受控角色枚举 |
| `owner` / `oncall` | 负责人 / 默认值班人 |
| `status` | `draft | testing | published | paused | retired` |
| `currentVersion` | 指向某个 PersonaVersion |

`PersonaVersion`（不可变）：

```text
versionId(perv_*), personaId, version(vMAJOR.MINOR), name, role,
system{identity, persona, bible}, promptWorkspaceRef,
harnessProfileId, skills[], memoryBinding{scopes, writeBack},
policy{dataClassCeiling, quotePolicy, identityDisclosure, escalation},
createdAt, createdBy, hash
```

- `system` 对应人设三文件；`promptWorkspaceRef` 对应 `SOUL.md / AGENTS.md / MEMORY.md / skills/` 工作区（im-monitor 模式）；
- 版本号规则：Prompt/口径/技能/模型偏好变更升 MINOR；后端类型变更、策略破坏性变更升 MAJOR；
- 发布后不可修改；编辑产生新草稿版本。

### 2.4 ContextGrant / ContextItem

ContextGrant 是**能力声明**：分身「可能用到什么」。

```text
contextGrant  id(cg_*), twinVersionId, items[ContextItem], hash
contextItem   id(ci_*), kind(fact|kb|case|group|persona|evidence|tool|skill),
              ref, scope{...}, sensitivityCap, refreshable, citationRequired
```

- `ref` 只存引用：实体键、知识空间/目录、案例 id、群 id、工具名；
- 不复制正文；
- 能力声明本身也分级：客户群档位禁用 `personal/secret`。

### 2.5 Twin / TwinVersion

| 字段 | 说明 |
|---|---|
| `twinId` | `twin_<24hex>` |
| `name` / `role` | 展示 |
| `owner` | 负责人 |
| `status` | `draft | testing | published | paused | retired` |
| `currentVersion` | 指向 TwinVersion |

`TwinVersion`（不可变）：

```text
versionId(tv_*), twinId, version(vMAJOR.MINOR),
personaVersionId, contextGrantId,
toolset{tools[], dataClassCeiling},
policy{...}, harnessProfileId, evalSuiteId,
hash, createdAt, createdBy, publishedAt
```

- 发布前必须通过评测门禁（黄金问题集；口径违规 0；引用覆盖率阈值）；
- 版本不可变；回滚只切 `currentVersion`；
- 已存在的 Session 按版本钉住，升级只影响新 Session 或显式迁移。

### 2.6 Binding / BindingMount

`Binding` 是分身在某一个会话里的部署授权。

```text
bindingId(bind_*), twinId, twinVersion, channel,
conversationId, conversationName, conversationType(group|private),
customerKeys[], mode(draft|auto|silent),
trigger{type(mention|keyword|all), keywords[], cooldownSec, minConfidence},
oncall{userId, backupUserId, quietHours, timezone},
rateLimit{perHour, maxReplyChars},
status(pending_auth|active|paused|left),
createdAt, createdBy, configHash
```

- `(workspaceId, channel, conversationId)` 同时只允许一个非 `left` 的 Binding；
- 默认 `mode=draft`、`trigger=mention`；
- 客户群 `mode=auto` 需要白名单 + 评测通过 + 客户同意三项同时满足；
- 群内机器人名、简介、欢迎语需 owner 与群管理员确认。

`BindingMount` 是**部署授权**：

```text
mountId(mnt_*), bindingId, contextItemId,
mountMode(materialize|live), scope, effectiveFrom, effectiveTo,
revokedAt, configHash
```

- 默认最小集：新建 Binding 不继承上一次挂载；
- `materialize` 只允许 `public`；`internal` 默认 `live`；
- 客户群禁止物化任何 `internal/personal` 内容；
- 撤销写 `revokedAt`，下一次取数即拒绝；不依赖重新发布。

### 2.7 Session

```text
sessionId(ses_*), bindingId, twinVersion,
harnessProfileId, backend, model,
cloudAgentId?, cloudEnvId?, cloudSessionId?, cursor?,
state(new|active|pinned_upgrade|closed|error),
turns, tokens, startedAt, lastActiveAt, closedReason?
```

- 一个 Binding 一条主 Session；跨群不复用；
- 上下文线程只在内存与本地库，不进快照；
- 轮次/时长/token 超限时生成摘要并开新 Session，保留引用索引；
- 409/“正在处理”类冲突按 im-monitor 的自愈策略新建会话并重发一次，仍失败转人工。

### 2.8 QA / Draft

```text
qaId(qa_*), bindingId, sessionId, messageId, questionHash,
state(received|queued|drafting|draft_ready|approved|sending|sent|intercepted|handoff|ignored|expired|failed),
answerHash, draftTextRef?, citations[], contextPackId, mountSnapshotId,
guardStatus, guardHits[], confidence, runId,
handoffReason, latencyMs, tokens, cost, createdAt, decidedAt
```

- 正文默认不落审计；草稿正文只在本地 outbox 与数据库（可选加密）中，供预览/重试；
- `intercepted` 表示命中口径/敏感规则，不生成对外文本；
- `handoff` 表示转人工，人类接管后机器人静默。

### 2.9 Run

```text
runId(run_*), workspaceId, bindingId?, qaId?, twinVersion,
harnessProfileId, backend, agent, model,
triggerSource, promptHash, promptBytes,
status(queued|running|ok|error|timeout|cancelled),
backendRunId?, outputHash, outputBytes, truncated,
tokensIn, tokensOut, cost, errorCode, startedAt, endedAt, durationMs
```

- Run 是执行审计的最小单位；任何 Harness 调用都必须有 Run；
- 不保存 prompt 与 output 正文，只存 hash、长度、截断标记与错误码；
- 需要复盘时按合规开关单独存储，独立表、0600、保留期可配。

### 2.10 SkillPack

```text
skillPackId(skp_*), name, version, source(builtin|workspace|upload),
entry, description, requires{tools[], bins[], dataClasses[]},
risk(read|write|control), execution(local|sandbox), contentHash, signature?
```

- 技能安装到人格沙箱，不修改全局技能目录；
- 运行期由 tool guard 校验服务、读写权限与数据级；
- 模板分发只携带技能引用与 hash，安装时从可信来源拉取并验签。

### 2.11 HarnessProfile

见 [05-harness-magpie.md](05-harness-magpie.md) 与 [schemas/harness-profile.schema.json](schemas/harness-profile.schema.json)。

### 2.12 Template

```text
templateId(tpl_*), name, version(semver), boundary,
personaVersion, contextGrant, skills[], harnessHint, policy,
grant{dataClasses[], layers[], actions[read|draft], tools[], channels[]},
signature{alg, keyId, sig}, createdAt, createdBy, provenance
```

- 授权上限只能收窄；
- `send` 永不出现在模板中；
- `personal/secret` 永不出现在模板中；
- 安装后结论以 `published` 落库，`review.by="template"`，可反查来源。

### 2.13 RuntimeNode

```text
nodeId(node_*), name, boundary, capabilities{channels[], connectors[], backends[], filesystem},
version, status(enrolling|online|degraded|offline|drained),
enrolledAt, lastSeenAt, load, dataClassCeiling, allowRemoteControl
```

### 2.14 AuditEvent / Approval / Token

- `AuditEvent`：追加式，只记元数据与 hash；
- `Approval`：单次消费，绑定动作、资源与 `contentHash`，TTL 默认 10 分钟；
- `Token`：MCP/节点短时 token，只存 hash，带 scope、数据级与 TTL。

## 3. 状态机

### 3.1 Persona / Twin

```
draft → testing → published → paused → retired
  ↑        │          │
  └────────┴──────────┘（编辑产生新草稿版本，不回退已发布版本）
```

- `published` 才允许创建 Binding；
- `paused` 保留绑定与会话，群内不响应；
- `retired` 归档，绑定全部置 `left`。

### 3.2 Binding

```
pending_auth → active → paused → left
        └──────────┘
```

- `pending_auth`：入驻说明卡未确认或回调未验证；
- 首次心跳成功后 `active`；
- 被移出群/回调连续失败 → `paused` 并通知；
- `left` 终态，审计保留。

### 3.3 QA

```
received → queued → drafting → draft_ready → approved → sending → sent
                     │            │              │
                     ├→ intercepted               ├→ failed（可重试）
                     ├→ handoff                   └→ expired
                     └→ ignored
```

- 任何状态都可因敏感命中直接 `intercepted` 或 `handoff`；
- `approved` 绑定 `contentHash`；编辑草稿使其失效；
- `expired` 默认 24 小时。

### 3.4 Run

```
queued → running → ok | error | timeout | cancelled
```

### 3.5 Session

```
new → active → pinned_upgrade → active
        │
        └→ closed | error
```

### 3.6 RuntimeNode

```
enrolling → online → degraded → online
                │        │
                └→ offline
online/degraded → drained
```

## 4. 硬不变量

以下不变量必须由服务层与测试共同保证，任何 UI 或配置都不能绕过。

| # | 不变量 | 违反时 |
|---|---|---|
| I1 | 没有证据的结论不得发布；没有挂载项的上下文不得进入运行时 | 拒绝保存/取数 |
| I2 | 能力声明 ⊇ 部署授权 ⊇ 运行时上下文，只能收窄 | 拒绝挂载/发布 |
| I3 | 客户群禁止 `personal/secret`；禁止物化 `internal` 及以上 | 拒绝保存；审计告警 |
| I4 | 每个会话独立上下文；禁止跨群拼接 | 拒绝执行并记异常 |
| I5 | 默认草稿 + 人工放行；自动回复需三重门 | 阻断发布/发送 |
| I6 | 对外消息必须带 AI 标识；不得冒充本人或承诺本人会做某事 | 阻断发送 |
| I7 | 命中报价/承诺/POC/内部链接即转人工 | 口径拦截 |
| I8 | `secret` 永不进入模型上下文、快照、导出、远端连接器 | 拒绝 |
| I9 | 凭据只以句柄流转；浏览器、Prompt、群消息不得出现明文 | 拒绝并告警 |
| I10 | 写/发/花钱必须审批；发送总闸默认关闭 | 拒绝 |
| I11 | 版本不可变；会话按版本钉住；回滚只切指针 | 拒绝修改 |
| I12 | 撤销在下一次取数即生效；级联到派生结论与上下文包 | 拒绝取数 |
| I13 | 模板安装只能收窄；模板不含 `send` 与 `personal/secret` | 拒绝安装 |
| I14 | Harness 路由与 fallback 只能收敛权限，不得放大；每次只签发任务所需 token | 拒绝分派 |

## 5. 版本与兼容

| 对象 | 版本格式 | 兼容规则 |
|---|---|---|
| Schema | `nexus.<kind>/<n>` | 大版本不兼容；小版本只加可选字段 |
| Persona / Twin | `vMAJOR.MINOR` | MINOR：Prompt/口径/技能/模型偏好；MAJOR：后端/策略破坏性变更 |
| Template | semver | 同版本内容不可变；修改必须升版本 |
| Connector / Runtime | semver + `apiVersion` | 宿主校验 `apiVersion` 与 `minHost` |
| Context Pack | `nexus.context-pack/2` | v1 可读，v2 增加引用与授权字段 |

错误与弃用：

- 新增可选字段不升大版本；删除/改语义必须升大版本；
- 弃用字段保留至少一个 MINOR 周期，读取时给 `deprecated` 标记；
- 模板安装时校验 `minHost`，不满足直接拒绝。

## 6. 标识符与环境

| 前缀 | 用途 |
|---|---|
| `ws_` | Workspace |
| `bdry_` | Boundary（数据边界） |
| `ev_` | Evidence |
| `ctx_` | Conclusion |
| `pack_` | Context Pack |
| `per_` / `perv_` | Persona / PersonaVersion |
| `twin_` / `tv_` | Twin / TwinVersion |
| `cg_` / `ci_` | ContextGrant / ContextItem |
| `bind_` / `mnt_` | Binding / BindingMount |
| `ses_` | Session |
| `qa_` | QA |
| `run_` | Run |
| `skp_` | SkillPack |
| `tpl_` | Template |
| `node_` | RuntimeNode |
| `apr_` / `ntk_` | Approval / Token |
| `hpf_` | HarnessProfile |

所有 id 使用 `<前缀>_<24hex>`，全局唯一，不可复用。

## 7. 存储布局

```text
~/.nexus-twin/                     0700
  config.yaml                      0600  非敏感配置；敏感项只存句柄/路径
  nexus.db                        0600  SQLite（WAL）：消息、去重、绑定、会话、QA、Run、审批、节点
  assets/
    personas/<personaId>/<version>/       Prompt 工作区与三文件
    twins/<twinId>/<version>/             分身清单（引用，不复制正文）
    packs/<packId>.json                   上下文包（0600，可撤回）
    templates/<name>/<version>.json       已安装模板（0600）
  context/
    evidence/index.json             0600  证据索引（personal 只存引用）
    conclusions/store.json          0600  结论（不含正文）
  keys/
    workspace.ed25519.pem           0600  工作区签名私钥（永不导出）
    trust/*.pub.pem                 0600  市场/团队信任公钥
  outbox/store.json                 0600  出站队列（正文仅本地）
  audit/actions.jsonl               0600  追加式账本
  logs/                             0600  结构化日志（已脱敏）
```

规则：

- 运行态进 SQLite（事务、查询、并发、保留期）；可移植资产用 JSON + 签名；
- 所有敏感文件 `0600`、目录 `0700`、tmp → rename 原子写；
- 正文与凭据不进入 `assets/` 的共享产物；
- 备份默认只备份 `config.yaml`、`assets/`、`keys/`；`nexus.db` 需显式选择。

## 8. 数据生命周期

| 数据 | 默认保留 | 删除/撤回 |
|---|---|---|
| Evidence | 随来源；可配置 | 撤回 → 结论级联 `invalid` |
| Conclusion | 按层 TTL（60–365 天） | 过期/撤回 → 查询不可见 |
| Context Pack | 24 小时 | 撤回终态，同输入不重建 |
| QA / Draft | 30 天 | 可手动清除；正文可配置 |
| Run | 90 天 | 只保留元数据；正文默认不留 |
| Audit | 180 天 | 只追加；到期归档 |
| Template | 终身 | 市场撤回按版本；安装侧标记 |
| Message | 30 天 | 去重索引保留 hash；正文可清 |
| Session | 关闭后 30 天 | 只保留映射与游标 |

## 9. 一致性规则

- **单写者**：同一 Binding 的消息串行处理；跨 Binding 可并发，受全局配额约束；
- **幂等**：消息按 `(channel, messageId)` 去重；发送按 `idempotencyKey`；模板安装按 `name@version`；
- **版本钉住**：Session 在创建时固定 TwinVersion；发布不影响存量会话；
- **撤销即时**：授权与挂载的撤销对下一次取数生效，不等待重新发布；
- **冲突不静默**：结论冲突、模板冲突、会话版本冲突都返回可读错误码，由人处理。
