'use strict';
/* ECS 网关根挂载反代（scripts/lib/wakeproxy.js）：监听发现协议（/__sa-wakeproxy）、
 * Basic Auth 注入、嵌入限制头剥离、30x Location 收敛、Host 伪造拒绝、WebSocket 透传；
 * 另以源码断言锁定两张页面的自动免手动接线（ECS Tab 按 /health.proxies 走代理、
 * AgentLoop 票据自动续期与桥自动重连）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const wakeproxy = require('../scripts/lib/wakeproxy');

/* ---------------- 假上游：Basic Auth 校验 + 嵌入限制头 + 302 + 最小 WS 握手 ---------------- */
let UP_BASE = '';  /* 由 listen(0) 分配，避免与并行用例的随机端口撞车 */
const USER = 'ecs-user', SECRET = 'ecs-secret';
const GOOD = 'Basic ' + Buffer.from(USER + ':' + SECRET).toString('base64');

const upstream = http.createServer(function (req, res) {
  if (req.headers.authorization !== GOOD) { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="x"' }); return res.end('denied'); }
  if (req.url === '/redir') { res.writeHead(302, { Location: '/echo?from=redir' }); return res.end(); }
  if (req.url.indexOf('/echo') === 0) {
    res.writeHead(200, { 'Content-Type': 'application/json', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "frame-ancestors 'none'" });
    return res.end(JSON.stringify({ ok: true, url: req.url, auth: 'passed' }));
  }
  res.writeHead(404); res.end('nope');
});
upstream.on('upgrade', function (req, socket) {
  if (req.headers.authorization !== GOOD) { socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n'); return; }
  const key = req.headers['sec-websocket-key'];
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  /* 服务端帧不掩码：直接推一条文本帧，验证隧道双向可达 */
  socket.write(Buffer.concat([Buffer.from([0x81, 0x05]), Buffer.from('hello')]));
});

let tmpRoot = '', px = null, ecsPort = 0;

function reqProxy(p, opt) {
  opt = opt || {};
  return fetch('http://127.0.0.1:' + ecsPort + p, { method: opt.method || 'GET', headers: opt.headers, body: opt.body, redirect: 'manual' })
    .then(async r => ({ status: r.status, headers: r.headers, text: await r.text() }));
}

test.before(async () => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-wakeproxy-'));
  fs.mkdirSync(path.join(tmpRoot, 'tools'), { recursive: true });
  /* credctl stub：wakeproxy 以 root 隔离 require，注入固定条目，不碰真实凭据库 */
  fs.writeFileSync(path.join(tmpRoot, 'tools', 'credctl.js'), "module.exports = { get: function (n) { return n === 'stub-cred' ? { user: '" + USER + "', password: '" + SECRET + "' } : null; } };");
  await new Promise(r => upstream.listen(0, '127.0.0.1', r));
  UP_BASE = 'http://127.0.0.1:' + upstream.address().port;
  writeLifecycle();
  px = await wakeproxy.create({ root: tmpRoot, rootHash: 'cafe1234', ports: [0, 0, 0] }); /* 随机口，不与在跑的真桥（占 8770）撞车 */
  const ecs = px.list.filter(x => x.id === 'ecs')[0];
  assert.ok(ecs, 'ecs 监听必须起来');
  ecsPort = ecs.port;
  assert.ok(ecsPort > 0, '随机口必须解析出实际端口');
});

function writeLifecycle(dropEcs) {
  const eps = [
    { id: 'ecs', t: 'ECS', url: UP_BASE, cred: 'stub-cred' },
    { id: 'nocred', t: 'N', url: UP_BASE },
    { id: 'auto', t: 'A', url: 'auto' },
    { id: 'dead', t: 'D', url: 'http://127.0.0.1:1' }
  ].filter(e => !dropEcs || e.id !== 'ecs');
  fs.writeFileSync(path.join(tmpRoot, 'tools', 'lifecycle.json'), JSON.stringify({ wake: { endpoints: eps } }));
}

test.after(() => {
  upstream.close();
  if (px) px.close();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('target: lifecycle.json 解析 + cred 注入 Basic；auto/未配置/缺条目各有归宿', () => {
  const t = wakeproxy.target('ecs', tmpRoot);
  assert.equal(t.base.href, UP_BASE + '/');
  assert.equal(t.auth, GOOD, 'credctl stub 条目须注入为 Basic 头');
  assert.equal(wakeproxy.target('auto', tmpRoot), null, 'url=auto 不代理');
  assert.equal(wakeproxy.target('missing', tmpRoot), null, '未配置端点不代理');
  assert.equal(wakeproxy.target('nocred', tmpRoot).auth, '', '无 cred 配置 = 不带认证直转');
  assert.equal(wakeproxy.target('ecs', path.join(tmpRoot, 'empty-does-not-exist')), null, 'lifecycle 缺失不炸');
});

test('create: 每个带 url 的 endpoint 一个根挂载监听，auto 不占位', () => {
  assert.equal(px.list.length, 3, 'ecs + nocred + dead 三个监听（auto 排除）');
  const ports = px.list.map(x => x.port);
  assert.equal(new Set(ports).size, ports.length, '端口互不冲突');
});

test('发现协议：/__sa-wakeproxy 返回 service/id/port/rootHash', async () => {
  const r = await reqProxy('/__sa-wakeproxy');
  assert.equal(r.status, 200);
  const j = JSON.parse(r.text);
  assert.equal(j.service, 'sa-wakeproxy');
  assert.equal(j.id, 'ecs');
  assert.equal(j.port, ecsPort);
  assert.equal(j.rootHash, 'cafe1234');
});

test('forward: 路径与 query 透传、Authorization 注入、嵌入限制头剥离', async () => {
  const r = await reqProxy('/echo?a=1&b=%E4%B8%AD');
  assert.equal(r.status, 200);
  const j = JSON.parse(r.text);
  assert.equal(j.auth, 'passed', '上游必须收到桥注入的 Basic Auth');
  assert.equal(j.url, '/echo?a=1&b=%E4%B8%AD');
  assert.equal(r.headers.get('x-frame-options'), null, 'X-Frame-Options 必须剥离（iframe 嵌入）');
  assert.equal(r.headers.get('content-security-policy'), null, 'CSP 必须剥离');
});

test('M3: 无 Origin 请求按 Sec-Fetch-Site 分流——cross-site 拒（外站嵌入/CSRF），same-site/none/无头放行', async () => {
  const raw = (headers) => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: ecsPort, path: '/echo', headers }, res => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    r.on('error', reject);
    r.end();
  });
  assert.equal(await raw({ 'Sec-Fetch-Site': 'cross-site' }), 403, '外站 iframe 导航（clickjacking）与跨站表单必须拒');
  assert.equal(await raw({ 'Sec-Fetch-Site': 'cross-site', 'Origin': 'null' }), 403, '沙箱 iframe（Origin:null + cross-site）必须拒');
  assert.equal(await raw({ 'Sec-Fetch-Site': 'same-site' }), 200, '桥 http 页内嵌（8765 → 8770 同站）放行');
  assert.equal(await raw({ 'Sec-Fetch-Site': 'none' }), 200, '地址栏直达放行');
  assert.equal(await raw({}), 200, 'curl / 本机工具（无 Sec-Fetch 头）放行');
});

test('forward: 未配置端点 404、上游宕 502、Host 伪造 403', async () => {  writeLifecycle(true); /* 逐请求现读 lifecycle：删掉 ecs 后同端口即刻 404 */
  const nf = await reqProxy('/echo');
  assert.equal(nf.status, 404);
  writeLifecycle(false);
  const ok = await reqProxy('/echo');
  assert.equal(ok.status, 200, '恢复配置后即刻生效（凭据逐请求现读）');
  const dead = px.list.filter(x => x.id === 'dead')[0];
  const dr = await fetch('http://127.0.0.1:' + dead.port + '/echo');
  assert.equal(dr.status, 502, '上游连接拒绝必须 502 JSON（非 5xx 裸异常）');
  const forged = await new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: ecsPort, path: '/echo', headers: { host: 'evil.example' } }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    r.on('error', reject); r.end();
  });
  assert.equal(forged, 403, 'Host 非回环（DNS rebinding）必须拒');
});

test('forward: 同上游 30x Location 收敛为相对路径', async () => {
  const r = await reqProxy('/redir', { redirect: 'manual' });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), '/echo?from=redir');
});

test('upgrade: WebSocket 101 握手透传（含 Accept 计算）+ 服务端帧经隧道到达', async () => {
  const raw = await new Promise(function (resolve, reject) {
    const sock = net.connect(ecsPort, '127.0.0.1', function () {
      sock.write('GET /ws HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n');
    });
    const want = Buffer.concat([Buffer.from([0x81, 0x05]), Buffer.from('hello')]);
    let buf = Buffer.alloc(0);
    sock.on('data', d => {
      buf = Buffer.concat([buf, d]);
      if (buf.indexOf(want) >= 0) { sock.end(); resolve(buf); }
    });
    sock.on('error', reject);
    setTimeout(() => reject(new Error('ws 帧 5s 未到达：' + buf.toString('latin1').slice(0, 200))), 5000);
  });
  const head = raw.toString('latin1').split('\r\n\r\n')[0];
  assert.match(head, /^HTTP\/1\.1 101/);
  /* s3pPLMBiTxaQ9kYGzzhZRbK+xOo= = sha1(dGhlIHNhbXBsZSBub25jZQ== + GUID) 的标准答案；代理重建头为小写，WS 头本就不分大小写 */
  assert.match(head, /sec-websocket-accept: s3pPLMBiTxaQ9kYGzzhZRbK\+xOo=/i);
  const idx = raw.indexOf(Buffer.concat([Buffer.from([0x81, 0x05]), Buffer.from('hello')]));
  assert.ok(idx > 0, '上游推送的文本帧必须穿过代理隧道');
});

test('close: 收尾后端口释放（同池可复用）', async () => {
  px.close();
  const again = await wakeproxy.create({ root: tmpRoot, rootHash: 'x', ports: [0, 0, 0] });
  assert.equal(again.list.length, px.list.length, '关闭后同池端口应可重新占用');
  again.close();
  px = again; /* test.after 里再关一次，幂等由 close 的 try 兜住 */
});

test('页面接线源码断言：ECS 内嵌按 /health.proxies 走根挂载代理、file:// 改经桥 http 同站打开、AgentLoop 票据自动续期与桥自动重连', () => {
  const agents = fs.readFileSync(path.join(ROOT, 'plugins', 'agentops', 'assets', 'pages', 'agents.js'), 'utf8');
  assert.match(agents, /health\.proxies/, 'ECS 内嵌必须经 /health.proxies 发现代理端口');
  assert.match(agents, /127\.0\.0\.1:' \+ px\.port/, 'iframe base 必须指向根挂载监听');
  /* 会话 Cookie 为 SameSite=Lax：file:// 下 iframe 跨站不持久，整页须改经桥 http 同站打开 */
  assert.match(agents, /location\.replace\(S\.bridge\.state\(\)\.base/, 'file:// 且桥在线时必须整页改经桥 http 打开');
  assert.match(agents, /wakeFrames/, '三端 Tab 必须内嵌 Console iframe');
  const al = fs.readFileSync(path.join(ROOT, 'plugins', 'agentops', 'assets', 'pages', 'agentloop.js'), 'utf8');
  assert.match(al, /function scheduleTicket\(/, '必须存在票据续期排程');
  assert.match(al, /mountViews\(tk\)[\s\S]{0,80}scheduleTicket\(tk\)/, '挂载视图后必须排程续期');
  assert.match(al, /refreshTicket\(true\)/, '排程到点走自动续期');
  assert.match(al, /waitBridge|bridgeWait/, '桥离线必须自动重连');
});
