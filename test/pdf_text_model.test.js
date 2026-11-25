'use strict';
/* PDF 文本重排纯逻辑：行重建 / 页眉页脚 / 段落合并 / 章节切分 / 检索 */
const test = require('node:test');
const assert = require('node:assert');
const M = require('../assets/models/pdf-text-model.js');

function it(s, x, y, o) {
  return Object.assign({ s: s, x: x, y: y, w: String(s).length * 10, size: 10 }, o || {});
}

test('行重建：按基线聚行、按 x 排序、中文不补空格', () => {
  const lines = M.pageLines({ index: 0, items: [
    it('第一段', 40, 720),
    it('右侧', 300, 720),
    it('第二段', 40, 700)
  ] });
  assert.strictEqual(lines.length, 2);
  assert.strictEqual(lines[0].text, '第一段右侧');
  assert.strictEqual(lines[1].text, '第二段');
});

test('行重建：西文按字距补空格', () => {
  const lines = M.pageLines({ index: 0, items: [
    it('Hello', 40, 700, { w: 45 }),
    it('world', 100, 700, { w: 45 })
  ] });
  assert.strictEqual(lines[0].text, 'Hello world');
});

test('行重建：item 自带边界空格、大字紧字距都不丢词间空格', () => {
  const hinted = M.pageLines({ index: 0, items: [
    it('THE ', 40, 700, { w: 60, size: 30 }),
    it('Startup', 100, 700, { w: 90, size: 30 })
  ] });
  assert.strictEqual(hinted[0].text, 'THE Startup', '尾部空格被归一化削掉后仍应补空格');

  const tight = M.pageLines({ index: 0, items: [
    it('Startup', 40, 700, { w: 100, size: 30 }),
    it('Handbook', 144, 700, { w: 90, size: 30 })
  ] });
  assert.strictEqual(tight[0].text, 'Startup Handbook', '30px 标题 gap=4 应算词间距');

  const cjk = M.pageLines({ index: 0, items: [
    it('中文 ', 40, 700, { w: 20, size: 10 }),
    it('正文', 62, 700, { w: 20, size: 10 })
  ] });
  assert.strictEqual(cjk[0].text, '中文正文', '中文边界空白不插空格');
});

test('行重建：逐字排字的封面标题只按词界断词', () => {
  const items = [];
  let x = 40;
  for (const ch of 'THE STARTUP') {
    if (ch === ' ') { x += 27; continue; }
    items.push(it(ch, x, 700, { w: 14, size: 30 }));
    x += 17;
  }
  const lines = M.pageLines({ index: 0, items: items });
  assert.strictEqual(lines[0].text, 'THE STARTUP', '逐字字距不应把词拆成单字');

  const withTrail = [];
  x = 40;
  for (const ch of 'THE STARTUP') {
    if (ch === ' ') { x += 27; continue; }
    withTrail.push(it(ch + ' ', x, 700, { w: 14, size: 30 }));
    x += 17;
  }
  const lines2 = M.pageLines({ index: 0, items: withTrail });
  assert.strictEqual(lines2[0].text, 'THE STARTUP', '每个字都带尾空格时也只按词界断词');
});

test('页眉页脚与纯页码剔除', () => {
  const pages = [];
  for (let i = 0; i < 8; i++) {
    pages.push({ index: i, items: [
      it('Agentic Design Patterns', 40, 800),
      it('第一章 正文第 ' + (i + 1) + ' 页的内容', 40, 700),
      it(String(i + 1), 300, 40)
    ] });
  }
  const cleaned = M.stripRunning(pages);
  assert.deepStrictEqual(cleaned[0].lines.map(l => l.text), ['第一章 正文第 1 页的内容']);
  assert.deepStrictEqual(cleaned[7].lines.map(l => l.text), ['第一章 正文第 8 页的内容']);
});

test('段落合并：行尾连字符还原，段间距切段', () => {
  const pages = [{ index: 0, items: [
    it('This is a long sen-', 40, 700, { w: 150 }),
    it('tence that continues here.', 40, 686, { w: 200 }),
    it('Second paragraph starts.', 40, 640, { w: 200 })
  ] }];
  const book = M.buildTextBook({ pages: pages, outline: [] });
  const blocks = book.chapters[0].blocks;
  assert.strictEqual(blocks[0].type, 'p');
  assert.strictEqual(blocks[0].text, 'This is a long sentence that continues here.');
  assert.strictEqual(blocks[1].text, 'Second paragraph starts.');
});

test('标题识别：大字号成 h1 并切章，中等字号章节词成 h2', () => {
  const items = [];
  for (let i = 0; i < 8; i++) items.push(it('正文内容正文内容正文内容正文内容', 40, 760 - i * 16, { size: 10 }));
  items.push(it('Chapter 1', 40, 620, { size: 18 }));
  for (let i = 0; i < 8; i++) items.push(it('第二章正文内容正文内容正文内容', 40, 590 - i * 16, { size: 10 }));
  items.push(it('Chapter 2', 40, 440, { size: 18 }));
  for (let i = 0; i < 6; i++) items.push(it('第二章正文内容正文内容正文内容', 40, 410 - i * 16, { size: 10 }));
  const book = M.buildTextBook({ pages: [{ index: 0, items: items }], outline: [] });
  const all = book.chapters.reduce((a, c) => a.concat(c.blocks), []);
  assert.ok(all.filter(b => b.type === 'h1').length >= 2, '大字号应识别为 h1');
  assert.strictEqual(book.chapters.length, 3, '首个 h1 之前另立开篇，其后按 h1 切章');
  assert.strictEqual(book.chapters[1].title, 'Chapter 1');
  assert.strictEqual(book.chapters[2].title, 'Chapter 2');
});

test('章节切分：封面碎章并入正文，不占目录', () => {
  const items = [];
  items.push(it('THE STARTUP', 40, 760, { size: 34, w: 260 }));
  items.push(it("CTO'S HANDBOOK", 40, 720, { size: 34, w: 300 }));
  items.push(it('ZACH GOLDBERG', 40, 680, { size: 24, w: 200 }));
  items.push(it('Chapter 1', 40, 620, { size: 18 }));
  for (let i = 0; i < 8; i++) items.push(it('第一章正文内容正文内容正文内容', 40, 590 - i * 16, { size: 10 }));
  items.push(it('Chapter 2', 40, 440, { size: 18 }));
  for (let i = 0; i < 8; i++) items.push(it('第二章正文内容正文内容正文内容', 40, 410 - i * 16, { size: 10 }));

  const book = M.buildTextBook({ pages: [{ index: 0, items: items }], outline: [] });
  assert.strictEqual(book.v, 3, '重排结果带版本号，旧缓存据此失效');
  assert.deepStrictEqual(book.chapters.map(c => c.title), ['开篇', 'Chapter 1', 'Chapter 2'],
    '没有正文的封面大字收进开篇，不单独成章');
  assert.match(book.chapters[0].blocks[0].text, /STARTUP/, '封面文字仍保留在开篇正文里');
  assert.deepStrictEqual(book.chapters[0].blocks.map(b => b.type), ['h1', 'h2'],
    '封面只有首行当章标题，其余大字降为节标题');
});

test('章节切分：目录过碎时只按编号章节切，节标题降为 h2', () => {
  const items = [];
  let y = 780;
  const push = (t, s) => { items.push(it(t, 40, y, { size: s })); y -= 26; };
  const body = () => { for (let i = 0; i < 6; i++) push('正文内容正文内容正文内容正文内容', 10); };
  for (let c = 1; c <= 3; c++) {
    push('Chapter ' + c + ': Part ' + c, 20);
    body();
    push('Section A of ' + c, 20);
    body();
    push('Section B of ' + c, 20);
    body();
  }
  const book = M.buildTextBook({ pages: [{ index: 0, items: items }], outline: [] });
  assert.deepStrictEqual(book.chapters.map(c => c.title),
    ['Chapter 1: Part 1', 'Chapter 2: Part 2', 'Chapter 3: Part 3'], '编号章节之外不另开章');
  const types = book.chapters[1].blocks.map(b => b.type);
  assert.strictEqual(types.indexOf('h1'), 0, '章内节标题不再是 h1');
  assert.ok(types.indexOf('h2') > 0, '节标题降为 h2');
});

test('章节切分：折行的标题并回一个块', () => {
  const items = [
    it('Digital Twins', 40, 760, { size: 26 }),
    it('in Industry', 40, 730, { size: 26 })
  ];
  for (let i = 0; i < 6; i++) items.push(it('正文内容正文内容正文内容正文内容', 40, 690 - i * 16, { size: 10 }));
  const book = M.buildTextBook({ pages: [{ index: 0, items: items }], outline: [] });
  const heads = book.chapters[0].blocks.filter(b => b.type === 'h1');
  assert.deepStrictEqual(heads.map(b => b.text), ['Digital Twins in Industry']);
});

test('章节切分：有 PDF 大纲时按大纲页码', () => {
  const pages = [];
  for (let p = 0; p < 30; p++) {
    pages.push({ index: p, items: [it('第 ' + (p + 1) + ' 页正文内容正文内容正文内容', 40, 700)] });
  }
  const book = M.buildTextBook({ pages: pages, outline: [
    { title: '第一章', page: 0 },
    { title: '第二章', page: 10 },
    { title: '第三章', page: 20 }
  ] });
  assert.deepStrictEqual(book.chapters.map(c => c.title), ['第一章', '第二章', '第三章']);
  assert.strictEqual(book.chapters[1].page, 10);
  assert.strictEqual(book.chapters[2].page, 20);
});

test('章节切分：无大纲无标题时按页数兜底', () => {
  const pages = [];
  for (let p = 0; p < 26; p++) pages.push({ index: p, items: [it('正文内容正文内容正文内容', 40, 700)] });
  const book = M.buildTextBook({ pages: pages, outline: [] });
  assert.strictEqual(book.chapters.length, 3);
  assert.match(book.chapters[0].title, /^第 1–12 页$/);
  assert.strictEqual(book.chapters[1].page, 12);
});

test('全文检索：命中章节与块并带上下文', () => {
  const pages = [
    { index: 0, items: [it('数字孪生的核心是实时映射与仿真。', 40, 700)] },
    { index: 1, items: [it('工业场景里，数字孪生要和产线数据打通。', 40, 700)] }
  ];
  const book = M.buildTextBook({ pages: pages, outline: [] });
  const hits = M.search(book, '数字孪生');
  assert.strictEqual(hits.length, 2);
  assert.strictEqual(typeof hits[0].chapter, 'number');
  assert.ok(hits[0].text.indexOf('数字孪生') >= 0);
});
