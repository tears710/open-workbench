# 01 · 总体架构

> 本文回答：平台由哪些部分组成、边界在哪、一次上下文构建和一次群消息问答分别经过哪些环节、单机与分布式部署如何取舍、失败时如何降级。

## 1. 目标与非目标

**目标**

- 一次接入，多 Agent 复用：上下文与工具以 MCP / CLI / HTTP 供给任意 Harness；
- 个人上下文可构建：会话、文件、知识库、CRM、IM 进入统一的证据与结论模型；
- 分身可装配、可发布、可回滚、可入驻、可接管；
- 分身可分发：签名模板跨设备/团队安装，授权只能收窄；
- 全链路可治理：分级、审批、脱敏、审计、撤回；
- 本地优先：没有云端账号也能完整使用核心能力。

**非目标**

- 不做通用 Agent 框架，不实现自己的 ReAct/规划器；
- 不做中心化多租户 SaaS；
- 不替 Harness 决定推理策略；
- 不做 IM 群管理（成员、踢人、公告）；
- 不把个人数据默认上云。

## 2. 控制面与数据面

平台只有两个运行角色，单机部署时同进程：

| 角色 | 职责 | 默认位置 | 关键约束 |
|---|---|---|---|
| **控制面 Control Plane** | 配置、授权、模板安装、上下文构建、分身发布、审计查看、CLI/Console | 用户本机 | 只监听回环；除显式出口外不发起公网请求 |
| **数据面 Data Plane（运行节点）** | IM 采集、消息入库、触发调度、Harness 执行、草稿/发送、会话映射、运行审计 | 本机或 MacMini/ECS | 只发起出站连接；不接收未经认证的入站；凭据本地托管 |

控制面与数据面之间使用同一套 API，通过短时 token 或 mTLS 认证：

- 单机：`127.0.0.1` 回环，控制面直接持有状态库；
- 分体：控制面下发签名配置与模板，节点回传心跳、运行状态与审计元数据；节点离线时控制面只读；
- 不在节点保存控制面的凭据；节点自己的渠道凭据用 per-scope vault 托管。

> 与 im-monitor 的对应：`collector` 同时承担控制台与运行器；本设计把它们拆成两个可独立部署的角色，但保留单进程装配。

## 3. 分层

```
交互面    Console（薄） · CLI · MCP · HTTP API
供给层    Context Pack Builder · Twin API · Template Market · Tool Registry · Event Stream · Memory Query
治理层    Policy · Audit · Provenance · Revocation · Quota · Conformance
领域层    Persona · Evidence · Conclusion · ContextPack · Twin · Binding · Session · QA/Draft · SkillPack · HarnessProfile
接入层    session · files · browser · api/mcp · im · channel · action · distiller · runtime · vault · probe
宿主层    Plugin lifecycle · worker 隔离 · SecretBroker · Effects · Lockfile · Projection · Store
边界层    local-companion · enterprise-gateway · hosted-provider
```

### 3.1 组件职责

| 组件 | 职责 | 不做什么 |
|---|---|---|
| `ui-console` | 授权、连接器状态、上下文预览、分身/绑定管理、草稿放行、审计回放 | 不直接请求外部系统，不接触明文凭据 |
| `cli` | 自动化入口：构建、发布、导出、安装、审批、诊断 | 不绕过 Policy |
| `context-builder` | 证据索引、结论蒸馏、按任务裁剪上下文包 | 不绕过分级，不复制 `personal` 正文 |
| `persona-engine` | 人格版本、Prompt 工作区、技能装配、模型偏好 | 不持有群消息与运行状态 |
| `twin-engine` | 分身版本、能力声明、评测门禁、发布/回滚 | 不直接发消息 |
| `binding-engine` | 入驻、挂载收窄、触发策略、值班与撤回 | 不执行推理 |
| `im-runtime` | 采集、去重、触发、会话、Guard、草稿、接管 | 不决定模型与后端 |
| `harness-registry` | 后端发现、能力匹配、路由、fallback、Run 治理 | 不猜测模型能力 |
| `model-gateway` | 模型/Agent 发现、模型切换、配额、用量；magpie 是一个实现 | 不改全局配置而不审计 |
| `outbox` | 草稿 → 确认 → 发送 → 重试，幂等与 AI 标识 | 不允许批次绕过逐条确认 |
| `mcp-server` | 把工具/资源按 token 范围供给 Agent | 不暴露未授权域 |
| `policy` | 数据分级、审批、口径、脱敏、出口裁决 | 不替业务判断 |
| `audit` | 追加式账本、回放、统计 | 不保存正文（除显式合规开关） |
| `store` | SQLite 事务状态 + 资产文件 + 密钥文件 | 不存放明文凭据 |

### 3.2 与三个项目的组件映射

| 本平台 | local-nexus | im-monitor | open-workbench |
|---|---|---|---|
| `policy` / `audit` | `src/host/permissions.js` / `audit.js` | `reply_logs`、28 字段审计 | `admit` / `ledger` / `redact` |
| `context-builder` | `src/host/packs.js`、`src/twin` | `agent_memories`、QMind MCP | `persona.js`、`kb/`、`ontology/` |
| `persona-engine` | 无 | `agent_qoder_profiles`、Prompt 工作区 | 人设三文件 |
| `twin-engine` | `src/twin/template.js` | 无 | `scripts/lib/twin/` |
| `binding-engine` | 无 | `agent_group_configs` | `twin/mount.js`、`policy.js` |
| `im-runtime` | `src/host/im.js`、outbox | `collector` 采集/触发/回复 | `live/`、`reply/` |
| `harness-registry` | `src/routing/`、`src/runtime/` | `AgentRuntime` + failover | `magpie` + dispatch |
| `model-gateway` | 无 | QCA 凭据与环境 | `scripts/lib/magpie/` |
| `outbox` | `src/outbox/` | `reply.WebhookSender` | `notify` |
| `store` | JSON 文件 | SQLite | JSON 快照 + SQLite 局部 |

## 4. 三种运行边界

| 边界 | 运行位置 | 通信 | 典型能力 | 硬约束 |
|---|---|---|---|---|
| `local-companion` | 用户桌面/个人机器 | 回环 + 本机 IPC | 文件、会话、浏览器、微信、QoderCLI、magpie | 仅用户显式安装；凭据不出机；可离线 |
| `enterprise-gateway` | 企业内网 | 出站 mTLS | SSO、CRM、OKR、审批、内部 MCP | 不开入站端口；只回传窄契约；组织签名 |
| `hosted-provider` | 厂商云/SaaS | HTTPS/Webhook | 飞书、邮件、公开 API、云模型 | 官方 API；最小化；区域合规 |

运行节点必须声明自己属于哪个边界、具备哪些能力、允许的最大数据级；控制面只向满足条件的节点分派任务。

## 5. 关键流程

### 5.1 个人上下文构建

```
连接器授权 → 采集（Evidence）→ 分段/抽取（Conclusion）→ 人工复核
   → 发布结论 → 组装 Context Pack（预算/引用/脱敏）→ 供 Agent 或分身使用
```

每一步都写入审计；证据与结论都可撤回，撤回级联到派生结论与已发布上下文包（下一次取数即失效）。

### 5.2 分身发布

```
PersonaVersion（人格/口径/技能/模型偏好）
  + ContextGrant（可挂载目录，不复制数据）
  + Toolset（只读白名单）
  + Policy（分级上限、口径、审批）
  + HarnessProfile（后端/模型/预算/降级）
  = TwinVersion（不可变，hash）
  → 评测门禁（黄金问题、口径 0 违规）
  → publish（current_version 指针切换）
```

### 5.3 群消息问答

```
群消息 → 验签 → 去重 → 归一化 → 入库 → 触发窗口
  → 解析 Binding（群/分身/版本/模式/值班/速率）
  → 组装运行时上下文（本群线程 + 挂载子集 + 人格 + 技能）
  → Harness 执行（短时 token，Run 落库）
  → Guard（引用/口径/AI 身份/敏感）
  → 草稿队列 或 出站发送
  → 审计（结论、引用、工具、耗时、成本）
```

### 5.4 模型切换

```
HarnessProfile.desiredModel → SwitchCoordinator 申请租约
  → 检查是否有同 Agent 的活跃 Run
  → magpie <agent> <model>（仅白名单）
  → 回读 magpie ls 校验 → 写审计 → 释放租约
  → 失败：标 degraded，不自动重试；下一次发布或人工修复
```

### 5.5 分身模板分发

```
导出：TwinVersion + 授权上限 + 证据 hash → 签名模板
  → 市场/文件
安装：验签 → 授权只能收窄 → 跨边界重分级确认 → 幂等落库
  → 重新绑定群时需要本地逐群授权（模板不含 send）
```

### 5.6 运行节点加入

```
控制面签发一次性 enrollment token（TTL）
  → 节点启动，携 token 出站注册，上报能力与边界
  → 控制面校验签名/版本/数据级 → 节点 online
  → 节点长轮询任务；心跳；控制面可 drain/升级
```

## 6. 部署形态

### 6.1 单人单机（默认）

- 控制面 + 数据面同进程，回环 API，SQLite + 资产目录；
- Harness 使用本地 QoderCLI / magpie；IM 使用本机 `dws`；
- 无云依赖；断网可用（除需要云端的模型/渠道）。

### 6.2 个人 + 常驻节点

- 本机控制面；MacMini/ECS 运行节点负责 IM 与定时任务；
- 节点离线不影响本机上下文构建与模板管理；
- 节点只回传心跳、运行状态与审计元数据；正文留在节点本地。

### 6.3 团队（可选）

- 共享产物仓（对象存储/HTTP registry）：分身模板、技能包、运行包；
- 信任公钥线下分发；成员本机安装并再次收窄授权；
- 不共享个人上下文、消息正文与凭据；
- 可选聚合指标（显式 opt-in，只上报计数与错误码）。

## 7. 失败与降级矩阵

| 失败 | 用户感知 | 系统行为 |
|---|---|---|
| 控制面离线 | Console 只读 | 运行节点继续服务；页面显示「本机离线，节点正常」 |
| 运行节点离线 | 群内无响应 | 绑定标红、通知 owner；恢复后补心跳与游标 |
| Harness 不可达 | 回执「正在查」 | 按 fallback 策略处理；不改派到放大权限的后端 |
| 模型切换失败 | 当前 Run 失败或沿用旧模型 | 标 `degraded`，不自动重试；审计记录 |
| 知识源不可用 | 「我确认一下」 | 不编造；转人工；记知识缺口 |
| 引用为空 | 不出对外答案 | 草稿进队列；自动模式转人工 |
| 命中报价/承诺/POC | 不生成对外文本 | 直接转人工，记口径拦截 |
| 模板验签失败 | 安装中止 | `SIGNATURE_*` 错误码；不落任何记录 |
| 发送失败 | 草稿保留 | 可重试错误按幂等键重试；不可重试转人工 |
| 机器人被移出群 | 群管理异常 | 绑定暂停、通知；可重新入驻 |
| 成本超限 | 降级为草稿 | 暂停自动回复；通知 owner |

## 8. 为什么不是工作台，也不是 Agent 框架

- **不是工作台**：没有客户经营、OKR、日报等业务页面；这些属于上层应用，通过平台工具面消费上下文。
- **不是 Agent 框架**：不实现规划、反思、多 Agent 协作；这些由 Harness 提供，平台只负责上下文、权限、执行与审计。
- **不是机器人平台**：渠道只是适配器；平台的核心资产是人格、上下文、分身版本与授权关系。

## 9. 架构级约束

1. 控制面只监听回环；任何对外监听必须显式配置并二次确认。
2. 运行节点只做出站连接；不接受未认证入站。
3. 所有外部请求经连接器；连接器不得直接读凭据明文。
4. 所有写/发/花钱动作经审批与账本；发送总闸默认关闭。
5. 所有上下文进入模型前经分级与脱敏；`secret` 永不进入模型上下文。
6. 所有分身版本不可变；回滚只切指针；会话按版本钉住。
7. 所有分发物可验签；安装只能收窄授权；撤回级联。
8. 所有 Harness 调用携带任务级短时 token；结束时吊销。
