'use strict';

/* 双浮层导航契约（工单 60660）：
 * - app.css 只保留结构，浅色玻璃在 glass.css（默认主题），暗色「深空极光」统一收敛到 theme-dark.css；
 * - 主区单列、正文左补偿 = rail + 16px，不再有 248px 栅格与 smin +184px 补偿；
 * - rail 56px / 面板 220px，面板挂 body（避开 .side 的 backdrop-filter 包含块）；
 * - 交互时序与账号菜单一致（120ms 开 / 250ms 关），ARIA 菜单语义与键盘路径齐全；
 * - 20 个核心页 + 插件页都带 ow-js 标记，核心页带 noscript 静态清单，无 JS 可直达全部页面。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
const appCss = read('assets/css/app.css');
const glassCss = read('assets/css/glass.css');
const core = read('assets/components/core.js');

function corePages() {
  return fs.readdirSync(path.join(root, 'pages')).filter(f => f.endsWith('.html')).map(f => 'pages/' + f).sort();
}

test('主题层：glass.css 只保留浅色，暗色统一收敛到 theme-dark.css', () => {
  assert.ok(!appCss.includes('color-scheme:dark'), 'app.css 不应再持有暗色令牌');
  assert.ok(!appCss.includes('深空极光'), '深空极光整段应从 app.css 移出');
  assert.ok(glassCss.includes('color-scheme:light'), 'glass.css 应先浅色令牌');
  assert.ok(!glassCss.includes('color-scheme:dark'), 'glass.css 不应再持有暗色令牌（已迁 theme-dark.css）');
  assert.ok(!glassCss.includes('深空极光'), '深空极光整段应从 glass.css 移出');
  const darkCss = read('assets/css/theme-dark.css');
  assert.ok(darkCss.includes('color-scheme:dark'), 'theme-dark.css 承载暗色令牌');
  assert.ok(darkCss.includes('--gl-tint:'), '暗色玻璃变量在 theme-dark.css 内定义');
  assert.ok(darkCss.includes('深空极光'), '暗色主题块位于 theme-dark.css');
});

test('布局：单列主区 + 56px rail + 220px 悬浮面板，无 248px 栅格与 +184px 补偿', () => {
  assert.ok(!/grid-template-columns:248px/.test(appCss), 'app.css 不应再有 248px 侧栏列');
  assert.ok(!appCss.includes('184px'), 'app.css 不应再有 smin 的 +184px 宽度补偿');
  assert.ok(!/grid-template-columns:252px/.test(glassCss), 'glass.css 不应再有 252px 侧栏列');
  assert.match(glassCss, /--rail-w:56px/);
  assert.match(glassCss, /--panel-w:220px/);
  assert.match(glassCss, /\.main\{padding-left:calc\(var\(--rail-w\) \+ 16px\)\}/, '正文左边界 = rail + 16px');
  assert.match(glassCss, /body\.smin \.main\{padding-left:0\}/, '隐藏 rail 后正文回左边界');
  assert.match(glassCss, /body\.smin \.side\{[^}]*translateX/, 'smin = 隐藏整条 rail');
  assert.match(glassCss, /\.nav-panel\{position:fixed/, '二级面板为 body 级 fixed 浮层');
  assert.match(glassCss, /\.nav-panel\.on\{/, '面板展开态');
  assert.match(glassCss, /@media\(max-width:900px\)\{[\s\S]*\.nav-panel\{display:none!important\}/, '窄屏面板收进抽屉');
  assert.match(glassCss, /@media\(max-width:900px\)\{[\s\S]*?\.side\{[^}]*z-index:60/, '窄屏抽屉要压在 #side-mask(z55) 之上');
  assert.match(glassCss, /html:not\(\.ow-js\) \.app\{display:grid/, '无 JS 时退化为普通侧栏 + 正文');
  assert.match(glassCss, /html:not\(\.ow-js\) \.nav-ns\{display:flex\}/, '无 JS 时静态清单一列可达');
});

test('交互：rail 项带菜单语义，面板 120/250ms、Esc、方向键、当前页滚动定位', () => {
  assert.match(core, /aria-haspopup="menu" aria-expanded="false" aria-controls="nav-panel"/, 'rail 项声明弹出菜单');
  assert.match(core, /p\.setAttribute\('role', 'menu'\)/, '面板 role=menu');
  assert.match(core, /role="menuitem"/, '面板项 role=menuitem');
  assert.match(core, /setTimeout\(function \(\) \{ navOpen\(id, false\); \}, 120\)/, '悬浮 120ms 打开');
  assert.match(core, /setTimeout\(function \(\) \{ navClose\(false\); \}, 250\)/, '离开 250ms 关闭');
  assert.match(core, /e\.key === 'Escape' && NAVP\.open/, 'Esc 关闭面板');
  assert.match(core, /e\.key === 'ArrowDown'/, '方向键巡回');
  assert.match(core, /scrollIntoView\(\{ block: 'nearest' \}\)/, '当前页在面板内滚动可见');
  assert.match(core, /classList\.add\('on'\)/, '面板显隐用 .on');
  assert.match(core, /matchMedia\('\(max-width:900px\)'\)/, '窄屏走抽屉/跳转而非浮层');
});

test('smin 语义：隐藏 rail，logo 回驾驶舱，⌘\\ 与 ⌘K 保持恢复入口', () => {
  assert.match(core, /document\.body\.classList\.toggle\('smin', min\)/);
  assert.match(core, /aria-label', '返回驾驶舱'/, 'logo 可回驾驶舱');
  assert.match(core, /location\.href = 'index\.html'/, 'logo 点击跳驾驶舱');
  assert.match(core, /e\.key === '\\\\'/, '⌘\\ 切换 rail 显隐');
  assert.match(core, /'显示导航栏' : '隐藏导航栏'/, '命令面板提供恢复入口');
});

test('smin 恢复把手：rail 收起后鼠标可达的展开按钮，窄屏不参与', () => {
  assert.match(core, /className = 'side-restore'/, 'core 注入 .side-restore 把手');
  assert.match(core, /rs\.onclick = function \(\) \{ toggleSideMin\(false\); \}/, '把手点击直接展开 rail');
  assert.match(core, /rs\.hidden = !min/, '把手只在 smin 时可见');
  assert.match(glassCss, /\.side-restore\{position:fixed;left:0/, '把手贴左边缘');
  assert.match(glassCss, /body\.smin \.side-restore\{display:flex\}/, 'smin 显示把手');
  assert.match(glassCss, /body:not\(\.smin\) \.side-restore\{display:none\}/, '展开时不占位');
  assert.match(glassCss, /\.side-restore\{display:none!important\}/, '窄屏抽屉不显示把手');
  assert.match(read('assets/css/theme-dark.css'), /html\[data-theme="dark"\] \.side-restore\{/, '深色主题有配套样式');
});

test('无 JS：核心页与插件页带 ow-js 标记，核心页静态清单覆盖全部页面', () => {
  const pages = corePages();
  assert.ok(pages.length >= 19, '核心页数量异常：' + pages.length);
  const linked = pages.map(rel => {
    const s = read(rel);
    assert.ok(s.includes("document.documentElement.className += ' ow-js'"), rel + ' 缺 ow-js 标记');
    assert.ok(s.includes('<noscript><nav class="nav-ns"'), rel + ' 缺 noscript 静态清单');
    const ns = s.slice(s.indexOf('<noscript><nav class="nav-ns"'), s.indexOf('</noscript>'));
    for (const title of ['驾驶舱', '沟通协作', '知识资产', '本体管理', '案例库', '系统']) {
      assert.ok(ns.includes('>' + title + '</div>') || ns.includes(title), rel + ' 静态清单缺域：' + title);
    }
    for (const other of pages) {
      const file = other.replace(/^pages\//, '');
      assert.ok(ns.includes('href="' + file + '"'), rel + ' 静态清单不可达：' + file);
    }
    return rel;
  });
  assert.equal(linked.length, pages.length);
  const pluginRoot = path.join(root, 'plugins');
  const pluginPages = fs.existsSync(pluginRoot) ? fs.readdirSync(pluginRoot, { recursive: true }) : [];
  for (const rel of pluginPages) {
    if (!rel.endsWith('.html')) continue;
    assert.ok(read('plugins/' + rel).includes("document.documentElement.className += ' ow-js'"), '插件页也要有 ow-js 标记：' + rel);
  }
});
