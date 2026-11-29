'use strict';
/* 长任务队列（scripts/lib/jobs.js）：状态机 / 租约重派 / 资源租约 / 优先级 / 终态幂等 / 0600 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const jobsMod = require('../../scripts/lib/jobs');

const NOW = new Date(2026, 9, 18, 10, 0, 0).getTime();
const MIN = 60000;

function mk(o) {
  const opt = o || {};
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-jobs-'));
  let t = opt.now == null ? NOW : opt.now;
  const store = jobsMod.create({
    home: home,
    cfg: () => Object.assign({ jobs: opt.jobs || {} }, opt.cfg || {}),
    now: () => t
  });
  return { home, store, setNow: v => { t = v; }, now: () => t };
}
const enq = (store, over) => store.enqueue(Object.assign({ kind: 'crs.scan', resources: ['dws'], priority: 1, by: 'ui' }, over || {}));

test('状态机全路径：queued→running→done；queued→cancel；result 超长拒收', function () {
  const { store } = mk();
  const r = enq(store);
  assert.equal(r.ok, true);
  const id = r.job.id;
  assert.match(id, /^job_[a-z0-9]+$/);
  const claim = store.claimNext({ resourceBusy: new Set(), running: 0, maxConcurrent: 2 });
  assert.equal(claim.id, id);
  assert.equal(claim.state, 'running');
  assert.ok(claim.leaseUntil);
  const d = store.done(id, { scanned: 3 });
  assert.equal(d.ok, true);
  assert.equal(d.job.state, 'done');
  assert.deepEqual(d.job.result, { scanned: 3 });
  /* 终态幂等 */
  assert.equal(store.done(id, { x: 1 }).code, 'replay');
  assert.equal(store.fail(id, 'x').code, 'conflict');
  /* result 超长拒收 */
  const r2 = enq(store, { kind: 'report.weekly' });
  const c2 = store.claimNext({ resourceBusy: new Set(), running: 0, maxConcurrent: 2 });
  assert.equal(c2.id, r2.job.id);
  assert.equal(store.done(c2.id, 'x'.repeat(200)).code, 'result_rejected');
  /* cancel 仅可取消态 */
  assert.equal(store.cancel(c2.id, 'ui').ok, true);
  assert.equal(store.cancel(c2.id, 'ui').code, 'not_cancellable');
  /* not_found */
  assert.equal(store.cancel('job_nope0000', 'ui').code, 'not_found');
});

test('租约过期重派：attempts 递增、耗尽进 stalled（不再自动重试）', function () {
  const { store, setNow } = mk();
  const r = enq(store);
  const id = r.job.id;
  store.claimNext({ resourceBusy: new Set(), running: 0, maxConcurrent: 2 });
  setNow(NOW + 11 * MIN);
  let n = store.requeueExpired(NOW + 11 * MIN);
  assert.equal(n, 1);
  let j = store.get(id);
  assert.equal(j.state, 'queued');
  assert.equal(j.attempts, 1);
  store.claimNext({ resourceBusy: new Set(), running: 0, maxConcurrent: 2 });
  setNow(NOW + 22 * MIN);
  store.requeueExpired(NOW + 22 * MIN);
  j = store.get(id);
  assert.equal(j.state, 'queued');
  assert.equal(j.attempts, 2);
  store.claimNext({ resourceBusy: new Set(), running: 0, maxConcurrent: 2 });
  setNow(NOW + 33 * MIN);
  store.requeueExpired(NOW + 33 * MIN);
  j = store.get(id);
  assert.equal(j.state, 'stalled', '三次耗尽进 stalled');
  assert.ok(/stalled/.test(j.error || ''));
});

test('资源租约：占用 dws 时跳过 dws 任务、放行无冲突任务；优先级先者出队', function () {
  const { store } = mk();
  const a = enq(store, { kind: 'reply.triage.run', resources: ['dws'], priority: 2 }).job;
  const b = enq(store, { kind: 'crs.scan', resources: ['qodercli'], priority: 2 }).job;
  const c = enq(store, { kind: 'report.weekly', resources: [], priority: 0 }).job;
  const busy = new Set(['dws']);
  const first = store.claimNext({ resourceBusy: busy, running: 0, maxConcurrent: 2 });
  assert.equal(first.id, c.id, '优先级 0 先出队');
  const second = store.claimNext({ resourceBusy: busy, running: 1, maxConcurrent: 2 });
  assert.equal(second.id, b.id, 'dws 被占用时跳过 a、放行 b');
  assert.equal(store.claimNext({ resourceBusy: busy, running: 2, maxConcurrent: 2 }), null, '并发满即停');
});

test('confirm 硬闸门只对 CONFIRM_KINDS；活动任务上限 full；0600 落盘与重载', function () {
  const { home, store } = mk();
  assert.equal(store.enqueue({ kind: 'crs.scan', confirm: false }).ok, true, '非 confirm 类型不校验');
  /* 上限：默认 200，单测压小 */
  const s2 = jobsMod.create({ home: fs.mkdtempSync(path.join(os.tmpdir(), 'sa-jobs2-')), cfg: () => ({ jobs: { maxJobs: 2 } }), now: () => NOW });
  assert.equal(enq(s2).ok, true);
  assert.equal(enq(s2).ok, true);
  assert.equal(enq(s2).code, 'full');
  /* 0600 */
  const fp = path.join(home, 'jobs.json');
  assert.ok(fs.existsSync(fp));
  assert.equal(fs.statSync(fp).mode & 0o777, 0o600);
  /* 重载持久化 */
  const s3 = jobsMod.create({ home: home, cfg: () => ({}), now: () => NOW });
  assert.equal(s3.stats().total, store.stats().total, '跨实例持久化');
  /* 非法 kind 与未知资源 */
  assert.equal(s3.enqueue({ kind: 'bad kind!' }).code, 'bad_kind');
  const r4 = s3.enqueue({ kind: 'x.y', resources: ['shell'] });
  assert.deepEqual(r4.job.resources, [], '白名单外资源丢弃');
});

test('progress 更新与 done 清除；事件截断 20 条', function () {
  const { store } = mk();
  const id = enq(store).job.id;
  store.claimNext({ resourceBusy: new Set(), running: 0, maxConcurrent: 2 });
  assert.equal(store.progress(id, { phase: 'scan', n: 1, total: 3 }).ok, true);
  let j = store.get(id);
  assert.equal(j.progress.phase, 'scan');
  store.done(id, { ok: true });
  j = store.get(id);
  assert.equal(j.progress, null);
  assert.ok(j.events.length <= 20);
});
