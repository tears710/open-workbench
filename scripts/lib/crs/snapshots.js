'use strict';
/*
 * Open Workbench · CRS 报备编排用的本机快照读取（零依赖）
 *
 * 只读 data/ 下的前端快照（window.__X__ = …）：ppl / cust_profiles / crs_reports / dingtalk-todos / ops。
 * 读法优先 JSON.parse 赋值体，失败再退回 vm 沙箱求值（部分快照是多行 JS 对象字面量）。
 * 这些快照是本站自己生成的，不接受外部输入；沙箱只注入 window，不给 require/process。
 */
const fs = require('fs');
const path = require('path');

function readWindow(root, rel, name) {
  let text;
  try { text = fs.readFileSync(path.join(root || '', rel), 'utf8'); } catch (e) { return null; }
  const key = 'window.' + name;
  const at = text.indexOf(key);
  if (at < 0) return null;
  const eq = text.indexOf('=', at + key.length);
  if (eq < 0) return null;
  let body = text.slice(eq + 1).trim().replace(/;\s*$/, '');
  try { return JSON.parse(body); } catch (e) { /* 多行/带注释：走 vm */ }
  try {
    const vm = require('vm');
    const sandbox = { window: {} };
    vm.runInNewContext(text, sandbox, { timeout: 2000 });
    return sandbox.window && sandbox.window[name] != null ? sandbox.window[name] : null;
  } catch (e) { return null; }
}

function profiles(root) { return readWindow(root, path.join('data', 'cust_profiles.js'), '__CUST_PROFILES__') || {}; }
function ppl(root) { return readWindow(root, path.join('data', 'ppl.js'), '__PPL__') || { rows: [] }; }
function crs(root) { return readWindow(root, path.join('data', 'crs_reports.js'), '__CRS_REPORTS__') || { plans: [] }; }
function todos(root) { return readWindow(root, path.join('data', 'dingtalk-todos.js'), '__DINGTALK_TODOS__') || { candidates: [] }; }
function ops(root) { return readWindow(root, path.join('data', 'ops.js'), '__OPS__') || { groups: [] }; }

/* 客户短名 ↔ 工商全称：画像键是短名，值里的 pool 是全称（与前端 core.js 的 CUST_SHORT 同口径） */
function shortMap(prof) {
  const m = {};
  Object.keys(prof || {}).forEach(function (k) {
    m[k] = k;
    const pool = (prof[k] || {}).pool;
    if (pool) m[pool] = k;
  });
  return m;
}
function shortOf(prof, name) {
  const s = String(name || '').trim();
  if (!s) return '';
  const m = shortMap(prof);
  const bare = s.replace(/网络技术有限公司|股份有限公司|集团有限公司|有限公司/g, '');
  if (m[s]) return m[s];
  if (m[bare]) return m[bare];
  /* 用户手输常带「科技/信息」等尾巴：取被输入包含的最长短名（如「领鲸科技」→ 领鲸） */
  let hit = '';
  Object.keys(prof || {}).forEach(function (k) {
    if (k.length > hit.length && s.indexOf(k) >= 0) hit = k;
  });
  return hit || s;
}

module.exports = { readWindow, profiles, ppl, crs, todos, ops, shortMap, shortOf };
