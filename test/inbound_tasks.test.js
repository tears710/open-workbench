'use strict';
/* 入站任务策略层：白名单 kind / 资源不可自选 / 去重 / 仅暴露 agent 任务 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const jobs = require('../scripts/lib/jobs');
const inboundMod = require('../scripts/lib/tasks/inbound');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-inbound-'));
const store = jobs.create({ home: home });
const inbound = inboundMod.create({ store: store });

test.after(() => fs.rmSync(home, { recursive: true, force: true }));

test('submit：白名单外 / 未注册 kind 直接拒绝，不落队列', () => {
  assert.equal(inbound.submit({ kind: 'refresh.run' }).code, 'bad_kind');
  assert.equal(inbound.submit({ kind: 'crs.scan-extra' }).code, 'bad_kind');
  assert.equal(store.stats().total, 0);
});

test('submit：资源由 kind 推导，by 强制 agent 前缀，ref 超长截断', () => {
  const r = inbound.submit({ kind: 'crs.scan', ref: '  客户 A\n二期  ', by: 'qoder/agent' });
  assert.equal(r.ok, true);
  assert.equal(r.job.state, 'queued');
  assert.equal(r.job.by, 'agent:qoderagent');
  assert.deepEqual(r.job.resources, ['dws']);
  assert.equal(r.job.ref, '客户 A 二期');
  const long = inbound.submit({ kind: 'reply.triage.run', ref: 'x'.repeat(400) });
  assert.equal(long.job.ref.length, 200);
  assert.deepEqual(long.job.resources, ['qodercli']);
  assert.equal(inbound.submit({ kind: 'reply.triage.run', priority: 9 }).job.priority, 1, '非法优先级回落中');
});

test('submit：同 kind + ref 的活动任务去重（Agent 重试风暴）', () => {
  const a = inbound.submit({ kind: 'report.weekly', ref: 'W47' });
  const b = inbound.submit({ kind: 'report.weekly', ref: 'W47' });
  assert.equal(a.ok, true);
  assert.equal(b.dedupe, true);
  assert.equal(b.job.id, a.job.id);
  const c = inbound.submit({ kind: 'report.weekly', ref: 'W48' });
  assert.equal(c.dedupe, false);
});

test('get / cancel：本机任务对外不可见，仅 agent 任务可操作', () => {
  const mine = store.enqueue({ kind: 'crs.scan', by: 'cli' });
  const agent = inbound.submit({ kind: 'crs.scan', ref: 'scope-test' }).job;
  assert.equal(inbound.get(mine.job.id).code, 'not_found');
  assert.equal(inbound.get('job_bad').code, 'bad_id');
  assert.equal(inbound.get(agent.id).ok, true);
  const c = inbound.cancel(mine.job.id);
  assert.equal(c.code, 'not_found');
  const ok = inbound.cancel(agent.id, 'watcher');
  assert.equal(ok.ok, true);
  assert.equal(ok.job.state, 'cancelled');
  assert.equal(inbound.cancel(agent.id).code, 'not_cancellable');
});

test('list：只返回 agent 任务，状态过滤与上限生效', () => {
  const r = inbound.list({});
  assert.equal(r.ok, true);
  assert.ok(r.jobs.length >= 3);
  assert.equal(r.jobs.every(j => j.by.indexOf('agent:') === 0), true);
  assert.ok(inbound.list({ limit: 999 }).jobs.length <= 50, 'limit 上限 50');
});

test('未接线 store：所有入口返回 disabled 而不是抛错', () => {
  const off = inboundMod.create({});
  assert.equal(off.submit({ kind: 'crs.scan' }).code, 'disabled');
  assert.equal(off.get('job_abcdefgh12').code, 'disabled');
  assert.equal(off.list().code, 'disabled');
  assert.equal(off.cancel('job_abcdefgh12').code, 'disabled');
});
