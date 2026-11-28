# Open Workbench

零运行时依赖、免构建的静态多页工作台：左栏按产品域组织，域内页面以 Tab 切换；页面经 `<script src="data/*.js">` 读取本地数据产物，`file://` 双击即开，无查询无等待。

数据**由本地常驻服务自动维护**：`scripts/bridge.js` 以 launchd LaunchAgent 常驻，桥内过期监督器按各组 TTL 巡检，
发现过期自动补刷（`scripts/lib/live/stale.js`），页面侧无需人工干预；`npm run refresh` 保留为手动补刷的高级动作。单源失败独立降级，页面永远可用。
能力未就绪的页面 / 导航 / 健康项**自动隐藏**（caps → pages → plugins → atoms）；页面以插件包扩展（仓库随附 `plugins/ipd`）。
架构与数据契约详见 [架构文档](docs/architecture.md)，导航与原子能力重构见 [信息架构重构](docs/ia-refactor.md)，实时化历史方案见
[实时化改造历史方案](docs/archive/live-architecture-plan.md)。

## 定位与适用范围

- **核心（通用）**：静态壳 / 本地桥 / 导航与能力判定 / 插件市场 / 知识库 / 服务探活 / 待办 / 大模型通道 / MCP 服务。本文档与 `skill/` 只覆盖这部分。
- **业务能力（按包扩展）**：客户经营、OKR、钉钉办公与群运营、线索、案例库、数字员工 / AgentLoop 等，连同其宿主依赖（MCP / CLI / 登录态）在**业务能力包**中，需单独安装（`npm run skill:install:business`）。业务叙事、业务页面与业务数据产物清单见 [业务能力包](docs/business-packs/README.md)，业务技能源码在 [skill-packs/business](skill-packs/business/SKILL.md)。
- 通用客户把「身份类型」切到「通用 SSO」并填自己的 OA 入口即可，不依赖任何特定厂商地址（详见业务能力包的账号与凭据说明）。

## 10 分钟快速开始（无需任何业务数据）

```bash
git clone <repo> && cd open-workbench
npm run init          # 从 *.example 生成缺失的数据占位（真实数据由 refresh 生成）
npm run demo          # 只读演示：内置合成数据，不写 data/、不连本地桥
npm test              # 全量单元测试（跨平台 node --test test/）
```

`demo` 完全离线、零业务配置，是验证安装的最短路径；也可 `npm start` 启动本地桥并打开页面，或直接双击
`pages/index.html`（file://）。接入真实数据源时再按 `npm run doctor -- --json` 的 `missing[].fix` 逐项开通
（业务数据源与业务依赖见业务能力包）。

## 开源发行版

- **许可**：[ISC](LICENSE)；第三方组件（three.js / PDF.js / GSAP）许可见 [THIRD_PARTY.md](THIRD_PARTY.md)。
- **环境**：Node.js **>= 22.5**（数字员工记忆库与升级核心使用 `node:sqlite`）；零运行时依赖，无需 `npm install`。
- **平台**：macOS 为主力平台；Windows 一期已提供平台适配与常驻托管，**尚未真机验收**（CI 覆盖单元测试），
  细节与未验证项见 [Windows 支持](docs/windows.md)。
- **界面语言**：`?lang=en-US` 或头像菜单切换英文（壳与导航），偏好本地记住，缺词回落中文；
  页面正文暂为中文，范围与扩展方法见 [界面语言](docs/i18n.md)。
- **桌面安装包**：每次 Release 提供 macOS dmg/zip（arm64 / x64）、Windows NSIS 安装器与便携版、Linux AppImage/deb。
  安装包内置 Node 运行时与本地桥，双击即用、无需安装环境；配置与用户空间仍在 `~/.open-workbench/`，
  页面快照随 payload 存放在应用数据目录，安装包升级只覆盖模板、平台内升级与安装包层互不影响。
  构建命令、两层升级与安全边界见 [桌面安装包](docs/desktop.md)。
- **平台内升级**：系统设置 → 版本与升级，按 HTTPS 清单 + sha256（可选 ed25519 签名）校验、升级前备份、失败自动回滚。
  配置、发布流程与边界见 [版本升级](docs/upgrade.md)。
- **多端产物与发布门禁**：一次发布从同一 `git HEAD` 产出 full（自托管/升级）· site（静态站）· skill（Agent）· bridge（无界面自动化）
  四端产物与 `checksums.txt`，清单支持 `artifacts` / `platforms`（os-arch 覆盖）；tag 触发「构建 → 草稿复核 → 正式发布」三道门禁。
  版本递增用 `npm run release:prepare -- <patch|minor|major|x.y.z>`，变更记录见 [CHANGELOG.md](CHANGELOG.md)。
- **团队空间（只读）**：`share --users` 在快照上加账号登录与按文件 ACL；详见 [只读分享](docs/share.md#团队空间-v1只读)。
- **插件市场（外置页面包）**：核心只保留壳 / 桥 / 导航 / 能力判定，专题页面以 `plugins/<id>/plugin.json`
  声明并入导航与产品域；安装到 `~/.open-workbench/plugins`，重复安装幂等、本地改动默认拒绝覆盖、
  卸载移入回收目录；页面经桥以 `/<id>.html` 托管、包内资源走 `/plugin-asset/<id>/`（白名单 + 穿越护栏），
  静态数据经清单 `data[]` 声明后走 `/plugin-data/<id>/<name>`（未声明一律 404，单文件 ≤ 1MB）。
  系统设置 → 插件市场可安装 / 升级 / 启停 / 卸载（无界面时用 `npm run plugins -- list|install|disable|uninstall`），详见 [外置插件包](docs/plugins.md)。
  顶栏右上角常驻「插件市场」按钮，任意页面一键直达市场。仓库随附 `plugins/ipd`（AI×IPD 认知库）。
- **Skill 分发**：仓库随附两套可安装技能——核心技能 `skill/`（部署 / 升级 / 诊断 / 通用能力）与业务包 `skill-packs/business/`
  （业务能力 + 岗位依赖编排）。`npm run skill:install|update` **默认只装核心**；业务包用 `skill:install:business|update:business` 显式安装。
  安装后记录版本与内容摘要，重复安装幂等、改过的文件默认拒绝覆盖（`--force` 放行）、卸载移入回收目录。详见 [Skill 分发](docs/skill-distribution.md)。
- **个人数据**：`data/` 只入库 `*.example`；`tools/*.json`、`~/.open-workbench/`、日志与截图均不入库。
  安全模型与漏洞上报见 [SECURITY.md](SECURITY.md)，贡献约束见 [CONTRIBUTING.md](CONTRIBUTING.md)。
- **协作与治理**：方向见 [路线图](docs/roadmap.md)，决策方式见 [GOVERNANCE.md](GOVERNANCE.md)，
  行为准则见 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)；OpenSSF Scorecard 工作流与 `npm run sbom`
  （CycloneDX，零运行时依赖时组件为空）随仓库提供。
- **运维接口**：`GET /health` 探活；`GET /metrics` 给聚合计数（uptime / busy / 数据补刷 / 任务队列），
  需 `X-Open-Workbench: 1`，不含路径与凭据。

## 使用路径

### 1. 双击打开（日常使用）

Finder 双击 `pages/index.html`（或 pages/ 下任意页面）即可——不需要 npm、不需要服务器、不需要联网。
每页右上角「数据 · X 前」徽标统一显示快照新鲜度，悬浮展开逐源明细（绝对时间 · 刷新口径）；数据过期时按明细里的命令执行刷新。
对客演示时点右上角「演示模式」（或 `Shift+D`）：数值（金额 / 户数 / 天数 / 计数等）玻璃模糊，客户名与项目名替换为「客户07 / 项目12」这类别名，
日期时间、页面结构与说明文字保持清晰，可照常讲解；左下角徽标点击退出即还原。别名编号跨页面稳定，同一家企业的短名与法人全称共用一个编号。
名称替换后真名不在 DOM 里（原文只存内存、退出时还原），截图 / 录屏可安全外发；但**数值只是视觉模糊、真值仍在 DOM**，且跨域 iframe 与新开的外部页面盖不住，故演示时不要把屏幕控制权交出去。
词典由 `npm run refresh` 在末尾生成到 `data/demo_alias.js`（全站统一，含真实客户名故不入库），缺失时退回按本页已加载快照现收。实现与已知边界见[架构文档](docs/architecture.md)。

核心页：`index.html`（驾驶舱）· `ask.html`（工作台问答）· `kb.html`（知识库）· `ontology.html`（本体管理）· `msgcenter.html`（消息中心）·
`env.html`（环境入口）· `health.html`（系统健康）· `logs.html`（日志审计）· `setup.html`（接入向导）· `profile.html`（个人中心 / 登录）·
`settings.html`（系统设置）；插件页随对应包分发、安装后并入左栏。业务页面（钉钉办公、微信办公、案例库、客户经营等）见 [业务能力包](docs/business-packs/README.md)。

⌘K（或点击搜索框）唤起 cmdk 面板跨页跳转；`⌘/Ctrl + \` 收起/展开侧栏（收起态点 logo 也可展开）。

### 2. 数据自动维护与手动补刷

日常不需要碰这一段：装好常驻服务后，桥内监督器会按各组 TTL 自动补刷过期数据（每 5 分钟巡检一轮、
每组每小时 ≤2 次、全局每日 ≤40 组、连续失败自动熔断退避），页面侧无感知。

```bash
npm run agent:install     # 安装 launchd LaunchAgent 常驻 scripts/bridge.js（接管已在跑的桥）
npm run agent:uninstall   # 卸载常驻服务
launchctl print gui/$(id -u)/com.open-workbench.bridge   # 查看常驻状态
launchctl kickstart -k gui/$(id -u)/com.open-workbench.bridge  # 手动重启常驻桥
curl -s -H 'X-Open-Workbench: 1' 127.0.0.1:8765/stale/report | head -c 400   # 逐组 TTL / 距今 / 熔断体检
```

日志审计（`logs.html`，头像菜单「日志审计」）走同一条本地链路：桥内监控每 60s 读取 `~/.open-workbench/logs/`
（`bridge.log` / `bridge.err.log` / `actions.jsonl`，只读文件末尾 2MB），按确定性规则聚合异常并给出类别 / 原因 / 建议，
`GET /logs/audit?hours=24` 现场计算；同时物化 `data/logaudit.js`（0600）供桥离线时回看。日志正文出模块前统一脱敏
（Cookie / Authorization / Bearer / `owk_` / `sk-` / `LTAI` / 长 token），页面不执行日志中的任何内容。
`OW_LOGAUDIT=off` 或 `config.logaudit.enabled=false` 可关停常驻监控（页面仍可读上次快照）。

三线改造（2026-11，借鉴 DeepSeek Super-agent 的「可审计工作对象 / 注意力预算 / 外部监督」三条纪律，详见
`docs/three-lines-plan.md`）新增开关：`OW_LEDGER`（统一 Trigger 账本 `data/ledger/`，HOST_ONLY 永不同步）·
`OW_ADMIT`（公共准入闸逃生舱，reply.notify 规则层判定走权威档）· `OW_OBSERVE`（observe 干跑：只记账
would_act、不通知不写不发送，白名单 reply.notify / report.reminder）· `OW_JOBS`（长任务队列，OW_HOME/jobs.json +
资源租约，POST /jobs 入队）· `OW_WATCHDOG`（进度看门狗：确定性 stalled 判定，结论写账本、默认不进消息中心）。

手动补刷（高级动作，自动化走同一条路）：

```bash
npm run refresh                # 全量刷新（各源独立降级）
npm run refresh -- --only <组>  # 单组补刷（组清单见 assets/models/datasource-model.js groups）
```

业务刷新组与逐条补齐命令见 [业务能力包 · 业务刷新组](docs/business-packs/README.md#业务刷新组与补齐命令)。

### 3. 从 example 初始化（新环境 / 接手他人 clone）

```bash
npm run init                     # 初始化加密凭据库 + 从 *.example 铺设缺失的数据占位
npm run init -- --reset          # 接手他人仓库：旧个人数据备份到 .backup/ 后重置为占位
npm run refresh                  # 再拉真实数据
```

## 数据产物

数据产物在 `data/`（gitignore；`*.example` 模板入库），写入为原子写（`.tmp` → rename），页面永远读到完整文件；
`data/*.json` 可被任何 Agent / 脚本直接读取。通用产物（探针聚合 `data.js` / 健康 `health.js` / 日志审计 `logaudit.js` /
登录态 `sysstatus.js`）随核心刷新生成；业务产物（客户 / OKR / 钉钉 / 案例 / 数字员工等）逐项说明见
[业务能力包 · 业务数据产物一览](docs/business-packs/README.md#业务数据产物一览)。

## 目录结构

```
pages/                  核心页面入口（双击 pages/index.html file:// 直开；核心页名 ↔ assets/pages/<页名>.js 渲染逻辑一一对应；
  插件页脚本随包放在 plugins/<id>/assets/pages/）
侧栏核心产品域（file:// 直开；域定义在 core.js `MODULES` 单点定义，未就绪能力对应页面与域入口自动隐藏；
  域内页面在 topbar 下以 Tab 条切换，单页域不显示 Tab 条）
资产与系统页面（不进侧栏，头像菜单 / ⌘K 可达）：env 环境入口 / datasource 数据源 / health 系统健康 / logs 日志审计
  归入隐藏的 system 域；setup 接入向导 / profile 个人中心 / settings 系统设置 / msgcenter 消息中心为独立单页
插件页（安装后由桥物化的注册表并入左栏；包未安装时页面 404、导航不出现）：ipd AI×IPD 认知库（plugins/ipd）
assets/css/app.css          品牌 token + 公共组件样式
assets/components/core.js          数据加载降级 / 新鲜度徽章 / 导航（域 + 系统 Tab）/ cmdk 面板 / 用户区 / 能力开关（SA.atomEnabled）/ 工具函数
assets/models/atoms-model.js      原子能力注册表与数据契约（浏览器挂 window.OW_ATOMS_MODEL，Node 可 require，浏览器与测试共用）
assets/components/atoms.js        原子能力渲染层（SA.atom.*；能力关闭时降级为纯文本或空态）
assets/models/workflow-model.js  SA 四阶段九环节标准模型（浏览器与 Node 共用）
assets/models/datasource-model.js  数据源注册表：取数通道 / 刷新组 / 源 / 环境入口目录 envSections（浏览器与 Node 共用）
assets/pages/*.js       各页渲染逻辑（纯函数，无 API 依赖）
data/                   数据产物（gitignore；*.example 模板入库）
tools/                  数据面：fetch/（Python 抓取器 + sa_cookies.py 统一取 Cookie（多浏览器）+ whoami.py OA 身份）· sync/（AI 表格同步器）· prompts/（AI 提示词素材）· credctl.js（加密凭据库）· wxkey/（微信密钥提取）；中间产物统一落 inbox/（gitignore），本地配置 *.json 不入库、*.example 模板与 schema 入库
config/platforms.json   共享会话覆盖的平台清单（域 / 用途 / 续期链接）
scripts/refresh.js      刷新编排（替代旧常驻自愈：一次性执行，独立降级）
scripts/bridge.js       本地桥（127.0.0.1）：命令白名单 + 账号 / 个人中心 / 系统设置 / MCP 路由
scripts/mcpkeys.js      MCP 服务 key 管理（add / list / revoke / audit / snippet）
scripts/lib/            config.js（配置解析）· profile.js（用户 profile）· userspace.js（数据归属与切换）· caps.js（能力发现）· logaudit.js（日志审计与异常归因）· live/（桥内实时通道）· kb / notify / report / lifecycle / ontology / ontology-mcp/（功能模块）· ledger.js · admit.js · observe.js · jobs.js + live/jobs.js · watchdog.js · demo_alias.js · sls.js / agentloop.js · wakeproxy.js · mcpserver/
scripts/init.js         example 铺设 + 凭据库初始化
skill/                  核心技能（部署 / 升级 / 诊断 / 通用能力）
skill-packs/business/   业务能力包（业务能力 references + init-skills 岗位依赖编排）
docs/architecture.md    架构与数据契约
docs/ia-refactor.md     信息架构重构（历史设计稿）
docs/plugins.md         外置插件包：清单契约 / 安装升级启停卸载 / 页面托管与护栏
docs/business-packs/    业务能力叙事与数据产物清单
plugins/<id>/           外置插件包市场目录（plugin.json + pages/ + assets/），示例 plugins/ipd
docs/archive/            一次性 spec 归档（历史方案快照，现状以 architecture.md 为准）
```

## 功能线收口规范（每条功能线合并前过一遍）

1. **代码与测试**：改动 js 逐文件 `node --check` 全绿 + `npm test` 全绿 + `npx oxlint assets scripts` 无新增错误。
2. **数据契约**：新增数据产物 / 本地配置同步补 `*.example` 模板，并在 `scripts/lib/userspace.js` 三清单登记
   （SNAPSHOT_FILES / CONFIG_TEMPLATES / EXTRA_FILES）；`.gitignore` 已是白名单模式，新增产物与配置零维护。
3. **能力登记**：新增数据源双登记（`assets/models/datasource-model.js` 源表 + `scripts/lib/caps.js` 能力判定），
   页面受控可见性随之生效；浏览器与 Node 共用的纯函数放 `assets/models/`。新增**原子能力**则在
   `assets/models/atoms-model.js` 登记 id / 依赖 / 消费页，在 `assets/components/atoms.js` 提供渲染，
   开关走 `config.atoms` → `caps.atomsVisible()` → `data/_caps.js.atoms` → `SA.atomEnabled()`，
   系统设置「能力与页面」会按域自动列出，无需再改 UI。
4. **工作区干净**：`git status` 归零；漏入库文件会被 `npm run doctor` 的「未跟踪文件体检」点名。

## 安全模型

- 凭据存 `~/.open-workbench/credentials.enc`（AES-256-GCM + scrypt，`tools/credctl.js` 管理，chmod 600），
  仓库目录与页面内不落任何明文凭据。
- 平台 Cookie 存 `~/.open-workbench/users/<工号>/profile.json`（目录 0700 / 文件 0600，tmp → rename → chmod 写入）。
  **红线：仅 bridge 读写 profile，且只写不回显**——响应 / 日志 / 子进程输出均脱敏，页面只拿掩码；Cookie 域须在白名单后缀内。
- bridge 只监听 127.0.0.1，除 `/health` 外请求必须带 `X-Open-Workbench: 1`（强制预检），CORS 只回显本机回环或 `null` Origin。
- Cookie 值只在 Python 子进程内使用；Node 侧只在 bridge 写 profile 时经手，数据产物仅含状态/计数/时间戳。
- `data/` 全部产物不入仓库；`.gitignore` 用白名单模式（`/data/*` + `!/data/*.example`、`/tools/inbox/` +
  `/tools/*.json`，模板与 `aitable_business_schema.json` 显式放行），新增产物与配置零维护。

## AI 能力（通用部分）

- **内置提示词管理**（`settings.html` →「AI 提示词」）：内置提示词（OKR 教练 / 群运营概要 / 知识库问答 /
  PPL 核对 / 工作分类 / 钉钉任务标题 / 建议回复 / 任务识别）集中在 `scripts/lib/prompts.js`，页面可改可恢复默认；
  覆盖层存 `~/.open-workbench/config.json` 的 `prompts` 段，写回带 baseHash 冲突检查 + 备份 + 回读校验。
- **本地技能扫描**（`health.html` →「本地技能」Tab）：按 MCP 同款四维分类呈现本机技能（来源 / 生效性 / 状态 /
  可复用性），含断链检测；只读扫描，绝不调用 enable/disable。
- **技能复用通道**（默认关）：`config.ai.skillReuse=true` + 白名单后才把 QoderCLI 的 `--tools ''` 放宽为
  `--tools Skill`，仅多 Skill 一个工具，Bash/Read/Write 仍全禁。
- **业务侧 AI**（待回复建议 / 任务识别 / 回复工作流 / 微信分身等，均本机优先 + 隐私红线）见
  [业务能力包 · AI 能力](docs/business-packs/README.md#ai-能力业务侧--本机优先)。

## 常用命令

```bash
npm run refresh       # 手动补刷数据（全量 / --only <组>，组清单见 assets/models/datasource-model.js）
npm run bridge        # 本地触发桥（可选）：启动后页面可直接触发刷新 / 任务队列 / MCP 服务
npm run sbom          # 生成 CycloneDX SBOM → dist/open-workbench-sbom.cdx.json（零依赖校验）
npm run agent:install # 装 launchd 常驻桥（数据自动维护的前提；卸载用 agent:uninstall）
npm run init          # 初始化（--reset 接手他人仓库时重置个人数据）
npm run skill:install # 安装核心技能；业务包用 skill:install:business
node tools/credctl.js list   # 查看加密凭据条目（仅名称，不显示密码）
npx oxlint assets scripts    # 按需 lint（零依赖，无需安装）
```

**本地触发桥（可选）**：`npm run bridge` 启动本地触发桥（仅本机回环 + 命令白名单，默认端口 8765、
占用自动顺延）后，数据刷新 / 任务队列 / MCP 服务经桥暴露；页面侧只读快照，零外部请求。

## MCP 服务（只读数据面 + 白名单任务）

把只读数据面（7 个 live 通道 + 数据产物 + 知识库 + 日周报 + 健康新鲜度 + 统一数据目录 + Router-Worker 规划，22 个 `sa_*` 工具）
封装成 MCP 服务挂在桥上，供 Qoder / DeepSeek Harness / Codex 等外部智能体经 **API KEY** 接入；
另有 4 个 `task` scope 工具允许提交 / 查询 / 取消三类白名单长任务（`reply.triage.run` /
`crs.scan` / `report.weekly`，同 kind + ref 去重、资源由类型推导）。`sa_collections` 汇总核心快照 / CSV-JSON 连接器 / IM 待办 / 插件数据集的
元数据，`sa_router_plan` 只做「任务描述 → Worker」的确定性规划，不执行也不回显原文。刷新 / 同步 / 凭据 / 账号 /
连接器管理等其它写操作不暴露。Streamable HTTP 子集、零依赖、默认
`:8765/mcp/service`，`enabled=auto` 时无 key 即 404 隐藏；协议 / 错误码 / scope / 审计与部署细节见
[MCP 服务文档](docs/mcp-service.md)。

```bash
npm run bridge                              # 起桥（横幅出现「MCP 服务：POST /mcp/service」）
node scripts/mcpkeys.js add --name qoder    # 发 key：明文只显示一次，应答自带接入 snippet
node scripts/mcpkeys.js add --name agent --scopes task   # 只给 Agent 提交白名单长任务的 key
node scripts/mcpkeys.js audit               # 调用审计（谁、调了什么、成功与否）
```

接入片段形态（粘进宿主 `mcpServers`）：`{"type":"http","url":"http://127.0.0.1:8765/mcp/service","headers":{"Authorization":"Bearer owk_…"}}`。
