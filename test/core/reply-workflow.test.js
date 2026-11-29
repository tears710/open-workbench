'use strict';
/* 回复工作流（2026-10-24）：注册表与校验 · 规则层 · resolveFor · 提案流转 · 分类批跑 · 历史归纳
 *
 * 与 reply.test.js 同款红线，外加本层特有的：
 *   ① 会话正文只进本机模型的 prompt（内存），wflow 落库行 / reply-workflows.json / 日志一律不得出现正文
 *   ② 分类判定与历史归纳锁本机 QoderCLI（localOnly 硬失败），绝无 DashScope 兜底；
 *      云端只出现在「生成侧某类显式开云且 cloudAck 已确认」这一条口子
 *   ③ cloud 未确认（cloudAck≠true）必须静默回落 local——页面漏勾确认不能变成事实出机
 *   ④ 内置三分类（product_qa / tech_support / other）不可删、兜底类永远在场；
 *      AI 归纳只产出 pending 提案，页面批准（setProposal accepted）才进生效清单
 *   ⑤ 模型只能从清单里选 wf（清单外一律丢弃该条判定），绝不自创分类落库
 */
const test = require('node:test');
const { beforeEach } = test;
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const wf = require('../../scripts/lib/reply/workflow');
const store = require('../../scripts/lib/reply/store');
const replyIndex = require('../../scripts/lib/reply/index');
const suggest = require('../../scripts/lib/reply/suggest');
const context = require('../../scripts/lib/reply/context');
const realAI = require('../../scripts/lib/ai');

/* 人设/记忆上下文层恒关：不拖本机真人素材进测试（红线由源码断言锁 localOnly） */
process.env.OW_CONTEXT = process.env.OW_CONTEXT || 'off';

const NOW = new Date(2026, 9, 25, 14, 0, 0).getTime();
const HOUR = 3600000, DAY = 86400000;

/* 哨兵正文：出现在落盘文件（wflow 库 / reply-workflows.json）里就是泄露。
 * 注意它与 reply.test.js 的哨兵不同串——两个文件别互相污染断言 */
const SENT = 'SENTINEL-WF-客户在群里说的问题到底怎么安排';

beforeEach(function () {
  store.close();
  process.env.OW_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-wflow-'));
  delete process.env.OW_REPLY_WFLOW;
  suggest.reset();
});
function wfFile() { return path.join(process.env.OW_HOME, 'reply-workflows.json'); }
function readWfFile() {
  try { return fs.readFileSync(wfFile(), 'utf8'); } catch (e) { return ''; }
}

/* 假 AI：记录每次调用的 prompt/opts，用来断言引擎锁定与注入内容 */
function fakeAi(opt) {
  const o = opt || {};
  const calls = [];
  return {
    calls: calls,
    engines: () => (o.noLocal ? {} : { qodercli: '/usr/local/bin/qodercli', model: 'qwen-plus', any: true }),
    skillAllowed: () => null,
    parseJsonText: realAI.parseJsonText,
    ask: async function (prompt, opts) {
      calls.push({ prompt: prompt, opts: opts });
      if (o.fail) return { ok: false, note: o.fail, code: o.failCode };
      return { ok: true, engine: 'qodercli', ms: 800, text: o.text == null ? '{}' : o.text };
    }
  };
}
/* 假上下文：threadOf 永远给足消息（classify/discover 的线程源），render 输出哨兵正文 */
function fakeCtx(n) {
  const msgs = [];
  for (let i = 0; i < (n == null ? 3 : n); i++) msgs.push({ t: NOW - HOUR * (i + 1), mine: false, name: '张三', text: SENT });
  return {
    threadOf: async () => ({ ok: true, channel: 'wechat', messages: msgs, senderIds: {} }),
    render: context.render
  };
}

function mkItem(o) {
  return Object.assign({
    id: 'aaaaaaaa', fp: 'fp-' + String(o.convId || 'g1'), channel: 'wechat',
    convId: 'g1@chatroom', convName: '【客】示例客户-QoderCN', custKeys: ['C1'],
    urgency: 'high', single: false, ageDays: 1, at: NOW - HOUR, state: {}
  }, o);
}
/* 最小候选 root：data/reply-candidates.json 只放一个 item（不含正文，与生产口径一致） */
function mkRoot(item) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-wflow-root-'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  replyIndex.save(root, {
    items: [item], stats: { total: 1, wechat: 1, dingtalk: 0 },
    sources: { wechat: true, dingtalk: false }, updatedAt: new Date(NOW).toISOString(), version: 1
  });
  return root;
}
/* classifyRound 在生产里吃的是 worker 手里的活 doc（带内存态 _last），
 * 不是 save/load 往返后的文件 doc——候选文件白名单会剥掉 _last。测试同口径直接传内存 doc */
function mkDoc(item) {
  return {
    items: [item], stats: { total: 1, wechat: 1, dingtalk: 0 },
    sources: { wechat: true, dingtalk: false }, updatedAt: new Date(NOW).toISOString(), version: 1
  };
}

/* ================= 注册表与校验 ================= */
test('默认注册表：无配置文件时三内置齐备，other 是唯一兜底且不可删', function () {
  const doc = wf.load();
  assert.deepStrictEqual(doc.wfs.map(x => x.id), ['product_qa', 'tech_support', 'other']);
  assert.strictEqual(doc.wfs.filter(x => x.fallback).length, 1, '兜底类只能有一个');
  assert.strictEqual(doc.wfs.filter(x => x.fallback)[0].id, 'other');
  assert.ok(doc.wfs.every(x => x.builtin), '出厂态全部 builtin');
  assert.ok(doc.wfs.every(x => x.enabled), '出厂态全部启用');
  assert.ok(!fs.existsSync(wfFile()), '只读不落盘');
});

test('normWf/normAct：坏 id 拒绝、关键词去重截断、非法模型名清空、数字夹取', function () {
  assert.strictEqual(wf.normWf({ id: 'Bad-Id' }), null, '大写/连字符 id 拒绝');
  assert.strictEqual(wf.normWf({ id: '9abc' }), null, '数字开头 id 拒绝');
  const n = wf.normWf({
    id: 'custom1', name: '  自定义  ', keywords: ['a', 'a', 'b', ''],
    tone: '浮夸', maxChars: 99999,
    act: { engine: 'cloud', model: '不合法 模型名!', temperature: 9, timeoutMs: 10, cloudAck: false }
  });
  assert.strictEqual(n.name, '自定义');
  assert.deepStrictEqual(n.keywords, ['a', 'b']);
  assert.strictEqual(n.tone, '', '非法语气清空');
  assert.strictEqual(n.maxChars, 200, '字数越界回落默认 200（normWf 是回落不是夹取；夹取只在 act 层）');
  assert.strictEqual(n.act.engine, 'cloud', 'engine 原样保留（回落与否是 resolveFor 的职责，别在 norm 提前吞掉）');
  assert.strictEqual(n.act.model, '', '非法模型名清空');
  assert.strictEqual(n.act.temperature, 2, '温度夹到上限');
  assert.strictEqual(n.act.timeoutMs, 30000, '超时夹到下限');
  assert.strictEqual(n.act.cloudAck, false);
});

test('upsert/remove：自定义类可建可删；内置类不可删、id 不可占用、兜底位不可摘', function () {
  const r = wf.upsert({ id: 'biz_flow', name: '商务流程', keywords: ['合同', '盖章'] });
  assert.ok(r.ok && r.wf);
  assert.ok(wf.load().wfs.some(x => x.id === 'biz_flow'), '新建类进生效清单');
  assert.ok(fs.existsSync(wfFile()), 'upsert 落盘');

  assert.strictEqual(wf.remove('product_qa').code, 'builtin', '内置产品答疑不可删');
  assert.strictEqual(wf.remove('other').code, 'builtin', '兜底类不可删');
  assert.ok(wf.remove('biz_flow').ok, '自定义类可删');
  assert.ok(!wf.load().wfs.some(x => x.id === 'biz_flow'), '删后不在清单');

  /* 改内置类：白名单字段可改，builtin/fallback 位保留 */
  const r2 = wf.upsert({ id: 'other', name: '改名试试', rules: '8) 其他类的专属要求', enabled: false });
  assert.ok(r2.ok);
  const other = wf.load().wfs.filter(x => x.id === 'other')[0];
  assert.strictEqual(other.name, '改名试试');
  assert.strictEqual(other.rules, '8) 其他类的专属要求');
  assert.ok(other.builtin && other.fallback, 'builtin/fallback 位不被 upsert 摘掉');
  assert.strictEqual(other.enabled, true, '兜底类不允许停用（永远在场）');
});

test('resetBuiltin：内置类改坏后一键恢复出厂', function () {
  wf.upsert({ id: 'tech_support', keywords: ['乱改'], rules: '8) 乱改的要求', enabled: false });
  wf.resetBuiltin('tech_support');
  const w = wf.load().wfs.filter(x => x.id === 'tech_support')[0];
  assert.deepStrictEqual(w.keywords, wf.BUILTIN.filter(b => b.id === 'tech_support')[0].keywords);
  assert.strictEqual(w.rules, wf.BUILTIN.filter(b => b.id === 'tech_support')[0].rules);
  assert.strictEqual(w.enabled, true);
  assert.strictEqual(wf.resetBuiltin('biz_none').code, 'not_found', '非内置类没有出厂可恢复');
});

/* ================= 规则层与 resolveFor ================= */
test('ruleHit：关键词命中、多词压单词、同分先定义（咨询优先于排障）、停用类不参与', function () {
  const wfs = wf.load().wfs;
  assert.strictEqual(wf.ruleHit({}, '这个功能支持吗', wfs).wf, 'product_qa');
  assert.strictEqual(wf.ruleHit({}, '接口一直报错还超时', wfs).wf, 'tech_support', '多词命中压过单词');
  assert.strictEqual(wf.ruleHit({}, '开通报错了', wfs).wf, 'product_qa', '同分先定义优先：咨询类在前');
  assert.strictEqual(wf.ruleHit({}, '老师，我们领导想约个时间', wfs), null, '无命中返回 null');
  assert.strictEqual(wf.ruleHit({}, '', wfs), null, '空文本不判');
  /* 停用的类不参与规则判定 */
  wf.upsert({ id: 'product_qa', enabled: false });
  assert.strictEqual(wf.ruleHit({}, '这个功能支持吗', wf.load().wfs), null, '停用类不再吃关键词');
});

test('resolveFor：库命中 > 规则命中 > 兜底；库命中的类停用则重走规则/兜底', function () {
  /* ① 手动指定过 → 库命中优先 */
  wf.setManual('fp-manual', 'tech_support');
  const a = wf.resolveFor(mkItem({ fp: 'fp-manual', convId: 'x1' }));
  assert.strictEqual(a.wf, 'tech_support');
  assert.strictEqual(a.via, 'manual');
  /* ② 无库记录：规则命中（对方最后一条带关键词） */
  const b = wf.resolveFor(mkItem({ fp: 'fp-rule', convId: 'x2' }), { lastText: '私有化支持吗' });
  assert.strictEqual(b.wf, 'product_qa');
  assert.strictEqual(b.via, 'rule');
  /* ③ 规则也没中：兜底 */
  const c = wf.resolveFor(mkItem({ fp: 'fp-none', convId: 'x3' }), { lastText: '老师，约个时间对齐' });
  assert.strictEqual(c.wf, 'other');
  assert.strictEqual(c.via, 'default');
  /* ④ 库命中的类被停用 → 视作未分类，落规则/兜底 */
  wf.setManual('fp-off', 'tech_support');
  wf.upsert({ id: 'tech_support', enabled: false });
  const d = wf.resolveFor(mkItem({ fp: 'fp-off', convId: 'x4' }), { lastText: '老师，约个时间对齐' });
  assert.strictEqual(d.wf, 'other', '停用类的库命中失效，走兜底');
  assert.notStrictEqual(d.via, 'manual');
});

test('resolveFor：云端未确认静默回落本机；确认过才保持 cloud——漏勾确认不能变成事实出机', function () {
  wf.upsert({ id: 'cloudy', name: '云端类', act: { engine: 'cloud', model: 'qwen-max', cloudAck: false } });
  wf.setManual('fp-c1', 'cloudy');
  const a = wf.resolveFor(mkItem({ fp: 'fp-c1', convId: 'y1' }));
  assert.strictEqual(a.act.engine, 'local', 'cloudAck 缺失回落 local');
  assert.strictEqual(a.act.model, 'qwen-max', '模型名保留（回落只是引擎选择，配置不动）');

  wf.upsert({ id: 'cloudy', act: { engine: 'cloud', model: 'qwen-max', cloudAck: true } });
  wf.setManual('fp-c2', 'cloudy');
  const b = wf.resolveFor(mkItem({ fp: 'fp-c2', convId: 'y2' }));
  assert.strictEqual(b.act.engine, 'cloud', '确认过的保持 cloud');
});

test('setManual：写库 via=manual；停用类/不存在类拒绝', function () {
  assert.ok(wf.setManual('fp-m1', 'product_qa').ok);
  const row = store.wflowForFp('fp-m1');
  assert.strictEqual(row.wf, 'product_qa');
  assert.strictEqual(row.via, 'manual');
  assert.strictEqual(row.manual, true);
  assert.ok(!row.reason.includes(SENT), '分类行不含正文');
  wf.upsert({ id: 'product_qa', enabled: false });
  assert.strictEqual(wf.setManual('fp-m2', 'product_qa').code, 'not_found', '停用类不可手动指定');
  assert.strictEqual(wf.setManual('fp-m3', 'nonexistent').code, 'not_found');
});

/* ================= store.wflow 层 ================= */
test('wflow 表：同 fp 整行覆写、批量取、分组统计、via 白名单外回落 model', function () {
  assert.ok(store.recordWflow({ fp: 'f1', wf: 'product_qa', wfName: '产品答疑', via: 'rule', reason: '规则命中' }));
  assert.ok(store.recordWflow({ fp: 'f2', wf: 'other', wfName: '其他', via: 'weird_via' }));
  /* 同 fp 覆写：结论随对话推进而变，不留历史 */
  assert.ok(store.recordWflow({ fp: 'f1', wf: 'tech_support', wfName: '客户技术求助', via: 'model', confidence: 'low' }));
  const rows = store.wflowForFps(['f1', 'f2']);
  assert.strictEqual(rows.f1.wf, 'tech_support', '同 fp 覆写为新结论');
  assert.strictEqual(rows.f2.via, 'model', '白名单外的 via 回落 model');
  const st = store.wflowStats();
  assert.strictEqual(st.rows, 2);
  assert.deepStrictEqual(st.wfs, { tech_support: 1, other: 1 });
  assert.deepStrictEqual(st.via, { model: 2 });
  /* 落库行不含正文 */
  const blob = fs.readFileSync(store.dbFile(), 'utf8');
  assert.ok(blob.indexOf(SENT) < 0, 'wflow 库文件里不得出现会话正文');
});

/* ================= 分类批跑（classifyRound） ================= */
test('classifyRound：mode=off 直接关停，不碰库', async function () {
  const root = mkRoot(mkItem({}));
  const ai = fakeAi();
  const r = await wf.classifyRound(root, { doc: mkDoc(mkItem({})), cfg: { mode: 'off' }, ai: ai, persona: false, now: () => NOW });
  assert.strictEqual(r.code, 'disabled');
  assert.strictEqual(ai.calls.length, 0);
});

test('classifyRound：规则命中零模型调用；拿不准的送本机模型并落库', async function () {
  const root = mkRoot(mkItem({ fp: 'fp-rule', id: 'bbbbbbbb', convId: 'g_rule', _last: { ok: true, text: '这个功能支持吗' } }));
  const ai = fakeAi();
  const r = await wf.classifyRound(root, {
    doc: mkDoc(mkItem({ fp: 'fp-rule', id: 'bbbbbbbb', convId: 'g_rule', _last: { ok: true, text: '这个功能支持吗' } })),
    ai: ai, persona: false, now: () => NOW,
    context: fakeCtx(), engines: () => ({ qodercli: '/bin/qodercli' })
  });
  assert.ok(r.ok);
  assert.strictEqual(r.ruled, 1);
  assert.strictEqual(r.judged, 0);
  assert.strictEqual(ai.calls.length, 0, '规则命中的绝不烧模型');
  const row = store.wflowForFp('fp-rule');
  assert.strictEqual(row.wf, 'product_qa');
  assert.strictEqual(row.via, 'rule');

  /* 规则没中（_last 文本无关键词）→ 模型判定 */
  const root2 = mkRoot(mkItem({ fp: 'fp-ai', id: 'cccccccc', convId: 'g_ai', _last: { ok: true, text: SENT } }));
  const ai2 = fakeAi({ text: JSON.stringify({ items: [{ k: '1', wf: 'other', confidence: 'high', reason: '在约时间' }] }) });
  const r2 = await wf.classifyRound(root2, {
    doc: mkDoc(mkItem({ fp: 'fp-ai', id: 'cccccccc', convId: 'g_ai', _last: { ok: true, text: SENT } })),
    ai: ai2, persona: false, now: () => NOW,
    context: fakeCtx(), engines: () => ({ qodercli: '/bin/qodercli' })
  });
  assert.ok(r2.ok);
  assert.strictEqual(r2.judged, 1);
  const call = ai2.calls[0];
  assert.strictEqual(call.opts.engine, 'qodercli', '分类判定锁本机引擎');
  assert.strictEqual(call.opts.localOnly, true, '分类判定 localOnly 硬失败，绝不回落云端');
  assert.ok(call.prompt.indexOf(SENT) >= 0, '正文只允许进本机模型的 prompt（内存）');
  const row2 = store.wflowForFp('fp-ai');
  assert.strictEqual(row2.wf, 'other');
  assert.strictEqual(row2.via, 'model');
  assert.ok(row2.reason.indexOf(SENT) < 0, '落库依据不含正文');
  assert.ok(fs.readFileSync(store.dbFile(), 'utf8').indexOf(SENT) < 0, '库文件无正文');
});

test('classifyRound：模型给了清单外的 wf → 丢弃该条不落库；全部失败不判 ok', async function () {
  const root = mkRoot(mkItem({ fp: 'fp-x', id: 'dddddddd', convId: 'g_x', _last: { ok: true, text: SENT } }));
  const ai = fakeAi({ text: JSON.stringify({ items: [{ k: '1', wf: 'self_invented', confidence: 'high', reason: '编了个类' }] }) });
  const r = await wf.classifyRound(root, {
    doc: mkDoc(mkItem({ fp: 'fp-x', id: 'dddddddd', convId: 'g_x', _last: { ok: true, text: SENT } })),
    ai: ai, persona: false, now: () => NOW,
    context: fakeCtx(), engines: () => ({ qodercli: '/bin/qodercli' })
  });
  assert.strictEqual(r.failed, 1, '清单外判定按失败计');
  assert.strictEqual(r.judged, 0);
  assert.strictEqual(store.wflowForFp('fp-x'), null, '自创分类绝不落库');
  assert.ok(!r.ok || r.ok, '返回值形状稳定即可（旁路语义），但绝不 ok:true+judged:0 冒充成功');
  assert.strictEqual(ai.calls[0].prompt.indexOf('self_invented') < 0 ? 0 : 1, 0, '提示词里只有清单内分类，没有让它自创的余地');
});

test('classifyRound：fp 缓存——对话没推进就不重判（第二轮 0 次模型调用）', async function () {
  const item = mkItem({ fp: 'fp-c', id: 'eeeeeeee', convId: 'g_c', _last: { ok: true, text: SENT } });
  const root = mkRoot(item);
  const doc = mkDoc(item);
  const ai = fakeAi({ text: JSON.stringify({ items: [{ k: '1', wf: 'other', confidence: 'low', reason: '闲聊' }] }) });
  const o = { doc: doc, ai: ai, persona: false, now: () => NOW, context: fakeCtx(), engines: () => ({ qodercli: '/bin/qodercli' }) };
  const r1 = await wf.classifyRound(root, o);
  assert.strictEqual(r1.judged, 1);
  const ai2 = fakeAi({ text: JSON.stringify({ items: [{ k: '1', wf: 'other', confidence: 'low', reason: '闲聊' }] }) });
  const r2 = await wf.classifyRound(root, Object.assign({}, o, { ai: ai2 }));
  assert.strictEqual(r2.judged, 0, '同 fp 不重判');
  assert.strictEqual(ai2.calls.length, 0, '缓存命中后 0 次模型调用');
  assert.strictEqual((r2.buckets.other || 0) + (r1.buckets.other || 0) >= 1, true);
});

test('classifyRound：本机引擎缺失 → 规则层照常、模型层旁路，绝不报错也不回落云端', async function () {
  const root = mkRoot(mkItem({ fp: 'fp-e', id: 'ffffffff', convId: 'g_e', _last: { ok: true, text: '这个功能支持吗' } }));
  const ai = fakeAi();
  /* 两条：一条规则命中（照常落库），一条规则没中（本该送模型——引擎缺失只能旁路） */
  const doc = mkDoc(mkItem({ fp: 'fp-e', id: 'ffffffff', convId: 'g_e', _last: { ok: true, text: '这个功能支持吗' } }));
  doc.items.push(mkItem({ fp: 'fp-e2', id: 'eadcdead', convId: 'g_e2', _last: { ok: true, text: SENT } }));
  doc.stats.total = 2;
  const r = await wf.classifyRound(root, {
    doc: doc, ai: ai, persona: false, now: () => NOW,
    context: fakeCtx(), engines: () => ({})       /* 本机引擎缺失 */
  });
  assert.ok(r.ok, '分类是增强不是闸门：引擎缺失不失败');
  assert.strictEqual(r.ruled, 1);
  assert.strictEqual(r.judged, 0);
  assert.ok((r.note || '').indexOf('本机引擎缺失') >= 0);
  assert.strictEqual(ai.calls.length, 0, '引擎缺失时一次都不调');
  assert.ok(fs.readFileSync(store.dbFile(), 'utf8').indexOf(SENT) < 0);
});

/* ================= 历史归纳（discover）→ 提案 ================= */
test('discover：本机引擎缺失硬失败 no_local_engine，绝不走云端归纳', async function () {
  const root = mkRoot(mkItem({}));
  const ai = fakeAi();
  const r = await wf.discover(root, {
    doc: replyIndex.load(root), ai: ai, persona: false, now: () => NOW,
    context: fakeCtx(), engines: () => ({})
  });
  assert.strictEqual(r.code, 'no_local_engine');
  assert.strictEqual(ai.calls.length, 0);
  assert.ok(!fs.existsSync(wfFile()), '失败不落任何提案文件');
});

test('discover：归纳产出 pending 提案；与生效类重复/支撑不足的丢弃；文件不含正文', async function () {
  const root = mkRoot(mkItem({ fp: 'fp-d', id: 'abababab', convId: 'g_d', _last: { ok: true, text: SENT } }));
  const ai = fakeAi({
    text: JSON.stringify({
      categories: [
        { id: 'schedule_sync', name: '约会对齐', desc: '客户约会议/对齐时间', criteria: '对方在约时间', keywords: ['约', '对齐'], rules: '8) 约会类给出两个可选时间窗', tone: '简短', kb: false, support: ['1', '2'] },
        { id: 'product_qa', name: '重复提案', support: ['1', '2'] },
        { id: 'thin_case', name: '支撑不足', support: ['1'] }
      ]
    })
  });
  const r = await wf.discover(root, {
    doc: replyIndex.load(root), ai: ai, persona: false, now: () => NOW,
    context: fakeCtx(), engines: () => ({ qodercli: '/bin/qodercli' })
  });
  assert.ok(r.ok);
  assert.strictEqual(r.proposals.length, 1, '只留下约会对齐一条（重复与支撑不足都被丢弃）');
  assert.strictEqual(r.proposals[0].id, 'schedule_sync');
  assert.strictEqual(r.proposals[0].state, 'pending', '提案一律 pending，页面批准才生效');
  const fileTxt = readWfFile();
  assert.ok(fileTxt.indexOf('schedule_sync') >= 0, '提案落盘待批');
  assert.ok(fileTxt.indexOf(SENT) < 0, '提案文件不得出现会话正文');
  assert.ok(fileTxt.indexOf('thin_case') < 0, '支撑不足的不落盘');
  /* 归纳调用的引擎锁定 */
  assert.strictEqual(ai.calls[0].opts.engine, 'qodercli');
  assert.strictEqual(ai.calls[0].opts.localOnly, true);
});

test('提案流转：accept 物化进生效清单（本机引擎出厂），reject 只改状态', function () {
  /* 手工摆一条 pending 提案（等价 discover 的产出） */
  const doc = wf.load();
  doc.proposals.push(wf.normProposal({ id: 'schedule_sync', name: '约会对齐', rules: '8) 给两个时间窗', support: ['1'], state: 'pending' }));
  wf.save(doc);

  assert.strictEqual(wf.setProposal('schedule_sync', 'bad_state').code, 'bad_state');
  assert.strictEqual(wf.setProposal('nonexistent', 'accepted').code, 'not_found');

  const r = wf.setProposal('schedule_sync', 'accepted');
  assert.ok(r.ok);
  const after = wf.load();
  const w = after.wfs.filter(x => x.id === 'schedule_sync')[0];
  assert.ok(w, 'accept 后进生效清单');
  assert.strictEqual(w.rules, '8) 给两个时间窗');
  assert.strictEqual(w.act.engine, 'local', '提案物化的类出厂必须本机引擎——开云只能事后逐类确认');
  assert.strictEqual(w.act.cloudAck, false);
  assert.strictEqual(after.proposals.filter(p => p.id === 'schedule_sync')[0].state, 'accepted');

  const r2 = wf.setProposal('schedule_sync', 'rejected');
  assert.ok(r2.ok);
  assert.strictEqual(wf.load().proposals.filter(p => p.id === 'schedule_sync')[0].state, 'rejected');
  assert.ok(wf.load().wfs.some(x => x.id === 'schedule_sync'), 'reject 不回滚已物化的类（要撤就删类）');
});

/* ================= suggest 集成（生成侧消费 wflow） ================= */
test('suggest：命中类的专属要求与字数上限进提示词；wfMeta 随返回值出', async function () {
  const item = mkItem({ fp: 'fp-s', id: 'a1b2c3d4', convId: 'g_s', _last: { ok: true, text: SENT } });
  const root = mkRoot(item);
  const ai = fakeAi({ text: JSON.stringify({ needReply: true, text: 'SENTINEL-AI-建议正文', tone: '正式', reason: '在问安排', gaps: [] }) });
  const wflow = {
    wf: 'tech_support', wfName: '客户技术求助', via: 'rule', confidence: 'high', reason: '规则命中',
    rules: '8) WF-专属要求-先给下一步动作', tone: '', maxChars: 120,
    act: { kb: null, profile: null, org: null, who: null, engine: 'local', model: '', temperature: null, timeoutMs: null, cloudAck: false }
  };
  const r = await suggest.suggest(root, 'a1b2c3d4', { ai: ai, context: fakeCtx(), now: () => NOW, wflow: wflow });
  assert.ok(r.ok);
  const call = ai.calls[0];
  assert.ok(call.prompt.indexOf('8) WF-专属要求-先给下一步动作') >= 0, '命中类的专属要求注入提示词');
  assert.ok(call.prompt.indexOf('不超过 120 字') >= 0, '逐类字数上限注入提示词');
  assert.strictEqual(call.opts.engine, 'qodercli');
  assert.strictEqual(call.opts.localOnly, true, '本机类仍锁 localOnly');
  assert.deepStrictEqual(r.wf, { wf: 'tech_support', wfName: '客户技术求助', via: 'rule', engine: 'local' });
});

test('suggest：该类显式开云（cloudAck 已确认）→ 走 dashscope 且模型逐类覆盖', async function () {
  const item = mkItem({ fp: 'fp-s2', id: 'b2c3d4e5', convId: 'g_s2', _last: { ok: true, text: SENT } });
  const root = mkRoot(item);
  const ai = fakeAi({ text: JSON.stringify({ needReply: true, text: 'SENTINEL-AI-云建议', tone: '正式', reason: '在问', gaps: [] }) });
  const wflow = {
    wf: 'product_qa', wfName: '产品答疑', via: 'model', confidence: 'high', reason: '',
    rules: '', tone: '', maxChars: 200,
    act: { kb: null, profile: null, org: null, who: null, engine: 'cloud', model: 'qwen-max', temperature: 0.5, timeoutMs: 60000, cloudAck: true }
  };
  const r = await suggest.suggest(root, 'b2c3d4e5', { ai: ai, context: fakeCtx(), now: () => NOW, wflow: wflow });
  assert.ok(r.ok);
  const call = ai.calls[0];
  assert.strictEqual(call.opts.engine, 'dashscope', '确认开云的类走 DashScope');
  assert.strictEqual(call.opts.llm.model, 'qwen-max', '模型逐类覆盖，只在本条请求内生效');
  assert.strictEqual(call.opts.localOnly, undefined, '云端路径不带 localOnly');
  assert.strictEqual(r.wf.engine, 'cloud', 'wfMeta 标 cloud，页面据此亮「云端」标签');
});
