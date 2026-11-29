'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const tools = require(path.join(root, 'scripts', 'lib', 'ontology-mcp', 'tools'));

/* ---------------- 图 fixture（tools 层单测用临时 root，不读本机真图） ---------------- */
function graphHome(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-ontmcp-'));
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'data', 'ontology_graph.json'), JSON.stringify({
    generatedAt: '2026-10-17T10:00:00Z',
    sourceStatus: { dingtalk: { ok: true }, wechat: { ok: false, note: '未配置' } },
    objects: {
      'person:me': { id: 'person:me', type: 'person', name: '我', role: 'me' },
      'person:rel:r1': { id: 'person:rel:r1', type: 'person', name: '张伟', nick: '小伟', role: 'collaborator' },
      'person:wx:w1': { id: 'person:wx:w1', type: 'person', name: '王芳', role: 'contact', platform: 'wechat', org: '客户甲' },
      'group:dt:g1': { id: 'group:dt:g1', type: 'group', platform: 'dingtalk', name: '客户甲对接群', memberCount: 9, msgCount7: 30 },
      'customer:E1': { id: 'customer:E1', type: 'customer', name: '客户甲', ecid: 'E1' },
      'org:客户甲': { id: 'org:客户甲', type: 'org', name: '客户甲' }
    },
    links: [
      { type: 'collaborates', from: 'person:me', to: 'person:rel:r1', basis: 'fact', source: 'relations' },
      { type: 'memberOf', from: 'person:me', to: 'group:dt:g1', basis: 'fact', source: 'dingtalk' },
      { type: 'awaitingMe', from: 'group:dt:g1', to: 'person:me', basis: 'fact', source: 'dingtalk', count: 3 },
      { type: 'manages', from: 'person:rel:r1', to: 'customer:E1', basis: 'fact', source: 'ppl' },
      { type: 'belongsTo', from: 'person:wx:w1', to: 'org:客户甲', basis: 'inferred', source: 'wechat' }
    ],
    unresolved: [{ source: 'worklog', name: '示例客户甲', reason: 'ambiguous', candidates: [{ id: 'customer:E1', name: '客户甲' }] }],
    stats: { objects: { person: 3, group: 1, customer: 1, org: 1 }, links: { collaborates: 1 }, basis: {}, unresolved: 1 }
  }));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const call = (name, args, rootDir) => {
  const t = tools.get(name);
  assert.ok(t, '工具存在：' + name);
  const r = t.handler(args || {}, rootDir);
  return JSON.parse(r.content[0].text);
};
const mcpToolsRun = (name, args, rootDir) => tools.get(name).handler(args || {}, rootDir);

test('8 工具注册齐备且只读（sa_ontology_*）', () => {
  const names = tools.catalog().map(t => t.name).sort();
  assert.deepEqual(names, ['sa_ontology_act', 'sa_ontology_get_entity', 'sa_ontology_groups', 'sa_ontology_lookup', 'sa_ontology_neighbors', 'sa_ontology_path', 'sa_ontology_pending', 'sa_ontology_people', 'sa_ontology_stats', 'sa_ontology_tasks', 'sa_ontology_timeline']);
  assert.ok(tools.catalog().every(t => t.description && t.inputSchema));
});

test('lookup / get_entity / neighbors / path / groups / people / pending / stats', (t) => {
  const dir = graphHome(t);

  const lk = call('sa_ontology_lookup', { q: '张伟' }, dir);
  assert.equal(lk.hits[0].id, 'person:rel:r1');
  assert.ok(call('sa_ontology_lookup', { q: 'wx:w1' }, dir).hits.length >= 1, 'wxid 可解析');

  const ent = call('sa_ontology_get_entity', { id: '张伟' }, dir);
  assert.equal(ent.entity.id, 'person:rel:r1');
  assert.equal(ent.degree, 2, 'collaborates + manages 两条');

  const nb = call('sa_ontology_neighbors', { id: 'person:me', depth: 2 }, dir);
  assert.ok(nb.objects['customer:E1'], '二度到客户');
  const nb1 = call('sa_ontology_neighbors', { id: 'person:me', depth: 1, type: 'memberOf' }, dir);
  assert.ok(nb1.objects['group:dt:g1'] && !nb1.objects['customer:E1'], 'type 过滤生效');

  const p = call('sa_ontology_path', { from: 'person:me', to: 'customer:E1' }, dir);
  assert.equal(p.hops, 2, '我 → 张伟 → 客户甲');
  assert.equal(p.path[1].via.type, 'collaborates');
  assert.equal(p.path[2].via.type, 'manages');

  const gs = call('sa_ontology_groups', { awaitingOnly: true }, dir);
  assert.equal(gs.groups.length, 1);
  assert.equal(gs.groups[0].awaiting, 3);

  const pp = call('sa_ontology_people', { platform: 'wechat' }, dir);
  assert.equal(pp.people.length, 1);
  assert.equal(pp.people[0].org, '客户甲');

  const pd = call('sa_ontology_pending', {}, dir);
  assert.equal(pd.total, 1);
  assert.equal(pd.unresolved[0].name, '示例客户甲');

  const st = call('sa_ontology_stats', {}, dir);
  assert.equal(st.ok, true);
  assert.equal(st.sourceStatus.wechat.ok, false);
});

test('图缺失时工具回结构化错误（不抛异常）', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-ontmcp-empty-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const r = call('sa_ontology_stats', {}, dir);
  assert.equal(r.ok, false);
  assert.match(r.note, /ontology/);
});

test('sa_ontology_tasks：状态/来源/客户过滤 + 逾期标记', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-ontmcp-task-'));
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  const iso = (days) => new Date(Date.now() + days * 864e5).toISOString();
  fs.writeFileSync(path.join(dir, 'data', 'ontology_graph.json'), JSON.stringify({
    generatedAt: 'x', sourceStatus: {}, objects: {
      'person:me': { id: 'person:me', uid: 'u-me', type: 'person', name: '我' },
      'customer:E1': { id: 'customer:E1', uid: 'u-c1', type: 'customer', name: '客户甲' },
      'group:dt:c1': { id: 'group:dt:c1', uid: 'u-g1', type: 'group', name: '客户甲群' },
      'task:dt:A': { id: 'task:dt:A', uid: 'u-t1', type: 'task', title: '逾期任务', status: 'todo', due: iso(-2), source: 'dingtalk.task', priority: 1 },
      'task:dt:B': { id: 'task:dt:B', uid: 'u-t2', type: 'task', title: '未来任务', status: 'todo', due: iso(5), source: 'dingtalk.task' },
      'task:at:C': { id: 'task:at:C', uid: 'u-t3', type: 'task', title: '@我 · 客户甲群', status: 'todo', due: '', source: 'dingtalk.atme' },
      'task:dt:D': { id: 'task:dt:D', uid: 'u-t4', type: 'task', title: '已完成', status: 'done', due: iso(-5), source: 'dingtalk.task' }
    },
    links: [
      { type: 'taskAbout', from: 'task:dt:B', to: 'customer:E1' },
      { type: 'taskInGroup', from: 'task:at:C', to: 'group:dt:c1' },
      { type: 'bindsCustomer', from: 'group:dt:c1', to: 'customer:E1', basis: 'confirmed' }
    ]
  }));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const all = call('sa_ontology_tasks', {}, dir);
  assert.equal(all.total, 3, '默认只出未完成');
  assert.equal(all.overdue, 1);
  assert.equal(all.tasks[0].title, '逾期任务', '按截止升序');

  const byCust = call('sa_ontology_tasks', { customer: '客户甲' }, dir);
  assert.deepEqual(byCust.tasks.map(x => x.id).sort(), ['task:at:C', 'task:dt:B'], '直属客户 + 绑定群下的待办');

  const atme = call('sa_ontology_tasks', { source: 'dingtalk.atme' }, dir);
  assert.equal(atme.total, 1);
  assert.deepEqual(atme.tasks[0].groups, ['客户甲群']);

  const done = call('sa_ontology_tasks', { status: 'done' }, dir);
  assert.equal(done.total, 1);
  assert.equal(done.tasks[0].title, '已完成');
});

test('sa_ontology_timeline：无 id 走全局时间线过滤，带 id 读单实体事件', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-ontmcp-tl-'));
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'data', 'ontology_effective.json'), JSON.stringify({
    generatedAt: 'x', objects: {
      'person:me': { id: 'person:me', uid: 'u-me', type: 'person', name: '我',
        events: [{ at: '2026-10-20T10:00:00', type: 'report', source: 'dingtalk', title: '日报' }] }
    }, links: [], unresolved: [], stats: {}
  }));
  fs.writeFileSync(path.join(dir, 'data', 'ontology_timeline.json'), JSON.stringify({
    generatedAt: 'x', windowDays: 90, total: 2, events: [
      { id: 'ev:1', at: '2026-10-20T10:00:00', atMs: Date.parse('2026-10-20T10:00:00'), type: 'report', source: 'dingtalk', title: '日报', subjects: ['u-me'], subjectIds: ['person:me'], count: 1, topics: [] },
      { id: 'ev:2', at: '2026-10-19T10:00:00', atMs: Date.parse('2026-10-19T10:00:00'), type: 'colleague_chat', source: 'dingtalk', title: '', subjects: ['u-r1'], subjectIds: ['person:rel:r1'], count: 4, topics: ['客户甲'] }
    ]
  }));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const glob = call('sa_ontology_timeline', { type: 'colleague_chat' }, dir);
  assert.equal(glob.ok, true);
  assert.equal(glob.events.length, 1);
  assert.equal(glob.events[0].count, 4);

  const fromTo = call('sa_ontology_timeline', { from: '2026-10-20', to: '2026-10-21' }, dir);
  assert.equal(fromTo.events.length, 1);
  assert.equal(fromTo.events[0].title, '日报');

  const one = call('sa_ontology_timeline', { id: '我' }, dir);
  assert.equal(one.events.length, 1);
  assert.equal(one.events[0].type, 'report');
});

/* ---------------- stdio 自环（镜像 mcpserver_e2e 模式） ---------------- */
test('sa_ontology_act：confirm 门 + 写 overlay + 审计 by=mcp + 即时重算', (t) => {
  const dir = graphHome(t);
  fs.writeFileSync(path.join(dir, 'data', 'ontology_graph.json'), fs.readFileSync(path.join(dir, 'data', 'ontology_graph.json')));
  const noConfirm = mcpToolsRun('sa_ontology_act', { action: 'entity.create', payload: { type: 'customer', props: { name: 'MCP客户', ecid: 'E9' } } }, dir);
  assert.equal(noConfirm.isError, true);
  assert.match(noConfirm.content[0].text, /confirm=true/);
  const ok = mcpToolsRun('sa_ontology_act', { action: 'entity.create', payload: { type: 'customer', props: { name: 'MCP客户', ecid: 'E9' }, key: 'mcp-k1' }, confirm: true }, dir);
  const j = JSON.parse(ok.content[0].text);
  assert.equal(j.ok, true);
  assert.equal(j.replay.ok, true);
  const audit = fs.readFileSync(path.join(dir, 'data', 'ontology_audit.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(audit[audit.length - 1].by, 'mcp');
  const lk = mcpToolsRun('sa_ontology_lookup', { q: 'MCP客户' }, dir);
  assert.ok(JSON.parse(lk.content[0].text).hits.some(h => h.id.indexOf('manual:') === 0), '写后立即可查（生效图已重算）');
});

test('stdio 服务：initialize → initialized → tools/list → tools/call 全链', async (t) => {
  const child = spawn(process.execPath, [path.join(root, 'scripts', 'lib', 'ontology-mcp', 'index.js')], { stdio: ['pipe', 'pipe', 'ignore'] });
  t.after(() => child.kill());
  let buf = '';
  const pending = new Map();
  let seq = 0;
  child.stdout.on('data', d => {
    buf += d.toString('utf8');
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      let j; try { j = JSON.parse(line); } catch (e) { continue; }
      if (j.id != null && pending.has(j.id)) { pending.get(j.id)(j); pending.delete(j.id); }
    }
  });
  const req = (method, params) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    setTimeout(() => reject(new Error('timeout: ' + method)), 8000);
  });

  const init = await req('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
  assert.equal(init.result.serverInfo.name, 'sa-ontology');
  assert.equal(init.result.protocolVersion, '2024-11-05');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

  const list = await req('tools/list', {});
  assert.equal(list.result.tools.length, 11);

  const callR = await req('tools/call', { name: 'sa_ontology_stats', arguments: {} });
  assert.ok(callR.result.content[0].text.length > 10);
  const statsPayload = JSON.parse(callR.result.content[0].text);
  assert.equal(typeof statsPayload.ok, 'boolean', '有图出统计，无图回结构化错误');

  const bad = await req('tools/call', { name: 'no_such_tool', arguments: {} });
  assert.equal(bad.error.code, -32602);
});
