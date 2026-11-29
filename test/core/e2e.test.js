'use strict';
/* E2E 选页与证据的纯逻辑：改动映射、参数校验、截图命名、画廊转义。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const rt = require('../../scripts/lib/e2e_runtime');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-e2e-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (rel, body) => {
    const f = path.join(root, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, body);
  };
  write('assets/components/core.js', '// core');
  write('assets/css/app.css', '/* css */');
  write('assets/models/cockpit.js', '// model');
  write('pages/index.html', '<script src="../assets/components/core.js"></script><link href="../assets/css/app.css"><script src="../assets/models/cockpit.js"></script>');
  write('pages/todo.html', '<script src="../assets/components/core.js"></script>');
  write('plugins/demo/pages/demo.html', '<script src="../../../assets/components/core.js"></script>');
  return { root, write };
}

test('listPages：pages 与 plugins 页面都纳入', (t) => {
  const { root } = fixture(t);
  assert.deepEqual(rt.listPages(root), ['pages/index.html', 'pages/todo.html', 'plugins/demo/pages/demo.html']);
});

test('selectPagesFromChanges：共享资产命中所有引用页，模型只命中引用页', (t) => {
  const { root } = fixture(t);
  assert.deepEqual(rt.selectPagesFromChanges(root, ['assets/components/core.js']).pages,
    ['pages/index.html', 'pages/todo.html', 'plugins/demo/pages/demo.html']);
  assert.deepEqual(rt.selectPagesFromChanges(root, ['assets/models/cockpit.js']).pages, ['pages/index.html']);
  assert.deepEqual(rt.selectPagesFromChanges(root, ['pages/todo.html']).pages, ['pages/todo.html']);
});

test('selectPagesFromChanges：非端侧改动不要求 E2E，未映射的端侧改动需人工判定', (t) => {
  const { root } = fixture(t);
  const doc = rt.selectPagesFromChanges(root, ['README.md']);
  assert.deepEqual(doc.pages, []);
  assert.equal(doc.needsReview, false);

  const loose = rt.selectPagesFromChanges(root, ['assets/models/orphan.js']);
  assert.deepEqual(loose.pages, []);
  assert.equal(loose.needsReview, true);
  assert.match(loose.notes.join('\n'), /未被任何页面直接引用/);

  const gone = rt.selectPagesFromChanges(root, ['pages/gone.html']);
  assert.deepEqual(gone.pages, []);
  assert.match(gone.notes.join('\n'), /页面已删除/);
});

test('pageRefs：解析相对路径并忽略外链、查询串与锚点', (t) => {
  const { root, write } = fixture(t);
  write('pages/refs.html', '<script src="../assets/x.js?v=1"></script><a href="https://example.com/x">外链</a><a href="#top">锚</a><img src="../assets/i.png" onerror="x"/>');
  const refs = rt.pageRefs(root, 'pages/refs.html');
  assert.equal(refs.has('assets/x.js'), true);
  assert.equal(refs.has('assets/i.png'), true);
  assert.equal(refs.has('https://example.com/x'), false);
});

test('parseArgs：默认值、重复 --page、非法参数', () => {
  const o = rt.parseArgs(['--page', 'pages/a.html', '--page', 'pages/b.html', '--changed', 'origin/master', '--json']);
  assert.deepEqual(o.pages, ['pages/a.html', 'pages/b.html']);
  assert.equal(o.changed, 'origin/master');
  assert.equal(o.json, true);
  assert.equal(o.shots, 'base');
  assert.equal(o.timeout, 8000);
  assert.equal(o.file, false);
  assert.equal(rt.parseArgs(['--file']).file, true);
  assert.throws(() => rt.parseArgs(['--page']), /需要页面路径/);
  assert.throws(() => rt.parseArgs(['--shots', 'huge']), /base 或 all/);
  assert.throws(() => rt.parseArgs(['--timeout', '500']), /≥1000ms/);
  assert.throws(() => rt.parseArgs(['--nope']), /未知参数/);
});

test('evidenceName / pageUrl / findBrowser', () => {
  assert.equal(rt.evidenceName('pages/index.html', '1440x900'), 'pages-index-1440x900.png');
  assert.equal(rt.evidenceName('plugins/demo/pages/demo.html', '900x800'), 'plugins-demo-pages-demo-900x800.png');
  assert.match(rt.pageUrl('/repo', 'pages/index.html', ''), /^file:\/\/.*pages\/index\.html$/);
  assert.equal(rt.pageUrl('/repo', 'pages/index.html', 'http://127.0.0.1:8899/'), 'http://127.0.0.1:8899/pages/index.html');
  assert.equal(rt.pageUrl('/repo', 'plugins/demo/pages/demo.html', 'http://127.0.0.1:8899'), 'http://127.0.0.1:8899/demo.html');
  assert.match(rt.pageUrl('/repo', 'plugins/demo/pages/demo.html', 'file://'), /^file:\/\/.*plugins\/demo\/pages\/demo\.html$/);
  assert.equal(rt.findBrowser('/custom/chrome'), '/custom/chrome');
});

test('galleryHtml：失败项与截图都转义呈现', () => {
  const html = rt.galleryHtml([{
    page: 'pages/<x>.html', url: 'file:///a?b=1&c=2', failures: ['console.error：<bad>'],
    screenshots: [{ label: '1440x900', file: 'pages-x-1440x900.png' }]
  }]);
  assert.match(html, /FAIL/);
  assert.match(html, /&lt;bad&gt;/);
  assert.match(html, /pages-x-1440x900\.png/);
  assert.ok(!html.includes('<bad>'));
});
