'use strict';
/*
 * 隐私护栏（T1.9）：扫描 git 跟踪文件，个人数据命中即失败。
 * 两层规则：通用规则入库（本文件）；私有词表 ~/.open-workbench/privacy-blocklist.txt
 * 不入库（客户名 / 花名 / 工号 / 个人域名，一行一条，# 开头为注释，文件缺失时跳过）。
 * test/no_personal.test.js 持续执行；scripts/release.js（T4.5）发布前强制执行。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

/* [名称, 正则, 可选 filter(match)]；票据头字面量分段拼接，避免本文件自命中 */
const RULES = [
  ['公网 IPv4', /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g, m => {
    const p = m[0].split('.').map(Number);
    if (p.some(x => x > 255)) return false;
    if (p[0] === 10 || p[0] === 127 || p[0] === 0 || p[0] >= 224) return false;
    if (p[0] === 192 && p[1] === 168) return false;
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return false;
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return false;
    if (p[0] === 169 && p[1] === 254) return false;
    return true;
  }],
  ['macOS 用户路径', /\/Users\/[A-Za-z0-9._-]+/g],
  ['组织域名 -inc', /\b[A-Za-z0-9-]+-inc\.(?:com|net)\b/g],
  ['devata 视图参数赋值', /\b(?:groupId|poolId|viewId|OW_DEVATA_(?:GROUP|POOL|VIEW))\s*[:=]\s*["']?\d{4,}/g],
  ['ecid 值', /\becid\s*[:=]\s*["']?\d{6,15}\b/gi],
  ['阿里云 AK', /\bLTAI[0-9A-Za-z]{12,}/g],
  ['QoderWake 票据头', new RegExp('x-qoderwake-builtin-' + 'mcp-token', 'g')]
];

/* *.example 的占位行不算通用规则命中（模板本就是假值）；私有词表仍全量扫描 */
const PLACEHOLDER_LINE = /your-|example\.com|placeholder|占位/i;

function blocklistTerms(home) {
  const base = home || process.env.OW_HOME || path.join(os.homedir(), '.open-workbench');
  try {
    return fs.readFileSync(path.join(base, 'privacy-blocklist.txt'), 'utf8')
      .split('\n').map(s => s.trim()).filter(s => s && !s.startsWith('#'));
  } catch (e) { return []; }
}

/* files：仓库根相对路径列表；返回 [{file, line, rule, text}]，读不到的文件跳过 */
function scan(files, root, terms) {
  const hits = [];
  const bl = terms || [];
  for (const rel of files) {
    let text;
    try { text = fs.readFileSync(path.join(root, rel), 'utf8'); } catch (e) { continue; }
    text.split('\n').forEach((line, i) => {
      const skipPlaceholder = rel.endsWith('.example') && PLACEHOLDER_LINE.test(line);
      for (const [name, re, filter] of RULES) {
        if (skipPlaceholder) continue;
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(line))) {
          if (filter && !filter(m)) continue;
          hits.push({ file: rel, line: i + 1, rule: name, text: line.trim().slice(0, 160) });
        }
      }
      for (const term of bl) {
        if (line.includes(term)) hits.push({ file: rel, line: i + 1, rule: '私有词表', text: line.trim().slice(0, 160) });
      }
    });
  }
  return hits;
}

module.exports = { RULES, blocklistTerms, scan };
