'use strict';
/* 插件包：清单校验 + 安装/升级保护/启停/卸载（真实 HTTP）+ 页面与资源托管护栏 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const pluginLib = require('../scripts/lib/plugins');

test('清单契约：合法包通过，坏字段被逐条拦下', () => {
  const ok = { schema: 1, id: 'demo-pack', name: '演示', version: '1.0.0', pages: [{ id: 'demo', file: 'demo.html', t: '演示页', ico: '◈', module: 'knowledge' }] };
  assert.deepEqual(pluginLib.validate(ok), []);
  const bad = JSON.parse(JSON.stringify(ok));
  bad.schema = 2;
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

test('接线：导航合并插件注册表、设置页有插件市场、文档与包骨架齐全', () => {
  const core = fs.readFileSync(path.join(root, 'assets/components/core.js'), 'utf8');
  assert.match(core, /CAPS && CAPS\.registry/, '壳层读插件注册表');
  assert.match(core, /location\.protocol === 'file:'/, 'file:// 下跳过合并（桌面走桥）');
  assert.match(core, /p\.plugin \? '插件『/, '命令面板标注插件来源');
  assert.ok(!/id: 'ipd', file: 'ipd\.html'/.test(core), 'ipd 不再是核心页面');

  const st = fs.readFileSync(path.join(root, 'assets/pages/settings.js'), 'utf8');
  assert.match(st, /\{ id: 'market', t: '插件市场' \}/, '设置页有插件市场分栏');
  for (const act of ['install', 'toggle', 'uninstall']) assert.match(st, new RegExp('data-pk="' + act + '"'), '市场行内按钮 ' + act);
  assert.match(st, /\/plugins\/' \+ act/, '动作走桥接口');
  assert.match(st, /可升级|本地已修改/, '市场行展示升级与改动状态');

  const doc = fs.readFileSync(path.join(root, 'docs/plugins.md'), 'utf8');
  for (const r of ['`/plugins`', '`/plugins/install`', '`/plugins/toggle`', '`/plugins/uninstall`', '/plugin-asset/', '/plugin-data/', '`data[]`']) {
    assert.ok(doc.includes(r), '文档应覆盖 ' + r);
  }
  for (const f of ['plugins/ipd/plugin.json', 'plugins/ipd/pages/ipd.html', 'plugins/ipd/assets/pages/ipd.js']) {
    assert.ok(fs.existsSync(path.join(root, f)), '包骨架缺少 ' + f);
  }
});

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
  fs.cpSync(path.join(root, 'plugins'), path.join(sroot, 'plugins'), { recursive: true });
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
  assert.equal(cat.json.summary.total, 4, '目录：ipd + agentops + sales + growth');
  const ipd = cat.json.packs.filter(p => p.id === 'ipd')[0];
  assert.ok(ipd, '目录含 ipd');
  assert.equal(ipd.installed, false);
  const ops = cat.json.packs.filter(p => p.id === 'agentops')[0];
  assert.ok(ops, '目录含数字员工包');
  assert.deepEqual(ops.modules.map(m => m.id), ['agent'], '数字员工包声明产品域');
  assert.deepEqual(ops.pages.map(p => p.id), ['dispatch', 'agents', 'agentloop']);
  assert.deepEqual(ops.pages.filter(p => p.id === 'agentloop')[0].requires, ['agentloop'], '页面依赖能力声明透出');
  const sales = cat.json.packs.filter(p => p.id === 'sales')[0];
  assert.ok(sales, '目录含客户经营包');
  assert.deepEqual(sales.modules.map(m => m.id), ['customer'], '客户经营包声明产品域');
  assert.deepEqual(sales.pages.map(p => p.id), ['lifecycle', 'presales', 'leads', 'ainews']);
  assert.deepEqual(sales.pages.filter(p => p.id === 'leads')[0].requires, ['leads'], '客户经营页依赖透出');
  const growth = cat.json.packs.filter(p => p.id === 'growth')[0];
  assert.ok(growth, '目录含复盘目标包');
  assert.deepEqual(growth.modules.map(m => m.id), ['work', 'goal'], '复盘目标包两个产品域');
  assert.deepEqual(growth.pages.map(p => p.id), ['workflow', 'report', 'team', 'okr', 'strategy', 'learn']);
  assert.deepEqual(growth.pages.filter(p => p.id === 'okr')[0].requires, ['okr'], '目标页依赖透出');
  assert.deepEqual(ipd.data, [{ name: 'outline', file: 'data/outline.json' }], '清单 data[] 透出到市场视图');

  const beforeInstall = await req('GET', '/plugin-data/ipd/outline');
  assert.equal(beforeInstall.status, 404, '未安装时数据面不可达');

  const first = await req('POST', '/plugins/install', { id: 'ipd' });
  assert.equal(first.status, 200);
  assert.equal(first.json.action, 'created');
  assert.ok(fs.existsSync(path.join(home, 'plugins', 'ipd', '.open-workbench.json')), '安装指纹落盘');

  const page = await req('GET', '/ipd.html');
  assert.equal(page.status, 200);
  assert.match(page.text, /plugin-asset\/ipd\/assets\/pages\/ipd\.js/, '页面由桥托管');
  const css = await req('GET', '/plugin-asset/ipd/assets/css/ipd.css');
  assert.equal(css.status, 200);
  const trav = await req('GET', '/plugin-asset/ipd/%2e%2e%2f%2e%2e%2fpackage.json');
  assert.equal(trav.status, 403, '路径穿越被拒');

  const data = await req('GET', '/plugin-data/ipd/outline');
  assert.equal(data.status, 200, '声明的数据集可读');
  assert.match(data.headers.get('content-type') || '', /application\/json/);
  assert.equal(JSON.parse(data.text).title, 'AI×IPD 认知库');
  const undeclared = await req('GET', '/plugin-data/ipd/assets');
  assert.equal(undeclared.status, 404, '未声明的数据集名一律 404');
  const missing = await req('GET', '/plugin-data/ipd/nope');
  assert.equal(missing.status, 404);
  const sneaky = await req('GET', '/plugin-data/ipd/%2e%2e');
  assert.ok(sneaky.status === 404 || sneaky.status === 403, '路径穿越被拒');

  const again = await req('POST', '/plugins/install', { id: 'ipd' });
  assert.equal(again.status, 200);
  assert.equal(again.json.action, 'unchanged');

  const listed = await req('GET', '/plugins');
  assert.equal(listed.json.summary.installed, 1);
  assert.equal(listed.json.summary.enabled, 1);
  assert.equal(listed.json.packs[0].modified, false);

  fs.appendFileSync(path.join(home, 'plugins', 'ipd', 'pages', 'ipd.html'), '\n本地改动');
  const blocked = await req('POST', '/plugins/install', { id: 'ipd' });
  assert.equal(blocked.status, 409, '改动后拒绝覆盖');
  const forced = await req('POST', '/plugins/install', { id: 'ipd', force: true });
  assert.equal(forced.status, 200);
  assert.equal(forced.json.action, 'updated');

  const off = await req('POST', '/plugins/toggle', { id: 'ipd', enabled: false });
  assert.equal(off.status, 200);
  assert.equal(off.json.enabled, false);
  const gone = await req('GET', '/ipd.html');
  assert.equal(gone.status, 404, '停用后页面不再托管');
  const dataOff = await req('GET', '/plugin-data/ipd/outline');
  assert.equal(dataOff.status, 404, '停用后数据面同样不可达');
  const capsOff = await req('GET', '/caps');
  assert.ok(!(capsOff.json.registry.pages || []).some(p => p.id === 'ipd'), '停用后注册表为空');

  const on = await req('POST', '/plugins/toggle', { id: 'ipd', enabled: true });
  assert.equal(on.status, 200);
  const capsOn = await req('GET', '/caps');
  assert.ok(capsOn.json.registry.pages.some(p => p.id === 'ipd'), '启用后注册表含 ipd');
  assert.equal(capsOn.json.plugins.ipd.visible, true);
  const snap = fs.readFileSync(path.join(sroot, 'data', '_caps.js'), 'utf8');
  assert.match(snap, /"registry"/, '能力快照携带插件注册表');

  const gone2 = await req('POST', '/plugins/uninstall', { id: 'ipd' });
  assert.equal(gone2.status, 200);
  assert.equal(gone2.json.action, 'uninstalled');
  assert.equal(fs.existsSync(path.join(home, 'plugins', 'ipd')), false);
  assert.ok(fs.readdirSync(path.join(home, 'plugins', '.trash')).length >= 1, '卸载移入回收目录');
  const after = await req('GET', '/ipd.html');
  assert.equal(after.status, 404);

  /* 数字员工包：安装后页面由桥托管、产品域并入注册表、停用即整体下线 */
  const inst = await req('POST', '/plugins/install', { id: 'agentops' });
  assert.equal(inst.status, 200);
  assert.equal(inst.json.action, 'created');
  for (const f of ['dispatch.html', 'agents.html', 'agentloop.html']) {
    const r = await req('GET', '/' + f);
    assert.equal(r.status, 200, f + ' 由桥托管');
  }
  const ag = await req('GET', '/dispatch.html');
  assert.match(ag.text, /plugin-asset\/agentops\/assets\/pages\/dispatch\.js/, '页面脚本走插件资源路由');
  const reg = (await req('GET', '/caps')).json.registry;
  assert.ok(reg.modules.some(m => m.id === 'agent' && m.plugin === 'agentops'), '注册表含数字员工域');
  assert.ok(reg.pages.every(p => p.plugin === 'agentops'), '页面归属插件');
  await req('POST', '/plugins/toggle', { id: 'agentops', enabled: false });
  assert.equal((await req('GET', '/dispatch.html')).status, 404, '停用后下线');
});
