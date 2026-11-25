#!/usr/bin/env node
'use strict';
/* AI×IPD 认知库 · 校验与物化
 *
 * 源：tools/ipd.json（人工维护：脉络 / 全链路 / 六阶段 / 词典 / 案例 / 适用性 / AI 切入 / 来源索引）
 * 产物：data/ipd.json + data/ipd.js（window.__IPD__，页面只读）
 *
 * 用法：npm run ipd            校验并重写产物
 *       node tools/fetch/ipd_build.js --check   只校验，不写文件
 *
 * 不自建采集：ATA / 云知道 / 外部来源先调研，人工整理进源文件；云知道暂未接入（可信设备二次认证）。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC = path.join(ROOT, 'tools', 'ipd.json');
const OUT_JSON = path.join(ROOT, 'data', 'ipd.json');
const OUT_JS = path.join(ROOT, 'data', 'ipd.js');

const ID_RE = /^[a-z]-[a-z0-9][a-z0-9-]{1,40}$/;
const DATE_RE = /^\d{4}(-\d{2}(-\d{2})?)?$/;
const ACCESS = ['intranet', 'public'];
const WHERES = ['ata', 'web'];

function readJson(fp) { return JSON.parse(fs.readFileSync(fp, 'utf8')); }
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
  if (!doc.brief || !isStr(doc.brief.one) || !Array.isArray(doc.brief.why)) errs.push('brief（one / why）缺失');
  const tx = doc.taxonomy || {};
  const tags = new Set((tx.termTags || []).map(x => x.id));
  const accs = new Set((tx.access || []).map(x => x.id));
  const wheres = new Set((tx.wheres || []).map(x => x.id));
  if (!tags.size) errs.push('taxonomy.termTags 为空');
  if (!accs.size) errs.push('taxonomy.access 为空');
  if (!wheres.size) errs.push('taxonomy.wheres 为空');

  const sources = Array.isArray(doc.sources) ? doc.sources : [];
  if (sources.length < 5) errs.push('sources 少于 5 条（认知库必须可追溯）');
  const srcIds = new Set();
  sources.forEach((s, i) => {
    const at = 'sources[' + i + ']' + (s && s.id ? ' ' + s.id : '');
    if (!s || typeof s !== 'object') { errs.push(at + ' 不是对象'); return; }
    if (!ID_RE.test(String(s.id || ''))) errs.push(at + ' id 不合法');
    if (srcIds.has(s.id)) errs.push(at + ' id 重复');
    srcIds.add(s.id);
    ['title', 'where', 'url', 'access'].forEach(k => { if (!isStr(s[k])) errs.push(at + ' 缺 ' + k); });
    if (s.where && !wheres.has(s.where)) errs.push(at + ' where 不在 taxonomy.wheres');
    if (s.access && !accs.has(s.access)) errs.push(at + ' access 不在 taxonomy.access');
    if (s.url && !safeUrl(s.url)) errs.push(at + ' url 不安全');
    if (s.date && !DATE_RE.test(s.date)) errs.push(at + ' date 格式应为 YYYY[-MM[-DD]]');
  });
  const checkSrcRefs = (arr, label) => {
    (arr || []).forEach(x => {
      const id = typeof x === 'string' ? x : x.id;
      if (!srcIds.has(id)) errs.push(label + ' 引用了不存在的来源：' + id);
    });
  };

  (doc.timeline || []).forEach((x, i) => {
    if (!x || !isStr(x.year) || !isStr(x.event)) errs.push('timeline[' + i + '] 缺 year / event');
    if (x.year && !/^\d{4}$/.test(x.year)) errs.push('timeline[' + i + '] year 应为 4 位年份');
    checkSrcRefs(x.src, 'timeline[' + i + ']');
  });
  (doc.chain || []).forEach((x, i) => {
    ['id', 't', 'en', 'd'].forEach(k => { if (!isStr(x[k])) errs.push('chain[' + i + '] 缺 ' + k); });
    checkSrcRefs(x.src, 'chain[' + i + ']');
  });
  (doc.phases || []).forEach((x, i) => {
    ['id', 't', 'goal', 'ai'].forEach(k => { if (!isStr(x[k])) errs.push('phases[' + i + '] 缺 ' + k); });
    if (!Array.isArray(x.acts)) errs.push('phases[' + i + '] 缺 acts');
    if (!x.dcp || !isStr(x.dcp.t)) errs.push('phases[' + i + '] 缺 dcp.t');
  });
  if ((doc.phases || []).length !== 6) warn.push('phases 应为 IPD 六阶段（当前 ' + (doc.phases || []).length + '）');
  (doc.trTable || []).forEach((x, i) => { if (!isStr(x.id) || !isStr(x.t)) errs.push('trTable[' + i + '] 缺 id / t'); });
  (doc.org || []).forEach((x, i) => {
    ['id', 't', 'en', 'd', 'layer'].forEach(k => { if (!isStr(x[k])) errs.push('org[' + i + '] 缺 ' + k); });
  });
  (doc.review || []).forEach((x, i) => {
    ['id', 't', 'who', 'd'].forEach(k => { if (!isStr(x[k])) errs.push('review[' + i + '] 缺 ' + k); });
    checkSrcRefs(x.src, 'review[' + i + ']');
  });
  const tagOf = {};
  (doc.terms || []).forEach((x, i) => {
    const at = 'terms[' + i + ']' + (x && x.id ? ' ' + x.id : '');
    ['id', 'term', 'd', 'tag'].forEach(k => { if (!isStr(x[k])) errs.push(at + ' 缺 ' + k); });
    if (x.tag && !tags.has(x.tag)) errs.push(at + ' tag 不在 taxonomy.termTags');
    tagOf[x.id] = x;
  });
  (doc.cases || []).forEach((x, i) => {
    const at = 'cases[' + i + ']' + (x && x.id ? ' ' + x.id : '');
    ['id', 'co', 'title', 'd', 'scope'].forEach(k => { if (!isStr(x[k])) errs.push(at + ' 缺 ' + k); });
    if (!Array.isArray(x.facts) || !x.facts.length) errs.push(at + ' facts 为空（案例必须带可追溯事实）');
    if (x.scope && !accs.has(x.scope)) errs.push(at + ' scope 不在 taxonomy.access');
    (x.links || []).forEach((l, j) => {
      if (!isStr(l.label) || !safeUrl(l.url)) errs.push(at + ' links[' + j + '] 缺 label 或 url 不安全');
    });
  });
  (doc.fit || []).forEach((x, i) => {
    if (!isStr(x.t) || !isStr(x.d) || ['pro', 'con'].indexOf(x.kind) < 0) errs.push('fit[' + i + '] 缺 t / d 或 kind 非 pro|con');
    checkSrcRefs(x.src, 'fit[' + i + ']');
  });
  (doc.aiMap || []).forEach((x, i) => {
    if (!isStr(x.t) || !Array.isArray(x.points) || !x.points.length) errs.push('aiMap[' + i + '] 缺 t 或 points 为空');
    checkSrcRefs(x.src, 'aiMap[' + i + ']');
  });

  const unknownInText = [];
  const scanRefs = (obj, label) => {
    const s = typeof obj === 'string' ? obj : JSON.stringify(obj || '');
    for (const m of s.matchAll(/s-[a-z0-9-]{2,40}/g)) {
      if (!srcIds.has(m[0]) && unknownInText.indexOf(label + ' ' + m[0]) < 0) unknownInText.push(label + ' ' + m[0]);
    }
  };
  (doc.cases || []).forEach(c => scanRefs(c.facts, 'cases ' + c.id));
  (doc.phases || []).forEach(p => scanRefs(p.ai, 'phases ' + p.id));
  scanRefs(doc.note, 'note');
  if (unknownInText.length) errs.push('正文引用了不存在的来源 id：' + unknownInText.join('，'));

  return { errs, warn };
}

function main() {
  const checkOnly = process.argv.indexOf('--check') >= 0;
  const doc = readJson(SRC);
  const { errs, warn } = validate(doc);
  if (errs.length) {
    console.error('校验未通过，不写产物：\n  - ' + errs.join('\n  - '));
    process.exit(1);
  }
  warn.forEach(w => console.warn('⚠ ' + w));
  const stats = {
    sources: doc.sources.length,
    byWhere: {}, byAccess: {},
    terms: doc.terms.length, phases: doc.phases.length, cases: doc.cases.length,
    timeline: doc.timeline.length, aiSections: doc.aiMap.length
  };
  doc.sources.forEach(s => {
    stats.byWhere[s.where] = (stats.byWhere[s.where] || 0) + 1;
    stats.byAccess[s.access] = (stats.byAccess[s.access] || 0) + 1;
  });
  const out = {
    builtAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
    status: 'ok',
    note: doc.note || '',
    stats: stats,
    taxonomy: doc.taxonomy || { termTags: [], access: [], wheres: [] },
    brief: doc.brief,
    timeline: doc.timeline,
    chain: doc.chain,
    phases: doc.phases,
    trTable: doc.trTable || [],
    org: doc.org,
    review: doc.review,
    terms: doc.terms,
    cases: doc.cases,
    fit: doc.fit,
    aiMap: doc.aiMap,
    sources: doc.sources
  };
  if (checkOnly) {
    console.log(JSON.stringify({ ok: true, check: true, stats: stats }));
    return;
  }
  fs.writeFileSync(OUT_JSON, JSON.stringify(out, null, 2), 'utf8');
  fs.writeFileSync(OUT_JS, 'window.__IPD__ = ' + JSON.stringify(out) + ';', 'utf8');
  console.log(JSON.stringify({ ok: true, status: 'ok', terms: stats.terms, sources: stats.sources, cases: stats.cases, phases: stats.phases }));
}

if (require.main === module) main();

/* 测试可 require：导出校验器与物化主流程 */
module.exports = { validate: validate, main: main };
