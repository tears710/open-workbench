'use strict';
/*
 * Open Workbench · MCP 网关 OAuth（okr-public / crs-demand-mcp 均为 Bearer 保护资源）
 *
 * RFC 9728 发现链：401 的 WWW-Authenticate 给 resource_metadata → authorization_servers →
 * AS 元数据（authorization_endpoint / token_endpoint / registration_endpoint）。
 * 流程：DCR 动态注册（一次性）→ authorization_code + S256 PKCE，127.0.0.1 回环收 code，
 *       浏览器完成一次内网 SSO 授权 → token 落盘 0600，refresh_token 自动续期。
 *
 * 红线：client_secret / access_token / refresh_token 只落 OW_HOME/mcp-tokens/（0600），
 *       任何视图/日志只出掩码与过期时间；PKCE verifier 与 state 单次用后即弃。
 * 实测（2026-10-11 spike）：两家 DCR 均开放；authx 另支持 device_code 流（备用，未启用）。
 */
const crypto = require('crypto');
const http = require('http');
const path = require('path');
const config = require('../config');

const CALLBACK_PORT = 8797;
const OPEN_TIMEOUT = 15000;

function dir() { return path.join(config.paths().home, 'mcp-tokens'); }
const safeName = s => String(s || '').replace(/[^\w.-]+/g, '_').replace(/^\.+/, '').slice(0, 60) || 'server';
const clientPath = server => path.join(dir(), safeName(server) + '.client.json');
const tokenPath = server => path.join(dir(), safeName(server) + '.token.json');
const metaPath = server => path.join(dir(), safeName(server) + '.meta.json');
const readJson = fp => { try { return JSON.parse(require('fs').readFileSync(fp, 'utf8')); } catch (e) { return null; } };
const write0600 = (fp, obj) => config.secureWrite(fp, JSON.stringify(obj, null, 2));

const b64url = buf => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function pkcePair() {
  const verifier = b64url(crypto.randomBytes(32));
  return { verifier, challenge: b64url(crypto.createHash('sha256').update(verifier).digest()) };
}
function newState() { return b64url(crypto.randomBytes(16)); }

async function fetchJson(url, opts, timeoutMs) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs || OPEN_TIMEOUT);
  try {
    const res = await fetch(url, Object.assign({ signal: ctl.signal }, opts || {}));
    const text = await res.text();
    let j = null;
    try { j = JSON.parse(text); } catch (e) { /* 非 JSON */ }
    return { status: res.status, headers: res.headers, json: j, text: text.slice(0, 400) };
  } finally { clearTimeout(t); }
}

/* ---------------- RFC 9728 发现 ---------------- */
/* 解析 401 响应的 WWW-Authenticate: Bearer resource_metadata="…" */
function resourceMetaFrom(headers) {
  const w = String((headers && headers.get('www-authenticate')) || '');
  const m = /resource_metadata="([^"]+)"/.exec(w);
  return m ? m[1] : null;
}
/* serverUrl → {resource, asUrl, as}；结果落盘缓存（metaPath），force 重发现。
 * 兜底：无 401 头时试 serverUrl 原点与同路径两种 well-known；再不行按「原点即 AS」猜。 */
async function discover(serverUrl, opts) {
  const o = opts || {};
  const cacheKey = safeName(new URL(serverUrl).host + new URL(serverUrl).pathname);
  if (!o.force) {
    const c = readJson(metaPath(cacheKey));
    if (c && c.as && (!o.maxAgeMs || Date.now() - c.at < o.maxAgeMs)) return c;
  }
  let resourceMeta = null;
  const probe = await fetchJson(serverUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'open-workbench', version: '2.0.0' } } }) });
  if (probe.status === 401) {
    const rmUrl = resourceMetaFrom(probe.headers);
    if (rmUrl) {
      const r = await fetchJson(rmUrl);
      if (r.status === 200 && r.json) resourceMeta = r.json;
    }
  }
  const servers = (resourceMeta && resourceMeta.authorization_servers) || [];
  const asUrl = servers[0] || new URL('/', serverUrl).origin;
  const asRes = await fetchJson(new URL('.well-known/oauth-authorization-server', asUrl).href);
  if (asRes.status !== 200 || !asRes.json || !asRes.json.authorization_endpoint) {
    throw Object.assign(new Error('授权服务器元数据不可读：' + asUrl), { code: 'meta' });
  }
  const meta = { at: Date.now(), resource: (resourceMeta && resourceMeta.resource) || null, asUrl, as: asRes.json };
  write0600(metaPath(cacheKey), meta);
  return meta;
}

/* ---------------- DCR 动态注册（一次性） ---------------- */
async function ensureClient(serverUrl, meta) {
  const hostKey = safeName(new URL(serverUrl).host + new URL(serverUrl).pathname);
  const existing = readJson(clientPath(hostKey));
  if (existing && existing.client_id) return existing;
  const regUrl = meta.as.registration_endpoint;
  if (!regUrl) throw Object.assign(new Error('授权服务器未开放动态注册'), { code: 'dcr' });
  const body = {
    client_name: 'open-workbench-bridge',
    redirect_uris: ['http://127.0.0.1:' + CALLBACK_PORT + '/callback'],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'client_secret_post'
  };
  if (meta.resource) body.resource = meta.resource;
  const r = await fetchJson(regUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (r.status >= 300 || !r.json || !r.json.client_id) {
    throw Object.assign(new Error('DCR 失败：HTTP ' + r.status + ' ' + r.text.slice(0, 120)), { code: 'dcr' });
  }
  const client = Object.assign({ at: new Date().toISOString(), hostKey }, r.json);
  write0600(clientPath(hostKey), client);
  return client;
}

/* ---------------- 授权码 + PKCE（回环回调） ---------------- */
/* 返回 {authUrl, done}：done 在回调收到 code 并换到 token 后 resolve。
 * open=true 时自动拉系统浏览器；测试/CLI 传 open=false 自己打开 authUrl。 */
async function authorize(serverUrl, opts) {
  const o = opts || {};
  const meta = await discover(serverUrl, { force: o.force === true });
  const client = await ensureClient(serverUrl, meta);
  const pk = pkcePair();
  const state = newState();
  const redirect = 'http://127.0.0.1:' + CALLBACK_PORT + '/callback';
  const q = new URLSearchParams({
    response_type: 'code', client_id: client.client_id, redirect_uri: redirect,
    state, code_challenge: pk.challenge, code_challenge_method: 'S256'
  });
  if (client.scope) q.set('scope', client.scope);
  if (meta.resource) q.set('resource', meta.resource);
  const authUrl = meta.as.authorization_endpoint + '?' + q.toString();

  let done, finish;
  done = new Promise((resolve, reject) => { finish = { resolve, reject }; });
  done.catch(() => { /* 标记已处理：授权中断（超时/端口占用）时调用方可能已不再 await */ });
  const guard = setTimeout(() => {
    finish.reject(Object.assign(new Error('授权超时（未在浏览器完成登录）'), { code: 'timeout' }));
    try { srv.close(); } catch (e) { /* 已关 */ }
  }, Math.min(Math.max(Number(o.timeoutMs) || 300000, 30000), 900000));

  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname !== '/callback') { res.writeHead(404); res.end(); return; }
    const err = u.searchParams.get('error');
    const code = u.searchParams.get('code');
    if (u.searchParams.get('state') !== state) {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<meta charset="utf-8">state 不匹配，授权中止（防 CSRF）');
      finish.reject(Object.assign(new Error('回调 state 不匹配'), { code: 'state' }));
      clearTimeout(guard);
      srv.close();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<meta charset="utf-8"><body style="font-family:sans-serif;text-align:center;padding-top:4em"><h2>✓ 授权完成</h2>请回到 Open Workbench 继续。</body>');
    srv.close();
    clearTimeout(guard);
    exchange(code, pk.verifier, client, meta, redirect).then(
      t => finish.resolve(t),
      e => finish.reject(e)
    );
  });

  await new Promise((resolve, reject) => {
    srv.once('error', e => reject(Object.assign(new Error('回环端口 ' + CALLBACK_PORT + ' 不可用：' + e.message), { code: 'port' })));
    srv.listen(CALLBACK_PORT, '127.0.0.1', resolve);
  });

  if (o.open !== false) {
    const { spawn } = require('child_process');
    const opener = process.platform === 'darwin' ? 'open' : (process.platform === 'win32' ? 'cmd' : 'xdg-open');
    const args = process.platform === 'win32' ? ['/c', 'start', '', authUrl] : [authUrl];
    const kid = spawn(opener, args, { stdio: 'ignore', detached: true });
    kid.on('error', () => { /* 打不开就让用户手动访问 authUrl */ });
    kid.unref();
  }
  return { authUrl, done };
}

/* ---------------- token 交换 / 刷新 / 读取 ---------------- */
async function exchange(code, verifier, client, meta, redirect) {
  const body = {
    grant_type: 'authorization_code', code, redirect_uri: redirect,
    client_id: client.client_id, client_secret: client.client_secret, code_verifier: verifier
  };
  if (meta.resource) body.resource = meta.resource;
  const r = await fetchJson(meta.as.token_endpoint, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() }, 30000);
  if (r.status >= 300 || !r.json || !r.json.access_token) {
    throw Object.assign(new Error('token 交换失败：HTTP ' + r.status + ' ' + (r.text || '').slice(0, 120)), { code: 'token' });
  }
  const tok = {
    at: new Date().toISOString(),
    hostKey: client.hostKey,
    access_token: r.json.access_token,
    token_type: r.json.token_type || 'Bearer',
    refresh_token: r.json.refresh_token || null,
    expires_at: Date.now() + (Number(r.json.expires_in) || 3600) * 1000,
    scope: r.json.scope || client.scope || null
  };
  write0600(tokenPath(client.hostKey), tok);
  return tok;
}

async function refresh(serverUrl, meta) {
  const hostKey = safeName(new URL(serverUrl).host + new URL(serverUrl).pathname);
  const client = readJson(clientPath(hostKey));
  const tok = readJson(tokenPath(hostKey));
  if (!client || !tok || !tok.refresh_token) return null;
  const body = {
    grant_type: 'refresh_token', refresh_token: tok.refresh_token,
    client_id: client.client_id, client_secret: client.client_secret
  };
  if (meta && meta.resource) body.resource = meta.resource;
  const r = await fetchJson(meta.as.token_endpoint, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() }, 30000);
  if (r.status >= 300 || !r.json || !r.json.access_token) return null;
  const next = Object.assign({}, tok, {
    at: new Date().toISOString(),
    access_token: r.json.access_token,
    refresh_token: r.json.refresh_token || tok.refresh_token,
    expires_at: Date.now() + (Number(r.json.expires_in) || 3600) * 1000
  });
  write0600(tokenPath(hostKey), next);
  return next;
}

/* 网关用：返回 {authorization: 'Bearer …'}；无效且刷新失败 → 抛 {code:'need_auth'}（让网关回 401 口径） */
async function authHeaders(serverUrl) {
  const hostKey = safeName(new URL(serverUrl).host + new URL(serverUrl).pathname);
  const tok = readJson(tokenPath(hostKey));
  if (tok && tok.access_token && Date.now() < tok.expires_at - 30000) {
    return { authorization: tok.token_type + ' ' + tok.access_token };
  }
  try {
    const meta = await discover(serverUrl, {});
    const next = await refresh(serverUrl, meta);
    if (next && next.access_token) return { authorization: next.token_type + ' ' + next.access_token };
  } catch (e) { /* 元数据不可达按未授权处理 */ }
  throw Object.assign(new Error('该数据面尚未完成 OAuth 授权（一次性浏览器登录）'), { code: 'need_auth', server: serverUrl });
}

/* 状态视图（页面/CLI）：只出掩码与过期时间，绝不含 token 本体 */
function status(serverUrl) {
  const hostKey = safeName(new URL(serverUrl).host + new URL(serverUrl).pathname);
  const client = readJson(clientPath(hostKey));
  const tok = readJson(tokenPath(hostKey));
  return {
    ok: true,
    registered: !!(client && client.client_id),
    authorized: !!(tok && tok.access_token && Date.now() < tok.expires_at),
    expiresAt: tok ? new Date(tok.expires_at).toISOString() : null,
    scope: (tok && tok.scope) || (client && client.scope) || null
  };
}
function deauthorize(serverUrl) {
  const hostKey = safeName(new URL(serverUrl).host + new URL(serverUrl).pathname);
  const fs = require('fs');
  let removed = 0;
  for (const fp of [tokenPath(hostKey), clientPath(hostKey)]) {
    try { fs.unlinkSync(fp); removed++; } catch (e) { /* 不存在 */ }
  }
  return { ok: true, removed };
}

module.exports = { discover, ensureClient, authorize, authHeaders, status, deauthorize, CALLBACK_PORT, safeName };
