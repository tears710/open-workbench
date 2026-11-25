'use strict';
/* 工作台问答：范围检索（七类快照 → 打分 → 编号引用）与本机 AI 归纳的契约测试。
 * 快照用临时目录夹具，不读真实 data/；AI 以内存桩替换，不启 QoderCLI。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ask = require('../scripts/lib/ask');
const retrieval = require('../scripts/lib/ask/retrieval');
const ai = require('../scripts/lib/ai');

/* 判型层离线护栏：chat 会先跑 classify（规则+百炼决策）。开发者本机 bl/key/空间齐备时，
 * 未命中的问句会真出机判型——测试必须确定性离线，统一关闸走 fallback。
 * 判型自身的单测在 ask_classify.test.js（用 run 桩，不受此闸影响）。 */
process.env.OW_ASK_CLASSIFY = 'off';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-ask-'));
  const data = path.join(root, 'data');
  fs.mkdirSync(data);
  const w = (rel, body) => fs.writeFileSync(path.join(root, rel), body);
  w('data/relations.json', JSON.stringify({
    rows: [
      { id: 'r1', name: '张三', roles: ['PDSA'], domain: '云网络（SLB&带宽）', nick: '新洲', kind: '阿里内部', met: '已对接' },
      { id: 'r2', name: '李四', roles: ['技术支持'], domain: '可观测', kind: '阿里内部', met: '未对接' }
    ]
  }));
  w('data/ontology_effective.json', JSON.stringify({
    objects: [{ id: 'p1', type: 'person', name: '张三', fullName: '张三', krVerdicts: { 推进中: 7, 风险: 1 } }],
    links: []
  }));
  w('data/cust_profiles.js', 'window.__CUST_POOL__=' + JSON.stringify([
    { name: '甲客户有限公司', ecid: 'E1', gc: 'KA', biz: '制造', area: '山东', lmGaap: 12345 }
  ]) + ';\nwindow.__CUST_PROFILES__={"甲客户":{ecid:"E1",value:{layerLabel:"TKA"}}};');
  w('data/ppl.js', 'window.__PPL__={"rows":[{"projectName":"甲客户-模型调用","customerName":"甲客户","projectStageNameCn":"POC","projectPrice":30000}]};');
  w('data/okr.json', JSON.stringify({
    period: { name: 'FY27', duration: '2026.04-2027.03' },
    objectives: [{
      id: 'o1', idx: 'O1', displayTitle: '云收入增长', progress: 40, krCount: 1,
      keyResults: [{ id: 'k1', idx: 'KR1', title: '东部云收入达标', weight: 30, target: 100, unit: '万', progress: 20 }]
    }]
  }));
  w('data/cases.js', 'window.__CASES__={"cases":[{"title":"制造行业 Agent 方案","type":"方案","cust":"甲客户","desc":"质检场景"}]};');
  w('data/leads.js', 'window.__LEADS__={"rows":[{"name":"乙科技","city":"济南","province":"山东","score":88,"signal":"完成 A 轮融资","round":"A 轮"}]};');
  w('data/worklog.js', 'window.__WORKLOG__={"rows":[{"recordId":"w1","title":"甲客户 POC 验收","date":"2026-10-20","customer":"甲客户","category":"交付"}]};');
  w('data/aitable_daily.js', 'window.__AITABLE_DAILY__={"date":"2026-10-20","kpi":{"total":12.5},"conclusions":[{"no":1,"text":"重点客户推进顺利"}]};');
  w('data/crs_reports.js', 'window.__CRS_REPORTS__={"plans":[{"demandPlanId":"c1","customerName":"甲客户","demandName":"模型扩容","model":"qwen-max","rpm":600,"tpm":120000,"concurrency":20,"approvalStatusDesc":"已通过"}]};');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
function titles(r) { return r.citations.map(c => c.title); }
function byScope(r, scope) { return r.citations.filter(c => c.scope === scope); }

test('normalizeScopes：未知值丢弃、去重保序、全空回落七类', () => {
  assert.deepEqual(retrieval.normalizeScopes(['okr', 'relations', 'okr', 'nope']), ['okr', 'relations']);
  assert.deepEqual(retrieval.normalizeScopes([]).sort(), retrieval.SCOPES.map(s => s.id).sort());
  assert.deepEqual(retrieval.normalizeScopes(['nope']).sort(), retrieval.SCOPES.map(s => s.id).sort());
  assert.equal(retrieval.meta().length, 7);
  assert.equal(retrieval.meta().filter(s => s.network).map(s => s.id).join(','), 'kb', '只有知识库范围会出本机');
});

test('retrievalQuery：追问合并上一条问题，独立问句不合并', () => {
  assert.equal(retrieval.retrieveQuery('那它呢', '甲客户有哪些商机'), '甲客户有哪些商机 那它呢');
  assert.equal(retrieval.retrieveQuery('他负责什么', '云网络找谁'), '云网络找谁 他负责什么');
  assert.equal(retrieval.retrieveQuery('山东有哪些客户', '甲客户有哪些商机'), '山东有哪些客户');
});

test('retrieve：七类快照各自可检索，引用带范围/标题/落地页', async (t) => {
  const root = fixture(t);
  const cases = [
    { q: '云网络方向可以找谁协作', scope: 'relations', want: '张三', href: 'dingtalk.html#rel' },
    { q: 'KR 风险', scope: 'ontology', want: '张三', href: 'ontology.html' },
    { q: '山东有哪些客户', scope: 'customers', want: '甲客户有限公司', href: 'lifecycle.html#grow:board' },
    { q: '甲客户 模型调用 商机', scope: 'customers', want: '甲客户-模型调用', href: 'lifecycle.html' },
    { q: 'OKR 目标', scope: 'okr', want: 'O1 云收入增长', href: 'okr.html' },
    { q: '制造行业方案', scope: 'cases', want: '制造行业 Agent 方案', href: 'cases.html' },
    { q: '山东融资线索', scope: 'cases', want: '乙科技', href: 'leads.html' },
    { q: 'POC 验收', scope: 'work', want: '甲客户 POC 验收', href: 'workflow.html' },
    { q: '资源报备 并发', scope: 'work', want: '甲客户 · 模型扩容', href: 'lifecycle.html' }
  ];
  for (const c of cases) {
    const r = await retrieval.retrieve(root, c.q, [c.scope], { history: [] });
    assert.ok(titles(r).includes(c.want), c.scope + ' / ' + c.q + ' 未命中 ' + c.want + '：' + titles(r).join(' | '));
    const hit = r.citations.filter(x => x.title === c.want)[0];
    assert.equal(hit.href, c.href, c.want + ' 落地页');
    assert.ok(hit.n >= 1 && hit.snippet.length > 0, '引用编号与片段');
    assert.equal(r.scopeStats.filter(s => s.scope === c.scope && s.matched > 0).length, 1, '范围统计');
  }
  const multi = await retrieval.retrieve(root, '云网络 张三', ['relations', 'ontology'], { history: [] });
  const ns = multi.citations.map(c => c.n);
  assert.deepEqual(ns, ns.map((_, i) => i + 1), '引用编号连续');
  assert.ok(byScope(multi, 'relations').length && byScope(multi, 'ontology').length, '多范围同时返回');
});

test('retrieve：无快照给 0 命中且标注原因，不抛错', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-ask-empty-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const r = await retrieval.retrieve(root, '随便问问', ['relations', 'okr'], { history: [] });
  assert.equal(r.citations.length, 0);
  assert.deepEqual(r.scopeStats.map(s => s.note), ['暂无数据快照', '暂无数据快照']);
});

test('chat：空问题 400；无命中直接给范围提示且不调 AI', async (t) => {
  const root = fixture(t);
  const bad = await ask.chat(root, { q: '   ', scopes: ['relations'] });
  assert.equal(bad.code, 400);
  assert.equal(bad.obj.ok, false);

  const orig = ai.ask;
  let calls = 0;
  ai.ask = async () => { calls += 1; return { ok: true, text: 'x' }; };
  try {
    const r = await ask.chat(root, { q: '完全不存在的关键词甲乙丙丁', scopes: ['relations'] });
    assert.equal(r.code, 200);
    assert.equal(r.obj.fallback, false);
    assert.match(r.obj.answer, /没有检索到/);
    assert.equal(calls, 0, '无检索结果不应调用 AI');
  } finally { ai.ask = orig; }
});

test('chat：本机 AI 归纳返回 answer/engine/耗时，提示词拿到编号素材', async (t) => {
  const root = fixture(t);
  const origAsk = ai.ask;
  const prev = process.env.OW_CONTEXT;
  process.env.OW_CONTEXT = 'off';
  let seen = null;
  ai.ask = async (prompt, opts) => {
    seen = { prompt, opts };
    return { ok: true, text: '找张三 [1]，他负责云网络 [2]。', engine: 'qodercli', model: 'QoderCLI', ms: 12 };
  };
  try {
    const r = (await ask.chat(root, { q: '云网络方向可以找谁协作', scopes: ['relations'], history: [] })).obj;
    assert.equal(r.ok, true);
    assert.equal(r.fallback, false);
    assert.equal(r.engine, 'qodercli');
    assert.match(r.answer, /\[1\]/);
    assert.ok(r.citations.length >= 1);
    assert.equal(seen.opts.localOnly, true, '问答强制本机引擎');
    assert.match(seen.prompt, /\[1\] 【协作关系】张三/, '素材带编号与范围');
    assert.match(seen.prompt, /云网络方向可以找谁协作/, '问题进入提示词');
  } finally {
    ai.ask = origAsk;
    if (prev === undefined) delete process.env.OW_CONTEXT; else process.env.OW_CONTEXT = prev;
  }
});

test('chat：AI 不可用时退化为引用列表，不回落云端', async (t) => {
  const root = fixture(t);
  const origAsk = ai.ask;
  const prev = process.env.OW_CONTEXT;
  process.env.OW_CONTEXT = 'off';
  ai.ask = async () => ({ ok: false, code: 'no_local_engine', note: '未找到 QoderCLI' });
  try {
    const r = (await ask.chat(root, { q: '云网络方向可以找谁协作', scopes: ['relations'], history: [] })).obj;
    assert.equal(r.ok, true);
    assert.equal(r.fallback, true);
    assert.equal(r.engine, null);
    assert.match(r.answer, /本地 AI 引擎未就绪/);
    assert.match(r.answer, /张三/);
    assert.match(r.aiNote, /QoderCLI/);
  } finally {
    ai.ask = origAsk;
    if (prev === undefined) delete process.env.OW_CONTEXT; else process.env.OW_CONTEXT = prev;
  }
});

/* ---------------- 附件：落盘 / 读取 / 挑选 / 上传 ---------------- */
/* 附件目录挂在 OW_HOME 下，测试必须换到临时 home，绝不能碰真实 ~/.open-workbench */
function withHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-ask-home-'));
  const prev = process.env.OW_HOME;
  process.env.OW_HOME = home;
  t.after(() => {
    if (prev === undefined) delete process.env.OW_HOME; else process.env.OW_HOME = prev;
    fs.rmSync(home, { recursive: true, force: true });
  });
  return home;
}

test('saveAttachment：白名单 / 大小上限 / 文件名规范化 / 0600 落盘', (t) => {
  withHome(t);
  const ok = ask.saveAttachment(Buffer.from('hello'), '../../客户 报告.txt', 'text/plain');
  assert.match(ok.id, /^[a-f0-9]{24}$/);
  assert.equal(ok.name, '客户 报告.txt', '路径段必须被剥掉');
  assert.equal(ok.kind, 'file');
  assert.equal(ok.size, 5);
  const hit = ask.readAttachment(ok.id);
  assert.ok(hit && fs.existsSync(hit.file));
  assert.equal(path.dirname(hit.file), ask.attachDir(), '文件只落在附件目录');
  assert.equal(fs.readFileSync(hit.file, 'utf8'), 'hello');
  assert.equal(fs.statSync(hit.file).mode & 0o777, 0o600);
  assert.equal(ask.readAttachment('../../etc/passwd'), null, '非 24 位 hex 直接拒');
  assert.equal(ask.readAttachment('a'.repeat(24)), null, '不存在的 id');
  assert.throws(() => ask.saveAttachment(Buffer.from('x'), 'evil.exe'), /不支持的文件类型/);
  assert.throws(() => ask.saveAttachment(Buffer.alloc(0), 'a.txt'), /附件为空/);
  assert.throws(() => ask.saveAttachment(Buffer.alloc(ask.MAX_ATTACH_BYTES + 1), 'big.txt'), /20MB/);
  const img = ask.saveAttachment(Buffer.from('png'), 'shot.PNG');
  assert.equal(img.kind, 'image');
  assert.equal(img.mime, 'image/png');
});

test('pickAttachments：去重保序 / 超量 / 失效 / 总大小；prune 清过期', (t) => {
  withHome(t);
  const a = ask.saveAttachment(Buffer.from('aa'), 'a.md');
  const b = ask.saveAttachment(Buffer.from('bb'), 'b.png');
  assert.deepEqual(ask.pickAttachments(null).items, []);
  assert.ok(ask.pickAttachments('nope').note, '非数组应拒绝');
  const picked = ask.pickAttachments([a.id, { id: a.id }, b.id]);
  assert.deepEqual(picked.items.map(x => x.meta.id), [a.id, b.id], '去重保序');
  assert.ok(fs.existsSync(picked.items[0].file));

  const many = [];
  for (let i = 0; i < ask.MAX_ATTACHMENTS + 1; i++) many.push(ask.saveAttachment(Buffer.from('x'), 'f' + i + '.txt').id);
  assert.match(ask.pickAttachments(many).note, /最多 6 个/);

  const fat = [];
  for (let i = 0; i < 4; i++) fat.push(ask.saveAttachment(Buffer.alloc(16 * 1024 * 1024), 'fat' + i + '.pdf').id);
  assert.match(ask.pickAttachments(fat).note, /总大小超过/, '4×16MB 超过 60MB 上限');
  for (const id of fat) { const h = ask.readAttachment(id); fs.rmSync(h.file); fs.rmSync(path.join(ask.attachDir(), id + '.json')); }

  fs.rmSync(path.join(ask.attachDir(), a.id + '.json'));
  assert.match(ask.pickAttachments([a.id]).note, /已过期或不存在/);

  const old = ask.saveAttachment(Buffer.from('old'), 'old.txt');
  const oldFile = ask.readAttachment(old.id).file;
  const sec = path.join(ask.attachDir(), old.id + '.json');
  const stale = (Date.now() - ask.ATTACH_TTL - 1000) / 1000;
  fs.utimesSync(oldFile, stale, stale);
  fs.utimesSync(sec, stale, stale);
  ask.pruneAttachments(ask.attachDir());
  assert.equal(fs.existsSync(oldFile), false, '过期文件应被清理');
  assert.equal(fs.existsSync(sec), false, '过期元数据应被清理');
});

test('chat：附件交给本机 AI 的是绝对路径，文件名进入提示词；仅附件不短路', async (t) => {
  const root = fixture(t);
  withHome(t);
  const att = ask.saveAttachment(Buffer.from('第四季度重点：甲客户扩容'), '甲客户纪要.md', 'text/markdown');
  const origAsk = ai.ask;
  const prev = process.env.OW_CONTEXT;
  process.env.OW_CONTEXT = 'off';
  let seen = null;
  ai.ask = async (prompt, opts) => {
    seen = { prompt, opts };
    return { ok: true, text: '纪要点明甲客户要扩容 [1]。', engine: 'qodercli', ms: 8 };
  };
  try {
    const r = (await ask.chat(root, { q: '解读附件', scopes: ['relations'], attachments: [{ id: att.id }] })).obj;
    assert.equal(r.ok, true);
    assert.equal(r.attachments.length, 1);
    assert.equal(r.attachments[0].name, '甲客户纪要.md');
    assert.equal(r.attachments[0].file, undefined, '响应不得暴露本机绝对路径');
    assert.equal(seen.opts.localOnly, true, '附件问答仍只走本机引擎');
    assert.deepEqual(seen.opts.attachments, [ask.readAttachment(att.id).file], '交给 AI 的应是落盘绝对路径');
    assert.match(seen.prompt, /【用户附件】[\s\S]*甲客户纪要\.md/, '附件清单进入提示词');
    assert.match(r.answer, /扩容/);

    /* 检索零命中但有附件时必须继续调用 AI，不能走「没有检索到」的短路 */
    seen = null;
    const r2 = (await ask.chat(root, { q: '这个文件说了什么', scopes: ['relations'], attachments: [att.id] })).obj;
    assert.ok(seen, '有附件必须调用 AI');
    assert.equal(r2.ok, true);
    assert.equal(r2.fallback, false);
  } finally {
    ai.ask = origAsk;
    if (prev === undefined) delete process.env.OW_CONTEXT; else process.env.OW_CONTEXT = prev;
  }
});

test('chat：AI 不可用且带附件时，退化为检索列表并列出附件名', async (t) => {
  const root = fixture(t);
  withHome(t);
  const att = ask.saveAttachment(Buffer.from('x'), '现场照片.png');
  const origAsk = ai.ask;
  const prev = process.env.OW_CONTEXT;
  process.env.OW_CONTEXT = 'off';
  ai.ask = async () => ({ ok: false, code: 'no_local_engine', note: '未找到 QoderCLI' });
  try {
    const r = (await ask.chat(root, { q: '看看这张图', scopes: ['relations'], attachments: [att.id] })).obj;
    assert.equal(r.fallback, true);
    assert.match(r.answer, /已收到附件：现场照片\.png/);
    assert.match(r.aiNote, /QoderCLI/);
  } finally {
    ai.ask = origAsk;
    if (prev === undefined) delete process.env.OW_CONTEXT; else process.env.OW_CONTEXT = prev;
  }
});

test('upload：原始字节入库；非法类型 400；声明超限 413', async (t) => {
  withHome(t);
  const { Readable } = require('node:stream');
  const svc = ask.create({ root: os.tmpdir() });
  const mkReq = (buf, headers) => Object.assign(Readable.from(buf ? [buf] : []), { headers: headers || {} });
  let got = null;
  const ctx = (name) => ({ name, redact: s => s, send: (c, o) => { got = { c, o }; } });

  assert.equal(await svc.upload(mkReq(Buffer.from('col1,col2\n1,2'), { 'content-type': 'text/csv' }), {}, ctx('数据.csv')), true);
  assert.equal(got.c, 200);
  assert.equal(got.o.ok, true);
  assert.equal(got.o.attachment.name, '数据.csv');
  assert.ok(ask.readAttachment(got.o.attachment.id), '上传成功应能在附件目录读到');

  got = null;
  await svc.upload(mkReq(Buffer.from('MZ'), { 'content-type': 'application/octet-stream' }), {}, ctx('setup.exe'));
  assert.equal(got.c, 400, '可执行文件必须被拒');

  got = null;
  await svc.upload(mkReq(null, { 'content-length': String(ask.MAX_ATTACH_BYTES + 1) }), {}, ctx('big.pdf'));
  assert.equal(got.c, 413, 'Content-Length 超限直接 413');
});

test('前端契约：引用默认折叠 3 条、展开/复制按钮、附件上传入口', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'assets', 'components', 'ask.js'), 'utf8');
  assert.match(src, /CITE_VISIBLE = 3/);
  assert.match(src, /data-cites-toggle/);
  assert.match(src, /data-copy-cites/);
  assert.match(src, /data-copy-cite=/);
  assert.match(src, /\/ask\/upload\?name=/);
  assert.match(src, /data-act="attach"/);
  assert.match(src, /addEventListener\('paste'/);
  assert.match(src, /addEventListener\('drop'/);
  const css = fs.readFileSync(path.join(__dirname, '..', 'assets', 'css', 'ask.css'), 'utf8');
  assert.match(css, /\.ask-cites-btn/);
  assert.match(css, /\.ask-att[^a-z-]/);
});

test('路由：GET /ask/meta 200；未知 /ask/* 路径不接管', async (t) => {
  const root = fixture(t);
  const svc = ask.create({ root });
  let got = null;
  const ctx = (m, url) => ({ m, url, u: new URL('http://local' + url), body: {}, redact: s => s, send: (c, o) => { got = { c, o }; } });
  assert.equal(await svc.handle(ctx('GET', '/ask/meta')), true);
  assert.equal(got.c, 200);
  assert.equal(got.o.ok, true);
  assert.equal(got.o.scopes.length, 7);
  assert.equal(got.o.engine.cloud, false, '引擎面板不透云');
  assert.equal(got.o.limits.attachments, 6);
  assert.match(got.o.privacy.note, /24 小时/);
  got = null;
  assert.equal(await svc.handle(ctx('GET', '/kb/config')), false);
  assert.equal(await svc.handle(ctx('POST', '/ask/chat')), true);
  assert.equal(got.c, 400, '空问题走 400');
});
