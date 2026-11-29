'use strict';
/*
 * DSH 插件管理面（只做管理，不执行 DSH 插件代码）
 * - 发现：读 ~/.dsh/profiles/<name>，用 `dsh --profile <name> --dump-config` 拿组装后的有效插件行
 * - 启停：只往 profile / 全局 cordis.patch.yml 追加或更新 `disabled` 覆盖行，保留其余文本
 * - 安装/卸载：委托 `dsh plugin --profile <name> add|remove`（DSH 自己管 pnpm 与 bundle）
 * - 打开界面：只认 config.dsh.uiUrl 或本机 App / 打开方式，绝不接受请求体地址
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const config = require('../config');
const logaudit = require('../logaudit');

const MAX_PROFILES = 20;
const MAX_PATCH_BYTES = 1024 * 1024;
const DUMP_TIMEOUT = 20000;
const CMD_TIMEOUT = 240000;
const CACHE_MS = 5000;
const PROFILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ID_RE = /^[A-Za-z0-9@._:/-]{1,200}$/;
const PKG_RE = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;
const SPEC_RE = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(@[A-Za-z0-9][A-Za-z0-9._^~<>=*+-]*)?$/i;
const LOCKED_IDS = new Set(['plugin-manager', 'tool-plugin-manager']);
const DUMP_CACHE = new Map();

function dshHome(cfg) {
  const raw = (cfg && cfg.dsh && cfg.dsh.home) || process.env.DSH_HOME || '~/.dsh';
  return path.resolve(config.expand(String(raw)));
}
function appCandidates() {
  const rel = path.join('Contents', 'Resources', 'runtime', 'cli', 'bin', 'dsh');
  const list = [
    path.join('/Applications', 'DeepSeek Harness.app', rel),
    path.join(os.homedir(), 'Applications', 'DeepSeek Harness.app', rel),
    path.join('/opt', 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin', 'dsh')
  ];
  return Array.from(new Set(list));
}
function binInfo(cfg) {
  const tried = [];
  const hit = (v, source) => {
    const r = config.resolveBin(String(v));
    tried.push({ source: source, path: r.resolved, exists: r.exists });
    return r.exists ? { path: r.resolved, source: source } : null;
  };
  let found = process.env.DSH_BIN ? hit(process.env.DSH_BIN, 'DSH_BIN') : null;
  const fromFile = String((cfg && cfg.bins && cfg.bins.dsh) || '').trim();
  if (!found && fromFile && fromFile !== 'dsh') found = hit(fromFile, 'bins.dsh');
  if (!found) {
    for (const fp of appCandidates()) {
      if (!fs.existsSync(fp)) continue;
      found = { path: fp, source: 'app' };
      tried.push({ source: 'app', path: fp, exists: true });
      break;
    }
  }
  if (!found) found = hit('dsh', 'PATH');
  return { path: found ? found.path : '', exists: !!found, source: found ? found.source : 'none', tried: tried };
}
function uiInfo(cfg) {
  const url = String((cfg && cfg.dsh && cfg.dsh.uiUrl) || '').trim();
  if (url && /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i.test(url)) {
    return { available: true, mode: 'url', url: url };
  }
  const app = ['/Applications/DeepSeek Harness.app', path.join(os.homedir(), 'Applications', 'DeepSeek Harness.app')]
    .find(fp => fs.existsSync(fp));
  if (app) return { available: true, mode: 'app', app: app };
  return { available: false, mode: 'none', note: '未找到 DSH 界面入口：在 config.json 设置 dsh.uiUrl（回环地址）' };
}
function profileNames(home) {
  const dir = path.join(home, 'profiles');
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return []; }
  return ents
    .filter(e => e.isDirectory() && !e.name.startsWith('.') && PROFILE_RE.test(e.name))
    .filter(e => fs.existsSync(path.join(dir, e.name, 'package.json')) || fs.existsSync(path.join(dir, e.name, 'cordis.yml')))
    .map(e => e.name).sort().slice(0, MAX_PROFILES);
}
function detect(cfg) {
  const home = dshHome(cfg);
  let homeExists = false;
  try { homeExists = fs.statSync(home).isDirectory(); } catch (e) { homeExists = false; }
  const bin = binInfo(cfg);
  return { home: home, homeExists: homeExists, bin: { path: bin.path, exists: bin.exists, source: bin.source, tried: bin.tried }, ui: uiInfo(cfg), profiles: homeExists ? profileNames(home) : [] };
}
function readText(file, max) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > (max || MAX_PATCH_BYTES)) return null;
    return fs.readFileSync(file, 'utf8');
  } catch (e) { return null; }
}
function readJson(file, max) {
  const text = readText(file, max || 512 * 1024);
  if (text === null) return null;
  try { return JSON.parse(text); } catch (e) { return null; }
}
function unquote(s) {
  const v = String(s || '').trim();
  if (v.length >= 2 && v[0] === "'" && v[v.length - 1] === "'") return v.slice(1, -1).replace(/''/g, "'");
  if (v.length >= 2 && v[0] === '"' && v[v.length - 1] === '"') {
    try { return JSON.parse(v); } catch (e) { return v.slice(1, -1); }
  }
  return v;
}
function indentOf(line) { const m = line.match(/^\s*/); return m ? m[0].length : 0; }
function yamlScalar(v) { return JSON.stringify(String(v == null ? '' : v)); }
function packageOf(name) {
  const v = String(name || '').trim();
  if (!v || /^(file|https?):/i.test(v)) return '';
  if (v[0] === '@') {
    const parts = v.split('/');
    if (parts.length < 2) return '';
    const cand = parts[0] + '/' + parts[1];
    return PKG_RE.test(cand) ? cand : '';
  }
  const cand = v.split('/')[0];
  return PKG_RE.test(cand) ? cand : '';
}
function readPatchMeta(text) {
  const ids = new Set(), inserts = new Set();
  let insertIndent = null;
  const lines = String(text || '').split(/\r?\n/);
  for (const line of lines) {
    const ins = line.match(/^(\s*)-\s+insert:\s*$/);
    if (ins) { insertIndent = ins[1].length; continue; }
    const m = line.match(/^(\s*)-\s+id:\s*(.+?)\s*$/);
    if (m) {
      const ind = m[1].length;
      if (insertIndent !== null && ind <= insertIndent) insertIndent = null;
      const id = unquote(m[2]);
      if (id) {
        ids.add(id);
        if (insertIndent !== null && ind > insertIndent) inserts.add(id);
      }
      continue;
    }
    if (insertIndent !== null && line.trim() && !line.trim().startsWith('#') && indentOf(line) <= insertIndent) insertIndent = null;
  }
  return { ids: ids, inserts: inserts };
}
function parseDump(text) {
  const rows = [];
  let cur = null;
  for (const line of String(text || '').split(/\r?\n/)) {
    const layer = line.match(/^# == (.*)$/);
    if (layer) { cur = null; continue; }
    const m = line.match(/^- id:\s*(.+?)\s*$/);
    if (m) {
      cur = { id: unquote(m[1]), name: '', disabled: null };
      if (cur.id) rows.push(cur);
      continue;
    }
    if (!cur) continue;
    const n = line.match(/^ {2}name:\s*(.+?)\s*$/);
    if (n && !cur.name) { cur.name = unquote(n[1]); continue; }
    const d = line.match(/^ {2}disabled:\s*(.*?)\s*$/);
    if (d) {
      const v = d[1].replace(/\s+#.*$/, '').trim();
      cur.disabled = v === 'true' ? true : v === 'false' ? false : 'expr';
    }
  }
  const byId = new Map();
  for (const row of rows) byId.set(row.id, row);
  return Array.from(byId.values());
}
function pkgMeta(profileDir, pkg) {
  if (!pkg || !PKG_RE.test(pkg)) return {};
  const j = readJson(path.join(profileDir, 'node_modules', pkg.split('/').join(path.sep), 'package.json'));
  if (!j) return {};
  const d = j.dsh || {};
  return {
    version: String(j.version || '').slice(0, 40),
    description: String(j.description || '').replace(/\s+/g, ' ').slice(0, 200),
    hasBundle: !!(d.bundle && d.bundle.patch),
    enginesDsh: String((d.engines && d.engines.dsh) || '').slice(0, 80),
    clientPlatform: String((d.client && d.client.platform) || '').slice(0, 40)
  };
}
function dumpProfile(bin, home, profile) {
  const key = home + '\0' + profile;
  const hit = DUMP_CACHE.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.p;
  const p = new Promise(resolve => {
    execFile(bin, ['--profile', profile, '--dump-config'], {
      cwd: home, timeout: DUMP_TIMEOUT, maxBuffer: 8 * 1024 * 1024,
      env: Object.assign({}, config.childEnv(), { DSH_HOME: home })
    }, (err, stdout, stderr) => {
      resolve({
        ok: !err, text: String(stdout || ''),
        error: err ? logaudit.redact(String(stderr || err.message || err)).replace(/\s+/g, ' ').slice(0, 300) : ''
      });
    });
  });
  DUMP_CACHE.set(key, { at: Date.now(), p: p });
  return p;
}
function invalidate(home) {
  for (const k of Array.from(DUMP_CACHE.keys())) if (!home || k.indexOf(home + '\0') === 0) DUMP_CACHE.delete(k);
}
async function listProfile(d, bin, name) {
  const dir = path.join(d.home, 'profiles', name);
  const pkg = readJson(path.join(dir, 'package.json')) || {};
  const deps = Object.keys(pkg.dependencies || {}).filter(k => PKG_RE.test(k)).slice(0, 300);
  const profilePatch = path.join(dir, 'cordis.patch.yml');
  const globalPatch = path.join(d.home, 'cordis.patch.yml');
  const pm = readPatchMeta(readText(profilePatch));
  const gm = readPatchMeta(readText(globalPatch));
  let dump = { ok: false, text: '', error: bin.exists ? '尚未读取装配' : '未找到 dsh CLI' };
  if (bin.exists) dump = await dumpProfile(bin.path, d.home, name);
  const rows = dump.ok ? parseDump(dump.text) : [];
  const out = [], seenPkg = new Set();
  for (const row of rows) {
    const pkgName = packageOf(row.name);
    const isDep = !!pkgName && deps.indexOf(pkgName) >= 0;
    const isInsert = pm.inserts.has(row.id) || gm.inserts.has(row.id);
    if (!isDep && !isInsert) continue;
    const meta = pkgName ? pkgMeta(dir, pkgName) : {};
    if (isDep) seenPkg.add(pkgName);
    const conditional = row.disabled === 'expr';
    const canToggle = !conditional && !LOCKED_IDS.has(row.id);
    out.push({
      id: row.id, name: row.name || row.id, package: pkgName, version: meta.version || '',
      description: meta.description || '', enginesDsh: meta.enginesDsh || '',
      installed: true, mounted: true, enabled: row.disabled === null,
      state: conditional ? 'conditional' : row.disabled ? 'off' : 'on',
      canToggle: canToggle, canUninstall: isDep,
      source: gm.ids.has(row.id) ? 'global' : pm.ids.has(row.id) ? 'user' : 'bundle',
      target: gm.ids.has(row.id) ? 'global' : 'profile'
    });
  }
  for (const pkgName of deps) {
    if (seenPkg.has(pkgName)) continue;
    const meta = pkgMeta(dir, pkgName);
    if (!meta.hasBundle) continue;
    out.push({
      id: '', name: pkgName, package: pkgName, version: meta.version || '',
      description: meta.description || '', enginesDsh: meta.enginesDsh || '',
      installed: true, mounted: false, enabled: false,
      state: dump.ok ? 'unmounted' : 'unknown',
      canToggle: false, canUninstall: true, source: 'dependency', target: 'profile'
    });
  }
  return {
    name: name, dir: dir, patchFile: profilePatch,
    patchReload: String((((pkg.dsh || {}).profile || {}).patchReload) || ''),
    dependencies: deps, rows: out, hiddenRows: Math.max(0, rows.length - out.length),
    dumpError: dump.ok ? '' : dump.error
  };
}
async function list(opts) {
  const cfg = opts && opts.cfg;
  const d = detect(cfg);
  if (!d.homeExists) {
    return Object.assign({ ok: true, note: '未发现 DSH 配置目录：' + d.home }, d, {
      profiles: [], asProfiles: [], summary: { profiles: 0, rows: 0, enabled: 0, disabled: 0, conditional: 0, unmounted: 0 }
    });
  }
  const want = opts && opts.profile ? String(opts.profile) : '';
  const names = want ? [want] : d.profiles;
  const profiles = [];
  if (want && !PROFILE_RE.test(want)) {
    return Object.assign({ ok: false, note: 'profile 名称不合法' }, d, { profiles: [], summary: { profiles: 0, rows: 0, enabled: 0, disabled: 0, conditional: 0, unmounted: 0 } });
  }
  for (const name of names) profiles.push(await listProfile(d, d.bin, name));
  const rows = profiles.reduce((a, p) => a.concat(p.rows), []);
  const count = fn => rows.filter(fn).length;
  return {
    ok: true, generatedAt: new Date().toISOString(),
    home: d.home, homeExists: true, bin: d.bin, ui: d.ui,
    profiles: profiles, note: d.bin.exists ? '' : '未找到 dsh CLI：设置 DSH_BIN 或 config.bins.dsh 后可读取有效装配', summary: {
      profiles: profiles.length, rows: rows.length,
      enabled: count(r => r.state === 'on'), disabled: count(r => r.state === 'off'),
      conditional: count(r => r.state === 'conditional'), unmounted: count(r => r.state === 'unmounted' || r.state === 'unknown')
    }
  };
}
function findBareRow(lines, id) {
  let hit = -1;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^-\s+id:\s*(.+?)\s*$/);
    if (!m) continue;
    if (unquote(m[1]) !== id) continue;
    hit = i;
  }
  return hit;
}
function setDisabledOverride(text, id, name, enabled) {
  const lines = String(text || '').split(/\r?\n/);
  const at = findBareRow(lines, id);
  const value = enabled ? 'false' : 'true';
  if (at >= 0) {
    let end = lines.length;
    for (let i = at + 1; i < lines.length; i++) {
      if (/^-\s+/.test(lines[i])) { end = i; break; }
    }
    let unsafe = false;
    for (let i = at + 1; i < end; i++) {
      const any = lines[i].match(/^(\s+)disabled:\s*(.*)$/);
      if (!any) continue;
      const m = lines[i].match(/^(\s+)disabled:\s*(true|false)\s*(#.*)?$/);
      if (!m) { unsafe = true; break; }
      lines[i] = m[1] + 'disabled: ' + value + (m[3] ? ' ' + m[3].trim() : '');
      return lines.join('\n');
    }
    if (!unsafe) {
      lines.splice(at + 1, 0, '  disabled: ' + value);
      return lines.join('\n');
    }
  }
  let out = lines.join('\n');
  if (out && !/\n$/.test(out)) out += '\n';
  out += '- id: ' + yamlScalar(id) + '\n';
  if (name) out += '  name: ' + yamlScalar(name) + '\n';
  out += '  disabled: ' + value + '\n';
  return out;
}
function backupPatch(file) {
  try {
    if (!fs.existsSync(file)) return '';
    const dir = path.join(config.paths().home, 'dsh-backups');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const d = new Date(), p = n => String(n).padStart(2, '0');
    const stamp = '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
    const tag = path.basename(path.dirname(file)) || 'dsh';
    const dst = path.join(dir, stamp + '-' + process.pid + '-' + tag + '.yml');
    fs.copyFileSync(file, dst);
    fs.chmodSync(dst, 0o600);
    const all = fs.readdirSync(dir).filter(f => f.endsWith('.yml')).sort();
    while (all.length > 20) { try { fs.unlinkSync(path.join(dir, all.shift())); } catch (e) { break; } }
    return dst;
  } catch (e) { return ''; }
}
function writePatch(file, text) {
  const backup = backupPatch(file);
  let mode = 0o600;
  try { mode = fs.statSync(file).mode & 0o777; } catch (e) { /* 新文件 */ }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.ow-' + process.pid + '.tmp';
  try {
    fs.writeFileSync(tmp, text, { encoding: 'utf8', mode: mode });
    fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (x) { /* 忽略 */ }
    throw e;
  }
  return backup;
}
function audit(tag, t0, r) {
  try {
    logaudit.appendAction(config.paths().home, {
      tag: tag, ok: r.ok, code: r.code || 0, ms: Date.now() - t0, note: r.note || '',
      tail: r.ok ? '' : String(r.tail || '').slice(-4000)
    });
  } catch (e) { /* 审计失败不影响动作 */ }
}
async function toggle(opts) {
  const cfg = opts && opts.cfg;
  const profile = String((opts && opts.profile) || '').trim();
  const id = String((opts && opts.id) || '').trim();
  if (!PROFILE_RE.test(profile)) throw new Error('profile 名称不合法');
  if (!ID_RE.test(id)) throw new Error('插件行 id 不合法');
  const l = await list({ cfg: cfg });
  if (!l.homeExists) throw new Error('未发现 DSH 配置目录：' + l.home);
  const p = (l.profiles || []).find(x => x.name === profile);
  if (!p) throw new Error('未找到 profile：' + profile);
  if (p.dumpError) throw new Error('无法读取 profile 装配：' + p.dumpError);
  const row = (p.rows || []).find(x => x.id === id);
  if (!row) throw new Error('未找到可切换的插件行（可能刚被改动，请刷新）');
  if (!row.canToggle) throw new Error(row.state === 'conditional' ? '条件装配行不支持在管理面启停' : '该行由应用内置装配管理，不允许在此启停');
  const file = row.target === 'global' ? path.join(l.home, 'cordis.patch.yml') : p.patchFile;
  const text = readText(file);
  if (text === null) throw new Error('patch 文件不存在或超过 1MB：' + file);
  const t0 = Date.now();
  const backup = writePatch(file, setDisabledOverride(text, id, row.name, opts.enabled === true));
  invalidate(l.home);
  const r = {
    ok: true, profile: profile, id: id, enabled: opts.enabled === true,
    target: row.target, file: file, backup: backup, code: 0,
    note: p.patchReload === 'live' ? '已写入 patch，DSH 热载后约 1s 生效' : '已写入 patch，重启 DSH 后生效'
  };
  audit('dsh-plugin-toggle', t0, r);
  return r;
}
function execDsh(bin, home, profile, args) {
  return new Promise(resolve => {
    const t0 = Date.now();
    execFile(bin, ['plugin', '--profile', profile].concat(args), {
      cwd: path.join(home, 'profiles', profile), timeout: CMD_TIMEOUT, maxBuffer: 8 * 1024 * 1024,
      env: Object.assign({}, config.childEnv(), { DSH_HOME: home })
    }, (err, stdout, stderr) => {
      const tail = logaudit.redact((String(stdout || '') + (stderr ? '\n' + stderr : '')).slice(-4000));
      const r = {
        ok: !err, code: (err && err.code) || 0, tail: tail,
        note: err ? logaudit.redact(String((err && err.message) || err).split('\n')[0]).slice(0, 200) : ''
      };
      audit('dsh-plugin-' + (args[0] || 'cmd'), t0, r);
      resolve(r);
    });
  });
}
async function install(opts) {
  const cfg = opts && opts.cfg;
  const profile = String((opts && opts.profile) || '').trim();
  const spec = String((opts && opts.spec) || '').trim();
  if (opts.confirm !== true) throw new Error('安装需要 confirm:true');
  if (!PROFILE_RE.test(profile)) throw new Error('profile 名称不合法');
  if (!spec || spec.length > 200 || !SPEC_RE.test(spec)) throw new Error('只接受 npm 包名，可带 @版本或标签');
  const l = await list({ cfg: cfg });
  if (!l.bin.exists) throw new Error('未找到 dsh CLI：设置 DSH_BIN 或 config.bins.dsh');
  if (!(l.profiles || []).some(p => p.name === profile)) throw new Error('未找到 profile：' + profile);
  const r = await execDsh(l.bin.path, l.home, profile, ['add', spec]);
  invalidate(l.home);
  return { ok: r.ok, profile: profile, spec: spec, output: r.ok ? '' : r.tail, note: r.ok ? '安装完成，DSH 重启或热载后可见' : '安装失败：' + (r.note || 'pnpm 返回非零') };
}
async function uninstall(opts) {
  const cfg = opts && opts.cfg;
  const profile = String((opts && opts.profile) || '').trim();
  const pkg = String((opts && opts.package) || '').trim();
  if (opts.confirm !== true) throw new Error('卸载需要 confirm:true');
  if (!PROFILE_RE.test(profile)) throw new Error('profile 名称不合法');
  if (!pkg || pkg.length > 200 || !PKG_RE.test(pkg)) throw new Error('包名不合法');
  const l = await list({ cfg: cfg });
  if (!l.bin.exists) throw new Error('未找到 dsh CLI：设置 DSH_BIN 或 config.bins.dsh');
  const p = (l.profiles || []).find(x => x.name === profile);
  if (!p) throw new Error('未找到 profile：' + profile);
  if ((p.dependencies || []).indexOf(pkg) < 0) throw new Error('该包不在 profile 依赖中，拒绝卸载：' + pkg);
  const r = await execDsh(l.bin.path, l.home, profile, ['remove', pkg]);
  invalidate(l.home);
  return { ok: r.ok, profile: profile, package: pkg, output: r.ok ? '' : r.tail, note: r.ok ? '卸载完成，DSH 重启或热载后生效' : '卸载失败：' + (r.note || 'pnpm 返回非零') };
}
function openUi(opts) {
  const cfg = opts && opts.cfg;
  const ui = uiInfo(cfg);
  if (ui.mode === 'url') return Promise.resolve({ ok: true, action: 'url', url: ui.url, note: '在浏览器打开 DSH 界面' });
  if (ui.mode !== 'app') return Promise.resolve({ ok: false, note: ui.note || '未找到 DSH 界面入口' });
  return new Promise(resolve => {
    execFile('open', [ui.app], { timeout: 10000 }, err => {
      resolve({ ok: !err, action: 'app', note: err ? '打开失败：' + logaudit.redact(String(err.message || err)).slice(0, 200) : '已请求打开 DeepSeek Harness' });
    });
  });
}

module.exports = {
  dshHome: dshHome, detect: detect, list: list, toggle: toggle,
  install: install, uninstall: uninstall, openUi: openUi, uiInfo: uiInfo,
  _test: { parseDump: parseDump, readPatchMeta: readPatchMeta, setDisabledOverride: setDisabledOverride, packageOf: packageOf }
};