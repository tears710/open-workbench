#!/usr/bin/env node
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const ROOT = path.join(__dirname, '../../..');
const config = readJson(path.join(ROOT, 'tools/lifecycle.json')) || {};
const cfg = config.presales || config;

function readJson(fp) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; } }
function stamp() { return new Date().toISOString(); }
function dwsBin() {
  /* 设置页 bins.dws 经 childEnv 注入 DWS_BIN；OW_DWS_BIN 为旧别名兼容 */
  const bins = [process.env.DWS_BIN || process.env.OW_DWS_BIN, path.join(os.homedir(), '.qoder/bin/dws')].filter(Boolean);
  return bins.find(function (p) { try { fs.accessSync(p, fs.constants.X_OK); return true; } catch (e) { return false; } }) || null;
}
function run(bin, args, timeout) {
  return new Promise(function (resolve) {
    execFile(bin, args, { cwd: ROOT, timeout: timeout || 45000, maxBuffer: 12 * 1024 * 1024 }, function (err, stdout, stderr) {
      if (err) {
        /* dws shim 把 error envelope 打在 stderr，取末行人话并跳过 JSON 收尾的纯括号行 */
        const lines = String(stderr || '').trim().split('\n').map(function (s) { return s.trim(); })
          .filter(function (s) { return s && !/^[}\])],?$/.test(s); });
        return resolve({ ok: false, note: (lines[lines.length - 1] || err.message || '执行失败').slice(0, 300) });
      }
      try { resolve({ ok: true, data: JSON.parse(stdout) }); } catch (e) { resolve({ ok: false, note: 'JSON 解析失败' }); }
    });
  });
}
/* 端点 Basic Auth：ep.cred 为 credctl 加密条目名（同 ops.llm.cred 口径）。
 * 凭据只活在本进程内存，快照仅落 mode 与条目名——值不入页面、不入快照、不入 git。 */
function endpointAuth(ep) {
  if (!ep || !ep.cred) return { mode: 'none', name: '' };
  let item = null;
  try { item = require(path.join(ROOT, 'tools/credctl.js')).get(ep.cred); } catch (e) { item = null; }
  if (!item || !item.user) return { mode: 'missing', name: ep.cred };
  return { mode: 'basic', name: ep.cred, header: 'Basic ' + Buffer.from(item.user + ':' + String(item.password || '')).toString('base64') };
}
async function probeEndpoint(ep) {
  const auth = endpointAuth(ep);
  const tail = { auth: auth.mode, cred: auth.name };
  let url = ep.url;
  if (url === 'auto') {
    const snap = readJson(path.join(ROOT, 'data/data.json')) || {};
    const daemon = (snap.daemons || {}).qoderwake || {};
    url = daemon.url || 'http://127.0.0.1:19820';
    if (daemon.status !== 'ok') return Object.assign({ id: ep.id, t: ep.t, url, status: 'down', embeddable: true, note: daemon.note || '本地 daemon 离线' }, tail);
  }
  if (!url) return Object.assign({ id: ep.id, t: ep.t, url: '', status: 'unconfigured', embeddable: false, note: '尚未配置地址' }, tail);
  try {
    const ctrl = new AbortController(), timer = setTimeout(function () { ctrl.abort(); }, 4000);
    const res = await fetch(url, { method: 'GET', redirect: 'manual', signal: ctrl.signal, headers: auth.header ? { Authorization: auth.header } : undefined });
    clearTimeout(timer);
    const xfo = res.headers.get('x-frame-options') || '';
    const csp = res.headers.get('content-security-policy') || '';
    const blocked = /deny|sameorigin/i.test(xfo) || /frame-ancestors\s+['"]?none|frame-ancestors\s+['"]?self/i.test(csp);
    /* 带凭据仍 401/403 = 凭据失效（可行动）；未配凭据时 401/403 只说明认证门在，仍算可达 */
    const denied = auth.mode === 'basic' && (res.status === 401 || res.status === 403);
    const note = denied ? 'Basic Auth 被拒（credctl ' + auth.name + ' 需更新）'
      : blocked ? '响应头禁止 iframe 嵌入'
        : auth.mode === 'basic' ? '端点可达 · Basic Auth 通过'
          : auth.mode === 'missing' ? '端点可达 · credctl 缺 ' + auth.name + ' 条目' : '端点可达';
    return Object.assign({ id: ep.id, t: ep.t, url, status: denied || res.status >= 500 ? 'degraded' : 'ok', http: res.status, embeddable: !blocked, note }, tail);
  } catch (e) {
    return Object.assign({ id: ep.id, t: ep.t, url, status: 'down', embeddable: true, note: String(e.message || e).split('\n')[0] }, tail);
  }
}
function obsidianVault() {
  const ocfg = cfg.obsidian || config.obsidian || {};
  if (ocfg.vault) return path.resolve(String(ocfg.vault).replace(/^~/, os.homedir()));
  const reg = readJson(path.join(os.homedir(), 'Library/Application Support/obsidian/obsidian.json')) || {};
  const first = Object.values(reg.vaults || {}).find(function (v) { return v && v.path; });
  return first && first.path;
}
function scanObsidian() {
  const ocfg = cfg.obsidian || config.obsidian || {}, vault = obsidianVault();
  if (!vault || !fs.existsSync(vault)) return { status: 'unconfigured', note: '未发现 Obsidian vault', vault: '', notes: [] };
  const roots = (ocfg.dirs || []).length ? ocfg.dirs.map(function (d) { return path.join(vault, d); }) : [vault];
  const max = Math.max(1, Math.min(+ocfg.max || 200, 1000)), notes = [];
  function walk(dir, depth) {
    if (notes.length >= max || depth > 8) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    entries.forEach(function (entry) {
      if (notes.length >= max || entry.name.startsWith('.')) return;
      const fp = path.join(dir, entry.name);
      if (entry.isDirectory()) return walk(fp, depth + 1);
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) return;
      try {
        const stat = fs.statSync(fp), rel = path.relative(vault, fp).replace(/\\/g, '/');
        const head = fs.readFileSync(fp, 'utf8').slice(0, 4096);
        const tags = [];
        const front = head.match(/^---\s*\n([\s\S]*?)\n---/);
        if (front) {
          const one = front[1].match(/^tags:\s*\[([^\]]*)\]/m);
          if (one) one[1].split(',').forEach(function (x) { const t = x.trim().replace(/^['"]|['"]$/g, ''); if (t) tags.push(t); });
        }
        notes.push({ title: entry.name.replace(/\.md$/i, ''), path: rel, mtime: stat.mtime.toISOString(), tags: tags.slice(0, 12) });
      } catch (e) { /* 单文件失败不阻断 */ }
    });
  }
  roots.forEach(function (root) { walk(root, 0); });
  notes.sort(function (a, b) { return String(b.mtime).localeCompare(String(a.mtime)); });
  return { status: 'ok', vault, name: path.basename(vault), count: notes.length, notes: notes.slice(0, max) };
}
function extractData(j) { return j && j.data && j.data.data ? j.data.data : (j && j.data) || j || {}; }
/* 桥内 bins.dws 指向 QoderWork shim（esa 恒拒新版二进制），wiki 只有旧版 space/node 原子命令；
 * 新版 +space-list 等在 shim 上 unknown flag。旧版 50 条/页，逐游标取完，条数与页数双上限 */
function rowsOf(d, keys) { for (let i = 0; i < keys.length; i++) if (Array.isArray(d[keys[i]])) return d[keys[i]]; return []; }
function nextOf(d) { return d && d.hasMore && d.nextPageToken ? String(d.nextPageToken) : ''; }
async function dwsPaged(bin, args, keys, cap) {
  const out = [];
  for (let i = 0, cursor = ''; i < 12 && out.length < cap; i++) {
    const r = await run(bin, cursor ? args.concat(['--cursor', cursor]) : args, 60000);
    if (!r.ok) { if (!out.length) throw new Error(r.note); break; }
    const d = extractData(r.data);
    out.push(...rowsOf(d, keys));
    const next = nextOf(d);
    if (!next || next === cursor) break;
    cursor = next;
  }
  return out.slice(0, cap);
}
async function scanDingWiki() {
  const bin = dwsBin(), wcfg = cfg.dingWiki || config.dingWiki || {}, max = Math.max(1, Math.min(+wcfg.max || 200, 500));
  if (!bin) return { status: 'unconfigured', note: '未找到 DWS CLI', spaces: [], nodes: [] };
  let rows;
  try {
    rows = await dwsPaged(bin, ['wiki', 'space', 'list', '--type', 'orgWikiSpace', '--limit', '50', '-f', 'json'], ['spaces', 'wikiSpaces'], Math.min(max, 200));
  } catch (e) { return { status: 'degraded', note: String(e.message || e).slice(0, 300), spaces: [], nodes: [] }; }
  const requested = wcfg.spaces || [];
  const spaces = requested.length ? rows.filter(function (s) { return requested.indexOf(s.workspaceId) >= 0 || requested.indexOf(s.name) >= 0; }) : rows.slice(0, 5);
  const nodes = [];
  for (const space of spaces) {
    const items = await dwsPaged(bin, ['wiki', 'node', 'list', '--workspace', String(space.workspaceId), '--limit', '50', '-f', 'json'], ['nodes', 'items'], max - nodes.length);
    items.forEach(function (n) {
      nodes.push({ workspaceId: space.workspaceId, space: space.name, nodeId: n.nodeId || n.id, title: n.name || n.title || '未命名', url: n.url || n.docUrl || space.spaceUrl || space.url || '' });
    });
    if (nodes.length >= max) break;
  }
  return { status: 'ok', via: bin, count: nodes.length, spaces: spaces.map(function (s) { return { id: s.workspaceId, name: s.name, url: s.spaceUrl || s.url || '' }; }), nodes: nodes.slice(0, max) };
}

(async function () {
  const endpointsCfg = ((cfg.wake || config.wake || {}).endpoints) || [
    { id: 'local', t: '本地', url: 'auto' },
    { id: 'ecs', t: 'ECS', url: '' },
    { id: 'macmini', t: 'MacMini', url: '' }
  ];
  const endpoints = await Promise.all(endpointsCfg.map(probeEndpoint));
  const obsidian = scanObsidian();
  const dingWiki = await scanDingWiki();
  /* 顶层状态取子源最差：未配置的子源不算活跃；down/error 全占 → error，否则降一档 degraded */
  const subs = [].concat(
    endpoints.map(function (e) { return (e && e.url) ? e.status : null; }),
    [obsidian.status === 'unconfigured' ? null : obsidian.status,
     dingWiki.status === 'unconfigured' ? null : dingWiki.status]
  ).filter(Boolean);
  const bad = subs.filter(function (s) { return s === 'down' || s === 'error'; });
  const status = bad.length ? (bad.length === subs.length ? 'error' : 'degraded')
    : subs.indexOf('degraded') >= 0 ? 'degraded' : 'ok';
  process.stdout.write(JSON.stringify({ fetchedAt: stamp(), status, endpoints, obsidian, dingWiki }));
})().catch(function (e) { console.error(e.stack || e); process.exit(1); });
