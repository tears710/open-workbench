'use strict';
/* Open Workbench · 本体管理视图（桥 GET /ontology 与 /ontology/graph 的数据面，只读组装）
 * 生效图优先（派生+策展），回落派生图；审计取尾 100 行；schema 为共享+个人合并态。 */
const fs = require('fs');
const path = require('path');
const config = require('../config');
const overlay = require('./overlay');
const SCHEMA = require('../../../assets/models/ontology-schema');

function readJson(fp) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; } }
/* 读侧新鲜度门：edits 比生效图新 → 先轻量重算（派生图+overlay），读面永远不展示过期策展结果 */
function ensureFresh(root) {
  try {
    const ed = fs.statSync(path.join(root, 'data', 'ontology_edits.json')).mtimeMs;
    const ef = fs.statSync(path.join(root, 'data', 'ontology_effective.json')).mtimeMs;
    if (ed > ef) require('./index').replayOnly(root);
  } catch (e) { /* 缺文件不阻断读面 */ }
}
function graphFile(root) {
  const eff = path.join(root, 'data', 'ontology_effective.json');
  if (fs.existsSync(eff)) return { fp: eff, kind: 'effective' };
  const der = path.join(root, 'data', 'ontology_graph.json');
  return fs.existsSync(der) ? { fp: der, kind: 'derived' } : null;
}

function state(root) {
  root = root || config.ROOT;
  ensureFresh(root);
  const g = graphFile(root);
  const doc = g ? readJson(g.fp) : null;
  const edits = overlay.load(root);
  const schema = SCHEMA.mergePersonal(overlay.personalSchema(edits));
  let audit = [];
  try {
    const lines = fs.readFileSync(path.join(root, 'data', 'ontology_audit.jsonl'), 'utf8').trim().split('\n').filter(Boolean);
    audit = lines.slice(-100).reverse().map(l => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(Boolean);
  } catch (e) { /* 无审计文件 */ }
  const personal = overlay.personalSchema(edits);
  return {
    kind: g ? g.kind : 'none',
    generatedAt: (doc && doc.generatedAt) || '',
    sourceStatus: (doc && doc.sourceStatus) || {},
    stats: (doc && doc.stats) || {},
    conflicts: (doc && doc.conflicts) || [],
    violations: (doc && doc.violations) || [],
    overlay: { ops: edits.ops.length, uids: Object.keys(edits.uids).length, opsList: edits.ops.slice(-200).reverse() },
    audit: audit,
    schema: {
      objectTypes: Object.keys(schema.objectTypes).map(id => ({ id: id, label: schema.objectTypes[id].label, personal: !!personal.objectTypes[id] })),
      linkTypes: Object.keys(schema.linkTypes).map(id => ({ id: id, label: schema.linkTypes[id].label, from: schema.linkTypes[id].from, to: schema.linkTypes[id].to, personal: !!personal.linkTypes[id] })),
      constraints: (schema.constraints || []).map(c => ({ id: c.id, personal: (personal.constraints || []).some(x => x.id === c.id) }))
    },
    actions: require('./actions').list()
  };
}

function graph(root) {
  root = root || config.ROOT;
  ensureFresh(root);
  const g = graphFile(root);
  if (!g) return { ok: false, note: '本体图尚未构建：npm run refresh -- --only ontology' };
  const doc = readJson(g.fp);
  if (!doc) return { ok: false, note: '本体图读取失败' };
  return {
    ok: true, kind: g.kind, generatedAt: doc.generatedAt || '',
    sourceStatus: doc.sourceStatus || {},
    objects: Object.values(doc.objects || {}),
    links: doc.links || []
  };
}

module.exports = { state, graph };
