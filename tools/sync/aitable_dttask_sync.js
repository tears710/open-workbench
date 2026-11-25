#!/usr/bin/env node
/* Open Workbench · 钉钉「当日活跃」→ 钉钉 AI 表格幂等上推（会话台账 ＋ 与我有关任务两张表）
 *
 * 数据源＝data/dingtalk-today.json（桥内扫描器发布、与页面同源的已发布快照）：
 * 写进表格的字段与页面所见逐项一致，不新增暴露面——会话 CID 只以 sha1 前 12 位出现在
 * 「会话键」（与消息中心指纹同一截断），原始消息 ID 只藏在任务键的哈希里；文本值再过一遍
 * SECRET_RE 兜底（快照已脱敏，这里防回归）。
 *
 * 幂等：行键＝会话键 / 任务键（含发布日，同日重跑只更新不重复建行）。本地 state 缓存
 * {recordId, hash}——内容未变不重写、recordId 命中直写省查询；写入后回读校验，
 * recordId 失效（人工删行）时重查键映射按「存在即更新、缺则新建」自愈重试。
 * 只增不删：当日扫描只有新增与状态推进，没有删除语义，本工具不对远端做删除。
 *
 * 命令：node tools/sync/aitable_dttask_sync.js push [--confirm] [--data-dir DIR]
 *   - 不带 --confirm 只出计划（不写盘、不调远端）
 *   - 桥内 worker：scripts/lib/live/dttask.js（默认 10 分钟一轮，OW_DTTASK=off 关停）
 * 失败不吞：抛错由调用方（CLI 退出码 / worker 退避）处置；state 只在整表回读校验通过后推进。
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(__dirname, '..', '..');
const CONFIG_FILE = path.join(__dirname, '..', 'aitable_dttask.json');
const DWS = process.env.OW_DWS_BIN || process.env.QODERWAKE_DWS_CLI_PATH || process.env.DWS_BIN || [
  path.join(os.homedir(), '.qoder', 'bin', 'dws'),
  path.join(os.homedir(), '.qoderwake', 'bin', 'dws'),
  '/usr/local/bin/dws'
].find(fp => fs.existsSync(fp)) || 'dws';
const SECRET_RE = /(?:sk-[A-Za-z0-9_-]{16,}|(?:api[_-]?key|token|password|cookie)\s*[:=]\s*(?!\*{3})[^\s,;]+)/ig;
const CATEGORY_CN = { request: '请求', risk: '风险', maas: '模型需求', opportunity: '机会', mention: '@我' };
const PRIORITY_CN = { high: '高', medium: '中', low: '低' };
const CUST_STATE_CN = { matched: '已关联', pending: '待确认' };
const KEEP_DAYS = 7;           /* state 只保留近 N 天的行缓存（键内嵌发布日，过期即剪） */
/* 两张表要写的字段键：配置缺任何一个即拒绝（宁可不写，不写半张表） */
const REQUIRED_FIELDS = {
  conv: ['name', 'day', 'convKey', 'kind', 'customers', 'custState', 'bte', 'msgCount',
    'unreplied', 'unrepliedCount', 'since', 'lastSender', 'atMe', 'partial', 'lastMsgAt'],
  task: ['title', 'day', 'taskKey', 'rawTitle', 'summary', 'category', 'priority', 'score',
    'reasons', 'atMe', 'dueHint', 'models', 'sender', 'at', 'conv']
};
const KEY_FIELD = { conv: 'convKey', task: 'taskKey' };

function now() { return new Date().toISOString(); }
function readJson(fp, fallback) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return fallback; } }
function atomicWrite(fp, content) {
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const tmp = `${fp}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, fp);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (e2) { /* 已清 */ }
    throw e;
  }
}
function hashCells(cells) { return crypto.createHash('sha1').update(JSON.stringify(cells)).digest('hex'); }
function redact(value) { return String(value == null ? '' : value).replace(SECRET_RE, '[已脱敏]'); }
function chunk(list, size) { const out = []; for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size)); return out; }
/* 表格单元格 → 文本（键字段回读用；兼容字符串与 {name|text|link} 形态） */
function cellText(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(cellText).filter(Boolean).join(',');
  if (typeof value === 'object') return cellText(value.name || value.text || value.link || value.value);
  return String(value);
}
function parseJsonOutput(stdout) {
  const text = String(stdout || '').trim();
  const start = text.indexOf('{'), end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('DWS 未返回 JSON');
  return JSON.parse(text.slice(start, end + 1));
}

async function runDws(args, timeoutMs) {
  let stdout = '', stderr = '', exitErr = null;
  try {
    const r = await execFileAsync(DWS, args.concat(['--format', 'json']), {
      cwd: ROOT, env: process.env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs || 180000
    });
    stdout = r.stdout; stderr = r.stderr;
  } catch (e) {
    if (e && (e.stdout != null || e.stderr != null)) { stdout = e.stdout || ''; stderr = e.stderr || ''; exitErr = e; }
    else throw e;
  }
  let payload = null, parseError = null;
  for (const stream of [stdout, stderr]) {
    try { payload = parseJsonOutput(stream); break; } catch (e) { parseError = e; }
  }
  if (!payload) {
    const line = String(stderr || '').trim().split('\n').filter(Boolean).slice(-1)[0] || '';
    throw new Error(`DWS JSON 解析失败：${parseError ? parseError.message : (exitErr ? exitErr.message : '无输出')}${line ? '；' + line : ''}`);
  }
  if (exitErr && exitErr.killed) throw new Error(`DWS 超时（${Math.round((timeoutMs || 180000) / 1000)}s）`);
  if ((exitErr && exitErr.code) || payload.success === false || (payload.error && Object.keys(payload.error).length)) {
    const message = payload.error && (payload.error.message || payload.error.reason) || `DWS 退出码 ${exitErr ? exitErr.code : '?'}`;
    throw new Error(String(message));
  }
  return payload;
}

function loadConfig(configFile) {
  const cfg = readJson(configFile || CONFIG_FILE, null);
  if (!cfg || !cfg.baseId || !cfg.tables) throw new Error('缺少 tools/aitable_dttask.json（baseId/tables）');
  for (const spec of ['conv', 'task']) {
    const t = cfg.tables[spec];
    if (!t || !t.tableId || !t.fields) throw new Error(`配置缺少 tables.${spec}`);
    for (const key of REQUIRED_FIELDS[spec]) {
      const f = t.fields[key];
      if (!f || !f.id || !f.name || !f.type) throw new Error(`字段配置不完整：${spec}.${key}`);
    }
  }
  return cfg;
}

let SCHEMA_OK = false;   /* 进程级记忆：同一桥进程内表结构不会漂移，省掉每轮的表结构回读（测试用 resetSchemaCache 隔离） */
async function validateTables(cfg, dwsCall) {
  if (SCHEMA_OK) return;
  const ids = [cfg.tables.conv.tableId, cfg.tables.task.tableId].join(',');
  const payload = await dwsCall(['aitable', 'table', 'get', '--base-id', cfg.baseId, '--table-ids', ids], 120000);
  const tables = ((payload || {}).data || {}).tables || [];
  for (const spec of ['conv', 'task']) {
    const conf = cfg.tables[spec];
    const table = tables.find(t => t.tableId === conf.tableId);
    if (!table) throw new Error(`无法读回目标数据表：${conf.tableName || conf.tableId}`);
    const actual = new Map((table.fields || []).map(f => [f.fieldId, f]));
    for (const key of REQUIRED_FIELDS[spec]) {
      const expected = conf.fields[key], got = actual.get(expected.id);
      if (!got || got.fieldName !== expected.name || got.type !== expected.type) {
        throw new Error(`字段漂移：${conf.tableName}.${expected.name}（期望 ${expected.type}）`);
      }
    }
  }
  SCHEMA_OK = true;
}

/* 只查键字段：sourceKey → recordId（重复键直接拒绝，防同键多行） */
async function queryKeyMap(cfg, spec, dwsCall) {
  const conf = cfg.tables[spec], keyConf = conf.fields[KEY_FIELD[spec]];
  const payload = await dwsCall(['aitable', 'record', 'query', '--base-id', cfg.baseId, '--table-id', conf.tableId,
    '--all', '--page-limit', '0', '--field-ids', keyConf.id], 300000);
  const data = payload.data || {};
  if (data.complete === false || data.hasMore === true || data.cursor || data.nextCursor) throw new Error('AI 表格分页未完整结束，拒绝继续');
  const records = Array.isArray(data.records) ? data.records : [];
  if (data.fetchedCount != null && Number(data.fetchedCount) !== records.length) throw new Error('AI 表格 fetchedCount 与记录数不一致');
  const map = new Map();
  for (const rec of records) {
    const key = cellText(rec.cells && rec.cells[keyConf.id]);
    if (!key) continue;
    if (map.has(key)) throw new Error(`AI 表格存在重复${keyConf.name}：${key}`);
    map.set(key, rec.recordId || rec.id || '');
  }
  return map;
}

async function upsertBatch(cfg, spec, records, dwsCall) {
  const conf = cfg.tables[spec];
  const tmp = path.join(os.tmpdir(), `sa-dttask-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.json`);
  fs.writeFileSync(tmp, JSON.stringify(records), { encoding: 'utf8', mode: 0o600 });
  try {
    return await dwsCall(['aitable', 'record', 'upsert', '--base-id', cfg.baseId, '--table-id', conf.tableId,
      '--records-file', tmp, '--yes'], 300000);
  } finally { try { fs.unlinkSync(tmp); } catch (e) { /* 已清 */ } }
}

/* ---------------- 行构造（快照 → 表格单元格） ---------------- */
function convKeyOf(cid, day) { return `dtconv:${day}:${crypto.createHash('sha1').update(String(cid)).digest('hex').slice(0, 12)}`; }
function taskKeyOf(id, day) { return `dttask:${day}:${id}`; }
function clean(cells) {
  const out = {};
  for (const [k, v] of Object.entries(cells)) if (v !== null && v !== undefined) out[k] = v;
  return out;
}
function convRow(c, day) {
  const unreplied = !!c.unreplied;
  return {
    sourceKey: convKeyOf(c.id, day),
    cells: clean({
      name: redact(c.name || '（未知会话）'),
      day: day,
      convKey: convKeyOf(c.id, day),
      kind: c.single ? '私聊' : '群',
      customers: (c.custKeys || []).join('、'),
      custState: CUST_STATE_CN[c.customerStatus] || '待确认',
      bte: (c.btePersons || []).join('、'),
      msgCount: Number(c.msgCount) || 0,
      unreplied: unreplied,
      unrepliedCount: unreplied ? (Number(c.unrepliedCount) || 0) : 0,
      /* 等待起始在已回复时必须清掉（日期字段以空串清空；null 无效，实测） */
      since: unreplied && c.unrepliedSinceMs ? c.unrepliedSinceMs : '',
      lastSender: redact(c.lastSender || ''),
      atMe: Number(c.atMeCount) || 0,
      partial: !!c.partial,
      lastMsgAt: c.lastMsgAtMs || ''
    })
  };
}
function taskRow(t, conv, day) {
  return {
    sourceKey: taskKeyOf(t.id, day),
    cells: clean({
      title: redact(t.aiTitle || t.title || ''),
      day: day,
      taskKey: taskKeyOf(t.id, day),
      rawTitle: redact(t.title || ''),
      summary: redact(t.summary || ''),
      category: CATEGORY_CN[t.category] || '请求',
      priority: PRIORITY_CN[t.priority] || '低',
      score: Number(t.score) || 0,
      reasons: (t.reasons || []).join('、'),
      atMe: !!t.atMe,
      dueHint: redact(t.dueHint || ''),
      models: (t.models || []).join('、'),
      sender: redact(t.sender || ''),
      at: t.atMs || '',
      conv: redact(conv.name || '（未知会话）')
    })
  };
}
function buildRows(view) {
  const day = view.day;
  const convs = Array.isArray(view.conversations) ? view.conversations : [];
  const conv = [], task = [];
  for (const c of convs) {
    conv.push(convRow(c, day));
    for (const t of (c.tasks || [])) task.push(taskRow(t, c, day));
  }
  for (const rows of [conv, task]) {
    const seen = new Set(), dupes = new Set();
    for (const r of rows) { if (seen.has(r.sourceKey)) dupes.add(r.sourceKey); else seen.add(r.sourceKey); }
    if (dupes.size) throw new Error(`行键冲突：${Array.from(dupes).slice(0, 3).join('、')}`);
  }
  return { conv, task };
}
/* 符号字段名 → fieldId（写入前一步才映射：hash 与比对都基于符号键，字段 id 换绑不脏数据） */
function toFieldIds(spec, cells, cfg) {
  const fields = cfg.tables[spec].fields;
  const out = {};
  for (const [key, value] of Object.entries(cells)) {
    const f = fields[key];
    if (!f) throw new Error(`配置缺少字段映射：${spec}.${key}`);
    out[f.id] = value;
  }
  return out;
}

/* 待推行 = 内容 hash 变化的行；recordId 命中直接复用，未命中先空着（写前查远端补齐） */
function pendingOf(rows, cached) {
  const pending = [];
  let unchanged = 0;
  for (const r of rows) {
    const hash = hashCells(r.cells), prev = cached[r.sourceKey];
    if (prev && prev.hash === hash) { unchanged++; continue; }
    pending.push({ sourceKey: r.sourceKey, cells: r.cells, hash: hash, recordId: (prev && prev.recordId) || null });
  }
  return { pending, unchanged };
}

async function pushTable(cfg, spec, rows, cached, options, dwsCall) {
  const { pending, unchanged } = pendingOf(rows, cached);
  const summary = {
    total: rows.length, unchanged,
    create: pending.filter(r => !r.recordId).length,
    update: pending.filter(r => r.recordId).length,
    written: 0
  };
  const records = {};
  if (!options.confirm || !pending.length) return { summary, records };
  await validateTables(cfg, dwsCall);
  /* 未缓存 recordId 的行先查远端键映射：远端已有同键行 → 按更新走，避免重复建行 */
  if (pending.some(r => !r.recordId)) {
    const remote = await queryKeyMap(cfg, spec, dwsCall);
    for (const r of pending) if (!r.recordId) r.recordId = remote.get(r.sourceKey) || null;
    summary.create = pending.filter(r => !r.recordId).length;
    summary.update = pending.filter(r => r.recordId).length;
  }
  /* 写入：recordId 失效（人工删行）导致失败时重查键映射自愈一次 */
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      for (const batch of chunk(pending, 100)) {
        await upsertBatch(cfg, spec, batch.map(r => {
          const cells = toFieldIds(spec, r.cells, cfg);
          return r.recordId ? { recordId: r.recordId, cells } : { cells };
        }), dwsCall);
      }
      break;
    } catch (e) {
      if (attempt === 2) throw e;
      const remote = await queryKeyMap(cfg, spec, dwsCall);
      for (const r of pending) r.recordId = remote.get(r.sourceKey) || null;
    }
  }
  /* 回读校验并取回 recordId（新建行只有回读才拿得到 recordId） */
  const after = await queryKeyMap(cfg, spec, dwsCall);
  const missing = pending.filter(r => !after.has(r.sourceKey));
  if (missing.length) {
    throw new Error(`${cfg.tables[spec].tableName} 写后校验失败，缺少 ${missing.length} 行：${missing.slice(0, 3).map(r => r.sourceKey).join('、')}`);
  }
  const at = now();
  for (const r of pending) records[r.sourceKey] = { recordId: after.get(r.sourceKey), hash: r.hash, at };
  summary.written = pending.length;
  return { summary, records };
}

function statePath(dataDir) { return path.join(dataDir, 'dttask.sync-state.json'); }
function readState(dataDir) {
  const st = readJson(statePath(dataDir), null);
  if (!st || st.schemaVersion !== 1 || !st.tables) return { schemaVersion: 1, day: '', lastSuccessAt: '', tables: { conv: { rows: {} }, task: { rows: {} } } };
  for (const spec of ['conv', 'task']) if (!st.tables[spec] || !st.tables[spec].rows) st.tables[spec] = { rows: {} };
  return st;
}
/* 键内嵌发布日（dtconv:<day>:… / dttask:<day>:…）：早于 cutoff 的缓存整体剪掉 */
function pruneRows(rows, cutoffDay) {
  const out = {};
  for (const [key, val] of Object.entries(rows)) {
    const day = key.split(':')[1] || '';
    if (day >= cutoffDay) out[key] = val;
  }
  return out;
}
function cutoffOf(dayStr) {
  const d = new Date(dayStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - KEEP_DAYS);
  return d.toISOString().slice(0, 10);
}

async function run(options) {
  const o = Object.assign({ dataDir: path.join(ROOT, 'data'), confirm: false }, options || {});
  const dwsCall = o.dws || ((args, timeoutMs) => runDws(args, timeoutMs));
  const t0 = Date.now();
  let cfg;
  try { cfg = loadConfig(o.configFile); }
  catch (e) { return { ok: false, skipped: true, note: redact(e.message || e) }; }
  const view = readJson(path.join(o.dataDir, 'dingtalk-today.json'), null);
  if (!view || !/^\d{4}-\d{2}-\d{2}$/.test(String(view.day || '')) || !Array.isArray(view.conversations)) {
    return { ok: false, skipped: true, note: '缺少 data/dingtalk-today.json（先跑一轮桥内当日扫描）' };
  }
  const rows = buildRows(view);
  const state = readState(o.dataDir);
  const tables = {}, errors = [];
  /* 写入/校验失败按表隔离（一张失败不拦另一张，已验证成功的行照常推进 state；
   * 失败表下一轮只重试自己，未覆盖的行走「查远端键映射」自愈，不重复建行）。
   * 表结构漂移是例外：validateTables 两表合一回读，漂移即整体不写。 */
  for (const spec of ['conv', 'task']) {
    try {
      const r = await pushTable(cfg, spec, rows[spec], state.tables[spec].rows, o, dwsCall);
      tables[spec] = r.summary;
      Object.assign(state.tables[spec].rows, r.records);
    } catch (e) {
      tables[spec] = { total: rows[spec].length, unchanged: 0, create: 0, update: 0, written: 0, status: 'error' };
      errors.push(`${cfg.tables[spec].tableName}：${redact(e.message || e)}`);
    }
  }
  if (o.confirm) {
    const cutoff = cutoffOf(view.day);
    for (const spec of ['conv', 'task']) state.tables[spec].rows = pruneRows(state.tables[spec].rows, cutoff);
    state.schemaVersion = 1;
    state.day = view.day;
    if (!errors.length) state.lastSuccessAt = now();
    atomicWrite(statePath(o.dataDir), JSON.stringify(state, null, 2) + '\n');
  }
  return {
    ok: !errors.length, day: view.day, confirm: !!o.confirm, tables, ms: Date.now() - t0,
    note: errors.length ? errors.join('；') : undefined
  };
}

/* ---------------- CLI ---------------- */
function argOf(name, fallback) {
  const i = process.argv.indexOf('--' + name);
  return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : fallback;
}
async function main() {
  const command = process.argv[2] || 'push';
  if (command !== 'push' && command !== 'plan') {
    console.log(JSON.stringify({ status: 'error', error: '用法：aitable_dttask_sync.js push|plan [--confirm] [--data-dir DIR]' }));
    process.exitCode = 1;
    return;
  }
  const r = await run({
    dataDir: path.resolve(argOf('data-dir', path.join(ROOT, 'data'))),
    confirm: command === 'push' && process.argv.includes('--confirm')
  });
  console.log(JSON.stringify(Object.assign({ command }, r)));
  if (!r.ok && !r.skipped) process.exitCode = 1;
}
if (require.main === module) {
  main().catch(e => {
    console.log(JSON.stringify({ status: 'error', error: redact(e.message || e) }));
    process.exitCode = 1;
  });
}

module.exports = {
  CONFIG_FILE, REQUIRED_FIELDS, CATEGORY_CN, PRIORITY_CN, CUST_STATE_CN,
  loadConfig, validateTables, queryKeyMap, upsertBatch, buildRows, convRow, taskRow, convKeyOf, taskKeyOf, toFieldIds,
  pendingOf, pushTable, readState, pruneRows, cutoffOf, hashCells, cellText, parseJsonOutput, redact, run,
  resetSchemaCache: () => { SCHEMA_OK = false; }
};
