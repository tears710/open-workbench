#!/usr/bin/env node
'use strict';
/* 目录计数防漂移（零依赖）
 *
 * 以 assets/models/datasource-model.js 为唯一事实源，校验 README / 架构文档 /
 * 数据清单里声明的源、刷新组、能力、采集通道数量与实测一致。
 *
 * 用法：node scripts/lint/check-counts.js [--root .] [--json]
 */
const fs = require('fs');
const path = require('path');

const RULES = [
  { file: 'README.md', key: 'channels', re: /(\d+)\s*类取数通道/g, label: '取数通道' },
  { file: 'README.md', key: 'groups', re: /(\d+)\s*个刷新组/g, label: '刷新组' },
  { file: 'README.md', key: 'sources', re: /(\d+)\s*个源(?![表])/g, label: '数据源' },
  { file: 'README.md', key: 'caps', re: /(\d+)\s*项能力/g, label: '能力开关' },
  { file: 'docs/data-inventory-and-governance.md', key: 'sources', re: /(\d+)\s*个数据源/g, label: '数据源' },
  { file: 'docs/data-inventory-and-governance.md', key: 'groups', re: /\|\s*刷新组\s*\|\s*\*\*(\d+)\*\*\s*\|/g, label: '刷新组' },
  { file: 'docs/data-inventory-and-governance.md', key: 'sources', re: /\|\s*数据源条目\s*\|\s*\*\*(\d+)\*\*\s*\|/g, label: '数据源条目' },
  { file: 'docs/data-inventory-and-governance.md', key: 'channels', re: /\|\s*采集通道\s*\|\s*\*\*(\d+)\*\*\s*\|/g, label: '采集通道' },
  { file: 'docs/data-inventory-and-governance.md', key: 'caps', re: /\|\s*能力开关\s*\|\s*\*\*(\d+)\*\*\s*\|/g, label: '能力开关' },
  {
    file: 'docs/data-inventory-and-governance.md',
    keys: ['sources', 'groups', 'caps', 'channels'],
    re: /(\d+)\s*源\s*\/\s*(\d+)\s*组\s*\/\s*(\d+)\s*能力\s*\/\s*(\d+)\s*通道/g,
    label: '结论计数'
  },
  { file: 'docs/architecture.md', key: 'groups', re: /(\d+)\s*个刷新组/g, label: '刷新组' },
  { file: 'docs/architecture.md', key: 'sources', re: /(\d+)\s*个源/g, label: '数据源' },
  { file: 'docs/architecture.md', key: 'caps', re: /(\d+)\s*项能力/g, label: '能力开关' }
];

function parseArgs(argv) {
  const out = { root: path.join(__dirname, '..', '..'), json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--root') out.root = path.resolve(argv[++i] || out.root);
    else if (a === '--json') out.json = true;
  }
  return out;
}

function measured(root) {
  const model = require(path.join(root, 'assets', 'models', 'datasource-model.js'));
  return {
    sources: model.sources.length,
    groups: model.groups.length,
    caps: model.caps.length,
    channels: model.channels.length
  };
}

function check(root) {
  const actual = measured(root);
  const errors = [];
  let checks = 0;
  for (const rule of RULES) {
    const abs = path.join(root, rule.file);
    if (!fs.existsSync(abs)) {
      errors.push(`${rule.file}: 文件不存在`);
      continue;
    }
    const text = fs.readFileSync(abs, 'utf8');
    const hits = [...text.matchAll(rule.re)];
    if (!hits.length) {
      errors.push(`${rule.file}: 未找到「${rule.label}」计数声明`);
      continue;
    }
    for (const hit of hits) {
      checks += 1;
      const keys = rule.keys || [rule.key];
      keys.forEach((key, i) => {
        const got = Number(hit[i + 1]);
        if (got !== actual[key]) {
          errors.push(`${rule.file}: 「${rule.label}」声明 ${got}，实测 ${key}=${actual[key]}（"${hit[0].trim()}"）`);
        }
      });
    }
  }
  return { actual, checks, errors };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = check(args.root);
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.errors.length) {
    console.log('check-counts: 发现计数漂移');
    for (const e of result.errors) console.log(`  ${e}`);
  } else {
    const a = result.actual;
    console.log(`check-counts: ${result.checks} 处声明与实测一致（${a.sources} 源 / ${a.groups} 组 / ${a.caps} 能力 / ${a.channels} 通道）`);
  }
  process.exitCode = result.errors.length ? 1 : 0;
}

if (require.main === module) main();
module.exports = { check, RULES };