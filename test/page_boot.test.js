'use strict';

/* 页面骨架契约：壳层（侧栏 / 顶栏 / ⌘K / 登录门禁）只由 core.js 的 S.boot 渲染。
 * 页面脚本自起 DOMContentLoaded 会绕开 boot，跳转后成「没有菜单栏」的孤页
 * （reply-workflow 曾因此与整站脱节）；独立长页（personal-agent / showcase）不挂工作台壳，不在此列。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const pagesDir = path.join(root, 'pages');

function pageScripts(html) {
  return Array.from(html.matchAll(/\.\.\/(assets\/pages\/[\w.-]+\.js)/g)).map(m => m[1]);
}

test('页面骨架接线：每个页面至少一个脚本走 S.boot', () => {
  const missing = [];
  for (const f of fs.readdirSync(pagesDir).filter(x => x.endsWith('.html'))) {
    const scripts = pageScripts(fs.readFileSync(path.join(pagesDir, f), 'utf8'));
    if (!scripts.length) continue; /* 独立长页无工作台壳 */
    const booted = scripts.some(function (s) {
      const p = path.join(root, s);
      return fs.existsSync(p) && fs.readFileSync(p, 'utf8').includes('S.boot(');
    });
    if (!booted) missing.push(f + ' → ' + scripts.join(', '));
  }
  assert.deepEqual(missing, [], '以下页面未接 S.boot，跳转后无侧栏/顶栏：' + missing.join(' | '));
});

test('页面脚本不得自起 DOMContentLoaded 而绕开 S.boot', () => {
  const bad = [];
  for (const f of fs.readdirSync(path.join(root, 'assets', 'pages'))) {
    if (!f.endsWith('.js')) continue;
    const src = fs.readFileSync(path.join(root, 'assets', 'pages', f), 'utf8');
    if (!src.includes('S.boot(')) continue; /* 模块型脚本（guide / kb-settings）由宿主页启动 */
    if (/document\.addEventListener\('DOMContentLoaded',\s*init\)/.test(src)) bad.push(f);
  }
  assert.deepEqual(bad, [], '已接 S.boot 的页面不应再自行监听 DOMContentLoaded 起页：' + bad.join(', '));
});
