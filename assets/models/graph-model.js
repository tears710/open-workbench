/* Open Workbench · 统一关系图谱模型（本体生效图 → 视图派生层）
 * 纯函数、无 DOM：浏览器（ontology-graph.js 引擎）与 node --test 共用。
 * 唯一数据源 = 本体生效图（data/ontology_effective.js 的 __ONTOLOGY_EFFECTIVE__ 或桥 GET /ontology/graph）；
 * 视图禁止再做名称模糊拼接——群→客户等关系一律消费本体链接（bindsCustomer 等）。
 * 三个视图：starView（关系全景星图·业务核）· wxRadialView（微信确定性径向）· entity360（实体聚合）。
 * 口径红线：触达未入项目的客户只进右栏；协作人不与客户伪造连接；未解析绑定不上边。 */
(function (root, factory) {
  const model = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = model;
  else root.OW_GRAPH_MODEL = model;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  /* 阶段推进序（PPL projectStage → 排名；999 履约视为终态）与四档配色（星图着色/图例同源） */
  const STAGE_RANK = { '1': 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '8': 7, '10': 8, '12': 9, '999': 10 };
  const BUCKETS = [
    { id: 'pre', label: '潜在项目', color: '#94a3b8', stages: [1] },
    { id: 'push', label: '方案推进', color: '#2563eb', stages: [2, 3, 4, 5] },
    { id: 'scale', label: '开始上量', color: '#0f9d58', stages: [6, 7] },
    { id: 'win', label: '赢收落地', color: '#d97706', stages: [8, 10, 12, 999] }
  ];
  const COL_COLOR = { met: '#334155', plain: '#b6c2d4' };
  const BE_COLOR = '#0f766e';
  const PLATFORM_COLOR = { dingtalk: '#2563eb', wechat: '#0f9d58' };

  function bucketOf(stage) { const n = Number(stage); return BUCKETS.find(b => b.stages.indexOf(n) >= 0) || BUCKETS[0]; }

  /* 展示短名：去括注 + 逐层剥法人尾巴（…集团股份有限公司 → 示例客户乙）；剥空则回退原名 */
  function shortName(s) {
    const raw = String(s || '').trim();
    let t = raw.replace(/（[^）]*）|\([^)]*\)/g, '').replace(/有限(责任)?公司$/, '');
    while (/(集团|股份|企业)$/.test(t) && t.replace(/(集团|股份|企业)$/, '').length >= 2)
      t = t.replace(/(集团|股份|企业)$/, '');
    return t || raw;
  }

  function roundWan(v) { return Math.round((Number(v) || 0) / 1e4); }
  function num(v) { return Number(v) || 0; }

  /* 生效图归一：objects 兼容 map（物化 JS）与数组（桥 GET /ontology/graph）两种形态 */
  function asGraph(eff) {
    if (!eff || !eff.objects) return null;
    const objects = Array.isArray(eff.objects)
      ? eff.objects.reduce((m, o) => { if (o && o.id) m[o.id] = o; return m; }, {})
      : eff.objects;
    return { objects: objects, links: eff.links || [], unresolved: eff.unresolved || [], sourceStatus: eff.sourceStatus || null };
  }
  function objectsOf(g, type) {
    return Object.keys(g.objects).map(k => g.objects[k]).filter(o => o && o.type === type);
  }
  function linksOf(g, type, q) {
    q = q || {};
    return g.links.filter(l => l.type === type && (q.from == null || l.from === q.from) && (q.to == null || l.to === q.to));
  }

  /* ================= 关系全景星图（业务核）：我 · 客户 · 负责人 · 协作人 ·（可选）群层 ================= */
  function starView(eff, opts) {
    opts = opts || {};
    const g = asGraph(eff);
    if (!g || !g.objects['person:me']) return { ok: false, missing: ['ontology'] };
    const objs = g.objects;
    const meObj = objs['person:me'];
    const nodes = [], links = [];

    const me = {
      id: 'me', kind: 'me', label: meObj.name, oid: 'person:me',
      name: meObj.name, fullName: meObj.fullName, avatar: meObj.avatar, job: meObj.job,
      deptChain: String(meObj.dept || '').split('-').map(s => s.trim()).filter(Boolean).slice(-4)
        .map((t, i, arr) => ({ t: t, cur: i === arr.length - 1 })),
      okr: linksOf(g, 'owns', { from: 'person:me' }).slice(0, 5).map(l => {
        const o = objs[l.to], p = num(o.progress);
        return { id: o.idx, title: o.title, kr: o.krCount, progress: Math.round(p <= 1 && p > 0 ? p * 100 : p) };
      }),
      verdicts: Object.entries(meObj.krVerdicts || {})
        .sort((a, b) => b[1] - a[1]).map(v => ({ label: v[0], count: v[1] })),
      r: 24
    };
    nodes.push(me);

    /* —— 客户聚合（项目 → 客户）—— */
    const custs = new Map(); /* 本体客户 id → 聚合 */
    linksOf(g, 'hasOpportunity').forEach(l => {
      const o = objs[l.to];
      if (!o) return;
      let c = custs.get(l.from);
      if (!c) { c = { obj: objs[l.from], wan: 0, projects: 0, bes: [], stageRank: -1, stage: null, stageName: '', touched: 0, lastTouch: '', touchBasis: '' }; custs.set(l.from, c); }
      c.wan += num(o.price);
      c.projects++;
      const rk = STAGE_RANK[String(o.stage)] || 0;
      if (rk > c.stageRank) { c.stageRank = rk; c.stage = o.stage; c.stageName = o.stageName; }
    });
    linksOf(g, 'manages').forEach(l => { const c = custs.get(l.to); if (c) c.bes.push((objs[l.from] || {}).name); });
    const viewId = oid => 'c:' + String(oid).replace(/^customer:/, '');

    /* 触达：已解析的按链接连回；未解析的只进右栏并标待确认 */
    const touchLinks = linksOf(g, 'touched', { from: 'person:me' });
    const touches = touchLinks.map(l => {
      const c = custs.get(l.to);
      if (c) {
        c.touched += num(l.count);
        if (l.lastAt > c.lastTouch) c.lastTouch = l.lastAt;
        if (!c.touchBasis || l.basis === 'inferred') c.touchBasis = l.basis;
      }
      return { name: l.rawName, count: num(l.count), lastAt: l.lastAt || '', inPipe: !!c, custId: c ? viewId(l.to) : '', basis: l.basis, entity: (objs[l.to] || {}).name || l.to };
    }).concat((g.unresolved || []).map(u => ({
      name: u.name, count: num(u.count), lastAt: u.lastAt || '', inPipe: false, custId: '', basis: 'unresolved', reason: u.reason,
      candidates: (u.candidates || []).map(x => x.name)
    }))).sort((a, b) => String(b.lastAt || '').localeCompare(String(a.lastAt || '')));
    const joinHit = touches.filter(t => t.inPipe).length;

    const beMap = new Map(); /* 花名 → {name, wan, custs} */
    const maxWan = Math.max.apply(null, [1].concat(Array.from(custs.values()).map(c => c.wan)));
    let directWan = 0, directCusts = 0;

    custs.forEach((c, oid) => {
      const b = bucketOf(c.stage);
      const id = viewId(oid);
      nodes.push({
        id: id, kind: 'cust', oid: oid, label: shortName(c.obj.name), name: shortName(c.obj.name), fullName: c.obj.name,
        drawerKey: c.obj.profileKey || null,
        r: Math.round((7 + 16 * Math.sqrt(c.wan / maxWan)) * 10) / 10,
        color: b.color, bucket: b.id, stageName: c.stageName, bucketLabel: b.label,
        wan: roundWan(c.wan), projects: c.projects, bes: c.bes.slice(),
        touched: c.touched, lastTouch: c.lastTouch, touchBasis: c.touchBasis
      });
      if (c.bes.length) {
        c.bes.forEach(be => {
          let n = beMap.get(be);
          if (!n) {
            n = { name: be, wan: 0, custs: 0 };
            beMap.set(be, n);
            nodes.push({ id: 'be:' + be, kind: 'be', oid: 'person:be:' + be, label: be, name: be, sub: '负责人', r: 13, color: BE_COLOR, wan: 0, custs: 0 });
            links.push({ s: 'me', t: 'be:' + be, k: 'own' });
          }
          n.wan += c.wan; n.custs++;
          links.push({ s: 'be:' + be, t: id, k: 'lead' });
        });
      } else {
        directWan += c.wan; directCusts++;
        links.push({ s: 'me', t: id, k: 'direct' });
      }
    });
    beMap.forEach(n => {
      const bn = nodes.find(x => x.id === 'be:' + n.name);
      if (bn) { bn.wan = roundWan(n.wan); bn.custs = n.custs; }
    });

    /* —— 协作人节点（只连「我」，不与客户伪造连接）—— */
    const cols = linksOf(g, 'collaborates', { from: 'person:me' }).map(l => objs[l.to]).filter(Boolean);
    const roleCount = {};
    cols.forEach(p => {
      (p.roles || []).forEach(v => { roleCount[v] = (roleCount[v] || 0) + 1; });
      nodes.push({
        id: 'p:' + String(p.id).replace(/^person:rel:/, ''), kind: 'col', oid: p.id, label: p.name, name: p.name, nick: p.nick, roles: p.roles,
        domain: p.domain, met: p.met, color: p.met ? COL_COLOR.met : COL_COLOR.plain,
        r: p.met ? 8.5 : 7
      });
      links.push({ s: 'me', t: 'p:' + String(p.id).replace(/^person:rel:/, ''), k: 'col', met: p.met });
    });

    /* —— 群层（可选，本体管理图谱用；关系全景默认关）——
     * 排序：客户绑定群优先，其次 @我待回、近窗活跃——上限截断时先保证「客户相关的群」在图面上。 */
    const awMap = {};
    linksOf(g, 'awaitingMe').forEach(l => { awMap[l.from] = num(l.count); });
    const bindMap = {}; /* 群 id → 绑定客户名（bindsCustomer 已按 confirmed/aligned/inferred 解析过 ECID） */
    linksOf(g, 'bindsCustomer').forEach(l => {
      (bindMap[l.from] = bindMap[l.from] || []).push((objs[l.to] || {}).name || l.to);
    });
    const openByGroup = {};
    g.links.forEach(l => {
      if (l.type !== 'taskInGroup') return;
      const t = objs[l.from];
      if (t && t.type === 'task' && t.status !== 'done' && t.status !== 'dropped') openByGroup[l.to] = (openByGroup[l.to] || 0) + 1;
    });
    let groupsShown = 0, awaitingShown = 0, boundShown = 0;
    if (opts.groups && opts.groups !== 'none') {
      const boundOnly = opts.groups === 'bound';
      const plat = !boundOnly && opts.groups !== 'all' ? opts.groups : '';
      const gs = objectsOf(g, 'group')
        .filter(x => (!plat || x.platform === plat) && (!boundOnly || bindMap[x.id]))
        .sort((a, b) => (!!bindMap[b.id] - !!bindMap[a.id])
          || (awMap[b.id] || 0) - (awMap[a.id] || 0)
          || num(b.msgCount7) - num(a.msgCount7)
          || String(b.lastMsgAt || '').localeCompare(String(a.lastMsgAt || '')))
        .slice(0, opts.groupCap || 30);
      gs.forEach(x => {
        const aw = awMap[x.id] || 0, bd = bindMap[x.id] || null;
        groupsShown++; if (aw) awaitingShown++; if (bd) boundShown++;
        nodes.push({
          id: x.id, kind: 'group', oid: x.id, label: x.name || x.id, name: x.name || x.id,
          r: Math.max(4, Math.min(11, 3 + Math.log(1 + (aw ? aw * 8 : num(x.msgCount7))) * 1.4)) + (bd ? 1 : 0),
          color: PLATFORM_COLOR[x.platform] || '#64748b', hot: aw > 0, bound: !!bd,
          data: {
            platform: x.platform, single: !!x.single, awaiting: aw, msgCount7: num(x.msgCount7), memberCount: num(x.memberCount),
            custKeys: x.custKeys || [], custs: bd ? bd.slice() : [], openTasks: openByGroup[x.id] || 0
          }
        });
        links.push({ s: 'me', t: x.id, k: 'grp' });
      });
      const inView = {};
      nodes.forEach(n => { inView[n.id] = true; });
      linksOf(g, 'bindsCustomer').forEach(l => {
        if (inView[l.from] && inView[viewId(l.to)]) links.push({ s: l.from, t: viewId(l.to), k: 'gcust', basis: l.basis });
      });
    }

    const custList = Array.from(custs.values());
    const stats = {
      cust: custList.length, pipelineWan: roundWan(custList.reduce((s, c) => s + c.wan, 0)),
      col: cols.length, met: cols.filter(p => p.met).length, be: beMap.size,
      touch: touches.length, joinHit: joinHit,
      touchedNodes: custList.filter(c => c.touched > 0).length,
      unresolved: (g.unresolved || []).length,
      inferred: touchLinks.filter(l => l.basis === 'inferred').length,
      groups: groupsShown, awaiting: awaitingShown, bound: boundShown
    };

    const salesRank = Array.from(beMap.values()).sort((a, b) => b.wan - a.wan)
      .map(n => ({ name: n.name, wan: roundWan(n.wan), custs: n.custs }));
    const bucketStat = {};
    custList.forEach(c => { const b = bucketOf(c.stage); bucketStat[b.id] = (bucketStat[b.id] || 0) + 1; });
    const relTop = cols.slice()
      .sort((a, b) => (b.met - a.met) || ((b.roles || []).length - (a.roles || []).length))
      .slice(0, 6)
      .map(p => ({ name: p.name, nick: p.nick, roles: p.roles, domain: p.domain, met: p.met }));

    /* 右栏「群与我」面板：本体群精选（@我待回优先，其次近窗活跃） */
    const imGroups = objectsOf(g, 'group')
      .map(x => ({ id: x.id, platform: x.platform, name: x.name, memberCount: num(x.memberCount), msgCount7: num(x.msgCount7), lastMsgAt: x.lastMsgAt || '', awaiting: awMap[x.id] || 0, custKeys: x.custKeys || [] }))
      .sort((a, b) => (b.awaiting - a.awaiting) || (b.msgCount7 - a.msgCount7) || String(b.lastMsgAt).localeCompare(String(a.lastMsgAt)))
      .slice(0, 10);

    return {
      ok: true, missing: [],
      me: me, nodes: nodes, links: links,
      buckets: BUCKETS.map(b => ({ id: b.id, label: b.label, color: b.color, count: bucketStat[b.id] || 0 })),
      stats: stats,
      salesRank: salesRank, directWan: roundWan(directWan), directCusts: directCusts,
      touches: touches.slice(0, 8),
      relTop: relTop,
      roleChips: Object.keys(roleCount).sort((a, b) => roleCount[b] - roleCount[a])
        .map(r => ({ role: r, count: roleCount[r] })),
      im: {
        groups: imGroups,
        groupsCount: objectsOf(g, 'group').length,
        personsCount: objectsOf(g, 'person').length,
        sourceStatus: g.sourceStatus
      }
    };
  }

  /* ================= 微信径向视图：平台=wechat 的确定性三环（客户/群/人） ================= */
  function wxRadialView(eff, opts) {
    opts = opts || {};
    const g = asGraph(eff);
    if (!g || !g.objects['person:me']) return { ok: false, missing: ['ontology'] };
    const objs = g.objects;
    const meObj = objs['person:me'];
    const scope = opts.scope || 'related';
    const custFilter = opts.cust || '';
    const peopleTop = opts.peopleTop == null ? 40 : num(opts.peopleTop);

    /* 分钟级活统计覆盖（data/wechat.js）：仅权重与热态，节点身份一律本体 */
    const live = {};
    (opts.wxLive || []).forEach(x => { if (x && x.id) live[String(x.id)] = x; });
    const awMap = {};
    linksOf(g, 'awaitingMe').forEach(l => { awMap[l.from] = num(l.count); });
    function liveOf(x) {
      const l = live[String(x.id || '').replace(/^group:wx:/, '')];
      if (!l) return {
        custKeys: x.custKeys || [], awaiting: awMap[x.id] || 0,
        msgAll: num(x.msgAll), msgD30: num(x.msgD30), mineAll: num(x.mineAll),
        msgWin: num(x.msgWin), scopeWindow: num(x.scopeWindow),
        memberCount: num(x.memberCount), unread: 0
      };
      const at = l.atMe || {};
      return {
        custKeys: Array.isArray(l.custKeys) ? l.custKeys : [],
        awaiting: at.unreplied ? (num(at.all)) : 0,
        msgAll: num(l.msg && l.msg.all), msgD30: num(l.msg && l.msg.d30),
        mineAll: num(l.mine && l.mine.all), msgWin: num(x.msgWin), scopeWindow: num(x.scopeWindow),
        memberCount: num(l.memberCount), unread: num(l.unread)
      };
    }

    const rows = objectsOf(g, 'group')
      .filter(x => x.platform === 'wechat')
      .map(x => ({ g: x, live: liveOf(x) }));
    const related = r => r.live.custKeys.length > 0;
    const active = r => r.live.msgD30 > 0 || related(r);
    const inScope = r => scope === 'all' ? true : scope === 'active' ? active(r) : related(r);
    let view = rows.filter(inScope);
    if (custFilter) view = view.filter(r => r.live.custKeys.indexOf(custFilter) >= 0);
    /* 客户触发构建的范围（tools/wechat_groups.json scopes）：只画圈选中的群/私聊 */
    const build = opts.build || null;
    if (build) {
      const sel = {};
      (build.groups || []).forEach(id => { sel['group:wx:' + String(id)] = true; });
      (build.singles || []).forEach(id => { sel['group:wx:' + String(id)] = true; });
      if (Object.keys(sel).length) view = view.filter(r => sel[r.g.id]);
    }

    /* 客户内环：经本体 bindsCustomer 链接（群→客户边），不做名称拼接 */
    const custNodes = new Map(); /* customer id → node */
    const gcustLinks = [];
    linksOf(g, 'bindsCustomer').forEach(l => {
      const inView = view.some(r => r.g.id === l.from);
      if (!inView || !objs[l.to]) return;
      if (!custNodes.has(l.to)) {
        const c = objs[l.to];
        custNodes.set(l.to, { id: 'c:' + String(l.to).replace(/^customer:/, ''), kind: 'cust', oid: l.to, label: shortName(c.name), name: shortName(c.name), fullName: c.name, drawerKey: c.profileKey || null, r: 9, color: '#d97706', groups: 0 });
      }
      custNodes.get(l.to).groups++;
      gcustLinks.push({ s: l.from, t: custNodes.get(l.to).id, k: 'gcust', basis: l.basis, custKey: l.custKey || '' });
    });

    /* 人外环：activeIn（活跃于）按共同入图群数取前 N（链接形态 from=person to=group） */
    const pc = {}, gOf = {};
    linksOf(g, 'activeIn').forEach(a => {
      if (!view.some(r => r.g.id === a.to)) return;
      pc[a.from] = (pc[a.from] || 0) + 1;
      (gOf[a.from] = gOf[a.from] || []).push(a.to);
    });
    const people = Object.keys(pc).sort((a, b) => pc[b] - pc[a]).slice(0, peopleTop);
    const nodes = [{ id: 'me', kind: 'me', oid: 'person:me', label: meObj.name || '我', name: meObj.name || '我', r: 13 }]
      .concat(Array.from(custNodes.values()))
      .concat(view.map(r => ({
        id: r.g.id, kind: 'group', oid: r.g.id, label: r.g.name || r.g.id, name: r.g.name || r.g.id,
        r: Math.max(4, Math.min(11, 3 + Math.log(1 + (r.live.msgWin || r.live.msgAll)) * 1.6)),
        color: '#64748b', hot: r.live.awaiting > 0, bound: related(r),
        data: {
          platform: 'wechat', single: !!r.g.single, awaiting: r.live.awaiting, msgAll: r.live.msgAll, msgD30: r.live.msgD30,
          msgWin: r.live.msgWin, scopeWindow: r.live.scopeWindow, mineAll: r.live.mineAll,
          memberCount: r.live.memberCount, custKeys: r.live.custKeys, unread: r.live.unread, lastMsgAt: r.g.lastMsgAt || ''
        }
      })))
      .concat(people.map(pid => {
        const p = objs[pid] || {};
        return { id: pid, kind: 'person', oid: pid, label: p.name || pid, name: p.name || pid, r: 3, color: '#94a3b8', data: { groups: pc[pid], org: p.org || '' } };
      }));
    const links = gcustLinks.concat(
      view.filter(r => r.live.mineAll > 0).map(r => ({ s: 'me', t: r.g.id, k: 'gme', w: Math.min(4, 1 + Math.log(1 + r.live.mineAll) / 2) })),
      linksOf(g, 'activeIn').filter(a => people.indexOf(a.from) >= 0 && view.some(r => r.g.id === a.to))
        .map(a => ({ s: a.from, t: a.to, k: 'pgrp', w: 0.7, msg: num(a.msgCount7) }))
    );
    const custOptions = {};
    rows.forEach(r => { (r.live.custKeys || []).forEach(k => { custOptions[k] = (custOptions[k] || 0) + 1; }); });
    return {
      ok: true, missing: [],
      nodes: nodes, links: links,
      me: { name: meObj.name || '我' },
      stats: {
        cust: custNodes.size,
        groups: view.length,
        singles: view.filter(r => r.g.single).length,
        unbound: view.filter(r => !related(r)).length,
        people: people.length,
        awaiting: view.filter(r => r.live.awaiting > 0).length
      },
      custOptions: Object.keys(custOptions).sort((a, b) => custOptions[b] - custOptions[a] || (a < b ? -1 : 1))
        .map(k => ({ k: k, c: custOptions[k] }))
    };
  }

  /* ================= 实体 360：单实体的聚合 KPI + 关系分组 + 行为留痕 ================= */
  function entity360(eff, oid) {
    const g = asGraph(eff);
    if (!g || !g.objects[oid]) return null;
    const objs = g.objects;
    const o = objs[oid];
    const nameOf = id => (objs[id] && (objs[id].name || objs[id].title)) || id;
    const mine = g.links.filter(l => l.from === oid || l.to === oid);
    const groupsMap = {};
    mine.forEach(l => {
      const dir = l.from === oid ? 'out' : 'in';
      (groupsMap[l.type] = groupsMap[l.type] || []).push({
        dir: dir, id: dir === 'out' ? l.to : l.from, name: nameOf(dir === 'out' ? l.to : l.from),
        basis: l.basis, count: l.count, custKey: l.custKey || '', msg: num(l.msgCount7), lastAt: l.lastAt || ''
      });
    });
    Object.keys(groupsMap).forEach(t => {
      groupsMap[t].sort((a, b) => b.msg - a.msg || String(a.name).localeCompare(String(b.name)));
    });

    const kpi = [];
    if (o.type === 'customer') {
      const opps = (groupsMap.hasOpportunity || []).map(x => objs[x.id]).filter(Boolean);
      const wan = roundWan(opps.reduce((s, p) => s + num(p.price), 0));
      let deepest = null, rank = -1;
      opps.forEach(p => { const rk = STAGE_RANK[String(p.stage)] || 0; if (rk > rank) { rank = rk; deepest = p.stageName; } });
      const touches = groupsMap.touched || [];
      const lastTouch = touches.reduce((m, x) => (x.lastAt > m ? x.lastAt : m), '');
      const deepestOpp = opps.reduce((best, p) => ((STAGE_RANK[String(p.stage)] || 0) > (best ? (STAGE_RANK[String(best.stage)] || 0) : -1) ? p : best), null);
      const boundGroups = new Set((groupsMap.bindsCustomer || []).map(x => x.id));
      const taskIds = new Set();
      g.links.forEach(l => {
        if (l.type === 'taskAbout' && l.to === oid) taskIds.add(l.from);
        if (l.type === 'taskInGroup' && boundGroups.has(l.to)) taskIds.add(l.from);
      });
      const openTasks = Array.from(taskIds).filter(id => {
        const t = objs[id];
        return t && t.type === 'task' && t.status !== 'done' && t.status !== 'dropped';
      }).length;
      const awaitingN = g.links.filter(l => l.type === 'awaitingMe' && boundGroups.has(l.from)).reduce((s, l) => s + num(l.count || 1), 0);
      kpi.push(
        { label: '项目金额', value: '¥' + wan + ' 万' },
        { label: '项目数', value: opps.length },
        { label: '最深阶段', value: deepest || '—' },
        { label: '赢率', value: deepestOpp && num(deepestOpp.winRate) ? num(deepestOpp.winRate) + '%' : '—' },
        { label: '预计收入', value: (deepestOpp && deepestOpp.expectedGaapStartDate) || '—' },
        { label: '触达', value: touches.reduce((s, x) => s + num(x.count), 0) + (lastTouch ? ' · ' + String(lastTouch).slice(5, 10) : '') },
        { label: '相关群', value: (groupsMap.bindsCustomer || []).length },
        { label: '负责人', value: (groupsMap.manages || []).map(x => x.name).join('、') || '直接客户' },
        { label: '未闭环待办', value: openTasks },
        { label: '群@我', value: awaitingN }
      );
    } else if (o.type === 'group') {
      const grpTasks = g.links.filter(l => l.type === 'taskInGroup' && l.to === oid).map(l => objs[l.from]).filter(Boolean);
      const grpOpen = grpTasks.filter(t => t.status !== 'done' && t.status !== 'dropped').length;
      kpi.push(
        { label: '平台', value: o.platform === 'wechat' ? '微信' : '钉钉' },
        { label: '绑定客户', value: (groupsMap.bindsCustomer || []).map(x => x.name).join('、') || ((o.custKeys || []).join('、') || '待确认') },
        { label: '@我待回', value: num((groupsMap.awaitingMe || [])[0] && groupsMap.awaitingMe[0].count) },
        { label: '未闭环待办', value: grpOpen },
        { label: '活跃人数', value: new Set((groupsMap.activeIn || []).map(x => x.id)).size },
        { label: '消息', value: '7天 ' + num(o.msgCount7) + (o.msgD30 ? ' · 30天 ' + num(o.msgD30) : '') },
        { label: '成员', value: num(o.memberCount) }
      );
    } else if (o.type === 'task') {
      /* 待办：状态/截止/来源 + 归属客户与所属群（taskAbout / taskInGroup 反向查） */
      const ST_TASK = { todo: '待办', doing: '进行中', done: '已完成', dropped: '已放弃' };
      const raw = String(o.due || '');
      let dueTxt = '';
      if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) dueTxt = raw.slice(5);
      else {
        const ms = Date.parse(raw.replace(' ', 'T'));
        if (Number.isFinite(ms)) {
          const d2 = new Date(ms), two = n => (n < 10 ? '0' : '') + n;
          dueTxt = two(d2.getMonth() + 1) + '-' + two(d2.getDate()) + ' ' + two(d2.getHours()) + ':' + two(d2.getMinutes());
        } else if (raw) dueTxt = raw.slice(0, 10);
      }
      kpi.push(
        { label: '状态', value: ST_TASK[o.status] || o.status || '待办' },
        { label: '截止', value: dueTxt || '—' },
        { label: '来源', value: o.source === 'dingtalk.atme' ? '群内@我' : '钉钉任务' },
        { label: '优先级', value: num(o.priority) || '—' },
        { label: '归属客户', value: (groupsMap.taskAbout || []).map(x => x.name).join('、') || '—' },
        { label: '所属群', value: (groupsMap.taskInGroup || []).map(x => x.name).join('、') || '—' }
      );
    } else if (o.type === 'person') {
      const gs = new Set((groupsMap.activeIn || []).map(x => x.id));
      kpi.push(
        { label: '角色', value: o.role === 'me' ? '我' : o.role === 'be' ? '负责人' : o.role === 'collaborator' ? '协作人' : '联系人' },
        { label: '机构', value: o.org || (groupsMap.belongsTo || []).map(x => x.name).join('、') || '—' },
        { label: '活跃群', value: gs.size },
        { label: '负责客户', value: (groupsMap.manages || []).length },
        { label: '来源', value: o.platform || '—' }
      );
    } else if (o.type === 'opportunity') {
      kpi.push(
        { label: '金额', value: '¥' + roundWan(num(o.price)) + ' 万' },
        { label: '阶段', value: o.stageName || String(o.stage || '—') },
        { label: '客户', value: nameOf(o.customerId) }
      );
    } else if (o.type === 'org') {
      kpi.push({ label: '成员', value: new Set((groupsMap.belongsTo || []).map(x => x.id)).size });
    } else if (o.type === 'objective') {
      const p = num(o.progress);
      kpi.push({ label: '进度', value: Math.round(p <= 1 && p > 0 ? p * 100 : p) + '%' }, { label: 'KR', value: num(o.krCount) });
    }

    return {
      oid: oid, uid: o.uid || '', type: o.type, name: o.name || o.title || oid,
      kpi: kpi,
      links: groupsMap,
      events: o.events || [],
      sources: o.sources || [], platform: o.platform || '', curated: !!o.curated, manual: !!o.manual
    };
  }

  /* ================= 今日：待办 / @我 / 近期日程 / 同事交流 =================
   * 数据：生效图（task 对象 + ownsTask/taskAbout/taskInGroup 边）+ 统一时间线。
   * 口径：未完成 = todo/doing；逾期按本地日界；无截止的 @我 不进待办（归 @我 队列，避免与群待回重复）。 */
  function todayView(eff, timeline, opts) {
    const g = asGraph(eff);
    if (!g) return { ok: false, missing: ['ontology'] };
    opts = opts || {};
    const now = opts.now ? (Date.parse(String(opts.now)) || Date.now()) : Date.now();
    const day = new Date(now); day.setHours(0, 0, 0, 0);
    const dayStart = day.getTime(), dayEnd = dayStart + 864e5, horizon = dayStart + 3 * 864e5;
    const nameOf = id => (g.objects[id] && (g.objects[id].name || g.objects[id].title)) || id;

    const taskCust = {}, taskGroup = {};
    for (const l of g.links) {
      if (l.type === 'taskAbout') (taskCust[l.from] = taskCust[l.from] || []).push(l.to);
      if (l.type === 'taskInGroup') (taskGroup[l.from] = taskGroup[l.from] || []).push(l.to);
    }
    const rows = Object.values(g.objects).filter(o => o.type === 'task' && o.status !== 'done' && o.status !== 'dropped').map(o => {
      const ms = Date.parse(String(o.due || '').replace(' ', 'T'));
      const hasDue = Number.isFinite(ms);
      return {
        id: o.id, uid: o.uid || '', title: o.title || o.name || o.id, status: o.status || 'todo',
        due: o.due || '', source: o.source || '', priority: num(o.priority), url: o.url || '',
        custs: (taskCust[o.id] || []).map(nameOf), groups: (taskGroup[o.id] || []).map(nameOf),
        ms: hasDue ? ms : 0,
        overdue: hasDue && ms < dayStart, today: hasDue && ms >= dayStart && ms < dayEnd,
        soon: hasDue && ms >= dayEnd && ms < horizon
      };
    });
    const byDue = (a, b) => (a.ms - b.ms) || (b.priority - a.priority);
    const overdue = rows.filter(r => r.overdue).sort(byDue);
    const today = rows.filter(r => r.today).sort(byDue);
    const soon = rows.filter(r => r.soon).sort(byDue);
    /* 无截止只留正式任务（@我 无截止归 @我 队列，避免重复计数） */
    const undated = rows.filter(r => !r.ms && r.source === 'dingtalk.task')
      .sort((a, b) => b.priority - a.priority).slice(0, 5);

    const aw = {};
    for (const l of g.links) if (l.type === 'awaitingMe') aw[l.from] = (aw[l.from] || 0) + num(l.count || 1);
    const awaiting = Object.keys(aw).map(id => ({
      id: id, uid: (g.objects[id] || {}).uid || '', name: nameOf(id),
      platform: (g.objects[id] || {}).platform || '', count: aw[id],
      custs: g.links.filter(l => l.type === 'bindsCustomer' && l.from === id).map(l => nameOf(l.to))
    })).sort((a, b) => b.count - a.count).slice(0, 8);

    const evs = (timeline && timeline.events) || [];
    const meetings = evs.filter(e => e.type === 'meeting' && e.atMs >= dayStart && e.atMs < horizon)
      .map(e => ({ at: e.at, atMs: e.atMs, title: e.title, subjects: (e.subjectIds || []).map(nameOf) }));
    const cutoff7 = now - 7 * 864e5;
    const chats = {};
    evs.filter(e => e.type === 'colleague_chat' && e.atMs >= cutoff7).forEach(e => {
      (e.subjectIds || []).forEach(id => {
        if (!g.objects[id] || g.objects[id].type !== 'person') return;
        const c = chats[id] = chats[id] || { id: id, uid: g.objects[id].uid || '', name: nameOf(id), count: 0, lastAt: '', topics: [] };
        c.count += num(e.count);
        if (String(e.at) > String(c.lastAt)) c.lastAt = e.at;
        (e.topics || []).forEach(t => { if (c.topics.indexOf(t) < 0) c.topics.push(t); });
      });
    });
    const colleagues = Object.values(chats).sort((a, b) => b.count - a.count || String(b.lastAt).localeCompare(String(a.lastAt))).slice(0, 8);

    return {
      ok: true, now: new Date(now).toISOString(), generatedAt: (timeline && timeline.generatedAt) || '',
      tasks: { overdue: overdue, today: today, soon: soon, undated: undated, open: rows.length },
      awaiting: awaiting, meetings: meetings, colleagues: colleagues
    };
  }

  return {
    asGraph: asGraph, objectsOf: objectsOf, linksOf: linksOf,
    starView: starView, wxRadialView: wxRadialView, entity360: entity360, todayView: todayView,
    bucketOf: bucketOf, shortName: shortName,
    STAGE_RANK: STAGE_RANK, BUCKETS: BUCKETS, PLATFORM_COLOR: PLATFORM_COLOR
  };
});
