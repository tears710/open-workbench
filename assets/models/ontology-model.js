/* Open Workbench · 个人本体（语义层）：实体解析与图装配
 * 纯函数、无 DOM：浏览器与 node --test 共用。视图只消费本体，不再各自拼接快照。
 * 类型 / 链接 / 可信度 / 约束的声明单一来源为 assets/models/ontology-schema.js（Palantir 式注册表），
 * 本文件只保留装配逻辑；OBJECT_TYPES/LINK_TYPES/BASIS 导出为注册表视图（消费方面不变）。
 * 口径红线：每条链接带 basis（可信度）与 source；解析不出唯一实体的进 unresolved，不伪造边。 */
(function (root, factory) {
  const node = typeof module !== 'undefined' && module.exports;
  const model = factory(node ? require('./ontology-schema') : root.OW_ONTOLOGY_SCHEMA);
  if (node) module.exports = model;
  else root.OW_ONTOLOGY = model;
})(typeof window !== 'undefined' ? window : globalThis, function (SCHEMA) {
  'use strict';

  SCHEMA = SCHEMA || { objectTypes: {}, linkTypes: {}, basis: {} };
  const OBJECT_TYPES = SCHEMA.objectTypes;
  const LINK_TYPES = SCHEMA.linkTypes;
  const BASIS = SCHEMA.basis;

  const ME = 'person:me';

  /* 品牌短名 ↔ 法人全名 双向包含（「示例客户甲」⊂「示例示例客户甲集团…」）；至少 2 字防误连 */
  function nameJoin(a, b) {
    const x = String(a || '').trim(), y = String(b || '').trim();
    if (!x || !y) return false;
    if (x === y) return true;
    return x.length >= 2 && y.length >= 2 && (y.indexOf(x) >= 0 || x.indexOf(y) >= 0);
  }

  function build(src) {
    src = src || {};
    const objects = {};
    const links = [];
    const unresolved = [];
    const nameIdx = new Map(); /* 精确名称 → Set(customer id) */

    function put(o) { objects[o.id] = Object.assign(objects[o.id] || {}, o); return objects[o.id]; }
    function link(type, from, to, basis, props) {
      links.push(Object.assign({ type: type, from: from, to: to, basis: basis, source: LINK_TYPES[type].source }, props || {}));
    }
    function indexName(name, id) {
      const k = String(name || '').trim();
      if (!k) return;
      if (!nameIdx.has(k)) nameIdx.set(k, new Set());
      nameIdx.get(k).add(id);
    }
    function customer(ecid, cid, name, from) {
      const e = ecid != null && ecid !== '' ? String(ecid) : '';
      const id = 'customer:' + (e || 'cid:' + cid);
      const c = objects[id] || put({ id: id, type: 'customer', ecid: e, cid: cid != null ? cid : null, name: '', aliases: [], profileKey: '', sources: [] });
      if (!c.name && name) c.name = name;
      if (c.cid == null && cid != null) c.cid = cid;
      if (name && c.aliases.indexOf(name) < 0) c.aliases.push(name);
      if (from && c.sources.indexOf(from) < 0) c.sources.push(from);
      indexName(name, id);
      return c;
    }
    function exactOne(name) {
      const s = nameIdx.get(String(name || '').trim());
      return s && s.size === 1 ? Array.from(s)[0] : null;
    }

    /* —— 人：我 —— */
    const okr = src.okr || {};
    const u = okr.user || {};
    put({
      id: ME, type: 'person', role: 'me', name: u.nick || u.name || '我', fullName: u.name || '',
      avatar: u.avatarUrl || '', job: u.job || '', dept: u.dept || '',
      krVerdicts: (okr.totals && okr.totals.verdicts) || {}
    });
    (okr.objectives || []).forEach((o, i) => {
      const id = 'objective:' + (o.idx || i);
      put({ id: id, type: 'objective', idx: o.idx || '', title: o.title || o.displayTitle || '', progress: o.progress, krCount: (o.keyResults || []).length });
      link('owns', ME, id, 'fact');
    });

    /* —— 客户：先铺客户池与画像（带 ECID 的名称源），PPL 缺 ECID 时才能按名称归一 —— */
    (src.pool || []).forEach(r => { if (r && r.ecid) customer(r.ecid, r.cid, r.name, 'custPool'); });
    Object.keys(src.profiles || {}).forEach(k => {
      const p = src.profiles[k];
      if (!p || !p.ecid) return;
      const c = customer(p.ecid, null, k, 'custProfiles');
      if (!c.profileKey) c.profileKey = k;
      if (p.pool) { if (c.aliases.indexOf(p.pool) < 0) c.aliases.push(p.pool); indexName(p.pool, c.id); }
    });

    /* —— 商机 + 客户销售（PPL）—— */
    const ppl = src.ppl || {};
    (ppl.rows || []).forEach((rw, i) => {
      if (!rw.customerName && rw.cid == null) return;
      /* PPL 缺 ECID 时按法人名精确归一到池内客户，否则以 cid 立户 */
      const viaName = rw.ecid ? null : exactOne(rw.customerName);
      const c = viaName ? objects[viaName] : customer(rw.ecid, rw.cid, rw.customerName, 'ppl');
      if (viaName) { if (c.cid == null && rw.cid != null) c.cid = rw.cid; if (c.sources.indexOf('ppl') < 0) c.sources.push('ppl'); }
      if (rw.customerName) c.name = rw.customerName;
      const oid = 'opportunity:' + (rw.projectId != null ? rw.projectId : 'row' + i);
      put({
        id: oid, type: 'opportunity', projectId: rw.projectId != null ? rw.projectId : null, name: rw.projectName || '',
        stage: rw.projectStage, stageName: rw.projectStageNameCn || '', price: Number(rw.projectPrice) || 0,
        winRate: Number(rw.winRate) || 0, expectedGaapStartDate: rw.expectedGaapStartDate || '',
        ownerName: rw.businessManager || '', customerId: c.id
      });
      link('hasOpportunity', c.id, oid, viaName ? 'aligned' : 'fact');
      const be = String(rw.businessManager || '').trim();
      if (be) {
        const pid = 'person:be:' + be;
        if (!objects[pid]) put({ id: pid, type: 'person', role: 'be', name: be });
        if (!links.some(l => l.type === 'manages' && l.from === pid && l.to === c.id)) link('manages', pid, c.id, 'fact');
      }
    });

    /* —— 协作人（协作关系表）：只连我 —— */
    ((src.relations && src.relations.rows) || []).forEach(p => {
      const id = 'person:rel:' + p.id;
      const roles = Array.isArray(p.roles) ? p.roles : (p.roles ? [p.roles] : []);
      put({ id: id, type: 'person', role: 'collaborator', name: p.name, nick: p.nick || '', roles: roles, domain: p.domain || '', met: !!p.hasMet });
      link('collaborates', ME, id, 'fact', { met: !!p.hasMet });
    });

    /* —— 触达（工作台账）：人工别名 → 精确对齐 → 唯一候选推断；其余进待确认 —— */
    const alias = src.alias || {};
    const aliasMap = alias.customers || {};
    const ignore = new Set(alias.ignore || []);
    const custList = () => Object.keys(objects).map(k => objects[k]).filter(o => o.type === 'customer');
    ((src.worklog && src.worklog.customers) || []).forEach(t => {
      const raw = String(t.name || '').trim();
      if (!raw || ignore.has(raw)) return;
      const props = { rawName: raw, count: t.count || 0, lastAt: t.lastAt || '' };
      if (aliasMap[raw]) {
        const c = customer(aliasMap[raw], null, raw, 'alias');
        link('touched', ME, c.id, 'confirmed', props);
        return;
      }
      const exact = exactOne(raw);
      if (exact) { link('touched', ME, exact, 'aligned', props); return; }
      const cands = custList().filter(c => c.aliases.some(a => nameJoin(raw, a)));
      if (cands.length === 1) { link('touched', ME, cands[0].id, 'inferred', props); return; }
      unresolved.push(Object.assign({ source: 'worklog', name: raw, reason: cands.length ? 'ambiguous' : 'notFound',
        candidates: cands.map(c => ({ id: c.id, name: c.name })) }, props));
    });

    /* —— IM 层（scripts/ontology 物化的归一 pack：钉钉 / 微信的群与联系人）——
     * im.groups：{id, platform, name, memberCount, msgCount7, lastMsgAt, awaiting, custKeys, tags}
     * im.persons：{id, role, name, nick, org, platform}；im.activeIn / im.belongsTo 为推断边 */
    const im = src.im || {};
    (im.persons || []).forEach(p => {
      if (!p || !p.id) return;
      put({
        id: p.id, type: 'person', role: p.role || 'contact', name: p.name || '',
        nick: p.nick || '', org: p.org || '', platform: p.platform || '', tags: Array.isArray(p.tags) ? p.tags : []
      });
    });
    (im.groups || []).forEach(gp => {
      if (!gp || !gp.id) return;
      const src2 = gp.platform === 'wechat' ? 'wechat' : 'dingtalk';
      put({
        id: gp.id, type: 'group', platform: gp.platform || '', name: gp.name || String(gp.id),
        memberCount: Number(gp.memberCount) || 0, msgCount7: Number(gp.msgCount7) || 0,
        msgAll: Number(gp.msgAll) || 0, msgD30: Number(gp.msgD30) || 0, mineAll: Number(gp.mineAll) || 0,
        single: !!gp.single,
        scopeWindow: Number(gp.scopeWindow) || 0, msgWin: Number(gp.msgWin) || 0,
        lastMsgAt: gp.lastMsgAt || '', custKeys: Array.isArray(gp.custKeys) ? gp.custKeys : [],
        tags: Array.isArray(gp.tags) ? gp.tags : []
      });
      link('memberOf', ME, gp.id, 'fact', { source: src2 });
      const aw = Number(gp.awaiting) || 0;
      if (aw > 0) link('awaitingMe', gp.id, ME, 'fact', { count: aw, source: src2 });
      /* 群 → 客户：custKeys 短名解析（别名表人工绑定 confirmed > 别名/客户名精确 aligned > 唯一包含推断）；
       * 解析不出不伪造边，custKeys 留在对象上供台账与抽屉显示 */
      const custStatus = gp.custStatus === 'confirmed' ? 'confirmed' : '';
      (Array.isArray(gp.custKeys) ? gp.custKeys : []).forEach(ck => {
        const key = String(ck || '').trim();
        if (!key) return;
        let target = exactOne(key), basis = target ? (custStatus || 'aligned') : null;
        if (!target) {
          if (custStatus) { target = custList().filter(c => c.aliases.some(a => nameJoin(key, a)))[0] || null; if (target) basis = 'confirmed'; }
          if (!target) {
            const cands = custList().filter(c => c.aliases.some(a => nameJoin(key, a)));
            if (cands.length === 1) { target = cands[0].id; basis = 'inferred'; }
          }
        }
        if (target && !links.some(l => l.type === 'bindsCustomer' && l.from === gp.id && l.to === target))
          link('bindsCustomer', gp.id, target, basis, { custKey: key, source: src2 });
      });
    });
    (im.activeIn || []).forEach(a => {
      if (!a || !a.person || !a.group || !objects[a.person] || !objects[a.group]) return;
      link('activeIn', a.person, a.group, a.basis || 'inferred', { msgCount7: Number(a.msgCount7) || 0, source: a.source || 'wechat' });
    });
    (im.belongsTo || []).forEach(b => {
      if (!b || !b.person || !b.org || !objects[b.person]) return;
      const oid = 'org:' + String(b.org).slice(0, 80);
      if (!objects[oid]) put({ id: oid, type: 'org', name: String(b.org) });
      link('belongsTo', b.person, oid, b.basis || 'inferred', { source: b.source || 'wechat' });
    });

    /* —— 待办（钉钉任务 + @我）：只连我；客户按别名/精确名归一，群按会话直接连 —— */
    (src.tasks || []).forEach(t => {
      if (!t || !t.id) return;
      const title = String(t.title || '').trim();
      if (!title) return;
      const o = put({
        id: t.id, type: 'task', name: title, title: title, status: t.status || 'todo',
        due: t.due || '', priority: Number(t.priority) || 0, source: t.source || '',
        owner: ME, url: t.url || '', createdAt: t.at || '', kind: t.kind || '',
        custKeys: Array.isArray(t.custKeys) ? t.custKeys : []
      });
      if (!links.some(l => l.type === 'ownsTask' && l.from === ME && l.to === o.id)) link('ownsTask', ME, o.id, 'fact');
      (o.custKeys || []).forEach(ck => {
        const key = String(ck || '').trim();
        if (!key) return;
        const exact = exactOne(key);
        let cid = exact, basis = 'fact';
        if (!cid && aliasMap[key]) { cid = customer(aliasMap[key], null, key, 'alias').id; basis = 'confirmed'; }
        if (cid && !links.some(l => l.type === 'taskAbout' && l.from === o.id && l.to === cid))
          link('taskAbout', o.id, cid, basis, { custKey: key });
      });
      if (t.groupId && objects[t.groupId] && !links.some(l => l.type === 'taskInGroup' && l.from === o.id && l.to === t.groupId))
        link('taskInGroup', o.id, t.groupId, 'fact');
    });

    const stats = { objects: {}, links: {}, basis: {}, unresolved: unresolved.length };
    Object.keys(objects).forEach(k => { const t = objects[k].type; stats.objects[t] = (stats.objects[t] || 0) + 1; });
    links.forEach(l => {
      stats.links[l.type] = (stats.links[l.type] || 0) + 1;
      stats.basis[l.basis] = (stats.basis[l.basis] || 0) + 1;
    });
    return { objects: objects, links: links, unresolved: unresolved, stats: stats };
  }

  function objectsOf(g, type) { return Object.keys(g.objects).map(k => g.objects[k]).filter(o => o.type === type); }
  function linksOf(g, type, q) {
    q = q || {};
    return g.links.filter(l => l.type === type && (q.from == null || l.from === q.from) && (q.to == null || l.to === q.to));
  }

  return {
    OBJECT_TYPES: OBJECT_TYPES, LINK_TYPES: LINK_TYPES, BASIS: BASIS, ME: ME,
    build: build, nameJoin: nameJoin, objectsOf: objectsOf, linksOf: linksOf
  };
});
