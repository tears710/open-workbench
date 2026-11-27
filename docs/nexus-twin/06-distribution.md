# 06 · 分发：模板、技能、团队与运行节点

> 本文回答：分身如何跨设备/团队流通，如何保证「分发只能收窄权限」，以及运行节点如何加入与升级。
> 基线：local-nexus 的模板市场（ed25519 签名、撤回级联、安装收窄）与 im-monitor 的安装器/运行时锁定。

## 1. 四种分发物

| 产物 | Schema | 内容 | 是否含正文 | 是否含凭据 |
|---|---|---|---|---|
| **Persona Pack** | `nexus.persona-pack/1` | 人格三文件、Prompt 工作区、技能引用、模型偏好 | 是（人格文档） | 否 |
| **Skill Pack** | `nexus.skill-pack/1` | 技能代码/脚本、manifest、依赖声明 | 是（技能内容） | 否 |
| **Twin Template** | `nexus.twin.template/2` | 人格版本 + 上下文授权上限 + 技能引用 + 策略 + Harness 提示 | 只含结论声明，不含证据正文 | 否 |
| **Runtime Bundle** | `nexus.runtime-bundle/1` | 运行节点二进制/容器、锁定的 CLI 运行时、清单 | 否 | 否 |

规则：

- 所有产物可签名（ed25519），安装时验签；
- 模板与运行包不携带任何 `secret`；
- `personal` 永不出现在模板；Persona Pack 中的个人风格内容由导出者显式重分级；
- 技能若含 `write/control`，安装时必须展示风险并二次确认。

## 2. Twin Template v2

### 2.1 结构

```json
{
  "schema": "nexus.twin.template/2",
  "name": "presales-twin",
  "version": "1.2.0",
  "minHost": "0.1.0",
  "boundary": "bdry_...",
  "publisher": { "id": "team-presales", "keyId": "ed25519:..." },
  "createdAt": "2026-11-19T02:00:00Z",
  "createdBy": "alice",
  "persona": {
    "name": "售前方案助手",
    "role": "presales",
    "system": { "identity": "……", "persona": "……", "bible": "……" },
    "harnessHint": { "backend": "qca", "modelHint": "anthropic/claude-sonnet-4-5" }
  },
  "context": {
    "grant": {
      "dataClasses": ["public", "internal"],
      "layers": ["domain", "sop"],
      "items": [
        { "kind": "kb", "ref": "kb:aliyun-doc/product", "sensitivityCap": "public" },
        { "kind": "case", "ref": "case:public", "sensitivityCap": "public" },
        { "kind": "evidence", "ref": "ctx:*", "sensitivityCap": "internal" }
      ]
    },
    "conclusions": [
      {
        "templateConclusionId": "ctx_...",
        "layer": "domain",
        "statement": "客户 A 的部署窗口为每周四凌晨",
        "evidenceIds": ["ev_..."],
        "evidenceHashes": ["<sha256>"],
        "dataClass": "internal",
        "originDataClass": "internal",
        "confidence": 0.84,
        "verifiedAt": "2026-11-01T00:00:00Z",
        "validUntil": "2027-05-01T00:00:00Z"
      }
    ]
  },
  "skills": [
    { "name": "alibabacloud-help-doc-search", "version": "1.2.0", "contentHash": "<sha256>", "dataClass": "public" }
  ],
  "policy": {
    "quotePolicy": "block",
    "identityDisclosure": "required",
    "defaultMode": "draft",
    "defaultTrigger": "mention"
  },
  "grant": {
    "dataClasses": ["public", "internal"],
    "layers": ["domain", "sop"],
    "actions": ["read", "draft"],
    "tools": ["kb.search", "case.search", "fact.read"],
    "channels": ["dingtalk", "feishu"]
  },
  "bindable": {
    "channelKinds": ["dingtalk", "feishu"],
    "defaultMode": "draft",
    "defaultTrigger": "mention"
  },
  "limits": { "maxGroups": 20, "maxRunsPerHour": 60, "maxCostPerDay": 50 },
  "integrity": {
    "alg": "sha256",
    "digest": "<sha256>",
    "files": [{ "path": "personas/presales/persona.md", "sha256": "<sha256>" }]
  },
  "signature": { "alg": "ed25519", "keyId": "ed25519:...", "sig": "..." }
}
```

### 2.2 硬规则

| # | 规则 |
|---|---|
| T1 | `grant.dataClasses` 只能是 `public/internal`；`personal/secret` 直接拒绝导出 |
| T2 | `grant.actions` 只能是 `read/draft`；**`send` 永不出现** |
| T3 | `grant.tools` 只能收窄，不能扩大安装方的工具集 |
| T4 | 结论必须带证据 hash；证据只保留 `contentHash/sourceHash`，不出现来源路径 |
| T5 | 模板不含任何正文类字段（`body/content/text/transcript/messages`） |
| T6 | 同 `name@version` 内容不可变；修改必须升版本 |
| T7 | 跨边界安装时，`originDataClass=personal` 必须显式重分级确认 |
| T8 | 安装只能收窄；任何放大直接整份拒绝，不做静默截断 |

### 2.3 为什么模板不含 send

分发的本质是「能力上限」，不是「运行授权」。发送涉及：

- 具体群的授权与客户同意；
- 本机渠道凭据与发送总闸；
- 逐条人工确认与 AI 标识。

因此发送必须在安装方本地、按 Binding 单独开启，模板最多授予 `draft`。

## 3. 导出流水线

```
选择 TwinVersion
  → 校验评测已通过
  → 选择目标分级（internal/public）
  → 收集人格文档、结论、技能引用、授权上限
  → 剔除 personal/secret 与正文
  → 路径/来源 hash 化
  → 生成模板 JSON
  → ed25519 签名
  → 写入市场或文件
  → 审计（who/what/version/target）
```

拒绝条件：

- 存在未重新分级的 `personal`；
- 结论无证据；
- 工具/渠道超出平台允许集合；
- 签名私钥缺失或不可读；
- 模板名/版本非法。

## 4. 市场

### 4.1 本地目录市场

```text
<market>/
  market.json
  templates/<name>/<version>.json
```

`market.json`：

```json
{
  "schema": "nexus.market/1",
  "name": "team-twin-market",
  "trust": [{ "keyId": "ed25519:...", "publicKey": "..." }],
  "templates": {
    "presales-twin": {
      "1.2.0": {
        "sha256": "...",
        "keyId": "ed25519:...",
        "publishedAt": "2026-11-19T02:00:00Z",
        "revoked": null
      }
    }
  }
}
```

操作：

- `market init` / `trust` / `publish` / `revoke` / `list`；
- 发布前校验结构与授权上限，再验签，最后按文件字节计算 sha256；
- 同名同版本重复发布拒绝；
- 安装时先校验索引 sha256，再验签，再核对 keyId；
- 离线安装可用 `--file + --trust` 跳过索引，但仍验签。

### 4.2 团队产物仓（可选）

- 对象存储/HTTP registry 保存 `templates/`、`skills/`、`runtime/` 与索引；
- 信任公钥线下分发，不入仓；
- 成员拉取后本地验签与收窄；不共享个人上下文、消息、凭据；
- 可选的聚合指标只上报计数/错误码，显式 opt-in。

## 5. 安装流水线

```
读取模板 → 校验 schema → 验签 → 校验 keyId/sha256
  → 授权收窄检查（安装方上限 ∩ 模板 grant）
  → 跨边界重分级确认（如需要）
  → 幂等检查（name@version）
  → 冲突检查（同 id 不同 contentHash）
  → 写入结论/模板记录
  → 审计
```

错误码（详见 08）：

- `TEMPLATE_SIGNATURE_INVALID`
- `TEMPLATE_KEY_UNTRUSTED`
- `TEMPLATE_INTEGRITY`
- `TEMPLATE_PERMISSION_ESCALATION`
- `TEMPLATE_REGRADE_REQUIRED`
- `TEMPLATE_EXISTS`
- `TEMPLATE_CONFLICT`
- `TEMPLATE_EMPTY`

## 6. 撤回与级联

| 策略 | 已安装结论 | 派生结论 | 查询 | 列表 |
|---|---|---|---|---|
| `keep` | 可见，带 `templateRevoked` | 不受影响 | 可见 | 标记 |
| `disable` | 隐藏 | 沿 `derivedFrom` 级联隐藏 | 不可见 | `hidden=true` |

规则：

- 撤回按版本；省略版本撤回全部；
- 重复撤回幂等；
- 撤回不删除本地证据，但阻止其继续参与查询与上下文包；
- 撤回事件写审计，并通知安装方 owner（可选）。

## 7. 技能分发

- 技能包带 `risk`、`execution`、依赖与 hash；
- 安装到人格沙箱，不写全局目录；
- `write/control` 技能默认禁用，需 owner 显式开启；
- 升级按内容 hash；人格锁定旧版本直到显式升级；
- 技能来源三类：内置、工作区、模板；
- 模板只带技能引用与 hash，安装时从可信源拉取。

## 8. 运行节点分发

### 8.1 Enrollment

```
控制面生成一次性 token（TTL 10 分钟，单次消费）
  → 节点启动：nexus-node enroll --token <...> --control <url>
  → 节点上报：nodeId、boundary、capabilities、version、publicKey
  → 控制面校验签名/版本/数据级 → 写入 nodes 表
  → 节点进入 online
```

- token 只存 hash；
- 节点身份用 ed25519 密钥对；之后所有请求签名；
- 控制面可随时吊销节点；
- 节点不接受控制面的未认证推送，只长轮询。

### 8.2 能力声明

```json
{
  "channels": ["dingtalk", "feishu"],
  "connectors": ["im.dingtalk", "im.feishu", "files.local"],
  "backends": ["qodercli", "qca"],
  "filesystem": true,
  "dataClassCeiling": "internal",
  "maxConcurrency": 4
}
```

控制面只向满足「渠道 + 后端 + 数据级」的节点分派 Binding。

### 8.3 健康与升级

- 心跳 30 秒；3 次丢失标 `offline`；
- 版本不满足 `minHost` → `incompatible`，不接任务；
- 升级：控制面标记 `drain` → 节点完成在途 Run → 拉取签名运行包 → 校验 → 重启 → 回报版本；
- 回滚：保留上一版本运行包；失败自动回滚并告警；
- 节点离线不影响控制面构建上下文与编辑分身。

### 8.4 运行包锁定

沿用 im-monitor 的做法：

- 运行包内置并锁定 QoderCLI / DWS / 浏览器 MCP 等运行时；
- `runtime-lock.json` 记录版本与 SHA-256；
- 不依赖系统 `PATH` 中的同名程序；
- 安装包签名；升级保留用户数据目录；
- 运行时版本与平台 `apiVersion` 兼容性在启动时校验。

## 9. 版本兼容

| 对象 | 校验 | 不满足时 |
|---|---|---|
| Template `minHost` | 宿主版本 | `incompatible`，拒绝安装 |
| Skill `apiVersion` | 宿主契约 | 拒绝加载 |
| Runtime `protocolVersion` | 握手 | 拒绝加载 |
| Node `version` | 控制面要求 | 不接任务，提示升级 |
| Schema 大版本 | 读写 | 拒绝，不猜测 |

## 10. 分发威胁与对策

| 威胁 | 对策 |
|---|---|
| 恶意模板提升权限 | 授权只能收窄；`send` 禁止；安装前展示差异 |
| 模板夹带正文/个人信息 | 结构校验拒绝正文类字段；导出前扫描 |
| 签名私钥泄露 | 私钥 0600、永不出工作区；市场支持按版本撤回 |
| 供应链替换 | sha256 + 签名 + 版本锁定 + 运行包校验 |
| 重放旧模板 | 版本单调；同版本内容不可变；索引记录 sha256 |
| 节点冒充 | enrollment token + 节点密钥签名 + 心跳异常告警 |
| 团队仓被篡改 | 本地验签与索引 hash 双重校验；信任公钥不入仓 |

## 11. 运营手册

- **发布**：评测通过 → 导出 → 签名 → 发布到市场 → 通知安装方；
- **撤回**：市场撤回 → 按策略级联 → 通知 → 审计；
- **升级**：新版本发布 → 试点安装 → 对比评测 → 全量；
- **回滚**：切回上一版本 → 通知 → 观察 24 小时；
- **节点**：enroll → 验证能力 → 灰度绑定 → 全量 → drain 升级。

所有操作都要求可回放：谁、何时、对哪个版本、做了什么、结果如何。
