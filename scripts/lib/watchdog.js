'use strict';
/*
 * Open Workbench · 进度看门狗（借鉴 Super-agent 的外部控制回路：不信自报，看是否在推进）
 *
 * 四条确定性判定（不调模型）：
 *   ① job stalled：队列里 state=stalled 的任务（租约重试耗尽）；
 *   ② 同源连续失败：账本近 failWindowMs 内 gate.pass=false 行数 ≥ failStreakN（P0 账本为此铺路）；
 *   ③ 刷新锁卡死：util.lockStuckInfo（age>2h + 持有者存活，与 logaudit 同一口径）；
 *   ④ worker 持续 error：lastStatus=error 且 lastOkAt 陈旧（>2×cadence）。
 * 输出：结论写账本（source:'watchdog'，同结论去重、升级/解除才记）；conclusions() 供调用方
 * 取用（「必须你行动」聚合已撤，当前消费方为 health/logs 侧）；默认不进消息中心
 * （config watchdog.notify:false 可开）。
 * 开关：OW_WATCHDOG=off 或 config watchdog.mode:'off'。
 */
const path = require('path');
const util = require('./util');

const DEF = Object.freeze({
  mode: 'auto',
  intervalMs: 300000,
  startDelayMs: 60000,
  failWindowMs: 3600000,
  failStreakN: 5,
  lockAgeMs: 2 * 3600 * 1000,
  notify: false,
  maxBackoffMs: 1800000
});

function create(opts) {
  const o = opts || {};
  const root = o.root || process.cwd();
  const cfg = typeof o.cfg === 'function' ? o.cfg : (() => o.cfg || {});
  const busyFn = typeof o.busyFn === 'function' ? o.busyFn : (() => null);
  const bus = o.bus && typeof o.bus.emit === 'function' ? o.bus : null;
  const ledger = o.ledger || null;
  const signals = o.signals || {};
  const nowFn = o.now || (() => Date.now());
  const setTimeoutFn = o.setTimeoutFn || setTimeout;
  const clearTimeoutFn = o.clearTimeoutFn || clearTimeout;

  const conf = () => Object.assign({}, DEF, cfg().watchdog || {});
  let timer = null;
  let running = false;
  let stopping = false;
  let fails = 0;
  let runs = 0;
  let skippedBusy = 0;
  let skippedOverlap = 0;
  let nextAt = null;
  let last = { status: 'not_started', at: null, okAt: null, error: null, ms: null };
  let conclusions = [];
  let lastSig = '';

  function enabled() {
    if (String(process.env.OW_WATCHDOG || '').toLowerCase() === 'off') return false;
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
  function ledAppend(rec) {
    if (!ledger || !ledger.enabled()) return;
    ledger.append(rec);
  }

  function jobSignal() {
    if (typeof signals.jobs !== 'function') return [];
    try {
      const rows = signals.jobs() || [];
      return rows.filter(j => j.state === 'stalled');
    } catch (e) { return []; }
  }
  function streakSignal(now) {
    const c = conf();
    if (!ledger || !ledger.enabled()) return [];
    let rows;
    try { rows = ledger.query({ since: new Date(now - c.failWindowMs).toISOString() }); } catch (e) { return []; }
    const bySource = new Map();
    for (const rec of rows) {
      if (!rec.gate || rec.gate.pass) continue;
      bySource.set(rec.source, (bySource.get(rec.source) || 0) + 1);
    }
    return Array.from(bySource.entries())
      .filter(([, n]) => n >= Number(c.failStreakN))
      .map(([source, n]) => ({ id: 'wd-streak-' + source, sev: 'warn', title: '连续失败 · ' + source, advice: '近 1 小时失败 ' + n + ' 次（阈值 ' + c.failStreakN + '）', at: new Date(now).toISOString(), ref: { source: source, n: n } }));
  }
  function lockSignal(now) {
    if (typeof signals.lock === 'function') {
      try { return signals.lock(); } catch (e) { return { present: false }; }
    }
    return util.lockStuckInfo(path.join(root, 'data', '.refresh.lock'), now);
  }
  function workerSignal(now) {
    if (typeof signals.workers !== 'function') return [];
    const out = [];
    try {
      for (const w of signals.workers() || []) {
        let st = null;
        try { st = typeof w.state === 'function' ? w.state() : w.state; } catch (e) { continue; }
        if (!st || st.lastStatus !== 'error' || !st.lastError) continue;
        const okAt = Date.parse(st.lastOkAt);
        if (isFinite(okAt) && now - okAt < 2 * (Number(st.cadenceMs) || 60000)) continue;
        out.push({ id: 'wd-worker-' + w.id, sev: 'warn', title: '后台任务异常 · ' + (w.name || w.id), advice: String(st.lastError).slice(0, 120), at: new Date(now).toISOString(), ref: { worker: w.id } });
      }
    } catch (e) { /* 忽略 */ }
    return out;
  }

  function tick() {
    if (timer) { clearTimeoutFn(timer); timer = null; }
    nextAt = null;
    if (stopping || !enabled()) return;
    const c = conf();
    if (running) { skippedOverlap += 1; schedule(c.intervalMs); return; }
    if (busyFn()) { skippedBusy += 1; schedule(c.intervalMs); return; }

    running = true;
    runs += 1;
    const startedAt = nowFn();
    try {
      const now = startedAt;
      const found = [];
      for (const j of jobSignal()) {
        found.push({ id: 'wd-job-' + j.id, sev: 'error', title: '任务卡住 · ' + j.kind, advice: '租约重试 ' + j.attempts + ' 次未完成，已转入 stalled', at: new Date(now).toISOString(), ref: { jobId: j.id, kind: j.kind } });
      }
      found.push.apply(found, streakSignal(now));
      const lock = lockSignal(now);
      if (lock && lock.stuck) {
        found.push({ id: 'wd-lock', sev: 'error', title: '刷新锁卡死', advice: 'PID ' + lock.pid + ' 持有刷新锁 ' + Math.round((lock.ageSec || 0) / 60) + ' 分钟；确认是否卡死', at: new Date(now).toISOString(), ref: { pid: lock.pid } });
      }
      found.push.apply(found, workerSignal(now));

      /* 同结论去重记账：新 id 或 sev 升级才写账本行；解除（消失）也记一行 */
      const prevIds = new Set(conclusions.map(x => x.id));
      const nextIds = new Set(found.map(x => x.id));
      for (const f of found) {
        const prev = conclusions.find(x => x.id === f.id);
        if (prev && prev.sev === f.sev) continue;
        ledAppend({
          id: 'watchdog-' + f.id.replace(/^wd-/, '') + '-' + now,
          source: 'watchdog', trigger: 'stall',
          gate: { pass: false, reason: f.id.replace(/^wd-/, ''), level: 'rule' },
          decision: 'ignore', ref: f.ref
        });
      }
      for (const oldId of prevIds) {
        if (!nextIds.has(oldId)) {
          ledAppend({
            id: 'watchdog-clear-' + oldId.replace(/^wd-/, '') + '-' + now,
            source: 'watchdog', trigger: 'stall',
            gate: { pass: true, reason: 'cleared:' + oldId.replace(/^wd-/, ''), level: 'rule' },
            decision: 'ignore'
          });
        }
      }
      conclusions = found;
      const sig = found.map(x => x.id + ':' + x.sev).join(',');
      if (sig !== lastSig) {
        lastSig = sig;
        if (bus) bus.emit('watchdog', { at: new Date(now).toISOString(), total: found.length });
      }
      last = {
        status: 'ok', at: new Date(now).toISOString(),
        okAt: new Date(now).toISOString(), error: null,
        ms: nowFn() - startedAt, conclusions: found.length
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
    if (!enabled()) return false;
    schedule(conf().startDelayMs);
    return true;
  }
  function stop() {
    stopping = true;
    if (timer) { clearTimeoutFn(timer); timer = null; }
    nextAt = null;
  }
  function runNow() {
    if (running || !enabled()) return Promise.resolve(null);
    return Promise.resolve(tick());
  }
  function state() {
    const c = conf();
    return {
      enabled: enabled(), running: running, cadenceMs: c.intervalMs, runs: runs, fails: fails,
      skippedBusy: skippedBusy, skippedOverlap: skippedOverlap,
      nextAt: nextAt ? new Date(nextAt).toISOString() : null,
      lastStatus: last.status, lastError: last.error, lastRunAt: last.at, lastOkAt: last.okAt, lastMs: last.ms,
      conclusions: conclusions.length
    };
  }

  return { start, stop, state, enabled, runNow, tick, conclusions: () => conclusions.slice() };
}

module.exports = { create, DEF };
