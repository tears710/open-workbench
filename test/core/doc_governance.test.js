'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const LINT = path.join(ROOT, 'scripts', 'lint');

function run(script, args = []) {
  return spawnSync(process.execPath, [path.join(LINT, script), ...args], { cwd: ROOT, encoding: 'utf8' });
}

test('文档相对链接全部可达', () => {
  const r = run('doc-links.js');
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('目录计数与注册表实测一致', () => {
  const r = run('check-counts.js', ['--json']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const out = JSON.parse(r.stdout);
  const model = require(path.join(ROOT, 'assets', 'models', 'datasource-model.js'));
  assert.deepEqual(out.actual, {
    sources: model.sources.length,
    groups: model.groups.length,
    caps: model.caps.length,
    channels: model.channels.length
  });
  assert.ok(out.checks > 0);
});

test('非通用词默认只报告、不阻断', () => {
  const r = run('generic-terms.js', ['--json', '--max', '5']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.mode, 'report');
  assert.equal(typeof out.total, 'number');
  assert.ok(Array.isArray(out.sample));
});

test('业务与归档文档有索引并标注仅历史', () => {
  const business = path.join(ROOT, 'docs', 'business', 'README.md');
  const archive = path.join(ROOT, 'docs', 'archive', 'README.md');
  assert.ok(fs.existsSync(business), 'docs/business/README.md 缺失');
  assert.ok(fs.existsSync(archive), 'docs/archive/README.md 缺失');
  assert.match(fs.readFileSync(archive, 'utf8'), /仅历史/);
  const packs = path.join(ROOT, 'docs', 'business-packs', 'README.md');
  assert.ok(fs.existsSync(packs), 'docs/business-packs/README.md 缺失');
  assert.ok(
    fs.readFileSync(packs, 'utf8').includes('../business/README.md'),
    '业务能力包 README 未指向 docs/business/ 索引'
  );
});

test('非通用词严格模式阻断且豁免目录不命中', () => {
  const r = run('generic-terms.js', ['--json', '--strict']);
  assert.equal(r.status, 1, '有命中时 --strict 应退出 1');
  const out = JSON.parse(r.stdout);
  assert.equal(out.mode, 'strict');
  assert.ok(out.total > 0);
  assert.ok(Array.isArray(out.sample));
  const plain = run('generic-terms.js', ['--json']);
  const hits = JSON.parse(plain.stdout).sample;
  for (const h of hits) {
    assert.ok(!h.file.startsWith('docs/business/'), `豁免目录仍命中 ${h.file}`);
    assert.ok(!h.file.startsWith('docs/business-packs/'), `豁免目录仍命中 ${h.file}`);
    assert.ok(!h.file.startsWith('docs/archive/'), `豁免目录仍命中 ${h.file}`);
  }
});

test('治理清单已脱敏', () => {
  const doc = path.join(ROOT, 'docs', 'genericization-governance.md');
  assert.ok(fs.existsSync(doc), 'docs/genericization-governance.md 缺失');
  const text = fs.readFileSync(doc, 'utf8');
  const orgRule = require(path.join(LINT, 'generic-terms.js')).RULES.find((r) => r.id === 'org-domain');
  assert.equal(text.match(orgRule.re), null, `治理清单仍含组织域名：${text.match(orgRule.re)}`);
});