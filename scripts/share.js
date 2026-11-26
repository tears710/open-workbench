#!/usr/bin/env node
'use strict';
/* 只读分享：导出快照并用令牌提供只读访问。
 *
 *   npm run share -- export --out <dir> [--with-data --yes] [--force]
 *   npm run share -- serve --dir <dir> [--port 8899] [--token <t>]
 *
 * 默认导出合成数据（demo），不读取仓库里的真实快照；--with-data 需再确认 --yes。
 * serve 只监听 127.0.0.1，令牌可通过 ?t= 或 Authorization: Bearer 传入。
 */
const lib = require('./lib/share');

const HELP = [
  '用法：npm run share -- <export|serve> [...参数]',
  '',
  'export --out <dir>            导出只读快照（默认合成数据）',
  '       [--with-data --yes]    复制本机 data/（含个人数据，谨慎）',
  '       [--force]              输出目录非空时覆盖',
  'serve  --dir <dir>            以令牌提供只读访问（仅 127.0.0.1）',
  '       [--port 8899] [--token <t>]',
  '',
  '示例：npm run share -- export --out /tmp/ow-share',
  '      npm run share -- serve --dir /tmp/ow-share --token <至少16位>'
].join('\n');

function parseArgs(argv) {
  const out = { cmd: argv[0] || '', help: false, out: '', dir: '', port: 8899, token: '', withData: false, yes: false, force: false };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v == null || v.startsWith('--')) throw new Error(a + ' 缺少参数');
      return v;
    };
    if (a === '--out') out.out = val();
    else if (a === '--dir') out.dir = val();
    else if (a === '--port') out.port = Number(val());
    else if (a === '--token') out.token = val();
    else if (a === '--with-data') out.withData = true;
    else if (a === '--yes') out.yes = true;
    else if (a === '--force') out.force = true;
    else if (a === '-h' || a === '--help') out.help = true;
    else throw new Error('未知参数：' + a);
  }
  if (out.port && (!Number.isInteger(out.port) || out.port < 0 || out.port > 65535)) throw new Error('端口不合法');
  return out;
}

function main(argv) {
  let opts;
  try { opts = parseArgs(argv); }
  catch (e) { console.error(e.message + '\n\n' + HELP); return 2; }
  if (opts.help || !opts.cmd) { console.log(HELP); return opts.help ? 0 : 2; }
  if (opts.cmd !== 'export' && opts.cmd !== 'serve') { console.error('未知子命令：' + opts.cmd + '\n\n' + HELP); return 2; }

  if (opts.cmd === 'export') {
    if (!opts.out) { console.error('缺少 --out\n\n' + HELP); return 2; }
    try {
      const r = lib.exportBundle({ out: opts.out, withData: opts.withData, yes: opts.yes, force: opts.force });
      console.log('✔ 已导出 ' + r.files + ' 个文件 → ' + r.out);
      console.log('  mode=' + r.manifest.mode + ' · 含个人数据=' + (r.manifest.containsPersonalData ? '是' : '否'));
      if (r.manifest.containsPersonalData) console.log('  ⚠ 快照包含本机真实数据，分享前请确认接收方与访问控制');
      return 0;
    } catch (e) { console.error('✖ ' + e.message); return 1; }
  }

  if (!opts.dir) { console.error('缺少 --dir\n\n' + HELP); return 2; }
  let token = opts.token;
  if (!token) { token = lib.newToken(); console.log('未指定 --token，已生成一次性令牌'); }
  if (token.length < lib.TOKEN_MIN) { console.error('✖ 令牌至少 ' + lib.TOKEN_MIN + ' 位'); return 2; }
  let server;
  try { server = lib.createServer({ dir: opts.dir, token: token }); }
  catch (e) { console.error('✖ ' + e.message); return 1; }
  server.on('error', e => { console.error('✖ ' + e.message); process.exitCode = 1; });
  server.listen(opts.port, '127.0.0.1', () => {
    const port = server.address().port;
    console.log('只读分享已启动：http://127.0.0.1:' + port + '/?t=' + encodeURIComponent(token));
    console.log('仅监听 127.0.0.1；令牌等同访问权，请通过可信渠道转交。Ctrl+C 结束。');
  });
  process.on('SIGINT', () => server.close(() => process.exit(0)));
  return null;
}

if (require.main === module) {
  const code = main(process.argv.slice(2));
  if (typeof code === 'number') process.exitCode = code;
}

module.exports = { parseArgs, main };
