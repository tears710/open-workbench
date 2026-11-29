'use strict';
/* T3.5：atomicWrite（tmp 带 pid）与刷新锁（存活检测 / 死进程接管 / 不误删他人锁） */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const util = require('../../scripts/lib/util');

test('atomicWrite: 写入正确内容且无 tmp 残留', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'util-test-'));
  const fp = path.join(dir, 'snap.js');
  util.atomicWrite(fp, 'window.__X__ = 1;\n');
  assert.equal(fs.readFileSync(fp, 'utf8'), 'window.__X__ = 1;\n');
  assert.deepEqual(fs.readdirSync(dir), ['snap.js']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('acquireLock: 无人持锁可获取，本进程重复获取放行，释放后删除', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'util-test-'));
  const fp = path.join(dir, '.refresh.lock');
  assert.equal(util.acquireLock(fp).ok, true);
  assert.equal(util.acquireLock(fp).ok, true);
  assert.equal(JSON.parse(fs.readFileSync(fp, 'utf8')).pid, process.pid);
  util.releaseLock(fp);
  assert.equal(fs.existsSync(fp), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('acquireLock: 活进程持锁拒绝并带 holder；进程死后自动接管', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'util-test-'));
  const fp = path.join(dir, '.refresh.lock');
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  await new Promise(r => child.on('spawn', r));
  fs.writeFileSync(fp, JSON.stringify({ pid: child.pid, startedAt: '2026-01-01T00:00:00Z' }));
  const denied = util.acquireLock(fp);
  assert.equal(denied.ok, false);
  assert.equal(denied.holder.pid, child.pid);
  child.kill('SIGKILL');
  await new Promise(r => child.on('exit', r));
  const taken = util.acquireLock(fp);
  assert.equal(taken.ok, true);
  assert.equal(JSON.parse(fs.readFileSync(fp, 'utf8')).pid, process.pid);
  util.releaseLock(fp);
  assert.equal(fs.existsSync(fp), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('releaseLock: 他人（含死进程残留）的锁不误删', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'util-test-'));
  const fp = path.join(dir, '.refresh.lock');
  fs.writeFileSync(fp, JSON.stringify({ pid: 2147483646, startedAt: 'x' }));
  util.releaseLock(fp);
  assert.equal(fs.existsSync(fp), true);
  fs.rmSync(dir, { recursive: true, force: true });
});
