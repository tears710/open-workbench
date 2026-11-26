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

function createServer(opt) {
  const opts = opt || {};
  const dir = path.resolve(opts.dir || '');
  const manifest = readManifest(dir);
  const token = String(opts.token || '');
  if (token.length < TOKEN_MIN) throw new Error('令牌至少 ' + TOKEN_MIN + ' 位');
  return http.createServer(function (req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'text/plain; charset=utf-8', '只读分享：仅支持 GET / HEAD', { Allow: 'GET, HEAD' });
    let url;
    try { url = new URL(req.url, 'http://share.local'); } catch (e) { return send(res, 400, 'text/plain; charset=utf-8', 'Bad request'); }
    const given = requestToken(req, url);
    if (!sameToken(given, token)) {
      return send(res, 401, 'text/plain; charset=utf-8', '需要访问令牌', { 'WWW-Authenticate': 'Bearer realm="open-workbench-share"' });
    }
    const rel = safeRel(url.pathname);
    if (!rel) return send(res, 404, 'text/plain; charset=utf-8', 'Not found');
    const fp = path.resolve(dir, rel);
    if (fp !== dir && !fp.startsWith(dir + path.sep)) return send(res, 404, 'text/plain; charset=utf-8', 'Not found');
    let st;
    try { st = fs.lstatSync(fp); } catch (e) { return send(res, 404, 'text/plain; charset=utf-8', 'Not found'); }
    if (!st.isFile()) return send(res, 404, 'text/plain; charset=utf-8', 'Not found');
    const extra = {};
    if (url.searchParams.get('t') && sameToken(url.searchParams.get('t'), token)) {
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

module.exports = { ROOT, MARKER, TOKEN_MIN, MIME, exportBundle, readManifest, createServer, newToken, safeRel, sameToken, dataPlan };
