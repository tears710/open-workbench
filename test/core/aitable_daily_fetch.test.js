'use strict';
/* 「Agent&MaaS日报」归一：上游数据JSON 键名会漂移，新旧两版键都要读到（虚构数据） */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const T = require('../../tools/fetch/aitable_daily_fetch');

const row = (cat, blk, seq, obj, data) => ({ cat, blk, seq, date: '2026-01-02', obj, data });

test('核心指标：旧键直读', () => {
  const k = T.buildKpi([row('核心指标', '汇总', 1, 'd', {
    'MaaS日GAAP万元': 10, 'Agent日GAAP万元': 2, '合计日GAAP万元': 12, 'MaaS环比%': 2, 'Agent席位合计': 100, '席位变化': 5
  })]);
  assert.equal(k.maasPct, 2);
  assert.equal(k.seatTotal, 100);
  assert.equal(k.seatDelta, 5);
});

test('核心指标：新键别名 + 缺失环比/席位变化由前一日基线推导', () => {
  const k = T.buildKpi([row('核心指标', '汇总', 1, 'd', {
    'MaaS日GAAP万元': 11, 'MaaS日GAAP环比%': 10, 'Agent日GAAP万元': 3, '合计日GAAP万元': 14,
    'Qoder在用席位数': 60, 'Agent在用席位合计': 120, '千问办公在用席位数': 7,
    '前一日基线': { 'Agent日GAAP万元': 2, '合计日GAAP万元': 12, 'Agent在用席位合计': 100 }
  })]);
  assert.equal(k.maasPct, 10);
  assert.equal(k.agentPct, 50);
  assert.equal(k.totalPct, 16.67);
  assert.equal(k.seatQoder, 60);
  assert.equal(k.seatQwen, 7);
  assert.equal(k.seatDelta, 20);
});

test('客户 TOP10：无排名用序号，双战役/另一侧 GAAP 从双战役表补齐', () => {
  const rows = [
    row('客户变化TOP10', 'Agent', 2, '乙公司', { '前一日GAAP万元': 1, '当日GAAP万元': 2 }),
    row('客户变化TOP10', 'Agent', 1, '甲公司', { '前一日GAAP万元': 1, '当日GAAP万元': 3 }),
    row('双战役客户', '汇总', 1, '甲公司', { 'MaaS当日GAAP万元': 1, 'Agent当日GAAP万元': 3 })
  ];
  const out = T.buildCustTop(rows, 3);
  assert.deepEqual(out.agent.map(r => r.cust), ['甲公司', '乙公司']);
  assert.equal(out.agent[0].dual, true);
  assert.equal(out.agent[0].otherGaap, 1);
  assert.equal(out.agent[0].agentPct, 75);
  assert.equal(out.agent[1].dual, false);
  const camp = T.buildCampaign(rows);
  assert.equal(camp[0].total, 4);
});

test('新上量：新旧类型名都识别，说明行剔除', () => {
  const ls = T.buildLaunches([
    row('新上量与放量', 'MaaS', 1, '甲公司', { '类型': '新上量模型', '模型名称': 'm1', '当日GAAP万元': 0.5 }),
    row('新上量与放量', 'MaaS', 2, '乙公司', { '类型': '显著放量模型', '模型名称': 'm2', '前一日GAAP万元': 1, '当日GAAP万元': 2, '增幅%': 100 }),
    row('新上量与放量', 'MaaS', 3, '丙公司 / m3', { '类型': '显著放量', '客户名称': '丙公司', '模型名称': 'm3' }),
    row('新上量与放量', 'MaaS', 4, '低于1元新上量汇总', { '类型': '新上量模型-小额汇总', '条数': 3 }),
    row('新上量与放量', 'MaaS', 5, '客户层归零', { '类型': '客户层归零', '结论': '无' })
  ]);
  assert.deepEqual(ls.map(l => [l.kind, l.cust]), [['new', '甲公司'], ['surge', '乙公司'], ['surge', '丙公司']]);
  assert.equal(ls[0].prev, 0);
  assert.equal(ls[0].delta, 0.5);
});

test('结论：标签/结论 新键；场景单场景驱动缺失为 null', () => {
  const cs = T.buildConclusions([row('结论与建议', '汇总', 2, 'x', { '标签': 'MaaS-总量', '结论': '上涨' })]);
  assert.deepEqual([cs[0].no, cs[0].kind, cs[0].text], [2, 'MaaS-总量', '上涨']);
  const sc = T.buildScenes([row('场景归因', 'MaaS', 1, '甲公司', { '当日模型组合': 'm1 100%', '场景推测': 's' })]);
  assert.equal(sc[0].mix, 'm1 100%');
  assert.equal(sc[0].single, null);
});

test('金额单位漂移：上游元键换算为万元（新上量 / 双战役）', () => {
  const rows = [
    row('新上量与放量', 'MaaS', 1, '甲公司', {
      '类型': '新上量模型', '模型名称': 'm1', '前一日GAAP元': 0, '当日GAAP元': 7220, '变化额元': 7220
    }),
    row('双战役客户', '汇总', 1, '甲公司', {
      'MaaS当日GAAP元': 1736.13, 'Agent当日GAAP元': 1197.74, 'Agent占比%': 40.8
    })
  ];
  const ls = T.buildLaunches(rows);
  assert.equal(ls[0].cur, 0.722);
  assert.equal(ls[0].delta, 0.722);
  const camp = T.buildCampaign(rows);
  assert.deepEqual([camp[0].maas, camp[0].agent, camp[0].total], [0.1736, 0.1198, 0.2934]);
});

test('结论与场景：结论编号/内容、当日模型组合TOP8 新键', () => {
  const cs = T.buildConclusions([row('结论与建议', '汇总', 3, 'x', { '结论编号': '结论1', '内容': '合计回落' })]);
  assert.deepEqual([cs[0].no, cs[0].text], [3, '合计回落']);
  const sc = T.buildScenes([row('场景归因', 'MaaS', 1, '甲公司', { '当日模型组合TOP8': 'm1 60%；m2 40%', '场景推测': 's' })]);
  assert.equal(sc[0].mix, 'm1 60%；m2 40%');
});

test('未映射键回报：读过的与忽略的不报，新键报出', () => {
  const rows = [row('结论与建议', '汇总', 1, 'x', { '标签': 'a', '结论': 'b', '全新键X': 1 })];
  T.buildConclusions(rows);
  assert.deepEqual(T.unmappedKeys(rows), { '结论与建议': ['全新键X'] });
});

test('未映射键回报：上游新增的备注/汇总行/模型明细不算漂移', () => {
  const rows = [
    row('核心指标', '汇总', 1, 'd', { '合计日GAAP万元': 1, '备注': '辅源缺失' }),
    row('新上量与放量', 'MaaS', 2, '汇总', { '条目数': 1, '合计GAAP元': 0.45, '结果': '无新增' }),
    row('场景归因', 'MaaS', 3, '甲公司', { '当日模型组合TOP8': 'm1 100%', 'TOP8模型明细': [{ '模型名称': 'm1', pct: 100 }] })
  ];
  T.buildKpi(rows);
  T.buildLaunches(rows);
  T.buildScenes(rows);
  assert.deepEqual(T.unmappedKeys(rows), {});
});

test('趋势：千问席位/积分随核心指标按日进 trend，其他产品行不进', () => {
  const rows = [
    { cat: '核心指标', blk: '汇总', seq: 1, date: '2026-01-02', obj: 'd', data: { 'MaaS日GAAP万元': 10, 'Agent席位合计': 100 } },
    { cat: '席位与收入结构', blk: 'Agent', seq: 1, date: '2026-01-02', obj: '千问办公', data: { '产品': '千问办公', '指标': {
      '在用席位数': { '前一日': 240, '当日': 248, '变化': 8, '单位': '个' },
      '已分配席位数': { '前一日': 100, '当日': 120, '变化': 20, '单位': '个' },
      '当日消耗credits席位数': { '前一日': 30, '当日': 40, '变化': 10, '单位': '个' },
      '当日消耗Credits': { '前一日': 100, '当日': 140, '变化': 40, '单位': 'Credits' }
    } } },
    { cat: '席位与收入结构', blk: 'Agent', seq: 2, date: '2026-01-02', obj: 'Qoder', data: { '产品': 'Qoder', '指标': {
      '当前在用席位数': { '前一日': 10, '当日': 12, '变化': 2 }
    } } }
  ];
  const tr = T.buildTrend(rows, 30);
  assert.equal(tr.length, 1);
  assert.equal(tr[0].seats, 100);
  assert.equal(tr[0].qwen.seats, 248);
  assert.equal(tr[0].qwen.assigned, 120);
  assert.equal(tr[0].qwen.active, 40);
  assert.equal(tr[0].qwen.credits, 140);
  assert.equal(tr[0].qwen.paid, undefined, '未出现的指标不造 0');
});

test('席位结构：平铺写法（2026-10-29 起）与嵌套写法解析出同样的 prev/cur/delta/unit', () => {
  const rows = [
    row('席位与收入结构', 'Agent', 1, '千问办公', { '产品': '千问办公', '在用席位': 2483, '前一日在用席位': 2400, '在用席位备注': '10-29全量' }),
    row('席位与收入结构', 'Agent', 2, '千问办公', { '产品': '千问办公', '指标': {
      '在用席位数': { '前一日': 2400, '当日': 2483, '变化': 83, '单位': '个', '备注': '10-29全量' }
    } })
  ];
  const flat = T.buildSeats([rows[0]]).千问办公.metrics['在用席位'];
  const nested = T.buildSeats([rows[1]]).千问办公.metrics['在用席位数'];
  assert.deepEqual(flat, { prev: 2400, cur: 2483, delta: 83, unit: '个', note: '10-29全量' });
  assert.deepEqual(nested, flat, '两种写法归一后一致');
  assert.deepEqual(T.unmappedKeys([rows[0]]), {}, '前一日/备注 尾键不算漂移');
});

test('趋势：平铺写法只有在用/付费/试用时千问仍入库，缺的指标不造 0', () => {
  const rows = [
    row('核心指标', '汇总', 1, 'd', { 'MaaS日GAAP万元': 10 }),
    row('席位与收入结构', 'Agent', 1, '千问办公', { '产品': '千问办公', '在用席位': 2483, '前一日在用席位': 2483, '付费权益': 1563, '免费试用': 920 })
  ];
  const q = T.buildTrend(rows, 30)[0].qwen;
  assert.deepEqual(q, { seats: 2483, paid: 1563, trial: 920 });
  assert.equal(q.active, undefined);
  assert.equal(q.credits, undefined);
});

test('趋势累积：上游裁掉的历史日期沿用上次快照，同日以本次为准', () => {
  const prev = [
    { date: '2026-01-01', maas: 1, seats: 90, qwen: { seats: 10, active: 2, credits: 5 } },
    { date: '2026-01-02', maas: 2, seats: 95 }
  ];
  const cur = [{ date: '2026-01-02', maas: 3, seats: 100, qwen: { seats: 12, active: 4, credits: 9 } }];
  const merged = T.mergeTrend(prev, cur, 30);
  assert.deepEqual(merged.map(r => r.date), ['2026-01-01', '2026-01-02']);
  assert.equal(merged[0].qwen.credits, 5, '表里已裁掉的历史保留');
  assert.equal(merged[1].maas, 3, '同日以本次拉取为准');
  assert.equal(T.mergeTrend(prev, cur, 1).length, 1, '按 cap 截断');
  assert.deepEqual(T.mergeTrend(null, null, 30), []);
});

test('读旧快照趋势：坏文件 / 无 trend 返回 null', () => {
  const fp = path.join(os.tmpdir(), 'aitable_daily_trend_' + process.pid + '.js');
  fs.writeFileSync(fp, 'window.__AITABLE_DAILY__ = {"trend":[{"date":"2026-01-01"}]};\n');
  assert.equal(T.readSnapshotTrend(fp)[0].date, '2026-01-01');
  fs.writeFileSync(fp, 'garbage');
  assert.equal(T.readSnapshotTrend(fp), null);
  fs.writeFileSync(fp, 'window.__AITABLE_DAILY__ = {"date":"2026-01-01"};');
  assert.equal(T.readSnapshotTrend(fp), null);
  fs.unlinkSync(fp);
  assert.equal(T.readSnapshotTrend(fp), null, '文件不存在不抛错');
});
