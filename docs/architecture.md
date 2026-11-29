# Open Workbench 架构（纯静态快照站）

零依赖、零常驻进程、零构建。数据单向流动：

```
外部源（a1 CLI / Chrome CDP / 鲲鹏 / 企典 / CRD / QoderWake / Obsidian / 钉钉 DWS）
  │
  ▼  手动 `npm run refresh` 或 Qoder schedule 定时触发（scripts/refresh.js，一次性执行）
  │
data/*.js + *.json 快照（原子写：先 .tmp 再 renameSync）
  │
  ▼  <script src="../data/xxx.js"> 全局变量注入（页面入口已归 pages/，资源引用相对上跳一层）
  │
pages/ 静态页（file:// 双击 pages/index.html 直开，零查询零等待）
  │
  ▼  页面只读快照；任何 Agent / 脚本也可直接读 JSON 快照
```

## 页面结构

| 页面 | 职责 | 数据源 |
|---|---|---|
| `index.html` | 驾驶舱（只读，双栏）：左栏 = Agent & MaaS 日报（钉钉 AI 表格「Agent&MaaS日报」快照，按数据日期分区 T+1 更新：KPI 带（合计/MaaS/Agent 日 GAAP+环比、席位结构、双战役客户数）+ 千问办公使用与积分（席位使用率＝当日活跃席位 ÷ 在用席位、分配率、积分消耗与多日趋势）+ 汇总（结论与建议 + 双战役客户表）/ MaaS（客户·模型变化 TOP10 + 新上量放量 + 场景归因卡）/ Agent（产品变化 + 客户 TOP10 + 席位结构卡）三板块 Tab，按表自身「板块」维度组织）；右栏 = 客户机会挖掘（群聊 AI 机会清单：按 S2 轨道筛选、原话证据逐字校验、匹配度排序，模型在 `assets/models/opportunity-model.js`；默认落点，无快照时退回今日任务）+ 今日任务 + 本周重点客户安排（未来 7 天客户日程逐场关联该客户 PPL 商机，在谈阶段优先取 3 条）+ 客户群 @我 + 团队动向。规则在 `assets/models/cockpit-model.js`（`aiterview` / `weekPlan` / `todoFeed`，与本地桥偏好校验、`test/cockpit_model.test.js` 共用），需求见 `docs/archive/cockpit-revamp-spec.md`（§11 为 v1.3） | `__AITABLE_DAILY__`（`npm run refresh -- --only aitable`，可选，日报整块）+ `__DINGTALK__`（`calendarEvents` 周安排；客户群 @我）+ `__OPS__`（战略机会板块，缺失则整块隐藏）+ `__PPL__`（周安排商机关联）+ `__CUST_PROFILES__`（客户名解析）+ `__OKR__` + `__SYS_STATUS__`；未开通的来源整块/整类隐藏 |
| `cases.html` | 解决方案案例库（侧栏，能力 `cases`）：已发布 HTML-PPT / 方案页的元数据盘面——KPI（总数 / 近 30 天更新 / 关联客户 / 可对外分享）、平台 × 可见范围 × 类型 × 客户四维筛选 + 关键词搜索、案例卡（类型 / 渠道徽标 / 客户 chip / 更新时间 / 页数 / 打开 · 复制对外链接 · 详情）、详情抽屉（复用 `#cust-drawer`，`#/case/<id>` 深链：访问渠道逐条链接 + 按需 iframe 预览 + 目录内页面 + 客户跳转）；「对外」链接才给复制入口，POC 类对外材料复制前二次确认；预览被 XFO / CSP / 安全网关拦截或超时（9s）降级为「新窗口打开」；未配置时只显示接入指引。「视频案例」tab（未配置 `videos.dirs` 时整 tab 隐藏）：16:9 门面卡（案例集 chip / 时长 / 大小 / 日期）+ 案例集筛选与搜索，模态播放走桥 `/media/video/<token>`（Range 可拖），桥离线回落同前缀 OSS 直连，OSS 交叉命中的卡片额外给对外分享链接（`#/vid/<id>` 深链）；演示模式不发起任何视频请求，只显示「真实客户素材不外放」占位 | `__CASES__`（含 `videos` 段）+ `OW_CASES` 查询模型 / `__CUST_PROFILES__` 判定客户 chip 是否有画像 |
| `dingtalk.html` | 钉钉办公：会话盘面 KPI / 客户&BTE 相关会话矩阵 / 近期活跃群 / 聊天待办工作项；「关系全景」子 Tab 承载力导向星图（原 env.html Tab2，`#rel` hash 深链直达、首次激活才挂载） | `__DINGTALK__`（客户名单取自 `__CUST_POOL__` 口径的快照内嵌）+ `__RELATIONS__` + `__ONTOLOGY__` + `__PPL__` + `__WORKLOG__` + `__OKR__`（星图层） |
| `env.html` | 环境入口（系统入口，头像菜单 / ⌘K 进入）：一屏不滚的紧凑总控——按 `config.envSections` 分组（核心默认空，模板 `config/env.example.json` 示例五组）＋ 个人分组（`config.entries`，未配置不出现），两列面板（CSS columns，`main` 满高 flex + 内容区仅在窗口过矮时内部滚动）平铺；平台行整行即入口（图标 · 名称 / 健康 / 认证 / 直达 ＋ 描述 · 探活说明，异常状态把修复说明提行标色，完整探活 / 修复口径与链接全文在悬停提示），轻量入口为紧凑链接片；宽高双档媒体查询（高 ≤830px / 宽 ≤1420px 自动收紧一档）保住「一屏完整展示」；状态经 `SA.healthState()` 推断，零现场请求；关系全景星图已迁至 `dingtalk.html#rel`，本页不再设页级 Tab（单内容一屏） | `OW_DATASOURCE.envSections`（核心默认空）＋ `config.envSections`（经 `data/_site.js` 物化） ＋ `__SA_DATA__` + `__SYS_STATUS__` + `__PPL__` + `__PRESALES__` + `__OPS__`（仅供状态列） |
| `datasource.html` | 数据源管理（不进侧栏，头像菜单 / ⌘K 进入）：八类通道管理卡（凭据续期 / 配置位置 / 触发命令 / 护栏）+ 24 个刷新组管理（状态 / 源数 / 终端命令 / 本地桥在线一键 `POST /refresh {group}`、离线降级为终端命令、执行期间互斥；**全站刷新动作的唯一入口**，头部链至设置页「数据刷新」做启用与超时配置）+ 56 个源的取数通道总表（脚本 → 接口 → 快照 → 消费页面 → 状态）+ 数据契约与口径 | `OW_DATASOURCE`（静态注册表，含 channels.mgmt / groups）+ `__SA_DATA__` + `__SYS_STATUS__` + `__PPL__` + `__PRESALES__` + `__OPS__`（后四者仅供「状态」列经 `SA.healthState()` 推断）+ `SA.bridge.ping()` / `SA.refreshMine(group)` |
| `health.html` | 系统健康（不进侧栏，头像菜单 / ⌘K 进入）：只回答「现在还能不能取到数」——**会话与 Cookie 直连**（当前账号与共享 OA 登录态状态：在线取 `/profile` lastCheck 与快照 Cookie 层**谁新用谁**，避免自相矛盾；下接逐平台判活 · 覆盖能力 · 浏览器续期入口）/ CLI 登录态（身份 · 有效期 · 检测方式 · 修复命令；接入管理按用途分组呈现本机扫描结果，人工勾选接入范围后批量落盘，未勾选不检测、失效给可复制修复命令与目标页；个人中心旧「本机授权」只读卡已并入此处）/ MCP 连接器（Qoder 连接器口径卡片：传输徽标 · 状态 · 工具数可展开 · 来源与「未加载」告警 · 重新检测 / 接入生效宿主 / 启停 / 配置片段 · 添加连接器）/ Agent 应用 / 凭据托管清单；快照 `_owner` 与当前用户不一致时提示条。**旧三类之外不再检测**：Chrome CDP、QoderWake daemon、自定义服务探针、案例库已移出本页（状态仍在 `env.html` / `datasource.html` 经 `SA.healthState()` 可查，也不再计入顶栏徽标）。数据源清单在 `datasource.html`，环境入口目录在 `env.html` | `__SA_HEALTH__`（主源）+ `__SA_DATA__` + `__SYS_STATUS__`（兜底）+ `__PPL__` + `__PRESALES__` + `__OPS__` |
| `logs.html` | 日志审计（系统入口，头像菜单 / ⌘K 进入）：把 `~/.open-workbench/logs/` 下的 `bridge.log` / `bridge.err.log` / `actions.jsonl`（及同目录自动发现的 `*.log` / `*.jsonl`，只读末尾 2MB、不轮转不改写）收在一处，回答「有没有出事 / 出在哪 / 为什么」——**异常诊断**（确定性规则签名聚合 + 类别 / 严重度 / 原因 / 建议 / 证据，按严重度与类别筛选、搜索、复制诊断）、**日志流**（级别 / 来源 / 关键词过滤，堆栈展开与单条复制，正文脱敏）、**日志源与上下文**（逐源存在性 / 大小 / 解析行 / 噪声过滤 / 状态；桥进程 / PID 文件 / 近 1 小时重启 / 自动更新熔断 / 刷新锁 / 审计监控自身 / 各组最近刷新）。桥在线 30s 自动刷新，桥离线回退 `data/logaudit.js` 快照；归因不调用模型，日志内容只展示与复制、不执行 | `__SA_LOGAUDIT__` + bridge `GET /logs/audit`（`scripts/lib/logaudit.js`） |
| `profile.html` | 个人中心（不进侧栏，头像菜单 / ⌘K 进入）：登录页 `#login`、个人信息、Cookie 来源（浏览器 profile / 默认浏览器唯一选择入口）、OA 会话凭据 `#cookies`（OA 链接 + 共享 Cookie，同域平台共用一份）、偏好；归属不符横幅保留「用我的身份全部刷新」。旧「我的数据」（按组刷新）已收敛到 `datasource.html` 刷新组、旧「本机授权」收敛到 `health.html` CLI 登录态 | bridge `/auth/*` `/profile*` `/refresh` + 各快照 `_owner` |
| `settings.html` | 系统设置：能力与页面（**域 → 能力两级插件中心**：按产品域分组、域行一键批量设置，域内逐项列页面开关 / 数据能力 / 原子能力，跨域能力单独成组；一次保存提交 `{features, plugins, atoms}`；`#plugins` 旧锚点别名兼容）、外观（自动 / 浅色 / 深色，存本机 `sa.theme`，演示期禁用）、本地桥、可执行文件与路径、浏览器（仅 CDP；默认 Chrome profile 选择已收敛到个人中心）、数据刷新、本地工作 LIVE、知识库接入、用户空间、安全（域白名单 + 权限自检）、公众号、关于 | bridge `/health` `/config` `/users` |

公共层：

- `assets/css/app.css`：结构与导航/chip/card/pill/cmdk 组件样式。
- `assets/css/glass.css`：浅色玻璃材质、壳层（图标轨 / 顶栏 / 弹层）与双浮层导航的 rail/panel 布局；**浅色是默认主题**。
- `assets/css/theme-dark.css`：全站唯一的深色规则来源，每条选择器都以 `html[data-theme="dark"]` 为根（`@media` 内同），浅色下整份文件不生效；玻璃独有组件（对话框 / toast / 命令面板 / 账号菜单）的深色材质也在这里。
- `assets/components/theme-boot.js`：`<head>` 内同步脚本（CSP meta 之后、`app.css` 之前），首次绘制前写好 `<html data-theme>`，三态 `auto|light|dark` 存本机 `localStorage('sa.theme')`，默认固定浅色；存储不可用时降级为仅当前页生效。演示模式（`sa.demo` / `?demo=1`）强制深色，退出按用户选择重算。
- `assets/components/core.js`：快照引用契约（页面 `<head>` 里 `<script src="data/*.js">` 静态引入，加载失败置错误标记走降级）、右上角统一数据新鲜度（`#topFresh` 徽标 + `SA.setFresh(items)` 页面口径 / `FRESH_GROUPS` 自动收录，悬浮经 `#sa-tip` 展开逐源明细）、导航与 cmdk、客户画像抽屉，以及共享 `SA.wakeFrames()` iframe Tab 管理。导航分三层：左侧常驻 56px 图标轨渲染 `MODULES`（5 个可见产品域，另有 hidden 的 `system` 域），悬浮或点按域图标弹出 220px 二级面板（域内页面清单，交互复用 `.umenu`：悬浮 120ms 开 / 移出 250ms 关、点击固定、Esc 关闭、方向键导航、当前页高亮并 `scrollIntoView`），域内页面再由 `initModuleTabs()` 在 topbar 下注入 `.modtabs` 横向 Tab 条；`system` 域的 Tab 条带「系统」标签（环境入口 / 数据源 / 系统健康 / 日志审计四页合并为系统工作台）；`PAGES[].tab:false` 的配置/助手/系统页不进 Tab 条，仅头像菜单 / 二级面板与 ⌘K 可达。可见性由插件层 `pageVisible()` 单点判定，域内页面全隐藏时域入口一并隐藏；原子能力由 `atomState()` / `atomEnabled(id)` 读 `__SA_CAPS__.atoms`，旧快照缺 `atoms` 段时一律视为开启（与接入前行为一致）；`scene-value`（场景价值头）例外：原子声明 `defaultMode:'off'`，快照缺该原子或显式关闭时 `renderSceneValue()` 一律不渲染。
- `assets/models/atoms-model.js` / `assets/components/atoms.js`：**原子能力层**。模型层（UMD，浏览器挂 `window.OW_ATOMS_MODEL`，Node 可 `require`）登记 `cust-profile` / `case-card` / `msg-item` / `refresh-group` / `scene-value`（默认关闭）五个能力的 id、依赖、消费页与数据契约（客户 chip 归一化、案例卡、消息条目与 `dingtalk://` 深链白名单、刷新结果归一）；组件层导出 `SA.atom.*`，先查 `SA.atomEnabled(id)`，关闭时降级为纯文本 / 空态 / 禁用按钮，页面不再各自拼装这些块。
- `SA.wakeFrames(container, {base,tabs,key})`：iframe 首次切换时懒加载，切换后以 `display:none` 保活；端点不可嵌入时降级为“新窗口打开”。供插件页内嵌外部控制台时复用。
- `assets/pages/<page>.js`：各页纯函数渲染，无任何对 `/api` 或实时 polling 的依赖。
- `assets/models/cases-model.js`：案例库 UMD 模型层（浏览器挂 `window.OW_CASES`，Node 侧 `tools/fetch/cases_fetch.js` 与测试共用）：类型推断、HTML 头部元数据提取、跨源合并键、`query/stats/byCustomer/shareUrl` 查询 API。
- `assets/models/workflow-model.js` / `assets/models/datasource-model.js`：UMD 静态模型层（浏览器挂 `window.OW_WORKFLOW` / `window.OW_DATASOURCE`，Node 侧可 `require`，与工具脚本和测试共用一份）。前者是四阶段九环节方法模型与 `pplStageMap`；后者是数据源注册表（八类取数通道含 `mgmt` 管理要点 / 24 个刷新组 / 56 个源 / 33 项能力 / 环境入口目录 `envSections`（核心默认空，平台矩阵由 `config.envSections` 或业务包提供，经 `data/_site.js` 物化后与个人入口分组一并渲染），`datasource.html` 与 `env.html` 的全部内容都出自它。
- 页面偏好沿用 localStorage（键名形如 `sa.<pageId>Tab`），页面级 Tab 深链沿用 `#<tab>` 约定。
  主题偏好 `sa.theme`（`auto|light|dark`）只存本机、不进仓库数据；`SA.theme.get()/set()` 是 `theme-boot.js` 的薄封装。
  个人数据类 key 按用户隔离：`SA.userKey(base)` → `<base>:<工号>`（`sa.okrEdits:<工号>`、`sa.prefs:<工号>`），首次登录迁移旧全局值；界面偏好类保持全局。
- 用户区（core.js 注入，HTML 无需改动）：`.topbar .meta` 末尾头像胶囊 `.ubtn` + 下拉菜单 `.umenu`（悬浮 120ms 开 / 移出 250ms 关、点击固定、Esc 关、方向键导航、ARIA menu）；
  头像三级降级 `avatar`（work.example.com/photo/<工号>.220x220.jpg）→ `avatarAlt`（CRD avatarUrl）→ 花名首字。
  `SA.user() / SA.onUser(fn)` 读身份：首帧用 localStorage `sa.user`，bridge 在线时 `GET /auth/status` 对账（以 bridge 为准）。
  登录守卫（`SA.boot` 内）：只做对账与提示——无 OA 登录数据 / 桥侧已登出时，功能页仍渲染（快照只读），右下角 `#auth-prompt` 引导到 `#login`；仅 `profile.html` 空态校验期间用 `#auth-gate` 遮罩。刷新 / 保存 / 切换归属等写操作仍由 bridge 侧拒绝未登录请求。
- 演示模式（`assets/components/demo-mode.js` 独立模块，防对客演示透出真实经营数据与客户名单）：顶栏 `.meta`「演示模式」按钮（排 `#topHealth` 前）/ 左下角退出徽标 / `Shift+D` 三入口，状态存 localStorage `sa.demo`。模块先于 core.js 加载、求值期即落 `html.demo` 类（首帧无闪帧）；core.js 只保留窄桥接（boot 回调 `DM.init()/DM.ready()`、抽屉 hash 别名、⌘K 不预填、`SA.demo*` 导出转发），缺模块时 no-op 降级。
  两条正交管线，范围都限定 `.wrap / #cust-drawer / #cmdk / #sa-tip / .ntf-panel`，`pageInit` 渲染后同步全量执行，动态内容（live 层 / 抽屉 / ⌘K / 通知面板）由 MutationObserver 兜底，退出时 unwrap 还原纯文本与原属性值：
  - **数值 → 模糊**：`<span data-dnum>` + CSS blur 4.5px；日期 / 时间 / FY27Q2 / MC6 等编号不命中。**真值仍在 DOM，勿交出屏幕控制权。**
  - **客户名 / 项目名 → 替换为别名**（`客户07` / `项目12`）：模糊对名字不够（轮廓与字数可辨认，截图外流即客户名单），故走词典替换且**真名不落 DOM**（原文存闭包 Map，退出还原），可安全截图 / 录屏。词典收集 / 归并 / 派生规则单一来源 `assets/models/demo-model.js`（纯函数，浏览器与 node 生成器共用）：逐快照显式取值（不做通用 `name` 字段遍历——relations / dingtalk / wechat 的 name 是同事真名与群名）；同企业各叫法按 ecid 并查集归并共用编号；地名前缀派生简称；通用词（日报 / 钉钉 / 数据 / ECS…）与 <8 字项目名一律不收。别名编号持久化 `sa.demo.alias`，跨页面稳定。
  - 全站词典 `data/demo_alias.js`：页面各自只引自己那份快照，运行时现收会因页面而异（稀疏页漏名），故 `scripts/lib/demo_alias.js` 在 refresh 末尾（殿后 ontology 组之后）用全量快照 + `ontology_effective.json` 生成统一词典，各页先于 core.js 引入；**缩水保护**——新词典组数跌破现存一半时保留旧文件并告警（`--force` 才覆盖），防半残 refresh 让已盖住的名字重新漏出。名字来自 bridge 响应的页面（本体管理）调 `SA.demoLearn(names)` 补词典。
  - 属性口径：`title / aria-label / placeholder / alt / data-tip` 一趟做完——名称换别名、数值按位打点（`260.47 万元` → `•••.•• 万元`）。抽屉 hash 写别名、路由反解；`data-cust` 等功能属性保持真值。星图标签会被 CSS 截断且随力学模拟重挂，故 `rel-graph.js` / `wechat.js` 用 `SA.demoText()` 在拼串前替换（星图取 `fullName` 而非截断显示名）。
  - 已知盖不住：跨域 iframe（`.cs-prev` 已隐藏）、新开外部页面、表单 value、不可见功能属性、不在任何数据源里的企业名；同事真名 / 花名保持可读（脱敏范围只到客户与项目）。`.lv-dock` / `.qrdock` 隐藏（含内部 URL）。
- `SA.bridge.ping/get/post/put/del`：统一探测 8765–8769、写请求自动带 `X-Open-Workbench: 1`、ping 结果 sessionStorage 缓存 30 秒（离线结论只缓存 3 秒，冷却后自动重探，桥恢复后无需刷新页面）；okr.js 共用。
- 侧栏：双浮层——常驻 56px 图标轨 + 按需悬浮的 220px 二级面板（`#nav-panel` 挂在 `body` 下，避开壳层 `backdrop-filter` 的固定定位包含块）；主内容区通栏、左侧按 `--rail-w` 让位。`body.smin` 的语义是整条图标轨隐藏（正文同步归零 padding），可用 `⌘/Ctrl + \`、⌘K「显示导航栏」或收起后点 logo 的等价入口恢复；logo 可点击/回车回驾驶舱。900px 以下仍为抽屉（`#mbtn` + `body.sideopen` + `#side-mask`），二级面板停用。无 JS 时由 `<head>` 内联脚本先落 `html.ow-js`，未落标记则走 `html:not(.ow-js)` 静态布局 + 每页 `<noscript>` 全站链接清单（`PAGES` 23 条，含案例库库 hash），保证所有入口仍可达。域内页面在 topbar 下以 `.modtabs` 横向切换，窄屏可横向滚动。

### 能力 / 插件 / 原子能力三层开关

```
config.json ── features{} / plugins{} / atoms{}   （auto | on | off，atoms 另支持自动判定）
   │ scripts/lib/caps.js：evaluate() → pagesVisible() → pluginsVisible() → atomsVisible()
   ▼
data/_caps.js  window.__SA_CAPS__ = { caps{}, pages{}, plugins{}, atoms{}, setup?, lastRun? }
   │
   ├─ core.js  pageVisible(id) / pluginState(id) / atomEnabled(id)
   └─ 页面渲染：受控页隐藏、域入口隐藏、原子块降级（纯文本 / 空态 / 禁用）
```

- `caps`：数据与依赖层（bin / module / config / file / cred / session / cap / bridge），`missing[]` 给修复口径。
- `plugins`：产品层页面集合，`core` 恒可见，其余 `auto` 跟随控制能力。
- `atoms`：共享组件层，`deps` 全 ok 才在 `auto` 下启用；显式 `off` 恒关，`on` 强制开启（依赖缺失时组件自行降级）。
- 三个开关都只经 `/config` 落盘、由 `capsdoc` 物化，前端不各自读 config；旧 `_caps.js` 缺段时一律视为开启。

## 账号与凭据模型（单用户 · OA 登录态）

```
页面(file://)  ── localStorage sa.user {empId,nick,realName,avatar,dept,email,source,loginAt}（不含凭据）
   │  SA.bridge（X-Open-Workbench: 1）
   ▼
bridge.js (127.0.0.1:8765-8769) ── /auth（含 /auth/detect） /chrome/profiles?browser= /profile /config /users /refresh
   │  读写 ~/.open-workbench/{active.json, config.json, users/<工号>/profile.json, users/<工号>/snapshots/}
   │  子进程注入 env OW_PROFILE_FILE / OW_USER_ID / CHROME_PROFILE / OW_BROWSER
   ▼
refresh.js / tools/*.py ── tools/fetch/sa_cookies.py.cookie_store() 统一取 Cookie
```

- **身份**：OA 系统链接由用户在个人中心填写（`profile.login.oaUrl`，默认 `https://crd.example.com`，可换任意公司 OA，也可填 SSO 登录跳板）；
  「从浏览器识别」经 bridge `GET /auth/detect` 调 `tools/fetch/oa_discover.py`，按本机浏览历史与 Cookie 库域名（只读 host / 计数，
  不读值）打分给出候选并自动填入，首次打开登录页自动试一次。未登录不再强制跳转：功能页按快照只读，右下角提示登录，写操作才需身份。
  `tools/fetch/whoami.py` 请求该链接（或其身份接口，跳登录页 / 401 / 403 / 登录壳页即视为会话失效），
  入口是登录跳板（`login.` / `sso.` 主机，如 `login.example.com`）时改请求 CRD 的 `/sso/login/user/info`——
  避免把 SSO 入口当身份接口（该主机上会 404）；先解析身份（`USER_INFO` / JSON）再判登录壳，应用页里出现 `login.*`
  字样不算失效。`empId` / `name` / `nick` / `email` / `dept` 取白名单字段；
  OA 不暴露身份时用户可填工号与显示名兜底（`login.fallback`，`code=no_identity` 时采用）。
  `refresh --only okr` 后把 `okr.json` executor 的 `avatarUrl/deptShort/bu/job/email` 合并进 profile.user（身份补全）。
- **Cookie 来源**（`profile.source.mode`）：`chrome`（`ChromeCookies(profile, browser)`，内置 cookie 库解密，支持
  Chrome / Chromium / Edge / Brave / Vivaldi，`profile.source.browser` 或 `OW_BROWSER` 选择）/ `manual`（`ManualCookies`，
  共享会话按 `session.domains` 后缀展开）/ `auto`（手工覆盖浏览器同名 cookie）/ `cdp`（工作台专用浏览器：见下）；
  无 profile 时等同旧行为（所选浏览器 Default）。
- **工作台专用浏览器**（`scripts/lib/cdp.js`，`POST /browser/open`）：新版 Chrome 用 `com.apple.macl` 锁住数据目录、
  cookie 值改 v11 加密后，文件级读取在多数机器上不可用；改由桥拉起独立数据目录
  （`~/.open-workbench/chrome-profile`，调试端口 `browser.debugPort` 默认 9333）的 Chrome，用户在其中登录一次 OA。
  桥经 DevTools `Storage.getCookies` 取会话（只在内存拼 Cookie 头，不落盘、不回页面），`/auth/detect` 在常规浏览器
  读不到时回落扫该 profile 的 Cookie 域名 / 历史（`oa_discover.py --profile-dir`，同样只读 host / 计数）。
  核心身份默认 `generic`：未配置 OA 链接时没有内置登录入口、头像模板与 Cookie 域，全部由个人中心或配置提供。
  `profile.source.mode=cdp` 登录后把会话快照存入 `profile.session`，`sa_cookies.cookie_store()` 按 `manual` 同口径供
  全部取数脚本使用；`POST /profile/test` 会先从窗口同步一次再校验。日常 Chrome 配置与系统权限都不受影响。
  核心层 `tools/fetch/chrome_cookies.py` 只用标准库（AES 内置实现），不依赖 `kunpeng_ecid`；
  客户经营脚本需要「浏览器库失败 → 自有浏览器 CDP 续期」时才经 `tools/fetch/kunpeng_adapter.py` 加载可选集成。
- **共享会话**：同一 OA 域下平台共用一份会话 Cookie（域名由个人中心配置，核心默认不内置任何组织域），凭据只存一份、
  只校验一次——OA 身份接口通过即视为全部平台有效，不逐平台存储 / 探测；生效域名由 OA 链接按 eTLD+1 推导（含 `com.cn` 等
  多级公共后缀），可在个人中心手工增删。`config/platforms.json` 为可选登记（模板见 `config/platforms.example.json`），
  只用于展示覆盖平台与续期入口，缺失即不登记任何平台。
  旧版按域存储的 `cookies` 在 `profile.load()` 时迁移为 `session`（取首个有效域），下次保存即删除旧键。
- **可选集成（kunpeng_ecid）**：客户池 / 画像 / PPL / 资源预测依赖外部 `kunpeng_ecid` 工具包，唯一接入点是
  `tools/fetch/kunpeng_adapter.py`（`load_kunpeng` / `fallback_store` / `client` / `check`）。核心登录、Cookie 读取、
  系统健康、OKR 等不导入该模块；缺失时 caps 只把 `cust` 及依赖它的能力标为未配置（`missing[].fix` 给安装指引），
  doctor 末尾以「kunpeng_ecid（可选）」单行提示。`fallback_store()` 提供「浏览器库 → 自有浏览器 CDP」双通道续期，
  仅供客户经营脚本使用。
- **快照归属**：refresh 给每份快照写 `_owner:{empId,nick,at}`；`scripts/lib/userspace.js` 的 `swapTo()` 在登录换人时把当前快照
  （`SNAPSHOT_FILES` + `data/okr_edits*.json`）归档到旧 owner 的 `snapshots/`，恢复目标用户归档或铺 `.example` 占位，写 `data/.owner.json`。
- **配置**：`scripts/lib/config.js` 统一解析，优先级 env > `~/.open-workbench/config.json` > 默认值；保存按白名单合并并保留未知键（该目录可能与其他工具共用）。

`profile.json`：

```json
{ "version": 1,
  "user": { "empId": "", "nick": "", "realName": "", "avatar": "", "avatarAlt": "", "dept": "", "deptShort": "", "email": "", "job": "", "isManager": false, "loginAt": "", "verifiedAt": "" },
  "source": { "mode": "chrome|manual|auto", "chromeProfile": "Default" },
  "session": { "value": "...", "domains": ["example.com", "example.com"], "updatedAt": "", "lastCheck": { "ok": true, "at": "", "note": "" } },
  "prefs": {} }
```

## 快照契约（data/*.js 全局变量与字段）

> 快照均由 `npm run refresh` 生成，原子写保证页面永远读到完整文件；
> `data/*.json` 是同内容纯 JSON 版，供 Agent / 脚本跨会话读取。`data/*.example` 为占位模板（入库）。

### data/data.js → `window.__SA_DATA__`

| 字段 | 类型 | 说明 |
|---|---|---|
| `_fetchedAt` | string | 本次刷新时间戳（`YYYY-MM-DDTHH:mm:ss+08:00`），stale 徽章锚点 |
| `generatedAt` / `generatedBy` | string | 同 _fetchedAt / 生成来源标识 |
| `syshealth` | object | 探针状态矩阵：`chrome` / `a1` / `crd` / `qoderwake` 内置 ＋ config.json probes 配置项，各 `{status, note?, http?, name?, fix?}`（配置探针附 name/fix 供 health 页动态渲染检测行） |
| `daemons.qoderwake` | object | QoderWake daemon 探测结果 `{status, port, url, http?, note, checkedAt}`（端口读 `~/.qoderwake/run/daemon.port`，回退 19820） |
| `sources` | object | 各数据源取得方式：`chromeTabs` / `aoneRepos` / `knowledge` / `repos` / `agents`，各 `{status, via, note?}` |
| `chromeTabs` | array | Chrome 标签页 `[{title, url, selected}]`（CDP 9222；失败时沿用上次快照缓存） |
| `aoneRepos` | array | Codeup 近活跃仓库 `[{name, path, desc, lastActivityAt, webUrl}]`（a1 CLI） |
| `knowledge` / `repos` / `agents` | — | 静态继承段：无本地直连的源从上次快照继承（status=snapshot） |

### data/_site.js → `window.__SA_SITE__`

`scripts/lib/site.js` 物化（refresh main / 桥 `PUT /config` / init.js 触发，config.json 的 brand + entries + syshost，无凭据）：
`{generatedAt, brand:{title,subtitle}, entries:[{g, links:[{t,url,d,ico}]}], syshost:[{ico,t,use,way,rot}]}`。
未配置也生成默认文件（默认品牌 + 空 entries / syshost），保证 15 个 html 的 `<script src>` 不 404。
core.js 顶部读入：`ENTRIES = PUBLIC_ENTRIES.concat(SITE.entries)`（⌘K 分组）、`injectBrand()` 在 boot 时替换侧栏品牌文本；env.html 把 entries 映射为「个人」组追加渲染；health.html 托管清单读 syshost（空则整段隐藏）。
物化落点 `ROOT = process.env.OW_ROOT || 仓库根`（测试 / 分发副本隔离）；config 文件不可读且已有快照时跳过物化（防常驻进程精简 HOME 用默认值覆盖）。

### data/sysstatus.js → `window.__SYS_STATUS__`

`tools/fetch/gen_sysstatus.py` 生成（仅状态/计数/时间戳，无凭据；同一次运行双写 `data/sysstatus.json` 供 Node 侧汇总）：
`generatedAt` + 各平台登录态探测 `kunpeng` / `devata` / `crd` ＋ config probes 配置项，
各 `{status, note, checkedAt, cookieCount?, domainCount?, name?, fix?}`。status 含 `ok / expired / degraded / down / unconfigured`
（devata 的 groupId/poolId/viewId 未配置时标 unconfigured 并跳过探活，参数读 OW_DEVATA_* env 或 config.json devata）。
另有 `cookie` 分组＝三类健康检测的 Cookie 层：`{source:{mode,browser,profile,status,cookieCount,domainCount,note}, platforms:[…], scan:{domains,sources,cap,totalHosts,truncated,checkedAt}}`，
platforms 按可选的 `config/platforms.json` 登记逐平台判活（模板见 `config/platforms.example.json`，未登记则不探测；
`check.kind`：`api` 按 body 判 NOT_LOGIN / JSON、`redirect` 不跟随重定向看是否跳 SSO、`devata-records` 走 records API）。crd / devata 复用扁平键的同一次请求，不重复打。
`scan` 来自 `chrome_cookies.scan_cookie_sources()`：逐已装浏览器 × profile（Chromium 系读 `Cookies` 库、Safari 解析
`Cookies.binarycookies`、工作台专用浏览器独立标注）只取 host→条数（复制库后 `GROUP BY host_key`，不派生密钥、不读加密列），
按父域过滤；`domains` 项含 `platform/hits/ambiguous/registered/enabled/caps/source/liveness`——命中最长后缀平台，
命中多个标 `ambiguous` 交页面人工确认，未登记域按无凭据 GET 判 `candidate(30x→登录页)/reachable/down/unchecked`，
判活数量与总时长受 `SCAN_LIVE_MAX` / `SCAN_LIVE_BUDGET` 约束；超过 `cap`(50) 只列前 50 并置 `truncated`。
扁平键口径保持不变（`crd` 会话失效写 `degraded` 而非 `expired`），env / datasource / home 页仍按扁平键消费。

### data/health.js → `window.__SA_HEALTH__`

`scripts/lib/health.js` 生成（refresh data 组末尾，排在 gen_sysstatus 之后；配套 `data/health.json` 同结构）。
health.html 的唯一数据源，也是全站顶栏健康徽标的主源。三类各自独立检测、独立降级：

```
{ generatedAt, generatedBy, _owner?,
  groups:  [{id,t,ico,d,runner,registry}],            // 三类元信息，来自 datasource-model HEALTH_GROUPS
  cli:     [{k,name,ico,status,via,identity:[{label,value}],expiresAt?,note,ms,checkedAt,fix,fixCmd}],
  mcp:     { sources:[{role,label,shown,effective,writable,exists,count,error}], summary:{…},
             servers:[{name,transport,command?,args?,url?,env?,disabled,effective,sources,valid,
                       status,note,toolCount?,tools?,ms?,checkedAt}], live, liveMs?, skipped?, results },
  cookie:  { status, source, platforms:[…], scan:{domains,sources,cap,totalHosts,truncated,checkedAt}, note, generatedAt },
  skills:  { checkedAt, sources:[{role,label,shown,effective,exists,count,error}],
             skills:[{name,status,effective,sources,path,reusable,reusability,description?,
                      bytes?,version?,dirName?,variants?,conflict?,conflictReason?}], summary:{…} },
  scan:    { checkedAt,
             cli:[{k,name,ico,integrated,enabled,cat,caps,adapter,bin,version,pinned,autoBin,
                   candidates:[{bin,label,version,ver?,current}],fix,fixCmd,fixHref}], agents:[…] },
  counts:  { cli,cliOk,cliBad, mcp,mcpOk,mcpBad,mcpNotLoaded, cookie,cookieOk,cookieBad,
             agents,agentsOn, skills,skillsOk,skillsEffective,skillsNotLoaded,skillsReusable,skillsBroken } }
```

- **CLI**：规格登记在 `datasource-model.js` 的 `CLI_CHECKS`（`kind: exec|http`），跑各 CLI 自己的登录态子命令
  （`a1 auth whoami -f json` / `aliyun sts GetCallerIdentity` / `ossutil ls` / `dws auth status`），工作台不读也不存令牌。
  **未装、凭据门未过（百炼无 API Key）、关联能力被关闭 → 整项隐藏**（`checkCli` 返回 null），不渲染灰色行。
- **接入管理（自动扫描 → 人工选择范围）**：`scripts/lib/scan.js` 沿 PATH 与 `~/.qoder/bin` 等补充目录发现本机 CLI，
  按 `datasource-model.js` 的 `CLI_CATS` 用途分组（阿里云 / 钉钉 / 代码平台 / AI 网关 / 其他），每项列出源目录、版本、
  登录态与可提供的数据能力（`cat` / `caps`）。已登记（`CLI_CHECKS`）默认接入；扫描发现的其他 CLI 默认关闭、默认隐藏，
  展开后可勾选，无数据适配的（`adapter:false`，无登录态检测规格）标「暂不支持接入」，只探安装与版本。
  勾选改动先落本地草稿，点「应用范围」按目标态批量提交 `PUT /integrations/toggle`（收 `ks` 数组，逐项按注册表校验，
  单次写盘、单次重检），持久化在 `config.json` 的 `integrations.cli`，重启后一致；未勾选项不跑登录检测、不进检测表。
  登录态失效时页面给出可复制的 `fixCmd` 与 `fixHref` 目标页。同名多安装由「来源目录」下拉切换（写 `bins.<k>`，候选外拒绝）。
- **MCP**：`scripts/lib/mcp.js` 读四处配置（`~/.qoder/settings.json` 生效宿主 / `~/.qoder/mcp.json` / `~/.qoderwork/mcp.json` /
  `config.json mcpServers`），同名合并、生效来源的定义优先；只注册在非生效来源的标 `effective:false`（页面显示「未加载」）。
  握手走 `initialize` → `notifications/initialized` → `tools/list`（stdio 起子进程，HTTP 兼容 SSE 响应与 `Mcp-Session-Id`）。
  默认批次＝生效项 ＋ 本地已装 stdio 项（`npx`/`uvx` 需联网拉包，不自动握），并发与总预算见 `config.json mcp.*`。
  状态：`ok / unauthorized`（宿主 OAuth，命令行拿不到）`/ down / error / disabled / unknown / unconfigured`。
- **Cookie**：直接读 `data/sysstatus.json` 的 `cookie` 分组（`source` / `platforms` / `scan` 原样透传）；旧格式快照（只有扁平键）自动退化为按可选的 `config/platforms.json` 登记拼行，未登记即 0 行。页面「来源」下拉只列已扫描来源（`scan.sources`），切换复用桥 `PUT /profile/source` 后重跑 Cookie 组；Safari 只参与扫描计数，不作为可切换来源。
- **本地技能**：`scripts/lib/skills.js` 只读扫描 `~/.qoder/skills`、插件缓存、QoderWork、被停用目录与本仓 `skill/`，
  只读目录与 frontmatter、不握手不执行。同名多来源合并为一条；跨 role 同时生效 / 版本或大小不一致时带
  `variants`（每 role 一条、≤6）与 `conflictReason`（`multi-effective｜version-diff｜size-diff`），
  同 role 的多历史版本（插件缓存）不判冲突。快照只含元数据，不含 SKILL.md 正文；引入选择写 `config.json` 的 `skills.import`。
- **红线**：凭据值永不入快照——CLI 只落状态与非敏感身份字段，MCP 的 url 路径令牌 / query 值 / env 值一律掩码
  （`maskUrl` / `secretNames`），Cookie 层只有条数与域名。`test/health.test.js` 对整份快照做 AK / 长 token 断言。

### data/okr.js → `window.__OKR__`

`tools/fetch/fetch_okr.py` 生成（CRD 目标管理 + 本地述职挂载）：
`_fetchedAt`（refresh 补齐）、`user`、`period`、`hasValidOkr`、`totals`、`objectives[]`、
`review`（述职材料）、`mount`（`tools/okr_mount.json` 挂载）、`errors[]`。
配套 `data/okr.json` 同结构。stale 阈值 30 分钟（OKR 更新频率高）。

### data/okr_suggest.js → `window.__OKR_SUGGEST__`

`scripts/okr_ai.js` 生成（`npm run okr-ai`，显式触发不进 refresh 编排——外部 LLM 花费须人工点单）：
`{generatedAt, model, status, baseSnapshotAt, note, suggestions[]}`。
`status ∈ ok / degraded / unconfigured / error`（与全站状态契约一致，缺 Key 也落快照让页面显示降级徽标）。
`suggestions[]` 每条 `{target: o|kr, oId, krId, oIdx, krIdx, field, current, suggested, reason}`，
field 与编辑层同枚举（o: title/desc/weight；kr: title/weight/targetValue/unit）。
**AI 只产建议不碰数据**：模型输出经 id/field 白名单校验（防编造目标），页面上逐条「采纳」进本地编辑层。
AI 通道复用 `scripts/lib/ai.js`：优先 QoderCLI（免 Key），无则退 `tools/lifecycle.json` 的 `ops.llm`（baseUrl/model/cred）＋ `OW_LLM_API_KEY`／credctl。

### data/okr_edits.json（本机编辑产物 → okr-sync 输入）

本机编辑工具 / 脚本导出的待同步产物（个人数据，gitignore）：
`{exportedAt, baseSnapshotAt, edits[]}`，每条 `{kind: o|kr, oId, krId, field, from, to}`。
`from` 记录导出时的快照原值，供写通道做冲突检测（CRD 当前值 ≠ from 时默认跳过）。

### OKR 本地编辑与 CRD 回写（npm run okr-sync）

```bash
npm run okr-ai             # LLM 生成建议 → data/okr_suggest.js（人工逐条确认）
npm run okr-sync           # data/okr_edits.json → 人工确认 → 回写 CRD → 重拉快照
```

数据流（三层分离）：

1. **编辑层**：本机编辑产物落 `data/okr_edits.json`（`from` 为导出时快照原值）；
2. **建议层**：`okr-ai` 读快照 + 未同步编辑 → LLM 建议快照，人工逐条确认；
3. **回写层**：`okr-sync` 调 `tools/sync/okr_write.py`（dry-run 先 find 展示差异 → 确认后 `--confirm` PUT `/api/v3/objective/user/update`，字段映射与 `fetch_okr.py` 的 build() 互逆：title/oDescription/weight/krNumIndex.targetValue|unit）→ 重拉 `refresh --only okr` → 比对编辑值与新快照，一致即视为已同步。

**红线：对外部系统的写必须逐项人工确认。** dry-run 默认不落笔；CRD 当前值与导出原值不同的「冲突项」单独逐项确认并加 `--accept-conflicts` 才覆盖；PUT 不做会话重试（避免写半次重放）。

### 本地触发桥（scripts/bridge.js，可选 · npm run bridge）

页面的「人工触发入口」：手动启动的零依赖本机回环服务（`127.0.0.1`，默认端口 8765 起、
占用自动 +1 共 5 个候选，`OW_BRIDGE_PORT` 可指定；页面按同序列探测并校验 `service:'open-workbench-bridge'` 标识，
避免撞上本机其他服务的 `/health`），把页面动作转发给既有 CLI 工具——不新建任何数据通道，只做触发器：

- `GET /health`：探活（页面据此把「↻ 刷新」升级为直连执行，并渲染「⇪ 同步到 CRD / ⟳ 生成建议」入口）；
- `POST /okr-ai` / `POST /refresh-okr`：分别执行 `scripts/okr_ai.js`、`scripts/refresh.js --only okr`；
- `POST /sync-dry`：页面编辑层直接 POST（免导出文件）→ 落 `data/okr_edits.json`（终端 `okr-sync` 读同一份）→ `okr_write.py` dry-run；
- `POST /sync-confirm`：只写页面勾选项 → `data/okr_edits.confirm.json` → `okr_write.py --confirm`（勾了冲突项才带 `--accept-conflicts`，Python 侧写前仍会再验一遍实时值）。

账号 / 个人中心 / 系统设置路由：

| 路由 | 说明 |
|---|---|
| `GET /auth/status` | 当前用户（含头像 URL，不含凭据）+ 来源摘要 + `sessionState`（ok / bad / set / unset / chrome / chrome-ok） |
| `GET /auth/detect` | `oa_discover.py` 从本机浏览历史 / Cookie 域名（只读 host）返回候选 OA：`{candidates:[{url,host,score,cookies,visits,browser,profile,via?}],scanned}`，60s 缓存；常规浏览器读不到时回落工作台浏览器 profile（`via:"cdp"`） |
| `POST /auth/login` | `{mode, chromeProfile?, cookie?}` → whoami → 写 profile / active → 必要时 `swapTo`；`mode=cdp` 时经 CDP 现取会话（粘贴值优先） |
| `GET /browser/status` | 工作台浏览器状态：`{on, port, profileDir, chromePath, browser}` |
| `POST /browser/open` | `{url?}`：拉起 / 复用独立数据目录 + 调试端口的 Chrome，返回 `{started, port, profileDir, url}` |
| `POST /auth/logout` | `{purge?}`：删 `active.json`，profile 默认保留 |
| `GET /chrome/profiles` | 读 Chrome `Local State` 的 `profile.info_cache`（名称 / 邮箱） |
| `GET /profile` | 掩码视图 `{user, source, session:{set,masked,count,domains,updatedAt,lastCheck,state}, platforms, sessionBad}` |
| `PUT /profile/source` · `PUT/DELETE /profile/session` · `PUT /profile/prefs` | 改来源 / 写删共享会话 Cookie（只写不回显）/ 偏好 |
| `POST /profile/test` | 用当前来源跑一次 `whoami.py`，工号与当前用户一致才算有效，结果写回 `session.lastCheck` |
| `GET/PUT /config` | 系统设置（附解析值与文件存在性） |
| `GET /users` · `DELETE /users/:empId` | 用户空间；删除需 `{confirm:工号}`，不可删当前用户 |
| `POST /refresh` | `{group?}` 组名白名单；`/refresh-okr` 为别名 |
| `GET /logs/audit` | `?hours=1..168&events=50..2000`：现场解析 `~/.open-workbench/logs/`（末尾 2MB）+ 运行上下文（PID / 重启 / 熔断 / 刷新锁 / 各组 lastRun），按确定性规则归因并统一脱敏；桥内监控每 60s 物化 `data/logaudit.js`（0600，已 gitignore），`OW_LOGAUDIT=off` 关停。只读，不执行日志内容 |
| `GET /metrics` | 运维指标（聚合计数，无路径 / 用户名 / Cookie）：`{uptimeSec, busy, auth, actions, stale:{enabled,halted,groups,due}, jobs:{runs,fails,queued,…}, healthSnapshot}`；需 `X-Open-Workbench: 1`，Prometheus 抓取在 `scrape_configs` 里配自定义 header |
| `GET /collections` | 统一数据目录 v1（与 MCP `sa_collections` 同源）：`?kind=core|connector|im|plugin&present=true`，只回元数据（存在性 / 字节 / 行数 / `schema` 指针 / 插件签名来源），不读行内容；接入向导与数据源页共用 |
| `GET /feedback` · `POST /feedback` | 问题反馈：GET 回通道就绪度（`active` / `ready` / `note`，GitHub token 只回 `hasToken`）与本地暂存条数；POST 收 `{type,title,desc,contact,page,ua,at}`，按 `config.feedback` 写 GitHub Issues（REST）或云效工作项（a1 `project workitem create`），远端失败自动追加 `~/.open-workbench/feedback.jsonl`（0600）并附 GitHub 预填链接；单飞 + 15s 冷却，token 只在提交时读取、不进日志与错误消息 |
| `GET/HEAD /media/video/<token>` | 案例库「视频案例」流式播放：token = `sha1(挂载名/相对路径)` 前 12 位，URL 不出现真实路径；支持 HTTP Range（206 / 416 / HEAD，含 suffix range），`scripts/lib/videomount.js` realpath 双重越界守卫 + 扩展名白名单；带外站 `Origin` 的跨站请求拒绝（`<video>` 请求不带 Origin，且 file:// 页面的媒体请求本就是 `Sec-Fetch-Site: cross-site`，故以不可枚举 token 为主门）。GET/HEAD 免 `X-Open-Workbench` 头（`<video>` 无法带自定义头） |

安全边界：命令白名单（不接收任意 shell）；仅 bind `127.0.0.1` + Host/Origin 双检查（挡其他网页借桥执行与 DNS rebinding）；
除 `/health` 与只读媒体流 `/media/video/*`（`<video>` 无法带自定义头）外请求必须带 `X-Open-Workbench: 1`（迫使浏览器预检），OPTIONS / 响应头只回显 `null` 或本机回环 Origin（不再返回 `*`）；
请求体 ≤ 256KB、单条 Cookie ≤ 16KB、生效后缀取自白名单（`security.cookieDomains`）；login / refresh / swap 共用 `BUSY` 锁；
编辑项按字段白名单 + 24 位 hex id 校验；长任务互斥（同时只跑一个）。
**仅 bridge 读写 profile，且只写不回显**：响应、日志、子进程 stdout/stderr 回传前脱敏；目录 0700 / 文件 0600，tmp → rename → chmod。
**红线不变**：对 CRD 的写仍是逐项人工确认（页面勾选 = 确认，冲突项默认不勾）；桥退出后页面零请求，
自动降级为终端命令提示——纯静态 file:// 行为不受影响。

### data/cust_profiles.js → `__CUST_PROFILES__` / `__CUST_POOL__` / `__CUST_FETCHED_AT__`

`tools/fetch/ecid_fetch.py`（客户池）+ `tools/fetch/profiles_fetch.py`（鲲鹏/企典画像）→ 中间产物
`tools/inbox/pool_records.json` + `tools/inbox/profiles.json` → refresh 拼装为独立快照：

- `__CUST_PROFILES__`：object，键为 ecid，值为聚合画像；
- `__CUST_POOL__`：array，客户池记录 `[{name, cid, ecid, gc, lmGaap, gaapD, gaapDRate, biz, area, …}]`；
- `__CUST_FETCHED_AT__`：number，epoch 毫秒。

### data/cust_usage.js → `__CUST_USAGE__`

`tools/fetch/cust_usage_fetch.py` 只读取数（不截图、不落 cookie 值）：FBI 616045「公共云资源管理看板 · 客户资源保有量明细」，
与 devata「资源」页同源。GET 看板详情取 `reportIdToken` / `gmtModified`，POST widget 数据（36 个字段 GUID）按数据日取客户级保有量：

- 顶层字段：`{dataDate, expected, captured, partial, rounds, cookieSource, byGc, source, fields, totals, fromCache, fetch, wowBaseDate, wowDays, wowCovered, wowAlerted, wowRule}`，`cookieSource` 只记来源名；
- `rows`：array，`[{cid, name, gc, ecs_vcpu, ecs_inst, oss_tb, net_cu, bw95, net_up, net_down, line_out, line_in, db_cpu, db_inst, db_mem, db_disk, ack_cpu, eci_cpu, bd_cu, bd_store, ehpc_vcpu, wow, wowAlert, …*_d}]`（`*_d` 为源字段自带日环比，比例值；`wow` = `{ecs|oss|db|cloud|net: {p, d}}` 对比 7 天前，`wowAlert` 为达阈值指标键）。

接口实测约束：单页固定 10 行且忽略 `limit / offset / page / pageSize / viewConfig`，同会话约 9~10 次 widget 请求后返回 HTML 反爬页。
抓取因此按客户 GC 等级分区（每桶 ≤10 行一网打尽，大桶用剩余额度重复取样），并把同一数据日的行并入
`tools/inbox/cust_usage_cache.json`，多次刷新逐步逼近全量；覆盖不足时写 `partial=true` / `captured < expected`，不补造数据。
「安全」在该明细表没有按客户列、「大数据」接口返回全空，页面固定标「未覆盖」且不参与合计。

历史与环比：同一份 `tools/inbox/cust_usage_cache.json` 按数据日保留 `history`（默认 130 天，`--date` / `--backfill` 可回补），
三档基线分别是周 7 天（±1）、月 30 天（±4，受上游约 30 天保留期约束，通常取 26 天前）、季 90 天（±10，需本地累积 ≥90 天）；
取不到就标「待累积 / 无基数」，不估算。行上写 `mom` / `qoq` / `alerts`（各期达阈值件数）与 `trend`（逐数据日序列，最多 120 天，
缺日留空不插值），页面据此画每行近期趋势。周环比阈值为 `WOW_ALERT` 单一来源（ECS / OSS / DB / 云原生 ≤ -1% 且绝对减 ≥ 1 核，
OSS ≥ 0.1 TB；网络 ≤ -10% 且 ≥ 10 CU）。
刷新器 `custUsageNotify` 把逐户达阈值项写消息中心（id = `custusage-<数据日>-<cid>`，同客户 × 同数据日幂等，每次最多 20 条），
消息规则开关见 `tools/notifier.json` 的 `custUsage`；接口限流时 `--snapshot-only` 式重算会标 `fromCache=true`。

Phase 1 影子同步：本地 QoderWake “SA数据中枢”把上述客户快照和 `__PPL__` 增量写入同一 AI Base 的“客户主数据 / 客户标识映射 / 客户经营快照_FY27 / 商务项目”四张表。`tools/sync/aitable_business_sync.js` 负责 schema 校验、稳定 customerKey、hash 差异、100 条分片 upsert、写后回读和 PPL 金额校验。当前页面仍以本地快照为展示源，连续双跑验收后再切 AI 表格物化。

### data/business-status.js → `window.__BUSINESS_SYNC_STATUS__`

客户/PPL AI 表格同步状态旁路。采集源降级时脚本退出非 0、拒绝用旧快照覆盖 AI 表格，并只把状态写为 degraded；客户页和生命周期页显示 last-good 新鲜度。

### data/cust_files.js → `window.__CUST_FILES__` / `window.__CUST_FILES_STATUS__`

`tools/sync/aitable_custfiles_sync.js pull` 经 dws CLI 全表扫描钉钉 AI 表格「客户文件清单」（base `Open Workbench 数据`），
配置在本机 `tools/aitable_custfiles.json`（不入库，模板 `.example` 入库）：

- **口径**：只保留 `keepTypes`（默认「文档」「笔记」）；按 `客户/子目录` 聚合成一条触达证据，
  每目录最多 `maxFilesPerGroup` 个文件明细，其余只留计数；根级文件归入 `（根目录）` 组；
- **客户池对齐**：`data/cust_profiles.js` 的键集为唯一客户池，`dirAliases`（目录名→客户简称）+
  `subAliases`（子目录名→客户简称）+ 包含匹配兜底；映射不进的目录直接丢弃（计入 `skipped.outOfPool`）；
- **降级**：结果为空或较上次骤减时拒绝覆盖旧快照，只把 `cust_files_status.js` 写为 degraded；
- **依赖**：需要 `cust` 组快照已存在。两组在 refresh 中并行，rename 原子性保证最坏读到上一轮池键集。

已移除的客户经营卡曾把它作为触达时间轴第六源（`本地文件`）：目录名可点开该目录的文件明细。
所有自由文本字段写入前经 `redact()` 脱敏。

### data/dingtalk.js → `window.__DINGTALK__`

`tools/fetch/fetch_dingtalk.js` 经 dws CLI（钉钉统一接入层）扫描会话与窗口消息生成，
配置来自 `tools/dingtalk_watch.json`（BTE 名单 / 窗口天数 / 关键词；模板 .example 入库）：

- **会话发现**（常登录 dws v1.0.52，纯子命令命令面）：全量群目录 `chat group list-all`（含创建时间，--cursor 翻页）+ 置顶会话 + 按客户/BTE 名 `chat search` 定向搜索 + 消息扫描推知活跃会话；客户群台账只列窗口内活跃的客户群——活跃由一次消息扫描（窗口 = max(短窗口, 活跃窗口)）的会话 ID+消息时间按真实 CID 推导，不落消息正文；
- **打标**：会话名命中客户池/画像名单 → `customer`（关联客户述职分层为 KA 时计入 `kaConvs`）；命中 BTE 名单（单聊对象或群内发言人）→ `bte`；窗口近 N 天有消息 → `recent`；
- **待办提取**：启发式打分——@我 消息直接收录；强请求词 ×2 + 行动词 ×1，≥4 分收录（单聊按会话对象排除自己发言）；时间词尽力提取为截止提示；
- **触达证据扩展源**：`calendar event list`（过去/未来各 14 天，RFC3339 起止）取日程、`report outbox list`（近 20 天，服务端单查上限）取已提交日志；两者按标题/正文匹配客户名，仅客户相关条目落快照为 `calendarEvents[]` / `reportEvents[]`（含 `custKeys`；日志摘录以 `excerpt` 存头部、`excerpts` 按客户存各自相关片段，正文以 ；/; 分段后取首个命中段，每段截 120 字），与群活跃、历史工作、知识库一起构成客户经营卡触达时间轴的数据源；
- 结构 `{_fetchedAt, status, window, scan, custSeg, btes, stats, conversations[], todos[], contextMsgs[], calendarEvents[], reportEvents[]}`，配套 `data/dingtalk.json`。

**与 ops 的边界差异**：本快照的消息样本（`contextMsgs`，正文截 300 字）与日志摘录（`reportEvents[].excerpt` 头部及 `excerpts` 按客户片段，各截 120 字）明确落本机 `data/dingtalk.js`（gitignore，不入仓库）以便核对待办上下文；ops 组消息只驻进程、快照不含原文。两者均不落凭据（dws CLI 自管 OAuth token）。

### data/leads.js → `window.__LEADS__` / `window.__LEADS_STATUS__`

`tools/sync/aitable_leads_sync.js pull`（刷新组 `leads`）经 dws CLI 只读全表拉取钉钉 AI 表格「拓新企业清单」，配置在本机 `tools/aitable_leads.json`（baseId / tableId / viewId / priorityProvinces / radarCmd；不入库，模板 `.example` 入库）：

- **上游**：线索由 lead-radar（36氪 / 投资界 / 猎云网 / RSS → qwen 抽取 → 鲲鹏三查判定关联）写入同表，采集花 LLM 调用费，显式触发、不进 refresh 编排；本脚本不回写。
- **映射**：字段按名称映射（雷达按名 upsert），必需字段（企业名称 / 企业全称 / 官网 / 省份 / 城市 / 赛道 / 一句话 / 合作要点 / 最新信号时间 / ECID / 优先级 / 销售关联状态 / 关联详情 / 建联方式建议 / MaaS等级 / Qoder等级 / 千问办公等级 / Agent席位等级）缺失即判 schema 漂移；「待补全 / 待补充」等占位符归空；电话 / 邮箱不入快照，只落 `hasPhone` / `hasEmail` 布尔（够判断冷建联可行性）。
- **口径**：`rel` 由「销售关联状态」映射（可以关联 open / 不可以关联 blocked / 待核验 verify）；`relKind` 由「关联详情」自由文本证据串判定（本团队已跟 own / 已被销售占用 taken / 未关联 free / 伙伴 partner / 已是 KA ka / 重复线索 dup / 无独立主体 invalid），并抽出 `owners`（归属销售 + 类别 + 花名）、`ownerTeam`、`cid`（注意 `ECID` 尾巴不能当 CID）、`evidenceAt`（判定证据时点）、`outOfRegion`（区域外不交付 BTE）；`approachKind` 按「建联方式建议」前缀分流（内部协同 / 冷建联 / 待核验 / 不触达）。四条产品线等级 高>中高>中>低中>低>不适用，**不合成综合分**（避免造出雷达之外的第二套口径），排序用 档位 → 优先级 → 最高等级 → 高/中高命中线数 → 最新信号。`track` 把自由文本赛道归入雷达方向；省份缺失或「未披露」按城市推断，`isPriority` = 命中 priorityProvinces。
- **结构**：`{_fetchedAt, status, source, tableName, url, signalLatestAt, priorityProvinces, radarCmd, levels, productLines, counts, total, rows[]}`；配套 `data/leads.json`。
- **护栏**：分页未完、记录为空或较上次腰斩时拒绝覆盖，只把 `leads-status.js` 写为 degraded。

### data/worklog.js → `window.__WORKLOG__`

`tools/sync/aitable_worklog_sync.js` 从钉钉 AI 表格读取历史工作，以 AI 表格为权威源；每次完整分页拉取所需字段，与 `data/worklog.sync-state.json` 的 record hash 比较，只重新转换变化记录，再通过 `assets/models/workflow-model.js` 归入四阶段九环节。人工环节优先，规则分类兜底。快照包含 `total/range/stages/repeat/customers/rows/_sync`；生成快照、同步状态和本机 Base/Table 配置均 gitignore。未配置 AI 表格时，refresh 回退到 `tools/fetch/worklog_classify.js` + `tools/inbox/worklog.md`。

### data/worklog-status.js → `window.__WORKLOG_STATUS__`

独立同步健康旁路。AI 表格同步失败时只更新本文件为 `degraded`，保留上次成功的 `worklog.js/json`，确保 file:// 页面继续可用。

### data/ppl.js → `window.__PPL__`

`tools/fetch/ppl_fetch.py` 调用鲲鹏 `project_search()` 分页抓取，写入 `tools/inbox/ppl_records.json`，refresh 再生成页面快照。字段采用白名单：项目名/ID、客户名/CID、阶段、金额、赢率、预计签约日期、负责人，以及客户池关联 `inPool/ecid`。结构为 `{fetchedAt,status,note,total,rows[]}`；失败时沿用旧中间快照并标记 `degraded`。

### data/presales.js → `window.__PRESALES__`

`scripts/lib/lifecycle/presales.js` 生成 `{fetchedAt,endpoints,obsidian,dingWiki}`：

- `endpoints[]`：本地/ECS/MacMini QoderWake 的 URL、HTTP 状态、XFO/CSP 与 `embeddable`；
- `obsidian`：vault 状态和最近笔记元数据，只保存相对路径、标题、mtime、tags，不保存正文；
- `dingWiki`：DWS 状态、空间与节点标题/URL。各子源独立携带 `status/note`。

### data/ops.js → `window.__OPS__`

`scripts/lib/lifecycle/ops.js` 串行读取显式配置的钉群（群名经 `data/dingtalk.json` 台账换成 CID，再走 `dws chat message list`），输出 `{fetchedAt,window,status,note?,strategy,stats,groups[],opportunities[]}`。每个群仅保存 `{group,cust,msgCount,lastAt,status,note,ai}`，其中 `ai` 为 `{summary,opportunities[],risks[],todos[],maasDemands[]}`。

- **机会契约**：`opportunities[]` 是结构化对象 `{customer,title,tracks[],fit,confidence,stage,need,evidence,evidenceAt,evidenceSender,evidenceVerified,action,groups[]}`，`tracks` 限定为 `delta/beta/alpha/physical/seats`（见 `assets/models/opportunity-model.js`）。字符串型机会直接丢弃，不硬塞轨道。
- **证据校验**：模型给出的 `evidence` 必须能在本轮消息里逐字定位（允许省略号分段），命中后回填发送人与时间并标 `evidenceVerified=true`；未命中标为「AI 转述」，页面不冒充客户原话。跨群按「客户 + 轨道 + 标题」或「客户 + 轨道 + 同一段证据」合并。
- **策略对齐**：`strategy` 为 `data/strategy.js` 的 S2 摘要（`headline/paths/tracks`），渲染进提示词；`data/strategy.js` 缺失时退化为通用主线。
- **缓存与预算**：`data/ops.state.json`（gitignore）按「策略摘要 + 提示词 + 时间窗 + 消息正文」指纹缓存每群 AI 结果，消息未变不重复调用；单轮 AI 调用上限 `ops.maxAiPerRun`（默认 12，环境变量 `OW_OPS_MAX_AI`）。拉取失败或预算用尽时沿用上次概要并标 degraded，全群失败不覆盖缓存。

**安全红线：钉群原始消息只在当前 Node 进程内裁剪并发送给配置的模型端点，禁止通过 `--output` 或任何中间文件落盘，也禁止写入 `data/ops.js`；`evidence` 只保留模型截取的短引文，不整段搬运消息。**

### data/cases.js → `window.__CASES__`

`tools/fetch/cases_fetch.js`（刷新组 `cases`）聚合已发布的 HTML-PPT / 方案页，模型与查询 API 在 `assets/models/cases-model.js`（UMD，页面挂 `window.OW_CASES`）：

- **源**：`code`＝Code 平台，`a1 pages view` + `repo file list --type RECURSIVE` + `file view` 头部 60 行（仓库白名单 `tools/cases.json` `code.repos`）；`oss`＝`ossutil ls -r` + `cat --head 8192` + `api get-object-acl`；`codeup` 为 P2（需云效个人令牌），恒 `unconfigured`。
- **粒度**：`site` 模式整仓一个案例，`collection` 模式发布根（有 `public/` 用 `public/`）下每个一级目录一个案例，集合根 `index.html` 视为导航跳过；目录内其余 html 为 `pages[]`（≤60）。静态资源目录（assets/static/…）内置排除，`exclude` 支持 `*` 通配。
- **合并**：先按目录名 / 仓库名归一键（`caseKey`，`aliases` 可手工并键），再把标题完全相同且来源不重叠的组合并；`links[]` 保留各渠道 `{src, scope:对外|内网|仓库, url, alt?, repo|bucket, path}`。
- **结构**：`{fetchedAt, status, note, sources:{code,oss,codeup:{status,note,count,at}}, total, stats, cases[]}`；case 含 `id, key, title, desc, type, cust, updatedAt, updatedBasis(file|repo), entry, srcs, links, pageCount, pages, pocPublic`。
- **口径**：`type` 关键词推断（POC / 技术沙龙 / 谈参 / 培训 / 汇报 / 调研 / 方案 / Demo / 实践分享 / 其他）；`cust` 先查 `custAliases`，再在标题 / 描述 / 目录名中找最长客户名（含去地域前缀叫法）；Code 源无逐文件时间，`updatedAt` 取仓库最近活跃（`updatedBasis=repo`）。
- **链接**：OSS 主链接走自定义域名 `publicBase`，仅公共读对象额外给原生地址 `alt`；Aone Pages 入口先 GET 探活，不可达回落仓库链接并写入 `note`。`pocPublic=true` 标记对外渠道上的 POC（口径红线「POC 不对客」）。
- **护栏**：单源失败或条数较上次 <50% 时沿用该源上次成功结果（`data/cases.state.json`，含按 etag / size 的标题缓存），状态 `degraded`；两源均无数据不写快照、退出 1。只存元数据，不存 html 正文。

### 状态契约（全站统一）

`ok`（正常）/ `degraded`（部分失败或沿用旧数据）/ `unconfigured`（未配置）/ `error`（失败）/ `down`（不可达）/ `snapshot`（静态继承）。
单源失败不影响其他源，refresh 退出码恒为 0。

## 刷新编排（scripts/refresh.js）

```bash
npm run refresh
npm run refresh -- --only ppl  # 可选组名见 scripts/lib/config.js GROUPS：data / okr / cust / custusage / custfiles / leads / ppl / presales / ops / dingtalk / worklog / cases
```

- **data 组**：a1 CLI、Chrome CDP、服务 HTTP 与 QoderWake daemon 探测 → `data/data.js` + `data/data.json`，随后生成 `data/sysstatus.js`。
- **okr 组**：`fetch_okr.py` → `data/okr.json` + `data/okr.js`；失败时保留旧快照。
- **cust 组**：`ecid_fetch.py` + `profiles_fetch.py` → tools 中间产物 → `data/cust_profiles.js`。
- **custusage 组**：`cust_usage_fetch.py` 按客户 GC 分区从 FBI 616045 明细取样（限流窗口内请求额度 + 同数据日缓存合并 + history 历史 130 天）→ `data/cust_usage.js` + `cust_usage.json`，同时算周 / 月 / 季度三档环比、逐户趋势序列，并把周环比下降项写消息中心；依赖 cust 快照定客户池，排在 cust 之后；未全量时标 `degraded` 并在页面标未采集户数。
- **custfiles 组**：`aitable_custfiles_sync.js pull` 经 dws CLI 全表扫描 AI 表格「客户文件清单」→ 按客户子目录聚合（仅文档/笔记）→ `data/cust_files.js` + `cust_files.json` + `cust_files_status.js`；未配置或失败保留旧快照。
- **leads 组**：`aitable_leads_sync.js pull` 经 dws CLI 只读拉取 AI 表格「拓新企业清单」→ `data/leads.js` + `leads.json` + `leads-status.js`；未配置或失败保留旧快照。
- **dingtalk 组**：`fetch_dingtalk.js` 经 dws CLI 三通道发现会话 + 窗口消息 + @我 消息 + 日历日程与已提交日志 → 打标与待办提取 → `data/dingtalk.js` + `dingtalk.json`；dws 未登录/失败时保留旧快照。
- **ppl 组**：`ppl_fetch.py` → `tools/inbox/ppl_records.json` → `data/ppl.js`；旧中间快照可独立降级。
- **presales 组**：QoderWake 端点探测 + Obsidian 元数据 + DWS 知识库 → `data/presales.js`；子源独立降级。
- **ops 组**：DWS 群消息仅驻留内存，模型输出校验后写 `data/ops.js`；单群失败不影响其他群。
- **worklog 组**：优先从钉钉 AI 表格完整分页读取，以本地 hash 做增量转换并输出可筛选台账、阶段统计、重复模式与客户覆盖；失败保留旧快照。未配置 AI 表格时回退 Markdown 分类。
- **cases 组**：`cases_fetch.js` 并行取 Code 平台与 OSS → 分组 / 标题缓存 / 跨源合并 / 客户归属 → `data/cases.js` + `cases.json`；本机 `local.dirs`（通常 `pages/arch`）同步扫一遍本地产物，链接相对 `pages/`、不对客；单源失败沿用该源 last-good。
- **新增数据源必须单登记**：在 `assets/models/datasource-model.js` 的 `sources` 里补一行（通道 / 脚本 / 接口 / 快照产物 / 消费页面 / 刷新组 / `cap` 能力归属）。健康检测项按三类分登记，同文件：CLI 补 `CLI_CHECKS`（检测命令 / 判活字段 / 修复指引）、MCP 补 `MCP_SOURCES`（配置文件来源与生效位）、Cookie 在可选的 `config/platforms.json` 登记（模板 `config/platforms.example.json`，平台与 `check` 判活规格；未登记不探测）；`HEALTH_KEYS` 由 `CLI_CHECKS` ＋ `LEGACY_HEALTH_KEYS` 派生（`healthKeys()`，core.js / env.html / datasource.html 引用），三类之外的旧键恒 `hidden`。漏补任一处，`datasource.html` 的通道总表或 `health.html` 的检测明细就看不到它。
- **新增原子能力必须三处登记**：`assets/models/atoms-model.js` 的 `atoms` 补 `{id, t, d, pages, deps}`（数据契约纯函数同文件导出）、`assets/components/atoms.js` 提供渲染并在关闭时降级、消费页改调 `SA.atom.*` 而不是自行拼装。开关链路 `config.atoms` → `caps.atomsVisible()` → `data/_caps.js.atoms` → `SA.atomEnabled()` 会自动接通，系统设置按域列出，无需改设置页；`test/atoms.test.js` 校验注册表 pages / deps 合法、页面加载顺序与开关链。
- Cookie 只在 Python 子进程内使用；AI 调用优先 QoderCLI（复用本机登录态，剥 `QODER_*` 环境变量防 sdk_invalid_args），无则退 `OW_LLM_API_KEY`／`credctl.js`，Key 不回显、不落盘。
- 所有页面快照通过 `atomicWrite` 落盘，运行结束输出各源 status / 耗时 / 快照新鲜度。

**触发方式**：手动执行，或 Qoder 本地定时自动化「Open Workbench · 定时数据刷新」调 `npm run refresh`（已配置：cron `5 9-20 * * 1-5`，Asia/Shanghai，即工作日 09:05–20:05 每小时一次；仅 Qoder 运行时触发；与手动/桥触发共用 `.refresh.lock` 互斥，重叠时后到者自动跳过。OKR 页 stale 阈值 30 分钟，小时级刷新下短暂越限属预期）。本地“SA数据中枢”Waker 独立运行 `SA业务数据-客户每日同步`（工作日 08:12）和 `SA业务数据-PPL小时同步`（工作日 09:22-20:22），不由 ECS 触发。ECS 部署由 QoderWake“客户运营”Waker 的 `Open Workbench-AI表格小时同步` 自动化负责，每小时第 7 分钟在 `/opt/open-workbench` 执行历史工作只读 pull；云端静态页由 QoderWake nginx Basic Auth 网关的 `/open-workbench/` 路由提供。

## file:// 约束（重要）

- 所有页面数据只能经 `<script src="data/*.js">` 全局变量进入——file:// 下 fetch 本地 JSON 被 CORS 拦截。
- QoderWake 状态必须经 refresh 快照旁路（前端直连 daemon 会被 null origin 拦截）；iframe 嵌入不受该 CORS 限制，但仍受端点 X-Frame-Options/CSP 约束。
- 页面不发起任何外部 API 请求；需要新数据时刷新快照。

## 安全边界

- 凭据存储：`~/.open-workbench/credentials.enc`（AES-256-GCM + scrypt，`tools/credctl.js` 管理），
  仓库与页面内不落任何明文凭据；快照仅含状态/计数/时间戳。
- 平台 Cookie：`~/.open-workbench/users/<工号>/profile.json`（0600）。**红线：仅 bridge 读写 profile，且只写不回显**；
  页面只见掩码（前 4 位 + 长度）与 cookie 名称；Python 子进程经 `OW_PROFILE_FILE` 读取，whoami 登录校验用的临时 profile 0600 且用后即删。
- `data/` 全部产物不入仓库（`.gitignore` 逐项忽略，含 `data/.owner.json`），`data/*.example` 模板强制入库。
- Cookie 仅在 Python 子进程（`tools/fetch/chrome_cookies.py` 内置读取；核心不依赖外部模块）内使用。
  可选集成 `kunpeng_ecid`（客户池 / 画像 / PPL / 资源预测）只经 `tools/fetch/kunpeng_adapter.py` 接入，缺失时仅相关能力置灰，登录与判活不受影响。
- PPL 只落盘白名单业务字段；Obsidian 不落正文；运营快照不含任何钉群消息原文；钉钉办公快照的消息样本仅落本机 gitignore 的 `data/dingtalk.js`，不入仓库。
- 群消息会发送到 `tools/lifecycle.json` 配置的模型端点，仅处理 `ops.groups` 显式列出的群。
- CRD 写通道（`okr_write.py`）只在 `--confirm` 且逐项人工确认后落笔；`okr_edits.json` 只含业务字段不含凭据；OKR 快照重拉前 PUT 失败即整体保留旧快照。

## 2026-10-18 决策：去快照感知 · AI 介入回复 · 提示词/技能治理

四条需求同批落地，决策与边界如下（实现见对应模块，历史方案见 `docs/archive/live-architecture-plan.md`）：

1. **快照机制保留、感知取消。** `data/*.js` 全局常量仍是 file:// 冷启动与 last-good 兜底的唯一形态，**不删**；
   取消的是用户侧感知：术语、待刷新计数、手动刷新作为主路径、桥离线 alert 全部移除（196 行 JS 文案 + 47 处 HTML）。
   执行端 = launchd 常驻 `scripts/bridge.js` + 桥内过期监督器 `scripts/lib/live/stale.js`（TTL 表在
   `assets/models/datasource-model.js` 的 `FRESH_TTL`，浏览器与 Node 共用一张表）。旧的 Qoder schedule 定时任务废弃。
2. **消息建议回复只走本机。** `scripts/lib/reply/`：候选聚合（微信解密库 + 钉钉当日扫描）落
   `data/reply-candidates.json`，**字段白名单**（会话标识 / 显示名 / 时间 / 紧急度 / 状态位），不含正文；
   上下文由 `reply/context.js` 现取、只在内存流转；建议草稿落本机 sqlite `OW_HOME/reply-suggest.db`（0600、仓库外，
   只存结论与元数据、不存输入上下文；2026-10-18 用户明确要求生成过的建议可回看）。进程内 LRU（cap 30 / TTL 10min）
   仅作热缓存，未命中时按 fp 回草稿库，仍不重复调模型。
   `ai.ask(..., {engine:'qodercli', localOnly:true})`：本机引擎缺失即硬失败 `no_local_engine`，**不回落 DashScope**。
   prompt 经 stdin 传子进程（`scripts/lib/ai.js` 已改），不出现在 `ps argv`。
   钉钉上下文走 `dws chat message list --group <openConversationId>` 现取（只在人点开时拉一次，绝不进 60s 聚合轮询），
   拉不到才退回当日扫描的元数据与脱敏摘要并标 `partial`，由提示词 `gaps` 显式标出、UI 如实呈现。
   **dws 二进制口径**：走 `tools/fetch/fetch_dingtalk.js` 的定位链（QoderWork shim 优先），**不用 `config bins.dws`** ——
   后者指向新版 dws，桥进程内 spawn 会被 esa 企业安全策略按祖先链恒拒（`ENTERPRISE_NOT_AUTHORIZED`，
   见 `~/.qoder/bin/.dws/esa/agent.log`）；shim 自管 OAuth、不经 esa。被拒时按 `no_enterprise` 报真因，不做绕过。
   **发送分渠道**（2026-10-18 用户拍板，放开早先「只建议不发送」的钉钉一档）：钉钉经 `POST /reply/send` →
   `reply/send.js` 的 `dws chat message send --group`，以本人身份发出、保留钉钉「AI 角标」（`--ai-tag=true`），
   页面逐条 `confirm` 后才发；shim v1.0.52 无幂等键，重复发送靠「同一候选单飞 + 同一会话指纹发过即拒（`force` 才放行）」
   自己挡，实际发出的正文与投递结果审计进同库 `send` 表（读出面 `GET /reply/sends`）。
   微信在「待回复建议」链路里**只给一键复制 + `weixin://` 唤起客户端**：本机解密库只读，UI 脚本发错人不可撤回。
   2026-11-27 起另开一条**默认关闭的受控发送通道**（`scripts/lib/wechat/sender.js`，macOS UI 自动化：
   AppleScript 搜索会话 → 粘贴 → 回车），只服务「微信办公 → AI 分身 → 自动回复」：需 `config.wechat.send.enabled`
   与会话级接管双重开启、逐次 `confirm:true`、正文经 0600 临时文件进剪贴板、自动补 AI 披露；
   命中报价 / 承诺 / POC / 合同一律拦截转人工；接管 worker（`config.wakerAuto.mode` 默认 off）只回 10 分钟内消息，
   单会话 30s 冷却 / 每小时 ≤20 条、每天 ≤200 条。待回复建议仍不走这条通道。
   **回复明细 · 审计**（`scripts/lib/waker/store.js` 的 `run` / `run_event` 表）：拟稿、自动发送、人工发送、重发、
   规则拦截、通道未就绪、失败、人工处理与对账各留一行 / 一条时间线，含问题、最近上下文、AI 原稿、实际发送、
   命中标签与原因；`GET /waker/runs[/detail]` 只读展示，`POST /waker/runs/{send,resend,block,handled,resolve}`
   提供放行 / 幂等重发 / 拦截 / 人工处理 / 已发未发对账。明细只在本机 0600 库，不上传、不进日志，接口不回传消息哈希；
   解绑不清明细。正文经 argv 传 dws 子进程（shim 无 stdin 入口，会短暂出现在本机 `ps`），这是该通道已知的、无法消除的暴露面。
3. **提示词集中注册、页面可改。** `scripts/lib/prompts.js` 7 条内置（2026-10-20 起 8 条，见下节）+ `config.json` 覆盖层（整段替换语义、
   baseHash 409 冲突、写前备份、回读校验）；`reply.suggest` 标 `engine:'local-only'`。白名单输出校验留在原调用点不动。
4. **本地技能按 MCP 同款四维分类呈现。** `scripts/lib/skills.js`（来源 / 生效性 / 状态 / 可复用性），只读扫描，
   绝不 enable/disable；断链（broken-link）是一等状态。技能复用通道（`--tools Skill`）默认关，
   需 `config.ai.skillReuse` + 白名单，且只有 prompt-only 类真正可复用。
5. **SSE 与通知只出元数据。** `reply-candidates` / `reply-ready` 只带计数与 id；入消息中心的通知只带
   会话名 + 时间 + 紧急度。日志只记 `hash + len + ms`。

## 2026-10-20 决策：待回复 → 当日任务项（识别层）

用户原话：「聊天里的待回复太多了，需要将待回复内容识别一下，形成任务项：哪些客户的问题没有人跟进，
哪些客户问题需要我介入，有些@我但是有其他人支持了的也不需要我回复，形成当日任务项放到驾驶舱。」
识别方式由用户拍板：**规则预筛 + 批量本机 AI**（`scripts/lib/reply/triage.js`）。

1. **规则层只砍确定的。** `ruleOf` 砍内部群（【内】前缀 / 名字含周会例会复盘 / 测试群）、同事单聊
   （「阿里云…」开头或带 `-BTE-` / `-TAM-` 岗位标记）、机器人播报、已判寒暄；**客户群与客户单聊永不被规则丢弃**
   （带 custKeys 或【客】前缀即豁免），拿不准一律交给模型层。已知取舍：没绑客户键、名字又含「周会 / 例会 / 复盘」的群
   会被当内部群砍掉——把群写进 `tools/wechat_groups.json` 绑上客户键即豁免。
2. **模型层批量判桶。** `chunkSize`（默认 6）条会话共用一次调用，每轮上限 `maxPerRound`（默认 12）条，
   按「紧急度优先、同紧急度里等最久的排前」送判。规则算出的**线索**（客户方最后一条之后我方有没有人接话、
   发言人属我方 / 客户方 / 身份未定）写进批次素材，由模型结合正文判——「同事说了句话」不等于「已支持到位」，占位式回应不算。
   桶口径：`me` 需我介入 / `nobody` 无人跟进（附建议接手人）/ `handled` 他人已支持（含「@我但有人代答」）/
   `none` 通知寒暄或在等对方 / `internal` 仅规则层产出。驾驶舱只摊 `nobody` + `me`。
3. **发言人归属四源，都不猜。** 本体 `person.role`（be / collaborator = 我方，contact = 客户方）、钉钉快照该会话的
   `btePersons`、客户组织架构导入表人名、显示名形态；分不出来记 `unknown` 并如实写进素材，宁可说「身份未定」也不硬归边。
4. **接手人只认本体名单。** `owner` 只能从 `enrich.whoAndProducts` 派生的「可指派」名单里原样照抄，
   模型给名单外的名字一律丢弃（防编造派活）；非 `nobody` 桶不带 owner。
5. **同一套隐私边界，不可放宽。** 会话正文只在内存流转（拼进 prompt 走 stdin），不落盘、不进日志
   （日志只记计数与 fp hash）；判定**结论**（桶 / 标题 / 理由 / 接手人）落 `OW_HOME/reply-suggest.db` 的 `triage` 表
   （PK = 会话指纹 fp，0600、仓库外、上限裁旧），**不存输入上下文**、不进 `data/` 快照；
   `localOnly:true`，本机引擎缺失即整轮硬失败 `no_local_engine`，驾驶舱随之整块隐藏（未配置即隐藏）。
6. **成本与调度。** 按 fp 缓存（对话推进 fp 才变），稳态下大多数轮次零模型调用；钉钉取线程要跑 dws 子进程，
   故串行且只在识别轮里发生，绝不进 60s 的候选聚合轮询。桥内 worker（`scripts/lib/live/triage.js`）默认 15min 一轮、
   首启延迟 2min、单飞、指数退避（上限 30min）；`no_local_engine / no_candidates / quiet_hours / busy` 属跳过而非失败、不退避；
   调度参数不混进业务 cfg（`RUN_KEYS` 投影）。手动 `POST /reply/tasks/run` 不 await、不套 `locked()`
   （一轮可达数分钟，占住 BUSY 会拖停刷新与监督器），撞车回 `busy` 而不排队，跑完补一条 `manual:true` 的 SSE；
   SSE `triage-tasks` 只带计数，计数签名没变不推。开关：`OW_TRIAGE=off` 或 `config replyAi.triage.mode=off`。
7. **状态位与去重。** `POST /reply/tasks/state`（done / ignored / todo）落 `triage.state`，并同步把消息中心那条候选
   `dismissedAt` 打上 / 解除，免得同一件事在两处各 nag 一次（`dismissedTtlDays` 到期自动解除）。
   当天已忽略的会话，新指纹继承 `ignored`、当天不再冒出（`listTriage` 按 day 取，隔天重新判）；
   `done` 不继承——处理完之后客户又提新问题，那是新任务，必须重新出现。
8. **任务视图纯读，无模型、无 dws。** 驾驶舱「今日任务」吃 `triage.tasks()`：以**活着的候选**为主键 join 判定结论，
   会话已回掉 / 已超窗口的自然不再冒出，不留隔夜僵尸任务；同桶内低置信垫后。前端只做展示派生
   （分组 / 标签 / 等待时长 / 「N 条待回复 → M 项任务」的过滤账），在 `assets/models/cockpit-model.js` 的 `taskFeed`；
   点卡片深链 `msgcenter.html#reply=<id>` 定位到那条候选。

## 2026-10-21 决策：待回复判定层切换百炼决策模型

用户要求「自动回复部分切换为决策模型，通过百炼 CLI 方式引入」。两项拍板：**判定层允许出机**（10-18「正文永不出机」
的唯一例外），**决策层全切**（worker 聚合后对新出现 / 对话推进的候选批跑判定，提醒过滤对全量候选生效）。
建议**正文**生成不动，仍是本机 QoderCLI 硬失败。

1. **两层分离。** 判定层 = 百炼 `decision-model-preview`（`scripts/lib/reply/decide.js` 经 `bl decision` 调用，
   一次前向出概率与档位，不生成文本）；文本层 = `reply/suggest.js` 的 `engine:'qodercli', localOnly:true`，
   本机引擎缺失即 `no_local_engine`，**不回落 DashScope**。决策未配置 / 调用失败只旁路，规则层结论保留，不挡候选聚合。
2. **出机素材只此一处。** `buildState` 组装：对方最后一条消息（微信 `_last`，仅内存；钉钉只读当日快照的脱敏摘要）
   截断 `maxMsgChars`（默认 400）+ 会话元数据（渠道 / 会话名 / 单聊群聊 / @我 / 等待天数 / 发言人 / 规则理由）。
   请求 JSON 走 stdin（`--request-file -`），不进 argv；key 只经子进程 env（`config.childEnv()` + `DASHSCOPE_API_KEY`），
   不进 argv、不进日志、不落盘。判定结论（概率 / 档位 / model / ms）落候选文件白名单内的 `state.decided`。
3. **判定口径沿用用户拍板。** `needReply` / `courtesy` / `hasQuestion`（noul）+ `urgency`（score）；
   P(需回复) ≤ 0.2 或 P(寒暄) ≥ 0.75（且 P(需回复) ≤ 0.5、P(提问) < 0.6）→ 无需跟进、可稍后（不提醒）；
   P(提问/求助) ≥ 0.6 → urgent（客户问句没人回 = 紧急）；low/mid 超龄（单聊 ≥5 天 / 群 ≥2 天）记 overdue 沉底；
   钉钉 @我 因决策侧只有摘要，保底 high、不沉底。
4. **成本与调度。** 按 `state.decidedFp` 缓存，指纹变化才判；每轮 `maxPerTick`（默认 6）条、并发 2、
   失败 10 分钟内不重试（`state.decideFailAt`）；取不到最后一条消息的候选跳过不判。失败也要落退避位：
   候选签名没变时仍按 `dirty` 写盘。`OW_REPLY_DECIDE=off` / `config replyAi.decision.mode` 可关停。
5. **状态面。** `/reply/candidates` 的 engine 增 `decision{ready, key, workspaceId, model, note}`；
   worker `state()` 增 `decided / decideTried / decisionEngine`；设置页「待回复判定（百炼决策模型）」可切
   mode / 业务空间 / 每轮条数；二进制走 `config.bins.bl`（env `BAILIAN_BIN`）。
   key 由用户本人 `bl auth login --api-key`（存 bl 自有配置，工作台 `blAuthStored()` 只查存在性、永不读明文，
   spawnBl 不注 env 由 bl 自取）或 `node tools/credctl.js set llm-api-key` 录入（agent 不过手明文），
   未录入时 `ready=false`、设置页给安装/录入提示。
   端点显式拼 `https://{空间}.{region}.maas.aliyuncs.com`（bl 配置里的出厂 `base_url` 指向 dashscope 主站会 404）；
   key 与空间错配报 403 `Workspace endpoint access denied`，key 自属空间过认证后未开模型才报 400——两码可区分归属与开通。
6. **隐私边界其余未松。** 上下文、建议草稿、发送审计、SSE / 通知、日志仍只出元数据与计数；
   决策素材不落盘，候选文件仍走 `ITEM_FIELDS` 白名单。

## 2026-10-21 决策：待回复直达 · 建议 3 路并行 · 收件箱不封顶

用户要求「待回复部分需要支持直接跳转，AI建议回复目前太慢了，需要支持并行，不要限制收件箱」。三项拍板：

1. **直达 = 客户端优先 + 站内兜底。** 钉钉有数值 cid 深链（`dingtalk://dingtalkclient/page/<conversation|singleconversation>?cid=…`）
   就直达客户端会话，没有则退 `dingtalk.html?conv=<openConversationId>#today`；微信没有「定位到具体聊天」的公开深链，
   `weixin://` 只负责唤起客户端，站内另给 `wechat.html?conv=<会话 id>#ledger|#mine`（群→台账、单聊→与我有关）。
   两个站内页都消费 `?conv=`：钉钉今日活跃表行加 `data-conv-id`，微信台账 / 与我有关行加 `data-id`，
   首渲染后滚动到该行并高亮 2.4s；只定位一次，SSE 局部重渲染不再抢滚动位置。
   链接护栏：客户端深链必须过 `dtConvUrl` 白名单正则（不过 `safeUrl`，否则会被打成 `#`）；站内 URL 一律过 `safeUrl`。
   目标会话不在当日列表（钉钉）或 90 天窗口（微信）时只落到页面、不定位，不伪造命中。
2. **建议并行 3 路。** `reply/suggest.js` 的全局串行链改为并发池：`maxParallel=3`、`maxQueue=9`（3 路在跑时最多再等三波，
   超出回 `rate_limited`），同一会话仍由 `inflight` 单飞；页面侧 `RP.busy` 按候选 id 置忙，多个条目可同时出骨架屏。
   页面 `POST /reply/suggest` 等待上限从 200s 提到 600s，按单条 120s 超时兜住最坏排队。隐私边界不变：
   仍是本机 QoderCLI `localOnly:true`，引擎缺失即 `no_local_engine`，**绝不回落云端**。
3. **消息明细收件箱不设条数上限。** 删除 `notify` 的 `INBOX_LIMIT`，`writeInbox` 全量落盘，旧消息不再被裁掉；
   铃铛 `/notify/state` 仍只回最近 50 条控体积，明细页 `/notify/items` 全量返回、筛选分页在端上做。
   `data/notifications/inbox.json` 仍是桥侧唯一写者、原子写；标已读只动 `read` 位，不删条目。
   注意口径：取消的是**消息明细**上限，待回复候选仍保留自己的 `maxItems: 60`。

## 2026-10-28 决策：CRS 报备自动化（草稿 → 人工确认 → 宿主任务队列）

客户开始要求提报 MaaS 资源报备，用户要求「自动回复和客户运营页面的资源报备，增加基于 crs-demand-mcp 的自动报备能力」。
三项拍板：**自动化到「草稿 + 人工确认提交」为止**、**写 CRS 走宿主任务队列**、**四个入口全接**
（自动回复侧 / 生命周期报备缺口 / 报备任务面板 / 定时自动扫描）。

1. **为什么不能由桥直接写。** 桥自持 token 调 CRS 恒 `[403/1008]`；合规模型限制只有 Qwen 系列能调（他型 `[403/1051]`）。
   因此桥只维护**本机队列**，真正写（validate → 建单 → 提交）由 Qoder 宿主按
   `tools/prompts/qoderwake_crs_autofile_prompt.txt` 执行，结果用 `node tools/crs_jobs.js result` 或
   `POST /crs/job/result` 回写。桥代码里没有任何 CRS 工具名，`test/crs_model.test.js` 继续做全仓零引用护栏。
2. **状态机与硬闸门。** `OW_HOME/crs-jobs.json`（0600、仓库外、不入快照）：
   `draft --人工 confirm===true--> queued --宿主 claim(30min TTL)--> claimed --回写--> submitted | failed`；
   `queued --人取消--> cancelled`；失败/取消可 requeue，已建单未提交的带 `resume:{demandId,phase:'submit'}` 只补提交。
   没有 `confirm===true` 绝不入队；同客户同模型（`fp = customerKey|model`）同时只允许一条活跃任务；
   回写对终态幂等：同 demandId 返回 `replay`，换单号 / 已取消返回 `conflict`。
3. **字段抽取与隐私。** `assets/models/crs-file-model.js`（UMD，页面与桥共用）：规则层只抽能确定的事实
   （模型 / RPM·TPM·并发·队列·日 Token / 上量时间 / 报备原因），**不抄群消息原文**；场景由 `composeForm`
   用结构化字段合成（`限流·提额；申请 RPM 3,000；期望 2026-11-01 上量`），AI 块或人填了以填的为准。
   入库前 `normalizeForm` 白名单，消息正文 / 会话字段一律丢弃；必填 = 客户全称 + bpid + 模型 + ≥1 额度，
   uid / rateLimitType / 场景只是警告（宿主可现查或按 enum 映射）。
   额度识别按「数字与键就近认领」：`3000 rpm、tpm 200000` 与 `rpm 500 tpm 200000` 都不串值；空额度不得被当成 0 额度。
4. **四个入口。** ① 消息中心「待回复」：候选带结构化 `crs` 块时给「生成报备草稿」，只传客户键 + 结构化字段，不回传正文；
   ② 生命周期 D·MaaS「报备缺口」行：点「生成草稿」建草稿并跳「报备任务」；③ 「报备任务」面板：草稿字段行内补齐 →
   确认并加入队列（`window.confirm` 明确「提交后不可撤回」）/ 删除，执行记录可取消、失败可重试；
   ④ 定时扫描：桥内 `crs` worker（默认 6 小时，`lifecycle.crs.autoScan` 可关）只建草稿、绝不自动排队。
5. **客户端口径。** 面板挂在 `cap crs` 下，桥离线时给「连接本地服务」入口；`/crs/view` 一次拿草稿 + 任务 + 统计，
   入队 / 取消 / 重试后桥发 `crs-jobs` SSE（只带计数），页面收到即重读队列。页面不直连 CRS、不自动提交、不撤回 / 不取消报备单。

## 2026-10-31 部署：MacMini 主节点 + 两机快照互通

办公网 MacMini 常开且能直连内网系统，因此承担主节点：供页面、跑联网刷新组、跑完整桥。
MacBook 保留完整本地可用性，只生产「离不开本机文件」的快照并与 MacMini 互推。

```
MacBook  runtime: 本地组 + wechat/crs 桥 worker + 本地 AI
MacMini  runtime: 联网组 + 全量桥 worker + serve.js(登录页 / 设备权限 / 静态 / /bridge 反代)
         数据：LOCAL_FILES(MacBook) ⇄ NETWORK_FILES(MacMini)，LAN rsync 优先、OSS 兜底
         永不跨机：_site/_caps/data/health/sysstatus/demo_alias/logaudit/*.state.json + 桥实时产物
```

- **前端同源桥**：`serve.js` 在 HTML 注入 `window.OW_REMOTE=1`、`window.OW_BRIDGE_BASE='/bridge'` 与当前设备权限；
  `core.js` 有 base 时只探同源 `/bridge/health`，不再盲探访问者自己的 `127.0.0.1:8765–8769`。
  账号菜单与右上角远程徽标直达 `access.html` 设备台账。
- **访问控制**：本地账号登录页 + HttpOnly 会话；设备台账持久化 `access.json`（只存令牌摘要）。
  本机回环登录默认可写，远端设备默认只读，写权限逐台授予；可信设备可免密，注销/kick 立即清会话与信任。
- **服务边界**：`bridge.js` 仍只 bind `127.0.0.1`；`serve.js` 对外只暴露登录后的静态与反代，
  静态仅出 `pages/ assets/ data/`（`.json` 不出），反代剥离 `Origin/Cookie/Authorization/Referer`、
  改写 Host 为回环、补 `X-Open-Workbench`，SSE 与 Range 原样透传，不返回 CORS 头。
- **同步**：`tools/sync/snapshot_sync.js` 用 manifest + 逐文件 sha256；接收端先落 `data/.sync-tmp-*`
  校验后再 rename；`tools/sync/role.js` 一条命令写两机刷新组与 `~/.open-workbench/sync.json`。
- 部署步骤、P0 排雷（Chrome TCC / dws esa / kunpeng / 16GB 负载）与回滚见
  [MacMini 部署手册](business/macmini-deploy.md)。

## 2026-11-01 决策：三线改造（账本+闸门 → observe 干跑 → Job 化+看门狗）

借鉴 DeepSeek Harness Super-agent 的三条纪律——**可审计工作对象 / 注意力当预算 / 监督在主循环之外**，
明确不抄多智能体拓扑。分三期落地，设计决策与刻意不迁移清单见 [three-lines-plan.md](three-lines-plan.md)。
「必须你行动」聚合面（GET /attention + 消息中心主块）落地后经用户评估撤除——注意力收口由消息中心
既有「待回复 / 消息明细」与铃铛承载；observe 干跑保留。

```
data/ledger/*.jsonl（统一账本，append-only，HOST_ONLY 永不同步）
   ↑ reply每轮/每条判定 · stale pick/熔断/补刷 · today扫描/通知指纹 · crs状态迁移 · would_act · watchdog结论
   │
P1 observe 干跑（reply.notify/report.reminder）    P2 OW_HOME/jobs.json（长任务队列 + 资源租约）
   （/attention 聚合面已撤）                          → live/jobs.js 调度（BUSY 零交集）
                                                   → watchdog.js 确定性 stalled 判定
```

- **账本边界**：`data/ledger/` 记「为什么做/不做这个决定」，`logs/actions.jsonl` 记「命令成没成」；
  账本整行过 `logaudit.redact`，正文与 convName 永不过 redact；写失败静默不打断业务。
- **准入闸 admit**：reply.notify 规则层判定走权威档（与旧逻辑等价，`OW_ADMIT=off` 逃生舱）；
  decide/stale 等复杂闸暂只记账不改判定（金丝雀）。新数据源须先过 admit 再谈模型。
- **observe 干跑**：规则级 act|notify|observe，observe 只记账 would_act（白名单在 config.sanitize 收紧）。
- **长任务队列**：kind 命名空间化（reply.triage.run / crs.scan / report.weekly）；资源租约同资源串行、
  异资源并行（上限 maxConcurrent）；租约过期 attempts+1 重派、耗尽进 stalled 交看门狗；
  与全局 BUSY 零交集——refresh/login 类共享写动作绝不进 jobs。
- **进度看门狗**：四条确定性信号（stalled job / 同源连续失败 / 刷新锁卡死 / worker 持续 error），
  不调模型；结论写账本，默认不进消息中心（`watchdog.notify:false` 可开）。
- **刻意不迁移**：reply.suggest 自管队列、/ask/stream 流式、crs_jobs 外部宿主队列、magpie 均不动。

## 验证

```bash
node scripts/refresh.js     # 全链路刷新，各源独立 status，快照齐全
node -e "console.log(require('./scripts/lib/reply/decide').engine({}))"   # 待回复判定层就绪度（bl / key / 空间，不含 key）
node --check assets/components/core.js && node --check assets/pages/lifecycle.js
python3 -m py_compile tools/fetch/ppl_fetch.py
node tools/crs_jobs.js list && node tools/crs_jobs.js drafts   # 报备队列（OW_HOME，仓库外）
npm test                    # 含 bridge_auth / userspace / whoami_parse（python3 unittest）
# 浏览器依次检查八页 + profile / settings；重点回归 workflow 分类筛选、lifecycle 五个 Tab、agents iframe、侧栏收起展开与头像菜单
npx oxlint assets scripts   # 按需 lint（零依赖，无需安装）
```
