'use strict';
/* Open Workbench · 本体构建 · 实体归一
 *
 * 人（person）跨源归一：规范 id 优先级 dt:<unionId> > wx:<wxid> > rel:<记录id> > name:<姓名>。
 * 合并红线（与 assets/models/ontology-model.js 同口径）：
 *   confirmed —— 别名表 entity_alias.js 的 persons 段登记（钉钉名/微信名 → 规范名）
 *   aligned   —— 全名精确命中（钉钉单聊名 / BTE 名 / 协作关系表姓名）
 *   inferred  —— 唯一候选推断（暂只收「协作关系表姓名 ⊂ 候选名」单向包含）
 *   其余不伪造边：各自立户并计入 mergeReport.unresolved。
 * 群（group）跨平台不合并（dt: 与 wx: 前缀天然隔离）。
 */

function sha1(s) { return require('crypto').createHash('sha1').update(String(s)).digest('hex').slice(0, 8); }

/* 别名表 persons 段（可选新增，向后兼容）：{ "微信备注名": "张伟", ... } → 规范名即钉钉/关系表用名 */
function aliasPersons(alias) { return (alias && alias.persons) || {}; }

function normalize(input) {
  const dt = input.dt || { persons: [], groups: [] };
  const wx = input.wx || { persons: [], groups: [], activeIn: [], belongsTo: [] };
  const relRows = input.relationsRows || [];
  const alias = aliasPersons(input.alias);
  const report = { merged: [], unresolved: [] };

  const persons = new Map(); /* canonicalId → person */
  const byName = new Map();  /* 规范名 → canonicalId */
  function addPerson(p, canonicalId) {
    const cur = persons.get(canonicalId) || { id: canonicalId, role: p.role || 'contact', name: p.name || '', nick: '', org: '', platform: p.platform || '', tags: [] };
    if (!cur.nick && p.nick) cur.nick = p.nick;
    if (!cur.org && p.org) cur.org = p.org;
    if (p.platform && cur.platform && cur.platform !== p.platform) cur.platform = cur.platform + '+' + p.platform;
    if (p.tags) for (const t of p.tags) if (cur.tags.indexOf(t) < 0) cur.tags.push(t);
    persons.set(canonicalId, cur);
    if (cur.name) byName.set(cur.name, canonicalId);
    return cur;
  }

  /* 1. 协作关系表：权威人源（rel:<记录id>） */
  for (const r of relRows) {
    if (!r || !r.name) continue;
    addPerson({ name: r.name, nick: r.nick || '', role: 'collaborator', platform: 'relations', tags: r.roles || [] }, 'person:rel:' + r.id);
  }

  /* 2. 钉钉候选人（BTE / 单聊）：别名 → 全名精确 → 新立户 */
  for (const p of dt.persons) {
    const raw = String(p.name || '').trim();
    if (!raw) continue;
    const viaAlias = alias[raw] ? byName.get(alias[raw]) : null;
    if (viaAlias) {
      const cur = persons.get(viaAlias);
      if (cur.role === 'contact' && p.role) cur.role = p.role;
      if (!cur.platform.includes('dingtalk')) cur.platform = (cur.platform ? cur.platform + '+' : '') + 'dingtalk';
      report.merged.push({ from: 'person:dt:' + raw, into: viaAlias, basis: 'confirmed' });
      continue;
    }
    const exact = byName.get(raw);
    if (exact) {
      const cur = persons.get(exact);
      if (cur.role === 'contact' && p.role) cur.role = p.role;
      if (!cur.platform.includes('dingtalk')) cur.platform = (cur.platform ? cur.platform + '+' : '') + 'dingtalk';
      report.merged.push({ from: 'person:dt:' + raw, into: exact, basis: 'aligned' });
      continue;
    }
    addPerson({ name: raw, role: p.role || 'contact', platform: 'dingtalk', tags: [] }, 'person:dt:' + raw);
  }

  /* 3. 微信人（person:wx:<wxid>）：别名 → 全名精确 → 立户；备注同名多候选进 unresolved */
  for (const p of wx.persons) {
    const raw = String(p.name || '').trim();
    const wxid = String(p.id || '').replace(/^person:wx:/, '') || sha1(raw || '?');
    const id = 'person:wx:' + wxid;
    const viaAlias = raw && alias[raw] ? byName.get(alias[raw]) : null;
    if (viaAlias) {
      const cur = persons.get(viaAlias);
      if (!cur.org && p.org) cur.org = p.org;
      cur.wxId = wxid;
      report.merged.push({ from: id, into: viaAlias, basis: 'confirmed' });
      continue;
    }
    const exact = raw ? byName.get(raw) : null;
    if (exact) {
      const cur = persons.get(exact);
      cur.wxId = wxid;
      if (!cur.org && p.org) cur.org = p.org;
      report.merged.push({ from: id, into: exact, basis: 'aligned' });
      continue;
    }
    addPerson({ name: raw || wxid, nick: p.nick || '', role: 'contact', platform: 'wechat', org: p.org || '', tags: p.tags || [] }, id);
  }

  /* activeIn / belongsTo：人 id 可能指向被合并的 wx 立户——映射到归一后的 canonical */
  const wxAliasMap = {}; /* 原 wx id → canonical */
  for (const m of report.merged) if (m.from.indexOf('person:wx:') === 0) wxAliasMap[m.from] = m.into;
  const activeIn = (wx.activeIn || [])
    .map(a => ({ person: wxAliasMap[a.person] || a.person, group: a.group, basis: a.basis, source: a.source, msgCount7: a.msgCount7 }))
    .filter(a => persons.has(a.person));
  const belongsTo = (wx.belongsTo || [])
    .map(b => ({ person: wxAliasMap[b.person] || b.person, org: b.org, basis: b.basis, source: b.source }))
    .filter(b => persons.has(b.person));

  /* 群：钉钉 + 微信直接拼接（跨平台不合并） */
  const groups = (dt.groups || []).concat(wx.groups || []);

  return {
    im: {
      persons: Array.from(persons.values()),
      groups: groups,
      activeIn: activeIn,
      belongsTo: belongsTo
    },
    report: {
      persons: persons.size, groups: groups.length,
      merged: report.merged, unresolved: report.unresolved
    }
  };
}

module.exports = { normalize };
