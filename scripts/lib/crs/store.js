'use strict';
/*
 * Open Workbench · CRS 报备草稿 / 宿主任务队列（OW_HOME/crs-jobs.json，0600，仓库外）
 *
 * 为什么不在 data/：草稿含客户名与额度诉求，任务结果含 CRS 单号；这些是个人运营数据，
 * 按本站既有口径只落 OW_HOME、不进快照、不入 git。
 *
 * 状态机：
 *   draft（页面草稿，可编辑）--人工 confirm--> queued --宿主 claim--> claimed
 *   claimed --宿主回写--> submitted | failed；queued --人取消--> cancelled
 * 硬闸门：
 *   1) 入队必须带 confirm===true，写入 confirmedAt/By —— 没有人工确认绝不排队；
 *   2) 同客户同模型（fp）同时只能有一个排队/执行中的任务；
 *   3) result 对终态幂等：同 demandId 重放返回 replay，不同 demandId 返回 conflict；
 *   4) 本模块没有任何 CRS 工具名或网络调用，写 CRS 只发生在宿主任务里。
 */
const fs = require('fs');
const path = require('path');
const config = require('../config');
const F = require('../../../assets/models/crs-file-model');

const VERSION = 1;
const DAY = 86400000;
const DRAFT_KEEP_DAYS = 45;
const JOB_KEEP_DAYS = 90;
const CLAIM_TTL_MS = 30 * 60000;
const MAX_EVENTS = 20;

function homeOf(opts) { return (opts && opts.home) || config.paths().home; }
function file(home) { return path.join(home, 'crs-jobs.json'); }
function iso(ms) { return new Date(ms).toISOString(); }
function clone(x) { return JSON.parse(JSON.stringify(x)); }
function readJson(fp) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; } }
function rand(n) { return Math.random().toString(36).slice(2, 2 + n); }
function newId(prefix, now) { return prefix + '_' + Number(now).toString(36) + rand(4); }
function ev(t, by, note, now) { return { at: iso(now), t: t, by: String(by || '').slice(0, 40), note: String(note || '').slice(0, 160) }; }
function pushEv(job, t, by, note, now) {
  job.events = Array.isArray(job.events) ? job.events : [];
  job.events.push(ev(t, by, note, now));
  if (job.events.length > MAX_EVENTS) job.events = job.events.slice(-MAX_EVENTS);
}

function blank() { return { version: VERSION, updatedAt: null, drafts: [], jobs: [] }; }
function prune(doc, now) {
  doc.drafts = (doc.drafts || []).filter(function (d) {
    if (d.status === 'queued' || d.status === 'submitted') return true;
    const t = Date.parse(d.updatedAt || d.at || '') || now;
    return now - t < DRAFT_KEEP_DAYS * DAY;
  });
  doc.jobs = (doc.jobs || []).filter(function (j) {
    if (F.ACTIVE.indexOf(j.status) >= 0) return true;
    const t = Date.parse(j.updatedAt || j.at || '') || now;
    return now - t < JOB_KEEP_DAYS * DAY;
  });
  return doc;
}
function load(opts) {
  const doc = readJson(file(homeOf(opts))) || blank();
  doc.version = VERSION;
  doc.drafts = Array.isArray(doc.drafts) ? doc.drafts : [];
  doc.jobs = Array.isArray(doc.jobs) ? doc.jobs : [];
  return prune(doc, Date.now());
}
function save(doc, opts) {
  doc.updatedAt = iso(Date.now());
  config.secureWrite(file(homeOf(opts)), JSON.stringify(doc, null, 2));
  return doc;
}
function err(code, note, extra) { return Object.assign({ ok: false, code: code, note: note }, extra || {}); }

function findDraft(doc, id) { return (doc.drafts || []).filter(function (d) { return d.id === id; })[0] || null; }
function findJob(doc, id) { return (doc.jobs || []).filter(function (j) { return j.id === id; })[0] || null; }

/* ---------------- 草稿 ---------------- */
function addDraft(form, opts) {
  const o = opts || {};
  const now = o.now || Date.now();
  const doc = load(o);
  const draft = {
    id: o.id || newId('crsd', now),
    at: iso(now), updatedAt: iso(now), status: 'draft',
    source: String(o.source || 'manual').slice(0, 20),
    sourceRef: o.sourceRef && typeof o.sourceRef === 'object' ? clone(o.sourceRef) : {},
    notes: F.clip(o.notes || '', 300),
    form: F.normalizeForm(form),
    confirmedAt: null, confirmedBy: null, lastJobId: null
  };
  doc.drafts.unshift(draft);
  save(doc, o);
  return { ok: true, draft: draft };
}
function getDraft(id, opts) {
  const d = findDraft(load(opts), String(id || ''));
  return d ? { ok: true, draft: d } : err('not_found', '草稿不存在或已过期');
}
function updateDraft(id, patch, opts) {
  const o = opts || {};
  const now = o.now || Date.now();
  const doc = load(o);
  const d = findDraft(doc, String(id || ''));
  if (!d) return err('not_found', '草稿不存在或已过期');
  const active = doc.jobs.filter(function (j) { return j.draftId === d.id && F.ACTIVE.indexOf(j.status) >= 0; })[0];
  if (active) return err('busy', '该草稿已有排队/执行中的任务，不能再改');
  const p = patch && typeof patch === 'object' ? patch : {};
  d.form = F.normalizeForm(Object.assign({}, d.form, p.form && typeof p.form === 'object' ? p.form : p));
  if (p.notes != null) d.notes = F.clip(p.notes, 300);
  d.updatedAt = iso(now);
  save(doc, o);
  return { ok: true, draft: d, gate: F.gate(d.form) };
}
function deleteDraft(id, opts) {
  const o = opts || {};
  const doc = load(o);
  const d = findDraft(doc, String(id || ''));
  if (!d) return err('not_found', '草稿不存在或已过期');
  const active = doc.jobs.filter(function (j) { return j.draftId === d.id && F.ACTIVE.indexOf(j.status) >= 0; })[0];
  if (active) return err('busy', '该草稿已有排队/执行中的任务，先取消任务');
  doc.drafts = doc.drafts.filter(function (x) { return x.id !== d.id; });
  save(doc, o);
  return { ok: true, id: d.id };
}
function queueDraft(id, opts) {
  const o = opts || {};
  const now = o.now || Date.now();
  const doc = load(o);
  const d = findDraft(doc, String(id || ''));
  if (!d) return err('not_found', '草稿不存在或已过期');
  if (o.confirm !== true) return err('need_confirm', '需人工确认后才能进入报备队列');
  const g = F.gate(d.form);
  if (!g.ok) return err('incomplete', '还缺：' + g.missing.join('、'), { missing: g.missing });
  const fp = F.fpOf(d.form);
  const active = doc.jobs.filter(function (j) { return j.fp === fp && F.ACTIVE.indexOf(j.status) >= 0; })[0];
  if (active) return err('already_queued', '同客户同模型已有任务在执行：' + active.id, { job: active });
  const by = String(o.by || o.confirmedBy || '').slice(0, 40);
  d.confirmedAt = iso(now);
  d.confirmedBy = by;
  d.status = 'queued';
  d.updatedAt = iso(now);
  const job = {
    id: newId('crsj', now), draftId: d.id, fp: fp,
    at: iso(now), updatedAt: iso(now), status: 'queued', attempts: 0,
    confirmedAt: d.confirmedAt, confirmedBy: by,
    claimedAt: null, claimedBy: null,
    form: clone(d.form), resume: null, result: null,
    events: [ev('queued', by, '人工确认后入队', now)]
  };
  d.lastJobId = job.id;
  doc.jobs.unshift(job);
  save(doc, o);
  return { ok: true, draft: d, job: job };
}

/* ---------------- 宿主任务 ---------------- */
function claim(opts) {
  const o = opts || {};
  const now = o.now || Date.now();
  const ttl = Number(o.ttlMs) > 0 ? Number(o.ttlMs) : CLAIM_TTL_MS;
  const by = String(o.by || 'host').slice(0, 40);
  const limit = Math.max(1, Math.min(Number(o.limit) || 1, 10));
  const doc = load(o);
  const picked = [];
  doc.jobs.sort(function (a, b) { return String(a.at).localeCompare(String(b.at)); });
  for (const j of doc.jobs) {
    if (picked.length >= limit) break;
    const stale = j.status === 'claimed' && (Date.parse(j.claimedAt || '') || 0) < now - ttl;
    if (j.status !== 'queued' && !stale) continue;
    if (stale) pushEv(j, 'reclaim', by, '上次认领超时，重新分派', now);
    j.status = 'claimed';
    j.claimedAt = iso(now);
    j.claimedBy = by;
    j.attempts = (Number(j.attempts) || 0) + 1;
    j.updatedAt = iso(now);
    picked.push(j);
  }
  if (picked.length) save(doc, o);
  return { ok: true, jobs: picked, count: picked.length };
}

function normResult(p) {
  const o = p && typeof p === 'object' ? p : {};
  const warnings = Array.isArray(o.warnings)
    ? o.warnings.map(function (x) { return String(x || '').slice(0, 120); }).filter(Boolean).slice(0, 6) : [];
  return {
    ok: o.ok === true,
    submitted: o.submitted === true,
    saved: o.saved === true || (o.demandId != null && o.demandId !== ''),
    phase: ['validate', 'save', 'submit'].indexOf(o.phase) >= 0 ? o.phase : '',
    demandId: o.demandId == null ? '' : String(o.demandId).slice(0, 40),
    demandPlanId: o.demandPlanId == null ? '' : String(o.demandPlanId).slice(0, 40),
    deliveryPlanId: o.deliveryPlanId == null ? '' : String(o.deliveryPlanId).slice(0, 40),
    approvalStatus: String(o.approvalStatus || '').slice(0, 40),
    deliveryStatus: String(o.deliveryStatus || '').slice(0, 40),
    warnings: warnings,
    error: String(o.error || o.note || '').replace(/\s+/g, ' ').slice(0, 300)
  };
}

function writeResult(id, payload, opts) {
  const o = opts || {};
  const now = o.now || Date.now();
  const by = String(o.by || 'host').slice(0, 40);
  const doc = load(o);
  const j = findJob(doc, String(id || ''));
  if (!j) return err('not_found', '任务不存在');
  const r = normResult(payload);
  /* 终态幂等：同一个 demandId 重放不报错；换单号一律拒（防两份回写互相覆盖） */
  if (j.status === 'submitted') {
    const same = r.ok && r.submitted && j.result && j.result.demandId === r.demandId;
    return same ? { ok: true, replay: true, job: j } : err('conflict', '任务已提交，拒绝覆盖');
  }
  if (j.status === 'cancelled') return err('conflict', '任务已取消，不能再回写');
  j.result = r;
  j.submittedAt = r.ok && r.submitted ? iso(now) : null;
  j.updatedAt = iso(now);
  const ok = r.ok && r.submitted;
  j.status = ok ? 'submitted' : 'failed';
  pushEv(j, ok ? 'submitted' : 'failed', by, ok ? ('CRS 单号 ' + (r.demandPlanId || r.demandId)) : (r.error || '执行失败'), now);
  const d = findDraft(doc, j.draftId);
  if (d) {
    d.updatedAt = iso(now);
    d.lastJobId = j.id;
    if (ok) {
      d.status = 'submitted';
      d.remote = F.clip(JSON.stringify({
        demandId: r.demandId, demandPlanId: r.demandPlanId,
        deliveryPlanId: r.deliveryPlanId, approvalStatus: r.approvalStatus
      }), 300);
    } else {
      d.status = 'draft';
    }
  }
  save(doc, o);
  return { ok: true, job: j, draft: d };
}
function failJob(id, note, opts) {
  return writeResult(id, { ok: false, phase: 'submit', error: String(note || '执行失败') }, opts);
}
function cancelJob(id, opts) {
  const o = opts || {};
  const now = o.now || Date.now();
  const doc = load(o);
  const j = findJob(doc, String(id || ''));
  if (!j) return err('not_found', '任务不存在');
  if (j.status !== 'queued') return err('not_cancellable', '只有排队中的任务能取消；执行中的请等回写或重试');
  j.status = 'cancelled';
  j.updatedAt = iso(now);
  pushEv(j, 'cancelled', o.by, String(o.note || ''), now);
  const d = findDraft(doc, j.draftId);
  if (d && d.status === 'queued') { d.status = 'draft'; d.updatedAt = iso(now); }
  save(doc, o);
  return { ok: true, job: j, draft: d || null };
}
/* 失败重试：沿用任务里的表单快照（草稿若已改过，以最新草稿为准） */
function requeueJob(id, opts) {
  const o = opts || {};
  const now = o.now || Date.now();
  const doc = load(o);
  const j = findJob(doc, String(id || ''));
  if (!j) return err('not_found', '任务不存在');
  if (j.status !== 'failed' && j.status !== 'cancelled') return err('not_retryable', '只有失败/取消的任务能重试');
  const d = findDraft(doc, j.draftId);
  if (d) {
    const g = F.gate(d.form);
    if (!g.ok) return err('incomplete', '还缺：' + g.missing.join('、'), { missing: g.missing });
    j.form = clone(d.form);
  }
  const fp = F.fpOf(j.form);
  const active = doc.jobs.filter(function (x) { return x.id !== j.id && x.fp === fp && F.ACTIVE.indexOf(x.status) >= 0; })[0];
  if (active) return err('already_queued', '同客户同模型已有任务在执行：' + active.id);
  /* 已保存但未提交的：让宿主跳过 save，直接补 submit */
  j.resume = j.result && j.result.demandId ? { demandId: j.result.demandId, phase: 'submit' } : null;
  j.result = null;
  j.status = 'queued';
  j.fp = fp;
  j.claimedAt = null;
  j.claimedBy = null;
  j.updatedAt = iso(now);
  pushEv(j, 'requeue', o.by, j.resume ? ('已建单 ' + j.resume.demandId + '，重试只补提交') : '重新排队', now);
  if (d) { d.status = 'queued'; d.updatedAt = iso(now); }
  save(doc, o);
  return { ok: true, job: j, draft: d || null };
}

/* ---------------- 视图 ---------------- */
function stats(doc) {
  const jobs = doc.jobs || [];
  const by = {};
  jobs.forEach(function (j) { by[j.status] = (by[j.status] || 0) + 1; });
  const drafts = (doc.drafts || []).filter(function (d) { return d.status === 'draft'; });
  return {
    drafts: drafts.length,
    queued: by.queued || 0,
    claimed: by.claimed || 0,
    submitted: by.submitted || 0,
    failed: by.failed || 0,
    cancelled: by.cancelled || 0,
    active: (by.queued || 0) + (by.claimed || 0)
  };
}
function view(opts) {
  const doc = load(opts);
  const jobs = (doc.jobs || []).slice(0, 60).map(function (j) {
    return {
      id: j.id, draftId: j.draftId, fp: j.fp, status: j.status,
      state: F.jobState(j),
      at: j.at, updatedAt: j.updatedAt, attempts: j.attempts || 0,
      confirmedAt: j.confirmedAt, confirmedBy: j.confirmedBy,
      claimedAt: j.claimedAt, claimedBy: j.claimedBy,
      submittedAt: j.submittedAt || null,
      resume: j.resume || null, result: j.result || null,
      form: j.form, events: (j.events || []).slice(-6)
    };
  });
  const drafts = (doc.drafts || []).filter(function (d) { return d.status === 'draft'; }).map(function (d) {
    const g = F.gate(d.form);
    return {
      id: d.id, at: d.at, updatedAt: d.updatedAt, status: d.status,
      source: d.source, sourceRef: d.sourceRef || {}, notes: d.notes || '',
      form: d.form, missing: g.missing, warnings: g.warnings,
      lastJobId: d.lastJobId || null, remote: d.remote || ''
    };
  });
  return { ok: true, updatedAt: doc.updatedAt, drafts: drafts, jobs: jobs, stats: stats(doc) };
}

/* 供扫描去重：所有未取消的草稿/任务指纹 */
function takenFps(opts) {
  const doc = load(opts);
  const out = {};
  doc.drafts.forEach(function (d) { if (d.status !== 'cancelled') out[F.fpOf(d.form)] = 1; });
  doc.jobs.forEach(function (j) { if (j.status !== 'cancelled') out[j.fp || F.fpOf(j.form)] = 1; });
  return out;
}

module.exports = {
  VERSION, CLAIM_TTL_MS, file, load, save, stats, view,
  addDraft, getDraft, updateDraft, deleteDraft, queueDraft,
  claim, writeResult, failJob, cancelJob, requeueJob, takenFps,
  _prune: prune, _normResult: normResult
};
