'use strict';
/* 内置演示快照：合成数据，不含任何真实客户、同事或经营数据。
 * 页面脚本按全局变量读取；未列出的 data/*.js 由 demo.js 回落到仓库 *.example 模板。 */

function iso() { return new Date().toISOString(); }
function ymd(d) {
  const x = d || new Date();
  return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
}
function daysAgo(n) { return new Date(Date.now() - n * 86400000); }
function snap(global, value) {
  return 'window.' + global + ' = ' + JSON.stringify(value).replace(/</g, '\\u003c') + ';\n';
}

const OW_DATASOURCE = require('../../assets/models/datasource-model');
const OW_PLUGINS = require('../../assets/models/plugins-model');

/* 演示只展示有合成数据的业务页（驾驶舱 / 待办 / 钉钉 / 案例）；其余页面显式置不可见。
 * pages/plugins 留空会被前端当成「旧快照」全开放，等于绕过页面门禁；core 页恒可见。 */
const DEMO_PAGES = ['index', 'todo', 'dingtalk', 'cases'];

function capsSnapshot(at) {
  const ctl = {};
  for (const c of OW_DATASOURCE.caps) for (const p of c.pages || []) (ctl[p] = ctl[p] || []).push(c.id);
  const plugins = {};
  for (const pl of OW_PLUGINS.plugins) {
    const core = pl.core === true;
    plugins[pl.id] = {
      id: pl.id, mode: core ? 'core' : 'auto', caps: ctl[pl.id] || [], depsOk: true,
      visible: core || DEMO_PAGES.indexOf(pl.id) >= 0, guide: pl.guide || null
    };
  }
  const pages = {};
  for (const id of Object.keys(ctl)) pages[id] = DEMO_PAGES.indexOf(id) >= 0;
  return { generatedAt: at, caps: {}, pages, plugins, atoms: {}, registry: {} };
}

function usageRows() {
  const names = ['客户 A', '客户 B', '客户 C', '客户 D', '客户 E', '客户 F'];
  const gcs = ['GC5', 'GC6', 'GC1', 'GC3', 'GC0', 'GC7'];
  return names.map(function (name, i) {
    const ecs = 800 + i * 640;
    return {
      cid: 'demo-' + (i + 1),
      name: name,
      gc: gcs[i],
      biz: ['电商', '金融', '制造', '教育', '物流', '医疗'][i],
      area: '华东 / 上海',
      ecs_vcpu: ecs,
      ecs_vcpu_d: [0.081, -0.032, 0.015, 0.064, -0.018, 0.042][i],
      ecs_inst: 12 + i * 5,
      oss_tb: 38.5 + i * 17.25,
      net_cu: 1200 + i * 430,
      bw95: 0.42 + i * 0.11,
      net_up: 8600 + i * 1200,
      net_down: 9400 + i * 1500,
      db_cpu: 640 + i * 220,
      db_inst: 3 + i,
      alerts: { wow: [], mom: [], qoq: [] },
      wowAlert: [],
      trend: { d: [ymd(daysAgo(2)), ymd(daysAgo(1)), ymd()], ecs: [ecs - 40, ecs - 10, ecs], oss: [38 + i, 38.2 + i, 38.5 + i * 17.25], net: [1100 + i * 400, 1150 + i * 400, 1200 + i * 430] }
    };
  });
}

function todoItems() {
  const now = Date.now();
  return [
    { id: 'demo:reply:1', src: 'reply', title: '回复客户 A 的扩容确认', dueMs: now - 3600000, dueKind: 'due', dueText: '今天 10:00', bucket: 'overdue', atMe: true, owner: '我', link: '' },
    { id: 'demo:atme:2', src: 'atme', title: '客户 B 群里 @我：方案页已更新', dueMs: now + 5400000, dueKind: 'soft', dueText: '今天', bucket: 'today', atMe: true, owner: '我', link: '' },
    { id: 'demo:chat:3', src: 'chat', title: '整理客户 C 的 POC 复盘', dueMs: now + 86400000, dueKind: 'due', dueText: '明天 15:00', bucket: 'tomorrow', atMe: false, owner: '我', link: '' },
    { id: 'demo:approval:4', src: 'approval', title: '审批：客户 D 折扣申请', dueMs: now + 2 * 86400000, dueKind: 'due', dueText: '本周内', bucket: 'week', atMe: false, owner: '我', link: '' },
    { id: 'demo:task:5', src: 'task', title: '补全客户 E 的用量周报', dueMs: now + 5 * 86400000, dueKind: 'soft', dueText: '本周', bucket: 'week', atMe: false, owner: '我', link: '' },
    { id: 'demo:oppty:6', src: 'oppty', title: '跟进客户 F 的二期商机', dueMs: now + 12 * 86400000, dueKind: 'soft', dueText: '更晚', bucket: 'later', atMe: false, owner: '我', link: '' },
    { id: 'demo:feishu:7', src: 'feishu', title: '飞书：补齐客户 G 的交付清单', dueMs: now + 86400000, dueKind: 'due', dueText: '明天 18:00', bucket: 'tomorrow', atMe: true, owner: '我', link: '' }
  ];
}

function usageStats() {
  const items = todoItems();
  const count = b => items.filter(x => x.bucket === b).length;
  return {
    pending: items.length, overdue: count('overdue'), today: count('today'), tomorrow: count('tomorrow'),
    week: count('week'), later: count('later'), high: 2, atMe: items.filter(x => x.atMe).length,
    closed: 0, events: 0, bySrc: { reply: 1, atme: 1, chat: 1, approval: 1, task: 1, oppty: 1, feishu: 1 },
    byBucket: { overdue: count('overdue'), today: count('today'), tomorrow: count('tomorrow'), week: count('week'), later: count('later') }
  };
}

function build() {
  const at = iso(), today = ymd(), out = new Map();
  const customers = usageRows();

  out.set('_site.js', snap('__SA_SITE__', {
    generatedAt: at, demo: true,
    brand: { title: 'Open Workbench · 演示', subtitle: 'Personal Ontology Workbench', logo: '' },
    entries: [], syshost: []
  }));
  out.set('_caps.js', snap('__SA_CAPS__', capsSnapshot(at)));
  out.set('demo_alias.js', snap('__DEMO_ALIAS__', {}));
  out.set('campaign.js', snap('__CAMPAIGN__', {
    _fetchedAt: at, status: 'ok',
    meta: {
      '客户 A': { maasW: 12.4, agentW: 44.6, maasRk: 3, agentRk: 1, mc: '公有云', seg: 'tka' },
      '客户 B': { maasW: 9.8, agentW: 35.9, maasRk: 5, agentRk: 2, mc: '公有云', seg: 'tka' },
      '客户 C': { maasW: 7.2, agentW: 30.2, maasRk: 6, agentRk: 3, mc: '混合云', seg: 'ska' },
      '客户 D': { maasW: 24.1, agentW: 18.5, maasRk: 1, agentRk: 5, mc: '公有云', seg: 'tka' },
      '客户 E': { maasW: 17.4, agentW: 12.1, maasRk: 2, agentRk: 7, mc: '混合云', seg: 'ska' },
      '客户 F': { maasW: 11.6, agentW: 8.4, maasRk: 4, agentRk: 9, mc: '公有云', seg: 'ka' }
    },
    base: { maas: 128.5, agent: 356.2 },
    labels: {
      footer: '演示数据：GAAP 为客户池口径，MaaS/Agent 为战役口径，不可相加。',
      scope: '金额为战役口径，只列演示池内有数值的客户。',
      nosum: '三套口径分别标注来源。'
    },
    segDefs: [
      { seg: 'tka', cls: 'blue', label: 'TKA', desc: '战略客户' },
      { seg: 'ska', cls: 'purple', label: 'SKA', desc: '重点客户' },
      { seg: 'ka', cls: 'amber', label: 'KA', desc: '成长客户' }
    ],
    focus: [
      { keys: ['客户 A', '客户 D'], text: '确认扩容窗口与二期商机节奏', tag: '本周', tagCls: '' },
      { keys: ['客户 B', '客户 C'], text: '补齐 POC 指标并推进报价', tag: '待跟进', tagCls: 'amber' }
    ]
  }));

  out.set('health.js', snap('__SA_HEALTH__', {
    generatedAt: at,
    groups: [
      { id: 'data', name: '系统探针', state: 'ok', note: '内置演示数据', ok: 3, total: 3 },
      { id: 'cust', name: '客户池', state: 'ok', note: '内置演示数据', ok: 1, total: 1 }
    ],
    cli: [
      { k: 'a1', name: 'a1（Aone / 内网研发）', ico: '🅰', group: 'cli', status: 'ok', note: '演示登录态', checkedAt: at },
      { k: 'dws', name: '钉钉 DWS', ico: '💬', group: 'cli', status: 'ok', note: '演示登录态', checkedAt: at },
      { k: 'aliyun', name: 'aliyun CLI（阿里云 OpenAPI）', ico: '☁️', group: 'cli', status: 'ok', note: '演示登录态', checkedAt: at }
    ],
    mcp: { sources: [], servers: [], summary: {} },
    cookie: {
      status: 'ok',
      platforms: [
        { key: 'devata', name: '鲲鹏 / 企典 Cookie', status: 'ok', note: '演示会话', checkedAt: at },
        { key: 'crd', name: 'CRD 目标管理', status: 'ok', note: '演示会话', checkedAt: at },
        { key: 'codict', name: '企典（co-dict）会话', status: 'ok', note: '演示会话', checkedAt: at }
      ]
    },
    counts: { sources: 6, demos: 1 }
  }));
  out.set('data.js', snap('__SA_DATA__', { generatedAt: at, syshealth: { status: 'ok', note: '演示' }, sources: {} }));
  out.set('sysstatus.js', snap('__SYS_STATUS__', { generatedAt: at, status: 'ok', note: '演示快照' }));

  out.set('aitable_daily.js', snap('__AITABLE_DAILY__', (function () {
    const trend = [7, 6, 5, 4, 3, 2, 1, 0].map(function (n, i) {
      return {
        date: ymd(daysAgo(n)), agent: 286 + i * 10, maas: 96 + i * 4, total: 382 + i * 14,
        qwen: { seats: 232 + i * 4, assigned: 198 + i * 3, active: 128 + i * 4, credits: 68000 + i * 2600 }
      };
    });
    return {
      fetchedAt: at, status: 'ok', source: '内置演示数据', href: '', date: today,
      kpi: {
        maas: 128.5, agent: 356.2, total: 484.7, maasPct: 2.4, agentPct: 5.1, totalPct: 4.3,
        seatQoder: 120, seatQoderCn: 80, seatQwen: 260, seatTotal: 460, seatDelta: 12,
        qwenPaid: 182, qwenTrial: 78, qwenCredits: 156
      },
      trend: trend,
      custTop10: {
        agent: [
          { rank: 1, cust: '客户 A', prev: 38.2, cur: 44.6, delta: 6.4, pct: 16.8, dual: true, otherGaap: 9.8, models: [{ model: 'qwen-max', delta: 3.2 }, { model: 'qwen-plus', delta: 1.4 }] },
          { rank: 2, cust: '客户 B', prev: 31.5, cur: 35.9, delta: 4.4, pct: 14.0, dual: false, otherGaap: null, models: [{ model: 'qwen-max', delta: 2.1 }] },
          { rank: 3, cust: '客户 C', prev: 28.8, cur: 30.2, delta: 1.4, pct: 4.9, dual: true, otherGaap: 6.2, models: [{ model: 'qwen-vl', delta: 0.9 }] }
        ],
        maas: [
          { rank: 1, cust: '客户 D', prev: 18.6, cur: 24.1, delta: 5.5, pct: 29.6, dual: true, otherGaap: 11.3, models: [{ model: 'qwen-max', delta: 3.8 }] },
          { rank: 2, cust: '客户 E', prev: 15.2, cur: 17.4, delta: 2.2, pct: 14.5, dual: false, otherGaap: null, models: [{ model: 'qwen-plus', delta: 1.2 }] }
        ]
      },
      modelTop10: [
        { rank: 1, name: 'qwen-max', prev: 86.2, cur: 94.8, delta: 8.6, pct: 10.0 },
        { rank: 2, name: 'qwen-plus', prev: 54.1, cur: 57.0, delta: 2.9, pct: 5.4 }
      ],
      productChanges: [], launches: [{ kind: 'new', title: '客户 A 开通 qwen-vl 批量推理' }], scenarios: [],
      campaign: [
        { cust: '客户 A', maas: 12.4, agent: 44.6, total: 57.0, agentPct: 78.2, verdict: '已转向Agent' },
        { cust: '客户 D', maas: 24.1, agent: 18.5, total: 42.6, agentPct: 43.4, verdict: 'MaaS为主' },
        { cust: '客户 B', maas: 9.8, agent: 35.9, total: 45.7, agentPct: 78.6, verdict: 'Agent为主' }
      ],
      conclusions: [{ text: '当日增量主要来自客户 A 与客户 D；建议把扩容确认与二期商机排进本周重点。' }],
      seats: {
        qwen: {
          product: '千问办公',
          metrics: {
            '在用席位数': { cur: 260, prev: 248, unit: '席' },
            '付费权益席位数': { cur: 182, prev: 170, unit: '席' },
            '免费试用席位数': { cur: 78, prev: 78, unit: '席' },
            '已分配席位数': { cur: 220, prev: 210, unit: '席' },
            '当日消耗credits席位数': { cur: 156, prev: 142, unit: '席' },
            '当日消耗Credits': { cur: 86400, prev: 80200, unit: 'Credits' }
          }
        }
      }
    };
  })()));

  out.set('dingtalk.js', snap('__DINGTALK__', {
    _fetchedAt: at, status: 'ok', note: '内置演示数据',
    stats: { groups: 8, messages: 42, todos: 3, btes: 0 },
    window: { days: 7 }, scan: { totalGroups: 8, conversations: 42, messagesScanned: 120, truncated: false },
    conversations: [
      { id: 'demo-conv-1', name: '客户 A · 交付群', type: 'group', tags: ['客户', '交付'], lastAt: at, msgCount: 18 },
      { id: 'demo-conv-2', name: '客户 B · POC 群', type: 'group', tags: ['客户', 'POC'], lastAt: at, msgCount: 11 },
      { id: 'demo-conv-3', name: '客户 C · 商务群', type: 'group', tags: ['客户', '商务'], lastAt: at, msgCount: 7 },
      { id: 'demo-conv-4', name: '方案评审临时群', type: 'group', tags: ['内部'], lastAt: at, msgCount: 6 }
    ],
    todos: [
      { id: 'demo-dt-1', title: '确认客户 A 扩容窗口', atMe: true, convName: '客户 A · 交付群', dueText: '今天' },
      { id: 'demo-dt-2', title: '补充客户 B POC 指标', atMe: true, convName: '客户 B · POC 群', dueText: '明天' },
      { id: 'demo-dt-3', title: '给客户 C 发报价更新', atMe: false, convName: '客户 C · 商务群', dueText: '本周' }
    ],
    contextMsgs: [], btes: [], custSeg: {}
  }));

  const items = todoItems();
  out.set('todo.js', snap('__TODO__', {
    version: 1, updatedAt: at, generatedBy: '内置演示数据', now: Date.now(), stats: usageStats(),
    sources: {
      reply: { t: '待回复 / 候选', ok: true, updatedAt: at, count: 1, note: '' },
      dingtalk: { t: '钉钉会话', ok: true, updatedAt: at, count: 1, note: '' },
      today: { t: '当日活跃会话', ok: true, updatedAt: at, count: 1, note: '' },
      devata: { t: '审批 / 任务', ok: true, updatedAt: at, count: 2, note: '' },
      oppty: { t: '客户找过来', ok: true, updatedAt: at, count: 1, note: '' },
      feishu: { t: '飞书待办', ok: true, updatedAt: at, count: 1, note: '' }
    },
    items: items, closed: [], events: []
  }));

  out.set('okr.js', snap('__OKR__', {
    generatedAt: at, source: '内置演示数据', mode: 'demo',
    objectives: [
      {
        id: 'demo-o-1', title: '把客户经营从“跟单”升级为“可复用的经营系统”', weight: 40,
        krs: [
          { id: 'demo-kr-1', title: '客户全生命周期关键动作 100% 有记录', desc: '演示数据' },
          { id: 'demo-kr-2', title: 'TOP 客户季度复盘覆盖率 ≥ 90%', desc: '演示数据' }
        ]
      },
      {
        id: 'demo-o-2', title: '让 AI 成为团队日常交付的一部分', weight: 30,
        krs: [
          { id: 'demo-kr-3', title: '每个客户至少 1 个可复用 Agent 场景', desc: '演示数据' },
          { id: 'demo-kr-4', title: '团队周报 AI 辅助覆盖率 ≥ 80%', desc: '演示数据' }
        ]
      }
    ]
  }));

  out.set('team.js', snap('__TEAM__', {
    _fetchedAt: at, status: 'ok', note: '内置演示数据', days: 14,
    windowStart: ymd(daysAgo(14)), windowEnd: today,
    stats: { reports: 3, senders: 3, kinds: { daily: 2, weekly: 1 }, detailFails: 0, aiMode: 'demo' },
    people: [
      { name: '同事甲', dept: '解决方案', roles: ['SA'], domain: '客户 A', cls: 'sa', count: 2, lastAt: at, reportIds: ['demo-r-1', 'demo-r-3'] },
      { name: '同事乙', dept: '交付', roles: ['BTE'], domain: '客户 B', cls: 'bte', count: 1, lastAt: at, reportIds: ['demo-r-2'] },
      { name: '同事丙', dept: '销售', roles: ['TL'], domain: '客户 C', cls: 'tl', count: 1, lastAt: at, reportIds: ['demo-r-3'] }
    ],
    reports: [
      { id: 'demo-r-1', sender: '同事甲', dept: '解决方案', kind: 'daily', title: '客户 A 扩容方案评审', at: at, chars: 120, sections: [{ key: '今日进展', value: '完成扩容方案评审，等待客户确认窗口。' }, { key: '风险', value: '客户预算审批可能延后一周。' }] },
      { id: 'demo-r-2', sender: '同事乙', dept: '交付', kind: 'daily', title: '客户 B POC 指标补齐', at: at, chars: 96, sections: [{ key: '今日进展', value: '补齐 POC 三项指标，已同步客户。' }] },
      { id: 'demo-r-3', sender: '同事丙', dept: '销售', kind: 'weekly', title: '客户 C 周度经营复盘', at: at, chars: 180, sections: [{ key: '本周', value: '完成报价更新与二期商机识别。' }, { key: '下周', value: '安排客户 C 的季度复盘。' }] }
    ],
    _ai: null
  }));

  out.set('cust_usage.js', snap('__CUST_USAGE__', {
    fetchedAt: at, dataDate: today, expected: customers.length, captured: customers.length, partial: false,
    rounds: 1, byGc: { GC5: { customers: 1 }, GC6: { customers: 1 }, GC1: { customers: 1 }, GC3: { customers: 1 }, GC0: { customers: 1 }, GC7: { customers: 1 } },
    totals: { ecs_vcpu: customers.reduce((a, r) => a + r.ecs_vcpu, 0), oss_tb: customers.reduce((a, r) => a + r.oss_tb, 0), net_cu: customers.reduce((a, r) => a + r.net_cu, 0) },
    source: { dashboard: '内置演示看板', table: '演示客户资源保有量', url: '' },
    rows: customers
  }));

  out.set('cust_profiles.js', snap('__CUST_PROFILES__', {}));

  const demoCases = [
    { id: 'demo-case-1', title: '客户 A · 智能客服方案', type: '解决方案', srcs: ['code'], cust: '客户 A', pageCount: 18, updated: at, summary: '演示案例：从知识库到多轮对话的完整方案。', links: [{ scope: '对外', url: 'https://example.com/demo-case-1' }] },
    { id: 'demo-case-2', title: '客户 B · 数据分析 Agent', type: '客户案例', srcs: ['oss'], cust: '客户 B', pageCount: 24, updated: at, summary: '演示案例：自然语言取数与经营分析。', links: [{ scope: '对外', url: 'https://example.com/demo-case-2' }] },
    { id: 'demo-case-3', title: '客户 C · 研发知识库', type: '解决方案', srcs: ['code', 'oss'], cust: '客户 C', pageCount: 32, updated: at, summary: '演示案例：代码与文档统一检索。', links: [{ scope: '内网', url: 'https://example.com/demo-case-3' }] },
    { id: 'demo-case-4', title: '客户 D · 营销内容工厂', type: '解决方案', srcs: ['code'], cust: '客户 D', pageCount: 20, updated: at, summary: '演示案例：多模态内容生成与审核。', links: [{ scope: '对外', url: 'https://example.com/demo-case-4' }] },
    { id: 'demo-case-5', title: '客户 E · 交付助手', type: '客户案例', srcs: ['oss'], cust: '客户 E', pageCount: 16, updated: at, summary: '演示案例：交付过程知识与待办自动整理。', links: [{ scope: '对外', url: 'https://example.com/demo-case-5' }] },
    { id: 'demo-case-6', title: '客户 F · 智能客服 POC', type: '解决方案', srcs: ['code'], cust: '客户 F', pageCount: 12, updated: at, summary: '演示案例：两周 POC 的指标与结论。', links: [{ scope: '内网', url: 'https://example.com/demo-case-6' }] }
  ];

  out.set('cases.js', snap('__CASES__', {
    fetchedAt: at, status: 'ok', note: '内置演示数据', total: 6,
    sources: {
      code: { status: 'ok', note: '演示', count: 3, at: at },
      oss: { status: 'ok', note: '演示', count: 2, at: at },
      codeup: { status: 'unconfigured', note: '演示未配置', count: 0, at: '' },
      videos: { status: 'unconfigured', note: '演示未配置', count: 0, at: '' }
    },
    videos: { status: 'unconfigured', note: '演示未配置', count: 0, at: '', groups: [], items: [] },
    stats: { total: 6, bySrc: { code: 3, oss: 2, local: 1 }, byType: { 解决方案: 4, 客户案例: 2 }, byScope: { 对外: 4, 内网: 2 }, customers: 4, recent30: 3, pocPublic: 2 },
    cases: demoCases
  }));

  out.set('casehub.js', snap('__CASEHUB__', {
    generatedAt: at, status: 'ok',
    sources: {
      mine: { status: 'ok', count: demoCases.length },
      qwc: { status: 'missing', count: 0 },
      intel: { status: 'missing', count: 0 },
      industry: { status: 'missing', count: 0 }
    },
    counts: { total: demoCases.length, bySrc: { mine: demoCases.length }, byKind: { release: demoCases.length }, byPub: { shareable: 4, internal: 2 }, customers: 6, industries: 0, recent30: demoCases.length },
    items: demoCases.map(function (c) {
      return {
        id: 'mine:' + c.id, src: 'mine', kind: 'release', title: c.title, desc: c.summary,
        cust: c.cust, subject: '', vendor: '', domain: '', industry: '', type: c.type,
        scenes: [], products: [], tags: [c.type],
        publicity: c.links.some(function (l) { return l.scope === '对外'; }) ? 'shareable' : 'internal',
        pubNote: '', date: at.slice(0, 10), ref: { from: 'cases', id: c.id }
      };
    })
  }));

  out.set('ppl.js', snap('__PPL__', (function () {
    const stages = [
      { name: '商机确认', price: 120, win: 40, due: 20 },
      { name: '技术方案', price: 220, win: 55, due: 35 },
      { name: '商务谈判', price: 180, win: 65, due: 12 },
      { name: '商务方案', price: 96, win: 50, due: 48 },
      { name: '合同签署', price: 260, win: 80, due: -6 },
      { name: '开始上量', price: 310, win: 90, due: 60 }
    ];
    return {
      fetchedAt: at, status: 'ok', note: '内置演示数据', total: stages.length,
      rows: stages.map(function (s, i) {
        return {
          projectName: '客户 ' + String.fromCharCode(65 + i) + ' · ' + s.name + '项目',
          projectId: 'demo-p-' + (i + 1),
          customerName: '客户 ' + String.fromCharCode(65 + i),
          cid: 'demo-' + (i + 1),
          projectStageNameCn: s.name,
          projectPrice: s.price * 10000,
          winRate: s.win,
          expectedContractDate: ymd(new Date(Date.now() + s.due * 86400000)),
          inPool: i < 4,
          businessManager: '我',
          departmentEmpName: '解决方案'
        };
      })
    };
  })()));

  out.set('worklog.js', snap('__WORKLOG__', {
    _fetchedAt: at, source: '内置演示数据', modelVersion: 'demo', total: 3,
    range: [ymd(daysAgo(7)), today],
    categories: ['客户推进', '方案设计'],
    stages: { presales: 2, delivery: 1 },
    repeat: [],
    customers: ['客户 A', '客户 B', '客户 C'],
    rows: [
      { date: ymd(daysAgo(3)), title: '客户 A 扩容方案评审', customer: '客户 A', stage: 'presales', category: '方案设计', text: '演示工作记录' },
      { date: ymd(daysAgo(2)), title: '客户 B POC 指标补齐', customer: '客户 B', stage: 'delivery', category: '客户推进', text: '演示工作记录' },
      { date: ymd(daysAgo(1)), title: '客户 C 二期商机识别', customer: '客户 C', stage: 'presales', category: '客户推进', text: '演示工作记录' }
    ]
  }));

  return out;
}

module.exports = { build, ymd };
