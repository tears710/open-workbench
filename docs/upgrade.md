# 版本升级（平台内自动升级）

工作台自身可以在「系统设置 → 版本与升级」里检查并升级，全程不离开页面，也不会改动个人数据。

## 设计原则

- **只换代码，不碰数据**：升级包来自 git 跟踪文件；`data/` 真实快照、`~/.open-workbench/`、`tools/*.json` 本机配置都不在包内，也不会被覆盖。
- **可验证**：包按清单里的 `sha256` 与 `size` 校验；配置了 ed25519 公钥时，清单必须带合法签名。
- **可回滚**：应用前把当前代码树备份到 `~/.open-workbench/updates/backup-<旧版本>-<时间戳>/`，复制失败自动用备份还原；也可手动「回滚上次升级」。
- **进程外执行**：升级由独立进程（`scripts/update.js`）完成，桥本身可以被替换；检测到常驻服务时自动重启桥，否则提示手动重启。
- **保守应用**：只覆盖/新增文件，不删除新版本里已移除的旧文件，避免误删用户资产。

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

签名对象是**去掉 `signature` 字段后的规范 JSON 字节**（`JSON.stringify`，字段顺序保持清单原序）。发布脚本与客户端共用 `scripts/lib/update/index.js` 的 `canonicalBytes()`。

包内顶层目录必须是 `open-workbench/`，其 `package.json.version` 必须等于清单版本；`minHost` 大于当前宿主的条目会被跳过（宿主当前协议版本为 2）。

## 操作

页面：系统设置 → 版本与升级 →「检查更新 / 升级到 x.y.z / 回滚上次升级」。

命令行：

```bash
npm run update -- status            # 当前版本、通道、清单地址、最近一次升级状态
npm run update -- check             # 拉清单并选择可用版本
npm run update -- apply --yes --restart
npm run update -- rollback --yes --restart
npm run update -- services          # 查看 launchd/schtasks/systemd 是否接管桥（决定自动重启）
```

升级结果写入 `~/.open-workbench/updates/state.json`，页面顶部会显示最近状态（applied / rolled-back / failed 等）。

## 发布流程（维护者）

1. 改 `package.json.version` 并提交、打 tag（tag 必须等于 `v<version>`）。
2. 生成一次签名密钥（只做一次，私钥离线保管、绝不入库）：

   ```bash
   node scripts/release.js keygen --out ~/keys/sa-update.pem
   ```

   把打印出的公钥 PEM 放进内置默认配置（或文档示例），同时告知用户写入 `update.json`。
3. 构建并签名：

   ```bash
   node scripts/release.js build \
     --version 2.1.0 \
     --base-url https://github.com/<org>/<repo>/releases/download/v2.1.0 \
     --notes "升级说明" \
     --key ~/keys/sa-update.pem
   ```

   产物在 `dist/`：`open-workbench-2.1.0.tar.gz`、`update-manifest.json`。同版本重复构建会替换该条目，不会产生重复项；旧版本条目保留，便于回退与灰度。
4. 上传两个文件到同一发布目录。`manifestUrl` 建议指向 `.../releases/latest/download/update-manifest.json`，这样每个新版本都自动覆盖为最新清单。

仓库自带 `.github/workflows/release.yml`：推 `v*` tag 时自动复用上一版清单、构建、可选签名（仓库 Secret `UPDATE_SIGNING_KEY` 放私钥 PEM），并创建 GitHub Release。

## 边界与已知限制

- 应用依赖系统 `tar`（macOS/Linux 自带；Windows 10+ 自带 bsdtar）。缺失时应用阶段会报错且不修改任何文件。
- 升级只触发桥重启；如果桥不是由常驻服务托管，需要手动重启（页面会提示）。
- 回滚使用最近一次升级的备份；多次升级后只保留最近一次可回滚点。
- 包大小上限 200 MB，清单上限 1 MB。
- 不校验证书以外的内容来源（不自建镜像签名链）；如使用镜像，请一并镜像清单与包，并保持 `sha256` 不变。
