'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const pre = require(path.join(__dirname, '..', '..', 'scripts', 'lib', 'ontology', 'adapters', 'wxprecheck'));

function wxDir(t, graph, mtimeDaysAgo) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wxdump-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  if (graph) {
    const fp = path.join(dir, 'graph_data.json');
    fs.writeFileSync(fp, JSON.stringify(graph));
    if (mtimeDaysAgo != null) { /* mtime 不参与判定（新鲜度看内容时间戳），此处仅落盘 */ }
  }
  return dir;
}
const bigGraph = at => ({
  generatedAt: at || new Date().toISOString(),
  nodes: Array.from({ length: 60 }, (_, i) => ({ id: 'w' + i, name: 'n' + i })),
  links: Array.from({ length: 60 }, (_, i) => ({ source: 'w0', target: 'w' + i }))
});

test('全过：客户端在 + 进程在线 + 产物完备新鲜 → ok', (t) => {
  const dir = wxDir(t, bigGraph());
  const r = pre.check({ wechatDir: dir, probes: { appExists: true, running: true, dataDirs: [] } });
  assert.equal(r.ok, true);
  assert.deepEqual(r.checks.map(c => c.k), ['client', 'login', 'data']);
});

test('客户端缺失 / 端侧未登录 / 未配目录 → 各自失败且 note 给修复指引', (t) => {
  const r1 = pre.check({ wechatDir: '', probes: { appExists: false, running: false, dataDirs: ['/nonexistent-xyz'] } });
  assert.equal(r1.ok, false);
  assert.equal(r1.checks[0].ok, false);
  assert.equal(r1.checks[1].ok, false);
  assert.match(r1.checks[1].note, /启动微信/);
  assert.equal(r1.checks[2].ok, false);
  assert.match(r1.checks[2].note, /setup\.js set ontology\.wechatDir/);
});

test('数据完备性：规模不足 / 超龄 / 无时间戳的口径', (t) => {
  const small = wxDir(t, bigGraph(null).constructor === Object ? { nodes: [{ id: 'a' }], links: [] } : null);
  const r1 = pre.check({ wechatDir: small, probes: { appExists: true, running: true, dataDirs: [] } });
  assert.equal(r1.checks[2].ok, false);
  assert.match(r1.checks[2].note, /规模不足|不存在|JSON/);

  const old = wxDir(t, bigGraph(new Date(Date.now() - 30 * 86400000).toISOString()));
  const r2 = pre.check({ wechatDir: old, maxAgeDays: 7, probes: { appExists: true, running: true, dataDirs: [] } });
  assert.equal(r2.checks[2].ok, false);
  assert.match(r2.checks[2].note, /天未更新/);

  const noTs = wxDir(t, { nodes: bigGraph().nodes, links: bigGraph().links });
  const r3 = pre.check({ wechatDir: noTs, probes: { appExists: true, running: true, dataDirs: [] } });
  assert.equal(r3.checks[2].ok, true, '无时间戳不判新鲜度');
  assert.match(r3.checks[2].note, /不判新鲜度/);
});

test('login：进程不在线但账号目录近期活跃也算端侧在线', (t) => {
  const dir = wxDir(t, bigGraph());
  const recentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wxacct-'));
  t.after(() => fs.rmSync(recentDir, { recursive: true, force: true }));
  const r = pre.check({ wechatDir: dir, probes: { appExists: true, running: false, dataDirs: [recentDir] } });
  assert.equal(r.checks[1].ok, true);
  assert.match(r.checks[1].note, /近期活跃/);
});
