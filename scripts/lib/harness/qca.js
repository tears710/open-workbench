'use strict';
/*
 * Open Workbench · QCA Harness 包装
 *
 * 不复制 twin/qca.js 的逻辑，只把「QCA 客户端」收口成 Harness 接口。
 * ask 保持 (sessionId, text, timeoutMs) 位置参数，兼容 twin/qa.js 现有调用。
 */
const qcaMod = require('../twin/qca');

function create(opts) {
  const o = opts || {};
  const q = o.client || qcaMod.client(o.qca || {});
  const capabilities = { ask: true, observe: false, compile: false, snapshot: false, rollback: false, apply: false };
  return {
    id: 'qca',
    label: 'Qoder Cloud Agents',
    configured: q.configured !== false,
    capabilities: capabilities,
    describe() {
      return {
        id: 'qca', label: 'Qoder Cloud Agents', installed: true,
        configured: q.configured !== false, capabilities: capabilities
      };
    },
    ready() { return q.configured !== false; },
    async probe() {
      if (q.configured === false) return { ok: false, code: 'qca_unconfigured', error: '未配置 OW_QCA_BASE/OW_QCA_PAT' };
      try {
        const models = await q.models();
        return { ok: true, models: Array.isArray(models) ? models.length : 0 };
      } catch (e) {
        return { ok: false, code: (e && e.code) || 'qca_error', error: (e && e.message) || 'qca_error' };
      }
    },
    createAgent(a) { return q.createAgent(a); },
    createEnvironment(env) { return q.createEnvironment(env); },
    createSession(s) { return q.createSession(s); },
    ask(sessionId, text, timeoutMs) { return q.ask(sessionId, text, timeoutMs); },
    observe() { return { ok: false, code: 'unsupported', note: 'QCA 不提供观测面' }; },
    compile() { return { ok: false, code: 'unsupported', note: 'QCA 不支持人格装配' }; },
    snapshot() { return { ok: false, code: 'unsupported' }; },
    rollback() { return { ok: false, code: 'unsupported' }; },
    apply() { return { ok: false, code: 'unsupported' }; },
    client: q
  };
}

module.exports = { create };
