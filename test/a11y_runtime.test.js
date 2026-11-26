'use strict';
/* 运行时无障碍冒烟的零成本部分：规则表、浏览器发现、参数解析、页面清单。
 * 真正的浏览器扫描在 scripts/a11y.js 里手工运行，测试不拉起 Chrome。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const root = path.join(__dirname, '..');
const rt = require('../scripts/lib/a11y_runtime');
const cli = require('../scripts/a11y');

test('AUDIT 覆盖确定性问题规则', () => {
  for (const rule of ['html-lang', 'document-title', 'page-h1', 'duplicate-id', 'img-alt', 'iframe-title', 'control-name', 'link-name', 'link-rel', 'field-label']) {
    assert.ok(rt.AUDIT.includes("'" + rule + "'"), '缺少规则：' + rule);
  }
  assert.match(rt.AUDIT, /aria-label/);
  assert.match(rt.AUDIT, /noopener/);
});

test('浏览器发现：OW_CHROME 优先，不存在时返回空', () => {
  const old = process.env.OW_CHROME;
  try {
    process.env.OW_CHROME = '/definitely/not/a/browser';
    assert.deepEqual(rt.candidates(), ['/definitely/not/a/browser']);
    assert.equal(rt.findBrowser(), '');
    process.env.OW_CHROME = process.execPath;
    assert.equal(rt.findBrowser(), process.execPath);
  } finally {
    if (old === undefined) delete process.env.OW_CHROME; else process.env.OW_CHROME = old;
  }
});

test('参数解析：url / all / json / timeout 与非法输入', () => {
  const o = cli.parseArgs(['--url', 'a.html', '--url', 'b.html', '--all', '--json', '--timeout', '3000']);
  assert.deepEqual(o.urls, ['a.html', 'b.html']);
  assert.equal(o.all, true);
  assert.equal(o.json, true);
  assert.equal(o.timeout, 3000);
  assert.throws(() => cli.parseArgs(['--timeout', '10']), /≥1000/);
  assert.throws(() => cli.parseArgs(['--nope']), /未知参数/);
});

test('页面清单包含静态壳与插件页，且都是 file URL', () => {
  const pages = cli.allPages();
  assert.ok(pages.length >= 30, '页面数量异常：' + pages.length);
  assert.ok(pages.includes('file://' + path.join(root, 'pages', 'index.html')));
  assert.ok(pages.includes('file://' + path.join(root, 'plugins', 'ipd', 'pages', 'ipd.html')));
  for (const p of pages) assert.match(p, /^file:\/\/.*\.html$/);
});
