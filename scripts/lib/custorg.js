'use strict';
/*
 * Open Workbench · 客户组织架构台账（data/cust_org.json，2026-10-19 新增）
 *
 * 用途：AI 待回复上下文（reply/enrich.js）与后续客户 360 的人物侧补全——客户公司里谁在什么部门、
 * 什么职位。数据不在任何现有快照里（画像快照的 org 字段只是工商注册信息），由用户在设置页
 * 粘贴 JSON/CSV 文本导入（2026-10-19 用户拍板的导入方式）。
 *
 * 口径：
 *   · 落盘 data/cust_org.json（/data/* 已全局 gitignore，0600 原子写）；.example 模板入库；
 *     进 userspace SNAPSHOT_FILES（切账号归档 / 分发包同步）。
 *   · 导入是**按客户键合并**：本次导入里出现的客户整体替换，未出现的保留——增量导入不误伤已有台账；
 *     清空走 POST /custorg/clear。
 *   · 客户键（custKey）与候选清单/画像快照同源：客户短名（如「中国示例客户甲」）。enrich 按 custKeys 匹配。
 *   · 解析只收字符串字段并截断，行数/客户数设上限——这是上下文素材，不是通讯录系统。
 */
const fs = require('fs');
const path = require('path');

const config = require('./config');

const DEF = Object.freeze({
  maxCustomers: 80,
  maxRowsPerCustomer: 60,
  maxTextChars: 200000
});
const LIMITS = Object.freeze({
  customer: 40, dept: 40, name: 40, title: 40, contact: 60
});

function file(root) { return path.join(root || config.ROOT, 'data', 'cust_org.json'); }

function clampStr(v, n) {
  const t = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, n) : '';
}
function rowOf(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const r = {
    dept: clampStr(raw.dept, LIMITS.dept),
    name: clampStr(raw.name, LIMITS.name),
    title: clampStr(raw.title, LIMITS.title),
    contact: clampStr(raw.contact, LIMITS.contact)
  };
  return (r.dept || r.name || r.title) ? r : null;
}

/* ---------------- 导入文本解析（JSON 或 CSV/TSV） ----------------
 * JSON 形态（三选一）：
 *   { "customers": { "客户键": { "name"?:…, "items":[{dept,name,title,contact}] } } }
 *   { "客户键": [ {dept,name,title,contact} ] }
 *   [ { "customer":"客户键", "dept":…, "name":…, "title":…, "contact":… } ]
 * CSV/TSV：首行表头须含「客户」列（客户,部门,姓名,职位,联系方式），逗号或制表符分隔；
 *          单元格支持成对双引号包裹。 */
function parseImport(text, opts) {
  const o = Object.assign({}, DEF, opts || {});
  const t = String(text == null ? '' : text).trim();
  if (!t) return { ok: false, note: '导入内容为空' };
  if (t.length > o.maxTextChars) return { ok: false, note: '导入内容超过 ' + o.maxTextChars + ' 字符' };
  if (t[0] === '{' || t[0] === '[') return parseJson(t, o);
  return parseCsv(t, o);
}

function put(map, key, row, o) {
  const k = clampStr(key, LIMITS.customer);
  if (!k) return 0;
  const r = rowOf(row);
  if (!r) return 0;
  if (!map[k]) map[k] = { name: '', items: [] };
  if (map[k].items.length >= o.maxRowsPerCustomer) return 0;
  map[k].items.push(r);
  return 1;
}
function finish(map, o) {
  const keys = Object.keys(map);
  if (!keys.length) return { ok: false, note: '没有解析出任何有效行（需含客户键与部门/姓名/职位至少一项）' };
  for (const k of keys) if (map[k].items.length > o.maxRowsPerCustomer) map[k].items.length = o.maxRowsPerCustomer;
  const kept = keys.slice(0, o.maxCustomers);
  const customers = {};
  for (const k of kept) customers[k] = map[k];
  return { ok: true, customers: customers, n: kept.reduce((s, k) => s + map[k].items.length, 0), convs: kept.length };
}
function parseJson(t, o) {
  let doc;
  try { doc = JSON.parse(t); } catch (e) { return { ok: false, note: 'JSON 解析失败：' + String(e.message || e).slice(0, 80) }; }
  const map = {};
  let n = 0;
  const walkItems = (key, items) => { for (const it of (Array.isArray(items) ? items : [])) n += put(map, key, it, o); };
  if (Array.isArray(doc)) {
    for (const it of doc) {
      if (it && typeof it === 'object') n += put(map, it.customer || it.custKey || it.name, it, o);
    }
  } else if (doc && typeof doc === 'object') {
    const src = doc.customers && typeof doc.customers === 'object' ? doc.customers : doc;
    for (const [k, v] of Object.entries(src)) {
      if (Array.isArray(v)) walkItems(k, v);
      else if (v && typeof v === 'object') { if (v.name) map[clampStr(k, LIMITS.customer)] = { name: clampStr(v.name, LIMITS.customer), items: map[k] ? map[k].items : [] }; walkItems(k, v.items); }
    }
  }
  const r = finish(map, o);
  return r;
}
function splitCsvLine(line, sep) {
  const out = [];
  let cur = '', inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') inQ = false;
      else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === sep) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out.map(s => s.trim());
}
function parseCsv(t, o) {
  const lines = t.split(/\r?\n/).filter(l => l.trim());
  if (lines.length < 2) return { ok: false, note: 'CSV 至少要有表头行和一行数据' };
  const sep = (lines[0].indexOf('\t') >= 0 && lines[0].indexOf(',') < 0) ? '\t' : ',';
  const head = splitCsvLine(lines[0], sep).map(h => h.replace(/^["']|["']$/g, ''));
  const idx = name => head.findIndex(h => h.indexOf(name) >= 0);
  const iCust = idx('客户'), iDept = idx('部门'), iName = idx('姓名'), iTitle = idx('职位'), iContact = idx('联系');
  if (iCust < 0) return { ok: false, note: '表头缺少「客户」列（表头：' + head.join('/') + '）' };
  const map = {};
  let n = 0;
  for (const line of lines.slice(1)) {
    const c = splitCsvLine(line, sep);
    n += put(map, c[iCust], { dept: iDept >= 0 ? c[iDept] : '', name: iName >= 0 ? c[iName] : '', title: iTitle >= 0 ? c[iTitle] : '', contact: iContact >= 0 ? c[iContact] : '' }, o);
  }
  return finish(map, o);
}

/* ---------------- 读写 ---------------- */
function load(root) {
  const doc = config.readJson(file(root));
  return doc && typeof doc.customers === 'object' ? doc : { version: 1, updatedAt: '', customers: {} };
}
function save(root, parsed) {
  const cur = load(root);
  const customers = Object.assign({}, cur.customers, parsed.customers);
  const doc = { version: 1, updatedAt: new Date().toISOString(), customers: customers };
  const fp = file(root);
  fs.mkdirSync(path.dirname(fp), { recursive: true, mode: 0o700 });
  const tmp = fp + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 1), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, fp);
  try { fs.chmodSync(fp, 0o600); } catch (e) { /* 已 0600 */ }
  return doc;
}
function clear(root, keys) {
  const cur = load(root);
  const doc = { version: 1, updatedAt: new Date().toISOString(), customers: {} };
  const drop = new Set((keys || []).map(k => clampStr(k, LIMITS.customer)).filter(Boolean));
  /* drop 为空 = 全清；给了键就只删指定的 */
  for (const [k, v] of Object.entries(cur.customers)) if (drop.size && !drop.has(k)) doc.customers[k] = v;
  const fp = file(root);
  fs.mkdirSync(path.dirname(fp), { recursive: true, mode: 0o700 });
  const tmp = fp + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 1), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, fp);
  return doc;
}
/* 页面视图：行数统计 + 每客户前几行（组织架构含真人姓名，属个人数据，只经回环桥出） */
function view(root) {
  const doc = load(root);
  const customers = Object.entries(doc.customers).map(([k, v]) => ({
    key: k, name: v.name || '', rows: (v.items || []).length,
    items: (v.items || []).slice(0, 8)
  }));
  return { ok: true, updatedAt: doc.updatedAt, customers: customers, total: customers.reduce((s, c) => s + c.rows, 0) };
}

module.exports = { parseImport, load, save, clear, view, file, DEF, LIMITS };
