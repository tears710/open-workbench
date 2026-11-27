'use strict';
/*
 * Open Workbench · 待回复 → 当日任务项 识别层（2026-10-20）
 *
 * 用户原话：「聊天里的待回复太多了，需要将待回复内容识别一下，形成任务项：哪些客户的问题没有人跟进，
 * 哪些客户问题需要我介入，有些@我但是有其他人支持了的也不需要我回复，形成当日任务项放到驾驶舱。」
 *
 * 两层识别（用户拍板「规则预筛 + 批量本机 AI」）：
 *   ① 规则层（零模型成本）：只砍**确定**的——内部群、同事单聊、机器人播报、已判寒暄；
 *      拿不准一律交给第二层。规则只降噪声，绝不下「不用管客户」的结论。
 *   ② 模型层：余下会话现取线程、按 chunkSize 条一批送本机 QoderCLI 判桶。
 *      规则算出的线索（客户最后一条之后我方有没有人回应、发言人属我方还是客户方）写进批次素材，
 *      由模型结合正文判断——「同事说了句话」不等于「已支持到位」，占位式回应不算。
 *
 * 桶口径：me＝需我介入，nobody＝客户问题我方无人实质回应且本该别人接手（附建议接手人），
 *         handled＝他人已支持到位（含「@我但有人代答」），none＝通知/寒暄/在等对方，
 *         internal＝内部群与同事单聊（仅规则层产出）。驾驶舱只把 nobody / me 摊成任务卡。
 *
 * 隐私红线（与 suggest.js 同口径，不可放宽）：
 *   · 只走本机 QoderCLI，localOnly:true；引擎缺失即硬失败 no_local_engine，绝不回落云端；
 *   · 会话正文只在内存里流转：拼进 prompt 走 stdin 给子进程，不落盘、不进日志（日志只记计数与 hash）；
 *   · 判定**结论**（桶/标题/理由/建议接手人）落 OW_HOME sqlite 的 triage 表（0600、仓库外、上限裁旧），
 *     不存输入上下文——与建议草稿库同一套边界；结论不进 data/ 快照；
 *   · owner 只能从本体派生的「可指派」名单里原样照抄，模型给名单外的名字一律丢弃（防编造派活）。
 *
 * 成本控制：判定按会话指纹 fp 缓存（对话一推进 fp 变才重判），每轮最多 maxPerRound 条、
 * 每批 chunkSize 条会话共用一次模型调用；钉钉取线程要跑 dws 子进程，故串行且只在识别轮里发生，
 * 绝不进 60s 的候选聚合轮询。
 */
const fs = require('fs');
const path = require('path');

const ai = require('../ai');
const prompts = require('../prompts');
const persona = require('../persona');
const notify = require('../notify');
const replyIndex = require('./index');
const store = require('./store');
const context = require('./context');
const enrich = require('./enrich');

const DEF = Object.freeze({
  maxPerRound: 12,       /* 每轮最多送模型判定的会话数 */
  chunkSize: 6,          /* 每次模型调用带几条会话 */
  timeoutMs: 180000,
  maxMsgs: 10,           /* 每条会话进 prompt 的消息条数（判定要的是「谁在谁之后说了什么」，不用长历史） */
  maxChars: 1200,        /* 每条会话进 prompt 的字符预算 */
  clipPerMsg: 300,
  maxWho: 4,             /* 每条会话的可指派名单上限 */
  dtFetch: true,
  skill: null
});
/* internal 只由规则层产出：模型的桶集合固定为前四个，多出来的值一律当解析失败 */
const BUCKETS = ['me', 'nobody', 'handled', 'none', 'internal'];
const AI_BUCKETS = ['me', 'nobody', 'handled', 'none'];
const ACTIONABLE = ['nobody', 'me'];
const BUCKET_LABEL = Object.freeze({
  nobody: '无人跟进', me: '需我介入', handled: '他人已支持', none: '无需任务', internal: '内部沟通'
});

/* ---------------- 规则层：只砍确定的 ---------------- */
const CUST_PREFIX_RE = /^【客】/;
const INTERNAL_PREFIX_RE = /^【内】|^【内部】/;
const INTERNAL_NAME_RE = /(内部|内训|周会|例会|晨会|复盘|测试群|项目组内)/;
const COLLEAGUE_RE = /^(阿里云|阿里巴巴|示例集团)/;
const ROLE_TAG_RE = /[-·—](BTE|TAM|SA|CSM|PDSA|AE|架构师|售前|售后|交付)[-·—]/i;
const BOT_NAME_RE = /(工作汇报|日报提醒|日志|通知|助手|机器人|服务窗|小蜜|播报|告警|监控|系统消息|审批|考勤)/;

function readJson(fp) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; } }
function uniq(a) { return Array.from(new Set(a.filter(Boolean))); }
function clip(s, n) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

/* ---------------- 发言人归属（我方 / 客户方） ----------------
 * 判定「有没有人跟进」的前提是分得清谁是我方。四条来源，都不猜：
 *   ① 本体 person.role：be / collaborator = 我方，contact = 客户方；
 *   ② 钉钉快照该会话的 btePersons（该客户的 BTE，权威）；
 *   ③ 客户组织架构导入表里的人名 = 客户方；
 *   ④ 显示名形态：以「阿里云/阿里巴巴」开头，或带 -BTE- / -TAM- / -SA- 这类岗位标记 = 我方。
 * 分不出来的记 unknown，如实写进素材让模型自己看名字判——宁可说「身份未定」也不硬归边。 */
function ontologyOf(root) {
  const eff = readJson(path.join(root, 'data', 'ontology_effective.json'));
  if (eff && eff.objects) return eff;
  return readJson(path.join(root, 'data', 'ontology_graph.json'));
}
function custOrgNames(root) {
  const doc = readJson(path.join(root, 'data', 'cust_org.json'));
  const map = (doc && doc.customers) || {};
  const out = {};
  for (const k of Object.keys(map)) {
    const items = (map[k] && map[k].items) || [];
    out[k] = new Set(items.map(r => String((r && r.name) || '').trim()).filter(Boolean));
  }
  return out;
}
/* 每轮建一次：本体 758KB 解析一次够用，别按会话反复读盘 */
function sideCtx(root, opts) {
  const o = opts || {};
  const g = o.graph !== undefined ? o.graph : ontologyOf(root);
  const ours = new Set(), cust = new Set();
  for (const p of Object.values((g && g.objects) || {})) {
    if (!p || p.type !== 'person' || p.role === 'me') continue;
    const n = String(p.name || '').trim();
    if (!n) continue;
    if (p.role === 'be' || p.role === 'collaborator') ours.add(n);
    else if (p.role === 'contact') cust.add(n);
  }
  const dt = o.dt !== undefined ? o.dt : readJson(path.join(root, 'data', 'dingtalk-today.json'));
  const wx = o.wx !== undefined ? o.wx : readJson(path.join(root, 'data', 'wechat.json'));
  const wxMe = (wx || {}).me || {};
  const meNames = uniq([].concat((((dt || {}).me) || {}).names || [], [wxMe.name, wxMe.nickname]));
  const convOurs = {};
  for (const c of ((dt || {}).conversations) || []) {
    if (!c || !Array.isArray(c.btePersons) || !c.btePersons.length) continue;
    convOurs[String(c.id || '')] = new Set(c.btePersons.map(x => String(x || '').trim()).filter(Boolean));
  }
  return { ours, cust, meNames, convOurs, org: o.org !== undefined ? o.org : custOrgNames(root) };
}
/* 会话级归属表：把该会话的 BTE 与客户组织架构人名并进来 */
function sideFor(item, s) {
  const org = new Set();
  for (const k of (item && item.custKeys) || []) for (const n of (s.org[k] || [])) org.add(n);
  return {
    meNames: s.meNames, ours: s.ours, cust: s.cust,
    convOurs: s.convOurs[String((item && item.convId) || '')] || new Set(), org: org
  };
}
function sideOf(name, sc) {
  const n = String(name || '').trim();
  if (!n) return 'unknown';
  if ((sc.meNames || []).indexOf(n) >= 0) return 'me';
  if (sc.convOurs.has(n) || sc.ours.has(n) || COLLEAGUE_RE.test(n) || ROLE_TAG_RE.test(n)) return 'ours';
  if (sc.org.has(n) || sc.cust.has(n)) return 'customer';
  return 'unknown';
}
const SIDE_LABEL = { me: '我', ours: '我方', customer: '客户方', unknown: '身份未定' };

/* 规则命中：返回桶与依据；返回 null 表示规则不敢判，交给模型 */
function ruleOf(item, s) {
  const name = String((item && item.convName) || '');
  if (replyIndex.isNoFollow(item)) return { bucket: 'none', why: '纯寒暄或已判无需跟进' };
  if (BOT_NAME_RE.test(name) && item.single) return { bucket: 'none', why: '系统通知 / 机器人播报' };
  /* 客户群与客户单聊永不规则丢弃——那正是任务要覆盖的对象 */
  const isCust = (item.custKeys || []).length > 0 || CUST_PREFIX_RE.test(name);
  if (!isCust) {
    if (INTERNAL_PREFIX_RE.test(name) || INTERNAL_NAME_RE.test(name)) return { bucket: 'internal', why: '内部群' };
    if (item.single && (COLLEAGUE_RE.test(name) || ROLE_TAG_RE.test(name) || s.ours.has(name))) {
      return { bucket: 'internal', why: '同事单聊' };
    }
  }
  return null;
}

/* ---------------- 线程线索（规则算，模型判） ---------------- */
function signalsOf(messages, sc) {
  const rows = (messages || []).map(function (m, i) {
    return { i: i, mine: !!m.mine, name: m.mine ? '' : String(m.name || ''), side: m.mine ? 'me' : sideOf(m.name, sc) };
  });
  /* 客户方最后一条的位置：其后我方有没有人接话。身份未定算客户方一侧（保守：宁可当成还没人接），
   * 故此后只剩我方发言；未定的人是谁不必单列——线程正文本来就带发言人名字，交给模型看名字判。 */
  let lastPeer = -1;
  for (const r of rows) if (r.side !== 'me' && r.side !== 'ours') lastPeer = r.i;
  const after = lastPeer < 0 ? [] : rows.slice(lastPeer + 1);
  const oursAfter = after.filter(r => r.side === 'ours');
  const meAfter = after.some(r => r.side === 'me');
  const last = rows[rows.length - 1] || null;
  return {
    total: rows.length, lastPeer: lastPeer,
    lastSide: last ? last.side : 'unknown', lastName: last ? last.name : '',
    oursAfter: uniq(oursAfter.map(r => r.name)),
    meAfter: meAfter
  };
}
function signalLine(sg) {
  const bits = ['共 ' + sg.total + ' 条'];
  bits.push('最后发言＝' + (sg.lastSide === 'me' ? '我' : SIDE_LABEL[sg.lastSide] + (sg.lastName ? '(' + sg.lastName + ')' : '')));
  if (sg.lastPeer < 0) bits.push('未见客户方发言');
  else if (sg.meAfter) bits.push('其后我已回应');
  else if (sg.oursAfter.length) bits.push('其后我方有人接话：' + sg.oursAfter.map(n => n + '[我方]').join('、'));
  else bits.push('其后我方无人接话');
  return bits.join('；');
}

/* ---------------- 素材拼装（每会话一块，块内不带任何本地路径或凭据） ---------------- */
function headOf(item, k) {
  const ch = item.channel === 'dingtalk' ? '钉钉' : '微信';
  const bits = [ch + (item.single ? '单聊' : '群')];
  if ((item.custKeys || []).length) bits.push('客户：' + item.custKeys.slice(0, 3).join('/'));
  const ageH = item.ageDays == null ? null : Math.round(item.ageDays * 24);
  if (ageH != null) bits.push('最后消息在 ' + (ageH >= 24 ? Math.round(ageH / 24) + ' 天前' : ageH + ' 小时前'));
  if (item.atMe) bits.push('@我');
  if (item.reason) bits.push(item.reason);
  return '#' + k + ' 会话：' + clip(item.convName, 40) + '（' + bits.join(' · ') + '）';
}
function blockOf(item, k, threadText, sg, who) {
  const L = [headOf(item, k), '线索：' + signalLine(sg)];
  if (who.length) {
    L.push('可指派：' + who.map(function (w) {
      return w.name + (w.detail ? '（' + clip(w.detail, 24) + '）' : '');
    }).join('、'));
  } else {
    L.push('可指派：（无，本体里没有可派的同事）');
  }
  L.push(threadText);
  return L.join('\n');
}

/* ---------------- 输出校验 ---------------- */
function shapeItem(raw, who) {
  const r = raw || {};
  const bucket = String(r.bucket || '').trim();
  if (AI_BUCKETS.indexOf(bucket) < 0) return null;
  const title = clip(r.title, 60);
  const reason = clip(r.reason, 160);
  if (!title) return null;
  /* owner 只认本体名单里的人，且原样照抄（防模型编造派活）；非 nobody 桶不带 owner */
  let owner = '', ownerVia = '';
  if (bucket === 'nobody') {
    const want = String(r.owner || '').replace(/^@/, '').trim();
    const hit = want ? who.filter(function (w) {
      return w.name === want || (w.name && want && (w.name.indexOf(want) >= 0 || want.indexOf(w.name) >= 0));
    })[0] : null;
    if (hit) { owner = hit.name; ownerVia = String(hit.via || ''); }
  }
  const conf = String(r.confidence || '').trim() === 'high' ? 'high' : 'low';
  return { bucket: bucket, title: title, reason: reason, owner: owner, ownerVia: ownerVia, confidence: conf };
}

/* ---------------- 主流程 ---------------- */
function cfgOf(opts) { return Object.assign({}, DEF, ((opts || {}).cfg) || {}); }
let running = null;   /* 手动触发与 worker 撞车时不重复烧模型 */

/* 待判定排序：紧急度优先，同紧急度里等最久的排前（最该被捞起来的是拖了最久的客户问题） */
function byPriority(a, b) {
  const ra = replyIndex.URGENCY_RANK[a.urgency], rb = replyIndex.URGENCY_RANK[b.urgency];
  const d = (ra == null ? 9 : ra) - (rb == null ? 9 : rb);
  if (d !== 0) return d;
  return (b.ageDays || 0) - (a.ageDays || 0);
}

/* 跑一轮识别。返回计数摘要（不含任何正文），供 worker / 桥 / SSE 使用。
 *   {ok:true, day, scanned, ruled, cached, judged, chunks, buckets, failed, ms}
 *   {ok:false, code:'no_local_engine'|'no_candidates'|'quiet_hours'|'busy'|'ai_error', note, ...}
 */
async function run(root, opts) {
  const o = opts || {};
  if (running) return { ok: false, code: 'busy', note: '上一轮识别还在进行，稍后再试' };
  const p = runOnce(root, o);
  running = p.then(function () { running = null; }, function () { running = null; });
  return p;
}
async function runOnce(root, opts) {
  const o = opts || {};
  const cfg = cfgOf(o);
  const nowFn = o.now || Date.now;
  const t0 = nowFn();
  const log = typeof o.log === 'function' ? o.log : null;
  const AI = o.ai || ai;
  const CTX = o.context || context;
  const ST = o.store || store;
  const EN = o.enrich || enrich;
  const engFn = o.engines || (AI.engines ? function () { return AI.engines(); } : function () { return ai.engines(); });
  const day = replyIndex.dayKey(nowFn());

  /* 本机引擎缺失即整轮不做：任务块随之隐藏（未配置即隐藏），不给半真半假的清单 */
  const eng = engFn() || {};
  if (!eng.qodercli) {
    return { ok: false, code: 'no_local_engine', day: day, note: '未检测到本机 QoderCLI；任务识别只走本机模型，不回落云端' };
  }
  if (notify.inQuiet(notify.loadConfig(root), new Date(nowFn()))) {
    return { ok: false, code: 'quiet_hours', day: day, note: '免打扰时段不做识别' };
  }
  const doc = replyIndex.load(root);
  const items = ((doc && doc.items) || []).filter(Boolean);
  if (!items.length) return { ok: false, code: 'no_candidates', day: day, note: '待回复候选为空' };

  const s = sideCtx(root, o);
  const buckets = { me: 0, nobody: 0, handled: 0, none: 0, internal: 0 };
  let ruled = 0;

  /* ① 规则层：确定的直接落库，不花模型钱 */
  const aiNeeded = [];
  for (const it of items) {
    const sc = sideFor(it, s);
    const r = ruleOf(it, sc);
    if (!r) { aiNeeded.push(it); continue; }
    const prev = ST.triageForFp ? ST.triageForFp(it.fp) : null;
    if (!prev || prev.bucket !== r.bucket) {
      ST.recordTriage({
        fp: it.fp, id: it.id, channel: it.channel, convId: it.convId, convName: it.convName, day: day,
        bucket: r.bucket, title: ruleTitle(it, r), reason: r.why, owner: '', ownerVia: '',
        confidence: 'high', ruleOnly: true, engine: 'rule', msgs: 0, ms: 0, at: nowFn()
      });
    }
    buckets[r.bucket] = (buckets[r.bucket] || 0) + 1;
    ruled += 1;
  }

  /* ② 模型层：fp 已判过的跳过（对话没推进结论就不变） */
  const have = ST.triageForFps ? ST.triageForFps(aiNeeded.map(x => x.fp)) : {};
  const todo = aiNeeded.filter(x => !have[x.fp]).sort(byPriority).slice(0, Math.max(1, cfg.maxPerRound));
  const cached = aiNeeded.length - todo.length;
  for (const it of aiNeeded) {
    const row = have[it.fp];
    if (row) buckets[row.bucket] = (buckets[row.bucket] || 0) + 1;
  }

  /* 当天已被人工忽略的会话：新指纹继承 ignored，当天不再冒出（隔天重新判）。
   * done 不继承——处理完之后客户又提新问题，那是新任务，必须重新出现。 */
  const ignored = new Set();
  const ignoredRows = ST.listTriage ? (ST.listTriage({ day: day, state: 'ignored', limit: 500 }) || {}).rows || [] : [];
  for (const r of ignoredRows) ignored.add(String(r.convId));
  const stateOf = it => (ignored.has(String(it.convId)) ? 'ignored' : 'todo');

  /* 取线程 + 可指派名单（串行：钉钉每条要跑一次 dws 子进程，并发只会互相拖慢） */
  const prepared = [];
  for (const it of todo) {
    const sc = sideFor(it, s);
    let thread = { messages: [] };
    try {
      thread = await CTX.threadOf(it, suggestExtraOf(root, it, o), {
        maxMsgs: cfg.maxMsgs, maxChars: cfg.maxChars, clipPerMsg: cfg.clipPerMsg,
        dtFetch: cfg.dtFetch, run: o.runDws
      }) || thread;
    } catch (e) {
      if (log) log('triage.thread fail ' + String((e && e.message) || e).split('\n')[0].slice(0, 80));
    }
    const msgs = thread.messages || [];
    if (!msgs.length) {
      /* 取不到正文就不猜：记一条低置信的「需我介入」，让人自己去看——漏做比误判代价大 */
      ST.recordTriage({
        fp: it.fp, id: it.id, channel: it.channel, convId: it.convId, convName: it.convName, day: day,
        bucket: 'me', title: '查看 ' + clip(it.convName, 20) + ' 的未回消息',
        reason: clip('取不到会话上下文（' + (thread.note || '无') + '），请自行确认', 160),
        owner: '', ownerVia: '', confidence: 'low', ruleOnly: true, engine: 'rule', msgs: 0, ms: 0,
        at: nowFn(), state: stateOf(it)
      });
      buckets.me += 1;
      continue;
    }
    let who = [];
    try {
      who = ((EN.whoAndProducts(root, it.custKeys || [], it) || {}).who || []).slice(0, cfg.maxWho);
    } catch (e) { who = []; }
    prepared.push({
      item: it, who: who, msgs: msgs.length,
      text: CTX.render(msgs), sg: signalsOf(msgs, sc)
    });
  }

  /* 分批送模型：一批一次调用，编号只在批内有效，逐编号覆盖 */
  let judged = 0, chunks = 0, failed = 0, lastCode = '', lastNote = '';
  for (let i = 0; i < prepared.length; i += cfg.chunkSize) {
    const part = prepared.slice(i, i + cfg.chunkSize);
    const blocks = part.map(function (x, n) { return blockOf(x.item, String(n + 1), x.text, x.sg, x.who); });
    const body = prompts.get('reply.triage').render({}, blocks.join('\n\n'));
    const pctx = o.persona === false ? '' : persona.contextSync(
      part.map(x => clip(x.item.convName, 30)).join(' '), { localOnly: true });
    let r;
    try {
      r = await AI.ask(body, {
        engine: 'qodercli', localOnly: true, timeoutMs: cfg.timeoutMs,
        skill: AI.skillAllowed ? AI.skillAllowed(cfg.skill) : ai.skillAllowed(cfg.skill), context: pctx
      });
    } catch (e) {
      r = { ok: false, note: String((e && e.message) || e).split('\n')[0].slice(0, 200) };
    }
    chunks += 1;
    const data = r && r.ok ? AI.parseJsonText(r.text) : null;
    const rows = Array.isArray((data || {}).items) ? data.items : [];
    if (!r || !r.ok || !rows.length) {
      failed += part.length;
      lastCode = (r && r.code) === 'no_local_engine' ? 'no_local_engine' : 'ai_error';
      /* 失败详情可能回显 prompt 片段，只落码不落原文 */
      lastNote = lastCode;
      if (log) log('triage.chunk fail ' + lastCode + ' n=' + part.length);
      if (lastCode === 'no_local_engine') break;
      continue;
    }
    const byK = {};
    for (const x of rows) {
      const k = String((x && x.k) == null ? '' : x.k).trim();
      if (k) byK[k] = x;
    }
    part.forEach(function (x, n) {
      const k = String(n + 1);
      const shaped = shapeItem(byK[k], x.who);
      if (!shaped) {
        failed += 1;
        if (log) log('triage.item unparsed k=' + k + ' hash=' + replyIndex.sha(x.item.fp, 8));
        return;
      }
      ST.recordTriage(Object.assign({
        fp: x.item.fp, id: x.item.id, channel: x.item.channel, convId: x.item.convId,
        convName: x.item.convName, day: day, ruleOnly: false, engine: r.engine || 'qodercli',
        msgs: x.msgs, ms: Math.round((r.ms || 0) / part.length), at: nowFn(), state: stateOf(x.item)
      }, shaped));
      buckets[shaped.bucket] = (buckets[shaped.bucket] || 0) + 1;
      judged += 1;
    });
    if (log) log('triage.chunk ok n=' + part.length + ' ms=' + (r.ms || 0) + ' judged=' + judged);
  }

  const ms = Math.max(0, nowFn() - t0);
  if (log) log('triage.run day=' + day + ' scanned=' + items.length + ' ruled=' + ruled + ' cached=' + cached
    + ' judged=' + judged + ' chunks=' + chunks + ' failed=' + failed + ' ms=' + ms);
  const out = {
    ok: failed > 0 && judged === 0 ? false : true, day: day, at: nowFn(),
    scanned: items.length, ruled: ruled, cached: cached, judged: judged,
    chunks: chunks, failed: failed, buckets: buckets, ms: ms, engine: 'qodercli'
  };
  if (!out.ok) { out.code = lastCode || 'ai_error'; out.note = lastNote || '识别失败'; }
  return out;
}
/* 规则层的标题：不写「关于…」，动词开头，带客户名 */
function ruleTitle(item, r) {
  const cust = (item.custKeys || [])[0] || '';
  const name = clip(item.convName, 24).replace(/^【[客内]】/, '');
  if (r.bucket === 'internal') return '内部沟通：' + (name || cust);
  return '无需处理：' + (cust || name);
}

/* ---------------- 任务视图（纯读，无模型、无 dws） ----------------
 * 驾驶舱「今日任务」直接吃这个结构：以**活着的候选**为主键去 join 判定结论——
 * 会话已回掉/已超窗口的自然不再冒出，不留隔夜僵尸任务。 */
function tasks(root, opts) {
  const o = opts || {};
  const nowFn = o.now || Date.now;
  const nowMs = nowFn();
  const ST = o.store || store;
  const eng = (o.engines ? o.engines() : ai.engines()) || {};
  const doc = replyIndex.load(root);
  const items = ((doc && doc.items) || []).filter(Boolean);
  const day = replyIndex.dayKey(nowMs);
  const have = ST.triageForFps ? ST.triageForFps(items.map(x => x.fp)) : {};
  const sections = { nobody: [], me: [] };
  const counts = { nobody: 0, me: 0, handled: 0, none: 0, internal: 0, done: 0, ignored: 0, unjudged: 0 };
  for (const it of items) {
    const row = have[it.fp];
    if (!row) { counts.unjudged += 1; continue; }
    if (row.state === 'done') { counts.done += 1; continue; }
    if (row.state === 'ignored') { counts.ignored += 1; continue; }
    counts[row.bucket] = (counts[row.bucket] || 0) + 1;
    if (ACTIONABLE.indexOf(row.bucket) < 0) continue;
    sections[row.bucket].push({
      fp: row.fp, id: it.id, channel: it.channel, convId: it.convId,
      conv: clip(it.convName, 60), cust: (it.custKeys || [])[0] || '', custKeys: it.custKeys || [],
      single: !!it.single, atMe: !!it.atMe, urgency: it.urgency || 'low',
      bucket: row.bucket, title: row.title, reason: row.reason,
      owner: row.owner, ownerVia: row.ownerVia, confidence: row.confidence,
      ruleOnly: !!row.ruleOnly, engine: row.engine, msgs: row.msgs || 0,
      at: it.at || row.at, judgedAt: row.at, day: row.day || day,
      ageDays: it.ageDays == null ? null : it.ageDays, hint: it.reason || ''
    });
  }
  for (const b of ACTIONABLE) {
    sections[b].sort(function (x, y) {
      /* 低置信排后面：同一桶里先做确定的 */
      const c = (x.confidence === 'low' ? 1 : 0) - (y.confidence === 'low' ? 1 : 0);
      if (c !== 0) return c;
      return byPriority(x, y);
    });
  }
  return {
    ok: true, available: !!eng.qodercli, engine: eng.qodercli ? 'qodercli' : null,
    dashscopeAllowed: false, day: day, updatedAt: (doc && doc.updatedAt) || null, now: nowMs,
    scanned: items.length, counts: counts,
    sections: ACTIONABLE.map(function (b) {
      return { bucket: b, label: BUCKET_LABEL[b], items: sections[b] };
    }),
    actionable: sections.nobody.length + sections.me.length
  };
}

/* 人工状态位：done / ignored / todo。完成与忽略都同步压掉消息中心那条候选（同一个「别再拿这事烦我」语义，
 * dismissedTtlDays 到期或对方再来新消息即自动解除），否则两处各留一份 nagging 就白做识别了。
 * 撤回（todo）反向清掉 dismissedAt —— 不然任务回到驾驶舱、消息中心却仍被压着，两处状态对不上。 */
function setTaskState(root, fp, state, opts) {
  const o = opts || {};
  const ST = o.store || store;
  const r = ST.setTriageState(fp, state, o.storeOpts);
  if (!r || !r.ok) return r || { ok: false, code: 'no_store', note: '本机判定库不可用' };
  const row = ST.triageForFp ? ST.triageForFp(fp) : null;
  if (row && row.id) {
    const patch = state === 'todo' ? { dismissedAt: null } : { dismissedAt: (o.now || Date.now)() };
    try { replyIndex.setState(root, row.id, patch); } catch (e) { /* 候选已过期就算了 */ }
  }
  return r;
}

/* suggest.extraOf 的同构实现：现取线程要的源数据（微信认 wxid，钉钉认显示名 + 会话元数据） */
function suggestExtraOf(root, item, opts) {
  const o = opts || {};
  if (item.channel === 'wechat') {
    const wxDoc = o.wx !== undefined ? o.wx : readJson(path.join(root, 'data', 'wechat.json'));
    return { meWxid: ((wxDoc || {}).me || {}).wxid || '' };
  }
  const dtDoc = o.dt !== undefined ? o.dt : readJson(path.join(root, 'data', 'dingtalk-today.json'));
  const conv = (((dtDoc || {}).conversations) || []).filter(function (c) {
    return c && String(c.id || '') === String(item.convId);
  })[0] || null;
  return { conv: conv, meNames: (((dtDoc || {}).me) || {}).names || [] };
}

function state(root, opts) {
  const o = opts || {};
  const eng = (o.engines ? o.engines() : ai.engines()) || {};
  const ST = o.store || store;
  const st = ST.triageStats ? ST.triageStats() : { rows: 0, buckets: {} };
  return {
    available: !!eng.qodercli,          /* false 时驾驶舱整块不渲染（未配置即隐藏） */
    engine: eng.qodercli ? 'qodercli' : null,
    dashscopeAllowed: false,            /* 明确对前端声明：该场景永不走云端 */
    rows: st.rows || 0, buckets: st.buckets || {},
    cfg: Object.assign({}, DEF, o.cfg || {})
  };
}

module.exports = {
  run, tasks, setTaskState, state, ruleOf, signalsOf, signalLine, sideCtx, sideFor, sideOf,
  shapeItem, blockOf, headOf, ruleTitle, custOrgNames, ontologyOf, byPriority, suggestExtraOf,
  DEF, BUCKETS, AI_BUCKETS, ACTIONABLE, BUCKET_LABEL,
  deps: { ai, context, prompts, notify, persona, replyIndex, store, enrich }
};
