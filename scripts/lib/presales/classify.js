'use strict';
/*
 * 方案工坊 · 听记分类与客户关联
 *
 * 素材只有标题 + 摘要摘录 + 待办（不取转写原文）。本机模型 localOnly 批量判定：
 *   kind  客户拜访 / 内部沟通
 *   customer  台账客户名（可为空）
 * 客户归属先用台账别名做确定性匹配（可回溯、可解释），AI 结果再按别名归一；
 * 别名匹配不上的客户允许保留 AI 给出的简称（新客户也能挂上，只是暂无台账记录）。
 *
 * 缓存 OW_HOME/presales/classify.json（0600）：按「标题+摘要+待办」哈希增量重算，
 * 只存 kind/customer/confidence/source，不存摘要原文、不存解释文本（避免人名落盘）。
 * 快照 data/presales-classify.js（window.__PRESALES_CLASSIFY__）：页面离线也能看类型与客户。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');
const ai = require('../ai');
const store = require('./store');

const KINDS = ['客户拜访', '内部沟通'];
const BATCH = 16;
const CONCURRENCY = 2;
const MAX_SUMMARY = 520;
const MAX_TODOS = 4;
const LEDGER_LIMIT = 80;

function nowIso() { return new Date().toISOString(); }
function safe(s, n) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n); }

function presalesDir() { return path.join(config.paths().home, 'presales'); }
function classifyFile() { return path.join(presalesDir(), 'classify.json'); }
function snapshotFile(root) { return path.join(root || config.ROOT, 'data', 'presales-classify.js'); }
function minutesFile(root) { return path.join(root || config.ROOT, 'data', 'minutes.json'); }
function ledgerFile(root) { return path.join(root || config.ROOT, 'data', 'customer_ledger.json'); }
function casesFile(root) { return path.join(root || config.ROOT, 'data', 'cases.json'); }

function readCache() {
  const doc = config.readJson(classifyFile());
  const items = doc && doc.items && typeof doc.items === 'object' ? doc.items : {};
  return { version: 1, updatedAt: (doc && doc.updatedAt) || '', engine: (doc && doc.engine) || '', items: items };
}
function writeCache(doc) {
  const out = { version: 1, updatedAt: nowIso(), engine: doc.engine || '', items: {} };
  for (const id of Object.keys(doc.items || {})) {
    const it = doc.items[id];
    if (!it || KINDS.indexOf(it.kind) < 0) continue;
    out.items[id] = {
      hash: safe(it.hash, 24), kind: it.kind, customer: safe(it.customer, 20),
      confidence: ['high', 'medium', 'low'].indexOf(it.confidence) >= 0 ? it.confidence : 'low',
      source: it.source === 'ai' ? 'ai' : 'rule', at: safe(it.at, 24) || out.updatedAt
    };
  }
  config.secureWrite(classifyFile(), JSON.stringify(out, null, 2));
  return out;
}
function materialize(doc, root) {
  const snap = { version: 1, updatedAt: doc.updatedAt || nowIso(), items: {} };
  for (const id of Object.keys(doc.items || {})) {
    const it = doc.items[id];
    if (!it || KINDS.indexOf(it.kind) < 0) continue;
    snap.items[id] = { kind: it.kind, customer: it.customer || '', confidence: it.confidence || 'low' };
  }
  const fp = snapshotFile(root);
  config.secureWrite(fp, '// Open Workbench · 听记分类快照（本地桥写入；只含会议类型与客户归属）\nwindow.__PRESALES_CLASSIFY__ = '
    + JSON.stringify(snap) + ';\n');
  return fp;
}

/* ---------------- 听记 / 客户字典 ---------------- */
function minutesRaw(root) {
  const doc = config.readJson(minutesFile(root));
  if (!doc || !Array.isArray(doc.items)) return [];
  return doc.items.filter(m => m && m.id).map(m => ({
    id: String(m.id),
    title: String(m.title || ''),
    startTime: String(m.startTime || ''),
    summary: String(m.summary || ''),
    todos: (m.todos || []).map(t => ({ text: String((t && t.text) || '') })).filter(t => t.text)
  }));
}
function hashOf(m) {
  return crypto.createHash('sha1')
    .update([m.title || '', m.summary || '', (m.todos || []).map(t => t.text || '').join('|')].join('\u0000'))
    .digest('hex').slice(0, 16);
}

/* 台账客户 + 运行记录里的客户合成候选表；别名用于确定性匹配 */
function buildDict(root) {
  const doc = config.readJson(ledgerFile(root)) || {};
  const byName = new Map();
  for (const c of doc.customers || []) {
    const name = safe(c.name, 20);
    if (!name) continue;
    const aliases = [name].concat(c.aliases || [], c.groupKeys || []).map(a => safe(a, 20)).filter(a => a.length >= 2);
    byName.set(name, { name: name, aliases: Array.from(new Set(aliases)), recent: [] });
  }
  for (const it of doc.items || []) {
    const name = safe(it.customer, 20);
    if (!name) continue;
    let e = byName.get(name);
    if (!e) { e = { name: name, aliases: [name], recent: [] }; byName.set(name, e); }
    const title = safe(it.title, 40);
    if (title && e.recent.length < 2 && e.recent.indexOf(title) < 0) e.recent.push(title);
  }
  for (const run of store.list()) {
    const name = safe(run.card && run.card.customer, 20);
    if (!name) continue;
    const canon = resolveCustomer(name, { list: Array.from(byName.values()), alias: new Map() }) || name;
    if (!byName.has(canon)) byName.set(canon, { name: canon, aliases: [canon], recent: [] });
  }
  const alias = new Map();
  for (const e of byName.values()) for (const a of e.aliases) if (!alias.has(a)) alias.set(a, e.name);
  const list = Array.from(byName.values())
    .sort((a, b) => (b.recent.length - a.recent.length) || a.name.localeCompare(b.name, 'zh'))
    .slice(0, LEDGER_LIMIT);
  return { list: list, alias: alias };
}

/* 客户名归一：先精确别名，再双向子串（「中国示例客户甲」→「示例客户甲」这种台账口径差异） */
function resolveCustomer(name, dict) {
  const s = safe(name, 20);
  if (!s) return '';
  if (dict.alias && dict.alias.has(s)) return dict.alias.get(s);
  let best = '';
  for (const e of dict.list || []) {
    for (const a of e.aliases) {
      if (a.length < 2) continue;
      if (s.indexOf(a) < 0 && !(s.length >= 2 && a.indexOf(s) >= 0)) continue;
      if (a.length > best.length) best = e.name;
    }
  }
  return best || s;
}

function matchCustomer(m, dict) {
  const blob = String(m.title || '') + ' ' + String(m.summary || '') + ' '
    + (m.todos || []).map(t => t.text || '').join(' ');
  let best = null;
  for (const [a, name] of dict.alias) {
    if (a.length < 2 || blob.indexOf(a) < 0) continue;
    if (!best || a.length > best.alias.length) best = { alias: a, name: name };
  }
  return best ? best.name : '';
}

/* ---------------- 规则兜底（AI 不可用时仍给出可用结果，标 source=rule） ---------------- */
const STRONG_INTERNAL_RE = /(内部|筹备|周会|日会|早会|晨会|例会|团队会|复盘|对齐会)/;
const WEAK_INTERNAL_RE = /(评审|规划|分享会|培训)/;
const CALL_RE = /^与.+的(语音通话|视频会议)/;
function ruleOf(m, source) {
  const title = String(m.title || '');
  const customer = m.customerHint || '';
  let kind;
  if (STRONG_INTERNAL_RE.test(title)) kind = '内部沟通';
  /* 标题直接点名客户、又没有强内部标记（筹备/内部/例会）时，按客户会见处理 */
  else if (customer && title.indexOf(customer) >= 0) kind = '客户拜访';
  else if (WEAK_INTERNAL_RE.test(title) || CALL_RE.test(title)) kind = '内部沟通';
  else if (customer || /【客】/.test(title)) kind = '客户拜访';
  else kind = '内部沟通';
  return { kind: kind, customer: customer, confidence: 'low', source: source || 'rule' };
}

/* ---------------- AI 批量判定 ---------------- */
function buildPrompt(batch, dict) {
  const dictLines = dict.list.map(e => '- ' + e.name
    + '（别名：' + e.aliases.join('、') + '）'
    + (e.recent.length ? '；近期记录：' + e.recent.join(' / ') : '')).join('\n');
  const payload = batch.map(m => ({
    id: m.id,
    title: safe(m.title, 80),
    date: m.startTime.slice(0, 10),
    summary: safe(m.summary, MAX_SUMMARY),
    todos: (m.todos || []).slice(0, MAX_TODOS).map(t => safe(t.text, 80)),
    hint: m.customerHint || ''
  }));
  return [
    '你是阿里云售前工作台的会议分类助手。下面是几条钉钉 AI 听记的元数据，请逐条判断会议类型并挂到已知客户。',
    '',
    '判定口径：',
    '- 客户拜访：参会方包含外部客户企业，或会议内容直接面向客户（现场交流、远程沟通、workshop、POC/测试支持、方案汇报、客户培训、客户问题排查）。',
    '- 内部沟通：阿里内部会议，包括周会/日会/早会/例会、内部筹备、内部评审、内部复盘、内部规划，以及与 TAM/产品/交付等内部同事的沟通。即使议题是某个客户，只要参会双方都是内部同事，也算内部沟通。',
    '- 只看给定材料判断，不要臆测参会人身份；实在判断不了时按内部沟通，confidence 写 low。',
    '',
    '客户候选（优先取下列客户名；标题/摘要里明确出现企业名但不在候选里时，可填该企业简称；看不出客户就填空串，不要编造）：',
    dictLines || '（无）',
    '',
    'hint 是台账别名的确定性匹配结果，仅作参考；若摘要明确指向候选里的其他客户，以摘要为准。',
    '',
    '输出严格 JSON（不要 Markdown 围栏、不要解释）：',
    '{"items":[{"id":"听记id","kind":"客户拜访或内部沟通","customer":"候选客户名或空串","confidence":"high|medium|low"}]}',
    '要求：items 覆盖输入的每一条 id；kind 只能是「客户拜访」或「内部沟通」；不要输出任何个人姓名。',
    '',
    '听记：',
    JSON.stringify(payload)
  ].join('\n');
}

function normalizeAnswer(data, batch, dict) {
  const out = new Map();
  const arr = data && Array.isArray(data.items) ? data.items : [];
  for (const x of arr) {
    const id = String((x && x.id) || '');
    if (!id) continue;
    const kind = String(x.kind || '');
    if (KINDS.indexOf(kind) < 0) continue;
    let customer = safe(x.customer, 20);
    if (/^(客户|某客户|未知|其他|无|不详)$/.test(customer)) customer = '';
    if (customer) {
      const canon = resolveCustomer(customer, dict);
      customer = dict.alias.has(canon) ? canon : newCustomer(canon, batch.find(m => m.id === id));
    }
    const confidence = ['high', 'medium', 'low'].indexOf(String(x.confidence)) >= 0 ? String(x.confidence) : 'low';
    out.set(id, { kind: kind, customer: customer, confidence: confidence, source: 'ai' });
  }
  for (const m of batch) if (!out.has(m.id)) out.set(m.id, ruleOf(m, 'rule'));
  return out;
}

/* 台账外的新客户：去掉「集团/公司」等后缀统一口径，且必须能在本条听记文本里找到企业名，防止臆造 */
const CORP_SUFFIX_RE = /(股份有限公司|有限责任公司|有限公司|集团|公司)$/;
function newCustomer(name, m) {
  const core = String(name || '').replace(CORP_SUFFIX_RE, '');
  if (core.length < 2) return '';
  const blob = String((m && m.title) || '') + ' ' + String((m && m.summary) || '') + ' '
    + ((m && m.todos) || []).map(t => t.text || '').join(' ');
  return blob.indexOf(core) >= 0 ? core : '';
}

function chunk(arr, n) {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

/* 补挂：第一轮没挂上客户的听记，按主题与客户「近期记录」比对再认一次（宁缺毋滥） */
function buildAssocPrompt(batch, dict) {
  const dictLines = dict.list.filter(e => e.recent.length).map(e => '- ' + e.name + '：' + e.recent.join(' / ')).join('\n');
  const payload = batch.map(m => ({
    id: m.id,
    title: safe(m.title, 80),
    date: m.startTime.slice(0, 10),
    summary: safe(m.summary, MAX_SUMMARY),
    todos: (m.todos || []).slice(0, MAX_TODOS).map(t => safe(t.text, 80))
  }));
  return [
    '你是阿里云售前工作台的客户关联助手。下面的听记没有识别出客户，请结合客户近期记录判断主题是否明显属于某个客户。',
    '规则：只有主题与某客户的近期记录明显对应时才填写；只是行业相同、或无法确认时留空。不要从人名推断客户。',
    '',
    '客户近期记录：',
    dictLines || '（无）',
    '',
    '输出严格 JSON：{"items":[{"id":"听记id","customer":"客户名或空串"}]}；customer 只能取下列客户名：',
    dict.list.map(e => e.name).join('、') || '（无）',
    '',
    '听记：',
    JSON.stringify(payload)
  ].join('\n');
}

async function assocPass(todo, dict, askJson, o, next) {
  const blanks = todo.filter(m => next[m.id] && !next[m.id].customer);
  if (!blanks.length) return { changed: 0, failed: 0, note: '' };
  const batches = chunk(blanks, Math.max(1, Number(o.assocBatchSize) || 24));
  let changed = 0, failed = 0, note = '';
  for (const batch of batches) {
    let r;
    try { r = await askJson(buildAssocPrompt(batch, dict), { localOnly: true, timeoutMs: o.timeoutMs || 180000 }); }
    catch (e) { r = { ok: false, note: String((e && e.message) || e) }; }
    if (!r || !r.ok || !r.data) { failed += 1; note = (r && r.note) || note; continue; }
    const arr = Array.isArray(r.data.items) ? r.data.items : [];
    for (const x of arr) {
      const id = String((x && x.id) || '');
      const raw = safe(x && x.customer, 20);
      if (!id || !raw) continue;
      const canon = resolveCustomer(raw, dict);
      if (!canon || !dict.alias.has(canon)) continue;
      const cur = next[id];
      if (!cur || cur.customer) continue;
      next[id] = Object.assign({}, cur, { customer: canon });
      changed += 1;
    }
  }
  return { changed: changed, failed: failed, note: note };
}

/* 增量分类：未变化（哈希一致）的条目直接复用缓存；force 时全部重判。
 * opts.askJson 可注入（测试不调模型）；opts.onProgress 每批回调一次。 */
async function classifyAll(opts) {
  const o = opts || {};
  const root = o.root;
  const askJson = o.askJson || ai.askJson;
  const dict = buildDict(root);
  const list = minutesRaw(root);
  const cache = readCache();
  const next = Object.assign({}, cache.items);
  const todo = [];
  for (const m of list) {
    const hash = hashOf(m);
    if (!o.force && next[m.id] && next[m.id].hash === hash) continue;
    todo.push({ id: m.id, title: m.title, startTime: m.startTime, summary: m.summary, todos: m.todos, hash: hash, customerHint: matchCustomer(m, dict) });
  }
  const result = { ok: true, total: list.length, pending: todo.length, done: 0, failed: 0, engine: '', note: '' };
  if (!todo.length) {
    if (!fs.existsSync(snapshotFile(root))) materialize(cache, root);
    return result;
  }
  const batches = chunk(todo, Math.max(1, Number(o.batchSize) || BATCH));
  let cursor = 0;
  let engine = '';
  async function worker() {
    while (cursor < batches.length) {
      const batch = batches[cursor++];
      let r;
      try { r = await askJson(buildPrompt(batch, dict), { localOnly: true, timeoutMs: o.timeoutMs || 180000 }); }
      catch (e) { r = { ok: false, note: 'AI 调用异常：' + safe((e && e.message) || e, 120) }; }
      if (r && r.ok && r.data) {
        engine = r.engine || engine;
        const got = normalizeAnswer(r.data, batch, dict);
        for (const m of batch) {
          const v = got.get(m.id) || ruleOf(m, 'rule');
          next[m.id] = { hash: m.hash, kind: v.kind, customer: v.customer, confidence: v.confidence, source: v.source, at: nowIso() };
        }
      } else {
        result.failed += 1;
        result.note = (r && r.note) || 'AI 分类失败';
        for (const m of batch) {
          const v = ruleOf(m, 'rule');
          next[m.id] = { hash: m.hash, kind: v.kind, customer: v.customer, confidence: 'low', source: 'rule', at: nowIso() };
        }
      }
      result.done += batch.length;
      if (typeof o.onProgress === 'function') { try { o.onProgress(result); } catch (e) { /* 页面异常不影响识别 */ } }
    }
  }
  await Promise.all(Array.from({ length: Math.min(o.concurrency || CONCURRENCY, batches.length) }, worker));
  if (o.assocPass !== false) {
    const ap = await assocPass(todo, dict, askJson, o, next);
    result.assocChanged = ap.changed;
    if (ap.failed && !result.note) result.note = '补挂客户失败：' + ap.note;
  }
  const ids = new Set(list.map(m => m.id));
  const items = {};
  for (const id of Object.keys(next)) if (ids.has(id)) items[id] = next[id];
  const doc = writeCache({ engine: engine, items: items });
  materialize(doc, root);
  return result;
}

/* ---------------- 读取侧 ---------------- */
function summarize(root) {
  const list = minutesRaw(root);
  const cache = readCache();
  let done = 0, visit = 0, internal = 0;
  for (const m of list) {
    const c = cache.items[m.id];
    if (!c || c.hash !== hashOf(m)) continue;
    done += 1;
    if (c.kind === '客户拜访') visit += 1;
    else if (c.kind === '内部沟通') internal += 1;
  }
  return {
    total: list.length, done: done, pending: list.length - done,
    visit: visit, internal: internal, updatedAt: cache.updatedAt || '', engine: cache.engine || ''
  };
}
function forMinutes(root) {
  const cache = readCache();
  const out = {};
  for (const m of minutesRaw(root)) {
    const c = cache.items[m.id];
    if (!c || c.hash !== hashOf(m)) continue;
    out[m.id] = { kind: c.kind, customer: c.customer || '', confidence: c.confidence || 'low', source: c.source || 'ai' };
  }
  return out;
}

/* 客户关联：台账记录 / 案例 / 运行记录 / 同客户听记 */
function assocFor(customer, opts) {
  const o = opts || {};
  const root = o.root;
  const dict = buildDict(root);
  const canon = resolveCustomer(customer, dict);
  if (!canon) return null;
  const entry = dict.list.find(e => e.name === canon);
  const names = new Set([canon].concat(entry ? entry.aliases : []));
  const hit = s => Array.from(names).some(n => n.length >= 2 && String(s || '').indexOf(n) >= 0);

  const ledgerDoc = config.readJson(ledgerFile(root)) || {};
  const ledger = (ledgerDoc.items || []).filter(it => hit(it.customer)).slice(0, 6)
    .map(it => ({ title: safe(it.title, 60), status: safe(it.status, 8), at: safe(it.firstSeen || it.lastProgressDate, 10), source: safe(it.source, 12) }));

  const casesDoc = config.readJson(casesFile(root));
  const caseArr = Array.isArray(casesDoc) ? casesDoc : ((casesDoc && (casesDoc.items || casesDoc.cases)) || []);
  const cases = caseArr.filter(c => hit(c.cust) || hit(c.title)).slice(0, 4)
    .map(c => ({ id: safe(c.id, 24), title: safe(c.title, 60) }));

  const runs = store.list().filter(r => hit(r.card && r.card.customer)).slice(0, 6)
    .map(r => ({ id: r.id, stage: r.stage || '', customer: safe(r.card && r.card.customer, 20), minuteTitle: safe(r.minute && r.minute.title, 60) }));

  const cls = forMinutes(root);
  const minutes = minutesRaw(root)
    .filter(m => m.id !== o.excludeId && cls[m.id] && names.has(cls[m.id].customer))
    .slice(0, 8)
    .map(m => ({ id: m.id, title: safe(m.title, 60), startTime: safe(m.startTime, 19), kind: cls[m.id].kind }));

  return { customer: canon, ledger: ledger, cases: cases, runs: runs, minutes: minutes };
}

module.exports = {
  KINDS, BATCH, classifyFile, snapshotFile, readCache, writeCache, materialize,
  minutesRaw, hashOf, buildDict, resolveCustomer, matchCustomer, ruleOf,
  buildPrompt, normalizeAnswer, classifyAll, summarize, forMinutes, assocFor
};
