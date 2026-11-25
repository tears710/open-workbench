'use strict';
/*
 * Open Workbench · 钉钉当日台账 → 钉钉 AI 表格上推 worker
 *
 * 每 intervalMs 调 tools/sync/aitable_dttask_sync.js 的 run({confirm:true})：把当日快照的
 * 会话台账与「与我有关任务」幂等推到 tools/aitable_dttask.json 配置的两张表。
 * 快照没变化的轮次在本地比对后直接返回（零远端调用）；表未配置时 run 返回 skipped，不算失败。
 * 无 dws 授权 / 表结构漂移等失败走指数退避，下一轮重试；state 只在整表回读校验后推进，
 * 失败不脏数据（详见 tools/sync/aitable_dttask_sync.js 头注）。
 *
 * 护栏（与 today.js / taskai.js 同款）：BUSY（refresh / sync / login）期间让路；单飞；
 * OW_DTTASK=off 或 config dingtalkDttask.mode:'off' 时不启动（单测据此不触网、不写表）。
 */
const path = require('path');
const sync = require('../../../tools/sync/aitable_dttask_sync.js');

const DEF = Object.freeze({
  mode: 'auto',
  intervalMs: 600000,     /* 10 分钟一轮：写的是当日台账，不必跟 90s 扫描同频 */
  startDelayMs: 120000,   /* 等首轮当日扫描 + 任务提炼落盘后再推 */
  maxBackoffMs: 1800000
});

function create(opts) {
  const o = opts || {};
  const root = o.root || process.cwd();
  const cfg = typeof o.cfg === 'function' ? o.cfg : (() => o.cfg || {});
  const busyFn = typeof o.busyFn === 'function' ? o.busyFn : (() => null);
  const setTimeoutFn = o.setTimeoutFn || setTimeout;
  const clearTimeoutFn = o.clearTimeoutFn || clearTimeout;
  const nowFn = o.now || (() => Date.now());
  const runner = typeof o.runner === 'function' ? o.runner : (options => sync.run(options));

  const conf = () => Object.assign({}, DEF, cfg().dingtalkDttask || {});
  let timer = null;
  let running = false;
  let stopping = false;
  let fails = 0;
  let last = { status: 'not_started', at: null, okAt: null, error: null, ms: null, day: null, written: 0, total: 0 };
  let runs = 0;
  let skippedBusy = 0;
  let skippedOverlap = 0;
  let nextAt = null;

  function enabled() {
    if (String(process.env.OW_DTTASK || '').toLowerCase() === 'off') return false;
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

  async function tick() {
    if (timer) { clearTimeoutFn(timer); timer = null; }
    nextAt = null;
    if (stopping || !enabled()) return;
    const c = conf();
    if (running) { skippedOverlap += 1; schedule(c.intervalMs); return; }
    const busy = busyFn();
    if (busy) { skippedBusy += 1; schedule(c.intervalMs); return; }

    running = true;
    runs += 1;
    const startedAt = nowFn();
    try {
      const r = await runner({ dataDir: path.join(root, 'data'), confirm: true });
      const written = r.tables ? Object.values(r.tables).reduce((n, t) => n + (t.written || 0), 0) : 0;
      const total = r.tables ? Object.values(r.tables).reduce((n, t) => n + (t.total || 0), 0) : 0;
      last = {
        status: r && r.ok ? (r.skipped ? 'idle' : 'ok') : 'error',
        at: new Date(startedAt).toISOString(),
        okAt: r && r.ok ? new Date(startedAt).toISOString() : last.okAt,
        error: r && r.ok ? null : String((r && r.note) || '上推失败').slice(0, 200),
        ms: (r && r.ms) || (nowFn() - startedAt),
        day: (r && r.day) || null,
        written: written,
        total: total
      };
      fails = r && r.ok ? 0 : fails + 1;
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
      enabled: enabled(), running, cadenceMs: c.intervalMs, runs, fails,
      skippedBusy, skippedOverlap, nextAt: nextAt ? new Date(nextAt).toISOString() : null,
      lastStatus: last.status, lastError: last.error, lastRunAt: last.at, lastOkAt: last.okAt,
      day: last.day, written: last.written, total: last.total, lastMs: last.ms
    };
  }

  return { start, stop, state, enabled, runNow, tick };
}

module.exports = { create, DEF };
