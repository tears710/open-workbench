#!/usr/bin/env node
/*
 * Open Workbench · 消息台账自动建表（npm run notify:bootstrap）
 *
 * dws aitable +base-bootstrap 建「工作台消息台账」Base（单表六文本字段：时间/类型/标题/摘要/来源/链接），
 * 读回校验后把 baseId / tableId / 六个字段 id 回填 tools/notifier.json——消息中心分发从此可写台账。
 * 已配置 baseId+tableId 时跳过创建，只做 schema 校验与字段 id 补全（表结构漂移如实报错）。
 * 需要 dws 已授权（dws auth login）；本脚本只建表不写消息，真正写入在桥的分发里。
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const CFG_FILE = path.join(ROOT, 'tools', 'notifier.json');
const BASE_NAME = '工作台消息台账';
const TABLE_NAME = '消息';
const FIELD_KEYS = ['time', 'kind', 'title', 'summary', 'source', 'link'];
const FIELD_NAMES = { time: '时间', kind: '类型', title: '标题', summary: '摘要', source: '来源', link: '链接' };
const DWS = process.env.DWS_BIN || [
  path.join(os.homedir(), '.qoder', 'bin', 'dws'),
  path.join(os.homedir(), '.qoderwake', 'bin', 'dws'),
  '/usr/local/bin/dws'
].find(fp => fs.existsSync(fp)) || 'dws';

function readJson(fp, fallback) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return fallback; } }
function parseJsonOutput(text) {
  const s = String(text || '').trim(), a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('DWS 未返回 JSON：' + s.split('\n').filter(Boolean).slice(-1)[0]);
  return JSON.parse(s.slice(a, b + 1));
}
function runDws(args, timeoutMs) {
  const r = spawnSync(DWS, args.concat(['--format', 'json']), {
    cwd: ROOT, env: process.env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs || 120000
  });
  if (r.error) throw r.error;
  let payload = null, last = null;
  for (const s of [r.stdout, r.stderr]) { try { payload = parseJsonOutput(s); break; } catch (e) { last = e; } }
  if (!payload) throw new Error('DWS JSON 解析失败：' + (last && last.message) + '；' + String(r.stderr || '').trim().split('\n').slice(-1)[0]);
  const fail = payload && payload.error && (typeof payload.error !== 'object' || Object.keys(payload.error).length);
  if (r.status !== 0 || payload.success === false || fail) {
    const msg = String((fail && (typeof payload.error === 'string' ? payload.error : (payload.error.message || payload.error.reason))) || payload.message || ('DWS 退出码 ' + r.status));
    if (/not_authenticated|未登录|auth login/i.test(msg)) throw new Error('dws 未授权：先在终端运行 dws auth login 完成钉钉授权');
    throw new Error(msg);
  }
  return payload;
}
/* 输出形状随版本漂移：递归找第一个 baseId / tableId 键 */
function findKey(obj, key, depth) {
  if (depth > 8 || !obj || typeof obj !== 'object') return '';
  if (typeof obj[key] === 'string' && obj[key]) return obj[key];
  for (const k of Object.keys(obj)) {
    const v = findKey(obj[k], key, depth + 1);
    if (v) return v;
  }
  return '';
}
function loadConfig() {
  const cfg = readJson(CFG_FILE, null);
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) {
    if (!fs.existsSync(path.join(ROOT, 'tools', 'notifier.json.example'))) throw new Error('notifier.json 缺失且无 example 可参考');
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'notifier.json.example'), 'utf8'));
  }
  return cfg;
}
function saveConfig(cfg) {
  fs.mkdirSync(path.dirname(CFG_FILE), { recursive: true });
  const tmp = CFG_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, CFG_FILE);
}
function fieldMapOf(table) {
  const map = {};
  (table && Array.isArray(table.fields) ? table.fields : []).forEach(f => { if (f && f.fieldName) map[f.fieldName] = f.fieldId; });
  return map;
}
function verifyAndFill(cfg, baseId, tableId) {
  const meta = runDws(['aitable', 'table', 'get', '--base-id', baseId, '--table-ids', tableId], 120000);
  const table = (((meta || {}).data || {}).tables || [])[0];
  if (!table || table.tableId !== tableId) throw new Error('无法读回目标数据表（baseId/tableId 是否正确？）');
  if (TABLE_NAME !== table.tableName) throw new Error('数据表漂移：期望「' + TABLE_NAME + '」，实到「' + table.tableName + '」');
  const byName = fieldMapOf(table);
  const missing = FIELD_KEYS.filter(k => !byName[FIELD_NAMES[k]]);
  if (missing.length) throw new Error('字段漂移，缺少：' + missing.map(k => FIELD_NAMES[k]).join('、'));
  cfg.aitable = Object.assign({}, cfg.aitable, { baseId: baseId, tableId: tableId, fields: {} });
  FIELD_KEYS.forEach(k => { cfg.aitable.fields[k] = byName[FIELD_NAMES[k]]; });
  return table;
}
function main() {
  const cfg = loadConfig();
  const a = cfg.aitable || {};
  let table;
  if (a.baseId && a.tableId) {
    console.log('· 已配置 baseId=' + a.baseId + '，跳过创建，校验 schema…');
    table = verifyAndFill(cfg, a.baseId, a.tableId);
  } else {
    console.log('· 创建 Base「' + BASE_NAME + '」（dws aitable +base-bootstrap）…');
    const tablesJson = JSON.stringify([{
      name: TABLE_NAME,
      fields: FIELD_KEYS.map(k => ({ name: FIELD_NAMES[k], type: 'text' }))
    }]);
    const payload = runDws(['aitable', '+base-bootstrap', '--name', BASE_NAME, '--tables', tablesJson], 180000);
    const baseId = findKey(payload, 'baseId', 0);
    const tableId = findKey(payload, 'tableId', 0);
    if (!baseId || !tableId) throw new Error('建表输出缺 baseId/tableId，请到钉钉检查是否已部分创建（中断副作用见 dws 输出）');
    console.log('· 创建成功，读回校验并回填字段 id…');
    table = verifyAndFill(cfg, baseId, tableId);
  }
  saveConfig(cfg);
  const url = 'https://alidocs.dingtalk.com/i/nodes/' + cfg.aitable.baseId + '?entrance=data&sheetId=' + cfg.aitable.tableId;
  console.log(JSON.stringify({
    ok: true, baseId: cfg.aitable.baseId, tableId: cfg.aitable.tableId, tableName: table.tableName,
    fields: cfg.aitable.fields, url: url,
    note: 'notifier.json 已回填；重启桥（npm run bridge）后消息中心即写台账'
  }, null, 2));
}
try { main(); } catch (e) {
  console.error(JSON.stringify({ ok: false, error: String((e && e.message) || e) }));
  process.exitCode = 1;
}
