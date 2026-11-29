'use strict';
/* T3.12+T3.13 bridge 加固：/health 带 version+rootHash（多实例遮蔽防护）、
 * pid 文件写入与退出清理（OW_HOME 口径）、PUT /agentloop/credentials 走 locked、
 * 前端 bridgeMatch 只认本目录新版桥 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const http = require('node:http');

const root = path.join(__dirname, '..', '..');
const PORT = 19765 + Math.floor(Math.random() * 1000);
const BASE = 'http://127.0.0.1:' + PORT;
const site = require('../../scripts/lib/site');

let home, sroot, child;

function req(method, p, opt) {
  opt = opt || {};
  const headers = Object.assign({ 'Content-Type': 'application/json' }, opt.bridge === false ? {} : { 'X-Open-Workbench': '1' }, opt.headers || {});
  return fetch(BASE + p, { method, headers, body: opt.body ? JSON.stringify(opt.body) : undefined })
    .then(async r => ({ status: r.status, json: await r.json().catch(() => null) }));
}

test.before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-home-'));
  sroot = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-root-'));
  fs.mkdirSync(path.join(sroot, 'data'), { recursive: true });
  child = spawn(process.execPath, [path.join(root, 'scripts', 'bridge.js')], {
    env: Object.assign({}, process.env, { OW_HOME: home, OW_ROOT: sroot, OW_BRIDGE_PORT: String(PORT), OW_EVENTS_HOST: 'off' }),
    stdio: 'ignore'
  });
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(BASE + '/health'); if (r.ok) return; } catch (e) { /* 等待启动 */ }
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('bridge 未启动');
});
test.after(() => {
  if (child) child.kill();
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(sroot, { recursive: true, force: true });
});

test('T3.12: /health 返回 version>=2 且 rootHash 与 site.rootHash(OW_ROOT) 对账一致', async () => {
  const r = await req('GET', '/health', { bridge: false });
  assert.equal(r.status, 200);
  assert.ok(r.json);
  assert.equal(r.json.service, 'open-workbench-bridge');
  assert.ok((r.json.version || 0) >= 2, '/health 必须带 version>=2');
  assert.equal(r.json.rootHash, site.rootHash(sroot), 'rootHash 必须按 OW_ROOT 计算（与前端 _site.js 同口径）');
});

test('T3.13: PUT /agentloop/credentials 走 locked（源码断言 + 路由冒烟）', async () => {
  const src = fs.readFileSync(path.join(root, 'scripts', 'bridge.js'), 'utf8');
  assert.match(src, /case 'PUT \/agentloop\/credentials':\s*\n\s*return locked\(req, res, 'agent-creds'/);
  const r = await req('PUT', '/agentloop/credentials', { body: {} });
  assert.notEqual(r.status, 404, '路由必须存在（经 locked 执行）');
});

test('P1: POST /health/renew 路由存在；续期只开 platforms.json 的 https 登记，无过期不开窗', async () => {
  const src = fs.readFileSync(path.join(root, 'scripts', 'bridge.js'), 'utf8');
  assert.match(src, /case 'POST \/health\/renew':\s*return locked\(req, res, 'health-renew'/);
  assert.match(src, /\/\^https:\\\/\\\/\/\.test\(p\.renew/, 'renew 地址白名单：只接受 https 登记');
  const r = await req('POST', '/health/renew', { body: {} });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.opened, []);
  assert.match(r.json.note, /没有过期平台/);
});

test('H1: 跨站 script 外窃守卫——cross-site+script 拒 403，同源 / 无 Sec-Fetch 头 / 顶层导航放行', async () => {
  fs.writeFileSync(path.join(sroot, 'data', 'okr.js'), 'window.__OKR__ = {};\n');
  const raw = (headers) => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: PORT, path: '/data/okr.js', method: 'GET', headers }, res => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    r.on('error', reject);
    r.end();
  });
  assert.equal(await raw({ 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Dest': 'script' }), 403, '外站 script 标签加载快照必须 403');
  assert.equal(await raw({ 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Dest': 'script' }), 200, '桥同源页面 script 加载放行');
  assert.equal(await raw({}), 200, 'curl / 本机工具（不发送 Sec-Fetch 头）放行');
  assert.equal(await raw({ 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Dest': 'document' }), 200, '外站顶层导航到本站页面不是外窃向量');
});

test('M2: capsView 带 10s 结果缓存——同步探活不再每请求停摆事件循环', () => {
  const src = fs.readFileSync(path.join(root, 'scripts', 'bridge.js'), 'utf8');
  assert.match(src, /function capsView\(force\) \{[\s\S]{0,400}CAPS_CACHE/, 'capsView 必须带 force 参数与 TTL 缓存');
  assert.match(src, /if \(!force && CAPS_CACHE && nowMs - CAPS_AT < 10 \* 1000\) return CAPS_CACHE;/, '10s TTL 命中直接回缓存');
  assert.match(src, /function rematerializeCaps\(\) \{\s*\n\s*const v = capsView\(true\);/, '写路径（PUT /config）强刷缓存');
});

test('T3.12: 桥启动写 OW_HOME/bridge.pid（pid/port/rootHash），SIGTERM 退出后清理', async () => {
  const pidFp = path.join(home, 'bridge.pid');
  const rec = JSON.parse(fs.readFileSync(pidFp, 'utf8'));
  assert.equal(rec.pid, child.pid);
  assert.equal(rec.port, PORT);
  assert.equal(rec.rootHash, site.rootHash(sroot));
  child.kill('SIGTERM');
  for (let i = 0; i < 30 && fs.existsSync(pidFp); i++) await new Promise(r => setTimeout(r, 100));
  assert.equal(fs.existsSync(pidFp), false, '退出后必须清理自己写的 pid 文件');
});

test('T3.12: site.rootHash 不同目录不同、doc() 携带 rootHash', () => {
  const a = site.rootHash('/tmp/x'), b = site.rootHash('/tmp/y');
  assert.equal(a, site.rootHash('/tmp/x/..'.replace('/..', '')));
  assert.notEqual(a, b);
  const doc = site.doc();
  assert.ok(/^[0-9a-f]{8}$/.test(doc.rootHash), 'doc().rootHash 为 8 位 hex');
});

test('T3.12: 前端 bridgeMatch 只认本目录新版桥（从 core.js 切片求值）', () => {
  const core = fs.readFileSync(path.join(root, 'assets', 'components', 'core.js'), 'utf8');
  const m = core.match(/function bridgeMatch\(j\) \{[\s\S]*?\n  \}/);
  assert.ok(m, 'core.js 存在 bridgeMatch');
  const make = new Function('SITE', 'return (' + m[0].replace(/^function bridgeMatch/, 'function') + ');');
  const match = make({ rootHash: '4e8b0494' });
  assert.equal(match(null), false);
  assert.equal(match({ ok: true, service: 'open-workbench-bridge', version: 1 }), false, '旧桥（version<2）不认');
  assert.equal(match({ ok: true, service: 'open-workbench-bridge' }), false, '无 version 的旧桥不认');
  assert.equal(make({})({ ok: true, service: 'open-workbench-bridge', version: 2 }), true, '快照无 rootHash 时退回仅验版本');
  assert.equal(match({ ok: true, service: 'open-workbench-bridge', version: 2, rootHash: '4e8b0494' }), true);
  assert.equal(match({ ok: true, service: 'open-workbench-bridge', version: 2, rootHash: 'deadbeef' }), false, '他目录桥不认');
  assert.equal(match({ ok: true, service: 'other', version: 2, rootHash: '4e8b0494' }), false);
});
