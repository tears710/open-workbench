'use strict';
/* 钉钉当日台账 → AI 表格上推 worker（scripts/lib/live/dttask.js） */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dttaskMod = require('../../scripts/lib/live/dttask');

const T0 = Date.parse('2026-10-16T06:00:00.000Z');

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
  return Object.assign({
    ok: true, day: '2026-10-16',
    tables: { conv: { total: 6, unchanged: 4, create: 2, update: 0, written: 2 }, task: { total: 1, unchanged: 1, create: 0, update: 0, written: 0 } },
    ms: 1200
  }, over || {});
}
function make(t, over) {
  const dir = tmpdir(t, 'live-dttask-');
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
  const w = dttaskMod.create(o);
  return { w, dir, timers, runs };
}

test('worker：mode off / OW_DTTASK=off → 不启动（单测不触网不下表）', t => {
  const a = make(t, { cfg: () => ({ dingtalkDttask: { mode: 'off' } }) });
  assert.equal(a.w.enabled(), false);
  assert.equal(a.w.start(), false);
  assert.equal(a.timers.list.length, 0);

  const b = make(t);
  process.env.OW_DTTASK = 'off';
  t.after(() => { delete process.env.OW_DTTASK; });
  assert.equal(b.w.enabled(), false, 'env 急停优先于 config');
  assert.equal(b.w.start(), false);
});

test('worker：首轮带上推参数，状态记 written/total，成功后按 intervalMs 续排', async t => {
  const { w, timers, runs, dir } = make(t, { cfg: () => ({ dingtalkDttask: { intervalMs: 600000, startDelayMs: 120000 } }) });
  assert.equal(w.start(), true);
  assert.equal(timers.list[0].ms, 120000, '等首轮扫描 + 任务提炼落盘后再推');
  await timers.list[0].fn();
  assert.equal(runs.length, 1);
  assert.equal(runs[0].dataDir, path.join(dir, 'data'));
  assert.equal(runs[0].confirm, true, 'worker 恒为真写');
  assert.equal(w.state().lastStatus, 'ok');
  assert.equal(w.state().written, 2);
  assert.equal(w.state().total, 7);
  assert.equal(w.state().day, '2026-10-16');
  assert.equal(timers.list[0].ms, 600000, '成功后按常规节奏');
});

test('worker：表未配置（skipped）记 idle，不算失败', async t => {
  const { w, timers } = make(t, {
    cfg: () => ({ dingtalkDttask: { intervalMs: 300000 } }),
    runner: () => Promise.resolve({ ok: true, skipped: true, note: '缺少 data/dingtalk-today.json' })
  });
  w.start();
  await timers.list[0].fn();
  assert.equal(w.state().lastStatus, 'idle');
  assert.equal(w.state().fails, 0, 'idle 不触发退避');
  assert.equal(timers.list[0].ms, 300000);
});

test('worker：BUSY 让路；失败指数退避并封顶', async t => {
  const busy = 'refresh';
  const { w, timers, runs } = make(t, { busyFn: () => busy });
  w.start();
  await timers.list[0].fn();
  assert.equal(runs.length, 0, 'BUSY 期间不上推');
  assert.equal(w.state().skippedBusy, 1);

  const failW = make(t, {
    cfg: () => ({ dingtalkDttask: { intervalMs: 600000, maxBackoffMs: 1800000 } }),
    runner: () => Promise.resolve({ ok: false, note: 'DWS 未授权' })
  });
  failW.w.start();
  const delays = [];
  for (let i = 0; i < 3; i++) {
    await failW.timers.list[0].fn();
    delays.push(failW.timers.list[0].ms);
  }
  assert.deepEqual(delays, [1200000, 1800000, 1800000], '10 分钟起翻倍、封顶 30 分钟');
  assert.equal(failW.w.state().lastStatus, 'error');
  assert.match(failW.w.state().lastError, /未授权/);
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
