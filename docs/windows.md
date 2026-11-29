# Windows 支持（一期）

> **验收状态**：无 Windows 真机。以下能力以「代码 + 单元测试」为准，
> 尚未在真实 Windows 设备上完成端到端人工验收，Windows 也暂未纳入阻断性 CI 矩阵。遇到问题请附 `node -v`、`npm test` 输出与 `npm run doctor` 结果提 issue。

## 能做什么

- 纯静态页面：直接双击 `pages\index.html` 用浏览器打开（`file://` 模式），与 macOS 一致。
- 本地桥：`npm run bridge`（默认 `127.0.0.1:8765`），提供数据刷新、消息中心、升级等本地能力。
- 对外服务：`npm run serve`，默认只监听回环；对外监听需显式 `--host 0.0.0.0` 并配置访问白名单。
- 常驻服务：`npm run service install bridge --apply`，用「任务计划程序」（schtasks）注册登录时自启；
  `sync` 任务按 10 分钟周期运行。查看/卸载：

  ```bat
  npm run service -- status
  npm run service -- uninstall bridge --apply
  ```

- 平台适配：目录选择走 PowerShell `FolderBrowserDialog`；打开浏览器用系统默认处理器；
  外部命令经 `cmd /d /s /c` 执行；可执行文件解析兼容 `PATHEXT`。
- Skill 分发安装（与 `install.sh` 同口径）：

  ```powershell
  powershell -ExecutionPolicy Bypass -File skill\scripts\install.ps1 -Dest D:\open-workbench -Repo <仓库地址> [-Tag v2.0.0]
  ```

  做依赖检测（git / node≥22.5 / npm）→ 浅 clone → `npm run init` → `npm run doctor -- --json`；
  目标目录非空会拒绝执行。失败时输出一行 `{"ok":false,"error":"..."}`。

## 环境要求

- Node.js **>= 22.5**（升级核心与数字员工记忆库使用内置 `node:sqlite`）。
- 无需 `npm install`（零运行时依赖）。
- 建议先跑：

  ```bat
  npm run init
  npm test
  npm run doctor
  ```

## 与 macOS 的差异

| 能力 | macOS | Windows（一期） |
| --- | --- | --- |
| 常驻托管 | launchd LaunchAgent（`npm run agent:install`） | schtasks（`npm run service install ... --apply`） |
| 目录选择 | osascript | PowerShell FolderBrowserDialog |
| 打开外链/浏览器 | `open` | `Start-Process` |
| 日志目录 | `~/.open-workbench/logs` | `%USERPROFILE%\.open-workbench\logs` |
| 升级后重启桥 | launchctl kickstart | schtasks /End + /Run |

`npm run agent:install` / `remote:install` 仍是 macOS 专用脚本；Windows 请使用 `npm run service`。

## 尚未真机验证的点

- schtasks 计划任务的登录自启在域账号 / 受限权限下的行为。
- 路径含中文、空格、OneDrive 重定向用户目录时的读写。
- 端口占用/防火墙弹窗对桥启动的影响。
- Windows 自带 `tar.exe`（bsdtar）解包升级包的兼容性。
- `skill/scripts/install.ps1` 在 Windows PowerShell 5.1 与 PowerShell 7 下的行为（执行策略、中文路径、`npm` 为 `.cmd` 时的调用）。
- 目录选择弹窗的置顶与取消行为（PowerShell 版本差异）。

Windows 暂未纳入阻断性 CI 矩阵；可在 Windows 本地执行 `npm test` / `npm run test:packs` 验证路径处理、平台分支、升级打包/校验、服务计划生成等逻辑。
