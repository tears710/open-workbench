# 桌面安装包

Open Workbench 提供 macOS / Windows / Linux 桌面安装包：内置 Electron 壳与 Node 运行时，
安装后双击即可使用，不依赖本机 Node.js、npm 或命令行。

## 下载

安装包随每次 Release 上传，命名固定（`<version>` 为发布版本）：

| 平台 | 文件 | 说明 |
| --- | --- | --- |
| macOS（Apple Silicon） | `open-workbench-desktop-<version>-mac-arm64.dmg` / `.zip` | dmg 拖入「应用程序」；zip 解压后直接运行 |
| macOS（Intel） | `open-workbench-desktop-<version>-mac-x64.dmg` / `.zip` | 同上 |
| Windows x64 | `open-workbench-desktop-<version>-win-x64.exe` | NSIS 安装器，可选安装目录，创建桌面与开始菜单快捷方式 |
| Windows x64（便携） | `open-workbench-desktop-<version>-win-x64-portable.exe` | 免安装，单文件运行 |
| Linux x64 | `open-workbench-desktop-<version>-linux-x86_64.AppImage` / `open-workbench-desktop-<version>-linux-amd64.deb` | AppImage 直接运行；deb 走系统包管理 |

同目录的 `desktop-checksums-<os>-<arch>.txt` 是各平台产物的 sha256 清单；
`update-manifest.json` 的 `versions[].desktop[]` 也登记了这些下载地址，页面「系统设置 → 版本与升级」会直接列出。

> 仓库默认产物未签名、未公证。macOS 首次打开如提示「无法验证开发者」，
> 在「系统设置 → 隐私与安全性」选择仍要打开，或右键 → 打开；Windows SmartScreen 选择「更多信息 → 仍要运行」。
> 校验文件完整性请优先使用 checksums。

### 签名与公证（凭据就绪即生效）

构建脚本按环境变量自动启用，缺变量时行为与上面一致：

| 平台 | 变量 | 作用 |
|---|---|---|
| Windows | `CSC_LINK` + `CSC_KEY_PASSWORD` | 代码签名（.pfx 路径或 base64） |
| macOS | `CSC_LINK` / `CSC_NAME` | Developer ID 证书签名 |
| macOS | `APPLE_ID` + `APPLE_APP_SPECIFIC_PASSWORD` + `APPLE_TEAM_ID` | notarytool 公证（三者齐全且已有证书时启用） |

`release.yml` 已把同名 GitHub Secrets 传入各平台构建步骤；未配置 Secrets 时
`node scripts/desktop.js build` 会打印「未公证：缺 …」并继续产出未签名安装包。
`npm run release:verify` 只校验 sha256 与结构，不检查签名/公证结果。

## 安装后会发生什么

- 应用首次启动把内置代码模板（payload）复制到应用数据目录，并在那里启动本地桥；仓库代码不会被修改。
- 页面数据快照与代码模板同在应用数据目录的 `payload/data/`（macOS `~/Library/Application Support/Open Workbench/payload`，
  Windows `%APPDATA%\Open Workbench\payload`，Linux 对应 Electron userData 目录）；安装包升级只覆盖模板文件、不删除额外生成的数据。
- 个人配置、用户空间、升级状态仍在 `~/.open-workbench/`（`config.json`、`users/`、`updates/`、`update.json` 等），卸载或升级都不会删除。
- 数据目录（macOS 菜单「Open Workbench → 打开数据目录」）默认打开 `~/.open-workbench`；
  日志在应用日志目录下的 `logs/desktop.log` 与 `logs/bridge.log`，菜单「帮助 → 打开日志目录」可直接打开。
- 本地桥只监听回环地址，端口由系统分配；页面探桥会优先使用当前窗口的 origin，再回退 8765–8769。
- 同一时间只允许一个实例；再次启动会聚焦已有窗口。

## 两层升级

桌面端有两层，互不干扰：

1. **安装包层**：新的安装包携带更新的 payload。应用启动时比较内置版本与用户数据目录里的 payload 版本，
   只有安装包更新时才覆盖 payload（个人数据不动）。
2. **平台内升级层**：与纯 Web / CLI 部署一致，通过 HTTPS 清单把新代码应用到 payload 目录，
   校验 sha256（可选 ed25519 签名）、升级前备份、失败回滚。桌面壳轮询到升级或回滚完成后会自动重启桥并刷新页面。

因此日常小版本无需重新下载安装包；安装包用于首次安装、离线分发或升级 Electron 壳本身。

## 本机构建

```bash
node scripts/desktop.js prepare                 # 生成 .desktop-payload（排除个人数据与本机配置）
node scripts/desktop.js build --mac --arm64     # 当前平台默认；也可 --win / --linux、--x64 / --universal
node scripts/desktop.js build --mac --arm64 --dir   # 只产未打包 .app，便于本机验证
node scripts/desktop.js verify                  # 复核产物 sha256
```

- 首次构建会在 `desktop/` 安装 Electron 与 electron-builder（仅开发依赖，根仓库仍零运行时依赖）。
- 国内网络可用 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/` 加速 Electron 下载。
- 未签名的本机构建可加 `CSC_IDENTITY_AUTO_DISCOVERY=false` 跳过 macOS 签名探测。
- 产物输出到 `dist/desktop/`，附带 `desktop-checksums-<os>-<arch>.txt`；`dist/` 与 `.desktop-payload/` 均不入库。

## CI 发布

`.github/workflows/release.yml` 在打 tag 后并行构建：

- macOS（`macos-latest`）：arm64 与 x64 两套 dmg/zip；
- Windows（`windows-latest`）：NSIS 安装器与 portable；
- Linux（`ubuntu-latest`）：AppImage 与 deb。

各平台任务把安装包与校验清单补传到同一草稿 Release；`verify-release` 会逐个确认安装包存在、
用 checksums 复核字节，然后才允许草稿转正式。发布清单由 `release.js build ... --desktop` 写入固定下载地址。

## 安全边界

- payload 文件清单来自 `git ls-files`，只允许 `data/*.example` 与 `tools/*.json.example`（及业务 schema）；
  `.env`、`*.pem`、`*.log`、`dist/`、`shots/`、`workspace/`、`desktop/` 等一律排除。
- 渲染进程 `sandbox` + `contextIsolation`，禁用 `nodeIntegration`；外部链接交给系统浏览器；
  WebView 与权限请求默认拒绝。
- 桥接口仅回环可访问，并要求 `X-Open-Workbench: 1` 请求头；桌面壳只加载本地桥页面。
