'use strict';
/* 数字分身 · 本地桥服务契约（docs/business/twin-management-requirements.md §8.4 接口、§6 主链路）
 *
 * 覆盖：
 *   ① 五步向导落库 → 发布不可变版本 → 回滚指针
 *   ② 入驻：能力声明 ⊇ 部署授权；L3 未开启拒绝；客户群拒绝；P0 仅内部群 + 草稿放行
 *   ③ 回调 → 草稿队列 → 放行/接管/交还；同一 msgId 去重；接管期间机器人静默
 *   ④ 权限收窄：非 owner/值班人看不到配置、不能发布
 *   ⑤ 口径拦截：报价类问题不生成对外文本
 *   ⑥ 撤销挂载下一次试问即取不到（无需重新发布）
 *   ⑦ 群隔离：每个绑定只用自己的挂载检索，不跨群拼接上下文
 *   ⑧ 隐私：快照与审计不含群 ID、客户名与问答正文
 *   ⑨ QCA 连续失败 3 次自动暂停绑定
 */
const test = require('node:test');
const { beforeEach } = test;
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.OW_HOME = process.env.OW_HOME || fs.mkdtempSync(path.join(os.tmpdir(), 'sa-twin-svc-'));
process.env.OW_TWIN_DB = ':memory:';

const store = require('../../scripts/lib/twin/store');
const twin = require('../../scripts/lib/twin');
const snapshot = require('../../scripts/lib/twin/snapshot');
const channel = require('../../scripts/lib/twin/channel/dingtalk');

const SECRET = 'test-secret';
const NOW = Date.now();

const SENT = 'SENTINEL-TWIN-客户在群里问的原话：我们的架构要怎么落地';

beforeEach(function () {
  store.reset();
  channel.reset();
});

process.on('exit', function () { store.close(); });

function fakeCatalog() {
  const calls = [];
  return {
    calls: calls,
    loads: function () { return { cases: { status: 'ok' }, ontology: true }; },
    measure: function (mounts) {
      return { itemCount: mounts.length, charCount: mounts.reduce((n, m) => n + (Number(m.item.charCount) || 0), 0) };
    },
    search: function (items, query) {
      calls.push({ refs: items.map(m => m.item.ref), query: query });
      return items.map(function (m) {
        return { ref: m.item.ref, title: m.item.name || m.item.ref, snippet: '材料摘要', sensitivity: m.item.sensitivity };
      });
    }
  };
}
function fakeQca() {
  const q = {
    configured: true,
    fail: false,
    prompts: [],
    createAgent: async function () { return { id: 'agent_1' }; },
    createEnvironment: async function () { return { id: 'env_1' }; },
    createSession: async function () { return { id: 'sess_1' }; },
    ask: async function (sid, prompt) {
      q.prompts.push(prompt);
      if (q.fail) { const e = new Error('5xx'); e.code = 'qca_5xx'; throw e; }
      return { answer: '结论：按引用材料推进 [1]。', tokens: 12, toolCalls: [] };
    }
  };
  return q;
}
function fakeChannel() {
  const sent = [];
  return {
    sent: sent,
    send: async function (d) {
      sent.push(d);
      return { ok: true, messageId: 'mid_' + sent.length, delivery: 'sent', aiTag: true, chars: d.text.length };
    }
  };
}
function mk() {
  const catalog = fakeCatalog();
  const qca = fakeQca();
  const ch = fakeChannel();
  const svc = twin.create({
    root: path.join(os.tmpdir(), 'sa-twin-root'),
    store: store, catalog: catalog, qca: qca, channel: ch,
    appSecret: SECRET, snapshotOnWrite: false, now: () => NOW
  });
  return { svc: svc, catalog: catalog, qca: qca, channel: ch };
}
async function call(h, method, p, body, opts) {
  const o = opts || {};
  let got = null;
  const u = new URL('http://127.0.0.1' + p);
  const handled = await h.svc.handle({
    m: method, url: u.pathname + u.search, u: u, body: body || {},
    actor: o.actor || '', headers: o.headers || {},
    send: function (code, obj) { got = { code: code, obj: obj }; }
  });
  assert.notEqual(handled, false, 'route not matched: ' + method + ' ' + p);
  assert.ok(got, 'no response for ' + method + ' ' + p);
  return got;
}
async function callRaw(h, method, p, body, opts) {
  const o = opts || {};
  let got = null;
  const u = new URL('http://127.0.0.1' + p);
  const handled = await h.svc.handle({
    m: method, url: u.pathname + u.search, u: u, body: body || {},
    actor: o.actor || '', headers: o.headers || {},
    send: function (code, obj) { got = { code: code, obj: obj }; }
  });
  assert.notEqual(handled, false);
  assert.ok(got, 'no response for ' + method + ' ' + p);
  return got;
}
function sign(ts) {
  return crypto.createHmac('sha256', SECRET).update(ts + '\n' + SECRET).digest('base64');
}
function cbHeaders(ts) { return { 'x-dingtalk-timestamp': String(ts), 'x-dingtalk-sign': sign(ts) }; }

const BEHAVIOR = {
  tone: '专业', language: 'zh', maxChars: 300, citeRequired: true,
  prohibited: ['quote', 'commit', 'poc'], escalation: '不确定时转人工'
};
const RUNTIME = { model: 'auto', maxTurns: 6, timeoutMs: 20000, concurrency: 1, dailyTokenCap: 50000, node: 'local' };
const ITEMS = [
  { kind: 'kb', ref: 'kb:space/public', name: '公开文档', sensitivity: 'L1', charCount: 100, scope: { space: ['public'] } },
  { kind: 'case', ref: 'case:acme', name: '案例 A', sensitivity: 'L2', charCount: 50 }
];

async function setupTwin(h, opts) {
  const o = opts || {};
  const created = await call(h, 'POST', '/twins', { name: o.name || '售前方案助手', role: 'presales', ownerUid: 'u_owner', oncallUid: 'u_oncall' });
  assert.equal(created.code, 200, JSON.stringify(created.obj));
  const id = created.obj.twin.id;
  const patched = await call(h, 'PATCH', '/twins/' + id, { draft: { behavior: BEHAVIOR, runtime: RUNTIME, toolset: ['kb.search', 'case.search'] } });
  assert.equal(patched.code, 200, JSON.stringify(patched.obj));
  const cap = await call(h, 'PUT', '/twins/' + id + '/context', {
    capability: { gradeCap: o.gradeCap || 'L2', allowL3: o.allowL3 === true, items: o.items || ITEMS }
  });
  assert.equal(cap.code, 200, JSON.stringify(cap.obj));
  const pub = await call(h, 'POST', '/twins/' + id + '/publish', {});
  assert.equal(pub.code, 200, JSON.stringify(pub.obj));
  const detail = await call(h, 'GET', '/twins/' + id);
  const items = {};
  detail.obj.capability.items.forEach(function (it) { items[it.ref] = it; });
  return { id: id, version: pub.obj.version.version, capability: detail.obj.capability, items: items };
}
function selection(items, refs, mode) {
  return refs.map(function (r) { return { itemId: items[r].id, mountMode: mode || (items[r].sensitivity === 'L1' ? 'materialize' : 'live') }; });
}

test('发布与回滚：版本不可变，回滚只改指针', async function () {
  const h = mk();
  const t = await setupTwin(h);
  assert.equal(t.version, 'v1.0');

  const again = await call(h, 'POST', '/twins/' + t.id + '/publish', { version: 'v1.0' });
  assert.equal(again.code, 409);
  assert.equal(again.obj.code, 'version_exists');

  await call(h, 'PUT', '/twins/' + t.id + '/context', {
    capability: { gradeCap: 'L2', items: ITEMS.concat([{ kind: 'kb', ref: 'kb:space/team', sensitivity: 'L1', charCount: 10 }]) }
  });
  const v2 = await call(h, 'POST', '/twins/' + t.id + '/publish', {});
  assert.equal(v2.code, 200);
  assert.equal(v2.obj.version.version, 'v1.1');

  const rb = await call(h, 'POST', '/twins/' + t.id + '/rollback', { version: 'v1.0' });
  assert.equal(rb.code, 200);
  const detail = await call(h, 'GET', '/twins/' + t.id);
  assert.equal(detail.obj.twin.currentVersion, 'v1.0');
  assert.deepEqual(detail.obj.versions.map(v => v.version).sort(), ['v1.0', 'v1.1']);
});

test('入驻：内部群草稿放行、挂载收窄；L3 未开启与客户群拒绝', async function () {
  const h = mk();
  const t = await setupTwin(h);

  const b = await call(h, 'POST', '/bindings', {
    twinId: t.id, version: t.version, convId: 'cid_alpha', convName: '内部协作群',
    groupType: 'internal', mode: 'draft', trigger: 'at',
    items: selection(t.items, ['kb:space/public', 'case:acme'])
  });
  assert.equal(b.code, 200, JSON.stringify(b.obj));
  assert.equal(b.obj.mount.items.length, 2);
  assert.equal(b.obj.mount.snapshot.itemCount, 2);
  assert.equal(b.obj.mount.snapshot.sensStats.L1, 1);
  assert.equal(b.obj.mount.snapshot.sensStats.L2, 1);

  const auto = await call(h, 'POST', '/bindings', {
    twinId: t.id, version: t.version, convId: 'cid_auto', groupType: 'internal', mode: 'auto', trigger: 'at',
    items: selection(t.items, ['kb:space/public'])
  });
  assert.equal(auto.code, 400);
  assert.ok(/草稿放行/.test(auto.obj.note));

  const customer = await call(h, 'POST', '/bindings', {
    twinId: t.id, version: t.version, convId: 'cid_cust', groupType: 'customer', mode: 'draft', trigger: 'at',
    items: selection(t.items, ['kb:space/public'])
  });
  assert.equal(customer.code, 400);

  const l3h = mk();
  const t3 = await setupTwin(l3h, {
    name: '含私有层的分身', gradeCap: 'L3', allowL3: false,
    items: ITEMS.concat([{ kind: 'kb', ref: 'kb:private/okr', sensitivity: 'L3', charCount: 20 }])
  });
  const l3 = await call(l3h, 'POST', '/bindings', {
    twinId: t3.id, version: t3.version, convId: 'cid_l3', groupType: 'internal', mode: 'draft', trigger: 'at',
    items: selection(t3.items, ['kb:private/okr'])
  });
  assert.equal(l3.code, 400);
  assert.equal(l3.obj.code, 'mount_invalid');
  assert.ok(/l3_requires_owner|显式开启/.test(l3.obj.note));

  const dup = await call(h, 'POST', '/bindings', {
    twinId: t.id, version: t.version, convId: 'cid_alpha', convName: '内部协作群',
    groupType: 'internal', mode: 'draft', trigger: 'at',
    items: selection(t.items, ['kb:space/public'])
  });
  assert.equal(dup.code, 409);
  assert.equal(dup.obj.code, 'conv_already_bound');
});

test('回调 → 草稿 → 放行；去重；接管静默与交还', async function () {
  const h = mk();
  const t = await setupTwin(h);
  await call(h, 'POST', '/bindings', {
    twinId: t.id, version: t.version, convId: 'cid_alpha', convName: '内部协作群',
    groupType: 'internal', mode: 'draft', trigger: 'at',
    items: selection(t.items, ['kb:space/public', 'case:acme'])
  });

  const ts = Date.now();
  const r1 = await call(h, 'POST', '/bot/dingtalk/callback', {
    msgId: 'msg_1', conversationId: 'cid_alpha', atMe: true,
    text: { content: '@机器人 ' + SENT }
  }, { headers: cbHeaders(ts) });
  assert.equal(r1.code, 200, JSON.stringify(r1.obj));
  assert.equal(r1.obj.state, 'draft');
  assert.ok(r1.obj.qaId);

  const dup = await call(h, 'POST', '/bot/dingtalk/callback', {
    msgId: 'msg_1', conversationId: 'cid_alpha', atMe: true, text: { content: '@机器人 ' + SENT }
  }, { headers: cbHeaders(ts) });
  assert.equal(dup.obj.duplicate, true);
  assert.equal(dup.obj.qaId, r1.obj.qaId);

  const notAt = await call(h, 'POST', '/bot/dingtalk/callback', {
    msgId: 'msg_2', conversationId: 'cid_alpha', atMe: false, text: { content: '这条没有提到机器人' }
  }, { headers: cbHeaders(ts) });
  assert.equal(notAt.obj.state, 'skipped');
  assert.equal(notAt.obj.reason, 'not_triggered');

  const queued = await call(h, 'GET', '/twins/' + t.id + '/qa?limit=50');
  const draftRow = queued.obj.qa.filter(q => q.id === r1.obj.qaId)[0];
  assert.ok(draftRow.draft && draftRow.draft.memoryOnly === true);
  assert.match(draftRow.draft.text, /结论/);
  assert.ok(JSON.stringify(queued.obj).indexOf(SENT) < 0, 'qa 列表不得出现提问正文');

  const sent = await call(h, 'POST', '/qa/' + r1.obj.qaId + '/send', {});
  assert.equal(sent.code, 200, JSON.stringify(sent.obj));
  assert.equal(sent.obj.state, 'sent');
  assert.equal(h.channel.sent.length, 1);
  assert.match(h.channel.sent[0].text, /结论/);
  assert.match(h.channel.sent[0].text, /AI 助手/);

  const afterSend = await call(h, 'GET', '/twins/' + t.id + '/qa?limit=50');
  assert.equal(afterSend.obj.qa.filter(q => q.id === r1.obj.qaId)[0].draft, null, '发送后草稿正文从内存移除');

  const twice = await call(h, 'POST', '/qa/' + r1.obj.qaId + '/send', { text: '再发一次' });
  assert.equal(twice.code, 409);
  assert.equal(twice.obj.code, 'not_draft');

  const r3 = await call(h, 'POST', '/bot/dingtalk/callback', {
    msgId: 'msg_3', conversationId: 'cid_alpha', atMe: true, text: { content: '@机器人 第二个问题' }
  }, { headers: cbHeaders(ts) });
  assert.equal(r3.obj.state, 'draft');

  const take = await call(h, 'POST', '/qa/' + r3.obj.qaId + '/takeover', { reason: '知识缺失' });
  assert.equal(take.code, 200);
  assert.equal(take.obj.state, 'handoff');

  const during = await call(h, 'POST', '/bot/dingtalk/callback', {
    msgId: 'msg_4', conversationId: 'cid_alpha', atMe: true, text: { content: '@机器人 接管期间的新问题' }
  }, { headers: cbHeaders(ts) });
  assert.equal(during.obj.state, 'skipped');
  assert.equal(during.obj.reason, 'handoff_active');

  const rel = await call(h, 'POST', '/qa/' + r3.obj.qaId + '/release', {});
  assert.equal(rel.code, 200);
  assert.equal(rel.obj.state, 'handoff_released');

  const after = await call(h, 'POST', '/bot/dingtalk/callback', {
    msgId: 'msg_5', conversationId: 'cid_alpha', atMe: true, text: { content: '@机器人 交还后再问一句' }
  }, { headers: cbHeaders(ts) });
  assert.equal(after.obj.state, 'draft');

  const qa = await call(h, 'GET', '/twins/' + t.id + '/qa?limit=50');
  assert.equal(qa.code, 200);
  const raw = JSON.stringify(qa.obj);
  assert.ok(raw.indexOf(SENT) < 0, 'qa 列表不得出现正文');
  assert.ok(raw.indexOf('按材料推进即可') < 0, '问答记录不得出现草稿正文');
  assert.ok(qa.obj.qa.every(q => !('text' in q) && !('question' in q) && !('answer' in q)));
});

test('回调验签：耗时戳过期、签名错误一律拒绝；未配置密钥关闭入口', async function () {
  const h = mk();
  const t = await setupTwin(h);
  await call(h, 'POST', '/bindings', {
    twinId: t.id, version: t.version, convId: 'cid_alpha', groupType: 'internal', mode: 'draft', trigger: 'at',
    items: selection(t.items, ['kb:space/public'])
  });
  const oldTs = Date.now() - 2 * 3600 * 1000;
  const expired = await call(h, 'POST', '/bot/dingtalk/callback', {
    msgId: 'm_exp', conversationId: 'cid_alpha', atMe: true, text: { content: '@机器人 hi' }
  }, { headers: cbHeaders(oldTs) });
  assert.equal(expired.code, 401);
  assert.equal(expired.obj.code, 'expired');

  const bad = await call(h, 'POST', '/bot/dingtalk/callback', {
    msgId: 'm_bad', conversationId: 'cid_alpha', atMe: true, text: { content: '@机器人 hi' }
  }, { headers: { 'x-dingtalk-timestamp': String(Date.now()), 'x-dingtalk-sign': 'AAAA' } });
  assert.equal(bad.code, 401);
  assert.equal(bad.obj.code, 'bad_sign');

  const noSecret = twin.create({
    root: path.join(os.tmpdir(), 'sa-twin-root'), store: store, catalog: fakeCatalog(),
    qca: fakeQca(), channel: fakeChannel(), appSecret: '', snapshotOnWrite: false
  });
  const off = await callRaw({ svc: noSecret }, 'POST', '/bot/dingtalk/callback', {
    msgId: 'm_off', conversationId: 'cid_alpha', atMe: true, text: { content: '@机器人 hi' }
  }, { headers: cbHeaders(Date.now()) });
  assert.equal(off.code, 503);
  assert.equal(off.obj.code, 'not_configured');
});

test('权限：非 owner/值班人看不到配置与审计，不能发布', async function () {
  const h = mk();
  const t = await setupTwin(h);
  const denied = await call(h, 'GET', '/twins/' + t.id, {}, { actor: 'u_stranger' });
  assert.equal(denied.code, 403);
  const deniedPub = await call(h, 'POST', '/twins/' + t.id + '/publish', { version: 'v1.2' }, { actor: 'u_stranger' });
  assert.equal(deniedPub.code, 403);
  const oncall = await call(h, 'GET', '/twins/' + t.id, {}, { actor: 'u_oncall' });
  assert.equal(oncall.code, 200);
  const list = await call(h, 'GET', '/twins', {}, { actor: 'u_stranger' });
  assert.equal(list.code, 200);
  assert.equal(list.obj.twins.length, 0);
});

test('试问：口径拦截优先于检索，不产生对外文本', async function () {
  const h = mk();
  const t = await setupTwin(h);
  const r = await call(h, 'POST', '/twins/' + t.id + '/test', { question: '这套方案报价多少？' });
  assert.equal(r.code, 200);
  assert.equal(r.obj.state, 'intercepted');
  assert.equal(r.obj.handoffReason, 'policy');
  assert.equal(r.obj.answer, '');
  assert.equal(h.qca.prompts.length, 0, '口径拦截不应调用 QCA');
});

test('试问（dry-run）：无绑定也可试问；撤销挂载下一次即取不到', async function () {
  const h = mk();
  const t = await setupTwin(h);

  const dry = await call(h, 'POST', '/twins/' + t.id + '/test', { question: '产品架构该怎么落地？' });
  assert.equal(dry.code, 200, JSON.stringify(dry.obj));
  assert.equal(dry.obj.state, 'dryrun');
  assert.equal(dry.obj.citations.length, 2);
  assert.equal(h.channel.sent.length, 0, 'dry-run 不得发到群');

  const b = await call(h, 'POST', '/bindings', {
    twinId: t.id, version: t.version, convId: 'cid_alpha', groupType: 'internal', mode: 'draft', trigger: 'at',
    items: selection(t.items, ['kb:space/public', 'case:acme'])
  });
  const bid = b.obj.binding.id;
  const withB = await call(h, 'POST', '/twins/' + t.id + '/test', { bindingId: bid, question: '产品架构该怎么落地？' });
  assert.equal(withB.obj.state, 'dryrun');
  assert.equal(withB.obj.citations.length, 2);

  const rv = await call(h, 'POST', '/bindings/' + bid + '/mount/revoke', { itemIds: [t.items['kb:space/public'].id, t.items['case:acme'].id] });
  assert.equal(rv.code, 200);
  assert.equal(rv.obj.mounts.length, 0);

  const gone = await call(h, 'POST', '/twins/' + t.id + '/test', { bindingId: bid, question: '产品架构该怎么落地？' });
  assert.equal(gone.obj.state, 'unknown');
  assert.equal(gone.obj.reason, 'no_mount');
});

test('群隔离：每个绑定只检索自己的挂载子集', async function () {
  const h = mk();
  const t = await setupTwin(h);
  const a = await call(h, 'POST', '/bindings', {
    twinId: t.id, version: t.version, convId: 'cid_a', groupType: 'internal', mode: 'draft', trigger: 'at',
    items: selection(t.items, ['kb:space/public', 'case:acme'])
  });
  const b = await call(h, 'POST', '/bindings', {
    twinId: t.id, version: t.version, convId: 'cid_b', groupType: 'internal', mode: 'draft', trigger: 'at',
    items: selection(t.items, ['kb:space/public'])
  });
  assert.equal(a.code, 200);
  assert.equal(b.code, 200);

  h.catalog.calls.length = 0;
  const ra = await call(h, 'POST', '/twins/' + t.id + '/test', { bindingId: a.obj.binding.id, question: '架构问题 A' });
  const rb = await call(h, 'POST', '/twins/' + t.id + '/test', { bindingId: b.obj.binding.id, question: '架构问题 B' });
  assert.equal(ra.obj.state, 'dryrun');
  assert.equal(rb.obj.state, 'dryrun');
  const callA = h.catalog.calls.filter(c => c.query === '架构问题 A')[0];
  const callB = h.catalog.calls.filter(c => c.query === '架构问题 B')[0];
  assert.deepEqual(callA.refs.sort(), ['case:acme', 'kb:space/public']);
  assert.deepEqual(callB.refs, ['kb:space/public']);
  assert.ok(callB.refs.indexOf('case:acme') < 0, 'B 群不得看到 A 群挂载的案例');
});

test('QCA 连续失败 3 次自动暂停绑定，暂停后不再作答', async function () {
  const h = mk();
  const t = await setupTwin(h);
  const b = await call(h, 'POST', '/bindings', {
    twinId: t.id, version: t.version, convId: 'cid_alpha', groupType: 'internal', mode: 'draft', trigger: 'at',
    items: selection(t.items, ['kb:space/public'])
  });
  h.qca.fail = true;
  const ts = Date.now();
  for (let i = 1; i <= 3; i++) {
    const r = await call(h, 'POST', '/bot/dingtalk/callback', {
      msgId: 'msg_fail_' + i, conversationId: 'cid_alpha', atMe: true, text: { content: '@机器人 第 ' + i + ' 个问题' }
    }, { headers: cbHeaders(ts) });
    assert.equal(r.obj.state, 'unknown');
    assert.equal(r.obj.reason, 'qca_error');
  }
  const health = await call(h, 'GET', '/bindings/' + b.obj.binding.id + '/health');
  assert.equal(health.obj.status, 'paused');
  assert.equal(health.obj.failStreak, 3);

  h.qca.fail = false;
  const after = await call(h, 'POST', '/bot/dingtalk/callback', {
    msgId: 'msg_fail_4', conversationId: 'cid_alpha', atMe: true, text: { content: '@机器人 暂停后的问题' }
  }, { headers: cbHeaders(ts) });
  assert.equal(after.obj.state, 'ignored');
  assert.equal(after.obj.reason, 'no_binding');

  const resume = await call(h, 'PATCH', '/bindings/' + b.obj.binding.id, { status: 'active' });
  assert.equal(resume.code, 200);
  assert.equal(resume.obj.binding.failStreak, 0);
});

test('快照只含脱敏元数据：不含群 ID、客户名、问答正文', async function () {
  const h = mk();
  const t = await setupTwin(h);
  await call(h, 'POST', '/bindings', {
    twinId: t.id, version: t.version, convId: 'cid_secret_客户名', convName: 'ACME 客户群',
    groupType: 'internal', mode: 'draft', trigger: 'at',
    items: selection(t.items, ['kb:space/public'])
  });
  const ts = Date.now();
  const r = await call(h, 'POST', '/bot/dingtalk/callback', {
    msgId: 'msg_1', conversationId: 'cid_secret_客户名', atMe: true, text: { content: '@机器人 ' + SENT }
  }, { headers: cbHeaders(ts) });
  assert.equal(r.obj.state, 'draft');

  const doc = snapshot.build();
  const raw = JSON.stringify(doc);
  assert.equal(doc.twins.length, 1);
  assert.equal(doc.twins[0].name, '售前方案助手');
  assert.equal(doc.twins[0].bindingCount, 1);
  assert.equal(doc.twins[0].capability.itemCount, 2);
  assert.ok(raw.indexOf('cid_secret') < 0, '快照不得出现群 ID');
  assert.ok(raw.indexOf('ACME') < 0, '快照不得出现客户群名');
  assert.ok(raw.indexOf(SENT) < 0, '快照不得出现正文');
  assert.ok(raw.indexOf('materials') < 0 && raw.indexOf('answer') < 0);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-twin-snap-'));
  const w = snapshot.write(dir);
  const text = fs.readFileSync(w.file, 'utf8');
  assert.ok(text.indexOf(SENT) < 0);
  assert.match(text, /window\.__TWINS__/);
});

test('审计只含元数据：正文不落库', async function () {
  const h = mk();
  const t = await setupTwin(h);
  await call(h, 'POST', '/bindings', {
    twinId: t.id, version: t.version, convId: 'cid_alpha', groupType: 'internal', mode: 'draft', trigger: 'at',
    items: selection(t.items, ['kb:space/public'])
  });
  const ts = Date.now();
  const r = await call(h, 'POST', '/bot/dingtalk/callback', {
    msgId: 'msg_1', conversationId: 'cid_alpha', atMe: true, text: { content: '@机器人 ' + SENT }
  }, { headers: cbHeaders(ts) });
  const audit = await call(h, 'GET', '/twins/' + t.id + '/audit?limit=100');
  assert.equal(audit.code, 200);
  assert.ok(audit.obj.events.length >= 2);
  const raw = JSON.stringify(audit.obj);
  assert.ok(raw.indexOf(SENT) < 0);
  assert.ok(raw.indexOf('cid_alpha') < 0);
  assert.ok(audit.obj.events.some(e => e.kind === 'qa.received'));
  assert.ok(audit.obj.events.some(e => e.kind === 'binding.created'));

  const sent = await call(h, 'POST', '/qa/' + r.obj.qaId + '/send', { text: '回答正文 [1]' });
  assert.equal(sent.code, 200);
  const audit2 = await call(h, 'GET', '/twins/' + t.id + '/audit?limit=100');
  assert.ok(JSON.stringify(audit2.obj).indexOf('回答正文') < 0);
});
