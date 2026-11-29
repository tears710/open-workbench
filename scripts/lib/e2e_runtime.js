'use strict';
/* 端侧 E2E 运行时（零依赖）：用本机 Chrome/Chromium 的 DevTools 协议打开页面，
 * 做渲染/控制台/布局/共享壳交互断言，并截取桌面与窄屏截图。
 *
 * 只读：不写 data/，不修改页面；截图与 summary 落在 artifacts/（已 gitignore）。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, execFileSync } = require('child_process');
const { pathToFileURL } = require('url');
const { chromePath } = require('./cdp');
const statics = require('./statics');

const VIEWPORTS = {
  desktop: { width: 1440, height: 900, label: '1440x900' },
  narrow: { width: 900, height: 800, label: '900x800' }
};
const UI_PATH = /^(pages|assets|data|plugins)\//;
const PAGE_FILE = /^(pages\/[^/]+\.html|plugins\/[^/]+\/pages\/[^/]+\.html)$/;

function parseArgs(argv) {
  const out = {
    pages: [], all: false, changed: '', out: '', json: false, list: false,
    timeout: 8000, settle: 800, chrome: '', base: '', noShot: false,
    shots: 'base', file: false
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--page') {
      const v = argv[++i];
      if (!v) throw new Error('--page 需要页面路径');
      out.pages.push(v);
    } else if (a === '--all') out.all = true;
    else if (a === '--changed') {
      const v = argv[++i];
      if (!v) throw new Error('--changed 需要 git 基线，例如 origin/master');
      out.changed = v;
    } else if (a === '--out') {
      const v = argv[++i];
      if (!v) throw new Error('--out 需要目录');
      out.out = v;
    } else if (a === '--json') out.json = true;
    else if (a === '--list' || a === '--dry-run') out.list = true;
    else if (a === '--timeout') out.timeout = Number(argv[++i]);
    else if (a === '--settle') out.settle = Number(argv[++i]);
    else if (a === '--chrome') out.chrome = argv[++i] || '';
    else if (a === '--base') out.base = argv[++i] || '';
    else if (a === '--file') out.file = true;
    else if (a === '--no-shot') out.noShot = true;
    else if (a === '--shots') {
      const v = argv[++i];
      if (!/^(base|all)$/.test(v || '')) throw new Error('--shots 只能是 base 或 all');
      out.shots = v;
    } else if (a === '-h' || a === '--help') out.help = true;
    else throw new Error('未知参数：' + a);
  }
  if (out.timeout && (!Number.isFinite(out.timeout) || out.timeout < 1000)) throw new Error('--timeout 需 ≥1000ms');
  if (out.settle && (!Number.isFinite(out.settle) || out.settle < 0)) throw new Error('--settle 需 ≥0ms');
  return out;
}

function listPages(root) {
  const out = [];
  const pagesDir = path.join(root, 'pages');
  for (const f of fs.readdirSync(pagesDir)) if (f.endsWith('.html')) out.push('pages/' + f);
  const pdir = path.join(root, 'plugins');
  if (fs.existsSync(pdir)) {
    for (const d of fs.readdirSync(pdir)) {
      const dir = path.join(pdir, d, 'pages');
      if (!fs.existsSync(dir)) continue;
      for (const f of fs.readdirSync(dir)) if (f.endsWith('.html')) out.push('plugins/' + d + '/pages/' + f);
    }
  }
  return out.sort();
}

function localRefs(html) {
  const refs = [];
  const re = /(?:src|href)\s*=\s*["']([^"']+)["']/gi;
  let m;
  while ((m = re.exec(html))) {
    const raw = m[1].trim().split(/[?#]/)[0];
    if (!raw || raw.startsWith('#') || raw.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(raw)) continue;
    refs.push(raw);
  }
  return refs;
}

function pageRefs(root, pageRel) {
  const file = path.join(root, pageRel);
  if (!fs.existsSync(file)) return new Set();
  const dir = path.posix.dirname(pageRel);
  const set = new Set();
  for (const ref of localRefs(fs.readFileSync(file, 'utf8'))) {
    const norm = path.posix.normalize(path.posix.join(dir, ref));
    if (!norm.startsWith('..')) set.add(norm);
  }
  return set;
}

/* 改动文件 → 受影响页面：页面自身；或页面 <head> 直接引用的资产/快照。
 * 未被任何页面引用的端侧文件会进入 needsReview，不能当作「无需 E2E」。 */
function selectPagesFromChanges(root, files) {
  const pages = listPages(root);
  const refs = new Map(pages.map((p) => [p, pageRefs(root, p)]));
  const hit = new Set();
  const notes = [];
  for (const raw of files) {
    const f = String(raw || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (!f) continue;
    if (PAGE_FILE.test(f)) {
      if (fs.existsSync(path.join(root, f))) hit.add(f);
      else notes.push(f + '：页面已删除，跳过');
      continue;
    }
    let matched = false;
    for (const p of pages) {
      if (refs.get(p).has(f)) { hit.add(p); matched = true; }
    }
    if (!matched) notes.push(f + '：未被任何页面直接引用');
  }
  const touchedUi = files.some((f) => UI_PATH.test(String(f).trim()));
  return {
    pages: Array.from(hit).sort(),
    notes,
    needsReview: hit.size === 0 && touchedUi
  };
}

function gitChangedFiles(root, ref) {
  const run = (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).split('\n').map((x) => x.trim()).filter(Boolean);
  const files = new Set();
  for (const x of run(['diff', '--name-only', ref + '...HEAD'])) files.add(x);
  for (const x of run(['diff', '--name-only', 'HEAD'])) files.add(x);
  for (const x of run(['ls-files', '--others', '--exclude-standard'])) files.add(x);
  return Array.from(files);
}

function pageUrl(root, pageRel, base) {
  if (base && /^file:/i.test(base)) return pathToFileURL(path.join(root, pageRel)).href;
  if (base) {
    const file = pageRel.startsWith('plugins/') ? path.posix.basename(pageRel) : pageRel;
    return base.replace(/\/+$/, '') + '/' + file;
  }
  return pathToFileURL(path.join(root, pageRel)).href;
}

/* 仓库级静态托管：复刻桥的 URL 形态（插件页走根级 /<file>，插件资源走 /plugin-asset/<id>/…），
 * 页面里的相对路径才能按生产环境解析。只 bind 127.0.0.1，端口随机。 */
function readPluginManifests(root) {
  const out = new Map();
  const dir = path.join(root, 'plugins');
  if (!fs.existsSync(dir)) return out;
  for (const d of fs.readdirSync(dir)) {
    const fp = path.join(dir, d, 'plugin.json');
    try {
      const m = JSON.parse(fs.readFileSync(fp, 'utf8'));
      if (m && m.id === d) out.set(d, m);
    } catch { /* 非插件目录 */ }
  }
  return out;
}

function startServer(root) {
  const plugins = readPluginManifests(root);
  const send = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end(body); };
  const sendFile = (res, abs, type) => {
    let data;
    try { data = fs.readFileSync(abs); } catch { return send(res, 404, '未找到'); }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': data.length, 'Cache-Control': 'no-cache' });
    res.end(data);
  };
  const server = http.createServer((req, res) => {
    let pathname;
    try { pathname = decodeURIComponent(String(req.url || '/').split('?')[0]); } catch { return send(res, 400, 'URL 非法'); }
    let m = /^\/plugin-asset\/([a-z][a-z0-9-]{1,31})\/(.+)$/.exec(pathname);
    if (m && plugins.has(m[1])) {
      const rel = m[2];
      if (rel.split('/').some((x) => x === '.' || x === '..' || x[0] === '.')) return send(res, 403, '路径非法');
      const ext = path.extname(rel).toLowerCase();
      if (!statics.TYPES[ext]) return send(res, 403, '扩展名不在白名单：' + (ext || '（无）'));
      const abs = path.resolve(path.join(root, 'plugins', m[1]), rel);
      const pdir = path.resolve(path.join(root, 'plugins', m[1]));
      if (abs.indexOf(pdir + path.sep) !== 0) return send(res, 403, '越界');
      return sendFile(res, abs, statics.TYPES[ext]);
    }
    m = /^\/plugin-data\/([a-z][a-z0-9-]{1,31})\/([a-z][a-z0-9_-]{0,31})$/.exec(pathname);
    if (m && plugins.has(m[1])) {
      const ds = (plugins.get(m[1]).data || []).find((x) => x.name === m[2]);
      if (!ds) return send(res, 404, '未声明的数据集');
      const abs = path.resolve(path.join(root, 'plugins', m[1]), String(ds.file));
      const pdir = path.resolve(path.join(root, 'plugins', m[1]));
      if (abs.indexOf(pdir + path.sep) !== 0) return send(res, 403, '越界');
      return sendFile(res, abs, 'application/json; charset=utf-8');
    }
    const rootPage = /^\/([a-z0-9][a-z0-9_-]{0,63}\.html)$/i.exec(pathname);
    if (rootPage) {
      for (const [id, man] of plugins) {
        const pg = (man.pages || []).find((x) => x.file === rootPage[1]);
        if (!pg) continue;
        const abs = path.resolve(path.join(root, 'plugins', id), String(pg.entry || ('pages/' + pg.file)));
        const pdir = path.resolve(path.join(root, 'plugins', id));
        if (abs.indexOf(pdir + path.sep) !== 0) return send(res, 403, '越界');
        return sendFile(res, abs, statics.TYPES['.html']);
      }
    }
    const hit = statics.lookup(root, pathname);
    if (hit.ok) return sendFile(res, hit.abs, hit.type);
    return send(res, hit.code || 404, hit.note || '未找到');
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        base: 'http://127.0.0.1:' + port,
        close: () => new Promise((r) => server.close(() => r()))
      });
    });
  });
}

function evidenceName(pageRel, label) {
  const stem = pageRel.replace(/\.html$/, '').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '');
  return stem + '-' + label + '.png';
}

function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function galleryHtml(results) {
  const cards = results.map((r) => {
    const shots = (r.screenshots || []).map((s) => '<figure><img src="' + esc(s.file) + '" alt="' + esc(r.page + ' ' + s.label) + '" loading="lazy"/><figcaption>' + esc(s.label) + '</figcaption></figure>').join('');
    const bad = (r.failures || []).length;
    return '<article class="' + (bad ? 'bad' : 'ok') + '"><h2>' + esc(r.page) + ' <span>' + (bad ? 'FAIL' : 'PASS') + '</span></h2>'
      + '<p>' + esc(r.url) + '</p>'
      + (bad ? '<ul>' + r.failures.map((f) => '<li>' + esc(f) + '</li>').join('') + '</ul>' : '')
      + '<div class="shots">' + shots + '</div></article>';
  }).join('\n');
  return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"/><title>E2E 截图</title>'
    + '<style>body{font:14px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;margin:24px;color:#111}'
    + 'article{border:1px solid #ddd;border-radius:8px;padding:12px;margin:0 0 16px}'
    + 'article.bad{border-color:#e11d48}article.ok h2 span{color:#0f9d58}article.bad h2 span{color:#e11d48}'
    + 'h2{font-size:16px;margin:0 0 4px}p{color:#666;margin:0 0 8px;word-break:break-all}'
    + '.shots{display:flex;gap:12px;flex-wrap:wrap}figure{margin:0}img{max-width:100%;width:520px;border:1px solid #eee;border-radius:4px}'
    + 'figcaption{color:#666;font-size:12px}</style></head><body><h1>E2E 截图证据</h1>' + cards + '</body></html>';
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function findBrowser(custom) {
  return custom || process.env.OW_CHROME || chromePath();
}

async function launchBrowser(bin, timeoutMs) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-e2e-'));
  const proc = spawn(bin, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--force-device-scale-factor=1', '--hide-scrollbars',
    '--user-data-dir=' + dir, '--remote-debugging-port=0', 'about:blank'
  ], { stdio: 'ignore' });
  const portFile = path.join(dir, 'DevToolsActivePort');
  let port = 0;
  const deadline = Date.now() + (timeoutMs || 12000);
  while (Date.now() < deadline) {
    if (proc.exitCode != null) break;
    try {
      const first = fs.readFileSync(portFile, 'utf8').split('\n')[0].trim();
      if (/^\d+$/.test(first)) { port = Number(first); break; }
    } catch { /* 端口文件尚未生成 */ }
    await sleep(100);
  }
  const cleanup = () => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* profile 可能仍被持有 */ } };
  if (!port) {
    try { proc.kill('SIGKILL'); } catch { /* 已退出 */ }
    cleanup();
    throw new Error('浏览器没有开放调试端口');
  }
  const close = () => new Promise((res) => {
    if (proc.exitCode != null) { cleanup(); res(); return; }
    const t = setTimeout(() => { try { proc.kill('SIGKILL'); } catch { /* 已退出 */ } cleanup(); res(); }, 3000);
    proc.once('exit', () => { clearTimeout(t); cleanup(); res(); });
    try { proc.kill(); } catch { clearTimeout(t); cleanup(); res(); }
  });
  return { port, close };
}

async function newTarget(port) {
  const r = await fetch('http://127.0.0.1:' + port + '/json/new?' + encodeURIComponent('about:blank'), { method: 'PUT' });
  if (!r.ok) throw new Error('创建页面失败：HTTP ' + r.status);
  return r.json();
}

async function closeTarget(port, id) {
  try { await fetch('http://127.0.0.1:' + port + '/json/close/' + id); } catch { /* 浏览器可能已退出 */ }
}

async function openSession(wsUrl) {
  const ws = new WebSocket(wsUrl);
  const events = [];
  let seq = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
    if (m.method) events.push(m);
  };
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('调试连接失败')); });
  const send = (method, params) => new Promise((res) => { const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params: params || {} })); });
  return { ws, events, send };
}

const AUDIT = String(function audit() {
  const doc = document;
  const nav = doc.getElementById('nav');
  const body = doc.body || doc.documentElement;
  return {
    title: doc.title || '',
    pageId: body.getAttribute('data-page') || '',
    hasApp: !!doc.querySelector('.app'),
    navLinks: nav ? nav.querySelectorAll('a[href]').length : -1,
    textLen: String(body.innerText || '').replace(/\s+/g, '').length,
    scrollHeight: doc.documentElement.scrollHeight,
    scrollWidth: doc.documentElement.scrollWidth,
    viewportWidth: window.innerWidth,
    hasKbtn: !!doc.getElementById('kbtn'),
    hasMbtn: !!doc.getElementById('mbtn'),
    gate: !!doc.getElementById('cap-gate'),
    gateText: (doc.getElementById('cap-gate') ? String(doc.getElementById('cap-gate').innerText || '') : '').replace(/\s+/g, ' ').trim()
  };
});

function clipText(s, n) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
}

async function runPage(browser, pageRel, opts) {
  const result = {
    page: pageRel, url: pageUrl(opts.root, pageRel, opts.base),
    ok: false, checks: {}, failures: [], warnings: [], interactions: [], screenshots: [], durationMs: 0
  };
  const started = Date.now();
  const target = await newTarget(browser.port);
  const session = await openSession(target.webSocketDebuggerUrl);
  const { events, send } = session;
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.text || '页面表达式异常');
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  try {
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Log.enable');
    await send('Emulation.setDeviceMetricsOverride', {
      width: opts.viewport.width, height: opts.viewport.height, deviceScaleFactor: 1, mobile: false
    });
    await send('Page.navigate', { url: result.url });
    const deadline = Date.now() + opts.timeout;
    let loaded = false;
    while (Date.now() < deadline) {
      if (events.some((e) => e.method === 'Page.loadEventFired')) { loaded = true; break; }
      await sleep(100);
    }
    if (!loaded) result.failures.push('页面加载超时（' + opts.timeout + 'ms）');
    await sleep(opts.settle);
    let last = -1;
    for (let i = 0; i < 10; i++) {
      const h = await evaluate('document.documentElement.scrollHeight');
      if (h === last) break;
      last = h;
      await sleep(200);
    }

    const audit = await evaluate('(' + AUDIT + ')()');
    const exceptions = events.filter((e) => e.method === 'Runtime.exceptionThrown')
      .map((e) => clipText((e.params.exceptionDetails.exception && e.params.exceptionDetails.exception.description) || e.params.exceptionDetails.text, 300));
    const consoleErrors = events.filter((e) => e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error')
      .map((e) => clipText((e.params.args || []).map((a) => (a.value != null ? a.value : a.description)).join(' '), 300));
    const logEntries = events.filter((e) => e.method === 'Log.entryAdded').map((e) => e.params.entry || {});
    const security = logEntries.filter((e) => e.level === 'error' && (e.source === 'security' || /Content Security Policy/i.test(e.text || '')));
    const logErrors = logEntries.filter((e) => e.level === 'error' && security.indexOf(e) < 0)
      .map((e) => clipText(e.text + (e.url ? ' @ ' + e.url : ''), 240));

    const checks = {
      title: !!audit.title,
      app: !!audit.hasApp,
      nav: audit.gate || audit.navLinks > 0,
      content: audit.gate ? audit.textLen > 0 : audit.textLen >= 50,
      noException: exceptions.length === 0,
      noConsoleError: consoleErrors.length === 0,
      noCspViolation: security.length === 0,
      noOverflowX: audit.scrollWidth <= audit.viewportWidth + 2
    };
    result.audit = audit;
    result.checks = checks;
    if (audit.gate) result.warnings.push('能力门禁态（' + clipText(audit.gateText, 160) + '）：按门禁页校验，不执行共享壳交互；接桥后用 --base 复核');
    if (!checks.title) result.failures.push('document.title 为空');
    if (!checks.app) result.failures.push('共享壳 .app 未渲染');
    if (!checks.nav) result.failures.push('侧栏导航未渲染（#nav 无链接）');
    if (!checks.content) result.failures.push('正文可见内容过少，疑似白屏（textLen=' + audit.textLen + '）');
    for (const e of exceptions) result.failures.push('运行时异常：' + e);
    for (const e of consoleErrors) result.failures.push('console.error：' + e);
    for (const e of security) result.failures.push('CSP 违规：' + clipText(e.text, 200));
    if (!checks.noOverflowX) result.failures.push('横向溢出：scrollWidth=' + audit.scrollWidth + ' > viewport=' + audit.viewportWidth);
    for (const e of logErrors) result.warnings.push('资源/控制台错误：' + e);

    if (!opts.noShot) {
      const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      const file = evidenceName(pageRel, opts.viewport.label);
      fs.writeFileSync(path.join(opts.outDir, file), Buffer.from((shot.result && shot.result.data) || '', 'base64'));
      result.screenshots.push({ label: opts.viewport.label, file });
    }

    if (!audit.gate && opts.viewport === VIEWPORTS.desktop && audit.hasKbtn) {
      try {
        await evaluate('document.getElementById("kbtn").click()');
        await sleep(300);
        const open = await evaluate('(function(){var el=document.getElementById("cmdk");return !!(el&&el.classList.contains("on")&&el.getAttribute("aria-hidden")==="false")})()');
        result.interactions.push({ name: 'open-cmdk', ok: !!open });
        if (!open) result.failures.push('点击搜索按钮后命令面板未打开');
        if (opts.shots === 'all' && open && !opts.noShot) {
          const s = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
          const f = evidenceName(pageRel, 'cmdk');
          fs.writeFileSync(path.join(opts.outDir, f), Buffer.from((s.result && s.result.data) || '', 'base64'));
          result.screenshots.push({ label: 'cmdk', file: f });
        }
        await evaluate('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');
        await sleep(300);
        const closed = await evaluate('(function(){var el=document.getElementById("cmdk");return !!(el&&!el.classList.contains("on"))})()');
        result.interactions.push({ name: 'close-cmdk-escape', ok: !!closed });
        if (!closed) result.failures.push('按 Esc 后命令面板未关闭');
      } catch (e) {
        result.failures.push('命令面板交互异常：' + clipText(e.message, 200));
      }
    }

    if (!audit.gate && opts.viewport === VIEWPORTS.narrow && audit.hasMbtn) {
      try {
        await evaluate('document.getElementById("mbtn").click()');
        await sleep(300);
        const open = await evaluate('(function(){var b=document.body;var m=document.getElementById("mbtn");return !!(b.classList.contains("sideopen")&&m&&m.getAttribute("aria-expanded")==="true")})()');
        result.interactions.push({ name: 'open-nav-drawer', ok: !!open });
        if (!open) result.failures.push('窄屏下点击导航按钮后抽屉未打开');
        if (opts.shots === 'all' && open && !opts.noShot) {
          const s = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
          const f = evidenceName(pageRel, 'narrow-nav');
          fs.writeFileSync(path.join(opts.outDir, f), Buffer.from((s.result && s.result.data) || '', 'base64'));
          result.screenshots.push({ label: 'narrow-nav', file: f });
        }
        await evaluate('document.getElementById("side-mask").click()');
        await sleep(300);
        const closed = await evaluate('!document.body.classList.contains("sideopen")');
        result.interactions.push({ name: 'close-nav-drawer', ok: !!closed });
        if (!closed) result.failures.push('点击遮罩后窄屏抽屉未关闭');
      } catch (e) {
        result.failures.push('窄屏导航交互异常：' + clipText(e.message, 200));
      }
    }
  } catch (e) {
    result.failures.push('执行失败：' + clipText(e.message, 300));
  } finally {
    session.ws.close();
    await closeTarget(browser.port, target.id);
    result.ok = result.failures.length === 0;
    result.durationMs = Date.now() - started;
  }
  return result;
}

async function runPages(pages, opts) {
  const bin = findBrowser(opts.chrome);
  if (!bin) {
    return { skipped: true, note: '未找到 Chrome/Chromium：设置 OW_CHROME 或 --chrome 后重跑；本结果不得当作通过。', pages: [] };
  }
  if (!opts.noShot) fs.mkdirSync(opts.outDir, { recursive: true });
  let server = null;
  if (!opts.base) {
    server = await startServer(opts.root);
    opts = Object.assign({}, opts, { base: server.base });
  }
  const browser = await launchBrowser(bin, opts.timeout);
  const results = [];
  try {
    for (const page of pages) {
      for (const viewport of opts.viewports) {
        results.push(await runPage(browser, page, Object.assign({}, opts, { viewport })));
      }
    }
  } finally {
    await browser.close();
    if (server) await server.close();
  }
  return { skipped: false, chrome: bin, base: opts.base, results };
}

function writeEvidence(outDir, payload) {
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(payload, null, 2));
  fs.writeFileSync(path.join(outDir, 'index.html'), galleryHtml(payload.results || []));
}

module.exports = {
  VIEWPORTS, parseArgs, listPages, pageRefs, selectPagesFromChanges,
  gitChangedFiles, pageUrl, evidenceName, galleryHtml, findBrowser,
  startServer, runPages, writeEvidence
};
