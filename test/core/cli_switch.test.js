'use strict';
/*
 * 同名 CLI 多安装手动切换（health 页接入管理）
 * 覆盖：候选枚举（config.resolveBins / scan.candidates）、bins 覆盖即「手动指定」、扫描段 candidates 契约、
 *      桥路由与页面装配、bins 白名单（注册表键可写、任意键拒绝）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const config = require(path.join(root, 'scripts', 'lib', 'config'));
const scan = require(path.join(root, 'scripts', 'lib', 'scan'));

/* 临时 HOME：childPath 的补充目录（~/.qoder/bin 等）跟着搬家，候选枚举才不被本机真实安装污染 */
function tmpHome(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-switch-'));
  const prev = { HOME: process.env.HOME, PATH: process.env.PATH };
  process.env.HOME = dir;
  t.after(() => {
    process.env.HOME = prev.HOME;
    process.env.PATH = prev.PATH;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}
/* 假 CLI：同目录下同名脚本，--version 输出给定版本 */
function fakeCli(dir, name, ver) {
  fs.mkdirSync(dir, { recursive: true });
  const fp = path.join(dir, name);
  fs.writeFileSync(fp, '#!/bin/sh\necho "' + name + ' ' + ver + '"\n', { mode: 0o755 });
  return fp;
}

test('resolveBins：PATH 内全部命中按序返回，realpath 软链别名折叠', t => {
  const home = tmpHome(t);
  const d1 = path.join(home, 'd1'), d2 = path.join(home, 'd2');
  const a = fakeCli(d1, 'sa-dup-cli', '1.0.0');
  const b = fakeCli(d2, 'sa-dup-cli', '2.0.0');
  fs.symlinkSync(a, path.join(d2, 'sa-dup-alias'));
  process.env.PATH = d1 + path.delimiter + d2;
  const list = config.resolveBins('sa-dup-cli');
  assert.deepEqual(list, [a, b], '两个目录都命中且按 PATH 顺序');
  assert.deepEqual(config.resolveBin('sa-dup-cli'), { resolved: a, exists: true }, 'resolveBin 仍取首个');
  assert.deepEqual(config.resolveBins('sa-not-exist-cli'), [], '未装返回空数组');
});

test('candidates：当前生效项排第一（bins 覆盖 ＞ PATH 首选），标 current 与来源标签', t => {
  const home = tmpHome(t);
  const d1 = path.join(home, '.qoder', 'bin'), d2 = path.join(home, '.qoderwork', 'bin');
  const native = fakeCli(d1, 'dws', '1.0.62');
  const shim = fakeCli(d2, 'dws', '1.0.23');
  process.env.PATH = d1 + path.delimiter + d2;

  const auto = scan.candidates({ k: 'dws', bin: 'dws' }, {});
  assert.equal(auto.length, 2);
  assert.deepEqual(auto.map(c => c.bin), [native, shim]);
  assert.deepEqual(auto.map(c => c.current), [true, false], '无覆盖时 PATH 首选生效');
  assert.deepEqual(auto.map(c => c.label), ['Qoder', 'QoderWork']);

  const pinned = scan.candidates({ k: 'dws', bin: 'dws' }, { bins: { dws: shim } });
  assert.deepEqual(pinned.map(c => c.bin), [shim, native], '手选路径置顶');
  assert.deepEqual(pinned.map(c => c.current), [true, false]);
});

test('scan 段契约：多安装出 candidates 与版本，pinned 区分手动指定', async t => {
  const home = tmpHome(t);
  const d1 = path.join(home, 'p1'), d2 = path.join(home, 'p2');
  const one = fakeCli(d1, 'dws', '1.0.62');
  const two = fakeCli(d2, 'dws', '1.0.23');
  process.env.PATH = d1 + path.delimiter + d2;

  const items = (await scan.scanClis({ bins: { dws: two } })).items;
  const dws = items.filter(i => i.k === 'dws')[0];
  assert.ok(dws, 'dws 已装即进扫描段');
  assert.equal(dws.bin, two, '生效项＝bins 覆盖');
  assert.equal(dws.pinned, true, 'bins 显式路径＝手动指定');
  assert.equal(dws.candidates.length, 2);
  assert.deepEqual(dws.candidates.map(c => c.current), [true, false]);
  for (const c of dws.candidates) assert.match(c.version || '', /dws 1\.0\./, '多安装逐项探版本');
  assert.deepEqual(dws.candidates.map(c => c.ver), ['1.0.23', '1.0.62'], '下拉用短版本号（覆盖项在前）');
  assert.match(dws.version || '', /1\.0\.23/, 'version 列跟当前生效项');

  const auto = (await scan.scanClis({ bins: { dws: 'dws' } })).items.filter(i => i.k === 'dws')[0];
  assert.equal(auto.bin, one, '裸命令名沿 PATH 取首选');
  assert.equal(auto.pinned, false, '裸命令名不算手动指定');
});

test('bins 白名单：注册表 CLI 键可写（供切换落盘），任意键仍拒绝', () => {
  const ok = config.sanitize({ bins: { dws: '/tmp/dws', kubectl: '/tmp/kubectl' } });
  assert.equal(ok.bins.dws, '/tmp/dws');
  assert.equal(ok.bins.kubectl, '/tmp/kubectl', 'CLI_MARKET 键也须可写，否则市场 CLI 切换落不了盘');
  const bad = config.sanitize({ bins: { 'evil-key': '/tmp/x', dws: '/tmp/dws' } });
  assert.equal(bad.bins['evil-key'], undefined, '未登记键拒绝');
  assert.equal(bad.bins.dws, '/tmp/dws', '合法键不受影响');
  assert.equal(config.sanitize({ bins: { dws: '' } }).bins.dws, '', '空串＝恢复自动（保留清覆盖语义）');
});

test('桥装配：POST /cli/switch 路由、ACTIONS 收录、候选校验与页面下拉齐备', () => {
  const bridge = fs.readFileSync(path.join(root, 'scripts', 'bridge.js'), 'utf8');
  assert.match(bridge, /case 'POST \/cli\/switch': return locked\(req, res, 'cli-switch'/, '路由未装配');
  assert.match(bridge, /'health', 'cli-switch', 'health-renew'/, 'ACTIONS 须收录 cli-switch 且不破坏相邻断言');
  assert.match(bridge, /bin 不在本机扫描候选内/, '桥侧须校验候选路径');
  assert.match(bridge, /config\.save\(\{ bins: \{ \[k\]: bin \} \}\)/, '切换须落 config.bins');
  const page = fs.readFileSync(path.join(root, 'assets', 'pages', 'health.js'), 'utf8');
  assert.match(page, /data-cli-bin=/, '接入管理缺下拉');
  assert.match(page, /S\.bridge\.post\('\/cli\/switch'/, '页面未接切换动作');
  assert.match(page, /自动（PATH 首选/, '手动指定时须能恢复自动');
});
