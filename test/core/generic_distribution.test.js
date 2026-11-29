'use strict';
/* 分发边界：README 通用化、业务叙事迁包、Skill 核心/业务拆分、Logo 无个人默认桶 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { INTERNAL_DOMAIN } = require('../helpers/_internal_domains');

const ROOT = path.join(__dirname, '..', '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('README 首屏不含组织名/岗位名/内网域名，且提供无业务数据的快速开始', () => {
  const readme = read('README.md');
  assert.equal(readme.split('\n')[0], '# Open Workbench', 'README 标题应为通用名');
  const head = readme.split('\n').slice(0, 40).join('\n');
  const forbidden = [/阿里/, INTERNAL_DOMAIN, /Solution Architect/i, /岗位/];
  for (const re of forbidden) assert.ok(!re.test(head), 'README 首屏出现敏感词：' + re);
  assert.match(readme, /10 分钟快速开始/);
  assert.match(readme, /npm run demo/);
});

test('公开发布只含核心：业务包与业务/归档文档均不在树内', () => {
  for (const rel of ['skill-packs', path.join('docs', 'business'), path.join('docs', 'business-packs'), path.join('docs', 'archive')]) {
    assert.ok(!fs.existsSync(path.join(ROOT, rel)), '公开核心不应包含 ' + rel);
  }
  const readme = read('README.md');
  assert.ok(!/skill-packs\/business/.test(readme), 'README 不应再指向业务包');
  assert.ok(!/skill:install:business/.test(readme), 'README 不应再宣传业务包安装命令');
  assert.match(readme, /核心/, 'README 应以核心能力为唯一口径');
});

test('Skill 只保留核心：无业务 references / init-skills', () => {
  const coreRefs = path.join(ROOT, 'skill', 'references');
  const businessRefs = ['cust.md', 'okr.md', 'dingtalk.md', 'leads.md', 'aone.md', 'worklog.md', 'cases.md', 'ops.md'];
  for (const f of businessRefs) {
    assert.ok(!fs.existsSync(path.join(coreRefs, f)), '核心技能不应包含业务参考 ' + f);
  }
  assert.ok(!fs.existsSync(path.join(ROOT, 'skill', 'init-skills')), '核心技能不应包含 init-skills');
  assert.ok(!fs.existsSync(path.join(ROOT, 'skill-packs')), '公开核心不含 skill-packs 目录');
});

test('Skill 名称与安装脚本：只发布核心技能', () => {
  assert.match(read('skill/SKILL.md'), /^name: open-workbench$/m);
  const pkg = JSON.parse(read('package.json'));
  const scripts = pkg.scripts || {};
  assert.equal(scripts['skill:install'], 'node scripts/skill.js install');
  assert.equal(scripts['skill:update'], 'node scripts/skill.js update');
  assert.equal(scripts['skill:uninstall'], 'node scripts/skill.js uninstall');
  for (const k of ['skill:install:business', 'skill:update:business', 'skill:uninstall:business']) {
    assert.equal(scripts[k], undefined, '公开核心不应保留 ' + k);
  }
});

test('核心技能文档不含组织名（业务身份下沉到业务包）', () => {
  const core = read('skill/SKILL.md');
  assert.ok(!/阿里/.test(core), '核心 SKILL 仍含组织名');
});

test('Logo 上传代码无个人默认桶，未配置即禁用', () => {
  for (const rel of ['scripts/lib/brandlogo.js', 'scripts/bridge.js', 'assets/pages/settings.js']) {
    assert.ok(!/example-owner/.test(read(rel)), rel + ' 仍含个人默认桶名');
  }
  const src = read('scripts/lib/brandlogo.js');
  assert.match(src, /not_configured/);
  assert.match(src, /OW_LOGO_BUCKET/);
  assert.match(read('assets/pages/settings.js'), /OW_LOGO_BUCKET/);
});
