'use strict';
/*
 * Open Workbench 桌面端（Electron 壳）
 *
 * 设计：
 *   - 应用自带 Node 运行时：bridge 与刷新脚本仍用本仓库原样代码，以 ELECTRON_RUN_AS_NODE 子进程运行；
 *   - 安装包只携带代码模板，用户数据沿用 ~/.open-workbench，页面生成的快照写在用户目录下的 payload；
 *   - 应用升级分两层：安装包升级壳与内置 payload（更高版本才覆盖），网内升级沿用 /update/* 原地更新 payload
 *     （data/ 与 tools/ 个人文件不在发布包内，不会被覆盖）。
 *
 * 红线：只监听回环地址；不加载远端页面；窗口禁用 Node 集成与 WebView。
 */
const { app, BrowserWindow, Menu, dialog, shell, session, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const semver = require('./lib/version');

const APP_NAME = 'Open Workbench';
const ENTRY = 'pages/index.html';
const START_TIMEOUT_MS = 45000;

app.setName(APP_NAME);

let win = null;
let bridge = null;
let baseUrl = '';
let stopping = false;
let restarting = false;

function userData() { return app.getPath('userData'); }
function logsDir() { return path.join(userData(), 'logs'); }
function logFile() { return path.join(logsDir(), 'desktop.log'); }
function bridgeLog() { return path.join(logsDir(), 'bridge.log'); }

function log(msg) {
  const line = '[' + new Date().toISOString() + '] ' + msg + '\n';
  try {
    fs.mkdirSync(logsDir(), { recursive: true });
    const st = fs.existsSync(logFile()) ? fs.statSync(logFile()) : null;
    if (st && st.size > 2 * 1024 * 1024) fs.renameSync(logFile(), logFile() + '.1');
    fs.appendFileSync(logFile(), line);
  } catch (e) { /* 日志失败不影响启动 */ }
  if (!app.isPackaged) process.stdout.write(line);
}

function readVersion(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version || ''; } catch (e) { return ''; }
}

/* 安装包自带的代码先落到用户目录：既保证只读安装位置安全，也让网内升级的原地写入有权限 */
function ensurePayload() {
  if (!app.isPackaged) return path.join(__dirname, '..');
  const bundled = path.join(process.resourcesPath, 'payload');
  const dest = path.join(userData(), 'payload');
  const bundledVer = readVersion(bundled);
  const destVer = readVersion(dest);
  if (destVer) {
    if (bundledVer && semver.compare(bundledVer, destVer) > 0) {
      log('payload 随安装包升级：' + destVer + ' → ' + bundledVer);
      fs.cpSync(bundled, dest, { recursive: true, force: true });
    }
    return dest;
  }
  if (!fs.existsSync(bundled)) throw new Error('安装包缺少 payload：' + bundled);
  fs.mkdirSync(dest, { recursive: true });
  fs.cpSync(bundled, dest, { recursive: true, force: true });
  log('首次运行，已释放 payload ' + (bundledVer || '') + ' → ' + dest);
  return dest;
}

function childEnv(root) {
  const env = Object.assign({}, process.env, {
    ELECTRON_RUN_AS_NODE: '1',
    OW_ROOT: root
  });
  /* 从 IDE 或安装包启动时 PATH 可能缺少 node；脚本内部一律用 process.execPath，无需外部 node */
  return env;
}

function initPayload(root) {
  if (fs.existsSync(path.join(root, 'data', 'data.js'))) return;
  const r = spawnSync(process.execPath, [path.join(root, 'scripts', 'init.js')], {
    cwd: root, env: childEnv(root), encoding: 'utf8', timeout: 60000, windowsHide: true
  });
  if (r.status !== 0) log('初始化快照失败：' + String((r.stderr || r.error || '').trim()));
  else log('已生成缺失的快照占位');
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

function startBridge(root) {
  return new Promise(async (resolve, reject) => {
    let port;
    try { port = await freePort(); } catch (e) { return reject(e); }
    const out = fs.openSync(bridgeLog(), 'a');
    const child = spawn(process.execPath, [path.join(root, 'scripts', 'bridge.js')], {
      cwd: root,
      env: Object.assign(childEnv(root), { OW_BRIDGE_PORT: String(port) }),
      stdio: ['ignore', out, out],
      windowsHide: true
    });
    fs.closeSync(out);
    bridge = child;
    const url = 'http://127.0.0.1:' + port;
    let settled = false;
    child.on('error', e => { if (!settled) { settled = true; reject(e); } });
    child.on('exit', code => {
      log('bridge 退出：' + code);
      if (!settled) { settled = true; return reject(new Error('bridge 启动即退出（' + code + '）')); }
      if (!stopping && !restarting) onBridgeLost();
    });
    waitHealth(url, Date.now() + START_TIMEOUT_MS).then(info => {
      settled = true;
      baseUrl = url;
      log('bridge 就绪：' + url + ' · ' + (info.version || ''));
      resolve(info);
    }, reject);
  });
}

function waitHealth(url, deadline) {
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (stopping) return reject(new Error('应用正在退出'));
      if (!bridge || bridge.exitCode !== null) return reject(new Error('bridge 未运行'));
      if (Date.now() > deadline) return reject(new Error('等待 bridge 超时'));
      const req = http.get(url + '/health', { timeout: 1500 }, res => {
        let raw = '';
        res.on('data', d => { raw += d; });
        res.on('end', () => {
          try {
            const j = JSON.parse(raw);
            if (res.statusCode === 200 && j.service === 'open-workbench-bridge') return resolve(j);
          } catch (e) { /* 继续等待 */ }
          setTimeout(tick, 300);
        });
      });
      req.on('timeout', () => req.destroy());
      req.on('error', () => setTimeout(tick, 300));
    };
    tick();
  });
}

function stopBridge() {
  return new Promise(resolve => {
    const child = bridge;
    bridge = null;
    if (!child || child.exitCode !== null) return resolve();
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    child.once('exit', finish);
    try {
      if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
      else child.kill('SIGTERM');
    } catch (e) { /* 已退出 */ }
    setTimeout(() => {
      try { child.kill('SIGKILL'); } catch (e) { /* 已退出 */ }
      finish();
    }, 4000);
  });
}

function api(pathname, body) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(pathname, baseUrl); } catch (e) { return reject(e); }
    const data = body == null ? '' : JSON.stringify(body);
    const req = http.request(u, {
      method: body == null ? 'GET' : 'POST',
      timeout: 20000,
      headers: {
        'X-Open-Workbench': '1',
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data)
      }
    }, res => {
      let raw = '';
      res.on('data', d => { raw += d; });
      res.on('end', () => {
        let j = null;
        try { j = JSON.parse(raw); } catch (e) { /* 非 JSON */ }
        if (res.statusCode >= 200 && res.statusCode < 300 && j) return resolve(j);
        reject(new Error((j && (j.note || (j.errors || []).join('；'))) || ('HTTP ' + res.statusCode)));
      });
    });
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function restartBridge() {
  if (restarting) return;
  restarting = true;
  try {
    log('重启 bridge');
    await stopBridge();
    await new Promise(r => setTimeout(r, 300));
    await startBridge(currentRoot);
    if (win && !win.isDestroyed()) win.loadURL(baseUrl + '/' + ENTRY);
  } catch (e) {
    log('重启 bridge 失败：' + String(e.message || e));
    fatal('Bridge 重启失败', String(e.message || e));
  } finally {
    restarting = false;
  }
}

/* 网内升级由桥的独立进程写入 payload；这里轮询状态，完成后自动重启 bridge 与页面
 * （apply 与 rollback 都会改代码树，首发轮询只记录历史状态，不触发重启） */
let lastUpdateStamp = null;
function watchUpdates() {
  setInterval(async () => {
    if (!baseUrl || restarting) return;
    try {
      const st = await api('/update/status');
      const s = st && st.state;
      if (!s || (s.status !== 'applied' && s.status !== 'rolled-back-manual')) return;
      const stamp = s.status === 'rolled-back-manual' ? (s.rolledBackAt || '') : (s.appliedAt || '');
      if (!stamp || stamp === lastUpdateStamp) return;
      const first = lastUpdateStamp === null;
      lastUpdateStamp = stamp;
      if (first) return;
      const desc = s.status === 'rolled-back-manual'
        ? ('回滚到 ' + (s.from || '上一版本'))
        : ((s.from || '') + ' → ' + (s.to || ''));
      log('检测到代码更新完成：' + desc + '，重启 bridge');
      setTimeout(restartBridge, 800);
    } catch (e) { /* 桥重启期间忽略 */ }
  }, 5000).unref();
}

function fatal(title, detail) {
  if (win && !win.isDestroyed()) win.hide();
  const r = dialog.showMessageBoxSync({
    type: 'error',
    title: title || APP_NAME,
    message: title || 'Open Workbench 启动失败',
    detail: detail + '\n\n日志：' + bridgeLog(),
    buttons: ['打开日志', '退出']
  });
  if (r === 0) shell.openPath(logsDir());
  app.quit();
}

function onBridgeLost() {
  dialog.showMessageBox({
    type: 'error',
    title: APP_NAME,
    message: '本地服务意外退出',
    detail: '工作台数据服务已停止。可重启应用恢复，日志：' + bridgeLog(),
    buttons: ['重启应用', '打开日志', '退出']
  }).then(r => {
    if (r.response === 0) { app.relaunch(); app.exit(0); }
    else if (r.response === 1) shell.openPath(logsDir());
    else app.quit();
  });
}

/* 问题反馈自动截图：只服务于本窗口，压缩成 JPEG（≤1280 宽）后回给页面。
 * 页面拿不到文件系统，也拿不到其它窗口；失败一律返回空串，由页面降级为粘贴截图。 */
function registerCapture() {
  ipcMain.handle('ow:capture', async (e) => {
    if (!win || win.isDestroyed() || e.sender !== win.webContents) return '';
    try {
      const img = await win.webContents.capturePage();
      if (!img || img.isEmpty()) return '';
      const { width } = img.getSize();
      const out = width > 1280 ? img.resize({ width: 1280, quality: 'good' }) : img;
      return 'data:image/jpeg;base64,' + out.toJPEG(72).toString('base64');
    } catch (err) {
      log('反馈截图失败：' + String(err && err.message || err));
      return '';
    }
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1080,
    minHeight: 680,
    show: false,
    backgroundColor: '#f6f7fb',
    title: APP_NAME,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      webviewTag: false
    }
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (baseUrl && url.indexOf(baseUrl + '/') === 0) return;
    e.preventDefault();
    if (/^https?:/i.test(url)) shell.openExternal(url);
  });
  win.webContents.on('render-process-gone', (e, d) => log('渲染进程退出：' + JSON.stringify(d)));
  win.on('closed', () => { win = null; });
  win.loadURL(baseUrl + '/' + ENTRY);
}

async function checkUpdates() {
  try {
    const r = await api('/update/check', {});
    if (!r.available) {
      dialog.showMessageBox(win, { type: 'info', title: APP_NAME, message: '已是最新版本', detail: '当前版本 ' + r.current + ' · 通道 ' + r.channel });
      return;
    }
    const pick = dialog.showMessageBoxSync(win, {
      type: 'info',
      title: APP_NAME,
      message: '发现新版本 ' + r.latest,
      detail: (r.entry && r.entry.notes ? r.entry.notes + '\n\n' : '') + '当前版本 ' + r.current + '。升级会替换代码与页面资源，个人数据保留。',
      buttons: ['升级', '取消'],
      defaultId: 0,
      cancelId: 1
    });
    if (pick !== 0) return;
    const started = await api('/update/apply', { version: r.latest });
    dialog.showMessageBox(win, { type: 'info', title: APP_NAME, message: '升级已开始', detail: started.note || '完成后应用会自动重启本地服务' });
  } catch (e) {
    dialog.showMessageBox(win, { type: 'error', title: APP_NAME, message: '检查更新失败', detail: String(e.message || e) });
  }
}

async function rollbackUpdate() {
  try {
    const st = await api('/update/status');
    const s = (st && st.state) || {};
    if (!s.backup) {
      dialog.showMessageBox(win, { type: 'info', title: APP_NAME, message: '暂无可回滚的版本', detail: '本次安装或升级后还没有产生备份。' });
      return;
    }
    const pick = dialog.showMessageBoxSync(win, {
      type: 'warning',
      title: APP_NAME,
      message: '回滚到升级前的版本',
      detail: '当前代码 ' + (s.to || '未知') + ' 将回滚到 ' + (s.from || '备份版本') + '。个人数据保留。',
      buttons: ['回滚', '取消'],
      defaultId: 1,
      cancelId: 1
    });
    if (pick !== 0) return;
    const r = await api('/update/rollback', {});
    dialog.showMessageBox(win, { type: 'info', title: APP_NAME, message: '回滚已开始', detail: r.note || '完成后应用会自动重启本地服务' });
  } catch (e) {
    dialog.showMessageBox(win, { type: 'error', title: APP_NAME, message: '回滚失败', detail: String(e.message || e) });
  }
}

function updateMenuItem() {
  return { label: '版本与升级', click: () => checkUpdates() };
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [];
  if (isMac) {
    template.push({
      label: APP_NAME,
      submenu: [
        { role: 'about', label: '关于 ' + APP_NAME },
        { type: 'separator' },
        { label: '打开数据目录', click: () => shell.openPath(path.join(os.homedir(), '.open-workbench')) },
        { label: '打开日志目录', click: () => shell.openPath(logsDir()) },
        { type: 'separator' },
        { role: 'hide', label: '隐藏' },
        { role: 'hideOthers', label: '隐藏其他' },
        { role: 'unhide', label: '全部显示' },
        { type: 'separator' },
        { role: 'quit', label: '退出' }
      ]
    });
  }
  template.push({
    label: '文件',
    submenu: [
      updateMenuItem(),
      { label: '回滚到上一版本', click: () => rollbackUpdate() },
      { label: '在浏览器中打开', click: () => { if (baseUrl) shell.openExternal(baseUrl + '/' + ENTRY); } },
      { type: 'separator' },
      isMac ? { role: 'close', label: '关闭窗口' } : { role: 'quit', label: '退出' }
    ]
  });
  template.push({
    label: '编辑',
    submenu: [
      { role: 'undo', label: '撤销' }, { role: 'redo', label: '重做' }, { type: 'separator' },
      { role: 'cut', label: '剪切' }, { role: 'copy', label: '复制' }, { role: 'paste', label: '粘贴' },
      { role: 'selectAll', label: '全选' }
    ]
  });
  template.push({
    label: '视图',
    submenu: [
      { role: 'reload', label: '重新加载' },
      { role: 'forceReload', label: '强制重新加载' },
      { type: 'separator' },
      { role: 'resetZoom', label: '实际大小' }, { role: 'zoomIn', label: '放大' }, { role: 'zoomOut', label: '缩小' },
      { type: 'separator' },
      { role: 'togglefullscreen', label: '进入全屏' },
      ...(app.isPackaged ? [] : [{ type: 'separator' }, { role: 'toggleDevTools', label: '开发者工具' }])
    ]
  });
  template.push({
    label: '帮助',
    submenu: [
      { label: '打开日志目录', click: () => shell.openPath(logsDir()) },
      { label: '重启本地服务', click: () => restartBridge() }
    ]
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

let currentRoot = '';

async function main() {
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(false));
  app.on('web-contents-created', (e, contents) => {
    contents.on('will-attach-webview', ev => ev.preventDefault());
  });
  try {
    currentRoot = ensurePayload();
    initPayload(currentRoot);
    buildMenu();
    registerCapture();
    await startBridge(currentRoot);
    createWindow();
    watchUpdates();
  } catch (e) {
    fatal('Open Workbench 启动失败', String(e.message || e));
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(main);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && baseUrl) createWindow();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', e => {
    if (stopping) return;
    if (!bridge) return;
    e.preventDefault();
    stopping = true;
    stopBridge().then(() => app.quit());
  });
}
