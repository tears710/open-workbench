#!/usr/bin/env node
'use strict';
/* 插件市场（本地目录）：无界面管理已启用的页面扩展。
 *
 *   npm run plugins -- list [--json]
 *   npm run plugins -- validate [<id>]
 *   npm run plugins -- install <id> [--force] [--dry-run] [--require-signature]
 *   npm run plugins -- enable|disable <id>
 *   npm run plugins -- uninstall <id>
 *   npm run plugins -- keygen [--key-id <id>] [--out <dir>]
 *   npm run plugins -- sign <id> --key <私钥.pem> [--key-id <id>]
 *   npm run plugins -- verify [<id>] [--key <公钥.pem>] [--json]
 *   npm run plugins -- trust <list|add|remove|require> ...
 *
 * 数据源是仓库 plugins/（随发行物分发）；安装态与信任库在 <OW_HOME>/plugins。
 * 不联网、不执行插件代码；卸载移入回收目录，可人工还原。
 */
const lib = require('./lib/plugins');

const HELP = [
  '用法：npm run plugins -- <list|validate|install|enable|disable|uninstall|keygen|sign|verify|trust> [...参数]',
  '',
  'list                          市场 + 安装态概览（[--json]）',
  'validate [<id>]               校验市场清单、页面/数据集文件与签名状态',
  'install <id>                  安装或升级（[--force] 覆盖本地改动，[--dry-run] 只预演，[--require-signature] 只收签名包）',
  'enable|disable <id>           启停（停用即从导航与托管中移除）',
  'uninstall <id>                卸载（移入回收目录，不删除）',
  '',
  'keygen [--key-id <id>] [--out <dir>]   生成 ed25519 签名密钥对（默认 <OW_HOME>/plugins/keys）',
  'sign <id> --key <私钥.pem>              计算包摘要并写入 digest / keyId / signature',
  'verify [<id>] [--key <公钥.pem>]        校验摘要与签名（--key 用于一次性显式公钥）',
  'trust list                              查看信任库与签名策略',
  'trust add --key <公钥.pem> [--key-id <id>] [--publisher <name>]',
  'trust remove <keyId>                    移除信任公钥',
  'trust require on|off                    要求所有安装包必须签名',
  '',
  '全局：--home <dir> 覆盖 OW_HOME；--root <dir> 覆盖市场目录',
  '',
  '示例：npm run plugins -- keygen --key-id demo',
  '      npm run plugins -- sign demo --key ~/.open-workbench/plugins/keys/demo.private.pem',
  '      npm run plugins -- trust add --key ~/.open-workbench/plugins/keys/demo.public.pem --key-id demo',
  '      npm run plugins -- install demo --require-signature'
].join('\n');

const CMDS = new Set(['list', 'validate', 'install', 'enable', 'disable', 'uninstall', 'keygen', 'sign', 'verify', 'trust']);
const TRUST_SUBS = new Set(['list', 'add', 'remove', 'require']);
const NEED_ID = new Set(['install', 'enable', 'disable', 'uninstall', 'sign']);

function parseArgs(argv) {
  const out = {
    cmd: argv[0] || '', sub: '', id: '', home: '', root: '', key: '', keyId: '', outDir: '', publisher: '',
    force: false, dryRun: false, json: false, requireSignature: false, help: false
  };
  const pos = [];
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v == null || v.startsWith('--')) throw new Error(a + ' 缺少参数');
      return v;
    };
    if (a === '--home') out.home = val();
    else if (a === '--root') out.root = val();
    else if (a === '--key') out.key = val();
    else if (a === '--key-id') out.keyId = val();
    else if (a === '--out') out.outDir = val();
    else if (a === '--publisher') out.publisher = val();
    else if (a === '--force') out.force = true;
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--require-signature') out.requireSignature = true;
    else if (a === '--json') out.json = true;
    else if (a === '-h' || a === '--help') out.help = true;
    else if (a[0] === '-') throw new Error('未知参数：' + a);
    else pos.push(a);
  }
  if (out.cmd && !CMDS.has(out.cmd)) throw new Error('未知子命令：' + out.cmd);
  if (out.cmd === 'trust') {
    out.sub = pos[0] || '';
    if (!TRUST_SUBS.has(out.sub)) throw new Error('trust 子命令需为 ' + Array.from(TRUST_SUBS).join('|'));
    if (pos.length > 2) throw new Error('多余参数：' + pos[2]);
    out.id = pos[1] || '';
    if (out.sub === 'remove' && !out.id) throw new Error('trust remove 缺少 keyId');
    if (out.sub === 'require' && out.id !== 'on' && out.id !== 'off') throw new Error('trust require 需要 on|off');
  } else {
    out.id = pos[0] || '';
    if (pos.length > 1) throw new Error('多余参数：' + pos[1]);
  }
  if (NEED_ID.has(out.cmd) && !out.id) throw new Error(out.cmd + ' 缺少插件 id');
  if (out.cmd === 'sign' && !out.key) throw new Error('sign 需要私钥文件（--key）');
  if (out.cmd === 'trust' && out.sub === 'add' && !out.key) throw new Error('trust add 需要公钥文件（--key）');
  return out;
}

function line(p) {
  const mark = p.installed ? (p.enabled ? '[✓]' : '[ ]') : '[+]';
  const bits = [p.id + '@' + (p.installedVersion || p.version)];
  if (!p.installed) bits.push('未安装');
  else if (!p.enabled) bits.push('已停用');
  if (p.updateAvailable) bits.push('可升级 → ' + p.version);
  if (p.modified) bits.push('本地有改动');
  if (p.orphan) bits.push('仅安装态');
  if (p.signed) bits.push(p.trusted ? '已签名·受信任' : '已签名·未受信任');
  else bits.push('未签名');
  if (p.verifyError) bits.push('校验失败：' + p.verifyError);
  if (p.error) bits.push('清单异常：' + p.error);
  return mark + ' ' + bits.join(' · ') + '  ' + p.name;
}

function printList(r, io) {
  io.log('市场目录：' + r.catalog);
  io.log('安装目录：' + r.dir);
  const s = r.summary;
  io.log('共 ' + s.total + ' 个 · 已装 ' + s.installed + ' · 启用 ' + s.enabled + ' · 可升级 ' + s.updates + ' · 异常 ' + s.errors);
  if (r.trust) io.log('信任库：' + r.trust.keys + ' 个公钥 · ' + (r.trust.require ? '要求签名' : '未强制签名'));
  for (const p of r.packs) io.log(line(p));
}

function printTrust(r, io) {
  io.log('策略：' + (r.require ? '要求签名' : '未强制签名') + ' · 公钥 ' + r.keys.length + ' 个');
  for (const k of r.keys) {
    io.log('- ' + k.keyId + (k.publisher ? '（' + k.publisher + '）' : '') + ' · 指纹 ' + k.fingerprint + (k.addedAt ? ' · ' + k.addedAt : ''));
  }
}

function main(argv, io) {
  const log = (io && io.log) || console.log;
  const err = (io && io.error) || console.error;
  let opts;
  try { opts = parseArgs(argv); }
  catch (e) { err(e.message + '\n\n' + HELP); return 2; }
  if (opts.help || !opts.cmd) { log(HELP); return opts.help ? 0 : 2; }

  const base = {};
  if (opts.home) base.home = opts.home;
  if (opts.root) base.root = opts.root;

  try {
    if (opts.cmd === 'list') {
      const r = lib.list(base);
      if (opts.json) log(JSON.stringify(r, null, 2));
      else printList(r, { log });
      return 0;
    }
    if (opts.cmd === 'validate') {
      const r = lib.list(base);
      const packs = opts.id ? r.packs.filter(p => p.id === opts.id) : r.packs;
      if (!packs.length) { err('✖ 市场没有插件：' + opts.id); return 1; }
      let bad = 0;
      for (const p of packs) {
        if (p.error) { bad++; err('✖ ' + p.id + '：' + p.error); }
        else if (p.verifyError) { bad++; err('✖ ' + p.id + '：' + p.verifyError); }
        else log('✔ ' + p.id + '@' + p.version + ' · ' + p.pages.length + ' 页 · ' + p.data.length + ' 数据集 · ' + (p.signed ? '已签名' + (p.trusted ? '·受信任' : '·未受信任') : '未签名'));
      }
      return bad ? 1 : 0;
    }
    if (opts.cmd === 'install') {
      const r = lib.install(Object.assign({ id: opts.id, force: opts.force, dryRun: opts.dryRun, requireSignature: opts.requireSignature }, base));
      if (!r.ok) { err('✖ ' + r.action + '：' + r.reason); return 1; }
      log('✔ ' + r.action + '：' + r.id + '@' + r.version + ' → ' + r.target + (r.reason ? '（' + r.reason + '）' : ''));
      return 0;
    }
    if (opts.cmd === 'enable' || opts.cmd === 'disable') {
      const r = lib.toggle(Object.assign({ id: opts.id, enabled: opts.cmd === 'enable' }, base));
      log('✔ ' + r.id + ' 已' + (r.enabled ? '启用' : '停用'));
      return 0;
    }
    if (opts.cmd === 'uninstall') {
      const r = lib.uninstall(Object.assign({ id: opts.id }, base));
      if (!r.ok) { err('✖ ' + r.action + '：' + r.reason); return 1; }
      log('✔ 已卸载 ' + r.id + ' → ' + r.moved + '（回收目录，可人工还原）');
      return 0;
    }
    if (opts.cmd === 'keygen') {
      const r = lib.keygen(Object.assign({ keyId: opts.keyId, out: opts.outDir }, base));
      log('✔ 已生成密钥 ' + r.keyId);
      log('  私钥（勿分发）：' + r.privateKey);
      log('  公钥（交信任库）：' + r.publicKey);
      return 0;
    }
    if (opts.cmd === 'sign') {
      const r = lib.sign(Object.assign({ id: opts.id, keyFile: opts.key, keyId: opts.keyId }, base));
      log('✔ 已签名 ' + r.id + '@' + r.version + ' · keyId=' + r.keyId + ' · digest=' + r.digest.slice(0, 12));
      return 0;
    }
    if (opts.cmd === 'verify') {
      if (opts.id) {
        const r = lib.verify(Object.assign({ id: opts.id, keyFile: opts.key }, base));
        if (opts.json) log(JSON.stringify(r, null, 2));
        else {
          log((r.ok ? '✔ ' : '✖ ') + r.id + ' · ' + (r.signed ? (r.trusted ? '已签名·受信任' : '已签名·未受信任') : '未签名') + (r.keyId ? ' · keyId=' + r.keyId : ''));
          for (const e of r.errors) err('  - ' + e);
        }
        return r.ok ? 0 : 1;
      }
      const all = lib.list(base);
      let bad = 0;
      const rows = all.packs.map(p => ({
        id: p.id, version: p.version, signed: p.signed, trusted: p.trusted,
        keyId: p.keyId, ok: !p.verifyError && !p.error, errors: p.verifyError || p.error || ''
      }));
      if (opts.json) log(JSON.stringify({ ok: rows.every(r => r.ok), packs: rows }, null, 2));
      else {
        for (const r of rows) {
          if (!r.ok) { bad++; err('✖ ' + r.id + ' · ' + r.errors); }
          else log('✔ ' + r.id + ' · ' + (r.signed ? (r.trusted ? '已签名·受信任' : '已签名·未受信任') : '未签名'));
        }
      }
      return bad ? 1 : 0;
    }
    /* trust */
    if (opts.sub === 'list') {
      const r = lib.trustList(opts.home);
      if (opts.json) log(JSON.stringify(r, null, 2));
      else printTrust(r, { log });
      return 0;
    }
    if (opts.sub === 'add') {
      const r = lib.trustAdd(Object.assign({ keyFile: opts.key, keyId: opts.keyId, publisher: opts.publisher }, base));
      log('✔ 已信任公钥 ' + r.keyId + '（指纹 ' + r.fingerprint + '）');
      return 0;
    }
    if (opts.sub === 'remove') {
      const r = lib.trustRemove(Object.assign({ keyId: opts.id }, base));
      if (!r.ok) { err('✖ ' + r.reason); return 1; }
      log('✔ 已移除信任公钥 ' + r.keyId);
      return 0;
    }
    const r = lib.trustRequire(Object.assign({ require: opts.id === 'on' }, base));
    log('✔ 签名策略：' + (r.require ? '要求签名' : '未强制签名'));
    return 0;
  } catch (e) {
    err('✖ ' + String(e.message || e));
    return 1;
  }
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}

module.exports = { parseArgs, main };
