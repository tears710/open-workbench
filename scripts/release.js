#!/usr/bin/env node
'use strict';
/*
 * Open Workbench · 发布命令行（维护者用，零依赖）
 *
 *   node scripts/release.js prepare <patch|minor|major|x.y.z> [--notes 一句话] [--dry-run]
 *       递增 package.json 版本，并在 CHANGELOG.md 顶部插入结构化条目（发布概览 / 用户可见更新 / 开发者与治理更新）
 *
 *   node scripts/release.js build --version 2.1.0 --base-url https://github.com/<org>/<repo>/releases/download/v2.1.0
 *       [--artifacts full,site,skill,bridge] [--channel stable|beta] [--notes 文案] [--key <私钥>]
 *       [--platform-artifact darwin-aarch64=dist/xxx.tar.gz ...] [--desktop] [--out dist]
 *       从 git HEAD 产出多端产物（只含已跟踪文件），生成 checksums.txt 与 update-manifest.json，可选 ed25519 签名
 *
 *   node scripts/release.js verify --dir dist [--version 2.1.0] [--pubkey <公钥PEM>] [--require-platforms darwin-aarch64,...]
 *       发布前门禁：清单可解析、目标版本存在、各产物 sha256/size 一致、签名可验、平台条目齐全
 *
 *   node scripts/release.js notes --version 2.1.0 [--format markdown|body|json]
 *       从 CHANGELOG 抽取发布正文（CI 用它生成 Release Notes）
 *
 *   node scripts/release.js keygen [--out ~/keys/open-workbench-update.pem]
 *
 * 约定（与 scripts/lib/update 一致）：清单版本 key/顺序一旦发布不要改；canonicalBytes 为去掉 signature 后 JSON 字节。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const updater = require('./lib/update');
const release = require('./lib/release');

const ROOT = path.join(__dirname, '..');

function argv() { return process.argv.slice(2); }
function arg(name, dflt) {
  const a = argv();
  const i = a.indexOf('--' + name);
  if (i < 0) return dflt;
  const v = a[i + 1];
  return v && !v.startsWith('--') ? v : true;
}
function allArgs(name) {
  const a = argv();
  const out = [];
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== '--' + name) continue;
    const v = a[i + 1];
    if (v && !v.startsWith('--')) out.push(v);
  }
  return out;
}
function flag(name) { return argv().includes('--' + name); }
/* 位置参数：跳过 --name value 与裸 --flag */
function positionals() {
  const a = argv();
  const out = [];
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith('--')) {
      const v = a[i + 1];
      if (v && !v.startsWith('--')) i++;
      continue;
    }
    out.push(a[i]);
  }
  return out;
}
function fail(msg) { console.error('[release] ' + msg); process.exit(1); }
function say(msg) { console.log('[release] ' + msg); }

function git(args, opts) {
  const r = spawnSync('git', args, Object.assign({ cwd: ROOT, encoding: 'utf8' }, opts || {}));
  if (r.status !== 0) fail('git ' + args.join(' ') + ' 失败：' + (r.stderr || r.error || '').trim());
  return r.stdout;
}

function keygen() {
  const out = String(arg('out', path.join(ROOT, 'open-workbench-update.pem')));
  if (fs.existsSync(out)) fail('私钥已存在，拒绝覆盖：' + out);
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const priv = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const pub = publicKey.export({ type: 'spki', format: 'pem' });
  fs.mkdirSync(path.dirname(out), { recursive: true, mode: 0o700 });
  fs.writeFileSync(out, priv, { mode: 0o600 });
  say('私钥已写入 ' + out + '（0600，切勿入库/同步）');
  say('把下面整段公钥 PEM 写进用户 ~/.open-workbench/update.json 的 "publicKey"（JSON 字符串需转义换行）：');
  console.log(pub.trim());
}

/* ---------------- prepare ---------------- */
function prepare() {
  const type = positionals()[1] || '';
  if (!type) fail('用法：release.js prepare <patch|minor|major|x.y.z>');
  const root = String(arg('root', ROOT));
  const dryRun = flag('dry-run');
  const pkgFile = path.join(root, 'package.json');
  let pkg;
  try { pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8')); } catch (e) { fail('读取 package.json 失败：' + pkgFile); }
  let next;
  try { next = release.bumpVersion(pkg.version, type); } catch (e) { fail(e.message); }

  const dateArg = arg('date', '');
  const date = typeof dateArg === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateArg) ? dateArg : new Date().toISOString().slice(0, 10);
  const summary = typeof arg('notes', '') === 'string' ? arg('notes', '') : '';

  const clFile = path.join(root, release.CHANGELOG);
  const before = fs.existsSync(clFile) ? fs.readFileSync(clFile, 'utf8') : '';
  const after = release.ensureChangelogEntry(before, next, date, summary);

  if (dryRun) {
    say('[dry-run] ' + pkg.version + ' → ' + next + '（CHANGELOG ' + (after === before ? '已有条目，跳过' : '新增条目') + '）');
    return;
  }
  fs.writeFileSync(pkgFile, JSON.stringify(Object.assign({}, pkg, { version: next }), null, 2) + '\n');
  const deskFile = path.join(root, 'desktop', 'package.json');
  let deskNote = '';
  if (fs.existsSync(deskFile)) {
    try {
      const desk = JSON.parse(fs.readFileSync(deskFile, 'utf8'));
      fs.writeFileSync(deskFile, JSON.stringify(Object.assign({}, desk, { version: next }), null, 2) + '\n');
      deskNote = ' 与 desktop/package.json';
    } catch (e) {
      /* 桌面端清单损坏不应阻断发版；构建时会再校验版本一致 */
    }
  }
  if (after !== before) fs.writeFileSync(clFile, after.replace(/\s*$/, '\n'));
  say('版本 ' + pkg.version + ' → ' + next);
  say('已更新 package.json' + deskNote + (after !== before ? ' 与 ' + release.CHANGELOG : '（CHANGELOG 已有该版本条目）'));
  say('下一步：补全 CHANGELOG 三段内容 → 提交 → 打 tag v' + next + '（CI 自动构建多端产物、校验清单并发布）');
}

/* ---------------- build ---------------- */
function headPackage() {
  let raw;
  try { raw = git(['show', 'HEAD:package.json']); } catch (e) { fail('无法读取 HEAD:package.json'); }
  try { return JSON.parse(raw); } catch (e) { fail('HEAD:package.json 不是合法 JSON'); }
}

function build() {
  const version = String(arg('version', '') || '').trim();
  const channel = String(arg('channel', 'stable')).trim();
  let notes = String(arg('notes', '') || '');
  const baseUrl = String(arg('base-url', '') || '').replace(/\/+$/, '');
  const outDir = path.resolve(String(arg('out', path.join(ROOT, 'dist'))));
  const keyFile = arg('key', process.env.OW_UPDATE_KEY || '');
  const minHost = Number(arg('min-host', updater.HOST_PROTOCOL));
  const kindsArg = String(arg('artifacts', release.DEFAULT_KINDS.join(',')));
  const kinds = kindsArg.split(',').map(s => s.trim()).filter(Boolean);

  if (!version) fail('缺少 --version');
  if (!updater.parseVersion(version)) fail('版本号需形如 2.1.0 或 2.1.0-beta.1：' + version);
  if (!baseUrl) fail('缺少 --base-url（发布包所在目录的 https 地址）');

  const pkg = headPackage();
  if (pkg.version !== version) {
    fail('版本不一致：HEAD 的 package.json 为 ' + pkg.version + '，--version 为 ' + version + '（先提交版本号再发版）');
  }
  if (!notes) {
    let changelog = '';
    try { changelog = fs.readFileSync(path.join(ROOT, release.CHANGELOG), 'utf8'); } catch (e) { /* 允许无 CHANGELOG */ }
    const first = (release.notesFor(changelog, version).body || '')
      .split('\n').map(s => s.trim()).find(s => s.startsWith('- '));
    notes = first ? first.slice(2).trim() : '';
  }

  const artifacts = release.buildArtifacts({ root: ROOT, version, outDir, kinds });
  for (const a of artifacts) say(a.kind + ' → ' + a.name + '（' + a.size + ' 字节，sha256 ' + a.sha256.slice(0, 12) + '…）');

  const platformFiles = release.readPlatformArtifacts(allArgs('platform-artifact'));
  const entry = release.buildEntry({ version, baseUrl, channel, notes, artifacts, platforms: platformFiles, minHost, desktop: !!arg('desktop', false) });

  const manifestFile = path.join(outDir, 'update-manifest.json');
  let previous = { schemaVersion: 1, channel, releasedAt: '', versions: [] };
  if (fs.existsSync(manifestFile)) {
    try { previous = JSON.parse(fs.readFileSync(manifestFile, 'utf8')); }
    catch (e) { fail('已有清单不是合法 JSON：' + manifestFile); }
  }
  const manifest = release.signManifest(release.mergeManifest(previous, entry, channel), keyFile ? String(keyFile) : '');

  const checked = updater.parseManifest(manifest);
  if (!checked.ok) fail('清单校验失败：' + checked.errors.join('；'));

  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
  release.writeChecksums(outDir, artifacts.concat(Object.keys(platformFiles).map(k => Object.assign({ file: platformFiles[k].file }, platformFiles[k]))));

  say('清单：' + manifestFile + '（' + manifest.versions.length + ' 个版本，' + artifacts.length + ' 个端产物' +
    (Object.keys(platformFiles).length ? '，' + Object.keys(platformFiles).length + ' 个平台包' : '') + '）');
  if (keyFile) say('已签名（ed25519）');
  say('下一步：上传 dist/ 全部文件到同一发布目录，再把 update-manifest.json 地址写入用户 update.json 的 manifestUrl');
}

/* ---------------- verify ---------------- */
function verify() {
  const dir = String(arg('dir', path.join(ROOT, 'dist')));
  const version = String(arg('version', '') || '').trim();
  const pubkey = arg('pubkey', '');
  const required = String(arg('require-platforms', '')).split(',').map(s => s.trim()).filter(Boolean);
  const r = release.verifyDist({
    dir,
    version: version || undefined,
    publicKey: typeof pubkey === 'string' ? pubkey : '',
    requirePlatforms: required
  });
  for (const c of r.checked) say('✓ ' + c.label + ' · ' + c.name + (c.size ? '（' + c.size + ' 字节）' : ''));
  if (!r.ok) {
    for (const e of r.errors) console.error('[release] ✗ ' + e);
    process.exit(1);
  }
  say('校验通过：' + r.checked.length + ' 项（版本 ' + (r.entry && r.entry.version) + '）');
}

/* ---------------- notes ---------------- */
function notes() {
  const version = String(arg('version', '') || '').trim();
  if (!version) fail('缺少 --version');
  const format = String(arg('format', 'markdown'));
  const file = path.join(ROOT, release.CHANGELOG);
  const n = release.notesFor(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '', version);
  if (!n.ok) fail(n.error);
  if (format === 'json') return console.log(JSON.stringify(n, null, 2));
  if (format === 'body') return console.log(n.body);
  console.log('## Open Workbench v' + version + '\n\n发布日期：`' + n.date + '`\n\n' + n.body);
}

function main() {
  const cmd = argv()[0];
  if (cmd === 'keygen') return keygen();
  if (cmd === 'prepare') return prepare();
  if (cmd === 'build') return build();
  if (cmd === 'verify') return verify();
  if (cmd === 'notes') return notes();
  console.log([
    '用法：',
    '  node scripts/release.js prepare <patch|minor|major|x.y.z> [--notes 一句话] [--dry-run]',
    '  node scripts/release.js build --version <x.y.z> --base-url <https://发布目录>',
    '       [--artifacts full,site,skill,bridge] [--channel stable|beta] [--notes 文案]',
    '       [--platform-artifact <平台键>=<文件>] [--min-host 2] [--desktop] [--key <私钥>] [--out dist]',
    '  node scripts/release.js verify --dir dist [--version <x.y.z>] [--pubkey <公钥PEM>] [--require-platforms <键,...>]',
    '  node scripts/release.js notes --version <x.y.z> [--format markdown|body|json]',
    '  node scripts/release.js keygen [--out <私钥路径>]',
    '',
    '多端产物：full（自托管/升级）· site（静态站）· skill（Agent Skill）· bridge（无界面自动化）。',
    '--desktop 会在清单中写入各平台桌面安装包的固定下载地址（由 CI 上传到同一 Release）。',
    '打包只取 git HEAD 的已跟踪文件，个人数据与凭据不会进入产物。',
    '产物：<out>/open-workbench-<kind>-<version>.tar.gz、checksums.txt、update-manifest.json'
  ].join('\n'));
}

main();
