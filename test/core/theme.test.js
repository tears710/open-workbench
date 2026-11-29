'use strict';

/* 双主题系统（assets/css/theme-dark.css + assets/components/theme-boot.js）：
 * 浅色为唯一默认；深色规则全部以 html[data-theme="dark"] 作用域收敛，不泄漏到浅色。
 * 这里锁四件事：深色层作用域完整、浅色层不残留深色规则、页面 head 接线顺序、三态解析兜底。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..', '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const PREFIX = 'html[data-theme="dark"]';

/* 去掉注释，按「选择器 { … }」扫描：@media 内的规则同样要带前缀 */
function topSelectors(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  let buf = '';
  for (const c of text) {
    if (c === '{') {
      const sel = buf.trim();
      if (sel && sel[0] !== '@') out.push(sel);
      buf = '';
    } else if (c === '}') {
      buf = '';
    } else {
      buf += c;
    }
  }
  return out;
}

function splitSelectors(sel) {
  const parts = [];
  let depth = 0, cur = '';
  for (const c of sel) {
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    if (c === ',' && depth === 0) { parts.push(cur); cur = ''; continue; }
    cur += c;
  }
  parts.push(cur);
  return parts.map(s => s.trim()).filter(Boolean);
}

test('theme-dark.css：每条规则（含 @media 内）都以 html[data-theme="dark"] 开头', () => {
  const css = read('assets/css/theme-dark.css');
  const sels = topSelectors(css);
  assert.ok(sels.length > 100, '深色层规则数量异常：' + sels.length);
  const bad = [];
  for (const sel of sels) {
    for (const part of splitSelectors(sel)) {
      if (!part.startsWith(PREFIX)) bad.push(part);
    }
  }
  assert.deepEqual(bad, [], '未加作用域的深色选择器：' + bad.slice(0, 10).join(' | '));
  assert.match(css, /html\[data-theme="dark"\]\{[\s\S]{0,80}color-scheme:dark/, '深色令牌需挂在 html[data-theme] 上');
});

test('app.css：深色层已迁出，宋体已统一为 sans', () => {
  const css = read('assets/css/app.css');
  assert.equal(css.indexOf('color-scheme:dark'), -1, 'app.css 不得再出现 color-scheme:dark');
  assert.equal(css.indexOf('深空极光（Liquid Glass'), -1, 'app.css 不得残留旧深色层');
  assert.equal(css.indexOf('Songti'), -1, '价值头/工作流标题不得再用宋体');
});

test('页面 head：theme-boot 在 app.css 前，theme-dark 在 glass.css 后，CSP 在首个脚本前', () => {
  const pages = fs.readdirSync(path.join(root, 'pages')).filter(f => f.endsWith('.html'));
  assert.ok(pages.length >= 19, '壳页面数量异常：' + pages.length);
  for (const f of pages) {
    const html = read('pages/' + f);
    const csp = html.indexOf('http-equiv="Content-Security-Policy"');
    const firstScript = html.indexOf('<script');
    const boot = html.indexOf('../assets/components/theme-boot.js');
    const appCss = html.indexOf('../assets/css/app.css');
    const glass = html.indexOf('../assets/css/glass.css');
    const dark = html.indexOf('../assets/css/theme-dark.css');
    assert.ok(csp >= 0 && csp < firstScript, f + '：CSP meta 必须在首个脚本之前');
    assert.ok(boot >= 0, f + '：未加载 theme-boot.js');
    assert.ok(appCss >= 0 && boot < appCss, f + '：theme-boot.js 必须在 app.css 之前');
    assert.ok(glass >= 0 && dark > glass, f + '：theme-dark.css 必须在 glass.css 之后');
  }
});

/* 在 vm 沙箱里跑 theme-boot.js：只关心它写出的 data-theme / data-theme-mode */
function boot(storage, opts) {
  const o = opts || {};
  const attrs = {};
  const rootEl = {
    setAttribute: (k, v) => { attrs[k] = String(v); },
    getAttribute: k => (k in attrs ? attrs[k] : null)
  };
  const store = Object.assign({}, storage);
  const sandbox = {
    localStorage: {
      getItem: k => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: k => { delete store[k]; }
    },
    location: { search: o.search || '' },
    URLSearchParams: URLSearchParams,
    CustomEvent: function CustomEvent() {},
    document: { documentElement: rootEl, dispatchEvent: function () {} }
  };
  sandbox.window = sandbox;
  sandbox.matchMedia = q => ({ matches: !!o.dark && String(q).indexOf('prefers-color-scheme') >= 0 });
  vm.runInNewContext(read('assets/components/theme-boot.js'), sandbox, { filename: 'theme-boot.js' });
  return { attrs, api: sandbox.OW_THEME };
}

test('theme-boot 三态解析：默认浅色 / auto 跟随系统 / 深色 / 演示强制深色', () => {
  assert.equal(boot({}, {}).attrs['data-theme'], 'light', '无存储 → 浅色');
  assert.equal(boot({}, { dark: true }).attrs['data-theme'], 'light', '默认不跟随系统');
  assert.equal(boot({ 'sa.theme': 'auto' }, { dark: true }).attrs['data-theme'], 'dark', 'auto + 系统深色 → 深色');
  assert.equal(boot({ 'sa.theme': 'auto' }, { dark: false }).attrs['data-theme'], 'light', 'auto + 系统浅色 → 浅色');
  assert.equal(boot({ 'sa.theme': 'dark' }, {}).attrs['data-theme'], 'dark', '显式深色');
  assert.equal(boot({ 'sa.theme': 'light' }, { dark: true }).attrs['data-theme'], 'light', '显式浅色压过系统');
  assert.equal(boot({ 'sa.demo': '1' }, {}).attrs['data-theme'], 'dark', '演示模式强制深色');
  assert.equal(boot({}, { search: '?demo=1' }).attrs['data-theme'], 'dark', '?demo=1 首屏即深色');
  assert.equal(boot({ 'sa.theme': 'bogus' }, {}).attrs['data-theme'], 'light', '非法值回落浅色');
});

test('theme-boot 切换：set 立即换主题，setMode 落盘（不可用时仍生效于本页）', () => {
  const { attrs, api } = boot({}, {});
  api.setMode('dark');
  assert.equal(attrs['data-theme'], 'dark');
  assert.equal(attrs['data-theme-mode'], 'dark');
  assert.equal(api.mode(), 'dark');
  assert.equal(api.resolved(), 'dark');
  assert.equal(api.keep, 'sa.theme');
});

test('场景价值头原子：缺省即关（老快照不显示），显式 on 才开', () => {
  const caps = require('../../scripts/lib/caps');
  const off = caps.atomsVisible({}, { atoms: {} });
  assert.equal(off['scene-value'].enabled, false, '缺省关闭');
  assert.equal(off['scene-value'].mode, 'off');
  const auto = caps.atomsVisible({}, { atoms: { 'scene-value': 'auto' } });
  assert.equal(auto['scene-value'].enabled, false, 'defaultMode:off 下选自动 = 关');
  const on = caps.atomsVisible({}, { atoms: { 'scene-value': 'on' } });
  assert.equal(on['scene-value'].enabled, true, '显式开启');
});