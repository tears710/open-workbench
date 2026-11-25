'use strict';
/*
 * Open Workbench · 钉钉「当日活跃会话」轮询 worker（钉钉办公页实时区块的驱动）
 *
 * 每 intervalMs 调 tools/fetch/dingtalk_today.js 的 runOnce()：按游标增量扫当日消息（list-all + list-mentions
 * 双通道）→ data/dingtalk-today.{json,js}（+ .state.json 存游标、去重 ID 与已推指纹，均 gitignore/0600）。
 * 「与我有关」的新任务候选与未回复超时提醒经 notify.enqueue 写消息中心 outbox（同进程，桥每 10s 收件；
 * OW_NOTIFY=off 时不入队）。
 *
 * 与 host.js / consumer.js 不同，这里不托管子进程：一轮扫描本身就是一次有界 execFile，
 * 跑在桥进程内省掉一层 NDJSON 协议与进程监督，异常由本模块 try/catch 兜住不影响桥。
 * dws 二进制定位沿用 fetch_dingtalk 的候选链（OW_DWS_BIN/DWS_BIN → ~/.qoderwork → ~/.qoder → PATH），
 * 不走 config bins.dws——该键默认指向未登录的新版二进制，正是事件宿主空转的原因。
 *
 * 护栏：
 *   - 全局 BUSY（refresh / sync / login 等长任务）期间让路，避免与 refresh 的钉钉扫描撞限流；
 *   - 单飞：上一轮未结束不起新轮（冷启动整日回填可达数十秒）；
 *   - 失败指数退避（intervalMs 起、封顶 maxBackoffMs），成功即回常规节奏；游标不推进，当日不留空洞；
 *   - config dingtalkToday.mode:'off' 或 OW_TODAY_SCAN=off → 不启动（单测据此不拉起真实 dws）；
 *   - 每轮成功后 bus.emit('today-active', 元数据)：只出计数与时间，不出会话名与正文；
 *     页面收到后重读 data/dingtalk-today.js 局部重渲染，不整页刷新（保护筛选与输入态）。
 *
 * 统一账本（P0）：注入 ledger 后每轮记 scan 摘要行（只记计数与状态）；
 * 通知指纹行由桥侧包装 enqueue 时记（本模块只管调注入的入队口）。
 */
const path = require('path');
const today = require('../../../tools/fetch/dingtalk_today.js');
const notify = require('../notify');

const DEF = Object.freeze({
  mode: 'auto',
  intervalMs: 90000,
  startDelayMs: 3000,
  maxPages: 40,
  overlapSec: 120,
  timeoutMs: 45000,
  mentions: true,
  maxBackoffMs: 600000
});

function create(opts) {
  const o = opts || {};
  const root = o.root || process.cwd();
  const cfg = typeof o.cfg === 'function' ? o.cfg : (() => o.cfg || {});
  const bus = o.bus && typeof o.bus.emit === 'function' ? o.bus : null;
  const busyFn = typeof o.busyFn === 'function' ? o.busyFn : (() => null);
  const setTimeoutFn = o.setTimeoutFn || setTimeout;
  const clearTimeoutFn = o.clearTimeoutFn || clearTimeout;
  const nowFn = o.now || (() => Date.now());
  const runner = typeof o.runner === 'function' ? o.runner : (options => today.runOnce(options));
  const ledger = o.ledger || null;
  /* 「与我有关」任务与未回复提醒的入队口：与桥内消息中心同一进程，直接写 outbox（OW_NOTIFY=off 时关） */
  const enqueueFn = o.enqueue !== undefined ? o.enqueue
    : (String(process.env.OW_NOTIFY || '').toLowerCase() === 'off' ? null : (payload => notify.enqueue(root, payload)));

  const conf = () => Object.assign({}, DEF, cfg().dingtalkToday || {});
  let timer = null;
  let running = false;
  let stopping = false;
  let fails = 0;
  let last = {
    status: 'not_started', day: null, at: null, okAt: null, error: null, ms: null,
    conversations: 0, groups: 0, singles: 0, customers: 0, messages: 0,
    unreplied: 0, tasks: 0, tasksHigh: 0, atMe: 0, notified: 0,
    truncated: false, window: null
  };
  let runs = 0;
  let skippedBusy = 0;
  let skippedOverlap = 0;
  let nextAt = null;

  function enabled() {
    if (String(process.env.OW_TODAY_SCAN || '').toLowerCase() === 'off') return false;
    return conf().mode !== 'off';
  }
  function ledAppend(rec) {
    if (!ledger || !ledger.enabled()) return;
    ledger.append(rec);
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
      const options = {
        dataDir: path.join(root, 'data'),
        maxPages: c.maxPages,
        mentionsMaxPages: c.mentionsMaxPages,
        overlapMs: Math.max(0, Number(c.overlapSec) || 0) * 1000,
        timeoutMs: c.timeoutMs,
        mentions: c.mentions !== false,
        now: () => startedAt,
        enqueue: enqueueFn || undefined
      };
      /* 任务口径旋钮可在 config.json 的 dingtalkToday.* 覆盖（值域校验交给 dingtalk_today） */
      for (const k of today.TASK_CFG_KEYS) if (c[k] != null) options[k] = c[k];
      const r = await runner(options);
      const v = (r && r.view) || {};
      const s = v.stats || {};
      last = {
        status: (v.scan && v.scan.status) || (r && r.ok ? 'ok' : 'error'),
        day: v.day || null,
        at: new Date(startedAt).toISOString(),
        okAt: r && r.ok ? new Date(startedAt).toISOString() : last.okAt,
        error: r && r.ok ? null : String((r && r.note) || '扫描失败').slice(0, 200),
        ms: (r && r.ms) || (nowFn() - startedAt),
        conversations: s.conversations || 0,
        groups: s.groups || 0,
        singles: s.singles || 0,
        customers: s.customers || 0,
        messages: s.messages || 0,
        unreplied: s.unreplied || 0,
        tasks: s.tasks || 0,
        tasksHigh: s.tasksHigh || 0,
        atMe: s.atMe || 0,
        notified: (r && r.notify && r.notify.enqueued) || 0,
        truncated: !!(v.scan && v.scan.truncated),
        window: (r && r.window) || null
      };
      fails = r && r.ok ? 0 : fails + 1;
      ledAppend({
        id: 'today-scan-' + startedAt, source: 'today', trigger: 'scan',
        gate: { pass: !!(r && r.ok), reason: last.status, level: 'rule' },
        ref: {
          conversations: last.conversations, tasks: last.tasks, unreplied: last.unreplied,
          notified: last.notified, truncated: last.truncated
        }
      });
      /* SSE 只推元数据：页面据此重读快照局部重渲染 */
      if (r && r.ok && bus) {
        bus.emit('today-active', {
          at: last.at, day: last.day, status: last.status,
          conversations: last.conversations, groups: last.groups, singles: last.singles,
          messages: last.messages, scanMs: last.ms,
          unreplied: last.unreplied, tasks: last.tasks, tasksHigh: last.tasksHigh, atMe: last.atMe
        });
      }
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
  /* 手动补一轮（不设 HTTP 面：/live 恒只读，触发口只留给内部与单测） */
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
      day: last.day, conversations: last.conversations, groups: last.groups, singles: last.singles,
      customers: last.customers, messages: last.messages, truncated: last.truncated,
      unreplied: last.unreplied, tasks: last.tasks, tasksHigh: last.tasksHigh, atMe: last.atMe,
      notified: last.notified, notifyEnabled: !!enqueueFn,
      window: last.window, lastMs: last.ms
    };
  }

  return { start, stop, state, enabled, runNow, tick };
}

module.exports = { create, DEF };
