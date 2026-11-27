'use strict';
/*
 * Open Workbench · 数字分身检索目录（本机只读快照）
 *
 * 只做「按已授权目录项取数」，不复制正文进快照、不进库：
 *   case    data/cases.json | data/cases.js（window.__CASES__）
 *   fact    data/ontology.json | data/ontology.js（window.__ONTOLOGY__）及客户档案快照
 *   kb      知识库按空间/目录检索需要索引，P0 未建索引时返回空（明确「不知道」，不编造）
 *   group   当前线程消息只在内存流转，不落目录
 *   persona 人格口径走 system prompt，不作为检索条目
 * 目录不可用只降级为空结果，不抛错；调用方据此转人工。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function readSnap(root, base, globalName) {
  const dir = path.join(root, 'data');
  const jf = path.join(dir, base + '.json');
  try {
    if (fs.existsSync(jf)) return JSON.parse(fs.readFileSync(jf, 'utf8'));
  } catch (e) { /* 损坏的快照当不可用 */ }
  const jsf = path.join(dir, base + '.js');
  try {
    if (!fs.existsSync(jsf)) return null;
    const sandbox = { window: {} };
    vm.runInNewContext(fs.readFileSync(jsf, 'utf8'), sandbox, { timeout: 1000, filename: jsf });
    return sandbox.window[globalName] || null;
  } catch (e) { return null; }
}

function terms(q) {
  const s = String(q || '').toLowerCase();
  const out = new Set();
  (s.match(/[a-z0-9][a-z0-9_.-]{1,30}/g) || []).forEach(t => out.add(t));
  (s.match(/[\u4e00-\u9fa5]{2,8}/g) || []).forEach(t => {
    out.add(t);
    if (t.length > 4) for (let i = 0; i + 2 <= t.length; i++) out.add(t.slice(i, i + 2));
  });
  return Array.from(out).slice(0, 24);
}
function scoreOf(text, ts) {
  const s = String(text || '').toLowerCase();
  let n = 0;
  for (const t of ts) if (t && s.indexOf(t) >= 0) n++;
  return n;
}
function clip(s, n) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
}
function inScope(item, scope, entry) {
  const d = item.scope || {};
  const sel = scope || {};
  for (const k of Object.keys(sel)) {
    const vals = Array.isArray(sel[k]) ? sel[k] : [];
    if (!vals.length) continue;
    if (k === 'customers' && entry.cust && vals.indexOf(entry.cust) < 0) return false;
    if (k === 'types' && entry.type && vals.indexOf(entry.type) < 0) return false;
    if (k === 'keys' && entry.key && vals.indexOf(entry.key) < 0) return false;
  }
  /* 声明范围本身也约束：目录项未声明 customers/keys 时不额外限制 */
  if (d.customers && d.customers.length && entry.cust && d.customers.indexOf(entry.cust) < 0) return false;
  if (d.types && d.types.length && entry.type && d.types.indexOf(entry.type) < 0) return false;
  return true;
}

function caseEntries(snap, item, scope) {
  const list = (snap && Array.isArray(snap.cases)) ? snap.cases : [];
  const ref = String((item && item.ref) || '');
  const mt = /^case:type:(.+)$/.exec(ref);
  const mid = /^case:(?!type:|all$|\*$)(.+)$/.exec(ref);
  return list.filter(function (c) {
    if (mt && String(c.type || '') !== mt[1]) return false;
    if (mid) {
      const id = String(c.id || c.key || '');
      if (id !== mid[1]) return false;
    }
    return inScope(item, scope, { cust: c.cust || '', type: c.type || '', key: c.key || '' });
  }).map(c => ({
    ref: 'case:' + (c.id || c.key || ''),
    title: c.title || c.key || '案例',
    text: [c.title, c.desc, c.type, c.cust].filter(Boolean).join(' · '),
    cust: c.cust || '',
    sensitivity: 'L1',
    publicScope: (c.links || []).some(l => l && l.scope === '对外')
  }));
}
/* 本体快照有两代形状：ontology_effective 的 objects 映射，和旧版的 customers/persons/… 数组 */
function ontologyObjects(snap) {
  if (!snap) return [];
  if (snap.objects && typeof snap.objects === 'object') {
    return Object.keys(snap.objects).map(k => snap.objects[k]).filter(x => x && typeof x === 'object');
  }
  const out = [];
  [['customer', snap.customers], ['person', snap.persons], ['group', snap.groups],
    ['project', snap.projects], ['opportunity', snap.opportunities], ['task', snap.tasks],
    ['fact', snap.facts]].forEach(function (pair) {
    (Array.isArray(pair[1]) ? pair[1] : []).forEach(x => { if (x && typeof x === 'object') out.push(Object.assign({ type: pair[0] }, x)); });
  });
  return out;
}
function factEntries(snap, item) {
  if (!snap) return [];
  const ref = String((item && item.ref) || '');
  const m = /^fact:([a-z_]+):(.+)$/.exec(ref);
  const type = m ? m[1] : '';
  const id = m ? m[2] : '';
  return ontologyObjects(snap).filter(function (o) {
    if (type && type !== '*' && String(o.type || '') !== type) return false;
    if (id && id !== '*' && String(o.id || '') !== id) return false;
    return true;
  }).map(function (o) {
    const name = o.name || o.title || o.cust || o.key || o.id || '';
    const text = [name, o.desc, o.note, o.status, o.type, o.job, o.dept].filter(Boolean).join(' · ');
    return { ref: 'fact:' + (o.type || 'fact') + ':' + (o.id || name), title: name, text: text, sensitivity: 'L2' };
  });
}

function create(opts) {
  const o = opts || {};
  const root = o.root || path.join(__dirname, '..', '..', '..');
  let cache = null;
  let cacheAt = 0;
  function loads() {
    if (cache && Date.now() - cacheAt < 30000) return cache;
    cache = {
      cases: readSnap(root, 'cases', '__CASES__'),
      ontology: readSnap(root, 'ontology_effective', '__ONTOLOGY_EFFECTIVE__') || readSnap(root, 'ontology', '__ONTOLOGY__')
    };
    cacheAt = Date.now();
    return cache;
  }
  function entriesFor(item, scope) {
    if (!item) return [];
    if (item.kind === 'case') return caseEntries(loads().cases, item, scope);
    if (item.kind === 'fact') return factEntries(loads().ontology, item);
    return [];
  }
  /* 挂载预览：条目数、字符量（按声明的 scope 统计） */
  function measure(mounts) {
    let count = 0, chars = 0;
    for (const m of mounts) {
      const list = entriesFor(m.item, m.scope);
      if (!list.length) {
        count += 1; /* 未建索引的来源按 1 个条目计，字符量用声明值（0 表示未知） */
        chars += Number((m.item && m.item.charCount) || 0);
        continue;
      }
      count += list.length;
      chars += list.reduce((n, e) => n + String(e.text || '').length, 0);
    }
    return { itemCount: count, charCount: chars };
  }
  /* 检索：只对已授权条目取数，返回带引用的命中 */
  function search(mounts, query, limit) {
    const ts = terms(query);
    const hits = [];
    for (const m of mounts) {
      for (const e of entriesFor(m.item, m.scope)) {
        const score = scoreOf(e.title + ' ' + e.text, ts);
        if (score <= 0) continue;
        hits.push({
          itemId: m.itemId, ref: e.ref, title: clip(e.title, 120), snippet: clip(e.text, 240),
          sensitivity: e.sensitivity || (m.item && m.item.sensitivity) || 'L1', score: score
        });
      }
    }
    hits.sort((a, b) => b.score - a.score || String(a.ref).localeCompare(String(b.ref)));
    return hits.slice(0, Math.max(1, Math.min(20, Number(limit) || 6)));
  }
  return { entriesFor, measure, search, loads };
}

module.exports = { create, terms, inScope, readSnap };
