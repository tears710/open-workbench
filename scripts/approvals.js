#!/usr/bin/env node
'use strict';
/*
 * 一次性审批令牌 CLI（scripts/lib/approvals.js）
 *
 *   node scripts/approvals.js issue --kind report.weekly [--ref W47] [--by agent:qoder] [--ttl 10]
 *   node scripts/approvals.js list [--state issued|used|revoked|expired] [--limit 20] [--json]
 *   node scripts/approvals.js revoke <id>
 *
 * 令牌只绑 kind，ref / by 非空时一并绑定；默认 10 分钟、单次有效，账本在 OW_HOME/approvals.json（0600）。
 */
const approvals = require('./lib/approvals');

function parseArgs(argv) {
  const a = { cmd: '', opts: {}, pos: [] };
  const args = (argv || []).slice();
  if (args.length && !String(args[0]).startsWith('-')) a.cmd = args.shift();
  for (let i = 0; i < args.length; i++) {
    const s = args[i];
    if (s.startsWith('--')) {
      const k = s.slice(2);
      const v = args[i + 1] != null && !String(args[i + 1]).startsWith('--') ? args[++i] : true;
      a.opts[k] = v;
    } else a.pos.push(s);
  }
  return a;
}

function usage() {
  return [
    '用法：',
    '  node scripts/approvals.js issue --kind <kind> [--ref <标签>] [--by <agent:名>] [--ttl 分钟] [--note 说明]',
    '  node scripts/approvals.js list [--state issued|used|revoked|expired] [--limit 20] [--json]',
    '  node scripts/approvals.js revoke <id>',
    '任务类型：' + require('./lib/tasks/inbound').KINDS.join(' / ')
  ].join('\n');
}

function main(argv) {
  const a = parseArgs(argv);
  const svc = approvals.create({});
  if (a.cmd === 'issue') {
    if (!a.opts.kind) { console.error('缺少 --kind\n' + usage()); return 2; }
    const ttl = a.opts.ttl != null ? Math.round(Number(a.opts.ttl) * 60000) : undefined;
    const r = svc.issue({ kind: a.opts.kind, ref: a.opts.ref, by: a.opts.by, note: a.opts.note, ttlMs: ttl });
    if (!r.ok) { console.error(r.note); return 1; }
    console.log('审批令牌：' + r.approval.id);
    console.log('  绑定：kind=' + r.approval.kind
      + (r.approval.ref ? ' · ref=' + r.approval.ref : '')
      + (r.approval.by ? ' · by=' + r.approval.by : ''));
    console.log('  有效期至：' + r.approval.expiresAt + '（单次使用）');
    console.log('把该 id 作为 sa_task_submit 的 approval 参数提交。');
    return 0;
  }
  if (a.cmd === 'list') {
    const r = svc.list({ state: a.opts.state, limit: a.opts.limit });
    if (a.opts.json === true) { console.log(JSON.stringify(r, null, 2)); return 0; }
    if (!r.items.length) { console.log('（无记录）'); return 0; }
    for (const it of r.items) {
      console.log([it.id, it.state, it.kind, it.ref || '-', it.expiresAt].join('  '));
    }
    return 0;
  }
  if (a.cmd === 'revoke') {
    const r = svc.revoke(a.pos[0] || a.opts.id);
    if (!r.ok) { console.error(r.note); return 1; }
    console.log('已吊销：' + r.approval.id);
    return 0;
  }
  console.error(usage());
  return 2;
}

module.exports = { parseArgs, main };

if (require.main === module) process.exitCode = main(process.argv.slice(2));
