'use strict';
/*
 * Open Workbench · QoderWake Harness 包装
 *
 * 把 waker/client.js 收口成 Harness 接口：
 *   - ask：沿用 QoderWake 会话（session create/send/events），返回 {answer}
 *   - observe/compile：由 waker/observe、waker/assemble 实现，构造时注入
 *   - snapshot/rollback/apply：首期不支持（写回关闭），一律返回 unsupported
 * 不读凭据、不落正文；会话只在本进程内存里映射 wakerId。
 */
const clientMod = require('../waker/client');

function unsupported(what) {
  return { ok: false, code: 'unsupported', note: what + ' 在首期未开放' };
}

function create(opts) {
  const o = opts || {};
  const client = o.client || clientMod.create({});
  const sessions = new Map();
  const capabilities = { ask: true, observe: true, compile: true, snapshot: false, rollback: false, apply: false };

  const h = {
    id: 'qoderwake',
    label: 'QoderWake',
    configured: !!client.installed,
    capabilities: capabilities,
    client: client,
    describe() {
      return {
        id: 'qoderwake', label: 'QoderWake', installed: !!client.installed,
        configured: !!client.installed, capabilities: capabilities
      };
    },
    ready() { return !!client.installed; },
    async probe() {
      if (!client.installed) return { ok: false, code: 'cli_missing', error: '未找到 qoderwake' };
      try {
        const st = await client.status();
        return {
          ok: !!(st.running || st.reachable), installed: !!st.installed,
          version: st.version || '', error: st.error || ''
        };
      } catch (e) {
        return { ok: false, installed: false, code: (e && e.code) || 'cli_error', error: (e && e.message) || 'cli_error' };
      }
    },
    async createAgent(a) {
      const id = String((a && (a.agentRef || a.wakerId)) || '').trim();
      if (!id) throw new Error('QoderWake 需要 agentRef');
      return { id: id };
    },
    async createEnvironment() { return { id: 'qoderwake-local' }; },
    async createSession(s) {
      const wakerId = String((s && s.agentId) || '').trim();
      if (!wakerId) throw new Error('QoderWake 需要 wakerId');
      const sid = await client.createSession({
        wakerId: wakerId,
        title: (s && s.metadata && s.metadata.title) ? String(s.metadata.title).slice(0, 120) : ''
      });
      sessions.set(sid, wakerId);
      return { id: sid };
    },
    async ask(sessionId, text, timeoutMs) {
      const wakerId = sessions.get(String(sessionId)) || '';
      if (!wakerId) throw Object.assign(new Error('QoderWake 会话缺少 wakerId'), { code: 'session_not_found' });
      const seconds = timeoutMs ? Math.max(30, Math.min(900, Math.round(Number(timeoutMs) / 1000))) : undefined;
      const r = await client.ask({ wakerId: wakerId, sessionId: String(sessionId), message: text, timeoutSeconds: seconds });
      return { ok: true, answer: r.text, tokens: 0, toolCalls: [] };
    },
    observe(d) { return o.observe ? o.observe(d) : unsupported('观测'); },
    compile(d) { return o.compile ? o.compile(d) : unsupported('装配'); },
    snapshot() { return unsupported('memory 快照'); },
    rollback() { return unsupported('回滚'); },
    apply() { return unsupported('写回'); }
  };
  return h;
}

module.exports = { create };
