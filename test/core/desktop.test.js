'use strict';
/* 桌面端分发契约：payload 白名单、版本一致、安装包校验清单、清单下载地址、发版脚本同步桌面版本。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const desktop = require('../../scripts/lib/desktop');
const release = require('../../scripts/lib/release');
const ROOT = path.join(__dirname, '..', '..');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-desktop-'));
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, 'git ' + args.join(' ') + '：' + (r.stderr || ''));
  return r.stdout;
}

function mkRepo() {
  const dir = fs.mkdtempSync(path.join(TMP, 'repo-'));
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'test']);
  const write = (rel, body, mode) => {
    const fp = path.join(dir, rel);
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    fs.writeFileSync(fp, body);
    if (mode) fs.chmodSync(fp, mode);
  };
  write('package.json', JSON.stringify({ name: 'open-workbench', version: '2.0.0' }, null, 2));
  write('desktop/package.json', JSON.stringify({ name: 'ow-desktop', version: '2.0.0' }, null, 2));
  write('desktop/main.js', '// shell');
  write('pages/index.html', '<!doctype html>');
  write('data/keep.example', '// example');
  write('data/private.js', 'window.__PRIVATE__=1;');
  write('tools/aitable_business_schema.json', '{}');
  write('tools/local-config.json', '{"token":"x"}');
  write('tools/local-config.json.example', '{}');
  write('.env', 'SECRET=1');
  write('cert.pem', 'pem');
  write('notes.log', 'log');
  write('dist/pkg.tar.gz', 'bin');
  write('shots/a.png', 'png');
  write('bin/run.sh', '#!/bin/sh\n', 0o755);
  write('.gitignore', 'ignored.txt\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'init']);
  write('untracked/new.txt', 'new');
  write('ignored.txt', 'ignored');
  return dir;
}

test('payload 白名单排除个人数据、本机配置、密钥与发布产物', () => {
  assert.equal(desktop.wanted('pages/index.html'), true);
  assert.equal(desktop.wanted('data/keep.example'), true);
  assert.equal(desktop.wanted('data/private.js'), false);
  assert.equal(desktop.wanted('tools/aitable_business_schema.json'), true);
  assert.equal(desktop.wanted('tools/local-config.json.example'), true);
  assert.equal(desktop.wanted('tools/local-config.json'), false);
  assert.equal(desktop.wanted('.env'), false);
  assert.equal(desktop.wanted('config/.env.local'), false);
  assert.equal(desktop.wanted('cert.pem'), false);
  assert.equal(desktop.wanted('notes.log'), false);
  assert.equal(desktop.wanted('dist/pkg.tar.gz'), false);
  assert.equal(desktop.wanted('shots/a.png'), false);
  assert.equal(desktop.wanted('desktop/main.js'), false);
});

test('payload 文件清单来自 git，不包含被忽略文件', () => {
  const dir = mkRepo();
  const files = desktop.listPayloadFiles(dir);
  for (const must of ['package.json', 'pages/index.html', 'data/keep.example', 'untracked/new.txt', 'bin/run.sh']) {
    assert.ok(files.includes(must), '缺少 ' + must + '：' + files.join(', '));
  }
  for (const mustNot of ['data/private.js', 'tools/local-config.json', '.env', 'cert.pem', 'notes.log', 'dist/pkg.tar.gz', 'shots/a.png', 'desktop/main.js', 'ignored.txt']) {
    assert.ok(!files.includes(mustNot), '不应包含 ' + mustNot);
  }
});

test('buildPayload 复制文件并保留执行位', () => {
  const dir = mkRepo();
  const dest = path.join(TMP, 'payload-out');
  const r = desktop.buildPayload(dir, dest);
  assert.equal(r.version, '2.0.0');
  assert.ok(fs.existsSync(path.join(dest, 'pages/index.html')));
  assert.ok(fs.existsSync(path.join(dest, 'data/keep.example')));
  assert.ok(fs.existsSync(path.join(dest, 'untracked/new.txt')));
  assert.ok(!fs.existsSync(path.join(dest, 'data/private.js')));
  assert.ok(!fs.existsSync(path.join(dest, 'cert.pem')));
  assert.ok(fs.statSync(path.join(dest, 'bin/run.sh')).mode & 0o100, '执行位丢失');
});

test('buildPayload 跳过索引里已删除的文件（重命名未暂存）', () => {
  const dir = mkRepo();
  fs.rmSync(path.join(dir, 'pages/index.html'));
  const dest = path.join(TMP, 'payload-del');
  const r = desktop.buildPayload(dir, dest);
  assert.ok(!fs.existsSync(path.join(dest, 'pages/index.html')));
  assert.ok(fs.existsSync(path.join(dest, 'package.json')));
  assert.ok(r.files > 0);
});

test('安装包版本必须与仓库版本一致', () => {
  const dir = mkRepo();
  assert.equal(desktop.checkVersion(dir), '2.0.0');
  const f = path.join(dir, 'desktop/package.json');
  fs.writeFileSync(f, JSON.stringify({ name: 'ow-desktop', version: '1.9.0' }, null, 2));
  assert.throws(() => desktop.checkVersion(dir), /不一致/);
});

test('桌面校验清单可复核，篡改后拒绝', () => {
  const dir = fs.mkdtempSync(path.join(TMP, 'artifacts-'));
  fs.writeFileSync(path.join(dir, 'a.dmg'), 'a');
  fs.writeFileSync(path.join(dir, 'b.zip'), 'b');
  const name = desktop.checksumName('mac', 'arm64');
  assert.equal(name, 'desktop-checksums-mac-arm64.txt');
  const names = desktop.writeChecksums(dir, name);
  assert.deepEqual(names, ['a.dmg', 'b.zip']);
  assert.equal(desktop.verify(dir, name).ok, true);
  fs.writeFileSync(path.join(dir, 'b.zip'), 'tampered');
  const bad = desktop.verify(dir, name);
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.join('；').includes('sha256 不匹配'));
});

test('升级清单带各平台安装包下载地址', () => {
  const full = { kind: 'full', name: 'open-workbench-2.0.0.tar.gz', sha256: 'a'.repeat(64), size: 10 };
  const entry = release.buildEntry({
    version: '2.0.0',
    baseUrl: 'https://example.com/releases/download/v2.0.0',
    artifacts: [full],
    desktop: true
  });
  assert.equal(entry.desktop.length, 8);
  const names = entry.desktop.map(d => d.name);
  for (const must of [
    'open-workbench-desktop-2.0.0-mac-arm64.dmg',
    'open-workbench-desktop-2.0.0-mac-x64.zip',
    'open-workbench-desktop-2.0.0-win-x64.exe',
    'open-workbench-desktop-2.0.0-win-x64-portable.exe',
    'open-workbench-desktop-2.0.0-linux-x86_64.AppImage',
    'open-workbench-desktop-2.0.0-linux-amd64.deb'
  ]) assert.ok(names.includes(must), '缺少 ' + must);
  for (const d of entry.desktop) assert.ok(d.url.startsWith('https://example.com/releases/download/v2.0.0/'));
});

test('发版脚本同步递增 desktop/package.json', () => {
  const dir = mkRepo();
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/release.js'), 'prepare', 'patch', '--root', dir, '--date', '2026-01-01'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version, '2.0.1');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'desktop/package.json'), 'utf8')).version, '2.0.1');
});

test('页面探桥优先当前 origin（桌面壳随机端口）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'assets/components/core.js'), 'utf8');
  const selfIdx = src.indexOf('bases.push(SELF_ORIGIN)');
  const fixedIdx = src.indexOf('BRIDGE_PORTS.forEach');
  assert.ok(selfIdx > 0, '缺少 SELF_ORIGIN 探桥');
  assert.ok(fixedIdx > 0, '缺少固定端口回退');
  assert.ok(selfIdx < fixedIdx, 'SELF_ORIGIN 必须先于固定端口探测');
});

test('签名 / 公证只按环境变量启用，缺失时保持未签名', () => {
  assert.deepEqual(desktop.signingPlan('mac', {}).args, []);
  assert.match(desktop.signingPlan('mac', {}).note, /未公证/);
  const partial = desktop.signingPlan('mac', { APPLE_ID: 'a@b.c', APPLE_TEAM_ID: 'T' });
  assert.deepEqual(partial.args, []);
  assert.match(partial.note, /APPLE_APP_SPECIFIC_PASSWORD/);
  const noCert = desktop.signingPlan('mac', { APPLE_ID: 'a', APPLE_APP_SPECIFIC_PASSWORD: 'p', APPLE_TEAM_ID: 't' });
  assert.deepEqual(noCert.args, []);
  assert.match(noCert.note, /CSC_LINK/);
  const full = desktop.signingPlan('mac', { APPLE_ID: 'a', APPLE_APP_SPECIFIC_PASSWORD: 'p', APPLE_TEAM_ID: 't', CSC_LINK: '/tmp/cert.p12' });
  assert.ok(full.args.includes('--config.mac.notarize=true'));
  assert.match(full.note, /已启用/);
  assert.deepEqual(desktop.signingPlan('win', {}).args, []);
  assert.match(desktop.signingPlan('win', {}).note, /CSC_LINK/);
  assert.match(desktop.signingPlan('win', { CSC_LINK: '/tmp/cert.pfx' }).note, /已启用/);
  assert.deepEqual(desktop.signingPlan('linux', {}).args, []);
});
