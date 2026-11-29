'use strict';
/* QoderWake 观测层：纯文本解析、空态提示、TTL 缓存与正文不出观测载荷 */
const test = require('node:test');
const assert = require('node:assert');

const observeMod = require('../../scripts/lib/waker/observe');

function fakeClient(over) {
  const o = over || {};
  const calls = {};
  const bump = k => { calls[k] = (calls[k] || 0) + 1; };
  return {
    calls: calls,
    status: async () => { bump('status'); return { installed: true, running: true, version: '1.2.24' }; },
    getWaker: async () => {
      bump('getWaker');
      if (o.detailError) throw new Error(o.detailError);
      return {
        scope: 'local-waker', observedAt: '2026-11-27T00:00:00.000Z',
        notInspected: ['projects', 'automations'],
        waker: { agentId: 'agent-1', name: '测试', employeeType: 'group_qa_assistant', description: '不应出现在观测摘要里的简介' },
        skills: { status: 'read', data: [{ skillId: 's1' }] }
      };
    },
    channelList: async () => { bump('channelList'); return o.channels || []; },
    groupList: async () => { bump('groupList'); return o.groups || []; },
    automationList: async () => { bump('automationList'); return o.automations || []; },
    skillList: async () => {
      bump('skillList');
      return o.skills || [
        { id: 'wake-dws-cli', name: 'Wake DWS CLI', enabled: true, source: 'built-in', mutableByAgent: false },
        { id: 'my-skill', name: '我的技能', enabled: false, source: 'user', mutableByAgent: true }
      ];
    },
    memoryShow: async () => {
      bump('memoryShow');
      if (o.memoryError) throw new Error(o.memoryError);
      return [
        'SCOPE: agent (agent-1)',
        'LABEL: Agent Memory',
        'VIEW: index',
        'ROOT: /home/example/.qoderwake/data/workers/agent-1',
        '',
        '## INDEX',
        '',
        'FILE: MEMORY.md',
        '# 记忆索引',
        '- 客户陈总偏好邮件',
        'FILE: daily/2026-11-26.md',
        '- 今天确认了交付时间'
      ].join('\n');
    },
    memoryLifecycle: async () => {
      bump('memoryLifecycle');
      return 'SCOPE: agent (agent-1)\nDAILY_FILES: 3\nBLOCKS: 5\nBYTES: 1024\nEXPIRED: 1\nPROMOTED: 2\nSTALE: 0\nARCHIVED: 4\n';
    },
    messagesList: async (convId, q) => {
      bump('messagesList');
      return [
        { seq: 1, createdAt: '2026-11-26T10:00:00Z', senderName: '陈总', text: '周四能交付吗' },
        { seq: 2, createdAt: '2026-11-26T10:01:00Z', senderName: '帮哥', text: '我确认一下' }
      ].slice(0, (q && q.limit) || 50);
    },
    runsList: async () => {
      bump('runsList');
      return [{ runId: 'run-1', status: 'done', startedAt: '2026-11-26T10:00:00Z', durationMs: 1200 }];
    }
  };
}

test('parseMemory：只留文件名与字数，不返回正文/ROOT', function () {
  const p = observeMod.parseMemory([
    'SCOPE: agent (a1)', 'LABEL: Agent Memory', 'VIEW: index', 'ROOT: /secret/path',
    'FILE: MEMORY.md', '# 索引', '客户很在意交付时间',
    'FILE: daily/1.md', '今天确认了'
  ].join('\n'));
  assert.strictEqual(p.parsed, true);
  assert.strictEqual(p.scope, 'agent (a1)');
  assert.deepStrictEqual(p.files.map(f => f.name), ['MEMORY.md', 'daily/1.md']);
  assert.ok(p.files[0].chars > 0);
  assert.strictEqual(JSON.stringify(p).indexOf('/secret/path'), -1, 'ROOT 不得出现在解析结果里');
  assert.strictEqual(JSON.stringify(p).indexOf('客户很在意'), -1, '正文不得出现在解析结果里');
});

test('parseMemory/parseLifecycle：非预期文本回退为未解析，不抛错', function () {
  assert.strictEqual(observeMod.parseMemory('随便一段话').parsed, false);
  assert.strictEqual(observeMod.parseMemory('').files.length, 0);
  const lc = observeMod.parseLifecycle('SCOPE: agent (a1)\nDAILY_FILES: 2\nBLOCKS: x\n');
  assert.strictEqual(lc.dailyFiles, 2);
  assert.strictEqual(lc.blocks, 0);
  assert.strictEqual(observeMod.parseLifecycle('').parsed, false);
});

test('overview：空通道/空群给明确提示，不含简介正文', async function () {
  const client = fakeClient();
  const obs = observeMod.create({ client: client, now: () => 1000 });
  const v = await obs.overview('agent-1');
  assert.strictEqual(v.ok, true, JSON.stringify(v.errors));
  assert.strictEqual(v.waker.name, '测试');
  assert.strictEqual(v.employeeType, 'group_qa_assistant');
  assert.strictEqual(v.counts.channels, 0);
  assert.strictEqual(v.counts.groups, 0);
  assert.strictEqual(v.counts.skills, 2);
  assert.strictEqual(v.counts.memoryFiles, 2);
  assert.ok(v.notes.indexOf('QoderWake 里还没接入 IM 通道') > -1);
  assert.ok(v.notes.indexOf('还没有群，仅观测本机 Waker 会话') > -1);
  assert.strictEqual(JSON.stringify(v).indexOf('不应出现在观测摘要里的简介'), -1);
  assert.strictEqual(JSON.stringify(v).indexOf('/home/example'), -1);
  assert.strictEqual(JSON.stringify(v).indexOf('客户陈总偏好邮件'), -1);
  assert.strictEqual(v.memory.lifecycle.expired, 1);
  assert.strictEqual(v.skills.mutable, 1);
});

test('overview：单个读取失败不整体失败，错误进 errors', async function () {
  const client = fakeClient({ detailError: 'waker not found', memoryError: 'memory unavailable' });
  const obs = observeMod.create({ client: client, now: () => 1000 });
  const v = await obs.overview('agent-1');
  assert.strictEqual(v.ok, false);
  assert.strictEqual(v.waker, null);
  assert.strictEqual(v.memory.index.parsed, false);
  assert.strictEqual(v.memory.lifecycle.parsed, true);
  assert.ok(v.errors.some(x => x.indexOf('memory show') > -1));
  assert.ok(v.errors.length >= 1);
  assert.ok(v.counts.skills >= 0);
});

test('overview：无 wakerId 直接返回 no_waker', async function () {
  const obs = observeMod.create({ client: fakeClient() });
  const v = await obs.overview('');
  assert.strictEqual(v.ok, false);
  assert.strictEqual(v.code, 'no_waker');
});

test('TTL 缓存命中与 refresh', async function () {
  let t = 1000;
  const client = fakeClient();
  const obs = observeMod.create({ client: client, now: () => t, ttlMs: 60000 });
  await obs.channels('agent-1');
  await obs.channels('agent-1');
  assert.strictEqual(client.calls.channelList, 1, 'TTL 内复用缓存');
  t += 61000;
  await obs.channels('agent-1');
  assert.strictEqual(client.calls.channelList, 2, '过期后重新拉取');
  obs.refresh('agent-1');
  await obs.channels('agent-1');
  assert.strictEqual(client.calls.channelList, 3, 'refresh 后立即重拉');
  assert.ok(obs.state().size >= 1);
});

test('messages：按会话展开、限流裁剪；runs 映射稳定', async function () {
  const client = fakeClient();
  const obs = observeMod.create({ client: client });
  const msgs = await obs.messages('conv-1', { limit: 1 });
  assert.strictEqual(msgs.length, 1);
  assert.strictEqual(msgs[0].sender, '陈总');
  const runs = await obs.runs('conv-1');
  assert.deepStrictEqual(runs[0], { id: 'run-1', status: 'done', startedAt: '2026-11-26T10:00:00Z', ms: 1200 });
});
