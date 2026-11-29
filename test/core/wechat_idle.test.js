'use strict';
const test = require('node:test');
const assert = require('node:assert');

const idleMod = require('../../scripts/lib/wechat/idle');

test('parseIdle：读 HIDIdleTime 纳秒并换算毫秒，坏输入给 null', () => {
  assert.strictEqual(idleMod.parseIdle('      "HIDIdleTime" = 48033312500'), 48033);
  assert.strictEqual(idleMod.parseIdle('"HIDIdleTime" = 0'), 0);
  assert.strictEqual(idleMod.parseIdle('no idle key here'), null);
  assert.strictEqual(idleMod.parseIdle(null), null);
});

test('idleMs：解析 ioreg 输出；命令失败时返回 null（调用方放行）', () => {
  const ok = idleMod.idleMs({ execSync: () => '"HIDIdleTime" = 1500000000' });
  assert.strictEqual(ok, 1500);

  const bad = idleMod.idleMs({ execSync: () => { throw new Error('sandbox'); } });
  assert.strictEqual(bad, null);
});

test('idleMs：本机真实读取到非负毫秒数', () => {
  if (process.platform !== 'darwin') return;
  const ms = idleMod.idleMs();
  assert.ok(ms === null || (typeof ms === 'number' && ms >= 0), '要么读到空闲时长，要么 fail-open');
});
