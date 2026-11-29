'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const demo = require('../../scripts/demo');
const snapshots = require('../../scripts/lib/demo-snapshot');
const { hasInternalDomain } = require('../helpers/_internal_domains');

const ROOT = path.join(__dirname, '..', '..');

function dataState(dir) {
  return fs.readdirSync(dir).map(function (f) {
    const st = fs.statSync(path.join(dir, f));
    return f + ':' + st.size + ':' + st.mtimeMs;
  }).join('|');
}

test('demo snapshot is synthetic and covers the 5-minute path', function () {
  const m = snapshots.build();
  ['_site.js', 'health.js', 'campaign.js', 'aitable_daily.js', 'todo.js', 'okr.js', 'team.js', 'cases.js', 'casehub.js', 'ppl.js'].forEach(function (f) {
    assert.ok(m.has(f), 'missing demo snapshot: ' + f);
  });
  assert.match(m.get('_site.js'), /"demo":true/);
  assert.match(m.get('casehub.js'), /__CASEHUB__/);
  assert.equal(hasInternalDomain(m.get('cases.js')), false, '示例快照不应含内网域名');
});

test('demo server serves pages and snapshots without touching data/', async function () {
  /* 独立临时根：不受本机常驻桥刷新 data/ 的干扰，写入判定才可信 */
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-demo-root-'));
  fs.mkdirSync(path.join(tmp, 'pages'));
  fs.mkdirSync(path.join(tmp, 'data'));
  fs.copyFileSync(path.join(ROOT, 'pages', 'index.html'), path.join(tmp, 'pages', 'index.html'));
  fs.writeFileSync(path.join(tmp, 'data', 'demo-only.js.example'), 'window.__X__ = 1;\n');
  const dataDir = path.join(tmp, 'data');
  const before = dataState(dataDir);
  const server = demo.createServer({ root: tmp });
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const page = await fetch(base + '/pages/index.html');
    assert.strictEqual(page.status, 200);
    assert.match(await page.text(), /驾驶舱/);

    const site = await fetch(base + '/data/_site.js');
    assert.strictEqual(site.status, 200);
    assert.match(site.headers.get('content-type'), /javascript/);
    assert.match(await site.text(), /"demo":true/);

    const todo = await fetch(base + '/data/todo.js');
    assert.match(await todo.text(), /__TODO__/);

    const example = await fetch(base + '/data/demo-only.js');
    assert.strictEqual(example.status, 200);
    assert.match(await example.text(), /__X__ = 1/, '未覆盖的数据集回落 data/*.example');

    const missing = await fetch(base + '/data/not-provided.js');
    assert.strictEqual(missing.status, 200);
    assert.match(missing.headers.get('content-type'), /javascript/);
    assert.match(await missing.text(), /未提供该数据集快照/);

    const bridge = await fetch(base + '/bridge/health');
    assert.strictEqual(bridge.status, 404);
    assert.strictEqual((await bridge.json()).demo, true);

    const post = await fetch(base + '/data/todo.js', { method: 'POST' });
    assert.strictEqual(post.status, 405);

    const redirect = await fetch(base + '/todo.html', { redirect: 'manual' });
    assert.strictEqual(redirect.status, 302);
    assert.strictEqual(redirect.headers.get('location'), '/pages/todo.html');
  } finally {
    await new Promise(function (resolve) { server.close(resolve); });
  }
  assert.strictEqual(dataState(dataDir), before, 'demo server must not write data/');
  fs.rmSync(tmp, { recursive: true, force: true });
});
