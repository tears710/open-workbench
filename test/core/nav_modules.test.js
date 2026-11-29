'use strict';

/* 核心产品域导航的静态契约（数字员工等专题域由插件包声明、运行时并入）：
 * - 左侧只渲染 MODULES（产品域），域内页面由顶部 Tab 条承载；
 * - 每个 PAGES 页面必须且只能归属一个域，域内页面必须真实存在；
 * - system 域不进侧栏，运维四页（env / datasource / health / logs）合并为域内 Tab，
 *   配置与身份页（setup / profile / settings）仍单页直达（头像菜单 / ⌘K）；
 * - 可见域至少有一个 Tab 页，避免出现「点进去没有内容」的空域。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const core = fs.readFileSync(path.join(root, 'assets', 'components', 'core.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'assets', 'css', 'app.css'), 'utf8');

function parseModules() {
  const block = core.match(/const MODULES = \[([\s\S]*?)\n  \];/);
  assert.ok(block, 'core.js 应存在 MODULES 数组');
  return Array.from(block[1].matchAll(/\{ id: '([\w-]+)', t: '([^']+)', ico: '([^']*)', d: '([^']*)', pages: \[([^\]]*)\](, hidden: true)? \}/g)).map(m => ({
    id: m[1],
    t: m[2],
    ico: m[3],
    d: m[4],
    pages: Array.from(m[5].matchAll(/'([\w-]+)'/g)).map(x => x[1]),
    hidden: !!m[6]
  }));
}

function parsePages() {
  const block = core.match(/const PAGES = \[([\s\S]*?)\n  \];/);
  assert.ok(block, 'core.js 应存在 PAGES 数组');
  return Array.from(block[1].matchAll(/\{ id: '([\w-]+)', file: '([\w./#-]+)', t: '([^']+)', ico: '([^']*)'([^}]*)\}/g)).map(m => ({
    id: m[1],
    file: m[2],
    t: m[3],
    tab: !/tab: false/.test(m[5]),
    sub: (/sub: '([\w-]+)'/.exec(m[5]) || [])[1] || ''
  }));
}

const modules = parseModules();
const pages = parsePages();
const pageById = Object.fromEntries(pages.map(p => [p.id, p]));

test('产品域：5 个核心可见域 + 1 个系统域，标题与 id 唯一（插件域运行期并入）', () => {
  assert.equal(modules.length, 6, '核心应为 5 个产品域 + system');
  const visible = modules.filter(m => !m.hidden);
  assert.deepEqual(visible.map(m => m.t), ['驾驶舱', '沟通协作', '知识资产', '本体管理', '案例库']);
  for (const id of ['customer', 'work', 'goal', 'agent']) assert.ok(!modules.some(m => m.id === id), id + ' 域应迁出核心，由插件包声明');
  assert.equal(new Set(modules.map(m => m.id)).size, modules.length, '域 id 不可重复');
  assert.equal(new Set(modules.map(m => m.t)).size, modules.length, '域标题不可重复');
  for (const m of modules) {
    assert.ok(m.ico, m.id + '：缺域图标');
    assert.ok(m.d && m.d.length >= 8, m.id + '：缺可读的一句话说明');
  }
});

test('页面归属：每个页面恰好属于一个域，且页面文件真实存在', () => {
  const owners = {};
  for (const m of modules) {
    for (const id of m.pages) {
      assert.ok(pageById[id], m.id + ' 引用了不存在的页面 ' + id);
      assert.ok(!owners[id], id + ' 同时归属 ' + owners[id] + ' 与 ' + m.id);
      owners[id] = m.id;
    }
  }
  for (const p of pages) {
    assert.ok(owners[p.id], p.id + ' 未归属任何产品域');
    /* file 可带 hash（库面板同页合并：cases.html#/qwc），存在性只校验文件部分 */
    const f = p.file.split('#')[0];
    assert.ok(fs.existsSync(path.join(root, 'pages', f)), p.id + ' 的页面文件不存在：' + p.file);
  }
});

test('案例库家族：三个库同页，子库 file 指向 cases.html 的库 hash', () => {
  for (const id of ['industry', 'qwc']) {
    const p = pageById[id];
    assert.equal(p.sub, 'cases', id + ' 应挂在案例库家族下（子库条即三选一切换器）');
    assert.equal(p.file, 'cases.html#/' + id, id + ' 不再是独立页面，file 应为 cases.html 的库 hash');
  }
  assert.ok(!fs.existsSync(path.join(root, 'pages', 'qwc.html')), 'qwc.html 应已并入 cases.html');
  assert.ok(!fs.existsSync(path.join(root, 'pages', 'industry.html')), 'industry.html 应已并入 cases.html');
  assert.match(core, /sub\.setAttribute\('aria-label', host\.t \+ ' · ' \+ tr\('ui', 'shelf', '库切换'\)\)/, '子库条即库切换器');
  assert.match(core, /\[host\]\.concat\(kids\)\.map/, '父库自己也是可点项（否则从子库回不到案例库）');
  assert.match(core, /function syncSubNav\(\)/, '切换器选中态跟 hash 同步');
});

test('域内 Tab：可见域至少有一个 Tab 页，system 运维页合并为系统工作台', () => {
  for (const m of modules.filter(x => !x.hidden)) {
    const tabs = m.pages.filter(id => pageById[id].tab);
    assert.ok(tabs.length >= 1, m.id + '：没有可进入的 Tab 页');
  }
  const system = modules.find(m => m.id === 'system');
  assert.ok(system && system.hidden, 'system 域必须 hidden，不占左栏');
  /* 健康 / 日志 Tab 化成一个系统工作台；插件中心、架构、配置与身份页仍单页直达 */
  const tabbed = system.pages.filter(id => pageById[id].tab);
  assert.deepEqual(tabbed, ['health', 'logs'], '系统运维页应进域内 Tab');
  for (const id of ['plugins', 'arch', 'setup', 'profile', 'settings', 'access']) {
    assert.equal(pageById[id].tab, false, '单页直达的系统页不应进 Tab 条：' + id);
  }
  assert.ok(pages.filter(p => p.tab).length >= 14, '域内 Tab 页数量异常偏少');
});

test('导航接线：boot 注入域内 Tab 条，头像菜单覆盖系统入口', () => {
  assert.match(core, /renderNav\(\);\s*\n\s*initModuleTabs\(\);/, 'boot 应在 renderNav 后注入域内 Tab 条');
  assert.match(core, /className = 'modtabs'/, '应生成 .modtabs 域内导航');
  assert.match(core, /modtabs-tag/, '系统域应带域标签补位侧栏归属');
  assert.match(css, /\.modtabs\{/, 'app.css 应有 .modtabs 样式');
  assert.match(css, /\.modtabs-tag\{/, 'app.css 应有系统域标签样式');
  /* 头像菜单只留日常高频项；系统设置 / 关于收进左下角图标轨，setup 配置完成前条件显示 */
  for (const href of ['plugins.html', 'health.html']) {
    assert.ok(core.includes('href="' + href + '"'), '头像菜单应包含系统入口：' + href);
  }
  assert.ok(!core.includes('href="env.html"'), '头像菜单不应再有环境入口');
  assert.ok(!core.includes('href="datasource.html"'), '头像菜单不应再有数据源入口');
  assert.match(core, /rail-acts/, '左下角应注入系统设置 / 关于图标轨');
  for (const href of ['settings.html', 'settings.html#about']) {
    assert.ok(core.includes('href="' + href + '"'), '左下角应包含入口：' + href);
  }
  const settings = fs.readFileSync(path.join(root, 'assets', 'pages', 'settings.js'), 'utf8');
  assert.ok(!/syslinksSec|marketSec|pluginsSec/.test(settings), '设置页只保留通用能力，插件 / 市场 / 系统工具分区已迁出');
  assert.match(core, /setupDone \? '' : item\('a', 'href="setup\.html"'/, '接入向导应在配置完成后从头像菜单隐藏');
  assert.ok(!core.includes('NAV_GROUPS'), '旧 NAV_GROUPS 单点定义应已移除');
});
