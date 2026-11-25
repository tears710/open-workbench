# 05 · Harness 层与 magpie 适配

> 本文回答：分身在哪个 Agent/模型上执行、如何选择、如何切换、失败如何降级、如何避免「切模型」把并发任务带崩。
> 参考：im-monitor 的 `AgentRuntime` 端口与 Switchable/Failover 装饰器，open-workbench 的 magpie 适配，local-nexus 的 runtime 适配器与多 Agent 路由。

## 1. 设计立场

- **Harness 是插槽**：平台不实现推理循环，只定义执行后端契约；
- **模型是配置**：模型属于 `HarnessProfile`，随人格/分身版本化，不由全局隐式继承；
- **切换有代价**：任何切换都是一次可审计的写操作，必须串行、可验证、可回滚；
- **路由不猜测**：只按显式能力声明匹配；没有匹配就报错，不做模型臆测；
- **降级只收敛**：fallback 不得放大工具、数据级或模型能力。

## 2. 对象

### 2.1 HarnessBackend（后端描述）

```json
{
  "backendId": "backend.qodercli",
  "kind": "cli",
  "label": "QoderCLI",
  "transport": "stdio",
  "supports": {
    "tools": true,
    "mcp": true,
    "streaming": false,
    "sessionResume": true,
    "modelFlag": false
  },
  "modelControl": "config",          // flag | config | gateway | none
  "isolation": "config-dir",         // process | config-dir | session-key | none
  "dataClassCeiling": "internal",
  "healthCheck": "version-and-auth"
}
```

首批后端：

| 后端 | 类型 | 模型控制 | 隔离 | 适用 |
|---|---|---|---|---|
| `qodercli` | 本地 CLI | 配置文件 / magpie | 独立 `QODER_CONFIG_DIR` | 本机、低成本、只读工具 |
| `qca` | Qoder Cloud Agent | Agent 定义 | 一人格一 Agent + session key | 客户群、云端会话 |
| `qoderwake` | 本机 daemon | daemon 配置 | 进程/工作区 | 常驻任务 |
| `dsh` | MCP 客户端 | 远端 | 协议锁版本 | 通用 Harness |
| `codex` | MCP 客户端 | 远端 | 协议锁版本 | 通用 Harness |
| `magpie` | 模型网关 + dispatch | magpie CLI | 进程 | 多模型切换、统一配额 |
| `custom` | 用户自装 | 自定义 | 自定义 | 高级用户 |

> 后端是**执行位置**，不是数据边界；数据分级仍由 `HarnessProfile` 与 Binding 裁决。

### 2.2 HarnessProfile

```json
{
  "schema": "nexus.harness-profile/1",
  "profileId": "hpf_...",
  "name": "客户群-云端只读",
  "backend": "qca",
  "agent": "presales-twin",
  "model": "anthropic/claude-sonnet-4-5",
  "params": {
    "reasoningEffort": "medium",
    "maxTurns": 8,
    "timeoutSec": 90,
    "maxOutputBytes": 200000
  },
  "scope": { "type": "twin", "id": "twin_..." },
  "dataClassCeiling": "internal",
  "toolPolicy": {
    "allow": ["kb.search", "case.search", "fact.read"],
    "deny": ["*write*", "*send*", "okr.*", "report.*"]
  },
  "fallback": {
    "policy": "none",
    "to": [],
    "budgetSplit": 0.6
  },
  "cost": {
    "maxTokensPerRun": 32000,
    "maxCostPerDay": 5
  },
  "magpie": {
    "agent": "Qoder",
    "switchMode": "lease",
    "reconcile": true
  }
}
```

规则：

- `scope` 决定这个档案作用于人格、分身还是 workspace；越具体优先级越高；
- 客户群默认 `dataClassCeiling=internal`，禁止 `personal/secret`；
- `toolPolicy.deny` 优先于 `allow`；通配符只允许后缀 `*`；
- `fallback.policy=none` 表示失败即转人工，不做静默降级；
- 模型 ID 必须来自当前后端的可用模型列表；不在列表中拒绝保存。

## 3. 路由

### 3.1 选择流程

```
输入：twinVersion、binding、任务类型、所需工具、数据级、成本上限
1. 取 HarnessProfile（twin > persona > workspace 默认）
2. 校验后端可用、版本兼容、数据级不超上限
3. 校验所需工具在 toolPolicy.allow 内，且不是 deny
4. 校验模型在可用列表内
5. 生成候选后端列表（主 + 允许的 fallback）
6. 按显式优先级排序：backend.priority → profile.priority → backendId
7. 选中；无候选返回 HARNESS_NO_MATCH
8. 签发任务级 token（工具白名单 + 数据级 + TTL ≤ 900s）
9. 执行；结束时吊销 token
```

不做：

- 不按模型「猜」能力；
- 不在运行时自动选更贵的模型；
- 不因失败改派到数据级更高的后端；
- 不把一次任务拆给多个后端而不审计。

### 3.2 能力标签

后端/Agent 可声明标签：`long-context`、`tool-use`、`vision`、`fast`、`customer-facing`、`local-only`、`cloud-only`。

匹配只依据标签与显式声明；标签缺失视为不满足，不推测。

## 4. 失败与降级

### 4.1 策略

| 策略 | 行为 | 适用 |
|---|---|---|
| `none` | 失败即报错/转人工 | 客户群自动回复、严格合规 |
| `same-class` | 仅切到同数据级、同工具集的后端 | 内部群 |
| `cloud-first` | 先云后本地，预算 60/40 | 内部群、允许本地兜底 |

约束：

- CLI 会话保持粘性，不因一次失败改上云；
- 客户群 `auto` 模式只允许 `none` 或严格 `cloud-only`（fail-closed）；
- fallback 只能收敛工具与数据级，不得放大；
- 每次 fallback 必须写入 Run 与审计，包含原因码。

### 4.2 熔断

沿用 im-monitor 的参数作为默认值：

- 连续失败阈值 3；
- 冷却 5 分钟；
- 半开探测间隔 1 分钟；
- 冷却期内直接走 secondary（若策略允许），否则报错；
- 成功一次即闭合；
- 熔断状态按「后端 + 模型 + scope」隔离，不全局一刀切。

### 4.3 预算切分

`cloud-first` 时：

```text
cloudBudget = min(剩余时间 × 0.6, attemptTimeout)
localBudget = 剩余时间 − cloudBudget
```

保证本地兜底至少保留 40% 时间；云端超时后本地不被拖死。

## 5. magpie 适配

### 5.1 定位

magpie 是**模型网关 + Agent 模型切换器**：

- 读：`magpie ls`、`magpie profiles`、`magpie models`、网关 `/v1/models`、`/v1/magpie/quotas`、`/v1/magpie/usage`；
- 写：`magpie <agent> <model>` 切模型、`magpie use|save|rm <profile>`；
- 执行：白名单运行器（QoderCLI / Qwen Code / Claude Code）派发任务。

它不是唯一 Harness：平台仍可直接接 QCA、QoderWake、DSH、Codex。

### 5.2 适配器接口

```ts
interface ModelGateway {
  state(): Promise<GatewayState>
  agents(): Promise<AgentInfo[]>
  profiles(): Promise<ProfileInfo[]>
  models(refresh?: boolean): Promise<ModelInfo[]>
  quota(refresh?: boolean): Promise<QuotaInfo[]>
  usage(period: "today" | "7d" | "30d" | "all"): Promise<UsageInfo>
  switchModel(req: SwitchRequest, approval: Approval): Promise<SwitchResult>
  applyProfile(action: "use" | "save" | "rm", name: string, approval: Approval): Promise<SwitchResult>
}
```

`SwitchRequest`：

```json
{
  "scope": { "type": "persona", "id": "per_..." },
  "agent": "Qoder",
  "model": "qwen3.6-plus",
  "leaseId": "lease_...",
  "verify": true
}
```

### 5.3 只读 vs 写

| 操作 | 默认 | 约束 |
|---|---|---|
| 读 agent/profile/model/quota/usage | 允许 | 仅本机回环；不读 `providers.json` / `logins.json` |
| 切模型 | 需审批 | agent 与模型必须在已解析列表；参数数组直传，不经 shell |
| 应用/保存/删除 profile | 需审批 | 名称白名单；删除需二次确认 |
| 派发任务 | 需 `confirm:true` | prompt 走 stdin；独立进程；超时/取消/输出上限 |

红线：

- 不读取含密钥的 magpie 配置文件；
- 不把 magpie 的全局 agent 配置当作多租户隔离手段；
- 不在有活跃 Run 时切换同一 agent 的模型；
- 切换失败不自动重试，标 `degraded` 并保留上一次可用状态。

## 6. 模型切换协调（关键）

### 6.1 问题

`magpie <agent> <model>` 修改的是该 agent 的**全局**配置。若两个分身并发使用同一个 agent 但要求不同模型，直接切换会互相踩踏，甚至让运行中的任务读到新配置。

### 6.2 方案：Desired State + Lease

```
HarnessProfile.desiredModel
        ↓
SwitchCoordinator
  ├─ 计算目标状态 (agent → model)
  ├─ 申请租约（同一 agent 互斥）
  ├─ 等待该 agent 活跃 Run 归零（或拒绝）
  ├─ 执行 magpie 切换
  ├─ 回读 magpie ls 校验
  ├─ 写审计（who/what/why/result）
  └─ 释放租约
```

规则：

- 租约 TTL 默认 60 秒；超时自动释放并标 `switch_timeout`；
- 有活跃 Run 时返回 `HARNESS_SWITCH_LEASE_DENIED`，由调用方决定等待或失败；
- 切换后必须回读校验；不一致标 `degraded`，不静默成功；
- 同一 agent 的切换串行；不同 agent 可并行；
- 每次切换记录：触发者、scope、agent、from、to、耗时、结果；
- 漂移巡检：每 5 分钟对比 desired 与 actual，不一致只告警，不自动改（避免与人工操作打架）。

### 6.3 更好的隔离：每人格独立 Agent/Profile

优先级从高到低：

1. **每人格独立 agent 条目**（如 `Qoder-presales`、`Qoder-delivery`）→ 天然隔离；
2. **每人格独立 `QODER_CONFIG_DIR`**（im-monitor 模式）→ 配置隔离，模型可不同；
3. **共享 agent + 租约串行**→ 最后手段，必须接受吞吐损失；
4. **运行参数显式指定模型**（后端支持 `--model` 时）→ 优先于改全局配置。

平台在保存 HarnessProfile 时给出隔离等级与风险提示；客户群默认要求等级 1 或 2。

### 6.4 与 dispatch 的关系

- `dispatch` 是 magpie 的白名单运行器，可作为 `backend.kind=cli` 的一种实现；
- 平台不依赖 magpie 的 jobs 内存态：Run 必须落平台库，审计以平台为准；
- magpie 的 `model` 覆盖参数会触发全局切换，平台在调用前必须先走 SwitchCoordinator；
- 平台可调用 magpie 的配额/用量做成本核算，但不把其读数当作唯一账本。

## 7. 执行协议

### 7.1 输入

```json
{
  "runId": "run_...",
  "profileId": "hpf_...",
  "prompt": "……",
  "system": "平台安全契约 + 人格编译结果",
  "contextPackId": "pack_...",
  "tools": ["kb.search", "case.search"],
  "dataClassCeiling": "internal",
  "timeoutSec": 90,
  "maxOutputBytes": 200000,
  "token": "ntk_..."
}
```

- prompt 走 stdin 或请求体，不进命令行 argv；
- 工具由宿主注入，模型不能自行扩展；
- token 只对本次任务有效，结束即吊销；
- 输出上限、超时、并发由平台强制，不信任后端自述。

### 7.2 输出

必须是 `AgentReport`（见 04 与 Schema）；平台校验：

- JSON 可解析；
- `decision` 在枚举内；
- `sent` 为 false；
- 引用来自上下文；
- 数据级不超上限；
- 工具调用在允许列表内。

校验失败 → `ask_human`，不猜测、不重试同一 prompt。

### 7.3 Run 生命周期

```
queued → running → ok | error | timeout | cancelled
```

- 落库字段见 02 §2.9；
- 取消：SIGTERM → 2 秒 → SIGKILL；
- 输出超限：截断并标 `truncated`；
- 超时：标 `timeout`，不自动重试；
- 并发：默认 2，最大 4；同一 Binding 串行；
- 任务级互斥：同 agent 同模型可并发，同 agent 不同模型需租约。

## 8. 成本与配额

- 每条 HarnessProfile 有 `maxTokensPerRun` 与 `maxCostPerDay`；
- 超出 → 本次降级草稿或拒绝，不静默继续；
- 成本按 Run 记录 model、tokens、cost；日汇总进审计统计；
- magpie 的 quota/usage 作为参考读数，差异超过阈值告警；
- 客户群自动回复单独配额，避免一个群吃满全局预算。

## 9. 观测

| 指标 | 说明 |
|---|---|
| 成功率 | ok / 总 Run，按后端/模型/分身 |
| fallback 率 | 发生降级的 Run 占比 |
| 切换失败率 | 模型切换失败 / 总切换 |
| P50/P95 延迟 | 端到端与首 token |
| 单问成本 | tokens 与金额 |
| 熔断次数 | 按后端 |
| 漂移数 | desired ≠ actual 的 agent 数 |

## 10. 配置示例

```yaml
harness:
  profiles:
    - id: hpf_presales_cloud
      name: 售前客户群（云端只读）
      backend: qca
      model: anthropic/claude-sonnet-4-5
      scope: { type: twin, id: twin_presales }
      dataClassCeiling: internal
      toolPolicy:
        allow: [kb.search, case.search, fact.read]
        deny: ["*write*", "*send*", okr.*]
      fallback: { policy: none }
      cost: { maxTokensPerRun: 32000, maxCostPerDay: 5 }

    - id: hpf_internal_local
      name: 内部群（本地优先）
      backend: qodercli
      model: qwen3.6-plus
      scope: { type: workspace, id: ws_main }
      dataClassCeiling: internal
      fallback: { policy: cloud-first, to: [qca], budgetSplit: 0.6 }

  magpie:
    enabled: true
    gateway: http://127.0.0.1:3425
    switchMode: lease
    reconcileEverySec: 300
    agents:
      - name: Qoder
        isolation: config-dir
        allowedModels: ["qwen3.6-plus", "anthropic/claude-sonnet-4-5"]
```
