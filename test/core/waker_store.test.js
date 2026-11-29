'use strict';
/* Waker 绑定库：会话 ↔ Waker 绑定、游标/会话续接、问答复元数据去重
 * 口径：绑定库只存元数据与消息哈希；Waker 变更清空会话与序号，游标保留。 */
const test = require('node:test');
const assert = require('node:assert');

const storeMod = require('../../scripts/lib/waker/store');

function fresh() { return storeMod.open({ file: ':memory:' }); }

test('绑定：新增 → 读取 → 改绑同一 Waker 保留会话与序号', function () {
  const db = fresh();
  const b = db.upsertBinding({
    chatId: 'wxid_a', chatName: '客户单聊', kind: 'private',
    wakerAgentId: 'w1', wakerName: '帮哥', mode: 'draft', trigger: 'at',
    cursorTs: 1000, now: 1000
  });
  assert.strictEqual(b.chatId, 'wxid_a');
  assert.strictEqual(b.enabled, true);
  assert.strictEqual(b.mode, 'draft');
  assert.strictEqual(b.cursorTs, 1000);

  db.markSeen('wxid_a', { sessionId: 's1', lastSequence: 7, cursorTs: 1100, lastRunAt: 1200 });
  const again = db.upsertBinding({
    chatId: 'wxid_a', chatName: '客户单聊（改名）', kind: 'private',
    wakerAgentId: 'w1', wakerName: '帮哥', cursorTs: 1300, now: 1300
  });
  assert.strictEqual(again.chatName, '客户单聊（改名）');
  assert.strictEqual(again.sessionId, 's1', '同一 Waker 续接会话');
  assert.strictEqual(again.lastSequence, 7);
  assert.strictEqual(again.cursorTs, 1100, '改绑不动游标（游标只由 markSeen 推进）');
});

test('绑定：换 Waker 清空会话与序号，游标保留', function () {
  const db = fresh();
  db.upsertBinding({ chatId: 'g1@chatroom', chatName: '客户群', kind: 'group', wakerAgentId: 'w1', wakerName: 'A', cursorTs: 500, now: 500 });
  db.markSeen('g1@chatroom', { sessionId: 's1', lastSequence: 12, cursorTs: 900 });
  const b = db.upsertBinding({ chatId: 'g1@chatroom', chatName: '客户群', kind: 'group', wakerAgentId: 'w2', wakerName: 'B', now: 1000 });
  assert.strictEqual(b.wakerAgentId, 'w2');
  assert.strictEqual(b.sessionId, '', '换 Waker 不沿用对方会话');
  assert.strictEqual(b.lastSequence, 0);
  assert.strictEqual(b.cursorTs, 900);
});

test('启停与删除', function () {
  const db = fresh();
  db.upsertBinding({ chatId: 'wxid_x', chatName: 'X', kind: 'private', wakerAgentId: 'w1', wakerName: 'A', now: 1 });
  assert.strictEqual(db.setEnabled('wxid_x', false).enabled, false);
  assert.strictEqual(db.listBindings({ enabledOnly: true }).length, 0);
  assert.strictEqual(db.listBindings().length, 1);
  db.deleteBinding('wxid_x');
  assert.strictEqual(db.getBinding('wxid_x'), null);
});

test('回复明细：同消息哈希只留一行，失败可被成功后覆盖且保留内容', function () {
  const db = fresh();
  db.upsertBinding({ chatId: 'wxid_y', chatName: 'Y', kind: 'private', wakerAgentId: 'w1', wakerName: 'A', now: 1 });
  db.recordRun({
    bindingId: 'wxid_y', chatId: 'wxid_y', chatName: 'Y', kind: 'private', wakerAgentId: 'w1', msgHash: 'h1',
    state: 'error', errorCode: 'timeout', latencyMs: 900, origin: 'auto', trigger: 'all',
    inboundText: '客户问：周四能交付吗？', context: [{ t: 1, mine: false, name: '客户', text: '客户问：周四能交付吗？' }], at: 10
  });
  assert.strictEqual(db.counts().errors, 1);
  db.recordRun({
    bindingId: 'wxid_y', chatId: 'wxid_y', wakerAgentId: 'w1', msgHash: 'h1', state: 'draft',
    latencyMs: 400, sessionId: 's1', origin: 'auto', trigger: 'all',
    draftText: 'AI 原稿', finalText: 'AI 原稿（带披露）', at: 20
  });
  const c = db.counts();
  assert.strictEqual(c.errors, 0, '同一消息重试成功后覆盖失败行');
  assert.strictEqual(c.drafts, 1);
  assert.strictEqual(db.hasDraft('wxid_y', 'h1'), true);
  assert.strictEqual(db.hasDraft('wxid_y', 'h2'), false);
  const runs = db.listRuns(10);
  assert.strictEqual(runs.length, 1);
  assert.strictEqual(runs[0].state, 'draft');
  assert.strictEqual(runs[0].inboundText, '客户问：周四能交付吗？', '问题正文用于审计');
  assert.strictEqual(runs[0].draftText, 'AI 原稿');
  assert.strictEqual(runs[0].finalText, 'AI 原稿（带披露）');
  assert.strictEqual(runs[0].context.length, 1);
  assert.ok(!/h1/.test(JSON.stringify(runs)), '运行记录不回传消息哈希');

  const ev = db.addRunEvent({ runId: runs[0].id, action: 'drafted', actor: 'auto', note: '拟稿', at: 21 });
  assert.ok(ev.id);
  assert.strictEqual(db.listRunEvents(runs[0].id)[0].action, 'drafted');
  const upd = db.updateRun(runs[0].id, { state: 'blocked', resolution: 'confirmed_failed', resolutionNote: '人工确认' });
  assert.strictEqual(upd.state, 'blocked');
  assert.strictEqual(upd.resolution, 'confirmed_failed');
  assert.strictEqual(upd.inboundText, '客户问：周四能交付吗？', '改状态不动正文');
});

test('回复明细：UPSERT 返回被覆盖那一行的 id（不给事件挂错行），列表按更新时间排序', function () {
  const db = fresh();
  db.upsertBinding({ chatId: 'wxid_z', chatName: 'Z', kind: 'private', wakerAgentId: 'w1', wakerName: 'A', now: 1 });
  const first = db.recordRun({
    bindingId: 'wxid_z', chatId: 'wxid_z', wakerAgentId: 'w1', msgHash: 'h0', state: 'sent', origin: 'auto', at: 10
  });
  assert.ok(first > 0);
  const older = db.recordRun({
    bindingId: 'wxid_z', chatId: 'wxid_z', wakerAgentId: 'w1', msgHash: 'h1', state: 'draft', origin: 'auto', at: 20
  });
  const again = db.recordRun({
    bindingId: 'wxid_z', chatId: 'wxid_z', wakerAgentId: 'w1', msgHash: 'h1', state: 'sent', origin: 'auto', at: 30
  });
  assert.strictEqual(again, older, '同一条消息重试返回同一行，不拿旧连接上的 lastInsertRowid');
  assert.notStrictEqual(again, first);

  db.addRunEvent({ runId: again, action: 'auto_send', actor: 'auto', note: '自动发送成功', at: 31 });
  assert.strictEqual(db.listRunEvents(again)[0].action, 'auto_send');
  assert.strictEqual(db.listRunEvents(first).length, 0, '事件不挂到别的消息行上');

  const runs = db.listRuns(10);
  assert.strictEqual(runs[0].id, again, '刚更新的行排最前，审计列表看得到状态变化');
});
