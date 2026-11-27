'use strict';
/*
 * Open Workbench · Qoder Cloud Agents（QCA）适配
 *
 * QCA 只提供 Agent / Environment / Session / Event，不提供机器人身份与群消息；
 * 群消息进出由 channel/dingtalk.js 负责。凭据只从运行节点环境读，不下发浏览器、
 * 不进 system prompt、不进群消息：
 *   OW_QCA_BASE  QCA 网关地址（未配 = 未配置，走降级）
 *   OW_QCA_PAT   服务端 PAT（未配 = 未配置）
 * 未配置时 ready()=false，调用方明确降级为「我确认一下」并转人工，不伪造回答。
 * 单元测试注入 fake()，不依赖真实网络。
 */
const DEF = Object.freeze({ timeoutMs: 20000, maxTurns: 6, model: 'auto' });

function cfgOf(opts) {
  const o = opts || {};
  const base = String(o.base || process.env.OW_QCA_BASE || '').replace(/\/+$/, '');
  const pat = String(o.pat || process.env.OW_QCA_PAT || '');
  return { base: base, pat: pat, timeoutMs: Number(o.timeoutMs) || DEF.timeoutMs, fetch: o.fetch || (typeof fetch === 'function' ? fetch : null) };
}
function ready(opts) {
  const c = cfgOf(opts);
  return !!(c.base && c.pat && c.fetch);
}

async function call(c, method, p, body, timeoutMs) {
  if (!c.base || !c.pat) throw Object.assign(new Error('qca_unconfigured'), { code: 'qca_unconfigured' });
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  const t = ctl ? setTimeout(() => ctl.abort(), timeoutMs || c.timeoutMs) : null;
  try {
    const res = await c.fetch(c.base + p, {
      method: method,
      headers: { Authorization: 'Bearer ' + c.pat, 'Content-Type': 'application/json', 'Idempotency-Key': apiKey() },
      body: body == null ? undefined : JSON.stringify(body),
      signal: ctl ? ctl.signal : undefined
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }
    if (!res.ok) {
      const code = res.status === 401 || res.status === 403 ? 'qca_unauthorized' : (res.status >= 500 ? 'qca_5xx' : 'qca_error');
      throw Object.assign(new Error(code), { code: code, status: res.status, body: (text || '').slice(0, 300) });
    }
    return json;
  } finally {
    if (t) clearTimeout(t);
  }
}
function apiKey() { return 'sa-twin-' + Math.random().toString(16).slice(2) + Date.now().toString(16); }
function pickId(j) { return String((j && (j.id || j.agent_id || j.environment_id || j.session_id)) || ''); }
function pickText(j) {
  const walk = v => {
    if (!v) return '';
    if (typeof v === 'string') return v;
    if (Array.isArray(v)) return v.map(walk).filter(Boolean).join('');
    if (typeof v === 'object') {
      if (typeof v.text === 'string') return v.text;
      if (typeof v.content === 'string') return v.content;
      if (v.content) return walk(v.content);
      if (v.message) return walk(v.message);
      return '';
    }
    return '';
  };
  return walk(j).trim();
}

/* 真实客户端：所有调用都经服务端，浏览器不直连 */
function client(opts) {
  const c = cfgOf(opts);
  return {
    configured: !!(c.base && c.pat),
    async createAgent(a) {
      const j = await call(c, 'POST', '/api/v1/agents', {
        name: a.name, model: a.model || DEF.model, system: a.system || '',
        tools: a.tools || [], metadata: a.metadata || {}
      });
      return { id: pickId(j) };
    },
    async createEnvironment(e) {
      const j = await call(c, 'POST', '/api/v1/environments', {
        name: e.name, config: { type: 'cloud' }, metadata: e.metadata || {}
      });
      return { id: pickId(j) };
    },
    async createSession(s) {
      const j = await call(c, 'POST', '/api/v1/sessions', {
        agent: { id: s.agentId, type: 'agent' },
        environment_id: s.envId,
        metadata: s.metadata || {}
      });
      return { id: pickId(j) };
    },
    async ask(sessionId, text, timeoutMs) {
      await call(c, 'POST', '/api/v1/sessions/' + encodeURIComponent(sessionId) + '/events', {
        events: [{ type: 'user.message', content: [{ type: 'text', text: text }] }]
      }, timeoutMs);
      const j = await call(c, 'GET', '/api/v1/sessions/' + encodeURIComponent(sessionId) + '/events', null, timeoutMs);
      const list = (j && (j.events || j.data)) || [];
      const answer = list.filter(e => e && /assistant|message/.test(String(e.type || e.role || ''))).map(pickText).filter(Boolean).pop() || pickText(j);
      return { ok: true, answer: answer, tokens: Number((j && j.usage && j.usage.total_tokens) || 0) };
    },
    async models() {
      const j = await call(c, 'GET', '/api/v1/cloud/models', null, 10000);
      return (j && (j.models || j.data)) || [];
    }
  };
}

/* fake：单元测试与本地 dry-run 用；respond(ctx) 返回 {answer, tokens, toolCalls} 或抛错 */
function fake(respond, opts) {
  const o = opts || {};
  let n = 0;
  const sessions = new Map();
  return {
    configured: true,
    fake: true,
    calls: [],
    async createAgent(a) { n++; this.calls.push(['agent', a]); return { id: 'agent_fake_' + n }; },
    async createEnvironment(e) { n++; this.calls.push(['env', e]); return { id: 'env_fake_' + n }; },
    async createSession(s) {
      n++;
      const id = 'sess_fake_' + n;
      sessions.set(id, { agentId: s.agentId, envId: s.envId, messages: [] });
      this.calls.push(['session', s]);
      return { id: id };
    },
    async ask(sessionId, text, timeoutMs) {
      const s = sessions.get(sessionId);
      if (!s) throw Object.assign(new Error('session_not_found'), { code: 'session_not_found' });
      s.messages.push({ role: 'user', text: text });
      const out = respond ? await respond({ sessionId: sessionId, text: text, session: s, timeoutMs: timeoutMs }) : { answer: '' };
      if (out && out.error) throw Object.assign(new Error(out.error), { code: out.code || out.error });
      const answer = String((out && out.answer) || '');
      s.messages.push({ role: 'assistant', text: answer });
      return { ok: true, answer: answer, tokens: Number((out && out.tokens) || 0), toolCalls: (out && out.toolCalls) || [] };
    },
    async models() { return [{ id: 'auto' }, { id: 'qwen-max' }]; }
  };
}

module.exports = { DEF, cfgOf, ready, client, fake, pickId, pickText };
