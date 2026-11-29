/* T2.2：进程内事件总线 → SSE 扇出（scripts/lib/live/bus.js） */
const test = require('node:test');
const assert = require('node:assert/strict');

const busMod = require('../../scripts/lib/live/bus');

function fakeRes() {
  const headers = {};
  const frames = [];
  return {
    headers, frames,
    writeHead: (code, h) => { headers.code = code; Object.assign(headers, h); },
    write: s => { frames.push(String(s)); return true; },
    on: () => {}
  };
}

test('bus：emit → 订阅者收到 {type, at, data}，退订后不再投递', () => {
  const bus = busMod.create();
  const got = [];
  const off = bus.subscribe(e => got.push(e));
  bus.emit('im-event', { at: '2026-10-11T00:00:00Z' });
  bus.emit('host-status', { status: 'ready' });
  assert.equal(bus.subscriberCount(), 1);
  off();
  bus.emit('im-event', { at: 'x' });
  assert.equal(bus.subscriberCount(), 0);
  assert.deepEqual(got.map(e => e.type), ['im-event', 'host-status']);
  assert.ok(got.every(e => typeof e.at === 'string'), '每帧带 at 时间戳');
  assert.deepEqual(got[0].data, { at: '2026-10-11T00:00:00Z' });
  assert.deepEqual(got[1].data, { status: 'ready' });
});

test('bus.sse：SSE 头 + hello 首帧 + 实时帧 + 心跳，detach 清干净', async t => {
  const bus = busMod.create();
  const res = fakeRes();
  const detach = bus.sse(res, {
    pingMs: 15,
    hello: { ok: true, host: { hostStatus: 'ready' }, consumer: { running: true } }
  });
  assert.equal(res.headers.code, 200);
  assert.match(res.headers['Content-Type'], /text\/event-stream/);
  assert.equal(res.headers['Cache-Control'], 'no-store');
  assert.ok(res.frames[0].startsWith('event: hello\ndata: '), '首帧 hello');
  assert.match(res.frames[0], /"hostStatus":"ready"/);

  bus.emit('im-event', { at: '2026-10-11T00:00:00Z' });
  const ev = res.frames.find(f => f.startsWith('event: im-event\ndata: '));
  assert.ok(ev, '实时帧 event: im-event');
  assert.match(ev, /"at":"2026-10-11T00:00:00Z"/);

  const pingsBefore = res.frames.length;
  await new Promise(r => setTimeout(r, 60));
  assert.ok(res.frames.length > pingsBefore, '空闲期有心跳帧');
  assert.ok(res.frames.slice(pingsBefore).every(f => f === ': ping\n\n'), '心跳为 SSE 注释行');

  detach();
  const after = res.frames.length;
  bus.emit('im-event', {}); /* 退订后不再写帧 */
  await new Promise(r => setTimeout(r, 40)); /* 心跳定时器已清 */
  assert.equal(res.frames.length, after, 'detach 后无新帧');
});
