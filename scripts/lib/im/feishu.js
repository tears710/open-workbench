'use strict';
/*
 * 飞书（Lark）只读适配器 —— 消费本机 data/feishu.json 快照。
 *
 * 接受两种快照：
 *   A. 标准快照        { fetchedAt, me: { openId }, items: [{ id, title, due, ... }] }
 *   B. 开放平台响应    { data: { items: [{ guid, summary, due: { timestamp }, completed_at, url, members }] } }
 * 也可用 { todo: { items } } 包一层。
 *
 * 只做字段映射，不联网、不处理 token / 凭据；标准字段校验与截断由 ./index 统一负责。
 */
const TAG = '飞书待办';

function rowsOf(doc) {
  if (!doc || typeof doc !== 'object') return [];
  if (Array.isArray(doc.items)) return doc.items;
  if (doc.todo && Array.isArray(doc.todo.items)) return doc.todo.items;
  if (doc.data && Array.isArray(doc.data.items)) return doc.data.items;
  return [];
}

function assignees(r) {
  const a = r.members || r.assignees;
  return Array.isArray(a) ? a : [];
}

function isMine(r, me) {
  if (!me) return false;
  return assignees(r).some(function (m) {
    if (!m || String(m.id || m.open_id || '') !== me) return false;
    return !m.role || m.role === 'assignee';
  });
}

function collect(doc) {
  const me = doc && doc.me ? String(doc.me.openId || doc.me.open_id || '') : '';
  const rows = rowsOf(doc);
  const items = rows.map(function (r) {
    r = r && typeof r === 'object' ? r : {};
    const due = r.dueMs != null ? r.dueMs : (r.due && typeof r.due === 'object' ? r.due.timestamp : r.due);
    return {
      id: r.id || r.guid || '',
      title: r.title || r.summary || '',
      detail: r.detail || r.description || '',
      dueMs: due != null ? due : null,
      atMs: r.atMs != null ? r.atMs : (r.created_at || r.create_time || r.createdAt || r.at || null),
      priority: r.priority,
      atMe: r.atMe != null ? !!r.atMe : isMine(r, me),
      tags: Array.isArray(r.tags) && r.tags.length ? r.tags : [TAG],
      link: r.link || r.url || '',
      done: !!(r.done || r.completed) || !!(r.completed_at && String(r.completed_at) !== '0')
    };
  });
  return {
    updatedAt: (doc && (doc.fetchedAt || doc.updatedAt)) || null,
    note: items.length ? '' : '快照里没有待办条目',
    items: items
  };
}

module.exports = { id: 'feishu', label: '飞书', collect };
