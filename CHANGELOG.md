# 更新日志

记录 Open Workbench 的版本变更。新条目由 `npm run release:prepare -- <patch|minor|major|x.y.z>` 生成，
每版固定三段：发布概览 / 用户可见更新 / 开发者与治理更新；发布正文由 `npm run release:notes` 从本文件抽取。

## [Unreleased]

### 发布概览

- 修复双主题叠加：把 `app.css` 末尾未加作用域的深色层迁入 `assets/css/theme-dark.css`，每条规则收敛到 `html[data-theme="dark"]`；浅色恢复为唯一默认主题。
- 驾驶舱新增「注意力」：把日报指标负向变化、商机节点临期 / 超期、逾期待办、群 @ 未回、目标风险与取数通道故障收成 SMART 卡。
- 左侧图标轨收起后新增左缘「展开」把手，鼠标可直接恢复；问题反馈升级为 Qoder 式单框表单，桌面端自动截图并生成反馈 ID 贯穿 issue 正文与本机日志，同时修掉弹窗打开的偏移遮挡。

### 用户可见更新

- 导航重构：驾驶舱 / 沟通协作 / 知识资产 / 案例库 / 本体管理改为插件包形态（默认安装），插件中心可按域关闭 / 卸载 / 重装，并按页控制显示。
- 移除环境入口与数据源页（含头像菜单、⌘K、设置页入口）；取数依赖与刷新回归各业务页。
- 右上角收敛为个人头像菜单（个人中心 / 消息中心 / 小橙 / 问题反馈 / 插件中心 / 系统健康，接入向导条件显示）；系统设置与关于迁到左下角图标轨。
- 右上角动作改为图标态（演示模式 / 消息 / 主题 / 语言 / 小橙 / 问题反馈）：悬浮或键盘聚焦才出名称气泡，顶栏更紧凑；未读红点保留，铃铛前冗余状态点去掉。
- 系统设置只保留通用能力（外观 / 技能与 MCP / 本地桥 / 可执行文件 / 浏览器 / 公众号与品牌 / 问题反馈 / 版本与升级 / 关于），改为左栏分区 + 右侧内容的 AutoWonder 式布局；知识库接入回到知识库页，回复上下文与判定迁到回复工作流页。
- 个人中心默认不再展示人设上下文、OA 会话凭据与偏好。
- 修复浅色主题下白字白底 / 浅底深块（侧栏标题、页签选中态、分段控件、价值头、表格首列等）：深色规则不再泄漏到浅色页面。
- 设置页新增「外观」：自动（跟随系统）/ 浅色 / 深色三态即时切换，偏好只存本机（`sa.theme`），默认浅色；`file://` 直开可用，本地存储不可用时仅当前页生效。
- 演示模式强制深色，退出后恢复用户上次选择；`?demo=1` 首屏即深色。
- 场景价值头改为可开关的原子能力（设置页「能力与页面」），默认关闭，开启后全站 12 页出现；旧快照也不显示。
- 全站字体统一 sans，取消价值头宋体标题。
- 驾驶舱右栏新增「注意力」：把日报指标负向变化、商机节点临期 / 超期、逾期待办、群 @ 未回、目标风险与
  取数通道故障收成 SMART 五要素卡（具体 / 可衡量 / 可达成 / 相关 / 时限），按紧迫 × 影响 × 可执行排序并给出
  理由；首屏 5 项、其余展开，缺目标基线时显式标注；点卡可下钻，完成 / 忽略本机留痕且可撤销，数据源缺失整块隐藏。
- 收起左侧导航（`⌘\`）后，主区左缘浮出「›」把手，点一下即可展开；仍可点 logo 或 `⌘K` →「显示导航栏」恢复。
- 问题反馈改版（对齐 Qoder）：问题 / 建议切换 + 单输入框（首行即 issue 标题）+ 截图区（最多 3 张）+ 联系邮箱；
  桌面端打开弹窗前自动截当前页，浏览器端可粘贴 / 拖拽 / 选择文件补图。
- 提交后展示反馈 ID（`FB-YYYYMMDD-XXXX`，可一键复制）：ID 写进 issue / 工作项正文和本机
  `~/.open-workbench/logs/feedback.jsonl`，设置 → 日志审计按 ID 即可追溯对应日志与截图。
- 插件中心新增「DSH 插件」区：列出 DeepSeek Harness 各 profile 的插件装配与开关状态，启停写回 DSH 的 patch，
  支持按包安装 / 卸载（转调 `dsh plugin --profile`）与一键打开 DSH 界面。只读写 DSH 配置，不执行插件代码；
  DSH 桌面端托管的 profile 只展示报错与依赖，不提供写入。
- 修复反馈弹窗打开时整体左上偏移、底部按钮被挤出视口：入场动画改为只位移 + 缩放，不再复用 50/50 居中位移。

### 开发者与治理更新

- 新增 `pages/plugins.html` + `assets/pages/plugins.js`（三层插件中心）；`PAGES` / `MODULES` 与 `_caps.js` 的 `modules` 段联动导航可见性；`test/nav_modules.test.js` 等契约随新 IA 更新。
- 新增 `assets/css/theme-dark.css`（唯一深色层）与 `assets/components/theme-boot.js`（head 内同步，避免闪屏）；`core.js` 导出 `SA.theme` 薄封装，`renderSceneValue()` 增加原子闸门，`demo-mode.js` 进入/退出同步主题。
- `scripts/lib/caps.js` 支持原子 `defaultMode:'off'`；新增 `test/theme.test.js`，`test/atoms.test.js` 补默认关闭断言。
- 与双浮层导航（60660）对齐：`glass.css` 只保留浅色玻璃与 rail/panel 布局，`theme-dark.css` 仅换材质与色彩、不再携带旧栅格侧栏规则；浅色下 rail 补回 `--gl-*` 定位令牌。
- `desktop/preload.js` 暴露 `window.owDesktop.capture()`（IPC `ow:capture`：`capturePage` → 1280 宽、JPEG 72），
  `contextIsolation` / `sandbox` / 禁用 Node 集成保持不变；`desktop/package.json` 打包文件补 `preload.js`。
- `POST /feedback` 请求体上限单独放宽到 12MB；`scripts/lib/feedback.js` 新增 `makeRef` / `saveShots` / `logFeedback`：
  截图落 `~/.open-workbench/feedback/`（0600，目录 0700），审计日志追加 `logs/feedback.jsonl`（0600）。
- 测试：`test/feedback.test.js` 覆盖 panel-pop 入场、反馈 ID 格式、截图白名单与落盘 / 日志；`test/nav_rail.test.js` 覆盖 `.side-restore` 把手与深浅主题样式。
- 新增 `scripts/lib/dshplugins`（DSH 管理面）：`dsh --dump-config` 解析合成行、行级 `disabled` 写入 profile / 全局
  `cordis.patch.yml`（保留注释与插件配置行，写前备份到 `~/.open-workbench/dsh-backups`）、`dsh plugin add|remove`
  转调与 `open` 打开应用；桥新增 `GET /dsh` 与 `POST /dsh/{toggle,install,uninstall,open}`（写操作走 `locked`），
  配置新增 `bins.dsh` / `dsh.home` / `dsh.uiUrl`（`uiUrl` 只接受回环地址）；`test/dsh_plugins.test.js` 用假 `dsh`
  覆盖发现、启停、拒绝清单、安装卸载参数与页面接线。

## [0.1.0] - 2026-11-28

### 发布概览

- P0 基线加固：把「干净 clone 即可自证」补齐——CI 门禁、数据契约与内置只读演示。
- P1/P2 起步：运维指标、插件只读数据面、无障碍冒烟，以及社区与供应链文件。

### 用户可见更新

- 全站视觉换肤「液态玻璃 · 深空极光」：深蓝夜空底 + 青 / 紫 / 暖橙极光铺底，侧栏与顶栏改成悬浮玻璃板，
  卡片改为半透明玻璃材质（顶部镜面高光 + 1px 亮边 + 大半径柔影）；品牌橙保留为主操作色，语义色整体提亮。
  域名导航去掉整条浅色横带、与页内 Tab 一起改成悬浮胶囊分段控件，三层导航同层化；信息结构与交互不变。
  浅色页面、个人中心、待办 / 知识库 / 小橙等页面级样式同步收敛到同一套令牌。
  深色「深空极光」令牌固定在 `glass.css` 末尾（浅色之后）加载，浅色页面不再在深色底上叠白卡。
- 左侧导航改成「图标轨 + 悬浮面板」双浮层：常驻 56px 图标轨，悬浮 / 点按域图标展开 220px 页面面板
  （点击固定、Esc 关闭、方向键导航、当前页高亮并滚入视野），正文全宽通栏；`⌘\` 与 ⌘K「隐藏/显示导航栏」
  收起整条轨，点 logo 或 ⌘\ 恢复并回驾驶舱。900px 以下仍是抽屉；禁用脚本时每页有静态全站链接清单兜底。
- 顶栏右上角常驻「插件市场」入口：任意页面一键直达设置页市场分栏（移动端只留图标）。
- 通用化文案：沟通协作、知识资产、系统页与数据源分组统一为中性口径（项目 / 目标 / 线索 / 工作记录等），
  **导航层已中性化，数据与页面内部待治理**（战役、拓新、台账、商机、OKR、PPL 等组织内业务术语在数据注册表、
  页面内部与插件中仍有残留）；案例库「AI×工业软件」更名为「行业专题」。审计与处置清单见
  [非通用内置能力治理清单](docs/genericization-governance.md)。
- 左侧导航调整：「本体管理」「案例库」提为一级入口（案例库单页域，进入后由库切换器在统一库 /
  行业专题 / 产品案例 / 案例索引之间切换）；「知识资产」保留工作台问答与知识库。
- 移除数字员工、汇报复盘、目标战略、客户经营四个专题域及其插件包（`agentops` / `sales` / `growth`）：
  核心左栏只保留驾驶舱 / 沟通协作 / 知识资产与系统入口，组织方法论插件不随默认仓库分发；
  后端数据能力（OKR 同步 / 资源报备 / 日报 / 台账 / 团队周报等）与 MCP 工具面保留，对应页面与导航入口删除。
- `npm run demo`（或 `open-workbench demo`）：内置合成数据的只读演示，不写 `data/`、不连本地桥、不读取 `~/.open-workbench/`；
  5 分钟走完驾驶舱 / 待办 / 案例库 / 钉钉 / 系统健康，页面标注「演示数据」。
- 演示模式与只读演示叠加时不再探测 8765–8769 或阻塞登录校验，首屏直接渲染。
- 身份 Provider：个人中心新增「身份类型（自动 / OA / 通用 SSO）」、身份接口与头像模板；通用客户不再依赖
  阿里 OA 地址与头像服务，`generic` 模式直接请求自有 SSO 或身份 JSON 接口。
- 首启去组织化：核心默认零内网域、零组织平台、零组织身份——入口与环境矩阵默认空（模板见
  `config/entries.example.json` / `config/env.example.json`），身份默认 `generic`（无 OA 地址、无头像模板、无 Cookie 域）；
  `config/platforms.json` 改为可选登记（模板 `config/platforms.example.json`，未登记不判活）。
  旧配置里显式填写的 OA 链接原值保留，读时按其推导会话域（host + eTLD+1，含 `com.cn` 等多级公共后缀），不把内网默认写回文件；
  需要组织入口 / 平台时，把示例数组内容并入 `~/.open-workbench/config.json` 的 `entries`（入口分组）/ `envSections`（平台矩阵）字段，
  `config/platforms.example.json` 复制为 `config/platforms.json` 后生效。
- 接入向导新增「数据接入」步骤：先盘点 `data/` 下待办 / IM / 连接器 / 钉钉快照是否就位，给出
  `npm run demo`、`refresh --only todo`、`connect` 与飞书导入的一行命令；Cookie 与 CLI 步骤标注为可选，
  通用客户不再需要内网平台也能先看到数据。
- 飞书待办只读接入：放入 `data/feishu.json`（标准条目或开放平台 Task v2 响应）后，待办清单增加
  「飞书待办」来源与筛选；IM 适配器契约在 `scripts/lib/im`，新增 IM 只需注册适配器与快照文件。
  `data/feishu.json` 按个人配置归档：切换登录用户时随其他导入数据一起归档 / 移除。
- MCP 任务面：新增 `task` scope 与 4 个工具（`sa_task_submit/get/cancel/list`），外部 Agent 可提交 /
  查询 / 取消 `reply.triage.run`、`crs.scan`、`report.weekly` 三类长任务；同 kind + ref 去重、
  资源由类型推导，本机任务不外露，其余写操作仍不开放。
- Router-Worker v0：新增确定性路由库（`scripts/lib/router`）与只读工具 `sa_router_plan`，
  按任务描述匹配三类白名单 Worker；`router.off` 可关闭单个 Worker，规划不执行、不回显正文。
- 统一数据目录 v0：新增 `scripts/lib/collections` 与 `sa_collections`，把核心快照、CSV / JSON
  连接器、IM 待办与已启用插件声明的数据集（经 `/plugin-data` 读取）收进一张清单
  （文件 / 行数 / 是否就位，不含行内容），外部 Agent 可先发现再读取。
- 统一数据目录 v1：清单带 `version: 1`；core 条目透出 `schema` 契约路径；plugin 条目透出
  安装时的签名来源（`signed` / `trusted` / `keyId` / `publisher` / `installedAt`），与插件信任链对齐。
  接入向导「数据接入」叠加同一目录盘点（`GET /collections`），连接器与已启用插件的数据集自动出现。
- 知识库新增「本地文件夹」源：任意目录的 Markdown / 纯文本只读接入，支持子目录过滤；不依赖 Obsidian，
  未装任何知识库产品的客户也能在设置页一处接入并参与统一检索。
- 保存知识库配置后自动重估页面可见性（`data/_caps.js`），新增来源后左侧「知识库」入口即时出现，
  不再需要手动 `npm run doctor` 或重启桥。
- 团队空间 v1（只读）：`npm run share -- passwd|acl|serve --users <users.json>` 在只读快照上加账号登录、
  按文件 ACL 与登录限流（scrypt 口令、HttpOnly 会话、同源校验）；令牌仍可作管理员应急入口。
- 界面语言（壳与导航）：`?lang=en-US` 或头像菜单切换英文，产品域名 / 页面标题 / 导航 Tab / 命令面板
  使用 `assets/i18n.js` 词典并记住偏好；缺词回落中文，页面正文暂为中文（见 [i18n](docs/i18n.md)）。
- 微信页新增「分身绑定」：把 QoderWake 的 Waker 绑到指定群聊 / 单聊，绑定后该会话的「AI 建议回复」
  改由 Waker 拟稿，不再依赖本机 QoderCLI；可停用 / 解绑 / 试拟草稿并一键复制。**P0 只出草稿**，
  微信仍无发送通道；消息中心卡片标出「Waker」并在仅有 Waker 时仍显示待回复区。
- 问题反馈入口：顶栏按钮、头像菜单与 ⌘K 都能打开反馈弹窗，提交后按设置页配置写入 GitHub Issues 或
  云效工作项（问题 → 缺陷、建议 → 需求）；远端写失败自动暂存 `~/.open-workbench/feedback.jsonl`，
  并给出 GitHub 预填 issue 链接，反馈不会丢。设置页新增「问题反馈」分栏配置通道与仓库。
- 会话与 Cookie 接入收敛为「自动扫描 → 自动适配 → 人工切换 → 候选清单」：系统健康页自动扫描本机
  Chrome / Chromium / Edge / Brave / Vivaldi 各 profile（含工作台专用浏览器）与 Safari 的 Cookie 库，
  **只取域名与条数，不解密不落值**；命中的域名按父域自动映射到已登记平台与覆盖能力，命中多个平台时标
  「需确认」由人工在下拉里选定；未登记域用无凭据 GET 判重定向，跳登录页即标「候选可桥接」。
  矩阵改为「平台 · 来源（浏览器/profile）· 登录态 · 覆盖能力 · 最近检测 · 操作」，右上新增来源下拉
  统一切换（切换后自动复检），「操作」列可逐平台续期或停用；来源被系统权限拒绝、清单超过 50 个域截断、
  一个来源都没发现时，分别给出可读说明、截断提示与本地桥连接入口。

### 开发者与治理更新

- Cookie 多来源扫描契约：`tools/fetch/chrome_cookies.py` 新增 `scan_cookie_sources()` 与 Safari
  `Cookies.binarycookies` 域名计数解析（复制库后 `GROUP BY host_key`，不派生密钥、不读加密列）；
  `gen_sysstatus.py` 的 cookie 段新增 `scan.sources / scan.cap / scan.totalHosts / scan.truncated`
  与 platform 的 `source` 引用，候选域按最长后缀映射平台并标 `ambiguous`，无凭据判活受
  `SCAN_LIVE_MAX` / `SCAN_LIVE_BUDGET` 约束；均为 cookie 子段内字段，快照顶层键与 `counts` 不变。

- CI 四道门禁：三平台 × Node 22/24 全量测试、oxlint 0 error、数据契约（examples）、行覆盖率 ≥70%；另加 SBOM 冒烟。
- 数据契约：`scripts/lib/datasets.js` 登记 10 个高频数据集（快照 / 全局变量 / 分组 / schema / 页面），
  `schemas/datasets/*.schema.json` 与 `npm run validate:data` 在测试与 CI 中校验模板与真实快照。
- 补齐 `data/todo.js` / `todo.json` 模板并纳入用户空间切换清单，避免跨账号快照串用。
- 新增 `scripts/demo.js` + `scripts/lib/demo-snapshot.js` 及其测试；`demo` 加入统一 CLI。
- 桥新增 `GET /metrics`：聚合 uptime / busy / 数据补刷 / 任务队列计数，无路径与凭据，需桥请求头。
- 桥新增 `GET /feedback`（通道就绪度，token 只回 `hasToken`）与 `POST /feedback`（GitHub REST / 云效 a1 CLI，
  远端失败落本地 JSONL）；`config.feedback` 白名单在 `scripts/lib/config.js`，提交单飞 + 15s 冷却，
  token 只在提交时读取、不进日志与错误消息。
- 插件 Extension API v1：清单 `data[]` 声明只读数据集，`/plugin-data/<id>/<name>` 仅暴露已声明文件
  （扩展名白名单、≤1MB、安装/启停即时生效；未声明一律 404）。
- 无障碍静态冒烟 `test/a11y.test.js`：lang / viewport、唯一 id、label 落点、控件与按钮名称、图片 alt、新窗口 rel。
- 运行时无障碍冒烟 `npm run a11y:runtime -- --all`：用本机 Chrome/Chromium DevTools 协议扫描真实 DOM
  （重复 id、控件名称、图片 alt、iframe title、lang/title/h1、新窗口 rel），零依赖、无浏览器时整条命令跳过；
  顺带补齐 17 处动态搜索框与文件选择框的 `aria-label`。
- CSP 收紧：34 个静态壳统一 `Content-Security-Policy` meta（禁远程脚本 / object / 外链 base / 表单外发，
  连接仅放行本机桥；iframe 与媒体仍可走 https），`test/csp.test.js` 作为回归门禁。
- 桥路由表拆分：只读运维组 `GET /metrics`、`/health/state`、`/logs/audit` 移到 `scripts/lib/routes/ops.js`，
  依赖由桥注入，行为不变；新增 `test/routes_ops.test.js` 直接验证响应形状。运维组再增 `GET /collections`，
  与 MCP `sa_collections` 同源（kind / present 过滤），接入向导与数据源页共用。
- MCP 任务面审批令牌：`config.tasks.confirmKinds` 命中的任务须附 `approval`；
  `scripts/lib/approvals.js` + `node scripts/approvals.js issue|list|revoke` 提供一次性令牌
  （默认 10 分钟、单次消费、按 kind/ref/by 绑定，账本 `~/.open-workbench/approvals.json` 0600）。
- 通用 CSV/JSON 连接器：`npm run connect -- add|run|list|remove` 把本机 CSV/TSV/JSON 物化为
  `data/conn_*` 只读快照；字段 `--redact` / `--drop`、大小与行列上限、覆盖 marker 保护、登记文件 0600，
  见 [连接器](docs/connectors.md)。
- 只读分享：`npm run share -- export` 导出只读快照（默认合成数据，`--with-data --yes` 才复制本机数据），
  `serve` 用令牌提供仅 GET/HEAD 的静态访问；清单记录 mode 与每文件 sha256，路径护栏拒绝穿越与点文件，
  见 [只读分享](docs/share.md)。
- 社区与治理：ISSUE/PR 模板、行为准则、治理规则、[路线图](docs/roadmap.md)、OpenSSF Scorecard 工作流。
- 供应链：`npm run sbom` 生成 CycloneDX 1.5（零运行时依赖时组件为空，出现依赖即失败）。
- 桌面签名 / 公证接线：`scripts/desktop.js build` 按 `CSC_LINK` / `CSC_KEY_PASSWORD` / `APPLE_ID` /
  `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID` 自动启用（macOS 加 `notarize` + `hardenedRuntime`）；
  GitHub Secrets 齐备即生效，缺失时保持未签名产物并在构建日志说明原因。
- 团队空间实现：`scripts/lib/team.js`（口令哈希、配置校验、ACL 匹配）接入 `share.createServer`，
  `test/team_access.test.js` 覆盖登录/越权/登出/限流与配置校验；默认令牌模式行为不变。
- 插件市场 CLI：`npm run plugins -- list/validate/install/enable/disable/uninstall`，与设置页共用安装器
  （摘要幂等、改动保护、`minCore`、回收目录）；支持 `--json`、`--dry-run` 与 `--home`/`--root` 覆盖。
- 插件包签名与信任库：`plugins keygen/sign/verify/trust` 与安装门禁。ed25519 清单签名 + 包摘要
  （覆盖除 `plugin.json` 外的整包文件）；信任库 `~/.open-workbench/plugins/trust.json`、私钥默认
  `~/.open-workbench/plugins/keys/`（均 0600）。`trust require on` 或 `install --require-signature`
  强制签名；签名无效、摘要不符、密钥未受信任一律拒绝安装，`GET /plugins` 透出 `signed/trusted/verifyError`。
- Waker 微信接入（P0）：`scripts/lib/waker/`（CLI 薄适配 + 绑定库 + 服务）与桥 `/waker/*` 路由
  （status / wakers / conversations / bindings[+toggle·remove] / drafts / runs）；绑定库
  `~/.open-workbench/waker.db`（0600）只存会话 ID、Waker、游标与问答复元数据（消息哈希，不存正文），
  草稿正文只驻桥进程内存；`reply/suggest` 对绑定会话改走 Waker 且不要求 QoderCLI，
  `waker_error` 不回退本机模型。测试 `test/waker_{store,client,service,reply}.test.js`。
- 死代码清理：删除无消费方的 PDF 文本抽取链（`assets/components/pdf-text.js`、`assets/models/pdf-text-model.js`
  及其测试）与随仓库冻结的 `assets/vendor/pdfjs/`（约 1.45MB）；同步移除 `THIRD_PARTY.md` / `README.md`
  中的 PDF.js 条目，桌面 payload 与核心包随之缩小，`file://` 与全站功能不受影响。

## [2.0.0] - 2026-11-25

### 发布概览

- 开源发行基线：零依赖静态多页站 + 本地常驻桥，平台内升级、跨平台适配与 Skill 分发齐备。

### 用户可见更新

- 28 个页面覆盖驾驶舱 / 客户经营 / 沟通协作 / 汇报复盘 / 知识资产 / 目标战略 / 数字员工七个域。
- OA 登录更省事：个人中心「从浏览器识别」按本机历史与 Cookie 域名自动填入 OA 链接（首次打开自动试一次）；未登录不再跳转，功能页按快照只读，右下角提示登录。识别被系统权限拦截时会直接给出「完全磁盘访问权限」设置入口。
- 工作台浏览器：把日常 Chrome 锁数据目录 / 免权限诉求收成一步——「打开工作台浏览器」拉起独立数据目录的 Chrome，在里面登录一次 OA 即可自动登录；识别也会回落到这个窗口（免完全磁盘访问权限、不动日常浏览器配置）。
- 本地服务探活自愈：页面打开时服务未起，之后服务恢复会自动重连（无需刷新）；登录失败会带出具体原因（请求超时 / 旧实例等）。
- OA 链接填 SSO 跳板（如 `login.example.com`）也能登录：校验身份时自动改用 CRD 身份接口，且先认身份再判登录页，不再误报「HTTP 404 / 登录态失效」。
- 系统设置 → 版本与升级：HTTPS 清单 + sha256（可选 ed25519 签名）校验、升级前备份、失败自动回滚。
- 桌面安装包：macOS dmg/zip（arm64 / x64）、Windows NSIS/便携版、Linux AppImage/deb；内置 Node 与桥，双击即用，
  个人配置与用户空间保留在 `~/.open-workbench/`，页面快照随 payload 存放；安装包层与平台内升级层独立演进。
- Skill 分发：`npm run skill:status|install|update|uninstall` 把工作台技能装进 Agent 技能目录，版本与改动可追踪，改过的文件默认不覆盖，卸载可还原。
- 统一命令行 `open-workbench <serve|bridge|refresh|init|doctor|update|release|skill>`，四端共用同一入口。
- 演示模式、⌘K 跳转、消息中心与日志审计等日常能力。

### 开发者与治理更新

- 多端产物：一次发布从同一 `git HEAD` 产出 full / site / skill / bridge 四份包与 `checksums.txt`，清单支持 `artifacts` 与 `platforms`（os-arch 覆盖，键与 Tauri 同口径）。
- 桌面构建链：`scripts/desktop.js prepare|build|start|verify` 生成安全 payload（排除个人数据与本机配置）并调用 electron-builder；
  CI 三平台并行构建安装包、补传草稿 Release 并按 `desktop-checksums-*.txt` 复核；清单 `desktop[]` 提供下载地址。
- 发布工具链：`release:prepare`（版本 + 结构化 CHANGELOG）→ `release:build`（多端产物 + 清单/签名）→ `release:verify`（sha/size/签名/平台门禁）→ `release:notes`（发布正文）。
- CI 三道门禁：构建并本地校验 → 草稿附件回下载复核 → 通过后才正式发布；tag 与 `package.json` 版本强制一致。
- 升级核心按「平台条目 → full 产物 → 通用 url」选包，旧客户端与旧清单继续可用。
- 全量单元测试（`node --test test/`，macOS / Linux / Windows 三平台 CI，Node 22/24）。
- 安全模型与个人数据边界见 `SECURITY.md`、`docs/architecture.md`。
