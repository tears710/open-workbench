'use strict';
/*
 * Open Workbench · MCP 服务端（模块边界，bridge.js 唯一触点）
 *
 * P1 挂桥路由 POST/DELETE /mcp/service（对 X-Open-Workbench 头豁免，同 /events 先例）——
 * Bearer API KEY 是唯一主门：无 key 401、越权 scope 403、超频 429；enabled='auto' 时
 * 无未吊销 key 即 404 隐藏。浏览器跨源三重拦截：401 / 预检 Allow-Headers 不含
 * Authorization / 非 JSON Content-Type 415。
 * P2 同进程专用 listener：listen(bind, port)（bind/port 来自 config.mcp.service），
 * 主门仍是 API KEY，不依赖回环信任。
 */
const http = require('http');
const config = require('../config');
const keysMod = require('./keys');
const auditMod = require('./audit');
const proto = require('./protocol');
const { buildTools } = require('./tools');

const MAX_BODY = 256 * 1024;
const TOOL_TIMEOUT_MS = 120 * 1000;

function create(opts) {
  const o = opts || {};
  if (!o.livegw) throw new Error('mcpserver: 缺少 livegw');
  const cfg = o.cfg || config.load;
  const redact = o.redact || (s => String(s));
  const keys = o.keys || keysMod;
  const serverInfo = o.serverInfo || { name: 'open-workbench', version: '2.0.0' };
  const instructions = o.instructions
    || 'Open Workbench 数据面：live 通道（客户/OKR/项目/钉钉文档）、静态快照、统一数据目录、知识库检索、日周报、健康元信息、Router-Worker 只读规划；写操作仅限 task scope 的白名单长任务（提交 / 查询 / 取消）。';
  const sessions = o.sessions || proto.sessionStore();
  const auditLog = o.auditLog || auditMod.create({ dir: o.auditDir });
  const tools = buildTools({
    livegw: o.livegw, kb: o.kb, report: o.report, notify: o.notify,
    cfg, redact, root: o.root,
    inbound: o.inbound,
    freshness: o.freshness || (() => ({ ok: false, note: '未接线' })),
    healthState: o.healthState || (() => ({ ok: false, note: '未接线' }))
  });
  const byName = new Map(tools.map(t => [t.name, t]));
  let own = null;

  function serviceEnabled() {
    const svc = ((cfg() || {}).mcp || {}).service || {};
    if (svc.enabled === false) return false;
    if (svc.enabled === true) return true;
    return keys.enabled(); /* auto：有未吊销 key 才开，无则 404 隐藏 */
  }

  function send(res, code, body, headers) {
    const h = Object.assign({}, headers || {});
    if (body != null) h['Content-Type'] = 'application/json';
    if (code === 413 || code === 415) h.Connection = 'close';
    res.writeHead(code, h);
    res.end(body == null ? undefined : body);
  }

  function readRaw(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', d => {
        size += d.length;
        if (size > MAX_BODY) {
          reject(Object.assign(new Error('请求体超过 256KB'), { code: 413 }));
          req.destroy();
          return;
        }
        chunks.push(d);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  function runTool(tool, args) {
    const timeout = new Promise(resolve => {
      const t = setTimeout(() => resolve(null), TOOL_TIMEOUT_MS);
      if (t.unref) t.unref();
    });
    return Promise.race([
      Promise.resolve().then(() => tool.run(args)).catch(e => ({
        content: [{ type: 'text', text: JSON.stringify({ ok: false, note: redact(String((e && e.message) || e)).slice(0, 300) }) }],
        isError: true
      })),
      timeout.then(() => ({
        content: [{ type: 'text', text: JSON.stringify({ ok: false, note: '工具执行超时（120s），请缩小查询范围后重试' }) }],
        isError: true
      }))
    ]);
  }

  /* —— 主路由：enabled(404) → 方法(405) → 鉴权(401) → 限流(429) → DELETE 会话 / POST 协议 → 审计 —— */
  async function route(req, res, ctx) {
    const t0 = Date.now();
    const c = ctx || {};
    const m = c.m || req.method;
    const u = c.u || null;
    const sid = String(req.headers['mcp-session-id'] || '');
    const audit = { k: null, n: null, m: null, t: null, ok: false, http: 0, ms: 0 };
    const done = (code, body, headers) => {
      audit.http = code;
      audit.ms = Date.now() - t0;
      auditLog.append(audit);
      send(res, code, body, headers);
    };

    if (!serviceEnabled()) { res.writeHead(404); res.end(); return; }

    if (m !== 'POST' && m !== 'DELETE') {
      done(405, null, { Allow: 'POST, DELETE' });
      return;
    }

    const auth = String(req.headers.authorization || '');
    let raw = auth.indexOf('Bearer ') === 0 ? auth.slice(7).trim() : '';
    if (!raw && u) raw = String(u.searchParams.get('key') || '').trim();
    const rec = raw ? keys.verify(raw) : null;
    if (!rec) {
      const e = proto.rpcError(null, -32004, 'API KEY 缺失或无效（Authorization: Bearer owk_… 或 ?key=）', 401,
        { 'WWW-Authenticate': 'Bearer realm="open-workbench-mcp"' });
      done(401, e.body, e.headers);
      return;
    }
    audit.k = rec.id;
    audit.n = rec.name;

    if (!keys.allow(rec)) {
      const e = proto.rpcError(null, -32005, '请求过频（每 key 令牌桶限流），请稍后重试', 429, { 'Retry-After': '5' });
      done(429, e.body, e.headers);
      return;
    }

    if (m === 'DELETE') {
      if (!sid) { done(400, null); return; }
      done(sessions.drop(sid) ? 204 : 404, null);
      return;
    }

    let text;
    try { text = await readRaw(req); } catch (e) {
      const code = e.code === 413 ? 413 : 400;
      const r = proto.rpcError(null, -32700, '读取请求体失败', code);
      done(code, r.body, r.headers);
      return;
    }
    const ct = String(req.headers['content-type'] || '');
    if (ct.indexOf('application/json') < 0) {
      done(415, null, { Accept: 'application/json' });
      return;
    }

    const parsed = proto.parseMessage(text);
    if (!parsed.ok) {
      audit.m = null;
      const e = proto.rpcError(null, parsed.code, parsed.note, parsed.http);
      done(parsed.http, e.body, e.headers);
      return;
    }
    audit.m = parsed.msg.method;

    const meta = { isError: false };
    const sctx = {
      sid,
      sessions,
      serverInfo,
      instructions,
      tools: () => tools.filter(t => rec.scopes.indexOf(t.scope) >= 0)
        .map(t => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
      lookup: name => {
        const t = byName.get(name);
        if (!t) return null;
        return { tool: t, allowed: rec.scopes.indexOf(t.scope) >= 0 };
      },
      run: (tool, args) => runTool(tool, args).then(r => {
        meta.isError = r.isError === true;
        audit.t = tool.name;
        return r;
      })
    };

    let out;
    try {
      out = await proto.dispatch(parsed.msg, sctx);
    } catch (e) {
      out = proto.rpcError(parsed.msg.id, -32603, '内部错误：' + redact(String((e && e.message) || e)).slice(0, 200), 500);
    }
    audit.ok = out.http < 400 && !meta.isError;
    done(out.http, out.body, out.headers);
  }

  /* —— P2 专用 listener：同进程独立端口，主门仍是 API KEY —— */
  function listen(bind, port) {
    if (own) return Promise.resolve(own);
    own = http.createServer((req, res) => {
      let u = null;
      try { u = new URL('http://' + String(req.headers.host || '127.0.0.1') + req.url); } catch (e) { /* 无 host */ }
      route(req, res, { m: req.method, u }).catch(() => { try { res.writeHead(500); res.end(); } catch (e2) { /* 已收尾 */ } });
    });
    return new Promise((resolve, reject) => {
      own.once('error', e => { own = null; reject(e); });
      own.listen(port, bind, () => resolve(own));
    });
  }

  function state() {
    const ks = keys.state();
    return {
      enabled: serviceEnabled(),
      path: '/mcp/service',
      tools: tools.length,
      scopes: keys.SCOPES,
      keys: { active: ks.active, revoked: ks.revoked },
      sessions: sessions.size
    };
  }
  function stop() {
    sessions.stop();
    if (own) { own.close(); own = null; }
  }

  return { route, listen, state, stop };
}

module.exports = { create };
