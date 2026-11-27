'use strict';
/*
 * Open Workbench · 待回复识别 worker（驾驶舱「今日任务」的数据端）
 *
 * 每 intervalMs 跑一轮 lib/reply/triage.js：规则预筛 + 批量本机模型判定，结论落 OW_HOME sqlite。
 * 与 live/reply.js 的分工：那边只聚合「谁在等我回」的候选（零模型调用、60s 一轮），
 * 这边把候选识别成任务（要取会话线程、要调模型，所以慢得多、疏得多，默认 15 分钟一轮，
 * 且按会话指纹缓存——对话没推进就不重判，稳态下大多数轮次是 0 次模型调用）。
 *
 * 护栏（与 reply.js / today.js 同款）：BUSY 让路、单飞、失败指数退避、
 * OW_TRIAGE=off 或 config replyAi.triage.mode:'off' 关停；待回复总开关关掉时本 worker 一并停
 * （候选都不生成了，识别无从谈起）。
 *
 * 「没引擎 / 没候选 / 免打扰 / 撞车」算跳过不算失败：都是常态而非故障，退避只会拖慢恢复。
 * SSE 只推计数（actionable / 各桶条数 / 未识别数），不推会话名、标题与正文；
 * 任务正文由页面单独拉 GET /reply/tasks。
 */
const triage = require('../reply/triage');

/* 调度段 + 识别段共用一个扁平配置（config replyAi.triage）；worker 只把识别段投影给 triage.run */
const DEF = Object.freeze({
  mode: 'auto',
  intervalMs: 900000,
  startDelayMs: 120000,
  maxBackoffMs: 1800000,
  maxPerRound: 12,
  chunkSize: 6,
  timeoutMs: 180000,
  maxMsgs: 10,
  maxChars: 1200,
  maxWho: 4,
  dtFetch: true,
  skill: null
});
const RUN_KEYS = ['maxPerRound', 'chunkSize', 'timeoutMs', 'maxMsgs', 'maxChars', 'clipPerMsg', 'maxWho', 'dtFetch', 'skill'];
/* 这些返回码是「这轮没做」而不是「做坏了」：不计失败、不退避 */
const SKIP_CODES = ['no_local_engine', 'no_candidates', 'quiet_hours', 'busy'];

function create(opts) {
  const o = opts || {};
  const root = o.root || process.cwd();
  const cfg = typeof o.cfg === 'function' ? o.cfg : (() => o.cfg || {});
  const busyFn = typeof o.busyFn === 'function' ? o.busyFn : (() => null);
  const bus = o.bus && typeof o.bus.emit === 'function' ? o.bus : null;
  const setTimeoutFn = o.setTimeoutFn || setTimeout;
  const clearTimeoutFn = o.clearTimeoutFn || clearTimeout;
  const nowFn = o.now || (() => Date.now());
  const runFn = typeof o.runner === 'function' ? o.runner : ((r, x) => triage.run(r, x));
  const tasksFn = typeof o.tasks === 'function' ? o.tasks : ((r, x) => triage.tasks(r, x));
  const logFn = typeof o.log === 'function' ? o.log : null;

  const conf = () => Object.assign({}, DEF, ((cfg().replyAi || {}).triage) || {});
  /* 只把识别段的键交给 triage.run：调度参数（intervalMs 等）不该混进它的 cfg */
  const runCfgOf = c => RUN_KEYS.reduce((a, k) => (c[k] === undefined ? a : (a[k] = c[k], a)), {});
  let timer = null;
  let running = false;
  let stopping = false;
  let fails = 0;
  let runs = 0;
  let skippedBusy = 0;
  let skippedOverlap = 0;
  let nextAt = null;
  let lastSig = '';
  let last = {
    status: 'not_started', at: null, okAt: null, error: null, code: null, ms: null,
    scanned: 0, ruled: 0, cached: 0, judged: 0, failed: 0,
    actionable: 0, unjudged: 0, buckets: {}, changed: false
  };

  function enabled() {
    if (String(process.env.OW_TRIAGE || '').toLowerCase() === 'off') return false;
    const ra = cfg().replyAi || {};
    /* 待回复总闸关了，候选不会再生成，识别没有输入 */
    if (String(process.env.OW_REPLY_AI || '').toLowerCase() === 'off') return false;
    if (ra.mode === 'off') return false;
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
      const r = await runFn(root, { cfg: runCfgOf(c), now: nowFn, log: logFn }) || {};
      const skipped = !r.ok && SKIP_CODES.indexOf(r.code) >= 0;
      /* 任务视图是纯读（sqlite + 候选文件），每轮都算一次，好让「对话已回掉」的任务及时消失 */
      let v = { counts: {}, actionable: 0 };
      try { v = tasksFn(root, { now: nowFn }) || v; } catch (e) { /* 视图算不出不影响识别结果 */ }
      const cnt = v.counts || {};
      last = {
        status: r.ok ? 'ok' : (skipped ? 'skipped' : 'error'),
        at: new Date(startedAt).toISOString(),
        okAt: r.ok ? new Date(startedAt).toISOString() : last.okAt,
        error: r.ok || skipped ? null : String(r.note || r.code || '识别失败').slice(0, 200),
        code: r.code || null,
        ms: nowFn() - startedAt,
        scanned: r.scanned || 0, ruled: r.ruled || 0, cached: r.cached || 0,
        judged: r.judged || 0, failed: r.failed || 0,
        actionable: v.actionable || 0, unjudged: cnt.unjudged || 0, buckets: cnt,
        changed: false
      };
      /* 任务视图与本轮识别成败无关（对话被回掉、任务被人工完成都会让它变），
       * 所以签名变了就推 SSE；只有识别本身成功才清失败计数。 */
      const sig = [last.actionable, cnt.nobody || 0, cnt.me || 0, cnt.handled || 0,
        cnt.none || 0, cnt.internal || 0, cnt.unjudged || 0, cnt.done || 0, cnt.ignored || 0].join(':');
      last.changed = sig !== lastSig;
      lastSig = sig;
      if (last.changed && bus) {
        bus.emit('triage-tasks', {
          at: last.at, actionable: last.actionable, unjudged: last.unjudged,
          nobody: cnt.nobody || 0, me: cnt.me || 0, handled: cnt.handled || 0,
          none: cnt.none || 0, internal: cnt.internal || 0
        });
      }
      if (r.ok) fails = 0;
      else if (!skipped) fails += 1;
    } catch (e) {
      fails += 1;
      last = Object.assign({}, last, {
        status: 'error', at: new Date(startedAt).toISOString(), code: 'exception',
        error: String((e && e.message) || e).slice(0, 200), ms: nowFn() - startedAt, changed: false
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
      lastStatus: last.status, lastError: last.error, lastCode: last.code,
      lastRunAt: last.at, lastOkAt: last.okAt, lastMs: last.ms,
      scanned: last.scanned, ruled: last.ruled, cached: last.cached,
      judged: last.judged, failed: last.failed,
      actionable: last.actionable, unjudged: last.unjudged, buckets: last.buckets,
      changed: last.changed, maxPerRound: Number(c.maxPerRound) || 0
    };
  }

  return { start, stop, state, enabled, runNow, tick };
}

module.exports = { create, DEF, RUN_KEYS, SKIP_CODES };
