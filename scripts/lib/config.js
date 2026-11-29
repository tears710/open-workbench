'use strict';
/*
 * Open Workbench · 系统配置解析（refresh.js / bridge.js 共用，零依赖）
 *
 * 存储：~/.open-workbench/config.json（OW_HOME 可覆盖根目录，测试用临时目录）
 * 优先级：env > config.json > 默认值。resolved() 额外给出每项的来源与可执行文件是否存在，供系统设置页展示。
 * 写入：secureWrite —— 目录 0700、文件 0600，tmp → rename → chmod，避免半截文件与权限窗口。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
/* 刷新组单一登记于 assets/models/datasource-model.js（groups 表），此处派生 */
const GROUPS = require('../../assets/models/datasource-model').groupIds();
/* 域推导（eTLD+1）口径单一登记于 identity.js，供旧配置迁移与 profile / bridge 共用 */
const identity = require('./identity');
/* env 映射：配置路径 → 环境变量名（env 优先，页面上标注“env 覆盖”） */
const ENV_MAP = {
  'bins.a1': 'A1_BIN',
  'bins.dws': 'DWS_BIN',
  'bins.qoderwake': 'QODERWAKE_BIN',
  'bins.python3': 'OW_PYTHON',
  'bins.ossutil': 'OW_OSSUTIL',
  'bins.qodercli': 'OW_QODERCLI',
  'bins.bl': 'BAILIAN_BIN',
  'bins.kunpengTools': 'OW_KUNPENG_TOOLS',
  'bins.magpie': 'MAGPIE_BIN',
  'bins.dsh': 'DSH_BIN',
  'browser.cdp': 'CHROME_CDP',
  'browser.chromeProfile': 'CHROME_PROFILE',
  'browser.browser': 'OW_BROWSER',
  'browser.debugPort': 'OW_CDP_PORT',
  'browser.profileDir': 'OW_CDP_PROFILE',
  'browser.chromePath': 'OW_CDP_CHROME',
  'login.oaUrl': 'OW_OA_URL',
  'login.provider': 'OW_IDENTITY_PROVIDER',
  'login.identityUrl': 'OW_IDENTITY_URL',
  'login.avatarTemplate': 'OW_AVATAR_TEMPLATE',
  'magpie.gateway': 'OW_MAGPIE_GATEWAY'
};
/* MCP 服务 scope 全集（scripts/lib/mcpserver/keys.js 同口径）；默认只读五项，task 需显式勾选 */
const MCP_SCOPES = ['live', 'snapshot', 'kb', 'report', 'meta', 'task'];

function home() { return process.env.OW_HOME || path.join(os.homedir(), '.open-workbench'); }
function paths() {
  const h = home();
  return {
    home: h,
    config: path.join(h, 'config.json'),
    active: path.join(h, 'active.json'),
    users: path.join(h, 'users')
  };
}
function defaults() {
  const hd = os.homedir();
  const groups = {}; GROUPS.forEach(g => { groups[g] = true; });
  return {
    version: 1,
    bins: {
      a1: path.join(hd, '.local', 'bin', 'a1'),
      dws: path.join(hd, '.qoder', 'bin', 'dws'),
      qoderwake: 'qoderwake',
      python3: 'python3',
      ossutil: 'ossutil',
      qodercli: 'qodercli',
      /* 百炼 CLI（判定层，scripts/lib/reply/decide.js）：npm i -g bailian-cli，裸命令名沿 PATH 解析 */
      bl: 'bl',
      kunpengTools: '',
      /* magpie 本地模型网关（Agent 调度页）：CLI 只用于列 agent / 切模型 / 应用 profile */
      magpie: 'magpie',
      /* DeepSeek Harness CLI（插件管理面）：裸命令名沿 PATH 解析，app 安装路径由 lib/dshplugins 自动兜底 */
      dsh: 'dsh'
    },
    /* cdp = 只读探测用的 DevTools 端点；debugPort/profileDir/chromePath 是「工作台专用浏览器」
     * （scripts/lib/cdp.js）：独立数据目录 + 调试端口，免系统权限读取 OA 登录态 */
    browser: {
      cdp: 'http://127.0.0.1:9222/json/list', chromeProfile: 'Default', browser: 'chrome',
      debugPort: 9333, profileDir: '', chromePath: ''
    },
    /* 身份 / 登录默认值（每用户可在个人中心覆盖）：默认 generic——无 OA 入口、无头像模板、无组织域。
     * 需要组织 OA 流程时把 provider 设为 oa 并填 oaUrl；domains 为会话 Cookie 的生效后缀（留空按 oaUrl 推导）。
     * provider/identityUrl/avatarTemplate 见 scripts/lib/identity.js。 */
    login: { oaUrl: '', oaName: '', domains: [], checkUrl: '', provider: 'generic', identityUrl: '', avatarTemplate: '' },
    refresh: { groups, timeoutSec: {} },
    /* 共享会话 Cookie 生效后缀：默认空，由用户在系统设置中显式登记 */
    security: { cookieDomains: [] },
    /* MCP 连接器（scripts/lib/mcp.js）：live = none|effective|all（refresh 时握手范围）；
     * hostWrite 为 false 时拒写 Qoder 宿主配置，只允许写工作台自有登记 */
    mcp: { live: 'effective', hostWrite: false, concurrency: 4, timeoutMs: 25000, liveBudgetMs: 90000, sources: [], import: { scopes: ['live', 'snapshot', 'kb', 'report', 'meta'], target: 'snippet' }, service: { enabled: 'auto' } },
    /* 工作台自有 MCP 登记（mcp.js 的 role=workbench 来源）：与宿主配置并列被发现，不自动生效 */
    mcpServers: {},
    /* 技能来源与引入范围（scripts/lib/skills.js / skillpack）：sources 扩展扫描来源；
     * import 持久化设置页的选择语义（roles 为空 = 全部可选来源，reusability 过滤可复用性） */
    skills: { sources: [], import: { roles: [], reusability: 'any' } },
    /* 接入开关（health 页三类扫描）：kind → { 键: 布尔 }。cli/agent 键＝注册表 k，
     * cookie 键＝域 host。缺省走注册表默认：当前已接入开、扫描发现的新项关。 */
    integrations: { cli: {}, agent: {}, cookie: {} },
    features: {},
    /* 问题反馈（scripts/lib/feedback.js）：auto = GitHub 配齐优先，其次云效 a1 项目空间，最后本地暂存。
     * token 只在桥内提交时读取；configView 只回 masked 视图（hasToken 布尔），绝不回显明文。 */
    feedback: {
      channel: 'auto',
      github: { owner: 'open-workbench', repo: 'open-workbench', token: '' },
      a1: { projectId: '', assignee: '' }
    },
    /* 入站任务审批（MCP scope: task）：confirmKinds 里的 kind 需人工令牌
     * （scripts/approvals.js issue 签发，单次消费）才能入队；默认空 = 不强制 */
    tasks: { confirmKinds: [] },
    /* 插件层开关（assets/models/plugins-model.js）：插件 id → auto|on|off；缺省 auto（跟随能力判定） */
    plugins: {},
    /* DSH（DeepSeek Harness）管理面：home 留空 = $DSH_HOME 或 ~/.dsh；
     * uiUrl 仅接受本机回环地址，用于「打开 DSH 界面」；不存任何 DSH 凭据 */
    dsh: { home: '', uiUrl: '' },
    /* 原子能力开关（assets/models/atoms-model.js）：原子 id → auto|on|off；缺省 auto（依赖能力就绪即开） */
    atoms: {},
    /* 内置提示词覆盖层（scripts/lib/prompts.js）：提示词 id → {text,updatedAt}；缺键即用代码内默认 */
    prompts: {},
    /* AI 调用护栏（scripts/lib/ai.js）：skillReuse 打开且技能名在 skills 白名单内，才把 QoderCLI 的
     * --tools '' 放宽为 '--tools Skill'。放宽面只多 Skill 一个工具，Bash/Read/Write 仍全禁。默认关。
     * engine = auto（QoderCLI 优先，DashScope 兜底）| qodercli | dashscope | magpie；
     * model 为显式通道下的模型名（magpie 走 provider/model）。 */
    ai: { skillReuse: false, skills: [], engine: 'auto', model: '' },
    /* magpie（yetone/magpie）：本地网关 127.0.0.1:3425 统一管理各 coding agent 的模型与路由。
     * dispatch 只跑本机已装 CLI 的白名单运行器，prompt 走 stdin；runtimes 可覆盖内置命令模板。 */
    magpie: {
      gateway: 'http://127.0.0.1:3425',
      dispatch: { timeoutMs: 600000, maxConcurrent: 2, runtimes: [] }
    },
    /* 首启向导状态：done 未完成时各页顶部出引导横幅；steps 记各步骤 done|skipped|pending */
    setup: { done: false, v: 1, steps: {}, completedAt: null },
    /* 钉钉实时面（scripts/lib/live/）：events = 事件长连接宿主（需 dws ≥1.0.62 的 +listen-im 命令面）；
     * today = 当日活跃会话增量扫描（走常登录 dws 的 chat message list-all，不依赖事件订阅） */
    dingtalkEvents: { mode: 'auto', kind: 'at-me', events: 'message' },
    dingtalkToday: { mode: 'auto', intervalMs: 90000, maxPages: 40, overlapSec: 120 },
    /* 分身群事件接线（lib/live/twinfeed.js，OW_TWIN_FEED）：im-event → active 绑定群 → 分身草稿。
     * 默认 off（T1 切片未做真实 QCA 联调，显式 mode:'auto' 才启用）；正文只在内存，账本只记元数据。 */
    twinFeed: { mode: 'off' },
    /* 常驻 worker 节奏键（数据源页「定时任务」tab 编辑；DEF 全集在各 worker 文件，此处只登记页面可改项）：
     * wechatLive=微信快照同步（lib/live/wechat.js，OW_WECHAT_SYNC）、
     * dingtalkTaskAi=钉钉待办 AI 提炼（lib/live/taskai.js，OW_TASK_AI）、
     * dingtalkDttask=钉钉当日台账推送（lib/live/dttask.js，OW_DTTASK）
     * wechatLive 默认 20s 只是兜底：真实时靠 fs.watch 盯 db_storage，库文件一变就补一轮（防抖 1s / 最小间隔 5s） */
    wechatLive: { mode: 'auto', intervalMs: 20000 },
    /* 微信接入（scripts/lib/wechat/）：appPath/containerPath 为空 = 按候选自动定位（OW_WX_APP / OW_WX_CONTAINER 可覆盖）；
     * scanIntervalMs = 本机环境巡检（微信客户端/容器/账号目录变化，仅比对签名，不读聊天内容）；
     * send = macOS UI 自动化发送通道（AppleScript 驱动本机微信），默认关，打开需页面二次确认；
     * disclosure = 自动回复是否追加 AI 披露（默认开，与 twin H4 同口径）。 */
    wechat: {
      appPath: '', containerPath: '', scanIntervalMs: 30000,
      send: { enabled: false, disclosure: true }
    },
    /* Waker 接管自动回复（scripts/lib/waker/auto.js，OW_WAKER_AUTO）：默认 off。
     * 触发由 wechat-sync 事件驱动、intervalMs 兜底；只回最近 maxAgeSec 的消息，
     * 单会话 cooldownSec/maxPerHour 与全局 maxPerDay 限频，命中报价/承诺一律转人工。 */
    wakerAuto: {
      mode: 'off', intervalMs: 120000, maxAgeSec: 600,
      maxPerHour: 20, maxPerDay: 200, cooldownSec: 30, idleMinSec: 30, idleMaxWaitSec: 120
    },
    /* Waker 拟稿通道（scripts/lib/waker/client.js）：微信回复走快模型、低推理，控制拟稿时长；
     * timeoutSeconds 是等 Waker 出答复的上限，超时按「未产出答复」处理，下一轮重试。 */
    waker: { model: 'fast', reasoningEffort: 'low', timeoutSeconds: 90 },
    /* Harness 执行器（scripts/lib/harness/）：首期执行仍走 qca，qoderwake 只读观测与装配提案；
     * observeTtlMs 是观测缓存时长（页面刷新不放大 CLI 压力）。 */
    harness: { observeTtlMs: 60000 },
    /* 只读装配提案（scripts/lib/waker/assemble.js）：可生成/审批/驳回；写回一律 409，首期不开放。 */
    wakerAssemble: { enabled: true },
    /* QoderWake 引导：下载/文档链接由部署方填写（仅 https），页面只展示不内嵌 */
    qoderwake: { downloadUrl: '', docsUrl: '' },
    dingtalkTaskAi: { mode: 'auto', intervalMs: 300000 },
    dingtalkDttask: { mode: 'auto', intervalMs: 600000 },
    /* TTL 过期监督器（lib/live/stale.js，OW_STALE）：自动补刷的巡检节奏与限额。
     * 各组 TTL 本身是 datasource-model.js 的单一口径，不在页面编辑。 */
    stale: {
      mode: 'auto', intervalMs: 300000, activeFrom: 8, activeTo: 22,
      maxAutoPerDay: 40, maxPerGroupPerHour: 2, minGapMs: 120000
    },
    /* 消息中心「待回复」聚合（scripts/lib/live/reply.js）：worker 每轮只聚合候选、零模型调用；
     * 建议文本由页面展开时按需生成（POST /reply/suggest），maxPrewarm>0 才会预热高优条目。
     * 生成只走本机 QoderCLI，正文不落盘、不进日志。OW_REPLY_AI=off 或 mode:'off' 关停。
     * send 段＝钉钉真发送（POST /reply/send，scripts/lib/reply/send.js）：以本人身份发进候选会话，
     * aiTag 保留钉钉的「AI 角标」；微信侧无发送通道，只复制 + weixin:// 唤起。OW_REPLY_SEND=off 关停。 */
    replyAi: {
      mode: 'auto', intervalMs: 60000, maxPrewarm: 0,
      /* 建议正文生成（scripts/lib/reply/suggest.js）：本机 QoderCLI 最多 maxParallel 条同时跑，
       * 超出的排队（maxQueue），同一会话仍单飞。2026-10-21 用户拍板 3 路并行。 */
      suggest: { maxParallel: 3, maxQueue: 9 },
      send: { enabled: true, aiTag: true, maxChars: 600, timeoutMs: 45000 },
      /* 生成前的上下文增强（scripts/lib/reply/enrich.js）：画像/组织架构/本体找人纯本机恒开；
       * kb 联邦检索含云通道（查询词=会话名/客户名/机会名，不含聊天正文），默认关、设置页逐源手动开 */
      context: { kb: { enabled: false, sources: [] }, maxKbHits: 3, maxChars: 1600 },
      /* 待回复识别成「今日任务」（scripts/lib/live/triage.js + lib/reply/triage.js）：规则预筛先零成本
       * 剔掉内部群/机器人/寒暄/已回复，余下按会话指纹 fp 批量送本机 QoderCLI 判桶（me/nobody/handled/none）。
       * 结论落 OW_HOME sqlite 的 triage 表，对话一推进 fp 变即重判覆写；正文不落盘、不进日志。
       * chunkSize=每批会话数，maxPerRound=每轮最多重判几条（控成本），intervalMs=巡检间隔。
       * OW_TRIAGE=off 或 mode:'off' 关停；本机引擎缺失即整轮跳过，绝不回落云模型。 */
      triage: {
        mode: 'auto', intervalMs: 900000, startDelayMs: 120000, maxPerRound: 12,
        chunkSize: 6, timeoutMs: 180000, maxMsgs: 10, maxChars: 1200, maxBackoffMs: 1800000
      },
      /* 判定层（scripts/lib/reply/decide.js + lib/live/reply.js）：百炼 decision-model-preview 经 bl 调用。
       * 2026-10-21 用户拍板：判定层允许出机——只发对方最后一条（截断 maxMsgChars）+ 会话元数据，
       * 经 stdin→TLS，不落盘、不进日志；建议正文生成仍是本机 QoderCLI + localOnly。
       * mode auto = bl/key/workspace 齐备即启用；OW_REPLY_DECIDE=off 或 mode:'off' 关停。
       * workspaceId 与 API key 必须同属一个百炼业务空间（端点按空间隔离）。 */
      decision: {
        mode: 'auto', workspaceId: '', model: 'decision-model-preview', region: 'cn-beijing',
        timeoutMs: 20000, maxMsgChars: 400, maxPerTick: 6, concurrency: 2, retryMs: 600000,
        needReplyNo: 0.2, courtesyYes: 0.75, greetNeedMax: 0.5, questionYes: 0.6
      },
      /* 回复工作流分类（scripts/lib/reply/workflow.js，2026-10-24）：分类清单与各类行为
       * 配置存 OW_HOME/reply-workflows.json（配置页维护），这里只登记 worker 轮询护栏。
       * OW_REPLY_WFLOW=off 或 mode:'off' 关停分类；建议正文默认本机，逐类开云需在
       * 配置页二次确认（cloudAck 落在 reply-workflows.json）。 */
      wflow: {
        mode: 'auto', maxPerRound: 12, chunkSize: 6, timeoutMs: 180000,
        retryMs: 600000, discoverMaxSamples: 24
      }
    },
    /* 工作台问答判型（scripts/lib/ask/classify.js，2026-10-25）：规则强信号零成本直出，
     * 拿不准走百炼决策模型 choice 判型（问题文本截断 maxQChars 出机，显式出机项），
     * 结论驱动检索路由——主范围深取/辅范围浅取/非产品案例类跳过知识库。
     * mode auto = bl + key + workspace 齐备即启用；OW_ASK_CLASSIFY=off 或 mode:'off' 关停后仅规则判型。
     * workspaceId 空 = 复用 replyAi.decision.workspaceId（同一百炼业务空间）。 */
    askAi: {
      classify: {
        mode: 'auto', workspaceId: '', model: 'decision-model-preview', region: 'cn-beijing',
        timeoutMs: 8000, maxQChars: 300, minConfidence: 0.35, cacheMax: 200
      }
    },
    /* CRS 报备缺口定时扫描（scripts/lib/live/crs.js，OW_CRS_AI）：用本机快照重算群内模型诉求与
     * 报备单的对齐情况，按客户 + 模型去重后只建草稿（OW_HOME/crs-jobs.json）。零模型调用、零网络。
     * 这里刻意没有「自动入队 / 自动提交」开关——排队必须人工确认，写 CRS 只发生在宿主任务里。 */
    crsAi: {
      mode: 'auto', intervalMs: 21600000, startDelayMs: 120000,
      maxDrafts: 5, maxBackoffMs: 3600000
    },
    /* 统一 Trigger 账本（scripts/lib/ledger.js，OW_LEDGER）：data/ledger/YYYY-MM-DD.jsonl
     * append-only 判定结论账本（只记元数据与判定，正文永不过 redact），HOST_ONLY 永不同步。
     * maxDayBytes = 单日文件字节上限，超限加序号后缀轮转。 */
    ledger: { mode: 'auto', maxDayBytes: 8388608 },
    /* observe 干跑模式（scripts/lib/observe.js，OW_OBSERVE）：规则级 act|notify|observe，
     * observe 下动作只记账 would_act、不通知不写不发送。首批只收两个通知类规则白名单。 */
    observe: { mode: 'auto', rules: {} },
    /* 长任务队列（scripts/lib/jobs.js + lib/live/jobs.js，OW_JOBS）：桥内 executor 的持久化通用
     * 队列（OW_HOME/jobs.json），按资源（qodercli/dws/browser/refresh）发租约、同资源串行。
     * 与全局 BUSY 零交集；绝不把 refresh/login 类共享写动作塞进 jobs。 */
    jobs: { mode: 'auto', intervalMs: 5000, maxConcurrent: 2, leaseTtlMs: 600000, maxAttempts: 3 },
    /* 进度看门狗（scripts/lib/watchdog.js，OW_WATCHDOG）：确定性 stalled 判定（不调模型），
     * 结论写账本并进 /attention fault 类；notify:true 才同步进消息中心（默认不打扰）。 */
    watchdog: { mode: 'auto', intervalMs: 300000, failStreakN: 5, notify: false },
    brand: { title: '个人本体工作台', subtitle: 'Personal Ontology Workbench', logo: '' },
    probes: [],
    entries: [],
    envSections: [],
    devata: { groupId: '', poolId: '', viewId: '' },
    agentloop: { pilotConfig: '', views: [] },
    /* 个人本体：wechatDir = wxdump 产物目录（graph_data.json / export/*.csv）；maxAgeDays = 产物新鲜度阈值（天） */
    ontology: { wechatDir: '', maxAgeDays: 7 },
    /* 个人上下文（scripts/lib/persona.js）：AI 调用动态叠层，不脱离个人语境。
     * persona = 人设三文件（OW_HOME/persona）；memory = Qoder 记忆目录（user + 本仓库 project）；
     * kb = 知识库联邦检索（含云通道，默认关；localOnly 场景硬禁）；maxMemory/maxKb = 每层命中上限；maxChars = 上下文总上限 */
    context: { persona: true, memory: true, kb: false, maxMemory: 4, maxKb: 5, maxChars: 6000 },
    /* 方案工坊（scripts/lib/presales/）：听记 → 人工确认需求卡 → Multica 小队 / Archify 架构图。
     * multica 的 squadId / projectId 按本人工作台在 config.json 覆盖；派发是云端动作，永远人工触发。
     * archify.bin 留空 = ~/.qoder/skills/archify/bin/archify.mjs。 */
    presales: {
      multica: {
        bin: 'multica', squadId: '', squadName: '解决方案构建小队',
        projectId: '', projectTitle: '解决方案构建',
        appUrl: 'https://multica.ai', issueUrlTemplate: '', timeoutMs: 120000
      },
      archify: { bin: '', timeoutMs: 180000 }
    },
    /* 桌宠小橙（scripts/lib/pet/）：独立人设 / 技能 / 三层记忆 / 每日进化。
     * 数据全在 OW_HOME/pet（0600）；chatCapture 关掉后不再新增对话记忆（手记与历史保留）；
     * evolve.at = 每日复盘触发时间（之后由 5 分钟巡检触发一次），人设/技能提案默认待批。
     * skills.enabled 为空数组 = 显式全关（不再回落到内置默认）。 */
    pet: {
      enabled: true,
      name: '小橙',
      ownerName: '',
      address: '',
      chatCapture: true,
      evolve: { enabled: true, at: '22:30', autoPersona: false, autoSkills: false },
      memory: {
        dailyKeepDays: 30, shortKeepDays: 14, journalKeepDays: 180,
        dailyMax: 2000, shortMax: 200, longMax: 500,
        maxContextDaily: 6, maxContextShort: 6, maxContextLong: 8,
        maxChars: 5000, minConfidence: 0.5
      },
      skills: { enabled: ['workbench', 'memory', 'daily', 'evolution'], qoder: [] },
      /* 语音通道（scripts/lib/pet/voice.js）：百炼 ASR/TTS，与判定层同级的显式出机项。
       * enabled=false 或 OW_PET_VOICE=off 关停；autoTts=回答后自动朗读；ttsVoice 走 qwen3-tts-flash 音色名。 */
      voice: { enabled: true, autoTts: true, asrModel: 'qwen3-asr-flash', ttsModel: 'qwen3-tts-flash', ttsVoice: 'Cherry' }
    }
  };
}

function readJson(fp) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; } }
function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch (e) { /* 非本人目录忽略 */ }
}
/* 原子 + 0600 写：先写 tmp（open 时即 0600），rename 覆盖，再补一次 chmod（覆盖旧文件的宽权限） */
function secureWrite(fp, content) {
  ensureDir(path.dirname(fp));
  const tmp = fp + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, fp);
  fs.chmodSync(fp, 0o600);
}
function getPath(obj, key) { return key.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj); }
function merge(base, over) {
  if (!over || typeof over !== 'object' || Array.isArray(over)) return base;
  const out = Array.isArray(base) ? base.slice() : { ...base };
  for (const k of Object.keys(over)) {
    const b = base ? base[k] : undefined, v = over[k];
    out[k] = b && typeof b === 'object' && !Array.isArray(b) && v && typeof v === 'object' && !Array.isArray(v) ? merge(b, v) : v;
  }
  return out;
}

/* 旧配置迁移（读时进行，不写回文件）：仅保留用户显式填写的 login.oaUrl，
 * 并据此补齐 domains（旧隐式内网默认已移除，不做反向填充）。
 * 推导复用 identity.domainsForUrl（host + eTLD+1，com.cn 等多级公共后缀单独处理）。 */
function migrateLegacy(c) {
  const l = c.login;
  if (l && typeof l.oaUrl === 'string' && l.oaUrl.trim() && (!Array.isArray(l.domains) || !l.domains.length)) {
    const ds = identity.domainsForUrl(l.oaUrl);
    if (ds.length) l.domains = ds;
  }
  return c;
}
/* 文件层（不含 env）：默认值 ← config.json */
function loadFile() { return migrateLegacy(merge(defaults(), readJson(paths().config) || {})); }
/* 生效配置：再叠加 env */
function load() {
  const c = loadFile();
  for (const [key, env] of Object.entries(ENV_MAP)) {
    if (process.env[env]) {
      const parts = key.split('.');
      c[parts[0]] = { ...c[parts[0]], [parts[1]]: process.env[env] };
    }
  }
  return c;
}

const EXTRA_PATH = () => [path.join(os.homedir(), '.qoder', 'bin'), path.join(os.homedir(), '.qoderwork', 'bin'),
  path.join(os.homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
function childPath() {
  return Array.from(new Set([process.env.PATH].concat(EXTRA_PATH()).filter(Boolean))).join(path.delimiter);
}
function expand(p) { return String(p || '').replace(/^~(?=$|\/)/, os.homedir()); }
/* 目录形式的版本化二进制（~/.qoder/bin/qodercli/ 内含 qodercli-1.1.67 等）：取版本号最大者。
 * QoderCLI 随应用按版本装进同名目录，裸命令名解析到目录时不能再往 PATH 里找。 */
function versionedIn(dir, name) {
  let best = null, bestVer = null;
  try {
    for (const f of fs.readdirSync(dir)) {
      const m = new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '-(\\d+(?:\\.\\d+)*)$').exec(f);
      if (!m) continue;
      const fp = path.join(dir, f);
      try { if (!fs.statSync(fp).isFile()) continue; } catch (e) { continue; }
      const ver = m[1].split('.').map(Number);
      /* 逐段数值比较（1.1.9 < 1.1.67），长度不同缺位按 0 */
      let gt = bestVer == null;
      if (!gt) for (let i = 0; i < Math.max(ver.length, bestVer.length); i++) {
        const a = ver[i] || 0, b = bestVer[i] || 0;
        if (a !== b) { gt = a > b; break; }
      }
      if (gt) { best = fp; bestVer = ver; }
    }
  } catch (e) { /* 目录不可读 */ }
  return best;
}
function pickIn(dir, name) {
  const fp = path.join(dir, name);
  try {
    const st = fs.statSync(fp);
    if (st.isFile()) return fp;
    if (st.isDirectory()) return versionedIn(fp, name);
  } catch (e) { /* 继续 */ }
  return null;
}
/* 可执行文件解析：绝对/~ 路径直接判存在；裸命令名沿 PATH（含工作台补充目录）查找。
 * 命中目录时按 <name>-<版本号> 子项取最新（QoderCLI 的安装形态）。 */
function resolveBin(v) {
  const s = expand(v);
  if (!s) return { resolved: '', exists: false };
  if (s.includes('/')) {
    try {
      const st = fs.statSync(s);
      if (st.isDirectory()) {
        const best = versionedIn(s, path.basename(s));
        if (best) return { resolved: best, exists: true };
        return { resolved: s, exists: false };
      }
      if (st.isFile()) return { resolved: s, exists: true };
    } catch (e) { /* 不存在 */ }
    return { resolved: s, exists: false };
  }
  for (const dir of childPath().split(path.delimiter)) {
    const fp = pickIn(dir, s);
    if (fp) return { resolved: fp, exists: true };
  }
  return { resolved: s, exists: false };
}
/* 同名可执行文件的全部命中（PATH ＋ 工作台补充目录，顺序即优先级）：health 页同名多安装手动切换用。
 * 显式路径（含 ~）只回一项；裸命令名逐目录 pickIn，按 realpath 去重（软链别名折叠成一个）。 */
function resolveBins(v) {
  const s = expand(v);
  if (!s) return [];
  if (s.includes('/')) { const r = resolveBin(s); return r.exists ? [r.resolved] : []; }
  const out = [], seen = new Set();
  const real = fp => { try { return fs.realpathSync(fp); } catch (e) { return fp; } };
  for (const dir of childPath().split(path.delimiter)) {
    const fp = pickIn(dir, s);
    if (!fp) continue;
    const key = real(fp);
    if (seen.has(key)) continue;
    seen.add(key); out.push(fp);
  }
  return out;
}
/* kunpengTools 为空时按 kunpeng_adapter.py 的同序候选目录找 */
function resolveKunpeng(v) {
  const cands = (v ? [expand(v)] : []).concat([
    path.join(os.homedir(), '.qoder', 'skills', 'kunpeng-ecid-mcp'),
    path.join(os.homedir(), '.qoderwork', 'tools', 'kunpeng-ecid')
  ]);
  for (const d of cands) if (fs.existsSync(path.join(d, 'kunpeng_ecid.py'))) return { resolved: d, exists: true };
  return { resolved: cands[0] || '', exists: false };
}
/* 外部 Python 模块目录（module:<name> 探针的 PYTHONPATH）：只登记没有 pip 包名的工具包模块。
 * 核心功能不依赖这些模块——缺了只影响对应能力项。 */
const MODULE_DIRS = { kunpeng_ecid: (cfg) => (resolveKunpeng((cfg.bins && cfg.bins.kunpengTools) || '').resolved) };
function resolveModuleDir(name, cfg) {
  const f = MODULE_DIRS[name];
  if (!f) return '';
  const d = f(cfg || {});
  return d && fs.existsSync(d) ? d : '';
}

/* 系统设置页视图：每项 {value, source: env|file|default, resolved, exists} */
function resolved() {
  const def = defaults(), file = readJson(paths().config) || {}, eff = load();
  const item = key => {
    const env = ENV_MAP[key];
    const source = env && process.env[env] ? 'env' : getPath(file, key) !== undefined ? 'file' : 'default';
    return { value: getPath(eff, key), source, env: env || null, def: getPath(def, key) };
  };
  const bins = {};
  for (const k of Object.keys(def.bins)) {
    const it = item('bins.' + k);
    Object.assign(it, k === 'kunpengTools' ? resolveKunpeng(it.value) : resolveBin(it.value));
    bins[k] = it;
  }
  return {
    file: paths().config,
    bins,
    browser: { cdp: item('browser.cdp'), chromeProfile: item('browser.chromeProfile'), browser: item('browser.browser') },
    login: eff.login,
    refresh: eff.refresh,
    security: eff.security,
    mcp: eff.mcp,
    skills: eff.skills || {},
    features: eff.features || {},
    plugins: eff.plugins || {},
    dsh: (function () {
      const d = eff.dsh || {};
      return {
        home: typeof d.home === 'string' ? d.home : '',
        uiUrl: typeof d.uiUrl === 'string' ? d.uiUrl : '',
        homeEnv: process.env.DSH_HOME ? 'env' : null
      };
    })(),
    atoms: eff.atoms || {},
    /* 问题反馈（设置页）：只回通道与仓库坐标，token 仅以 hasToken 暴露 */
    feedback: (function () {
      const f = eff.feedback || {}, g = f.github || {}, a = f.a1 || {};
      const ch = ['auto', 'github', 'a1', 'local'].indexOf(f.channel) >= 0 ? f.channel : 'auto';
      return {
        channel: ch,
        github: { owner: g.owner || '', repo: g.repo || '', hasToken: !!g.token },
        a1: { projectId: a.projectId || '', assignee: a.assignee || '' }
      };
    })(),
    /* 待回复与上下文（settings 页 reply 分区读写 replyAi.context / replyAi.decision；
     * mode/send/triage 仍走手工编辑）。decisionEngine 只回就绪度与原因，不含 key。 */
    replyAi: Object.assign({}, eff.replyAi || {}, {
      decisionEngine: (function () {
        try { return require('./reply/decide').engine({ cfg: (eff.replyAi || {}).decision }); }
        catch (e) { return { ready: false, note: '' }; }
      })()
    }),
    /* 工作台问答判型（settings 页 ask 分区读写 askAi.classify；classifyEngine 只回就绪度，不含 key） */
    askAi: Object.assign({}, eff.askAi || {}, {
      classifyEngine: (function () {
        try { return require('./ask/classify').engine({}); }
        catch (e) { return { ready: false, note: '' }; }
      })()
    }),
    /* CRS 报备缺口扫描节奏（数据源页「定时任务」tab 编辑 mode/intervalMs；
     * 没有任何自动入队/自动提交键——这是有意的） */
    crsAi: eff.crsAi || {},
    /* 微信接入（wechat.html「接入微信」/「AI 分身」）：路径、发送通道开关、接管节奏、QoderWake 下载入口 */
    wechat: eff.wechat || {},
    wakerAuto: eff.wakerAuto || {},
    waker: eff.waker || {},
    harness: eff.harness || {},
    wakerAssemble: eff.wakerAssemble || {},
    qoderwake: eff.qoderwake || {},
    setup: eff.setup || { done: false, v: 1, steps: {}, completedAt: null },
    brand: eff.brand || {},
    groups: GROUPS
  };
}

/* —— 能力相关新增段的白名单清洗（features / brand / probes / entries / devata / wake / agentloop） —— */
const str = (v, max) => typeof v === 'string' && v.length <= (max || 512) && !/[\0\n\r]/.test(v);
const URL_OK = v => typeof v === 'string' && v.length <= 512 && /^https?:\/\//.test(v) && !/[\s"'<>\\`]/.test(v);
/* 探针 k 不可占用内置健康键（datasource-model 三类检测项 ＋ 旧扁平键 ＋ gen_sysstatus.py 内置项），
 * 否则自定义探针会覆盖内置检测结果 */
const PROBE_BUILTIN = Array.from(new Set(
  require('../../assets/models/datasource-model').healthKeys().map(h => h.k)
    .concat(['kunpeng', 'devata', 'chrome', 'crd', 'qoderwake', 'opportunity', 'cases'])
));
const cleanProbe = p => {
  if (!p || typeof p !== 'object') return null;
  if (typeof p.k !== 'string' || !/^[\w-]{1,40}$/.test(p.k) || PROBE_BUILTIN.indexOf(p.k) >= 0 || !URL_OK(p.url)) return null;
  const o = { k: p.k, name: str(p.name, 40) && p.name.trim() ? p.name.trim() : p.k, url: p.url.trim() };
  const ms = Number(p.ms);
  if (isFinite(ms) && ms >= 100 && ms <= 30000) o.ms = Math.round(ms);
  if (Array.isArray(p.okCodes)) {
    const codes = p.okCodes.map(Number).filter(n => isFinite(n) && n >= 100 && n <= 599).map(n => Math.round(n));
    if (codes.length) o.okCodes = Array.from(new Set(codes)).slice(0, 10);
  }
  if (str(p.fix, 200)) o.fix = p.fix.trim();
  return o;
};
const cleanLink = l => {
  if (!l || typeof l !== 'object') return null;
  if (!str(l.t, 40) || !l.t.trim()) return null;
  const url = l.url === '#' ? '#' : (URL_OK(l.url) ? l.url.trim() : null);
  if (!url) return null;
  const o = { t: l.t.trim(), url };
  if (str(l.d, 80)) o.d = l.d.trim();
  if (str(l.ico, 8)) o.ico = l.ico;
  if (l.tbd === true) o.tbd = true;
  return o;
};
const cleanEntryGroup = g => {
  if (!g || typeof g !== 'object' || !str(g.g, 20) || !g.g.trim() || !Array.isArray(g.links)) return null;
  const links = g.links.slice(0, 30).map(cleanLink).filter(Boolean);
  return links.length ? { g: g.g.trim(), links } : null;
};
/* 环境矩阵（env.html）：分组 → 平台行（需真实 http(s) 地址）＋轻量链接。
 * bg / fg 直接进 style 属性，只收 CSS 变量、十六进制或颜色关键字，挡住样式注入。 */
const CSS_COLOR = /^(var\(--[\w-]+\)|#[0-9a-fA-F]{3,8}|[a-z]{3,20})$/;
const cleanEnvPlatform = c => {
  if (!c || typeof c !== 'object' || !str(c.t, 60) || !c.t.trim()) return null;
  const url = c.url === '#' ? '#' : (URL_OK(c.url) ? c.url.trim() : null);
  if (!url) return null;
  const o = { t: c.t.trim(), url };
  for (const k of ['ico', 'auth', 'd', 'how']) if (str(c[k], k === 'ico' ? 8 : 300)) o[k] = c[k].trim();
  if (typeof c.hkey === 'string' && /^[\w-]{1,40}$/.test(c.hkey)) o.hkey = c.hkey;
  for (const k of ['bg', 'fg']) {
    const v = typeof c[k] === 'string' ? c[k].trim() : '';
    if (v && v.length <= 60 && CSS_COLOR.test(v)) o[k] = v;
  }
  return o;
};
const cleanEnvSection = s => {
  if (!s || typeof s !== 'object' || !str(s.g, 40) || !s.g.trim()) return null;
  const platforms = Array.isArray(s.platforms) ? s.platforms.slice(0, 20).map(cleanEnvPlatform).filter(Boolean) : [];
  const links = Array.isArray(s.links) ? s.links.slice(0, 20).map(cleanLink).filter(Boolean) : [];
  if (!platforms.length && !links.length) return null;
  const o = { g: s.g.trim(), platforms, links };
  if (str(s.env, 12) && s.env.trim()) o.env = s.env.trim();
  if (str(s.d, 120) && s.d.trim()) o.d = s.d.trim();
  return o;
};
/* 环境矩阵清洗（save patch 与 site 快照物化共用同一口径） */
function sanitizeEnvSections(list) {
  return Array.isArray(list) ? list.slice(0, 10).map(cleanEnvSection).filter(Boolean) : [];
}
const cleanAgentView = v => {
  if (!v || typeof v !== 'object') return null;
  if (typeof v.id !== 'string' || !/^[\w-]{1,40}$/.test(v.id)) return null;
  const o = { id: v.id, t: str(v.t, 40) ? v.t.trim() : v.id };
  for (const k of ['sub', 'project', 'logstore', 'region']) if (str(v[k], 120)) o[k] = v[k].trim();
  return o;
};
/* 凭据托管清单项（health 页渲染，值只含用途描述不含凭据本身） */
const cleanSyshostItem = h => {
  if (!h || typeof h !== 'object' || !str(h.t, 60) || !str(h.use, 300)) return null;
  const o = { t: h.t.trim(), use: h.use.trim() };
  if (str(h.ico, 8)) o.ico = h.ico;
  if (str(h.way, 300)) o.way = h.way.trim();
  o.rot = h.rot === true;
  return o;
};

/* 接入开关段：kind 白名单（cli / agent / cookie），键＝注册表 k 或 cookie 域 host，布尔值。
 * 只存显式覆盖——键缺省即走注册表默认（已接入开、新发现关）。 */
const INTEGRATION_KINDS = ['cli', 'agent', 'cookie'];
const cleanIntegrations = ints => {
  if (!ints || typeof ints !== 'object' || Array.isArray(ints)) return null;
  const out = {};
  for (const kind of INTEGRATION_KINDS) {
    const m = ints[kind];
    if (!m || typeof m !== 'object' || Array.isArray(m)) continue;
    const o = {};
    for (const [k, v] of Object.entries(m).slice(0, 100)) {
      if (/^[\w][\w.-]{0,63}$/.test(k) && typeof v === 'boolean') o[k] = v;
    }
    if (Object.keys(o).length) out[kind] = o;
  }
  return Object.keys(out).length ? out : null;
};

/* 页面写入：只收白名单字段与合法类型，其余忽略 */
function sanitize(patch) {
  const out = {};
  if (patch && patch.bins && typeof patch.bins === 'object') {
    out.bins = {};
    /* 白名单 = 默认 bins 键 ＋ 扫描注册表里的 CLI 键（同名多安装时页面可手选路径，仍只经 bins 一个口子） */
    const allow = Object.keys(defaults().bins);
    try {
      require('../../assets/models/datasource-model').cliScanSet()
        .forEach(s => { if (allow.indexOf(s.k) < 0) allow.push(s.k); });
    } catch (e) { /* 注册表不可读时只收默认键 */ }
    for (const k of allow) if (str(patch.bins[k])) out.bins[k] = patch.bins[k].trim();
  }
  if (patch && patch.browser && typeof patch.browser === 'object') {
    out.browser = {};
    const b = patch.browser;
    if (str(b.cdp) && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(b.cdp)) out.browser.cdp = b.cdp.trim();
    if (str(b.chromeProfile, 64) && /^[\w .-]+$/.test(b.chromeProfile)) out.browser.chromeProfile = b.chromeProfile.trim();
    if (str(b.browser, 20) && /^[a-z][a-z0-9-]*$/.test(b.browser)) out.browser.browser = b.browser.trim();
  }
  if (patch && patch.login && typeof patch.login === 'object') {
    const l = patch.login, o = {};
    if (str(l.oaUrl, 500) && /^https?:\/\/[^\s]+$/.test(l.oaUrl)) o.oaUrl = l.oaUrl.trim();
    if (typeof l.oaUrl === 'string' && !l.oaUrl.trim()) o.oaUrl = '';
    if (str(l.oaName, 60)) o.oaName = l.oaName.trim();
    if (str(l.checkUrl, 500) && /^https?:\/\/[^\s]+$/.test(l.checkUrl)) o.checkUrl = l.checkUrl.trim();
    if (typeof l.provider === 'string' && identity.PROVIDERS.indexOf(l.provider.trim().toLowerCase()) >= 0) {
      o.provider = l.provider.trim().toLowerCase();
    }
    if (typeof l.identityUrl === 'string') {
      if (!l.identityUrl.trim()) o.identityUrl = '';
      else {
        const u = identity.httpUrl(l.identityUrl);
        if (u) o.identityUrl = u;
      }
    }
    if (typeof l.avatarTemplate === 'string') {
      if (!l.avatarTemplate.trim()) o.avatarTemplate = '';
      else {
        const t = identity.avatarTemplate(l.avatarTemplate);
        if (t) o.avatarTemplate = t;
      }
    }
    if (Array.isArray(l.domains)) {
      const list = l.domains.map(s => String(s || '').trim().toLowerCase().replace(/^\.+/, ''))
        .filter(s => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s) && s.length <= 120);
      o.domains = Array.from(new Set(list)).slice(0, 20);
    }
    if (Object.keys(o).length) out.login = o;
  }
  if (patch && patch.refresh && typeof patch.refresh === 'object') {
    out.refresh = {};
    const g = patch.refresh.groups, t = patch.refresh.timeoutSec;
    if (g && typeof g === 'object') { out.refresh.groups = {}; GROUPS.forEach(k => { if (typeof g[k] === 'boolean') out.refresh.groups[k] = g[k]; }); }
    if (t && typeof t === 'object') {
      out.refresh.timeoutSec = {};
      GROUPS.forEach(k => { const n = Number(t[k]); if (t[k] != null && t[k] !== '' && isFinite(n) && n >= 10 && n <= 7200) out.refresh.timeoutSec[k] = Math.round(n); });
    }
  }
  if (patch && patch.security && Array.isArray(patch.security.cookieDomains)) {
    const list = patch.security.cookieDomains.map(s => String(s || '').trim().toLowerCase())
      .filter(s => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s) && s.length <= 100);
    if (list.length) out.security = { cookieDomains: Array.from(new Set(list)).slice(0, 20) };
  }
  /* 问题反馈：通道四选一；GitHub owner/repo 只收合法仓库段；token 留空 = 保持原值，
   * clearToken:true 才显式清空（避免设置页每次保存都把未回显的令牌抹掉）。 */
  if (patch && patch.feedback && typeof patch.feedback === 'object' && !Array.isArray(patch.feedback)) {
    const f = patch.feedback, o = {};
    if (['auto', 'github', 'a1', 'local'].indexOf(f.channel) >= 0) o.channel = f.channel;
    if (f.github && typeof f.github === 'object' && !Array.isArray(f.github)) {
      const g = f.github, gg = {};
      const seg = v => typeof v === 'string' ? v.trim() : '';
      ['owner', 'repo'].forEach(k => {
        if (typeof g[k] !== 'string') return;
        const v = seg(g[k]);
        if (!v) gg[k] = '';
        else if (/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}$/.test(v) && v.indexOf('..') < 0) gg[k] = v;
      });
      if (g.clearToken === true) gg.token = '';
      else if (typeof g.token === 'string' && g.token.trim()) {
        const t = g.token.trim();
        if (/^[A-Za-z0-9_.-]{10,500}$/.test(t)) gg.token = t;
      }
      if (Object.keys(gg).length) o.github = gg;
    }
    if (f.a1 && typeof f.a1 === 'object' && !Array.isArray(f.a1)) {
      const a = f.a1, aa = {};
      if (typeof a.projectId === 'string') {
        const v = a.projectId.trim();
        if (!v) aa.projectId = '';
        else if (/^[0-9A-Za-z_-]{1,40}$/.test(v)) aa.projectId = v;
      }
      if (typeof a.assignee === 'string') {
        const v = a.assignee.trim();
        aa.assignee = /^[\w\u4e00-\u9fa5@.+-]{0,60}$/.test(v) ? v : '';
      }
      if (Object.keys(aa).length) o.a1 = aa;
    }
    if (Object.keys(o).length) out.feedback = o;
  }
  /* DSH 管理面：home 只收 ~ 或绝对路径；uiUrl 只收本机回环地址 */
  if (patch && patch.dsh && typeof patch.dsh === 'object' && !Array.isArray(patch.dsh)) {
    const d = patch.dsh, o = {};
    if (typeof d.home === 'string') {
      const v = d.home.trim();
      if (!v) o.home = '';
      else if (v.length <= 500 && /^(~\/|\/)/.test(v) && v.indexOf('..') < 0) o.home = v;
    }
    if (typeof d.uiUrl === 'string') {
      const v = d.uiUrl.trim();
      o.uiUrl = !v ? '' : (/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i.test(v) ? v : '');
    }
    if (Object.keys(o).length) out.dsh = o;
  }
  if (patch && patch.mcp && typeof patch.mcp === 'object') {
    const m = patch.mcp, o = {};
    if (['none', 'effective', 'all'].indexOf(m.live) >= 0) o.live = m.live;
    if (typeof m.hostWrite === 'boolean') o.hostWrite = m.hostWrite;
    const n = (v, lo, hi) => (v != null && v !== '' && isFinite(Number(v)) ? Math.min(Math.max(Math.round(Number(v)), lo), hi) : null);
    const cc = n(m.concurrency, 1, 8); if (cc != null) o.concurrency = cc;
    const tm = n(m.timeoutMs, 3000, 120000); if (tm != null) o.timeoutMs = tm;
    const bg = n(m.liveBudgetMs, 5000, 900000); if (bg != null) o.liveBudgetMs = bg;
    /* 来源整段替换：只收 role/label/file/effective，file 限 ~ 或 config: 前缀（不接受任意绝对路径） */
    if (Array.isArray(m.sources)) {
      o.sources = m.sources.slice(0, 10).filter(s => s && typeof s === 'object'
        && str(s.role, 20) && /^[a-z][\w-]{0,19}$/.test(s.role)
        && str(s.file, 300) && (/^~\//.test(s.file) || /^config:[\w.]{1,60}$/.test(s.file)))
        .map(s => ({ role: s.role, label: str(s.label, 40) ? s.label.trim() : s.role, file: s.file.trim(), effective: s.effective === true }));
    }
    /* MCP 引入范围：scopes 只收已知枚举；target=snippet 表示只生成片段、不直接写宿主 */
    if (m.import && typeof m.import === 'object' && !Array.isArray(m.import)) {
      const im = m.import, io = {};
      if (Array.isArray(im.scopes)) {
        const list = Array.from(new Set(im.scopes.map(String))).filter(s => MCP_SCOPES.indexOf(s) >= 0);
        if (list.length) io.scopes = list;
      }
      if (im.target === 'snippet' || im.target === 'workbench') io.target = im.target;
      if (Object.keys(io).length) o.import = io;
    }
    /* MCP 服务（scripts/lib/mcpserver/）：enabled auto=有未吊销 key 才开；bind/port 为 P2 部署预留 */
    if (m.service && typeof m.service === 'object') {
      const s = m.service, sv = {};
      if (s.enabled === 'auto' || s.enabled === true || s.enabled === false) sv.enabled = s.enabled;
      if (str(s.bind, 64) && /^[\w.:-]{1,64}$/.test(s.bind)) sv.bind = s.bind.trim();
      const pn = Number(s.port);
      if (s.port != null && s.port !== '' && isFinite(pn)) sv.port = Math.min(Math.max(Math.round(pn), 1024), 65535);
      if (Object.keys(sv).length) o.service = sv;
    }
    if (Object.keys(o).length) out.mcp = o;
  }
  if (patch && patch.features && typeof patch.features === 'object' && !Array.isArray(patch.features)) {
    const f = {};
    for (const [k, v] of Object.entries(patch.features).slice(0, 60)) {
      if (/^[a-z][\w-]{0,29}$/.test(k) && (v === 'auto' || v === 'on' || v === 'off')) f[k] = v;
    }
    out.features = f;
  }
  /* 插件开关：与 features 同款整段替换语义（设置页全量提交，空 = 全部恢复自动） */
  if (patch && patch.plugins && typeof patch.plugins === 'object' && !Array.isArray(patch.plugins)) {
    const f = {};
    for (const [k, v] of Object.entries(patch.plugins).slice(0, 60)) {
      if (/^[a-z][\w-]{0,29}$/.test(k) && (v === 'auto' || v === 'on' || v === 'off' || v === 'removed')) f[k] = v;
    }
    out.plugins = f;
  }
  /* 原子能力开关：与 features/plugins 同款整段替换语义（设置页全量提交，空 = 全部恢复自动） */
  if (patch && patch.atoms && typeof patch.atoms === 'object' && !Array.isArray(patch.atoms)) {
    const f = {};
    for (const [k, v] of Object.entries(patch.atoms).slice(0, 60)) {
      if (/^[a-z][\w-]{0,29}$/.test(k) && (v === 'auto' || v === 'on' || v === 'off')) f[k] = v;
    }
    out.atoms = f;
  }
  /* 提示词覆盖层：与 features/plugins 同款整段替换语义（设置页全量提交，空表 = 全部恢复内置默认）。
   * 校验交给 prompts 模块（正文含换行，本文件的 str() 会拒 \n 不能复用）；延迟 require 避开循环依赖 */
  if (patch && patch.prompts && typeof patch.prompts === 'object' && !Array.isArray(patch.prompts)) {
    out.prompts = require('./prompts').sanitizePatch(patch.prompts);
  }
  /* AI 技能复用白名单：技能名逐个过 ai.SKILL_RE，上限 40 条；skillReuse 只收布尔。
   * engine 只收四通道之一；model 只收 provider/model 安全字符（显式通道用）。 */
  if (patch && patch.ai && typeof patch.ai === 'object' && !Array.isArray(patch.ai)) {
    const a = patch.ai, o = {};
    if (typeof a.skillReuse === 'boolean') o.skillReuse = a.skillReuse;
    if (Array.isArray(a.skills)) {
      const RE = require('./ai').SKILL_RE;
      o.skills = Array.from(new Set(a.skills.map(s => String(s == null ? '' : s).trim())
        .filter(s => RE.test(s)))).slice(0, 40);
    }
    if (['auto', 'qodercli', 'dashscope', 'magpie'].indexOf(a.engine) >= 0) o.engine = a.engine;
    if (a.model === '') o.model = '';
    else if (str(a.model, 160) && /^[\w][\w./:@+~-]*$/.test(a.model.trim())) o.model = a.model.trim();
    if (Object.keys(o).length) out.ai = o;
  }
  /* 技能来源与引入范围：sources 整段替换，只收 role/label/dir/kind/effective；
   * dir 限 ~/ 或 @repo/ 前缀（不接受任意绝对路径），≤10 条；import 记录页面选择 */
  if (patch && patch.skills && typeof patch.skills === 'object' && !Array.isArray(patch.skills)) {
    const s = patch.skills, o = {};
    if (Array.isArray(s.sources)) {
      o.sources = s.sources.slice(0, 10).filter(x => x && typeof x === 'object'
        && str(x.role, 20) && /^[a-z][\w-]{0,19}$/.test(x.role)
        && str(x.dir, 300) && (/^~\//.test(x.dir) || /^@repo\//.test(x.dir)))
        .map(x => ({
          role: x.role, label: str(x.label, 40) ? x.label.trim() : x.role, dir: x.dir.trim(),
          kind: ['flat', 'walk', 'single'].indexOf(x.kind) >= 0 ? x.kind : 'flat',
          effective: x.effective === true
        }));
    }
    if (s.import && typeof s.import === 'object' && !Array.isArray(s.import)) {
      const im = s.import, io = {};
      if (Array.isArray(im.roles)) {
        io.roles = Array.from(new Set(im.roles.map(r => String(r == null ? '' : r).trim())
          .filter(r => /^[a-z][\w-]{0,19}$/.test(r)))).slice(0, 10);
      }
      if (['any', 'prompt-only', 'tool-using'].indexOf(im.reusability) >= 0) io.reusability = im.reusability;
      if (Object.keys(io).length) o.import = io;
    }
    if (Object.keys(o).length) out.skills = o;
  }
  /* magpie：网关只接受本机回环（本地网关不对外），dispatch 只收数值上限与命令模板白名单 */
  if (patch && patch.magpie && typeof patch.magpie === 'object' && !Array.isArray(patch.magpie)) {
    const m = patch.magpie, o = {};
    if (str(m.gateway, 200)) {
      const g = m.gateway.trim().replace(/\/+$/, '');
      if (/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/.test(g)) o.gateway = g;
    }
    if (m.dispatch && typeof m.dispatch === 'object' && !Array.isArray(m.dispatch)) {
      const d = m.dispatch, dv = {};
      const n = (v, lo, hi) => (v != null && v !== '' && isFinite(Number(v)) ? Math.min(Math.max(Math.round(Number(v)), lo), hi) : null);
      const tm = n(d.timeoutMs, 30000, 3600000); if (tm != null) dv.timeoutMs = tm;
      const mc = n(d.maxConcurrent, 1, 4); if (mc != null) dv.maxConcurrent = mc;
      /* 自定义运行器：id 为字母数字，bin 走 PATH 解析，args 逐项限长且不允许换行/控制字符 */
      if (Array.isArray(d.runtimes)) {
        dv.runtimes = d.runtimes.slice(0, 10).filter(r => r && typeof r === 'object'
          && str(r.id, 30) && /^[a-z][\w-]{0,29}$/.test(r.id)
          && str(r.bin, 200) && !/[\r\n\0]/.test(r.bin)
          && (!r.args || (Array.isArray(r.args) && r.args.length <= 20 && r.args.every(x => str(x, 200) && !/[\r\n\0]/.test(x)))))
          .map(r => ({
            id: r.id,
            label: str(r.label, 40) ? r.label.trim() : r.id,
            agent: str(r.agent, 60) ? r.agent.trim() : '',
            bin: r.bin.trim(),
            args: (r.args || []).map(x => x.trim()),
            note: str(r.note, 120) ? r.note.trim() : '',
            stdin: r.stdin !== false
          }));
      }
      if (Object.keys(dv).length) o.dispatch = dv;
    }
    if (Object.keys(o).length) out.magpie = o;
  }
  /* 首启向导进度：done / completedAt / steps（步骤 id → done|skipped|pending） */
  if (patch && patch.setup && typeof patch.setup === 'object' && !Array.isArray(patch.setup)) {
    const s = patch.setup, o = {};
    if (typeof s.done === 'boolean') o.done = s.done;
    if (s.completedAt === null || str(s.completedAt, 40)) o.completedAt = s.completedAt;
    if (s.steps && typeof s.steps === 'object' && !Array.isArray(s.steps)) {
      const st = {};
      for (const [k, v] of Object.entries(s.steps).slice(0, 40)) {
        if (/^[a-z][\w-]{0,29}$/.test(k) && (v === 'done' || v === 'skipped' || v === 'pending')) st[k] = v;
      }
      o.steps = st;
    }
    if (Object.keys(o).length) out.setup = o;
  }
  if (patch && patch.brand && typeof patch.brand === 'object') {
    const b = patch.brand, o = {};
    /* 空串 = 显式清空回退默认（site.js / injectBrand 对空串走壳默认） */
    if (b.title === '' || str(b.title, 40)) o.title = String(b.title || '').trim();
    if (b.subtitle === '' || str(b.subtitle, 60)) o.subtitle = String(b.subtitle || '').trim();
    /* logo：图片 URL（http/https 或站内相对路径）或 ≤8 字符文本/emoji；空串 = 回退页面壳默认 */
    if (b.logo === '' || (str(b.logo, 300) && (/^(https?:\/\/|\/|data:image\/)/.test(b.logo.trim()) || b.logo.trim().length <= 8))) o.logo = String(b.logo).trim();
    if (Object.keys(o).length) out.brand = o;
  }
  if (patch && patch.dingtalkEvents && typeof patch.dingtalkEvents === 'object') {
    const d = patch.dingtalkEvents, o = {};
    if (['auto', 'on', 'off'].indexOf(d.mode) >= 0) o.mode = d.mode;
    if (str(d.kind, 20) && /^[a-z][a-z-]{0,19}$/.test(d.kind.trim())) o.kind = d.kind.trim();
    if (str(d.events, 40) && /^[a-z][a-z,-]{0,39}$/.test(d.events.trim())) o.events = d.events.trim();
    if (Object.keys(o).length) out.dingtalkEvents = o;
  }
  /* 分身群事件接线：只收 mode（auto/on/off）；默认 off，启用须显式保存 */
  if (patch && patch.twinFeed && typeof patch.twinFeed === 'object' && !Array.isArray(patch.twinFeed)) {
    const d = patch.twinFeed, o = {};
    if (['auto', 'on', 'off'].indexOf(d.mode) >= 0) o.mode = d.mode;
    if (Object.keys(o).length) out.twinFeed = o;
  }
  if (patch && patch.dingtalkToday && typeof patch.dingtalkToday === 'object') {
    const d = patch.dingtalkToday, o = {};
    const n = (v, lo, hi) => (v != null && v !== '' && isFinite(Number(v)) ? Math.min(Math.max(Math.round(Number(v)), lo), hi) : null);
    if (['auto', 'on', 'off'].indexOf(d.mode) >= 0) o.mode = d.mode;
    const iv = n(d.intervalMs, 30000, 3600000); if (iv != null) o.intervalMs = iv;
    const mp = n(d.maxPages, 1, 200); if (mp != null) o.maxPages = mp;
    const ov = n(d.overlapSec, 0, 3600); if (ov != null) o.overlapSec = ov;
    if (Object.keys(o).length) out.dingtalkToday = o;
  }
  /* 常驻 worker 节奏键（数据源页「定时任务」tab）：mode + intervalMs 两键，区间钳制；
   * worker conf() 每 tick 重读 config，改动下一轮自然生效 */
  {
    const n = (v, lo, hi) => (v != null && v !== '' && isFinite(Number(v)) ? Math.min(Math.max(Math.round(Number(v)), lo), hi) : null);
    const modeIv = (seg, lo, hi) => {
      if (!seg || typeof seg !== 'object' || Array.isArray(seg)) return null;
      const o = {};
      if (['auto', 'on', 'off'].indexOf(seg.mode) >= 0) o.mode = seg.mode;
      const iv = n(seg.intervalMs, lo, hi); if (iv != null) o.intervalMs = iv;
      return Object.keys(o).length ? o : null;
    };
    const wl = modeIv(patch.wechatLive, 10000, 3600000); if (wl) out.wechatLive = wl;
    const ta = modeIv(patch.dingtalkTaskAi, 60000, 3600000); if (ta) out.dingtalkTaskAi = ta;
    const dt = modeIv(patch.dingtalkDttask, 60000, 3600000); if (dt) out.dingtalkDttask = dt;
    const st = modeIv(patch.stale, 60000, 3600000);
    if (st) {
      const s = patch.stale || {};
      const af = n(s.activeFrom, 0, 23); if (af != null) st.activeFrom = af;
      const at = n(s.activeTo, 1, 24); if (at != null) st.activeTo = at;
      const mad = n(s.maxAutoPerDay, 5, 200); if (mad != null) st.maxAutoPerDay = mad;
      const mph = n(s.maxPerGroupPerHour, 1, 10); if (mph != null) st.maxPerGroupPerHour = mph;
      const mg = n(s.minGapMs, 30000, 3600000); if (mg != null) st.minGapMs = mg;
      out.stale = st;
    }
    /* CRS 报备缺口扫描：只登记节奏与单轮草稿上限；没有任何「自动入队」键可写 */
    const ca = modeIv(patch.crsAi, 60000, 86400000);
    if (ca) {
      const md = n((patch.crsAi || {}).maxDrafts, 1, 20); if (md != null) ca.maxDrafts = md;
      out.crsAi = ca;
    }
    /* 统一账本：只收 mode 与单日体积上限（1MB–64MB） */
    if (patch.ledger && typeof patch.ledger === 'object' && !Array.isArray(patch.ledger)) {
      const lg = {};
      if (['auto', 'on', 'off'].indexOf(patch.ledger.mode) >= 0) lg.mode = patch.ledger.mode;
      const mb = n(patch.ledger.maxDayBytes, 1048576, 67108864); if (mb != null) lg.maxDayBytes = mb;
      if (Object.keys(lg).length) out.ledger = lg;
    }
    /* observe：只收通知类规则白名单的 mode（observe/notify/act），规则名不在名单即丢弃 */
    if (patch.observe && typeof patch.observe === 'object' && !Array.isArray(patch.observe)) {
      const ov = {};
      if (['auto', 'on', 'off'].indexOf(patch.observe.mode) >= 0) ov.mode = patch.observe.mode;
      if (patch.observe.rules && typeof patch.observe.rules === 'object' && !Array.isArray(patch.observe.rules)) {
        const RULES = ['reply.notify', 'report.reminder'];
        const rules = {};
        for (const k of RULES) {
          const seg = patch.observe.rules[k];
          if (seg && typeof seg === 'object' && ['observe', 'notify', 'act'].indexOf(seg.mode) >= 0) rules[k] = { mode: seg.mode };
        }
        ov.rules = rules;
      }
      if (Object.keys(ov).length) out.observe = ov;
    }
    /* 长任务队列：节奏 + 并发/租约/重试上限 */
    const jb = modeIv(patch.jobs, 2000, 300000);
    if (jb) {
      const jn = (v, lo, hi) => (v != null && v !== '' && isFinite(Number(v)) ? Math.min(Math.max(Math.round(Number(v)), lo), hi) : null);
      const mc = jn((patch.jobs || {}).maxConcurrent, 1, 4); if (mc != null) jb.maxConcurrent = mc;
      const lt = jn((patch.jobs || {}).leaseTtlMs, 60000, 3600000); if (lt != null) jb.leaseTtlMs = lt;
      const ma = jn((patch.jobs || {}).maxAttempts, 1, 10); if (ma != null) jb.maxAttempts = ma;
      out.jobs = jb;
    }
    /* 进度看门狗：节奏 + 连续失败阈值 + 是否进消息中心 */
    const wd = modeIv(patch.watchdog, 60000, 3600000);
    if (wd) {
      const wn = (v, lo, hi) => (v != null && v !== '' && isFinite(Number(v)) ? Math.min(Math.max(Math.round(Number(v)), lo), hi) : null);
      const fs = wn((patch.watchdog || {}).failStreakN, 2, 50); if (fs != null) wd.failStreakN = fs;
      if (typeof (patch.watchdog || {}).notify === 'boolean') wd.notify = patch.watchdog.notify;
      out.watchdog = wd;
    }
  }
  if (patch && Array.isArray(patch.probes)) out.probes = patch.probes.slice(0, 20).map(cleanProbe).filter(Boolean);
  if (patch && Array.isArray(patch.entries)) out.entries = patch.entries.slice(0, 30).map(cleanEntryGroup).filter(Boolean);
  if (patch && Array.isArray(patch.envSections)) out.envSections = sanitizeEnvSections(patch.envSections);
  if (patch && Array.isArray(patch.syshost)) out.syshost = patch.syshost.slice(0, 20).map(cleanSyshostItem).filter(Boolean);
  { const ints = patch && cleanIntegrations(patch.integrations); if (ints) out.integrations = ints; }
  if (patch && patch.devata && typeof patch.devata === 'object') {
    const d = patch.devata, o = {};
    for (const k of ['groupId', 'poolId', 'viewId']) if (str(d[k], 32) && /^[\w-]*$/.test(d[k])) o[k] = d[k].trim();
    if (Object.keys(o).length) out.devata = o;
  }
  if (patch && patch.agentloop && typeof patch.agentloop === 'object') {
    const a = patch.agentloop, o = {};
    if (str(a.pilotConfig, 512)) o.pilotConfig = a.pilotConfig.trim();
    if (Array.isArray(a.views)) o.views = a.views.slice(0, 10).map(cleanAgentView).filter(Boolean);
    if (Object.keys(o).length) out.agentloop = o;
  }
  if (patch && patch.ontology && typeof patch.ontology === 'object') {
    const a = patch.ontology, o = {};
    if (str(a.wechatDir, 300) && !/[\0]/.test(a.wechatDir)) o.wechatDir = a.wechatDir.trim();
    const md = Number(a.maxAgeDays);
    if (a.maxAgeDays != null && a.maxAgeDays !== '' && isFinite(md) && md >= 1 && md <= 90) o.maxAgeDays = Math.round(md);
    if (Object.keys(o).length) out.ontology = o;
  }
  /* 个人上下文开关：三个布尔 + 三个上限（上限越界即夹紧，空值忽略保留旧值） */
  if (patch && patch.context && typeof patch.context === 'object' && !Array.isArray(patch.context)) {
    const c = patch.context, o = {};
    for (const k of ['persona', 'memory', 'kb']) if (typeof c[k] === 'boolean') o[k] = c[k];
    const n = (v, lo, hi) => (v != null && v !== '' && isFinite(Number(v)) ? Math.min(Math.max(Math.round(Number(v)), lo), hi) : null);
    const mm = n(c.maxMemory, 0, 10); if (mm != null) o.maxMemory = mm;
    const mk = n(c.maxKb, 0, 10); if (mk != null) o.maxKb = mk;
    const mc = n(c.maxChars, 1000, 20000); if (mc != null) o.maxChars = mc;
    if (Object.keys(o).length) out.context = o;
  }
  /* 待回复（scripts/lib/reply/）：context=生成前上下文增强（画像/组织/本体恒本机，kb 源白名单默认关）；
   * decision=判定层（百炼决策模型）的开关/业务空间/批跑护栏；
   * 根键 mode/intervalMs 与 triage 的 mode/intervalMs＝待回复轮询与判桶巡检节奏（数据源页「定时任务」tab 编辑）。
   * send/suggest 等其余 replyAi 键维持手工编辑 config.json 的现状 */
  if (patch && patch.replyAi && typeof patch.replyAi === 'object' && !Array.isArray(patch.replyAi)) {
    const ra = patch.replyAi, ro = {};
    const n0 = (v, lo, hi) => (v != null && v !== '' && isFinite(Number(v)) ? Math.min(Math.max(Math.round(Number(v)), lo), hi) : null);
    if (['auto', 'on', 'off'].indexOf(ra.mode) >= 0) ro.mode = ra.mode;
    const ri = n0(ra.intervalMs, 15000, 3600000); if (ri != null) ro.intervalMs = ri;
    if (ra.triage && typeof ra.triage === 'object' && !Array.isArray(ra.triage)) {
      const t = ra.triage, to = {};
      if (['auto', 'on', 'off'].indexOf(t.mode) >= 0) to.mode = t.mode;
      const ti = n0(t.intervalMs, 60000, 7200000); if (ti != null) to.intervalMs = ti;
      if (Object.keys(to).length) ro.triage = to;
    }
    if (ra.context && typeof ra.context === 'object' && !Array.isArray(ra.context)) {
      const rc = ra.context;
      const kb = rc.kb && typeof rc.kb === 'object' && !Array.isArray(rc.kb) ? rc.kb : {};
      const o = {
        kb: {
          enabled: kb.enabled === true,
          sources: (Array.isArray(kb.sources) ? kb.sources : [])
            .map(s => String(s == null ? '' : s).trim()).filter(s => /^[\w-]{1,40}$/.test(s)).slice(0, 30)
        }
      };
      const n2 = (v, lo, hi) => (v != null && v !== '' && isFinite(Number(v)) ? Math.min(Math.max(Math.round(Number(v)), lo), hi) : null);
      const nk = n2(rc.maxKbHits, 0, 8); if (nk != null) o.maxKbHits = nk;
      const mc = n2(rc.maxChars, 400, 6000); if (mc != null) o.maxChars = mc;
      ro.context = o;
    }
    if (ra.decision && typeof ra.decision === 'object' && !Array.isArray(ra.decision)) {
      const d = ra.decision, o = {};
      if (['auto', 'on', 'off'].indexOf(d.mode) >= 0) o.mode = d.mode;
      /* 空串 = 显式清空（换空间时先清再填），非空必须是合法空间 ID */
      if (d.workspaceId === '' || (str(d.workspaceId, 80) && /^[A-Za-z0-9_-]{4,80}$/.test(String(d.workspaceId).trim()))) o.workspaceId = String(d.workspaceId || '').trim();
      if (str(d.model, 60) && /^[a-z][\w.-]{2,60}$/.test(String(d.model).trim())) o.model = String(d.model).trim();
      /* 区域格式两种都要收：cn-beijing / cn-hangzhou（无尾号）与 us-west-1（带尾号）——
       * 早先只认 AWS 式带尾号的写法，真实阿里云区域 cn-beijing 反而被拒 */
      if (str(d.region, 30) && /^[a-z]{2}-[a-z]+(-\d+)?$/.test(String(d.region).trim())) o.region = String(d.region).trim();
      const n3 = (v, lo, hi) => (v != null && v !== '' && isFinite(Number(v)) ? Math.min(Math.max(Math.round(Number(v)), lo), hi) : null);
      const tm = n3(d.timeoutMs, 3000, 120000); if (tm != null) o.timeoutMs = tm;
      const mc = n3(d.maxMsgChars, 100, 2000); if (mc != null) o.maxMsgChars = mc;
      const mp = n3(d.maxPerTick, 0, 20); if (mp != null) o.maxPerTick = mp;
      const cc = n3(d.concurrency, 1, 4); if (cc != null) o.concurrency = cc;
      const rt = n3(d.retryMs, 60000, 86400000); if (rt != null) o.retryMs = rt;
      for (const k of ['needReplyNo', 'courtesyYes', 'greetNeedMax', 'questionYes']) {
        const v = Number(d[k]);
        if (d[k] != null && d[k] !== '' && isFinite(v) && v >= 0 && v <= 1) o[k] = Math.round(v * 100) / 100;
      }
      if (Object.keys(o).length) ro.decision = o;
    }
    if (ra.wflow && typeof ra.wflow === 'object' && !Array.isArray(ra.wflow)) {
      const w = ra.wflow, wo = {};
      if (['auto', 'on', 'off'].indexOf(w.mode) >= 0) wo.mode = w.mode;
      const n4 = (v, lo, hi) => (v != null && v !== '' && isFinite(Number(v)) ? Math.min(Math.max(Math.round(Number(v)), lo), hi) : null);
      const mr = n4(w.maxPerRound, 1, 60); if (mr != null) wo.maxPerRound = mr;
      const cs = n4(w.chunkSize, 1, 12); if (cs != null) wo.chunkSize = cs;
      const wt = n4(w.timeoutMs, 30000, 600000); if (wt != null) wo.timeoutMs = wt;
      const wr = n4(w.retryMs, 60000, 86400000); if (wr != null) wo.retryMs = wr;
      const ds = n4(w.discoverMaxSamples, 6, 60); if (ds != null) wo.discoverMaxSamples = ds;
      if (Object.keys(wo).length) ro.wflow = wo;
    }
    if (Object.keys(ro).length) out.replyAi = ro;
  }
  /* 工作台问答判型（scripts/lib/ask/classify.js）：设置页 ask 分区只写 askAi.classify 的
   * 开关/空间/模型/区域/超时/截断/置信度阈值/缓存上限；其余键手工编辑 config.json。 */
  if (patch && patch.askAi && typeof patch.askAi === 'object' && !Array.isArray(patch.askAi)) {
    const aa = patch.askAi, ao = {};
    if (aa.classify && typeof aa.classify === 'object' && !Array.isArray(aa.classify)) {
      const c = aa.classify, o = {};
      if (['auto', 'on', 'off'].indexOf(c.mode) >= 0) o.mode = c.mode;
      /* 空串 = 显式清空（回落复用 replyAi.decision 的空间），非空必须是合法空间 ID */
      if (c.workspaceId === '' || (str(c.workspaceId, 80) && /^[A-Za-z0-9_-]{4,80}$/.test(String(c.workspaceId).trim()))) o.workspaceId = String(c.workspaceId || '').trim();
      if (str(c.model, 60) && /^[a-z][\w.-]{2,60}$/.test(String(c.model).trim())) o.model = String(c.model).trim();
      if (str(c.region, 30) && /^[a-z]{2}-[a-z]+(-\d+)?$/.test(String(c.region).trim())) o.region = String(c.region).trim();
      const na = (v, lo, hi) => (v != null && v !== '' && isFinite(Number(v)) ? Math.min(Math.max(Math.round(Number(v)), lo), hi) : null);
      const tm = na(c.timeoutMs, 3000, 60000); if (tm != null) o.timeoutMs = tm;
      const mq = na(c.maxQChars, 100, 1000); if (mq != null) o.maxQChars = mq;
      const cm = na(c.cacheMax, 20, 1000); if (cm != null) o.cacheMax = cm;
      const cf = Number(c.minConfidence);
      if (c.minConfidence != null && c.minConfidence !== '' && isFinite(cf) && cf >= 0 && cf <= 1) o.minConfidence = Math.round(cf * 100) / 100;
      if (Object.keys(o).length) ao.classify = o;
    }
    if (Object.keys(ao).length) out.askAi = ao;
  }
  /* 小橙（scripts/lib/pet/）：名字/称呼/捕获开关 + 复盘时间 + 记忆保留与上下文预算 + 技能白名单。
   * skills.enabled 整段替换（空数组 = 显式全关）；qoder 参考技能只收名称，最多 8 个。 */
  if (patch && patch.pet && typeof patch.pet === 'object' && !Array.isArray(patch.pet)) {
    const p = patch.pet, po = {};
    if (typeof p.enabled === 'boolean') po.enabled = p.enabled;
    if (p.name != null && str(p.name, 20) && p.name.trim()) po.name = p.name.trim();
    if (p.ownerName === '' || (str(p.ownerName, 40))) po.ownerName = String(p.ownerName || '').trim();
    if (p.address === '' || (str(p.address, 20))) po.address = String(p.address || '').trim();
    if (typeof p.chatCapture === 'boolean') po.chatCapture = p.chatCapture;
    if (p.voice && typeof p.voice === 'object' && !Array.isArray(p.voice)) {
      const v = p.voice, vo = {};
      if (typeof v.enabled === 'boolean') vo.enabled = v.enabled;
      if (typeof v.autoTts === 'boolean') vo.autoTts = v.autoTts;
      if (v.asrModel === 'qwen3-asr-flash') vo.asrModel = v.asrModel;
      if (v.ttsModel === 'qwen3-tts-flash' || v.ttsModel === 'qwen-tts-latest') vo.ttsModel = v.ttsModel;
      if (typeof v.ttsVoice === 'string' && /^[\w.-]{1,40}$/.test(v.ttsVoice.trim())) vo.ttsVoice = v.ttsVoice.trim();
      if (Object.keys(vo).length) po.voice = vo;
    }
    if (p.evolve && typeof p.evolve === 'object' && !Array.isArray(p.evolve)) {
      const e = p.evolve, eo = {};
      if (typeof e.enabled === 'boolean') eo.enabled = e.enabled;
      if (str(e.at, 5) && /^([01]\d|2[0-3]):[0-5]\d$/.test(String(e.at).trim())) eo.at = String(e.at).trim();
      if (typeof e.autoPersona === 'boolean') eo.autoPersona = e.autoPersona;
      if (typeof e.autoSkills === 'boolean') eo.autoSkills = e.autoSkills;
      if (Object.keys(eo).length) po.evolve = eo;
    }
    if (p.memory && typeof p.memory === 'object' && !Array.isArray(p.memory)) {
      const m = p.memory, mo = {};
      const n = (v, lo, hi) => (v != null && v !== '' && isFinite(Number(v)) ? Math.min(Math.max(Math.round(Number(v)), lo), hi) : null);
      const ranges = {
        dailyKeepDays: [1, 365], shortKeepDays: [1, 365], journalKeepDays: [7, 730],
        dailyMax: [50, 20000], shortMax: [10, 5000], longMax: [20, 5000],
        maxContextDaily: [0, 20], maxContextShort: [0, 20], maxContextLong: [0, 20],
        maxChars: [1000, 20000]
      };
      for (const k of Object.keys(ranges)) {
        const v = n(m[k], ranges[k][0], ranges[k][1]); if (v != null) mo[k] = v;
      }
      const mc = Number(m.minConfidence);
      if (m.minConfidence != null && m.minConfidence !== '' && isFinite(mc) && mc >= 0 && mc <= 1) mo.minConfidence = Math.round(mc * 100) / 100;
      if (Object.keys(mo).length) po.memory = mo;
    }
    if (p.skills && typeof p.skills === 'object' && !Array.isArray(p.skills)) {
      const s = p.skills, so = {};
      let ids = ['workbench', 'kb', 'memory', 'daily', 'evolution'];
      try { ids = require('./pet/skills').BUILTIN.map(b => b.id); } catch (e) { /* 模块异常时用内置口径 */ }
      if (Array.isArray(s.enabled)) {
        so.enabled = Array.from(new Set(s.enabled.map(x => String(x == null ? '' : x).trim()).filter(x => ids.indexOf(x) >= 0)));
      }
      if (Array.isArray(s.qoder)) {
        so.qoder = Array.from(new Set(s.qoder.map(x => String(x == null ? '' : x).trim())
          .filter(x => /^[\w@.:\u4e00-\u9fa5 -]{1,80}$/.test(x)))).slice(0, 8);
      }
      if (Object.keys(so).length) po.skills = so;
    }
    if (Object.keys(po).length) out.pet = po;
  }
  /* 微信接入：路径只收绝对路径或 ~/ 开头（不接受相对路径与 URL）；发送通道只收开关与披露开关 */
  if (patch && patch.wechat && typeof patch.wechat === 'object' && !Array.isArray(patch.wechat)) {
    const w = patch.wechat, o = {};
    const pathOk = v => typeof v === 'string' && v.length <= 300 && !/[\0\r\n]/.test(v) && (/^\//.test(v) || /^~\//.test(v));
    for (const k of ['appPath', 'containerPath']) {
      if (typeof w[k] !== 'string') continue;
      const v = w[k].trim();
      if (!v) o[k] = '';
      else if (pathOk(v)) o[k] = v;
    }
    const n = (v, lo, hi) => (v != null && v !== '' && isFinite(Number(v)) ? Math.min(Math.max(Math.round(Number(v)), lo), hi) : null);
    const si = n(w.scanIntervalMs, 5000, 600000); if (si != null) o.scanIntervalMs = si;
    if (w.send && typeof w.send === 'object' && !Array.isArray(w.send)) {
      const sv = {};
      if (typeof w.send.enabled === 'boolean') sv.enabled = w.send.enabled;
      if (typeof w.send.disclosure === 'boolean') sv.disclosure = w.send.disclosure;
      if (Object.keys(sv).length) o.send = sv;
    }
    if (Object.keys(o).length) out.wechat = o;
  }
  /* Waker 接管：mode off/auto（on 视同 auto），节奏与限频逐项夹紧 */
  if (patch && patch.wakerAuto && typeof patch.wakerAuto === 'object' && !Array.isArray(patch.wakerAuto)) {
    const a = patch.wakerAuto, o = {};
    if (['auto', 'on', 'off'].indexOf(a.mode) >= 0) o.mode = a.mode === 'on' ? 'auto' : a.mode;
    const n = (v, lo, hi) => (v != null && v !== '' && isFinite(Number(v)) ? Math.min(Math.max(Math.round(Number(v)), lo), hi) : null);
    const iv = n(a.intervalMs, 15000, 3600000); if (iv != null) o.intervalMs = iv;
    const ma = n(a.maxAgeSec, 30, 3600); if (ma != null) o.maxAgeSec = ma;
    const mh = n(a.maxPerHour, 1, 60); if (mh != null) o.maxPerHour = mh;
    const md = n(a.maxPerDay, 1, 1000); if (md != null) o.maxPerDay = md;
    const cs = n(a.cooldownSec, 0, 600); if (cs != null) o.cooldownSec = cs;
    const idl = n(a.idleMinSec, 0, 600); if (idl != null) o.idleMinSec = idl;
    const imw = n(a.idleMaxWaitSec, 0, 1800); if (imw != null) o.idleMaxWaitSec = imw;
    if (Object.keys(o).length) out.wakerAuto = o;
  }
  /* Waker 拟稿通道：模型名只收安全字符；推理档位枚举；超时夹在 30-600 秒 */
  if (patch && patch.waker && typeof patch.waker === 'object' && !Array.isArray(patch.waker)) {
    const w = patch.waker, o = {};
    if (typeof w.model === 'string') {
      const v = w.model.trim();
      if (!v) o.model = '';
      else if (/^[A-Za-z0-9._:\/-]{1,60}$/.test(v)) o.model = v;
    }
    if (['low', 'medium', 'high', 'xhigh', 'max'].indexOf(w.reasoningEffort) >= 0) o.reasoningEffort = w.reasoningEffort;
    const n = (v, lo, hi) => (v != null && v !== '' && isFinite(Number(v)) ? Math.min(Math.max(Math.round(Number(v)), lo), hi) : null);
    const ts = n(w.timeoutSeconds, 30, 600); if (ts != null) o.timeoutSeconds = ts;
    if (Object.keys(o).length) out.waker = o;
  }
  /* Harness 观测缓存：5 秒 - 10 分钟，夹紧即可 */
  if (patch && patch.harness && typeof patch.harness === 'object' && !Array.isArray(patch.harness)) {
    const n = (v, lo, hi) => (v != null && v !== '' && isFinite(Number(v)) ? Math.min(Math.max(Math.round(Number(v)), lo), hi) : null);
    const ttl = n(patch.harness.observeTtlMs, 5000, 600000);
    if (ttl != null) out.harness = { observeTtlMs: ttl };
  }
  /* 装配提案：只收布尔开关；写回没有配置项（首期硬关闭） */
  if (patch && patch.wakerAssemble && typeof patch.wakerAssemble === 'object' && !Array.isArray(patch.wakerAssemble)) {
    if (typeof patch.wakerAssemble.enabled === 'boolean') out.wakerAssemble = { enabled: patch.wakerAssemble.enabled };
  }
  /* QoderWake 链接：仅 https，空串 = 清除（回落未配置） */
  if (patch && patch.qoderwake && typeof patch.qoderwake === 'object' && !Array.isArray(patch.qoderwake)) {
    const q = patch.qoderwake, o = {};
    for (const k of ['downloadUrl', 'docsUrl']) {
      if (typeof q[k] !== 'string') continue;
      const v = q[k].trim();
      if (!v) o[k] = '';
      else if (/^https:\/\/[^\s"'<>]{4,300}$/.test(v)) o[k] = v;
    }
    if (Object.keys(o).length) out.qoderwake = o;
  }
  return out;
}
function save(patch) {
  const cur = readJson(paths().config) || { version: 1 };
  const clean = sanitize(patch);
  const next = merge(cur, clean);
  /* merge 对空对象是「保留旧值」语义；features/plugins/atoms/prompts 为整段替换（设置页全量提交开关，空 = 全部恢复自动探测 / 内置默认） */
  if (clean && clean.features) next.features = clean.features;
  if (clean && clean.plugins) next.plugins = clean.plugins;
  if (clean && clean.atoms) next.atoms = clean.atoms;
  if (clean && clean.prompts) next.prompts = clean.prompts;
  next.version = 1;
  next.updatedAt = new Date().toISOString();
  secureWrite(paths().config, JSON.stringify(next, null, 2));
  return next;
}

/* 文件权限自检（系统设置 · 安全）：目录应 0700、文件应 0600 */
function permAudit() {
  const p = paths(), rows = [];
  const chk = (fp, want) => {
    try {
      const st = fs.statSync(fp), mode = st.mode & 0o777;
      rows.push({ path: fp, mode: '0' + mode.toString(8), want: '0' + want.toString(8), ok: (mode & ~want) === 0 });
    } catch (e) { /* 不存在不列 */ }
  };
  chk(p.home, 0o700); chk(p.config, 0o600); chk(p.active, 0o600); chk(p.users, 0o700);
  try {
    for (const id of fs.readdirSync(p.users)) {
      chk(path.join(p.users, id), 0o700);
      chk(path.join(p.users, id, 'profile.json'), 0o600);
    }
  } catch (e) { /* 无用户目录 */ }
  return rows;
}

/* 子进程环境：PATH 补齐 + 生效配置中的 bin/浏览器/devata 覆盖（不含任何凭据） */
function childEnv(extra) {
  const c = load();
  const env = { ...process.env, PATH: childPath() };
  if (c.bins.a1) env.A1_BIN = expand(c.bins.a1);
  if (c.bins.dws) env.DWS_BIN = expand(c.bins.dws);
  if (c.bins.kunpengTools) env.OW_KUNPENG_TOOLS = expand(c.bins.kunpengTools);
  if (c.bins.python3) env.OW_PYTHON = expand(c.bins.python3);
  if (c.bins.ossutil) env.OW_OSSUTIL = expand(c.bins.ossutil);
  if (c.bins.qodercli) {
    const q = resolveBin(c.bins.qodercli);
    env.OW_QODERCLI = q.exists ? q.resolved : expand(c.bins.qodercli);
  }
  if (c.bins.dsh) env.DSH_BIN = expand(c.bins.dsh);
  if (c.dsh && c.dsh.home) env.DSH_HOME = expand(c.dsh.home);
  if (c.browser.cdp) env.CHROME_CDP = c.browser.cdp;
  for (const k of ['groupId', 'poolId', 'viewId']) {
    if (c.devata && c.devata[k]) env['OW_DEVATA_' + k.toUpperCase()] = c.devata[k];
  }
  env.OW_CONFIG_FILE = paths().config;
  return Object.assign(env, extra || {});
}

module.exports = {
  ROOT, GROUPS, ENV_MAP, PROBE_BUILTIN, home, paths, defaults, load, loadFile, resolved, save, sanitize,
  sanitizeEnvSections, secureWrite, ensureDir, readJson, resolveBin, resolveBins, resolveKunpeng, resolveModuleDir, expand, childPath, childEnv, permAudit
};
