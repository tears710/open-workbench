'use strict';
/* 仓库卫生：已跟踪文件里不得出现个人数据、备份、密钥与发布产物 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const r = spawnSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' });
const skip = r.status === 0 ? false : '非 git 检出（源码压缩包安装），跳过仓库卫生检查';
const files = r.status === 0 ? r.stdout.split('\n').filter(Boolean) : [];

const FORBIDDEN = [
  [/^\.deploy-backup\//, '手工备份目录（含口令摘要）'],
  [/^\.backup\//, '本地备份目录'],
  [/^data\//, 'data/ 只允许顶层 *.example', f => /^data\/[^/]+\.example$/.test(f)],
  [/^tools\/[^/]+\.json$/, 'tools/ 本机配置（只允许 *.example 与 schema）', f => /\.example$/.test(f) || /aitable_business_schema\.json$/.test(f)],
  [/(^|\/)\.env(\.|$)/, 'env 文件'],
  [/^\.qoder\//, 'Qoder 本地产物'],
  [/^shots\//, '个人截图'],
  [/^workspace\//, 'Agent 工作区产物'],
  [/^dist\//, '发布产物'],
  [/^(update-|.*-update-)[^/]*\.pem$/, '升级签名私钥'],
  [/^vibe_images\//, 'ImageGen 原图'],
  [/^\.archify\//, 'archify 本机产物'],
  [/^\.taste-skill\//, 'tasteskill 审计产物']
];

test('已跟踪文件不含个人数据/备份/密钥/发布产物', { skip }, () => {
  const hits = [];
  for (const f of files) {
    for (const [re, why, allow] of FORBIDDEN) {
      if (!re.test(f)) continue;
      if (allow && allow(f)) continue;
      hits.push(f + '（' + why + '）');
    }
  }
  assert.deepEqual(hits, [], '以下文件不应入库：\n' + hits.join('\n'));
});

test('package.json bin 指向的文件必须可执行', { skip }, () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  for (const [name, rel] of Object.entries(pkg.bin || {})) {
    const mode = fs.statSync(path.join(ROOT, rel)).mode;
    assert.ok(mode & 0o111, name + ' 缺少执行位（git archive 产物会保留 644）：' + rel);
  }
});

test('assets/vendor 与 THIRD_PARTY.md 一一对应', () => {
  const vendor = path.join(ROOT, 'assets/vendor');
  if (!fs.existsSync(vendor)) return;
  const actual = fs.readdirSync(vendor);
  const doc = fs.readFileSync(path.join(ROOT, 'THIRD_PARTY.md'), 'utf8');
  const declared = new Set();
  for (const m of doc.matchAll(/`assets\/vendor\/([^`]+?)`/g)) declared.add(m[1].replace(/\/$/, '').split('/')[0]);
  const undeclared = actual.filter(x => !declared.has(x));
  const missing = [...declared].filter(x => !fs.existsSync(path.join(vendor, x)));
  assert.deepEqual(undeclared, [], '以下 vendor 文件/目录未在 THIRD_PARTY.md 登记：' + undeclared.join(', '));
  assert.deepEqual(missing, [], 'THIRD_PARTY.md 登记但仓库中不存在的 vendor 路径：' + missing.join(', '));
});
