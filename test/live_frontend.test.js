'use strict';
/* live.js 前端数据层：get 透传/快照回落、force 序列化、徽标、bind 骨架与内联重试、schema 缓存。
 * 测法同 frontend_security：Node 里以 stub window 加载线上那份 assets/components/live.js；
 * T1.1 抽屉：core.js 纯函数（normCustBase/normCustValue）切源求值 + chips 条件源码断言。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = fp => fs.readFileSync(path.join(ROOT, fp), 'utf8');

function esc(s) {
  return (s == null ? '' : String(s)).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function fakeBridge(handlers) {
  const calls = [];
  return {
    calls,
    get(p, ms) { calls.push({ m: 'GET', p, ms }); return Promise.resolve(handlers.get ? handlers.get(p, ms) : { ok: true }); },
    post(p, b, ms) { calls.push({ m: 'POST', p, b, ms }); return Promise.resolve(handlers.post ? handlers.post(p, b) : { ok: true }); }
  };
}
function loadLive(globals, bridge) {
  global.window = Object.assign({ __OKR__: null, __PPL__: null, __CUST_PROFILES__: {}, __CUST_FETCHED_AT__: 0, addEventListener() {} }, globals || {});
  global.window.SA = { esc: esc, bridge: bridge };
  delete require.cache[require.resolve('../assets/components/live.js')];
  require('../assets/components/live.js');
  return global.window.SA.live; /* global.window 保留：live.js 快照回落按运行时 window 取值 */
}
const flush = () => new Promise(r => setTimeout(r, 0));

test('live.js：导出面完整（core.js 未加载时静默退出）', () => {
  const live = loadLive({}, fakeBridge({}));
  for (const k of ['get', 'revalidate', 'bind', 'watch', 'badgeHtml', 'schema', 'authorize', 'fmtAge']) {
    assert.equal(typeof live[k], 'function', 'SA.live.' + k);
  }
  global.window = {}; /* 无 SA：不抛错、不挂 live */
  delete require.cache[require.resolve('../assets/components/live.js')];
  require('../assets/components/live.js');
  assert.equal(global.window.SA, undefined);
});

test('watch：返回 stop 可停轮询', async () => {
  const live = loadLive({}, fakeBridge({ get: () => ({ ok: true, via: 'live', data: { n: 1 } }) }));
  const w = live.watch(fakeNode(), 'cust.overview', {}, () => 'x', { intervalMs: 50 });
  assert.equal(typeof w.stop, 'function');
  assert.equal(typeof w.refresh, 'function');
  await flush();
  w.stop();
  w.stop();
});

test('get：网关 ok 原样透传；args 序列化；revalidate 追加 force=1', async () => {
  const br = fakeBridge({ get: () => ({ ok: true, via: 'cache', at: '2026-10-11T00:00:00Z', ageMs: 1000, ttlMs: 60000, data: { x: 1 } }) });
  const live = loadLive({}, br);
  const r = await live.get('cust.overview');
  assert.equal(r.ok, true);
  assert.equal(r.via, 'cache');
  assert.deepEqual(r.data, { x: 1 });
  assert.equal(br.calls[0].p, '/live/cust.overview');

  await live.get('okr.mine', { executorWorkNo: '12345' });
  assert.equal(br.calls[1].p, '/live/okr.mine?executorWorkNo=12345');

  await live.revalidate('cust.base', { ecid: 'E1' });
  assert.equal(br.calls[2].p, '/live/cust.base?ecid=E1&force=1');
  await live.revalidate('cust.overview');
  assert.equal(br.calls[3].p, '/live/cust.overview?force=1');
});

test('get：桥离线 → 快照回落（okr.mine / ppl.myProjects），无快照如实失败', async () => {
  const br = fakeBridge({ get: () => ({ ok: false, offline: true, note: '本地桥未启动：终端运行 npm run bridge' }) });
  const OKR = { generatedAt: '2026-10-11T01:00:00Z', objectives: [{ title: 'O1' }] };
  const live = loadLive({ __OKR__: OKR }, br);
  const r = await live.get('okr.mine', { executorWorkNo: '12345' });
  assert.equal(r.ok, true);
  assert.equal(r.via, 'snapshot');
  assert.equal(r.data, OKR, '回落直接给快照全局本体');
  assert.match(r.note, /上次成功的结果/);
  assert.equal(r.code, 'offline', '记因：桥离线');

  const PPL = { fetchedAt: '2026-10-11T02:00:00Z', status: 'ok', rows: [{}] };
  const live2 = loadLive({ __PPL__: PPL }, br);
  const r2 = await live2.get('ppl.myProjects');
  assert.equal(r2.via, 'snapshot');
  assert.equal(r2.data, PPL);

  const live3 = loadLive({ __PPL__: { status: 'unconfigured', rows: [] } }, br);
  const r3 = await live3.get('ppl.myProjects');
  assert.equal(r3.ok, false, '空快照不硬凑');
  assert.equal(r3.via, 'offline');
});

test('get：401 need_auth → 有快照回落且 code 记因；无快照回 need_auth', async () => {
  const br = fakeBridge({ get: () => ({ ok: false, code: 'need_auth', note: 'oauth 未授权' }) });
  const OKR = { generatedAt: '2026-10-11T01:00:00Z', objectives: [{}] };
  const live = loadLive({ __OKR__: OKR }, br);
  const r = await live.get('okr.mine', { executorWorkNo: '1' });
  assert.equal(r.via, 'snapshot');
  assert.equal(r.code, 'need_auth');

  const live2 = loadLive({}, br);
  const r2 = await live2.get('okr.mine', { executorWorkNo: '1' });
  assert.equal(r2.ok, false);
  assert.equal(r2.via, 'need_auth');
  assert.match(r2.note, /oauth/);
});

test('get：cust.base / cust.value 快照按 ecid 匹配 __CUST_PROFILES__', async () => {
  const br = fakeBridge({ get: () => ({ ok: false, offline: true }) });
  const live = loadLive({
    __CUST_PROFILES__: { 'A公司': { ecid: 'E1', value: { sumScore: 88 } }, 'B公司': { org: { ecid: 'E2' } } },
    __CUST_FETCHED_AT__: 1790000000000
  }, br);
  const r1 = await live.get('cust.base', { ecid: 'E1' });
  assert.equal(r1.via, 'snapshot');
  assert.equal(r1.data.ecid, 'E1');
  const r2 = await live.get('cust.value', { ecid: 'E1' });
  assert.deepEqual(r2.data, { sumScore: 88 });
  const r3 = await live.get('cust.base', { ecid: 'E2' });
  assert.equal(r3.data.org.ecid, 'E2', 'org.ecid 兜底匹配');
  const r4 = await live.get('cust.base', { ecid: 'E9' });
  assert.equal(r4.ok, false, '无匹配客户不回落');
});

test('badgeHtml：via 色系与文案、age 人话化', () => {
  const live = loadLive({}, fakeBridge({}));
  const b1 = live.badgeHtml({ via: 'live' });
  assert.match(b1, /tag green/);
  assert.match(b1, />实时</);
  const b2 = live.badgeHtml({ via: 'cache', ageMs: 90000 });
  assert.match(b2, /tag green/);
  assert.match(b2, />稍早数据 · 1 分钟前</);
  const b3 = live.badgeHtml({ via: 'stale', ageMs: 120000 });
  assert.match(b3, /tag amber/);
  assert.match(b3, />稍早数据 · 2 分钟前</);
  const b4 = live.badgeHtml({ via: 'snapshot' });
  assert.match(b4, /tag amber/);
  assert.match(b4, />稍早数据</);
  const b5 = live.badgeHtml({ via: 'need_auth' });
  assert.match(b5, /tag red/);
  assert.match(b5, />待授权</);
  const b6 = live.badgeHtml({ via: 'offline' });
  assert.match(b6, /tag red/);
  assert.match(b6, />离线</);
  const titled = live.badgeHtml({ via: 'live', note: '上游慢' });
  assert.match(titled, /title="上游慢"/, 'note 进 title');
});

function fakeNode() {
  return {
    html: '',
    handlers: {},
    set innerHTML(v) { this.html = v; },
    get innerHTML() { return this.html; },
    addEventListener(type, fn) { this.handlers[type] = fn; }
  };
}

test('bind：骨架屏 → 渲染 + 徽标；失败内联错误行；渲染异常也兜住', async () => {
  const br = fakeBridge({ get: () => ({ ok: true, via: 'live', at: '2026-10-11T00:00:00Z', ageMs: 0, data: { hello: 1 } }) });
  const live = loadLive({}, br);
  const node = fakeNode(), badge = fakeNode();
  const seen = [];
  const h = live.bind(node, 'cust.overview', {}, (data, meta) => { seen.push({ data, meta }); return '<b>渲染' + data.hello + '</b>'; }, { badgeEl: badge, skel: 2 });
  assert.ok(h && typeof h.refresh === 'function');
  assert.match(node.html, /lv-skel/, '先出骨架');
  assert.match(node.html, /lv-skel-r/);
  await flush();
  assert.deepEqual(seen[0].data, { hello: 1 });
  assert.equal(seen[0].meta.via, 'live');
  assert.equal(node.html, '<b>渲染1</b>');
  assert.match(badge.html, /实时/);

  const node2 = fakeNode();
  const br2 = fakeBridge({ get: () => ({ ok: false, offline: true, note: '桥未启动' }) });
  const live2 = loadLive({}, br2);
  live2.bind(node2, 'dingtalk.recentDocs', {}, () => 'x');
  await flush();
  assert.match(node2.html, /lv-err/);
  assert.match(node2.html, /桥未启动/);
  assert.match(node2.html, /data-lv-retry/, '内联重试');

  const node3 = fakeNode();
  const live3 = loadLive({ __OKR__: { generatedAt: '', objectives: [{}] } }, fakeBridge({ get: () => ({ ok: false, offline: true }) }));
  live3.bind(node3, 'okr.mine', { executorWorkNo: '1' }, () => { throw new Error('页面渲染炸了'); });
  await flush();
  assert.match(node3.html, /渲染失败/, 'render 抛错兜成错误行');
  assert.match(node3.html, /页面渲染炸了/);
});

test('bind：need_auth 出「去授权」；点击走 /live/auth 后自动重试', async () => {
  const node = fakeNode();
  let authPosts = 0;
  let down = true;
  const br = fakeBridge({
    get: p => p === '/live/schema'
      ? { ok: true, entries: [{ id: 'okr.mine', via: ['mcp:okr-public'] }] }
      : (down ? { ok: false, code: 'need_auth', note: 'oauth 未授权' } : { ok: true, via: 'live', data: { v: 1 } }),
    post: p => { authPosts++; assert.equal(p, '/live/auth'); return { ok: true }; }
  });
  const live = loadLive({}, br);
  live.bind(node, 'okr.mine', { executorWorkNo: '1' }, d => '<i>' + d.v + '</i>', { badgeEl: fakeNode() });
  await flush();
  assert.match(node.html, /data-lv-auth/, 'need_auth 出授权按钮');

  const authBtn = { hasAttribute: k => k === 'data-lv-auth', disabled: false, textContent: '' };
  node.handlers.click({ target: { closest: () => authBtn } });
  for (let i = 0; i < 6; i++) await flush();
  assert.equal(authPosts, 1, '点击授权恰好 POST /live/auth 一次');
});

test('schema：会话内缓存一次；authorize 走 POST /live/auth', async () => {
  const br = fakeBridge({ get: () => ({ ok: true, entries: [{ id: 'okr.mine', via: ['mcp:okr-public'] }] }) });
  const live = loadLive({}, br);
  const s1 = await live.schema();
  assert.equal(s1.entries[0].id, 'okr.mine');
  await live.schema();
  assert.equal(br.calls.filter(c => c.p === '/live/schema').length, 1, 'schema 结果缓存');
  const a = await live.authorize('okr-public');
  assert.equal(a.ok, true);
  assert.equal(br.calls.some(c => c.m === 'POST' && c.p === '/live/auth'), true);
  const none = await live.authorize(null);
  assert.equal(none.ok, false, '未识别连接器直接拒绝');
});

/* ---------------- T1.1 客户画像抽屉按需 ECID ---------------- */

function extractCoreFn(name, deps) {
  const src = read('assets/components/core.js');
  const m = src.match(new RegExp('function ' + name + '\\([\\s\\S]*?\\n  \\}'));
  assert.ok(m, 'core.js 中存在 ' + name);
  return new Function(...Object.keys(deps || {}), 'return (' + m[0] + ');')(...Object.values(deps || {}));
}

test('T1.1：normCustBase/normCustValue 吃 live 原文（snake_case / {data} 包裹）', () => {
  const unwrap = extractCoreFn('unwrapData');
  const normBase = extractCoreFn('normCustBase', { unwrapData: unwrap });
  const normValue = extractCoreFn('normCustValue', { unwrapData: unwrap });

  assert.deepEqual(normBase({ success: true, data: { orgName: 'X公司', socialCreditCode: '91330100', entStatus: '存续', regCap: 1000, junk: 1 } }),
    { orgName: 'X公司', socialCreditCode: '91330100', orgType: '', entStatus: '存续', esDate: '', regCap: '1000', entAddress: '' }, '{data} 包裹剥壳');
  assert.equal(normBase({ orgName: 'Y公司' }).orgName, 'Y公司', '裸对象直接用');
  assert.equal(normBase(null).orgName, '');

  const v1 = normValue({ sum_score: '88.5', latentScore: '70', fin_round: 'round-b', layerLabel: 'TKA', layerDesc: '分层说明文本' });
  assert.equal(v1.sumScore, 88.5, 'snake_case sum_score → camelCase 数值');
  assert.equal(v1.finRound, 'round-b');
  assert.equal(v1.layerLabel, 'TKA');
  const v2 = normValue({ sumScore: 90 });
  assert.equal(v2.sumScore, 90, 'camelCase 兼容（快照同形）');
  assert.equal(normValue({}).sumScore, null);
});

test('T1.1：chips 以 custOpenable 判定（画像∪池），抽屉接 cust.base/cust.value', () => {
  const core = read('assets/components/core.js');
  assert.match(core, /function custOpenable\(key\)/);
  assert.match(core, /__CUST_POOL__[\s\S]{0,120}custOpenable|custOpenable[\s\S]{0,200}__CUST_POOL__/);
  assert.match(core, /custLivePatch\(ecid/, 'openCust 收尾必须触发 live 补丁');
  assert.match(core, /'cust\.base'/);
  assert.match(core, /'cust\.value'/);
  assert.match(core, /custOpenable: custOpenable/, '挂到 SA 导出供各页复用');

  /* 客户 chip 已下沉到原子组件：判定与降级都在 atoms.js，页面只调 SA.atom.custChip */
  const atoms = read('assets/components/atoms.js');
  assert.match(atoms, /S\.custOpenable\(key\)/, '原子组件用 custOpenable 判定可点性');
  assert.match(atoms, /cchip na/, '非池客户 chips 保持 .na（无 ECID 不可拉）');
  assert.match(read('assets/models/atoms-model.js'), /function custChip\(key, opts\)/);
  const home = read('assets/pages/home.js');
  assert.match(home, /S\.atom\.custChip\(name/, '驾驶舱 chip 走原子组件');
  const lifecycle = read('assets/pages/lifecycle.js');
  assert.match(lifecycle, /S\.atom\.custChip\(key/, '生命周期 chip 走原子组件');
  const cases = read('assets/pages/cases.js');
  assert.match(cases, /S\.atom\.caseCard|S\.atom\.custChip/, '案例页渲染走原子组件');
});

/* ---------------- T1.2 OKR 实时基线：normLive / baseVal / liveDrift ----------------
 * okr.js 为 IIFE，纯函数切源求值（同 extractCoreFn 模式）；
 * LIVE/snapVal 以参数注入，验证对账基线的优先级与 gone 语义。 */
function extractOkrFn(name, deps) {
  const src = read('assets/pages/okr.js');
  const m = src.match(new RegExp('function ' + name + '\\([\\s\\S]*?\\n  \\}'));
  assert.ok(m, 'okr.js 中存在 ' + name);
  return new Function(...Object.keys(deps || {}), 'return (' + m[0] + ');')(...Object.values(deps || {}));
}

test('T1.2：normLive 吃 okr-public 包裹/裸数组/快照形状，垃圾输入 → null', () => {
  const normLive = extractOkrFn('normLive');
  const kr = { id: 'kr1', title: 'KR 标题', weight: 16, krNumIndex: { targetValue: '7.4', unit: '亿' } };
  const wrapped = { success: true, result: { objectives: [{ id: 'o1', title: 'O 标题', description: 'O 描述', weight: 100, krs: [kr] }] } };
  const r1 = normLive(wrapped);
  assert.equal(r1.length, 1);
  assert.deepEqual(r1[0], { id: 'o1', title: 'O 标题', desc: 'O 描述', weight: 100, krs: [{ id: 'kr1', title: 'KR 标题', weight: 16, indicator: { targetValue: '7.4', unit: '亿' } }] });
  const r2 = normLive([{ id: 'o2', title: 'x', description: '', weight: 10, keyResults: [{ id: 'k2', title: 'y', weight: 10, indicator: { targetValue: '1', unit: '个' } }] }]);
  assert.equal(r2[0].desc, '', '裸数组 + desc 兼容');
  assert.deepEqual(r2[0].krs[0].indicator, { targetValue: '1', unit: '个' }, '快照 keyResults/indicator 形状兼容');
  assert.equal(normLive({ success: false }), null, '无 objectives → null');
  assert.equal(normLive(null), null);
  const r3 = normLive([{ id: 'o3', title: 't', weight: 5, krs: [{ id: 'k3', title: 'x', weight: 5, krNumIndex: null }] }]);
  assert.equal(r3[0].krs[0].indicator, null, 'krNumIndex null → 无指标');
});

test('T1.2：baseVal 对账基线——实时优先、目标消失 → gone、字段缺回落快照', () => {
  const SNAP = {
    objectives: [{
      id: 'o1', title: '快照O标题', desc: '', weight: 100,
      keyResults: [{ id: 'k1', title: '快照KR标题', weight: 16, indicator: { targetValue: '7.4', unit: '亿' } }]
    }]
  };
  const snapVal = (oId, krId, field) => {
    const o = SNAP.objectives.filter(x => x.id === oId)[0];
    if (!o) return undefined;
    if (!krId) return field === 'title' ? o.title : field === 'desc' ? o.desc : field === 'weight' ? o.weight : undefined;
    const k = o.keyResults.filter(x => x.id === krId)[0];
    if (!k) return undefined;
    if (field === 'title') return k.title;
    if (field === 'weight') return k.weight;
    if (field === 'targetValue' || field === 'unit') return (k.indicator || {})[field];
    return undefined;
  };
  const src = read('assets/pages/okr.js');
  const lnSrc = src.match(/function liveNode\([\s\S]*?\n  \}/)[0];
  const lvSrc = src.match(/function liveVal\([\s\S]*?\n  \}/)[0];
  const bvSrc = src.match(/function baseVal\([\s\S]*?\n  \}/)[0];

  /* ① 无实时基线：回落快照 */
  const F1 = new Function('LIVE', 'snapVal', lnSrc + '\n' + lvSrc + '\n' + bvSrc + '\nreturn { baseVal };')(null, snapVal);
  assert.equal(F1.baseVal('o1', 'k1', 'title'), '快照KR标题', '无 LIVE → 快照');

  /* ② 实时基线在且值不同：实时优先 */
  const LIVE2 = [{ id: 'o1', title: '实时O标题', desc: '', weight: 100, krs: [{ id: 'k1', title: '实时KR标题', weight: 20, indicator: { targetValue: '9', unit: '亿' } }] }];
  const F2 = new Function('LIVE', 'snapVal', lnSrc + '\n' + lvSrc + '\n' + bvSrc + '\nreturn { baseVal };')(LIVE2, snapVal);
  assert.equal(F2.baseVal('o1', 'k1', 'title'), '实时KR标题', '实时优先');
  assert.equal(F2.baseVal('o1', 'k1', 'weight'), 20);
  assert.equal(F2.baseVal('o1', null, 'title'), '实时O标题');

  /* ③ 编辑目标已不在 CRD：undefined → syncStats 计 gone */
  const LIVE3 = [{ id: 'oX', title: 'x', desc: '', weight: 1, krs: [] }];
  const F3 = new Function('LIVE', 'snapVal', lnSrc + '\n' + lvSrc + '\n' + bvSrc + '\nreturn { baseVal };')(LIVE3, snapVal);
  assert.equal(F3.baseVal('o1', 'k1', 'title'), undefined, 'O 不在实时基线 → gone');

  /* ④ 目标在但 krNumIndex 已删：该字段回落快照（写前 dry-run 兜底） */
  const LIVE4 = [{ id: 'o1', title: '实时O标题', desc: '', weight: 100, krs: [{ id: 'k1', title: '实时KR标题', weight: 20, indicator: null }] }];
  const F4 = new Function('LIVE', 'snapVal', lnSrc + '\n' + lvSrc + '\n' + bvSrc + '\nreturn { baseVal };')(LIVE4, snapVal);
  assert.equal(F4.baseVal('o1', 'k1', 'targetValue'), '7.4', '字段缺 → 回落快照');
  assert.equal(F4.baseVal('o1', 'k1', 'title'), '实时KR标题', '其余字段仍实时');
});

test('T1.2：liveDrift 差异计数（变更/新增/快照多出）', () => {
  const src = read('assets/pages/okr.js');
  const dSrc = src.match(/function liveDrift\([\s\S]*?\n  \}/)[0];
  const OKR = { objectives: [
    { id: 'o1', title: 'O旧标题', desc: '', weight: 100, keyResults: [
      { id: 'k1', title: 'KR旧标题', weight: 16, indicator: { targetValue: '7.4', unit: '亿' } },
      { id: 'k2', title: '将删除', weight: 5, indicator: null }] },
    { id: 'oOld', title: '快照多出', desc: '', weight: 10, keyResults: [] }
  ] };
  const LIVE = [
    { id: 'o1', title: 'O新标题', desc: '', weight: 100, krs: [
      { id: 'k1', title: 'KR旧标题', weight: 16, indicator: { targetValue: '9', unit: '亿' } },
      { id: 'kNew', title: 'CRD新增', weight: 10, indicator: null }] },
    { id: 'oNew', title: 'CRD新增O', desc: '', weight: 20, krs: [] }
  ];
  const fn = new Function('LIVE', 'OKR', dSrc + '\nreturn liveDrift;')(LIVE, OKR);
  const d = fn();
  assert.equal(d.diff, 2, 'O标题变 + KR目标值变（单位未变不计）');
  assert.equal(d.add, 2, 'kNew + oNew');
  assert.equal(d.gone, 2, 'k2 + oOld');
  const same = new Function('LIVE', 'OKR', dSrc + '\nreturn liveDrift;')([
    { id: 'o1', title: 'O旧标题', desc: '', weight: 100, krs: [{ id: 'k1', title: 'KR旧标题', weight: 16, indicator: { targetValue: '7.4', unit: '亿' } }, { id: 'k2', title: '将删除', weight: 5, indicator: null }] },
    { id: 'oOld', title: '快照多出', desc: '', weight: 10, krs: [] }
  ], OKR);
  const d0 = same();
  assert.equal(d0.diff + d0.add + d0.gone, 0, '一致 → 全零');
});

test('T1.2：okr 页接线源码断言（live 条挂载 / syncStats 走 baseVal / need_auth 人工授权不自动续期）', () => {
  const src = read('assets/pages/okr.js');
  assert.match(src, /bind\(el, 'okr\.mine', \{ executorWorkNo: wn \}/, 'bind okr.mine 带工号');
  assert.match(src, /S\.loadLive\(\)\.then\(function \(\) \{ mountLiveBar\(\); \}\)/, '桥在线才动态加载 live.js 并挂载');
  assert.match(src, /const cur = baseVal\(e\.oId, e\.krId, e\.field\)/, 'syncStats 用对账基线');
  assert.match(src, /对账基线：/, '编辑条标注基线来源');
  assert.match(src, /data-lv-auth/, '快照回落 + need_auth 时保留「去授权」入口');
  const html = read('pages/okr.html');
  assert.match(html, /id="okrLiveBar"/, 'okr.html 有实时基线条挂载点');
  const gw = read('scripts/lib/live/index.js');
  assert.match(gw, /\{ \[ch\.paramKey\]: args \}/, '网关 paramKey 包裹（constArgs 留顶层）');
});

/* ---------------- T1.3 PPL 管线 / 客户盘面总览 ----------------
 * core.js 纯函数切源求值（同 extractCoreFn 模式）；pplPipeHtml 组合依赖注入。 */
function grabCore(name) {
  const src = read('assets/components/core.js');
  const m = src.match(new RegExp('function ' + name + '\\([\\s\\S]*?\\n  \\}'));
  assert.ok(m, 'core.js 中存在 ' + name);
  return m[0];
}

test('T1.3：bizErrHtml 识别 MCP 载荷业务错误（SSO 失效如实呈现）', () => {
  const bizErr = new Function('esc', 'return (' + grabCore('bizErrHtml') + ');')(esc);
  const msg = 'SSO 登录态失效 (登录挑战页): https://olap.devata.example.com/xxx —— 请在 Chrome 中打开/刷新鲲鹏 CRM 页面后重试';
  const h = bizErr({ ok: false, error: 'api', message: msg });
  assert.match(h, /上游业务错误/);
  assert.match(h, /SSO 登录态失效/);
  assert.match(h, /Chrome/);
  assert.equal(bizErr({ ok: true, orgName: 'x' }), '', '正常载荷不误报');
  assert.equal(bizErr(null), '');
  assert.equal(bizErr({ ok: false, message: '' }), '', '无 message 不误报');
});

test('T1.3：normPplRows 兼容鲲鹏 rows / crs 列表 / 包络 / 裸数组', () => {
  const norm = new Function('return (' + grabCore('normPplRows') + ');')();
  const r1 = norm({ rows: [{ projectName: 'FY27Q3-示例客户丙动力-千问办公', projectId: 202610003748, customerName: '示例客户丙股份有限公司', cid: 35936015, projectStageNameCn: '潜在商机', projectPrice: 1200000, expectedGaapStartDate: '2026-12-01' }] });
  assert.deepEqual(r1, [{ projectId: 202610003748, projectName: 'FY27Q3-示例客户丙动力-千问办公', customerName: '示例客户丙股份有限公司', cid: '35936015', stage: '潜在商机', price: 1200000, due: '2026-12-01' }]);
  const r2 = norm({ data: { list: [{ bpid: 9, bpName: '项目B', custName: '客户B', cid: 7 }] } });
  assert.equal(r2[0].projectName, '项目B');
  assert.equal(r2[0].customerName, '客户B');
  assert.equal(norm([{ projectName: 'x', cid: 1 }])[0].cid, '1', '裸数组');
  assert.equal(norm({ success: false }), null, '无行键 → null');
  assert.equal(norm(null), null);
});

test('T1.3：pplPipeHtml——cid 精确映射 / 名称包含回退 / 空 / 业务错误 / 形状解析失败', () => {
  const src = grabCore('bizErrHtml') + '\n' + grabCore('normPplRows') + '\n' + grabCore('pplCidMap') + '\n' + grabCore('pplPipeHtml');
  const deps = {
    S: { wan: n => String(n / 10000) },
    window: { __PPL__: { rows: [{ cid: 35936015, poolName: '示例客户丙股份有限公司' }, { cid: 42, poolName: '示例信息产业股份有限公司' }] } },
    CUST_SHORT: { '示例客户丙股份有限公司': '示例客户丙动力', '示例信息产业股份有限公司': '示例现代' },
    cdLi: (d, t) => '<li>' + d + ' [' + t + ']</li>',
    esc: s => String(s)
  };
  const mk = () => new Function(...Object.keys(deps), src + '\nreturn { pplPipeHtml, normPplRows, bizErrHtml };')(...Object.values(deps));
  const P = mk();

  const liveRows = { rows: [
    { projectName: 'FY27Q3-示例客户丙动力-千问办公', projectId: 202610003748, customerName: '示例客户丙股份有限公司', cid: 35936015, projectStageNameCn: '潜在商机', projectPrice: 1200000 },
    { projectName: '别的客户项目', projectId: 2, customerName: '无关公司', cid: 999, projectStageNameCn: '技术方案', projectPrice: 0 }
  ] };
  const h1 = P.pplPipeHtml('示例客户丙动力', liveRows);
  assert.match(h1, /FY27Q3-示例客户丙动力-千问办公/, 'cid 映射命中');
  assert.match(h1, /潜在商机/);
  assert.doesNotMatch(h1, /别的客户项目/, '他人项目不串');
  assert.match(h1, /120 万/, '金额呈现');

  const h2 = P.pplPipeHtml('某短名', { rows: [{ projectName: '回退命中项目', customerName: '包含某短名全称的公司', cid: 5 }] });
  assert.match(h2, /回退命中项目/, '无 cid 映射 → 名称包含回退');

  const h3 = P.pplPipeHtml('示例客户丙动力', { rows: [{ projectName: '无关', customerName: '无关公司', cid: 999 }] });
  assert.match(h3, /实时检索无该客户项目/);
  assert.match(h3, /在管项目 1 个/);

  assert.match(P.pplPipeHtml('示例客户丙动力', { ok: false, message: 'SSO 登录态失效' }), /上游业务错误/, '业务错误优先');
  assert.match(P.pplPipeHtml('示例客户丙动力', { foo: 1 }), /形状无法解析/, '垃圾输入如实展示');
});

test('T1.3：overviewHtml 未知形状键直呈 + 已知键翻译', () => {
  const oh = new Function('esc', 'unwrapData', 'return (' + grabCore('overviewHtml') + ');')(esc, d => (d && d.data && typeof d.data === 'object' ? d.data : d));
  const h = oh({ ok: true, data: { total: 62, yesterdayGaap: '12.3万', nested: { a: 1 }, empty: '' } });
  assert.match(h, /客户数 62/, 'total → 客户数');
  assert.match(h, /昨日 GAAP 12.3万/, '已知键翻译');
  assert.doesNotMatch(h, /nested/, '对象值不呈现');
  assert.match(oh({ fooBar: 1 }), /fooBar 1/, '未知键直呈');
});

test('T1.3：接线源码断言（registry ppl.custPipe / 抽屉管线分区 / customers 总览条）', () => {
  const reg = read('scripts/lib/live/registry.js');
  assert.match(reg, /id: 'ppl\.custPipe'/, 'registry 有 ppl.custPipe 面');
  assert.match(reg, /kunpeng_project_search/, '走鲲鹏检索通道');
  const core = read('assets/components/core.js');
  assert.match(core, /cd-sec-ppl/, '抽屉有管线挂载点');
  assert.match(core, /'ppl\.custPipe', \{ customer: key \}/, 'bind 传客户短名');
  assert.match(core, /bizErrHtml\(r\.data\)/, 'T1.1 快照静默路径也过业务错误识别');
  assert.match(core, /insertAdjacentHTML\('afterbegin', err\)/, '业务错误保留快照内容（注记置顶，不整段替换）');
  const cust = read('assets/pages/lifecycle.js');
  assert.match(cust, /bind\(el, 'cust\.overview'/, '客户盘面（生命周期 D 阶段）bind 总览面');
  assert.match(cust, /S\.bizErrHtml\(d\) \|\| S\.overviewHtml\(d\)/, '总览渲染含业务错误识别');
  assert.match(cust, /id="custLiveBar"/, '客户盘面有实时条挂载点');
});

test('T1.4：/freshness 桥端（快照 mtime + live-cache 年龄 + busy）', () => {
  const bridge = read('scripts/bridge.js');
  assert.match(bridge, /function freshnessView/, '桥有 freshness 视图');
  assert.match(bridge, /case 'GET \/freshness':/, '/freshness 路由');
  assert.match(bridge, /SNAPSHOT_FILES\.map/, '快照清单来自 userspace（与隔离口径一致）');
  const cache = read('scripts/lib/live/cache.js');
  assert.match(cache, /list\(\)/, '缓存层有 list()');
  assert.match(cache, /decodeURIComponent/, '文件名还原缓存 key');
});

test('T1.4：顶部新数据横幅（点击加载，不自动重渲染）', () => {
  const core = read('assets/components/core.js');
  assert.match(core, /function initNewDataBanner/, 'core 有横幅初始化');
  assert.match(core, /bridgeReq\('GET', '\/freshness'/, '轮询 /freshness');
  assert.match(core, /performance\.timeOrigin/, '基线用页面导航起点');
  assert.match(core, /id = 'topNew'/, '横幅挂载点 #topNew');
  assert.match(core, /btn\.onclick = function \(\) \{ location\.reload\(\); \}/, '点击整页加载');
  assert.match(core, /setInterval\(pollFreshness, 60000\)/, '60s 轮询');
  assert.match(core, /visibilitychange/, '页签转可见补查');
  assert.match(core, /if \(NEW\.busy && !busy && !NEW\.shown\)/, 'refresh 收尾补一拍');
  assert.doesNotMatch(core, /initNewDataBanner[\s\S]{0,400}location\.reload\(\)(?![\s\S]{0,200}onclick)/, '初始化路径不自动 reload');
  assert.match(core, /initNewDataBanner\(\);\n      DM\.init\(\);\n      if \(pageInit\)/, 'boot 内接线（演示模式已模块化，经 DM 桥接回调）');
});

test('T2.2：/events SSE 桥端（X-Open-Workbench 豁免 + bus 扇出 + 消费者监督者）', () => {
  const bridge = read('scripts/bridge.js');
  assert.match(bridge, /url === '\/events'/, '桥有 /events 路由');
  assert.match(bridge, /EventSource 无法携带自定义头[\s\S]{0,120}豁免 X-Open-Workbench/, '豁免原因在案');
  /* 豁免必须在 X-Open-Workbench 全局检查之前（顺序敏感） */
  const evIdx = bridge.indexOf("url === '/events'");
  const hdrIdx = bridge.indexOf("req.headers['x-open-workbench'] !== '1'");
  assert.ok(evIdx > 0 && hdrIdx > evIdx, '/events 分支先于 X-Open-Workbench 检查');
  assert.match(bridge, /bus\.emit\('im-event'/, '宿主事件进总线');
  assert.match(bridge, /onEvent: \(ev, meta\) => bus\.emit\('im-event', \{ at: meta\.at, file: meta\.file \}\)/, 'SSE 只出元数据，不透传消息正文');
  assert.match(bridge, /onStatus: st => bus\.emit\('host-status'/, '宿主状态迁移进总线');
  assert.match(bridge, /consumer: consumer\.state\(\)/, '/freshness 带消费者状态');
  assert.match(bridge, /evhost\.start\(\);\n  consumer\.start\(\);/, '监听后拉起宿主与消费者');
  /* 三个退出钩子共用 stopAll：SIGTERM 是 launchd 停桥走的路径，漏停任一 worker 都会留下孤儿子进程。
   * 此前 SIGTERM/exit 两个钩子漏了 wxSync.stop()，收敛成 stopAll 后三个钩子口径一致。
   * 断言不写死 worker 名单，而是从源码里把 `require('./lib/live/*').create(` 的实例变量全捞出来逐个核对——
   * 写死名单的话，新加 worker 时这条断言只会变成「必须记得来改测试」，拦不住真正的漏停。 */
  const stopLine = (bridge.match(/const stopAll = \(\) => \{[^}]*\};/) || [''])[0];
  assert.ok(stopLine, '找不到 stopAll');
  const workers = [];
  const re = /const (\w+) = require\('\.\/lib\/live\/[\w.]+'\)\.create\(\{/g;
  let mm;
  while ((mm = re.exec(bridge))) workers.push(mm[1]);
  assert.ok(workers.length >= 8, '常驻 worker 数量异常，正则可能失配：' + workers.join(','));
  for (const w of workers) {
    assert.ok(stopLine.indexOf(w + '.stop()') >= 0, 'stopAll 漏停 worker：' + w);
  }
  for (const sig of ['SIGINT', 'SIGTERM', 'exit']) {
    assert.match(bridge, new RegExp("process\\.on\\('" + sig + "', \\(\\) => \\{ stopAll\\(\\); cleanupPid\\(\\);"), sig + ' 钩子须经 stopAll 停 worker 并清 pid');
  }
  assert.match(bridge, /taskAi: taskAi\.state\(\)/, '/events hello 带任务标题提炼状态');
  assert.match(bridge, /dttask: dttask\.state\(\)/, '/freshness 与 /events hello 带台账上推状态');
  assert.match(bridge, /OW_TASK_AI=off 关停/, '桥启动日志说明任务提炼开关');
  assert.match(bridge, /OW_DTTASK=off 关停/, '桥启动日志说明台账上推开关');
  assert.match(bridge, /today: todayScan\.state\(\)/, '/freshness 与 /events hello 带当日扫描状态');
  assert.match(bridge, /busyFn: \(\) => BUSY/, '当日扫描在长任务期间让路');
  assert.match(bridge, /'live', 'freshness', 'stale', 'events', 'worklog-live', 'pick-dir'\]/, 'ACTIONS 白名单收录 events/worklog-live/pick-dir');
  assert.match(bridge, /worklogLive: wlive\.state\(\)/, '/freshness 带本地工作 LIVE 采集状态');
  assert.match(bridge, /OW_WORKLOG_LIVE=off/, '桥启动日志说明 LIVE 采集开关');
  const wlvm = read('scripts/lib/live/workloglive.js');
  assert.match(wlvm, /worklog_live\.js/, 'LIVE 管理器监督对象是 worklog_live.js');
  assert.match(wlvm, /worklog-live-status\.json/, 'LIVE 状态读脚本自落盘状态文件');
  const wliv = read('tools/fetch/worklog_live.js');
  assert.match(wliv, /session_index\.jsonl/, 'LIVE 采集含 Codex 会话索引');
  assert.match(wliv, /scanInstances/, 'LIVE 实例自动扫描发现');
  assert.match(wliv, /--watch/, 'LIVE 支持常驻监听模式');
  assert.match(wliv, /worklog_collect\.js/, 'LIVE 复用 collect 采集口径（sourceKey 同形）');
  const wfHtml = read('pages/workflow.html');
  assert.match(wfHtml, /\..\/data\/worklog-live\.js/, 'workflow 页挂 LIVE 快照');
  assert.match(wfHtml, /id="wfLive"/, 'workflow 页有 LIVE 待复核区容器');
  const wfJs = read('assets/pages/workflow.js');
  assert.match(wfJs, /renderLive/, 'workflow 页渲染 LIVE 区');
  const bus = read('scripts/lib/live/bus.js');
  assert.match(bus, /text\/event-stream/, 'SSE Content-Type');
  assert.match(bus, /: ping/, '心跳注释行');
  const consumer = read('scripts/lib/live/consumer.js');
  assert.match(consumer, /dingtalk_realtime_todo\.js/, '监督对象是消费者脚本');
  assert.match(consumer, /'watch'/, 'watch 子命令');
  assert.match(consumer, /OW_EVENTS_HOST/, '环境开关覆盖消费者');
  const host = read('scripts/lib/live/host.js');
  assert.match(host, /onStatus\(hostStatus\)/, 'host.js 状态回调出口');
});

test('T2.2：前端 SSE 单例 + 钉钉页 LIVE 徽标（点击加载，不自动重载）', () => {
  const live = read('assets/components/live.js');
  assert.match(live, /function eventsReady/, 'live.js 有 SSE 入口');
  assert.match(live, /new EventSource\(st\.base \+ '\/events'\)/, '桥 base 上建 EventSource');
  assert.match(live, /S\.bridge\.ping\(\)/, '等桥探针就绪再建连');
  assert.match(live, /eventsReady: eventsReady/, 'API 出口');
  const page = read('assets/pages/dingtalk.js');
  assert.match(page, /function renderLiveBadge/, '钉钉页有徽标渲染');
  assert.match(page, /addEventListener\('im-event'/, '订阅 im-event');
  assert.match(page, /addEventListener\('host-status'/, '订阅 host-status');
  assert.match(page, /getElementById\('dt-live-new'\)/, '新事件提示挂载点');
  assert.match(page, /btn\.onclick = function \(\) \{ location\.reload\(\); \}/, '点击才整页加载');
  assert.match(page, /document\.getElementById\('dt-live-new'\)\) return/, '有新事件提示时状态不降级覆盖');
  assert.match(page, /initLive\(\);/, 'boot 内接线');
  const html = read('pages/dingtalk.html');
  assert.match(html, /id="dt-live"/, 'dingtalk.html 有徽标挂载点');
});

/* ---------------- 注册面防漂移（快照兜底语义统一） ----------------
 * registry 声明与消费侧三表对齐（registry.js 头注释五步 checklist 的机器兜底）：
 *   ① defaults() 每个面必须有页面/抽屉层消费方（bind / get / 软补丁），「注册但无人用」变红；
 *   ② live.js 的 SNAPSHOT 快照回落映射必须 ⊆ registry 已注册面，「映射幽灵面」变红；
 *   ③ 新接线（ppl.myProjects → lifecycle、dingtalk.recentDocs → dingtalk）源码断言，
 *      含 ping 门禁（file:// 纯快照阅读模式不出现实时区块）与归一/业务错误呈现。 */
function frontendSources() {
  const pages = fs.readdirSync(path.join(ROOT, 'assets/pages'))
    .filter(f => f.endsWith('.js')).map(f => 'assets/pages/' + f);
  /* 只查消费层：core.js（抽屉软补丁）+ pages/*.js；live.js 的 SNAPSHOT 映射不算页面消费 */
  return ['assets/components/core.js'].concat(pages).map(read).join('\n');
}

test('防漂移：registry 每个面都有页面/抽屉层消费方（无消费方不进 registry）', () => {
  const reg = require('../scripts/lib/live/registry.js');
  const ids = reg.defaults().map(e => e.id);
  assert.equal(ids.length, 7, '当前目录 7 面；新增面须同步更新本计数并补消费方');
  const frontend = frontendSources();
  for (const id of ids) {
    assert.ok(frontend.indexOf("'" + id + "'") >= 0,
      id + ' 无页面消费方（bind/get/软补丁）——要么接线，要么别注册（蓝图 P3 纪律）');
  }
});

test('防漂移：SNAPSHOT 快照回落映射 ⊆ registry 已注册面', () => {
  const reg = require('../scripts/lib/live/registry.js');
  const ids = new Set(reg.defaults().map(e => e.id));
  const src = read('assets/components/live.js');
  const m = src.match(/const SNAPSHOT = \{[\s\S]*?\n  \};/);
  assert.ok(m, 'live.js SNAPSHOT 映射表存在');
  const mapped = [...m[0].matchAll(/'([A-Za-z][A-Za-z0-9.]+)':\s*function/g)].map(x => x[1]);
  assert.ok(mapped.length >= 4, '当前回落 4 面：okr.mine / ppl.myProjects / cust.base / cust.value');
  for (const id of mapped) assert.ok(ids.has(id), 'SNAPSHOT 映射了未注册面：' + id);
});

test('接线源码断言：lifecycle 实时基线（ppl.myProjects）与 dingtalk 最近文档（recentDocs）', () => {
  const lc = read('assets/pages/lifecycle.js');
  assert.match(lc, /const PPL_ARGS = \{ pageSize: '50' \}/, '参数与网关缓存 key 一致');
  assert.match(lc, /S\.live\.get\('ppl\.myProjects', PPL_ARGS, \{ timeoutMs: 35000 \}\)/, 'lifecycle 拉取 ppl.myProjects');
  assert.match(lc, /S\.live\.revalidate\('ppl\.myProjects', PPL_ARGS\)/, '重试走 revalidate（force 跳过网关缓存）');
  assert.match(lc, /S\.live\.serverOf\('ppl\.myProjects'\)/, '去授权前先经 serverOf 识别连接器');
  assert.match(lc, /S\.normPplRows\(r\.data\)/, '归一复用 core.js normPplRows');
  assert.match(lc, /S\.bizErrHtml\(r\.data\)/, '业务错误如实呈现');
  assert.match(lc, /同名对照/, '跨系统口径只做同名对照，不做精确漂移断言');
  assert.match(lc, /S\.bridge\.ping\(\)\.then\(function \(on\) \{\n      if \(!on\) return;\n      S\.loadLive\(\)\.then\(function \(live\) \{\n        mountPplLive\(\);\n        initCrsEvents\(live\);/, 'ping 门禁：桥在线才挂载（并接 CRS 队列 SSE）');
  assert.match(read('pages/lifecycle.html'), /class="lv-dock" id="pplLiveBar" hidden/, 'lifecycle.html 悬浮角标挂载点（默认隐藏）');

  const dt = read('assets/pages/dingtalk.js');
  assert.match(dt, /bind\(el, 'dingtalk\.recentDocs', \{\}/, 'dingtalk bind recentDocs');
  assert.match(dt, /recentItems/, '吃实测载荷形状 recentItems');
  assert.match(dt, /S\.safeUrl\(it\.docUrl\)/, '外链走 safeUrl 白名单');
  assert.match(dt, /S\.bridge\.ping\(\)\.then\(function \(on\) \{\n      BRIDGE_ON = !!on;\n      renderToday\(\);[^\n]*\n      if \(!on\) return;\n      mountRecentDocs\(\);/, 'ping 门禁：桥在线才挂载（当日活跃区块据桥在离线重判陈旧原因）');
  assert.match(dt, /es\.addEventListener\('today-active'/, '当日活跃经 SSE 局部重渲染，不整页刷新');
  assert.match(dt, /\.\.\/data\/dingtalk-today\.js/, '页面重读当日快照脚本');
  assert.match(read('pages/dingtalk.html'), /id="dtRecentDocs"/, 'dingtalk.html 挂载点');
});
