#!/usr/bin/env node
/*
 * 钉钉 AI 表格「协作关系表」→ data/relations.js（钉钉办公 · 关系全景 Tab）
 *
 * 只读拉取：合作过的 PDSA/SA/BTE/PD/PDM/TAM/TL 及客户、合作伙伴关系台账（源文档《山东区域上下游团队支持》）。
 * dws 自管钉钉凭据，本脚本不读也不落任何 Cookie/Token；自由文本一律过 redact()。
 * 字段按「字段名」映射；必需字段缺失即判定 schema 漂移、拒绝覆盖。
 * 安全：分页未结束、记录为空或较上次快照腰斩时拒绝覆盖（--allow-empty / --allow-shrink 可放行）。
 * 用法：node tools/sync/aitable_relations_sync.js pull [--allow-empty] [--allow-shrink]
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const CONFIG_FILE = path.join(__dirname, '..', 'aitable_relations.json');
const OUT_JSON = path.join(ROOT, 'data', 'relations.json');
const OUT_JS = path.join(ROOT, 'data', 'relations.js');
const STATUS_JS = path.join(ROOT, 'data', 'relations-status.js');
const DWS = process.env.QODERWAKE_DWS_CLI_PATH || process.env.DWS_BIN || [
  path.join(os.homedir(), '.qoderwork', 'bin', 'dws'),
  path.join(os.homedir(), '.qoder', 'bin', 'dws'),
  '/usr/local/bin/dws'
].find(fp => fs.existsSync(fp)) || 'dws';

/* 字段名 → 快照键（台账无电话/邮箱等联系字段；姓名/花名/领域按站内口径展示） */
const FIELD_MAP = {
  '姓名': 'name', '花名': 'nick', '角色': 'roles', '内外部': 'kind',
  '负责领域/产品': 'domain', '是否线下对接过': 'met', '备注': 'note'
};
const REQUIRED = ['姓名', '角色', '内外部'];
const MET_YES = '已对接';
const PLACEHOLDER_RE = /^(待补全|待补充|未知|无|—|-|N\/A)$/i;
const SECRET_RE = /(?:sk-[A-Za-z0-9_-]{16,}|(?:api[_-]?key|token|password|cookie)\s*[:=]\s*(?!\*{3})[^\s,;]+)/ig;

function now() { return new Date().toISOString(); }
function readJson(fp, fallback) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch { return fallback; } }
function atomicWrite(fp, content) {
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const tmp = fp + '.tmp'; fs.writeFileSync(tmp, content, 'utf8'); fs.renameSync(tmp, fp);
}
function redact(value) { return String(value == null ? '' : value).replace(SECRET_RE, '[已脱敏]'); }
function text(value) {
  if (value == null) return '';
  const out = typeof value === 'string' ? value
    : Array.isArray(value) ? value.map(text).filter(Boolean).join(',')
      : typeof value === 'object' ? (value.name || value.text || value.value || '')
        : String(value);
  const s = redact(out).replace(/\s+/g, ' ').trim();
  return PLACEHOLDER_RE.test(s) ? '' : s;
}
/* multipleSelect → 名称数组（保持台账原序，供前端按角色着色/筛选） */
function textList(value) {
  if (value == null) return [];
  const arr = Array.isArray(value) ? value : [value];
  return arr.map(v => text(typeof v === 'object' && v ? v.name : v)).filter(Boolean);
}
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
function loadConfig() {
  const cfg = readJson(CONFIG_FILE, null);
  if (!cfg || !cfg.baseId || !cfg.tableId) throw new Error('缺少 tools/aitable_relations.json 或 baseId/tableId 配置');
  return cfg;
}
function normalize(cells, nameOf) {
  const o = {};
  for (const [fid, raw] of Object.entries(cells || {})) {
    const key = FIELD_MAP[nameOf[fid]];
    if (!key) continue;
    if (key === 'roles') o.roles = textList(raw);
    else o[key] = text(raw);
  }
  o.hasMet = o.met === MET_YES;
  return o;
}
function sortRows(rows) {
  /* 已对接优先，再按角色保序（同序保持台账源顺序，由 stable sort 保证） */
  return rows.sort((a, b) => (b.hasMet ? 1 : 0) - (a.hasMet ? 1 : 0));
}
function queryRemote(cfg) {
  const meta = runDws(['aitable', 'table', 'get', '--base-id', cfg.baseId, '--table-ids', cfg.tableId], 120000);
  const table = (((meta || {}).data || {}).tables || [])[0];
  if (!table || table.tableId !== cfg.tableId) throw new Error('无法读回目标数据表');
  if (cfg.tableName && table.tableName !== cfg.tableName) throw new Error(`数据表漂移：期望 ${cfg.tableName}，实到 ${table.tableName}`);
  const nameOf = {};
  (table.fields || []).forEach(f => { nameOf[f.fieldId] = f.fieldName; });
  const names = new Set(Object.values(nameOf));
  const missing = REQUIRED.filter(n => !names.has(n));
  if (missing.length) throw new Error('字段漂移：缺少 ' + missing.join('、'));
  const payload = runDws(['aitable', 'record', 'query', '--base-id', cfg.baseId, '--table-id', cfg.tableId, '--all', '--page-limit', '0'], 600000);
  const data = payload.data || {};
  if (data.complete === false || data.hasMore === true || data.cursor || data.nextCursor) throw new Error('AI 表格分页未完整结束，拒绝覆盖快照');
  const records = Array.isArray(data.records) ? data.records : [];
  if (data.fetchedCount != null && Number(data.fetchedCount) !== records.length) throw new Error('AI 表格 fetchedCount 与记录数不一致');
  return { table, nameOf, records };
}
function writeStatus(status) {
  atomicWrite(STATUS_JS, `// Open Workbench · AI 表格协作关系表同步状态\nwindow.__RELATIONS_STATUS__ = ${JSON.stringify(status)};\n`);
}
function pull(cfg, options) {
  const { table, nameOf, records } = queryRemote(cfg);
  const previous = readJson(OUT_JSON, null);
  const prevN = (previous && previous.total) || 0;
  if (!options.allowEmpty && prevN > 0 && records.length === 0) throw new Error('AI 表格意外为空，拒绝覆盖旧快照');
  if (!options.allowShrink && prevN >= 10 && records.length < prevN * 0.5) throw new Error(`AI 表格记录数由 ${prevN} 降至 ${records.length}，拒绝覆盖旧快照`);
  const rows = sortRows(records.map(r => Object.assign({ id: r.recordId }, normalize(r.cells, nameOf))).filter(r => r.name));
  const view = table.views && table.views.find(v => v.viewId === cfg.viewId);
  const url = `https://alidocs.dingtalk.com/i/nodes/${cfg.baseId}?entrance=data&sheetId=${cfg.tableId}` + (view ? `&viewId=${view.viewId}` : '');
  const snapshot = {
    _fetchedAt: now(), status: 'ok', source: 'dingtalk-aitable', tableName: table.tableName, url: url,
    sourceDoc: cfg.sourceDoc || '', total: rows.length, metTotal: rows.filter(r => r.hasMet).length, rows: rows
  };
  atomicWrite(OUT_JSON, JSON.stringify(snapshot, null, 2) + '\n');
  atomicWrite(OUT_JS, '// Open Workbench · 协作关系快照（钉钉 AI 表格「协作关系表」只读拉取，无凭据、无联系字段）\n'
    + `window.__RELATIONS__ = ${JSON.stringify(snapshot)};\n`);
  writeStatus({ status: 'ok', checkedAt: snapshot._fetchedAt, lastSuccessAt: snapshot._fetchedAt, note: `协作关系表同步完成：${rows.length} 人 / 已线下对接 ${snapshot.metTotal}` });
  return { total: rows.length, metTotal: snapshot.metTotal };
}
function main() {
  const command = process.argv[2] || 'pull';
  const options = { allowEmpty: process.argv.includes('--allow-empty'), allowShrink: process.argv.includes('--allow-shrink') };
  try {
    if (command !== 'pull') throw new Error('用法：aitable_relations_sync.js pull [--allow-empty] [--allow-shrink]');
    const result = pull(loadConfig(), options);
    console.log(JSON.stringify({ command: command, status: 'ok', ...result }));
  } catch (e) {
    const previous = readJson(OUT_JSON, null);
    writeStatus({ status: 'degraded', checkedAt: now(), lastSuccessAt: (previous && previous._fetchedAt) || '', note: redact(e.message || e) });
    console.error(JSON.stringify({ command: command, status: 'error', error: redact(e.message || e) }));
    process.exitCode = 1;
  }
}
if (require.main === module) main();
module.exports = { normalize, text, textList, sortRows, FIELD_MAP, REQUIRED };
