'use strict';
/* 插件包签名与信任链：清单签名块、包摘要、信任库、安装门禁、CLI 闭环 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const lib = require('../../../scripts/lib/plugins');
const cli = require('../../../scripts/plugins');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-sign-root-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-sign-home-'));
  const write = (rel, body) => {
    const fp = path.join(root, rel);
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    fs.writeFileSync(fp, body);
  };
  write('package.json', JSON.stringify({ name: 'fixture', version: '2.0.0' }));
  write('plugins/demo/plugin.json', JSON.stringify({
    schema: 1, id: 'demo', name: '演示包', version: '1.0.0',
    pages: [{ id: 'demo', file: 'demo.html', entry: 'pages/demo.html', t: '演示', ico: '◇', module: 'knowledge' }],
    data: [{ name: 'seed', file: 'data/seed.json' }]
  }));
  write('plugins/demo/pages/demo.html', '<!DOCTYPE html><title>demo</title>');
  write('plugins/demo/data/seed.json', '{"ok":true}\n');
  return { root, home };
}

function cleanup(f) {
  for (const d of [f.root, f.home]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { /* 忽略 */ } }
}

function run(argv) {
  const out = [];
  const code = cli.main(argv, { log: s => out.push(String(s)), error: s => out.push(String(s)) });
  return { code, text: out.join('\n') };
}

test('清单契约：签名块字段逐项校验', () => {
  const ok = {
    schema: 1, id: 'demo-pack', name: '演示', version: '1.0.0',
    pages: [{ id: 'demo', file: 'demo.html', t: '演示页', ico: '◈', module: 'knowledge' }]
  };
  const signed = Object.assign({}, ok, { digest: 'a'.repeat(64), keyId: 'k-1', signature: 'AAAA' });
  assert.deepEqual(lib.validate(signed), []);
  assert.ok(lib.validate(Object.assign({}, ok, { digest: 'xyz' })).some(e => /digest/.test(e)));
  assert.ok(lib.validate(Object.assign({}, ok, { keyId: 'bad key' })).some(e => /keyId/.test(e)));
  assert.ok(lib.validate(Object.assign({}, ok, { signature: 'AA' })).some(e => /keyId/.test(e)), '签名缺 keyId');
  assert.ok(lib.validate(Object.assign({}, ok, { signature: 123, keyId: 'k' })).some(e => /signature/.test(e)));
});

test('签名闭环：生成密钥 → 签名 → 未信任拒绝 → 信任后安装', () => {
  const f = fixture();
  try {
    const k = lib.keygen({ home: f.home, keyId: 'demo-key' });
    assert.ok(fs.existsSync(k.privateKey) && fs.existsSync(k.publicKey));
    assert.equal(fs.statSync(k.privateKey).mode & 0o777, 0o600, '私钥 0600');
    assert.equal(lib.verify({ home: f.home, root: f.root, id: 'demo' }).signed, false, '未签名');

    const s = lib.sign({ root: f.root, id: 'demo', keyFile: k.privateKey, keyId: 'demo-key' });
    assert.equal(s.keyId, 'demo-key');
    const untrusted = lib.verify({ home: f.home, root: f.root, id: 'demo' });
    assert.equal(untrusted.signed, true);
    assert.equal(untrusted.trusted, false);
    assert.ok(untrusted.errors.some(e => /未受信任/.test(e)));
    assert.equal(lib.install({ home: f.home, root: f.root, id: 'demo' }).ok, false, '未信任密钥拒绝安装');

    lib.trustAdd({ home: f.home, keyFile: k.publicKey, keyId: 'demo-key', publisher: '测试' });
    assert.equal(fs.statSync(lib.trustFile(f.home)).mode & 0o777, 0o600, '信任库 0600');
    const v = lib.verify({ home: f.home, root: f.root, id: 'demo' });
    assert.equal(v.ok, true);
    assert.equal(v.trusted, true);

    const r = lib.install({ home: f.home, root: f.root, id: 'demo' });
    assert.equal(r.ok, true, r.reason);
    assert.equal(r.action, 'created');
    const meta = JSON.parse(fs.readFileSync(path.join(f.home, 'plugins', 'demo', '.open-workbench.json'), 'utf8'));
    assert.equal(meta.signed, true);
    assert.equal(meta.trusted, true);
    assert.equal(meta.keyId, 'demo-key');
    assert.equal(meta.packDigest, s.digest);

    const listed = lib.list({ home: f.home, root: f.root });
    assert.equal(listed.packs[0].signed, true);
    assert.equal(listed.packs[0].trusted, true);
    assert.equal(listed.packs[0].verifyError, '');
    assert.deepEqual(listed.trust, { require: false, keys: 1 });
  } finally { cleanup(f); }
});

test('篡改检测：包内文件变化后摘要不符，验签与安装都被阻断', () => {
  const f = fixture();
  try {
    const k = lib.keygen({ home: f.home, keyId: 'k' });
    lib.trustAdd({ home: f.home, keyFile: k.publicKey, keyId: 'k' });
    lib.sign({ root: f.root, id: 'demo', keyFile: k.privateKey, keyId: 'k' });

    fs.appendFileSync(path.join(f.root, 'plugins', 'demo', 'data', 'seed.json'), '\n');
    const v = lib.verify({ home: f.home, root: f.root, id: 'demo' });
    assert.equal(v.ok, false);
    assert.ok(v.errors.some(e => /摘要/.test(e)), '摘要不符应报错');
    const r = lib.install({ home: f.home, root: f.root, id: 'demo' });
    assert.equal(r.ok, false);
    assert.match(r.reason, /摘要/);
  } finally { cleanup(f); }
});

test('信任策略：require on 时未签名包拒绝安装，关闭后放行', () => {
  const f = fixture();
  try {
    lib.trustRequire({ home: f.home, require: true });
    const v = lib.verify({ home: f.home, root: f.root, id: 'demo' });
    assert.equal(v.ok, false);
    assert.ok(v.errors.some(e => /要求签名/.test(e)));
    assert.equal(lib.install({ home: f.home, root: f.root, id: 'demo' }).ok, false);

    lib.trustRequire({ home: f.home, require: false });
    assert.equal(lib.install({ home: f.home, root: f.root, id: 'demo' }).ok, true);
  } finally { cleanup(f); }
});

test('安装级签名要求与显式公钥验签', () => {
  const f = fixture();
  const g = fixture();
  try {
    const k = lib.keygen({ home: f.home, keyId: 'k' });
    lib.sign({ root: f.root, id: 'demo', keyFile: k.privateKey, keyId: 'k' });
    lib.trustAdd({ home: f.home, keyFile: k.publicKey, keyId: 'k' });
    assert.equal(lib.install({ home: f.home, root: f.root, id: 'demo', requireSignature: true }).ok, true, '签名且受信任时放行');

    const v = lib.verify({ home: f.home, root: f.root, id: 'demo', keyFile: k.publicKey });
    assert.equal(v.ok, true, '显式公钥可独立验签');

    const unsigned = lib.install({ home: g.home, root: g.root, id: 'demo', requireSignature: true });
    assert.equal(unsigned.ok, false);
    assert.match(unsigned.reason, /要求签名/);
    assert.deepEqual(Object.keys(lib.readTrust(g.home).keys), [], '显式公钥不写入信任库');
  } finally { cleanup(f); cleanup(g); }
});

test('CLI：keygen → sign → trust add → verify → install --require-signature → trust remove', () => {
  const f = fixture();
  const opts = ['--root', f.root, '--home', f.home];
  try {
    const kg = run(['keygen', '--key-id', 'cli-key'].concat(opts));
    assert.equal(kg.code, 0, kg.text);
    const priv = path.join(f.home, 'plugins', 'keys', 'cli-key.private.pem');
    const pub = path.join(f.home, 'plugins', 'keys', 'cli-key.public.pem');
    assert.ok(fs.existsSync(priv) && fs.existsSync(pub));

    assert.equal(run(['sign', 'demo', '--key', priv, '--key-id', 'cli-key'].concat(opts)).code, 0);
    assert.equal(run(['verify', 'demo'].concat(opts)).code, 1, '未信任前验签失败');

    const add = run(['trust', 'add', '--key', pub, '--key-id', 'cli-key'].concat(opts));
    assert.equal(add.code, 0, add.text);
    assert.match(run(['trust', 'list'].concat(opts)).text, /cli-key/);
    assert.equal(run(['verify', 'demo'].concat(opts)).code, 0);
    assert.equal(run(['install', 'demo', '--require-signature'].concat(opts)).code, 0);

    assert.equal(run(['trust', 'remove', 'cli-key'].concat(opts)).code, 0);
    assert.equal(run(['trust', 'require', 'on'].concat(opts)).code, 0);
    assert.equal(run(['install', 'demo', '--force'].concat(opts)).code, 1, '策略要求签名且包已不受信任');
    assert.equal(run(['trust', 'require', 'off'].concat(opts)).code, 0);
    assert.equal(run(['install', 'demo', '--force'].concat(opts)).code, 1, '移除信任后仍拒绝覆盖');
  } finally { cleanup(f); }
});

test('接线：插件中心展示签名状态与信任策略，文档同步', () => {
  const pk = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'assets/pages/plugins.js'), 'utf8');
  for (const s of ['已签名·受信任', '已签名·未受信任', '未签名', '要求签名', 'keygen|sign|trust']) {
    assert.ok(pk.includes(s), '插件中心应展示 ' + s);
  }
  const doc = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'docs/plugins.md'), 'utf8');
  for (const s of ['trust.json', '`digest`', '`signature`', '`keyId`', 'trust require', 'requireSignature']) {
    assert.ok(doc.includes(s), '文档应覆盖 ' + s);
  }
});

test('CLI 参数：新子命令与必填项', () => {
  assert.equal(cli.parseArgs(['keygen', '--key-id', 'k']).keyId, 'k');
  assert.equal(cli.parseArgs(['sign', 'demo', '--key', '/tmp/k.pem']).key, '/tmp/k.pem');
  assert.throws(() => cli.parseArgs(['sign', 'demo']), /--key/);
  assert.equal(cli.parseArgs(['trust', 'add', '--key', '/tmp/p.pem']).sub, 'add');
  assert.throws(() => cli.parseArgs(['trust', 'add']), /--key/);
  assert.throws(() => cli.parseArgs(['trust', 'remove']), /keyId/);
  assert.throws(() => cli.parseArgs(['trust', 'require']), /on\|off/);
  assert.equal(cli.parseArgs(['install', 'demo', '--require-signature']).requireSignature, true);
});
