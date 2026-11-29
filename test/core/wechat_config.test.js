'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const config = require('../../scripts/lib/config');

function withHome(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-wxcfg-'));
  const prev = process.env.OW_HOME;
  process.env.OW_HOME = dir;
  try { return fn(dir); } finally {
    if (prev === undefined) delete process.env.OW_HOME; else process.env.OW_HOME = prev;
  }
}

test('默认值：微信接入 / 接管 / QoderWake 三段齐全且默认安全', () => {
  const d = config.defaults();
  assert.deepStrictEqual(d.wechat, {
    appPath: '', containerPath: '', scanIntervalMs: 30000,
    send: { enabled: false, disclosure: true }
  });
  assert.strictEqual(d.wakerAuto.mode, 'off', '接管默认关');
  assert.strictEqual(d.wakerAuto.maxPerHour, 20);
  assert.strictEqual(d.wakerAuto.maxPerDay, 200);
  assert.strictEqual(d.wakerAuto.cooldownSec, 30);
  assert.deepStrictEqual(d.qoderwake, { downloadUrl: '', docsUrl: '' });

  withHome(() => {
    const r = config.resolved();
    assert.deepStrictEqual(r.wechat.send, { enabled: false, disclosure: true });
    assert.strictEqual(r.wakerAuto.mode, 'off');
    assert.strictEqual(r.qoderwake.downloadUrl, '');
  });
});

test('sanitize wechat：路径只收绝对/~ 开头，节奏夹紧，发送只收布尔', () => {
  const out = config.sanitize({
    wechat: {
      appPath: '/Applications/WeChat.app',
      containerPath: '~/Library/Containers/com.tencent.xinWeChat',
      scanIntervalMs: 1000,
      send: { enabled: true, disclosure: 'yes' },
      extra: 'ignored'
    }
  });
  assert.strictEqual(out.wechat.appPath, '/Applications/WeChat.app');
  assert.strictEqual(out.wechat.containerPath, '~/Library/Containers/com.tencent.xinWeChat');
  assert.strictEqual(out.wechat.scanIntervalMs, 5000);
  assert.deepStrictEqual(out.wechat.send, { enabled: true });
  assert.strictEqual(out.wechat.extra, undefined);

  const bad = config.sanitize({ wechat: { appPath: 'relative/WeChat.app', containerPath: 'https://evil.example/x' } });
  assert.strictEqual(bad.wechat, undefined, '非法路径整段丢弃');
});

test('sanitize wakerAuto：on 视同 auto，非法模式与越界数值被清洗', () => {
  const on = config.sanitize({ wakerAuto: { mode: 'on' } });
  assert.strictEqual(on.wakerAuto.mode, 'auto');

  const bad = config.sanitize({ wakerAuto: { mode: 'draft' } });
  assert.strictEqual(bad.wakerAuto, undefined);

  const clamp = config.sanitize({
    wakerAuto: { mode: 'auto', intervalMs: 1000, maxAgeSec: 1, maxPerHour: 1000, maxPerDay: 0, cooldownSec: 9999 }
  });
  assert.strictEqual(clamp.wakerAuto.intervalMs, 15000);
  assert.strictEqual(clamp.wakerAuto.maxAgeSec, 30);
  assert.strictEqual(clamp.wakerAuto.maxPerHour, 60);
  assert.strictEqual(clamp.wakerAuto.maxPerDay, 1);
  assert.strictEqual(clamp.wakerAuto.cooldownSec, 600);
});

test('sanitize qoderwake：只收 https，空串表示清除', () => {
  const ok = config.sanitize({ qoderwake: { downloadUrl: 'https://qoderwake.example/download', docsUrl: 'http://insecure.example/x' } });
  assert.strictEqual(ok.qoderwake.downloadUrl, 'https://qoderwake.example/download');
  assert.strictEqual(ok.qoderwake.docsUrl, undefined, 'http 丢弃');

  const clear = config.sanitize({ qoderwake: { downloadUrl: '' } });
  assert.strictEqual(clear.qoderwake.downloadUrl, '');
});
