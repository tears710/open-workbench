#!/usr/bin/env node
/* 内部案例索引 · 校验与物化
 *
 * 源：tools/case-index.json（人工维护，只存摘要 / 事实 / 口径 / 索引地址）
 * 产物：data/case-index.json + data/case-index.js（window.__CASE_INDEX__，页面只读）
 *
 * 用法：npm run case-index           校验并重写产物
 *       node tools/fetch/case_index_build.js --check   只校验，不写文件
 *
 * 不自建采集：外部来源（ATA / Wiki / 官网 / 千问办公）先进候选队列，人工确认后补到源文件。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC = path.join(ROOT, 'tools', 'case-index.json');
const OUT_JSON = path.join(ROOT, 'data', 'case-index.json');
const OUT_JS = path.join(ROOT, 'data', 'case-index.js');
const ID_RE = /^ix-[a-z0-9][a-z0-9-]{2,60}$/;
const DATE_RE = /^\d{4}-\d{2}(-\d{2})?$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function readJson(fp) {
  return JSON.parse(fs.readFileSync(fp, 'utf8'));
}

function isStr(v) { return typeof v === 'string' && v.trim() !== ''; }
function safeUrl(u) {
  const s = String(u || '').trim();
  if (!s) return false;
  if (/^https?:\/\//i.test(s)) return true;
  if (/^(\/|\.{1,2}\/|#)/.test(s)) return true;
  if (/^[a-z][a-z0-9+.\-]*:/i.test(s)) return false;
  return true;
}

function validate(doc) {
  const errs = [];
  const warn = [];
  if (!doc || typeof doc !== 'object') return { errs: ['根节点必须是对象'], warn };
  const tx = doc.taxonomy || {};
  const libs = new Set((tx.sourceLibs || []).map(x => x.id));
  const srcs = new Set((tx.sources || []).map(x => x.id));
  const pubs = new Set((tx.publicity || []).map(x => x.id));
  const accs = new Set((tx.access || []).map(x => x.id));
  if (!libs.size) errs.push('taxonomy.sourceLibs 为空');
  if (!pubs.size) errs.push('taxonomy.publicity 为空');
  if (!accs.size) errs.push('taxonomy.access 为空');
  const items = Array.isArray(doc.items) ? doc.items : [];
  if (!items.length) errs.push('items 为空');
  const seen = new Set();
  items.forEach((it, i) => {
    const at = 'items[' + i + ']' + (it && it.id ? ' ' + it.id : '');
    if (!it || typeof it !== 'object') { errs.push(at + ' 不是对象'); return; }
    if (!ID_RE.test(String(it.id || ''))) errs.push(at + ' id 不合法（ix- 前缀 + 小写字母数字连字符）');
    if (seen.has(it.id)) errs.push(at + ' id 重复');
    seen.add(it.id);
    ['title', 'industry', 'value', 'form', 'date'].forEach(k => { if (!isStr(it[k])) errs.push(at + ' 缺 ' + k); });
    if (it.subject != null && typeof it.subject !== 'string') errs.push(at + ' subject 必须是字符串（可空）');
    if (!libs.has(it.sourceLib)) errs.push(at + ' sourceLib 不在 taxonomy 内：' + it.sourceLib);
    if (it.source != null && srcs.size && !srcs.has(it.source)) errs.push(at + ' source 不在 taxonomy.sources 内：' + it.source);
    if (it.publishedAt != null && !DAY_RE.test(String(it.publishedAt))) errs.push(at + ' publishedAt 需为 YYYY-MM-DD');
    if (it.author != null && typeof it.author !== 'string') errs.push(at + ' author 必须是字符串');
    if (it.metrics != null) {
      if (typeof it.metrics !== 'object' || Array.isArray(it.metrics)) errs.push(at + ' metrics 必须是对象');
      else Object.keys(it.metrics).forEach(k => {
        if (typeof it.metrics[k] !== 'number' || !isFinite(it.metrics[k])) errs.push(at + ' metrics.' + k + ' 必须是数字');
      });
    }
    if (!pubs.has(it.publicity)) errs.push(at + ' publicity 必须是 A / B / C');
    if (!DATE_RE.test(String(it.date || ''))) errs.push(at + ' date 需为 YYYY-MM 或 YYYY-MM-DD');
    ['products', 'scenes', 'tags'].forEach(k => {
      if (it[k] != null && (!Array.isArray(it[k]) || it[k].some(x => !isStr(x)))) errs.push(at + ' ' + k + ' 必须是字符串数组');
    });
    if (!(it.products || []).length) errs.push(at + ' products 不能为空');
    if (!(it.scenes || []).length) errs.push(at + ' scenes 不能为空');
    const facts = Array.isArray(it.facts) ? it.facts : [];
    if (!facts.length) errs.push(at + ' facts 不能为空（至少 1 条可引用事实）');
    facts.forEach((f, fi) => {
      if (!f || !isStr(f.text)) errs.push(at + ' facts[' + fi + '] 缺 text');
      if (!f || !isStr(f.basis)) errs.push(at + ' facts[' + fi + '] 缺 basis（口径）');
      if (f && f.asOf != null && !DATE_RE.test(String(f.asOf))) errs.push(at + ' facts[' + fi + '] asOf 需为 YYYY-MM 或 YYYY-MM-DD');
    });
    const links = Array.isArray(it.links) ? it.links : [];
    if (!links.length) errs.push(at + ' links 不能为空（至少 1 个索引地址）');
    links.forEach((l, li) => {
      if (!l || !isStr(l.label)) errs.push(at + ' links[' + li + '] 缺 label');
      if (!l || !isStr(l.url)) errs.push(at + ' links[' + li + '] 缺 url');
      else if (!safeUrl(l.url)) errs.push(at + ' links[' + li + '] url 协议不安全：' + l.url);
      if (!l || !isStr(l.system)) errs.push(at + ' links[' + li + '] 缺 system');
      if (!l || !accs.has(l.access)) errs.push(at + ' links[' + li + '] access 不在 taxonomy 内：' + (l && l.access));
    });
    if (it.date && DAY_RE.test(it.date) === false) warn.push(at + ' date 只有年月，卡片按该月展示');
    const pub = it.publicity;
    if (pub === 'C' && links.some(l => l.access === 'public')) {
      warn.push(at + ' 标 C（仅内部）但含公开链接，请确认是否降级');
    }
  });
  return { errs, warn };
}

function countBy(list, key) {
  const out = {};
  list.forEach(x => { const v = x[key]; out[v] = (out[v] || 0) + 1; });
  return out;
}

function tally(list, pick) {
  const m = new Map();
  list.forEach(it => (pick(it) || []).forEach(v => m.set(v, (m.get(v) || 0) + 1)));
  return Array.from(m.entries()).sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]), 'zh'))
    .map(([t, n]) => ({ t, n }));
}

function build(doc) {
  const items = doc.items;
  const tx = doc.taxonomy || {};
  const libT = {};
  (tx.sourceLibs || []).forEach(x => { libT[x.id] = x.t; });
  const srcT = {};
  (tx.sources || []).forEach(x => { srcT[x.id] = x.t; });
  const byLibRaw = countBy(items, 'sourceLib');
  const byLib = {};
  Object.keys(byLibRaw).forEach(k => { byLib[k] = byLibRaw[k]; });
  const days = items.map(x => String(x.date || '').slice(0, 10)).filter(Boolean).sort();
  const recent30 = items.filter(x => {
    const t = Date.parse(String(x.date || '').slice(0, 10));
    return isFinite(t) && (Date.now() - t) <= 30 * 86400000;
  }).length;
  const customers = new Set(items.map(x => x.subject).filter(Boolean));
  return {
    builtAt: new Date().toISOString(),
    status: 'ok',
    note: doc.note || '',
    updatedAt: doc.updatedAt || '',
    total: items.length,
    stats: {
      total: items.length,
      bySourceLib: byLib,
      sourceLibLabels: libT,
      bySource: countBy(items.filter(x => x.source), 'source'),
      sourceLabels: srcT,
      byPublicity: countBy(items, 'publicity'),
      byAccess: (() => {
        const out = {};
        items.forEach(it => (it.links || []).forEach(l => { out[l.access] = (out[l.access] || 0) + 1; }));
        return out;
      })(),
      industries: tally(items, x => [x.industry]),
      products: tally(items, x => x.products),
      scenes: tally(items, x => x.scenes),
      recent30,
      customers: customers.size,
      latestDate: days[days.length - 1] || '',
      oldestDate: days[0] || ''
    },
    taxonomy: tx,
    items
  };
}

function main() {
  const check = process.argv.indexOf('--check') >= 0;
  if (!fs.existsSync(SRC)) {
    console.error('缺少源文件：' + path.relative(ROOT, SRC));
    process.exit(1);
  }
  let doc;
  try {
    doc = readJson(SRC);
  } catch (e) {
    console.error('源文件不是合法 JSON：' + e.message);
    process.exit(1);
  }
  const v = validate(doc);
  v.warn.forEach(w => console.warn('warn  ' + w));
  if (v.errs.length) {
    v.errs.forEach(e => console.error('error ' + e));
    console.error('\n校验失败：' + v.errs.length + ' 个错误。未写入 data/。');
    process.exit(1);
  }
  const payload = build(doc);
  const s = payload.stats;
  console.log('校验通过：' + payload.total + ' 条'
    + (Object.keys(s.bySource).length ? ' · 来源站 ' + Object.keys(s.bySource).map(k => (s.sourceLabels[k] || k) + ' ' + s.bySource[k]).join(' / ') : '')
    + ' · 主题库 ' + Object.keys(s.bySourceLib).map(k => k + ' ' + s.bySourceLib[k]).join(' / ')
    + ' · 行业 ' + s.industries.length + ' · 产品 ' + s.products.length + ' · 场景 ' + s.scenes.length
    + ' · A/B/C ' + (s.byPublicity.A || 0) + '/' + (s.byPublicity.B || 0) + '/' + (s.byPublicity.C || 0));
  if (check) { console.log('--check：不写文件。'); return; }
  fs.mkdirSync(path.dirname(OUT_JSON), { recursive: true });
  fs.writeFileSync(OUT_JSON, JSON.stringify(payload, null, 2) + '\n');
  fs.writeFileSync(OUT_JS,
    '// 内部案例索引快照（由 tools/fetch/case_index_build.js 生成，勿手改；源 tools/case-index.json）\n'
    + 'window.__CASE_INDEX__=' + JSON.stringify(payload) + ';\n');
  console.log('已写入 ' + path.relative(ROOT, OUT_JSON) + ' + ' + path.relative(ROOT, OUT_JS));
}

module.exports = { validate, build, safeUrl };

if (require.main === module) main();
