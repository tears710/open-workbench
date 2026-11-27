'use strict';
/* Open Workbench · 统一行为时间线（把各对象上的 events 聚成一份可查询流）
 *
 * 输入：生效图（对象 events 已由 adapters/events.js 派生）+ opts{days, now}
 * 输出：{ generatedAt, windowDays, total, events[] }
 *   event = { id, at, atMs, type, source, actor, subjects[uid], subjectIds[id], title, count, topics, model }
 * 口径：同 type+at+标题+发送人+次数的事件合并为一条，subjects 收齐所有主体（如日报同时挂我与我提及的客户）；
 *       窗口默认 90 天，超出丢弃；不可解析时间的丢弃（不能排序的不进时间线）。
 * 隐私：事件字段只来自 events 适配器，正文不入时间线。
 */
const crypto = require('crypto');

const WINDOW_DAYS = 90;
const MAX_EVENTS = 5000;

function normAt(s) {
  const v = String(s || '').trim();
  if (!v) return '';
  /* 本地时间统一到分钟：'2026-10-15 20:00' / '2026-10-15T20:00:00' 同一事件才能合并 */
  const m = v.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?$/);
  if (m) return m[1] + 'T' + m[2];
  return v;
}
function msOf(s) { const t = Date.parse(normAt(s)); return Number.isFinite(t) ? t : 0; }

function build(effective, opts) {
  opts = opts || {};
  const days = Number(opts.days) || WINDOW_DAYS;
  const now = opts.now ? (msOf(opts.now) || Date.now()) : Date.now();
  const cutoff = now - days * 864e5;
  const map = new Map();

  for (const o of Object.values((effective && effective.objects) || {})) {
    for (const ev of (o.events || [])) {
      const at = normAt(ev.at);
      const ms = msOf(at);
      if (!at || !ms || ms < cutoff) continue;
      const key = [ev.type, at, ev.title || '', ev.sender || '', ev.count || '', ev.source || '',
        Array.isArray(ev.topics) ? ev.topics.join(',') : ''].join('|');
      let e = map.get(key);
      if (!e) {
        e = {
          id: 'ev:' + crypto.createHash('sha1').update(key).digest('hex').slice(0, 12),
          at: at, atMs: ms, type: ev.type, source: ev.source || '', actor: ev.sender || '',
          subjects: [], subjectIds: [], title: ev.title || '', count: Number(ev.count) || 0,
          topics: Array.isArray(ev.topics) ? ev.topics : [], model: ev.model || ''
        };
        map.set(key, e);
      }
      if (o.uid && e.subjects.indexOf(o.uid) < 0) e.subjects.push(o.uid);
      if (e.subjectIds.indexOf(o.id) < 0) e.subjectIds.push(o.id);
    }
  }

  const events = Array.from(map.values())
    .sort((a, b) => b.atMs - a.atMs || String(a.type).localeCompare(String(b.type)))
    .slice(0, MAX_EVENTS);
  return { generatedAt: new Date(now).toISOString(), windowDays: days, total: events.length, events: events };
}

module.exports = { build, WINDOW_DAYS, MAX_EVENTS, normAt, msOf };
