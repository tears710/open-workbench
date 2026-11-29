'use strict';
/* /live 网关：registry 清洗、缓存 TTL/SWR、并发闸、降级链（live → cache → stale → offline/401/502） */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { freePort } = require('../helpers/_net');

const registryMod = require('../../scripts/lib/live/registry');
const cacheMod = require('../../scripts/lib/live/cache');
const gateMod = require('../../scripts/lib/live/gate');
const livegw = require('../../scripts/lib/live');
const mcpauth = require('../../scripts/lib/live/mcpauth');

function tmpdir(t, pre) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), pre));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function entries() {
  return [
    {
      id: 't.a', group: 't', title: 'A 面',
      channel: [{ type: 'mcp', server: 'srv-a', tool: 'tool_a' }],
      args: [{ name: 'ecid', type: 'string', required: true, max: 8, pattern: '^[\\w-]+$' }],
      ttlMs: 1000, swrMs: 60000, budgetMs: 5000
    },
    {
      id: 't.const', group: 't', title: 'constArgs 面',
      channel: [{ type: 'mcp', server: 'srv-b', tool: 'tool_b', constArgs: { toolKey: 'fixed.key' } }],
      args: [{ name: 'pageSize', type: 'string', required: false, def: '20' }],
      ttlMs: 1000, swrMs: 60000, budgetMs: 5000
    },
    {
      id: 't.oauth', group: 't', title: 'oauth 面', auth: 'oauth',
      channel: [{ type: 'mcp', server: 'srv-o', tool: 'tool_o' }],
      args: [],
      ttlMs: 1000, swrMs: 60000, budgetMs: 5000
    },
    {
      id: 't.wrap', group: 't', title: 'param 包裹面',
      channel: [{ type: 'mcp', server: 'srv-w', tool: 'tool_w', constArgs: { toolKey: 'x.y' }, paramKey: 'param' }],
      args: [{ name: 'executorWorkNo', type: 'string', required: true, max: 16, pattern: '^[0-9A-Za-z]+$' }],
      ttlMs: 1000, swrMs: 60000, budgetMs: 5000
    }
  ];
}

test('registry：清洗白名单（必缺/超型/超长/未知参数丢弃/默认值）', () => {
  const reg = registryMod.create(entries());
  assert.equal(reg.clean('nope', {}).ok, false);
  assert.equal(reg.clean('t.a', {}).ok, false, '必填缺失拒');
  assert.equal(reg.clean('t.a', { ecid: 'x'.repeat(9) }).ok, false, '超长拒');
  assert.equal(reg.clean('t.a', { ecid: '../etc' }).ok, false, 'pattern 拒');
  const ok = reg.clean('t.a', { ecid: ' E123 ', junk: 1 });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.args, { ecid: 'E123' }, 'trim + 未知参数丢弃');
  const d = reg.clean('t.const', {});
  assert.deepEqual(d.args, { pageSize: '20' }, '默认值补齐');
  assert.equal(registryMod.create(entries()).get('t.a').ttlMs, 1000);
});

test('cache：内存命中/过期/落盘暖启（新实例读同目录）', t => {
  let now = 1000;
  const dir = tmpdir(t, 'live-cache-');
  const c1 = cacheMod.create({ dir, now: () => now });
  c1.set('k', { v: 1 }, 500, 'note-x');
  assert.equal(c1.get('k').fresh, true);
  now += 501;
  assert.equal(c1.get('k').fresh, false, '过期但仍 hit（SWR 用）');
  const c2 = cacheMod.create({ dir, now: () => now + 10000 });
  const r = c2.get('k');
  assert.equal(r.hit, true, '新实例从盘上恢复');
  assert.deepEqual(r.entry.data, { v: 1 });
  assert.equal(c2.get('missing').hit, false);
});

test('cache.list：/freshness 全量条目（内存∪落盘，只出元数据）', t => {
  const dir = tmpdir(t, 'live-cache-list-');
  const c1 = cacheMod.create({ dir, now: () => 1000 });
  c1.set('a|{"ecid":"E1"}', { v: 1 }, 60000);
  c1.clear(); // 清内存，条目只留在盘上
  const c2 = cacheMod.create({ dir, now: () => 61000 });
  c2.set('b|{"customer":"示例客户丙"}', { v: 2 }, 120000);
  const rows = c2.list();
  assert.equal(rows.length, 2, '盘上 a + 内存 b 都在');
  const a = rows.filter(r => r.id === 'a|{"ecid":"E1"}')[0];
  const b = rows.filter(r => r.id === 'b|{"customer":"示例客户丙"}')[0];
  assert.ok(a && a.at === 1000 && a.ageMs === 60000, '盘上条目年龄按当前时钟算');
  assert.ok(b && b.at === 61000 && b.ageMs === 0, '内存条目年龄为 0');
  assert.ok(!('data' in a) && !('data' in b), '只出元数据，绝不出缓存数据本体');
  assert.equal(rows[0].id, b.id, '按时间新→旧排序');
  const empty = cacheMod.create({ dir: path.join(dir, 'nope') }).list();
  assert.deepEqual(empty, [], '目录不存在按空处理');
});

test('gate：single-flight 合并并发，令牌桶超频拒绝', async () => {
  let upstream = 0;
  const g = gateMod.create({ capacity: 2, refillPerSec: 0, now: () => 5000 });
  const work = () => new Promise(r => setTimeout(() => { upstream++; r('v' + upstream); }, 20));
  const [x, y] = await Promise.all([g.singleflight('k', work), g.singleflight('k', work)]);
  assert.equal(x, y, '同 key 并发应同值');
  assert.equal(upstream, 1, '上游只调一次');
  assert.equal(g.allow('face'), true);
  assert.equal(g.allow('face'), true);
  assert.equal(g.allow('face'), false, '容量 2 用完即拒');
  assert.equal(g.allow('other'), true, '不同面互不影响');
});

function stubCall(log, behavior) {
  return async (server, tool, args, opts) => {
    log.push({ server, tool, args });
    const b = (behavior[server + '/' + tool] || behavior.default);
    return typeof b === 'function' ? b(log.length) : b;
  };
}

test('gateway：live → cache；上游坏 → stale；无缓存 → 502 offline；404/400 参数面', async t => {
  const dir = tmpdir(t, 'live-gw-');
  const log = [];
  const gw = livegw.create({
    registry: registryMod.create(entries()),
    cacheDir: dir,
    gate: gateMod.create({ capacity: 100, refillPerSec: 100 }),
    callTool: stubCall(log, { default: { status: 'ok', data: { hello: 1 }, ms: 5 } })
  });
  const s = gw.schema();
  assert.equal(s.entries.length, 4);
  assert.deepEqual(s.entries[0].via, ['mcp:srv-a']);

  const r1 = await gw.handle('t.a', { ecid: 'E1' }, {});
  assert.equal(r1.code, 200);
  assert.equal(r1.obj.via, 'live');
  assert.deepEqual(r1.obj.data, { hello: 1 });
  const r2 = await gw.handle('t.a', { ecid: 'E1' }, {});
  assert.equal(r2.obj.via, 'cache', '第二次应命中缓存，不再打上游');
  assert.equal(log.length, 1);
  const r3 = await gw.handle('t.a', { ecid: 'E2' }, {});
  assert.equal(r3.obj.via, 'live', '不同参数不同缓存 key');
  assert.equal(log.length, 2);

  const bad = await gw.handle('t.a', {}, {});
  assert.equal(bad.code, 400);
  const unk = await gw.handle('t.nope', {}, {});
  assert.equal(unk.code, 404);

  /* constArgs 与参数清洗合并进调用 */
  await gw.handle('t.const', { pageSize: '50' }, {});
  assert.deepEqual(log[log.length - 1].args, { toolKey: 'fixed.key', pageSize: '50' });

  /* paramKey：业务参数包进对象字段（okr-public 网关契约） */
  await gw.handle('t.wrap', { executorWorkNo: '123456' }, {});
  assert.deepEqual(log[log.length - 1].args, { toolKey: 'x.y', param: { executorWorkNo: '123456' } });
});

test('gateway：上游全挂 → SWR 窗口内回 stale，窗口外 502；oauth 未授权 → 401 need_auth', async t => {
  const dir = tmpdir(t, 'live-gw2-');
  const log = [];
  let mode = 'ok';
  const gw = livegw.create({
    registry: registryMod.create(entries()),
    cacheDir: dir,
    gate: gateMod.create({ capacity: 100, refillPerSec: 100 }),
    callTool: stubCall(log, { default: () => mode === 'ok' ? { status: 'ok', data: { v: 1 }, ms: 3 } : { status: 'down', note: '上游炸了' } }),
    getDef: () => ({ url: 'https://mcp.example/x/mcp' }),
  });
  const first = await gw.handle('t.a', { ecid: 'E9' }, {});
  assert.equal(first.obj.via, 'live');
  /* 等 TTL(1s) 过期再翻上游：新鲜命中不会触上游，直接回 cache */
  await new Promise(r => setTimeout(r, 1100));
  mode = 'down';
  const stale = await gw.handle('t.a', { ecid: 'E9' }, {});
  assert.equal(stale.obj.via, 'stale', 'SWR 窗口内应回上次结果');
  assert.equal(stale.code, 200);
  assert.match(stale.obj.note, /上游/);

  /* 窗口外：把缓存条目 at 改老到 swr(60s) 之前；清内存缓存强制从盘上读 */
  const cacheFile = path.join(dir, encodeURIComponent('t.a|{"ecid":"E9"}') + '.json');
  const j = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  j.at -= 120000;
  fs.writeFileSync(cacheFile, JSON.stringify(j));
  gw.cache.clear();
  const off = await gw.handle('t.a', { ecid: 'E9' }, {});
  assert.equal(off.code, 502);
  assert.equal(off.obj.via, 'offline');

  /* oauth 面：authHeaders 抛 need_auth → 网关 401，且不再尝试后续通道 */
  const o = await gw.handle('t.oauth', {}, {});
  assert.equal(o.code, 401);
  assert.equal(o.obj.code, 'need_auth');
});

test('gateway：force 选项跳过新鲜缓存直打上游（前端 revalidate 用）', async t => {
  const dir = tmpdir(t, 'live-gw3-');
  const log = [];
  let n = 0;
  const gw = livegw.create({
    registry: registryMod.create(entries()),
    cacheDir: dir,
    gate: gateMod.create({ capacity: 100, refillPerSec: 100 }),
    callTool: stubCall(log, { default: () => ({ status: 'ok', data: { n: ++n }, ms: 1 }) })
  });
  const r1 = await gw.handle('t.a', { ecid: 'E1' }, {});
  assert.equal(r1.obj.via, 'live');
  const r2 = await gw.handle('t.a', { ecid: 'E1' }, {});
  assert.equal(r2.obj.via, 'cache');
  const r3 = await gw.handle('t.a', { ecid: 'E1' }, { force: true });
  assert.equal(r3.obj.via, 'live', 'force 应跳过新鲜缓存');
  assert.equal(r3.obj.data.n, 2, 'force 拿到的是上游新值');
  assert.equal(log.length, 2);
});

test('mcpauth：mock 授权服务器全流程（发现→DCR→PKCE 授权→token→authHeaders→deauth）', async t => {
  const home = tmpdir(t, 'mcpauth-home-');
  const prev = process.env.OW_HOME;
  process.env.OW_HOME = home;
  t.after(() => { if (prev == null) delete process.env.OW_HOME; else process.env.OW_HOME = prev; });

  const codes = new Map();
  const srv = require('node:http').createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (u.pathname === '/mcp') {
      res.writeHead(401, { 'WWW-Authenticate': 'Bearer resource_metadata="http://127.0.0.1:' + PORT + '/.well-known/oauth-protected-resource"' });
      res.end('unauthorized');
      return;
    }
    if (u.pathname === '/.well-known/oauth-protected-resource') {
      return send(200, { resource: 'http://127.0.0.1:' + PORT, authorization_servers: ['http://127.0.0.1:' + PORT] });
    }
    if (u.pathname === '/.well-known/oauth-authorization-server') {
      return send(200, {
        issuer: 'http://127.0.0.1:' + PORT,
        authorization_endpoint: 'http://127.0.0.1:' + PORT + '/oauth/authorize',
        token_endpoint: 'http://127.0.0.1:' + PORT + '/oauth/token',
        registration_endpoint: 'http://127.0.0.1:' + PORT + '/oauth/register',
        code_challenge_methods_supported: ['S256']
      });
    }
    if (u.pathname === '/oauth/register') {
      return send(200, { client_id: 'cid-1', client_secret: 'csecret-1', redirect_uris: ['http://127.0.0.1:' + mcpauth.CALLBACK_PORT + '/callback'], scope: 'test.scope' });
    }
    if (u.pathname === '/oauth/authorize') {
      const code = 'code-' + u.searchParams.get('state');
      codes.set(code, { challenge: u.searchParams.get('code_challenge') });
      res.writeHead(302, { Location: 'http://127.0.0.1:' + mcpauth.CALLBACK_PORT + '/callback?code=' + code + '&state=' + u.searchParams.get('state') });
      res.end();
      return;
    }
    if (u.pathname === '/oauth/token') {
      let body = '';
      req.on('data', d => { body += d; });
      req.on('end', () => {
        const p = new URLSearchParams(body);
        if (p.get('grant_type') === 'authorization_code') {
          const meta = codes.get(p.get('code'));
          if (!meta || !p.get('code_verifier') || !p.get('client_secret')) { res.writeHead(400); res.end('bad'); return; }
          return send(200, { access_token: 'at-1', refresh_token: 'rt-1', expires_in: 3600, token_type: 'Bearer', scope: 'test.scope' });
        }
        if (p.get('grant_type') === 'refresh_token') {
          if (p.get('refresh_token') !== 'rt-1') { res.writeHead(400); res.end('bad'); return; }
          return send(200, { access_token: 'at-2', refresh_token: 'rt-2', expires_in: 3600, token_type: 'Bearer' });
        }
        res.writeHead(400); res.end('bad');
      });
      return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const PORT = srv.address().port;
  t.after(() => srv.close());

  const serverUrl = 'http://127.0.0.1:' + PORT + '/mcp';

  const meta = await mcpauth.discover(serverUrl, { force: true });
  assert.equal(meta.resource, 'http://127.0.0.1:' + PORT);
  assert.equal(meta.as.token_endpoint.endsWith('/oauth/token'), true);

  const client = await mcpauth.ensureClient(serverUrl, meta);
  assert.equal(client.client_id, 'cid-1');

  const a = await mcpauth.authorize(serverUrl, { open: false, timeoutMs: 30000 });
  assert.match(a.authUrl, /oauth\/authorize/);
  assert.match(a.authUrl, /code_challenge_method=S256/);
  /* 模拟浏览器：跟着授权 URL 走（302 → 回环回调） */
  await fetch(a.authUrl, { redirect: 'follow' });
  const tok = await a.done;
  assert.equal(tok.access_token, 'at-1');

  const h = await mcpauth.authHeaders(serverUrl);
  assert.equal(h.authorization, 'Bearer at-1');

  /* 过期 → refresh 链（mock 校验 rt-1 → 发 at-2） */
  const fp = path.join(home, 'mcp-tokens', mcpauth.safeName(new URL(serverUrl).host + new URL(serverUrl).pathname) + '.token.json');
  const j = JSON.parse(fs.readFileSync(fp, 'utf8'));
  j.expires_at = Date.now() - 1000;
  fs.writeFileSync(fp, JSON.stringify(j));
  const h2 = await mcpauth.authHeaders(serverUrl);
  assert.equal(h2.authorization, 'Bearer at-2');

  const st = mcpauth.status(serverUrl);
  assert.equal(st.authorized, true);
  assert.equal(JSON.stringify(st).includes('at-2'), false, '状态视图绝不含 token 本体');

  const de = mcpauth.deauthorize(serverUrl);
  assert.equal(de.ok, true);
  assert.equal(mcpauth.status(serverUrl).authorized, false);
});

test('桥端到端：/live 路由接线（schema / 404 / 参数 400 / auth 状态视图）', async t => {
  const sroot = fs.mkdtempSync(path.join(os.tmpdir(), 'live-root-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'live-home-'));
  t.after(() => { fs.rmSync(sroot, { recursive: true, force: true }); fs.rmSync(home, { recursive: true, force: true }); });
  const PORT = await freePort();
  const BASE = 'http://127.0.0.1:' + PORT;
  const { spawn } = require('node:child_process');
  const child = spawn(process.execPath, [path.join(__dirname, '..', '..', 'scripts', 'bridge.js')], {
    env: Object.assign({}, process.env, { OW_HOME: home, OW_ROOT: sroot, OW_BRIDGE_PORT: String(PORT), OW_EVENTS_HOST: 'off' }),
    stdio: ['ignore', 'ignore', 'inherit']
  });
  t.after(() => { try { child.kill(); } catch (e) { /* 已退出 */ } });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    try { const r = await fetch(BASE + '/health'); up = r.ok; } catch (e) { await new Promise(r => setTimeout(r, 100)); }
  }
  assert.ok(up, '桥应启动');
  const req = async (p, hdrs) => { const r = await fetch(BASE + p, { headers: Object.assign({ 'X-Open-Workbench': '1' }, hdrs || {}) }); return { status: r.status, text: await r.text() }; };

  const schema = await req('/live/schema');
  assert.equal(schema.status, 200);
  const entries = JSON.parse(schema.text).entries;
  assert.ok(entries.length >= 6, 'P0 目录六个数据面');
  assert.ok(entries.some(e => e.id === 'cust.base' && e.args[0].name === 'ecid'));

  assert.equal((await req('/live/definitely-nope')).status, 404);
  assert.equal((await req('/live/cust.base')).status, 400, '缺必填参数 400');

  const authList = await req('/live/auth');
  assert.equal(authList.status, 200);
  const servers = JSON.parse(authList.text).servers;
  assert.ok(Array.isArray(servers), 'auth 状态视图可读（本机未配置时可为空数组）');

  const fr = await req('/freshness');
  assert.equal(fr.status, 200);
  const fj = JSON.parse(fr.text);
  assert.equal(fj.ok, true);
  assert.ok(Array.isArray(fj.snapshots), '快照 mtime 列表（临时根可为空）');
  assert.ok(Array.isArray(fj.live), 'live-cache 年龄列表');
  assert.equal(fj.busy, null, '空闲时无运行中 job');
  assert.ok('now' in fj);
});
