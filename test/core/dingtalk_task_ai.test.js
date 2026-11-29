'use strict';
/* 钉钉任务标题 LLM 提炼（tools/fetch/dingtalk_task_ai.js） */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const taskai = require('../../tools/fetch/dingtalk_task_ai.js');

function tmpdir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function writeView(dir, view) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'dingtalk-today.json'), JSON.stringify(view));
}
function viewWith(tasks, day) {
  return {
    version: 2, day: day || '2026-10-15', updatedAt: '2026-10-15T06:00:00.000Z',
    conversations: [{ id: 'cid_A', name: '客户一群', single: false, tasks }]
  };
}
function task(id, over) {
  return Object.assign({
    id, title: '回复客户关于资源包的需求', summary: '客户问资源包能否扩到 500 张', category: '客户请求',
    priority: 'medium', score: 4, sender: '张三', atMs: 1760000000000
  }, over || {});
}
function aiTitlesOf(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'dingtalk-tasks.ai.json'), 'utf8'));
}

test('candidates：跳过已有条目、按 优先/分/新 排序、截断到 max', () => {
  const view = viewWith([
    task('t_low', { priority: 'low', score: 3, atMs: 100 }),
    task('t_high', { priority: 'high', score: 6, atMs: 200 }),
    task('t_mid', { priority: 'medium', score: 5, atMs: 300 }),
    task('t_have', { priority: 'high', score: 9 })
  ]);
  const sidecar = { day: '2026-10-15', titles: { t_have: { title: '已提炼' } } };
  const r = taskai.candidates(view, sidecar, 2);
  assert.equal(r.pending, 3, 't_have 已提炼不进待办');
  assert.deepEqual(r.batch.map(x => x.id), ['t_high', 't_mid']);

  const stale = { day: '2026-10-14', titles: { t_have: { title: '昨日' } } };
  assert.equal(taskai.candidates(view, stale, 10).pending, 4, '跨日边车整体作废');
});

test('pickTitles / sanitizeTitle：容错两种形态、只收批次内 id、清洗空白与引号', () => {
  const batch = [{ id: 'a' }, { id: 'b' }];
  const r1 = taskai.pickTitles({ titles: { a: '  回复客户  确认资源包  ', b: '确认交付窗口\n时间' } }, batch);
  assert.deepEqual(r1, { a: '回复客户 确认资源包', b: '确认交付窗口 时间' });
  const r2 = taskai.pickTitles({ a: '平铺形态', c: '批次外' }, batch);
  assert.deepEqual(r2, { a: '平铺形态' });
  assert.deepEqual(taskai.pickTitles({ titles: { a: { title: '对象形态' } } }, batch), { a: '对象形态' });
  assert.deepEqual(taskai.pickTitles({ titles: { a: '「带引号」' } }, batch), { a: '带引号' });
  assert.equal(taskai.sanitizeTitle('x'.repeat(60)).length, 40, '越界截断到 40');
  assert.equal(taskai.sanitizeTitle('   '), '');
});

test('refine：无快照 / 日期不符 / 无增量均跳过且不调模型', async t => {
  const dir = tmpdir(t, 'taskai-');
  let calls = 0;
  const ask = () => { calls += 1; return Promise.resolve({ ok: true, data: { titles: {} } }); };

  let r = await taskai.refine({ dataDir: dir, ask });
  assert.equal(r.ok, false);
  assert.equal(r.skipped, true, '缺快照是「没事可做」而非失败');

  writeView(dir, viewWith([task('t1')]));
  r = await taskai.refine({ dataDir: dir, day: '2026-10-14', ask });
  assert.equal(r.skipped, true, '目标日期与快照不符');
  assert.match(r.note, /2026-10-15/);

  fs.writeFileSync(path.join(dir, 'dingtalk-tasks.ai.json'),
    JSON.stringify({ day: '2026-10-15', titles: { t1: { title: '已有' } } }));
  r = await taskai.refine({ dataDir: dir, ask });
  assert.equal(r.ok, true);
  assert.equal(r.skipped, true);
  assert.equal(r.pending, 0);
  assert.equal(calls, 0, '三轮都没调模型');
});

test('refine：一轮提炼写边车（0600）且幂等；prompt 只带脱敏后的发布字段', async t => {
  const dir = tmpdir(t, 'taskai-');
  writeView(dir, viewWith([
    task('t1', { priority: 'high', score: 6 }),
    /* 模拟未经扫描器清洗的旧快照：prompt 组装前 cleanScalar 必须兜住 */
    task('t2', { summary: '客户把 token=abc123456789 发在了群里' })
  ]));
  const prompts = [];
  const ask = (prompt, opts) => {
    prompts.push(prompt);
    assert.equal(opts.json, true);
    return Promise.resolve({ ok: true, engine: 'fake', model: 'm1', data: { titles: { t1: '确认资源包扩容方案' } } });
  };
  const r = await taskai.refine({ dataDir: dir, ask, now: () => Date.parse('2026-10-15T07:00:00Z') });
  assert.equal(r.ok, true);
  assert.equal(r.refined, 1);
  assert.equal(r.missed, 1, 't2 未返回不算失败，留给下一轮');
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /t1/);
  assert.match(prompts[0], /客户一群/);
  assert.doesNotMatch(prompts[0], /cid_A/, 'CID 不进 prompt');
  assert.doesNotMatch(prompts[0], /abc123456789/, '离机前最后一层 cleanScalar 兜住');
  assert.match(prompts[0], /已脱敏/);

  const sidecar = aiTitlesOf(dir);
  assert.equal(sidecar.day, '2026-10-15');
  assert.equal(sidecar.titles.t1.title, '确认资源包扩容方案');
  assert.equal(sidecar.titles.t1.src, 'llm');
  const mode = fs.statSync(path.join(dir, 'dingtalk-tasks.ai.json')).mode & 0o777;
  assert.equal(mode, 0o600);

  const r2 = await taskai.refine({ dataDir: dir, ask });
  assert.equal(r2.pending, 1, 't1 已提炼，只剩 t2');
  assert.equal(prompts.length, 2, '有增量才调模型');
});

test('refine：模型失败不写盘、原样可重试；输出全无效按失败处理', async t => {
  const dir = tmpdir(t, 'taskai-');
  writeView(dir, viewWith([task('t1')]));
  let r = await taskai.refine({ dataDir: dir, ask: () => Promise.resolve({ ok: false, note: 'HTTP 429' }) });
  assert.equal(r.ok, false);
  assert.match(r.note, /429/);
  assert.equal(fs.existsSync(path.join(dir, 'dingtalk-tasks.ai.json')), false, '失败不落盘');

  r = await taskai.refine({ dataDir: dir, ask: () => { throw new Error('boom'); } });
  assert.equal(r.ok, false);
  assert.match(r.note, /boom/, 'ask 抛异常也被兜住');

  r = await taskai.refine({ dataDir: dir, ask: () => Promise.resolve({ ok: true, data: { titles: { 不是我的: 'x' } } }) });
  assert.equal(r.ok, false);
  assert.match(r.note, /没有可用标题/);
  assert.equal(fs.existsSync(path.join(dir, 'dingtalk-tasks.ai.json')), false);
});

test('refine：dry-run 出 prompt 不调模型不写盘', async t => {
  const dir = tmpdir(t, 'taskai-');
  writeView(dir, viewWith([task('t1')]));
  let calls = 0;
  const r = await taskai.refine({ dataDir: dir, dryRun: true, ask: () => { calls += 1; } });
  assert.equal(r.ok, true);
  assert.equal(r.dryRun, true);
  assert.match(r.prompt, /只输出 JSON/);
  assert.equal(calls, 0);
  assert.equal(fs.existsSync(path.join(dir, 'dingtalk-tasks.ai.json')), false);
});
