#!/usr/bin/env node
'use strict';
/* 测试夹具：最小 stdio MCP 服务器，只回 initialize 与 tools/list。
 * 故意在 JSON 前打一行告警文本——真实 CLI（如 dws）就会这样，用来验证逐行取 JSON 的解析口径。
 * 工具数由 argv[2] 决定（默认 2），便于断言 toolCount。 */
const N = Math.max(0, parseInt(process.argv[2] || '2', 10));
let buf = '';
process.stderr.write('⚠️  夹具告警行：不是 JSON，应被跳过\n');
function send(obj) { process.stdout.write(JSON.stringify(obj) + '\n'); }
process.stdin.on('data', d => {
  buf += d.toString();
  const lines = buf.split('\n');
  buf = lines.pop();
  for (const ln of lines) {
    if (!ln.trim()) continue;
    let m;
    try { m = JSON.parse(ln); } catch (e) { continue; }
    if (m.method === 'initialize') {
      send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'fake-mcp', version: '0.0.1' } } });
    } else if (m.method === 'tools/list') {
      send({ jsonrpc: '2.0', id: m.id, result: { tools: Array.from({ length: N }, (_, i) => ({ name: 'fake_tool_' + i, description: '夹具工具', inputSchema: { type: 'object' } })) } });
    } else if (m.method === 'tools/call') {
      const name = (m.params || {}).name || '', args = (m.params || {}).arguments || {};
      if (name === 'reject_tool') {
        send({ jsonrpc: '2.0', id: m.id, error: { code: -32602, message: '未知工具：' + name } });
      } else if (name === 'fail_tool') {
        send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: '工具内部失败：' + String(args.echo || '') }], isError: true } });
      } else if (name === 'raw_tool') {
        send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: '非 JSON 纯文本结果' }, { type: 'image', data: '略' }], isError: false } });
      } else {
        send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: JSON.stringify({ tool: name, echo: args }) }], isError: false } });
      }
    }
  }
});
