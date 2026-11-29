'use strict';
/* T1.9 隐私护栏：git 跟踪文件不得含个人数据（通用规则 + 私有词表） */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const privacy = require('../../scripts/lib/privacy');

const ROOT = path.join(__dirname, '..', '..');
/* 本文件含检测用假数据（fixture），自扫描豁免；
   docs/archive/ 为一次性历史 spec 归档区（含当年部署细节），同属扫描豁免 */
const SELF = 'test/core/no_personal.test.js';

function trackedFiles() {
  return execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n').filter(Boolean)
    .filter(f => !/^docs\/archive\//.test(f))
    .filter(f => !/\.(png|jpe?g|gif|ico|pdf|zip|gz|tgz|ttf|woff2?|eot|mp4|webp|icns)$/i.test(f));
}

test('tracked files carry no personal data', () => {
  const hits = privacy.scan(trackedFiles().filter(f => f !== SELF), ROOT, privacy.blocklistTerms());
  assert.equal(hits.length, 0, '\n隐私命中（修复或加入 ~/.open-workbench/privacy-blocklist.txt 语义复查）：\n'
    + hits.map(h => `${h.file}:${h.line} [${h.rule}] ${h.text}`).join('\n'));
});

test('rules detect personal-looking fixtures and honor example placeholders', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-privacy-'));
  fs.writeFileSync(path.join(tmp, 'fixture.txt'), [
    'server at 203.0.113.10 must hit',
    'home is /Users/alice/profiles',
    'gw https://waker.example.com/api',
    'cfg groupId: 2819012345',
    'ecid = 12345678',
    'key LTAIAbcdef1234567890',
    'hdr x-qoderwake-builtin-' + 'mcp-token v'
  ].join('\n'));
  fs.writeFileSync(path.join(tmp, 'tpl.txt.example'), [
    'oss: your-bucket at 203.0.113.10',
    'plain marker-free line 8.8.8.8'
  ].join('\n'));
  const hits = privacy.scan(['fixture.txt', 'tpl.txt.example'], tmp, ['张三丰']);
  fs.rmSync(tmp, { recursive: true, force: true });

  const rules = new Set(hits.map(h => h.rule));
  for (const rule of ['公网 IPv4', 'macOS 用户路径', '个人域名 example.com', 'devata 视图参数赋值', 'ecid 值', '阿里云 AK', 'QoderWake 票据头']) {
    assert.ok(rules.has(rule), '规则未命中 fixture：' + rule);
  }
  assert.ok(hits.some(h => h.file === 'tpl.txt.example' && h.line === 2), 'example 非占位行仍要扫');
  assert.equal(hits.filter(h => h.file === 'tpl.txt.example' && h.line === 1).length, 0, 'example 占位行豁免');
  assert.equal(hits.filter(h => h.rule === '私有词表').length, 0, '词表术语不在 fixture 时无命中');
});

test('private blocklist terms fail the scan when present', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-privacy-'));
  fs.writeFileSync(path.join(tmp, 'note.txt'), '联系人：张三丰（客户）\n');
  const hits = privacy.scan(['note.txt'], tmp, ['张三丰']);
  fs.rmSync(tmp, { recursive: true, force: true });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].rule, '私有词表');
});
