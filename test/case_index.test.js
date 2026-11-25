'use strict';
/* 内部案例索引（cases.html#/intel）
 * 只读：源 tools/case-index.json → 快照 data/case-index.js → 模型 / 视图。
 * 这里钉住三件最容易坏的事：源与快照不同步、演示模式漏隐藏、第四子库没接进导航与壳。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const SRC = path.join(ROOT, 'tools/case-index.json');
const snapPath = path.join(ROOT, 'data/case-index.json');
/* 源与快照都是本机人工数据 / 本机生成（.gitignore），干净检出没有它们——相关用例跳过而非失败 */
const hasSrc = fs.existsSync(SRC);
const hasSnap = fs.existsSync(snapPath);
const doc = hasSrc ? JSON.parse(read('tools/case-index.json')) : null;
const snap = hasSnap ? JSON.parse(read('data/case-index.json')) : null;
const needSrc = hasSrc ? false : '本机源 tools/case-index.json 未配置（示例见 tools/case-index.example）';
const needSnap = hasSnap ? false : '本机快照 data/case-index.json 未生成（运行 npm run case-index）';
const build = require('../tools/fetch/case_index_build');
const M = require('../assets/models/case-index-model');

test('示例源：schema 校验通过，便于其他 SA 复制起步', () => {
  const v = build.validate(JSON.parse(read('tools/case-index.example')));
  assert.deepEqual(v.errs, [], 'case-index.example 校验错误：' + v.errs.join('；'));
});

test('源文件校验：id / 事实口径 / 链接访问级别齐全', { skip: needSrc }, () => {
  const v = build.validate(doc);
  assert.deepEqual(v.errs, [], 'tools/case-index.json 校验错误：' + v.errs.join('；'));
  assert.ok(doc.items.length >= 30, '种子至少 30 条，便于按行业 / 来源筛选');
  const ids = doc.items.map(x => x.id);
  assert.equal(new Set(ids).size, ids.length, 'id 不得重复');
  for (const it of doc.items) {
    assert.ok(it.facts.length >= 1 && it.facts.every(f => f.text && f.basis), it.id + ' 的事实必须带口径');
    assert.ok(it.links.length >= 1 && it.links.every(l => l.label && l.url && l.access), it.id + ' 必须有索引地址');
    assert.ok(['A', 'B', 'C'].includes(it.publicity), it.id + ' 口径必须是 A/B/C');
  }
});

test('策展范围：ATA / 云知道 / 钉钉文档近半年优秀案例，带作者、发布时间与热度', { skip: needSrc }, () => {
  const srcs = (doc.taxonomy.sources || []).map(x => x.id);
  assert.ok(['ata', 'yunzhidao', 'alidocs'].every(id => srcs.includes(id)), '来源站需覆盖 ATA、云知道与钉钉文档');
  const dated = doc.items.filter(x => x.source);
  assert.ok(dated.length >= doc.items.length * 0.8, '绝大多数条目应标来源站');
  assert.ok(dated.every(x => srcs.includes(x.source)), 'source 必须在 taxonomy.sources 内');
  /* 需求钉子：近半年（2026-05-07 起）发布或更新的 ATA / 云知道 / 钉钉文档案例。
   * 宜搭·凌云直上（lingyun）是表单历史提报批导入，不受这条时间窗约束。 */
  const online = dated.filter(x => ['ata', 'yunzhidao', 'alidocs'].includes(x.source));
  const stale = online.filter(x => String(x.publishedAt || x.date) < '2026-05-07');
  assert.deepEqual(stale.map(x => x.id), [], '不得收半年前的老案例');
  assert.ok(online.filter(x => x.author).length >= online.length * 0.8, '应保留作者，便于溯源与判断质量');
  assert.ok(dated.every(x => !x.publishedAt || /^\d{4}-\d{2}-\d{2}$/.test(x.publishedAt)), 'publishedAt 需精确到日');
  assert.ok(doc.items.some(x => x.metrics && x.metrics.hit > 0), '应保留热度指标');
});

test('快照与源同步：data/case-index.json 是当前源的物化结果', { skip: needSnap || needSrc }, () => {
  assert.ok(snap, '缺少 data/case-index.json，先运行 npm run case-index');
  const fresh = build.build(doc);
  assert.deepEqual(snap.items, fresh.items, '源改过但没重新生成快照');
  assert.equal(snap.total, doc.items.length);
  assert.equal(snap.status, 'ok');
  assert.deepEqual(snap.stats.byPublicity, fresh.stats.byPublicity);
  assert.deepEqual(snap.stats.bySource, fresh.stats.bySource);
  assert.equal(Object.values(snap.stats.bySource || {}).reduce((a, b) => a + b, 0),
    snap.items.filter(x => x.source).length, '来源站计数应覆盖所有标注条目');
  const js = read('data/case-index.js');
  assert.match(js, /window\.__CASE_INDEX__=/, '页面读的是 window.__CASE_INDEX__');
  assert.ok(!/tools\/case-index\.json/.test(js.replace(/^\/\/.*$/m, '')), '快照不得夹带本机路径');
});

test('查询：来源站 / 来源库 / 行业 / 产品 / 场景 / 访问级别 / 关键词', { skip: needSnap }, () => {
  const items = snap.items;
  const all = M.query(items, {});
  assert.equal(all.length, items.length);
  const src = Object.keys(snap.stats.bySource || {})[0];
  assert.ok(src, '快照应带来源站统计');
  const bySrc = M.query(items, { src });
  assert.ok(bySrc.length > 0 && bySrc.every(x => x.source === src), '来源站筛选');
  const qwc = M.query(items, { lib: 'qwc' });
  assert.ok(qwc.length > 0 && qwc.every(x => x.sourceLib === 'qwc'), '来源库筛选');
  const authorItem = items.find(x => x.author && x.author.length >= 2);
  assert.ok(authorItem, '应保留作者字段');
  assert.ok(M.query(items, { q: authorItem.author.slice(0, 2) }).some(x => x.id === authorItem.id), '作者名可搜');
  const accessKey = Object.keys(snap.stats.byAccess).find(k => k !== 'public');
  assert.ok(accessKey, '种子里应有非公开索引地址');
  const one = items.find(x => (x.links || []).some(l => l.access === accessKey));
  assert.ok(one, '种子里应有 ' + accessKey + ' 链接条目');
  const byAccess = M.query(items, { access: accessKey });
  assert.ok(byAccess.some(x => x.id === one.id) && byAccess.every(x => x.links.some(l => l.access === accessKey)), '按访问级别筛选');
  const ind = items[0].industry;
  assert.ok(M.query(items, { industry: ind }).every(x => x.industry === ind), '按行业筛选');
  const prod = items[0].products[0];
  assert.ok(M.query(items, { product: prod }).every(x => x.products.indexOf(prod) >= 0), '按产品筛选');
  const kw = M.query(items, { q: items[0].title.slice(0, 4) });
  assert.ok(kw.length >= 1, '标题关键词可搜');
  const sorted = M.query(items, { sort: 'updated' });
  for (let i = 1; i < sorted.length; i++) {
    assert.ok(String(sorted[i - 1].date) >= String(sorted[i].date), '最近更新按日期倒序');
  }
});

test('演示模式：隐藏 C 级、主体改名、只留公开链接', { skip: needSnap }, () => {
  const items = snap.items;
  const demo = M.query(items, { demo: true });
  assert.ok(demo.length > 0 && demo.every(x => x.publicity !== 'C'), '演示模式不得出现 C 级案例');
  assert.ok(demo.length < items.length, '种子里应有 C 级条目用于验证隐藏');
  const withSub = items.find(x => x.subject);
  assert.equal(M.subjectOf(withSub, true), '某企业', '主体真名换成「某企业」');
  assert.equal(M.subjectOf(withSub, false), withSub.subject);
  /* 策展里的链接以 ATA / 云知道 / 钉钉文档内网地址为主，公开 + 非公开混合场景用构造条目验证 */
  const mixed = { id: 'ix-test-mixed', subject: '某客户', links: [
    { label: '内网', url: 'https://ata.atatech.org/articles/1', system: 'ATA', access: 'intranet' },
    { label: '公开', url: 'https://example.com/case', system: '媒体', access: 'public' }
  ] };
  const shown = M.linksOf(mixed, true);
  assert.equal(shown.length, 1, '演示模式只留 public 链接');
  assert.equal(shown[0].access, 'public');
  assert.equal(M.primaryLink(mixed, true).access, 'public');
  assert.equal(M.linksOf(mixed, false).length, 2, '非演示模式保留全部链接');
  assert.ok(items.every(x => M.linksOf(x, true).every(l => l.access === 'public')), '演示模式不得出现非公开链接');
  const cItems = items.filter(x => x.publicity === 'C');
  assert.ok(cItems.length > 0, '种子里应有 C 级条目');
  cItems.filter(x => x.subject).forEach(it => {
    const q = M.quote(it, { demo: true });
    assert.ok(q.includes('某企业') && !q.includes(it.subject), it.id + ' 演示模式引用块不得泄露主体真名');
  });
});

test('引用块：结论 / 事实口径 / 时点 / 来源一次带齐', { skip: needSnap }, () => {
  const it = snap.items.find(x => x.facts.some(f => f.asOf) && x.subject);
  const q = M.quote(it, {});
  assert.ok(q.indexOf('【' + it.subject + '】') === 0, '引用块以主体开头');
  assert.ok(q.includes(it.value), '带一句话价值');
  assert.ok(q.includes('口径：'), '数字必须带口径');
  assert.ok(q.includes('时点：'), '有 asOf 的必须带时点');
  assert.ok(q.includes('来源：'), '带索引地址');
  const link = M.primaryLink(it);
  assert.ok(link && q.includes(link.url), '来源 URL 与主链接一致');
});

test('接线：第四子库进了导航、壳层、页面与插件表', () => {
  const core = read('assets/components/core.js');
  const shell = read('assets/pages/cases.js');
  const html = read('pages/cases.html');
  const plugins = read('assets/models/plugins-model.js');
  assert.match(core, /id: 'intel', file: 'cases\.html#\/intel'/, 'PAGES 登记（子库 file 自带 hash）');
  assert.match(core, /sub: 'cases'/, 'intel 是案例库子库');
  assert.match(core, /pages: \['ask', 'kb', 'ipd', 'ontology', 'cases', 'industry', 'qwc', 'intel', 'pet'\]/, '知识资产域内可达');
  assert.match(core, /intel: \{ k: 'CASE INDEX'/, '价值头有 intel 口径');
  assert.match(shell, /const SRC_LIBS = \['cases', 'industry', 'qwc', 'intel'\];/, '壳层四来源库清单（hub 统一库另列最前）');
  assert.match(shell, /window\.OW_INTEL_VIEW\.init\(CTX\)/, '壳层起案例索引视图');
  assert.match(plugins, /id: 'intel'/, '插件中心可开关');
  for (const f of ['assets/css/intel.css', 'data/case-index.js', 'assets/models/case-index-model.js', 'assets/components/intel-view.js']) {
    assert.ok(html.includes(f.replace('assets/', '../assets/').replace('data/', '../data/')), '页面应引入 ' + f);
  }
  assert.match(html, /class="drawer-mask" id="ixMask"/, '详情抽屉用共享 drawer 样式');
  assert.match(html, /id="ixRoot"/, '索引面板根节点');
});
