'use strict';
/* MCP 服务工具目录：live 工具由 registry 生成（防漂移）、快照 vm 读取、ctx 合成、redact/超限纪律 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const registryMod = require('../../scripts/lib/live/registry');
const registry = registryMod.create(registryMod.defaults());
const { buildTools, SNAP_JS } = require('../../scripts/lib/mcpserver/tools');

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-mcptools-'));
fs.mkdirSync(path.join(ROOT, 'data'), { recursive: true });

test.after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

/* live 捕获桩：registry 是单一事实源（防漂移断言的对象） */
let liveCalls = [];
function stubLivegw() {
  return {
    schema: () => ({ ok: true, entries: registry.list() }),
    handle: async (id, args, opts) => {
      liveCalls.push({ id, args, opts });
      return { code: 200, obj: { ok: true, id, via: 'cache', at: 't', ageMs: 1, ttlMs: 2, channel: 'ch', data: { echo: args }, note: 'note SECRET leaked' } };
    }
  };
}
/* ctx 合成捕获桩 */
let ctxSeen = [];
function stubMod(reply) {
  return {
    handle: async ctx => {
      ctxSeen.push({ m: ctx.m, url: ctx.url, u: ctx.u, hasRedact: typeof ctx.redact === 'function' });
      ctx.send(reply.code, reply.obj);
      return true;
    }
  };
}

function makeTools(livegw) {
  return buildTools({
    livegw: livegw || stubLivegw(),
    kb: stubMod({ code: 200, obj: { ok: true, hits: [{ title: 'doc' }] } }),
    report: stubMod({ code: 200, obj: { ok: true, weeklies: [] } }),
    notify: stubMod({ code: 200, obj: { ok: true, state: 'idle' } }),
    cfg: () => ({}),
    redact: s => String(s).replace(/SECRET/g, '***'),
    root: ROOT,
    home: path.join(ROOT, 'owhome'),
    inbound: () => ({
      submit: a => (a && a.kind === 'reply.triage.run'
        ? { ok: true, job: { id: 'job_abcdefgh12', kind: a.kind, state: 'queued' }, dedupe: false }
        : { ok: false, code: 'bad_kind', note: '不在入站白名单' }),
      get: id => (id === 'job_abcdefgh12'
        ? { ok: true, job: { id: id, state: 'done' } }
        : { ok: false, code: 'not_found', note: '任务不存在' }),
      cancel: id => ({ ok: true, job: { id: id, state: 'cancelled' } }),
      list: () => ({ ok: true, jobs: [], count: 0 })
    }),
    freshness: () => ({ ok: true, snapshots: [] }),
    healthState: () => ({ ok: true, snapshot: null })
  });
}
const byName = (tools, name) => tools.find(t => t.name === name);

test('live 工具与 registry 一一对应（防漂移反向断言）：名称映射 + 恰好 7 个', () => {
  const tools = makeTools();
  const expect = registry.list().map(e => 'sa_live_' + e.id.replace(/\./g, '_'));
  const got = tools.filter(t => t.scope === 'live').map(t => t.name);
  assert.deepEqual(got.sort(), expect.sort());
  assert.equal(expect.length, 7);
  assert.deepEqual(expect.sort(), ['sa_live_cust_base', 'sa_live_cust_overview', 'sa_live_cust_value',
    'sa_live_dingtalk_recentDocs', 'sa_live_okr_mine', 'sa_live_ppl_custPipe', 'sa_live_ppl_myProjects'].sort());
});

test('live 工具 inputSchema：必填参数 + 类型映射 + 公共 force 布尔参（约束由 registry.clean 上游强制）', () => {
  const tools = makeTools();
  const base = byName(tools, 'sa_live_cust_base');
  assert.deepEqual(base.inputSchema.required, ['ecid']);
  assert.equal(base.inputSchema.properties.ecid.type, 'string');
  assert.equal(base.inputSchema.properties.force.type, 'boolean');
  const pipe = byName(tools, 'sa_live_ppl_custPipe');
  assert.deepEqual(pipe.inputSchema.required, ['customer']);
  assert.equal(pipe.inputSchema.properties.size.type, 'number');
  assert.equal(pipe.inputSchema.properties.size.default, 20);
  const myProjects = byName(tools, 'sa_live_ppl_myProjects');
  assert.equal(myProjects.inputSchema.properties.pageSize.type, 'string', 'crs 网关契约 pageSize 是 string，不得想当然');
  assert.equal(myProjects.inputSchema.properties.pageSize.default, '20');
  assert.equal(base.description.indexOf('cust.base') >= 0, true, '描述带数据面 id 便于宿主理解');
});

test('live run：force 剥离不入上游参数；force=true 透传；整包络进 content text；note 过 redact', async () => {
  liveCalls = [];
  const tools = makeTools();
  const t = byName(tools, 'sa_live_cust_base');
  const r = await t.run({ ecid: 'E123', force: true });
  assert.equal(liveCalls.length, 1);
  assert.deepEqual(liveCalls[0].args, { ecid: 'E123' }, 'force 不得漏进上游参数');
  assert.equal(liveCalls[0].opts.force, true);
  const body = JSON.parse(r.content[0].text);
  assert.equal(body.ok, true);
  assert.equal(body.via, 'cache');
  assert.equal(body.note, 'note *** leaked', 'note 必须过 redact');
  assert.notEqual(r.isError, true);

  const r2 = await t.run({ ecid: 'E124' });
  assert.equal(liveCalls[1].opts.force, false);
  assert.notEqual(r2.isError, true);
});

test('live run：非 200 / ok:false → isError', async () => {
  const livegw = {
    schema: () => ({ ok: true, entries: registry.list() }),
    handle: async () => ({ code: 401, obj: { ok: false, via: 'offline', note: 'need auth SECRET' } })
  };
  const tools = makeTools(livegw);
  const r = await byName(tools, 'sa_live_okr_mine').run({ executorWorkNo: '123' });
  assert.equal(r.isError, true);
  const body = JSON.parse(r.content[0].text);
  assert.equal(body.ok, false);
  assert.equal(body.note, 'need auth ***');
});

test('sa_snapshot_list：存在的文件带 mtime/bytes，缺失标注 missing', async () => {
  fs.writeFileSync(path.join(ROOT, 'data', 'okr.js'), 'window.__OKR__ = {a:1};');
  const tools = makeTools();
  const r = await byName(tools, 'sa_snapshot_list').run({});
  const body = JSON.parse(r.content[0].text);
  const okr = body.files.find(f => f.file === 'data/okr.js');
  assert.ok(okr.mtime);
  assert.equal(okr.bytes, 23);
  const miss = body.files.find(f => f.file === 'data/data.js');
  assert.equal(miss.missing, true);
});

test('sa_snapshot_read：单全局直取值；path 子树；path 不存在→isError；未知文件→isError', async () => {
  fs.writeFileSync(path.join(ROOT, 'data', 'okr.js'), 'window.__OKR__ = {user:{openId:"u1"},n:2};');
  const tools = makeTools();
  const read = byName(tools, 'sa_snapshot_read');
  const whole = JSON.parse((await read.run({ file: 'data/okr.js' })).content[0].text);
  assert.deepEqual(whole.data, { user: { openId: 'u1' }, n: 2 });
  assert.deepEqual(whole.globals, ['__OKR__']);
  const sub = JSON.parse((await read.run({ file: 'data/okr.js', path: 'user.openId' })).content[0].text);
  assert.equal(sub.data, 'u1');
  const miss = await read.run({ file: 'data/okr.js', path: 'user.nope' });
  assert.equal(miss.isError, true);
  const unknown = await read.run({ file: 'data/../etc/passwd' });
  assert.equal(unknown.isError, true);
  assert.match(JSON.parse(unknown.content[0].text).note, /未知快照文件/);
  /* file 枚举限定目录内相对路径 */
  assert.equal(SNAP_JS.includes('data/okr.js'), true);
  assert.equal(SNAP_JS.includes('data/campaign.js'), true);
  assert.equal(SNAP_JS.includes('data/dingtalk-today.js'), true);
  /* 日志审计快照直挂白名单（机器本地派生，不入 userspace EXTRA_FILES/profile 归档面） */
  assert.equal(SNAP_JS.includes('data/logaudit.js'), true);
});

test('sa_snapshot_read：多全局返回集合；文件变化按 mtime 重求值；恶意 path 拒绝', async () => {
  const fp = path.join(ROOT, 'data', 'dingtalk.js');
  fs.writeFileSync(fp, 'window.__DINGTALK__ = {g:1}; window.__DINGTALK_FETCHED_AT__ = 42;');
  const tools = makeTools();
  const read = byName(tools, 'sa_snapshot_read');
  const both = JSON.parse((await read.run({ file: 'data/dingtalk.js' })).content[0].text);
  assert.deepEqual(both.data, { __DINGTALK__: { g: 1 }, __DINGTALK_FETCHED_AT__: 42 });

  /* mtime 显式前移，规避同刻写入的 mtime 粒度问题 */
  fs.writeFileSync(fp, 'window.__DINGTALK__ = {g:2}; window.__DINGTALK_FETCHED_AT__ = 43;');
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(fp, later, later);
  const fresh = JSON.parse((await read.run({ file: 'data/dingtalk.js' })).content[0].text);
  assert.deepEqual(fresh.data, { __DINGTALK__: { g: 2 }, __DINGTALK_FETCHED_AT__: 43 }, 'mtime 变化必须重求值');

  const evil = await read.run({ file: 'data/dingtalk.js', path: 'constructor.constructor' });
  assert.equal(evil.isError, true);
  assert.match(JSON.parse(evil.content[0].text).note, /不合法|不存在/);
});

test('sa_snapshot_read：超 512KB 引导用 path，不硬截断', async () => {
  fs.writeFileSync(path.join(ROOT, 'data', 'cases.js'), 'window.__CASES__ = {blob:"' + 'x'.repeat(600 * 1024) + '"};');
  const tools = makeTools();
  const r = await byName(tools, 'sa_snapshot_read').run({ file: 'data/cases.js' });
  assert.equal(r.isError, true);
  assert.match(JSON.parse(r.content[0].text).note, /path/);
  const sub = await byName(tools, 'sa_snapshot_read').run({ file: 'data/cases.js', path: 'blob' });
  assert.equal(sub.isError, true, '单字段仍超限，如实报错');
});

test('kb/report/notify ctx 合成：GET 形状、query 透传、send 捕获、redact 注入', async () => {
  ctxSeen = [];
  const tools = makeTools();
  const search = await byName(tools, 'sa_kb_search').run({ q: '混合 云', sources: ['kb1', 'kb2'] });
  const body = JSON.parse(search.content[0].text);
  assert.deepEqual(body.hits, [{ title: 'doc' }]);
  const kbCtx = ctxSeen[0];
  assert.equal(kbCtx.m, 'GET');
  assert.equal(kbCtx.url, '/kb/search');
  assert.equal(kbCtx.u.searchParams.get('q'), '混合 云');
  assert.equal(kbCtx.u.searchParams.get('sources'), 'kb1,kb2');
  assert.equal(kbCtx.hasRedact, true);

  await byName(tools, 'sa_kb_read').run({ source: 's1', id: 'doc-9' });
  assert.equal(ctxSeen[1].u.searchParams.get('id'), 'doc-9');

  await byName(tools, 'sa_report_weekly').run({ node: 'n1 x' });
  assert.equal(ctxSeen[2].url, '/report/weekly');
  assert.equal(ctxSeen[2].u.searchParams.get('node'), 'n1 x');

  const notify = JSON.parse((await byName(tools, 'sa_notify_state').run({})).content[0].text);
  assert.equal(notify.state, 'idle');
  assert.equal(ctxSeen[3].url, '/notify/state');
});

test('sa_catalog / sa_health_state / sa_freshness：元信息工具接线', async () => {
  const tools = makeTools();
  const cat = JSON.parse((await byName(tools, 'sa_catalog').run({})).content[0].text);
  assert.equal(cat.live.length, 7);
  assert.ok(cat.live.some(e => e.tool === 'sa_live_cust_base'));
  assert.ok(cat.scopes.some(s => s.scope === 'kb'));
  const health = JSON.parse((await byName(tools, 'sa_health_state').run({})).content[0].text);
  assert.equal(health.ok, true);
  const fresh = JSON.parse((await byName(tools, 'sa_freshness').run({})).content[0].text);
  assert.equal(fresh.ok, true);
});

test('sa_router_plan：只读规划命中 Worker，执行走任务面、不回显原文', async () => {
  const tools = makeTools();
  const tool = byName(tools, 'sa_router_plan');
  assert.equal(tool.scope, 'meta');
  assert.equal(tool.inputSchema.required[0], 'text');
  const r = JSON.parse((await tool.run({ text: '帮我生成双周报' })).content[0].text);
  assert.equal(r.ok, true);
  assert.equal(r.plan[0].worker.id, 'report.weekly');
  assert.equal(r.plan[0].executable, true, '队列已接线时应可执行');

  const bad = JSON.parse((await tool.run({ text: ' ' })).content[0].text);
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'bad_text');
  const secret = '客户机密'.repeat(80);
  const out = (await tool.run({ text: '周报 ' + secret })).content[0].text;
  assert.equal(out.includes('客户机密'), false);
});

test('sa_collections：统一目录按 kind 过滤，present 只留就位项', async () => {
  const tools = makeTools();
  const tool = byName(tools, 'sa_collections');
  assert.equal(tool.scope, 'snapshot');
  assert.ok(tool.inputSchema.properties.kind.enum.includes('plugin'));
  const all = JSON.parse((await tool.run({ kind: 'core' })).content[0].text);
  assert.equal(all.ok, true);
  assert.ok(all.collections.length >= 10);
  assert.equal(all.collections.every(x => x.kind === 'core'), true);
  fs.writeFileSync(path.join(ROOT, 'data', 'todo.js'), 'window.__TODO__={}\n');
  const present = JSON.parse((await tool.run({ kind: 'core', present: true })).content[0].text);
  assert.ok(present.collections.some(x => x.file === 'data/todo.js' && x.present));
  assert.equal(present.collections.every(x => x.present), true);
  const bad = JSON.parse((await tool.run({ kind: 'nope' })).content[0].text);
  assert.equal(bad.ok, false);
});

test('任务面：白名单长任务工具，策略结果原样出站', async () => {
  const tools = makeTools();
  assert.deepEqual(tools.filter(t => t.scope === 'task').map(t => t.name).sort(),
    ['sa_task_cancel', 'sa_task_get', 'sa_task_list', 'sa_task_submit']);
  const bad = JSON.parse((await byName(tools, 'sa_task_submit').run({ kind: 'refresh.run' })).content[0].text);
  assert.equal(bad.code, 'bad_kind');
  const ok = JSON.parse((await byName(tools, 'sa_task_submit').run({ kind: 'reply.triage.run', ref: 'x' })).content[0].text);
  assert.equal(ok.ok, true);
  const got = JSON.parse((await byName(tools, 'sa_task_get').run({ id: 'job_abcdefgh12' })).content[0].text);
  assert.equal(got.job.state, 'done');
  const list = JSON.parse((await byName(tools, 'sa_task_list').run({})).content[0].text);
  assert.equal(list.count, 0);
});

test('任务面未接线：四个工具都返回 isError 而不是抛错', async () => {
  const tools = buildTools({
    livegw: stubLivegw(),
    kb: stubMod({ code: 200, obj: { ok: true } }),
    report: stubMod({ code: 200, obj: { ok: true } }),
    notify: stubMod({ code: 200, obj: { ok: true } }),
    cfg: () => ({}), redact: s => String(s), root: ROOT,
    freshness: () => ({ ok: true }), healthState: () => ({ ok: true })
  });
  for (const name of ['sa_task_submit', 'sa_task_get', 'sa_task_cancel', 'sa_task_list']) {
    const r = await byName(tools, name).run({ id: 'job_abcdefgh12' });
    assert.equal(r.isError, true, name);
    assert.match(r.content[0].text, /未接线/);
  }
});

test('只读红线：除 task scope 外目录不含写面工具', () => {
  const tools = makeTools();
  const names = tools.filter(t => t.scope !== 'task').map(t => t.name).join(' ');
  for (const banned of ['sync', 'confirm', 'credential', 'auth', 'users', 'config', 'save', 'draft', 'send', 'renew', 'swap', 'login', 'mcp_server', 'server', 'task']) {
    assert.equal(names.indexOf(banned) < 0, true, '目录不得出现：' + banned);
  }
  assert.equal(tools.every(t => typeof t.run === 'function' && t.inputSchema && t.description), true);
});
