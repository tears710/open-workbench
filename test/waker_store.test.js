'use strict';
/* Waker 绑定库：会话 ↔ Waker 绑定、游标/会话续接、问答复元数据去重
 * 口径：绑定库只存元数据与消息哈希；Waker 变更清空会话与序号，游标保留。 */
const test = require('node:test');
const assert = require('node:assert');

const storeMod = require('../scripts/lib/waker/store');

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

test('问答复元数据：同消息哈希只留一行，失败不写正文', function () {
  const db = fresh();
  db.upsertBinding({ chatId: 'wxid_y', chatName: 'Y', kind: 'private', wakerAgentId: 'w1', wakerName: 'A', now: 1 });
  db.recordRun({ bindingId: 'wxid_y', chatId: 'wxid_y', wakerAgentId: 'w1', msgHash: 'h1', state: 'error', errorCode: 'timeout', latencyMs: 900, at: 10 });
  assert.strictEqual(db.counts().errors, 1);
  db.recordRun({ bindingId: 'wxid_y', chatId: 'wxid_y', wakerAgentId: 'w1', msgHash: 'h1', state: 'draft', latencyMs: 400, sessionId: 's1', at: 20 });
  const c = db.counts();
  assert.strictEqual(c.errors, 0, '同一消息重试成功后覆盖失败行');
  assert.strictEqual(c.drafts, 1);
  assert.strictEqual(db.hasDraft('wxid_y', 'h1'), true);
  assert.strictEqual(db.hasDraft('wxid_y', 'h2'), false);
  const runs = db.listRuns(10);
  assert.strictEqual(runs.length, 1);
  assert.strictEqual(runs[0].state, 'draft');
  assert.ok(!/h1/.test(JSON.stringify(runs)), '运行记录不回传消息哈希');
});
