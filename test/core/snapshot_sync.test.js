'use strict';
/* 快照归属与同步契约：
 * ① LOCAL / NETWORK 清单互斥、无重复、不含主机专属与模板；
 * ② manifest 摘要稳定、篡改/路径穿越被拒；
 * ③ 接收端先校验暂存树再原子替换；
 * ④ role.js 写入正确的刷新组开关与 sync.json。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..', '..');
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-sync-root-'));
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-sync-home-'));
process.env.OW_ROOT = fixture;
process.env.OW_HOME = home;
const sync = require('../../tools/sync/snapshot_sync');
const role = require('../../tools/sync/role');

function write(rel, text) {
  const fp = path.join(fixture, rel);
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  fs.writeFileSync(fp, text);
}

test('清单互斥、无重复、格式与主机专属隔离', () => {
  const local = sync.LOCAL_FILES, network = sync.NETWORK_FILES;
  [local, network].forEach(list => {
    assert.equal(new Set(list).size, list.length, '清单内有重复');
    list.forEach(f => {
      assert.match(f, /^data\/[A-Za-z0-9._-]+\.(js|json)$/);
      assert.ok(!f.endsWith('.example'));
    });
  });
  assert.deepEqual(local.filter(f => network.indexOf(f) >= 0), [], 'LOCAL 与 NETWORK 不得重叠');
  sync.HOST_ONLY.filter(f => !f.includes('*')).forEach(f => {
    assert.ok(local.indexOf(f) < 0 && network.indexOf(f) < 0, '主机专属文件不得进清单：' + f);
  });
  assert.ok(local.indexOf('data/wechat.js') >= 0);
  assert.ok(network.indexOf('data/dingtalk.js') >= 0);
  assert.ok(network.indexOf('data/data.js') < 0);
  assert.ok(sync.HOST_ONLY.indexOf('data/ledger/') >= 0, '统一账本目录须为主机专属');
});

test('role.js 切分：macbook 只留本地组，macmini 只留联网组', () => {
  const env = Object.assign({}, process.env, { OW_HOME: home, OW_ROOT: fixture });
  const dry = spawnSync(process.execPath, [path.join(root, 'tools/sync/role.js'), '--role', 'macbook', '--dry-run'], { env, encoding: 'utf8' });
  assert.equal(dry.status, 0, dry.stderr);
  assert.ok(!fs.existsSync(path.join(home, 'sync.json')), 'dry-run 不应落盘');

  const r1 = spawnSync(process.execPath, [path.join(root, 'tools/sync/role.js'), '--role', 'macbook', '--peer-root', fixture], { env, encoding: 'utf8' });
  assert.equal(r1.status, 0, r1.stderr);
  const sync1 = JSON.parse(fs.readFileSync(path.join(home, 'sync.json'), 'utf8'));
  assert.equal(sync1.role, 'macbook');
  assert.equal(sync1.peer.host, 'macmini');
  const cfg1 = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
  assert.equal(cfg1.refresh.groups.wechat, true);
  assert.equal(cfg1.refresh.groups.cases, true);
  assert.equal(cfg1.refresh.groups.cust, false);
  assert.equal(cfg1.refresh.groups.okr, false);
  role.LOCAL_GROUPS.forEach(g => assert.equal(cfg1.refresh.groups[g], true, g));
  role.NETWORK_GROUPS.filter(g => role.LOCAL_GROUPS.indexOf(g) < 0).forEach(g => assert.equal(cfg1.refresh.groups[g], false, g));

  const r2 = spawnSync(process.execPath, [path.join(root, 'tools/sync/role.js'), '--role', 'macmini'], { env, encoding: 'utf8' });
  assert.equal(r2.status, 0, r2.stderr);
  const cfg2 = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
  assert.equal(cfg2.refresh.groups.cust, true);
  assert.equal(cfg2.refresh.groups.dingtalk, true);
  assert.equal(cfg2.refresh.groups.wechat, false);
  assert.equal(cfg2.refresh.groups.cases, false);
});

test('manifest：摘要稳定、篡改与路径穿越被拒', () => {
  write('data/wechat.js', 'window.__WECHAT__={a:1};\n');
  write('data/wechat.json', '{"a":1}\n');
  write('data/wechat_qr.js', 'window.__WECHAT_QR__={};\n');
  const m1 = sync.buildManifest('macbook', { maxFileMb: 20 });
  const m2 = sync.buildManifest('macbook', { maxFileMb: 20 });
  assert.equal(m1.digest, m2.digest);
  assert.deepEqual(m1.files, ['data/wechat.js', 'data/wechat.json', 'data/wechat_qr.js']);
  assert.equal(sync.verifyManifest(m1), true);

  const bad = JSON.parse(JSON.stringify(m1));
  bad.hashes['data/wechat.js'] = '0'.repeat(64);
  assert.equal(sync.verifyManifest(bad), false);

  const evil = JSON.parse(JSON.stringify(m1));
  evil.files.push('../etc/passwd');
  evil.hashes['../etc/passwd'] = 'a'.repeat(64);
  assert.equal(sync.verifyManifest(evil), false);
});

test('parseJsonOut 容忍 ossutil 的进度/耗时尾巴', () => {
  assert.deepEqual(sync.parseJsonOut('0.12s elapsed\n{"a":1}\n0.34s elapsed\n'), { a: 1 });
  assert.equal(sync.parseJsonOut('no json'), null);
});

test('模板原样不参与同步（防占位覆盖对端真实快照）', () => {
  const fp = path.join(fixture, 'data/wechat_qr.js');
  const ex = fp + '.example';
  fs.copyFileSync(fp, ex);
  try {
    const m = sync.buildManifest('macbook', { maxFileMb: 20 });
    assert.ok(m.files.indexOf('data/wechat_qr.js') < 0, '模板原样不应进清单');
    assert.ok(m.files.indexOf('data/wechat.js') >= 0, '真实文件仍应在清单');
  } finally {
    fs.unlinkSync(ex);
  }
});

test('暂存树校验通过才原子替换，摘要不符不落盘', () => {
  write('data/wechat.js', 'new-content\n');
  const man = sync.buildManifest('macbook', { maxFileMb: 20 });
  const tmp = sync.tempDir();
  try {
    man.files.forEach(rel => {
      const fp = path.join(tmp, rel);
      fs.mkdirSync(path.dirname(fp), { recursive: true });
      fs.writeFileSync(fp, fs.readFileSync(path.join(fixture, rel)));
    });
    assert.equal(sync.verifyTree(tmp, man), '');
    fs.writeFileSync(path.join(tmp, 'data/wechat.js'), 'tampered\n');
    assert.match(sync.verifyTree(tmp, man), /摘要不一致/);
    fs.writeFileSync(path.join(tmp, 'data/wechat.js'), fs.readFileSync(path.join(fixture, 'data/wechat.js')));
    sync.applyTree(tmp, man);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('缺配置时 CLI 明确报错', () => {
  const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-sync-empty-'));
  const r = spawnSync(process.execPath, [path.join(root, 'tools/sync/snapshot_sync.js'), 'status'], {
    env: Object.assign({}, process.env, { OW_HOME: emptyHome, OW_ROOT: fixture }), encoding: 'utf8'
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /缺少或非法配置/);
});
