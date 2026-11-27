# Nexus Twin · 个人上下文与 IM 分身平台

> 状态：设计定稿 v1（2026-11-19）；8 份 Schema 已通过 ajv 2020 严格编译与样例校验，待评审后拆工单
> 定位：本地优先的个人上下文构建平台 + 可版本化、可签名、可入驻 IM 的分身运行平台
> 基座：`local-nexus`（宿主、治理、上下文包、模板市场、出站队列、多 Agent 路由）
> 运行面参考：`im-monitor`（IM 采集、人格与技能、Agent Runtime、记忆回执、回复审计）
> 上下文与策略参考：`open-workbench`（三层收窄、分级挂载、引用校验、本体、知识库联邦、magpie）
> 实现仓库（建议）：`nexus-twin`

## 一句话

把散落在本机会话、文件、知识库、CRM 与 IM 里的个人上下文，沉淀成**有证据、可复核、可撤回**的上下文资产；再把人格、上下文、技能、工具与口径装配成**不可变版本的分身**，按群授权入驻，经任意 Harness 执行，默认草稿、人工放行、全程可审计；分身还能以签名模板的形式分发给其他设备或团队成员。

## 结论先行

1. **不新建宿主内核**。`local-nexus` 已经交付 plugin host、权限/分级/审批/审计、MCP 供给、Context Pack v1、分身模板市场、出站队列与多 Agent 路由；本平台在其上增加「Persona / Twin / Binding」三个一等对象和 IM 运行面。
2. **分身不是提示词，是一份可部署资产**。`PersonaVersion + ContextGrant + SkillSet + Toolset + Policy + HarnessProfile` 共同构成 `TwinVersion`，任何一部分变化都产生新版本。
3. **上下文与分身解耦**。上下文按「证据 → 结论 → 上下文包」构建，可被多个分身复用；分身只声明「可能用到什么」，入驻每个群时再逐项授权。
4. **能力 ⊇ 授权 ⊇ 运行时**。能力声明、部署挂载、运行时实际取数三层逐级收窄；未显式勾选的数据在运行时不可见，撤销在下一次取数即生效。
5. **Harness 是插槽，不是平台**。平台定义 `HarnessBackend` 与 `HarnessProfile`，QoderCLI、Qoder Cloud Agent、QoderWake、DSH、Codex 都只是后端；`magpie` 负责模型发现、切换、配额与用量，不作为唯一执行入口。
6. **默认安全**。客户群默认「仅 @ + 草稿 + 人工放行」；模板分发不携带任何发送权限；`personal` / `secret` 永不进入模板；凭据只在边界内以句柄流转。
7. **本地优先，团队可选**。个人数据与凭据留在本机；团队只交换签名后的分身模板、技能包与运行包，不设中心化个人数据仓。
8. **单一事实源**。出站发送、Agent 路由、任务执行、审计账本各只有一套实现，不保留三套并行语义。

## 五分钟架构

```
┌──────────────────────────── 交互面 ────────────────────────────┐
│  Console（薄） · CLI（nexus） · MCP（Agent 供给） · HTTP API   │
├──────────────────────────── 供给层 ────────────────────────────┤
│  Context Pack Builder · Twin API · Template Market ·           │
│  Tool Registry · Event Stream · Memory Query                   │
├──────────────────────────── 治理层 ────────────────────────────┤
│  Policy（分级/审批/脱敏/口径） · Audit · Provenance ·           │
│  Revocation · Quota · Conformance                              │
├────────────────────── 归一化 / 领域层 ─────────────────────────┤
│  Persona · Evidence · Conclusion · ContextPack · Twin ·        │
│  Binding · Session · QA/Draft · SkillPack · HarnessProfile     │
├──────────────────────────── 接入层 ────────────────────────────┤
│  session · files · browser · api/mcp · im · channel · action · │
│  distiller · runtime · vault · probe                           │
├──────────────────────────── 宿主层 ────────────────────────────┤
│  Plugin lifecycle · worker 隔离 · SecretBroker · Effects ·     │
│  Lockfile · Projection · Store（SQLite + 资产文件）             │
└───────────────┬───────────────────────────────┬────────────────┘
                │ 回环 / IPC                     │ 出站 mTLS / HTTPS
      ┌─────────▼─────────┐           ┌─────────▼─────────┐
      │ 本机控制面         │           │ 运行节点           │
      │ 配置/授权/审计     │           │ IM 适配 + 执行器   │
      └───────────────────┘           └─────────┬─────────┘
                                                │
                          ┌─────────────────────▼─────────────────────┐
                          │ Harness：QoderCLI / QCA / QoderWake /     │
                          │ DSH / Codex；模型经 magpie 网关与切换     │
                          └───────────────────────────────────────────┘
```

部署边界沿用三档：`local-companion`（个人机器）、`enterprise-gateway`（只出不进）、`hosted-provider`（无本地凭据）。运行节点是**执行位置**，不是新增的数据边界；节点上的数据仍受 workspace 分级与出口矩阵约束。

## 术语（先统一，再设计）

| 术语 | 定义 | 不是什么 |
|---|---|---|
| **Persona 人格** | 身份、语气、口径、Prompt 工作区、技能与模型偏好 | 不是一段 system prompt |
| **Context 上下文** | 由证据蒸馏出的结论集合，以及按任务裁剪的上下文包 | 不是把所有资料塞进提示词 |
| **Twin 分身** | 可部署资产：人格版本 + 上下文能力声明 + 技能 + 工具 + 策略 + Harness 档案 | 不是机器人配置页 |
| **Binding 入驻** | 分身 × 会话 × 渠道 × 触发 × 模式 × 值班人 × 挂载子集 | 不是把机器人拉进群就结束 |
| **Mount 挂载** | 某次入驻实际选择的上下文子集、范围、模式与有效期 | 不是一次配置永久生效 |
| **Run 运行** | 一次 Agent 执行请求及其后端、模型、耗时、成本与结果 | 不是聊天会话 |
| **Session 会话** | 一条 Binding 对应的执行上下文与事件游标 | 不跨群复用 |
| **Template 模板** | 带版本、签名与授权上限的分发物 | 不是完整运行时快照 |
| **Harness 执行后端** | 真正执行推理与工具调用的 Agent/模型运行时 | 不是平台内核 |
| **magpie** | 本机模型网关与 Agent 模型切换器 | 不是唯一 Harness，也不是编排层 |

> 命名冲突裁决：`local-nexus` 现有的 `twin` 指「蒸馏结论集合」，本设计将其语义收敛为 **Context / Conclusion**；`Twin` 专指可部署分身。`bnd_` 前缀保留给 boundary，Binding 使用 `bind_`。

## 文档索引

| 文档 | 内容 | 读者 |
|---|---|---|
| [01-architecture.md](01-architecture.md) | 分层、控制面/数据面、组件职责、部署形态、关键流程、降级矩阵 | 架构 / 后端 |
| [02-domain-model.md](02-domain-model.md) | 术语、实体、状态机、14 条硬不变量、存储布局、版本规则 | 后端 / 数据 |
| [03-context-and-persona.md](03-context-and-persona.md) | 个人上下文构建、证据蒸馏、上下文包 v2、记忆、技能、本体与知识库 | 产品 / 后端 |
| [04-im-runtime.md](04-im-runtime.md) | IM 采集、触发、草稿、发送、接管、会话隔离、多渠道适配 | 后端 / IM |
| [05-harness-magpie.md](05-harness-magpie.md) | Harness 注册表、路由与降级、magpie 适配、模型切换协调、Run 治理 | 后端 / 基础设施 |
| [06-distribution.md](06-distribution.md) | 分身模板、技能包、市场、团队同步、运行节点分发、撤回级联 | 平台 / 安全 |
| [07-security-audit.md](07-security-audit.md) | 数据分级、四出口、审批矩阵、审计、脱敏、威胁模型、合规问题 | 安全 / 合规 |
| [08-api-contracts.md](08-api-contracts.md) | API 约定、资源端点、运行时端点、事件、错误码、MCP 工具面 | 前后端 / 集成 |
| [09-migration-roadmap.md](09-migration-roadmap.md) | 两仓能力映射、冲突裁决、目标仓库结构、分期、验收、指标 | 所有人 |
| [schemas/](schemas/) | 8 份 JSON Schema：人格、上下文包、分身模板、入驻、Harness、Agent 报告、审计、运行节点 | 后端 / 测试 |

建议阅读顺序：README → 01 → 02 → 03 → 04 → 05 → 06 → 07 → 08 → 09。

## 关键决策

| # | 决策 | 理由 |
|---|---|---|
| D1 | 以 `local-nexus` 的宿主与治理契约为基座 | 已有 406 项测试覆盖生命周期、权限、分级、审批、审计、模板与出站；重造只会产生两套门 |
| D2 | 拆分 Context / Persona / Twin / Binding | 消除 `twin` 一词在三个项目里的语义冲突 |
| D3 | 本机为控制面，运行节点为数据面；单机可同进程 | 兼顾个人开箱即用与「合盖后继续服务」 |
| D4 | 运行态进 SQLite，可分发资产用 JSON + 签名 | IM 消息、去重、会话与审计需要事务与查询；模板需要可移植与可验签 |
| D5 | magpie 是 ModelGateway + Agent 切换适配器 | 模型发现/切换/配额是它的强项；执行编排必须多后端、可替换 |
| D6 | IM 首期钉钉，飞书次之，微信只读 | 与 im-monitor 已跑通的边界一致；微信没有稳定发送通道 |
| D7 | 客户群默认草稿 + 人工放行 | 沿用两个项目的红线；自动回复需要评测、客户同意与白名单三重门 |
| D8 | 模板永不携带 `send` 权限，`personal` / `secret` 永不入包 | 分发物是能力上限，发送必须由安装方在本地逐条确认 |
| D9 | 出站、路由、Run、审计各收敛为一套 | 避免 open-workbench / im-monitor / local-nexus 三套语义漂移 |
| D10 | v1 不做多租户 | workspace 是数据边界，不是租户；团队只交换签名产物 |

## 不做

- 不做通用聊天入口、工作台门户或销售驾驶舱；
- 不训练模型，不内置推理层，不托管客户原始数据；
- 不做群成员名单、踢人、群公告、群文件管理；
- 不替人做报价、承诺、签约、POC 对客；
- 不做「机器人就是本人」的暗示，群内必须明示 AI 身份；
- 不做多分身在同一群抢答；一个群一个主分身；
- 不把群聊正文写进快照、普通日志或审计账本（正文落库需单独合规开关）；
- 不以「支持多少连接器/模板」作为产品价值。

## 与三个参考项目的关系

| 项目 | 本设计保留什么 | 下沉或淘汰什么 |
|---|---|---|
| `local-nexus` | 宿主、权限/分级/审批/审计、MCP、Context Pack、模板市场、outbox、routing、runtime 适配器 | 将 `twin` 重命名为 Context；模板升级到 v2；路由并回 Harness 注册表 |
| `im-monitor` | AgentRuntime 端口与故障转移、人格工作区、技能体系、记忆回执、IM 采集/触发/投递、AgentReport、运行节点长轮询 | 剥离 TAM 业务技能、工单/听记/工时、内网 SLS/KeyCenter 依赖 |
| `open-workbench` | 三层收窄、分级挂载、口径拦截、引用校验、本体、知识库联邦、magpie 适配、桥安全模型、脱敏词典 | 业务页面与内网数据面（CRD/鲲鹏/Devata/AI 表格/AgentLoop）不进平台核心 |

## 下一步

1. 评审本设计与 8 份 Schema，冻结 `nexus.*/1` 契约；
2. 按 [09-migration-roadmap.md](09-migration-roadmap.md) 的 P0 拆工单：契约、状态库、CLI 骨架、magpie 只读适配；
3. 用两条黄金链路做端到端验收：**上下文构建 → 分身发布 → 内部群草稿**，以及 **模板导出 → 另一台机器安装 → 收窄授权**。
