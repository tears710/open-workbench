'use strict';
/* 消息中心桥接线：/notify/state 鉴权（缺 X-Open-Workbench 403）、markRead 参数校验、
 * POST /notify/test 入箱 + SSE event:notify 扇出。OW_ROOT 指向临时目录隔离落盘。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.join(__dirname, '..', '..');
const PORT = 18800 + Math.floor(Math.random() * 800);
const BASE = 'http://127.0.0.1:' + PORT;

let home, sroot, child;

function req(method, p, opt) {
  opt = opt || {};
  const headers = Object.assign({ 'Content-Type': 'application/json' }, opt.bridge === false ? {} : { 'X-Open-Workbench': '1' }, opt.headers || {});
  return fetch(BASE + p, { method, headers, body: opt.body ? JSON.stringify(opt.body) : undefined })
    .then(async r => ({ status: r.status, json: await r.json().catch(() => null) }));
}

test.before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-nhome-'));
  sroot = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-nroot-'));
  fs.mkdirSync(path.join(sroot, 'data'), { recursive: true });
  child = spawn(process.execPath, [path.join(root, 'scripts', 'bridge.js')], {
    env: Object.assign({}, process.env, { OW_HOME: home, OW_ROOT: sroot, OW_BRIDGE_PORT: String(PORT), OW_EVENTS_HOST: 'off' }),
    stdio: 'ignore'
  });
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(BASE + '/health'); if (r.ok) return; } catch (e) { /* 等待启动 */ }
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('bridge 未启动');
});
test.after(() => {
  if (child) child.kill();
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(sroot, { recursive: true, force: true });
});

test('/notify/state 缺 X-Open-Workbench 拒 403（不豁免）', async () => {
  const r = await req('GET', '/notify/state', { bridge: false });
  assert.equal(r.status, 403);
});

test('/notify/state 空箱形态：unread/total/pending 为 0，channels 未配置', async () => {
  const r = await req('GET', '/notify/state');
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.unread, 0);
  assert.equal(r.json.total, 0);
  assert.equal(r.json.pending, 0);
  assert.deepEqual(r.json.channels, { chat: false, aitable: false });
  assert.deepEqual(r.json.items, []);
});

test('POST /notify/read 参数不合法拒 400', async () => {
  const r = await req('POST', '/notify/read', { body: {} });
  assert.equal(r.status, 400);
  assert.equal(r.json.ok, false);
});

test('POST /notify/test 入箱并经 SSE 扇出 event:notify，state 可见', async () => {
  const es = await fetch(BASE + '/events');
  const reader = es.body.getReader();
  let buf = '';
  const pump = (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += Buffer.from(value).toString('utf8');
      }
    } catch (e) { /* 桥退出时流中断 */ }
  })();

  const r = await req('POST', '/notify/test', { body: {} });
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.match(r.json.id, /^test-\d+$/);
  assert.equal(r.json.added, 1);

  for (let i = 0; i < 30 && !buf.includes('event: notify'); i++) await new Promise(r2 => setTimeout(r2, 100));
  assert.match(buf, /event: notify\ndata: \{.*"id":"test-\d+"/, 'SSE 必须有 notify 帧');
  reader.cancel().catch(() => {});
  await pump.catch(() => {});

  const st = await req('GET', '/notify/state');
  assert.equal(st.json.unread, 1);
  assert.equal(st.json.items[0].id, r.json.id);
  assert.equal(st.json.items[0].kind, 'test');
  assert.equal(st.json.items[0].read, false);

  const inbox = JSON.parse(fs.readFileSync(path.join(sroot, 'data', 'notifications', 'inbox.json'), 'utf8'));
  assert.equal(inbox.items.length, 1);
  assert.equal(inbox.items[0].dispatch.chat, 'off', '未配置通道如实记 off，不触网');
});

test('POST /notify/read 按 id 标记已读 → unread 归零', async () => {
  const st1 = await req('GET', '/notify/state');
  const id = st1.json.items[0].id;
  const r = await req('POST', '/notify/read', { body: { ids: [id] } });
  assert.equal(r.status, 200);
  assert.equal(r.json.marked, 1);
  const st2 = await req('GET', '/notify/state');
  assert.equal(st2.json.unread, 0);
  assert.equal(st2.json.items[0].read, true);
});

test('/notify/items 明细页数据面：鉴权同 /notify/state，全量字段与 read:false 还原', async () => {
  const noAuth = await req('GET', '/notify/items', { bridge: false });
  assert.equal(noAuth.status, 403, '缺 X-Open-Workbench 拒 403（不豁免）');

  const r = await req('GET', '/notify/items');
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.total, 1);
  assert.equal(r.json.unread, 0);
  assert.match(r.json.savedAt, /^\d{4}-\d{2}-\d{2}T/);
  const id = r.json.items[0].id;

  const back = await req('POST', '/notify/read', { body: { ids: [id], read: false } });
  assert.equal(back.status, 200);
  assert.equal(back.json.marked, 1);
  assert.equal(back.json.unread, 1, '还原未读后 unread 回升');
  const st = await req('GET', '/notify/state');
  assert.equal(st.json.items[0].read, false, '铃铛数据面同步可见');
});
