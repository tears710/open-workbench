#!/usr/bin/env node
'use strict';
/*
 * Open Workbench · 只读演示（内置合成数据）
 *
 * 目标：干净 clone 后一条命令看到产品，不写 data/、不连本机桥、不读取个人目录。
 * 页面与资产来自仓库；/data/* 先取内置合成快照，未覆盖的回落 data/*.example 模板。
 *
 * 用法：npm run demo [-- --port 8899 --no-open]
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const platform = require('./lib/platform');
const snapshots = require('./lib/demo-snapshot');

const ROOT = path.join(__dirname, '..');
const DEMO = snapshots.build();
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

function parseArgs(argv) {
  const out = { port: 8899, open: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port') out.port = Number(argv[++i]);
    else if (a === '--no-open') out.open = false;
    else if (a === '-h' || a === '--help') out.help = true;
    else throw new Error('未知参数：' + a);
  }
  if (!Number.isInteger(out.port) || out.port < 0 || out.port > 65535) throw new Error('端口不合法');
  return out;
}

function safeJoin(base, rel) {
  const fp = path.resolve(base, rel);
  if (fp !== base && !fp.startsWith(base + path.sep)) return null;
  return fp;
}

function send(res, code, type, body, extra) {
  res.writeHead(code, Object.assign({
    'Content-Type': type,
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer'
  }, extra || {}));
  res.end(body);
}

function sendFile(res, fp) {
  let body;
  try { body = fs.readFileSync(fp); } catch (e) { return send(res, 404, 'text/plain; charset=utf-8', 'Not found'); }
  send(res, 200, MIME[path.extname(fp).toLowerCase()] || 'application/octet-stream', body);
}

function dataFile(name, root) {
  if (DEMO.has(name)) return DEMO.get(name);
  const fp = safeJoin(path.join(root || ROOT, 'data'), name);
  if (!fp) return null;
  for (const candidate of [fp + '.example', fp]) {
    try {
      if (fs.statSync(candidate).isFile()) return fs.readFileSync(candidate);
    } catch (e) { /* 下一个 */ }
  }
  return null;
}

function createServer(opt) {
  const root = (opt && opt.root) || ROOT;
  return http.createServer(function (req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return send(res, 405, 'text/plain; charset=utf-8', 'Method not allowed', { Allow: 'GET, HEAD' });
    }
    let pathname;
    try { pathname = decodeURIComponent((req.url || '/').split('?')[0]); }
    catch (e) { return send(res, 400, 'text/plain; charset=utf-8', 'Bad request'); }
    if (!pathname.startsWith('/') || pathname.includes('\0') || pathname.split('/').includes('..')) {
      return send(res, 400, 'text/plain; charset=utf-8', 'Bad request');
    }
    if (pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
    if (pathname === '/' || pathname === '/index.html') {
      return sendFile(res, path.join(root, 'pages', 'index.html'));
    }
    if (/^\/[A-Za-z0-9_-]+\.html$/.test(pathname)) {
      res.writeHead(302, { Location: '/pages' + pathname });
      return res.end();
    }
    if (pathname.startsWith('/data/')) {
      const name = pathname.slice('/data/'.length);
      if (!/^[A-Za-z0-9_.-]+$/.test(name)) return send(res, 404, 'text/plain; charset=utf-8', 'Not found');
      const body = dataFile(name, root);
      if (body == null) {
        /* 缺快照时给脚本一个空模块（而非 404 + text/plain），避免每个未覆盖的数据集都在
         * 控制台留 MIME / 404 噪音；页面本来就必须容忍数据源未接入。 */
        const ext = path.extname(name).toLowerCase();
        if (ext === '.js') return send(res, 200, MIME['.js'], '/* demo: 未提供该数据集快照 */\n');
        if (ext === '.json') return send(res, 200, MIME['.json'], 'null');
        return send(res, 404, 'text/plain; charset=utf-8', 'Not found');
      }
      return send(res, 200, MIME[path.extname(name).toLowerCase()] || 'text/javascript; charset=utf-8', body);
    }
    if (pathname.startsWith('/pages/') || pathname.startsWith('/assets/')) {
      const fp = safeJoin(root, pathname.slice(1));
      if (!fp) return send(res, 404, 'text/plain; charset=utf-8', 'Not found');
      return sendFile(res, fp);
    }
    if (pathname.startsWith('/bridge/') || pathname === '/health' || pathname.startsWith('/api/')) {
      return send(res, 404, 'application/json; charset=utf-8', JSON.stringify({ ok: false, demo: true, error: '演示服务不提供本机桥接口' }));
    }
    return send(res, 404, 'text/plain; charset=utf-8', 'Not found');
  });
}

function listen(server, port) {
  return new Promise(function (resolve, reject) {
    let tries = 0;
    const attempt = function (p) {
      server.once('error', function (err) {
        if (err.code === 'EADDRINUSE' && tries < 20 && p !== 0) { tries++; return attempt(p + 1); }
        reject(err);
      });
      server.listen(p, '127.0.0.1', function () { resolve(server.address().port); });
    };
    attempt(port);
  });
}

async function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); }
  catch (e) { console.error(e.message); process.exit(2); }
  if (opts.help) {
    console.log('用法：npm run demo [-- --port 8899 --no-open]');
    console.log('启动只读演示：内置合成数据，不写 data/，不连接本机桥。');
    return;
  }
  const server = createServer();
  const port = await listen(server, opts.port);
  const base = 'http://127.0.0.1:' + port;
  const paths = [
    ['驾驶舱：今日经营与 AI 日报', '/pages/index.html'],
    ['客户经营：客户全生命周期与资源用量', '/pages/lifecycle.html'],
    ['待办：@我 / 待回复 / 审批 / 任务', '/pages/todo.html'],
    ['案例库：方案与客户案例', '/pages/cases.html'],
    ['团队周报：成员进展与 AI 判断', '/pages/team.html']
  ];
  console.log('Open Workbench · 只读演示（内置合成数据，不含真实客户/同事信息）');
  console.log('  地址：' + base + '/pages/index.html');
  console.log('  5 分钟路径：');
  paths.forEach(function (p, i) { console.log('    ' + (i + 1) + '. ' + p[0] + ' → ' + base + p[1]); });
  console.log('  说明：不写 data/、不连接本机桥、不读取 ~/.open-workbench；Ctrl+C 结束。');
  if (opts.open) {
    const r = await platform.openExternal(base + '/pages/index.html');
    if (!r.ok) console.log('  （自动打开失败：' + r.note + '，请手动复制上面的地址）');
  }
  const stop = function () {
    console.log('\n演示已结束。');
    server.close(function () { process.exit(0); });
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (require.main === module) {
  main().catch(function (e) {
    console.error('演示启动失败：' + (e && e.message || e));
    process.exit(1);
  });
}

module.exports = { createServer, dataFile, parseArgs, main };
