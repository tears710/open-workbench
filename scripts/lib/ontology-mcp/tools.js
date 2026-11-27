'use strict';
/* Open Workbench · 本体 MCP 工具目录（只读）
 *
 * 数据面：data/ontology_graph.json（scripts/ontology 物化的全量图；mtime 缓存热重载）。
 * 8 个只读工具：lookup / get_entity / neighbors / path / groups / people / pending / stats。
 * 红线：与 mcpserver 同款——只读、无凭据、错误串截断；整包超 512KB 引导用过滤参数收敛。
 */
const fs = require('fs');
const path = require('path');
const config = require('../config');
const ontActions = require('../ontology/actions');
const ontIndex = require('../ontology/index');

const MAX_TEXT = 512 * 1024;
const MAX_LIST = 200;
const MAX_SUBGRAPH = 300;

/* ---------------- 图加载（mtime 缓存）：优先生效图（派生+策展 overlay），回落派生图 ---------------- */
let cache = null;
function loadGraph(root) {
  const dir = path.join(root || config.ROOT, 'data');
  const cands = [path.join(dir, 'ontology_effective.json'), path.join(dir, 'ontology_graph.json')];
  const fp = cands.filter(p => { try { fs.statSync(p); return true; } catch (e) { return false; } })[0];
  if (!fp) return { error: '本体图不存在：data/ontology_effective.json / ontology_graph.json（先 npm run refresh -- --only ontology）' };
  let st;
  try { st = fs.statSync(fp); } catch (e) {
    return { error: '本体图不存在：data/ontology_graph.json（先 npm run refresh -- --only ontology）' };
  }
  if (cache && cache.fp === fp && cache.mtimeMs === st.mtimeMs) return cache.g;
  let j;
  try { j = JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return { error: '本体图不是合法 JSON：' + String(e.message || e).slice(0, 120) }; }
  /* 邻接表预建（出/入双向） */
  const adj = new Map();
  const addE = (a, b, l) => { if (!adj.has(a)) adj.set(a, []); adj.get(a).push({ other: b, link: l }); };
  for (const l of j.links || []) { addE(l.from, l.to, l); addE(l.to, l.from, l); }
  cache = { fp, mtimeMs: st.mtimeMs, g: { doc: j, adj, generatedAt: j.generatedAt || '', sourceStatus: j.sourceStatus || {} } };
  return cache.g;
}

function loadTimeline(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root || config.ROOT, 'data', 'ontology_timeline.json'), 'utf8')); } catch (e) { return null; }
}

/* ---------------- 工具实现 ---------------- */
function textResult(obj, isError) {
  let text;
  try { text = JSON.stringify(obj); } catch (e) { text = String(obj); }
  return { content: [{ type: 'text', text: String(text == null ? '' : text).slice(0, MAX_TEXT) }], isError: isError === true ? true : undefined };
}
function err(note) { return textResult({ ok: false, note: String(note).slice(0, 300) }, true); }

/* 名称/别名/wxid/cid 统一解析：精确 > 前缀 > 包含；同名多个全列出（不替用户猜） */
function lookupIn(g, q) {
  const needle = String(q || '').trim();
  if (!needle) return [];
  const lower = needle.toLowerCase();
  const hits = [];
  for (const o of Object.values(g.doc.objects || {})) {
    const names = [o.name, o.fullName, o.nick, o.cid, o.ecid, o.wxId, o.profileKey].concat(o.aliases || []).filter(Boolean).map(String);
    let score = 0;
    for (const n of names) {
      if (n === needle) { score = 3; break; }
      if (n.toLowerCase().startsWith(lower)) { score = Math.max(score, 2); }
      else if (n.toLowerCase().indexOf(lower) >= 0) { score = Math.max(score, 1); }
    }
    if (o.id === needle) score = 4;
    if (!score && needle.length >= 3 && o.id.indexOf(needle) >= 0) score = 1; /* id 片段（wxid/cid 截段）可查 */
    if (score) hits.push({ id: o.id, type: o.type, name: o.name || o.id, platform: o.platform || '', role: o.role || '', score });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, 20);
}
function resolveOne(g, ref) {
  const byId = (g.doc.objects || {})[String(ref || '')];
  if (byId) return { id: byId.id };
  const hits = lookupIn(g, ref);
  if (!hits.length) return { error: '未找到实体：' + String(ref).slice(0, 60) };
  if (hits[0].score < 3 && hits.length > 1) return { error: '候选不唯一，请用 id 指定', candidates: hits.slice(0, 10) };
  return { id: hits[0].id };
}

const TOOLS = [
  {
    name: 'sa_ontology_lookup', scope: 'ontology',
    description: '按名称/别名/花名/wxid/cid/ECID 解析本体实体（人/群/客户/商机/目标/机构），返回候选清单与本体 id',
    inputSchema: { type: 'object', properties: { q: { type: 'string', description: '名称或标识片段' } }, required: ['q'] },
    handler(args, root) {
      const g = loadGraph(root); if (g.error) return err(g.error);
      return textResult({ ok: true, hits: lookupIn(g, args.q) });
    }
  },
  {
    name: 'sa_ontology_get_entity', scope: 'ontology',
    description: '取实体详情与一度关系（边按类型聚合计数 + 明细上限 80 条）',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: '本体 id 或名称（经 lookup 解析）' } }, required: ['id'] },
    handler(args, root) {
      const g = loadGraph(root); if (g.error) return err(g.error);
      const r = resolveOne(g, args.id); if (r.error) return err(r.error);
      const o = g.doc.objects[r.id];
      const edges = (g.adj.get(r.id) || []);
      const byType = {};
      edges.forEach(e => { const k = e.link.type + (e.link.from === r.id ? '→' : '←'); byType[k] = (byType[k] || 0) + 1; });
      return textResult({
        ok: true, entity: o, degree: edges.length, linkCounts: byType,
        links: edges.slice(0, 80).map(e => ({ type: e.link.type, basis: e.link.basis, source: e.link.source, with: e.other, withName: (g.doc.objects[e.other] || {}).name || '' }))
      });
    }
  },
  {
    name: 'sa_ontology_neighbors', scope: 'ontology',
    description: 'N 度关系展开（depth≤2），可按边类型/可信度过滤，返回子图',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' }, depth: { type: 'number', description: '1 或 2，默认 1' },
        type: { type: 'string', description: '边类型过滤（memberOf/awaitingMe/collaborates/manages/hasOpportunity/touched/owns/activeIn/belongsTo）' },
        basis: { type: 'string', description: '可信度过滤（fact/confirmed/aligned/inferred）' }
      },
      required: ['id']
    },
    handler(args, root) {
      const g = loadGraph(root); if (g.error) return err(g.error);
      const r = resolveOne(g, args.id); if (r.error) return err(r.error);
      const depth = Math.min(Math.max(Number(args.depth) || 1, 1), 2);
      const typeF = args.type ? String(args.type) : null, basisF = args.basis ? String(args.basis) : null;
      const seen = new Set([r.id]), links = [];
      let frontier = [r.id];
      for (let d = 0; d < depth && frontier.length && seen.size < MAX_SUBGRAPH; d++) {
        const next = [];
        for (const id of frontier) {
          for (const e of (g.adj.get(id) || [])) {
            if (typeF && e.link.type !== typeF) continue;
            if (basisF && e.link.basis !== basisF) continue;
            if (seen.size >= MAX_SUBGRAPH) break;
            if (!seen.has(e.other)) { seen.add(e.other); next.push(e.other); }
            links.push(e.link);
          }
        }
        frontier = next;
      }
      const objects = {};
      for (const id of seen) objects[id] = g.doc.objects[id];
      return textResult({ ok: true, center: r.id, depth, objects, links: links.slice(0, MAX_SUBGRAPH * 2), truncated: seen.size >= MAX_SUBGRAPH });
    }
  },
  {
    name: 'sa_ontology_path', scope: 'ontology',
    description: '两实体间最短关系路径（BFS，≤6 跳）',
    inputSchema: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } }, required: ['from', 'to'] },
    handler(args, root) {
      const g = loadGraph(root); if (g.error) return err(g.error);
      const a = resolveOne(g, args.from); if (a.error) return err(a.error);
      const b = resolveOne(g, args.to); if (b.error) return err(b.error);
      if (a.id === b.id) return textResult({ ok: true, path: [a.id], hops: 0 });
      const prev = new Map([[a.id, null]]);
      const queue = [a.id];
      let found = false;
      while (queue.length && !found) {
        const cur = queue.shift();
        const hops = (() => { let n = 0, p = cur; while (prev.get(p)) { n++; p = prev.get(p).from; } return n; })();
        if (hops >= 6) continue;
        for (const e of (g.adj.get(cur) || [])) {
          if (prev.has(e.other)) continue;
          prev.set(e.other, { from: cur, link: e.link });
          if (e.other === b.id) { found = true; break; }
          queue.push(e.other);
        }
      }
      if (!prev.has(b.id)) return textResult({ ok: true, path: [], hops: -1, note: '6 跳内不连通' });
      const pathArr = [];
      let p = b.id;
      while (p) { const pr = prev.get(p); pathArr.unshift({ id: p, name: (g.doc.objects[p] || {}).name || '', via: pr ? { type: pr.link.type, basis: pr.link.basis } : null }); p = pr ? pr.from : null; }
      return textResult({ ok: true, hops: pathArr.length - 1, path: pathArr });
    }
  },
  {
    name: 'sa_ontology_groups', scope: 'ontology',
    description: '群清单与活跃指标：@我待回数 / 近窗消息数 / 成员数 / 关联客户键；可按平台与阈值过滤',
    inputSchema: {
      type: 'object',
      properties: {
        platform: { type: 'string', description: 'dingtalk | wechat' },
        awaitingOnly: { type: 'boolean', description: '只看有 @我待回的群' },
        minMsg7: { type: 'number' }, limit: { type: 'number' }
      }
    },
    handler(args, root) {
      const g = loadGraph(root); if (g.error) return err(g.error);
      const aw = {};
      (g.doc.links || []).filter(l => l.type === 'awaitingMe').forEach(l => { aw[l.from] = l.count || 1; });
      let rows = Object.values(g.doc.objects || {}).filter(o => o.type === 'group');
      if (args.platform) rows = rows.filter(o => o.platform === args.platform);
      if (args.awaitingOnly) rows = rows.filter(o => aw[o.id]);
      if (Number(args.minMsg7) > 0) rows = rows.filter(o => (o.msgCount7 || 0) >= Number(args.minMsg7));
      rows = rows.map(o => ({
        id: o.id, name: o.name, platform: o.platform, memberCount: o.memberCount || 0,
        msgCount7: o.msgCount7 || 0, awaiting: aw[o.id] || 0, lastMsgAt: o.lastMsgAt || '', custKeys: o.custKeys || []
      })).sort((a, b) => (b.awaiting - a.awaiting) || (b.msgCount7 - a.msgCount7));
      const lim = Math.min(Math.max(Number(args.limit) || 50, 1), MAX_LIST);
      return textResult({ ok: true, total: rows.length, groups: rows.slice(0, lim) });
    }
  },
  {
    name: 'sa_ontology_people', scope: 'ontology',
    description: '人脉清单：按角色（me/collaborator/bte/contact）/ 平台（dingtalk/wechat/relations）/ 机构过滤',
    inputSchema: {
      type: 'object',
      properties: { role: { type: 'string' }, platform: { type: 'string' }, org: { type: 'string' }, limit: { type: 'number' } }
    },
    handler(args, root) {
      const g = loadGraph(root); if (g.error) return err(g.error);
      let rows = Object.values(g.doc.objects || {}).filter(o => o.type === 'person');
      if (args.role) rows = rows.filter(o => o.role === args.role);
      if (args.platform) rows = rows.filter(o => String(o.platform || '').indexOf(String(args.platform)) >= 0);
      if (args.org) rows = rows.filter(o => String(o.org || '').indexOf(String(args.org)) >= 0);
      const lim = Math.min(Math.max(Number(args.limit) || 50, 1), MAX_LIST);
      return textResult({
        ok: true, total: rows.length,
        people: rows.slice(0, lim).map(o => ({ id: o.id, name: o.name, nick: o.nick || '', role: o.role || '', platform: o.platform || '', org: o.org || '', wxId: o.wxId || '' }))
      });
    }
  },
  {
    name: 'sa_ontology_pending', scope: 'ontology',
    description: '待确认清单：解析不出唯一实体的触达叫法（多候选/无候选），登记别名表即确认',
    inputSchema: { type: 'object', properties: {} },
    handler(args, root) {
      const g = loadGraph(root); if (g.error) return err(g.error);
      return textResult({ ok: true, total: (g.doc.unresolved || []).length, unresolved: (g.doc.unresolved || []).slice(0, MAX_LIST) });
    }
  },
  {
    name: 'sa_ontology_timeline', scope: 'ontology',
    description: '行为留痕：带 id 取该实体事件；不带 id 查统一时间线（90 天），可按 type/subject/from/to 过滤。只读、无正文',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '本体 id 或名称（省略则查全局时间线）' },
        subject: { type: 'string', description: '主体 id 或名称（全局时间线过滤）' },
        type: { type: 'string', description: 'touch/atme/meeting/report/crs/colleague_chat' },
        from: { type: 'string', description: '起始时间（YYYY-MM-DD）' },
        to: { type: 'string', description: '截止时间（YYYY-MM-DD）' },
        limit: { type: 'number' }
      }
    },
    handler(args, root) {
      const lim = Math.min(Math.max(Number(args.limit) || 20, 1), 200);
      if (args.id) {
        const g = loadGraph(root); if (g.error) return err(g.error);
        const r = resolveOne(g, args.id); if (r.error) return err(r.error);
        const o = g.doc.objects[r.id];
        return textResult({ ok: true, id: r.id, name: o.name, events: (o.events || []).slice(0, Math.min(lim, 50)) });
      }
      const t = loadTimeline(root);
      if (!t) return err('时间线未物化：先跑 npm run refresh -- --only ontology');
      let evs = t.events || [];
      if (args.type) evs = evs.filter(e => e.type === args.type);
      if (args.subject) {
        const g = loadGraph(root); if (g.error) return err(g.error);
        const r = resolveOne(g, args.subject); if (r.error) return err(r.error);
        evs = evs.filter(e => (e.subjectIds || []).indexOf(r.id) >= 0);
      }
      const fromMs = args.from ? Date.parse(String(args.from)) : NaN;
      const toMs = args.to ? Date.parse(String(args.to)) : NaN;
      if (Number.isFinite(fromMs)) evs = evs.filter(e => e.atMs >= fromMs);
      if (Number.isFinite(toMs)) evs = evs.filter(e => e.atMs <= toMs);
      return textResult({ ok: true, generatedAt: t.generatedAt || '', windowDays: t.windowDays || 0, total: evs.length, events: evs.slice(0, lim) });
    }
  },
  {
    name: 'sa_ontology_tasks', scope: 'ontology',
    description: '待办清单：钉钉任务与 @我（默认只看未完成），含归户客户与所属群；可按状态/来源/截止/客户过滤',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', description: 'todo/doing/done/dropped（默认全部未完成）' },
        source: { type: 'string', description: 'dingtalk.task | dingtalk.atme' },
        dueBefore: { type: 'string', description: '截止早于该日期（YYYY-MM-DD）' },
        customer: { type: 'string', description: '客户 id 或名称：只取该客户及其群下的待办' },
        limit: { type: 'number' }
      }
    },
    handler(args, root) {
      const g = loadGraph(root); if (g.error) return err(g.error);
      const objs = g.doc.objects || {};
      const nameOf = id => (objs[id] && (objs[id].name || objs[id].title)) || id;
      const taskCust = {}, taskGrp = {};
      for (const l of g.doc.links || []) {
        if (l.type === 'taskAbout') (taskCust[l.from] = taskCust[l.from] || []).push(l.to);
        if (l.type === 'taskInGroup') (taskGrp[l.from] = taskGrp[l.from] || []).push(l.to);
      }
      let only = null;
      if (args.customer) {
        const r = resolveOne(g, args.customer); if (r.error) return err(r.error);
        const grps = (g.doc.links || []).filter(l => l.type === 'bindsCustomer' && l.to === r.id).map(l => l.from);
        only = new Set(Object.keys(objs).filter(id => (taskCust[id] || []).indexOf(r.id) >= 0 || (taskGrp[id] || []).some(x => grps.indexOf(x) >= 0)));
      }
      let rows = Object.values(objs).filter(o => o.type === 'task');
      if (args.status) rows = rows.filter(o => o.status === args.status);
      else rows = rows.filter(o => o.status !== 'done' && o.status !== 'dropped');
      if (args.source) rows = rows.filter(o => o.source === args.source);
      if (only) rows = rows.filter(o => only.has(o.id));
      const beforeMs = args.dueBefore ? Date.parse(String(args.dueBefore)) : NaN;
      if (Number.isFinite(beforeMs)) rows = rows.filter(o => { const ms = Date.parse(String(o.due || '')); return Number.isFinite(ms) && ms <= beforeMs; });
      const now = Date.now();
      const norm = rows.map(o => {
        const ms = Date.parse(String(o.due || ''));
        return {
          id: o.id, uid: o.uid || '', title: o.title || o.name, status: o.status || 'todo',
          due: o.due || '', source: o.source || '', priority: o.priority || 0, url: o.url || '',
          customers: (taskCust[o.id] || []).map(nameOf), groups: (taskGrp[o.id] || []).map(nameOf),
          overdue: Number.isFinite(ms) && ms < now, dueMs: Number.isFinite(ms) ? ms : 0
        };
      }).sort((a, b) => (a.dueMs || Infinity) - (b.dueMs || Infinity) || (b.priority - a.priority));
      const lim = Math.min(Math.max(Number(args.limit) || 50, 1), MAX_LIST);
      return textResult({
        ok: true, total: norm.length, overdue: norm.filter(x => x.overdue).length,
        tasks: norm.slice(0, lim).map(x => { const c = Object.assign({}, x); delete c.dueMs; return c; })
      });
    }
  },
  {
    name: 'sa_ontology_act', scope: 'ontology',
    description: '本体策展层写入口（12 动作：entity.create/rename/setProp/retag/archive/merge/split、link.assert/retract、schema.addType/addLink/addConstraint）。必须带 confirm=true；写入走校验+幂等键+审计（by=mcp），并即时重算生效图。破坏性动作（archive/merge）请先用 sa_ontology_get_entity 核对 uid。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['entity.create', 'entity.rename', 'entity.setProp', 'entity.retag', 'entity.archive', 'entity.merge', 'entity.split', 'link.assert', 'link.retract', 'schema.addType', 'schema.addLink', 'schema.addConstraint'] },
        payload: { type: 'object', description: '动作参数（uid/fromUid/toUid/type/props/key 等，见各动作校验）' },
        confirm: { type: 'boolean', description: '必须为 true 才执行' }
      },
      required: ['action', 'payload', 'confirm']
    },
    handler(args, root) {
      if (args.confirm !== true) return err('写操作需显式 confirm=true（先读 sa_ontology_get_entity / sa_ontology_lookup 核对目标）');
      const r = ontActions.execute(String(args.action || ''), (args.payload && typeof args.payload === 'object') ? args.payload : {}, { root: root || config.ROOT, by: 'mcp' });
      if (!r.ok) return err(r.note || r.code);
      let replay = null;
      try { replay = ontIndex.replayOnly(root || config.ROOT); } catch (e) { replay = { ok: false, note: String(e.message || e).slice(0, 120) }; }
      return textResult({ ok: true, uid: r.uid || null, at: r.at, dup: !!r.dup, replay: replay });
    }
  },
  {
    name: 'sa_ontology_stats', scope: 'ontology',
    description: '图谱统计与快照新鲜度：对象/边分型计数、可信度分布、各源状态（dingtalk/wechat 门禁结论）',
    inputSchema: { type: 'object', properties: {} },
    handler(args, root) {
      const g = loadGraph(root); if (g.error) return err(g.error);
      return textResult({ ok: true, generatedAt: g.generatedAt, stats: g.doc.stats || {}, sourceStatus: g.sourceStatus, unresolved: (g.doc.unresolved || []).length });
    }
  }
];

function catalog() { return TOOLS.map(t => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })); }
function get(name) { return TOOLS.filter(t => t.name === name)[0] || null; }
function run(tool, args) { return tool.handler(args && typeof args === 'object' ? args : {}, config.ROOT); }

module.exports = { catalog, get, run, loadGraph };
