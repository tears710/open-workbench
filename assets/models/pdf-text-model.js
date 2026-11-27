/* Open Workbench · PDF 文本重排纯逻辑（无 DOM）
 *
 * 输入是 pdf.js getTextContent 逐页拿到的文字项（str + 坐标 + 字号），输出是可直接
 * 排版的章节 / 段落结构：
 *   · 行重建：按基线聚行，按 x 排序，按间距补空格（中文不补）
 *   · 页眉页脚：跨页高频 + 纯页码的行剔除
 *   · 段落合并：行末断句 / 字距变大 / 字号变化 处切开，连字符软换行还原
 *   · 章节切分：优先用 PDF 大纲页码，其次标题行，最后按固定页数兜底
 *   · 全文检索：供阅读器搜索面板使用
 * UMD 同构：浏览器挂 window.OW_PDF_TEXT，Node 侧（测试）直接 require。 */
(function (root, factory) {
  const model = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = model;
  else root.OW_PDF_TEXT = model;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const CJK = /[\u2e80-\u9fff\uf900-\ufaff\u3000-\u303f\uff01-\uff60]/;
  const PUNCT_END = /[。．.！!？?；;：:…"”’」』）)\]】》]$/;
  const PUNCT_HEAD = /^[，。．、；：！？…）】》」』"'”’]/;
  const NO_SPACE_AFTER = /[（【《「『"'“‘]$/;
  const PAGE_NO = /^[\s\-–—_·.]*(\d{1,4}|[ivxlc]{1,7})[\s\-–—_·.]*$/i;
  const CHAPTER_HEAD = /^(chapter|part|section|附录|前言|序言|引言|后记|结语|参考文献|index)\b|^第\s*[0-9一二三四五六七八九十百]+\s*[章节篇部]/i;
  /* 编号章节标题：目录过碎时只认这些当章界 */
  const CHAPTER_MARK = /^(chapter|part)\s+([0-9]+|[ivxlcdm]+)\b|^第\s*[0-9一二三四五六七八九十百]+\s*[章节篇部]/i;

  function isCJKChar(ch) { return !!ch && CJK.test(ch); }
  function normSpace(s) {
    return String(s == null ? '' : s).replace(/\u00a0/g, ' ').replace(/[\u200b\u00ad]/g, '').replace(/[ \t]+/g, ' ').trim();
  }
  function visibleLen(s) { return String(s || '').replace(/\s/g, '').length; }

  function needSpace(prevCh, nextCh, gap, size, hinted) {
    if (!prevCh || !nextCh) return false;
    if (isCJKChar(prevCh) && isCJKChar(nextCh)) return false;
    if (NO_SPACE_AFTER.test(prevCh)) return false;
    if (PUNCT_HEAD.test(nextCh)) return false;
    if (/[，。；：、！？）》」』]/.test(nextCh)) return false;
    if (hinted) return true;
    /* 标题用大字字距常被压得很紧，阈值按字号放软，否则词间丢空格 */
    return gap > (size >= 22 ? 0.1 : 0.18) * size;
  }

  /* 一页文字项 → 行；items 里坐标来自 pdf.js transform，y 轴向上 */
  function pageLines(page) {
    const items = (page && page.items) || [];
    const lines = [];
    const pageNo = isFinite(+page.index) ? +page.index : 0;
    let cur = null;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const s = normSpace(it.s);
      /* pdf.js 的 item 自带词间空格，归一化会把它削掉；先记下边界空白再丢 */
      const raw = String(it.s == null ? '' : it.s).replace(/\u00a0/g, ' ');
      const lead = /^\s/.test(raw);
      const trail = /\s$/.test(raw);
      if (!s) { if (it.eol && cur) { pushLine(lines, cur); cur = null; } continue; }
      const size = Number(it.size) || Number(it.h) || 10;
      const y = Number(it.y) || 0;
      const x = Number(it.x) || 0;
      if (!cur || Math.abs(y - cur.y) > Math.max(2, 0.55 * Math.max(size, cur.size))) {
        if (cur) pushLine(lines, cur);
        cur = { y: y, size: size, x0: x, parts: [], eol: false, page: pageNo };
      }
      cur.parts.push({ s: s, x: x, w: Math.max(0, Number(it.w) || 0), size: size, lead: lead, trail: trail });
      cur.size = Math.max(cur.size, size);
      cur.y = y;
      if (it.eol) { pushLine(lines, cur); cur = null; }
    }
    if (cur) pushLine(lines, cur);
    return lines;
  }

  function pushLine(lines, cur) {
    const parts = cur.parts.slice().sort(function (a, b) { return a.x - b.x; });
    /* 整行逐字排字（封面标题、字距拉开的无衬线大写）时不能按二元字距判断词界，
     * 否则会排成 "T H E S T A R T U P"。这时只把明显宽于字距的间隙当词间距。 */
    const gaps = [];
    let singles = 0;
    for (let i = 0; i < parts.length; i++) {
      if (visibleLen(parts[i].s) === 1) singles++;
      if (i) gaps.push(parts[i].x - (parts[i - 1].x + parts[i - 1].w));
    }
    const spaced = parts.length >= 6 && singles >= parts.length * 0.7;
    let gapMed = 0;
    if (spaced) {
      const sorted = gaps.slice().sort(function (a, b) { return a - b; });
      gapMed = sorted[Math.floor((sorted.length - 1) / 2)] || 0;
    }
    let text = '';
    let prev = null;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      if (prev) {
        const gap = p.x - (prev.x + prev.w);
        const size = Math.max(p.size, prev.size) || 10;
        const wordGap = spaced && gapMed > 0 && gap > gapMed * 1.7;
        /* 逐字排字的行里每个字都可能自带尾空格，只认明显加宽的词界 */
        const hint = spaced ? wordGap : !!(prev.trail || p.lead);
        if (needSpace(text.charAt(text.length - 1), p.s.charAt(0), spaced ? 0 : gap, size, hint)) text += ' ';
      }
      text += p.s;
      prev = p;
    }
    text = text.replace(/\s+/g, ' ').trim();
    if (!text) return;
    lines.push({
      text: text,
      size: Math.round(cur.size * 10) / 10,
      x: cur.x0,
      y: cur.y,
      page: cur.page,
      eol: cur.eol
    });
  }

  function keyOf(text) {
    return normSpace(text).replace(/\d+/g, '#').toLowerCase();
  }

  /* 页眉页脚：页面上下边缘跨页高频出现的行，和纯页码，剔除 */
  function stripRunning(pages) {
    const heads = new Map();
    const foots = new Map();
    const bump = function (map, line) {
      const k = keyOf(line.text);
      if (!k || k.length > 90) return;
      map.set(k, (map.get(k) || 0) + 1);
    };
    const edges = function (page, lines) {
      if (lines.length < 3) return { top: [], bottom: [] };
      const h = Number(page.h) || 0;
      const top = [];
      const bottom = [];
      if (h > 0) {
        lines.forEach(function (l) {
          if (l.y >= h * 0.82) top.push(l);
          if (l.y <= h * 0.18) bottom.push(l);
        });
        top.length = Math.min(top.length, 2);
        return { top: top, bottom: bottom.slice(-2) };
      }
      return { top: lines.slice(0, 1), bottom: lines.slice(-1) };
    };
    pages.forEach(function (p) {
      const lines = pageLines(p);
      const e = edges(p, lines);
      e.top.forEach(function (l) { bump(heads, l); });
      e.bottom.forEach(function (l) { bump(foots, l); });
    });
    const floor = Math.max(3, Math.ceil(pages.length * 0.35));
    const drop = function (line, map) {
      if (PAGE_NO.test(line.text)) return true;
      if (visibleLen(line.text) <= 2) return true;
      const k = keyOf(line.text);
      return !!k && (map.get(k) || 0) >= floor;
    };
    const out = [];
    pages.forEach(function (page) {
      const lines = pageLines(page);
      if (!lines.length) { out.push({ page: page.index, lines: [] }); return; }
      const e = edges(page, lines);
      const topSet = new Set(e.top);
      const bottomSet = new Set(e.bottom);
      const keep = lines.filter(function (line) {
        if (PAGE_NO.test(line.text) || visibleLen(line.text) <= 2) return false;
        if (topSet.has(line) && drop(line, heads)) return false;
        if (bottomSet.has(line) && drop(line, foots)) return false;
        return true;
      });
      out.push({ page: page.index, lines: keep });
    });
    return out;
  }

  function bodySize(pageLinesList) {
    const weight = new Map();
    pageLinesList.forEach(function (p) {
      p.lines.forEach(function (l) {
        const n = visibleLen(l.text);
        if (n < 8) return;
        const k = Math.round(l.size);
        weight.set(k, (weight.get(k) || 0) + n);
      });
    });
    let best = 0, bestN = -1;
    weight.forEach(function (n, k) { if (n > bestN) { bestN = n; best = k; } });
    return best || 10;
  }

  function medianGap(pageLinesList) {
    const gaps = [];
    pageLinesList.forEach(function (p) {
      for (let i = 1; i < p.lines.length; i++) {
        const g = p.lines[i - 1].y - p.lines[i].y;
        if (g > 0 && g < 200) gaps.push(g);
      }
    });
    if (!gaps.length) return 0;
    gaps.sort(function (a, b) { return a - b; });
    return gaps[Math.floor((gaps.length - 1) / 2)];
  }

  function looksHeading(line, body) {
    if (visibleLen(line.text) < 3 || visibleLen(line.text) > 90) return 0;
    if (line.size >= body * 1.6) return 1;
    if (line.size >= body * 1.22) return 2;
    if (line.size >= body * 1.1 && CHAPTER_HEAD.test(line.text)) return 2;
    return 0;
  }

  function joinText(a, b) {
    if (!a) return b;
    if (!b) return a;
    const tail = a.charAt(a.length - 1);
    const head = b.charAt(0);
    if (tail === '-') {
      if (/[a-z]/.test(head)) return a.slice(0, -1) + b;
      return a + b;
    }
    if (isCJKChar(tail) || isCJKChar(head)) return a + b;
    if (NO_SPACE_AFTER.test(tail) || PUNCT_HEAD.test(head)) return a + b;
    return a + ' ' + b;
  }

  /* 行 → 块：段落合并在字号变化 / 段间距变大 / 行尾断句处切开；折行的标题并回一个块 */
  function buildBlocks(pageLinesList, body) {
    const gap = medianGap(pageLinesList) || body * 1.35;
    const blocks = [];
    let cur = null;
    let prevPage = -1;
    let prevY = null;
    pageLinesList.forEach(function (p) {
      p.lines.forEach(function (line) {
        const head = looksHeading(line, body);
        if (head) {
          if (cur) { blocks.push(cur); cur = null; }
          const type = head === 1 ? 'h1' : 'h2';
          const last = blocks[blocks.length - 1];
          const dy = prevY != null ? prevY - line.y : 0;
          const wrapped = last && last.type === type && prevPage === p.page
            && Math.abs((last.size || 0) - line.size) <= Math.max(1, line.size * 0.1)
            && dy > 0 && dy <= Math.max(gap * 1.4, line.size * 1.9)
            && visibleLen(joinText(last.text, line.text)) <= 120;
          if (wrapped) last.text = joinText(last.text, line.text);
          else blocks.push({ type: type, text: line.text, page: p.page, size: line.size });
          prevY = line.y; prevPage = p.page;
          return;
        }
        const newPage = prevPage !== p.page;
        let brk = !cur;
        if (cur) {
          const dy = prevY != null ? prevY - line.y : gap;
          if (dy > gap * 1.65) brk = true;
          else if (dy < -gap * 0.6) brk = true;
          else if (PUNCT_END.test(cur.text) && (newPage || dy > gap * 1.2)) brk = true;
          else if (newPage && !PUNCT_END.test(cur.text) && visibleLen(cur.text) < 28) brk = true;
        }
        if (brk) {
          if (cur) blocks.push(cur);
          cur = { type: 'p', text: line.text, page: p.page };
        } else {
          cur.text = joinText(cur.text, line.text);
        }
        prevY = line.y; prevPage = p.page;
      });
    });
    if (cur) blocks.push(cur);
    return blocks.filter(function (b) { return b.type !== 'p' || visibleLen(b.text) > 1; });
  }

  function normalizeOutline(list, maxEntries) {
    const out = [];
    (Array.isArray(list) ? list : []).forEach(function (o) {
      if (!o || !o.title || !isFinite(+o.page)) return;
      const title = normSpace(o.title);
      if (!title) return;
      out.push({ title: title.slice(0, 120), page: Math.max(0, Math.floor(+o.page)) });
    });
    out.sort(function (a, b) { return a.page - b.page; });
    const cap = maxEntries || 300;
    return out.slice(0, cap);
  }

  /* 页数兜底切章：每 12 页一章，标题按页码范围 */
  function pageChapters(blocks, pageCount) {
    const size = 12;
    const chapters = [];
    for (let start = 0; start < pageCount; start += size) {
      const end = Math.min(pageCount - 1, start + size - 1);
      chapters.push({ title: '第 ' + (start + 1) + (end > start ? '–' + (end + 1) : '') + ' 页', page: start, blocks: [] });
    }
    blocks.forEach(function (b) {
      let target = chapters[chapters.length - 1];
      for (let i = 0; i < chapters.length; i++) {
        if (chapters[i].page <= b.page) target = chapters[i];
        else break;
      }
      if (b.type !== 'h1' || visibleLen(b.text) < 90) target.blocks.push(b);
    });
    return chapters.filter(function (c) { return c.blocks.length; });
  }

  /* 封面 / 书名页 / 版权页往往只有大字标题没有正文，会被 h1 切成碎章。
   * 几乎没有正文的章节向前并章（首章之前的并到后面），标题不占用目录。 */
  const FRAGMENT_CHARS = 60;

  function bodyChars(c) {
    let n = 0;
    (c && c.blocks ? c.blocks : []).forEach(function (b) {
      if (b.type === 'p') n += visibleLen(b.text);
    });
    return n;
  }

  function foldFragments(chapters) {
    const out = [];
    let carry = null;
    chapters.forEach(function (c) {
      if (!c || !Array.isArray(c.blocks) || !c.blocks.length) return;
      if (bodyChars(c) >= FRAGMENT_CHARS) {
        if (carry) {
          out.push({ title: '开篇', page: carry.page, blocks: carry.blocks });
          carry = null;
        }
        out.push(c);
        return;
      }
      if (!out.length) {
        if (!carry) carry = { page: c.page, blocks: [] };
        carry.blocks = carry.blocks.concat(c.blocks);
        return;
      }
      const prev = out[out.length - 1];
      prev.blocks = prev.blocks.concat(c.blocks);
    });
    if (carry) {
      const head = out[0];
      if (head && head.title === '开篇') head.blocks = carry.blocks.concat(head.blocks);
      else out.unshift({ title: '开篇', page: carry.page, blocks: carry.blocks });
    }
    return out;
  }

  /* 一个章里只保留首个 h1 当章标题，封面的后续大字降为节标题，
   * 否则每行封面文字都会被套上章标题的分隔线 */
  function demoteExtraHeads(chapters) {
    chapters.forEach(function (c) {
      let seen = false;
      c.blocks.forEach(function (b) {
        if (b.type !== 'h1') return;
        if (seen) b.type = 'h2';
        else seen = true;
      });
    });
    return chapters;
  }

  function buildTextBook(input) {
    const pages = (input && Array.isArray(input.pages) ? input.pages : []).map(function (p, i) {
      return { index: isFinite(+p.index) ? +p.index : i, items: Array.isArray(p.items) ? p.items : [] };
    });
    const pageLinesList = stripRunning(pages);
    const body = bodySize(pageLinesList);
    const blocks = buildBlocks(pageLinesList, body);
    const outline = normalizeOutline(input && input.outline);
    let chapters = [];
    if (outline.length > 1 && blocks.length) {
      const marks = outline.map(function (o) {
        const idx = blocks.findIndex(function (b) { return b.page >= o.page; });
        return { title: o.title, from: idx < 0 ? blocks.length : idx };
      });
      const first = marks[0].from;
      if (first > 0) chapters.push({ title: '正文之前', page: blocks[0].page, blocks: blocks.slice(0, first) });
      marks.forEach(function (m, i) {
        const to = i + 1 < marks.length ? marks[i + 1].from : blocks.length;
        chapters.push({ title: m.title, page: m.from < blocks.length ? blocks[m.from].page : 0, blocks: blocks.slice(m.from, to) });
      });
    } else {
      const h1 = [];
      blocks.forEach(function (b, i) { if (b.type === 'h1') h1.push(i); });
      if (h1.length >= 2) {
        /* 技术书常把节标题也排成标题字号，会切出上百个「章」。
         * 目录过碎时只认编号章节当章界，其余标题降为 h2。 */
        const maxChapters = Math.max(8, Math.round(pages.length / 6));
        const marks = h1.filter(function (i) { return CHAPTER_MARK.test(blocks[i].text); });
        const stops = h1.length > maxChapters && marks.length >= 3 ? marks : h1;
        if (stops !== h1) h1.forEach(function (i) { if (stops.indexOf(i) < 0) blocks[i].type = 'h2'; });
        if (stops[0] > 0) chapters.push({ title: '开篇', page: blocks[0].page, blocks: blocks.slice(0, stops[0]) });
        stops.forEach(function (from, i) {
          const to = i + 1 < stops.length ? stops[i + 1] : blocks.length;
          chapters.push({ title: blocks[from].text, page: blocks[from].page, blocks: blocks.slice(from, to) });
        });
        chapters = foldFragments(chapters);
      } else {
        chapters = pageChapters(blocks, pages.length);
      }
    }
    chapters = chapters.filter(function (c) { return c && c.blocks && c.blocks.length; });
    if (!chapters.length) chapters = [{ title: '正文', page: 0, blocks: blocks }];
    chapters = demoteExtraHeads(chapters);
    let chars = 0;
    chapters.forEach(function (c) {
      c.chars = 0;
      c.blocks.forEach(function (b) { c.chars += visibleLen(b.text); });
      chars += c.chars;
    });
    return { v: 3, pageCount: pages.length, bodySize: body, chars: chars, chapters: chapters };
  }

  function search(book, query, limit) {
    const q = normSpace(query).toLowerCase();
    if (!q || !book || !Array.isArray(book.chapters)) return [];
    const cap = limit || 60;
    const out = [];
    book.chapters.forEach(function (c, ci) {
      c.blocks.forEach(function (b, bi) {
        if (out.length >= cap) return;
        const lower = b.text.toLowerCase();
        let at = lower.indexOf(q);
        if (at < 0) return;
        out.push({
          chapter: ci,
          block: bi,
          page: b.page,
          text: snippet(b.text, at, q.length)
        });
      });
    });
    return out;
  }

  function snippet(text, at, len) {
    const pad = 34;
    const start = Math.max(0, at - pad);
    const end = Math.min(text.length, at + len + pad);
    return (start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '');
  }

  return {
    buildTextBook: buildTextBook,
    pageLines: pageLines,
    stripRunning: stripRunning,
    buildBlocks: buildBlocks,
    search: search,
    normSpace: normSpace
  };
});
