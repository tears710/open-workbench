#!/usr/bin/env node
'use strict';
/* 插件市场（本地目录）：无界面管理已启用的页面扩展。
 *
 *   npm run plugins -- list [--json]
 *   npm run plugins -- validate [<id>]
 *   npm run plugins -- install <id> [--force] [--dry-run]
 *   npm run plugins -- enable|disable <id>
 *   npm run plugins -- uninstall <id>
 *
 * 数据源是仓库 plugins/（随发行物分发）；安装态在 <OW_HOME>/plugins。
 * 不联网、不执行插件代码；卸载移入回收目录，可人工还原。
 */
const lib = require('./lib/plugins');

const HELP = [
  '用法：npm run plugins -- <list|validate|install|enable|disable|uninstall> [...参数]',
  '',
  'list                          市场 + 安装态概览（[--json]）',
  'validate [<id>]               校验市场清单与页面/数据集文件',
  'install <id>                  安装或升级（[--force] 覆盖本地改动，[--dry-run] 只预演）',
  'enable|disable <id>           启停（停用即从导航与托管中移除）',
  'uninstall <id>                卸载（移入回收目录，不删除）',
  '',
  '全局：--home <dir> 覆盖 OW_HOME；--root <dir> 覆盖市场目录',
  '',
  '示例：npm run plugins -- list',
  '      npm run plugins -- install ipd',
  '      npm run plugins -- disable ipd'
].join('\n');

const CMDS = new Set(['list', 'validate', 'install', 'enable', 'disable', 'uninstall']);

function parseArgs(argv) {
  const out = { cmd: argv[0] || '', id: '', home: '', root: '', force: false, dryRun: false, json: false, help: false };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v == null || v.startsWith('--')) throw new Error(a + ' 缺少参数');
      return v;
    };
    if (a === '--home') out.home = val();
    else if (a === '--root') out.root = val();
    else if (a === '--force') out.force = true;
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--json') out.json = true;
    else if (a === '-h' || a === '--help') out.help = true;
    else if (a[0] === '-') throw new Error('未知参数：' + a);
    else if (!out.id) out.id = a;
    else throw new Error('多余参数：' + a);
  }
  if (out.cmd && !CMDS.has(out.cmd)) throw new Error('未知子命令：' + out.cmd);
  if (out.cmd && out.cmd !== 'list' && out.cmd !== 'validate' && !out.id) throw new Error(out.cmd + ' 缺少插件 id');
  return out;
}

function line(p) {
  const mark = p.installed ? (p.enabled ? '[✓]' : '[ ]') : '[+]';
  const bits = [p.id + '@' + (p.installedVersion || p.version)];
  if (!p.installed) bits.push('未安装');
  else if (!p.enabled) bits.push('已停用');
  if (p.updateAvailable) bits.push('可升级 → ' + p.version);
  if (p.modified) bits.push('本地有改动');
  if (p.orphan) bits.push('仅安装态');
  if (p.error) bits.push('清单异常：' + p.error);
  return mark + ' ' + bits.join(' · ') + '  ' + p.name;
}

function printList(r, io) {
  io.log('市场目录：' + r.catalog);
  io.log('安装目录：' + r.dir);
  const s = r.summary;
  io.log('共 ' + s.total + ' 个 · 已装 ' + s.installed + ' · 启用 ' + s.enabled + ' · 可升级 ' + s.updates + ' · 异常 ' + s.errors);
  for (const p of r.packs) io.log(line(p));
}

function main(argv, io) {
  const log = (io && io.log) || console.log;
  const err = (io && io.error) || console.error;
  let opts;
  try { opts = parseArgs(argv); }
  catch (e) { err(e.message + '\n\n' + HELP); return 2; }
  if (opts.help || !opts.cmd) { log(HELP); return opts.help ? 0 : 2; }

  const base = {};
  if (opts.home) base.home = opts.home;
  if (opts.root) base.root = opts.root;

  try {
    if (opts.cmd === 'list') {
      const r = lib.list(base);
      if (opts.json) log(JSON.stringify(r, null, 2));
      else printList(r, { log });
      return 0;
    }
    if (opts.cmd === 'validate') {
      const r = lib.list(base);
      const packs = opts.id ? r.packs.filter(p => p.id === opts.id) : r.packs;
      if (!packs.length) { err('✖ 市场没有插件：' + opts.id); return 1; }
      let bad = 0;
      for (const p of packs) {
        if (p.error) { bad++; err('✖ ' + p.id + '：' + p.error); }
        else log('✔ ' + p.id + '@' + p.version + ' · ' + p.pages.length + ' 页 · ' + p.data.length + ' 数据集');
      }
      return bad ? 1 : 0;
    }
    if (opts.cmd === 'install') {
      const r = lib.install(Object.assign({ id: opts.id, force: opts.force, dryRun: opts.dryRun }, base));
      if (!r.ok) { err('✖ ' + r.action + '：' + r.reason); return 1; }
      log('✔ ' + r.action + '：' + r.id + '@' + r.version + ' → ' + r.target + (r.reason ? '（' + r.reason + '）' : ''));
      return 0;
    }
    if (opts.cmd === 'enable' || opts.cmd === 'disable') {
      const r = lib.toggle(Object.assign({ id: opts.id, enabled: opts.cmd === 'enable' }, base));
      log('✔ ' + r.id + ' 已' + (r.enabled ? '启用' : '停用'));
      return 0;
    }
    const r = lib.uninstall(Object.assign({ id: opts.id }, base));
    if (!r.ok) { err('✖ ' + r.action + '：' + r.reason); return 1; }
    log('✔ 已卸载 ' + r.id + ' → ' + r.moved + '（回收目录，可人工还原）');
    return 0;
  } catch (e) {
    err('✖ ' + String(e.message || e));
    return 1;
  }
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}

module.exports = { parseArgs, main };
