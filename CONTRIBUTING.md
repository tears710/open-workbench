# 参与贡献

感谢参与。这个项目刻意保持**零运行时依赖、零构建**，请在提交前确认下面的约束。

## 环境

- Node.js **>= 22.5**（`node:sqlite`）
- 无 `npm install` 步骤；不要引入运行时依赖
- 建议先执行 `npm run init`（从 `*.example` 生成缺失的数据占位）

## 开发与自测

```bash
npm test                 # 核心单元测试（跨平台：node --test "test/core/*.test.js"）
npm run test:packs       # 包能力测试（test/packs/**/*.test.js；CI 与 npm test 同时跑）
npm run lint             # oxlint（可选，走 npx）
npm run bridge           # 本地桥
npm run doctor           # 环境体检
```

页面改动请用浏览器实际打开验证（`pages/index.html` 或桥地址），说明里写清验证方式；未验证的 UI 请明确标注。

## 必须遵守的红线

1. **个人数据不入库**：`data/` 只提交 `*.example` 模板；`tools/*.json`、`~/.open-workbench/`、日志、截图、客户材料都不要提交。
   新增数据产物时同步更新 `.gitignore` 与模板。
2. **不加依赖**：能用 Node 内置模块解决就不要引包；确有必要请先开 issue 讨论。
3. **平台中立**：新代码不要直接写死 `osascript` / `open` / `launchctl` 等平台命令，走 `scripts/lib/platform.js`
   与 `scripts/lib/service.js`；无法抽象的能力要写清降级行为。
4. **安全默认值**：监听默认回环；外部输入按边界校验；渲染到页面的一律转义；升级/删除等高风险动作要可回滚或显式确认。
5. **隐私文案与口径**：涉及隐私、数据来源、统计口径的文案改动需在 PR 中说明原因。

## 分支

日常开发从 `develop` 切短命分支（`feature/` `fix/` `chore/` `docs/`），MR 合回 `develop`；版本冻结在
`release/x.y.z`，只收修复；发布时把 `release/*` 或 `hotfix/*` 合入 `master` 并打 `v<version>` tag。
完整模型、命名规则与分支保护建议见 [分支模型与命名规范](docs/branching.md)。

## 提 PR

- 一个 PR 做一件事，附动机与影响面；行为变化请同步文档（`README.md` / `docs/`）。
- 新增/修改逻辑请带测试；测试必须跨平台（不要在测试里依赖 bash、launchd、系统绝对路径）。
- 涉及升级、服务安装、数据同步的改动，请在 PR 描述里写清回滚方式。
- 提交信息用「类型(范围): 说明」，例如 `fix(bridge): 校正设备名转义`。

## 发布

发布走 `release/x.y.z` → `master` 的分支流（见 [docs/branching.md](docs/branching.md)），维护者流程见
[docs/upgrade.md](docs/upgrade.md)：`npm run release:prepare -- <patch|minor|major|x.y.z>` 递增版本并在
[CHANGELOG.md](CHANGELOG.md) 插入结构化条目；打 `v<version>` tag 会触发「构建多端产物 → 草稿复核 → 正式发布」三道门禁。
四端命令统一走 `bin/open-workbench.js`；技能分发（`npm run skill:install` 等）见 [docs/skill-distribution.md](docs/skill-distribution.md)。
