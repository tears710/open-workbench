# Skill 分发

把本仓的 `skill/`（核心技能）与 `skill-packs/business/`（业务能力包）像普通软件一样装进 Agent 的技能目录，并跟踪版本与改动。
灵感来自 [skills-manager](https://github.com/xingkongliang/skills-manager)：技能是可安装、可升级、可卸载的产物，而不是一份拷贝来拷去的手册。
实现：`scripts/lib/skillpack/index.js`（纯 Node，零依赖）；命令行：`scripts/skill.js`（也可 `open-workbench skill …`）。

## 核心技能与业务包

仓库内置两套可安装技能，各自是含 `SKILL.md` 的独立目录：

| 源码目录 | 技能名 | 范围 |
| --- | --- | --- |
| `skill/` | `open-workbench` | 核心：部署 / 升级 / 诊断 / 通用能力，外加通用 MCP、知识库、探活、待办、大模型通道 |
| `skill-packs/business/` | `open-workbench-business` | 业务：客户经营 / OKR / 钉钉办公与群运营 / 线索 / 案例库 / 数字员工 / AgentLoop，连同 `init-skills` 岗位依赖编排 |

- `npm run skill:install` / `skill:update` **默认只装核心技能**；业务包用显式命令安装：

  ```bash
  npm run skill:install:business   # = node scripts/skill.js install --source skill-packs/business
  npm run skill:update:business
  npm run skill:uninstall:business
  ```

- 两者装到同一 `--dest` 下的不同子目录（`open-workbench/` 与 `open-workbench-business/`），各写一份 `.open-workbench.json`，互不覆盖；`skill:status` 会一并列出。
- **迁移**：旧版单包（`open-workbench` 内含业务 references）升级到核心后，业务内容会从核心目录移除；需要业务能力时再 `npm run skill:install:business`。旧安装目录不会被自动删除，可用 `skill:uninstall` / `skill:uninstall:business` 移入回收目录。
- 发布产物当前只打包核心技能（release `paths: ['skill']`）；业务包从仓库 `skill-packs/business` 目录安装，或自行打包后用 `--from <tar.gz>` 安装。

## 命令

```bash
# 查看已装技能、版本、是否落后于当前仓库版本、是否被改过
npm run skill:status -- [--dest ~/.qoder/skills] [--json]

# 安装 / 升级（同版本重复执行是幂等的，输出 action=unchanged）
npm run skill:install -- [--dest <目录>] [--from <技能目录或 tar.gz>] [--force] [--dry-run]
npm run skill:update  -- [--dest <目录>] [--from <…>] [--force] [--dry-run]

# 卸载（默认移入 <dest>/.open-workbench-trash/<name>-<时间戳>/，不是删除）
npm run skill:uninstall -- [--name open-workbench] [--dest <目录>] [--yes] [--dry-run]
```

默认目标目录 `~/.qoder/skills`（Qoder / QoderWork 的技能加载路径）；其他 Agent 运行时用 `--dest` 指到各自的 `skills/` 目录，
常驻桥可用环境变量 `OW_SKILL_DEST` 覆盖。`--from` 接受两种来源：技能目录（含 `SKILL.md`，允许外面套一层目录）或发布产物
`open-workbench-skill-<version>.tar.gz`（版本默认从产物文件名提取，`--version` 可显式覆盖）。

本地桥（仅回环 + `X-Open-Workbench: 1`）暴露同一能力，页面或外部智能体可直接调用：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/skill/status` | 已装技能、版本、`modified` / `outdated` 标记 |
| POST | `/skill/install` | `{confirm?}`；覆盖被改过/非本工具管理的技能需 `confirm:"overwrite"`；成功 200（`action=created/updated/unchanged`），被保护拒绝 409 |
| POST | `/skill/uninstall` | `{name?}`；移入回收目录，非本工具管理 409 |

### 扫描 → 去重 → 按勾选引入

设置页「技能与 MCP」（`settings.html#skillmcp`）不让人手输路径：桥先只读扫描已登记的技能目录，同名技能合并成一行并标出冲突，再由用户勾选要复制到 `~/.qoder/skills` 的项。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/skills` | 只读扫描：来源 `sources`、去重后的 `skills`（含 `variants` / `conflict` / `conflictReason`）、`summary` 与已装元数据 `installed` |
| POST | `/skill/import` | `{items:[{name, role?, from?}], dryRun?, confirm?}`；最多 40 项。`from` 必须 realpath 命中扫描器现场产出的目录，停用目录一律拒绝；`dryRun` 只回动作不落盘，覆盖被改过的技能需 `confirm:"overwrite"` |

- 去重口径：同一技能名跨来源时，`multi-effective`（多个宿主同时生效）/ `version-diff` / `size-diff` 才会标 `conflict`，同一来源多版本不算；每个来源保留一条 `variant`（不展开全文件树）。
- 扫描目录登记在 `config.skills.sources`（`dir` 需以 `~/` 或 `@repo/` 开头，`role` 为小写标识）；设置页的「扫描范围」写 `config.skills.import.roles` / `reusability`，用于筛选候选，实际引入仍以勾选为准。
- 引入复用 `skillpack.install`：暂存目录 + rename、重复执行 `unchanged`、被改动默认拒绝、卸载进回收目录；引入成功后桥只重扫技能段并并回健康快照（`POST /health/check {group:"skills",quick:true}`），不跑 CLI / MCP 握手。

## 版本与改动跟踪

每个安装目录写一份 `.open-workbench.json`：

```json
{
  "schemaVersion": 1,
  "name": "open-workbench",
  "version": "2.0.0",
  "source": "/path/to/repo/skill",
  "installedAt": "2026-11-25T00:00:00.000Z",
  "digest": "sha256(相对路径 + 大小 + 内容)"
}
```

- **版本**：取自当前仓库 `package.json`（安装时）或 `--version`，与发布产物同号；`status` 会把它和当前版本比较，低者标 `outdated`。
  已装版本高于目标版本时默认拒绝（避免仓库落后时静默降级），确认要降级才加 `--force`。
- **改动**：安装后按文件树重算摘要，与 `digest` 不一致标 `modified`。
- **保护**：目标已存在但**没有** `.open-workbench.json`（不是本工具装的），或已被修改过，默认拒绝覆盖；确认要覆盖时加 `--force`。
- **可逆**：卸载移进同目录的回收站，`status` 不会读它；误删可手工移回。

## 与多端产物、升级的关系

- 发布时 `skill` 端产物（`open-workbench-skill-<version>.tar.gz`）就是可安装包，版本随 release 走（见 [版本升级](upgrade.md)）。
- 平台内升级只替换代码树，**不会**自动改 Agent 技能目录；升级后执行一次 `npm run skill:update` 即可（同版本无改动时是 no-op）。
- 装到 `~/.qoder/skills` 后，系统健康页（`health.html`）里这个技能会从「未生效」变为可复用；本仓工作台的 AI 走 QoderCLI headless 时只放开 `Skill` 工具，纯提示词技能可直接复用。

## 安全边界

- 只写 `--dest` 指定的目录；不读写凭据，不调用 `qodercli skills enable/disable`，不执行技能里的任何脚本。
- 解包走系统 `tar`（macOS / Linux 自带，Windows 10+ 自带 bsdtar），解到临时目录后再定位含 `SKILL.md` 的根；安装用「暂存目录 + rename」，失败不留半成品。
- 技能名限定 `[a-z0-9][a-z0-9._-]*`，拒绝路径穿越；`--dry-run` 只报计划不落盘。
