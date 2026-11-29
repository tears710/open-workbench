'use strict';
/* P2 e2e：/jobs 契约（403 / 白名单 / 入队 / 取消 / 执行到终态）+ SSE job-events 只推计数 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const PORT = 22470 + Math.floor(Math.random() * 60);
const BASE = 'http://127.0.0.1:' + PORT;

let home, sroot, child;

function req(method, p, body, withHeader) {
  const headers = { 'Content-Type': 'application/json' };
  if (withHeader !== false) headers['X-Open-Workbench'] = '1';
  return fetch(BASE + p, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  }).then(async r => ({ status: r.status, json: await r.json().catch(() => null) }));
}

async function readUntil(res, needle, ms) {
  const ctl = new AbortController();
  const dec = new TextDecoder();
  let buf = '';
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    for await (const chunk of res.body) {
      buf += dec.decode(chunk, { stream: true });
      if (buf.includes(needle)) return buf;
    }
    return buf;
  } finally { clearTimeout(timer); }
}

test.before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-jobs-home-'));
  sroot = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-jobs-root-'));
  fs.mkdirSync(path.join(sroot, 'data'), { recursive: true });
  child = spawn(process.execPath, [path.join(__dirname, '..', '..', 'scripts', 'bridge.js')], {
    env: Object.assign({}, process.env, {
      OW_HOME: home, OW_ROOT: sroot, OW_BRIDGE_PORT: String(PORT),
      OW_EVENTS_HOST: 'off', OW_STALE: 'off', OW_TODAY_SCAN: 'off'
    }),
    stdio: 'ignore'
  });
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(BASE + '/health'); if (r.ok) return; } catch (e) { /* 等待启动 */ }
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('bridge 未启动');
});
test.after(() => { try { child && child.kill('SIGTERM'); } catch (e) { /* 已退出 */ } });

test('POST /jobs：无 X-Open-Workbench 403；非法 kind 400；入队/取消/终态流转', { timeout: 60000 }, async () => {
  const noHeader = await req('POST', '/jobs', { kind: 'crs.scan' }, false);
  assert.equal(noHeader.status, 403);

  const bad = await req('POST', '/jobs', { kind: 'rm -rf' });
  assert.equal(bad.status, 400);

  const es = await fetch(BASE + '/events');
  assert.equal(es.status, 200);
  const reading = readUntil(es, 'job-events', 30000);
  await new Promise(r => setTimeout(r, 500));

  const r1 = await req('POST', '/jobs', { kind: 'crs.scan', resources: ['dws'], priority: 0 });
  assert.equal(r1.status, 200);
  assert.equal(r1.json.ok, true);
  const id1 = r1.json.job.id;
  assert.equal(r1.json.job.state, 'queued');

  const one = await req('GET', '/jobs/' + id1);
  assert.equal(one.status, 200);
  assert.equal(one.json.job.state, 'queued');

  const cancel = await req('POST', '/jobs/' + id1 + '/cancel', {});
  assert.equal(cancel.status, 200);
  assert.equal(cancel.json.job.state, 'cancelled');

  /* 第二个任务等调度执行到终态（crs.scan 在空数据根下应快速完成） */
  const r2 = await req('POST', '/jobs', { kind: 'crs.scan', resources: ['dws'], priority: 0 });
  const id2 = r2.json.job.id;
  let terminal = null;
  for (let i = 0; i < 30; i++) {
    const j = (await req('GET', '/jobs/' + id2)).json.job;
    if (['done', 'failed', 'stalled'].indexOf(j.state) >= 0) { terminal = j; break; }
    await new Promise(r => setTimeout(r, 1000));
  }
  assert.ok(terminal, '任务应流转到终态');
  assert.ok(['done', 'failed'].indexOf(terminal.state) >= 0, '空数据扫描不应 stalled：' + terminal.error);

  const buf = await reading;
  assert.ok(buf.includes('event: job-events'), 'SSE job-events 帧');
  const m = buf.match(/event: job-events\ndata: (\{.*\})/);
  assert.ok(m, '帧体为 JSON');
  const payload = JSON.parse(m[1]);
  for (const k of Object.keys(payload)) {
    assert.ok(['at', 'total', 'queued', 'running', 'done', 'failed', 'stalled'].indexOf(k) >= 0, '只推计数键：' + k);
  }
  es.body.cancel().catch(() => {});
});

test('GET /jobs 列表与 stats；不存在的任务 404', async () => {
  const list = await req('GET', '/jobs');
  assert.equal(list.status, 200);
  assert.ok(Array.isArray(list.json.jobs));
  assert.ok(list.json.stats && 'done' in list.json.stats);
  const miss = await req('GET', '/jobs/job_nope0000');
  assert.equal(miss.status, 404);
});
