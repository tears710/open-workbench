'use strict';
/*
 * Open Workbench · 通用发布能力（维护者用，零依赖）
 *
 * 三件事，供 scripts/release.js 与 CI 共用：
 *   1. 版本：semver 递增 + 单一版本载体（package.json）+ 结构化 CHANGELOG 条目；
 *   2. 产物：同一版本产出多端分发物（full / site / skill / bridge），全部来自 git HEAD，
 *      只含已跟踪文件，个人数据与凭据不会进入任何产物；
 *   3. 校验：清单合并、sha256/size 复核、可选 ed25519 签名、发布前门禁（verifyDist）。
 *
 * 约定与 scripts/lib/update 一致：清单 canonicalBytes 为去掉 signature 字段后的 JSON 字节。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const updater = require('../update');

const CHANGELOG = 'CHANGELOG.md';
const CHANGELOG_TITLE = [
  '# 更新日志',
  '',
  '记录 Open Workbench 的版本变更。新条目由 `npm run release:prepare -- <patch|minor|major|x.y.z>` 生成，',
  '每版固定三段：发布概览 / 用户可见更新 / 开发者与治理更新；发布正文由 `npm run release:notes` 从本文件抽取。',
  ''
].join('\n');

/* 多端产物：paths 为空表示整仓跟踪文件；prefix 决定包内顶层目录 */
const KINDS = {
  full: { label: '自托管与平台内升级', prefix: 'open-workbench/', paths: [] },
  site: { label: '静态站端', prefix: 'open-workbench-site/', paths: ['pages', 'assets', 'data'] },
  skill: { label: 'Agent Skill 端', prefix: 'open-workbench-skill/', paths: ['skill'] },
  bridge: { label: '无界面自动化端', prefix: 'open-workbench-bridge/', paths: ['scripts', 'tools', 'config', 'assets/models', 'bin', 'package.json'] }
};
const DEFAULT_KINDS = Object.keys(KINDS);
const KIND_RE = /^[a-z][a-z0-9-]{0,31}$/;

/* ---------------- 版本 ---------------- */
function semver(version) { return updater.parseVersion(version); }

function bumpVersion(current, releaseType) {
  const cur = semver(current);
  if (!cur) throw new Error('当前 package.json 版本不是 SemVer：' + current);
  if (releaseType === 'patch') return cur.major + '.' + cur.minor + '.' + (cur.patch + 1);
  if (releaseType === 'minor') return cur.major + '.' + (cur.minor + 1) + '.0';
  if (releaseType === 'major') return (cur.major + 1) + '.0.0';
  if (semver(releaseType)) {
    if (updater.compareVersion(releaseType, current) <= 0) {
      throw new Error('目标版本必须高于当前版本：' + current + ' → ' + releaseType);
    }
    return releaseType;
  }
  throw new Error('版本参数需为 patch|minor|major|x.y.z：' + releaseType);
}

/* ---------------- CHANGELOG ---------------- */
function readText(fp, dflt) {
  try { return fs.readFileSync(fp, 'utf8'); } catch (e) { return dflt == null ? '' : dflt; }
}

function changelogEntry(version, date, summary) {
  const lines = [
    '## [' + version + '] - ' + date,
    '',
    '### 发布概览',
    '',
    '- ' + (summary || '（一句话说明本版目标）'),
    '',
    '### 用户可见更新',
    '',
    '- ',
    '',
    '### 开发者与治理更新',
    '',
    '- ',
    ''
  ];
  return lines.join('\n');
}

/* 幂等：已有该版本标题则原样返回；否则插到第一条版本标题之前 */
function ensureChangelogEntry(text, version, date, summary) {
  const body = String(text || '').trim() ? String(text) : CHANGELOG_TITLE;
  if (new RegExp('^## \\[' + escapeRe(version) + '\\]', 'm').test(body)) return body;
  const entry = changelogEntry(version, date, summary);
  const first = body.search(/^## \[/m);
  if (first < 0) return body.replace(/\s*$/, '\n\n') + entry + '\n';
  return body.slice(0, first) + entry + '\n' + body.slice(first);
}

function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/* 发布正文：抽取指定版本的 CHANGELOG 段（不含标题行），并带出标题里的日期 */
function notesFor(text, version) {
  const src = String(text || '');
  const lines = src.split(/\r?\n/);
  const head = new RegExp('^## \\[' + escapeRe(version) + '\\]\\s*-\\s*(\\S+)');
  let start = -1;
  let date = '';
  for (let i = 0; i < lines.length; i++) {
    const m = head.exec(lines[i]);
    if (m) { start = i + 1; date = m[1]; break; }
  }
  if (start < 0) return { ok: false, error: 'CHANGELOG 缺少版本条目：' + version };
  let end = lines.length;
  for (let i = start; i < lines.length; i++) {
    if (/^## \[/.test(lines[i])) { end = i; break; }
  }
  const body = lines.slice(start, end).join('\n').trim();
  return { ok: true, version, date, body };
}

/* ---------------- 产物 ---------------- */
function artifactName(version, kind) {
  if (!KINDS[kind]) throw new Error('未知产物类型：' + kind);
  return kind === 'full' ? 'open-workbench-' + version + '.tar.gz' : 'open-workbench-' + kind + '-' + version + '.tar.gz';
}

/* 只保留 HEAD 里真实存在的路径：发行版可裁剪目录（如不做页面时可删 pages/），打包不应因此失败 */
function existingPaths(root, paths) {
  if (!paths || !paths.length) return [];
  const r = spawnSync('git', ['ls-tree', '--name-only', 'HEAD', '--', ...paths], { cwd: root, encoding: 'utf8' });
  if (r.status !== 0) return paths.slice();
  return r.stdout.split('\n').map(s => s.trim()).filter(Boolean);
}

function gitArchive(root, out, prefix, paths) {
  const args = ['archive', '--format=tar.gz', '--prefix=' + prefix, '-o', out, 'HEAD'];
  if (paths && paths.length) args.push('--', ...paths);
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  if (r.status !== 0) {
    const err = String(r.stderr || (r.error && r.error.message) || '').trim();
    throw new Error('git archive 失败（' + paths.join(' ') + '）：' + err);
  }
}

function fileDigest(fp) {
  const buf = fs.readFileSync(fp);
  return { sha256: crypto.createHash('sha256').update(buf).digest('hex'), size: buf.length };
}

/* 从 git HEAD 产出一个端产物；返回清单可用的描述 */
function buildArtifact(options) {
  const o = options || {};
  const kind = o.kind;
  const spec = KINDS[kind];
  if (!spec) throw new Error('未知产物类型：' + kind);
  const root = o.root || path.join(__dirname, '..', '..', '..');
  const version = o.version;
  if (!semver(version)) throw new Error('非法版本号：' + version);
  const outDir = o.outDir || path.join(root, 'dist');
  fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const name = artifactName(version, kind);
  const file = path.join(outDir, name);
  const tmp = file + '.part';
  const paths = existingPaths(root, spec.paths);
  if (spec.paths.length && !paths.length) throw new Error('产物 ' + kind + ' 的路径在 HEAD 中都不存在：' + spec.paths.join(','));
  gitArchive(root, tmp, spec.prefix, paths);
  const digest = fileDigest(tmp);
  fs.renameSync(tmp, file);
  return { kind, label: spec.label, name, file, scope: spec.paths.length ? spec.paths : ['*'], sha256: digest.sha256, size: digest.size };
}

function buildArtifacts(options) {
  const o = options || {};
  const kinds = o.kinds && o.kinds.length ? o.kinds : DEFAULT_KINDS;
  for (const kind of kinds) if (!KINDS[kind]) throw new Error('未知产物类型：' + kind);
  if (kinds.indexOf('full') < 0) throw new Error('产物集合必须包含 full（平台内升级依赖它）');
  return kinds.map(kind => buildArtifact(Object.assign({}, o, { kind })));
}

/* 每平台独立安装包（当前纯 JS 产物通用；为将来二进制留出通道） */
function readPlatformArtifacts(specs) {
  const out = {};
  for (const spec of specs || []) {
    const i = spec.indexOf('=');
    if (i <= 0) throw new Error('--platform-artifact 需形如 <platform-key>=<文件>：' + spec);
    const key = spec.slice(0, i);
    const file = path.resolve(spec.slice(i + 1));
    if (updater.PLATFORM_KEYS.indexOf(key) < 0) throw new Error('未知平台键：' + key + '（可选 ' + updater.PLATFORM_KEYS.join('/') + '）');
    if (!fs.existsSync(file)) throw new Error('平台包不存在：' + file);
    const d = fileDigest(file);
    out[key] = { file, name: path.basename(file), sha256: d.sha256, size: d.size };
  }
  return out;
}

/* ---------------- 清单 ---------------- */
/* 桌面安装包的下载地址由固定命名推导（electron-builder artifactName），
 * 与 web 升级页面共用；文件本身由 CI 各平台任务上传到同一 Release。 */
const DESKTOP_TARGETS = [
  { platform: 'macOS', arch: 'arm64', file: 'open-workbench-desktop-{v}-mac-arm64.dmg' },
  { platform: 'macOS', arch: 'arm64', file: 'open-workbench-desktop-{v}-mac-arm64.zip' },
  { platform: 'macOS', arch: 'x64', file: 'open-workbench-desktop-{v}-mac-x64.dmg' },
  { platform: 'macOS', arch: 'x64', file: 'open-workbench-desktop-{v}-mac-x64.zip' },
  { platform: 'Windows', arch: 'x64', file: 'open-workbench-desktop-{v}-win-x64.exe' },
  { platform: 'Windows', arch: 'x64', file: 'open-workbench-desktop-{v}-win-x64-portable.exe' },
  { platform: 'Linux', arch: 'x64', file: 'open-workbench-desktop-{v}-linux-x86_64.AppImage' },
  { platform: 'Linux', arch: 'x64', file: 'open-workbench-desktop-{v}-linux-amd64.deb' }
];

function desktopDownloads(version, baseUrl) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  return DESKTOP_TARGETS.map(t => {
    const name = t.file.replace('{v}', version);
    return { platform: t.platform, arch: t.arch, name, url: base + '/' + name };
  });
}

function buildEntry(options) {
  const o = options || {};
  const artifacts = o.artifacts || [];
  const full = artifacts.find(a => a.kind === 'full');
  if (!full) throw new Error('缺少 full 产物，无法生成升级清单');
  const baseUrl = String(o.baseUrl || '').replace(/\/+$/, '');
  if (!baseUrl) throw new Error('缺少 baseUrl（发布目录的 https 地址）');
  const entry = {
    version: o.version,
    url: baseUrl + '/' + full.name,
    sha256: full.sha256,
    size: full.size,
    minHost: Number.isInteger(o.minHost) && o.minHost > 0 ? o.minHost : updater.HOST_PROTOCOL,
    channel: o.channel || 'stable'
  };
  if (o.notes) entry.notes = o.notes;
  if (artifacts.length > 1) {
    entry.artifacts = artifacts.map(a => ({ kind: a.kind, url: baseUrl + '/' + a.name, sha256: a.sha256, size: a.size }));
  }
  if (o.desktop) entry.desktop = desktopDownloads(o.version, baseUrl);
  const platforms = o.platforms || {};
  const keys = Object.keys(platforms);
  if (keys.length) {
    entry.platforms = {};
    for (const key of keys) {
      const p = platforms[key];
      entry.platforms[key] = { url: baseUrl + '/' + p.name, sha256: p.sha256, size: p.size };
    }
  }
  return entry;
}

function mergeManifest(manifest, entry, channel) {
  const next = manifest && typeof manifest === 'object' ? manifest : { schemaVersion: 1, channel: channel || 'stable', releasedAt: '', versions: [] };
  next.schemaVersion = 1;
  next.channel = next.channel || channel || 'stable';
  next.releasedAt = new Date().toISOString();
  next.versions = (Array.isArray(next.versions) ? next.versions : []).filter(v => v && v.version !== entry.version);
  next.versions.push(entry);
  next.versions.sort((a, b) => -updater.compareVersion(a.version, b.version));
  delete next.signature;
  return next;
}

function signManifest(manifest, keyFile) {
  if (!keyFile) return manifest;
  const pem = readText(String(keyFile));
  if (!pem) throw new Error('读取私钥失败：' + keyFile);
  manifest.signature = crypto.sign(null, updater.canonicalBytes(manifest), crypto.createPrivateKey(pem)).toString('base64');
  return manifest;
}

function writeChecksums(dir, files) {
  const lines = files.map(f => f.sha256 + '  ' + path.basename(f.file)).sort();
  fs.writeFileSync(path.join(dir, 'checksums.txt'), lines.join('\n') + '\n');
  return path.join(dir, 'checksums.txt');
}

/* ---------------- 发布前门禁 ---------------- */
const ALL_PLATFORM_KEYS = ['darwin-aarch64', 'darwin-x86_64', 'linux-x86_64', 'linux-aarch64', 'windows-x86_64', 'windows-aarch64'];

/*
 * 复核一个发布目录：清单可解析、目标版本存在、full/各端产物在目录内且 sha256+size 一致、
 * 可选签名可验、可选平台条目齐全。返回 { ok, errors, entry, checked }。
 * 这是 CI 在「发布草稿」与「正式可见」之间那道门禁，本地也可用来检查 dist/。
 */
function verifyDist(options) {
  const o = options || {};
  const dir = path.resolve(o.dir || 'dist');
  const errors = [];
  const checked = [];
  const manifestFile = path.join(dir, 'update-manifest.json');
  if (!fs.existsSync(manifestFile)) {
    return { ok: false, errors: ['缺少 ' + manifestFile], checked, entry: null };
  }
  const parsed = updater.parseManifest(readText(manifestFile));
  if (!parsed.ok) return { ok: false, errors: parsed.errors, checked, entry: null };
  const manifest = parsed.manifest;
  const entry = (manifest.versions || []).find(v => v.version === o.version) || (o.version ? null : manifest.versions[0]);
  if (!entry) return { ok: false, errors: ['清单缺少版本条目：' + o.version], checked, entry: null };

  const seen = new Set();
  function checkOne(label, ref) {
    const name = path.basename(String(ref.url || ''));
    if (!name) return errors.push(label + ' 缺少 url');
    if (seen.has(name)) return;
    seen.add(name);
    const fp = path.join(dir, name);
    if (!fs.existsSync(fp)) return errors.push(label + ' 文件缺失：' + name);
    const d = fileDigest(fp);
    if (ref.sha256 && d.sha256 !== String(ref.sha256).toLowerCase()) errors.push(label + ' sha256 不匹配：' + name);
    if (ref.size && d.size !== ref.size) errors.push(label + ' size 不匹配：' + name);
    checked.push({ label, name, sha256: d.sha256, size: d.size });
  }

  checkOne('full', entry);
  for (const a of entry.artifacts || []) checkOne('artifact:' + a.kind, a);
  for (const key of Object.keys(entry.platforms || {})) checkOne('platform:' + key, entry.platforms[key]);

  const required = o.requirePlatforms || [];
  for (const key of required) {
    if (!entry.platforms || !entry.platforms[key]) errors.push('清单缺少平台条目：' + key);
  }
  if (o.publicKey) {
    if (!manifest.signature) errors.push('清单缺少签名（已提供公钥）');
    else if (!updater.verifySignature(updater.canonicalBytes(manifest), manifest.signature, readText(o.publicKey))) {
      errors.push('清单签名校验失败');
    } else checked.push({ label: 'signature', name: manifestFile });
  }
  return { ok: errors.length === 0, errors, entry, checked, manifest };
}

module.exports = {
  CHANGELOG, CHANGELOG_TITLE, KINDS, DEFAULT_KINDS, ALL_PLATFORM_KEYS,
  bumpVersion, changelogEntry, ensureChangelogEntry, notesFor,
  artifactName, buildArtifact, buildArtifacts, readPlatformArtifacts,
  buildEntry, mergeManifest, signManifest, writeChecksums, desktopDownloads,
  verifyDist, fileDigest, KIND_RE
};
