'use strict';
/* Open Workbench · 本体构建 · 钉钉源适配器
 * 读 data/dingtalk.json（会话/群台账快照）→ im pack 半成品：
 *   groups：{id:'group:dt:<cid>', platform:'dingtalk', name, memberCount, msgCount7(=窗口消息数), lastMsgAt, awaiting, custKeys}
 *   persons：BTE 名单 + 单聊会话对方（name 级候选，归一交给 normalize.js）
 * 只读快照，不连 dws。 */

function build(dt) {
  const out = { persons: [], groups: [] };
  if (!dt || typeof dt !== 'object') return out;

  const convById = {};
  (dt.conversations || []).forEach(c => { if (c && c.id) convById[c.id] = c; });

  /* 群：台账 groups 为主，窗口消息数从 conversations 并 */
  const awaitByConv = {};
  (dt.todos || []).forEach(t => { if (t && t.convId) awaitByConv[t.convId] = (awaitByConv[t.convId] || 0) + 1; });
  (dt.groups || []).forEach(g => {
    if (!g || !g.id) return;
    const conv = convById[g.id] || {};
    out.groups.push({
      id: 'group:dt:' + g.id, platform: 'dingtalk', name: g.name || '',
      memberCount: g.memberCount || 0, msgCount7: conv.msgCount || 0,
      lastMsgAt: conv.lastMsgAt || '', awaiting: awaitByConv[g.id] || 0,
      custKeys: g.custKeys || [], tags: conv.tags || []
    });
  });

  /* 人：BTE（名单即角色） + 单聊会话对方 */
  (dt.btes || []).forEach(b => {
    if (b && b.name) out.persons.push({ name: b.name, role: 'bte', platform: 'dingtalk', note: b.note || '' });
  });
  (dt.conversations || []).forEach(c => {
    if (c && c.single && c.name) out.persons.push({ name: c.name, role: 'contact', platform: 'dingtalk', lastMsgAt: c.lastMsgAt || '' });
  });
  return out;
}

module.exports = { build };
