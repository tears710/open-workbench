'use strict';
/* 只读分享：演示/真实数据导出、清单哈希与令牌只读服务。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const lib = require('../../scripts/lib/share');
const cli = require('../../scripts/share');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-share-root-'));
  const write = (rel, body) => {
    const fp = path.join(root, rel);
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    fs.writeFileSync(fp, body);
  };
  write('package.json', JSON.stringify({ name: 'fixture', version: '9.9.9' }));
  write('pages/index.html', '<!DOCTYPE html><title>fixture</title>');
  write('assets/a.js', 'window.A = 1;\n');
  write('plugins/p/pages/p.html', '<!DOCTYPE html>');
  write('data/foo.js.example', 'window.FOO = "example";\n');
  write('data/foo.json', '{"secret":true}\n');
  write('data/secret.json', '{"secret":2}\n');
  return root;
}

function tmpOut() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ow-share-out-')), 'bundle');
}

const DEMO = new Map([['foo.js', 'window.FOO = "demo";\n'], ['extra.js', 'window.EXTRA = 1;\n']]);

test('导出 demo：合成数据优先、真实文件不进入快照、清单带哈希', () => {
  const root = fixture();
  const out = tmpOut();
  const r = lib.exportBundle({ root: root, out: out, demo: DEMO });
  assert.equal(r.manifest.mode, 'demo');
  assert.equal(r.manifest.containsPersonalData, false);
  assert.equal(r.manifest.version, '9.9.9');
  assert.equal(fs.readFileSync(path.join(out, 'data/foo.js'), 'utf8'), 'window.FOO = "demo";\n');
  assert.ok(fs.existsSync(path.join(out, 'data/extra.js')));
  assert.ok(!fs.existsSync(path.join(out, 'data/foo.json')), '真实 JSON 不得进入 demo 快照');
  assert.ok(!fs.existsSync(path.join(out, 'data/secret.json')));
  assert.ok(fs.existsSync(path.join(out, 'pages/index.html')));
  assert.ok(fs.existsSync(path.join(out, 'assets/a.js')));
  assert.ok(fs.existsSync(path.join(out, 'plugins/p/pages/p.html')));
  const page = r.manifest.files.find(f => f.path === 'pages/index.html');
  assert.equal(page.sha256, require('crypto').createHash('sha256').update('<!DOCTYPE html><title>fixture</title>').digest('hex'));
  assert.ok(fs.existsSync(path.join(out, 'share.json')));
});

test('覆盖保护与真实数据确认', () => {
  const root = fixture();
  const out = tmpOut();
  assert.throws(() => lib.exportBundle({ root: root, out: root, force: true }), /仓库根目录/);
  assert.throws(() => lib.exportBundle({ root: root, out: path.parse(out).root, force: true }), /系统根目录/);
  assert.throws(() => lib.exportBundle({ root: root, out: path.dirname(root), force: true }), /包含仓库/);
  lib.exportBundle({ root: root, out: out, demo: DEMO });
  assert.throws(() => lib.exportBundle({ root: root, out: out, demo: DEMO }), /输出目录非空/);
  lib.exportBundle({ root: root, out: out, demo: DEMO, force: true });
  assert.throws(() => lib.exportBundle({ root: root, out: out, withData: true, force: true }), /--yes/);
  const r = lib.exportBundle({ root: root, out: out, withData: true, yes: true, force: true });
  assert.equal(r.manifest.mode, 'local');
  assert.equal(r.manifest.containsPersonalData, true);
  assert.equal(fs.readFileSync(path.join(out, 'data/foo.json'), 'utf8'), '{"secret":true}\n');
  assert.ok(fs.existsSync(path.join(out, 'data/secret.json')));
});

test('令牌只读服务：鉴权、Cookie、HEAD、方法与路径护栏', async () => {
  const root = fixture();
  const out = tmpOut();
  lib.exportBundle({ root: root, out: out, demo: DEMO });
  fs.writeFileSync(path.join(out, '.env'), 'SECRET=1\n');
  const token = 'a'.repeat(32);
  assert.throws(() => lib.createServer({ dir: out, token: 'short' }), /至少/);
  assert.throws(() => lib.createServer({ dir: path.join(out, 'nope'), token: token }), /share\.json/);

  const server = lib.createServer({ dir: out, token: token });
  await new Promise(res => server.listen(0, '127.0.0.1', res));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    assert.equal((await fetch(base + '/')).status, 401);
    assert.equal((await fetch(base + '/?t=wrong')).status, 401);
    const ok = await fetch(base + '/?t=' + token);
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get('set-cookie') || '', /ow_share=/);
    assert.match(await ok.text(), /pages\/index\.html/);
    assert.equal((await fetch(base + '/assets/a.js', { headers: { cookie: 'ow_share=' + token } })).status, 200);
    assert.equal((await fetch(base + '/assets/a.js', { method: 'POST', headers: { cookie: 'ow_share=' + token } })).status, 405);
    const head = await fetch(base + '/assets/a.js', { method: 'HEAD', headers: { cookie: 'ow_share=' + token } });
    assert.equal(head.status, 200);
    assert.equal((await head.text()).length, 0);
    assert.equal((await fetch(base + '/..%2f..%2fetc%2fpasswd', { headers: { cookie: 'ow_share=' + token } })).status, 404);
    assert.equal((await fetch(base + '/.env', { headers: { cookie: 'ow_share=' + token } })).status, 404);
  } finally {
    await new Promise(res => server.close(res));
  }
});

test('参数解析：子命令、缺值、端口与未知参数', () => {
  const o = cli.parseArgs(['export', '--out', 'dist/share', '--with-data', '--yes', '--force']);
  assert.equal(o.cmd, 'export');
  assert.equal(o.out, 'dist/share');
  assert.equal(o.withData, true);
  assert.equal(o.yes, true);
  assert.equal(o.force, true);
  assert.throws(() => cli.parseArgs(['export', '--out']), /缺少参数/);
  assert.throws(() => cli.parseArgs(['serve', '--port', '99999']), /端口不合法/);
  assert.throws(() => cli.parseArgs(['export', '--nope']), /未知参数/);
});

test('safeRel 拒绝穿越与点文件', () => {
  assert.equal(lib.safeRel('/'), 'index.html');
  assert.equal(lib.safeRel('/pages/index.html'), 'pages/index.html');
  assert.equal(lib.safeRel('/../etc/passwd'), null);
  assert.equal(lib.safeRel('/.env'), null);
  assert.equal(lib.safeRel(null), null);
});
