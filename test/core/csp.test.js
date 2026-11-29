'use strict';
/* CSP 红线：所有静态壳都必须带同一份收紧策略，且不出现外链脚本 / 样式。
 * 允许 'unsafe-inline' 是因为页面用内联快照与内联事件；真正要挡住的是
 * 远程脚本、object 插件、外链 base 与表单外发。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');

function pageFiles() {
  const out = fs.readdirSync(path.join(root, 'pages')).filter(f => f.endsWith('.html')).map(f => 'pages/' + f);
  const pdir = path.join(root, 'plugins');
  let packs = [];
  try { packs = fs.readdirSync(pdir); } catch (e) { /* 仓库可无插件包目录 */ }
  for (const d of packs) {
    const dir = path.join(pdir, d, 'pages');
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) if (f.endsWith('.html')) out.push('plugins/' + d + '/pages/' + f);
  }
  return out.sort();
}

const FILES = pageFiles();
const NEEDLES = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  'http://127.0.0.1:*',
  'ws://127.0.0.1:*'
];

test('every page ships one tightened CSP meta before any script', () => {
  assert.ok(FILES.length >= 19, '页面数量异常：' + FILES.length);
  for (const rel of FILES) {
    const s = fs.readFileSync(path.join(root, rel), 'utf8');
    const metas = [...s.matchAll(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/g)];
    assert.equal(metas.length, 1, rel + ' 应恰有一份 CSP meta');
    const policy = metas[0][1];
    for (const n of NEEDLES) assert.ok(policy.includes(n), rel + ' 的 CSP 缺 ' + n);
    assert.ok(!policy.includes('unsafe-eval'), rel + ' 不允许 unsafe-eval');
    assert.ok(!/script-src[^;]*\bhttps:/.test(policy), rel + ' 不允许远程脚本源');
    const at = s.indexOf('http-equiv="Content-Security-Policy"');
    const firstScript = s.search(/<script\b/i);
    if (firstScript >= 0) assert.ok(at < firstScript, rel + ' 的 CSP meta 必须在首个 script 之前');
  }
});

test('no external script or stylesheet tags (zero-dependency shell)', () => {
  for (const rel of FILES) {
    const s = fs.readFileSync(path.join(root, rel), 'utf8');
    const scripts = [...s.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map(m => m[1]);
    for (const src of scripts) {
      assert.ok(!/^(https?:)?\/\//i.test(src), rel + ' 引用了外链脚本：' + src);
    }
    const links = [...s.matchAll(/<link\b[^>]*\bhref="([^"]+)"[^>]*>/g)];
    for (const l of links) {
      const tag = l[0];
      if (!/rel="stylesheet"/i.test(tag)) continue;
      assert.ok(!/^(https?:)?\/\//i.test(l[1]), rel + ' 引用了外链样式：' + l[1]);
    }
  }
});
