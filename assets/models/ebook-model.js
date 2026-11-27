/* Open Workbench · 电子书解析纯逻辑（无 DOM）
 *
 * EPUB = ZIP + OPF。本模块只做可测试的字节与元数据解析：
 *   · ZIP 中央目录（store / deflate，拒绝 ZIP64 与加密条目）
 *   · META-INF/container.xml → OPF → manifest / spine / nav / NCX
 *   · EPUB 内相对路径归一（含 #锚点）
 * 章节 HTML 的清洗与渲染在 assets/components/ebook-reader.js，
 * 那里会把内容放进无 allow-scripts 的沙箱 iframe。
 * UMD 同构：浏览器挂 window.OW_EBOOK_MODEL，Node 侧（测试）直接 require。 */
(function (root, factory) {
  const model = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = model;
  else root.OW_EBOOK_MODEL = model;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const EOCD = 0x06054b50;
  const CEN = 0x02014b50;
  const LOC = 0x04034b50;
  const LIMIT = { entry: 64 * 1024 * 1024, total: 256 * 1024 * 1024, list: 5000 };

  function u16(dv, o) { return dv.getUint16(o, true); }
  function u32(dv, o) { return dv.getUint32(o, true); }
  function bytesOf(input) {
    if (input instanceof Uint8Array) return input;
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (input && input.buffer) return new Uint8Array(input.buffer, input.byteOffset || 0, input.byteLength);
    throw new Error('无法读取文件内容');
  }
  function decodeUtf8(bytes) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
    return new TextDecoder('utf-8').decode(bytes);
  }

  async function inflateRaw(bytes) {
    if (typeof DecompressionStream !== 'function') throw new Error('当前浏览器不支持解压 EPUB');
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  function findEocd(dv, len) {
    const floor = Math.max(0, len - 22 - 65535);
    for (let i = len - 22; i >= floor; i--) if (u32(dv, i) === EOCD) return i;
    return -1;
  }

  async function readEntry(dv, bytes, offset, compSize, method, flags) {
    if (flags & 1) throw new Error('这个 EPUB 带 DRM 加密，无法在页面内解析');
    if (u32(dv, offset) !== LOC) throw new Error('EPUB 压缩包结构损坏（本地头缺失）');
    const nameLen = u16(dv, offset + 26);
    const extraLen = u16(dv, offset + 28);
    const start = offset + 30 + nameLen + extraLen;
    const raw = bytes.subarray(start, start + compSize);
    if (method === 0) return raw;
    if (method === 8) return inflateRaw(raw);
    throw new Error('EPUB 使用了不支持的压缩方式');
  }

  /* 解析 ZIP：返回 { entries: Map<path, Uint8Array>, order: string[], encrypted: boolean } */
  async function parseZip(input) {
    const bytes = bytesOf(input);
    if (bytes.length < 22) throw new Error('文件太小，不是有效的 EPUB');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const eocd = findEocd(dv, bytes.length);
    if (eocd < 0) throw new Error('不是有效的 EPUB（未找到 ZIP 目录）');
    const count = u16(dv, eocd + 10);
    const cdOff = u32(dv, eocd + 16);
    if (count === 0xffff || cdOff === 0xffffffff) throw new Error('暂不支持 ZIP64 格式的电子书');
    if (count > LIMIT.list) throw new Error('EPUB 条目过多，已拒绝解析');

    const entries = new Map();
    const order = [];
    let encrypted = false;
    let total = 0;
    let p = cdOff;
    for (let i = 0; i < count; i++) {
      if (p + 46 > bytes.length || u32(dv, p) !== CEN) throw new Error('EPUB 压缩包结构损坏（中央目录）');
      const flags = u16(dv, p + 8);
      const method = u16(dv, p + 10);
      const compSize = u32(dv, p + 20);
      const size = u32(dv, p + 24);
      const nameLen = u16(dv, p + 28);
      const extraLen = u16(dv, p + 30);
      const commentLen = u16(dv, p + 32);
      const localOff = u32(dv, p + 42);
      const name = decodeUtf8(bytes.subarray(p + 46, p + 46 + nameLen));
      if (flags & 1) encrypted = true;
      if (size > LIMIT.entry) throw new Error('EPUB 内单个文件过大，已拒绝解析');
      total += size;
      if (total > LIMIT.total) throw new Error('EPUB 解压后体积过大，已拒绝解析');
      if (name && name.charAt(name.length - 1) !== '/') {
        entries.set(name, await readEntry(dv, bytes, localOff, compSize, method, flags));
        order.push(name);
      }
      p += 46 + nameLen + extraLen + commentLen;
    }
    return { entries: entries, order: order, encrypted: encrypted };
  }

  function decodeEntities(s) {
    return String(s || '')
      .replace(/&#x([0-9a-f]+);/gi, function (_, h) { return String.fromCodePoint(parseInt(h, 16)); })
      .replace(/&#(\d+);/g, function (_, d) { return String.fromCodePoint(parseInt(d, 10)); })
      .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  }
  function clean(s) { return decodeEntities(String(s || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim(); }

  function parseAttrs(src) {
    const out = {};
    const re = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let m;
    while ((m = re.exec(String(src || '')))) out[m[1].toLowerCase()] = decodeEntities(m[2] != null ? m[2] : m[3]);
    return out;
  }

  function tagBlocks(xml, local) {
    const out = [];
    const re = new RegExp('<(?:[\\w.-]+:)?' + local + '\\b([^>]*)>', 'gi');
    let m;
    while ((m = re.exec(String(xml || '')))) out.push(parseAttrs(m[1]));
    return out;
  }

  function resolvePath(base, href) {
    const raw = String(href || '').trim();
    const hashAt = raw.indexOf('#');
    const frag = hashAt >= 0 ? raw.slice(hashAt + 1) : '';
    let p = (hashAt >= 0 ? raw.slice(0, hashAt) : raw).split('?')[0];
    try { p = decodeURIComponent(p); } catch (e) { /* 保留原样 */ }
    const joined = p.charAt(0) === '/' ? p.slice(1) : (base ? String(base).replace(/\/+$/, '') + '/' + p : p);
    const segs = [];
    joined.split('/').forEach(function (seg) {
      if (!seg || seg === '.') return;
      if (seg === '..') { segs.pop(); return; }
      segs.push(seg);
    });
    return { path: segs.join('/'), hash: frag };
  }

  function dirOf(path) {
    const p = String(path || '');
    const i = p.lastIndexOf('/');
    return i < 0 ? '' : p.slice(0, i);
  }

  function parseContainer(xml) {
    const blocks = tagBlocks(xml, 'rootfile');
    for (let i = 0; i < blocks.length; i++) {
      if (blocks[i]['full-path']) return { opfPath: blocks[i]['full-path'] };
    }
    throw new Error('EPUB 缺少 package 定义（container.xml）');
  }

  /* 目录：优先 EPUB3 nav，其次 NCX；href 都按所在文档的目录解析 */
  function parseNav(xml, navPath) {
    const base = dirOf(navPath);
    const navs = [];
    const re = /<(?:[\w.-]+:)?nav\b([^>]*)>([\s\S]*?)<\/(?:[\w.-]+:)?nav>/gi;
    let m;
    while ((m = re.exec(String(xml || '')))) navs.push({ attrs: parseAttrs(m[1]), inner: m[2] });
    const toc = navs.filter(function (n) { return /(^|\s)toc(\s|$)/.test(n.attrs['epub:type'] || n.attrs.type || ''); })[0] || navs[0];
    if (!toc) return [];
    const out = [];
    const are = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    while ((m = are.exec(toc.inner))) {
      const a = parseAttrs(m[1]);
      if (!a.href || a.href.charAt(0) === '#') continue;
      const target = resolvePath(base, a.href);
      const label = clean(m[2]);
      if (label && target.path) out.push({ label: label, path: target.path, hash: target.hash });
    }
    return out;
  }

  function parseNcx(xml, ncxPath) {
    const base = dirOf(ncxPath);
    const out = [];
    let label = '';
    const re = /<(?:[\w.-]+:)?navLabel\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?navLabel>|<(?:[\w.-]+:)?content\b([^>]*)>/gi;
    let m;
    while ((m = re.exec(String(xml || '')))) {
      if (m[1] != null) { label = clean(m[1]); continue; }
      const a = parseAttrs(m[2]);
      if (!a.src || a.src.charAt(0) === '#') continue;
      const target = resolvePath(base, a.src);
      if (label && target.path) out.push({ label: label, path: target.path, hash: target.hash });
      label = '';
    }
    return out;
  }

  function parseMetadata(xml) {
    function first(local) {
      const re = new RegExp('<(?:[\\w.-]+:)?' + local + '\\b[^>]*>([\\s\\S]*?)</(?:[\\w.-]+:)?' + local + '>', 'i');
      const m = re.exec(String(xml || ''));
      return m ? clean(m[1]) : '';
    }
    return { title: first('title'), creator: first('creator'), language: first('language') };
  }

  function lookupEntry(entries, path) {
    if (!entries || !path) return null;
    if (entries.has(path)) return entries.get(path);
    let decoded = path;
    try { decoded = decodeURIComponent(path); } catch (e) { /* 保留原样 */ }
    if (entries.has(decoded)) return entries.get(decoded);
    const lower = decoded.toLowerCase();
    let hit = null;
    entries.forEach(function (v, k) { if (!hit && k.toLowerCase() === lower) hit = v; });
    return hit;
  }

  /* 一次解析整本：传入 parseZip 结果，返回可直接渲染的结构 */
  async function openEpub(zip) {
    const entries = zip && zip.entries;
    if (!entries || !entries.size) throw new Error('EPUB 内容为空');
    const containerBytes = lookupEntry(entries, 'META-INF/container.xml');
    if (!containerBytes) throw new Error('EPUB 缺少 META-INF/container.xml');
    const container = parseContainer(decodeUtf8(containerBytes));
    const opfBytes = lookupEntry(entries, container.opfPath);
    if (!opfBytes) throw new Error('EPUB 的 package 文件不存在');
    const opfXml = decodeUtf8(opfBytes);
    const base = dirOf(container.opfPath);
    const manifest = {};
    const items = tagBlocks(opfXml, 'item');
    items.forEach(function (it) {
      if (!it.id || !it.href) return;
      const p = resolvePath(base, it.href);
      manifest[it.id] = { id: it.id, href: it.href, path: p.path, mediaType: it['media-type'] || '', properties: it.properties || '' };
    });
    const spine = [];
    tagBlocks(opfXml, 'itemref').forEach(function (ref) {
      const item = manifest[ref.idref];
      if (!item) return;
      spine.push({ id: item.id, path: item.path, mediaType: item.mediaType, linear: ref.linear !== 'no' });
    });
    const meta = parseMetadata(opfXml);
    let toc = [];
    const navItem = items.filter(function (it) { return it.properties && /(^|\s)nav(\s|$)/.test(it.properties); })[0];
    if (navItem) {
      const p = resolvePath(base, navItem.href);
      const b = lookupEntry(entries, p.path);
      if (b) toc = parseNav(decodeUtf8(b), p.path);
    }
    if (!toc.length) {
      const ncxItem = items.filter(function (it) { return it['media-type'] === 'application/x-dtbncx+xml'; })[0];
      if (ncxItem) {
        const p = resolvePath(base, ncxItem.href);
        const b = lookupEntry(entries, p.path);
        if (b) toc = parseNcx(decodeUtf8(b), p.path);
      }
    }
    if (!spine.length) throw new Error('EPUB 没有可读章节');
    return {
      entries: entries, order: zip.order || [],
      title: meta.title, creator: meta.creator, language: meta.language,
      opfPath: container.opfPath, baseDir: base,
      manifest: manifest, spine: spine, toc: toc,
      encrypted: !!zip.encrypted
    };
  }

  function chapterText(info, i) {
    if (!info || !info.spine || !info.spine[i]) return '';
    const bytes = lookupEntry(info.entries, info.spine[i].path);
    return bytes ? decodeUtf8(bytes) : '';
  }

  function chapterIndex(info, path) {
    if (!info || !info.spine) return -1;
    const want = String(path || '');
    for (let i = 0; i < info.spine.length; i++) if (info.spine[i].path === want) return i;
    return -1;
  }

  function formatBytes(n) {
    const v = Number(n) || 0;
    if (v >= 1024 * 1024) return (v / 1024 / 1024).toFixed(v >= 10 * 1024 * 1024 ? 0 : 1) + ' MB';
    if (v >= 1024) return Math.round(v / 1024) + ' KB';
    return v + ' B';
  }

  function isEpubMagic(bytes) {
    return !!bytes && bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
  }
  function isPdfMagic(bytes) {
    if (!bytes || bytes.length < 5) return false;
    return bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;
  }

  return {
    parseZip: parseZip,
    openEpub: openEpub,
    chapterText: chapterText,
    chapterIndex: chapterIndex,
    lookupEntry: lookupEntry,
    decodeUtf8: decodeUtf8,
    resolvePath: resolvePath,
    dirOf: dirOf,
    parseContainer: parseContainer,
    parseNav: parseNav,
    parseNcx: parseNcx,
    parseAttrs: parseAttrs,
    formatBytes: formatBytes,
    isEpubMagic: isEpubMagic,
    isPdfMagic: isPdfMagic
  };
});
