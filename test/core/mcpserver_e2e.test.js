'use strict';
/* MCP 服务 e2e：spawn 真桥 + 真客户端（scripts/lib/mcp.js）自环全链路。
 * 覆盖：auto 隐藏 → 发 key → 401/405/415 → 握手（26 工具）→ 调用（快照/新鲜度/目录）
 * → scope 过滤与 403 越权 → 令牌桶 429（?key= 变体）→ DELETE 会话 → 吊销热生效 → 审计落盘。
 * live 工具不真调上游（单测已覆盖），全链路走真实客户端代码路径 = 对称回归武器。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const root = path.join(__dirname, '..', '..');
const PORT = 21765 + Math.floor(Math.random() * 500);
const BASE = 'http://127.0.0.1:' + PORT;
const mcp = require('../../scripts/lib/mcp');
const config = require('../../scripts/lib/config');

let home, sroot, child, mainKey, metaKey, burstKey;

function req(method, p, opt) {
  opt = opt || {};
  const headers = Object.assign({}, opt.headers || {});
  if (opt.body !== undefined && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  return fetch(BASE + p, {
    method,
    headers,
    body: opt.body === undefined ? undefined : (typeof opt.body === 'string' ? opt.body : JSON.stringify(opt.body))
  }).then(async r => ({ status: r.status, headers: r.headers, text: await r.text().catch(() => '') }));
}
const rpc = (method, params, id) => JSON.stringify({ jsonrpc: '2.0', id, method, params });

function cli(args) {
  const r = spawnSync(process.execPath, [path.join(root, 'scripts', 'mcpkeys.js')].concat(args), {
    encoding: 'utf8', timeout: 30000,
    env: Object.assign({}, process.env, { OW_HOME: home })
  });
  assert.equal(r.status, 0, 'mcpkeys ' + args.join(' ') + ' 失败：' + String(r.stdout || r.stderr));
  return r.stdout;
}
/* 把连接器登记进工作台自有源（config.json mcpServers）：mcp.js 的 workbench 角色 */
function register(name, key) {
  const fp = path.join(home, 'config.json');
  const doc = config.readJson(fp) || {};
  doc.mcpServers = Object.assign({}, doc.mcpServers, {
    [name]: { type: 'http', url: BASE + '/mcp/service', headers: { Authorization: 'Bearer ' + key } }
  });
  fs.writeFileSync(fp, JSON.stringify(doc, null, 2));
}

test.before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-mcp-home-'));
  sroot = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-mcp-root-'));
  fs.mkdirSync(path.join(sroot, 'data'), { recursive: true });
  process.env.OW_HOME = home;
  child = spawn(process.execPath, [path.join(root, 'scripts', 'bridge.js')], {
    env: Object.assign({}, process.env, {
      OW_HOME: home, OW_ROOT: sroot, OW_BRIDGE_PORT: String(PORT),
      OW_EVENTS_HOST: 'off', OW_TODAY_SCAN: 'off', OW_NOTIFY: 'off'
    }),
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
  delete process.env.OW_HOME;
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(sroot, { recursive: true, force: true });
});

test('auto 模式：无 key 时 /mcp/service 404 隐藏、/health 不暴露明细', async () => {
  const r = await req('POST', '/mcp/service', { body: rpc('initialize', {}) });
  assert.equal(r.status, 404, '无未吊销 key 时必须 404（enabled=auto）');
  const h = await (await fetch(BASE + '/health')).json();
  assert.equal(h.mcpService.enabled, false);
  assert.equal(h.mcpService.keys.active, 0);
});

test('发 key 后：无凭据 401 + WWW-Authenticate + JSON-RPC -32004；GET 405；415 拒非 JSON', async () => {
  const add = JSON.parse(cli(['add', '--name', 'e2e-full', '--scopes', 'live,snapshot,kb,report,meta,task']));
  mainKey = add.key;
  assert.match(mainKey, /^owk_[0-9a-f]{32}$/);
  assert.equal(add.record.scopes.length, 6, '全量面 key 显式勾选 6 个 scope');

  const no = await req('POST', '/mcp/service', { body: rpc('initialize', {}) });
  assert.equal(no.status, 401);
  assert.equal(no.headers.get('www-authenticate'), 'Bearer realm="open-workbench-mcp"');
  assert.equal(JSON.parse(no.text).error.code, -32004);

  const get = await req('GET', '/mcp/service');
  assert.equal(get.status, 405);
  assert.match(get.headers.get('allow'), /POST/);

  const ct = await req('POST', '/mcp/service', { headers: { Authorization: 'Bearer ' + mainKey, 'Content-Type': 'text/plain' }, body: 'x' });
  assert.equal(ct.status, 415);
});

test('浏览器跨源拦截：预检 Allow-Headers 不含 Authorization；非回环 Origin 被拒', async () => {
  const pre = await req('OPTIONS', '/mcp/service', { headers: { Origin: 'http://127.0.0.1:9999', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization' } });
  assert.equal(pre.status, 204);
  assert.equal(/authorization/i.test(pre.headers.get('access-control-allow-headers') || ''), false, '预检不得放行 Authorization 头');
  const evil = await req('POST', '/mcp/service', { headers: { Origin: 'http://evil.example.com' }, body: rpc('ping', {}) });
  assert.equal(evil.status, 403, '非回环 Origin 在 allowedReq 层被拒');
});

test('真客户端自环：mcp.handshake 握手成功（report 能力未配置时不注册 report 工具）；ping 前后行为一致', async () => {
  register('sa-self', mainKey);
  const r = await mcp.handshake('sa-self', { timeoutMs: 15000 });
  assert.equal(r.status, 'ok', '握手应成功：' + r.note);
  assert.equal(r.toolCount, 22, '7 live + 4 kb + 4 meta + 3 snapshot + 4 task（report 未配置不注册）');
  assert.equal(r.tools.some(n => n.indexOf('sa_report_') === 0), false, 'report 能力未就绪时工具不注册');
  assert.ok(r.tools.includes('sa_freshness'));
  assert.ok(r.tools.includes('sa_live_cust_base'));
  assert.ok(r.tools.includes('sa_snapshot_read'));
  assert.ok(r.tools.includes('sa_kb_search'));
  assert.ok(r.tools.includes('sa_task_submit'));
  assert.ok(r.tools.includes('sa_router_plan'));
  assert.ok(r.tools.includes('sa_collections'));
  assert.equal(r.server, 'open-workbench');
});

test('真客户端调用：sa_snapshot_list / sa_freshness / sa_catalog 全链路', async () => {
  const snap = await mcp.callTool('sa-self', 'sa_snapshot_list', {}, { timeoutMs: 15000 });
  assert.equal(snap.status, 'ok', snap.note);
  assert.equal(snap.data.ok, true);
  assert.ok(Array.isArray(snap.data.files));
  assert.ok(snap.data.files.some(f => f.file === 'data/okr.js' && f.missing), '空 root 下快照标 missing');

  const fresh = await mcp.callTool('sa-self', 'sa_freshness', {}, { timeoutMs: 15000 });
  assert.equal(fresh.status, 'ok', fresh.note);
  assert.equal(fresh.data.ok, true);
  assert.ok(Array.isArray(fresh.data.snapshots));

  const cat = await mcp.callTool('sa-self', 'sa_catalog', {}, { timeoutMs: 15000 });
  assert.equal(cat.status, 'ok');
  assert.equal(cat.data.live.length, 7);
  assert.equal(cat.data.snapshots.includes('data/okr.js'), true);
});

test('缺省 scope 收缩：不指定 --scopes 只开 snapshot/kb/meta/task，live/report 不进目录', async () => {
  const add = JSON.parse(cli(['add', '--name', 'e2e-default']));
  assert.deepEqual(add.record.scopes, ['snapshot', 'kb', 'meta', 'task']);
  register('sa-default', add.key);
  const h = await mcp.handshake('sa-default', { timeoutMs: 15000 });
  assert.equal(h.status, 'ok');
  assert.equal(h.toolCount, 15, '4 kb + 4 meta + 3 snapshot + 4 task');
  assert.equal(h.tools.some(n => n.indexOf('sa_live_') === 0), false);
  assert.equal(h.tools.some(n => n.indexOf('sa_report_') === 0), false);
});

test('scope 最小化：meta-only key 的 tools/list 只见 4 个元信息工具；越权调用 unauthorized(403)', async () => {
  const add = JSON.parse(cli(['add', '--name', 'e2e-meta', '--scopes', 'meta']));
  metaKey = add.key;
  assert.deepEqual(add.record.scopes, ['meta']);
  register('sa-meta', metaKey);
  const h = await mcp.handshake('sa-meta', { timeoutMs: 15000 });
  assert.equal(h.status, 'ok');
  assert.equal(h.toolCount, 4, '只应见 meta 工具：' + h.tools.join(','));
  assert.deepEqual(h.tools.sort(), ['sa_catalog', 'sa_freshness', 'sa_health_state', 'sa_router_plan']);

  const denied = await mcp.callTool('sa-meta', 'sa_kb_search', { q: 'x' }, { timeoutMs: 15000 });
  assert.equal(denied.status, 'unauthorized');
  assert.match(denied.note, /403/);
});

test('task scope：只见 4 个任务工具；非法 kind 被策略拒绝且不落队列', async () => {
  const add = JSON.parse(cli(['add', '--name', 'e2e-task', '--scopes', 'task']));
  register('sa-task', add.key);
  const h = await mcp.handshake('sa-task', { timeoutMs: 15000 });
  assert.equal(h.status, 'ok');
  assert.equal(h.toolCount, 4, '只应见任务工具：' + h.tools.join(','));
  assert.deepEqual(h.tools.sort(), ['sa_task_cancel', 'sa_task_get', 'sa_task_list', 'sa_task_submit']);

  const bad = await mcp.callTool('sa-task', 'sa_task_submit', { kind: 'refresh.run' }, { timeoutMs: 15000 });
  assert.equal(bad.status, 'error');
  assert.equal(bad.data.code, 'bad_kind');
  const list = await mcp.callTool('sa-task', 'sa_task_list', {}, { timeoutMs: 15000 });
  assert.equal(list.status, 'ok');
  assert.equal(list.data.count, 0, '非法任务不应入队');
});

test('令牌桶：capacity 2 的 key 第 3 发 429 + Retry-After（?key= 变体鉴权同步覆盖）', async () => {
  const add = JSON.parse(cli(['add', '--name', 'e2e-burst', '--scopes', 'meta', '--capacity', '2', '--refill', '0.01']));
  burstKey = add.key;
  const codes = [];
  for (let i = 0; i < 3; i++) {
    const r = await req('POST', '/mcp/service?key=' + burstKey, { body: rpc('ping', {}, 1) });
    codes.push(r.status);
  }
  assert.deepEqual(codes, [200, 200, 429]);
  const limited = await req('POST', '/mcp/service?key=' + burstKey, { body: rpc('ping', {}, 1) });
  assert.equal(limited.headers.get('retry-after'), '5');
  assert.equal(JSON.parse(limited.text).error.code, -32005);
});

test('会话：notifications/initialized 202；DELETE 终结 204，二次 404', async () => {
  const auth = { Authorization: 'Bearer ' + mainKey };
  const init = await req('POST', '/mcp/service', { headers: auth, body: rpc('initialize', { protocolVersion: '2024-11-05' }, 1) });
  assert.equal(init.status, 200);
  const sid = init.headers.get('mcp-session-id');
  assert.match(sid, /^[0-9a-f]{32}$/);
  const notif = await req('POST', '/mcp/service', { headers: Object.assign({ 'Mcp-Session-Id': sid }, auth), body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
  assert.equal(notif.status, 202);
  const del = await req('DELETE', '/mcp/service', { headers: Object.assign({ 'Mcp-Session-Id': sid }, auth) });
  assert.equal(del.status, 204);
  const del2 = await req('DELETE', '/mcp/service', { headers: Object.assign({ 'Mcp-Session-Id': sid }, auth) });
  assert.equal(del2.status, 404);
  /* 终结后的会话再请求 → 404 + -32001 */
  const gone = await req('POST', '/mcp/service', { headers: Object.assign({ 'Mcp-Session-Id': sid }, auth), body: rpc('tools/list', {}, 2) });
  assert.equal(gone.status, 404);
  assert.equal(JSON.parse(gone.text).error.code, -32001);
});

test('mcpkeys snippet：端口取自 bridge.pid（防 8765-8769 漂移）；key 不回显占位', () => {
  const out = cli(['snippet', '--key', mainKey]);
  const doc = JSON.parse(out);
  assert.equal(doc.mcpServers['open-workbench'].url, BASE + '/mcp/service');
  assert.equal(doc.mcpServers['open-workbench'].headers.Authorization, 'Bearer ' + mainKey);
  const plain = cli(['snippet']);
  assert.match(plain, /<YOUR_API_KEY>/);
});

test('吊销热生效：revoke 后下一请求 401（无需重启桥）', async () => {
  assert.ok(JSON.parse(cli(['revoke', 'e2e-full'])).ok);
  const r = await req('POST', '/mcp/service', { headers: { Authorization: 'Bearer ' + mainKey }, body: rpc('ping', {}) });
  assert.equal(r.status, 401);
  const h = await mcp.handshake('sa-self', { timeoutMs: 15000 });
  assert.equal(h.status, 'unauthorized', '真客户端同样拿到 401 口径');
});

test('审计落盘：成功/越权/限流/未授权尝试都有记录，不含 key 材料', () => {
  const out = JSON.parse(cli(['audit', '--json', '--limit', '500']));
  assert.ok(out.rows.length >= 10);
  const dump = JSON.stringify(out);
  assert.equal(dump.indexOf(mainKey) < 0, true, '审计不得出现明文 key');
  assert.equal(dump.indexOf(burstKey) < 0, true);
  assert.ok(out.rows.some(r => r.k === null && r.http === 401), '未授权尝试被记录');
  assert.ok(out.rows.some(r => r.http === 429), '限流被记录');
  assert.ok(out.rows.some(r => r.ok === true && r.m === 'tools/call' && r.t === 'sa_snapshot_list'), '工具调用带 tool 名');
  assert.ok(out.rows.some(r => r.ok === false && r.http === 403), 'scope 越权被记录');
  const metaId = JSON.parse(cli(['list', '--json'])).keys.filter(k => k.name === 'e2e-meta')[0].id;
  const keyed = JSON.parse(cli(['audit', '--json', '--key', String(metaId)]));
  assert.ok(keyed.rows.length >= 1);
  assert.equal(keyed.rows.every(r => r.n === 'e2e-meta'), true, '--key 按 keyId 过滤');
});

test('list：出站视图无 hash 无明文；state 汇总一致', () => {
  const out = JSON.parse(cli(['list', '--json']));
  assert.equal(out.ok, true);
  assert.equal(JSON.stringify(out).indexOf('hash') < 0, true);
  assert.ok(out.keys.length >= 2);
  assert.equal(out.keys.some(k => k.name === 'e2e-meta' && k.revokedAt == null), true);
});
