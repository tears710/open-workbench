'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const autoMod = require('../../scripts/lib/waker/auto');
const storeMod = require('../../scripts/lib/waker/store');

const NOW = Date.UTC(2026, 10, 27, 3, 0, 0);

function mk(over) {
  const o = over || {};
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-wauto-'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'wechat.json'), JSON.stringify(o.snap || {}));
  const db = storeMod.open({ file: path.join(root, 'waker.db') });
  db.upsertBinding({
    chatId: o.chatId || 'wxid_cust', chatName: '张三', kind: o.kind || 'private',
    wakerAgentId: 'agent-1', wakerName: '帮哥', mode: 'auto',
    trigger: o.trigger || 'all', auto: true, cursorTs: o.cursorTs || 0, now: NOW
  });
  const drafts = new Map();
  const calls = { drafted: 0 };
  const order = [];
  const receipts = [];
  const waker = {
    meWxid: () => 'wxid_me',
    drafts: drafts,
    recordReceipt: (d) => {
      receipts.push(d); order.push('receipt');
      return { ok: true, existed: false, state: 'received', runId: 1 };
    },
    draftFor: async () => {
      calls.drafted += 1;
      order.push('draft');
      return o.draft || { ok: true, text: '周四可以，我明早把方案发您。', fp: 'fp1', sessionId: 's1' };
    }
  };
  const sent = [];
  const sender = {
    probe: () => (o.probe || { ready: true, enabled: true, note: '' }),
    send: async (d) => {
      sent.push(d);
      return o.sendResult || { ok: true, ms: 12 };
    }
  };
  const context = {
    wechatThread: () => (o.thread || { ok: true, messages: [{ t: NOW - 30000, mine: false, text: '这个怎么弄？' }] })
  };
  const cfg = { wakerAuto: Object.assign({ mode: 'auto', intervalMs: 120000, maxAgeSec: 600, maxPerHour: 20, maxPerDay: 200, cooldownSec: 30 }, o.cfg) };
  const svc = autoMod.create({
    root: root, store: db, waker: waker, sender: sender, context: context,
    cfg: () => cfg, now: () => NOW, setTimeout: () => ({ unref() {} }), clearTimeout: () => {},
    idle: typeof o.idle === 'function' ? o.idle : (() => (o.idleMs === undefined ? 600000 : o.idleMs)),
    front: typeof o.front === 'function' ? o.front : (() => (o.frontApp === undefined ? 'WeChat' : o.frontApp))
  });
  return { root: root, db: db, svc: svc, sender: sender, sent: sent, drafts: drafts, calls: calls, order: order, receipts: receipts };
}

test('总开关：mode=off 时 runNow 明确拒绝，状态如实反映', async () => {
  const { svc } = mk({ cfg: { mode: 'off' } });
  const r = await svc.runNow('page');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'disabled');
  assert.strictEqual(svc.state().enabled, false);
  assert.strictEqual(svc.state().running, false);
});

test('单聊未回：拟稿 → 披露 → 发送；账本只记哈希，草稿发送后删除', async () => {
  const { svc, db, sent, drafts, order } = mk();
  const r = await svc.runNow('page');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.result.scanned, 1);
  assert.strictEqual(r.result.drafted, 1);
  assert.strictEqual(r.result.sent, 1);
  assert.deepStrictEqual(order.slice(0, 2), ['receipt', 'draft'], '先落「已收到」再烧模型拟稿');
  assert.strictEqual(sent.length, 1);
  assert.ok(/AI\s*助手/.test(sent[0].text), '发送前补 AI 披露');
  assert.strictEqual(sent[0].confirm, true);
  assert.strictEqual(drafts.size, 0, '发送成功后删除内存草稿');
  const st = db.sentStats('wxid_cust', NOW - 3600000);
  assert.strictEqual(st.count, 1);
  assert.strictEqual(db.counts().sent, 1);
});

test('被冷却挡住的新消息：执行记录先落一行，不拟稿不发送', async () => {
  const { svc, db, receipts, calls } = mk();
  db.recordRun({ bindingId: 'wxid_cust', chatId: 'wxid_cust', wakerAgentId: 'agent-1', msgHash: 'prev', state: 'sent', at: NOW - 5000 });
  const r = await svc.runNow('page');
  assert.strictEqual(r.result.sent, 0);
  assert.strictEqual(r.result.skipped, 1);
  assert.strictEqual(r.result.received, 1, '先看到消息，再判断能不能回');
  assert.strictEqual(receipts.length, 1);
  assert.strictEqual(calls.drafted, 0, '冷却期不烧模型');
});

test('命中报价/承诺：转人工告警，绝不发送', async () => {
  const { svc, db, sent } = mk({ draft: { ok: true, text: '这个价格给您报 9.8 万，合同明天签。', fp: 'fp2' } });
  const r = await svc.runNow('page');
  assert.strictEqual(r.result.intercepted, 1);
  assert.strictEqual(r.result.sent, 0);
  assert.strictEqual(sent.length, 0);
  const alerts = db.listAlerts(10);
  assert.strictEqual(alerts.length, 1);
  assert.strictEqual(alerts[0].kind, 'intercepted');
  assert.ok(alerts[0].note.indexOf('quote') >= 0);
});

test('发送通道未就绪：不动手，留告警；同一会话同类告警合并', async () => {
  const { svc, db } = mk({ probe: { ready: false, enabled: false, note: '发送通道未开启（设置页或本页开关）' } });
  await svc.runNow('page');
  await svc.runNow('page');
  const alerts = db.listAlerts(10);
  assert.strictEqual(alerts.length, 1);
  assert.strictEqual(alerts[0].kind, 'send_not_ready');
  assert.ok(alerts[0].note.indexOf('未开启') >= 0);
});

test('限频：会话冷却 / 每小时上限 / 每日上限', async () => {
  const cool = mk();
  await cool.svc.runNow('page');
  const again = await cool.svc.runNow('page');
  assert.strictEqual(again.result.sent, 0);
  assert.strictEqual(again.result.skipped, 1);
  assert.strictEqual(cool.db.listAlerts(10).length, 0, '冷却不刷告警');

  const hourly = mk({ cfg: { maxPerHour: 2 } });
  for (let i = 0; i < 2; i++) {
    hourly.db.recordRun({ bindingId: 'wxid_cust', chatId: 'wxid_cust', wakerAgentId: 'agent-1', msgHash: 'h' + i, state: 'sent', at: NOW - 60000 });
  }
  const rh = await hourly.svc.runNow('page');
  assert.strictEqual(rh.result.sent, 0);
  assert.strictEqual(hourly.db.listAlerts(10)[0].kind, 'rate_limited');

  const daily = mk({ cfg: { maxPerDay: 1 } });
  daily.db.recordRun({ bindingId: 'other', chatId: 'other', wakerAgentId: 'a', msgHash: 'd1', state: 'sent', at: NOW - 60000 });
  const rd = await daily.svc.runNow('page');
  assert.strictEqual(rd.result.sent, 0);
  assert.strictEqual(daily.db.listAlerts(10)[0].kind, 'day_limit');
});

test('过期消息：不回旧消息，但推进游标避免每轮重看', async () => {
  const oldSec = Math.floor(NOW / 1000) - 1200;
  const { svc, db } = mk({ thread: { ok: true, messages: [{ t: oldSec * 1000, mine: false, text: '早前的消息' }] } });
  const r = await svc.runNow('page');
  assert.strictEqual(r.result.sent, 0);
  assert.strictEqual(r.result.skipped, 1);
  assert.strictEqual(db.getBinding('wxid_cust').cursorTs, oldSec);
});

test('群聊 @我：快照无新 @ 不触发；mine_last 同样跳过', async () => {
  const g = mk({ kind: 'group', trigger: 'at', chatId: 'g1@chatroom' });
  const r = await g.svc.runNow('page');
  assert.strictEqual(r.result.triggered, 0);
  assert.strictEqual(r.result.sent, 0);

  const mine = mk({ thread: { ok: true, messages: [{ t: NOW - 30000, mine: true, text: '我最后说的' }] } });
  const rm = await mine.svc.runNow('page');
  assert.strictEqual(rm.result.sent, 0);
  assert.strictEqual(rm.result.skipped, 1);
});

test('发送失败：记录失败码 + 告警，不删草稿', async () => {
  const { svc, db, drafts } = mk({ sendResult: { ok: false, code: 'permission_denied', note: 'not allowed to send keystrokes' } });
  drafts.set('wxid_cust|fp1', { text: 'x', fp: 'fp1' });
  const r = await svc.runNow('page');
  assert.strictEqual(r.result.errors, 1);
  const run = db.listRuns(1)[0];
  assert.strictEqual(run.state, 'send_failed');
  assert.strictEqual(run.errorCode, 'permission_denied');
  assert.strictEqual(db.listAlerts(10)[0].kind, 'send_failed');
  assert.strictEqual(drafts.size, 1, '失败保留草稿供人工处理');
});

test('空闲拦门：人在打字时先拟稿不发，游标不动、不告警；空闲后补发成功', async () => {
  const idle = { ms: 3000 };
  const { svc, db, sent, calls } = mk({ idle: () => idle.ms });
  const r1 = await svc.run('timer');
  assert.strictEqual(r1.ok, true);
  assert.strictEqual(r1.result.drafted, 1, '忙的时候也可以拟稿（不抢焦点）');
  assert.strictEqual(r1.result.sent, 0);
  assert.strictEqual(r1.result.idleSkipped, 1);
  assert.ok(r1.result.retryInMs > 0 && r1.result.retryInMs <= 120000, '给出更早的重试时间');
  assert.strictEqual(calls.drafted, 1);
  assert.strictEqual(sent.length, 0, '不抢焦点');
  assert.strictEqual(db.listAlerts(10).length, 0, '等空闲不刷告警');
  assert.strictEqual(db.getBinding('wxid_cust').cursorTs, 0, '没发出去就不推进游标');
  const pending = db.listRuns(1)[0];
  assert.strictEqual(pending.state, 'draft');
  assert.ok(db.listRunEvents(pending.id).some(e => e.action === 'wait_idle'), '审计里写明在等空闲');

  idle.ms = 60000;
  const r2 = await svc.run('timer');
  assert.strictEqual(r2.result.sent, 1);
  assert.strictEqual(r2.result.idleSkipped, 0);
  assert.strictEqual(db.listRuns(1)[0].state, 'sent', '发送成功后同一行状态更新');
  assert.strictEqual(db.getBinding('wxid_cust').cursorTs, Math.floor((NOW - 30000) / 1000), '发送成功才推进游标');
});

test('人在别的应用里忙：不拦，拟完直接发（HID 空闲只说明人在动键鼠，分不清在哪儿打字）', async () => {
  const { svc, sent } = mk({ idleMs: 200, frontApp: 'Qoder' });
  const r = await svc.run('timer');
  assert.strictEqual(r.result.drafted, 1);
  assert.strictEqual(r.result.sent, 1);
  assert.strictEqual(r.result.idleSkipped, 0);
  assert.strictEqual(sent.length, 1);
});

test('正在微信里打字：让路有上限，超过 idleMaxWaitSec 直接发，不把草稿拖到过期', async () => {
  const { svc, db, sent } = mk({ idleMs: 200, cfg: { idleMaxWaitSec: 0 } });
  const r = await svc.run('timer');
  assert.strictEqual(r.result.drafted, 1);
  assert.strictEqual(r.result.sent, 1);
  assert.strictEqual(r.result.idleSkipped, 0);
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(db.listRuns(1)[0].state, 'sent');
});

test('空闲拦门：page 手动触发不拦（本人刚点的按钮）', async () => {
  const { svc, sent } = mk({ idleMs: 500 });
  const r = await svc.runNow('page');
  assert.strictEqual(r.result.sent, 1);
  assert.strictEqual(sent.length, 1);
});

test('空闲拦门：拟稿后用户开始打字，发送前放弃且保留草稿等空闲', async () => {
  const seq = [800, 60000];
  const { svc, db, sent, calls } = mk({ idle: () => (seq.length ? seq.shift() : 60000) });
  const r = await svc.run('timer');
  assert.strictEqual(r.result.drafted, 1);
  assert.strictEqual(r.result.sent, 0);
  assert.strictEqual(r.result.idleSkipped, 1);
  assert.strictEqual(calls.drafted, 1);
  assert.strictEqual(sent.length, 0, '不抢焦点');
  assert.strictEqual(db.listAlerts(10).length, 0);
  assert.strictEqual(db.listRuns(10).length, 1, '留一条待发送的审计行');
  assert.strictEqual(db.listRuns(10)[0].state, 'draft');

  const r2 = await svc.run('timer');
  assert.strictEqual(r2.result.sent, 1, '空闲后补发');
  assert.strictEqual(db.getBinding('wxid_cust').cursorTs, Math.floor((NOW - 30000) / 1000));
});
