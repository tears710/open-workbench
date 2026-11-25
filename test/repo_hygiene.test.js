'use strict';
/* 仓库卫生：已跟踪文件里不得出现个人数据、备份、密钥与发布产物 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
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
