'use strict';
/* T2.2 e2e：GET /events SSE（stub dws 全链路 宿主 → bus → SSE 帧 → 优雅停机传导） */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { freePort } = require('../helpers/_net');

function tmpdir(t, pre) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), pre));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/* stub dws：收到触发文件（SSE 订阅已建立）后出 ready 门禁行与一条 NDJSON 事件，
 * SIGTERM 落标记后退出。若不等触发，全量并发时宿主可能在页面订阅前就发完帧，
 * 实时帧必然错过（hello 中 hostStatus 已是 ready），用例只能靠超时收场。 */
function stubDws(dir) {
  const marker = path.join(dir, 'dws-term.marker');
  const trigger = path.join(dir, 'dws-trigger');
  const bin = path.join(dir, 'dws-stub.sh');
  fs.writeFileSync(bin, [
    '#!/bin/sh',
    `trap 'echo term > "${marker}"; exit 0' TERM`,
    `while [ ! -f "${trigger}" ]; do sleep 0.05; done`,
    'echo "[event] ready event_key=user_im_message_receive_at bus_pid=42 subscribe_id=sub-stub" >&2',
    `echo '{"type":"user_im_message_receive_at","message_id":"m-stub-1","conversation_id":"cid-stub","content":{"text":"stub"}}'`,
    'while :; do sleep 1; done',
    ''
  ].join('\n'));
  fs.chmodSync(bin, 0o755);
  return { bin, marker, trigger };
}

/* 持久化 SSE 读取器：多次 readUntil 共用同一 reader（getReader 只能取一次）。
 * 到点取消 reader，保证缺帧时按断言失败快速收场，而非等 60s 测试超时。 */
function openSSE(res, ms) {
  const dec = new TextDecoder();
  const reader = res.body.getReader();
  let buf = '';
  let timedOut = false;
  let timer = null;
  async function readUntil(needle) {
    if (buf.includes(needle)) return buf;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      reader.cancel().catch(() => { /* 已结束 */ });
    }, ms);
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        if (buf.includes(needle)) return buf;
      }
    } catch (e) {
      if (!timedOut) throw e;
    } finally { clearTimeout(timer); }
    return buf;
  }
  function close() {
    clearTimeout(timer);
    reader.cancel().catch(() => { /* 已结束 */ });
  }
  return { readUntil, close };
}

test('/events SSE：豁免 X-Open-Workbench、hello/host-status/im-event 帧流、Origin 校验保留、停机传导', { timeout: 60000 }, async t => {
  const PORT = await freePort();
  const BASE = 'http://127.0.0.1:' + PORT;
  const home = tmpdir(t, 'ev-e2e-home-');
  const sroot = tmpdir(t, 'ev-e2e-root-');
  const stub = stubDws(sroot);
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ bins: { dws: stub.bin } }));

  const env = Object.assign({}, process.env, {
    OW_HOME: home, OW_ROOT: sroot, OW_BRIDGE_PORT: String(PORT)
  });
  delete env.OW_EVENTS_HOST; /* 本测试需要真实宿主（跑 stub dws） */
  const child = spawn(process.execPath, [path.join(__dirname, '..', '..', 'scripts', 'bridge.js')], { env, stdio: ['ignore', 'ignore', 'inherit'] });
  t.after(() => { try { child.kill('SIGTERM'); } catch (e) { /* 已退出 */ } });
  let up = false;
  for (let i = 0; i < 80 && !up; i++) {
    try { const r = await fetch(BASE + '/health'); up = r.ok; } catch (e) { await new Promise(r => setTimeout(r, 100)); }
  }
  assert.ok(up, '桥应启动');

  /* EventSource 场景：无 X-Open-Workbench 头也放行（Host/Origin 回环检查仍生效） */
  const res = await fetch(BASE + '/events');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /text\/event-stream/);
  assert.equal(res.headers.get('cache-control'), 'no-store');

  /* 先拿到 hello 帧再放行 stub：订阅已建立，之后的状态迁移与事件帧必然送达 */
  const sse = openSSE(res, 20000);
  const head = await sse.readUntil('event: hello');
  assert.match(head, /^event: hello\ndata: /m, '首帧 hello');
  assert.match(head, /"consumer"/, 'hello 带消费者监督者状态');
  fs.writeFileSync(stub.trigger, '');

  const buf = await sse.readUntil('event: im-event');
  assert.match(buf, /event: host-status\ndata: /, '宿主状态迁移有实时帧（stub ready → host-status）');
  assert.match(buf, /"status":"ready"/, 'ready 状态到达页面');
  assert.match(buf, /event: im-event\ndata: /, 'stub 事件经宿主与总线到达 SSE');
  assert.match(buf, /"file":"/, 'im-event 帧只带元数据（at/file），不带消息正文');
  assert.doesNotMatch(buf, /stub-1/, 'SSE 通知帧不含事件正文');
  sse.close();

  /* 带头照常可用 */
  const withHdr = await fetch(BASE + '/events', { headers: { 'X-Open-Workbench': '1' } });
  assert.equal(withHdr.status, 200);
  try { await withHdr.body.cancel(); } catch (e) { /* 已结束 */ }

  /* 非回环 Origin 仍拒绝（豁免只针对自定义头，不放宽同源检查） */
  const evil = await fetch(BASE + '/events', { headers: { Origin: 'http://evil.example' } });
  assert.equal(evil.status, 403);

  /* freshness 出口带消费者状态 */
  const fr = await fetch(BASE + '/freshness', { headers: { 'X-Open-Workbench': '1' } });
  assert.equal(fr.status, 200);
  const fj = JSON.parse(await fr.text());
  assert.ok(fj.events && 'enabled' in fj.events, 'freshness.events 存在');
  assert.ok(fj.consumer && 'running' in fj.consumer, 'freshness.consumer 存在');

  /* 优雅停机：桥 SIGTERM → 宿主 SIGTERM → stub dws SIGTERM 落标记（订阅自动取消，无孤儿） */
  child.kill('SIGTERM');
  let exited = false;
  for (let i = 0; i < 50 && !exited; i++) {
    exited = child.exitCode != null || child.signalCode != null;
    if (!exited) await new Promise(r => setTimeout(r, 100));
  }
  let marker = false;
  for (let i = 0; i < 30 && !marker; i++) {
    marker = fs.existsSync(stub.marker);
    if (!marker) await new Promise(r => setTimeout(r, 100));
  }
  assert.ok(marker, 'SIGTERM 沿 宿主→dws 传导（stub 落 TERM 标记）');
});
