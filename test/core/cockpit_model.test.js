'use strict';
/* 驾驶舱模型（docs/archive/cockpit-revamp-spec.md）：Agent&MaaS 日报 · 本周安排 · 客户群 @我 · 今日任务 */
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../../assets/models/cockpit-model');

const NOW = new Date(2026, 9, 11, 10, 0, 0).getTime();
const day = n => { const d = new Date(2026, 9, 11 + n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const H = 3600000;
const profiles = {
  甲: { pool: '甲科技有限公司', gc: 'GC7', lmGaap: 2e6 },
  丙: { pool: '丙集团有限公司', gc: 'GC3', lmGaap: 1e5 }
};
const ppl = { fetchedAt: new Date(NOW).toISOString(), rows: [
  { projectName: 'P逾期', customerName: '甲科技有限公司', poolName: '甲科技有限公司', projectStageNameCn: '商务谈判', projectPrice: 2e6, expectedContractDate: day(-5) },
  { projectName: 'P潜在', customerName: '甲科技有限公司', poolName: '甲科技有限公司', projectStageNameCn: '潜在商机', projectPrice: 5e6, expectedContractDate: day(-3) },
  { projectName: 'P本周', customerName: '丙集团有限公司', projectStageNameCn: '合同签署', projectPrice: 1e5, expectedGaapStartDate: day(3) }
] };

test('阈值偏好：白名单 + 取整 + 夹逼', () => {
  assert.deepEqual(M.sanitize({ atRecentH: '12.4', x: 1, gaapDropPct: 'abc', pplSoonD: '', atMaxD: 9999 }), { atRecentH: 12, atMaxD: 30 });
  assert.equal(M.thresholds({ atMaxD: 7 }).atMaxD, 7);
  assert.equal(M.thresholds(null).atRecentH, M.DEFAULTS.atRecentH);
});

test('aitableView：未配置 / 无数据日期 / 空快照返回 null；launches 按 kind 拆分，verdict 计数降序', () => {
  assert.equal(M.aitableView({}), null);
  assert.equal(M.aitableView({ aitable: { status: 'unconfigured', date: '2026-10-14' } }), null);
  assert.equal(M.aitableView({ aitable: { status: 'ok', kpi: { maas: 1 } } }), null, '无数据日期视为未就绪');
  assert.equal(M.aitableView({ aitable: { status: 'ok', date: '2026-10-14', kpi: {}, custTop10: { agent: [], maas: [] } } }), null,
    '无核心指标且客户 TOP10 不足 3 条视为空快照');

  const mk = (n, verdict) => ({ cust: '客' + n, maas: 1, agent: 2, total: 3, agentPct: 66.7, verdict });
  const v = M.aitableView({ aitable: {
    status: 'ok', date: '2026-10-14', fetchedAt: '2026-10-15T22:40:03+0800', source: 'DM', href: 'https://e/x',
    kpi: { maas: 11.79, agent: 2.3, total: 14.09 },
    custTop10: { agent: [{ rank: 1, cust: '甲' }], maas: [{ rank: 1, cust: '乙' }, { rank: 2, cust: '丙' }] },
    launches: [{ kind: 'new', cust: '甲' }, { kind: 'surge', cust: '乙' }, { kind: 'other', cust: '丙' }],
    campaign: [mk(1, '待转化机会'), mk(2, '待转化机会'), mk(3, '已转向Agent')],
    conclusions: [{ no: 1, kind: '增长驱动', priority: '高', text: 'T' }],
    seats: { Qoder: { product: 'Qoder', metrics: {} } }
  } });
  assert.equal(v.date, '2026-10-14');
  assert.deepEqual(v.launches.new.map(l => l.cust), ['甲']);
  assert.deepEqual(v.launches.surge.map(l => l.cust), ['乙', '丙'], '非 new 一律进 surge');
  assert.deepEqual(v.verdictSummary, [{ label: '待转化机会', n: 2 }, { label: '已转向Agent', n: 1 }]);
  assert.equal(v.custTop10.agent.length, 1);
  assert.equal(v.seats.Qoder.product, 'Qoder');
  assert.equal(v.href, 'https://e/x');

  const minimal = M.aitableView({ aitable: { status: 'ok', date: '2026-10-14', custTop10: { agent: [1, 2, 3] } } });
  assert.notEqual(minimal, null, '无 kpi 但 TOP10 满 3 条仍渲染');
  assert.deepEqual(minimal.kpi, {});
  assert.deepEqual(minimal.verdictSummary, []);
});

test('weekPlan：只保留未来 span 天内的客户日程，关联 PPL 时在谈阶段优先且最多 3 条', () => {
  assert.equal(M.weekPlan({ now: NOW }), null);
  const dt = { calendarEvents: [
    { title: '甲交流会', startMs: new Date(2026, 9, 13, 14).getTime(), endMs: new Date(2026, 9, 13, 17).getTime(), custKeys: ['甲科技有限公司'] },
    { title: '内部周会', startMs: new Date(2026, 9, 12, 9).getTime(), custKeys: [] },
    { title: '昨天已过', startMs: new Date(2026, 9, 10, 9).getTime(), custKeys: ['甲科技有限公司'] },
    { title: '超出窗口', startMs: new Date(2026, 9, 20, 9).getTime(), custKeys: ['丙集团有限公司'] }
  ] };
  const v = M.weekPlan({ now: NOW, dingtalk: dt, ppl, profiles, custNames: { 甲: '甲', 丙: '丙' } });
  assert.equal(v.eventCount, 1);
  assert.equal(v.days.length, 1);
  assert.equal(v.days[0].key, '2026-10-13');
  assert.equal(v.days[0].label, '周二 10/13');
  const it = v.days[0].items[0];
  assert.equal(it.cust, '甲');
  assert.equal(it.time, '14:00–17:00');
  assert.deepEqual(it.deals.map(d => d.name), ['P逾期', 'P潜在']);
  assert.equal(it.dealTotal, 2);
  assert.equal(it.dealPotential, 1);
  assert.match(it.deals[0].node, /^签约逾期 5 天$/);
  assert.equal(v.hasPpl, true);

  const noPpl = M.weekPlan({ now: NOW, dingtalk: dt, custNames: { 甲: '甲' } });
  assert.equal(noPpl.hasPpl, false);
  assert.deepEqual(noPpl.days[0].items[0].deals, []);
  assert.equal(M.weekPlan(Object.assign({ now: NOW, dingtalk: dt }, { days: 99 })).span, 14);
});

test('pplNextNode 取距今最近的节点；无节点返回 null', () => {
  const t = new Date(2026, 9, 11).getTime();
  assert.equal(M.pplNextNode({ expectedContractDate: day(3), expectedGaapStartDate: day(9) }, t).text, '签约 3 天后');
  assert.equal(M.pplNextNode({ expectedGaapStartDate: day(-2) }, t).text, '起量逾期 2 天');
  assert.equal(M.pplNextNode({}, t), null);
});

/* ---- 客户群 @我（todoFeed）：单聊 / 内部群不进驾驶舱，同群合并 ---- */
const conv = (id, name, custKeys) => ({ id, name, custKeys: custKeys || [] });
const at = (convId, convName, sender, text, atMs) => ({ convId, convName, sender, text, atMs });
const flat = v => Object.values(v.buckets).flat();

test('todoFeed：未开通返回 null；内部群与单聊 @我不进驾驶舱', () => {
  assert.equal(M.todoFeed({}), null);
  assert.equal(M.todoFeed({ now: NOW, dingtalk: { conversations: [] } }), null);
  const dt = { conversations: [conv('c1', '内部群'), conv('c2', '张三'), conv('c3', '【内】乙内部群', ['乙股份有限公司'])], todos: [
    at('c1', '内部群', 'C', '内部事', NOW - H),
    at('c2', '张三', 'D', '单聊', NOW - H),
    at('c3', '【内】乙内部群', 'E', '内部群 @我', NOW - H)
  ] };
  const v = M.todoFeed({ now: NOW, dingtalk: dt });
  assert.equal(v.total, 0, '【内】前缀会话即使带客户标也不进');
  assert.equal(v.convCount, 0);
});

test('todoFeed：客户群 @我归属客户，同群合并取最新一条，近 atRecentH 小时进「今天」', () => {
  const dt = { conversations: [conv('c1', '【客】乙服务群', ['乙股份有限公司'])], todos: [
    at('c1', '【客】乙服务群', 'B', '旧问题', NOW - 3 * H),
    at('c1', '【客】乙服务群', 'A', '新问题', NOW - 2 * H),
    at('c1', '【客】乙服务群', 'C', '最老', NOW - 5 * H)
  ] };
  const v = M.todoFeed({ now: NOW, dingtalk: dt, custNames: { 乙股份有限公司: '乙' } });
  assert.equal(v.total, 1);
  assert.equal(v.convCount, 1);
  const it = v.buckets.today[0];
  assert.equal(it.cust, '乙');
  assert.equal(it.count, 3);
  assert.match(it.title, /乙服务群.*3 条 @我/);
  assert.match(it.detail, /^A：新问题/);
  assert.equal(it.dueText, '2 小时前 @我');
  assert.equal(it.bucket, 'today');
});

test('todoFeed：会话带截止日按截止分桶（逾期 / 今天 / 本周），超一周丢弃', () => {
  const dt = { conversations: [
    conv('over', '【客】甲群', ['甲科技有限公司']),
    conv('today', '【客】乙群', ['乙股份有限公司']),
    conv('week', '【客】丙群', ['丙集团有限公司']),
    conv('far', '【客】丁群', ['丁控股有限公司'])
  ], todos: [
    at('over', '【客】甲群', 'A', '昨天要给的', NOW - H),
    at('today', '【客】乙群', 'A', '今晚要回', NOW - H),
    at('week', '【客】丙群', 'A', '下周要的', NOW - H),
    at('far', '【客】丁群', 'A', '太远了', NOW - H)
  ] };
  const mk = (list, dl) => list.map((t, i) => Object.assign({}, t, { deadline: dl[i] }));
  dt.todos = mk(dt.todos, [day(-1), day(0), day(5), day(10)]);
  const v = M.todoFeed({ now: NOW, dingtalk: dt, custNames: { 甲科技有限公司: '甲', 乙股份有限公司: '乙', 丙集团有限公司: '丙', 丁控股有限公司: '丁' } });
  assert.deepEqual(v.buckets.over.map(i => i.cust), ['甲']);
  assert.deepEqual(v.buckets.today.map(i => i.cust), ['乙']);
  assert.deepEqual(v.buckets.week.map(i => i.cust), ['丙']);
  assert.equal(flat(v).some(i => i.cust === '丁'), false, '截止超 7 天的 @我不展示');
  assert.match(v.buckets.over[0].dueText, /^逾期 1 天/);
  assert.match(v.buckets.today[0].dueText, /^今天/);
});

test('todoFeed：无截止按消息年龄分桶，超过 atMaxD 天淘汰；阈值夹逼生效', () => {
  const dt = { conversations: [conv('c1', '【客】乙群', ['乙股份有限公司'])], todos: [
    at('c1', '【客】乙群', 'A', '三天前', NOW - 3 * 24 * H),
    at('c1', '【客】乙群', 'B', '十天前', NOW - 10 * 24 * H)
  ] };
  const v = M.todoFeed({ now: NOW, dingtalk: dt, custNames: { 乙: '乙' } });
  assert.equal(v.total, 1);
  assert.equal(v.buckets.week[0].bucket, 'week');
  assert.equal(v.th.atRecentH, M.DEFAULTS.atRecentH);
  const tight = M.todoFeed({ now: NOW, dingtalk: dt, th: { atRecentH: 9999, atMaxD: 0.5 } });
  assert.equal(tight.th.atRecentH, 168, 'atRecentH 上限 168');
  assert.equal(tight.th.atMaxD, 1, 'atMaxD 下限 1');
});

/* ---- 今日任务：桥 GET /reply/tasks 的应答（判定结论在本机 sqlite，不进快照） ---- */
const tkItem = (over) => Object.assign({
  fp: 'a1b2c3d4e5f60718', id: 'a1', channel: 'dingtalk', convId: 'cid_dt1', conv: '钉钉客户群',
  cust: 'C2', custKeys: ['C2'], single: false, atMe: true, urgency: 'urgent',
  bucket: 'nobody', title: '催办授权报错', reason: '客户上午追问，我方只有占位回应',
  owner: '钱七', ownerVia: 'manages', confidence: 'high', ruleOnly: false, engine: 'qodercli',
  msgs: 8, at: NOW - 3 * H, judgedAt: NOW - H, day: '2026-10-11', ageDays: null,
  hint: '@我 未回 2 条（等了 180 分钟）'
}, over || {});
const tkView = (over) => Object.assign({
  ok: true, available: true, engine: 'qodercli', dashscopeAllowed: false, day: '2026-10-11',
  updatedAt: new Date(NOW - 2 * H).toISOString(), scanned: 19,
  counts: { nobody: 1, me: 1, handled: 5, none: 4, internal: 6, done: 1, ignored: 1, unjudged: 3 },
  sections: [
    { bucket: 'nobody', label: '无人跟进', items: [tkItem()] },
    { bucket: 'me', label: '需我介入', items: [tkItem({
      fp: 'b2c3d4e5f6071829', id: 'a2', bucket: 'me', channel: 'wechat', single: true, atMe: false,
      urgency: 'mid', conv: '【客】示例信息-QoderCN', title: '回复扩容与折扣口径', owner: '', confidence: 'low'
    })] }
  ],
  actionable: 2, worker: { running: false }
}, over || {});

test('taskFeed：桥离线 / 本机引擎缺失返回 null；只摊 nobody+me 两桶，判掉的去向进过滤账', () => {
  assert.equal(M.taskFeed({}), null);
  assert.equal(M.taskFeed({ tasks: { ok: false, available: true } }), null);
  assert.equal(M.taskFeed({ tasks: { ok: true, available: false } }), null, '本机引擎缺失即整块隐藏');

  const v = M.taskFeed({ now: NOW, tasks: tkView() });
  assert.deepEqual(v.sections.map(s => [s.id, s.title, s.desc]),
    [['nobody', '无人跟进', '客户问题没人接'], ['me', '需我介入', '点名我或无人可代答']]);
  assert.deepEqual(v.sections.map(s => s.count), [1, 1]);
  assert.equal(v.total, 2);
  assert.equal(v.empty, '');
  assert.deepEqual(v.dropped, [{ n: 5, l: '他人已支持' }, { n: 4, l: '无需任务' }, { n: 6, l: '内部沟通' }],
    'done / ignored 不进过滤账——那是我自己处理过的，不是被规则判掉的');
  assert.equal(v.scanned, 19);
  assert.equal(v.unjudged, 3);
  assert.equal(v.day, '2026-10-11');
  assert.equal(v.engine, 'qodercli');
  assert.equal(v.running, false);
  assert.equal(v.updatedAgo, '2 小时前');

  const stray = M.taskFeed({ now: NOW, tasks: tkView({ sections: tkView().sections
    .concat([{ bucket: 'handled', label: '他人已支持', items: [tkItem({ fp: 'c3', bucket: 'handled' })] }]) }) });
  assert.equal(stray.total, 2, '服务端多给的桶不渲染，驾驶舱只认 nobody / me');
  assert.deepEqual(M.TASK_BUCKETS.map(b => b.id), ['nobody', 'me']);
  assert.deepEqual(M.TASK_URGENCY.overdue, ['b', '已拖延'], '拖久了沉底但仍在列，不用红标催');
});

test('taskFeed：卡片展示派生——渠道中文化、紧急度标签、等待时长、hint 去重、深链到消息中心', () => {
  const v = M.taskFeed({ now: NOW, tasks: tkView() });
  const c = v.sections[0].items[0];
  assert.equal(c.channel, '钉钉');
  assert.deepEqual([c.urgCls, c.urgText], ['red', '紧急']);
  assert.equal(c.wait, '等了 3 小时');
  assert.equal(c.hint, '@我 未回 2 条', '候选 hint 里的「（等了 N 分钟）」与 wait 标签重复且单位更差，展示前去掉');
  assert.equal(c.href, 'msgcenter.html#reply=a1');
  assert.equal(c.lowConf, false);
  assert.equal(c.bucket, 'nobody');
  assert.equal(c.at, NOW - 3 * H);

  const m = v.sections[1].items[0];
  assert.equal(m.channel, '微信');
  assert.deepEqual([m.urgCls, m.urgText], ['blue', '待回复']);
  assert.equal(m.single, true);
  assert.equal(m.owner, '');
  assert.equal(m.lowConf, true, '低置信要在卡上看得出来');

  const u = M.taskFeed({ now: NOW, tasks: tkView({ sections: [
    { bucket: 'nobody', items: [tkItem({ urgency: 'whenever', channel: 'slack' })] }
  ] }) }).sections[0].items[0];
  assert.deepEqual([u.urgCls, u.urgText], ['', ''], '未知紧急度不给标签');
  assert.equal(u.channel, '', '未知渠道不猜');
});

test('taskFeed：脏条目过滤、标题兜底、无 id 退回首页、长文本截断', () => {
  const sec = M.taskFeed({ now: NOW, tasks: tkView({ sections: [{ bucket: 'nobody', items: [
    null,
    tkItem({ fp: '' }),
    tkItem({ fp: 'fp3', title: '', conv: '某某群', id: '' }),
    tkItem({ fp: 'fp4', conv: '长'.repeat(60), title: 'T'.repeat(60), reason: 'R'.repeat(120), owner: 'O'.repeat(30) })
  ] }] }) }).sections[0];
  assert.equal(sec.count, 2, 'null 与没有 fp 的条目直接丢');
  assert.equal(sec.items[0].title, '查看 某某群 的未回消息', '模型没给标题就用会话名兜底');
  assert.equal(sec.items[0].href, 'msgcenter.html', '没有候选 id 就退回消息中心，不生成断链');
  assert.equal(sec.items[1].conv.length, 29, 'clip 到 28 加省略号');
  assert.equal(sec.items[1].title.length, 41);
  assert.equal(sec.items[1].reason.length, 91);
  assert.equal(sec.items[1].owner.length, 21);
  assert.match(sec.items[1].conv, /…$/);
});

test('taskFeed：脏输入容错 + 全清时的空态文案', () => {
  const d = M.taskFeed({ tasks: tkView({ counts: 'nope', sections: null, updatedAt: null, scanned: null, worker: null }) });
  assert.deepEqual(d.counts, {});
  assert.deepEqual(d.dropped, []);
  assert.equal(d.scanned, 0);
  assert.equal(d.unjudged, 0);
  assert.equal(d.updatedAt, null);
  assert.equal(d.updatedAgo, '');
  assert.equal(d.running, false);
  assert.equal(d.total, 0);
  assert.match(d.empty, /没有要你亲自处理的任务/);
});

test('waitText：不足一小时算刚来，满一天进天数，候选自带 ageDays 优先', () => {
  assert.equal(M.waitText(NOW - 3 * H, null, NOW), '等了 3 小时');
  assert.equal(M.waitText(NOW - 30 * 60000, null, NOW), '刚来');
  assert.equal(M.waitText(NOW - 2 * 24 * H, null, NOW), '等了 2 天');
  assert.equal(M.waitText(NOW - 30 * 60000, 1.4, NOW), '等了 1 天', '有 ageDays 就以它为准，别用 at 重算');
  assert.equal(M.waitText(0, null, NOW), '', '没有消息时间就不编');
  assert.equal(M.waitText(null, 3, NOW), '');
});

test('strategyView：未配置 / 无主线返回 null，脏条目过滤，长文本截断', () => {
  assert.equal(M.strategyView({}), null);
  assert.equal(M.strategyView({ strategy: { status: 'unconfigured', headline: '主线' } }), null);
  assert.equal(M.strategyView({ strategy: { status: 'ok', pillars: [{ d: '无标题' }] } }), null);
  const v = M.strategyView({ strategy: {
    status: 'ok', headline: '主线'.repeat(100), paths: ['A', '', 'B'],
    stats: [{ n: '1', l: '指标' }, { n: '缺标签' }],
    pillars: [{ tag: 'β', t: '稳住', d: '说明', color: 'blue' }, { t: '未知色', color: 'red;x' }, null],
    shifts: [{ from: '资源', to: '资产' }, { from: '只有起点' }],
    plans: [{ t: '计划一', d: '10×1000' }, {}],
    actions: [{ t: '沉淀案例', href: 'cases.html', go: '案例库' }, { href: 'x.html' }],
    readMore: { t: '延伸阅读', href: 'personal-agent.html' },
    source: { title: '半年会', date: '2026-10-15', href: 42 },
    updatedAt: '2026-10-15'
  } });
  assert.equal(v.headline.length, 121);
  assert.deepEqual(v.paths, ['A', 'B']);
  assert.equal(v.stats.length, 1);
  assert.deepEqual(v.pillars.map(p => p.color), ['blue', '']);
  assert.equal(v.shifts.length, 1);
  assert.equal(v.plans.length, 1);
  assert.deepEqual(v.actions, [{ t: '沉淀案例', href: 'cases.html', go: '案例库' }]);
  assert.equal(v.readMore.href, 'personal-agent.html');
  assert.equal(v.source.href, '', '非字符串链接丢弃');
  assert.equal(v.updatedAt, '2026-10-15');
  assert.equal(M.strategyView({ strategy: { headline: 'x', readMore: { href: 'a.html' } } }).readMore, null, '无标题不出延伸阅读');
});

/* ---- 数字穿透（drillMetric / custChain）----
 * 日报 fixture：甲两侧均有量（合计合并验证），乙仅 MaaS 大幅放量，丙 MaaS 下滑；
 * 工作日志：甲科技近 3 天有动作、丙集团 20 天前有动作（沉默判定）；乙无记录。 */
const AITABLE = {
  status: 'ok', date: day(-1),
  kpi: { maas: 100, agent: 50, total: 150, maasPct: 5, agentPct: -2, totalPct: 2.7,
    seatQoder: 400, seatQoderCn: 300, seatQwen: 248, seatTotal: 948, seatDelta: 34, qwenPaid: 200, qwenTrial: 48 },
  custTop10: {
    maas: [
      { rank: 1, cust: '乙', prev: 10, cur: 60, delta: 50, pct: 500, dual: true, otherGaap: 5, models: [{ model: 'qwen-max', prev: 4, cur: 40, delta: 36 }], attribution: '批量推理上量' },
      { rank: 2, cust: '甲', prev: 30, cur: 40, delta: 10, pct: 33.3, otherGaap: 2, models: [{ model: 'qwen-plus', delta: 10 }], attribution: '' },
      { rank: 3, cust: '丙', prev: 30, cur: 20, delta: -10, pct: -33.3, otherGaap: 0, models: [], attribution: '项目收尾' }
    ],
    agent: [
      { rank: 1, cust: '甲', prev: 20, cur: 40, delta: 20, pct: 100, product: 'Qoder', otherGaap: 40, agentPct: 50, attribution: '席位扩容' },
      { rank: 2, cust: '丁', prev: 10, cur: 8, delta: -2, pct: -20, product: '千问', otherGaap: 0, agentPct: 100, attribution: '' }
    ]
  },
  launches: [{ kind: 'new', cust: '乙', model: 'qwen-max', prev: 0, cur: 20, delta: 20, pct: null, versionSignal: false }],
  campaign: [{ cust: '甲', maas: 40, agent: 40, total: 80, agentPct: 50, verdict: '已转向Agent' }],
  conclusions: [
    { no: 1, kind: 'MaaS增长驱动', priority: '高', cust: '乙', text: '乙放量' },
    { no: 2, kind: '席位运营', priority: '', cust: '', text: '千问席位净增' }
  ],
  seats: { 千问: { product: '千问', metrics: { 席位: { prev: 240, cur: 248, delta: 8, unit: '席', note: '扩容 8 席' } } } },
  trend: [{ date: day(-2), maas: 90, agent: 52, total: 142, seats: 914 }, { date: day(-1), maas: 100, agent: 50, total: 150, seats: 948 }]
};
const WORKLOG = { rows: [
  { recordId: 'w1', date: day(-3), title: '甲科技 POC 汇报', customer: '甲科技有限公司', category: 'POC', topic: '', note: '通过', sourceChannel: '钉钉', sourceKey: 'Qoder主会话', active: true },
  { recordId: 'w2', date: day(-20), title: '丙集团季度回顾', customer: '丙集团有限公司', category: '复盘', note: '', sourceChannel: '手工', sourceKey: '手工', active: true },
  { recordId: 'w3', date: day(-1), title: '已停用记录', customer: '甲科技有限公司', category: '其他', active: false }
] };
const DT = {
  _fetchedAt: new Date(NOW - 2 * H).toISOString(),
  conversations: [
    { id: 'c1', name: '甲项目群', custKeys: ['甲'], btePersons: ['王BTE'] },
    { id: 'c2', name: '乙交流群', custKeys: ['乙'], btePersons: [] }
  ],
  contextMsgs: [
    { convId: 'c1', convName: '甲项目群', sender: '李总', time: '2026-10-10 15:00', atMs: NOW - 20 * H, atMe: true, text: '下周安排 POC 复测' },
    { convId: 'c9', convName: '无关群', sender: '路人', time: '2026-10-10 15:00', atMs: NOW, atMe: false, text: '与客户无关' }
  ],
  tasks: [
    { taskId: 't1', title: '给甲发 POC 报告', dueMs: NOW - 24 * H, custKeys: ['甲'] },
    { taskId: 't2', title: '内部周会', dueMs: NOW + 24 * H, custKeys: [] }
  ],
  calendarEvents: [
    { title: '甲季度评审', startMs: new Date(2026, 9, 13, 14).getTime(), custKeys: ['甲'] }
  ],
  todos: [
    { convId: 'c1', convName: '甲项目群', sender: '李总', text: '报告发我', deadline: day(-1), atMs: NOW - 30 * H }
  ]
};
const CHAIN_IN = { now: NOW, aitable: AITABLE, worklog: WORKLOG, dingtalk: DT, ppl, profiles, custNames: { 甲: '甲', 乙: '乙', 丙: '丙' } };

test('drillMetric：客户贡献排序与占比、合计侧同客户合并、席位侧走 GAAP 近似口径', () => {
  assert.equal(M.drillMetric({ aitable: AITABLE }, 'agent') != null, true);
  const maas = M.drillMetric({ aitable: AITABLE }, 'maas');
  assert.deepEqual(maas.contributors.map(r => r.cust), ['乙', '甲', '丙'], '按 |Δ| 降序');
  assert.equal(maas.contributors[0].share, 71, '占比＝|Δ|/Σ|Δ|，四舍五入');
  assert.equal(maas.proxy, false);
  assert.equal(maas.signals.length, 1, '新上量信号进入 MaaS 侧');
  assert.ok(maas.conclusions.some(c => c.text === '乙放量'), '关联客户结论保留');
  assert.ok(!maas.conclusions.some(c => c.text === '千问席位净增'), '无关结论被滤掉');

  const total = M.drillMetric({ aitable: AITABLE }, 'total');
  const jia = total.contributors.filter(r => r.cust === '甲')[0];
  assert.equal(jia.delta, 30, '合计侧甲＝MaaS +10 与 Agent +20 合并');
  assert.equal(total.contributors[0].cust, '乙');

  const seat = M.drillMetric({ aitable: AITABLE }, 'seat');
  assert.equal(seat.cur, 948);
  assert.equal(seat.delta, 34);
  assert.equal(seat.proxy, true, '席位无客户级快照，显式近似口径');
  assert.deepEqual(seat.split.map(s => s.label), ['Qoder', 'Qoder CN', '千问']);
  assert.equal(seat.products[0].metrics[0].delta, 8);
  assert.equal(M.drillMetric({ aitable: { status: 'ok', date: day(-1), kpi: {}, custTop10: { agent: [1, 2, 3] } } }, 'maas'), null, '无该侧 KPI 返回 null');
});

test('custChain：动作时间线按客户过滤、商机节点、相关人来源与规划聚合', () => {
  const c = M.custChain(CHAIN_IN, '甲');
  assert.equal(c.found, true);
  assert.deepEqual(c.actions.rows.map(r => r.title), ['甲科技 POC 汇报'], '停用记录不进时间线');
  assert.deepEqual(c.deals.map(d => d.name), ['P逾期', 'P潜在']);
  assert.match(c.deals[0].node.text, /^签约逾期/);
  assert.deepEqual(c.plans.nodes.map(n => n.label), ['签约逾期 5 天', '签约逾期 3 天'], '节点 label 取 text 而非整个对象');
  assert.deepEqual(c.people.bte, ['王BTE']);
  assert.deepEqual(c.people.senders, ['李总']);
  assert.deepEqual(c.plans.todos.map(t => t.title), ['给甲发 POC 报告']);
  assert.equal(c.plans.todos[0].overdue, true);
  assert.equal(c.plans.events[0].title, '甲季度评审');
  assert.equal(c.plans.groupTodos.length, 1);
  assert.equal(c.plans.verdict, '已转向Agent');
  assert.equal(c.daily.sides.length, 2, '甲两侧日报证据齐全');

  const unknown = M.custChain(CHAIN_IN, '不存在客户');
  assert.equal(unknown.found, false);
  assert.notEqual(unknown.empty, '');
});

/* ---------- teamFeed：驾驶舱「团队动向」 ---------- */

const TEAM_BASE = {
  status: 'ok', _fetchedAt: '2026-10-21T02:00:00.000Z', days: 14,
  people: [
    { name: '辰赫', cls: 'sa', count: 3, lastAt: '2026-10-21T01:00:00.000Z' },
    { name: '兆慧', cls: 'bte', count: 2, lastAt: '2026-10-20T01:00:00.000Z' },
    { name: '路人丙', cls: 'other', count: 1, lastAt: '2026-10-19T01:00:00.000Z' }
  ],
  reports: [
    { sender: '辰赫', at: '2026-10-21T01:00:00.000Z', title: '辰赫的日报-1021' },
    { sender: '兆慧', at: '2026-10-20T01:00:00.000Z', title: '兆慧的日报-1020' },
    { sender: '路人丙', at: '2026-10-19T01:00:00.000Z', title: '路人丙的日志-1019' }
  ]
};

test('teamFeed：unconfigured / 空窗口返回 null（整块隐藏）', () => {
  assert.equal(M.teamFeed({}), null);
  assert.equal(M.teamFeed({ team: { status: 'unconfigured' } }), null);
  assert.equal(M.teamFeed({ team: Object.assign({}, TEAM_BASE, { reports: [] }) }), null);
});

test('teamFeed：无 AI 判定回退各成员最新一篇（最多 6 人）', () => {
  const v = M.teamFeed({ team: TEAM_BASE });
  assert.equal(v.fallback, true);
  assert.equal(v.total, 3);
  assert.equal(v.items.length, 3);
  assert.equal(v.items[0].name, '辰赫');
  assert.equal(v.items[0].cls, 'sa');
  assert.equal(v.items[0].text, '辰赫的日报-1021');
  /* people 超过 6 人只取前 6 */
  const many = Object.assign({}, TEAM_BASE, {
    people: Array.from({ length: 8 }, (_, i) => ({ name: 'p' + i, cls: 'other', count: 1 })),
    reports: Array.from({ length: 8 }, (_, i) => ({ sender: 'p' + i, at: '', title: 't' + i }))
  });
  assert.equal(M.teamFeed({ team: many }).items.length, 6);
});

test('teamFeed：AI highlights 按 name 归类 SA/BTE、important 置顶、截 6 条', () => {
  const hls = [
    { name: '辰赫', cust: '某某银行', text: '核心系统割接完成', kind: '交付', at: '2026-10-21', important: false },
    { name: '兆慧', cust: '某某保险', text: '商务谈判进入最后轮', kind: '风险', at: '2026-10-20', important: true },
    { name: '陌生长名', cust: '', text: '未进台账的新人进展', kind: '其他', at: '', important: false }
  ];
  const team = Object.assign({}, TEAM_BASE, { _ai: { overall: '交付推进顺利，兆慧侧有风险待跟进', highlights: hls, focus: [], stale: false, at: '2026-10-21T02:00:00.000Z' } });
  const v = M.teamFeed({ team });
  assert.equal(v.fallback, false);
  assert.equal(v.total, 3);
  assert.equal(v.overall, '交付推进顺利，兆慧侧有风险待跟进');
  assert.equal(v.stale, false);
  /* important 置顶 */
  assert.equal(v.items[0].name, '兆慧');
  assert.equal(v.items[0].important, true);
  assert.equal(v.items[0].cls, 'bte');
  assert.equal(v.items[1].name, '辰赫');
  assert.equal(v.items[1].cls, 'sa');
  /* 未进台账人名归 other */
  assert.equal(v.items[2].cls, 'other');
});

test('teamFeed：stale 判定与 overall 截断、days 缺省 14', () => {
  const team = Object.assign({}, TEAM_BASE, {
    days: 7,
    _ai: { overall: '长'.repeat(300), highlights: [{ name: '辰赫', text: 'x', kind: '交付', important: false }], focus: [], stale: true }
  });
  const v = M.teamFeed({ team });
  assert.equal(v.days, 7);
  assert.equal(v.stale, true);
  assert.ok(v.overall.length <= 161 && v.overall.endsWith('…'), 'overall 截 160 字符加省略号');
});

/* ---- 千问办公：席位使用率 × 积分消耗 ---- */
test('qwenView：使用率/分配率/积分口径与多日趋势', () => {
  const v = M.aitableView({ aitable: {
    status: 'ok', date: '2026-01-02',
    kpi: { maas: 10, seatQwen: 2483 },
    custTop10: { agent: [], maas: [] },
    seats: { '千问办公': { product: '千问办公', metrics: {
      '在用席位数': { prev: 2483, cur: 2483, delta: 0, unit: '个' },
      '付费权益席位数': { prev: 1500, cur: 1563, delta: 63, unit: '个' },
      '免费试用席位数': { prev: 900, cur: 920, delta: 20, unit: '个' },
      '已分配席位数': { prev: 937, cur: 944, delta: 7, unit: '个', note: '口径不同于在用席位数' },
      '当日消耗credits席位数': { prev: 275, cur: 280, delta: 5, unit: '个' },
      '当日消耗Credits': { prev: 496.64, cur: 757.01, delta: 260.37, unit: 'Credits' },
      '当日GAAP': { prev: 0, cur: 0, delta: 0, unit: '万元' }
    } } },
    trend: [
      { date: '2026-01-01', qwen: { seats: 2483, assigned: 937, active: 275, credits: 496.64 } },
      { date: '2026-01-02', qwen: { seats: 2483, assigned: 944, active: 280, credits: 757.01 } }
    ]
  } });
  const q = v.qwen;
  assert.equal(q.rates.use, 11.3, '使用率＝活跃 ÷ 在用');
  assert.equal(q.rates.alloc, 38, '分配率＝已分配 ÷ 在用');
  assert.equal(q.rates.activeAlloc, 29.7, '已分配活跃率＝活跃 ÷ 已分配');
  assert.equal(q.rates.paidShare, 62.9, '付费占比＝付费权益 ÷ 在用');
  assert.equal(q.perActive, 2.7, '人均 Credits＝当日消耗 ÷ 活跃席位');
  assert.equal(q.credits.pct, 52.4, '积分环比');
  assert.equal(q.gaap.cur, 0);
  assert.equal(q.trend.length, 2);
  assert.equal(q.trend[1].useRate, 11.3, '趋势逐日算使用率');
});

test('qwenView：平铺指标（上游 10-29 起写法）照样取在用/付费/试用，缺活跃与积分时不算率', () => {
  const v = M.aitableView({ aitable: {
    status: 'ok', date: '2026-10-29', kpi: { maas: 10, seatQwen: 2483 },
    custTop10: { agent: [], maas: [] },
    seats: { '千问办公': { product: '千问办公', metrics: {
      '在用席位': { prev: 2483, cur: 2483, delta: 0, unit: '个', note: '10-29未产出沿用10-28' },
      '付费权益': { prev: null, cur: 1563, delta: null, unit: '个', note: '' },
      '免费试用': { prev: null, cur: 920, delta: null, unit: '个', note: '' }
    } } },
    trend: [{ date: '2026-10-29', qwen: { seats: 2483, paid: 1563, trial: 920 } }]
  } });
  const q = v.qwen;
  assert.equal(q.seats.cur, 2483);
  assert.equal(q.paid.cur, 1563);
  assert.equal(q.trial.cur, 920);
  assert.equal(q.rates.paidShare, 62.9);
  assert.equal(q.rates.use, null, '缺活跃席位不臆造使用率');
  assert.equal(q.credits, null);
  assert.equal(q.trend[0].useRate, null);
});

test('qwenView：缺席位行时回退核心指标，算不出使用率；完全无千问返回 null', () => {
  const fallback = M.aitableView({ aitable: {
    status: 'ok', date: '2026-01-02', kpi: { maas: 1, seatQwen: 100, qwenPaid: 60, qwenTrial: 40 },
    custTop10: { agent: [], maas: [] }, seats: {}
  } });
  assert.equal(fallback.qwen.seats.cur, 100);
  assert.equal(fallback.qwen.rates.paidShare, 60);
  assert.equal(fallback.qwen.rates.use, null, '无活跃席位不臆造使用率');
  assert.equal(fallback.qwen.credits, null);
  assert.equal(fallback.qwen.trend.length, 1, '旧快照无趋势时用当日席位补齐一个点');
  assert.equal(fallback.qwen.trend[0].useRate, null);

  const none = M.aitableView({ aitable: {
    status: 'ok', date: '2026-01-02', kpi: { maas: 1 },
    custTop10: { agent: [], maas: [] }, seats: { Qoder: { product: 'Qoder', metrics: {} } }
  } });
  assert.equal(none.qwen, null, '无千问数据整块隐藏');
});

/* 2026-11-03 起上游最新分区只回在用/付费/试用/活跃/Credits，已分配席位缺行 */
const QWEN_GAP = {
  status: 'ok', date: '2026-11-03', kpi: { maas: 10 },
  custTop10: { agent: [], maas: [] },
  seats: {
    'Qoder CN': { product: 'Qoder CN', metrics: {
      '在用席位数': { prev: 593, cur: 593, delta: 0, unit: '个', note: '数据日 2026-11-02' },
      '已分配席位数': { prev: 588, cur: 585, delta: -3, unit: '个', note: '数据日 2026-11-02' }
    } },
    '千问办公': { product: '千问办公', metrics: {
      '在用席位数': { prev: 2483, cur: 2483, delta: 0, unit: '个' },
      '当日消耗credits席位数': { prev: 310, cur: 354, delta: 44, unit: '个' },
      '当日消耗Credits': { prev: 0.215, cur: 0.603, delta: 0.388, unit: '万元' }
    } }
  },
  trend: [
    { date: '2026-11-02', qwen: { seats: 2483, assigned: 1043, active: 310 } },
    { date: '2026-11-03', qwen: { seats: 2483, active: 354, credits: 0.603 } }
  ]
};
test('qwenView：最新分区缺已分配时回退 7 天内最后值，并带 asOf 标注', () => {
  const v = M.aitableView({ aitable: QWEN_GAP });
  const q = v.qwen;
  assert.equal(q.rates.alloc, 42, '1043 ÷ 2483');
  assert.equal(q.allocMeta.assigned, 1043);
  assert.equal(q.allocMeta.asOf, '2026-11-02');
  assert.equal(q.allocMeta.fallback, true, '回退值必须标记，页面不得冒充当日');
  assert.equal(q.rates.activeAlloc, 33.9, '354 ÷ 1043');
  assert.equal(q.assigned, null, '当日指标仍保持缺失，不伪造');
});

test('qwenView：回退超过 7 天不沿用；allocRows 只收同时有在用与已分配的产品', () => {
  const old = M.aitableView({ aitable: Object.assign({}, QWEN_GAP, {
    trend: [{ date: '2026-10-20', qwen: { seats: 2483, assigned: 1000, active: 300 } }]
  }) });
  assert.equal(old.qwen.rates.alloc, null, '14 天前的已分配值不再当作当前分配率');
  assert.equal(old.qwen.allocMeta.fallback, false);

  const v = M.aitableView({ aitable: QWEN_GAP });
  assert.equal(v.allocRows.length, 2);
  assert.equal(v.allocRows[0].primary, true, '订阅用量是主读数');
  assert.equal(v.allocRows[0].name, '订阅用量');
  assert.equal(v.allocRows[0].pct, 42);
  assert.equal(v.allocRows[0].asOf, '2026-11-02');
  const cn = v.allocRows.find(r => r.name === 'Qoder CN');
  assert.equal(cn.pct, 98.7, '585 ÷ 593');
  assert.equal(cn.asOf, '2026-11-02', '备注里的数据日期要保留');
});
