'use strict';
/* 插件市场 CLI：参数、清单校验、安装/启停/卸载闭环（临时 OW_HOME）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cli = require('../../../scripts/plugins');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-plugins-root-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-plugins-home-'));
  const write = (rel, body) => {
    const fp = path.join(root, rel);
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    fs.writeFileSync(fp, body);
  };
  write('package.json', JSON.stringify({ name: 'fixture', version: '2.0.0' }));
  write('plugins/demo/plugin.json', JSON.stringify({
    schema: 1, id: 'demo', name: '演示包', version: '1.0.0', description: 'fixture',
    pages: [{ id: 'demo', file: 'demo.html', entry: 'pages/demo.html', t: '演示', ico: '◇', module: 'knowledge' }],
    data: [{ name: 'seed', file: 'data/seed.json' }]
  }));
  write('plugins/demo/pages/demo.html', '<!DOCTYPE html><title>demo</title>');
  write('plugins/demo/data/seed.json', '{"ok":true}\n');
  return { root, home };
}

function run(argv) {
  const out = [];
  const code = cli.main(argv, { log: s => out.push(String(s)), error: s => out.push(String(s)) });
  return { code, text: out.join('\n') };
}

test('参数：子命令、id、开关与容错', () => {
  assert.equal(cli.parseArgs(['list']).cmd, 'list');
  const a = cli.parseArgs(['install', 'demo', '--force', '--dry-run', '--home', '/tmp/h', '--root', '/tmp/r']);
  assert.equal(a.id, 'demo');
  assert.ok(a.force && a.dryRun);
  assert.equal(a.home, '/tmp/h');
  assert.equal(a.root, '/tmp/r');
  assert.equal(cli.parseArgs(['enable', 'x']).id, 'x');
  assert.throws(() => cli.parseArgs(['bogus']), /未知子命令/);
  assert.throws(() => cli.parseArgs(['install']), /缺少插件 id/);
  assert.throws(() => cli.parseArgs(['list', '--nope']), /未知参数/);
  assert.throws(() => cli.parseArgs(['list', 'a', 'b']), /多余参数/);
});

test('validate：清单与文件齐全时通过，坏清单返回非零', () => {
  const f = fixture();
  const ok = run(['validate', '--root', f.root, '--home', f.home]);
  assert.equal(ok.code, 0);
  assert.match(ok.text, /demo@1\.0\.0 · 1 页 · 1 数据集/);

  fs.writeFileSync(path.join(f.root, 'plugins', 'demo', 'plugin.json'), JSON.stringify({ schema: 9, id: 'demo' }));
  const bad = run(['validate', '--root', f.root, '--home', f.home]);
  assert.equal(bad.code, 1);
  assert.match(bad.text, /schema 必须为 1/);
});

test('list → install → disable/enable → uninstall 闭环', () => {
  const f = fixture();
  const opts = ['--root', f.root, '--home', f.home];

  const before = run(['list', '--json'].concat(opts));
  assert.equal(before.code, 0);
  const data = JSON.parse(before.text);
  assert.equal(data.summary.total, 1);
  assert.equal(data.summary.installed, 0);

  const inst = run(['install', 'demo'].concat(opts));
  assert.equal(inst.code, 0, inst.text);
  assert.ok(fs.existsSync(path.join(f.home, 'plugins', 'demo', '.open-workbench.json')));
  assert.ok(fs.existsSync(path.join(f.home, 'plugins', 'demo', 'pages', 'demo.html')));

  const again = run(['install', 'demo'].concat(opts));
  assert.equal(again.code, 0);
  assert.match(again.text, /unchanged/);

  assert.equal(run(['disable', 'demo'].concat(opts)).code, 0);
  let cur = JSON.parse(run(['list', '--json'].concat(opts)).text);
  assert.equal(cur.packs[0].enabled, false);
  assert.equal(run(['enable', 'demo'].concat(opts)).code, 0);
  cur = JSON.parse(run(['list', '--json'].concat(opts)).text);
  assert.equal(cur.packs[0].enabled, true);

  const un = run(['uninstall', 'demo'].concat(opts));
  assert.equal(un.code, 0, un.text);
  assert.ok(!fs.existsSync(path.join(f.home, 'plugins', 'demo')));
  const trash = path.join(f.home, 'plugins', '.trash');
  assert.equal(fs.readdirSync(trash).length, 1);
});

test('未知插件与缺失安装态返回非零', () => {
  const f = fixture();
  const opts = ['--root', f.root, '--home', f.home];
  assert.equal(run(['install', 'nope'].concat(opts)).code, 1);
  assert.equal(run(['disable', 'demo'].concat(opts)).code, 1);
  assert.equal(run(['uninstall', 'demo'].concat(opts)).code, 1);
  assert.equal(run(['validate', 'nope'].concat(opts)).code, 1);
});
