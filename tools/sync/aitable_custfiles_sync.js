#!/usr/bin/env node
/*
 * 钉钉 AI 表格「客户文件清单」→ data/cust_files.js（客户经营卡触达时间轴第四源：本地文件）
 *
 * 只读拉取：dws 自管钉钉凭据，本脚本不读也不落任何 Cookie/Token；自由文本字段一律过 redact()。
 * 口径（与 lifecycle.js 时间轴一致）：
 *   · 客户归属 = 「客户/子目录」第一段经 dirAliases/subAliases 映射到 data/cust_profiles.js 的客户池简称，
 *     映射不上的一级目录（客户-拓新 / 客户-Router / 客户-外部交流 等）整条丢弃，不入时间轴。
 *   · 呈现粒度 = 按客户下的第一个子目录聚合（无子目录归入「（根目录）」），每组只保留最近 maxFilesPerGroup 个文件明细。
 *   · 文件范围 = 只取 keepTypes（默认「文档」+「笔记」），聚合类/压缩包/其他不计入。
 * 安全：全量分页未结束、记录数为空或较上次快照腰斩时拒绝覆盖（--allow-empty / --allow-shrink 可放行）。
 * 用法：node tools/sync/aitable_custfiles_sync.js pull [--allow-empty] [--allow-shrink]
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const CONFIG_FILE = path.join(__dirname, '..', 'aitable_custfiles.json');
const PROFILES_JS = path.join(ROOT, 'data', 'cust_profiles.js');
const OUT_JSON = path.join(ROOT, 'data', 'cust_files.json');
const OUT_JS = path.join(ROOT, 'data', 'cust_files.js');
const STATUS_JS = path.join(ROOT, 'data', 'cust_files_status.js');
const DWS = process.env.QODERWAKE_DWS_CLI_PATH || process.env.DWS_BIN || [
  path.join(os.homedir(), '.qoder', 'bin', 'dws'),
  path.join(os.homedir(), '.qoderwake', 'bin', 'dws'),
  '/usr/local/bin/dws'
].find(fp => fs.existsSync(fp)) || 'dws';
const REQUIRED_FIELDS = ['subPath', 'name', 'type', 'mtime', 'ctime', 'summary'];
const ROOT_DIR = '（根目录）';
const DEFAULT_KEEP = ['文档', '笔记'];
const SUMMARY_MAX = 60;
const SECRET_RE = /(?:sk-[A-Za-z0-9_-]{16,}|(?:api[_-]?key|token|password|cookie)\s*[:=]\s*(?!\*{3})[^\s,;]+)/ig;

function now() { return new Date().toISOString(); }
function readJson(fp, fallback) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return fallback; } }
function atomicWrite(fp, content) {
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const tmp = fp + '.tmp'; fs.writeFileSync(tmp, content, 'utf8'); fs.renameSync(tmp, fp);
}
function redact(value) { return String(value == null ? '' : value).replace(SECRET_RE, '[已脱敏]'); }
function text(value, max) {
  if (value == null) return '';
  const out = typeof value === 'string' ? value
    : Array.isArray(value) ? value.map(v => text(v)).filter(Boolean).join(',')
      : typeof value === 'object' ? (value.name || value.text || value.value || '')
        : String(value);
  const s = redact(out).replace(/\s+/g, ' ').trim();
  return max ? s.slice(0, max) : s;
}
function dateOnly(value) { const s = text(value); return s ? s.slice(0, 10) : ''; }
function parseJsonOutput(stdout) {
  const s = String(stdout || '').trim(), start = s.indexOf('{'), end = s.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('DWS 未返回 JSON');
  return JSON.parse(s.slice(start, end + 1));
}
function runDws(args, timeoutMs) {
  const r = spawnSync(DWS, args.concat(['--format', 'json']), {
    cwd: ROOT, env: process.env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs || 300000
  });
  if (r.error) throw r.error;
  let payload, last;
  for (const s of [r.stdout, r.stderr]) { try { payload = parseJsonOutput(s); break; } catch (e) { last = e; } }
  if (!payload) throw new Error(`DWS JSON 解析失败：${last && last.message}；${String(r.stderr || '').trim().split('\n').slice(-1)[0] || ''}`);
  if (r.status !== 0 || payload.success === false || (payload.error && Object.keys(payload.error).length)) {
    throw new Error(String(payload.error && (payload.error.message || payload.error.reason) || `DWS 退出码 ${r.status}`));
  }
  return payload;
}
function loadJs(fp) {
  const ctx = { window: {} }; vm.createContext(ctx); vm.runInContext(fs.readFileSync(fp, 'utf8'), ctx); return ctx.window;
}
function loadConfig() {
  const cfg = readJson(CONFIG_FILE, null);
  if (!cfg || !cfg.baseId || !cfg.tableId || !cfg.fields) throw new Error('缺少 tools/aitable_custfiles.json 或 Base/Table 配置');
  for (const key of REQUIRED_FIELDS) {
    const f = cfg.fields[key];
    if (!f || !f.id || !f.name || !f.type) throw new Error(`字段配置不完整：${key}`);
  }
  cfg.keepTypes = Array.isArray(cfg.keepTypes) && cfg.keepTypes.length ? cfg.keepTypes : DEFAULT_KEEP;
  cfg.dirAliases = cfg.dirAliases && typeof cfg.dirAliases === 'object' ? cfg.dirAliases : {};
  cfg.subAliases = cfg.subAliases && typeof cfg.subAliases === 'object' ? cfg.subAliases : {};
  cfg.maxFilesPerGroup = Number(cfg.maxFilesPerGroup) > 0 ? Number(cfg.maxFilesPerGroup) : 12;
  return cfg;
}
function validateSchema(cfg) {
  const payload = runDws(['aitable', 'table', 'get', '--base-id', cfg.baseId, '--table-ids', cfg.tableId], 120000);
  const table = (((payload || {}).data || {}).tables || [])[0];
  if (!table || table.tableId !== cfg.tableId) throw new Error('无法读回目标数据表');
  if (cfg.tableName && table.tableName !== cfg.tableName) throw new Error(`数据表漂移：期望 ${cfg.tableName}，实到 ${table.tableName}`);
  const actual = new Map((table.fields || []).map(f => [f.fieldId, f]));
  for (const key of REQUIRED_FIELDS) {
    const want = cfg.fields[key], got = actual.get(want.id);
    if (!got || got.fieldName !== want.name || got.type !== want.type) {
      throw new Error(`字段漂移：${want.name}（期望 ${want.type}，实到 ${got ? got.fieldName + '/' + got.type : '不存在'}）`);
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
/* 客户池简称来自 cust 组快照；缺失时直接失败降级（保留旧 cust_files 快照），不猜客户 */
function poolKeys() {
  let w = null;
  try { w = loadJs(PROFILES_JS); } catch (e) { /* 无快照 */ }
  const keys = Object.keys((w && w.__CUST_PROFILES__) || {});
  if (!keys.length) throw new Error('缺少 data/cust_profiles.js 客户池快照，请先运行 npm run refresh -- --only cust');
  return keys;
}
/* 目录段 → 客户池简称；返回 null 表示池外目录（整条丢弃）。子目录别名优先于父目录（集团下拆独立客户） */
function resolveCustomer(cfg, pool, seg, sub) {
  if (!seg || seg === ROOT_DIR) return null;
  const aliased = cfg.dirAliases[seg] || seg;
  if (pool.indexOf(aliased) < 0) {
    const hit = pool.find(k => aliased.indexOf(k) >= 0);
    return hit ? { key: hit, cut: 1 } : null;
  }
  return cfg.subAliases[sub] ? { key: cfg.subAliases[sub], cut: 2 } : { key: aliased, cut: 1 };
}
function aggregate(cfg, records) {
  const pool = poolKeys(), f = cfg.fields;
  const groups = new Map();
  const stat = { totalFiles: 0, noDate: 0, skipped: { noPath: 0, outOfPool: 0, typeFiltered: 0 } };
  for (const record of records) {
    const c = record.cells || {};
    const parts = text(c[f.subPath.id]).split('/');
    const hit = resolveCustomer(cfg, pool, parts[0], parts[1]);
    if (!hit) { stat.skipped[parts[0] ? 'outOfPool' : 'noPath']++; continue; }
    const type = text(c[f.type.id]);
    if (cfg.keepTypes.indexOf(type) < 0) { stat.skipped.typeFiltered++; continue; }
    const at = dateOnly(c[f.mtime.id]) || dateOnly(c[f.ctime.id]);
    if (!at) stat.noDate++;
    const dir = parts[hit.cut] || ROOT_DIR;
    const id = hit.key + '\n' + dir;
    let g = groups.get(id);
    if (!g) { g = { key: hit.key, dir: dir, n: 0, last: '', types: {}, files: [] }; groups.set(id, g); }
    g.n++;
    g.types[type] = (g.types[type] || 0) + 1;
    if (at && at > g.last) g.last = at;
    g.files.push({ n: text(c[f.name.id], 120) || '（未命名）', at: at, t: type, s: text(c[f.summary.id], SUMMARY_MAX) });
    stat.totalFiles++;
  }

  const byCustomer = {};
  for (const g of groups.values()) {
    g.files.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    g.files = g.files.slice(0, cfg.maxFilesPerGroup);
    (byCustomer[g.key] || (byCustomer[g.key] = [])).push({ dir: g.dir, n: g.n, last: g.last, types: g.types, files: g.files });
  }
  for (const key of Object.keys(byCustomer)) {
    byCustomer[key].sort((a, b) => String(b.last).localeCompare(String(a.last)) || b.n - a.n);
  }
  return { byCustomer, groupCount: groups.size, customerCount: Object.keys(byCustomer).length, ...stat };
}
function writeStatus(status) {
  atomicWrite(STATUS_JS, `// Open Workbench · AI 表格客户文件清单同步状态\nwindow.__CUST_FILES_STATUS__ = ${JSON.stringify(status)};\n`);
}
function pull(cfg, options) {
  const records = queryRemote(cfg);
  const previous = readJson(OUT_JSON, null);
  if (!options.allowEmpty && previous && (previous.totalRecords || 0) > 0 && records.length === 0) throw new Error('AI 表格意外为空，拒绝覆盖旧快照');
  if (!options.allowShrink && previous && (previous.totalRecords || 0) >= 50 && records.length < previous.totalRecords * 0.5) {
    throw new Error(`AI 表格记录数由 ${previous.totalRecords} 降至 ${records.length}，拒绝覆盖旧快照`);
  }
  const agg = aggregate(cfg, records);
  const url = `https://alidocs.dingtalk.com/i/nodes/${cfg.baseId}?entrance=data&sheetId=${cfg.tableId}`;
  const snapshot = {
    _fetchedAt: now(), source: 'dingtalk-aitable', url: url,
    keepTypes: cfg.keepTypes, maxFilesPerGroup: cfg.maxFilesPerGroup,
    totalRecords: records.length, totalFiles: agg.totalFiles, noDate: agg.noDate,
    groupCount: agg.groupCount, customerCount: agg.customerCount, skipped: agg.skipped,
    byCustomer: agg.byCustomer,
    _sync: { mode: 'full-scan', status: 'ok', lastSuccessAt: now(), schemaVersion: cfg.schemaVersion || 1, url: url }
  };
  atomicWrite(OUT_JSON, JSON.stringify(snapshot, null, 2) + '\n');
  atomicWrite(OUT_JS, '// Open Workbench · 客户本地文件快照（钉钉 AI 表格「客户文件清单」；按子目录聚合，无凭据）\n'
    + `window.__CUST_FILES__ = ${JSON.stringify(snapshot)};\n`);
  writeStatus({
    status: 'ok', checkedAt: snapshot._fetchedAt, lastSuccessAt: snapshot._sync.lastSuccessAt,
    note: `客户文件清单同步完成：${agg.customerCount} 户 / ${agg.groupCount} 目录组 / ${agg.totalFiles} 个文件`
  });
  return {
    records: records.length, files: agg.totalFiles, groups: agg.groupCount, customers: agg.customerCount,
    noDate: agg.noDate, skipped: agg.skipped, url: url
  };
}
function main() {
  const command = process.argv[2] || 'pull';
  const options = { allowEmpty: process.argv.includes('--allow-empty'), allowShrink: process.argv.includes('--allow-shrink') };
  try {
    const cfg = loadConfig();
    const result = command === 'pull' ? pull(cfg, options) : (() => { throw new Error('用法：aitable_custfiles_sync.js pull [--allow-empty] [--allow-shrink]'); })();
    console.log(JSON.stringify({ command: command, status: 'ok', ...result }));
  } catch (e) {
    const previous = readJson(OUT_JSON, null);
    writeStatus({ status: 'degraded', checkedAt: now(), lastSuccessAt: (previous && previous._fetchedAt) || '', note: redact(e.message || e) });
    console.error(JSON.stringify({ command: command, status: 'error', error: redact(e.message || e) }));
    process.exitCode = 1;
  }
}
if (require.main === module) main();
module.exports = { resolveCustomer, aggregate, dateOnly, text, redact, parseJsonOutput, poolKeys, loadConfig, ROOT_DIR };
