'use strict';
/*
 * Open Workbench · 远端访问服务（本机常驻）
 *
 * 与 bridge.js 的分工：
 *   - bridge.js 仍只 bind 127.0.0.1，承担白名单动作与实时 worker（安全边界不变）；
 *   - 本文件把「静态页面 + 同源 /bridge 反代」暴露到办公网，先经过本地账号登录页。
 *   页面由这里注入 window.OW_REMOTE=1 / OW_BRIDGE_BASE=/bridge / OW_ACCESS，前端不再盲探
 *   访问者自己的 127.0.0.1（否则远端浏览器永远探不到桥）。
 *
 * 访问模型（scripts/lib/access.js）：
 *   - 登录页 + 设备 Cookie + 12h 会话；勾选信任后设备可免密换会话；
 *   - 设备台账持久化到 ~/.open-workbench/access.json（只存设备令牌摘要）；
 *   - 本机回环登录默认写权限，远端设备默认只读；写权限按设备授予；
 *   - 注销/kick 清理该设备全部会话与免密信任。
 *
 * 护栏：
 *   1. 静态只出 pages / assets / data 三个目录，扩展名白名单复用 scripts/lib/statics.js；
 *   2. 默认只接受私网与回环地址（选配 allow 后只认显式网段）；
 *   3. 登录失败限速；Cookie HttpOnly + SameSite=Lax，敏感管理接口要求自定义头与同源 Origin；
 *   4. /bridge/* 反代时去掉 Origin/Cookie/Authorization，Host 改写回环，补 X-Open-Workbench；
 *      不返回任何 CORS 头；写方法要求当前设备已获写权限；
 *   5. SSE（event-stream）与 Range（视频）原样透传，不缓冲。
 *
 * 用法：
 *   node scripts/serve.js --init          # 生成登录凭据并打印一次明文口令
 *   node scripts/serve.js --reset-pass    # 保留 host/port/bridge/allow，只重置口令与设备
 *   node scripts/serve.js                 # 默认 127.0.0.1:8780（对外监听需显式 --host）
 *   node scripts/serve.js --devices       # 查看设备台账
 *   node scripts/serve.js --grant-write <device-id>
 *   node scripts/serve.js --kick <device-id>
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const statics = require('./lib/statics');
const config = require('./lib/config');
const access = require('./lib/access');

const VERSION = 2;
const ROOT = path.resolve(process.env.OW_ROOT || config.ROOT);
const HOME = config.paths().home;
const CFG_FP = process.env.OW_SERVE_CONFIG || path.join(HOME, 'serve.json');
const ACCESS_FP = process.env.OW_ACCESS_FILE || path.join(HOME, 'access.json');
const STATIC_PREFIXES = ['/pages/', '/assets/', '/data/'];
const PROXY_PREFIXES = ['/bridge/', '/media/video/'];
const FAIL_LIMIT = 10;
const FAIL_WINDOW_MS = 60 * 1000;
const FAIL_BLOCK_MS = 5 * 60 * 1000;
const LOGIN_BODY_MAX = 16 * 1024;
const API_BODY_MAX = 32 * 1024;

function log() {
  const args = Array.prototype.slice.call(arguments);
  console.log('[' + new Date().toISOString() + ']', ...args);
}
function fail(msg) {
  console.error('[sa-serve] ' + msg);
  process.exit(1);
}
function esc(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
function scriptJson(v) {
  return JSON.stringify(v).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

/* ---------------- 配置 ---------------- */
function loadCfg() {
  let j;
  try { j = JSON.parse(fs.readFileSync(CFG_FP, 'utf8')); } catch (e) { return null; }
  if (!j || typeof j !== 'object') return null;
  if (!j.user) j.user = 'sa';
  return j;
}
function saveCfg(cfg) {
  fs.mkdirSync(path.dirname(CFG_FP), { recursive: true, mode: 0o700 });
  const tmp = CFG_FP + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, CFG_FP);
  try { fs.chmodSync(CFG_FP, 0o600); } catch (e) { /* 忽略 */ }
}
function hashPass(pass, salt) { return access.hashPass(pass, salt); }
function clearDevices() {
  try { fs.rmSync(ACCESS_FP, { force: true }); } catch (e) {
    fail('口令已写入，但旧设备台账清理失败：' + e.message + '\n请手动删除 ' + ACCESS_FP + ' 后重启 serve');
  }
}
function printLogin(cfg, pass) {
  console.log('已写入 ' + CFG_FP);
  console.log('  用户名：' + cfg.user);
  console.log('  口  令：' + pass + '（只显示这一次）');
  console.log('  登录页：http://<macmini主机名>:' + cfg.port + '/login');
}
function initCfg(force) {
  if (fs.existsSync(CFG_FP) && !force) fail('凭据已存在：' + CFG_FP + '（--force 才覆盖）');
  const pass = crypto.randomBytes(18).toString('base64url');
  const salt = crypto.randomBytes(16).toString('hex');
  const cfg = {
    user: 'sa',
    salt: salt,
    passHash: hashPass(pass, salt),
    host: '127.0.0.1',
    port: 8780,
    bridge: 'auto',
    allow: [],
    sessionHours: access.DEFAULT_SESSION_HOURS,
    trustDays: access.DEFAULT_TRUST_DAYS
  };
  saveCfg(cfg);
  clearDevices();
  printLogin(cfg, pass);
}
function resetPass() {
  const cfg = loadCfg();
  if (!cfg) fail('缺少凭据文件：' + CFG_FP + '\n先执行：node scripts/serve.js --init');
  const pass = crypto.randomBytes(18).toString('base64url');
  const salt = crypto.randomBytes(16).toString('hex');
  saveCfg(Object.assign({}, cfg, {
    salt: salt,
    passHash: hashPass(pass, salt),
    passUpdatedAt: new Date().toISOString()
  }));
  clearDevices();
  printLogin(cfg, pass);
}

/* ---------------- 地址与认证 ---------------- */
function normIp(ip) { return access.normIp(ip); }
function ipv4ToInt(ip) {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
}
function inCidr(ip, cidr) {
  const parts = String(cidr).split('/');
  const base = ipv4ToInt(parts[0]);
  const lip = ipv4ToInt(ip);
  if (base == null || lip == null) return false;
  const bits = parts[1] == null ? 32 : Number(parts[1]);
  if (!Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (lip & mask) === (base & mask);
}
function isPrivate(ip) {
  return ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.0/8', '169.254.0.0/16']
    .some(c => inCidr(ip, c));
}
function ipAllowed(ip, cfg) {
  const allow = Array.isArray(cfg.allow) ? cfg.allow.filter(Boolean) : [];
  if (allow.length) return allow.some(c => inCidr(ip, c));
  return isPrivate(ip);
}
const FAIL = new Map();
function authBlocked(ip) {
  const s = FAIL.get(ip);
  return !!(s && s.blockedUntil && s.blockedUntil > Date.now());
}
function authFailed(ip) {
  const now = Date.now();
  let s = FAIL.get(ip);
  if (!s || now - s.first > FAIL_WINDOW_MS) s = { first: now, count: 0, blockedUntil: 0 };
  s.count++;
  if (s.count >= FAIL_LIMIT) { s.blockedUntil = now + FAIL_BLOCK_MS; s.count = 0; s.first = now; log('登录失败过多，临时封禁 ' + ip); }
  FAIL.set(ip, s);
}
function authOk(ip) { FAIL.delete(ip); }

function appendCookie(res, cookie) {
  const prev = res.getHeader('Set-Cookie');
  const list = prev == null ? [] : (Array.isArray(prev) ? prev.slice() : [String(prev)]);
  list.push(cookie);
  res.setHeader('Set-Cookie', list);
}
function redirect(res, location) {
  res.writeHead(303, Object.assign(headersBase(), { Location: location }));
  res.end();
}
function wantsHtml(req) {
  const dest = String(req.headers['sec-fetch-dest'] || '').toLowerCase();
  if (dest === 'document' || dest === 'iframe') return true;
  return /text\/html/i.test(String(req.headers.accept || ''));
}
function safeNext(v) {
  const s = String(v || '');
  if (s.charAt(0) !== '/' || s.charAt(1) === '/' || /[\\\0\r\n]/.test(s)) return '/';
  return s;
}

/* ---------------- 登录页 ---------------- */
function loginPage(opts) {
  const o = opts || {};
  const next = safeNext(o.next || '/');
  const nonce = String(o.nonce || '');
  const user = String(o.user || 'sa');
  const trustDays = Number(o.trustDays) || access.DEFAULT_TRUST_DAYS;
  const err = o.error ? '<div class="err" role="alert">' + esc(o.error) + '</div>' : '';
  return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"/>'
    + '<meta name="viewport" content="width=device-width,initial-scale=1"/>'
    + '<meta name="robots" content="noindex,nofollow"/>'
    + '<title>登录 · Open Workbench</title>'
    + '<style>'
    + ':root{--ink:#172033;--muted:#667085;--line:#d9dfeb;--bg:#eef2f8;--blue:#1f5eff;--red:#c4324a;--shadow:0 24px 70px rgba(31,46,84,.16)}'
    + '*{box-sizing:border-box}html,body{height:100%}body{margin:0;background:radial-gradient(900px 560px at 18% 0%,#dce8ff 0%,transparent 60%),radial-gradient(700px 500px at 100% 100%,#e6e2ff 0%,transparent 55%),var(--bg);color:var(--ink);font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB",sans-serif}'
    + '.shell{min-height:100%;display:grid;place-items:center;padding:28px}.card{width:min(430px,100%);background:rgba(255,255,255,.92);border:1px solid rgba(255,255,255,.8);border-radius:22px;box-shadow:var(--shadow);padding:32px 30px 26px;backdrop-filter:blur(12px)}'
    + '.brand{display:flex;gap:12px;align-items:center;margin-bottom:26px}.mark{width:42px;height:42px;border-radius:12px;background:linear-gradient(145deg,#1f5eff,#7c4dff);display:grid;place-items:center;color:#fff;font-weight:800;font-size:19px;box-shadow:0 8px 22px rgba(31,94,255,.28)}'
    + 'h1{font-size:20px;line-height:1.25;margin:0}.sub{font-size:12px;color:var(--muted);letter-spacing:.08em;text-transform:uppercase;margin-top:2px}'
    + 'label{display:block;font-weight:650;font-size:13px;margin:14px 0 6px}'
    + 'input[type=text],input[type=password]{width:100%;height:44px;border:1px solid var(--line);border-radius:10px;background:#fbfcff;padding:0 12px;font:inherit;color:var(--ink);outline:none}'
    + 'input[type=text]:focus,input[type=password]:focus{border-color:#8bacff;box-shadow:0 0 0 3px rgba(31,94,255,.12)}'
    + '.trust{display:flex;gap:9px;align-items:flex-start;margin:15px 0 0;font-size:13px;color:#475467;font-weight:500}'
    + '.trust input{margin:3px 0 0}.hint{display:block;font-size:12px;color:var(--muted);margin-top:3px}'
    + 'button{width:100%;height:44px;margin-top:20px;border:0;border-radius:10px;background:var(--blue);color:#fff;font:650 15px/1 inherit;cursor:pointer}'
    + 'button:hover{background:#154be0}.err{margin:0 0 12px;padding:9px 11px;border-radius:9px;background:#fff1f3;border:1px solid #ffd0d8;color:var(--red);font-size:13px}'
    + '.foot{display:flex;justify-content:space-between;gap:10px;margin-top:18px;color:var(--muted);font-size:12px}'
    + '@media(max-width:480px){.card{padding:26px 20px 22px;border-radius:18px}}'
    + '</style></head><body><main class="shell"><section class="card">'
    + '<div class="brand"><div class="mark">OW</div><div><h1>Open Workbench</h1><div class="sub">Remote Access</div></div></div>'
    + err
    + '<form method="post" action="/login" autocomplete="on">'
    + '<input type="hidden" name="csrf" value="' + esc(nonce) + '"/>'
    + '<input type="hidden" name="next" value="' + esc(next) + '"/>'
    + '<label for="login-user">账号</label><input id="login-user" type="text" name="user" value="' + esc(user) + '" autocomplete="username" required/>'
    + '<label for="login-pass">口令</label><input id="login-pass" type="password" name="pass" autocomplete="current-password" autofocus required/>'
    + '<label class="trust"><input type="checkbox" name="trust" value="1"/><span>信任此设备 ' + esc(trustDays) + ' 天<span class="hint">仅本人设备勾选；可在「访问与设备」随时撤销</span></span></label>'
    + '<button type="submit">登录</button>'
    + '</form>'
    + '<div class="foot"><span>凭据只保存在本机</span><span>失败 10 次封禁 5 分钟</span></div>'
    + '</section></main></body></html>';
}

/* ---------------- HTTP 基础 ---------------- */
function headersBase() {
  return {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'X-Robots-Tag': 'noindex, nofollow',
    'X-Frame-Options': 'DENY',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cache-Control': 'no-store'
  };
}
function sendText(res, code, text, extra) {
  const body = Buffer.from(String(text));
  res.writeHead(code, Object.assign(headersBase(), { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': body.length }, extra || {}));
  res.end(body);
}
function sendJson(res, code, obj, extra) {
  const body = Buffer.from(JSON.stringify(obj));
  res.writeHead(code, Object.assign(headersBase(), { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length }, extra || {}));
  res.end(body);
}
function sendHtml(res, code, html, extra) {
  const body = Buffer.from(String(html));
  res.writeHead(code, Object.assign(headersBase(), {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': body.length,
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
  }, extra || {}));
  res.end(body);
}
function readBody(req, limit) {
  return new Promise(function (resolve, reject) {
    let size = 0;
    const chunks = [];
    req.on('data', function (d) {
      size += d.length;
      if (size > limit) { reject(new Error('请求体过大')); req.resume(); return; }
      chunks.push(d);
    });
    req.on('end', function () { resolve(Buffer.concat(chunks).toString('utf8')); });
    req.on('error', reject);
  });
}
async function readJson(req, limit) {
  const body = await readBody(req, limit || API_BODY_MAX);
  if (!body.trim()) return {};
  try { return JSON.parse(body); } catch (e) { throw new Error('请求 JSON 非法'); }
}

/* ---------------- 静态托管 ---------------- */
const DENY = [HOME, path.join(ROOT, '.git'), path.join(ROOT, 'tools'), path.join(ROOT, 'config'),
  path.join(ROOT, 'test'), path.join(ROOT, 'docs'), path.join(ROOT, 'skill'), path.join(ROOT, 'scripts')]
  .map(p => { try { return fs.realpathSync(p); } catch (e) { return path.resolve(p); } });
let ROOT_REAL = '';
try { ROOT_REAL = fs.realpathSync(ROOT); } catch (e) { ROOT_REAL = ROOT; }

function injectRemote(html, ctx) {
  if (String(html).indexOf('window.OW_REMOTE') >= 0) return html;
  const payload = ctx && ctx.deviceView ? {
    user: ctx.accessUser || 'sa',
    device: {
      id: ctx.deviceView.id,
      name: ctx.deviceView.name,
      write: ctx.deviceView.write,
      trusted: ctx.deviceView.trusted
    }
  } : null;
  const inject = '<script>window.OW_REMOTE=1;window.OW_BRIDGE_BASE="/bridge";window.OW_ACCESS='
    + (payload ? scriptJson(payload) : 'null') + ';</script>';
  return String(html).replace(/<head([^>]*)>/i, function (m) { return m + inject; });
}
function staticPathAllowed(p) {
  return p === '/' || /^\/[A-Za-z0-9_-]+\.html$/.test(p)
    || STATIC_PREFIXES.some(pre => p.indexOf(pre) === 0);
}
function serveStatic(req, res, pathname, ctx) {
  if (!staticPathAllowed(pathname)) return sendText(res, 404, 'Not Found');
  const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  const fetchDest = String(req.headers['sec-fetch-dest'] || '').toLowerCase();
  if (fetchSite === 'cross-site' && fetchDest === 'script')
    return sendText(res, 403, 'Forbidden: cross-site script');
  const hit = statics.lookup(ROOT, pathname, { denyPrefixes: DENY, rootReal: ROOT_REAL });
  if (!hit.ok) return sendText(res, hit.code === 404 ? 404 : 403, hit.note || 'Not Found');
  let body;
  try { body = fs.readFileSync(hit.abs); } catch (e) { return sendText(res, 404, 'Not Found'); }
  let type = hit.type;
  if (/text\/html/i.test(type)) {
    body = Buffer.from(injectRemote(body.toString('utf8'), ctx));
    type = 'text/html; charset=utf-8';
  }
  res.writeHead(200, Object.assign(headersBase(), {
    'Content-Type': type,
    'Content-Length': body.length,
    'Cache-Control': /text\/html|javascript/i.test(type) ? 'no-store' : 'private, max-age=300'
  }));
  if (req.method === 'HEAD') return res.end();
  res.end(body);
}

/* ---------------- 桥反代 ---------------- */
function originOk(req) {
  const org = req.headers.origin;
  /* Chrome 对 no-referrer 页面提交表单会发 Origin: null；登录靠一次性 nonce，
   * 管理写接口靠自定义头迫使跨站预检，因此 null 可放行（与 bridge.js 同口径）。 */
  if (org == null || org === 'null') return true;
  try { return new URL(org).host.toLowerCase() === String(req.headers.host || '').toLowerCase(); } catch (e) { return false; }
}
function proxy(req, res, rawPath, search, bridgeBase) {
  if (!originOk(req)) return sendText(res, 403, 'Forbidden: cross-origin');
  let upstreamPath = rawPath;
  if (rawPath.indexOf('/bridge/') === 0) upstreamPath = rawPath.slice('/bridge'.length) || '/';
  upstreamPath += search || '';
  const u = new URL(bridgeBase);
  const headers = Object.assign({}, req.headers);
  /* 不让远端凭据/来源信息进入桥进程；桥只认回环 Host + X-Open-Workbench。
   * 逐跳头也剥掉，由 Node 重新生成（chunked 请求体照样透传）。 */
  ['authorization', 'cookie', 'origin', 'referer', 'connection', 'keep-alive',
    'proxy-connection', 'te', 'trailer', 'upgrade', 'transfer-encoding'].forEach(function (k) { delete headers[k]; });
  headers.host = u.host;
  headers['x-open-workbench'] = '1';
  const opt = { method: req.method, hostname: u.hostname, port: u.port || 80, path: upstreamPath, headers: headers };
  let up;
  try {
    up = http.request(opt, function (ur) {
      const out = Object.assign({}, ur.headers);
      delete out.connection;
      delete out['keep-alive'];
      delete out['transfer-encoding'];
      delete out['set-cookie'];
      res.writeHead(ur.statusCode || 502, out);
      if (/text\/event-stream/i.test(String(ur.headers['content-type'] || ''))) {
        res.flushHeaders();
        if (res.socket) res.socket.setTimeout(0);
      }
      ur.pipe(res);
    });
  } catch (e) {
    return sendJson(res, 502, { ok: false, offline: true, note: '本地桥请求失败：' + (e && e.message || e) });
  }
  up.on('error', function (e) {
    if (res.headersSent) { try { res.destroy(); } catch (x) { /* 忽略 */ } return; }
    sendJson(res, 502, { ok: false, offline: true, note: '本地桥不可达：' + (e && e.message || e) });
  });
  req.on('aborted', function () { try { up.destroy(); } catch (e) { /* 已断 */ } });
  req.pipe(up);
}

/* ---------------- 桥探测 ---------------- */
function probeBridge(base, timeoutMs) {
  return new Promise(function (resolve) {
    let u;
    try { u = new URL(base); } catch (e) { return resolve(''); }
    const r = http.request({ hostname: u.hostname, port: u.port || 80, path: '/health', method: 'GET', timeout: timeoutMs || 1200 }, function (res) {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', d => { if (buf.length < 8192) buf += d; });
      res.on('end', function () {
        try { const j = JSON.parse(buf); resolve(j && j.ok && j.service === 'open-workbench-bridge' ? base : ''); } catch (e) { resolve(''); }
      });
    });
    r.on('timeout', () => { r.destroy(); resolve(''); });
    r.on('error', () => resolve(''));
    r.end();
  });
}
async function detectBridge(cfg) {
  if (cfg.bridge && cfg.bridge !== 'auto') return String(cfg.bridge).replace(/\/+$/, '');
  for (const port of [8765, 8766, 8767, 8768, 8769]) {
    const base = 'http://127.0.0.1:' + port;
    const hit = await probeBridge(base, 800);
    if (hit) return base;
  }
  return 'http://127.0.0.1:8765';
}

/* ---------------- 登录 / 注销 ---------------- */
async function handleLogin(req, res, cfg, store, ip) {
  const cookies = access.parseCookies(req.headers.cookie);
  if (req.method === 'GET' || req.method === 'HEAD') {
    const u = new URL(req.url, 'http://localhost');
    const nonce = access.randomToken(16);
    appendCookie(res, access.serializeCookie(access.LOGIN_NONCE_COOKIE, nonce, { maxAge: 600 }));
    const hit = store.authenticate(req, ip, req.headers['user-agent']);
    if (hit.ok) {
      if (hit.issuedSession) appendCookie(res, access.serializeCookie(access.SESSION_COOKIE, hit.issuedSession, { maxAge: Math.floor(store.sessionTtlMs / 1000) }));
      return redirect(res, safeNext(u.searchParams.get('next')));
    }
    return sendHtml(res, 200, loginPage({ next: u.searchParams.get('next'), nonce: nonce, user: cfg.user, trustDays: store.trustDays }));
  }
  if (req.method !== 'POST') return sendText(res, 405, 'Method Not Allowed', { Allow: 'GET, POST, HEAD' });
  if (authBlocked(ip)) {
    const nonce = access.randomToken(16);
    appendCookie(res, access.serializeCookie(access.LOGIN_NONCE_COOKIE, nonce, { maxAge: 600 }));
    return sendHtml(res, 429, loginPage({ next: '/', nonce: nonce, user: cfg.user, trustDays: store.trustDays, error: '尝试次数过多，请 5 分钟后再试' }));
  }
  if (!originOk(req)) return sendText(res, 403, 'Forbidden: cross-origin');
  let body;
  try { body = await readBody(req, LOGIN_BODY_MAX); } catch (e) { return sendText(res, 413, 'Request Entity Too Large'); }
  const form = new URLSearchParams(body);
  const next = safeNext(form.get('next'));
  const nonce = String(form.get('csrf') || '');
  if (!nonce || nonce !== String(cookies[access.LOGIN_NONCE_COOKIE] || '')) {
    const fresh = access.randomToken(16);
    appendCookie(res, access.serializeCookie(access.LOGIN_NONCE_COOKIE, fresh, { maxAge: 600 }));
    return sendHtml(res, 403, loginPage({ next: next, nonce: fresh, user: cfg.user, trustDays: store.trustDays, error: '登录页已过期，请刷新后重试' }));
  }
  const user = String(form.get('user') || '');
  const pass = String(form.get('pass') || '');
  if (user !== cfg.user || !access.passwordOk(pass, cfg.salt, cfg.passHash)) {
    authFailed(ip);
    const fresh = access.randomToken(16);
    appendCookie(res, access.serializeCookie(access.LOGIN_NONCE_COOKIE, fresh, { maxAge: 600 }));
    return sendHtml(res, 401, loginPage({ next: next, nonce: fresh, user: cfg.user, trustDays: store.trustDays, error: '账号或口令不正确' }));
  }
  authOk(ip);
  const hit = store.login({
    ip: ip, userAgent: req.headers['user-agent'],
    deviceToken: cookies[access.DEVICE_COOKIE],
    trust: form.get('trust') === '1',
    trustDays: cfg.trustDays
  });
  if (hit.deviceToken) appendCookie(res, access.serializeCookie(access.DEVICE_COOKIE, hit.deviceToken, { maxAge: 365 * 24 * 3600 }));
  appendCookie(res, access.serializeCookie(access.SESSION_COOKIE, hit.sessionToken, { maxAge: Math.floor(hit.sessionTtlMs / 1000) }));
  appendCookie(res, access.clearCookie(access.LOGIN_NONCE_COOKIE));
  log('登录成功 · ' + user + ' · ' + hit.device.id + ' · ' + (hit.device.write ? '可写' : '只读') + ' · ' + ip);
  return redirect(res, next);
}
async function handleLogout(req, res, ctx, store) {
  if (req.method !== 'POST') return sendText(res, 405, 'Method Not Allowed', { Allow: 'POST' });
  if (req.headers['x-sa-access'] !== '1' || !originOk(req)) return sendJson(res, 403, { ok: false, note: '缺少访问请求头或来源不合法' });
  store.logout(ctx.sessionToken, ctx.device && ctx.device.id);
  appendCookie(res, access.clearCookie(access.SESSION_COOKIE));
  appendCookie(res, access.clearCookie(access.DEVICE_COOKIE));
  return sendJson(res, 200, { ok: true, redirect: '/login' });
}

/* ---------------- 设备管理 API ---------------- */
async function handleAccess(req, res, ctx, cfg, store, ip) {
  const u = new URL(req.url, 'http://localhost');
  const pathname = u.pathname;
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (pathname === '/access/me') {
      return sendJson(res, 200, { ok: true, user: cfg.user, device: store.current(ctx.sessionToken), write: ctx.device.write, trustDays: store.trustDays });
    }
    if (pathname === '/access/devices') {
      const devices = store.list().map(function (d) { return Object.assign(d, { current: d.id === ctx.device.id }); });
      return sendJson(res, 200, { ok: true, user: cfg.user, canManage: !!ctx.device.write, devices: devices, current: ctx.device.id });
    }
    if (pathname === '/access/sync') {
      return sendJson(res, 200, Object.assign({ ok: true }, access.syncStatus(HOME)));
    }
    return sendJson(res, 404, { ok: false, note: '接口不存在' });
  }
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, note: 'Method Not Allowed' });
  if (req.headers['x-sa-access'] !== '1') return sendJson(res, 403, { ok: false, note: '缺少 X-SA-Access 请求头' });
  if (!originOk(req)) return sendJson(res, 403, { ok: false, note: '来源不合法' });
  let body;
  try { body = await readJson(req); } catch (e) { return sendJson(res, 400, { ok: false, note: e.message }); }

  if (pathname === '/access/password') {
    if (!access.passwordOk(body.current, cfg.salt, cfg.passHash)) return sendJson(res, 403, { ok: false, note: '当前口令不正确' });
    const problem = access.passwordProblem(body.next);
    if (problem) return sendJson(res, 400, { ok: false, note: problem });
    const salt = crypto.randomBytes(16).toString('hex');
    const passHash = hashPass(body.next, salt);
    saveCfg(Object.assign({}, cfg, { salt: salt, passHash: passHash, passUpdatedAt: new Date().toISOString() }));
    cfg.salt = salt;
    cfg.passHash = passHash;
    cfg.passUpdatedAt = new Date().toISOString();
    store.revokeOthers(ctx.sessionToken);
    log('口令已更新 · ' + ctx.device.id + ' · ' + ip + '（其他设备已下线）');
    return sendJson(res, 200, { ok: true, note: '口令已更新，其他设备已下线' });
  }

  if (!ctx.device.write) return sendJson(res, 403, { ok: false, note: '当前设备只读，不能管理其他设备' });
  const m = pathname.match(/^\/access\/devices\/(d_[0-9a-f]{8})\/(kick|write|trust|name)$/);
  if (!m) return sendJson(res, 404, { ok: false, note: '接口不存在' });
  const id = m[1], action = m[2];
  if (!store.get(id)) return sendJson(res, 404, { ok: false, note: '设备不存在' });
  if (action === 'kick') {
    store.kick(id);
    if (id === ctx.device.id) {
      appendCookie(res, access.clearCookie(access.SESSION_COOKIE));
      appendCookie(res, access.clearCookie(access.DEVICE_COOKIE));
    }
    return sendJson(res, 200, { ok: true, note: '设备已注销，需重新登录', redirect: id === ctx.device.id ? '/login' : '' });
  }
  if (action === 'write') {
    const write = body.write === true;
    store.setWrite(id, write);
    log('设备写权限变更 · ' + id + ' → ' + (write ? '可写' : '只读') + ' · by ' + ctx.device.id);
    return sendJson(res, 200, { ok: true, note: write ? '已授予写权限' : '已收回写权限' });
  }
  if (action === 'trust') {
    const trust = body.trust === true;
    store.setTrust(id, trust, body.days);
    return sendJson(res, 200, { ok: true, note: trust ? '已设为可信设备' : '已取消免密' });
  }
  const name = String(body.name || '').trim();
  if (!name) return sendJson(res, 400, { ok: false, note: '设备名称不能为空' });
  store.rename(id, name);
  return sendJson(res, 200, { ok: true, note: '设备名称已更新' });
}

/* ---------------- 请求分发 ---------------- */
async function handleRequest(req, res, cfg, store, bridgeBase) {
  const ip = normIp(req.socket.remoteAddress);
  let u, pathname;
  try { u = new URL(req.url, 'http://localhost'); } catch (e) { return sendText(res, 400, 'Bad Request'); }
  try { pathname = decodeURIComponent(u.pathname); } catch (e) { return sendText(res, 400, 'Bad Request'); }
  if (!ipAllowed(ip, cfg)) return sendText(res, 403, 'Forbidden: address');

  if (pathname === '/health') {
    return sendJson(res, 200, { ok: true, service: 'sa-serve', version: VERSION });
  }
  if (pathname === '/login') return handleLogin(req, res, cfg, store, ip);
  if (pathname === '/logout') {
    const hit = store.authenticate(req, ip, req.headers['user-agent']);
    if (!hit.ok) return sendJson(res, 401, { ok: false, note: '未登录' });
    return handleLogout(req, res, hit, store);
  }
  if (authBlocked(ip)) return sendText(res, 429, 'Too Many Requests', { 'Retry-After': String(Math.ceil(FAIL_BLOCK_MS / 1000)) });

  const ctx = store.authenticate(req, ip, req.headers['user-agent']);
  if (!ctx.ok) {
    if ((req.method === 'GET' || req.method === 'HEAD') && wantsHtml(req) && !pathname.startsWith('/bridge/')) {
      const next = encodeURIComponent(u.pathname + u.search);
      return redirect(res, '/login?next=' + next);
    }
    return sendJson(res, 401, { ok: false, note: '登录已失效，请重新登录' });
  }
  ctx.accessUser = cfg.user;
  if (ctx.issuedSession) {
    appendCookie(res, access.serializeCookie(access.SESSION_COOKIE, ctx.issuedSession, { maxAge: Math.floor(store.sessionTtlMs / 1000) }));
  }

  if (pathname.indexOf('/access/') === 0) return handleAccess(req, res, ctx, cfg, store, ip);

  const isProxy = PROXY_PREFIXES.some(pre => pathname.indexOf(pre) === 0);
  if (isProxy) {
    if (['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS'].indexOf(req.method) < 0) return sendText(res, 405, 'Method Not Allowed');
    if (!access.SAFE_METHODS.has(req.method) && !ctx.device.write)
      return sendJson(res, 403, { ok: false, note: '当前设备为只读，写操作需先在「访问与设备」授权' });
    return proxy(req, res, u.pathname, u.search, bridgeBase);
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendText(res, 405, 'Method Not Allowed');
  return serveStatic(req, res, pathname, ctx);
}

/* ---------------- 主流程 ---------------- */
async function main() {
  const argv = process.argv.slice(2);
  if (argv.indexOf('--init') >= 0) return initCfg(argv.indexOf('--force') >= 0);
  if (argv.indexOf('--reset-pass') >= 0) return resetPass();
  const flag = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : ''; };
  const cfg = loadCfg();
  if (!cfg) {
    console.error('[sa-serve] 缺少凭据文件：' + CFG_FP + '\n先执行：node scripts/serve.js --init');
    process.exit(1);
  }
  if (!cfg.passHash || !cfg.salt) fail('凭据文件格式不正确：' + CFG_FP);
  const store = access.createStore({
    fp: ACCESS_FP,
    sessionTtlMs: (Number(cfg.sessionHours) || access.DEFAULT_SESSION_HOURS) * 3600 * 1000,
    trustDays: cfg.trustDays
  });

  if (argv.indexOf('--devices') >= 0) {
    console.log(JSON.stringify({ file: ACCESS_FP, devices: store.list() }, null, 2));
    return;
  }
  if (argv.indexOf('--grant-write') >= 0) {
    const id = flag('--grant-write');
    if (!store.get(id) || !store.setWrite(id, argv.indexOf('--readonly') < 0)) fail('设备不存在：' + id);
    console.log('已更新 ' + id + ' → ' + (argv.indexOf('--readonly') < 0 ? '可写' : '只读'));
    return;
  }
  if (argv.indexOf('--kick') >= 0) {
    const id = flag('--kick');
    if (!store.kick(id)) fail('设备不存在：' + id);
    console.log('已注销设备 ' + id);
    return;
  }

  const host = flag('--host') || cfg.host || '127.0.0.1';
  const port = Number(flag('--port') || cfg.port || 8780);
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail('端口非法：' + port);
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1' && !(Array.isArray(cfg.allow) && cfg.allow.length)) {
    log('警告：正在对外监听 ' + host + ':' + port + ' 且未配置 allow 网段，私网默认放行。建议在 serve.json 显式配置 allow。');
  }
  const bridgeBase = await detectBridge(cfg);
  const bridgeOk = !!(await probeBridge(bridgeBase, 1500));

  const server = http.createServer(function (req, res) {
    handleRequest(req, res, cfg, store, bridgeBase).catch(function (e) {
      if (!res.headersSent) sendJson(res, 500, { ok: false, note: '服务异常：' + (e && e.message || e) });
      else { try { res.destroy(); } catch (x) { /* 已收尾 */ } }
    });
  });
  /* SSE / 长连接：requestTimeout=0 关闭 300s 上限；headersTimeout 保留防慢速攻击 */
  server.requestTimeout = 0;
  server.timeout = 0;
  server.headersTimeout = 60000;
  server.on('clientError', function (err, socket) { try { socket.destroy(); } catch (e) { /* 忽略 */ } });
  server.listen(port, host, function () {
    log('Open Workbench 远端服务已启动 · http://' + host + ':' + port + '（登录页）');
    log('静态根：' + ROOT);
    log('凭据：' + CFG_FP + ' · 设备台账：' + ACCESS_FP);
    log('桥上游：' + bridgeBase + (bridgeOk ? '（在线）' : '（离线，仅静态快照）'));
    log('允许网段：' + (cfg.allow && cfg.allow.length ? cfg.allow.join(', ') : '默认私网 + 回环'));
  });
  const stop = function () {
    log('正在退出…');
    try { store.flush(); } catch (e) { /* 忽略 */ }
    server.close(function () { process.exit(0); });
    setTimeout(function () { process.exit(0); }, 3000).unref();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (require.main === module) {
  main().catch(e => { console.error('[sa-serve] 启动失败：' + (e && e.stack || e)); process.exit(1); });
}
module.exports = { hashPass, inCidr, injectRemote, staticPathAllowed, loginPage, safeNext };
