'use strict';
const { execFile } = require('child_process');
const config = require('../config');

/* CLI 常在 JSON 前打印告警行（如 dws 的 ⚠），从首个 { 或 [ 起解析 */
function parseJson(text) {
  const s = String(text || '');
  const i = s.search(/[{[]/);
  if (i < 0) return null;
  try { return JSON.parse(s.slice(i)); } catch (e) { return null; }
}

function run(bin, args, opt) {
  const o = opt || {};
  return new Promise(resolve => {
    const child = execFile(bin, args, {
      timeout: o.timeout || 30000, cwd: o.cwd, env: o.env || config.childEnv(), maxBuffer: 16 * 1024 * 1024
    }, (err, stdout, stderr) => {
      const data = parseJson(stdout) || parseJson(stderr);
      /* CLI 失败时真因在 error envelope 的 message：新版打 stdout，shim 旧版打 stderr 且 stdout 为空。
       * 两路都试；stderr 兜底行跳过纯括号行（JSON 收尾的 } 不是人话），别把排查引向错误方向 */
      const one = v => String(v || '').trim().split('\n')[0];
      const cliMsg = one(data && data.error && data.error.message) || one(data && (data.errorMsg || data.errMsg));
      const errLine = String(stderr || '').trim().split('\n')
        .map(x => x.trim()).filter(x => x && !/^[}\])],?$/.test(x)).pop()
        || (err && err.message) || '';
      if (err && !data) {
        const msg = err.killed ? '执行超时' : (errLine || '执行失败');
        return resolve({ ok: false, note: msg.slice(0, 300) });
      }
      if (!data) return resolve({ ok: false, note: 'JSON 解析失败' });
      const failed = !!err || data.ok === false || data.success === false;
      resolve({ ok: !failed, data, note: failed ? (cliMsg || errLine).slice(0, 300) : '' });
    });
    /* 长文本（提示词等）经 stdin 传入：argv 对同机任意进程的 ps 可见 */
    if (o.stdin != null) {
      child.stdin.on('error', () => { /* 子进程不读 stdin 时 EPIPE，不影响结果 */ });
      child.stdin.end(String(o.stdin));
    }
  });
}

function bin(name) {
  const c = config.load();
  const v = name === 'dws' ? c.bins.dws : name;
  const r = config.resolveBin(v);
  return r.exists ? r.resolved : null;
}

function trunc(s, n) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

/* 关键词片段：取首个命中词附近的上下文 */
function snippetOf(text, terms, len) {
  const s = String(text || '').replace(/\s+/g, ' ');
  const L = len || 180;
  const low = s.toLowerCase();
  let at = -1;
  for (const t of terms) { const i = low.indexOf(t); if (i >= 0 && (at < 0 || i < at)) at = i; }
  if (at < 0) return trunc(s, L);
  const start = Math.max(0, at - Math.floor(L / 3));
  return (start > 0 ? '…' : '') + trunc(s.slice(start), L);
}

function terms(q) {
  return Array.from(new Set(String(q || '').toLowerCase().split(/\s+/).filter(Boolean))).slice(0, 8);
}

module.exports = { parseJson, run, bin, trunc, snippetOf, terms };
