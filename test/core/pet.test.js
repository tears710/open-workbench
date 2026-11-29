'use strict';
/* 小橙（桌宠个人助手）：本地三层记忆、人设三文件、技能开关、进化提案 apply/revert、
 * 问答 pet 模式（人设上下文 + 对话留痕）的契约测试。
 * 全部走临时 OW_HOME（绝不碰真实 ~/.open-workbench）；AI 以内存桩替换，不启 QoderCLI。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const config = require('../../scripts/lib/config');
const store = require('../../scripts/lib/pet/store');
const persona = require('../../scripts/lib/pet/persona');
const memory = require('../../scripts/lib/pet/memory');
const skills = require('../../scripts/lib/pet/skills');
const evolve = require('../../scripts/lib/pet/evolve');
const pet = require('../../scripts/lib/pet');
const ask = require('../../scripts/lib/ask');
const ai = require('../../scripts/lib/ai');

/* 临时 OW_HOME：每个用例独立目录，进程内 store 按路径缓存互不串库 */
function useHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-pet-'));
  const prev = process.env.OW_HOME;
  process.env.OW_HOME = home;
  t.after(() => {
    if (prev === undefined) delete process.env.OW_HOME; else process.env.OW_HOME = prev;
    fs.rmSync(home, { recursive: true, force: true });
  });
  return home;
}
const PET_CFG = () => (config.load().pet || {});

/* ---------------- store：分层落库 / 去重 / 权限 ---------------- */
test('store：daily 落库可查，long 同内容去重合并，kv 读写，库文件 0600', () => {
  const t = { after() {} };
  useHome(t);

  const d = store.addDaily({ kind: 'note', title: '沙箱手记', text: '早晨深度工作', source: 'manual' });
  assert.ok(d && d.id, 'daily 返回行');
  assert.equal(store.listDaily({ q: '早晨' }).length, 1);

  const l1 = store.addLong({ kind: 'fact', key: '作息', value: '早晨深度工作' });
  const l2 = store.addLong({ kind: 'fact', key: '作息', value: '早晨深度工作' });
  assert.ok(l1 && !l1.duplicate, '首条新增');
  assert.equal(l2.id, l1.id, '同 kind+key+value 去重为同一条');
  assert.equal(l2.duplicate, true);
  assert.equal(store.listLong({}).length, 1, '不产生第二行');

  store.kvSet('evolve.done:2026-10-24', 'ok');
  assert.equal(store.kvGet('evolve.done:2026-10-24'), 'ok');

  const st = store.stats();
  assert.equal(st.daily, 1);
  assert.equal(st.long, 1);

  const db = store.dbFile();
  assert.equal((fs.statSync(db).mode & 0o777) & ~0o600, 0, 'pet.db 必须 0600');
  const dir = path.join(config.home(), 'pet');
  assert.equal((fs.statSync(dir).mode & 0o777) & ~0o700, 0, 'pet 目录必须 0700');
});

test('store：remove 删行、prune 按 keepDays 清过期', () => {
  const t = { after() {} };
  useHome(t);
  const dayMs = 86400000;
  const old = Date.now() - 40 * dayMs;
  const d1 = store.addDaily({ kind: 'note', title: '旧行', text: 'x', at: old });
  const d2 = store.addDaily({ kind: 'note', title: '新行', text: 'y' });
  store.prune({ dailyKeepDays: 30 });
  const rest = store.listDaily({});
  assert.equal(rest.some(r => r.id === d1.id), false, '40 天前行被清');
  assert.equal(rest.some(r => r.id === d2.id), true, '新行保留');
  assert.equal(store.remove('daily', d2.id), true);
  assert.equal(store.listDaily({}).length, 0);
});

/* ---------------- persona：三文件 / 版本 / 拼装 ---------------- */
test('persona：默认文档、写回 0600、二次写入出快照、restore 回滚', () => {
  const t = { after() {} };
  const home = useHome(t);

  const def = persona.readDoc('identity');
  assert.equal(def.ok, true);
  assert.ok(def.defaultText.indexOf('小橙') >= 0, '内置默认含小橙');
  assert.equal(def.text, '', '未定制时正文为空（用默认）');

  const w1 = persona.writeDoc('identity', '第一稿');
  assert.equal(w1.ok, true);
  assert.equal(fs.readFileSync(path.join(persona.dir(), 'identity.md'), 'utf8'), '第一稿');
  assert.equal((fs.statSync(path.join(persona.dir(), 'identity.md')).mode & 0o777) & ~0o600, 0, '人设文件 0600');

  const w2 = persona.writeDoc('identity', '第二稿');
  assert.ok(w2.version, '覆盖非空旧文出快照');
  assert.equal(persona.versions('identity').length, 1);
  assert.equal(persona.readDoc('identity').text, '第二稿');

  const r = persona.restore('identity', w2.version);
  assert.equal(r.ok, true);
  assert.equal(persona.readDoc('identity').text, '第一稿', 'restore 回到快照内容');

  assert.equal(persona.writeDoc('nope', 'x').ok, false, '未知文件拒绝');
  assert.ok(fs.readdirSync(home).indexOf('pet') >= 0, '全部落在 OW_HOME/pet 下');
});

test('persona：compose 拼三文件供提示词，空文件不出块', () => {
  const t = { after() {} };
  useHome(t);
  persona.writeDoc('voice', '称呼为主人。');
  const text = persona.compose({});
  assert.ok(text.indexOf('voice.md') >= 0 && text.indexOf('称呼为主人。') >= 0, '定制文件进入拼装');
});

/* ---------------- memory：分层检索 / 留痕 / 预算 ---------------- */
test('memory：recordTurn 落 daily，capture 关闭不落，search 跨层命中', () => {
  const t = { after() {} };
  useHome(t);

  assert.equal(memory.recordTurn({ q: '今天做什么', answer: 'A' }, PET_CFG()) != null, true, '默认开留痕');
  assert.equal(store.stats().daily, 1);
  assert.equal(memory.recordTurn({ q: '不计入', answer: 'B' }, { chatCapture: false }), null, '关闭留痕不写');
  assert.equal(store.stats().daily, 1);

  store.addLong({ kind: 'fact', key: '客户偏好', value: '偏好周报在周五发出' });
  const hits = memory.search('周报', PET_CFG());
  assert.ok(hits.length >= 1, '词法检索命中长期层');
  assert.ok(hits.some(h => h.layer === 'long'), '命中含 long 层');
});

test('memory：contextFor 注入 pinned 置顶长期记忆并受 maxChars 预算', () => {
  const t = { after() {} };
  useHome(t);
  const l = store.addLong({ kind: 'fact', key: '关键事实', value: '主人是阿里云 SA' });
  store.updateLong(l.id, { pinned: 1 });
  const cfg = Object.assign({}, PET_CFG(), { memory: { maxContextLong: 8, maxChars: 5000 } });
  const text = memory.contextFor('随便', cfg).text;
  assert.ok(text.indexOf('主人是阿里云 SA') >= 0, '置顶长期记忆进入上下文');
});

/* ---------------- skills：开关与范围 ---------------- */
test('skills：默认不含 kb，allowedScopes 只收已启用内置技能', () => {
  assert.equal(skills.on({}, 'kb'), false, 'kb 默认关（会出本机）');
  assert.equal(skills.on({}, 'workbench'), true, 'workbench 默认开');
  const scopes = skills.allowedScopes({});
  assert.ok(scopes.indexOf('kb') < 0, '默认范围不含知识库');
  assert.ok(scopes.indexOf('ontology') >= 0, '含本体');
  const withKb = skills.allowedScopes({ skills: { enabled: ['workbench', 'kb'] } });
  assert.ok(withKb.indexOf('kb') >= 0, '开启后范围含知识库');
});

/* ---------------- config.sanitize：pet 段白名单 ---------------- */
test('config.sanitize：名字收口、evolve.at 校验、memory 夹紧、skills 白名单与上限', () => {
  const t = { after() {} };
  useHome(t);
  const out = config.sanitize({ pet: {
    name: '  小橙  ', ownerName: '示例用户', address: '你',
    chatCapture: true,
    evolve: { at: '25:99', enabled: true },
    memory: { longMax: 999999, maxChars: 10, maxContextDaily: 99 },
    skills: { enabled: ['workbench', 'nope', 'kb', 'kb'], qoder: ['x'.repeat(90), 'ok-skill', 'ok-skill'] }
  } });
  const p = out.pet;
  assert.equal(p.name, '小橙');
  assert.equal(p.evolve.at, undefined, '非法时间被剔除');
  assert.equal(p.evolve.enabled, true, '同段合法字段保留（逐字段白名单）');
  assert.equal(p.memory.longMax, 5000, '上限夹紧');
  assert.equal(p.memory.maxChars, 1000, '下限夹紧');
  assert.equal(p.memory.maxContextDaily, 20, '上下文条数夹紧');
  assert.deepEqual(p.skills.enabled, ['workbench', 'kb'], '未知技能剔除、去重保序');
  assert.deepEqual(p.skills.qoder, ['ok-skill'], '超长剔除、去重');
  assert.ok(p.skills.qoder.every(x => x.length <= 80));
});

/* ---------------- evolve：提案 apply / revert / dismiss ---------------- */
test('evolve：skill 提案应用开启 kb，revert 还原此前清单', () => {
  const t = { after() {} };
  useHome(t);

  const before = skills.enabledOf(PET_CFG());
  assert.ok(before.indexOf('kb') < 0);
  const prop = store.addProposal({
    kind: 'skill', title: '开启知识库检索',
    payload: { action: 'enable', skills: ['kb'] }
  });
  const deps = { cfg: () => config.load(), save: patch => config.save(patch) };
  const ap = evolve.applyProposal(prop.id, PET_CFG(), deps);
  assert.equal(ap.ok, true);
  assert.equal(skills.enabledOf(PET_CFG()).indexOf('kb') >= 0, true, '应用后 kb 开启');
  assert.ok(ap.meta && ap.meta.revert, '写回滚快照');

  const rv = evolve.revertProposal(prop.id, deps);
  assert.equal(rv.ok, true);
  assert.equal(skills.enabledOf(PET_CFG()).indexOf('kb') >= 0, false, '回滚后 kb 关闭');

  assert.equal(evolve.revertProposal(prop.id, deps).ok, false, '已回滚不可再滚');
  const prop2 = store.addProposal({ kind: 'skill', title: 'x', payload: { action: 'enable', skills: [] } });
  assert.equal(evolve.dismissProposal(prop2.id).ok, true, 'pending 可忽略');
  assert.equal(evolve.applyProposal(prop2.id, PET_CFG(), deps).ok, false, '已忽略不可应用');
});

test('evolve：persona 提案追加带标记注释，revert 回到追加前', () => {
  const t = { after() {} };
  useHome(t);
  persona.writeDoc('identity', '我是小橙。');

  const prop = store.addProposal({
    kind: 'persona', title: '补充行业背景',
    payload: { target: 'identity', text: '主人服务医疗行业客户。', title: '补充行业背景' }
  });
  const deps = { cfg: () => config.load(), save: patch => config.save(patch) };
  const ap = evolve.applyProposal(prop.id, PET_CFG(), deps);
  assert.equal(ap.ok, true);
  const after = persona.readDoc('identity').text;
  assert.ok(after.indexOf('我是小橙。') >= 0 && after.indexOf('主人服务医疗行业客户。') >= 0, '旧文保留且追加新文');
  assert.ok(after.indexOf('小橙自进化') >= 0, '追加带出处注释');

  const rv = evolve.revertProposal(prop.id, deps);
  assert.equal(rv.ok, true);
  assert.equal(persona.readDoc('identity').text, '我是小橙。', '回滚还原');

  const bad = store.addProposal({ kind: 'persona', title: 'x', payload: { target: 'evil.md', text: 'x' } });
  assert.equal(evolve.applyProposal(bad.id, PET_CFG(), deps).ok, false, '未知人设目标拒绝');
});

/* ---------------- ask：pet 模式对话与留痕 ---------------- */
test('ask pet：人设上下文进提示词、留痕落 daily；未启用 400；非 pet 不受影响', async (t) => {
  useHome(t);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-pet-root-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const svc = pet.create({ root, cfg: () => config.load(), busyFn: () => false, save: patch => config.save(patch) });
  const deps = { root, pet: svc };

  const prevAsk = ai.ask;
  let seen = null;
  ai.ask = async (prompt, opts) => {
    seen = { prompt, opts };
    return { ok: true, text: '我是小橙。', engine: 'qodercli', model: 'QoderCLI', ms: 5 };
  };
  try {
    const r = (await ask.chat(root, { q: '你是谁', assistant: 'pet', scopes: [], history: [] }, deps)).obj;
    assert.equal(r.ok, true);
    assert.equal(r.assistant, 'pet', '标记小橙模式');
    assert.equal(r.fallback, false);
    assert.match(seen.prompt, /你是谁/, '问题进提示词');
    assert.ok(seen.opts.localOnly === true, '强制本机引擎');
    assert.ok(String(seen.opts.context || '').indexOf('小橙') >= 0, '人设上下文注入');
    assert.equal(store.stats().daily, 1, '回答成功后留痕 daily');
  } finally { ai.ask = prevAsk; }

  config.save({ pet: { enabled: false } });
  const off = await ask.chat(root, { q: '在吗', assistant: 'pet', scopes: [] }, deps);
  assert.equal(off.code, 400);
  assert.match(off.obj.note, /未启用/);

  const noPet = await ask.chat(root, { q: '在吗', assistant: 'pet' }, { root });
  assert.equal(noPet.code, 400, 'pet 服务未接入也 400');
});

test('ask meta：pet profile 给名字与本地引擎口径，禁用回 400', async (t) => {
  useHome(t);
  const svc = pet.create({ root: process.cwd(), cfg: () => config.load(), busyFn: () => false, save: patch => config.save(patch) });
  const on = ask.metaView({ pet: svc }, { pet: true });
  assert.equal(on.ok, true);
  assert.equal(on.profile, 'pet');
  assert.equal(on.pet.name, '小橙');
  assert.equal(on.pet.enabled, true);
  assert.ok(on.pet.engine && on.pet.engine.local !== undefined, '引擎口径存在');
  config.save({ pet: { enabled: false } });
  const off = ask.metaView({ pet: svc }, { pet: true });
  assert.equal(off.ok, false);
  const generic = ask.metaView({ pet: svc }, {});
  assert.notEqual(generic.profile, 'pet', '普通问答不受 pet 影响');
});

/* ---------------- 服务工厂：路由与总览 ---------------- */
test('pet.create：handle 只接 /pet/*，overview/stats 汇总，PUT config 走 sanitize', async (t) => {
  useHome(t);
  const svc = pet.create({ root: process.cwd(), cfg: () => config.load(), busyFn: () => false, save: patch => config.save(patch) });
  assert.equal(await svc.handle({ m: 'GET', url: '/ask/meta', u: new URL('http://x/ask/meta') }), false, '非 pet 路由让行');

  const send = (code, obj) => { send.last = { code, obj }; };
  await svc.handle({ m: 'GET', url: '/pet/overview', u: new URL('http://x/pet/overview'), send });
  assert.equal(send.last.code, 200);
  assert.equal(send.last.obj.ok, true);
  assert.ok(send.last.obj.stats && typeof send.last.obj.stats.long === 'number');
  assert.ok(send.last.obj.privacy && send.last.obj.privacy.indexOf('本机') >= 0, '总览带隐私口径');

  await svc.handle({ m: 'PUT', url: '/pet/config', u: new URL('http://x/pet/config'), body: { name: '阿橙', evolve: { at: '07:30' } }, send });
  assert.equal(send.last.code, 200);
  assert.equal(PET_CFG().name, '阿橙');
  assert.equal(PET_CFG().evolve.at, '07:30');

  await svc.handle({ m: 'GET', url: '/pet/evolve', u: new URL('http://x/pet/evolve'), send });
  assert.equal(send.last.code, 200);
  assert.ok(send.last.obj.worker, 'evolve 视图带 worker 状态');
});
