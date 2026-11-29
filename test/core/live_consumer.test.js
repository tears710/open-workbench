/* T2.2：钉钉事件消费者监督者（scripts/lib/live/consumer.js） */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const consumerMod = require('../../scripts/lib/live/consumer');

function tmpdir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function fakeChild(pid) {
  const c = new EventEmitter();
  c.pid = pid;
  c.stdout = new EventEmitter();
  c.stderr = new EventEmitter();
  c.signals = [];
  c.kill = sig => { c.signals.push(sig); return true; };
  return c;
}
function fakeTimers() {
  const list = [];
  return {
    list,
    set: (fn, ms) => { const id = list.length + 1; list.push({ id, fn, ms }); return id; },
    clear: id => { const i = list.findIndex(x => x.id === id); if (i >= 0) list.splice(i, 1); }
  };
}
function feed(child, stream, text) { child[stream].emit('data', Buffer.from(text)); }

test('消费者监督者：mode off / OW_EVENTS_HOST=off → 不拉起；不需 dws 二进制', t => {
  const dir = tmpdir(t, 'cons-off-');
  let spawns = 0;
  const mk = cfg => consumerMod.create({
    root: dir, cfg,
    spawnFn: () => { spawns++; return fakeChild(1); },
    setTimeoutFn: fakeTimers().set, clearTimeoutFn: () => {}
  });
  assert.equal(mk({ dingtalkEvents: { mode: 'off' } }).start(), false, 'mode off 不启动');
  assert.equal(mk({}).start(), true, '默认启动（消费者只看文件，不依赖 dws）');
  process.env.OW_EVENTS_HOST = 'off';
  try {
    assert.equal(mk({}).start(), false, '环境开关整体关停');
  } finally { delete process.env.OW_EVENTS_HOST; }
  assert.equal(spawns, 1);
});

test('消费者监督者：spawn 参数指向用户空间 events/state/output；退出监督重启；SIGTERM 停机', t => {
  const dir = tmpdir(t, 'cons-');
  const timers = fakeTimers();
  const seen = { spawns: [], children: [] };
  const mgr = consumerMod.create({
    root: dir, cfg: {},
    envFn: () => ({ OW_X: '1' }),
    spawnFn: (cmd, args, opts) => {
      seen.spawns.push({ cmd, args, opts });
      const c = fakeChild(61 + seen.children.length);
      seen.children.push(c);
      return c;
    },
    setTimeoutFn: timers.set, clearTimeoutFn: timers.clear
  });
  assert.equal(mgr.start(), true);
  const sp = seen.spawns[0];
  assert.equal(sp.cmd, process.execPath);
  const scriptIdx = sp.args.findIndex(a => a.endsWith('dingtalk_realtime_todo.js'));
  assert.equal(scriptIdx, 0, '跑的是消费者脚本（首个参数）');
  assert.equal(sp.args[1], 'watch', 'watch 子命令');
  assert.ok(sp.args.includes(path.join(dir, 'data', 'dingtalk-events')), 'events 目录随 OW_ROOT 隔离');
  assert.ok(sp.args.includes(path.join(dir, 'data', 'dingtalk-realtime.state.json')), 'state 文件随 OW_ROOT 隔离');
  assert.equal(sp.opts.env.OW_X, '1', '子进程注入桥环境');
  assert.ok(mgr.state().running);

  /* stdout 摘要行计数（watch 退出摘要 / 兜底轮询输出） */
  feed(seen.children[0], 'stdout', '{"ok":true,"signal":"SIGTERM"}\n');
  assert.equal(mgr.state().processedEvents, 1);

  /* stderr 进 lastError */
  feed(seen.children[0], 'stderr', 'process_once_error: bad json\n');
  assert.match(mgr.state().lastError, /bad json/);

  seen.children[0].emit('exit', 1, null);
  assert.equal(mgr.state().running, false);
  assert.equal(timers.list.length, 1, '意外退出排监督重启');
  assert.equal(timers.list[0].ms, 2000, '首次重启退避 2s');
  assert.equal(mgr.state().crashes, 1);

  timers.list[0].fn();
  assert.equal(mgr.state().running, true, '重启后恢复');
  assert.equal(seen.children.length, 2);

  mgr.stop();
  assert.deepEqual(seen.children[1].signals, ['SIGTERM'], 'stop 只发 SIGTERM（契约禁 kill -9）');
  assert.equal(timers.list.length, 0, 'stop 清掉重启定时器');
  seen.children[1].emit('exit', 0, 'SIGTERM');
  assert.equal(mgr.state().running, false);
  assert.equal(timers.list.length, 0, '主动停机不触发重启');
});
