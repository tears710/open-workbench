'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const events = require(path.join(root, 'scripts', 'lib', 'ontology', 'adapters', 'events'));
const mcpTools = require(path.join(root, 'scripts', 'lib', 'ontology-mcp', 'tools'));

function eff() {
  return {
    objects: {
      'person:me': { id: 'person:me', uid: 'u1', type: 'person', name: '我' },
      'customer:E1': { id: 'customer:E1', uid: 'u2', type: 'customer', name: '客户甲', ecid: 'E1', aliases: ['甲集团'] },
      'group:dt:c1': { id: 'group:dt:c1', uid: 'u3', type: 'group', name: '甲群', platform: 'dingtalk' }
    },
    links: []
  };
}
const SNAPS = {
  worklog: { customers: [{ name: '甲集团', count: 3, lastAt: '2026-10-10' }, { name: '无人认领公司', count: 1, lastAt: '2026-10-09' }] },
  dingtalk: {
    todos: [{ convId: 'c1', sender: '张伟', time: '2026-10-16 14:00', kind: 'request' }],
    calendarEvents: [{ title: '招标交流', start: '2026-10-20T05:30:00Z', custKeys: ['客户甲'] }],
    reportEvents: [{ title: '示例昵称的日报', time: '2026-10-15T14:41:00Z' }]
  },
  crs: { rows: [{ '客户': '客户甲', '模型': 'qwen-plus', '提交时间': '2026-10-12' }] }
};

test('events.attach：五类行为挂到正确对象，匹配不上的丢弃', () => {
  const g = events.attach(eff(), SNAPS);
  const cust = g.objects['customer:E1'];
  const types = cust.events.map(e => e.type).sort();
  assert.deepEqual(types, ['crs', 'meeting', 'touch'], '别名命中触达 + 日程 + 报备');
  assert.equal(cust.events.filter(e => e.type === 'touch')[0].count, 3);
  assert.deepEqual(g.objects['group:dt:c1'].events.map(e => e.type), ['atme']);
  assert.deepEqual(g.objects['person:me'].events.map(e => e.type), ['report']);
});

test('events：每对象上限与倒序', () => {
  const many = { worklog: { customers: [{ name: '客户甲', count: 1, lastAt: '2026-01-01' }] }, dingtalk: { calendarEvents: Array.from({ length: 30 }, (_, i) => ({ title: 'm' + i, start: '2026-02-' + String((i % 28) + 1).padStart(2, '0') + 'T00:00:00Z', custKeys: ['客户甲'] })) } };
  const g = events.attach(eff(), many);
  const ev = g.objects['customer:E1'].events;
  assert.equal(ev.length, events.CAP);
  assert.ok(ev[0].at >= ev[ev.length - 1].at, '倒序');
});

test('MCP sa_ontology_timeline 读生效图事件', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-evt-'));
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  const g = events.attach(eff(), SNAPS);
  fs.writeFileSync(path.join(dir, 'data', 'ontology_effective.json'), JSON.stringify({ generatedAt: 'x', objects: g.objects, links: [], unresolved: [], stats: {} }));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const r = mcpTools.get('sa_ontology_timeline').handler({ id: '客户甲' }, dir);
  const j = JSON.parse(r.content[0].text);
  assert.equal(j.ok, true);
  assert.equal(j.events.length, 3);
  assert.equal(j.events[0].type, 'meeting', '倒序首条为最近日程');
});

test('UI 抽屉接行为留痕段', () => {
  const page = fs.readFileSync(path.join(root, 'assets', 'pages', 'ontology.js'), 'utf8');
  assert.match(page, /行为留痕（/);
  assert.match(page, /o\.events/);
});
