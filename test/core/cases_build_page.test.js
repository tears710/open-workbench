'use strict';
/* 案例库「构建历程」Tab：对外口径案例页的结构、接线与禁词守卫
 * 只读静态文件，不触网；对外口径的红线用禁词表固化，避免后续加内容时混入内部系统名。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { INTERNAL_DOMAIN } = require('../helpers/_internal_domains');

const ROOT = path.join(__dirname, '..', '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

function buildSegment() {
  const html = read('pages/cases.html');
  const start = html.indexOf('data-panel="build"');
  /* 构建历程是 cases.html 里唯一一篇 <article class="bld">；三库同页后不能再切到脚本行，
   * 否则会把 AI×工业软件 / 千问办公两个库面板（含内部系统名）一起圈进对外口径检查 */
  const end = html.indexOf('</article>', start);
  assert.ok(start > 0 && end > start, '构建历程面板位于案例页内容区');
  return html.slice(start, end);
}

test('案例库接线：构建历程 Tab、面板与专属样式', () => {
  const html = read('pages/cases.html');
  assert.match(html, /<button[^>]*data-tab="build"[^>]*>构建历程<\/button>/, 'tab 按钮');
  assert.match(html, /class="ppanel" data-panel="build" id="buildMain"/, '静态面板');
  assert.match(html, /\.\.\/assets\/css\/build\.css/, '专属样式');
  assert.ok(html.indexOf('../data/demo_alias.js') < html.indexOf('../assets/components/core.js'), '词典先于 core.js');
});

test('Tab 接线：先初始化再判定案例源未配置，切换时写 body 标记', () => {
  const js = read('assets/pages/cases.js');
  assert.match(js, /onChange: function \(id\) \{[\s\S]{0,140}document\.body\.dataset\.cstab = id;/, '切换写 data-cstab');
  assert.match(js, /id === 'build' \? '案例库 · 构建历程' : '案例库'/, '顶栏标题跟随 Tab');
  assert.match(js, /DOCTITLE = id === 'build' \? '构建历程' : '案例库';/, '浏览器标题跟随 Tab');
  assert.match(js, /TABS\.set\('cases'\); \/\* 深链进入案例时回到案例 Tab/, '案例深链先切回案例 Tab');
  const iTabs = js.indexOf("S.panelTabs('#csRoot'");
  const iUnconfigured = js.indexOf('if (!unconfigured()) {');
  assert.ok(iTabs > 0, 'panelTabs 仍以 #csRoot 为根');
  assert.ok(iUnconfigured > iTabs, '未配置案例源时也先接线 Tab，构建历程仍可达');
  assert.match(js, /\} else if \(TABS\) TABS\.show\('cases', false\);/, '未配置案例源时收掉案例 Tab，只留视频案例与构建历程');
  assert.match(read('assets/css/build.css'), /\[data-cstab="build"\] \.cs-head/, '构建历程激活时隐藏案例页头');
  assert.match(read('assets/css/build.css'), /\[data-cstab="build"\] \.sv-hero/, '构建历程激活时隐藏价值头');
});

test('内容骨架：结论先行、阶段时间线、每日用法、架构、取舍、经验与边界', () => {
  const seg = buildSegment();
  assert.match(seg, /三周，把一个人的工作台/, '结论式标题');
  assert.match(seg, /第 1 周[\s\S]*第 4 周/, '四个阶段');
  assert.match(seg, /把判断之前的信息整理交给系统/, '主张句');
  assert.match(seg, /一个人 \+ 一套 AI 协作节奏/, '一人构建的协作方式');
  assert.match(seg, /每天在用的样子/, '日常动线');
  assert.match(seg, /一页看懂它怎么跑/, '架构层');
  assert.match(seg, /四个取舍/, '取舍表');
  assert.match(seg, /可迁移的四条经验/, '方法沉淀');
  assert.match(seg, /边界与下一步/, '边界与下一步');
  assert.match(seg, /2026 年 10 月/, '时间口径');
  const tds = seg.match(/<td[^>]*>/g) || [];
  assert.equal(tds.length, 12, '取舍表四行三列');
  assert.ok(tds.every(t => /data-l="/.test(t)), '窄屏堆叠时每格带列名');
});

test('对外口径：不出现内部系统名、内网地址、真实客户线索与外部嵌入', () => {
  const seg = buildSegment();
  const forbidden = [
    [INTERNAL_DOMAIN, '内网域名'],
    [/https?:\/\//, '外部链接'],
    [/\bBUC\b/, '内部登录体系'],
    [/鲲鹏|CRD\b|Qoder|Aone|OSS\b/, '内部平台名'],
    [/钉钉|微信/, '具体办公渠道'],
    [/<iframe/i, '外部嵌入'],
    [/客户\d{2}|项目\d{2}/, '演示别名以外的客户编号']
  ];
  for (const [re, label] of forbidden) assert.doesNotMatch(seg, re, label + '不得出现在对外案例页');
});
