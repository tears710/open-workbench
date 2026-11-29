'use strict';
/* 待回复 × Waker：已绑定 Waker 的微信会话由 QoderWake 拟稿，不再要求本机 QoderCLI */
const test = require('node:test');
const { beforeEach } = test;
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.OW_CONTEXT = process.env.OW_CONTEXT || 'off';

const reply = require('../../scripts/lib/reply');
const suggest = require('../../scripts/lib/reply/suggest');
const context = require('../../scripts/lib/reply/context');

beforeEach(function () {
  suggest.reset();
  process.env.OW_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-home-waker-'));
});

const NOW = new Date(2026, 10, 26, 14, 0, 0).getTime();
const HOUR = 3600000;
const SENT_WX = 'SENTINEL-WX-客户问周四能不能交付';
const SENT_WAKER = 'SENTINEL-WAKER-周四可以，明早发方案。';

function mkRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-waker-reply-'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'wechat.json'), JSON.stringify({
    me: { wxid: 'wxid_me', name: '我本人' },
    groups: [],
    todos: [],
    singles: [
      { id: 'wxid_s1', name: '陈总', lastMsgAt: Math.round((NOW - HOUR) / 1000), unread: 1, lastSummary: '', unreplied: true }
    ],
    mentions: []
  }));
  fs.writeFileSync(path.join(root, 'data', 'dingtalk-today.json'), JSON.stringify({ me: { names: [] }, conversations: [] }));
  const d = reply.collect({ root: root, now: NOW });
  reply.save(root, d);
  return { root: root, doc: d };
}
function fakeAi() {
  const calls = [];
  return {
    calls: calls,
    engines: () => ({ qodercli: null, dashscope: false, model: 'qwen-plus', any: false }),
    skillAllowed: () => null,
    parseJsonText: require('../../scripts/lib/ai').parseJsonText,
    ask: async (prompt, opts) => { calls.push({ prompt: prompt, opts: opts }); return { ok: true, engine: 'qodercli', text: '{}' }; }
  };
}
function fakeContext() {
  return {
    threadOf: () => ({ ok: true, channel: 'wechat', messages: [
      { t: NOW - 2 * HOUR, mine: false, name: '陈总', text: SENT_WX },
      { t: NOW - HOUR, mine: true, name: '', text: '我看一下' }
    ] }),
    render: context.render
  };
}
function fakeWaker(binding, o) {
  const opt = o || {};
  const calls = [];
  return {
    calls: calls,
    bindingFor: (convId) => (binding && convId === binding.chatId ? binding : null),
    draftFor: async function () {
      calls.push({ argc: arguments.length, d: arguments[0] });
      if (opt.fail) return { ok: false, code: opt.fail, note: 'Waker 不可用' };
      return { ok: true, text: SENT_WAKER, waker: { agentId: 'agent-1', name: '帮哥' }, ms: 12, sessionId: 'sess-1', fp: 'f' };
    }
  };
}
const BINDING = { chatId: 'wxid_s1', wakerAgentId: 'agent-1', wakerName: '帮哥', mode: 'draft', enabled: true };

test('绑定 Waker 后：走 Waker 拟稿，不调本机模型，结果带 waker 元数据', async function () {
  const { root, doc } = mkRoot();
  const target = doc.items.filter(x => x.convId === 'wxid_s1')[0];
  assert.ok(target, '夹具应产生单聊候选');
  const ai = fakeAi();
  const waker = fakeWaker(BINDING);
  const r = await suggest.suggest(root, target.id, { ai: ai, context: fakeContext(), waker: waker, now: () => NOW });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.text, SENT_WAKER);
  assert.strictEqual(r.engine, 'waker');
  assert.deepStrictEqual(r.waker, { agentId: 'agent-1', name: '帮哥' });
  assert.strictEqual(ai.calls.length, 0, '有绑定就不该再调 QoderCLI');
  assert.strictEqual(waker.calls.length, 1);
  assert.strictEqual(waker.calls[0].argc, 1, 'draftFor 只接收一个对象参数');
  assert.strictEqual(waker.calls[0].d.convId, 'wxid_s1');
  assert.strictEqual(waker.calls[0].d.kind, 'private');
  assert.strictEqual(waker.calls[0].d.msgs.length, 2);
  assert.strictEqual(waker.calls[0].d.maxChars, 200);

  const saved = reply.load(root).items.filter(x => x.id === target.id)[0];
  assert.strictEqual(saved.state.suggested, 'ready');
});

test('Waker 失败：回 waker_error 并落失败状态位，不回落本机/云端', async function () {
  const { root, doc } = mkRoot();
  const target = doc.items.filter(x => x.convId === 'wxid_s1')[0];
  const ai = fakeAi();
  const waker = fakeWaker(BINDING, { fail: 'waker_error' });
  const r = await suggest.suggest(root, target.id, { ai: ai, context: fakeContext(), waker: waker, now: () => NOW });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'waker_error');
  assert.strictEqual(ai.calls.length, 0);
  const saved = reply.load(root).items.filter(x => x.id === target.id)[0];
  assert.strictEqual(saved.state.suggested, 'failed');
  assert.strictEqual(saved.state.note, 'waker_error');
});

test('未绑定 + 无本机引擎：仍是 no_local_engine（不因 Waker 能力位误放行）', async function () {
  const { root, doc } = mkRoot();
  const target = doc.items.filter(x => x.convId === 'wxid_s1')[0];
  const r = await suggest.suggest(root, target.id, { ai: fakeAi(), context: fakeContext(), waker: fakeWaker(null), now: () => NOW });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'no_local_engine');
});
