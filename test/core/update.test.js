'use strict';
/* 自动升级核心契约：版本比较 / manifest 校验与签名 / 选版 / 下载校验 / staging 应用与回滚。
 * 全程离线：HTTP 用本机临时服务，包用本机 tar 生成，数据目录用临时 OW_HOME。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-update-'));
process.env.OW_HOME = path.join(TMP, 'home');
const updater = require('../../scripts/lib/update');

test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

/* ---------------- 版本 ---------------- */
test('版本比较：数值序 / 预发布低于正式 / 同级预发布逐段比较', () => {
  assert.equal(updater.compareVersion('2.0.0', '2.0.0'), 0);
  assert.equal(updater.compareVersion('2.0.1', '2.0.0'), 1);
  assert.equal(updater.compareVersion('2.0.0', '2.1.0'), -1);
  assert.equal(updater.compareVersion('2.0.0-beta.1', '2.0.0'), -1);
  assert.equal(updater.compareVersion('2.0.0-beta.2', '2.0.0-beta.10'), -1);
  assert.equal(updater.compareVersion('2.0.0-rc.1', '2.0.0-beta.10'), 1);
  assert.equal(updater.isNewer('2.0.0', '2.0.0'), false);
  assert.equal(updater.isNewer('2.0.1', '2.0.0'), true);
  assert.equal(updater.parseVersion('bad'), null);
  assert.throws(() => updater.compareVersion('bad', '1.0.0'), /非法版本号/);
});

/* ---------------- manifest ---------------- */
const SHA = 'a'.repeat(64);
const baseManifest = () => ({
  schemaVersion: 1,
  channel: 'stable',
  releasedAt: '2026-11-25T00:00:00Z',
  versions: [
    { version: '2.1.0', url: 'https://example.com/a.tar.gz', sha256: SHA, size: 10, minHost: 2 },
    { version: '2.2.0-beta.1', channel: 'beta', url: 'https://example.com/b.tar.gz', sha256: SHA, minHost: 2 }
  ]
});

test('manifest：合法通过；https 强制；sha/size/重复版本被拦下', () => {
  assert.equal(updater.parseManifest(baseManifest()).ok, true);

  const badUrl = baseManifest();
  badUrl.versions[0].url = 'http://example.com/a.tar.gz';
  assert.equal(updater.parseManifest(badUrl).ok, false, '非回环 http 必须拒绝');

  const badSha = baseManifest();
  badSha.versions[0].sha256 = 'xyz';
  assert.equal(updater.parseManifest(badSha).ok, false);

  const dup = baseManifest();
  dup.versions.push(Object.assign({}, dup.versions[0]));
  assert.ok(updater.parseManifest(dup).errors.some(e => /重复/.test(e)));

  const loopback = baseManifest();
  loopback.versions[0].url = 'http://127.0.0.1:8080/a.tar.gz';
  assert.equal(updater.parseManifest(loopback).ok, true, '回环 http 供本地测试放行');
});

test('选版：按通道与 minHost 过滤，只升不降', () => {
  const m = baseManifest();
  m.versions.push({ version: '2.0.5', url: 'https://example.com/c.tar.gz', sha256: SHA, minHost: 1 });
  assert.equal(updater.selectVersion(m, { current: '2.0.0', channel: 'stable' }).version, '2.1.0');
  assert.equal(updater.selectVersion(m, { current: '2.1.0', channel: 'stable' }), null);
  assert.equal(updater.selectVersion(m, { current: '0.0.1', channel: 'beta' }).version, '2.2.0-beta.1');
  assert.equal(updater.selectVersion(m, { current: '0.0.1', channel: 'stable', hostProtocol: 1 }).version, '2.0.5');
});

test('签名：ed25519 原始字节验签，篡改即失败', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const raw = Buffer.from(JSON.stringify(baseManifest()));
  const sig = crypto.sign(null, raw, privateKey).toString('base64');
  const pub = publicKey.export({ type: 'spki', format: 'pem' });
  assert.equal(updater.verifySignature(raw, sig, pub), true);
  assert.equal(updater.verifySignature(Buffer.from(raw.toString() + ' '), sig, pub), false);
  assert.equal(updater.verifySignature(raw, 'not-base64', pub), false);
});

/* ---------------- 网络 + staging + 应用/回滚 ---------------- */
function mkPackage(dir, version, body) {
  const src = path.join(dir, 'src-' + version);
  fs.mkdirSync(path.join(src, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(src, 'data'), { recursive: true });
  fs.writeFileSync(path.join(src, 'package.json'), JSON.stringify({ name: 'open-workbench', version }));
  fs.writeFileSync(path.join(src, 'scripts', 'app.js'), body);
  fs.writeFileSync(path.join(src, 'data', 'keep.js.example'), '// example');
  fs.writeFileSync(path.join(src, 'data', 'secret.js'), '// 发布包内的 data 真实数据必须被忽略');
  fs.mkdirSync(path.join(src, '.git'));
  fs.writeFileSync(path.join(src, '.git', 'config'), 'should-not-copy');
  const pkg = path.join(dir, 'pkg-' + version + '.tar.gz');
  const r = spawnSync('tar', ['-czf', pkg, '-C', src, '.']);
  assert.equal(r.status, 0, 'tar 生成发布包');
  const buf = fs.readFileSync(pkg);
  return { pkg, sha256: crypto.createHash('sha256').update(buf).digest('hex'), size: buf.length };
}

test('check + stage：本机 HTTP 提供 manifest 与包，校验 sha/大小并解到 staging', async (t) => {
  const dir = fs.mkdtempSync(path.join(TMP, 'srv-'));
  const made = mkPackage(dir, '2.5.0', 'console.log("new")');
  const manifest = {
    schemaVersion: 1,
    channel: 'stable',
    versions: [{ version: '2.5.0', url: '', sha256: made.sha256, size: made.size, minHost: 2, notes: '测试包' }]
  };
  const srv = http.createServer((req, res) => {
    if (req.url === '/manifest.json') {
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify(manifest));
    }
    if (req.url === '/pkg.tar.gz') {
      res.setHeader('content-type', 'application/gzip');
      return res.end(fs.readFileSync(made.pkg));
    }
    res.statusCode = 404; res.end('no');
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  const port = srv.address().port;
  manifest.versions[0].url = 'http://127.0.0.1:' + port + '/pkg.tar.gz';

  const root = path.join(TMP, 'root-check');
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'open-workbench', version: '2.0.0' }));

  const chk = await updater.check({ root, manifestUrl: 'http://127.0.0.1:' + port + '/manifest.json' });
  assert.equal(chk.ok, true, JSON.stringify(chk));
  assert.equal(chk.available, true);
  assert.equal(chk.entry.version, '2.5.0');

  const staged = await updater.stage(chk.entry, { dir: path.join(TMP, 'stage-1') });
  assert.equal(fs.readFileSync(path.join(staged.staging, 'package.json'), 'utf8').includes('2.5.0'), true);
  assert.equal(staged.sha256, made.sha256);
});

test('损坏包：sha 不匹配必须拒绝且不留 .part', async (t) => {
  const dir = fs.mkdtempSync(path.join(TMP, 'bad-'));
  const made = mkPackage(dir, '2.6.0', 'console.log("bad")');
  const manifest = {
    schemaVersion: 1,
    channel: 'stable',
    versions: [{ version: '2.6.0', url: '', sha256: 'b'.repeat(64), size: made.size, minHost: 2 }]
  };
  const srv = http.createServer((req, res) => {
    if (req.url === '/m') return res.end(JSON.stringify(manifest));
    if (req.url === '/p') return res.end(fs.readFileSync(made.pkg));
    res.statusCode = 404; res.end();
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  const port = srv.address().port;
  manifest.versions[0].url = 'http://127.0.0.1:' + port + '/p';
  const chk = await updater.check({ root: TMP, manifestUrl: 'http://127.0.0.1:' + port + '/m' });
  await assert.rejects(() => updater.stage(chk.entry, { dir: path.join(TMP, 'stage-bad') }), /sha256 不匹配/);
  const leftover = fs.readdirSync(path.join(TMP, 'stage-bad')).filter(f => /\.part$/.test(f));
  assert.deepEqual(leftover, []);
});

test('应用与回滚：代码被替换，data 真实数据不被覆盖，备份可还原', async () => {
  const root = path.join(TMP, 'root-apply');
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'open-workbench', version: '2.0.0' }));
  fs.writeFileSync(path.join(root, 'scripts', 'app.js'), 'console.log("old")');
  fs.writeFileSync(path.join(root, 'data', 'mine.js'), 'window.__MINE__=1;');
  fs.writeFileSync(path.join(root, 'data', 'ok.js.example'), '// old example');

  const dir = fs.mkdtempSync(path.join(TMP, 'pkg-'));
  mkPackage(dir, '2.7.0', 'console.log("new")');
  const staging = path.join(dir, 'src-2.7.0');

  const state = await updater.apply({ root, staging, version: '2.7.0' });
  assert.equal(state.status, 'applied');
  assert.equal(fs.readFileSync(path.join(root, 'scripts', 'app.js'), 'utf8'), 'console.log("new")');
  assert.equal(fs.readFileSync(path.join(root, 'data', 'mine.js'), 'utf8'), 'window.__MINE__=1;', 'data 真实数据必须保留');
  assert.equal(fs.readFileSync(path.join(root, 'data', 'keep.js.example'), 'utf8'), '// example', '模板随包更新');
  assert.equal(fs.existsSync(path.join(root, '.git')), false, '.git 不得进入发布树');
  assert.equal(fs.existsSync(path.join(root, 'data', 'secret.js')), false, '包内真实数据不得落盘');

  const rolled = await updater.rollback({ root });
  assert.equal(rolled.status, 'rolled-back-manual');
  assert.equal(fs.readFileSync(path.join(root, 'scripts', 'app.js'), 'utf8'), 'console.log("old")');
  assert.equal(fs.readFileSync(path.join(root, 'data', 'mine.js'), 'utf8'), 'window.__MINE__=1;');
});

test('apply 前置校验：包名或版本不一致拒绝', async () => {
  const root = path.join(TMP, 'root-guard');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'open-workbench', version: '2.0.0' }));
  const dir = fs.mkdtempSync(path.join(TMP, 'guard-'));
  const other = path.join(dir, 'other');
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, 'package.json'), JSON.stringify({ name: 'other', version: '9.9.9' }));
  await assert.rejects(() => updater.apply({ root, staging: other, version: '9.9.9' }), /不是 open-workbench/);

  const mismatch = path.join(dir, 'mismatch');
  fs.mkdirSync(mismatch, { recursive: true });
  fs.writeFileSync(path.join(mismatch, 'package.json'), JSON.stringify({ name: 'open-workbench', version: '9.9.8' }));
  await assert.rejects(() => updater.apply({ root, staging: mismatch, version: '9.9.9' }), /不一致/);
});
