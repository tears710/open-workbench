# 08 · API 与契约

> 本文是接口面的规范性说明。机器可读字段以 [schemas/](schemas/) 为准；错误码是稳定契约，客户端不得按文案匹配。

## 1. 约定

### 1.1 基础

- Base：`/v1`（控制面与节点同一套）；
- 内容类型：`application/json; charset=utf-8`；
- 时间：RFC 3339 UTC；
- ID：`<前缀>_<24hex>`；
- 本地控制面只监听 `127.0.0.1`；
- 节点请求必须签名（ed25519）或使用 mTLS。

### 1.2 认证

| 调用方 | 方式 |
|---|---|
| Console | 本机会话（HttpOnly Cookie + CSRF token） |
| CLI | 本机 socket 或回环 + 一次性令牌 |
| 外部 Agent（MCP/HTTP） | `Authorization: Bearer ntk_...`（只存 hash，带 scope/TTL） |
| 运行节点 | 节点私钥签名 + `X-Node-Id` |
| 渠道回调 | 渠道签名（HMAC/验签）+ 时间戳容差 |

### 1.3 请求头

- `X-Nexus-Request-Id`：客户端生成，服务端回显；
- `Idempotency-Key`：写操作必需（创建/发送/安装）；
- `X-Nexus-Data-Class`：不允许客户端自行声明高于 token 的分级。

### 1.4 响应包络

```json
{
  "ok": true,
  "data": {},
  "meta": { "requestId": "...", "version": "1.0" }
}
```

```json
{
  "ok": false,
  "error": {
    "code": "QA_CONTENT_CHANGED",
    "message": "草稿在确认后被修改，请重新确认",
    "retryable": false,
    "details": { "approvalId": "apr_..." }
  },
  "meta": { "requestId": "..." }
}
```

### 1.5 分页

`?limit=50&cursor=...`；`limit` 最大 200；返回 `nextCursor`。

## 2. 控制面资源

### 2.1 Context

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/v1/context/evidence` | 列出证据（按连接器/分级/时间） |
| POST | `/v1/context/evidence` | 采集一条证据（连接器调用；幂等） |
| POST | `/v1/context/evidence/:id/revoke` | 撤回证据（级联） |
| POST | `/v1/context/distill` | 蒸馏候选结论 |
| GET | `/v1/context/conclusions` | 查询结论（层/状态/置信度） |
| POST | `/v1/context/conclusions/:id/review` | 复核（approve/reject） |
| POST | `/v1/context/conclusions/:id/publish` | 发布 |
| POST | `/v1/context/conclusions/:id/revoke` | 撤回（级联） |
| POST | `/v1/context/packs` | 组装上下文包 |
| GET | `/v1/context/packs/:id` | 读取上下文包 |
| POST | `/v1/context/packs/:id/revoke` | 撤回包 |

### 2.2 Persona

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/v1/personas` | 列表 |
| POST | `/v1/personas` | 创建草稿 |
| GET | `/v1/personas/:id` | 详情 |
| PATCH | `/v1/personas/:id` | 编辑草稿 |
| POST | `/v1/personas/:id/versions` | 生成新版本草稿 |
| POST | `/v1/personas/:id/versions/:v/publish` | 发布 |
| POST | `/v1/personas/:id/rollback` | 回滚指针 |
| POST | `/v1/personas/:id/test` | 试问（dry-run） |
| GET | `/v1/personas/:id/skills` | 技能列表 |
| PUT | `/v1/personas/:id/skills` | 安装/移除技能 |

### 2.3 Twin

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/v1/twins` | 列表 + 指标摘要 |
| POST | `/v1/twins` | 创建草稿 |
| GET | `/v1/twins/:id` | 详情 |
| PATCH | `/v1/twins/:id` | 编辑草稿 |
| PUT | `/v1/twins/:id/context` | 能力声明（ContextGrant） |
| GET | `/v1/twins/:id/context/preview` | 来源可用性、分级、条目数 |
| POST | `/v1/twins/:id/publish` | 发布（评测门禁） |
| POST | `/v1/twins/:id/rollback` | 回滚 |
| POST | `/v1/twins/:id/test` | 试问（dry-run） |
| GET | `/v1/twins/:id/eval` | 评测结果 |
| POST | `/v1/twins/:id/eval/run` | 跑评测 |

### 2.4 Binding

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/v1/bindings` | 列表（群/客户/状态） |
| POST | `/v1/bindings` | 入驻（含挂载） |
| GET | `/v1/bindings/:id` | 详情 |
| PATCH | `/v1/bindings/:id` | 改模式/触发/值班 |
| DELETE | `/v1/bindings/:id` | 退群/归档 |
| GET | `/v1/bindings/:id/mount` | 当前挂载 |
| PUT | `/v1/bindings/:id/mount` | 调整挂载 |
| POST | `/v1/bindings/:id/mount/preview` | 挂载预览（条目/字符/分级） |
| POST | `/v1/bindings/:id/mount/revoke` | 立即撤销某项 |
| GET | `/v1/bindings/:id/health` | 健康 |
| POST | `/v1/bindings/:id/pause` | 暂停 |
| POST | `/v1/bindings/:id/resume` | 恢复 |

### 2.5 QA / Draft

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/v1/qa` | 队列（draft/handoff/intercepted） |
| GET | `/v1/qa/:id` | 详情（引用、工具、guard） |
| POST | `/v1/qa/:id/approve` | 放行（绑定 contentHash） |
| POST | `/v1/qa/:id/reject` | 忽略 |
| POST | `/v1/qa/:id/takeover` | 接管 |
| POST | `/v1/qa/:id/release` | 交还机器人 |
| POST | `/v1/qa/:id/edit` | 改写（使旧审批失效） |
| GET | `/v1/qa/:id/trace` | 运行轨迹（不含正文） |

### 2.6 Harness

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/v1/harness/backends` | 后端与健康 |
| GET | `/v1/harness/profiles` | 档案列表 |
| POST | `/v1/harness/profiles` | 创建/更新 |
| GET | `/v1/harness/models` | 可用模型（按后端） |
| GET | `/v1/harness/quotas` | 配额 |
| GET | `/v1/harness/usage` | 用量（today/7d/30d/all） |
| POST | `/v1/harness/switch` | 切换模型（审批 + 租约） |
| GET | `/v1/harness/runs` | Run 列表 |
| GET | `/v1/harness/runs/:id` | Run 详情 |
| POST | `/v1/harness/runs/:id/cancel` | 取消 |

### 2.7 Distribution

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/v1/templates/export` | 导出模板（签名） |
| POST | `/v1/templates/import` | 安装模板（验签 + 收窄） |
| GET | `/v1/templates` | 已安装模板 |
| POST | `/v1/templates/:name/:version/revoke` | 本地撤回 |
| POST | `/v1/market/publish` | 发布到市场 |
| POST | `/v1/market/revoke` | 市场撤回 |
| GET | `/v1/market/list` | 市场列表 |
| POST | `/v1/skills/install` | 安装技能包 |
| POST | `/v1/skills/:id/revoke` | 卸载/撤回 |

### 2.8 Nodes

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/v1/nodes` | 节点列表 |
| POST | `/v1/nodes/enroll-token` | 生成一次性 enrollment token |
| POST | `/v1/nodes/enroll` | 节点注册（节点调用） |
| POST | `/v1/nodes/:id/heartbeat` | 心跳（节点调用） |
| POST | `/v1/nodes/:id/drain` | 排空 |
| POST | `/v1/nodes/:id/revoke` | 吊销 |

### 2.9 Audit / Approval

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/v1/audit` | 查询（对象/时间/结果） |
| GET | `/v1/audit/stats` | 统计（拒绝分布/趋势） |
| POST | `/v1/audit/report` | 生成周报（md/json） |
| GET | `/v1/approvals` | 审批列表 |
| POST | `/v1/approvals` | 签发审批 |
| POST | `/v1/approvals/:id/consume` | 消费（内部） |

## 3. 运行面端点

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/v1/runtime/ingest/:channel` | 渠道回调入站（验签） |
| GET | `/v1/runtime/inbound` | 节点长轮询任务（签名） |
| POST | `/v1/runtime/runs/:id/result` | 节点回传执行结果（签名） |
| GET | `/v1/runtime/health` | 运行时健康 |
| GET | `/v1/runtime/bindings` | 下发给节点的绑定快照（签名） |
| POST | `/v1/runtime/outbox/:id/send` | 节点执行发送（已确认） |

约束：

- 运行面不接受未认证入站；
- 控制面不主动推送写操作，节点只长轮询；
- 结果回传必须带 `runId`、节点签名与 `outputHash`；
- 发送只接受已确认的 outbox 项。

## 4. 事件流

SSE：`GET /v1/events?types=...`，事件包络：

```json
{
  "id": "evt_...",
  "type": "qa.draft.ready",
  "at": "2026-11-19T02:00:00Z",
  "data": { "qaId": "qa_...", "bindingId": "bind_...", "confidence": 0.82 }
}
```

事件类型：

| 类型 | 触发 |
|---|---|
| `context.evidence.added` / `revoked` | 证据变化 |
| `context.conclusion.published` / `revoked` | 结论变化 |
| `context.pack.created` / `revoked` | 上下文包 |
| `persona.version.published` | 人格发布 |
| `twin.version.published` / `rolledback` | 分身版本 |
| `binding.created` / `paused` / `resumed` / `left` | 绑定 |
| `qa.draft.ready` / `approved` / `sent` / `intercepted` / `handoff` | 问答 |
| `harness.degraded` / `switched` | Harness |
| `template.installed` / `revoked` | 分发 |
| `node.online` / `degraded` / `offline` | 节点 |
| `audit.denied` | 拒绝事件（可选订阅） |

事件只带 ID 与计数，不携带正文。

## 5. 错误码

### 5.1 通用

| 码 | HTTP | 可重试 | 含义 |
|---|---|---|---|
| `ARGS_INVALID` | 400 | 否 | 参数不合法 |
| `UNAUTHENTICATED` | 401 | 否 | 未认证 |
| `FORBIDDEN` | 403 | 否 | 无权限 |
| `NOT_FOUND` | 404 | 否 | 对象不存在 |
| `CONFLICT` | 409 | 否 | 状态冲突 |
| `RATE_LIMITED` | 429 | 是 | 限流 |
| `INTERNAL` | 500 | 视情况 | 内部错误 |

### 5.2 上下文

| 码 | 含义 |
|---|---|
| `CTX_EVIDENCE_REQUIRED` | 结论缺少证据 |
| `CTX_EVIDENCE_BODY_REJECTED` | 证据请求携带正文 |
| `CTX_CLASS_DENIED` | 数据级不允许 |
| `CTX_PACK_BUDGET_EXCEEDED` | 超出预算 |
| `CTX_PACK_EXPIRED` | 包过期/撤回 |
| `CTX_ITEM_UNAUTHORIZED` | 运行时取到未授权项 |
| `CTX_CONFLICT_UNRESOLVED` | 结论冲突未裁决 |

### 5.3 分身与绑定

| 码 | 含义 |
|---|---|
| `TWIN_NOT_PUBLISHED` | 分身未发布 |
| `TWIN_VERSION_IMMUTABLE` | 试图修改已发布版本 |
| `TWIN_EVAL_FAILED` | 评测门禁未通过 |
| `BINDING_CONVERSATION_CONFLICT` | 群已有主分身 |
| `BINDING_TRIGGER_NOT_ALLOWED` | 触发方式不允许 |
| `BINDING_MODE_NOT_ALLOWED` | 自动模式未获白名单 |
| `BINDING_MOUNT_ESCALATION` | 挂载越权 |
| `BINDING_MOUNT_REVOKED` | 挂载已撤销 |

### 5.4 问答与发送

| 码 | 含义 |
|---|---|
| `QA_DRAFT_EXPIRED` | 草稿过期 |
| `QA_CONTENT_CHANGED` | 确认后内容被改 |
| `QA_HANDOFF_REQUIRED` | 必须转人工 |
| `POLICY_QUOTE_INTERCEPTED` | 命中报价/承诺口径 |
| `POLICY_SENSITIVE_BLOCKED` | 敏感内容拦截 |
| `POLICY_AI_IDENTITY_REQUIRED` | 缺少 AI 标识 |
| `OUTBOX_CONFIRM_REQUIRED` | 未逐条确认 |
| `OUTBOX_SEND_DISABLED` | 发送总闸关闭 |
| `OUTBOX_RETRY_NOT_ALLOWED` | 不可重试错误 |

### 5.5 Harness

| 码 | 含义 |
|---|---|
| `HARNESS_NO_MATCH` | 无匹配后端 |
| `HARNESS_BACKEND_UNAVAILABLE` | 后端不可达 |
| `HARNESS_TARGET_DEGRADED` | 后端降级 |
| `HARNESS_MODEL_NOT_ALLOWED` | 模型不在白名单 |
| `HARNESS_SWITCH_LEASE_DENIED` | 切换租约被拒 |
| `HARNESS_SWITCH_TIMEOUT` | 切换超时 |
| `HARNESS_SWITCH_VERIFY_FAILED` | 切换后回读不一致 |
| `HARNESS_REPORT_INVALID` | AgentReport 解析失败 |

### 5.6 分发与节点

| 码 | 含义 |
|---|---|
| `TEMPLATE_SIGNATURE_INVALID` | 验签失败 |
| `TEMPLATE_KEY_UNTRUSTED` | 公钥未信任 |
| `TEMPLATE_INTEGRITY` | sha256 不一致 |
| `TEMPLATE_PERMISSION_ESCALATION` | 试图放大授权 |
| `TEMPLATE_REGRADE_REQUIRED` | 未重新分级 |
| `TEMPLATE_EXISTS` / `TEMPLATE_CONFLICT` | 版本冲突 |
| `NODE_ENROLL_DENIED` | 注册被拒 |
| `NODE_OFFLINE` | 节点离线 |
| `NODE_VERSION_INCOMPATIBLE` | 版本不兼容 |

## 6. MCP 工具面

按 token scope 暴露，未授权工具不出现在 `tools/list`。

| 工具 | 数据级 | 说明 |
|---|---|---|
| `nexus.context.search` | public/internal | 检索证据/结论 |
| `nexus.context.fetch` | 按条目 | 取证据/条目（受分级） |
| `nexus.context.pack` | 按上限 | 组装上下文包 |
| `nexus.persona.get` | internal | 读取人格公开字段 |
| `nexus.twin.query` | internal | 查询分身状态/能力 |
| `nexus.im.draft` | internal | 生成对外草稿（不发送） |
| `nexus.outbox.show` | internal | 预览草稿 |
| `nexus.outbox.confirm` | internal | 逐条确认（需审批） |
| `nexus.outbox.send` | internal | 发送（需审批 + 总闸开） |
| `nexus.harness.models` | public | 模型列表 |
| `nexus.harness.status` | internal | 后端健康 |
| `nexus.audit.query` | internal | 审计元数据 |

规则：

- 每个 token 绑定工具白名单、数据级上限、TTL ≤ 900 秒；
- 调用结束吊销；
- 每次调用写审计（工具、argsHash、结果、耗时）；
- `secret` 数据永不通过 MCP 返回。

## 7. Schema 索引

| 文件 | 对象 | 版本 |
|---|---|---|
| [schemas/persona.schema.json](schemas/persona.schema.json) | PersonaVersion | `nexus.persona/1` |
| [schemas/context-pack.schema.json](schemas/context-pack.schema.json) | ContextPack | `nexus.context-pack/2` |
| [schemas/twin-template.schema.json](schemas/twin-template.schema.json) | TwinTemplate | `nexus.twin.template/2` |
| [schemas/binding.schema.json](schemas/binding.schema.json) | Binding | `nexus.binding/1` |
| [schemas/harness-profile.schema.json](schemas/harness-profile.schema.json) | HarnessProfile | `nexus.harness-profile/1` |
| [schemas/agent-report.schema.json](schemas/agent-report.schema.json) | AgentReport | `nexus.agent-report/1` |
| [schemas/audit-event.schema.json](schemas/audit-event.schema.json) | AuditEvent | `nexus.audit/1` |
| [schemas/runtime-node.schema.json](schemas/runtime-node.schema.json) | RuntimeNode | `nexus.runtime-node/1` |

## 8. 兼容与弃用

- 新增字段必须可选；客户端忽略未知字段；
- 删除/改语义升大版本；
- 错误码只增不改；废弃码至少保留一个 MINOR 周期并标注；
- Schema 变更同步更新 `test/fixtures` 与一致性测试；
- 模板安装校验 `minHost`；不满足直接拒绝。

## 9. 一致性测试

每个实现必须通过：

1. **Schema 校验**：合法/非法样例各 ≥ 10 条；
2. **不变量测试**：I1–I14 的拒绝路径；
3. **黄金链路**：上下文构建 → 分身发布 → 绑定 → 群消息 → 草稿 → 确认 → 发送；
4. **模板链路**：导出 → 验签 → 收窄安装 → 撤回级联；
5. **Harness 链路**：模型切换租约、并发拒绝、fallback 收敛；
6. **审计回放**：按对象/时间重建动作序列；
7. **净版安装**：空 HOME、零插件、无内网标识。
