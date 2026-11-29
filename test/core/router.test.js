'use strict';
/* Router-Worker v0：Worker 注册表契约、确定性规划、关闭策略与 SDK 提交映射 */
const test = require('node:test');
const assert = require('node:assert/strict');
const ROUTER = require('../../scripts/lib/router');
const TASKS = require('../../scripts/lib/tasks/inbound');

test('Worker 注册表：kind 全在入站白名单，资源由 kind 推导，清单冻结', () => {
  assert.equal(ROUTER.WORKERS.length, 3);
  for (const w of ROUTER.WORKERS) {
    assert.ok(TASKS.KINDS.includes(w.kind), w.id + ' kind 不在白名单');
    assert.deepEqual(w.resources.slice(), TASKS.KIND_RESOURCES[w.kind], w.id + ' 资源应与 kind 推导一致');
    assert.ok(w.keywords.length >= 1);
    assert.ok(Object.isFrozen(w));
  }
  const ids = ROUTER.list().map(w => w.id).sort();
  assert.deepEqual(ids, ['crs.scan', 'reply.triage', 'report.weekly']);
});

test('defineWorker：非法 id / 未注册 kind / 空关键词均拒绝', () => {
  assert.throws(() => ROUTER.defineWorker({ id: 'Bad Id', title: 'x', kind: 'crs.scan', keywords: ['x'] }), /id 不合法/);
  assert.throws(() => ROUTER.defineWorker({ id: 'x.worker', title: 'x', kind: 'refresh.run', keywords: ['x'] }), /kind/);
  assert.throws(() => ROUTER.defineWorker({ id: 'x.worker', title: 'x', kind: 'crs.scan', keywords: [] }), /关键词/);
});

test('plan：中文关键词决定排序，能力标签加分，结果确定性', () => {
  const a = ROUTER.plan({ text: '帮我生成双周报并汇报' });
  assert.equal(a.ok, true);
  assert.equal(a.plan[0].worker.id, 'report.weekly');
  assert.ok(a.plan[0].hits.includes('双周报'));

  const b = ROUTER.plan({ text: '待回复消息太多，做一次分诊' });
  assert.equal(b.plan[0].worker.id, 'reply.triage');

  const c = ROUTER.plan({ text: 'crs 报告扫描' });
  assert.equal(c.plan[0].worker.id, 'crs.scan');

  const once = JSON.stringify(ROUTER.plan({ text: '周报 回复 分诊 crs 扫描' }));
  const twice = JSON.stringify(ROUTER.plan({ text: '周报 回复 分诊 crs 扫描' }));
  assert.equal(once, twice, '同输入同输出');
});

test('plan：limit 收敛到 1..5，未命中给空计划而非报错', () => {
  const all = ROUTER.plan({ text: '周报 回复 分诊 crs 扫描', limit: 99 });
  assert.equal(all.plan.length, 3);
  assert.equal(all.count, 3);
  const one = ROUTER.plan({ text: '周报 回复 分诊 crs 扫描', limit: 1 });
  assert.equal(one.plan.length, 1);
  const none = ROUTER.plan({ text: '完全无关的描述' });
  assert.equal(none.ok, true);
  assert.deepEqual(none.plan, []);
  assert.match(none.note, /未命中/);
});

test('plan：能力标签命中加分；空 / 超长文本安全处理且不回显原文', () => {
  const base = ROUTER.plan({ text: '消息' });
  const boosted = ROUTER.plan({ text: '消息', capabilities: ['reply', 'im'] });
  assert.ok(boosted.plan[0].score > base.plan[0].score);
  const bad = ROUTER.plan({ text: '   ' });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'bad_text');
  const secret = '绝密客户信息'.repeat(120);
  const out = JSON.stringify(ROUTER.plan({ text: '周报 ' + secret }));
  assert.equal(out.includes('绝密客户信息'), false, '规划结果不得回显任务正文');
});

test('policy：router.off 显式关闭；队列未接线只可规划', () => {
  const w = ROUTER.byId('report.weekly');
  assert.equal(ROUTER.policy(w, { queue: true }).executable, true);
  const off = ROUTER.policy(w, { off: ['report.weekly'], queue: true });
  assert.equal(off.allowed, false);
  assert.equal(off.code, 'off');
  const offByKind = ROUTER.policy(ROUTER.byId('reply.triage'), { off: ['reply.triage.run'], queue: true });
  assert.equal(offByKind.allowed, false);
  const q = ROUTER.policy(w, { queue: false });
  assert.equal(q.allowed, true);
  assert.equal(q.executable, false);
  assert.equal(q.code, 'queue_off');
  const planned = ROUTER.plan({ text: '周报' }, { off: ['report.weekly'] });
  assert.equal(planned.plan[0].allowed, false);
  assert.equal(planned.plan[0].executable, false);
});

test('submit：Worker 映射到 kind 走任务面；未知 / 关闭 / 未接线给出稳定原因码', () => {
  const calls = [];
  const svc = { submit: a => { calls.push(a); return { ok: true, job: { id: 'job_abcdefgh12', kind: a.kind } }; } };
  const r = ROUTER.submit('report.weekly', { ref: '本周', priority: 0, by: 'agent:test' }, svc);
  assert.equal(r.ok, true);
  assert.equal(r.worker, 'report.weekly');
  assert.equal(calls[0].kind, 'report.weekly');
  assert.equal(calls[0].ref, '本周');

  assert.equal(ROUTER.submit('nope.nope', {}, svc).code, 'unknown_worker');
  assert.equal(ROUTER.submit('report.weekly', { off: ['report.weekly'] }, svc).code, 'off');
  const down = ROUTER.submit('crs.scan', {}, null);
  assert.equal(down.ok, false);
  assert.equal(down.code, 'queue_off');
});
