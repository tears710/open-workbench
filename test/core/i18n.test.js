'use strict';
/* 界面语言（壳与导航）：词典覆盖、加载顺序与回落约定。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const DICT = require('../../assets/i18n');
const core = fs.readFileSync(path.join(root, 'assets/components/core.js'), 'utf8');

function idsOf(name) {
  const block = core.split('const ' + name + ' = [')[1].split('];')[0];
  return [...block.matchAll(/\{ id: '([^']+)'/g)].map(m => m[1]);
}

test('词典：中英双语声明，en-US 标题非空', () => {
  assert.deepEqual(DICT.locales, ['zh-CN', 'en-US']);
  for (const section of ['modules', 'pages', 'ui']) {
    const map = DICT['en-US'][section];
    assert.ok(map && Object.keys(map).length, section + ' 为空');
    for (const [k, v] of Object.entries(map)) {
      assert.equal(typeof v, 'string', section + '.' + k + ' 非字符串');
      assert.ok(v.trim(), section + '.' + k + ' 为空');
    }
  }
  assert.equal(DICT['zh-CN'], undefined, '中文走原文回落，不应另存词典');
});

test('en-US 覆盖全部产品域与页面，且无过期 key', () => {
  const modules = idsOf('MODULES');
  const pages = idsOf('PAGES');
  assert.ok(modules.length >= 4, '域数量异常：' + modules.length);
  assert.ok(pages.length >= 19, '页面数量异常：' + pages.length);
  for (const id of modules) assert.ok(DICT['en-US'].modules[id], '缺域翻译：' + id);
  for (const id of pages) assert.ok(DICT['en-US'].pages[id], '缺页面翻译：' + id);
  for (const id of Object.keys(DICT['en-US'].modules)) assert.ok(modules.includes(id), '多余域翻译：' + id);
  for (const id of Object.keys(DICT['en-US'].pages)) assert.ok(pages.includes(id), '多余页面翻译：' + id);
});

test('所有静态壳在 core.js 前加载 i18n', () => {
  const files = fs.readdirSync(path.join(root, 'pages')).filter(f => f.endsWith('.html')).map(f => 'pages/' + f);
  let packs = [];
  try { packs = fs.readdirSync(path.join(root, 'plugins')); } catch (e) { /* 仓库可无插件包目录 */ }
  for (const d of packs) {
    const dir = path.join(root, 'plugins', d, 'pages');
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) if (f.endsWith('.html')) files.push('plugins/' + d + '/pages/' + f);
  }
  assert.ok(files.length >= 19, '页面数量异常：' + files.length);
  for (const rel of files) {
    const s = fs.readFileSync(path.join(root, rel), 'utf8');
    const i18n = s.indexOf('<script src="../assets/i18n.js"></script>');
    const coreTag = s.indexOf('<script src="../assets/components/core.js"></script>');
    assert.ok(i18n >= 0, rel + ' 未加载 i18n');
    assert.ok(coreTag > i18n, rel + ' 的 i18n 必须在 core.js 之前');
  }
});
