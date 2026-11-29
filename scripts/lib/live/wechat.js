'use strict';
/*
 * Open Workbench · 微信 LIVE 同步 worker（微信办公页实时性的驱动）
 *
 * 每 intervalMs 跑一次本机构建附带的微信同步脚本（存在时）：
 * 对活容器里 mtime/size 变化的加密库整库重解密，再重建 data/wechat.js 快照。微信 4.1 的
 * WAL 帧是非标准加密结构、不可增量解密，所以「实时」的粒度＝微信自身 checkpoint 的时机；无变化时一轮约 0.3s。
 * 新消息真正落盘时由 fs.watch 盯 db_storage（防抖 + 最小间隔）立刻补一轮，intervalMs 只做兜底，
 * 执行记录才能「收到就出现」而不是等下一个轮询周期。
 * 成功后 bus.emit('wechat-sync', 元数据)：只出计数与时间，不出群名与正文；
 * 页面收到后重读 data/wechat.js 局部重渲染，不整页刷新（保护筛选与输入态）。
 *
 * 护栏：
 *   - 全局 BUSY（refresh / 绑定保存等长任务）期间让路；
 *   - 单飞：上一轮未结束不起新轮（watch 事件先挂起，跑完立刻补）；
 *   - 失败指数退避（intervalMs 起、封顶 maxBackoffMs），成功即回常规节奏；
 *   - 未取过密钥（no_keys）或微信容器不在（no_container）时不空转：记状态、按长退避重试，页面给修复指引；
 *   - 公共核心快照不含本机微信工具：同步脚本缺失时 worker 直接不启用（start 返回 false），
 *     页面只读 data/wechat.js 快照；
 *   - config wechatLive.mode:'off' 或 OW_WECHAT_SYNC=off → 不启动（单测据此不拉起真实解密）；
 *   - fs.watch 不可用/目录不存在 → 只靠轮询，不报错。
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const WXKEY = require('../wxkey-safe');

const DEF = Object.freeze({
  mode: 'auto',
  intervalMs: 20000,
  startDelayMs: 5000,
  timeoutMs: 300000,
  maxBackoffMs: 600000,
  /* 实时触发：微信库文件一变化就补一轮；防抖合并写入风暴，最小间隔防止连续打字时无限重解密 */
  watch: true,
  watchDebounceMs: 1000,
  minWatchGapMs: 5000
});

function runSyncScript(options) {
  const script = path.join(options.root, 'tools', 'wxkey', 'sync.js');
  if (!fs.existsSync(script)) {
    return Promise.resolve({ ok: false, status: 'unavailable', note: '当前构建不含本机微信同步工具' });
  }
  return new Promise(resolve => {
    execFile(process.execPath, [script],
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
  const watchFn = o.watch === false ? null : (typeof o.watch === 'function' ? o.watch : fs.watch);

  const conf = () => Object.assign({}, DEF, cfg().wechatLive || {});
  let timer = null, running = false, stopping = false;
  let fails = 0, runs = 0, skippedBusy = 0, nextAt = null;
  /* fs.watch 实时触发：watchers 盯各账号 db_storage；watchTimer 做防抖，pendingWatch 记「跑的时候又变了」 */
  let watchers = [], watchDirs = [], watchTimer = null, pendingWatch = false, watchEvents = 0, lastWatchRunAt = 0;
  let last = {
    status: 'not_started', at: null, okAt: null, error: null, ms: null,
    changed: 0, decrypted: 0, messages: 0, groups: 0, todos: 0, atMe30: 0
  };

  function enabled() {
    if (String(process.env.OW_WECHAT_SYNC || '').toLowerCase() === 'off') return false;
    if (conf().mode === 'off') return false;
    /* 工具缺失即整体停用：不空转、不假装同步。注入了 runner 的单元测试不受影响。 */
    if (typeof o.runner === 'function') return true;
    return fs.existsSync(path.join(root, 'tools', 'wxkey', 'sync.js'));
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

  /* 盯微信账号的 db_storage：消息落盘（含 -wal）就触发补一轮。
   * 目录解析失败/不存在/平台不支持递归 watch 时不报错，安静退回轮询。 */
  function watchTargets() {
    if (Array.isArray(o.watchDirs)) return o.watchDirs.slice();
    try {
      const locate = WXKEY.locate;
      if (!locate) return [];
      const r = locate.resolve({ cfg: (cfg() || {}).wechat || {}, workDir: o.workDir });
      return (r.accounts || [])
        .map(a => path.join(a.dir, 'db_storage'))
        .filter(d => { try { return fs.statSync(d).isDirectory(); } catch (e) { return false; } });
    } catch (e) { return []; }
  }
  function startWatch() {
    if (!watchFn || watchers.length || !conf().watch) return false;
    watchDirs = watchTargets();
    for (const d of watchDirs) {
      try {
        const w = watchFn(d, { recursive: true, persistent: false }, onWatchEvent);
        if (w && typeof w.on === 'function') w.on('error', () => { /* 目录被移走等：交给轮询 */ });
        if (w && typeof w.unref === 'function') w.unref();
        watchers.push(w);
      } catch (e) { /* 单个目录失败不影响其它 */ }
    }
    return watchers.length > 0;
  }
  function stopWatch() {
    for (const w of watchers) { try { w.close(); } catch (e) { /* 已关 */ } }
    watchers = [];
    if (watchTimer) { clearTimeoutFn(watchTimer); watchTimer = null; }
    pendingWatch = false;
  }
  function onWatchEvent() {
    watchEvents += 1;
    if (watchTimer || stopping || !enabled()) return;
    const c = conf();
    const wait = Math.max(0, Number(c.minWatchGapMs) - (nowFn() - lastWatchRunAt));
    watchTimer = setTimeoutFn(fireWatch, Math.max(Number(c.watchDebounceMs) || 0, wait));
    if (watchTimer && typeof watchTimer.unref === 'function') watchTimer.unref();
  }
  function fireWatch() {
    watchTimer = null;
    if (stopping || !enabled()) return;
    if (running) { pendingWatch = true; return; }
    lastWatchRunAt = nowFn();
    tick();
  }

  async function tick() {
    if (timer) { clearTimeoutFn(timer); timer = null; }
    nextAt = null;
    if (stopping || !enabled()) return;
    const c = conf();
    if (running) return schedule(c.intervalMs);
    const busy = busyFn();
    if (busy) { skippedBusy += 1; return schedule(c.intervalMs); }
    if (!watchers.length && c.watch) startWatch();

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
    } finally {
      running = false;
      /* 跑的时候库文件又变了：不等下一个周期，立刻补一轮 */
      if (pendingWatch && !stopping) { pendingWatch = false; schedule(500); }
    }
  }

  function start() {
    if (!enabled()) return false;
    if (timer || running) return true;
    startWatch();
    schedule(conf().startDelayMs);
    return true;
  }
  function stop() {
    stopping = true;
    if (timer) { clearTimeoutFn(timer); timer = null; }
    stopWatch();
    nextAt = null;
    return true;
  }
  function state() {
    return Object.assign({
      runs: runs, skippedBusy: skippedBusy,
      nextAt: nextAt ? new Date(nextAt).toISOString() : null,
      cadenceMs: conf().intervalMs, enabled: enabled(),
      watch: { on: watchers.length > 0, dirs: watchDirs.length, events: watchEvents }
    }, last);
  }
  return { start, stop, state, DEF };
}

module.exports = { create, DEF };
