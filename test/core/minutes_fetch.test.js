'use strict';
/* 听记取数：dws 返回体字段容忍（各版本 items/list/data 层叠）+ 摘要/待办归一 */
const test = require('node:test');
const assert = require('node:assert/strict');
const m = require('../../tools/fetch/minutes_fetch');

test('envelopeRows：result 数组 / result.items / data.list 都能取到', () => {
  assert.deepEqual(m.envelopeRows({ result: [{ id: 'a' }] }), [{ id: 'a' }]);
  assert.deepEqual(m.envelopeRows({ result: { items: [{ id: 'b' }] } }), [{ id: 'b' }]);
  assert.deepEqual(m.envelopeRows({ data: { list: [{ id: 'c' }] } }), [{ id: 'c' }]);
  assert.deepEqual(m.envelopeRows({ result: { itemList: [{ id: 'd' }], hasMore: false } }), [{ id: 'd' }]);
  assert.deepEqual(m.envelopeRows(null), []);
});

test('normMinute：taskUuid/title/startTime 字段回落到不同命名', () => {
  const a = m.normMinute({ taskUuid: 't1', minutesTitle: '客户周会', startTime: '2026-11-01T10:00:00+08:00', members: ['客户A', { nickName: '示例用户' }] }, 'all');
  assert.equal(a.id, 't1');
  assert.equal(a.title, '客户周会');
  assert.deepEqual(a.participants, ['客户A', '示例用户']);
  assert.ok(a.startMs > 0);
  const b = m.normMinute({ id: 't2', name: '旧字段', createTime: 1761955200 }, 'all');
  assert.equal(b.id, 't2');
  assert.equal(b.title, '旧字段');
  assert.ok(b.startMs > 1e12, '秒级时间戳要转毫秒');
  assert.equal(m.normMinute({ uuid: 'u1', shareUrl: 'https://shanji/x' }, 'all').url, 'https://shanji/x');
});

test('summaryText / todoRows：字符串与对象两种返回体', () => {
  assert.equal(m.summaryText({ result: '摘要正文' }), '摘要正文');
  assert.equal(m.summaryText({ result: { markdown: '## 结论' } }), '## 结论');
  assert.equal(m.summaryText({ result: { fullSummary: '## 全量摘要' } }), '## 全量摘要');
  assert.equal(m.summaryText({ result: [{ summary: 'A' }, { summary: 'B' }] }), 'A\nB');
  assert.deepEqual(m.todoRows({ result: [{ content: '补方案' }, '确认报价'] }), [
    { text: '补方案', atMs: null }, { text: '确认报价', atMs: null }
  ]);
  assert.deepEqual(m.todoRows({ result: { items: [{ title: 'X', time: 1761955200 }] } })[0].text, 'X');
  assert.deepEqual(m.todoRows({ result: { actions: ['{"mark":[],"value":"确认报价"}', '{"mark":[],"value":"补方案"}'] } }), [
    { text: '确认报价', atMs: null }, { text: '补方案', atMs: null }
  ]);
});
