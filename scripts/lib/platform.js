'use strict';
/*
 * Open Workbench · 跨平台适配层（零依赖）
 *
 * 约定：macOS 为已真机验证平台；Windows 代码路径已实现但一期未真机验证（见 docs/README 标注）。
 * 只做四件事：可执行文件解析、打开外部链接、选择目录、给出 shell 调用方式。
 * 业务层不应再出现 process.platform / osascript / /Applications 之类的直接判断。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';
const isLinux = process.platform === 'linux';
const id = isMac ? 'mac' : (isWin ? 'win' : (isLinux ? 'linux' : 'other'));

function homeDir() { return os.homedir(); }

/* 工作台补充的可执行文件目录（与 config.childPath 的 EXTRA_PATH 同口径） */
function extraBinDirs() {
  if (isWin) return [
    path.join(homeDir(), '.qoder', 'bin'),
    path.join(homeDir(), '.qoderwork', 'bin'),
    path.join(homeDir(), '.local', 'bin')
  ];
  return [
    path.join(homeDir(), '.qoder', 'bin'),
    path.join(homeDir(), '.qoderwork', 'bin'),
    path.join(homeDir(), '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin'
  ];
}
function binPath() {
  return Array.from(new Set([process.env.PATH || ''].concat(extraBinDirs()).filter(Boolean))).join(path.delimiter);
}
/* Windows 下按 PATHEXT 扩展名展开；其他平台原样返回 */
function exeNames(name) {
  if (!isWin) return [name];
  const exts = String(process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean);
  if (path.extname(name)) return [name];
  return [name + '.exe', name + '.cmd', name + '.bat'].concat(exts.map(e => name + e.toLowerCase()));
}
/* 解析可执行文件：绝对/相对路径判存在；裸命令名沿 PATH＋补充目录找（Windows 认 PATHEXT） */
function resolveExecutable(name) {
  const s = String(name || '');
  if (!s) return null;
  if (path.isAbsolute(s) || s.includes('/') || (isWin && s.includes('\\'))) {
    try { return fs.statSync(s).isFile() ? s : null; } catch (e) { return null; }
  }
  for (const dir of binPath().split(path.delimiter)) {
    if (!dir) continue;
    for (const candidate of exeNames(s)) {
      const fp = path.join(dir, candidate);
      try { if (fs.statSync(fp).isFile()) return fp; } catch (e) { /* 下一个 */ }
    }
  }
  return null;
}

/* 打开外部链接：只接受 http(s)，避免被当作本地命令执行 */
function openExternal(url) {
  return new Promise(resolve => {
    const target = String(url || '');
    if (!/^https?:\/\//i.test(target)) return resolve({ ok: false, note: '只允许打开 http(s) 链接' });
    let cmd, args;
    if (isMac) { cmd = 'open'; args = [target]; }
    else if (isWin) { cmd = 'cmd'; args = ['/c', 'start', '', target]; }
    else { cmd = 'xdg-open'; args = [target]; }
    let kid;
    try { kid = spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true }); }
    catch (e) { return resolve({ ok: false, note: String(e.message || e) }); }
    kid.on('error', e => resolve({ ok: false, note: String(e.message || e) }));
    kid.on('spawn', () => { kid.unref(); resolve({ ok: true }); });
  });
}

/* 原生目录选择：macOS osascript / Windows PowerShell / Linux zenity|kdialog。
 * 返回 { ok, path, canceled, note }；用户取消不视为错误。 */
function pickDirectory(title) {
  const prompt = String(title || '选择目录').slice(0, 120);
  return new Promise(resolve => {
    if (isMac) {
      const script = 'POSIX path of (choose folder with prompt ' + JSON.stringify(prompt) + ')';
      return execPick('osascript', ['-e', script], resolve, /User canceled|用户取消|-128/);
    }
    if (isWin) {
      const ps = 'Add-Type -AssemblyName System.Windows.Forms;'
        + '$d=New-Object System.Windows.Forms.FolderBrowserDialog;'
        + '$d.Description=$env:OW_PICK_TITLE;'
        + 'if($d.ShowDialog() -eq "OK"){Write-Output $d.SelectedPath}else{exit 2}';
      const env = Object.assign({}, process.env, { OW_PICK_TITLE: prompt });
      return execPick('powershell', ['-NoProfile', '-STA', '-Command', ps], resolve, null, env);
    }
    const has = resolveExecutable('zenity');
    const cmd = has ? 'zenity' : 'kdialog';
    const args = has ? ['--file-selection', '--directory', '--title', prompt] : ['--getexistingdirectory', '.', '--title', prompt];
    return execPick(cmd, args, resolve, null);
  });
}
function execPick(cmd, args, resolve, cancelRe, env) {
  let kid;
  try { kid = spawn(cmd, args, { env: env || process.env, stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (e) { return resolve({ ok: false, note: '无法启动目录选择器：' + String(e.message || e) }); }
  let out = '', err = '';
  kid.stdout.on('data', d => { out += d; });
  kid.stderr.on('data', d => { err += d; });
  kid.on('error', e => resolve({ ok: false, note: '目录选择失败：' + String(e.message || e) }));
  kid.on('close', code => {
    const picked = out.trim().replace(/[\\/]+$/, '');
    if (code === 2 || (cancelRe && cancelRe.test(err))) return resolve({ ok: false, canceled: true });
    if (code !== 0) return resolve({ ok: false, note: '目录选择失败：' + (err.trim() || ('退出码 ' + code)) });
    if (!picked || !path.isAbsolute(picked)) return resolve({ ok: false, note: '未获得有效路径' });
    resolve({ ok: true, path: picked });
  });
}

/* 执行一段 shell 命令：Windows 走 cmd /c，其他走 /bin/sh -c */
function shellCommand(script) {
  return isWin ? { file: 'cmd', args: ['/d', '/s', '/c', script] } : { file: '/bin/sh', args: ['-c', script] };
}

function isLoopbackHost(host) {
  const h = String(host || '').toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
}

module.exports = {
  id, isMac, isWin, isLinux,
  homeDir, binPath, resolveExecutable, exeNames,
  openExternal, pickDirectory, shellCommand, isLoopbackHost
};
