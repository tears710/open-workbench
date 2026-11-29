'use strict';
/* 进度看门狗（scripts/lib/watchdog.js）：四条确定性判定 / 去重记账 / 解除记账 / 结论形状 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const watchdogMod = require('../../scripts/lib/watchdog');

const NOW = new Date(2026, 9, 18, 10, 0, 0).getTime();
const HOUR = 3600000;

function mkRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-wd-'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  return root;
}
function fakeLedger(rows) {
  const store = { rows: rows || [], enabled: () => true, append: r => { store.rows.push(r); return { ok: true }; }, query: () => store.rows };
  return store;
}
function mk(o) {
  const opt = o || {};
  const root = opt.root || mkRoot();
  const led = opt.ledger || fakeLedger();
  const emitted = [];
  const bus = { emit: (t, d) => emitted.push({ t: t, d: d }) };
  const wd = watchdogMod.create({
    root: root,
    cfg: () => Object.assign({ watchdog: opt.watchdog || {} }, opt.cfg || {}),
    busyFn: () => opt.busy || null,
    bus: bus,
    ledger: led,
    signals: opt.signals || { jobs: () => [], workers: () => [], lock: () => ({ present: false }) },
    now: opt.now || (() => NOW),
    setTimeoutFn: (fn, ms) => ({ unref() { } }),
    clearTimeoutFn: () => { }
  });
  return { root, led, emitted, wd };
}

test('① 任务卡住：stalled job 各成一条结论且记账一次（去重）', function () {
  const { led, emitted, wd } = mk({
    signals: {
      jobs: () => [{ id: 'job_a1', kind: 'crs.scan', state: 'stalled', attempts: 3 }],
      workers: () => [], lock: () => ({ present: false })
    }
  });
  wd.tick();
  assert.equal(wd.conclusions().length, 1);
  assert.equal(wd.conclusions()[0].id, 'wd-job-job_a1');
  assert.equal(wd.conclusions()[0].sev, 'error');
  assert.equal(led.rows.filter(r => r.source === 'watchdog').length, 1, '首见记账');
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].t, 'watchdog');
  assert.deepEqual(Object.keys(emitted[0].d).sort(), ['at', 'total'], '只推计数');
  wd.tick();
  assert.equal(led.rows.filter(r => r.source === 'watchdog').length, 1, '同结论不重复记账');
  assert.equal(emitted.length, 1, '无变化不重复推');
});

test('② 同源连续失败：账本 gate.pass=false 行数 ≥ 阈值成条', function () {
  const rows = [];
  for (let i = 0; i < 5; i++) {
    rows.push({ id: 'f' + i, source: 'stale.refresh', gate: { pass: false, reason: 'x', level: 'rule' } });
  }
  rows.push({ id: 'g1', source: 'reply.decide', gate: { pass: false, reason: 'y', level: 'model' } });
  const led = fakeLedger(rows);
  const { wd } = mk({ ledger: led, signals: { jobs: () => [], workers: () => [], lock: () => ({ present: false }) }, watchdog: { failStreakN: 5, failWindowMs: HOUR } });
  wd.tick();
  const cs = wd.conclusions();
  assert.equal(cs.length, 1, '只有 stale.refresh 达阈值');
  assert.equal(cs[0].id, 'wd-streak-stale.refresh');
  assert.equal(cs[0].sev, 'warn');
});

test('③ 刷新锁卡死 + ④ worker 持续 error 各成条', function () {
  const { wd } = mk({
    signals: {
      jobs: () => [],
      lock: () => ({ present: true, pid: 4242, alive: true, ageSec: 3 * HOUR / 1000, stuck: true }),
      workers: () => [
        { id: 'today', name: '当日扫描', state: () => ({ lastStatus: 'error', lastError: 'dws 超时', lastOkAt: new Date(NOW - 86400000).toISOString(), cadenceMs: 90000 }) },
        { id: 'ok', name: '正常', state: () => ({ lastStatus: 'ok', lastError: null }) }
      ]
    }
  });
  wd.tick();
  const ids = wd.conclusions().map(c => c.id).sort();
  assert.deepEqual(ids, ['wd-lock', 'wd-worker-today']);
  const w = wd.conclusions().find(c => c.id === 'wd-worker-today');
  assert.equal(w.sev, 'warn');
});

test('解除记账：quiet 零行 → 出现记一行 → 消失记 clear 行', function () {
  const led = fakeLedger();
  let current = [];
  const wd = watchdogMod.create({
    root: mkRoot(), cfg: () => ({}), busyFn: () => null,
    bus: { emit: () => { } }, ledger: led, now: () => NOW,
    signals: {
      jobs: () => current,
      workers: () => [],
      lock: () => ({ present: false })
    },
    setTimeoutFn: (fn, ms) => ({ unref() { } }), clearTimeoutFn: () => { }
  });
  wd.tick();
  assert.equal(led.rows.length, 0, '无信号零行');
  current = [{ id: 'job_x1', kind: 'crs.scan', state: 'stalled', attempts: 3 }];
  wd.tick();
  assert.equal(led.rows.filter(r => r.gate && !r.gate.pass).length, 1, '出现记一行');
  current = [];
  wd.tick();
  assert.equal(led.rows.filter(r => r.gate && r.gate.pass && /clear/.test(r.id)).length, 1, '消失记 clear 行');
  assert.equal(wd.conclusions().length, 0);
});

test('开关：OW_WATCHDOG=off 与 config mode off 均不启动', function () {
  const old = process.env.OW_WATCHDOG;
  process.env.OW_WATCHDOG = 'off';
  try {
    const { wd } = mk();
    assert.equal(wd.enabled(), false);
  } finally {
    if (old === undefined) delete process.env.OW_WATCHDOG; else process.env.OW_WATCHDOG = old;
  }
  const wd2 = watchdogMod.create({
    root: mkRoot(), cfg: () => ({ watchdog: { mode: 'off' } }), busyFn: () => null, bus: null, ledger: null,
    signals: {}, now: () => NOW, setTimeoutFn: () => ({ unref() { } }), clearTimeoutFn: () => { }
  });
  assert.equal(wd2.enabled(), false);
});
