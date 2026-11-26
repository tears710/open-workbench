'use strict';
/* 只读分享：把静态壳物化成可分发快照，并用令牌提供只读访问。
 *
 * 两种导出模式：
 *   demo（默认）  合成数据 + data/*.example 模板，绝不读取仓库里的真实快照；
 *   local         显式 --with-data --yes 才复制本机 data/（个人数据），清单标记含个人信息。
 *
 * 服务端只做三件事：校验令牌、拒绝非 GET/HEAD、按根目录白名单发文件。
 * 没有目录列表、没有写入、没有软链接跟随；令牌来自 ?t= / Authorization / Cookie。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const team = require('./team');

const ROOT = path.join(__dirname, '..', '..');
const MARKER = 'open-workbench share';
const TOKEN_MIN = 16;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.map': 'application/json; charset=utf-8'
};

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function version(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version || ''; } catch (e) { return ''; }
}

function walk(dir, base, out) {
  for (const name of fs.readdirSync(dir)) {
    if (name.startsWith('.')) continue;
    const fp = path.join(dir, name);
    const st = fs.lstatSync(fp);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) walk(fp, base, out);
    else if (st.isFile()) out.push(path.relative(base, fp));
  }
}

function copyTree(root, out, rel) {
  const src = path.join(root, rel);
  if (!fs.existsSync(src)) return [];
  const files = [];
  walk(src, root, files);
  for (const f of files) {
    const dest = path.join(out, f);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(root, f), dest);
  }
  return files;
}

/* 演示模式的数据来源：先合成快照，再用 data/*.example 补齐；真实文件永不参与。 */
function dataPlan(root, demo) {
  const plan = new Map();
  const dir = path.join(root, 'data');
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.example')) continue;
      plan.set(f.slice(0, -'.example'.length), { file: path.join(dir, f) });
    }
  }
  for (const [name, content] of demo || new Map()) plan.set(name, { content });
  return plan;
}

function assertEmptyTarget(out, force) {
  if (!fs.existsSync(out)) return;
  if (!fs.statSync(out).isDirectory()) throw new Error('输出路径不是目录：' + out);
  if (!force && fs.readdirSync(out).length) throw new Error('输出目录非空（加 --force 覆盖）：' + out);
}

function prepare(out, force) {
  assertEmptyTarget(out, force);
  if (fs.existsSync(out) && force) fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
}

function writeManifest(out, manifest) {
  const text = JSON.stringify(manifest, null, 2) + '\n';
  fs.writeFileSync(path.join(out, 'share.json'), text, 'utf8');
  return text;
}

function exportBundle(opt) {
  const opts = opt || {};
  const root = opts.root || ROOT;
  if (!opts.out) throw new Error('缺少 --out');
  const out = path.resolve(opts.out);
  const repo = path.resolve(root);
  if (out === repo) throw new Error('输出目录不能是仓库根目录');
  if (out === path.parse(out).root || out === os.homedir()) throw new Error('拒绝写入系统根目录或用户主目录');
  if (repo === out || repo.startsWith(out + path.sep)) throw new Error('输出目录不能包含仓库（--force 会清空它）');
  const withData = !!opts.withData;
  if (withData && opts.yes !== true) throw new Error('导出真实数据需同时加 --yes（个人数据会进入快照）');
  prepare(out, !!opts.force);

  const copied = [];
  for (const rel of ['pages', 'assets', 'plugins']) copied.push.apply(copied, copyTree(root, out, rel));
  /* 分享服务以快照根为站点根：入口跳转到 pages/index.html，避免 / 直接 404。 */
  if (fs.existsSync(path.join(out, 'pages', 'index.html'))) {
    const entry = '<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8">'
      + '<meta http-equiv="refresh" content="0; url=pages/index.html">'
      + '<title>Open Workbench · 只读分享</title>'
      + '<p><a href="pages/index.html">进入只读分享</a></p></html>\n';
    fs.writeFileSync(path.join(out, 'index.html'), entry);
    copied.push('index.html');
  }

  const dataDir = path.join(out, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  if (withData) {
    copied.push.apply(copied, copyTree(root, out, 'data'));
  } else {
    const demo = opts.demo || require('./demo-snapshot').build();
    for (const [name, src] of dataPlan(root, demo)) {
      const body = src.content != null ? src.content : fs.readFileSync(src.file);
      const dest = path.join(dataDir, name);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, body);
      copied.push(path.relative(out, dest));
    }
  }

  const files = [];
  for (const rel of copied.slice().sort()) {
    const fp = path.join(out, rel);
    if (!fs.existsSync(fp) || !fs.statSync(fp).isFile()) continue;
    const buf = fs.readFileSync(fp);
    files.push({ path: rel.split(path.sep).join('/'), size: buf.length, sha256: sha256(buf) });
  }
  const manifest = {
    generator: MARKER,
    version: version(root),
    mode: withData ? 'local' : 'demo',
    containsPersonalData: withData,
    createdAt: new Date().toISOString(),
    files: files
  };
  writeManifest(out, manifest);
  return { out: out, manifest: manifest, files: files.length };
}

function inside(root, file) {
  const r = path.resolve(root), f = path.resolve(file);
  return f === r || f.startsWith(r + path.sep);
}

function readManifest(dir) {
  const fp = path.join(dir, 'share.json');
  let m = null;
  try { m = JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { throw new Error('不是有效的分享快照（缺 share.json）：' + dir); }
  if (!m || m.generator !== MARKER) throw new Error('不是 open-workbench 分享快照：' + dir);
  return m;
}

function sameToken(a, b) {
  const x = Buffer.from(String(a == null ? '' : a));
  const y = Buffer.from(String(b == null ? '' : b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function cookieToken(req) {
  const m = /(?:^|;\s*)ow_share=([^;]+)/.exec(req.headers.cookie || '');
  return m ? decodeURIComponent(m[1]) : '';
}

function requestToken(req, url) {
  const h = req.headers.authorization || '';
  const bearer = /^Bearer\s+(.+)$/i.exec(h);
  return url.searchParams.get('t') || (bearer ? bearer[1] : '') || cookieToken(req);
}

function safeRel(pathname) {
  if (typeof pathname !== 'string' || !pathname) return null;
  let rel;
  try { rel = decodeURIComponent(pathname); } catch (e) { return null; }
  if (rel.indexOf('\0') >= 0) return null;
  if (rel === '/') rel = '/index.html';
  const segs = rel.split('/').filter(Boolean);
  if (!segs.length || segs.some(s => s === '..' || s === '.' || s.startsWith('.'))) return null;
  return segs.join('/');
}

function send(res, code, type, body, extra) {
  const headers = Object.assign({
    'Content-Type': type,
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer'
  }, extra || {});
  res.writeHead(code, headers);
  res.end(body);
}

function redirect(res, location, extra) {
  res.writeHead(303, Object.assign({
    Location: location, 'Content-Length': 0, 'Cache-Control': 'no-store'
  }, extra || {}));
  res.end();
}

function cookieOf(req, name) {
  const m = new RegExp('(?:^|;\\s*)' + name + '=([^;]+)').exec(req.headers.cookie || '');
  return m ? m[1] : '';
}

/* 只校验浏览器带 Origin 的表单提交，避免跨站登录/登出；无 Origin（curl/测试）放行。 */
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  let u;
  try { u = new URL(origin); } catch (e) { return false; }
  return u.protocol === 'http:' && u.host === String(req.headers.host || '');
}

function readBody(req, limit) {
  return new Promise(function (resolve, reject) {
    let size = 0;
    const chunks = [];
    req.on('data', function (c) {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('请求体过大'), { code: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', function () { resolve(Buffer.concat(chunks).toString('utf8')); });
    req.on('error', reject);
  });
}

const LOGIN_CSP = "default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

function createServer(opt) {
  const opts = opt || {};
  const dir = path.resolve(opts.dir || '');
  const manifest = readManifest(dir);
  const users = opts.users || null;
  if (users) {
    const errs = team.validateConfig(users);
    if (errs.length) throw new Error('用户配置非法：' + errs.join('；'));
    if (!users.users.length) throw new Error('用户配置为空：先用 share passwd 添加用户');
  }
  const token = String(opts.token || '');
  if (!users && !token) throw new Error('需要令牌或用户配置');
  if (token && token.length < TOKEN_MIN) throw new Error('令牌至少 ' + TOKEN_MIN + ' 位');
  const acl = (users && users.acl) || [];
  const byName = new Map(users ? users.users.map(u => [String(u.name).toLowerCase(), u]) : []);
  const ttl = Number(opts.sessionTtlMs) > 0 ? Number(opts.sessionTtlMs) : team.TTL_MS;
  const sessions = new Map();
  const attempts = new Map();

  function pruneSessions() {
    const now = Date.now();
    for (const [id, s] of sessions) if (s.exp <= now) sessions.delete(id);
    while (sessions.size > 1000) sessions.delete(sessions.keys().next().value);
  }
  function sessionOf(req) {
    const id = cookieOf(req, team.COOKIE);
    if (!id) return null;
    const s = sessions.get(id);
    if (!s || s.exp <= Date.now()) { sessions.delete(id); return null; }
    return Object.assign({ id: id }, s);
  }
  function blocked(ip) {
    const a = attempts.get(ip);
    if (!a) return false;
    if (a.reset <= Date.now()) { attempts.delete(ip); return false; }
    return a.count >= 8;
  }
  function noteFailure(ip) {
    const now = Date.now();
    let a = attempts.get(ip);
    if (!a || a.reset <= now) a = { count: 0, reset: now + 5 * 60 * 1000 };
    a.count += 1;
    attempts.set(ip, a);
    if (attempts.size > 5000) attempts.clear();
  }

  return http.createServer(function (req, res) {
    let url;
    try { url = new URL(req.url, 'http://share.local'); } catch (e) { return send(res, 400, 'text/plain; charset=utf-8', 'Bad request'); }
    const owner = !!(token && sameToken(requestToken(req, url), token));
    const session = sessionOf(req);

    if (users && url.pathname === '/__login') {
      if (req.method === 'GET' || req.method === 'HEAD') {
        if (owner || session) return redirect(res, '/');
        const body = req.method === 'HEAD' ? Buffer.alloc(0) : Buffer.from(team.loginPage(''));
        return send(res, 200, 'text/html; charset=utf-8', body, { 'Content-Security-Policy': LOGIN_CSP });
      }
      if (req.method !== 'POST') return send(res, 405, 'text/plain; charset=utf-8', '登录仅支持 GET / POST', { Allow: 'GET, HEAD, POST' });
      if (!sameOrigin(req)) return send(res, 403, 'text/plain; charset=utf-8', '来源不被允许');
      if (!/^application\/x-www-form-urlencoded\b/i.test(String(req.headers['content-type'] || ''))) {
        return send(res, 415, 'text/plain; charset=utf-8', '表单需使用 application/x-www-form-urlencoded');
      }
      const ip = req.socket.remoteAddress || '';
      if (blocked(ip)) return send(res, 429, 'text/plain; charset=utf-8', '尝试过于频繁，请稍后再试', { 'Retry-After': '300' });
      return readBody(req, team.MAX_LOGIN_BODY).then(function (raw) {
        const form = new URLSearchParams(raw);
        const name = String(form.get('name') || '').slice(0, 64);
        const pw = String(form.get('password') || '').slice(0, team.MAX_PASSWORD);
        const u = byName.get(name.toLowerCase());
        if (!team.verifyPassword(pw, u)) {
          noteFailure(ip);
          return send(res, 401, 'text/html; charset=utf-8', team.loginPage('用户名或口令不正确'), { 'Content-Security-Policy': LOGIN_CSP });
        }
        attempts.delete(ip);
        const id = team.newSession();
        pruneSessions();
        sessions.set(id, { user: u.name, role: u.role, exp: Date.now() + ttl });
        return redirect(res, '/', { 'Set-Cookie': team.COOKIE + '=' + id + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + Math.floor(ttl / 1000) });
      }).catch(function (e) {
        return send(res, e && e.code === 413 ? 413 : 400, 'text/plain; charset=utf-8', '请求无效');
      });
    }

    if (users && url.pathname === '/__logout') {
      if (req.method !== 'POST') return send(res, 405, 'text/plain; charset=utf-8', '登出仅支持 POST', { Allow: 'POST' });
      if (!sameOrigin(req)) return send(res, 403, 'text/plain; charset=utf-8', '来源不被允许');
      if (session) sessions.delete(session.id);
      return redirect(res, '/__login', { 'Set-Cookie': team.COOKIE + '=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0' });
    }

    if (users && !owner && !session) {
      if ((req.method === 'GET' || req.method === 'HEAD') && /text\/html/i.test(String(req.headers.accept || ''))) return redirect(res, '/__login');
      return send(res, 401, 'text/plain; charset=utf-8', '需要登录');
    }
    if (!users && !owner) {
      return send(res, 401, 'text/plain; charset=utf-8', '需要访问令牌', { 'WWW-Authenticate': 'Bearer realm="open-workbench-share"' });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'text/plain; charset=utf-8', '只读分享：仅支持 GET / HEAD', { Allow: 'GET, HEAD' });

    const rel = safeRel(url.pathname);
    if (!rel) return send(res, 404, 'text/plain; charset=utf-8', 'Not found');
    if (session && !owner && !team.allowed(session.role, rel, acl)) return send(res, 403, 'text/plain; charset=utf-8', '无权访问');
    const fp = path.resolve(dir, rel);
    if (fp !== dir && !fp.startsWith(dir + path.sep)) return send(res, 404, 'text/plain; charset=utf-8', 'Not found');
    let st;
    try { st = fs.lstatSync(fp); } catch (e) { return send(res, 404, 'text/plain; charset=utf-8', 'Not found'); }
    if (!st.isFile()) return send(res, 404, 'text/plain; charset=utf-8', 'Not found');
    const extra = {};
    if (token && sameToken(url.searchParams.get('t'), token)) {
      extra['Set-Cookie'] = 'ow_share=' + encodeURIComponent(token) + '; Path=/; HttpOnly; SameSite=Strict';
    }
    const body = req.method === 'HEAD' ? Buffer.alloc(0) : fs.readFileSync(fp);
    const headers = Object.assign(extra, req.method === 'HEAD' ? { 'Content-Length': st.size } : {});
    send(res, 200, MIME[path.extname(fp).toLowerCase()] || 'application/octet-stream', body, headers);
  });
}

function newToken() {
  return crypto.randomBytes(16).toString('hex');
}

module.exports = {
  ROOT, MARKER, TOKEN_MIN, MIME, exportBundle, readManifest, createServer, newToken, safeRel, sameToken, dataPlan,
  cookieOf, sameOrigin, inside
};
