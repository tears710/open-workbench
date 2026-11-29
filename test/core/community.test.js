'use strict';
/* 社区与治理基线：模板、准则、治理、路线图、Scorecard、SBOM 必须存在且内容可用 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

test('社区文件齐全，模板覆盖关键信息', () => {
  for (const f of [
    'CODE_OF_CONDUCT.md', 'GOVERNANCE.md', 'SECURITY.md', 'CONTRIBUTING.md',
    '.github/PULL_REQUEST_TEMPLATE.md',
    '.github/ISSUE_TEMPLATE/bug_report.yml',
    '.github/ISSUE_TEMPLATE/feature_request.yml'
  ]) {
    assert.ok(fs.existsSync(path.join(root, f)), '缺少 ' + f);
  }
  const pr = read('.github/PULL_REQUEST_TEMPLATE.md');
  for (const k of ['npm test', '个人数据', '运行时依赖', '回滚']) assert.ok(pr.includes(k), 'PR 模板缺：' + k);
  const bug = read('.github/ISSUE_TEMPLATE/bug_report.yml');
  for (const k of ['版本', '复现步骤', '期望行为', '实际行为']) assert.ok(bug.includes(k), 'Bug 模板缺：' + k);
});

test('治理与路线图写清阶段与约束', () => {
  const gov = read('GOVERNANCE.md');
  for (const k of ['惰性共识', '需显式同意', 'SECURITY.md']) assert.ok(gov.includes(k), '治理缺：' + k);
  const road = read('docs/roadmap.md');
  for (const k of ['P0', 'P1', 'P2', '零运行时依赖', 'npm run demo', 'GET /metrics', 'Extension API v1']) {
    assert.ok(road.includes(k), '路线图缺：' + k);
  }
});

test('Scorecard 工作流固定版本并最小权限', () => {
  const wf = read('.github/workflows/scorecard.yml');
  assert.match(wf, /ossf\/scorecard-action@v2\.\d+\.\d+/, 'scorecard-action 需带版本');
  assert.match(wf, /security-events: write/, '需上传 SARIF');
  assert.match(wf, /persist-credentials: false/);
  const ci = read('.github/workflows/ci.yml');
  assert.match(ci, /npm run sbom -- --stdout/, 'CI 应冒烟 SBOM');
});

test('SBOM 为合法 CycloneDX 且守住零运行时依赖', () => {
  const sbom = require('../../scripts/sbom.js');
  const doc = sbom.build();
  assert.equal(doc.bomFormat, 'CycloneDX');
  assert.equal(doc.specVersion, '1.5');
  assert.match(doc.serialNumber, /^urn:uuid:[0-9a-f-]{36}$/);
  assert.deepEqual(doc.components, [], '无运行时依赖时组件应为空');
  const pkg = JSON.parse(read('package.json'));
  assert.equal(doc.metadata.component.version, pkg.version);
  assert.match(doc.metadata.component['bom-ref'], /^pkg:npm\//);
  assert.deepEqual(Object.keys(pkg.dependencies || {}), [], 'package.json 不得引入运行时依赖');
});
