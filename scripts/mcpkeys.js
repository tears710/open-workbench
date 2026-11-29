#!/usr/bin/env node
'use strict';
/*
 * Open Workbench · MCP 服务 key 管理 CLI（零交互，可脚本化）
 *
 *   node scripts/mcpkeys.js add --name <名称> [--scopes live,snapshot,kb,report,meta,task] [--note <备注>]
 *                                [--capacity 20] [--refill 0.2]
 *   node scripts/mcpkeys.js list [--json]
 *   node scripts/mcpkeys.js revoke <id|hint|完整 key|名称>
 *   node scripts/mcpkeys.js audit [--key <id>] [--limit 50]
 *   node scripts/mcpkeys.js snippet [--key <owk_…>] [--url <http://host:port>]
 *
 * key 明文只在 add 应答里出现一次（文件只存 sha256 哈希）；snippet 的端口从
 * ~/.open-workbench/bridge.pid 读实际值（8765-8769 会漂移），无 pid 文件回退 8765。
 * 写操作（add/revoke）下一请求即生效——桥侧 mtime 热重载，无需重启。
 */
const path = require('path');
const config = require('./lib/config');
const keys = require('./lib/mcpserver/keys');
const auditMod = require('./lib/mcpserver/audit');

function out(obj) { console.log(JSON.stringify(obj)); }
function fail(error, usage) {
  out(Object.assign({ ok: false, error }, usage ? { usage: USAGE } : {}));
  process.exitCode = 1;
}
const USAGE = [
  'add --name <名称> [--scopes a,b] [--note <备注>] [--capacity N] [--refill R]',
  'list [--json]',
  'revoke <id|hint|完整key|名称>',
  'audit [--key <id>] [--limit N]',
  'snippet [--key <owk_…>] [--url <base>]'
].join(' | ');

/* --key value / --flag 两种形态；位置参数收集到 rest */
function parseArgs(argv) {
  const flag = {}, rest = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].indexOf('--') === 0) {
      const k = argv[i].slice(2);
      if (k === 'json') { flag.json = true; continue; }
      flag[k] = argv[i + 1] && argv[i + 1].indexOf('--') !== 0 ? argv[++i] : true;
    } else rest.push(argv[i]);
  }
  return { flag, rest };
}

function bridgePort() {
  const pid = config.readJson(path.join(config.paths().home, 'bridge.pid'));
  const p = pid && Number(pid.port);
  return p >= 1024 && p <= 65535 ? p : 8765;
}

function snippetText(rawKey, baseUrl) {
  const port = bridgePort();
  const base = baseUrl || ('http://127.0.0.1:' + port);
  const key = rawKey || '<YOUR_API_KEY>';
  return JSON.stringify({
    mcpServers: {
      'open-workbench': {
        type: 'http',
        url: base.replace(/\/$/, '') + '/mcp/service',
        headers: { Authorization: 'Bearer ' + key }
      }
    }
  }, null, 2);
}

function cmdAdd(flag) {
  const name = String(flag.name || '').trim();
  if (!name) return fail('add 需要 --name <名称>（便于审计追溯，如 qoder / deepseek）');
  let scopes = null;
  if (flag.scopes != null && flag.scopes !== true) {
    scopes = String(flag.scopes).split(',').map(s => s.trim()).filter(Boolean);
    const bad = scopes.filter(s => !keys.isScope(s));
    if (bad.length) return fail('未知 scope：' + bad.join(',') + '（可选：' + keys.SCOPES.join(',') + ' 或 pack:<包id>；缺省= ' + keys.DEFAULT_SCOPES.join(',') + '）');
    if (!scopes.length) return fail('--scopes 不能为空');
  }
  const r = keys.add(name, {
    scopes,
    note: flag.note != null && flag.note !== true ? String(flag.note) : '',
    capacity: flag.capacity != null && flag.capacity !== true ? Number(flag.capacity) : undefined,
    refillPerSec: flag.refill != null && flag.refill !== true ? Number(flag.refill) : undefined
  });
  out(Object.assign({ ok: true, cmd: 'add', key: r.key, record: r.record, note: '明文 key 只显示这一次；接入片段见 snippet 字段' }, { snippet: snippetText(r.key) }));
}

function cmdList(flag) {
  const list = keys.list();
  if (flag.json) return out({ ok: true, cmd: 'list', keys: list, state: keys.state() });
  if (!list.length) {
    console.log('（尚无 key —— add 一枚后 MCP 服务在 enabled=auto 下自动开启）');
    return;
  }
  console.log('id  名称              scope                          限流              状态    最近使用');
  for (const k of list) {
    const row = [
      String(k.id).padEnd(3),
      k.name.slice(0, 16).padEnd(17),
      (k.scopes.length ? k.scopes.join(',') : '(无权限)').padEnd(30),
      (k.rateLimit ? k.rateLimit.capacity + '/' + k.rateLimit.refillPerSec + '/s' : '20/0.2/s').padEnd(17),
      k.revokedAt ? '已吊销' : '有效',
      k.lastUsedAt || '—'
    ];
    console.log(row.join(' '));
  }
  const st = keys.state();
  console.log('共 ' + st.total + ' 枚（有效 ' + st.active + ' · 已吊销 ' + st.revoked + '）· ' + st.file);
}

function cmdRevoke(rest) {
  const ref = rest[0];
  if (!ref) return fail('用法：revoke <id|hint|完整key|名称>', true);
  const rec = keys.revoke(ref);
  if (!rec) return fail('未找到匹配的有效 key：' + ref + '（list 查看 id/hint/名称）');
  out({ ok: true, cmd: 'revoke', record: rec, note: '已吊销，桥侧下一请求即生效（mtime 热重载）' });
}

function cmdAudit(flag) {
  const a = auditMod.create({});
  const keyId = flag.key != null && flag.key !== true ? Number(flag.key) : null;
  const limit = flag.limit != null && flag.limit !== true ? Number(flag.limit) : 50;
  const rows = a.recent({ limit: isFinite(limit) ? limit : 50, keyId: isFinite(keyId) ? keyId : null });
  if (flag.json) return out({ ok: true, cmd: 'audit', rows, file: a.file() });
  if (!rows.length) { console.log('（暂无调用记录）· ' + a.file()); return; }
  for (const r of rows.slice().reverse()) {
    const who = r.k != null ? (r.n || 'key-' + r.k) : '未授权';
    console.log([r.at, who.padEnd(16), String(r.m || '-').padEnd(24), String(r.t || '-').padEnd(28), r.ok ? 'ok ' : 'FAIL', 'http ' + r.http, (r.ms != null ? r.ms + 'ms' : '')].join(' '));
  }
  console.log('最近 ' + rows.length + ' 条 · ' + a.file());
}

function cmdSnippet(flag) {
  const raw = flag.key != null && flag.key !== true ? String(flag.key) : '';
  if (raw && !/^owk_[0-9a-f]{32}$/.test(raw)) return fail('--key 形态不对（应为 owk_ + 32 位十六进制）');
  console.log(snippetText(raw, flag.url != null && flag.url !== true ? String(flag.url) : null));
  if (!raw) console.log('（<YOUR_API_KEY> 换成 add 应答里的明文 key；无 Authorization 头能力的宿主可用 url 追加 ?key=<KEY>）');
}

function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  const { flag, rest } = parseArgs(argv.slice(1));
  if (cmd === 'add') return cmdAdd(flag);
  if (cmd === 'list') return cmdList(flag);
  if (cmd === 'revoke') return cmdRevoke(rest);
  if (cmd === 'audit') return cmdAudit(flag);
  if (cmd === 'snippet') return cmdSnippet(flag);
  return fail('未知命令：' + (cmd || '(空)'), true);
}

try {
  main();
} catch (e) {
  console.log(JSON.stringify({ ok: false, error: String((e && e.message) || e).slice(0, 200) }));
  process.exitCode = 1;
}
