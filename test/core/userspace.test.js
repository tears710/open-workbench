'use strict';
/* 用户空间切换：A → B → A 数据完整；无归档时铺 .example 占位；归档文件 0600 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-us-home-'));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-us-root-'));
process.env.OW_HOME = home;
const userspace = require('../../scripts/lib/userspace');

const rd = rel => fs.readFileSync(path.join(root, rel), 'utf8');
const wr = (rel, s) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), s); };
const OKR = path.join('data', 'okr.json');
const PPL = path.join('data', 'ppl.js');
const RAW = path.join('tools', 'inbox', 'okr_raw_cache.json');
const CMAP = path.join('tools', 'cust_map.json');

test.before(() => {
  wr(path.join('data', 'okr.json.example'), '{"placeholder":true}');
  wr(path.join('data', 'ppl.js.example'), 'window.__PPL__ = {"placeholder":true};');
  wr(OKR, JSON.stringify({ user: { openId: 'A001' }, who: 'A' }));
  wr(PPL, 'window.__PPL__ = {"who":"A"};');
  wr(RAW, '{"raw":"A"}');
  wr(CMAP, '{"map":"A"}');
});
test.after(() => {
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
});

test('first login claims snapshots whose okr.json belongs to the user', () => {
  const r = userspace.swapTo({ empId: 'A001', nick: '甲' }, { root });
  assert.equal(r.action, 'claim');
  assert.equal(userspace.readOwner(root).empId, 'A001');
  assert.equal(JSON.parse(rd(OKR)).who, 'A');
});

test('switching to a user without archive lays down placeholders and drops extras', () => {
  const r = userspace.swapTo({ empId: 'B002', nick: '乙' }, { root });
  assert.equal(r.action, 'swap');
  assert.equal(r.from, 'A001');
  assert.equal(r.hasArchive, false);
  assert.equal(JSON.parse(rd(OKR)).placeholder, true);
  assert.match(rd(PPL), /placeholder/);
  assert.ok(!fs.existsSync(path.join(root, RAW)));
  assert.ok(!fs.existsSync(path.join(root, CMAP)), '无归档时上一用户的配置模板必须移除，不得泄漏');
  assert.ok(fs.existsSync(path.join(home, 'users', 'A001', 'snapshots', CMAP)), '配置模板先归档');
  assert.equal(userspace.readOwner(root).empId, 'B002');
  const arc = path.join(home, 'users', 'A001', 'snapshots', OKR);
  assert.equal(fs.statSync(arc).mode & 0o777, 0o600);
});

test('switching back restores A intact and archives B', () => {
  wr(OKR, JSON.stringify({ user: { openId: 'B002' }, who: 'B' }));
  const r = userspace.swapTo({ empId: 'A001', nick: '甲' }, { root });
  assert.equal(r.action, 'swap');
  assert.equal(r.hasArchive, true);
  assert.equal(JSON.parse(rd(OKR)).who, 'A');
  assert.equal(rd(PPL), 'window.__PPL__ = {"who":"A"};');
  assert.equal(rd(RAW), '{"raw":"A"}');
  assert.equal(rd(CMAP), '{"map":"A"}');
  const bArc = path.join(home, 'users', 'B002', 'snapshots', OKR);
  assert.equal(JSON.parse(fs.readFileSync(bArc, 'utf8')).who, 'B');
});

test('same user is a no-op; listUsers / removeUser guard the active user', () => {
  assert.equal(userspace.swapTo({ empId: 'A001' }, { root }).action, 'same');
  const list = userspace.listUsers('A001', root);
  assert.deepEqual(list.map(u => u.empId).sort(), ['A001', 'B002']);
  assert.ok(list.find(u => u.empId === 'A001').ownsWorkspace);
  assert.throws(() => userspace.removeUser('A001', 'A001'), /当前登录用户/);
  assert.equal(userspace.removeUser('B002', 'A001'), true);
  assert.ok(!fs.existsSync(path.join(home, 'users', 'B002')));
  assert.throws(() => userspace.swapTo({ empId: '../x' }, { root }), /工号/);
});
