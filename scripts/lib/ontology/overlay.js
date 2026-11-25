'use strict';
/* Open Workbench · 本体策展层（overlay）：操作日志 replay 到派生图 → 生效图
 *
 * 存储 data/ontology_edits.json（个人数据，gitignore + .example）：
 *   { v, uids:{sourceKey:uid}, ops:[{op,...payload,at,by,key}] }
 * uid 锚定：op 一律挂 uid（u<8hex>）；uids 把派生 id / manual:<uid> 锚到 uid。
 *   merge 把被并方的全部 sourceKey 重指到目标 uid——重建后源 id 漂移也能靠别名键找回；
 *   replay 时 uid 反解不到活对象（源消失/被归档）→ 进 conflicts，不静默丢。
 * 操作集：entity.create/rename/setProp/retag/archive/merge/split · link.assert/retract ·
 *   schema.addType/addLink/addConstraint（schema 类在 replay 前提取为个人扩展）。
 * 红线：只产出 effective 与 conflicts，不改派生图；别名表 entity_alias.js 仍是 L2 构建输入，不在这里播种。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const EDITS_FILE = path.join('data', 'ontology_edits.json');

function newUid() { return 'u' + crypto.randomBytes(4).toString('hex'); }
function load(root) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(root, EDITS_FILE), 'utf8'));
    if (j && typeof j === 'object') return { v: 1, uids: j.uids || {}, ops: Array.isArray(j.ops) ? j.ops : [] };
  } catch (e) { /* 无文件 = 空策展层 */ }
  return { v: 1, uids: {}, ops: [] };
}
function persist(root, doc) {
  const fp = path.join(root, EDITS_FILE);
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const tmp = fp + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, fp);
  try { fs.chmodSync(fp, 0o600); } catch (e) { /* 忽略 */ }
}

/* 派生 id 首次出现即锚 uid（稳定跨重建：同 id 复用，新 id 新锚） */
function ensureUids(doc, derivedIds) {
  let n = 0;
  for (const id of derivedIds) if (!doc.uids[id]) { doc.uids[id] = newUid(); n++; }
  return n;
}
function uidOf(doc, id) { return doc.uids[id] || null; }
/* uid → 当前活派生 id（uds 里指向该 uid 且存在于派生图的键，manual: 优先） */
function liveIdOf(doc, uid, objects) {
  const keys = Object.keys(doc.uids).filter(k => doc.uids[k] === uid);
  const manual = keys.filter(k => k.indexOf('manual:') === 0 && objects[k]);
  if (manual.length) return manual[0];
  const live = keys.filter(k => objects[k]);
  return live.length ? live[0] : null;
}

/* schema.* 操作 → 个人扩展段（mergePersonal 的输入） */
function personalSchema(doc) {
  const out = { objectTypes: {}, linkTypes: {}, constraints: [] };
  for (const op of doc.ops || []) {
    if (op.op === 'schema.addType' && op.id && op.type) out.objectTypes[op.id] = op.type;
    if (op.op === 'schema.addLink' && op.id && op.link) out.linkTypes[op.id] = op.link;
    if (op.op === 'schema.addConstraint' && op.rule && op.rule.id) out.constraints.push(op.rule);
  }
  return out;
}

function cloneGraph(g) { return { objects: JSON.parse(JSON.stringify(g.objects || {})), links: JSON.parse(JSON.stringify(g.links || [])), unresolved: (g.unresolved || []).slice(), stats: g.stats }; }

/* ---------------- replay ---------------- */
function replay(derived, doc, schema) {
  const w = cloneGraph(derived);
  const conflicts = [];
  const archived = new Set();
  let applied = 0;

  function resolve(uid, op) {
    const id = liveIdOf(doc, uid, w.objects);
    if (!id) { conflicts.push({ op: op.op, at: op.at || '', uid: uid, note: 'uid 无活对象（源消失或已归档）' }); return null; }
    return id;
  }
  /* 静默解析：merge 的被并方允许走 absorbedKeys/Names 漂移回退，不预先记冲突 */
  function resolveQuiet(uid) { return liveIdOf(doc, uid, w.objects); }
  function relink(from, to) {
    for (const l of w.links) { if (l.from === from) l.from = to; if (l.to === from) l.to = to; }
  }

  for (const op of doc.ops || []) {
    const kind = op.op;
    if (!kind || kind.indexOf('schema.') === 0) { if (kind) applied++; continue; } /* schema 类在注册表层生效 */
    if (kind === 'entity.create') {
      const uid = op.uid || doc.uids['manual:' + op.uid] || newUid();
      const id = 'manual:' + uid;
      doc.uids[id] = uid;
      w.objects[id] = Object.assign({ id: id, uid: uid, type: op.type, manual: true, sources: ['overlay'] }, op.props || {});
      applied++; continue;
    }
    if (kind === 'entity.rename' || kind === 'entity.setProp' || kind === 'entity.retag') {
      const id = resolve(op.uid, op); if (!id) continue;
      const o = w.objects[id];
      if (kind === 'entity.rename') { if (o.name && o.name !== op.name) { o.aliases = Array.from(new Set((o.aliases || []).concat([o.name]))); } o.name = op.name; }
      if (kind === 'entity.setProp') Object.assign(o, op.props || {});
      if (kind === 'entity.retag') o.type = op.type;
      o.curated = true; applied++; continue;
    }
    if (kind === 'entity.archive') {
      const id = resolve(op.uid, op); if (!id) continue;
      delete w.objects[id];
      w.links = w.links.filter(l => l.from !== id && l.to !== id);
      archived.add(op.uid); applied++; continue;
    }
    if (kind === 'entity.merge') {
      let to = resolve(op.uid, op), from = resolveQuiet(op.fromUid);
      /* 源 id 漂移回退：按 merge 时记录的 absorbedKeys / absorbedNames 在当轮派生图里找回被并方 */
      if (!from) {
        const byKey = (op.absorbedKeys || []).filter(k => w.objects[k])[0];
        const byName = byKey ? null : Object.keys(w.objects).filter(k => (op.absorbedNames || []).indexOf(w.objects[k].name) >= 0)[0];
        from = byKey || byName || null;
        if (!from && (op.absorbedKeys || []).length) conflicts.push({ op: kind, at: op.at || '', uid: op.fromUid, note: '被并方源键与名称均未在当轮派生图命中' });
      }
      if (!to || !from || to === from) { if (to === from) conflicts.push({ op: kind, at: op.at || '', uid: op.uid, note: 'merge 双方同一实体' }); continue; }
      const a = w.objects[to], b = w.objects[from];
      op.absorbedKeys = Array.from(new Set((op.absorbedKeys || []).concat([from])));
      op.absorbedNames = Array.from(new Set((op.absorbedNames || []).concat([b.name]).concat(b.aliases || []).filter(Boolean)));
      if (b.name && b.name !== a.name) a.aliases = Array.from(new Set((a.aliases || []).concat([b.name])));
      (b.aliases || []).forEach(x => { a.aliases = Array.from(new Set((a.aliases || []).concat([x]))); });
      for (const k of Object.keys(b)) if (a[k] == null || a[k] === '') a[k] = b[k];
      a.curated = true;
      relink(from, to);
      /* 去重同三元组链接（basis 取更强者：confirmed > aligned > inferred > fact 序按可信度语义保留人工边） */
      const seen = new Set();
      w.links = w.links.filter(l => { const k = l.type + '|' + l.from + '|' + l.to; if (seen.has(k)) return l.source === 'overlay'; seen.add(k); return true; });
      delete w.objects[from];
      /* 被并方全部锚键重指目标 uid（含 manual 键），重建后仍可反解 */
      for (const k of Object.keys(doc.uids)) if (doc.uids[k] === op.fromUid) doc.uids[k] = op.uid;
      (op.absorbedKeys || []).forEach(k => { doc.uids[k] = op.uid; });
      applied++; continue;
    }
    if (kind === 'entity.split') {
      /* 撤销式拆分：把 merge 吸收的指定源键恢复为独立实体（从派生图原件取回） */
      const uid = op.newUid || newUid();
      const id = 'manual:' + uid;
      const take = op.absorbedKeys || [];
      const restored = {};
      for (const k of take) {
        const orig = (derived.objects || {})[k];
        if (orig) restored[k] = JSON.parse(JSON.stringify(orig));
      }
      if (!take.length || !Object.keys(restored).length) { conflicts.push({ op: kind, at: op.at || '', uid: uid, note: 'absorbedKeys 在派生图中无对应原件' }); continue; }
      const first = restored[take.filter(k => restored[k])[0]];
      w.objects[id] = Object.assign({}, first, { id: id, uid: uid, manual: true, splitFrom: op.uid, sources: (first.sources || []).concat(['overlay']) });
      doc.uids[id] = uid;
      for (const k of Object.keys(restored)) if (k !== id) doc.uids[k] = uid;
      /* 目标实体上由被拆键产生的链接改挂新实体 */
      const targetLive = liveIdOf(doc, op.uid, w.objects);
      if (targetLive) {
        for (const l of w.links) {
          const fromRestored = take.indexOf(l.from) >= 0 || Object.keys(restored).indexOf(l.from) >= 0;
          const toRestored = take.indexOf(l.to) >= 0 || Object.keys(restored).indexOf(l.to) >= 0;
          if (l.from === targetLive && fromRestored) l.from = id;
          if (l.to === targetLive && toRestored) l.to = id;
        }
      }
      applied++; continue;
    }
    if (kind === 'link.assert') {
      const from = resolve(op.fromUid, op), to = resolve(op.toUid, op);
      if (!from || !to) continue;
      if (!(schema.linkTypes || {})[op.type]) { conflicts.push({ op: kind, at: op.at || '', uid: op.fromUid, note: '未注册链接类型 ' + op.type }); continue; }
      if (!w.links.some(l => l.type === op.type && l.from === from && l.to === to))
        w.links.push({ type: op.type, from: from, to: to, basis: op.basis || 'confirmed', source: 'overlay' });
      applied++; continue;
    }
    if (kind === 'link.retract') {
      const from = resolve(op.fromUid, op), to = resolve(op.toUid, op);
      if (!from || !to) continue;
      const before = w.links.length;
      w.links = w.links.filter(l => !(l.type === op.type && l.from === from && l.to === to));
      if (w.links.length === before) conflicts.push({ op: kind, at: op.at || '', uid: op.fromUid, note: '无匹配链接可撤销' });
      else applied++;
      continue;
    }
    conflicts.push({ op: kind || '(空)', at: op.at || '', note: '未知操作类型' });
  }

  /* uid 落到每个生效对象，供 UI/MCP 稳定引用 */
  for (const id of Object.keys(w.objects)) {
    const uid = doc.uids[id];
    if (uid) w.objects[id].uid = uid;
  }
  const stats = { objects: {}, links: {}, basis: {}, unresolved: (w.unresolved || []).length };
  for (const o of Object.values(w.objects)) stats.objects[o.type] = (stats.objects[o.type] || 0) + 1;
  for (const l of w.links) { stats.links[l.type] = (stats.links[l.type] || 0) + 1; stats.basis[l.basis] = (stats.basis[l.basis] || 0) + 1; }
  w.stats = stats;
  return { effective: w, conflicts: conflicts, applied: applied };
}

module.exports = { load, persist, newUid, ensureUids, uidOf, liveIdOf, personalSchema, replay, EDITS_FILE };
