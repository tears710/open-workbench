'use strict';
/* 问答「判型层」契约测试（2026-10-25）：类型识别（规则+决策桩）、实体探测与别名扩展、
 * 按类型路由的检索预算、chat/draft 端点的判型接线、模板新变量、隐私自检（key 不进 argv/payload）。
 * 离线原则：决策模型一律用 run 桩替换，绝不真调 bl；OW_PROMPTS=off 锁代码默认模板。 */
process.env.OW_PROMPTS = 'off';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const classify = require('../../scripts/lib/ask/classify');
const retrieval = require('../../scripts/lib/ask/retrieval');
const ask = require('../../scripts/lib/ask');
const prompts = require('../../scripts/lib/prompts');
const ai = require('../../scripts/lib/ai');

/* 夹具：本体生效图是「对象字典」非数组；客户对象带 aliases（别名扩展与实体探测的数据源） */
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-askcls-'));
  const data = path.join(root, 'data');
  fs.mkdirSync(data);
  const w = (rel, body) => fs.writeFileSync(path.join(root, rel), body);
  w('data/ontology_effective.json', JSON.stringify({
    objects: {
      c1: { id: 'c1', type: 'customer', name: '示例示例客户甲集团', aliases: ['示例客户甲', '示例客户甲集团', 'CNHTC'] },
      p1: { id: 'p1', type: 'person', name: '张三', fullName: '张三' },
      me: { id: 'me', type: 'person', name: '示例用户', role: 'me' }
    },
    links: []
  }));
  w('data/worklog.js', 'window.__WORKLOG__={"rows":[{"recordId":"w1","title":"示例示例客户甲集团 POC 验收","date":"2026-10-20","customer":"示例示例客户甲集团","category":"交付"}]};');
  w('data/relations.json', JSON.stringify({
    rows: [{ id: 'r1', name: '张三', roles: ['PDSA'], domain: '云网络（SLB&带宽）', kind: '阿里内部', met: '已对接' }]
  }));
  w('data/cust_profiles.js', 'window.__CUST_POOL__=[];\nwindow.__CUST_PROFILES__={};');
  w('data/okr.json', JSON.stringify({ period: { name: 'FY27' }, objectives: [] }));
  w('data/cases.js', 'window.__CASES__={"cases":[]};');
  w('data/leads.js', 'window.__LEADS__={"rows":[]};');
  w('data/aitable_daily.js', 'window.__AITABLE_DAILY__={"date":"2026-10-20","kpi":{},"conclusions":[]};');
  w('data/crs_reports.js', 'window.__CRS_REPORTS__={"plans":[]};');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
/* OW_ASK_CLASSIFY=off 闸门（chat/draft 集成用；本文件的 classify 单测不受影响，测试内即时还原） */
function classifyOff(t) {
  const prev = process.env.OW_ASK_CLASSIFY;
  process.env.OW_ASK_CLASSIFY = 'off';
  t.after(() => { if (prev === undefined) delete process.env.OW_ASK_CLASSIFY; else process.env.OW_ASK_CLASSIFY = prev; });
}
function contextOff(t) {
  const prev = process.env.OW_CONTEXT;
  process.env.OW_CONTEXT = 'off';
  t.after(() => { if (prev === undefined) delete process.env.OW_CONTEXT; else process.env.OW_CONTEXT = prev; });
}
function stubAi(fn) {
  const orig = ai.ask;
  ai.ask = fn;
  return () => { ai.ask = orig; };
}
const NO_ENT = { customers: [], persons: [] };
const ENT_CUST = { customers: [{ id: 'c1', name: '示例示例客户甲集团', names: ['示例示例客户甲集团', '示例客户甲', '示例客户甲集团', 'CNHTC'] }], persons: [] };
/* 决策桩引擎：显式 workspaceId，避免读到真实配置 */
const ENG = { ready: true, bl: 'bl', workspaceId: 'ws-ask-test' };

/* ---------------- 实体探测与别名 ---------------- */
test('detectEntities：本体字典对象 + aliases 命中；me 角色排除', (t) => {
  const root = fixture(t);
  const ents = classify.detectEntities(root, '示例客户甲最近进展怎么样');
  assert.equal(ents.customers.length, 1);
  assert.equal(ents.customers[0].id, 'c1');
  assert.equal(ents.customers[0].name, '示例示例客户甲集团');
  assert.deepEqual(ents.customers[0].matched, ['示例客户甲']);
  assert.match(classify.entityHint(ents), /问题中的「示例客户甲」是已录入的客户/);

  const p = classify.detectEntities(root, '云网络这块找张三行吗');
  assert.equal(p.persons.length, 1);
  assert.equal(p.persons[0].name, '张三');

  /* role=me 是用户本人，不作为联系人实体 */
  const me = classify.detectEntities(root, '示例用户今天忙什么');
  assert.equal(me.persons.length, 0);

  /* 本体缺失：空实体不抛错 */
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-askcls-bare-'));
  t.after(() => fs.rmSync(bare, { recursive: true, force: true }));
  assert.deepEqual(classify.detectEntities(bare, '随便问'), { customers: [], persons: [] });
});

test('detectEntities：本体只存全称/长别名时，二字简称经倒排兜底命中', (t) => {
  /* 真机 E2E 根因复刻：本体收「示例重型汽车集团有限公司」+「中国示例客户甲」，问句只说「示例客户甲」，
   * indexOf 精确匹配对不上；倒排里「中国示例客户甲」的 bigram「示例客户甲」DF=1，反查即命中。 */
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-askcls-rev-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'data'));
  const objs = {
    c1: { id: 'c1', type: 'customer', name: '示例重型汽车集团有限公司', aliases: ['中国示例客户甲'] }
  };
  /* DF 闸的反例：4 个实体共享「济南」bigram → DF=4 > 3，问「济南…」不算实体线索 */
  for (let i = 2; i <= 5; i++) objs['c' + i] = { id: 'c' + i, type: 'customer', name: '济南某某' + i + '号客户' };
  fs.writeFileSync(path.join(root, 'data/ontology_effective.json'),
    JSON.stringify({ objects: objs, links: [] }));
  const ents = classify.detectEntities(root, '示例客户甲最近进展怎么样');
  assert.equal(ents.customers.length, 1, '简称应经倒排命中');
  assert.equal(ents.customers[0].name, '示例重型汽车集团有限公司');
  assert.deepEqual(ents.customers[0].matched, ['示例'], '倒排命中的是问句里的二字 bigram');
  assert.equal(classify.classifyByRule('示例客户甲最近进展怎么样', ents), 'customer', '实体+进展词 → customer');
  assert.match(classify.entityHint(ents), /问题中的「示例」是已录入的客户/);
  /* DF>REV_DF_MAX 的 token 不反查：不误报实体 */
  const df = classify.detectEntities(root, '济南那边情况怎么样');
  assert.equal(df.customers.length, 0, '高文档频 token 不得当实体线索');
  /* 通用后缀不进倒排：问「集团公司怎么样」不误报 */
  const gen = classify.detectEntities(root, '集团公司最近怎么样');
  assert.equal(gen.customers.length, 0, '通用企业后缀 bigram 必须被 GENERIC_TOKENS 排除');
});

test('aliasTokens：命中实体的全部别名并入检索词——CNHTC 也能召回全称文档', async (t) => {
  const root = fixture(t);
  /* 基线：不带别名时 CNHTC/进展 都打不到 worklog 文档 */
  const base = retrieval.queryTokens('CNHTC 进展', '');
  assert.equal(base.has('cnhtc'), true);
  assert.equal(base.has('示例客户甲'), false, '词面 tokens 不含实体别名');
  const al = retrieval.aliasTokens(root, 'CNHTC 进展');
  assert.ok(al.has('示例客户甲') && al.has('集团'), '别名扩展应并入全称的 bigram');
  const merged = retrieval.mergeTokens(new Map(base), al);
  assert.ok(merged.has('cnhtc') && merged.has('示例客户甲'));

  /* 端到端：别名扩展后「CNHTC 进展」命中「示例示例客户甲集团 POC 验收」 */
  const r = await retrieval.retrieve(root, 'CNHTC 进展', ['work'], { history: [] });
  assert.ok(r.citations.some(c => c.title.indexOf('示例示例客户甲集团') >= 0),
    '应命中全称文档：' + r.citations.map(c => c.title).join(' | '));
  /* 反例：未知词既无词面命中也无别名可扩，不返回引用 */
  const none = await retrieval.retrieve(root, 'XXYYZZ 进展', ['work'], { history: [] });
  assert.equal(none.citations.length, 0);
});

/* ---------------- 规则判型 ---------------- */
test('classifyByRule：关键词强信号直出；customer 需实体+进展词双条件', () => {
  assert.equal(classify.classifyByRule('当前 OKR 有哪些风险', NO_ENT), 'okr');
  assert.equal(classify.classifyByRule('qwen-max 限流怎么配', NO_ENT), 'product');
  assert.equal(classify.classifyByRule('有没有制造业的案例材料', NO_ENT), 'case');
  /* 「大模型案例」不能被 product 的宽词 /模型/ 先吃；「部署方案」没有索取语境也不是 case */
  assert.equal(classify.classifyByRule('有没有大模型的案例方案', NO_ENT), 'case');
  assert.equal(classify.classifyByRule('部署方案怎么做', NO_ENT), 'product');
  assert.equal(classify.classifyByRule('云网络找谁协作', NO_ENT), 'person');
  assert.equal(classify.classifyByRule('我最近做了什么', NO_ENT), 'worklog');
  assert.equal(classify.classifyByRule('我们最近都做了什么', NO_ENT), 'worklog', '「我们」人称也要零出机命中台账');
  assert.equal(classify.classifyByRule('示例客户甲的报价是多少', ENT_CUST), 'customer');
  assert.equal(classify.classifyByRule('报价是多少', NO_ENT), null, '无实体命中不判 customer');
  assert.equal(classify.classifyByRule('闲聊两句', NO_ENT), null, '弱信号留给决策层');
});

/* ---------------- 决策判型与隐私 ---------------- */
test('classifyByDecision：choice 请求经 stdin；key 只经 opts；args 必须显式拼端点', async (t) => {
  const root = fixture(t);
  const prevBase = process.env.DASHSCOPE_BASE_URL;
  delete process.env.DASHSCOPE_BASE_URL;
  t.after(() => { if (prevBase !== undefined) process.env.DASHSCOPE_BASE_URL = prevBase; });
  let seen = null;
  const run = async (bin, args, payload, opt) => {
    seen = { bin, args, payload, opt };
    return { ok: true, data: { answers: { qtype: { choice: 'customer', confidence: 0.41 } }, model: 'decision-model-preview' }, ms: 5 };
  };
  const r = await classify.classifyByDecision(root, '示例客户甲最近进展', {
    customers: [{ id: 'c1', name: '示例示例客户甲集团', names: ['示例示例客户甲集团', '示例客户甲'], matched: ['示例客户甲'] }], persons: []
  }, { engine: ENG, cfg: {}, run, key: 'sk-secret-key' });
  assert.equal(r.ok, true);
  assert.equal(r.type, 'customer');
  assert.equal(r.confidence, 0.41);
  /* 隐私红线：key 不得进 argv（ps 可见）也不得进 payload/stdin 之外的内容 */
  assert.ok(seen.args.every(a => String(a).indexOf('sk-secret-key') < 0), 'key 不得进 argv');
  assert.ok(JSON.stringify(seen.payload).indexOf('sk-secret-key') < 0, 'key 不得进 payload');
  assert.equal(seen.opt.key, 'sk-secret-key', 'key 只经 opts 走子进程 env');
  /* 请求形态：--request-file - （stdin）、显式 --base-url、问题经截断 */
  assert.ok(seen.args.indexOf('--request-file') >= 0 && seen.args[seen.args.indexOf('--request-file') + 1] === '-');
  assert.ok(seen.args.indexOf('--base-url') >= 0, '端点必须显式拼接（bl 出厂 base_url 会 404）');
  assert.equal(seen.args[seen.args.indexOf('--base-url') + 1], 'https://ws-ask-test.cn-beijing.maas.aliyuncs.com');
  assert.equal(seen.payload.questions.qtype.type, 'choice');
  assert.equal(seen.payload.state.question, '示例客户甲最近进展');
  assert.match(seen.payload.state.hint, /「示例客户甲」是已录入的客户/);
  assert.deepEqual(Object.keys(seen.payload.state).sort(), ['hint', 'question'], '出机素材只有问题与实体提示');
  /* 决策回包类型不在注册表内：拒绝 */
  const bad = await classify.classifyByDecision(root, 'x', NO_ENT, {
    engine: ENG, run: async () => ({ ok: true, data: { answers: { qtype: { choice: 'nope', confidence: 0.9 } } }, ms: 1 })
  });
  assert.equal(bad.ok, false);
});

test('classify：规则直出不出机；决策结论带置信度并缓存；低置信度/引擎缺位旁路 misc', async (t) => {
  const root = fixture(t);
  let calls = 0;
  const run = async () => {
    calls += 1;
    return { ok: true, data: { answers: { qtype: { choice: 'customer', confidence: 0.41 } } }, ms: 5 };
  };
  const r1 = await classify.classify(root, '当前 OKR 有哪些风险', { engine: ENG, run, key: 'k', cfg: { mode: 'on' } });
  assert.equal(r1.by, 'rule');
  assert.equal(r1.type, 'okr');
  assert.equal(calls, 0, '规则强信号不得出机');

  const q = '示例客户甲那边现在如何'; /* 实体命中但无进展类规则词 → 留给决策层 */
  const r2 = await classify.classify(root, q, { engine: ENG, run, key: 'k', cfg: { mode: 'on' } });
  assert.equal(r2.by, 'decision');
  assert.equal(r2.type, 'customer');
  assert.equal(r2.label, '客户与项目');
  assert.deepEqual(r2.primary, ['customers', 'work']);
  assert.equal(r2.kb, false);
  assert.ok(r2.confidence >= 0.35);
  const r3 = await classify.classify(root, q, { engine: ENG, run, key: 'k', cfg: { mode: 'on' } });
  assert.equal(r3.by, 'cache', '同问句+同实体复用缓存');
  assert.equal(calls, 1, '缓存命中不得再出机');

  /* 低置信度：回落 misc 且不缓存（下次判型可恢复） */
  let lowCalls = 0;
  const runLow = async () => {
    lowCalls += 1;
    return { ok: true, data: { answers: { qtype: { choice: 'customer', confidence: 0.1 } } }, ms: 5 };
  };
  const q2 = '这事你怎么看合适吗';
  const r4 = await classify.classify(root, q2, { engine: ENG, run: runLow, key: 'k', cfg: { mode: 'on' } });
  assert.equal(r4.type, classify.MISC);
  assert.equal(r4.by, 'fallback');
  await classify.classify(root, q2, { engine: ENG, run: runLow, key: 'k', cfg: { mode: 'on' } });
  assert.equal(lowCalls, 2, '低置信度结论不得缓存');

  /* 引擎未就绪 / mode off / 环境闸门：全部旁路，不抛错不调 run */
  const r6 = await classify.classify(root, '这事你怎么看合适吗', {
    engine: { ready: false, note: 'x' }, run: () => { throw new Error('不得调用'); }, key: 'k', cfg: { mode: 'auto' }
  });
  assert.equal(r6.by, 'fallback');
  const r7 = await classify.classify(root, '这事你怎么看合适吗', {
    engine: ENG, run: () => { throw new Error('不得调用'); }, key: 'k', cfg: { mode: 'off' }
  });
  assert.equal(r7.by, 'fallback');
  const prevEnv = process.env.OW_ASK_CLASSIFY;
  process.env.OW_ASK_CLASSIFY = 'off';
  try {
    const r8 = await classify.classify(root, '这事你怎么看合适吗', {
      engine: ENG, run: () => { throw new Error('不得调用'); }, key: 'k', cfg: { mode: 'on' }
    });
    assert.equal(r8.by, 'fallback', 'OW_ASK_CLASSIFY=off 环境闸门优先级最高');
  } finally {
    if (prevEnv === undefined) delete process.env.OW_ASK_CLASSIFY; else process.env.OW_ASK_CLASSIFY = prevEnv;
  }
});

/* ---------------- 路由换算 ---------------- */
test('routeOf：主 10 / 辅 3 / 其余 2；misc 全 5；kb 三态；未勾选范围不进预算', () => {
  const clsCust = { type: 'customer', label: '客户与项目', primary: ['customers', 'work'], secondary: ['ontology', 'relations'], kb: false };
  const all = ['customers', 'work', 'okr', 'cases', 'kb', 'relations', 'ontology'];
  const r = classify.routeOf(clsCust, all);
  assert.equal(r.type, 'customer');
  assert.equal(r.per.customers, 10);
  assert.equal(r.per.work, 10);
  assert.equal(r.per.ontology, 3);
  assert.equal(r.per.relations, 3);
  assert.equal(r.per.okr, 2);
  assert.equal(r.per.cases, 2);
  assert.equal(r.per.kb, 2);
  assert.equal(r.kb, 'off');

  const misc = classify.routeOf({ type: 'misc', label: '未分类', primary: [], secondary: [], kb: null }, all);
  assert.deepEqual(all.map(id => misc.per[id]), all.map(() => 5), 'misc 各范围均摊 5 条');
  assert.equal(misc.kb, 'auto');

  const prod = classify.routeOf({ type: 'product', label: '产品技术', primary: ['kb', 'cases'], secondary: ['work'], kb: true }, all);
  assert.equal(prod.kb, 'on');
  assert.equal(prod.per.kb, 10);

  const few = classify.routeOf(clsCust, ['okr']);
  assert.deepEqual(few.per, { okr: 2 }, '主/辅范围未勾选时不进预算');
});

/* ---------------- 检索路由与全局融合 ---------------- */
test('retrieve：判型路由生效——kb 按类型跳过并记因、编号连续、cited 回填', async (t) => {
  const root = fixture(t);
  const clsCust = { type: 'customer', label: '客户与项目', primary: ['customers', 'work'], secondary: ['ontology', 'relations'], kb: false };
  const scopes = ['customers', 'work', 'kb', 'okr'];
  const r = await retrieval.retrieve(root, '示例客户甲 POC 验收', scopes, { history: [], route: classify.routeOf(clsCust, scopes) });
  const kbStat = r.scopeStats.filter(s => s.scope === 'kb')[0];
  assert.ok(kbStat, 'kb 范围有统计行');
  assert.match(kbStat.note, /按类型跳过/, 'kb=off 时必须记跳过原因与判型');
  assert.match(kbStat.note, /客户与项目/);
  const ns = r.citations.map(c => c.n);
  assert.deepEqual(ns, ns.map((_, i) => i + 1), '全局融合后引用编号仍连续');
  assert.ok(r.citations.some(c => c.title.indexOf('示例示例客户甲集团') >= 0));
  assert.ok(r.citations.every(c => c.scope !== 'kb'), 'kb 跳过时不得出 kb 引用');
  /* scopeStats 回填 cited：work 范围被引用的条数 */
  const workStat = r.scopeStats.filter(s => s.scope === 'work')[0];
  assert.equal(workStat.cited, r.citations.filter(c => c.scope === 'work').length);

  /* route=false（智能路由关闭）：kb 恢复旧路径（不跳过）——离线环境下 kb 检索失败也只记失败不抛错 */
  const r2 = await retrieval.retrieve(root, '示例客户甲 POC 验收', ['work'], { history: [] });
  assert.equal(r2.scopeStats.filter(s => s.scope === 'kb').length, 0, '未勾选 kb 就不碰知识库');
  assert.ok(r2.citations.length >= 1);
});

/* ---------------- chat / draft 端点接线 ---------------- */
test('chat：判型徽章随回答返回（缓存预填不出机）；misc 旁路；typeLine 进提示词', async (t) => {
  const root = fixture(t);
  classifyOff(t);
  contextOff(t);
  /* 预填判型缓存：chat 内部的 classify 直接命中（by=cache），全程不出机 */
  await classify.classify(root, '示例客户甲最近进展怎么样', {
    engine: ENG, key: 'k', cfg: { mode: 'on' },
    run: async () => ({ ok: true, data: { answers: { qtype: { choice: 'customer', confidence: 0.41 } } }, ms: 5 })
  });
  let seen = null;
  const restore = stubAi(async (prompt, opts) => {
    seen = { prompt, opts };
    return { ok: true, text: '示例客户甲的 POC 已验收 [1]。', engine: 'qodercli', model: 'QoderCLI', ms: 5 };
  });
  try {
    const r = (await ask.chat(root, { q: '示例客户甲最近进展怎么样', scopes: ['work', 'okr'], history: [] })).obj;
    assert.equal(r.ok, true);
    assert.equal(r.type.id, 'customer');
    assert.equal(r.type.label, '客户与项目');
    assert.equal(r.type.by, 'cache');
    assert.deepEqual(r.type.primary, ['customers', 'work']);
    assert.deepEqual(r.type.secondary, ['ontology', 'relations']);
    assert.match(seen.prompt, /【问题类型】客户与项目；侧重：/, '判型侧重进提示词');
    assert.match(seen.prompt, /示例客户甲最近进展怎么样/);
    assert.equal(seen.opts.localOnly, true, '回答正文仍只走本机引擎');

    /* 未缓存且闸门关闭：misc 旁路（不出机）；零命中走检索提示短路，不调 AI */
    seen = null;
    const r2 = (await ask.chat(root, { q: '这事你怎么看合适吗', scopes: ['work'], history: [] })).obj;
    assert.equal(r2.type.id, 'misc');
    assert.equal(r2.type.by, 'fallback');
    assert.match(r2.answer, /没有检索到/, '零命中给范围提示');
    assert.equal(seen, null, '零命中不得调 AI');
  } finally { restore(); }
});

test('draft：零命中留空提示；正常出 text/tone/gaps；tone 非法回落自动；AI 失败/非 JSON 草稿为 null', async (t) => {
  const root = fixture(t);
  classifyOff(t);
  contextOff(t);

  /* 空 q 400 */
  assert.equal((await ask.draft(root, { q: '  ', scopes: ['work'] })).code, 400);

  /* 零命中：draft 留空并给 gap，不调 AI */
  let calls = 0;
  const restore0 = stubAi(async () => { calls += 1; return { ok: true, text: 'x' }; });
  const none = (await ask.draft(root, { q: 'XXYYZZ 进展如何', scopes: ['work'], history: [] })).obj;
  restore0();
  assert.equal(none.draft.text, '');
  assert.ok(none.draft.gaps.length >= 1, '零命中给 gap 说明');
  assert.equal(none.engine, null);
  assert.equal(calls, 0, '零命中不得调 AI');

  /* 正常草稿：JSON 回包 → text/tone/gaps；target/tone 进提示词；localOnly */
  let seen = null;
  const restore1 = stubAi(async (prompt, opts) => {
    seen = { prompt, opts };
    return {
      ok: true,
      text: '{"text":"王总好，示例客户甲的 POC 已完成验收，细节我整理后同步你。","tone":"正式","gaps":["扩容额度待确认"]}',
      engine: 'qodercli', model: 'QoderCLI', ms: 7
    };
  });
  try {
    const r = (await ask.draft(root, {
      q: '示例客户甲最近进展怎么样', target: '客户 CTO 王总', tone: '不存在的语气', scopes: ['work'], history: []
    })).obj;
    assert.equal(r.ok, true);
    assert.equal(r.draft.text, '王总好，示例客户甲的 POC 已完成验收，细节我整理后同步你。');
    assert.equal(r.draft.tone, '正式');
    assert.deepEqual(r.draft.gaps, ['扩容额度待确认']);
    assert.equal(r.type.id, 'customer', '示例客户甲+进展由规则判型（OW_ASK_CLASSIFY=off 也不影响规则层）');
    assert.match(seen.prompt, /【回复对象】客户 CTO 王总/);
    assert.match(seen.prompt, /【语气要求】自动/, '非法 tone 回落「自动」');
    assert.match(seen.prompt, /【问题类型】客户与项目/);
    assert.equal(seen.opts.localOnly, true, '草稿正文不出机');

    /* AI 失败：draft null + aiNote，不回落云端 */
    const restore2 = stubAi(async () => ({ ok: false, code: 'no_local_engine', note: '未找到 QoderCLI' }));
    const fail = (await ask.draft(root, { q: '示例客户甲最近进展怎么样', scopes: ['work'] })).obj;
    restore2();
    assert.equal(fail.draft, null);
    assert.match(fail.aiNote, /QoderCLI/);

    /* AI 回非 JSON：draft null */
    const restore3 = stubAi(async () => ({ ok: true, text: '这不是 JSON', engine: 'qodercli', ms: 3 }));
    const bad = (await ask.draft(root, { q: '示例客户甲最近进展怎么样', scopes: ['work'] })).obj;
    restore3();
    assert.equal(bad.draft, null);
    assert.match(bad.aiNote, /未返回有效草稿/);
  } finally { restore1(); }
});

/* ---------------- 模板新变量 ---------------- */
test('模板：ask.draft/ask.qa/kb.qa 声明 typeLine 等新变量且渲染后无残留占位符', () => {
  const d = prompts.get('ask.draft');
  assert.equal(d.scope, 'ai-suggest');
  assert.equal(d.engine, 'local-only');
  assert.deepEqual(d.vars.map(v => v.name), ['q', 'typeLine', 'target', 'tone', 'history', 'maxChars']);
  const out = d.render(
    { q: 'Q问题', typeLine: '客户与项目；侧重：X', target: '王总', tone: '自动', history: '（无）', maxChars: '400' },
    '[1] 【工作台账】素材行'
  );
  assert.match(out, /【要回答的问题】Q问题/);
  assert.match(out, /【问题类型】客户与项目；侧重：X/);
  assert.match(out, /【回复对象】王总/);
  assert.match(out, /【语气要求】自动/);
  assert.match(out, /\[1\] 【工作台账】素材行/, '{{data}} 注入位在指令之后');
  assert.ok(!/\{\{(q|typeLine|target|tone|history|maxChars|data)\}\}/.test(out), '声明过的占位符必须全部替换');

  const qa = prompts.get('ask.qa');
  assert.ok(qa.vars.some(v => v.name === 'typeLine'));
  const qaOut = qa.render({ q: 'Q', history: '', scopeLine: 'S', typeLine: '客户与项目；侧重：X', attachments: '' }, '素材');
  assert.match(qaOut, /【问题类型】客户与项目；侧重：X/);
  assert.match(qaOut, /第一人称/, '口吻本人化');

  const kbqa = prompts.get('kb.qa');
  assert.ok(kbqa.vars.some(v => v.name === 'typeLine'));
  const kbOut = kbqa.render({ q: 'Q', typeLine: '产品技术；侧重：X' }, '素材');
  assert.match(kbOut, /【问题类型】产品技术；侧重：X/);
  assert.match(kbOut, /解决方案架构师（SA）本人/, 'kb 总结同口径本人化');
});

/* ---------------- config 接线 ---------------- */
test('config：askAi.classify 白名单清洗 + resolved 投影带 classifyEngine', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-askcls-cfg-'));
  const prevHome = process.env.OW_HOME;
  process.env.OW_HOME = dir;
  t.after(() => {
    if (prevHome === undefined) delete process.env.OW_HOME; else process.env.OW_HOME = prevHome;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const config = require('../../scripts/lib/config');
  config.save({ askAi: { classify: {
    mode: 'nope', workspaceId: 'ws-ask-01', model: 'Bad Model!', region: 'cn-hangzhou',
    timeoutMs: 999, maxQChars: 5000, cacheMax: 50, minConfidence: 0.5, evil: 'x'
  } } });
  const saved = config.readJson(config.paths().config);
  assert.deepEqual(saved.askAi.classify, {
    workspaceId: 'ws-ask-01', region: 'cn-hangzhou',
    timeoutMs: 3000, maxQChars: 1000, cacheMax: 50, minConfidence: 0.5
  }, '非法 mode/model/evil 拒收；数值夹进区间；中文空间 ID 拒收');

  /* 空串 workspaceId = 显式清空（回落复用 reply 判定层空间）；
   * 非法区域拒收且不覆盖已保存值（早先 reply/ask 两处都只认带尾号的 AWS 式区域） */
  config.save({ askAi: { classify: { workspaceId: '', region: 'not a region' } } });
  const saved2 = config.readJson(config.paths().config).askAi.classify;
  assert.equal(saved2.workspaceId, '');
  assert.equal(saved2.region, 'cn-hangzhou', '非法区域不得覆盖已保存值');

  /* resolved() 投影：设置页回显靠它，漏投影会显示成「未配置」（reply 判定层踩过同款坑） */
  const r = config.resolved();
  assert.ok(r.askAi && r.askAi.classify, 'askAi 段在投影里');
  assert.ok(r.askAi.classifyEngine && typeof r.askAi.classifyEngine.ready === 'boolean', 'classifyEngine 就绪度在投影里');
  assert.equal(typeof r.askAi.classifyEngine.key, 'boolean', 'key 只回布尔有无，绝不回明文');
  assert.equal(r.askAi.classifyEngine.workspaceId, '', 'OW_HOME 隔离下不读真实空间');
});

/* ---------------- meta 与前端契约 ---------------- */
test('meta：classifyEngine 只回就绪度与模型名，绝不回 key/workspace 明文以外字段', async (t) => {
  const root = fixture(t);
  const origEngine = classify.engine;
  /* 判型就绪时才承诺「问句出机」披露，夹具里显式点灯（真实环境由配置决定） */
  classify.engine = () => ({ ready: true, model: 'qwen3-classify', note: '' });
  t.after(() => { classify.engine = origEngine; });
  const svc = ask.create({ root });
  let got = null;
  const ctx = (m, url) => ({ m, url, u: new URL('http://local' + url), body: {}, redact: s => s, send: (c, o) => { got = { c, o }; } });
  assert.equal(await svc.handle(ctx('GET', '/ask/meta')), true);
  assert.equal(got.c, 200);
  assert.ok(got.o.classifyEngine, 'meta 应带判型引擎面板');
  assert.deepEqual(Object.keys(got.o.classifyEngine).sort(), ['model', 'note', 'ready']);
  assert.equal(got.o.classifyEngine.key, undefined, 'key 不得出现在 meta');
  assert.equal(got.o.classifyEngine.bl, undefined, 'bin 路径不得出现在 meta');
  assert.equal(got.o.classifyEngine.workspaceId, undefined, '空间 ID 不进 meta（引擎内部使用）');
  assert.match(got.o.privacy.note, /百炼决策模型判型/, '隐私说明提及判型出机');
});

test('前端契约：类型徽章 / 草稿表单 / 智能路由开关 / kb 判型徽章均已接线', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'components', 'ask.js'), 'utf8');
  assert.match(src, /m\.type = d\.type \|\| null/, '回答消息持久化判型（流式收口帧）');
  assert.match(src, /type: m\.type \|\| null/, '判型随消息写入 sessionStorage');
  assert.match(src, /data-draft-open/, '草稿入口按钮');
  assert.match(src, /data-draft-go/, '草稿生成按钮');
  assert.match(src, /data-draft-close/, '草稿收起');
  assert.match(src, /data-copy-draft/, '草稿复制');
  assert.match(src, /\/ask\/draft/, '草稿端点');
  assert.match(src, /data-route-chip/, '智能路由开关');
  assert.match(src, /body\.route = false/, '关路由时显式传 route:false');
  assert.match(src, /ask-type-chip/, '判型徽章渲染');
  assert.match(src, /主范围深取/, '主范围提示');
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'css', 'ask.css'), 'utf8');
  assert.match(css, /\.ask-draft-card/);
  assert.match(css, /\.ask-type-chip/);
  const kbSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'pages', 'kb.js'), 'utf8');
  assert.match(kbSrc, /判型：/, 'kb 总结头部显示判型');
  assert.match(kbSrc, /type: j\.type \|\| null/, 'kb 总结回包带判型');
  const kbx = fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'lib', 'kb', 'index.js'), 'utf8');
  assert.match(kbx, /classify\.classify\(root, q\)/, 'kb summary 判型接线');
  assert.match(kbx, /type: cls \? \{ id: cls\.type/, 'kb summary 回包带判型徽章');
});
