'use strict';

/* 我的学习（assets/models/learn-model.js + assets/data/learn-books.js + pages/learn.html）：
 * 纯逻辑负责状态归一化、节点进度、书签笔记增删改、统计与导出；页面只做渲染与交互。
 * 这里锁四件事：书目契约、脏状态收敛、跨书状态不被误删、导航/插件/滚动接线。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const MODEL = require('../assets/models/learn-model.js');
const P = require('./_pages');

function loadData() {
  const sandbox = { window: {} };
  vm.runInNewContext(read('assets/data/learn-books.js'), sandbox, { filename: 'assets/data/learn-books.js' });
  return sandbox.window.__SA_LEARN__;
}
const DATA = loadData();
const BOOKS = DATA.books;
const book = id => BOOKS.find(b => b.id === id);
const at = (d) => new Date(d).toISOString();

test('书目契约：FY27 三本书、方向唯一、阅读节点可用', () => {
  assert.equal(DATA.goal.period, 'FY27');
  assert.equal(DATA.goal.kr, 'KR2');
  assert.equal(BOOKS.length, 3, '今年应读三本书');
  assert.equal(new Set(BOOKS.map(b => b.id)).size, 3, '书目 id 不可重复');
  assert.deepEqual(Array.from(BOOKS, b => b.dir),
    ['AI Agent 架构', '工业软件 / 数字孪生', '技术管理'], '三个方向各一本');
  for (const b of BOOKS) {
    assert.ok(b.title && b.author && b.pub && b.link, b.id + '：缺书名 / 作者 / 出版信息 / 书目链接');
    assert.ok(Array.isArray(b.nodes) && b.nodes.length >= 5, b.id + '：阅读节点过少');
    for (const n of b.nodes) assert.ok(n.t && n.d, b.id + '：节点缺标题或说明');
  }
  assert.ok(BOOKS.every(b => /^assets\/books\/[a-z0-9-]+\.pdf$/.test(b.file || '')), '三本书都应指向 assets/books 随包 PDF');
});

test('normalizeState：脏数据收敛、悬空引用剔除、节点越界丢弃', () => {
  const good = book('agent-arch');
  const raw = {
    v: 99,
    books: {
      'agent-arch': { done: [0, 0, 1, 999, -1, '2'], page: '42', at: '2026-11-01T10:00:00Z' },
      nope: { done: [0], page: 5, at: at('2026-11-01') }
    },
    marks: [
      { id: 'a', bookId: 'agent-arch', type: 'bookmark', node: 1, page: '42', quote: ' 原文 ', at: at('2026-11-02') },
      { id: 'b', bookId: 'nope', type: 'note', text: '悬空书', at: at('2026-11-03') },
      { id: 'c', bookId: 'agent-arch', type: 'note', text: '   ', at: at('2026-11-04') },
      { id: 'd', bookId: 'agent-arch', type: 'bookmark', node: 999, page: '', quote: '', text: '' }
    ]
  };
  const st = MODEL.normalizeState(raw, BOOKS);
  assert.equal(st.v, 1);
  assert.deepEqual(st.books['agent-arch'].done, [0, 1, 2], '去重、丢越界、数字字符串收敛');
  assert.equal(st.books['agent-arch'].page, 42, '页码转数字');
  assert.equal(st.books.nope, undefined, '不存在的书目整段丢弃');
  assert.deepEqual(st.marks.map(m => m.id), ['a'], '悬空 / 空笔记 / 空书签全部剔除');
  assert.equal(st.marks[0].quote, '原文', '首尾空白应清洗');
  assert.deepEqual(MODEL.normalizeState(st, BOOKS), st, '归一化应幂等');

  const empty = MODEL.normalizeState(null, BOOKS);
  assert.deepEqual(empty, { v: 1, books: {}, marks: [] });
  assert.equal(MODEL.bookState(empty, good.id).page, 0);
});

test('progressOf / statusOf：按已勾节点计算，页码与书签也算在读', () => {
  const b = book('agent-arch');
  assert.equal(MODEL.progressOf(b, { done: [] }), 0);
  assert.equal(MODEL.progressOf(b, { done: [0, 1] }), Math.round(2 / b.nodes.length * 100));
  assert.equal(MODEL.statusOf(b, { done: [] }, false), 'unread');
  assert.equal(MODEL.statusOf(b, { done: [0] }, false), 'reading');
  assert.equal(MODEL.statusOf(b, { done: [], page: 10 }, false), 'reading');
  assert.equal(MODEL.statusOf(b, { done: [], page: 0 }, true), 'reading');
  const all = b.nodes.map((_, i) => i);
  assert.equal(MODEL.progressOf(b, { done: all }), 100);
  assert.equal(MODEL.statusOf(b, { done: all }, false), 'done');
});

test('节点与页码变更：保留其它书的状态与全部书签', () => {
  const a = book('agent-arch'), d = book('digital-twin');
  let st = MODEL.emptyState();
  st = MODEL.toggleNode(st, a, 0, new Date('2026-11-01T10:00:00Z'), BOOKS);
  st = MODEL.toggleNode(st, a, 2, new Date('2026-11-01T11:00:00Z'), BOOKS);
  st = MODEL.setPage(st, d, 88, new Date('2026-11-01T12:00:00Z'), BOOKS);
  st = MODEL.addMark(st, MODEL.makeMark({ bookId: a.id, type: 'note', text: '跨书保留' }, new Date('2026-11-01T13:00:00Z')), BOOKS);

  st = MODEL.toggleNode(st, a, 0, new Date('2026-11-02T10:00:00Z'), BOOKS);
  assert.deepEqual(st.books[a.id].done, [2], '再次点击取消该节点');
  assert.equal(st.books[d.id].page, 88, '改一本书不应丢另一本的进度');
  assert.equal(st.marks.length, 1, '改进度不应丢书签 / 笔记');

  st = MODEL.setAllNodes(st, a, true, new Date('2026-11-02T11:00:00Z'), BOOKS);
  assert.equal(MODEL.progressOf(a, st.books[a.id]), 100);
  st = MODEL.setAllNodes(st, a, false, new Date('2026-11-02T12:00:00Z'), BOOKS);
  assert.equal(MODEL.progressOf(a, st.books[a.id]), 0);
  assert.equal(st.books[d.id].page, 88, '整本勾选 / 取消同样不影响其它书');
});

test('书签与笔记：新增校验、改 id 不变、删除只删目标', () => {
  const b = book('tech-leadership');
  let st = MODEL.emptyState();
  const mk = (type, extra, t) => MODEL.makeMark(Object.assign({ bookId: b.id, type }, extra), new Date(t), () => 0.5);

  st = MODEL.addMark(st, mk('bookmark', { node: 1, page: '42', quote: '原文', text: '备注' }, '2026-11-01T10:00:00Z'), BOOKS);
  st = MODEL.addMark(st, mk('note', { text: '一条笔记' }, '2026-11-01T11:00:00Z'), BOOKS);
  st = MODEL.addMark(st, mk('bookmark', {}, '2026-11-01T12:00:00Z'), BOOKS);
  st = MODEL.addMark(st, mk('note', {}, '2026-11-01T13:00:00Z'), BOOKS);
  st = MODEL.addMark(st, MODEL.makeMark({ bookId: 'nope', type: 'note', text: '不存在的书' }, new Date('2026-11-01T14:00:00Z')), BOOKS);
  assert.equal(st.marks.length, 2, '空书签 / 空笔记 / 未知书均应拒绝');
  assert.equal(MODEL.marksOf(st, b.id, 'bookmark').length, 1);
  assert.equal(MODEL.marksOf(st, b.id, 'note').length, 1);

  const id = st.marks.find(m => m.type === 'note').id;
  st = MODEL.updateMark(st, id, { text: '改过的笔记', page: '7', at: at('2026-11-03') }, BOOKS);
  const edited = st.marks.find(m => m.id === id);
  assert.equal(edited.id, id, '编辑不应换 id');
  assert.equal(edited.text, '改过的笔记');
  assert.equal(edited.page, '7');
  assert.equal(edited.at, at('2026-11-03'));

  st = MODEL.removeMark(st, id, BOOKS);
  assert.equal(st.marks.length, 1);
  assert.equal(st.marks[0].type, 'bookmark');
});

test('阅读位置：EPUB 章内比例、PDF 页码同步、书签 loc 独立于页码', () => {
  const b = book('agent-arch');
  let st = MODEL.emptyState();
  st = MODEL.setPosition(st, b, { kind: 'epub', chapter: 4, ratio: 0.37 }, new Date('2026-11-05T10:00:00Z'), BOOKS);
  assert.deepEqual(st.books[b.id].pos,
    { kind: 'epub', chapter: 4, ratio: 0.37, page: 0, at: at('2026-11-05T10:00:00Z') });
  assert.equal(MODEL.posLabel(st.books[b.id].pos), '第 5 章 · 37%');
  assert.equal(st.books[b.id].page, 0, 'EPUB 位置不应写数字页码');

  st = MODEL.setPosition(st, b, { kind: 'pdf', page: '88', chapter: 'x', ratio: 5 }, new Date('2026-11-06T10:00:00Z'), BOOKS);
  assert.equal(st.books[b.id].pos.page, 88);
  assert.equal(st.books[b.id].pos.ratio, 1, '章内比例收敛到 0..1');
  assert.equal(st.books[b.id].page, 88, 'PDF 位置应同步页码');
  assert.equal(MODEL.posLabel(st.books[b.id].pos), 'p.88');
  assert.equal(MODEL.normalizePos({ kind: 'pdf', page: 0 }), null, 'PDF 没有页码视为无效位置');
  assert.equal(MODEL.normalizePos({ kind: 'txt' }), null, '未知类型视为无效位置');
  assert.deepEqual(MODEL.setPosition(st, b, null, new Date('2026-11-07T10:00:00Z'), BOOKS), st, '无效位置不改状态');

  st = MODEL.setPosition(st, b, { kind: 'epub', chapter: 4, ratio: 0.37 }, new Date('2026-11-07T10:00:00Z'), BOOKS);
  st = MODEL.addMark(st, MODEL.makeMark(
    { bookId: b.id, type: 'bookmark', page: '', loc: '第 5 章 · 37%', quote: '关键' },
    new Date('2026-11-07T10:00:00Z')), BOOKS);
  assert.equal(st.marks.length, 1, '只有章内位置也应算有效书签');
  assert.equal(st.marks[0].loc, '第 5 章 · 37%');
  const md = MODEL.exportMarkdown(DATA, st, new Date('2026-11-10T10:00:00Z'));
  assert.match(md, /读到 第 5 章 · 37%/);
  assert.match(md, /第 5 章 · 37%：「关键」/);
  const json = JSON.parse(MODEL.exportJson(DATA, st, new Date('2026-11-10T10:00:00Z')));
  assert.equal(json.state.books[b.id].pos.kind, 'epub');
  assert.equal(json.state.marks[0].loc, '第 5 章 · 37%');
});

test('重排正文位置与划线：text 位置同步页码，划线必须有原文、可随导出保留', () => {
  const b = book('agent-arch');
  let st = MODEL.emptyState();
  st = MODEL.setPosition(st, b, { kind: 'text', chapter: 6, ratio: 0.42, page: 233 }, new Date('2026-11-08T10:00:00Z'), BOOKS);
  assert.equal(st.books[b.id].pos.kind, 'text');
  assert.equal(st.books[b.id].pos.ratio, 0.42);
  assert.equal(st.books[b.id].page, 233, '重排正文位置应同步估算页码');
  assert.equal(MODEL.posLabel(st.books[b.id].pos), '第 7 章 · 42%');

  st = MODEL.addMark(st, MODEL.makeMark(
    { bookId: b.id, type: 'highlight', quote: '关键句', chapter: 6, block: 12, page: '233' },
    new Date('2026-11-08T11:00:00Z'), () => 0.5), BOOKS);
  assert.equal(st.marks.length, 1);
  assert.equal(st.marks[0].type, 'highlight');
  assert.equal(st.marks[0].chapter, 6, '划线要记住章节');
  assert.equal(st.marks[0].block, 12, '划线要记住段落序号');
  st = MODEL.addMark(st, MODEL.makeMark({ bookId: b.id, type: 'highlight', quote: '   ' },
    new Date('2026-11-08T12:00:00Z')), BOOKS);
  assert.equal(MODEL.marksOf(st, b.id, 'highlight').length, 1, '没有原文的划线应拒绝');
  assert.equal(MODEL.stats(BOOKS, st).highlights, 1);
  assert.equal(MODEL.stats(BOOKS, st).notes, 0, '划线不计入想法');

  const md = MODEL.exportMarkdown(DATA, st, new Date('2026-11-10T10:00:00Z'));
  assert.match(md, /平均进度 \d+% · 书签 0 条 · 划线 1 条 · 想法 0 条/);
  assert.match(md, /### 划线/);
  assert.match(md, /第 7 章 · p\.233：「关键句」/);

  const json = JSON.parse(MODEL.exportJson(DATA, st, new Date('2026-11-10T10:00:00Z')));
  assert.equal(json.state.marks[0].block, 12, 'JSON 导出保留段落定位');
  assert.equal(json.state.marks[0].chapter, 6);
});

test('stats / continueBook：计数、平均进度与「继续阅读」选择', () => {
  const [a, d] = BOOKS;
  let st = MODEL.emptyState();
  st = MODEL.setAllNodes(st, a, true, new Date('2026-11-01T10:00:00Z'), BOOKS);
  st = MODEL.setPage(st, d, 30, new Date('2026-11-03T10:00:00Z'), BOOKS);
  st = MODEL.addMark(st, MODEL.makeMark({ bookId: d.id, type: 'bookmark', node: 0, page: '30' }, new Date('2026-11-04T10:00:00Z')), BOOKS);

  const s = MODEL.stats(BOOKS, st);
  assert.equal(s.total, 3);
  assert.equal(s.done, 1);
  assert.equal(s.reading, 1);
  assert.equal(s.unread, 1);
  assert.equal(s.bookmarks, 1);
  assert.equal(s.notes, 0);
  assert.equal(s.highlights, 0);
  assert.equal(s.avgPct, Math.round((100 + 0 + 0) / 3));
  assert.equal(s.lastAt, at('2026-11-04T10:00:00Z'), '最近动作取书目状态与书签的较晚者');

  assert.equal(MODEL.continueBook(BOOKS, st).book.id, d.id, '优先最近的在读本');
  st = MODEL.emptyState();
  st = MODEL.toggleNode(st, a, 0, new Date('2026-11-01T10:00:00Z'), BOOKS);
  assert.equal(MODEL.continueBook(BOOKS, st).book.id, a.id);
  st = MODEL.emptyState();
  assert.equal(MODEL.continueBook(BOOKS, st).book.id, a.id, '全未读时回落到第一本');
  assert.equal(MODEL.continueBook([], st), null);
});

test('导出：Markdown 带目标 / 节点 / 书签 / 笔记；JSON 只含归一化状态', () => {
  const b = BOOKS[0];
  let st = MODEL.emptyState();
  st = MODEL.toggleNode(st, b, 0, new Date('2026-11-01T10:00:00Z'), BOOKS);
  st = MODEL.addMark(st, MODEL.makeMark({ bookId: b.id, type: 'bookmark', node: 1, page: '42', quote: '关键句' }, new Date('2026-11-02T10:00:00Z')), BOOKS);
  st = MODEL.addMark(st, MODEL.makeMark({ bookId: b.id, type: 'note', text: '对客可用' }, new Date('2026-11-03T10:00:00Z')), BOOKS);

  const md = MODEL.exportMarkdown(DATA, st, new Date('2026-11-10T10:00:00Z'));
  assert.match(md, /^# 我的学习 · FY27 读书 3 本/);
  assert.match(md, /已读 0\/3 本 · 平均进度 \d+% · 书签 1 条 · 划线 0 条 · 想法 1 条/);
  assert.match(md, /- \[x\] 提示链与任务分解/, '已勾节点应打 x');
  assert.match(md, /### 书签/);
  assert.match(md, /p\.42/);
  assert.match(md, /「关键句」/);
  assert.match(md, /### 想法/);
  assert.match(md, /对客可用/);
  for (const x of BOOKS) assert.ok(md.includes(x.title), '三本书都应出现在导出中');

  const json = JSON.parse(MODEL.exportJson(DATA, st, new Date('2026-11-10T10:00:00Z')));
  assert.equal(json.kind, 'learn');
  assert.equal(json.exportedAt, at('2026-11-10T10:00:00Z'));
  assert.equal(json.books.length, 3);
  assert.deepEqual(json.state.marks.map(m => m.id), st.marks.map(m => m.id).sort().reverse(), 'JSON 里状态已归一化');

  const dirty = MODEL.exportJson(DATA, { books: { nope: { done: [0] } }, marks: [] }, new Date('2026-11-10T10:00:00Z'));
  assert.deepEqual(JSON.parse(dirty).state, { v: 1, books: {}, marks: [] }, '导出同样剔除悬空数据');
});

test('页面接线：导航归属目标战略、插件一对一、滚动与数据脚本就位', () => {
  const catalog = Object.values(require('fs').readdirSync(path.join(__dirname, '..', 'plugins')))
    .map(d => path.join(__dirname, '..', 'plugins', d, 'plugin.json'))
    .filter(fs.existsSync)
    .map(f => JSON.parse(fs.readFileSync(f, 'utf8')));
  const learnPack = catalog.filter(m => (m.pages || []).some(p => p.id === 'learn'))[0];
  assert.ok(learnPack, '插件包应声明 learn 页');
  const learnPage = learnPack.pages.filter(p => p.id === 'learn')[0];
  assert.equal(learnPage.file, 'learn.html');
  assert.equal(learnPage.module, 'goal', 'learn 归属目标战略域');

  const plugins = read('assets/models/plugins-model.js');
  assert.match(plugins, /\{ id: 'learn', core: false, guide: null, d: '/, '插件注册表应一对一登记 learn');
  assert.match(plugins, /核心页|core: true/, '核心插件标记仍在');

  const css = read('assets/css/app.css');
  /* 学习页跟随全站滚动口径：新壳层默认整页流式（仅 ask/agents/agentloop 锁视口）；
   * 旧壳层则显式登记 learn。两种口径都算就位，避免与并行中的壳层改造互相绑死。 */
  const knowsLearn = /\[data-page="learn"\]/.test(css)
    || /body:is\(\[data-page="ask"\],\[data-page="agents"\],\[data-page="agentloop"\]\) \.main\{/.test(css);
  assert.ok(knowsLearn, 'learn 页应走整页滚动，不被一屏壳锁死');

  const html = P.readPage('learn');
  assert.match(html, /<body data-page="learn">/);
  assert.match(html, /\.\.\/assets\/css\/learn\.css/);
  assert.match(html, /\.\.\/assets\/data\/learn-books\.js/, '静态书目数据应随页加载');
  const modelAt = html.indexOf('../assets/models/learn-model.js');
  const pageAt = html.indexOf('/assets/pages/learn.js');
  assert.ok(modelAt > 0 && pageAt > modelAt, '纯逻辑模型须先于页面脚本加载');

  const page = P.readPageJs('learn');
  assert.match(page, /S\.userKey\(KEY\)/, '个人数据按用户隔离');
  assert.match(page, /sa\.learn/);
  assert.match(page, /esc\(safeUrl\(b\.link\)\)/, '书目外链必须经 safeUrl');
  assert.match(page, /data-ln-open/);
  assert.match(page, /data-ln-form/);
  assert.match(page, /function importBundled/, '随包电子书应有自动导入路径');
  assert.match(page, /function bookUrl/, '随包路径须按文档基准解析到站点根');
  assert.match(page, /fetch\(bookUrl\(b\.file\)\)/);
  assert.match(page, /isPdfMagic/, '随包文件载入前须校验 PDF 魔数');
});
