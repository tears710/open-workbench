/* Open Workbench · 我的学习纯逻辑（无 DOM）
 *
 * 状态只存本机浏览器（页面层 sa.learn[:empId]），本模块负责：
 * 校验 / 归一化、节点进度、阅读状态、书签 / 划线 / 想法增删改、统计与导出。
 * UMD 同构：浏览器挂 window.OW_LEARN_MODEL，Node 侧（测试）直接 require。 */
(function (root, factory) {
  const model = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = model;
  else root.OW_LEARN_MODEL = model;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const VERSION = 1;
  const TYPES = ['bookmark', 'note', 'highlight'];
  const LIMITS = { quote: 6000, text: 20000, page: 16, loc: 40, id: 80 };

  function isInt(n) { return typeof n === 'number' && isFinite(n) && Math.floor(n) === n; }
  function cleanStr(v, max) {
    if (v == null) return '';
    return String(v).split('\u0000').join('').trim().slice(0, max);
  }
  function cleanAt(v) {
    const t = Date.parse(String(v || ''));
    return isFinite(t) ? new Date(t).toISOString() : '';
  }
  function clampPage(v) {
    const n = Number(v);
    if (!isFinite(n) || n < 0) return 0;
    return Math.min(999999, Math.floor(n));
  }
  function nodeCount(book) { return (book && book.nodes && book.nodes.length) || 0; }

  function cleanPos(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const kind = raw.kind === 'text' || raw.kind === 'pdf' || raw.kind === 'epub' ? raw.kind : '';
    if (!kind) return null;
    const ch = Number(raw.chapter);
    const chapter = isInt(ch) && ch >= 0 ? Math.min(99999, ch) : 0;
    let ratio = Number(raw.ratio);
    ratio = isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0;
    const page = clampPage(raw.page);
    if (kind === 'pdf' && !page) return null;
    return { kind: kind, chapter: chapter, ratio: ratio, page: page, at: cleanAt(raw.at) };
  }

  function emptyState() { return { v: VERSION, books: {}, marks: [] }; }

  function normalizeBookState(raw, book) {
    const bs = raw && typeof raw === 'object' ? raw : {};
    const total = nodeCount(book);
    const done = Array.isArray(bs.done)
      ? Array.from(new Set(bs.done.map(Number).filter(function (n) { return isInt(n) && n >= 0 && n < total; }))).sort(function (a, b) { return a - b; })
      : [];
    const pos = cleanPos(bs.pos);
    const page = pos && (pos.kind === 'pdf' || pos.kind === 'text') && pos.page ? pos.page : clampPage(bs.page);
    const out = { done: done, page: page, at: cleanAt(bs.at), pos: pos };
    if (!out.done.length && !out.page && !out.at && !pos) return null;
    return out;
  }

  function normalizeMark(raw, bookById, i, seen) {
    if (!raw || typeof raw !== 'object') return null;
    const type = TYPES.indexOf(raw.type) >= 0 ? raw.type : 'bookmark';
    const bookId = cleanStr(raw.bookId, 80);
    if (!bookById[bookId]) return null;
    const total = nodeCount(bookById[bookId]);
    const node = isInt(raw.node) && raw.node >= 0 && raw.node < total ? raw.node : null;
    const page = cleanStr(raw.page, LIMITS.page);
    const loc = cleanStr(raw.loc, LIMITS.loc);
    const quote = cleanStr(raw.quote, LIMITS.quote);
    const text = cleanStr(raw.text, LIMITS.text);
    const chapter = isInt(raw.chapter) && raw.chapter >= 0 ? Math.min(99999, raw.chapter) : null;
    const block = isInt(raw.block) && raw.block >= 0 ? Math.min(999999, raw.block) : null;
    if (type === 'bookmark' && node == null && !page && !loc && !quote && !text) return null;
    if (type === 'note' && !text) return null;
    if (type === 'highlight' && !quote) return null;
    let id = cleanStr(raw.id, LIMITS.id) || 'legacy-' + i;
    if (seen[id]) id = id + '-' + i;
    seen[id] = 1;
    return {
      id: id, bookId: bookId, type: type, node: node, page: page, loc: loc,
      quote: quote, text: text, chapter: chapter, block: block, at: cleanAt(raw.at)
    };
  }

  function sortMarks(list) {
    return list.slice().sort(function (a, b) {
      const ta = Date.parse(a.at) || 0, tb = Date.parse(b.at) || 0;
      if (tb !== ta) return tb - ta;
      return String(b.id).localeCompare(String(a.id));
    });
  }

  /* 把任意来源的状态收敛为可渲染、可持久化的安全结构（书目删除 / 节点调整后自动剔除悬空引用） */
  function normalizeState(raw, books) {
    const list = Array.isArray(books) ? books : [];
    const bookById = {};
    list.forEach(function (b) { if (b && b.id) bookById[b.id] = b; });
    const src = raw && typeof raw === 'object' ? raw : {};
    const srcBooks = src.books && typeof src.books === 'object' ? src.books : {};
    const out = emptyState();
    list.forEach(function (b) {
      if (!b || !b.id) return;
      const bs = normalizeBookState(srcBooks[b.id], b);
      if (bs) out.books[b.id] = bs;
    });
    const seen = {};
    out.marks = sortMarks((Array.isArray(src.marks) ? src.marks : [])
      .map(function (m, i) { return normalizeMark(m, bookById, i, seen); })
      .filter(Boolean));
    return out;
  }

  function bookState(state, bookId) {
    const bs = state && state.books && state.books[bookId];
    return bs || { done: [], page: 0, at: '', pos: null };
  }

  function progressOf(book, bs) {
    const total = nodeCount(book);
    if (!total) return 0;
    const done = (bs && Array.isArray(bs.done) ? bs.done : []).filter(function (n) { return isInt(n) && n >= 0 && n < total; });
    return Math.round(new Set(done).size / total * 100);
  }

  function marksOf(state, bookId, type) {
    return sortMarks((state && state.marks) || []).filter(function (m) {
      return (!bookId || m.bookId === bookId) && (!type || m.type === type);
    });
  }

  function statusOf(book, bs, hasMarks) {
    const pct = progressOf(book, bs);
    if (pct >= 100) return 'done';
    if (pct > 0 || (bs && bs.page > 0) || (bs && bs.pos) || hasMarks) return 'reading';
    return 'unread';
  }

  function makeMark(input, now, rnd) {
    const t = now instanceof Date ? now.getTime() : (isFinite(+now) ? +now : Date.now());
    const r = typeof rnd === 'function' ? rnd() : Math.random();
    return {
      id: 'm-' + t.toString(36) + '-' + Math.floor(r * 1e8).toString(36),
      bookId: cleanStr(input && input.bookId, 80),
      type: TYPES.indexOf(input && input.type) >= 0 ? input.type : 'bookmark',
      node: input && isInt(input.node) ? input.node : null,
      page: cleanStr(input && input.page, LIMITS.page),
      loc: cleanStr(input && input.loc, LIMITS.loc),
      quote: cleanStr(input && input.quote, LIMITS.quote),
      text: cleanStr(input && input.text, LIMITS.text),
      chapter: input && isInt(input.chapter) && input.chapter >= 0 ? input.chapter : null,
      block: input && isInt(input.block) && input.block >= 0 ? input.block : null,
      at: new Date(t).toISOString()
    };
  }

  function addMark(state, mark, books) {
    const next = normalizeState(state, books);
    const clean = normalizeMark(mark, (books || []).reduce(function (m, b) { m[b.id] = b; return m; }, {}), 0, {});
    if (!clean) return next;
    next.marks = sortMarks([clean].concat(next.marks));
    return next;
  }

  function updateMark(state, id, patch, books) {
    const next = normalizeState(state, books);
    next.marks = sortMarks(next.marks.map(function (m) {
      if (m.id !== id) return m;
      const merged = Object.assign({}, m, patch || {});
      merged.id = m.id;
      merged.at = cleanAt(merged.at) || m.at;
      return merged;
    }));
    return normalizeState(next, books);
  }

  function removeMark(state, id, books) {
    const next = normalizeState(state, books);
    next.marks = next.marks.filter(function (m) { return m.id !== id; });
    return next;
  }

  function touchBook(state, book, done, page, at, pos) {
    const bs = { done: done || [], page: clampPage(page), at: at || '', pos: cleanPos(pos) };
    if (!bs.done.length && !bs.page && !bs.at && !bs.pos) delete state.books[book.id];
    else state.books[book.id] = bs;
    return state;
  }

  function toggleNode(state, book, index, now, books) {
    const next = normalizeState(state, books || [book]);
    const bs = bookState(next, book.id);
    const done = bs.done.slice();
    const at = now instanceof Date ? now.toISOString() : new Date(isFinite(+now) ? +now : Date.now()).toISOString();
    const i = done.indexOf(index);
    if (i >= 0) done.splice(i, 1); else done.push(index);
    return touchBook(next, book, done.sort(function (a, b) { return a - b; }), bs.page, at, bs.pos);
  }

  function setAllNodes(state, book, on, now, books) {
    const next = normalizeState(state, books || [book]);
    const total = nodeCount(book);
    const done = on ? Array.from({ length: total }, function (_, i) { return i; }) : [];
    const at = now instanceof Date ? now.toISOString() : new Date(isFinite(+now) ? +now : Date.now()).toISOString();
    const bs = bookState(next, book.id);
    return touchBook(next, book, done, bs.page, at, bs.pos);
  }

  function setPage(state, book, page, now, books) {
    const next = normalizeState(state, books || [book]);
    const bs = bookState(next, book.id);
    const at = now instanceof Date ? now.toISOString() : new Date(isFinite(+now) ? +now : Date.now()).toISOString();
    return touchBook(next, book, bs.done, page, at, bs.pos);
  }

  /* 阅读器位置：EPUB 记章节 + 章内比例，PDF / 重排正文记章节 + 章内比例（另附估算页码）；at 同时作为「最近在读」的水位 */
  function setPosition(state, book, pos, now, books) {
    const next = normalizeState(state, books || [book]);
    const bs = bookState(next, book.id);
    const clean = cleanPos(pos);
    if (!clean) return next;
    const at = now instanceof Date ? now.toISOString() : new Date(isFinite(+now) ? +now : Date.now()).toISOString();
    clean.at = clean.at || at;
    const page = clean.kind === 'pdf' || clean.kind === 'text' ? clean.page : bs.page;
    return touchBook(next, book, bs.done, page, at, clean);
  }

  function stats(books, state) {
    const list = Array.isArray(books) ? books : [];
    const rows = list.map(function (b) {
      const bs = bookState(state, b.id);
      const hasMarks = marksOf(state, b.id).length > 0;
      return { book: b, state: bs, pct: progressOf(b, bs), status: statusOf(b, bs, hasMarks), hasMarks: hasMarks };
    });
    const count = function (s) { return rows.filter(function (r) { return r.status === s; }).length; };
    const sum = rows.reduce(function (n, r) { return n + r.pct; }, 0);
    const lastBook = rows.reduce(function (best, r) {
      const t = Date.parse(r.state.at) || 0;
      return t > best.t ? { t: t, at: r.state.at } : best;
    }, { t: 0, at: '' });
    const lastMark = ((state && state.marks) || []).reduce(function (best, m) {
      const t = Date.parse(m.at) || 0;
      return t > best.t ? { t: t, at: m.at } : best;
    }, { t: 0, at: '' });
    return {
      rows: rows,
      total: rows.length,
      done: count('done'),
      reading: count('reading'),
      unread: count('unread'),
      avgPct: rows.length ? Math.round(sum / rows.length) : 0,
      bookmarks: ((state && state.marks) || []).filter(function (m) { return m.type === 'bookmark'; }).length,
      notes: ((state && state.marks) || []).filter(function (m) { return m.type === 'note'; }).length,
      highlights: ((state && state.marks) || []).filter(function (m) { return m.type === 'highlight'; }).length,
      lastAt: lastBook.t >= lastMark.t ? lastBook.at : lastMark.at
    };
  }

  /* 「继续阅读」：优先最近动过的在读本，其次第一本未读，最后回落到最后一本 */
  function continueBook(books, state) {
    const rows = stats(books, state).rows;
    const byAt = rows.slice().sort(function (a, b) { return (Date.parse(b.state.at) || 0) - (Date.parse(a.state.at) || 0); });
    return byAt.filter(function (r) { return r.status === 'reading'; })[0]
      || rows.filter(function (r) { return r.status === 'unread'; })[0]
      || byAt[0] || null;
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function posLabel(pos) {
    if (!pos) return '';
    if (pos.kind === 'pdf') return pos.page ? 'p.' + pos.page : '';
    const ch = (pos.chapter || 0) + 1;
    return '第 ' + ch + ' 章' + (pos.ratio ? ' · ' + Math.round(pos.ratio * 100) + '%' : '');
  }
  function stamp(at, withTime) {
    const d = at ? new Date(at) : null;
    if (!d || isNaN(d.getTime())) return '未记录时间';
    const day = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    return withTime ? day + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) : day;
  }
  function bookName(book) {
    return (book.no ? book.no + ' ' : '') + book.title + (book.cn ? ' · ' + book.cn : '');
  }

  function exportMarkdown(data, state, now) {
    const books = (data && data.books) || [];
    const st = stats(books, state);
    const goal = (data && data.goal) || {};
    const at = now instanceof Date ? now : new Date(isFinite(+now) ? +now : Date.now());
    const lines = [];
    lines.push('# 我的学习 · ' + [goal.period, goal.title].filter(Boolean).join(' '));
    lines.push('');
    lines.push('> 导出时间：' + stamp(at.toISOString(), true));
    lines.push('> 总体：已读 ' + st.done + '/' + st.total + ' 本 · 平均进度 ' + st.avgPct + '% · 书签 ' + st.bookmarks + ' 条 · 划线 ' + st.highlights + ' 条 · 想法 ' + st.notes + ' 条');
    if (goal.note) lines.push('> 目标口径：' + goal.note);
    lines.push('');
    st.rows.forEach(function (r) {
      const b = r.book, bs = r.state;
      lines.push('## ' + bookName(b));
      lines.push('');
      lines.push('- 方向：' + (b.dir || '—'));
      lines.push('- 作者：' + (b.author || '—') + ' · ' + (b.pub || '—'));
      const at = posLabel(bs.pos) || (bs.page ? 'p.' + bs.page : '');
      lines.push('- 状态：' + ({ done: '已读', reading: '在读', unread: '未读' })[r.status] + ' · 进度 ' + r.pct + '%' + (at ? ' · 读到 ' + at : ''));
      const nodes = b.nodes || [];
      if (nodes.length) {
        lines.push('');
        lines.push('阅读节点：');
        nodes.forEach(function (n, i) {
          lines.push('- [' + (bs.done.indexOf(i) >= 0 ? 'x' : ' ') + '] ' + n.t + (n.d ? '：' + n.d : ''));
        });
      }
      const marks = marksOf(state, b.id).slice().sort(function (x, y) { return (Date.parse(x.at) || 0) - (Date.parse(y.at) || 0); });
      const bms = marks.filter(function (m) { return m.type === 'bookmark'; });
      const hls = marks.filter(function (m) { return m.type === 'highlight'; });
      const nts = marks.filter(function (m) { return m.type === 'note'; });
      const locOf = function (m) {
        return [
          m.chapter != null && !(m.node != null && nodes[m.node]) ? '第 ' + (m.chapter + 1) + ' 章' : '',
          m.loc || '',
          m.node != null && nodes[m.node] ? nodes[m.node].t : '',
          m.page ? 'p.' + m.page : ''
        ].filter(Boolean).join(' · ');
      };
      if (bms.length) {
        lines.push('');
        lines.push('### 书签');
        bms.forEach(function (m) {
          const loc = locOf(m);
          lines.push('- ' + stamp(m.at, false) + (loc ? ' · ' + loc : '') + (m.quote ? '：「' + m.quote.replace(/\n/g, ' ') + '」' : '') + (m.text ? ' — ' + m.text.replace(/\n/g, ' ') : ''));
        });
      }
      if (hls.length) {
        lines.push('');
        lines.push('### 划线');
        hls.forEach(function (m) {
          const loc = locOf(m);
          lines.push('- ' + stamp(m.at, false) + (loc ? ' · ' + loc : '') + '：「' + m.quote.replace(/\n/g, ' ') + '」' + (m.text ? ' — ' + m.text.replace(/\n/g, ' ') : ''));
        });
      }
      if (nts.length) {
        lines.push('');
        lines.push('### 想法');
        nts.forEach(function (m) {
          const loc = locOf(m);
          const quote = m.quote ? '「' + m.quote.replace(/\n/g, ' ') + '」→ ' : '';
          lines.push('- ' + stamp(m.at, false) + (loc ? ' · ' + loc : '') + '：' + quote + m.text.replace(/\n/g, '\n  '));
        });
      }
      lines.push('');
    });
    return lines.join('\n');
  }

  function exportJson(data, state, now) {
    const at = now instanceof Date ? now : new Date(isFinite(+now) ? +now : Date.now());
    return JSON.stringify({
      app: 'open-workbench',
      kind: 'learn',
      version: VERSION,
      exportedAt: at.toISOString(),
      goal: (data && data.goal) || null,
      books: ((data && data.books) || []).map(function (b) {
        return { id: b.id, title: b.title, cn: b.cn || '', dir: b.dir || '', nodes: (b.nodes || []).map(function (n) { return n.t; }) };
      }),
      state: normalizeState(state, (data && data.books) || [])
    }, null, 2);
  }

  return {
    VERSION: VERSION,
    emptyState: emptyState,
    normalizeState: normalizeState,
    bookState: bookState,
    progressOf: progressOf,
    statusOf: statusOf,
    marksOf: marksOf,
    makeMark: makeMark,
    addMark: addMark,
    updateMark: updateMark,
    removeMark: removeMark,
    toggleNode: toggleNode,
    setAllNodes: setAllNodes,
    setPage: setPage,
    setPosition: setPosition,
    normalizePos: cleanPos,
    posLabel: posLabel,
    stats: stats,
    continueBook: continueBook,
    exportMarkdown: exportMarkdown,
    exportJson: exportJson
  };
});
