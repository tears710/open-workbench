'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..');
const caps = require(path.join(root, 'scripts', 'lib', 'caps'));
const config = require(path.join(root, 'scripts', 'lib', 'config'));
const MODEL = require(path.join(root, 'assets', 'models', 'datasource-model'));

/* 每用例独立临时 ROOT：caps.js 的 config:/file: 原子经 config.ROOT 解析（动态读取，可安全替换）。
 * HOME 同步指到临时目录：~/ 前缀原子（obsidian.json / .qoderwake 等）在跨机器环境下稳定为缺失。 */
function tmpCtx(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'caps-test-'));
  fs.mkdirSync(path.join(dir, 'tools'), { recursive: true });
  for (const [rel, content] of Object.entries(files || {})) {
    const fp = path.join(dir, rel);
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    fs.writeFileSync(fp, content);
  }
  const prevRoot = config.ROOT, prevHome = process.env.HOME;
  config.ROOT = dir;
  process.env.HOME = dir;
  t.after(() => { config.ROOT = prevRoot; if (prevHome == null) delete process.env.HOME; else process.env.HOME = prevHome; });
  return dir;
}

/* bin: 原子经 resolveBin：绝对路径直接判存在，占位空文件即可（不检查可执行位） */
function withBins(dir, cfg) {
  const bins = Object.assign({}, cfg.bins);
  for (const name of ['python3', 'dws', 'a1', 'ossutil']) {
    const fp = path.join(dir, 'bin-' + name);
    fs.writeFileSync(fp, '#!/bin/sh\nexit 0\n');
    bins[name] = fp;
  }
  return Object.assign({}, cfg, { bins });
}

function okBase(dir) {
  return {
    cfg: withBins(dir, {
      devata: { groupId: 'g1', poolId: 'p1', viewId: 'v1' },
      kb: { sources: [{ id: 's1', enabled: true }] },
      agentloop: { views: ['w1'] }
    }),
    profile: { session: { lastCheck: { ok: true } } },
    cred: ['llm-api-key', 'agentloop-sls']
  };
}
const probesStub = { module: () => true, dwsSession: () => true, bridge: () => true };

/* 全量就绪基座：tools 配置 + lifecycle 覆盖 7 个受控页能力的全部 file/config 依赖 */
const CTX_FILES = {
  'tools/cust_map.json': '{}',
  'tools/dingtalk_watch.json': '{}',
  'tools/aitable_leads.json': '{}',
  'tools/aitable_worklog.json': '{}',
  'tools/cases.json': JSON.stringify({ code: { repos: ['r1'] }, oss: { bucket: 'b1' } }),
  'tools/lifecycle.json': JSON.stringify({ ppl: { viewId: 'v1' }, wake: { endpoints: ['e1'] }, obsidian: { vault: 'v1' } })
};
const fullCtx = (t) => tmpCtx(t, CTX_FILES);

test('parseToken: AND arrays, OR groups, and + within a group', () => {
  assert.deepEqual(caps.parseToken('a'), [['a']]);
  assert.deepEqual(caps.parseToken('a|b'), [['a'], ['b']]);
  assert.deepEqual(caps.parseToken('a+b|c'), [['a', 'b'], ['c']]);
});

test('bin atom resolves absolute path and reports bins.<name> fix on miss', (t) => {
  const dir = tmpCtx(t);
  const base = okBase(dir);
  const r = caps.evaluate(base, probesStub);
  assert.equal(r.okr.state, 'ok');

  const cfg = Object.assign({}, base.cfg, { bins: Object.assign({}, base.cfg.bins, { python3: path.join(dir, 'nope') }) });
  const r2 = caps.evaluate(Object.assign({}, base, { cfg }), probesStub);
  assert.equal(r2.okr.state, 'unconfigured');
  const m = r2.okr.missing.find(x => x.kind === 'bin');
  assert.match(m.fix, /bins\.python3/);
});

test('bin atom: directory-form versioned binary resolves to newest (QoderCLI 安装形态)', (t) => {
  const dir = tmpCtx(t);
  const qdir = path.join(dir, '.qoder', 'bin', 'qodercli');
  fs.mkdirSync(qdir, { recursive: true });
  for (const v of ['1.1.9', '1.1.67', '1.1.65']) fs.writeFileSync(path.join(qdir, 'qodercli-' + v), '#!/bin/sh\nexit 0\n');
  const r = config.resolveBin(qdir);                                /* 绝对目录形态：扫 <name>-<版本> 取最新 */
  assert.equal(r.exists, true);
  assert.match(r.resolved, /qodercli-1\.1\.67$/, '逐段数值比较：1.1.67 > 1.1.65 > 1.1.9');
  const r2 = config.resolveBin(path.join(qdir, 'qodercli-1.1.9')); /* 绝对文件直取 */
  assert.equal(r2.resolved, path.join(qdir, 'qodercli-1.1.9'));
  assert.equal(config.resolveBin(path.join(dir, 'nope')).exists, false, '缺失路径照常判不存在');
});

test('module atom uses injected probe (no child process)', (t) => {
  const dir = fullCtx(t);
  const base = okBase(dir);
  const custOk = caps.evaluate(base, probesStub);
  assert.equal(custOk.cust.state, 'ok');

  let calls = 0;
  const r = caps.evaluate(base, { module: (n) => { calls++; return n === 'kunpeng_ecid' ? false : true; }, dwsSession: () => true, bridge: () => true });
  assert.equal(r.cust.state, 'unconfigured');
  assert.ok(r.cust.missing.some(m => m.kind === 'module' && m.name === 'kunpeng_ecid'));
  assert.ok(calls >= 1);
});

test('config atom: lifecycle.* reads tools/lifecycle.json, devata.* needs the triple, kb.sources needs an enabled source', (t) => {
  const dir = fullCtx(t);
  const base = okBase(dir);
  assert.equal(caps.evaluate(base, probesStub).ppl.state, 'ok');

  const noPpl = tmpCtx(t);
  const base2 = okBase(noPpl);
  const r = caps.evaluate(base2, probesStub);
  assert.equal(r.ppl.state, 'unconfigured');
  assert.ok(r.ppl.missing.some(m => m.kind === 'config' && /tools\/lifecycle\.json 设置 lifecycle\.ppl\.viewId/.test(m.fix)));

  const partial = Object.assign({}, base2, { cfg: Object.assign({}, base2.cfg, { devata: { groupId: 'g', poolId: '' } }) });
  const r2 = caps.evaluate(partial, probesStub);
  assert.ok(r2.cust.missing.some(m => m.name === 'devata.*' && /devata\.poolId \/ devata\.viewId/.test(m.fix)));

  const kbOff = Object.assign({}, base2, { cfg: Object.assign({}, base2.cfg, { kb: { sources: [{ id: 's', enabled: false }] } }) });
  const r3 = caps.evaluate(kbOff, probesStub);
  assert.ok(r3.kb.missing.some(m => /至少启用一个源/.test(m.fix)));
  assert.equal(caps.evaluate(base2, probesStub).kb.state, 'ok');
});

test('file atom: missing, invalid JSON, template-identical, and empty dot-path variants', (t) => {
  const dir = tmpCtx(t, {
    'tools/cust_map.json': JSON.stringify({ a: 1 })
  });
  const base = okBase(dir);
  assert.equal(caps.evaluate(base, probesStub).cust.state, 'ok');

  const empty = tmpCtx(t);
  const r = caps.evaluate(okBase(empty), probesStub);
  assert.ok(r.cust.missing.some(m => m.kind === 'file' && /复制 tools\/cust_map\.json\.example/.test(m.fix)));

  const bad = tmpCtx(t, { 'tools/cust_map.json': '{oops' });
  const r2 = caps.evaluate(okBase(bad), probesStub);
  assert.ok(r2.cust.missing.some(m => /不是合法 JSON/.test(m.fix)));

  const tpl = JSON.stringify({ your: 'template' });
  const tdir = tmpCtx(t, { 'tools/cust_map.json': tpl, 'tools/cust_map.json.example': tpl });
  const r3 = caps.evaluate(okBase(tdir), probesStub);
  assert.ok(r3.cust.missing.some(m => /仍是模板原样/.test(m.fix)));
});

test('file atom #dot-path: empty object / missing path fails, populated passes (cases OR groups)', (t) => {
  const good = tmpCtx(t, { 'tools/cases.json': JSON.stringify({ code: { repos: ['r1'] }, oss: { bucket: 'b' } }) });
  const base = okBase(good);
  assert.equal(caps.evaluate(base, probesStub).cases.state, 'ok');

  const hollow = tmpCtx(t, { 'tools/cases.json': JSON.stringify({ code: {}, oss: {} }) });
  const r = caps.evaluate(okBase(hollow), probesStub);
  assert.equal(r.cases.state, 'unconfigured');
  const or = r.cases.missing.find(m => m.kind === 'or');
  assert.ok(or, 'cases hollow should merge to one OR miss');
  assert.match(or.fix, /满足其一/);
  assert.match(or.fix, /code\.repos/);
  assert.match(or.fix, /oss\.bucket/);
});

test('cases 第三路：只配 videos.dirs（无 a1 / ossutil）也算就绪', (t) => {
  const dir = tmpCtx(t, { 'tools/cases.json': JSON.stringify({ videos: { dirs: ['~/video_case'] } }) });
  const base = okBase(dir);
  const noBins = Object.assign({}, base.cfg.bins, { a1: path.join(dir, 'no-a1'), ossutil: path.join(dir, 'no-ossutil') });
  const r = caps.evaluate(Object.assign({}, base, { cfg: Object.assign({}, base.cfg, { bins: noBins }) }), probesStub);
  assert.equal(r.cases.state, 'ok', '本地视频挂载是 cases 的第三个 OR 分支');
});

test('cred atom: credctl names, OW_LLM_API_KEY env, and lifecycle.ops.llm.cred override', (t) => {
  const dir = tmpCtx(t, { 'tools/lifecycle.json': JSON.stringify({ ops: { groups: ['g1'], llm: { cred: 'my-custom-key' } } }) });
  const base = okBase(dir);
  const prevEnv = process.env.OW_LLM_API_KEY;
  delete process.env.OW_LLM_API_KEY;
  t.after(() => { if (prevEnv != null) process.env.OW_LLM_API_KEY = prevEnv; });

  /* 固定 qodercli 不存在：本用例只验 cred 通道；AI 通道的 OR 语义另行断言 */
  const noQcli = Object.assign({}, base.cfg.bins, { qodercli: path.join(dir, 'no-qodercli') });
  const noCred = Object.assign({}, base, { cred: [], cfg: Object.assign({}, base.cfg, { bins: noQcli }) });
  const r = caps.evaluate(noCred, probesStub);
  assert.ok(r.okrAi.missing.some(m => m.kind === 'or' && /bin:qodercli/.test(m.fix) && /cred:llm-api-key/.test(m.fix)));

  /* QoderCLI 在位即 OR 满足：AI 能力免 Key 走 QoderCLI（用户口径：直接复用） */
  const qcliOk = Object.assign({}, base, { cred: [], cfg: Object.assign({}, base.cfg, { bins: Object.assign({}, base.cfg.bins, { qodercli: base.cfg.bins.python3 }) }) });
  assert.equal(caps.evaluate(qcliOk, probesStub).okrAi.state, 'ok');

  process.env.OW_LLM_API_KEY = 'env-key';
  assert.equal(caps.evaluate(noCred, probesStub).okrAi.state, 'ok');
  delete process.env.OW_LLM_API_KEY;

  const custom = Object.assign({}, noCred, { cred: ['my-custom-key'] });
  assert.equal(caps.evaluate(custom, probesStub).ops.state, 'ok');
});

test('session atoms: oa via profile lastCheck or browser source; manual needs saved cookie; dws via injected probe', (t) => {
  const dir = tmpCtx(t);
  const base = okBase(dir);
  assert.equal(caps.evaluate(base, probesStub).okr.state, 'ok');

  const chrome = Object.assign({}, base, { profile: { source: { mode: 'chrome', browser: 'edge' } } });
  assert.equal(caps.evaluate(chrome, probesStub).okr.state, 'ok');

  const manualBare = Object.assign({}, base, { profile: { source: { mode: 'manual' } } });
  assert.equal(caps.evaluate(manualBare, probesStub).okr.state, 'unconfigured');
  const manualSet = Object.assign({}, base, { profile: { source: { mode: 'manual' }, session: { value: 'a=1' } } });
  assert.equal(caps.evaluate(manualSet, probesStub).okr.state, 'ok');

  const anon = Object.assign({}, base, { profile: null });
  const r = caps.evaluate(anon, probesStub);
  assert.ok(r.okr.missing.some(m => m.kind === 'session' && m.name === 'oa' && /OA 系统链接/.test(m.fix)));

  const noDws = caps.evaluate(anon, { module: () => true, dwsSession: () => false, bridge: () => true });
  assert.ok(noDws.leads.missing.some(m => m.kind === 'session' && m.name === 'dws' && /dws auth login/.test(m.fix)));
});

test('bridge atom via injected probe; agentloop unconfigured without it', (t) => {
  const dir = tmpCtx(t);
  const base = okBase(dir);
  assert.equal(caps.evaluate(base, probesStub).agentloop.state, 'ok');

  const r = caps.evaluate(base, { module: () => true, dwsSession: () => true, bridge: () => false });
  assert.equal(r.agentloop.state, 'unconfigured');
  assert.ok(r.agentloop.missing.some(m => m.kind === 'bridge' && /npm run bridge/.test(m.fix)));
});

test('features off short-circuits to disabled without evaluating requires', (t) => {
  const dir = fullCtx(t);
  const base = okBase(dir);
  let moduleCalls = 0;
  const counting = { module: () => { moduleCalls++; return true; }, dwsSession: () => true, bridge: () => true };
  assert.equal(caps.evaluate(base, counting).cust.state, 'ok');
  const callsWithDeps = moduleCalls;

  moduleCalls = 0;
  const off = Object.assign({}, base, { cfg: Object.assign({}, base.cfg, { features: { cust: 'off' } }) });
  const r = caps.evaluate(off, counting);
  assert.equal(r.cust.state, 'disabled');
  assert.equal(r.cust.enabled, false);
  assert.deepEqual(r.cust.missing, []);
  assert.equal(moduleCalls, 0);
  assert.ok(callsWithDeps >= 1);
});

test('features on forces evaluation and flags forced when deps are missing', (t) => {
  const dir = tmpCtx(t);
  const base = okBase(dir);
  const anon = Object.assign({}, base, { profile: null, cfg: Object.assign({}, base.cfg, { features: { okr: 'on' } }) });
  const r = caps.evaluate(anon, probesStub);
  assert.equal(r.okr.state, 'unconfigured');
  assert.equal(r.okr.forced, true);
  assert.ok(r.okr.missing.length > 0);

  const full = Object.assign({}, base, { cfg: Object.assign({}, base.cfg, { features: { okr: 'on' } }) });
  const r2 = caps.evaluate(full, probesStub);
  assert.equal(r2.okr.state, 'ok');
  assert.equal(r2.okr.forced, undefined);
});

test('cap dependency: dep disabled reports closed, dep unconfigured reports unconfigured', (t) => {
  const dir = fullCtx(t);
  const base = okBase(dir);

  const custOff = Object.assign({}, base, { cfg: Object.assign({}, base.cfg, { features: { cust: 'off' } }) });
  const r = caps.evaluate(custOff, probesStub);
  assert.equal(r.ppl.state, 'unconfigured');
  const dep = r.ppl.missing.find(m => m.kind === 'cap');
  assert.ok(dep);
  assert.match(dep.fix, /已被关闭/);

  const anon = Object.assign({}, base, { profile: null });
  const r2 = caps.evaluate(anon, probesStub);
  assert.ok(r2.ppl.missing.some(m => m.kind === 'cap' && /未配置/.test(m.fix)));

  const okrOff = Object.assign({}, base, { cfg: Object.assign({}, base.cfg, { features: { okr: 'off' } }) });
  const r3 = caps.evaluate(okrOff, probesStub);
  assert.ok(r3.okrAi.missing.some(m => m.kind === 'cap' && /OKR（CRD）.*已被关闭|已被关闭/.test(m.fix)));
});

test('OR token: single-group miss lists each atom, multi-group miss merges to one OR entry', (t) => {
  const dir = tmpCtx(t);
  const anon = Object.assign({}, okBase(dir), { profile: null });
  const r = caps.evaluate(anon, probesStub);
  const camp = r.campaign;
  assert.equal(camp.state, 'unconfigured');
  assert.equal(camp.missing.length, 1);
  assert.equal(camp.missing[0].kind, 'or');
  assert.match(camp.missing[0].fix, /满足其一/);
});

test('pagesVisible: only ok-gated pages visible, disabled does not count, all-uncleared hides every controlled page', (t) => {
  const dir = tmpCtx(t);
  const none = caps.evaluate(Object.assign({}, okBase(dir), { profile: null, cred: [] }), { module: () => false, dwsSession: () => false, bridge: () => false });
  const pagesNone = caps.pagesVisible(none);
  const controlled = Array.from(new Set(MODEL.caps.flatMap(c => c.pages || []))).sort();
  assert.deepEqual(pagesNone.map(p => p.id).sort(), controlled);
  assert.ok(pagesNone.every(p => p.visible === false));

  const allDir = fullCtx(t);
  const all = caps.evaluate(okBase(allDir), probesStub);
  const pagesAll = Object.fromEntries(caps.pagesVisible(all).map(p => [p.id, p.visible]));
  assert.equal(pagesAll.dingtalk, true);
  assert.equal(pagesAll.kb, true);

  const dingtalkOff = Object.assign({}, okBase(allDir), { cfg: Object.assign({}, okBase(allDir).cfg, { features: { dingtalk: 'off' } }) });
  const pagesOff = Object.fromEntries(caps.pagesVisible(caps.evaluate(dingtalkOff, probesStub)).map(p => [p.id, p.visible]));
  assert.equal(pagesOff.dingtalk, false);
  assert.equal(pagesOff.kb, true);
});

test('pluginsVisible D1: 无控制能力的非核心页 auto 默认隐藏，on 强制显示，core 恒可见', () => {
  const vis = Object.fromEntries(caps.pluginsVisible({}, {}).map(p => [p.id, p]));
  for (const id of ['msgcenter', 'reply-workflow', 'ask', 'pet', 'ontology', 'intel']) {
    assert.equal(vis[id].visible, false, id + ' 空配置下应默认隐藏');
  }
  for (const id of ['index', 'env', 'datasource', 'arch', 'health', 'logs', 'setup', 'profile', 'settings', 'access']) {
    assert.equal(vis[id].visible, true, id + ' 应为核心页常显');
  }
  assert.equal(vis.pet.depsOk, false, '无控制能力不应报依赖就绪');
  const on = Object.fromEntries(caps.pluginsVisible({}, { plugins: { pet: 'on' } }).map(p => [p.id, p]));
  assert.equal(on.pet.visible, true, 'on 应强制显示');
  const off = Object.fromEntries(caps.pluginsVisible({}, { plugins: { env: 'off' } }).map(p => [p.id, p]));
  assert.equal(off.env.visible, true, 'core 页不可关闭');
});

test('frontend caps contract is present (core gate + datasource refresh home + settings two-level switches)', () => {
  const core = fs.readFileSync(path.join(root, 'assets', 'components', 'core.js'), 'utf8');
  assert.match(core, /__SA_CAPS__/);
  assert.match(core, /function applyCaps\(\)/);
  assert.match(core, /function capGate\(\)/);
  const ds = fs.readFileSync(path.join(root, 'assets', 'pages', 'datasource.js'), 'utf8');
  assert.match(ds, /renderGroups/);
  assert.match(ds, /unconfigured/);
  /* 待开通只读视图已收敛到系统设置「能力」，数据源页不再重复渲染 */
  assert.doesNotMatch(ds, /renderPending/);
  assert.doesNotMatch(ds, /data-panel="pending"/);
  const st = fs.readFileSync(path.join(root, 'assets', 'pages', 'settings.js'), 'utf8');
  /* 能力与页面已合并为两级开关：域级批量 + 原子能力 / 数据能力 / 页面三级选择器 */
  assert.match(st, /data-atomf/);
  assert.match(st, /data-capsf/);
  assert.match(st, /data-plgall/);
  assert.match(st, /pluginsSec\(\)/);
  assert.doesNotMatch(st, /capsSec\(\)/, '独立能力表已并入插件中心，不再重复渲染');
  assert.match(st, /HASH_ALIAS/);
  const dsh = fs.readFileSync(path.join(root, 'pages', 'datasource.html'), 'utf8');
  assert.match(dsh, /settings\.html#refresh/, '刷新组头部应链至设置页启用/超时配置');
});

test('dwsSessionOk: access token 过期但 refresh token 有效仍可刷新', () => {
  assert.equal(caps.dwsSessionOk(JSON.stringify({ authenticated: true, token_valid: false, refresh_token_valid: true })), true);
  assert.equal(caps.dwsSessionOk(JSON.stringify({ authenticated: true, token_valid: true, refresh_token_valid: false })), true);
  assert.equal(caps.dwsSessionOk(JSON.stringify({ authenticated: false, token_valid: false, refresh_token_valid: false })), false);
  assert.equal(caps.dwsSessionOk(JSON.stringify({ authenticated: true })), true);
  assert.equal(caps.dwsSessionOk('not json'), null);
});
