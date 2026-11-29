/* T2.1：钉钉事件宿主（tools/fetch/dingtalk_event_host.js）与桥侧监督者（scripts/lib/live/host.js） */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const hostMod = require('../../tools/fetch/dingtalk_event_host');
const managerMod = require('../../scripts/lib/live/host');

function tmpdir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/* 最小假子进程：stdout/stderr 为 EventEmitter，可喂行；exit/kill 可手动触发 */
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
function feedJson(child, stream, objs) {
  for (const o of objs) feed(child, stream, JSON.stringify(o) + '\n');
}

test('retryAfterMs：retry_after_seconds 与 next_retry_at 解析，无标记返回 0', () => {
  assert.equal(hostMod.retryAfterMs('…retry_after_seconds=9 …', 0), 9000);
  const now = Date.parse('2026-10-11T00:00:00Z');
  assert.equal(hostMod.retryAfterMs('next_retry_at=2026-10-11T00:01:00Z', now), 60000);
  assert.equal(hostMod.retryAfterMs('plain error', now), 0);
});

test('宿主：ready 门禁、事件落盘 + im-event 转发、坏行不吞后续、状态文件不落正文', t => {
  const dir = tmpdir(t, 'ev-host-');
  const eventsDir = path.join(dir, 'dingtalk-events');
  const statusFile = path.join(dir, 'status.json');
  const out = [];
  const children = [];
  const host = hostMod.createHost({
    eventsDir, statusFile,
    spawnFn: () => { const c = fakeChild(4242); children.push(c); return c; },
    writeLine: o => out.push(o),
    setTimeoutFn: fakeTimers().set,
    clearTimeoutFn: () => {}
  });
  host.start();
  assert.equal(children.length, 1, 'start 即拉起 dws');
  assert.ok(out.some(o => o.type === 'status' && o.status === 'starting'), '启动即报 starting');
  assert.ok(fs.existsSync(statusFile), '状态落盘（在消费者目录之外）');

  feed(children[0], 'stderr', '[event] ready event_key=user_im_message_receive_at bus_pid=9 subscribe_id=s1\n');
  assert.ok(out.some(o => o.type === 'status' && o.status === 'ready'), 'ready 行解锁就绪态');

  feedJson(children[0], 'stdout', [
    { type: 'user_im_message_receive_at', message_id: 'm1', conversation_id: 'cid-1', content: { text: '请跟进' }, event_time: 1791680000000 }
  ]);
  feed(children[0], 'stdout', '这不是JSON\n');
  feedJson(children[0], 'stdout', [
    { type: 'user_im_message_receive_at', message_id: 'm2', conversation_id: 'cid-1', content: '第二条', timestamp: 1791680001000 }
  ]);

  const files = fs.readdirSync(eventsDir).filter(f => f.endsWith('.json'));
  assert.equal(files.length, 2, '两个事件各落一个文件');
  const bodies = files.map(f => JSON.parse(fs.readFileSync(path.join(eventsDir, f), 'utf8')));
  assert.ok(bodies.some(b => b.message_id === 'm1'), '文件内容为单事件 JSON');
  const ims = out.filter(o => o.type === 'im-event');
  assert.equal(ims.length, 2, 'im-event 逐条转发 stdout');
  assert.ok(ims.every(o => path.dirname(o.file) === eventsDir), '转发带文件路径');

  const st = fs.readFileSync(statusFile, 'utf8');
  assert.match(st, /"status": "ready"/);
  assert.doesNotMatch(st, /请跟进/, '状态文件不落事件正文');
});

test('宿主：断线指数退避、retry_after_seconds 取更大者、封顶 maxBackoffMs', t => {
  const dir = tmpdir(t, 'ev-host-backoff-');
  const timers = fakeTimers();
  const children = [];
  const host = hostMod.createHost({
    eventsDir: path.join(dir, 'ev'), statusFile: path.join(dir, 's.json'),
    baseBackoffMs: 1000, maxBackoffMs: 60000,
    spawnFn: () => { const c = fakeChild(children.length + 1); children.push(c); return c; },
    writeLine: () => {},
    setTimeoutFn: timers.set,
    clearTimeoutFn: timers.clear
  });
  host.start();
  const die = errText => {
    const kid = children[children.length - 1];
    if (errText) feed(kid, 'stderr', errText + '\n');
    kid.emit('exit', 1, null);
  };
  children[0].stderr.emit('data', Buffer.from('[event] ready event_key=k bus_pid=1 subscribe_id=s\n'));

  die('');
  assert.equal(timers.list[0].ms, 1000, '首次退避 1s');
  /* fn() 即 start()：先清掉旧定时器再重连，新一轮定时器恒在队首 */
  timers.list[0].fn();
  die('…error retry_after_seconds=9 subscribe limit…');
  assert.equal(timers.list[0].ms, 9000, '上游要求 9s → 覆盖 2s 退避');
  timers.list[0].fn();
  die('');
  assert.equal(timers.list[0].ms, 4000, 'attempt=2 → 4s');

  /* 连续失败直至封顶：3→8s, 4→16s, 5→32s, 6→64s 封 60s, 7→128s 仍 60s */
  const delays = [];
  for (let i = 0; i < 5; i++) {
    timers.list[0].fn();
    die('');
    delays.push(timers.list[0].ms);
  }
  assert.deepEqual(delays, [8000, 16000, 32000, 60000, 60000], '指数退避并封顶 60s');
  host.stop();
});

test('宿主：dws 命令面不匹配（unknown flag）判 fatal，停机不再空转重试', t => {
  const dir = tmpdir(t, 'ev-host-fatal-');
  const timers = fakeTimers();
  const children = [];
  const out = [];
  const statusFile = path.join(dir, 's.json');
  const host = hostMod.createHost({
    eventsDir: path.join(dir, 'ev'), statusFile,
    spawnFn: () => { const c = fakeChild(children.length + 1); children.push(c); return c; },
    writeLine: o => out.push(o),
    setTimeoutFn: timers.set,
    clearTimeoutFn: timers.clear
  });
  host.start();
  /* 本机实况：常登录的 QoderWork shim v1.0.52 没有 event +listen-im，dws 直接退 3。
   * 旧行为是每 60s 重试一次（实测累计 623 次、readyAt 恒 null），页面却一直显示「未启动」。 */
  feed(children[0], 'stderr', "unknown flag: --kind\nSee 'dws event --help' for usage.\n");
  children[0].emit('exit', 3, null);

  assert.equal(timers.list.length, 0, 'fatal 不再排重连定时器');
  assert.equal(children.length, 1, 'fatal 不再拉起新的 dws');
  const fatal = out.filter(o => o.type === 'status' && o.status === 'fatal');
  assert.equal(fatal.length, 1, '如实报一次 fatal');
  assert.match(String(fatal[0].lastError), /unknown flag: --kind/, 'fatal 保留原始诊断');
  assert.equal(JSON.parse(fs.readFileSync(statusFile, 'utf8')).status, 'fatal', 'fatal 落状态文件（/freshness 与页面徽标据此呈现）');
  assert.equal(host.status.status, 'fatal');

  /* 判据只认命令面不匹配：限流/断线仍走退避重连 */
  assert.equal(hostMod.isFatalCliError('unknown command "+listen-im" for "dws event"'), true);
  assert.equal(hostMod.isFatalCliError("unknown shorthand flag: 'k' in -k"), true);
  assert.equal(hostMod.isFatalCliError('RATE_LIMIT_ERROR retry_after_seconds=9'), false);
  assert.equal(hostMod.isFatalCliError('connection reset by peer'), false);
  host.stop();
});

test('宿主：SIGTERM 停机（转发给 dws，不再重连）', t => {
  const dir = tmpdir(t, 'ev-host-stop-');
  const timers = fakeTimers();
  const children = [];
  const out = [];
  const host = hostMod.createHost({
    eventsDir: path.join(dir, 'ev'), statusFile: path.join(dir, 's.json'),
    spawnFn: () => { const c = fakeChild(777); children.push(c); return c; },
    writeLine: o => out.push(o),
    setTimeoutFn: timers.set,
    clearTimeoutFn: timers.clear
  });
  host.start();
  feed(children[0], 'stderr', '[event] ready event_key=k bus_pid=1 subscribe_id=s\n');
  host.stop();
  assert.deepEqual(children[0].signals, ['SIGTERM'], '对 dws 只发 SIGTERM（契约禁 kill -9）');
  children[0].emit('exit', 0, 'SIGTERM');
  assert.ok(out.some(o => o.type === 'status' && o.status === 'stopped'), '落 stopped');
  assert.equal(timers.list.length, 0, '停机后无重连定时器');
});

test('监督者：mode off / OW_EVENTS_HOST=off / dws 缺失 → 不拉起', t => {
  const dir = tmpdir(t, 'ev-mgr-off-');
  let spawns = 0;
  const mk = cfg => managerMod.create({
    root: dir, cfg,
    spawnFn: () => { spawns++; return fakeChild(1); },
    setTimeoutFn: fakeTimers().set, clearTimeoutFn: () => {}
  });
  assert.equal(mk({ dingtalkEvents: { mode: 'off' }, bins: { dws: '/bin/echo' } }).start(), false, 'mode off 不启动');
  assert.equal(mk({ bins: {} }).start(), false, '无 dws 配置不启动');
  assert.equal(mk({ bins: { dws: path.join(dir, 'no-such-dws') } }).start(), false, '绝对路径不存在不启动');
  assert.equal(mk({ bins: { dws: '~/no/such/dws' } }).start(), false, '~ 路径展开后不存在不启动');
  process.env.OW_EVENTS_HOST = 'off';
  try {
    assert.equal(mk({ bins: { dws: '/bin/echo' } }).start(), false, '环境开关整体关停');
  } finally { delete process.env.OW_EVENTS_HOST; }
  assert.equal(spawns, 0);
});

test('监督者：拉起宿主、NDJSON 分流（status/im-event）、意外退出监督重启、stop 清理', t => {
  const dir = tmpdir(t, 'ev-mgr-');
  const timers = fakeTimers();
  const seen = { spawns: [], events: [] };
  const children = [];
  const mgr = managerMod.create({
    root: dir,
    cfg: { bins: { dws: '/bin/echo' }, dingtalkEvents: { kind: 'at-me' } },
    envFn: () => ({ OW_X: '1' }),
    onEvent: (ev, meta) => seen.events.push({ ev, meta }),
    spawnFn: (cmd, args, opts) => {
      seen.spawns.push({ cmd, args, opts });
      const c = fakeChild(31 + children.length);
      children.push(c);
      return c;
    },
    setTimeoutFn: timers.set,
    clearTimeoutFn: timers.clear
  });
  assert.equal(mgr.start(), true, 'dws 存在即启动');
  const sp = seen.spawns[0];
  assert.equal(sp.cmd, process.execPath, 'spawn 的是 node');
  assert.ok(sp.args.some(a => a.endsWith('dingtalk_event_host.js')), '跑的是宿主脚本');
  assert.equal(sp.opts.env.OW_X, '1', '子进程注入桥环境');
  assert.ok(sp.args.includes('--kind') && sp.args.includes('at-me'), 'kind 透传');
  assert.ok(mgr.state().running);

  feedJson(children[0], 'stdout', [
    { type: 'status', status: 'ready', attempt: 0 },
    { type: 'im-event', at: '2026-10-11T00:00:00Z', file: '/tmp/x.json', event: { message_id: 'm9' } }
  ]);
  assert.equal(mgr.state().host.status, 'ready', 'status 行进状态');
  assert.equal(seen.events.length, 1, 'im-event 交 onEvent');
  assert.equal(seen.events[0].ev.message_id, 'm9');
  assert.equal(mgr.state().eventCount, 1);

  children[0].emit('exit', 3, null);
  assert.equal(mgr.state().running, false);
  assert.equal(timers.list.length, 1, '意外退出排监督重启');
  assert.equal(timers.list[0].ms, 2000, '首次重启退避 2s');
  assert.equal(mgr.state().crashes, 1);

  timers.list[0].fn();
  assert.equal(mgr.state().running, true, '重启后恢复运行');
  assert.equal(children.length, 2);
  mgr.stop();
  assert.deepEqual(children[1].signals, ['SIGTERM'], 'stop 对宿主发 SIGTERM');
  assert.equal(timers.list.length, 0, 'stop 清掉重启定时器');
  assert.equal(mgr.state().host.status, 'stopped');
});
