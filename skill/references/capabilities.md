# Open Workbench · 通用能力与依赖（核心）

判定口径：`npm run doctor -- --json` 输出 `caps[].state`（ok / unconfigured / disabled）与 `missing[].fix`。
**凡能力未就绪（unconfigured / disabled），对应页面、导航、健康项自动隐藏——不需要也不可能手工摘除页面。**

> 本文件只列**核心技能**覆盖的通用能力。客户经营 / OKR / 钉钉 / 线索 / 案例库 / 数字员工 / AgentLoop 等
> 业务能力在业务包 `open-workbench-business` 的 `references/capabilities.md`，需单独安装。

## 通用前置

| 依赖 | 检查 | 说明 |
|---|---|---|
| Node.js ≥ 22.5 | `node -v` | 全部脚本运行时（部分模块用 `node:sqlite`） |
| python3 | `node scripts/setup.js get bins.python3` | 可选；核心页面不依赖，业务拉取脚本需要 |
| 本地桥 | `npm run bridge`（终端常驻） | 登录态与配置的唯一读写方；页面「刷新」按钮升级为直连执行 |
| 凭据托管 | `node tools/credctl list` | 加密凭据库（如 llm-api-key） |

登录态只有一种通用形态：**OA 登录态**（同一 OA 域下平台共用，个人中心填 OA 系统链接 + 浏览器登录态或粘贴 Cookie；
公司不同改 OA 链接即可，浏览器支持 Chrome / Chromium / Edge / Brave / Vivaldi）。

## 通用能力一览

| id | 能力 | 依赖 | 页面 | 文档 |
|---|---|---|---|---|
| probes | 自定义服务探活 | `config:probes` | health.html | [probes.md](probes.md) |
| kb | 知识库检索 | `config:kb.sources` + bridge | kb.html | [kb.md](kb.md) |
| report | 周期报告管理 | `file:tools/daily_report.json#baseId` + bridge | —（无页面） | — |
| todo | 待办汇总清单 | `session:oa` | todo.html | — |
| llm / okrAi 通道 | 外部大模型 / AI 建议 | QoderCLI（或 `cred:llm-api-key`） | —（CLI） | [llm.md](llm.md) |

> 「对应页面」为「—」表示该能力当前无页面消费方，仅影响数据快照 / CLI / MCP 工具面。

## 专题参考（非能力线）

| 文档 | 覆盖 |
|---|---|
| [prompts.md](prompts.md) | 内置提示词注册表 / 覆盖层 / 写回保护 |
| [skills-scan.md](skills-scan.md) | 本地技能四维分类与只读红线 |
| [auto-refresh.md](auto-refresh.md) | launchd 常驻 + 桥内过期监督器（数据自动维护的前提） |

## 标准开通流程

1. `npm run doctor -- --json` 看当前 `missing[].fix`。
2. 按能力读对应 `references/<id>.md` 执行（命令优先用 `node scripts/setup.js …`，不手写 JSON）。
3. 需要浏览器登录的：终端 `npm run bridge`（保持常驻）→ 打开 `profile.html#login` 填 OA 系统链接并选浏览器登录态（或粘贴 Cookie）→ 回个人中心「校验」。
4. 再跑 `npm run doctor -- --json` 确认 state 变化；刷新数据 `npm run refresh`（单组 `--only <组>`）。
5. 临时关闭某能力（不删配置）：`node scripts/setup.js feature <id> off`；恢复自动探测用 `auto`。

## 插件与通用 MCP

- 插件加载、能力可见性（caps → pages → plugins → atoms）由仓库自带模型驱动，未就绪能力对应入口自动隐藏。
- 通用 MCP（如本仓库自带的本体 MCP）用 `node scripts/setup.js mcp-register <name>` 注册进宿主；注册动作与能力判定彼此独立。
- 业务侧宿主 MCP（kunpeng-ecid / crs_demand 等）与 CLI（dws / a1）的接入见业务包。
