'use strict';
/*
 * Open Workbench · Router-Worker v0（确定性路由 + 白名单策略 + Worker SDK）
 *
 * 对外只做「任务描述 → 候选 Worker」的只读规划：不调模型、不执行、不回显任务正文。
 * 执行面仍是 scripts/lib/tasks/inbound（白名单 kind + 资源租约 + 去重），
 * 本模块把 Worker 声明（关键词 / 能力标签 / 对应 kind）与执行面隔开，新增 Worker
 * 只需在 WORKERS 注册并让 inbound 提供同名 kind。
 *
 * 边界：
 *   - WORKERS 只含桥内已注册执行器的 kind，未注册的 kind 不进取景框（避免规划出永远排队的任务）；
 *   - policy 只认「显式关闭」列表（config.router.off）与队列是否接线，默认放行；
 *   - plan 的结果是固定词表命中，不含用户原文，可安全进日志 / MCP 应答。
 */
const TASKS = require('../tasks/inbound');

const MAX_TEXT = 500;
const MAX_LIMIT = 5;
const MAX_CAPS = 8;
const ID_RE = /^[a-z][a-z0-9.]{2,40}$/;

function clip(s, n) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}
function textOf(v) {
  const s = String(v == null ? '' : v);
  let out = '';
  for (let i = 0; i < s.length && out.length < MAX_TEXT; i++) {
    const c = s.charCodeAt(i);
    out += (c < 32 || c === 127) ? ' ' : s[i];
  }
  return out.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
}
function capsOf(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const x of v.slice(0, MAX_CAPS)) {
    const s = String(x == null ? '' : x).trim().toLowerCase().slice(0, 24);
    if (s && out.indexOf(s) < 0) out.push(s);
  }
  return out;
}

/* Worker SDK：声明即契约。kind 必须在 inbound 白名单里，执行走任务面。 */
function defineWorker(def) {
  const d = def || {};
  const id = String(d.id || '').trim();
  if (!ID_RE.test(id)) throw new Error('worker id 不合法：' + clip(id, 40));
  if (TASKS.KINDS.indexOf(d.kind) < 0) throw new Error('worker kind 不在入站白名单：' + clip(d.kind, 40));
  const keywords = (Array.isArray(d.keywords) ? d.keywords : [])
    .map(x => String(x == null ? '' : x).trim().toLowerCase())
    .filter(x => x && x.length <= 24)
    .filter((x, i, a) => a.indexOf(x) === i)
    .slice(0, 12);
  if (!keywords.length) throw new Error('worker 至少一个关键词：' + id);
  return Object.freeze({
    id: id,
    title: clip(d.title || id, 60),
    kind: d.kind,
    capabilities: capsOf(d.capabilities),
    keywords: Object.freeze(keywords),
    resources: Object.freeze((TASKS.KIND_RESOURCES[d.kind] || []).slice()),
    risk: ['low', 'mid', 'high'].indexOf(d.risk) >= 0 ? d.risk : 'mid'
  });
}

const WORKERS = Object.freeze([
  defineWorker({
    id: 'reply.triage', title: '待回复会话分诊', kind: 'reply.triage.run',
    capabilities: ['im', 'reply'], risk: 'low',
    keywords: ['回复', '分诊', '待回复', '消息', '群聊', 'reply', 'triage', 'inbox']
  }),
  defineWorker({
    id: 'crs.scan', title: 'CRS 报告扫描', kind: 'crs.scan',
    capabilities: ['crs', 'report'], risk: 'low',
    keywords: ['crs', '报告扫描', '报备', '扫描', 'scan']
  }),
  defineWorker({
    id: 'report.weekly', title: '周报生成', kind: 'report.weekly',
    capabilities: ['report', 'weekly'], risk: 'mid',
    keywords: ['周报', '双周报', 'weekly', '总结', '汇报']
  })
]);

function byId(id) {
  const s = String(id == null ? '' : id);
  return WORKERS.filter(w => w.id === s || w.kind === s)[0] || null;
}

function offList(v) {
  if (!Array.isArray(v)) return [];
  return v.slice(0, 20).map(x => String(x == null ? '' : x).trim()).filter(Boolean);
}

/* policy：默认放行；显式关闭（router.off）或队列未接线时给出稳定原因码。
 * executable 只表示「现在提交就会有人执行」，不等于「调用方有 task scope」——scope 由 MCP key 把关。 */
function policy(worker, opts) {
  const o = opts || {};
  if (!worker) return { allowed: false, executable: false, code: 'unknown_worker', reason: '未知 Worker' };
  const off = offList(o.off);
  if (off.indexOf(worker.id) >= 0 || off.indexOf(worker.kind) >= 0) {
    return { allowed: false, executable: false, code: 'off', reason: 'Worker 已被配置关闭（router.off）' };
  }
  const executable = o.queue !== false;
  return { allowed: true, executable: executable, code: executable ? 'ok' : 'queue_off', reason: executable ? '' : '长任务队列未接线，仅可规划' };
}

function score(worker, text, caps) {
  const hits = [];
  let n = 0;
  for (const k of worker.keywords) if (text.indexOf(k) >= 0) { hits.push(k); n += 3; }
  for (const c of caps) if (worker.capabilities.indexOf(c) >= 0) n += 2;
  if (text.indexOf(worker.id) >= 0 || text.indexOf(worker.kind) >= 0) n += 10;
  return { score: n, hits: hits };
}

function plan(input, opts) {
  const i = input || {};
  const text = textOf(i.text).toLowerCase();
  if (!text) return { ok: false, code: 'bad_text', note: 'text 为空（≤' + MAX_TEXT + ' 字）' };
  const limit = Math.min(Math.max(Number(i.limit) || 3, 1), MAX_LIMIT);
  const caps = capsOf(i.capabilities);
  const ranked = WORKERS.map(w => {
    const s = score(w, text, caps);
    const p = policy(w, opts);
    return {
      worker: { id: w.id, title: w.title, kind: w.kind, resources: w.resources, risk: w.risk },
      score: s.score, hits: s.hits,
      allowed: p.allowed, executable: p.executable && p.allowed,
      reason: p.reason || undefined
    };
  }).filter(r => r.score > 0);
  ranked.sort((a, b) => b.score - a.score || WORKERS.findIndex(w => w.id === a.worker.id) - WORKERS.findIndex(w => w.id === b.worker.id));
  const out = ranked.slice(0, limit);
  return {
    ok: true,
    plan: out,
    count: out.length,
    note: out.length ? '只读规划：执行请走 sa_task_submit（task scope）' : '未命中任何 Worker；可换关键词或直接按 kind 提交'
  };
}

/* SDK 直用入口：Worker → 任务面（调用方仍需自备 inbound 实例） */
function submit(workerId, input, svc) {
  const w = byId(workerId);
  const p = policy(w, Object.assign({}, input || {}, { queue: !!(svc && typeof svc.submit === 'function') }));
  if (!p.allowed) return { ok: false, code: p.code, note: p.reason };
  if (!p.executable) return { ok: false, code: p.code, note: p.reason };
  const i = input || {};
  const r = svc.submit({ kind: w.kind, ref: i.ref, priority: i.priority, by: i.by });
  return Object.assign({}, r, { worker: w.id });
}

function list() {
  return WORKERS.map(w => ({ id: w.id, title: w.title, kind: w.kind, capabilities: w.capabilities, resources: w.resources, risk: w.risk }));
}

module.exports = { WORKERS, MAX_TEXT, MAX_LIMIT, defineWorker, list, byId, policy, plan, submit };
