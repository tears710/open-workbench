'use strict';

/* 页面骨架契约：壳层（侧栏 / 顶栏 / ⌘K / 登录门禁）只由 core.js 的 S.boot 渲染。
 * 页面脚本自起 DOMContentLoaded 会绕开 boot，跳转后成「没有菜单栏」的孤页
 * （reply-workflow 曾因此与整站脱节）；独立长页（personal-agent / showcase）不挂工作台壳，不在此列。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const pagesDir = path.join(root, 'pages');

/* 页面脚本可能来自核心（../assets/pages）或插件包（/plugin-asset/<id>/assets/pages） */
function pageScripts(html) {
  /* 页面 URL 恒在站点根（/x.html 或桥托管的 /<id>.html），相对 ../ 也回到根 */
  const out = [];
  for (const m of html.matchAll(/src="([^"]*assets\/pages\/[\w.-]+\.js)"/g)) {
    const src = m[1];
    const pm = /^\/plugin-asset\/([a-z0-9][a-z0-9_-]*)\/(.+)$/.exec(src);
    if (pm) out.push(path.join(root, 'plugins', pm[1], pm[2]));
    else out.push(path.join(root, src.replace(/^(\.\.\/)+/, '')));
  }
  return out;
}

/* 静态壳清单：核心 pages/ + 市场目录里的插件页 */
function allPages() {
  const out = fs.readdirSync(pagesDir).filter(x => x.endsWith('.html')).map(f => ({ rel: 'pages/' + f, abs: path.join(pagesDir, f) }));
  const pdir = path.join(root, 'plugins');
  let packs = [];
  try { packs = fs.readdirSync(pdir); } catch (e) { /* 仓库可无插件包目录 */ }
  for (const d of packs) {
    const dir = path.join(pdir, d, 'pages');
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) if (f.endsWith('.html')) out.push({ rel: 'plugins/' + d + '/pages/' + f, abs: path.join(dir, f) });
  }
  return out;
}

test('页面骨架接线：每个页面至少一个脚本走 S.boot（含插件页）', () => {
  const missing = [];
  for (const it of allPages()) {
    const scripts = pageScripts(fs.readFileSync(it.abs, 'utf8'));
    if (!scripts.length) continue; /* 独立长页无工作台壳 */
    const booted = scripts.some(function (p) {
      return fs.existsSync(p) && fs.readFileSync(p, 'utf8').includes('S.boot(');
    });
    if (!booted) missing.push(it.rel + ' → ' + scripts.join(', '));
  }
  assert.deepEqual(missing, [], '以下页面未接 S.boot，跳转后无侧栏/顶栏：' + missing.join(' | '));
});

test('顶栏与左下角入口：主题 / 语言 / 小橙在右上角，设置与关于在左下角图标轨', () => {
  const core = fs.readFileSync(path.join(root, 'assets/components/core.js'), 'utf8');
  assert.match(core, /function injectTopActions\(\)/, 'core.js 应注入顶栏常驻动作');
  for (const id of ['themeBtn', 'langBtn', 'petBtn']) {
    assert.ok(core.includes("'" + id + "'"), '顶栏应有 ' + id);
  }
  const boot = core.slice(core.indexOf('function boot('));
  assert.ok(boot.includes('injectTopActions();'), 'boot 时注入，所有页面零 HTML 改动');
  assert.ok(boot.includes('initSideLinks();'), 'boot 时注入左下角源码入口');
  assert.ok(core.includes("'href=\"plugins.html\"'"), '插件中心从头像菜单直达');
  for (const href of ['settings.html', 'settings.html#about']) {
    assert.ok(core.includes('href="' + href + '"'), '左下角图标轨应包含：' + href);
  }
  const st = fs.readFileSync(path.join(root, 'assets/pages/settings.js'), 'utf8');
  assert.ok(!st.includes("id: 'market'"), '插件市场已迁出设置页（插件中心）');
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
