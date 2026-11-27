'use strict';
/* Open Workbench · 实体行为留痕（events）适配器
 *
 * 把既有快照里的「行为」统一挂到生效图对象上（只读派生，不进 overlay）：
 *   worklog 触达      → customer：{type:'touch', at:lastAt, count}
 *   钉钉 @我待办      → group：{type:'atme', at:time, sender, kind}
 *   钉钉日程          → customer（custKeys 命中）：{type:'meeting', at:start, title}
 *   钉钉日志          → me + customer（custKeys 命中）：{type:'report', at:time, title}
 *   CRS 报备          → customer（客户名命中）：{type:'crs', at, model}
 *   钉钉单聊          → person（协作人/BTE 命中）：{type:'colleague_chat', at, count, topics}
 * 隐私红线：colleague_chat 只落次数、时间与主题标签，不落消息正文。
 * 每对象上限 20 条（取最近）、按 at 倒序；匹配不上的行为丢弃（不伪造归属）。
 */
const CAP = 20;

function nameIndex(effective) {
  const m = new Map();
  for (const o of Object.values(effective.objects || {})) {
    if (o.type !== 'customer') continue;
    for (const n of [o.name].concat(o.aliases || []).filter(Boolean)) if (!m.has(String(n).trim())) m.set(String(n).trim(), o.id);
  }
  return m;
}

/* 同事索引：只认协作人 / BTE，联系人（客户侧）与「我自己」不进「同事交流」 */
function colleagueIndex(effective) {
  const m = new Map();
  const self = new Set();
  const me = (effective.objects || {})['person:me'];
  if (me) [me.name, me.fullName, me.nick].filter(Boolean).forEach(n => {
    const v = String(n).trim();
    self.add(v);
    self.add(v.replace(/[（(].*$/, '').trim()); /* 「示例用户(示例昵称)」→「示例用户」（关系表里有自己的行） */
  });
  for (const o of Object.values(effective.objects || {})) {
    if (o.type !== 'person' || o.role === 'me' || o.role === 'be') continue;
    if (o.role !== 'collaborator' && o.role !== 'bte') continue;
    for (const n of [o.name, o.nick].concat(o.aliases || []).filter(Boolean)) {
      const k = String(n).trim();
      if (k && !self.has(k) && !m.has(k)) m.set(k, o.id);
    }
  }
  return m;
}

function attach(effective, snaps) {
  snaps = snaps || {};
  const push = (id, ev) => {
    const o = (effective.objects || {})[id];
    if (!o || !ev.at) return;
    o.events = o.events || [];
    o.events.push(ev);
  };
  const nidx = nameIndex(effective);

  /* worklog 触达 */
  const wl = snaps.worklog || {};
  (wl.customers || []).forEach(c => {
    const id = nidx.get(String(c.name || '').trim());
    if (id) push(id, { at: c.lastAt || '', type: 'touch', source: 'worklog', count: c.count || 0 });
  });

  /* 钉钉 */
  const dt = snaps.dingtalk || {};
  (dt.todos || []).forEach(td => push('group:dt:' + td.convId, { at: td.time || '', type: 'atme', source: 'dingtalk', sender: td.sender || '', kind: td.kind || '' }));
  (dt.calendarEvents || []).forEach(ev => {
    (ev.custKeys || []).forEach(k => { const id = nidx.get(String(k).trim()); if (id) push(id, { at: ev.start || '', type: 'meeting', source: 'dingtalk', title: ev.title || '' }); });
  });
  (dt.reportEvents || []).forEach(ev => {
    const at = ev.time || ev.at || '';
    push('person:me', { at: at, type: 'report', source: 'dingtalk', title: ev.title || '' });
    (ev.custKeys || []).forEach(k => { const id = nidx.get(String(k).trim()); if (id) push(id, { at: at, type: 'report', source: 'dingtalk', title: ev.title || '' }); });
  });

  /* 钉钉单聊：按姓名命中协作人/BTE → 同事交流（只统计，不落正文） */
  const cidx = colleagueIndex(effective);
  (dt.conversations || []).forEach(c => {
    if (!c || !c.single || !c.name) return;
    const id = cidx.get(String(c.name).trim());
    if (!id) return;
    const topics = Array.isArray(c.custKeys) ? c.custKeys.filter(Boolean) : [];
    push(id, {
      at: c.lastMsgAt || '', type: 'colleague_chat', source: 'dingtalk',
      count: Number(c.msgCount) || 0, topics: topics, channel: 'single'
    });
  });

  /* CRS 报备 */
  const crs = snaps.crs || {};
  (crs.rows || []).forEach(r => {
    const name = String(r['客户'] || r.customer || '').trim();
    const id = nidx.get(name);
    if (id) push(id, { at: r['提交时间'] || r['更新时间'] || r.at || '', type: 'crs', source: 'crs', model: String(r['模型'] || r.model || '') });
  });

  /* 排序 + 截断（保留最近 CAP 条，而非最早入队的 CAP 条） */
  for (const o of Object.values(effective.objects || {})) {
    if (!o.events) continue;
    o.events.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    if (o.events.length > CAP) o.events = o.events.slice(0, CAP);
  }
  return effective;
}

module.exports = { attach, CAP };
