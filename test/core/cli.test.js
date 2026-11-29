'use strict';
/* 统一 CLI 入口：版本、帮助、未知命令、子命令透传 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const CLI = path.join(ROOT, 'bin', 'open-workbench.js');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

function run(args) {
  return spawnSync(process.execPath, [CLI].concat(args), { cwd: ROOT, encoding: 'utf8' });
}

test('CLI：--version 输出 package.json 版本', () => {
  const r = run(['--version']);
  assert.strictEqual(r.status, 0);
  assert.strictEqual(r.stdout.trim(), pkg.version);
});

test('CLI：无参数或 --help 打印用法并成功退出', () => {
  for (const args of [[], ['--help']]) {
    const r = run(args);
    assert.strictEqual(r.status, 0);
    assert.match(r.stdout, /用法：open-workbench/);
    for (const cmd of ['serve', 'bridge', 'doctor', 'update', 'release', 'skill']) {
      assert.match(r.stdout, new RegExp('\\b' + cmd + '\\b'));
    }
  }
});

test('CLI：未知命令给出用法并非零退出', () => {
  const r = run(['nope']);
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stderr, /未知命令：nope/);
});

test('CLI：子命令透传参数（skill status --json）', () => {
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-cli-'));
  const r = run(['skill', 'status', '--dest', dest, '--json']);
  assert.strictEqual(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.dest, dest);
  fs.rmSync(dest, { recursive: true, force: true });
});

test('CLI：--from 产物包按文件名取版本', () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-cli-ver-'));
  try {
    const skillDir = path.join(work, 'pack', 'open-workbench-skill', 'skill');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: open-workbench\ndescription: 测试\n---\n');
    const tar = path.join(work, 'open-workbench-skill-9.9.9.tar.gz');
    const t = spawnSync('tar', ['-czf', tar, '-C', path.join(work, 'pack'), 'open-workbench-skill'], { encoding: 'utf8' });
    assert.strictEqual(t.status, 0, t.stderr);

    const dest = path.join(work, 'dest');
    const r = run(['skill', 'install', '--dest', dest, '--from', tar, '--json']);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(JSON.parse(r.stdout).version, '9.9.9');
    const meta = JSON.parse(fs.readFileSync(path.join(dest, 'open-workbench', '.open-workbench.json'), 'utf8'));
    assert.strictEqual(meta.version, '9.9.9');
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});
