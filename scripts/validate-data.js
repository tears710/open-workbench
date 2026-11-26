#!/usr/bin/env node
'use strict';
/* 校验高频数据集模板与现有快照：node scripts/validate-data.js [--root .] [--json] [--examples-only] */

const path = require('path');
const { DATASETS, validateAll, formatRows } = require('./lib/datasets');

function parseArgs(argv) {
  const out = { root: path.join(__dirname, '..'), json: false, examplesOnly: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--root') out.root = path.resolve(argv[++i] || out.root);
    else if (a === '--json') out.json = true;
    else if (a === '--examples-only') out.examplesOnly = true;
    else if (a === '-h' || a === '--help') out.help = true;
    else throw new Error('未知参数：' + a);
  }
  return out;
}

function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); }
  catch (e) { console.error(e.message); process.exit(2); }
  if (opts.help) {
    console.log('用法：node scripts/validate-data.js [--root <目录>] [--json] [--examples-only]');
    console.log('校验 ' + DATASETS.length + ' 个高频数据集的模板与快照（不打印数据内容）。');
    return;
  }
  const rows = validateAll(opts);
  const failed = rows.filter(r => !r.ok);
  if (opts.json) {
    console.log(JSON.stringify({
      datasets: DATASETS.map(d => ({ id: d.id, title: d.title, file: d.file, global: d.global, schema: d.schema })),
      rows,
      summary: { total: rows.length, failed: failed.length, skipped: rows.filter(r => r.skipped).length }
    }, null, 2));
  } else {
    console.log(formatRows(rows));
    console.log('\n' + DATASETS.length + ' 个数据集 · ' + rows.length + ' 个文件 · 失败 ' + failed.length);
  }
  process.exit(failed.length ? 1 : 0);
}

main();
