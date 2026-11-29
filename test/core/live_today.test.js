'use strict';
/* 钉钉「当日活跃会话」桥内轮询 worker（scripts/lib/live/today.js） */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const todayMod = require('../../scripts/lib/live/today');

const T0 = Date.parse('2026-10-15T06:00:00.000Z');

function tmpdir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function fakeTimers() {
  const list = [];
  return {
    list,
    set: (fn, ms) => { const id = list.length + 1; list.push({ id, fn, ms }); return id; },
    clear: id => { const i = list.findIndex(x => x.id === id); if (i >= 0) list.splice(i, 1); }
  };
}
function fakeBus() {
  const emitted = [];
  return { emitted, emit: (type, data) => emitted.push({ type, data }) };
}
/* 一轮成功扫描的返回值（形状与 tools/fetch/dingtalk_today.js 的 runOnce 一致） */
function okRun(over) {
  return Object.assign({
    ok: true,
    ms: 1200,
    window: { start: '2026-10-15 00:00:00', end: '2026-10-15 14:00:00' },
    notify: { enqueued: 2, failed: 0, pending: 2 },
    view: {
      day: '2026-10-15',
      scan: { status: 'ok', messages: 40 },
      stats: {
        conversations: 3, groups: 2, singles: 1, customers: 2, messages: 12,
        otherGroups: 26, otherSingles: 20, unreplied: 3, tasks: 4, tasksHigh: 1, atMe: 2
      }
    }
  }, over || {});
}
function make(t, over) {
  const dir = tmpdir(t, 'live-today-');
  const timers = fakeTimers();
  const bus = fakeBus();
  const runs = [];
  const o = Object.assign({
    root: dir,
    cfg: () => ({}),
    bus,
    busyFn: () => null,
    now: () => T0,
    setTimeoutFn: timers.set,
    clearTimeoutFn: timers.clear,
    runner: opts => { runs.push(opts); return Promise.resolve(okRun()); }
  }, over || {});
  const w = todayMod.create(o);
  return { w, dir, timers, bus, runs, root: dir };
}

test('worker：mode off / OW_TODAY_SCAN=off → 不启动（单测不拉起真实 dws）', t => {
  const a = make(t, { cfg: () => ({ dingtalkToday: { mode: 'off' } }) });
  assert.equal(a.w.enabled(), false);
  assert.equal(a.w.start(), false);
  assert.equal(a.timers.list.length, 0);

  const b = make(t);
  process.env.OW_TODAY_SCAN = 'off';
  t.after(() => { delete process.env.OW_TODAY_SCAN; });
  assert.equal(b.w.enabled(), false, 'env 急停优先于 config');
  assert.equal(b.w.start(), false);
});

test('worker：start 按 startDelayMs 排首轮，成功后推 today-active（仅元数据）并按 intervalMs 续排', async t => {
  const { w, timers, bus, runs, dir } = make(t, { cfg: () => ({ dingtalkToday: { intervalMs: 90000, startDelayMs: 3000 } }) });
  assert.equal(w.start(), true);
  assert.equal(timers.list.length, 1);
  assert.equal(timers.list[0].ms, 3000, '首轮延迟启动，让桥先起完');

  await timers.list[0].fn();
  assert.equal(runs.length, 1, '跑了一轮扫描');
  assert.equal(runs[0].dataDir, path.join(dir, 'data'), 'dataDir 跟随 OW_ROOT');
  assert.equal(runs[0].overlapMs, 120000, 'overlap 默认 120s');
  assert.equal(runs[0].maxPages, 40);
  assert.equal(runs[0].mentions, true, '@我 通道默认开');
  assert.equal(typeof runs[0].enqueue, 'function', '任务候选/未回复提醒默认走桥内 notify');

  assert.equal(bus.emitted.length, 1);
  assert.equal(bus.emitted[0].type, 'today-active');
  /* SSE 只推计数与时间：会话名/客户名/正文一概不出桥（页面自行重读快照） */
  assert.deepEqual(Object.keys(bus.emitted[0].data).sort(),
    ['at', 'atMe', 'conversations', 'day', 'groups', 'messages', 'scanMs', 'singles', 'status', 'tasks', 'tasksHigh', 'unreplied']);
  assert.equal(bus.emitted[0].data.conversations, 3);
  assert.equal(bus.emitted[0].data.tasks, 4);
  assert.equal(bus.emitted[0].data.tasksHigh, 1);
  assert.equal(bus.emitted[0].data.unreplied, 3);
  assert.equal(bus.emitted[0].data.atMe, 2);

  assert.equal(timers.list.length, 1, '续排下一轮');
  assert.equal(timers.list[0].ms, 90000, '成功后回到常规节奏');
  const st = w.state();
  assert.deepEqual(
    [st.runs, st.fails, st.lastStatus, st.conversations, st.groups, st.singles, st.messages,
      st.unreplied, st.tasks, st.tasksHigh, st.atMe, st.notified],
    [1, 0, 'ok', 3, 2, 1, 12, 3, 4, 1, 2, 2]);
  assert.equal(st.notifyEnabled, true);
  assert.equal(st.lastError, null);
  assert.equal(st.cadenceMs, 90000);
});

test('worker：全局 BUSY（refresh/sync/login）期间让路，不调扫描也不推事件', async t => {
  let busy = 'refresh';
  const { w, timers, bus, runs } = make(t, { busyFn: () => busy });
  w.start();
  await timers.list[0].fn();
  assert.equal(runs.length, 0, 'BUSY 期间不撞 refresh 的钉钉扫描（限流）');
  assert.equal(bus.emitted.length, 0);
  assert.equal(w.state().skippedBusy, 1);
  assert.equal(timers.list[0].ms, 90000, '让路后仍按常规节奏重试');

  busy = null;
  await timers.list[0].fn();
  assert.equal(runs.length, 1, 'BUSY 解除后恢复');
});

test('worker：单飞——上一轮未结束不重入（冷启动整日回填可达数十秒）', async t => {
  let release = null;
  let calls = 0;
  const { w } = make(t, { runner: () => { calls += 1; return new Promise(res => { release = () => res(okRun()); }); } });
  const p1 = w.tick();
  const p2 = w.tick();
  await p2;
  assert.equal(calls, 1, 'runner 只被调一次（第二次 tick 直接让位）');
  assert.equal(w.state().running, true);
  assert.equal(w.state().skippedOverlap, 1);
  release();
  await p1;
  assert.equal(w.state().running, false);
  assert.equal(w.state().runs, 1);
});

test('worker：失败指数退避并封顶，不推 today-active；恢复后回常规节奏', async t => {
  let fail = true;
  const { w, timers, bus } = make(t, {
    cfg: () => ({ dingtalkToday: { intervalMs: 90000, maxBackoffMs: 600000 } }),
    runner: () => Promise.resolve(fail
      ? { ok: false, note: 'RATE_LIMIT_ERROR', view: { day: '2026-10-15', scan: { status: 'error', lastError: 'RATE_LIMIT_ERROR' }, stats: {} } }
      : okRun())
  });
  w.start();
  const delays = [];
  for (let i = 0; i < 4; i++) {
    await timers.list[0].fn();
    delays.push(timers.list[0].ms);
  }
  assert.deepEqual(delays, [180000, 360000, 600000, 600000], '90s 起翻倍、封顶 10 分钟');
  assert.equal(bus.emitted.length, 0, '失败不推事件（页面继续展示上次结果并标陈旧）');
  assert.equal(w.state().fails, 4);
  assert.match(w.state().lastError, /RATE_LIMIT/);
  assert.equal(w.state().lastStatus, 'error');

  fail = false;
  await timers.list[0].fn();
  assert.equal(w.state().fails, 0, '成功清零');
  assert.equal(timers.list[0].ms, 90000, '回到常规节奏');
  assert.equal(bus.emitted.length, 1);
});

test('worker：runner 抛异常不打断轮询，stop 后不再排期', async t => {
  const { w, timers } = make(t, { runner: () => { throw new Error('boom'); } });
  w.start();
  await timers.list[0].fn();
  assert.equal(w.state().lastStatus, 'error');
  assert.match(w.state().lastError, /boom/);
  assert.equal(timers.list.length, 1, '异常后仍排下一轮（退避）');

  w.stop();
  assert.equal(timers.list.length, 0, 'stop 清掉定时器');
  await w.tick();
  assert.equal(timers.list.length, 0, 'stop 后 tick 不再排期');
});

test('worker：config dingtalkToday 覆盖节奏与扫描参数', async t => {
  const { w, timers, runs } = make(t, {
    cfg: () => ({
      dingtalkToday: {
        intervalMs: 300000, maxPages: 10, overlapSec: 300, timeoutMs: 20000,
        mentions: false, mentionsMaxPages: 3, taskMinScore: 2
      }
    })
  });
  w.start();
  await timers.list[0].fn();
  assert.equal(runs[0].maxPages, 10);
  assert.equal(runs[0].overlapMs, 300000);
  assert.equal(runs[0].timeoutMs, 20000);
  assert.equal(runs[0].mentions, false, 'config 可关 @我 通道');
  assert.equal(runs[0].mentionsMaxPages, 3);
  assert.equal(runs[0].taskMinScore, 2, '任务口径旋钮透传给 dingtalk_today');
  assert.equal(timers.list[0].ms, 300000);
  assert.equal(w.state().cadenceMs, 300000);
});

test('worker：OW_NOTIFY=off → 不入队消息中心（enqueue 不外传、notifyEnabled=false）', async t => {
  process.env.OW_NOTIFY = 'off';
  t.after(() => { delete process.env.OW_NOTIFY; });
  const { w, timers, runs } = make(t);
  w.start();
  await timers.list[0].fn();
  assert.equal(runs.length, 1);
  assert.equal(runs[0].enqueue, undefined, '急停后 runner 收不到 enqueue');
  assert.equal(w.state().notifyEnabled, false, '状态面如实反映');
  assert.equal(w.state().lastStatus, 'ok', '扫描本身不受影响');
});
