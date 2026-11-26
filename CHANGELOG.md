# 更新日志

记录 Open Workbench 的版本变更。新条目由 `npm run release:prepare -- <patch|minor|major|x.y.z>` 生成，
每版固定三段：发布概览 / 用户可见更新 / 开发者与治理更新；发布正文由 `npm run release:notes` 从本文件抽取。

## [2.0.0] - 2026-11-25

### 发布概览

- 开源发行基线：零依赖静态多页站 + 本地常驻桥，平台内升级、跨平台适配与 Skill 分发齐备。

### 用户可见更新

- 28 个页面覆盖驾驶舱 / 客户经营 / 沟通协作 / 汇报复盘 / 知识资产 / 目标战略 / 数字员工七个域。
- OA 登录更省事：个人中心「从浏览器识别」按本机历史与 Cookie 域名自动填入 OA 链接（首次打开自动试一次）；未登录不再跳转，功能页按快照只读，右下角提示登录。识别被系统权限拦截时会直接给出「完全磁盘访问权限」设置入口。
- 工作台浏览器：把日常 Chrome 锁数据目录 / 免权限诉求收成一步——「打开工作台浏览器」拉起独立数据目录的 Chrome，在里面登录一次 OA 即可自动登录；识别也会回落到这个窗口（免完全磁盘访问权限、不动日常浏览器配置）。
- 本地服务探活自愈：页面打开时服务未起，之后服务恢复会自动重连（无需刷新）；登录失败会带出具体原因（请求超时 / 旧实例等）。
- OA 链接填 SSO 跳板（如 `login.example.com`）也能登录：校验身份时自动改用 CRD 身份接口，且先认身份再判登录页，不再误报「HTTP 404 / 登录态失效」。
- 系统设置 → 版本与升级：HTTPS 清单 + sha256（可选 ed25519 签名）校验、升级前备份、失败自动回滚。
- 桌面安装包：macOS dmg/zip（arm64 / x64）、Windows NSIS/便携版、Linux AppImage/deb；内置 Node 与桥，双击即用，
  个人配置与用户空间保留在 `~/.open-workbench/`，页面快照随 payload 存放；安装包层与平台内升级层独立演进。
- Skill 分发：`npm run skill:status|install|update|uninstall` 把工作台技能装进 Agent 技能目录，版本与改动可追踪，改过的文件默认不覆盖，卸载可还原。
- 统一命令行 `open-workbench <serve|bridge|refresh|init|doctor|update|release|skill>`，四端共用同一入口。
- 演示模式、⌘K 跳转、消息中心与日志审计等日常能力。

### 开发者与治理更新

- 多端产物：一次发布从同一 `git HEAD` 产出 full / site / skill / bridge 四份包与 `checksums.txt`，清单支持 `artifacts` 与 `platforms`（os-arch 覆盖，键与 Tauri 同口径）。
- 桌面构建链：`scripts/desktop.js prepare|build|start|verify` 生成安全 payload（排除个人数据与本机配置）并调用 electron-builder；
  CI 三平台并行构建安装包、补传草稿 Release 并按 `desktop-checksums-*.txt` 复核；清单 `desktop[]` 提供下载地址。
- 发布工具链：`release:prepare`（版本 + 结构化 CHANGELOG）→ `release:build`（多端产物 + 清单/签名）→ `release:verify`（sha/size/签名/平台门禁）→ `release:notes`（发布正文）。
- CI 三道门禁：构建并本地校验 → 草稿附件回下载复核 → 通过后才正式发布；tag 与 `package.json` 版本强制一致。
- 升级核心按「平台条目 → full 产物 → 通用 url」选包，旧客户端与旧清单继续可用。
- 全量单元测试（`node --test test/`，macOS / Linux / Windows 三平台 CI，Node 22/24）。
- 安全模型与个人数据边界见 `SECURITY.md`、`docs/architecture.md`。
