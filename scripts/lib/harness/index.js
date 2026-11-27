'use strict';
/*
 * Open Workbench · Harness 注册表
 *
 * Harness 负责「怎么执行」：qca（云端）与 qoderwake（本机数字员工）同一接口。
 * twin 控制面只按 binding.harness 选执行器，授权/口径/审计仍在 twin 侧。
 * 首期 qoderwake 只读：ask 可用；观察/装配走 waker/observe + waker/assemble。
 */
const qcaMod = require('./qca');
const qoderwakeMod = require('./qoderwake');

const BACKENDS = Object.freeze({
  qca: { id: 'qca', label: 'Qoder Cloud Agents' },
  qoderwake: { id: 'qoderwake', label: 'QoderWake' }
});

function create(opts) {
  const o = opts || {};
  const qca = o.qca || qcaMod.create({ client: o.qcaClient });
  const qoderwake = o.qoderwake || qoderwakeMod.create({ client: o.wakerClient, observe: o.observe, compile: o.compile });
  const map = { qca: qca, qoderwake: qoderwake };

  function get(id) { return map[String(id || 'qca')] || null; }
  function forBinding(b) { return get((b && b.harness) || 'qca') || qca; }
  function list() { return Object.keys(map).map(id => map[id].describe()); }
  async function ready(id) {
    const h = get(id);
    return !!(h && h.ready());
  }
  async function probe(id) {
    const h = get(id);
    if (!h) return { ok: false, code: 'unknown_backend', note: '未知 Harness' };
    try { return await h.probe(); } catch (e) { return { ok: false, code: (e && e.code) || 'probe_error' }; }
  }
  /* 供 GET /harness/backends：逐个探测，失败只影响该行，不整体失败。
   * 30 秒内复用上次结果，避免页面反复刷新时重复拉起 CLI 探测。 */
  let statusCache = null;
  async function listStatus() {
    if (statusCache && Date.now() - statusCache.at < 30000) return statusCache.rows;
    const rows = list();
    const out = await Promise.all(rows.map(async r => {
      let p = null;
      try { p = await map[r.id].probe(); } catch (e) { p = { ok: false, code: (e && e.code) || 'probe_error' }; }
      return {
        id: r.id, label: r.label, configured: !!r.configured,
        installed: r.installed !== false,
        capabilities: r.capabilities || {},
        ready: !!(p && p.ok),
        version: String((p && p.version) || ''),
        error: String((p && (p.error || p.code)) || '').slice(0, 120)
      };
    }));
    statusCache = { at: Date.now(), rows: out };
    return out;
  }

  return { list, get, ready, probe, listStatus, forBinding, backends: map };
}

module.exports = { create, BACKENDS };
