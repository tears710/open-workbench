'use strict';
/* 跨平台适配层契约：回环判断 / 可执行文件解析 / 外部链接白名单 / shell 调用方式。
 * Windows 分支只做形状校验（一期未真机验证），macOS 分支可执行。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const platform = require('../../scripts/lib/platform');

test('平台标识与当前运行环境一致', () => {
  assert.equal(platform.isMac, process.platform === 'darwin');
  assert.equal(platform.isWin, process.platform === 'win32');
  assert.equal(platform.isLinux, process.platform === 'linux');
  assert.ok(['mac', 'win', 'linux', 'other'].includes(platform.id));
});

test('回环主机判断覆盖 localhost / 127.0.0.1 / ::1', () => {
  assert.equal(platform.isLoopbackHost('127.0.0.1'), true);
  assert.equal(platform.isLoopbackHost('localhost'), true);
  assert.equal(platform.isLoopbackHost('::1'), true);
  assert.equal(platform.isLoopbackHost('[::1]'), true);
  assert.equal(platform.isLoopbackHost('0.0.0.0'), false);
  assert.equal(platform.isLoopbackHost('10.0.0.8'), false);
  assert.equal(platform.isLoopbackHost(''), false);
});

test('可执行文件解析：node 必须可找到，不存在的名字返回 null', () => {
  const node = platform.resolveExecutable('node');
  assert.ok(node && /node(\.exe)?$/.test(node), '应解析到 node：' + node);
  assert.equal(platform.resolveExecutable('sa-definitely-not-exists-xyz'), null);
  assert.equal(platform.resolveExecutable(''), null);
});

test('Windows 扩展名展开：非 Windows 原样返回（Windows 分支断言形状）', () => {
  if (!platform.isWin) {
    assert.deepEqual(platform.exeNames('dws'), ['dws']);
  } else {
    const names = platform.exeNames('dws');
    assert.ok(names.includes('dws.exe'));
    assert.ok(names.some(n => /\.(exe|cmd|bat)$/i.test(n)));
    assert.deepEqual(platform.exeNames('dws.exe'), ['dws.exe']);
  }
});

test('外部链接：只放行 http(s)，其余拒绝', async () => {
  assert.equal((await platform.openExternal('javascript:alert(1)')).ok, false);
  assert.equal((await platform.openExternal('file:///etc/passwd')).ok, false);
  assert.equal((await platform.openExternal('')).ok, false);
});

test('shell 调用方式：Windows 走 cmd /c，其他走 /bin/sh -c', () => {
  const c = platform.shellCommand('echo hi');
  if (platform.isWin) {
    assert.equal(c.file, 'cmd');
    assert.deepEqual(c.args.slice(0, 3), ['/d', '/s', '/c']);
  } else {
    assert.equal(c.file, '/bin/sh');
    assert.deepEqual(c.args, ['-c', 'echo hi']);
  }
});
