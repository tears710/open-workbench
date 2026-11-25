'use strict';
/*
 * Open Workbench · 通用长任务队列（OW_HOME/jobs.json，0600，仓库外）
 *
 * 定位（与既有两套 job 系统不冲突）：
 *   crs_jobs（OW_HOME/crs-jobs.json）= CRS 领域队列，外部宿主 claim 执行，不动；
 *   magpie（进程内 Map）= 无持久化短调度，不动；
 *   本模块 = 桥内 executor 执行的持久化通用队列，kind 一律命名空间化
 *   （reply.triage.run / crs.scan / report.weekly …），按资源发租约：
 *   qodercli / dws / browser / refresh，同资源串行、异资源并行。
 *
 * 状态机：queued --claim--> running --done--> done
 *                       |      `--fail--> failed
 *                       `--cancel--> cancelled（仅 queued/running）
 *   running 租约过期 → attempts+1 → queued 重派；attempts 耗尽 → stalled（看门狗接手，不再自动重试）。
 * 硬闸门：enqueue 可带 confirm===true（仅 CONFIRM_KINDS 需要）；result 只收结构化元数据——
 *   字符串 ≤120 字、对象序列化 ≤4KB，超限拒收（模型生成正文永不落 jobs.json，账本隐私红线的延伸）。
 * 桥是单进程，load → mutate → save 全程同步（crs store 同款先例）。
 */
const fs = require('fs');
const path = require('path');
const config = require('./config');

const VERSION = 1;
const DAY = 86400000;
const DEF = Object.freeze({
  leaseTtlMs: 10 * 60000,
  maxAttempts: 3,
  keepDays: 7,
  maxJobs: 200,
  maxConcurrent: 2
});
const RESOURCES = ['qodercli', 'dws', 'browser', 'refresh'];
const STATES = ['queued', 'running', 'done', 'failed', 'cancelled', 'stalled'];
const ACTIVE = ['queued', 'running'];
const TERMINAL = ['done', 'failed', 'cancelled', 'stalled'];
const CONFIRM_KINDS = [];
const MAX_EVENTS = 20;
const KIND_RE = /^[\w.-]{1,60}$/;

function homeOf(opts) { return (opts && opts.home) || config.paths().home; }
function file(home) { return path.join(home, 'jobs.json'); }
function iso(ms) { return new Date(ms).toISOString(); }
function readJson(fp) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; } }
function rand(n) { return Math.random().toString(36).slice(2, 2 + n); }
function newId(now) { return 'job_' + Number(now).toString(36) + rand(4); }
function clip(s, n) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}
function pushEv(job, t, by, note, now) {
  job.events = Array.isArray(job.events) ? job.events : [];
  job.events.push({ at: iso(now), t: t, by: clip(by, 40), note: clip(note, 160) });
  if (job.events.length > MAX_EVENTS) job.events = job.events.slice(-MAX_EVENTS);
}
function blank() { return { version: VERSION, updatedAt: null, jobs: [] }; }

function resultOk(result) {
  if (result == null) return { ok: true, v: null };
  if (typeof result === 'string') {
    if (result.length > 120) return { ok: false, code: 'result_rejected', note: 'result 字符串超长（≤120），模型正文不落 jobs.json' };
    return { ok: true, v: result };
  }
  if (typeof result !== 'object' || Array.isArray(result)) return { ok: false, code: 'result_rejected', note: 'result 仅收字符串或结构化对象' };
  const s = JSON.stringify(result);
  if (s.length > 4096) return { ok: false, code: 'result_rejected', note: 'result 序列化超限（≤4KB）' };
  return { ok: true, v: result };
}

function create(opts) {
  const o = opts || {};
  const home = o.home || homeOf(o);
  const cfg = typeof o.cfg === 'function' ? o.cfg : (() => o.cfg || {});
  const nowFn = o.now || (() => Date.now());

  const conf = () => Object.assign({}, DEF, cfg().jobs || {});
  const fp = () => file(home);

  function load() {
    const doc = readJson(fp()) || blank();
    doc.version = VERSION;
    doc.jobs = Array.isArray(doc.jobs) ? doc.jobs : [];
    return doc;
  }
  function save(doc) {
    prune(doc, nowFn());
    doc.updatedAt = iso(nowFn());
    config.secureWrite(fp(), JSON.stringify(doc, null, 2));
  }
  function prune(doc, now) {
    doc.jobs = doc.jobs.filter(function (j) {
      if (ACTIVE.indexOf(j.state) >= 0) return true;
      const t = Date.parse(j.updatedAt || j.enqueuedAt || '') || now;
      return now - t < Number(conf().keepDays) * DAY;
    });
    return doc;
  }

  function enqueue(input) {
    const c = conf();
    const i = input || {};
    const kind = clip(i.kind, 60);
    if (!KIND_RE.test(kind)) return { ok: false, code: 'bad_kind', note: 'kind 非法：' + kind.slice(0, 40) };
    const resources = Array.from(new Set((i.resources || []).filter(r => RESOURCES.indexOf(r) >= 0))).slice(0, 4);
    const priority = [0, 1, 2].indexOf(i.priority) >= 0 ? i.priority : 1;
    if (CONFIRM_KINDS.indexOf(kind) >= 0 && i.confirm !== true) return { ok: false, code: 'need_confirm', note: '该任务类型需要人工确认（confirm:true）' };
    const doc = load();
    if (doc.jobs.filter(j => ACTIVE.indexOf(j.state) >= 0).length >= Number(c.maxJobs)) {
      return { ok: false, code: 'full', note: '活动任务已达上限 ' + c.maxJobs };
    }
    const now = nowFn();
    const job = {
      id: newId(now), kind: kind, ref: i.ref == null ? null : clip(String(i.ref), 200),
      resources: resources, priority: priority,
      state: 'queued', attempts: 0, maxAttempts: Number(c.maxAttempts),
      enqueuedAt: iso(now), startedAt: null, leaseUntil: null, updatedAt: iso(now),
      result: null, error: null, progress: null, by: clip(i.by, 40), events: []
    };
    pushEv(job, 'enqueue', i.by, kind, now);
    doc.jobs.push(job);
    save(doc);
    return { ok: true, job: publicRow(job) };
  }

  /* 出队：优先级升序 → 入队时间升序；资源与占用集有交集即跳过；并发满即停 */
  function claimNext(o2) {
    const o3 = o2 || {};
    const busy = o3.resourceBusy || new Set();
    const running = Number(o3.running) || 0;
    if (running >= Number(o3.maxConcurrent || conf().maxConcurrent)) return null;
    const doc = load();
    const now = nowFn();
    const cand = doc.jobs
      .filter(j => j.state === 'queued')
      .filter(j => !(j.resources || []).some(r => busy.has(r)))
      .sort((a, b) => (a.priority - b.priority) || String(a.enqueuedAt || '').localeCompare(String(b.enqueuedAt || '')));
    const job = cand[0];
    if (!job) return null;
    job.state = 'running';
    job.startedAt = iso(now);
    job.leaseUntil = iso(now + Number(conf().leaseTtlMs));
    job.updatedAt = iso(now);
    pushEv(job, 'claim', 'scheduler', job.kind, now);
    save(doc);
    return publicRow(job);
  }

  function progress(id, p) {
    const doc = load();
    const job = doc.jobs.find(j => j.id === id);
    if (!job || job.state !== 'running') return { ok: false, code: 'not_running' };
    const v = p || {};
    job.progress = { phase: clip(v.phase, 40), n: Number(v.n) || 0, total: Number(v.total) || 0, note: clip(v.note, 120) };
    job.updatedAt = iso(nowFn());
    save(doc);
    return { ok: true };
  }

  function done(id, result) {
    const rr = resultOk(result);
    if (!rr.ok) return rr;
    const doc = load();
    const job = doc.jobs.find(j => j.id === id);
    if (!job) return { ok: false, code: 'not_found' };
    if (job.state === 'done') return { ok: false, code: 'replay', note: '已完成，忽略重复回写' };
    if (TERMINAL.indexOf(job.state) >= 0) return { ok: false, code: 'conflict', note: '终态 ' + job.state + ' 拒绝回写' };
    job.state = 'done';
    job.result = rr.v;
    job.leaseUntil = null;
    job.progress = null;
    job.updatedAt = iso(nowFn());
    pushEv(job, 'done', job.by, job.kind, nowFn());
    save(doc);
    return { ok: true, job: publicRow(job) };
  }

  function fail(id, error) {
    const doc = load();
    const job = doc.jobs.find(j => j.id === id);
    if (!job) return { ok: false, code: 'not_found' };
    if (TERMINAL.indexOf(job.state) >= 0) return { ok: false, code: 'conflict', note: '终态 ' + job.state + ' 拒绝回写' };
    job.state = 'failed';
    job.error = clip(error, 160);
    job.leaseUntil = null;
    job.progress = null;
    job.updatedAt = iso(nowFn());
    pushEv(job, 'fail', job.by, error, nowFn());
    save(doc);
    return { ok: true, job: publicRow(job) };
  }

  function cancel(id, by) {
    const doc = load();
    const job = doc.jobs.find(j => j.id === id);
    if (!job) return { ok: false, code: 'not_found' };
    if (ACTIVE.indexOf(job.state) < 0) return { ok: false, code: 'not_cancellable', note: '仅排队/执行中可取消' };
    job.state = 'cancelled';
    job.leaseUntil = null;
    job.updatedAt = iso(nowFn());
    pushEv(job, 'cancel', by, '', nowFn());
    save(doc);
    return { ok: true, job: publicRow(job) };
  }

  /* 租约过期重派：attempts+1；耗尽 → stalled（看门狗接手，不再自动重试） */
  function requeueExpired(now) {
    const doc = load();
    let n = 0;
    for (const job of doc.jobs) {
      if (job.state !== 'running' || !job.leaseUntil) continue;
      const until = Date.parse(job.leaseUntil);
      if (!isFinite(until) || until > now) continue;
      job.attempts = Number(job.attempts || 0) + 1;
      if (job.attempts >= Number(job.maxAttempts || conf().maxAttempts)) {
        job.state = 'stalled';
        job.leaseUntil = null;
        job.error = '租约重试 ' + job.attempts + ' 次未完成，转入 stalled 交看门狗';
        pushEv(job, 'stalled', 'scheduler', job.error, now);
      } else {
        job.state = 'queued';
        job.startedAt = null;
        job.leaseUntil = null;
        pushEv(job, 'requeue', 'scheduler', '租约过期重派（' + job.attempts + '/' + job.maxAttempts + '）', now);
      }
      job.updatedAt = iso(now);
      n += 1;
    }
    if (n) save(doc);
    return n;
  }

  function publicRow(j) {
    return {
      id: j.id, kind: j.kind, ref: j.ref || null, resources: j.resources || [],
      priority: j.priority, state: j.state, attempts: j.attempts, maxAttempts: j.maxAttempts,
      enqueuedAt: j.enqueuedAt, startedAt: j.startedAt || null, updatedAt: j.updatedAt,
      leaseUntil: j.leaseUntil || null, result: j.result, error: j.error || null,
      progress: j.progress || null, by: j.by || '', events: (j.events || []).slice(-6)
    };
  }

  function list(o2) {
    const o3 = o2 || {};
    let rows = load().jobs.map(publicRow);
    if (o3.state && STATES.indexOf(o3.state) >= 0) rows = rows.filter(j => j.state === o3.state);
    rows.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    return rows.slice(0, Math.min(100, Number(o3.limit) || 50));
  }

  function get(id) {
    const j = load().jobs.find(x => x.id === id);
    return j ? publicRow(j) : null;
  }

  function stats() {
    const jobs = load().jobs;
    const s = { total: jobs.length };
    for (const st of STATES) s[st] = jobs.filter(j => j.state === st).length;
    return s;
  }

  return { enqueue, claimNext, progress, done, fail, cancel, requeueExpired, list, get, stats, file: fp };
}

module.exports = { create, DEF, RESOURCES, STATES, ACTIVE, TERMINAL };
