'use strict';
/* 个人本体（assets/models/ontology-model.js）：ECID 归一 · 链接可信度 · 待确认队列不伪造边 */
const test = require('node:test');
const assert = require('node:assert/strict');
const O = require('../../assets/models/ontology-model');

const ppl = { rows: [
  { projectId: 1, projectName: 'P1', customerName: '示例制造集团济南动力有限公司', cid: 101, ecid: 'E1', projectStage: 6, projectPrice: 2000000, businessManager: '负责人甲' },
  { projectId: 2, projectName: 'P2', customerName: '示例制造集团济南动力有限公司', cid: 101, ecid: 'E1', projectStage: 1, projectPrice: 1000000, businessManager: '负责人甲' },
  { projectId: 3, projectName: 'P3', customerName: '示例重型汽车集团有限公司', cid: 104, ecid: 'E4', projectStage: 3, projectPrice: 1, businessManager: '' },
  { projectId: 4, projectName: 'P4', customerName: '示例客户乙集团股份有限公司', cid: 103, projectStage: 12, projectPrice: 3, businessManager: '负责人乙' }
] };
const pool = [
  { name: '示例客户乙集团股份有限公司', cid: 103, ecid: 'E3' },
  { name: '示例客户丁有限公司', cid: 105, ecid: 'E5' }
];
const profiles = { '中国示例客户甲': { ecid: 'E4' }, '示例客户甲贸易': { ecid: 'E1' }, '示例客户乙集团': { ecid: 'E3', pool: '示例客户乙集团股份有限公司' }, '示例客户丁': { ecid: 'E5' } };
const worklog = { customers: [
  { name: '示例客户甲', count: 5, lastAt: '2026-10-10' },
  { name: '示例客户乙集团', count: 4, lastAt: '2026-10-09' },
  { name: '示例客户丁', count: 3, lastAt: '2026-10-08' },
  { name: '钉钉', count: 2, lastAt: '2026-10-07' },
  { name: '济南动力', count: 1, lastAt: '2026-10-06' }
] };
const relations = { rows: [{ id: 'r1', name: '张三', roles: ['PDSA'], hasMet: true }] };

function touched(g) {
  const out = {};
  O.linksOf(g, 'touched').forEach(l => { out[l.rawName] = { to: l.to, basis: l.basis }; });
  return out;
}

test('客户以 ECID 归一：PPL 缺 ECID 时按法人名并入客户池实体', () => {
  const g = O.build({ ppl: ppl, pool: pool, profiles: profiles });
  const c = g.objects['customer:E3'];
  assert.ok(c, '示例客户乙按池内 ECID 立户');
  assert.equal(c.cid, 103);
  assert.equal(c.profileKey, '示例客户乙集团');
  assert.equal(g.objects['customer:cid:103'], undefined, '不再以 cid 另立一户');
  const hop = O.linksOf(g, 'hasOpportunity', { from: 'customer:E3' });
  assert.equal(hop.length, 1);
  assert.equal(hop[0].basis, 'aligned', '按名称归一的商机边标对齐');
  assert.equal(O.linksOf(g, 'hasOpportunity', { from: 'customer:E1' })[0].basis, 'fact');
  assert.equal(O.linksOf(g, 'manages', { to: 'customer:E1' }).length, 1, '同一销售多商机只连一次');
});

test('触达解析：精确对齐 · 唯一候选推断 · 多候选/无候选进待确认', () => {
  const g = O.build({ ppl: ppl, pool: pool, profiles: profiles, worklog: worklog });
  const t = touched(g);
  assert.deepEqual(t['示例客户乙集团'], { to: 'customer:E3', basis: 'aligned' });
  assert.deepEqual(t['示例客户丁'], { to: 'customer:E5', basis: 'aligned' }, '不在管线也可解析');
  assert.equal(t['示例客户甲'], undefined, '两个示例客户甲候选，不连');
  const zq = g.unresolved.find(u => u.name === '示例客户甲');
  assert.equal(zq.reason, 'ambiguous');
  assert.equal(zq.candidates.length, 2);
  assert.equal(g.unresolved.find(u => u.name === '钉钉').reason, 'notFound');
  assert.deepEqual(t['济南动力'], { to: 'customer:E1', basis: 'inferred' }, '唯一互含候选 = 推断');
  assert.equal(g.stats.unresolved, 2);
});

test('别名表：人工确认优先，ignore 不进待确认', () => {
  const alias = { customers: { '示例客户甲': 'E1' }, ignore: ['钉钉'] };
  const g = O.build({ ppl: ppl, pool: pool, profiles: profiles, worklog: worklog, alias: alias });
  assert.deepEqual(touched(g)['示例客户甲'], { to: 'customer:E1', basis: 'confirmed' });
  assert.equal(g.unresolved.length, 0);
});

test('人与目标：我 · 客户销售 · 协作人只连我', () => {
  const okr = { user: { nick: '我花名' }, objectives: [{ idx: 'O1', title: 't', progress: 0.5, keyResults: [{}] }] };
  const g = O.build({ ppl: ppl, relations: relations, okr: okr });
  assert.equal(g.objects[O.ME].name, '我花名');
  assert.equal(O.linksOf(g, 'owns', { from: O.ME }).length, 1);
  assert.equal(g.objects['person:be:负责人甲'].role, 'be');
  const col = O.linksOf(g, 'collaborates');
  assert.equal(col.length, 1);
  assert.equal(col[0].from, O.ME);
  assert.ok(!g.links.some(l => l.to === 'person:rel:r1' && l.from !== O.ME), '协作人不与客户连线');
  Object.keys(O.LINK_TYPES).forEach(k => assert.ok(O.LINK_TYPES[k].source));
  g.links.forEach(l => assert.ok(O.BASIS[l.basis], '每条链接都有可信度'));
});

test('空输入：只有「我」', () => {
  const g = O.build(null);
  assert.deepEqual(Object.keys(g.objects), [O.ME]);
  assert.equal(g.links.length, 0);
});
