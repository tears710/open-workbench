'use strict';
/* 桥侧「技能与 MCP 引入」：临时 HOME/OW_HOME/OW_ROOT/OW_SKILL_DEST 拉起真实 bridge，
 * 覆盖只读扫描、按勾选引入（预览→执行→幂等→路径拒绝→停用拒绝）、技能快刷与 MCP key 生命周期 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.join(__dirname, '..');
const PORT = 20765 + Math.floor(Math.random() * 1000);
const BASE = 'http://127.0.0.1:' + PORT;
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

let home, sroot, dest, child;

function req(method, p, body) {
  return fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Open-Workbench': '1' },
    body: body ? JSON.stringify(body) : undefined
  }).then(async r => ({ status: r.status, json: await r.json() }));
}
function mkSkill(dir, o) {
  const opt = o || {};
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'),
    ['---', 'name: ' + (opt.name || path.basename(dir)), 'description: 测试技能',
      opt.version ? 'version: ' + opt.version : '', '---', '正文'].filter(Boolean).join('\n'), 'utf8');
  for (const sub of opt.subdirs || []) fs.mkdirSync(path.join(dir, sub), { recursive: true });
}

test.before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-import-home-'));
  sroot = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-import-root-'));
  dest = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-import-dest-'));
  fs.mkdirSync(path.join(sroot, 'data'), { recursive: true });
  fs.cpSync(path.join(root, 'skill'), path.join(sroot, 'skill'), { recursive: true });
  fs.writeFileSync(path.join(sroot, 'package.json'), JSON.stringify({ name: 'open-workbench', version: pkg.version }));
  /* 扫描夹具：user + qoderwork 同名不同版本（冲突）、tool-using、停用目录 */
  mkSkill(path.join(home, '.qoder', 'skills', 'demo'), { name: 'demo', version: '1.0.0' });
  mkSkill(path.join(home, '.qoderwork', 'plugins-custom', 'p', 'skills', 'demo'), { name: 'demo', version: '2.0.0' });
  mkSkill(path.join(home, '.qoderwork', 'plugins-custom', 'p', 'skills', 'tooly'), { name: 'tooly', subdirs: ['scripts'] });
  mkSkill(path.join(home, '.qoderwork', '.suppressed-builtin-skills', 'off'), { name: 'off' });

  child = spawn(process.execPath, [path.join(root, 'scripts', 'bridge.js')], {
    env: Object.assign({}, process.env, {
      HOME: home, USERPROFILE: home,
      OW_HOME: path.join(home, '.open-workbench'), OW_ROOT: sroot, OW_BRIDGE_PORT: String(PORT),
      OW_EVENTS_HOST: 'off', OW_SKILL_DEST: dest
    }),
    stdio: 'ignore'
  });
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/health'); if (r.ok) return; } catch (e) { /* 等待启动 */ }
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('bridge 未在预期时间内启动');
});

test.after(() => {
  if (child) child.kill('SIGKILL');
  for (const d of [home, sroot, dest]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { /* 忽略 */ } }
});

test('GET /skills：只读扫描出冲突与 variants，并给已装元数据', async () => {
  const r = await req('GET', '/skills');
  assert.equal(r.status, 200);
  const by = {};
  r.json.skills.forEach(s => { by[s.name] = s; });
  assert.ok(by.demo, '应扫描到 demo');
  assert.deepEqual(by.demo.variants.map(v => v.role).sort(), ['qoderwork', 'user']);
  assert.equal(by.demo.conflict, true);
  assert.ok(by.demo.conflictReason.indexOf('version-diff') >= 0);
  assert.equal(by.tooly.reusability, 'tool-using');
  assert.equal(by.off.status, 'disabled');
  assert.deepEqual(r.json.installed, []);
  assert.equal(r.json.dest, dest);
});

test('POST /skill/import：预览不落盘 → 执行 created → 重复 unchanged → 路径/停用拒绝', async () => {
  const dry = await req('POST', '/skill/import', { dryRun: true, items: [{ name: 'demo', role: 'user' }] });
  assert.equal(dry.status, 200);
  assert.equal(dry.json.dryRun, true);
  assert.equal(dry.json.results[0].action, 'created');
  assert.equal(fs.existsSync(path.join(dest, 'demo')), false, '预览不得写目标目录');
  assert.equal(fs.existsSync(path.join(home, '.qoder', 'skills', 'demo', '.open-workbench.json')), false);

  const run = await req('POST', '/skill/import', { items: [{ name: 'demo', role: 'user' }] });
  assert.equal(run.status, 200);
  assert.equal(run.json.ok, true);
  assert.equal(run.json.results[0].action, 'created');
  assert.equal(run.json.refresh, 'ok', '引入后应触发技能快刷');
  assert.ok(fs.existsSync(path.join(dest, 'demo', 'SKILL.md')), '只写目标 dest');

  const again = await req('POST', '/skill/import', { items: [{ name: 'demo', role: 'user' }] });
  assert.equal(again.json.results[0].action, 'unchanged', '重复执行必须幂等');

  const bad = await req('POST', '/skill/import', { items: [{ name: 'demo', from: '/etc/passwd' }] });
  assert.equal(bad.json.results[0].action, 'skipped');
  assert.match(bad.json.results[0].reason, /来源路径与扫描结果不符/);

  const sup = await req('POST', '/skill/import', { items: [{ name: 'off' }] });
  assert.equal(sup.json.results[0].action, 'skipped');
  assert.match(sup.json.results[0].reason, /停用目录/);

  /* from 必须是扫描器现场产出的目录：tilde 展开后 realpath 命中才放行（同版本预览即 unchanged） */
  const okFrom = await req('POST', '/skill/import', { dryRun: true, items: [{ name: 'demo', from: '~/.qoder/skills/demo' }] });
  assert.equal(okFrom.json.results[0].action, 'unchanged');
});

test('POST /health/check {group:skills,quick}：只刷技能并落盘', async () => {
  const r = await req('POST', '/health/check', { group: 'skills', quick: true });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.checked, ['skills']);
  assert.equal(r.json.snapshot.skills.summary.total >= 1, true);
  assert.equal(r.json.snapshot.counts.skills, r.json.snapshot.skills.summary.total);
  const snap = JSON.parse(fs.readFileSync(path.join(sroot, 'data', 'health.json'), 'utf8'));
  assert.equal(Array.isArray(snap.skills.skills), true);
});

test('MCP key：默认只读五项、task 需二次确认、明文只回一次、可吊销', async () => {
  const made = await req('POST', '/mcp/key', { name: 'page-test' });
  assert.equal(made.status, 200);
  assert.match(made.json.key, /^owk_[0-9a-f]{32}$/);
  assert.deepEqual(made.json.record.scopes, ['live', 'snapshot', 'kb', 'report', 'meta']);
  assert.ok(made.json.snippet.indexOf(made.json.key) >= 0, 'snippet 应包含本次明文 key');

  const list = await req('GET', '/mcp/keys');
  assert.equal(list.status, 200);
  assert.equal(list.json.keys.length, 1);
  assert.equal(JSON.stringify(list.json).indexOf(made.json.key), -1, '列表与状态不得回显明文');

  const task = await req('POST', '/mcp/key', { name: 't', scopes: ['task'] });
  assert.equal(task.status, 400, 'task 未二次确认必须拒绝');
  const taskOk = await req('POST', '/mcp/key', { name: 't', scopes: ['task'], taskAck: true });
  assert.equal(taskOk.status, 200);
  assert.deepEqual(taskOk.json.record.scopes, ['task']);

  const revoked = await req('DELETE', '/mcp/key', { id: made.json.record.id });
  assert.equal(revoked.status, 200);
  assert.equal(revoked.json.revoked.id, made.json.record.id);
  const state = await req('GET', '/mcp/keys');
  assert.equal(state.json.state.revoked, 1);
});