# Open Workbench（Solution Architect Workbench）

纯静态多页站：**零依赖、零构建**。左栏按核心产品域组织（驾驶舱 / 沟通协作 / 知识资产），域内页面以 Tab 切换。
核心页手写 HTML 覆盖驾驶舱、待办、沟通协作（钉钉 / 微信）、知识资产、环境入口、系统健康等；专题页面由插件包扩展
（仓库随附 `plugins/ipd`）。页面经 `<script src="data/*.js">` 读本地数据产物，file:// 双击即开，无查询无等待。

数据**由本地常驻服务自动维护**：`scripts/bridge.js` 以 launchd LaunchAgent 常驻，桥内过期监督器按各组 TTL 巡检，
发现过期自动补刷（`scripts/lib/live/stale.js`），页面侧不再出现「快照 / 待刷新」这类词，也不需要人工干预；
`npm run refresh` 保留为手动补刷的高级动作。单源失败独立降级，页面永远可用。
架构与数据契约详见 [架构文档](docs/architecture.md)（含 2026-10-18 去快照感知 / AI 介入回复决策段），
导航与原子能力重构见 [信息架构重构](docs/ia-refactor.md)，实时化历史方案见
[实时化改造历史方案](docs/archive/live-architecture-plan.md)。
办公室 MacMini 主节点部署（联网组 + 完整桥 + 登录页/设备权限对外服务、两机快照互通）见
[MacMini 部署手册](docs/macmini-deploy.md)。

## 开源发行版

- **许可**：[ISC](LICENSE)；第三方组件（three.js / PDF.js / GSAP）许可见 [THIRD_PARTY.md](THIRD_PARTY.md)。
- **环境**：Node.js **>= 22.5**（数字员工记忆库与升级核心使用 `node:sqlite`）；零运行时依赖，无需 `npm install`。
- **平台**：macOS 为主力平台；Windows 一期已提供平台适配与常驻托管，**尚未真机验收**（CI 覆盖单元测试），
  细节与未验证项见 [Windows 支持](docs/windows.md)。
- **快速开始**：

  ```bash
  git clone <repo> && cd open-workbench
  npm run init          # 从 *.example 生成缺失的数据占位（真实数据由 refresh 生成）
  npm test              # 全量单元测试（跨平台 node --test test/）
  npm start             # 启动本地桥并打开页面；也可直接双击 pages/index.html
  npm run demo          # 只读演示：内置合成数据，不写 data/、不连本地桥
  npm run connect -- add --name leads --file ~/Downloads/leads.csv --redact 手机号,邮箱
                        # 本机 CSV/TSV/JSON → data/conn_* 只读快照（见 docs/connectors.md）
  npm run a11y:runtime -- --all   # 可选：本机 Chrome/Chromium 真实 DOM 无障碍冒烟（零依赖 CDP，无浏览器自动跳过）
  npm run share -- export --out /tmp/ow-share && npm run share -- serve --dir /tmp/ow-share
                        # 只读分享：默认合成数据；serve 用令牌提供只读访问（见 docs/share.md）
  node bin/open-workbench.js doctor --json   # 统一 CLI：serve/bridge/demo/refresh/init/doctor/update/release/skill
  ```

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
- **Skill 分发**：`skill/` 可作为独立产物装进 Agent 技能目录，安装后记录版本与内容摘要，重复安装幂等、
  改过的文件默认拒绝覆盖（`--force` 放行）、卸载移入回收目录。`npm run skill:status|install|update|uninstall`，
  详见 [Skill 分发](docs/skill-distribution.md)。
- **个人数据**：`data/` 只入库 `*.example`；`tools/*.json`、`~/.open-workbench/`、日志与截图均不入库。
  安全模型与漏洞上报见 [SECURITY.md](SECURITY.md)，贡献约束见 [CONTRIBUTING.md](CONTRIBUTING.md)。
- **协作与治理**：方向见 [路线图](docs/roadmap.md)，决策方式见 [GOVERNANCE.md](GOVERNANCE.md)，
  分支模型与命名规范见 [docs/branching.md](docs/branching.md)，行为准则见 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)；
  OpenSSF Scorecard 工作流与 `npm run sbom`
  （CycloneDX，零运行时依赖时组件为空）随仓库提供。
- **运维接口**：`GET /health` 探活；`GET /metrics` 给聚合计数（uptime / busy / 数据补刷 / 任务队列），
  需 `X-Open-Workbench: 1`，不含路径与凭据。

## 装完先自检

装完（或接手 clone 并 `npm run init` 之后），在仓库根目录依次跑这三行确认可用：

```bash
npm run doctor -- --json                       # 能力体检；退出码 0 = 至少一项能力就绪
node bin/open-workbench.js bridge              # 起本地桥，默认 http://127.0.0.1:8765（端口占用自动顺延）
curl -s http://127.0.0.1:8765/health           # 探活；应返回 "service":"open-workbench-bridge"
```

## 三条主路径

### 1. 双击打开（日常使用）

Finder 双击 `pages/index.html`（或 pages/ 下任意页面）即可——不需要 npm、不需要服务器、不需要联网。
每页右上角「数据 · X 前」徽标统一显示快照新鲜度，悬浮展开逐源明细（绝对时间 · 刷新口径）；数据过期时按明细里的命令执行刷新。
对客演示时点右上角「演示模式」（或 `Shift+D`）：数值（金额 / 户数 / 天数 / 计数等）玻璃模糊，客户名与项目名替换为「客户07 / 项目12」这类别名，
日期时间、页面结构与说明文字保持清晰，可照常讲解；左下角徽标点击退出即还原。别名编号跨页面稳定，同一家企业的短名与法人全称共用一个编号。
名称替换后真名不在 DOM 里（原文只存内存、退出时还原），截图 / 录屏可安全外发；但**数值只是视觉模糊、真值仍在 DOM**，且跨域 iframe 与新开的外部页面盖不住，故演示时不要把屏幕控制权交出去。
词典由 `npm run refresh` 在末尾生成到 `data/demo_alias.js`（全站统一，含真实客户名故不入库），缺失时退回按本页已加载快照现收。实现与已知边界见[架构文档](docs/architecture.md)。

页面：`index.html`（驾驶舱 · 今日行动队列）· `todo.html`（待办清单：钉钉 @我 / 待回复 / 聊天任务 / 钉钉待办 / Devata 审批与任务汇成一条清单，含日历视图）· `dingtalk.html`（钉钉会话与聊天待办 · 关系全景星图子 Tab）· `wechat.html`（微信办公）· `ontology.html`（本体管理）· `env.html`（环境入口）等核心页；插件页随对应包分发、安装后并入左栏（当前仓库随附 `ipd.html`）。
`logs.html`（日志审计：本地桥日志异常聚合 / 趋势 / 自动原因归因，含日志流与日志源上下文，桥在线实时读取、离线读快照）·
`cases.html`（案例库：三个案例库同页——topbar 下的库切换条（`.modtabs.sub`）直接切「案例库 / AI×工业软件 / 千问办公」，切库只改 hash（`#/cases` · `#/industry` · `#/qwc`）不重载，各库筛选态与页签原地保留，价值头与顶栏标题跟着换；能力关闭的库整块不出。① 解决方案案例库：Code 平台 Aone Pages + OSS 发布桶的 HTML-PPT / 方案页，按平台 / 类型 / 客户 / 可见范围筛选；案例卡照千问办公的字段版式直出——客户 / 类型 / 渠道丸、目录内页面清单与访问渠道链接都可点，不必先进详情抽屉，抽屉里是全量页面与按需预览；「视频案例」tab 挂载本地视频目录，经桥 Range 流式播放、OSS 同前缀出对外链接；`local.dirs` 把 `pages/` 下的本地产物（如架构图归档）直接挂成案例卡，链接相对 `pages/`、不产生对外分享链接；「构建历程」tab 为工作台自身的对外案例页——静态内容、不依赖案例快照，口径面向客户 / 高管：结论先行、阶段时间线、人与 AI 的协作节奏、架构一页图、四个取舍、可迁移经验与边界。② AI×工业软件（`#/industry`）：8 个方向的历史工作沉淀（Qoder 会话头尾片段自动发现，人工口径以 `tools/industry.json` 为准）、行业案例、沙龙现场视频（独立挂载、桥内 Range 播放，演示模式不外放）；每段工作的会话产物（md / html / pdf / 图片）在详情内直接预览——真身走桥 `/artifact/<token>`，HTML 进 CSP sandbox，Office 走下载，绝对路径只在本机 `data/artifacts.index.json`；演示模式隐藏产物。③ 千问办公（`#/qwc`）：官方案例弹药库 Excel 的两份表＋同层素材树的本地镜像——场景实践带提示词 / 还原产物 / 效果 GIF / 操作视频，最佳实践带 PPT / 案例卡 / 逐字稿，素材统一走桥 `/artifact/<token>`，同组多图可在弹层内前后翻看；Excel 之外的本地案例（企业案例合集 PDF、客户汇报 PPT、Demo 包）按 `tools/qwc-extras.json` 登记为「本机补充」条目并入同一个库，PDF 用 `#page` 定位到案例页，卡片带「本机补充」标记；演示模式不展示、不播放。②③ 未配置时给接入指引，插件关闭时整块隐藏。视图脚本在 `assets/components/industry-view.js` / `qwc-view.js`，由 `assets/pages/cases.js` 这个切换壳 init——一页只 boot 一次）· `ontology.html`（本体管理：个人本体工作台，钉钉 / 微信语义网的人物·群组·未消解实体治理，数据由 `scripts/lib/ontology` 物化到 `data/ontology.js`）· `wechat.html`（微信办公：微信侧办公数据视图）· `setup.html`（接入向导：首次配置分步引导）。
`env.html`（环境入口）、`datasource.html`（数据源管理）、`health.html`（系统健康）、`logs.html`（日志审计）、`setup.html`（接入向导）、`profile.html`（个人中心 / 登录 / OA 会话凭据）与 `settings.html`（系统设置）为系统类页面，不进侧栏。头像菜单只留日常高频项：个人中心（含会话凭据失效红标）/ 环境入口 / 数据源 / 系统健康 / 系统设置；低频的日志审计、访问与设备与接入向导收进系统设置的「系统工具」页签（⌘K 也可达），接入向导在配置完成前额外出现在头像菜单；首启场景由接入向导横幅兜底。
消息中心铃铛（右上角「消息」，桥在线时出现）面板脚行「明细管理 →」进 `msgcenter.html`：收件箱全量明细（不设条数上限），按类型 / 已读状态 / 时间范围 / 关键词筛选过滤，
支持单条标已读 / 还原未读 / 全部已读；读写只经本地桥的 `data/notifications/inbox.json`（个人数据只落本机、不入 git）。
没有 OA 登录数据时（本地缓存身份与桥侧 active 都为空）**不阻塞浏览**：功能页按快照只读，右下角提示登录，
写操作用身份时才引导到 `profile.html#login`，登录成功后自动跳回原页。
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
npm run refresh                       # 全量刷新（各源独立降级）
npm run refresh -- --only ppl          # 只刷 PPL
npm run refresh -- --only presales     # 只刷售前端点与知识索引
npm run refresh -- --only ops          # 只刷钉群 AI 概要
npm run refresh -- --only todo         # 待办汇总：Devata 审批/任务 → 与钉钉·待回复·任务中心现场聚合（桥 GET /todo 同口径）
npm run refresh -- --only worklog      # 历史工作：本地任务增量采集 → 幂等上推 AI 表格 → 拉平数据产物
npm run worklog:collect                # 仅增量采集（Qoder/QoderCN/QoderWork/QwenWorkCN → tools/inbox/worklog-inbox.json）
npm run refresh -- --only custfiles    # 从钉钉 AI 表格拉客户本地文件清单
npm run custfiles:pull                  # 同上，仅同步 AI 表格
npm run refresh -- --only leads        # 拓新雷达：从钉钉 AI 表格「拓新企业清单」只读拉取（配置 tools/aitable_leads.json）
npm run leads:pull                      # 同上，仅同步 AI 表格
npm run refresh -- --only ainews       # AI 资讯：同一多维表「原始数据」新闻流，AI 宽口径过滤 + 标题去重（配置 tools/aitable_ainews.json）
npm run ainews:pull                     # 同上，仅同步 AI 表格
npm run worklog:pull                    # 同上，仅同步 AI 表格
npm run refresh -- --only cases        # 解决方案案例库（Code 平台 + OSS + 本地视频挂载 + pages 下本机 HTML 挂载，配置 tools/cases.json）
npm run refresh -- --only industry     # AI×工业软件（Qoder 会话自动发现 + tools/industry.json 人工口径 + 沙龙视频独立挂载 + 会话产物 token 索引）
npm run refresh -- --only qwc          # 千问办公案例库（官方案例弹药库 Excel + 同层素材树，零依赖解析，素材只建 token 索引）
npm run refresh -- --only crs          # MaaS 资源报备：归一 inbox tools/inbox/crs_reports.json（宿主侧产出，见下）
npm run refresh -- --only custusage    # 客户云资源用量（七大件）：FBI 616045 明细按 GC 分区取样 → data/cust_usage.js；限流窗口内未取全时下次继续并缓存合并；同数据日历史累积 130 天，自动算 7 / 30 / 90 天三档环比与逐户趋势（月基线受上游约 30 天保留期约束，季度需本地累积 ≥90 天），周环比下降达阈值逐户入消息中心
python3 tools/fetch/cust_usage_fetch.py --date 20261107   # 回补指定数据日进 history（环比基数）；--backfill 7,14,21,26 批量回补；--snapshot-only 不发请求、按本地 history 最新数据日重算
node tools/fetch/crs_report_fetch.js --ingest <MCP 返回文件> --days 60   # 报备 inbox 产出（Qoder 宿主调 crs_demand_mcp 后执行）
node tools/crs_jobs.js list            # 报备草稿 / 宿主任务队列（OW_HOME/crs-jobs.json，人工确认后才入队）
node tools/crs_jobs.js claim --limit 1 --by qoder   # 宿主取任务；提示词 tools/prompts/qoderwake_crs_autofile_prompt.txt
npm run worklog:push                    # dry-run：检测 Qoder 新记录
npm run worklog:push -- --confirm       # 幂等上推新增/变化的 Qoder 记录
npm run dttask:plan                     # 钉钉当日会话台账/任务清单：diff 预览（不写入）
npm run dttask:push                     # 同上，幂等上推 AI 表格（diff 无变化则不调远端）
npm run business:sync                   # dry-run：客户/PPL 数据与 AI 表格差异
node tools/sync/aitable_business_sync.js --collect --confirm      # 本地采客户+PPL并提交
node tools/sync/aitable_business_sync.js --collect-ppl --confirm  # 本地只采 PPL并提交
# --only 还支持 data | okr | cust | custusage | dingtalk | maas | crs（全量组清单见 assets/models/datasource-model.js groups）
```

前提：本机已登录对应源（a1 CLI 登录态、Chrome 登录鲲鹏/CRD、Chrome 开调试端口可实时读 Tab；钉钉源需 dws CLI 已授权：`dws auth login`）。
手动补刷结束后浏览器刷新页面即可看到新数据；常驻服务在跑时则由监督器按 TTL 自动补，无需人工触发
（旧的 Qoder schedule 定时任务已废弃，由 launchd 常驻 + 桥内监督器取代）。

### 账号与凭据（单用户 · 可插拔身份）

- **身份 Provider**：`config.login.provider` 取 `auto`（默认，按入口域名推断）/ `oa` / `generic`。
  `oa` 走阿里 OA 流程（`/sso/login/user/info` + `window.USER_INFO`）；`generic` 请求 `oaUrl` 本身，
  或配置 `login.identityUrl` 指向返回身份 JSON 的接口。头像由 `login.avatarTemplate`（必须含 `{id}`）决定，
  留空时仅阿里域回落内置 photo 模板。通用客户在个人中心把「身份类型」切到「通用 SSO」并填自己的入口即可，
  不再依赖任何阿里地址；也可用 `node scripts/setup.js set login.provider generic` 等命令预置。

```bash
npm run bridge     # 启动本地桥后打开 profile.html#login（右上角「登录」）
```

- **登录**：先在个人中心填写本公司的 **OA 系统链接**（默认留空＝通用模式，不内置任何组织入口；点「从浏览器识别」会按本机历史与
  Cookie 域名自动填入候选，不用手抄），再选 Cookie 来源
  （**工作台浏览器＝一键拉起独立 Chrome，在里面登录一次 OA 即可**（免系统权限、不动日常配置；新版 Chrome 锁数据目录时首选）/
  浏览器登录态（Chrome / Chromium / Edge / Brave / Vivaldi 可切换）/ 手工粘贴 OA 会话 Cookie / 自动＝手工优先、缺失回落浏览器）
  → bridge 调 `tools/fetch/whoami.py` 请求 OA 身份接口：能解析 `USER_INFO` 或 JSON（`user/data/result` 包裹）就自动取工号与花名，
  解析不了则用手填的工号/显示名兜底。头像按 `login.avatarTemplate` 拼接（默认不配置即不显示；需要时填自己的头像服务模板，
  含 `{id}` 占位即可）。页面 localStorage `sa.user` 只存身份，不含凭据。
- **未配置 OA 不阻塞**：未登录时功能页仍按本地快照只读展示（右下角提示登录），只有刷新 / 保存 / 切换归属等写操作需要登录。
- **按用户取数**：bridge 触发的 refresh 给子进程注入 `OW_PROFILE_FILE / OW_USER_ID / CHROME_PROFILE / OW_BROWSER`，各 Python 脚本经
  `tools/fetch/sa_cookies.py` 统一取 Cookie；数据产物写 `_owner:{empId,nick,at}`，与当前用户不一致时右上角 / 系统健康给出琥珀色提示。
- **切换账号**：先退出再用另一浏览器 profile / Cookie 登录；首次登录认领当前数据，换人时当前数据归档到
  `~/.open-workbench/users/<旧工号>/snapshots/`，再恢复目标用户归档（无归档铺 `.example` 占位）。
- **个人中心「OA 会话凭据」**：本地平台共用一份 OA 登录态 Cookie，只粘贴一次（`Cookie:` 请求头 / `a=b; c=d` / DevTools JSON 数组），
  生效域名由你填写的 OA 系统链接自动推导（可在个人中心手工增删后缀；核心默认不内置任何组织域）；只写不回显（页面只见前 4 位掩码与条数），
  保存后校验一次 OA 身份，失效状态同步到头像菜单。未登录或无 profile 时脚本回落到所选浏览器 Default（兼容旧行为）。
- **系统设置**：可执行文件路径、Chrome CDP / 默认 profile / 默认浏览器、刷新组开关与超时、用户空间、Cookie 域白名单与权限自检，
  写 `~/.open-workbench/config.json`（优先级 env（`OW_OA_URL` / `OW_BROWSER` 等）> config.json > 默认值，未知键原样保留）。

### 3. 从 example 初始化（新环境 / 接手他人 clone）

```bash
npm run init                     # 初始化加密凭据库 + 从 *.example 铺设缺失的数据占位
npm run init -- --reset          # 接手他人仓库：旧个人数据备份到 .backup/ 后重置为占位
npm run refresh                  # 再拉真实数据
```

### 4. 从旧 sa-workbench 安装迁移

本仓库是改名后的独立项目，用户空间与常驻服务标识都换了，**不会自动接管旧安装**：

- 用户空间：新装用 `~/.open-workbench/`（可用 `OW_HOME` 覆盖），旧 `~/.sa-workbench/` 不读取；需要沿用配置时手工复制 `config.json`、`serve.json`、`tools/*.json`，凭据重新 `npm run init` 或用 `credctl` 再存一次。
- 常驻服务：旧 launchd 标签 `com.sa-workbench.*` 与新 `com.open-workbench.*` 并存会抢同一个端口，先 `launchctl bootout gui/$(id -u)/com.sa-workbench.bridge`（serve / sync 同理）再装新服务。
- 数据快照：`data/` 下本机产物可直接拷贝复用；钉钉 AI 表格 Base 名为 `Open Workbench 数据`，旧 Base（原名）不会被自动复用。

## 数据产物一览（data/，gitignore，模板 *.example 入库）

| 数据产物 | 全局变量 | 内容 |
|---|---|---|
| `data/data.js` + `data.json` | `__SA_DATA__` | 探针聚合：系统健康矩阵 / daemon 状态 / 仓库 / Chrome Tab / 静态继承段 |
| `data/health.js` + `health.json` | `__SA_HEALTH__` | 三类健康检测：CLI 登录态（a1 / aliyun / ossutil / dws / 百炼）· MCP 连接器（四处配置发现 + 握手工具数 + 生效宿主标注）· 本地 Cookie 逐平台判活。仅状态/计数/身份标签，凭据值与 MCP 的 url query、env 值一律掩码 |
| `data/logaudit.js` | `__SA_LOGAUDIT__` | 日志审计快照（桥内监控每 60s 物化，0600）：异常聚合（类别 / 严重度 / 次数 / 原因 / 建议 / 证据）· 24h 趋势 · 日志源状态 · 运行上下文（桥进程 / 重启 / 熔断 / 刷新锁 / 数据组 lastRun）。日志正文已脱敏；桥离线时页面回看此快照 |
| `data/sysstatus.js` + `sysstatus.json` | `__SYS_STATUS__` | 登录态（Cookie 层）：鲲鹏 Cookie 库计数 / devata / CRD ＋ config probes；`cookie.platforms` 为逐平台判活结果，被 `data/health.js` 汇总消费 |
| `data/okr.js` + `okr.json` | `__OKR__` | CRD 目标 + 述职挂载 |
| `data/okr_suggest.js` + `okr_suggest.json` | `__OKR_SUGGEST__` | OKR AI 辅助建议（`npm run okr-ai` 显式生成；仅建议，采纳进编辑层） |
| `data/cust_profiles.js` | `__CUST_PROFILES__` / `__CUST_POOL__` | 客户画像（鲲鹏+企典）+ 客户池 |
| `data/cust_usage.js` + `cust_usage.json` | `__CUST_USAGE__` | 客户云资源用量（七大件）：FBI 616045「公共云资源管理看板 · 客户资源保有量明细」按客户 × 数据日给 ECS / OSS / 网络 / 数据库 / 云原生（ACK·ECI）保有量与日环比，与 devata「资源」页同源、上游 T+2 更新；安全无按客户列、大数据接口全空，页面标「未覆盖」不补数。接口单页固定 10 行且忽略分页参数、同会话约 9~10 次请求后限流，抓取按客户 GC 分区 + 同数据日缓存合并（`tools/inbox/cust_usage_cache.json`，history 保留 130 天），未取全时如实标未采集；行上另带 `wow` / `mom` / `qoq`（7 / 30 / 90 天环比）、`alerts` 与 `trend`（逐数据日序列），缺基数不推算，周环比达阈值客户由刷新器逐户写消息中心（按客户 × 数据日幂等）。inbox 缺失即整块隐藏 |
| `data/cust_files.js` + `cust_files.json` | `__CUST_FILES__` | 钉钉 AI 表格「客户文件清单」：本地文档/笔记按客户子目录聚合 |
| `data/leads.js` + `leads.json` + `leads-status.js` | `__LEADS__` / `__LEADS_STATUS__` | 钉钉 AI 表格「拓新企业清单」（lead-radar 写入）：销售关联状态与关联证据、四条产品线等级（MaaS / Qoder / 千问办公 / Agent 席位）、建联方式建议、合作要点；电话 / 邮箱只落「有无」布尔 |
| `data/ai-news.js` + `ai-news.json` + `ai-news-status.js` | `__AI_NEWS__` / `__AI_NEWS_STATUS__` | 钉钉 AI 表格「原始数据」新闻流（与拓新雷达同一多维表，只读）：按标题 + 摘要做 AI 产业宽口径过滤（宏观 / 行情 / 纯财报剔除），标题归一后合并重复转载并保留最长摘要；方向标签只用于筛选，表内「商机方向初判」不参与相关性判定 |
| `data/dingtalk.js` + `dingtalk.json` | `__DINGTALK__` | 钉钉会话扫描：客户/BTE 打标、KA 群、活跃群、聊天待办 |
| `data/dingtalk-today.js` + `dingtalk-today.json` | `__DINGTALK_TODAY__` | 钉钉「当日活跃会话」：桥内每 90s 增量扫 `chat message list-all` 聚合当日客户群聊与客户/BTE 私聊（`scripts/lib/live/today.js` + `tools/fetch/dingtalk_today.js`，`OW_TODAY_SCAN=off` 关停）；只含会话元数据不含正文，去重消息 ID 留在 `dingtalk-today.state.json`；会话名点击经 `dingtalk://` 深链在钉钉客户端打开该会话 |
| `data/dingtalk-todos.js` + `dingtalk-todos.json` | `__DINGTALK_TODOS__` | 钉钉事件流实时待办候选（桥内事件宿主 + 消费者；需 dws ≥1.0.62 的 `event +listen-im` 命令面，否则宿主标 fatal 停机、区块为空） |
| `data/todo.js` + `todo.json` + `todo-devata.json` | `__TODO__` | 待办汇总清单（`todo.html`）：钉钉 @我 / 聊天任务 / 待回复候选 / 钉钉待办 / Devata 审批与任务按逾期·今天·明天·本周·更晚分组，日历视图叠加钉钉日程；Devata 登录态失效时保留上次结果并标注。完成 / 忽略 / 放回写本机 `~/.open-workbench/todo-state.json`（0600、仓库外），「待回复」来源写回与驾驶舱同一份 triage 结论 |
| `data/feishu.json`（示例 `feishu.json.example`） | — | 飞书待办只读快照：用户自行导出标准条目或开放平台 Task v2 响应后放入，`refresh --only todo` 合并进待办清单；不联网、不保存 token / Cookie |
| `data/ppl.js` | `__PPL__` | 鲲鹏商务项目 PPL（白名单字段） |
| `data/presales.js` | `__PRESALES__` | QoderWake 端点状态 + Obsidian 元数据 + 钉钉知识库节点 |
| `data/ops.js` | `__OPS__` | 钉群 AI 概要、机会、风险、待办；不含消息原文 |
| `data/team.js` + `team.json` | `__TEAM__` | 团队周报（钉钉日志收件箱「我收到的日志」）：正文按 reportId 缓存于 `tools/inbox/team_cache.json`；协作关系表 roles 归类 SA/BTE/其他；AI 整体判定与成员进展（素材 hash 缓存，内容不变零调用，失败沿用上期并标 stale） |
| `data/customer_ledger.js` + `customer_ledger.json` | `__CUSTOMER_LEDGER__` | 客户台账（钉钉电子表格团队台账 + 成员分表按事项ID 去重）：总览看团队 KPI / 跨人 Action / 客户×责任人矩阵，员工维度逐人给出可解释研判（承诺停滞 vs 待补事实）与 P0–P2 Action；客户名接画像、客户群直达钉钉台账。快照含客户经营信息，配置与数据均不入 git |
| `data/worklog.js` + `worklog.json` | `__WORKLOG__` | 钉钉 AI 表格历史工作按四阶段九环节分类、重复模式与客户覆盖 |
| `data/worklog-status.js` | `__WORKLOG_STATUS__` | AI 表格同步健康旁路；失败时保留上次成功结果 |
| `data/worklog-live.js` + `worklog-live.json` | `__WORKLOG_LIVE__` | 本地工作实时待复核清单：桥内 watcher 自动扫描 Qoder\*/QwenWork\*/Codex 实例会话 + 白名单人工文件变更，AI 初分类；sourceKey 与 collect 同形、对账标注「已入账」；不上推不改写权威台账。无数据则区块隐藏 |
| `data/business-status.js` | `__BUSINESS_SYNC_STATUS__` | 本地 QoderWake 客户/PPL 双写状态；失败保留 AI 表格 last-good |
| `data/cust_files_status.js` | `__CUST_FILES_STATUS__` | 客户文件清单同步健康旁路；失败时沿用上次成功结果 |
| `data/cases.js` + `cases.json` | `__CASES__` | 解决方案案例库：Code 平台（a1）+ OSS 发布的 HTML-PPT 元数据 + `local.dirs` 本机 HTML 挂载（链接相对 `pages/`，不对客），跨源合并、按源 last-good；`videos` 段为本机视频目录挂载（token 代替真实路径，播放走桥 /media/video） |
| `data/casehub.js` + `casehub.json` | `__CASEHUB__` | 案例统一库（四库快照的归一化派生产物，`npm run casehub` 或任次 refresh 末步重建）：把 cases / qwc / case-index / industry 四份快照归一成统一条目（src / kind / publicity 统一口径 / 客户·主体 / 行业 / 形态分面 + `ref` 指回原快照），cases.html `#/hub` 统一视图消费；卡片与详情复用各库视图，条目不复制正文。含客户与案例信息，不入 git |
| `data/ipd.js` + `ipd.json` | `__IPD__` | AI×IPD 认知库（人工策展 `tools/ipd.json` → `npm run ipd` 校验物化）：IPD 整体认知（脉络 / 全链路定位 / 六阶段与双评审 / 概念词典 / 实施案例 / 适用性）+ AI×IPD 切入地图 + 来源索引（ATA 内网 / 外部公开分级，演示模式隐藏内网行），由插件包 `plugins/ipd` 安装后的 ipd.html 消费。含内网索引地址，不入 git |
| `data/maas_insights.js` | `__MAAS_INSIGHTS__` | MaaS 使用客户观测结论（外部产出，本站只消费）：按 severity 进驾驶舱行动队列；`status=unconfigured` 时整类隐藏 |
| `data/crs_reports.js` | `__CRS_REPORTS__` | CRS MaaS 资源报备（百炼 SFM）报备单台账：客户 / 模型 / RPM·TPM 申请值 / 审批与交付状态 / 期望上量，口径＝本人 SA·BTE 跟进客户。原始单据只能由 Qoder 宿主调 `crs_demand_mcp` 产出（本机自持 token 恒 403），经 `--ingest` 裁剪写 inbox `tools/inbox/crs_reports.json` 后由 refresh 归一。报备写入另走「人工确认 → 本机队列 → Qoder 宿主执行」，本站只自动建草稿、不直连 CRS。inbox 缺失即整块隐藏 |
| `data/datamate.js` | `__DATAMATE__` | DataMate 客户维度归因产出（外部产出，本站只消费）：客户 × 产品（Qoder / QoderCN / 千问办公）Agent 数量 + MaaS 收入归因，驾驶舱首屏消费；`status=unconfigured` 时整块隐藏 |
| `data/strategy.js` | `__STRATEGY__` | 战略方向（人工维护，内部会议纪要的个人提炼）：主线 / 支柱 / 范式转变 / 行动项；当前无页面消费方，快照保留备查（stats 关键数字与 plans 阶段计划仅保留在契约中，避免经营数字外泄） |
| `data/demo_alias.js` | `__DEMO_ALIAS__` | 演示模式全站脱敏词典（refresh 末尾由 `scripts/lib/demo_alias.js` 用 `data/` 全量快照 + 本体生效图生成）：`entities` 每项是同一家企业的各种叫法（短名 / 法人全称 / CRM 名 / 派生简称，共用一个别名编号），`projects` 为项目名。各页在 `core.js` 之前引入——页面各自只引自己那份快照，运行时现收会因页面而异（日周报 / 知识库 / 消息中心页快照稀疏 → 漏名）。含真实客户名故不入库；缺失时退回按本页快照现收 |
| `data/wechat_qr.js` | `__SA_WECHAT_QR__` | 微信公众号二维码树（右下角微信图标，悬停展开取景窗）：`url` 填公众号链接（原二维码解码内容），`core.js` 全站统一注入 `assets/components/qr-tree.js`（页面零 script 行），按月份把季节编码进 ICQR Magic Tree（tree.icqr.com）分享参数并 iframe 嵌入，点击树就地 3D⇄2D 摊平为可扫平面码；演示模式整组隐藏。链接由系统设置「公众号」分区维护（桥 GET|PUT /wechat-qr）；缺失或 `url` 为空时不渲染 |
| `data/ledger/YYYY-MM-DD.jsonl` | —（桥内 `GET /freshness` 的 `ledger` 段） | 统一 Trigger 账本（append-only、0600、`OW_LEDGER=off` 关停、HOST_ONLY 永不同步）：只记判定结论与元数据——reply 每轮/每条判定、stale pick/熔断/补刷、today 扫描摘要与通知指纹、crs 状态迁移、observe 干跑 would_act、看门狗结论；正文永不过 redact（`scripts/lib/ledger.js`） |

客户/PPL Phase 1 已由本地“SA数据中枢”Waker 双写到 AI 表格：客户主数据、客户标识映射、FY27 经营快照、商务项目。客户每日同步在工作日 08:12 运行，PPL 在工作日 09:22-20:22 每小时运行；ECS 不触发内部系统。本阶段页面仍读原数据产物，AI 表格作为影子数据层完成对账后再切物化源。

钉钉办公的「当日会话台账 / 与我有关任务清单」同样落到钉钉 AI 表格：`tools/sync/aitable_dttask_sync.js` 以 `data/dingtalk-today.json` 数据产物（与页面同源同级，不新增暴露面）为输入，桥内每 10 分钟幂等上推变化行到「Open Workbench 数据」两张表（`OW_DTTASK=off` 关停；配置在本机 `tools/aitable_dttask.json`，未配置整块跳过）。行键为当日哈希键（`dtconv:<day>:<sha1 前 12 位>` / `dttask:<day>:<dtt-…>`，**无原始 CID、无消息 ID**），本地 `data/dttask.sync-state.json`（0600，不入 git）缓存键↔recordId 与行内容 Hash，diff 无变化则不调远端；写后回读校验收录 recordId。手动运行见上文 `dttask:plan` / `dttask:push`。

历史工作以钉钉 AI 表格为权威源，`tools/sync/aitable_worklog_sync.js` 采用全表扫描 + 本地 Hash 增量处理；配置在本机 `tools/aitable_worklog.json`（不入库），实现细节见 [AI 表格增量同步方案](docs/aitable-worklog-sync-design.md)，全工作台演进见 [全量 AI 表格数据 Hub 方案](docs/aitable-data-hub-design.md)。`tools/inbox/worklog.md` 保留为 Qoder 历史上推源与未配置环境的回退源。`refresh` 的 worklog 组每轮先跑 `tools/fetch/worklog_collect.js` 增量采集本地任务——Qoder / QoderCN 桌面端（state.vscdb localHistory，人发起的交互会话）与 QoderWork / QwenWorkCN 千问办公（agents.db chats，chat_type='task'）按水位扫新、去不可见字符后落 `tools/inbox/worklog-inbox.json`，再由 push 按 `<实例>:<sessionId>` 源记录键幂等上推；新记录规则分类、置信度「待复核」，人工在表格修正并把环节来源改为「人工」后即永不被覆盖。生命周期配置见 `tools/lifecycle.json.example`，钉钉办公关注名单见 `tools/dingtalk_watch.json.example`（BTE 商务经理 / 扫描窗口 / 关键词）。运营群在 `ops.groups` 显式配置（`{ "group": "<钉钉群名>", "cust": "<客户短名>" }`）；AI 能力（OKR 建议 / 群运营概要）默认复用 **QoderCLI**（随 Qoder 安装，免 Key），无 QoderCLI 时才需要百炼 Key——优先读 `OW_LLM_API_KEY`，也可通过 stdin 写入加密凭据库：

```bash
printf '%s' '{"password":"YOUR_API_KEY"}' | node tools/credctl.js set llm-api-key
```

数据文件原子写（`.tmp` → rename），页面永远读到完整文件；`data/*.json` 可被任何 Agent / 脚本直接读取。

## 目录结构

```
pages/                  20 个核心页面入口（双击 pages/index.html file:// 直开；核心页名 ↔ assets/pages/<页名>.js 渲染逻辑一一对应；
  插件页脚本随包放在 plugins/<id>/assets/pages/；showcase/personal-agent 两页含个人数据，gitignore 不入库）
侧栏核心产品域（file:// 直开；域定义在 core.js `MODULES` 单点定义，未就绪能力对应页面与域入口自动隐藏；
  域内页面在 topbar 下以 Tab 条切换，单页域不显示 Tab 条）：
  驾驶舱         index 驾驶舱
  沟通协作       msgcenter 消息中心 / dingtalk 钉钉办公 / wechat 微信办公
  知识资产       ask 工作台问答 / kb 知识库 / ontology 本体管理 / cases 案例库（下设 industry AI×工业软件 / qwc 千问办公，二级 Tab）
插件页（安装后由桥物化的注册表并入左栏；包未安装时页面 404、导航不出现）：
  ipd  AI×IPD 认知库（plugins/ipd，挂入知识资产域）
系统入口（不进侧栏，头像菜单 / ⌘K 可达）：env 环境入口 / datasource 数据源 / health 系统健康 / logs 日志审计
  四页归入隐藏的 system 域，域内以「系统」标签 Tab 切换；setup 接入向导 / profile 个人中心 / settings 系统设置
  仍为独立单页（一次性状态机与配置面板，不需要常驻工作台）
msgcenter.html          消息中心：沟通协作域首 Tab，也可从铃铛脚行「明细管理」进；桥内 inbox 全量筛选/标已读
assets/css/app.css          品牌 token + 公共组件样式
assets/components/core.js          数据加载降级 / 新鲜度徽章 / 导航（域 + 系统 Tab）/ cmdk 面板 / 用户区（SA.user / SA.bridge）/ 能力开关（SA.atomEnabled）/ 工具函数
assets/models/atoms-model.js      原子能力注册表与数据契约（客户 chip / 案例卡 / 消息条目 / 刷新组；浏览器挂 window.OW_ATOMS_MODEL，Node 可 require，浏览器与测试共用）
assets/components/atoms.js        原子能力渲染层（SA.atom.*；能力关闭时降级为纯文本或空态）
assets/models/workflow-model.js  SA 四阶段九环节标准模型（浏览器与 Node 共用）
assets/models/datasource-model.js  数据源注册表：八类取数通道（含管理要点）/ 九刷新组 / 40 个源 / 环境入口目录 envSections（浏览器与 Node 共用）
assets/pages/*.js       各页渲染逻辑（纯函数，无 API 依赖）
assets/components/qr-tree.js       微信公众号二维码树组件（右下角微信图标、悬停展开取景窗，core.js 全站统一注入、页面零 script 行；嵌入 ICQR Magic Tree 服务 tree.icqr.com，点击树就地摊平；读 data/wechat_qr.js，未配置则不渲染；链接经系统设置页或桥 /wechat-qr 维护）
data/                   数据产物（gitignore；*.example 模板入库）
tools/                  数据面：fetch/（Python 抓取器 + sa_cookies.py 统一取 Cookie（多浏览器）+ whoami.py OA 身份）· sync/（AI 表格同步器）· prompts/（AI 提示词素材）· credctl.js（加密凭据库）· wxkey/（微信密钥提取）；中间产物统一落 inbox/（gitignore），本地配置 *.json 不入库、*.example 模板与 schema 入库
config/platforms.example.json  可选：共享会话覆盖的平台清单模板（域 / 用途 / 续期链接；复制为 platforms.json 后才生效，核心默认不登记任何平台）
scripts/refresh.js      刷新编排（替代旧常驻自愈：一次性执行，独立降级）
scripts/bridge.js       本地桥（127.0.0.1）：命令白名单 + 账号 / 个人中心 / 系统设置 / AgentLoop 路由
scripts/mcpkeys.js      MCP 服务 key 管理（add / list / revoke / audit / snippet）
scripts/lib/            config.js（配置解析）· profile.js（用户 profile）· userspace.js（数据归属与切换）· caps.js（能力发现）· logaudit.js（日志审计与异常归因）· live/（桥内实时通道）· kb / notify / report / lifecycle / ontology / ontology-mcp/（功能模块）· ledger.js（统一 Trigger 账本）· admit.js（公共准入闸）· observe.js（observe 干跑模式）· jobs.js + live/jobs.js（长任务队列与资源租约调度）· watchdog.js（进度看门狗）· demo_alias.js（演示模式全站脱敏词典生成）· sls.js / agentloop.js（SLS 签名 / CreateTicket 免登）· wakeproxy.js（ECS 网关反代：Basic Auth 桥侧注入 + WS 透传）· mcpserver/（MCP 服务端：协议 / 工具目录 / key / 审计）
scripts/init.js         example 铺设 + 凭据库初始化
docs/architecture.md    架构与数据契约
docs/branching.md       分支模型与命名规范（master / develop / release.x.y.z / 短命分支与合并方向）
docs/ia-refactor.md     信息架构重构（历史设计稿）：7 产品域 / 系统 Tab 工作台 / 原子能力层（客户经营、复盘目标、数字员工页面已移除，数据侧能力保留）
docs/plugins.md         外置插件包：清单契约 / 安装升级启停卸载 / 页面托管与护栏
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

## AI 能力（本机优先 · 提示词可改 · 技能可复用）

- **待回复建议**（`msgcenter.html` 顶部「待回复」区）：微信 @我未回 / 单聊未回 + 钉钉未回会话汇成一条收件流，
  点开「✦ AI 建议回复」才按需生成可复制的建议（`scripts/lib/reply/`）。**隐私红线**：候选清单只存会话名 / 时间 /
  紧急度，不存消息正文；生成的建议草稿落本机 sqlite（`~/.open-workbench/reply-suggest.db`，0600、仓库外，**只存建议与元数据、不存对话正文**；`node scripts/replyhist.js` 或桥 `GET /reply/history` 可本地读取；桥重启后同会话展开直接回草稿、不重复烧模型）；**只走本机 QoderCLI**（`localOnly`，缺失即硬失败，
  绝不回落云端模型）；发送分渠道——**钉钉**可在页面逐条确认后直接发出（本人身份 + 保留钉钉「AI 角标」+ 会话指纹挡重复，
  发送审计进同库 `send` 表，桥 `GET /reply/sends` 可核对；`OW_REPLY_SEND=off` 或 `config replyAi.send.enabled=false` 关停），
  **微信默认不自动发送**（只给一键复制 + `weixin://`；受控发送通道见下一条，需两个开关都亲手打开）。桥内 worker 每 60s 只聚合候选、零模型调用（`OW_REPLY_AI=off` 关停）。
- **微信分身绑定与接管**（`wechat.html`「AI 分身」页签）：把 QoderWake 的 Waker 绑定到本人的群聊 / 私聊，
  绑定后该会话的建议回复改由 Waker 拟稿（`scripts/lib/waker/`）——Waker 自带会话与技能，**不依赖本机 QoderCLI**；
  页面可停用 / 解绑 / 试拟一条草稿。**默认只出草稿**；每个会话可单独打开「接管」，
  同时开页面上方「允许直接发到微信」（macOS UI 自动化驱动本机微信，`config.wechat.send.enabled` 默认关、需二次确认与辅助功能授权）
  才真发送。接管 worker（`config.wakerAuto.mode` 默认 off，微信同步事件驱动）只回 10 分钟内消息，
  单会话 30s 冷却 / 每小时 ≤20 条、每天 ≤200 条，命中报价 / 承诺 / POC / 合同一律拦截转人工（页面「待处理告警」可处理），
  发送前自动补 AI 披露。**回复明细 · 审计**：每次自动 / 人工回复在本机 `~/.open-workbench/waker.db`（0600）留一行
  （对方问题、最近上下文、AI 原稿、实际发送 / 待发、命中规则与原因、动作时间线、人工对账结论），
  页面可逐条**放行发送 / 重发（幂等 key，新建记录）/ 拦截（保留原稿与原因）/ 标记人工处理 / 记录已发未发**；
  明细不上传、不进日志，解绑不删除历史明细，接口不回传消息哈希。不读取 QoderWake 凭据，首次绑定不回灌历史消息。
- **微信接入向导**（`wechat.html`「接入微信」页签）：自动定位本机微信客户端 / 数据容器 / 账号目录，
  页面内跑完密钥六步（体检 / 备份重签 / 采集 / 校验 / 解密 / 还原，风险步骤二次确认），再按 `config.qoderwake.downloadUrl`
  引导安装 QoderWake；密钥与解密库只在 `~/.open-workbench/wx/`（0600），不入仓库、不联网。
- **回复工作流**（`reply-workflow.html`，消息中心统计条「⚙ 回复工作流」或设置页「待回复与上下文」进入）：按对话分类走不同回复流程。
  出厂三分类 `product_qa` 产品答疑 / `tech_support` 客户技术求助 / `other` 兜底（内置不可删，可停用/恢复默认）；每类可配专属提示词要求、
  语气、字数、关键词、上下文逐类覆盖（KB 检索 / @找人 强制开或关）与生成引擎。分类判定 = 关键词规则预筛（零成本）+ 拿不准的批量送
  本机 QoderCLI（`scripts/lib/reply/workflow.js`，挂在待回复 worker 的轮询里 `maxPerRound` 限流，结论按会话指纹缓存在
  `~/.open-workbench/reply-suggest.db` 的 `wflow` 表，对话推进即重判；模型只能从清单里选类，绝不自创）。**隐私红线**：分类只落
  「命中哪类 / 来源 / 置信度 / 一句话依据」，不存对话正文；判定与历史归纳只走本机 QoderCLI，引擎缺失即旁路（分类是增强不是闸门）。
  建议正文默认仍走本机，**逐类显式开云是唯一例外**——某类选 DashScope 须页面二次确认（`cloudAck` 落配置留痕），未确认静默回落本机；
  云端生成不落盘、不进日志。基于历史总结新分类 = `reply-workflow` 页「AI 归纳新分类」扫近期未分类线程出提案（pending），人工采纳才进
  生效清单（采纳物化的类出厂本机引擎）。配置存 `~/.open-workbench/reply-workflows.json`（0600）；`OW_REPLY_WFLOW=off` 或
  `config replyAi.wflow.mode=off` 关停分类轮询。消息中心候选卡带分类标签（含「云端」出机标记）。
- **今日任务**（`index.html` 驾驶舱右栏「今日任务」Tab）：待回复太多、逐条看不过来，故把候选识别成任务项——
  规则层只砍**确定**的（内部群 / 同事单聊 / 机器人播报 / 已判寒暄），余下按批送本机 QoderCLI 判桶
  （`scripts/lib/reply/triage.js`）：`nobody` 客户问题我方无人跟进（附建议接手人）/ `me` 需我介入 /
  `handled` 他人已支持 / `none` 无需任务 / `internal` 内部沟通，驾驶舱只摊前两桶，点卡片深链到消息中心那条候选。
  **同一条隐私红线**：判定**结论**（桶 / 标题 / 理由 / 接手人）落 `~/.open-workbench/reply-suggest.db` 的 `triage` 表
  （0600、仓库外），**不存对话正文、不进 `data/` 快照**；只走本机 QoderCLI，引擎缺失即整块隐藏（未配置即隐藏），
  绝不回落云端；接手人只能从本体派生的「可指派」名单里原样照抄，模型编的名字一律丢弃。
  按会话指纹缓存——对话没推进就不重判，稳态下大多数轮次零模型调用。桥内 worker 每 15min 一轮
  （`OW_TRIAGE=off` 或 `config replyAi.triage.mode=off` 关停）；读出面 `GET /reply/tasks`，手动触发 `POST /reply/tasks/run`，
  状态位 `POST /reply/tasks/state`（done / ignored / todo；完成与忽略会同步压掉消息中心那条候选，隔天新指纹重新判）。
- **待办清单**（`todo.html`，驾驶舱域）：钉钉 @我 / 聊天任务 / 待回复候选 / 钉钉待办 / Devata 审批与任务汇成一条清单，
  按逾期 / 今天 / 明天 / 本周 / 更晚分组；日历视图把有截止时间的事项与钉钉日程叠在同一张月历上（可翻月、点日看明细）。
  完成 / 忽略 / 放回写本机 `~/.open-workbench/todo-state.json`（0600、仓库外）；「待回复」来源的状态写回 triage 表，与驾驶舱 /
  消息中心同一口径。桥在线 `GET /todo` 现场聚合（离线读 `data/todo.js` 快照、只读），`POST /todo/state` 写状态位；
  `npm run refresh -- --only todo` 产出 `data/todo.js`（Devata 登录态失效时降级并保留上次结果）。
- **内置提示词管理**（`settings.html` →「AI 提示词」）：8 条内置提示词（OKR 教练 / 群运营概要 / 知识库问答 /
  PPL 核对 / 工作分类 / 钉钉任务标题 / 建议回复 / 任务识别）集中在 `scripts/lib/prompts.js`，页面可改可恢复默认；
  覆盖层存 `~/.open-workbench/config.json` 的 `prompts` 段，写回带 baseHash 冲突检查 + 备份 + 回读校验。
- **本地技能扫描**（`health.html` →「本地技能」Tab）：按 MCP 同款四维分类呈现本机技能（来源 / 生效性 / 状态 /
  可复用性），含断链检测；只读扫描，绝不调用 enable/disable。
- **技能复用通道**（默认关）：`config.ai.skillReuse=true` + 白名单后才把 QoderCLI 的 `--tools ''` 放宽为
  `--tools Skill`，仅多 Skill 一个工具，Bash/Read/Write 仍全禁。

## 常用命令

```bash
npm run refresh       # 手动补刷数据（全量 / --only data|okr|cust|custfiles|leads|ainews|ppl|presales|ops|dingtalk|worklog）
npm run okr-ai        # OKR AI 辅助建议 → data/okr_suggest.js（页面「采纳」进编辑层；需 LLM Key）
npm run okr-sync      # OKR 编辑回写 CRD：dry-run 差异 → 人工确认 → PUT → 重拉数据
npm run bridge        # 本地触发桥（可选）：启动后页面可直接触发刷新 / AI 建议 / 同步 CRD
npm run sbom          # 生成 CycloneDX SBOM → dist/open-workbench-sbom.cdx.json（零依赖校验）
npm run agent:install # 装 launchd 常驻桥（数据自动维护的前提；卸载用 agent:uninstall）
npm run init          # 初始化（--reset 接手他人仓库时重置个人数据）
node tools/credctl.js list   # 查看加密凭据条目（仅名称，不显示密码）
npx oxlint assets scripts    # 按需 lint（零依赖，无需安装）
```

**OKR 回写闭环**：本机编辑产物落 `data/okr_edits.json` → `npm run okr-sync` 逐项过目（CRD 当前值 / 冲突项单独确认）→
回写 CRD → 自动重拉数据。AI 建议同理：`npm run okr-ai` 只产建议快照，人工确认后才进入回写。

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
