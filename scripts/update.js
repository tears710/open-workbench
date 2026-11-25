#!/usr/bin/env node
'use strict';
/*
 * Open Workbench · 升级命令行（桥与设置页共用）
 *
 *   node scripts/update.js status
 *   node scripts/update.js check   [--manifest URL] [--channel stable|beta] [--json]
 *   node scripts/update.js apply   [--version x.y.z] [--restart] --yes [--json]
 *   node scripts/update.js rollback [--restart] --yes [--json]
 *
 * 说明：apply 会先备份当前代码树（不含 data 真实数据），失败自动回滚；
 *       重启依赖已安装的常驻服务（launchd / 计划任务 / systemd），未安装时给出提示。
 */
const updater = require('./lib/update');
const service = require('./lib/service');
const config = require('./lib/config');

const argv = process.argv.slice(2);
const cmd = argv[0] || 'status';
function flag(name) {
  const i = argv.indexOf(name);
  if (i < 0) return '';
  const v = argv[i + 1];
  return v && v[0] !== '-' ? v : '';
}
const json = argv.includes('--json');
const yes = argv.includes('--yes');
const restart = argv.includes('--restart');
const root = flag('--root') || config.ROOT;

function out(obj, human) {
  if (json) return console.log(JSON.stringify(obj));
  console.log(human);
}
function die(msg) { out({ ok: false, note: msg }, '[失败] ' + msg); process.exit(1); }

(async () => {
  if (cmd === 'status') {
    const pkg = updater.readPackage(root) || {};
    const state = updater.readState();
    const cfg = updater.readConfig();
    return out({ ok: true, version: pkg.version, channel: cfg.channel, manifestUrl: cfg.manifestUrl, state },
      '当前版本：' + (pkg.version || '未知') + '\n升级通道：' + cfg.channel + (cfg.manifestUrl ? '\n清单地址：' + cfg.manifestUrl : '\n清单地址：未配置')
      + (state ? '\n最近升级：' + state.status + ' ' + (state.from || '') + ' → ' + (state.to || '') + ' · ' + (state.at || '') : ''));
  }

  if (cmd === 'check') {
    const r = await updater.check({ root, manifestUrl: flag('--manifest'), channel: flag('--channel') });
    if (!r.ok) return die(r.note || (r.errors || []).join('；'));
    return out(r, '当前 ' + r.current + ' · 通道 ' + r.channel + (r.available
      ? '\n可升级：' + r.latest + (r.entry && r.entry.notes ? '\n更新说明：' + r.entry.notes : '')
      : '\n已是最新版本'));
  }

  if (cmd === 'apply') {
    if (!yes) return die('写入前需显式确认：加 --yes');
    const chk = await updater.check({ root, manifestUrl: flag('--manifest'), channel: flag('--channel') });
    if (!chk.ok) return die(chk.note || (chk.errors || []).join('；'));
    const version = flag('--version');
    const entry = version
      ? (chk.entry && chk.entry.version === version ? chk.entry : null)
      : chk.entry;
    if (!entry) return die(version ? '清单中没有可用的 ' + version : '没有可用更新');
    const staged = await updater.stage(entry);
    const state = await updater.apply({ root, staging: staged.staging, version: entry.version, restart });
    return out(Object.assign({ ok: true, staged: { dir: staged.dir, sha256: staged.sha256 } }, state),
      '已升级 ' + state.from + ' → ' + state.to + '\n备份：' + state.backup
      + (restart ? '\n重启：' + ((state.restart && state.restart.note) || '未执行') : '\n请重启桥与服务后生效'));
  }

  if (cmd === 'rollback') {
    if (!yes) return die('回滚会覆盖代码文件，需显式确认：加 --yes');
    const state = await updater.rollback({ root, restart });
    return out(Object.assign({ ok: true }, state), '已回滚到 ' + state.from + '（备份来自 ' + state.backup + '）'
      + (restart ? '\n重启：' + ((state.restart && state.restart.note) || '未执行') : '\n请重启桥与服务后生效'));
  }

  if (cmd === 'services') {
    const r = {};
    for (const s of service.SERVICES) r[s] = await service.status(s);
    return out({ ok: true, services: r }, JSON.stringify(r, null, 2));
  }

  die('未知命令：' + cmd + '（status | check | apply | rollback | services）');
})().catch(e => {
  out({ ok: false, note: String(e && e.message || e) }, '[失败] ' + String(e && e.message || e));
  process.exit(1);
});
