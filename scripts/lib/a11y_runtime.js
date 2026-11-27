'use strict';
/* 运行时无障碍冒烟（零依赖，可选）：用本机 Chrome/Chromium 的 DevTools 协议扫描真实 DOM。
 *
 * 这不是 axe-core 的替代品：只覆盖「重复 id / 控件无可访问名称 / 图片缺 alt /
 * iframe 缺 title / 缺 lang / 缺 h1 / 新窗口链接缺 rel」这些确定性问题，
 * 用于在本机或发布前手工跑一遍；CI 没有浏览器时整条命令会明确跳过。 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const AUDIT = String(function audit() {
  const q = sel => Array.prototype.slice.call(document.querySelectorAll(sel));
  const text = el => String(el.textContent || '').replace(/\s+/g, ' ').trim();
  const labelOf = el => {
    const by = el.getAttribute('aria-labelledby');
    if (by) {
      const t = by.split(/\s+/).map(id => document.getElementById(id)).filter(Boolean).map(text).join(' ').trim();
      if (t) return t;
    }
    const aria = (el.getAttribute('aria-label') || '').trim();
    if (aria) return aria;
    if (el.id) {
      const lab = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
      if (lab && text(lab)) return text(lab);
    }
    const wrap = el.closest('label');
    if (wrap && text(wrap)) return text(wrap);
    return (el.getAttribute('title') || '').trim();
  };
  const nameOf = el => {
    const own = labelOf(el);
    if (own) return own;
    const img = el.querySelector('img[alt]');
    if (img && (img.getAttribute('alt') || '').trim()) return img.getAttribute('alt').trim();
    if (el.tagName === 'INPUT' && /^(submit|button|reset)$/i.test(el.type || '')) return (el.value || '').trim();
    return text(el);
  };
  const ref = el => {
    const id = el.id ? '#' + el.id : '';
    const cls = (el.className && typeof el.className === 'string') ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
    return el.tagName.toLowerCase() + id + cls;
  };
  const issues = [];
  const add = (rule, el, detail) => { if (issues.length < 200) issues.push({ rule, target: ref(el), detail }); };

  if (!document.documentElement.getAttribute('lang')) add('html-lang', document.documentElement, '缺少 lang');
  if (!document.title.trim()) add('document-title', document.head, '缺少 title');
  if (!document.querySelector('h1')) add('page-h1', document.body, '缺少 h1');

  const seen = new Map();
  q('[id]').forEach(el => { const id = el.id; if (seen.has(id)) add('duplicate-id', el, '与 ' + ref(seen.get(id)) + ' 重复：' + id); else seen.set(id, el); });

  q('img').forEach(el => { if (!el.hasAttribute('alt')) add('img-alt', el, '缺少 alt'); });
  q('iframe').forEach(el => { if (!(el.getAttribute('title') || '').trim()) add('iframe-title', el, '缺少 title'); });
  q('button, [role="button"]').forEach(el => { if (!nameOf(el)) add('control-name', el, '按钮没有可访问名称'); });
  q('a[href]').forEach(el => {
    if (!nameOf(el)) add('link-name', el, '链接没有可访问名称');
    if (el.target === '_blank' && !/\bnoopener\b/.test(el.rel || '')) add('link-rel', el, 'target=_blank 缺 rel=noopener');
  });
  q('input, select, textarea').forEach(el => {
    const type = (el.getAttribute('type') || '').toLowerCase();
    if (type === 'hidden') return;
    if (!labelOf(el)) add('field-label', el, '表单控件没有标签 / aria-label / title');
  });
  return { title: document.title, lang: document.documentElement.getAttribute('lang'), issues };
});

function candidates() {
  const env = process.env.OW_CHROME;
  if (env) return [env];
  if (process.platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
    ];
  }
  if (process.platform === 'win32') {
    const roots = [process.env['PROGRAMFILES'], process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean);
    const rel = ['Google/Chrome/Application/chrome.exe', 'Chromium/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe'];
    const out = [];
    for (const r of roots) for (const x of rel) out.push(path.join(r, x));
    return out;
  }
  return ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium'];
}

function findBrowser() {
  return candidates().filter(f => { try { return fs.statSync(f).isFile(); } catch (e) { return false; } })[0] || '';
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function launch(bin, opt) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-a11y-'));
  const proc = spawn(bin, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--user-data-dir=' + dir, '--remote-debugging-port=0', 'about:blank'
  ], { stdio: 'ignore' });
  const portFile = path.join(dir, 'DevToolsActivePort');
  let port = 0;
  for (let i = 0; i < 100; i++) {
    if (proc.exitCode != null) break;
    try {
      const first = fs.readFileSync(portFile, 'utf8').split('\n')[0].trim();
      if (/^\d+$/.test(first)) { port = Number(first); break; }
    } catch (e) { /* 尚未生成 */ }
    await sleep(100);
  }
  if (!port) { proc.kill(); cleanup(dir); throw new Error('浏览器没有开放调试端口'); }
  const close = () => new Promise(res => {
    const done = () => { cleanup(dir); res(); };
    if (proc.exitCode != null) return done();
    const t = setTimeout(() => { try { proc.kill('SIGKILL'); } catch (e) { /* 已退出 */ } done(); }, 3000);
    proc.once('exit', () => { clearTimeout(t); done(); });
    try { proc.kill(); } catch (e) { clearTimeout(t); done(); }
  });
  return { port, close };
}

function cleanup(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch (e) { /* Chrome 子进程可能仍持有 profile，交给系统清理 */ }
}

async function scan(browser, url, opt) {
  const timeout = (opt && opt.timeout) || 8000;
  const t = await (await fetch('http://127.0.0.1:' + browser.port + '/json/new?' + encodeURIComponent(url), { method: 'PUT' })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  const events = [];
  let seq = 0;
  const pending = new Map();
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
    if (m.method) events.push(m);
  };
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('调试连接失败')); });
  const send = (method, params) => new Promise(res => { const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params: params || {} })); });
  try {
    await send('Page.enable');
    await send('Runtime.enable');
    const started = Date.now();
    while (Date.now() - started < timeout) {
      if (events.some(e => e.method === 'Page.loadEventFired')) break;
      await sleep(100);
    }
    await sleep(300);
    const r = await send('Runtime.evaluate', { expression: '(' + AUDIT + ')()', returnByValue: true });
    const exceptions = events.filter(e => e.method === 'Runtime.exceptionThrown').map(e => (e.params.exceptionDetails.exception && e.params.exceptionDetails.exception.description) || e.params.exceptionDetails.text);
    if (r.result && r.result.exceptionDetails) exceptions.push(r.result.exceptionDetails.text);
    return Object.assign({ url }, r.result && r.result.result ? r.result.result.value : { issues: [] }, { exceptions });
  } finally {
    ws.close();
    fetch('http://127.0.0.1:' + browser.port + '/json/close/' + t.id).catch(() => {});
  }
}

async function run(urls, opt) {
  const bin = (opt && opt.bin) || findBrowser();
  if (!bin) return { ok: true, skipped: true, note: '未找到 Chrome/Chromium；安装浏览器或设置 OW_CHROME 后重试' };
  const browser = await launch(bin);
  try {
    const pages = [];
    for (const u of urls) {
      try { pages.push(await scan(browser, u, opt)); }
      catch (e) { pages.push({ url: u, issues: [], exceptions: [String(e.message || e)] }); }
    }
    const bad = pages.filter(p => (p.issues || []).length || (p.exceptions || []).length).length;
    return { ok: bad === 0, skipped: false, browser: bin, pages };
  } finally { await browser.close(); }
}

module.exports = { AUDIT, candidates, findBrowser, launch, scan, run };
