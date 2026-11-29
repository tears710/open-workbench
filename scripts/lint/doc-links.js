#!/usr/bin/env node
'use strict';
/* 文档链接检查（零依赖）
 *
 * 扫描 README.md、CHANGELOG.md 与 docs/**\/*.md 的相对链接，确认目标文件存在。
 * 跳过 http(s)/mailto/#、站内绝对路径与带协议的链接；忽略代码块内的示例。
 *
 * 用法：node scripts/lint/doc-links.js [--root .] [--json]
 */
const fs = require('fs');
const path = require('path');

const SKIP = /^(?:[a-z][a-z0-9+.-]*:|#|\/)/i;

function parseArgs(argv) {
  const out = { root: path.join(__dirname, '..', '..'), json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--root') out.root = path.resolve(argv[++i] || out.root);
    else if (a === '--json') out.json = true;
  }
  return out;
}

function listDocs(root) {
  const files = [];
  for (const f of ['README.md', 'CHANGELOG.md']) {
    const p = path.join(root, f);
    if (fs.existsSync(p)) files.push(p);
  }
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.isFile() && entry.name.endsWith('.md')) files.push(p);
    }
  };
  const docs = path.join(root, 'docs');
  if (fs.existsSync(docs)) walk(docs);
  return files;
}

function stripFences(text) {
  return text.replace(/^```[\s\S]*?^```/gm, '');
}

function linksOf(text) {
  const out = [];
  const re = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let m;
  while ((m = re.exec(text))) out.push(m[1]);
  return out;
}

function check(root) {
  const broken = [];
  const files = listDocs(root);
  for (const file of files) {
    const rel = path.relative(root, file);
    const text = stripFences(fs.readFileSync(file, 'utf8'));
    for (const raw of linksOf(text)) {
      if (SKIP.test(raw)) continue;
      const target = decodeURIComponent(raw.split('#')[0].split('?')[0]);
      if (!target) continue;
      const abs = path.resolve(path.dirname(file), target);
      if (path.relative(root, abs).startsWith('..')) {
        broken.push({ file: rel, link: raw, reason: 'escapes repo root' });
      } else if (!fs.existsSync(abs)) {
        broken.push({ file: rel, link: raw, reason: 'missing target' });
      }
    }
  }
  return { files: files.length, broken };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = check(args.root);
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`doc-links: ${result.files} 个 Markdown 文件，${result.broken.length} 处断链`);
    for (const b of result.broken) console.log(`  ${b.file} -> ${b.link} (${b.reason})`);
  }
  process.exitCode = result.broken.length ? 1 : 0;
}

if (require.main === module) main();
module.exports = { check, linksOf, stripFences };