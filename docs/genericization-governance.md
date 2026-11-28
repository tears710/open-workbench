# 非通用内置能力治理清单

> 用途：记录「换一家公司、换一个岗位、不安装任何外部内部平台之后仍不成立」的能力，作为通用化治理依据。
> 判定口径：**换一家公司、换一个岗位、不安装任何外部内部平台之后，这项能力是否仍然成立**；不成立即记为「非通用」。
> 证据来自运行注册表导出、页面 / 脚本引用检索与分发规则阅读。本文已脱敏：不写具体内网域名、个人账号与凭据。
> 计数以 `assets/models/datasource-model.js` 实测为准（当前 56 源 / 24 组 / 30 能力），并由 `npm run lint:counts` 校验。

## 一、结论先行

1. 注册表实测 **56 个数据源 / 24 个刷新组 / 30 项能力**；本文与 `docs/data-inventory-and-governance.md` 统一采用该口径。
2. 24 个刷新组里，只有 `data`、`todo`、`ontology` 3 组可算通用底子；**21 组绑定客户经营、售前、组织经营或特定办公产品**。30 项能力里，**26 项是业务或特定产品口径**，通用能力只有 `probes`、`kb`、`todo`、`ontology` 4 项。
3. 首次启动就会暴露组织身份：入口注册表无条件注入 16 个入口（含多个内网域），环境矩阵再列 5 组内网平台卡，身份默认值仍绑定组织 OA、组织头像服务与内网 Cookie 域。
4. CHANGELOG 已写明「客户经营 / 目标战略等专题域的页面删除，**后端数据能力与 MCP 工具面保留**」。这批后端、刷新组、MCP 工具、skill references 与业务测试，目前仍全部随核心包和桌面安装包分发。
5. 插件体系目前只能承载「页面 + 只读 `data/` 文件」，**不能承载刷新组、桥路由、MCP 工具和定时任务**。这是业务后端一直收不走的根因，不是简单的目录搬迁问题。
6. `ask`、`msgcenter`、`reply-workflow`、`pet`、`intel` 等业务口径页面没有对应的控制能力（cap），按现有规则**默认常显**；`intel` 还在 `PAGES` 里引用了注册表中不存在的 `cap: intel`。
7. 业务残留代码量较大（CRS、台账、生命周期、OKR 进度、读书与电子书等），以及只剩注册表 / 架构页引用的业务刷新组。
8. CHANGELOG 曾声称「移除战役、拓新、台账、OKR、PPL 等组织内业务术语」，但 `plugins-model.js`、注册表、首页、问答、待办里仍大量存在这些术语。**文案治理只完成了一层导航，没有完成数据与页面内部。**

## 二、处置口径与优先级

| 代号 | 处置 | 适用场景 |
| --- | --- | --- |
| A | 迁出为可选业务包 / 插件 | 能力本身有价值，但不属于通用底座；需要独立安装、独立数据面 |
| B | 删除 | 无页面消费、无维护价值、或已被新实现替代 |
| C | 配置化 | 能力通用，但默认值绑定了组织；改成空默认 + 用户配置 |
| D | 降级为示例 | 只保留演示或文档示例，不进入默认运行时与分发 |
| E | 仅改文档 / 命名 | 行为已基本通用，只剩文案、口径或数量漂移 |

优先级：

- **P0**：首次启动或对外分发即可见，涉及组织身份、内网入口、隐私边界。
- **P1**：核心常驻行为仍绑定业务，影响「通用工作台」的产品定位，但可通过开关或拆分解决。
- **P2**：残留代码、一次性管线、文档与测试维护成本，不影响主路径但会持续误导。

## 三、P0：首次启动与分发边界

### G-01 公共入口硬编码，且无条件注入

- 证据：`assets/models/datasource-model.js` 的 `PUBLIC_ENTRIES`；`entries()` 直接拼接公共入口与站点入口；`assets/components/core.js` 的 `ENTRIES` 同时供 ⌘K、`env.html` 与侧栏消费。
- 现状：四组 16 个入口，包含多个外部内部平台与内网域；注释写的是「组织员工通用」，对任何其他用户都不成立。
- 处置：**C + D**。核心默认 `[]`；示例移到 `config/entries.example.json` 或业务包；演示模式才注入演示入口。
- 验收：全新 `~/.open-workbench` 首启，⌘K「入口」为空；核心代码检索不到内网域。

### G-02 环境平台矩阵硬编码

- 证据：`datasource-model.js` 的 `envSections`，5 组平台卡；健康修复文案写死平台名。
- 现状：内网、云控制台、客户情报、协同知识、本地助手等分组，包含多个内网平台，以及「浏览器打开某内网域续期」的修复指引。
- 处置：**A + C**。核心只保留「用户自定义链接」和通用探针；平台矩阵随业务包安装；修复文案由数据源元数据生成，不再写死域名。
- 验收：`env.html` 在空配置下只显示通用探针与用户入口；`envSections` 长度归零或来自配置。

### G-03 身份默认值绑定组织 OA

- 证据：`scripts/lib/identity.js`（`DEFAULT_LOGIN`、组织头像模板）、OA 模式回填；`scripts/lib/config.js` 默认 Cookie 域为组织内网域；`scripts/lib/profile.js` 同样兜底；`assets/pages/profile.js` 的 `OA_FALLBACK`。
- 现状：身份模块已有 `generic` Provider，测试也覆盖了通用身份，但默认值、头像模板、Cookie 域和页面兜底仍是组织专用。
- 处置：**C**。`provider` 默认 `generic` 且登录地址为空；头像模板为空；Cookie 域默认 `[]`，由用户配置或登录域名推导；组织域匹配改成配置驱动的通用匹配。旧配置做一次迁移。
- 验收：全新用户个人中心不出现组织 OA / 组织头像；核心身份相关文件检索不到内网域。

### G-04 平台判活清单随核心分发

- 证据：`config/platforms.json` 的 5 个平台，`usedBy` 指向业务能力组；`tools/fetch/gen_sysstatus.py` 按此执行 Cookie 判活。
- 现状：一个通用安装包默认携带内网平台域名、续期地址和接口判活规则。
- 处置：**A**。移到业务包或 `config/platforms.example.json`；核心只保留用户自定义 `probes`。
- 验收：`config/` 下无内网域名；健康页的内网平台行只在业务包启用后出现。

### G-05 Logo 上传默认落到个人 OSS 桶

- 证据：`scripts/lib/brandlogo.js` 的 `DEFAULT_BUCKET`（维护者个人账号）与默认地域；缺少配置时静默回退到该桶。
- 现状：任何用户使用品牌 Logo 上传，都会尝试写入维护者的个人 OSS 桶；这既是非通用默认值，也是隐私 / 费用边界问题。
- 处置：**C**。删除默认桶；未配置 `OW_LOGO_BUCKET` 时禁用上传并提示配置，而不是静默回退。
- 验收：不配置时上传入口禁用；代码中不存在个人桶名。

### G-06 Skill 包整体面向单一岗位

- 证据：`skill/SKILL.md` 的描述与正文面向特定岗位；`skill/references/` 约 20 份业务域说明（客户 / OKR / PPL / 拓新 / 战役 / 报备 / 协作工具 / 案例等）；`skill/init-skills/SKILL.md` 依赖多个宿主技能。
- 现状：`npm run skill:install` 默认安装的是业务版 Skill，不是通用安装 / 诊断 Skill；桌面 payload 也包含整套 references。
- 处置：**A**。拆成 `skill/`（安装、升级、doctor、插件、MCP 通用面）与 `skill-packs/business/`（业务 references 与宿主依赖）；默认只安装前者。
- 验收：默认安装后的 Skill 不出现客户 / OKR / 协作工具业务指令；业务包需显式安装。

### G-07 README 与主文档仍以单一岗位工作台为产品定义

- 证据：`README.md` 标题与快速开始、能力介绍大量围绕单一业务场景；`docs/data-inventory-and-governance.md` 大部分是客户经营数据清单。
- 现状：代码层已经开始通用化，对外叙事仍是「某岗位个人工作台」，新用户无法判断通用边界。
- 处置：**E + D**。README 重写为通用定位与 10 分钟快速开始；业务场景迁到 `docs/business/` 或业务包内；保留本审计文档作为治理依据。
- 验收：README 首屏不出现组织名、内网平台与岗位名；通用快速开始可在无任何业务数据时跑通。

## 四、P1：核心常驻路径仍绑定业务

| ID | 位置 / 证据 | 现状与影响 | 处置 |
| --- | --- | --- | --- |
| G-08 | `datasource-model.js` 健康键与修复文案；`scripts/lib/caps.js` 的平台提示；`assets/pages/health.js` | 健康检测内置多个业务平台键，修复文案写死内网域；通用用户看到一堆无法处理的红色项 | **A/C**：核心只保留桥、Node、配置、插件、数据新鲜度；业务健康键随包注册 |
| G-09 | `datasource-model.js` 的 `groups/sources/caps`；`npm run init`、`refresh --only` | 21/24 组、26/30 能力为业务或产品口径；空配置下 `datasource` / `arch` 页仍展示全部 56 个源，等于把业务地图当产品说明书 | **A**：拆「核心注册表 + 业务包注册表」；`datasource` 只显示已启用能力；未安装业务包不出现其源 |
| G-10 | `scripts/lib/{crs,presales,report,twin,waker,wechat,reply,notify,oppty,pet,magpie}` 等 | 页面删除后后端仍常驻：报备、方案工坊、日报 / 周报、数字分身、本地助手、微信、待回复、通知分发、商机、小橙、Magpie | **A**：按业务包懒加载；桥启动只注册核心路由；业务 worker 仅在包启用时启动 |
| G-11 | `scripts/lib/mcpserver/tools.js`、`keys.js`、`live/registry.js`、`router/index.js` | 默认 scope 含 `live` / `report`，暴露客户、OKR、项目、协作文档、周报；instructions 明写业务对象；Router 内置业务任务 | **A**：核心 MCP 只留 `snapshot/kb/meta/task` 与通用任务；业务工具由独立 MCP 模块注册 |
| G-12 | `assets/models/plugins-model.js`；caps 注册表 | 插件市场描述仍是客户盘面 / 协作工具 / 微信 / 案例库；`ask/msgcenter/reply-workflow/pet/intel/env/health/datasource/logs/arch` 无 cap，按规则默认常显；`intel` 的 cap 在 `PAGES` 中存在但注册表缺失 | **C**：业务页面补 cap 或默认 `off`；插件描述中性化；补齐或删除 `intel` cap |
| G-13 | `pages/index.html`；`assets/pages/home.js`；`assets/models/cockpit-model.js` | 驾驶舱仍以客户 GAAP、业务日报 KPI、重点客户、战役机会、群聊 @我为主；通用用户首屏没有「任务 / 文档 / 日程」的通用叙事 | **A**：驾驶舱拆为通用卡片 + 业务包卡片；业务块按 cap 隐藏，而不是有数据就渲染 |
| G-14 | `scripts/lib/ask/classify.js`、`scripts/lib/ask/retrieval.js` | 问答判型固定为「目标进度 / 案例方案 / 客户与项目 / 协作关系」，检索会读业务快照 | **A**：核心问答只保留知识库 / 快照 / 本体通用域；业务判型与检索器随包注册 |
| G-15 | `assets/pages/msgcenter.js`、`assets/pages/reply-workflow.js`、`scripts/lib/reply` | 站内消息中心只接特定 IM；含业务报备草稿、外部发送与深链白名单 | **A**：抽通用「待回复」通道接口（仓库已有 `scripts/lib/im`）；各 IM / 报备通道作为实现 |
| G-16 | `assets/pages/todo.js` | 待办来源固定为 reply / atme / chat / approval / task / dcard / feishu / oppty / devata；通用待办没有「本地任务 / 邮件 / 日历」适配器 | **C**：改为适配器驱动；核心内置本地任务，IM / 审批 / 业务来源由适配器注册 |
| G-17 | `scripts/lib/ontology/adapters/{dingtalk,wxdump,wxprecheck}.js`；`ontology` cap | 「个人本体」本身通用，但摄取通道只有特定 IM 与本地库；无数据时页面仍常显 | **A**：本体核心保留实体 / 关系 / 约束 / overlay；IM 适配器随 IM 包安装 |
| G-18 | `pages/cases.html` 五库切换；`cases/industry/qwc/intel/ipd/pet` 页面 | 案例库含 Code / OSS / 行业专题 / 产品案例 / 案例索引；部分库绑定特定办公产品；`ipd` 随仓库分发；`pet` 绑定特定技能；`intel` 无 cap | **A**：案例「壳」可留通用；五个库各自成包；`ipd` 不默认随仓库分发 |
| G-19 | `assets/models/{cases,cockpit,opportunity,industry,qwc,qwc-decks,casehub,case-index,atoms}-model.js` | 9 个业务模型仍被页面直接引用；`atoms-model` 内含客户 chip、IM 深链、消息类型 | **A**：随页面一起迁包；核心只留通用数据模型 |
| G-20 | `package.json` scripts：`okr-*`、`worklog*`、`business:sync*`、`custfiles/leads/ainews/relations`、`cases/case-index/casehub/lingyun/ipd/crs/dingtalk:*`、`dttask:*`、`notify:*` 等 40+ 项 | 通用安装包暴露整套业务命令；用户无需这些命令也会看到 | **A**：业务命令迁到包内 `package.json` 或 `ow pack run`；核心只留 refresh / doctor / demo / bridge / release |
| G-21 | `tools/*.example` 共 27 个 | 模板字段就是组织口径：战役区域、看板、客户短名、OKR 挂载、周报节点、通知台账、IM 监听、导入等 | **A/D**：业务模板随包；核心示例只留通用 `config` / `probes` / `entries` |
| G-22 | `scripts/lib/demo-snapshot.js`、`data/*.example`；`npm run demo` | 演示数据仍是客户 GAAP、业务日报、战役、IM 会话；演示会把业务术语当成产品第一印象 | **D**：重做一套通用演示（任务、文档、日程、IM 通用消息、知识库）；业务演示随包 |
| G-23 | `test/` 中按文件名归类的业务用例（aitable / cases / cust / crs / ledger / okr / ppl / presales / reply / twin / waker / wechat / worklog / team / todo / ontology / pet / ipd / qwc / industry / oppty / dttask / minutes / wxkey / learn / ebook / report / notify / dingtalk 等） | 业务测试与核心测试同目录、同 `npm test`；删除或迁出业务代码会被测试门禁挡住，形成「代码不敢删」的锁 | **A**：拆 `test/core` 与 `test/packs/*`；核心 CI 只跑通用面，业务包各自跑 |
| G-24 | `scripts/lib/campaign.js`、`scripts/lib/oppty/inbound.js`、`assets/models/workflow-model.js`、`scripts/lib/custorg.js` | 看板 URL / ID 写死；内部商机识别正则含组织专有产品名；`workflow-model` 是单一岗位生命周期方法论；客户组织树按组织口径 | **A**：全部随业务包；核心不保留岗位方法论与组织识别规则 |
| G-25 | `docs/business/*.md`、`docs/archive/` | 业务设计文档与通用架构文档混在 `docs/`；`docs/archive/` 还豁免隐私扫描，容易沉淀过期组织信息 | **E**：已迁 `docs/business/`；归档目录加「仅历史」标识与定期清理（见 `docs/archive/README.md`） |
| G-26 | `scripts/lib/desktop/index.js` 的 `wanted()` | payload 只过滤 `data/` 与 `tools/*.json`，不过滤业务 `scripts/tools/skill/plugins`；通用安装包实际携带全部业务后端与业务 Skill | **A**：按包清单生成 payload；默认包只含核心目录；业务包单独构建 |
| G-27 | `assets/data/learn-books.js`、`assets/models/learn-model.js`、`test/learn_model.test.js` | 跟踪文件里写着个人目标与读书数量；对应页面已不存在，但测试仍强制该契约 | **B**：删除书目数据、模型与测试；个人目标不入仓库 |

## 五、P2：残留与维护成本

| ID | 位置 / 证据 | 现状 | 处置 |
| --- | --- | --- | --- |
| G-28 | `custusage`、`custfiles`、`ainews`、`relations`、`ledger` 组；对应业务快照全局变量 | 无专属页面；引用只剩注册表、拓扑与刷新脚本。`presales` / `crs` / `strategy` / `twins` 也仅被健康、问答或后端间接引用 | **B/A**：无价值的删；有复用价值的随包 |
| G-29 | `crs-model.js`、`crs-file-model.js`、`ledger-model.js`、`okr-progress-model.js`、`lifecycle-model.js`、`learn-model.js`、`ebook-model.js`、`ebook-reader.js`、`learn-books.js` | 合计约 3,400 行，无任何页面引用；`crs-file-model` 只被同样无引用的 `crs-model` 引用；电子书 / 读书整套是已删页面的遗骸 | **B**：整批删除，并同步清理测试与样式 |
| G-30 | `npm run lingyun:import`、`lingyun:media`、`casehub`、`case-index`、`ipd`、`learn:books`、`showcase`、`role` | 一次性 / 个人管线仍保留命令；`showcase` 指向的构建脚本存在，但对应页面已不存在 | **B/A**：删除失效命令；仍在用的迁包 |
| G-31 | `docs/data-inventory-and-governance.md`、`CHANGELOG.md` | 文档与实现曾双向漂移（旧计数 55/23/29；CHANGELOG 声称已完成中性化） | **E**：已按实测 56/24/30 更新文档；CHANGELOG 改为「导航层已中性化，数据与页面内部待治理」并链接本文 |
| G-32 | `plugins/ipd/plugin.json` | 特定岗位方法论作为唯一随仓库插件、默认进入安装包 | **A**：移出默认仓库或改为可下载示例插件 |
| G-33 | `data/*.example` 约 50 个业务快照模板 | 通用演示与业务演示混在一起，新用户不知道哪些是产品自带、哪些是组织模板 | **D**：按包拆分 `data/core` 与 `data/packs` |
| G-34 | `tools/prompts/*`、`scripts/lib/harness`、`scripts/lib/pet`、`scripts/lib/magpie` | Prompt、特定 Agent 产品、小橙人设、Magpie 均绑定特定产品与岗位话术 | **A**：归入 Agent 业务包；核心只保留通用 Prompt 接口 |

## 六、建议治理批次

**第 1 批（P0，先切「对外身份」）**

1. `PUBLIC_ENTRIES` / `envSections` / `platforms.json` 默认清空，示例迁出。
2. `identity` / `config` / `profile` 默认值与 `OA_FALLBACK` 通用化，补旧配置迁移。
3. `brandlogo` 删除个人桶默认值。
4. README 与 `skill/` 拆分通用版 / 业务版。
5. 验收：全新 HOME、无业务数据、无内网环境下，首启只出现通用页面与通用健康项。

**第 2 批（P1，切「默认常驻」）**

1. 业务页面补 cap 或默认 `off`，修 `intel` 的缺失 cap。
2. 驾驶舱、问答、消息中心、待办改「通用核心 + 适配器 / 业务卡」。
3. 桥路由与 worker 改为按包懒加载；MCP 默认 scope 去掉 `live/report`。
4. 把业务测试拆出核心 `npm test`。

**第 3 批（P1/P2，切「后端与分发」）**

1. 扩展插件清单以承载刷新组、桥路由、MCP 工具、定时任务（当前只有只读 `data`）。
2. 业务后端、tools、skill references、业务模板迁入包；桌面 payload 按包构建。
3. 删除 G-28 / G-29 / G-30 的残留。

**第 4 批（P2，收口文档）**

1. 更新数据治理文档的源 / 组数量与能力口径（已完成 56 / 24 / 30）。
2. 业务文档迁 `docs/business/`（已完成），归档目录标注「仅历史」（见 `docs/archive/README.md`）。
3. 建立季度「非通用词」检索门禁（组织域名、岗位名、业务术语），当前为 warning（`npm run lint:terms`）。

## 七、验收清单

- **入口**：全新配置下 `PUBLIC_ENTRIES` 与 `envSections` 渲染为空；核心代码检索不到内网域（业务包目录除外）。
- **身份**：个人中心默认通用 SSO；无组织 OA 地址、无组织头像模板、无内网 Cookie 域。
- **注册表**：核心注册表只保留通用组；`datasource` 页不展示未安装业务包的源；`node -e` 导出计数与文档一致。
- **页面**：无业务数据时，`index / ask / msgcenter / reply-workflow / pet / intel` 不出现业务块或默认隐藏。
- **MCP**：默认 key 的 scope 不含 `live`、`report`；工具列表中无客户 / OKR / 项目 / 协作文档 / 周报。
- **分发**：`.desktop-payload` 默认不含业务 `scripts/lib`、`tools`、`skill/references`、`plugins/ipd`；业务包单独构建并可安装。
- **测试**：核心测试不依赖业务夹具；业务包测试可独立运行；`no_personal` 与 `repo_hygiene` 仍通过。
- **文档**：README 与 data inventory 的数字、定位与代码一致；CHANGELOG 不再声称未完成的治理。

## 八、边界：这些不属于本次治理

以下能力是通用底座，建议保留并继续投入，不要因为「出现在业务场景里」而误删：

- 本地桥的安全模型（回环、`X-Open-Workbench: 1`、CORS 预检）、Cookie 读取的通用通道、凭据加密托管。
- 插件加载、Extension API、数据快照契约、`file://` 零依赖运行、桌面打包与升级。
- 通用 MCP 协议、key / scope / 审计、快照与知识库检索。
- 通知、审批、任务、分享、日志审计、可访问性、国际化外壳、用户空间与设备接入。
- `ontology` 的实体 / 关系 / 约束 / overlay 内核；具体 IM 只是它的适配器，不是本体本身。