'use strict';
/*
 * Open Workbench · CDP 专用浏览器（零依赖）
 *
 * 场景：新版 Chrome 用 com.apple.macl 锁住自身数据目录，桥（Python / Node）即使有
 * 「完全磁盘访问权限」也读不到 Cookies；且 Chrome 158 起的 cookie 值用 v11 加密，
 * 文件级解密不可用。改为由工作台拉起一个独立数据目录 + 调试端口的 Chrome：
 *   - 用户只需在这个窗口里登录一次 OA；
 *   - 桥通过 DevTools Protocol（Storage.getCookies）拿 Cookie，读写都不落盘；
 *   - 不需要系统权限、不需要装扩展，也不碰用户日常 Chrome 的配置。
 *
 * 红线：Cookie 值只在本进程内存里拼 header；不打印、不写日志、不落盘。
 * 端口只绑 127.0.0.1；Node ≥ 22.5 自带全局 WebSocket（package.json engines 已约束）。
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_PORT = 9333;
/* 各平台常见 Chrome 位置（也可用配置 browser.chromePath / 环境变量 OW_CDP_CHROME 覆盖） */
const CHROME_CANDIDATES = {
  darwin: [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    path.join(os.homedir(), 'Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome'),
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'
  ],
  linux: [
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium',
    '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge', '/usr/bin/brave-browser'
  ],
  win32: [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
  ]
};

function chromePath(custom) {
  const c = custom || process.env.OW_CDP_CHROME || '';
  if (c) return c;
  const list = CHROME_CANDIDATES[process.platform] || CHROME_CANDIDATES.linux;
  return list.find(p => fs.existsSync(p)) || '';
}
function userDataDir(home, custom) {
  return custom || path.join(home, 'chrome-profile');
}
/* Chrome 的用户数据目录里真正的 profile 目录（Cookies / History 都在这里） */
function profileSubdir(dataDir) {
  return path.join(dataDir, 'Default');
}

async function browserInfo(port, timeoutMs) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs || 900);
  try {
    const r = await fetch('http://127.0.0.1:' + Number(port) + '/json/version', { signal: ctl.signal });
    if (!r.ok) return null;
    const j = await r.json();
    return j && j.webSocketDebuggerUrl ? j : null;
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/* 单次 CDP 调用：连浏览器级 WS → 发一条命令 → 等同 id 的响应 → 断开 */
function cdpCall(wsUrl, method, params, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (typeof WebSocket !== 'function') {
      reject(Object.assign(new Error('当前 Node 不支持 WebSocket（需要 22.5+）'), { code: 'no-ws' }));
      return;
    }
    let ws;
    try { ws = new WebSocket(wsUrl); } catch (e) { reject(e); return; }
    let done = false;
    const finish = (err, val) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { ws.close(); } catch (e) { /* 已关闭 */ }
      if (err) reject(err); else resolve(val);
    };
    const timer = setTimeout(() => finish(Object.assign(new Error('CDP 超时：' + method), { code: 'cdp-timeout' })), timeoutMs || 8000);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: method, params: params || {} }));
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : ''); } catch (e) { return; }
      if (!msg || msg.id !== 1) return;
      if (msg.error) finish(new Error(String(msg.error.message || 'CDP 错误')));
      else finish(null, msg.result || {});
    };
    ws.onerror = () => finish(new Error('CDP 连接失败：调试端口可能未就绪'));
    ws.onclose = () => finish(new Error('CDP 连接被关闭'));
  });
}

/* 拉起专用浏览器（已在跑则复用）。url 为空时只开窗口，不导航。 */
async function ensure(opts) {
  const o = opts || {};
  const port = Number(o.port) || DEFAULT_PORT;
  const dir = userDataDir(os.homedir(), o.userDataDir);
  const info = await browserInfo(port);
  if (info) return { started: false, info: info, port: port, userDataDir: dir };
  const bin = chromePath(o.chromePath);
  if (!bin) {
    throw Object.assign(new Error('未找到 Chrome：可在系统设置填 browser.chromePath，或设环境变量 OW_CDP_CHROME'), { code: 'no-chrome' });
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const args = [
    '--user-data-dir=' + dir,
    '--remote-debugging-port=' + port,
    '--no-first-run',
    '--no-default-browser-check'
  ];
  if (o.url) args.push(o.url);
  const child = spawn(bin, args, { detached: true, stdio: 'ignore' });
  child.unref();
  const deadline = Date.now() + (Number(o.timeoutMs) || 12000);
  for (;;) {
    await new Promise(r => setTimeout(r, 250));
    const up = await browserInfo(port, 600);
    if (up) return { started: true, info: up, port: port, userDataDir: dir };
    if (Date.now() > deadline) {
      throw Object.assign(new Error('浏览器已启动但调试端口 ' + port + ' 未就绪：该数据目录可能已被一个未开调试端口的 Chrome 占用，请先退出它再重试'), { code: 'no-port' });
    }
  }
}

async function getCookies(port) {
  const info = await browserInfo(port);
  if (!info) {
    throw Object.assign(new Error('工作台浏览器未运行：先点「打开工作台浏览器」并在其中登录 OA'), { code: 'cdp-off' });
  }
  const r = await cdpCall(info.webSocketDebuggerUrl, 'Storage.getCookies', {});
  return Array.isArray(r.cookies) ? r.cookies : [];
}

/* Cookie 的 domain 是否覆盖 host（cookie 域是 host 本身或其父域） */
function domainMatches(cookieDomain, host) {
  const d = String(cookieDomain || '').replace(/^\./, '').toLowerCase();
  const h = String(host || '').toLowerCase();
  return !!d && !!h && (h === d || h.endsWith('.' + d));
}
/* 会话域名后缀与 cookie 域是否同族（后缀来自用户配置，不内置组织域） */
function domainRelated(cookieDomain, suffix) {
  const d = String(cookieDomain || '').replace(/^\./, '').toLowerCase();
  const s = String(suffix || '').replace(/^\./, '').toLowerCase();
  return !!d && !!s && (d === s || d.endsWith('.' + s) || s.endsWith('.' + d));
}
/* CDP cookies → 请求头（按域名族过滤、剔除过期、按域长度优先同名去重） */
function cookieHeader(cookies, host, domains) {
  const list = Array.isArray(cookies) ? cookies : [];
  const wanted = (Array.isArray(domains) ? domains : []).map(d => String(d || '').trim()).filter(Boolean);
  const now = Date.now() / 1000;
  const picked = [];
  for (const c of list) {
    if (!c || !c.name) continue;
    const d = String(c.domain || '');
    const inOa = domainMatches(d, host);
    const inDoms = wanted.some(w => domainRelated(d, w));
    if (!inOa && !inDoms) continue;
    if (typeof c.expires === 'number' && c.expires > 0 && c.expires < now) continue;
    picked.push(c);
  }
  picked.sort((a, b) => String(b.domain || '').length - String(a.domain || '').length);
  const seen = new Set();
  const parts = [];
  for (const c of picked) {
    const n = String(c.name).trim();
    const v = String(c.value == null ? '' : c.value);
    if (!n || seen.has(n) || /[;\r\n\0]/.test(v)) continue;
    seen.add(n);
    parts.push(n + '=' + v);
  }
  return parts.join('; ');
}

/* 供识别用：域 → {count, sso}（只数名字，不含值） */
function hostStats(cookies) {
  const out = new Map();
  const now = Date.now() / 1000;
  for (const c of Array.isArray(cookies) ? cookies : []) {
    if (!c || !c.domain) continue;
    if (typeof c.expires === 'number' && c.expires > 0 && c.expires < now) continue;
    const d = String(c.domain).replace(/^\./, '').toLowerCase();
    const e = out.get(d) || { host: d, count: 0, sso: false };
    e.count += 1;
    const n = String(c.name || '').toLowerCase();
    if (n.includes('sso') || n.includes('login') || n.includes('ticket') || n.includes('session')) e.sso = true;
    out.set(d, e);
  }
  return Array.from(out.values()).sort((a, b) => b.count - a.count);
}

module.exports = {
  DEFAULT_PORT, chromePath, userDataDir, profileSubdir,
  browserInfo, cdpCall, ensure, getCookies, cookieHeader, hostStats,
  domainMatches, domainRelated
};
