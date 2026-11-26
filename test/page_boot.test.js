'use strict';

/* 页面骨架契约：壳层（侧栏 / 顶栏 / ⌘K / 登录门禁）只由 core.js 的 S.boot 渲染。
 * 页面脚本自起 DOMContentLoaded 会绕开 boot，跳转后成「没有菜单栏」的孤页
 * （reply-workflow 曾因此与整站脱节）；独立长页（personal-agent / showcase）不挂工作台壳，不在此列。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const pagesDir = path.join(root, 'pages');

function pageScripts(html) {
  return Array.from(html.matchAll(/\.\.\/(assets\/pages\/[\w.-]+\.js)/g)).map(m => m[1]);
}

test('页面骨架接线：每个页面至少一个脚本走 S.boot', () => {
  const missing = [];
  for (const f of fs.readdirSync(pagesDir).filter(x => x.endsWith('.html'))) {
    const scripts = pageScripts(fs.readFileSync(path.join(pagesDir, f), 'utf8'));
    if (!scripts.length) continue; /* 独立长页无工作台壳 */
    const booted = scripts.some(function (s) {
      const p = path.join(root, s);
      return fs.existsSync(p) && fs.readFileSync(p, 'utf8').includes('S.boot(');
    });
    if (!booted) missing.push(f + ' → ' + scripts.join(', '));
  }
  assert.deepEqual(missing, [], '以下页面未接 S.boot，跳转后无侧栏/顶栏：' + missing.join(' | '));
});

test('页面脚本不得自起 DOMContentLoaded 而绕开 S.boot', () => {
  const bad = [];
  for (const f of fs.readdirSync(path.join(root, 'assets', 'pages'))) {
    if (!f.endsWith('.js')) continue;
    const src = fs.readFileSync(path.join(root, 'assets', 'pages', f), 'utf8');
    if (!src.includes('S.boot(')) continue; /* 模块型脚本（guide / kb-settings）由宿主页启动 */
    if (/document\.addEventListener\('DOMContentLoaded',\s*init\)/.test(src)) bad.push(f);
  }
  assert.deepEqual(bad, [], '已接 S.boot 的页面不应再自行监听 DOMContentLoaded 起页：' + bad.join(', '));
});

test('未配置 OA 不阻塞：boot 只提示登录，登录页支持从浏览器识别', () => {
  const core = fs.readFileSync(path.join(root, 'assets', 'components', 'core.js'), 'utf8');
  assert.ok(core.includes('function loginPrompt'), 'core.js 应有非阻塞登录提示');
  const boot = core.slice(core.indexOf('function boot('));
  assert.ok(!boot.includes('{ gotoLogin(); return; }'), 'boot 不应再无条件跳登录页');
  assert.ok(boot.includes('if (!r.user && !REMOTE && r.on) loginPrompt();'), '未登录只提示不跳转');
  const pf = fs.readFileSync(path.join(root, 'assets', 'pages', 'profile.js'), 'utf8');
  assert.ok(pf.includes('data-a="detectOa"'), '登录页应有「从浏览器识别」入口');
  assert.ok(pf.includes("'/auth/detect'"), '登录页应调用桥的 OA 识别接口');
});

test('工作台专用浏览器（CDP）：免系统权限的登录 / 识别通道', () => {
  const pf = fs.readFileSync(path.join(root, 'assets', 'pages', 'profile.js'), 'utf8');
  assert.ok(pf.includes("m: 'cdp'"), '登录页应有「工作台浏览器」来源');
  assert.ok(pf.includes('data-a="openCdp"'), '应能一键拉起工作台浏览器');
  assert.ok(pf.includes("'/browser/open'"), '拉起走桥的 /browser/open');
  assert.ok(pf.includes('top.via === \'cdp\''), '识别到 CDP 候选时自动切到该来源');
  const br = fs.readFileSync(path.join(root, 'scripts', 'bridge.js'), 'utf8');
  assert.ok(br.includes("require('./lib/cdp')"), '桥应加载 CDP 客户端');
  assert.ok(br.includes("case 'GET /browser/status'"), '桥应提供浏览器状态');
  assert.ok(br.includes("case 'POST /browser/open'"), '桥应提供一键打开');
  assert.ok(br.includes("mode === 'cdp'"), '登录应支持 cdp 来源');
  assert.ok(br.includes('cdp.cookieHeader('), '会话头由 CDP 客户端拼装');
});

test('桥探活自愈：离线结果冷却后重探，不等页面刷新', () => {
  const core = fs.readFileSync(path.join(root, 'assets', 'components', 'core.js'), 'utf8');
  /* 页面加载时桥未起 → ping 缓存 false；服务恢复后需在冷却后自动重探，否则登录永远报离线 */
  assert.ok(core.includes('const BR_RETRY_MS ='), 'core.js 应有离线重探冷却常量');
  assert.ok(/if \(!force && BR\.p\) \{\s*\n\s*const stale = !BR\.on && BR\.offAt/.test(core), '离线缓存应在冷却后重新探活');
  assert.ok(core.includes('BR.offAt = base ? 0 : Date.now();'), '探活结果应记录离线时刻');
  assert.ok(core.includes('BR.offAt = Date.now();'), '请求失败也应记录离线时刻');
  assert.ok(core.includes('const ttl = c && c.base ? 30000 : BR_RETRY_MS;'), '会话级离线缓存只能挡一个冷却窗口');
  const pf = fs.readFileSync(path.join(root, 'assets', 'pages', 'profile.js'), 'utf8');
  assert.ok(pf.includes('本地服务未运行，请稍后重试') && pf.includes("'（' + why + '）'"), '登录离线失败应带出具体原因（超时 / 旧实例）');
  assert.ok(pf.includes('暂时无法从浏览器识别'), '识别离线时给出手填兜底提示');
});
