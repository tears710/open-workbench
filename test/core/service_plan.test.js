'use strict';
/* 常驻服务安装规划契约：macOS 走原有 launchd 脚本；Windows/Linux 生成可执行计划。
 * 纯函数测试，不真实安装任何服务。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const service = require('../../scripts/lib/service');

test('macOS：不接管安装，指向已有 launchd 脚本', () => {
  const p = service.planInstall('bridge', { platform: 'mac' });
  assert.equal(p.platform, 'mac');
  assert.equal(p.supported, false);
  assert.equal(p.steps.length, 0);
  assert.match(p.note, /agent:install|remote:install/);
});

test('Windows：bridge/serve 登录启动，sync 每 10 分钟；命令为 schtasks', () => {
  const root = 'C:\\sa';
  const node = 'C:\\Program Files\\nodejs\\node.exe';
  const b = service.planInstall('bridge', { platform: 'win', root, node });
  assert.equal(b.supported, true);
  assert.equal(b.steps.length, 1);
  const args = b.steps[0].args;
  assert.equal(b.steps[0].file, 'schtasks');
  assert.ok(args.includes('Open-Workbench-Bridge'));
  assert.ok(args.includes('ONLOGON'));
  assert.ok(args.some(a => a.includes('node.exe') && a.includes('bridge.js')));
  assert.ok(args.includes('LIMITED'), '免管理员：LIMITED');

  const s = service.planInstall('sync', { platform: 'win', root, node });
  assert.ok(s.steps[0].args.includes('MINUTE'));
  assert.ok(s.steps[0].args.includes('10'));

  const all = service.planInstall('all', { platform: 'win', root, node });
  assert.equal(all.steps.length, 3);
});

test('Linux：systemd --user 单元 + enable --now', () => {
  const p = service.planInstall('all', { platform: 'linux', root: '/opt/sa', node: '/usr/bin/node', home: '/home/tester' });
  assert.equal(p.supported, true);
  const writes = p.steps.filter(s => s.type === 'write');
  assert.equal(writes.length, 3);
  for (const w of writes) {
    assert.match(w.file, /\/home\/tester\/\.config\/systemd\/user\/open-workbench-(bridge|serve|sync)\.service$/);
    assert.match(w.content, /ExecStart="\/usr\/bin\/node" "\/opt\/sa\/scripts\//);
    assert.match(w.content, /Restart=on-failure/);
  }
  assert.equal(p.steps[0].type, 'exec');
  assert.deepEqual(p.steps[0].args, ['--user', 'daemon-reload']);
  assert.ok(p.steps.some(s => s.type === 'exec' && s.args.includes('enable')));
});

test('卸载：Windows 删除计划任务；Linux 停用并删除单元', () => {
  const w = service.planUninstall('serve', { platform: 'win' });
  assert.deepEqual(w.steps[0].args.slice(0, 2), ['/Delete', '/F']);
  assert.ok(w.steps[0].args.includes('Open-Workbench-Serve'));

  const l = service.planUninstall('bridge', { platform: 'linux', home: '/home/tester' });
  assert.ok(l.steps.some(s => s.type === 'exec' && s.args.includes('disable')));
  assert.ok(l.steps.some(s => s.type === 'exec' && s.file === 'rm'));
});

test('未知服务名直接拒绝', () => {
  assert.throws(() => service.planInstall('nope', { platform: 'win' }), /未知服务/);
});
