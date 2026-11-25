'use strict';
/*
 * Open Workbench · 钉钉任务标题 LLM 提炼 worker（钉钉办公页「与我有关」标题升级）
 *
 * 每 intervalMs 调 tools/fetch/dingtalk_task_ai.js 的 refine()：读当日扫描快照里尚未提炼的任务候选，
 * 有增量才调一轮 LLM（无增量零成本），写边车 data/dingtalk-tasks.ai.json；当日扫描 worker
 * 下一轮 persist（≤90s）把 aiTitle 合并进页面快照，本 worker 不直接改页面数据。
 *
 * 护栏（与 today.js 同款）：BUSY（refresh / sync / login）期间让路；单飞；失败指数退避；
 * OW_TASK_AI=off 或 config dingtalkTaskAi.mode:'off' 时不启动（单测据此不调真实模型）。
 */
const path = require('path');
const taskai = require('../../../tools/fetch/dingtalk_task_ai.js');

const DEF = Object.freeze({
  mode: 'auto',
  intervalMs: 300000,
  startDelayMs: 45000,   /* 等首轮当日扫描落盘后再提炼 */
  maxTasks: 20,
  timeoutMs: 120000,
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
  const runner = typeof o.runner === 'function' ? o.runner : (options => taskai.refine(options));

  const conf = () => Object.assign({}, DEF, cfg().dingtalkTaskAi || {});
  let timer = null;
  let running = false;
  let stopping = false;
  let fails = 0;
  let last = { status: 'not_started', at: null, okAt: null, error: null, ms: null, refined: 0, pending: 0, engine: null };
  let runs = 0;
  let skippedBusy = 0;
  let skippedOverlap = 0;
  let nextAt = null;

  function enabled() {
    if (String(process.env.OW_TASK_AI || '').toLowerCase() === 'off') return false;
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
      const r = await runner({
        dataDir: path.join(root, 'data'),
        maxTasks: c.maxTasks,
        timeoutMs: c.timeoutMs,
        now: () => startedAt
      });
      last = {
        status: r && r.ok ? (r.skipped ? 'idle' : 'ok') : 'error',
        at: new Date(startedAt).toISOString(),
        okAt: r && r.ok ? new Date(startedAt).toISOString() : last.okAt,
        error: r && r.ok ? null : String((r && r.note) || '提炼失败').slice(0, 200),
        ms: (r && r.ms) || (nowFn() - startedAt),
        refined: (r && r.refined) || 0,
        pending: (r && r.pending) || 0,
        engine: (r && r.engine) || null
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
      refined: last.refined, pending: last.pending, engine: last.engine, lastMs: last.ms
    };
  }

  return { start, stop, state, enabled, runNow, tick };
}

module.exports = { create, DEF };
