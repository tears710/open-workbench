#!/usr/bin/env node
/* 钉钉 AI 表格 ↔ Open Workbench 历史工作快照。凭据由 dws 自管，本脚本只处理白名单字段。 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const workflow = require('../../assets/models/workflow-model.js');
const classifier = require('../fetch/worklog_classify.js');

const ROOT = path.join(__dirname, '..', '..');
const CONFIG_FILE = path.join(__dirname, '..', 'aitable_worklog.json');
const SOURCE_FILE = path.join(__dirname, '..', 'inbox', 'worklog.md');
const INBOX_FILE = path.join(__dirname, '..', 'inbox', 'worklog-inbox.json');
const STATE_FILE = path.join(ROOT, 'data', 'worklog.sync-state.json');
const OUT_JSON = path.join(ROOT, 'data', 'worklog.json');
const OUT_JS = path.join(ROOT, 'data', 'worklog.js');
const STATUS_JS = path.join(ROOT, 'data', 'worklog-status.js');
const DWS = process.env.QODERWAKE_DWS_CLI_PATH || process.env.DWS_BIN || [
  path.join(os.homedir(), '.qoder', 'bin', 'dws'),
  path.join(os.homedir(), '.qoderwake', 'bin', 'dws'),
  '/usr/local/bin/dws'
].find(fp => fs.existsSync(fp)) || 'dws';
const MODEL_VERSION = workflow.version;
const REQUIRED_FIELDS = ['title', 'date', 'customer', 'category', 'topic', 'stage', 'stageSource', 'confidence', 'pattern', 'source', 'sourceKey', 'status', 'deliverable', 'note'];
const STAGE_LABELS = Object.fromEntries(workflow.stages.map(s => [s.id, `${s.no} ${s.name}`]));
const STAGE_IDS = Object.fromEntries(workflow.stages.map(s => [`${s.no} ${s.name}`, s.id]));
const CONF_TO_CN = { high: '高', medium: '中', low: '待复核' };
const CN_TO_CONF = { '高': 'high', '中': 'medium', '待复核': 'low' };
const SECRET_RE = /(?:sk-[A-Za-z0-9_-]{16,}|(?:api[_-]?key|token|password|cookie)\s*[:=]\s*(?!\*{3})[^\s,;]+)/ig;

function now() { return new Date().toISOString(); }
function readJson(fp, fallback) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return fallback; } }
function atomicWrite(fp, content) {
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const tmp = fp + '.tmp'; fs.writeFileSync(tmp, content, 'utf8'); fs.renameSync(tmp, fp);
}
function hash(value) { return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
function redact(value) { return String(value == null ? '' : value).replace(SECRET_RE, '[已脱敏]'); }
function selectName(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(selectName).filter(Boolean).join(',');
  if (typeof value === 'object') return value.name || value.text || value.link || value.value || '';
  return String(value);
}
function dateOnly(value) { const s = selectName(value); return s ? s.slice(0, 10) : ''; }
function urlValue(value) { return value && typeof value === 'object' ? (value.link || value.url || value.text || '') : selectName(value); }
function chunk(list, size) { const out = []; for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size)); return out; }
function parseJsonOutput(stdout) {
  const text = String(stdout || '').trim();
  const start = text.indexOf('{'), end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('DWS 未返回 JSON');
  return JSON.parse(text.slice(start, end + 1));
}
function runDws(args, timeoutMs) {
  const result = spawnSync(DWS, args.concat(['--format', 'json']), {
    cwd: ROOT, env: process.env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs || 180000
  });
  if (result.error) throw result.error;
  let payload, parseError;
  for (const stream of [result.stdout, result.stderr]) {
    try { payload = parseJsonOutput(stream); break; } catch (e) { parseError = e; }
  }
  if (!payload) throw new Error(`DWS JSON 解析失败：${parseError ? parseError.message : '无输出'}；${String(result.stderr || '').trim().split('\n').slice(-1)[0] || ''}`);
  if (result.status !== 0 || payload.success === false || (payload.error && Object.keys(payload.error).length)) {
    const message = payload.error && (payload.error.message || payload.error.reason) || `DWS 退出码 ${result.status}`;
    throw new Error(String(message));
  }
  return payload;
}
function loadConfig() {
  const cfg = readJson(CONFIG_FILE, null);
  if (!cfg || !cfg.baseId || !cfg.tableId || !cfg.fields) throw new Error('缺少 tools/aitable_worklog.json 或 Base/Table 配置');
  for (const key of REQUIRED_FIELDS) {
    if (!cfg.fields[key] || !cfg.fields[key].id || !cfg.fields[key].name || !cfg.fields[key].type) throw new Error(`字段配置不完整：${key}`);
  }
  return cfg;
}
function validateSchema(cfg) {
  const payload = runDws(['aitable', 'table', 'get', '--base-id', cfg.baseId, '--table-ids', cfg.tableId], 120000);
  const table = (((payload || {}).data || {}).tables || [])[0];
  if (!table || table.tableId !== cfg.tableId) throw new Error('无法读回目标数据表');
  const actual = new Map((table.fields || []).map(f => [f.fieldId, f]));
  for (const key of REQUIRED_FIELDS) {
    const expected = cfg.fields[key], got = actual.get(expected.id);
    if (!got || got.fieldName !== expected.name || got.type !== expected.type) {
      throw new Error(`字段漂移：${expected.name}（期望 ${expected.type}）`);
    }
  }
  return table;
}
function queryRemote(cfg) {
  validateSchema(cfg);
  const ids = REQUIRED_FIELDS.map(k => cfg.fields[k].id).join(',');
  const payload = runDws(['aitable', 'record', 'query', '--base-id', cfg.baseId, '--table-id', cfg.tableId, '--all', '--page-limit', '0', '--field-ids', ids], 600000);
  const data = payload.data || {};
  /* complete 字段仅新版 dws 返回（qoderwork shim 不带）；显式不完整或残留游标才拒绝 */
  if (data.complete === false || data.hasMore === true || data.cursor || data.nextCursor) throw new Error('AI 表格分页未完整结束，拒绝覆盖快照');
  const records = Array.isArray(data.records) ? data.records : [];
  if (data.fetchedCount != null && Number(data.fetchedCount) !== records.length) throw new Error('AI 表格 fetchedCount 与记录数不一致');
  return records;
}
function normalizeRemote(record, cfg) {
  const c = record.cells || {}, f = cfg.fields;
  const stageLabel = selectName(c[f.stage.id]), stageSource = selectName(c[f.stageSource.id]) || '规则';
  const status = selectName(c[f.status.id]) || '有效';
  return {
    recordId: record.recordId || record.id || '',
    sourceKey: selectName(c[f.sourceKey.id]),
    date: dateOnly(c[f.date.id]),
    title: redact(selectName(c[f.title.id])),
    customer: redact(selectName(c[f.customer.id])),
    category: selectName(c[f.category.id]) || '其他',
    topic: redact(selectName(c[f.topic.id])),
    stageOverride: (stageSource === '人工' || stageSource === '导入') ? STAGE_IDS[stageLabel] : '',
    stageSource,
    confidence: CN_TO_CONF[selectName(c[f.confidence.id])] || 'medium',
    repeatPattern: selectName(c[f.pattern.id]),
    sourceChannel: selectName(c[f.source.id]) || '手工',
    status,
    deliverable: urlValue(c[f.deliverable.id]),
    note: redact(selectName(c[f.note.id])),
    modifiedAt: record.lastModifiedTime || record.modifiedAt || '',
    active: status === '有效'
  };
}
/* worklog_collect.js 产出的 inbox 增量条目 → 规则分类行：置信度一律「待复核」，
   人工在 AI 表格修正并把环节来源改为「人工」后即永不被上推覆盖 */
function inboxToRows(items) {
  const out = [];
  for (const item of (Array.isArray(items) ? items : [])) {
    if (!item || !item.sourceKey || !item.date || !item.title) continue;
    const row = classifier.classify({ date: item.date, title: item.title, category: '其他', topic: '', customer: '' });
    out.push({
      ...row,
      title: redact(item.title), customer: '', topic: '',
      sourceKey: String(item.sourceKey),
      repeatPattern: classifier.cluster(item.title), sourceChannel: 'Qoder历史', status: '有效', active: true,
      confidence: 'low'
    });
  }
  return out;
}
function sourceRows() {
  const rows = [];
  if (fs.existsSync(SOURCE_FILE)) {
    const parsed = classifier.parse(fs.readFileSync(SOURCE_FILE, 'utf8'));
    const seen = new Map();
    rows.push(...parsed.map(item => {
      const row = classifier.classify(item);
      const signature = hash([row.date, row.title, row.category, row.topic, row.customer]).slice(0, 20);
      const occurrence = (seen.get(signature) || 0) + 1; seen.set(signature, occurrence);
      return {
        ...row,
        title: redact(row.title), customer: redact(row.customer), topic: redact(row.topic),
        sourceKey: `qoder:${row.date}:${signature}:${occurrence}`,
        repeatPattern: classifier.cluster(row.title), sourceChannel: 'Qoder历史', status: '有效', active: true
      };
    }));
  }
  const inbox = readJson(INBOX_FILE, null);
  rows.push(...inboxToRows(inbox && inbox.items));
  if (!rows.length) throw new Error('缺少 tools/inbox/worklog.md 与 tools/inbox/worklog-inbox.json，无法 seed/push');
  return rows;
}
function cellsForSource(row, cfg, existing) {
  const f = cfg.fields;
  const cells = {
    [f.title.id]: row.title,
    [f.date.id]: row.date,
    [f.category.id]: row.category || '其他',
    [f.source.id]: 'Qoder历史',
    [f.sourceKey.id]: row.sourceKey
  };
  if (row.customer) cells[f.customer.id] = row.customer;
  if (row.topic) cells[f.topic.id] = row.topic;
  if (!existing) cells[f.status.id] = '有效';
  if (!existing || existing.stageSource !== '人工') {
    cells[f.stage.id] = STAGE_LABELS[row.stageId];
    cells[f.stageSource.id] = existing ? '规则' : '导入';
    cells[f.confidence.id] = CONF_TO_CN[row.confidence] || '待复核';
    cells[f.pattern.id] = row.repeatPattern || '其他模式';
  }
  return cells;
}
function sourceOwnedEqual(local, remote) {
  const basic = ['title', 'date', 'customer', 'category', 'topic', 'sourceKey'];
  if (basic.some(k => String(local[k] || '') !== String(remote[k] || ''))) return false;
  if (remote.sourceChannel !== 'Qoder历史') return false;
  if (remote.stageSource !== '人工') {
    if ((remote.stageOverride || remote.stageId) && (remote.stageOverride || remote.stageId) !== local.stageId) return false;
    if (remote.confidence !== local.confidence || remote.repeatPattern !== local.repeatPattern) return false;
  }
  return true;
}
function duplicateKeys(rows) {
  const map = new Map(), dupes = [];
  for (const row of rows) {
    if (!row.sourceKey) continue;
    if (map.has(row.sourceKey)) dupes.push(row.sourceKey); else map.set(row.sourceKey, row.recordId || true);
  }
  return Array.from(new Set(dupes));
}
function syncDiff(previous, normalized) {
  const prior = previous && previous.records || {}, currentIds = new Set();
  let added = 0, updated = 0, unchanged = 0;
  const records = {};
  for (const row of normalized) {
    currentIds.add(row.recordId);
    const h = hash(row), old = prior[row.recordId];
    if (!old) added++; else if (old.hash !== h || previous.modelVersion !== MODEL_VERSION) updated++; else unchanged++;
    records[row.recordId] = { hash: h, seenAt: now(), row };
  }
  const deletedRows = Object.keys(prior).filter(id => !currentIds.has(id)).map(id => prior[id].row).filter(Boolean);
  return { added, updated, unchanged, deleted: deletedRows.length, records, deletedRows };
}
function writeStatus(status) {
  atomicWrite(STATUS_JS, `// Open Workbench · AI 表格历史工作同步状态\nwindow.__WORKLOG_STATUS__ = ${JSON.stringify(status)};\n`);
}
function pull(cfg, options) {
  const raw = queryRemote(cfg), normalized = raw.map(r => normalizeRemote(r, cfg));
  const dupes = duplicateKeys(normalized);
  if (dupes.length) throw new Error(`AI 表格存在重复源记录键：${dupes.slice(0, 3).join(', ')}`);
  const previous = readJson(STATE_FILE, { schemaVersion: 1, recordCount: 0, records: {}, tombstones: {} });
  if (!options.allowEmpty && previous.recordCount > 0 && normalized.length === 0) throw new Error('AI 表格意外为空，拒绝覆盖旧快照');
  if (!options.allowShrink && previous.recordCount >= 20 && normalized.length < previous.recordCount * 0.8) throw new Error(`AI 表格记录数由 ${previous.recordCount} 降至 ${normalized.length}，拒绝覆盖旧快照`);
  const diff = syncDiff(previous, normalized), tombstones = { ...(previous.tombstones || {}) };
  for (const row of diff.deletedRows) if (row.sourceKey) tombstones[row.sourceKey] = { deletedAt: now(), recordId: row.recordId };
  const active = normalized.filter(r => r.active);
  const snapshot = classifier.build(active, 'dingtalk-aitable');
  snapshot.source = 'dingtalk-aitable';
  snapshot._sync = { mode: 'full-scan-diff', status: 'ok', added: diff.added, updated: diff.updated, deleted: diff.deleted, unchanged: diff.unchanged, lastSuccessAt: now(), schemaVersion: 1, url: `https://alidocs.dingtalk.com/i/nodes/${cfg.baseId}?entrance=data&sheetId=${cfg.tableId}` };
  const state = { schemaVersion: 1, modelVersion: MODEL_VERSION, lastSuccessAt: snapshot._sync.lastSuccessAt, recordCount: normalized.length, records: diff.records, tombstones };
  atomicWrite(OUT_JSON, JSON.stringify(snapshot, null, 2) + '\n');
  atomicWrite(OUT_JS, `// Open Workbench · 钉钉 AI 表格历史工作快照\nwindow.__WORKLOG__ = ${JSON.stringify(snapshot)};\n`);
  atomicWrite(STATE_FILE, JSON.stringify(state, null, 2) + '\n');
  writeStatus({ status: 'ok', checkedAt: now(), lastSuccessAt: snapshot._sync.lastSuccessAt, note: `AI 表格同步完成：+${diff.added} / ~${diff.updated} / -${diff.deleted}` });
  return { total: snapshot.total, remote: normalized.length, active: active.length, ...snapshot._sync };
}
function upsertBatch(cfg, records) {
  const tmp = path.join(os.tmpdir(), `sa-worklog-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  fs.writeFileSync(tmp, JSON.stringify(records), { encoding: 'utf8', mode: 0o600 });
  try {
    return runDws(['aitable', 'record', 'upsert', '--base-id', cfg.baseId, '--table-id', cfg.tableId, '--records-file', tmp, '--yes'], 300000);
  } finally { try { fs.unlinkSync(tmp); } catch (e) { /* ignore */ } }
}
function seedOrPush(cfg, options) {
  const remoteRaw = queryRemote(cfg), remote = remoteRaw.map(r => normalizeRemote(r, cfg));
  const dupes = duplicateKeys(remote);
  if (dupes.length) throw new Error(`AI 表格存在重复源记录键：${dupes.slice(0, 3).join(', ')}`);
  const remoteByKey = new Map(remote.filter(r => r.sourceKey).map(r => [r.sourceKey, r]));
  const local = sourceRows(), localDupes = duplicateKeys(local);
  if (localDupes.length) throw new Error(`本地源记录键冲突：${localDupes.slice(0, 3).join(', ')}`);
  const state = readJson(STATE_FILE, { tombstones: {} }), tombstones = state.tombstones || {};
  const creates = [], updates = [], skippedTombstones = [];
  for (const row of local) {
    const existing = remoteByKey.get(row.sourceKey);
    if (!existing && tombstones[row.sourceKey] && !options.revive) { skippedTombstones.push(row.sourceKey); continue; }
    if (existing && sourceOwnedEqual(row, existing)) continue;
    const item = { cells: cellsForSource(row, cfg, existing) };
    if (existing) { item.recordId = existing.recordId; updates.push(item); } else creates.push(item);
  }
  const plan = { source: local.length, remote: remote.length, creates: creates.length, updates: updates.length, unchanged: local.length - creates.length - updates.length - skippedTombstones.length, skippedTombstones: skippedTombstones.length, executed: false };
  if (!options.confirm) return plan;
  if (creates.length || updates.length) {
    for (const batch of chunk(updates.concat(creates), 100)) upsertBatch(cfg, batch);
    const after = queryRemote(cfg).map(r => normalizeRemote(r, cfg));
    const afterKeys = new Set(after.map(r => r.sourceKey).filter(Boolean));
    const missing = local.filter(r => !tombstones[r.sourceKey] || options.revive).filter(r => !afterKeys.has(r.sourceKey));
    if (missing.length) throw new Error(`写后验证失败，缺少 ${missing.length} 条源记录`);
  }
  /* 无增量也 pull：定时链路里 push 是唯一入口，快照必须每轮拉平 */
  return { ...plan, executed: true, pull: pull(cfg, { allowEmpty: false, allowShrink: false }) };
}
function main() {
  const command = process.argv[2] || 'pull';
  const options = { confirm: process.argv.includes('--confirm'), revive: process.argv.includes('--revive'), allowEmpty: process.argv.includes('--allow-empty'), allowShrink: process.argv.includes('--allow-shrink') };
  let cfg;
  try {
    cfg = loadConfig();
    const result = command === 'pull' ? pull(cfg, options) : (command === 'seed' || command === 'push') ? seedOrPush(cfg, options) : (() => { throw new Error('用法：aitable_worklog_sync.js pull|seed|push [--confirm]'); })();
    console.log(JSON.stringify({ command, ...result }));
  } catch (e) {
    const previous = readJson(STATE_FILE, {});
    writeStatus({ status: 'degraded', checkedAt: now(), lastSuccessAt: previous.lastSuccessAt || '', note: redact(e.message || e) });
    console.error(JSON.stringify({ command, status: 'error', error: redact(e.message || e) }));
    process.exitCode = 1;
  }
}
if (require.main === module) main();
module.exports = { parseJsonOutput, selectName, dateOnly, normalizeRemote, sourceRows, inboxToRows, cellsForSource, duplicateKeys, syncDiff, sourceOwnedEqual, redact };
