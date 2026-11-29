'use strict';

/* scripts/lib/report/ppl-match.js（周报 PPL 核对纯函数层）单元测试：
 * 无 I/O——周期解析 / 词典合成（歧义丢弃、别名 force）/ 段落归属 / 核对结果组装。 */

const test = require('node:test');
const assert = require('node:assert/strict');

const match = require('../../scripts/lib/report/ppl-match');

test('compactName / parsePeriod / withinPeriod', () => {
  assert.equal(match.compactName('示例网络技术有限公司'), '示例');
  assert.equal(match.compactName('示例网络科技有限公司'), '示例网络科技');
  assert.equal(match.compactName('示例制造集团济南动力有限公司'), '示例制造集团济南动力');
  assert.equal(match.compactName(''), '');
  assert.deepEqual(match.parsePeriod('20261005-20261016'), { start: '2026-10-05', end: '2026-10-16' });
  assert.equal(match.parsePeriod('2026-10-05'), null);
  assert.equal(match.parsePeriod('20261005-2026101'), null);
  assert.equal(match.withinPeriod('2026-10-05', { start: '2026-10-05', end: '2026-10-16' }), true);
  assert.equal(match.withinPeriod('2026-10-17', { start: '2026-10-05', end: '2026-10-16' }), false);
  assert.equal(match.withinPeriod('', { start: '2026-10-05', end: '2026-10-16' }), false);
});

test('segmentsOf：换行 / "：- " / " - " 列表分隔', () => {
  const segs = match.segmentsOf('一、跟进：- 示例客户戊：报备 - 示例客户甲：排期\n- 示例客户乙：招标');
  assert.deepEqual(segs, ['一、跟进', '示例客户戊：报备', '示例客户甲：排期', '示例客户乙：招标']);
});

function lex() {
  return match.buildLexicon({
    pool: [
      { name: '示例网络科技有限公司', cid: 1, ecid: '301' },
      { name: '示例软件有限公司', cid: 3, ecid: '303' }
    ],
    custs: [
      { short: '示例客户戊', name: '示例网络科技有限公司' },
      { short: '示例软件', name: '示例软件有限公司' }
    ],
    ppl: [
      { projectName: 'P1', customerName: '示例网络科技有限公司', cid: 1, ecid: '301', gmtCreateTime: '2026-10-08', projectStageNameCn: '商务方案', projectPrice: 2000000 },
      { projectName: 'P2', customerName: '雷沃智慧农业科技有限公司', cid: 9, ecid: '309', gmtCreateTime: '2026-09-01' }
    ],
    alias: { customers: {}, ignore: [] }
  });
}

test('buildLexicon：简称优先生效；两个客户共用关键词 → 歧义丢弃；别名 force 覆盖', () => {
  const L = lex();
  const bz = [...L.byKey.values()].filter(c => c.ecid === '301')[0];
  assert.equal(bz.name, '示例客户戊', 'cust_map 简称优先于池名 compact');
  assert.ok(bz.kws.has('示例客户戊') && bz.kws.has('示例网络科技有限公司'));
  /* 别名表：人工确认短名进词典；指向未知 ECID 的条目丢弃；歧义关键词不进词典 */
  const L2 = match.buildLexicon({
    pool: [{ name: '雷沃智慧农业科技有限公司', cid: 9, ecid: '309' }],
    custs: [],
    ppl: [],
    alias: { customers: { '雷沃': '309', '未知别名': '999' }, ignore: ['忽略词'] }
  });
  assert.equal(L2.kws.filter(k => k.w === '雷沃').length, 1, '别名（人工确认短名）进词典');
  assert.equal(L2.kws.filter(k => k.w === '未知别名').length, 0, '指向未知 ECID 的别名丢弃');
  const L3 = match.buildLexicon({
    pool: [
      { name: '示例软件有限公司', cid: 3, ecid: '303' },
      { name: '示例软件股份有限公司', cid: 4, ecid: '304' }
    ],
    custs: [],
    ppl: [],
    alias: { customers: {}, ignore: [] }
  });
  assert.equal(L3.kws.filter(k => k.w === '示例软件').length, 0, 'compact 同名指向两个客户 → 丢弃不猜');
  assert.equal(L3.kws.filter(k => k.w === '示例软件股份有限公司').length, 1, '全名不歧义，保留');
});

test('firstCustomer：段内最早出现的关键词归属（同位置取更长）', () => {
  const L = lex();
  assert.equal(match.firstCustomer('示例客户戊：双十一资源报备', L), 'ecid:301');
  assert.equal(match.firstCustomer('今日无客户段落', L), '');
  assert.equal(match.firstCustomer('先提示例软件再提示例客户戊', L), 'ecid:303', '按位置取最早出现');
});

test('buildReview：命中 / 缺口 / 新建档 / 段落截断', () => {
  const L = lex();
  const period = { start: '2026-10-05', end: '2026-10-16' };
  const reports = [
    { date: '2026-10-09', text: '- 示例客户戊：报备 - 示例软件：交流' },
    { date: '2026-10-15', text: '- 雷沃：席位答疑问' }
  ];
  const rows = [
    { projectName: 'P1', customerName: '示例网络科技有限公司', cid: 1, ecid: '301', gmtCreateTime: '2026-10-08', projectStageNameCn: '商务方案', projectPrice: 2000000 },
    { projectName: 'P2', customerName: '示例网络科技有限公司', cid: 1, ecid: '301', gmtCreateTime: '2026-09-01' }
  ];
  const rv = match.buildReview(period, reports, rows, L);
  assert.equal(rv.reports.n, 2);
  assert.equal(rv.counts.hits, 1, '示例客户戊命中');
  assert.equal(rv.counts.gaps, 1, '示例软件提及但无 PPL');
  assert.equal(rv.counts.newProjects, 1, '仅 10-08 建档在周期内');
  const bz = rv.hits[0];
  assert.equal(bz.name, '示例客户戊');
  assert.equal(bz.projects.length, 2, 'joinName 归属两家同名客户的全部项目');
  assert.equal(bz.projects.filter(p => p.isNew).length, 1);
  assert.equal(bz.items.length, 1);
  assert.equal(bz.items[0].date, '2026-10-09');
  assert.equal(rv.gaps[0].name, '示例软件');
  assert.equal(rv.newProjects[0].name, 'P1');
});
