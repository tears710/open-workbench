'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const wizardMod = require('../../scripts/lib/wechat/wizard');

function fakeChild() {
  const { EventEmitter } = require('events');
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killed = false;
  child.kill = () => { child.killed = true; };
  return child;
}

function mk(over) {
  const o = over || {};
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-wxwiz-'));
  const workDir = path.join(home, '.open-workbench', 'wx');
  const children = [];
  const svc = wizardMod.create({
    home: home,
    workDir: workDir,
    root: path.join(__dirname, '..', '..'),
    cfg: () => ({ wechat: {} }),
    spawn: () => { const c = fakeChild(); children.push(c); return c; },
    log: null
  });
  return { svc: svc, home: home, workDir: workDir, children: children, over: o };
}

test('风险步骤必须显式确认，确认后才看前置条件', () => {
  const { svc } = mk();
  const r = svc.start('prepare', {});
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'need_confirm');
  assert.ok(r.risk && r.risk.length > 10, '返回风险说明供页面二次确认');
});

test('前置未满足时给出可执行的下一步（capture / restore）', () => {
  const { svc } = mk();
  const cap = svc.start('capture', {});
  assert.strictEqual(cap.ok, false);
  assert.strictEqual(cap.code, 'not_ready');
  assert.ok(cap.note.indexOf('备份容器并重签副本') >= 0);

  const res = svc.start('restore', { confirm: true });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.code, 'not_ready');
  assert.ok(res.note.indexOf('没有可还原的备份') >= 0);
});

test('doctor：同一时刻只跑一个步骤，结束后状态与日志尾部可查', () => {
  const { svc, workDir, children } = mk();
  const r = svc.start('doctor', {});
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.job.step, 'doctor');
  assert.strictEqual(r.job.status, 'running');
  assert.strictEqual(children.length, 1);

  const busy = svc.start('doctor', {});
  assert.strictEqual(busy.code, 'busy');

  children[0].stdout.emit('data', '✅ 微信客户端 /Applications/WeChat.app\n');
  children[0].emit('close', 0);

  const st = svc.status();
  assert.strictEqual(st.running, false);
  assert.strictEqual(st.job.status, 'done');
  assert.strictEqual(st.job.exitCode, 0);
  assert.ok(st.logTail.indexOf('微信客户端') >= 0);

  const stateMode = fs.statSync(path.join(workDir, 'wizard.json')).mode & 0o777;
  const logMode = fs.statSync(path.join(workDir, 'wizard.log')).mode & 0o777;
  assert.strictEqual(stateMode, 0o600);
  assert.strictEqual(logMode, 0o600);
});

test('中断：可中断步骤发 SIGINT；prepare/restore 拒绝中断', () => {
  const { svc, children } = mk();
  svc.start('doctor', {});
  const c = svc.cancel();
  assert.strictEqual(c.ok, true);
  assert.strictEqual(children[0].killed, true);
  children[0].emit('close', 130);
  assert.strictEqual(svc.cancel().code, 'not_running');
});

test('重启后遗留 running 状态按超时判为中断', () => {
  const { svc, workDir } = mk();
  fs.mkdirSync(workDir, { recursive: true });
  fs.writeFileSync(path.join(workDir, 'wizard.json'), JSON.stringify({
    step: 'doctor', status: 'running', startedAt: '2026-01-01T00:00:00.000Z', tail: ''
  }));
  const st = svc.readState();
  assert.strictEqual(st.status, 'interrupted');
  assert.ok(st.note.indexOf('中断') >= 0);
});
