'use strict';
/* Open Workbench · AI 表格一键 provision（指引模式的动作层）
 *
 * 流程：dws 登录态 → 找/建 Base「Open Workbench 数据」→ 逐表找/建（+base-bootstrap / +table-bootstrap）
 * → table get 读回字段（读回为准，不依赖 bootstrap 输出格式）→ 合并写回 tools/aitable_*.json（0600，保留已有键）。
 * 幂等：按表名复用；重跑只补缺。dryRun 只出计划不落任何写。
 * 全部 dws 调用经 opts.run 注入（测试用桩），默认实现 spawnSync 真实 dws。
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const config = require('./config');
const schemasLib = require('./aitable_schemas');

/* ---------------- dws 调用层 ---------------- */
function parseJsonOutput(text) {
  const s = String(text || '').trim();
  const start = s.indexOf('{'), end = s.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('DWS 未返回 JSON');
  return JSON.parse(s.slice(start, end + 1));
}
function resolveDws(cfg) {
  return config.resolveBin(((cfg && cfg.bins) || {}).dws || config.defaults().bins.dws);
}
function makeRun(bin) {
  return function run(args) {
    const r = spawnSync(bin, args.concat(['--format', 'json']), {
      env: config.childEnv(), encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 300000
    });
    if (r.error) throw r.error;
    let payload = null, last = null;
    for (const s of [r.stdout, r.stderr]) { try { payload = parseJsonOutput(s); break; } catch (e) { last = e; } }
    if (!payload) throw new Error('DWS JSON 解析失败：' + (last && last.message));
    if (r.status !== 0 || payload.success === false || (payload.error && Object.keys(payload.error).length)) {
      let msg = String((payload.error && (payload.error.message || payload.error.reason)) || ('DWS 退出码 ' + r.status));
      if (process.env.OW_DEBUG_DWS) msg += ' | stderr尾: ' + String(r.stderr || '').trim().split('\n').slice(-2).join(' ⏎ ');
      throw new Error(msg);
    }
    return payload;
  };
}

/* ---------------- 输出解析（对 dws 输出形状做宽容提取） ---------------- */
/* 深度优先找第一个含指定键的对象 */
function deepFind(node, keys) {
  if (!node || typeof node !== 'object') return null;
  if (keys.every(k => typeof node[k] === 'string' && node[k])) return node;
  for (const v of Object.values(node)) {
    if (Array.isArray(v)) { for (const it of v) { const hit = deepFind(it, keys); if (hit) return hit; } }
    else { const hit = deepFind(v, keys); if (hit) return hit; }
  }
  return null;
}
function deepCollect(node, pred, out) {
  out = out || [];
  if (!node || typeof node !== 'object') return out;
  if (pred(node)) out.push(node);
  for (const v of Object.values(node)) {
    if (Array.isArray(v)) v.forEach(it => deepCollect(it, pred, out));
    else deepCollect(v, pred, out);
  }
  return out;
}
const baseIdOf = p => { const h = deepFind(p, ['baseId']) || deepFind(p, ['base_id']) || deepFind(p, ['id']); return h ? (h.baseId || h.base_id || h.id) : ''; };
const tableIdOf = p => { const h = deepFind(p, ['tableId']) || deepFind(p, ['table_id']); return h ? (h.tableId || h.table_id) : ''; };

function authOk(run) {
  const p = run(['auth', 'status']);
  const d = (p && (p.data || p)) || {};
  return d.authenticated === true || d.authenticated === 'true';
}
function findBaseByName(run, name) {
  const p = run(['aitable', 'base', 'list']);
  const hit = deepCollect(p, o => typeof o.name === 'string' && o.name === name && (o.baseId || o.base_id || o.id))
    .map(o => o.baseId || o.base_id || o.id)[0];
  return hit || '';
}
function listTables(run, baseId) {
  const p = run(['aitable', '+base-get', '--base-id', baseId]);
  return deepCollect(p, o => typeof (o.name || o.tableName) === 'string' && typeof (o.tableId || o.table_id || o.nodeId) === 'string')
    .map(o => ({ name: o.name || o.tableName, tableId: o.tableId || o.table_id || o.nodeId }));
}
function createBase(run, name, firstTables) {
  const tables = firstTables.map(t => ({ name: t.tableName, fields: t.fields.map(x => ({ fieldName: x.fieldName, type: x.type })) }));
  const p = run(['aitable', '+base-bootstrap', '--name', name, '--tables', JSON.stringify(tables), '-y']);
  const baseId = baseIdOf(p);
  if (!baseId) throw new Error('base-bootstrap 输出中未找到 baseId');
  return baseId;
}
function addTable(run, baseId, t) {
  const fields = t.fields.map(x => ({ fieldName: x.fieldName, type: x.type }));
  const p = run(['aitable', '+table-bootstrap', '--base-id', baseId, '--name', t.tableName, '--fields', JSON.stringify(fields), '-y']);
  const tableId = tableIdOf(p);
  if (!tableId) throw new Error('table-bootstrap 输出中未找到 tableId（' + t.tableName + '）');
  return tableId;
}
/* 读回字段：{ tableId: Map(fieldName → {id, type}) } */
function tableFields(run, baseId, tableIds) {
  const p = run(['aitable', 'table', 'get', '--base-id', baseId, '--table-ids', tableIds.join(',')]);
  const out = {};
  for (const t of deepCollect(p, o => typeof (o.tableId || o.table_id) === 'string' && Array.isArray(o.fields))) {
    const m = new Map();
    for (const fld of t.fields) {
      const id = fld.fieldId || fld.field_id || fld.id, name = fld.fieldName || fld.name;
      if (id && name) m.set(name, { id, type: fld.type || '' });
    }
    out[t.tableId || t.table_id] = m;
  }
  return out;
}

/* ---------------- 配置写回 ---------------- */
function configPath(schema) { return path.join(config.ROOT, schema.configFile); }

function buildFieldsBlock(table, fmap, missing) {
  const fields = {};
  for (const fld of table.fields) {
    const got = fmap.get(fld.fieldName);
    if (!got) { missing.push(fld.fieldName); continue; }
    fields[fld.key] = { id: got.id, name: fld.fieldName, type: fld.type };
  }
  return fields;
}
function buildConfig(schema, baseId, tableIds, fieldMaps, missing) {
  if (schema.mode === 'name') {
    const t = schema.tables[0];
    return { baseId, tableId: tableIds[t.tableName], tableName: t.tableName };
  }
  if (schema.mode === 'fields') {
    const t = schema.tables[0];
    const tableId = tableIds[t.tableName];
    return { baseId, baseName: schemasLib.BASE_NAME, tableId, tableName: t.tableName, fields: buildFieldsBlock(t, fieldMaps[tableId] || new Map(), missing) };
  }
  if (schema.mode === 'tables-fields') {
    const tables = {};
    for (const t of schema.tables) {
      const tableId = tableIds[t.tableName];
      tables[t.key] = { tableId, tableName: t.tableName, fields: buildFieldsBlock(t, fieldMaps[tableId] || new Map(), missing) };
    }
    return { baseId, baseName: schemasLib.BASE_NAME, tables };
  }
  /* idonly（business） */
  const tables = {};
  for (const t of schema.tables) tables[t.key] = { id: tableIds[t.tableName], name: t.tableName };
  return { schemaVersion: 1, baseId, baseName: schemasLib.BASE_NAME, tables };
}
function writeConfig(schema, patch) {
  const fp = configPath(schema);
  let existing = {};
  try { existing = JSON.parse(fs.readFileSync(fp, 'utf8')) || {}; } catch (e) { /* 无既有配置 */ }
  delete existing.$comment;
  const merged = Object.assign({}, existing, patch);
  for (const k of Object.keys(schema.extra || {})) if (merged[k] === undefined) merged[k] = schema.extra[k];
  config.secureWrite(fp, JSON.stringify(merged, null, 2) + '\n');
  return fp;
}

/* 既有配置里的 baseId（部分接入过的实例复用同一 base，避免 base 泛滥） */
function existingBaseId(schemas) {
  for (const s of schemas) {
    try {
      const j = JSON.parse(fs.readFileSync(configPath(s), 'utf8'));
      if (j && typeof j.baseId === 'string' && j.baseId) return j.baseId;
    } catch (e) { /* 无配置 */ }
  }
  return '';
}

/* ---------------- 主入口 ---------------- */
function provision(ids, opts) {
  opts = opts || {};
  const schemas = ids.map(id => {
    const s = schemasLib.get(id);
    if (!s) throw new Error('未知 schema：' + id);
    return s;
  });
  const cfg = opts.cfg || config.load();
  let run = opts.run;
  if (!run) {
    const dws = resolveDws(cfg);
    if (!dws.exists) return { ok: false, step: 'bin', note: '未找到 dws CLI（期望 ' + dws.resolved + '）' };
    run = makeRun(dws.resolved);
  }
  if (!opts.skipAuth && !authOk(run)) return { ok: false, step: 'auth', note: '钉钉授权未完成：终端执行 dws auth login' };

  /* 计划：每个 schema 的每张表 → create / reuse */
  const wanted = [];
  for (const s of schemas) for (const t of s.tables) wanted.push({ schema: s, table: t });
  let baseId = opts.baseId || existingBaseId(schemas);
  let existing = [];
  if (baseId) { try { existing = listTables(run, baseId); } catch (e) { existing = []; } }
  const existByName = new Map(existing.map(t => [t.name, t.tableId]));
  const plan = wanted.map(w => ({ schemaId: w.schema.id, tableName: w.table.tableName, action: existByName.has(w.table.tableName) ? 'reuse' : 'create' }));
  if (opts.dryRun) return { ok: true, dryRun: true, baseId: baseId || null, baseAction: baseId ? 'reuse' : 'create', baseName: schemasLib.BASE_NAME, plan };

  try {
    if (!baseId) {
      /* 新建 base：首表随 base 建，其余 +table-bootstrap */
      const first = wanted[0];
      baseId = createBase(run, schemasLib.BASE_NAME, [first.table]);
      plan[0].action = 'created-with-base';
      var tableIds = { [first.table.tableName]: null }; /* tableId 由读回填 */
      const created0 = listTables(run, baseId);
      const hit = created0.filter(t => t.name === first.table.tableName)[0];
      if (!hit) throw new Error('新建 base 后未找到表 ' + first.table.tableName);
      tableIds[first.table.tableName] = hit.tableId;
      for (const w of wanted.slice(1)) tableIds[w.table.tableName] = addTable(run, baseId, w.table);
    } else {
      var tableIds = {};
      for (const w of wanted) {
        if (existByName.has(w.table.tableName)) tableIds[w.table.tableName] = existByName.get(w.table.tableName);
        else tableIds[w.table.tableName] = addTable(run, baseId, w.table);
      }
    }
  } catch (e) {
    return { ok: false, step: 'create', note: String(e.message || e).slice(0, 300), baseId: baseId || null };
  }

  let fieldMaps = {};
  try { fieldMaps = tableFields(run, baseId, Object.values(tableIds)); }
  catch (e) { return { ok: false, step: 'readback', note: '字段读回失败：' + String(e.message || e).slice(0, 200), baseId }; }

  const configs = [];
  for (const s of schemas) {
    const missing = [];
    const patch = buildConfig(s, baseId, tableIds, fieldMaps, missing);
    const fp = writeConfig(s, patch);
    configs.push({ id: s.id, file: path.relative(config.ROOT, fp), tableCount: s.tables.length, missing });
  }
  return { ok: true, baseId, baseName: schemasLib.BASE_NAME, plan, configs };
}

/* 校验：配置在盘 + 远端表字段覆盖必需项（名字映射按 requiredNames；id 映射按字段 key 全在） */
function verify(id, opts) {
  opts = opts || {};
  const s = schemasLib.get(id);
  if (!s) return { ok: false, note: '未知 schema：' + id };
  let cfgJson = null;
  try { cfgJson = JSON.parse(fs.readFileSync(configPath(s), 'utf8')); } catch (e) { /* 不存在 */ }
  if (!cfgJson || !cfgJson.baseId) return { ok: false, note: '缺少 ' + s.configFile + '（baseId 为空）' };
  const cfg = (opts && opts.cfg) || config.load();
  let run = opts.run;
  if (!run) {
    const dws = resolveDws(cfg);
    if (!dws.exists) return { ok: false, note: '未找到 dws CLI' };
    run = makeRun(dws.resolved);
  }
  const tableIds = s.mode === 'name' || s.mode === 'fields' ? [cfgJson.tableId]
    : s.mode === 'tables-fields' ? Object.values(cfgJson.tables || {}).map(t => t.tableId)
      : Object.values(cfgJson.tables || {}).map(t => t.id);
  if (tableIds.some(x => !x)) return { ok: false, note: '配置里 tableId 不齐' };
  let maps;
  try { maps = tableFields(run, cfgJson.baseId, tableIds); }
  catch (e) { return { ok: false, note: String(e.message || e).slice(0, 200) + '（bin: ' + (opts.run ? 'injected' : resolveDws(cfg).resolved) + ' · base: ' + String(cfgJson.baseId).slice(0, 12) + '…）' }; }
  const missing = [];
  if (s.mode === 'name') {
    const m = maps[cfgJson.tableId] || new Map();
    for (const n of s.requiredNames || []) if (!m.has(n)) missing.push(n);
  } else {
    for (const t of s.tables) {
      const tid = s.mode === 'tables-fields' ? (cfgJson.tables[t.key] || {}).tableId : (s.mode === 'idonly' ? (cfgJson.tables[t.key] || {}).id : cfgJson.tableId);
      const m = maps[tid] || new Map();
      for (const fld of t.fields) if (!m.has(fld.fieldName)) missing.push(t.tableName + '.' + fld.fieldName);
    }
  }
  return missing.length ? { ok: false, note: '远端缺字段：' + missing.join('、') } : { ok: true, note: '表结构与必需字段齐备' };
}

module.exports = { provision, verify, makeRun, resolveDws, parseJsonOutput };
