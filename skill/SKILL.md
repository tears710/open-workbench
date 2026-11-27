---
name: open-workbench
description: 部署、升级、诊断 Open Workbench（阿里云 Open Workbench，零依赖多页站、数据由本地服务自动维护），并逐项开通数据源能力（OKR / 客户 / 拓新 / 钉钉 / 案例 / 知识库 / 数字员工等）。
  当用户说「部署/安装 Open Workbench」「升级 Open Workbench」「工作台诊断」「开通 OKR/客户/钉钉/知识库…数据」「工作台某某页面不显示」时使用。
---

# Open Workbench Skill

给阿里云 Solution Architect 在本机部署一套个人工作台：React 免构建的静态快照站（`npm run refresh` 刷新数据、`npm run bridge` 开启本机触发桥），按能力自动显隐——**数据源没开通的页面/导航/健康项一律不渲染**。

## 核心事实（先读）

- 判定权威：`npm run doctor -- --json` → `caps[].state`（ok/unconfigured/disabled）+ `missing[].fix`。一切开通动作以 `missing[].fix` 为准。
- 非交互配置一律用 `node scripts/setup.js`（get/set/feature/probes/entries/syshost），**不要手写 config.json**。
- 用户配置与凭据在 `~/.open-workbench`（OW_HOME 可覆盖），升级/重装不影响。
- `tools/campaign.json`、`tools/cust_map.json`、`tools/aitable_*.json`、`tools/cases.json` 为个人数据文件，含客户信息，**绝不提交仓库、不外发**。
- 凭据（llm-api-key / agentloop-sls）走 `node tools/credctl set <name>` 加密托管，只写不回显；AI 能力（OKR 建议 / 群运营概要）默认复用 QoderCLI（免 Key），llm-api-key 仅为无 QoderCLI 时的兜底。

## 部署

1. 运行安装脚本（仓库地址待分发方提供，或设 `OW_WORKBENCH_REPO`）：
   ```bash
   bash skill/scripts/install.sh <目标目录> [repo] [tag]          # macOS / Linux
   powershell -ExecutionPolicy Bypass -File skill\scripts\install.ps1 -Dest <目标目录> -Repo <repo> [-Tag <tag>]   # Windows
   ```
   脚本做依赖检测（git/node≥22.5/npm）→ 浅 clone → `npm run init` → `npm run doctor -- --json`。
2. 解析输出 JSON 的 `caps`：`state === 'unconfigured'` 且依赖可满足的为候选开通项。
3. 用 AskUserQuestion 让用户**多选**要启用的能力（默认勾选：仅缺登录态/凭据的项；缺 CLI 或外部系统的项标注为「需先安装 xx」）。
4. 对每个选中能力：读 `references/<id>.md` 按步骤执行；`missing[].fix` 与文档冲突时以 doctor 输出为准。
   - 需要 OA 登录态的：`npm run bridge`（提醒用户保持终端常驻）→ 打开 `profile.html#login` 填 OA 系统链接并选浏览器（或粘贴 Cookie）→ 登录后回个人中心「校验」。
   - 需要钉钉的：`dws auth login`。
   - 需要凭据的：`node tools/credctl set <name>`（让用户自己输入，不要经手明文）。
5. 每开通一项就复跑 `npm run doctor -- --json` 确认 state 变化；全部完成后 `npm run refresh` 首刷数据。
6. 告诉用户日常用法：双击 `index.html`（file:// 直开）；数据由常驻服务自动维护，无需手动刷新。
   建议装常驻桥（数据自动维护的前提）：`npm run agent:install`（或 `bash skill/scripts/install-agent.sh`），
   见 [references/auto-refresh.md](references/auto-refresh.md)；不装则页面退回手动「立即更新」。

## 升级

```bash
bash skill/scripts/upgrade.sh <安装目录>
```
`git pull --ff-only` → doctor 重物化。用户新配置（features 开关、devata 三件套等）在 OW_HOME，不受影响。新增能力照「部署」第 4 步补开。

## 诊断

「某页面不见了 / 数据不刷新」排查顺序：

1. `npm run doctor -- --json`：页面由 `caps` 派生——对应能力 unconfigured/disabled 即页面隐藏，属预期；看 `missing[].fix` 补依赖。
2. 数据陈旧：看页面顶部「数据」徽标与页脚生成时间；终端跑 `npm run refresh`（单组 `--only <组>`）。
3. 刷新失败且保护了旧快照：多为会话失效（CRD/devata 被拦截）——浏览器访问一次对应内网站点续期后重跑。
4. 桥相关：`npm run bridge` 是否在跑；多实例/旧目录遮蔽看 `~/.open-workbench/bridge.pid`；页面只认 `rootHash` 匹配的新版桥。
5. 探针细项：`health.html` 每项带 checkedAt 与 fix 提示。

## 能力 → 文档速查

okr okrAi(→llm) cust campaign ppl leads dingtalk ops presales(→wake) worklog custfiles cases aone probes wake agentloop kb
完整依赖矩阵与标准流程见 [references/capabilities.md](references/capabilities.md)。

非能力线的三份专题参考：[prompts.md](references/prompts.md)（内置提示词注册表 / 覆盖层 / 写回保护）、
[skills-scan.md](references/skills-scan.md)（本地技能四维分类与只读红线）、
[auto-refresh.md](references/auto-refresh.md)（launchd 常驻 + 桥内过期监督器）。

同岗位共性依赖（宿主 MCP：kunpeng-ecid / crs_demand / 本体，CLI：dws / a1 等，OA 登录态与凭据托管，
macOS 微信密钥）的接入全景与初始化编排见 [init-skills](init-skills/SKILL.md)。

## 红线

- 不推送任何 git 远端；分发仓库的选址与 git 历史清洗由用户拍板。
- 不打印/落盘任何凭据与 Cookie；子进程输出回传前已脱敏，保持该行为。
- 对 CRD 的写操作（OKR 编辑同步）必须逐项人工确认，冲突项默认不勾。
