# 分支模型与命名规范

当前版本线 **0.1.0**（版本唯一载体是 `package.json`，tag 为 `v<version>`）。
模型是简化版 Git Flow：`master` 只收发布合并，`develop` 收日常集成，`release/x.y.z` 冻结版本，其余用短命分支。

## 长期分支

| 分支 | 职责 | 允许的合入来源 | 出线 |
| --- | --- | --- | --- |
| `master` | 发布主干，任何时刻都等于最近一次已发布版本 | `release/*`、`hotfix/*` | 合并后打 tag `v<version>` |
| `develop` | 日常集成分支，功能默认合入目标 | `feature/*`、`fix/*`、`chore/*`、`docs/*`、`refactor/*`、`test/*`、`perf/*` | 版本冻结时切出 `release/x.y.z` |

`master` 不接受直推，只走 MR，且不打补丁（补丁走 `hotfix/*`）。`develop` 由代码合并师（AW_OW_MERGE）直推并回读远端；其他角色与人工贡献不直推 `develop`，走 MR 或由合并师整合。

## 短命分支

| 前缀 | 用途 | 从哪拉 | 合回 |
| --- | --- | --- | --- |
| `feature/<scope>-<desc>` | 新功能 | `develop` | `develop` |
| `fix/<scope>-<desc>` | 普通缺陷修复 | `develop` | `develop` |
| `hotfix/<version>-<desc>` | 已发布版本紧急修复 | `master` | `master`（打 patch tag）并回合并 `develop` |
| `release/<x.y.z>` | 版本冻结与验收 | `develop` | `master`（打 tag）并回合并 `develop` |
| `ow/<工单号>-<短描述>` | 数字小队工单分支（AutoWonder 派单，按工单性质等同于 `feature/` 或 `fix/`）；一个工单只用一条，禁止复用他人工单分支，也不在他人分支上提交 | `develop` | `develop` |
| `chore/` `docs/` `refactor/` `test/` `perf/` | 杂务、文档、重构、测试、性能 | `develop` | `develop` |

`release/*` 上只收修复（`fix/` 与文档），功能开发一律进 `develop`，避免冻结范围漂移。

## 命名规则

- 全小写 `kebab-case`，`/` 只用一级：`feature/deck-export`，不写 `feature/a/b`。
- 数字小队（AutoWonder 开单）统一用 `ow/<工单号>-<短描述>`，以工单号为唯一线索；人工贡献用前缀式。
- 描述 2–5 个英文词，动词或名词短语；不用中文、空格、下划线、大写字母。
- 关联工单时末尾加 `-<编号>`：`feature/deck-export-142`。
- 版本分支必须是合法 semver：`release/0.1.0`，预发布写 `release/0.2.0-beta.1`。
- 禁止 `dev`、`tmp`、`test`、`mybranch`、`new` 这类无信息名字。
- 短命分支生命周期控制在两周内，合并后立即删除（远端与本地）。

提交信息沿用 `类型(范围): 说明`，类型取 `feat` `fix` `chore` `docs` `test` `refactor` `perf` `build` `ci`。

## 合并方向

```
feature/* ─┐
fix/*      ├─→ develop ─→ release/x.y.z ─→ master ─→ tag vX.Y.Z
chore/*    │                      └─────────┘（回合并 develop）
docs/*     │
ow/*      ─┘（数字小队工单分支，同 feature/fix）
hotfix/*  ─→ master（tag vX.Y.(Z+1)）─→ develop
```

- 功能合入 `develop` 用 squash，一个分支一条语义完整的提交；数字小队由合并师直推 `develop`，冲突按目标分支语义自行解决并记录取舍。
- `release/x.y.z` 验收通过后合入 `master`，tag 必须等于 `package.json.version`（`release.yml` 会校验）。
- 回合并冲突以 `master` 侧为准，解决后重新跑 `npm test`。

## 分支保护（Codeup 侧建议）

- `master`：禁止直推；只允许 `release/*`、`hotfix/*` 的 MR；CI 全绿；保护 `v*` tag 不让改删。
- `develop`：不设分支保护（2026-11-28 决定）；由代码合并师（AW_OW_MERGE）处理冲突后直推并 `git ls-remote` 回读，清单式回评；人工改动走 MR 自审。
- 合并后自动删除短命分支。

## CI 触发约定

- `.github/workflows/ci.yml`：push 到 `main` / `master` / `develop` / `release/**`，以及全部 PR。
- `.github/workflows/scorecard.yml`：只跟默认分支（`master` / `main`），新增长期分支不需要改。
- `.github/workflows/release.yml`：只由 `v*` tag 触发，与分支无关。

新增长期分支时，同步修改 `ci.yml` 的 `push.branches`，否则该分支没有推送门禁。

## 当前落地状态（2026-11-29）

- `master`：发布主干，含分支模型初始化提交；`package.json` 版本 0.1.0。
- `develop`：日常集成分支，远端已创建；由代码合并师直推或人工 MR 合入，master 的发布提交按期回合。
- `release/0.1.0`：0.1.0 版本线起点；不单独提功能，只收发布前修复。
- tag：`v0.1.0` 尚未打，等 `release/0.1.0` 合回 `master` 时创建。
