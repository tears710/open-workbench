#!/usr/bin/env node
'use strict';
/* 通用 CSV / JSON 连接器 CLI
 *
 * 用法：
 *   npm run connect -- add --name <n> --file <path> [--format csv|json] [--delimiter ,|;|tab]
 *                       [--redact a,b] [--drop a,b] [--replace] [--dry-run]
 *   npm run connect -- run [--name <n>] [--dry-run]
 *   npm run connect -- list
 *   npm run connect -- remove --name <n> --confirm <n>
 *
 * 快照写 data/conn_<n>.{js,json} 与 data/connectors.{js,json}；登记信息（含源路径）
 * 只写 OW_HOME/connectors.json（0600）。输出与错误信息只出现文件名，不打印绝对路径。
 */
const path = require('path');
const lib = require('./lib/connector');

function splitFields(v) {
  return v == null || v === '' ? [] : String(v).split(',').map(s => s.trim()).filter(Boolean);
}

function parseArgs(argv) {
  const out = { sub: argv[0] || 'help', dryRun: false, replace: false };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--name') out.name = argv[++i];
    else if (a === '--file') out.file = argv[++i];
    else if (a === '--format') out.format = argv[++i];
    else if (a === '--delimiter') {
      const v = argv[++i];
      out.delimiter = (v === 'tab' || v === '\\t') ? '\t' : v;
    }
    else if (a === '--redact') out.redact = splitFields(argv[++i]);
    else if (a === '--drop') out.drop = splitFields(argv[++i]);
    else if (a === '--confirm') out.confirm = argv[++i];
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--replace') out.replace = true;
    else if (a === '-h' || a === '--help') out.sub = 'help';
    else throw new Error('未知参数：' + a);
  }
  return out;
}

function summary(entry, files) {
  const fields = (entry.fields || []).length;
  const redacted = (entry.redact || []).length ? ' · 脱敏 ' + entry.redact.join('、') : '';
  return '✔ ' + entry.name + '：' + (entry.count || 0) + ' 行 / ' + fields + ' 字段' + redacted +
    ' → ' + path.basename(files.json) + '（源 ' + path.basename(entry.source) + '）';
}

function main(argv) {
  let opts;
  try { opts = parseArgs(argv); }
  catch (e) { console.error(e.message); return 2; }

  if (opts.sub === 'help') {
    console.log('用法：');
    console.log('  npm run connect -- add --name <n> --file <path.csv|path.json> [--redact a,b] [--drop a,b] [--replace] [--dry-run]');
    console.log('  npm run connect -- run [--name <n>] [--dry-run]');
    console.log('  npm run connect -- list');
    console.log('  npm run connect -- remove --name <n> --confirm <n>');
    return 0;
  }

  try {
    if (opts.sub === 'add') {
      const r = lib.add(opts);
      console.log(summary(r.entry, r.files) + (r.written ? '' : '（dry-run，未写盘）'));
      return 0;
    }
    if (opts.sub === 'run') {
      const rs = lib.run(opts);
      for (const r of rs) console.log(summary(r.entry, r.files) + (r.written ? '' : '（dry-run，未写盘）'));
      return 0;
    }
    if (opts.sub === 'list') {
      const cfg = lib.readConfig(opts);
      if (!cfg.datasets.length) { console.log('还没有连接器；先运行 add。'); return 0; }
      for (const d of cfg.datasets) {
        console.log('- ' + d.name + '：' + (d.count || 0) + ' 行 / ' + (d.fields || []).length + ' 字段 · 源 ' + path.basename(d.source) + ' · 更新 ' + (d.updatedAt || '未生成'));
      }
      return 0;
    }
    if (opts.sub === 'remove') {
      if (!opts.name || opts.confirm !== opts.name) throw new Error('删除需要 --name <n> --confirm <n>');
      const r = lib.remove(opts);
      console.log('✔ 已移除 ' + r.removed + '（' + r.file + ' 与对应 .js）');
      return 0;
    }
    console.error('未知子命令：' + opts.sub);
    return 2;
  } catch (e) {
    console.error('✖ ' + e.message);
    return 1;
  }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { parseArgs, main };
