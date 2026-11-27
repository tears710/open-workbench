#!/usr/bin/env node
'use strict';
/*
 * Open Workbench · 桌面端命令行（维护者用，根仓库零依赖）
 *
 *   node scripts/desktop.js prepare
 *       生成 .desktop-payload（安装包内置的代码模板；排除个人数据与本机配置）
 *
 *   node scripts/desktop.js build [--mac|--win|--linux] [--arm64|--x64|--universal] [--dir] [--out <目录>] [--no-install]
 *       调用 desktop/ 下的 electron-builder 产出安装包（默认当前平台与架构）
 *
 *   node scripts/desktop.js start [--no-install]
 *       开发态启动桌面壳（Electron 直接加载仓库代码）
 *
 *   node scripts/desktop.js verify [--out <目录>] [--checksums <文件名>]
 *       复核产物 sha256 清单（默认按当前平台/架构自动选择）
 *
 * 说明：desktop/ 有独立 package.json（Electron 仅开发依赖），根仓库仍保持零运行时依赖。
 * 国内网络可用 ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ 加速首次安装。
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const desktop = require('./lib/desktop');

const ROOT = path.join(__dirname, '..');
const DESKTOP = path.join(ROOT, 'desktop');
const argv = process.argv.slice(2);
const cmd = argv[0] || 'prepare';

function flag(name) { return argv.includes('--' + name); }
function arg(name, dflt) {
  const i = argv.indexOf('--' + name);
  if (i < 0) return dflt;
  const v = argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
}
function fail(msg) { console.error('[desktop] ' + msg); process.exit(1); }
function say(msg) { console.log('[desktop] ' + msg); }

function run(bin, args, opts) {
  const base = { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' };
  const r = spawnSync(bin, args, Object.assign(base, opts || {}));
  if (r.error) fail('执行失败：' + bin + ' · ' + r.error.message);
  if (r.status !== 0) process.exit(r.status == null ? 1 : r.status);
  return r;
}

function builderBin() {
  const p = path.join(DESKTOP, 'node_modules', '.bin', process.platform === 'win32' ? 'electron-builder.cmd' : 'electron-builder');
  if (!fs.existsSync(p)) return '';
  return p;
}

function ensureDeps() {
  if (builderBin()) return;
  const lock = path.join(DESKTOP, 'package-lock.json');
  say('首次安装桌面端开发依赖（Electron / electron-builder）');
  run('npm', [fs.existsSync(lock) ? 'ci' : 'install', '--no-audit', '--no-fund'], { cwd: DESKTOP });
  if (!builderBin()) fail('依赖安装后仍找不到 electron-builder');
}

function platformFlag() {
  if (flag('mac')) return 'mac';
  if (flag('win')) return 'win';
  if (flag('linux')) return 'linux';
  if (process.platform === 'darwin') return 'mac';
  if (process.platform === 'win32') return 'win';
  return 'linux';
}

function archFlag() {
  if (flag('universal')) return 'universal';
  if (flag('arm64')) return 'arm64';
  if (flag('x64')) return 'x64';
  return process.arch === 'arm64' ? 'arm64' : 'x64';
}

function prepare() {
  const version = desktop.checkVersion(ROOT);
  const r = desktop.buildPayload(ROOT);
  say('payload 已生成：' + r.files + ' 个文件 · ' + (r.bytes / 1024 / 1024).toFixed(1) + 'MB · v' + version);
  say('目录：' + r.dest);
  return r;
}

function build() {
  prepare();
  if (!flag('no-install')) ensureDeps();
  const bin = builderBin();
  if (!bin) fail('缺少 electron-builder：先执行 npm --prefix desktop install');
  const outDir = path.resolve(String(arg('out', '')) || path.join(ROOT, 'dist', 'desktop'));
  fs.mkdirSync(outDir, { recursive: true });
  const args = ['--config.directories.output=' + outDir, '--publish', 'never'];
  const sign = desktop.signingPlan(platformFlag(), process.env);
  args.push(...sign.args);
  say(sign.note);
  if (flag('dir')) args.push('--dir');
  else args.push('--' + platformFlag());
  args.push('--' + archFlag());
  say('开始打包：' + platformFlag() + ' / ' + archFlag() + ' → ' + outDir);
  run(bin, args, { cwd: DESKTOP, shell: process.platform === 'win32' });
  const checksumFile = desktop.checksumName(platformFlag(), archFlag());
  const names = desktop.writeChecksums(outDir, checksumFile);
  say('产物：');
  for (const n of names) say('  ' + n + '  ' + (fs.statSync(path.join(outDir, n)).size / 1024 / 1024).toFixed(1) + 'MB');
  const v = desktop.verify(outDir, checksumFile);
  if (!v.ok) fail('产物校验失败：\n' + v.errors.join('\n'));
  say('校验通过：' + v.files + ' 个文件 · ' + checksumFile);
}

function start() {
  prepare();
  if (!flag('no-install')) ensureDeps();
  const electron = path.join(DESKTOP, 'node_modules', '.bin', process.platform === 'win32' ? 'electron.cmd' : 'electron');
  if (!fs.existsSync(electron)) fail('缺少 electron：先执行 npm --prefix desktop install');
  run(electron, ['.'], { cwd: DESKTOP, env: Object.assign({}, process.env), shell: process.platform === 'win32' });
}

function verify() {
  const outDir = path.resolve(String(arg('out', '')) || path.join(ROOT, 'dist', 'desktop'));
  const name = arg('checksums', '') ? String(arg('checksums')) : desktop.checksumName(platformFlag(), archFlag());
  const r = desktop.verify(outDir, name);
  if (!r.ok) fail('产物校验失败：\n' + r.errors.join('\n'));
  say('校验通过：' + r.files + ' 个文件 · ' + outDir + ' / ' + name);
}

switch (cmd) {
  case 'prepare': prepare(); break;
  case 'build': build(); break;
  case 'start': start(); break;
  case 'verify': verify(); break;
  default:
    console.log([
      '用法：',
      '  node scripts/desktop.js prepare',
      '  node scripts/desktop.js build [--mac|--win|--linux] [--arm64|--x64|--universal] [--dir] [--out <目录>] [--no-install]',
      '  node scripts/desktop.js start [--no-install]',
      '  node scripts/desktop.js verify [--out <目录>] [--checksums <文件名>]',
      '',
      '安装包目标：macOS dmg/zip · Windows nsis/portable · Linux AppImage/deb。',
      '国内网络：ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/'
    ].join('\n'));
}
