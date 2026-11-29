'use strict';
/* 统一数据集目录 v0：core / connector / im 三类合并、实时存在性、过滤与坏索引容错 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const COLLECTIONS = require('../../scripts/lib/collections');
const DATASETS = require('../../scripts/lib/datasets').DATASETS;

function tempRoot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-collections-'));
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('core：datasets.js 全量进目录，存在性实时 stat', (t) => {
  const root = tempRoot(t);
  const rel = DATASETS[0].file;
  fs.writeFileSync(path.join(root, rel), 'window.__X__={}\n');
  const r = COLLECTIONS.list({ root });
  assert.equal(r.ok, true);
  assert.equal(r.version, 1, '目录契约版本');
  const core = r.collections.filter(x => x.kind === 'core');
  assert.equal(core.length, DATASETS.length);
  const first = core.filter(x => x.id === DATASETS[0].id)[0];
  assert.equal(first.present, true);
  assert.ok(first.bytes > 0);
  assert.ok(first.mtime);
  assert.equal(first.schema, DATASETS[0].schema, 'core 条目带 schema 指针');
  const missing = core.filter(x => x.id !== DATASETS[0].id).every(x => x.present === false);
  assert.equal(missing, true);
});

test('connector：读 data/connectors.json 索引，只给行数 / 字段数，不带行内容', (t) => {
  const root = tempRoot(t);
  fs.writeFileSync(path.join(root, 'data', 'connectors.json'), JSON.stringify({
    version: 1,
    datasets: [{ name: 'leads', file: 'data/conn_leads.json', count: 12, fields: ['name', 'phone', 'email'], redacted: ['phone'], updatedAt: '2026-11-01T00:00:00.000Z' }]
  }));
  fs.writeFileSync(path.join(root, 'data', 'conn_leads.json'), JSON.stringify({ rows: [{ name: 'a', phone: 'x', email: 'y' }] }));
  const r = COLLECTIONS.list({ root, kind: 'connector' });
  assert.equal(r.ok, true);
  assert.equal(r.collections.length, 1);
  const c = r.collections[0];
  assert.equal(c.id, 'conn.leads');
  assert.equal(c.file, 'data/conn_leads.json');
  assert.equal(c.rows, 12);
  assert.equal(c.fields, 3);
  assert.equal(c.redacted, 1);
  assert.equal(c.present, true);
  assert.equal(JSON.stringify(c).includes('phone'), false, '不回显字段名');
});

test('connector：索引缺失或损坏时返回空列表，不抛错', (t) => {
  const root = tempRoot(t);
  assert.deepEqual(COLLECTIONS.list({ root, kind: 'connector' }).collections, []);
  fs.writeFileSync(path.join(root, 'data', 'connectors.json'), '{bad json');
  const r = COLLECTIONS.list({ root, kind: 'connector' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.collections, []);
});

test('im：已注册适配器的快照进目录，缺文件标 present:false', (t) => {
  const root = tempRoot(t);
  const r = COLLECTIONS.list({ root, kind: 'im' });
  assert.equal(r.ok, true);
  assert.ok(r.collections.length >= 1);
  assert.equal(r.collections[0].id, 'feishu');
  assert.equal(r.collections[0].file, path.join('data', 'feishu.json'));
  assert.equal(r.collections[0].present, false);
  fs.writeFileSync(path.join(root, 'data', 'feishu.json'), JSON.stringify({ items: [] }));
  const again = COLLECTIONS.list({ root, kind: 'im' });
  assert.equal(again.collections[0].present, true);
});

test('plugin：仅列出已安装且启用插件的数据集，暴露 /plugin-data 读取路径', (t) => {
  const root = tempRoot(t);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-collections-home-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const pack = path.join(home, 'plugins', 'demo');
  fs.mkdirSync(path.join(pack, 'data'), { recursive: true });
  fs.writeFileSync(path.join(pack, 'plugin.json'), JSON.stringify({
    schema: 1, id: 'demo', name: '演示包', version: '1.0.0', publisher: '测试发行方', pages: [],
    data: [{ name: 'outline', file: 'data/outline.json' }]
  }));
  fs.writeFileSync(path.join(pack, '.open-workbench.json'), JSON.stringify({
    id: 'demo', version: '1.0.0', installedAt: '2026-11-01T00:00:00.000Z',
    signed: true, trusted: true, keyId: 'demo-key'
  }));
  fs.writeFileSync(path.join(pack, 'data', 'outline.json'), '{"items":[]}');
  fs.mkdirSync(path.join(home, 'plugins', 'disabled'), { recursive: true });

  const off = COLLECTIONS.list({ root, kind: 'plugin', home });
  assert.deepEqual(off.collections, [], '未写启停状态（未启用）不进目录');

  fs.writeFileSync(path.join(home, 'plugins', 'state.json'), JSON.stringify({ schema: 1, packs: { demo: { enabled: true } } }));
  const r = COLLECTIONS.list({ root, kind: 'plugin', home });
  assert.equal(r.collections.length, 1);
  const c = r.collections[0];
  assert.equal(c.id, 'plugin.demo.outline');
  assert.equal(c.file, '/plugin-data/demo/outline');
  assert.equal(c.pack, 'demo');
  assert.equal(c.present, true);
  assert.ok(c.bytes > 0);
  assert.equal(c.publisher, '测试发行方');
  assert.equal(c.signed, true);
  assert.equal(c.trusted, true);
  assert.equal(c.keyId, 'demo-key');
  assert.equal(c.updatedAt, '2026-11-01T00:00:00.000Z');
  assert.equal(COLLECTIONS.list({ root, home }).counts.plugin, 1);
});

test('plugin：安装指纹没有签名来源时按未签名处理', (t) => {
  const root = tempRoot(t);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-collections-home-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const pack = path.join(home, 'plugins', 'plain');
  fs.mkdirSync(path.join(pack, 'data'), { recursive: true });
  fs.writeFileSync(path.join(pack, 'plugin.json'), JSON.stringify({
    schema: 1, id: 'plain', name: '未签名包', version: '1.0.0', pages: [], data: [{ name: 'seed', file: 'data/seed.json' }]
  }));
  fs.writeFileSync(path.join(pack, '.open-workbench.json'), JSON.stringify({ id: 'plain', version: '1.0.0' }));
  fs.writeFileSync(path.join(pack, 'data', 'seed.json'), '{}');
  fs.writeFileSync(path.join(home, 'plugins', 'state.json'), JSON.stringify({ schema: 1, packs: { plain: { enabled: true } } }));
  const c = COLLECTIONS.list({ root, kind: 'plugin', home }).collections[0];
  assert.equal(c.signed, false);
  assert.equal(c.trusted, false);
  assert.equal(c.keyId, '');
});

test('过滤与入参：present 只留就位项；未知 kind / 缺 root 报错', (t) => {
  const root = tempRoot(t);
  fs.writeFileSync(path.join(root, DATASETS[0].file), 'x');
  const all = COLLECTIONS.list({ root });
  const present = COLLECTIONS.list({ root, present: true });
  assert.ok(present.collections.length < all.collections.length);
  assert.equal(present.collections.every(x => x.present), true);
  assert.equal(present.counts.total, present.collections.length);
  assert.equal(COLLECTIONS.list({ root, kind: 'nope' }).code, 'bad_kind');
  assert.equal(COLLECTIONS.list({}).code, 'bad_root');
});
