---
name: open-workbench
description: 部署、升级、诊断 Open Workbench（零运行时依赖、免构建的静态多页工作台，数据由本机服务维护），并接入通用能力（本机服务桥、知识库、服务探活、待办、大模型通道等）。
  当用户说「部署/安装 Open Workbench」「升级 Open Workbench」「工作台诊断」「工作台页面不显示」「接入知识库 / 探针 / 待办」时使用。
---

# Open Workbench Skill（核心）

Open Workbench 是一套零运行时依赖、免构建的静态多页工作台：`file://` 双击即开，数据由本机服务（bridge）维护的快照驱动；**能力未就绪的页面 / 导航 / 健康项自动隐藏**。

这是**核心技能**，只覆盖通用能力（部署、升级、诊断、通用 MCP、知识库、探活、待办、大模型通道等）。
客户经营、OKR、钉钉、案例库、数字员工等**业务能力**及其宿主依赖在独立业务包 `open-workbench-business`，按需
单独安装（见文末「业务能力」）。

## 核心事实（先读）

- 判定权威：`npm run doctor -- --json` → `caps[].state`（ok / unconfigured / disabled）+ `missing[].fix`。一切开通动作以 `missing[].fix` 为准。
- 非交互配置一律用 `node scripts/setup.js`（get / set / feature / probes / entries / syshost），**不要手写 config.json**。
- 用户配置与凭据在 `~/.open-workbench`（OW_HOME 可覆盖），升级 / 重装不影响。
- `data/*.js` 为刷新生成的快照，`tools/*.json` 为个人配置；两者都可能含个人数据，**绝不提交仓库、不外发**（仓库只保留 `*.example` 模板）。
- 凭据走高强度加密托管 `node tools/credctl set <name>`，只写不回显；AI 通道默认复用 QoderCLI（免 Key），`cred:llm-api-key` 仅为无 QoderCLI 时的兜底。

## 部署

1. 运行安装脚本（仓库地址待分发方提供，或设 `OW_WORKBENCH_REPO`）：
   ```bash
   bash skill/scripts/install.sh <目标目录> [repo] [tag]          # macOS / Linux
   powershell -ExecutionPolicy Bypass -File skill\scripts\install.ps1 -Dest <目标目录> -Repo <repo> [-Tag <tag>]   # Windows
   ```
   脚本做依赖检测（git / Node ≥ 22.5 / npm）→ 浅 clone → `npm run init` → `npm run doctor -- --json`。
2. 解析输出 JSON 的 `caps`：`state === 'unconfigured'` 且依赖可满足的为候选开通项。
3. 用 AskUserQuestion 让用户**多选**要启用的通用能力（默认勾选：仅缺登录态 / 凭据的项；缺 CLI 或外部系统的项标注为「需先安装 xx」）。
4. 对每个选中能力：读 `references/<id>.md` 按步骤执行；`missing[].fix` 与文档冲突时以 doctor 输出为准。
   - 需要登录态的：`npm run bridge`（提醒用户保持终端常驻）→ 打开 `profile.html#login` 填 OA 系统链接并选浏览器（或粘贴 Cookie）→ 登录后回个人中心「校验」。
   - 需要凭据的：`node tools/credctl set <name>`（让用户自己输入，不要经手明文）。
5. 每开通一项就复跑 `npm run doctor -- --json` 确认 state 变化；全部完成后 `npm run refresh` 首刷数据。
6. 告诉用户日常用法：双击 `index.html`（file:// 直开）；数据由常驻服务自动维护，无需手动刷新。
   建议装常驻桥（数据自动维护的前提）：`npm run agent:install`（或 `bash skill/scripts/install-agent.sh`），
   见 [references/auto-refresh.md](references/auto-refresh.md)；不装则页面退回手动「立即更新」。

## 升级

```bash
bash skill/scripts/upgrade.sh <安装目录>
```
`git pull --ff-only` → doctor 重物化。用户新配置（features 开关、通用 MCP 注册等）在 OW_HOME，不受影响。新增能力照「部署」第 4 步补开。

## 诊断

「某页面不见了 / 数据不刷新」排查顺序：

1. `npm run doctor -- --json`：页面由 `caps` 派生——对应能力 unconfigured / disabled 即页面隐藏，属预期；看 `missing[].fix` 补依赖。
2. 数据陈旧：看页面顶部「数据」徽标与页脚生成时间；终端跑 `npm run refresh`（单组 `--only <组>`）。
3. 刷新失败且保护了旧快照：多为会话失效——浏览器访问一次对应站点续期后重跑。
4. 桥相关：`npm run bridge` 是否在跑；多实例 / 旧目录遮蔽看 `~/.open-workbench/bridge.pid`；页面只认 `rootHash` 匹配的新版桥。
5. 探针细项：`health.html` 每项带 checkedAt 与 fix 提示。

## 通用能力 → 文档速查

- [references/capabilities.md](references/capabilities.md)：通用能力依赖矩阵与标准开通流程。
- [references/kb.md](references/kb.md)：知识库检索（kb.html）。
- [references/probes.md](references/probes.md)：自定义服务探活（health.html）。
- [references/llm.md](references/llm.md)：外部大模型 / AI 通道（QoderCLI 或 llm-api-key）。

非能力线的专题参考：[prompts.md](references/prompts.md)（内置提示词注册表 / 覆盖层 / 写回保护）、
[skills-scan.md](references/skills-scan.md)（本地技能四维分类与只读红线）、
[auto-refresh.md](references/auto-refresh.md)（launchd 常驻 + 桥内过期监督器）。

## 业务能力（单独安装）

客户经营（客户池 / 商务项目 / 客户文件）、OKR、钉钉办公与群运营、线索 / 关系、案例库、数字员工 / AgentLoop 等
业务能力，连同其宿主 MCP（kunpeng-ecid / crs_demand 等）、CLI（dws / a1）与岗位初始化编排（init-skills），
已拆分到独立业务包 **open-workbench-business**：

```bash
npm run skill:install:business     # 安装业务包（默认安装只含核心技能）
npm run skill:update:business      # 升级业务包
```

业务包内 `references/capabilities.md` 与各 `<id>.md` 给出业务能力的依赖与开通步骤。

## 红线

- 不推送任何 git 远端；分发仓库的选址与 git 历史清洗由用户拍板。
- 不打印 / 落盘任何凭据与 Cookie；子进程输出回传前已脱敏，保持该行为。
- 个人数据文件（`tools/*.json`、`data/*.js` 真实快照）绝不提交仓库、不外发。
