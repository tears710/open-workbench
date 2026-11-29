'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const view = require(path.join(root, 'scripts', 'lib', 'ontology', 'view'));
const config = require(path.join(root, 'scripts', 'lib', 'config'));

function withRoot(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-ontpage-'));
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  for (const [rel, content] of Object.entries(files || {})) fs.writeFileSync(path.join(dir, rel), content);
  const prev = config.ROOT;
  config.ROOT = dir;
  t.after(() => { config.ROOT = prev; fs.rmSync(dir, { recursive: true, force: true }); });
  return dir;
}

const EFF = {
  generatedAt: '2026-10-17T09:00:00Z', sourceStatus: { dingtalk: { ok: true } },
  objects: {
    'person:me': { id: 'person:me', uid: 'u00000001', type: 'person', name: '我', role: 'me' },
    'customer:E1': { id: 'customer:E1', uid: 'u00000002', type: 'customer', name: '客户甲', ecid: 'E1', curated: true }
  },
  links: [{ type: 'touched', from: 'person:me', to: 'customer:E1', basis: 'confirmed', source: 'overlay' }],
  unresolved: [], stats: { objects: { person: 1, customer: 1 }, links: { touched: 1 }, basis: { confirmed: 1 }, unresolved: 0 },
  conflicts: [{ op: 'entity.rename', uid: 'udeadbeef', note: 'uid 无活对象' }],
  violations: [], overlay: { ops: 2, applied: 1, conflicts: 1, violations: 0 }
};

test('view.state：生效图状态 + 审计尾 + 个人 schema + 动作清单', (t) => {
  const dir = withRoot(t, {
    'data/ontology_effective.json': JSON.stringify(EFF),
    'data/ontology_edits.json': JSON.stringify({ v: 1, uids: { 'person:me': 'u00000001', 'customer:E1': 'u00000002' }, ops: [
      { op: 'schema.addType', id: 'battle', type: { label: '战役' }, at: 't0', by: 'test' },
      { op: 'entity.rename', uid: 'udeadbeef', name: 'x', at: 't1', by: 'test' }
    ] }),
    'data/ontology_audit.jsonl': '{"at":"t1","action":"entity.rename","by":"test","result":"applied"}\n'
  });
  const s = view.state(dir);
  assert.equal(s.kind, 'effective');
  assert.equal(s.stats.objects.customer, 1);
  assert.equal(s.conflicts.length, 1);
  assert.equal(s.audit.length, 1);
  assert.ok(s.schema.objectTypes.some(x => x.id === 'battle' && x.personal));
  assert.ok(s.actions.includes('entity.merge'));
  assert.equal(s.overlay.ops, 2);

  const g = view.graph(dir);
  assert.equal(g.ok, true);
  assert.equal(g.objects.length, 2);
  assert.equal(g.links.length, 1);
});

test('view：无图时 graph 回 404 语义、state 不抛', (t) => {
  const dir = withRoot(t);
  assert.equal(view.graph(dir).ok, false);
  const s = view.state(dir);
  assert.equal(s.kind, 'none');
  assert.deepEqual(s.audit, []);
});

test('桥路由与页面装配契约', () => {
  const bridge = fs.readFileSync(path.join(root, 'scripts', 'bridge.js'), 'utf8');
  assert.match(bridge, /case 'GET \/ontology':/);
  assert.match(bridge, /case 'GET \/ontology\/graph':/);
  assert.match(bridge, /case 'POST \/ontology\/action':/);
  assert.match(bridge, /'ontology', 'jobs', 'live'/, 'ACTIONS 收录 ontology 且 jobs 插在 live 前不破坏收尾断言');
  const html = fs.readFileSync(path.join(root, 'pages', 'ontology.html'), 'utf8');
  assert.match(html, /\.\.\/assets\/models\/ontology-schema\.js/);
  assert.match(html, /\.\.\/assets\/pages\/ontology\.js/);
  const core = fs.readFileSync(path.join(root, 'assets', 'components', 'core.js'), 'utf8');
  assert.match(core, /id: 'ontology', file: 'ontology\.html'/);
  const plugins = fs.readFileSync(path.join(root, 'assets', 'models', 'plugins-model.js'), 'utf8');
  assert.match(plugins, /id: 'ontology'/);
  const page = fs.readFileSync(path.join(root, 'assets', 'pages', 'ontology.js'), 'utf8');
  for (const a of ['entity.rename', 'entity.merge', 'entity.split', 'link.assert', 'link.retract', 'schema.addType']) assert.ok(page.includes(a), '页面接动作 ' + a);
});
