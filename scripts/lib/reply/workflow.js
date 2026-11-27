'use strict';
/*
 * Open Workbench · 回复工作流注册表 + 分类判定层（消息中心「待回复」的默认工作流）
 *
 * 2026-10-24 用户需求：微信自动回复增加 workflow 能力，默认按分类走不同流程——
 * 根据对话上下文判断属于「产品答疑 / 客户技术求助 / …」，分类清单可基于历史总结扩充，
 * 每类可单独配置提示词追加要求、上下文来源、语气、字数、引擎与模型；配置页单独提供。
 *
 * 拍板口径（2026-10-24）：
 *   · 分类判定 = 关键词规则预筛（零成本）+ 拿不准的批量送本机 QoderCLI（localOnly 硬失败），
 *     挂在待回复 worker 的既有轮询里、maxPerTick 限流，结论按会话指纹 fp 缓存在
 *     reply-suggest.db 的 wflow 表（store.js），对话推进即重判覆写；
 *   · 建议正文默认本机 QoderCLI；每类 workflow 可显式选云端 DashScope，但必须 cloudAck=true
 *     （页面二次确认 + config 留痕），否则静默回落本机——云端走 ai.ask 的 DashScope 兜底通道，
 *     不落盘、不进日志，与判定层出机口径同级但粒度到「类」；
 *   · 基于历史总结新分类 = AI 提案（reply.discover 提示词，扫近期候选的线程）→
 *     落 proposals 待批 → 配置页人工采纳后才进生效清单。与 pet 进化提案同一口径。
 *
 * 存储：~/.open-workbench/reply-workflows.json（0600，secureWrite 同款原子写）。
 *   { version, updatedAt, wfs: [ … ], proposals: [ … ] }
 *   内置三分类（product_qa / tech_support / other）永远存在、不可删：配置删掉它=恢复内置默认。
 *
 * 红线（与 suggest.js / triage.js 一致）：会话线程只在内存里流转，分类结论落库只存
 * 「命中哪类 / 来源 / 置信度 / 一句话依据」；日志只记 hash 与计数；prompt 经 stdin 传子进程。
 */
const fs = require('fs');
const path = require('path');

const ai = require('../ai');
const config = require('../config');
const prompts = require('../prompts');
const persona = require('../persona');
const notify = require('../notify');
const replyIndex = require('./index');
const store = require('./store');
const context = require('./context');

const VERSION = 1;

/* ---------------- 内置三分类（用户点名的起点） ----------------
 * rules 是拼进 reply.suggest 提示词 {{wfRules}} 位的专属要求；act 是生成侧的行为开关：
 *   kb/context: 上下文增强逐类覆盖（null = 跟全局 replyAi.context，true/false = 强制开/关）
 *   engine: 'local'（默认，QoderCLI localOnly）| 'cloud'（DashScope，须 cloudAck）
 *   model/temperature/timeoutMs/maxChars/tone: 生成参数，逐类覆盖
 * 内置类不可删、id 不可改；页面只能改 enabled / rules / act / keywords / criteria。 */
const BUILTIN = [
  {
    id: 'product_qa', builtin: true, name: '产品答疑', enabled: true,
    desc: '客户/同事询问产品能力、规格、价格、开通方式、适用场景等咨询类问题',
    criteria: '对方在问「有没有 / 支不支持 / 多少钱 / 怎么开通 / 什么规格」这类产品事实；要的是答案或材料，不是排障。报错、联调不通、配额异常不算。',
    keywords: ['支持吗', '有没有', '多少钱', '价格', '报价', '怎么开通', '如何开通', '开通', '规格', '配额', '文档', '白皮书', '支持哪些', '能不能', '上限', '并发'],
    rules: '8) 本条为产品答疑：先给直接结论，再补 1–3 条关键事实；拿不准的产品口径明确说「以文档/官网为准」并指出去哪里核；不承诺没有依据的 SLA 或价格。',
    tone: '正式', maxChars: 200,
    act: { kb: true, profile: null, org: null, who: null, engine: 'local', model: '', temperature: null, timeoutMs: null, cloudAck: false }
  },
  {
    id: 'tech_support', builtin: true, name: '客户技术求助', enabled: true,
    desc: '客户环境报错、超时、限流、联调不通、升级失败等需要排查与响应的求助',
    criteria: '对方在描述故障或异常（报错、超时、429/403、连不上、结果不对），或要我出人排查/加急跟进；含日志、截图、工单号等线索。',
    keywords: ['报错', '错误', '失败', '异常', '超时', 'timeout', '429', '403', '500', '连不上', '不通', '挂了', '炸了', '崩了', '排查', '工单', '日志', 'limit', '限流', '限购'],
    rules: '8) 本条为技术求助：先确认收到并给出下一步动作（谁在看 / 需要对方先提供什么）；需要日志、报错截图、时间点、实例 ID 的在文末一次列全；不臆测根因，不在没证据时给修复承诺。',
    tone: '平实', maxChars: 200,
    act: { kb: false, profile: true, org: null, who: true, engine: 'local', model: '', temperature: null, timeoutMs: null, cloudAck: false }
  },
  {
    id: 'other', builtin: true, name: '其他', enabled: true, fallback: true,
    desc: '兜底分类：寒暄、约会议、内部协作、商务沟通等无法归入前两类的会话',
    criteria: '归不进其他启用分类时落这里：寒暄问候、约时间、要材料、内部协调、商务流程等。',
    keywords: [],
    rules: '',
    tone: '', maxChars: 200,
    act: { kb: null, profile: null, org: null, who: null, engine: 'local', model: '', temperature: null, timeoutMs: null, cloudAck: false }
  }
];

/* 分类判定的护栏：与 triage 同款，本机专属、批量、限流 */
const DEF = Object.freeze({
  mode: 'auto',             /* auto = 有启用中的分类且本机引擎在即跑；on / off */
  intervalMs: 900000,       /* 与 triage 共用一轮 worker；这是独立的巡检节流（防短间隔重复扫） */
  maxPerRound: 12,          /* 每轮最多送模型分类几条（规则层命中的不算） */
  chunkSize: 6,             /* 每次模型调用带几条会话 */
  timeoutMs: 180000,
  maxMsgs: 10,
  maxChars: 1200,
  clipPerMsg: 300,
  retryMs: 600000,          /* 单条分类失败后的退避 */
  discover: { maxSamples: 24, minSupport: 2, maxProposals: 6, timeoutMs: 240000 }
});

const ID_RE = /^[a-z][a-z0-9_]{1,31}$/;
const TONES = ['正式', '平实', '简短'];

/* ---------------- 存取（OW_HOME/reply-workflows.json，0600 原子写） ---------------- */
function file() { return path.join(config.paths().home, 'reply-workflows.json'); }

function clone(x) { return JSON.parse(JSON.stringify(x)); }

function normAct(a) {
  const o = a && typeof a === 'object' && !Array.isArray(a) ? a : {};
  const bool3 = v => (v === true || v === false ? v : null);
  const engine = o.engine === 'cloud' ? 'cloud' : 'local';
  let model = String(o.model || '').trim();
  if (model && !/^[a-z][\w.-]{2,60}$/i.test(model)) model = '';
  const num = (v, lo, hi, d) => {
    const n = Number(v);
    return v != null && v !== '' && isFinite(n) ? Math.min(Math.max(n, lo), hi) : d;
  };
  return {
    kb: bool3(o.kb), profile: bool3(o.profile), org: bool3(o.org), who: bool3(o.who),
    engine: engine, model: model,
    temperature: o.temperature == null || o.temperature === '' ? null : num(o.temperature, 0, 2, null),
    timeoutMs: o.timeoutMs == null || o.timeoutMs === '' ? null : num(o.timeoutMs, 30000, 600000, null),
    maxChars: o.maxChars == null || o.maxChars === '' ? null : num(o.maxChars, 50, 600, null),
    cloudAck: o.cloudAck === true
  };
}
function normWf(w) {
  const o = w && typeof w === 'object' && !Array.isArray(w) ? w : {};
  const base = BUILTIN.filter(b => b.id === o.id)[0];
  if (!ID_RE.test(String(o.id || ''))) return null;
  const out = {
    id: String(o.id), builtin: !!o.builtin || !!base, enabled: o.enabled !== false,
    name: String(o.name || '').trim().slice(0, 16) || (base ? base.name : '未命名'),
    desc: String(o.desc || '').trim().slice(0, 120),
    criteria: String(o.criteria || '').trim().slice(0, 300),
    /* 数量上限 24 ≥ 内置 tech_support 的 20 词：过窄会在 load() 时静默截掉出厂关键词 */
    keywords: uniq(Array.isArray(o.keywords) ? o.keywords : []).map(k => String(k).trim().slice(0, 24)).filter(Boolean).slice(0, 24),
    rules: String(o.rules || '').slice(0, 400),
    tone: TONES.indexOf(String(o.tone)) >= 0 ? String(o.tone) : '',
    maxChars: (() => { const n = Number(o.maxChars); return isFinite(n) && n >= 50 && n <= 600 ? Math.round(n) : 200; })(),
    act: normAct(o.act)
  };
  if (base && base.fallback) out.fallback = true;
  return out;
}
function uniq(a) { return Array.from(new Set(a)); }

/* 读注册表：内置永远在场，文件里的自定义类与内置的改动（keywords/rules/act/enabled）合并。
 * 文件损坏/为空 → 全内置。别的（如 other）只留一个。 */
function load(opts) {
  const o = opts || {};
  const doc = o.doc != null ? o.doc : (() => {
    try { return JSON.parse(fs.readFileSync(file(), 'utf8')); } catch (e) { return null; }
  })();
  const raw = (doc && Array.isArray(doc.wfs)) ? doc.wfs : [];
  const byId = {};
  const wfs = [];
  for (const w of raw) {
    const n = normWf(w);
    if (!n || byId[n.id]) continue;
    byId[n.id] = n; wfs.push(n);
  }
  for (const b of BUILTIN) {
    if (!byId[b.id]) { const n = normWf(clone(b)); byId[b.id] = n; wfs.push(n); }
  }
  const fb = wfs.filter(w => w.fallback);
  for (const w of fb.slice(0, -1)) delete w.fallback;   /* 兜底类只有一个 */
  if (!wfs.some(w => w.fallback)) { const n = normWf(clone(BUILTIN[BUILTIN.length - 1])); n.enabled = true; wfs.push(n); }
  /* 生效顺序：禁用的沉底，其余按定义顺序 */
  wfs.sort((a, b) => (a.enabled === b.enabled ? 0 : (a.enabled ? -1 : 1)));
  const proposals = (doc && Array.isArray(doc.proposals) ? doc.proposals : [])
    .map(p => normProposal(p)).filter(Boolean).slice(0, DEF.discover.maxProposals * 2);
  return { version: VERSION, updatedAt: (doc && doc.updatedAt) || null, wfs: wfs, proposals: proposals };
}
function save(doc) {
  const clean = {
    version: VERSION, updatedAt: new Date().toISOString(),
    wfs: doc.wfs.map(w => {
      const o = clone(w); delete o.builtin; delete o.fallback; return o;
    }),
    proposals: doc.proposals
  };
  try {
    config.secureWrite(file(), JSON.stringify(clean, null, 2));
    return true;
  } catch (e) { return false; }
}

/* ---------------- 提案（AI 归纳 → 待批） ---------------- */
function normProposal(p) {
  const o = p && typeof p === 'object' && !Array.isArray(p) ? p : {};
  if (!ID_RE.test(String(o.id || ''))) return null;
  const at = Number(o.at) || Date.now();
  return {
    id: String(o.id), name: String(o.name || '').trim().slice(0, 16) || '未命名',
    desc: String(o.desc || '').trim().slice(0, 120),
    criteria: String(o.criteria || '').trim().slice(0, 300),
    keywords: uniq(Array.isArray(o.keywords) ? o.keywords : []).map(k => String(k).trim().slice(0, 24)).filter(Boolean).slice(0, 16),
    rules: String(o.rules || '').slice(0, 400),
    tone: TONES.indexOf(String(o.tone)) >= 0 ? String(o.tone) : '',
    kb: o.kb === true,
    support: uniq(Array.isArray(o.support) ? o.support : []).map(s => String(s).slice(0, 8)).filter(Boolean).slice(0, 12),
    note: String(o.note || '').slice(0, 160),
    from: o.from === 'discover' ? 'discover' : 'manual',
    state: ['pending', 'accepted', 'rejected'].indexOf(o.state) >= 0 ? o.state : 'pending',
    at: at
  };
}

/* 新建 / 改一个分类。id 已存在且非 builtin → 覆写；builtin 只允许改白名单字段。
 * 返回 {ok, doc, wf} 或 {ok:false, code} */
function upsert(wf, opts) {
  const o = opts || {};
  const doc = o.doc || load();
  const n = normWf(wf);
  if (!n) return { ok: false, code: 'bad_id', note: 'id 须为 2–32 位小写字母/数字/下划线' };
  const prev = doc.wfs.filter(w => w.id === n.id)[0];
  if (prev && prev.builtin && !BUILTIN.some(b => b.id === n.id)) {
    return { ok: false, code: 'builtin', note: '内置分类的 id 不可占用' };
  }
  if (prev && prev.builtin) {
    /* 内置类：保留 id/name/兜底位，其余字段可改 */
    n.builtin = true;
    if (prev.fallback) { n.fallback = true; n.enabled = true; }
    Object.assign(prev, n, { builtin: true, fallback: prev.fallback });
    if (prev.fallback) prev.enabled = true;
  } else if (prev) {
    Object.assign(prev, n);
  } else {
    doc.wfs.push(n);
  }
  doc.updatedAt = new Date().toISOString();
  if (!o.dryRun) save(doc);
  return { ok: true, doc: doc, wf: prev ? Object.assign({}, prev) : n };
}

/* 删除：内置类（含兜底 other）不可删，只能停用或恢复默认 */
function remove(id, opts) {
  const o = opts || {};
  const doc = o.doc || load();
  const prev = doc.wfs.filter(w => w.id === String(id))[0];
  if (!prev) return { ok: false, code: 'not_found', note: '分类不存在' };
  if (prev.builtin) return { ok: false, code: 'builtin', note: '内置分类不可删除，只能停用或恢复默认' };
  doc.wfs = doc.wfs.filter(w => w.id !== String(id));
  doc.updatedAt = new Date().toISOString();
  if (!o.dryRun) save(doc);
  return { ok: true, doc: doc };
}
/* 恢复内置默认（关键字 / 判据 / 要求 / act 全部回到出厂；enabled=true） */
function resetBuiltin(id, opts) {
  const o = opts || {};
  const doc = o.doc || load();
  const base = BUILTIN.filter(b => b.id === String(id))[0];
  if (!base) return { ok: false, code: 'not_found', note: '不是内置分类' };
  const n = normWf(clone(base));
  const prev = doc.wfs.filter(w => w.id === base.id)[0];
  if (prev) Object.assign(prev, n);
  else doc.wfs.push(n);
  doc.updatedAt = new Date().toISOString();
  if (!o.dryRun) save(doc);
  return { ok: true, doc: doc, wf: n };
}

/* 提案流转：state ∈ pending/accepted/rejected；accept 会把提案物化成生效分类 */
function setProposal(id, state, opts) {
  const o = opts || {};
  const doc = o.doc || load();
  const p = doc.proposals.filter(x => x.id === String(id))[0];
  if (!p) return { ok: false, code: 'not_found', note: '提案不存在' };
  if (['pending', 'accepted', 'rejected'].indexOf(state) < 0) return { ok: false, code: 'bad_state', note: 'state 只支持 pending / accepted / rejected' };
  const doc2 = state === 'accepted'
    ? upsert({
      id: p.id, name: p.name, desc: p.desc, criteria: p.criteria, keywords: p.keywords,
      rules: p.rules, tone: p.tone, maxChars: 200,
      act: { kb: p.kb, engine: 'local', cloudAck: false }
    }, { doc: doc, dryRun: true })
    : { ok: true, doc: doc };
  if (!doc2.ok) return doc2;
  const target = doc2.doc;
  const pp = target.proposals.filter(x => x.id === String(id))[0];
  if (!pp) return { ok: false, code: 'not_found', note: '提案不存在' };
  pp.state = state;
  target.updatedAt = new Date().toISOString();
  /* 已完结提案保留 30 天供回看，超出由下次写入时清理 */
  const cut = Date.now() - 30 * 86400000;
  target.proposals = target.proposals.filter(x => x.state === 'pending' || x.at > cut);
  if (!o.dryRun) save(target);
  return { ok: true, doc: target };
}

/* ---------------- 规则层：关键词命中（零成本） ----------------
 * 命中即给 via:'rule'；多类同时命中时取命中词数更多的一类（更具体）。
 * 只对「对方最后一条」判——分类跟的是「对方此刻要什么」，老消息不算数。 */
function ruleHit(item, lastText, wfs) {
  const text = String(lastText || '');
  if (!text) return null;
  let best = null, bestN = 0;
  for (const w of (wfs || []).filter(x => x.enabled && !x.fallback)) {
    let n = 0;
    for (const kw of (w.keywords || [])) {
      if (kw && text.toLowerCase().indexOf(String(kw).toLowerCase()) >= 0) n += 1;
    }
    if (n > 0 && n >= bestN) {
      /* 同分时后定义的不覆盖先定义的：product_qa 在 tech_support 之前定义，咨询优先于排障 */
      if (n > bestN) { best = w; bestN = n; }
    }
  }
  return best ? { wf: best.id, wfName: best.name, via: 'rule', confidence: 'high', reason: '规则命中关键词' } : null;
}

/* ---------------- 分类清单 → 提示词 {{wfs}} 段 ---------------- */
function wfsText(wfs) {
  return (wfs || []).filter(w => w.enabled).map(function (w) {
    const bits = ['- ' + w.id + '（' + w.name + (w.fallback ? '，兜底类' : '') + '）：' + (w.criteria || w.desc || '')];
    if ((w.keywords || []).length) bits.push('  常见关键词：' + w.keywords.join('、'));
    return bits.join('\n');
  }).join('\n');
}
function existingText(wfs) {
  return (wfs || []).map(w => '- ' + w.id + '（' + w.name + '）：' + (w.criteria || w.desc || '')).join('\n');
}

/* ---------------- 生成侧：解析某候选该用哪套 workflow ----------------
 * 优先级：本机分类库命中（fp 对上且分类仍启用）> 规则命中 > 兜底类。
 * 返回 { wf, wfName, via, confidence, reason, rules, tone, maxChars, act }；act 已按
 * 该类配置解析完成（cloud 未确认回落 local），调用方直接用。 */
function resolveFor(item, opts) {
  const o = opts || {};
  const wfs = (o.wfs || load().wfs);
  const ST = o.store || store;
  let hit = null;
  try {
    const row = ST.wflowForFp ? ST.wflowForFp(item.fp) : null;
    if (row) {
      const w = wfs.filter(x => x.id === row.wf && x.enabled)[0];
      if (w) hit = { wf: w, wfName: w.name, via: row.via, confidence: row.confidence, reason: row.reason };
    }
  } catch (e) { /* 库坏按未分类 */ }
  if (!hit) {
    const lastText = o.lastText != null ? o.lastText : (item._last && item._last.ok && item._last.text) || '';
    const r = ruleHit(item, lastText, wfs);
    if (r) {
      const w = wfs.filter(x => x.id === r.wf)[0];
      if (w) hit = { wf: w, wfName: r.wfName, via: r.via, confidence: r.confidence, reason: r.reason };
    }
  }
  if (!hit) {
    const fb = wfs.filter(x => x.fallback && x.enabled)[0] || wfs.filter(x => x.enabled)[0];
    if (!fb) return null;
    hit = { wf: fb, wfName: fb.name, via: 'default', confidence: '', reason: '未分类，走兜底' };
  }
  const w = hit.wf;
  const act = normAct(Object.assign({}, w.act || {}));
  if (act.engine === 'cloud' && !act.cloudAck) act.engine = 'local';   /* 未确认的云端选择静默回落本机 */
  return {
    wf: w.id, wfName: w.name, via: hit.via || 'default',
    confidence: hit.confidence || '', reason: hit.reason || '',
    rules: String(w.rules || '').trim(), tone: String(w.tone || ''), maxChars: Number(w.maxChars) || 200,
    act: act
  };
}

/* ---------------- 分类判定批跑（worker 每轮限流调用） ----------------
 * 与 triage.run 同构：规则层先砍 → 拿不准的取线程分批送本机模型 → 结论落 wflow 表。
 * 返回计数摘要（不含正文）：{ok, scanned, ruled, judged, failed, buckets:{wfId:n}, ms} */
let classifyRunning = null;
async function classifyRound(root, opts) {
  const o = opts || {};
  if (classifyRunning) return { ok: false, code: 'busy', note: '上一轮分类还在进行' };
  const p = classifyOnce(root, o).then(r => { classifyRunning = null; return r; }, e => { classifyRunning = null; return { ok: false, code: 'error', note: String((e && e.message) || e).slice(0, 160) }; });
  classifyRunning = p;
  return p;
}
async function classifyOnce(root, opts) {
  const o = opts || {};
  const cfg = Object.assign({}, DEF, o.cfg || {});
  const nowFn = o.now || Date.now;
  const t0 = nowFn();
  const log = typeof o.log === 'function' ? o.log : null;
  const AI = o.ai || ai;
  const CTX = o.context || context;
  const ST = o.store || store;
  const engFn = o.engines || (AI.engines ? () => AI.engines() : () => ai.engines());

  if (String(process.env.OW_REPLY_WFLOW || '').toLowerCase() === 'off' || cfg.mode === 'off') {
    return { ok: false, code: 'disabled', note: '回复工作流分类已关停' };
  }
  const doc = o.doc || replyIndex.load(root);
  const items = ((doc && doc.items) || []).filter(Boolean);
  if (!items.length) return { ok: true, scanned: 0, ruled: 0, judged: 0, cached: 0, failed: 0, buckets: {}, ms: 0 };

  const reg = o.wfs || load();
  const enabled = reg.wfs.filter(w => w.enabled);
  if (!enabled.length) return { ok: true, scanned: items.length, ruled: 0, judged: 0, cached: 0, failed: 0, buckets: {}, ms: 0, note: '没有启用中的分类' };

  const meWxid = ((o.wechatDoc || readWx(root)) || {}).me ? ((o.wechatDoc || readWx(root)).me.wxid || '') : '';
  const dtDoc = o.dtDoc || readDt(root);
  const buckets = {};
  let ruled = 0, judged = 0, failed = 0, lastCode = '';

  /* ① 已判且对话没推进的：直接计数（fp 缓存语义与 triage 一致） */
  const have = ST.wflowForFps ? ST.wflowForFps(items.map(x => x.fp)) : {};
  const fresh = [];
  const retryCut = nowFn() - (Number(cfg.retryMs) || DEF.retryMs);
  for (const it of items) {
    const row = have[it.fp];
    if (row && (enabled.filter(w => w.id === row.wf).length)) { buckets[row.wf] = (buckets[row.wf] || 0) + 1; continue; }
    if (row && !(enabled.filter(w => w.id === row.wf).length)) {
      /* 命中的类被停用/删除：视作未分类，重新判 */
    }
    /* 失败退避：state.wfFailAt 在候选文件里（replyIndex.setState），不单独建表 */
    const st = it.state || {};
    if (st.wfFailAt && st.wfFailAt > retryCut && st.wfFp === it.fp) continue;
    fresh.push(it);
  }

  /* ② 规则层：拿对方最后一条做关键词命中。微信直读解密库零成本；钉钉取正文要跑 dws，
   * 只对「值得分类」的候选做（urgency 低的不跑）。规则没中的进模型队列。 */
  const aiNeeded = [];
  for (const it of fresh) {
    let lastText = '';
    if (it.channel === 'wechat' && meWxid) {
      try { lastText = lastWxText(it.convId, meWxid); } catch (e) { lastText = ''; }
    } else if (it.channel === 'dingtalk') {
      lastText = dtLastText(dtDoc, it.convId);
    } else if (it._last && it._last.ok) {
      lastText = it._last.text;
    }
    const r = ruleHit(it, lastText, enabled);
    if (r) {
      ST.recordWflow(Object.assign({ fp: it.fp, id: it.id, channel: it.channel, convId: it.convId, convName: it.convName, engine: 'rule', msgs: 0, ms: 0, at: nowFn() }, r));
      buckets[r.wf] = (buckets[r.wf] || 0) + 1;
      ruled += 1;
      continue;
    }
    if (it._last && it._last.ok && it._last.text) aiNeeded.push({ item: it, lastText: it._last.text });
    else aiNeeded.push({ item: it, lastText: '' });
  }

  /* ③ 模型层：缓存未命中的拿不准条目，按优先级截 maxPerRound，分批送本机 QoderCLI */
  const eng = engFn() || {};
  const todo = aiNeeded.filter(x => x.lastText).sort((a, b) => replyIndex.URGENCY_RANK[a.item.urgency] - replyIndex.URGENCY_RANK[b.item.urgency]).slice(0, Math.max(1, Number(cfg.maxPerRound) || DEF.maxPerRound));
  const cached = aiNeeded.length - todo.length;
  for (const x of aiNeeded) {
    if (todo.indexOf(x) < 0) {
      const row = have[x.item.fp];
      if (row) buckets[row.wf] = (buckets[row.wf] || 0) + 1;
    }
  }

  if (todo.length && !eng.qodercli) {
    /* 本机引擎缺失：规则层结论保留，模型层旁路（不报错——分类是增强不是闸门） */
    return { ok: true, scanned: items.length, ruled: ruled, judged: 0, cached: cached, failed: 0, buckets: buckets, ms: nowFn() - t0, note: '本机引擎缺失，仅规则层' };
  }

  for (let i = 0; i < todo.length; i += cfg.chunkSize) {
    const part = todo.slice(i, i + cfg.chunkSize);
    const blocks = part.map(function (x, n) {
      const head = headOf(x.item, String(n + 1));
      return head + '\n' + clip(x.lastText, 400);
    });
    const body = prompts.get('reply.classify').render({ wfs: wfsText(enabled) }, blocks.join('\n\n'));
    const pctx = o.persona === false ? '' : persona.contextSync(part.map(x => clip(x.item.convName, 30)).join(' '), { localOnly: true });
    let r;
    try {
      r = await AI.ask(body, { engine: 'qodercli', localOnly: true, timeoutMs: cfg.timeoutMs, context: pctx });
    } catch (e) {
      r = { ok: false, note: String((e && e.message) || e).split('\n')[0].slice(0, 200) };
    }
    const data = r && r.ok ? AI.parseJsonText(r.text) : null;
    const rows = Array.isArray((data || {}).items) ? data.items : [];
    if (!r || !r.ok || !rows.length) {
      failed += part.length;
      lastCode = (r && r.code) === 'no_local_engine' ? 'no_local_engine' : 'ai_error';
      if (log) log('wfclassify.chunk fail ' + lastCode + ' n=' + part.length);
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
      const raw = byK[k] || {};
      const wf = String(raw.wf || '').trim();
      const w = enabled.filter(e => e.id === wf)[0];
      if (!w) {
        failed += 1;
        if (log) log('wfclassify.item unparsed k=' + k);
        return;
      }
      const conf = String(raw.confidence || '').trim() === 'high' ? 'high' : 'low';
      ST.recordWflow({
        fp: x.item.fp, id: x.item.id, channel: x.item.channel, convId: x.item.convId, convName: x.item.convName,
        wf: w.id, wfName: w.name, via: 'model', confidence: conf,
        reason: clip(raw.reason, 160), engine: r.engine || 'qodercli',
        msgs: 1, ms: Math.round((r.ms || 0) / part.length), at: nowFn()
      });
      buckets[w.id] = (buckets[w.id] || 0) + 1;
      judged += 1;
    });
    if (log) log('wfclassify.chunk ok n=' + part.length + ' ms=' + (r.ms || 0));
  }

  /* 失败的候选打退避标（写在内存 doc 上，由调用方 save；分类批跑不落候选文件自己不写盘） */
  return {
    ok: failed > 0 && judged === 0 && ruled === 0 ? false : true,
    scanned: items.length, ruled: ruled, judged: judged, cached: cached, failed: failed,
    buckets: buckets, ms: nowFn() - t0,
    code: failed && !judged ? (lastCode || 'ai_error') : undefined,
    note: failed && !judged ? lastCode || '识别失败' : undefined
  };
}

function headOf(item, k) {
  const ch = item.channel === 'dingtalk' ? '钉钉' : '微信';
  const bits = [ch + (item.single ? '单聊' : '群')];
  if ((item.custKeys || []).length) bits.push('客户：' + item.custKeys.slice(0, 3).join('/'));
  const ageH = item.ageDays == null ? null : Math.round(item.ageDays * 24);
  if (ageH != null) bits.push('最后消息在 ' + (ageH >= 24 ? Math.round(ageH / 24) + ' 天前' : ageH + ' 小时前'));
  if (item.atMe) bits.push('@我');
  return '#' + k + ' 会话：' + clip(item.convName, 40) + '（' + bits.join(' · ') + '）';
}
function clip(s, n) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}
function readWx(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, 'data', 'wechat.json'), 'utf8')); } catch (e) { return null; }
}
function readDt(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, 'data', 'dingtalk-today.json'), 'utf8')); } catch (e) { return null; }
}
function lastWxText(convId, meWxid) {
  try {
    const ctx = require('./context');
    const m = ctx.lastPeerMessage(convId, meWxid);
    return (m && m.ok && m.text) || '';
  } catch (e) { return ''; }
}
function dtLastText(dtDoc, convId) {
  const conv = ((dtDoc || {}).conversations || []).filter(c => c && String(c.id) === String(convId))[0];
  const s = conv && (conv.lastSummary || conv.lastText);
  /* 快照摘要可能是脱敏占位：[图片] [文件] 这类不是正文，不当分类依据 */
  return s && !/^\[[^\[\]]{1,12}\]$/.test(String(s)) ? String(s) : '';
}

/* ---------------- 历史归纳（discover）→ 提案 ----------------
 * 扫近期候选的线程（正文只在内存），归纳新分类落 proposals。线程取不到的候选不进样本。
 * 返回 {ok, proposals, sampled, ms}；提案 state 一律 pending，须页面采纳。 */
let discoverRunning = null;
async function discover(root, opts) {
  const o = opts || {};
  if (discoverRunning) return { ok: false, code: 'busy', note: '上一轮归纳还在进行' };
  const p = discoverOnce(root, o).then(r => { discoverRunning = null; return r; }, e => { discoverRunning = null; return { ok: false, code: 'error', note: String((e && e.message) || e).slice(0, 160) }; });
  discoverRunning = p;
  return p;
}
async function discoverOnce(root, opts) {
  const o = opts || {};
  const cfg = Object.assign({}, DEF.discover, o.cfg || {});
  const nowFn = o.now || Date.now;
  const t0 = nowFn();
  const log = typeof o.log === 'function' ? o.log : null;
  const AI = o.ai || ai;
  const CTX = o.context || context;
  const engFn = o.engines || (AI.engines ? () => AI.engines() : () => AI.engines());

  const eng = engFn() || {};
  if (!eng.qodercli) return { ok: false, code: 'no_local_engine', note: '未检测到本机 QoderCLI；分类归纳只走本机模型' };
  if (notify.inQuiet(notify.loadConfig(root), new Date(nowFn()))) {
    return { ok: false, code: 'quiet_hours', note: '免打扰时段不做归纳' };
  }
  const doc = o.doc || replyIndex.load(root);
  const items = ((doc && doc.items) || []).filter(Boolean);
  if (!items.length) return { ok: false, code: 'no_candidates', note: '待回复候选为空，没有可归纳的素材' };

  const reg = o.wfs || load();
  /* 样本优先挑「没分类 / 分到兜底类」的：已分准的没有归纳价值。
   * 线程现取（正文只在内存），取不到的跳过。 */
  const ST = o.store || store;
  const have = ST.wflowForFps ? ST.wflowForFps(items.map(x => x.fp)) : {};
  const meWxid = ((o.wechatDoc || readWx(root)) || {}).me ? (o.wechatDoc || readWx(root)).me.wxid : '';
  const samples = [];
  for (const it of items) {
    if (samples.length >= cfg.maxSamples) break;
    const row = have[it.fp];
    if (row && row.wf !== 'other') continue;   /* 已分进具体类的跳过 */
    let thread = { messages: [] };
    try {
      thread = await CTX.threadOf(it, it.channel === 'wechat' ? { meWxid: meWxid } : dtExtraOf(root, it), {
        maxMsgs: DEF.maxMsgs, maxChars: DEF.maxChars, clipPerMsg: DEF.clipPerMsg, dtFetch: true, run: o.runDws
      }) || thread;
    } catch (e) { /* 取不到线程的候选不进样本 */ }
    const msgs = (thread && thread.messages) || [];
    if (msgs.length < 2) continue;
    samples.push({ item: it, k: String(samples.length + 1), text: CTX.render(msgs) });
  }
  if (!samples.length) return { ok: false, code: 'no_samples', note: '没有取得到线程的未分类候选' };

  const blocks = samples.map(x => '#' + x.k + ' ' + x.text).join('\n\n');
  const body = prompts.get('reply.discover').render({ existing: existingText(reg.wfs) }, blocks);
  const pctx = o.persona === false ? '' : persona.contextSync('回复分类归纳', { localOnly: true });
  let r;
  try {
    r = await AI.ask(body, { engine: 'qodercli', localOnly: true, timeoutMs: cfg.timeoutMs, context: pctx });
  } catch (e) {
    r = { ok: false, note: String((e && e.message) || e).split('\n')[0].slice(0, 200) };
  }
  const data = r && r.ok ? AI.parseJsonText(r.text) : null;
  const cats = Array.isArray((data || {}).categories) ? data.categories : [];
  if (!r || !r.ok) return { ok: false, code: 'ai_error', note: (r && r.note) || '归纳失败' };

  const doc2 = load();
  const existingIds = new Set(doc2.wfs.map(w => w.id));
  const pendingIds = new Set(doc2.proposals.filter(p => p.state === 'pending').map(p => p.id));
  const sampleById = {};
  for (const s of samples) sampleById[s.k] = s;
  const out = [];
  for (const c of cats.slice(0, cfg.maxProposals)) {
    const p = normProposal(Object.assign({}, c, { from: 'discover', state: 'pending', at: nowFn() }));
    if (!p) continue;
    if (existingIds.has(p.id) || pendingIds.has(p.id)) continue;       /* 与生效/待批重复的丢弃 */
    if ((p.support || []).length < cfg.minSupport) continue;            /* 支撑不足的丢弃 */
    doc2.proposals.push(p);
    pendingIds.add(p.id);
    out.push(p);
  }
  doc2.proposals = doc2.proposals.slice(-DEF.discover.maxProposals * 2);
  doc2.updatedAt = new Date().toISOString();
  save(doc2);
  if (log) log('wfdiscover ok samples=' + samples.length + ' proposals=' + out.length + ' ms=' + (nowFn() - t0));
  return { ok: true, proposals: out, sampled: samples.length, ms: nowFn() - t0 };
}
function dtExtraOf(root, item) {
  const dtDoc = readDt(root);
  const conv = ((dtDoc || {}).conversations || []).filter(c => c && String(c.id) === String(item.convId))[0] || null;
  return { conv: conv, meNames: (((dtDoc || {}).me) || {}).names || [] };
}

/* ---------------- 手动指定（页面下拉「这条算哪类」） ---------------- */
function setManual(fp, wf, opts) {
  const o = opts || {};
  const doc = o.doc || load();
  const w = doc.wfs.filter(x => x.id === String(wf) && x.enabled)[0];
  if (!w) return { ok: false, code: 'not_found', note: '分类不存在或未启用' };
  const ST = o.store || store;
  const r = ST.recordWflow(Object.assign({
    fp: String(fp), wf: w.id, wfName: w.name, via: 'manual', confidence: 'high',
    reason: '人工指定', engine: 'manual', msgs: 0, ms: 0, at: Date.now()
  }, o.meta || {}));
  return r ? { ok: true, fp: String(fp), wf: w.id } : { ok: false, code: 'store_error', note: '写分类库失败' };
}

/* ---------------- 状态面（页面 / 桥） ---------------- */
function state(opts) {
  const o = opts || {};
  const doc = o.doc || load();
  const ST = o.store || store;
  let stats = { rows: 0, wfs: {}, via: {} };
  try { stats = ST.wflowStats ? ST.wflowStats() : stats; } catch (e) { /* 库坏按空 */ }
  const eng = (() => { try { return ai.engines(); } catch (e) { return {}; } })();
  return {
    version: VERSION,
    wfs: doc.wfs.map(w => Object.assign({}, w, { hits: stats.wfs[w.id] || 0 })),
    proposals: doc.proposals,
    hits: stats, engine: { qodercli: !!eng.qodercli, localOnly: true },
    file: file(),
    updatedAt: doc.updatedAt
  };
}

module.exports = {
  BUILTIN, DEF, VERSION, ID_RE, TONES,
  load, save, upsert, remove, resetBuiltin, setProposal, setManual,
  ruleHit, wfsText, existingText, resolveFor, classifyRound, discover, state,
  normWf, normAct, normProposal
};
