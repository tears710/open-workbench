'use strict';
/* bridge 安全红线：临时 OW_HOME + 独立端口拉起 bridge，预置一个已登录用户（不走 CRD）；
   预置的是旧版按域 cookies 结构，顺带验证迁移为共享 session */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.join(__dirname, '..');
const PORT = 18765 + Math.floor(Math.random() * 1000);
const BASE = 'http://127.0.0.1:' + PORT;
const SECRET = 'SECRETVALUE_' + 'x'.repeat(40);
const EMP = 'T00001';

let home, sroot, child;

function seed() {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-home-'));
  sroot = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-root-'));
  fs.mkdirSync(path.join(sroot, 'data'), { recursive: true });
  const udir = path.join(home, 'users', EMP);
  fs.mkdirSync(udir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(home, 'active.json'), JSON.stringify({ empId: EMP, at: new Date().toISOString() }), { mode: 0o600 });
  fs.writeFileSync(path.join(udir, 'profile.json'), JSON.stringify({
    version: 1,
    user: { empId: EMP, nick: '测试', realName: '张三', avatar: 'https://work.example.com/photo/' + EMP + '.220x220.jpg' },
    source: { mode: 'manual', chromeProfile: 'Default' },
    cookies: { 'crd.example.com': { value: 'SESSION=' + SECRET, updatedAt: new Date().toISOString() } },
    prefs: {}
  }), { mode: 0o600 });
}

function req(method, p, opt) {
  opt = opt || {};
  const headers = Object.assign({ 'Content-Type': 'application/json' }, opt.bridge === false ? {} : { 'X-Open-Workbench': '1' }, opt.headers || {});
  return fetch(BASE + p, { method, headers, body: opt.body ? JSON.stringify(opt.body) : undefined })
    .then(async r => ({ status: r.status, text: await r.text(), headers: r.headers }));
}

test.before(async () => {
  seed();
  child = spawn(process.execPath, [path.join(root, 'scripts', 'bridge.js')], {
    env: Object.assign({}, process.env, { OW_HOME: home, OW_ROOT: sroot, OW_BRIDGE_PORT: String(PORT), OW_EVENTS_HOST: 'off' }),
    stdio: 'ignore'
  });
  for (let i = 0; i < 50; i++) {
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

test('non-loopback Origin is rejected with 403', async () => {
  const r = await req('GET', '/auth/status', { headers: { Origin: 'https://evil.example.com' } });
  assert.equal(r.status, 403);
  const h = await req('GET', '/health', { headers: { Origin: 'https://evil.example.com' } });
  assert.equal(h.status, 403);
});

test('CORS echoes loopback origin only, never *', async () => {
  const r = await req('OPTIONS', '/profile', { headers: { Origin: 'http://127.0.0.1:5500' } });
  assert.equal(r.status, 204);
  assert.equal(r.headers.get('access-control-allow-origin'), 'http://127.0.0.1:5500');
  const n = await req('GET', '/health', { headers: { Origin: 'null' } });
  assert.equal(n.headers.get('access-control-allow-origin'), 'null');
  const plain = await req('GET', '/health');
  assert.notEqual(plain.headers.get('access-control-allow-origin'), '*');
});

test('requests without X-Open-Workbench are rejected', async () => {
  const w = await req('PUT', '/profile/session', { bridge: false, body: { value: 'a=b' } });
  assert.equal(w.status, 403);
  const g = await req('GET', '/profile', { bridge: false });
  assert.equal(g.status, 403);
});

test('/auth/status returns identity without cookies', async () => {
  const r = await req('GET', '/auth/status');
  assert.equal(r.status, 200);
  const j = JSON.parse(r.text);
  assert.equal(j.user.empId, EMP);
  assert.equal(j.user.nick, '测试');
  assert.ok(!r.text.includes(SECRET));
  assert.ok(!/"cookies"\s*:\s*\{/.test(r.text));
});

test('/metrics is header-gated and exposes only aggregate counts', async () => {
  const no = await req('GET', '/metrics', { bridge: false });
  assert.equal(no.status, 403);
  const r = await req('GET', '/metrics');
  assert.equal(r.status, 200);
  const j = JSON.parse(r.text);
  assert.equal(j.ok, true);
  assert.equal(j.service, 'open-workbench-bridge');
  assert.equal(j.version, 2);
  assert.equal(typeof j.uptimeSec, 'number');
  assert.equal(typeof j.busy, 'boolean');
  assert.equal(j.auth, true);
  assert.ok(j.stale && typeof j.stale.groups === 'number' && typeof j.stale.due === 'number');
  assert.ok(j.jobs && typeof j.jobs.runs === 'number' && typeof j.jobs.queued === 'number');
  assert.ok(!r.text.includes(SECRET));
  assert.ok(!r.text.includes(home) && !r.text.includes(sroot));
  assert.ok(!/cookie|token|secret|"root"|"user"/i.test(r.text));
});

test('/profile returns one masked shared session (legacy cookies migrated)', async () => {
  const r = await req('GET', '/profile');
  assert.equal(r.status, 200);
  assert.ok(!r.text.includes(SECRET));
  const j = JSON.parse(r.text);
  assert.ok(!('cookies' in j));
  assert.ok(j.session && j.session.set);
  assert.ok(!('value' in j.session));
  assert.deepEqual(j.session.domains, ['example.com', 'example.com']);
  assert.equal(j.session.state, 'set');
  assert.equal(j.sessionBad, false);
});

test('session write is not echoed and profile stays 0600', async () => {
  const val = 'tok=' + 'Z'.repeat(30) + '; sid=PLAINTEXT_CANARY_123';
  const r = await req('PUT', '/profile/session', { body: { value: val } });
  assert.equal(r.status, 200);
  assert.ok(!r.text.includes('PLAINTEXT_CANARY_123'));
  assert.deepEqual(JSON.parse(r.text).names, ['tok', 'sid']);
  const fp = path.join(home, 'users', EMP, 'profile.json');
  assert.equal(fs.statSync(fp).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.join(home, 'users', EMP)).mode & 0o777, 0o700);
  const raw = JSON.parse(fs.readFileSync(fp, 'utf8'));
  assert.ok(raw.session.value.includes('PLAINTEXT_CANARY_123'));
  assert.equal(raw.cookies, undefined);
  assert.ok(!fs.readFileSync(fp, 'utf8').includes(SECRET));
});

test('empty or unparsable session returns 400; delete clears it', async () => {
  for (const v of ['', '   ', 'no-equals-here']) {
    const r = await req('PUT', '/profile/session', { body: { value: v } });
    assert.equal(r.status, 400, JSON.stringify(v));
  }
  const d = await req('DELETE', '/profile/session', { body: {} });
  assert.equal(d.status, 200);
  const j = JSON.parse(d.text);
  assert.equal(j.removed, true);
  assert.equal(j.session.set, false);
  assert.equal(j.session.state, 'unset');
  assert.equal(j.sessionBad, true);
  const s = JSON.parse((await req('GET', '/auth/status')).text);
  assert.equal(s.sessionState, 'unset');
});

test('oversized cookie and body are rejected', async () => {
  const big = await req('PUT', '/profile/session', { body: { value: 'a=' + 'x'.repeat(17 * 1024) } });
  assert.equal(big.status, 400);
  const huge = await req('PUT', '/profile/session', { body: { value: 'a=' + 'x'.repeat(300 * 1024) } }).catch(() => ({ status: 413 }));
  assert.equal(huge.status, 413);
});

test('config writes are whitelisted and stored 0600', async () => {
  const r = await req('PUT', '/config', { body: { browser: { cdp: 'http://evil.example.com/' }, refresh: { groups: { ops: false } }, bogus: 1 } });
  assert.equal(r.status, 200);
  const fp = path.join(home, 'config.json');
  const cfg = JSON.parse(fs.readFileSync(fp, 'utf8'));
  assert.equal(cfg.refresh.groups.ops, false);
  assert.equal(cfg.bogus, undefined);
  assert.ok(!cfg.browser || !cfg.browser.cdp);
  assert.equal(fs.statSync(fp).mode & 0o777, 0o600);
});

test('unknown refresh group and deleting the active user are refused', async () => {
  const g = await req('POST', '/refresh', { body: { group: 'rm -rf' } });
  assert.equal(g.status, 400);
  const d = await req('DELETE', '/users/' + EMP, { body: { confirm: EMP } });
  assert.equal(d.status, 409);
  const c = await req('DELETE', '/users/OTHER1', { body: { confirm: 'nope' } });
  assert.equal(c.status, 400);
});

test('cockpit prefs are clamped to whitelisted numeric keys', async () => {
  const r = await req('PUT', '/profile/prefs', { body: { cockpit: { atRecentH: '12', stalePplH: 99999, evil: '<script>', gaapDropPct: 'x' } } });
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.text).prefs.cockpit, { atRecentH: 12, stalePplH: 720 });
});


test('/chrome/profiles lists selectable browsers and accepts a browser switch', async () => {
  const ch = await req('GET', '/chrome/profiles?browser=edge');
  assert.equal(ch.status, 200);
  const j = JSON.parse(ch.text);
  assert.equal(j.browser, 'edge');
  assert.ok(Array.isArray(j.browsers));
  assert.deepEqual(j.browsers.map(b => b.id).sort(), ['brave', 'chrome', 'chromium', 'edge', 'vivaldi']);
  assert.ok(j.browsers.every(b => typeof b.installed === 'boolean' && Array.isArray(b.profiles)));
  assert.ok(!ch.text.includes(SECRET));
  const bad = await req('PUT', '/profile/source', { body: { mode: 'chrome', browser: 'safari' } });
  assert.equal(bad.status, 400);
  const ok = await req('PUT', '/profile/source', { body: { mode: 'chrome', browser: 'brave', chromeProfile: 'Default' } });
  assert.equal(ok.status, 200);
  const v = JSON.parse(ok.text);
  assert.equal(v.source.browser, 'brave');
  assert.ok(v.login && v.login.oaUrl);
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'users', EMP, 'profile.json'), 'utf8')).source.browser, 'brave');
});

test('logout removes active.json but keeps profile', async () => {
  const r = await req('POST', '/auth/logout', { body: {} });
  assert.equal(r.status, 200);
  assert.ok(!fs.existsSync(path.join(home, 'active.json')));
  assert.ok(fs.existsSync(path.join(home, 'users', EMP, 'profile.json')));
  const s = JSON.parse((await req('GET', '/auth/status')).text);
  assert.ok(!s.user);
});
