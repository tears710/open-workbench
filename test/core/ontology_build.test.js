'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const config = require(path.join(root, 'scripts', 'lib', 'config'));
const ONTOLOGY = require(path.join(root, 'assets', 'models', 'ontology-model'));
const dtAdapter = require(path.join(root, 'scripts', 'lib', 'ontology', 'adapters', 'dingtalk'));
const wxAdapter = require(path.join(root, 'scripts', 'lib', 'ontology', 'adapters', 'wxdump'));
const { normalize } = require(path.join(root, 'scripts', 'lib', 'ontology', 'normalize'));
const ontologyCli = require(path.join(root, 'scripts', 'lib', 'ontology', 'index.js'));

/* 临时仓库 ROOT：index.build 读 data/ 快照、写物化产物（config.ROOT 动态解析） */
function withRoot(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-ontology-'));
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  for (const [rel, content] of Object.entries(files || {})) {
    const fp = path.join(dir, rel);
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    fs.writeFileSync(fp, content);
  }
  const prev = config.ROOT;
  config.ROOT = dir;
  t.after(() => { config.ROOT = prev; fs.rmSync(dir, { recursive: true, force: true }); });
  return dir;
}

const DT_FIXTURE = {
  groups: [
    { id: 'cidA', name: '客户甲·对接群', memberCount: 12, custKeys: ['客户甲'] },
    { id: 'cidB', name: '内部·交付同步', memberCount: 30, custKeys: [] }
  ],
  conversations: [
    { id: 'cidA', name: '客户甲·对接群', single: false, msgCount: 42, lastMsgAt: '2026-10-16 12:00' },
    { id: 'cidC', name: '张伟', single: true, msgCount: 5, lastMsgAt: '2026-10-15 09:00' }
  ],
  todos: [{ convId: 'cidA', convName: '客户甲·对接群' }, { convId: 'cidA', convName: '客户甲·对接群' }],
  btes: [{ name: '李静', note: 'BTE · 商务经理' }]
};

test('钉钉适配器：群带 awaiting/msgCount7，人含 BTE 与单聊', () => {
  const pack = dtAdapter.build(DT_FIXTURE);
  assert.equal(pack.groups.length, 2);
  const gA = pack.groups.filter(g => g.id === 'group:dt:cidA')[0];
  assert.equal(gA.awaiting, 2);
  assert.equal(gA.msgCount7, 42);
  assert.deepEqual(gA.custKeys, ['客户甲']);
  const names = pack.persons.map(p => p.name);
  assert.ok(names.includes('李静'));
  assert.ok(names.includes('张伟'));
  assert.equal(dtAdapter.build(null).groups.length, 0);
});

test('wxdump 适配器：graph 解析 / CSV 兜底 / 不支持版本', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wxadp-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'graph_data.json'), JSON.stringify({
    version: '4',
    nodes: [
      { id: 'wxid_a', name: '王芳', type: 'person', org: '客户甲集团' },
      { id: 'room1', name: '客户甲项目群', type: 'group', memberCount: 8, metrics: { msg7: 33, atMe: 2 } },
      { id: 'org1', name: '客户甲集团', type: '机构' }
    ],
    links: [{ source: 'wxid_a', target: 'room1', type: 'member' }]
  }));
  const g = wxAdapter.load(dir);
  assert.equal(g.persons.length, 1);
  assert.equal(g.groups[0].id, 'group:wx:room1');
  assert.equal(g.groups[0].msgCount7, 33);
  assert.equal(g.groups[0].awaiting, 2);
  assert.equal(g.activeIn.length, 1);
  assert.equal(g.activeIn[0].person, 'person:wx:wxid_a');

  /* CSV 兜底 */
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'wxadp-csv-'));
  t.after(() => fs.rmSync(dir2, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir2, 'export'));
  fs.writeFileSync(path.join(dir2, 'export', '群清单.csv'), '群名,人数\n"甲,乙 联合群",9\n生活群,4\n');
  fs.writeFileSync(path.join(dir2, 'export', '联系人.csv'), '备注,wxid\n王芳,wxid_a\n');
  const fb = wxAdapter.load(dir2);
  assert.equal(fb.fallback, true);
  assert.equal(fb.groups.length, 2);
  assert.equal(fb.groups[0].name, '甲,乙 联合群', 'CSV 引号内逗号不拆列');
  assert.equal(fb.persons[0].id, 'person:wx:wxid_a');

  /* 不支持版本 */
  const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'wxadp-bad-'));
  t.after(() => fs.rmSync(dir3, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir3, 'graph_data.json'), JSON.stringify({ hello: 1 }));
  assert.equal(wxAdapter.load(dir3).unsupported, true);
});

test('mergeLive：wechat.js 绑定与活统计并入 wx 群；快照缺失保持原值', () => {
  const pack = { groups: [
    { id: 'group:wx:room1', platform: 'wechat', name: '项目群', memberCount: 6, msgCount7: 3, lastMsgAt: '', awaiting: 1, tags: [] },
    { id: 'group:wx:room2', platform: 'wechat', name: '无绑定群', memberCount: 2, msgCount7: 0, lastMsgAt: '', awaiting: 0, tags: [] }
  ] };
  const snap = { updatedAt: 'x', groups: [
    { id: 'room1', custKeys: ['客户甲'], atMe: { all: 4, unreplied: true }, msg: { d7: 1, d30: 9, dWin: 9, all: 31 } },
    { id: 'room2', custKeys: [], atMe: { all: 2, unreplied: false }, msg: { all: 5 } }
  ] };
  const r = wxAdapter.mergeLive(JSON.parse(JSON.stringify(pack)), snap);
  assert.deepEqual(r.groups[0].custKeys, ['客户甲']);
  assert.equal(r.groups[0].awaiting, 4, '未回复时 awaiting=@我累计');
  assert.equal(r.groups[0].msgAll, 31);
  assert.equal(r.groups[0].msgD30, 9);
  assert.equal(r.groups[1].awaiting, 0, '已回复清零');
  assert.equal(r.groups[1].custKeys.length, 0);
  assert.equal(wxAdapter.mergeLive(pack, null).groups[0].awaiting, 1, '快照缺失不改写');
});

test('归一：别名 confirmed > 全名 aligned > 立户；activeIn 随合并重定向', () => {
  const r = normalize({
    dt: { persons: [{ name: '张伟', role: 'contact', platform: 'dingtalk' }, { name: '李静', role: 'bte', platform: 'dingtalk' }], groups: [] },
    wx: {
      persons: [{ id: 'person:wx:w1', name: '伟哥', platform: 'wechat', org: '客户甲' }, { id: 'person:wx:w2', name: '张伟', platform: 'wechat' }],
      groups: [],
      activeIn: [{ person: 'person:wx:w1', group: 'group:wx:r1', basis: 'inferred', source: 'wechat', msgCount7: 5 },
        { person: 'person:wx:w2', group: 'group:wx:r1', basis: 'inferred', source: 'wechat' }],
      belongsTo: []
    },
    relationsRows: [{ id: 'r1', name: '张伟', nick: '小伟', roles: ['SA'] }],
    alias: { persons: { '伟哥': '张伟' } }
  });
  const ids = r.im.persons.map(p => p.id);
  assert.ok(ids.includes('person:rel:r1'), '关系表人立 rel 户');
  assert.equal(ids.filter(x => x === 'person:wx:w2').length, 0, 'wx 张伟全名命中已并入 rel 户');
  const zw = r.im.persons.filter(p => p.id === 'person:rel:r1')[0];
  assert.equal(zw.wxId, 'w2');
  assert.ok(r.report.merged.some(m => m.basis === 'confirmed' && m.from === 'person:wx:w1'), '别名合并 confirmed');
  assert.ok(r.report.merged.some(m => m.basis === 'aligned'), '全名合并 aligned');
  /* w1 并入 rel:r1 后 activeIn 重定向 */
  assert.ok(r.im.activeIn.every(a => a.person === 'person:rel:r1'), 'activeIn 全部指向归一后 id');
});

test('端到端 build：钉钉在 + 微信过门禁 → 物化双产物；钉钉缺快照 → 源状态降级', (t) => {
  const wxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wxgraph-'));
  t.after(() => fs.rmSync(wxDir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(wxDir, 'graph_data.json'), JSON.stringify({
    generatedAt: new Date().toISOString(),
    nodes: Array.from({ length: 60 }, (_, i) => ({ id: 'w' + i, name: '微友' + i, type: 'person' }))
      .concat([{ id: 'room9', name: '微信项目群', type: 'group', memberCount: 6 }]),
    links: Array.from({ length: 60 }, (_, i) => ({ source: 'w0', target: 'w' + i, type: 'member' }))
  }));

  const dir = withRoot(t, {
    'data/dingtalk.json': JSON.stringify(DT_FIXTURE),
    'data/relations.json': JSON.stringify({ rows: [{ id: 'r1', name: '张伟', nick: '小伟', roles: ['SA'] }] }),
    'data/entity_alias.js': 'window.__ENTITY_ALIAS__={"customers":{},"ignore":[]};',
    'data/okr.json': JSON.stringify({ user: { nick: '我' }, objectives: [] })
  });
  const stat = ontologyCli.build({ cfg: { ontology: { wechatDir: wxDir, maxAgeDays: 7 } } });
  assert.equal(stat.ok, true);
  assert.equal(stat.sourceStatus.dingtalk.ok, true);
  /* 预检进程探测依赖本机真实环境：微信源两种结局都接受，但必须有结论 */
  assert.equal(typeof stat.sourceStatus.wechat.ok, 'boolean');

  const summary = fs.readFileSync(path.join(dir, 'data', 'ontology.js'), 'utf8');
  assert.match(summary, /window\.__ONTOLOGY__=/);
  const graph = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'ontology_graph.json'), 'utf8'));
  const effJs = fs.readFileSync(path.join(dir, 'data', 'ontology_effective.js'), 'utf8');
  assert.match(effJs, /window\.__ONTOLOGY_EFFECTIVE__=/, '生效图 JS 物化（页面 <script> 消费）');
  const eff = JSON.parse(effJs.match(/window\.__ONTOLOGY_EFFECTIVE__=([\s\S]+);\s*$/)[1]);
  assert.ok(eff.objects && eff.links, '生效图 JS 与 json 同内容');
  const gA = graph.objects['group:dt:cidA'];
  assert.ok(gA && gA.type === 'group', '钉钉群入图');
  assert.ok(graph.links.some(l => l.type === 'memberOf' && l.to === 'group:dt:cidA' && l.from === ONTOLOGY.ME));
  assert.ok(graph.links.some(l => l.type === 'awaitingMe' && l.from === 'group:dt:cidA' && l.count === 2));
  assert.ok(graph.objects['person:rel:r1'], '协作人入图');

  /* 微信过门禁时群入图（本机无微信进程时 dataDirs 不命中，wx 会被门禁拦下——门禁正确性由 wxprecheck.test.js 覆盖） */
  if (stat.sourceStatus.wechat.ok) assert.ok(graph.objects['group:wx:room9'], '微信群入图');
});

test('客户触发构建入本体：圈选群/私聊 → bindsCustomer 与 single 会话物化', (t) => {
  const wxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wxscope-graph-'));
  t.after(() => fs.rmSync(wxDir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(wxDir, 'graph_data.json'), JSON.stringify({
    generatedAt: new Date().toISOString(),
    nodes: Array.from({ length: 60 }, (_, i) => ({ id: 'w' + i, name: '微友' + i, type: 'person' }))
      .concat([{ id: 'room1', name: '客户甲项目群', type: 'group', memberCount: 8 }]),
    links: Array.from({ length: 60 }, (_, i) => ({ source: 'w0', target: 'w' + i, type: 'member' }))
  }));

  const dir = withRoot(t, {
    'data/wechat.js': 'window.__SA_WECHAT__=' + JSON.stringify({
      updatedAt: '2026-11-27T00:00:00.000Z',
      groups: [{ id: 'room1', custKeys: [], atMe: { all: 1, unreplied: true }, msg: { d7: 2, d30: 3, all: 9 }, mine: { all: 1 }, memberCount: 8 }],
      singles: [{ id: 'wxid_a', name: '王芳', msg: { d7: 2, d30: 4, all: 8 }, lastMsgAt: 1760000000, unreplied: true, unread: 1 }]
    }) + ';',
    'tools/wechat_groups.json': JSON.stringify({
      bindings: {},
      scopes: { 客户甲: { groups: ['room1'], singles: ['wxid_a'], windowDays: 7, at: '2026-11-01T00:00:00.000Z', addedBindings: ['room1'] } }
    }),
    'data/ppl.js': 'window.__PPL__ = {"rows":[{"projectId":1,"projectName":"P1","customerName":"客户甲","cid":1,"projectStage":1,"projectStageNameCn":"潜在商机","projectPrice":100000}]};',
    'data/entity_alias.js': 'window.__ENTITY_ALIAS__={"customers":{},"ignore":[]};',
    'data/okr.json': JSON.stringify({ user: { nick: '我' }, objectives: [] })
  });
  const stat = ontologyCli.build({
    cfg: { ontology: { wechatDir: wxDir } },
    probes: { appExists: true, running: true } /* 端侧探针桩：只验构建语义，不依赖本机微信 */
  });
  assert.equal(stat.ok, true);
  assert.equal(stat.sourceStatus.wechat.ok, true);
  assert.equal(stat.sourceStatus.wechat.scopes, 1);
  assert.match(stat.sourceStatus.wechat.note, /客户构建 1/);

  const graph = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'ontology_graph.json'), 'utf8'));
  const cust = Object.keys(graph.objects).map(k => graph.objects[k]).filter(o => o.type === 'customer' && o.name === '客户甲')[0];
  assert.ok(cust, '客户在池中立户');
  const r1 = graph.objects['group:wx:room1'];
  assert.ok(r1 && r1.custKeys.indexOf('客户甲') >= 0, '圈选群落 custKeys');
  assert.ok(graph.links.some(l => l.type === 'bindsCustomer' && l.from === 'group:wx:room1' && l.to === cust.id), '群→客户边入本体');
  const single = graph.objects['group:wx:wxid_a'];
  assert.ok(single && single.single === true, '私聊合成 single 会话');
  assert.equal(single.scopeWindow, 7);
  assert.equal(single.msgWin, 2);
  assert.ok(graph.links.some(l => l.type === 'awaitingMe' && l.from === 'group:wx:wxid_a' && l.count === 1), '未回私聊进待回信号');
  assert.ok(graph.links.some(l => l.type === 'bindsCustomer' && l.from === 'group:wx:wxid_a' && l.to === cust.id));
  assert.ok(graph.links.some(l => l.type === 'activeIn' && l.to === 'group:wx:wxid_a'), '对端人活跃边入图');
});

test('快照解析：cust_profiles.js 多全局仍能读池/画像，PPL 缺 ECID 按名称归一', (t) => {
  withRoot(t, {
    'data/cust_profiles.js': [
      'window.__CUST_PROFILES__ = {"金榜苑":{"ecid":"68659367","pool":"示例大数据科技有限公司"}};',
      'window.__CUST_POOL__ = [{"name":"示例大数据科技有限公司","cid":1693483207,"ecid":"68659367"}];',
      'window.__CUST_FETCHED_AT__ = 1792453563200;',
      'window.__CUST_OWNER__ = {"empId":"123456","nick":"示例昵称"};'
    ].join('\n'),
    'data/ppl.js': 'window.__PPL__ = {"rows":[{"projectId":1,"projectName":"FY27Q4-金榜苑-千问办公","customerName":"示例大数据科技有限公司","cid":1693483207,"projectStage":1,"projectStageNameCn":"潜在商机","projectPrice":100000}]};',
    'data/entity_alias.js': 'window.__ENTITY_ALIAS__={"customers":{},"ignore":[]};'
  });
  const stat = ontologyCli.build({ cfg: { ontology: { wechatDir: '' } } });
  assert.equal(stat.ok, true);
  const graph = JSON.parse(fs.readFileSync(path.join(config.ROOT, 'data', 'ontology_graph.json'), 'utf8'));
  const c = graph.objects['customer:68659367'];
  assert.ok(c, '池客户按 ECID 立户');
  assert.equal(c.cid, 1693483207);
  assert.equal(c.profileKey, '金榜苑');
  assert.ok(!graph.objects['customer:cid:1693483207'], 'PPL 不再另立 cid 户');
  const ln = graph.links.filter(l => l.type === 'hasOpportunity' && l.from === 'customer:68659367')[0];
  assert.ok(ln && ln.basis === 'aligned', 'PPL 按名称归一为 aligned');
});

test('微信未配目录：微信源跳过且 sourceStatus 落盘，不阻塞钉钉源', (t) => {
  const dir = withRoot(t, {
    'data/dingtalk.json': JSON.stringify(DT_FIXTURE),
    'data/entity_alias.js': 'window.__ENTITY_ALIAS__={"customers":{},"ignore":[]};'
  });
  const stat = ontologyCli.build({ cfg: { ontology: { wechatDir: '' } } });
  assert.equal(stat.ok, true);
  assert.equal(stat.sourceStatus.wechat.ok, false);
  assert.match(stat.sourceStatus.wechat.note, /ontology\.wechatDir/);
  assert.equal(stat.sourceStatus.dingtalk.ok, true);
  const summary = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'ontology.js'), 'utf8').match(/window\.__ONTOLOGY__=([\s\S]+);\s*$/)[1]);
  assert.equal(summary.sourceStatus.wechat.ok, false);
  assert.ok(summary.im.groups.length >= 1, '摘要含群精选');
});

test('ontology.js im 层：link 类型与来源标注', () => {
  const g = ONTOLOGY.build({
    okr: { user: { nick: '我' }, objectives: [] },
    im: {
      persons: [{ id: 'person:wx:w1', name: '王芳', platform: 'wechat', role: 'contact' }],
      groups: [{ id: 'group:wx:r1', platform: 'wechat', name: '项目群', memberCount: 5, awaiting: 3, msgCount7: 20 }],
      activeIn: [{ person: 'person:wx:w1', group: 'group:wx:r1', basis: 'inferred', source: 'wechat', msgCount7: 9 }],
      belongsTo: [{ person: 'person:wx:w1', org: '客户甲集团', basis: 'inferred', source: 'wechat' }]
    }
  });
  assert.equal(g.objects['group:wx:r1'].type, 'group');
  assert.ok(g.links.some(l => l.type === 'memberOf' && l.source === 'wechat'));
  assert.ok(g.links.some(l => l.type === 'awaitingMe' && l.count === 3));
  assert.ok(g.links.some(l => l.type === 'activeIn' && l.msgCount7 === 9));
  assert.ok(g.links.some(l => l.type === 'belongsTo'));
  assert.ok(g.objects['org:客户甲集团'].type === 'org');
  assert.equal(g.stats.objects.group, 1);
});
