# 外置插件包（页面扩展）

> 状态：v1 已实现（2026-11-25）。目标是把「只服务某类场景的页面」从核心移出去，
> 核心只保留壳、桥、导航运行时、能力判定与安装/升级链路；专题页面按包安装、可停用、可卸载。
>
> 历史的大宿主方案（`sa-plugin-host` / LocalNexus）见 [插件化架构（历史归档）](plugin-architecture.md)，
> 本文描述的是**仓库内轻量落地**：声明式清单 + 同源页面 + 受控桥路由，不执行插件代码、不开放插件路由。

## 1. 边界

| 层 | 内容 |
|---|---|
| 核心 | 页面壳与导航运行时（`assets/components/core.js`）、桥（`scripts/bridge.js`）、能力判定（`caps` / `_caps.js`）、安装/升级链路、插件安装器（`scripts/lib/plugins`） |
| 插件包 | `plugin.json` 清单；页面 HTML、页面脚本、样式与架构图等静态资源；可选声明新产品域与能力依赖 |
| 用户数据 | 仍在 `~/.open-workbench` 与 `data/`（本机生成），插件包不携带个人数据 |

v1 明确不做：插件执行任意 Node 代码、注册桥路由、访问凭据、写 `data/`。

## 1.1 随仓库分发的包

| id | 名称 | 说明 |
|---|---|---|
| `ipd` | AI×IPD 认知库 | 专题认知页；内容源仍由核心 `npm run ipd` 生成 |
| `agentops` | 数字员工与 AgentLoop | `dispatch` / `agents` / `agentloop` 三页与「数字员工」产品域；依赖本机 QoderWake daemon 与 SLS 日志 |
| `sales` | 客户经营 | `lifecycle` / `presales` / `leads` / `ainews` 四页与「客户经营」产品域；客户盘面数据仍由核心刷新链路生成 |
| `growth` | 汇报复盘与目标 | `workflow` / `report` / `team` / `okr` / `strategy` / `learn` 六页，声明「汇报复盘」与「目标战略」两个产品域 |

新包放进 `plugins/<id>/` 即出现在市场目录；`npm run plugins -- validate <id>` 校验清单与文件，
`install <id>` 安装到 `~/.open-workbench/plugins` 并即时并入导航（页面可见性由清单 `requires` + 页级开关 `off` 共同决定）。

## 2. 目录约定

```
<仓库>/plugins/<id>/                 # 市场目录（编辑态，随发行物分发）
  plugin.json
  pages/<name>.html                  # 页面入口（必须根级文件名 <name>.html）
  assets/...                         # 随包静态资源

<OW_HOME>/plugins/<id>/              # 安装态（默认 ~/.open-workbench/plugins）
  .open-workbench.json               # 安装指纹：schemaVersion / version / installedAt / digest
  ...                                # 清单与页面原样复制
<OW_HOME>/plugins/state.json         # 启停状态（0600）：packs.<id>.{enabled,version,installedAt}
<OW_HOME>/plugins/.trash/            # 卸载/覆盖安装的回收目录（可人工还原）
```

`OW_HOME` 可覆盖（测试与多实例）；`OW_ROOT` 决定市场目录与桥的静态根。

## 3. 清单契约

```json
{
  "schema": 1,
  "id": "ipd",
  "name": "AI×IPD 认知库",
  "version": "1.0.0",
  "minCore": "2.0.0",
  "description": "一句话说明（≤240 字）",
  "publisher": "open-workbench",
  "tags": ["知识", "IPD"],
  "modules": [
    { "id": "sales-ops", "t": "销售运营", "ico": "◈", "d": "新域说明" }
  ],
  "pages": [
    {
      "id": "ipd",
      "file": "ipd.html",
      "entry": "pages/ipd.html",
      "t": "AI×IPD 认知库",
      "ico": "⏳",
      "module": "knowledge",
      "requires": ["kb"],
      "tab": true
    }
  ],
  "data": [
    { "name": "outline", "file": "data/outline.json" }
  ]
}
```

规则（`scripts/lib/plugins/index.js#validate`）：

- `id`：小写字母开头，2–32 位 `[a-z0-9-]`；`version` / `minCore` 为语义化版本。
- `modules[]`：可选；`id` 不得与核心产品域重名（重名时核心优先，包内页面会落「未归类」）。
- `pages[].file`：根级 `<name>.html`，安装期校验与核心 `pages/<file>` 不重名。
- `pages[].module`：归属产品域 id；可引用核心域（如 `knowledge`），也可引用本包 `modules[]`。
- `pages[].requires`：能力 id 数组，全部 `ok` 时页面可见（与 `caps` 同口径）。
- `pages[].entry`：包内相对路径，禁止 `..`、绝对路径、非 `.html`。
- `data[]`（可选）：只读数据集声明。`name` 为 1–32 位小写字母数字/下划线/连字符且不重复；
  `file` 必须是 `data/` 下的 `.json` 或 `.js`，禁止 `..` 与绝对路径；文件须存在且 ≤ 1MB。
  这是 v1 的权限面：**只有声明的数据集能被页面读到**，其余包内文件不经数据面暴露。
- 单包页面上限 20，页面 id / 模块 id 不得重复；数据集上限 20。

## 4. 安装、升级、启停、卸载

- 安装：校验清单 → 检查 `minCore` 与核心页面重名 → 复制到暂存目录并写指纹 → 原子替换；
  覆盖旧版本前移入 `.trash/<id>-<时间>`，失败回滚。
- 幂等：同版本同摘要返回 `unchanged`；版本回退在未 `force` 时拒绝。
- 改动保护：安装后若文件被本地修改（树摘要变化），覆盖需显式 `force`。
- 启停：写 `state.json`，停用的包不进入注册表、不托管页面、不参与导航。
- 卸载：目录移入 `.trash`（不删除），清除状态，供人工还原。

同款语义来自 Skill 分发（摘要、改动保护、回收目录），便于以后共用升级通道。

命令行（与设置页同一套逻辑，无界面场景与脚本化部署用）：

```
npm run plugins -- list [--json]          # 市场 + 安装态概览
npm run plugins -- validate [<id>]        # 校验清单与页面/数据集文件
npm run plugins -- install <id> [--force] [--dry-run]
npm run plugins -- enable|disable <id>
npm run plugins -- uninstall <id>         # 移入 .trash，可人工还原
```

`--home` / `--root` 可覆盖安装目录与市场目录（测试、多实例）；`open-workbench plugins ...` 等价。

## 5. 运行时与托管

- 页面 URL：`/<id>.html`（根级），由桥在静态层之前拦截，只服务「已安装且启用」的包。
- 包内资源 URL：`/plugin-asset/<id>/<相对路径>`；扩展名白名单复用 `scripts/lib/statics.js`，
  拒绝 `..`、隐藏段、软链逃逸。
- 只读数据面（Extension API v1）：清单 `data[]` 声明的数据集走 `/plugin-data/<id>/<name>`，
  未声明的包内文件一律 404；仅 `.json` / `.js`、单文件 ≤ 1MB、安装/启停/卸载即生效。
  页面里 `<script src="/plugin-data/<id>/<name>">` 或 `fetch(...)` 均可，响应带 `nosniff`。
  已启用包的数据集同时进入 MCP `sa_collections`（`kind=plugin`），外部 Agent 可先发现再经同一路径读取。
- 页面内的核心资源用相对路径（如 `../assets/components/core.js` → `/assets/...`），
  包内资源用 `/plugin-asset/<id>/...` 绝对路径。
- 注册表：桥把已启用包的 `modules` / `pages` 并入 `GET /caps` 的 `registry`，并写入 `data/_caps.js`；
  前端 `core.js` 在启动时合并进 `MODULES` / `PAGES`（`file://` 直开不合并，避免无桥死链）。
- 可见性：`CAPS.plugins[<page id>]` 由包的 `requires` 计算，缺依赖即隐藏；导航、⌘K、域内 Tab 同步生效。
- 页面文件被停用/卸载后立即 404；已打开的页面刷新即失效。

## 6. HTTP 接口（桥，需 `X-Open-Workbench: 1`）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/plugins` | 市场目录 + 安装态 + 摘要（`packs[]` / `summary`） |
| POST | `/plugins/install` | `{ id, force?, dryRun? }`；`created` / `updated` / `unchanged` / `blocked` |
| POST | `/plugins/toggle` | `{ id, enabled }` |
| POST | `/plugins/uninstall` | `{ id }`（移入回收目录） |

写操作会重算能力快照（`data/_caps.js`）并广播 `plugins-changed` 事件；导航在下次页面加载时生效。

## 7. 制作一个新包

1. `plugins/<id>/plugin.json` 按 §3 填写；`pages[].module` 先决定归入哪个产品域。
2. 页面从核心页面复制骨架（引入 `../assets/components/core.js` 与自己的页面脚本），
   `<body data-page="<page id>">` 与清单一致。
3. 包内资源放在 `assets/` 下，页面里引用 `/plugin-asset/<id>/...`；静态数据放 `data/` 并在清单 `data[]` 声明，
   页面用 `/plugin-data/<id>/<name>` 读取。
4. 在系统设置 → 插件市场安装（或 `npm run plugins -- install <id>`）；刷新任意页面查看导航与页面。
5. 包变更后重新安装即升级；本地改动默认被保护。

示例：`plugins/ipd/`（AI×IPD 认知库）。其内容源 `tools/ipd.json` 仍由核心 `npm run ipd`
物化到 `data/ipd.js`（含内网索引，按用户本机生成、不入库），包只分发页面与样式。

## 8. 测试

- `test/plugins.test.js`：清单校验（含 `data[]` 权限面）、真实桥安装/幂等/改动保护/启停/卸载、页面与资源托管、数据面护栏、穿越护栏。
- `test/plugins_cli.test.js`：CLI 参数、清单校验、临时 OW_HOME 下的安装 / 启停 / 卸载闭环。
- `test/ipd_page.test.js`：示例包骨架与核心解耦断言。
- 失败样例参考 `validate()` 的错误文案；新增字段需同步清单契约与测试。
