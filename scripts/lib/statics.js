'use strict';
/*
 * Open Workbench · 静态托管（桥内 GET / 的全部护栏）
 *
 * 历史坑：旧 server.js 裸服务站点目录，凭据放进 ROOT 即可被 http 下载。本次四条硬护栏：
 *   1. 扩展名白名单：html/css/js/mjs/svg/ico/png/jpg/jpeg/webp/woff/woff2。
 *      .json 一律不服务——data/*.json 比 .js 快照含更多原始字段，config/ 内也是 json。
 *      data/*.js（页面 script 标签要用的快照常量）在白名单内，正常出。
 *      唯一例外：assets/books/ 下的 .pdf（学习页随包电子书，npm run learn:books 下载，不入库）。
 *   2. 相对段 / 隐藏段拒绝：'..'、'.'、任何以 . 开头的段（.git / .env / .well-known 全挡）。
 *   3. 越界双层检查：resolve 后必须仍在 ROOT 内；再 realpath 对比防 symlink 逃逸（macOS /tmp 即软链）。
 *   4. denyPrefixes：调用方（bridge）传入 OW_HOME 等受保护根，命中即 403。
 * 不列目录：'/' 给 pages/index.html（页面入口已归 pages/，对外 URL 保持 /xxx.html 形态不变），其余目录路径按 404。
 */
const fs = require('fs');
const path = require('path');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
};

function resolvePath(root, rawUrl) {
  let pathname;
  try { pathname = decodeURIComponent(String(rawUrl || '/').split('?')[0]); } catch (e) { return { ok: false, code: 400, shape: 'static', note: 'URL 编码非法' }; }
  if (pathname.indexOf('\0') >= 0) return { ok: false, code: 400, shape: 'static', note: '路径非法' };
  if (pathname.endsWith('/')) pathname += 'index.html';
  let rel = pathname.replace(/^\/+/, '');
  /* 页面入口已归 pages/：对外 URL 保持 / 与 /xxx.html 形态（书签、桥内跳转零迁移），静态层重写到 pages/ */
  if (/^[A-Za-z0-9_-]+\.html$/.test(rel)) rel = 'pages/' + rel;
  const bad = rel.split('/').some(s => s === '.' || s === '..' || s[0] === '.');
  if (bad) return { ok: false, code: 403, shape: 'static', note: '路径段非法（相对 / 隐藏段）' };
  const ext = path.extname(rel).toLowerCase();
  const bookPdf = ext === '.pdf' && /^assets\/books\/[A-Za-z0-9._-]+\.pdf$/i.test(rel);
  if (!TYPES[ext] && !bookPdf) return { ok: false, code: 403, shape: 'api', note: '扩展名不在白名单：' + (ext || '（无）') };
  const abs = path.resolve(root, rel);
  if (abs !== root && abs.indexOf(root + path.sep) !== 0) return { ok: false, code: 403, shape: 'static', note: '越界' };
  return { ok: true, abs, type: TYPES[ext] || 'application/pdf', shape: 'static' };
}

/* 纯判定：给 root + 原始 url，回 {ok:true, abs, type, size} 或 {ok:false, code, shape, note}。
 * shape='api'（无白名单扩展名）时调用方应让请求继续走 API 分发，不得按静态 404。
 * opts.denyPrefixes：realpath 前缀命中即拒；opts.rootReal：调用方缓存过的根 realpath。 */
function lookup(root, rawUrl, opts) {
  const o = opts || {};
  const r = resolvePath(root, rawUrl);
  if (!r.ok) return r;
  let st, real;
  try {
    real = fs.realpathSync(r.abs);
    st = fs.statSync(real);
  } catch (e) { return { ok: false, code: 404, shape: r.shape, note: '未找到' }; }
  if (!st.isFile()) return { ok: false, code: 404, shape: r.shape, note: '未找到' };
  const rootReal = o.rootReal || fs.realpathSync(root);
  if (real !== rootReal && real.indexOf(rootReal + path.sep) !== 0) return { ok: false, code: 403, shape: r.shape, note: '越界（软链）' };
  const deny = (o.denyPrefixes || []).some(p => real.indexOf(p) === 0);
  if (deny) return { ok: false, code: 403, shape: r.shape, note: '受保护目录' };
  return { ok: true, abs: real, type: r.type, size: st.size, shape: r.shape };
}

module.exports = { TYPES, resolvePath, lookup };
