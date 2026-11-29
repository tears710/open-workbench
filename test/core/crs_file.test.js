'use strict';
/* CRS 自动报备：草稿字段抽取（assets/models/crs-file-model.js）＋ 本机队列状态机（scripts/lib/crs/store.js）
 * ＋ 缺口扫描去重（scripts/lib/crs/index.js）。全部在临时目录跑，不碰 OW_HOME、不触网。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const F = require(path.join(ROOT, 'assets', 'models', 'crs-file-model.js'));
const store = require(path.join(ROOT, 'scripts', 'lib', 'crs', 'store.js'));
const crs = require(path.join(ROOT, 'scripts', 'lib', 'crs', 'index.js'));

const NOW = Date.parse('2026-10-28T02:00:00.000Z');

function tmpHome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-crs-file-'));
  return { root: dir, home: path.join(dir, 'home') };
}
function formOf(over) {
  return Object.assign({
    customerName: '客户甲全称有限公司', customerKey: '客户甲', bpid: '20260001',
    model: 'glm-5.2', rpm: 3000, reasonCategory: '限流·提额', scenario: '业务场景'
  }, over);
}

/* ---------------- 额度抽取：键前 / 键后都要认，但不能串 ---------------- */
test('extract：数在键前、键在数前两种写法互不串值', () => {
  const a = F.extract('wan3.0-video 触发限流，麻烦提额到 3000 rpm、tpm 200000，11月1日上量', NOW);
  assert.equal(a.model, 'wan3.0-video');
  assert.equal(a.rpm, 3000);
  assert.equal(a.tpm, 200000);
  assert.equal(a.reasonCategory, '限流·提额');

  const b = F.extract('rpm 500 tpm 200000，客户预估用量', NOW);
  assert.equal(b.rpm, 500);
  assert.equal(b.tpm, 200000);
});

test('extract：键后写法按顺序认领，先认的数不被后一个键抢走', () => {
  const e = F.extract('需要 rpm 2000 tpm 300000 的额度', NOW);
  assert.equal(e.rpm, 2000);
  assert.equal(e.tpm, 300000);
  /* 数字与键之间有别的词就不猜 */
  assert.equal(F.extract('客户说 rpm 大概是 3000，tpm 看情况', NOW).rpm, null);
});

test('extract：上量时间看关键词两侧，「11月1日上量」也能取到', () => {
  const e = F.extract('wan3.0-video 提额，11月1日上量', NOW);
  assert.equal(e.expectedRampUpTime, '2026-11-01');
  const m = F.extract('预计月底上线，rpm 500', NOW);
  assert.equal(m.expectedRampUpTime, '2026-10-31');
  /* 「近 3 个月」不是上量时间：不带日不认 */
  assert.equal(F.extract('近 3 个月调用量涨得快', NOW).expectedRampUpTime, '');
});

test('extract：规则层不抄消息原文，场景留空由结构化字段合成', () => {
  const text = 'wan3.0-video 触发限流，麻烦提额到 3000 rpm，11月1日上量，客户很着急';
  const e = F.extract(text, NOW);
  assert.equal(e.scenario, '');
  assert.equal(e.confidence, 1);
});

/* ---------------- 必填闸门 ---------------- */
test('num / hasQuota：空额度不能变成 0 额度', () => {
  assert.equal(F.num(''), null);
  assert.equal(F.num('   '), null);
  assert.equal(F.num('0'), 0);
  assert.equal(F.num('1,200'), 1200);
  assert.equal(F.hasQuota(F.normalizeForm({ rpm: '' })), false);
  assert.deepEqual(F.gate(formOf({ rpm: '' })).missing, ['quota']);
  assert.equal(F.gate(formOf({})).ok, true);
});

test('normalizeForm：白名单以外的字段（消息正文 / 会话）一律丢弃', () => {
  const f = F.normalizeForm(Object.assign(formOf({}), {
    text: '群消息原文', body: '会话正文', conversation: 'cid-1'
  }));
  assert.deepEqual(Object.keys(f).sort(), [
    'bpid', 'cid', 'concurrency', 'customerKey', 'customerName', 'dailyTokens', 'demandType',
    'expectedRampUpTime', 'model', 'queueTask', 'quotaExpireTime', 'rateLimitType',
    'reasonCategory', 'region', 'resourceType', 'rpm', 'scenario', 'site', 'tpm', 'uid'
  ]);
});

/* ---------------- 队列状态机 ---------------- */
test('queueDraft：没有 confirm===true 不入队；有确认才建任务并盖章', () => {
  const t = tmpHome();
  const d = store.addDraft(formOf({}), { home: t.home, now: NOW, source: 'manual' }).draft;
  assert.equal(store.queueDraft(d.id, { home: t.home, now: NOW }).code, 'need_confirm');
  assert.equal(store.view({ home: t.home }).jobs.length, 0);
  const q = store.queueDraft(d.id, { home: t.home, now: NOW, confirm: true, by: 'ui' });
  assert.equal(q.ok, true);
  assert.equal(q.job.status, 'queued');
  assert.equal(q.job.confirmedBy, 'ui');
  assert.ok(q.draft.confirmedAt);
  /* 同客户同模型不允许第二条活跃任务 */
  const d2 = store.addDraft(formOf({}), { home: t.home, now: NOW }).draft;
  assert.equal(store.queueDraft(d2.id, { home: t.home, now: NOW, confirm: true }).code, 'already_queued');
  fs.rmSync(t.root, { recursive: true, force: true });
});

test('queueDraft：必填不齐即使确认也拒，且不写 confirmedAt', () => {
  const t = tmpHome();
  const d = store.addDraft(formOf({ rpm: '', bpid: '' }), { home: t.home, now: NOW }).draft;
  const r = store.queueDraft(d.id, { home: t.home, now: NOW, confirm: true });
  assert.equal(r.code, 'incomplete');
  assert.deepEqual(r.missing, ['bpid', 'quota']);
  assert.equal(store.getDraft(d.id, { home: t.home }).draft.confirmedAt, null);
  fs.rmSync(t.root, { recursive: true, force: true });
});

test('writeResult：同 demandId 重放幂等，换单号 / 已取消一律拒', () => {
  const t = tmpHome();
  const d = store.addDraft(formOf({}), { home: t.home, now: NOW }).draft;
  const q = store.queueDraft(d.id, { home: t.home, now: NOW, confirm: true, by: 'ui' });
  store.claim({ home: t.home, now: NOW + 1000, by: 'qoder' });
  const payload = { ok: true, submitted: true, demandId: 'D1', demandPlanId: 'P1', phase: 'submit' };
  const first = store.writeResult(q.job.id, payload, { home: t.home, now: NOW + 2000 });
  assert.equal(first.job.status, 'submitted');
  assert.equal(first.draft.status, 'submitted');
  const replay = store.writeResult(q.job.id, payload, { home: t.home, now: NOW + 3000 });
  assert.equal(replay.ok, true);
  assert.equal(replay.replay, true);
  const conflict = store.writeResult(q.job.id, Object.assign({}, payload, { demandId: 'D2' }), { home: t.home, now: NOW + 4000 });
  assert.equal(conflict.code, 'conflict');

  const d2 = store.addDraft(formOf({}), { home: t.home, now: NOW }).draft;
  const q2 = store.queueDraft(d2.id, { home: t.home, now: NOW, confirm: true, by: 'ui' });
  store.cancelJob(q2.job.id, { home: t.home, now: NOW + 5000, by: 'ui' });
  assert.equal(store.writeResult(q2.job.id, payload, { home: t.home, now: NOW + 6000 }).code, 'conflict');
  fs.rmSync(t.root, { recursive: true, force: true });
});

test('requeue：失败后重试沿用表单；已建单的只补提交', () => {
  const t = tmpHome();
  const d = store.addDraft(formOf({}), { home: t.home, now: NOW }).draft;
  const q = store.queueDraft(d.id, { home: t.home, now: NOW, confirm: true, by: 'ui' });
  store.claim({ home: t.home, now: NOW + 1000, by: 'qoder' });
  store.writeResult(q.job.id, { ok: false, phase: 'submit', error: '提交超时' }, { home: t.home, now: NOW + 2000 });
  const r = store.requeueJob(q.job.id, { home: t.home, now: NOW + 3000, by: 'ui' });
  assert.equal(r.ok, true);
  assert.equal(r.job.status, 'queued');
  assert.equal(r.job.resume, null);

  store.claim({ home: t.home, now: NOW + 4000, by: 'qoder' });
  store.writeResult(q.job.id, { ok: false, phase: 'submit', demandId: 'D9', error: '提交失败' }, { home: t.home, now: NOW + 5000 });
  const r2 = store.requeueJob(q.job.id, { home: t.home, now: NOW + 6000, by: 'ui' });
  assert.deepEqual(r2.job.resume, { demandId: 'D9', phase: 'submit' });
  fs.rmSync(t.root, { recursive: true, force: true });
});

test('claim：认领超时后可被重新分派，并记 reclaim', () => {
  const t = tmpHome();
  const d = store.addDraft(formOf({}), { home: t.home, now: NOW }).draft;
  const q = store.queueDraft(d.id, { home: t.home, now: NOW, confirm: true, by: 'ui' });
  const a = store.claim({ home: t.home, now: NOW + 1000, by: 'qoder' });
  assert.equal(a.count, 1);
  assert.equal(store.claim({ home: t.home, now: NOW + 2000, by: 'qoder' }).count, 0);
  const late = store.claim({ home: t.home, now: NOW + 1000 + store.CLAIM_TTL_MS + 1, by: 'qoder-2' });
  assert.equal(late.count, 1);
  assert.equal(late.jobs[0].id, q.job.id);
  assert.equal(late.jobs[0].claimedBy, 'qoder-2');
  assert.equal(late.jobs[0].attempts, 2);
  assert.ok(late.jobs[0].events.some(e => e.t === 'reclaim'));
  fs.rmSync(t.root, { recursive: true, force: true });
});

test('存储文件 0600，且不落到仓库目录', () => {
  const t = tmpHome();
  store.addDraft(formOf({}), { home: t.home, now: NOW });
  const fp = store.file(t.home);
  assert.equal(fs.existsSync(fp), true);
  assert.equal(fs.statSync(fp).mode & 0o777, 0o600);
  assert.equal(fp.indexOf(ROOT), -1);
  fs.rmSync(t.root, { recursive: true, force: true });
});

test('deleteDraft：活跃任务期间拒删，取消后可删', () => {
  const t = tmpHome();
  const d = store.addDraft(formOf({}), { home: t.home, now: NOW }).draft;
  const q = store.queueDraft(d.id, { home: t.home, now: NOW, confirm: true, by: 'ui' });
  assert.equal(store.deleteDraft(d.id, { home: t.home }).code, 'busy');
  store.cancelJob(q.job.id, { home: t.home, now: NOW + 1000, by: 'ui' });
  assert.equal(store.deleteDraft(d.id, { home: t.home }).ok, true);
  fs.rmSync(t.root, { recursive: true, force: true });
});

/* ---------------- 草稿构建：客户解析 + 场景合成 ---------------- */
function fixtureRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-crs-root-'));
  fs.mkdirSync(path.join(root, 'data'));
  const w = (name, body) => fs.writeFileSync(path.join(root, 'data', name), body);
  w('cust_profiles.js', 'window.__CUST_PROFILES__ = {"客户甲":{"pool":"客户甲全称有限公司"}};\n');
  w('ppl.js', 'window.__PPL__ = {rows:[{poolName:"客户甲",customerName:"客户甲全称有限公司",'
    + 'projectId:"20260001",cid:"999",expectedGaapStartDate:"2026-10-01"}]};\n');
  /* 已有报备单是别的模型：glm-5.2 仍是缺口，但客户 uid 能从这里取到 */
  w('crs_reports.js', 'window.__CRS_REPORTS__ = {plans:[{demandPlanId:1,customerName:"客户甲全称有限公司",'
    + 'model:"qwen3-max",approvalStatus:"passed",deliveryStatus:"notStarted",uid:"1202832690005481"}]};\n');
  w('dingtalk-todos.js', 'window.__DINGTALK_TODOS__ = {candidates:[{id:"c1",groupName:"【客】甲群",'
    + 'customerKeys:["客户甲"],customer:"客户甲",category:"maas",models:["glm-5.2"],'
    + 'contentSummary:"glm-5.2 触发限流，麻烦提额到 3000 rpm，11月1日上量",'
    + 'sourceAt:"2026-10-27T03:00:00.000Z",priority:"high"}]};\n');
  w('ops.js', 'window.__OPS__ = {groups:[]};\n');
  return root;
}

test('composeForm：补全客户全称 / bpid / uid，场景由结构化字段合成不抄原文', () => {
  const root = fixtureRoot();
  const built = crs.composeForm(root, {
    source: 'gap', customerKey: '客户甲',
    text: 'glm-5.2 触发限流，麻烦提额到 3000 rpm，11月1日上量'
  }, NOW);
  assert.equal(built.form.customerName, '客户甲全称有限公司');
  assert.equal(built.form.bpid, '20260001');
  assert.equal(built.form.uid, '1202832690005481');
  assert.equal(built.form.rpm, 3000);
  assert.equal(built.form.expectedRampUpTime, '2026-11-01');
  assert.equal(built.form.scenario, '限流·提额；申请 RPM 3,000；期望 2026-11-01 上量');
  assert.equal(built.form.scenario.indexOf('麻烦'), -1);
  assert.equal(built.gate.ok, true);
  fs.rmSync(root, { recursive: true, force: true });
});

test('composeForm：AI 块给了场景就保留，不被结构化合成覆盖', () => {
  const root = fixtureRoot();
  const built = crs.composeForm(root, {
    customerKey: '客户甲', text: 'glm-5.2 提额',
    crs: { model: 'glm-5.2', scenario: '客户 AIGC 平台夜间批量推理，需扩容' }
  }, NOW);
  assert.equal(built.form.scenario, '客户 AIGC 平台夜间批量推理，需扩容');
  fs.rmSync(root, { recursive: true, force: true });
});

test('scan：只建草稿、同客户同模型去重，第二轮不再重复建', () => {
  const root = fixtureRoot();
  const home = path.join(root, 'home');
  const a = crs.scan(root, { home: home, now: NOW, maxDrafts: 5 });
  assert.equal(a.gaps, 1);
  assert.equal(a.created.length, 1);
  const b = crs.scan(root, { home: home, now: NOW + 1000, maxDrafts: 5 });
  assert.equal(b.created.length, 0);
  assert.equal(b.skipped.duplicate, 1);
  const v = store.view({ home: home });
  assert.equal(v.drafts.length, 1);
  assert.equal(v.jobs.length, 0, '扫描绝不自动入队');
  assert.equal(v.drafts[0].form.scenario.indexOf('麻烦'), -1);
  fs.rmSync(root, { recursive: true, force: true });
});

/* ---------------- 宿主提示词 / 页面接线 ---------------- */
test('宿主提示词存在，且写明 validate → 建单 → 提交 与队列回写', () => {
  const p = path.join(ROOT, 'tools', 'prompts', 'qoderwake_crs_autofile_prompt.txt');
  assert.equal(fs.existsSync(p), true);
  const text = fs.readFileSync(p, 'utf8');
  assert.match(text, /crs_jobs\.js claim/);
  assert.match(text, /crs_jobs\.js result/);
  assert.match(text, /validate/i);
  assert.match(text, /submit/i);
});
