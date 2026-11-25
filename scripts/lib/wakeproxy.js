'use strict';
/*
 * Open Workbench · ECS 网关根挂载反向代理（数字员工页免手动 Basic Auth）
 *
 * 数字员工页 ECS Tab 内嵌 multica 网关，直连时浏览器 Basic Auth 弹框要用户手输一次；
 * 本模块为每个配置了 url 的远端 endpoint（tools/lifecycle.json wake.endpoints，与
 * scripts/lib/lifecycle/presales.js 探测同源同口径）在 127.0.0.1:8770–8779 开一个「根挂载」监听，
 * 桥侧注入 credctl 条目的 Authorization——iframe 直指监听根路径，上游 SPA 的
 * location.pathname 路由 / 相对资源 / SSE 全部按直连语义工作，零内容改写。
 *
 * 为什么根挂载而非 /wake-proxy/<id>/ 子路径：网关 Console 是手写路由的 SPA
 * （直接读 location.pathname，pushState 根相对路径），子路径下页面内导航与
 * 前进后退都会逃出代理命名空间，内容改写无法弥补。
 *
 * 发现协议：GET /__sa-wakeproxy → { service:'sa-wakeproxy', id, rootHash, port }；
 * 主桥 GET /health.proxies 带 [{id,port}]，页面据此直连，无需再探测端口。
 *
 * 红线：仅 bind 127.0.0.1；Host/Origin 回环校验与主桥 allowedReq 同口径；
 * 凭据只在桥进程内拼装请求头，不入页面、不入快照、不回显、不落日志；
 * 目标只能取自 lifecycle.json 白名单，不接受请求指定任意上游。
 * 附带：剥离 X-Frame-Options / CSP（解除 iframe 嵌入限制）、请求侧
 * accept-encoding=identity、同上游 30x Location 收敛为相对路径、WebSocket upgrade 透传。
 */
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const PORT_POOL = [8770, 8771, 8772, 8773, 8774, 8775, 8776, 8777, 8778, 8779];
const MARKER = '/__sa-wakeproxy';
/* 逐跳头与嵌入限制头：转发前剔除；accept-encoding 单独置 identity（透传原始流不处理压缩） */
const STRIP_REQ = ['host', 'connection', 'keep-alive', 'proxy-authorization', 'proxy-authenticate', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'accept-encoding'];
const STRIP_RES = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'x-frame-options', 'content-security-policy'];

function readJson(fp) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; } }

/* 目标解析：lifecycle.json wake.endpoints[id]；url 为空 / auto / 非 http(s) → null（未配置）。
 * Basic Auth 由 ep.cred 指向的 credctl 条目注入，逐请求现读——credctl set 后即刻生效。 */
function target(id, root) {
  const file = path.join(root || ROOT, 'tools', 'lifecycle.json');
  const eps = ((readJson(file) || {}).wake || {}).endpoints || [];
  const ep = eps.filter(e => e && e.id === id)[0];
  if (!ep || !ep.url || ep.url === 'auto') return null;
  let base;
  try { base = new URL(ep.url); } catch (e) { return null; }
  if (base.protocol !== 'http:' && base.protocol !== 'https:') return null;
  let auth = '';
  if (ep.cred) {
    try {
      const it = require(path.join(root || ROOT, 'tools', 'credctl.js')).get(String(ep.cred).slice(0, 80));
      if (it && it.user) auth = 'Basic ' + Buffer.from(String(it.user) + ':' + String(it.password || '')).toString('base64');
    } catch (e) { /* 条目缺失 = 不带认证直转，由上游 401 说话 */ }
  }
  return { id, base, auth };
}

/* 与主桥 allowedReq 同口径：Host 必须回环（挡 DNS rebinding）；带 Origin 时只认回环。
 * 无 / null Origin（外站 iframe 导航不发 Origin、沙箱 iframe 发 null、file:// 页发 null）时按
 * Sec-Fetch-Site 分流：本站页面（same-site，如桥 http 页嵌 ECS iframe）与地址栏直达（none）放行，
 * 外站发起（cross-site——clickjacking 嵌入与跨站表单 CSRF）拒绝。无该头（curl/工具）放行。 */
function guard(req) {
  if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(String(req.headers.host || ''))) return false;
  const org = req.headers.origin;
  if (org == null || org === 'null') {
    return String(req.headers['sec-fetch-site'] || '').toLowerCase() !== 'cross-site';
  }
  try { return /^(127\.0\.0\.1|localhost|\[::1\])$/.test(new URL(org).hostname); } catch (e) { return false; }
}

/* 同上游重定向收敛为相对路径（根挂载下 pathname 即上游路径）；跨上游（外跳 SSO）保原样让浏览器直连 */
function rewriteLocation(loc, t, up) {
  try {
    const u = new URL(String(loc), up);
    if (u.host === t.base.host) return u.pathname + u.search + u.hash;
  } catch (e) { /* 保原样 */ }
  return loc;
}

function pickHeaders(src, strip) {
  const out = {};
  for (const k of Object.keys(src)) if (strip.indexOf(k.toLowerCase()) < 0) out[k] = src[k];
  return out;
}

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(body);
}

/* HTTP 透传：GET/HEAD/POST/… 全方法，path 即上游 path */
function forward(req, res, t) {
  let up;
  try { up = new URL(req.url, t.base); } catch (e) { return json(res, 400, { ok: false, note: '代理路径不合法' }); }
  const mod = up.protocol === 'https:' ? https : http;
  const headers = pickHeaders(req.headers, STRIP_REQ);
  headers.host = up.host;
  headers['accept-encoding'] = 'identity';
  if (t.auth) headers.authorization = t.auth;
  const timer = setTimeout(() => { try { ureq.destroy(); } catch (e) { /* 已断 */ } }, 30000);
  const ureq = mod.request(up, { method: req.method, headers: headers }, ures => {
    clearTimeout(timer);
    const h = pickHeaders(ures.headers, STRIP_RES);
    if (h.location) h.location = rewriteLocation(h.location, t, up);
    res.writeHead(ures.statusCode || 502, h);
    ures.pipe(res);
    ures.on('error', () => { try { res.destroy(); } catch (e) { /* 已断 */ } });
  });
  ureq.on('error', e => {
    clearTimeout(timer);
    if (!res.headersSent) return json(res, 502, { ok: false, note: 'wake 端点不可达：' + String(e.message || e).slice(0, 120) });
    try { res.destroy(); } catch (x) { /* 已断 */ }
  });
  req.pipe(ureq);
  req.on('error', () => { try { ureq.destroy(); } catch (e) { /* 已断 */ } });
}

/* WebSocket 透传：console 实时流走 upgrade */
function forwardUpgrade(req, socket, head, t) {
  const kill = () => { try { socket.destroy(); } catch (e) { /* 已断 */ } };
  let up;
  try { up = new URL(req.url, t.base); } catch (e) { return kill(); }
  const mod = up.protocol === 'https:' ? https : http;
  const headers = pickHeaders(req.headers, STRIP_REQ);
  headers.host = up.host;
  headers.connection = 'Upgrade';
  headers.upgrade = req.headers.upgrade || 'websocket';
  if (t.auth) headers.authorization = t.auth;
  const ureq = mod.request(up, { method: 'GET', headers: headers });
  ureq.end();
  const timer = setTimeout(kill, 15000);
  const cleanup = (a, b) => () => { clearTimeout(timer); for (const s of [a, b]) { try { s.destroy(); } catch (e) { /* 已断 */ } } };
  ureq.on('upgrade', (ures, nsock, nhead) => {
    clearTimeout(timer);
    let line = 'HTTP/' + (ures.httpVersion || '1.1') + ' ' + ures.statusCode + ' ' + (ures.statusMessage || '') + '\r\n';
    for (const k of Object.keys(ures.headers)) {
      if (['connection', 'upgrade', 'transfer-encoding'].indexOf(k) >= 0) continue;
      const v = ures.headers[k];
      line += k + ': ' + (Array.isArray(v) ? v.join(', ') : v) + '\r\n';
    }
    try {
      socket.write(line + '\r\n');
      if (nhead && nhead.length) socket.write(nhead);
      nsock.pipe(socket);
      socket.pipe(nsock);
    } catch (e) { return cleanup(nsock, socket)(); }
    nsock.on('error', cleanup(nsock, socket));
    socket.on('error', cleanup(nsock, socket));
    nsock.on('close', cleanup(nsock, socket));
    socket.on('close', cleanup(nsock, socket));
    nsock.on('end', cleanup(nsock, socket)); /* 半关闭（FIN）也算断：WS 无半开语义，直接双向销毁 */
    socket.on('end', cleanup(nsock, socket));
  });
  ureq.on('response', () => { clearTimeout(timer); kill(); }); /* 上游拒绝升级 */
  ureq.on('error', cleanup(null, null));
  socket.on('error', cleanup(null, null));
}

/* 为每个配置了 url 的远端 endpoint 起一个根挂载监听（默认端口池 8770–8779 依次取空闲，
 * opts.ports 可注入自定义池、0 表示随机口——测试用，避免与在跑的桥撞车）。
 * resolve(list) 回传 [{id, port}]（起不来的不进表，页面按 /health.proxies 回退直连）。 */
function create(opts) {
  const o = opts || {};
  const root = o.root || ROOT;
  const pool = o.ports || PORT_POOL;
  const file = path.join(root, 'tools', 'lifecycle.json');
  const eps = ((readJson(file) || {}).wake || {}).endpoints || [];
  const want = eps.filter(e => e && e.id && e.url && e.url !== 'auto').map(e => e.id);
  const used = [];
  return Promise.all(want.map(id => new Promise(resolve => {
    const port = pool.filter(p => p === 0 || used.indexOf(p) < 0)[0];
    if (port === undefined) { resolve(null); return; }
    used.push(port);
    const server = http.createServer(function (req, res) {
      if (!guard(req)) return json(res, 403, { ok: false, note: '仅接受本机回环请求' });
      if (req.method === 'GET' && req.url === MARKER) {
        return json(res, 200, { ok: true, service: 'sa-wakeproxy', id: id, port: server.address().port, rootHash: o.rootHash || null });
      }
      const t = target(id, root);
      if (!t) return json(res, 404, { ok: false, note: 'wake 端点未配置或不可代理：' + id + '（tools/lifecycle.json wake.endpoints）' });
      forward(req, res, t);
    });
    server.on('upgrade', (req, socket, head) => {
      if (!guard(req)) { try { socket.destroy(); } catch (e) { /* 已断 */ } return; }
      const t = target(id, root);
      if (!t) { try { socket.destroy(); } catch (e) { /* 已断 */ } return; }
      forwardUpgrade(req, socket, head, t);
    });
    const fail = () => resolve(null);
    server.on('error', fail);
    server.listen(port, '127.0.0.1', () => resolve({ id: id, port: server.address().port, server: server }));
  }))).then(rs => {
    const list = rs.filter(Boolean);
    return {
      list: list.map(x => ({ id: x.id, port: x.port })),
      close: () => list.forEach(x => { try { x.server.close(); } catch (e) { /* 已闭 */ } })
    };
  });
}

module.exports = { PORT_POOL, MARKER, target, create };
