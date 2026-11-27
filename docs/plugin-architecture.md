# Open Workbench · 不可分发能力插件化架构（历史归档）

> 状态：v1 历史归档（2026-11-17 起）。本平台概念已由 **LocalNexus** 取代：不再以工作台为中心，定位为本地上下文与接入中间平台。
> 现行契约：[local-nexus docs/architecture.md](https://code.example.com/62079dfbc5006adb19fe8314/local-nexus/blob/master/docs/architecture.md)；实现仓库 `local-nexus`。本文仅保留为历史决策与迁移参考，不再作为任何仓库的契约来源。
>
> 原文状态：设计定稿 v1（2026-11-16）
> 适用：open-workbench 的 C 端化发行、企业内网私有部署、个人高级能力扩展
> 实现仓库：`sa-plugin-host`（https://code.example.com/62079dfbc5006adb19fe8314/sa-plugin-host ，Multica 项目「SA Plugin Host」由研发小队承接）
> 本文取代讨论稿，作为契约与工单拆分的唯一依据。术语按 §2 定义，冲突时以本文为准。

## 0. 结论摘要

1. **不把工作台改造成一棵 DSH 插件树**。借 DeepSeek Harness 的四条模式——无特权核心、Profile/Bundle 组合、服务与可逆效果、审批与追记日志——做一个**薄宿主**。
2. **不可分发的不是"功能"，而是"边界"**。同一功能在 C 端、企业内网、个人本机有三种合法落点；插件化解决的是落点选择，不是代码复用本身。
3. **C 端发行物只带公共 bundle**；CRD、鲲鹏、Devata、AI 表格、AgentLoop、`dws`、微信解密、QoderCLI 等能力**根本不在公开产物里**，以企业私有 bundle 或本地伴侣按需安装。
4. **核心只持有契约**：数据契约、权限契约、动作契约、健康契约。原始凭据、原始客户数据、内网地址不进入核心。
5. **DSH 是运行时插件，不是宿主**。`runtime.dsh` / `runtime.qodercli` / `runtime.codex` 以 MCP 双向接入；不把 Cordis 作为工作台内核，避免被 v0.1 预览版的破坏性变更绑架。

## 1. 背景与问题

现有 `open-workbench` 是单用户、内网、本机常驻的 SA 驾驶舱：33 个静态页面、`scripts/bridge.js` 本地桥、40 个数据源、17 个能力开关。它已经具备分发化的两块基础：

- `caps[]`（`assets/models/datasource-model.js`）+ `caps.js` 判定 + `_caps.js` 物化：能力状态与页面显隐；
- `skill/` 安装包 + `doctor` / `setup` / `release`：安装、诊断、发布链路。

但 C 端化仍被五类能力卡住：它们要么依赖内网身份，要么依赖本机环境，要么携带个人数据，要么消耗私有额度，要么随内网版本漂移。过去的处理是 `docs/archive/distribution-plan.md` D4 的"保留代码、默认 auto、未配置即隐藏"——这能隐藏界面，但代码、依赖和默认装配仍在发行物里，无法回答三个问题：

- 这个能力**允许**在谁的边界内运行？
- 它能**看到**什么数据、能把什么数据**带出去**？
- 它失效时，核心如何**降级而不受伤**？

插件化的目标不是"多一个扩展机制"，而是把这三个问题变成安装时、运行时、审计时可强制执行的契约。

## 2. 术语

| 术语 | 定义 |
|---|---|
| **Host（宿主）** | 薄内核：插件生命周期、依赖解析、权限、密钥代理、数据契约、动作审批、审计、健康。不包含任何内网业务逻辑。 |
| **Plugin（插件）** | 一个可独立安装/卸载/启停的能力单元，声明 manifest，通过 `apply(ctx)` 向宿主注册服务、工具、UI 与事件。 |
| **Bundle（包）** | 一组插件与 patch 的分发单位，例如 `sa-base`、`sa-enterprise-cn`、`sa-local-companion`。 |
| **Profile（组合）** | 命名装配：叠加哪些 bundle、安装哪些外部插件、应用哪层 patch。`consumer` / `pro` / `enterprise` / `dev`。 |
| **Capability（能力）** | 面向用户的功能单元，对应现有 `caps[]` 的 id。一个 capability 可由一个或多个插件 `provides`。 |
| **Tool（工具）** | 插件暴露给编排层/Agent 的受控动作，带 JSON Schema 输入输出、数据分级与审批级别。 |
| **Data Class（数据分级）** | `public` / `internal` / `personal` / `secret`，决定快照、云模型、导出、远端的流向。 |
| **Boundary（运行边界）** | `local-companion` / `enterprise-gateway` / `hosted-provider` 三种插件落点。 |
| **Effect（可逆效果）** | 插件注册的路由、定时器、监听器、缓存等副作用；插件卸载时由宿主统一回滚。 |

## 3. 不可分发能力的分类

| 类型 | 代表能力 | 不可分发的本质 | 允许的落点 |
|---|---|---|---|
| 合规 | BUC 会话、CRD、鲲鹏/Devata、AI 表格、微信解密 | 数据/身份不能出企业或不能公开分发 | 企业网关；微信解密仅 `forbidden` |
| 环境 | `dws`、Chrome CDP、launchd、MacMini、Obsidian 路径 | 依赖具体机器与安装 | 本地伴侣 |
| 个人数据 | 客户名单、快照、回复库、`reply-suggest.db` | 属于具体用户，不能混租户 | 本地加密 vault |
| 成本/额度 | QoderCLI、SLS AKSK、LLM Key、QoderWake | 密钥/额度不可共享 | BYOK / 用户自装 runtime |
| 版本 | CRD 接口、`dws` 命令面、SLS 视图 | 内网接口持续漂移 | 版本化适配器 + 兼容声明 |

**判定规则**：只要一项能力同时满足"依赖非公开身份/网络"与"会接触 `internal` 及以上数据"，它就不能进入公开 bundle；只能以企业网关或本地伴侣形态存在。

## 4. 设计原则

### 4.1 能力跟着数据走

插件运行在数据本来就能到达的地方，核心不搬运数据。企业内网能力在企业网关内执行，只回传窄契约结果；本机能力在本地伴侣内执行，只回传用户可见结果。

### 4.2 无特权核心

核心不包含任何单一企业的业务逻辑，也不为任何插件开"后门分支"。所有能力——包括收件箱、任务引擎、模型调用、UI 域——都可以被替换或裁剪。核心只保留四类稳定契约：数据、权限、动作、健康。

### 4.3 组合优于修改

C 端、企业版、个人版是同一套代码的不同 Profile/Bundle 组合，不是三个 fork。企业差异走 `sa.patch.yml` 覆盖层，不允许直接改核心源码。

### 4.4 默认安全、默认降级

- 插件默认无网络、无文件、无子进程、无密钥；
- 写/发/花钱三类动作默认人工确认；
- 任何插件失效，核心保持可用，相关能力隐藏或标记降级；
- 不可信插件不进主进程。

### 4.5 契约先行

manifest、Tool Schema、Data Class、Approval Level、Health 状态先定，再写实现。没有契约的能力不允许进入发行物。

### 4.6 借 DSH 模式，不借 DSH 内核

| DSH 概念 | 本设计对应 | 说明 |
|---|---|---|
| Cordis plugin / `apply(ctx)` | `SaPlugin.apply(ctx)` | 相同生命周期模型 |
| `inject` / `ctx.get` | `inject` / `ctx.get(service)` | 必需服务与可选服务分离 |
| 服务 + 类型化事件 + 可逆效果 | `ctx.tools` / `ctx.events` / `ctx.effects` | 卸载自动回滚 |
| `defineTool` | `ctx.tools.register(descriptor)` | 带数据分级与审批 |
| Profile + Bundle + patch | `sa.profile.yml` + `sa.bundle` + `sa.patch.yml` | 同构装配 |
| 追记式 session log | `actions.jsonl` 动作账本 | 可回放、可审计 |
| 权限策略 + 审批 | `permissions` + `approval` | 动作前确认 |
| `dsh plugin add` | `sa-plugin add` | 安装/签名/锁版本 |
| `--dump-config` | `sa-plugin inspect --tree` | 打印实际装配树 |

**不借**：Cordis 作为工作台内核、DSH 的会话存储作为唯一状态源、DSH v0.1 的内部包路径。DSH 只作为 `runtime.dsh` 插件，经 MCP 暴露/消费工具。

## 5. 总体架构

```
┌────────────────── C-end core（公开发行） ──────────────────┐
│  UI Shell  →  Action/Session Log  →  Task Engine          │
│  Plugin Host（DI / 生命周期 / 热装卸 / 可逆效果）           │
│  Resolver · Permission · Secret Broker · Egress · Audit   │
│  Contract（manifest / tool / data-class / health）         │
└───────┬──────────────────┬──────────────────┬─────────────┘
        │ 本地 IPC          │ 出站 mTLS         │ HTTPS
┌───────▼────────┐  ┌──────▼───────────┐  ┌────▼────────────┐
│ Local Companion│  │ Enterprise Gateway│  │ Hosted Provider │
│ dws / wxkey /  │  │ CRD / 鲲鹏 /      │  │ 飞书 / 邮件 /    │
│ QoderCLI / 文件 │  │ Devata / AITable  │  │ Telegram / 模型 │
└────────────────┘  └──────────────────┘  └─────────────────┘
```

### 5.1 核心组件

| 组件 | 职责 | 不做什么 |
|---|---|---|
| `ui-shell` | 侧栏/页面/Tab/卡片渲染，读数据投影 | 不直接发网络请求、不读凭据 |
| `task-engine` | 收件箱、待办、回复、周报的任务编排 | 不知道具体 IM/CRM 协议 |
| `plugin-host` | 加载/卸载/启停插件，解析依赖，注入 `ctx` | 不含业务逻辑 |
| `resolver` | 能力状态机、依赖图、版本兼容、降级 | 不判断业务价值 |
| `permission` | 安装授权、运行时校验、审批策略 | 不存储明文密钥 |
| `secret-broker` | 句柄换短时 token，按插件/用户/资源限定 | 不把明文交给插件 |
| `egress` | 网络出口白名单、数据分级检查、脱敏 | 不代理任意请求 |
| `audit` | append-only 动作账本，记录谁/哪个插件/什么数据/谁批准 | 不修改历史 |
| `projection` | 把插件结果物化为 `data/*.js` 供 `file://` 页面读取 | 不承载原始敏感数据 |

### 5.2 三种运行边界

| 边界 | 运行位置 | 通信 | 适用 | 关键约束 |
|---|---|---|---|---|
| `local-companion` | 用户桌面（Tauri/Electron 伴侣） | 本机 IPC / 回环 | `dws`、wxkey、QoderCLI、本地文件、探针 | 仅用户显式安装；无云端凭据；可离线 |
| `enterprise-gateway` | 企业内网 | 出站 mTLS + 签名请求 | CRD、鲲鹏、Devata、AI 表格、AgentLoop | 不开入站端口；只回传窄契约；企业密钥签名 |
| `hosted-provider` | 厂商云 / 第三方 SaaS | HTTPS / Webhook | 飞书、企业微信、邮件、Telegram、模型 API | 官方 API；数据最小化；区域合规 |

同一能力可以同时存在多种边界实现，例如钉钉：`channel.dingtalk-official`（托管）优先，`channel.dingtalk-local`（本地 `dws`）作为桌面伴侣。宿主按 Profile 与可用性选择，不能让两个实现同时消费同一事件。

## 6. 插件模型

### 6.1 类型

| kind | 作用 | 示例 |
|---|---|---|
| `source` | 读数据，产出数据契约 | `source.okr`、`source.kunpeng`、`source.local-files` |
| `channel` | 收发 IM/邮件消息 | `channel.feishu`、`channel.wecom`、`channel.email` |
| `action` | 对外写/发/花钱 | `action.send-message`、`action.crd-write` |
| `runtime` | 模型/Agent 执行器 | `runtime.qodercli`、`runtime.dsh` |
| `vault` | 本地加密存储 | `vault.personal` |
| `probe` | 服务探活 | `probe.custom` |
| `ui` | 页面/域/卡片扩展 | `ui.customer-ops` |

### 6.2 生命周期

```
discovered → verified → consent → configured → enabled → (ok | degraded | error)
                                      ↑                         │
                                      └──── disabled / quarantined / incompatible
```

- `install`：校验签名与 manifest → 解析依赖 → 展示权限 → 用户/管理员授权 → 写入 lockfile；
- `enable`：创建 `ctx`，调用 `apply(ctx)`，注册工具/事件/UI/效果 → health 检查；
- `disable`：停止消费事件、隐藏 UI、保留数据；
- `uninstall`：回滚所有 effects，删除路由/定时器/缓存，询问是否保留用户数据；
- 崩溃：宿主捕获 → `quarantined`，其他插件不受影响；连续失败进入退避，不无限重启。

### 6.3 状态机

沿用并扩展现有 5 态：

| 状态 | 含义 | 页面行为 |
|---|---|---|
| `ok` | 正常 | 显示 |
| `degraded` | 部分失败/沿用 last-good | 显示 + 琥珀提示 |
| `unconfigured` | 缺依赖/配置/授权 | 隐藏 + 开通指引 |
| `disabled` | 用户/管理员关闭 | 隐藏 |
| `error` | 已配置但失败且无 last-good | 隐藏或红提示 |
| `quarantined` | 签名/权限/崩溃隔离 | 隐藏 + 安全提示 |
| `incompatible` | `apiVersion` / `minHost` 不满足 | 隐藏 + 升级提示 |

## 7. Manifest 规范

插件以 npm 包分发，`package.json` 增加 `sa` 段；也可用独立 `sa.plugin.json`。宿主只认 manifest，不读插件内部结构。

```json
{
  "name": "@sa/plugin-okr",
  "version": "0.1.0",
  "type": "module",
  "main": "./dist/index.js",
  "files": ["dist", "references", "sa.plugin.json"],
  "sa": {
    "apiVersion": 1,
    "kind": "source",
    "bundle": "sa-enterprise-cn",
    "inject": ["http", "secrets", "audit", "events"],
    "optionalInject": ["cache"],
    "provides": ["source.okr", "tool.okr.read"],
    "requiresPlugins": [],
    "dataClass": "internal",
    "permissions": {
      "network": ["https://crd.example.com"],
      "fs": [],
      "subprocess": false,
      "secrets": ["buc.session"],
      "actions": ["read"],
      "modelEgress": []
    },
    "config": { "$ref": "./config.schema.json" },
    "distribution": {
      "visibility": "enterprise",
      "platforms": ["darwin", "win32", "linux"],
      "minHost": "2.0.0",
      "signature": "ed25519:<base64>"
    },
    "ui": { "pages": ["okr"], "slots": ["health.plugins"] },
    "onboarding": { "fix": "references/okr.md", "risk": "low" },
    "limits": { "timeoutMs": 15000, "memoryMb": 256, "concurrency": 2 }
  }
}
```

字段规则：

- `apiVersion`：宿主契约大版本；不匹配 → `incompatible`。
- `kind`：决定宿主注入哪些服务与 UI 槽位。
- `inject`：必需服务；缺失则不执行 `apply`，状态 `unconfigured`。
- `optionalInject`：可选服务；通过 `ctx.get()` 获取，缺失时插件自行降级。
- `provides`：服务/工具名，全局唯一；冲突拒绝安装。
- `permissions`：安装时逐项展示；未声明即拒绝。
- `dataClass`：插件产出的最高数据级别；宿主据此限制快照/模型/导出。
- `distribution.visibility`：`public` / `verified` / `enterprise` / `local` / `forbidden`。
- `distribution.signature`：发布时生成；企业 registry 可用组织密钥。
- `limits`：宿主强制超时、内存、并发；超限隔离。

## 8. Host API v1

### 8.1 插件入口

```ts
export const name = '@sa/plugin-okr'
export const inject = ['http', 'secrets', 'audit', 'events']
export const optionalInject = ['cache']
export const provides = ['source.okr', 'tool.okr.read']

export function apply(ctx) {
  ctx.effects.add(() => {
    // 清理路由/定时器/监听器；卸载时自动执行
  })

  ctx.tools.register({
    name: 'okr.read',
    description: '读取当前用户的 OKR 周期与目标',
    inputSchema: OkrQuerySchema,
    outputSchema: OkrSchema,
    dataClass: 'internal',
    approval: 'none',
    idempotent: true,
    timeoutMs: 8000,
    async execute(args, exec) {
      const token = await ctx.secrets.use('buc.session')
      return ctx.http.get('/api/okr', { token, signal: exec.signal })
    },
  })
}
```

### 8.2 `ctx` 服务

| 服务 | 能力 | 强制约束 |
|---|---|---|
| `ctx.config` | 读插件配置 | 只读，schema 校验 |
| `ctx.secrets` | `use(handle)` 换短时 token | 只返回句柄/短期令牌，不回显明文 |
| `ctx.http` | 出站请求 | 仅 manifest 声明的 origin/method；超时/大小限制 |
| `ctx.fs` | 文件读写 | 仅声明根目录；禁止路径穿越；默认只读 |
| `ctx.tools` | 注册工具 | 名称唯一；schema 必填；数据分级必填 |
| `ctx.events` | 发布/订阅类型化事件 | 事件带 `dataClass`；跨插件默认禁止传原始正文 |
| `ctx.effects` | 注册可逆效果 | 卸载时逆序执行；异常隔离 |
| `ctx.audit` | 写动作账本 | 只追加；宿主补全调用者/审批信息 |
| `ctx.log` | 结构化日志 | 自动脱敏 token/Cookie/手机号等 |
| `ctx.get(name)` | 可选服务 | 未注入返回 `undefined` |

### 8.3 Tool 契约

```ts
type ToolDescriptor = {
  name: string
  description: string
  inputSchema: object
  outputSchema: object
  dataClass: 'public' | 'internal' | 'personal' | 'secret'
  approval: 'none' | 'confirm' | 'admin'
  idempotent?: boolean
  timeoutMs?: number
  execute(args: unknown, exec: ToolExec): Promise<unknown>
}

type ToolExec = {
  signal: AbortSignal
  agent?: { id: string; session?: unknown }
  session?: { id: string }
  approval?: { id: string; by: string; at: string }
}
```

宿主在调用前后各做一次校验：入参 schema、出参 schema、数据分级、审批凭证。校验失败按插件错误处理，不把脏数据交给下游。

### 8.4 UI 贡献

- `ui.pages`：声明该插件可启用的页面 id；页面本体仍由 UI bundle 提供，插件只供数据与动作。
- `ui.slots`：可插入 `topbar.health`、`inbox.filters`、`customer.card` 等命名槽位。
- 插件不直接注入 HTML；如需自定义视图，提供独立模块，由宿主放进 CSP sandbox 的 iframe/worker。

## 9. 权限、数据分级、审批与审计

### 9.1 权限项

| 权限 | 取值 | 默认 | 说明 |
|---|---|---|---|
| `network` | origin 列表 | `[]` | 只允许 HTTPS；企业网关可配 mTLS |
| `fs` | 目录列表 | `[]` | 解析真实路径后校验根目录 |
| `subprocess` | boolean | `false` | 仅本地伴侣可申请 |
| `secrets` | handle 列表 | `[]` | 只能 `use`，不能读值 |
| `actions` | `read/draft/write/send/spend/admin` | `[read]` | 动作能力 |
| `modelEgress` | dataClass 列表 | `[]` | 允许送往模型的最大级别 |

### 9.2 数据分级流向

| dataClass | 落快照 | 云模型 | 导出 | 远端插件 | 说明 |
|---|---|---|---|---|---|
| `public` | 允许 | 允许 | 允许 | 允许 | 公开案例、公开资讯 |
| `internal` | 仅派生/白名单字段 | 仅 `modelEgress` 声明且经宿主过滤 | 需确认 | 允许窄契约 | 客户、OKR、项目 |
| `personal` | 默认不允许 | 仅本地模型或用户显式授权 | 用户可导出/删除 | 默认不允许 | 客户名单、回复库 |
| `secret` | 禁止 | 禁止 | 禁止 | 禁止 | 凭据、Cookie、AKSK |

宿主在执行模型调用、写快照、导出、远端请求四个出口统一检查；插件自述不算数。

### 9.3 审批矩阵

| 动作 | 默认 | 说明 |
|---|---|---|
| `read` | 无需确认 | 仅限已授权数据域 |
| `draft` | 无需确认 | 只生成草稿，不对外 |
| `write` | 逐次确认（可批量策略） | 回写 CRM/表格/文件 |
| `send` | 逐条确认 + 预览 | IM/邮件对外发送 |
| `spend` | 配额 + 确认 | 模型、云资源、付费 API |
| `admin` | 宿主专用 | 安装/授权/策略变更 |

企业管理员可在 policy 中预批准低风险 `write`，但 `send` 与 `spend` 默认仍逐条确认；这是现有 reply 红线的延续。

### 9.4 审计

`actions.jsonl` 追加记录：

```json
{
  "seq": 1841,
  "at": "2026-11-16T12:00:00+08:00",
  "actor": { "type": "user", "id": "u_123" },
  "plugin": "@sa/plugin-okr",
  "tool": "okr.read",
  "dataClass": "internal",
  "argsHash": "sha256:...",
  "approval": null,
  "result": "ok",
  "durationMs": 412
}
```

- 正文不落账本，只落 hash 与元数据；
- 支持按插件/工具/用户/时间回放；
- 与现有 `~/.open-workbench/logs/actions.jsonl` 合并，保留压缩与轮转策略。

## 10. 分发与供应链

### 10.1 Bundle / Profile

| Bundle | 内容 | 发行对象 |
|---|---|---|
| `sa-base` | host、UI shell、任务引擎、vault、审计、模型网关 | 所有 |
| `sa-cn-im` | 飞书、企业微信、微信客服、钉钉官方、邮件（中国区） | C 端中国 |
| `sa-global-im` | 邮件、Telegram、WhatsApp、Slack、Discord | C 端海外 |
| `sa-models` | 公共模型 provider、BYOK | 所有 |
| `sa-enterprise-cn` | CRD、鲲鹏、Devata、AI 表格、AgentLoop、企业网关 | 企业私有 |
| `sa-local-companion` | `dws`、wxkey、QoderCLI、本地文件、探针 | 个人高级 |
| `sa-dev` | 示例插件、插件模板、调试工具 | 开发者 |

Profile 示例：

```yaml
# sa.profile.yml
profile: consumer
bundles:
  - sa-base
  - sa-cn-im
  - sa-models
plugins: []
patch: ./sa.patch.yml
```

### 10.2 可见性与签名

| visibility | 含义 | 分发 |
|---|---|---|
| `public` | 社区可安装 | 公共 registry，签名 + 审核 |
| `verified` | 官方认证 | 公共 registry，官方密钥 |
| `enterprise` | 企业私有 | 企业 registry，组织密钥 |
| `local` | 用户本机 | 本地安装，风险确认 |
| `forbidden` | 禁止分发 | 不进入 registry；仅保留研究分支 |

签名使用 ed25519；lockfile 固定 `name@version` + integrity。安装时校验签名、`apiVersion`、`minHost`、平台；升级保留旧版本以便回滚。

### 10.3 公开产物的硬约束

C 端公开构建必须满足：

- 不含 `sa-enterprise-cn` / `sa-local-companion` 的任何代码与默认配置；
- 不含内网域名、客户名、工号、AKSK、Cookie、本机路径；
- 零插件启动不报错、不出现空卡、不出现"未配置"红字；
- `no_personal` 扫描扩展到插件 manifest、lockfile、示例数据。

## 11. 迁移方案

### 11.1 `caps[]` → manifest

现有 `caps` 字段的映射：

| 现有字段 | 新字段 | 说明 |
|---|---|---|
| `id` | `capability.id` | 保留用户可见的能力 id |
| `t` / 描述 | `capability.title` | UI 名称 |
| `requires.bins` | `permissions.subprocess` + `env.bins` | 可执行文件探测 |
| `requires.modules` | `env.modules` | Python/Node 模块 |
| `requires.config` | `config` schema | 配置键 |
| `requires.files` | `permissions.fs` | 文件依赖 |
| `requires.cred` | `permissions.secrets` | 凭据句柄 |
| `requires.session` | `env.sessions` | OA/dws 会话（OA 链接与浏览器由用户在个人中心配置） |
| `requires.cap` | `requiresPlugins` | 能力依赖 |
| `requires.bridge` | `env.host` | 宿主/伴侣 |
| `pages` | `ui.pages` | 页面显隐 |
| `fix` | `onboarding.fix` | 修复指引 |

`doctor` 继续物化 `data/_caps.js`，但数据来源改为 resolver 的实时结果；页面侧 `SA.cap()` API 不变，保证零回归。

### 11.2 bridge → host

`scripts/bridge.js` 拆成：

- `host-daemon`：进程、端口、鉴权、静态服务、plugin RPC；
- `plugin routes`：每个插件注册自己的 `/plugin/<id>/...` 路由；
- `mcp service`：宿主把已注册工具自动暴露为 MCP tools，保留现有 `owk_` key/审计；
- `projection`：插件结果经数据分级检查后物化 `data/*.js`。

### 11.3 分阶段

| 阶段 | 内容 | 交付 | 验收 |
|---|---|---|---|
| P0 | 契约与宿主内核 | manifest schema、resolver、lifecycle、permissions、audit、CLI、示例插件 | 单测全绿；零插件启动；安装/卸载/回滚可演示 |
| P1 | 低风险插件与 C 端净版 | `probe`、`cases`、`industry`、`qwc`、`runtime.qodercli`；公开构建脚本 | 公开产物无内网标识；2 插件 3 分钟装完；崩溃隔离 |
| P2 | 企业网关与私有 registry | mTLS、签名、企业 bundle、CRD/鲲鹏/Devata/AITable/AgentLoop 迁移 | 企业不开入站端口；BUC 短时 token；数据分级生效 |
| P3 | 渠道与运行时生态 | 飞书/企微/微信客服/邮件/Telegram；DSH/QoderWake runtime；市场审核 | 端到端收发；审批与账本；第三方插件可安装 |

## 12. 独立仓库与工程结构

实现放在独立 Git 项目 `sa-plugin-host`，不污染 `open-workbench` 静态站。当前结构（v0.1）：

```
sa-plugin-host/
  README.md
  AGENTS.md                  # Multica 小队工作约定
  package.json               # ESM，Node >= 22，零运行时依赖
  sa.profile.yml             # consumer 默认装配
  schemas/
    plugin.schema.json
    bundle.schema.json
    tool.schema.json
  src/
    index.js
    contract/
      manifest.js            # 校验/归一化
      profile.js             # 受限 YAML 解析
      bundles.js             # bundle → 插件清单
      schema.js              # JSON Schema 子集校验
      hash.js                # 稳定序列化 / 入参 hash / 脱敏
      errors.js
    host/
      host.js                # 生命周期、装配、故障隔离
      resolver.js            # 依赖图、能力状态、版本兼容
      permissions.js         # 网络/文件/密钥/动作裁决
      secrets.js             # 句柄代理（v0 内存实现）
      services.js            # config / http / fs
      tools.js               # 工具注册、审批、超时
      events.js              # 类型化事件
      effects.js             # 可逆效果
      audit.js               # JSONL 账本
      projection.js          # 数据分级四出口
      loader.js              # 目录加载 / manifest 读取
      log.js                 # 结构化日志 + 脱敏
    sdk/
      index.js               # definePlugin / defineTool
    cli/
      sa-plugin.js           # doctor/list/add/remove/inspect/tools/call/dump-config
  plugins/
    example-hello/           # source + 工具 + 可逆效果
    example-notify/          # channel + confirm 级发送
  profiles/
    dev.profile.yml
    pro.profile.yml
    enterprise.profile.yml
  test/                      # node:test，56 项
  docs/
    design.md                # 本文副本
    host-api.md
    plugin-authoring.md
    migration.md
```

工程约定：

- Node >= 22，纯 ESM，零运行时依赖；测试用 `node:test`；
- 所有 manifest 变更必须同步 `schemas/` 与测试；
- 插件不得直接写 `data/`、不得读明文凭据、不得绕过 `ctx.http`；
- 分支 `feature/<issue>-<slug>`，PR 合入 `master`，禁止直推；
- 每个 PR 必须包含：单测、`node --check`、README/契约更新（如适用）。

### 12.1 交付状态

- v0.1（P0 骨架）已提交：默认分支 `master`，起始提交 `7119872`；56 项单测通过，干净环境空装 `doctor` 正常。
- 已覆盖：manifest 校验、七态生命周期、依赖解析、权限/凭据代理、审批、审计、数据分级四出口、CLI、示例插件与契约测试。
- 待硬化（P0-H）：依赖环检测、worker 隔离、lockfile integrity、审计回放、契约夹具。
- P1–P3 已拆单至 Multica「SA Plugin Host」，工单 TEA-253…TEA-259，统一指派研发小队。

## 13. 路线图与工单拆分

Multica 项目：**SA Plugin Host**；小队：**研发小队**（Mika 主导，狗头军师、普通牛马、代码 CR 专家）。

| 工单 | 内容 | 依赖 | 验收 | 状态 |
|---|---|---|---|---|
| P0-1 | manifest schema + 校验 + 归一化 | — | 合法/非法样例各 10 条；错误可定位 | v0.1 已交付；夹具待补 |
| P0-2 | host kernel + resolver + 生命周期 | P0-1 | 安装/启用/禁用/卸载/回滚；依赖环检测 | v0.1 已交付；环检测待补 |
| P0-3 | permissions + secret broker + audit | P0-2 | 未授权网络/文件/密钥被拒绝；账本可回放 | v0.1 已交付；回放待补 |
| P0-4 | CLI `doctor/list/add/remove/inspect/call` | P0-2/3 | JSON 输出稳定；空装配可运行 | v0.1 已交付 |
| P0-5 | 示例插件 + 契约测试 | P0-2/3 | 示例可安装、调用、卸载；CI 绿 | v0.1 已交付，56 项单测 |
| P0-H | 依赖环、worker 隔离、lockfile integrity、审计回放 | P0 | 拒绝路径测试齐全；干净 HOME 全链路 | TEA-253，进行中 |
| P1-1 | bridge/MCP 适配器 | P0 | 宿主工具暴露为 MCP；现有 `owk_` 鉴权兼容 | TEA-254，待启动 |
| P1-2 | `caps → manifest` 生成器 | P0-1 | 17 项 caps 全部生成；`_caps.js` 口径不变 | TEA-255 |
| P1-3 | 低风险插件抽取（probes/cases/industry/qwc/qodercli） | P1-2 | 每项独立安装；缺失即隐藏 | TEA-256 |
| P1-4 | C 端净版构建与隐私扫描 | P1-3 | 零内网标识；零插件无报错 | TEA-257 |
| P2 | 企业网关 + 私有 registry + 内网插件迁移 | P1 | 不开入站端口；签名可回滚；数据分级生效 | TEA-258 |
| P3 | 渠道插件 + runtime 插件 + 市场 SDK | P1 | 端到端收发；审批账本；第三方可撤回 | TEA-259 |

排期建议：P0 两周、P1 四周、P2 六到八周、P3 按渠道商务进度。每个阶段结束做一次"净版构建 + 空环境安装"回归。

## 14. 验收标准

### 14.1 功能

- 零插件启动：首页可打开、无 JS 报错、无空卡、无"未配置"红字。
- 安装一个插件 ≤ 90 秒（含授权），两个插件 ≤ 3 分钟。
- 插件禁用/卸载后：路由、定时器、监听器、UI 槽位全部清理；无孤儿进程。
- 插件崩溃：宿主存活，状态 `quarantined`，其他插件与页面不受影响。

### 14.2 安全

- 未声明 `network` 的插件发起请求被拒绝；未声明 `fs` 的读文件被拒绝；未声明 `secrets` 的 `use` 被拒绝。
- `secret` / `personal` 数据不能进入云模型、快照、导出、远端插件；四个出口均有测试。
- `send` / `write` / `spend` 默认产生审批记录；账本可按插件回放。
- 公开构建通过 `no_personal` 扩展扫描；无内网域名、客户名、工号、密钥、本机路径。

### 14.3 兼容

- 现有 `caps` 17 项在迁移后状态与页面显隐一致；`SA.cap()` API 不变。
- MCP 现有 20 个只读工具在宿主化后契约不变（名称、参数、鉴权）。
- `skill/` 安装流程可安装宿主与默认 profile；`doctor --json` 输出兼容。

## 15. 风险与反模式

| 风险 | 缓解 |
|---|---|
| 过度插件化导致依赖地狱 | UI/域用粗粒度 bundle；只有数据/动作/渠道拆插件；核心服务保持稳定 |
| 插件供应链攻击 | 签名、lockfile、审核、worker 隔离、默认无网络/文件 |
| DSH v0.1 破坏性变更 | 只经 MCP 集成，锁版本；不把 Cordis 当内核 |
| 安装疲劳，C 端首启无价值 | 默认 profile 自带公共渠道与示例；插件是增强，不是门槛 |
| 企业 IT 审批周期长 | 离线 `.sapkg`、组织签名、私有 registry、无入站端口 |
| 数据经模型/导出泄漏 | dataClass + 四出口强制 + 审计；`internal` 默认不出云 |
| 插件作者体验差 | SDK、模板、`sa-plugin dev` 热重载、契约测试、错误定位 |
| 旧 `caps` 与 manifest 双源漂移 | manifest 为唯一源，`_caps.js` 只做投影；生成器 + 一致性测试 |

**反模式**：

- 按页面拆插件（33 页 → 33 个插件）；
- 插件直接读写 `data/` 或 `~/.open-workbench/*`；
- 插件拿到明文 Cookie/AKSK；
- 用 `features.on` 强行显示未配置能力；
- 把企业定制写成核心分支；
- 把"支持多少插件"当作产品价值。

## 16. 开放决策

| # | 决策 | 建议 | 影响 |
|---|---|---|---|
| D1 | 宿主实现语言 | Node ESM + JSDoc，零运行时依赖 | 与现有栈一致；TypeScript 可在 P1 评估 |
| D2 | 本地伴侣形态 | Tauri 优先，Electron 备选 | 安装包体积、系统权限、自动更新 |
| D3 | 企业网关协议 | MCP over HTTPS + mTLS | 复用现有 MCP 客户端；需企业网关实现 |
| D4 | 签名体系 | ed25519 + 组织密钥 | 供应链安全；需密钥托管流程 |
| D5 | 公开 registry | 自建静态 registry + npm 镜像 | 审核、撤回、统计 |
| D6 | DSH 集成深度 | 仅 MCP 工具桥接，v1 不嵌 Cordis | 降低预览版风险 |
| D7 | 数据分级默认值 | `internal` 默认不出云 | 影响模型体验与成本 |

## 附录 A · 现有能力 → 插件边界

| 现有能力 | 插件 id | kind | 边界 | visibility | 数据策略 |
|---|---|---|---|---|---|
| OKR / CRD | `@sa/plugin-okr` | source | enterprise-gateway | enterprise | 只回传 OKR 结构，BUC 不出网关 |
| 客户池 / 鲲鹏 | `@sa/plugin-kunpeng` | source | enterprise-gateway | enterprise | 只回传画像/关联结论 |
| PPL / Devata | `@sa/plugin-ppl` | source | enterprise-gateway | enterprise | 白名单字段 |
| 钉钉 dws | `@sa/plugin-dingtalk-local` | channel | local-companion | local | 本机会话；正文不落快照 |
| 钉钉官方 | `@sa/plugin-dingtalk` | channel | hosted-provider | verified | 官方 API；最小化 |
| 微信解密 | `@sa/plugin-wechat-local` | source | local-companion | forbidden | 不公开分发；默认不加载 |
| AI 表格 | `@sa/plugin-aitable` | source | enterprise-gateway | enterprise | 只读投影 |
| AgentLoop / SLS | `@sa/plugin-agentloop` | source | enterprise-gateway | enterprise | AKSK 托管；短时 token |
| QoderCLI | `@sa/plugin-runtime-qodercli` | runtime | local-companion | local | 用户自装；额度自担 |
| QoderWake | `@sa/plugin-runtime-qoderwake` | runtime | local-companion | local | 本机 daemon |
| DSH | `@sa/plugin-runtime-dsh` | runtime | local-companion | local | MCP 双向；版本锁定 |
| ECS/MacMini 探针 | `@sa/plugin-probe` | probe | local-companion | local | 只探活 |
| Obsidian / 本地文件 | `@sa/plugin-local-files` | source | local-companion | local | 目录白名单 |
| 案例库 / OSS / Aone | `@sa/plugin-cases` | source | enterprise-gateway | enterprise | 私有桶签名 |
| 回复/收件箱 | core capability | — | core | public | 候选不存正文 |
| 个人 vault | `@sa/plugin-vault` | vault | local-companion | local | 加密、可导出删除 |

## 附录 B · 公开构建检查清单

- [ ] `sa-enterprise-cn` / `sa-local-companion` 代码与配置不在包内
- [ ] 无内网域名、IP、客户名、工号、AKSK、Cookie、本机路径
- [ ] 零插件启动无报错、无空卡
- [ ] 默认 profile 可完成"授权一个渠道 → 看到收件箱"
- [ ] `no_personal` 扫描覆盖 manifest/lockfile/示例
- [ ] 安装/卸载/回滚在干净 HOME 下通过
- [ ] MCP 只读工具契约不变
- [ ] 审批与账本在 `send/write/spend` 路径生效
