'use strict';
/* 待办汇总模型：截止时间解析 / 多源去重 / 状态位 / 日历事件分离 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const todo = require('../../scripts/lib/todo');

const NOW = new Date(2026, 9, 30, 10, 0, 0).getTime(); /* 2026-10-30 周五 */
const dayStart = ms => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };

test('parseDueText：今天 / 本周 / 时刻 / 日期 / 下周', () => {
  assert.equal(todo.parseDueText('今天', NOW), dayStart(NOW) + 86400000 - 1);
  assert.equal(todo.parseDueText('明天', NOW), dayStart(NOW) + 2 * 86400000 - 1);
  assert.equal(todo.parseDueText('本周', NOW), dayStart(NOW) + 3 * 86400000 - 1, '周五的本周截止到周日');
  assert.equal(todo.parseDueText('尽快', NOW), dayStart(NOW) + 86400000 - 1);
  const at = todo.parseDueText('18:30', NOW);
  assert.equal(new Date(at).getHours(), 18);
  assert.equal(new Date(at).getMinutes(), 30);
  const d = todo.parseDueText('11月2日', NOW);
  assert.equal(new Date(d).getMonth(), 10);
  assert.equal(new Date(d).getDate(), 2);
  assert.equal(todo.parseDueText('随便写写', NOW), null);
});

test('compose：待回复/聊天/审批/任务合并，原始请求卡不进清单', () => {
  const doc = todo.compose({
    now: NOW,
    dingtalk: {
      _fetchedAt: '2026-10-30T12:00:00+0800',
      status: 'ok',
      conversation: [],
      todos: [
        { kind: 'at-me', convId: 'c1', convName: '客户群', sender: '客户A', atMs: NOW - 3600000, text: '@示例用户 帮忙看下', score: 4, deadline: '今天' },
        { kind: 'request', convId: 'c2', convName: '技术群', sender: '机器人', atMs: NOW - 3600000, text: '@别人 看下', score: 6, deadline: '本周' }
      ],
      tasks: [{ taskId: 'T1', title: '旧任务', dueMs: NOW - 100 * 86400000, priority: 20 }],
      calendarEvents: [
        { eventId: 'e1', title: '客户交流', startMs: NOW + 3600000, endMs: NOW + 7200000, allDay: false, custKeys: ['客户A'] },
        { eventId: 'e1', title: '重复日程', startMs: NOW + 3600000, endMs: NOW + 7200000 }
      ]
    },
    today: {
      updatedAt: '2026-10-30T11:00:00.000Z',
      conversations: [
        { id: 'c1', name: '客户群', custKeys: ['客户A'], tasks: [
          { id: 'dtt-1', aiTitle: '回复培训资料', summary: '客户要资料', atMs: NOW - 1800000, atMe: true, priority: 'medium', score: 5, dueHint: '明天' }
        ] }
      ]
    },
    candidates: { updatedAt: '2026-10-30T11:00:00.000Z', items: [
      { id: 'x1', fp: 'fp1', channel: 'wechat', convId: 'w1', convName: '客户B', single: true, custKeys: ['客户B'], at: NOW - 7200000, urgency: 'urgent', atMe: false, reason: '单聊未回' },
      { id: 'x2', fp: 'fp2', channel: 'dingtalk', convId: 'd2', convName: '客户C', single: false, custKeys: [], at: NOW - 7200000, urgency: 'mid', atMe: true, reason: '@我未回' }
    ] },
    triage: { sections: [
      { bucket: 'nobody', label: '无人跟进', items: [
        { fp: 'fp1', channel: 'wechat', convId: 'w1', conv: '客户B', custKeys: ['客户B'], single: true, atMe: false, urgency: 'urgent', bucket: 'nobody', title: '回复客户B报价', reason: '客户问题无人回应', at: NOW - 7200000 }
      ] }
    ] },
    triageRows: { fp2: { fp: 'fp2', bucket: 'handled', state: 'todo' } },
    triageClosed: [],
    devata: {
      ok: true, fetchedAt: '2026-10-30T12:10:00+0800',
      approval: { items: [{ instanceId: 'ap1', instanceName: '合同审批', tagName: '合同', creator: { nickName: '同事' }, customerName: '客户A', createMs: NOW - 86400000, url: 'https://bpms.example/x' }] },
      task: { items: [{ taskId: 'T1', taskName: '跟进客户A报价', taskStatusZH: '进行中', customerName: '客户A', planCompleteMs: NOW + 3 * 86400000, createMs: NOW - 86400000, remainDays: 3, jumpUrl: 'https://devata.example/t1' }] }
    },
    state: { items: {} }
  });

  const ids = doc.items.map(x => x.id);
  assert.ok(ids.includes('tg:fp1'), '判定为无人跟进的候选进清单');
  assert.ok(!ids.includes('rp:fp1'), '已判定候选不与未判定候选重复');
  assert.ok(!ids.includes('rp:fp2'), 'handled 的候选不进待办');
  assert.ok(ids.includes('dtt:dtt-1'), '聊天任务进清单');
  assert.ok(!ids.includes('dm:' + require('crypto').createHash('sha1').update(['c1', NOW - 3600000, '@示例用户 帮忙看下'].join('|')).digest('hex').slice(0, 12)),
    '同一会话已有结构化任务时跳过原始 @我 卡');
  assert.ok(ids.includes('ap:ap1'), '审批进清单');
  assert.ok(ids.includes('dk:T1'), '任务中心任务进清单');
  assert.ok(!ids.includes('dc:T1'), '任务中心在场时不重复钉钉任务卡');

  const t1 = doc.items.find(x => x.id === 'dk:T1');
  assert.equal(t1.priority, 'mid');
  assert.equal(t1.bucket, 'later');
  assert.equal(t1.link, 'https://devata.example/t1');
  assert.equal(doc.stats.bySrc.approval, 1);
  assert.equal(doc.stats.bySrc.task, 1);
  assert.equal(doc.events.length, 1, '日历事件按 eventId 去重且不进待办计数');
  assert.equal(doc.sources.devata.ok, true);
});

test('compose：任务中心缺席时钉钉任务卡兜底，且过滤一年半前的老卡', () => {
  const doc = todo.compose({
    now: NOW,
    dingtalk: {
      tasks: [
        { taskId: 'old', title: '远古任务', dueMs: NOW - 500 * 86400000, priority: 20 },
        { taskId: 'new', title: '本周任务', dueMs: NOW + 86400000, priority: 20 }
      ]
    },
    today: null, candidates: null, triage: null, triageRows: {}, triageClosed: null, devata: null,
    state: { items: {} }
  });
  const ids = doc.items.map(x => x.id);
  assert.ok(ids.includes('dc:new'));
  assert.ok(!ids.includes('dc:old'));
});

test('状态位：完成进 closed，恢复回到清单；状态文件在临时目录', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-todo-'));
  const base = {
    now: NOW,
    dingtalk: { todos: [{ kind: 'at-me', convId: 'c1', convName: '客户群', sender: '客户A', atMs: NOW, text: '@示例用户 看下', score: 4 }] },
    today: null, candidates: null, triage: null, triageRows: {}, triageClosed: null, devata: null
  };
  const first = todo.compose(Object.assign({}, base, { state: { items: {} } }));
  assert.equal(first.stats.pending, 1);
  const id = first.items[0].id;

  const r = todo.setState({ home: home, id: id, state: 'done', title: first.items[0].title, src: 'atme', now: NOW });
  assert.equal(r.ok, true);
  assert.equal(fs.statSync(todo.statePath({ home: home })).mode & 0o777, 0o600);

  const second = todo.compose(Object.assign({}, base, { state: todo.loadState({ home: home }) }));
  assert.equal(second.stats.pending, 0);
  assert.equal(second.closed.length, 1);
  assert.equal(second.closed[0].state, 'done');

  const restore = todo.setState({ home: home, id: id, state: 'todo', now: NOW });
  assert.equal(restore.ok, true);
  const third = todo.compose(Object.assign({}, base, { state: todo.loadState({ home: home }) }));
  assert.equal(third.stats.pending, 1);
  assert.equal(third.closed.length, 0);
});

test('来源状态：钉钉降级 / Devata 登录过期都如实标注', () => {
  const doc = todo.compose({
    now: NOW,
    dingtalk: { _fetchedAt: '2026-10-30T12:00:00+0800', status: 'degraded', todos: [] },
    today: null, candidates: null, triage: null, triageRows: {}, triageClosed: null,
    devata: { ok: false, auth: true, fetchedAt: '2026-10-29T12:00:00+0800', note: '登录态失效，沿用上次结果', approval: { items: [] }, task: { items: [] } },
    state: { items: {} }
  });
  assert.match(doc.sources.dingtalk.note, /部分数据/);
  assert.equal(doc.sources.devata.ok, false);
  assert.equal(doc.sources.devata.stale, true);
  assert.match(doc.sources.devata.note, /登录态失效/);
});

test('安全链接：只放行 http(s) 与站内相对路径', () => {
  assert.equal(todo.safeLink('https://bpms.example/x'), 'https://bpms.example/x');
  assert.equal(todo.safeLink('dingtalk.html?conv=1#today'), 'dingtalk.html?conv=1#today');
  assert.equal(todo.safeLink('javascript:alert(1)'), '');
  assert.equal(todo.safeLink('weixin://'), '');
});

test('商机跟进：只收客户名下无 PPL 的来信，已在 PPL 的不入清单', () => {
  const doc = todo.compose({
    now: NOW,
    dingtalk: null, today: null, candidates: null, triage: null, triageRows: {}, triageClosed: null,
    devata: null,
    oppty: {
      updatedAt: '2026-10-30T11:00:00.000Z',
      items: [
        { id: 'io:w:1', source: 'wechat', customer: '示例客户丁', title: '那这样的话你们还参与么？', need: '那这样的话你们还参与么？', intentT: '商机参与', confidence: 'mid', score: 5, at: NOW - 2 * 86400000, channel: 'wechat', convId: 'wx9', groupName: '示例客户丁TokenHub', link: 'wechat.html?conv=wx9#ledger', signalCount: 2, ppl: { covered: false } },
        { id: 'io:g:2', source: 'group', customer: '示例机械', title: '扩容', need: '客户要扩容', intentT: '扩容续费', confidence: 'high', score: 7, at: NOW - 86400000, channel: 'dingtalk', convId: 'c9', groupName: '示例机械-座舱', link: 'dingtalk.html?conv=c9#today', signalCount: 1, ppl: { covered: true, stage: '商务方案' } }
      ]
    },
    state: { items: {} }
  });
  const ops = doc.items.filter(x => x.src === 'oppty');
  assert.equal(ops.length, 1);
  assert.equal(ops[0].cust, '示例客户丁');
  assert.equal(ops[0].srcT, '商机跟进');
  assert.match(ops[0].title, /示例客户丁/);
  assert.match(ops[0].detail, /客户名下无 PPL/);
  assert.equal(ops[0].bucket, 'today');
  assert.equal(doc.sources.oppty.count, 1);
  assert.equal(doc.stats.bySrc.oppty, 1);
});
