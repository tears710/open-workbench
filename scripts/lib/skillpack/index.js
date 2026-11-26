'use strict';
/*
 * Open Workbench · Skill 分发（零依赖）
 *
 * 把工作台自带的 skill/ 安装到 Agent 的技能目录，并记录版本与内容指纹，支持 status / install / update / uninstall：
 *   - 目录形态与 Qoder 用户技能一致：<dest>/<skill-name>/SKILL.md（dest 默认 ~/.qoder/skills）；
 *   - 元数据 .open-workbench.json 记录 name / version / source / installedAt / digest，digest 不含该文件；
 *   - 覆盖前先比对 digest：被用户改过的技能默认拒绝覆盖，需显式 force；
 *   - 卸载只挪到 <dest>/.open-workbench-trash/<name>-<ts>，可人工还原，不做不可逆删除。
 *
 * 红线：只写显式传入的 dest；不读凭据、不执行技能内脚本、不改 Agent 的启用配置。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const updater = require('../update');
const { parseFrontmatter } = require('../skills');

const META = '.open-workbench.json';
const META_VERSION = 1;
const TRASH_DIR = '.open-workbench-trash';
const STAGE_PREFIX = '.ow-stage-';
const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const IGNORE = new Set([META, '.DS_Store', '.git', 'node_modules', TRASH_DIR]);
function skipName(name) { return IGNORE.has(name) || String(name).indexOf(STAGE_PREFIX) === 0; }

function expand(p) {
  const s = String(p || '');
  if (s === '~') return os.homedir();
  if (s.indexOf('~/') === 0 || s.indexOf('~\\') === 0) return path.join(os.homedir(), s.slice(2));
  return path.resolve(s);
}
function defaultDest() {
  /* OW_SKILL_DEST 供桥测试与（非 Qoder 运行时的）自定义技能目录使用 */
  const env = String(process.env.OW_SKILL_DEST || '').trim();
  return env ? expand(env) : path.join(os.homedir(), '.qoder', 'skills');
}

/* ---------------- 源技能 ---------------- */
function inspectSource(dir) {
  const root = expand(dir);
  const file = path.join(root, 'SKILL.md');
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { throw new Error('不是 Skills 目录（缺 SKILL.md）：' + root); }
  const fm = parseFrontmatter(text);
  if (!fm.ok) throw new Error('SKILL.md frontmatter 非法：' + fm.note);
  const name = String(fm.fields.name || '');
  if (!NAME_RE.test(name)) throw new Error('技能名不合法（需小写字母/数字/.-_）：' + name);
  return { dir: root, name, description: fm.fields.description || '' };
}

/* 从 skill 产物 tar.gz 解出技能目录；返回 { dir, cleanup }，调用方负责清理临时目录 */
function unpackSource(file) {
  const src = expand(file);
  if (!fs.existsSync(src)) throw new Error('文件不存在：' + src);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-skill-'));
  const cleanup = () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* 忽略 */ } };
  const r = spawnSync('tar', ['-xzf', src, '-C', tmp], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  if (r.status !== 0) { cleanup(); throw new Error('解包失败：' + String(r.stderr || '').trim()); }
  const found = findSkillRoot(tmp, 0);
  if (!found) { cleanup(); throw new Error('产物内没有 SKILL.md：' + path.basename(src)); }
  return { dir: found, cleanup };
}
function findSkillRoot(dir, depth) {
  if (depth > 4) return null;
  if (fs.existsSync(path.join(dir, 'SKILL.md'))) return dir;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return null; }
  for (const e of entries) {
    if (!e.isDirectory() || skipName(e.name)) continue;
    const hit = findSkillRoot(path.join(dir, e.name), depth + 1);
    if (hit) return hit;
  }
  return null;
}

/* ---------------- 内容指纹 ---------------- */
function listFiles(dir) {
  const out = [];
  (function walk(d) {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const e of entries) {
      if (skipName(e.name) || e.name[0] === '.' && e.name !== '.gitignore') continue;
      const fp = path.join(d, e.name);
      if (e.isDirectory()) { walk(fp); continue; }
      if (!e.isFile()) continue;
      out.push({ rel: path.relative(dir, fp).split(path.sep).join('/'), file: fp, size: fs.statSync(fp).size });
    }
  })(dir);
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}
function digestOf(files) {
  const h = crypto.createHash('sha256');
  for (const f of files) {
    h.update(f.rel + '\0' + f.size + '\0');
    h.update(fs.readFileSync(f.file));
    h.update('\0');
  }
  return h.digest('hex');
}
function treeDigest(dir) { return digestOf(listFiles(dir)); }

/* ---------------- 元数据与状态 ---------------- */
function readMeta(dir) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, META), 'utf8'));
    return m && m.name && m.version ? m : null;
  } catch (e) { return null; }
}
function writeMeta(dir, meta) {
  fs.writeFileSync(path.join(dir, META), JSON.stringify(meta, null, 2) + '\n', { mode: 0o600 });
}
function status(options) {
  const o = options || {};
  const dest = expand(o.dest || defaultDest());
  const current = o.version || '';
  const installed = [];
  if (fs.existsSync(dest)) {
    for (const e of fs.readdirSync(dest, { withFileTypes: true })) {
      if (!e.isDirectory() || skipName(e.name)) continue;
      const dir = path.join(dest, e.name);
      const meta = readMeta(dir);
      if (!meta) continue;
      const modified = treeDigest(dir) !== meta.digest;
      installed.push({
        name: meta.name,
        dir,
        version: meta.version,
        installedAt: meta.installedAt || '',
        source: meta.source || '',
        modified,
        outdated: !!(current && updater.compareVersion(current, meta.version) > 0)
      });
    }
  }
  installed.sort((a, b) => a.name.localeCompare(b.name));
  return { ok: true, dest, version: current, installed, summary: { total: installed.length, outdated: installed.filter(s => s.outdated).length, modified: installed.filter(s => s.modified).length } };
}

/* ---------------- 安装 / 更新 / 卸载 ---------------- */
function copyTree(src, dst) {
  fs.cpSync(src, dst, {
    recursive: true,
    force: true,
    filter: s => {
      const base = path.basename(s);
      if (skipName(base)) return false;
      return !(base[0] === '.' && base !== '.gitignore');
    }
  });
}

/*
 * 安装或更新一个技能。返回 { ok, action, target, version, reason }：
 *   created / updated / unchanged / blocked（未 force 且目标已存在、被修改或非本工具管理）。
 * dryRun 只计算动作，不落盘。
 */
function install(options) {
  const o = options || {};
  const src = inspectSource(o.source || path.join(__dirname, '..', '..', '..', 'skill'));
  const dest = expand(o.dest || defaultDest());
  const version = String(o.version || '0.0.0');
  if (!updater.parseVersion(version)) throw new Error('版本号非法：' + version);
  const target = path.join(dest, src.name);
  const exists = fs.existsSync(target);
  let action = exists ? 'updated' : 'created';
  let reason = '';

  if (exists) {
    const meta = readMeta(target);
    if (!meta) {
      if (!o.force) return { ok: false, action: 'blocked', target, version, reason: '目标目录已存在且不是本工具安装（加 --force 覆盖）：' + target };
    } else {
      const modified = treeDigest(target) !== meta.digest;
      if (modified && !o.force) return { ok: false, action: 'blocked', target, version, reason: '安装后内容被修改过，拒绝覆盖（加 --force 覆盖）：' + target };
      if (!modified && meta.version === version) return { ok: true, action: 'unchanged', target, version, reason: '已是最新版本' };
      /* 仓库版本可能落后于已装版本（如从发布包装的），默认不做静默降级 */
      const installed = updater.parseVersion(meta.version);
      if (!o.force && installed && updater.compareVersion(meta.version, version) > 0) {
        return { ok: false, action: 'blocked', target, version, reason: '已安装版本 ' + meta.version + ' 高于目标版本 ' + version + '，拒绝降级（加 --force 覆盖）' };
      }
    }
  }
  if (o.dryRun) return { ok: true, action, target, version, reason: '[dry-run] 未写入' };

  fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
  const stage = path.join(dest, STAGE_PREFIX + process.pid + '-' + Date.now().toString(36));
  let digest = '';
  try {
    copyTree(src.dir, stage);
    digest = treeDigest(stage);
    writeMeta(stage, { schemaVersion: META_VERSION, name: src.name, version, source: src.dir, installedAt: new Date().toISOString(), digest });
  } catch (e) {
    try { fs.rmSync(stage, { recursive: true, force: true }); } catch (e2) { /* 忽略 */ }
    throw new Error('安装失败：' + String(e.message || e));
  }

  let backup = null;
  if (exists) {
    backup = target + '.ow-old-' + Date.now().toString(36);
    fs.renameSync(target, backup);
  }
  try {
    fs.renameSync(stage, target);
  } catch (e) {
    if (backup) { try { fs.renameSync(backup, target); } catch (e2) { /* 还原失败时保留 backup */ } }
    try { fs.rmSync(stage, { recursive: true, force: true }); } catch (e3) { /* 忽略 */ }
    throw new Error('安装失败：' + String(e.message || e));
  }
  if (backup) { try { fs.rmSync(backup, { recursive: true, force: true }); } catch (e) { /* 忽略 */ } }
  return { ok: true, action, target, version, digest, reason: action === 'created' ? '已安装' : '已更新' };
}

/* 卸载 = 挪进回收目录，保留可还原路径；非本工具管理的目录拒绝 */
function uninstall(options) {
  const o = options || {};
  const dest = expand(o.dest || defaultDest());
  const name = String(o.name || 'open-workbench');
  if (!NAME_RE.test(name)) throw new Error('技能名不合法：' + name);
  const target = path.join(dest, name);
  if (!fs.existsSync(target)) return { ok: false, action: 'missing', target, reason: '未安装：' + target };
  const meta = readMeta(target);
  if (!meta) return { ok: false, action: 'blocked', target, reason: '不是本工具安装的技能，拒绝卸载：' + target };
  if (o.dryRun) return { ok: true, action: 'uninstalled', target, reason: '[dry-run] 未移动' };
  const trash = path.join(dest, TRASH_DIR);
  fs.mkdirSync(trash, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-') + '-' + process.pid;
  let moved = path.join(trash, name + '-' + stamp);
  for (let i = 1; fs.existsSync(moved); i++) moved = path.join(trash, name + '-' + stamp + '-' + i);
  fs.renameSync(target, moved);
  return { ok: true, action: 'uninstalled', target, moved, reason: '已移入回收目录，可人工还原：' + moved };
}

module.exports = {
  META, META_VERSION, TRASH_DIR, NAME_RE,
  expand, defaultDest, inspectSource, unpackSource, listFiles, treeDigest, readMeta,
  status, install, uninstall
};
