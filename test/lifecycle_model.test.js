'use strict';
/* 客户全生命周期模型（docs/lifecycle-redesign-plan.md）：阶段读数 / 本周该动 / 关注分 / 深链映射 */
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../assets/models/lifecycle-model');

const NOW = new Date(2026, 10, 16, 10, 0, 0).getTime(); /* 2026-11-16 本地 */
const DAY = 86400000;
function ymd(offset) {
  const d = new Date(NOW + offset * DAY);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function row(over) {
  return Object.assign({ projectStageNameCn: '商务谈判', expectedContractDate: ymd(0), projectPrice: 1e6 }, over || {});
}

test('parseGrow：旧 hash 全部落到新入口，未知值不空白', () => {
  assert.deepEqual(M.parseGrow(['board']), { entry: 'portfolio', sub: '', legacy: true, unknown: '' });
  assert.deepEqual(M.parseGrow(['card']), { entry: 'cards', sub: '', legacy: true, unknown: '' });
  assert.deepEqual(M.parseGrow(['usage']), { entry: 'resource', sub: 'holdings', legacy: true, unknown: '' });
  assert.deepEqual(M.parseGrow(['resledger']), { entry: 'resource', sub: 'wow', legacy: true, unknown: '' });
  assert.deepEqual(M.parseGrow(['ledger']), { entry: 'ledger', sub: '', legacy: false, unknown: '' }, 'ledger 新旧同名');
  assert.equal(M.parseGrow(['portfolio', 'camp']).sub, 'camp');
  assert.equal(M.parseGrow(['cards', 'maas']).sub, 'maas');
  assert.equal(M.parseGrow(['resource', 'wow']).sub, 'wow');
  assert.equal(M.parseGrow(['resource']).sub, 'holdings', '资源入口缺省落到保有量');
  assert.equal(M.parseGrow([]).entry, 'portfolio', '无 part 默认客户组合');
  assert.equal(M.parseGrow(['nope']).entry, 'portfolio', '未知值回落到客户组合');
  assert.equal(M.legacyGrowHash('board'), 'portfolio');
  assert.equal(M.legacyGrowHash('resledger'), 'resource');
});

test('stageMetrics：主指标唯一单位 + 待处理；无数据源给 null 不给 0', () => {
  const rows = [
    row({ key: '甲', projectStageNameCn: '潜在商机', expectedContractDate: '' }),
    row({ key: '乙', projectStageNameCn: '潜在商机', expectedContractDate: '' }),
    row({ key: '甲', projectStageNameCn: '技术方案' }),
    row({ key: '乙', projectStageNameCn: '商务谈判', expectedContractDate: ymd(-5) }),
    row({ key: '甲', projectStageNameCn: '合同签署', expectedContractDate: ymd(10) }),
    row({ key: '丙', projectStageNameCn: '合同签署', expectedContractDate: ymd(40) }),
    row({ key: '丁', projectStageNameCn: '开始上量' })
  ];
  const touch = { 甲: [{ atMs: NOW - 3 * DAY }], 乙: [{ atMs: NOW - 60 * DAY }] };
  const m = M.stageMetrics({
    now: NOW, pplRows: rows, profileKeys: ['甲', '乙', '丙'], inboundOpen: 1,
    resourceAlerts: [{ key: '甲' }, { key: '乙' }], crsGaps: [], ledgerP0: 8,
    touch: touch, staleDays: 30
  });
  assert.equal(m.discover.n, 2);
  assert.equal(m.discover.unit, '个');
  assert.deepEqual(m.discover.pending.map(x => [x.key, x.n]), [['inbound', 1], ['stale', 1]], '乙 60 天未触达');
  assert.equal(m.shape.n, 1);
  assert.equal(m.shape.pending[0].n, 0, '甲 3 天前触达，不算停滞');
  assert.equal(m.land.n, 3, '在途不含技术方案与上量');
  assert.deepEqual(m.land.pending.map(x => [x.key, x.n]), [['overdue', 1], ['near', 1]]);
  assert.equal(m.grow.n, 3);
  assert.deepEqual(m.grow.pending.map(x => [x.key, x.n]), [['resource', 2], ['crs', 0], ['ledgerP0', 8]]);
  assert.equal(m.tone(0), 'ok');
  assert.equal(m.tone(2), 'warn');
  assert.equal(m.tone(3), 'bad');
  assert.equal(m.tone(null), 'na');

  const off = M.stageMetrics({ now: NOW, pplRows: null, profileKeys: null, ledgerP0: null, resourceAlerts: null, crsGaps: null, touch: null });
  assert.equal(off.discover.n, null, 'PPL 关闭：主指标 —');
  assert.equal(off.discover.pending[1].n, null, '无触达源：—');
  assert.equal(off.grow.pending[0].n, null);
  assert.equal(off.land.n, null);

  const noTouch = M.stageMetrics({ now: NOW, pplRows: rows, touch: null });
  assert.equal(noTouch.discover.pending[1].n, null, '触达索引缺失时不显示 0');
});

test('actionItems：签约逾期按项目保留、台账 P0 同客户合并、证据与按钮', () => {
  const rows = [
    row({ key: '重工', customerName: '示例客户庚', projectId: 1, projectName: '同心云二期', projectPrice: 3e7, expectedContractDate: ymd(-397) }),
    row({ key: '重工', customerName: '示例客户庚', projectId: 2, projectName: '协同平台', projectPrice: 1, expectedContractDate: ymd(-1600) }),
    row({ key: '示例客户戊', customerName: '上海示例客户戊', projectId: 3, projectName: 'FY27 网络服务', projectPrice: 1e6, expectedContractDate: ymd(-200) }),
    row({ key: '示例客户戊', customerName: '上海示例客户戊', projectId: 4, projectName: '近期待签', projectPrice: 2e6, expectedContractDate: ymd(9) })
  ];
  const ledger = [
    { pri: 'P0', cust: '示例客户戊', title: '核对报备额度', age: 28, owner: '负责人丙', kind: '承诺停滞' },
    { pri: 'P0', cust: '示例客户戊', title: '补环境清单', age: 34, owner: '负责人丙', kind: '承诺停滞' },
    { pri: 'P0', cust: '示例客户甲', title: '确认交付排期', age: 33, owner: '张立', kind: '承诺停滞' },
    { pri: 'P1', cust: '示例客户甲', title: '低优先事项', age: 8, owner: '张立' }
  ];
  const res = M.actionItems({
    now: NOW, pplRows: rows, ledgerActions: ledger, cap: 10,
    resourceAlerts: [], crsGaps: [], inbound: [], customers: [], touch: null,
    thresholds: { freshDays: 9999 }
  });
  const reasons = res.items.map(x => x.reason);
  assert.equal(res.total, 6, '3 条逾期 + 1 条预警 + 2 个客户台账（P0 同客户合并）');
  assert.equal(reasons.filter(r => r === 'contractOverdue').length, 3, '不同项目不合并');
  assert.equal(reasons.filter(r => r === 'contractNear').length, 1);
  assert.equal(reasons.filter(r => r === 'ledgerP0').length, 2);
  const bz = res.items.find(x => x.reason === 'ledgerP0' && x.cust === '示例客户戊');
  assert.equal(bz.more, 1, '同客户第二条合并计数');
  const od = res.items.find(x => x.projectId === 1 || x.title === '同心云二期');
  assert.equal(od.tone, 'red');
  assert.match(od.evidence, /3,000 万 · 逾期 397 天/);
  assert.equal(od.act, '看客户');
  assert.equal(bz.act, '看研判');
});

test('actionItems：高价值客户触达停滞与收入异动按阈值触发', () => {
  const customers = [
    { key: '甲', lmGaap: 2e6, gaapD: 1e5, gaapDRate: 0.05 },
    { key: '乙', lmGaap: 6e4, gaapD: -40, gaapDRate: -0.3 },
    { key: '丙', lmGaap: 3e4, gaapD: 0, gaapDRate: -0.5 }
  ];
  const touch = {
    甲: [{ atMs: NOW - 40 * DAY, source: '群活跃', title: '客户群' }],
    乙: [{ atMs: NOW - 2 * DAY, source: '群活跃', title: '客户群' }],
    丙: [{ atMs: NOW - 40 * DAY, source: '群活跃', title: '客户群' }]
  };
  const r = M.actionItems({ now: NOW, pplRows: [], ledgerActions: [], resourceAlerts: [], crsGaps: [], inbound: [], customers, touch, thresholds: { freshDays: 9999 } });
  const stale = r.items.filter(x => x.reason === 'touchStale');
  assert.deepEqual(stale.map(x => x.key), ['甲'], '乙触达新、丙 GAAP 不足 5 万');
  assert.equal(r.items.filter(x => x.reason === 'revenueDrop').length, 0, '甲环比为正');
  const r2 = M.actionItems({
    now: NOW, customers: [{ key: '乙', lmGaap: 6e4, gaapD: -40000, gaapDRate: -0.25 }],
    pplRows: [], ledgerActions: [], resourceAlerts: [], crsGaps: [], inbound: [],
    touch: { 乙: [{ atMs: NOW - DAY, source: '群活跃', title: 'x' }] }
  });
  assert.equal(r2.items.length, 0, '收入异动要求上月 GAAP ≥ 10 万');
});

test('actionItems：资源周降按客户合并；CRS 缺口按客户×模型；来信按客户合并', () => {
  const usage = [
    { key: '示例客户戊', name: '上海示例客户戊', wowAlert: ['ecs'], wow: { ecs: { p: -0.26, d: -11787 } } },
    { key: '示例客户戊', name: '上海示例客户戊', wowAlert: ['cloud'], wow: { cloud: { p: -0.12, d: -368 } } },
    { key: '示例客户辛', name: '示例客户辛', wowAlert: ['net'], wow: { net: { p: -0.15, d: -20 } } }
  ];
  const gaps = [{ key: '示例客户甲', model: 'qwen-max' }, { key: '示例客户甲', model: 'qwen-plus' }];
  const inbound = [
    { key: '示例客户癸', customer: '示例客户丁', need: '是否参与', at: NOW - 3 * DAY, groupName: 'TokenHub' },
    { key: '示例客户癸', customer: '示例客户丁', need: '续聊', at: NOW - 2 * DAY, groupName: 'TokenHub' }
  ];
  const r = M.actionItems({ now: NOW, pplRows: [], ledgerActions: [], resourceAlerts: usage, crsGaps: gaps, inbound, customers: [], touch: null });
  const resItem = r.items.filter(x => x.reason === 'resourceDrop');
  assert.equal(resItem.length, 2, '同客户多件合并');
  assert.match(resItem[0].title, /2 项周环比下降/);
  assert.match(resItem[0].evidence, /ECS -26%（-11787 核）/);
  assert.equal(r.items.filter(x => x.reason === 'crsGap').length, 2);
  assert.equal(r.items.filter(x => x.reason === 'inbound').length, 1, '同客户来信合并');
  assert.equal(r.items.find(x => x.reason === 'inbound').more, 1);
});

test('actionItems：每个有数据规则至少一条，其余按优先级补满并封顶', () => {
  const ledger = [];
  for (let i = 0; i < 8; i++) ledger.push({ pri: 'P0', cust: '客' + i, title: 'P0-' + i, age: 20 + i, owner: '人' + i });
  const rows = [
    row({ key: 'A', customerName: 'A', projectId: 10, projectName: '逾期1', expectedContractDate: ymd(-90) }),
    row({ key: 'B', customerName: 'B', projectId: 11, projectName: '逾期2', expectedContractDate: ymd(-30) }),
    row({ key: 'C', customerName: 'C', projectId: 12, projectName: '逾期3', expectedContractDate: ymd(-1) })
  ];
  const usage = [];
  for (let i = 0; i < 6; i++) usage.push({ key: 'R' + i, name: 'R' + i, wowAlert: ['ecs'], wow: { ecs: { p: -0.02, d: -2 } } });
  const r = M.actionItems({
    now: NOW, pplRows: rows, ledgerActions: ledger, resourceAlerts: usage,
    crsGaps: [], inbound: [{ key: 'I', customer: 'I', need: 'x', at: NOW - DAY }], customers: [], touch: null, cap: 10,
    thresholds: { freshDays: 9999 }
  });
  assert.equal(r.items.length, 10);
  assert.equal(r.total, 18);
  assert.equal(r.hidden, 8);
  const set = new Set(r.items.map(x => x.reason));
  ['ledgerP0', 'contractOverdue', 'resourceDrop', 'inbound'].forEach(k => assert.ok(set.has(k), '覆盖规则 ' + k));
  assert.equal(r.items.filter(x => x.reason === 'ledgerP0').length, 7, '覆盖各规则后，剩余名额按优先级先补台账');
});

test('actionItems：信号超过 30 天不进本周关注（老事项留给阶段轴 / 台账 / 客户卡）', () => {
  const rows = [
    row({ key: '旧', customerName: '旧', projectId: 1, projectName: '逾期31', expectedContractDate: ymd(-31) }),
    row({ key: '新', customerName: '新', projectId: 2, projectName: '逾期30', expectedContractDate: ymd(-30) }),
    row({ key: '近', customerName: '近', projectId: 3, projectName: '待签', expectedContractDate: ymd(5) })
  ];
  const ledger = [
    { pri: 'P0', cust: '久', title: '停滞 31 天', age: 31 },
    { pri: 'P0', cust: '临', title: '停滞 30 天', age: 30 }
  ];
  const inbound = [
    { key: '旧信', customer: '旧信', need: 'x', at: NOW - 31 * DAY },
    { key: '新信', customer: '新信', need: 'y', at: NOW - 29 * DAY }
  ];
  const gaps = [
    { key: '旧缺口', model: 'm', at: ymd(-31) },
    { key: '无日期缺口', model: 'm' }
  ];
  const touch = {
    僵: [{ atMs: NOW - 35 * DAY, source: '群活跃', title: 'x' }],
    醒: [{ atMs: NOW - 25 * DAY, source: '群活跃', title: 'y' }]
  };
  const customers = [
    { key: '僵', lmGaap: 2e5 }, { key: '醒', lmGaap: 2e5 }
  ];
  const r = M.actionItems({ now: NOW, pplRows: rows, ledgerActions: ledger, resourceAlerts: [],
    crsGaps: gaps, inbound, customers, touch });
  const got = r.items.map(x => (x.reason + ':' + x.title));
  assert.deepEqual(got.filter(x => x.startsWith('contractOverdue')), ['contractOverdue:逾期30'], '逾期 31 天不再进本周');
  assert.deepEqual(got.filter(x => x.startsWith('contractNear')), ['contractNear:待签'], '临近签约保留');
  assert.deepEqual(got.filter(x => x.startsWith('ledgerP0')), ['ledgerP0:停滞 30 天'], '台账停滞 >30 天不再进本周');
  assert.deepEqual(got.filter(x => x.startsWith('inbound')), ['inbound:y'], '来信 >30 天不再进本周');
  assert.deepEqual(got.filter(x => x.startsWith('crsGap')), ['crsGap:m 未报备'], '缺口按诉求时间过滤，无日期无法判定则保留');
  assert.deepEqual(got.filter(x => x.startsWith('touchStale')), ['touchStale:最近触达 25 天前'], '触达只看 22–30 天窗口，超过 30 天视为休眠');
});

test('attentionOf：权重求和、封顶 100、只返回命中的原因', () => {
  assert.equal(M.attentionOf({}).score, 0);
  const a = M.attentionOf({ contractDue: true, resourceDrop: true, touchStale: true, ledgerP0: true });
  assert.equal(a.score, 100, '40+25+20+20 封顶 100');
  assert.equal(a.reasons.length, 4);
  const b = M.attentionOf({ inbound: true, revenueDrop: true });
  assert.equal(b.score, 25);
  assert.deepEqual(b.reasons.map(x => x.t), ['来信未立项', '收入异动']);
});

test('fmtWan / daysUntil：金额口径与签约日（本地日粒度）', () => {
  assert.equal(M.fmtWan(0), '—');
  assert.equal(M.fmtWan(30000000), '3,000 万');
  assert.equal(M.fmtWan(5000), '5,000 元');
  assert.equal(M.daysUntil(ymd(0), NOW), 0);
  assert.equal(M.daysUntil(ymd(-3), NOW), -3);
  assert.equal(M.daysUntil('', NOW), null);
});
