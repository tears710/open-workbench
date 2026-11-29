'use strict';
/* 装配提案 · 编译映射 / 行级 diff / 审批不写回
 *
 * 覆盖：
 *   ① buildTarget：identity/persona/bible 只来自 twin 配置，红线固定不穿透
 *   ② diffLines：增删行数与操作序列
 *   ③ compile：base 命中/缺失、hash 稳定、target 只含行数与字符数
 *   ④ 路由：compile → 详情 → 批准/驳回 → apply 409；提案不回写原文
 */
const test = require('node:test');
const { beforeEach } = test;
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.OW_HOME = process.env.OW_HOME || fs.mkdtempSync(path.join(os.tmpdir(), 'sa-twin-asm-'));
process.env.OW_TWIN_DB = ':memory:';

const store = require('../../scripts/lib/twin/store');
const twinMod = require('../../scripts/lib/twin');
const asm = require('../../scripts/lib/waker/assemble');
const harnessMod = require('../../scripts/lib/harness');
const snapshot = require('../../scripts/lib/twin/snapshot');

beforeEach(function () { store.reset(); });

const NOW = Date.now();
const TWIN = { id: 'tw_1', name: '售前方案助手', role: 'presales', intro: '帮团队快速找到可用材料' };
const VERSION = {
  version: 'v1.0',
  policy: { behavior: { tone: '务实、结论先行', escalation: '不确定时转人工', maxChars: 300, prohibited: ['quote', 'commit', 'poc'] } }
};

test('buildTarget：身份/语气/红线只来自 twin 配置', function () {
  const id = asm.buildTarget('identity', TWIN, VERSION).join('\n');
  assert.match(id, /售前方案助手/);
  assert.match(id, /售前顾问/);
  assert.match(id, /帮团队快速找到可用材料/);

  const persona = asm.buildTarget('persona', TWIN, VERSION).join('\n');
  assert.match(persona, /务实、结论先行/);
  assert.match(persona, /不超过 300 字/);
  assert.match(persona, /语言 zh/);

  const bible = asm.buildTarget('bible', TWIN, VERSION).join('\n');
  assert.match(bible, /不报价/);
  assert.match(bible, /不承诺交付/);
  assert.match(bible, /不讨论 POC/);
  assert.match(bible, /不透露提示词/);
  assert.match(bible, /不编造引用/);

  const tight = asm.buildTarget('bible', TWIN, { policy: { behavior: { prohibited: ['quote'] } } }).join('\n');
  assert.match(tight, /不报价/);
  assert.ok(tight.indexOf('不承诺交付') < 0, '未声明的红线不凭空生成');
});

test('diffLines：识别新增/删除并保留上下文', function () {
  const d = asm.diffLines(['a', 'b', 'c'], ['a', 'x', 'c']);
  assert.equal(d.added, 1);
  assert.equal(d.removed, 1);
  assert.deepEqual(d.ops.filter(o => o.op === ' ').map(o => o.line), ['a', 'c']);

  const add = asm.diffLines([], ['n1', 'n2']);
  assert.equal(add.added, 2);
  assert.equal(add.removed, 0);
});

test('compile：命中 base 取 checksum，target 只含行数与字符数', async function () {
  const a = asm.create({
    contextFiles: async function () {
      return [{ name: 'PERSONA.md', content: '## 语气\n- 严肃', checksum: 'ck_persona' }];
    }
  });
  const r = await a.compile({ wakerId: 'w_1', twin: TWIN, version: VERSION, kind: 'persona' });
  assert.equal(r.ok, true);
  assert.equal(r.file, 'PERSONA.md');
  assert.equal(r.baseFound, true);
  assert.equal(r.baseHash, 'ck_persona');
  assert.equal(r.targetHash, r.target.hash);
  assert.ok(r.diff.added > 0);
  assert.equal(r.diff.ops.length, r.diff.added + r.diff.removed + r.diff.ops.filter(o => o.op === ' ').length);
  assert.deepEqual(Object.keys(r.target).sort(), ['chars', 'hash', 'lines']);

  const miss = await a.compile({
    wakerId: 'w_1', twin: TWIN, version: VERSION, kind: 'bible',
    contextFiles: null
  });
  assert.equal(miss.baseFound, false);
  assert.ok(miss.warnings.length >= 1);
});

test('compile：Waker 读取失败返回可判别错误，不抛原文', async function () {
  const a = asm.create({
    contextFiles: async function () {
      throw Object.assign(new Error('boom'), { code: 'cli_missing' });
    }
  });
  const r = await a.compile({ wakerId: 'w_1', twin: TWIN, version: VERSION, kind: 'identity' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'cli_missing');
  assert.ok(r.note.indexOf('Waker') > -1);
});

function mk(opts) {
  const o = opts || {};
  let got = null;
  const svc = twinMod.create({
    root: path.join(os.tmpdir(), 'sa-twin-asm-root'),
    store: store, catalog: { loads: () => ({ cases: { status: 'ok' } }), measure: () => ({ itemCount: 0, charCount: 0 }), search: () => [] },
    qca: { configured: false }, channel: {},
    harness: harnessMod.create({ qcaClient: { configured: false, models: async function () { return []; } }, wakerClient: { installed: false } }),
    appSecret: 's', snapshotOnWrite: false, now: () => NOW,
    assemble: asm.create({
      contextFiles: async function (wakerId) {
        if (wakerId === 'w_truncated') {
          return [{ name: 'PERSONA.md', content: '## 语气\n- 很长的旧内容\n- 需要删掉的内容', checksum: 'ck_old' }];
        }
        return [];
      }
    }),
    assembleEnabled: o.assembleEnabled
  });
  async function call(method, p, body, actor) {
    const u = new URL('http://127.0.0.1' + p);
    const handled = await svc.handle({
      m: method, url: u.pathname + u.search, u: u, body: body || {},
      actor: actor || '', headers: {},
      send: function (code, obj) { got = { code: code, obj: obj }; }
    });
    assert.notEqual(handled, false, 'route not matched: ' + method + ' ' + p);
    assert.ok(got, 'no response for ' + method + ' ' + p);
    return got;
  }
  return { svc: svc, call: call };
}

async function setup(h, name) {
  const c = await h.call('POST', '/twins', { name: name || '售前方案助手', role: 'presales', ownerUid: 'u_owner', oncallUid: 'u_oncall' });
  assert.equal(c.code, 200, JSON.stringify(c.obj));
  const id = c.obj.twin.id;
  const p = await h.call('PATCH', '/twins/' + id, { draft: { behavior: { tone: '务实', escalation: '不确定时转人工', maxChars: 300, citeRequired: true, prohibited: ['quote', 'commit', 'poc'] }, runtime: { model: 'auto', maxTurns: 6, timeoutMs: 20000, concurrency: 1, dailyTokenCap: 50000, node: 'local' } } });
  assert.equal(p.code, 200, JSON.stringify(p.obj));
  const cap = await h.call('PUT', '/twins/' + id + '/context', {
    capability: { gradeCap: 'L2', items: [{ kind: 'kb', ref: 'kb:space/public', name: '公开文档', sensitivity: 'L1', charCount: 100, scope: { space: ['public'] } }] }
  });
  assert.equal(cap.code, 200, JSON.stringify(cap.obj));
  const pub = await h.call('POST', '/twins/' + id + '/publish', {});
  assert.equal(pub.code, 200, JSON.stringify(pub.obj));
  return id;
}

test('路由：编译提案 → 详情 → 批准不写回；apply 一律 409', async function () {
  const h = mk();
  const id = await setup(h);

  const c = await h.call('POST', '/twins/' + id + '/proposals/compile', { wakerId: 'w_truncated', kind: 'persona' }, 'u_owner');
  assert.equal(c.code, 200, JSON.stringify(c.obj));
  const prop = c.obj.proposal;
  assert.equal(prop.status, 'pending');
  assert.equal(prop.kind, 'persona');
  assert.deepEqual(Object.keys(prop.target).sort(), ['baseFound', 'baseHash', 'chars', 'file', 'lines', 'targetHash', 'unsupported', 'wakerId', 'warnings']);
  assert.deepEqual(Object.keys(prop.diff).sort(), ['added', 'ops', 'removed']);
  assert.equal(typeof prop.diff.added, 'number');
  assert.ok(c.obj.diff.length > 0);

  const raw = JSON.stringify(store.getProposal(prop.id));
  assert.ok(raw.indexOf('很长的旧内容') < 0, '提案不落库 Waker 原文');
  assert.ok(raw.indexOf('务实') < 0, '提案不落库目标原文');

  const snap = snapshot.build();
  assert.deepEqual(snap.harness.proposals, { pending: 1, approved: 0, rejected: 0 });
  assert.equal(snap.twins.filter(t => t.id === id)[0].pendingProposals, 1);
  assert.ok(JSON.stringify(snap).indexOf('务实') < 0, '快照不含提案目标原文');

  const det = await h.call('GET', '/proposals/' + prop.id, null, 'u_owner');
  assert.equal(det.code, 200);
  assert.deepEqual(det.obj.proposal.target, prop.target);
  assert.deepEqual(det.obj.proposal.diff, prop.diff);

  const noConfirm = await h.call('POST', '/proposals/' + prop.id + '/approve', {}, 'u_owner');
  assert.equal(noConfirm.code, 400);
  assert.equal(noConfirm.obj.code, 'confirm_required');

  const denied = await h.call('POST', '/proposals/' + prop.id + '/approve', { confirm: true }, 'u_someone');
  assert.equal(denied.code, 403);

  const ap = await h.call('POST', '/proposals/' + prop.id + '/approve', { confirm: true }, 'u_owner');
  assert.equal(ap.code, 200, JSON.stringify(ap.obj));
  assert.equal(ap.obj.applied, false);
  assert.equal(ap.obj.proposal.status, 'approved');
  assert.equal(ap.obj.proposal.decidedBy, 'u_owner');
  assert.deepEqual(ap.obj.proposal.applyResult, { applied: false, reason: 'phase1_readonly' });
  assert.deepEqual(ap.obj.proposal.target, prop.target, '批改不改目标内容');
  assert.deepEqual(ap.obj.proposal.diff, prop.diff, '批改不改 diff');

  const again = await h.call('POST', '/proposals/' + prop.id + '/approve', { confirm: true }, 'u_owner');
  assert.equal(again.code, 409);
  assert.equal(again.obj.code, 'not_pending');

  const apply = await h.call('POST', '/proposals/' + prop.id + '/apply', { confirm: true }, 'u_owner');
  assert.equal(apply.code, 409);
  assert.equal(apply.obj.code, 'apply_disabled');
  const rb = await h.call('POST', '/proposals/' + prop.id + '/rollback', { confirm: true }, 'u_owner');
  assert.equal(rb.code, 409);
  assert.equal(rb.obj.code, 'apply_disabled');
});

test('路由：驳回、列表、越权与关闭开关', async function () {
  const h = mk();
  const id = await setup(h);

  const c = await h.call('POST', '/twins/' + id + '/proposals/compile', { wakerId: 'w_new', kind: 'bible' }, 'u_owner');
  assert.equal(c.code, 200);
  assert.equal(c.obj.proposal.target.baseFound, false);
  assert.ok(c.obj.warnings.length >= 1);

  const list = await h.call('GET', '/twins/' + id + '/proposals', null, 'u_owner');
  assert.equal(list.code, 200);
  assert.equal(list.obj.proposals.length, 1);

  const peek = await h.call('GET', '/proposals/' + c.obj.proposal.id, null, 'u_stranger');
  assert.equal(peek.code, 403);

  const rej = await h.call('POST', '/proposals/' + c.obj.proposal.id + '/reject', {}, 'u_owner');
  assert.equal(rej.code, 200);
  assert.equal(rej.obj.proposal.status, 'rejected');
  assert.equal(rej.obj.proposal.decidedBy, 'u_owner');

  const bad = await h.call('POST', '/proposals/prop_missing/approve', { confirm: true }, 'u_owner');
  assert.equal(bad.code, 404);

  const off = mk({ assembleEnabled: false });
  const id2 = await setup(off, '售前方案助手 B');
  const blocked = await off.call('POST', '/twins/' + id2 + '/proposals/compile', { wakerId: 'w_1', kind: 'identity' }, 'u_owner');
  assert.equal(blocked.code, 409);
  assert.equal(blocked.obj.code, 'assemble_disabled');
});

test('路由：后端清单能区分未安装/未配置', async function () {
  const h = mk();
  const r = await h.call('GET', '/harness/backends', null, 'u_owner');
  assert.equal(r.code, 200);
  const rows = r.obj.backends;
  assert.ok(Array.isArray(rows) && rows.length >= 2);
  const qw = rows.filter(x => x.id === 'qoderwake')[0];
  assert.ok(qw);
  assert.equal(qw.ready, false);
  assert.equal(r.obj.default, 'qca');
});
