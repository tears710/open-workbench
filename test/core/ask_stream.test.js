'use strict';
/* 问答流式通道（POST /ask/stream）契约测试：
 * 首帧必须早于慢环节（判型 / 知识库 / 引擎），过程逐帧可见，done 帧与 /ask/chat 同形。
 * AI 与判型都用桩，不起 QoderCLI、不出机；快照用临时目录夹具。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/* 判型离线（走 fallback，不真出机）；上限压到 50ms 好让「判型超时」这条路径可测。
 * 两个变量都必须在 require 之前设：CLASSIFY_CAP_MS 在模块加载时取值。 */
process.env.OW_ASK_CLASSIFY = 'off';
process.env.OW_ASK_CLASSIFY_CAP = '50';

const ask = require('../../scripts/lib/ask');
const ai = require('../../scripts/lib/ai');
const classify = require('../../scripts/lib/ask/classify');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-askstream-'));
  fs.mkdirSync(path.join(root, 'data'));
  fs.writeFileSync(path.join(root, 'data', 'relations.json'), JSON.stringify({
    rows: [
      { id: 'r1', name: '张三', roles: ['PDSA'], domain: '云网络（SLB&带宽）', kind: '阿里内部', met: '已对接' },
      { id: 'r2', name: '李四', roles: ['技术支持'], domain: '可观测', kind: '阿里内部', met: '未对接' }
    ]
  }));
  fs.writeFileSync(path.join(root, 'data', 'ontology_effective.json'), JSON.stringify({
    objects: [{ id: 'p1', type: 'person', name: '张三', fullName: '张三' }], links: []
  }));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
/* 收事件：kind 序列 + 每类最后一帧 */
function recorder() {
  const kinds = [];
  const frames = [];
  return {
    kinds, frames,
    emit: (kind, data) => { kinds.push(kind); frames.push({ kind, data }); },
    of: kind => frames.filter(f => f.kind === kind),
    last: kind => frames.filter(f => f.kind === kind).slice(-1)[0] || null
  };
}
function stubAi(text, extra) {
  const orig = ai.stream;
  const seen = [];
  ai.stream = async (prompt, opts, onEvent) => {
    seen.push({ prompt, opts });
    if (typeof onEvent === 'function') {
      onEvent({ kind: 'init', model: 'Auto', version: '9.9.9', tools: [] });
      onEvent({ kind: 'thinking', text: '先想清楚要引哪几条素材', id: 'm1', idx: 0 });
      onEvent({ kind: 'text', text: text, id: 'm1', idx: 1 });
    }
    return Object.assign({ ok: true, text: text, engine: 'qodercli', model: 'QoderCLI', ms: 7, thinkingChars: 11 }, extra || {});
  };
  return { restore: () => { ai.stream = orig; }, seen };
}
function noContext(t) {
  const prev = process.env.OW_CONTEXT;
  process.env.OW_CONTEXT = 'off';
  t.after(() => { if (prev === undefined) delete process.env.OW_CONTEXT; else process.env.OW_CONTEXT = prev; });
}

/* ---------------- ai.mapStreamEvent：NDJSON 帧归一 ---------------- */
test('mapStreamEvent：init / thinking / text / tool_use / result 归一，hook 噪声丢弃', () => {
  assert.deepEqual(ai.mapStreamEvent(null), []);
  assert.deepEqual(ai.mapStreamEvent({ type: 'system', subtype: 'hook_started', hook_name: 'x' }), [], 'SessionStart 钩子帧不呈现');
  assert.deepEqual(ai.mapStreamEvent({ type: 'system', subtype: 'artifacts_update', artifacts: [] }), []);
  assert.deepEqual(ai.mapStreamEvent({ type: 'system', subtype: 'init', model: 'Auto', qodercli_version: '1.1.67', tools: [], session_id: 's1' }),
    [{ kind: 'init', model: 'Auto', version: '1.1.67', tools: [], session: 's1' }]);

  const asst = ai.mapStreamEvent({
    type: 'assistant',
    message: {
      id: 'm1', stop_reason: null,
      content: [
        { type: 'thinking', thinking: '想一想' },
        { type: 'text', text: '答案是 A [1]' },
        { type: 'tool_use', name: 'Skill', input: { skill: 'x' } },
        { type: 'image', source: {} }
      ]
    }
  });
  assert.deepEqual(asst.map(e => e.kind), ['thinking', 'text', 'tool'], '未知块类型（image）不进事件流');
  assert.equal(asst[0].text, '想一想');
  assert.equal(asst[1].text, '答案是 A [1]');
  assert.equal(asst[2].name, 'Skill');
  assert.deepEqual(asst[2].input, { skill: 'x' });
  assert.equal(asst[0].id, 'm1', '带消息 id 供去重');

  assert.deepEqual(ai.mapStreamEvent({ type: 'result', subtype: 'success', is_error: false, result: '正文', duration_ms: 1200, duration_api_ms: 900, num_turns: 1 }),
    [{ kind: 'result', ok: true, text: '正文', subtype: 'success', ms: 1200, apiMs: 900, turns: 1 }]);
  assert.equal(ai.mapStreamEvent({ type: 'result', is_error: true, result: '' })[0].ok, false, 'is_error 视为失败');
});

/* ---------------- chatStream：帧序与收口对象 ---------------- */
test('chatStream：首帧是 start，引用先于引擎，done 与 /ask/chat 同形', async (t) => {
  const root = fixture(t);
  noContext(t);
  const stub = stubAi('找张三 [1]，云网络方向。');
  const rec = recorder();
  try {
    const r = await ask.chatStream(root, { q: '云网络方向可以找谁协作', scopes: ['relations', 'ontology'] }, {}, { emit: rec.emit });
    assert.equal(r.code, 200);
    assert.equal(rec.kinds[0], 'start', '首帧必须是 start（页面立刻有反馈）');
    const firstCite = rec.kinds.indexOf('citations');
    assert.ok(firstCite > 0 && firstCite < rec.kinds.indexOf('engine'), '引用帧早于引擎帧');
    assert.equal(rec.of('citations')[0].data.preview, true, '本机检索先出预览帧');
    assert.equal(rec.last('citations').data.preview, false, '正式检索覆盖预览');
    assert.ok(rec.of('stage').some(f => f.data.stage === 'classify'), '判型阶段可见');
    assert.ok(rec.of('stage').some(f => f.data.stage === 'retrieve'), '检索阶段可见');
    assert.ok(rec.of('stage').some(f => f.data.stage === 'engine' && f.data.state === 'done'), '引擎阶段收口');
    assert.equal(rec.last('thinking').data.chars, 11, '思考过程逐帧外送');
    assert.equal(rec.last('text').data.text, '找张三 [1]，云网络方向。');
    assert.equal(rec.kinds[rec.kinds.length - 1], 'done', 'done 是最后一帧');

    const d = rec.last('done').data;
    assert.deepEqual(Object.keys(d).filter(k => ['answer', 'citations', 'scopeStats', 'fallback', 'engine', 'model', 'aiMs', 'ms'].includes(k)).sort(),
      ['aiMs', 'answer', 'citations', 'engine', 'fallback', 'model', 'ms', 'scopeStats'], 'done 带齐 /ask/chat 的字段');
    assert.equal(d.answer, r.obj.answer);
    assert.equal(d.fallback, false);
    assert.equal(d.engine, 'qodercli');
    assert.equal(d.thinkingChars, 11);

    /* 隐私红线：流式通道同样只走本机引擎，且带上个人上下文 */
    assert.equal(stub.seen[0].opts.localOnly, true);
    assert.match(stub.seen[0].prompt, /\[1\] 【协作关系】张三/, '素材带编号与范围');
  } finally { stub.restore(); }
});

test('chatStream：个人上下文帧只报层名与字数，不回正文', async (t) => {
  const root = fixture(t);
  const stub = stubAi('答');
  const rec = recorder();
  const prev = process.env.OW_CONTEXT;
  delete process.env.OW_CONTEXT;
  try {
    await ask.chatStream(root, { q: '云网络方向可以找谁协作', scopes: ['relations'] }, {}, { emit: rec.emit });
    const c = rec.last('context');
    assert.ok(c, '有 context 帧');
    assert.equal(typeof c.data.chars, 'number');
    assert.ok(Array.isArray(c.data.layers));
    for (const l of c.data.layers) {
      assert.ok(typeof l.title === 'string' && l.title.length <= 80, '层名有长度上限');
      assert.ok(!l.body && !l.text && !l.excerpt, '不带正文');
    }
  } finally {
    stub.restore();
    if (prev === undefined) delete process.env.OW_CONTEXT; else process.env.OW_CONTEXT = prev;
  }
});

test('contextView：解析注入文本的分块头，记忆条目取描述行做标题、正文不外露', () => {
  const text = '【个人上下文 · 可信本地资料（人设 / Qoder 记忆）】声明\n\n'
    + '── 人设 · identity.md ──\n职责正文……\n\n'
    + '── Qoder 记忆 · user/m1.md ──\nsa-arch-slug：Open Workbench 架构现状与护栏\n记忆正文摘录（不可外露）……\n';
  const v = ask.contextView(text);
  assert.equal(v.chars, text.length);
  assert.deepEqual(v.layers.map(l => l.layer), ['persona', 'memory']);
  assert.equal(v.layers[0].title, '人设 · identity.md');
  /* persona.js 的记忆块头下一行是「条目名：一句话描述」——描述比 slug 可读，拿它当标题 */
  assert.equal(v.layers[1].title, 'Open Workbench 架构现状与护栏');
  assert.equal(v.layers[1].name, 'sa-arch-slug');
  assert.equal(v.layers[1].detail, 'user/m1.md');
  assert.ok(!JSON.stringify(v).includes('记忆正文摘录'), '正文不外露');
  assert.deepEqual(ask.contextView('').layers, []);
  assert.equal(ask.contextView('   ').chars, 0);
});

test('chatStream：判型超上限即按未分类继续，不挡答案', async (t) => {
  const root = fixture(t);
  noContext(t);
  const stub = stubAi('答');
  const rec = recorder();
  const orig = classify.classify;
  classify.classify = () => new Promise(resolve => setTimeout(() => resolve({
    type: 'person', label: '找人协作', by: 'decision', confidence: 0.9, primary: ['relations'], secondary: [], kb: false, answerGuide: ''
  }), 400));
  try {
    const r = await ask.chatStream(root, { q: '云网络方向可以找谁协作', scopes: ['relations'] }, {}, { emit: rec.emit });
    const ty = rec.last('type');
    assert.equal(ty.data.capped, true, '超上限标记 capped');
    assert.equal(ty.data.badge, null, '未判出就不给徽章');
    assert.ok(rec.of('stage').some(f => f.data.stage === 'classify' && f.data.state === 'capped'), '判型阶段标 capped');
    assert.equal(r.obj.typeCapped, true, 'done 里也带上，页面可解释为什么没有徽章');
    assert.equal(r.obj.answer, '答', '判型超时不影响回答');
  } finally { classify.classify = orig; stub.restore(); }
});

test('chatStream：引擎不可用退化为引用列表，与 /ask/chat 同口径', async (t) => {
  const root = fixture(t);
  noContext(t);
  const orig = ai.stream;
  ai.stream = async () => ({ ok: false, code: 'no_local_engine', note: '未找到 QoderCLI' });
  const rec = recorder();
  try {
    const r = await ask.chatStream(root, { q: '云网络方向可以找谁协作', scopes: ['relations'] }, {}, { emit: rec.emit });
    assert.equal(r.obj.fallback, true);
    assert.equal(r.obj.engine, null);
    assert.match(r.obj.answer, /本地 AI 引擎未就绪/);
    assert.match(r.obj.answer, /张三/);
    assert.ok(rec.of('stage').some(f => f.data.stage === 'engine' && f.data.state === 'fail'), '引擎阶段标 fail');
    assert.equal(rec.last('done').data.fallback, true);
  } finally { ai.stream = orig; }
});

test('chatStream：零命中短路仍发 done；空问题只发 error 帧', async (t) => {
  const root = fixture(t);
  noContext(t);
  const stub = stubAi('不该被调用');
  const rec = recorder();
  try {
    const r = await ask.chatStream(root, { q: '完全不存在的关键词甲乙丙丁', scopes: ['relations'] }, {}, { emit: rec.emit });
    assert.match(r.obj.answer, /没有检索到/);
    assert.equal(stub.seen.length, 0, '零命中不调引擎');
    assert.equal(rec.last('done').data.fallback, false);

    const rec2 = recorder();
    const bad = await ask.chatStream(root, { q: '   ', scopes: ['relations'] }, {}, { emit: rec2.emit });
    assert.equal(bad.code, 400);
    assert.deepEqual(rec2.kinds, ['error'], '参数不合法只发 error 帧');
    assert.match(rec2.last('error').data.note, /问题不能为空/);
  } finally { stub.restore(); }
});

test('chatStream：中止信号透传给引擎（页面断开即杀子进程）', async (t) => {
  const root = fixture(t);
  noContext(t);
  const orig = ai.stream;
  let got = null;
  ai.stream = async (prompt, opts) => {
    got = opts;
    return { ok: false, aborted: true, note: '已中断', text: '', ms: 1 };
  };
  const ac = new AbortController();
  const rec = recorder();
  try {
    const r = await ask.chatStream(root, { q: '云网络找谁', scopes: ['relations'] }, {}, { emit: rec.emit, signal: ac.signal });
    assert.equal(got.signal, ac.signal, 'signal 必须透到 ai.stream');
    assert.equal(got.localOnly, true);
    assert.equal(r.obj.fallback, true, '中断按引擎失败退化，不抛错');
    assert.ok(rec.of('stage').some(f => f.data.stage === 'engine' && f.data.state === 'abort'), '引擎阶段标 abort');
  } finally { ai.stream = orig; }
});

/* ---------------- SSE 出口：帧格式 / 收尾 / 断开守卫 ---------------- */
function fakeRes() {
  const out = [];
  const handlers = {};
  const res = {
    code: 0, headers: null, ended: false,
    writeHead: (code, h) => { res.code = code; res.headers = h; },
    write: (s) => { if (res.ended) throw new Error('已 end 还在写'); out.push(String(s)); return true; },
    end: () => { res.ended = true; },
    on: (ev, fn) => { (handlers[ev] || (handlers[ev] = [])).push(fn); },
    removeListener: (ev, fn) => { handlers[ev] = (handlers[ev] || []).filter(f => f !== fn); }
  };
  return { res, out, fire: ev => (handlers[ev] || []).slice().forEach(f => f()) };
}
function parseFrames(out) {
  const frames = [];
  for (const chunk of out) {
    for (const block of chunk.split('\n\n')) {
      if (!block.trim()) continue;
      let kind = '', data = '';
      for (const line of block.split('\n')) {
        if (line.indexOf('event:') === 0) kind = line.slice(6).trim();
        else if (line.indexOf('data:') === 0) data += line.slice(5).replace(/^ /, '');
      }
      if (data) frames.push({ kind, data: JSON.parse(data) });
    }
  }
  return frames;
}

test('stream：SSE 头与帧格式、收尾 end、断开后不再写且中止引擎', async (t) => {
  const root = fixture(t);
  noContext(t);
  const svc = ask.create({ root });
  const { res, out, fire } = fakeRes();
  const orig = ai.stream;
  let entered = null, release = null, captured = null;
  const gateIn = new Promise(r => { entered = r; });
  const gate = new Promise(r => { release = r; });
  ai.stream = async (prompt, opts) => { captured = opts; entered(); await gate; return { ok: true, text: '半截答案', engine: 'qodercli', model: 'QoderCLI', ms: 3 }; };
  try {
    const p = svc.stream({}, res, { body: { q: '云网络方向可以找谁协作', scopes: ['relations'] }, redact: s => s, headers: { 'Access-Control-Allow-Origin': '*' } });
    await gateIn;
    assert.match(res.headers['Content-Type'], /text\/event-stream/, 'SSE 内容类型');
    assert.equal(res.headers['Cache-Control'], 'no-store');
    const mid = parseFrames(out);
    assert.ok(mid.some(f => f.kind === 'start'), '断开前已推出 start 帧');
    assert.ok(mid.some(f => f.kind === 'citations'), '断开前引用已到手');
    assert.ok(!mid.some(f => f.kind === 'done'), '引擎未返回就没有 done');

    fire('close');            /* 客户端断开：桥侧 abort，SSE 停写 */
    release();
    assert.equal(await p, true, 'stream 接管了这条请求');
    assert.equal(captured.signal.aborted, true, '断开即中止引擎（连带杀 QoderCLI 子进程）');
    assert.equal(res.ended, true, '响应必须收尾，不能挂着');
    assert.ok(!parseFrames(out).some(f => f.kind === 'done'), '断开后不再写帧');
  } finally { ai.stream = orig; }
});

test('stream：空问题走 error 帧并收尾，不抛到桥', async (t) => {
  const svc = ask.create({ root: fixture(t) });
  const { res, out, fire } = fakeRes();
  assert.equal(await svc.stream({}, res, { body: { q: '' }, redact: s => s, headers: {} }), true);
  const frames = parseFrames(out);
  assert.deepEqual(frames.map(f => f.kind), ['error']);
  assert.match(frames[0].data.note, /问题不能为空/);
  assert.equal(res.ended, true);
  fire('close'); /* 收尾后再触发 close 不应抛错 */
});

/* ---------------- 前端契约 ---------------- */
test('前端契约：流式通道、过程轨、思考/上下文折叠、停止键', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'components', 'ask.js'), 'utf8');
  assert.match(src, /postStream\('\/ask\/stream'/, '走流式通道');
  assert.match(src, /text\/event-stream/, '按 SSE 解析');
  assert.match(src, /getReader\(\)/, '用 ReadableStream 读帧');
  assert.match(src, /kind === 'thinking'/, '思考帧有渲染路径');
  assert.match(src, /kind === 'context'/, '上下文帧有渲染路径');
  assert.match(src, /data-think-tog/, '思考过程可折叠');
  assert.match(src, /data-ctx-tog/, '个人上下文可展开列条目');
  assert.match(src, /cancelLive/, '可中止');
  assert.match(src, /liveCtl\.abort\(\)|ST\.liveCtl\.abort\(\)/, '中止真的断连接');
  assert.match(src, /function renderLive\(\)/, '活体气泡单点重绘');
  assert.match(src, /setTimeout\(function \(\) \{ ST\.liveTimer = 0; renderLive\(\); \}, 60\)/, '节流用定时器而非 rAF（后台页 rAF 会停）');
  assert.match(src, /m\.streaming/, '流式态与非流式态分开渲染');
  assert.ok(src.indexOf('/ask/chat') > 0, '保留一次性通道作为老桥回落');

  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'css', 'ask.css'), 'utf8');
  assert.match(css, /\.ask-rail/);
  assert.match(css, /\.ask-rr\.done/);
  assert.match(css, /\.ask-think-b\.clamp/);
  assert.match(css, /\.ask-send\.stop/);
  assert.ok(!/\.ask-think-b[^{]*\{[^}]*overflow:\s*(auto|scroll)/.test(css), '思考块不开内层滚动窗');
});

test('桥契约：POST /ask/stream 在 JSON 解析后、askSvc.handle 之前分流', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'bridge.js'), 'utf8');
  const at = src.indexOf("url === '/ask/stream'");
  assert.ok(at > 0, '桥挂了流式路由');
  assert.match(src.slice(at, at + 200), /askSvc\.stream\(req, res/, '交 ask 服务自己写帧');
  assert.ok(at > src.indexOf("req.headers['x-open-workbench'] !== '1'"), '仍在自定义头校验之后（不放开跨站）');
});
