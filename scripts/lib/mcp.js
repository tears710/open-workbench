'use strict';
/*
 * Open Workbench · MCP 连接器（发现 / 握手 / 接入）
 *
 * 按 Qoder 连接器口径呈现本机 MCP：传输方式（stdio / streamable HTTP / SSE）、注册来源、
 * 是否被生效宿主加载、工具数与握手结果。四处配置互不一致是常态——例如 kunpeng-ecid 只注册在
 * ~/.qoder/mcp.json 而没进 ~/.qoder/settings.json，当前宿主就根本没加载它，这类分歧本身就是健康信号。
 *
 * 红线：url 的 query 值、env 的值、疑似密钥的 arg 一律掩码后才出站；写入只动 mcpServers 一个键，
 *       写前备份到 OW_HOME/backup（0600），JSON 解析失败即拒写（绝不clobber 宿主配置）。
 * 握手：stdio 起子进程跑 initialize → tools/list；HTTP POST 同一序列（兼容 SSE 响应与会话头）。
 *       默认只对生效来源握手（避免拉起几十个无关进程），checkAll({all:true}) 才全量。
 * 调用：callTool(name, tool, args) 走同序 initialize → tools/call；stdio 每次起子进程（常驻池归后续），
 *       HTTP 复用 Mcp-Session-Id。结果只出站 content.text（JSON 自动解析），凭据字段不落出站视图。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const config = require('./config');
const MODEL = require('../../assets/models/datasource-model');

const PROTOCOL = '2024-11-05';
const CLIENT = { name: 'open-workbench', version: '2.0.0' };
const NAME_RE = /^[\w@./\u4e00-\u9fa5 -]{1,80}$/;
/* 掩码：query 里这些键的值恒抹掉（钉钉 MCP 网关把 key 挂在 query 上） */
const SECRET_QS = /^(key|token|secret|sig|signature|auth|apikey|api_key|access_token|password)$/i;
/* 掩码：env / headers 里这些名字的值恒抹掉 */
const SECRET_KEY = /(key|token|secret|password|credential|authorization|cookie)/i;
/* 每次现取：测试用 process.env.HOME 指到临时目录，模块级常量会吃掉隔离 */
const HOME = () => os.homedir();

function tilde(p) {
  const s = String(p || ''), h = HOME();
  return s.indexOf(h) === 0 ? '~' + s.slice(h.length) : s;
}
function untildify(p) { return config.expand(p); }
/* 路径段里的长 ID / 令牌（钉钉网关 server id、autowonder 的 awmcp_… 都是凭据的一部分）只留 *** */
const TOKEN_SEG = /^[A-Za-z0-9_-]{20,}$/;
function maskUrl(raw) {
  const s = String(raw || '');
  let u;
  try { u = new URL(s); } catch (e) { return s.slice(0, 120); }
  u.pathname = u.pathname.split('/').map(seg => (TOKEN_SEG.test(seg) ? '***' : seg)).join('/');
  for (const k of Array.from(u.searchParams.keys())) {
    const v = u.searchParams.get(k);
    u.searchParams.set(k, SECRET_QS.test(k) || (v && v.length >= 24) ? '***' : v);
  }
  return u.toString();
}
function maskArg(a) {
  const s = String(a == null ? '' : a);
  if (/^[A-Za-z0-9+/_=-]{24,}$/.test(s)) return '***';
  return tilde(s);
}
/* env / headers：只出站键名，值永不离开本机进程 */
function secretNames(obj) {
  return Object.keys(obj || {}).filter(k => typeof k === 'string').slice(0, 40)
    .map(k => ({ name: k, secret: SECRET_KEY.test(k) }));
}
function maskKV(obj) {
  const out = {};
  for (const k of Object.keys(obj || {}).slice(0, 40)) {
    out[k] = SECRET_KEY.test(k) ? '***' : tilde(String(obj[k] == null ? '' : obj[k])).slice(0, 200);
  }
  return out;
}

/* ---------------- 来源解析 ---------------- */
/* 默认四处来源（datasource-model MCP_SOURCES），config.json mcp.sources 可整段覆盖。
 * file 以 config: 开头 = 读 ~/.open-workbench/config.json 的点路径（工作台自有登记，恒可写）。 */
function sources(cfg) {
  const c = cfg || config.load();
  const list = MODEL.mcpSources((c.mcp || {}).sources);
  return list.map(s => {
    const isCfg = s.file.indexOf('config:') === 0;
    return {
      role: s.role, label: s.label, effective: s.effective === true,
      kind: isCfg ? 'config' : 'file',
      file: isCfg ? config.paths().config : untildify(s.file),
      shown: isCfg ? '~/.open-workbench/config.json ' + s.file.slice(7) : tilde(s.file),
      dot: isCfg ? s.file.slice('config:'.length) : 'mcpServers',
      writable: s.role !== 'host' || (c.mcp || {}).hostWrite === true
    };
  });
}
function readSource(src) {
  const doc = src.kind === 'config' ? (config.readJson(src.file) || {}) : (config.readJson(src.file) || null);
  if (doc == null) return { exists: false, servers: {}, error: '文件缺失或 JSON 非法' };
  const node = src.dot.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), doc);
  return { exists: true, servers: node && typeof node === 'object' && !Array.isArray(node) ? node : {}, raw: doc };
}

/* ---------------- 定义规范化与传输方式推断 ---------------- */
function transportOf(def) {
  const t = String(def.type || def.transport || '').toLowerCase();
  if (def.url) return t.indexOf('sse') >= 0 ? 'sse' : 'http';
  if (def.command) return 'stdio';
  return t || 'unknown';
}
/* 出站视图：只含可展示字段，凭据已掩码 */
function maskedDef(def) {
  const d = def && typeof def === 'object' ? def : {};
  const x = { transport: transportOf(d), disabled: d.disabled === true, valid: !!(d.command || d.url) };
  if (d.command) {
    x.command = tilde(d.command);
    x.args = (Array.isArray(d.args) ? d.args : []).slice(0, 20).map(maskArg);
  }
  if (d.url) x.url = maskUrl(d.url);
  if (d.env && typeof d.env === 'object') x.env = secretNames(d.env);
  if (d.headers && typeof d.headers === 'object') x.headers = secretNames(d.headers).map(h => h.name);
  return x;
}
/* 冲突只比结构不比凭据值：env/header 按键名排序，url 已掩码；两个 key 不同 token 不算配置冲突 */
function conflictReasons(defs) {
  const rows = defs.map(function (d) {
    const x = maskedDef(d);
    return {
      transport: x.transport,
      command: x.command || '',
      args: JSON.stringify(x.args || []),
      url: x.url || '',
      env: JSON.stringify((x.env || []).map(e => e.name).sort()),
      headers: JSON.stringify(x.headers || []),
      disabled: !!x.disabled
    };
  });
  const out = [];
  ['transport', 'command', 'args', 'url', 'env', 'headers', 'disabled'].forEach(function (k) {
    if (new Set(rows.map(r => r[k])).size > 1) out.push(k);
  });
  return out;
}
function viewOf(name, def, srcs, defs) {
  const d = def && typeof def === 'object' ? def : {};
  const transport = transportOf(d);
  const v = {
    name, transport,
    disabled: d.disabled === true,
    sources: srcs.map(s => s.role),
    effective: srcs.some(s => s.effective),
    valid: !!(d.command || d.url)
  };
  if (d.command) {
    v.command = tilde(d.command);
    v.args = (Array.isArray(d.args) ? d.args : []).slice(0, 20).map(maskArg);
    v.exists = config.resolveBin(d.command).exists;
  }
  if (d.url) v.url = maskUrl(d.url);
  if (d.env && typeof d.env === 'object') v.env = secretNames(d.env);
  if (d.headers && typeof d.headers === 'object') v.headers = secretNames(d.headers).map(h => h.name);
  /* 同名多来源：每个 role 一条掩码后明细；同 role 重复定义仍取生效来源那份 */
  if (Array.isArray(defs) && defs.length > 1) {
    const perRole = [], seen = new Set();
    for (const x of defs) if (!seen.has(x.src.role)) { seen.add(x.src.role); perRole.push(x); }
    if (perRole.length > 1) {
      v.variants = perRole.slice(0, 6).map(function (x) {
        return Object.assign({ role: x.src.role, effective: !!x.src.effective }, maskedDef(x.def));
      });
      const reasons = conflictReasons(perRole.map(x => x.def));
      if (reasons.length) { v.conflict = true; v.conflictReason = reasons; }
    }
  }
  return v;
}

/* ---------------- 发现 ---------------- */
/* 同名服务器出现在多处来源时合并为一项，sources 列出全部来源；只要有一处生效即算生效。
 * 定义以生效来源优先（宿主实际加载的那份才是真相）。 */
function discover(cfg) {
  const srcs = sources(cfg);
  const byName = new Map();
  const outSources = srcs.map(s => {
    const r = readSource(s);
    const names = Object.keys(r.servers).filter(n => typeof n === 'string' && n.length <= 80);
    return {
      role: s.role, label: s.label, shown: s.shown, effective: s.effective, writable: s.writable,
      exists: r.exists, count: names.length, error: r.error || null
    };
  });
  for (const s of srcs) {
    const r = readSource(s);
    for (const name of Object.keys(r.servers)) {
      if (!NAME_RE.test(name)) continue;
      const def = r.servers[name];
      const hit = byName.get(name);
      if (!hit) { byName.set(name, { def, srcs: [s], effective: s.effective, defs: [{ src: s, def }] }); continue; }
      hit.srcs.push(s);
      hit.defs.push({ src: s, def });
      /* 生效来源的定义才是宿主实际加载的那份，覆盖先前从非生效来源取到的定义 */
      if (s.effective && !hit.effective) { hit.def = def; hit.effective = true; }
    }
  }
  const servers = Array.from(byName.entries())
    .map(([name, e]) => viewOf(name, e.def, e.srcs, e.defs))
    .sort((a, b) => (a.effective === b.effective ? a.name.localeCompare(b.name) : a.effective ? -1 : 1));
  return {
    sources: outSources,
    servers,
    summary: {
      total: servers.length,
      effective: servers.filter(s => s.effective).length,
      notLoaded: servers.filter(s => !s.effective).length,
      disabled: servers.filter(s => s.disabled).length,
      broken: servers.filter(s => s.valid && s.command && !s.exists).length
    }
  };
}

/* ---------------- 握手 ---------------- */
function rpc(method, id, params) {
  return JSON.stringify(Object.assign({ jsonrpc: '2.0', method }, id == null ? {} : { id }, params ? { params } : {}));
}
/* 逐行取 JSON-RPC 响应：子进程常混入告警文本（dws 就会打嵌套 Skill 提示），非 JSON 行直接跳过 */
function pickMsg(buf, id) {
  const lines = String(buf).split('\n');
  for (const ln of lines) {
    const t = ln.replace(/^data:\s*/, '').trim();
    if (!t || t[0] !== '{') continue;
    try {
      const j = JSON.parse(t);
      if (j && (id == null || j.id === id)) return j;
    } catch (e) { /* 非 JSON 行 */ }
  }
  return null;
}
function errNote(j, fallback) {
  const m = j && j.error && (j.error.message || j.error.code);
  return String(m || fallback || '').split('\n')[0].slice(0, 200);
}
function handshakeStdio(srv, def, timeoutMs) {
  return new Promise(resolve => {
    const t0 = Date.now();
    let child;
    try {
      child = spawn(untildify(def.command), Array.isArray(def.args) ? def.args.map(String) : [], {
        env: Object.assign({}, process.env, config.childEnv(), def.env || {}),
        cwd: HOME(), stdio: ['pipe', 'pipe', 'pipe']
      });
    } catch (e) {
      resolve({ status: 'down', note: '无法启动：' + String(e.message || e).split('\n')[0], ms: Date.now() - t0 });
      return;
    }
    let out = '', err = '', done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { child.kill('SIGKILL'); } catch (e) { /* 已退出 */ }
      resolve(Object.assign({ ms: Date.now() - t0 }, r));
    };
    const timer = setTimeout(() => finish({
      status: 'down', note: '握手超时（' + timeoutMs + 'ms）' + (err ? '：' + redactTail(err) : '')
    }), timeoutMs);
    child.stdout.on('data', d => {
      out += d.toString();
      if (out.length > 4 * 1024 * 1024) { finish({ status: 'error', note: '输出超限，已中止' }); return; }
      const init = pickMsg(out, 1);
      if (!init) return;
      if (init.error) { finish({ status: 'error', note: errNote(init, 'initialize 失败') }); return; }
      if (!srv._sentList) {
        srv._sentList = true;
        try {
          child.stdin.write(rpc('notifications/initialized', null) + '\n');
          child.stdin.write(rpc('tools/list', 2, {}) + '\n');
        } catch (e) { finish({ status: 'error', note: '写入 stdin 失败' }); }
      }
      const list = pickMsg(out, 2);
      if (list) {
        const tools = ((list.result || {}).tools || []).map(t => String(t.name || '').slice(0, 60)).filter(Boolean);
        finish({
          status: 'ok', toolCount: tools.length, tools: tools.slice(0, 60),
          note: tools.length + ' 个工具',
          server: ((init.result || {}).serverInfo || {}).name || null
        });
      }
    });
    child.stderr.on('data', d => { err += d.toString(); if (err.length > 64 * 1024) err = err.slice(-32 * 1024); });
    child.on('error', e => finish({
      status: 'down',
      note: (e && e.code === 'ENOENT' ? '命令不存在：' + tilde(def.command) : '启动失败：' + String(e.message || e).split('\n')[0])
    }));
    child.on('close', code => {
      const init = pickMsg(out, 1);
      if (init && !init.error) return; /* 等 tools/list 的回调收尾 */
      finish({
        status: 'down',
        note: '进程退出（code ' + code + '）' + (err ? '：' + redactTail(err) : '，未完成 initialize')
      });
    });
    try {
      child.stdin.write(rpc('initialize', 1, { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: CLIENT }) + '\n');
    } catch (e) { finish({ status: 'error', note: '写入 stdin 失败' }); }
  });
}
function redactTail(text) {
  return String(text || '').trim().split('\n').filter(Boolean).slice(-1)[0]
    .replace(/\b([A-Za-z0-9_-]{2,64})=([A-Za-z0-9%+/_.:-]{16,})/g, '$1=***').slice(0, 160);
}
/* Streamable HTTP：响应可能是 JSON 也可能是 SSE；会话头 Mcp-Session-Id 要带到后续请求 */
async function handshakeHttp(srv, def, timeoutMs) {
  const url = String(def.url || '');
  const headers = Object.assign({ 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, def.headers || {});
  let sid = null;
  const call = async (body) => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const h = Object.assign({}, headers);
      if (sid) h['Mcp-Session-Id'] = sid;
      const res = await fetch(url, { method: 'POST', headers: h, body: JSON.stringify(body), signal: ctl.signal });
      const text = await res.text();
      return { status: res.status, text, sid: res.headers.get('mcp-session-id') };
    } finally { clearTimeout(t); }
  };
  const t0 = Date.now();
  try {
    const init = await call({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: CLIENT } });
    if (init.sid) sid = init.sid;
    if (init.status === 401 || init.status === 403) {
      return { status: 'unauthorized', ms: Date.now() - t0, note: 'HTTP ' + init.status + '：需宿主完成授权（OAuth / 网关登录态），命令行握手拿不到' };
    }
    if (init.status === 404 || init.status === 405) {
      return { status: 'down', ms: Date.now() - t0, note: 'HTTP ' + init.status + '：端点不支持 POST initialize（可能是 SSE 传输或地址已变）' };
    }
    if (init.status < 200 || init.status >= 300) {
      return { status: 'down', ms: Date.now() - t0, note: 'HTTP ' + init.status + ' ' + redactTail(init.text) };
    }
    const j = pickMsg(init.text, 1);
    if (!j) return { status: 'error', ms: Date.now() - t0, note: '响应非 JSON-RPC：' + redactTail(init.text) };
    if (j.error) return { status: 'error', ms: Date.now() - t0, note: errNote(j, 'initialize 失败') };
    await call({ jsonrpc: '2.0', method: 'notifications/initialized' }).catch(() => null);
    const list = await call({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    const lj = pickMsg(list.text, 2);
    const tools = lj ? (((lj.result || {}).tools) || []).map(t => String(t.name || '').slice(0, 60)).filter(Boolean) : [];
    return {
      status: 'ok', ms: Date.now() - t0, toolCount: tools.length, tools: tools.slice(0, 60),
      note: tools.length + ' 个工具' + (sid ? ' · 会话已建立' : ''),
      server: ((j.result || {}).serverInfo || {}).name || null
    };
  } catch (e) {
    const msg = String((e && e.message) || e).split('\n')[0];
    const abort = /abort/i.test(msg);
    return { status: 'down', ms: Date.now() - t0, note: abort ? '连接超时（' + timeoutMs + 'ms）' : '连接失败：' + msg.slice(0, 160) };
  }
}
/* 单项握手：disabled / 定义不合法 / stdio 命令缺失都不发请求，直接给结论 */
async function handshake(name, opts) {
  const o = opts || {};
  const disc = o.discover || discover(o.cfg);
  const srv = disc.servers.filter(s => s.name === name)[0];
  if (!srv) return { ok: false, note: '未在任何来源发现该连接器：' + name };
  if (srv.disabled) return { ok: true, name, status: 'disabled', note: '配置里已禁用', checkedAt: nowStamp() };
  if (!srv.valid) return { ok: true, name, status: 'unconfigured', note: '定义缺 command / url', checkedAt: nowStamp() };
  const def = rawDef(name, o.cfg);
  if (!def) return { ok: false, note: '读不到原始定义（来源文件已变更）' };
  if (srv.transport === 'stdio' && !srv.exists) {
    return { ok: true, name, status: 'down', note: '命令不存在：' + srv.command, checkedAt: nowStamp() };
  }
  const timeoutMs = Math.min(Math.max(Number(o.timeoutMs) || 20000, 3000), 120000);
  const r = srv.transport === 'stdio'
    ? await handshakeStdio({ _sentList: false }, def, timeoutMs)
    : await handshakeHttp(srv, def, timeoutMs);
  return Object.assign({ ok: true, name, checkedAt: nowStamp() }, r);
}
function rawDef(name, cfg) {
  for (const s of sources(cfg)) {
    const r = readSource(s);
    if (r.servers && r.servers[name] && typeof r.servers[name] === 'object') return r.servers[name];
  }
  return null;
}
/* 批量握手：并发限流（stdio 会真起进程，不能一把全放）＋ 总预算（超时后不再起新握手，
 * 未轮到的项留 unknown，页面可单独重检）；默认只检生效来源里的项 ＋ 本地已装的 stdio 项
 * （kunpeng-ecid 一类只注册在非生效配置里的连接器同样值得握一次；npx/uvx 要联网拉包，不自动握） */
const REMOTE_RUNNER = /^(npx|uvx|bunx|pnpm|yarn)$/i;
function cheapLocalStdio(s) {
  if (s.transport !== 'stdio' || !s.exists || s.disabled || !s.valid) return false;
  return !REMOTE_RUNNER.test(path.basename(String(s.command || '')).replace(/\.exe$/i, ''));
}
async function checkAll(opts) {
  const o = opts || {};
  const disc = o.discover || discover(o.cfg);
  const targets = disc.servers.filter(s => !s.disabled && s.valid
    && (o.all ? true : (s.effective || (o.includeLocalStdio !== false && cheapLocalStdio(s)))));
  const limit = Math.min(Math.max(Number(o.concurrency) || 3, 1), 8);
  const deadline = Date.now() + Math.min(Math.max(Number(o.budgetMs) || 90000, 5000), 900000);
  const t0 = Date.now();
  const out = [];
  let i = 0;
  const worker = async () => {
    while (i < targets.length) {
      if (Date.now() > deadline) return;
      const srv = targets[i++];
      out.push(await handshake(srv.name, Object.assign({}, o, { discover: disc })));
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, targets.length || 1) }, worker));
  return { checkedAt: nowStamp(), ms: Date.now() - t0, attempted: out.length, skipped: targets.length - out.length, results: out };
}

function nowStamp() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/* ---------------- 按需调用（tools/call） ---------------- */
/* 结果出站：只取 content 里的 text 项；整段是 JSON 就解析成对象（/live 网关直接给页面），
 * 其余给原文。截断保护页面渲染；非 text 项（image 等）不出站。 */
function extractData(rc) {
  const parts = ((rc || {}).content || []).map(c => (c && c.type === 'text' && typeof c.text === 'string' ? c.text : null)).filter(Boolean);
  const text = parts.join('\n').slice(0, 512 * 1024);
  if (!text) return { data: null, text: '' };
  try { return { data: JSON.parse(text), text }; } catch (e) { return { data: null, text }; }
}
const callParams = (tool, args) => ({ name: String(tool || ''), arguments: args && typeof args === 'object' ? args : {} });

/* stdio：每次调用起子进程走 initialize → tools/call 再收尾（P0 口径，常驻池归 P1）。
 * 复用握手的逐行解析（pickMsg，跳过 CLI 混入的告警行）；isError=true 记 error。 */
function callStdio(def, tool, args, timeoutMs) {
  return new Promise(resolve => {
    const t0 = Date.now();
    let child;
    try {
      child = spawn(untildify(def.command), Array.isArray(def.args) ? def.args.map(String) : [], {
        env: Object.assign({}, process.env, config.childEnv(), def.env || {}),
        cwd: HOME(), stdio: ['pipe', 'pipe', 'pipe']
      });
    } catch (e) {
      resolve({ status: 'down', note: '无法启动：' + String(e.message || e).split('\n')[0], ms: Date.now() - t0 });
      return;
    }
    let out = '', err = '', done = false, sentCall = false;
    const finish = r => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { child.kill('SIGKILL'); } catch (e) { /* 已退出 */ }
      resolve(Object.assign({ ms: Date.now() - t0 }, r));
    };
    const timer = setTimeout(() => finish({
      status: 'down', note: '调用超时（' + timeoutMs + 'ms）' + (err ? '：' + redactTail(err) : '')
    }), timeoutMs);
    child.stdout.on('data', d => {
      out += d.toString();
      if (out.length > 4 * 1024 * 1024) { finish({ status: 'error', note: '输出超限，已中止' }); return; }
      const init = pickMsg(out, 1);
      if (!init) return;
      if (init.error) { finish({ status: 'error', note: errNote(init, 'initialize 失败') }); return; }
      if (!sentCall) {
        sentCall = true;
        try {
          child.stdin.write(rpc('notifications/initialized', null) + '\n');
          child.stdin.write(rpc('tools/call', 2, callParams(tool, args)) + '\n');
        } catch (e) { finish({ status: 'error', note: '写入 stdin 失败' }); return; }
      }
      const res = pickMsg(out, 2);
      if (!res) return;
      if (res.error) { finish({ status: 'error', note: errNote(res, 'tools/call 失败') }); return; }
      const rc = res.result || {};
      const { data, text } = extractData(rc);
      if (rc.isError === true) {
        finish({ status: 'error', note: text.split('\n')[0].slice(0, 200) || '工具执行失败', data, text });
        return;
      }
      finish({ status: 'ok', data, text });
    });
    child.stderr.on('data', d => { err += d.toString(); if (err.length > 64 * 1024) err = err.slice(-32 * 1024); });
    child.on('error', e => finish({
      status: 'down',
      note: (e && e.code === 'ENOENT' ? '命令不存在：' + tilde(def.command) : '启动失败：' + String(e.message || e).split('\n')[0])
    }));
    child.on('close', code => {
      if (pickMsg(out, 2)) return; /* 结果已收到，stdout 回调收尾 */
      finish({ status: 'down', note: '进程退出（code ' + code + '）' + (err ? '：' + redactTail(err) : '，未返回工具结果') });
    });
    try {
      child.stdin.write(rpc('initialize', 1, { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: CLIENT }) + '\n');
    } catch (e) { finish({ status: 'error', note: '写入 stdin 失败' }); }
  });
}

/* HTTP：initialize 换 Mcp-Session-Id，同一会话内 tools/call。401/403 如实标 unauthorized
 *（需宿主网关登录态，命令行拿不到）——这正是桥进程与宿主的关键差异点。
 * extraHeaders：/live 网关注入 OAuth Bearer（mcpauth）；与 def.headers 合并，前者优先。 */
async function callHttp(def, tool, args, timeoutMs, extraHeaders) {
  const url = String(def.url || '');
  const headers = Object.assign({ 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, def.headers || {}, extraHeaders || {});
  let sid = null;
  const call = async body => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const h = Object.assign({}, headers);
      if (sid) h['Mcp-Session-Id'] = sid;
      const res = await fetch(url, { method: 'POST', headers: h, body: JSON.stringify(body), signal: ctl.signal });
      const text = await res.text();
      return { status: res.status, text, sid: res.headers.get('mcp-session-id') };
    } finally { clearTimeout(t); }
  };
  const t0 = Date.now();
  try {
    const init = await call({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: CLIENT } });
    if (init.sid) sid = init.sid;
    if (init.status === 401 || init.status === 403) {
      return { status: 'unauthorized', ms: Date.now() - t0, note: 'HTTP ' + init.status + '：需宿主完成授权（OAuth / 网关登录态），命令行拿不到' };
    }
    if (init.status < 200 || init.status >= 300) return { status: 'down', ms: Date.now() - t0, note: 'HTTP ' + init.status + ' ' + redactTail(init.text) };
    const j = pickMsg(init.text, 1);
    if (!j) return { status: 'error', ms: Date.now() - t0, note: '响应非 JSON-RPC：' + redactTail(init.text) };
    if (j.error) return { status: 'error', ms: Date.now() - t0, note: errNote(j, 'initialize 失败') };
    await call({ jsonrpc: '2.0', method: 'notifications/initialized' }).catch(() => null);
    const res = await call({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: callParams(tool, args) });
    if (res.status === 401 || res.status === 403) return { status: 'unauthorized', ms: Date.now() - t0, note: 'HTTP ' + res.status + '：tools/call 阶段被拒' };
    if (res.status < 200 || res.status >= 300) return { status: 'down', ms: Date.now() - t0, note: 'HTTP ' + res.status + ' ' + redactTail(res.text) };
    const lj = pickMsg(res.text, 2);
    if (!lj) return { status: 'error', ms: Date.now() - t0, note: 'tools/call 响应非 JSON-RPC：' + redactTail(res.text) };
    if (lj.error) return { status: 'error', ms: Date.now() - t0, note: errNote(lj, 'tools/call 失败') };
    const rc = lj.result || {};
    const { data, text } = extractData(rc);
    if (rc.isError === true) return { status: 'error', ms: Date.now() - t0, note: text.split('\n')[0].slice(0, 200) || '工具执行失败', data, text };
    return { status: 'ok', ms: Date.now() - t0, data, text };
  } catch (e) {
    const msg = String((e && e.message) || e).split('\n')[0];
    const abort = /abort/i.test(msg);
    return { status: 'down', ms: Date.now() - t0, note: abort ? '连接超时（' + timeoutMs + 'ms）' : '连接失败：' + msg.slice(0, 160) };
  }
}

/* 按需调用：与 handshake 相同的前置判定（disabled / 定义不合法 / stdio 命令缺失不发请求）。
 * 工具白名单（只读等）由 /live 网关层负责，本函数不做工具级鉴权。 */
async function callTool(name, tool, args, opts) {
  const o = opts || {};
  const disc = o.discover || discover(o.cfg);
  const srv = disc.servers.filter(s => s.name === name)[0];
  if (!srv) return { ok: false, note: '未在任何来源发现该连接器：' + name };
  const base = { ok: true, name, tool: String(tool || ''), checkedAt: nowStamp() };
  if (srv.disabled) return Object.assign(base, { status: 'disabled', note: '配置里已禁用' });
  if (!srv.valid) return Object.assign(base, { status: 'unconfigured', note: '定义缺 command / url' });
  const def = rawDef(name, o.cfg);
  if (!def) return { ok: false, note: '读不到原始定义（来源文件已变更）' };
  if (srv.transport === 'stdio' && !srv.exists) return Object.assign(base, { status: 'down', note: '命令不存在：' + srv.command });
  const timeoutMs = Math.min(Math.max(Number(o.timeoutMs) || 30000, 3000), 120000);
  const r = srv.transport === 'stdio'
    ? await callStdio(def, tool, args, timeoutMs)
    : await callHttp(def, tool, args, timeoutMs, o.headers && typeof o.headers === 'object' ? o.headers : null);
  return Object.assign(base, r);
}

/* ---------------- 接入（写入） ---------------- */
/* 只收白名单字段：命令 / 参数 / 环境变量 / URL / 传输类型 / 请求头 / 禁用位。
 * 值原样落宿主配置（那才是它该在的地方），但任何回显都走 viewOf 掩码。 */
function cleanDef(patch) {
  const p = patch && typeof patch === 'object' ? patch : {};
  const out = {};
  const str = (v, max) => typeof v === 'string' && v.length && v.length <= (max || 512) && !/[\0\n\r]/.test(v);
  if (str(p.command, 300)) out.command = p.command.trim();
  if (Array.isArray(p.args)) {
    const a = p.args.slice(0, 30).filter(x => str(x, 512)).map(x => x.trim());
    if (a.length) out.args = a;
  }
  if (str(p.url, 600) && /^https?:\/\//.test(p.url)) out.url = p.url.trim();
  if (str(p.type, 32) && /^(stdio|sse|http|streamableHttp|streamable-http)$/i.test(p.type)) out.type = p.type.trim();
  for (const k of ['env', 'headers']) {
    if (p[k] && typeof p[k] === 'object' && !Array.isArray(p[k])) {
      const o = {};
      for (const [kk, vv] of Object.entries(p[k]).slice(0, 30)) if (str(kk, 100) && str(vv, 2048)) o[kk] = vv;
      if (Object.keys(o).length) out[k] = o;
    }
  }
  if (typeof p.disabled === 'boolean') out.disabled = p.disabled;
  return out;
}
function backupFile(src) {
  const dir = path.join(config.paths().home, 'backup');
  config.ensureDir(dir);
  const base = path.basename(src.file).replace(/\.json$/, '');
  const d = new Date(), p = n => String(n).padStart(2, '0');
  const ts = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return path.join(dir, `${base}-${src.role}-${ts}.json`);
}
/* 把已注册在某来源的连接器原样接入另一来源（典型：kunpeng-ecid 只注册在 ~/.qoder/mcp.json，
 * 复制进生效的 settings.json 宿主才会加载它）。定义在后端进程内直接搬运，不经页面往返——
 * 页面只拿到掩码视图，真值（env / headers / url query）永远不出后端。 */
function copyDef(fromRole, name, cfg) {
  const src = sources(cfg).filter(s => s.role === fromRole)[0];
  if (!src) return null;
  const def = (readSource(src).servers || {})[name];
  return def && typeof def === 'object' && !Array.isArray(def) ? def : null;
}
/* 写入：读原文 → 备份 → 只改 mcpServers.<name> → 原子写（保留原权限）→ 回读校验。
 * op: 'set' | 'copy' | 'remove' | 'disable' | 'enable'。宿主文件（role=host）需 config.json mcp.hostWrite=true 才允许。 */
function writeServer(role, name, op, def) {
  const src = sources().filter(s => s.role === role)[0];
  if (!src) return { ok: false, note: '未知来源 role：' + role };
  if (!src.writable) return { ok: false, note: '来源 ' + src.label + ' 未开放写入（config.json 设 mcp.hostWrite=true 后才改宿主配置）' };
  if (!NAME_RE.test(String(name || ''))) return { ok: false, note: '连接器名不合法（1–80 字符，不含引号与控制符）' };
  if (src.kind === 'file' && !fs.existsSync(src.file)) return { ok: false, note: '来源文件不存在：' + src.shown };
  let origText;
  try { origText = fs.readFileSync(src.file, 'utf8'); } catch (e) { return { ok: false, note: '来源文件读不到：' + String(e.message || e).split('\n')[0] }; }
  const doc = config.readJson(src.file);
  if (doc == null) return { ok: false, note: '来源文件 JSON 非法，拒绝写入（避免覆盖宿主配置）：' + src.shown };

  let payload = null;
  if (op === 'set') {
    payload = cleanDef(def);
    if (!payload.command && !payload.url) return { ok: false, note: '定义需要 command（stdio）或 url（HTTP/SSE）其一' };
  } else if (op === 'copy') {
    const from = String((def || {}).fromRole || '');
    if (from === role) return { ok: false, note: '来源与目标是同一处，无需接入' };
    payload = copyDef(from, name);
    if (!payload) return { ok: false, note: '来源「' + (from || '未指定') + '」里没有这个连接器，无法接入：' + name };
  }

  const node = src.dot.split('.');
  let cur = doc;
  for (let i = 0; i < node.length - 1; i++) {
    if (cur[node[i]] == null || typeof cur[node[i]] !== 'object') cur[node[i]] = {};
    cur = cur[node[i]];
  }
  const leaf = node[node.length - 1];
  if (cur[leaf] == null || typeof cur[leaf] !== 'object') cur[leaf] = {};
  const existed = Object.prototype.hasOwnProperty.call(cur[leaf], name);
  if (op === 'remove') {
    if (!existed) return { ok: false, note: '该来源里没有这个连接器：' + name };
    delete cur[leaf][name];
  } else if (op === 'disable' || op === 'enable') {
    if (!existed) return { ok: false, note: '该来源里没有这个连接器：' + name };
    if (op === 'enable') delete cur[leaf][name].disabled;
    else cur[leaf][name].disabled = true;
  } else if (op === 'copy') {
    /* 原样搬运：来源文件里的扩展键（宿主自有字段）一并保留，不做白名单裁剪 */
    cur[leaf][name] = JSON.parse(JSON.stringify(payload));
  } else {
    /* 保留旧定义里工作台不认识的键（宿主可能有自己的扩展字段），只覆盖白名单字段 */
    cur[leaf][name] = Object.assign({}, existed ? cur[leaf][name] : {}, payload);
  }

  const bak = backupFile(src);
  try { fs.writeFileSync(bak, origText, { encoding: 'utf8', mode: 0o600 }); } catch (e) { return { ok: false, note: '备份失败，已中止写入：' + String(e.message || e).split('\n')[0] }; }
  try { atomicWriteKeepMode(src.file, JSON.stringify(doc, null, 2)); } catch (e) { return { ok: false, note: '写入失败：' + String(e.message || e).split('\n')[0], backup: tilde(bak) }; }
  const back = config.readJson(src.file);
  const ok = back != null;
  const leafNow = ok ? src.dot.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), back) : null;
  const verb = { remove: '已移除', copy: '已接入', disable: '已禁用', enable: '已启用' };
  return {
    ok, op, role, name, existed,
    note: ok
      ? (verb[op] || (existed ? '已更新' : '已新增')) + '（写前备份 ' + tilde(bak) + '）'
      : '回读校验失败，请从备份恢复：' + tilde(bak),
    backup: tilde(bak),
    server: ok && op !== 'remove' ? viewOf(name, (leafNow || {})[name] || {}, [src]) : null
  };
}
/* 原子写但保留原文件权限：宿主配置（~/.qoder/settings.json）不该被工作台改成 0600；
 * OW_HOME 内的文件仍走 config.secureWrite 的 0600 口径。 */
function atomicWriteKeepMode(fp, text) {
  if (fp.indexOf(config.paths().home) === 0) { config.secureWrite(fp, text); return; }
  let mode = 0o644;
  try { mode = fs.statSync(fp).mode & 0o777; } catch (e) { /* 新文件用默认 */ }
  const tmp = fp + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, text, { encoding: 'utf8', mode });
  fs.renameSync(tmp, fp);
}
/* 页面「复制配置片段」：给出可直接粘进宿主配置的 JSON（凭据位留占位符，不回填真值） */
function snippet(name, cfg) {
  const def = rawDef(name, cfg);
  if (!def) return null;
  const o = {};
  if (def.command) { o.command = def.command; if (Array.isArray(def.args)) o.args = def.args; }
  if (def.url) o.url = maskUrl(def.url);
  if (def.type) o.type = def.type;
  if (def.env && typeof def.env === 'object') { o.env = {}; for (const k of Object.keys(def.env)) o.env[k] = SECRET_KEY.test(k) ? '<YOUR_' + k.toUpperCase().replace(/[^A-Z0-9]/g, '_') + '>' : def.env[k]; }
  if (def.headers && typeof def.headers === 'object') { o.headers = {}; for (const k of Object.keys(def.headers)) o.headers[k] = '<YOUR_' + k.toUpperCase().replace(/[^A-Z0-9]/g, '_') + '>'; }
  return JSON.stringify({ mcpServers: { [name]: o } }, null, 2);
}

module.exports = {
  sources, discover, handshake, checkAll, callTool, writeServer, snippet, cheapLocalStdio, copyDef,
  maskUrl, maskArg, maskKV, transportOf, cleanDef, viewOf, redactTail, nowStamp, rawDef
};
