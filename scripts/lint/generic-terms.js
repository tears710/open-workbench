#!/usr/bin/env node
'use strict';
/* 非通用词检索（零依赖，默认只报告）
 *
 * 扫描跟踪文件里的组织域名、岗位名与业务术语，命中即列出；豁免目录与文件见
 * scripts/lint/generic-terms.allow.json。默认退出 0（warning 模式），
 * --strict 时存在命中即退出 1，便于后续升级为阻断门禁。
 *
 * 用法：node scripts/lint/generic-terms.js [--root .] [--strict] [--json] [--max 40]
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const TEXT_EXT = new Set(['.md', '.js', '.json', '.html', '.css', '.yml', '.yaml', '.sh', '.py', '.txt']);
const MAX_BYTES = 512 * 1024;
const RULES = [
  { id: 'org-domain', label: '组织域名', re: /\b(?:aliyun-inc\.com|alibaba-inc\.com|alibaba\.net|ali-baba\.com)\b/gi },
  { id: 'job-title', label: '岗位名', re: /客户经理|售前|销售代表|客户运营|商务经理|销售运营/g },
  { id: 'business-term', label: '业务术语', re: /\b(?:OKR|PPL|KPI|GAAP|ECID)\b|战役|拓新|台账|商机|资源报备|客户池|重点客户/g }
];

function parseArgs(argv) {
  const out = { root: path.join(__dirname, '..', '..'), strict: false, json: false, max: 40 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--root') out.root = path.resolve(argv[++i] || out.root);
    else if (a === '--strict') out.strict = true;
    else if (a === '--json') out.json = true;
    else if (a === '--max') out.max = Math.max(1, Number(argv[++i]) || out.max);
  }
  return out;
}

function loadAllow() {
  const raw = JSON.parse(fs.readFileSync(path.join(__dirname, 'generic-terms.allow.json'), 'utf8'));
  return { dirs: raw.exemptDirs || [], files: new Set(raw.exemptFiles || []) };
}

function isExempt(rel, allow) {
  if (allow.files.has(rel)) return true;
  return allow.dirs.some((d) => rel.startsWith(d));
}

function trackedFiles(root) {
  try {
    return execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
      .split('\0')
      .filter(Boolean);
  } catch {
    return walk(root, '').filter((p) => !p.startsWith('.git/'));
  }
}

function walk(root, rel) {
  const out = [];
  const abs = path.join(root, rel);
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === 'dist') continue;
    const next = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...walk(root, next));
    else if (entry.isFile()) out.push(next);
  }
  return out;
}

function scan(root, allow) {
  const files = trackedFiles(root).filter((rel) => TEXT_EXT.has(path.extname(rel).toLowerCase()) && !isExempt(rel, allow));
  const byRule = {};
  const sample = [];
  let total = 0;
  for (const rel of files) {
    const abs = path.join(root, rel);
    let stat;
    try {
      stat = fs.statSync(abs);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size > MAX_BYTES) continue;
    const lines = fs.readFileSync(abs, 'utf8').split('\n');
    for (let i = 0; i < lines.length; i++) {
      for (const rule of RULES) {
        const found = lines[i].match(rule.re);
        if (!found) continue;
        total += found.length;
        byRule[rule.id] = (byRule[rule.id] || 0) + found.length;
        sample.push({ file: rel, line: i + 1, rule: rule.id, term: found[0] });
      }
    }
  }
  return { scanned: files.length, total, byRule, sample };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const allow = loadAllow();
  const result = scan(args.root, allow);
  const mode = args.strict ? 'strict' : 'report';
  if (args.json) {
    console.log(JSON.stringify({ mode, ...result, sample: result.sample.slice(0, args.max) }, null, 2));
  } else {
    console.log(`generic-terms: 扫描 ${result.scanned} 个文件，命中 ${result.total} 处（${mode} 模式）`);
    for (const rule of RULES) {
      if (result.byRule[rule.id]) console.log(`  ${rule.label}(${rule.id}): ${result.byRule[rule.id]}`);
    }
    result.sample.slice(0, args.max).forEach((h) => console.log(`  ${h.file}:${h.line} [${h.rule}] ${h.term}`));
    if (result.sample.length > args.max) console.log(`  … 其余 ${result.sample.length - args.max} 处未展开`);
    if (!args.strict) console.log('  报告模式：不阻断构建；治理完成后再用 --strict 升级为门禁。');
  }
  process.exitCode = args.strict && result.total > 0 ? 1 : 0;
}

if (require.main === module) main();
module.exports = { scan, RULES };