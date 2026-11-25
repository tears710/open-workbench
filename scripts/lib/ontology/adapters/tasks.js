'use strict';
/* Open Workbench · 本体构建 · 待办适配器
 *
 * 真源（口径 3）：钉钉正式任务 tasks 为主，群内 @我 todos 作补充。
 * 归一为 task 包：
 *   { id:'task:dt:<taskId>' | 'task:at:<sha1>', title, status, due, priority, source, url, at, custKeys, groupId }
 * 隐私红线：@我 todos 只落 convName / sender / kind，不落 text（消息正文不进本体）。
 * 解析不出唯一客户不伪造边：custKeys 原样留给模型层按别名/精确名归一，失败即无 taskAbout。
 */
const crypto = require('crypto');

function sha1(s) { return crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 10); }

function firstUrl(s) {
  const m = String(s || '').match(/https?:\/\/[^\s<>"']+/);
  return m ? m[0] : '';
}

function build(dt) {
  const out = { tasks: [] };
  if (!dt || typeof dt !== 'object') return out;
  const convById = {};
  (dt.conversations || []).forEach(c => { if (c && c.id) convById[c.id] = c; });

  (dt.tasks || []).forEach(t => {
    if (!t || t.taskId == null) return;
    const title = String(t.title || '').trim();
    if (!title) return;
    out.tasks.push({
      id: 'task:dt:' + t.taskId,
      key: String(t.taskId),
      title: title,
      status: 'todo',
      due: t.due || (t.dueMs ? new Date(t.dueMs).toISOString() : ''),
      priority: Number(t.priority) || 0,
      source: 'dingtalk.task',
      url: firstUrl(title),
      at: t.createdMs ? new Date(t.createdMs).toISOString() : '',
      custKeys: Array.isArray(t.custKeys) ? t.custKeys : [],
      groupId: ''
    });
  });

  (dt.todos || []).forEach(td => {
    if (!td || !td.convId) return;
    const conv = convById[td.convId] || {};
    const convName = String(td.convName || conv.name || '').trim();
    const who = String(td.sender || '').trim();
    /* 只拼会话与发送人，正文一律不取 */
    const title = '@我 · ' + (convName || td.convId) + (who ? ' · ' + who : '');
    out.tasks.push({
      id: 'task:at:' + sha1([td.convId, td.time || td.atMs || '', who].join('|')),
      key: sha1([td.convId, td.time || td.atMs || '', who].join('|')),
      title: title,
      status: 'todo',
      due: td.deadline || '',
      priority: Number(td.score) || 0,
      source: 'dingtalk.atme',
      url: '',
      at: td.atMs ? new Date(td.atMs).toISOString() : (td.time || ''),
      custKeys: [],
      groupId: conv.single ? '' : 'group:dt:' + td.convId,
      kind: td.kind || ''
    });
  });

  return out;
}

module.exports = { build };
