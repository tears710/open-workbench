'use strict';
/* Skill 分发契约：安装 / 幂等 / 版本过期 / 修改保护 / 卸载回收 / 产物包安装。全程临时目录，不碰用户主目录。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const skillpack = require('../../scripts/lib/skillpack');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-skillpack-'));
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

function mkSource(version) {
  const dir = fs.mkdtempSync(path.join(TMP, 'src-'));
  fs.writeFileSync(path.join(dir, 'SKILL.md'), [
    '---',
    'name: open-workbench',
    'description: 工作台部署与诊断',
    '---',
    '',
    '# Open Workbench ' + (version || '2.0.0')
  ].join('\n'));
  fs.mkdirSync(path.join(dir, 'references'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'references', 'a.md'), 'ref ' + (version || '2.0.0'));
  return dir;
}

test('安装：写入技能目录与元数据，重复安装幂等', () => {
  const src = mkSource('2.0.0');
  const dest = path.join(TMP, 'skills-a');
  const r = skillpack.install({ source: src, dest, version: '2.0.0' });
  assert.equal(r.ok, true);
  assert.equal(r.action, 'created');
  assert.equal(fs.existsSync(path.join(dest, 'open-workbench', 'SKILL.md')), true);
  assert.equal(fs.existsSync(path.join(dest, 'open-workbench', 'references', 'a.md')), true);
  const meta = skillpack.readMeta(path.join(dest, 'open-workbench'));
  assert.equal(meta.version, '2.0.0');
  assert.match(meta.digest, /^[0-9a-f]{64}$/);

  const again = skillpack.install({ source: src, dest, version: '2.0.0' });
  assert.equal(again.action, 'unchanged');
  assert.equal(skillpack.treeDigest(path.join(dest, 'open-workbench')), meta.digest);
});

test('状态：识别可升级；同版本不标 outdated', () => {
  const src = mkSource('2.0.0');
  const dest = path.join(TMP, 'skills-b');
  skillpack.install({ source: src, dest, version: '2.0.0' });
  const same = skillpack.status({ dest, version: '2.0.0' });
  assert.equal(same.summary.total, 1);
  assert.equal(same.installed[0].outdated, false);
  const newer = skillpack.status({ dest, version: '2.1.0' });
  assert.equal(newer.installed[0].outdated, true);
  assert.equal(newer.summary.outdated, 1);
});

test('保护：目标非本工具管理 / 安装后被修改，默认拒绝，force 放行', () => {
  const src = mkSource('2.0.0');
  const dest = path.join(TMP, 'skills-c');
  fs.mkdirSync(path.join(dest, 'open-workbench'), { recursive: true });
  fs.writeFileSync(path.join(dest, 'open-workbench', 'SKILL.md'), 'user owned');
  const blocked = skillpack.install({ source: src, dest, version: '2.0.0' });
  assert.equal(blocked.ok, false);
  assert.match(blocked.reason, /不是本工具安装/);
  assert.equal(skillpack.install({ source: src, dest, version: '2.0.0', force: true }).action, 'updated');

  const target = path.join(dest, 'open-workbench', 'references', 'a.md');
  fs.writeFileSync(target, 'locally edited');
  const stale = skillpack.install({ source: src, dest, version: '2.1.0' });
  assert.equal(stale.ok, false);
  assert.match(stale.reason, /修改过/);
  const forced = skillpack.install({ source: src, dest, version: '2.1.0', force: true });
  assert.equal(forced.action, 'updated');
  assert.equal(fs.readFileSync(target, 'utf8'), 'ref 2.0.0', 'force 覆盖回来源内容');
  assert.equal(skillpack.status({ dest, version: '2.1.0' }).installed[0].outdated, false);
});

test('版本：已装高于目标时拒绝降级，force 放行', () => {
  const src = mkSource('2.0.0');
  const dest = path.join(TMP, 'skills-ver');
  skillpack.install({ source: src, dest, version: '2.1.0' });
  const down = skillpack.install({ source: src, dest, version: '2.0.0' });
  assert.equal(down.ok, false);
  assert.match(down.reason, /拒绝降级/);
  assert.equal(skillpack.readMeta(path.join(dest, 'open-workbench')).version, '2.1.0');
  const forced = skillpack.install({ source: src, dest, version: '2.0.0', force: true });
  assert.equal(forced.action, 'updated');
  assert.equal(skillpack.readMeta(path.join(dest, 'open-workbench')).version, '2.0.0');
});

test('暂存目录：失败不留半成品；.ow-stage-* 不参与状态', () => {
  const dest = path.join(TMP, 'skills-stage');
  const fake = path.join(dest, '.ow-stage-123');
  fs.mkdirSync(fake, { recursive: true });
  fs.writeFileSync(path.join(fake, 'SKILL.md'), '---\nname: ghost\ndescription: x\n---\n');
  fs.writeFileSync(path.join(fake, '.open-workbench.json'), JSON.stringify({ schemaVersion: 1, name: 'ghost', version: '2.0.0', digest: 'x' }));
  assert.deepEqual(skillpack.status({ dest, version: '2.0.0' }).installed, []);

  const src = mkSource('2.0.0');
  const orig = fs.cpSync;
  fs.cpSync = () => { throw new Error('磁盘满'); };
  try {
    assert.throws(() => skillpack.install({ source: src, dest, version: '2.0.0' }), /安装失败：磁盘满/);
  } finally {
    fs.cpSync = orig;
  }
  const leftovers = fs.readdirSync(dest).filter(n => n.indexOf('.ow-stage-') === 0);
  assert.deepEqual(leftovers, ['.ow-stage-123'], '新失败不得残留暂存目录（已有目录保持原样）');
});

test('dry-run 不落盘；卸载移入回收目录而非删除', () => {
  const src = mkSource('2.0.0');
  const dest = path.join(TMP, 'skills-d');
  const plan = skillpack.install({ source: src, dest, version: '2.0.0', dryRun: true });
  assert.equal(plan.action, 'created');
  assert.equal(fs.existsSync(path.join(dest, 'open-workbench')), false, 'dry-run 不写入');

  skillpack.install({ source: src, dest, version: '2.0.0' });
  const dry = skillpack.uninstall({ dest, name: 'open-workbench', dryRun: true });
  assert.equal(dry.action, 'uninstalled');
  assert.equal(fs.existsSync(path.join(dest, 'open-workbench')), true, 'dry-run 不移动');

  const r = skillpack.uninstall({ dest, name: 'open-workbench' });
  assert.equal(r.ok, true);
  assert.equal(fs.existsSync(path.join(dest, 'open-workbench')), false);
  assert.equal(fs.existsSync(r.moved), true, '回收目录保留内容');
  assert.equal(fs.existsSync(path.join(dest, '.open-workbench-trash')), true);
  assert.match(skillpack.uninstall({ dest, name: 'open-workbench' }).reason, /未安装/);
});

test('产物包安装：从 skill tar.gz 解出并安装', () => {
  const src = mkSource('2.0.0');
  const pack = fs.mkdtempSync(path.join(TMP, 'pack-'));
  const top = path.join(pack, 'open-workbench-skill');
  fs.mkdirSync(top, { recursive: true });
  fs.cpSync(src, path.join(top, 'skill'), { recursive: true });
  const tar = path.join(TMP, 'skill.tar.gz');
  const r = spawnSync('tar', ['-czf', tar, '-C', pack, 'open-workbench-skill'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);

  const unpacked = skillpack.unpackSource(tar);
  try {
    assert.equal(fs.existsSync(path.join(unpacked.dir, 'SKILL.md')), true);
    const dest = path.join(TMP, 'skills-e');
    const installed = skillpack.install({ source: unpacked.dir, dest, version: '2.0.0' });
    assert.equal(installed.action, 'created');
  } finally {
    unpacked.cleanup();
  }
});

test('非法来源与非法技能名被拒绝', () => {
  const empty = fs.mkdtempSync(path.join(TMP, 'empty-'));
  assert.throws(() => skillpack.inspectSource(empty), /缺 SKILL\.md/);
  const bad = fs.mkdtempSync(path.join(TMP, 'bad-'));
  fs.writeFileSync(path.join(bad, 'SKILL.md'), '---\nname: Bad Name\ndescription: x\n---\n');
  assert.throws(() => skillpack.inspectSource(bad), /技能名不合法/);
  assert.throws(() => skillpack.uninstall({ dest: path.join(TMP, 'x'), name: '../etc' }), /技能名不合法/);
});
