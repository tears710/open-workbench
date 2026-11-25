'use strict';
/*
 * Open Workbench · MCP 服务审计日志（JSONL 追加 + 轮转）
 *
 * 落 OW_HOME/mcp-audit/current.jsonl（仓库外，避开 .gitignore / userspace 切换 / no_personal 三重纠缠）。
 * 每行一条 JSON：{at, k(keyId), n(name), m(JSON-RPC method), t(tool), ok, http, ms}——不含任何 key 材料。
 * 401 失败尝试也记（k=null）。超过 2MB 轮转 current.jsonl.1 … .5，旧的挤掉。
 */
const fs = require('fs');
const path = require('path');
const config = require('../config');

const MAX_BYTES = 2 * 1024 * 1024;
const KEEP = 5;

function create(opts) {
  const dir = (opts && opts.dir) || path.join(config.paths().home, 'mcp-audit');
  const cur = () => path.join(dir, 'current.jsonl');

  function append(rec) {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      rotate();
      const line = JSON.stringify(Object.assign({ at: new Date().toISOString() }, rec)) + '\n';
      fs.appendFileSync(cur(), line);
    } catch (e) { /* 审计失败不阻断请求 */ }
  }
  function rotate() {
    let st;
    try { st = fs.statSync(cur()); } catch (e) { return; }
    if (st.size < MAX_BYTES) return;
    for (let i = KEEP - 1; i >= 1; i--) {
      try { fs.renameSync(cur() + '.' + i, cur() + '.' + (i + 1)); } catch (e) { /* 不存在 */ }
    }
    try { fs.renameSync(cur(), cur() + '.1'); } catch (e) { /* 忽略 */ }
  }
  function recent(o) {
    const q = o || {};
    const limit = Math.min(Math.max(Number(q.limit) || 200, 1), 1000);
    let text = '';
    try { text = fs.readFileSync(cur(), 'utf8'); } catch (e) { return []; }
    const rows = text.split('\n').filter(Boolean).map(ln => {
      try { return JSON.parse(ln); } catch (e) { return null; }
    }).filter(Boolean);
    const hit = q.keyId != null ? rows.filter(r => r.k === Number(q.keyId)) : rows;
    return hit.slice(-limit);
  }
  return { append, recent, file: cur };
}

module.exports = { create };
