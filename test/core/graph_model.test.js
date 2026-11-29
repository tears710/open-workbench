'use strict';
/* 统一关系图谱模型（assets/models/graph-model.js）：三视图派生 + 实体360
 * 生效图 fixture 经 ONTOLOGY.build(src) 产出（与服务端管线同一语义层），再喂 graph-model。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const GM = require('../../assets/models/graph-model');
const ONTOLOGY = require('../../assets/models/ontology-model');

const SRC = {
  okr: {
    user: { nick: '示例昵称', name: '示例用户(示例昵称)', job: '行业顾问', dept: '示例云集团-公共云业务-解决方案部', avatarUrl: '' },
    objectives: [{ idx: 'O1', title: '目标一', progress: 0.42, keyResults: [{}, {}] }, { idx: 'O2', title: '目标二', progress: 1, keyResults: [] }],
    totals: { verdicts: { '推进中': 7, '达成': 1, '风险': 1 } }
  },
  pool: [{ ecid: 'E1', cid: 101, name: '示例客户甲' }],
  ppl: { rows: [
    { projectName: 'P1', customerName: '示例客户甲', ecid: 'E1', cid: 101, projectStage: 6, projectStageNameCn: '开始上量', projectPrice: 2000000, businessManager: '负责人甲' },
    { projectName: 'P2', customerName: '示例客户甲', ecid: 'E1', cid: 101, projectStage: 1, projectStageNameCn: '潜在商机', projectPrice: 1000000, businessManager: '负责人甲' },
    { projectName: 'P3', customerName: '示例信息股份有限公司', cid: 102, projectStage: 3, projectStageNameCn: '技术方案', projectPrice: 500000, businessManager: '' },
    { projectName: 'P4', customerName: '示例客户乙集团股份有限公司', cid: 103, projectStage: 12, projectStageNameCn: '项目赢单', projectPrice: 30000000, businessManager: '负责人乙' }
  ] },
  relations: { rows: [
    { id: 'r1', name: '张三', nick: '阿三', roles: ['PDSA'], domain: '数据库', met: '已对接', hasMet: true },
    { id: 'r2', name: '李四', roles: ['PD', 'TAM'], domain: '可观测', met: '未对接', hasMet: false },
    { id: 'r3', name: '王五', roles: ['PDSA'], domain: '', met: '未对接', hasMet: false }
  ] },
  worklog: { customers: [
    { name: '示例客户甲', count: 12, stages: {}, lastAt: '2026-10-10' },
    { name: '示例客户丁', count: 3, stages: {}, lastAt: '2026-10-12' },
    { name: '示例信息', count: 7, stages: {}, lastAt: '2026-09-01' }
  ] },
  alias: { customers: {}, ignore: [] },
  im: {
    persons: [{ id: 'person:wx:w1', name: '王芳', platform: 'wechat', role: 'contact', org: '示例客户甲集团' }],
    groups: [
      { id: 'group:dt:cidA', platform: 'dingtalk', name: '钉钉对接群', memberCount: 12, msgCount7: 42, awaiting: 2, custKeys: ['示例客户甲'] },
      { id: 'group:wx:r1', platform: 'wechat', name: '微信项目群', memberCount: 5, msgCount7: 20, awaiting: 3, msgAll: 31, msgD30: 9, mineAll: 2, custKeys: ['示例客户甲'], custStatus: 'confirmed' }
    ],
    activeIn: [{ person: 'person:wx:w1', group: 'group:wx:r1', basis: 'inferred', source: 'wechat', msgCount7: 9 }],
    belongsTo: [{ person: 'person:wx:w1', org: '示例客户甲集团', basis: 'inferred', source: 'wechat' }]
  }
};

function eff() { const g = ONTOLOGY.build(SRC); return { objects: g.objects, links: g.links, unresolved: g.unresolved }; }
const linkCount = (v, k) => v.links.filter(l => l.k === k).length;

test('starView：客户聚合 · BE 中转 · 直客直连 · 触达连回与未入管线标记', () => {
  const v = GM.starView(eff());
  assert.equal(v.ok, true);
  const custs = v.nodes.filter(n => n.kind === 'cust');
  assert.equal(custs.length, 3, '商机聚合为 3 客户节点');
  const zq = custs.find(n => n.name === '示例客户甲');
  assert.equal(zq.wan, 300, '两项目管线求和（万）');
  assert.equal(zq.stageName, '开始上量');
  assert.equal(zq.touched, 12, '台账「示例客户甲」连回');
  assert.equal(zq.drawerKey, null);
  const zf = custs.find(n => n.fullName === '示例信息股份有限公司');
  assert.equal(zf.touched, 7);
  assert.equal(zf.bes.length, 0, '无 BE 客户直连');

  const bes = v.nodes.filter(n => n.kind === 'be');
  assert.equal(bes.length, 2);
  assert.equal(bes.find(n => n.name === '负责人甲').wan, 300);

  assert.equal(linkCount(v, 'own'), 2);
  assert.equal(linkCount(v, 'lead'), 2);
  assert.equal(linkCount(v, 'direct'), 1);
  assert.equal(linkCount(v, 'col'), 3);
  assert.equal(linkCount(v, 'grp'), 0, '默认不带群层');

  const sq = custs.find(n => n.fullName === '示例客户乙集团股份有限公司');
  assert.ok(zq.r < sq.r && zq.r > zf.r, '半径随管线额单调');

  assert.equal(v.stats.cust, 3);
  assert.equal(v.stats.pipelineWan, 3350);
  assert.equal(v.stats.col, 3);
  assert.equal(v.stats.met, 1);
  assert.equal(v.stats.joinHit, 2, '示例客户甲/示例信息 连回，示例客户丁未入管线');
  assert.equal(v.stats.unresolved, 1);

  assert.equal(v.touches.length, 3);
  assert.equal(v.touches[0].name, '示例客户丁');
  assert.equal(v.touches[0].inPipe, false, '未入管线只进右栏');
  assert.equal(v.touches[2].name, '示例信息');

  assert.deepEqual(v.salesRank, [{ name: '负责人乙', wan: 3000, custs: 1 }, { name: '负责人甲', wan: 300, custs: 1 }]);
  assert.equal(v.directCusts, 1);
  assert.equal(v.directWan, 50);

  assert.deepEqual(v.me.deptChain.map(d => d.t), ['解决方案架构部', 'Maaster SA', 'AI企业三部SA', '山东']);
  assert.equal(v.me.okr[0].progress, 42, '0-1 量纲折算百分数');
  assert.equal(v.me.okr[1].progress, 100);
  assert.deepEqual(v.me.verdicts, [{ label: '推进中', count: 7 }, { label: '达成', count: 1 }, { label: '风险', count: 1 }]);

  const chips = {};
  v.roleChips.forEach(c => { chips[c.role] = c.count; });
  assert.equal(chips.PDSA, 2);
  assert.equal(chips.PD, 1);
  assert.equal(chips.TAM, 1);
  assert.equal(v.relTop[0].name, '张三', '已对接置顶');
  assert.deepEqual(v.buckets.map(b => b.count), [0, 1, 1, 1]);

  assert.equal(v.im.groupsCount, 2);
  assert.equal(v.im.groups[0].id, 'group:wx:r1', '@我待回多的群置顶');
  assert.equal(v.im.groups[0].awaiting, 3);
  assert.ok(v.im.personsCount >= 7);
});

test('starView 群层：群节点 + grp 边 + bindsCustomer→gcust 边；缺本体 ok=false', () => {
  const v = GM.starView(eff(), { groups: 'all', groupCap: 10 });
  const gs = v.nodes.filter(n => n.kind === 'group');
  assert.equal(gs.length, 2);
  assert.equal(linkCount(v, 'grp'), 2);
  const gc = v.links.filter(l => l.k === 'gcust');
  assert.equal(gc.length, 2, '两群经本体边连到客户');
  assert.ok(gc.every(l => l.t === 'c:E1'), '目标为 ECID 客户视图节点');
  const wxg = gs.find(n => n.id === 'group:wx:r1');
  assert.equal(wxg.hot, true, '@我待回热态');
  assert.equal(v.stats.groups, 2);
  assert.equal(v.stats.awaiting, 2);
  assert.equal(v.stats.bound, 2, '两群都绑定了客户');
  assert.ok(gs.every(n => n.bound === true && n.data.custs[0] === '示例客户甲'), '群节点带绑定客户名');
  assert.equal(GM.starView(eff(), { groups: 'bound', groupCap: 10 }).nodes.filter(n => n.kind === 'group').length, 2, '仅客户绑定模式');

  const none = GM.starView({ objects: {}, links: [], unresolved: [] });
  assert.equal(none.ok, false);
  assert.deepEqual(none.missing, ['ontology']);
  assert.equal(GM.starView(null).ok, false);
});

test('starView 群层排序：绑定客户优先于 @我多的未绑定群，未绑定标 bound=false', () => {
  const src = Object.assign({}, SRC, {
    im: Object.assign({}, SRC.im, {
      groups: SRC.im.groups.concat([{ id: 'group:wx:r9', platform: 'wechat', name: '无主群', memberCount: 3, msgCount7: 99, awaiting: 9, custKeys: [] }])
    })
  });
  const g = ONTOLOGY.build(src);
  const e = { objects: g.objects, links: g.links, unresolved: g.unresolved };
  const capped = GM.starView(e, { groups: 'all', groupCap: 2 });
  const ids = capped.nodes.filter(n => n.kind === 'group').map(n => n.id);
  assert.ok(ids.indexOf('group:wx:r9') < 0, '上限截断时先掉未绑定群');
  assert.equal(capped.stats.bound, 2);

  const all = GM.starView(e, { groups: 'all', groupCap: 3 });
  const loose = all.nodes.find(n => n.id === 'group:wx:r9');
  assert.equal(loose.bound, false, '未绑定群标 bound=false（引擎虚边弱化）');
  assert.equal(loose.data.awaiting, 9);
});

test('bindsCustomer：人工绑定 confirmed 优先，未解析不伪造边', () => {
  const g = ONTOLOGY.build(SRC);
  const bc = g.links.filter(l => l.type === 'bindsCustomer');
  const wx = bc.filter(l => l.source === 'wechat')[0];
  assert.equal(wx.basis, 'confirmed', 'custStatus=confirmed 人工绑定');
  const dt = bc.filter(l => l.source === 'dingtalk')[0];
  assert.equal(dt.basis, 'aligned', '别名精确命中');
  const nores = ONTOLOGY.build(Object.assign({}, SRC, {
    im: Object.assign({}, SRC.im, { groups: [{ id: 'group:wx:r9', platform: 'wechat', name: '无主群', custKeys: ['不存在的客户名'] }] })
  }));
  assert.equal(nores.links.filter(l => l.type === 'bindsCustomer').length, 0, '解析不出不伪造');
  assert.deepEqual(nores.objects['group:wx:r9'].custKeys, ['不存在的客户名'], 'custKeys 留在对象');
});

test('wxRadialView：平台过滤 · 范围筛选 · live 覆盖 · 人外环 · 客户下拉', () => {
  const e = eff();
  const v = GM.wxRadialView(e, { scope: 'related', peopleTop: 40 });
  assert.equal(v.ok, true);
  const kinds = {};
  v.nodes.forEach(n => { kinds[n.kind] = (kinds[n.kind] || 0) + 1; });
  assert.equal(kinds.me, 1);
  assert.equal(kinds.cust, 1, '客户内环经本体边');
  assert.equal(kinds.group, 1, 'related 只含已绑定微信群');
  assert.equal(kinds.person, 1, 'activeIn 人外环');
  assert.equal(linkCount(v, 'gcust'), 1);
  assert.equal(linkCount(v, 'gme'), 1, '我发言过的群连我');
  assert.equal(linkCount(v, 'pgrp'), 1);
  assert.equal(v.stats.awaiting, 1);

  const custSel = GM.wxRadialView(e, { scope: 'all', cust: '示例客户甲' });
  assert.equal(custSel.stats.groups, 1, '客户筛选命中');
  const none = GM.wxRadialView(e, { scope: 'all', cust: '无此客户' });
  assert.equal(none.stats.groups, 0);

  const noPeople = GM.wxRadialView(e, { scope: 'all', peopleTop: 0 });
  assert.equal(noPeople.nodes.filter(n => n.kind === 'person').length, 0);

  /* live 覆盖：分钟级热态与权重，不改节点身份 */
  const liveV = GM.wxRadialView(e, {
    scope: 'all', peopleTop: 10,
    wxLive: [{ id: 'r1', custKeys: ['示例客户甲'], atMe: { all: 5, unreplied: true }, msg: { all: 40, d30: 12 }, mine: { all: 3 }, memberCount: 6, unread: 2 }]
  });
  const g1 = liveV.nodes.find(n => n.id === 'group:wx:r1');
  assert.equal(g1.hot, true);
  assert.equal(g1.data.awaiting, 5);
  assert.equal(g1.data.msgAll, 40);
  assert.equal(g1.data.memberCount, 6);
  assert.equal(g1.data.unread, 2);
  const gmeLive = liveV.links.filter(l => l.k === 'gme')[0];
  assert.ok(gmeLive.w > 0);
  assert.equal(liveV.stats.cust, 1);

  /* 群对象无 custKeys 时 related 为空 → related 范围 0 行 */
  const bare = GM.wxRadialView({ objects: { 'person:me': { id: 'person:me', type: 'person', role: 'me', name: '我' } }, links: [], unresolved: [] }, {});
  assert.equal(bare.ok, true);
  assert.equal(bare.stats.groups, 0);
});

test('entity360：客户/群/人的聚合 KPI 与关系分组', () => {
  const e = eff();
  const c = GM.entity360(e, 'customer:E1');
  assert.ok(c);
  const kv = {};
  c.kpi.forEach(x => { kv[x.label] = x.value; });
  assert.equal(kv['项目金额'], '¥300 万');
  assert.equal(kv['项目数'], 2);
  assert.equal(kv['最深阶段'], '开始上量');
  assert.equal(kv['触达'], '12 · 10-10');
  assert.equal(kv['相关群'], 2);
  assert.equal(kv['负责人'], '负责人甲');

  const gp = GM.entity360(e, 'group:wx:r1');
  const gkv = {};
  gp.kpi.forEach(x => { gkv[x.label] = x.value; });
  assert.equal(gkv['绑定客户'], '示例客户甲');
  assert.equal(gkv['@我待回'], 3);
  assert.equal(gkv['活跃人数'], 1);
  assert.equal(gp.links.activeIn.length, 1);

  const p = GM.entity360(e, 'person:wx:w1');
  const pkv = {};
  p.kpi.forEach(x => { pkv[x.label] = x.value; });
  assert.equal(pkv['活跃群'], 1);
  assert.equal(pkv['机构'], '示例客户甲集团');

  assert.equal(GM.entity360(e, 'customer:none'), null);
});

test('asGraph：数组形态（桥响应）与 map 形态（物化 JS）等价', () => {
  const mapForm = eff();
  const arrForm = { objects: Object.values(mapForm.objects), links: mapForm.links, unresolved: mapForm.unresolved };
  const a = GM.starView(mapForm);
  const b = GM.starView(arrForm);
  assert.equal(a.stats.cust, b.stats.cust);
  assert.equal(a.nodes.length, b.nodes.length);
  assert.equal(GM.asGraph(null), null);
  assert.equal(GM.asGraph({}), null, '无 objects 返 null');
});
