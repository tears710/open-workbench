'use strict';
/* Harness 注册表与 QoderWake 适配：backend 选择、就绪探测、会话隔离与未开放能力 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.OW_TWIN_DB = ':memory:';

const harnessMod = require('../../scripts/lib/harness');
const qcaMod = require('../../scripts/lib/twin/qca');
const store = require('../../scripts/lib/twin/store');

function fakeQcaClient() {
  return {
    configured: true,
    calls: [],
    async models() { return [{ id: 'auto' }]; },
    async createAgent() { return { id: 'agent-1' }; },
    async createEnvironment() { return { id: 'env-1' }; },
    async createSession() { return { id: 'sess-qca' }; },
    async ask(sid, text) { this.calls.push([sid, text]); return { ok: true, answer: '云端答复 [1]', tokens: 5 }; }
  };
}
function fakeWakerClient() {
  const calls = [];
  return {
    installed: true,
    calls: calls,
    async status() { return { installed: true, running: true, reachable: true, version: '1.2.24' }; },
    async createSession(d) { calls.push(['create', d]); return 'sess-waker-1'; },
    async ask(d) { calls.push(['ask', d]); return { text: '本机答复', sessionId: d.sessionId, sequence: 3 }; }
  };
}
function mk() {
  const q = fakeQcaClient();
  const w = fakeWakerClient();
  const h = harnessMod.create({ qcaClient: q, wakerClient: w });
  return { h: h, qca: q, waker: w };
}

test('注册表：list/listStatus 区分 qca 与 qoderwake 就绪度', async function () {
  const { h } = mk();
  const ids = h.list().map(x => x.id).sort();
  assert.deepStrictEqual(ids, ['qca', 'qoderwake']);
  const rows = await h.listStatus();
  const qca = rows.filter(r => r.id === 'qca')[0];
  const qw = rows.filter(r => r.id === 'qoderwake')[0];
  assert.strictEqual(qca.ready, true);
  assert.strictEqual(qca.configured, true);
  assert.strictEqual(qca.capabilities.compile, false);
  assert.strictEqual(qw.ready, true);
  assert.strictEqual(qw.version, '1.2.24');
  assert.strictEqual(qw.capabilities.observe, true);
  assert.strictEqual(qw.capabilities.apply, false, '首期写回不开放');
});

test('未安装 CLI：qoderwake 行不可用但不影响 qca', async function () {
  const h = harnessMod.create({
    qcaClient: fakeQcaClient(),
    wakerClient: { installed: false, async status() { throw new Error('x'); } }
  });
  const rows = await h.listStatus();
  const qw = rows.filter(r => r.id === 'qoderwake')[0];
  assert.strictEqual(qw.ready, false);
  assert.strictEqual(qw.configured, false);
  assert.ok(/cli_missing|未找到/.test(qw.error));
  assert.strictEqual(rows.filter(r => r.id === 'qca')[0].ready, true);
  assert.strictEqual(await h.ready('nope'), false);
});

test('forBinding：按 binding.harness 选后端，未知回退 qca', function () {
  const { h } = mk();
  assert.strictEqual(h.forBinding({ harness: 'qoderwake' }).id, 'qoderwake');
  assert.strictEqual(h.forBinding({ harness: 'qca' }).id, 'qca');
  assert.strictEqual(h.forBinding({}).id, 'qca');
  assert.strictEqual(h.forBinding({ harness: 'mystery' }).id, 'qca');
});

test('QoderWake 适配：会话 → ask 走本机 Waker，未开放能力返回 unsupported', async function () {
  const { h, waker } = mk();
  const qw = h.get('qoderwake');
  const agent = await qw.createAgent({ agentRef: 'agent-9' });
  assert.strictEqual(agent.id, 'agent-9');
  const env = await qw.createEnvironment({ name: 'e' });
  const sess = await qw.createSession({ agentId: 'agent-9', envId: env.id, metadata: { title: '群答疑' } });
  const got = await qw.ask(sess.id, '客户问交付时间', 20000);
  assert.strictEqual(got.answer, '本机答复');
  assert.strictEqual(waker.calls[0][0], 'create');
  assert.strictEqual(waker.calls[0][1].wakerId, 'agent-9');
  assert.strictEqual(waker.calls[1][1].message, '客户问交付时间');
  assert.strictEqual(waker.calls[1][1].sessionId, 'sess-waker-1');
  assert.strictEqual(qw.apply().code, 'unsupported');
  assert.strictEqual(qw.snapshot().code, 'unsupported');
  await assert.rejects(() => qw.ask('unknown-session', 'x'), e => e.code === 'session_not_found');
});

test('QCA 适配：保持位置参数 ask，装配/观测明确不支持', async function () {
  const { h, qca } = mk();
  const row = h.get('qca');
  const got = await row.ask('sess-qca', '提示词', 1000);
  assert.strictEqual(got.answer, '云端答复 [1]');
  assert.deepStrictEqual(qca.calls[0], ['sess-qca', '提示词']);
  assert.strictEqual(row.compile().ok, false);
  assert.strictEqual(row.observe().code, 'unsupported');
  const real = harnessMod.create({ qcaClient: qcaMod.fake(() => ({ answer: 'ok' })) });
  assert.strictEqual(real.get('qca').ready(), true);
});

test('store：binding.harness 与 session_map.backend 持久化，跨后端不复用', function () {
  store.open();
  const t = store.createTwin({ name: 't1', role: 'sa', intro: '' });
  store.putCapability(t.id, {
    gradeCap: 'L2', allowL3: false,
    items: [{ id: 'ci1', kind: 'case', ref: 'r1', name: '材料', sensitivity: 'L1', scope: {}, refreshable: true, charCount: 10 }]
  });
  store.publishVersion({ twinId: t.id, version: 'v1.0', model: 'auto', system: '', toolset: [], policy: { behavior: {} }, runtime: {} });
  const b = store.createBinding({
    twinId: t.id, version: 'v1.0', channel: 'dingtalk', convId: 'c1',
    groupType: 'internal', mode: 'draft', trigger: 'at', harness: 'qoderwake'
  });
  assert.strictEqual(b.harness, 'qoderwake');
  store.putSession(b.id, { cloudSessionId: 'sess-w', backend: 'qoderwake' });
  assert.strictEqual(store.getSession(b.id).backend, 'qoderwake');
  store.putSession(b.id, { cloudSessionId: 'sess-q', backend: 'qca' });
  assert.strictEqual(store.getSession(b.id).cloudSessionId, 'sess-q', '换后端覆盖会话而不是并存');
  assert.strictEqual(store.getSession(b.id).backend, 'qca');
  store.reset();
});
