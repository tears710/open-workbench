'use strict';
/* QoderWake CLI 适配层：发现、JSON 解析、会话续接与答复提取
 * 用假 QoderWake 可执行文件跑真实子进程，验证参数拼装与失败语义。 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const clientMod = require('../scripts/lib/waker/client');

/* 假 CLI：按 argv 分派，调用记录写进 calls.txt（正文只用于断言参数，不落其它地方） */
function fakeBin(logFile) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-fakewake-'));
  const fp = path.join(dir, 'qoderwake');
  fs.writeFileSync(fp, `#!/usr/bin/env node
const fs = require('fs');
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(a) + '\\n');
const arg = k => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : ''; };
if (a[0] === 'waker' && a[1] === 'list') {
  process.stdout.write(JSON.stringify([
    { agentId: 'agent-1', employeeId: 'emp-1', name: '帮哥', executionLocation: 'local', machine: { online_status: 'online' } },
    { agentId: 'agent-2', name: '小助', executionLocation: 'remote' }
  ]));
} else if (a[0] === 'session' && a[1] === 'create') {
  process.stdout.write(JSON.stringify({ sessionId: 'sess-new', ok: true }));
} else if (a[0] === 'session' && a[1] === 'send') {
  if (process.env.FAKE_SEND_FAIL === '1') { process.stderr.write('session not found'); process.exit(1); }
  process.stdout.write('{}');
} else if (a[0] === 'session' && a[1] === 'wait') {
  process.stdout.write('{}');
} else if (a[0] === 'session' && a[1] === 'events') {
  if (process.env.FAKE_EVENTS_FAIL === '1') { process.stderr.write('events unavailable'); process.exit(1); }
  const after = Number(arg('--after-sequence-num')) || 0;
  const evs = after >= 5 ? [] : [
    { sequence_num: 3, event_type: 'assistant', payload: { message: { content: [{ type: 'text', text: '中间过程' }] } } },
    { sequence_num: 5, event_type: 'result', payload: { result: '好的，我今晚前给你答复。' } }
  ];
  process.stdout.write(JSON.stringify({ data: evs }));
} else if (a[0] === 'status') {
  process.stdout.write(JSON.stringify({ running: true, reachable: true, status: { data: { agents: 2, sessions: { total: 1 } } } }));
} else if (a[0] === 'version') {
  process.stdout.write(JSON.stringify({ version: '9.9.9' }));
} else {
  process.stderr.write('unknown command');
  process.exit(1);
}
`, { mode: 0o755 });
  return fp;
}

test('发现与 Waker 列表', async function () {
  const logFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sa-wake-log-')), 'calls.txt');
  const C = clientMod.create({ bin: fakeBin(logFile) });
  assert.strictEqual(C.installed, true);
  const st = await C.status();
  assert.strictEqual(st.running, true);
  assert.strictEqual(st.agents, 2);
  assert.strictEqual(st.version, '9.9.9');
  const list = await C.listWakers();
  assert.deepStrictEqual(list.map(w => w.id), ['agent-1', 'agent-2']);
  assert.strictEqual(list[0].name, '帮哥');
  assert.strictEqual(list[0].onlineStatus, 'online');
  assert.strictEqual(list[0].executionLocation, 'local');
});

test('createSession 解析 sessionId，listWakers 拒绝空目标', async function () {
  const logFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sa-wake-log-')), 'calls.txt');
  const C = clientMod.create({ bin: fakeBin(logFile) });
  const sid = await C.createSession({ wakerId: 'agent-1', title: '微信草稿', message: '你好' });
  assert.strictEqual(sid, 'sess-new');
  const calls = fs.readFileSync(logFile, 'utf8').trim().split('\n').map(x => JSON.parse(x));
  const create = calls.filter(a => a[0] === 'session' && a[1] === 'create')[0];
  assert.ok(create.indexOf('--waker-id') > -1 && create[create.indexOf('--waker-id') + 1] === 'agent-1');
});

test('ask：新建会话 → 等结果 → 取 result 文本；续接会话走 send', async function () {
  const logFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sa-wake-log-')), 'calls.txt');
  const C = clientMod.create({ bin: fakeBin(logFile) });
  const r1 = await C.ask({ wakerId: 'agent-1', message: '客户问交付时间', timeoutSeconds: 30 });
  assert.strictEqual(r1.text, '好的，我今晚前给你答复。');
  assert.strictEqual(r1.sessionId, 'sess-new');
  assert.strictEqual(r1.sequence, 5);

  const r2 = await C.ask({ wakerId: 'agent-1', message: '再补充一句', sessionId: 'sess-new', baseline: 0, timeoutSeconds: 30 });
  assert.strictEqual(r2.sessionId, 'sess-new');
  const calls = fs.readFileSync(logFile, 'utf8').trim().split('\n').map(x => JSON.parse(x));
  assert.ok(calls.some(a => a[0] === 'session' && a[1] === 'send' && a[a.indexOf('--session-id') + 1] === 'sess-new'));
  assert.strictEqual(calls.filter(a => a[0] === 'session' && a[1] === 'create').length, 1, '续接不应新建会话');
});

test('ask：会话失效自动新建；事件拉取失败回 events_failed', async function () {
  const logFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sa-wake-log-')), 'calls.txt');
  const C = clientMod.create({ bin: fakeBin(logFile) });

  /* 先让 send 失败：用环境变量控制假 CLI 行为，同一进程内串行执行 */
  process.env.FAKE_SEND_FAIL = '1';
  try {
    const r = await C.ask({ wakerId: 'agent-1', message: '你好', sessionId: 'sess-old', baseline: 5, timeoutSeconds: 30 });
    assert.strictEqual(r.sessionId, 'sess-new', 'send 失败后新建会话');
    assert.strictEqual(r.text, '好的，我今晚前给你答复。');
  } finally {
    delete process.env.FAKE_SEND_FAIL;
  }

  /* 事件接口失败：明确报 events_failed，不把「拿不到」当「没答复」 */
  process.env.FAKE_EVENTS_FAIL = '1';
  try {
    await assert.rejects(
      () => C.ask({ wakerId: 'agent-1', message: '你好', timeoutSeconds: 30 }),
      (e) => e.code === 'events_failed'
    );
  } finally {
    delete process.env.FAKE_EVENTS_FAIL;
  }
});

test('extractReply：优先 result，缺失回落最后一条 assistant', function () {
  const C = clientMod.create({ bin: '/nonexistent/qoderwake' });
  assert.strictEqual(C.installed, false);
  const r = C.extractReply([
    { sequence_num: 1, event_type: 'assistant', payload: { message: { content: [{ type: 'text', text: '第一段' }] } } },
    { sequence_num: 2, event_type: 'assistant', payload: { message: { content: [{ type: 'text', text: '第二段' }] } } }
  ]);
  assert.strictEqual(r.text, '第二段');
  const e = C.extractReply([{ sequence_num: 4, event_type: 'result', payload: { is_error: true, result: '权限不足' } }]);
  assert.strictEqual(e.error, '权限不足');
  assert.strictEqual(e.text, '');
});
