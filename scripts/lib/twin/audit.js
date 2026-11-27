'use strict';
/*
 * Open Workbench · 数字分身审计（只存元数据）
 *
 * 硬规则 H7：群消息正文不进快照、不进日志；审计只存 hash、引用与结论。
 * 这里统一在写库前剔除正文类字段，避免调用方误传：
 *   text / body / question / answer / content / message / prompt / raw / snippet
 * 引用只保留 ref + title，不保留 snippet 正文。
 */
const store = require('./store');

const BANNED = /^(text|body|question|answer|content|message|messages|prompt|raw|snippet|reply|draft)$/i;

function clean(v, depth) {
  const d = depth || 0;
  if (d > 3) return undefined;
  if (v == null) return v;
  if (typeof v === 'string') return v.slice(0, 200);
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  if (Array.isArray(v)) return v.slice(0, 20).map(x => clean(x, d + 1)).filter(x => x !== undefined);
  if (typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v)) {
      if (BANNED.test(k)) continue;
      const c = clean(v[k], d + 1);
      if (c !== undefined) out[k] = c;
    }
    return out;
  }
  return undefined;
}

function citations(list) {
  return (Array.isArray(list) ? list : []).slice(0, 20).map(c => c && typeof c === 'object'
    ? { ref: String(c.ref || '').slice(0, 300), title: String(c.title || '').slice(0, 120), sensitivity: String(c.sensitivity || '').slice(0, 4) }
    : null).filter(Boolean);
}
function toolCalls(list) {
  return (Array.isArray(list) ? list : []).slice(0, 20).map(c => c && typeof c === 'object'
    ? { tool: String(c.tool || '').slice(0, 60), ok: c.ok !== false, ms: Number(c.ms) || 0, code: String(c.code || '').slice(0, 40) }
    : null).filter(Boolean);
}

function record(e) {
  const o = e || {};
  try {
    store.audit({
      at: o.at || Date.now(),
      kind: String(o.kind || 'event').slice(0, 40),
      twinId: o.twinId, bindingId: o.bindingId, actor: o.actor,
      detail: clean(o.detail || {})
    });
    return true;
  } catch (err) {
    return false;
  }
}
function list(q) { return store.listAudit(q); }

module.exports = { record, list, clean, citations, toolCalls };
