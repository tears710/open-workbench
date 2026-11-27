#!/usr/bin/env node
'use strict';
/* 只读分享 / 团队空间：导出快照并提供只读访问。
 *
 *   npm run share -- export --out <dir> [--with-data --yes] [--force]
 *   npm run share -- serve --dir <dir> [--port 8899] [--token <t> | --users <users.json>]
 *   npm run share -- passwd --users <users.json> --name <n> --role <r>   # 口令从 stdin 读
 *   npm run share -- acl --users <users.json> --path data/ --roles admin,editor
 *   npm run share -- acl --users <users.json> --path data/ --remove
 *
 * 默认导出合成数据（demo），不读取仓库里的真实快照；--with-data 需再确认 --yes。
 * serve 只监听 127.0.0.1；团队模式（--users）走登录 + 按文件 ACL，令牌仍可作管理员应急入口。
 */
const fs = require('fs');
const lib = require('./lib/share');
const team = require('./lib/team');

const HELP = [
  '用法：npm run share -- <export|serve|passwd|acl> [...参数]',
  '',
  'export --out <dir>            导出只读快照（默认合成数据）',
  '       [--with-data --yes]    复制本机 data/（含个人数据，谨慎）',
  '       [--force]              输出目录非空时覆盖',
  'serve  --dir <dir>            提供只读访问（仅 127.0.0.1）',
  '       [--port 8899] [--token <t> | --users <users.json>]',
  'passwd --users <file> --name <n> --role <r>',
  '                              新增/重置口令（口令从 stdin 管道读入，不走命令行）',
  'acl    --users <file> --path <rel> --roles <a,b>',
  '       [--remove]             增改/删除按文件 ACL 规则',
  '',
  '示例：npm run share -- export --out /tmp/ow-share',
  '      npm run share -- serve --dir /tmp/ow-share --token <至少16位>',
  '      printf %s "team-password-123" | npm run share -- passwd --users /tmp/users.json --name alice --role admin',
  '      npm run share -- serve --dir /tmp/ow-share --users /tmp/users.json'
].join('\n');

function parseArgs(argv) {
  const out = {
    cmd: argv[0] || '', help: false, out: '', dir: '', port: 8899, token: '',
    withData: false, yes: false, force: false,
    users: '', name: '', role: '', path: '', roles: '', remove: false
  };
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
    else if (a === '--users') out.users = val();
    else if (a === '--name') out.name = val();
    else if (a === '--role') out.role = val();
    else if (a === '--path') out.path = val();
    else if (a === '--roles') out.roles = val();
    else if (a === '--remove') out.remove = true;
    else if (a === '--with-data') out.withData = true;
    else if (a === '--yes') out.yes = true;
    else if (a === '--force') out.force = true;
    else if (a === '-h' || a === '--help') out.help = true;
    else throw new Error('未知参数：' + a);
  }
  if (out.port && (!Number.isInteger(out.port) || out.port < 0 || out.port > 65535)) throw new Error('端口不合法');
  return out;
}

function readPassword() {
  let raw;
  try { raw = fs.readFileSync(0, 'utf8'); }
  catch (e) { throw new Error('无法从 stdin 读取口令：请用管道传入（printf %s "..." | npm run share -- passwd ...）'); }
  const pw = String(raw).replace(/[\r\n]+$/, '');
  if (!pw) throw new Error('口令为空：请用管道从 stdin 传入');
  return pw;
}

function main(argv) {
  let opts;
  try { opts = parseArgs(argv); }
  catch (e) { console.error(e.message + '\n\n' + HELP); return 2; }
  if (opts.help || !opts.cmd) { console.log(HELP); return opts.help ? 0 : 2; }
  if (['export', 'serve', 'passwd', 'acl'].indexOf(opts.cmd) < 0) { console.error('未知子命令：' + opts.cmd + '\n\n' + HELP); return 2; }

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

  if (opts.cmd === 'passwd') {
    if (!opts.users || !opts.name || !opts.role) { console.error('passwd 需要 --users / --name / --role\n\n' + HELP); return 2; }
    try {
      const r = team.upsertUser(opts.users, { name: opts.name, role: opts.role, password: readPassword() });
      console.log('✔ ' + (r.created ? '已新增' : '已重置') + '用户 ' + r.name + '（' + r.role + '），共 ' + r.users + ' 人');
      console.log('  配置：' + opts.users + '（0600；口令只存 scrypt 哈希）');
      return 0;
    } catch (e) { console.error('✖ ' + e.message); return 1; }
  }

  if (opts.cmd === 'acl') {
    if (!opts.users || !opts.path) { console.error('acl 需要 --users / --path\n\n' + HELP); return 2; }
    if (!opts.remove && !opts.roles) { console.error('acl 需要 --roles（或用 --remove）\n\n' + HELP); return 2; }
    try {
      const r = team.setAcl(opts.users, { path: opts.path, roles: opts.roles, remove: opts.remove });
      console.log('✔ ACL ' + r.path + '：' + r.action + '（共 ' + r.rules + ' 条）');
      return 0;
    } catch (e) { console.error('✖ ' + e.message); return 1; }
  }

  if (!opts.dir) { console.error('缺少 --dir\n\n' + HELP); return 2; }
  let users = null;
  if (opts.users) {
    if (lib.inside(opts.dir, opts.users)) { console.error('✖ users.json 不能放在分享目录内（哈希会随快照暴露）'); return 2; }
    try { users = team.loadConfig(opts.users); }
    catch (e) { console.error('✖ ' + e.message); return 1; }
  }
  let token = opts.token;
  if (!users && !token) { token = lib.newToken(); console.log('未指定 --token，已生成一次性令牌'); }
  if (token && token.length < lib.TOKEN_MIN) { console.error('✖ 令牌至少 ' + lib.TOKEN_MIN + ' 位'); return 2; }
  let server;
  try { server = lib.createServer({ dir: opts.dir, token: token || '', users: users }); }
  catch (e) { console.error('✖ ' + e.message); return 1; }
  server.on('error', e => { console.error('✖ ' + e.message); process.exitCode = 1; });
  server.listen(opts.port, '127.0.0.1', () => {
    const port = server.address().port;
    if (users) console.log('团队空间（只读）已启动：http://127.0.0.1:' + port + '/__login');
    else console.log('只读分享已启动：http://127.0.0.1:' + port + '/?t=' + encodeURIComponent(token));
    if (users) console.log('用户 ' + users.users.length + ' 人 · ACL ' + users.acl.length + ' 条' + (token ? ' · 令牌可作管理员应急入口' : ''));
    console.log('仅监听 127.0.0.1；' + (users ? '口令由管理员线下发放，会话保存在内存。' : '令牌等同访问权，请通过可信渠道转交。') + 'Ctrl+C 结束。');
  });
  process.on('SIGINT', () => server.close(() => process.exit(0)));
  return null;
}

if (require.main === module) {
  const code = main(process.argv.slice(2));
  if (typeof code === 'number') process.exitCode = code;
}

module.exports = { parseArgs, main };
