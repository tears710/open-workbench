'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const SCHEMA = require(path.join(root, 'assets', 'models', 'ontology-schema'));
const ONTOLOGY = require(path.join(root, 'assets', 'models', 'ontology-model'));
const overlay = require(path.join(root, 'scripts', 'lib', 'ontology', 'overlay'));
const validate = require(path.join(root, 'scripts', 'lib', 'ontology', 'validate'));
const actions = require(path.join(root, 'scripts', 'lib', 'ontology', 'actions'));
const config = require(path.join(root, 'scripts', 'lib', 'config'));
const mcpTools = require(path.join(root, 'scripts', 'lib', 'ontology-mcp', 'tools'));

function withRoot(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-overlay-'));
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

const derived = () => ({
  objects: {
    'person:me': { id: 'person:me', type: 'person', name: '我', role: 'me' },
    'person:rel:r1': { id: 'person:rel:r1', type: 'person', name: '张伟', role: 'collaborator' },
    'person:rel:r2': { id: 'person:rel:r2', type: 'person', name: '张伟丰', role: 'collaborator' },
    'customer:E1': { id: 'customer:E1', type: 'customer', name: '客户甲', ecid: 'E1' },
    'group:dt:g1': { id: 'group:dt:g1', type: 'group', name: '甲群', platform: 'dingtalk' }
  },
  links: [
    { type: 'collaborates', from: 'person:me', to: 'person:rel:r1', basis: 'fact', source: 'relations' },
    { type: 'manages', from: 'person:rel:r1', to: 'customer:E1', basis: 'fact', source: 'ppl' },
    { type: 'memberOf', from: 'person:me', to: 'group:dt:g1', basis: 'fact', source: 'dingtalk' }
  ],
  unresolved: [], stats: {}
});

test('schema 注册表：类型/链接/可信度齐备，个人层只增不覆盖', () => {
  assert.equal(Object.keys(SCHEMA.objectTypes).length, 8);
  assert.equal(Object.keys(SCHEMA.linkTypes).length, 13);
  assert.equal(Object.keys(SCHEMA.basis).length, 4);
  assert.ok(SCHEMA.constraints.some(c => c.id === 'person-name'));
  const merged = SCHEMA.mergePersonal({
    objectTypes: { battle: { label: '战役', properties: [{ key: 'name', label: '名', type: 'string', required: true }] }, person: { label: '覆盖尝试' } },
    linkTypes: { inBattle: { label: '参战', from: 'person', to: 'battle', source: 'overlay' }, manages: { label: '覆盖尝试', from: 'x', to: 'y' } },
    constraints: [{ id: 'my-rule', when: { type: 'battle' }, require: ['name'] }]
  });
  assert.ok(merged.objectTypes.battle && merged.linkTypes.inBattle && merged.constraints.some(c => c.id === 'my-rule'));
  assert.equal(merged.objectTypes.person.label, '人', '共享类型不可被个人层覆盖');
  assert.equal(merged.linkTypes.manages.from, 'person');
  /* ontology.js 消费注册表：导出面不变 */
  assert.equal(ONTOLOGY.OBJECT_TYPES.person.label, '人');
  assert.equal(ONTOLOGY.LINK_TYPES.memberOf.source, 'dingtalk');
});

test('validate：require/requireAny/enum/max/forbidSelf/forbidLink/内置端点规则', () => {
  const g = derived();
  g.objects['person:rel:r1'].name = '';
  g.objects['customer:E1'].ecid = ''; delete g.objects['customer:E1'].cid;
  g.objects['group:dt:g1'].platform = 'qq';
  g.objects['person:me2'] = { id: 'person:me2', type: 'person', name: '二号我', role: 'me' };
  g.links.push({ type: 'collaborates', from: 'person:me', to: 'person:me', basis: 'fact', source: 'x' });
  g.links.push({ type: 'manages', from: 'person:me', to: 'group:dt:g1', basis: 'fact', source: 'x' });
  g.links.push({ type: 'nope', from: 'person:me', to: 'customer:E1', basis: 'fact', source: 'x' });
  const v = validate.check(g, SCHEMA);
  const rules = v.map(x => x.rule + ':' + x.note.slice(0, 12));
  assert.ok(v.some(x => x.rule === 'person-name'));
  assert.ok(v.some(x => x.rule === 'customer-key'));
  assert.ok(v.some(x => x.rule === 'group-platform'));
  assert.ok(v.some(x => x.rule === 'me-single'));
  assert.ok(v.some(x => x.rule === 'no-self-link'));
  assert.ok(v.some(x => x.rule === 'no-person-to-group-manages'));
  assert.ok(v.some(x => x.rule === 'builtin:link-type'));
  assert.ok(rules.length >= 7);
  assert.deepEqual(validate.check(derived(), SCHEMA), [], '干净图零违例');
});

test('overlay replay：rename/assert/retract/archive 与冲突清单', (t) => {
  const dir = withRoot(t);
  const doc = overlay.load(dir);
  const d = derived();
  overlay.ensureUids(doc, Object.keys(d.objects));
  const uRel = doc.uids['person:rel:r1'], uCust = doc.uids['customer:E1'], uGone = 'udeadbeef';
  doc.ops.push(
    { op: 'entity.rename', uid: uRel, name: '张伟（台账）', at: 't1', by: 'test' },
    { op: 'link.assert', fromUid: uRel, toUid: uCust, type: 'touched', basis: 'confirmed', at: 't2', by: 'test' },
    { op: 'link.retract', fromUid: uRel, toUid: uCust, type: 'manages', at: 't3', by: 'test' },
    { op: 'entity.rename', uid: uGone, name: '幽灵', at: 't4', by: 'test' }
  );
  const r1 = overlay.replay(d, doc, SCHEMA);
  assert.equal(r1.effective.objects['person:rel:r1'].name, '张伟（台账）');
  assert.deepEqual(r1.effective.objects['person:rel:r1'].aliases, ['张伟']);
  assert.ok(r1.effective.links.some(l => l.type === 'touched' && l.source === 'overlay' && l.basis === 'confirmed'));
  assert.ok(!r1.effective.links.some(l => l.type === 'manages'));
  assert.equal(r1.conflicts.length, 1, '幽灵 uid 进冲突清单');
  assert.match(r1.conflicts[0].note, /无活对象/);
  /* 幂等：同 doc 再 replay 结果一致 */
  const r2 = overlay.replay(d, doc, SCHEMA);
  assert.deepEqual(r2.effective, r1.effective);
  /* uid 落到生效对象 */
  assert.equal(r1.effective.objects['person:rel:r1'].uid, uRel);
});

test('merge 吸收 + 源 id 漂移回退 + split 还原', (t) => {
  const dir = withRoot(t);
  const doc = overlay.load(dir);
  const d = derived();
  overlay.ensureUids(doc, Object.keys(d.objects));
  const uT = doc.uids['person:rel:r1'], uF = doc.uids['person:rel:r2'];
  doc.ops.push({ op: 'entity.merge', uid: uT, fromUid: uF, at: 't1', by: 'test' });
  const r1 = overlay.replay(d, doc, SCHEMA);
  assert.ok(!r1.effective.objects['person:rel:r2'], '被并方从生效图消失');
  assert.deepEqual(r1.effective.objects['person:rel:r1'].aliases, ['张伟丰']);
  const op = doc.ops[0];
  assert.ok(op.absorbedKeys.includes('person:rel:r2') && op.absorbedNames.includes('张伟丰'));

  /* 漂移：新一轮派生图里被并方换了 id 但名字还在 → 仍被吸收 */
  const d2 = derived();
  d2.objects['person:rel:r2x'] = Object.assign({}, d2.objects['person:rel:r2'], { id: 'person:rel:r2x' });
  delete d2.objects['person:rel:r2'];
  overlay.ensureUids(doc, Object.keys(d2.objects));
  const r2 = overlay.replay(d2, doc, SCHEMA);
  assert.ok(!r2.effective.objects['person:rel:r2x'], '名称回退命中漂移源');
  assert.equal(r2.conflicts.length, 0);

  /* split 还原 */
  doc.ops.push({ op: 'entity.split', uid: uT, newUid: 'usplit001', absorbedKeys: ['person:rel:r2'], at: 't2', by: 'test' });
  const r3 = overlay.replay(d, doc, SCHEMA);
  const restored = r3.effective.objects['manual:usplit001'];
  assert.ok(restored && restored.name === '张伟丰', 'split 从派生原件恢复实体');
  assert.equal(restored.uid, 'usplit001');
});

test('actions：校验/幂等/审计/个人类型闭环', (t) => {
  const dir = withRoot(t);
  const d = derived();
  const doc0 = overlay.load(dir);
  overlay.ensureUids(doc0, Object.keys(d.objects));
  overlay.persist(dir, doc0);

  assert.equal(actions.execute('nope', {}, { root: dir }).ok, false);
  const bad = actions.execute('entity.create', { type: 'person' }, { root: dir });
  assert.equal(bad.ok, false);
  assert.match(bad.note, /props\.name/);

  const created = actions.execute('entity.create', { type: 'customer', props: { name: '手工客户', ecid: 'E9' }, key: 'k1' }, { root: dir, by: 'test' });
  assert.equal(created.ok, true);
  const dup = actions.execute('entity.create', { type: 'customer', props: { name: '手工客户', ecid: 'E9' }, key: 'k1' }, { root: dir });
  assert.equal(dup.dup, true, '幂等键去重');

  const uRel = overlay.load(dir).uids['person:rel:r1'];
  const badUid = actions.execute('link.assert', { fromUid: 'unoexist', toUid: uRel, type: 'collaborates' }, { root: dir });
  assert.equal(badUid.code, 'unknown_uid');
  const badType = actions.execute('link.assert', { fromUid: uRel, toUid: uRel, type: 'zzz' }, { root: dir });
  assert.match(badType.note, /自环|注册/);

  /* 个人类型：addType → create 可用该类型 */
  const t1 = actions.execute('schema.addType', { id: 'battle', type: { label: '战役', properties: [{ key: 'name', label: '名', type: 'string', required: true }] } }, { root: dir });
  assert.equal(t1.ok, true);
  const t2 = actions.execute('schema.addType', { id: 'person', type: { label: 'x' } }, { root: dir });
  assert.match(t2.note, /不可被个人层覆盖/);
  const c2 = actions.execute('entity.create', { type: 'battle', props: { name: 'MaaS 战役' } }, { root: dir });
  assert.equal(c2.ok, true);

  /* 审计行落盘 */
  const audit = fs.readFileSync(path.join(dir, 'data', 'ontology_audit.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(audit.length, 3, '仅成功动作落审计（create k1 / addType / create battle）');
  assert.equal(audit[0].action, 'entity.create');
  assert.equal(audit[0].result, 'applied');

  /* 全链：replay 后手工实体与个人类型进生效图，约束零违例 */
  const doc = overlay.load(dir);
  const schema = SCHEMA.mergePersonal(overlay.personalSchema(doc));
  const rep = overlay.replay(d, doc, schema);
  const manual = Object.values(rep.effective.objects).filter(o => o.manual);
  assert.equal(manual.length, 2);
  assert.ok(manual.some(o => o.type === 'battle'));
  assert.deepEqual(validate.check(rep.effective, schema), []);
});

test('setProp 清空必备属性 → 生效图违例可见（约束不阻断保存，只报告）', (t) => {
  const dir = withRoot(t);
  const d = derived();
  const doc0 = overlay.load(dir);
  overlay.ensureUids(doc0, Object.keys(d.objects));
  overlay.persist(dir, doc0);
  const u = overlay.load(dir).uids['person:rel:r1'];
  assert.equal(actions.execute('entity.setProp', { uid: u, props: { name: '' } }, { root: dir }).ok, true);
  const doc = overlay.load(dir);
  const rep = overlay.replay(d, doc, SCHEMA);
  const v = validate.check(rep.effective, SCHEMA);
  assert.ok(v.some(x => x.rule === 'person-name' && x.id === 'person:rel:r1'));
});

test('MCP 只读面优先消费生效图', (t) => {
  const dir = withRoot(t, {
    'data/ontology_graph.json': JSON.stringify({ generatedAt: 'g', objects: { 'person:me': { id: 'person:me', type: 'person', name: '派生我' } }, links: [], unresolved: [], stats: {} }),
    'data/ontology_effective.json': JSON.stringify({ generatedAt: 'e', objects: { 'person:me': { id: 'person:me', type: 'person', name: '策展我', uid: 'u00000001' } }, links: [], unresolved: [], stats: {}, conflicts: [], violations: [], overlay: { ops: 1 } })
  });
  const st = mcpTools.get('sa_ontology_people').handler({}, dir);
  const j = JSON.parse(st.content[0].text);
  assert.equal(j.people[0].name, '策展我', '生效图优先');
});
