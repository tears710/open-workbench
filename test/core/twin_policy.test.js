'use strict';
/* 数字分身 · 策略与本地库（docs/nexus-twin/07-security-audit.md 硬规则、02-domain-model.md 数据模型）
 *
 * 锁定：
 *   ① 分级校验：声明敏感级不得超过能力上限；工具只认只读白名单
 *   ② 挂载收窄：H11 挂载项必须在能力声明内、范围只能收窄；H2 L3 需 owner 显式开启；
 *      客户群 L3 一律拒绝、L2/L3 禁止物化（H12）
 *   ③ 口径红线：报价 / 承诺 / POC / 合同命中即不可用；无引用不出对外答案
 *   ④ 版本不可变：发布后能力包冻结，改 draft 不影响已发布版本；重复版本号拒绝
 *   ⑤ 旧版本指针：回滚只改 current_version，不复制、不改写历史版本
 */
const test = require('node:test');
const { beforeEach } = test;
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.OW_HOME = process.env.OW_HOME || fs.mkdtempSync(path.join(os.tmpdir(), 'sa-twin-policy-'));
process.env.OW_TWIN_DB = ':memory:';

const policy = require('../../scripts/lib/twin/policy');
const store = require('../../scripts/lib/twin/store');

beforeEach(function () {
  store.reset();
});

function twinWith(role) {
  return store.createTwin({ name: '测试分身', role: role || 'presales', ownerUid: 'u_owner' });
}
function publish(twin, version) {
  return store.publishVersion({
    twinId: twin.id, version: version || 'v1.0', model: 'auto', system: '',
    toolset: ['kb.search'], policy: {}, runtime: { model: 'auto' }, createdBy: 'u_owner', status: 'published'
  });
}

process.on('exit', function () { store.close(); });

test('能力声明：分级上限、只读工具白名单、重复项', function () {
  const badGrade = policy.validateCapability({
    gradeCap: 'L2', items: [{ kind: 'kb', ref: 'kb:a', sensitivity: 'L3' }]
  });
  assert.equal(badGrade.ok, false);
  assert.ok(badGrade.errors.some(e => /超过能力上限/.test(e.note)));

  const badTool = policy.validateCapability({
    gradeCap: 'L1', items: [{ kind: 'tool', ref: 'crm.write', sensitivity: 'L1' }]
  });
  assert.equal(badTool.ok, false);
  assert.ok(badTool.errors.some(e => /只读白名单/.test(e.note)));

  const dup = policy.validateCapability({
    gradeCap: 'L1', items: [
      { kind: 'kb', ref: 'kb:a', sensitivity: 'L1' },
      { kind: 'kb', ref: 'kb:a', sensitivity: 'L1' }
    ]
  });
  assert.equal(dup.ok, false);
  assert.ok(dup.errors.some(e => /重复/.test(e.note)));

  const good = policy.validateCapability({
    gradeCap: 'L2', allowL3: true, items: [{ kind: 'case', ref: 'case:a', sensitivity: 'L2', charCount: 12 }]
  });
  assert.equal(good.ok, true);
  assert.equal(good.allowL3, true);
  assert.equal(good.items[0].charCount, 12);
});

test('行为口径：必须带引用，禁止事项必须包含报价/承诺/POC', function () {
  const noCite = policy.validateBehavior({ tone: '专业', citeRequired: false, prohibited: ['quote', 'commit', 'poc'], escalation: '转人工' });
  assert.equal(noCite.ok, false);
  assert.ok(noCite.errors.some(e => /引用/.test(e)));

  const missing = policy.validateBehavior({ citeRequired: true, prohibited: ['quote'], escalation: '转人工' });
  assert.equal(missing.ok, false);
  assert.equal(missing.errors.filter(e => /禁止事项/.test(e)).length, 2);

  const ok = policy.validateBehavior({
    tone: '专业', language: 'zh', maxChars: 300, citeRequired: true,
    prohibited: ['quote', 'commit', 'poc'], escalation: '不确定时转人工'
  });
  assert.equal(ok.ok, true);
});

test('运行配置：成本上限（dailyTokenCap）必填', function () {
  const noCap = policy.validateRuntime({ model: 'auto', maxTurns: 6, timeoutMs: 20000, concurrency: 1 });
  assert.equal(noCap.ok, false);
  assert.ok(noCap.errors.some(e => /成本上限/.test(e)));
  assert.equal(policy.validateRuntime({ model: 'auto', dailyTokenCap: 1000 }).ok, true);
});

test('挂载收窄：L3 需 owner 开启、客户群拒绝 L3、客户群禁止物化 L2', function () {
  const cap = {
    gradeCap: 'L3', allowL3: false,
    items: [
      { id: 'ci_l1', kind: 'kb', ref: 'kb:public', sensitivity: 'L1', scope: { space: ['s1'] } },
      { id: 'ci_l2', kind: 'case', ref: 'case:inner', sensitivity: 'L2', scope: {} },
      { id: 'ci_l3', kind: 'kb', ref: 'kb:okr', sensitivity: 'L3', scope: {} }
    ]
  };

  const internalL3 = policy.validateSelection({
    capability: cap, groupType: 'internal', selection: [{ itemId: 'ci_l3', mountMode: 'live' }]
  });
  assert.equal(internalL3.ok, false);
  assert.equal(internalL3.errors[0].code, 'l3_requires_owner');

  const withAllow = policy.validateSelection({
    capability: Object.assign({}, cap, { allowL3: true }), groupType: 'internal',
    selection: [{ itemId: 'ci_l3', mountMode: 'live' }]
  });
  assert.equal(withAllow.ok, true);

  const customerL3 = policy.validateSelection({
    capability: Object.assign({}, cap, { allowL3: true }), groupType: 'customer',
    selection: [{ itemId: 'ci_l3', mountMode: 'live' }]
  });
  assert.equal(customerL3.ok, false);
  assert.equal(customerL3.errors[0].code, 'l3_in_customer_group');

  const customerMat = policy.validateSelection({
    capability: cap, groupType: 'customer', selection: [{ itemId: 'ci_l2', mountMode: 'materialize' }]
  });
  assert.equal(customerMat.ok, false);
  assert.equal(customerMat.errors[0].code, 'materialize_not_allowed');

  const customerL1 = policy.validateSelection({
    capability: cap, groupType: 'customer', selection: [{ itemId: 'ci_l1', mountMode: 'materialize' }]
  });
  assert.equal(customerL1.ok, true);

  const notDeclared = policy.validateSelection({
    capability: cap, groupType: 'internal', selection: [{ itemId: 'ci_x', mountMode: 'live' }]
  });
  assert.equal(notDeclared.ok, false);
  assert.equal(notDeclared.errors[0].code, 'not_declared');

  const outOfScope = policy.validateSelection({
    capability: cap, groupType: 'internal', selection: [{ itemId: 'ci_l1', mountMode: 'live', scope: { space: ['s2'] } }]
  });
  assert.equal(outOfScope.ok, false);
  assert.equal(outOfScope.errors[0].code, 'scope_out_of_bounds');

  const narrowed = policy.validateSelection({
    capability: cap, groupType: 'internal', selection: [{ itemId: 'ci_l1', mountMode: 'live', scope: { space: ['s1'] } }]
  });
  assert.equal(narrowed.ok, true);
});

test('绑定校验：P0 仅内部群 + 草稿放行', function () {
  const customer = policy.validateBinding({ convId: 'c1', groupType: 'customer', mode: 'draft', trigger: 'at' });
  assert.equal(customer.ok, false);
  const auto = policy.validateBinding({ convId: 'c1', groupType: 'internal', mode: 'auto', trigger: 'at' });
  assert.equal(auto.ok, false);
  const ok = policy.validateBinding({ convId: 'c1', groupType: 'internal', mode: 'draft', trigger: 'at', rateLimit: 6, maxReplyChars: 600 });
  assert.equal(ok.ok, true);
});

test('口径拦截与回答可用性', function () {
  assert.deepEqual(policy.checkIntercept('这个方案报价多少').tags, ['quote']);
  assert.equal(policy.checkIntercept('能不能保证本月上线').hit, true);
  assert.equal(policy.checkIntercept('POC 什么时候能做').hit, true);
  assert.equal(policy.checkIntercept('合同怎么签').hit, true);
  assert.equal(policy.checkIntercept('架构图讲一下').hit, false);

  const hits = [{ ref: 'case:a' }];
  assert.equal(policy.answerUsable('不知道', [], 600).code, 'no_citation');
  assert.equal(policy.answerUsable('答'.repeat(700), hits, 600).code, 'too_long');
  assert.equal(policy.answerUsable('总价 10 万', hits, 600).code, 'policy_intercept');
  const ok = policy.answerUsable('先说结论，详见材料 [1]', hits, 600);
  assert.equal(ok.ok, true);
  assert.match(ok.text, /AI 助手/);
  const already = policy.answerUsable('AI 助手回答：见 [1]', hits, 600);
  assert.equal((already.text.match(/AI 助手/g) || []).length, 1);
});

test('版本不可变：发布后冻结能力包，重复版本号拒绝', function () {
  const t = twinWith();
  store.putCapability(t.id, {
    gradeCap: 'L2', allowL3: false,
    items: [{ id: 'ci_a', kind: 'kb', ref: 'kb:a', sensitivity: 'L1' }]
  });
  const v1 = publish(t);
  assert.equal(v1.version, 'v1.0');

  store.putCapability(t.id, {
    gradeCap: 'L2', allowL3: false,
    items: [
      { id: 'ci_a', kind: 'kb', ref: 'kb:a', sensitivity: 'L1' },
      { id: 'ci_b', kind: 'case', ref: 'case:b', sensitivity: 'L2' }
    ]
  });

  assert.equal(store.getCapability(t.id, 'v1.0').items.length, 1);
  assert.equal(store.getCapability(t.id, 'draft').items.length, 2);

  assert.throws(function () { publish(t, 'v1.0'); });
  const v2 = publish(t, 'v1.1');
  assert.equal(v2.version, 'v1.1');
  assert.equal(store.getCapability(t.id, 'v1.1').items.length, 2);
  assert.equal(store.getVersion(t.id, 'v1.0').hash, v1.hash);
});

test('回滚只改 current_version 指针，历史版本内容不变', function () {
  const t = twinWith();
  store.putCapability(t.id, { gradeCap: 'L1', items: [{ id: 'ci_a', kind: 'kb', ref: 'kb:a', sensitivity: 'L1' }] });
  const v1 = publish(t, 'v1.0');
  store.putCapability(t.id, {
    gradeCap: 'L1', items: [{ id: 'ci_a', kind: 'kb', ref: 'kb:a', sensitivity: 'L1' }, { id: 'ci_b', kind: 'case', ref: 'case:b', sensitivity: 'L1' }]
  });
  publish(t, 'v1.1');
  assert.equal(store.getTwin(t.id).currentVersion, 'v1.1');

  store.updateTwin(t.id, { currentVersion: 'v1.0' });
  assert.equal(store.getTwin(t.id).currentVersion, 'v1.0');
  assert.equal(store.getVersion(t.id, 'v1.0').hash, v1.hash);
  assert.equal(store.getCapability(t.id, 'v1.0').items.length, 1);
  assert.equal(store.getCapability(t.id, 'v1.1').items.length, 2);
});

test('撤销挂载写 revoked_at：不重新发布即从运行时取数中消失', function () {
  const t = twinWith();
  store.putCapability(t.id, { gradeCap: 'L1', items: [{ id: 'ci_a', kind: 'kb', ref: 'kb:a', sensitivity: 'L1' }] });
  publish(t);
  const b = store.createBinding({
    twinId: t.id, version: 'v1.0', channel: 'dingtalk', convId: 'conv_a', convName: '内部群',
    groupType: 'internal', mode: 'draft', trigger: 'at', rateLimit: 6, maxReplyChars: 600
  });
  store.insertMounts(b.id, [{ itemId: 'ci_a', mountMode: 'materialize', scope: {}, configHash: 'h1' }], Date.now());
  assert.equal(store.listMounts(b.id).length, 1);

  store.revokeMounts(b.id, ['ci_a'], Date.now());
  assert.equal(store.listMounts(b.id).length, 0);
  assert.equal(store.listMounts(b.id, true).length, 1);
  assert.equal(store.getBinding(b.id).configRev, 2);
});

test('问答只落 hash 与引用：库里不出现正文', function () {
  const t = twinWith();
  const b = store.createBinding({
    twinId: t.id, version: 'v1.0', channel: 'dingtalk', convId: 'conv_b', convName: '内部群',
    groupType: 'internal', mode: 'draft', trigger: 'at', rateLimit: 6, maxReplyChars: 600
  });
  const q = store.createQa({
    bindingId: b.id, twinId: t.id, msgId: 'm1',
    questionHash: store.sha('客户在群里问的真实问题', 32), state: 'draft',
    answerHash: store.sha('草稿回答', 32), citations: [{ ref: 'case:a', title: '案例 A' }],
    handoffReason: '', at: Date.now()
  });
  const raw = JSON.stringify(store.listQa({ twinId: t.id })) + JSON.stringify(store.listAudit({ twinId: t.id }));
  assert.ok(raw.indexOf('客户在群里问的真实问题') < 0);
  assert.ok(raw.indexOf('草稿回答') < 0);
  assert.equal(store.getQa(q.id).questionHash.length, 32);
  assert.deepEqual(store.getQa(q.id).citations[0].ref, 'case:a');

  assert.throws(function () {
    store.createQa({
      bindingId: b.id, twinId: t.id, msgId: 'm1',
      questionHash: 'x', state: 'draft', citations: [], at: Date.now()
    });
  }, /UNIQUE|unique/);
});
