'use strict';
/*
 * Open Workbench · 常驻服务控制（跨平台薄抽象）
 *
 * macOS：launchd（com.open-workbench.{bridge,serve,sync}，由 skill/scripts 安装）
 * Windows：计划任务（Open-Workbench-<svc>，一期未真机验证）
 * Linux：systemd --user（open-workbench-<svc>.service，最佳努力）
 * 只暴露 status / restart；安装与卸载仍由各自平台的安装器负责。
 */
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const platform = require('./platform');

const SERVICES = ['bridge', 'serve', 'sync'];
const MAC_LABELS = {
  bridge: 'com.open-workbench.bridge',
  serve: 'com.open-workbench.serve',
  sync: 'com.open-workbench.sync'
};
const WIN_TASKS = {
  bridge: 'Open-Workbench-Bridge',
  serve: 'Open-Workbench-Serve',
  sync: 'Open-Workbench-Sync'
};

function run(file, args, timeoutMs) {
  return new Promise(resolve => {
    execFile(file, args, { timeout: timeoutMs || 15000, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: String(stdout || '').trim(), err: String((err && err.message) || stderr || '').trim() });
    });
  });
}

function validate(name) {
  if (SERVICES.indexOf(name) < 0) throw new Error('未知服务：' + name);
  return name;
}

async function statusMac(name) {
  const r = await run('launchctl', ['print', 'gui/' + process.getuid() + '/' + MAC_LABELS[validate(name)]]);
  if (!r.ok) return { ok: false, manager: 'launchd', installed: false, note: '未安装或未加载：' + MAC_LABELS[name] };
  return { ok: true, manager: 'launchd', installed: true, note: MAC_LABELS[name] + ' 已加载' };
}
async function restartMac(name) {
  validate(name);
  const st = await statusMac(name);
  if (!st.installed) return { ok: false, manager: 'launchd', note: st.note + '（先执行 npm run agent:install / remote:install）' };
  const r = await run('launchctl', ['kickstart', '-k', 'gui/' + process.getuid() + '/' + MAC_LABELS[name]], 20000);
  return { ok: r.ok, manager: 'launchd', note: r.ok ? '已重启 ' + MAC_LABELS[name] : '重启失败：' + r.err };
}

async function statusWin(name) {
  validate(name);
  const r = await run('schtasks', ['/Query', '/TN', WIN_TASKS[name]]);
  return { ok: r.ok, manager: 'schtasks', installed: r.ok, note: r.ok ? WIN_TASKS[name] + ' 已注册' : '未注册：' + WIN_TASKS[name] };
}
async function restartWin(name) {
  validate(name);
  const st = await statusWin(name);
  if (!st.installed) return { ok: false, manager: 'schtasks', note: st.note };
  await run('schtasks', ['/End', '/TN', WIN_TASKS[name]]);
  const r = await run('schtasks', ['/Run', '/TN', WIN_TASKS[name]]);
  return { ok: r.ok, manager: 'schtasks', note: r.ok ? '已触发 ' + WIN_TASKS[name] : '触发失败：' + r.err };
}

async function statusLinux(name) {
  validate(name);
  const unit = 'open-workbench-' + name + '.service';
  const r = await run('systemctl', ['--user', 'is-active', unit]);
  return { ok: r.ok && r.out === 'active', manager: 'systemd', installed: r.out !== 'unknown', note: unit + '：' + (r.out || '未知') };
}
async function restartLinux(name) {
  validate(name);
  const r = await run('systemctl', ['--user', 'restart', 'open-workbench-' + name + '.service'], 20000);
  return { ok: r.ok, manager: 'systemd', note: r.ok ? '已重启 open-workbench-' + name : '重启失败：' + r.err };
}

function status(name) {
  if (platform.isMac) return statusMac(name);
  if (platform.isWin) return statusWin(name);
  return statusLinux(name);
}
function restart(name) {
  if (platform.isMac) return restartMac(name);
  if (platform.isWin) return restartWin(name);
  return restartLinux(name);
}

/* 日志目录（与 launchd plist 的 __LOGDIR__ 同口径） */
function logDir() { return path.join(os.homedir(), '.open-workbench', 'logs'); }

/* ---------------- 安装规划（纯函数，便于测试；执行由 scripts/service-install.js 负责） ----------------
 * macOS 继续用 launchd 模板（已有 install-agent.sh / install-remote.sh），此处不重复造；
 * Windows 用当前用户计划任务（免管理员）；Linux 用 systemd --user。
 * 返回 { platform, supported, note, steps }；steps: {type:'exec'|'write', file, args|content} */
const SCRIPT_OF = { bridge: 'bridge.js', serve: 'serve.js', sync: 'tools/sync/snapshot_sync.js' };
function planInstall(kind, opts) {
  const o = opts || {};
  const names = kind === 'all' ? SERVICES : [validate(kind)];
  const node = o.node || process.execPath;
  const root = o.root || path.resolve(__dirname, '..', '..');
  const home = o.home || os.homedir();
  const plat = o.platform || platform.id;
  if (plat === 'mac') {
    return {
      platform: 'mac', supported: false,
      note: 'macOS 请执行 npm run agent:install（桥）或 npm run remote:install（serve+sync），由 launchd 托管。',
      steps: []
    };
  }
  const steps = [];
  if (plat === 'win') {
    for (const svc of names) {
      const tr = '"' + node + '" "' + path.join(root, 'scripts', SCRIPT_OF[svc]) + '"';
      const base = ['/Create', '/F', '/TN', WIN_TASKS[svc], '/TR', tr, '/RL', 'LIMITED'];
      if (svc === 'sync') steps.push({ type: 'exec', file: 'schtasks', args: base.concat(['/SC', 'MINUTE', '/MO', '10']) });
      else steps.push({ type: 'exec', file: 'schtasks', args: base.concat(['/SC', 'ONLOGON']) });
    }
    return {
      platform: 'win', supported: true,
      note: 'Windows 计划任务（当前用户、登录时启动；sync 每 10 分钟）。一期未真机验证；删除用 service-install uninstall --apply。',
      steps
    };
  }
  /* Linux / 其他 POSIX：systemd --user */
  const unitDir = path.join(home, '.config', 'systemd', 'user');
  for (const svc of names) {
    const unit = 'open-workbench-' + svc + '.service';
    const content = '[Unit]\nDescription=SA Workbench ' + svc + '\nAfter=network-online.target\n\n'
      + '[Service]\nType=simple\nWorkingDirectory=' + root + '\n'
      + 'ExecStart="' + node + '" "' + path.join(root, 'scripts', SCRIPT_OF[svc]) + '"\n'
      + 'Restart=on-failure\nRestartSec=10\n\n'
      + '[Install]\nWantedBy=default.target\n';
    steps.push({ type: 'write', file: path.join(unitDir, unit), content });
    steps.push({ type: 'exec', file: 'systemctl', args: ['--user', 'enable', '--now', unit] });
  }
  steps.unshift({ type: 'exec', file: 'systemctl', args: ['--user', 'daemon-reload'] });
  return { platform: 'linux', supported: true, note: 'systemd --user 单元（open-workbench-<svc>.service）。', steps };
}
function planUninstall(kind, opts) {
  const o = opts || {};
  const names = kind === 'all' ? SERVICES : [validate(kind)];
  const plat = o.platform || platform.id;
  if (plat === 'mac') {
    return { platform: 'mac', supported: false, note: 'macOS 请执行 npm run agent:uninstall（桥）；serve/sync 用 launchctl bootout 对应 label。', steps: [] };
  }
  const steps = [];
  if (plat === 'win') {
    for (const svc of names) steps.push({ type: 'exec', file: 'schtasks', args: ['/Delete', '/F', '/TN', WIN_TASKS[svc]] });
    return { platform: 'win', supported: true, note: '删除 Windows 计划任务。', steps };
  }
  const home = o.home || os.homedir();
  for (const svc of names) {
    const unit = 'open-workbench-' + svc + '.service';
    steps.push({ type: 'exec', file: 'systemctl', args: ['--user', 'disable', '--now', unit] });
    steps.push({ type: 'exec', file: 'rm', args: ['-f', path.join(home, '.config', 'systemd', 'user', unit)] });
  }
  return { platform: 'linux', supported: true, note: '停用并删除 systemd 用户单元。', steps };
}

module.exports = {
  SERVICES, MAC_LABELS, WIN_TASKS, status, restart, logDir,
  planInstall, planUninstall, SCRIPT_OF
};
