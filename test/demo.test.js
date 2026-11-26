'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const demo = require('../scripts/demo');
const snapshots = require('../scripts/lib/demo-snapshot');

const ROOT = path.join(__dirname, '..');

function dataState() {
  return fs.readdirSync(path.join(ROOT, 'data')).map(function (f) {
    const st = fs.statSync(path.join(ROOT, 'data', f));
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
  assert.doesNotMatch(m.get('cases.js'), /alibaba-inc\.com/);
});

test('demo server serves pages and snapshots without touching data/', async function () {
  const before = dataState();
  const server = demo.createServer();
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
  assert.strictEqual(dataState(), before, 'demo server must not write data/');
});
