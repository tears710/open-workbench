'use strict';
/* 客户台账研判模型：状态幂等 / 脏日期 / 承诺 vs 证据 / 评分与 Action / 客户群匹配 / 总览 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const M = require('../assets/models/ledger-model');
const root = path.join(__dirname, '..');
const NOW = Date.UTC(2026, 10, 2, 12, 0, 0); // 2026-11-02
const DAY = 86400000;

function item(over) {
  return Object.assign({
    id: 'i-' + Math.random().toString(36).slice(2, 8),
    customer: '客户甲', title: '事项', owner: '示例昵称', status: '待确认',
    /* 首次发现要早于最近进展，否则模型会按脏日期口径以 firstSeen 为基线重算 */
    firstSeen: '2026/1/1', lastProgressDate: '2026/10/30', lastProgress: '进展', stagnationDays: ''
  }, over || {});
}

test('statusOf 幂等：归一后的 status 再次进入 normalizeItem 不会被降级', () => {
  const once = M.normalizeItem(item({ status: '已确认' }), { now: NOW });
  assert.equal(once.status, 'confirmed');
  const twice = M.normalizeItem(once, { now: NOW });
  assert.equal(twice.status, 'confirmed');
  assert.equal(twice.committed, true);
  assert.equal(twice.statusRaw, '已确认');
});

test('脏日期：最近进展早于首次发现时丢弃源表停滞天数，按首次发现日重算', () => {
  const it = M.normalizeItem(item({
    firstSeen: '2026/4/16', lastProgressDate: '2025/9/23', stagnationDays: '404'
  }), { now: NOW });
  assert.equal(it.dateInconsistent, true);
  assert.equal(it.stagnationFrom, 'firstSeen');
  assert.equal(it.stagnationDays, 200); // 2026-04-16 → 2026-11-02
  assert.ok(it.stagnationDays < 404);
});

test('停滞只看已确认承诺；待确认 / 已采集单独计积压', () => {
  const pending = M.normalizeItem(item({ status: '待确认', lastProgressDate: '2026/9/1' }), { now: NOW });
  assert.equal(pending.stalled, false);
  assert.equal(pending.critical, false);
  assert.equal(pending.backlog, true);
  assert.equal(pending.unverified, true);

  const confirmed = M.normalizeItem(item({ status: '已确认', lastProgressDate: '2026/9/1' }), { now: NOW });
  assert.equal(confirmed.stalled, true);
  assert.equal(confirmed.critical, true);
  assert.equal(confirmed.backlog, false);

  const fresh = M.normalizeItem(item({ status: '已确认', lastProgressDate: '2026/10/30' }), { now: NOW });
  assert.equal(fresh.stalled, false);
});

test('personStats / personScore：承诺项停滞计入节奏，证据占比计入成熟度', () => {
  const items = M.normalizeItems([
    item({ status: '已确认', lastProgressDate: '2026/9/1' }),
    item({ status: '已确认', lastProgressDate: '2026/10/30' }),
    item({ status: '待确认', lastProgressDate: '2026/9/1' }),
    item({ status: '已确认', lastProgressDate: '2026/3/1', firstSeen: '2025/1/1' })
  ], { now: NOW });
  const st = M.personStats(items, { now: NOW, owner: '示例昵称' });
  assert.equal(st.open, 4);
  assert.equal(st.committed, 3);
  assert.equal(st.evidence, 1);
  assert.equal(st.stalled, 2);
  assert.equal(st.critical, 2);
  assert.equal(st.backlog, 1);
  const score = M.personScore(st);
  assert.ok(score >= 0 && score <= 100);
  assert.ok(score < 75, '两项承诺严重停滞不应判成健康');
});

test('Action：P0 排在最前，且给出可执行动作', () => {
  const items = M.normalizeItems([
    item({ status: '已确认', lastProgressDate: '2026/9/1', title: '很久没动的承诺' }),
    item({ status: '已确认', lastProgressDate: '2026/10/30', title: '近期有进展' }),
    item({ status: '待确认', lastProgressDate: '2026/9/10', title: '待补事实' })
  ], { now: NOW });
  const p = M.analyzePerson({ name: '示例昵称' }, items, { now: NOW });
  assert.ok(p.actions.length >= 2);
  assert.equal(p.actions[0].pri, 'P0');
  assert.ok(p.actions.every(a => a.act && a.title));
  const ranks = p.actions.map(a => ({ P0: 0, P1: 1, P2: 2 }[a.pri]));
  assert.deepEqual(ranks, ranks.slice().sort((a, b) => a - b), 'Action 必须按 P0→P2 排序');
});

test('客户群匹配：custKeys 精确命中优先，名称 / 别名兜底', () => {
  const groups = [
    { name: '示例客户辛软件-阿里云' },
    { name: '示例软件-日常群', custKeys: ['示例软件'] },
    { name: '牧原股份' }
  ];
  const cust = { name: '示例客户辛', aliases: ['示例客户辛软件', '示例软件'], groupKeys: ['示例软件'] };
  const hit = M.matchGroups(cust, groups);
  assert.equal(hit.length, 2);
  assert.equal(hit[0].name, '示例软件-日常群', '精确 custKeys 命中应排在最前');
  assert.equal(M.matchGroups({ name: '牧原', aliases: ['牧原'] }, groups)[0].name, '牧原股份');
  assert.equal(M.matchGroups({ name: '不存在客户', aliases: ['不存在客户'] }, groups).length, 0);
});

test('overview：团队负责人看全队，个人只看名下；KPI 与成员卡不丢人', () => {
  const ledger = {
    items: [
      item({ status: '已确认', owner: '示例昵称', lastProgressDate: '2026/9/1', customer: '客户甲' }),
      item({ status: '待确认', owner: '示例昵称', lastProgressDate: '2026/10/30', customer: '客户甲' }),
      item({ status: '已确认', owner: '春珲', lastProgressDate: '2026/10/30', customer: '客户乙' }),
      item({ status: '待确认', owner: '', lastProgressDate: '2026/10/30', customer: '客户丙' })
    ],
    people: [
      { name: '负责人丙', scope: 'team', isLead: true },
      { name: '示例昵称' },
      { name: '春珲' }
    ],
    customers: [{ name: '客户甲' }, { name: '客户乙' }, { name: '客户丙' }]
  };
  const ov = M.overview(ledger, { now: NOW, groups: [] });
  const lead = ov.people.filter(p => p.name === '负责人丙')[0];
  const me = ov.people.filter(p => p.name === '示例昵称')[0];
  assert.equal(lead.stats.open, 4, '团队负责人应看到全队 4 项');
  assert.equal(me.stats.open, 2, '个人只看到自己名下 2 项');
  assert.equal(ov.kpis.total, 4);
  assert.equal(ov.kpis.unassigned, 1);
  assert.equal(ov.kpis.customers, 3);
  assert.equal(ov.kpis.noGroup, 3);
  assert.equal(ov.teamActions[0].pri, 'P0');
});

test('页面与刷新组接线：台账脚本、子 Tab、钉钉群深链、刷新器齐全', () => {
  const html = fs.readFileSync(path.join(root, 'pages', 'lifecycle.html'), 'utf8');
  assert.match(html, /assets\/models\/ledger-model\.js/);
  assert.match(html, /data\/customer_ledger\.js/);

  const page = fs.readFileSync(path.join(root, 'assets', 'pages', 'lifecycle.js'), 'utf8');
  assert.match(page, /id: 'ledger', t: '客户台账'/);
  assert.match(page, /data-ledger-view="overview"/);
  assert.match(page, /data-ledger-person=/);
  assert.match(page, /dingtalk\.html\?q=/);
  assert.match(page, /\['board', 'card', 'ledger', 'usage', 'resledger', 'maas'\]/, '深层链接应允许 #grow:ledger / #grow:usage / #grow:resledger');

  const ds = require('../assets/models/datasource-model');
  assert.ok(ds.groupIds().includes('ledger'));
  assert.ok(ds.caps.some(c => c.id === 'ledger' && c.grp === 'ledger'));

  const refresh = fs.readFileSync(path.join(root, 'scripts', 'refresh.js'), 'utf8');
  assert.match(refresh, /ledger: refreshLedger/);
  assert.match(refresh, /customer_ledger_fetch\.js/);

  const dt = fs.readFileSync(path.join(root, 'assets', 'pages', 'dingtalk.js'), 'utf8');
  assert.match(dt, /URLSearchParams\(location\.search\)\.get\('q'\)/);
});
