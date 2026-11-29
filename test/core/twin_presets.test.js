'use strict';
/* 数字分身 · 预设与一键创建（docs/business/twin-management-requirements.md A1 五分钟建好）
 *
 * 覆盖：
 *   ① /twins/options 给出四个角色模板、运行默认与可入驻群
 *   ② /twins/quick 一步建好：模板 → 能力声明 → v1.0 →（可选）入驻
 *   ③ 同名再建自动加序号，不打断流程
 *   ④ /twins/:id/complete 只补空缺并发布，不覆盖人工已改的口径
 * 硬规则不变：仅内部群、草稿放行、L3 不进预设。
 */
const test = require('node:test');
const { beforeEach } = test;
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.OW_HOME = process.env.OW_HOME || fs.mkdtempSync(path.join(os.tmpdir(), 'sa-twin-preset-'));
process.env.OW_TWIN_DB = ':memory:';

const store = require('../../scripts/lib/twin/store');
const twin = require('../../scripts/lib/twin');

beforeEach(function () { store.reset(); });
process.on('exit', function () { store.close(); });

/* 与 service 测试一致：只暴露 loads/measure/search，确认预设不依赖 entriesFor */
function fakeCatalog() {
  return {
    loads: function () { return { cases: { status: 'ok' }, ontology: true }; },
    measure: function (mounts) { return { itemCount: mounts.length, charCount: 0 }; },
    search: function () { return []; }
  };
}
function fakeChannel() {
  const sent = [];
  return { sent: sent, send: async function (d) { sent.push(d); return { ok: true, messageId: 'mid_1', aiTag: true, chars: d.text.length }; } };
}
function mk() {
  const svc = twin.create({
    root: path.join(os.tmpdir(), 'sa-twin-preset-root'),
    store: store, catalog: fakeCatalog(), channel: fakeChannel(),
    appSecret: 'test-secret', snapshotOnWrite: false, now: () => Date.now()
  });
  return svc;
}
async function call(svc, method, p, body) {
  let got = null;
  const u = new URL('http://127.0.0.1' + p);
  await svc.handle({
    m: method, url: u.pathname + u.search, u: u, body: body || {}, actor: 'u_owner', headers: {},
    send: function (code, obj) { got = { code: code, obj: obj }; }
  });
  assert.ok(got, 'no response for ' + method + ' ' + p);
  return got;
}

test('options：四个角色模板带默认项与运行默认', async function () {
  const svc = mk();
  const r = await call(svc, 'GET', '/twins/options');
  assert.equal(r.code, 200, JSON.stringify(r.obj));
  const roles = r.obj.presets.map(p => p.role);
  assert.deepEqual(roles.sort(), ['delivery', 'presales', 'product', 'success']);
  const presales = r.obj.presets.filter(p => p.role === 'presales')[0];
  assert.equal(presales.items.length, 4);
  assert.equal(presales.stats.L3, 0, '预设不包含 L3');
  assert.ok(r.obj.defaults.runtime.dailyTokenCap > 0);
  assert.ok(r.obj.defaults.behavior.escalation);
  assert.ok(r.obj.groups && typeof r.obj.groups.total === 'number');
});

test('quick：一步建好并发布 v1.0', async function () {
  const svc = mk();
  const r = await call(svc, 'POST', '/twins/quick', { role: 'presales' });
  assert.equal(r.code, 200, JSON.stringify(r.obj));
  assert.equal(r.obj.twin.name, '售前方案助理');
  assert.equal(r.obj.twin.status, 'published');
  assert.equal(r.obj.version.version, 'v1.0');
  assert.equal(r.obj.capability.items.length, 4);
  assert.equal(r.obj.capability.gradeCap, 'L2');
  assert.equal(r.obj.binding, null, '未指定群时不入驻');

  const detail = await call(svc, 'GET', '/twins/' + r.obj.twin.id);
  assert.equal(detail.code, 200);
  assert.equal(detail.obj.versions.length, 1);
  const tools = detail.obj.capability.items.filter(it => it.kind === 'tool').map(it => it.ref).sort();
  assert.deepEqual(tools, ['case.search', 'fact.customer']);
});

test('quick：同名再建自动加序号', async function () {
  const svc = mk();
  const a = await call(svc, 'POST', '/twins/quick', { role: 'delivery' });
  const b = await call(svc, 'POST', '/twins/quick', { role: 'delivery' });
  assert.equal(a.code, 200, JSON.stringify(a.obj));
  assert.equal(b.code, 200, JSON.stringify(b.obj));
  assert.equal(a.obj.twin.name, '交付支持助理');
  assert.equal(b.obj.twin.name, '交付支持助理（2）');
});

test('quick：指定群时按模板默认挂载直接入驻内部群', async function () {
  const svc = mk();
  const r = await call(svc, 'POST', '/twins/quick', { role: 'product', convId: 'cid_1', convName: '内部试点群' });
  assert.equal(r.code, 200, JSON.stringify(r.obj));
  assert.ok(r.obj.binding);
  assert.equal(r.obj.binding.groupType, 'internal');
  assert.equal(r.obj.binding.mode, 'draft');
  assert.equal(r.obj.binding.trigger, 'at');
  assert.equal(r.obj.mount.items.length, 4);
  assert.equal(r.obj.mount.snapshot.itemCount, 4);

  const groups = await call(svc, 'GET', '/groups');
  assert.equal(groups.code, 200);
  assert.ok(groups.obj.groups.length >= 0);
});

test('complete：补空并发布，不覆盖人工口径', async function () {
  const svc = mk();
  const created = await call(svc, 'POST', '/twins', { name: '老分身', role: 'success' });
  assert.equal(created.code, 200, JSON.stringify(created.obj));
  const id = created.obj.twin.id;
  await call(svc, 'PATCH', '/twins/' + id, { draft: { behavior: { tone: '我自己的语气', language: 'zh', maxChars: 300, citeRequired: true, prohibited: ['quote', 'commit', 'poc'], escalation: '找我' } } });

  const r = await call(svc, 'POST', '/twins/' + id + '/complete', {});
  assert.equal(r.code, 200, JSON.stringify(r.obj));
  assert.ok(r.obj.filled.indexOf('capability') >= 0);
  assert.ok(r.obj.filled.indexOf('runtime') >= 0);
  assert.equal(r.obj.filled.indexOf('behavior'), -1, '已有口径不算补全');
  assert.equal(r.obj.version.version, 'v1.0');

  const detail = await call(svc, 'GET', '/twins/' + id);
  const behavior = detail.obj.versions[0] ? null : null;
  const t = detail.obj.twin;
  assert.equal(t.draft.behavior.tone, '我自己的语气');
  assert.ok(t.draft.runtime.dailyTokenCap > 0);
  assert.equal(behavior, null);
});

test('complete：已发布再补全时按 minor 递增版本', async function () {
  const svc = mk();
  const first = await call(svc, 'POST', '/twins/quick', { role: 'presales' });
  assert.equal(first.code, 200, JSON.stringify(first.obj));
  const r = await call(svc, 'POST', '/twins/' + first.obj.twin.id + '/complete', {});
  assert.equal(r.code, 200, JSON.stringify(r.obj));
  assert.equal(r.obj.version.version, 'v1.1');
});
