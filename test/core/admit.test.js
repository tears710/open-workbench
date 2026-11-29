'use strict';
/* 公共准入闸门（scripts/lib/admit.js）：白名单 / 幂等 / 静默 / 水位 / 预算 / 退避 / 逃生舱 */
const test = require('node:test');
const assert = require('node:assert');

const admitMod = require('../../scripts/lib/admit');

const NOW = new Date(2026, 9, 18, 10, 0, 0).getTime();
const MIN = 60000;

function mk(o) {
  const opt = o || {};
  let t = opt.now == null ? NOW : opt.now;
  const nowFn = () => (typeof t === 'function' ? t() : t);
  const a = admitMod.create({
    cfg: () => Object.assign({ admit: opt.admit || {} }, opt.cfg || {}),
    now: nowFn,
    inQuiet: opt.inQuiet || (() => false)
  });
  return { a, now: nowFn, setNow: v => { t = v; } };
}

test('allow=false 白名单拒绝', function () {
  const { a } = mk();
  assert.deepEqual(a.check('src', 'tick', { allow: false }), { pass: false, reason: 'not-allowed', level: 'rule' });
});

test('幂等键：同 key 二次拒绝', function () {
  const { a } = mk();
  assert.equal(a.check('src', 'tick', { key: 'k1' }).pass, true);
  assert.deepEqual(a.check('src', 'tick', { key: 'k1' }), { pass: false, reason: 'duplicate', level: 'rule' });
  assert.equal(a.check('src', 'tick', { key: 'k2' }).pass, true);
});

test('quiet 三态：显式 true 拒、显式 false 跳过静默检查、缺省走 inQuiet', function () {
  const { a } = mk();
  assert.equal(a.check('s', 't', { quiet: true }).pass, false);
  assert.equal(a.check('s', 't', { quiet: false, key: 'q1' }).pass, true);
  const b = mk({ inQuiet: () => true }).a;
  assert.deepEqual(b.check('s', 't', { key: 'q2' }), { pass: false, reason: 'quiet', level: 'rule' });
});

test('水位 minGapMs：距上次放行不足即拒', function () {
  const { a, setNow } = mk();
  assert.equal(a.check('s', 't', { minGapMs: 5000, key: 'w1' }).pass, true);
  assert.equal(a.check('s', 't', { minGapMs: 5000, key: 'w2' }).pass, false);
  setNow(NOW + 6000);
  assert.equal(a.check('s', 't', { minGapMs: 5000, key: 'w3' }).pass, true);
});

test('每轮预算 maxPerRound + resetRound', function () {
  const { a } = mk();
  for (let i = 0; i < 5; i++) assert.equal(a.check('reply.notify', 'push', { maxPerRound: 5, key: 'n' + i }).pass, true);
  assert.equal(a.check('reply.notify', 'push', { maxPerRound: 5, key: 'n5' }).pass, false);
  a.resetRound('reply.notify');
  assert.equal(a.check('reply.notify', 'push', { maxPerRound: 5, key: 'n6' }).pass, true);
});

test('滑动窗口预算 windowMs + maxPerWindow', function () {
  const { a, setNow } = mk();
  for (let i = 0; i < 3; i++) assert.equal(a.check('s', 't', { windowMs: MIN, maxPerWindow: 3, key: 'v' + i }).pass, true);
  assert.equal(a.check('s', 't', { windowMs: MIN, maxPerWindow: 3, key: 'v3' }).pass, false);
  setNow(NOW + MIN + 1);
  assert.equal(a.check('s', 't', { windowMs: MIN, maxPerWindow: 3, key: 'v4' }).pass, true);
});

test('backoff：note(key,false) 后 retryMs 内同 key 拒绝、到时放行、note true 清除', function () {
  const { a, setNow } = mk();
  a.note('bk', false, MIN);
  assert.deepEqual(a.check('s', 't', { key: 'bk' }), { pass: false, reason: 'backoff', level: 'rule' });
  setNow(NOW + MIN + 1);
  assert.equal(a.check('s', 't', { key: 'bk' }).pass, true);
  a.note('bk2', false, MIN);
  a.note('bk2', true);
  assert.equal(a.check('s', 't', { key: 'bk2' }).pass, true);
});

test('逃生舱：OW_ADMIT=off 与 config mode off 恒 pass', function () {
  const old = process.env.OW_ADMIT;
  process.env.OW_ADMIT = 'off';
  try {
    const { a } = mk();
    assert.equal(a.enabled(), false);
    assert.equal(a.check('s', 't', { allow: false }).pass, true);
  } finally {
    if (old === undefined) delete process.env.OW_ADMIT; else process.env.OW_ADMIT = old;
  }
  const b = mk({ admit: { mode: 'off' } }).a;
  assert.equal(b.check('s', 't', { allow: false }).pass, true);
});

test('无规则时恒 pass；state 统计形状', function () {
  const { a } = mk();
  assert.deepEqual(a.check('s', 't', {}), { pass: true, reason: 'ok', level: 'rule' });
  const st = a.state();
  assert.equal(st.enabled, true);
  assert.ok(Array.isArray(st.bySource));
});
