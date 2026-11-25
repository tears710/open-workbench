'use strict';
/* CRS MaaS 资源报备：模型层口径（assets/models/crs-model.js）＋ fetcher 归一（tools/fetch/crs_report_fetch.js）
 * 只测纯函数与本地文件行为，不触网、不碰真实 inbox。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const M = require(path.join(ROOT, 'assets', 'models', 'crs-model.js'));
const F = require(path.join(ROOT, 'tools', 'fetch', 'crs_report_fetch.js'));

/* ---------------- 状态归桶 ---------------- */
test('stateOf：七态推导与 sfm 字段组合', () => {
  assert.equal(M.stateOf({ approvalStatus: 'draft' }), 'draft');
  assert.equal(M.stateOf({ approvalStatus: 'approving' }), 'approving');
  assert.equal(M.stateOf({ approvalStatus: 'passed', deliveryStatus: 'notStarted' }), 'approved');
  /* 上游交付态 pending=待交付（审批通过后还没下发），不能当交付中；实测单 20176310 */
  assert.equal(M.stateOf({ approvalStatus: 'passed', deliveryStatus: 'pending' }), 'approved');
  assert.equal(M.stateOf({ approvalStatus: 'passed', deliveryStatus: 'delivering' }), 'delivering');
  assert.equal(M.stateOf({ approvalStatus: 'passed', deliveryStatus: 'partial' }), 'delivering');
  assert.equal(M.stateOf({ approvalStatus: 'draft', deliveryStatus: 'pending' }), 'draft');
  assert.equal(M.stateOf({ approvalStatus: 'passed', deliveryStatus: 'delivering' }), 'delivering');
  assert.equal(M.stateOf({ approvalStatus: 'passed', deliveryStatus: 'delivered' }), 'delivered');
  assert.equal(M.stateOf({ approvalStatus: 'rejected' }), 'rejected');
  assert.equal(M.stateOf({ approvalStatus: 'passed', deliveryStatus: 'cancelled' }), 'cancelled');
  /* 未知组合落在 approving（在途），宁可催办不可漏看 */
  assert.equal(M.stateOf({}), 'approving');
  assert.equal(M.state({ approvalStatus: 'passed', deliveryStatus: 'delivered' }).t, '已交付');
  assert.equal(M.state({ approvalStatus: 'draft' }).cls, 'amber');
});

test('quota：同步看 RPM/TPM，异步看并发/队列，兜底日 Token', () => {
  assert.equal(M.quota({ rpm: 30000, tpm: 200000000 }), 'RPM 30,000 · TPM 200,000,000');
  assert.equal(M.quota({ rpm: 300, concurrency: 30, queueTask: 500 }), 'RPM 300 · 并发 30 · 队列 500');
  assert.equal(M.quota({ dailyTokens: 600000 }), '日 Token 600,000');
  assert.equal(M.quota({}), '—');
});

test('at：两种上游时间格式统一压成 M-DD HH:mm，非法值原样截断', () => {
  assert.match(M.at('2026-10-09 23:02:59'), /^\d{1,2}-\d{2} \d{2}:\d{2}$/);
  assert.match(M.at('2026-10-09T15:02:07Z'), /^\d{1,2}-\d{2} \d{2}:\d{2}$/);
  assert.equal(M.at(''), '—');
  assert.equal(M.at('不是时间').length <= 16, true);
});

test('linkUrl：{id} 占位替换并转义，空模板不出链接', () => {
  const tpl = 'https://crs.example.com/ro/detail?demandPlanId={id}&lang=zh';
  assert.equal(M.linkUrl({ demandPlanId: 20171134 }, tpl),
    'https://crs.example.com/ro/detail?demandPlanId=20171134&lang=zh');
  assert.equal(M.linkUrl({ demandPlanId: 1 }, ''), '');
  assert.equal(M.linkUrl({}, tpl), '');
});

/* ---------------- 扩容续报（原单翻倍） ---------------- */
test('renew：RPM/TPM 各翻一倍，上量时间取今天，预估业务量不动', () => {
  const r = M.renew({
    demandPlanId: 20176310, customerName: '示例制造集团济南动力有限公司',
    bpid: '202610017895', cid: '21379758', uid: '1347718670934109',
    model: 'qwen-mt-flash', resourceType: 'llm', region: '华北2（北京）', site: '国内站',
    rateLimitType: 'FIXED', rpm: 60, tpm: 70000, dailyTokens: 1000000,
    reasonCategory: '触发限流', scenario: '翻译场景', quotaExpireAt: '2027-10-31'
  }, { today: '2026-11-04' });
  assert.equal(r.ok, true);
  assert.equal(r.form.rpm, 120);
  assert.equal(r.form.tpm, 140000);
  /* 日均 Tokens 是业务量预估，不跟着限流值翻倍 */
  assert.equal(r.form.dailyTokens, 1000000);
  assert.equal(r.form.expectedRampUpTime, '2026-11-04');
  assert.equal(r.form.reasonCategory, '触发限流');
  assert.equal(r.form.scenario, '翻译场景');
  /* 客户 / 商机 / UID / 地域 / 限流类型全部继承原单 */
  assert.equal(r.form.bpid, '202610017895');
  assert.equal(r.form.cid, '21379758');
  assert.equal(r.form.uid, '1347718670934109');
  assert.equal(r.form.rateLimitType, 'FIXED');
  assert.match(r.note, /60→120/);
  assert.match(r.note, /70,000→140,000/);
  assert.match(r.note, /#20176310/);
});

test('renew：异步模型回落并发/队列；没有额度不出草稿', () => {
  const a = M.renew({ demandPlanId: 1, model: 'wan3.0-video', rpm: null, tpm: null, concurrency: 30, queueTask: 500 }, { today: '2026-11-04' });
  assert.equal(a.ok, true);
  assert.equal(a.form.concurrency, 60);
  assert.equal(a.form.queueTask, 1000);
  assert.equal(a.form.rpm, null);
  const b = M.renew({ demandPlanId: 2, model: 'qwen-mt-flash' }, { today: '2026-11-04' });
  assert.equal(b.ok, false);
  assert.match(b.note, /没有可翻倍/);
});

test('todayStr：本地日期补零（不依赖 UTC 切日）', () => {
  assert.equal(M.todayStr(new Date(2026, 10, 4, 23, 30).getTime()), '2026-11-04');
  assert.equal(M.todayStr(new Date(2026, 0, 9, 0, 5).getTime()), '2026-01-09');
});

/* ---------------- 需求侧两源归一 ---------------- */
const rule = (over) => Object.assign({
  id: 'c1', groupName: '【内】测试群', customerKeys: ['客户甲'], customer: '客户甲',
  category: 'maas', models: ['glm-5.2'], contentSummary: 'glm-5.2 触发限流，帮忙提额',
  sourceAt: '2026-10-14T09:00:00.000Z', priority: 'high'
}, over);

test('demands：规则层只收 maas 类或点名模型，未关联客户群的候选丢弃', () => {
  const ds = M.demands({
    todos: { candidates: [
      rule({}),
      rule({ id: 'c2', category: 'request', models: [] }),           /* 普通请求：不进 */
      rule({ id: 'c3', category: 'request', models: ['qwen-max'] }), /* 点名模型：进 */
      rule({ id: 'c4', customerKeys: [] })                            /* 无客户：进不了缺口清单 */
    ] }
  });
  assert.deepEqual(ds.map(d => d.key + '/' + d.model), ['客户甲/glm-5.2', '客户甲/qwen-max']);
  assert.equal(ds[0].src, 'rule');
});

test('demands：AI 概要层带 quota 拼进摘要，缺客户键或正文的条目丢弃', () => {
  const ds = M.demands({
    ops: { fetchedAt: '2026-10-14T10:00:00.000Z', groups: [
      { cust: '客户乙', group: '【客】乙群', lastAt: '2026-10-14T08:00:00.000Z',
        ai: { maasDemands: [
          { text: 'embedding 额度不够', model: 'text-embedding-v4', quota: 'RPM 5000' },
          { text: '', model: 'x' },
          { model: 'y' }
        ] } },
      { cust: '', group: '无客户群', ai: { maasDemands: [{ text: '不应出现', model: 'z' }] } }
    ] }
  });
  assert.equal(ds.length, 1);
  assert.equal(ds[0].text, 'embedding 额度不够（RPM 5000）');
  assert.equal(ds[0].src, 'ai');
});

test('demands：两源撞同一条诉求去重标 both，时间倒序', () => {
  const ds = M.demands({
    todos: { candidates: [rule({})] },
    ops: { groups: [{ cust: '客户甲', group: 'g', lastAt: '2026-10-13T00:00:00.000Z',
      ai: { maasDemands: [{ text: 'glm-5.2 触发限流，帮忙提额', model: 'glm-5.2' }] } }] }
  });
  assert.equal(ds.length, 1);
  assert.equal(ds[0].src, 'both');
});

/* ---------------- 需求 ↔ 报备单对齐 ---------------- */
const plan = (over) => Object.assign({
  demandPlanId: 1, customerName: '客户甲全称', model: 'glm-5.2',
  approvalStatus: 'passed', deliveryStatus: 'delivered', gmtModified: '2026-10-01 10:00:00'
}, over);
const KEY = { 客户甲全称: '客户甲', 客户乙全称: '客户乙' };
const keyOf = p => KEY[p.customerName] || '';

test('join：同模型已交付 = 覆盖；草稿也算覆盖（单子已建只差提交）', () => {
  const j = M.join(M.demands({ todos: { candidates: [rule({})] } }),
    [plan({ demandPlanId: 11, deliveryStatus: 'delivered' })], keyOf);
  assert.equal(j.length, 1);
  assert.equal(j[0].gap, false);
  assert.equal(j[0].kind, 'model');
  const draft = M.join(M.demands({ todos: { candidates: [rule({})] } }),
    [plan({ demandPlanId: 12, approvalStatus: 'draft', deliveryStatus: 'notStarted' })], keyOf);
  assert.equal(draft[0].gap, false);
});

test('join：模型族弱匹配标 family；没点名模型时只有在途单才算对上', () => {
  const fam = M.join(M.demands({ todos: { candidates: [rule({ models: ['glm-5.2-air'] })] } }),
    [plan({ demandPlanId: 21 })], keyOf);
  assert.equal(fam[0].kind, 'family');
  assert.equal(fam[0].gap, false);

  const unnamed = M.demands({ todos: { candidates: [rule({ models: [] })] } });
  const open = M.join(unnamed, [plan({ demandPlanId: 22, approvalStatus: 'approving', deliveryStatus: 'notStarted' })], keyOf);
  assert.equal(open[0].kind, 'customer');
  assert.equal(open[0].gap, false);
  /* 已交付的历史单不能当挡箭牌：没点名模型时对不上 */
  const closed = M.join(unnamed, [plan({ demandPlanId: 23 })], keyOf);
  assert.equal(closed[0].gap, true);
});

test('join：被拒 / 已取消的单子不覆盖诉求，缺口原因带状态', () => {
  const j = M.join(M.demands({ todos: { candidates: [rule({})] } }),
    [plan({ demandPlanId: 31, approvalStatus: 'rejected', deliveryStatus: 'notStarted' })], keyOf);
  assert.equal(j[0].gap, true);
  assert.match(j[0].why, /已拒绝/);
  const cancelled = M.join(M.demands({ todos: { candidates: [rule({})] } }),
    [plan({ demandPlanId: 32, approvalStatus: 'cancelled', deliveryStatus: 'cancelled' })], keyOf);
  assert.equal(cancelled[0].gap, true);
  assert.match(cancelled[0].why, /已取消/);
});

test('join：缺口原因区分「客户有单但模型对不上」与「客户根本没单」', () => {
  const wrongModel = M.join(M.demands({ todos: { candidates: [rule({ models: ['glm-5.3'] })] } }),
    [plan({ demandPlanId: 41 })], keyOf);
  assert.equal(wrongModel[0].gap, true);
  assert.match(wrongModel[0].why, /没有对上这个模型/);
  const noPlan = M.join(M.demands({ todos: { candidates: [rule({ customerKeys: ['客户乙'], models: ['qwen3-max'] })] } }),
    [plan({ demandPlanId: 42 })], keyOf);
  assert.equal(noPlan[0].gap, true);
  assert.match(noPlan[0].why, /没有报备单/);
});

test('join：同客户多单时优先取能覆盖且最近变更的一张', () => {
  const j = M.join(M.demands({ todos: { candidates: [rule({})] } }), [
    plan({ demandPlanId: 51, approvalStatus: 'rejected', deliveryStatus: 'notStarted', gmtModified: '2026-10-05 10:00:00' }),
    plan({ demandPlanId: 52, deliveryStatus: 'delivered', gmtModified: '2026-10-02 10:00:00' })
  ], keyOf);
  assert.equal(j[0].plan.demandPlanId, 52);
  assert.equal(j[0].gap, false);
});

/* ---------------- 汇总与筛选 ---------------- */
test('stats：在途 / 缺口 / 计划性报备 / 筛选计数', () => {
  const plans = [
    plan({ demandPlanId: 61, deliveryStatus: 'delivered' }),
    plan({ demandPlanId: 62, approvalStatus: 'draft', deliveryStatus: 'notStarted' }),
    plan({ demandPlanId: 63, approvalStatus: 'rejected', deliveryStatus: 'notStarted' })
  ];
  const joined = M.join(M.demands({ todos: { candidates: [rule({ models: ['glm-5.3'] })] } }), plans, keyOf);
  const st = M.stats(plans, joined);
  assert.equal(st.total, 3);
  assert.equal(st.open, 1);
  assert.equal(st.draft, 1);
  assert.equal(st.delivered, 1);
  assert.equal(st.rejected, 1);
  assert.equal(st.gaps, 1);
  /* 三张单都没被这条需求对上 = 计划性报备 */
  assert.equal(st.silent, 3);
  assert.deepEqual(st.filterCounts, { all: 3, open: 1, draft: 1, delivered: 1, closed: 1 });
});

test('matchFilter：五个筛选位 + 搜索覆盖客户短名与单号', () => {
  const plans = [
    plan({ demandPlanId: 71, deliveryPlanId: 'CRS20171134', deliveryStatus: 'delivered' }),
    plan({ demandPlanId: 72, approvalStatus: 'draft', deliveryStatus: 'notStarted' }),
    plan({ demandPlanId: 73, approvalStatus: 'cancelled', deliveryStatus: 'cancelled' })
  ];
  const f = (id, q) => plans.filter(p => M.matchFilter(p, id, q, keyOf)).length;
  assert.equal(f('all', ''), 3);
  assert.equal(f('open', ''), 1);
  assert.equal(f('draft', ''), 1);
  assert.equal(f('delivered', ''), 1);
  assert.equal(f('closed', ''), 1);
  assert.equal(f('all', 'crs20171134'), 1);
  assert.equal(f('all', '客户甲'), 3);
  assert.equal(f('all', 'glm-5.2'), 3);
  assert.equal(f('all', '不存在'), 0);
});

/* ---------------- fetcher：包络 / 裁剪 / 归一 ---------------- */
const RAW = {
  traceId: 't', code: 0, success: true,
  data: { pageNum: 1, pageSize: 50, total: 2, data: [
    {
      demandPlanId: 20171134, deliveryPlanId: 'CRS20171134', bpid: 202605023439, cid: 1,
      customerName: '客户甲全称', accountId: 'uid-1', demandName: 'n',
      approvalStatus: 'passed', approvalStatusDesc: '通过', approvalNodeStatus: '交付完成',
      deliveryStatus: 'delivered', deliveryStatusDesc: '全部交付',
      gmtCreate: '2026-10-09 23:02:59', gmtModified: '2026-10-10 15:02:07',
      creator: '某人(000000)', modifier: '某人(000000)',
      sfmDemandItemList: [
        { uid: 'uid-1', model: 'wan3.0-video', resourceType: 'API', resourceTypeDesc: '模型推理-API调用',
          site: { code: 'DOMESTIC', desc: '国内站' }, region: { code: 'cn-beijing', desc: '华北2（北京）' },
          rateLimitType: 'FIXED', rpmRequestValue: 300, concurrencyRequestValue: 30, queueTaskNumRequestValue: 500,
          estimatedDailyTokens: 600000, reasonCategory: '触发限流', customerScenario: '客户AIGC平台',
          expectedRampUpTime: 1791475200000,
          /* 身份与组织路径字段：裁剪时必须丢掉 */
          saStaffId: '000000', saDeptName: '某部门', bteStaffId: '111111',
          bteOrgPaths: ['0.36003.'], mainBteOrgPath: '0.36003.,0.36003.109074.' },
        { uid: 'uid-1', model: 'wan3.0-video-prime', resourceType: 'API' }
      ]
    },
    { demandPlanId: 20171134, customerName: '重复单', sfmDemandItemList: [] },
    { customerName: '无单号', sfmDemandItemList: [] }
  ] }
};

test('envelopeRows：逐层下钻到 data 数组并带出 total', () => {
  const got = F.envelopeRows(RAW);
  assert.equal(got.rows.length, 3);
  assert.equal(got.total, 2);
  assert.equal(F.envelopeRows({ data: [1] }).rows.length, 1);
  assert.equal(F.envelopeRows([1, 2]).rows.length, 2);
  assert.equal(F.envelopeRows({ nope: 1 }).rows.length, 0);
});

test('trimPlan：白名单裁剪，身份字段与多余子单不进 inbox，多子单留 itemCount', () => {
  const t = F.trimPlan(RAW.data.data[0]);
  assert.equal(t.model, undefined); /* 模型在子单层 */
  assert.equal(t.sfmDemandItemList.length, 1);
  assert.equal(t.itemCount, 2);
  const it = t.sfmDemandItemList[0];
  assert.equal(it.model, 'wan3.0-video');
  assert.equal(it.rpmRequestValue, 300);
  assert.deepEqual(it.site, { code: 'DOMESTIC', desc: '国内站' });
  for (const k of ['saStaffId', 'saDeptName', 'bteStaffId', 'bteOrgPaths', 'mainBteOrgPath']) {
    assert.equal(Object.prototype.hasOwnProperty.call(it, k), false, k + ' 不应进 inbox');
  }
  for (const k of ['creator', 'modifier']) {
    assert.equal(Object.prototype.hasOwnProperty.call(t, k), false, k + ' 不应进 inbox');
  }
});

test('buildPlans：去重、丢无单号行、状态盖章、按最近变更倒序', () => {
  const plans = F.buildPlans(RAW.data.data);
  assert.equal(plans.length, 1);
  assert.equal(plans[0].state, 'delivered');
  assert.equal(plans[0].itemCount, 2);
  assert.equal(plans[0].rampUpAt, '2026-10-09');
  assert.equal(plans[0].region, '华北2（北京）');
  const sorted = F.buildPlans([
    { demandPlanId: 1, gmtModified: '2026-10-01 00:00:00' },
    { demandPlanId: 2, gmtModified: '2026-10-05 00:00:00' }
  ]);
  assert.deepEqual(sorted.map(p => p.demandPlanId), [2, 1]);
});

test('ingest：多份返回合并去重写 inbox，空返回与坏 JSON 拒写', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-crs-ingest-'));
  const out = path.join(dir, 'inbox.json');
  const a = path.join(dir, 'a.json'), b = path.join(dir, 'b.json'), bad = path.join(dir, 'bad.json');
  fs.writeFileSync(a, JSON.stringify(RAW));
  fs.writeFileSync(b, JSON.stringify({ data: { data: [
    { demandPlanId: 20171134, customerName: '跨页重复' },
    { demandPlanId: 999, customerName: '客户乙全称', approvalStatus: 'draft',
      sfmDemandItemList: [{ model: 'qwen3-max', rpmRequestValue: 100 }] }
  ], total: 3 } }));
  fs.writeFileSync(bad, '{ not json');
  assert.throws(() => F.ingest([bad], 60, out), /合法 JSON/);
  const inbox = F.ingest([a, b], 60, out);
  assert.equal(inbox.rows.length, 2);
  assert.equal(inbox.total, 3);
  assert.equal(inbox.window.days, 60);
  assert.match(inbox.window.start, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(fs.existsSync(out), 'inbox 落在调用方指定路径，不碰仓库内真实 inbox');
  assert.throws(() => F.ingest([path.join(dir, 'missing.json')], 60, out), /找不到/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('parseArgv：--ingest 收多个文件、--days 有界且非法回落默认', () => {
  assert.deepEqual(F.parseArgv(['--ingest', 'x.json', 'y.json', '--days', '90']),
    { files: ['x.json', 'y.json'], days: 90 });
  assert.deepEqual(F.parseArgv([]), { files: [], days: 60 });
  assert.equal(F.parseArgv(['--days', 'abc']).days, 60);
  assert.equal(F.parseArgv(['--days', '9999']).days, 365);
  assert.match(F.SCOPE_DESC, /SA \/ BTE/);
});

/* 腰斩护栏：窗口右移＋上游已拉全 → 只记说明；窗口没动或漏页 → 标 degraded。
 * 2026-10-28 实测误报：上轮 21 单（窗口起 08-16）、本轮 8 单（窗口起 08-29），被掉的 17 单全早于切点。 */
test('shrinkCheck：窗口右移可解释的行数下降不标 degraded', () => {
  const cfg = { shrinkRatio: 0.5 };
  const prev = { count: 21, windowStart: '2026-08-16' };
  const inbox = { total: 8, window: { days: 60, start: '2026-08-29' } };
  const ok = F.shrinkCheck(8, cfg, prev, inbox);
  assert.equal(ok.status, 'ok');
  assert.match(ok.note, /窗口起点 2026-08-16 → 2026-08-29/);
  assert.match(ok.note, /total 8 已拉全/);

  const sameWin = F.shrinkCheck(8, cfg, { count: 21, windowStart: '2026-08-29' }, inbox);
  assert.equal(sameWin.status, 'degraded');
  assert.match(sameWin.note, /疑似上游降级/);

  const shortPull = F.shrinkCheck(8, cfg, prev, { total: 25, window: { days: 60, start: '2026-08-29' } });
  assert.equal(shortPull.status, 'degraded');

  /* 信息不足一律保守标 degraded：宁误报不漏报 */
  assert.equal(F.shrinkCheck(8, cfg, { count: 21, windowStart: '' }, inbox).status, 'degraded');
  assert.equal(F.shrinkCheck(8, cfg, prev, { total: null, window: { start: '2026-08-29' } }).status, 'degraded');

  /* 没到腰斩线 / 无上轮快照 → 不出任何说明 */
  assert.equal(F.shrinkCheck(15, cfg, prev, inbox), null);
  assert.equal(F.shrinkCheck(8, cfg, null, inbox), null);
});

/* ---------------- 规则层词表（tools/fetch/dingtalk_realtime_todo.js） ---------------- */
test('实时待办：模型资源词判 maas 类并抽出模型名，通用商机词不串类', () => {
  const T2 = require(path.join(ROOT, 'tools', 'fetch', 'dingtalk_realtime_todo.js'));
  const ev = (content) => ({
    type: 'user_im_message_receive_group_all', event_id: 'e', timestamp: '2026-10-15T07:30:00.000Z',
    subscribe_id: 's', message_id: 'm', conversation_id: 'cid', sender: '客户',
    sender_open_dingtalk_id: 'o', content, create_time: '2026-10-15T07:29:59.000Z',
    event_time: '2026-10-15T07:30:00.000Z', quoted_message: null, forward_messages: []
  });
  const score = (c) => T2.scoreEvent(T2.normalizeEvent(ev(c)));

  const hit = score('客户 glm-5.2 触发限流了，麻烦帮忙提额到 3000 RPM');
  assert.equal(hit.category, 'maas');
  assert.equal(hit.eligible, true);
  assert.deepEqual(hit.evidence.models, ['glm-5.2']);
  assert.ok(hit.evidence.maasMatches.includes('限流'));

  const quota = score('qwen-image-3.0 的 TPM 配额能不能加一下');
  assert.equal(quota.category, 'maas');
  assert.deepEqual(quota.evidence.models, ['qwen-image-3.0']);

  /* 通用商机词仍归 opportunity：报备清单不被普通机会污染 */
  const opp = score('有个 POC 需要评估并同步报价');
  assert.equal(opp.category, 'opportunity');
  assert.equal(opp.evidence.maasMatches.length, 0);

  /* 风险优先于 maas */
  const risk = score('glm-5.2 限流导致线上故障，请跟进');
  assert.equal(risk.category, 'risk');

  /* 只提模型、无资源诉求：不判 maas，也不够格进候选 */
  const plain = score('deepseek-v4-pro 已开通，谢谢');
  assert.equal(plain.category, 'request');
  assert.equal(plain.eligible, false);

  assert.deepEqual(T2.extractModels('wan3.0-video 和 text-embedding-v4、glm-5.2 都要提额'),
    ['wan3.0-video', 'text-embedding-v4', 'glm-5.2']);
  assert.equal(T2.extractModels('this wan and glm text are plain words').length, 0);
});

/* ---------------- 登记面自洽 ---------------- */
test('登记：crs 组 / 能力 / 快照 / 忽略项四处对齐', () => {
  const MODEL = require(path.join(ROOT, 'assets', 'models', 'datasource-model.js'));
  assert.ok(MODEL.groups.some(g => g.id === 'crs'), 'groups 有 crs 组');
  const cap = MODEL.caps.find(c => c.id === 'crs');
  assert.ok(cap, 'caps 有 crs 能力');
  assert.equal(cap.grp, 'crs');
  /* 本机宿主 inbox 或远端同步来的归一快照，任一存在即视为可用（MacMini 上没有 inbox） */
  assert.deepEqual(cap.requires, ['file:tools/inbox/crs_reports.json#rows|file:data/crs_reports.js']);
  const gi = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  /* data/ 与 tools/ 白名单模式：快照由 /data/* 覆盖，inbox 产物由 /tools/inbox/ 覆盖 */
  assert.match(gi, /^\/data\/\*$/m);
  assert.match(gi, /^!\/data\/\*\.example$/m);
  assert.match(gi, /^\/tools\/inbox\/$/m);
  const userspace = require(path.join(ROOT, 'scripts', 'lib', 'userspace.js'));
  const pairs = JSON.stringify(userspace.SNAPSHOT_FILES || userspace.snapshotFiles || []);
  assert.match(pairs, /crs_reports\.js/);
  const cfgTpl = JSON.stringify(userspace.CONFIG_TEMPLATES || userspace.configTemplates || []);
  assert.match(cfgTpl, /crs_reports\.json/);
  assert.ok(fs.existsSync(path.join(ROOT, 'data', 'crs_reports.js.example')));
  assert.ok(fs.existsSync(path.join(ROOT, 'tools', 'crs_reports.json.example')));
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  assert.match(readme, /data\/crs_reports\.js/);
  /* 刷新编排有 crs runner */
  const refresh = fs.readFileSync(path.join(ROOT, 'scripts', 'refresh.js'), 'utf8');
  assert.match(refresh, /crs: refreshCrs/);
  assert.match(refresh, /function refreshCrs\(/);
});

test('页面接线：lifecycle 引入模型与快照，D 阶段报备 Tab 挂 crs 能力门禁', () => {
  const html = fs.readFileSync(path.join(ROOT, 'pages', 'lifecycle.html'), 'utf8');
  assert.match(html, /\.\.\/assets\/models\/crs-model\.js/);
  assert.match(html, /\.\.\/assets\/models\/crs-file-model\.js/);
  assert.match(html, /\.\.\/data\/crs_reports\.js/);
  assert.match(html, /\.\.\/data\/dingtalk-todos\.js/);
  const page = fs.readFileSync(path.join(ROOT, 'assets', 'pages', 'lifecycle.js'), 'utf8');
  assert.match(page, /S\.cap\('crs'\)/);
  assert.match(page, /window\.OW_CRS/);
  /* 报备任务面板：草稿 / 入队 / 取消 / 重试只打本机桥，宿主命令写在提示里 */
  assert.match(page, /window\.OW_CRS_FILE/);
  assert.match(page, /'\/crs\/view'/);
  assert.match(page, /'\/crs\/draft\/queue'/);
  assert.match(page, /'\/crs\/job\/cancel'/);
  assert.match(page, /'\/crs\/job\/retry'/);
  assert.match(page, /qoderwake_crs_autofile_prompt\.txt/);
  /* 扩容续报：台账行只建草稿，仍走 /crs/draft + 人工确认入队 */
  assert.match(page, /doCrsRenew/);
  assert.match(page, /data-crs-act="renew"/);
  assert.match(page, /crsRenewNote/);
  /* 本页不直连 CRS：写操作工具名一律不出现 */
  for (const w of ['crs-demand-save-with-item', 'crs-demand-submit', 'crs-demand-plan-cancel', 'crs-demand-plan-revert']) {
    assert.equal(page.includes(w), false, '页面不应引用写操作 ' + w);
  }
});

/* 护栏：fetcher 与模型层都不碰写操作工具（CRS 写只在前端由人执行）。
 * 本文件自身以拼接方式持有这些名字，豁免自扫描。 */
const SELF = 'test/crs_model.test.js';
test('只读红线：仓库内 CRS 写操作工具零引用', () => {
  /* git ls-files 会列出「已删未暂存」的路径，读盘前必须过滤，否则 ENOENT */
  const files = execFileSync('git', ['-C', ROOT, 'ls-files'], { encoding: 'utf8' })
    .split('\n').filter(f => /\.(js|html)$/.test(f) && f !== SELF && fs.existsSync(path.join(ROOT, f)));
  const writes = ['crs-demand-save-with-item', 'crs-demand-submit', 'crs-demand-plan-cancel',
    'crs-demand-plan-revert', 'crs-demand-approval-execute'];
  for (const f of files) {
    const text = fs.readFileSync(path.join(ROOT, f), 'utf8');
    for (const w of writes) {
      assert.equal(text.includes("'" + w + "'"), false, f + ' 引用了写操作工具 ' + w);
    }
  }
});
