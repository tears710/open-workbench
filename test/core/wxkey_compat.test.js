'use strict';
/* wxkey 兼容层：GUI 会话注入、沙盒死锁识别、去沙盒授权的纯函数/常量约定 */
const test = require('node:test');
const assert = require('node:assert');

const wx = require('../../tools/wxkey/wxmac');

test('从 launchctl gui 域输出解析会话号', () => {
  const text = [
    'gui/501 = {',
    '\thandle = 100002',
    '\ttype = loginwindow',
    '}'
  ].join('\n');
  assert.strictEqual(wx.parseGuiSessionId(text), '100002');
  assert.strictEqual(wx.parseGuiSessionId('gui/501 = { handle = abcdef }'), 'abcdef');
  assert.strictEqual(wx.parseGuiSessionId('nothing here'), '');
  assert.strictEqual(wx.parseGuiSessionId(''), '');
});

test('sample 输出出现 _libsecinit_appsandbox 判为沙盒初始化死锁', () => {
  assert.strictEqual(wx.secinitHangInSample('Thread 0: _libsecinit_appsandbox + 123'), true);
  assert.strictEqual(wx.secinitHangInSample('main thread: mach_msg_trap'), false);
  assert.strictEqual(wx.secinitHangInSample(''), false);
});

test('子进程环境注入 SECURITYSESSIONID，且不丢原有环境', () => {
  const old = process.env.SECURITYSESSIONID;
  process.env.SECURITYSESSIONID = '100002';
  try {
    const env = wx.childEnv({ WXKEY_OUT: '/tmp/x' });
    assert.strictEqual(env.SECURITYSESSIONID, '100002');
    assert.strictEqual(env.WXKEY_OUT, '/tmp/x');
    assert.strictEqual(env.PATH, process.env.PATH);
  } finally {
    if (old === undefined) delete process.env.SECURITYSESSIONID;
    else process.env.SECURITYSESSIONID = old;
  }
});

test('去沙盒授权保留 get-task-allow / JIT，且不含 app-sandbox', () => {
  assert.match(wx.NO_SANDBOX_ENT, /<key>com\.apple\.security\.get-task-allow<\/key><true\/>/);
  assert.match(wx.NO_SANDBOX_ENT, /cs\.allow-jit/);
  assert.doesNotMatch(wx.NO_SANDBOX_ENT, /app-sandbox/);
});

test('数据桥接：建立、幂等、拒绝覆盖，拆卸只动指向克隆容器的软链', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-wxbridge-'));
  const docs = path.join(tmp, 'Documents');
  const container = path.join(tmp, 'Containers', 'com.tencent.xinWeChat');
  fs.mkdirSync(docs, { recursive: true });
  fs.mkdirSync(path.join(container, 'Data/Documents/xwechat_files'), { recursive: true });
  fs.mkdirSync(path.join(container, 'Data/Documents/app_data'), { recursive: true });

  const acts = wx.bridgeDataDirs(docs, container);
  assert.strictEqual(acts.length, 2);
  assert.ok(fs.lstatSync(path.join(docs, 'xwechat_files')).isSymbolicLink());
  assert.strictEqual(
    fs.realpathSync(path.join(docs, 'app_data')),
    fs.realpathSync(path.join(container, 'Data/Documents/app_data'))
  );

  const again = wx.bridgeDataDirs(docs, container);
  assert.ok(again.every(a => a.kept === true), '重复桥接应为幂等 keep');

  const removed = wx.unbridgeDataDirs(acts, container);
  assert.strictEqual(removed.length, 2);
  assert.ok(!fs.existsSync(path.join(docs, 'xwechat_files')));
  assert.ok(fs.existsSync(path.join(container, 'Data/Documents/app_data')), '不得动克隆容器内的实体');

  fs.writeFileSync(path.join(docs, 'xwechat_files'), 'user file');
  assert.throws(() => wx.bridgeDataDirs(docs, container), /拒绝覆盖/);
  fs.rmSync(tmp, { recursive: true, force: true });
});
