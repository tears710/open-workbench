'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const hostLib = require('../../../scripts/lib/packs/host');

function tmpHome() { return fs.mkdtempSync(path.join(os.tmpdir(), 'ow-packhost-')); }

function packManifest(id, extra) {
  return Object.assign({
    schema: 2, id, name: id + ' pack', version: '1.0.0',
    kind: 'pack', backend: { entry: 'backend/index.js' }
  }, extra || {});
}

function addPack(home, id, manifest, backendSrc) {
  const dir = path.join(home, 'plugins', id);
  fs.mkdirSync(path.join(dir, 'backend'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(manifest, null, 2));
  fs.writeFileSync(path.join(dir, '.open-workbench.json'), JSON.stringify({ id, version: manifest.version }));
  if (backendSrc != null) fs.writeFileSync(path.join(dir, 'backend', 'index.js'), backendSrc);
  return dir;
}

function enable(home, ids) {
  const packs = {};
  for (const id of ids) packs[id] = { enabled: true };
  fs.mkdirSync(path.join(home, 'plugins'), { recursive: true });
  fs.writeFileSync(path.join(home, 'plugins', 'state.json'), JSON.stringify({ schema: 1, packs }));
}

const MARK_BACKEND = [
  "'use strict';",
  "const fs = require('fs');",
  "module.exports = {",
  "  activate(host) {",
  "    fs.appendFileSync(__dirname + '/activated.log', 'x');",
  "    host.data.atomicWrite('state.json', { ok: true });",
  "    return { dispose() { fs.appendFileSync(__dirname + '/disposed.log', 'x'); } };",
  "  }",
  "};"
].join('\n');

function marker(dir, name) {
  try { return fs.readFileSync(path.join(dir, name), 'utf8'); } catch (e) { return null; }
}

test('空安装态：不激活任何包，status 为空', () => {
  const home = tmpHome();
  const h = hostLib.create({ home, coreVersion: '1.0.0', log: () => {} });
  assert.deepEqual(h.activateAll(), { activated: [], failed: [], skipped: [] });
  assert.deepEqual(h.status(), []);
});

test('停用或未声明的包不加载后端', () => {
  const home = tmpHome();
  const dir = addPack(home, 'idle-pack', packManifest('idle-pack'), MARK_BACKEND);
  enable(home, []);
  const h = hostLib.create({ home, coreVersion: '1.0.0', log: () => {} });
  const r = h.activateAll();
  assert.deepEqual(r.activated, []);
  assert.equal(marker(path.join(dir, 'backend'), 'activated.log'), null);
  assert.deepEqual(h.status(), []);
});

test('schema 2 的 page 包不加载后端', () => {
  const home = tmpHome();
  const m = { schema: 2, id: 'page-pack', name: '页面包', version: '1.0.0', kind: 'page' };
  addPack(home, 'page-pack', m, null);
  enable(home, ['page-pack']);
  const h = hostLib.create({ home, coreVersion: '1.0.0', log: () => {} });
  const r = h.activateAll();
  assert.deepEqual(r.skipped, ['page-pack']);
  assert.deepEqual(h.status(), []);
});

test('激活一次即幂等；host.data.atomicWrite 落到 pack-data', () => {
  const home = tmpHome();
  const dir = addPack(home, 'demo-pack', packManifest('demo-pack'), MARK_BACKEND);
  enable(home, ['demo-pack']);
  const h = hostLib.create({ home, coreVersion: '1.0.0', log: () => {} });
  assert.deepEqual(h.activateAll().activated, ['demo-pack']);
  assert.deepEqual(h.activateAll().skipped, ['demo-pack'], '重复 activateAll 不重复激活');
  assert.equal(marker(path.join(dir, 'backend'), 'activated.log'), 'x');
  const data = JSON.parse(fs.readFileSync(path.join(home, 'pack-data', 'demo-pack', 'state.json'), 'utf8'));
  assert.deepEqual(data, { ok: true });
  assert.deepEqual(h.status().map(s => s.state), ['active']);
});

test('单包 activate 抛错被隔离，其他包照常激活', () => {
  const home = tmpHome();
  addPack(home, 'bad-pack', packManifest('bad-pack'), "module.exports = { activate() { throw new Error('boom'); } };");
  const goodDir = addPack(home, 'good-pack', packManifest('good-pack'), MARK_BACKEND);
  enable(home, ['bad-pack', 'good-pack']);
  const h = hostLib.create({ home, coreVersion: '1.0.0', log: () => {} });
  const r = h.activateAll();
  assert.deepEqual(r.activated, ['good-pack']);
  assert.equal(r.failed.length, 1);
  assert.equal(r.failed[0].id, 'bad-pack');
  assert.match(r.failed[0].error, /boom/);
  assert.equal(marker(path.join(goodDir, 'backend'), 'activated.log'), 'x');
  const st = h.status();
  assert.equal(st.find(s => s.id === 'bad-pack').state, 'error');
  assert.equal(st.find(s => s.id === 'good-pack').state, 'active');
});

test('engines.core 不满足时拒绝激活，后端不执行', () => {
  const home = tmpHome();
  const dir = addPack(home, 'future-pack', packManifest('future-pack', { engines: { core: '>=99.0.0' } }), MARK_BACKEND);
  enable(home, ['future-pack']);
  const h = hostLib.create({ home, coreVersion: '1.0.0', log: () => {} });
  const r = h.activateAll();
  assert.equal(r.failed.length, 1);
  assert.match(r.failed[0].error, /需升级核心/);
  assert.equal(marker(path.join(dir, 'backend'), 'activated.log'), null);
});

test('backend.entry 缺失或越界时记 error 且不阻断', () => {
  const home = tmpHome();
  addPack(home, 'noentry-pack', packManifest('noentry-pack'), null);
  enable(home, ['noentry-pack']);
  const h = hostLib.create({ home, coreVersion: '1.0.0', log: () => {} });
  const r = h.activateAll();
  assert.equal(r.failed.length, 1);
  assert.match(r.failed[0].error, /不存在/);
});

test('disposeAll 注销全部包且幂等', () => {
  const home = tmpHome();
  const dir = addPack(home, 'demo-pack', packManifest('demo-pack'), MARK_BACKEND);
  enable(home, ['demo-pack']);
  const h = hostLib.create({ home, coreVersion: '1.0.0', log: () => {} });
  h.activateAll();
  assert.deepEqual(h.disposeAll().disposed, ['demo-pack']);
  assert.equal(marker(path.join(dir, 'backend'), 'disposed.log'), 'x');
  assert.deepEqual(h.status(), []);
  assert.deepEqual(h.disposeAll().disposed, []);
});

test('satisfies：支持精确版本与 >= > <= < ^ ~', () => {
  assert.equal(hostLib.satisfies('1.2.3', '1.2.3'), true);
  assert.equal(hostLib.satisfies('1.2.3', '>=1.0.0'), true);
  assert.equal(hostLib.satisfies('1.0.0', '>1.0.0'), false);
  assert.equal(hostLib.satisfies('1.0.0', '<=1.0.0'), true);
  assert.equal(hostLib.satisfies('2.0.0', '<2.0.0'), false);
  assert.equal(hostLib.satisfies('1.9.9', '^1.2.0'), true);
  assert.equal(hostLib.satisfies('2.0.0', '^1.2.0'), false);
  assert.equal(hostLib.satisfies('0.2.9', '^0.2.0'), true);
  assert.equal(hostLib.satisfies('0.3.0', '^0.2.0'), false);
  assert.equal(hostLib.satisfies('1.2.9', '~1.2.0'), true);
  assert.equal(hostLib.satisfies('1.3.0', '~1.2.0'), false);
  assert.equal(hostLib.satisfies('1.0.0', 'not-a-version'), false);
});