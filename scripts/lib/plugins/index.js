'use strict';
/*
 * Open Workbench · 插件包（页面扩展）
 *
 * 目录约定：
 *   <仓库>/plugins/<id>/plugin.json     编辑态 / 市场目录源
 *   <OW_HOME>/plugins/<id>/             安装态（含 .open-workbench.json 指纹）
 *   <OW_HOME>/plugins/state.json        启停状态（0600）
 *   <OW_HOME>/plugins/.trash/           卸载回收站
 *
 * 插件只声明「页面 + 产品域」，页面 HTML/资源随包走；能力依赖只引用 core 已有 cap id，
 * 不执行插件代码、不注册桥路由（v1 边界）。页面以根路径 /<id>.html 托管，避免相对链接失效。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');
const updater = require('../update');
const statics = require('../statics');

const META = '.open-workbench.json';
const SCHEMA = 1;
const TRASH = '.trash';
const ID_RE = /^[a-z][a-z0-9-]{1,31}$/;
const FILE_RE = /^[a-z0-9][a-z0-9_-]{0,63}\.html$/;
const CAP_RE = /^[a-z][A-Za-z0-9_-]{0,40}$/;
const DATA_NAME_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const DATA_EXT = new Set(['.json', '.js']);
const DATA_MAX = 1024 * 1024;
/* 数据面只服务这两种类型；不复用 statics.TYPES，避免把 .json 加进根静态白名单 */
const DATA_TYPE = { '.json': 'application/json; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
const SKIP = new Set([META, 'node_modules', '.git', TRASH, '.DS_Store']);

function homeOf(home) { return home || config.paths().home; }
function installedDir(home) { return path.join(homeOf(home), 'plugins'); }
function catalogDir(root) { return path.join(root || config.ROOT, 'plugins'); }
function stateFile(home) { return path.join(installedDir(home), 'state.json'); }
function packDir(home, id) { return path.join(installedDir(home), id); }

function readState(home) {
  try {
    const st = JSON.parse(fs.readFileSync(stateFile(home), 'utf8'));
    return { schema: SCHEMA, packs: (st && st.packs) || {} };
  } catch (e) { return { schema: SCHEMA, packs: {} }; }
}
function writeState(home, st) {
  const dir = installedDir(home);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const fp = stateFile(home), tmp = fp + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ schema: SCHEMA, packs: st.packs || {} }, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, fp);
}

function listFiles(dir) {
  const out = [];
  (function walk(d) {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const e of entries) {
      if (SKIP.has(e.name) || e.name[0] === '.') continue;
      const fp = path.join(d, e.name);
      if (e.isDirectory()) { walk(fp); continue; }
      if (e.isFile()) out.push({ rel: path.relative(dir, fp).split(path.sep).join('/'), file: fp, size: fs.statSync(fp).size });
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

/* ---------------- manifest 契约 ---------------- */
function validate(m) {
  const errs = [];
  if (!m || typeof m !== 'object' || Array.isArray(m)) return ['plugin.json 必须是对象'];
  if (m.schema !== SCHEMA) errs.push('schema 必须为 ' + SCHEMA);
  if (!ID_RE.test(String(m.id || ''))) errs.push('id 需小写字母开头、2–32 位字母数字或连字符');
  if (!String(m.name || '').trim() || String(m.name).length > 60) errs.push('name 需 1–60 字');
  if (!updater.parseVersion(String(m.version || ''))) errs.push('version 需语义化版本（如 1.0.0）');
  if (m.minCore != null && !updater.parseVersion(String(m.minCore))) errs.push('minCore 需语义化版本');
  if (m.description != null && String(m.description).length > 240) errs.push('description 不超过 240 字');
  if (m.publisher != null && String(m.publisher).length > 80) errs.push('publisher 不超过 80 字');

  const modules = Array.isArray(m.modules) ? m.modules : [];
  const modIds = new Set();
  if (m.modules != null && !Array.isArray(m.modules)) errs.push('modules 必须是数组');
  for (const mod of modules) {
    if (!mod || !ID_RE.test(String(mod.id || ''))) { errs.push('模块 id 非法'); continue; }
    if (modIds.has(mod.id)) errs.push('模块 id 重复：' + mod.id);
    modIds.add(mod.id);
    if (!String(mod.t || '').trim() || String(mod.t).length > 20) errs.push('模块 ' + mod.id + ' 需要 1–20 字标题');
    if (!String(mod.ico || '').trim()) errs.push('模块 ' + mod.id + ' 缺图标');
    if (!String(mod.d || '').trim()) errs.push('模块 ' + mod.id + ' 缺说明');
  }

  const pages = Array.isArray(m.pages) ? m.pages : [];
  const pageIds = new Set();
  if (m.pages != null && !Array.isArray(m.pages)) errs.push('pages 必须是数组');
  if (pages.length > 20) errs.push('单包页面不超过 20 个');
  for (const p of pages) {
    if (!p || !ID_RE.test(String(p.id || ''))) { errs.push('页面 id 非法'); continue; }
    if (pageIds.has(p.id)) errs.push('页面 id 重复：' + p.id);
    pageIds.add(p.id);
    if (!FILE_RE.test(String(p.file || ''))) errs.push('页面 ' + p.id + ' 的 file 需为根级 <name>.html');
    if (!String(p.t || '').trim() || String(p.t).length > 30) errs.push('页面 ' + p.id + ' 需要 1–30 字标题');
    if (!String(p.ico || '').trim()) errs.push('页面 ' + p.id + ' 缺图标');
    if (!ID_RE.test(String(p.module || ''))) errs.push('页面 ' + p.id + ' 缺 module（产品域 id）');
    if (p.requires != null && (!Array.isArray(p.requires) || p.requires.some(x => !CAP_RE.test(String(x))))) {
      errs.push('页面 ' + p.id + ' 的 requires 需为能力 id 数组');
    }
    const entry = String(p.entry || ('pages/' + p.file));
    if (entry.indexOf('..') >= 0 || entry[0] === '/' || path.extname(entry) !== '.html') errs.push('页面 ' + p.id + ' 的 entry 非法');
  }

  /* 只读数据面（Extension API v1）：只暴露清单声明过的静态数据文件，未声明的包内文件一律不可达 */
  if (m.data != null && !Array.isArray(m.data)) errs.push('data 必须是数组');
  const dataNames = new Set();
  if (Array.isArray(m.data)) {
    if (m.data.length > 20) errs.push('单包数据集不超过 20 个');
    for (const d of m.data) {
      if (!d || !DATA_NAME_RE.test(String(d.name || ''))) { errs.push('数据集 name 需小写字母开头、1–32 位字母数字或下划线/连字符'); continue; }
      if (dataNames.has(d.name)) errs.push('数据集 name 重复：' + d.name);
      dataNames.add(d.name);
      const file = String(d.file || '');
      const ext = path.extname(file).toLowerCase();
      if (file.indexOf('..') >= 0 || file[0] === '/' || file.indexOf('data/') !== 0 || !DATA_EXT.has(ext)) {
        errs.push('数据集 ' + d.name + ' 的 file 需为 data/ 下的 .json 或 .js');
      }
    }
  }
  return errs;
}

function readManifest(dir) {
  let m;
  try { m = JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8')); }
  catch (e) { throw new Error('plugin.json 不可读：' + dir); }
  const errs = validate(m);
  if (errs.length) throw new Error(errs.join('；'));
  return m;
}

function inspect(dir) {
  const abs = path.resolve(dir);
  const manifest = readManifest(abs);
  const files = listFiles(abs);
  for (const p of manifest.pages || []) {
    const entry = path.join(abs, String(p.entry || ('pages/' + p.file)));
    if (entry.indexOf(abs + path.sep) !== 0) throw new Error('页面越界：' + p.file);
    if (!fs.existsSync(entry) || !fs.statSync(entry).isFile()) throw new Error('页面文件不存在：' + path.relative(abs, entry));
  }
  for (const d of manifest.data || []) {
    const fp = path.join(abs, String(d.file));
    if (fp.indexOf(abs + path.sep) !== 0) throw new Error('数据集越界：' + d.file);
    let st;
    try { st = fs.statSync(fp); } catch (e) { throw new Error('数据集文件不存在：' + d.file); }
    if (!st.isFile()) throw new Error('数据集不是文件：' + d.file);
    if (st.size > DATA_MAX) throw new Error('数据集超过 1MB：' + d.file);
  }
  return { dir: abs, manifest, digest: digestOf(files), files: files.length, size: files.reduce((n, f) => n + f.size, 0) };
}

function readMeta(dir) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, META), 'utf8'));
    return m && m.id && m.version ? m : null;
  } catch (e) { return null; }
}
function writeMeta(dir, meta) {
  fs.writeFileSync(path.join(dir, META), JSON.stringify(meta, null, 2) + '\n', { mode: 0o600 });
}

/* ---------------- 目录 / 安装态 ---------------- */
function catalogPacks(root) {
  const dir = catalogDir(root);
  const out = [];
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return out; }
  for (const e of entries) {
    if (!e.isDirectory() || e.name[0] === '.') continue;
    try {
      const it = inspect(path.join(dir, e.name));
      out.push({ manifest: it.manifest, dir: it.dir, source: 'catalog', digest: it.digest, size: it.size, files: it.files });
    } catch (err) {
      out.push({ manifest: { id: e.name, name: e.name, version: '0.0.0', pages: [] }, source: 'catalog', error: String(err.message || err) });
    }
  }
  return out.sort((a, b) => String(a.manifest.id).localeCompare(String(b.manifest.id)));
}

function installedPacks(home) {
  const dir = installedDir(home);
  const out = [];
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return out; }
  for (const e of entries) {
    if (!e.isDirectory() || e.name[0] === '.' || e.name === TRASH) continue;
    const d = path.join(dir, e.name);
    const meta = readMeta(d);
    if (!meta) continue;
    let manifest;
    try { manifest = readManifest(d); } catch (err) { continue; }
    out.push({ manifest, meta, dir: d, modified: treeDigest(d) !== meta.digest });
  }
  return out.sort((a, b) => a.manifest.id.localeCompare(b.manifest.id));
}

function list(options) {
  const o = options || {};
  const home = homeOf(o.home);
  const state = readState(home);
  const inst = installedPacks(home);
  const byId = {};
  for (const it of inst) byId[it.manifest.id] = it;
  const seen = new Set();
  const packs = catalogPacks(o.root).map(cat => {
    const id = cat.manifest.id, got = byId[id];
    seen.add(id);
    const enabled = !!(got && state.packs[id] && state.packs[id].enabled);
    return Object.assign({
      id, name: cat.manifest.name, version: cat.manifest.version, description: cat.manifest.description || '',
      publisher: cat.manifest.publisher || '', tags: cat.manifest.tags || [], minCore: cat.manifest.minCore || '',
      pages: cat.manifest.pages || [], modules: cat.manifest.modules || [], data: cat.manifest.data || [],
      installed: !!got, installedVersion: got ? got.meta.version : '', enabled,
      updateAvailable: !!(got && updater.compareVersion(cat.manifest.version, got.meta.version) > 0),
      modified: !!(got && got.modified), error: cat.error || ''
    });
  });
  for (const it of inst) {
    if (seen.has(it.manifest.id)) continue;
    packs.push({
      id: it.manifest.id, name: it.manifest.name, version: it.manifest.version, description: it.manifest.description || '',
      publisher: it.manifest.publisher || '', tags: it.manifest.tags || [], minCore: it.manifest.minCore || '',
      pages: it.manifest.pages || [], modules: it.manifest.modules || [], data: it.manifest.data || [],
      installed: true, installedVersion: it.meta.version, enabled: !!(state.packs[it.manifest.id] && state.packs[it.manifest.id].enabled),
      updateAvailable: false, modified: it.modified, error: '', orphan: true
    });
  }
  return {
    ok: true, dir: installedDir(home), catalog: catalogDir(o.root),
    summary: {
      total: packs.length,
      installed: packs.filter(p => p.installed).length,
      enabled: packs.filter(p => p.enabled).length,
      updates: packs.filter(p => p.updateAvailable).length,
      errors: packs.filter(p => p.error).length
    },
    packs
  };
}

function install(options) {
  const o = options || {};
  const home = homeOf(o.home);
  const id = String(o.id || '');
  if (!ID_RE.test(id)) throw new Error('插件 id 非法：' + id);
  const cat = catalogPacks(o.root).filter(p => p.manifest.id === id)[0];
  if (!cat) throw new Error('市场目录没有插件：' + id);
  if (cat.error) throw new Error(cat.error);

  const root = o.root || config.ROOT;
  const core = updater.readPackage(root);
  if (cat.manifest.minCore && core && updater.parseVersion(String(core.version || '')) && updater.compareVersion(cat.manifest.minCore, core.version) > 0) {
    return { ok: false, action: 'blocked', id, target: packDir(home, id), reason: '需要核心版本 ≥ ' + cat.manifest.minCore + '（当前 ' + core.version + '）' };
  }
  for (const p of cat.manifest.pages || []) {
    if (fs.existsSync(path.join(root, 'pages', p.file))) {
      throw new Error('页面 ' + p.file + ' 与主包页面重名，拒绝安装');
    }
  }

  const target = packDir(home, id);
  const exists = fs.existsSync(target);
  const before = exists ? readMeta(target) : null;
  let action = exists ? 'updated' : 'created';
  if (exists) {
    if (!before) return { ok: false, action: 'blocked', id, target, reason: '目标目录不是本工具安装的插件，拒绝覆盖：' + target };
    if (treeDigest(target) !== before.digest && !o.force) {
      return { ok: false, action: 'blocked', id, target, reason: '安装后文件被修改过，拒绝覆盖（确认后加 force）：' + target };
    }
    if (!o.force && before.version === cat.manifest.version && before.digest === cat.digest) {
      return { ok: true, action: 'unchanged', id, target, version: before.version, reason: '已是最新版本' };
    }
    if (!o.force && updater.compareVersion(before.version, cat.manifest.version) > 0) {
      return { ok: false, action: 'blocked', id, target, reason: '已安装版本 ' + before.version + ' 高于市场版本 ' + cat.manifest.version };
    }
  }
  if (o.dryRun) return { ok: true, action, id, target, version: cat.manifest.version, reason: '[dry-run] 未写入' };

  const dir = installedDir(home);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stage = path.join(dir, '.stage-' + process.pid + '-' + Date.now().toString(36));
  try {
    fs.cpSync(cat.dir || path.join(catalogDir(o.root), id), stage, {
      recursive: true, force: true,
      filter: s => s.split(path.sep).every(seg => !SKIP.has(seg) && !(seg[0] === '.' && seg !== '.gitignore'))
    });
    const digest = treeDigest(stage);
    writeMeta(stage, {
      schemaVersion: SCHEMA, id, version: cat.manifest.version,
      source: 'catalog', installedAt: new Date().toISOString(), digest
    });
  } catch (e) {
    try { fs.rmSync(stage, { recursive: true, force: true }); } catch (e2) { /* 忽略 */ }
    throw new Error('安装失败：' + String(e.message || e));
  }

  let backup = null;
  if (exists) {
    const trash = path.join(dir, TRASH);
    fs.mkdirSync(trash, { recursive: true, mode: 0o700 });
    backup = path.join(trash, id + '-' + new Date().toISOString().replace(/[:.]/g, '-'));
    fs.renameSync(target, backup);
  }
  try {
    fs.renameSync(stage, target);
  } catch (e) {
    if (backup) { try { fs.renameSync(backup, target); } catch (e2) { /* 保留备份 */ } }
    try { fs.rmSync(stage, { recursive: true, force: true }); } catch (e3) { /* 忽略 */ }
    throw new Error('安装失败：' + String(e.message || e));
  }

  const state = readState(home);
  if (!state.packs[id]) state.packs[id] = { enabled: true };
  state.packs[id].version = cat.manifest.version;
  state.packs[id].installedAt = new Date().toISOString();
  writeState(home, state);
  return { ok: true, action, id, target, version: cat.manifest.version, reason: action === 'created' ? '已安装' : '已更新' };
}

function toggle(options) {
  const o = options || {};
  const home = homeOf(o.home);
  const id = String(o.id || '');
  if (!ID_RE.test(id)) throw new Error('插件 id 非法：' + id);
  if (!fs.existsSync(packDir(home, id))) throw new Error('插件未安装：' + id);
  const state = readState(home);
  const enabled = !!o.enabled;
  state.packs[id] = Object.assign({}, state.packs[id] || {}, { enabled });
  writeState(home, state);
  return { ok: true, id, enabled };
}

function uninstall(options) {
  const o = options || {};
  const home = homeOf(o.home);
  const id = String(o.id || '');
  if (!ID_RE.test(id)) throw new Error('插件 id 非法：' + id);
  const target = packDir(home, id);
  if (!fs.existsSync(target)) return { ok: false, action: 'missing', id, reason: '未安装：' + id };
  if (!readMeta(target)) return { ok: false, action: 'blocked', id, reason: '不是本工具安装的插件，拒绝卸载' };
  const trash = path.join(installedDir(home), TRASH);
  fs.mkdirSync(trash, { recursive: true, mode: 0o700 });
  const moved = path.join(trash, id + '-' + new Date().toISOString().replace(/[:.]/g, '-'));
  fs.renameSync(target, moved);
  const state = readState(home);
  delete state.packs[id];
  writeState(home, state);
  return { ok: true, action: 'uninstalled', id, moved, reason: '已移入回收目录，可人工还原' };
}

/* ---------------- 运行时视图 ---------------- */
function activePacks(options) {
  const o = options || {};
  const home = homeOf(o.home);
  const state = readState(home);
  return installedPacks(home).filter(it => state.packs[it.manifest.id] && state.packs[it.manifest.id].enabled);
}

function registry(options) {
  const packs = activePacks(options);
  const modules = [], pages = [], datasets = [];
  for (const it of packs) {
    const m = it.manifest;
    for (const mod of m.modules || []) modules.push(Object.assign({}, mod, { plugin: m.id }));
    for (const p of m.pages || []) {
      pages.push({
        id: p.id, file: p.file, t: p.t, ico: p.ico, grp: p.module,
        tab: p.tab !== false, plugin: m.id, requires: p.requires || []
      });
    }
    for (const d of m.data || []) datasets.push({ plugin: m.id, name: d.name, url: '/plugin-data/' + m.id + '/' + d.name });
  }
  return {
    generatedAt: new Date().toISOString(),
    packs: packs.map(it => ({ id: it.manifest.id, name: it.manifest.name, version: it.manifest.version })),
    modules, pages, datasets
  };
}

function visibility(reg, results) {
  const pages = {}, packs = {};
  for (const p of (reg && reg.pages) || []) {
    const req = p.requires || [];
    const depsOk = req.every(id => results && results[id] && results[id].state === 'ok');
    pages[p.id] = { id: p.id, visible: depsOk, mode: 'plugin', depsOk, caps: req, guide: null, pack: p.plugin };
    if (!packs[p.plugin]) packs[p.plugin] = { visible: true, pages: [] };
    packs[p.plugin].pages.push(p.id);
    if (!depsOk) packs[p.plugin].visible = false;
  }
  return { pages, packs };
}

/* ---------------- 静态托管 ---------------- */
function safeRel(rel) {
  const s = String(rel || '');
  if (!s || s.indexOf('\0') >= 0) return '';
  const parts = s.split('/');
  if (parts.some(x => x === '.' || x === '..' || x[0] === '.')) return '';
  return parts.join('/');
}

function resolvePage(rawUrl, options) {
  let p;
  try { p = decodeURIComponent(String(rawUrl || '').split('?')[0]); } catch (e) { return null; }
  const m = /^\/([a-z0-9][a-z0-9_-]{0,63}\.html)$/.exec(p);
  if (!m) return null;
  for (const it of activePacks(options)) {
    const page = (it.manifest.pages || []).filter(x => x.file === m[1])[0];
    if (!page) continue;
    const entry = path.resolve(it.dir, String(page.entry || ('pages/' + page.file)));
    if (entry.indexOf(it.dir + path.sep) !== 0) return null;
    try {
      const st = fs.statSync(entry);
      if (st.isFile()) return { ok: true, abs: entry, type: statics.TYPES['.html'], size: st.size, id: it.manifest.id, page: page.id };
    } catch (e) { return null; }
  }
  return null;
}

function resolveAsset(rawUrl, options) {
  let p;
  try { p = decodeURIComponent(String(rawUrl || '').split('?')[0]); } catch (e) { return { ok: false, code: 400, note: 'URL 编码非法' }; }
  const m = /^\/plugin-asset\/([a-z][a-z0-9-]{1,31})\/(.+)$/.exec(p);
  if (!m) return { ok: false, code: 404, note: '未找到' };
  const id = m[1], rel = safeRel(m[2]);
  if (!rel) return { ok: false, code: 403, note: '路径段非法' };
  const ext = path.extname(rel).toLowerCase();
  if (!statics.TYPES[ext]) return { ok: false, code: 403, note: '扩展名不在白名单：' + (ext || '（无）') };
  const it = activePacks(options).filter(x => x.manifest.id === id)[0];
  if (!it) return { ok: false, code: 404, note: '插件未安装或未启用：' + id };
  const abs = path.resolve(it.dir, rel);
  if (abs.indexOf(it.dir + path.sep) !== 0) return { ok: false, code: 403, note: '越界' };
  let real, st;
  try { real = fs.realpathSync(abs); st = fs.statSync(real); } catch (e) { return { ok: false, code: 404, note: '未找到' }; }
  const dirReal = fs.realpathSync(it.dir);
  if (real !== dirReal && real.indexOf(dirReal + path.sep) !== 0) return { ok: false, code: 403, note: '越界（软链）' };
  if (!st.isFile()) return { ok: false, code: 404, note: '未找到' };
  return { ok: true, abs: real, type: statics.TYPES[ext], size: st.size, id };
}

/* 只读数据面（v1）：URL 只按清单声明解析，未声明即 404 —— 包内其余文件不经此路可达 */
function resolveData(rawUrl, options) {
  let p;
  try { p = decodeURIComponent(String(rawUrl || '').split('?')[0]); } catch (e) { return { ok: false, code: 400, note: 'URL 编码非法' }; }
  const m = /^\/plugin-data\/([a-z][a-z0-9-]{1,31})\/([a-z][a-z0-9_-]{0,31})$/.exec(p);
  if (!m) return { ok: false, code: 404, note: '未找到' };
  const id = m[1], name = m[2];
  const it = activePacks(options).filter(x => x.manifest.id === id)[0];
  if (!it) return { ok: false, code: 404, note: '插件未安装或未启用：' + id };
  const d = (it.manifest.data || []).filter(x => x.name === name)[0];
  if (!d) return { ok: false, code: 404, note: '未声明的数据集：' + name };
  const abs = path.resolve(it.dir, String(d.file));
  if (abs.indexOf(it.dir + path.sep) !== 0) return { ok: false, code: 403, note: '越界' };
  let real, st;
  try { real = fs.realpathSync(abs); st = fs.statSync(real); } catch (e) { return { ok: false, code: 404, note: '未找到' }; }
  const dirReal = fs.realpathSync(it.dir);
  if (real.indexOf(dirReal + path.sep) !== 0) return { ok: false, code: 403, note: '越界（软链）' };
  if (!st.isFile()) return { ok: false, code: 404, note: '未找到' };
  if (st.size > DATA_MAX) return { ok: false, code: 413, note: '数据集超过 1MB' };
  const ext = path.extname(real).toLowerCase();
  return { ok: true, abs: real, type: DATA_TYPE[ext], size: st.size, id, name };
}

module.exports = {
  META, SCHEMA, TRASH, ID_RE,
  validate, readManifest, inspect, readMeta,
  catalogDir, installedDir, stateFile, list, install, toggle, uninstall,
  activePacks, registry, visibility,
  resolvePage, resolveAsset, resolveData, treeDigest
};
