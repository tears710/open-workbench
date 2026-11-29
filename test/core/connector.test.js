'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const lib = require('../../scripts/lib/connector');

function tmp() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-conn-home-'));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-conn-root-'));
  fs.mkdirSync(path.join(root, 'data'));
  return { home, root, opt: { home, root } };
}

function writeCsv(dir, name, text) {
  const f = path.join(dir, name);
  fs.writeFileSync(f, text);
  return f;
}

test('CSV：BOM / CRLF / 引号 / 内嵌逗号换行', () => {
  const csv = '\uFEFF 名称 , 数量 ,备注\r\n"甲, 乙",2,"第一行\n第二行"\r\n丙,3,"他说 ""好"""\r\n\r\n';
  const { rows, fields } = lib.parseSource(csv, 'csv');
  assert.deepEqual(fields, ['名称', '数量', '备注']);
  assert.equal(rows[0]['名称'], '甲, 乙');
  assert.equal(rows[0]['备注'], '第一行\n第二行');
  assert.equal(rows[1]['备注'], '他说 "好"');
  assert.throws(() => lib.parseSource('a,b\n1,2,3', 'csv'), /列数超过表头/);
  assert.throws(() => lib.parseSource('a,a\n1,2', 'csv'), /表头重复/);
  assert.throws(() => lib.parseSource('a\n"x', 'csv'), /引号未闭合/);
});

test('JSON：数组与 rows/items/data 包装，标量行拒绝', () => {
  const a = lib.parseSource('[{"a":1,"b":null},{"a":2,"b":true}]', 'json');
  assert.deepEqual(a.fields, ['a', 'b']);
  assert.equal(a.rows[1].b, true);
  const wrapped = lib.parseSource('{"items":[{"x":{"k":1}}]}', 'json');
  assert.equal(wrapped.rows[0].x, '{"k":1}');
  assert.throws(() => lib.parseSource('[1,2]', 'json'), /不是对象/);
  assert.throws(() => lib.parseSource('{"foo":1}', 'json'), /顶层需是数组/);
});

test('drop / redact 只保留允许字段，未知字段报错', () => {
  const { rows, fields } = lib.parseSource('a,b,c\n1,2,3', 'csv');
  const r = lib.applyFields(rows, fields, { drop: ['c'], redact: ['b'] });
  assert.deepEqual(r.fields, ['a', 'b']);
  assert.deepEqual(r.rows, [{ a: '1', b: '[redacted]' }]);
  assert.throws(() => lib.applyFields(rows, fields, { redact: ['zzz'] }), /字段不存在/);
});

test('add 物化快照：脱敏、basename、0600、可执行 JS', () => {
  const t = tmp();
  const src = writeCsv(t.root, 'people.csv', 'name,email\n张三,zhang@example.com\n');
  const r = lib.add({ name: 'people', file: src, redact: ['email'], home: t.home, root: t.root });
  assert.equal(r.written, true);
  assert.equal(r.entry.count, 1);
  const json = JSON.parse(fs.readFileSync(path.join(t.root, 'data', 'conn_people.json'), 'utf8'));
  assert.equal(json.rows[0].email, '[redacted]');
  assert.equal(json.source, 'people.csv');
  const raw = JSON.stringify(json);
  assert.ok(!raw.includes(t.root), '快照不得包含绝对路径');
  const js = fs.readFileSync(path.join(t.root, 'data', 'conn_people.js'), 'utf8');
  assert.match(js, /open-workbench connect/);
  const win = {};
  new Function('window', js)(win);
  assert.equal(win.__CONNECTOR__.people.rows[0].name, '张三');
  const idx = JSON.parse(fs.readFileSync(path.join(t.root, 'data', 'connectors.json'), 'utf8'));
  assert.deepEqual(idx.datasets.map(d => d.name), ['people']);
  assert.deepEqual(idx.datasets[0].redacted, ['email']);
  const cfgFile = path.join(t.home, 'connectors.json');
  assert.equal(fs.statSync(cfgFile).mode & 0o777, 0o600);
  assert.ok(fs.readFileSync(cfgFile, 'utf8').includes(t.root), '源路径只留在 OW_HOME 配置');
});

test('名称 / 字段 / 覆盖保护', () => {
  const t = tmp();
  const src = writeCsv(t.root, 'x.csv', 'a,b\n1,2\n');
  assert.throws(() => lib.add({ name: 'Bad Name', file: src, root: t.root, home: t.home }), /名称需匹配/);
  assert.throws(() => lib.add({ name: 'okr', file: src, root: t.root, home: t.home }), /内置数据集冲突/);
  assert.throws(() => lib.add({ name: 'x', file: src, redact: ['nope'], root: t.root, home: t.home }), /字段不在数据中|字段不存在/);
  fs.writeFileSync(path.join(t.root, 'data', 'conn_real.json'), '{"real":true}\n');
  assert.throws(() => lib.add({ name: 'real', file: src, root: t.root, home: t.home }), /不是连接器生成/);
});

test('dry-run 不写盘；run 重新读取源；remove 需要确认', () => {
  const t = tmp();
  const src = writeCsv(t.root, 'd.csv', 'a\n1\n');
  const dry = lib.add({ name: 'dry', file: src, dryRun: true, root: t.root, home: t.home });
  assert.equal(dry.written, false);
  assert.ok(!fs.existsSync(path.join(t.root, 'data', 'conn_dry.js')));
  assert.ok(!fs.existsSync(path.join(t.home, 'connectors.json')));

  lib.add({ name: 'dry', file: src, root: t.root, home: t.home });
  fs.writeFileSync(src, 'a\n1\n2\n');
  const rs = lib.run({ root: t.root, home: t.home });
  assert.equal(rs[0].entry.count, 2);
  const idx = JSON.parse(fs.readFileSync(path.join(t.root, 'data', 'connectors.json'), 'utf8'));
  assert.equal(idx.datasets[0].count, 2);

  const before = fs.readFileSync(path.join(t.root, 'data', 'conn_dry.json'), 'utf8');
  lib.run({ root: t.root, home: t.home, dryRun: true });
  assert.equal(fs.readFileSync(path.join(t.root, 'data', 'conn_dry.json'), 'utf8'), before);

  assert.throws(() => lib.remove({ name: 'dry', root: t.root, home: t.home, confirm: 'x' }), /confirm/);
  const rm = lib.remove({ name: 'dry', confirm: 'dry', root: t.root, home: t.home });
  assert.equal(rm.removed, 'dry');
  assert.ok(!fs.existsSync(path.join(t.root, 'data', 'conn_dry.json')));
  const after = JSON.parse(fs.readFileSync(path.join(t.root, 'data', 'connectors.json'), 'utf8'));
  assert.deepEqual(after.datasets, []);
});

test('上限：行数与单元格长度直接拒绝', () => {
  const head = 'a\n';
  const many = head + Array.from({ length: lib.ROWS_MAX + 1 }, (_, i) => String(i)).join('\n');
  assert.throws(() => lib.parseSource(many, 'csv'), /行数超过上限/);
  const wide = 'c\n' + 'y'.repeat(10001);
  assert.throws(() => lib.parseSource(wide, 'csv'), /超过 10000 字符/);
});

test('.tsv 默认按制表符解析并记住分隔符', () => {
  const t = tmp();
  const src = path.join(t.root, 'n.tsv');
  fs.writeFileSync(src, '名称\t数量\n甲\t2\n');
  const r = lib.add({ name: 'tsv', file: src, root: t.root, home: t.home });
  assert.deepEqual(r.entry.fields, ['名称', '数量']);
  assert.equal(r.entry.delimiter, '\t');
  const cfg = lib.readConfig({ home: t.home });
  assert.equal(cfg.datasets[0].delimiter, '\t');
});
