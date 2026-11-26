'use strict';

/* AI×IPD 插件包契约：构建校验（真实源文件 --check）+ 包骨架 + 页面骨架 + 与核心的解耦。
 * 认知内容口径：每条案例必须带可追溯事实，来源必须可索引；内网（ATA）与公开分级，演示模式隐藏内网。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

const build = require('../tools/fetch/ipd_build.js');
const pluginLib = require('../scripts/lib/plugins');
/* tools/ipd.json 是本机认知源（.gitignore），干净克隆下应跳过而不失败 */
const IPD_FP = path.join(ROOT, 'tools', 'ipd.json');
const hasIpd = fs.existsSync(IPD_FP);
const skipNoIpd = hasIpd ? false : '缺少本机 tools/ipd.json（已 gitignore，模板见 tools/ipd.json.example）';
const doc = hasIpd ? JSON.parse(fs.readFileSync(IPD_FP, 'utf8')) : null;

test('构建校验：真实源文件通过 --check（含案例事实 / 来源引用 / 六阶段）', { skip: skipNoIpd }, () => {
  const out = execFileSync('node', [path.join(ROOT, 'tools', 'fetch', 'ipd_build.js'), '--check'], { encoding: 'utf8' });
  const j = JSON.parse(out.trim().split('\n').pop());
  assert.equal(j.ok, true, '校验通过');
  assert.equal(j.stats.phases, 6, 'IPD 六阶段');
  assert.ok(j.stats.sources >= 10, '来源索引不少于 10 条（当前 ' + j.stats.sources + '）');
  assert.ok(j.stats.byWhere.ata >= 3, 'ATA 内网来源不少于 3 篇');
  assert.ok(j.stats.terms >= 20, '概念词典不少于 20 条');
  assert.ok(j.stats.cases >= 4, '实施案例不少于 4 家企业');
});

test('校验器：坏结构会被拦下（事实缺失 / 来源引用悬空 / 阶段数不对）', { skip: skipNoIpd }, () => {
  const bad = JSON.parse(JSON.stringify(doc));
  bad.cases[0].facts = [];
  assert.ok(build.validate(bad).errs.some(e => /facts/.test(e)), '案例无事实要报错');
  const bad2 = JSON.parse(JSON.stringify(doc));
  bad2.timeline[0].src = ['s-not-exist'];
  assert.ok(build.validate(bad2).errs.some(e => /s-not-exist/.test(e)), '悬空来源引用要报错');
  const bad3 = JSON.parse(JSON.stringify(doc));
  bad3.phases = bad3.phases.slice(0, 3);
  assert.ok(build.validate(bad3).warn.some(w => /六阶段/.test(w)), '阶段数不足要告警');
});

test('插件清单：plugin.json 通过契约校验，页面入口存在，digest 可复算', () => {
  const dir = path.join(ROOT, 'plugins', 'ipd');
  const it = pluginLib.inspect(dir);
  assert.equal(it.manifest.id, 'ipd');
  assert.equal(it.manifest.version, '1.0.0');
  assert.equal(it.manifest.pages.length, 1);
  assert.equal(it.manifest.pages[0].file, 'ipd.html');
  assert.ok(fs.existsSync(path.join(dir, 'pages', 'ipd.html')), '页面入口随包');
  assert.equal(it.digest, pluginLib.treeDigest(dir), 'digest 稳定');
  assert.ok(it.files >= 4, '包内含页面 / 脚本 / 样式 / 架构图');
});

test('包骨架：页面引用核心公共资源 + 包内资源走 /plugin-asset/ 命名空间', () => {
  const html = read('plugins/ipd/pages/ipd.html');
  for (const f of ['../assets/css/app.css', '../data/_caps.js', '../data/ipd.js', '../assets/components/core.js']) {
    assert.ok(html.includes(f), '应引用核心资源 ' + f);
  }
  for (const f of ['/plugin-asset/ipd/assets/css/ipd.css', '/plugin-asset/ipd/assets/pages/ipd.js', '/plugin-asset/ipd/assets/diagrams/ipd.html']) {
    assert.ok(html.includes(f), '包内资源走命名空间 ' + f);
  }
  const order = ['../assets/components/core.js', '/plugin-asset/ipd/assets/pages/ipd.js'];
  let at = -1;
  for (const f of order) {
    const i = html.indexOf('<script src="' + f + '">');
    assert.ok(i > at, '脚本顺序：' + f + ' 应在前一个之后');
    at = i;
  }
  for (const id of ['ipdLead', 'ipdTimeline', 'ipdChain', 'ipdPhases', 'ipdReview', 'ipdTerms', 'ipdFit', 'ipdCases', 'ipdAi', 'ipdSources', 'blkIpdEmpty']) {
    assert.ok(html.includes('id="' + id + '"'), '区块 ' + id + ' 存在');
  }
  assert.equal(html.match(/data-page="ipd"/g).length, 1, 'body 页面标记');
});

test('包骨架：六 Tab 收口与持久化接线', () => {
  const html = read('plugins/ipd/pages/ipd.html');
  for (const t of ['overview', 'diagram', 'flow', 'ai', 'terms', 'cases']) {
    assert.ok(html.includes('data-tab="' + t + '"'), 'Tab 按钮 ' + t + ' 存在');
  }
  for (const p of ['ipdOverview', 'ipdFlow', 'ipdAiPanel', 'ipdTermsPanel', 'ipdCasesPanel']) {
    assert.ok(html.includes('class="ppanel' + (p === 'ipdOverview' ? ' active' : '') + '" data-panel='), '面板结构 ppanel（' + p + '）');
  }
  assert.ok(html.indexOf('id="ipdPanels"') < html.indexOf('id="blkIpdEmpty"'), '空态在面板容器之外（未配置时不被 Tab 系统吞掉）');
  assert.match(html, /data-panel="diagram" id="ipdDiagram"/, '架构图面板存在');
  const js = read('plugins/ipd/assets/pages/ipd.js');
  assert.match(js, /S\.panelTabs\('#ipdRoot', \{ persist: 'ipd', onChange: function \(\) \{\} \}\);/, 'panelTabs 接管页签（persist 记忆）');
  assert.match(js, /el\('ipdPanels'\)\.hidden = true;/, '未配置时藏面板容器');
  assert.doesNotMatch(js, /document\.title =/, '页面脚本不自己写浏览器标题（core 统一写）');
  assert.match(js, /S\.boot\(function \(\) \{/, '页面接 S.boot');
  assert.match(js, /s\.access !== 'intranet'/, '演示模式隐藏内网来源');
  assert.ok(fs.existsSync(path.join(ROOT, 'plugins/ipd/assets/diagrams/ipd.html')), 'archify 产物随包');
});

test('解耦：核心不再登记 ipd，插件注册表在运行时并入导航（仅 http 托管）', () => {
  const core = read('assets/components/core.js');
  assert.doesNotMatch(core, /id: 'ipd', file: 'ipd\.html'/, 'PAGES 不再内置 ipd');
  assert.match(core, /pages: \['ask', 'kb', 'ontology', 'cases', 'industry', 'qwc', 'intel', 'pet'\]/, 'knowledge 域清单已移除 ipd');
  assert.match(core, /CAPS\.registry/, '导航合并插件注册表');
  assert.match(core, /location\.protocol === 'file:'/, 'file:// 直开不并入（插件页面只由桥托管）');
  assert.ok(!fs.existsSync(path.join(ROOT, 'pages', 'ipd.html')), '根级页面已迁出');
});

test('内容口径：来源分级齐备，案例事实带来源 id 可追溯', { skip: skipNoIpd }, () => {
  const accs = new Set(doc.taxonomy.access.map(x => x.id));
  assert.ok(accs.has('intranet') && accs.has('public'), '访问级别含内网与公开');
  for (const k of doc.cases) {
    assert.ok(k.facts.length, k.id + ' 案例必须带事实');
    for (const f of k.facts) assert.match(f, /s-[a-z0-9-]+/, k.id + ' 的事实要标注来源 id');
  }
  const srcIds = new Set(doc.sources.map(s => s.id));
  for (const s of doc.sources) assert.ok(srcIds.size && doc.taxonomy.wheres.some(w => w.id === s.where), s.id + ' where 合法');
  const aiPublic = doc.aiMap.filter(a => a.points.some(p => p.kind === 'public'));
  assert.ok(aiPublic.length >= 3, '切入地图至少三段有公开证据（当前 ' + aiPublic.length + ' 段）');
  for (const a of doc.aiMap) {
    assert.ok(a.points.length >= 2, a.id + ' 每段至少两个切入点');
  }
});
