'use strict';
/*
 * Open Workbench · MCP 服务协议层（JSON-RPC 2.0 帧 + 会话，传输无关）
 *
 * Streamable HTTP 子集：POST 单端点承载 initialize / notifications/initialized /
 * tools/list / tools/call / ping；DELETE 终结会话（index.js 负责）。GET SSE 第一期
 * 不做（405 + Allow，spec 允许）。与 scripts/lib/mcp.js 客户端口径互为镜像，
 * e2e 自环用同款协议版本。
 *
 * 错误码口径：-32700(parse,400) / -32600(invalid,400) / -32601(未知方法,200) /
 * -32602(参数/未知工具,200) / -32001(会话不存在,404) / -32002(未初始化,400) /
 * -32003(scope 越权,403) / -32004(未授权,401) / -32005(限流,429)。
 * 后两者发生在 JSON-RPC 解析前的 HTTP 层（index.js），仍以 JSON-RPC error body 应答。
 */
const crypto = require('crypto');

const SUPPORTED = ['2024-11-05', '2025-03-26', '2025-06-18'];
const CANONICAL = '2024-11-05';

/* ---------------- 响应构造 ---------------- */
function rpcResult(id, result, headers) {
  return { http: 200, headers: headers || null, body: JSON.stringify({ jsonrpc: '2.0', id, result }) };
}
function rpcError(id, code, message, http, headers) {
  return {
    http: http || 200,
    headers: headers || null,
    body: JSON.stringify({ jsonrpc: '2.0', id: id === undefined ? null : id, error: { code, message } })
  };
}

/* ---------------- 帧解析 ---------------- */
function parseMessage(text) {
  let j;
  try { j = JSON.parse(text); } catch (e) { return { ok: false, code: -32700, http: 400, note: 'Parse error' }; }
  if (Array.isArray(j)) return { ok: false, code: -32600, http: 400, note: 'batch 数组暂不支持' };
  if (!j || typeof j !== 'object') return { ok: false, code: -32600, http: 400, note: 'invalid Request' };
  if (j.jsonrpc !== '2.0' || typeof j.method !== 'string' || !j.method) {
    return { ok: false, code: -32600, http: 400, note: 'invalid Request' };
  }
  if ('id' in j && j.id !== null && typeof j.id !== 'string' && typeof j.id !== 'number') {
    return { ok: false, code: -32600, http: 400, note: 'invalid Request id' };
  }
  return { ok: true, msg: j };
}

/* ---------------- 会话存储 ---------------- */
function sessionStore(opts) {
  const o = opts || {};
  const now = o.now || (() => Date.now());
  const ttlMs = Math.min(Math.max(Number(o.ttlMs) || 30 * 60 * 1000, 60000), 24 * 3600 * 1000);
  const cap = Math.min(Math.max(Number(o.cap) || 512, 16), 4096);
  const map = new Map();
  let sweeper = null;
  function sweep() {
    const t = now();
    for (const [sid, s] of map) if (t - s.at > ttlMs) map.delete(sid);
  }
  function ensureSweeper() {
    if (sweeper) return;
    sweeper = setInterval(sweep, 5 * 60 * 1000);
    if (sweeper.unref) sweeper.unref();
  }
  return {
    get(sid) {
      const s = map.get(sid);
      if (!s) return null;
      if (now() - s.at > ttlMs) { map.delete(sid); return null; }
      s.at = now();
      return s;
    },
    create() {
      sweep();
      ensureSweeper();
      const s = { sid: crypto.randomBytes(16).toString('hex'), ready: false, at: now() };
      map.set(s.sid, s);
      while (map.size > cap) map.delete(map.keys().next().value);
      return s;
    },
    drop(sid) { return map.delete(sid); },
    stop() { if (sweeper) clearInterval(sweeper); sweeper = null; map.clear(); },
    get size() { return map.size; }
  };
}

/* ---------------- 方法分发 ----------------
 * sctx = { sid, sessions, serverInfo, instructions, tools(), lookup(name), run(tool, args) }
 *   tools()  → 已按 key scope 过滤的线上目录 [{name, description, inputSchema}]
 *   lookup() → {tool, allowed} | null（allowed = scope 判定，越权给 403 而非“不存在”）
 *   run()    → Promise<{content:[{type:'text',text}], isError?}>（超时/isError 包装归调用方）
 */
async function dispatch(msg, sctx) {
  const m = msg.method;
  const isReq = 'id' in msg;

  if (m === 'initialize') {
    if (msg.params == null || typeof msg.params !== 'object' || Array.isArray(msg.params)) {
      return rpcError(msg.id, -32602, 'initialize 缺少 params', 200);
    }
    const pv = msg.params.protocolVersion;
    const negotiated = SUPPORTED.indexOf(pv) >= 0 ? pv : CANONICAL;
    const sess = sctx.sessions.create();
    return rpcResult(msg.id, {
      protocolVersion: negotiated,
      capabilities: { tools: { listChanged: false } },
      serverInfo: sctx.serverInfo,
      instructions: sctx.instructions
    }, { 'Mcp-Session-Id': sess.sid });
  }

  if (m === 'notifications/initialized') {
    const sess = sctx.sid ? sctx.sessions.get(sctx.sid) : null;
    if (sess) sess.ready = true;
    return { http: 202, body: null };
  }

  if (!isReq) return { http: 202, body: null }; /* 其余未知通知静默接收 */

  if (m !== 'ping') {
    if (!sctx.sid) return rpcError(msg.id, -32002, '未初始化：请先 initialize', 400);
    const sess = sctx.sessions.get(sctx.sid);
    if (!sess) return rpcError(msg.id, -32001, '会话不存在或已过期，请重新 initialize', 404);
    if (!sess.ready) return rpcError(msg.id, -32002, '会话未完成 initialized 通知', 400);
  }

  if (m === 'ping') return rpcResult(msg.id, {});
  if (m === 'tools/list') return rpcResult(msg.id, { tools: sctx.tools() });
  if (m === 'tools/call') {
    const name = msg.params && msg.params.name;
    if (typeof name !== 'string' || !name) return rpcError(msg.id, -32602, 'tools/call 缺少 name', 200);
    const args = msg.params ? msg.params.arguments : undefined;
    if (args !== undefined && (typeof args !== 'object' || args === null || Array.isArray(args))) {
      return rpcError(msg.id, -32602, 'tools/call arguments 必须是对象', 200);
    }
    const found = sctx.lookup(name);
    if (!found) return rpcError(msg.id, -32602, '未知工具：' + name.slice(0, 80), 200);
    if (!found.allowed) return rpcError(msg.id, -32003, found.reason || ('key 的 scope 不包含 ' + found.tool.scope + '，无权调用 ' + name), 403);
    const r = await sctx.run(found.tool, args || {});
    return rpcResult(msg.id, r);
  }
  return rpcError(msg.id, -32601, '未知方法：' + m.slice(0, 80), 200);
}

module.exports = { SUPPORTED, CANONICAL, parseMessage, dispatch, rpcError, rpcResult, sessionStore };
