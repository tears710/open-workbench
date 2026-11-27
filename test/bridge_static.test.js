'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const statics = require('../scripts/lib/statics');
const { spawn } = require('node:child_process');

/* 站点形态的临时根：pages/index.html（页面入口已归 pages/，对外 URL / 重写）、assets/components/core.js、data/okr.js（页面要的快照常量）、
 * data/okr.json（红线：不服务）、config/a.json、docs/x.svg、secret/ 内含受保护文件 */
function tmpSite(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'statics-test-'));
  const w = (rel, s) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), s); };
  w('pages/index.html', '<html>home</html>');
  w('assets/components/core.js', 'window.SA={};');
  w('data/okr.js', 'window.__OKR__={};');
  w('data/okr.json', '{"secret":"raw"}');
  w('config/a.json', '{"k":"v"}');
  w('docs/d.svg', '<svg/>');
  w('assets/books/b.pdf', '%PDF-1.4\n');
  w('secret/key.js', 'TOKEN=1;');
  w('.env', 'X=1');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
const pick = r => ({ ok: r.ok, code: r.code, note: r.note });

test('statics：白名单内正常出，/ 映射 index.html，data/*.js 快照可服务', t => {
  const root = tmpSite(t);
  const home = statics.lookup(root, '/');
  assert.equal(home.ok, true);
  assert.equal(path.basename(home.abs), 'index.html');
  assert.match(home.type, /text\/html/);
  assert.ok(home.size > 0);

  const js = statics.lookup(root, '/assets/components/core.js');
  assert.equal(js.ok, true);
  assert.equal(js.type, 'text/javascript; charset=utf-8');

  const snap = statics.lookup(root, '/data/okr.js');
  assert.equal(snap.ok, true, '页面 script 标签要用的 data/*.js 必须能出');

  const svg = statics.lookup(root, '/docs/d.svg');
  assert.equal(svg.ok, true);
  assert.equal(svg.type, 'image/svg+xml');

  const q = statics.lookup(root, '/assets/components/core.js?v=9');
  assert.equal(q.ok, true, 'query 串应被剥掉再解析');
});

test('statics：仅 assets/books 下的 .pdf 放行，其余 pdf 与越界路径照拒', t => {
  const root = tmpSite(t);
  const pdf = statics.lookup(root, '/assets/books/b.pdf');
  assert.equal(pdf.ok, true);
  assert.equal(pdf.type, 'application/pdf');
  assert.equal(statics.lookup(root, '/assets/books/b.pdf?v=1').ok, true, 'query 串应剥掉');

  for (const url of ['/assets/other/b.pdf', '/data/b.pdf', '/b.pdf', '/assets/books/b.txt', '/assets/books/sub/b.pdf', '/assets/books/../b.pdf']) {
    const r = statics.lookup(root, url);
    assert.equal(r.ok, false, url + ' 应拒');
    assert.ok([400, 403].includes(r.code), url + ' 应 400/403，实得 ' + r.code);
  }
});

test('statics 红线：.json 恒不服务（含 data/ 与 config/），相对段/隐藏段/软链越界全拒', t => {
  const root = tmpSite(t);
  for (const url of ['/data/okr.json', '/config/a.json', '/package.json']) {
    assert.equal(statics.lookup(root, url).code, 403, url + ' 应 403');
  }
  for (const url of ['/../etc/passwd', '/%2e%2e/etc/passwd', '/assets/../../etc/passwd', '/.env', '/.git/config', '/data/../config/a.json']) {
    const r = statics.lookup(root, url);
    assert.equal(r.ok, false, url + ' 应拒');
    assert.ok([400, 403].includes(r.code), url + ' 应 400/403，实得 ' + r.code);
  }
  /* 软链逃逸：data/link.js → /etc/hosts（真身在根外，realpath 层拦截） */
  fs.symlinkSync('/etc/hosts', path.join(root, 'data', 'link.js'));
  assert.equal(statics.lookup(root, '/data/link.js').code, 403, '软链指到根外应 403');

  /* URL 编码坏串与空字节 */
  assert.equal(statics.resolvePath(root, '/%zz').code, 400);
  assert.equal(statics.resolvePath(root, '/a%00b.js').code, 400);
});

test('statics：denyPrefixes 命中即 403，目录路径与缺失文件 404，无扩展名拒', t => {
  const root = tmpSite(t);
  const secretReal = fs.realpathSync(path.join(root, 'secret'));
  const hit = statics.lookup(root, '/secret/key.js', { denyPrefixes: [secretReal] });
  assert.equal(hit.code, 403, 'denyPrefixes（OW_HOME 类受保护根）应 403');
  assert.equal(statics.lookup(root, '/secret/key.js').ok, true, '不带 deny 则同文件可出');

  assert.equal(statics.lookup(root, '/assets/').code, 404, '目录路径不列目录（index 缺失即 404）');
  assert.equal(statics.lookup(root, '/assets/nope.js').code, 404);
  assert.equal(statics.lookup(root, '/README.md').code, 403, 'md 不在白名单');
  assert.equal(statics.lookup(root, '/mcp').code, 403, '无扩展名（API 路径形态）不进静态');
});

test('桥端到端：真桥托管静态页——白名单放行，json/越界/无头 API 拦截口径正确', async t => {
  const sroot = tmpSite(t);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'statics-home-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const PORT = 21765 + Math.floor(Math.random() * 200);
  const BASE = 'http://127.0.0.1:' + PORT;
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'scripts', 'bridge.js')], {
    env: Object.assign({}, process.env, { OW_HOME: home, OW_ROOT: sroot, OW_BRIDGE_PORT: String(PORT), OW_EVENTS_HOST: 'off' }),
    stdio: 'ignore'
  });
  t.after(() => { try { child.kill(); } catch (e) { /* 已退出 */ } });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    try { const r = await fetch(BASE + '/health'); up = r.ok; } catch (e) { await new Promise(r => setTimeout(r, 100)); }
  }
  assert.ok(up, '桥应启动');
  const g = async p => { const r = await fetch(BASE + p); return { status: r.status, type: r.headers.get('content-type'), body: await r.text() }; };

  const homePg = await g('/');
  assert.equal(homePg.status, 200);
  assert.match(homePg.type, /text\/html/);
  assert.match(homePg.body, /home/);

  const core = await g('/assets/components/core.js?v=1');
  assert.equal(core.status, 200);
  assert.match(core.type, /javascript/);

  const snap = await g('/data/okr.js');
  assert.equal(snap.status, 200, 'data/*.js 快照常量页面要用，必须放行');

  const book = await g('/assets/books/b.pdf');
  assert.equal(book.status, 200, '学习页随包 PDF 要能出');
  assert.match(book.type, /application\/pdf/);
  assert.equal((await g('/assets/books/b.txt')).status, 403, 'books 目录不放行其他扩展名');

  const raw = await g('/data/okr.json');
  assert.equal(raw.status, 403, '红线：data/*.json 不服务');
  assert.equal(raw.body.includes('secret'), false);

  const cfg = await g('/config/a.json');
  assert.equal(cfg.status, 403, 'config/*.json 同拦');
  assert.equal((await g('/.env')).status, 403, '隐藏文件拦');
  assert.equal((await g('/%2e%2e/etc/passwd')).status, 403, '编码越界拦');
  assert.equal((await g('/nope.html')).status, 404, '静态 miss 404');
  assert.equal((await g('/profile')).status, 403, '无头 API 路径仍走 403 拦截');
  assert.equal((await g('/health')).status, 200, '探活不受影响');

  const api = await fetch(BASE + '/auth/status', { headers: { 'X-Open-Workbench': '1' } });
  assert.equal(api.status, 200, '带头 API 正常');
});
