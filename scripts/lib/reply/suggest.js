'use strict';
/*
 * Open Workbench · 待回复 AI 建议生成（本机 QoderCLI 专用通道）
 *
 * 隐私红线（与需求约定一致，不可放宽）：
 *   1. 只走本机 QoderCLI —— ai.ask(prompt, {engine:'qodercli', localOnly:true})。
 *      本机引擎缺失即硬失败 code='no_local_engine'，绝不回落 DashScope（不是降级，是拒绝）。
 *   2. 消息正文不落盘；建议草稿按用户要求（2026-10-18）落本机 sqlite（reply/store.js，OW_HOME 内 0600），
 *      但只存结论与元数据、不存输入上下文。进程内 LRU（cap 30 / TTL 10min / key = 会话指纹）是热缓存，
 *      未命中再按 fp 回草稿库，两者都不重复调模型。
 *      报备诉求（2026-10-28）另外只存结构化字段（模型/额度/原因/场景 ≤60 字，store 的 crs 列），
 *      同样不含原文；客户名、bpid、UID 不落库，建草稿时按客户档案现查。
 *   3. 日志只记 hash + 长度 + 耗时，不记正文；prompt 经 stdin 传给子进程（ai.js 已改），不出现在 ps argv。
 *   4. 生成侧不发送 —— 这里只产出文本；发送是独立通道（reply/send.js，仅钉钉，需人在页面上逐条确认）。
 *
 * 额度：不设上限（2026-10-19 用户拍板「不要有AI额度限制」——客户问题等不起额度闸门）；
 * 仍保留免打扰时段不生成（沿用消息中心 quietHours 口径）与并发/队列护栏。
 *
 * 上下文来源不在候选文件里（那里刻意不存正文），而是每次现取：
 *   微信 —— context.js 直读本机解密库该会话最近 N 条；
 *   钉钉 —— context.js 走 dws chat +chat-messages 按 openConversationId 现取（只在人点开时拉一次，
 *           绝不进 60s 聚合轮询）；拉不到才退回快照元数据，并由 gaps 如实标出上下文有限。
 * 生成前另有上下文增强（enrich.js，2026-10-19）：客户画像 / 客户组织架构 / 本体找人 / 产品知识库片段，
 *   输入只取白名单落盘字段（会话名/客户键），聊天正文不进查询词；kb 段默认关、设置页逐源开。
 *   本体名单与模型回的 atNames 校验后成为 atList（带 openDingTalkId 者可真 @），随应答回页面。
 */
const fs = require('fs');
const path = require('path');

const ai = require('../ai');
const prompts = require('../prompts');
const persona = require('../persona');
const replyIndex = require('./index');
const store = require('./store');
const context = require('./context');
const enrich = require('./enrich');
const notify = require('../notify');
const F = require('../../../assets/models/crs-file-model');

const DEF = Object.freeze({
  timeoutMs: 120000,
  maxMsgs: 20,
  maxChars: 4000,
  clipPerMsg: 400,
  lruCap: 30,
  lruTtlMs: 600000,        /* 10min：对话一推进指纹就变，缓存只为「反复展开同一条」省一次模型调用 */
  maxTextChars: 600,
  maxParallel: 3,          /* 本机模型同时生成几条建议（2026-10-21 用户拍板 3 路并行） */
  maxQueue: 9,             /* 排队上限：3 路在跑时最多再等 9 条（三波），与页面 600s 等待上限对齐 */
  dtFetch: true,           /* 钉钉上下文走 dws 现取（context.dingtalkFetch）；关掉则只用快照元数据 */
  skill: null              /* 技能复用通道：需 config.ai.skillReuse 打开且在白名单内，ai.skillAllowed 会再判一次 */
});
const TONES = ['正式', '平实', '简短'];

/* ---------------- 进程内 LRU（唯一存放建议正文的地方） ---------------- */
const lru = new Map();          /* fp -> entry；Map 保序，超限淘汰最早插入的 */
const inflight = new Map();     /* fp -> Promise，同一会话并发请求只跑一次模型 */
let pending = 0;                /* 已接受、尚未开跑的排队数（不含已在跑的） */
let active = 0;                 /* 正在生成的数量，上限 cfg.maxParallel */
const waiters = [];             /* 等待槽位的启动函数：并发满了才排队，不直接拒绝 */

function lruGet(fp, nowMs) {
  const e = lru.get(fp);
  if (!e) return null;
  if (nowMs - e.at > DEF.lruTtlMs) { lru.delete(fp); return null; }
  lru.delete(fp); lru.set(fp, e);   /* 命中即移到队尾 */
  return e;
}
function lruSet(fp, entry) {
  lru.set(fp, entry);
  while (lru.size > DEF.lruCap) lru.delete(lru.keys().next().value);
}
function reset() { lru.clear(); inflight.clear(); pending = 0; active = 0; waiters.length = 0; }

/* ---------------- 现场取上下文所需的源数据 ---------------- */
function readJson(fp) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; } }
function extraOf(root, item) {
  const dataDir = path.join(root, 'data');
  if (item.channel === 'wechat') {
    const wxDoc = readJson(path.join(dataDir, 'wechat.json'));
    /* 认「我」用 wxid 而不是显示名：消息表里的发送者是 wxid，拿显示名比对永远匹配不上 */
    return { meWxid: ((wxDoc || {}).me || {}).wxid || '' };
  }
  const dtDoc = readJson(path.join(dataDir, 'dingtalk-today.json'));
  const list = ((dtDoc || {}).conversations) || [];
  const conv = list.filter(function (c) {
    return c && String(c.id || '') === String(item.convId);
  })[0] || null;
  /* meNames 供 dws 现取时判定哪条是我发的（快照只发布显示名，不发布我的 id） */
  return { conv: conv, meNames: (((dtDoc || {}).me) || {}).names || [] };
}

/* ---------------- 输出整形 ---------------- */
/* 报备诉求（2026-10-28）：只留可建单的结构化字段，客户名/UID/bpid 一律不取（建草稿时按客户键现查）。
 * 模型 + 至少一个额度数字才算可用，否则返回 null——页面不出「生成报备草稿」，避免空卡。 */
function shapeCrs(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const n = F.normalizeForm(raw);
  const out = {};
  if (n.model) out.model = n.model;
  ['rpm', 'tpm', 'concurrency', 'queueTask', 'dailyTokens'].forEach(function (k) {
    if (n[k] != null && Number(n[k]) > 0) out[k] = Number(n[k]);
  });
  if (n.reasonCategory) out.reasonCategory = n.reasonCategory;
  if (n.scenario) out.scenario = F.clip(n.scenario, 60);
  if (n.expectedRampUpTime) out.expectedRampUpTime = n.expectedRampUpTime;
  return F.hasQuota(out) && out.model ? out : null;
}

function shapeResult(raw, ms, engine, viaSkill) {
  const data = ai.parseJsonText(raw) || {};
  const wantReply = data.needReply !== false && data.needReply !== 'false';
  /* 模型偶尔把 markdown 前缀或称呼塞进来：提示词已禁，这里再兜一层，保证复制即可发 */
  const text = String(data.text == null ? '' : data.text).trim().replace(/^[#>*\-\s]+/, '').slice(0, DEF.maxTextChars);
  const gaps = Array.isArray(data.gaps)
    ? data.gaps.map(g => String(g).slice(0, 80)).filter(Boolean).slice(0, 5) : [];
  /* @求助对象：模型给名字，调用方再对照本体名单校验并补 openDingTalkId */
  const atNames = Array.isArray(data.atNames)
    ? data.atNames.map(n => String(n == null ? '' : n).replace(/^@/, '').trim().slice(0, 20)).filter(Boolean).slice(0, 2) : [];
  return {
    needReply: wantReply && !!text,
    text: wantReply ? text : '',
    tone: TONES.indexOf(String(data.tone)) >= 0 ? String(data.tone) : '',
    reason: String(data.reason == null ? '' : data.reason).slice(0, 160),
    gaps: gaps,
    atNames: wantReply ? atNames : [],
    crs: shapeCrs(data.crs),
    ms: ms, engine: engine || 'qodercli', viaSkill: !!viaSkill
  };
}

function cfgOf(opts) { return Object.assign({}, DEF, (opts || {}).cfg || {}); }

/* 个人上下文取词：会话名/标题 + 最近两条（记忆选取纯本机；kb 层被 localOnly 硬禁，查询不出机） */
function ctxQuery(item, msgs) {
  const tail = msgs.slice(-2).map(function (m) { return String((m && (m.text || m.content || m.summary)) || ''); }).join(' ');
  return [item.title, item.conv, item.convId].filter(Boolean).join(' ') + ' ' + tail;
}

/* ---------------- 主流程 ---------------- */
/* 生成一条建议。返回：
 *   {ok:true, id, fp, cached, needReply, text, tone, reason, gaps, ms, engine, viaSkill, partial, contextMsgs}
 *   {ok:false, id?, code:'not_found'|'no_local_engine'|'no_context'|'rate_limited'|'quiet_hours'|'ai_error', note}
 */
async function suggest(root, id, opts) {
  const o = opts || {};
  const cfg = cfgOf(o);
  const nowFn = o.now || Date.now;
  const nowMs = nowFn();
  const log = typeof o.log === 'function' ? o.log : null;
  const AI = o.ai || ai;
  const CTX = o.context || context;
  const engFn = o.engines || (AI.engines ? () => AI.engines() : () => ai.engines());
  const fail = (code, note, patch) => {
    if (patch) replyIndex.setState(root, id, patch);
    return { ok: false, id: id, code: code, note: note };
  };

  const doc = replyIndex.load(root);
  const item = ((doc && doc.items) || []).filter(x => x && x.id === id)[0];
  if (!item) return fail('not_found', '候选不存在或已过期，请刷新待回复清单');

  /* 缓存命中：同一条反复展开不重复烧模型（指纹随对话推进而变，不会给旧答复）。
   * again=true（页面「换一个」）跳过读取但仍写入——否则点了也只拿回同一段文本。 */
  const hit = o.again ? null : lruGet(item.fp, nowMs);
  if (hit) {
    const c = Object.assign({ ok: true, id: id, fp: item.fp, cached: true }, hit);
    delete c.at;
    return c;
  }
  /* 进程重启后 LRU 空了，但草稿库按 fp 存着：同一 fp 意味着对话没推进，草稿仍然对得上，
   * 直接回库里的（不调模型）。「换一个」(again) 跳过这条路径重新生成。 */
  if (!o.again) {
    const ST = o.store || store;
    const row = ST.latestForFp ? ST.latestForFp(item.fp) : null;
    if (row) {
      lruSet(item.fp, row);
      const c = Object.assign({ ok: true, id: id, fp: item.fp, cached: true }, row);
      delete c.at;
      return c;
    }
  }

  /* 免打扰时段：与消息中心同口径，夜间不自动生成 */
  if (notify.inQuiet(notify.loadConfig(root), new Date(nowMs))) {
    return fail('quiet_hours', '当前处于免打扰时段，未生成建议');
  }

  /* 回复工作流（2026-10-24）：先解析这条会话命中哪类 workflow，再按该类的行为开关生成。
   * 分类来源 = 分类库 fp 命中 > 规则关键词 > 兜底类（lib/reply/workflow.js resolveFor）。
   * act.engine='cloud'（须 cloudAck 已确认）时本条走 DashScope——这是用户逐类显式开云的
   * 唯一例外，config 的 reply-workflows.json 里留痕；其余仍硬锁本机 QoderCLI。 */
  let wflow = null;
  try {
    wflow = (o.wflow || require('./workflow').resolveFor(item, { store: o.store || store })) || null;
  } catch (e) {
    if (log) log('reply.wflow fail ' + String((e && e.message) || e).slice(0, 80));
  }
  const cloud = !!(wflow && wflow.act && wflow.act.engine === 'cloud');

  /* 微信会话已绑定 Waker 时，以 Waker 为拟稿引擎（QoderWake 是数字员工的事实源）。
   * 绑定是用户显式选择，优先于分类里的云端开关——已绑定的会话不走 DashScope。 */
  let wakerB = null;
  if (item.channel === 'wechat' && o.waker && typeof o.waker.bindingFor === 'function') {
    try { wakerB = o.waker.bindingFor(item.convId); } catch (e) { wakerB = null; }
  }

  /* 本机引擎缺失即硬失败 —— 不回落云端（云只在某类 workflow 显式开云时可用）；
   * 会话绑了 Waker 时由 Waker 拟稿，不要求本机 QoderCLI。 */
  const eng = engFn() || {};
  if (!cloud && !wakerB && !eng.qodercli) {
    return fail('no_local_engine', '未检测到本机 QoderCLI；建议回复只走本机模型，不回落云端');
  }

  const thread = await CTX.threadOf(item, extraOf(root, item),
    { maxMsgs: cfg.maxMsgs, maxChars: cfg.maxChars, clipPerMsg: cfg.clipPerMsg, dtFetch: cfg.dtFetch, run: o.runDws });
  const msgs = (thread && thread.messages) || [];
  if (!msgs.length) {
    return fail('no_context', (thread && thread.note) || '取不到该会话的上下文',
      { suggested: 'failed', note: (thread && thread.note) || '取不到上下文' });
  }

  /* 上下文增强（2026-10-19）：客户画像 + 组织架构 + 本体找人 + 产品知识库检索。
   * 全部输入只取白名单落盘字段（会话名/客户键/本体图/画像快照），聊天正文不进查询词；
   * kb 段默认关（config replyAi.context.kb），开了也是查询词出机、结果进 prompt，不落盘。
   * 工作流逐类覆盖（2026-10-24）：命中类的 act.kb/profile/org/who 为 true/false 时强制改写
   * 全局开关（null = 跟全局）。增强是旁路：失败就退回纯线程上下文，不挡生成。 */
  let ctxCfg = o.ctxCfg || null;
  if (wflow && ctxCfg) {
    const over = {};
    const map = { kb: 'enabled', profile: 'profile', org: 'org', who: 'who' };
    /* enrich 的 cfg 键：kb 段是 {enabled,sources}；profile/org/who 目前恒开，这里只透传 kb 覆盖，
     * who 关掉时事后从 atPool 过滤——enrich 本身没有这四个总开关，别硬塞不认识的键 */
    if (wflow.act.kb === false) over.kb = { enabled: false, sources: [] };
    else if (wflow.act.kb === true && ctxCfg.kb && Array.isArray(ctxCfg.kb.sources)) over.kb = { enabled: true, sources: ctxCfg.kb.sources };
    if (Object.keys(over).length) ctxCfg = Object.assign({}, ctxCfg, over);
  }
  let ctxX = { text: '', who: [], kbHits: [], flags: {} };
  try {
    ctxX = await enrich.enrich(root, item, { cfg: ctxCfg, kbSearch: o.kbSearch }) || ctxX;
  } catch (e) {
    if (log) log('reply.enrich fail ' + String((e && e.message) || e).slice(0, 80));
  }
  if (wflow && wflow.act.who === false) ctxX.who = [];   /* 该类不需要找人：@池清空 */
  /* 本体名单 → 可@对象：openDingTalkId 只能来自近期群消息的发言人映射（仅内存）；
   * 名单里没在群里发过言的人保留 name（生成侧仍可提及，真 @ 由发送侧兜底解析或放弃） */
  const senderIds = (thread && thread.senderIds) || {};
  const atPool = (ctxX.who || []).map(function (w) {
    return { name: String(w.name || ''), via: String(w.via || ''), dtId: String(senderIds[w.name] || '') };
  }).filter(w => w.name);
  const nameMatch = (a, b) => a === b || (a && b && (a.indexOf(b) >= 0 || b.indexOf(a) >= 0));

  /* 同一 fp 并发只跑一次；并发槽位满则排队，排队也满了才回 rate_limited */
  if (inflight.has(item.fp)) return inflight.get(item.fp);
  if (pending >= cfg.maxQueue) return fail('rate_limited', '排队中的建议太多，稍后再点一次');

  const skill = AI.skillAllowed ? AI.skillAllowed(cfg.skill) : ai.skillAllowed(cfg.skill);
  const run = async function () {
    /* 命中工作流的专属要求（可信指令）注入模板 {{wfRules}} 位——必须排在不可信素材之前，
     * 模板里已按此放置；字数上限 {{maxChars}} 同样来自该类配置 */
    const wfVars = {
      context: ctxX.text || '',
      wfRules: (wflow && wflow.rules) ? '\n' + wflow.rules.trim() + '\n' : '',
      maxChars: String((wflow && wflow.maxChars) || 200)
    };
    const pctx = persona.contextSync(ctxQuery(item, msgs), { localOnly: true });
    const t0 = nowFn();
    let r = null;
    if (wakerB) {
      /* Waker 拟稿：上下文线程与工作流要求一并交给 QoderWake，由数字员工按其能力出草稿。
       * Waker 自带会话与知识，不要求 QoderCLI；输出仍只是一段文本，发送另走人工。 */
      try {
        const wr = await o.waker.draftFor({
          convId: item.convId, convName: item.convName, kind: item.single ? 'private' : 'group',
          msgs: msgs, rules: (wflow && wflow.rules) || '',
          maxChars: (wflow && wflow.maxChars) || 200,
          contextText: ctxX.text || '',
          again: !!o.again
        });
        if (wr.ok) r = { ok: true, text: wr.text, waker: wr.waker, cached: !!wr.cached };
        else r = { ok: false, code: wr.code || 'waker_error', note: wr.note };
      } catch (e) {
        r = { ok: false, code: 'waker_error', note: String((e && e.message) || e).slice(0, 200) };
      }
    } else {
      const body = prompts.get('reply.suggest').render(wfVars, CTX.render(msgs));
      try {
        if (cloud) {
          /* 该类显式开云（cloudAck 已确认）：走 DashScope 兼容接口，模型/温度/超时逐类覆盖。
           * 仍不落盘不进日志；llm 覆盖只在本条请求内生效，不改全局 llmCfg */
          const over = {};
          if (wflow.act.model) over.model = wflow.act.model;
          const askOpts = {
            engine: 'dashscope', timeoutMs: (wflow.act.timeoutMs || cfg.timeoutMs),
            temperature: wflow.act.temperature == null ? undefined : wflow.act.temperature, llm: over
          };
          r = await AI.ask(body, askOpts);
        } else {
          r = await AI.ask(body, { engine: 'qodercli', localOnly: true, timeoutMs: cfg.timeoutMs, skill: skill, context: pctx });
        }
      } catch (e) {
        r = { ok: false, note: String((e && e.message) || e).split('\n')[0].slice(0, 200) };
      }
    }
    const ms = Math.max(0, nowFn() - t0);

    if (!r || !r.ok) {
      const code = (r && r.code) === 'no_local_engine' ? 'no_local_engine'
        : (r && r.code) === 'waker_error' ? 'waker_error'
          : wakerB ? 'waker_error' : 'ai_error';
      /* 失败详情可能回显 prompt 片段，只落状态位不落 note 全文 */
      replyIndex.setState(root, id, { suggested: 'failed', engineMs: ms, note: code });
      if (log) log('reply.suggest fail ' + code + ' ms=' + ms + ' msgs=' + msgs.length + (wakerB ? ' waker=1' : ''));
      return { ok: false, id: id, code: code, note: (r && r.note) || '生成失败' };
    }

    let shaped, wakerMeta = null;
    if (wakerB) {
      shaped = {
        needReply: true, text: String(r.text || '').slice(0, DEF.maxTextChars),
        tone: '', reason: '', gaps: [], atNames: [], crs: null,
        ms: ms, engine: 'waker', viaSkill: false
      };
      wakerMeta = r.waker && r.waker.agentId
        ? { agentId: r.waker.agentId, name: r.waker.name || '' }
        : { agentId: wakerB.wakerAgentId, name: wakerB.wakerName || '' };
    } else {
      shaped = shapeResult(r.text, ms, r.engine || (cloud ? 'dashscope' : 'qodercli'), skill);
    }
    if (wflow && wflow.tone && !shaped.tone) shaped.tone = wflow.tone;   /* 类默认语气：模型没给时兜底 */
    /* 模型给的 @ 名字必须命中本体名单（防编造）；对上近期发言人 id 的才能真 @，
     * 只有名字的条目由页面提示「无法真 @，仅文本提及」 */
    const atList = (shaped.atNames || []).map(function (n) {
      const hit = atPool.find(w => nameMatch(w.name, n));
      return hit ? { name: hit.name, via: hit.via, dtId: hit.dtId } : null;
    }).filter(Boolean).slice(0, 2);
    delete shaped.atNames;
    /* 上下文注入摘要（不含内容，只给计数）：页面在建议区交代「这次 AI 看到了什么」 */
    const ctxMeta = {
      profile: !!ctxX.flags.profile, org: !!ctxX.flags.org,
      kb: (ctxX.kbHits || []).length, who: atPool.length, partial: !!(thread && thread.partial)
    };
    /* 缓存时间戳必须和 lruGet 的比对用同一个时钟，否则注入 now 时 TTL 判定会错 */
    const at = nowFn();
    const wfMeta = wflow ? { wf: wflow.wf, wfName: wflow.wfName, via: wflow.via, engine: wakerB ? 'waker' : (cloud ? 'cloud' : 'local') } : null;
    lruSet(item.fp, Object.assign({ at: at, partial: !!(thread && thread.partial), contextMsgs: msgs.length },
      shaped, { atList: atList, ctx: ctxMeta, wf: wfMeta, waker: wakerMeta }));
    /* 模型判「无需回复」就记进状态位：worker 下一轮起不再为这条发提醒（用户原话：
     * 只是正常问候、没有事件需要跟进的无需提醒）；判过需跟进的则清掉旧标记 */
    replyIndex.setState(root, id, { suggested: 'ready', engineMs: ms, note: null, noFollow: !shaped.needReply });
    /* 草稿入库（用户要求：生成过的任何 AI 建议都落本地 sqlite）。只存结论不存输入上下文；
     * 入库失败不影响本次返回 */
    try {
      (o.store || store).record(Object.assign({ id: id, fp: item.fp, channel: item.channel, convId: item.convId,
        convName: item.convName, at: at }, shaped));
    } catch (e) { /* 存储是旁路 */ }

    if (log) log('reply.suggest ok hash=' + replyIndex.sha(shaped.text, 12) + ' len=' + shaped.text.length
      + ' ms=' + ms + ' msgs=' + msgs.length + (thread && thread.partial ? ' partial=1' : '')
      + ' ctx=' + [ctxMeta.profile ? 'p' : '', ctxMeta.org ? 'o' : '', ctxMeta.kb ? 'k' + ctxMeta.kb : '', ctxMeta.who ? 'w' + ctxMeta.who : ''].filter(Boolean).join('')
      + (wflow ? ' wf=' + wflow.wf + '/' + wflow.via + (cloud ? '/cloud' : '') : '')
      + (atList.length ? ' at=' + atList.map(x => x.dtId ? 1 : 0).join('') : ''));
    return Object.assign({ ok: true, id: id, fp: item.fp, cached: false,
      partial: !!(thread && thread.partial), contextMsgs: msgs.length }, shaped, { atList: atList, ctx: ctxMeta, wf: wfMeta, waker: wakerMeta });
  };

  /* 并发池：最多 maxParallel 条同时生成；超出的排队，前一条结束（成功或失败）后自动补位。
   * 同一 fp 仍由 inflight 单飞，并发的「换一个」不会重复烧模型。 */
  const max = Math.max(1, Math.floor(Number(cfg.maxParallel) || DEF.maxParallel));
  pending += 1;
  const p = new Promise(function (resolve, reject) {
    const start = function () {
      active += 1;
      pending = Math.max(0, pending - 1);
      Promise.resolve().then(run).then(resolve, reject).then(function () {
        active = Math.max(0, active - 1);
        const next = waiters.shift();
        if (next) next();
      });
    };
    if (active < max) start(); else waiters.push(start);
  });
  inflight.set(item.fp, p);
  p.then(function () { inflight.delete(item.fp); }, function () { inflight.delete(item.fp); });
  return p;
}

/* 供页面与 /freshness 显示：本机引擎在不在、缓了几条 */
function state(root, opts) {
  const cfg = cfgOf(opts);
  const eng = ((opts || {}).engines ? opts.engines() : ai.engines()) || {};
  const skill = ai.skillAllowed(cfg.skill);
  const W = (opts && opts.waker) || null;
  const ws = W && typeof W.state === 'function' ? W.state() : null;
  return {
    available: !!eng.qodercli,          /* 为 false 时前端整块不渲染（未配置即隐藏） */
    engine: eng.qodercli ? 'qodercli' : null,
    dashscopeAllowed: false,            /* 明确对前端声明：该场景永不走云端 */
    cached: lru.size, inflight: inflight.size,
    parallel: Math.max(1, Math.floor(Number(cfg.maxParallel) || DEF.maxParallel)),
    active: active, queued: pending,
    skillReuse: skill || null, lruTtlMs: DEF.lruTtlMs,
    /* Waker 拟稿能力位：绑定了 Waker 的微信会话由 QoderWake 出草稿，不依赖本机 QoderCLI */
    waker: ws ? {
      available: !!ws.available,
      bindings: Number((ws.store && ws.store.counts && ws.store.counts.bindings) || 0)
    } : null
  };
}

module.exports = {
  suggest, state, shapeResult, reset, extraOf,
  DEF, TONES, deps: { ai, context, prompts, notify, replyIndex }
};
