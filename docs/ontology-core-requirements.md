# 本体成为工作台核心 · 需求定稿

> 状态：需求定稿，待实施
> 基线：2026-10-28 代码现状（本体 7 类对象 / 10 类链接 / 事件附加层 / 8 只读 + 1 写 MCP）
> 定位：本体不是工作台里的一个页面，而是所有页面读经营事实的唯一入口。

## 0. 已定口径（不再讨论）

| # | 问题 | 结论 | 影响 |
|---|---|---|---|
| 1 | 「客户群」语义 | **客户侧群聊**（钉钉/微信群），不建集团层级 | 复用 `bindsCustomer`，不新增 `accountGroup` |
| 2 | 案例覆盖判定 | **仅确认覆盖**算已覆盖，其余归「未知」 | `covers` 只认 confirmed；推断只作候选展示 |
| 3 | 待办真源 | **钉钉待办 + 任务为主**，会话 @我 作补充 | `task.source` 分级；devata 待 P2 |
| 4 | 同事交流粒度 | **统计 + 主题标签**，不存正文 | 事件只有计数/时间/关联客户或项目，无消息内容 |

## 1. 目标与边界

### 目标
把本体从「关系图谱 + 实体治理」扩成三层工作模型，并成为页面唯一数据入口：

1. **关系层**（已有）：人、客户、商机、群、组织、目标。
2. **时间层**（新增）：事件时间线、待办、关注重点。
3. **覆盖层**（新增）：解决方案案例 × 客户 × 客户群。

### 不做
- 群成员共现：钉钉群只有 `memberCount`，没有成员名单，不做"和谁在同一个群"。
- 日历参会人：`calendarEvents` 无 attendees 字段，不做"和谁一起开会"。
- 消息正文入库：延续现有隐私口径，事件只落统计与主题标签。
- 集团/客群层级：口径 1 已排除，后续确有需要再立对象。

## 2. 现状与缺口（证据基线）

| 需求 | 现有 | 缺口 | 证据 |
|---|---|---|---|
| 与同事近期交流 | 钉钉单聊 69 个、BTE 会话 10 个、日报 17 条（excerpt 已按客户拆分）；relations 90 行（阿里内部 76 / 客户 14，roles 含 BTE 5、PDSA 34、TAM 9） | `person` 上无事件，只有 `me` 有 report | `scripts/lib/ontology/adapters/events.js:42` |
| 关注重点 | cockpit `weekPlan`（未来 7 天客户日程）、OKR objective | 无 `focus` 对象，周关注无法锚定/回溯 | `assets/models/cockpit-model.js:167` |
| 待办事项 | 钉钉 `todos` 60（@我，群维度）、`tasks` 4、`awaitingMe` 计数 | 无 `task` 对象；`tasks` 未消费；无状态/截止/归户 | `scripts/lib/ontology/adapters/dingtalk.js` |
| BTE 协同 | `role=bte` 已归一（5 人） | 无 BTE→项目/客户边；PPL 无 BTE 字段；仅 8 个会话带 `btePersons`（且是内部群） | `data/ppl.js` 行结构 |
| PPL 项目 | `opportunity`（stage/price）+ 211 行，含 winRate / expectedGaapStartDate / businessManager / ecid | 缺 winRate 等字段落图、负责人到机会的边、阶段历史 | `assets/models/ontology-model.js:86` |
| 客户群关系 | `group`→`customer`（`bindsCustomer` 三档 basis）、群活跃/@我 | 缺 `opportunity`→`group` | `assets/models/ontology-model.js:163` |
| 案例覆盖 | 75 条案例，30 条带客户（10 家），有 type 分类 | 完全未进本体；无方案线；绑定缺失 | `assets/models/cases-model.js` |
| 死条目 | `project` 类型已在 schema 声明 | `build()` 从未创建该类型 | `assets/models/ontology-schema.js:69` |

### 数据现实（决定"自动"边界）
- **BTE→项目无源**：只能人工策展，或从会话/日报推断成候选，不能伪造 `fact` 边。
- **案例→客户 40%**：未绑定的一律进「未知」，不得计入缺口。
- **PPL 无历史**：进展 = 当前快照 + 相对上次快照的增量，需新增 append-only 历史文件。

## 3. 模型补全

### 3.1 对象

| 类型 | key | 关键属性 | 真源 | 可信度 |
|---|---|---|---|---|
| `task` 待办（新） | `task:<source>:<dedupeKey>` | title, status(todo/doing/done/dropped), due, priority, source, custKeys, url, ownerUid | dingtalk.tasks / todos@我 / manual | fact / confirmed |
| `focus` 关注重点（新） | `focus:<period>:<refUid>` | period(YYYY-Www), ref, reason, weight(1-3), status, setBy | 人工（AI 提议） | confirmed |
| `case` 案例（新） | `case:<key>` | title, type, solutionLine, coverageState, url, updatedAt | cases 快照 + 人工方案线 | fact / confirmed |
| `opportunity`（扩） | `projectId` | + winRate, expectedGaapStartDate, ownerUid, stageAt | ppl | fact |
| `person`（扩） | 已有 | + lastInteractionAt, openTaskCount, focusProjects（派生） | 事件/任务 | 派生 |
| `project`（清理） | — | 声明有、build 不产 | — | 删除 |

`solutionLine` 用受控枚举（首批：AI/大模型、数据平台、云原生、安全、迁移上云、其他），先由 `type + title` 关键词给候选，人工确认后落 `case.bind`。

> 实现注记：schema 的 `linkTypes.to` 是单一类型，故任务归户拆成两条具体边（`taskAbout` task→customer、`taskInGroup` task→group），不引入多目标边；后续如需 task→opportunity/person 再加同型具体边。

### 3.2 关系

| 链接 | 方向 | 来源 | 可信度上限 |
|---|---|---|---|
| `supports` | person(BTE) → opportunity | 人工 / 会话推断候选 | confirmed（无 fact 源） |
| `advances` | opportunity → group | 客户绑定 + 群内项目别名提及 | inferred |
| `covers` | case → customer | 案例 `cust` 精确命中 + 人工确认 | confirmed（推断不入覆盖） |
| `ownsTask` | person → task | 钉钉任务/待办归属 | fact |
| `taskAbout` | task → customer | `custKeys` 精确名/别名解析 | fact / confirmed |
| `taskInGroup` | task → group | @我待办的会话群 | fact |
| `focusedOn` | me → focus | 人工设置 | confirmed |
| `focusOn` | focus → customer / opportunity / person / group | 人工设置 | confirmed |
| `represents` | person → customer | relations 中 kind=客户 的 14 条 | fact |

### 3.3 事件层改造

现状：事件挂在对象上、上限 20 条、类型仅 touch/atme/meeting/report/crs。

目标两级：

- **`data/ontology_timeline.json`**（90 天窗口）：`{ id, at, type, actor, subjects[], source, ref, summary }`，`subjects` 一律 uid；append-only 语义，按窗口裁剪。
- **对象 `events` 保留 top-20**：供现有抽屉与图谱悬浮卡，兼容不改。

新增事件类型：

| type | 含义 | 源 | 粒度 |
|---|---|---|---|
| `colleague_chat` | 与同事单聊 | 钉钉/微信单聊 | 次数、最近时间、关联客户或项目标签；无正文 |
| `report_mention` | 日报提及 | `reportEvents` | 条级，现有 excerpt |
| `todo_created` / `todo_done` | 待办创建/关闭 | tasks / todos | 条级 |
| `ppl_snapshot` | 阶段/赢率变化 | PPL 快照 diff | 项目级 |
| `case_published` | 案例发布/更新 | cases 快照 | 条级 |
| `curation` | 人工策展 | overlay ops | 条级 |

查询接口语义：`timeline({ actor, subjects, from, to, types })`，支撑今天 / 本周 / 某人 / 某客户四种切面。

## 4. 五个派生视图

| # | 视图 | 归属页 | 内容 |
|---|---|---|---|
| 1 | **今日** | home（P0 先在 ontology 页落地同模型） | focus + 逾期/今日任务 + @我未回 + 未来 3 天日程；每条 uid 深链 |
| 2 | **客户经营态** | lifecycle | PPL 阶段/赢率/预计 GAAP + 最近触达 + 群活跃 + BTE/TAM/PDSA 覆盖 + 案例覆盖 + 未闭环任务；分档且展示构成 |
| 3 | **覆盖矩阵** | cases | 行=方案线，列=客户；四态：已覆盖 / 部分 / 缺口 / 未知 |
| 4 | **客户群任务** | dingtalk | 每群未闭环任务、逾期、沉默天数、对应项目与覆盖缺口；群→客户→项目钻取 |
| 5 | **协同网络** | team / 图谱 | 人节点挂最近交流、在推项目、待办、共事客户；BTE 看负责项目的覆盖与进展 |

### 覆盖矩阵四态判定（口径 2 的直接实现）

- **已覆盖**：存在 `covers` 且 basis=confirmed。
- **部分**：有 confirmed 案例，但方案线只覆盖部分子场景（人工标注）。
- **缺口**：客户在盘点范围内（人工圈定或 PPL 活跃），且无任何 confirmed 案例。
- **未知**：客户不在盘点范围，或案例客户绑定缺失。

**红线：未知不得渲染成缺口，也不得计入"未覆盖 N 家"的统计。**

## 5. 工程约束

1. **单一查询面**：bridge 增 `GET /ontology/query?view=today|customer|coverage|groups|network` 与 `GET /ontology/timeline`；MCP 增对应只读工具；页面不再各自 join 快照。
2. **单一 ID**：一律 uid；深链 `ontology.html?uid=...`；跨页只传 uid。
3. **单一写入口**：`task.upsert` / `task.close` / `focus.set` / `case.bind` 走 `scripts/lib/ontology/actions.js` + overlay + 审计（现有 12 动作扩到 16）。
4. **静态可降级**：继续物化 `data/ontology_effective.js`，页面离线可读；bridge 只承担查询与写，不把静态站改成必须开服务的应用。

## 6. 分期

### P0（只用手上数据）
- `task` 对象：钉钉 `tasks` + `todos`(@我)，状态/截止/归户；`ownsTask` / `taskAbout`。
- `person` 单聊事件：钉钉/微信单聊按姓名对齐 relations，产出 `colleague_chat` 统计事件。
- `timeline` 物化 + 对象 top-20 继续兼容。
- 本体页新增「今日」tab；实体 360 增客户经营态卡片。
- BTE、案例只读展示，不自动建边。

**验收**：`npm test` 全绿；build 统计含 task 数；近期单聊在 timeline 有事件且无正文；今日 tab 的每条能深链到实体；客户经营态卡片字段可追溯到 basis。

**P0 交付注记（2026-10-28）**

- 对象/边：`task`（钉钉 `tasks` + `todos`@我）；`ownsTask` / `taskAbout` / `taskInGroup`；`opportunity` 扩 `winRate` / `expectedGaapStartDate` / `ownerName`。
- 事件：新增 `colleague_chat`（仅钉钉单聊；按 name/nick/别名命中 role=collaborator|bte，只落 `count` + `topics`，不落正文；排除我在关系表里的本人行）；`report` 同时挂我与其提及客户；修掉「先截断后排序」导致留最旧 20 条的旧缺陷。
- 时间线：`data/ontology_timeline.json` 90 天窗口，同事件多主体合并（`subjects` 收齐 uid）；本地时间统一到分钟。
- 查询面：`GET /ontology/timeline`、`GET /ontology/query?view=today`；MCP `sa_ontology_timeline`（无 id 走全局）、`sa_ontology_tasks`。
- UI：本体页首个 tab「今日」= 待办（逾期/今日/未来 3 天/待安排）+ @我未回 + 近期日程 + 同事交流（7 天）；完成待办复用 `entity.setProp {status:'done'}`，重建不丢；客户 360 增「赢率/预计 GAAP/未闭环待办/群@我」。
- 未做（按分期）：微信单聊（微信 pack 无单聊会话）、`todo_created` / `todo_done` 事件、任务→商机直连（目前经客户/群间接可达）。

### P1
- `case` 对象 + `covers`（仅 confirmed）+ 覆盖矩阵（未知兜底）+ 人工绑定入口 `case.bind`。
- `opportunity` 扩字段 + `advances` 候选。
- 客户群任务视图。
- home 切到本体「今日」查询。

**验收**：四态不串；未知不计入缺口统计；`case.bind` 有审计；群→客户→项目可钻取。

### P2
- `focus` 对象 + 今日视图接入人工关注。
- PPL 阶段历史（每次 refresh 存 diff）。
- 其余页面（lifecycle / cases / team）收编到本体查询面。
- devata 待办接入 + BTE→项目批量策展导入。
- 清理 `project` 死条目。

## 7. 主要改动面

| 层 | 文件 |
|---|---|
| 声明 | `assets/models/ontology-schema.js` |
| 装配 | `assets/models/ontology-model.js` |
| 适配 | `scripts/lib/ontology/adapters/events.js`、新增 `timeline.js` / `tasks.js` |
| 编排 | `scripts/lib/ontology/index.js`、`materialize.js` |
| 写入口 | `scripts/lib/ontology/actions.js` |
| 查询 | `scripts/bridge.js`、`scripts/lib/ontology-mcp/tools.js` |
| 视图 | `assets/models/graph-model.js`（entity360）、`assets/pages/ontology.js`、后续 `home.js` / `lifecycle.js` / `cases.js` / `dingtalk.js` |
| 用例 | `test/ontology*.test.js`、新增 timeline / tasks / coverage 用例 |
