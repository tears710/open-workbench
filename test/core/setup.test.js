'use strict';
/* T4.1 setup.js 非交互配置 CLI：get/set/feature/probes/entries 子命令、白名单校验、doctor 自动物化。
 * 必须同时隔离 OW_HOME（配置文件）与 OW_ROOT（doctor 物化落点 data/_caps.js、_site.js）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..', '..');
let home, sroot;

function setup(args) {
  return spawnSync(process.execPath, [path.join(root, 'scripts', 'setup.js')].concat(args), {
    encoding: 'utf8',
    env: Object.assign({}, process.env, { OW_HOME: home, OW_ROOT: sroot }),
    timeout: 90000
  });
}
function jout(r) { return JSON.parse(r.stdout.trim().split('\n').pop()); }

test.before(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-home-'));
  sroot = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-root-'));
  fs.mkdirSync(path.join(sroot, 'data'), { recursive: true });
});
test.after(() => {
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(sroot, { recursive: true, force: true });
});

test('get: 默认配置全量输出，点路径取值，未知键报错', () => {
  const all = jout(setup(['get']));
  assert.equal(all.ok, true);
  assert.equal(typeof all.config.bins, 'object');
  const one = jout(setup(['get', 'browser.chromeProfile']));
  assert.equal(one.value, 'Default');
  const miss = jout(setup(['get', 'nosuch.key']));
  assert.equal(miss.ok, false);
});

test('set: bins 白名单键可写，未知键/未知段拒绝，写后 doctor 物化到 OW_ROOT/data', () => {
  const bad = jout(setup(['set', 'bins.nosuchbin', '/x']));
  assert.equal(bad.ok, false);
  assert.match(bad.error, /未知 bins 键/);
  const badSeg = jout(setup(['set', 'root.password', 'h4x']));
  assert.equal(badSeg.ok, false, '非白名单段必须拒绝');
  const ok = jout(setup(['set', 'bins.python3', '/opt/py/bin/python3']));
  assert.equal(ok.ok, true);
  assert.equal(ok.doctor.ok, true);
  const cfg = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
  assert.equal(cfg.bins.python3, '/opt/py/bin/python3');
  assert.ok(fs.existsSync(path.join(sroot, 'data', '_caps.js')), 'doctor 必须把 _caps.js 物化到 OW_ROOT');
  assert.ok(fs.existsSync(path.join(sroot, 'data', '_site.js')), 'doctor 必须把 _site.js 物化到 OW_ROOT');
});

test('feature: 已知 id 可 on/off/auto，未知 id 报错并列出可选；features 整段替换语义下多次设置共存', () => {
  const bad = jout(setup(['feature', 'nosuch', 'off']));
  assert.equal(bad.ok, false);
  assert.match(bad.error, /未知能力 id/);
  assert.match(bad.error, /okr/);
  assert.equal(jout(setup(['feature', 'kb', 'off'])).ok, true);
  assert.equal(jout(setup(['feature', 'cases', 'on'])).ok, true);
  const cfg = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
  assert.deepEqual(cfg.features, { kb: 'off', cases: 'on' }, '第二次设置不得抹掉第一次');
});

test('probes: add 计入并反映到 doctor，占用内置键被拒，remove 生效', () => {
  const add = jout(setup(['probes', 'add', JSON.stringify({ k: 'wikix', name: '团队 Wiki', url: 'https://wiki.example.com', ms: 2000 })]));
  assert.equal(add.ok, true);
  assert.equal(add.count, 1);
  const builtin = jout(setup(['probes', 'add', JSON.stringify({ k: 'crd', url: 'https://x.example.com' })]));
  assert.equal(builtin.ok, false, '内置健康键不可占用');
  const rm = jout(setup(['probes', 'remove', 'wikix']));
  assert.equal(rm.ok, true);
  assert.equal(rm.count, 0);
  const rm2 = jout(setup(['probes', 'remove', 'ghost']));
  assert.equal(rm2.ok, false);
});

test('entries: add 落盘（清洗后结构），remove 按 g 删除', () => {
  const add = jout(setup(['entries', 'add', JSON.stringify({ g: '个人', links: [{ t: 'ATA', url: 'https://ata.atatech.org', d: '技术社区' }] })]));
  assert.equal(add.ok, true);
  const cfg = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
  assert.equal(cfg.entries[0].g, '个人');
  assert.equal(cfg.entries[0].links[0].t, 'ATA');
  const rm = jout(setup(['entries', 'remove', '个人']));
  assert.equal(rm.ok, true);
  assert.equal(rm.count, 0);
});

test('错误用法输出 usage 且 exitCode=1', () => {
  const r = setup(['frobnicate']);
  const j = jout(r);
  assert.equal(j.ok, false);
  assert.ok(j.usage && j.usage.includes('setup.js'));
  assert.equal(r.status, 1);
});
