'use strict';
/* 注意力模型（驾驶舱右栏）单元测试：只喂既有快照形状，验证六类信号、SMART 五要素、
 * 确定性排序与理由、去重、反馈压制/过期、数据源缺失隐藏与空态说明、下钻目标映射。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const A = require('../../assets/models/attention-model.js');

const root = path.join(__dirname, '..', '..');
function read(rel) { return fs.readFileSync(path.join(root, rel), 'utf8'); }

const NOW = new Date(2026, 10, 28, 10, 30, 0).getTime();
const H = 3600000, D = 86400000;

function daily(over) {
  return Object.assign({
    status: 'ok', date: '2026-11-27', fetchedAt: '2026-11-27 18:00',
    kpi: { total: 900, totalPct: -8.2, maas: 600, maasPct: -2, agent: 300, agentPct: -1 },
    trend: [{ date: '11-26' }, { date: '11-27' }],
    custTop10: { agent: [], maas: [] },
    campaign: [{ cust: '客户01', verdict: '收缩' }],
    conclusions: [], seats: {}
  }, over || {});
}

function base(over) {
  return Object.assign({
    now: NOW,
    custNames: { '澜图科技': '客户01', '云栖科技': '客户02' },
    profiles: { '客户01': { pool: '澜图科技' }, '客户02': { pool: '云栖科技' } },
    aitable: daily(),
    ppl: {
      rows: [{
        projectId: 'p1', projectName: '澜图智能体平台', poolName: '澜图科技',
        projectStageNameCn: '商务谈判', projectPrice: 1200000, expectedContractDate: '2026-12-01'
      }]
    },
    dingtalk: {
      tasks: [{ taskId: 't1', title: '回传澜图方案', dueMs: NOW - 2 * D, custKeys: ['澜图科技'] }],
      conversations: [{ id: 'c1', name: '澜图项目群', custKeys: ['澜图科技'] }],
      todos: [{ convId: 'c1', convName: '澜图项目群', sender: '客户张工', text: '方案什么时候能给', atMs: NOW - 10 * H, deadline: '2026-11-26' }]
    },
    okr: {
      objectives: [{
        idx: 'O1', id: 'o1', title: '收入增长', period: { end: '2026-12-31' },
        keyResults: [{ idx: 'KR1', id: 'k1', title: '东部收入', status: 3, progress: 40, weight: 30, targetLabel: '完成度 100%' }]
      }]
    },
    health: {
      cli: [{ k: 'dws', name: 'dws', status: 'expired', note: '登录态已过期', checkedAt: '2026-11-28 09:00' }],
      cookie: { platforms: [] }
    }
  }, over || {});
}

function find(v, kind) { return v.items.filter(function (i) { return i.kind === kind; }); }

test('六类信号都能从既有快照生成', () => {
  const v = A.build(base());
  assert.ok(v);
  assert.equal(A.FIRST_N, 5);
  const kinds = [...new Set(v.items.map(function (i) { return i.kind; }))].sort();
  assert.deepEqual(kinds, ['at', 'health', 'metric', 'okr', 'ppl', 'todo']);
  assert.ok(v.total >= 6);
  assert.deepEqual(v.sources.map(function (s) { return s.id; }).sort(), ['daily', 'dingtalk', 'health', 'okr', 'ppl']);
});

test('每张卡 S/M/A/R/T 五要素齐全，缺基线显式标记 mBase=false', () => {
  const v = A.build(base());
  v.items.forEach(function (it) {
    ['S', 'M', 'A', 'R', 'T'].forEach(function (k) {
      assert.ok(it[k] && String(it[k]).trim(), it.fp + ' 缺 ' + k);
    });
    assert.ok(it.kindLabel, it.fp + ' 缺类型标签');
    assert.match(it.A, /（来源：/, it.fp + ' 的 A 未标注动作来源');
  });
  ['metric', 'ppl', 'todo', 'at'].forEach(function (kind) {
    const it = find(v, kind)[0];
    assert.equal(it.mBase, false, kind + ' 不应伪造目标基线');
  });
  assert.equal(find(v, 'okr')[0].mBase, true);
  assert.equal(find(v, 'health')[0].mBase, true);
  assert.match(find(v, 'okr')[0].M, /目标 完成度 100%/);
});

test('排序确定性：分数降序且理由可复算', () => {
  const v = A.build(base());
  const scores = v.items.map(function (i) { return i.score; });
  assert.deepEqual(scores, scores.slice().sort(function (a, b) { return b - a; }));
  v.items.forEach(function (it) {
    assert.equal(it.reason, '紧迫 ' + it.urgency + ' × 0.5 + 影响 ' + it.impact + ' × 0.3 + 可执行 ' + it.actionability + ' × 0.2 = ' + it.score);
    assert.ok(it.why && it.why.trim(), it.fp + ' 缺信号依据');
  });
  const again = A.build(base());
  assert.deepEqual(
    again.items.map(function (i) { return [i.fp, i.score, i.rank]; }),
    v.items.map(function (i) { return [i.fp, i.score, i.rank]; })
  );
});

test('同 fp 去重合并，不重复出卡', () => {
  const b = base();
  b.ppl.rows.push(Object.assign({}, b.ppl.rows[0]));
  const v = A.build(b);
  const ppl = find(v, 'ppl');
  assert.equal(ppl.length, 1);
  assert.ok((ppl[0].dup || 1) >= 2);
  assert.ok(v.merged >= 1);
});

test('反馈完成/忽略后压制，7 天后自动失效可恢复', () => {
  const v = A.build(base());
  const fp = v.items[0].fp;
  const fb = {};
  fb[fp] = { state: 'done', at: NOW };
  const hidden = A.build(base(), { feedback: fb });
  assert.equal(hidden.items.some(function (i) { return i.fp === fp; }), false);
  assert.equal(hidden.suppressed, 1);

  const old = {};
  old[fp] = { state: 'ignored', at: NOW - 8 * D };
  const back = A.build(base(), { feedback: old });
  assert.equal(back.items.some(function (i) { return i.fp === fp; }), true);
  assert.equal(back.suppressed, 0);
});

test('全部压制时给出恢复说明，而非静默留白', () => {
  const v = A.build(base());
  const fb = {};
  v.items.forEach(function (i) { fb[i.fp] = { state: 'ignored', at: NOW }; });
  const z = A.build(base(), { feedback: fb });
  assert.equal(z.total, 0);
  assert.equal(z.allCount, v.allCount);
  assert.match(z.empty, /都已标记完成\/忽略/);
  assert.match(z.empty, /全部恢复/);
});

test('数据源全部缺失整块隐藏；已接入但无信号给阈值空态', () => {
  assert.equal(A.build({ now: NOW }), null);
  const v = A.build({
    now: NOW,
    aitable: daily({ kpi: { total: 900, totalPct: -1, maasPct: null, agentPct: null } })
  });
  assert.ok(v);
  assert.equal(v.total, 0);
  assert.match(v.empty, /已接入 日报/);
  assert.match(v.empty, /没有需要行动的项/);
  assert.match(v.empty, /-5%/);
});

test('下钻目标映射到既有穿透/页面', () => {
  const v = A.build(base());
  assert.deepEqual(find(v, 'metric')[0].target, { type: 'metric', key: 'total', label: '打开穿透' });
  assert.equal(find(v, 'ppl')[0].target.type, 'cust');
  assert.equal(find(v, 'ppl')[0].target.cust, '客户01');
  assert.equal(find(v, 'todo')[0].target.href, 'todo.html');
  assert.equal(find(v, 'at')[0].target.href, 'dingtalk.html');
  assert.equal(find(v, 'okr')[0].target.href, 'ask.html');
  assert.equal(find(v, 'health')[0].target.href, 'health.html');
});

test('阈值边界：环比未破 -5% 与节点超 7 天不进注意力', () => {
  const b = base({
    aitable: daily({ kpi: { total: 900, totalPct: -4.9, maasPct: null, agentPct: null } }),
    ppl: { rows: [{ projectId: 'p2', projectName: '远期项目', poolName: '云栖科技', projectPrice: 100, expectedContractDate: '2026-12-06' }] }
  });
  const v = A.build(b);
  assert.equal(find(v, 'metric').length, 0);
  assert.equal(find(v, 'ppl').length, 0);
});

test('驾驶舱接线：注意力 tab/面板在侧栏、模型先于 home 装载、卡片走既有下钻与本地反馈', () => {
  const html = read('pages/index.html');
  assert.match(html, /data-tab="attn"[^>]*>注意力</);
  assert.match(html, /data-panel="attn" id="blkAttn"/);
  assert.ok(html.indexOf('id="blkAttn"') < html.indexOf('</main>'), '注意力面板应在 .wrap 内');
  assert.ok(html.indexOf('attention-model.js') < html.indexOf('pages/home.js'), '模型须先于 home.js 装载');
  assert.match(html, /id="atCount"/);
  assert.match(html, /id="atMeta"/);
  assert.match(html, /id="attnFeed"/);

  const home = read('assets/pages/home.js');
  assert.match(home, /OW_ATTENTION/);
  assert.match(home, /AM\.build\(inp/);
  assert.match(home, /data-attn-state/);
  assert.match(home, /openDrillMetric/);
  assert.match(home, /openDrillCust/);
  assert.match(home, /sa\.attention\.feedback/);
  assert.match(home, /data-attn-reset/);
  assert.match(home, /无目标基线/);
  assert.match(home, /v\.items\.slice\(0, v\.firstN\)/);
  assert.match(home, /data-attn-more/);
  assert.match(home, /renderAttn\(inp\)/);
});
