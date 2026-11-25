#!/usr/bin/env node
/* 本地 QoderWake：鲲鹏/devata/PPL 快照 → 钉钉 AI 表格业务域。 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const CONFIG_FILE = path.join(__dirname, '..', 'aitable_business.json');
const SCHEMA_FILE = path.join(__dirname, '..', 'aitable_business_schema.json');
const STATE_FILE = path.join(ROOT, 'data', 'business.sync-state.json');
const STATUS_FILE = path.join(ROOT, 'data', 'business-status.js');
const DWS = process.env.QODERWAKE_DWS_CLI_PATH || process.env.DWS_BIN || [
  path.join(os.homedir(), '.qoder', 'bin', 'dws'),
  path.join(os.homedir(), '.qoderwake', 'bin', 'dws'),
  '/usr/local/bin/dws'
].find(fp => fs.existsSync(fp)) || 'dws';
const SECRET_RE = /(?:sk-[A-Za-z0-9_-]{16,}|(?:api[_-]?key|token|password|cookie)\s*[:=]\s*(?!\*{3})[^\s,;]+)/ig;

function now() { return new Date().toISOString(); }
/* 业务日按本地日切（与 dingtalk_today.dayOf / worklog_collect.localDate 同口径）：
 * updatedAt 是 UTC ISO 串，直接 slice(0,10) 会让北京 0-8 点的采集落到 UTC 前一日，同一业务日拆成两行 */
function localDay(value) {
  const d = value instanceof Date ? value : new Date(value);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function hash(value) { return crypto.createHash('sha256').update(String(value)).digest('hex'); }
function atomicWrite(fp, content) { const tmp = fp + '.tmp'; fs.writeFileSync(tmp, content, 'utf8'); fs.renameSync(tmp, fp); }
function readJson(fp, fallback) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return fallback; } }
function redact(value) { return String(value == null ? '' : value).replace(SECRET_RE, '[已脱敏]'); }
function text(value, max) {
  if (value == null) return '';
  const out = typeof value === 'string' ? value : Array.isArray(value) ? value.join(', ') : JSON.stringify(value);
  return redact(out).slice(0, max || 1000);
}
function number(value) { const n = Number(String(value == null ? '' : value).replace(/,/g, '')); return Number.isFinite(n) ? n : 0; }
function chunk(list, size) { const out = []; for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size)); return out; }
function normalizeAlias(value) { return text(value, 500).trim().toLowerCase().replace(/\s+/g, ''); }
function parseJsonOutput(stdout) {
  const s = String(stdout || '').trim(), start = s.indexOf('{'), end = s.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('DWS 未返回 JSON');
  return JSON.parse(s.slice(start, end + 1));
}
function runDws(args, timeoutMs) {
  const r = spawnSync(DWS, args.concat(['--format', 'json']), { cwd: ROOT, env: process.env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs || 300000 });
  if (r.error) throw r.error;
  let payload, last;
  for (const s of [r.stdout, r.stderr]) { try { payload = parseJsonOutput(s); break; } catch (e) { last = e; } }
  if (!payload) throw new Error(`DWS JSON 解析失败：${last && last.message}`);
  if (r.status !== 0 || payload.success === false || (payload.error && Object.keys(payload.error).length)) throw new Error(payload.error && (payload.error.message || payload.error.reason) || `DWS 退出码 ${r.status}`);
  return payload;
}
function loadJs(fp) {
  const ctx = { window: {} }; vm.createContext(ctx); vm.runInContext(fs.readFileSync(fp, 'utf8'), ctx); return ctx.window;
}
function loadConfig() {
  const cfg = readJson(CONFIG_FILE, null), schema = readJson(SCHEMA_FILE, null);
  if (!cfg || !cfg.baseId || !cfg.tables || !schema) throw new Error('缺少 AI 表格业务配置或 schema');
  return { cfg, schema };
}
function logicalDefs(cfgTable, schemaTable) {
  const logical = Object.keys(cfgTable.fields), defs = schemaTable.fields;
  if (logical.length !== defs.length) throw new Error(`字段配置数量不一致：${cfgTable.name}`);
  return Object.fromEntries(logical.map((key, i) => [key, { id: cfgTable.fields[key], ...defs[i] }]));
}
function validateSchema(cfg, schema) {
  const ids = Object.values(cfg.tables).map(t => t.id).join(',');
  const payload = runDws(['aitable', 'table', 'get', '--base-id', cfg.baseId, '--table-ids', ids], 120000);
  const actualTables = new Map(((payload.data || {}).tables || []).map(t => [t.tableId, t]));
  const defs = {};
  for (const [key, table] of Object.entries(cfg.tables)) {
    const got = actualTables.get(table.id), expectedSchema = schema.tables[key];
    if (!got || got.tableName !== table.name) throw new Error(`数据表漂移：${table.name}`);
    const actualFields = new Map((got.fields || []).map(f => [f.fieldId, f]));
    defs[key] = logicalDefs(table, expectedSchema);
    for (const field of Object.values(defs[key])) {
      const actual = actualFields.get(field.id);
      if (!actual || actual.fieldName !== field.fieldName || actual.type !== field.type) throw new Error(`字段漂移：${table.name}.${field.fieldName}`);
    }
  }
  return defs;
}
function cellValue(value) {
  if (value == null) return '';
  if (typeof value === 'object' && !Array.isArray(value)) return value.name != null ? value.name : value.link != null ? value.link : value.text != null ? value.text : value;
  return value;
}
function canonical(value, field) {
  const v = cellValue(value);
  if (field.type === 'number' || field.type === 'currency') return number(v);
  if (field.type === 'checkbox') return Boolean(v);
  if (field.type === 'date') {
    if (!v) return '';
    const s = String(v); if ((field.config || {}).formatter === 'YYYY-MM-DD') return s.slice(0, 10);
    const d = new Date(s); return Number.isNaN(d.getTime()) ? s : d.toISOString().slice(0, 16) + ':00Z';
  }
  return text(v, 2000);
}
function queryTable(cfg, table, defs) {
  const ids = Object.values(defs).map(d => d.id).join(',');
  const payload = runDws(['aitable', 'record', 'query', '--base-id', cfg.baseId, '--table-id', table.id, '--all', '--page-limit', '0', '--field-ids', ids], 600000);
  const data = payload.data || {};
  /* complete 字段仅新版 dws 返回（qoderwork shim 不带）；显式不完整或残留游标才拒绝 */
  if (data.complete === false || data.hasMore === true || data.cursor || data.nextCursor) throw new Error(`${table.name} 分页未完整结束`);
  const records = Array.isArray(data.records) ? data.records : [];
  return records.map(r => ({ recordId: r.recordId, values: Object.fromEntries(Object.entries(defs).map(([k, d]) => [k, canonical((r.cells || {})[d.id], d)])) }));
}
function cells(values, defs) {
  const out = {};
  for (const [key, field] of Object.entries(defs)) {
    if (!(key in values)) continue;
    const value = values[key];
    if (field.type === 'date' && !value) continue;
    if ((field.type === 'number' || field.type === 'currency') && !Number.isFinite(Number(value))) continue;
    out[field.id] = value;
  }
  return out;
}
function equalValues(local, remote, defs) {
  return Object.keys(local).every(k => JSON.stringify(canonical(local[k], defs[k])) === JSON.stringify(canonical(remote[k], defs[k])));
}
function planTable(table, defs, local, keyField, remote, ignoreCompare) {
  const seen = new Set(), remoteByKey = new Map();
  for (const row of remote) {
    const key = String(row.values[keyField] || '');
    if (!key) continue;
    if (remoteByKey.has(key)) throw new Error(`${table.name} 存在重复键：${key}`);
    remoteByKey.set(key, row);
  }
  const creates = [], updates = [], unchanged = [];
  for (const row of local) {
    const key = String(row[keyField] || '');
    if (!key) throw new Error(`${table.name} 本地记录缺少主键 ${keyField}`);
    if (seen.has(key)) throw new Error(`${table.name} 本地主键重复：${key}`); seen.add(key);
    const old = remoteByKey.get(key);
    const compareRow = Object.fromEntries(Object.entries(row).filter(([k]) => !(ignoreCompare || []).includes(k)));
    if (!old) creates.push({ cells: cells(row, defs) });
    else if (!equalValues(compareRow, old.values, defs)) updates.push({ recordId: old.recordId, cells: cells(row, defs) });
    else unchanged.push(key);
  }
  const remoteOnly = Array.from(remoteByKey.keys()).filter(k => !seen.has(k));
  return { creates, updates, unchanged, remoteOnly, localCount: local.length, remoteCount: remote.length };
}
function upsertBatch(cfg, table, records) {
  const tmp = path.join(os.tmpdir(), `sa-business-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  fs.writeFileSync(tmp, JSON.stringify(records), { encoding: 'utf8', mode: 0o600 });
  try { return runDws(['aitable', 'record', 'upsert', '--base-id', cfg.baseId, '--table-id', table.id, '--records-file', tmp, '--yes'], 600000); }
  finally { try { fs.unlinkSync(tmp); } catch (e) { /* ignore */ } }
}
function localSources() {
  const cust = loadJs(path.join(ROOT, 'data', 'cust_profiles.js'));
  const ppl = loadJs(path.join(ROOT, 'data', 'ppl.js')).__PPL__ || {};
  return { pool: cust.__CUST_POOL__ || [], profiles: cust.__CUST_PROFILES__ || {}, custFetchedAt: cust.__CUST_FETCHED_AT__ || 0, ppl };
}
function preferredKey(entity) { return entity.ecid || entity.cid || entity.legalName || entity.shortName || entity.name; }
function newCustomerKey(entity) { return 'cust:' + hash(preferredKey(entity)).slice(0, 20); }
function aliasId(type, value) { return `${type}:${normalizeAlias(value)}`; }
function buildBusinessRows(sources, remoteAliases) {
  const remoteAliasMap = new Map(remoteAliases.filter(r => r.values.active !== false).map(r => [aliasId(r.values.type, r.values.value), r.values.customerKey]));
  const entities = new Map(), aliasToKey = new Map(remoteAliasMap);
  function ensure(input) {
    const candidates = [['ECID', input.ecid], ['CID', input.cid], ['工商全称', input.legalName], ['短名', input.shortName || input.name]].filter(([, v]) => v);
    const known = Array.from(new Set(candidates.map(([t, v]) => aliasToKey.get(aliasId(t, v))).filter(Boolean)));
    if (known.length > 1) throw new Error(`客户标识冲突：${input.name || input.legalName}`);
    let key = known[0];
    if (!key) {
      for (const [existingKey, e] of entities) if ((input.ecid && e.ecid === input.ecid) || (input.cid && e.cid === input.cid) || (input.legalName && e.legalName === input.legalName)) { key = existingKey; break; }
    }
    key = key || newCustomerKey(input);
    const e = entities.get(key) || { customerKey: key };
    for (const [k, v] of Object.entries(input)) if (v != null && v !== '' && (e[k] == null || e[k] === '' || ['profile'].includes(k))) e[k] = v;
    entities.set(key, e); candidates.forEach(([t, v]) => aliasToKey.set(aliasId(t, v), key)); return e;
  }
  const profileEntries = Object.entries(sources.profiles || {}), profileByEcid = new Map(), profileByPool = new Map();
  profileEntries.forEach(([shortName, p]) => { if (p.ecid) profileByEcid.set(String(p.ecid), { shortName, ...p }); if (p.pool) profileByPool.set(String(p.pool), { shortName, ...p }); });
  for (const row of sources.pool) {
    const p = (row.ecid && profileByEcid.get(String(row.ecid))) || profileByPool.get(String(row.name)) || {};
    ensure({ name: p.shortName || row.name, shortName: p.shortName || '', legalName: row.name, ecid: row.ecid || p.ecid, cid: row.cid, gc: row.gc || p.gc, biz: row.biz || p.biz, area: row.area || p.area, profile: p, pool: row });
  }
  for (const [shortName, p] of profileEntries) ensure({ name: shortName, shortName, legalName: p.pool || '', ecid: p.ecid, gc: p.gc, biz: p.biz, area: p.area, profile: p });
  for (const row of sources.ppl.rows || []) ensure({ name: row.customerName || row.poolName, shortName: row.poolName || '', legalName: row.customerName || '', ecid: row.ecid, cid: row.cid });
  const updatedAt = sources.custFetchedAt ? new Date(Number(sources.custFetchedAt)).toISOString() : now();
  const customers = Array.from(entities.values()).map(e => {
    const p = e.profile || {}, value = p.value || {}, hr = p.hr || {};
    return { name: text(e.name || e.legalName, 300), customerKey: e.customerKey, ecid: text(e.ecid, 100), cid: text(e.cid, 100), legalName: text(e.legalName, 300), gc: text(e.gc, 100), biz: text(e.biz, 300), industry: '', area: text(e.area, 300), layer: text(value.layerLabel, 100), valueScore: number(value.sumScore), finRound: text(value.finRound, 100), staff: number(hr.compStaff), keyRecruit: text(hr.keyRecruit, 500), sourceUpdatedAt: updatedAt };
  });
  const aliases = [];
  for (const e of entities.values()) {
    const values = [['ECID', e.ecid, '鲲鹏'], ['CID', e.cid, 'devata'], ['工商全称', e.legalName, 'devata'], ['短名', e.shortName || (e.name !== e.legalName ? e.name : ''), '鲲鹏']];
    for (const [type, value, source] of values) if (value) aliases.push({ key: aliasId(type, value), customerKey: e.customerKey, type, value: text(value, 500), customerName: text(e.name || e.legalName, 300), source, active: true, sourceUpdatedAt: updatedAt });
  }
  const statDate = localDay(updatedAt), syncRunId = 'business:' + hash([updatedAt, sources.pool.length]).slice(0, 20);
  const metrics = sources.pool.map(row => {
    const key = aliasToKey.get(aliasId('ECID', row.ecid)) || aliasToKey.get(aliasId('CID', row.cid)) || aliasToKey.get(aliasId('工商全称', row.name));
    if (!key) throw new Error(`客户经营快照无法关联：${row.name}`);
    const e = entities.get(key) || {};
    return { key: `${key}:${statDate}`, customerKey: key, customerName: text(e.name || row.name, 300), statDate, lmGaap: number(row.lmGaap), gaapD: number(row.gaapD), gaapDRate: number(row.gaapDRate), gc: text(row.gc, 100), biz: text(row.biz, 300), area: text(row.area, 300), source: 'devata', syncRunId, collectedAt: updatedAt, status: '有效' };
  });
  const pplAt = sources.ppl.fetchedAt || now();
  const projects = (sources.ppl.rows || []).map(row => {
    const customerKey = aliasToKey.get(aliasId('ECID', row.ecid)) || aliasToKey.get(aliasId('CID', row.cid)) || aliasToKey.get(aliasId('工商全称', row.customerName)) || aliasToKey.get(aliasId('短名', row.poolName));
    const projectId = text(row.projectId, 200) || 'project:' + hash([row.projectName, row.customerName, row.expectedGaapStartDate].join('|')).slice(0, 20);
    return { name: text(row.projectName || projectId, 500), projectId, customerKey: customerKey || '', customerName: text(row.customerName || row.poolName, 300), cid: text(row.cid, 100), ecid: text(row.ecid, 100), stage: text(row.projectStage, 100), stageName: text(row.projectStageNameCn, 100), amount: number(row.projectPrice), category: text(row.projectCate, 200), winRate: number(row.winRate), expectedGaapDate: text(row.expectedGaapStartDate, 10), businessManager: text(row.businessManager, 200), inPool: Boolean(row.inPool), sourceUpdatedAt: pplAt };
  });
  return { customers, aliases, metrics, projects, syncRunId };
}
/* 采集成败判定：优先解析 refresh.js 汇总末尾的机器可读标记行（##REFRESH_JSON## {error,degraded,…}），
 * 正则匹配人类文案只作老版本兜底——文案一改守卫即穿透。 */
function refreshNotSubmittable(out) {
  const m = out.split('\n').filter(l => l.indexOf('##REFRESH_JSON##') === 0).pop();
  if (m) {
    try {
      const j = JSON.parse(m.slice('##REFRESH_JSON##'.length));
      return Number(j.error) > 0 || Number(j.degraded) > 0;
    } catch (e) { /* 标记行损坏走兜底 */ }
  }
  return /✗ error|△ degraded|失败（|失败且/.test(out);
}
function collectSources(domains) {
  const results = [];
  for (const domain of domains) {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'refresh.js'), '--only', domain], { cwd: ROOT, env: process.env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: domain === 'cust' ? 600000 : 300000 });
    const out = String(r.stdout || '') + String(r.stderr || '');
    if (r.error || r.status !== 0 || refreshNotSubmittable(out)) throw new Error(`${domain} 采集未达到可提交状态，保留旧 AI 表格数据`);
    results.push({ domain, ok: true });
  }
  return results;
}
function writeStatus(value) { atomicWrite(STATUS_FILE, `// Open Workbench · 本地业务 AI 表格同步状态\nwindow.__BUSINESS_SYNC_STATUS__ = ${JSON.stringify(value)};\n`); }
function execute(options) {
  const { cfg, schema } = loadConfig(), defs = validateSchema(cfg, schema);
  if (options.collectDomains.length) collectSources(options.collectDomains);
  const remoteAliases = queryTable(cfg, cfg.tables.customerAliases, defs.customerAliases);
  const local = buildBusinessRows(localSources(), remoteAliases);
  const specs = [
    ['customers', local.customers, 'customerKey', ['sourceUpdatedAt']],
    ['customerAliases', local.aliases, 'key', ['sourceUpdatedAt']],
    ['customerMetrics', local.metrics, 'key', ['syncRunId', 'collectedAt']],
    ['ppl', local.projects, 'projectId', ['sourceUpdatedAt']]
  ];
  const plans = {}, remoteBefore = {};
  for (const [key, rows, primary, ignoreCompare] of specs) {
    const remote = key === 'customerAliases' ? remoteAliases : queryTable(cfg, cfg.tables[key], defs[key]);
    remoteBefore[key] = remote; plans[key] = planTable(cfg.tables[key], defs[key], rows, primary, remote, ignoreCompare);
  }
  const summary = Object.fromEntries(Object.entries(plans).map(([k, p]) => [k, { local: p.localCount, remote: p.remoteCount, creates: p.creates.length, updates: p.updates.length, unchanged: p.unchanged.length, remoteOnly: p.remoteOnly.length }]));
  if (!options.confirm) return { executed: false, summary };
  for (const [key] of specs) for (const batch of chunk(plans[key].updates.concat(plans[key].creates), 100)) upsertBatch(cfg, cfg.tables[key], batch);
  const verified = {};
  for (const [key, rows, primary] of specs) {
    const remote = queryTable(cfg, cfg.tables[key], defs[key]);
    const remoteKeys = new Set(remote.map(r => String(r.values[primary] || '')).filter(Boolean));
    const missing = rows.filter(r => !remoteKeys.has(String(r[primary])));
    if (missing.length) throw new Error(`${cfg.tables[key].name} 写后缺少 ${missing.length} 条记录`);
    verified[key] = remote.length;
  }
  const localAmount = local.projects.reduce((n, r) => n + number(r.amount), 0);
  const remotePpl = queryTable(cfg, cfg.tables.ppl, defs.ppl), remoteAmount = remotePpl.reduce((n, r) => n + number(r.values.amount), 0);
  if (Math.abs(localAmount - remoteAmount) > 0.01) throw new Error(`PPL 金额校验失败：${localAmount} != ${remoteAmount}`);
  const state = { schemaVersion: 1, lastSuccessAt: now(), syncRunId: local.syncRunId, counts: verified, pplAmount: remoteAmount, summary };
  atomicWrite(STATE_FILE, JSON.stringify(state, null, 2) + '\n');
  writeStatus({ status: 'ok', checkedAt: now(), lastSuccessAt: state.lastSuccessAt, note: `客户 ${verified.customers} · 标识 ${verified.customerAliases} · 快照 ${verified.customerMetrics} · PPL ${verified.ppl}` });
  return { executed: true, summary, verified, pplAmount: remoteAmount, syncRunId: local.syncRunId };
}
function main() {
  const collectDomains = process.argv.includes('--collect-ppl') ? ['ppl'] : process.argv.includes('--collect') ? ['cust', 'ppl'] : [];
  const options = { confirm: process.argv.includes('--confirm'), collectDomains };
  try { console.log(JSON.stringify(execute(options))); }
  catch (e) {
    const state = readJson(STATE_FILE, {}); writeStatus({ status: 'degraded', checkedAt: now(), lastSuccessAt: state.lastSuccessAt || '', note: redact(e.message || e) });
    console.error(JSON.stringify({ status: 'error', error: redact(e.message || e) })); process.exitCode = 1;
  }
}
if (require.main === module) main();
module.exports = { parseJsonOutput, canonical, planTable, buildBusinessRows, aliasId, redact, loadConfig, validateSchema, queryTable, localSources, refreshNotSubmittable };
