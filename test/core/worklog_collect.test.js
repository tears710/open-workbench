'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const collect = require('../../tools/fetch/worklog_collect.js');

const DAY = 24 * 60 * 60 * 1000;

test('sessionsFromLocalHistory: one row per session, earliest turn wins, fresh = first turn after watermark', () => {
  const keys = [
    { value: JSON.stringify([
      { sessionId: 's1', title: '第二轮', timestamp: 200 },
      { sessionId: 's1', title: '第一轮', timestamp: 100 }
    ]) },
    { value: JSON.stringify([
      { sessionId: 's2', title: '旧会话', timestamp: 50 }
    ]) },
    { value: 'not-json' }
  ];
  const { fresh, maxTs } = collect.sessionsFromLocalHistory(keys, 60);
  assert.equal(maxTs, 200);
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].sessionId, 's1');
  assert.equal(fresh[0].title, '第一轮');
});

test('sessionsFromChats: second-level created_at converted, deleted/archived excluded by caller SQL, missing name skipped', () => {
  const rows = [
    { id: 'c1', name: '新任务', created_at: 1790000000 },           // 秒级
    { id: 'c2', name: '同样新', created_at: 1790000000000 },         // 毫秒级兼容
    { id: 'c3', name: '', created_at: 1790000005 },                  // 无名跳过
    { id: 'c4', name: '旧任务', created_at: 1750000000 }
  ];
  const { fresh, maxTs } = collect.sessionsFromChats(rows, 1780000000000);
  assert.equal(fresh.length, 2);
  assert.deepEqual(fresh.map(f => f.sessionId), ['c1', 'c2']);
  assert.equal(maxTs, 1790000005000);
});

test('appendFresh: idempotent by sourceKey, records instance and local date', () => {
  const items = [];
  const fresh = [
    { sessionId: 'a', ts: Date.UTC(2026, 9, 12, 2, 0), title: '任务A' },
    { sessionId: 'b', ts: Date.UTC(2026, 9, 11, 16, 30), title: '任务B' }
  ];
  assert.equal(collect.appendFresh(items, fresh, 'Qoder'), 2);
  assert.equal(collect.appendFresh(items, fresh, 'Qoder'), 0);
  assert.equal(items.length, 2);
  assert.equal(items[0].sourceKey, 'qoder:Qoder:a');
  assert.equal(items[0].date, new Date(Date.UTC(2026, 9, 12, 2, 0)).toLocaleDateString('sv-SE'));
  assert.equal(items[1].instance, 'Qoder');
});

test('appendFresh across instances: same sessionId does not collide', () => {
  const items = [];
  const s = { sessionId: 'x', ts: Date.UTC(2026, 9, 12), title: 't' };
  collect.appendFresh(items, [s], 'Qoder');
  collect.appendFresh(items, [s], 'QwenWorkCN');
  assert.equal(items.length, 2);
});

test('clipTitle strips invisible unicode and clips overlong titles', () => {
  assert.equal(collect.clipTitle('/\u200bultra-review\u200b 作业'), '/ultra-review 作业');
  const long = '甲'.repeat(200);
  assert.equal(collect.clipTitle(long).length, 161);
  assert.equal(collect.clipTitle(long).endsWith('…'), true);
});

test('M5: 按源分水位——推进只吃到 min(maxTs, now-余量)，空扫/回退不动', () => {
  const NOW = 10_000_000_000, SAFETY = 24 * 3600 * 1000;
  assert.equal(collect.advanceWatermark(1000, 5000, NOW), 5000, '正常推进到 maxTs');
  assert.equal(collect.advanceWatermark(1000, 0, NOW), 1000, '空扫（maxTs=0）不推进');
  assert.equal(collect.advanceWatermark(9000, 8000, NOW), 9000, 'maxTs 回退不倒退水位');
  assert.equal(collect.advanceWatermark(1000, NOW - 1000, NOW), NOW - SAFETY, '余量内封顶到 now-24h');
});

test('M5: collect 按源分水位（源码契约）——失败源水位原地保留，不再被其他源推走', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'tools', 'fetch', 'worklog_collect.js'), 'utf8');
  assert.match(src, /if \(r\.error \|\| r\.skipped\) \{ sources\[src\.instance\] = r; watermarks\[src\.instance\] = prev; continue; \}/,
    '失败/跳过源必须保留自身水位，防止其他源推进全局水位后漏采死源期间的会话');
  assert.match(src, /watermarks\[src\.instance\] = advanceWatermark\(prev, r\.maxTs, Date\.now\(\)\)/,
    '成功源按自己的 maxTs 独立推进');
  assert.match(src, /schemaVersion: 2, watermark: nextWatermark, watermarks/,
    '状态文件落 schemaVersion 2 + 分水位表（顶层 watermark 兼容旧读者）');
});
