'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const updater = require('../scripts/lib/update');

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'release.js');

function run(args, opts) {
  return spawnSync(process.execPath, [SCRIPT].concat(args), Object.assign({ cwd: ROOT, encoding: 'utf8' }, opts || {}));
}
function headVersion() {
  const r = spawnSync('git', ['show', 'HEAD:package.json'], { cwd: ROOT, encoding: 'utf8' });
  if (r.status !== 0) return null;
  try { return JSON.parse(r.stdout).version; } catch (e) { return null; }
}
const VERSION = headVersion();
const skipNoGit = VERSION ? false : '非 git 检出（源码压缩包安装），跳过发布脚本集成测试';

test('规范字节：去掉 signature 后验签', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const manifest = { schemaVersion: 1, channel: 'stable', releasedAt: 'x', versions: [] };
  const canonical = updater.canonicalBytes(manifest);
  const sig = crypto.sign(null, canonical, privateKey).toString('base64');
  const signed = Object.assign({}, manifest, { signature: sig });
  const pub = publicKey.export({ type: 'spki', format: 'pem' });
  assert.equal(updater.verifySignature(updater.canonicalBytes(signed), signed.signature, pub), true);
  signed.channel = 'beta';
  assert.equal(updater.verifySignature(updater.canonicalBytes(signed), signed.signature, pub), false);
});

test('release keygen：私钥 0600 且拒绝覆盖', { skip: skipNoGit }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-release-'));
  const keyPath = path.join(dir, 'upd.pem');
  const r1 = run(['keygen', '--out', keyPath]);
  assert.equal(r1.status, 0, r1.stderr);
  assert.match(r1.stdout, /BEGIN PUBLIC KEY/);
  assert.equal(fs.statSync(keyPath).mode & 0o777, 0o600);
  const r2 = run(['keygen', '--out', keyPath]);
  assert.notEqual(r2.status, 0, '已存在的私钥不能被覆盖');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('release build：HEAD 打包 + 清单 sha256/size/signature 可校验', { skip: skipNoGit }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-build-'));
  const keyPath = path.join(dir, 'upd.pem');
  assert.equal(run(['keygen', '--out', keyPath]).status, 0);
  const out = path.join(dir, 'dist');
  const r = run(['build', '--version', VERSION, '--base-url', 'https://example.com/releases/v' + VERSION,
    '--notes', 'auto test', '--key', keyPath, '--out', out]);
  assert.equal(r.status, 0, r.stderr);

  const pkgPath = path.join(out, 'open-workbench-' + VERSION + '.tar.gz');
  const buf = fs.readFileSync(pkgPath);
  const manifest = JSON.parse(fs.readFileSync(path.join(out, 'update-manifest.json'), 'utf8'));
  const entry = manifest.versions.find(v => v.version === VERSION);
  assert.ok(entry, '清单应包含本次版本');
  assert.equal(entry.sha256, crypto.createHash('sha256').update(buf).digest('hex'));
  assert.equal(entry.size, buf.length);
  assert.equal(entry.url, 'https://example.com/releases/v' + VERSION + '/open-workbench-' + VERSION + '.tar.gz');
  assert.equal(updater.parseManifest(manifest).ok, true);

  const pub = crypto.createPublicKey(crypto.createPrivateKey(fs.readFileSync(keyPath))).export({ type: 'spki', format: 'pem' });
  assert.equal(updater.verifySignature(updater.canonicalBytes(manifest), manifest.signature, pub), true);

  /* 同一版本重复 build 不产生重复条目 */
  assert.equal(run(['build', '--version', VERSION, '--base-url', 'https://example.com/releases/v' + VERSION,
    '--key', keyPath, '--out', out]).status, 0);
  const again = JSON.parse(fs.readFileSync(path.join(out, 'update-manifest.json'), 'utf8'));
  assert.equal(again.versions.filter(v => v.version === VERSION).length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('release build：版本与 HEAD package.json 不一致时拒绝', { skip: skipNoGit }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-build-'));
  const r = run(['build', '--version', '0.0.900', '--base-url', 'https://example.com/x', '--out', dir]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /版本不一致/);
  fs.rmSync(dir, { recursive: true, force: true });
});
