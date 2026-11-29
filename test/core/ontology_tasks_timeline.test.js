'use strict';
/* 本体 P0：待办对象 / 同事单聊事件 / 统一时间线 / 今日视图
 * 口径：待办=钉钉任务+@我；同事交流只统计不落正文；案例覆盖只认确认覆盖（P1 另行覆盖）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const ONTOLOGY = require(path.join(root, 'assets', 'models', 'ontology-model'));
const GM = require(path.join(root, 'assets', 'models', 'graph-model'));
const tasksAdapter = require(path.join(root, 'scripts', 'lib', 'ontology', 'adapters', 'tasks'));
const events = require(path.join(root, 'scripts', 'lib', 'ontology', 'adapters', 'events'));
const timeline = require(path.join(root, 'scripts', 'lib', 'ontology', 'timeline'));

test('待办适配器：任务归一 / URL 提取 / @我只拼会话与发送人 / 群与单聊区分', () => {
  const pack = tasksAdapter.build({
    conversations: [
      { id: 'c1', name: '客户甲对接群', single: false },
      { id: 'c2', name: '张伟', single: true }
    ],
    tasks: [
      { taskId: 'T1', title: 'https://x.example/a# 报价单补齐', due: '2026-10-20T10:00:00.000Z', priority: 20, custKeys: ['客户甲'] },
      { taskId: null, title: '无 id 丢弃' },
      { taskId: 'T2', title: '   ' }
    ],
    todos: [
      { convId: 'c1', convName: '客户甲对接群', sender: '客户甲-王总', time: '2026-10-28 10:00:00', kind: 'request', score: 4, deadline: '2026-10-30', text: '正文不得入库' },
      { convId: 'c2', convName: '张伟', sender: '张伟', time: '2026-10-28 11:00:00', kind: 'ask' }
    ]
  });
  assert.equal(pack.tasks.length, 3);
  const t1 = pack.tasks[0];
  assert.equal(t1.id, 'task:dt:T1');
  assert.equal(t1.source, 'dingtalk.task');
  assert.equal(t1.url, 'https://x.example/a#');
  assert.deepEqual(t1.custKeys, ['客户甲']);
  const at = pack.tasks.filter(x => x.source === 'dingtalk.atme')[0];
  assert.equal(at.title, '@我 · 客户甲对接群 · 客户甲-王总');
  assert.equal(at.groupId, 'group:dt:c1');
  assert.equal(at.due, '2026-10-30');
  assert.ok(!JSON.stringify(pack).includes('正文不得入库'), '隐私：消息正文不入包');
  const single = pack.tasks.filter(x => x.title.indexOf('张伟') >= 0)[0];
  assert.equal(single.groupId, '', '单聊不挂群边');
  assert.equal(single.due, '');
  assert.equal(tasksAdapter.build(null).tasks.length, 0);
});

test('本体构建：task 对象 + ownsTask / taskAbout（精确 fact / 别名 confirmed）/ taskInGroup', () => {
  const g = ONTOLOGY.build({
    okr: { user: { nick: '我' }, objectives: [] },
    pool: [{ ecid: 'E1', cid: 101, name: '客户甲' }],
    alias: { customers: { 甲集团: 'E1' }, ignore: [] },
    im: { persons: [], groups: [{ id: 'group:dt:c1', platform: 'dingtalk', name: '客户甲群', custKeys: ['客户甲'] }] },
    tasks: [
      { id: 'task:dt:T1', title: '补报价', status: 'todo', due: '2026-10-20', source: 'dingtalk.task', custKeys: ['客户甲'], groupId: '' },
      { id: 'task:at:a1', title: '@我 · 客户甲群', status: 'todo', source: 'dingtalk.atme', custKeys: [], groupId: 'group:dt:c1' },
      { id: 'task:dt:T3', title: '别名归户', source: 'dingtalk.task', custKeys: ['甲集团'] },
      { id: 'task:dt:T4', title: '无主待办', source: 'dingtalk.task', custKeys: [] }
    ]
  });
  assert.equal(g.objects['task:dt:T1'].type, 'task');
  assert.equal(g.objects['task:dt:T1'].owner, ONTOLOGY.ME);
  assert.ok(g.links.some(l => l.type === 'ownsTask' && l.from === ONTOLOGY.ME && l.to === 'task:dt:T1' && l.basis === 'fact'));
  const about = g.links.filter(l => l.type === 'taskAbout');
  assert.ok(about.some(l => l.from === 'task:dt:T1' && l.to === 'customer:E1' && l.basis === 'fact'), '精确客户名 fact');
  assert.ok(about.some(l => l.from === 'task:dt:T3' && l.to === 'customer:E1' && l.basis === 'confirmed'), '别名 confirmed');
  assert.equal(about.filter(l => l.from === 'task:dt:T4').length, 0, '解析不出不伪造边');
  assert.ok(g.links.some(l => l.type === 'taskInGroup' && l.from === 'task:at:a1' && l.to === 'group:dt:c1'));
  assert.equal(g.stats.objects.task, 4);
});

test('同事事件：单聊命中协作人/BTE 才入图，只记次数与主题；联系人单聊不进', () => {
  const eff = {
    objects: {
      'person:me': { id: 'person:me', uid: 'u-me', type: 'person', role: 'me', name: '示例昵称', fullName: '示例用户(示例昵称)' },
      'person:rel:r1': { id: 'person:rel:r1', uid: 'u-r1', type: 'person', role: 'collaborator', name: '张伟', nick: '小伟' },
      'person:rel:self': { id: 'person:rel:self', uid: 'u-self', type: 'person', role: 'collaborator', name: '示例用户' },
      'person:dt:李静': { id: 'person:dt:李静', uid: 'u-lj', type: 'person', role: 'bte', name: '李静' },
      'person:wx:w1': { id: 'person:wx:w1', uid: 'u-w1', type: 'person', role: 'contact', name: '王芳' },
      'customer:E1': { id: 'customer:E1', uid: 'u-c1', type: 'customer', name: '客户甲', aliases: [] }
    },
    links: []
  };
  const g = events.attach(eff, {
    dingtalk: {
      conversations: [
        { id: 'c1', name: '张伟', single: true, msgCount: 42, lastMsgAt: '2026-10-20 12:00', custKeys: ['客户甲'] },
        { id: 'c2', name: '小伟', single: true, msgCount: 3, lastMsgAt: '2026-10-19 09:00' },
        { id: 'c3', name: '李静', single: true, msgCount: 7, lastMsgAt: '2026-10-18 09:00' },
        { id: 'c4', name: '王芳', single: true, msgCount: 99, lastMsgAt: '2026-10-17 09:00' },
        { id: 'c45', name: '示例用户', single: true, msgCount: 21, lastMsgAt: '2026-10-17 08:00' },
        { id: 'c5', name: '客户甲对接群', single: false, msgCount: 30, lastMsgAt: '2026-10-16 09:00' }
      ],
      reportEvents: [{ title: '日报', time: '2026-10-15 20:00', custKeys: ['客户甲'] }]
    }
  });
  const zw = g.objects['person:rel:r1'].events;
  assert.equal(zw.length, 2, '全名与昵称两条单聊各一条');
  assert.deepEqual(zw.map(e => e.type), ['colleague_chat', 'colleague_chat']);
  assert.equal(zw[0].count, 42);
  assert.deepEqual(zw[0].topics, ['客户甲']);
  assert.ok(!JSON.stringify(g).includes('消息正文'), '无正文字段');
  assert.equal(g.objects['person:rel:self'].events, undefined, '与自己（关系表本人行）的单聊不算同事交流');
  assert.equal(g.objects['person:dt:李静'].events.length, 1, 'BTE 也算同事');
  assert.equal(g.objects['person:wx:w1'].events, undefined, '客户联系人单聊不进同事交流');
  assert.deepEqual(g.objects['person:me'].events.map(e => e.type), ['report']);
  assert.deepEqual(g.objects['customer:E1'].events.map(e => e.type), ['report'], '日报同时挂到提及客户');
});

test('行为留痕：超过上限保留最近 20 条（倒序）', () => {
  const eff = {
    objects: { 'customer:E1': { id: 'customer:E1', uid: 'u1', type: 'customer', name: '客户甲', aliases: [] } },
    links: []
  };
  const calendarEvents = Array.from({ length: 25 }, (_, i) => ({
    title: 'm' + i,
    start: '2026-02-' + String((i % 28) + 1).padStart(2, '0') + 'T00:00:00Z',
    custKeys: ['客户甲']
  }));
  const g = events.attach(eff, { dingtalk: { calendarEvents: calendarEvents } });
  const ev = g.objects['customer:E1'].events;
  assert.equal(ev.length, events.CAP);
  assert.ok(ev[0].at >= ev[ev.length - 1].at, '倒序');
  assert.ok(ev.some(e => e.title === 'm24'), '最近的事件在窗口内');
});

test('时间线：同一事件多主体合并 / 90 天窗口 / 倒序', () => {
  const now = '2026-10-28T10:00:00';
  const eff = {
    objects: {
      'person:me': { id: 'person:me', uid: 'u-me', type: 'person', name: '我', events: [
        { at: '2026-10-15 20:00', type: 'report', source: 'dingtalk', title: '日报' },
        { at: '2026-01-01 20:00', type: 'report', source: 'dingtalk', title: '旧日报' }
      ] },
      'customer:E1': { id: 'customer:E1', uid: 'u-c1', type: 'customer', name: '客户甲', events: [
        { at: '2026-10-15T20:00:00', type: 'report', source: 'dingtalk', title: '日报' }
      ] }
    },
    links: []
  };
  const t = timeline.build(eff, { now: now });
  assert.equal(t.windowDays, timeline.WINDOW_DAYS);
  assert.equal(t.total, 1, '同一事件合并 + 超窗口丢弃');
  const e = t.events[0];
  assert.equal(e.at, '2026-10-15T20:00', '空格时间归一为 ISO 本地格式');
  assert.deepEqual(e.subjectIds.sort(), ['customer:E1', 'person:me']);
  assert.deepEqual(e.subjects.sort(), ['u-c1', 'u-me']);
  assert.match(e.id, /^ev:[0-9a-f]{12}$/);
  assert.equal(e.atMs, timeline.msOf('2026-10-15 20:00'));
});

test('实体 360：待办明细（状态/截止/来源/归属客户/所属群）', () => {
  const eff = {
    objects: {
      'person:me': { id: 'person:me', uid: 'u-me', type: 'person', role: 'me', name: '我' },
      'customer:E1': { id: 'customer:E1', uid: 'u-c1', type: 'customer', name: '客户甲' },
      'group:dt:c1': { id: 'group:dt:c1', uid: 'u-g1', type: 'group', name: '客户甲群' },
      'task:dt:late': { id: 'task:dt:late', uid: 'u-t1', type: 'task', title: '逾期任务', status: 'todo', due: '2026-10-26T10:00:00', source: 'dingtalk.task', priority: 20 },
      'task:at:a1': { id: 'task:at:a1', uid: 'u-t5', type: 'task', title: '@我 · 客户甲群', status: 'doing', due: '2026-10-30', source: 'dingtalk.atme' }
    },
    links: [
      { type: 'ownsTask', from: 'person:me', to: 'task:dt:late', basis: 'fact' },
      { type: 'taskAbout', from: 'task:dt:late', to: 'customer:E1', basis: 'fact' },
      { type: 'taskInGroup', from: 'task:at:a1', to: 'group:dt:c1', basis: 'fact' }
    ]
  };
  const kv = {};
  GM.entity360(eff, 'task:dt:late').kpi.forEach(k => { kv[k.label] = k.value; });
  assert.equal(kv['状态'], '待办');
  assert.equal(kv['截止'], '10-26 10:00', 'ISO 截止按本地时区显示到分钟');
  assert.equal(kv['来源'], '钉钉任务');
  assert.equal(kv['优先级'], 20);
  assert.equal(kv['归属客户'], '客户甲');

  const kv2 = {};
  GM.entity360(eff, 'task:at:a1').kpi.forEach(k => { kv2[k.label] = k.value; });
  assert.equal(kv2['状态'], '进行中');
  assert.equal(kv2['截止'], '10-30', '纯日期截止只显示月日');
  assert.equal(kv2['来源'], '群内@我');
  assert.equal(kv2['所属群'], '客户甲群');
});

test('今日视图：逾期/今日/未来 3 天/待安排 + @我 + 日程 + 同事', () => {
  const eff = {
    objects: {
      'person:me': { id: 'person:me', uid: 'u-me', type: 'person', role: 'me', name: '我' },
      'person:rel:r1': { id: 'person:rel:r1', uid: 'u-r1', type: 'person', name: '张伟' },
      'customer:E1': { id: 'customer:E1', uid: 'u-c1', type: 'customer', name: '客户甲' },
      'group:dt:c1': { id: 'group:dt:c1', uid: 'u-g1', type: 'group', name: '客户甲群' },
      'task:dt:late': { id: 'task:dt:late', uid: 'u-t1', type: 'task', title: '逾期任务', status: 'todo', due: '2026-10-26T10:00:00', source: 'dingtalk.task', priority: 1, custKeys: [] },
      'task:dt:today': { id: 'task:dt:today', uid: 'u-t2', type: 'task', title: '今日任务', status: 'doing', due: '2026-10-28T09:00:00', source: 'dingtalk.task', priority: 2, custKeys: [] },
      'task:dt:soon': { id: 'task:dt:soon', uid: 'u-t3', type: 'task', title: '后天任务', status: 'todo', due: '2026-10-30T09:00:00', source: 'dingtalk.task', priority: 0, custKeys: [] },
      'task:dt:undated': { id: 'task:dt:undated', uid: 'u-t4', type: 'task', title: '没定日子', status: 'todo', due: '', source: 'dingtalk.task', priority: 5, custKeys: [] },
      'task:at:a1': { id: 'task:at:a1', uid: 'u-t5', type: 'task', title: '@我 · 客户甲群', status: 'todo', due: '', source: 'dingtalk.atme', custKeys: [] },
      'task:dt:done': { id: 'task:dt:done', uid: 'u-t6', type: 'task', title: '已完成', status: 'done', due: '2026-10-25T09:00:00', source: 'dingtalk.task' }
    },
    links: [
      { type: 'taskAbout', from: 'task:dt:late', to: 'customer:E1' },
      { type: 'taskInGroup', from: 'task:at:a1', to: 'group:dt:c1' },
      { type: 'awaitingMe', from: 'group:dt:c1', to: 'person:me', count: 3 },
      { type: 'bindsCustomer', from: 'group:dt:c1', to: 'customer:E1', basis: 'confirmed' }
    ]
  };
  const tl = { events: [
    { type: 'meeting', at: '2026-10-29T09:00:00', atMs: Date.parse('2026-10-29T09:00:00'), title: '方案评审', subjectIds: ['customer:E1'] },
    { type: 'colleague_chat', at: '2026-10-27T15:00:00', atMs: Date.parse('2026-10-27T15:00:00'), count: 4, subjectIds: ['person:rel:r1'], topics: ['客户甲'] }
  ] };
  const v = GM.todayView(eff, tl, { now: '2026-10-28T10:00:00' });
  assert.equal(v.ok, true);
  assert.deepEqual(v.tasks.overdue.map(t => t.id), ['task:dt:late']);
  assert.deepEqual(v.tasks.today.map(t => t.id), ['task:dt:today'], '当天更早时点仍算今日，不重复计入逾期');
  assert.deepEqual(v.tasks.soon.map(t => t.id), ['task:dt:soon']);
  assert.deepEqual(v.tasks.undated.map(t => t.id), ['task:dt:undated'], '无截止只留正式任务，@我 归右栏');
  assert.equal(v.tasks.open, 5, 'done 不计');
  assert.equal(v.tasks.overdue[0].custs[0], '客户甲');
  assert.equal(v.awaiting.length, 1);
  assert.equal(v.awaiting[0].count, 3);
  assert.deepEqual(v.awaiting[0].custs, ['客户甲']);
  assert.equal(v.meetings.length, 1);
  assert.deepEqual(v.meetings[0].subjects, ['客户甲']);
  assert.equal(v.colleagues.length, 1);
  assert.equal(v.colleagues[0].name, '张伟');
  assert.equal(v.colleagues[0].count, 4);
  assert.deepEqual(v.colleagues[0].topics, ['客户甲']);
});
