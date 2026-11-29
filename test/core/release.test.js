'use strict';
/* 通用发布能力契约：版本递增 / CHANGELOG 结构化条目 / 多端产物 / 清单合并与平台覆盖 / 发布前门禁。
 * 产物用临时 git 仓库生成，零网络、零第三方依赖。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const release = require('../../scripts/lib/release');
const updater = require('../../scripts/lib/update');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-release-'));
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, 'git ' + args.join(' ') + '：' + (r.stderr || ''));
  return r.stdout;
}
function tarList(file) {
  const r = spawnSync('tar', ['-tzf', file], { encoding: 'utf8' });
  assert.equal(r.status, 0, 'tar -tzf ' + file + '：' + (r.stderr || ''));
  return r.stdout.split('\n').filter(Boolean);
}
function tarModes(file) {
  const r = spawnSync('tar', ['-tvzf', file], { encoding: 'utf8' });
  assert.equal(r.status, 0, 'tar -tvzf ' + file + '：' + (r.stderr || ''));
  const out = {};
  for (const line of r.stdout.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    const parts = s.split(/\s+/);
    out[parts[parts.length - 1]] = parts[0];
  }
  return out;
}
function mkRepo() {
  const dir = fs.mkdtempSync(path.join(TMP, 'repo-'));
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'test']);
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'open-workbench', version: '2.0.0' }, null, 2));
  fs.mkdirSync(path.join(dir, 'pages'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'pages', 'index.html'), '<!doctype html>');
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'scripts', 'bridge.js'), '// bridge');
  fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'bin', 'open-workbench.js'), '#!/usr/bin/env node');
  fs.chmodSync(path.join(dir, 'bin', 'open-workbench.js'), 0o755);
  fs.mkdirSync(path.join(dir, 'skill', 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'skill', 'SKILL.md'), '# skill');
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'data', 'keep.example'), '// example');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'init']);
  /* 未跟踪的个人数据：任何产物都不得带上 */
  fs.writeFileSync(path.join(dir, 'data', 'secret.js'), 'window.__SECRET__=1;');
  return dir;
}

/* ---------------- 版本 ---------------- */
test('版本递增：patch/minor/major/显式版本，拒绝降级与非法值', () => {
  assert.equal(release.bumpVersion('2.0.0', 'patch'), '2.0.1');
  assert.equal(release.bumpVersion('2.0.9', 'minor'), '2.1.0');
  assert.equal(release.bumpVersion('2.9.9', 'major'), '3.0.0');
  assert.equal(release.bumpVersion('2.0.0', '2.3.0'), '2.3.0');
  assert.equal(release.bumpVersion('2.0.0', '2.1.0-beta.1'), '2.1.0-beta.1');
  assert.throws(() => release.bumpVersion('2.0.0', '2.0.0'), /必须高于当前版本/);
  assert.throws(() => release.bumpVersion('2.0.0', '2.0.0-beta.1'), /必须高于当前版本/);
  assert.throws(() => release.bumpVersion('2.0.0', 'latest'), /patch\|minor\|major/);
  assert.throws(() => release.bumpVersion('bad', 'patch'), /不是 SemVer/);
});

/* ---------------- CHANGELOG ---------------- */
test('CHANGELOG：结构化条目幂等插入，notes 原样抽取', () => {
  const first = release.ensureChangelogEntry('', '2.1.0', '2026-11-25', '新增发布能力');
  assert.match(first, /^# 更新日志/);
  assert.match(first, /## \[2\.1\.0\] - 2026-11-25/);
  assert.match(first, /### 发布概览\n\n- 新增发布能力/);
  assert.match(first, /### 用户可见更新/);
  assert.match(first, /### 开发者与治理更新/);

  const twice = release.ensureChangelogEntry(first, '2.1.0', '2026-11-26', '重复');
  assert.equal(twice, first, '同版本不得重复插入');

  const before = '## [2.0.0] - 2026-11-20\n\n### 发布概览\n\n- 旧版\n';
  const withOld = release.ensureChangelogEntry(before, '2.1.0', '2026-11-25', '');
  assert.ok(withOld.indexOf('## [2.1.0]') < withOld.indexOf('## [2.0.0]'), '新版本排在最前');

  const n = release.notesFor(withOld, '2.1.0');
  assert.equal(n.ok, true);
  assert.equal(n.date, '2026-11-25');
  assert.match(n.body, /### 发布概览/);
  assert.equal(release.notesFor(withOld, '9.9.9').ok, false);
});

/* ---------------- 多端产物 ---------------- */
test('多端产物：只含已跟踪文件，各端目录边界正确', () => {
  const root = mkRepo();
  const outDir = path.join(root, 'dist');
  const arts = release.buildArtifacts({ root, version: '2.0.0', outDir, kinds: release.DEFAULT_KINDS });
  assert.deepEqual(arts.map(a => a.kind), ['full', 'site', 'skill', 'bridge']);
  for (const a of arts) {
    assert.ok(fs.existsSync(a.file));
    assert.match(a.sha256, /^[0-9a-f]{64}$/);
    assert.ok(a.size > 0);
  }
  const byKind = Object.fromEntries(arts.map(a => [a.kind, a]));
  assert.equal(byKind.full.name, 'open-workbench-2.0.0.tar.gz');
  assert.equal(byKind.site.name, 'open-workbench-site-2.0.0.tar.gz');

  const full = tarList(byKind.full.file);
  assert.ok(full.includes('open-workbench/package.json'));
  assert.ok(full.includes('open-workbench/pages/index.html'));
  assert.ok(!full.some(f => /secret\.js$/.test(f)), '未跟踪个人数据不得进入产物');

  const site = tarList(byKind.site.file);
  assert.ok(site.includes('open-workbench-site/pages/index.html'));
  assert.ok(site.includes('open-workbench-site/data/keep.example'));
  assert.ok(!site.some(f => f.startsWith('open-workbench-site/scripts/')), '站点端不含服务端脚本');

  const skill = tarList(byKind.skill.file);
  assert.ok(skill.includes('open-workbench-skill/skill/SKILL.md'));

  const bridge = tarList(byKind.bridge.file);
  assert.ok(bridge.includes('open-workbench-bridge/scripts/bridge.js'));
  assert.ok(bridge.includes('open-workbench-bridge/bin/open-workbench.js'), '无界面端带统一 CLI');
  assert.ok(!bridge.some(f => f.startsWith('open-workbench-bridge/pages/')), '无界面端不含页面');
  assert.match(tarModes(byKind.full.file)['open-workbench/bin/open-workbench.js'] || '', /x/, '包内 CLI 保留执行位');

  assert.throws(() => release.buildArtifacts({ root, version: '2.0.0', outDir, kinds: ['site'] }), /必须包含 full/);
});

test('清单：多端条目合并、平台包覆盖、canonical 签名', () => {
  const arts = ['full', 'site'].map(kind => ({
    kind,
    name: release.artifactName('2.0.0', kind),
    sha256: 'a'.repeat(64),
    size: 100
  }));
  const entry = release.buildEntry({
    version: '2.0.0',
    baseUrl: 'https://example.com/v2.0.0/',
    channel: 'stable',
    artifacts: arts,
    platforms: { 'darwin-aarch64': { name: 'ow-darwin.tar.gz', sha256: 'b'.repeat(64), size: 50 } }
  });
  assert.equal(entry.url, 'https://example.com/v2.0.0/open-workbench-2.0.0.tar.gz');
  assert.equal(entry.artifacts.length, 2);
  assert.equal(entry.platforms['darwin-aarch64'].url, 'https://example.com/v2.0.0/ow-darwin.tar.gz');

  const manifest = release.mergeManifest(null, entry, 'stable');
  assert.equal(updater.parseManifest(manifest).ok, true, JSON.stringify(updater.parseManifest(manifest).errors));

  const picked = updater.packageFor(entry, 'darwin-aarch64');
  assert.equal(picked.source, 'platform');
  assert.equal(picked.url, entry.platforms['darwin-aarch64'].url);
  assert.equal(updater.packageFor(entry, 'linux-x64').source, 'artifact', '无平台条目时回落到 full 端产物');
  assert.equal(updater.packageFor({ url: 'https://example.com/x.tgz', sha256: 'c'.repeat(64) }, 'linux-x64').source, 'entry');

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const keyFile = path.join(TMP, 'sign.pem');
  fs.writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }));
  release.signManifest(manifest, keyFile);
  const pub = publicKey.export({ type: 'spki', format: 'pem' });
  assert.equal(updater.verifySignature(updater.canonicalBytes(manifest), manifest.signature, pub), true);
});

test('清单校验：非法平台键与重复 kind 被拦下', () => {
  const mk = () => ({
    schemaVersion: 1,
    versions: [{
      version: '2.0.0', url: 'https://example.com/a.tgz', sha256: 'a'.repeat(64), minHost: 1,
      artifacts: [{ kind: 'full', url: 'https://example.com/a.tgz', sha256: 'a'.repeat(64) }],
      platforms: { 'darwin-aarch64': { url: 'https://example.com/d.tgz', sha256: 'b'.repeat(64) } }
    }]
  });
  assert.equal(updater.parseManifest(mk()).ok, true);
  const badPlatform = mk();
  badPlatform.versions[0].platforms['darwin-ppc'] = badPlatform.versions[0].platforms['darwin-aarch64'];
  assert.equal(updater.parseManifest(badPlatform).ok, false);
  const dupKind = mk();
  dupKind.versions[0].artifacts.push(dupKind.versions[0].artifacts[0]);
  assert.ok(updater.parseManifest(dupKind).errors.some(e => /重复/.test(e)));
});

test('平台键映射与 Tauri 口径一致', () => {
  assert.equal(updater.platformKeyOf('darwin', 'arm64'), 'darwin-aarch64');
  assert.equal(updater.platformKeyOf('darwin', 'x64'), 'darwin-x86_64');
  assert.equal(updater.platformKeyOf('linux', 'x64'), 'linux-x86_64');
  assert.equal(updater.platformKeyOf('linux', 'arm64'), 'linux-aarch64');
  assert.equal(updater.platformKeyOf('win32', 'x64'), 'windows-x86_64');
  assert.equal(updater.platformKeyOf('freebsd', 'x64'), null);
});

/* ---------------- 发布门禁 ---------------- */
test('verifyDist：sha/大小一致通过；篡改、缺平台、签名不符被拦下', () => {
  const dir = fs.mkdtempSync(path.join(TMP, 'dist-'));
  const body = Buffer.from('fake package bytes');
  const file = path.join(dir, 'open-workbench-2.0.0.tar.gz');
  fs.writeFileSync(file, body);
  const sha = crypto.createHash('sha256').update(body).digest('hex');
  const entry = {
    version: '2.0.0', url: 'https://example.com/open-workbench-2.0.0.tar.gz', sha256: sha, size: body.length,
    artifacts: [{ kind: 'site', url: 'https://example.com/open-workbench-site-2.0.0.tar.gz', sha256: sha, size: body.length }],
    platforms: { 'darwin-aarch64': { url: 'https://example.com/ow-darwin.tar.gz', sha256: sha, size: body.length } }
  };
  for (const name of ['open-workbench-site-2.0.0.tar.gz', 'ow-darwin.tar.gz']) fs.writeFileSync(path.join(dir, name), body);
  const manifest = { schemaVersion: 1, channel: 'stable', releasedAt: '', versions: [entry] };
  const manifestFile = path.join(dir, 'update-manifest.json');
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));

  const ok = release.verifyDist({ dir, version: '2.0.0', requirePlatforms: ['darwin-aarch64'] });
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));

  assert.equal(release.verifyDist({ dir, version: '2.0.0', requirePlatforms: ['windows-x86_64'] }).ok, false);

  fs.writeFileSync(file, 'tampered');
  assert.equal(release.verifyDist({ dir, version: '2.0.0' }).ok, false);

  fs.writeFileSync(file, body);
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  release.signManifest(manifest);
  manifest.signature = crypto.sign(null, updater.canonicalBytes(manifest), privateKey).toString('base64');
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  const pubFile = path.join(dir, 'pub.pem');
  fs.writeFileSync(pubFile, publicKey.export({ type: 'spki', format: 'pem' }));
  assert.equal(release.verifyDist({ dir, version: '2.0.0', publicKey: pubFile }).ok, true);

  manifest.releasedAt = 'tampered';
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  assert.equal(release.verifyDist({ dir, version: '2.0.0', publicKey: pubFile }).ok, false, '签名后篡改必须失败');
});
