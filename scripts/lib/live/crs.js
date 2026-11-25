'use strict';
/*
 * Open Workbench · CRS 报备缺口定时扫描 worker
 *
 * 每 intervalMs 用本机快照（data/dingtalk-todos.js + data/ops.js + data/crs_reports.js）
 * 重算「群里提出但报备单没覆盖」的模型诉求，按客户 + 模型去重后只建草稿（OW_HOME/crs-jobs.json）。
 * ★本轮永不入队、永不提交★——排队必须先过人工确认（crsAi 配置里也没有自动确认开关）。
 * 零模型调用、零网络请求：字段规则抽取在 assets/models/crs-file-model.js，写 CRS 只发生在宿主任务。
 * 护栏与 today.js / reply.js 同款：BUSY 让路、单飞、失败指数退避、OW_CRS_AI=off 或 crsAi.mode:'off' 关停。
 */
const crs = require('../crs');
const store = require('../crs/store');

const DEF = Object.freeze({
  mode: 'auto',
  intervalMs: 6 * 3600000,   /* 6h：缺口变化慢，且不进模型、只读快照，跑得勤也不划算 */
  startDelayMs: 120000,      /* 启动后 2 分钟再跑，避开启动时的刷新洪峰 */
  maxDrafts: 5,              /* 单轮最多新建几张草稿，防首次跑出一屏 */
  maxBackoffMs: 3600000
});

function create(opts) {
  const o = opts || {};
  const root = o.root || process.cwd();
  const cfg = typeof o.cfg === 'function' ? o.cfg : (() => o.cfg || {});
  const busyFn = typeof o.busyFn === 'function' ? o.busyFn : (() => null);
  const bus = o.bus && typeof o.bus.emit === 'function' ? o.bus : null;
  const setTimeoutFn = o.setTimeoutFn || setTimeout;
  const clearTimeoutFn = o.clearTimeoutFn || clearTimeout;
  const nowFn = o.now || (() => Date.now());
  const scanFn = typeof o.scanner === 'function' ? o.scanner : (x => crs.scan(root, x));

  const conf = () => Object.assign({}, DEF, cfg().crsAi || {});
  let timer = null;
  let running = false;
  let stopping = false;
  let fails = 0;
  let runs = 0;
  let skippedBusy = 0;
  let nextAt = null;
  let last = {
    status: 'not_started', at: null, okAt: null, error: null, ms: null,
    gaps: 0, created: 0, skipped: null, drafts: 0, active: 0, changed: false
  };

  function enabled() {
    if (String(process.env.OW_CRS_AI || '').toLowerCase() === 'off') return false;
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
  function counts() {
    try { return store.stats(store.load()); } catch (e) { return { drafts: 0, active: 0 }; }
  }

  async function tick() {
    if (timer) { clearTimeoutFn(timer); timer = null; }
    nextAt = null;
    if (stopping || !enabled()) return;
    const c = conf();
    if (running) { schedule(c.intervalMs); return; }
    const busy = busyFn();
    if (busy) { skippedBusy += 1; schedule(c.intervalMs); return; }

    running = true;
    runs += 1;
    const startedAt = nowFn();
    try {
      const r = await Promise.resolve(scanFn({ maxDrafts: c.maxDrafts }));
      const st = counts();
      const created = (r && r.created) || [];
      last = {
        status: 'ok', at: new Date(startedAt).toISOString(), okAt: new Date(startedAt).toISOString(),
        error: null, ms: nowFn() - startedAt,
        gaps: (r && r.gaps) || 0, created: created.length,
        skipped: (r && r.skipped) || null,
        drafts: st.drafts || 0, active: st.active || 0,
        changed: created.length > 0
      };
      if (created.length && bus) {
        /* SSE 只推计数与草稿摘要（客户短名 + 模型），不推任何会话原文 */
        bus.emit('crs-jobs', {
          at: last.at, kind: 'scan', drafts: last.drafts, active: last.active,
          created: created.length,
          items: created.slice(0, 5).map(x => ({ id: x.id, summary: String(x.summary || '').slice(0, 120) }))
        });
      }
      fails = 0;
    } catch (e) {
      fails += 1;
      last = Object.assign({}, last, {
        status: 'error', at: new Date(startedAt).toISOString(),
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
    const st = counts();
    return {
      enabled: enabled(), running: running, cadenceMs: c.intervalMs, runs: runs, fails: fails,
      skippedBusy: skippedBusy, nextAt: nextAt ? new Date(nextAt).toISOString() : null,
      lastStatus: last.status, lastError: last.error, lastRunAt: last.at, lastOkAt: last.okAt, lastMs: last.ms,
      gaps: last.gaps, created: last.created, skipped: last.skipped,
      drafts: st.drafts || 0, active: st.active || 0,
      maxDrafts: c.maxDrafts, mode: c.mode || 'auto'
    };
  }

  return { start, stop, state, enabled, runNow, tick };
}

module.exports = { create, DEF };
