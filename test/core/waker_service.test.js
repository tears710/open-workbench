'use strict';
/* Waker 微信接入服务：会话清单 / 绑定校验 / 手工试拟草稿 / 回复明细审计与人工动作 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const wakerMod = require('../../scripts/lib/waker');
const storeMod = require('../../scripts/lib/waker/store');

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
    sender: o.sender,
    context: fakeContext(o.messages || MSGS),
    now: () => NOW,
    cfgFn: o.cfgFn || (() => ({ wechat: { send: { enabled: false } } })),
    log: o.log || null
  });
  return { svc: svc, db: db, client: client, root: root, storeFile: storeFile };
}
function fakeSender() {
  const sent = [];
  return {
    sent: sent,
    probe: () => ({ ready: true, enabled: true, supported: true, note: '' }),
    applyDisclosure: (text) => ({ text: String(text || '') + '\n\n（本消息由 AI 助手生成）', added: true }),
    send: async (d) => { sent.push(d); return { ok: true, ms: 7, chars: String(d.text || '').length }; }
  };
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

  /* 绑定模式：draft 只出草稿，auto 表示该会话允许接管自动回复（仍受全局 worker 与发送通道约束） */
  const autoB = await call(svc, 'POST', '/waker/bindings', { convId: 'wxid_cust', wakerAgentId: 'agent-1', mode: 'auto' });
  assert.strictEqual(autoB.code, 200);
  assert.strictEqual(autoB.obj.binding.mode, 'auto');
  const onA = await call(svc, 'POST', '/waker/bindings/auto', { convId: 'wxid_cust', auto: true });
  assert.strictEqual(onA.code, 200);
  assert.strictEqual(onA.obj.binding.auto, true);
  assert.strictEqual(onA.obj.send.enabled, false, '发送通道默认关闭');
  await call(svc, 'POST', '/waker/bindings/auto', { convId: 'wxid_cust', auto: false });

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

test('收到消息立刻落「拟稿中」：模型没返回前执行记录已可见，且走 config.waker 的快模型', async function () {
  let release;
  const gate = new Promise((r) => { release = r; });
  const base = fakeClient();
  const seen = [];
  const client = Object.assign({}, base, {
    ask: async (d) => {
      seen.push(d);
      await gate;
      return { text: 'SENTINEL-WAKER-周四可以，我明早把方案发您。', sessionId: 'sess-1', sequence: 9 };
    }
  });
  const { svc, db } = mkSvc({
    client: client,
    cfgFn: () => ({ wechat: { send: { enabled: false } }, waker: { model: 'fast', reasoningEffort: 'low', timeoutSeconds: 90 } })
  });
  await call(svc, 'POST', '/waker/bindings', { convId: 'wxid_cust', wakerAgentId: 'agent-1' });
  const pending = call(svc, 'POST', '/waker/drafts', { convId: 'wxid_cust' });

  let runs = [];
  for (let i = 0; i < 50 && !runs.length; i++) {
    await new Promise(r => setTimeout(r, 5));
    runs = db.listRuns(10, { chatId: 'wxid_cust' });
  }
  assert.strictEqual(runs.length, 1, '消息一进来就该有一条执行记录，不用等拟稿结束');
  assert.strictEqual(runs[0].state, 'drafting', '模型返回前状态是拟稿中');
  const events = db.listRunEvents(runs[0].id, 10);
  assert.ok(events.some(e => e.action === 'received'), '有「已收到消息」事件');

  release();
  const done = await pending;
  assert.strictEqual(done.obj.text.indexOf('SENTINEL-WAKER-周四可以'), 0);
  const after = db.listRuns(10, { chatId: 'wxid_cust' })[0];
  assert.strictEqual(after.id, runs[0].id, '同一消息覆盖同一行，不新增');
  assert.strictEqual(after.state, 'draft');
  assert.strictEqual(seen[0].model, 'fast', '拟稿走 config.waker.model');
  assert.strictEqual(seen[0].reasoningEffort, 'low');
  assert.strictEqual(seen[0].timeoutSeconds, 90, '拟稿超时按 config.waker.timeoutSeconds');
});

test('收到即记录：recordReceipt 先落「已收到」，拟稿推进同一行且不重复「已收到」', async function () {
  const msgs = [{ t: NOW - 600000, mine: false, name: '陈总', text: SENT }];
  const { svc, db } = mkSvc({ messages: msgs });
  await call(svc, 'POST', '/waker/bindings', { convId: 'wxid_cust', wakerAgentId: 'agent-1' });

  const rc = svc.recordReceipt({ convId: 'wxid_cust', convName: '陈总', kind: 'private', msgs: msgs });
  assert.strictEqual(rc.ok, true);
  assert.strictEqual(rc.existed, false);
  const row = db.listRuns(10, { chatId: 'wxid_cust' })[0];
  assert.strictEqual(row.state, 'received', '模型还没开始就有一行记录');
  assert.ok(db.listRunEvents(row.id, 10).some(e => e.action === 'received'));

  const dup = svc.recordReceipt({ convId: 'wxid_cust', convName: '陈总', kind: 'private', msgs: msgs });
  assert.strictEqual(dup.existed, true, '同一条消息不重复落行');
  assert.strictEqual(db.listRuns(10, { chatId: 'wxid_cust' }).length, 1);

  await call(svc, 'POST', '/waker/drafts', { convId: 'wxid_cust' });
  const after = db.listRuns(10, { chatId: 'wxid_cust' });
  assert.strictEqual(after.length, 1);
  assert.strictEqual(after[0].id, rc.runId, '拟稿推进同一行');
  assert.strictEqual(after[0].state, 'draft');
  assert.strictEqual(db.listRunEvents(after[0].id, 10).filter(e => e.action === 'received').length, 1, '「已收到」事件不重复');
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

test('解绑与回复明细：问答正文按审计口径落本机库，接口不回传哈希', async function () {
  const { svc, db, storeFile } = mkSvc();
  await call(svc, 'POST', '/waker/bindings', { convId: 'g1@chatroom', wakerAgentId: 'agent-1' });
  await call(svc, 'POST', '/waker/drafts', { convId: 'g1@chatroom' });

  const runs = await call(svc, 'GET', '/waker/runs');
  assert.strictEqual(runs.obj.items.length, 1);
  const one = runs.obj.items[0];
  assert.strictEqual(one.state, 'draft');
  assert.ok(one.chatHash.length >= 8);
  assert.strictEqual(one.question, SENT, '明细带对方最后一条问题');
  assert.ok(one.reply.indexOf('SENTINEL-WAKER-周四可以') >= 0, '明细带 AI 原稿');
  assert.strictEqual(one.context.length, MSGS.length, '明细带最近上下文');
  assert.ok(!('msgHash' in one), '接口不回传消息哈希');

  const raw = [storeFile, storeFile + '-wal', storeFile + '-shm']
    .filter(fp => fs.existsSync(fp)).map(fp => fs.readFileSync(fp)).reduce((a, b) => Buffer.concat([a, b]), Buffer.alloc(0));
  assert.strictEqual(raw.includes(Buffer.from('SENTINEL-WAKER-周四可以')), true, '审计明细在本机库保留 AI 原稿');
  assert.strictEqual(raw.includes(Buffer.from(SENT)), true, '审计明细在本机库保留问题上下文');

  const detail = await call(svc, 'GET', '/waker/runs/detail', {}, { id: String(one.id) });
  assert.strictEqual(detail.obj.run.id, one.id);
  assert.ok(detail.obj.events.some(e => e.action === 'drafted'));

  const rm = await call(svc, 'POST', '/waker/bindings/remove', { convId: 'g1@chatroom' });
  assert.strictEqual(rm.code, 200);
  assert.strictEqual(db.getBinding('g1@chatroom'), null);
  assert.strictEqual(db.getRun(one.id).id, one.id, '解绑不清审计明细');
});

test('明细动作：放行 / 重发 / 拦截 / 人工处理 / 对账；口径命中不发送', async function () {
  const sender = fakeSender();
  const { svc, db } = mkSvc({ sender: sender });
  await call(svc, 'POST', '/waker/bindings', { convId: 'wxid_cust', wakerAgentId: 'agent-1' });
  await call(svc, 'POST', '/waker/drafts', { convId: 'wxid_cust' });
  const first = (await call(svc, 'GET', '/waker/runs')).obj.items[0];

  const noConfirm = await call(svc, 'POST', '/waker/runs/send', { id: first.id });
  assert.strictEqual(noConfirm.code, 428);

  db.markSeen('wxid_cust', { cursorTs: 0 });
  const send = await call(svc, 'POST', '/waker/runs/send', { id: first.id, confirm: true, text: '周四可以，我明早发您。' });
  assert.strictEqual(send.code, 200);
  assert.strictEqual(send.obj.run.state, 'sent');
  assert.strictEqual(send.obj.run.origin, 'manual');
  assert.ok(send.obj.run.finalText.indexOf('AI 助手') >= 0, '实际发送含 AI 披露');
  assert.strictEqual(sender.sent.length, 1);
  assert.strictEqual(sender.sent[0].confirm, true);
  assert.strictEqual(db.getBinding('wxid_cust').cursorTs, Math.floor((NOW - 300000) / 1000), '人工放行后推进游标：自动接管不会再把同一条消息回一遍');

  const again = await call(svc, 'POST', '/waker/runs/send', { id: first.id, confirm: true });
  assert.strictEqual(again.obj.code, 'already_sent');

  const resend = await call(svc, 'POST', '/waker/runs/resend', { id: first.id, confirm: true, key: 'k1' });
  assert.strictEqual(resend.code, 200);
  assert.notStrictEqual(resend.obj.run.id, first.id);
  assert.strictEqual(resend.obj.run.resendOf, first.id);
  assert.strictEqual(resend.obj.run.state, 'sent');
  assert.strictEqual(sender.sent.length, 2);
  const dup = await call(svc, 'POST', '/waker/runs/resend', { id: first.id, confirm: true, key: 'k1' });
  assert.strictEqual(dup.obj.duplicate, true);
  assert.strictEqual(sender.sent.length, 2, '同 key 重发幂等');

  const hit = await call(svc, 'POST', '/waker/runs/resend', { id: first.id, confirm: true, key: 'k2', text: '这个价格给您报 9.8 万' });
  assert.strictEqual(hit.code, 400);
  assert.strictEqual(hit.obj.code, 'policy_intercept');
  assert.strictEqual(sender.sent.length, 2, '口径命中不触达微信');
  assert.strictEqual(hit.obj.run.state, 'intercepted', '重发记录按拦截落状态');
  assert.strictEqual(db.getRun(first.id).state, 'sent', '原记录不受重发失败影响');

  /* 重新拟稿覆盖为待处理，再验证拦截/人工处理/对账 */
  await call(svc, 'POST', '/waker/drafts', { convId: 'wxid_cust', again: true });
  db.markSeen('wxid_cust', { cursorTs: 0 });
  const blocked = await call(svc, 'POST', '/waker/runs/block', { id: first.id, note: '本人不确认' });
  assert.strictEqual(blocked.obj.run.state, 'blocked');
  assert.strictEqual(db.getBinding('wxid_cust').cursorTs, Math.floor((NOW - 300000) / 1000), '人工拦截也推进游标');
  const handled = await call(svc, 'POST', '/waker/runs/handled', { id: first.id, note: '已在微信回复' });
  assert.strictEqual(handled.obj.run.state, 'manual_handled');

  const resolved = await call(svc, 'POST', '/waker/runs/resolve', { id: first.id, resolution: 'confirmed_sent', note: '对账确认' });
  assert.strictEqual(resolved.obj.run.resolution, 'confirmed_sent');
  assert.strictEqual(resolved.obj.run.resolvedBy, '本人');

  const filtered = await call(svc, 'GET', '/waker/runs', {}, { view: 'manual' });
  assert.ok(filtered.obj.items.some(x => x.id === first.id));
  const detail = await call(svc, 'GET', '/waker/runs/detail', {}, { id: String(first.id) });
  const actions = detail.obj.events.map(e => e.action);
  assert.ok(actions.indexOf('manual_send') >= 0);
  assert.ok(actions.indexOf('blocked') >= 0);
  assert.ok(actions.indexOf('resolved') >= 0);
});

test('非 /waker 路由不接管', async function () {
  const { svc } = mkSvc();
  const r = await call(svc, 'GET', '/reply/candidates');
  assert.strictEqual(r.handled, false);
});
