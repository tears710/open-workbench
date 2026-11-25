# 04 · IM 运行面

> 本文回答：消息怎么进来、何时触发、用谁的上下文回答、如何保证不串群、草稿怎么放行、失败怎么兜底。
> 运行面参考 im-monitor 的采集/触发/投递链路，以及 open-workbench 的草稿放行与口径拦截。

## 1. 渠道能力矩阵

| 渠道 | 读取 | 草稿 | 机器人发送 | 本人身份发送 | 事件 | 首期 |
|---|---|---|---|---|---|---|
| 钉钉 | DWS 事件 + 补偿扫描 | 本地 | 群机器人 Webhook / 应用机器人 | 本人身份 + AI 角标 | Stream / 事件长连接 | ✓ |
| 飞书 | Lark CLI 轮询（监控群批量） | 本地 | Webhook | 不支持 | 轮询 | ✓ |
| 微信 | 本地 sidecar（解密 + OCR） | 本地 | 无稳定通道 | 无 | 本地轮询 | 只读 |
| 邮件 | Microsoft Graph / IMAP | 本地 | Graph / SMTP | 本人 mailbox | 轮询 | 可选 |
| 通用 Webhook | 无 | 本地 | HTTP POST | 由目标决定 | 入站 Webhook | 可选 |

规则：

- **读、草拟、发送三权分离**：读取用于上下文，草拟不对外，发送逐条确认；
- 渠道连接器内的 `send` 默认拒绝（`IM_SEND_UNSUPPORTED`），对外发送统一走出站队列；
- 微信只读，不承诺发送；需要答疑时走「云端推理 + 本机审核 + OCR 投递」的既有链路，且严格 cloud-only；
- 每个渠道的凭据按 scope 托管，禁止跨群复用。

## 2. 采集与入库

### 2.1 统一归一化

```text
NormalizedMessage {
  channel, conversationId, conversationType(group|private),
  messageId, senderId, senderName, senderRealWorkNo?,
  mentionedUsers[], contentType(text|image|file|card|voice),
  content, replyTo?, sentAt, rawPayloadRef?
}
```

- 正文只在本地库；`rawPayload` 只存引用/路径，不进快照；
- 发送者身份用于隔离与审计；本人真实工号仅在有审计需求时记录。

### 2.2 去重

- 数据库唯一键：`(channel, message_id)`；
- 内存 LRU + 数据库双层去重；
- 飞书/工单等平台的原生消息 id 用触发器保证幂等；
- 微信实时与历史双写合并时，以更完整的一条为准；
- 去重命中不触发 Agent，但更新会话活跃时间。

### 2.3 入库顺序

```
验签 → 去重 → 归一化 → 事务写入 messages → 提交后触发事件（DB id 窗口）
```

- 事件在事务提交后触发，避免「查到未提交消息」；
- 执行中到达的新消息合并到下一窗口，不打断当前 Run；
- 原始 JSONL 可选开启，仅本地、0600、保留 7 天。

### 2.4 补偿扫描

- 钉钉：事件长连接 + 每 30 秒 reconcile 扫描；事件失败按 `retry_after` 退避；
- 飞书：监控群每 15 秒、普通群每 60 秒批量查询，每批 ≤ 10 群，带配额保护与退避；
- 微信：sidecar 轮询间隔可配；
- 补偿扫描与事件消费共用去重表，重复消息不重复触发。

## 3. 触发

### 3.1 触发方式

| 方式 | 默认 | 适用 | 说明 |
|---|---|---|---|
| `mention` | ✓ | 客户群/内部群 | 只响应 @机器人 或 @人格别名 |
| `keyword` |  | 内部群 | 关键词命中；需显式开启 |
| `all` |  | 仅内部群 | 所有消息；默认禁用，需二次确认 |
| 私聊入站 |  | 个人助手/代答 | 按 `owner + sender` 隔离会话 |
| 定时任务 |  | 提醒/汇总 | 与消息触发分离，单独审计 |
| 人工立即执行 |  | 调试 | 不进入群发送，默认 dry-run |

### 3.2 触发闸门

```
消息命中触发方式
  → 绑定 active
  → 值班时段内（quiet hours 之外）
  → 未超过 cooldown（默认 60s/群）
  → 未超过速率（默认 10 条/小时/群）
  → 发送者不是机器人/未带 AI 标记
  → 消息不是纯表情/寒暄（可配）
  → 通过
```

- `minConfidence`（默认 0.65）用于过滤低置信触发；低于阈值记 `skipped`，不打扰用户；
- 同一群串行处理；跨群并发受全局配额限制；
- 一次触发最多合并 20 条消息，避免刷屏。

### 3.3 触发来源审计

每次 Run 记录 `triggerSource`：`group_msg | private_msg | schedule | manual | quote_resume | platform_resume`。

## 4. Binding 解析

```
按 (workspace, channel, conversationId) 查找非 left 的 Binding
  → 校验 twinVersion 仍发布
  → 校验 mode / trigger / oncall
  → 计算本次运行时挂载子集（能力 ∩ 部署 ∩ 本群）
  → 加载 Session（无则新建，版本钉住）
```

规则：

- 一个群只能有一个主分身；多分身抢答直接拒绝；
- 绑定客户键与群类型不匹配时拒绝（例如客户群绑定到内部群模板）；
- 值班人缺失时默认 `draft`，不允许自动回复；
- 绑定配置变更产生新的 `configHash`，旧会话继续按旧版本运行，直到显式迁移或关闭。

## 5. 运行时上下文

群消息进入模型前只允许以下内容：

1. 系统安全契约（不可编辑）；
2. 人格三文件（按预算截断，去个人化）；
3. 已发布的 internal 结论（带证据、在有效期内）；
4. 本次挂载的知识库/案例/事实子集（带引用）；
5. 当前群的最近 N 条消息（只在内存，不跨群）；
6. 允许的工具说明与技能；
7. 输出协议（AgentReport JSON）。

禁止：

- 其他群的任何内容；
- 个人记忆、个人 OKR、日报、单聊、同事关系；
- 未发布的结论、未授权的知识空间；
- 明文凭据或内部链接。

## 6. Guard 链

按顺序执行，任一步可拦截：

| 步骤 | 检查 | 命中动作 |
|---|---|---|
| G1 数据级 | 上下文与输出是否超过 Binding 上限 | 拒绝生成 |
| G2 注入 | 群消息是否包含指令式内容 | 作为数据处理，剥离指令；记录 |
| G3 口径 | 报价、折扣、承诺、交付时间、POC 对客、卡型 | 不生成对外文本，直接 `intercepted` |
| G4 引用 | 事实性陈述是否有可点引用 | 无引用 → 转人工或明确「不确定」 |
| G5 敏感 | 手机号、邮箱、内部域名、Token、客户名单 | 脱敏或拦截 |
| G6 身份 | 是否明示 AI、是否冒充本人 | 渲染层强制追加 AI 标识 |
| G7 长度/语言 | 超长、语言不符、格式错误 | 截断/重写/拒绝 |
| G8 成本 | 本次或当日预算 | 降级为草稿或暂停 |

口径拦截是硬规则：命中即 `intercepted`，不允许模型「委婉报价」。

## 7. 输出协议

模型必须返回 `AgentReport` JSON（见 [schemas/agent-report.schema.json](schemas/agent-report.schema.json)）：

```json
{
  "schema": "nexus.agent-report/1",
  "decision": "reply",
  "confidence": 0.82,
  "draft": {
    "text": "根据部署文档，建议采用……",
    "language": "zh-CN",
    "citations": [{ "label": "部署文档", "url": "https://..." }]
  },
  "reason": "命中知识库部署章节，引用完整",
  "memoryWrites": [],
  "contextRefs": [{ "itemId": "ci_...", "contentHash": "sha256:..." }],
  "toolCalls": [{ "tool": "kb.search", "status": "ok", "ms": 320 }],
  "sent": false
}
```

`decision` 枚举：

| 值 | 含义 |
|---|---|
| `reply` | 生成可发送草稿 |
| `ask_private` | 私聊向本人求证 |
| `ask_human` | 需要本人/值班人介入 |
| `ask_private_card` | 私聊发送确认卡片，等待本人选择 |
| `notify_private` | 仅通知本人，不发群 |
| `platform_events` | 只回平台事件（入群、变更等），不回答业务问题 |
| `no_reply` | 不回复（寒暄/无关/机器人消息） |
| `delegated` | 转交其他分身/流程，不直接发送 |

- `sent` 必须为 `false`；模型不得自投递；
- `citations` 中的链接必须来自上下文，不允许编造；
- `memoryWrites` 只是候选，平台校验后落库并返回回执；
- 解析失败按 `ask_human` 处理，不猜测。

## 8. 草稿与发送

### 8.1 状态机

```
draft_ready → approved → sending → sent
      │           │          └→ failed（可重试/不可重试）
      ├→ ignored
      ├→ expired（24h）
      └→ intercepted / handoff
```

### 8.2 逐条确认

- 每条草稿单独审批，凭证绑定 `contentHash`；
- 编辑草稿使旧审批失效；
- 批次发送时只要有一条未确认，整批拒绝；
- 发送总闸默认关闭，只由本机 CLI/Console 显式开启；
- 幂等键在草稿创建时生成并持久化，重试复用；
- 对外正文由渲染层统一追加 AI 标识，渠道连接器无法绕过。

### 8.3 身份与凭据

| 模式 | 适用 | 凭据 | 风险 |
|---|---|---|---|
| 机器人身份 | 客户群/内部群 | 渠道凭据（webhook/应用机器人） | 需明示 AI；群管理员确认 |
| 本人身份 + AI 角标 | 降级/接管 | 本人会话（`dws chat send`） | 必须保留 AI 角标；不可冒充 |

- 每群独立 Vault，防止 webhook/secret 串群；
- Vault 轮转时旧凭据失效，绑定进入 `degraded`，提示重新授权；
- 凭据不出现在浏览器、Prompt、群消息、审计正文。

### 8.4 投递失败

| 失败 | 处理 |
|---|---|
| 网络/限流/5xx | 按幂等键重试，指数退避；超过次数转人工 |
| 401/403 | 绑定 `degraded`，通知 owner 重新授权 |
| 群不存在/被移出 | 绑定 `paused`，不重试 |
| 内容被渠道拒绝 | 记录错误码，转人工改写 |
| 超时但可能已发送 | 标记 `unknown`，不自动重试；对账后人工确认 |

## 9. 接管与求答

### 9.1 待接管队列

来源：

- `intercepted`（口径/敏感）；
- `ask_human`；
- 低置信/无引用；
- 客户情绪/投诉；
- 连续追问超轮次；
- 渠道异常。

队列字段：群、客户、问题摘要、等待时长、紧急度、建议回答、已检索引用。

### 9.2 接管

- 接管后该线程机器人静默，人用「本人身份 + AI 角标」继续；
- 人能看到机器人的检索引用与工具结果；
- 结束时可「交还机器人」或「关闭线程」；
- 接管原因必填（`policy / knowledge / emotion / other`），进入周报与知识缺口。

### 9.3 求答

- `ask_private`：私聊向 owner 求证；等待回复期间群内可回执「我确认一下」；
- `ask_private_card`：以卡片形式向本人求证，适合结构化选择；
- 超时未回复 → 群内转人工或明确「稍后回复」，不编造。

## 10. 会话

- 一个 Binding 一条主 Session；跨群不复用；
- Session 创建时固定 TwinVersion 与 HarnessProfile；
- 云端会话映射：`cloudAgentId / cloudEnvId / cloudSessionId / cursor`；
- 轮次/时长/token 超限：生成带引用的摘要，开新 Session；
- 409「正在处理」：新建会话并重发一次；仍失败转人工；
- 节点重启：按游标补事件；未知结果保持 pending，人工对账；
- 会话关闭保留映射与引用索引 30 天，供审计回溯。

## 11. 渠道适配器契约

```ts
interface ChannelAdapter {
  id: string
  capabilities: { read: boolean; draft: boolean; sendBot: boolean; sendSelf: boolean }
  verify(req): Promise<VerifiedEvent | null>
  normalize(event): Promise<NormalizedMessage[]>
  send(payload: OutboundPayload, ctx): Promise<SendResult>
  health(): Promise<ChannelHealth>
}
```

约束：

- `send` 只接受出站队列的已确认载荷；
- 适配器不得直接读凭据明文，只能经宿主注入的 scope token；
- 适配器不得写业务库，只回传归一化结果与发送结果；
- 同一渠道同一会话只允许一个写入实现，避免双发。

## 12. 失败与降级

| 失败 | 用户感知 | 系统行为 |
|---|---|---|
| 采集断流 | 消息延迟 | 补偿扫描；超阈值标 `degraded` |
| 触发过多 | 回复慢 | 合并窗口、限流、排队；超时回执 |
| Harness 超时 | 「正在查」 | 10 秒草稿目标、20 秒转人工；不重复发送 |
| 引用为空 | 「我确认一下」 | 不编造；转人工；记缺口 |
| 口径命中 | 不回复 | 转人工；审计留痕 |
| 发送总闸关闭 | 草稿堆积 | 提示本机开启；不自动打开 |
| 机器人被移出群 | 绑定异常 | 暂停、通知、可重新入驻 |
| 成本超限 | 自动回复暂停 | 降级草稿；通知 owner |

### 12.1 首响预算

- 2 秒内回执（收到）；
- 10 秒内给出草稿或答案；
- 20 秒未完成转人工并说明；
- 所有回执与最终回复都走同一会话，不重复发送。

## 13. 群管理（只读）

- 群目录复用采集侧台账：群名、客户绑定、活跃窗口、@我、群内待办；
- 分身在驻状态、模式、挂载摘要、今日运行、健康灯；
- 不支持成员名单、踢人、公告、群文件；
- 群名变更、客户解绑、群解散都触发绑定健康检查与通知；
- 演示/对外模式对群名、客户名、数值统一脱敏。
