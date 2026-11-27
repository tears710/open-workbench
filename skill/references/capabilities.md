# Open Workbench · 能力总表（17 项）

判定口径：`npm run doctor -- --json` 输出 `caps[].state`（ok / unconfigured / disabled）与 `missing[].fix`。
**凡能力未就绪（unconfigured/disabled），对应页面、导航、健康项自动隐藏——不需要也不可能手工摘除页面。**

## 通用前置

| 依赖 | 检查 | 说明 |
|---|---|---|
| Node.js ≥ 18 | `node -v` | 全部脚本运行时 |
| python3 | `node scripts/setup.js get bins.python3` | OKR / 客户拉取；可用 `setup.js set bins.python3 <路径>` 指定 |
| kunpeng_ecid 模块 | 仅客户经营能力（cust / ppl / 画像 / 资源预测）需要 | 可选集成：核心登录 / Cookie / 判活不依赖；缺失时 cust 类能力置灰，其余能力与探针不受影响 |
| 本地桥 | `npm run bridge`（终端常驻） | 登录态唯一读写方；页面「刷新」按钮升级为直连执行 |
| 凭据托管 | `node tools/credctl list` | 加密凭据库（llm-api-key / agentloop-sls 等） |

登录会话只有一种共享形态：**OA 登录态**（同一 OA 域下平台共用，个人中心填 OA 系统链接 + 浏览器登录态或粘贴 Cookie，一次覆盖 CRD/鲲鹏/devata 拉取；公司不同改 OA 链接即可，浏览器支持 Chrome / Chromium / Edge / Brave / Vivaldi）。
钉钉系能力（leads/dingtalk/ops/worklog/custfiles）单独依赖 **dws CLI 会话**。

## 能力一览

| id | 能力 | 依赖 | 开通入口 | 对应页面 | 刷新 |
|---|---|---|---|---|---|
| okr | OKR（CRD） | python3 + OA | [okr.md](okr.md) | —（无页面） | `--only okr` |
| okrAi | OKR AI 建议 | okr + QoderCLI（或 llm-api-key） | [llm.md](llm.md) | —（CLI） | `npm run okr-ai` |
| cust | 客户池与画像 | python3 + kunpeng_ecid + OA + devata 配置 + cust_map | [cust.md](cust.md) | —（无页面） | `--only cust` |
| campaign | 战役 / 述职口径 | OA 或本地口径文件 | [campaign.md](campaign.md) | 首页/画像抽屉 | `--only data` |
| ppl | 商务项目 PPL | cust + lifecycle.ppl.viewId | [ppl.md](ppl.md) | 画像抽屉 | 随 cust |
| leads | 拓新雷达 | dws + AI 表格配置 | [leads.md](leads.md) | —（无页面） | `npm run leads:pull` |
| dingtalk | 钉钉办公 | dws + watch 配置 | [dingtalk.md](dingtalk.md) | dingtalk.html | `dingtalk:todo:*` |
| ops | 钉群 AI 运营概要 | dws + ops.groups + QoderCLI（或 llm-api-key） | [ops.md](ops.md) | dingtalk.html 内 | 随 dingtalk |
| presales | 售前知识 | Obsidian 库或钉钉 Wiki | [wake.md](wake.md) | —（无页面） | `--only presales` |
| worklog | 历史工作 | dws + worklog 配置（或本地 md） | [worklog.md](worklog.md) | —（数据快照） | `npm run worklog` |
| custfiles | 客户文件清单 | cust + dws + AI 表格 | [custfiles.md](custfiles.md) | —（无页面） | `npm run custfiles:pull` |
| cases | 解决方案案例库 | cases.json + ossutil 或 a1 或 videos.dirs | [cases.md](cases.md) | 案例检索 / 视频案例 | `npm run refresh -- --only cases` |
| aone | Aone 仓库 | a1 CLI | [aone.md](aone.md) | ⌘K 仓库搜索 | `--only data` |
| probes | 自定义服务探活 | probes 配置 | [probes.md](probes.md) | health.html | `--only data` |
| wake | 数字员工 | QoderWake daemon 或 endpoints | [wake.md](wake.md) | —（无页面） | `--only data` |
| agentloop | AgentLoop 观测 | pilot 配置 + agentloop-sls 凭据 + bridge | [agentloop.md](agentloop.md) | —（无页面） | 票据到期前自动续期 |
| kb | 知识库检索 | kb.sources 配置 + bridge | [kb.md](kb.md) | kb.html | 页面内实时 |

> 专题域页面（客户经营 / 汇报复盘 / 目标战略 / 数字员工）已移除：能力保留在数据快照、CLI 与 MCP 工具面，
> 「对应页面」列的「—」表示该能力当前无页面消费方。

## 标准开通流程

1. `npm run doctor -- --json` 看当前 `missing[].fix`。
2. 按能力读对应 `references/<id>.md` 执行（命令优先用 `node scripts/setup.js …`，不手写 JSON）。
3. 需要浏览器登录的：终端 `npm run bridge`（保持常驻）→ 打开 `profile.html#login` 填 OA 系统链接并选浏览器登录态（或粘贴 Cookie）→ 回个人中心「校验」。
4. 再跑 `npm run doctor -- --json` 确认 state 变化；刷新数据 `npm run refresh`（单组 `--only <组>`）。
5. 临时关闭某能力（不删配置）：`node scripts/setup.js feature <id> off`；恢复自动探测用 `auto`。
