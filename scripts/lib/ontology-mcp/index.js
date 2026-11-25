#!/usr/bin/env node
'use strict';
/* Open Workbench · 本体 MCP 服务（独立 stdio 服务，不挂本地桥、不进 /mcp/service）
 *
 * 传输：stdio —— 每行一个 JSON-RPC 2.0 帧（MCP 本地服务标准形态）；
 * 协议：复用 scripts/lib/mcpserver/protocol.js（传输无关层），单会话模型；
 * 数据：只读 data/ontology_graph.json（scripts/ontology 物化），桥不在也能用；
 * 鉴权：stdio 面免 key（同主流本地 MCP）；HTTP 面预留 sao_ keyspace（scripts/lib/mcpserver/keys.js 工厂），本期不开。
 *
 * 注册到 Qoder：node scripts/setup.js mcp-register ontology（写宿主 settings.json，需 mcp.hostWrite=true）。
 */
const readline = require('readline');
const proto = require('../mcpserver/protocol');
const tools = require('./tools');
const pkg = require('../../../package.json');

const sessions = proto.sessionStore({});
let sid = null; /* stdio 单会话：initialize 应答的 Mcp-Session-Id 即本会话 */

const sctx = {
  get sid() { return sid; },
  sessions,
  serverInfo: { name: 'sa-ontology', version: String(pkg.version || '0') },
  instructions: 'Open Workbench 个人本体只读面：人脉/群/客户/商机的查询与关系展开。数据为本地快照，新鲜度见 sa_ontology_stats。',
  tools: () => tools.catalog(),
  lookup: name => { const t = tools.get(name); return t ? { tool: t, allowed: true } : null; },
  run: (tool, args) => Promise.resolve().then(() => tools.run(tool, args))
};

function write(out) {
  if (out && out.body) process.stdout.write(out.body + '\n');
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });
rl.on('line', line => {
  const s = String(line || '').trim();
  if (!s) return;
  const parsed = proto.parseMessage(s);
  if (!parsed.ok) { write(proto.rpcError(null, parsed.code, parsed.note, parsed.http)); return; }
  Promise.resolve(proto.dispatch(parsed.msg, sctx))
    .then(out => {
      if (out && out.headers && out.headers['Mcp-Session-Id']) sid = out.headers['Mcp-Session-Id'];
      write(out);
    })
    .catch(() => write(proto.rpcError(parsed.msg.id, -32603, 'Internal error')));
});
