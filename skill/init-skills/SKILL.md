---
name: init-skills
description: SA 岗位环境初始化：梳理同岗位共性依赖并逐项接入——Qoder 宿主 MCP（kunpeng-ecid / crs_demand_mcp / 本体 MCP）、CLI 工具链（dws / a1 / qodercli / aliyun / ossutil / python3）、OA 登录态（自定义 OA 链接 + 多浏览器）与凭据托管、macOS 微信密钥抓取。
  当用户说「新机器初始化 SA 环境」「接入 crs-demand / kunpeng-ecid MCP」「dws 怎么装 / 登录」「抓微信密钥」「同岗位依赖有哪些」「岗位环境体检」时使用。
version: 1.0.0
---

# SA 岗位环境初始化（init-skills）

给同岗位 Solution Architect 在新机器 / 新账号上把岗位共性依赖逐项接好。与 open-workbench 技能分工：
**本技能管「岗位依赖接入」**（工作台之外的宿主 MCP / CLI / 会话凭据 / 本机采集），工作台本身的部署、
升级与逐能力开通走 [../SKILL.md](../SKILL.md)（open-workbench 技能，references/<id>.md 按能力展开）。

## 核心事实（先读）

- 判定权威：`npm run doctor -- --json` → `caps[].state`（ok / unconfigured / disabled）＋ `missing[].fix`；
  另附 kunpeng_ecid 模块版本漂移检查。一切开通动作以 `missing[].fix` 为准，文档与本机状态冲突时以 doctor 为准。
- 非交互配置一律 `node scripts/setup.js`（get / set / feature），**不要手写 config.json**。
- 用户配置与凭据在 `~/.open-workbench`（OW_HOME 可覆盖），重装 / 升级仓库不影响。
- 个人配置（`tools/cust_map.json`、`tools/aitable_*.json`、`tools/campaign.json` 等）含客户数据，
  **绝不提交仓库、不外发**；凭据走 `node tools/credctl` 加密托管，只写不回显。
- 执行顺序上有依赖：CLI / 会话先于数据源开通；MCP 接入是宿主侧动作，与工作台能力判定彼此独立但互为前提
  （kunpeng-ecid 既被 doctor 检测，也被 Python 拉取脚本当模块复用）。

## 依赖全景（同岗位共性）

### ① Qoder 宿主 MCP（3 项）

| MCP | 用途 | 工作台消费点 | 文档 |
|---|---|---|---|
| kunpeng-ecid-mcp | 鲲鹏 CRM：企业数据 / 我的客户 / 商务项目（免贴 Cookie，读本机 Chrome 登录态） | cust / ppl 拉取脚本复用其 `kunpeng_ecid.py` 模块；doctor 版本漂移检查 | [references/host-mcp.md](references/host-mcp.md) |
| crs_demand_mcp | CRS MaaS 资源报备（百炼 SFM）。**宿主托管 OAuth，本机自持 token 恒 403，只能宿主调** | 宿主跑同步提示词 → `crs_report_fetch.js --ingest` → lifecycle 页 MaaS 报备 Tab | 同上 |
| sa-ontology（本仓库自带） | 个人本体图谱查询（stdio） | `node scripts/setup.js mcp-register ontology` 注册进宿主 | 同上 |

### ② CLI 工具链

| CLI | 用途 | 就绪判据 | 文档 |
|---|---|---|---|
| dws | 钉钉全家桶（会话 / 待办 / AI 表格 / 日历 / 听记…） | `dws auth status`；事件待办需 ≥1.0.62 | [references/cli.md](references/cli.md)（含三个已知坑） |
| a1 | 内网平台 CLI（Code 仓库 / 案例库） | `a1 auth whoami -f json` | 同上 |
| qodercli | AI 通道默认复用（OKR 建议 / 群概要，免 Key） | 版本化目录自动解析 | 同上 |
| aliyun / ossutil | 案例库 OSS 发布桶（可选） | `aliyun sts GetCallerIdentity` / `ossutil ls` | 同上 |
| python3 | OKR / 客户 / 系统状态拉取脚本 | `python3 -V` | 同上 |

### ③ 会话与凭据

- **OA 登录态**：公司不同改个人中心里的 OA 系统链接即可；同一 OA 域下平台共用一份 Cookie，
  个人中心登录一次覆盖 CRD / 鲲鹏 / devata 全部拉取（浏览器支持 Chrome / Chromium / Edge / Brave / Vivaldi）。→ [references/oa-session.md](references/oa-session.md)
- **credctl 加密托管**：`llm-api-key`（无 QoderCLI 时的 AI 兜底）、`agentloop-sls`（AgentLoop 观测）等。
- **Chrome CDP**（`http://127.0.0.1:9222`）：campaign live 指标卡与 chrome 模式 Cookie 采集（可选）。

### ④ 本机采集（可选增强）

- **微信密钥**（macOS）：wxkey 六步取证式抓取，喂 wechat.html 与本体图谱。→ [references/wechat-key.md](references/wechat-key.md)
- AI 表格配置（`tools/aitable_*.json`）与 devata 三件套：随对应能力开通走 open-workbench 技能的
  [../references/leads.md](../references/leads.md)、[../references/cust.md](../references/cust.md)、[../references/worklog.md](../references/worklog.md)。

## 标准初始化流程

1. 前置检查：`node -v`（≥22.5）、`python3 -V`、git；内网可达（`crd.example.com` 能打开）。
2. 工作台骨架：clone 后 `npm run init`（凭据库 + 快照占位）→ `npm run doctor -- --json` 留存基线。
3. 用 AskUserQuestion 让用户**多选**要接入的依赖组（宿主 MCP / CLI / OA 登录 / 微信密钥；
   默认勾选：宿主 MCP + CLI + OA；微信密钥仅 macOS 且用户明确要微信数据时选）。
4. 对每个选中组：读对应 references 文档逐步执行。
   - 宿主 MCP：[references/host-mcp.md](references/host-mcp.md)（kunpeng-ecid 装 skill 自动注册；crs-demand 在 Qoder 授权；本体 MCP 一条命令）。
   - CLI：[references/cli.md](references/cli.md)（dws 安装 + `dws auth login` 为第一优先——钉钉系 5 个能力全压在它上面）。
   - OA：终端 `npm run bridge`（提醒常驻）→ 打开 `profile.html#login` 填 OA 链接并选浏览器（或粘贴 Cookie）→ 登录后回个人中心「校验」。
   - 微信密钥：[references/wechat-key.md](references/wechat-key.md)（涉改签名副本与容器克隆，逐步向用户确认）。
5. 每接入一项复跑 `npm run doctor -- --json` 确认 state 变化；全部完成后 `npm run refresh` 首刷数据。
6. 交付说明：双击 `pages/index.html` 即用；建议装常驻桥 `npm run agent:install`（数据自动维护的前提，
   见 [../references/auto-refresh.md](../references/auto-refresh.md)）；数据源级开通（OKR / 客户 / 钉钉各能力）转交 open-workbench 技能。

## 诊断

「依赖装了但不生效」排查顺序：

1. `npm run doctor -- --json`：看对应 caps 的 `missing[].fix`（CLI / 模块 / 会话 / 配置文件四类原子探测）。
2. CLI 装了但探测不到：`node scripts/setup.js set bins.<name> <绝对路径>` 显式指定（dws 默认只找
   `~/.qoder/bin/dws` 与 env `DWS_BIN`，装在 `~/.qoderwork/bin/dws` 时必须显式指定或建软链）。
3. kunpeng_ecid 报版本漂移 / import 失败：doctor 末尾有具体缺失方法名，按 kunpeng-ecid skill 升级后复测。
4. crs 数据不更新：看 `data/crs_reports.js` 的 `status` 与 `note`（inbox 3 天未更新即 degraded）；
   [403/1008] ＝ 宿主对 crs_demand_mcp 授权失效，在 Qoder 里重新授权后由宿主重跑同步提示词。
5. OA 相关页面空白：`health.html` 逐平台判活；浏览器访问对应平台一次续期后重刷。

## 红线

- 不打印 / 落盘任何凭据与 Cookie；credctl / profile 写入值一律不回显，保持该行为。
- crs_demand_mcp **只读**：绝不调用 crs-demand-save-with-item / submit / plan-revert / plan-cancel /
  approval-execute 等写工具；报备单写操作只由人在 CRS 前端执行。
- 对 CRD 的写操作（OKR 同步）必须逐项人工确认，冲突项默认不勾。
- 微信密钥链路不改动 `/Applications/WeChat.app` 原体；抓取完成必须 `restore` 恢复原容器。
- 不推送任何 git 远端；分发仓库的选址由用户拍板。
