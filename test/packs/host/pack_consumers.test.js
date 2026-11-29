'use strict';
/* 消费面收缩（60727）：包能力进 caps / 包 live 声明校验 / MCP 默认 scope 收缩与 pack scope 保留 /
 * 包 MCP 工具随包启停 / 桌面分发按包 dist[] 过滤 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const caps = require('../../../scripts/lib/caps');
const plugins = require('../../../scripts/lib/plugins');
const desktop = require('../../../scripts/lib/desktop');
const keysMod = require('../../../scripts/lib/mcpserver/keys');
const mcpserver = require('../../../scripts/lib/mcpserver');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-pack-consumers-'));
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

test('caps.evaluate：extraCaps 与核心同表判定，未知 id 仍按未配置处理', () => {
  const extraCaps = [
    { id: 'pack.demo.ready', t: '示例就绪', grp: 'pack.demo', requires: ['config:bins.python3'] },
    { id: 'pack.demo.missing', t: '示例缺失', grp: 'pack.demo', requires: ['config:pack.demo.absent'] },
    { id: 'pack.demo.dep', t: '示例依赖', grp: 'pack.demo', requires: ['cap:pack.demo.missing'] }
  ];
  const r = caps.evaluate({ cfg: { bins: { python3: 'python3' } }, profile: null, cred: [], extraCaps }, {
    module: () => true, dwsSession: () => true, bridge: () => true
  });
  assert.equal(r['pack.demo.ready'].state, 'ok', '包能力按同一 requires 口径判定');
  assert.equal(r['pack.demo.missing'].state, 'unconfigured');
  assert.equal(r['pack.demo.missing'].missing[0].name, 'pack.demo.absent');
  assert.equal(r['pack.demo.dep'].state, 'unconfigured', '跨表 cap 依赖可解析');
  assert.equal(r['pack.demo.gone'], undefined, '未声明的 id 不凭空出现');
});

test('caps.evaluate：extraCaps 同 id 不覆盖核心能力', () => {
  const r = caps.evaluate({ cfg: {}, profile: null, cred: [], extraCaps: [{ id: 'kb', t: '覆盖', requires: [] }] }, {
    module: () => true, dwsSession: () => true, bridge: () => true
  });
  assert.equal(r.kb.t, '知识库检索', '核心优先');
});

test('manifest：live[] 走包命名空间，通道形状不合法要报错', () => {
  const base = { schema: 2, kind: 'pack', id: 'demo', name: '示例', version: '1.0.0' };
  const ok = plugins.validate(Object.assign({}, base, {
    live: [{ id: 'pack.demo.recent', title: '最近', channel: [{ type: 'mcp', server: 'srv', tool: 'recent' }], ttlMs: 60000 }]
  }));
  assert.deepEqual(ok, []);
  const badId = plugins.validate(Object.assign({}, base, {
    live: [{ id: 'demo.recent', channel: [{ type: 'mcp', server: 'srv', tool: 'recent' }] }]
  }));
  assert.ok(badId.some(e => e.indexOf('live id 需以 pack.demo. 开头') >= 0));
  const badCh = plugins.validate(Object.assign({}, base, {
    live: [{ id: 'pack.demo.recent', channel: [{ type: 'cli', tool: 'x' }] }]
  }));
  assert.ok(badCh.some(e => e.indexOf('channel 项需') >= 0));
});

test('desktop：包目录按 dist[]/pages/data 过滤，未声明文件不进 payload', () => {
  const root = fs.mkdtempSync(path.join(TMP, 'root-'));
  fs.mkdirSync(path.join(root, 'plugins', 'demo'), { recursive: true });
  fs.writeFileSync(path.join(root, 'plugins', 'demo', 'plugin.json'), JSON.stringify({
    schema: 2, kind: 'pack', id: 'demo', name: '示例', version: '1.0.0',
    pages: [{ id: 'demo', file: 'demo.html', entry: 'pages/demo.html', t: '示例' }],
    data: [{ name: 'outline', file: 'data/outline.json' }],
    dist: ['assets/*.css']
  }));
  assert.equal(desktop.wanted('plugins/demo/plugin.json', root), true);
  assert.equal(desktop.wanted('plugins/demo/pages/demo.html', root), true, '页面入口随包分发');
  assert.equal(desktop.wanted('plugins/demo/data/outline.json', root), true, '声明数据集随包分发');
  assert.equal(desktop.wanted('plugins/demo/assets/app.css', root), true, 'dist 通配命中');
  assert.equal(desktop.wanted('plugins/demo/assets/secret.txt', root), false, 'dist 未声明的文件排除');
  assert.equal(desktop.wanted('pages/index.html', root), true, '非包文件不受影响');
});

test('MCP：pack:<id> 工具随包启停出现/消失，停用时调用 403', async () => {
  const home = fs.mkdtempSync(path.join(TMP, 'mcp-'));
  const dataFile = path.join(home, 'dataset.json');
  fs.writeFileSync(dataFile, JSON.stringify({ rows: [1, 2] }));
  const keys = keysMod.create({ file: () => path.join(home, 'keys.json') });
  const key = keys.add('pack-agent', { scopes: ['pack:demo'] }).key;
  let active = true;
  const fakePacks = {
    registry: () => ({ mcp: { tools: [{ plugin: 'demo', name: 'fixture', kind: 'dataset', dataset: 'fixture', scope: 'pack:demo', description: '示例数据集' }] } }),
    resolveData: () => ({ ok: true, abs: dataFile }),
    activePacks: () => (active ? [{ manifest: { id: 'demo' } }] : [])
  };
  const svc = mcpserver.create({
    livegw: { schema: () => ({ ok: true, entries: [] }), handle: async () => ({}) },
    kb: {}, report: {}, notify: {}, inbound: () => null,
    packs: fakePacks, keys, cfg: () => ({}), redact: s => s, root: home
  });
  const server = await svc.listen('127.0.0.1', 0);
  const base = 'http://127.0.0.1:' + server.address().port;
  const auth = { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' };
  const init = await fetch(base + '/mcp/service', {
    method: 'POST', headers: auth, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })
  });
  const sid = init.headers.get('mcp-session-id');
  const sheaders = Object.assign({ 'Mcp-Session-Id': sid }, auth);
  await fetch(base + '/mcp/service', {
    method: 'POST', headers: sheaders, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })
  });
  const list = async () => {
    const r = await fetch(base + '/mcp/service', {
      method: 'POST', headers: sheaders, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    });
    return (await r.json()).result.tools.map(t => t.name);
  };
  const names = await list();
  assert.ok(names.includes('pack_demo_fixture'), '启用包的声明工具进目录');
  const call = await fetch(base + '/mcp/service', {
    method: 'POST', headers: sheaders,
    body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'pack_demo_fixture', arguments: {} } })
  });
  const out = await call.json();
  assert.equal(out.result.isError, undefined);
  assert.match(out.result.content[0].text, /"rows":\[1,2\]/);

  active = false;
  assert.equal((await list()).includes('pack_demo_fixture'), false, '停用后从目录消失');
  const denied = await fetch(base + '/mcp/service', {
    method: 'POST', headers: sheaders,
    body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'pack_demo_fixture', arguments: {} } })
  });
  assert.equal(denied.status, 403);
  assert.match((await denied.json()).error.message, /包未启用/);
  svc.stop();
});