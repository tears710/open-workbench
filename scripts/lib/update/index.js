'use strict';
/*
 * Open Workbench · 平台内自动升级核心（零依赖）
 *
 * 通道：GitHub Releases 静态包（可换任意 HTTPS 静态地址）。约定：
 *   update-manifest.json  { schemaVersion, channel, releasedAt, versions: [{ version, url, sha256, size, minHost, notes }] }
 *   发布包                open-workbench-<version>.tar.gz（仓库根内容；不应包含 data/ 真实数据）
 *
 * 安全：
 *   - manifest / 包地址仅接受 https（回环 http 供本地测试）；
 *   - 包必须匹配 manifest 的 sha256 与 size；
 *   - 若配置了 ed25519 公钥，则 manifest 必须携带 signature（对原始字节签名）；
 *   - 应用前备份当前代码树；应用失败自动回滚；data/ 真实数据永不参与备份与覆盖。
 *
 * 边界：
 *   - 只替换代码文件，不删除新版本中已移除的旧文件（保守策略，避免误删用户资产）；
 *   - 重启依赖 service.restart；未装常驻服务时返回提示，不强行结束进程。
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');
const config = require('../config');
const platform = require('../platform');

const SCHEMA_VERSION = 1;
const HOST_PROTOCOL = 2;
const MAX_MANIFEST_BYTES = 1024 * 1024;
const MAX_PACKAGE_BYTES = 200 * 1024 * 1024;

/* 平台键沿用 Tauri latest.json 口径，便于同一套清单服务桌面端与 CLI */
const PLATFORM_KEYS = ['darwin-aarch64', 'darwin-x86_64', 'linux-x86_64', 'linux-aarch64', 'windows-x86_64', 'windows-aarch64'];
const PLATFORM_MAP = {
  'darwin-arm64': 'darwin-aarch64',
  'darwin-x64': 'darwin-x86_64',
  'linux-x64': 'linux-x86_64',
  'linux-arm64': 'linux-aarch64',
  'win32-x64': 'windows-x86_64',
  'win32-arm64': 'windows-aarch64'
};
const ARTIFACT_KIND_RE = /^[a-z][a-z0-9-]{0,31}$/;

function platformKeyOf(plat, arch) {
  const p = plat || process.platform;
  const a = arch || process.arch;
  return PLATFORM_MAP[p + '-' + a] || null;
}

function home() { return config.paths().home; }
function configFile() { return path.join(home(), 'update.json'); }
function updatesDir() { return path.join(home(), 'updates'); }
function stateFile() { return path.join(updatesDir(), 'state.json'); }

function readConfig() {
  const cfg = { schemaVersion: SCHEMA_VERSION, manifestUrl: '', channel: 'stable', autoCheck: false, publicKey: '' };
  try { Object.assign(cfg, JSON.parse(fs.readFileSync(configFile(), 'utf8')) || {}); } catch (e) { /* 缺省 */ }
  if (process.env.OW_UPDATE_MANIFEST) cfg.manifestUrl = process.env.OW_UPDATE_MANIFEST;
  if (process.env.OW_UPDATE_CHANNEL) cfg.channel = process.env.OW_UPDATE_CHANNEL;
  return cfg;
}
function readState() {
  try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch (e) { return null; }
}
function writeState(state) {
  fs.mkdirSync(updatesDir(), { recursive: true, mode: 0o700 });
  const tmp = stateFile() + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, stateFile());
}
function readPackage(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); } catch (e) { return null; }
}

/* ---------------- 版本 ---------------- */
function parseVersion(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(v || '').trim());
  if (!m) return null;
  return { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] ? m[4].split('.') : [] };
}
function compareVersion(a, b) {
  const pa = parseVersion(a), pb = parseVersion(b);
  if (!pa || !pb) throw new Error('非法版本号：' + (!pa ? a : b));
  for (const k of ['major', 'minor', 'patch']) {
    if (pa[k] !== pb[k]) return pa[k] > pb[k] ? 1 : -1;
  }
  /* 预发布 < 正式版；同级预发布逐段比较（数字按数值，其余按字典序） */
  if (!pa.pre.length && !pb.pre.length) return 0;
  if (!pa.pre.length) return 1;
  if (!pb.pre.length) return -1;
  const n = Math.max(pa.pre.length, pb.pre.length);
  for (let i = 0; i < n; i++) {
    const x = pa.pre[i], y = pb.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    if (nx && ny && +x !== +y) return +x > +y ? 1 : -1;
    if (nx !== ny) return nx ? -1 : 1;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}
function isNewer(candidate, current) { return compareVersion(candidate, current) > 0; }

/* ---------------- Manifest ---------------- */
function parseManifest(raw) {
  const errors = [];
  let m;
  try { m = typeof raw === 'string' ? JSON.parse(raw) : raw; }
  catch (e) { return { ok: false, errors: ['manifest 不是合法 JSON：' + e.message] }; }
  if (!m || typeof m !== 'object') return { ok: false, errors: ['manifest 必须是对象'] };
  if (m.schemaVersion !== SCHEMA_VERSION) errors.push('schemaVersion 必须为 ' + SCHEMA_VERSION);
  if (m.channel != null && typeof m.channel !== 'string') errors.push('channel 必须是字符串');
  if (!Array.isArray(m.versions) || !m.versions.length) errors.push('versions 必须是非空数组');
  const seen = new Set();
  (Array.isArray(m.versions) ? m.versions : []).forEach((v, i) => {
    const at = 'versions[' + i + ']';
    if (!v || typeof v !== 'object') return errors.push(at + ' 必须是对象');
    if (!parseVersion(v.version)) errors.push(at + '.version 非法：' + v.version);
    else if (seen.has(v.version)) errors.push(at + '.version 重复：' + v.version);
    else seen.add(v.version);
    if (!/^[0-9a-f]{64}$/i.test(String(v.sha256 || ''))) errors.push(at + '.sha256 必须是 64 位十六进制');
    if (!urlAllowed(v.url)) errors.push(at + '.url 必须是 https（或回环 http）：' + v.url);
    if (v.size != null && (!Number.isInteger(v.size) || v.size <= 0)) errors.push(at + '.size 必须是正整数');
    if (v.minHost != null && (!Number.isInteger(v.minHost) || v.minHost < 1)) errors.push(at + '.minHost 必须是正整数');
    if (v.channel != null && typeof v.channel !== 'string') errors.push(at + '.channel 必须是字符串');
    validateArtifacts(v, at, errors);
    validatePlatforms(v, at, errors);
  });
  return { ok: errors.length === 0, errors, manifest: m };
}
/* 多端产物（可选）：同一版本除升级包外的分发物，kind 唯一 */
function validateArtifacts(v, at, errors) {
  if (v.artifacts == null) return;
  if (!Array.isArray(v.artifacts) || !v.artifacts.length) return errors.push(at + '.artifacts 必须是非空数组');
  const kinds = new Set();
  v.artifacts.forEach((a, j) => {
    const p = at + '.artifacts[' + j + ']';
    if (!a || typeof a !== 'object') return errors.push(p + ' 必须是对象');
    if (!ARTIFACT_KIND_RE.test(String(a.kind || ''))) errors.push(p + '.kind 非法：' + a.kind);
    else if (kinds.has(a.kind)) errors.push(p + '.kind 重复：' + a.kind);
    else kinds.add(a.kind);
    if (!/^[0-9a-f]{64}$/i.test(String(a.sha256 || ''))) errors.push(p + '.sha256 必须是 64 位十六进制');
    if (!urlAllowed(a.url)) errors.push(p + '.url 必须是 https（或回环 http）：' + a.url);
    if (a.size != null && (!Number.isInteger(a.size) || a.size <= 0)) errors.push(p + '.size 必须是正整数');
  });
}
/* 平台条目（可选）：按 os-arch 覆盖升级包，键沿用 Tauri 口径 */
function validatePlatforms(v, at, errors) {
  if (v.platforms == null) return;
  if (!v.platforms || typeof v.platforms !== 'object' || Array.isArray(v.platforms)) return errors.push(at + '.platforms 必须是对象');
  for (const key of Object.keys(v.platforms)) {
    const p = at + '.platforms.' + key;
    if (PLATFORM_KEYS.indexOf(key) < 0) errors.push(p + ' 不是已知平台键（可选 ' + PLATFORM_KEYS.join('/') + '）');
    const item = v.platforms[key];
    if (!item || typeof item !== 'object') { errors.push(p + ' 必须是对象'); continue; }
    if (!/^[0-9a-f]{64}$/i.test(String(item.sha256 || ''))) errors.push(p + '.sha256 必须是 64 位十六进制');
    if (!urlAllowed(item.url)) errors.push(p + '.url 必须是 https（或回环 http）：' + item.url);
    if (item.size != null && (!Number.isInteger(item.size) || item.size <= 0)) errors.push(p + '.size 必须是正整数');
  }
}
/* 升级包选择：平台条目 > full 端产物 > 版本通用 url（旧客户端仍走最后一条） */
function packageFor(entry, key) {
  if (!entry) return null;
  const p = entry.platforms && key ? entry.platforms[key] : null;
  if (p && p.url) return { url: p.url, sha256: p.sha256, size: p.size, source: 'platform', platform: key };
  const full = (Array.isArray(entry.artifacts) ? entry.artifacts : []).find(a => a && a.kind === 'full');
  if (full && full.url) return { url: full.url, sha256: full.sha256, size: full.size, source: 'artifact', platform: key || null };
  return { url: entry.url, sha256: entry.sha256, size: entry.size, source: 'entry', platform: key || null };
}
function urlAllowed(u) {
  try {
    const x = new URL(String(u || ''));
    if (x.protocol === 'https:') return true;
    const h = x.hostname;
    return x.protocol === 'http:' && (h === '127.0.0.1' || h === 'localhost' || h === '::1');
  } catch (e) { return false; }
}
function selectVersion(manifest, opts) {
  const o = opts || {};
  const channel = o.channel || manifest.channel || 'stable';
  const current = o.current || '0.0.0';
  const hostProtocol = Number.isInteger(o.hostProtocol) ? o.hostProtocol : HOST_PROTOCOL;
  const candidates = (manifest.versions || [])
    .filter(v => (v.channel || manifest.channel || 'stable') === channel)
    .filter(v => (v.minHost || 1) <= hostProtocol)
    .filter(v => isNewer(v.version, current))
    .sort((a, b) => -compareVersion(a.version, b.version));
  return candidates[0] || null;
}
function verifySignature(rawBytes, signatureB64, publicKeyPem) {
  try {
    const key = crypto.createPublicKey(publicKeyPem);
    return crypto.verify(null, rawBytes, key, Buffer.from(String(signatureB64 || ''), 'base64'));
  } catch (e) { return false; }
}
/* 签名对象是去掉 signature 字段后的规范 JSON 字节（发布脚本与校验端共用同一口径） */
function canonicalBytes(manifest) {
  const copy = Object.assign({}, manifest);
  delete copy.signature;
  return Buffer.from(JSON.stringify(copy), 'utf8');
}

/* ---------------- 网络 ---------------- */
function openUrl(url, opts) {
  const o = opts || {};
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { return reject(new Error('非法地址：' + url)); }
    if (!urlAllowed(url)) return reject(new Error('只允许 https（回环 http）：' + url));
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.get(u, { timeout: o.timeoutMs || 15000, headers: { 'user-agent': 'open-workbench-updater' } }, res => {
      if ([301, 302, 303, 307, 308].indexOf(res.statusCode) >= 0 && res.headers.location && (o.redirects || 0) < 5) {
        res.resume();
        const next = new URL(res.headers.location, u).toString();
        return openUrl(next, Object.assign({}, o, { redirects: (o.redirects || 0) + 1 })).then(resolve, reject);
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode + '：' + url)); }
      resolve(res);
    });
    req.on('timeout', () => req.destroy(new Error('请求超时：' + url)));
    req.on('error', reject);
  });
}
async function fetchManifestBytes(url, opts) {
  const o = opts || {};
  const res = await openUrl(url, o);
  const limit = o.maxBytes || MAX_MANIFEST_BYTES;
  const chunks = [];
  let total = 0;
  await new Promise((resolve, reject) => {
    res.on('data', d => {
      total += d.length;
      if (total > limit) { res.destroy(new Error('manifest 超过大小上限')); return; }
      chunks.push(d);
    });
    res.on('end', resolve);
    res.on('error', reject);
  });
  return Buffer.concat(chunks);
}
async function fetchManifest(url, opts) {
  const o = opts || {};
  const raw = await fetchManifestBytes(url, o);
  const parsed = parseManifest(raw.toString('utf8'));
  if (!parsed.ok) return Object.assign(parsed, { raw });
  const cfg = readConfig();
  const publicKey = o.publicKey || cfg.publicKey;
  if (publicKey) {
    if (!parsed.manifest.signature) return { ok: false, errors: ['已配置公钥但 manifest 缺少 signature'], raw };
    if (!verifySignature(canonicalBytes(parsed.manifest), parsed.manifest.signature, publicKey)) return { ok: false, errors: ['manifest 签名校验失败'], raw };
  }
  return Object.assign(parsed, { raw });
}
async function download(url, dest, opts) {
  const o = opts || {};
  const res = await openUrl(url, Object.assign({ timeoutMs: 120000 }, o));
  const limit = o.maxBytes || MAX_PACKAGE_BYTES;
  fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
  const part = dest + '.part';
  const hash = crypto.createHash('sha256');
  let total = 0;
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(part, { mode: 0o600 });
    res.on('data', d => {
      total += d.length;
      if (total > limit) { res.destroy(new Error('升级包超过大小上限')); return; }
      hash.update(d);
      out.write(d);
    });
    res.on('end', () => out.end());
    res.on('error', reject);
    out.on('error', reject);
    out.on('finish', resolve);
  });
  const sum = hash.digest('hex');
  if (o.sha256 && sum.toLowerCase() !== String(o.sha256).toLowerCase()) {
    try { fs.rmSync(part, { force: true }); } catch (e) { /* 忽略 */ }
    throw new Error('sha256 不匹配：期望 ' + o.sha256 + '，实际 ' + sum);
  }
  if (o.size && total !== o.size) {
    try { fs.rmSync(part, { force: true }); } catch (e) { /* 忽略 */ }
    throw new Error('包大小不匹配：期望 ' + o.size + '，实际 ' + total);
  }
  fs.renameSync(part, dest);
  return { file: dest, bytes: total, sha256: sum };
}

/* ---------------- 文件 ---------------- */
function extractPackage(pkg, dest) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
    /* macOS 与 Windows 10+ 均自带 bsdtar；不引入第三方依赖 */
    const kid = spawn('tar', ['-xzf', pkg, '-C', dest], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let err = '';
    kid.stderr.on('data', d => { err += d; });
    kid.on('error', e => reject(new Error('解包失败（缺少 tar）：' + e.message)));
    kid.on('close', code => code === 0 ? resolve(dest) : reject(new Error('解包失败：' + (err.trim() || ('退出码 ' + code)))));
  });
}
/* 发布包既可能是仓库根内容，也可能套一层目录；统一收敛到含 package.json 的根 */
function packageRoot(dir) {
  if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
  const entries = fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.name !== '__MACOSX');
  if (entries.length === 1 && entries[0].isDirectory()) {
    const inner = path.join(dir, entries[0].name);
    if (fs.existsSync(path.join(inner, 'package.json'))) return inner;
  }
  return dir;
}
const BLOCK_TOP = new Set(['.git', 'node_modules', '.deploy-backup', '.backup', '.qoder', '.qoder-plugin', '.taste-skill', '.archify', 'vibe_images', 'prototype-html', 'updates', '.DS_Store']);
function copyAllowed(srcRoot, src) {
  const rel = path.relative(srcRoot, src);
  if (!rel) return true;
  const parts = rel.split(path.sep);
  if (BLOCK_TOP.has(parts[0])) return false;
  if (parts[0] === 'data') {
    if (parts.length === 1) return true;              /* 目录本身可进入 */
    return /\.example$/.test(rel);                    /* 只带模板，不带真实数据 */
  }
  return true;
}
function copyTree(src, dst, opts) {
  const o = opts || {};
  fs.mkdirSync(dst, { recursive: true, mode: 0o700 });
  fs.cpSync(src, dst, {
    recursive: true,
    force: true,
    errorOnExist: false,
    filter: (s) => copyAllowed(src, s)
  });
  return dst;
}
function sha256File(fp) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(fp).on('data', d => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

/* ---------------- 流程 ---------------- */
async function check(opts) {
  const o = opts || {};
  const cfg = readConfig();
  const manifestUrl = o.manifestUrl || cfg.manifestUrl;
  const current = (readPackage(o.root || config.ROOT) || {}).version || '0.0.0';
  if (!manifestUrl) {
    return { ok: false, current, note: '未配置升级清单地址（~/.open-workbench/update.json 的 manifestUrl，或 OW_UPDATE_MANIFEST）' };
  }
  const fetched = await fetchManifest(manifestUrl, { publicKey: o.publicKey || cfg.publicKey });
  if (!fetched.ok) return { ok: false, current, errors: fetched.errors, note: 'manifest 校验失败' };
  const channel = o.channel || cfg.channel || 'stable';
  const entry = selectVersion(fetched.manifest, { current, channel, hostProtocol: HOST_PROTOCOL });
  const platform = platformKeyOf();
  return {
    ok: true,
    current,
    channel,
    platform,
    latest: entry ? entry.version : current,
    available: !!entry,
    entry: entry || null,
    package: entry ? packageFor(entry, platform) : null,
    releasedAt: fetched.manifest.releasedAt || null,
    checkedAt: new Date().toISOString()
  };
}
async function stage(entry, opts) {
  const o = opts || {};
  if (!entry || !entry.version) throw new Error('缺少版本条目');
  const base = o.dir || path.join(updatesDir(), entry.version + '-' + Date.now().toString(36));
  const pkg = path.join(base, 'package.tar.gz');
  const staging = path.join(base, 'staging');
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  const picked = packageFor(entry, o.platform || platformKeyOf());
  const got = await download(picked.url, pkg, { sha256: picked.sha256, size: picked.size });
  await extractPackage(pkg, staging);
  const root = packageRoot(staging);
  const pkgInfo = readPackage(root);
  if (!pkgInfo) throw new Error('升级包缺少 package.json');
  if (pkgInfo.name !== 'open-workbench') throw new Error('升级包不是 open-workbench：' + pkgInfo.name);
  if (pkgInfo.version !== entry.version) throw new Error('包内版本 ' + pkgInfo.version + ' 与清单 ' + entry.version + ' 不一致');
  return { dir: base, package: pkg, staging: root, sha256: got.sha256, bytes: got.bytes };
}
async function apply(opts) {
  const o = opts || {};
  const root = o.root || config.ROOT;
  if (!o.staging) throw new Error('缺少 staging 目录（先 stage）');
  const oldPkg = readPackage(root);
  if (!oldPkg || oldPkg.name !== 'open-workbench') throw new Error('目标目录不是 open-workbench：' + root);
  const newPkg = readPackage(o.staging);
  if (!newPkg) throw new Error('staging 缺少 package.json');
  if (newPkg.name !== 'open-workbench') throw new Error('staging 不是 open-workbench：' + newPkg.name);
  if (!o.version && !newPkg.version) throw new Error('缺少目标版本');
  if (o.version && newPkg.version && o.version !== newPkg.version) throw new Error('目标版本 ' + o.version + ' 与 staging 版本 ' + newPkg.version + ' 不一致');
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const backup = path.join(updatesDir(), 'backup-' + oldPkg.version + '-' + ts);
  copyTree(root, backup);
  const state = {
    status: 'applying',
    from: oldPkg.version,
    to: o.version || newPkg.version,
    backup,
    staging: o.staging,
    at: new Date().toISOString()
  };
  writeState(state);
  try {
    copyTree(o.staging, root);
  } catch (e) {
    try { copyTree(backup, root); state.status = 'rolled-back'; state.error = String(e.message || e); } catch (e2) { state.status = 'broken'; state.error = String(e.message || e) + '；回滚失败：' + String(e2.message || e2); }
    writeState(state);
    throw new Error(state.status === 'broken' ? state.error : '升级失败，已自动回滚：' + String(e.message || e));
  }
  Object.assign(state, { status: o.skipRestart ? 'applied' : 'applied', appliedAt: new Date().toISOString() });
  let restarted = null;
  if (o.restart) {
    const service = require('../service');
    restarted = await service.restart('bridge');
    state.restart = restarted;
  }
  writeState(state);
  return state;
}
async function rollback(opts) {
  const o = opts || {};
  const state = readState();
  if (!state || !state.backup) throw new Error('没有可用的升级备份（先执行一次 apply）');
  if (!fs.existsSync(state.backup)) throw new Error('备份目录不存在：' + state.backup);
  const root = o.root || config.ROOT;
  copyTree(state.backup, root);
  const next = Object.assign({}, state, { status: 'rolled-back-manual', rolledBackAt: new Date().toISOString() });
  let restarted = null;
  if (o.restart) { restarted = await require('../service').restart('bridge'); next.restart = restarted; }
  writeState(next);
  return next;
}

module.exports = {
  HOST_PROTOCOL, PLATFORM_KEYS,
  configFile, updatesDir, stateFile, readConfig, readState, readPackage,
  parseVersion, compareVersion, isNewer, platformKeyOf, packageFor,
  parseManifest, selectVersion, verifySignature, canonicalBytes,
  fetchManifest, download, sha256File,
  stage, apply, rollback, check,
  /* 测试与运维用 */
  _copyTree: copyTree, _packageRoot: packageRoot, _urlAllowed: urlAllowed
};
