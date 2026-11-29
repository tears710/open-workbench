# ADR-0001 · Pack 运行时：清单升 schema 2 的声明层

- 状态：已接受（PR-0 声明层）
- 日期：2026-11-28
- 范围：`scripts/lib/plugins/index.js` 的清单校验与注册表输出；不含运行时加载
- 上游：`407259-architecture-plan.md` ADR-001~007、`407260-dev-handoff.md` §六

## 背景

插件体系当前只承载「页面 + 只读 `data/`」：`plugin.json` 只有 `pages` 与 `data`，`validate()` 只认 `schema: 1`
与 `modules/pages/data` 三类字段；业务后端、刷新组、MCP 工具、定时任务无法随包声明，只能常驻核心。
治理审计（`docs/genericization-governance.md` G-09/G-10/G-11/G-26）要求业务能力可按包安装/卸载/禁用。

## 决策

采用 **扩展 `plugin.json` 到 schema 2、继续兼容 schema 1**，不新增 `pack.json`：

| 备选 | 取舍 |
| --- | --- |
| 新增 `pack.json` 并行 | 安装/签名/信任/市场/state 全部要双读，同一目录两种身份，冲突面最大 |
| **`plugin.json` 升 schema 2（选）** | 复用既有安装、签名、信任、市场与状态链路；`schema` 字段本身即兼容闸门 |
| 保持 schema 1 加字段 | 旧核心会忽略新字段并「装成功」，后端静默消失——不可接受 |

旧核心（只认 schema 1）读到 schema 2 明确拒绝并提示升级，避免「装上了但后端消失」。

## schema 2 声明字段

| 字段 | 形态 | 校验要点（PR-0 已落地） |
| --- | --- | --- |
| `kind` | `"page"`（缺省）\| `"pack"` | 声明任一 pack 字段时必须为 `pack` |
| `engines.core` | 版本 / 简单范围（`>=x.y.z` 等） | 语义化版本 |
| `backend.entry` | 包内相对 `.js` | 拒绝 `..`/绝对路径/反斜杠 |
| `caps[]` | `{id,t,grp,requires,pages}` | `id`、`grp` 以 `pack.<id>.` 开头；`requires` 支持原子/`cap:`/`packcfg:`/`packfile:` |
| `groups[]` | `{id,title,ttlMs}` | `id` 前缀同上；`ttlMs` 正整数 |
| `sources[]` | 与 `datasource-model.sources` 同形，必填 `id` | `id` 前缀；`cap`/`grp` 同前缀 |
| `datasets[]` | `{name,file,kind:"dynamic",maxBytes}` | 与 `data[]` **不重名**；包内相对 `.json/.js` |
| `routes[]` | `{method,path,write,scope}` | `path` 以 `/` 开头、无 `..`；`scope` 固定 `pack:<id>` |
| `mcp.tools[]` | `{name,kind,dataset?,scope}` | 工具全名 `pack.<id>.<name>`；`scope` 固定 `pack:<id>` |
| `jobs[]` | `{id,everySec,handler}` | `everySec ≥ 60` |
| `workers[]` | `{id,kind,handler}` | `kind` 以 `pack.<id>.` 开头 |
| `health[]` | `{id,title}` | 健康项全名 `pack.<id>.<id>` |
| `tests[]` / `dist[]` | 相对路径数组 | 拒绝 `..`/绝对路径/空段 |

`state.json` / `trust.json` / 安装指纹的 `schemaVersion` 仍写 `1`，不随清单版本变化。

## 五条硬约束判定（PR-0）

| 约束 | 判定 | 说明 |
| --- | --- | --- |
| 零运行时依赖 | 通过 | 只用 Node 标准库；根 `dependencies` 保持为空 |
| 零构建 / `file://` 可用 | 通过 | 本 PR-0 不改页面与前端脚本，`file://` 行为零差异 |
| 快照只读 | 通过 | 仅声明校验与注册表输出，无任何写路径 |
| 个人数据不入库 | 通过 | 无数据文件改动；测试夹具用临时目录 |
| 可回滚 | 通过 | 纯增量校验与只读输出，revert 即回到 v1 行为 |

## PR-1 宿主运行时语义（`scripts/lib/packs/host.js`）

- **加载对象**：仅 `schema: 2`、`kind: 'pack'`、带 `backend.entry` 且在本机 `state.json` 中启用的包；
  schema 1 页面包与停用包只进 `skipped`，不执行后端代码。
- **信任门槛**：`trust.json` 要求签名时，未签名/验签失败的包记 `error` 且不激活；本 PR 未新增签名交互。
- **核心版本**：`backend.engines.core` 不满足当前核心版本时拒绝激活，错误文案以「需升级核心」开头。
- **失败隔离**：单包 require/activate 抛错只记该包 `state: 'error'`，其余包照常激活，桥启动不受影响。
- **幂等**：`activateAll()` 对已激活包返回 `skipped`，不重复执行 `activate`；`disposeAll()` 逆序注销，重复调用返回空。
- **注销**：`dispose()` 同步调用包的 `dispose`，耗时超过 5s 只记日志告警（`DISPOSE_TIMEOUT_MS`），不强制中断。
- **数据面**：`host.data.atomicWrite(name, content)` 写入 `OW_HOME/pack-data/<id>/`，临时文件 + `rename`，文件 `0600`；
  文件名白名单 `[a-z0-9][a-z0-9_.-]{0,63}`。
- **file:// 与权限边界**：`file://` 打开不经桥，不加载任何包后端；包后端与宿主同进程同权限、无沙箱，
  仅签名/受信包可激活是唯一边界（已写入「五条硬约束」）。
- **本 PR 不做**：不注册路由/能力/刷新组/定时任务/MCP 工具，也不删除任何核心业务能力（消费面在 PR-2）。

## PR-2 消费面收缩（ow/60727）

- **caps**：`caps.evaluate()` 接受 `extraCaps`（来自已安装包的 `caps[]`），桥的 `capsView` 与物化缓存同源注入；
  禁用/卸载的包不再贡献能力，页面与健康总览同步消失。
- **刷新组**：`refresh.groups` 只保留核心组；包组名 `pack.<id>.<name>` 由注册表动态并入，`--only pack.<id>.<name>`
  可用；没有核心 runner 的包组记为「包内后端刷新」，不落失败。
- **live 数据面**：包的 `live[]` 声明（`{type:'mcp',server,tool}`，channel 前缀 `pack.<id>.`）注册进 live 注册表，
  桥可 `reload()` 热挂；核心表（7 条业务数据面）保持原位——移除会破坏既有能力，与「不动核心里程碑」相悖。
- **MCP**：key 缺省 scope 收缩为 `snapshot/kb/meta/task`；`live/report` 仅在对应能力就绪时可见；
  包工具以 `pack_<id>_<name>` 暴露、scope 固定 `pack:<id>`，调用时校验包仍激活（未激活返 403，不静默丢弃）；
  `pack:<id>` 写入前按 `^pack:[a-z][a-z0-9-]{1,31}$` 校验，非法值直接报错。
- **desktop 白名单**：`dist[]` glob 限定包内可取文件；`plugin.json` 与入口页/数据文件始终可读。
- **未做**：`router.reply.triage` / `crs.scan` / `report.weekly` 仍由核心注册（无包可承接，删掉即回归）；
  ledger 试点（先加包后删核心，解耦 `presales/classify.js`）走独立分支 `ow/60667-ledger-pilot`。

## 影响

- `scripts/lib/plugins/index.js`：`validate()` 接受 `1|2` 并新增 v2 校验；`registry()` 输出
  `caps/groups/sources/routes/mcp/jobs/workers/health`（schema 1 包与无包时为空集合）。
- 现有消费者：`capsdoc.js`、`bridge.js` 读 `packs/modules/pages/datasets`；PR-2 起 `bridge.js`、
  `refresh.js`、`mcpserver`、`desktop` 另读 `caps/groups/live/mcp/dist`（无包时均为空集合，行为不变）。

## 关联

- 交叉工单：#60658（市场签名/安装交互，本单不碰）、#60656（内容未知，评审对齐）。
- 历史方案：`docs/plugin-architecture.md` 为 v1 历史归档，本 ADR 为新契约依据。