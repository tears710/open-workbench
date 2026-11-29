'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const M = require('../../assets/models/cases-model.js');
const F = require('../../tools/fetch/cases_fetch.js');

test('parseOssLs keeps objects with spaces and Chinese names, skips dirs and footer', () => {
  const out = F.parseOssLs([
    'LastModifiedTime                   Size(B)     StorageClass   ETAG                                  ObjectName',
    '2026-06-16 11:57:06 +0800 CST        35588         Standard   7F2981C4BACE076F62F58DB11FE5E0A2      oss://b/ai-coding-article/index.html',
    '2026-08-18 10:00:00 +0800 CST          120         Standard   AA11                                  oss://b/deck/cases/云效 方案 v3.html',
    '2026-08-18 10:00:00 +0800 CST            0         Standard   D41D8CD98F00B204E9800998ECF8427E      oss://b/deck/',
    'Object Number is: 3',
    '0.47(s) elapsed'
  ].join('\n'));
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], { path: 'ai-coding-article/index.html', size: 35588, etag: '7F2981C4BACE076F62F58DB11FE5E0A2', mtime: '2026-06-16T11:57:06+08:00' });
  assert.equal(out[1].path, 'deck/cases/云效 方案 v3.html');
});

test('groupUnits collection: one unit per top dir, root index skipped, builtin and config excludes', () => {
  const files = ['index.html', 'handbook.html', 'deck/index.html', 'deck/cases/a.html', 'qilu/v8/index.html', 'qilu/v8/assets/x.html',
    'assets/tpl.html', 'poker_v3/index.html', 'hh-gen/index.html'].map(p => ({ path: p, mtime: p === 'deck/cases/a.html' ? '2026-09-01' : '2026-01-01' }));
  const units = F.groupUnits(files, { mode: 'collection', exclude: ['poker_v3', 'hh-*'] });
  const by = Object.fromEntries(units.map(u => [u.name, u]));
  assert.deepEqual(Object.keys(by).sort(), ['deck', 'handbook', 'qilu']);
  assert.equal(by.deck.entry.path, 'deck/index.html');
  assert.equal(by.deck.updatedAt, '2026-09-01');
  assert.equal(by.qilu.entry.path, 'qilu/v8/index.html');
  assert.equal(by.handbook.entry.path, 'handbook.html');
});

test('groupUnits site: whole repo is one case named after repo', () => {
  const units = F.groupUnits([{ path: 'index.html' }, { path: 'cases/a.html' }, { path: 'README.md' }], { mode: 'site', name: 'deck' });
  assert.equal(units.length, 1);
  assert.equal(units[0].name, 'deck');
  assert.equal(units[0].files.length, 2);
});

const raw = (o) => Object.assign({ desc: '', updatedAt: '', updatedBasis: 'file', pages: [], pageCount: 1, link: { src: o.src, scope: o.src === 'oss' ? '对外' : '内网', url: 'u:' + o.src + ':' + o.name } }, o);

test('mergeCases merges by key, by alias, and by identical title across disjoint sources only', () => {
  const cases = F.mergeCases([
    raw({ key: 'deck', name: 'deck', src: 'oss', title: 'AI 原生研发 Deck', updatedAt: '2026-08-28' }),
    raw({ key: 'deck', name: 'deck', src: 'code', title: 'AI 原生研发 Deck', updatedAt: '2026-09-30', updatedBasis: 'repo', pages: [{ title: 'p' }], pageCount: 2 }),
    raw({ key: 'qilupart3', name: 'qilu-part3', src: 'oss', title: 'Part 3' }),
    raw({ key: 'qilupharmapart3v8', name: 'qilu-pharma-part3-v8', src: 'code', title: 'Part 3 v8' }),
    raw({ key: 'dwsolutionqilu', name: 'dw_solution_qilu', src: 'oss', title: '示例客户丁 DataWorks 卡点问题解决方案' }),
    raw({ key: 'sadeliveryreports', name: 'sa-delivery-reports', src: 'code', title: '示例客户丁 DataWorks 卡点问题解决方案' }),
    raw({ key: 'zhongfuexecdeck', name: 'zhongfu-exec-deck', src: 'oss', title: 'AI 时代的安全基础设施共建' }),
    raw({ key: 'zhongfumergeddeck', name: 'zhongfu-merged-deck', src: 'oss', title: 'AI 时代的安全基础设施共建' })
  ], { aliases: { qilupart3: 'qilupharmapart3v8' }, customers: [{ key: '示例客户丁', names: ['示例客户丁'] }] });
  assert.equal(cases.length, 5);
  const deck = cases.find(c => c.key === 'deck');
  assert.deepEqual(deck.srcs, ['oss', 'code']);
  assert.equal(deck.entry.src, 'oss');
  assert.equal(deck.updatedAt, '2026-09-30');
  assert.equal(deck.pageCount, 2);
  assert.equal(deck.links.length, 2);
  assert.match(deck.id, /^c[0-9a-f]{10}$/);
  assert.deepEqual(cases.find(c => c.key === 'qilupharmapart3v8').srcs, ['oss', 'code']);
  const dw = cases.find(c => c.title.includes('DataWorks'));
  assert.deepEqual(dw.srcs.sort(), ['code', 'oss']);
  assert.equal(dw.cust, '示例客户丁');
  assert.equal(cases.filter(c => c.title === 'AI 时代的安全基础设施共建').length, 2, '同源同标题不合并');
});

test('pocPublic flags POC only when published on the public channel', () => {
  const [a] = F.mergeCases([raw({ key: 'x', name: 'x', src: 'oss', title: '合规风险清单 POC' })]);
  const [b] = F.mergeCases([raw({ key: 'y', name: 'y', src: 'code', title: '合规风险清单 POC' })]);
  assert.equal(a.pocPublic, true);
  assert.equal(b.pocPublic, false);
});

test('matchCustomer: alias first, then longest name, including region-stripped short name', () => {
  const customers = ['上海示例客户戊', '示例客户丙动力', '示例客户丙雷沃', '示例客户庚'].map(k => ({ key: k, names: F.custNames(k) }));
  assert.deepEqual(F.custNames('上海示例客户戊', '示例科技有限公司'), ['上海示例客户戊', '示例科技有限公司', '示例客户戊']);
  assert.equal(F.matchCustomer('示例客户戊 DevOps 数字员工方案', 'k', customers), '上海示例客户戊');
  assert.equal(F.matchCustomer('示例客户丙动力 AI 研究院技术交流', 'k', customers), '示例客户丙动力');
  assert.equal(F.matchCustomer('雷沃重工 · 工程机械', 'lovol', customers, { lovol: '示例客户丙雷沃' }), '示例客户丙雷沃');
  assert.equal(F.matchCustomer('通用培训', 'k', customers), '');
});

test('settle keeps last-good on error and on shrink, passes through otherwise', () => {
  const prev = { raws: [1, 2, 3, 4, 5, 6], at: 'T0' };
  assert.deepEqual(F.settle({ status: 'error', note: 'x', raws: [] }, prev).raws, prev.raws);
  assert.equal(F.settle({ status: 'error', note: 'x', raws: [] }, prev).status, 'degraded');
  assert.equal(F.settle({ status: 'error', note: 'x', raws: [] }, null).status, 'error');
  const shrink = F.settle({ status: 'ok', raws: [1, 2] }, prev);
  assert.equal(shrink.status, 'degraded');
  assert.equal(shrink.raws.length, 6);
  assert.equal(F.settle({ status: 'ok', raws: [1, 2] }, prev, true).raws.length, 2);
  assert.equal(F.settle({ status: 'ok', raws: [1, 2, 3, 4] }, prev).status, 'ok');
  assert.equal(F.worst(['ok', 'unconfigured']), 'ok');
  assert.equal(F.worst(['ok', 'error']), 'degraded');
  assert.equal(F.worst(['error', 'error']), 'error');
});

test('model: extractMeta, inferType, caseKey', () => {
  const m = M.extractMeta('<html><head><meta content="一句话" name="description"><title>示例客户丁 &middot; 合规 POC</title></head>');
  assert.deepEqual(m, { title: '示例客户丁 · 合规 POC', desc: '一句话' });
  assert.equal(M.extractMeta('<h1>只有<b>标题</b></h1>').title, '只有 标题');
  assert.equal(M.inferType('示例客户丁 · 合规风险清单 POC 方案'), 'POC');
  assert.equal(M.inferType('示例客户辛科技技术交流'), '技术沙龙');
  assert.equal(M.inferType('会前谈参'), '谈参');
  assert.equal(M.inferType('随便看看'), '其他');
  assert.equal(M.caseKey('Qilu-Pharma_Part3 v8'), 'qilupharmapart3v8');
});

test('model query API: filters, keyword AND, sort, stats, shareUrl', () => {
  const cs = [
    { title: 'B 方案', type: '方案', cust: '示例客户丁', srcs: ['oss'], links: [{ scope: '对外', url: 'https://pub/b' }], updatedAt: '2026-09-01T00:00:00Z' },
    { title: 'A 培训', type: '培训', cust: '', srcs: ['code'], links: [{ scope: '内网', url: 'https://in/a' }], updatedAt: '2026-10-01T00:00:00Z', pages: [{ title: 'MCP 手册' }] }
  ];
  assert.deepEqual(M.query(cs, {}).map(c => c.title), ['A 培训', 'B 方案']);
  assert.deepEqual(M.query(cs, { sort: 'title' }).map(c => c.title), ['A 培训', 'B 方案']);
  assert.equal(M.query(cs, { src: 'oss' }).length, 1);
  assert.equal(M.query(cs, { scope: '内网' })[0].title, 'A 培训');
  assert.equal(M.query(cs, { q: 'mcp 培训' }).length, 1);
  assert.equal(M.query(cs, { q: 'mcp 方案' }).length, 0);
  assert.equal(M.byCustomer(cs, '示例客户丁').length, 1);
  const st = M.stats(cs, Date.parse('2026-10-11T00:00:00Z'));
  assert.deepEqual([st.total, st.customers, st.recent30, st.bySrc.oss, st.byScope['内网']], [2, 1, 1, 1, 1]);
  assert.equal(M.shareUrl(cs[0]), 'https://pub/b');
  assert.equal(M.shareUrl(cs[1]), '', '内网链接不可对客');
});

test('videos：本地挂载扫描进快照——token 代替真实路径，内部字段（abs / mount）不落快照', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cases-vid-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const w = (rel, n) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), Buffer.alloc(n || 128, 1)); };
  w('set_a/演示_视频.mp4', 512);
  w('set_a/sub/第二集.MOV', 256);
  w('loose.webm', 64);
  const sv = await F.fetchVideos({ videos: { dirs: [root], ossPrefix: '' }, oss: {} }, [], { status: 'unconfigured' });
  assert.equal(sv.status, 'ok');
  assert.equal(sv.raws.length, 3);
  const one = sv.raws.find(r => r.file === 'set_a/演示_视频.mp4');
  assert.equal(one.title, '演示 视频');
  assert.equal(one.group, 'set_a');
  assert.equal(one.dur, null, '假 mp4 解析不出时长为 null，不炸刷新');

  const snap = F.videosSnap(Object.assign({ at: 'T1' }, sv));
  assert.equal(snap.count, 3);
  assert.equal(snap.at, 'T1');
  assert.deepEqual(Object.fromEntries(snap.groups.map(g => [g.name, g.count])), { set_a: 2, 未分组: 1 });
  snap.items.forEach(i => {
    assert.match(i.url, /^\/media\/video\/[0-9a-f]{12}$/);
    assert.equal(i.abs, undefined);
    assert.equal(i.mount, undefined);
    assert.equal(i.dirReal, undefined);
    assert.equal(i.oss, undefined, '未交叉到 OSS 时不带对外链接');
  });
});

test('videosSnap：unconfigured 短接；oss 只透出 share/open；错误态保留 note', () => {
  const un = F.videosSnap({ status: 'unconfigured', note: '未配置 videos.dirs', raws: [] });
  assert.deepEqual(un, { status: 'unconfigured', note: '未配置 videos.dirs', count: 0, at: '', groups: [], items: [] });

  const snap = F.videosSnap({
    status: 'degraded', note: '不可读目录：/gone', at: 'T2',
    raws: [{
      token: 'abcdef123456', group: 'g', title: 't', file: 'g/t.mp4', ext: '.mp4', size: 9, dur: 12,
      mtime: '2026-10-25T00:00:00+08:00', abs: '/secret/abs.mp4', dirReal: '/secret', mount: 'm',
      oss: { share: 'https://pub/t.mp4', open: 'https://oss/t.mp4', extra: 'x' }
    }]
  });
  assert.equal(snap.status, 'degraded');
  assert.equal(snap.note, '不可读目录：/gone');
  assert.deepEqual(snap.items[0], {
    id: 'abcdef123456', group: 'g', title: 't', file: 'g/t.mp4', ext: '.mp4', size: 9, dur: 12,
    mtime: '2026-10-25T00:00:00+08:00', url: '/media/video/abcdef123456',
    oss: { share: 'https://pub/t.mp4', open: 'https://oss/t.mp4' }
  });
});

test('fetchVideos：未配置 / 目录全不可读的口径（不产生假数据）', async () => {
  const un = await F.fetchVideos({ videos: null }, [], { status: 'unconfigured' });
  assert.deepEqual(un, { status: 'unconfigured', note: '未配置 videos.dirs', raws: [] });
  const bad = await F.fetchVideos({ videos: { dirs: ['/definitely/not/here'] } }, [], { status: 'error' });
  assert.equal(bad.status, 'error');
  assert.match(bad.note, /不可读/);
  assert.equal(bad.raws.length, 0);
});

test('fetchLocal：pages 下本机挂载——一级 unit、标题取 <title>、链接相对 pages 且不对客', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cases-local-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const w = (rel, body) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), body); };
  w('deck/index.html', '<html><head><title>数据链路 · 架构</title><meta name="description" content="一页看懂"></head></html>');
  w('deck/p2.html', '<html><head><title>第二页</title></head></html>');
  w('notes.html', '<html><head><title>笔记</title></head></html>');
  w('assets/tpl.html', '<html><head><title>模板</title></head></html>');
  w('deck/readme.md', 'x');
  const r = await F.fetchLocal({ local: { dirs: [root], exclude: [] } }, {}, new Set());
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.raws.map(x => x.name).sort(), ['deck', 'notes'], '静态资源目录不算案例，非 html 忽略');
  const deck = r.raws.find(x => x.name === 'deck');
  assert.equal(deck.title, '数据链路 · 架构');
  assert.equal(deck.desc, '一页看懂');
  assert.deepEqual(deck.pages.map(p => p.title), ['第二页']);
  assert.equal(deck.link.scope, '本机');
  assert.match(deck.link.url, /deck\/index\.html$/);
  assert.equal(deck.updatedBasis, 'file');
  assert.ok(r.raws.every(x => x.link.scope === '本机'), '本机渠道不产生对外链接');
});

test('fetchLocal：未配置 / 目录不可读 / 目录内无 html 的口径', async () => {
  assert.equal((await F.fetchLocal({ local: null }, {}, new Set())).status, 'unconfigured');
  const bad = await F.fetchLocal({ local: { dirs: ['/definitely/not/here'] } }, {}, new Set());
  assert.equal(bad.status, 'error');
  assert.match(bad.note, /不可读/);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cases-local-empty-'));
  try {
    fs.writeFileSync(path.join(root, 'a.md'), 'x');
    const empty = await F.fetchLocal({ local: { dirs: [root] } }, {}, new Set());
    assert.equal(empty.status, 'error');
    assert.match(empty.note, /无 html/);
    assert.equal(empty.raws.length, 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('mergeCases：本机渠道排在最后——与已发布渠道同名合并时入口仍走对外', () => {
  assert.deepEqual(M.SOURCES.local, { name: '本机', scope: '本机' });
  const cases = F.mergeCases([
    raw({ key: 'arch', name: 'arch', src: 'local', title: '数据链路 架构', updatedAt: '2026-10-28' }),
    raw({ key: 'arch', name: 'arch', src: 'oss', title: '数据链路 架构', updatedAt: '2026-01-01' })
  ]);
  assert.equal(cases.length, 1);
  assert.deepEqual(cases[0].srcs, ['oss', 'local']);
  assert.equal(cases[0].entry.src, 'oss');
});
