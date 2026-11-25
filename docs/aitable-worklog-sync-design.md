# Open Workbench 接入钉钉 AI 表格实施方案

## 1. 结论

采用“钉钉 AI 表格为工作记录权威源，本地同步脚本生成静态快照，HTML 继续读取 `data/worklog.js`”的架构。

不建议让 `workflow.html` 直接请求 AI 表格接口。当前工作台要求 `file://` 双击可用，而 AI 表格查询依赖钉钉登录态；浏览器直连同时存在 CORS、登录态、凭据暴露和离线不可用问题。保留静态快照契约，可以在动态维护、离线可用和安全之间取得平衡。

```
钉钉 AI 表格（人工维护 / 自动追加）
       │
       │ dws aitable record query --all
       ▼
tools/sync/aitable_worklog_sync.js
  · 字段映射与白名单
  · 全表扫描 + 本地 Hash 差异计算
  · 人工环节优先 / 规则分类兜底
  · 原子写与失败保旧
       │
       ├── data/worklog.sync-state.json  本地同步状态，gitignore
       ├── data/worklog-status.js         本次同步状态；失败也可更新
       ├── data/worklog.json              Agent / 脚本使用
       └── data/worklog.js                window.__WORKLOG__
                    │
                    ▼
workflow.html / lifecycle.html（file:// 与 HTTP 均可）
```

更新时效建议：默认每小时自动同步，AI 表格编辑后也可手动执行 `npm run refresh -- --only worklog`。如果以后需要分钟级展示，可增加本地后台代理，但 HTML 仍只访问本地 `/api/worklog`，不直接访问钉钉接口。

## 2. AI 表格设计

Base 建议命名：`Open Workbench 数据`。

首期只建立一个数据表：`历史工作记录`。生命周期定义仍以 `assets/models/workflow-model.js` 为准，避免运营数据修改导致页面模型漂移。

| 字段 | 类型 | 必填 | 说明与写入方 |
|---|---|---:|---|
| 工作标题 | text，主字段 | 是 | 人工或采集程序写入 |
| 工作日期 | date | 是 | 业务发生日期，不使用同步日期代替 |
| 客户 | text | 否 | 客户项目填短名；后续可升级为关联客户表 |
| 原始分类 | singleSelect | 否 | 客户项目、分享材料、平台建设、测算评估、调研选型、自动化任务、知识技能、个人事务、其他 |
| 主题 | text | 否 | 原清单中的二/三级主题 |
| 生命周期环节 | singleSelect | 否 | 01 洞察与拓新、02 客户建档与关系、03 需求澄清、04 方案与架构、05 验证与测算、06 商机与决策、07 交付与上线、08 运营与增购、09 复盘与沉淀 |
| 环节来源 | singleSelect | 是 | `人工` / `规则` / `导入`；人工值优先，不被同步程序覆盖 |
| 分类置信度 | singleSelect | 否 | `高` / `中` / `待复核` |
| 重复模式 | singleSelect | 否 | 材料制作、调研选型、测算报价、部署排障、数据报表、智能体自动化、知识技能、客户经营、其他 |
| 来源渠道 | singleSelect | 是 | `Qoder历史` / `钉钉` / `手工` / `其他` |
| 源记录键 | text | 否 | 程序写入的稳定幂等键，例如 `qoder:<日期>:<标题hash>`；手工记录允许为空 |
| 记录状态 | singleSelect | 是 | `有效` / `忽略` / `归档`；页面默认只展示有效记录 |
| 交付物 | url | 否 | 方案、文档或站点链接 |
| 备注 | text | 否 | 人工补充，不保存聊天原文或凭据 |
| 创建时间/修改时间 | 系统字段 | 自动 | 只读，用于审计和问题定位 |

字段归属规则：

- AI 表格是 `客户、生命周期环节、状态、交付物、备注` 的权威源。
- Qoder 历史采集是 `工作日期、工作标题、原始分类、主题、来源渠道、源记录键` 的权威源。
- 当 `环节来源=人工` 时，程序不得重新覆盖生命周期环节。
- 当环节为空或来源为规则时，使用 `assets/models/workflow-model.js` 重新分类并更新本地快照；是否回写 AI 表格作为二期能力。
- 删除优先改为 `记录状态=归档`，避免误删和丢失审计链。

## 3. 增量同步策略

### 3.1 为什么采用“全表拉取、增量处理”

当前 DWS CLI 支持 `record query --all`、游标分页和每页最多 100 条，但没有表级变更流；`record history-list` 只能逐条记录查询，不能作为全表增量订阅。游标是分页断点，不是可长期保存的增量游标，并且无法可靠发现删除。

因此首期采用混合方式：

1. 每次只请求页面需要的字段，`record query --all --page-limit 0 --field-ids ...`。
2. 836 条记录约 9 页，页间隔 200ms，小时级同步成本很低。
3. 本地对每条记录的标准化业务字段计算 SHA-256。
4. `data/worklog.sync-state.json` 为每个 record 缓存 `hash + normalizedRow`；hash 未变时复用转换结果，只对新增和变更记录重新转换、分类。生命周期模型版本变化时强制全量重分类。
5. 只有完整分页成功后，才把上次存在、本次不存在的记录判为硬删除，并写入带 `sourceKey/deletedAt` 的 tombstone；后续上推不得自动复活 tombstone 记录。日常仍优先使用“归档”而不是硬删除。
6. 聚合统计基于缓存后的全部有效行重算，复杂度为 O(n)，当前规模可忽略。

这是“传输全量、处理增量”。它能捕获人工修改、归档和删除，比伪增量游标更可靠。

当有效记录超过 5000 条后，再评估已验证的系统修改时间过滤或按财年分表；在未验证系统字段过滤语义前，不把它作为首期依赖。

### 3.2 本地同步状态

`data/worklog.sync-state.json` 建议结构：

```json
{
  "schemaVersion": 1,
  "lastSuccessAt": "2026-10-10T16:00:00+08:00",
  "recordCount": 836,
  "records": {
    "rec_xxx": { "hash": "sha256...", "seenAt": "...", "row": {} }
  },
  "tombstones": {
    "qoder:source-key": { "deletedAt": "...", "recordId": "rec_old" }
  }
}
```

该文件与快照一样加入 `.gitignore`，不进入仓库。

### 3.3 快照数据契约

保持现有 `window.__WORKLOG__` 主结构不变，新增同步元数据：

```json
{
  "_fetchedAt": "...",
  "source": "dingtalk-aitable",
  "_sync": {
    "mode": "full-scan-diff",
    "status": "ok",
    "added": 3,
    "updated": 5,
    "deleted": 0,
    "unchanged": 828,
    "lastSuccessAt": "...",
    "schemaVersion": 1
  },
  "total": 836,
  "stages": {},
  "repeat": [],
  "customers": [],
  "rows": []
}
```

`rows[]` 增加 `id、recordId、sourceKey、stageSource、status、modifiedAt`，原有页面无需立即改造；后续可在台账中显示“人工分类/规则分类”和修改时间。

失败时必须保留旧 `worklog.js/json`，所以不能通过改写旧快照来标记 degraded。新增独立状态旁路：

```js
window.__WORKLOG_STATUS__ = {
  status: 'degraded', checkedAt: '...', lastSuccessAt: '...', note: 'DWS 登录态失效'
};
```

`workflow.html` 同时加载 `data/worklog-status.js`；成功和失败都可原子更新这个小文件，历史数据快照只在完整成功后更新。

## 4. 同步脚本设计

新增文件：

| 文件 | 用途 |
|---|---|
| `tools/sync/aitable_worklog_sync.js` | 查询字段与记录、增量比较、转换和原子写快照 |
| `tools/aitable_worklog.json.example` | 配置模板：Base/Table 名称或 ID、字段名映射、同步策略 |
| `tools/aitable_worklog.json` | 本机配置，gitignore；只保存 ID 和字段映射，不保存 token |
| `data/worklog.sync-state.json` | 本机差异状态与 tombstone，gitignore |
| `data/worklog-status.js` + `.example` | 同步健康旁路，失败时不污染旧业务快照 |
| `test/aitable_worklog_sync.test.js` | 分页、字段映射、hash、冲突、tombstone、降级门禁测试 |

同时修改 `package.json`、`scripts/refresh.js`、`scripts/init.js`、`.gitignore`、`workflow.html`、`assets/pages/workflow.js`、README 与架构文档；移除 `workflow.html` 中“836 项”的硬编码，所有数量改读快照。

建议命令：

```bash
npm run worklog:pull     # AI 表格 → 本地快照
npm run worklog:seed     # 仅首次：历史 836 条 → AI 表格，需显式 --confirm
npm run worklog:push     # 后续：只向 AI 表格 upsert 新出现的 Qoder 记录
npm run refresh -- --only worklog
```

`refresh --only worklog` 的选择逻辑：

1. 存在有效的 `tools/aitable_worklog.json`：调用 AI 表格同步。
2. 未配置：继续使用当前 Markdown 分类脚本，保证新环境可运行。
3. AI 表格同步失败：保留旧 `worklog.js/json`，结果标记 `degraded`，退出码仍不阻断其他快照源。

AI 表格接口调用规则：

- 每次先解析 Base/Table，并执行 `field get` 校验字段类型；写入使用真实 `fieldId`。
- 查询使用 `record query --all --page-limit 0`，显式限制 `field-ids`。
- 初次导入和后续上推按 `源记录键` 幂等 upsert，每批最多 100 条，逐批回读校验；push 只提交 Qoder 归属字段，绝不携带客户、人工环节、状态、交付物和备注。
- 上推前检查源记录键重复；命中 tombstone 时默认跳过，只有显式 `--revive <sourceKey>` 才可重建。
- `--all` 即使网络中断也可能返回已取得的部分数据；必须同时检查子进程退出状态、CLI 错误/降级标记、`hasMore/cursor` 和数量突降。
- 所有输出先写 `.tmp`，校验通过后 rename，禁止部分分页结果覆盖正常快照。

## 5. HTML 接入方式

首期 HTML 不改请求方式：

```html
<script src="data/worklog.js" onerror="window.__WORKLOG_ERR__=1"></script>
```

页面读取的仍是 `window.__WORKLOG__`，但数据来源从 Markdown 切换为 AI 表格。建议在“分类快照”徽章中增加：

- `AI 表格 · 12 分钟前`
- 本次变更：`+3 / ~5 / -0`
- 降级时：`AI 表格同步失败 · 沿用 2 小时前快照`

可选实时模式（非首期）：

```
workflow.html → http://127.0.0.1:<port>/api/worklog → 本地同步服务 → AI 表格
                    └─失败回退 data/worklog.js
```

该模式要求常驻本地服务，不再是“零常驻进程”。即使采用，也不应把 AI 表格 OAuth/token 放到前端。

## 6. 定时与触发

推荐两种触发并存：

- 手动：AI 表格维护完成后执行 `npm run refresh -- --only worklog`。
- 定时：Qoder Cron 每小时执行一次；成功静默，失败保留旧快照并通知。

不建议 1～5 分钟轮询。历史工作数据不是强实时业务，小时级新鲜度足够，也能减少登录态和接口压力。

二期可利用 AI 表格工作流在记录新增/更新时触发通知，但本地 HTML 仍需要一次同步才能看到新数据；除非新增可公网/内网回调的同步服务。

## 7. 安全与权限

- DWS CLI 自管钉钉 OAuth，HTML 和快照不保存 token、cookie、base 权限凭据。
- AI 表格只授权本人或明确的协作人员，默认不启用公开分享。
- 同步脚本只落白名单字段；标题和备注在写入/落盘前执行凭据模式扫描。
- 不写入钉钉聊天原文、客户敏感附件、API Key、Cookie、手机号等非必要信息。
- `tools/aitable_worklog.json`、同步状态及所有生成快照保持 gitignore。
- 写入、批量更新、首次迁移需要明确执行命令；删除仍需单独确认。

## 8. 失败降级与数据完整性

以下情况禁止覆盖旧快照：

- DWS 未登录或 Base/Table 无法解析。
- 必填字段缺失、字段类型发生变化。
- 自动翻页返回 `hasMore=true` 或保留 cursor，说明结果被截断。
- 本次记录数为 0 且上次大于 0，除非显式 `--allow-empty`。
- 记录数较上次突降超过 20%，先标记异常并保留旧快照。
- 转换后的阶段总数与有效记录总数不一致。

恢复后下一次同步自动以 AI 表格现状重建，不依赖失败批次的中间状态。

## 9. 迁移步骤

### 阶段 0：建表与字段校验

创建 Base/Table/字段，保存真实 `baseId/tableId/fieldId`；建立“全部记录、待复核、按客户、按环节”四个视图。此阶段不修改现有工作台数据源。

### 阶段 1：首次导入

先执行 `worklog:seed --dry-run`：检查字段类型、必填值、源记录键唯一性、敏感字段和将要创建/更新的数量，产出不写入的差异报告。人工确认后，将现有记录按 100 条分批 upsert 并逐批回读；完成后校验总数、日期范围、九环节分布和 Top 客户。保留迁移前本地快照作为回滚点。

### 阶段 2：影子读取

AI 表格拉取结果写到临时快照，与当前 Markdown 结果比较至少两个同步周期。允许人工修正生命周期环节，但总数、日期范围和客户统计必须可解释。

### 阶段 3：切换权威源

`refreshWorklog` 优先使用 AI 表格；Markdown 仅作为未配置环境的初始化和灾备源。页面显示来源、新鲜度及增量摘要。

### 阶段 4：自动同步

配置小时级定时任务；新增 Qoder 工作记录通过 `源记录键` 幂等上推，AI 表格人工维护的字段不被覆盖。

**已落地（2026-10-16）**：`refresh` 的 worklog 组每轮执行「`tools/fetch/worklog_collect.js` 增量采集 → `aitable_worklog_sync.js push --confirm` 幂等上推（自带 pull 拉平快照）」。采集器只读扫描四个本地实例：Qoder / QoderCN（`state.vscdb` 的 `lingma.chat.localHistory.*`，人发起的交互会话按 sessionId 取最早一轮标题）与 QoderWork / QwenWorkCN（`agents.db` chats，`chat_type='task'` 且未删未归档）。水位存 `data/worklog-collect-state.json`（推进保留 24h 余量防 localHistory 懒写盘竞态，重复扫描由源记录键幂等吸收），候选任务落 `tools/inbox/worklog-inbox.json`（gitignore，标题去不可见 Unicode——qoderwork shim 的 dws 会整单拒绝含零宽字符的字段）。上推源记录键为 `qoder:<实例>:<sessionId>`，与全量导入的 `qoder:<日期>:<hash>:<序号>` 格式天然不冲突；新记录置信度一律「待复核」。注意：refresh 经 `config.childEnv` 注入 `DWS_BIN`（qoderwork shim），shim 的 `record query --all` 响应不带 `complete/fetchedCount` 字段，四处 aitable 脚本的完整性判定因此采用「显式不完整（`complete === false` / `hasMore` / 残留游标）才拒绝」语义，与 fetch/import 侧对齐。

## 10. 验收标准

- AI 表格新增一条有效记录后，同步一次，页面总数增加 1，且环节、客户、日期正确。
- 修改客户或人工环节后，页面反映新值，后续同步不覆盖人工分类。
- 记录归档后，默认统计和列表移除，但 AI 表格仍保留记录。
- 重复同步不新增重复行；同一 `源记录键` 始终对应同一业务记录。
- 836 条全量同步完成且无分页截断，九环节合计等于有效记录数。
- 分页中途失败、`hasMore/cursor` 未清空、权限失效、字段删除、空表或数量突降时，旧页面仍可用；`worklog-status.js` 单独显示降级状态。
- 同步期间人工编辑记录时，不产生半批覆盖；下一轮以 AI 表格现值收敛。
- 源记录键重复时拒绝 seed/push 并输出冲突记录；不静默选第一条。
- AI 表格硬删后生成 tombstone，后续自动 push 不会复活；显式恢复命令除外。
- 迁移可通过恢复旧 `worklog.js/json` 和关闭 AI 表格配置回滚到 Markdown 数据源。
- `file://` 双击打开继续可用，页面代码中不存在 AI 表格 token/cookie/base 写入凭据。
