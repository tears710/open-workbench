#!/usr/bin/env node
'use strict';
/* Open Workbench · 个人本体构建管线（refresh ontology 组 / 手动执行）
 *
 *   node scripts/lib/ontology/index.js build [--source dingtalk|wechat]
 *
 * 编排：读快照（钉钉/关系/别名 + OKR/PPL/客户池等本体侧源）→ 钉钉适配 →（微信预检通过才）wxdump 适配
 * → 归一 → assets/models/ontology-model.js build()（前后端共用语义层）→ 物化 data/ontology.js + ontology_graph.json。
 * 末行输出单行 JSON 统计（refresh.js 解析口径，与 tools/* 同步脚本一致）。
 */
const fs = require('fs');
const path = require('path');
const config = require('../config');
const ONTOLOGY = require('../../../assets/models/ontology-model');
const SCHEMA_LIB = require('../../../assets/models/ontology-schema');
const dtAdapter = require('./adapters/dingtalk');
const taskAdapter = require('./adapters/tasks');
const wxPrecheck = require('./adapters/wxprecheck');
const wxAdapter = require('./adapters/wxdump');
const wxScope = require('../wechat/scope');
const { normalize } = require('./normalize');
const overlay = require('./overlay');
const validateLib = require('./validate');
const actions = require('./actions');
const eventsLib = require('./adapters/events');
const timelineLib = require('./timeline');
const mat = require('./materialize');

const ROOT = () => config.ROOT; /* 动态读取：测试可换 ROOT，与 caps.js 同口径 */

function readDataJson(name) {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT(), 'data', name + '.json'), 'utf8')); } catch (e) { return null; }
}
function readDataJs(file, globalName) {
  try {
    const s = fs.readFileSync(path.join(ROOT(), 'data', file), 'utf8');
    /* 行内赋值：同一文件可能承载多个全局（如 cust_profiles 的 PROFILES/POOL/时间戳） */
    const m = s.match(new RegExp('^\\s*window\\.__' + globalName + '__\\s*=\\s*(.+?)\\s*;\\s*$', 'm'));
    return m ? JSON.parse(m[1]) : null;
  } catch (e) { return null; }
}

function build(opts) {
  opts = opts || {};
  const onlySource = opts.source || '';
  const cfg = opts.cfg || config.load();
  const ont = cfg.ontology || {};
  const sourceStatus = {};

  /* —— 钉钉源（快照在库即构建）；任务/@我 与群同一快照，一起归一 —— */
  let dtPack = { persons: [], groups: [] };
  let taskPack = { tasks: [] };
  let dtJson = null;
  if (onlySource && onlySource !== 'dingtalk') {
    sourceStatus.dingtalk = { ok: false, note: '本次按 --source 跳过' };
  } else {
    dtJson = readDataJson('dingtalk');
    if (dtJson) {
      dtPack = dtAdapter.build(dtJson);
      taskPack = taskAdapter.build(dtJson);
      sourceStatus.dingtalk = {
        ok: true,
        note: '群 ' + dtPack.groups.length + ' · 联系人候选 ' + dtPack.persons.length + ' · 待办 ' + taskPack.tasks.length
      };
    } else {
      sourceStatus.dingtalk = { ok: false, note: '缺 data/dingtalk.json（先 npm run refresh -- --only dingtalk）' };
    }
  }

  /* —— 微信源（预检门禁：端侧登录 + 数据完备，不过即跳过） —— */
  let wxPack = { persons: [], groups: [], activeIn: [], belongsTo: [] };
  if (onlySource && onlySource !== 'wechat') {
    sourceStatus.wechat = { ok: false, note: '本次按 --source 跳过' };
  } else {
    const pre = wxPrecheck.check({ wechatDir: ont.wechatDir, maxAgeDays: ont.maxAgeDays, probes: opts.probes });
    if (!pre.ok) {
      sourceStatus.wechat = { ok: false, checks: pre.checks, note: pre.checks.filter(c => !c.ok).map(c => c.note).join('；') };
    } else {
      const dir = config.expand(ont.wechatDir);
      const state = mat.readState(ROOT());
      const gp = path.join(dir, 'graph_data.json');
      let mtime = 0;
      try { mtime = fs.statSync(gp).mtimeMs; } catch (e) { /* 兜底 CSV 时无此文件 */ }
      const loaded = wxAdapter.load(dir);
      if (loaded.unsupported) {
        sourceStatus.wechat = { ok: false, note: 'wxdump 产物格式不支持：' + loaded.note };
      } else {
        const scopes = wxScope.scopesOf(ROOT());
        const built = Object.keys(scopes).length;
        wxPack = wxAdapter.mergeLive(loaded, readDataJs('wechat.js', 'SA_WECHAT'), scopes);
        sourceStatus.wechat = {
          ok: true, checks: pre.checks,
          note: (loaded.fallback ? 'CSV 兜底 · ' : '') + '人 ' + (loaded.persons || []).length + ' · 群 ' + (loaded.groups || []).length
            + (built ? ' · 客户构建 ' + built : ''),
          version: loaded.version || '',
          scopes: built
        };
        mat.writeState(ROOT(), Object.assign(state, { wechatGraphMtime: mtime, wechatAt: new Date().toISOString() }));
      }
    }
  }

  /* —— 归一 + 语义层装配（与前端同一份 ontology.js build） —— */
  const relations = readDataJson('relations') || {};
  const alias = readDataJs('entity_alias.js', 'ENTITY_ALIAS') || {};
  const merged = normalize({ dt: dtPack, wx: wxPack, relationsRows: relations.rows || [], alias: alias });
  const src = {
    okr: readDataJson('okr') || {},
    pool: readDataJs('cust_profiles.js', 'CUST_POOL') || [],
    profiles: readDataJs('cust_profiles.js', 'CUST_PROFILES') || {},
    ppl: readDataJs('ppl.js', 'PPL') || {},
    relations: relations,
    worklog: readDataJs('worklog.js', 'WORKLOG') || {},
    alias: alias,
    im: merged.im,
    tasks: taskPack.tasks
  };
  const graph = ONTOLOGY.build(src);
  /* 策展层：uid 锚定 → 个人 schema 叠加 → replay 生效图 → 约束跑批；冲突/违例只报告不修改 */
  const edits = overlay.load(ROOT());
  overlay.ensureUids(edits, Object.keys(graph.objects));
  const schema = SCHEMA_LIB.mergePersonal(overlay.personalSchema(edits));
  const rep = overlay.replay(graph, edits, schema);
  eventsLib.attach(rep.effective, { worklog: src.worklog, dingtalk: dtJson, crs: readDataJs('crs_reports.js', 'CRS_REPORTS') });
  const violations = validateLib.check(rep.effective, schema);
  overlay.persist(ROOT(), edits);
  const overlayStat = { ops: edits.ops.length, applied: rep.applied, conflicts: rep.conflicts.length, violations: violations.length };
  const summary = mat.writeAll(ROOT(), graph, sourceStatus, {
    effective: rep.effective, conflicts: rep.conflicts, violations: violations, overlay: overlayStat,
    timeline: timelineLib.build(rep.effective)
  });
  return {
    ok: true,
    objects: graph.stats.objects, links: graph.stats.links, unresolved: graph.unresolved.length,
    persons: merged.report.persons, groups: merged.report.groups, mergedCount: merged.report.merged.length,
    sourceStatus: sourceStatus,
    overlay: overlayStat,
    effectiveObjects: rep.effective.stats.objects,
    sourcesOk: Object.keys(sourceStatus).filter(k => sourceStatus[k].ok).length
  };
}

/* 行为留痕快照源（build 与 replayOnly 共用） */
function snapshotsForEvents(root) {
  root = root || ROOT();
  const prev = config.ROOT;
  if (root !== prev) config.ROOT = root;
  try {
    return { worklog: readDataJs('worklog.js', 'WORKLOG'), dingtalk: readDataJson('dingtalk'), crs: readDataJs('crs_reports.js', 'CRS_REPORTS') };
  } finally { config.ROOT = prev; }
}

/* 轻量重算：派生图 + overlay → 生效图（不跑源适配器；动作落账后桥即时调用，UI 无需等全量 refresh） */
function replayOnly(root) {
  root = root || ROOT();
  let d = null;
  try { d = JSON.parse(fs.readFileSync(path.join(root, 'data', 'ontology_graph.json'), 'utf8')); } catch (e) { return { ok: false, note: '派生图不存在，先跑 build' }; }
  const edits = overlay.load(root);
  overlay.ensureUids(edits, Object.keys(d.objects || {}));
  const schema = SCHEMA_LIB.mergePersonal(overlay.personalSchema(edits));
  const rep = overlay.replay(d, edits, schema);
  eventsLib.attach(rep.effective, snapshotsForEvents(root));
  const violations = validateLib.check(rep.effective, schema);
  overlay.persist(root, edits);
  mat.writeAll(root, d, d.sourceStatus || {}, {
    effective: rep.effective, conflicts: rep.conflicts, violations: violations,
    overlay: { ops: edits.ops.length, applied: rep.applied, conflicts: rep.conflicts.length, violations: violations.length },
    timeline: timelineLib.build(rep.effective)
  });
  return { ok: true, overlay: { ops: edits.ops.length, applied: rep.applied, conflicts: rep.conflicts.length, violations: violations.length } };
}

function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0] || 'build';
  if (cmd === 'replay') {
    const r = replayOnly();
    console.log(JSON.stringify(Object.assign({ ok: r.ok !== false, cmd: 'replay' }, r)));
    if (r.ok === false) process.exitCode = 1;
    return;
  }
  if (cmd === 'act') {
    const action = argv[1];
    if (action === '--list') { console.log(JSON.stringify({ ok: true, actions: actions.list() })); return; }
    const pi = argv.indexOf('--payload');
    let payload = {};
    if (pi >= 0) {
      try { payload = JSON.parse(argv.slice(pi + 1).join(' ')); }
      catch (e) { console.log(JSON.stringify({ ok: false, code: 'bad_payload_json', note: String(e.message || e).slice(0, 120) })); process.exitCode = 1; return; }
    }
    const r = actions.execute(action, payload, { root: ROOT(), by: 'cli' });
    console.log(JSON.stringify(r));
    if (!r.ok) process.exitCode = 1;
    return;
  }
  if (cmd !== 'build') {
    console.log(JSON.stringify({ ok: false, code: 'usage', message: '用法：node scripts/lib/ontology/index.js build [--source dingtalk|wechat] | act <action> [--payload <json>] | act --list' }));
    process.exitCode = 1;
    return;
  }
  const si = argv.indexOf('--source');
  const source = si >= 0 ? String(argv[si + 1] || '') : '';
  try {
    const stat = build({ source });
    console.log(JSON.stringify(Object.assign({ ok: true }, stat)));
  } catch (e) {
    console.log(JSON.stringify({ ok: false, code: 'error', message: String(e.message || e).slice(0, 300) }));
    process.exitCode = 1;
  }
}

if (require.main === module) main();
module.exports = { build, replayOnly };
