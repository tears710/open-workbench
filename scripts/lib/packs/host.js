'use strict';
/*
 * Open Workbench · pack 宿主（schema 2 运行时最小生命周期）
 *
 * 只做三件事：按「已安装且启用」的声明加载包后端、隔离单包失败、提供注销。
 * 不注册路由 / 能力 / 刷新组 / MCP / 定时任务（消费面属后续阶段）。
 * 边界：包后端与宿主同进程、同权限，无沙箱；信任策略 require=true 时未受信任的包拒绝激活。
 */
const fs = require('fs');
const path = require('path');
const config = require('../config');
const pluginLib = require('../plugins');
const updater = require('../update');

const DISPOSE_TIMEOUT_MS = 5000;
const RANGE_RE = /^(>=|<=|>|<|=|\^|~)?\s*(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;
const DATA_FILE_RE = /^[a-z0-9][a-z0-9_.-]{0,63}$/i;

function readCoreVersion(root) {
  try { return String(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version || ''); } catch (e) { return ''; }
}

function satisfies(coreVersion, range) {
  const m = RANGE_RE.exec(String(range || '').trim());
  if (!m || !updater.parseVersion(coreVersion)) return false;
  const want = m[2], op = m[1] || '=';
  const cmp = updater.compareVersion(coreVersion, want);
  if (op === '>=') return cmp >= 0;
  if (op === '>') return cmp > 0;
  if (op === '<=') return cmp <= 0;
  if (op === '<') return cmp < 0;
  if (op === '^' || op === '~') {
    const w = updater.parseVersion(want);
    const upper = op === '^'
      ? (w.major > 0 ? (w.major + 1) + '.0.0' : '0.' + (w.minor + 1) + '.0')
      : w.major + '.' + (w.minor + 1) + '.0';
    return cmp >= 0 && updater.compareVersion(coreVersion, upper) < 0;
  }
  return cmp === 0;
}

function create(opts) {
  const o = opts || {};
  const root = o.root || path.join(__dirname, '..', '..');
  const log = typeof o.log === 'function' ? o.log : function () {};
  const coreVersion = String(o.coreVersion || readCoreVersion(root) || '');
  const base = o.home || config.paths().home;
  const hostBase = o.host && typeof o.host === 'object' ? o.host : {};
  const entries = new Map();

  function explain(err) { return String((err && err.message) || err || '未知错误').slice(0, 200); }

  function hostApi(id) {
    const dataDir = path.join(base, 'pack-data', id);
    function dataFile(name) {
      const n = String(name || '');
      if (!DATA_FILE_RE.test(n) || n.indexOf('..') >= 0) throw new Error('非法数据文件名：' + n);
      return path.join(dataDir, n);
    }
    return Object.assign({}, hostBase, {
      packId: id,
      coreVersion,
      dataDir,
      log: function (msg) { log('pack ' + id + '：' + String(msg == null ? '' : msg).slice(0, 200)); },
      data: {
        dir: dataDir,
        atomicWrite: function (name, content) {
          const file = dataFile(name);
          fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
          const tmp = file + '.' + process.pid + '.tmp';
          fs.writeFileSync(tmp, typeof content === 'string' ? content : JSON.stringify(content, null, 2) + '\n', { mode: 0o600 });
          fs.renameSync(tmp, file);
          return file;
        },
        read: function (name) {
          try { return fs.readFileSync(dataFile(name), 'utf8'); } catch (e) { return null; }
        }
      }
    });
  }

  function fail(id, reason) {
    entries.set(id, { id, state: 'error', error: reason });
    return { id, error: reason };
  }

  function activateOne(it) {
    const m = it.manifest || {};
    const id = String(m.id || '');
    if (m.schema !== 2 || (m.kind || 'page') !== 'pack') return { id, skipped: 'not-pack' };
    if (!m.backend || !m.backend.entry) return { id, skipped: 'no-backend' };
    if (m.engines && m.engines.core && !satisfies(coreVersion, m.engines.core)) {
      return fail(id, '需升级核心：' + m.engines.core + '（当前 ' + (coreVersion || '未知') + '）');
    }
    const trust = pluginLib.readTrust(base);
    if (trust.require) {
      const v = pluginLib.verifyDir(it.dir, trust);
      if (!v.ok || !v.trusted) return fail(id, '未签名或签名未受信任，拒绝激活：' + (v.errors.join('；') || '未知原因'));
    }
    const abs = path.resolve(it.dir, String(m.backend.entry));
    if (abs.indexOf(path.resolve(it.dir) + path.sep) !== 0) return fail(id, 'backend.entry 越出包目录');
    if (!fs.existsSync(abs)) return fail(id, 'backend.entry 不存在：' + m.backend.entry);
    let mod;
    try { mod = require(abs); } catch (e) { return fail(id, '加载失败：' + explain(e)); }
    const activate = typeof mod === 'function' ? mod : (mod && mod.activate);
    if (typeof activate !== 'function') return fail(id, '未导出 activate(host)');
    try {
      const out = activate(hostApi(id));
      const dispose = out && typeof out.dispose === 'function' ? out.dispose
        : (typeof out === 'function' ? out : null);
      entries.set(id, { id, state: 'active', dispose, activatedAt: new Date().toISOString() });
      return { id, activated: true };
    } catch (e) {
      return fail(id, 'activate 失败：' + explain(e));
    }
  }

  function activateAll() {
    const res = { activated: [], failed: [], skipped: [] };
    let list;
    try { list = pluginLib.activePacks({ home: base }); } catch (e) {
      log('pack 扫描失败：' + explain(e));
      return res;
    }
    for (const it of list) {
      const id = String((it.manifest && it.manifest.id) || '');
      if (entries.has(id)) { res.skipped.push(id); continue; }
      let r;
      try { r = activateOne(it); } catch (e) { r = fail(id, '激活异常：' + explain(e)); }
      if (r.activated) { res.activated.push(id); log('pack ' + id + ' 已激活'); }
      else if (r.error) { res.failed.push({ id, error: r.error }); log('pack ' + id + ' 激活失败（已隔离）：' + r.error); }
      else res.skipped.push(id);
    }
    return res;
  }

  function dispose(id) {
    const e = entries.get(id);
    if (!e) return false;
    if (e.state === 'active' && typeof e.dispose === 'function') {
      const t0 = Date.now();
      try { e.dispose(); } catch (err) { log('pack ' + id + ' dispose 失败（已强制摘表）：' + explain(err)); }
      const cost = Date.now() - t0;
      if (cost > DISPOSE_TIMEOUT_MS) log('pack ' + id + ' dispose 超过 ' + DISPOSE_TIMEOUT_MS + 'ms（实际 ' + cost + 'ms），已强制摘表');
    }
    entries.delete(id);
    return true;
  }

  function disposeAll() {
    const ids = Array.from(entries.keys()).reverse();
    const disposed = ids.filter(dispose);
    return { disposed };
  }

  function status() {
    return Array.from(entries.values()).map(e => (
      e.state === 'error' ? { id: e.id, state: e.state, error: e.error }
        : { id: e.id, state: e.state, activatedAt: e.activatedAt }
    ));
  }

  return { activateAll, dispose, disposeAll, status };
}

module.exports = { create, satisfies, DISPOSE_TIMEOUT_MS };