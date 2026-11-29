'use strict';
/* scripts/serve.js 契约：
 * ① --init 生成本地账号凭据与设备台账位置，口令只打印一次；
 * ② 未登录页面跳登录页；登录后注入同源桥基址与设备权限；
 * ③ data/*.json 与白名单外目录不可下载；跨站脚本加载被拒；
 * ④ /bridge/* 反代改写 Host、剥离 Origin/Cookie/Authorization、补 X-Open-Workbench；
 * ⑤ 远端写操作默认被拒；设备授权、免密、踢下线与口令轮换生效；
 * ⑥ 同步状态脱敏展示，畸形代理路径不能让进程退出。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const root = path.join(__dirname, '..', '..');
const serve = require('../../scripts/serve');

function tmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sa-serve-'));
}
function freePort() {
  return new Promise(function (resolve, reject) {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', function () {
      const p = s.address().port;
      s.close(function () { resolve(p); });
    });
  });
}
function run(args, env) {
  return new Promise(function (resolve) {
    const p = spawn(process.execPath, [path.join(root, 'scripts/serve.js')].concat(args), {
      env: Object.assign({}, process.env, env), stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '', err = '';
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { err += d; });
    p.on('exit', code => resolve({ code, out, err }));
  });
}
function req(port, pathname, opt) {
  const o = Object.assign({ host: '127.0.0.1', port: port, path: pathname, method: 'GET' }, opt || {});
  return new Promise(function (resolve, reject) {
    const r = http.request(o, function (res) {
      let b = Buffer.alloc(0);
      res.on('data', d => { b = Buffer.concat([b, d]); });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b.toString('utf8') }));
    });
    r.on('error', reject);
    r.end(o.body || undefined);
  });
}
function writeCfg(home, patch) {
  const fp = path.join(home, 'serve.json');
  const cfg = JSON.parse(fs.readFileSync(fp, 'utf8'));
  Object.assign(cfg, patch || {});
  fs.writeFileSync(fp, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  return cfg;
}
function jarMerge(jar, setCookie) {
  const list = setCookie == null ? [] : (Array.isArray(setCookie) ? setCookie : [String(setCookie)]);
  list.forEach(function (line) {
    const first = String(line).split(';')[0];
    const i = first.indexOf('=');
    if (i > 0) jar[first.slice(0, i)] = first.slice(i + 1);
  });
  return jar;
}
function cookieHeader(jar) {
  return Object.keys(jar).filter(k => jar[k] !== '').map(k => k + '=' + jar[k]).join('; ');
}
function cookiesOf(jar) { return { cookie: cookieHeader(jar) }; }
async function waitUp(port) {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await req(port, '/health');
      if (r.status === 200) return;
    } catch (e) { /* 未起 */ }
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('serve 未在 5s 内就绪');
}
function start(env) {
  return spawn(process.execPath, [path.join(root, 'scripts/serve.js')], {
    env: Object.assign({}, process.env, env), stdio: ['ignore', 'pipe', 'pipe']
  });
}
async function login(port, pass, opts) {
  const o = opts || {};
  const jar = o.jar || {};
  const first = await req(port, '/login?next=' + encodeURIComponent(o.next || '/'), { headers: Object.assign({ Accept: 'text/html' }, cookiesOf(jar)) });
  jarMerge(jar, first.headers['set-cookie']);
  const nonce = (first.body.match(/name="csrf" value="([^"]+)"/) || [])[1];
  assert.ok(nonce, '登录页应带 csrf');
  const form = new URLSearchParams({ csrf: nonce, next: o.next || '/', user: o.user || 'sa', pass: pass });
  if (o.trust) form.set('trust', '1');
  const r = await req(port, '/login', {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'http://127.0.0.1:' + port }, cookiesOf(jar)),
    body: form.toString()
  });
  jarMerge(jar, r.headers['set-cookie']);
  return { res: r, jar: jar };
}
async function getJson(port, pathname, jar) {
  return req(port, pathname, { headers: Object.assign({ Accept: 'application/json' }, cookiesOf(jar)) });
}
async function postJson(port, pathname, jar, body, withHeader) {
  return req(port, pathname, {
    method: 'POST',
    headers: Object.assign({
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Origin: 'http://127.0.0.1:' + port
    }, withHeader === false ? {} : { 'X-SA-Access': '1' }, cookiesOf(jar)),
    body: JSON.stringify(body || {})
  });
}
/* 静态根用临时站点：干净检出没有本机 refresh 生成的 data/*.js，
 * 直接用仓库根会让「登录后可读快照」在 OSS 包里恒 404。 */
function newEnv() {
  const home = tmpHome();
  const site = path.join(home, 'site');
  fs.mkdirSync(path.join(site, 'pages'), { recursive: true });
  fs.mkdirSync(path.join(site, 'data'), { recursive: true });
  fs.copyFileSync(path.join(root, 'pages', 'index.html'), path.join(site, 'pages', 'index.html'));
  fs.writeFileSync(path.join(site, 'data', 'data.js'), 'window.__SA_SNAPSHOT__ = {};\n');
  return { home: home, site: site, env: { OW_HOME: path.join(home, 'sa-home'), OW_SERVE_CONFIG: path.join(home, 'sa-home', 'serve.json'), OW_ROOT: site } };
}

test('inCidr / injectRemote / staticPathAllowed 纯函数', () => {
  assert.equal(serve.inCidr('192.168.110.20', '192.168.110.0/24'), true);
  assert.equal(serve.inCidr('192.168.111.20', '192.168.110.0/24'), false);
  assert.equal(serve.inCidr('10.1.2.3', '10.0.0.0/8'), true);
  const html = '<html><head><title>x</title></head></html>';
  const once = serve.injectRemote(html);
  assert.match(once, /window\.OW_REMOTE=1/);
  assert.match(once, /window\.OW_BRIDGE_BASE="\/bridge"/);
  assert.equal(serve.injectRemote(once), once);
  assert.equal(serve.staticPathAllowed('/'), true);
  assert.equal(serve.staticPathAllowed('/index.html'), true);
  assert.equal(serve.staticPathAllowed('/assets/css/app.css'), true);
  assert.equal(serve.staticPathAllowed('/tools/x.json'), false);
  assert.equal(serve.staticPathAllowed('/config/platforms.json'), false);
  assert.equal(serve.safeNext('//evil.example/x'), '/');
  assert.equal(serve.safeNext('/\\evil.example/x'), '/');
  assert.equal(serve.safeNext('/access.html'), '/access.html');
});

test('--init 生成 0600 凭据，口令只打印一次', async () => {
  const e = newEnv();
  const r = await run(['--init'], e.env);
  assert.equal(r.code, 0, r.err);
  const m = r.out.match(/口\s+令：([A-Za-z0-9_-]+)/);
  assert.ok(m, '应打印口令：' + r.out);
  assert.match(r.out, /登录页/);
  const st = fs.statSync(e.env.OW_SERVE_CONFIG);
  assert.equal(st.mode & 0o777, 0o600);
  const cfg = JSON.parse(fs.readFileSync(e.env.OW_SERVE_CONFIG, 'utf8'));
  assert.equal(cfg.user, 'sa');
  assert.equal(cfg.passHash, serve.hashPass(m[1], cfg.salt));
  assert.equal(fs.existsSync(path.join(e.env.OW_HOME, 'access.json')), false, '登录前不创建设备台账');
});

test('--reset-pass 保留部署配置并清空设备', async () => {
  const e = newEnv();
  const init = await run(['--init'], e.env);
  const oldPass = init.out.match(/口\s+令：([A-Za-z0-9_-]+)/)[1];
  const oldCfg = writeCfg(e.env.OW_HOME, { host: '192.168.1.5', port: 8899, allow: ['192.168.1.0/24'], bridge: 'http://127.0.0.1:9000' });
  fs.writeFileSync(path.join(e.env.OW_HOME, 'access.json'), '{"version":1,"devices":{}}', { mode: 0o600 });
  const r = await run(['--reset-pass'], e.env);
  assert.equal(r.code, 0, r.err);
  const pass = r.out.match(/口\s+令：([A-Za-z0-9_-]+)/)[1];
  const cfg = JSON.parse(fs.readFileSync(e.env.OW_SERVE_CONFIG, 'utf8'));
  assert.equal(cfg.host, oldCfg.host);
  assert.equal(cfg.port, oldCfg.port);
  assert.deepEqual(cfg.allow, oldCfg.allow);
  assert.equal(cfg.bridge, oldCfg.bridge);
  assert.notEqual(pass, oldPass);
  assert.equal(cfg.passHash, serve.hashPass(pass, cfg.salt));
  assert.equal(fs.existsSync(path.join(e.env.OW_HOME, 'access.json')), false);
});

test('登录 / 会话 / 静态注入 / 目录与 JSON 拦截', async () => {
  const e = newEnv();
  const init = await run(['--init'], e.env);
  const pass = init.out.match(/口\s+令：([A-Za-z0-9_-]+)/)[1];
  const port = await freePort();
  writeCfg(e.env.OW_HOME, { host: '127.0.0.1', port: port, bridge: 'http://127.0.0.1:' + port, allow: [] });
  const child = start(e.env);
  try {
    await waitUp(port);
    const noAuth = await req(port, '/', { headers: { Accept: 'text/html' } });
    assert.equal(noAuth.status, 303);
    assert.match(String(noAuth.headers.location || ''), /^\/login/);

    const bad = await login(port, 'wrong-password', { next: '/index.html' });
    assert.equal(bad.res.status, 401);
    assert.match(bad.res.body, /账号或口令不正确/);

    const ok = await login(port, pass, { next: '/index.html' });
    assert.equal(ok.res.status, 303);
    assert.equal(ok.res.headers.location, '/index.html');
    assert.ok(ok.jar.ow_access_sess, '应下发会话 Cookie');
    assert.ok(ok.jar.ow_access_dev, '应下发设备 Cookie');

    const page = await req(port, '/index.html', { headers: Object.assign({ Accept: 'text/html' }, cookiesOf(ok.jar)) });
    assert.equal(page.status, 200);
    assert.match(page.body, /window\.OW_REMOTE=1/);
    assert.match(page.body, /window\.OW_ACCESS=/);
    const js = await req(port, '/data/data.js', { headers: cookiesOf(ok.jar) });
    assert.equal(js.status, 200);
    const json = await req(port, '/data/data.json', { headers: cookiesOf(ok.jar) });
    assert.equal(json.status, 403);
    const tools = await req(port, '/tools/cases.json', { headers: cookiesOf(ok.jar) });
    assert.equal(tools.status, 404);

    const me = await getJson(port, '/access/me', ok.jar);
    assert.equal(me.status, 200);
    const meObj = JSON.parse(me.body);
    assert.equal(meObj.ok, true);
    assert.equal(meObj.device.write, true, '本机回环首次登录应有写权限');
    assert.equal(meObj.device.current, true);

    const out = await postJson(port, '/logout', ok.jar, {});
    assert.equal(out.status, 200);
    const after = await getJson(port, '/access/me', ok.jar);
    assert.equal(after.status, 401);
  } finally {
    child.kill('SIGTERM');
  }
});

test('免密设备：会话可重建，kick 后立即失效', async () => {
  const e = newEnv();
  const init = await run(['--init'], e.env);
  const pass = init.out.match(/口\s+令：([A-Za-z0-9_-]+)/)[1];
  const port = await freePort();
  writeCfg(e.env.OW_HOME, { host: '127.0.0.1', port: port, bridge: 'http://127.0.0.1:' + port, allow: [] });
  const child = start(e.env);
  try {
    await waitUp(port);
    const ok = await login(port, pass, { trust: true });
    assert.equal(ok.res.status, 303);
    const deviceOnly = { ow_access_dev: ok.jar.ow_access_dev };
    const auto = await req(port, '/index.html', { headers: Object.assign({ Accept: 'text/html' }, cookiesOf(deviceOnly)) });
    assert.equal(auto.status, 200, '可信设备无会话也应免密登录');
    const freshSession = (String(auto.headers['set-cookie'] || '').match(/ow_access_sess=([a-f0-9]+)/) || [])[1];
    assert.ok(freshSession, '免密登录应补发会话');

    const me = JSON.parse((await getJson(port, '/access/me', ok.jar)).body);
    const kick = await postJson(port, '/access/devices/' + me.device.id + '/kick', ok.jar, {});
    assert.equal(kick.status, 200);
    const denied = await req(port, '/login', { headers: Object.assign({ Accept: 'text/html' }, cookiesOf(deviceOnly)) });
    assert.equal(denied.status, 200, 'kick 后设备 Cookie 不再免密');
    assert.match(denied.body, /账号<\/label>/);
  } finally {
    child.kill('SIGTERM');
  }
});

test('设备只读拦截与按设备授权、跨站脚本和畸形代理路径', async () => {
  const e = newEnv();
  const init = await run(['--init'], e.env);
  const pass = init.out.match(/口\s+令：([A-Za-z0-9_-]+)/)[1];
  const port = await freePort();
  let writes = 0;
  let seen = null;
  const upstream = http.createServer(function (rq, rs) {
    if (rq.method === 'POST') writes++;
    seen = { url: rq.url, headers: rq.headers };
    if (rq.url === '/health') {
      rs.writeHead(200, { 'content-type': 'application/json' });
      return rs.end(JSON.stringify({ ok: true, service: 'open-workbench-bridge', version: 2 }));
    }
    rs.writeHead(200, { 'content-type': 'application/json' });
    rs.end(JSON.stringify({ ok: true, seen: rq.url }));
  });
  await new Promise(r => upstream.listen(0, '127.0.0.1', r));
  writeCfg(e.env.OW_HOME, { host: '127.0.0.1', port: port, bridge: 'http://127.0.0.1:' + upstream.address().port, allow: [] });
  const child = start(e.env);
  try {
    await waitUp(port);
    const a = await login(port, pass);
    const b = await login(port, pass);
    const meA = JSON.parse((await getJson(port, '/access/me', a.jar)).body);
    const devs = JSON.parse((await getJson(port, '/access/devices', a.jar)).body);
    assert.equal(devs.devices.length, 2);

    const proxied = await req(port, '/bridge/health?x=1', {
      headers: Object.assign({ Origin: 'http://127.0.0.1:' + port }, cookiesOf(a.jar))
    });
    assert.equal(proxied.status, 200);
    assert.equal(seen.url, '/health?x=1');
    assert.equal(seen.headers.host, '127.0.0.1:' + upstream.address().port);
    assert.equal(seen.headers.cookie, undefined);
    assert.equal(seen.headers.origin, undefined);
    assert.equal(seen.headers['x-open-workbench'], '1');
    const crossOrigin = await req(port, '/bridge/health', {
      headers: Object.assign({ Origin: 'http://evil.example' }, cookiesOf(a.jar))
    });
    assert.equal(crossOrigin.status, 403);

    const noHeader = await postJson(port, '/access/devices/' + meA.device.id + '/write', b.jar, { write: false }, false);
    assert.equal(noHeader.status, 403, '管理接口必须带 X-SA-Access');

    const revoke = await postJson(port, '/access/devices/' + meA.device.id + '/write', b.jar, { write: false });
    assert.equal(revoke.status, 200);
    const denied = await req(port, '/bridge/write', {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:' + port }, cookiesOf(a.jar)),
      body: '{}'
    });
    assert.equal(denied.status, 403, '只读设备的桥写操作应被拒');
    assert.equal(writes, 0);

    const grant = await postJson(port, '/access/devices/' + meA.device.id + '/write', b.jar, { write: true });
    assert.equal(grant.status, 200);
    const allowed = await req(port, '/bridge/write', {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:' + port }, cookiesOf(a.jar)),
      body: '{}'
    });
    assert.equal(allowed.status, 200, '授权后桥写操作应放行');
    assert.equal(writes, 1);

    const cross = await req(port, '/data/data.js', {
      headers: Object.assign({ 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Dest': 'script' }, cookiesOf(a.jar))
    });
    assert.equal(cross.status, 403);

    const malformed = await req(port, '/bridge/health%0D%0AX-Review:%20x', { headers: cookiesOf(a.jar) });
    assert.notEqual(malformed.status, 500);
    const health = await req(port, '/health');
    assert.equal(health.status, 200, '畸形路径不能让 serve 退出');

    const kicked = await postJson(port, '/access/devices/' + meA.device.id + '/kick', b.jar, {});
    assert.equal(kicked.status, 200);
    const afterKick = await getJson(port, '/access/me', a.jar);
    assert.equal(afterKick.status, 401);
  } finally {
    child.kill('SIGTERM');
    upstream.close();
  }
});

test('口令轮换：其他设备下线，旧口令失效', async () => {
  const e = newEnv();
  const init = await run(['--init'], e.env);
  const pass = init.out.match(/口\s+令：([A-Za-z0-9_-]+)/)[1];
  const port = await freePort();
  writeCfg(e.env.OW_HOME, { host: '127.0.0.1', port: port, bridge: 'http://127.0.0.1:' + port, allow: [] });
  const child = start(e.env);
  try {
    await waitUp(port);
    const a = await login(port, pass);
    const b = await login(port, pass);
    const changed = await postJson(port, '/access/password', a.jar, { current: pass, next: 'new-password-123' });
    assert.equal(changed.status, 200);
    assert.equal((await getJson(port, '/access/me', a.jar)).status, 200, '当前设备保留会话');
    assert.equal((await getJson(port, '/access/me', b.jar)).status, 401, '其他设备会话失效');
    const old = await login(port, pass, { next: '/index.html' });
    assert.equal(old.res.status, 401);
    const fresh = await login(port, 'new-password-123', { next: '/index.html' });
    assert.equal(fresh.res.status, 303);
  } finally {
    child.kill('SIGTERM');
  }
});

test('同步状态脱敏展示', async () => {
  const e = newEnv();
  const init = await run(['--init'], e.env);
  const pass = init.out.match(/口\s+令：([A-Za-z0-9_-]+)/)[1];
  const port = await freePort();
  writeCfg(e.env.OW_HOME, { host: '127.0.0.1', port: port, bridge: 'http://127.0.0.1:' + port, allow: [] });
  const syncDir = path.join(e.env.OW_HOME, 'sync');
  fs.mkdirSync(syncDir, { recursive: true });
  fs.writeFileSync(path.join(e.env.OW_HOME, 'sync.json'), JSON.stringify({
    role: 'macmini', channel: 'auto', peer: { host: 'macbook.local', root: '/srv/open-workbench' },
    oss: { bucket: 'secret-bucket', prefix: 'snapshots', profile: 'secret-profile' }
  }));
  fs.writeFileSync(path.join(syncDir, 'state.json'), JSON.stringify({
    pushed: { macmini: { at: '2026-10-31T01:00:00.000Z', via: 'lan', digest: 'sha256:aaaaaaaa' } },
    applied: { macbook: { at: '2026-10-31T00:50:00.000Z', via: 'oss', digest: 'sha256:bbbbbbbb', pulledAt: '2026-10-31T00:55:00.000Z' } }
  }));
  fs.writeFileSync(path.join(syncDir, 'macmini.json'), JSON.stringify({ files: ['data/a.js'], digest: 'sha256:aaaaaaaa', at: '2026-10-31T01:00:00.000Z' }));
  fs.writeFileSync(path.join(syncDir, 'macbook.json'), JSON.stringify({ files: ['data/b.js', 'data/c.js'], digest: 'sha256:bbbbbbbb', at: '2026-10-31T00:50:00.000Z' }));
  const child = start(e.env);
  try {
    await waitUp(port);
    const ok = await login(port, pass);
    const r = await getJson(port, '/access/sync', ok.jar);
    assert.equal(r.status, 200);
    assert.doesNotMatch(r.body, /secret-bucket|secret-profile|Users\/secret/);
    const j = JSON.parse(r.body);
    assert.equal(j.configured, true);
    assert.equal(j.role, 'macmini');
    assert.equal(j.peer.files, 2);
    assert.equal(j.own.files, 1);
    assert.match(j.pushed.digest, /^aaaaaaaa/);
  } finally {
    child.kill('SIGTERM');
  }
});
