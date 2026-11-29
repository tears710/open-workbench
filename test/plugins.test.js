'use strict';
/* 插件包：清单校验 + 安装/升级保护/启停/卸载（真实 HTTP）+ 页面与资源托管护栏
 * 市场交互用临时夹具包 ow-demo 验证，不依赖仓库随附任何插件包。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const pluginLib = require('../scripts/lib/plugins');

const FIXTURE_ID = 'ow-demo';
const FIXTURE_PAGE = 'owdemo';

test('清单契约：合法包通过，坏字段被逐条拦下', () => {
  const ok = { schema: 1, id: 'demo-pack', name: '演示', version: '1.0.0', pages: [{ id: 'demo', file: 'demo.html', t: '演示页', ico: '◈', module: 'knowledge' }] };
  assert.deepEqual(pluginLib.validate(ok), []);
  const bad = JSON.parse(JSON.stringify(ok));
  bad.schema = 9;
  bad.id = 'Bad_Id';
  bad.version = 'v1';
  bad.pages[0].file = '../x.html';
  bad.pages[0].module = '';
  const errs = pluginLib.validate(bad);
  for (const k of [/schema/, /id/, /version/, /file/, /module/]) assert.ok(errs.some(e => k.test(e)), String(k) + ' 应报错');
  const dup = JSON.parse(JSON.stringify(ok));
  dup.pages.push(Object.assign({}, dup.pages[0]));
  assert.ok(pluginLib.validate(dup).some(e => /重复/.test(e)), '页面 id 重复要报错');

  const withData = JSON.parse(JSON.stringify(ok));
  withData.data = [{ name: 'outline', file: 'data/outline.json' }];
  assert.deepEqual(pluginLib.validate(withData), [], '合法 data[] 通过');
  for (const d of [
    [{ name: 'Bad Name', file: 'data/x.json' }],
    [{ name: 'x', file: '../x.json' }],
    [{ name: 'x', file: 'x.json' }],
    [{ name: 'x', file: 'data/x.txt' }],
    [{ name: 'x', file: '/data/x.json' }],
    [{ name: 'x', file: 'data/x.json' }, { name: 'x', file: 'data/y.json' }],
    'not-an-array'
  ]) {
    const m = JSON.parse(JSON.stringify(withData));
    m.data = d;
    assert.ok(pluginLib.validate(m).length > 0, JSON.stringify(d) + ' 应报错');
  }
});

function v2pack() {
  return {
    schema: 2, id: 'ledger', name: '客户台账', version: '1.0.0', minCore: '2.0.0',
    engines: { core: '>=2.0.0' }, kind: 'pack',
    backend: { entry: 'backend/index.js' },
    caps: [{ id: 'pack.ledger.ledger', t: '客户台账', grp: 'pack.ledger', requires: ['bin:dws', 'packcfg:ledger.teamSheet'], pages: [] }],
    groups: [{ id: 'pack.ledger.daily', title: '客户台账刷新', ttlMs: 43200000 }],
    sources: [{ id: 'pack.ledger.dws', cap: 'pack.ledger.ledger', grp: 'pack.ledger', snap: 'pack-data://ledger/customer_ledger.json' }],
    datasets: [{ name: 'customer_ledger', file: 'customer_ledger.json', kind: 'dynamic', maxBytes: 1048576 }],
    routes: [{ method: 'GET', path: '/status', write: false, scope: 'pack:ledger' }],
    mcp: { tools: [{ name: 'list', kind: 'dataset', dataset: 'customer_ledger', scope: 'pack:ledger' }] },
    jobs: [{ id: 'refresh', everySec: 3600, handler: 'refresh' }],
    workers: [{ id: 'scan', kind: 'pack.ledger.scan', handler: 'scan' }],
    health: [{ id: 'ledger', title: '客户台账刷新' }],
    tests: ['test/customer_ledger.test.js'],
    dist: ['backend/**', 'schemas/**', 'data/*.example']
  };
}

test('清单契约 schema 2：合法声明通过，命名空间/越界/命名冲突逐条拦下', () => {
  assert.deepEqual(pluginLib.validate(v2pack()), [], '合法 schema 2 通过');

  const pageOnly = { schema: 2, id: 'demo-pack', name: '演示', version: '1.0.0', pages: [{ id: 'demo', file: 'demo.html', t: '演示页', ico: '◈', module: 'knowledge' }] };
  assert.deepEqual(pluginLib.validate(pageOnly), [], 'schema 2 纯页面包（缺省 kind=page）通过');

  const cases = [
    ['cap 缺命名空间', p => { p.caps[0].id = 'ledger'; }, /cap id/],
    ['cap grp 缺命名空间', p => { p.caps[0].grp = 'ledger'; }, /grp/],
    ['group id 缺命名空间', p => { p.groups[0].id = 'daily'; }, /group id/],
    ['source id 缺命名空间', p => { p.sources[0].id = 'dws'; }, /source id/],
    ['datasets 与 data 重名', p => { p.data = [{ name: 'customer_ledger', file: 'data/x.json' }]; }, /重名/],
    ['datasets file 越界', p => { p.datasets[0].file = '../outer.json'; }, /datasets/],
    ['route path 非 / 开头', p => { p.routes[0].path = 'status'; }, /route path/],
    ['route scope 非法', p => { p.routes[0].scope = 'live'; }, /scope/],
    ['mcp scope 非 pack:<id>', p => { p.mcp.tools[0].scope = 'live'; }, /scope/],
    ['mcp dataset 未声明', p => { p.mcp.tools[0].dataset = 'nope'; }, /未指向/],
    ['job 间隔 < 60s', p => { p.jobs[0].everySec = 30; }, /everySec/],
    ['worker kind 缺命名空间', p => { p.workers[0].kind = 'scan'; }, /worker/],
    ['backend.entry 越界', p => { p.backend.entry = '../index.js'; }, /backend.entry/],
    ['dist 路径穿越', p => { p.dist.push('../secret'); }, /dist 路径非法/],
    ['kind=page 却声明 backend', p => { p.kind = 'page'; }, /kind 必须为 pack/]
  ];
  for (const [name, mutate, re] of cases) {
    const m = v2pack();
    mutate(m);
    const errs = pluginLib.validate(m);
    assert.ok(errs.some(e => re.test(e)), name + ' 应报错：' + JSON.stringify(errs));
  }

  assert.ok(pluginLib.validate(Object.assign(v2pack(), { schema: 3 })).some(e => /schema/.test(e)), '只认 schema 1|2，旧核心会拒绝 schema 2 之外的版本');
});

test('registry 声明表：schema 2 包输出 caps/groups/sources/routes/mcp/jobs/workers/health，无包为空', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-reg-home-'));
  const empty = pluginLib.registry({ home });
  for (const k of ['caps', 'groups', 'sources', 'routes', 'jobs', 'workers', 'health']) assert.deepEqual(empty[k], [], k + ' 无包时为空');
  assert.deepEqual(empty.mcp, { tools: [] });
  try {
    const dir = path.join(home, 'plugins', 'ledger');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(v2pack()));
    fs.writeFileSync(path.join(dir, '.open-workbench.json'), JSON.stringify({ id: 'ledger', version: '1.0.0', digest: pluginLib.treeDigest(dir) }));
    fs.writeFileSync(path.join(home, 'plugins', 'state.json'), JSON.stringify({ schema: 1, packs: { ledger: { enabled: true } } }));
    const reg = pluginLib.registry({ home });
    assert.equal(reg.caps[0].id, 'pack.ledger.ledger');
    assert.equal(reg.caps[0].plugin, 'ledger');
    assert.equal(reg.groups[0].id, 'pack.ledger.daily');
    assert.equal(reg.sources[0].id, 'pack.ledger.dws');
    assert.equal(reg.routes[0].path, '/status');
    assert.equal(reg.mcp.tools[0].name, 'list');
    assert.equal(reg.mcp.tools[0].fullName, 'pack.ledger.list');
    assert.equal(reg.jobs[0].id, 'refresh');
    assert.equal(reg.workers[0].kind, 'pack.ledger.scan');
    assert.equal(reg.health[0].fullName, 'pack.ledger.ledger');
    assert.deepEqual(reg.pages, []);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('接线：导航合并插件注册表、设置页有插件市场、空市场返回空目录', () => {
  const core = fs.readFileSync(path.join(root, 'assets/components/core.js'), 'utf8');
  assert.match(core, /CAPS && CAPS\.registry/, '壳层读插件注册表');
  assert.match(core, /location\.protocol === 'file:'/, 'file:// 下跳过合并（桌面走桥）');
  assert.match(core, /p\.plugin \? '插件『/, '命令面板标注插件来源');

  const st = fs.readFileSync(path.join(root, 'assets/pages/settings.js'), 'utf8');
  assert.match(st, /\{ id: 'market', t: '插件市场' \}/, '设置页有插件市场分栏');
  for (const act of ['install', 'toggle', 'uninstall']) assert.match(st, new RegExp('data-pk="' + act + '"'), '市场行内按钮 ' + act);
  assert.match(st, /\/plugins\/' \+ act/, '动作走桥接口');
  assert.match(st, /可升级|本地已修改/, '市场行展示升级与改动状态');

  const doc = fs.readFileSync(path.join(root, 'docs/plugins.md'), 'utf8');
  for (const r of ['`/plugins`', '`/plugins/install`', '`/plugins/toggle`', '`/plugins/uninstall`', '/plugin-asset/', '/plugin-data/', '`data[]`']) {
    assert.ok(doc.includes(r), '文档应覆盖 ' + r);
  }

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-plugin-empty-'));
  try {
    const empty = pluginLib.list({ root, home });
    assert.equal(empty.ok, true);
    assert.equal(empty.summary.total, 0, '仓库不随附插件包时市场为空');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
  /* IPD 迁包：内置注册表不再登记 ipd，页面/资源改由 plugins/ipd 包提供 */
  const pm = require('../assets/models/plugins-model');
  assert.equal(pm.pluginOf('ipd'), null, '内置插件表不应再有 ipd');
  for (const id of ['env', 'datasource', 'arch', 'health', 'logs']) {
    assert.equal(pm.pluginOf(id).core, true, id + ' 应为 core 页');
  }
});

/* ---------------- 临时夹具包 ---------------- */
function writeFixture(pluginsDir) {
  const dir = path.join(pluginsDir, FIXTURE_ID);
  fs.mkdirSync(path.join(dir, 'pages'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'assets', 'pages'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'assets', 'css'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify({
    schema: 1,
    id: FIXTURE_ID,
    name: '演示包',
    version: '1.0.0',
    minCore: pkg.version,
    pages: [{ id: FIXTURE_PAGE, file: FIXTURE_PAGE + '.html', entry: 'pages/' + FIXTURE_PAGE + '.html', t: '演示页', ico: '◈', module: 'knowledge' }],
    data: [{ name: 'outline', file: 'data/outline.json' }]
  }, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'pages', FIXTURE_PAGE + '.html'),
    '<!doctype html><html><body><div id="app"></div>'
    + '<script src="/plugin-asset/' + FIXTURE_ID + '/assets/pages/' + FIXTURE_PAGE + '.js"></script>'
    + '</body></html>\n');
  fs.writeFileSync(path.join(dir, 'assets', 'pages', FIXTURE_PAGE + '.js'), 'window.__PLUGIN_DEMO__ = true;\n');
  fs.writeFileSync(path.join(dir, 'assets', 'css', FIXTURE_PAGE + '.css'), '.demo { color: #333; }\n');
  fs.writeFileSync(path.join(dir, 'data', 'outline.json'), JSON.stringify({ title: '演示包' }) + '\n');
}

/* ---------------- 真实桥 ---------------- */
const PORT = 20900 + Math.floor(Math.random() * 800);
const BASE = 'http://127.0.0.1:' + PORT;
let home, sroot, child;

function req(method, p, body) {
  return fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Open-Workbench': '1' },
    body: body ? JSON.stringify(body) : undefined
  }).then(async r => {
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) { /* 非 JSON */ }
    return { status: r.status, text, json, headers: r.headers };
  });
}

test.before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-plugin-home-'));
  sroot = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-plugin-root-'));
  fs.mkdirSync(path.join(sroot, 'data'), { recursive: true });
  fs.mkdirSync(path.join(sroot, 'pages'), { recursive: true });
  writeFixture(path.join(sroot, 'plugins'));
  fs.writeFileSync(path.join(sroot, 'package.json'), JSON.stringify({ name: 'open-workbench', version: pkg.version }));
  child = spawn(process.execPath, [path.join(root, 'scripts', 'bridge.js')], {
    env: Object.assign({}, process.env, {
      OW_HOME: home, OW_ROOT: sroot, OW_BRIDGE_PORT: String(PORT), OW_EVENTS_HOST: 'off'
    }),
    stdio: 'ignore'
  });
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/health'); if (r.ok) return; } catch (e) { /* 等待启动 */ }
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('bridge 未在预期时间内启动');
});

test.after(() => {
  if (child) child.kill('SIGKILL');
  for (const d of [home, sroot]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { /* 忽略 */ } }
});

test('HTTP：市场列表 → 安装 → 幂等 → 页面/资源可达 → 改动保护 → 启停 → 卸载', async () => {
  const cat = await req('GET', '/plugins');
  assert.equal(cat.status, 200);
  assert.equal(cat.json.ok, true);
  assert.equal(cat.json.summary.total, 1, '目录：仅夹具包');
  const pack = cat.json.packs.filter(p => p.id === FIXTURE_ID)[0];
  assert.ok(pack, '目录含夹具包');
  assert.equal(pack.installed, false);
  assert.deepEqual(pack.data, [{ name: 'outline', file: 'data/outline.json' }], '清单 data[] 透出到市场视图');

  const beforeInstall = await req('GET', '/plugin-data/' + FIXTURE_ID + '/outline');
  assert.equal(beforeInstall.status, 404, '未安装时数据面不可达');

  const first = await req('POST', '/plugins/install', { id: FIXTURE_ID });
  assert.equal(first.status, 200);
  assert.equal(first.json.action, 'created');
  assert.ok(fs.existsSync(path.join(home, 'plugins', FIXTURE_ID, '.open-workbench.json')), '安装指纹落盘');

  const page = await req('GET', '/' + FIXTURE_PAGE + '.html');
  assert.equal(page.status, 200);
  assert.match(page.text, new RegExp('plugin-asset\\/' + FIXTURE_ID + '\\/assets\\/pages\\/' + FIXTURE_PAGE + '\\.js'), '页面由桥托管');
  const css = await req('GET', '/plugin-asset/' + FIXTURE_ID + '/assets/css/' + FIXTURE_PAGE + '.css');
  assert.equal(css.status, 200);
  const trav = await req('GET', '/plugin-asset/' + FIXTURE_ID + '/%2e%2e%2f%2e%2e%2fpackage.json');
  assert.equal(trav.status, 403, '路径穿越被拒');

  const data = await req('GET', '/plugin-data/' + FIXTURE_ID + '/outline');
  assert.equal(data.status, 200, '声明的数据集可读');
  assert.match(data.headers.get('content-type') || '', /application\/json/);
  assert.equal(JSON.parse(data.text).title, '演示包');
  const undeclared = await req('GET', '/plugin-data/' + FIXTURE_ID + '/assets');
  assert.equal(undeclared.status, 404, '未声明的数据集名一律 404');
  const missing = await req('GET', '/plugin-data/' + FIXTURE_ID + '/nope');
  assert.equal(missing.status, 404);
  const sneaky = await req('GET', '/plugin-data/' + FIXTURE_ID + '/%2e%2e');
  assert.ok(sneaky.status === 404 || sneaky.status === 403, '路径穿越被拒');

  const again = await req('POST', '/plugins/install', { id: FIXTURE_ID });
  assert.equal(again.status, 200);
  assert.equal(again.json.action, 'unchanged');

  const listed = await req('GET', '/plugins');
  assert.equal(listed.json.summary.installed, 1);
  assert.equal(listed.json.summary.enabled, 1);
  assert.equal(listed.json.packs[0].modified, false);

  fs.appendFileSync(path.join(home, 'plugins', FIXTURE_ID, 'pages', FIXTURE_PAGE + '.html'), '\n本地改动');
  const blocked = await req('POST', '/plugins/install', { id: FIXTURE_ID });
  assert.equal(blocked.status, 409, '改动后拒绝覆盖');
  const forced = await req('POST', '/plugins/install', { id: FIXTURE_ID, force: true });
  assert.equal(forced.status, 200);
  assert.equal(forced.json.action, 'updated');

  const off = await req('POST', '/plugins/toggle', { id: FIXTURE_ID, enabled: false });
  assert.equal(off.status, 200);
  assert.equal(off.json.enabled, false);
  const gone = await req('GET', '/' + FIXTURE_PAGE + '.html');
  assert.equal(gone.status, 404, '停用后页面不再托管');
  const dataOff = await req('GET', '/plugin-data/' + FIXTURE_ID + '/outline');
  assert.equal(dataOff.status, 404, '停用后数据面同样不可达');
  const capsOff = await req('GET', '/caps');
  assert.ok(!(capsOff.json.registry.pages || []).some(p => p.id === FIXTURE_PAGE), '停用后注册表为空');

  const on = await req('POST', '/plugins/toggle', { id: FIXTURE_ID, enabled: true });
  assert.equal(on.status, 200);
  const capsOn = await req('GET', '/caps');
  assert.ok(capsOn.json.registry.pages.some(p => p.id === FIXTURE_PAGE), '启用后注册表含夹具页');
  assert.equal(capsOn.json.plugins[FIXTURE_PAGE].visible, true);
  const snap = fs.readFileSync(path.join(sroot, 'data', '_caps.js'), 'utf8');
  assert.match(snap, /"registry"/, '能力快照携带插件注册表');

  const gone2 = await req('POST', '/plugins/uninstall', { id: FIXTURE_ID });
  assert.equal(gone2.status, 200);
  assert.equal(gone2.json.action, 'uninstalled');
  assert.equal(fs.existsSync(path.join(home, 'plugins', FIXTURE_ID)), false);
  assert.ok(fs.readdirSync(path.join(home, 'plugins', '.trash')).length >= 1, '卸载移入回收目录');
  const after = await req('GET', '/' + FIXTURE_PAGE + '.html');
  assert.equal(after.status, 404);
});
