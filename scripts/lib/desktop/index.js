'use strict';
/*
 * Open Workbench · 桌面端打包支撑（零依赖）
 *
 * 安装包只携带代码模板与静态资源：
 *   - 文件清单来自 git（已跟踪 + 未忽略的新文件），个人快照（data/ 非 example）、
 *     本机配置（tools/*.json）、备份、截图、工作区、密钥一律排除；
 *   - payload 落到仓库内 .desktop-payload/，由 electron-builder 作为 extraResources 打进安装包；
 *   - 版本以仓库根 package.json 为准，desktop/package.json 必须同步。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const PAYLOAD_DIR = '.desktop-payload';
const EXCLUDE_TOP = new Set([
  '.git', '.github', 'desktop', 'dist', 'test', 'node_modules', 'shots', 'workspace',
  'vibe_images', '.qoder', '.qoder-plugin', '.archify', '.taste-skill', '.deploy-backup',
  '.backup', 'prototype-html', PAYLOAD_DIR
]);
const SECRET_RE = /(^|\/)\.env(\.|$)|\.pem$|(^|\/)\.DS_Store$|\.log$/;

function git(root, args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error('git ' + args.join(' ') + ' 失败：' + String(r.stderr || r.error || '').trim());
  return r.stdout;
}

/* 仓库内市场包：有 dist[] 时只分发清单与其声明的文件（schema 2 分发口径）；无 dist 按原样 */
const PACK_DIR_RE = /^plugins\/([a-z][a-z0-9-]{1,31})\/(.+)$/;
const PACK_MANIFEST_CACHE = new Map();
function packManifest(root, id) {
  const file = path.join(root, 'plugins', id, 'plugin.json');
  let mtime = 0;
  try { mtime = fs.statSync(file).mtimeMs; } catch (e) { return null; }
  const hit = PACK_MANIFEST_CACHE.get(id);
  if (hit && hit.mtime === mtime) return hit.manifest;
  let manifest = null;
  try { manifest = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { manifest = null; }
  PACK_MANIFEST_CACHE.set(id, { mtime, manifest });
  return manifest;
}
function globHit(pattern, rel) {
  const re = String(pattern).replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .split('**').join('\u0000').split('*').join('[^/]*').split('\u0000').join('.*');
  return new RegExp('^' + re + '$').test(rel);
}
function packDistAllows(root, rel) {
  const m = PACK_DIR_RE.exec(rel);
  if (!m) return true;
  const manifest = packManifest(root, m[1]);
  if (!manifest || !Array.isArray(manifest.dist)) return true;
  const inner = m[2];
  if (inner === 'plugin.json') return true;
  const pages = (manifest.pages || []).map(p => String(p.entry || ('pages/' + p.file)));
  const data = (manifest.data || []).map(d => String(d.file));
  if (pages.indexOf(inner) >= 0 || data.indexOf(inner) >= 0) return true;
  return manifest.dist.some(p => globHit(p, inner));
}

function wanted(rel, root) {
  const parts = rel.split('/');
  if (EXCLUDE_TOP.has(parts[0])) return false;
  if (SECRET_RE.test(rel)) return false;
  if (parts[0] === 'data') return /\.example$/.test(rel);
  if (parts[0] === 'tools' && parts.length === 2 && /\.json$/.test(rel)) {
    return /\.example$/.test(rel) || rel === 'tools/aitable_business_schema.json';
  }
  if (root && parts[0] === 'plugins') return packDistAllows(root, rel);
  return true;
}

/* 工作区安全文件清单：已跟踪 + 未忽略的新文件，再按分发白名单过滤 */
function listPayloadFiles(root) {
  const raw = git(root, ['ls-files', '-z', '-co', '--exclude-standard']);
  return raw.split('\0').filter(Boolean).filter(rel => wanted(rel, root)).sort();
}

function readVersion(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version || ''; } catch (e) { return ''; }
}

function buildPayload(root, dest) {
  const version = readVersion(root);
  const files = listPayloadFiles(root);
  if (!files.length) throw new Error('payload 文件清单为空');
  if (files.indexOf('package.json') < 0) throw new Error('payload 缺少 package.json');
  const target = path.resolve(dest || path.join(root, PAYLOAD_DIR));
  fs.rmSync(target, { recursive: true, force: true });
  let bytes = 0;
  for (const rel of files) {
    const src = path.join(root, rel);
    if (!fs.existsSync(src)) continue; /* 索引里残留的已删除文件（重命名未暂存）：payload 按工作区现况取 */
    const dst = path.join(target, rel);
    const st = fs.statSync(src);
    if (!st.isFile()) continue;
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    fs.chmodSync(dst, st.mode & 0o777);
    bytes += st.size;
  }
  return { ok: true, dest: target, version, files: files.length, bytes };
}

function desktopVersion(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, 'desktop', 'package.json'), 'utf8')).version || ''; } catch (e) { return ''; }
}

function checkVersion(root) {
  const rootVer = readVersion(root);
  const deskVer = desktopVersion(root);
  if (!rootVer) throw new Error('无法读取根 package.json 版本');
  if (!deskVer) throw new Error('无法读取 desktop/package.json 版本');
  if (rootVer !== deskVer) throw new Error('desktop/package.json 版本 ' + deskVer + ' 与仓库版本 ' + rootVer + ' 不一致');
  return rootVer;
}

function sha256(fp) {
  return crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex');
}

function checksumName(platform, arch) {
  return 'desktop-checksums-' + platform + '-' + arch + '.txt';
}

function writeChecksums(dir, name) {
  const file = name || 'desktop-checksums.txt';
  const names = fs.readdirSync(dir)
    .filter(n => !/\.(ya?ml|json|blockmap)$/.test(n) && !/^desktop-checksums-.*\.txt$/.test(n) && n !== file && !/^builder-/.test(n))
    .filter(n => fs.statSync(path.join(dir, n)).isFile())
    .sort();
  const lines = names.map(n => sha256(path.join(dir, n)) + '  ' + n);
  fs.writeFileSync(path.join(dir, file), lines.join('\n') + '\n');
  return names;
}

function verify(dir, name) {
  const file = path.join(dir, name || 'desktop-checksums.txt');
  if (!fs.existsSync(file)) throw new Error('缺少校验清单：' + file);
  const errors = [];
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  for (const line of lines) {
    const m = /^([0-9a-f]{64})\s{2}(.+)$/.exec(line);
    if (!m) { errors.push('非法校验行：' + line); continue; }
    const fp = path.join(dir, m[2]);
    if (!fs.existsSync(fp)) { errors.push('缺少产物：' + m[2]); continue; }
    if (sha256(fp) !== m[1]) errors.push('sha256 不匹配：' + m[2]);
  }
  if (!lines.length) errors.push('checksums.txt 为空');
  return { ok: errors.length === 0, errors, files: lines.length };
}

/* 签名 / 公证只按环境变量启用，缺失即保持当前「未签名」行为。
 * macOS 公证还需 Developer ID 证书（CSC_LINK 或 CSC_NAME）；Windows 走 electron-builder 的 CSC_LINK。 */
const NOTARY_VARS = ['APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID'];

function signingPlan(platform, env) {
  const e = env || {};
  if (platform === 'mac') {
    const missing = NOTARY_VARS.filter(k => !e[k]);
    if (!missing.length && (e.CSC_LINK || e.CSC_NAME)) {
      return { args: ['--config.mac.notarize=true', '--config.mac.hardenedRuntime=true'], note: 'Apple 公证已启用' };
    }
    const why = missing.length ? '缺 ' + missing.join(' / ') : '缺 Developer ID 证书（CSC_LINK / CSC_NAME）';
    return { args: [], note: '未公证：' + why };
  }
  if (platform === 'win') {
    return { args: [], note: e.CSC_LINK ? 'Windows 代码签名已启用（CSC_LINK）' : '未签名：缺 CSC_LINK' };
  }
  return { args: [], note: '不适用：' + platform };
}

module.exports = {
  PAYLOAD_DIR, EXCLUDE_TOP, wanted, listPayloadFiles, buildPayload,
  readVersion, desktopVersion, checkVersion, sha256, checksumName, writeChecksums, verify,
  NOTARY_VARS, signingPlan
};
