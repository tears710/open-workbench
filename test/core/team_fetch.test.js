'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../../tools/fetch/team_fetch.js');
const ai = require('../../scripts/lib/ai');

/* ---------- 归一 ---------- */

test('kindOf: 双周/周报/weekly → weekly；日报/日志/daily → daily；其余 other', () => {
  assert.equal(T.kindOf('双周报', ''), 'weekly');
  assert.equal(T.kindOf('', '张三的周报-1020'), 'weekly');
  assert.equal(T.kindOf('Weekly Report', ''), 'weekly');
  assert.equal(T.kindOf('日报', ''), 'daily');
  assert.equal(T.kindOf('', '东港的日志-1020'), 'daily');
  assert.equal(T.kindOf('daily standup', ''), 'daily');
  assert.equal(T.kindOf('工作汇报', '项目进展'), 'other');
  assert.equal(T.kindOf('', ''), 'other');
});

test('parseCnTime: 中文时间解析为本地时区 ms，异常输入归 0', () => {
  assert.equal(T.parseCnTime('2026-10-21 09:30'), new Date(2026, 9, 21, 9, 30).getTime());
  assert.equal(T.parseCnTime('2026-10-21T09:30'), new Date(2026, 9, 21, 9, 30).getTime());
  assert.equal(T.parseCnTime(''), 0);
  assert.equal(T.parseCnTime('昨天'), 0);
});

test('normalizeInboxRow: 无发送人或无 reportId 的行丢弃，链接解析出 id', () => {
  const link = 'https://r.dingtalk.com/aw?redirect_url=' + encodeURIComponent('https://alidocs.dingtalk.com/i/nodes/xxx?dTckg=1&id=abc12345&pu=xxx');
  const row = T.normalizeInboxRow({ '发送人': ' 辰赫 ', '标题': '辰赫的日报', '钉钉链接': link, '日期': '2026-10-21 09:30' });
  assert.equal(row.sender, '辰赫');
  assert.equal(row.id, 'abc12345');
  assert.equal(row.title, '辰赫的日报');
  assert.equal(row.atMs, T.parseCnTime('2026-10-21 09:30'));
  assert.equal(T.normalizeInboxRow({ '标题': '无发送人', '钉钉链接': link }), null);
  assert.equal(T.normalizeInboxRow({ '发送人': '辰赫', '标题': '无链接' }), null);
  assert.equal(T.normalizeInboxRow(null), null);
});

test('normalizeEntry: 只留非空文本节、正文截断、字符数合计、时间取 createTime 回退行日期', () => {
  const row = { id: 'r1', sender: '辰赫', title: '辰赫的日报', atMs: 1000 };
  const entry = {
    creatorName: '辰赫', deptName: 'AI企业三部SA', report_template_name: '日报',
    report_name: '辰赫的日报-1021', createTime: 1761000000000,
    report_content: [
      { key: '今日完成', value: '割接方案评审通过', type: 1 },
      { key: '图片', value: 'http://img', type: 2 },
      { key: '空节', value: '   ', type: 1 },
      { key: '明日计划', value: 'x'.repeat(3000), type: 1 }
    ]
  };
  const e = T.normalizeEntry(entry, row, 1600);
  assert.equal(e.id, 'r1');
  assert.equal(e.sender, '辰赫');
  assert.equal(e.dept, 'AI企业三部SA');
  assert.equal(e.kind, 'daily');
  assert.equal(e.title, '辰赫的日报-1021');
  assert.equal(e.at, new Date(1761000000000).toISOString());
  assert.deepEqual(e.sections.map(s => s.key), ['今日完成', '明日计划']);
  assert.equal(e.sections[1].value.length, 1600);
  assert.ok(e.sections[1].value.endsWith('…'));
  assert.equal(e.chars, '割接方案评审通过'.length + 1600);
  /* createTime 缺失回退行 atMs */
  const e2 = T.normalizeEntry({ report_content: [] }, { id: 'r2', sender: 'a', title: 't', atMs: 1761000000000 }, 1600);
  assert.equal(e2.at, new Date(1761000000000).toISOString());
  assert.equal(T.normalizeEntry(null, row, 1600), null);
});

/* ---------- 角色归类与人员聚合 ---------- */

const RELATIONS = [
  { name: '辰赫', nick: '', roles: ['SA'], domain: '金融', hasMet: true },
  { name: '王五', nick: '兆慧', roles: ['BTE', '合作人'], domain: '运营商', hasMet: false },
  { name: '赵六', nick: '', roles: ['TL'], domain: '', hasMet: false }
];

test('classifyPerson: 台账精确命中优先（name/nick），模板名信号次之，部门名兜底，都没有归 other', () => {
  assert.equal(T.classifyPerson('辰赫', '', RELATIONS).cls, 'sa');
  assert.deepEqual(T.classifyPerson('辰赫', '', RELATIONS).roles, ['SA']);
  assert.equal(T.classifyPerson('兆慧', '', RELATIONS).cls, 'bte');
  assert.equal(T.classifyPerson('兆慧', '', RELATIONS).domain, '运营商');
  /* 模板/标题信号：钉钉部门名常不含岗位字样（拓新组/KA组/Agent Go） */
  assert.equal(T.classifyPerson('路人甲', '拓新组', [], 'AI企业三部BTE日报').cls, 'bte');
  assert.equal(T.classifyPerson('路人乙', '', [], 'FY27-Maaster-企业三部-BTE双周报').cls, 'bte');
  assert.equal(T.classifyPerson('路人丙', '销售部', [], '日报-Maaster SA').cls, 'sa');
  /* 纯部门名兜底 */
  assert.equal(T.classifyPerson('路人丁', '解决方案架构部', []).cls, 'sa');
  assert.equal(T.classifyPerson('路人戊', '销售部', []).cls, 'other');
  assert.equal(T.classifyPerson('赵六', '销售部', RELATIONS).cls, 'tl');
  assert.equal(T.classifyPerson('路人戊', '销售部', []).fromLedger, false);
  assert.equal(T.classifyPerson('辰赫', '', RELATIONS).fromLedger, true);
});

test('buildPeople: sa→bte→tl→other 排序、同类内最近提交倒序、count 与 lastAt 正确', () => {
  const mk = (id, sender, dept, at) => ({ id, sender, dept, at });
  const reports = [
    mk('1', '路人丙', '销售部', '2026-10-18T09:00:00.000Z'),
    mk('2', '兆慧', '', '2026-10-19T09:00:00.000Z'),
    mk('3', '辰赫', 'AI企业三部SA', '2026-10-17T09:00:00.000Z'),
    mk('4', '辰赫', 'AI企业三部SA', '2026-10-21T09:00:00.000Z'),
    mk('5', '赵六', '', '2026-10-20T09:00:00.000Z')
  ];
  const people = T.buildPeople(reports, RELATIONS);
  assert.deepEqual(people.map(p => p.name), ['辰赫', '兆慧', '赵六', '路人丙']);
  const chen = people[0];
  assert.equal(chen.count, 2);
  assert.equal(chen.lastAt, '2026-10-21T09:00:00.000Z');
  assert.deepEqual(chen.reportIds, ['3', '4']);
});

/* ---------- AI 素材与判定 ---------- */

test('buildDigest: 按时间倒序截 aiMaxReports，头行带 [日报][SA] 署名与日期，正文截断', () => {
  const cfg = { aiMaxReports: 1, aiMaxCharsPerReport: 100 };
  const reports = [
    { sender: '辰赫', kind: 'daily', at: '2026-10-20T09:00:00.000Z', title: '旧日报',
      sections: [{ key: '今日完成', value: 'a'.repeat(300) }] },
    { sender: '兆慧', kind: 'weekly', at: '2026-10-21T09:00:00.000Z', title: '新周报',
      sections: [{ key: '本周进展**', value: '某客户 POC 通过' }] }
  ];
  const people = [{ name: '兆慧', cls: 'bte' }, { name: '辰赫', cls: 'sa' }];
  const d = T.buildDigest(reports, people, cfg);
  assert.ok(d.startsWith('[周报][BTE] 兆慧 2026-10-21 新周报\n'));
  assert.ok(d.includes('本周进展：某客户 POC 通过'));
  assert.ok(!d.includes('旧日报'), '超出 aiMaxReports 的旧篇不进素材');
  assert.ok(!d.includes('**'), '节 key 尾部星号清理');
});

test('sanitizeAi: kind 白名单、风险强制 important、at 日期格式校验、known 标记、上限截断', () => {
  const people = [{ name: '辰赫', cls: 'sa' }];
  const clean = T.sanitizeAi({
    overall: '整体平稳',
    highlights: [
      { name: '辰赫', cust: '某某银行', text: '核心系统割接完成', kind: '风险', at: '2026-10-21', important: false },
      { name: '不认识的人', cust: '', text: '常规周会', kind: '瞎写的', at: '10月21日' },
      { name: '', cust: '', text: '' }
    ],
    focus: [{ title: '关注割接后续', why: '验收未闭环', names: ['辰赫', '', '某某'] }]
  }, people);
  assert.equal(clean.overall, '整体平稳');
  assert.equal(clean.highlights.length, 2);
  const h0 = clean.highlights[0];
  assert.equal(h0.important, true, 'kind=风险 强制 important');
  assert.equal(h0.known, true);
  const h1 = clean.highlights[1];
  assert.equal(h1.kind, '其他', '白名单外 kind 归其他');
  assert.equal(h1.at, '', '非 YYYY-MM-DD 日期归空');
  assert.equal(h1.known, false);
  assert.deepEqual(clean.focus[0].names, ['辰赫', '某某']);
  assert.equal(T.sanitizeAi(null, people), null);
  assert.equal(T.sanitizeAi({ overall: '  ' }, people), null, '全空输出不可用');
});

test('judge: hash 未变复用上次判定（cached），不调模型', async () => {
  const reports = [{ sender: '辰赫', kind: 'daily', at: '2026-10-21T09:00:00.000Z', title: '日报',
    sections: [{ key: '今日完成', value: 'x' }] }];
  const people = [{ name: '辰赫', cls: 'sa' }];
  const cfg = { aiMaxReports: 40, aiMaxCharsPerReport: 500, aiTimeoutMs: 1000 };
  const digest = T.buildDigest(reports, people, cfg);
  const prevAi = { hash: T.strHash(digest), at: '2026-10-20T00:00:00.000Z', overall: '上次判断', highlights: [], focus: [], stale: true };
  let called = 0;
  const origAsk = ai.askJson;
  ai.askJson = async () => { called++; return { ok: true, data: {} }; };
  try {
    const r = await T.judge(reports, people, cfg, prevAi);
    assert.equal(r.mode, 'cached');
    assert.equal(r.ai.stale, false);
    assert.equal(called, 0, 'hash 命中不调模型');
  } finally { ai.askJson = origAsk; }
});

test('judge: 无引擎无旧判定 → skipped；有旧判定 → stale', async () => {
  const reports = [{ sender: '辰赫', kind: 'daily', at: '2026-10-21T09:00:00.000Z', title: '日报',
    sections: [{ key: '今日完成', value: 'x' }] }];
  const people = [{ name: '辰赫', cls: 'sa' }];
  const cfg = { aiTimeoutMs: 1000 };
  const origEngines = ai.engines;
  ai.engines = () => ({ qodercli: null, dashscope: false, any: false });
  try {
    const r1 = await T.judge(reports, people, cfg, null);
    assert.equal(r1.mode, 'skipped');
    assert.equal(r1.ai, null);
    const r2 = await T.judge(reports, people, cfg, { hash: 'nope', overall: '旧', highlights: [], focus: [] });
    assert.equal(r2.mode, 'stale');
    assert.equal(r2.ai.stale, true);
    assert.equal(r2.ai.overall, '旧');
  } finally { ai.engines = origEngines; }
});

test('judge: 引擎在且调用成功 → fresh（sanitize 后落 hash）；调用失败有旧判定 → stale', async () => {
  const reports = [{ sender: '辰赫', kind: 'daily', at: '2026-10-21T09:00:00.000Z', title: '日报',
    sections: [{ key: '今日完成', value: '割接完成' }] }];
  const people = [{ name: '辰赫', cls: 'sa' }];
  const cfg = { aiTimeoutMs: 1000 };
  const digest = T.buildDigest(reports, people, cfg);
  const origEngines = ai.engines, origAsk = ai.askJson;
  ai.engines = () => ({ qodercli: '/usr/bin/true', dashscope: false, any: true });
  try {
    ai.askJson = async () => ({ ok: true, engine: 'qodercli', model: 'QoderCLI',
      data: { overall: '交付推进顺利', highlights: [{ name: '辰赫', text: '割接完成', kind: '交付' }], focus: [] } });
    const ok = await T.judge(reports, people, cfg, null);
    assert.equal(ok.mode, 'fresh');
    assert.equal(ok.ai.hash, T.strHash(digest));
    assert.equal(ok.ai.stale, false);
    assert.equal(ok.ai.highlights[0].kind, '交付');

    ai.askJson = async () => ({ ok: false, note: '超时' });
    const prev = { hash: 'old', overall: '旧判定', highlights: [], focus: [] };
    const bad = await T.judge(reports, people, cfg, prev);
    assert.equal(bad.mode, 'stale');
    assert.equal(bad.ai.overall, '旧判定');

    ai.askJson = async () => ({ ok: false, note: '超时' });
    const none = await T.judge(reports, people, cfg, null);
    assert.equal(none.mode, 'failed');
    assert.equal(none.ai, null);
  } finally { ai.engines = origEngines; ai.askJson = origAsk; }
});

test('judge: 素材为空 → skipped', async () => {
  const r = await T.judge([], [], { aiTimeoutMs: 1000 }, null);
  assert.equal(r.mode, 'skipped');
});

/* ---------- 配置与杂项 ---------- */

test('loadWatch: 缺配置走默认值且夹在合法区间', () => {
  const cfg = T.loadWatch();
  assert.equal(cfg.days, 14);
  assert.equal(cfg.maxEntries, 80);
  assert.ok(cfg.days >= 1 && cfg.days <= 20);
  assert.deepEqual(T.DEFAULTS.excludeSenders, []);
});

test('strHash: 确定性、内容不同 hash 不同、带长度防碰撞提示', () => {
  assert.equal(T.strHash('abc'), T.strHash('abc'));
  assert.notEqual(T.strHash('abc'), T.strHash('abd'));
  assert.match(T.strHash('abc'), /^[a-z0-9]+-[a-z0-9]+$/);
  assert.equal(T.strHash(''), '45h-0');
});

test('clip/oneLine: 截断加省略号，空白折叠', () => {
  assert.equal(T.clip('abcdef', 5), 'abcd…');
  assert.equal(T.clip('abc', 5), 'abc');
  assert.equal(T.oneLine('a\n b\t c', 20), 'a b c');
});
