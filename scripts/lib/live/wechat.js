'use strict';
/*
 * Open Workbench · 微信 LIVE 同步 worker（微信办公页实时性的驱动）
 *
 * 每 intervalMs 跑一次 tools/wxkey/sync.js：对活容器里 mtime/size 变化的加密库整库重解密
 * （23 库全量仅 0.2s，无需省），再重建 data/wechat.js 快照。微信 4.1 的 WAL 帧是非标准加密结构、
 * 不可增量解密，所以「实时」的粒度＝微信自身 checkpoint 的时机；无变化时一轮约 0.3s。
 * 成功后 bus.emit('wechat-sync', 元数据)：只出计数与时间，不出群名与正文；
 * 页面收到后重读 data/wechat.js 局部重渲染，不整页刷新（保护筛选与输入态）。
 *
 * 护栏：
 *   - 全局 BUSY（refresh / 绑定保存等长任务）期间让路；
 *   - 单飞：上一轮未结束不起新轮；
 *   - 失败指数退避（intervalMs 起、封顶 maxBackoffMs），成功即回常规节奏；
 *   - 未取过密钥（no_keys）或微信容器不在（no_container）时不空转：记状态、按长退避重试，页面给修复指引；
 *   - config wechatLive.mode:'off' 或 OW_WECHAT_SYNC=off → 不启动（单测据此不拉起真实解密）。
 */
const path = require('path');
const { execFile } = require('child_process');

const DEF = Object.freeze({
  mode: 'auto',
  intervalMs: 60000,
  startDelayMs: 5000,
  timeoutMs: 300000,
  maxBackoffMs: 600000
});

function runSyncScript(options) {
  return new Promise(resolve => {
    execFile(process.execPath, [path.join(options.root, 'tools', 'wxkey', 'sync.js')],
      { timeout: options.timeoutMs || DEF.timeoutMs, cwd: options.root, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        let r = null;
        try { r = JSON.parse(String(stdout || '').trim().split('\n').filter(Boolean).pop() || 'null'); } catch (e) { /* 无 JSON 按失败 */ }
        resolve(r && typeof r === 'object' ? r : {
          ok: false, status: 'error',
          note: String((err && err.message) || stderr || 'sync 无 JSON 输出').slice(0, 200)
        });
      });
  });
}

function create(opts) {
  const o = opts || {};
  const root = o.root || process.cwd();
  const cfg = typeof o.cfg === 'function' ? o.cfg : (() => o.cfg || {});
  const bus = o.bus && typeof o.bus.emit === 'function' ? o.bus : null;
  const busyFn = typeof o.busyFn === 'function' ? o.busyFn : (() => null);
  const setTimeoutFn = o.setTimeoutFn || setTimeout;
  const clearTimeoutFn = o.clearTimeoutFn || clearTimeout;
  const nowFn = o.now || (() => Date.now());
  const runner = typeof o.runner === 'function' ? o.runner : runSyncScript;

  const conf = () => Object.assign({}, DEF, cfg().wechatLive || {});
  let timer = null, running = false, stopping = false;
  let fails = 0, runs = 0, skippedBusy = 0, nextAt = null;
  let last = {
    status: 'not_started', at: null, okAt: null, error: null, ms: null,
    changed: 0, decrypted: 0, messages: 0, groups: 0, todos: 0, atMe30: 0
  };

  function enabled() {
    if (String(process.env.OW_WECHAT_SYNC || '').toLowerCase() === 'off') return false;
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
  function backoff() {
    fails += 1;
    return Math.min(conf().maxBackoffMs, conf().intervalMs * Math.pow(2, Math.min(4, fails)));
  }

  async function tick() {
    if (timer) { clearTimeoutFn(timer); timer = null; }
    nextAt = null;
    if (stopping || !enabled()) return;
    const c = conf();
    if (running) return schedule(c.intervalMs);
    const busy = busyFn();
    if (busy) { skippedBusy += 1; return schedule(c.intervalMs); }

    running = true; runs += 1;
    const startedAt = nowFn();
    try {
      const r = await runner({ root: root, timeoutMs: c.timeoutMs });
      last = {
        status: r.status || (r.ok ? 'ok' : 'error'),
        at: new Date(startedAt).toISOString(),
        okAt: r.ok ? new Date(startedAt).toISOString() : last.okAt,
        error: r.ok ? null : String(r.note || '同步失败').slice(0, 200),
        ms: nowFn() - startedAt,
        changed: Number(r.changed) || 0, decrypted: Number(r.decrypted) || 0,
        messages: Number(r.messages) || 0, groups: Number(r.groups) || 0,
        todos: Number(r.todos) || 0, atMe30: Number(r.atMe30) || 0
      };
      if (r.ok) {
        fails = 0;
        if (bus) bus.emit('wechat-sync', {
          at: last.at, changed: last.changed, decrypted: last.decrypted,
          messages: last.messages, todos: last.todos, atMe30: last.atMe30
        });
        schedule(c.intervalMs);
      } else if (last.status === 'no_keys' || last.status === 'no_container') {
        schedule(Math.max(c.intervalMs * 10, 600000));   /* 未就绪不空转 */
      } else schedule(backoff());
    } catch (e) {
      last = Object.assign({}, last, {
        status: 'error', at: new Date(startedAt).toISOString(),
        error: String((e && e.message) || e).slice(0, 200), ms: nowFn() - startedAt
      });
      schedule(backoff());
    } finally { running = false; }
  }

  function start() {
    if (!enabled()) return false;
    if (timer || running) return true;
    schedule(conf().startDelayMs);
    return true;
  }
  function stop() {
    stopping = true;
    if (timer) { clearTimeoutFn(timer); timer = null; }
    nextAt = null;
    return true;
  }
  function state() {
    return Object.assign({
      runs: runs, skippedBusy: skippedBusy,
      nextAt: nextAt ? new Date(nextAt).toISOString() : null,
      cadenceMs: conf().intervalMs, enabled: enabled()
    }, last);
  }
  return { start, stop, state, DEF };
}

module.exports = { create, DEF };
