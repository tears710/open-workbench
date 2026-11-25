'use strict';
/*
 * Open Workbench · 长任务调度 worker（scripts/lib/jobs.js 的执行端）
 *
 * 每 intervalMs 巡检：租约过期重派 → 按资源租约出队（同资源串行、异资源并行，
 * 上限 maxConcurrent）→ 调 executors[kind]，异常落 fail。与全局 BUSY 零交集：
 * BUSY 期间让路（不抢 refresh/login 的共享写路径），executor 内部再二次检查。
 * 每轮仅当统计指纹变化才推 SSE job-events（只推计数）。
 * 开关：OW_JOBS=off 或 config jobs.mode:'off'（off 时桥路由回 409 disabled）。
 */
const DEF = Object.freeze({
  mode: 'auto',
  intervalMs: 5000,
  startDelayMs: 8000,
  maxConcurrent: 2,
  maxBackoffMs: 60000
});

function create(opts) {
  const o = opts || {};
  const cfg = typeof o.cfg === 'function' ? o.cfg : (() => o.cfg || {});
  const busyFn = typeof o.busyFn === 'function' ? o.busyFn : (() => null);
  const bus = o.bus && typeof o.bus.emit === 'function' ? o.bus : null;
  const store = o.store || null;
  const executors = o.executors || {};
  const nowFn = o.now || (() => Date.now());
  const setTimeoutFn = o.setTimeoutFn || setTimeout;
  const clearTimeoutFn = o.clearTimeoutFn || clearTimeout;

  const conf = () => Object.assign({}, DEF, cfg().jobs || {});
  let timer = null;
  let running = false;
  let stopping = false;
  let fails = 0;
  let runs = 0;
  let skippedBusy = 0;
  let skippedOverlap = 0;
  let nextAt = null;
  let lastSig = '';
  let last = { status: 'not_started', at: null, okAt: null, error: null, ms: null };
  /* 资源租约：resource → jobId（进程内；桥重启后由 requeueExpired 兜底回收） */
  const lease = new Map();
  const inflight = new Map();   /* jobId -> Promise */

  function enabled() {
    if (String(process.env.OW_JOBS || '').toLowerCase() === 'off') return false;
    return conf().mode !== 'off';
  }
  function schedule(delayMs) {
    if (stopping) return;
    if (timer) clearTimeoutFn(timer);
    const after = Math.max(1000, Number(delayMs) || 0);
    nextAt = nowFn() + after;
    timer = setTimeoutFn(tick, after);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  function busyResources() {
    const s = new Set();
    for (const [r, id] of lease) if (inflight.has(id)) s.add(r);
    return s;
  }

  function runJob(job) {
    const exec = executors[job.kind];
    if (typeof exec !== 'function') {
      store.fail(job.id, '未注册执行器：' + job.kind);
      return Promise.resolve();
    }
    for (const r of job.resources || []) lease.set(r, job.id);
    const p = Promise.resolve().then(() => exec({
      job: job,
      progress: p => store.progress(job.id, p)
    })).then(result => {
      store.done(job.id, result);
    }).catch(e => {
      store.fail(job.id, String((e && e.message) || e).slice(0, 160));
    }).finally(() => {
      for (const r of job.resources || []) if (lease.get(r) === job.id) lease.delete(r);
      inflight.delete(job.id);
    });
    inflight.set(job.id, p);
    return p;
  }

  async function tick() {
    if (timer) { clearTimeoutFn(timer); timer = null; }
    nextAt = null;
    if (stopping || !enabled() || !store) return;
    const c = conf();
    if (running) { skippedOverlap += 1; schedule(c.intervalMs); return; }
    if (busyFn()) { skippedBusy += 1; schedule(c.intervalMs); return; }

    running = true;
    runs += 1;
    const startedAt = nowFn();
    try {
      store.requeueExpired(startedAt);
      const maxC = Number(c.maxConcurrent) || DEF.maxConcurrent;
      let launched = 0;
      while (inflight.size < maxC) {
        const job = store.claimNext({ resourceBusy: busyResources(), running: inflight.size, maxConcurrent: maxC, now: startedAt });
        if (!job) break;
        runJob(job);
        launched += 1;
      }
      const st = store.stats();
      const sig = [st.queued, st.running, st.done, st.failed, st.stalled, st.cancelled].join(',');
      if (sig !== lastSig) {
        lastSig = sig;
        if (bus) bus.emit('job-events', { at: new Date(startedAt).toISOString(), total: st.total, queued: st.queued, running: st.running, done: st.done, failed: st.failed, stalled: st.stalled });
      }
      last = {
        status: 'ok', at: new Date(startedAt).toISOString(),
        okAt: new Date(startedAt).toISOString(), error: null,
        ms: nowFn() - startedAt, launched: launched, inflight: inflight.size
      };
      fails = 0;
    } catch (e) {
      fails += 1;
      last = Object.assign({}, last, {
        status: 'error', at: new Date(startedAt).toISOString(),
        error: String((e && e.message) || e).slice(0, 200), ms: nowFn() - startedAt
      });
    } finally {
      running = false;
    }
    if (stopping) return;
    schedule(fails > 0
      ? Math.min(c.intervalMs * Math.pow(2, Math.min(fails, 6)), c.maxBackoffMs)
      : c.intervalMs);
  }

  function start() {
    if (stopping || timer || running) return false;
    if (!enabled() || !store) return false;
    schedule(conf().startDelayMs);
    return true;
  }
  function stop() {
    stopping = true;
    if (timer) { clearTimeoutFn(timer); timer = null; }
    nextAt = null;
  }
  function runNow() {
    if (running || !enabled() || !store) return Promise.resolve(null);
    return Promise.resolve(tick());
  }
  function state() {
    const c = conf();
    const st = store ? store.stats() : {};
    return {
      enabled: enabled(), running: running, cadenceMs: c.intervalMs, runs: runs, fails: fails,
      skippedBusy: skippedBusy, skippedOverlap: skippedOverlap,
      nextAt: nextAt ? new Date(nextAt).toISOString() : null,
      lastStatus: last.status, lastError: last.error, lastRunAt: last.at, lastOkAt: last.okAt, lastMs: last.ms,
      inflight: inflight.size,
      queued: st.queued || 0, runningJobs: st.running || 0, done: st.done || 0,
      failed: st.failed || 0, stalled: st.stalled || 0, cancelled: st.cancelled || 0
    };
  }

  return { start, stop, state, enabled, runNow, tick };
}

module.exports = { create, DEF };
