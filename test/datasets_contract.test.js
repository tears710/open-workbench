'use strict';
/* 高频数据集契约：模板可跑、快照形状受 schema 约束、组口径与 datasource-model 单一来源。 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const D = require('../scripts/lib/datasets');
const MODEL = require('../assets/models/datasource-model');

test('数据集清单：10 个高频集，id / 文件 / schema 唯一且齐备', () => {
  assert.ok(D.DATASETS.length >= 10);
  assert.equal(new Set(D.DATASETS.map(d => d.id)).size, D.DATASETS.length);
  const groups = new Set(MODEL.groupIds());
  for (const d of D.DATASETS) {
    assert.match(d.id, /^[a-z][a-z0-9_]*$/);
    assert.ok(d.title && d.description, d.id + ' 缺 title/description');
    assert.ok(fs.existsSync(path.join(ROOT, d.file)), d.id + ' 缺快照文件 ' + d.file);
    assert.ok(fs.existsSync(path.join(ROOT, d.example)), d.id + ' 缺模板 ' + d.example);
    assert.ok(fs.existsSync(path.join(ROOT, d.schema)), d.id + ' 缺 schema ' + d.schema);
    assert.ok(groups.has(d.group), d.id + ' 的刷新组不存在：' + d.group);
    const schema = JSON.parse(fs.readFileSync(path.join(ROOT, d.schema), 'utf8'));
    assert.ok(schema.$schema && schema.type === 'object', d.id + ' schema 需声明 $schema 且顶层为 object');
    const example = fs.readFileSync(path.join(ROOT, d.example), 'utf8');
    assert.ok(example.includes(d.global), d.id + ' 模板未写入全局变量 ' + d.global);
  }
});

test('模板快照通过 schema；已存在的真实快照同样通过', () => {
  for (const d of D.DATASETS) {
    const ex = D.validateFile(d, d.example, ROOT);
    assert.deepEqual(ex.errors, [], d.id + ' 模板不符合契约');
    if (fs.existsSync(path.join(ROOT, d.file))) {
      const real = D.validateFile(d, d.file, ROOT);
      assert.deepEqual(real.errors, [], d.id + ' 真实快照不符合契约');
    }
  }
});

test('解析器只取 JSON 值，不执行快照里的其他代码', () => {
  const text = 'window.__X__ = { "a": 1, "nested": [1, 2] };\nglobalThis.__PWNED__ = true;';
  assert.deepEqual(D.parseSnapshot(text, '__X__'), { a: 1, nested: [1, 2] });
  assert.equal(globalThis.__PWNED__, undefined);
  assert.throws(() => D.parseSnapshot('window.__X__ = 1;', '__X__'), /必须是对象或数组/);
});

test('校验器能拦住形状漂移', () => {
  const schema = D.schemaFor('okr');
  const badTop = D.validateValue(schema, { generatedAt: '', objectives: {} });
  assert.ok(badTop.some(e => e.path === '$/objectives'), JSON.stringify(badTop));
  const badItem = D.validateValue(schema, { generatedAt: '', objectives: [{ title: 'x' }] });
  assert.ok(badItem.some(e => e.path === '$/objectives/0/id'), JSON.stringify(badItem));
  const badTodo = D.validateValue(D.schemaFor('todo'), {
    version: 1, updatedAt: '', now: 0,
    stats: { pending: 0, overdue: 0, today: 0, tomorrow: 0, week: 0, later: 0, high: 0, atMe: 0, closed: 0, events: 0 },
    sources: {}, items: [{ id: 'x', src: 'reply', title: 't', bucket: 'someday', atMe: false }], closed: [], events: []
  });
  assert.ok(badTodo.some(e => e.path === '$/items/0/bucket'), JSON.stringify(badTodo));
});

test('CLI：模板与快照全过，JSON 摘要可机读', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'validate-data.js'), '--json'], {
    cwd: ROOT, encoding: 'utf8'
  });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const doc = JSON.parse(r.stdout);
  assert.equal(doc.summary.failed, 0);
  assert.equal(doc.datasets.length, D.DATASETS.length);
  assert.ok(doc.rows.some(x => x.id === 'cust_usage' && x.target === 'data/cust_usage.js'));
});
