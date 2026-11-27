# 路线图

> 最后更新：2026-11-26。阶段划分按「让陌生人 5 分钟看懂、30 分钟跑通、敢长期用」排序；
> 已完成项在 [CHANGELOG.md](../CHANGELOG.md) 里保留细节，本页只记方向与取舍。

## 约束（任何阶段都不变）

- 零运行时依赖、零构建；确需依赖先在 issue 中达成一致。
- 个人数据不入库：`data/` 只有 `*.example`，本机数据在 `~/.open-workbench/` 与 `tools/`。
- 平台中立：macOS / Windows / Linux 同一套命令（`bin/open-workbench.js`）。
- 安全默认值：回环监听、请求头校验、边界校验、转义渲染、高风险动作可回滚。

## P0 · 可验证的地基（0–2 周）— 已完成

| 项 | 状态 | 说明 |
| --- | --- | --- |
| 源码基线入库 | ✅ | 2.0 全量源码与文档、v2.0 发布链路 |
| CI 四道门禁 | ✅ | 语法 / 单测+覆盖率 ≥70% / 数据契约 / lint（0 error） |
| `npm run demo` | ✅ | 内置合成数据、只读、不写 `data/`，5 分钟看产品 |
| 数据集契约 | ✅ | 10 份 JSON Schema + 清单 + `npm run validate:data` |

## P1 · 可集成、可运维（2–8 周）

| 项 | 状态 | 说明 |
| --- | --- | --- |
| 数据集清单与校验 | ✅ | manifest + schema，CI 强校验 |
| `GET /metrics` | ✅ | 聚合计数（uptime / busy / stale / jobs），无路径与凭据；需桥请求头 |
| Extension API v1 | ✅ | 插件清单 `data[]` 声明只读数据集，`/plugin-data/<id>/<name>`；未声明一律 404 |
| 无障碍静态冒烟 | ✅ | `test/a11y.test.js`：lang / viewport / 唯一 id / 控件名称 / alt / noopener |
| 桥路由表拆分 | ✅ | 只读运维组（`GET /metrics`、`/health/state`、`/logs/audit`）拆到 `scripts/lib/routes/ops.js`，桥注入依赖，行为不变 |
| 运行时 axe 扫描 | ✅ | 零依赖 CDP 扫描（本机 Chrome/Chromium），覆盖重复 id / 控件名称 / alt / iframe title / lang / h1 / rel；`npm run a11y:runtime -- --all`，无浏览器自动跳过 |

## P2 · 可分发、可协作（2–6 个月）

| 项 | 状态 | 说明 |
| --- | --- | --- |
| 社区与治理文件 | ✅ | ISSUE/PR 模板、行为准则、治理、本路线图 |
| OpenSSF Scorecard | ✅ | `.github/workflows/scorecard.yml`（分支保护与远端仓库就绪后生效） |
| SBOM | ✅ | `npm run sbom` 生成 CycloneDX（零依赖实现） |
| 通用 CSV/JSON 连接器 | ✅ | `npm run connect`：本机 CSV/TSV/JSON → `data/conn_*` 只读快照；字段脱敏/丢弃、大小上限、覆盖保护，见 [连接器](connectors.md) |
| 只读分享 | ✅ | `npm run share -- export` 物化只读快照（默认合成数据，`--with-data --yes` 才含真实数据），`serve` 以令牌提供静态只读访问；见 [只读分享](share.md) |
| 多用户团队空间 | ✅ | 只读 v1：`share --users` 提供账号登录（scrypt）、内存会话、按文件 ACL 与登录限流；不含协作编辑与自助注册 |
| 多语言（en-US） | ✅ | 壳与导航已英文化：`?lang=en-US` 或头像菜单切换，词典 `assets/i18n.js`、`test/i18n.test.js`；页面正文仍中文，见 [界面语言](i18n.md) |
| CSP 收紧 | ✅ | 34 个静态壳统一 CSP meta：禁远程脚本 / object / base / 表单外发；`test/csp.test.js` 守住，运行时 CDP 扫描无违规 |
| 升级清单签名 + SBOM | ✅ | ed25519 清单签名与 CycloneDX SBOM 已落地并在发布链路校验 |
| 桌面代码签名 / 公证 | ⏳ | 构建已按 `CSC_LINK` / `APPLE_*` 接线，仓库未配置证书与 Secrets，故未实测公证产物 |
| 插件市场 v1 | ✅ | 仓库内目录（`plugins/<id>`）+ `list/validate/install/enable/disable/uninstall`；安装态在 `~/.open-workbench/plugins` |
| 插件签名与本地信任库 | ✅ | `keygen/sign/verify/trust` + ed25519 清单签名 + 包摘要 + 安装门禁；信任库在 `plugins/trust.json`，`trust require on` 强制签名 |
| 远端第三方分发与平台信任链 | ⏳ | 远端索引、内置发行公钥、撤销列表仍待平台证书；当前为「用户显式信任公钥」的本地模型 |

## 取舍记录

- **演示数据 vs 真实数据**：演示走独立只读服务，真实数据永远只在本机生成；两者不共用写路径。
- **插件 v1 不做任意代码执行**：数据面只暴露清单声明的静态文件，先保证可审计。
- **指标不追求齐全**：先给聚合计数，等有真实消费方再加维度，避免把运维细节变成攻击面。
