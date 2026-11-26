#!/usr/bin/env node
'use strict';
/*
 * Open Workbench · 统一命令行入口（各端共用的薄壳）
 *
 *   open-workbench <serve|bridge|refresh|doctor|update|release|skill|init> [...参数]
 *
 * 只做命令分发与版本输出，所有逻辑仍在 scripts/ 下，保证「双击页面」「本地桥」「CLI」共用同一套代码。
 * `npm link`（或把 bin/ 加入 PATH）后可直接用 `open-workbench doctor`；也可 node bin/open-workbench.js 调用。
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const COMMANDS = {
  serve: ['scripts/serve.js', '对外服务（登录页 / 页面 / 快照同步）'],
  bridge: ['scripts/bridge.js', '本地桥（数据刷新 / 消息中心 / 升级）'],
  demo: ['scripts/demo.js', '只读演示（内置合成数据，不写 data/）'],
  connect: ['scripts/connect.js', 'CSV/JSON 连接器（add/run/list/remove）'],
  share: ['scripts/share.js', '只读分享（export/serve，令牌访问）'],
  plugins: ['scripts/plugins.js', '插件市场（list/validate/install/enable/disable/uninstall）'],
  refresh: ['scripts/refresh.js', '手动补刷数据'],
  init: ['scripts/init.js', '从 *.example 生成缺失的数据占位'],
  doctor: ['scripts/doctor.js', '环境体检（caps JSON）'],
  update: ['scripts/update.js', '平台内升级（status/check/apply/rollback）'],
  release: ['scripts/release.js', '发布（prepare/build/verify/notes/keygen）'],
  skill: ['scripts/skill.js', 'Skill 分发（status/install/update/uninstall）']
};

function version() {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || '0.0.0'; } catch (e) { return '0.0.0'; }
}
function usage() {
  const lines = ['open-workbench ' + version(), '', '用法：open-workbench <命令> [...参数]', ''];
  for (const key of Object.keys(COMMANDS)) lines.push('  ' + key.padEnd(8) + COMMANDS[key][1]);
  lines.push('', '示例：open-workbench doctor --json · open-workbench skill status · open-workbench update check');
  return lines.join('\n');
}

const argv = process.argv.slice(2);
const cmd = argv[0];

if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') { console.log(usage()); process.exit(0); }
if (cmd === '-v' || cmd === '--version' || cmd === 'version') { console.log(version()); process.exit(0); }

const hit = COMMANDS[cmd];
if (!hit) {
  console.error('[open-workbench] 未知命令：' + cmd + '\n\n' + usage());
  process.exit(1);
}

const r = spawnSync(process.execPath, [path.join(ROOT, hit[0])].concat(argv.slice(1)), {
  cwd: ROOT,
  stdio: 'inherit',
  windowsHide: true
});
if (r.error) { console.error('[open-workbench] 启动失败：' + r.error.message); process.exit(1); }
process.exit(typeof r.status === 'number' ? r.status : 1);
