'use strict';
/*
 * Open Workbench · 能力判定（caps）
 *
 * 以 assets/models/datasource-model.js 的 caps 注册表为唯一口径：逐项判定 requires 里的
 * token，产出 { capId: {t, state, enabled, missing, checkedAt} }。
 * state ∈ ok / unconfigured / disabled；missing 为 [{kind, name, fix}]（OR 失败时合并为一条 kind:'or'）。
 *
 * token 语法：requires 数组各项 AND；token 内 '|' 分隔任一组（OR，满足其一即可）；'+' 分隔组内 AND。
 * kind：bin:<可执行> · module:<python模块> · config:<config.json 点路径>（devata.* 特指三元组齐备）
 *       file:<路径>[#<json 点路径>] · cred:<credctl 条目> · session:<buc|dws> · cap:<能力id> · bridge
 *
 * evaluate({cfg, profile, cred}, probes)：第二参可注入探测器（module/dwsSession/bridge），
 * 测试时传同步桩即可完全不触网、不跑子进程。默认探测器带进程级缓存（resetCache 清空）。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const config = require('./config');
const MODEL = require('../../assets/models/datasource-model');
const PLUGINS = require('../../assets/models/plugins-model').plugins;
const MODULES = require('../../assets/models/plugins-model').modules;

/* —— token 解析与点路径 —— */
function parseToken(token) {
  return String(token).split('|').map(g => g.split('+').filter(Boolean)).filter(g => g.length);
}
function dotGet(obj, p) {
  let cur = obj;
  for (const k of String(p).split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[k];
  }
  return cur;
}

/* —— 默认探测器（带进程级缓存） —— */
const _cache = new Map();
function resetCache() { _cache.clear(); }
function binValue(cfg, name) {
  const b = (cfg && cfg.bins) || {};
  return b[name] || config.defaults().bins[name] || name;
}
function probeModuleDefault(name, cfg) {
  if (!/^[A-Za-z_]\w*$/.test(name)) return false;
  const dir = config.resolveModuleDir(name, cfg);
  const key = 'module:' + name + ':' + dir;
  if (_cache.has(key)) return _cache.get(key);
  let ok = false;
  try {
    const py = config.resolveBin(binValue(cfg, 'python3'));
    if (py.exists) {
      const env = config.childEnv(dir ? { PYTHONPATH: dir } : null);
      execFileSync(py.resolved, ['-c', 'import ' + name], { timeout: 8000, env, stdio: 'ignore' });
      ok = true;
    }
  } catch (e) { ok = false; }
  _cache.set(key, ok);
  return ok;
}
/* dws auth status 的判定：access token 过期但 refresh token 有效时，dws 会在下一次真实调用时自动续期。
 * 只认 token_valid 会把这种「可自愈的过期」误判成未授权，caps 门控会挡住整组刷新（2026-10-19 日报停更即此因）。 */
function dwsSessionOk(out) {
  const s = String(out || '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try {
    const o = JSON.parse(s.slice(a, b + 1));
    if (o.token_valid === true || o.refresh_token_valid === true) return true;
    if (o.token_valid === false && o.refresh_token_valid === false) return false;
    return o.authenticated === true;
  } catch (e) { return null; }
}
function probeDwsSessionDefault(cfg) {
  const key = 'dws-session';
  if (_cache.has(key)) return _cache.get(key);
  let ok = false;
  const r = config.resolveBin(binValue(cfg, 'dws'));
  if (r.exists) {
    try {
      const out = execFileSync(r.resolved, ['auth', 'status'], { timeout: 8000, env: config.childEnv(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      const verdict = dwsSessionOk(out);
      ok = verdict == null ? true : verdict;
    } catch (e) {
      /* 部分版本会话过期时用非 0 退出码，但 stdout 仍有可判定的 JSON */
      const verdict = dwsSessionOk((e && e.stdout) || '');
      ok = verdict === true;
    }
  }
  _cache.set(key, ok);
  return ok;
}
function probeBridgeDefault() {
  const key = 'bridge';
  if (_cache.has(key)) return _cache.get(key);
  const ports = process.env.OW_BRIDGE_PORT ? [process.env.OW_BRIDGE_PORT] : [8765, 8766, 8767, 8768, 8769];
  let ok = false;
  for (const p of ports) {
    try {
      const out = execFileSync('curl', ['-sm', '1', 'http://127.0.0.1:' + p + '/health'],
        { encoding: 'utf8', timeout: 3000 });
      if (out && out.indexOf('open-workbench-bridge') >= 0) { ok = true; break; }
    } catch (e) { /* 下一口 */ }
  }
  _cache.set(key, ok);
  return ok;
}

/* —— session:oa / session:buc（别名）纯函数判定（profile 由调用方注入，不读盘） —— */
function oaSessionOk(profile) {
  const s = profile && profile.session;
  const src = (profile && profile.source) || {};
  if (s && s.lastCheck && s.lastCheck.ok) return true;
  if (src.mode === 'manual') return !!(s && s.value);
  return src.mode === 'chrome' || src.mode === 'auto';
}
const bucSessionOk = oaSessionOk;

/* —— 单原子判定：通过返回 null，未过返回 {kind, name, fix} —— */
/* config: 点路径取值。lifecycle.* 前缀读 tools/lifecycle.json（业务配置，init 不铺、个人手填），
 * 其余读 config.json（系统配置）。lc 在 ctx 里惰性加载并缓存。 */
function configValue(ctx, name) {
  if (name.indexOf('lifecycle.') !== 0) return dotGet(ctx.cfg, name);
  if (!('lc' in ctx)) ctx.lc = config.readJson(path.join(config.ROOT, 'tools', 'lifecycle.json')) || {};
  return dotGet(ctx.lc, name.slice('lifecycle.'.length));
}
function checkAtom(atom, ctx) {
  const { cfg, profile, credNames, probe, compute } = ctx;
  const i = atom.indexOf(':');
  const kind = i >= 0 ? atom.slice(0, i) : atom;
  const name = i >= 0 ? atom.slice(i + 1) : '';

  if (kind === 'bin') {
    const r = config.resolveBin(binValue(cfg, name));
    if (r.exists) return null;
    return { kind, name, fix: 'config.json 设置 bins.' + name + '（当前解析「' + (r.resolved || name) + '」不存在）' };
  }
  if (kind === 'module') {
    if (probe.module ? probe.module(name, cfg) : probeModuleDefault(name, cfg)) return null;
    const hint = name === 'kunpeng_ecid'
      ? '（客户经营可选集成：~/.qoder/skills/kunpeng-ecid-mcp，或在系统设置填写 kunpengTools 目录；核心功能不受影响）'
      : ' 所在工具包';
    return { kind, name, fix: 'python3 -c "import ' + name + '" 失败：安装 ' + name + hint };
  }
  if (kind === 'config') {
    if (name === 'devata.*') {
      const d = cfg.devata || {};
      const miss = ['groupId', 'poolId', 'viewId'].filter(k => !d[k]);
      if (!miss.length) return null;
      return { kind, name, fix: 'config.json 补齐 devata.' + miss.join(' / devata.') + '（三元组需齐备）' };
    }
    const v = configValue(ctx, name);
    const has = v != null && v !== '' && !(Array.isArray(v) && !v.length);
    if (!has)
      return { kind, name, fix: (name.indexOf('lifecycle.') === 0 ? 'tools/lifecycle.json 设置 ' : 'config.json 设置 ') + name };
    if (name === 'kb.sources' && Array.isArray(v) && !v.some(e => e && e.enabled !== false))
      return { kind, name, fix: name + ' 至少启用一个源（enabled: true）' };
    return null;
  }
  if (kind === 'file') {
    const hash = name.indexOf('#');
    const raw = hash >= 0 ? name.slice(0, hash) : name;
    const jp = hash >= 0 ? name.slice(hash + 1) : '';
    const fp = raw.charAt(0) === '~' ? config.expand(raw) : path.join(config.ROOT, raw);
    if (!fs.existsSync(fp))
      return { kind, name: raw, fix: '复制 ' + raw + '.example → ' + raw + ' 并填写' };
    /* 模板原样（init 会把 *.example 铺成正式文件）不算已配置；json 还要过点路径。
     * 之前只对 .json 做同值判断，导致 data/todo.js、data/crs_reports.js 这类 JS 快照的
     * 能力在全新环境里被误判为已就绪。 */
    const exFp = raw.charAt(0) === '~' ? null : path.join(config.ROOT, raw + '.example');
    if (exFp && fs.existsSync(exFp)) {
      try {
        if (fs.readFileSync(fp, 'utf8') === fs.readFileSync(exFp, 'utf8'))
          return { kind, name: raw, fix: raw + ' 仍是模板原样，填好后重试' };
      } catch (e) { /* 读失败按非模板处理 */ }
    }
    if (/\.json$/.test(fp)) {
      const parsed = config.readJson(fp);
      if (parsed == null) return { kind, name: raw, fix: raw + ' 不是合法 JSON，检查内容' };
      if (jp) {
        const v = dotGet(parsed, jp);
        const empty = v == null || v === '' || (Array.isArray(v) && !v.length) ||
          (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);
        if (empty) return { kind, name, fix: raw + ' 里 ' + jp + ' 为空，填好后重试' };
      }
    }
    return null;
  }
  if (kind === 'cred') {
    const envOf = n => 'OW_' + n.toUpperCase().replace(/[^A-Z0-9]/g, '_');
    /* llm-api-key 实名可被 lifecycle.ops.llm.cred 覆写（okr_ai.js / ops.js 同口径），
     * 且恒接受 OW_LLM_API_KEY 环境变量 */
    const cands = [name];
    if (name === 'llm-api-key') {
      const custom = configValue(ctx, 'lifecycle.ops.llm.cred');
      if (typeof custom === 'string' && custom && custom !== name) cands.push(custom);
      if (process.env.OW_LLM_API_KEY) return null;
    }
    if (cands.some(c => credNames.indexOf(c) >= 0 || process.env[envOf(c)])) return null;
    return { kind, name, fix: 'credctl set ' + name + '，或设置环境变量 ' + envOf(name) };
  }
  if (kind === 'session') {
    if (name === 'oa' || name === 'buc') {
      if (oaSessionOk(profile)) return null;
      return { kind, name, fix: '个人中心填写 OA 系统链接并登录（浏览器登录态或粘贴会话 Cookie）' };
    }
    if (name === 'dws') {
      if (probe.dwsSession ? probe.dwsSession() : probeDwsSessionDefault(cfg)) return null;
      return { kind, name, fix: '终端执行 dws auth login 完成钉钉授权' };
    }
    return { kind, name, fix: '未知会话类型 ' + name };
  }
  if (kind === 'cap') {
    const dep = compute(name);
    if (dep.state === 'ok') return null;
    return { kind, name, fix: '依赖能力「' + dep.t + '」' + (dep.state === 'disabled' ? '已被关闭' : '未配置') };
  }
  if (kind === 'bridge') {
    if (probe.bridge ? probe.bridge() : probeBridgeDefault()) return null;
    return { kind, name: 'bridge', fix: '本机启动动作桥：npm run bridge' };
  }
  return { kind, name: atom, fix: '未知依赖类型 ' + kind };
}

/* —— 主入口 —— */
function evaluate(input, probes) {
  const cfg = (input && input.cfg) || {};
  const profile = (input && input.profile) || null;
  const cred = input && input.cred;
  const credNames = Array.isArray(cred) ? cred : ((cred && cred.names) || []);
  const probe = probes || {};
  const feats = cfg.features || {};
  const now = new Date().toISOString();
  const memo = {};
  const visiting = new Set();
  /* 已激活包的能力声明与核心同表判定（id 已在包安装期命名空间校验）；同 id 核心优先 */
  const extraCaps = (Array.isArray(input && input.extraCaps) ? input.extraCaps : [])
    .filter(c => c && typeof c.id === 'string' && c.id && !MODEL.caps.some(x => x.id === c.id));
  const ALL_CAPS = MODEL.caps.concat(extraCaps);
  const ctx = { cfg, profile, credNames, probe, compute };

  function compute(id) {
    if (memo[id]) return memo[id];
    const c = ALL_CAPS.find(x => x.id === id);
    if (!c)
      return { t: id, state: 'unconfigured', enabled: true, missing: [{ kind: 'cap', name: id, fix: '能力注册表无此 id' }], checkedAt: now };
    if (visiting.has(id))
      return { t: c.t, state: 'unconfigured', enabled: true, missing: [{ kind: 'cap', name: id, fix: '能力依赖环' }], checkedAt: now };
    /* 显式关闭：短路返回 disabled，不评估 requires、不触发探测器 */
    if (feats[id] === 'off') {
      const off = { t: c.t, state: 'disabled', enabled: false, missing: [], checkedAt: now };
      memo[id] = off;
      return off;
    }
    visiting.add(id);
    const missing = [];
    for (const token of c.requires || []) {
      const groups = parseToken(token);
      let pass = false;
      const groupMisses = [];
      for (const g of groups) {
        const misses = [];
        for (const atom of g) {
          const m = checkAtom(atom, ctx);
          if (m) misses.push(m);
        }
        if (!misses.length) { pass = true; break; }
        groupMisses.push(misses);
      }
      if (!pass) {
        if (groups.length === 1) for (const m of groupMisses[0]) missing.push(m);
        else missing.push({ kind: 'or', name: token, fix: '满足其一：' + groups.map(g => g.join(' ＋ ')).join('，或 ') });
      }
    }
    visiting.delete(id);
    const res = {
      t: c.t,
      state: missing.length ? 'unconfigured' : 'ok',
      enabled: true,
      missing,
      checkedAt: now
    };
    if (feats[id] === 'on' && missing.length) res.forced = true;
    memo[id] = res;
    return res;
  }

  const results = {};
  for (const c of ALL_CAPS) results[c.id] = compute(c.id);
  return results;
}

/* 页面可见性：受控页在且仅在其任一控制能力为 ok 时可见 */
function pagesVisible(results) {
  const ctl = {};
  for (const c of MODEL.caps) for (const p of c.pages || []) (ctl[p] = ctl[p] || []).push(c.id);
  const pages = [];
  for (const id of Object.keys(ctl)) {
    const states = ctl[id].map(cid => results[cid] && results[cid].state);
    pages.push({ id, visible: states.some(s => s === 'ok') });
  }
  return pages;
}

/* 插件可见性（产品层开关，叠在能力层之上）：
 *   off / removed → 隐藏；on → 强制可见（depsOk 另列，供 UI 提示）；auto/缺省 → 必须有控制能力且判定为 ok 才可见。
 *   无控制能力的非 core 页在 auto 下默认隐藏（显式登记才可见）；core 插件恒可见。
 *   控制能力与 depsOk 由 caps[].pages 反推，不重复登记。 */
function pluginsVisible(results, cfg) {
  const modes = (cfg && cfg.plugins) || {};
  const ctl = {};
  for (const c of MODEL.caps) for (const p of c.pages || []) (ctl[p] = ctl[p] || []).push(c.id);
  return PLUGINS.map(pl => {
    const capsList = ctl[pl.id] || [];
    const depsOk = capsList.length > 0 && capsList.some(cid => results[cid] && results[cid].state === 'ok');
    const want = modes[pl.id];
    const mode = pl.core ? 'core' : (want === 'on' || want === 'off' || want === 'removed' ? want : 'auto');
    const visible = pl.core === true ? true : (mode === 'off' || mode === 'removed') ? false : mode === 'on' ? true : depsOk;
    return { id: pl.id, mode, caps: capsList, depsOk, visible, guide: pl.guide || null };
  });
}

/* 产品域插件可见性：默认安装并呈现；关闭（off）与卸载（removed）都不进导航。
 * 域内页面由 core.js 依此逐页判定，避免域入口消失后仍能经 ⌘K 直达。 */
function modulesVisible(cfg) {
  const modes = (cfg && cfg.plugins) || {};
  return MODULES.map(m => {
    const key = 'mod-' + m.id;
    const want = modes[key];
    const mode = want === 'off' || want === 'removed' || want === 'on' ? want : 'auto';
    return { id: m.id, key: key, t: m.t, d: m.d || '', mode: mode, visible: mode !== 'off' && mode !== 'removed' };
  });
}

/* 原子能力开关（产品层最小可开关单元，叠在能力层与页面层之上）：
 *   config.atoms[id] = auto|on|off；auto 跟随依赖能力（atoms-model 的 deps）是否就绪，无依赖恒开。
 *   off → 关闭（组件降级只读）；on → 强制开启（依赖缺失仍可用，仅可能报错）。 */
function atomsVisible(results, cfg) {
  const modes = (cfg && cfg.atoms) || {};
  const ATOMS = require('../../assets/models/atoms-model').atoms;
  const out = {};
  for (const a of ATOMS) {
    const deps = a.deps || [];
    const depsOk = deps.every(cid => results[cid] && results[cid].state === 'ok');
    const want = modes[a.id];
    const mode = want === 'on' || want === 'off' ? want : (a.defaultMode === 'off' ? 'off' : 'auto');
    out[a.id] = { id: a.id, mode, deps, depsOk, enabled: mode === 'off' ? false : mode === 'on' ? true : depsOk };
  }
  return out;
}

module.exports = { evaluate, pagesVisible, pluginsVisible, modulesVisible, atomsVisible, parseToken, dotGet, oaSessionOk, bucSessionOk, dwsSessionOk, resetCache };
