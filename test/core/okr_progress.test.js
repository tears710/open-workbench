'use strict';
/* 述职进展回填：桥 POST /okr-progress 写通道。
 * 桥侧测法同 bridge_harden：临时 OW_HOME/OW_ROOT 起真桥；mcp.sources 锁死只读工作台
 * config.json（屏蔽宿主真实 Qoder 配置），配假 okr-public HTTP 端点做 401 / 全链路写入；
 * OAuth token 按 mcpauth.safeName 口径直接落盘。绝不触达真实 CRD。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.join(__dirname, '..', '..');
const PORT = 20765 + Math.floor(Math.random() * 1000);
const BASE = 'http://127.0.0.1:' + PORT;
const FAKE_PORT = PORT + 200;
const FAKE_URL = 'http://127.0.0.1:' + FAKE_PORT + '/mcp';

let home, sroot, child, fake;
const calls = [];

function req(method, p, opt) {
  opt = opt || {};
  const headers = Object.assign({ 'Content-Type': 'application/json' }, opt.bridge === false ? {} : { 'X-Open-Workbench': '1' }, opt.headers || {});
  return fetch(BASE + p, { method, headers, body: opt.body ? JSON.stringify(opt.body) : undefined })
    .then(async r => ({ status: r.status, json: await r.json().catch(() => null) }));
}
const hex24 = n => ('a'.repeat(24) + String(n)).slice(-24);

/* ---------------- 桥写通道 ---------------- */
test.before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-home-'));
  sroot = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-root-'));
  fs.mkdirSync(path.join(sroot, 'data'), { recursive: true });
  /* mcp.sources 只登记工作台来源：屏蔽宿主真实 Qoder 配置里的 okr-public，测试绝不触达真 CRD */
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({
    mcp: { sources: [{ role: 'workbench', label: 'test', file: 'config:mcpServers', effective: true }] },
    mcpServers: {}
  }));
  /* 假 okr-public：initialize → 会话头；notifications → 空；tools/call → 记录后回成功；其余（well-known 探测）404 */
  fake = http.createServer((rq, rs) => {
    let buf = '';
    rq.on('data', c => { buf += c; });
    rq.on('end', () => {
      let j = null;
      try { j = JSON.parse(buf); } catch (e) { /* 非 JSON（GET 探测等） */ }
      if (!j || !j.method) { rs.writeHead(404); rs.end('{}'); return; }
      if (j.method === 'initialize') {
        rs.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'sess-1' });
        rs.end(JSON.stringify({ jsonrpc: '2.0', id: j.id, result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'fake' } } }));
        return;
      }
      calls.push({ method: j.method, tool: j.params && j.params.name, args: j.params && j.params.arguments, auth: rq.headers.authorization || null });
      rs.writeHead(200, { 'content-type': 'application/json' });
      rs.end(JSON.stringify(j.method === 'tools/call'
        ? { jsonrpc: '2.0', id: j.id, result: { content: [{ type: 'text', text: '{"success":true}' }] } }
        : { jsonrpc: '2.0', id: j.id, result: {} }));
    });
  });
  await new Promise(r => fake.listen(FAKE_PORT, '127.0.0.1', r));
  child = spawn(process.execPath, [path.join(root, 'scripts', 'bridge.js')], {
    env: Object.assign({}, process.env, { OW_HOME: home, OW_ROOT: sroot, OW_BRIDGE_PORT: String(PORT), OW_EVENTS_HOST: 'off' }),
    stdio: 'ignore'
  });
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(BASE + '/health'); if (r.ok) return; } catch (e) { /* 等待启动 */ }
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('bridge 未启动');
});
test.after(() => {
  if (child) child.kill();
  if (fake) fake.close();
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(sroot, { recursive: true, force: true });
});

test('桥源码：/okr-progress 进动作白名单并走 locked', () => {
  const src = fs.readFileSync(path.join(root, 'scripts', 'bridge.js'), 'utf8');
  assert.match(src, /'okr-progress'/);
  assert.match(src, /case 'POST \/okr-progress':\s*return locked\(req, res, 'okr-progress'/);
});

test('桥：空提交 400；字段白名单校验失败 400', async () => {
  let r = await req('POST', '/okr-progress', { body: {} });
  assert.equal(r.status, 400);
  assert.match(r.json.note, /没有待写入项/);
  r = await req('POST', '/okr-progress', { body: { progress: [{ oId: 'short', description: 'x' }] } });
  assert.equal(r.status, 400);
  assert.match(r.json.note, /不合法/);
  r = await req('POST', '/okr-progress', { body: { progress: [{ oId: hex24(1), description: '   ' }] } });
  assert.equal(r.status, 400);
  r = await req('POST', '/okr-progress', { body: { krUpdates: [{ oId: hex24(1), krs: [{ krId: hex24(11), progress: 150 }] }] } });
  assert.equal(r.status, 400);
  r = await req('POST', '/okr-progress', { body: { krUpdates: [{ oId: hex24(1), krs: [{ krId: hex24(11), status: 9 }] }] } });
  assert.equal(r.status, 400);
  r = await req('POST', '/okr-progress', { body: { krUpdates: [{ oId: hex24(1), krs: [{ krId: hex24(11) }] }] } });
  assert.equal(r.status, 400, 'progress/status 至少一项');
});

test('桥：未配置 okr-public → 400 no_server（不触网）', async () => {
  const r = await req('POST', '/okr-progress', { body: { progress: [{ oId: hex24(1), description: '进展' }] } });
  assert.equal(r.status, 400);
  assert.equal(r.json.code, 'no_server');
});

test('桥：已配置但未授权 → 401 need_auth（不落笔）', async () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
  cfg.mcpServers = { 'okr-public': { url: FAKE_URL } };
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(cfg));
  const r = await req('POST', '/okr-progress', { body: { progress: [{ oId: hex24(1), description: '进展' }] } });
  assert.equal(r.status, 401);
  assert.equal(r.json.code, 'need_auth');
  assert.equal(calls.length, 0, '未授权绝不发出 tools/call');
});

test('桥：token 落盘后全链路写入——addProgress/updateKrProgress 只带勾选项、Bearer 透传', async () => {
  /* mcpauth.safeName 口径：host+pathname 的非 [\w.-] 字符换 _ */
  const hostKey = (new URL(FAKE_URL).host + new URL(FAKE_URL).pathname).replace(/[^\w.-]+/g, '_').replace(/^\.+/, '').slice(0, 60);
  const tokDir = path.join(home, 'mcp-tokens');
  fs.mkdirSync(tokDir, { recursive: true });
  fs.writeFileSync(path.join(tokDir, hostKey + '.token.json'),
    JSON.stringify({ access_token: 'tok-test', token_type: 'Bearer', expires_at: Date.now() + 3600000 }));
  const body = {
    progress: [{ oId: hex24(1), description: '**S1 述职进展回填**\n- KR1 · 达成 已完成' }],
    krUpdates: [{ oId: hex24(1), krs: [{ krId: hex24(11), progress: 100, status: 5 }] }]
  };
  const r = await req('POST', '/okr-progress', { body });
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.deepEqual(r.json.results.map(x => x.state), ['written', 'written']);
  const add = calls.filter(c => c.tool === 'addProgressOpen')[0];
  const upd = calls.filter(c => c.tool === 'updateKrProgressOpen')[0];
  assert.ok(add, '应调用 addProgressOpen');
  assert.equal(add.args.toolKey, 'lippi-goal.addProgress');
  assert.equal(add.args.param.objectiveId, hex24(1));
  assert.ok(add.args.param.description.indexOf('S1 述职进展回填') >= 0);
  assert.equal(add.auth, 'Bearer tok-test', 'OAuth Bearer 必须透传到上游');
  assert.ok(upd, '应调用 updateKrProgressOpen');
  assert.equal(upd.args.toolKey, 'lippi-goal.updateKrProgress');
  assert.deepEqual(upd.args.param, { objectiveId: hex24(1), krs: [{ krId: hex24(11), progress: 100, status: 5 }] });
  /* 红线：桥不得自动补充未提交的项 */
  assert.equal(calls.filter(c => c.method === 'tools/call').length, 2);
});
