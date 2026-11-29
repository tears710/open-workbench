#!/usr/bin/env node
'use strict';
/*
 * Open Workbench · 本地触发桥（页面 → 本机 CLI 的人工触发通道 + 账号 / 凭据 / 系统设置的唯一读写方）
 *
 * 页面（file:// 双击或本地静态服务）fetch http://127.0.0.1:8765 触发白名单动作：
 *   GET  /health                 探活（version + rootHash 供页面确认桥属于本工作台目录）
 *   POST /okr-ai                 node scripts/okr_ai.js —— LLM 建议（花钱，仅人工点击触发）
 *   POST /refresh {group?}       node scripts/refresh.js [--only <group>]（/refresh-okr 为 okr 组别名）
 *   POST /sync-dry               页面编辑层 → data/okr_edits.json → okr_write.py dry-run（不落笔）
 *   POST /sync-confirm           页面勾选项 → data/okr_edits.confirm.json → okr_write.py --confirm
 *   POST /okr-progress           述职进展回填：页面勾选的 O 进展记录 + KR 状态 → okr-public MCP
 *                                （lippi-goal.addProgress / updateKrProgress，OAuth Bearer；未授权 401）
 *   账号：GET /auth/status · POST /auth/login · POST /auth/logout · GET /chrome/profiles · GET /auth/detect
 *     · GET /browser/status · POST /browser/open（工作台专用浏览器：独立数据目录 + 调试端口，
 *       免系统权限经 CDP 读取 OA 登录态；Cookie 只在内存拼 header，不落盘）
 *   个人中心：GET /profile · PUT|DELETE /profile/session · POST /profile/test · PUT /profile/source · PUT /profile/prefs
 *     （内网平台共用一份 OA 登录态 Cookie：个人中心填 OA 系统链接 + 浏览器登录态/粘贴会话，只存一份、只校验一次身份）
 *   人设与上下文：GET /persona（三文件清单 + 上下文源状态与开关）· GET|PUT /persona/doc?id=（人设正文读写，OW_HOME/persona 0600）
 *     · GET /persona/preview?q=（AI 注入的个人上下文预览：人设 / Qoder 记忆 / 可选知识库检索三层）
 *   系统设置：GET|PUT /config · GET /users · DELETE /users/:empId
 *   公众号：GET|PUT /wechat-qr（data/wechat_qr.js 的 url 字段，settings 页维护；空 = 右下角微信图标不渲染）
 *   品牌 Logo：POST /brand/logo?name=（原始图片字节；scripts/lib/brandlogo.js 校验位图魔数后经 ossutil
 *     上传到用户配置的 OSS 桶（env OW_LOGO_BUCKET 或 tools/cases.json oss 段）的 open-workbench/brand/ 前缀，
 *     未配置时返回 503 并提示配置；对象 public-read、返回公网 URL 由设置页回填 brand.logo；凭据仍只在本机 ~/.ossutilconfig）
 *   静态托管：GET|HEAD / 及站点文件（scripts/lib/statics.js 四条护栏：扩展名白名单——.json 恒不服务、
 *     相对段/隐藏段拒绝、resolve+realpath 双层越界检查、OW_HOME 拒绝；页面导航无自定义头，在桥检查序列最前）
 *   视频案例流：GET|HEAD /media/video/<token>（案例库视频区，本地挂载目录见 tools/cases.json videos.dirs；
 *     scripts/lib/videomount.js——token 反查不收路径、Range 206 流式、cross-site 拒外站 <video> 内嵌取流）
 *   /live 网关：GET /live/schema · GET /live/<id>?args（恒只读，registry 声明式目录 + 缓存 + single-flight）
 *     · GET|POST /live/auth（oauth 面 okr-public / crs-demand-mcp：DCR+PKCE 一次性浏览器授权，token 0600 落盘）
 *   能力：GET /caps（实时 caps 判定；PUT /config 后重物化 _caps.js；POST /refresh 对未配置组返回 409+missing）
 *   指引：GET /guides · POST /guide/check {guide,step} · POST /guide/act {guide,step,confirm}
 *     （scripts/lib/guides.js：检测步只读；aitable-provision 动作步需 confirm=true 二次确认，
 *      经 dws +base-bootstrap / +table-bootstrap 建表并回写 tools 配置）
 *   知识库：GET|PUT /kb/config · GET /kb/discover|sources|list|search|read|models · POST /kb/test|summary（scripts/lib/kb/）
 *   工作台问答：GET /ask/meta[?assistant=pet] · POST /ask/chat {q,scopes,history,assistant,attachments}
 *     · POST /ask/stream（同入参，SSE 逐帧推判型/检索/记忆/思考/工具/正文，首帧 <0.1s）· POST /ask/upload?name=（原始字节）
 *     （scripts/lib/ask/；七类范围检索 + 引用编号，附件暂存 OW_HOME/ask-attachments 后以 --attachment 交给 QoderCLI，
 *     回答只走本机 QoderCLI localOnly，无引擎退化为引用列表；知识库范围会把查询词发给已配置来源）
 *   小橙（桌宠个人助手）：GET /pet/overview|meta|config|persona|persona/doc|persona/versions|skills|memory|memory/search|evolve|context
 *     · PUT /pet/config|persona/doc|skills|memory/long · POST /pet/persona/restore|memory/note|memory/long|memory/pin
 *       |evolve/run|evolve/apply|evolve/revert|evolve/dismiss · DELETE /pet/memory/<layer>/<id>
 *     （scripts/lib/pet/；独立人设三文件 + 内置技能 + daily/short/long 三层记忆 + 每日复盘提案；
 *     数据只存 OW_HOME/pet（0600）；ask 的 assistant=pet 注入人设/记忆/技能并记录当天对话摘要）
 *   日周报：GET /report/state|automations|weeklies|weekly|ppl-review|cloud-metrics · POST /report/save|draft|send|weekly-save|weekly-send|ppl-ai|ppl-refresh
 *     （scripts/lib/report/；本地 dws 读写真 AI 表格「日报跟踪记录」当日草稿 + 钉钉文档空间「双周报」目录 / 正文
 *     读取与覆盖写回（白名单命中 + baseHash 冲突检查 + 本地备份）、本期日报 × CRM PPL 核对、云资源环比快照，
 *     SSH → ECS QoderWake run-now 提前触发初稿 / 提交；写只收白名单字段，日期恒北京今日）
 *   AgentLoop：GET /agentloop · PUT|DELETE /agentloop/credentials · POST /agentloop/test · GET /agentloop/ticket?refresh=1
 *     （阿里云 AKSK 经 credctl 加密托管，只写不回显；ticket 为 SLS 免登票据，仅本机回环下发）
 *   ECS 反代：127.0.0.1:8770–8779 根挂载监听（scripts/lib/wakeproxy.js，每个带凭据远端 endpoint 一个；
 *     Basic Auth 桥侧注入 + 剥嵌入限制头 + upgrade 透传，端口表经 /health.proxies 下发——
 *     数字员工页 ECS Tab 内嵌即免认证）
 *   三类健康：GET /health/state · POST /health/check {group?} · POST /health/renew {keys?, waitMs?}
 *     （CLI 登录态 / MCP 连接器 / 本地 Cookie 现场重检 → data/health.js；Cookie 层仍由 gen_sysstatus.py 执行。
 *      renew = 打开登录态过期平台的续期入口——URL 只取自 platforms.json 的 https 登记、不接受请求体地址，
 *      等 SSO 静默续期后自动重跑 Cookie 层判活；浏览器侧的续期桥不碰 Cookie）
 *   日志审计：GET /logs/audit?hours=24&events=400
 *     （桥运行 / 错误日志 + 动作审计 JSONL + 刷新熔断 / 各组 lastRun / PID / 刷新锁上下文；
 *      强信号识别、规则归因、一律脱敏；常驻监控每 60s 物化 data/logaudit.js，OW_LOGAUDIT=off 关停。
 *      动作审计在 run() 内追加 ~/.open-workbench/logs/actions.jsonl，失败才留末尾输出）
 *   MCP 连接器：GET /mcp[?snippet=名] · POST /mcp/check {name|all} · PUT /mcp/server · DELETE /mcp/server
 *     （发现四处配置并标注生效宿主；握手走 initialize + tools/list；写入只动 mcpServers 键、写前备份，
 *      改宿主配置需 config.json mcp.hostWrite=true 且请求带 confirm=连接器名）
 *   MCP 服务：POST|DELETE /mcp/service（scripts/lib/mcpserver/，数据接口只读封装 + task scope 白名单长任务，供外部智能体接入）
 *     （Bearer API KEY 主门：owk_ 多 key + scope + 审计，scripts/mcpkeys.js 管理；对 X-Open-Workbench 头豁免
 *      ——命令行客户端带的是 Authorization 而非浏览器自定义头；enabled=auto 无未吊销 key 即 404 隐藏；
 *      config.mcp.service.port 设置时同进程另起专用 listener，主门仍是 API KEY）
 *   Agent 调度（magpie）：GET /magpie/state|models|quota|usage|jobs|job?id=
 *     · POST /magpie/model {agent,model}（magpie <agent> <model>）· POST /magpie/profile {action:use|save|rm,name}
 *     · POST /magpie/ai {engine,model}（工作台 AI 通道：auto|qodercli|dashscope|magpie）
 *     · POST /magpie/dispatch {runtime,prompt,agent?,model?,confirm:true} · POST /magpie/dispatch/cancel {id}
 *       · POST /magpie/dispatch/clear
 *     （scripts/lib/magpie/；agent 列表与 profile 来自本机 magpie CLI，模型/配额/用量读本地网关只读端点；
 *      派发只认白名单运行器，prompt 只经 stdin 不进 argv，无 shell，独立进程 + 超时/取消/输出上限/并发上限）
 *   数据新鲜度：GET /freshness（各常驻 worker 状态 + 快照 mtime + 监督器状态 + 账本/闸门统计，页面 60s 轮询）
 *     · GET /stale/report（逐组 TTL / 距今 / 熔断，只读）· POST /stale/run（立即巡检一轮）
 *     （scripts/lib/live/stale.js：按 datasource-model.js FRESH_TTL 判过期，自动挑一组补刷，
 *      走桥内 actRefresh ⇒ 与手动刷新共用 BUSY 和 refresh.js 的 .refresh.lock。这是「页面不再提示
 *      手动刷新」的执行端：数据旧了由桥自己补，用户侧不需要知道快照这层存在）
 *   统一账本（P0）：data/ledger/YYYY-MM-DD.jsonl（scripts/lib/ledger.js，OW_LEDGER=off 关停；
 *     只记判定结论与元数据——reply 每轮/每条判定、stale pick/熔断/补刷、today 扫描摘要与通知指纹、
 *     crs 状态迁移；正文永不过 redact，HOST_ONLY 永不同步）。公共准入闸 scripts/lib/admit.js
 *     （OW_ADMIT=off 逃生舱；reply.notify 规则层判定走权威档，其余判定暂只记账不改行为）
 *   observe 干跑（P1）：scripts/lib/observe.js，OW_OBSERVE——规则级 act|notify|observe，
 *     observe 只记账 would_act、不通知不写不发送（首批白名单 reply.notify / report.reminder）
 *   长任务队列（P2）：POST /jobs · GET /jobs[/:id] · POST /jobs/:id/cancel（scripts/lib/jobs.js +
 *     lib/live/jobs.js，OW_JOBS）：OW_HOME/jobs.json 持久化队列 + 资源租约（qodercli/dws/browser/
 *     refresh 同资源串行），只收 AI 长任务，与 BUSY 零交集；SSE job-events 只推计数。
 *     进度看门狗（scripts/lib/watchdog.js，OW_WATCHDOG）：确定性 stalled 判定（任务卡住/同源连续
 *     失败/刷新锁卡死/worker 持续 error），结论写账本；SSE watchdog 只推计数
 *   待回复：GET /reply/candidates（微信+钉钉统一收件流，★不含消息正文★）
 *     · POST /reply/suggest {id}（本机 QoderCLI 生成建议，正文只驻进程内 LRU，不落盘不进日志）
 *     · POST /reply/state {id,action:copied|dismiss}（已复制/忽略状态位，按会话指纹跨轮次保留）
 *     · POST /reply/send {id,text}（钉钉真发送：dws chat message send 以本人身份发出，保留 AI 角标；
 *       微信侧无发送通道，回 unsupported_channel，只复制 + weixin:// 唤起。审计落 OW_HOME 的 send 表，
 *       读出面 GET /reply/sends）
 *     （scripts/lib/live/reply.js 每 60s 聚合候选；2026-10-21 起「判定层」改走百炼决策模型
 *      decision-model-preview（scripts/lib/reply/decide.js，经 bl 调用）：只发对方最后一条（截断）
 *      + 会话元数据，经 stdin→TLS，不落盘、不进日志；结论（是否需回复/寒暄/问句/紧急度）按 fp 缓存。
 *      建议正文生成仍是本机 QoderCLI：engine 锁 qodercli + localOnly，本机引擎缺失即硬失败
 *      no_local_engine，绝不回落 DashScope——不是降级，是拒绝。SSE 只推计数。
 *      生成前上下文增强见 scripts/lib/reply/enrich.js：画像/组织架构/本体找人纯本机，kb 检索默认关）
 *   当日任务项：GET /reply/tasks（驾驶舱「今日任务」视图：候选 × 本机判定库 join，★不含正文★）
 *     · POST /reply/tasks/run（立即识别一轮；不 await，回 started，跑完走 SSE）
 *     · POST /reply/tasks/state {fp,state:done|ignored|todo}（完成/忽略会同步压掉消息中心那条候选）
 *     （scripts/lib/live/triage.js 每 15min 一轮 ⇒ scripts/lib/reply/triage.js：规则预筛零成本剔掉
 *      内部群/同事单聊/机器人播报/已判寒暄，余下按会话指纹批量送本机模型判桶 me/nobody/handled/none，
 *      结论落 OW_HOME sqlite 的 triage 表、不进 data/。指纹未变即命中缓存，稳态多数轮次 0 次模型调用。
 *      隐私红线同 suggest：localOnly、绝不回落云端。SSE triage-tasks 只推计数）
 *   客户组织架构：GET /custorg（台账视图）· POST /custorg/import {text}（粘贴 JSON/CSV，按客户键合并）
 *     · POST /custorg/clear {keys?}（全清或按客户键清）——data/cust_org.json，0600、仓库外
 *   方案工坊：GET /presales/state · GET /presales/minute?id= · POST /presales/extract|confirm|dispatch
 *     |run/refresh|archify · GET /presales/artifact/<runId>/architecture.html（沙箱预览，排在 X-Open-Workbench 之前）
 *     （scripts/lib/presales/；素材只取听记「摘要+待办+参与人」，需求卡本机模型提炼 + 人工确认后才建运行记录；
 *      派发是云端动作，必须 confirm:true 才调 multica 建 issue（指派解决方案构建小队）；Archify 架构图独立可生成；
 *      运行记录落 OW_HOME/presales（0600），快照 data/presales-runs.js 只含需求卡与状态）
 *
 * 红线：命令白名单（不接收任意 shell）；仅 bind 127.0.0.1；Host/Origin 双检查 + 非 /health 必带 X-Open-Workbench: 1
 *   （自定义头迫使浏览器预检，挡跨站表单写入）；CORS 只回显 null / 本机回环 Origin。
 *   凭据只写不回显：响应只给掩码，子进程输出回传前脱敏；文件 0600、目录 0700，tmp → rename → chmod。
 *   对 CRD 的写仍逐项人工确认——页面勾选即确认，冲突项默认不勾，勾选后才随 --accept-conflicts 覆盖；
 *   述职进展回填（/okr-progress）同样只写页面勾选项，桥不自动补充。
 * 手动启动：npm run bridge（Ctrl-C 退出；不启动时页面零请求，自动降级为终端命令提示）。
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const config = require('./lib/config');
const platform = require('./lib/platform');
const util = require('./lib/util');
const profile = require('./lib/profile');
const identity = require('./lib/identity');
const cdp = require('./lib/cdp');
const userspace = require('./lib/userspace');
const persona = require('./lib/persona');
const agentloop = require('./lib/agentloop');
const health = require('./lib/health');
const scan = require('./lib/scan');
const skills = require('./lib/skills');
const prompts = require('./lib/prompts');
const mcp = require('./lib/mcp');
const statics = require('./lib/statics');
const videomount = require('./lib/videomount');
const wakeproxy = require('./lib/wakeproxy');
const registryMod = require('./lib/live/registry');
const mcpauth = require('./lib/live/mcpauth');
const kb = require('./lib/kb');
const ask = require('./lib/ask');
const report = require('./lib/report');
const notify = require('./lib/notify');
/* 数字分身管理（2026-11-04）：/twins /bindings /qa /groups /bot/dingtalk 路由。
 * 库在 OW_HOME/twins.db（仓库外），快照 data/twins.js 只含脱敏元数据；凭据只从运行节点环境读。 */
const twinSvc = require('./lib/twin');
/* 方案工坊（2026-11-11）：听记 → 人工确认需求卡 → Multica 小队派发 / Archify 架构图。
 * 运行记录在 OW_HOME/presales（0600），快照 data/presales-runs.js 只含需求卡与状态。 */
const presalesSvc = require('./lib/presales');
const logaudit = require('./lib/logaudit');
const opsRoutesLib = require('./lib/routes/ops');
const feedbackLib = require('./lib/feedback');
const magpie = require('./lib/magpie');
const cockpit = require('../assets/models/cockpit-model');
const caps = require('./lib/caps');
const capsdoc = require('./lib/capsdoc');
const pluginLib = require('./lib/plugins');
const packHost = require('./lib/packs/host');
/* DSH 插件管理面：只读装配 + patch 启停 + dsh plugin 装卸，不加载 DSH 插件代码 */
const dshPluginLib = require('./lib/dshplugins');
const collectionsLib = require('./lib/collections');
const site = require('./lib/site');
const brandlogo = require('./lib/brandlogo');
const pets = require('./lib/pets');
const MODEL = require('../assets/models/datasource-model');

/* 端口候选：默认 8765 起连续 5 个，占用自动 +1（页面按同序列探测并校验 service 标识） */
const PORTS = process.env.OW_BRIDGE_PORT ? [parseInt(process.env.OW_BRIDGE_PORT, 10)] : [8765, 8766, 8767, 8768, 8769];
let portIdx = 0;
let opsRoutes = null;
const ROOT = path.join(__dirname, '..');
const ROOT_DIR = process.env.OW_ROOT || ROOT;
/* pack 宿主：桥 listen 后加载「已安装且启用」的 schema 2 包后端；单包失败隔离，不影响桥启动。
 * 只做加载/注销，不注册路由、能力、刷新组与定时任务（消费面后续阶段）。 */
const packsHost = packHost.create({
  root: ROOT_DIR,
  log: m => console.log('  [' + stamp() + '] ' + m)
});
const petSvc = require('./lib/pet').create({
  root: ROOT_DIR,
  cfg: () => config.load(),
  busyFn: () => BUSY,
  save: patch => config.save(patch)
});
/* Waker 微信接入（2026-11-26）：/waker/* 绑定 QoderWake Waker 到本人微信群聊/单聊；
 * 默认只出草稿；打开会话接管 + 全局发送通道后，/waker/auto 的 worker 会自动拟稿并发送。
 * 绑定与回复明细在本机 OW_HOME/waker.db（0600，明细供审计、不上传）；发送用草稿仍驻进程内存。 */
const wakerSvc = require('./lib/waker').create({
  root: ROOT_DIR,
  cfgFn: () => config.load(),
  log: m => console.log('  [' + stamp() + '] ' + m)
});
/* QoderWake 只读观测（/harness/observe）与装配提案（/twins/:id/proposals）：
 * 与 Waker 服务共用 client；观测有 TTL 缓存，正文不落库、不进日志。twin 桥单例先建，
 * 保证 HTTP 面与群事件面共用同一 drafts Map。 */
const wakerObserveSvc = require('./lib/waker/observe').create({
  client: wakerSvc.client,
  ttlMs: (function () { try { return Number(((config.load() || {}).harness || {}).observeTtlMs) || undefined; } catch (e) { return undefined; } })(),
  log: { info: () => {}, warn: m => console.log('  [' + stamp() + '] waker.observe ' + m) }
});
twinSvc.getDefault({
  root: ROOT_DIR,
  wakerClient: wakerSvc.client,
  observe: wakerObserveSvc,
  assembleEnabled: function () {
    try { const w = (config.load() || {}).wakerAssemble; return !(w && w.enabled === false); } catch (e) { return true; }
  }
});
const askSvc = ask.create({ root: ROOT_DIR, pet: petSvc });
/* /live 网关实例：缓存放 ROOT/data/live-cache（已 gitignore，随用户空间隔离走 OW_ROOT） */
const livegw = require('./lib/live').create({ cacheDir: path.join(ROOT_DIR, 'data', 'live-cache') });
/* 入站任务面：jobs 队列在下方创建，这里先占位，MCP 工具调用时再取（启动顺序无关） */
let inboundSvc = null;
/* MCP 服务端（数据接口只读封装 + 白名单任务面）：挂 /mcp/service（见头部注释）；freshness/healthState
 * 闭包注入（读实时 BUSY / livegw 缓存状态，与 GET /freshness、GET /health/state 同口径）。 */
const mcpsvc = require('./lib/mcpserver').create({
  livegw, kb, report, notify,
  cfg: () => config.load(),
  redact,
  root: ROOT_DIR,
  inbound: () => inboundSvc,
  /* 外置包：MCP 工具随包启停出现/消失，pack:<id> scope 调用时复核包仍启用 */
  packs: pluginLib,
  /* 业务 scope 只在对应能力就绪时上线；核心只读 scope 恒可用 */
  scopeReady: (scope) => {
    if (scope === 'live') return livegw.schema().entries.length > 0;
    if (scope === 'report') {
      try { const c = capsView().caps.report; return !!(c && c.state === 'ok'); } catch (e) { return false; }
    }
    return true;
  },
  freshness: () => freshnessView(),
  healthState: () => ({
    ok: true, snapshot: prevHealth(), groups: MODEL.healthGroups(),
    cliSpecs: MODEL.cliChecks().map(c => ({ k: c.k, name: c.name, ico: c.ico, fix: c.fix, fixCmd: c.fixCmd })),
    owner: userspace.readOwner(ROOT_DIR)
  })
});
/* 进程内事件总线（T2.2）：evhost 的 im-event / host-status → GET /events SSE 扇出 */
const bus = require('./lib/live/bus').create();
/* 微信接入（/wechat/locate + /wechat/keys/*）：本机资源扫描、密钥六步向导、发送通道探测。
 * 扫描只读；向导与发送的写动作都在 OW_HOME/wx/（0600）。 */
const wechatSvc = require('./lib/wechat').create({
  root: ROOT_DIR,
  cfg: () => config.load(),
  bus: bus,
  sender: wakerSvc.sender,
  log: m => console.log('  [' + stamp() + '] ' + m)
});
/* Waker 接管自动回复：微信同步事件驱动 + 定时兜底；默认 off（config.wakerAuto.mode） */
const wakerAutoSvc = require('./lib/waker/auto').create({
  root: ROOT_DIR,
  waker: wakerSvc,
  bus: bus,
  cfg: () => config.load(),
  log: m => console.log('  [' + stamp() + '] ' + m)
});
wakerSvc.setAuto(wakerAutoSvc);
/* 统一 Trigger 账本（P0）：data/ledger/YYYY-MM-DD.jsonl append-only 判定结论（只记元数据，
 * 正文永不过 redact，HOST_ONLY 永不同步）。公共准入闸 admit：reply.notify 等规则层的
 * 权威判定（OW_ADMIT=off 逃生舱）。 */
const ledgerSvc = require('./lib/ledger').create({ root: ROOT_DIR, cfg: () => config.load() });
const admitSvc = require('./lib/admit').create({ cfg: () => config.load() });
/* observe 干跑（P1）：规则级 act|notify|observe，observe 只记账 would_act */
const observeSvc = require('./lib/observe').create({ cfg: () => config.load(), ledger: ledgerSvc });
/* 钉钉事件宿主（T2.1）：dws event +listen-im 的常驻子进程，im-event 经 onEvent 交 T2.2 bus 扇出 */
const evhost = require('./lib/live/host').create({
  root: ROOT_DIR,
  cfg: () => config.load(),
  envFn: () => childEnv(),
  /* SSE 只通知「有新事件」（元数据），消息内容经消费者打分后落快照、刷新页面取用 */
  onEvent: (ev, meta) => bus.emit('im-event', { at: meta.at, file: meta.file }),
  onStatus: st => bus.emit('host-status', { status: st.status, at: st.updatedAt || null, note: st.note || null })
});
/* 钉钉事件消费者（T2.2）：watch eventsDir → 打分/去重/归档 → data/dingtalk-todos.{json,js} */
const consumer = require('./lib/live/consumer').create({
  root: ROOT_DIR,
  cfg: () => config.load(),
  envFn: () => childEnv()
});
/* 分身群事件接线（T1）：im-event → 读事件文件 → active 绑定群 + @本人 → twin 桥单例 ingest。
 * 默认关闭（config twinFeed.mode:'auto' 启用；OW_TWIN_FEED=off 硬关停）；正文只在内存流转，
 * 判定只记元数据账本；单事件失败独立降级，不影响 bus 其他订阅者。 */
const twinFeed = require('./lib/live/twinfeed').create({
  root: ROOT_DIR,
  cfg: () => config.load(),
  bus: bus,
  ledger: ledgerSvc
});
/* 钉钉「当日活跃会话」轮询：增量扫当日消息 → data/dingtalk-today.{json,js}，
 * 成功后经 bus 推 today-active（仅元数据），页面重读快照局部重渲染。BUSY 期间让路。
 * enqueue 包装一层：通知指纹（payload.id）成功入队即记一行账本（OW_NOTIFY=off 时不包装）。 */
const todayScan = require('./lib/live/today').create({
  root: ROOT_DIR,
  cfg: () => config.load(),
  busyFn: () => BUSY,
  bus: bus,
  ledger: ledgerSvc,
  enqueue: String(process.env.OW_NOTIFY || '').toLowerCase() === 'off' ? null
    : (payload => {
        const r = notify.enqueue(ROOT_DIR, payload);
        if (r && r.ok) {
          const pid = String((payload && payload.id) || 'x');
          ledgerSvc.append({
            id: 'today-notify-' + pid,
            source: 'today.notify', trigger: 'notify',
            gate: { pass: true, reason: 'fingerprint-new', level: 'rule' },
            decision: 'accept', correlation: pid
          });
        }
        return r;
      })
});
/* 微信 LIVE 同步：工具随构建存在时重解密变化库并重建 data/wechat.js；缺失时 worker 不启用。
 * 成功后经 bus 推 wechat-sync（仅计数与时间），页面重读快照局部重渲染。未取密钥时不空转。 */
const wxSync = require('./lib/live/wechat').create({
  root: ROOT_DIR,
  cfg: () => config.load(),
  busyFn: () => BUSY,
  bus: bus
});
/* 「与我有关」任务标题的 LLM 提炼：无未提炼任务时不调模型；写边车后由 todayScan 下一轮合并 */
const taskAi = require('./lib/live/taskai').create({
  root: ROOT_DIR,
  cfg: () => config.load(),
  busyFn: () => BUSY
});
/* 当日台账（会话 + 与我有关任务）→ 钉钉 AI 表格：本地比对后仅推变化行，未配置表时 skipped */
const dttask = require('./lib/live/dttask').create({
  root: ROOT_DIR,
  cfg: () => config.load(),
  busyFn: () => BUSY
});
/* 本机智能体 + 人工文件工作 LIVE 采集：自动扫描 Qoder / QwenWork / Codex 实例，
 * AI 分类后落 data/worklog-live.js 快照；状态自落盘，管理器仅监督进程 */
const wlive = require('./lib/live/workloglive').create({
  root: ROOT_DIR,
  cfg: () => config.load(),
  envFn: () => childEnv()
});
/* 数据过期监督器：按 datasource-model.js 的 FRESH_TTL 判各组是否过期，自动挑一组补刷。
 * 这是「用户不需要感知快照」的执行端——页面不再提示手动刷新，过期由这里补。
 * runner 走桥内 actRefresh（与手动刷新同一条路），因此共用 BUSY 与 refresh.js 的 .refresh.lock。 */
const staleSup = require('./lib/live/stale').create({
  root: ROOT_DIR,
  cfg: () => config.load(),
  busyFn: () => BUSY,
  bus: bus,
  ledger: ledgerSvc,
  runner: ({ group }) => withBusy('auto-refresh:' + group, async () => {
    const r = await actRefresh(group);
    return { ok: !!r.ok, note: r.ok ? '' : redact(String(r.note || r.err || '刷新失败')).slice(0, 200) };
  })
});
/* 待回复聚合 worker：微信 todos/单聊未回/@我 + 钉钉未回会话 → 统一收件流 data/reply-candidates.json。
 * 每轮只聚合候选、零模型调用；建议文本由 POST /reply/suggest 按需生成，只驻进程内 LRU。
 * 隐私红线：该场景 engine 锁 qodercli + localOnly，本机引擎缺失即硬失败，绝不回落 DashScope。 */
const replyW = require('./lib/live/reply').create({
  root: ROOT_DIR,
  cfg: () => config.load(),
  busyFn: () => BUSY,
  bus: bus,
  ledger: ledgerSvc,
  admit: admitSvc,
  observe: observeSvc
});
const replyIndex = require('./lib/reply');
const replyDecide = require('./lib/reply/decide');
const replySuggest = require('./lib/reply/suggest');
const replyStore = require('./lib/reply/store');
const replySend = require('./lib/reply/send');
/* 待回复 → 当日任务项识别 worker（驾驶舱「今日任务」的数据端）。
 * 与 replyW 的分工：那边 60s 聚合候选、零模型调用；这边 15min 识别成任务，要取线程要调模型，
 * 按会话指纹缓存，稳态下多数轮次 0 次模型调用。结论落 OW_HOME sqlite（triage 表），不进 data/。
 * 隐私红线同 suggest：engine 锁 qodercli + localOnly，本机引擎缺失即整轮跳过，绝不回落 DashScope。 */
const replyTriage = require('./lib/reply/triage');
/* 回复工作流（2026-10-24）：分类注册表 + 分类判定 + 历史归纳提案。分类结论落
 * OW_HOME sqlite（wflow 表）；分类清单与逐类生成配置（含显式开云 cloudAck）存
 * OW_HOME/reply-workflows.json。线程正文只在内存流转，接口与 SSE 永远只回结论。 */
const replyWflow = require('./lib/reply/workflow');
/* CRS 自动报备（2026-10-28）：草稿与宿主任务队列都只落 OW_HOME（crs-jobs.json，0600），
 * 桥不直连 CRS、不持有任何写工具；写 CRS 只在 Qoder 宿主任务里发生（tools/crs_jobs.js 抓取任务）。
 * 定时扫描 worker 只建草稿，入队/提交必须人工确认（store.queueDraft 的 confirm 硬闸门）。 */
const crsLib = require('./lib/crs');
const crsStore = require('./lib/crs/store');
const crsW = require('./lib/live/crs').create({
  root: ROOT_DIR,
  cfg: () => config.load(),
  busyFn: () => BUSY,
  bus: bus
});
const triageW = require('./lib/live/triage').create({
  root: ROOT_DIR,
  cfg: () => config.load(),
  busyFn: () => BUSY,
  bus: bus,
  log: m => console.log('  [' + stamp() + '] ' + m)
});
/* 长任务队列（P2）：持久化通用队列（OW_HOME/jobs.json）+ 资源租约调度。与 BUSY 零交集——
 * 这里只收 AI 长任务与新增任务；refresh/login 类共享写动作绝不进 jobs（保留 BUSY 语义）。 */
const jobsStore = require('./lib/jobs').create({ home: config.paths().home, cfg: () => config.load() });
inboundSvc = require('./lib/tasks/inbound').create({ store: jobsStore });
const JOB_EXECUTORS = {
  'reply.triage.run': () => triageW.runNow().then(() => ({ ok: true, kind: 'reply.triage.run' })),
  'crs.scan': () => crsW.runNow().then(() => ({ ok: true, kind: 'crs.scan' })),
  /* 只做定时/排队第二入口：现有 POST /report/weekly-send 保留同步语义不动 */
  'report.weekly': async () => {
    if (BUSY) throw new Error('共享写路径忙（BUSY），本轮让路');
    const r = await report.act('weekly-send', {});
    return { ok: !!(r && r.obj && r.obj.ok), kind: 'report.weekly', code: (r && r.obj && r.obj.code) || (r && r.code) || null, note: (r && r.obj && r.obj.note) || '' };
  }
};
const jobsW = require('./lib/live/jobs').create({
  cfg: () => config.load(),
  busyFn: () => BUSY,
  bus: bus,
  store: jobsStore,
  executors: JOB_EXECUTORS
});
/* 进度看门狗（P2）：确定性 stalled 判定，结论写账本 */
const watchdogW = require('./lib/watchdog').create({
  root: ROOT_DIR,
  cfg: () => config.load(),
  busyFn: () => BUSY,
  bus: bus,
  ledger: ledgerSvc,
  signals: {
    jobs: () => jobsStore.list({ limit: 50 }),
    lock: () => util.lockStuckInfo(path.join(ROOT_DIR, 'data', '.refresh.lock'), Date.now()),
    workers: () => scheduleView().pollers.map(p => ({ id: p.id, name: p.name, state: p.state }))
  }
});
const FIELDS = { o: ['title', 'desc', 'weight'], kr: ['title', 'weight', 'targetValue', 'unit'] };
const BODY_LIMIT = 256 * 1024;
/* /feedback 可带最多 3 张截图（base64），放宽到 12MB；单张上限在 feedback.js 里校验 */
const FEEDBACK_BODY_LIMIT = 12 * 1024 * 1024;
const ACTIONS = ['okr-ai', 'refresh', 'refresh-okr', 'sync-dry', 'sync-confirm', 'okr-progress', 'auth', 'profile', 'config', 'schedule', 'users', 'caps', 'agentloop', 'kb', 'report', 'notify', 'presales', 'health', 'cli-switch', 'health-renew', 'reply', 'mcp', 'mcp-service', 'wechat', 'guide', 'ontology', 'jobs', 'live', 'freshness', 'stale', 'events', 'worklog-live', 'pick-dir'];
/* 桥协议版本：/health.version≥2 才带 rootHash（前端只认匹配实例，防旧目录桥遮蔽） */
const BRIDGE_VERSION = 2;
/* pid 记录走 OW_HOME 口径（测试临时目录自动隔离），与 userspace 同根 */
const PID_FILE = path.join(config.paths().home, 'bridge.pid');
/* launchd 不做日志轮转：常驻形态下每次启动把过大的日志截断，否则会无限增长。
 * 只在 plist 注入了 OW_LAUNCHD + OW_BRIDGE_LOG 时才动 —— 手动 npm run bridge 时两者都不存在，
 * 因此绝不会误删 launchd 的日志（那时 stdout 是终端，本来也没有日志文件）。 */
const LOG_MAX_BYTES = 5 * 1024 * 1024, LOG_KEEP_BYTES = 1024 * 1024;
function trimLaunchdLog() {
  if (process.env.OW_LAUNCHD !== '1' || !process.env.OW_BRIDGE_LOG) return;
  try {
    const fp = process.env.OW_BRIDGE_LOG, st = fs.statSync(fp);
    if (st.size <= LOG_MAX_BYTES) return;
    /* 留末尾 1MB 便于回溯上次异常退出；launchd 持的是 O_APPEND 句柄，截断后写入自然接在新末尾 */
    const buf = Buffer.alloc(Math.min(LOG_KEEP_BYTES, st.size));
    const fd = fs.openSync(fp, 'r');
    fs.readSync(fd, buf, 0, buf.length, st.size - buf.length);
    fs.closeSync(fd);
    fs.writeFileSync(fp, Buffer.concat([Buffer.from('…（日志超过 5MB 已截断，保留末尾 1MB）\n'), buf]));
    console.log('  日志已截断（超过 ' + Math.round(LOG_MAX_BYTES / 1024 / 1024) + 'MB）：' + fp);
  } catch (e) { /* 无日志文件或不可写：不影响启动 */ }
}

function stamp() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function lastJson(out) {
  try { return JSON.parse(String(out).trim().split('\n').filter(Boolean).pop()); } catch (e) { return null; }
}
/* 编辑项白名单校验（与 okr_write.py 的字段映射严格一致；id 只收 24 位 hex） */
function validItem(it) {
  if (!it || typeof it !== 'object' || Array.isArray(it)) return false;
  if (it.kind !== 'o' && it.kind !== 'kr') return false;
  if (!(FIELDS[it.kind] || []).includes(it.field)) return false;
  if (typeof it.oId !== 'string' || !/^[a-f0-9]{24}$/i.test(it.oId)) return false;
  if (it.krId != null && (typeof it.krId !== 'string' || !/^[a-f0-9]{24}$/i.test(it.krId) || it.kind !== 'kr')) return false;
  for (const k of ['from', 'to']) {
    const v = it[k];
    if (typeof v === 'number') { if (!isFinite(v)) return false; }
    else if (typeof v !== 'string' || v.length > 2000) return false;
  }
  return true;
}
function pick(it) { return { kind: it.kind, oId: it.oId, krId: it.krId || null, field: it.field, from: it.from, to: it.to }; }

/* ---------------- 凭据脱敏 ---------------- */
/* 子进程输出 / 错误回传前统一过一遍：抹掉当前用户手工 cookie 值、Cookie 头整行、长 token 型 k=v */
function secretValues() {
  const out = [];
  const a = profile.activeProfile();
  if (!a) return out;
  const s = a.profile.session;
  if (s && s.value) profile.parseCookieInput(s.value).pairs.forEach(([, v]) => { if (v && v.length >= 6) out.push(v); });
  return out.sort((x, y) => y.length - x.length);
}
function redact(text, extra) {
  let s = String(text || '');
  for (const v of secretValues().concat(extra || [])) if (v) s = s.split(v).join('***');
  return s
    .replace(/^.*\bcookie\s*[:=].*$/gim, '[已脱敏：含 Cookie 的行]')
    .replace(/\b([A-Za-z0-9_-]{2,64})=([A-Za-z0-9%+/_.:-]{24,})/g, '$1=***');
}

/* ---------------- 子进程 ---------------- */
function childEnv(extra) { return config.childEnv(Object.assign(profile.userEnv(), extra || {})); }
function pyBin() { return config.expand(config.load().bins.python3) || 'python3'; }
/* 长任务互斥：login / refresh / test / swap / okr 写同一把锁（避免连点触发两个 refresh / 写交错） */
let BUSY = null;
function run(cmd, args, timeoutMs, tag, env) {
  return new Promise(resolve => {
    const t0 = Date.now();
    execFile(cmd, args, { timeout: timeoutMs || 240000, cwd: ROOT_DIR, env: env || childEnv(), maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const r = {
          ok: !err, code: err && err.code, out: String(stdout || ''), err: String(stderr || ''),
          note: String((err && err.message) || '').split('\n')[0], tag
        };
        logaudit.appendAction(config.paths().home, {
          tag, ok: r.ok, code: r.code, ms: Date.now() - t0, note: r.note,
          tail: r.ok ? '' : redact((r.out + (r.err ? '\n' + r.err : '')).slice(-4000))
        });
        resolve(r);
      });
  });
}
function outOf(r) { return redact((r.out + (r.err ? '\n' + r.err : '')).slice(-4000)); }

/* ---------------- 动作实现：OKR / 刷新 ---------------- */
async function actOkAi() {
  return run(process.execPath, [path.join(ROOT, 'scripts', 'okr_ai.js')], 180000, 'okr-ai');
}
async function actRefresh(group) {
  const args = [path.join(ROOT, 'scripts', 'refresh.js')].concat(group ? ['--only', group] : []);
  return run(process.execPath, args, group ? 15 * 60 * 1000 : 40 * 60 * 1000, 'refresh' + (group ? ':' + group : ''));
}
/* dry-run：把页面编辑层落成 data/okr_edits.json（终端 okr-sync 读同一份），再跑写通道预检 */
async function actSyncDry(body) {
  const edits = body.edits;
  if (!Array.isArray(edits) || !edits.length) return { code: 400, obj: { ok: false, note: '没有待同步的编辑项' } };
  if (edits.length > 200 || !edits.every(validItem)) return { code: 400, obj: { ok: false, note: '编辑项不合法（字段白名单 / id 校验失败）' } };
  const file = path.join(ROOT_DIR, 'data', 'okr_edits.json');
  fs.writeFileSync(file, JSON.stringify({ exportedAt: stamp(), baseSnapshotAt: String(body.baseSnapshotAt || '').slice(0, 40), edits: edits.map(pick) }, null, 2), 'utf8');
  const r = await run(pyBin(), [path.join(ROOT, 'tools', 'sync', 'okr_write.py'), '--edits', file], 240000, 'sync-dry');
  const j = lastJson(r.out);
  if (!j) return { code: 502, obj: { ok: false, note: redact('写通道无结果输出' + (r.err ? '：' + r.err.trim().split('\n').pop() : r.note ? '：' + r.note : '')).slice(0, 300) } };
  return { code: 200, obj: { ok: j.ok !== false, json: j } };
}
/* 确认写入：只写页面勾选项；勾了冲突项才带 --accept-conflicts（okr_write.py 仍会再验一遍） */
async function actSyncConfirm(body) {
  const items = body.items;
  if (!Array.isArray(items) || !items.length) return { code: 400, obj: { ok: false, note: '没有勾选任何写入项' } };
  if (items.length > 200 || !items.every(validItem)) return { code: 400, obj: { ok: false, note: '写入项不合法（字段白名单 / id 校验失败）' } };
  const accept = !!body.acceptConflicts;
  const file = path.join(ROOT_DIR, 'data', 'okr_edits.confirm.json');
  fs.writeFileSync(file, JSON.stringify({ exportedAt: stamp(), baseSnapshotAt: String(body.baseSnapshotAt || '').slice(0, 40), edits: items.map(pick) }, null, 2), 'utf8');
  const args = [path.join(ROOT, 'tools', 'sync', 'okr_write.py'), '--edits', file, '--confirm'].concat(accept ? ['--accept-conflicts'] : []);
  const r = await run(pyBin(), args, 240000, 'sync-confirm');
  const j = lastJson(r.out);
  if (!j) {
    return { code: 502, obj: { ok: false, note: redact('写通道异常' + (r.err ? '：' + r.err.trim().split('\n').pop() : r.note ? '：' + r.note : '') + '（确认文件保留：' + file + '）').slice(0, 400) } };
  }
  const failed = (j.results || []).some(x => x.state === 'failed');
  if (!failed) { try { fs.unlinkSync(file); } catch (e) { /* 忽略 */ } }
  return { code: 200, obj: { ok: j.ok !== false, json: j } };
}

/* ---------------- 动作实现：述职进展回填 CRD（okr-public MCP · OAuth 写通道） ----------------
 * 页面把述职证据生成的 O 级进展草稿与 KR 状态建议勾选后提交，桥经 okr-public MCP 写入：
 *   addProgressOpen    lippi-goal.addProgress       {objectiveId, description}（每次即新增一条进展记录）
 *   updateKrProgressOpen lippi-goal.updateKrProgress {objectiveId, krs:[{krId, progress?, status?}]}
 * 与 /sync-confirm 同一红线：只写页面勾选项（勾选=人工确认），桥不自动补充、不聚合。 */
const KR_STATUSES = [0, 1, 3, 5, 6];
function validProg(it) {
  return !!(it && typeof it === 'object' && !Array.isArray(it)
    && typeof it.oId === 'string' && /^[a-f0-9]{24}$/i.test(it.oId)
    && typeof it.description === 'string' && it.description.trim() && it.description.length <= 4000);
}
function validKrGroup(g) {
  if (!g || typeof g !== 'object' || Array.isArray(g)) return false;
  if (typeof g.oId !== 'string' || !/^[a-f0-9]{24}$/i.test(g.oId)) return false;
  if (!Array.isArray(g.krs) || !g.krs.length || g.krs.length > 20) return false;
  return g.krs.every(function (k) {
    if (!k || typeof k !== 'object' || Array.isArray(k)) return false;
    if (typeof k.krId !== 'string' || !/^[a-f0-9]{24}$/i.test(k.krId)) return false;
    if (k.progress == null && k.status == null) return false;
    if (k.progress != null && (typeof k.progress !== 'number' || !isFinite(k.progress) || k.progress < 0 || k.progress > 100)) return false;
    if (k.status != null && (typeof k.status !== 'number' || KR_STATUSES.indexOf(k.status) < 0)) return false;
    return true;
  });
}
async function actOkrProgress(body) {
  const prog = body.progress, krUp = body.krUpdates;
  const hasProg = Array.isArray(prog) && prog.length, hasKr = Array.isArray(krUp) && krUp.length;
  if (!hasProg && !hasKr) return { code: 400, obj: { ok: false, note: '没有待写入项（progress / krUpdates 至少勾选一项）' } };
  if ((hasProg && (prog.length > 50 || !prog.every(validProg))) || (hasKr && (krUp.length > 50 || !krUp.every(validKrGroup))))
    return { code: 400, obj: { ok: false, note: '写入项不合法（id 24 位 hex / description ≤4000 / progress 0–100 / status 白名单校验失败）' } };
  const cfg = config.load();
  const def = mcp.rawDef('okr-public', cfg);
  if (!def || !def.url) return { code: 400, obj: { ok: false, code: 'no_server', note: '未找到 okr-public 连接器的 HTTP 定义（MCP 接入后重试）' } };
  let headers;
  try { headers = await mcpauth.authHeaders(def.url); }
  catch (e) { return { code: 401, obj: { ok: false, code: 'need_auth', note: redact(String(e.message || e)).slice(0, 200) } }; }
  const callOkr = async function (tool, toolKey, param) {
    const r = await mcp.callTool('okr-public', tool, { toolKey: toolKey, param: param }, { cfg, timeoutMs: 60000, headers });
    return { ok: r.status === 'ok', note: r.status === 'ok' ? redact(String(r.text || '')).trim().slice(0, 120) : redact(String(r.note || '调用失败')).slice(0, 200) };
  };
  const results = [];
  for (const it of hasProg ? prog : []) {
    const r = await callOkr('addProgressOpen', 'lippi-goal.addProgress', { objectiveId: it.oId, description: it.description });
    results.push({ kind: 'progress', oId: it.oId, krId: null, state: r.ok ? 'written' : 'failed', note: r.note });
  }
  for (const g of hasKr ? krUp : []) {
    const krs = g.krs.map(function (k) {
      const item = { krId: k.krId };
      if (k.progress != null) item.progress = k.progress;
      if (k.status != null) item.status = k.status;
      return item;
    });
    const r = await callOkr('updateKrProgressOpen', 'lippi-goal.updateKrProgress', { objectiveId: g.oId, krs: krs });
    g.krs.forEach(function (k) {
      results.push({ kind: 'kr', oId: g.oId, krId: k.krId, state: r.ok ? 'written' : 'failed', note: r.note });
    });
  }
  return { code: 200, obj: { ok: !results.some(function (x) { return x.state === 'failed'; }), results: results } };
}

/* ---------------- 动作实现：账号 ---------------- */
/* 浏览器数据目录：与 Python 抓取器内置的浏览器清单对齐（新增浏览器时两处同步） */
const BROWSER_DIRS = {
  chrome: { name: 'Chrome', mac: 'Google/Chrome', linux: 'google-chrome' },
  chromium: { name: 'Chromium', mac: 'Chromium', linux: 'chromium' },
  edge: { name: 'Microsoft Edge', mac: 'Microsoft Edge', linux: 'microsoft-edge' },
  brave: { name: 'Brave', mac: 'BraveSoftware/Brave-Browser', linux: 'BraveSoftware/Brave-Browser' },
  vivaldi: { name: 'Vivaldi', mac: 'Vivaldi', linux: 'vivaldi' }
};
function browserDir(browser) {
  const b = BROWSER_DIRS[browser] ? browser : 'chrome';
  if (b === 'chrome' && process.env.CHROME_USER_DATA_DIR) return process.env.CHROME_USER_DATA_DIR;
  const base = process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library', 'Application Support')
    : path.join(os.homedir(), '.config');
  return path.join(base, BROWSER_DIRS[b][process.platform === 'darwin' ? 'mac' : 'linux']);
}
const CHROME_DIR = () => browserDir('chrome');
const CHROME_PROFILE_RE = /^[\w .-]{1,64}$/;
function chromeProfiles(browser) {
  const dir = browserDir(browser);
  const ls = config.readJson(path.join(dir, 'Local State'));
  const ic = (ls && ls.profile && ls.profile.info_cache) || {};
  return Object.keys(ic).filter(k => CHROME_PROFILE_RE.test(k)).map(pdir => ({
    dir: pdir, name: ic[pdir].name || pdir, email: ic[pdir].user_name || '', gaiaName: ic[pdir].gaia_name || '',
    hasCookies: fs.existsSync(path.join(dir, pdir, 'Cookies')) || fs.existsSync(path.join(dir, pdir, 'Network', 'Cookies'))
  }));
}
function browsersView() {
  return Object.keys(BROWSER_DIRS).map(id => {
    const dir = browserDir(id);
    const profiles = chromeProfiles(id);
    return { id, name: BROWSER_DIRS[id].name, dir, profiles, installed: fs.existsSync(dir) };
  });
}
/* 页面传入的共享会话 Cookie 文本 → {value, domains, updatedAt}；空返回 null，非法抛错 */
function normSession(text, domains) {
  if (text == null || text === '') return null;
  if (typeof text !== 'string' || text.length > profile.MAX_COOKIE) throw new Error('Cookie 超过 16KB 或类型不对');
  if (!text.trim()) return null;
  const parsed = profile.parseCookieInput(text);
  if (!parsed.pairs.length) throw new Error('未解析出任何 cookie（支持 Cookie: 头 / a=b; c=d / DevTools JSON）');
  return { value: parsed.header, domains: domains || profile.cookieDomains(), updatedAt: new Date().toISOString() };
}
function validSource(mode, chromeProfile, browser) {
  if (!profile.MODES.includes(mode)) return '来源只能是 chrome / manual / auto';
  if (browser && !profile.BROWSERS.includes(browser)) return '不支持该浏览器：可选 ' + profile.BROWSERS.join(' / ');
  if (chromeProfile != null && !CHROME_PROFILE_RE.test(String(chromeProfile))) return '浏览器 profile 名不合法';
  return '';
}
function oaDomains(oaUrl, explicit) {
  const typed = profile.cleanDomains(explicit);
  if (typed.length) return typed;
  return profile.isAliyunHost(oaUrl) ? profile.cookieDomains() : profile.domainsForUrl(oaUrl);
}
function oaLogin(input, prev) {
  const base = prev || {};
  const cfgLogin = config.load().login || {};
  const pick = (k) => {
    if (input && input[k] != null) return input[k];
    if (base[k] != null) return base[k];
    return cfgLogin[k];
  };
  const r = identity.resolve({
    provider: pick('provider'),
    oaUrl: typeof pick('oaUrl') === 'string' ? String(pick('oaUrl')).trim() : '',
    oaName: pick('oaName'),
    identityUrl: pick('identityUrl'),
    avatarTemplate: pick('avatarTemplate')
  });
  const oaUrl = r.loginUrl;
  let ok = false;
  try {
    const u = new URL(oaUrl);
    ok = /^https?:$/.test(u.protocol) && !!u.hostname && !u.username && !u.password;
  } catch (e) { ok = false; }
  if (!ok) return { err: r.provider === 'generic' ? '通用身份需填写 SSO / OA 登录入口（http/https）' : 'OA 系统链接需为 http(s) 地址' };
  const domains = oaDomains(oaUrl, input && input.domains != null ? input.domains : base.domains);
  return {
    login: {
      oaUrl, oaName: r.displayName, domains, checkUrl: base.checkUrl || '',
      provider: r.configured, identityUrl: r.identityUrl, avatarTemplate: r.avatarTemplate
    },
    domains
  };
}
/* whoami：临时 profile（0600）→ tools/fetch/whoami.py → 解析 {ok,user}；临时文件 finally 删除 */
async function runWhoami(source, session, login, fallback) {
  const tmp = path.join(config.paths().home, '.login-' + process.pid + '-' + Date.now() + '.json');
  const prof = { version: 1, user: {}, source, session };
  if (login) prof.login = Object.assign({}, login, fallback ? { fallback } : {});
  config.secureWrite(tmp, JSON.stringify(prof));
  try {
    const idn = identity.resolve(Object.assign({}, config.load().login || {}, login || {}));
    const env = config.childEnv({
      OW_PROFILE_FILE: tmp,
      OW_BROWSER: source.browser || 'chrome',
      CHROME_PROFILE: source.chromeProfile || 'Default',
      OW_IDENTITY_PROVIDER: idn.provider,
      OW_IDENTITY_URL: idn.identityUrl,
      OW_AVATAR_TEMPLATE: idn.avatarTemplate
    });
    const r = await run(pyBin(), [path.join(ROOT, 'tools', 'fetch', 'whoami.py')], 90000, 'whoami', env);
    const extra = session ? profile.parseCookieInput(session.value).pairs.map(p => p[1]).filter(v => v.length >= 6) : [];
    return { r, j: lastJson(r.out), extra };
  } finally {
    try { fs.unlinkSync(tmp); } catch (e) { /* 忽略 */ }
  }
}
/* ---- 工作台专用浏览器（CDP）：独立数据目录 + 调试端口 ----
 * 新版 Chrome 的 macl 锁 + v11 加密让文件级读取不可用；改为用户在这个窗口里登录一次 OA，
 * 桥经 DevTools Storage.getCookies 取会话。Cookie 值只在内存拼 header，不落盘、不回页面。 */
function cdpOpts() {
  const b = config.load().browser || {};
  const lgn = config.load().login || {};
  return {
    port: Number(b.debugPort) || cdp.DEFAULT_PORT,
    userDataDir: config.expand(b.profileDir) || cdp.userDataDir(config.paths().home),
    chromePath: config.expand(b.chromePath) || '',
    oaUrl: identity.resolve(lgn).loginUrl
  };
}
function httpUrl(v) {
  try {
    const u = new URL(String(v || '').trim());
    return /^https?:$/.test(u.protocol) && u.hostname && !u.username && !u.password ? u.href : '';
  } catch (e) { return ''; }
}
async function cdpView() {
  const o = cdpOpts();
  const info = await cdp.browserInfo(o.port);
  return {
    ok: true, on: !!info, port: o.port, profileDir: o.userDataDir,
    chromePath: o.chromePath || cdp.chromePath(), browser: info ? String(info.Browser || '') : ''
  };
}
/* 取 OA 会话头（内存）：host 与配置的域名后缀一起过滤，同名 cookie 按域长度优先 */
async function cdpSession(oa) {
  const o = cdpOpts();
  const cookies = await cdp.getCookies(o.port);
  const login = (oa && oa.login) || oa || {};
  const host = new URL(login.oaUrl).hostname;
  const header = cdp.cookieHeader(cookies, host, login.domains || oa.domains);
  if (!header) {
    throw Object.assign(new Error('工作台浏览器里还没有 ' + host + ' 的登录态：先在窗口里登录 OA，再回来点「登录」'), { code: 'cdp-empty' });
  }
  return { header, count: profile.parseCookieInput(header).pairs.length };
}
/* 专用浏览器的 profile 子目录（Cookies / History 在这里；识别只读 host/name，不读值） */
function cdpProfileSubdir() { return cdp.profileSubdir(cdpOpts().userDataDir); }
/* 从本机浏览器识别候选 OA（历史 / Cookie 域名，只读 host；结果缓存 60 秒）
 * 日常 Chrome 读不动（macl / v11）时回落到工作台专用浏览器的数据目录 */
const OA_DETECT = { at: 0, key: '', p: null };
function oaDetect(browser) {
  const key = BROWSER_DIRS[browser] ? browser : '';
  if (OA_DETECT.p && OA_DETECT.key === key && Date.now() - OA_DETECT.at < 60000) return OA_DETECT.p;
  const args = [path.join(ROOT, 'tools', 'fetch', 'oa_discover.py'), '--limit', '8'];
  if (key) args.push('--browser', key);
  OA_DETECT.at = Date.now();
  OA_DETECT.key = key;
  OA_DETECT.p = run(pyBin(), args, 30000, 'oa-detect', config.childEnv({})).then(async function (r) {
    const j = lastJson(r.out);
    if (j && j.ok && Array.isArray(j.candidates) && j.candidates.length) return j;
    const cd = await oaDetectCdp();
    if (cd && cd.candidates.length) return cd;
    const base = j && j.ok ? j : { ok: false, candidates: [], scanned: [], note: (j && j.note) || r.err || '浏览器识别无输出' };
    base.perms = !!(base.perms || (cd && cd.perms));
    base.note = (base.note || '未识别到 OA 候选') + '；也可点「打开工作台浏览器」，在里面登录 OA 后选「工作台浏览器」方式登录';
    return base;
  }).catch(function (e) {
    return { ok: false, candidates: [], scanned: [], note: String(e.message || e).slice(0, 200) };
  });
  return OA_DETECT.p;
}
function oaDetectCdp() {
  const dir = cdpProfileSubdir();
  if (!fs.existsSync(dir)) return Promise.resolve(null);
  return run(pyBin(), [path.join(ROOT, 'tools', 'fetch', 'oa_discover.py'), '--limit', '8', '--profile-dir', dir],
    30000, 'oa-detect-cdp', config.childEnv({})).then(function (r) {
    const j = lastJson(r.out);
    if (!j || !j.ok) return null;
    /* browser/profile 清空：工作台浏览器不是页面可选的普通浏览器 */
    j.candidates = (j.candidates || []).map(c => Object.assign({}, c, { via: 'cdp', browser: '', profile: '' }));
    if (j.candidates.length) j.note = '来自「工作台浏览器」：' + j.candidates[0].host + '（已登录的会话可直接登录）';
    return j;
  }).catch(function () { return null; });
}
function statusView() {
  const a = profile.activeProfile();
  const owner = userspace.readOwner(ROOT_DIR);
  if (!a) return { ok: true, user: null, source: null, login: null, sessionState: null, sessionBad: false, owner };
  return {
    ok: true, user: profile.pickUser(a.profile.user),
    source: { mode: a.profile.source.mode, browser: a.profile.source.browser || 'chrome', chromeProfile: a.profile.source.chromeProfile || 'Default' },
    login: profile.loginView(a.profile),
    sessionState: profile.sessionState(a.profile), sessionBad: profile.sessionBad(a.profile), owner
  };
}
async function actLogin(body) {
  const mode = body.mode || 'chrome';
  const browser = body.browser || config.load().browser.browser || 'chrome';
  const chromeProfile = body.chromeProfile || config.load().browser.chromeProfile || 'Default';
  const bad = validSource(mode, chromeProfile, browser);
  if (bad) return { code: 400, obj: { ok: false, note: bad } };
  const oa = oaLogin(body, null);
  if (oa.err) return { code: 400, obj: { ok: false, note: oa.err } };
  const fallback = (function () {
    const empId = String(body.empId || '').trim();
    if (!empId) return null;
    if (!profile.validEmp(empId)) return { err: '工号 / 标识不合法（1-32 位字母数字 _-）' };
    return { empId, nick: String(body.nick || '').trim().slice(0, 40), realName: String(body.realName || '').trim().slice(0, 40) };
  })();
  if (fallback && fallback.err) return { code: 400, obj: { ok: false, note: fallback.err } };
  let session;
  try { session = normSession(body.cookie, oa.domains); } catch (e) { return { code: 400, obj: { ok: false, note: e.message } }; }
  /* 工作台浏览器：粘贴值优先，否则经 CDP 现取（不落盘、不回页面） */
  if (mode === 'cdp' && !session) {
    try { session = normSession((await cdpSession(oa)).header, oa.domains); }
    catch (e) {
      return { code: 401, obj: { ok: false, code: e.code || 'cdp', note: String(e.message || e).slice(0, 300) } };
    }
  }
  if (mode === 'manual' && !session) return { code: 400, obj: { ok: false, note: '手工模式需粘贴 OA 登录后的会话 Cookie（取 ' + oa.login.oaUrl + ' 请求头即可）' } };
  if (mode !== 'manual' && mode !== 'cdp' && !fs.existsSync(path.join(browserDir(browser), chromeProfile))) {
    return { code: 400, obj: { ok: false, note: '未找到 ' + (BROWSER_DIRS[browser] || BROWSER_DIRS.chrome).name + ' profile：' + chromeProfile } };
  }
  const source = { mode, browser, chromeProfile };
  const { r, j, extra } = await runWhoami(source, session, oa.login, fallback);
  const who = j && j.ok && j.user ? j.user : (j && j.code === 'no_identity' ? fallback : null);
  if (!j || !who || !profile.validEmp(String(who.empId || ''))) {
    const note = j && j.note ? j.note : (r.err ? r.err.trim().split('\n').pop() : r.note) || 'whoami 无输出';
    return {
      code: 401, obj: {
        ok: false, code: (j && j.code) || 'error', note: redact(note, extra).slice(0, 400),
        renew: mode === 'cdp' ? '' : oa.login.oaUrl
      }
    };
  }
  const now = new Date().toISOString();
  const empId = String(who.empId);
  const prof = profile.loadOrBlank(empId);
  prof.user = Object.assign({}, prof.user, profile.pickUser(who), { empId, loginAt: now, verifiedAt: now });
  prof.source = source;
  prof.login = oa.login;
  /* OA 登录态刚被 whoami 验过：无论手工值还是取自浏览器，都记一次成功校验 */
  prof.session = Object.assign({}, session || prof.session || {},
    { domains: oa.domains, lastCheck: { ok: true, at: now, note: 'OA 登录态校验通过（' + (mode === 'manual' ? '手工' : mode === 'cdp' ? '工作台浏览器' : '浏览器') + '）' } });
  profile.save(empId, prof);
  profile.activeSet(empId);
  let swap = null;
  try { swap = userspace.swapTo(prof.user, { root: ROOT_DIR }); }
  catch (e) { swap = { action: 'error', note: String(e.message || e).slice(0, 200) }; }
  return { code: 200, obj: Object.assign(statusView(), { swap }) };
}
function actLogout(body) {
  const a = profile.activeGet();
  profile.activeClear();
  let purged = false;
  if (a && body && body.purge) {
    const p = profile.load(a.empId);
    if (p) { p.session = null; profile.save(a.empId, p); purged = true; }
  }
  return { code: 200, obj: { ok: true, user: null, was: a ? a.empId : null, purged } };
}

/* ---------------- 动作实现：个人中心 ---------------- */
function needUser() {
  const a = profile.activeProfile();
  if (!a) return { err: { code: 401, obj: { ok: false, code: 'no_user', note: '未登录：请先在个人中心用 OA 登录态登录' } } };
  return a;
}
function actSource(body) {
  const a = needUser(); if (a.err) return a.err;
  const mode = body.mode || a.profile.source.mode;
  const browser = body.browser || a.profile.source.browser || config.load().browser.browser || 'chrome';
  const cp = body.chromeProfile || a.profile.source.chromeProfile || 'Default';
  const bad = validSource(mode, cp, browser);
  if (bad) return { code: 400, obj: { ok: false, note: bad } };
  a.profile.source = { mode, browser, chromeProfile: cp };
  profile.save(a.empId, a.profile);
  return { code: 200, obj: Object.assign({ ok: true }, profile.publicView(a.profile)) };
}
/* 共享会话：一个 OA 的登录态只存一份，按登录时确定的域名后缀生效 */
function actSessionPut(body) {
  const a = needUser(); if (a.err) return a.err;
  const doms = (a.profile.login && a.profile.login.domains && a.profile.login.domains.length)
    ? a.profile.login.domains : profile.cookieDomains();
  let s;
  try { s = normSession(body.value == null ? '' : String(body.value), doms); } catch (e) { return { code: 400, obj: { ok: false, note: e.message } }; }
  if (!s) return { code: 400, obj: { ok: false, note: 'Cookie 为空' } };
  a.profile.session = Object.assign(s, { lastCheck: null });
  profile.save(a.empId, a.profile);
  const view = profile.publicView(a.profile);
  return { code: 200, obj: { ok: true, session: view.session, names: profile.cookieNames(s.value), sessionBad: view.sessionBad } };
}
function actSessionDel() {
  const a = needUser(); if (a.err) return a.err;
  const existed = !!(a.profile.session && a.profile.session.value);
  a.profile.session = null;
  profile.save(a.empId, a.profile);
  return { code: 200, obj: Object.assign({ ok: true, removed: existed }, profile.publicView(a.profile)) };
}
/* 校验 = 用当前来源（手工值 / 浏览器）跑一次 whoami，确认 OA 身份仍是本人 */
async function actTest() {
  const a = needUser(); if (a.err) return a.err;
  /* 工作台浏览器：校验前先按当前窗口同步一次会话（浏览器没开则沿用上次快照） */
  if (((a.profile.source || {}).mode) === 'cdp') {
    try {
      const oa = oaLogin(a.profile.login || {}, null);
      if (!oa.err) {
        const s = normSession((await cdpSession(oa)).header, oa.domains);
        if (s) {
          const p = profile.load(a.empId) || a.profile;
          p.session = Object.assign({}, p.session || {}, s);
          profile.save(a.empId, p);
          a.profile = p;
        }
      }
    } catch (e) { /* cdp-off / cdp-empty：继续用已存快照校验 */ }
  }
  const r = await run(pyBin(), [path.join(ROOT, 'tools', 'fetch', 'whoami.py')], 90000, 'profile-test',
    config.childEnv(profile.userEnv()));
  const j = lastJson(r.out);
  if (!j) return { code: 502, obj: { ok: false, note: redact('校验无结果：' + (r.err ? r.err.trim().split('\n').pop() : r.note)).slice(0, 300) } };
  const prof = profile.load(a.empId) || a.profile;
  const now = new Date().toISOString();
  const who = j.ok && j.user ? String(j.user.empId || '') : '';
  let lc;
  if (who && who === a.empId) {
    lc = { ok: true, at: now, note: 'OA 登录态有效：' + (j.user.nick || j.user.realName || '') + ' ' + who };
    prof.user.verifiedAt = now;
  } else if (who) {
    lc = { ok: false, at: now, note: '会话属于 ' + (j.user.nick || '') + '（' + who + '），不是当前用户' };
  } else {
    lc = { ok: false, at: now, note: redact(String(j.note || j.code || '会话失效')).slice(0, 200) };
  }
  prof.session = Object.assign({}, prof.session || {}, { lastCheck: lc });
  profile.save(a.empId, prof);
  return { code: 200, obj: Object.assign({ ok: true, result: lc }, profile.publicView(prof)) };
}
function actPrefs(body) {
  const a = needUser(); if (a.err) return a.err;
  const p = {};
  if (typeof body.landing === 'string' && /^[a-z]{0,20}$/.test(body.landing)) p.landing = body.landing;
  if (typeof body.okrPeriod === 'string' && body.okrPeriod.length <= 40 && !/[<>\n]/.test(body.okrPeriod)) p.okrPeriod = body.okrPeriod.trim();
  if (body.cockpit && typeof body.cockpit === 'object') p.cockpit = cockpit.sanitize(body.cockpit);
  a.profile.prefs = Object.assign({}, a.profile.prefs, p);
  profile.save(a.empId, a.profile);
  return { code: 200, obj: { ok: true, prefs: a.profile.prefs } };
}

/* ---------------- 动作实现：系统设置 ---------------- */
function configView() {
  const p = config.paths();
  return Object.assign({ ok: true }, config.resolved(), {
    home: p.home, perms: config.permAudit(), root: ROOT_DIR,
    /* 提示词管理面：清单（生效文本 + 代码内默认）与覆盖层指纹，供设置页做 baseHash 冲突检测 */
    prompts: prompts.manifest(), promptsHash: prompts.fileHash(),
    /* Logo 上传桶是否已配置：未配置时设置页禁用上传并提示，不做任何默认桶回退 */
    brandLogo: (function () { const t = brandlogo.ossTarget(ROOT_DIR); return { configured: t.configured, bucket: t.bucket, base: t.base }; })(),
    bridge: { pid: process.pid, port: PORTS[portIdx], startedAt: START_AT, busy: BUSY, actions: ACTIONS, node: process.version }
  });
}

/* ---------------- 提示词写回的三层保护（照抄双周报 weekly-save 那套） ----------------
 * 提示词是长文本、可在多个浏览器 tab 同时编辑，比开关类配置更容易互相覆盖：
 *   ① baseHash 冲突检查 —— 指纹不符返回 409 并回传当前清单，让后到的人看到别人的改动而不是盖掉
 *   ② 写前备份 —— config.json 整份留档（0600，滚动 20 份），改坏了能捞回来
 *   ③ 写后回读校验 —— 归一化比对，确认落盘内容与提交一致（半截写入 / 权限问题会在这一步暴露） */
const CONFIG_BACKUP_KEEP = 20;
function backupConfig() {
  const src = config.paths().config;
  try {
    if (!fs.existsSync(src)) return null;
    const dir = path.join(config.paths().home, 'config-backups');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const d = new Date(), p = n => String(n).padStart(2, '0');
    const stamp = '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
    const dst = path.join(dir, stamp + '-' + process.pid + '.json');
    fs.copyFileSync(src, dst);
    fs.chmodSync(dst, 0o600);
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort();
    while (files.length > CONFIG_BACKUP_KEEP) { try { fs.unlinkSync(path.join(dir, files.shift())); } catch (e) { break; } }
    return dst;
  } catch (e) { return null; }
}
/* 归一化比对：忽略键序与首尾空白，其余必须逐字一致 */
function verifyPromptsSaved(patch) {
  const saved = ((config.readJson(config.paths().config) || {}).prompts) || {};
  const clean = prompts.sanitizePatch(patch);
  for (const id of Object.keys(clean)) {
    const got = saved[id];
    if (!got || String(got.text).trim() !== String(clean[id].text).trim()) {
      return '提示词 ' + id + ' 写后回读不一致（落盘内容与提交不符）';
    }
  }
  /* 提交里不含的 id 必须已从覆盖层消失（= 恢复默认），否则整段替换语义没生效 */
  for (const id of Object.keys(saved)) {
    if (!Object.prototype.hasOwnProperty.call(clean, id)) return '提示词 ' + id + ' 应恢复默认但仍留在覆盖层';
  }
  return null;
}

/* ---------------- 动作实现：公众号二维码（data/wechat_qr.js 唯一 url 字段） ----------------
 * 右下角微信图标（core.js 注入 qr-tree.js 渲染）与 settings 页「公众号」分区共用；
 * url 为公众号原二维码解码内容，空 = 图标不渲染。个人快照 gitignore，写走原子写。 */
function wechatQrRead() {
  let t = '';
  try { t = fs.readFileSync(path.join(ROOT_DIR, 'data', 'wechat_qr.js'), 'utf8'); } catch { return { ok: true, url: '' }; }
  /* 文件是 JS 字面量（键可无引号 {url:"…"}，桥写入为 JSON {"url":"…"}），兼容两种取唯一字段 */
  const u = /url"?\s*:\s*"([^"]*)"/.exec(t);
  return { ok: true, url: u ? u[1].trim() : '' };
}
function wechatQrWrite(url) {
  const fp = path.join(ROOT_DIR, 'data', 'wechat_qr.js');
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  util.atomicWrite(fp, '// Open Workbench · 微信公众号二维码树数据（个人快照，勿提交）\n'
    + '// 由系统设置页「公众号二维码」维护；url 为空 = 右下角微信图标不渲染。\n'
    + 'window.__SA_WECHAT_QR__=' + JSON.stringify({ url: url }) + ';\n');
  return { ok: true, url: url };
}

/* ---------------- 动作实现：数据新鲜度（T1.4 顶部横幅的数据源） ----------------
 * 快照 mtime（SNAPSHOT_FILES 实测 stat）+ live-cache 全量条目年龄 + 运行中 job。
 * 前端拿 mtime 与页面 timeOrigin 比对决定是否亮「有新数据」横幅；只读，零子进程。 */
function freshnessView() {
  const now = Date.now();
  const snapshots = userspace.SNAPSHOT_FILES.map(x => x[0]).map(rel => {
    try {
      const st = fs.statSync(path.join(ROOT_DIR, rel));
      return { file: rel, mtimeMs: Math.round(st.mtimeMs), agoMs: Math.max(0, now - Math.round(st.mtimeMs)) };
    } catch (e) { return null; /* 缺失 = 未刷新过，不报错 */ }
  }).filter(Boolean);
  return { ok: true, now: new Date(now).toISOString(), busy: BUSY, snapshots, live: livegw.cache.list(), events: evhost.state(), consumer: consumer.state(), today: todayScan.state(), taskAi: taskAi.state(), dttask: dttask.state(), worklogLive: wlive.state(), wechat: wxSync.state(), stale: staleSup.state(), reply: replyW.state(), triage: triageW.state(), crs: crsW.state(), replyEngine: replySuggest.state(ROOT_DIR, { cfg: ((config.load() || {}).replyAi || {}).suggest, waker: wakerSvc }), ledger: ledgerSvc.stats(), admit: admitSvc.state(), observe: observeSvc.stats(), jobs: jobsW.state(), watchdog: watchdogW.state(), waker: wakerSvc.state(), wechatScan: wechatSvc.state(), wakerAuto: wakerAutoSvc.state() };
}

/* ---------------- 动作实现：定时任务汇总（数据源页「定时任务」tab） ----------------
 * 三层一次给全：TTL 监督器（staleSup）+ 常驻轮询 worker（可编辑）+ 事件驱动 / 固定节奏（只读）。
 * 各组 TTL 与分组清单不进本视图——前端走共享模型 window.OW_DATASOURCE（与后端同一份注册表）；
 * 远端 ECS QoderWake 自动化也不进本视图——SSH 读有秒级开销，前端另调 GET /report/automations（60s 缓存）。 */
function scheduleView() {
  const cfg = config.load();
  const envOff = env => !!env && String(process.env[env] || '').toLowerCase() === 'off';
  /* conf 取值：reply/triage 挂在 replyAi 段内，其余同名段；只回页面表单需要的两键 */
  const confOf = key => {
    const seg = key === 'replyAi.triage' ? ((cfg.replyAi || {}).triage || {})
      : key === 'replyAi' ? (cfg.replyAi || {}) : (cfg[key] || {});
    return { mode: seg.mode || 'auto', intervalMs: seg.intervalMs || null };
  };
  /* 可编辑轮询任务：confKey 即 config.json 路径（sanitize 白名单同名），intervalMs 区间见 config.js */
  const pollers = [
    { id: 'stale', name: '数据自动补刷监督器', desc: '按各组 TTL 巡检过期快照，自动挑一组补刷（与手动刷新共用 BUSY 与刷新锁）', confKey: 'stale', env: 'OW_STALE', kind: 'supervisor', worker: staleSup },
    { id: 'dingtalkToday', name: '钉钉当日会话扫描', desc: '增量扫描当日消息 → 钉钉页与今日任务的数据底座', confKey: 'dingtalkToday', env: 'OW_TODAY_SCAN', kind: 'poller', worker: todayScan },
    { id: 'wechat', name: '微信快照同步', desc: '活容器重解密变化库并重建微信关系快照', confKey: 'wechatLive', env: 'OW_WECHAT_SYNC', kind: 'poller', worker: wxSync },
    { id: 'dingtalkTaskAi', name: '钉钉任务 AI 提炼', desc: '「与我有关」任务标题的模型提炼，无新任务不调用', confKey: 'dingtalkTaskAi', env: 'OW_TASK_AI', kind: 'poller', worker: taskAi, cost: true },
    { id: 'dingtalkDttask', name: '钉钉当日台账推送', desc: '当日会话 + 与我有关任务 → 钉钉 AI 表格，仅推变化行', confKey: 'dingtalkDttask', env: 'OW_DTTASK', kind: 'poller', worker: dttask },
    { id: 'reply', name: '待回复聚合', desc: '聚合微信 / 钉钉未回会话候选，零模型调用', confKey: 'replyAi', env: 'OW_REPLY_AI', kind: 'poller', worker: replyW },
    { id: 'triage', name: '今日任务识别', desc: '按会话指纹批量送本机引擎判桶，指纹不变自动跳过', confKey: 'replyAi.triage', env: 'OW_TRIAGE', kind: 'poller', worker: triageW, cost: true, master: 'reply' },
    { id: 'crs', name: '报备缺口扫描', desc: '群内模型诉求对齐报备单，缺口只建草稿（入队与提交必须人工确认）', confKey: 'crsAi', env: 'OW_CRS_AI', kind: 'poller', worker: crsW },
    { id: 'jobs', name: '长任务队列', desc: 'AI 长任务的持久化队列，按资源发租约（与手动刷新共用 BUSY 的任务不在此列）', confKey: 'jobs', env: 'OW_JOBS', kind: 'poller', worker: jobsW }
  ].map(p => ({
    id: p.id, kind: p.kind, name: p.name, desc: p.desc, confKey: p.confKey,
    env: p.env, envOff: envOff(p.env), cost: !!p.cost, master: p.master || null,
    conf: confOf(p.confKey), state: p.worker.state(), editable: true
  }));
  /* 只读行：事件驱动跟随钉钉长连接；wlive 的节奏在 tools/fetch/worklog_live.json（设置页维护）；
   * LOGAUDIT 是桥内固定 60s 物化。列出来只为「定时任务全景」完整，页面不给编辑入口。 */
  const readonly = [
    { id: 'events', name: '钉钉事件长连接', desc: '事件驱动，无轮询周期；消费者跟随落快照', state: evhost.state(), workerState: consumer.state() },
    { id: 'wlive', name: '本地工作 LIVE 采集', desc: '常驻采集本机智能体会话；节奏在系统设置「工作日志 LIVE」', state: wlive.state() },
    { id: 'logaudit', name: '日志审计物化', desc: '固定 60s 解析桥日志并落 data/logaudit.js', state: LOGAUDIT ? LOGAUDIT.state() : { enabled: false } },
    { id: 'watchdog', name: '进度看门狗', desc: '确定性 stalled 判定（不调模型）：结论进「必须你行动」异常类与账本', state: watchdogW.state() },
    { id: 'petEvolve', name: '小橙每日复盘', desc: '到点后把当天与小橙的对话/手记复盘成记忆与待批提案；节奏在小橙页「设置」维护', state: petSvc.worker.state() }
  ].map(r => ({ id: r.id, kind: 'readonly', name: r.name, desc: r.desc, state: r.state, workerState: r.workerState || null, editable: false }));
  const sConf = cfg.stale || {};
  /* 逐组体检行（group/label/at/ageMs/state/ttlMs/note/auto/capOk/cost/fails/lastRunState/circuitUntil）：
   * 纯本地读文件 mtime，零子进程；auto 已叠加组级开关（config.refresh.groups）。行键名是 groups */
  let supRows = [];
  try { supRows = (staleSup.report().groups || []); } catch (e) { /* 巡检未初始化时给空表 */ }
  return {
    ok: true,
    now: new Date().toISOString(),
    supervisor: {
      conf: {
        mode: sConf.mode || 'auto', intervalMs: sConf.intervalMs || 300000,
        activeFrom: sConf.activeFrom != null ? sConf.activeFrom : 8, activeTo: sConf.activeTo != null ? sConf.activeTo : 22,
        maxAutoPerDay: sConf.maxAutoPerDay != null ? sConf.maxAutoPerDay : 40,
        maxPerGroupPerHour: sConf.maxPerGroupPerHour != null ? sConf.maxPerGroupPerHour : 2,
        minGapMs: sConf.minGapMs != null ? sConf.minGapMs : 120000
      },
      envOff: envOff('OW_STALE'),
      state: staleSup.state(),
      rows: supRows
    },
    /* 组级自动开关：refresh.groups 缺省即开（与监督器同口径）；前端叠加共享模型的 auto:false 标记 */
    groupAuto: Object.assign({}, ((cfg.refresh || {}).groups) || {}),
    pollers, readonly
  };
}

/* 配置保存后拉起常驻 worker：mode off→auto 的 worker 此前 tick 早退已不再排程，
 * 幂等 start() 只对真正停着的生效（已运行返回 false，无副作用）；wlive 是子进程监督器，
 * 只在补丁确实带了 worklogLive 段时走 restart()（停旧起新，未运行等价直接拉起）。 */
function rescheduleWorkers(patch) {
  const started = [];
  [[staleSup, 'stale'], [todayScan, 'dingtalkToday'], [wxSync, 'wechat'], [taskAi, 'dingtalkTaskAi'],
    [dttask, 'dingtalkDttask'], [replyW, 'reply'], [triageW, 'triage'], [crsW, 'crs'], [jobsW, 'jobs'], [watchdogW, 'watchdog'], [twinFeed, 'twinFeed']].forEach(([w, id]) => {
    try { if (w.start()) started.push(id); } catch (e) { /* 单个拉起失败不影响其余 */ }
  });
  if (patch && patch.worklogLive && typeof patch.worklogLive === 'object') {
    try { wlive.restart(); } catch (e) { /* 同上 */ }
  }
  if (started.length) console.log('  [' + stamp() + '] 配置更新后拉起 worker：' + started.join(', '));
  return started;
}

/* ---------------- 动作实现：本地工作 LIVE 配置（tools/fetch/worklog_live.json） ----------------
 * 白名单字段读写；保存后 restart() 重载 watcher 使配置生效。 */
const WLIVE_CFG_FILE = path.join(ROOT_DIR, 'tools', 'worklog_live.json');
const WLIVE_FIELDS = { silenceMin: 'num', pollSec: 'num', ai: 'bool', maxItems: 'num', aiBatch: 'num', obsidianDays: 'num', watchDirs: 'dirs', exclude: 'strs', obsidianVaults: 'strs' };
function worklogLiveRead() {
  let cfg = null;
  try { cfg = JSON.parse(fs.readFileSync(WLIVE_CFG_FILE, 'utf8')); } catch (e) { /* 未配置 */ }
  return { ok: true, configured: !!cfg, cfg: cfg || {}, watcher: wlive.state(), cfgFile: 'tools/fetch/worklog_live.json' };
}
function actWorklogLivePut(body) {
  const src = (body && typeof body === 'object' && !Array.isArray(body)) ? body : {};
  const out = {};
  for (const k of Object.keys(WLIVE_FIELDS)) {
    if (!(k in src)) continue;
    const v = src[k], kind = WLIVE_FIELDS[k];
    if (kind === 'num') {
      const n = Number(v);
      if (!isFinite(n) || n <= 0 || n > 100000) return { code: 400, obj: { ok: false, note: k + ' 须为正数' } };
      out[k] = Math.round(n);
    } else if (kind === 'bool') {
      out[k] = !!v;
    } else {
      if (!Array.isArray(v)) return { code: 400, obj: { ok: false, note: k + ' 须为数组' } };
      const list = v.map(x => String(x || '').trim()).filter(Boolean);
      if (list.some(x => /[\n\r]/.test(x))) return { code: 400, obj: { ok: false, note: k + ' 含非法字符' } };
      if (kind === 'dirs') {
        const bad = list.filter(d => {
          const abs = path.isAbsolute(d) ? d : path.join(ROOT_DIR, d);
          try { return !fs.statSync(abs).isDirectory(); } catch (e) { return true; }
        });
        if (bad.length) return { code: 400, obj: { ok: false, note: '目录不存在：' + bad.join('、') } };
      }
      out[k] = list.slice(0, 50);
    }
  }
  let cur = {};
  try { cur = JSON.parse(fs.readFileSync(WLIVE_CFG_FILE, 'utf8')); } catch (e) { /* 新建 */ }
  const next = Object.assign({}, cur, out);
  const tmp = WLIVE_CFG_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, WLIVE_CFG_FILE);
  const restarted = wlive.restart();
  return { code: 200, obj: Object.assign({ ok: true, restarted }, worklogLiveRead()) };
}
/* ---------------- 动作实现：微信办公（本机微信解密产物） ----------------
 * GET 只读快照摘要与同步状态；PUT action=refresh 对活容器重解密变化库并重建；
 * PUT action=bind 写人工群-客户绑定（tools/wechat_groups.json）后重建。
 * 数据全程本机：密钥与解密库在 ~/.open-workbench/wx/（0600），仓库内只有 data/wechat.js|json（gitignore）。 */
const WX_SNAP_FILE = path.join(ROOT_DIR, 'data', 'wechat.json');
const WX_STATE_FILE = path.join(ROOT_DIR, 'data', 'wechat.state.json');
const WX_KEYS_FILE = path.join(os.homedir(), '.open-workbench', 'wx', 'keys.json');
const wxScope = require('./lib/wechat/scope');
function wxReadJson(fp) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; } }
function wechatView() {
  const snap = wxReadJson(WX_SNAP_FILE);
  const state = wxReadJson(WX_STATE_FILE);
  const keys = wxReadJson(WX_KEYS_FILE);
  const doc = wxScope.read(ROOT_DIR);
  const bindings = doc.bindings;
  const scopes = wxScope.summary(doc.scopes);
  const hasKeys = !!(keys && keys.keys && Object.keys(keys.keys).length);
  /* 快照摘要而非全文：全量走 data/wechat.js 静态加载，桥只给状态与统计 */
  return {
    ok: true,
    hasSnapshot: !!(snap && snap.updatedAt && Array.isArray(snap.groups) && snap.groups.length),
    snapshot: snap ? { updatedAt: snap.updatedAt, me: snap.me, source: snap.source, stats: snap.stats } : null,
    state: state ? {
      lastRunAt: state.lastRunAt, status: state.status, decrypted: state.decrypted,
      skipped: state.skipped, changed: state.changed, note: state.note, keysAt: state.keysAt
    } : null,
    scopes: scopes,
    meta: {
      keys: hasKeys, keysAt: (keys && keys.generatedAt) || null,
      matched: keys && hasKeys ? (keys.matched + '/' + keys.total) : null,
      bindings: Object.keys(bindings).length,
      scopes: Object.keys(scopes).length,
      bindFile: 'tools/wechat_groups.json',
      fixHint: fs.existsSync(path.join(ROOT_DIR, 'tools', 'wxkey', 'sync.js'))
        ? (hasKeys ? '用本机构建重建微信快照' : '先在本机构建里取密钥并解密，再重建快照')
        : '当前构建不含本机密钥工具：把生成的 data/wechat.json 快照放进数据目录即可只读查看'
    }
  };
}
function runWxSync() {
  const syncScript = path.join(ROOT_DIR, 'tools', 'wxkey', 'sync.js');
  if (!fs.existsSync(syncScript)) {
    return Promise.resolve({ ok: false, r: null, note: '当前构建不含本机微信同步工具，微信快照只读' });
  }
  return new Promise(resolve => {
    execFile(process.execPath, [syncScript],
      { timeout: 5 * 60 * 1000, cwd: ROOT_DIR, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const r = lastJson(stdout);
        resolve({
          ok: !err && !!(r && r.ok), r: r,
          note: (r && r.note) || redact(String((err && err.message) || stderr || '')).slice(0, 200)
        });
      });
  });
}
/* 本机快照索引：客户触发构建只接受快照里真实存在的会话（不把任意键写进个人配置） */
function wxSnapIndex() {
  const snap = wxReadJson(WX_SNAP_FILE);
  const groups = {}, singles = {};
  ((snap && snap.groups) || []).forEach(g => { if (g && g.id) groups[String(g.id)] = g; });
  ((snap && snap.singles) || []).forEach(s => { if (s && s.id) singles[String(s.id)] = s; });
  return { snap, groups, singles };
}
/* 客户必须在本体立户（生效图里有同名/画像键/别名），否则绑定写进去也落不出边 */
function wxCustResolves(key) {
  const eff = wxReadJson(path.join(ROOT_DIR, 'data', 'ontology_effective.json'));
  if (!eff || !eff.objects) return { known: false, ok: true };
  const objs = Array.isArray(eff.objects) ? eff.objects : Object.values(eff.objects);
  const ok = objs.some(o => o && o.type === 'customer' &&
    (o.name === key || o.profileKey === key || (Array.isArray(o.aliases) && o.aliases.indexOf(key) >= 0)));
  return { known: true, ok: ok };
}
function runOntologyBuild() {
  return new Promise(resolve => {
    execFile(process.execPath, [path.join(ROOT_DIR, 'scripts', 'lib', 'ontology', 'index.js'), 'build'],
      { timeout: 180000, cwd: ROOT_DIR, maxBuffer: 8 * 1024 * 1024 },
      (e, stdout) => resolve(e ? { ok: false, note: String(e.message || e).slice(0, 160) } : (lastJson(stdout) || { ok: false, note: '本体构建无输出' })));
  });
}
function wxScopeBody(src) {
  const custKey = String(src.custKey || '').trim();
  if (!custKey) return { error: 'custKey 必填' };
  if (custKey.length > 40 || /[\n\r"<>]/.test(custKey)) return { error: 'custKey 含非法字符或过长' };
  const idx = wxSnapIndex();
  if (!idx.snap || !Object.keys(idx.groups).length) return { error: '本机还没有微信快照：先到「接入微信」接好并刷新一次' };
  const uniq = arr => Array.from(new Set((Array.isArray(arr) ? arr : []).map(x => String(x || '').trim()).filter(Boolean)));
  const groups = uniq(src.groups);
  const singles = uniq(src.singles);
  if (groups.length > 200 || singles.length > 200) return { error: '圈选会话过多（上限 200）' };
  const badGroup = groups.filter(id => !wxScope.isRoomId(id) || !idx.groups[id])[0];
  if (badGroup) return { error: '群不在本机快照内或 id 非法：' + badGroup.slice(0, 64) };
  const badSingle = singles.filter(id => !wxScope.isWxId(id) || !idx.singles[id])[0];
  if (badSingle) return { error: '私聊不在本机快照内或 id 非法：' + badSingle.slice(0, 64) };
  if (!groups.length && !singles.length) return { error: '至少圈选一个群或一个私聊' };
  const c = wxCustResolves(custKey);
  if (c.known && !c.ok) return { error: '客户「' + custKey + '」未在本体立户（先补齐客户池/画像，或从下拉列表里选）' };
  return { custKey, groups, singles, windowDays: wxScope.windowOf(src.windowDays) };
}
async function actWechatPut(body) {
  const src = (body && typeof body === 'object' && !Array.isArray(body)) ? body : {};
  const action = String(src.action || '');
  if (action === 'refresh') {
    const r = await runWxSync();
    return { code: r.ok ? 200 : 500, obj: Object.assign({ note: r.note, sync: r.r }, wechatView()) };
  }
  if (action === 'bind') {
    const id = String(src.id || '').trim();
    /* 只接受微信会话 ID 形态，杜绝把任意键写进个人配置 */
    if (!/^[A-Za-z0-9_.-]{1,64}@(chatroom|im\.chatroom)$/.test(id))
      return { code: 400, obj: { ok: false, note: 'id 非法（应形如 12345678@chatroom）' } };
    if (!Array.isArray(src.custKeys)) return { code: 400, obj: { ok: false, note: 'custKeys 须为数组' } };
    const custKeys = src.custKeys.map(x => String(x || '').trim()).filter(Boolean).slice(0, 8);
    if (custKeys.some(x => x.length > 40 || /[\n\r"<>]/.test(x)))
      return { code: 400, obj: { ok: false, note: 'custKeys 含非法字符或过长' } };
    const note = String(src.note || '').replace(/[\n\r]/g, ' ').slice(0, 120);
    const doc = wxScope.read(ROOT_DIR);
    if (custKeys.length) doc.bindings[id] = { custKeys: custKeys, note: note };
    else delete doc.bindings[id];   /* 空数组 = 撤销人工绑定，回落群名自动推断 */
    wxScope.write(ROOT_DIR, doc);
    const r = await runWxSync();
    /* 绑定即时进生效图：群→客户边在本体层（ontology.html 图谱/实体360/MCP 同源），失败不阻断绑定本身 */
    const ont = await runOntologyBuild();
    return { code: r.ok ? 200 : 500, obj: Object.assign({ note: r.note, bound: custKeys, id: id, sync: r.r, ontology: ont }, wechatView()) };
  }
  /* 客户触发构建：圈选群聊/私聊 + 窗口 → 绑定入 L2 输入 → 重建快照与本体生效图（ontology.html 同源可见） */
  if (action === 'build') {
    const b = wxScopeBody(src);
    if (b.error) return { code: 400, obj: { ok: false, note: b.error } };
    const doc = wxScope.read(ROOT_DIR);
    const addedBindings = [];
    b.groups.forEach(id => {
      const cur = doc.bindings[id] || { custKeys: [], note: '' };
      const keys = Array.isArray(cur.custKeys) ? cur.custKeys.slice() : [];
      if (keys.indexOf(b.custKey) < 0) { keys.push(b.custKey); addedBindings.push(id); }
      doc.bindings[id] = Object.assign({}, cur, { custKeys: keys });
    });
    doc.scopes[b.custKey] = {
      groups: b.groups, singles: b.singles, windowDays: b.windowDays,
      at: new Date().toISOString(), addedBindings: addedBindings
    };
    wxScope.write(ROOT_DIR, doc);
    const r = await runWxSync();
    const ont = await runOntologyBuild();
    return {
      code: r.ok ? 200 : 500,
      obj: Object.assign({
        ok: r.ok, note: r.note,
        custKey: b.custKey,
        scope: { groups: b.groups, singles: b.singles, windowDays: b.windowDays },
        sync: r.r, ontology: ont
      }, wechatView())
    };
  }
  if (action === 'unbuild') {
    const custKey = String(src.custKey || '').trim();
    if (!custKey) return { code: 400, obj: { ok: false, note: 'custKey 必填' } };
    const doc = wxScope.read(ROOT_DIR);
    const sc = doc.scopes[custKey];
    if (!sc) return { code: 404, obj: { ok: false, note: '该客户没有构建记录' } };
    /* 只回收构建时自己加的绑定键，手工绑定不动 */
    (Array.isArray(sc.addedBindings) ? sc.addedBindings : []).forEach(id => {
      const cur = doc.bindings[id];
      if (!cur || !Array.isArray(cur.custKeys)) return;
      const keys = cur.custKeys.filter(k => k !== custKey);
      if (keys.length) doc.bindings[id] = Object.assign({}, cur, { custKeys: keys });
      else delete doc.bindings[id];
    });
    delete doc.scopes[custKey];
    wxScope.write(ROOT_DIR, doc);
    const r = await runWxSync();
    const ont = await runOntologyBuild();
    return { code: r.ok ? 200 : 500, obj: Object.assign({ ok: r.ok, note: r.note, sync: r.r, ontology: ont }, wechatView()) };
  }
  return { code: 400, obj: { ok: false, note: '未知 action：' + action.slice(0, 30) } };
}
/* 原生目录选择（macOS / Windows / Linux 由 platform 适配）；用户取消 = ok:false canceled:true */
async function actPickDir() {
  const r = await platform.pickDirectory('选择要监听的人工治理目录');
  if (!r.ok) return r;
  let p = r.path;
  /* 仓库内目录转相对路径存储，分发/迁移更稳 */
  const rel = path.relative(ROOT_DIR, p);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) p = rel;
  return { ok: true, dir: p };
}

/* ---------------- 动作实现：AgentLoop 观测（SLS 免登嵌入） ---------------- */
function agentExtras() { const c = agentloop.getCreds(); return c ? [c.sk] : []; }
function agentStatusView() {
  const c = agentloop.getCreds();
  return {
    ok: true, configured: !!c, mask: c ? c.mask : null, updatedAt: c ? c.updatedAt : null,
    console: agentloop.CONSOLE,
    views: agentloop.VIEWS.map(v => ({ id: v.id, t: v.t, sub: v.sub, project: v.project, logstore: v.logstore, region: v.region }))
  };
}
function agentTestView(t) {
  const red = x => redact(x, agentExtras());
  return {
    ok: !!t.ok, code: t.code || null, note: red(t.note || ''),
    targets: (t.targets || []).map(x => ({ id: x.id, t: x.t, ok: !!x.ok, note: red(x.note) })),
    ticket: t.ticket ? { ok: !!t.ticket.ok, note: red(t.ticket.note) } : null
  };
}
async function actAgentCredsPut(body) {
  const ak = String(body.accessKeyId || '').trim(), sk = String(body.accessKeySecret || '').trim();
  const bad = agentloop.validate(ak, sk);
  if (bad) return { code: 400, obj: { ok: false, note: bad } };
  agentloop.setCreds(ak, sk);
  const t = await agentloop.test();
  return { code: 200, obj: Object.assign({ ok: t.ok, test: agentTestView(t) }, agentStatusView()) };
}

/* ---------------- HTTP 服务 ---------------- */
const LOOP_HOST = /^(127\.0\.0\.1|localhost|\[::1\])$/;
function originOk(org) {
  if (org == null || org === 'null') return true;
  try { return LOOP_HOST.test(new URL(org).hostname); } catch (e) { return false; }
}
function allowedReq(req) {
  /* Host 必须是本机回环（挡 DNS rebinding）；Origin 缺失/null（file:// 或本机 curl）放行，
     带 Origin 时只接受 127.0.0.1 / localhost / [::1] 发起的页面（挡其他网页借桥执行命令） */
  const host = String(req.headers.host || '');
  if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)) return false;
  return originOk(req.headers.origin);
}
function corsHeaders(req) {
  const h = { Vary: 'Origin' };
  const org = req.headers.origin;
  if (org != null && originOk(org)) {
    h['Access-Control-Allow-Origin'] = org;
    h['Access-Control-Allow-Methods'] = 'GET, POST, PUT, PATCH, DELETE, OPTIONS';
    h['Access-Control-Allow-Headers'] = 'Content-Type, X-Open-Workbench';
    h['Access-Control-Max-Age'] = '600';
    if (req.headers['access-control-request-private-network']) h['Access-Control-Allow-Private-Network'] = 'true';
  }
  return h;
}
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    const cap = limit || BODY_LIMIT;
    req.on('data', c => {
      size += c.length;
      if (size > cap) { reject(new Error('body 超限（≤' + Math.round(cap / 1024) + 'KB）')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const v = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
        resolve(v && typeof v === 'object' && !Array.isArray(v) ? v : {});
      } catch (e) { reject(new Error('JSON 解析失败')); }
    });
    req.on('error', reject);
  });
}
function sendFile(req, res, m, abs, type, size) {
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': size,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff'
  });
  if (m === 'HEAD') return res.end();
  const stream = fs.createReadStream(abs);
  stream.on('error', () => { try { res.destroy(); } catch (e) { /* 已断 */ } });
  res.on('close', () => { try { stream.destroy(); } catch (e) { /* 已收尾 */ } });
  return stream.pipe(res);
}
function sendJson(req, res, code, obj) {
  const body = code === 204 ? '' : JSON.stringify(obj);
  res.writeHead(code, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  }, corsHeaders(req)));
  res.end(body);
}
/* 互斥执行：拿不到锁 423；fn 抛错 500（消息脱敏） */
async function locked(req, res, tag, fn) {
  if (BUSY) return sendJson(req, res, 423, { ok: false, note: '上一个动作还在执行：' + BUSY });
  BUSY = tag;
  let out;
  try { out = await fn(); }
  catch (e) { BUSY = null; return sendJson(req, res, 500, { ok: false, note: redact(String(e && e.message || e)).slice(0, 200) }); }
  BUSY = null;
  return sendJson(req, res, out.code, out.obj);
}
function refreshOut(r) { return { code: r.ok ? 200 : 500, obj: { ok: r.ok, tag: r.tag, output: outOf(r), note: r.ok ? '' : redact(r.note) } }; }
/* 后台任务用的 BUSY 占用：没有 HTTP 上下文，不能用 locked()（它直接写响应）。
 * 拿不到锁返回 code:'busy'，交调用方下一轮再试。 */
async function withBusy(tag, fn) {
  if (BUSY) return { ok: false, code: 'busy', note: '上一个动作还在执行：' + BUSY };
  BUSY = tag;
  try { return await fn(); } finally { BUSY = null; }
}

/* ---------------- 能力（caps） ---------------- */
/* 实时判定：先清探测器进程级缓存（dws 会话 / bridge 探活在桥进程内不能吃旧值）。
 * bridge 原子注入恒真——同步 curl 探测会请求桥自己，阻塞事件循环直至超时（假阴性）。 */
/* 评估是同步探活（execFileSync 子进程 + curl），最坏可停摆事件循环十几秒——SSE 心跳与全部请求都会卡住。
 * 10s 结果缓存把停摆频次从「每请求一次」压到「每 TTL 一次」；写路径（PUT /config → rematerializeCaps）
 * 传 force 立即重评。彻底异步化需改 evaluate 同步签名（refresh.js / 测试同步桩共用），不在外科手术范围。 */
let CAPS_CACHE = null, CAPS_AT = 0;
function capsView(force) {
  const nowMs = Date.now();
  if (!force && CAPS_CACHE && nowMs - CAPS_AT < 10 * 1000) return CAPS_CACHE;
  caps.resetCache();
  const cfg = config.load();
  let cred = [];
  try { cred = require('../tools/credctl').names(); } catch (e) { /* 无凭据库按空处理 */ }
  let registry = { packs: [], modules: [], pages: [], caps: [] };
  try { registry = pluginLib.registry({}); } catch (e) { /* 插件目录不可读按空处理 */ }
  const results = caps.evaluate({ cfg, profile: userspace.activeProfile(), cred, extraCaps: registry.caps }, { bridge: () => true });
  const plugins = {};
  for (const p of caps.pluginsVisible(results, cfg)) plugins[p.id] = p;
  /* 产品域插件：默认呈现，可关闭/卸载（config.plugins['mod-<id>']） */
  const modules = {};
  for (const m of caps.modulesVisible(cfg)) modules[m.id] = m;
  /* 外置插件包：已安装且启用的包并入页面可见性（页面 id 与产品域不冲突由安装期校验保证） */
  try {
    const pv = pluginLib.visibility(registry, results);
    for (const id of Object.keys(pv.pages)) plugins[id] = pv.pages[id];
  } catch (e) { /* 插件目录不可读按空处理 */ }
  CAPS_CACHE = {
    ok: true,
    generatedAt: new Date().toISOString(),
    caps: results,
    pages: caps.pagesVisible(results),
    plugins,
    modules,
    atoms: caps.atomsVisible(results, cfg),
    registry,
    setup: { done: !!(cfg.setup && cfg.setup.done === true) }
  };
  CAPS_AT = nowMs;
  return CAPS_CACHE;
}
function rematerializeCaps() {
  const v = capsView(true);
  capsdoc.materialize(v.caps, v.pages);
}
/* 插件包变更后刷新快照：优先复用已有 caps 结果（探活昂贵），只重算插件注册表与可见性 */
function refreshPluginCaps() {
  const v = CAPS_CACHE || capsView(true);
  try {
    const prev = (v.registry && v.registry.pages) || [];
    for (const p of prev) { if (v.plugins[p.id] && v.plugins[p.id].mode === 'plugin') delete v.plugins[p.id]; }
    const reg = pluginLib.registry({});
    /* 新包的 cap 首次出现时重评能力表（安装/启用是低频写路径，可承受一次同步探活），
     * 否则包能力在所有页面恒为未知 id → 未配置 */
    if (reg.caps.some(c => !v.caps[c.id])) {
      let cred = [];
      try { cred = require('../tools/credctl').names(); } catch (e) { /* 无凭据库按空处理 */ }
      v.caps = caps.evaluate({ cfg: config.load(), profile: userspace.activeProfile(), cred, extraCaps: reg.caps }, { bridge: () => true });
      v.pages = caps.pagesVisible(v.caps);
      v.atoms = caps.atomsVisible(v.caps, config.load());
    }
    const pv = pluginLib.visibility(reg, v.caps);
    v.registry = reg;
    for (const id of Object.keys(pv.pages)) v.plugins[id] = pv.pages[id];
  } catch (e) { v.registry = { packs: [], modules: [], pages: [], caps: [] }; }
  /* 包声明的 live 数据面随包启停重建（/live 入口下一请求即生效） */
  try { livegw.reload(); } catch (e) { /* 网关重建失败保留旧表 */ }
  capsdoc.materialize(v.caps, v.pages);
}
/* 组级状态（与 refresh.js groupCapState 同口径）：data 组常驻只内部跳子项 */
function groupCapState(g, results) {
  const ids = MODEL.caps.filter(c => c.grp === g).map(c => c.id);
  if (!ids.length) return 'ok';
  const ss = ids.map(id => ((results || {})[id] || {}).state || 'unconfigured');
  if (ss.every(s => s === 'disabled')) return 'disabled';
  if (ss.every(s => s !== 'ok')) return 'unconfigured';
  return 'ok';
}
function capMissing(g, results) {
  return MODEL.caps.filter(c => c.grp === g)
    .flatMap(c => ((results || {})[c.id] || {}).missing || []);
}

/* ---------------- 健康检测分组（CLI / MCP / 本地 Cookie / Agent 应用 / 本地技能） ----------------
 * 页面「重新检测」的唯一后端：CLI 跑各自登录态子命令，MCP 走 initialize + tools/list 握手，
 * Cookie 层仍由 tools/fetch/gen_sysstatus.py 执行（Node 侧不碰 Cookie），技能层只读目录与 frontmatter。
 * 结果落 data/health.js 后回传。
 * 分组清单从注册表派生（datasource-model.js HEALTH_GROUPS），不再在此硬编码——
 * 新增一类健康项只改注册表，否则桥会静默忽略 body.group 而全量重检。 */
const HEALTH_GROUPS = MODEL.healthGroups().map(g => g.id);
function localOwnerStamp() {
  const a = profile.activeGet();
  if (!a) return null;
  const p = profile.load(a.empId);
  return { empId: a.empId, nick: (p && p.user && (p.user.nick || p.user.realName)) || '', at: stamp() };
}
/* ---------------- 待回复（微信 + 钉钉 → AI 建议） ----------------
 * 候选清单只含会话标识 / 显示名 / 时间 / 紧急度 / 状态位，★不含消息正文★；
 * 正文在生成建议时由 reply/context.js 现取、只在内存里流转，建议文本只驻进程内 LRU。
 * engine 段把「本机 QoderCLI 在不在」告诉页面：不在就整块不渲染（未配置即隐藏），
 * 并且明确 dashscope:false —— 该场景永不走云端，不是降级而是拒绝。 */
/* 钉钉会话深链（数值 cid）只在应答里附上，不写进候选清单文件：cid 的暴露级别与
 * data/dingtalk-today.json 同级，但候选落盘是白名单制的，能不落就不落。
 * 页面拿到后还要按 dingtalkConvUrl 的正则再校验一次才允许当 href 用。 */
function dtLinkMap() {
  const doc = config.readJson(path.join(ROOT_DIR, 'data', 'dingtalk-today.json'));
  const m = {};
  for (const c of ((doc || {}).conversations) || []) {
    if (c && c.id && c.link) m[String(c.id)] = String(c.link);
  }
  return m;
}
function actReplyCandidates() {
  const ra = (config.load() || {}).replyAi || {};
  let doc = replyIndex.load(ROOT_DIR);
  /* worker 首启有 30s 延迟；页面先打开就现场聚合一次，别让人看到空清单 */
  if (!doc || !Array.isArray(doc.items)) {
    doc = replyIndex.collect({ root: ROOT_DIR, cfg: ra.collect || undefined });
    replyIndex.save(ROOT_DIR, doc);
  }
  const eng = replySuggest.state(ROOT_DIR, { cfg: ra.suggest, waker: wakerSvc });
  /* 判定层能力位：ready=false（缺 bl / key / workspace）时页面照常出候选（规则层兜底），
   * 只把「判定模型未就绪」的原因透出来；bl 路径不回传前端。 */
  const de = replyDecide.engine({ cfg: ra.decision });
  const decideView = { ready: !!de.ready, key: !!de.key, workspaceId: de.workspaceId || '', model: de.model, note: de.note || '' };
  /* 草稿库里有最近一次草稿的会话标 draft：页面据此不再说「需重新生成」，展开直接取库 */
  const drafts = replyStore.hasDrafts(doc.items.map(x => x.fp));
  for (const it of doc.items) if (drafts[it.fp]) it.draft = true;
  const st = replyStore.stats();
  const links = dtLinkMap();
  /* 回复工作流 join（2026-10-24）：wflow 表里的分类结论按 fp 贴到候选上（it.wf），
   * 类已删除/已停用的不再贴——标签跟着当前生效配置走，不留幽灵类。
   * it.wf.engine 说的是「该类生成走哪边」（定义里的 act.engine），不是判定引擎；
   * wfs 摘要只发 id/name/enabled，规则全文留在配置页接口，这里不重复搬运。 */
  const wfDoc = (() => { try { return replyWflow.load(); } catch (e) { return null; } })();
  const wfDef = {};
  if (wfDoc) for (const w of (wfDoc.wfs || [])) wfDef[w.id] = w;
  const wfRows = wfDoc ? replyStore.wflowForFps(doc.items.map(x => x.fp)) : {};
  const items = doc.items.map(it => {
    const base = it.channel === 'dingtalk' && links[it.convId] ? Object.assign({}, it, { link: links[it.convId] }) : it;
    const row = wfRows[it.fp];
    const def = row ? wfDef[String(row.wf)] : null;
    if (def && def.enabled) {
      base.wf = { wf: def.id, via: row.via, engine: def.act && def.act.engine === 'cloud' ? 'cloud' : 'local' };
    }
    /* 微信会话绑定了 Waker：候选上带 name/agentId，页面说明这条草稿由谁拟、仍不自动发送 */
    if (it.channel === 'wechat') {
      const wb = wakerSvc.bindingFor(it.convId);
      if (wb) base.waker = { agentId: wb.wakerAgentId, name: wb.wakerName || '', mode: wb.mode };
    }
    return base;
  });
  return {
    ok: true, items: items, stats: doc.stats, sources: doc.sources,
    updatedAt: doc.updatedAt, version: doc.version,
    wfs: wfDoc ? (wfDoc.wfs || []).map(w => ({ id: w.id, name: w.name, enabled: !!w.enabled })) : [],
    engine: { qodercli: !!eng.available, dashscope: false, skillReuse: eng.skillReuse, decision: decideView, waker: eng.waker || null },
    worker: replyW.state(),
    /* 发送通道能力位：enabled=false 或 dws 不在时页面直接不出「发送到钉钉」按钮（未配置即隐藏） */
    send: replySend.state(ROOT_DIR, { cfg: ra.send }),
    drafts: { rows: st.rows, convs: st.convs, copied: st.copied, file: path.basename(st.file) }
  };
}
/* 生成建议：失败一律回失败码，不兜底云端模型 */
async function actReplySuggest(body) {
  const id = String((body || {}).id || '').slice(0, 32);
  if (!/^[a-f0-9]{8,32}$/i.test(id)) return { code: 400, obj: { ok: false, code: 'bad_request', note: '缺少候选 id' } };
  const ra = (config.load() || {}).replyAi || {};
  const r = await replySuggest.suggest(ROOT_DIR, id, {
    cfg: ra.suggest,
    ctxCfg: ra.context,                    /* 上下文增强（画像/组织/本体/kb 开关），见 reply/enrich.js */
    again: (body || {}).again === true,   /* 页面「换一个」：跳过缓存重生成（生成不设额度上限） */
    waker: wakerSvc,                       /* 会话绑定 Waker 时改由 QoderWake 拟稿 */
    log: m => console.log('  [' + stamp() + '] ' + m)
  });
  if (!r.ok) return { code: r.code === 'not_found' ? 404 : r.code === 'rate_limited' ? 429 : 200, obj: r };
  /* SSE 只推 id（fp 的哈希），不推文本：页面据此把该条标成「已就绪」 */
  bus.emit('reply-ready', { id: r.id, at: new Date().toISOString(), cached: !!r.cached, ms: r.ms || 0 });
  return { code: 200, obj: r };
}
/* 状态位：只认 copied / dismiss 两个动作，且只能改已存在的候选 */
function actReplyState(body) {
  const id = String((body || {}).id || '').slice(0, 32);
  const action = String((body || {}).action || '');
  if (!/^[a-f0-9]{8,32}$/i.test(id)) return { code: 400, obj: { ok: false, code: 'bad_request', note: '缺少候选 id' } };
  const at = Date.now();
  const patch = action === 'copied' ? { copiedAt: at } : action === 'dismiss' ? { dismissedAt: at } : null;
  if (!patch) return { code: 400, obj: { ok: false, code: 'bad_request', note: 'action 只支持 copied / dismiss' } };
  const r = replyIndex.setState(ROOT_DIR, id, patch);
  if (!r.ok) return { code: 404, obj: r };
  /* 复制动作同步记进草稿库：回看历史时能知道哪条草稿真的被用上了 */
  if (action === 'copied' && r.item && r.item.fp) replyStore.markCopied(r.item.fp, at);
  /* 不回传 stats：dismiss 只落状态位、条目仍留在文件里当记忆，此刻的 total 与页面要显示的对不上。
   * 页面改完状态自己重拉 /reply/candidates，那里才是下一轮聚合后的真实计数。 */
  return { code: 200, obj: { ok: true, id: id, action: action, state: r.item.state } };
}

/* 当日任务项（驾驶舱右栏「今日任务」）：活着的待回复候选 × 本机判定库 join 出的纯读视图。
 * ★不含会话正文★——只有判定结论（桶 / 标题 / 理由 / 建议接手人）与候选白名单字段。
 * 会话已被回掉或超出收件窗口的自然不再出现，不留隔夜僵尸任务。
 * available=false（本机引擎缺失）时前端整块不渲染（未配置即隐藏）。 */
function actReplyTasks() {
  const ra = (config.load() || {}).replyAi || {};
  return Object.assign({}, replyTriage.tasks(ROOT_DIR, { cfg: ra.triage }), { worker: triageW.state() });
}
/* 立即识别一轮：手动按钮与首启用。不套 locked()——一轮可达数分钟（每条钉钉会话一次 dws 子进程
 * ＋每批一次模型调用），占住 BUSY 会拖停刷新与监督器；撞车由 worker 单飞挡，回 busy 而不排队。
 * 不 await：请求立刻返回 started，跑完由 SSE triage-tasks 通知页面重拉（一轮太久，不能让 HTTP 挂着）。 */
function actReplyTasksRun() {
  const st = triageW.state();
  const t = actReplyTasks();
  if (!st.enabled) {
    return { code: 409, obj: { ok: false, code: 'disabled', note: '任务识别已关停（OW_TRIAGE=off 或 config replyAi.triage.mode=off）', worker: st, tasks: t } };
  }
  if (st.running) {
    return { code: 200, obj: { ok: false, code: 'busy', note: '上一轮识别还在进行，稍后再试', worker: st, tasks: t } };
  }
  triageW.runNow().then(function () {
    /* 全部命中缓存时计数没变、worker 不会推 SSE，手动触发这一轮也要给页面一个完成信号 */
    const v = actReplyTasks();
    const c = v.counts || {};
    bus.emit('triage-tasks', {
      at: new Date().toISOString(), manual: true, actionable: v.actionable || 0, unjudged: c.unjudged || 0,
      nobody: c.nobody || 0, me: c.me || 0, handled: c.handled || 0, none: c.none || 0, internal: c.internal || 0
    });
  }, function () { /* worker 内部已记 lastError */ });
  return { code: 200, obj: { ok: true, started: true, worker: triageW.state(), tasks: t } };
}
/* 任务状态位：done（完成）/ ignored（忽略）/ todo（放回）。完成与忽略会同步压掉消息中心那条候选，
 * 免得同一件事在两处各 nag 一次；dismissedTtlDays 到期或对方再来新消息（指纹变）即自动解除。 */
function actReplyTasksState(body) {
  const fp = String((body || {}).fp || '').slice(0, 32);
  const state = String((body || {}).state || '');
  if (!/^[a-f0-9]{8,32}$/i.test(fp)) return { code: 400, obj: { ok: false, code: 'bad_request', note: '缺少任务 fp' } };
  if (replyStore.TRIAGE_STATES.indexOf(state) < 0) {
    return { code: 400, obj: { ok: false, code: 'bad_request', note: 'state 只支持 done / ignored / todo' } };
  }
  const r = replyTriage.setTaskState(ROOT_DIR, fp, state);
  if (!r.ok) return { code: r.code === 'not_found' ? 404 : 200, obj: r };
  const t = actReplyTasks();
  const c = t.counts || {};
  /* SSE 只推计数：别的标签页据此更新角标，标题与会话名一律不进事件流 */
  bus.emit('triage-tasks', {
    at: new Date().toISOString(), actionable: t.actionable || 0, unjudged: c.unjudged || 0,
    nobody: c.nobody || 0, me: c.me || 0, handled: c.handled || 0, none: c.none || 0, internal: c.internal || 0
  });
  return { code: 200, obj: Object.assign({}, r, { tasks: t }) };
}

/* 待办清单状态位：done / ignored / todo；返回重建后的整份清单，页面无需二次拉取。
 * SSE 只推计数，标题与详情一律不进事件流。 */
function actTodoState(body) {
  const b = body || {};
  const todo = require('./lib/todo');
  const r = todo.setState({
    root: ROOT_DIR,
    id: String(b.id || '').slice(0, 120),
    state: String(b.state || ''),
    src: String(b.src || '').slice(0, 16),
    title: String(b.title || '').slice(0, 160),
    detail: String(b.detail || '').slice(0, 200)
  });
  if (!r.ok) return { code: 400, obj: r };
  const doc = todo.build({ root: ROOT_DIR });
  const s = doc.stats || {};
  bus.emit('todo-state', { at: new Date().toISOString(), pending: s.pending || 0, closed: s.closed || 0 });
  return { code: 200, obj: Object.assign({}, r, { todo: doc }) };
}

/* 发送到钉钉：这是真发消息，所以失败一律回失败码 + 真因（need_auth / no_enterprise / send_failed），
 * 不静默、不假装发出去了。不套 locked()：一次发送 1–3 秒，占住 BUSY 会拖停刷新与监督器；
 * 重复提交由 reply/send.js 的单飞 + 会话指纹挡轮负责（shim v1.0.52 没有幂等键）。 */
async function actReplySend(body) {
  const id = String((body || {}).id || '').slice(0, 32);
  if (!/^[a-f0-9]{8,32}$/i.test(id)) return { code: 400, obj: { ok: false, code: 'bad_request', note: '缺少候选 id' } };
  const text = (body || {}).text;
  if (text !== undefined && text !== null && typeof text !== 'string') {
    return { code: 400, obj: { ok: false, code: 'bad_request', note: 'text 必须是字符串' } };
  }
  const ra = (config.load() || {}).replyAi || {};
  const r = await replySend.send(ROOT_DIR, id, {
    cfg: ra.send,
    text: text === undefined || text === null ? undefined : text,
    at: Array.isArray((body || {}).at) ? body.at : [],   /* @求助对象（name+dtId），send 侧从严校验 */
    force: (body || {}).force === true,   /* already_sent 后人工确认要再发一次 */
    log: m => console.log('  [' + stamp() + '] ' + m)
  });
  if (!r.ok) {
    const code = r.code === 'not_found' ? 404 : r.code === 'busy' ? 429 : 200;
    return { code: code, obj: r };
  }
  /* SSE 只推 id 与字数，不推正文（与 reply-ready 同口径） */
  bus.emit('reply-sent', { id: r.id, at: new Date(r.at).toISOString(), chars: r.chars, ms: r.ms, messageId: !!r.messageId });
  return { code: 200, obj: r };
}

/* ---------------- CRS 自动报备（2026-10-28）：草稿 → 人工确认 → 宿主任务队列 ----------------
 * 能力边界：本模块只做本机状态流转（草稿/入队/取消/重试/结果回写），不直连 CRS。
 * 真正的写 CRS（validate → save → submit）由 Qoder 宿主任务指令执行（宿主侧自备任务提示词）
 * 调 crs_demand_mcp 执行，结果用 tools/crs_jobs.js result 或 POST /crs/job/result 回写；
 * 桥侧自持 token 调 CRS 恒 [403/1008]，所以这里连试都不试。
 * 隐私：草稿只存结构化字段（客户/模型/额度/场景 ≤160 字），不存会话正文。 */
/* 草稿 crsd_ / 任务 crsj_：前缀必须都放过，否则取消 / 重试路由永远 400 */
function crsIdOf(v) { return /^crs[dnj]_[a-z0-9]{6,20}$/.test(String(v || '')) ? String(v) : ''; }
function crsBad(note) { return { code: 400, obj: { ok: false, code: 'bad_request', note: note } }; }
function crsEmit(kind, extra) {
  const v = crsLib.view(ROOT_DIR);
  const s = v.stats || {};
  bus.emit('crs-jobs', Object.assign({
    at: new Date().toISOString(), kind: kind,
    drafts: s.drafts || 0, queued: s.queued || 0, claimed: s.claimed || 0,
    submitted: s.submitted || 0, failed: s.failed || 0, cancelled: s.cancelled || 0, active: s.active || 0
  }, extra || {}));
  return v;
}
function actCrsView() {
  const v = crsLib.view(ROOT_DIR);
  v.worker = crsW.state();
  v.cfg = (config.load() || {}).crsAi || {};
  v.host = {
    cli: 'node tools/crs_jobs.js claim --limit 1 --by qoder',
    prompt: '',
    note: '写 CRS 只在宿主任务里执行；本页入队后需由宿主（合规 Qwen 模型）认领'
  };
  return v;
}
/* 建草稿：三种入口共用——回复侧（source=reply，只带结构化 crs 块）/ 缺口行（source=gap）/
 * 手填（source=manual，可带 text 让规则层抽字段）。text 只来自人手输入，不接受会话正文回传。 */
function actCrsDraft(body) {
  const b = body || {};
  if (b.form != null && (typeof b.form !== 'object' || Array.isArray(b.form))) return crsBad('form 须为对象');
  if (b.crs != null && (typeof b.crs !== 'object' || Array.isArray(b.crs))) return crsBad('crs 须为对象');
  const src = ['manual', 'reply', 'gap'].indexOf(b.source) >= 0 ? b.source : 'manual';
  const r = crsLib.createDraft(ROOT_DIR, {
    source: src,
    customerKey: b.customerKey, customerName: b.customerName,
    text: typeof b.text === 'string' ? b.text.slice(0, 4000) : '',
    crs: b.crs || null, form: b.form || null,
    sourceRef: b.sourceRef || null,
    notes: typeof b.notes === 'string' ? b.notes : ''
  });
  if (!r.ok) return { code: 200, obj: r };
  crsEmit('draft', { draftId: r.draft.id });
  return { code: 200, obj: r };
}
/* 长任务入队（P2）：kind 白名单 = JOB_EXECUTORS 键；与手动触发共用 worker 单飞兜底 */
function actJobEnqueue(body) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  if (!jobsW.enabled()) return { code: 409, obj: { ok: false, code: 'disabled', note: '长任务队列已关停（OW_JOBS=off 或 config jobs.mode=off）', worker: jobsW.state() } };
  const kind = String(b.kind || '');
  if (!Object.prototype.hasOwnProperty.call(JOB_EXECUTORS, kind)) {
    return { code: 400, obj: { ok: false, note: '未知任务类型：' + kind.slice(0, 60) } };
  }
  let by = 'ui';
  try { const o = userspace.readOwner(ROOT_DIR) || {}; by = String(o.name || o.owner || 'ui').slice(0, 40); } catch (e) { /* 取不到就用 ui */ }
  const r = jobsStore.enqueue({ kind: kind, resources: b.resources, priority: b.priority, ref: b.ref, by: by });
  if (!r.ok) return { code: 400, obj: r };
  return { code: 200, obj: Object.assign({ ok: true }, r) };
}

function actCrsUpdate(body) {
  const id = crsIdOf((body || {}).id);
  if (!id || id.indexOf('crsd_') !== 0) return crsBad('缺少草稿 id');
  const b = body || {};
  if (b.form != null && (typeof b.form !== 'object' || Array.isArray(b.form))) return crsBad('form 须为对象');
  const r = crsLib.updateDraft(id, { form: b.form || null, notes: b.notes }, { by: 'ui' });
  if (!r.ok) return { code: r.code === 'not_found' ? 404 : 200, obj: r };
  crsEmit('draft', { draftId: id });
  return { code: 200, obj: r };
}
function actCrsDelete(body) {
  const id = crsIdOf((body || {}).id);
  if (!id || id.indexOf('crsd_') !== 0) return crsBad('缺少草稿 id');
  const r = crsLib.deleteDraft(id, { by: 'ui' });
  if (!r.ok) return { code: r.code === 'not_found' ? 404 : 200, obj: r };
  crsEmit('draft', { draftId: id, deleted: true });
  return { code: 200, obj: r };
}
/* 入队 = 人工确认的唯一落点：confirm 必须是字面 true；确认人取本机用户名（userspace），
 * 记进 job.confirmedBy。入队后往消息中心放一条提醒（kind=reminder），让「待执行」不靠页面常开。 */
/* CRS 状态迁移记账：只记 jobId/draftId 与事件名，草稿正文/客户名不进账本 */
function crsLedger(evt, jobId, extra) {
  try {
    ledgerSvc.append(Object.assign({
      id: 'crs-' + String(jobId || 'x') + '-' + evt,
      source: 'crs', thread: String(jobId || ''), trigger: evt,
      gate: { pass: true, reason: 'confirmed', level: 'rule' },
      decision: evt === 'cancel' ? 'ignore' : 'accept'
    }, extra || {}));
  } catch (e) { /* 账本是旁路，失败不影响主流程 */ }
}
function actCrsQueue(body) {
  const id = crsIdOf((body || {}).id);
  if (!id || id.indexOf('crsd_') !== 0) return crsBad('缺少草稿 id');
  if ((body || {}).confirm !== true) return crsBad('入队需要人工确认（confirm:true）');
  let by = 'ui';
  try { const o = userspace.readOwner(ROOT_DIR) || {}; by = String(o.name || o.owner || 'ui').slice(0, 40); } catch (e) { /* 取不到就用 ui */ }
  const r = crsLib.queueDraft(id, { confirm: true, by: by });
  if (!r.ok) return { code: 200, obj: r };
  const f = (r.job && r.job.form) || {};
  try {
    notify.enqueue(ROOT_DIR, {
      id: 'crs-job-' + r.job.id,
      kind: 'reminder',
      title: '报备任务待执行 · ' + String(f.customerName || f.customerKey || '客户').slice(0, 40) + ' / ' + String(f.model || '').slice(0, 30),
      summary: '已人工确认入队；由宿主按 crs 自动报备提示词认领执行（validate → 建单 → 提交）',
      source: 'CRS 报备',
      at: new Date().toISOString()
    });
  } catch (e) { /* 提醒是旁路，失败不影响入队 */ }
  crsEmit('queue', { jobId: r.job.id });
  crsLedger('queue', r.job.id, { ref: { draftId: id } });
  return { code: 200, obj: r };
}
function actCrsCancel(body) {
  const id = crsIdOf((body || {}).id);
  if (!id || id.indexOf('crsj_') !== 0) return crsBad('缺少任务 id');
  const r = crsLib.cancel(id, { by: 'ui', note: '页面取消' });
  if (!r.ok) return { code: 200, obj: r };
  crsEmit('cancel', { jobId: id });
  crsLedger('cancel', id);
  return { code: 200, obj: r };
}
function actCrsRetry(body) {
  const id = crsIdOf((body || {}).id);
  if (!id || id.indexOf('crsj_') !== 0) return crsBad('缺少任务 id');
  const r = crsLib.retry(id, { by: 'ui' });
  if (!r.ok) return { code: 200, obj: r };
  crsEmit('retry', { jobId: id });
  crsLedger('retry', id);
  return { code: 200, obj: r };
}
/* 宿主结果回写（本机宿主脚本优先走 CLI；HTTP 供同机其他执行器用）。终态幂等由 store 保证 */
function actCrsResult(body) {
  const id = crsIdOf((body || {}).id);
  if (!id || id.indexOf('crsj_') !== 0) return crsBad('缺少任务 id');
  const b = body || {};
  if (!b.result || typeof b.result !== 'object' || Array.isArray(b.result)) return crsBad('缺少 result 对象');
  const r = crsStore.writeResult(id, b.result, { by: String(b.by || 'host').slice(0, 40) });
  if (!r.ok) return { code: r.code === 'not_found' ? 404 : 200, obj: r };
  crsEmit('result', { jobId: id, submitted: !!(r.job && r.job.status === 'submitted') });
  crsLedger('result', id, { ref: { submitted: !!(r.job && r.job.status === 'submitted') } });
  return { code: 200, obj: r };
}
/* 立即扫描一轮：只建草稿，不排队；不 await 全程（读快照几毫秒，但保持与其余 worker 一致） */
function actCrsScan() {
  const st = crsW.state();
  if (!st.enabled) {
    return { code: 409, obj: { ok: false, code: 'disabled', note: '缺口扫描已关停（OW_CRS_AI=off 或 config crsAi.mode=off）', worker: st } };
  }
  if (st.running) return { code: 200, obj: { ok: false, code: 'busy', note: '上一轮扫描还在进行', worker: st } };
  crsW.runNow().then(function () {
    const w = crsW.state();
    crsEmit('scan', { manual: true, gaps: w.gaps || 0, created: w.created || 0 });
  }, function () { /* worker 内部已记 lastError */ });
  return { code: 200, obj: { ok: true, started: true, worker: st } };
}

/* ---------------- 回复工作流（2026-10-24）：分类清单 / 分类判定 / 历史归纳提案 ----------------
 * 注册表与分类行为配置在 ~/.open-workbench/reply-workflows.json（workflow.js 维护，0600），
 * 这里只做 HTTP 面。写操作不套 locked()——单次落盘毫秒级，占住 BUSY 反而拖停刷新；
 * discover / classify 是分钟级模型调用，绝不 await：立刻回 started，跑完走 SSE。
 * 与待回复同一条红线：会话线程只在内存流转，接口回包里永远只有结论（类 id / 置信度 /
 * 一句话依据），不带正文。 */
function actReplyWorkflows() {
  const st = replyWflow.state();
  /* 候选上的当前分类标签一并回：页面列表直接渲染，不必逐条再问 */
  const doc = replyIndex.load(ROOT_DIR);
  const items = (doc && doc.items) || [];
  const wfs = replyStore.wflowForFps(items.map(x => x.fp));
  const ra = (config.load() || {}).replyAi || {};
  return {
    ok: true, wfs: st.wfs, proposals: st.proposals, hits: st.hits,
    engine: st.engine, file: path.basename(String(st.file)), updatedAt: st.updatedAt,
    worker: replyW.state(), cfg: { wflow: ra.wflow || {} },
    classified: items.filter(x => wfs[x.fp]).length, total: items.length
  };
}
/* 新建 / 修改一个分类（upsert 语义：内置类只改白名单字段，id 冲突自定义类=覆写） */
function actReplyWorkflowSave(body) {
  const w = (body || {}).wf;
  if (!w || typeof w !== 'object' || Array.isArray(w)) {
    return { code: 400, obj: { ok: false, code: 'bad_request', note: '缺少 wf 对象' } };
  }
  const r = replyWflow.upsert(w);
  if (!r.ok) return { code: 400, obj: { ok: false, code: r.code, note: r.note } };
  bus.emit('reply-workflows', { at: new Date().toISOString(), wf: r.wf.id, kind: 'save' });
  return { code: 200, obj: { ok: true, wf: r.wf, state: replyWflow.state() } };
}
/* 删除：内置类（product_qa / tech_support / other）不可删——只能停用或恢复默认 */
function actReplyWorkflowDel(body) {
  const id = String((body || {}).id || '');
  const r = replyWflow.remove(id);
  if (!r.ok) return { code: r.code === 'not_found' ? 404 : 400, obj: { ok: false, code: r.code, note: r.note } };
  bus.emit('reply-workflows', { at: new Date().toISOString(), wf: id, kind: 'remove' });
  return { code: 200, obj: { ok: true, id: id, state: replyWflow.state() } };
}
/* 恢复内置默认 */
function actReplyWorkflowReset(body) {
  const id = String((body || {}).id || '');
  const r = replyWflow.resetBuiltin(id);
  if (!r.ok) return { code: r.code === 'not_found' ? 404 : 400, obj: { ok: false, code: r.code, note: r.note } };
  bus.emit('reply-workflows', { at: new Date().toISOString(), wf: id, kind: 'reset' });
  return { code: 200, obj: { ok: true, wf: r.wf, state: replyWflow.state() } };
}
/* 提案流转：accept（物化成生效分类）/ reject / 重新挂起 */
function actReplyWorkflowProposal(body) {
  const id = String((body || {}).id || '');
  const state = String((body || {}).state || '');
  const r = replyWflow.setProposal(id, state);
  if (!r.ok) return { code: r.code === 'not_found' ? 404 : 400, obj: { ok: false, code: r.code, note: r.note } };
  bus.emit('reply-workflows', { at: new Date().toISOString(), wf: id, kind: 'proposal:' + state });
  return { code: 200, obj: { ok: true, id: id, state: state, stateView: replyWflow.state() } };
}
/* 历史归纳：扫近期候选线程 → 新分类提案（pending 态，页面采纳才生效）。
 * 分钟级模型调用，不 await；单飞由 workflow.js 内部 discoverRunning 挡。 */
function actReplyWorkflowsDiscover() {
  const ra = (config.load() || {}).replyAi || {};
  const st = replyWflow.state();
  if (!st.engine.qodercli) {
    return { code: 409, obj: { ok: false, code: 'no_local_engine', note: '未检测到本机 QoderCLI；分类归纳只走本机模型，不回落云端' } };
  }
  replyWflow.discover(ROOT_DIR, {
    cfg: { maxSamples: (ra.wflow && ra.wflow.discoverMaxSamples) || undefined },
    log: m => console.log('  [' + stamp() + '] ' + m)
  }).then(function (r) {
    bus.emit('reply-workflows', {
      at: new Date().toISOString(), kind: 'discover',
      ok: !!r.ok, proposals: r.proposals ? r.proposals.length : 0,
      sampled: r.sampled || 0, note: r.note || ''
    });
  }, function () { /* discover 内部已记错误，经 then 的失败分支透传 */ });
  return { code: 200, obj: { ok: true, started: true, note: '归纳已启动：扫描近期候选线程，产出提案后推送刷新；只走本机模型' } };
}
/* 手动指定某条候选的分类（页面下拉「这条算哪类」）：落 manual 结论，覆盖模型判定 */
function actReplyClassify(body) {
  const fp = String((body || {}).fp || '').slice(0, 32);
  const wf = String((body || {}).wf || '');
  if (!/^[a-f0-9]{8,32}$/i.test(fp)) return { code: 400, obj: { ok: false, code: 'bad_request', note: '缺少候选 fp' } };
  const doc = replyIndex.load(ROOT_DIR);
  const it = ((doc && doc.items) || []).filter(x => x.fp === fp)[0];
  if (!it) return { code: 404, obj: { ok: false, code: 'not_found', note: '候选不存在或已过期' } };
  const r = replyWflow.setManual(fp, wf, { meta: { id: it.id, channel: it.channel, convId: it.convId, convName: it.convName } });
  if (!r.ok) return { code: r.code === 'not_found' ? 404 : 400, obj: { ok: false, code: r.code, note: r.note } };
  return { code: 200, obj: r };
}
/* 试跑：不落库不进缓存。样例文本走一次「规则命中 + 提示词预览」；带 sample 时再加模型一次前向。 */
async function actReplyWorkflowTest(body) {
  const text = String((body || {}).text || '').slice(0, 2000);
  if (!text.trim()) return { code: 400, obj: { ok: false, code: 'bad_request', note: '缺少样例文本' } };
  const st = replyWflow.state();
  const rule = replyWflow.ruleHit({ channel: 'wechat' }, text, st.wfs);
  const eng = replyWflow.state().engine;
  const out = { ok: true, rule: rule, engine: eng };
  if ((body || {}).withModel === true) {
    if (!eng.qodercli) {
      out.model = { ok: false, code: 'no_local_engine', note: '未检测到本机 QoderCLI；试跑只走本机模型' };
      return { code: 200, obj: out };
    }
    /* 单条试跑走同一条 classify 批量链路（chunk=1），线程=样例文本；不落库（dryRun 语义由
     * workflow.classifyRound 之外单独实现：这里直接调 ai.ask，绕开 store 写入） */
    const ai = require('./lib/ai');
    const promptsLib = require('./lib/prompts');
    const body2 = promptsLib.get('reply.classify').render({ wfs: replyWflow.wfsText(st.wfs) },
      '#1 会话：试跑样例（手动输入）\n' + String(text).slice(0, 400));
    try {
      const r = await ai.ask(body2, { engine: 'qodercli', localOnly: true, timeoutMs: 120000 });
      if (r.ok) {
        const data = ai.parseJsonText(r.text);
        const row = ((data || {}).items || [])[0] || {};
        const w = st.wfs.filter(x => x.id === String(row.wf || '') && x.enabled)[0];
        out.model = w
          ? { ok: true, wf: w.id, wfName: w.name, confidence: String(row.confidence || ''), reason: String(row.reason || '').slice(0, 120), ms: r.ms }
          : { ok: false, code: 'unparsed', note: '模型未给出清单内的分类' };
      } else {
        out.model = { ok: false, code: r.code || 'ai_error', note: r.note };
      }
    } catch (e) {
      out.model = { ok: false, code: 'ai_error', note: String((e && e.message) || e).slice(0, 120) };
    }
  }
  return { code: 200, obj: out };
}

function writeHealth(snap) {
  const o = localOwnerStamp();
  if (o) snap._owner = o;
  /* 与 prevHealth 同口径：快照写 OW_ROOT/data（测试与自定义根目录不得污染仓库 data/） */
  health.write(snap, path.join(ROOT_DIR, 'data'));
  return snap;
}
function prevHealth() { return config.readJson(path.join(ROOT_DIR, 'data', 'health.json')); }

/* ---------------- 技能 / MCP 引入（设置页「技能与 MCP」） ---------------- */
/* 只读扫描 + 已装元数据；不握手、不执行技能脚本。优先只读优先的 scope 预设 */
const READ_SCOPES = ['live', 'snapshot', 'kb', 'report', 'meta'];
function skillsView() {
  const d = skills.discover(config.load());
  const pkg = require('./lib/update').readPackage(ROOT_DIR) || {};
  const st = require('./lib/skillpack').status({ version: pkg.version || '' });
  return {
    ok: true, sources: d.sources, skills: d.skills, summary: d.summary,
    installed: st.installed, installedSummary: st.summary, dest: st.dest
  };
}
/* 按勾选引入多个技能：复用 skillpack 的幂等/改动保护/回收站语义。
 * from 只接受扫描器现场产出的目录（realpath 比对），目标目录固定，不接受客户端 dest。 */
function actSkillImport(body) {
  const cfg = config.load();
  const items = body && Array.isArray(body.items) ? body.items.slice(0, 40) : [];
  if (!items.length) return { code: 400, obj: { ok: false, note: '没有勾选任何技能' } };
  const dryRun = body.dryRun === true;
  const force = body.confirm === 'overwrite';
  const sp = require('./lib/skillpack');
  const dest = sp.defaultDest();
  const results = [];
  let okAll = true;
  for (const raw of items) {
    const name = String((raw && raw.name) || '').trim();
    const row = { name: name, action: 'skipped', reason: '' };
    if (!name) { row.reason = '缺少技能名'; okAll = false; results.push(row); continue; }
    const entries = skills.locate(cfg, name);
    if (!entries.length) { row.reason = '当前扫描结果中找不到该技能'; okAll = false; results.push(row); continue; }
    const wantRole = String((raw && raw.role) || '').trim();
    const entry = wantRole ? entries.filter(e => e.role === wantRole)[0] : entries[0];
    if (!entry) { row.reason = '指定来源不存在：' + wantRole; okAll = false; results.push(row); continue; }
    if (entry.suppressed) { row.reason = '该技能位于停用目录，拒绝引入'; okAll = false; results.push(row); continue; }
    if (raw && raw.from) {
      let want = '', real = '';
      try { want = fs.realpathSync(config.expand(String(raw.from))); } catch (e) { want = ''; }
      try { real = fs.realpathSync(entry.dir); } catch (e) { real = ''; }
      if (!want || !real || want !== real) { row.reason = '来源路径与扫描结果不符，已拒绝'; okAll = false; results.push(row); continue; }
    }
    const version = /^\d+\.\d+\.\d+$/.test(entry.version || '') ? entry.version : '0.0.0';
    try {
      const r = sp.install({ source: entry.dir, dest: dest, version: version, force: force, dryRun: dryRun });
      row.action = r.action;
      if (r.target) row.target = r.target;
      row.reason = r.reason;
      if (!r.ok) okAll = false;
    } catch (e) {
      row.action = 'blocked';
      row.reason = String((e && e.message) || e).slice(0, 200);
      okAll = false;
    }
    results.push(row);
  }
  /* 引入成功即重扫技能并入快照；失败不阻塞引入结果（已成功的项不回滚） */
  let refresh = 'skipped';
  if (!dryRun) {
    try { writeHealth(health.refreshSkills(prevHealth())); refresh = 'ok'; }
    catch (e) { refresh = 'failed'; }
  }
  return { code: 200, obj: { ok: okAll, dryRun: dryRun, results: results, refresh: refresh } };
}
function mcpSnippetText(rawKey, port) {
  const base = 'http://127.0.0.1:' + (port || PORTS[0]);
  return JSON.stringify({
    mcpServers: {
      'open-workbench': {
        type: 'http',
        url: base.replace(/\/$/, '') + '/mcp/service',
        headers: { Authorization: 'Bearer ' + (rawKey || '<YOUR_API_KEY>') }
      }
    }
  }, null, 2);
}
/* 页面内签发 key：缺省四项（snapshot/kb/meta/task）；live/report 业务面与 pack:<id> 需显式勾选；
 * 显式勾选 task 时放宽到任务面，必须 taskAck 二次确认；明文只回一次 */
function actMcpKey(body, port) {
  const keys = require('./lib/mcpserver/keys');
  const name = String((body && body.name) || '').trim();
  if (!name) return { code: 400, obj: { ok: false, note: '缺少 key 名称（便于审计追溯）' } };
  const explicit = !!(body && Array.isArray(body.scopes));
  const raw = explicit ? body.scopes.map(String) : keys.DEFAULT_SCOPES.slice();
  const scopes = raw.filter(s => keys.isScope(s));
  if (!scopes.length) return { code: 400, obj: { ok: false, note: '至少选择一个 scope' } };
  if (explicit && scopes.indexOf('task') >= 0 && body.taskAck !== true) {
    return { code: 400, obj: { ok: false, note: 'task scope 会放宽到任务面，需显式二次确认后才可签发' } };
  }
  const r = keys.add(name, { scopes: scopes, note: body.note });
  return { code: 200, obj: { ok: true, key: r.key, record: r.record, snippet: mcpSnippetText(r.key, port) } };
}
function mcpKeysView() {
  const keys = require('./lib/mcpserver/keys');
  return { ok: true, keys: keys.list(), state: keys.state(), scopes: keys.SCOPES, defaultScopes: keys.DEFAULT_SCOPES, readScopes: READ_SCOPES };
}
function actMcpKeyRevoke(body) {
  const keys = require('./lib/mcpserver/keys');
  const rec = keys.revoke(body && (body.id != null ? body.id : body.key));
  return rec ? { code: 200, obj: { ok: true, revoked: rec } }
    : { code: 404, obj: { ok: false, note: '未找到可吊销的 key' } };
}
/* 只重检部分组时，其余组沿用上一轮结果（尤其 MCP 握手结果，别因为点了「重检 CLI」就全变未知） */
async function actHealthCheck(body) {
  /* quick + skills：只重扫技能并并回上一份快照，不跑 CLI/MCP/scan（引入成功后的轻量刷新） */
  if (body && body.quick === true && body.group === 'skills') {
    const snap = writeHealth(health.refreshSkills(prevHealth()));
    return { code: 200, obj: { ok: true, checked: ['skills'], quick: true, snapshot: snap } };
  }
  const want = HEALTH_GROUPS.indexOf(body.group) >= 0 ? [body.group] : HEALTH_GROUPS.slice();
  const cfg = config.load();
  const capResults = capsView().caps;
  const capState = id => ((capResults[id] || {}).state) || 'unconfigured';
  if (want.indexOf('cookie') >= 0) {
    const r = await run(pyBin(), [path.join(ROOT, 'tools', 'fetch', 'gen_sysstatus.py')], 180000, 'sysstatus');
    if (!r.ok) return { code: 502, obj: { ok: false, note: redact('gen_sysstatus.py 失败：' + (r.err || r.note)).slice(0, 300) } };
  }
  const snap = await health.collect({
    cfg, capState, by: '本地桥 POST /health/check',
    skipMcpLive: want.indexOf('mcp') < 0
  });
  if (want.indexOf('mcp') < 0) {
    const prev = prevHealth();
    if (prev && prev.mcp && Array.isArray(prev.mcp.servers) && prev.mcp.servers.some(s => s.status && s.status !== 'unknown')) snap.mcp = prev.mcp;
  }
  if (want.indexOf('cookie') < 0) {
    const prev = prevHealth();
    if (prev && prev.cookie && (prev.cookie.platforms || []).length) snap.cookie = prev.cookie;
  }
  /* prev 段并回后按最终内容重算计数，避免 counts 停留在未握手 / 未重跑的口径 */
  health.recount(snap);
  writeHealth(snap);
  return { code: 200, obj: { ok: true, checked: want, snapshot: snap } };
}
/* 一键续期：浏览器打开「登录态过期」平台的续期入口（URL 只取自 config/platforms.json 的 https 登记，
 * 不接受请求体给的地址）→ 留出 SSO 静默续期时间 → 自动重跑 Cookie 层判活并落快照。
 * 续期动作发生在用户自己的浏览器里，桥只负责开页、等待、复检——全程不碰 Cookie。 */
async function actHealthRenew(body) {
  const prev = prevHealth();
  const plats = ((prev && prev.cookie && prev.cookie.platforms) || []);
  const reg = (config.readJson(path.join(ROOT, 'config', 'platforms.json')) || {}).platforms || [];
  const expired = plats.filter(p => p.status === 'expired').map(p => p.key);
  const want = (Array.isArray(body.keys) && body.keys.length ? body.keys.map(String) : expired);
  /* 三重合取：请求指定 ∩ 当前确属过期 ∩ 登记了 https 续期入口——不信任请求体地址，也不开阔 */
  const targets = reg.filter(p => want.indexOf(p.key) >= 0 && expired.indexOf(p.key) >= 0 && /^https:\/\//.test(p.renew || ''));
  if (!targets.length) {
    return { code: 200, obj: { ok: true, opened: [], expired: expired, still: expired, note: expired.length ? '没有可打开的续期入口（未登记 / 非 https / 不在过期清单）' : '当前没有过期平台，无需续期', snapshot: prev } };
  }
  const opened = [];
  for (const p of targets) {
    const r = await platform.openExternal(p.renew);
    opened.push({ key: p.key, name: p.name, ok: r.ok });
  }
  const waitMs = Math.min(Math.max(Number(body.waitMs) || 12000, 0), 60000);
  if (waitMs) await new Promise(resolve => setTimeout(resolve, waitMs));
  const r = await actHealthCheck({ group: 'cookie' });
  if (!r.obj || !r.obj.ok) return r;
  const still = ((r.obj.snapshot.cookie || {}).platforms || []).filter(p => p.status === 'expired');
  const okN = opened.filter(o => o.ok).length;
  return { code: 200, obj: {
    ok: true, opened: opened, expired: expired, still: still.map(p => p.key), waitMs: waitMs,
    note: '已打开 ' + okN + '/' + opened.length + ' 个续期入口，等待 ' + Math.round(waitMs / 1000) + ' 秒后复检：'
      + (still.length
        ? '仍有 ' + still.length + ' 项未恢复（' + still.map(p => p.name).join(' / ') + '）——若浏览器停在 SSO 登录页，完成登录后再点「重新检测」'
        : '全部平台登录态已恢复'),
    snapshot: r.obj.snapshot
  } };
}
/* 接入开关（health 页三类扫描）：写 config.integrations 后重跑受影响组并返回新快照。
 * cli / agent 键须在注册表内；cookie 键须是已登记平台域或扫描发现的域——不让任意 host 进配置。
 * 单键 k 与批量 ks（分组 / 全选一次提交）同口径：逐项校验，单次落盘、单次重检。 */
async function actIntegrationsToggle(body) {
  const kind = ['cli', 'agent', 'cookie'].indexOf(body.kind) >= 0 ? body.kind : '';
  if (!kind || typeof body.enabled !== 'boolean')
    return { code: 400, obj: { ok: false, note: '需要 kind（cli|agent|cookie）、k 或 ks 与 enabled 布尔值' } };
  const raw = Array.isArray(body.ks) ? body.ks : [body.k];
  const ks = Array.from(new Set(raw.map(v => String(v == null ? '' : v).trim().toLowerCase()).filter(Boolean)));
  if (!ks.length || ks.length > 100)
    return { code: 400, obj: { ok: false, note: '需要 1-100 个接入键（k 或 ks）' } };
  if (ks.some(k => !/^[\w][\w.-]{0,63}$/.test(k)))
    return { code: 400, obj: { ok: false, note: '接入键含非法字符：' + ks.filter(k => !/^[\w][\w.-]{0,63}$/.test(k)).join(', ') } };
  if (kind === 'cli' && !ks.every(k => MODEL.cliScanSet().some(s => s.k === k)))
    return { code: 400, obj: { ok: false, note: '未登记的 CLI：' + ks.filter(k => !MODEL.cliScanSet().some(s => s.k === k)).join(', ') } };
  if (kind === 'agent' && !ks.every(k => MODEL.agentApps().some(a => a.k === k)))
    return { code: 400, obj: { ok: false, note: '未登记的 Agent：' + ks.filter(k => !MODEL.agentApps().some(a => a.k === k)).join(', ') } };
  if (kind === 'cookie') {
    const reg = (((config.readJson(path.join(ROOT, 'config', 'platforms.json')) || {}).platforms) || [])
      .map(p => String(p.domain || '').toLowerCase());
    const found = (((prevHealth() || {}).cookie || {}).scan || {}).domains || [];
    const bad = ks.filter(k => reg.indexOf(k) < 0 && !found.some(d => d.host === k));
    if (bad.length) return { code: 400, obj: { ok: false, note: '不在已登记平台或扫描发现清单里的域：' + bad.join(', ') } };
  }
  const map = {};
  ks.forEach(k => { map[k] = body.enabled; });
  config.save({ integrations: { [kind]: map } });
  /* cookie 开关要重跑 Python 判活；cli / agents 走 collect（其余组沿上一轮快照） */
  const r = await actHealthCheck({ group: kind === 'agent' ? 'agents' : kind });
  if (!r.obj || !r.obj.ok) return r;
  const toggled = { kind: kind, ks: ks, enabled: body.enabled };
  if (ks.length === 1) toggled.k = ks[0];
  return { code: 200, obj: Object.assign({}, r.obj, { toggled: toggled }) };
}
/* 同名 CLI 多安装手动切换（health 页接入管理）：写 config.bins[k] 后重跑 CLI 组并回传新快照。
 * bin 必须等于本机现场解析出的候选之一；bin 为空串＝恢复自动（清覆盖，仍按默认与 PATH 解析）。 */
async function actCliSwitch(body) {
  const k = String(body.k || '').trim().toLowerCase();
  const bin0 = typeof body.bin === 'string' ? body.bin.trim() : null;
  if (!/^[\w][\w.-]{0,29}$/.test(k)) return { code: 400, obj: { ok: false, note: '需要 k（CLI 注册键）' } };
  const spec = MODEL.cliScanSet().filter(s => s.k === k)[0];
  if (!spec) return { code: 400, obj: { ok: false, note: '未登记的 CLI：' + k } };
  if (bin0 == null || /[\0\n\r]/.test(bin0) || bin0.length > 500)
    return { code: 400, obj: { ok: false, note: '需要 bin（绝对路径，或空串恢复自动）' } };
  let bin = bin0;
  if (bin) {
    if (bin.charAt(0) !== '/') return { code: 400, obj: { ok: false, note: 'bin 必须是绝对路径：' + bin } };
    const real = fp => { try { return fs.realpathSync(fp); } catch (e) { return fp; } };
    const cands = scan.candidates(spec, config.load());
    const hit = cands.filter(c => real(c.bin) === real(bin))[0];
    if (!hit) return { code: 400, obj: { ok: false, note: 'bin 不在本机扫描候选内：' + bin } };
    bin = hit.bin;
  }
  config.save({ bins: { [k]: bin } });
  const r = await actHealthCheck({ group: 'cli' });
  if (!r.obj || !r.obj.ok) return r;
  return { code: 200, obj: Object.assign({}, r.obj, { switched: { k: k, bin: bin || null } }) };
}

/* 单个 / 全量 MCP 握手：结果并进现有快照的 mcp.servers，不重跑 CLI 与 Cookie */
async function actMcpCheck(body) {
  const cfg = config.load();
  const name = typeof body.name === 'string' ? body.name.slice(0, 80) : '';
  const all = body.all === true;
  if (!name && !all) return { code: 400, obj: { ok: false, note: '需要 name（单个连接器）或 all:true（全量）' } };
  const disc = mcp.discover(cfg);
  const results = name
    ? [await mcp.handshake(name, { cfg, discover: disc, timeoutMs: Number(body.timeoutMs) || 30000 })]
    : (await mcp.checkAll({ cfg, discover: disc, all: true, concurrency: (cfg.mcp || {}).concurrency || 4, timeoutMs: Number(body.timeoutMs) || 30000, budgetMs: 300000 })).results;
  if (name && results[0] && results[0].ok === false) return { code: 404, obj: { ok: false, note: results[0].note } };
  const snap = Object.assign({ generatedAt: health.nowStamp(), groups: MODEL.healthGroups(), cli: [], cookie: { status: 'unknown', platforms: [] } }, prevHealth() || {});
  snap.mcp = health.mergeMcp(Object.assign({}, disc, { results: (snap.mcp && snap.mcp.results ? snap.mcp.results.filter(r => !results.some(n => n.name === r.name)) : []).concat(results), live: 'on-demand', checkedAt: health.nowStamp() }));
  snap.generatedAt = health.nowStamp();
  snap.generatedBy = '本地桥 POST /mcp/check';
  writeHealth(snap);
  return { code: 200, obj: { ok: true, results, snapshot: snap } };
}
/* 接入 / 启停 / 移除：写宿主或工作台配置（写前备份，只动 mcpServers 一个键）。
 * op=copy 时定义在后端从 fromRole 原样搬运，凭据不经页面往返。 */
const MCP_OPS = ['set', 'copy', 'disable', 'enable'];
function actMcpWrite(body, op) {
  const role = String(body.role || '');
  const name = String(body.name || '');
  if (!role || !name) return { code: 400, obj: { ok: false, note: '需要 role 与 name' } };
  /* 写宿主配置会影响 Qoder 本身，必须页面二次确认（confirm 等于连接器名） */
  if (role === 'host' && body.confirm !== name) return { code: 400, obj: { ok: false, note: '写宿主配置需二次确认：confirm 必须等于连接器名' } };
  const r = mcp.writeServer(role, name, op, op === 'copy' ? { fromRole: String(body.fromRole || '') } : (body.def || body));
  if (!r.ok) return { code: 400, obj: Object.assign({ ok: false }, r) };
  const snap = prevHealth();
  if (snap) {
    const disc = mcp.discover(config.load());
    snap.mcp = health.mergeMcp(Object.assign({}, disc, { results: (snap.mcp || {}).results || [], live: (snap.mcp || {}).live || 'none', checkedAt: health.nowStamp() }));
    snap.generatedAt = health.nowStamp();
    writeHealth(snap);
  }
  return { code: 200, obj: Object.assign({ ok: true }, r, { snapshot: snap || null }) };
}

/* 本地视频案例流（案例库视频区）：
 * GET|HEAD /media/video/<token>——<video> 元素与顶层导航都带不了自定义头，必须排在 X-Open-Workbench 检查之前。
 * token 是 sha1(挂载名/相对路径) 前 12 位 hex（scripts/lib/videomount.js 与 cases_fetch 同口径），URL 不含真实路径与客户名。
 * 护栏：allowedReq 回环在先 + cross-site Sec-Fetch-Site 拒（防外站 <video> 内嵌取流）+ token 反查 +
 * realpath 双层越界检查 + 扩展名白名单；Range 恒 206 流式（seek 必需），416 处理不可满足区间。 */
function serveVideo(req, res, ctx) {
  /* <video> 请求不带 Origin / Referer，file:// 主页面的媒体请求在 Chrome 里就是
   * Sec-Fetch-Site: cross-site（file 属不透明源）——不能按 cross-site 一刀切，否则双击打开的
   * 工作台全不能播。真正的门是不可枚举 token（12 位 hex，快照不让跨站脚本读）：
   * 这里只挡带外站 Origin 的跨站请求（fetch/CORS 形态），媒体标签形态交给 token 兜底。 */
  const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  const org = String(req.headers.origin || '').toLowerCase();
  if (fetchSite === 'cross-site' && org && org !== 'null')
    return sendJson(req, res, 403, { ok: false, note: '跨站媒体加载被拒绝' });
  const token = String(ctx.url).slice('/media/video/'.length).split('?')[0];
  /* 两处挂载各自算 token：案例库 tools/cases.json，AI×工业软件 tools/industry.json；
   * 前者命中即走，未命中再试后者，URL 里始终只有 token。 */
  let r = videomount.resolve(ROOT_DIR, token);
  if (!r.ok) {
    const ind = config.readJson(path.join(ROOT_DIR, 'tools', 'industry.json'));
    if (ind && ind.videos) r = videomount.resolve(ROOT_DIR, token, ind.videos);
  }
  if (!r.ok) return sendJson(req, res, r.code, { ok: false, note: r.note });
  const rng = videomount.parseRange(req.headers.range, r.size);
  if (rng === 'unsat') {
    res.writeHead(416, { 'Content-Range': 'bytes */' + r.size, 'Accept-Ranges': 'bytes' });
    return res.end();
  }
  const head = {
    'Content-Type': r.type,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff'
  };
  if (rng) {
    head['Content-Range'] = 'bytes ' + rng.start + '-' + rng.end + '/' + r.size;
    head['Content-Length'] = rng.end - rng.start + 1;
    res.writeHead(206, head);
  } else {
    head['Content-Length'] = r.size;
    res.writeHead(200, head);
  }
  if (ctx.m === 'HEAD') return res.end();
  const st = fs.createReadStream(r.abs, rng ? { start: rng.start, end: rng.end } : {});
  st.on('error', () => { try { res.destroy(); } catch (e) { /* 已断 */ } });
  /* 关模态 / 拖进度条会中止请求：主动销毁读流，别把几 GB 的视频文件描述符和缓冲挂到 GC */
  res.on('close', () => { try { st.destroy(); } catch (e) { /* 已收尾 */ } });
  return st.pipe(res);
}

/* 视频封面（刷新期 ffmpeg 抽帧产物 data/video-covers/<token>.jpg）：<img> 带不了自定义头，
 * 与 /media/video 同列在自定义头检查之前。护栏：token 12 位 hex 白名单 + 固定 .jpg 后缀（拼不出
 * 目录穿越）+ 只读本机封面目录；封面与视频同敏感度，演示模式由页面侧不渲染。 */
function serveCover(req, res, ctx) {
  const m = /^\/media\/cover\/([0-9a-f]{12})\.jpg$/.exec(String(ctx.url || '').split('?')[0]);
  if (!m) return sendJson(req, res, 404, { ok: false, note: '封面不存在' });
  const abs = path.join(ROOT_DIR, 'data', videomount.COVER_DIRNAME, m[1] + '.jpg');
  let st;
  try { st = fs.statSync(abs); } catch (e) { return sendJson(req, res, 404, { ok: false, note: '封面不存在（重跑刷新可补）' }); }
  if (!st.isFile() || !st.size) return sendJson(req, res, 404, { ok: false, note: '封面不存在' });
  res.writeHead(200, {
    'Content-Type': 'image/jpeg', 'Content-Length': st.size,
    'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff'
  });
  if (ctx.m === 'HEAD') return res.end();
  const s = fs.createReadStream(abs);
  s.on('error', () => { try { res.destroy(); } catch (e) { /* 已断 */ } });
  return s.pipe(res);
}

/* 会话产物只读预览（AI×工业软件 / 千问办公 · 素材）：GET|HEAD /artifact/<token>[?dl=1]
 * token 由 industry_fetch / qwc_fetch 生成（sha1(realpath) 前 12 位），真身路径只在本机索引
 * data/artifacts.index.json、data/qwc.index.json 与 data/lingyun.index.json；各份索引整份重写、互不覆盖，这里按序反查。
 * 与视频同口径：<iframe>/<img>/<video>/<a> 带不了自定义头，必须排在 X-Open-Workbench 检查之前。
 * 护栏：回环 + 外站 Origin 拒 + token 白名单格式 + 索引反查 + realpath + 扩展名白名单 + 体积上限；
 * HTML/SVG 额外加 CSP sandbox（沙箱页是不透明源，拿不到桥的 API 与 cookie）。 */
const ART_TYPES = {
  '.md': 'text/markdown; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4', '.m4v': 'video/x-m4v', '.mov': 'video/quicktime', '.webm': 'video/webm',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
};
const ART_LIMIT = 64 * 1024 * 1024;
const ART_INDEX_FILES = ['artifacts.index.json', 'qwc.index.json', 'lingyun.index.json'];
function artLookup(token) {
  for (const f of ART_INDEX_FILES) {
    const idx = config.readJson(path.join(ROOT_DIR, 'data', f));
    const item = idx && idx.items && idx.items[token];
    if (item && item.path) return item;
  }
  return null;
}
function serveArtifact(req, res, ctx) {
  const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  const org = String(req.headers.origin || '').toLowerCase();
  if (fetchSite === 'cross-site' && org && org !== 'null')
    return sendJson(req, res, 403, { ok: false, note: '跨站产物加载被拒绝' });
  const token = String(ctx.url).slice('/artifact/'.length).split('?')[0];
  if (!/^[0-9a-f]{12}$/.test(token)) return sendJson(req, res, 404, { ok: false, note: '产物不存在' });
  const item = artLookup(token);
  if (!item) return sendJson(req, res, 404, { ok: false, note: '产物不存在（重跑刷新可校正）' });
  let real, st;
  try { real = fs.realpathSync(String(item.path)); st = fs.statSync(real); } catch (e) {
    return sendJson(req, res, 404, { ok: false, note: '产物已移动或删除（重跑刷新可校正）' });
  }
  const ext = path.extname(real).toLowerCase();
  const type = ART_TYPES[ext];
  if (!st.isFile() || !type || st.size > ART_LIMIT) return sendJson(req, res, 404, { ok: false, note: '该文件不支持预览' });
  const rng = videomount.parseRange(req.headers.range, st.size);
  if (rng === 'unsat') {
    res.writeHead(416, { 'Content-Range': 'bytes */' + st.size, 'Accept-Ranges': 'bytes' });
    return res.end();
  }
  const head = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Access-Control-Allow-Origin': '*',
    'Cross-Origin-Resource-Policy': 'cross-origin'
  };
  /* 产物 HTML/SVG 里的脚本只能在沙箱里跑：不给 allow-same-origin，就碰不到桥的写接口 */
  if (ext === '.html' || ext === '.htm' || ext === '.svg') head['Content-Security-Policy'] = 'sandbox allow-scripts allow-popups allow-forms';
  const dl = /(?:^|[?&])dl=1(?:&|$)/.test(String(ctx.search || ''));
  if (dl) head['Content-Disposition'] = "attachment; filename*=UTF-8''" + encodeURIComponent(item.name || path.basename(real));
  if (rng) {
    head['Content-Range'] = 'bytes ' + rng.start + '-' + rng.end + '/' + st.size;
    head['Content-Length'] = rng.end - rng.start + 1;
    res.writeHead(206, head);
  } else {
    head['Content-Length'] = st.size;
    res.writeHead(200, head);
  }
  if (ctx.m === 'HEAD') return res.end();
  const stream = fs.createReadStream(real, rng ? { start: rng.start, end: rng.end } : {});
  stream.on('error', () => { try { res.destroy(); } catch (e) { /* 已断 */ } });
  res.on('close', () => { try { stream.destroy(); } catch (e) { /* 已收尾 */ } });
  return stream.pipe(res);
}

async function handle(req, res) {
  const u = new URL(req.url || '/', 'http://127.0.0.1');
  const url = u.pathname, m = req.method;
  if (!allowedReq(req)) return sendJson(req, res, 403, { ok: false, note: '仅接受本机回环请求' });
  if (m === 'OPTIONS') return sendJson(req, res, 204, {});

  /* SSE 事件流（T2.2）：EventSource 无法携带自定义头，/events 豁免 X-Open-Workbench 检查；
   * Host/Origin 回环检查（allowedReq）仍在此前生效。恒只读：仅推送状态与新事件通知。 */
  if (m === 'GET' && url === '/events') {
    const detach = bus.sse(res, {
      headers: corsHeaders(req),
      hello: { ok: true, now: new Date().toISOString(), host: evhost.state(), consumer: consumer.state(), today: todayScan.state(), taskAi: taskAi.state(), dttask: dttask.state(), wechat: wxSync.state(), crs: crsW.state() }
    });
    res.on('close', detach);
    return undefined;
  }

  /* MCP 服务：对 X-Open-Workbench 头豁免（外部智能体的命令行客户端带 Authorization: Bearer API KEY，
   * 不是浏览器自定义头）——主门换成 key 鉴权（401 / scope 403 / 限流 429 / 无 key 404 隐藏）；
   * allowedReq 回环与 Host/Origin 检查仍在此前生效。GET 不支持（无 SSE，405 + Allow）。
   * 兜底 catch：route 内异常兜 500，绝不让请求悬空（无响应挂住客户端）。 */
  if (url === '/mcp/service') {
    return mcpsvc.route(req, res, { m, u }).catch(() => { try { res.writeHead(500); res.end(); } catch (e) { /* 已收尾 */ } });
  }

  if (m === 'GET' && url === '/health') {
    const a = profile.activeGet();
    return sendJson(req, res, 200, {
      ok: true, service: 'open-workbench-bridge', version: BRIDGE_VERSION, rootHash: site.rootHash(ROOT_DIR),
      pid: process.pid, startedAt: START_AT, port: PORTS[portIdx],
      busy: BUSY, root: path.basename(ROOT_DIR), actions: ACTIONS, auth: !!a,
      mcpService: mcpsvc.state(),
      proxies: WAKE_PROXIES ? WAKE_PROXIES.list : []
    });
  }
  /* 静态托管（桥 2.0 · T0.2）：浏览器顶层导航带不了自定义头，必须在 X-Open-Workbench 检查之前；
   * 护栏全在 scripts/lib/statics.js（扩展名白名单 / 相对段隐藏段拒绝 / 双层越界检查 / OW_HOME 拒绝）。
   * miss 且带头 = API 请求继续往下走 API 分发；miss 且无头 = 静态导航直接 404。 */
  if (m === 'GET' || m === 'HEAD') {
    /* 外置插件包：页面走根级 /<id>.html，资源走 /plugin-asset/<id>/...；
     * 只服务已安装且启用的包，护栏见 scripts/lib/plugins.resolvePage / resolveAsset */
    const pluginHome = config.paths().home;
    /* 插件只读数据面（Extension API v1）：只认清单 data[] 声明的数据集；
     * 与页面资源一样在自定义头检查之前（<script>/fetch 可能带不了头），护栏见 plugins.resolveData */
    if (url.indexOf('/plugin-data/') === 0) {
      const d = pluginLib.resolveData(url, { home: pluginHome });
      if (!d.ok) return sendJson(req, res, d.code || 404, { ok: false, note: d.note });
      return sendFile(req, res, m, d.abs, d.type, d.size);
    }
    if (url.indexOf('/plugin-asset/') === 0) {
      const a = pluginLib.resolveAsset(url, { home: pluginHome });
      if (!a.ok) return sendJson(req, res, a.code || 404, { ok: false, note: a.note });
      return sendFile(req, res, m, a.abs, a.type, a.size);
    }
    const pp = pluginLib.resolvePage(url, { home: pluginHome });
    if (pp) return sendFile(req, res, m, pp.abs, pp.type, pp.size);
    /* 本地视频案例流：同在自定义头检查之前（<video> 带不了头），护栏见 serveVideo */
    if (url.indexOf('/media/video/') === 0) return serveVideo(req, res, { m, url });
    if (url.indexOf('/media/cover/') === 0) return serveCover(req, res, { m, url });
    /* 会话产物预览/下载：<iframe>/<img>/<a> 同样带不了头，护栏见 serveArtifact */
    if (url.indexOf('/artifact/') === 0) return serveArtifact(req, res, { m, url, search: u.search });
    /* 方案工坊架构图：iframe 带不了 X-Open-Workbench；只认运行记录里已登记的 architecture.html */
    if (url.indexOf('/presales/artifact/') === 0) return presalesSvc.serveArtifact(req, res, { m, url, search: u.search }, ROOT_DIR);
    let rootReal = null;
    try { rootReal = fs.realpathSync(ROOT_DIR); } catch (e) { /* ROOT 必在 */ }
    const hit = statics.lookup(ROOT_DIR, url, { denyPrefixes: [config.paths().home], rootReal });
    if (hit.ok) {
      /* 快照外窃守卫：外站 <script src="http://127.0.0.1:8765/data/okr.js"> 走 no-cors——不带 Origin、
       * 不受 CORS 拦截，能把 __OKR__ 等快照常量读进外站 window（静态层又在 X-Open-Workbench 检查之前）。
       * script 目标 + Sec-Fetch-Site: cross-site 即拒；本站页面同源加载（same-origin）、地址栏直达（none）、
       * curl/工具（不发送 Sec-Fetch 头）均不受影响。fetch/XHR（dest: empty）无 CORS 头本就读不走，无需拦。 */
      const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
      const fetchDest = String(req.headers['sec-fetch-dest'] || '').toLowerCase();
      if (fetchSite === 'cross-site' && fetchDest === 'script') {
        return sendJson(req, res, 403, { ok: false, note: '跨站脚本加载被拒绝' });
      }
      res.writeHead(200, {
        'Content-Type': hit.type,
        'Content-Length': hit.size,
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff'
      });
      if (m === 'HEAD') return res.end();
      const stream = fs.createReadStream(hit.abs);
      stream.on('error', () => { try { res.destroy(); } catch (e) { /* 已断 */ } });
      return stream.pipe(res);
    }
    if (req.headers['x-open-workbench'] !== '1' && hit.shape === 'static') {
      /* 策略拒绝如实 403（白名单/越界/隐藏段），缺失如实 404——桥仅本机回环，诚实优先于探测混淆 */
      return sendJson(req, res, hit.code, { ok: false, note: hit.note });
    }
    /* shape='api'（无白名单扩展名）继续走原分发：无头 API 请求仍由下方 X-Open-Workbench 检查拦 403 */
  }
  /* 自定义头：简单请求（表单 / no-cors）带不上，浏览器必须先预检，而预检只对回环 Origin 放行 */
  if (req.headers['x-open-workbench'] !== '1') return sendJson(req, res, 403, { ok: false, note: '缺少 X-Open-Workbench 请求头' });

  /* 附件上传是原始字节流：不能走 JSON readBody（256KB 上限），由 ask 服务自己限流/落盘 */
  if (m === 'POST' && url === '/ask/upload') {
    return askSvc.upload(req, res, {
      name: u.searchParams.get('name') || '',
      redact,
      send: (code, obj) => sendJson(req, res, code, obj)
    });
  }
  /* 小橙语音 ASR 同理：录音原始字节（≤4MB），在 JSON 解析前分流给语音通道 */
  if (m === 'POST' && url === '/pet/voice/asr') {
    petSvc.voiceAsrUpload(req, u, (code, obj) => sendJson(req, res, code, obj));
    return;
  }
  /* 品牌 Logo 上传：原始图片字节（≤2MB），校验魔数后经 ossutil 上传用户配置桶；未配置返回 503，不写 config，URL 回填后显式保存 */
  if (m === 'POST' && url === '/brand/logo') {
    const ossBin = (config.load().bins || {}).ossutil || 'ossutil';
    return brandlogo.upload(req, res, {
      root: ROOT_DIR,
      bin: config.expand(ossBin),
      send: (code, obj) => sendJson(req, res, code, obj)
    });
  }

  let body = {};
  if (m === 'POST' || m === 'PUT' || m === 'PATCH' || m === 'DELETE') {
    /* 问题反馈可带截图（base64），单独放宽体积上限；其余接口维持 256KB */
    const fbLimit = (m === 'POST' && url === '/feedback') ? FEEDBACK_BODY_LIMIT : undefined;
    try { body = await readBody(req, fbLimit); } catch (e) { return sendJson(req, res, e.message.includes('超限') ? 413 : 400, { ok: false, note: '请求体不合法：' + e.message }); }
  }
  /* 问答流式通道：SSE 长响应，不能走 sendJson，交 ask 服务自己写帧（断开即中止并杀 QoderCLI 子进程） */
  if (m === 'POST' && url === '/ask/stream') {
    return askSvc.stream(req, res, { body, redact, headers: corsHeaders(req) });
  }
  const key = m + ' ' + url;
  if (await askSvc.handle({ m, url, u, body, redact, send: (code, obj) => sendJson(req, res, code, obj) })) return;
  if (await petSvc.handle({ m, url, u, body, redact, send: (code, obj) => sendJson(req, res, code, obj) })) return;
  if (await kb.handle({ m, url, u, body, redact, root: ROOT_DIR, onSaved: rematerializeCaps, send: (code, obj) => sendJson(req, res, code, obj) })) return;
  if (await report.handle({ m, url, u, body, redact, send: (code, obj) => sendJson(req, res, code, obj) })) return;
  if (await notify.handle({ m, url, u, body, redact, send: (code, obj) => sendJson(req, res, code, obj) })) return;
  /* Waker 微信接入：绑定/会话清单/草稿/发送/接管 */
  if (await wakerSvc.handle({ m, url, u, body, redact, send: (code, obj) => sendJson(req, res, code, obj) })) return;
  /* 微信本机资源与密钥向导：/wechat/locate、/wechat/keys/*、/wechat/send/* */
  if (await wechatSvc.handle({ m, url, u, body, redact, send: (code, obj) => sendJson(req, res, code, obj) })) return;
  /* 分身配置与审计按 owner / 值班人收口；未登录的本机回环请求沿用桥的本地信任模型 */
  const twinActor = (function () { const a = profile.activeProfile(); return a && a.empId ? String(a.empId) : ''; })();
  if (await twinSvc.handle({ m, url, u, body, redact, root: ROOT_DIR, actor: twinActor, headers: req.headers, send: (code, obj) => sendJson(req, res, code, obj) })) return;
  if (await presalesSvc.handle({ m, url, u, body, redact, send: (code, obj) => sendJson(req, res, code, obj) })) return;
  /* 只读运维路由组（指标 / 健康快照 / 日志审计）已拆到 scripts/lib/routes/ops.js；
   * 依赖用 getter 注入，运行期状态（端口、LOGAUDIT、队列）实时读取。 */
  if (!opsRoutes) {
    opsRoutes = opsRoutesLib.create({
      version: BRIDGE_VERSION, startedAt: START_AT, pid: process.pid,
      now: () => Date.now(),
      busy: () => !!BUSY, port: () => PORTS[portIdx], auth: () => !!profile.activeGet(),
      actions: ACTIONS.length, hasHealthSnapshot: () => !!prevHealth(),
      staleReport: () => staleSup.report(), jobsState: () => jobsW.state(),
      healthSnapshot: prevHealth, healthGroups: () => MODEL.healthGroups(),
      cliChecks: () => MODEL.cliChecks(), owner: () => userspace.readOwner(ROOT_DIR),
      logauditState: () => (LOGAUDIT ? LOGAUDIT.state() : null),
      logauditView: logaudit.view,
      collections: o => collectionsLib.list({ root: ROOT_DIR, home: config.paths().home, kind: (o && o.kind) || undefined, present: !!(o && o.present) }),
      home: () => config.paths().home, root: ROOT_DIR
    });
  }
  if (opsRoutes.handle({ m, url, u, send: (code, obj) => sendJson(req, res, code, obj) })) return;
  switch (key) {
    case 'POST /report/save': return locked(req, res, 'report-save', () => report.act('save', body));
    case 'POST /report/draft': return locked(req, res, 'report-draft', () => report.act('draft', body));
    case 'POST /report/send': return locked(req, res, 'report-send', () => report.act('send', body));
    case 'POST /report/weekly-save': return locked(req, res, 'report-weekly-save', () => report.act('weekly-save', body));
    case 'POST /report/weekly-send': return locked(req, res, 'report-weekly-send', () => report.act('weekly-send', body));
    case 'POST /report/ppl-ai': return locked(req, res, 'report-ppl-ai', () => report.act('ppl-ai', body));
    case 'POST /report/ppl-refresh': return locked(req, res, 'report-ppl-refresh', () => report.act('ppl-refresh', body));
    case 'POST /notify/read': { const o = notify.markRead(ROOT_DIR, body); return sendJson(req, res, o.code, o.obj); }
    case 'POST /notify/test': return locked(req, res, 'notify-test', () => notify.actTest({ root: ROOT_DIR, bus: bus }));
    case 'POST /okr-ai': return locked(req, res, 'okr-ai', async () => refreshOut(await actOkAi()));
    case 'POST /refresh-okr': {
      const v = capsView();
      if (groupCapState('okr', v.caps) !== 'ok')
        return sendJson(req, res, 409, { ok: false, code: groupCapState('okr', v.caps), missing: capMissing('okr', v.caps), note: 'okr 能力未就绪，已拒绝刷新' });
      return locked(req, res, 'refresh-okr', async () => refreshOut(await actRefresh('okr')));
    }
    case 'POST /refresh': {
      const g = body.group ? String(body.group) : '';
      let allGroups = config.GROUPS;
      try { allGroups = config.GROUPS.concat(pluginLib.groupIds({}).filter(x => config.GROUPS.indexOf(x) < 0)); } catch (e) { /* 插件目录不可读按核心组 */ }
      if (g && allGroups.indexOf(g) < 0) return sendJson(req, res, 400, { ok: false, note: '未知刷新组：' + g.slice(0, 20) });
      if (g && g !== 'data') {
        const v = capsView();
        const cs = groupCapState(g, v.caps);
        if (cs !== 'ok')
          return sendJson(req, res, 409, { ok: false, code: cs, group: g, missing: capMissing(g, v.caps), note: '「' + g + '」组能力未就绪，已拒绝刷新' });
      }
      return locked(req, res, 'refresh' + (g ? ':' + g : ''), async () => refreshOut(await actRefresh(g)));
    }
    case 'POST /sync-dry': return locked(req, res, 'sync-dry', () => actSyncDry(body));
    case 'POST /sync-confirm': return locked(req, res, 'sync-confirm', () => actSyncConfirm(body));
    case 'POST /okr-progress': return locked(req, res, 'okr-progress', () => actOkrProgress(body));

    case 'GET /pet/list': return sendJson(req, res, 200, { ok: true, pets: pets.list() });
    case 'GET /pet/sheet': {
      const p = pets.sheet(u.searchParams.get('slug'));
      if (!p) return sendJson(req, res, 404, { ok: false, note: '宠物包不存在或格式不符' });
      res.writeHead(200, Object.assign({}, corsHeaders(req), {
        'Content-Type': p.type, 'Content-Length': p.size,
        'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff'
      }));
      const st = fs.createReadStream(p.abs);
      st.on('error', () => { try { res.destroy(); } catch (e) { /* 已断 */ } });
      return st.pipe(res);
    }

    case 'GET /auth/status': return sendJson(req, res, 200, statusView());
    case 'GET /auth/detect': {
      let want = '';
      try { want = new URL(req.url, 'http://127.0.0.1').searchParams.get('browser') || ''; } catch (e) { /* 用默认 */ }
      const j = await oaDetect(want);
      return sendJson(req, res, 200, j);
    }
    case 'POST /auth/login': return locked(req, res, 'login', () => actLogin(body));
    case 'POST /auth/logout': return locked(req, res, 'logout', async () => actLogout(body));
    /* 工作台专用浏览器：独立数据目录 + 调试端口；免系统权限读 OA 登录态 */
    case 'GET /browser/status': return sendJson(req, res, 200, await cdpView());
    case 'POST /browser/open': return locked(req, res, 'browser-open', async () => {
      const o = cdpOpts();
      const url = httpUrl(body.url) || httpUrl(o.oaUrl) || o.oaUrl;
      try {
        const r = await cdp.ensure({ port: o.port, userDataDir: o.userDataDir, chromePath: o.chromePath, url });
        return sendJson(req, res, 200, {
          ok: true, started: r.started, on: true, port: o.port, profileDir: o.userDataDir, url,
          note: (r.started ? '已打开工作台浏览器' : '工作台浏览器已在运行') + '：在里面登录 OA，完成后回到这里点「登录」'
        });
      } catch (e) {
        return sendJson(req, res, 502, { ok: false, code: e.code || 'cdp', note: String(e.message || e).slice(0, 300) });
      }
    });
    case 'GET /chrome/profiles': {
      let want = config.load().browser.browser || 'chrome';
      try { want = new URL(req.url, 'http://127.0.0.1').searchParams.get('browser') || want; } catch (e) { /* 用默认 */ }
      const browser = BROWSER_DIRS[want] ? want : 'chrome';
      return sendJson(req, res, 200, {
        ok: true, browser, dir: browserDir(browser), profiles: chromeProfiles(browser),
        browsers: browsersView(), def: config.load().browser.chromeProfile
      });
    }

    case 'GET /profile': {
      const a = needUser(); if (a.err) return sendJson(req, res, a.err.code, a.err.obj);
      return sendJson(req, res, 200, Object.assign({ ok: true, owner: userspace.readOwner(ROOT_DIR) }, profile.publicView(a.profile)));
    }
    case 'PUT /profile/source': { const o = actSource(body); return sendJson(req, res, o.code, o.obj); }
    case 'PUT /profile/session': { const o = actSessionPut(body); return sendJson(req, res, o.code, o.obj); }
    case 'DELETE /profile/session': { const o = actSessionDel(); return sendJson(req, res, o.code, o.obj); }
    case 'POST /profile/test': return locked(req, res, 'profile-test', () => actTest());
    case 'PUT /profile/prefs': { const o = actPrefs(body); return sendJson(req, res, o.code, o.obj); }

    case 'GET /agentloop': return sendJson(req, res, 200, agentStatusView());
    case 'PUT /agentloop/credentials':
      return locked(req, res, 'agent-creds', async () => actAgentCredsPut(body));
    case 'DELETE /agentloop/credentials': {
      const removed = agentloop.clearCreds();
      return sendJson(req, res, 200, Object.assign({ ok: true, removed: removed }, agentStatusView()));
    }
    case 'POST /agentloop/test': {
      const t = await agentloop.test();
      return sendJson(req, res, 200, Object.assign({ ok: t.ok, test: agentTestView(t) }, agentStatusView()));
    }
    case 'GET /agentloop/ticket': {
      try {
        const t = await agentloop.ticket(u.searchParams.get('refresh') === '1');
        return sendJson(req, res, 200, Object.assign({ ok: true }, agentStatusView(), t));
      } catch (e) {
        const code = e.code === 'no-creds' ? 400 : (e.code === 'auth' ? 401 : 502);
        return sendJson(req, res, code, { ok: false, code: e.code || 'error', note: redact(String(e.message || e), agentExtras()).slice(0, 300) });
      }
    }

    /* /live 网关：声明式数据面（恒只读）。schema 列目录；/<id> 按 registry 清洗参数 →
     * 缓存 → single-flight → MCP 通道降级链；oauth 面未授权回 401（POST /live/auth 一次性浏览器授权） */
    case 'GET /live/schema': return sendJson(req, res, 200, livegw.schema());
    case 'POST /live/auth': {
      /* 不进全局锁：授权要等浏览器回环回调（可达 5 分钟），锁 BUSY 会冻住其它动作；
       * 同连接器并发授权由回环端口冲突自然兜底 */
      const name = String(body.server || '');
      const def = mcp.rawDef(name, config.load());
      if (!def || !def.url) return sendJson(req, res, 404, { ok: false, note: '未找到该连接器的 HTTP 定义：' + name });
      try {
        const st = await mcpauth.status(def.url);
        if (st.authorized) return sendJson(req, res, 200, Object.assign({ ok: true, note: '已授权且在有效期' }, st));
        const a = await mcpauth.authorize(def.url, { open: body.open !== false, timeoutMs: 300000 });
        await a.done;
        return sendJson(req, res, 200, Object.assign({ ok: true, note: '授权完成（' + a.authUrl.slice(0, 80) + '…）' }, mcpauth.status(def.url)));
      } catch (e) {
        return sendJson(req, res, e.code === 'timeout' ? 504 : 502, { ok: false, code: e.code || 'error', note: String(e.message || e).slice(0, 300) });
      }
    }
    case 'GET /live/auth': {
      const cfg = config.load();
      const one = u.searchParams.get('server');
      if (one) {
        const def = mcp.rawDef(String(one).slice(0, 80), cfg);
        if (!def || !def.url) return sendJson(req, res, 404, { ok: false, note: '未找到该连接器：' + one });
        return sendJson(req, res, 200, mcpauth.status(def.url));
      }
      const names = Array.from(new Set(registryMod.defaults()
        .filter(e => e.auth === 'oauth')
        .flatMap(e => e.channel.map(c => c.server))));
      const rows = [];
      for (const name of names) {
        const def = mcp.rawDef(name, cfg);
        if (def && def.url) rows.push(Object.assign({ server: name }, mcpauth.status(def.url)));
      }
      return sendJson(req, res, 200, { ok: true, servers: rows });
    }

    case 'GET /config': return sendJson(req, res, 200, configView());
    /* 问题反馈：GET 只回通道就绪度（不含 token 明文）；POST 写 GitHub issue / 云效工作项，
     * 远端失败自动落 ~/.open-workbench/feedback.jsonl。不占 BUSY：单飞与冷却在 lib 内。 */
    case 'GET /feedback': return sendJson(req, res, 200, feedbackLib.status(config.load()));
    case 'POST /feedback': return feedbackLib.submit({ cfg: config.load(), input: body })
      .then(o => sendJson(req, res, o.code, o.obj));
    case 'GET /wechat-qr': return sendJson(req, res, 200, wechatQrRead());
    case 'PUT /wechat-qr': {
      const qr = String(body.url || '').trim();
      if (qr && (!/^https?:\/\//i.test(qr) || qr.length > 2048))
        return sendJson(req, res, 400, { ok: false, note: 'url 须为 http(s) 链接（原公众号二维码解码内容，≤2048 字符），留空隐藏卡片' });
      return sendJson(req, res, 200, wechatQrWrite(qr));
    }
    case 'GET /caps': return sendJson(req, res, 200, capsView());
    /* 外置插件包市场：目录 + 安装态；写操作后重算能力快照并广播（页面导航即时生效） */
    case 'GET /plugins': return sendJson(req, res, 200, pluginLib.list({ root: ROOT_DIR }));
    case 'POST /plugins/install': return locked(req, res, 'plugin-install', () => {
      let r;
      try { r = pluginLib.install({ id: String(body.id || ''), root: ROOT_DIR, force: body.force === true, dryRun: body.dryRun === true, requireSignature: body.requireSignature === true }); }
      catch (e) { return { code: 400, obj: { ok: false, note: redact(String(e.message || e)).slice(0, 200) } }; }
      if (r.ok && r.action !== 'unchanged' && !body.dryRun) { refreshPluginCaps(); bus.emit('plugins-changed', { id: r.id, action: r.action }); }
      return { code: r.ok ? 200 : 409, obj: r };
    });
    case 'POST /plugins/toggle': return locked(req, res, 'plugin-toggle', () => {
      let r;
      try { r = pluginLib.toggle({ id: String(body.id || ''), enabled: body.enabled === true }); }
      catch (e) { return { code: 400, obj: { ok: false, note: redact(String(e.message || e)).slice(0, 200) } }; }
      refreshPluginCaps();
      bus.emit('plugins-changed', { id: r.id, action: r.enabled ? 'enabled' : 'disabled' });
      return { code: 200, obj: r };
    });
    case 'POST /plugins/uninstall': return locked(req, res, 'plugin-uninstall', () => {
      let r;
      try { r = pluginLib.uninstall({ id: String(body.id || '') }); }
      catch (e) { return { code: 400, obj: { ok: false, note: redact(String(e.message || e)).slice(0, 200) } }; }
      if (r.ok) { refreshPluginCaps(); bus.emit('plugins-changed', { id: r.id, action: 'uninstalled' }); }
      return { code: r.ok ? 200 : 409, obj: r };
    });
    /* DSH（DeepSeek Harness）插件管理面：发现/启停/装卸/打开界面。
     * 只读写 ~/.dsh 的装配结果与 patch，安装卸载委托 dsh CLI；不执行 DSH 插件代码。 */
    case 'GET /dsh': return dshPluginLib.list({ cfg: config.load(), profile: String(u.searchParams.get('profile') || '') })
      .then(o => sendJson(req, res, o.ok ? 200 : 400, o));
    case 'POST /dsh/toggle': return locked(req, res, 'dsh-plugin-toggle', async () => {
      try { return { code: 200, obj: await dshPluginLib.toggle({ cfg: config.load(), profile: body.profile, id: body.id, enabled: body.enabled === true }) }; }
      catch (e) { return { code: 400, obj: { ok: false, note: redact(String(e.message || e)).slice(0, 240) } }; }
    });
    case 'POST /dsh/install': return locked(req, res, 'dsh-plugin-install', async () => {
      try { return { code: 200, obj: await dshPluginLib.install({ cfg: config.load(), profile: body.profile, spec: body.spec, confirm: body.confirm === true }) }; }
      catch (e) { return { code: 400, obj: { ok: false, note: redact(String(e.message || e)).slice(0, 240) } }; }
    });
    case 'POST /dsh/uninstall': return locked(req, res, 'dsh-plugin-uninstall', async () => {
      try { return { code: 200, obj: await dshPluginLib.uninstall({ cfg: config.load(), profile: body.profile, package: body.package, confirm: body.confirm === true }) }; }
      catch (e) { return { code: 400, obj: { ok: false, note: redact(String(e.message || e)).slice(0, 240) } }; }
    });
    case 'POST /dsh/open': return locked(req, res, 'dsh-open', async () => {
      const r = await dshPluginLib.openUi({ cfg: config.load() });
      return { code: r.ok ? 200 : 404, obj: r };
    });
    /* 接入指引：定义只读分发；检测步只读（dws 会话判定有子进程开销，走锁串行）；动作步二次确认 */
    case 'GET /guides': return sendJson(req, res, 200, require('./lib/guides').defs());
    /* 本体管理面：状态/全图只读；动作走 actions 层（校验+幂等+审计），互斥锁串行 */
    case 'GET /ontology': return sendJson(req, res, 200, Object.assign({ ok: true }, require('./lib/ontology/view').state(ROOT_DIR)));
    case 'GET /ontology/graph': {
      const g = require('./lib/ontology/view').graph(ROOT_DIR);
      return sendJson(req, res, g.ok ? 200 : 404, g);
    }
    /* 统一行为时间线（本体物化，只读）：type/from/to/limit 过滤 */
    case 'GET /ontology/timeline': {
      let t = null;
      try { t = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'data', 'ontology_timeline.json'), 'utf8')); } catch (e) { /* 未物化 */ }
      if (!t) return sendJson(req, res, 404, { ok: false, note: '时间线未物化：npm run refresh -- --only ontology' });
      const type = u.searchParams.get('type');
      const from = u.searchParams.get('from'), to = u.searchParams.get('to');
      const limit = Math.min(Math.max(Number(u.searchParams.get('limit')) || 200, 1), 2000);
      let evs = t.events || [];
      if (type) evs = evs.filter(e => e.type === type);
      if (from) evs = evs.filter(e => String(e.at) >= from);
      if (to) evs = evs.filter(e => String(e.at) <= to);
      return sendJson(req, res, 200, { ok: true, generatedAt: t.generatedAt || '', windowDays: t.windowDays || 0, total: evs.length, events: evs.slice(0, limit) });
    }
    /* 派生视图查询（P0：今日）：页面不再自行 join 快照 */
    case 'GET /ontology/query': {
      const viewName = String(u.searchParams.get('view') || 'today');
      if (viewName !== 'today') return sendJson(req, res, 501, { ok: false, note: 'P0 仅支持 view=today' });
      const g = require('./lib/ontology/view').graph(ROOT_DIR);
      if (!g.ok) return sendJson(req, res, 404, g);
      let t = null;
      try { t = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'data', 'ontology_timeline.json'), 'utf8')); } catch (e) { /* 无时间线也能出待办 */ }
      const r = require('../assets/models/graph-model').todayView(g, t, { now: u.searchParams.get('now') || '' });
      return sendJson(req, res, r.ok ? 200 : 404, r);
    }
    case 'POST /ontology/action': return locked(req, res, 'ontology-action', () => {
      const r = require('./lib/ontology/actions').execute(String(body.action || ''), body.payload || {}, { root: ROOT_DIR, by: 'ui' });
      /* 动作落账即重算生效图（派生图+overlay，不跑源适配器），UI 刷新立见 */
      if (r.ok) { try { r.replay = require('./lib/ontology/index.js').replayOnly(ROOT_DIR); } catch (e) { r.replay = { ok: false, note: String(e.message || e).slice(0, 120) }; } }
      return { code: r.ok ? 200 : 400, obj: r };
    });
    case 'POST /guide/check': return locked(req, res, 'guide-check', () => require('./lib/guides').checkStep(body.guide, body.step, { capsView }));
    case 'POST /guide/act': return locked(req, res, 'guide-act', () => require('./lib/guides').actStep(body.guide, body.step, body, { capsView, actRefresh }));
    case 'GET /freshness': return sendJson(req, res, 200, freshnessView());
    /* 定时任务汇总（数据源页「定时任务」tab）：监督器 + 常驻 worker 的状态与节奏配置，只读 */
    case 'GET /schedule': return sendJson(req, res, 200, scheduleView());
    /* 过期监督器：/report 只读体检（逐组 TTL / 距今 / 熔断）；/run 立即巡检一轮。
     * /run 不套 locked()——监督器在 runner 里自己占 BUSY，外面再套一层会自锁成 busy */
    case 'GET /stale/report': return sendJson(req, res, 200, Object.assign({ ok: true, supervisor: staleSup.state() }, staleSup.report()));
    case 'POST /stale/run': return staleSup.runNow().then(() => sendJson(req, res, 200, { ok: true, stale: staleSup.state() }));
    /* 待回复：候选清单（★不含正文★）/ 按需生成建议 / 状态位 / 钉钉发送 + 发送审计。
     * suggest 与 send 都不套 locked()：suggest 一次模型调用可达 2 分钟，占住 BUSY 会拖停刷新与监督器；
     * 并发由 reply/suggest.js 的 3 路并发池、reply/send.js 的单飞各自管。 */
    case 'GET /reply/candidates': return sendJson(req, res, 200, actReplyCandidates());
    /* 建议草稿历史（本地 sqlite，只读）：limit/offset 分页，channel/fp/id 过滤；文本在 rows[].text */
    case 'GET /reply/history': {
      const q = u.searchParams;
      const r = replyStore.list({
        limit: q.get('limit'), offset: q.get('offset'),
        channel: q.get('channel'), fp: q.get('fp'), id: q.get('id')
      });
      return sendJson(req, res, 200, Object.assign({ ok: true }, r, { stats: replyStore.stats() }));
    }
    case 'POST /reply/suggest': return actReplySuggest(body).then(o => sendJson(req, res, o.code, o.obj));
    case 'POST /reply/state': { const o = actReplyState(body); return sendJson(req, res, o.code, o.obj); }
    /* 钉钉真发送（微信侧回 unsupported_channel）：正文只经 argv 给 dws 子进程、只落 OW_HOME 审计库，不进 data/ */
    case 'POST /reply/send': return actReplySend(body).then(o => sendJson(req, res, o.code, o.obj));
    /* 回复工作流：分类清单/提案（读）· upsert/删除/恢复默认（写）· 归纳（异步）· 手动指定 · 试跑 */
    case 'GET /reply/workflows': return sendJson(req, res, 200, actReplyWorkflows());
    case 'POST /reply/workflow': { const o = actReplyWorkflowSave(body); return sendJson(req, res, o.code, o.obj); }
    case 'POST /reply/workflow/del': { const o = actReplyWorkflowDel(body); return sendJson(req, res, o.code, o.obj); }
    case 'POST /reply/workflow/reset': { const o = actReplyWorkflowReset(body); return sendJson(req, res, o.code, o.obj); }
    case 'POST /reply/workflow/proposal': { const o = actReplyWorkflowProposal(body); return sendJson(req, res, o.code, o.obj); }
    case 'POST /reply/workflows/discover': return sendJson(req, res, actReplyWorkflowsDiscover().code, actReplyWorkflowsDiscover().obj);
    case 'POST /reply/workflows/test': return actReplyWorkflowTest(body).then(o => sendJson(req, res, o.code, o.obj));
    case 'POST /reply/classify': { const o = actReplyClassify(body); return sendJson(req, res, o.code, o.obj); }
    /* 发送审计（本地 sqlite，只读）：limit/offset 分页，channel/fp/id 过滤；正文在 rows[].text */
    case 'GET /reply/sends': {
      const q = u.searchParams;
      const r = replyStore.listSends({
        limit: q.get('limit'), offset: q.get('offset'),
        channel: q.get('channel'), fp: q.get('fp'), id: q.get('id')
      });
      return sendJson(req, res, 200, Object.assign({ ok: true }, r, { stats: replyStore.sendStats() }));
    }
    /* CRS 自动报备（lifecycle D·MaaS 报备 + 消息中心建议卡）：只读视图 / 草稿增删改 /
     * 人工确认入队 / 取消重试 / 宿主结果回写 / 立即扫描。全部不套 locked()：毫秒级本机读写，
     * 唯一出网的一步（写 CRS）在宿主任务里，不在桥内。 */
    case 'GET /crs/view': return sendJson(req, res, 200, actCrsView());
    case 'POST /crs/draft': { const o = actCrsDraft(body); return sendJson(req, res, o.code, o.obj); }
    case 'POST /crs/draft/update': { const o = actCrsUpdate(body); return sendJson(req, res, o.code, o.obj); }
    case 'POST /crs/draft/delete': { const o = actCrsDelete(body); return sendJson(req, res, o.code, o.obj); }
    case 'POST /crs/draft/queue': { const o = actCrsQueue(body); return sendJson(req, res, o.code, o.obj); }
    case 'POST /crs/job/cancel': { const o = actCrsCancel(body); return sendJson(req, res, o.code, o.obj); }
    case 'POST /crs/job/retry': { const o = actCrsRetry(body); return sendJson(req, res, o.code, o.obj); }
    case 'POST /crs/job/result': { const o = actCrsResult(body); return sendJson(req, res, o.code, o.obj); }
    case 'POST /crs/scan': { const o = actCrsScan(); return sendJson(req, res, o.code, o.obj); }

    /* 长任务队列（P2，不套 locked()：毫秒级本机读写，理由同 /crs/*） */
    case 'POST /jobs': { const o = actJobEnqueue(body); return sendJson(req, res, o.code, o.obj); }
    case 'GET /jobs': {
      if (!jobsW.enabled()) return sendJson(req, res, 409, { ok: false, code: 'disabled', note: '长任务队列已关停' });
      return sendJson(req, res, 200, { ok: true, jobs: jobsStore.list({ limit: 50 }), stats: jobsStore.stats() });
    }
    /* 当日任务项（驾驶舱「今日任务」）：/tasks 纯读视图（★不含正文★）；/tasks/run 触发一轮识别
     * （立即返回 started，跑完走 SSE）；/tasks/state 完成 / 忽略 / 放回。三条都不套 locked()，
     * 理由同 suggest：一轮识别可达数分钟，占住 BUSY 会拖停刷新与监督器。 */
    case 'GET /reply/tasks': return sendJson(req, res, 200, actReplyTasks());
    case 'POST /reply/tasks/run': { const o = actReplyTasksRun(); return sendJson(req, res, o.code, o.obj); }
    case 'POST /reply/tasks/state': { const o = actReplyTasksState(body); return sendJson(req, res, o.code, o.obj); }
    /* 待办清单：/todo 现场聚合（钉钉快照 + 待回复候选 + 状态位 + Devata）；/todo/state 完成 / 忽略 / 放回。
     * 不占 BUSY：毫秒级本机读写；reply 来源的状态写回 triage 表，与驾驶舱同一口径。 */
    case 'GET /todo': return sendJson(req, res, 200, Object.assign({ ok: true }, require('./lib/todo').build({ root: ROOT_DIR })));
    case 'POST /todo/state': { const o = actTodoState(body); return sendJson(req, res, o.code, o.obj); }
    /* 客户组织架构台账（data/cust_org.json，含真人姓名，只经回环桥读写）：导入按客户键合并、清空可按客户键 */
    case 'GET /custorg': return sendJson(req, res, 200, require('./lib/custorg').view(ROOT_DIR));
    case 'POST /custorg/import': {
      const r = require('./lib/custorg').parseImport(body == null ? '' : body.text);
      if (!r.ok) return sendJson(req, res, 400, Object.assign({ ok: false }, r));
      const doc = require('./lib/custorg').save(ROOT_DIR, r);
      return sendJson(req, res, 200, { ok: true, added: r.n, convs: r.convs, total: Object.keys(doc.customers).length, updatedAt: doc.updatedAt });
    }
    case 'POST /custorg/clear': {
      const doc = require('./lib/custorg').clear(ROOT_DIR, Array.isArray((body || {}).keys) ? body.keys : null);
      return sendJson(req, res, 200, { ok: true, total: Object.keys(doc.customers).length, updatedAt: doc.updatedAt });
    }
    case 'GET /worklog-live': return sendJson(req, res, 200, worklogLiveRead());
    case 'PUT /worklog-live': { const o = actWorklogLivePut(body); return sendJson(req, res, o.code, o.obj); }
    case 'GET /wechat': return sendJson(req, res, 200, wechatView());
    case 'PUT /wechat': return locked(req, res, 'wechat', () => actWechatPut(body));
    case 'POST /pick-dir': return locked(req, res, 'pick-dir', () => actPickDir());

    /* 平台内升级（仅回环桥）：status/check 同步；apply/rollback 交给独立进程，
     * 因为执行过程会替换 bridge.js 并重启服务，桥进程自身不能重启自己。 */
    case 'GET /update/status': {
      const upd = require('./lib/update');
      const pkg = upd.readPackage(ROOT_DIR) || {};
      const cfg = upd.readConfig();
      const svc = await require('./lib/service').status('bridge');
      return sendJson(req, res, 200, {
        ok: true, version: pkg.version || '', platform: process.platform,
        channel: cfg.channel, manifestUrl: cfg.manifestUrl, signed: !!cfg.publicKey,
        serviceInstalled: !!svc.ok, serviceNote: svc.note || '',
        state: upd.readState()
      });
    }
    case 'POST /update/check': {
      const r = await require('./lib/update').check({ root: ROOT_DIR });
      return sendJson(req, res, r.ok ? 200 : 400, r);
    }
    case 'POST /update/apply': {
      const version = String(body.version || '').trim();
      if (version && !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) return sendJson(req, res, 400, { ok: false, note: '版本号非法' });
      const { spawn } = require('child_process');
      const svc = await require('./lib/service').status('bridge');
      const args = [path.join(ROOT_DIR, 'scripts', 'update.js'), 'apply', '--yes', '--json'];
      if (svc.ok) args.push('--restart');
      if (version) args.push('--version', version);
      let kid;
      try {
        kid = spawn(process.execPath, args, { cwd: ROOT_DIR, detached: true, stdio: 'ignore', windowsHide: true });
      } catch (e) { return sendJson(req, res, 500, { ok: false, note: '无法启动升级进程：' + String(e.message || e) }); }
      kid.on('error', () => { /* 独立进程失败时由状态页回显 */ });
      kid.unref();
      return sendJson(req, res, 202, {
        ok: true, started: true, pid: kid.pid, restart: !!svc.ok,
        note: svc.ok ? '升级已开始；桥会短暂重启，页面稍后自动恢复' : '升级已开始；未检测到常驻服务，完成后请手动重启桥'
      });
    }
    case 'POST /update/rollback': {
      const { spawn } = require('child_process');
      const svc = await require('./lib/service').status('bridge');
      const args = [path.join(ROOT_DIR, 'scripts', 'update.js'), 'rollback', '--yes', '--json'];
      if (svc.ok) args.push('--restart');
      let kid;
      try {
        kid = spawn(process.execPath, args, { cwd: ROOT_DIR, detached: true, stdio: 'ignore', windowsHide: true });
      } catch (e) { return sendJson(req, res, 500, { ok: false, note: '无法启动回滚进程：' + String(e.message || e) }); }
      kid.on('error', () => { /* 状态页回显 */ });
      kid.unref();
      return sendJson(req, res, 202, {
        ok: true, started: true, pid: kid.pid, restart: !!svc.ok,
        note: svc.ok ? '回滚已开始；桥会短暂重启' : '回滚已开始；未检测到常驻服务，完成后请手动重启桥'
      });
    }

    /* 技能与 MCP 引入（设置页）：GET /skills 只读扫描，不握手不执行；import 复用 skillpack 幂等语义 */
    case 'GET /skills': return sendJson(req, res, 200, skillsView());
    case 'POST /skill/import': return locked(req, res, 'skill-import', () => actSkillImport(body));
    /* Skill 分发（仅回环桥）：与 CLI scripts/skill.js 同一实现；目标默认 ~/.qoder/skills（OW_SKILL_DEST 可覆盖） */
    case 'GET /skill/status': {
      const sp = require('./lib/skillpack');
      const pkg = require('./lib/update').readPackage(ROOT_DIR) || {};
      return sendJson(req, res, 200, sp.status({ version: pkg.version || '' }));
    }
    case 'POST /skill/install': {
      const sp = require('./lib/skillpack');
      const pkg = require('./lib/update').readPackage(ROOT_DIR) || {};
      let r;
      /* 覆盖被改过/非本工具管理的技能必须显式 confirm:"overwrite"——回环页面点一下就抹掉用户改动太危险 */
      const force = !!(body && body.confirm === 'overwrite');
      try { r = sp.install({ source: path.join(ROOT_DIR, 'skill'), version: pkg.version || '0.0.0', force }); }
      catch (e) { return sendJson(req, res, 400, { ok: false, note: String(e.message || e) }); }
      return sendJson(req, res, r.ok ? 200 : 409, r);
    }
    case 'POST /skill/uninstall': {
      const sp = require('./lib/skillpack');
      let r;
      try { r = sp.uninstall({ name: String((body && body.name) || 'open-workbench') }); }
      catch (e) { return sendJson(req, res, 400, { ok: false, note: String(e.message || e) }); }
      return sendJson(req, res, r.ok ? 200 : 409, r);
    }

    /* 运维指标、健康快照与日志审计见 lib/routes/ops.js（只读）；以下三类的写操作仍在桥内加锁 */
    case 'POST /health/check': return locked(req, res, 'health-check', () => actHealthCheck(body));
    case 'POST /health/renew': return locked(req, res, 'health-renew', () => actHealthRenew(body));
    case 'PUT /integrations/toggle': return locked(req, res, 'integrations-toggle', () => actIntegrationsToggle(body));
    /* 同名 CLI 多安装：页面下拉切到另一路径（写 config.bins，候选外路径拒绝） */
    case 'POST /cli/switch': return locked(req, res, 'cli-switch', () => actCliSwitch(body));

    /* Agent 调度（magpie）：只读看板 + 切模型/profile（本机 CLI 写）+ 任务派发（白名单运行器） */
    case 'GET /magpie/state': return magpie.state().then(o => sendJson(req, res, 200, o));
    case 'GET /magpie/models': return magpie.models(u.searchParams.get('refresh') === '1').then(o => sendJson(req, res, 200, o));
    case 'GET /magpie/quota': return magpie.quota(u.searchParams.get('refresh') === '1').then(o => sendJson(req, res, 200, o));
    case 'GET /magpie/usage': return magpie.usage(u.searchParams.get('period')).then(o => sendJson(req, res, 200, o));
    case 'GET /magpie/jobs': return sendJson(req, res, 200, { ok: true, jobs: magpie.jobs() });
    case 'GET /magpie/job': {
      const o = magpie.job(u.searchParams.get('id'));
      return sendJson(req, res, o.ok ? 200 : 404, o);
    }
    case 'POST /magpie/model': return locked(req, res, 'magpie-model', () => magpie.switchModel(body.agent, body.model)
      .then(o => ({ code: o.ok ? 200 : 400, obj: o })));
    case 'POST /magpie/profile': return locked(req, res, 'magpie-profile', () => magpie.profileAction(body.action, body.name)
      .then(o => ({ code: o.ok ? 200 : 400, obj: o })));
    /* 工作台 AI 通道：只改 ai.engine/ai.model，走 config.save 的既有 sanitize */
    case 'POST /magpie/ai': return locked(req, res, 'magpie-ai', () => {
      config.save({ ai: { engine: body.engine, model: body.model } });
      const ai = config.load().ai || {};
      return { code: 200, obj: { ok: true, ai: { engine: ai.engine, model: ai.model }, engines: require('./lib/ai').engines() } };
    });
    case 'POST /magpie/dispatch': {
      const o = magpie.dispatch(body);
      return sendJson(req, res, o.ok ? 200 : (o.code === 'busy' ? 409 : 400), o);
    }
    case 'POST /magpie/dispatch/cancel': {
      const o = magpie.cancelJob(body.id);
      return sendJson(req, res, o.ok ? 200 : 400, o);
    }
    case 'POST /magpie/dispatch/clear': {
      const o = magpie.clearJobs();
      return sendJson(req, res, 200, Object.assign({ jobs: magpie.jobs() }, o));
    }

    /* MCP 连接器：发现（含来源分歧）/ 握手 / 接入 / 启停 / 移除 / 配置片段 */
    case 'GET /mcp': {
      const cfg = config.load();
      const d = mcp.discover(cfg);
      const want = u.searchParams.get('snippet');
      return sendJson(req, res, 200, Object.assign({ ok: true, live: (cfg.mcp || {}).live || 'effective' }, d,
        want ? { snippet: mcp.snippet(String(want).slice(0, 80), cfg) } : {}));
    }
    case 'POST /mcp/check': return locked(req, res, 'mcp-check', () => actMcpCheck(body));
    /* 工作台 MCP 服务 key：页面内签发（缺省四项）/ 列表（无明文）/ 吊销 */
    case 'POST /mcp/key': return locked(req, res, 'mcp-key', () => actMcpKey(body, req.socket.localPort));
    case 'GET /mcp/keys': return sendJson(req, res, 200, mcpKeysView());
    case 'DELETE /mcp/key': return locked(req, res, 'mcp-key-revoke', () => actMcpKeyRevoke(body));
    case 'PUT /mcp/server': return locked(req, res, 'mcp-write', async () => actMcpWrite(body, ['disable', 'enable'].indexOf(body.op) >= 0 ? body.op : 'set'));
    case 'DELETE /mcp/server': return locked(req, res, 'mcp-remove', async () => actMcpWrite(body, 'remove'));
    case 'PUT /config': {
      const hasPrompts = !!(body && body.prompts && typeof body.prompts === 'object');
      /* ① 并发保护：只在改提示词时启用（开关类配置是整段替换，冲突面小，不额外加锁） */
      if (hasPrompts && body.baseHash != null && String(body.baseHash) !== prompts.fileHash()) {
        return sendJson(req, res, 409, {
          ok: false, code: 'conflict', baseHash: prompts.fileHash(), prompts: prompts.manifest(),
          note: '提示词已被其他页面改过，未保存你的修改；请对照当前内容后重新提交'
        });
      }
      /* ② 写前备份 */
      const backup = hasPrompts ? backupConfig() : null;
      try { config.save(body); } catch (e) { return sendJson(req, res, 500, { ok: false, note: String(e.message || e).slice(0, 200) }); }
      /* ③ 写后回读校验 */
      if (hasPrompts) {
        const bad = verifyPromptsSaved(body.prompts);
        if (bad) return sendJson(req, res, 500, { ok: false, note: bad + (backup ? '（已备份：' + path.basename(backup) + '）' : '') });
      }
      try { require('./lib/site').materialize(); } catch (e) { /* 物化失败不阻塞配置保存 */ }
      try { rematerializeCaps(); } catch (e) { /* 能力快照物化失败不阻塞配置保存 */ }
      /* 节奏键改动下轮自然生效（conf 每 tick 重读）；被 off 停掉的 worker 此处幂等拉起 */
      try { rescheduleWorkers(body); } catch (e) { /* 拉起失败不阻塞配置保存 */ }
      return sendJson(req, res, 200, configView());
    }
    case 'GET /users': {
      const a = profile.activeGet();
      return sendJson(req, res, 200, { ok: true, active: a ? a.empId : null, owner: userspace.readOwner(ROOT_DIR), users: userspace.listUsers(a ? a.empId : null, ROOT_DIR) });
    }
    case 'GET /persona': return sendJson(req, res, 200, Object.assign({ ok: true }, persona.sourcesView()));
    case 'GET /persona/doc': {
      const o = persona.readDoc(String(u.searchParams.get('id') || ''));
      return sendJson(req, res, o ? 200 : 404, o || { ok: false, note: '未知人设文件' });
    }
    case 'PUT /persona/doc': {
      const o = persona.writeDoc(body.id, body.text);
      return sendJson(req, res, o.ok ? 200 : 400, o);
    }
    case 'GET /persona/preview':
      return persona.preview(String(u.searchParams.get('q') || '').slice(0, 200)).then(o => sendJson(req, res, 200, o));
    default: break;
  }
  const mDel = m === 'DELETE' && /^\/users\/([A-Za-z0-9_-]{1,32})$/.exec(url);
  if (mDel) {
    const id = mDel[1], a = profile.activeGet();
    if (body.confirm !== id) return sendJson(req, res, 400, { ok: false, note: '二次确认失败：请输入要删除的工号' });
    if (a && a.empId === id) return sendJson(req, res, 409, { ok: false, note: '不能删除当前登录用户（先退出或切换账号）' });
    return locked(req, res, 'users-del', async () => {
      const removed = userspace.removeUser(id, a ? a.empId : null);
      return { code: removed ? 200 : 404, obj: { ok: removed, note: removed ? '' : '用户空间不存在' } };
    });
  }
  const mLive = m === 'GET' && /^\/live\/([A-Za-z][A-Za-z0-9.:-]{1,63})$/.exec(url);
  if (mLive) {
    const q = {};
    for (const [k, v] of u.searchParams.entries()) q[k] = v;
    /* force=1：前端 revalidate 用；registry.clean 会丢弃未声明参数，不会漏进上游 */
    const out = await livegw.handle(mLive[1], q, { cfg: config.load(), force: q.force === '1' });
    return sendJson(req, res, out.code, out.obj);
  }
  const mJobsId = /^\/jobs\/(job_[a-z0-9]{8,30})$/.exec(url);
  if (m === 'GET' && mJobsId) {
    const j = jobsStore.get(mJobsId[1]);
    return sendJson(req, res, j ? 200 : 404, j ? { ok: true, job: j } : { ok: false, note: '任务不存在' });
  }
  const mJobsCancel = m === 'POST' && /^\/jobs\/(job_[a-z0-9]{8,30})\/cancel$/.exec(url);
  if (mJobsCancel) {
    if (!jobsW.enabled()) return sendJson(req, res, 409, { ok: false, code: 'disabled', note: '长任务队列已关停' });
    const o = jobsStore.cancel(mJobsCancel[1], 'ui');
    return sendJson(req, res, o.ok ? 200 : 400, o);
  }
  sendJson(req, res, 404, { ok: false, note: '未知路径 ' + m + ' ' + url });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch(e => {
    try { sendJson(req, res, 500, { ok: false, note: redact(String(e && e.message || e)).slice(0, 200) }); } catch (e2) { /* 已发送 */ }
  });
});

/* ECS 反代根挂载监听（8770–8779，每个带凭据远端 endpoint 一个；表进 /health.proxies 供页面直连） */
let WAKE_PROXIES = null;
/* 消息中心常驻句柄（listening 时创建，退出时停轮询/定时器） */
let NOTIFIER = null;
/* 日志审计监控（listening 时创建，每 60s 物化 data/logaudit.js） */
let LOGAUDIT = null;
server.on('listening', () => {
  /* 首启未跑 doctor / refresh 时 data/_caps.js 可能缺失：file:// 下前端把缺失当「全可见」，
   * 能力门会被绕过。这里补一份空门快照（原子写），后续 doctor / refresh 会按真实判定重写。 */
  try {
    const fp = path.join(ROOT_DIR, 'data', '_caps.js');
    if (!fs.existsSync(fp)) capsdoc.materialize({}, caps.pagesVisible({}));
  } catch (e) { /* 物化失败不阻塞启动，doctor / refresh 会再写 */ }
  wakeproxy.create({ root: ROOT_DIR, rootHash: site.rootHash(ROOT_DIR) }).then(p => {
    WAKE_PROXIES = p;
    if (p.list.length) console.log('  ECS 反代：' + p.list.map(x => x.id + ' → http://127.0.0.1:' + x.port + '（Basic Auth 桥侧注入）').join(' · '));
  }).catch(() => { /* 起不来按未代理处理，页面回退直连 */ });
});

const START_AT = stamp();
server.on('error', e => {
  if (e.code === 'EADDRINUSE' && portIdx < PORTS.length - 1) {
    portIdx++;
    console.log('△ 端口 ' + PORTS[portIdx - 1] + ' 已被占用，改试 ' + PORTS[portIdx] + ' …');
    server.listen(PORTS[portIdx], '127.0.0.1');
    return;
  }
  console.error('✗ ' + (e.stack || e)); process.exit(1);
});
server.on('listening', () => {
  trimLaunchdLog();
  const a = profile.activeGet();
  evhost.start();
  consumer.start();
  if (twinFeed.start()) {
    console.log('  分身群事件接线：im-event → active 绑定群草稿（twin 桥单例 · OW_TWIN_FEED=off 关停）');
  }
  if (todayScan.start()) {
    const c = todayScan.state();
    console.log('  钉钉当日活跃：增量扫描每 ' + Math.round(c.cadenceMs / 1000) + 's · data/dingtalk-today.js（OW_TODAY_SCAN=off 关停）');
  }
  if (wxSync.start()) {
    const c = wxSync.state();
    console.log('  微信 LIVE 同步：变化库重解密每 ' + Math.round(c.cadenceMs / 1000) + 's · data/wechat.js（OW_WECHAT_SYNC=off 关停；未取密钥不空转）');
  }
  wechatSvc.startWatch();
  /* 预热 QoderWake 状态（CLI 冷启动可达数秒），让首次打开微信页不必等 */
  try { wakerSvc.client.status().catch(() => {}); } catch (e) { /* 预热失败不影响启动 */ }
  if (wakerAutoSvc.start()) {
    console.log('  微信接管：Waker 自动回复每 ' + Math.round(wakerAutoSvc.state().cadenceMs / 1000) + 's 检一轮（默认 off · /waker/auto 或 config.wakerAuto.mode=auto 开启）');
  }
  if (taskAi.start()) {
    const c = taskAi.state();
    console.log('  任务标题提炼：每 ' + Math.round(c.cadenceMs / 1000) + 's 检一轮（有未提炼任务才调模型 · OW_TASK_AI=off 关停）');
  }
  if (dttask.start()) {
    const c = dttask.state();
    console.log('  当日台账上推：每 ' + Math.round(c.cadenceMs / 1000) + 's 一轮（仅推变化行 · tools/aitable_dttask.json 未配置则跳过 · OW_DTTASK=off 关停）');
  }
  if (wlive.start()) {
    console.log('  本地工作 LIVE：自动扫描 Qoder*/QwenWork*/Codex 实例 · data/worklog-live.js（OW_WORKLOG_LIVE=off 或 config worklogLive.mode=off 关停）');
  }
  NOTIFIER = notify.start({ root: ROOT_DIR, bus: bus, observe: observeSvc });
  if (NOTIFIER) console.log('  消息中心：outbox 轮询 10s · 日报提醒每分钟判定（OW_NOTIFY=off 关停）');
  LOGAUDIT = logaudit.createMonitor({
    root: ROOT_DIR, home: config.paths().home, intervalMs: 60000,
    selfPid: process.pid,
    bridge: { pid: process.pid, port: PORTS[portIdx], startedAt: START_AT, version: BRIDGE_VERSION }
  });
  if (LOGAUDIT.start()) console.log('  日志审计：每 60s 扫描 ~/.open-workbench/logs · data/logaudit.js（OW_LOGAUDIT=off 关停）');
  if (staleSup.start()) {
    const c = staleSup.state(), r = staleSup.report();
    console.log('  数据自动更新：每 ' + Math.round(c.cadenceMs / 1000) + 's 巡检 · ' + r.activeWindow + ' 点时段 · 每日上限 '
      + r.maxAutoPerDay + ' 组 · 当前待补 ' + r.dueCount + ' 组（OW_STALE=off 关停）');
  }
  if (replyW.start()) {
    const c = replyW.state(), e = replySuggest.state(ROOT_DIR, { cfg: ((config.load() || {}).replyAi || {}).suggest });
    let de = c.decisionEngine;
    if (!de) { try { de = replyDecide.engine({ cfg: ((config.load() || {}).replyAi || {}).decision }); } catch (err) { de = null; } }
    const decideTxt = de && de.mode === 'off' ? '关闭'
      : (de && de.ready === false ? '△ 百炼决策未就绪（' + (de.note || '缺配置') + '），规则层兜底' : '百炼决策模型 ' + ((de && de.model) || ''));
    console.log('  待回复聚合：每 ' + Math.round(c.cadenceMs / 1000) + 's 一轮（微信 + 钉钉统一收件流 · 判定层 ' + decideTxt
      + ' · 建议展开时按需生成' + (e.available ? '，本机 QoderCLI' : '，△ 未检测到本机 QoderCLI，建议不可用')
      + ' · OW_REPLY_AI=off 关停）');
  }
  if (triageW.start()) {
    const c = triageW.state(), t = replyTriage.state(ROOT_DIR);
    console.log('  待回复识别：每 ' + Math.round(c.cadenceMs / 1000) + 's 一轮（规则预筛 + 批量本机模型判桶 · 每轮最多 '
      + c.maxPerRound + ' 条、按会话指纹缓存 · 驾驶舱「今日任务」'
      + (t.available ? '' : ' · △ 未检测到本机 QoderCLI，任务识别不可用')
      + ' · OW_TRIAGE=off 关停）');
  }
  if (crsW.start()) {
    const c = crsW.state();
    console.log('  报备缺口扫描：每 ' + Math.round(c.cadenceMs / 3600000) + 'h 一轮（群内模型诉求对齐报备单，'
      + '缺口只建草稿、单轮上限 ' + c.maxDrafts + ' 张 · 入队需人工确认 · OW_CRS_AI=off 关停）');
  }
  if (jobsW.start()) {
    const c = jobsW.state();
    console.log('  长任务队列：每 ' + Math.round(c.cadenceMs / 1000) + 's 巡检（资源租约 · 并发上限 ' + c.inflight + '+'
      + ' · OW_HOME/jobs.json · OW_JOBS=off 关停）');
  }
  if (watchdogW.start()) {
    const c = watchdogW.state();
    console.log('  进度看门狗：每 ' + Math.round(c.cadenceMs / 60000) + ' 分钟巡检（确定性 stalled 判定 · 结论进「必须你行动」· OW_WATCHDOG=off 关停）');
  }
  if (petSvc.start()) {
    const c = petSvc.worker.state();
    console.log('  小橙复盘：每 ' + Math.round(c.cadenceMs / 60000) + ' 分钟检查一次 · 每日 ' + c.at
      + ' 后复盘当天对话与手记（人设/技能提案待批 · OW_PET_EVOLVE=off 关停）');
  }
  const ms = mcpsvc.state();
  if (ms.enabled) console.log('  MCP 服务：POST /mcp/service（API KEY 接入 · ' + ms.tools + ' 个工具 · 有效 key ' + ms.keys.active + ' 个 · node scripts/mcpkeys.js 管理）');
  /* MCP 专用 listener（P2 部署形态）：config.mcp.service.port 设置即启用；主门仍是 API KEY，
   * 不依赖回环信任。非回环 bind 提醒走内网/反代 TLS。 */
  const msvc = ((config.load() || {}).mcp || {}).service || {};
  if (msvc.port) {
    const bind = msvc.bind || '127.0.0.1';
    mcpsvc.listen(bind, msvc.port).then(() => {
      console.log('  MCP 专用端口：http://' + bind + ':' + msvc.port + '/mcp/service（API KEY 接入）');
      if (!/^(127\.0\.0\.1|localhost|::1)$/.test(bind)) {
        console.log('  △ MCP 服务绑定非回环地址 ' + bind + '：请确保仅在内网暴露或经反代 TLS 终结');
      }
    }).catch(e => console.log('  △ MCP 专用端口 ' + msvc.port + ' 启动失败（/mcp/service 仍挂主桥）：' + String(e.message || e).slice(0, 120)));
  }
  console.log('[' + stamp() + '] ── Open Workbench · 本地触发桥 ──────────────────────');
  console.log('  http://127.0.0.1:' + PORTS[portIdx] + '   （仅本机回环；Ctrl-C 退出）· GET / 即站点首页（npm start --open）');
  console.log('  动作白名单：okr-ai / refresh / sync-dry / sync-confirm · 账号 / 个人中心 / 系统设置');
  console.log('  微信分身：/waker/* 绑定 QoderWake Waker（草稿 / 接管发送）· /wechat/* 本机扫描与密钥向导 · 绑定库 ' + path.basename(String(wakerSvc.state().store.file || '')));
  console.log('  当前用户：' + (a ? a.empId : '未登录（页面右上角「登录」→ 个人中心）') + ' · 用户空间 ' + config.paths().home);
  console.log('  桥退出后页面自动降级为终端命令提示，纯静态行为不受影响。');
  /* 多实例遮蔽护栏：pid 文件记录在册实例；旧桥仍存活时提示（它可能占着默认端口，
   * 让页面连到旧目录的桥上执行动作）。写失败不阻塞桥启动。 */
  try {
    const old = JSON.parse(fs.readFileSync(PID_FILE, 'utf8'));
    if (old && Number(old.pid) && Number(old.pid) !== process.pid) {
      let alive = false;
      try { process.kill(Number(old.pid), 0); alive = true; } catch (e) { alive = e.code === 'EPERM'; }
      if (alive) console.log('  △ 检测到另一个桥实例仍在运行（pid ' + old.pid + '，端口 ' + (old.port || '?') + '，起于 ' + (old.startedAt || '?') + '）；'
        + '页面只认属于本工作台目录的桥，若动作未生效请退出旧实例（kill ' + old.pid + '）后重启。');
    }
  } catch (e) { /* 无 pid 文件或内容不合法：首启或残留，无需提示 */ }
  try {
    fs.mkdirSync(path.dirname(PID_FILE), { recursive: true });
    fs.writeFileSync(PID_FILE, JSON.stringify({ pid: process.pid, port: PORTS[portIdx], startedAt: START_AT, rootHash: site.rootHash(ROOT_DIR) }));
  } catch (e) { console.log('  △ pid 文件写入失败（不影响功能）：' + String(e.message || e).slice(0, 100)); }
  /* npm start（--open）：起桥即用系统浏览器打开托管首页（file:// 双击之外的正式入口） */
  if (process.argv.includes('--open')) {
    const url = 'http://127.0.0.1:' + PORTS[portIdx] + '/';
    platform.openExternal(url).then(r => { if (!r.ok) console.log('  △ 无法自动打开浏览器，手动访问 ' + url); });
  }
});
function cleanupPid() {
  try { mcpsvc.stop(); } catch (e) { /* 已停 */ }
  if (NOTIFIER) { try { NOTIFIER.stop(); } catch (e) { /* 已停 */ } }
  try {
    const cur = JSON.parse(fs.readFileSync(PID_FILE, 'utf8'));
    if (cur && Number(cur.pid) === process.pid) fs.unlinkSync(PID_FILE);
  } catch (e) { /* 已删 / 他人持有 / 无文件 */ }
  if (WAKE_PROXIES) { try { WAKE_PROXIES.close(); } catch (e) { /* 已闭 */ } }
}
/* SIGTERM 是 launchd 停桥走的路径，必须与 SIGINT 同样停全所有常驻 worker（含微信同步与过期监督器） */
/* 包注销可能因单包 dispose 抛错中断退出流程，统一收口在 helper 里（stopAll 保持无嵌套花括号） */
const disposePacks = () => { try { packsHost.disposeAll(); } catch (e) { /* 包已摘表 */ } };
const stopAll = () => { evhost.stop(); consumer.stop(); twinFeed.stop(); todayScan.stop(); taskAi.stop(); dttask.stop(); wlive.stop(); wxSync.stop(); staleSup.stop(); replyW.stop(); triageW.stop(); crsW.stop(); jobsW.stop(); watchdogW.stop(); petSvc.stop(); wakerAutoSvc.stop(); wechatSvc.close(); wakerSvc.close(); if (LOGAUDIT) LOGAUDIT.stop(); disposePacks(); };
process.on('SIGINT', () => { stopAll(); cleanupPid(); process.exit(0); });
process.on('SIGTERM', () => { stopAll(); cleanupPid(); process.exit(0); });
process.on('exit', () => { stopAll(); cleanupPid(); });
/* 包后端激活放在 listen 之后：加载失败只记日志并隔离该包，不阻断桥与其他包 */
server.on('listening', () => {
  try {
    const r = packsHost.activateAll();
    if (r.activated.length) console.log('  pack 后端：' + r.activated.join('、') + ' 已激活');
  } catch (e) { console.log('  △ pack 宿主启动异常（不影响桥）：' + redact(String((e && e.message) || e)).slice(0, 120)); }
});
server.listen(PORTS[0], '127.0.0.1');
