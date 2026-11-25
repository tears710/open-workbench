#!/usr/bin/env node
'use strict';
/*
 * Open Workbench · 跨平台常驻服务安装器（Windows / Linux；macOS 仍走 launchd 脚本）
 *
 *   node scripts/service-install.js install  [bridge|serve|sync|all]
 *   node scripts/service-install.js uninstall [bridge|serve|sync|all]
 *   node scripts/service-install.js status
 *   node scripts/service-install.js plan     # 只打印将执行的步骤
 *
 * 安全：默认只打印计划；真正写入需加 --apply。
 * 一期状态：Windows 计划任务分支未真机验证；macOS launchd 仍由 skill/scripts/*.sh 负责。
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const service = require('./lib/service');
const platform = require('./lib/platform');

const argv = process.argv.slice(2);
const cmd = argv[0] || 'plan';
const kind = argv[1] && argv[1][0] !== '-' ? argv[1] : 'all';
const apply = argv.includes('--apply');
const json = argv.includes('--json');

function runStep(step) {
  return new Promise(resolve => {
    if (step.type === 'write') {
      fs.mkdirSync(path.dirname(step.file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(step.file, step.content, { mode: 0o600 });
      return resolve({ ok: true, wrote: step.file });
    }
    execFile(step.file, step.args || [], { timeout: 30000, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ ok: !err, file: step.file, args: step.args, out: String(stdout || '').trim(), err: String((err && err.message) || stderr || '').trim() });
    });
  });
}
function show(plan) {
  if (json) return console.log(JSON.stringify(plan, null, 2));
  console.log('平台：' + plan.platform + ' · ' + (plan.supported ? '可安装' : '需用平台脚本') );
  console.log('说明：' + plan.note);
  if (!plan.steps.length) return;
  console.log('步骤：');
  plan.steps.forEach((s, i) => {
    console.log('  ' + (i + 1) + '. ' + (s.type === 'write' ? '写入 ' + s.file : [s.file].concat(s.args || []).join(' ')));
  });
}

(async () => {
  if (cmd === 'status') {
    const out = {};
    for (const s of service.SERVICES) out[s] = await service.status(s);
    return console.log(json ? JSON.stringify({ ok: true, services: out }, null, 2) : JSON.stringify(out, null, 2));
  }
  if (cmd !== 'install' && cmd !== 'uninstall' && cmd !== 'plan') {
    console.error('[失败] 未知命令：' + cmd + '（install | uninstall | status | plan）');
    process.exit(1);
  }
  const plan = cmd === 'uninstall'
    ? service.planUninstall(kind, { home: platform.homeDir() })
    : service.planInstall(kind, { home: platform.homeDir() });
  show(plan);
  if (cmd === 'plan' || !apply) {
    if (!json && plan.steps.length) console.log('\n（未执行：如需落盘请加 --apply）');
    return;
  }
  if (!plan.supported) {
    console.error('[失败] 当前平台需使用专用安装脚本：' + plan.note);
    process.exit(1);
  }
  const results = [];
  for (const step of plan.steps) {
    const r = await runStep(step);
    results.push(r);
    if (!r.ok) {
      console.error('[失败] ' + JSON.stringify(r));
      if (json) console.log(JSON.stringify({ ok: false, results }, null, 2));
      process.exit(1);
    }
  }
  console.log(json ? JSON.stringify({ ok: true, results }, null, 2) : '[完成] 服务安装/卸载步骤已全部执行');
})().catch(e => {
  console.error('[失败] ' + String(e && e.message || e));
  process.exit(1);
});
