#!/usr/bin/env node
/*
 * Open Workbench · 客户台账拉取（零依赖；npm run refresh --only ledger 或直接 node 运行）
 *
 * 源：钉钉在线电子表格「客户台账」（tools/customer_ledger.json 配置 node / 团队台账分表 / 成员）
 * 表结构：团队台账 + 每位成员的分表，统一 13 列（事项ID / 客户 / 事项 / 责任人 / 责任人工号 /
 *        状态 / 首次发现日期 / 来源 / 最近进展日期 / 最近进展原文 / 停滞天数 / 停滞周数 / 用户原话）
 *
 * 产物：data/customer_ledger.js（window.__CUSTOMER_LEDGER__）＋ data/customer_ledger.json
 * 口径：按事项ID 去重合并（最近进展取最新）；停滞天数以日期动态重算并取源表较大值，交由
 *      assets/models/ledger-model.js 统一研判；页面只做展示，不在这里写 AI 结论。
 * 降级：dws 未登录 / 表格读取失败退出码非 0（refresh 保留旧快照）；个别分表失败记 degraded。
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const DATA = path.join(ROOT, 'data');
const CFG_FP = path.join(ROOT, 'tools', 'customer_ledger.json');

const HEADERS = ['事项ID', '客户', '事项', '责任人', '责任人工号', '状态', '首次发现日期', '来源',
  '最近进展日期', '最近进展原文', '停滞天数', '停滞周数', '用户原话'];
const MAX_ROWS = 600;

function nowStamp() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  const tz = -d.getTimezoneOffset(), sg = tz >= 0 ? '+' : '-';
  const ah = p(Math.floor(Math.abs(tz) / 60)), am = p(Math.abs(tz) % 60);
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${d.getHours()}:${p(d.getMinutes())}:${p(d.getSeconds())}${sg}${ah}${am}`;
}
function readJson(fp) {
  try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; }
}
function atomicWrite(fp, content) {
  const tmp = fp + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, fp);
}
function fail(code, message, extra) {
  process.stdout.write(JSON.stringify(Object.assign({ ok: false, code, message }, extra || {})) + '\n');
  process.exit(1);
}
function cleanCell(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v.replace(/\u0000/g, '').trim();
  if (typeof v === 'object') return cleanCell(v.value != null ? v.value : v.text);
  return String(v).trim();
}
function parseJsonLoose(text) {
  const s = String(text || '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b < a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch (e) { return null; }
}

/* ---------------- dws CLI ---------------- */
function dwsCandidates(env, home) {
  const vars = env || process.env, base = home || os.homedir();
  return Array.from(new Set([
    vars.OW_DWS_BIN, vars.DWS_BIN,
    path.join(base, '.qoder', 'bin', 'dws'),
    path.join(base, '.qoderwork', 'bin', 'dws'),
    'dws'
  ].filter(Boolean)));
}
function findDws(env, home) {
  return dwsCandidates(env, home).find(c => c === 'dws' || fs.existsSync(c)) || 'dws';
}
const DWS = process.env.OW_DWS_BIN || process.env.DWS_BIN || findDws();

function runDws(args, timeoutMs) {
  return new Promise(resolve => {
    execFile(DWS, args, { timeout: timeoutMs || 60000, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err && err.code, out: String(stdout || ''), err: String(stderr || ''), note: err && err.message });
    });
  });
}

async function sheetList(node) {
  const r = await runDws(['sheet', 'list', '--node', node, '--format', 'json']);
  const d = parseJsonLoose(r.out);
  if (!r.ok || !d || !Array.isArray(d.sheets)) {
    return { ok: false, note: (d && d.message) || r.note || '无法读取工作表列表' };
  }
  return { ok: true, sheets: d.sheets.map(s => ({ name: String(s.name || ''), sheetId: String(s.sheetId || '') })).filter(s => s.name) };
}

async function sheetRows(node, sheet) {
  const info = await runDws(['sheet', 'info', '--node', node, '--sheet-id', sheet.sheetId, '--format', 'json']);
  const id = parseJsonLoose(info.out);
  let lastRow = id && id.nonEmptyRange && Number(id.nonEmptyRange.lastRow);
  if (!lastRow || lastRow < 1) lastRow = 1;
  lastRow = Math.min(MAX_ROWS, lastRow);
  const range = sheet.name + '!A1:M' + lastRow;
  const r = await runDws(['sheet', 'range', 'read', '--node', node, '--range', range, '--format', 'json']);
  const d = parseJsonLoose(r.out);
  if (!r.ok || !d || !Array.isArray(d.cells)) {
    return { ok: false, note: (d && d.message) || r.note || '读取失败', rows: [] };
  }
  const rows = d.cells.map(cells => cells.map(cleanCell)).filter(row => row.some(v => v));
  return { ok: true, rows: rows, hasMore: !!d.hasMore };
}

function rowToItem(row, headerIdx, sheet, idx) {
  const get = key => cleanCell(row[headerIdx[key] != null ? headerIdx[key] : -1]);
  const title = get('事项');
  const customer = get('客户');
  if (!title && !customer) return null;
  const id = get('事项ID') || ('L-' + crypto.createHash('sha1').update(sheet + '|' + customer + '|' + title + '|' + idx).digest('hex').slice(0, 10));
  return {
    id: id,
    customer: customer || '未标注客户',
    title: title,
    owner: get('责任人'),
    ownerEmpId: get('责任人工号'),
    status: get('状态'),
    firstSeen: get('首次发现日期'),
    source: get('来源'),
    lastProgressDate: get('最近进展日期'),
    lastProgress: get('最近进展原文'),
    stagnationDays: get('停滞天数'),
    stagnationWeeks: get('停滞周数'),
    quote: get('用户原话'),
    sheet: sheet
  };
}

function headerIndex(row) {
  const idx = {};
  (row || []).forEach((v, i) => { const k = cleanCell(v); if (HEADERS.indexOf(k) >= 0 && idx[k] == null) idx[k] = i; });
  /* 没有表头时按固定 13 列顺序兜底 */
  HEADERS.forEach((k, i) => { if (idx[k] == null) idx[k] = i; });
  return idx;
}

function mergeItem(a, b) {
  const pa = String(a.lastProgressDate || ''), pb = String(b.lastProgressDate || '');
  const newer = (Date.parse(pb) || 0) > (Date.parse(pa) || 0) ? b : (Date.parse(pb) === Date.parse(pa) && String(b.lastProgress || '').length > String(a.lastProgress || '').length ? b : a);
  const out = Object.assign({}, newer);
  out.owner = a.owner || b.owner || '';
  out.ownerEmpId = a.ownerEmpId || b.ownerEmpId || '';
  out.firstSeen = [a.firstSeen, b.firstSeen].filter(Boolean).sort()[0] || '';
  out.stagnationDays = Math.max(Number(a.stagnationDays) || 0, Number(b.stagnationDays) || 0);
  out.stagnationWeeks = Math.max(Number(a.stagnationWeeks) || 0, Number(b.stagnationWeeks) || 0);
  out.sheets = Array.from(new Set([].concat(a.sheets || [a.sheet], b.sheets || [b.sheet]).filter(Boolean)));
  out.source = Array.from(new Set([].concat(String(a.source || '').split(/[、,，;；]/), String(b.source || '').split(/[、,，;；]/)).map(s => s.trim()).filter(Boolean))).join('、');
  return out;
}

function canonicalCustomer(name, cfg) {
  const merge = cfg.customerMerge || {};
  return merge[name] || name;
}

async function main() {
  const cfg = readJson(CFG_FP);
  if (!cfg || !cfg.node) fail('unconfigured', '未配置 tools/customer_ledger.json（复制 .example 并填入客户台账表格节点）');
  if (!/^https?:\/\//.test(String(cfg.node))) fail('bad_config', 'tools/customer_ledger.json 的 node 不是合法链接');

  const listed = await sheetList(cfg.node);
  if (!listed.ok) fail('dws_failed', '读取工作表列表失败：' + listed.note);

  const byName = {};
  listed.sheets.forEach(s => { byName[s.name] = s; });
  const teamSheet = cfg.teamSheet || listed.sheets[0] && listed.sheets[0].name;
  const summarySheet = cfg.summarySheet || '团队汇总';
  const peopleCfg = Array.isArray(cfg.people) ? cfg.people : [];
  const cfgBySheet = {};
  peopleCfg.forEach(p => { if (p.sheet) cfgBySheet[p.sheet] = p; });

  /* 待读分表：团队台账 + 所有非汇总分表（配置未列出的分表也读，责任人取表名） */
  const targets = [];
  const seen = new Set();
  if (teamSheet && byName[teamSheet]) { targets.push({ sheet: byName[teamSheet], role: 'team' }); seen.add(teamSheet); }
  listed.sheets.forEach(s => {
    if (s.name === teamSheet || s.name === summarySheet || seen.has(s.name)) return;
    targets.push({ sheet: s, role: 'person' });
    seen.add(s.name);
  });

  const items = new Map();
  const failures = [];
  let hasMore = false;
  const sheetStats = [];
  for (const t of targets) {
    const r = await sheetRows(cfg.node, t.sheet);
    if (!r.ok) { failures.push({ sheet: t.sheet.name, note: r.note }); continue; }
    hasMore = hasMore || !!r.hasMore;
    const header = headerIndex(r.rows[0]);
    let n = 0;
    r.rows.slice(1).forEach((row, i) => {
      const it = rowToItem(row, header, t.sheet.name, i);
      if (!it) return;
      it.customer = canonicalCustomer(it.customer, cfg);
      if (!it.owner && t.role === 'person' && cfgBySheet[t.sheet.name]) it.owner = cfgBySheet[t.sheet.name].name || t.sheet.name;
      const prev = items.get(it.id);
      items.set(it.id, prev ? mergeItem(prev, it) : Object.assign({ sheets: [it.sheet] }, it));
      n += 1;
    });
    sheetStats.push({ sheet: t.sheet.name, role: t.role, rows: n });
  }

  const all = Array.from(items.values());
  /* 同一客户多人跟进：给每条事项挂 crossOwners，供页面/研判识别协同关系 */
  const ownersByCust = {};
  all.forEach(it => {
    if (!it.owner) return;
    (ownersByCust[it.customer] = ownersByCust[it.customer] || new Set()).add(it.owner);
  });
  all.forEach(it => {
    const set = ownersByCust[it.customer] || new Set();
    it.crossOwners = Array.from(set).filter(o => o !== it.owner).join(',');
  });

  /* 人员名单：配置优先；配置未列的 owner 与分表名也补进来，保证不漏人 */
  const people = [];
  const pseen = new Set();
  peopleCfg.forEach(p => {
    const name = String(p.name || p.sheet || '').trim();
    if (!name || pseen.has(name)) return;
    pseen.add(name);
    people.push({ name: name, empId: String(p.empId || ''), sheet: p.sheet || '', role: p.role || '', isLead: !!p.isLead, scope: p.scope || '' });
  });
  all.forEach(it => {
    const name = it.owner;
    if (!name || pseen.has(name)) return;
    pseen.add(name);
    people.push({ name: name, empId: String(it.ownerEmpId || ''), sheet: it.sheet || '', role: '', isLead: false, scope: '' });
  });
  sheetStats.forEach(s => {
    if (s.role !== 'person' || pseen.has(s.sheet)) return;
    pseen.add(s.sheet);
    people.push({ name: s.sheet, empId: '', sheet: s.sheet, role: '', isLead: false, scope: '' });
  });
  people.forEach(p => {
    if (p.empId) return;
    const hit = all.find(it => it.owner === p.name && it.ownerEmpId);
    if (hit) p.empId = String(hit.ownerEmpId);
  });
  people.forEach(p => {
    const mine = all.filter(it => it.owner === p.name);
    p.items = p.scope === 'team' ? all.length : mine.length;
    p.customers = Array.from(new Set((p.scope === 'team' ? all : mine).map(it => it.customer))).length;
  });

  /* 客户名单：配置里的别名 / 群匹配键 + 台账实际出现的客户 */
  const custCfg = cfg.customers || {};
  const custMap = {};
  Object.keys(custCfg).forEach(name => {
    const c = custCfg[name] || {};
    custMap[name] = { name: name, aliases: Array.from(new Set([name].concat(c.aliases || []))), groupKeys: Array.from(new Set(c.groupKeys || [name])) };
  });
  all.forEach(it => {
    if (custMap[it.customer]) return;
    custMap[it.customer] = { name: it.customer, aliases: [it.customer], groupKeys: [it.customer] };
  });
  const customers = Object.keys(custMap).map(name => {
    const c = custMap[name];
    const mine = all.filter(it => it.customer === name);
    return Object.assign({}, c, {
      items: mine.length,
      owners: Array.from(new Set(mine.map(it => it.owner).filter(Boolean)))
    });
  }).sort((a, b) => b.items - a.items);

  const status = failures.length ? 'degraded' : 'ok';
  const ledger = {
    fetchedAt: nowStamp(),
    status: status,
    note: failures.length ? '部分分表读取失败：' + failures.map(f => f.sheet).join('、') : '',
    title: cfg.title || '客户台账',
    source: '钉钉电子表格 · ' + (cfg.title || '客户台账') + '（' + targets.length + ' 张分表）',
    node: cfg.node,
    sheetStats: sheetStats,
    failures: failures,
    truncated: hasMore,
    items: all,
    people: people,
    customers: customers,
    stats: {
      items: all.length,
      people: people.length,
      customers: customers.length,
      sheets: sheetStats.length,
      unassigned: all.filter(it => !it.owner).length
    }
  };

  atomicWrite(path.join(DATA, 'customer_ledger.json'), JSON.stringify(ledger, null, 1));
  atomicWrite(path.join(DATA, 'customer_ledger.js'),
    '// Open Workbench · 客户台账快照（npm run refresh --only ledger 生成；含客户与经营信息，不入仓库）\n'
    + 'window.__CUSTOMER_LEDGER__=' + JSON.stringify(ledger) + ';\n'
    + 'window.__CUSTOMER_LEDGER_FETCHED_AT__=' + JSON.stringify(ledger.fetchedAt) + ';\n');

  process.stdout.write(JSON.stringify({
    ok: true, status: status, items: ledger.stats.items, people: ledger.stats.people,
    customers: ledger.stats.customers, sheets: ledger.stats.sheets,
    unassigned: ledger.stats.unassigned, failures: failures.length,
    note: ledger.note
  }) + '\n');
}

main().catch(e => fail('exception', String((e && e.message) || e)));
