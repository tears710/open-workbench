'use strict';

/* 案例库同页（cases.html）的合并契约 ＋ 案例卡字段化直出。
 * 五个库（统一库 #/hub ＋ 解决方案案例库 / AI×工业软件 / 千问办公 / 内部案例索引）同页，一页只 boot 一次：
 * 壳层 assets/pages/cases.js 判库切面板，统一库与三个子库是视图模块（assets/components/*-view.js）。
 * 同页最容易坏的是元素 id 撞车与 document 级事件串台，这里用静态检查钉住。只读文件，不触网。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

const html = read('pages/cases.html');
const shell = read('assets/pages/cases.js');
const ind = read('assets/components/industry-view.js');
const qwc = read('assets/components/qwc-view.js');
const intel = read('assets/components/intel-view.js');
const hub = read('assets/components/hub-view.js');
const core = read('assets/components/core.js');
const atoms = read('assets/components/atoms.js');
const atomsModel = read('assets/models/atoms-model.js');

/* 脚本里出现过的元素 id：getElementById / querySelector('#x') / id="x" / el.id = 'x' */
function idsOf(src) {
  const set = new Set();
  for (const m of src.matchAll(/getElementById\('([^']+)'\)/g)) set.add(m[1]);
  for (const m of src.matchAll(/querySelector(?:All)?\('#([\w-]+)/g)) set.add(m[1]);
  for (const m of src.matchAll(/id="([A-Za-z][\w-]*)"/g)) set.add(m[1]);
  for (const m of src.matchAll(/\.id = '([\w-]+)'/g)) set.add(m[1]);
  return set;
}

test('页面骨架：五库面板同页，样式 / 快照 / 视图脚本齐备且顺序正确', () => {
  for (const lib of ['hub', 'cases', 'industry', 'qwc', 'intel']) {
    assert.match(html, new RegExp('<div class="cslib" data-lib="' + lib + '"'), lib + ' 库面板');
  }
  /* hub 是默认落地（不 hidden）；其余四库初始隐藏（切库由壳层显隐） */
  assert.doesNotMatch(html, /data-lib="hub"[^>]*hidden/, '统一库是默认落地，不得初始隐藏');
  assert.match(html, /data-lib="cases" hidden/, '案例库初始隐藏（默认落地是统一库）');
  assert.match(html, /data-lib="industry" hidden/, '非默认库初始隐藏');
  assert.match(html, /data-lib="qwc" hidden/, '非默认库初始隐藏');
  assert.match(html, /data-lib="intel" hidden/, '非默认库初始隐藏');
  for (const f of ['../assets/css/build.css', '../assets/css/industry.css', '../assets/css/qwc.css', '../assets/css/intel.css', '../assets/css/hub.css',
    '../data/cases.js', '../data/industry.js', '../data/qwc.js', '../data/case-index.js', '../data/casehub.js']) {
    assert.ok(html.includes(f), '应引入 ' + f);
  }
  const order = ['../assets/components/core.js', '../assets/components/artview.js',
    '../assets/models/cases-model.js', '../assets/models/industry-model.js', '../assets/models/qwc-model.js',
    '../assets/models/case-index-model.js', '../assets/models/casehub-model.js',
    '../assets/models/atoms-model.js', '../assets/components/atoms.js',
    '../assets/components/industry-view.js', '../assets/components/qwc-view.js',
    '../assets/components/intel-view.js', '../assets/components/hub-view.js', '../assets/pages/cases.js'];
  let at = -1;
  for (const f of order) {
    const i = html.indexOf('<script src="' + f + '">');
    assert.ok(i > at, '脚本顺序：' + f + ' 应在前一个之后（模型 → 组件 → 视图 → 壳）');
    at = i;
  }
  assert.ok(!fs.existsSync(path.join(ROOT, 'pages/qwc.html')), 'qwc.html 已并入 cases.html');
  assert.ok(!fs.existsSync(path.join(ROOT, 'pages/industry.html')), 'industry.html 已并入 cases.html');
});

test('启动口径：一页只 boot 一次，统一库与子库是被壳层 init 的视图模块', () => {
  assert.match(shell, /S\.boot\(function \(\) \{/, '壳层接 S.boot');
  for (const [name, src] of [['industry-view', ind], ['qwc-view', qwc], ['intel-view', intel], ['hub-view', hub]]) {
    assert.doesNotMatch(src, /S\.boot\(/, name + ' 不得自起 boot（同页会重复渲染壳层）');
    assert.doesNotMatch(src, /document\.addEventListener\('DOMContentLoaded'/, name + ' 不得自起 DOMContentLoaded');
    assert.doesNotMatch(src, /S\.setFresh\(/, name + ' 的新鲜度条目应交壳层合成');
    if (name !== 'hub-view') assert.match(src, /function init\(ctx\) \{/, name + ' 暴露 init(ctx)');
  }
  assert.match(ind, /window\.OW_IND_VIEW = \{\s*init: init, fresh: freshItems, retitle: sayTitle, applyRoute: applyRoute, close: close,\s*hub: \{/, '工业软件视图契约（含 hub 复用接口）');
  assert.match(qwc, /window\.OW_QWC_VIEW = \{\s*init: init, fresh: freshItems, retitle: sayTitle, close: close, resume: resumeVisibleVideos,\s*hub: \{/, '千问办公视图契约（含 hub 复用接口）');
  assert.match(intel, /window\.OW_INTEL_VIEW = \{\s*init: init, fresh: fresh, retitle: retitle, close: close, resume: resume, applyRoute: applyRoute,\s*hub: \{/, '案例索引视图契约（含 hub 复用接口）');
  assert.match(shell, /window\.OW_IND_VIEW\.init\(CTX\)/, '壳层起工业软件视图');
  assert.match(shell, /window\.OW_QWC_VIEW\.init\(CTX\)/, '壳层起千问办公视图');
  assert.match(shell, /window\.OW_INTEL_VIEW\.init\(CTX\)/, '壳层起案例索引视图');
  assert.match(shell, /window\.OW_HUB_VIEW\.init\(CTX\)/, '壳层起统一库视图（在三个子库之后）');
  assert.match(shell, /window\.OW_HUB_MINE = casesOn && !unconfigured\(\)/, '统一库的 mine 适配随 cases 能力门控');
  /* 标题只有一处出口：视图报页签标题，壳层写顶栏与 document.title */
  for (const src of [ind, qwc, intel, hub]) assert.doesNotMatch(src, /document\.title =/, '视图不得自己写浏览器标题');
  assert.match(shell, /document\.title = DOCTITLE \+ ' · 个人本体工作台';/, '标题由壳层统一写');
});

test('元素 id：五库互不相撞，页面内无重复 id', () => {
  const sets = { cases: idsOf(shell), industry: idsOf(ind), qwc: idsOf(qwc), intel: idsOf(intel), hub: idsOf(hub) };
  const names = ['cases', 'industry', 'qwc', 'intel', 'hub'];
  for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
    const dup = [...sets[names[i]]].filter(x => sets[names[j]].has(x));
    assert.deepEqual(dup, [], names[i] + ' 与 ' + names[j] + ' 的元素 id 撞车：' + dup.join(', '));
  }
  const inHtml = [...html.matchAll(/id="([^"]+)"/g)].map(m => m[1]);
  const dupHtml = inHtml.filter((v, i) => inHtml.indexOf(v) !== i);
  assert.deepEqual(dupHtml, [], 'cases.html 静态标记里有重复 id：' + dupHtml.join(', '));
  /* 视频模态与行业案例区都曾与案例库同名（vidModal / vm* / csGrid / csFilters / cs-q）；
   * 带引号比对，免得 ivmPlayer 里的 vmPlayer 子串误报 */
  for (const bad of ["'vidModal'", "'vmPlayer'", "'csGrid'", "'csFilters'", "'cs-q'"]) {
    assert.ok(!ind.includes(bad), '工业软件视图不得再用案例库的 ' + bad);
  }
  assert.match(ind, /m\.id = 'indVidModal'/, '工业软件的视频模态自带前缀');
});

test('事件口径：卡片与筛选 chip 限定在本库面板内，弹层内容仍走 document', () => {
  assert.match(shell, /e\.target\.closest\('#csRoot \[data-f\]'\)/, '案例库筛选 chip 限定面板内');
  assert.match(ind, /e\.target\.closest\('#indRoot \[data-f\]'\)/, '工业软件筛选 chip 限定面板内');
  assert.match(qwc, /e\.target\.closest\('#qwcRoot \[data-f\]'\)/, '千问办公筛选 chip 限定面板内');
  assert.match(qwc, /e\.target\.closest\('#qwcRoot \[data-fs\]'\)/, '千问办公放映入口限定面板内（统一视图的放映由 hub 自己调 openShow）');
  assert.match(hub, /e\.target\.closest\('#hbRoot \[data-fs\]'\)/, '统一视图放映入口限定面板内');
  assert.match(hub, /e\.target\.closest\('#hbRoot \[data-hf\]'\)/, '统一视图筛选 chip 限定面板内（data-hf 与各库 data-f 不串台）');
  assert.match(shell, /e\.target\.closest\('#csRoot \[data-case\]'\)/, '案例卡限定面板内（工业软件的行业案例也用 data-case）');
  assert.match(shell, /if \(e\.target\.closest\('\[data-cust\]'\)\) return;/, '卡内客户 chip 交 core 开画像，不叠案例详情');
  /* 产物 / 下载按钮在 body 下的弹层里，不能被面板限定挡掉 */
  assert.match(ind, /e\.target\.closest\('\[data-art\]'\)/, '产物预览仍走 document（弹层挂在 body 下）');
  /* 统一视图里的详情派发不写 hash（否则 hashchange 会把整页拽回旧库面板） */
  assert.match(shell, /openCase\(id, true\); if \(VIEWS\.hub && VIEWS\.hub\.retitle\)/, 'mine 适配 open 固定 viaRoute=true');
  assert.match(intel, /open: function \(id\) \{ openDetail\(id, true\); \}/, 'intel 适配 open 固定 viaRoute=true');
  assert.match(ind, /openCase: function \(id\) \{ openCase\(id, true\); \}/, 'industry 适配 open 固定 viaRoute=true');
});

test('切换壳：hash 判库、切库收尾、价值头与页头标记跟着走', () => {
  assert.match(shell, /const SRC_LIBS = \['cases', 'industry', 'qwc', 'intel'\];/, '四个来源库清单');
  assert.match(shell, /const LIBS = \['hub'\]\.concat\(SRC_LIBS\);/, '统一库排最前（默认落地）');
  assert.match(shell, /return id === 'hub' \? SRC_LIBS\.some\(function \(x\) \{ return S\.pageVisible\(x\); \}\) : S\.pageVisible\(id\);/, '统一库随任一来源库可见');
  assert.match(shell, /if \(m && LIBS\.indexOf\(m\[1\]\) >= 0\) return m\[1\];/, '按 hash 首段判库');
  assert.match(shell, /h\.indexOf\('#\/case\/'\) === 0 \|\| h\.indexOf\('#\/vid\/'\) === 0\) return 'cases';/, '既有详情深链仍归案例库');
  assert.match(shell, /if \(prev && prev\.close\) prev\.close\(\);/, '切库前收掉上一库的抽屉 / 弹层 / 放映层');
  assert.match(shell, /if \(S\.sceneSet\) S\.sceneSet\(id\);/, '切库换价值头口径');
  assert.match(core, /hub: \{ k: 'CASE HUB'/, '统一库的价值头条目进 core SCENE_VALUE');
  assert.match(shell, /if \(v && v\.resume\) v\.resume\(\);/, '面板转可见时补挂卡面视频（IO 不一定重放）');
  assert.match(shell, /else delete document\.body\.dataset\.cstab;/, '离开案例库撤掉构建历程的页头隐藏标记');
  assert.match(shell, /window\.scrollTo\(0, 0\);/, '换库回到顶部（滚动归 window）');
  assert.match(shell, /LIBS\.forEach\(function \(id\) \{\s*if \(id === 'hub'\) return;\s*const p = libPanel\(id\); if \(p && !libOn\(id\)\) p\.remove\(\);/, '来源库关闭整块摘掉，统一库通用壳保留');
  assert.match(shell, /const casesOn = libOn\('cases'\);/, '案例库本体被单独关掉时不再往摘掉的面板里渲染');
  assert.match(shell, /document\.body\.dataset\.cslib = id;/, '当前库写 body 标记');
  assert.match(core, /if \(subPagesOf\(id\)\.some\(function \(p\) \{ return pageVisible\(p\.id\); \}\)\) return false;/, '家族页：本体被关但子库仍开时不挡死整页');
});

test('新鲜度：四库条目合成一次 setFresh', () => {
  assert.match(shell, /function composeFresh\(withCases\) \{/, '壳层合成');
  assert.match(shell, /S\.setFresh\(items\);/, '只调一次 setFresh（顶栏只有一条数据徽标）');
  assert.match(shell, /const items = withCases \? freshItems\(\) : \[\];/, '案例库自己的条目（本体被关时不出）');
  assert.match(shell, /\(VIEWS\[id\]\.fresh\(\) \|\| \[\]\)\.forEach/, '子库条目并入');
  assert.match(ind, /function freshItems\(\) \{/, '工业软件返回条目而非直接写顶栏');
  assert.match(qwc, /function freshItems\(\) \{/, '千问办公返回条目而非直接写顶栏');
  assert.match(intel, /function fresh\(\) \{ return freshItems\(\); \}/, '案例索引返回条目而非直接写顶栏');
});

test('案例卡字段化：目录内页面与访问渠道直接呈现在卡面', () => {
  const M = require('../../assets/models/atoms-model.js');
  const c = {
    id: 'c1', title: '化工企业AI场景解决方案', type: '方案', cust: '甲客户', pageCount: 7,
    updatedAt: '2026-09-30T11:11:35+08:00', updatedBasis: 'file',
    entry: { url: 'https://pf.example.com/chemical/index.html' },
    srcs: ['oss', 'code'],
    links: [
      { src: 'oss', scope: '对外', url: 'https://pf.example.com/chemical/index.html' },
      { src: 'code', scope: '内网', url: 'https://intra.example.com/chemical/index.html' }
    ],
    pages: [1, 2, 3, 4, 5, 6, 7].map(i => ({ title: '第 ' + i + ' 页', url: 'https://pf.example.com/chemical/p' + i + '.html', path: 'chemical/p' + i + '.html' }))
  };
  const v = M.caseCard(c, { shareUrl: c.links[0].url });
  assert.equal(v.pages.length, M.CARD_PAGES, '卡面只直出前 N 条页面');
  assert.equal(v.pagesMore, 7 - M.CARD_PAGES, '其余折成计数');
  assert.deepEqual(v.links.map(l => l.scope), ['对外', '内网'], '渠道链接带可见范围');
  assert.equal(v.links[0].scopeHidden, false, '来源与范围不同名时范围要出签');

  const local = M.caseCard({ id: 'c2', title: '本机产物', srcs: ['local'], links: [{ src: 'local', scope: '本机', url: 'arch/x.html' }], entry: { url: 'arch/x.html' } });
  assert.equal(local.links[0].scopeHidden, true, '来源与范围同名（本机）不重复出签');
  assert.deepEqual(local.pages, [], '没有目录内页面时不出该段');

  /* 页面标题缺失时退回文件名，不能出空链接文字 */
  const noTitle = M.caseCard({ id: 'c3', title: 'x', pages: [{ url: 'https://x/a_b.html', path: 'dir/a_b.html' }], entry: { url: 'https://x/a_b.html' } });
  assert.equal(noTitle.pages[0].title, 'a b', '页面标题退回文件名');

  /* 组件层：与 atoms.test.js 同一套桩（esc / safeUrl / 能力恒开） */
  const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  global.window = global;
  global.SA = { esc: esc, safeUrl: u => String(u || ''), custOpenable: () => true, atomEnabled: () => true };
  global.window.OW_ATOMS_MODEL = M;
  delete require.cache[require.resolve('../../assets/components/atoms.js')];
  require('../../assets/components/atoms.js');
  const card = global.SA.atom.caseCard(c, { shareUrl: c.links[0].url });
  assert.match(card, /class="cs-card cs-case" data-case="c1"/, '卡片仍带 data-case（点开详情抽屉）');
  assert.match(card, /<div class="cs-pillrow">/, '客户 / 类型 / 渠道丸行');
  assert.match(card, /data-cust="甲客户"/, '客户走原子 chip（可点开画像）');
  assert.match(card, /<span class="cs-pill t">方案<\/span>/, '类型丸');
  assert.match(card, /<span class="cs-pill src">OSS<\/span><span class="cs-pill src">Code<\/span>/, '平台丸');
  assert.match(card, /<div class="cs-fv-title">化工企业AI场景解决方案<\/div>/, '标题字段');
  assert.match(card, /目录内页面/, '页面清单小标题');
  assert.match(card, /<li><a href="https:\/\/pf\.example\.com\/chemical\/p1\.html" target="_blank" rel="noopener noreferrer"/, '页面直接可点，且不向 OSS 发送本地 Referer');
  assert.match(card, /另有 3 个页面 · 点「详情」看全/, '超出上限折成计数');
  assert.match(card, /访问渠道/, '渠道小标题');
  assert.match(card, /<span class="tag green">对外<\/span>OSS ↗/, '对外渠道直出');
  assert.match(card, /<span class="tag blue">内网<\/span>Code ↗/, '内网渠道直出');
  assert.match(card, /复制对外链接/, '对外链接仍可一键复制');
  assert.doesNotMatch(card, /rel="noopener"/, '卡片所有外跳都带 noreferrer，避免本地来源触发 OSS 防盗链');
  assert.doesNotMatch(shell, /target="_blank" rel="noopener"/, '详情与视频外跳同样不携带本地 Referer');
  assert.doesNotMatch(card, /<h4>/, '旧版标题标记已被字段版式取代');
  assert.match(atoms, /if \(!c \|\| !enabled\('case-card'\)\) return '';/, '能力关闭时仍不渲染');
  assert.match(atomsModel, /CARD_PAGES = 4;/, '卡面页面上限是模型层常量');
});
