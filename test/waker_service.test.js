'use strict';
/* Waker 微信接入服务：会话清单 / 绑定校验 / 手工试拟草稿 / 不落草稿正文 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const wakerMod = require('../scripts/lib/waker');
const storeMod = require('../scripts/lib/waker/store');

const NOW = new Date(2026, 10, 26, 14, 0, 0).getTime();
const SENT = 'SENTINEL-WAKER-客户问能不能周四交付';

function mkRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-waker-'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'wechat.json'), JSON.stringify({
    version: 1,
    updatedAt: new Date(NOW).toISOString(),
    me: { wxid: 'wxid_me', name: '我本人' },
    groups: [
      { id: 'g1@chatroom', name: '客户项目群', memberCount: 12, custKeys: ['C1'], lastMsgAt: Math.round(NOW / 1000) - 300, unread: 2, msg: { d30: 88 } },
      { id: 'g2@chatroom', name: '同事闲聊群', memberCount: 5, custKeys: [], lastMsgAt: Math.round(NOW / 1000) - 900, unread: 0, msg: { d30: 3 } }
    ],
    singles: [
      { id: 'wxid_cust', name: '陈总', lastMsgAt: Math.round(NOW / 1000) - 60, unread: 1, msg: { d30: 20 } }
    ],
    groups_: []
  }));
  return root;
}
function fakeClient(o) {
  const opt = o || {};
  const calls = [];
  return {
    calls: calls,
    installed: true,
    bin: '/opt/qoderwake',
    status: async () => ({ installed: true, running: true, reachable: true, version: '1.0', agents: 2, sessions: 0, error: '' }),
    listWakers: async () => [
      { id: 'agent-1', agentId: 'agent-1', name: '帮哥', executionLocation: 'local', onlineStatus: 'online' },
      { id: 'agent-2', agentId: 'agent-2', name: '小助', executionLocation: 'remote', onlineStatus: 'offline' }
    ],
    ask: async (d) => {
      calls.push(d);
      if (opt.fail) throw Object.assign(new Error(opt.fail), { code: 'waker_error' });
      return { text: 'SENTINEL-WAKER-周四可以，我明早把方案发您。', sessionId: 'sess-1', sequence: 9 };
    }
  };
}
function fakeContext(messages) {
  return { wechatThread: () => ({ ok: true, channel: 'wechat', messages: messages }) };
}
const MSGS = [
  { t: NOW - 600000, mine: false, name: '陈总', text: SENT },
  { t: NOW - 300000, mine: true, name: '', text: '我看一下' }
];
function mkSvc(over) {
  const o = over || {};
  const root = o.root || mkRoot();
  const storeFile = o.storeFile || path.join(root, 'waker.db');
  const db = storeMod.open({ file: storeFile });
  const client = o.client || fakeClient();
  const svc = wakerMod.create({
    root: root,
    client: client,
    store: db,
    context: fakeContext(o.messages || MSGS),
    now: () => NOW,
    log: o.log || null
  });
  return { svc: svc, db: db, client: client, root: root, storeFile: storeFile };
}
function call(svc, m, p, body, search) {
  return new Promise((resolve) => {
    let out = null;
    const u = { pathname: p, searchParams: new URLSearchParams(search || {}) };
    const send = (code, obj) => { out = { code: code, obj: obj }; };
    Promise.resolve(svc.handle({ m: m, url: p, u: u, body: body || {}, send: send })).then((handled) => {
      resolve({ handled: handled, code: out && out.code, obj: out && out.obj });
    });
  });
}

test('状态与会话清单：群聊 + 单聊都在，未绑定可绑', async function () {
  const { svc } = mkSvc();
  const st = await call(svc, 'GET', '/waker/status');
  assert.strictEqual(st.handled, true);
  assert.strictEqual(st.obj.ok, true);
  assert.strictEqual(st.obj.available, true);
  assert.strictEqual(st.obj.counts.bindings, 0);

  const conv = await call(svc, 'GET', '/waker/conversations');
  assert.strictEqual(conv.obj.available, true);
  assert.deepStrictEqual(conv.obj.items.map(x => x.convId).sort(), ['g1@chatroom', 'g2@chatroom', 'wxid_cust']);
  assert.strictEqual(conv.obj.items.filter(x => x.kind === 'private').length, 1);
  assert.ok(conv.obj.items.every(x => x.waker === null));

  const only = await call(svc, 'GET', '/waker/conversations', {}, { kind: 'private' });
  assert.deepStrictEqual(only.obj.items.map(x => x.convId), ['wxid_cust']);
});

test('绑定：未知 Waker / 未知会话拒绝；合法绑定后清单带 waker', async function () {
  const { svc } = mkSvc();
  const badW = await call(svc, 'POST', '/waker/bindings', { convId: 'wxid_cust', wakerAgentId: 'nope' });
  assert.strictEqual(badW.code, 400);
  assert.strictEqual(badW.obj.code, 'waker_not_found');

  const badC = await call(svc, 'POST', '/waker/bindings', { convId: 'wxid_ghost', wakerAgentId: 'agent-1' });
  assert.strictEqual(badC.obj.code, 'conv_unknown');

  const badM = await call(svc, 'POST', '/waker/bindings', { convId: 'wxid_cust', wakerAgentId: 'agent-1', mode: 'auto' });
  assert.strictEqual(badM.obj.code, 'mode_unsupported');

  const okB = await call(svc, 'POST', '/waker/bindings', { convId: 'wxid_cust', wakerAgentId: 'agent-1' });
  assert.strictEqual(okB.code, 200);
  assert.strictEqual(okB.obj.binding.wakerName, '帮哥');
  assert.strictEqual(okB.obj.binding.kind, 'private');
  assert.strictEqual(okB.obj.binding.mode, 'draft');
  assert.ok(okB.obj.binding.cursorTs > 0);

  const conv = await call(svc, 'GET', '/waker/conversations');
  const row = conv.obj.items.filter(x => x.convId === 'wxid_cust')[0];
  assert.ok(row);
  assert.strictEqual(row.waker.wakerAgentId, 'agent-1');
});

test('手工试拟：走绑定的 Waker，返回纯文本；同一条消息命中内存缓存', async function () {
  const { svc, client } = mkSvc();
  await call(svc, 'POST', '/waker/bindings', { convId: 'wxid_cust', wakerAgentId: 'agent-1' });

  const r = await call(svc, 'POST', '/waker/drafts', { convId: 'wxid_cust' });
  assert.strictEqual(r.code, 200);
  assert.strictEqual(r.obj.text, 'SENTINEL-WAKER-周四可以，我明早把方案发您。');
  assert.strictEqual(r.obj.waker.name, '帮哥');
  assert.strictEqual(client.calls.length, 1);
  const prompt = client.calls[0].message;
  assert.ok(prompt.indexOf('单聊') >= 0, '提示词说明会话类型');
  assert.ok(prompt.indexOf('陈总：' + SENT) >= 0, '提示词带最近会话正文');
  assert.ok(prompt.indexOf('不承诺') >= 0, '提示词含对外口径约束');

  const r2 = await call(svc, 'POST', '/waker/drafts', { convId: 'wxid_cust' });
  assert.strictEqual(r2.obj.cached, true);
  assert.strictEqual(client.calls.length, 1, '同一对话不重复调 Waker');

  const r3 = await call(svc, 'POST', '/waker/drafts', { convId: 'wxid_cust', again: true });
  assert.strictEqual(r3.obj.cached, false);
  assert.strictEqual(client.calls.length, 2);
});

test('未绑定 / 停用 / Waker 失败：给出明确失败码', async function () {
  const s1 = mkSvc();
  const r1 = await call(s1.svc, 'POST', '/waker/drafts', { convId: 'wxid_cust' });
  assert.strictEqual(r1.obj.code, 'not_bound');

  await call(s1.svc, 'POST', '/waker/bindings', { convId: 'wxid_cust', wakerAgentId: 'agent-1' });
  await call(s1.svc, 'POST', '/waker/bindings/toggle', { convId: 'wxid_cust', enabled: false });
  const r2 = await call(s1.svc, 'POST', '/waker/drafts', { convId: 'wxid_cust' });
  assert.strictEqual(r2.obj.code, 'disabled');

  await call(s1.svc, 'POST', '/waker/bindings/toggle', { convId: 'wxid_cust', enabled: true });
  const s2 = mkSvc({ client: fakeClient({ fail: 'waker 超时' }) });
  await call(s2.svc, 'POST', '/waker/bindings', { convId: 'wxid_cust', wakerAgentId: 'agent-1' });
  const r3 = await call(s2.svc, 'POST', '/waker/drafts', { convId: 'wxid_cust' });
  assert.strictEqual(r3.obj.code, 'waker_error');
  assert.strictEqual(s2.db.counts().errors, 1, '失败计入运行元数据');
});

test('解绑与运行记录；草稿正文不写进绑定库', async function () {
  const { svc, db, storeFile } = mkSvc();
  await call(svc, 'POST', '/waker/bindings', { convId: 'g1@chatroom', wakerAgentId: 'agent-1' });
  await call(svc, 'POST', '/waker/drafts', { convId: 'g1@chatroom' });

  const runs = await call(svc, 'GET', '/waker/runs');
  assert.strictEqual(runs.obj.items.length, 1);
  assert.strictEqual(runs.obj.items[0].state, 'draft');
  assert.ok(runs.obj.items[0].chatHash.length >= 8);

  const raw = [storeFile, storeFile + '-wal', storeFile + '-shm']
    .filter(fp => fs.existsSync(fp)).map(fp => fs.readFileSync(fp)).reduce((a, b) => Buffer.concat([a, b]), Buffer.alloc(0));
  assert.strictEqual(raw.includes(Buffer.from('SENTINEL-WAKER-周四可以')), false, 'Waker 草稿正文不得落库');
  assert.strictEqual(raw.includes(Buffer.from(SENT)), false, '会话正文不得落库');

  const rm = await call(svc, 'POST', '/waker/bindings/remove', { convId: 'g1@chatroom' });
  assert.strictEqual(rm.code, 200);
  assert.strictEqual(db.getBinding('g1@chatroom'), null);
});

test('非 /waker 路由不接管', async function () {
  const { svc } = mkSvc();
  const r = await call(svc, 'GET', '/reply/candidates');
  assert.strictEqual(r.handled, false);
});
