'use strict';

/* 电子书（assets/models/ebook-model.js + assets/components/ebook-reader.js + pages/learn.html）：
 * EPUB = ZIP + OPF，解析层不依赖 DOM。这里锁四件事：
 * 自研 ZIP 目录解析（store / deflate / UTF-8 名）、container → OPF → spine / 目录、
 * 路径归一与解析边界、阅读器的沙箱与页面接线。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const P = require('./_pages');
const EM = require('../assets/models/ebook-model.js');

function zip(entries) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const raw = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data, 'utf8');
    const method = e.deflate ? 8 : 0;
    const comp = method === 8 ? zlib.deflateRawSync(raw) : raw;
    const name = Buffer.from(e.name, 'utf8');
    const flags = (e.flags || 0) | 0x800;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(0, 10);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, comp);

    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(flags, 8);
    cen.writeUInt16LE(method, 10);
    cen.writeUInt32LE(0, 12);
    cen.writeUInt32LE(0, 16);
    cen.writeUInt32LE(comp.length, 20);
    cen.writeUInt32LE(raw.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt16LE(0, 30);
    cen.writeUInt16LE(0, 32);
    cen.writeUInt16LE(0, 34);
    cen.writeUInt16LE(0, 36);
    cen.writeUInt32LE(0, 38);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, name);
    offset += local.length + name.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat(locals.concat([cd, eocd]));
}

const CONTAINER = '<?xml version="1.0"?><container version="1.0"><rootfiles>'
  + '<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>'
  + '</rootfiles></container>';

const OPF = '<?xml version="1.0"?><package version="3.0"><metadata>'
  + '<dc:title>测试&amp;书</dc:title><dc:creator>某人</dc:creator><dc:language>zh-CN</dc:language>'
  + '</metadata><manifest>'
  + '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'
  + '<item id="c1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>'
  + '<item id="c2" href="text/ch%202.xhtml" media-type="application/xhtml+xml"/>'
  + '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>'
  + '</manifest><spine><itemref idref="c1"/><itemref idref="c2" linear="no"/></spine></package>';

const NAV = '<?xml version="1.0"?><html><body><nav epub:type="toc"><ol>'
  + '<li><a href="text/ch1.xhtml">第一章 &amp; 开篇</a></li>'
  + '<li><a href="text/ch%202.xhtml#s1">第二章</a></li>'
  + '</ol></nav></body></html>';

function epubEntries(extra) {
  return [
    { name: 'mimetype', data: 'application/epub+zip' },
    { name: 'META-INF/container.xml', data: CONTAINER, deflate: true },
    { name: 'OEBPS/content.opf', data: OPF, deflate: true },
    { name: 'OEBPS/nav.xhtml', data: NAV, deflate: true },
    { name: 'OEBPS/text/ch1.xhtml', data: '<html><body><p>第一章正文</p></body></html>', deflate: true },
    { name: 'OEBPS/text/ch 2.xhtml', data: '<html><body><p id="s1">第二章正文</p></body></html>', deflate: true }
  ].concat(extra || []);
}

function epubFile(extra) {
  return zip(epubEntries(extra));
}

test('parseZip：store / deflate 混合、UTF-8 文件名、顺序保留', async () => {
  const file = epubFile();
  const z = await EM.parseZip(file);
  assert.equal(z.encrypted, false);
  assert.equal(z.entries.size, 6);
  assert.equal(z.order.length, 6);
  assert.equal(new TextDecoder().decode(z.entries.get('mimetype')), 'application/epub+zip');
  assert.match(new TextDecoder().decode(z.entries.get('OEBPS/content.opf')), /<package/);
  assert.ok(z.entries.get('OEBPS/text/ch 2.xhtml'), '带空格的文件名应原样保留');
  await assert.rejects(() => EM.parseZip(Buffer.alloc(64, 7)), /不是有效的 EPUB/);
  await assert.rejects(() => EM.parseZip(Buffer.alloc(4)), /文件太小/);
});

test('parseZip：DRM 加密条目与 ZIP64 明确拒绝', async () => {
  const drm = zip(epubEntries().map(e => Object.assign({}, e, { flags: 1 })));
  await assert.rejects(() => EM.parseZip(drm), /DRM/);

  const big = epubFile();
  big.writeUInt16LE(0xffff, big.length - 22 + 10);
  await assert.rejects(() => EM.parseZip(big), /ZIP64/);
});

test('openEpub：元数据、spine 归一、nav 目录与章节正文', async () => {
  const info = await EM.openEpub(await EM.parseZip(epubFile()));
  assert.equal(info.title, '测试&书', '实体应解码');
  assert.equal(info.creator, '某人');
  assert.equal(info.language, 'zh-CN');
  assert.equal(info.opfPath, 'OEBPS/content.opf');
  assert.equal(info.baseDir, 'OEBPS');
  assert.deepEqual(Array.from(info.spine, s => s.path), ['OEBPS/text/ch1.xhtml', 'OEBPS/text/ch 2.xhtml']);
  assert.equal(info.spine[1].linear, false, 'linear=no 应保留');
  assert.deepEqual(Array.from(info.toc, t => [t.label, t.path, t.hash]), [
    ['第一章 & 开篇', 'OEBPS/text/ch1.xhtml', ''],
    ['第二章', 'OEBPS/text/ch 2.xhtml', 's1']
  ]);
  assert.match(EM.chapterText(info, 1), /第二章正文/);
  assert.equal(EM.chapterIndex(info, 'OEBPS/text/ch 2.xhtml'), 1);
  assert.equal(EM.chapterIndex(info, 'nope.xhtml'), -1);
  assert.equal(EM.chapterText(info, 9), '');
});

test('openEpub：无 nav 时回落到 NCX', async () => {
  const opf = OPF.replace(' properties="nav"', '');
  const ncx = '<?xml version="1.0"?><ncx><navMap>'
    + '<navPoint><navLabel><text>第一章</text></navLabel><content src="text/ch1.xhtml"/></navPoint>'
    + '<navPoint><navLabel><text>第二章</text></navLabel><content src="text/ch%202.xhtml#s1"/></navPoint>'
    + '</navMap></ncx>';
  const entries = epubEntries().map(e => {
    if (e.name === 'OEBPS/content.opf') return Object.assign({}, e, { data: opf });
    return e;
  }).concat([{ name: 'OEBPS/toc.ncx', data: ncx, deflate: true }]);
  const info = await EM.openEpub(await EM.parseZip(zip(entries)));
  assert.deepEqual(Array.from(info.toc, t => [t.label, t.path, t.hash]), [
    ['第一章', 'OEBPS/text/ch1.xhtml', ''],
    ['第二章', 'OEBPS/text/ch 2.xhtml', 's1']
  ]);
});

test('openEpub：缺 container / OPF / spine 时报错', async () => {
  await assert.rejects(() => EM.openEpub({ entries: new Map() }), /内容为空/);
  const noContainer = zip([{ name: 'a.txt', data: 'x' }]);
  await assert.rejects(async () => EM.openEpub(await EM.parseZip(noContainer)), /container\.xml/);
  const noOpf = zip([{ name: 'META-INF/container.xml', data: CONTAINER }]);
  await assert.rejects(async () => EM.openEpub(await EM.parseZip(noOpf)), /package 文件不存在/);
  const noSpine = zip([
    { name: 'META-INF/container.xml', data: CONTAINER },
    { name: 'OEBPS/content.opf', data: '<package><manifest><item id="a" href="a.xhtml" media-type="text/html"/></manifest></package>' }
  ]);
  await assert.rejects(async () => EM.openEpub(await EM.parseZip(noSpine)), /没有可读章节/);
});

test('路径归一：相对 / 上级 / 编码 / 锚点 / 首斜杠', () => {
  assert.deepEqual(EM.resolvePath('OEBPS/text', '../images/a.png'), { path: 'OEBPS/images/a.png', hash: '' });
  assert.deepEqual(EM.resolvePath('', 'a/b.html#x'), { path: 'a/b.html', hash: 'x' });
  assert.deepEqual(EM.resolvePath('OEBPS', 'ch%201.xhtml'), { path: 'OEBPS/ch 1.xhtml', hash: '' });
  assert.deepEqual(EM.resolvePath('OEBPS', '/root/a.xhtml?x=1#h'), { path: 'root/a.xhtml', hash: 'h' });
  assert.equal(EM.dirOf('OEBPS/text/a.xhtml'), 'OEBPS/text');
  assert.equal(EM.dirOf('a.xhtml'), '');
});

test('lookupEntry / decodeUtf8 / formatBytes / 魔数', async () => {
  const info = await EM.openEpub(await EM.parseZip(epubFile()));
  assert.ok(EM.lookupEntry(info.entries, 'OEBPS/text/ch 2.xhtml'));
  assert.ok(EM.lookupEntry(info.entries, 'oebps/text/ch 2.xhtml'), '大小写不敏感兜底');
  assert.equal(EM.lookupEntry(info.entries, 'missing'), null);

  const bom = new Uint8Array([0xff, 0xfe, 0x41, 0x00, 0x42, 0x00]);
  assert.equal(EM.decodeUtf8(bom), 'AB', 'UTF-16LE BOM');
  assert.equal(EM.decodeUtf8(new TextEncoder().encode('中文')), '中文');

  assert.equal(EM.formatBytes(512), '512 B');
  assert.equal(EM.formatBytes(2048), '2 KB');
  assert.equal(EM.formatBytes(3 * 1024 * 1024), '3.0 MB');
  assert.equal(EM.formatBytes(20 * 1024 * 1024), '20 MB');

  assert.equal(EM.isEpubMagic(new Uint8Array([0x50, 0x4b, 3, 4, 0])), true);
  assert.equal(EM.isEpubMagic(new Uint8Array([1, 2, 3, 4, 5])), false);
  assert.equal(EM.isPdfMagic(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])), true);
  assert.equal(EM.isPdfMagic(new Uint8Array([0x25, 0x50])), false);
});

test('页面接线：脚本顺序、IndexedDB、沙箱与 CSP、入口按钮', () => {
  const html = P.readPage('learn');
  assert.match(html, /accept="\.epub,\.pdf/, '文件选择应限定 epub / pdf');
  const m = html.indexOf('../assets/models/ebook-model.js');
  const pt = html.indexOf('../assets/components/pdf-text.js');
  const r = html.indexOf('../assets/components/ebook-reader.js');
  const p = html.indexOf('/assets/pages/learn.js');
  assert.ok(m > 0 && pt > m && r > pt && p > r, '解析模块 → PDF 文字层 → 阅读器 → 页面脚本 顺序加载');
  for (const id of ['ebTitle', 'ebToc', 'ebStage', 'ebFrame', 'ebLoc']) {
    assert.match(html, new RegExp('id="' + id + '"'), '阅读器缺 #' + id);
  }
  assert.doesNotMatch(html, /id="ebPage"/, '重排正文不再需要原生 PDF 页码输入');
  for (const act of ['side-toc', 'side-notes', 'side-search']) {
    assert.match(html, new RegExp('data-eb-act="' + act + '"'), '侧栏入口缺 ' + act);
  }

  const page = P.readPageJs('learn');
  assert.match(page, /sa-learn-ebooks/, '本机文件应存 IndexedDB');
  assert.match(page, /window\.indexedDB/);
  assert.match(page, /isEpubMagic/);
  assert.match(page, /isPdfMagic/);
  assert.match(page, /data-ln-read/);
  assert.match(page, /data-ln-unfile/);
  assert.match(page, /FILE_LIMIT = 200 \* 1024 \* 1024/, '单本上限 200MB');
  assert.match(page, /texts: 'texts'/, '重排结果单独一个 IndexedDB store');
  assert.match(page, /window\.OW_PDFTEXT\.extract/, 'PDF 先抽文字层');
  assert.match(page, /kind: textBook \? 'text' : 'epub'/, '文字层进重排阅读模式');
  assert.match(page, /onMarkDelete/, '划线 / 想法可在阅读器里删除');

  const reader = read('assets/components/ebook-reader.js');
  assert.match(reader, /default-src \\'none\\'/, '章节文档应带 CSP');
  assert.match(reader, /\.rd-sel\[hidden\],\.rd-note\[hidden\]\{display:none\}/, '沙箱文档里 display:flex 会压过 UA 的 [hidden]，须显式兜底');
  assert.match(reader, /frame\.setAttribute\('sandbox', 'allow-same-origin'\)/, '正文文档沙箱不给 allow-scripts');
  assert.doesNotMatch(reader, /frame\.removeAttribute\('sandbox'\)/, '不再把 PDF 交给浏览器原生查看器');
  assert.match(reader, /kind === 'text'/, '阅读器支持重排正文');
  assert.match(reader, /data-b="' \+ bi \+ '"/, '段落带定位序号，供划线与书签复位');
  assert.match(reader, /class="rd-sel" id="ebSel"/, '选中文字浮出划线 / 想法 / 复制');
  assert.match(reader, /mk\.className = 'rd-mark'/, '划线以 mark 呈现');
  assert.match(reader, /PT\.search\(tb, searchQ, 60\)/, '全文检索走重排正文');
  assert.match(reader, /sa\.learn\.reader/, '字号与主题偏好本地保存');
  assert.match(reader, /' 章'/, '位置文案带章节');
});
