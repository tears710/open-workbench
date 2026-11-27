'use strict';
/* Open Workbench · 本体物化
 * 产物两份：
 *   data/ontology.js         window.__ONTOLOGY__ 轻量摘要（页面 <script> 引入；含 sourceStatus 与 im 精选层）
 *   data/ontology_graph.json 全量图（nodes/links/unresolved；本体 MCP 服务专用，不经桥静态面下发）
 * 另有 data/ontology.state.json：各源 mtime 水位（未变跳过重建）。全部 gitignore + .example 入库。
 */
const fs = require('fs');
const path = require('path');

function atomicWrite(fp, content) {
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const tmp = fp + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, fp);
}

/* 摘要里群的精选口径：@我待回优先，其次近 7 日活跃；上限 60 个 */
function pickGroups(objects, links, cap) {
  const aw = {};
  links.filter(l => l.type === 'awaitingMe').forEach(l => { aw[l.from] = l.count || 1; });
  const groups = Object.keys(objects).map(k => objects[k]).filter(o => o.type === 'group');
  return groups
    .map(g => ({
      id: g.id, platform: g.platform, name: g.name, memberCount: g.memberCount || 0,
      msgCount7: g.msgCount7 || 0, lastMsgAt: g.lastMsgAt || '', awaiting: aw[g.id] || 0,
      custKeys: g.custKeys || []
    }))
    .sort((a, b) => (b.awaiting - a.awaiting) || (b.msgCount7 - a.msgCount7) || String(b.lastMsgAt).localeCompare(String(a.lastMsgAt)))
    .slice(0, cap || 60);
}

function writeAll(root, graph, sourceStatus, extra) {
  extra = extra || {};
  const dataDir = path.join(root, 'data');
  const view = extra.effective || graph; /* 摘要与页面消费生效图（无 overlay 时即派生图） */
  const persons = Object.keys(view.objects).map(k => view.objects[k]).filter(o => o.type === 'person');
  const summary = {
    generatedAt: new Date().toISOString(),
    sourceStatus: sourceStatus,
    stats: view.stats,
    timeline: extra.timeline ? { total: extra.timeline.total, windowDays: extra.timeline.windowDays } : null,
    im: {
      personsCount: persons.length,
      groupsCount: Object.keys(view.objects).map(k => view.objects[k]).filter(o => o.type === 'group').length,
      groups: pickGroups(view.objects, view.links)
    },
    unresolved: (view.unresolved || []).slice(0, 50),
    overlay: extra.overlay || null,
    violations: (extra.violations || []).slice(0, 50)
  };
  atomicWrite(path.join(dataDir, 'ontology.js'),
    '// Open Workbench · 个人本体摘要（scripts/ontology 物化，个人快照勿提交）\nwindow.__ONTOLOGY__=' + JSON.stringify(summary) + ';\n');
  atomicWrite(path.join(dataDir, 'ontology_graph.json'), JSON.stringify({
    generatedAt: summary.generatedAt, sourceStatus: sourceStatus,
    objects: graph.objects, links: graph.links, unresolved: graph.unresolved, stats: graph.stats
  }));
  if (extra.effective) {
    const eff = {
      generatedAt: summary.generatedAt, sourceStatus: sourceStatus,
      objects: extra.effective.objects, links: extra.effective.links,
      unresolved: extra.effective.unresolved, stats: extra.effective.stats,
      conflicts: extra.conflicts || [], violations: extra.violations || [],
      overlay: extra.overlay || null
    };
    atomicWrite(path.join(dataDir, 'ontology_effective.json'), JSON.stringify(eff));
    atomicWrite(path.join(dataDir, 'ontology_effective.js'),
      '// Open Workbench · 本体生效图（个人快照勿提交；与 ontology_effective.json 同内容，页面 <script> 消费）\nwindow.__ONTOLOGY_EFFECTIVE__=' + JSON.stringify(eff) + ';\n');
  }
  if (extra.timeline) {
    atomicWrite(path.join(dataDir, 'ontology_timeline.json'), JSON.stringify(extra.timeline));
  }
  return summary;
}

function readState(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, 'data', 'ontology.state.json'), 'utf8')); } catch (e) { return {}; }
}
function writeState(root, state) {
  atomicWrite(path.join(root, 'data', 'ontology.state.json'), JSON.stringify(state, null, 2));
}

module.exports = { writeAll, readState, writeState, pickGroups };
