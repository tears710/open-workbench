'use strict';
/* 只读运维路由组：用假依赖直接验证响应形状与参数解析，不拉起桥进程 */
const test = require('node:test');
const assert = require('node:assert/strict');
const ops = require('../../scripts/lib/routes/ops');

function fakeCtx(over) {
  return Object.assign({
    version: 2,
    startedAt: '2026-01-01T00:00:00.000Z',
    pid: 4242,
    now: () => Date.parse('2026-01-01T00:01:40.900Z'),
    busy: () => true,
    port: () => 8765,
    auth: () => true,
    actions: 7,
    hasHealthSnapshot: () => true,
    staleReport: () => ({ enabled: true, halted: false, groups: [{}, {}], dueCount: 3 }),
    jobsState: () => ({ enabled: true, running: false, runs: 9, fails: 1, queued: 2, runningJobs: 0, done: 8, failed: 1, stalled: 0 }),
    healthSnapshot: () => ({ ok: true, at: 'x' }),
    healthGroups: () => ['core', 'cli'],
    cliChecks: () => [{ k: 'qoder', name: 'Qoder', ico: 'Q', fix: '安装', fixCmd: 'brew install qoder', extra: 'drop' }],
    owner: () => ({ empId: 'T00001' }),
    logauditState: () => ({ enabled: true, intervalMs: 60000, lastRunAt: 't', lastError: null }),
    logauditView: o => ({ ok: true, opts: o }),
    collections: o => ({ ok: true, got: o }),
    home: () => '/home/u',
    root: '/repo'
  }, over || {});
}

function call(ctx, method, url) {
  const sent = [];
  const h = ops.create(ctx);
  const handled = h.handle({
    m: method,
    url: url.split('?')[0],
    u: new URL('http://127.0.0.1' + url),
    send: (code, obj) => sent.push({ code, obj })
  });
  return { handled, sent };
}

test('unknown method/path is not claimed', () => {
  const r = call(fakeCtx(), 'POST', '/metrics');
  assert.equal(r.handled, false);
  assert.equal(r.sent.length, 0);
  const r2 = call(fakeCtx(), 'GET', '/metrics/extra');
  assert.equal(r2.handled, false);
});

test('/metrics returns aggregate counters only', () => {
  const { handled, sent } = call(fakeCtx(), 'GET', '/metrics');
  assert.equal(handled, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].code, 200);
  const j = sent[0].obj;
  assert.equal(j.ok, true);
  assert.equal(j.service, 'open-workbench-bridge');
  assert.equal(j.version, 2);
  assert.equal(j.uptimeSec, 100);
  assert.equal(j.busy, true);
  assert.equal(j.port, 8765);
  assert.equal(j.actions, 7);
  assert.deepEqual(j.stale, { enabled: true, halted: false, groups: 2, due: 3 });
  assert.equal(j.jobs.runs, 9);
  assert.equal(j.jobs.runningJobs, 0);
  assert.equal(j.healthSnapshot, true);
  const raw = JSON.stringify(j);
  assert.ok(!/cookie|token|secret|"root"|"user"|\/home\//i.test(raw));
});

test('/metrics tolerates unstarted supervisors', () => {
  const ctx = fakeCtx({
    staleReport: () => { throw new Error('not started'); },
    jobsState: () => { throw new Error('not started'); }
  });
  const j = call(ctx, 'GET', '/metrics').sent[0].obj;
  assert.equal(j.stale, null);
  assert.equal(j.jobs, null);
  assert.equal(j.ok, true);
});

test('/health/state keeps the documented cliSpec fields', () => {
  const j = call(fakeCtx(), 'GET', '/health/state').sent[0].obj;
  assert.deepEqual(j, {
    ok: true,
    snapshot: { ok: true, at: 'x' },
    groups: ['core', 'cli'],
    cliSpecs: [{ k: 'qoder', name: 'Qoder', ico: 'Q', fix: '安装', fixCmd: 'brew install qoder' }],
    owner: { empId: 'T00001' }
  });
});

test('/logs/audit parses window params and defaults', () => {
  const d = call(fakeCtx(), 'GET', '/logs/audit').sent[0].obj;
  assert.equal(d.opts.hours, 24);
  assert.equal(d.opts.maxEvents, 400);
  assert.equal(d.opts.home, '/home/u');
  assert.equal(d.opts.root, '/repo');
  assert.equal(d.opts.selfPid, 4242);
  assert.deepEqual(d.opts.bridge, { pid: 4242, port: 8765, startedAt: '2026-01-01T00:00:00.000Z', version: 2 });
  assert.deepEqual(d.opts.monitor, { enabled: true, intervalMs: 60000, lastRunAt: 't', lastError: null });

  const v = call(fakeCtx(), 'GET', '/logs/audit?hours=6&events=50').sent[0].obj;
  assert.equal(v.opts.hours, 6);
  assert.equal(v.opts.maxEvents, 50);

  const junk = call(fakeCtx(), 'GET', '/logs/audit?hours=abc&events=0').sent[0].obj;
  assert.equal(junk.opts.hours, 24);
  assert.equal(junk.opts.maxEvents, 400);

  const off = call(fakeCtx({ logauditState: () => null }), 'GET', '/logs/audit').sent[0].obj;
  assert.equal(off.opts.monitor, null);
});

test('/collections parses kind / present and defaults to all kinds', () => {
  const d = call(fakeCtx(), 'GET', '/collections').sent[0];
  assert.equal(d.code, 200);
  assert.equal(d.obj.got.kind, '');
  assert.equal(d.obj.got.present, false);

  const q = call(fakeCtx(), 'GET', '/collections?kind=plugin&present=true').sent[0].obj;
  assert.equal(q.got.kind, 'plugin');
  assert.equal(q.got.present, true);
  assert.equal(call(fakeCtx(), 'GET', '/collections?present=1').sent[0].obj.got.present, false, '只认 present=true');
});
