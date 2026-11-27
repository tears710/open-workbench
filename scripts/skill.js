#!/usr/bin/env node
'use strict';
/*
 * Open Workbench · Skill 分发命令行
 *
 *   node scripts/skill.js status   [--dest <技能目录>] [--version x.y.z] [--json]
 *   node scripts/skill.js install  [--dest <技能目录>] [--from <skill 产物.tar.gz>] [--force] [--dry-run] [--json]
 *   node scripts/skill.js update   [--dest <技能目录>] [--from <skill 产物.tar.gz>] [--force] [--dry-run] [--json]
 *   node scripts/skill.js uninstall [--dest <技能目录>] [--name open-workbench] --yes [--dry-run] [--json]
 *
 * 默认目标：~/.qoder/skills；默认来源：本仓库 skill/；默认版本：本仓库 package.json。
 * update 与 install 同一实现：已是最新则 unchanged，被改过则拒绝覆盖（--force 可强制）。
 */
const fs = require('fs');
const path = require('path');
const skillpack = require('./lib/skillpack');

const ROOT = path.join(__dirname, '..');
const argv = process.argv.slice(2);
const cmd = argv[0] || 'status';

function arg(name, dflt) {
  const i = argv.indexOf('--' + name);
  if (i < 0) return dflt;
  const v = argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
}
const json = argv.includes('--json');
const dryRun = argv.includes('--dry-run');
const force = argv.includes('--force');
const yes = argv.includes('--yes');

function repoVersion() {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || '0.0.0'; } catch (e) { return '0.0.0'; }
}
/* 从产物名 open-workbench-skill-<version>.tar.gz 取版本，避免用仓库版本误标发布包 */
function versionFromTar(p) {
  const m = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)\.tar\.gz$/i.exec(String(p || ''));
  return m ? m[1] : '';
}
function emit(obj, human) {
  if (json) return console.log(JSON.stringify(obj));
  console.log(human);
  if (!obj.ok) process.exit(1);
}
function fail(msg) { emit({ ok: false, note: msg }, '[失败] ' + msg); process.exit(1); }

function main() {
  const dest = String(arg('dest', '') || '') || skillpack.defaultDest();
  const verArg = arg('version', '');
  const explicitVersion = typeof verArg === 'string' ? verArg : '';
  const version = explicitVersion || repoVersion();

  if (cmd === 'status') {
    const r = skillpack.status({ dest, version });
    const lines = ['技能目录：' + r.dest, '仓库版本：' + r.version];
    if (!r.installed.length) lines.push('未安装任何本工具管理的技能');
    for (const s of r.installed) {
      lines.push('- ' + s.name + ' · 已装 ' + s.version + (s.outdated ? ' → 可升级到 ' + r.version : '') +
        (s.modified ? ' · 内容已修改' : '') + (s.installedAt ? ' · ' + s.installedAt : ''));
    }
    lines.push('合计 ' + r.summary.total + ' 个，可升级 ' + r.summary.outdated + ' 个，已修改 ' + r.summary.modified + ' 个');
    return emit(r, lines.join('\n'));
  }

  if (cmd === 'install' || cmd === 'update') {
    const from = arg('from', '');
    let src = String(arg('source', '') || '');
    let target = version;
    let unpacked = null;
    try {
      if (typeof from === 'string' && from) {
        if (!explicitVersion) target = versionFromTar(from) || target;
        unpacked = skillpack.unpackSource(from);
        src = unpacked.dir;
      }
      const r = skillpack.install({ source: src || path.join(ROOT, 'skill'), dest, version: target, force, dryRun });
      if (!r.ok) { emit(r, '[拒绝] ' + r.reason); process.exit(1); }
      emit(r, '[' + r.action + '] ' + r.reason + '\n技能：' + r.target + '\n版本：' + r.version);
    } finally {
      if (unpacked) unpacked.cleanup();
    }
    return;
  }

  if (cmd === 'uninstall') {
    if (!yes && !dryRun) fail('卸载前需显式确认：加 --yes（或用 --dry-run 预览）');
    const name = String(arg('name', '') || 'open-workbench');
    const r = skillpack.uninstall({ dest, name, dryRun });
    emit(r, '[' + r.action + '] ' + r.reason);
    return;
  }

  console.log([
    '用法：',
    '  node scripts/skill.js status   [--dest <技能目录>] [--version x.y.z] [--json]',
    '  node scripts/skill.js install  [--dest <技能目录>] [--from <skill 产物.tar.gz>] [--force] [--dry-run] [--json]',
    '  node scripts/skill.js update   [--dest <技能目录>] [--from <skill 产物.tar.gz>] [--force] [--dry-run] [--json]',
    '  node scripts/skill.js uninstall [--dest <技能目录>] [--name open-workbench] --yes [--dry-run] [--json]',
    '',
    '默认目标 ~/.qoder/skills；同一目录下每个技能一个子目录，元数据在 .open-workbench.json。'
  ].join('\n'));
}

main();
