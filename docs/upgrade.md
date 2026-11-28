# 版本升级（平台内自动升级）

工作台自身可以在「系统设置 → 版本与升级」里检查并升级，全程不离开页面，也不会改动个人数据。

## 设计原则

- **只换代码，不碰数据**：升级包来自 git 跟踪文件；`data/` 真实快照、`~/.open-workbench/`、`tools/*.json` 本机配置都不在包内，也不会被覆盖。
- **可验证**：包按清单里的 `sha256` 与 `size` 校验；配置了 ed25519 公钥时，清单必须带合法签名。
- **可回滚**：应用前把当前代码树备份到 `~/.open-workbench/updates/backup-<旧版本>-<时间戳>/`，复制失败自动用备份还原；也可手动「回滚上次升级」。
- **进程外执行**：升级由独立进程（`scripts/update.js`）完成，桥本身可以被替换；检测到常驻服务时自动重启桥，否则提示手动重启。
- **保守应用**：只覆盖/新增文件，不删除新版本里已移除的旧文件，避免误删用户资产。

## 多端产物

一次发布从同一个 `git HEAD` 产出四份可独立分发的产物（只含已跟踪文件，`data/` 真实数据与凭据绝不入包）：

| 产物 | 包名 | 内容 | 用途 |
| --- | --- | --- | --- |
| full | `open-workbench-<version>.tar.gz` | 整仓跟踪文件 | 自托管与平台内升级（清单 `url` 指向它） |
| site | `open-workbench-site-<version>.tar.gz` | `pages/` `assets/` `data/`（仅模板） | 纯静态站分发；数据由本机 refresh / 桥生成 |
| skill | `open-workbench-skill-<version>.tar.gz` | `skill/` | Agent Skill 分发（含 mac/linux 与 Windows 安装脚本） |
| bridge | `open-workbench-bridge-<version>.tar.gz` | `scripts/` `tools/` `config/` `assets/models/` `bin/` `package.json` | 无界面常驻自动化端（含 `open-workbench` 统一 CLI） |

清单的 `versions[]` 条目可额外携带 `artifacts`（按 `kind` 登记各端产物）与 `platforms`（按 os-arch 覆盖升级包，
键与 Tauri `latest.json` 同口径：`darwin-aarch64` / `darwin-x86_64` / `linux-x86_64` / `linux-aarch64` /
`windows-x86_64` / `windows-aarch64`）。当前纯 JS 产物四端通用，平台条目留给将来的原生二进制；
客户端选包顺序为 **平台条目 → full 端产物 → 版本通用 url**（旧清单仍按最后一条工作）。

四端共用同一套代码，统一入口为 `bin/open-workbench.js`（`open-workbench serve|bridge|refresh|init|doctor|update|release|skill`）；
`skill` 端产物可直接安装到 Agent 技能目录，版本与改动跟踪见 [Skill 分发](skill-distribution.md)。

桌面安装包（macOS dmg/zip、Windows nsis/portable、Linux AppImage/deb）由 CI 各平台任务构建并上传到同一 Release；
清单条目可携带 `desktop[]`（平台、架构、文件名与下载地址），页面据此列出安装包。桌面端把安装包层与平台内升级层分开：
安装包只在首次安装或需要升级 Electron 壳时使用，日常版本通过下面的 HTTPS 清单升级 payload 目录。详见 [桌面安装包](desktop.md)。

## 用户配置

`~/.open-workbench/update.json`（0600）：

```json
{
  "schemaVersion": 1,
  "manifestUrl": "https://github.com/<org>/<repo>/releases/latest/download/update-manifest.json",
  "channel": "stable",
  "autoCheck": false,
  "publicKey": "-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----\n"
}
```

- `manifestUrl`：清单地址，只接受 `https`（本地测试允许回环 `http`）；也可用环境变量 `OW_UPDATE_MANIFEST` 覆盖。
- `channel`：`stable` / `beta`；`OW_UPDATE_CHANNEL` 可临时覆盖。
- `publicKey`：维护者公钥（PEM）。配置后清单必须带 `signature`，否则拒绝升级。
- `autoCheck`：预留开关（当前只影响后续自动检查计划，不会静默安装）。

## 清单格式

```json
{
  "schemaVersion": 1,
  "channel": "stable",
  "releasedAt": "2026-11-25T00:00:00.000Z",
  "signature": "<base64 ed25519，可选>",
  "versions": [
    {
      "version": "2.1.0",
      "url": "https://.../open-workbench-2.1.0.tar.gz",
      "sha256": "<64 位十六进制>",
      "size": 4123456,
      "minHost": 2,
      "channel": "stable",
      "notes": "本次更新摘要"
    }
  ]
}
```

条目可选字段（旧客户端忽略、新客户端优先使用）：

```json
{
  "version": "2.1.0",
  "url": "https://.../open-workbench-2.1.0.tar.gz",
  "sha256": "<64 位十六进制>",
  "size": 4123456,
  "artifacts": [
    { "kind": "site",  "url": "https://.../open-workbench-site-2.1.0.tar.gz",  "sha256": "...", "size": 2100000 },
    { "kind": "skill", "url": "https://.../open-workbench-skill-2.1.0.tar.gz", "sha256": "...", "size": 35000 }
  ],
  "platforms": {
    "darwin-aarch64": { "url": "https://.../open-workbench-cli-darwin-aarch64", "sha256": "...", "size": 16000000 }
  },
  "desktop": [
    { "platform": "macOS", "arch": "arm64", "name": "open-workbench-desktop-2.1.0-mac-arm64.dmg", "url": "https://.../open-workbench-desktop-2.1.0-mac-arm64.dmg" }
  ]
}
```

`artifacts[].kind` 为小写短横线标识且同版本内唯一；`platforms` 的键必须在上述固定集合内，值同样要带 `sha256`（`size` 可选）。
`desktop[]` 只用于展示安装包下载地址（`release.js build ... --desktop` 生成），不参与选包与升级校验。
签名对象是**去掉 `signature` 字段后的规范 JSON 字节**（`JSON.stringify`，字段顺序保持清单原序）。发布脚本与客户端共用 `scripts/lib/update/index.js` 的 `canonicalBytes()`。

包内顶层目录必须是 `open-workbench/`，其 `package.json.version` 必须等于清单版本；`minHost` 大于当前宿主的条目会被跳过（宿主当前协议版本为 2）。

## 操作

页面：系统设置 → 版本与升级 →「检查更新 / 升级到 x.y.z / 回滚上次升级」。

命令行：

```bash
npm run update -- status            # 当前版本、通道、清单地址、最近一次升级状态
npm run update -- check             # 拉清单并选择可用版本（含本机平台键与选中的包）
npm run update -- apply --yes --restart
npm run update -- rollback --yes --restart
npm run update -- services          # 查看 launchd/schtasks/systemd 是否接管桥（决定自动重启）
```

发布侧命令（维护者）：

```bash
npm run release:prepare -- minor              # 递增 package.json 版本并在 CHANGELOG.md 顶部插入结构化条目
npm run release:build -- --version 2.1.0 --base-url https://.../v2.1.0
npm run release:verify -- --dir dist --version 2.1.0 [--pubkey 公钥.pem]
npm run release:notes -- --version 2.1.0      # 从 CHANGELOG 抽取发布正文
```

升级结果写入 `~/.open-workbench/updates/state.json`，页面顶部会显示最近状态（applied / rolled-back / failed 等）。

## 发布流程（维护者）

1. 递增版本并生成 CHANGELOG 条目：

   ```bash
   npm run release:prepare -- minor        # 或 patch / major / 2.1.0
   ```

   这一步在 `release/x.y.z` 分支上做（版本冻结后不再合功能，见 [分支模型](branching.md)）；
   修改 `CHANGELOG.md` 三段内容（发布概览 / 用户可见更新 / 开发者与治理更新）后提交，合入 `master` 并打 tag `v<version>`（tag 必须等于 `package.json.version`）。
2. 签名密钥只生成一次（私钥离线保管、绝不入库）：

   ```bash
   node scripts/release.js keygen --out ~/keys/open-workbench-update.pem
   ```

   把打印出的公钥 PEM 放进内置默认配置（或文档示例），同时告知用户写入 `update.json`；CI 侧把私钥放进仓库 Secret `UPDATE_SIGNING_KEY`。
3. 本地构建（CI 会自动执行同样的两步）：

   ```bash
   node scripts/release.js build \
     --version 2.1.0 \
     --base-url https://github.com/<org>/<repo>/releases/download/v2.1.0 \
     --key ~/keys/open-workbench-update.pem
   node scripts/release.js verify --dir dist --version 2.1.0 --pubkey ~/keys/open-workbench-update.pub.pem
   ```

   产物在 `dist/`：四个端产物、`checksums.txt`、`update-manifest.json`。同版本重复构建会替换该条目，不会产生重复项；旧版本条目保留，便于回退与灰度。
4. 上传 `dist/` 全部文件到同一发布目录。`manifestUrl` 建议指向 `.../releases/latest/download/update-manifest.json`，这样每个新版本都自动覆盖为最新清单。

仓库自带 `.github/workflows/release.yml`，推 `v*` tag 时按三道门禁走：

1. **构建**（`build`）：校验 tag 与版本一致 → 复用上一版清单 → 产出四端产物并签名 → `release:verify` 本地复核 → 创建**草稿** Release（附件此时对外不可见）。
2. **复核**（`verify-release`）：从草稿附件重新下载，按清单逐项比对 sha256/size、验签，并确认四端产物与清单齐全。
3. **发布**（`publish-release`）：全部门禁通过才把草稿转为正式可见。

这样任一平台/产物缺失或字节被替换都会停在草稿阶段，不会出现「发布页看着正常、升级却装坏」的情况。

## 边界与已知限制

- 应用依赖系统 `tar`（macOS/Linux 自带；Windows 10+ 自带 bsdtar）。缺失时应用阶段会报错且不修改任何文件。
- 升级只触发桥重启；如果桥不是由常驻服务托管，需要手动重启（页面会提示）。
- 回滚使用最近一次升级的备份；多次升级后只保留最近一次可回滚点。
- 包大小上限 200 MB，清单上限 1 MB。
- 不校验证书以外的内容来源（不自建镜像签名链）；如使用镜像，请一并镜像清单与包，并保持 `sha256` 不变。
