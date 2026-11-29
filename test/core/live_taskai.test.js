'use strict';
/* 钉钉任务标题 LLM 提炼 worker（scripts/lib/live/taskai.js） */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const taskaiMod = require('../../scripts/lib/live/taskai');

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
function okRun(over) {
  return Object.assign({ ok: true, refined: 2, pending: 3, engine: 'fake', ms: 900 }, over || {});
}
function make(t, over) {
  const dir = tmpdir(t, 'live-taskai-');
  const timers = fakeTimers();
  const runs = [];
  const o = Object.assign({
    root: dir,
    cfg: () => ({}),
    busyFn: () => null,
    now: () => T0,
    setTimeoutFn: timers.set,
    clearTimeoutFn: timers.clear,
    runner: opts => { runs.push(opts); return Promise.resolve(okRun()); }
  }, over || {});
  const w = taskaiMod.create(o);
  return { w, dir, timers, runs };
}

test('worker：mode off / OW_TASK_AI=off → 不启动（单测不调真实模型）', t => {
  const a = make(t, { cfg: () => ({ dingtalkTaskAi: { mode: 'off' } }) });
  assert.equal(a.w.enabled(), false);
  assert.equal(a.w.start(), false);
  assert.equal(a.timers.list.length, 0);

  const b = make(t);
  process.env.OW_TASK_AI = 'off';
  t.after(() => { delete process.env.OW_TASK_AI; });
  assert.equal(b.w.enabled(), false, 'env 急停优先于 config');
  assert.equal(b.w.start(), false);
});

test('worker：排首轮 → 提炼结果进状态 → 按 intervalMs 续排', async t => {
  const { w, timers, runs, dir } = make(t, { cfg: () => ({ dingtalkTaskAi: { intervalMs: 300000, startDelayMs: 45000 } }) });
  assert.equal(w.start(), true);
  assert.equal(timers.list[0].ms, 45000, '等首轮扫描落盘后再提炼');

  await timers.list[0].fn();
  assert.equal(runs.length, 1);
  assert.equal(runs[0].dataDir, path.join(dir, 'data'));
  assert.equal(runs[0].maxTasks, 20);
  assert.equal(runs[0].timeoutMs, 120000);
  assert.equal(w.state().lastStatus, 'ok');
  assert.equal(w.state().refined, 2);
  assert.equal(w.state().pending, 3);
  assert.equal(w.state().engine, 'fake');
  assert.equal(timers.list[0].ms, 300000, '成功后按常规节奏');
});

test('worker：无增量（skipped）记 idle，不算失败；config 可覆盖参数', async t => {
  const { w, timers, runs } = make(t, {
    cfg: () => ({ dingtalkTaskAi: { intervalMs: 60000, maxTasks: 5, timeoutMs: 5000 } }),
    runner: opts => { runs.push(opts); return Promise.resolve({ ok: true, skipped: true, pending: 0, refined: 0, note: '无未提炼任务' }); }
  });
  w.start();
  await timers.list[0].fn();
  assert.equal(w.state().lastStatus, 'idle');
  assert.equal(w.state().fails, 0, 'idle 不触发退避');
  assert.equal(timers.list[0].ms, 60000);
  assert.equal(runs[0].maxTasks, 5);
  assert.equal(runs[0].timeoutMs, 5000);
});

test('worker：BUSY 让路；失败指数退避并封顶', async t => {
  let busy = 'refresh';
  const { w, timers, runs } = make(t, { busyFn: () => busy });
  w.start();
  await timers.list[0].fn();
  assert.equal(runs.length, 0, 'BUSY 期间不调模型');
  assert.equal(w.state().skippedBusy, 1);

  busy = null;
  const failW = make(t, {
    cfg: () => ({ dingtalkTaskAi: { intervalMs: 300000, maxBackoffMs: 1800000 } }),
    runner: () => Promise.resolve({ ok: false, note: '模型 HTTP 429' })
  });
  failW.w.start();
  const delays = [];
  for (let i = 0; i < 4; i++) {
    await failW.timers.list[0].fn();
    delays.push(failW.timers.list[0].ms);
  }
  assert.deepEqual(delays, [600000, 1200000, 1800000, 1800000], '5 分钟起翻倍、封顶 30 分钟');
  assert.equal(failW.w.state().lastStatus, 'error');
  assert.match(failW.w.state().lastError, /429/);
});

test('worker：runner 抛异常兜住；stop 后不再排期', async t => {
  const { w, timers } = make(t, { runner: () => { throw new Error('boom'); } });
  w.start();
  await timers.list[0].fn();
  assert.equal(w.state().lastStatus, 'error');
  assert.match(w.state().lastError, /boom/);
  assert.equal(timers.list.length, 1, '异常后仍退避续排');

  w.stop();
  assert.equal(timers.list.length, 0);
  await w.tick();
  assert.equal(timers.list.length, 0);
});
