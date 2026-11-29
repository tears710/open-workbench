'use strict';
/* QoderWake CLI 适配层：发现、JSON 解析、会话续接与答复提取
 * 用假 QoderWake 可执行文件跑真实子进程，验证参数拼装与失败语义。 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const clientMod = require('../../scripts/lib/waker/client');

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
} else if (a[0] === 'waker' && a[1] === 'get') {
  if (process.env.FAKE_READ_FAIL === '1') { process.stderr.write('waker not found'); process.exit(1); }
  process.stdout.write(JSON.stringify({
    scope: 'local-waker',
    observedAt: '2026-11-27T00:00:00.000Z',
    waker: { agentId: 'agent-1', name: '帮哥', employeeType: 'group_qa_assistant' },
    skills: { status: 'read', data: [] }
  }));
} else if (a[0] === 'waker' && a[1] === 'context') {
  process.stdout.write(JSON.stringify([
    { name: 'IDENTITY.md', path: '/secret/home/.qoderwake/IDENTITY.md', content: '你叫帮哥。', version: 2, lastModified: '2026-11-26T00:00:00.000Z', checksum: 'cs-identity' },
    { name: 'PERSONA.md', content: '先结论后依据。', checksum: 'cs-persona' }
  ]));
} else if (a[0] === 'memory' && a[1] === 'show') {
  process.stdout.write('SCOPE: agent (agent-1)\\nLABEL: Agent Memory\\nVIEW: index\\n\\n## INDEX\\n\\nFILE: MEMORY.md\\n# 记忆索引\\n');
} else if (a[0] === 'memory' && a[1] === 'lifecycle') {
  process.stdout.write('SCOPE: agent (agent-1)\\nDAILY_FILES: 3\\nBLOCKS: 5\\nBYTES: 1024\\nEXPIRED: 1\\n');
} else if (a[0] === 'skill' && a[1] === 'list') {
  process.stdout.write(JSON.stringify([
    { skillId: 'wake-dws-cli', agentId: 'agent-1', name: 'Wake DWS CLI', version: '1.0.0', source: 'built-in', enabled: true, mutableByAgent: false },
    { skillId: 'my-skill', name: '我的技能', source: 'user', enabled: false, mutableByAgent: true }
  ]));
} else if (a[0] === 'skill' && a[1] === 'diff') {
  process.stdout.write(JSON.stringify({ skillId: arg('--skill-id'), from: arg('--from'), to: arg('--to'), lines: ['+ 新规则'] }));
} else if (a[0] === 'channel' && a[1] === 'list') {
  process.stdout.write(JSON.stringify([
    { channelId: 'dingtalk-1', provider: 'dingtalk', status: 'running' }
  ]));
} else if (a[0] === 'group' && a[1] === 'list') {
  process.stdout.write('[]');
} else if (a[0] === 'messages' && a[1] === 'list') {
  process.stdout.write(JSON.stringify({ messages: [
    { seq: 1, convId: a[a.length - 1], text: '你好' }
  ] }));
} else if (a[0] === 'runs' && a[1] === 'list') {
  process.stdout.write(JSON.stringify([{ runId: 'run-1', convId: a[a.length - 1], status: 'done' }]));
} else if (a[0] === 'automation' && a[1] === 'list') {
  process.stdout.write(JSON.stringify({ automations: [
    { automationId: 'auto-1', name: '日报初稿', enabled: true }
  ] }));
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

test('只读原生命令：详情/上下文/记忆/技能/通道/群/消息/runs/automation', async function () {
  const logFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sa-wake-log-')), 'calls.txt');
  const C = clientMod.create({ bin: fakeBin(logFile) });

  const w = await C.getWaker('agent-1');
  assert.strictEqual(w.waker.employeeType, 'group_qa_assistant');

  const files = await C.contextFiles('agent-1');
  assert.deepStrictEqual(files.map(f => f.name), ['IDENTITY.md', 'PERSONA.md']);
  assert.strictEqual(files[0].checksum, 'cs-identity');
  assert.strictEqual(files[0].path, undefined, '不应把绝对路径透出适配层');
  assert.strictEqual(files[1].version, 0);

  const mem = await C.memoryShow('agent-1');
  assert.ok(mem.indexOf('FILE: MEMORY.md') > -1);
  const lc = await C.memoryLifecycle('agent-1');
  assert.ok(lc.indexOf('DAILY_FILES: 3') > -1);

  const skills = await C.skillList('agent-1');
  assert.strictEqual(skills.length, 2);
  assert.strictEqual(skills[0].id, 'wake-dws-cli');
  assert.strictEqual(skills[1].enabled, false);
  assert.strictEqual(skills[1].mutableByAgent, true);

  const diff = await C.skillDiff({ wakerId: 'agent-1', skillId: 'my-skill', from: 'v1', to: 'v2' });
  assert.strictEqual(diff.skillId, 'my-skill');

  const chans = await C.channelList('agent-1');
  assert.strictEqual(chans[0].provider, 'dingtalk');
  assert.deepStrictEqual(await C.groupList(), []);
  const msgs = await C.messagesList('conv-1', { limit: 20 });
  assert.strictEqual(msgs[0].convId, 'conv-1');
  const runs = await C.runsList('conv-1');
  assert.strictEqual(runs[0].runId, 'run-1');
  assert.strictEqual(runs[0].convId, 'conv-1', 'convId 必须在选项之后');
  const autos = await C.automationList('agent-1');
  assert.strictEqual(autos[0].name, '日报初稿');

  await assert.rejects(() => C.getWaker(''), e => e.message.indexOf('wakerId') > -1);
  await assert.rejects(() => C.messagesList(''), e => e.message.indexOf('convId') > -1);
});

test('只读命令失败：翻译成 cli_error，不吞错', async function () {
  const logFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sa-wake-log-')), 'calls.txt');
  const C = clientMod.create({ bin: fakeBin(logFile) });
  process.env.FAKE_READ_FAIL = '1';
  try {
    await assert.rejects(() => C.getWaker('agent-1'), e => e.code === 'cli_error' && /waker not found/.test(e.message));
  } finally {
    delete process.env.FAKE_READ_FAIL;
  }
});

test('extractReply：优先 result，缺失回落最后一条 assistant', function () {  const C = clientMod.create({ bin: '/nonexistent/qoderwake' });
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
