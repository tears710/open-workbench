'use strict';
/* IM 只读适配器契约：飞书快照 → 标准待办条目 → 待办汇总 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const im = require('../../scripts/lib/im');
const todo = require('../../scripts/lib/todo');

const NOW = new Date(2026, 10, 26, 10, 0, 0).getTime(); /* 2026-11-26 周四 */

test('im.collect：标准快照字段归一，已完成的条目被丢弃', () => {
  const doc = {
    fetchedAt: '2026-11-26T09:00:00+08:00',
    items: [
      { id: 't1', title: '  确认方案  ', detail: 'a\nb', due: '2026-12-01 09:00', at: '2026-11-25T09:00:00+08:00', priority: 'high', atMe: true, tags: ['客户', '', '很长'.repeat(20)], link: 'https://example.feishu.cn/task/1' },
      { id: 't2', title: '已做完', done: true },
      { id: 't3', title: '' }
    ]
  };
  const res = im.collect('feishu', doc, { now: NOW });
  assert.equal(res.ok, true);
  assert.equal(res.count, 1);
  assert.equal(res.items[0].title, '确认方案');
  assert.equal(res.items[0].detail, 'a b');
  assert.equal(res.items[0].priority, 'high');
  assert.equal(res.items[0].atMe, true);
  assert.equal(res.items[0].tags.length, 2);
  assert.equal(new Date(res.items[0].dueMs).getMonth(), 11);
  assert.equal(res.items[0].link, 'https://example.feishu.cn/task/1');
});

test('im.collect：开放平台 Task v2 响应（秒级时间戳 / completed_at / members）', () => {
  const doc = {
    data: {
      items: [
        {
          guid: 'g1', summary: '跟进 POC', description: '准备环境',
          due: { timestamp: '1796112000', is_all_day: true },
          completed_at: '0',
          url: 'https://example.feishu.cn/task/g1',
          members: [{ id: 'ou_me', role: 'assignee' }]
        },
        { guid: 'g2', summary: '已完成任务', completed_at: '1796000000000' }
      ]
    },
    me: { openId: 'ou_me' }
  };
  const res = im.collect('feishu', doc);
  assert.equal(res.count, 1);
  assert.equal(res.items[0].title, '跟进 POC');
  assert.equal(res.items[0].dueMs, 1796112000000);
  assert.equal(res.items[0].atMe, true, 'assignee 是本人');
  assert.deepEqual(res.items[0].tags, ['飞书待办']);
});

test('im.collect：危险链接被清空，条目数截断，未知/缺失快照不报错', () => {
  const many = [];
  for (let i = 0; i < im.MAX_ITEMS + 20; i++) many.push({ id: 'x' + i, title: '任务 ' + i });
  many[0].link = 'javascript:alert(1)';
  const res = im.collect('feishu', { items: many });
  assert.equal(res.count, im.MAX_ITEMS);
  assert.equal(res.items[0].link, '');
  assert.equal(im.collect('feishu', null).ok, false);
  assert.equal(im.collect('feishu', null).note, '未接入');
  assert.equal(im.collect('nope', { items: [] }).ok, false);
});

test('todo.compose：飞书条目进入清单与源状态', () => {
  const doc = {
    fetchedAt: '2026-11-26T09:00:00+08:00',
    items: [
      { id: 'a1', title: '飞书任务 A', due: '2026-11-27 18:00', priority: 'high', atMe: true, link: 'https://example.feishu.cn/task/a1' },
      { id: 'a2', title: '飞书任务 B' }
    ]
  };
  const out = todo.compose({ now: NOW, im: { feishu: doc }, state: { items: {} } });
  const mine = out.items.filter(function (x) { return x.src === 'feishu'; });
  assert.equal(mine.length, 2);
  const a = mine.filter(function (x) { return x.title === '飞书任务 A'; })[0];
  assert.equal(mine[0].srcT, '飞书待办');
  assert.equal(a.channel, 'feishu');
  assert.equal(a.bucket, 'tomorrow');
  assert.equal(out.sources.feishu.count, 2);
  assert.equal(out.sources.feishu.ok, true);
  assert.equal(out.stats.bySrc.feishu, 2);
});

test('todo.compose：没有快照时不挂飞书源状态', () => {
  const out = todo.compose({ now: NOW, state: { items: {} } });
  assert.equal(out.sources.feishu, undefined);
  assert.equal(out.items.filter(function (x) { return x.src === 'feishu'; }).length, 0);
});

test('todo.build：从 data/feishu.json 读取快照', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-im-'));
  try {
    fs.mkdirSync(path.join(root, 'data'));
    fs.writeFileSync(path.join(root, 'data', 'feishu.json'), JSON.stringify({
      fetchedAt: '2026-11-26T09:00:00+08:00',
      items: [{ id: 'b1', title: '来自快照的任务', atMe: true }]
    }));
    const out = todo.build({ root: root, now: NOW, im: undefined, triage: null, triageRows: {}, triageClosed: [], state: { items: {} } });
    assert.equal(out.items.filter(function (x) { return x.src === 'feishu'; }).length, 1);
    assert.equal(out.sources.feishu.updatedAt, '2026-11-26T09:00:00+08:00');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
