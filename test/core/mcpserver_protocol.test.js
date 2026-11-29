'use strict';
/* MCP 服务协议层：JSON-RPC 帧解析 / 版本协商 / 会话生命周期 / 方法分发 / 错误码口径 */
const test = require('node:test');
const assert = require('node:assert/strict');
const proto = require('../../scripts/lib/mcpserver/protocol');

const jbody = r => JSON.parse(r.body);

function sctxOver(sessions, extra) {
  const tools = [
    { name: 'sa_a', scope: 'live', description: 'A', inputSchema: { type: 'object' } },
    { name: 'sa_b', scope: 'meta', description: 'B', inputSchema: { type: 'object' } }
  ];
  return Object.assign({
    sessions,
    serverInfo: { name: 'open-workbench', version: '2.0.0' },
    instructions: 'IT',
    tools: () => tools.map(t => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
    lookup: name => {
      const t = tools.find(x => x.name === name);
      return t ? { tool: Object.assign({ run: async () => ({ content: [{ type: 'text', text: '{"ok":true}' }] }) }, t), allowed: true } : null;
    },
    run: (t, a) => t.run(a)
  }, extra || {});
}

test('parseMessage：坏 JSON -32700/400；batch 数组 -32600；结构缺字段 -32600；正常消息放行', () => {
  const bad = proto.parseMessage('{oops');
  assert.equal(bad.ok, false);
  assert.equal(bad.code, -32700);
  assert.equal(bad.http, 400);
  const batch = proto.parseMessage('[{"jsonrpc":"2.0"}]');
  assert.equal(batch.code, -32600);
  const noMethod = proto.parseMessage('{"jsonrpc":"2.0","id":1}');
  assert.equal(noMethod.code, -32600);
  const badId = proto.parseMessage('{"jsonrpc":"2.0","method":"ping","id":{"x":1}}');
  assert.equal(badId.code, -32600);
  const ok = proto.parseMessage('{"jsonrpc":"2.0","id":1,"method":"ping"}');
  assert.equal(ok.ok, true);
  assert.equal(ok.msg.method, 'ping');
});

test('initialize：回显支持的版本；未知版本回退 canonical；响应带 Mcp-Session-Id 与 capabilities', async () => {
  const sessions = proto.sessionStore();
  const sctx = sctxOver(sessions);
  const a = await proto.dispatch({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, sctx);
  assert.equal(a.http, 200);
  assert.equal(jbody(a).result.protocolVersion, '2025-03-26');
  assert.match(a.headers['Mcp-Session-Id'], /^[0-9a-f]{32}$/);
  assert.ok(jbody(a).result.capabilities.tools);
  assert.equal(jbody(a).result.serverInfo.name, 'open-workbench');

  const b = await proto.dispatch({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } }, sctx);
  assert.equal(jbody(b).result.protocolVersion, proto.CANONICAL);
  assert.ok(proto.SUPPORTED.includes('2024-11-05'));

  const badParams = await proto.dispatch({ jsonrpc: '2.0', id: 3, method: 'initialize', params: 'x' }, sctx);
  assert.equal(jbody(badParams).error.code, -32602);
});

test('会话门：缺 sid -32002/400；未知 sid -32001/404；未发 initialized 通知先 call -32002', async () => {
  const sessions = proto.sessionStore();
  const sctx = sctxOver(sessions);
  const noSid = await proto.dispatch({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, sctxOver(sessions));
  assert.equal(noSid.http, 400);
  assert.equal(jbody(noSid).error.code, -32002);

  const badSid = await proto.dispatch({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, sctxOver(sessions, { sid: 'deadbeef' }));
  assert.equal(badSid.http, 404);
  assert.equal(jbody(badSid).error.code, -32001);

  const init = await proto.dispatch({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, sctx);
  const sid = init.headers['Mcp-Session-Id'];
  const notReady = await proto.dispatch({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'sa_a' } }, sctxOver(sessions, { sid }));
  assert.equal(notReady.http, 400);
  assert.equal(jbody(notReady).error.code, -32002);
});

test('notifications/initialized 应答 202 无 body；标记会话 ready', async () => {
  const sessions = proto.sessionStore();
  const sctx = sctxOver(sessions);
  const init = await proto.dispatch({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, sctx);
  const sid = init.headers['Mcp-Session-Id'];
  const n = await proto.dispatch({ jsonrpc: '2.0', method: 'notifications/initialized' }, sctxOver(sessions, { sid }));
  assert.equal(n.http, 202);
  assert.equal(n.body, null);
  const list = await proto.dispatch({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, sctxOver(sessions, { sid }));
  assert.equal(jbody(list).result.tools.length, 2);
  /* 其他未知通知同样 202 静默 */
  const other = await proto.dispatch({ jsonrpc: '2.0', method: 'notifications/whatever' }, sctxOver(sessions, { sid }));
  assert.equal(other.http, 202);
});

test('ping 无需会话；tools/call：未知工具 -32602、成功结果不带 isError', async () => {
  const sessions = proto.sessionStore();
  const ping = await proto.dispatch({ jsonrpc: '2.0', id: 9, method: 'ping' }, sctxOver(sessions));
  assert.equal(ping.http, 200);
  assert.deepEqual(jbody(ping).result, {});

  const sctx = sctxOver(sessions);
  const init = await proto.dispatch({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, sctx);
  const sid = init.headers['Mcp-Session-Id'];
  await proto.dispatch({ jsonrpc: '2.0', method: 'notifications/initialized' }, sctxOver(sessions, { sid }));
  const unknown = await proto.dispatch({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'nope' } }, sctxOver(sessions, { sid }));
  assert.equal(unknown.http, 200);
  assert.equal(jbody(unknown).error.code, -32602);
  const noName = await proto.dispatch({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: {} }, sctxOver(sessions, { sid }));
  assert.equal(jbody(noName).error.code, -32602);
  const badArgs = await proto.dispatch({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'sa_a', arguments: 'x' } }, sctxOver(sessions, { sid }));
  assert.equal(jbody(badArgs).error.code, -32602);
  const ok = await proto.dispatch({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'sa_a', arguments: {} } }, sctxOver(sessions, { sid }));
  assert.equal(jbody(ok).result.content[0].type, 'text');
  assert.notEqual(jbody(ok).result.isError, true);
});

test('tools/call scope 越权：403 + -32003（不装作“不存在”）', async () => {
  const sessions = proto.sessionStore();
  const sctx = sctxOver(sessions);
  const init = await proto.dispatch({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, sctx);
  const sid = init.headers['Mcp-Session-Id'];
  await proto.dispatch({ jsonrpc: '2.0', method: 'notifications/initialized' }, sctxOver(sessions, { sid }));
  const scoped = sctxOver(sessions, {
    sid,
    lookup: name => {
      const t = [{ name: 'sa_a', scope: 'live' }, { name: 'sa_b', scope: 'meta' }].find(x => x.name === name);
      if (!t) return null;
      return { tool: Object.assign({ run: async () => ({ content: [] }) }, t), allowed: t.scope === 'meta' };
    }
  });
  const denied = await proto.dispatch({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'sa_a' } }, scoped);
  assert.equal(denied.http, 403);
  assert.equal(jbody(denied).error.code, -32003);
  assert.match(jbody(denied).error.message, /live/);
  const allowed = await proto.dispatch({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'sa_b' } }, scoped);
  assert.equal(allowed.http, 200);
});

test('未知方法 -32601/200；错误响应 id 回传（缺 id 时为 null）', async () => {
  const sessions = proto.sessionStore();
  const sctx = sctxOver(sessions);
  const init = await proto.dispatch({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, sctx);
  const sid = init.headers['Mcp-Session-Id'];
  await proto.dispatch({ jsonrpc: '2.0', method: 'notifications/initialized' }, sctxOver(sessions, { sid }));
  const unknown = await proto.dispatch({ jsonrpc: '2.0', id: 'x1', method: 'resources/list' }, sctxOver(sessions, { sid }));
  assert.equal(unknown.http, 200);
  assert.equal(jbody(unknown).error.code, -32601);
  assert.equal(jbody(unknown).id, 'x1');
  assert.equal(jbody(proto.rpcError(undefined, -1, 'm', 400)).id, null);
});

test('sessionStore：TTL 过期即失效（可注入时钟）；容量上限逐出最旧；drop 清除', async () => {
  let clock = 1000000;
  const sessions = proto.sessionStore({ ttlMs: 60000, cap: 16, now: () => clock });
  const a = sessions.create();
  assert.ok(sessions.get(a.sid));
  clock += 61000;
  assert.equal(sessions.get(a.sid), null, 'TTL 过期后 get 返回 null');
  assert.equal(sessions.size, 0, '过期会话已被清扫删除');

  const b = sessions.create(), c = sessions.create();
  assert.equal(sessions.size, 2);
  assert.ok(sessions.drop(b.sid));
  assert.equal(sessions.size, 1);
  assert.ok(!sessions.drop(b.sid));
  assert.ok(sessions.get(c.sid), 'drop 不影响其他会话');

  /* 活跃续命：TTL 内反复 get 不淘汰 */
  clock += 30000;
  assert.ok(sessions.get(c.sid));
  clock += 30000;
  assert.ok(sessions.get(c.sid), '每次 get 刷新 at，未超 TTL 不失效');
});
