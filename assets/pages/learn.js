/* 我的学习：书架 + 阅读台
 *
 * 书目与阅读节点来自 assets/data/learn-books.js（人工维护）；进度、书签、划线、摘录与想法只写本机
 * localStorage（sa.learn[:empId]），可导出 Markdown / JSON，不回写 CRD。PDF 先抽出文字层重排成正文，
 * 不再交给浏览器原生查看器；重排结果缓存在本机 IndexedDB。
 * 纯逻辑在 assets/models/learn-model.js，本文件只负责渲染与交互。 */
(function () {
  'use strict';
  const S = window.SA;
  const M = window.OW_LEARN_MODEL;
  const EM = window.OW_EBOOK_MODEL;
  const EB = window.OW_EBOOK;
  const DATA = window.__SA_LEARN__ || { books: [], goal: {} };
  const BOOKS = Array.isArray(DATA.books) ? DATA.books : [];
  const BOOK = {};
  BOOKS.forEach(function (b) { if (b && b.id) BOOK[b.id] = b; });

  const KEY = 'sa.learn';
  const esc = S.esc;
  const safeUrl = S.safeUrl;
  const rel = function (at) { return S.relAge(at).text; };
  const demo = function (x) { return S.demoText ? S.demoText(String(x == null ? '' : x)) : String(x == null ? '' : x); };
  const FILE_LIMIT = 200 * 1024 * 1024;
  const IDB = { name: 'sa-learn-ebooks', ver: 2, meta: 'meta', files: 'files', texts: 'texts' };
  const TYPE_LABEL = { bookmark: '书签', highlight: '划线', note: '想法' };
  const TAB_OF = { bookmark: 'bookmarks', highlight: 'highlights', note: 'notes' };

  let state = M.emptyState();
  let ui = { filter: 'all', q: '', open: null, tab: 'nodes', editing: null, presetNode: null, confirm: null, formErr: '' };
  let lastFocus = null;
  let toastT = 0;
  let confirmT = 0;
  let fileIndex = {};
  const bundledBusy = {};
  let importTarget = '';
  let unfile = { id: '', timer: 0 };
  let dbPromise = null;
  let readerBusy = false;
  const memFiles = { meta: {}, blob: {}, texts: {} };

  function el(id) { return document.getElementById(id); }
  function storeKey() { try { return S.userKey(KEY); } catch { return KEY; } }

  function loadState() {
    try { return M.normalizeState(JSON.parse(localStorage.getItem(storeKey()) || 'null'), BOOKS); }
    catch { return M.emptyState(); }
  }
  function persist() {
    try { localStorage.setItem(storeKey(), JSON.stringify(state)); }
    catch { flash('本机存储不可用，本次修改只在当前页面生效'); }
  }
  function save() { persist(); render(); }

  /* ---------------- 本机电子书（IndexedDB，文件不上传） ---------------- */
  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      if (!window.indexedDB) { reject(new Error('当前浏览器不支持本机文件存储')); return; }
      const req = indexedDB.open(IDB.name, IDB.ver);
      req.onupgradeneeded = function () {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB.meta)) db.createObjectStore(IDB.meta, { keyPath: 'bookId' });
        if (!db.objectStoreNames.contains(IDB.files)) db.createObjectStore(IDB.files, { keyPath: 'bookId' });
        if (!db.objectStoreNames.contains(IDB.texts)) db.createObjectStore(IDB.texts, { keyPath: 'bookId' });
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error('本机文件存储不可用')); };
    });
    return dbPromise;
  }
  function reqP(req) {
    return new Promise(function (res, rej) {
      req.onsuccess = function () { res(req.result); };
      req.onerror = function () { rej(req.error); };
    });
  }
  function txP(tx) {
    return new Promise(function (res, rej) {
      tx.oncomplete = function () { res(); };
      tx.onerror = function () { rej(tx.error); };
      tx.onabort = function () { rej(tx.error); };
    });
  }
  async function fileMetas() {
    try {
      const db = await openDb();
      return await reqP(db.transaction(IDB.meta, 'readonly').objectStore(IDB.meta).getAll());
    } catch (e) {
      return Object.keys(memFiles.meta).map(function (k) { return memFiles.meta[k]; });
    }
  }
  async function getStoredFile(id) {
    try {
      const db = await openDb();
      const rec = await reqP(db.transaction(IDB.files, 'readonly').objectStore(IDB.files).get(id));
      return (rec && rec.blob) || null;
    } catch (e) {
      return memFiles.blob[id] || null;
    }
  }
  async function putStoredFile(meta, blob) {
    try {
      const db = await openDb();
      const stores = [IDB.meta, IDB.files].filter(function (s) { return db.objectStoreNames.contains(s); });
      const tx = db.transaction(stores, 'readwrite');
      tx.objectStore(IDB.meta).put(meta);
      tx.objectStore(IDB.files).put({ bookId: meta.bookId, blob: blob });
      if (db.objectStoreNames.contains(IDB.texts)) tx.objectStore(IDB.texts).delete(meta.bookId);
      await txP(tx);
      delete memFiles.texts[meta.bookId];
      return true;
    } catch (e) {
      delete memFiles.texts[meta.bookId];
      memFiles.meta[meta.bookId] = meta;
      memFiles.blob[meta.bookId] = blob;
      return false;
    }
  }
  async function delStoredFile(id) {
    try {
      const db = await openDb();
      const stores = [IDB.meta, IDB.files].filter(function (s) { return db.objectStoreNames.contains(s); });
      const tx = db.transaction(stores, 'readwrite');
      tx.objectStore(IDB.meta).delete(id);
      tx.objectStore(IDB.files).delete(id);
      if (db.objectStoreNames.contains(IDB.texts)) tx.objectStore(IDB.texts).delete(id);
      await txP(tx);
    } catch (e) { /* 内存副本下面一并清 */ }
    delete memFiles.meta[id];
    delete memFiles.blob[id];
    delete memFiles.texts[id];
  }
  /* PDF 的文字层重排结果按文件大小校验缓存；同一 PDF 只需解析一次 */
  async function getStoredText(id) {
    try {
      const db = await openDb();
      const rec = await reqP(db.transaction(IDB.texts, 'readonly').objectStore(IDB.texts).get(id));
      return (rec && rec.book) || null;
    } catch (e) {
      return memFiles.texts[id] || null;
    }
  }
  async function putStoredText(id, book, size) {
    const rec = { bookId: id, book: book, size: size, at: new Date().toISOString() };
    try {
      const db = await openDb();
      const tx = db.transaction(IDB.texts, 'readwrite');
      tx.objectStore(IDB.texts).put(rec);
      await txP(tx);
      return true;
    } catch (e) {
      memFiles.texts[id] = book;
      return false;
    }
  }
  async function refreshFileIndex() {
    const list = await fileMetas();
    const next = {};
    list.forEach(function (m) { if (m && m.bookId && BOOK[m.bookId]) next[m.bookId] = m; });
    fileIndex = next;
    render();
    if (ui.open) renderDrawer(false);
  }

  function pickFile(id) {
    if (!BOOK[id]) return;
    importTarget = id;
    const inp = el('lnBookFile');
    if (!inp) { flash('文件选择器未加载'); return; }
    inp.value = '';
    inp.click();
  }

  async function importBook(id, file) {
    const b = BOOK[id];
    if (!b || !file) return;
    if (!/\.(epub|pdf)$/i.test(file.name)) { flash('请选择 .epub 或 .pdf 文件'); return; }
    if (file.size > FILE_LIMIT) { flash('文件超过 200 MB，暂不支持'); return; }
    let kind = '';
    try {
      const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
      kind = EM && EM.isPdfMagic(head) ? 'pdf' : EM && EM.isEpubMagic(head) ? 'epub' : '';
    } catch (e) { kind = ''; }
    if (!kind) { flash('文件内容不是有效的 EPUB / PDF'); return; }
    const meta = { bookId: id, name: file.name, type: kind, size: file.size, at: new Date().toISOString() };
    flash('正在保存到本机…');
    const persisted = await putStoredFile(meta, file);
    fileIndex[id] = meta;
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {}); } catch (e) { /* 忽略 */ }
    render();
    if (ui.open) renderDrawer(false);
    flash(persisted ? '已导入到本机浏览器' : '浏览器限制持久存储，本次会话内可读');
    openReader(id);
  }

  /* 书目里的 file 是站点根相对路径；页面既可挂在 /，也可挂在 /pages/，统一从文档基准回退一层取根 */
  function bookUrl(rel) {
    try { return new URL('../' + rel, document.baseURI).href; } catch (e) { return rel; }
  }

  async function importBundled(id) {
    const b = BOOK[id];
    if (!b || !b.file || bundledBusy[id]) return;
    bundledBusy[id] = true;
    flash('正在载入随包电子书…');
    try {
      const res = await fetch(bookUrl(b.file));
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const blob = await res.blob();
      if (blob.size > FILE_LIMIT) throw new Error('文件超过 200 MB');
      const head = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
      if (!(EM && EM.isPdfMagic(head))) throw new Error('内置文件不是有效的 PDF');
      const meta = {
        bookId: id, name: b.file.split('/').pop(), type: 'pdf',
        size: blob.size, at: new Date().toISOString()
      };
      const persisted = await putStoredFile(meta, blob);
      fileIndex[id] = meta;
      try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {}); } catch (e) { /* 忽略 */ }
      render();
      if (ui.open) renderDrawer(false);
      flash(persisted ? '随包电子书已载入本机' : '浏览器限制持久存储，本次会话内可读');
      openReader(id);
    } catch (e) {
      flash('随包电子书载入失败，请手动选择文件');
      pickFile(id);
    } finally {
      bundledBusy[id] = false;
    }
  }

  /* PDF 只取文字层重排成正文，不再交给浏览器原生查看器；结果按文件大小缓存在本机 */
  async function textBookFor(id, blob, meta) {
    const cached = await getStoredText(id);
    if (cached && cached.size === meta.size && cached.book && cached.book.v === 3
      && Array.isArray(cached.book.chapters)) return cached.book;
    if (!window.OW_PDFTEXT) { flash('PDF 解析模块未加载，请刷新页面'); return null; }
    readerBusy = true;
    try {
      const book = await window.OW_PDFTEXT.extract(blob, function (i, n) {
        if (i === n || i % 5 === 0) flash('正在重排全文… ' + i + '/' + n + ' 页');
      });
      const persisted = await putStoredText(id, book, meta.size);
      if (!persisted) flash('浏览器限制持久存储，重排结果仅本次会话可用');
      return book;
    } catch (e) {
      flash('PDF 文字层解析失败：' + ((e && e.message) || '未知错误'));
      return null;
    } finally {
      readerBusy = false;
    }
  }

  async function openReader(id) {
    const b = BOOK[id];
    if (!b) return;
    if (!EB || !EB.ready) { flash('阅读器未加载，请刷新页面'); return; }
    if (!fileIndex[id]) {
      if (b.file) { importBundled(id); return; }
      pickFile(id);
      return;
    }
    if (readerBusy) { flash('正在准备上一本书的正文，请稍候'); return; }
    const meta = fileIndex[id];
    const blob = await getStoredFile(id);
    if (!blob) {
      delete fileIndex[id];
      flash('本机文件已丢失，请重新导入');
      render();
      if (ui.open) renderDrawer(false);
      pickFile(id);
      return;
    }
    const bs = M.bookState(state, id);
    let textBook = null;
    if (meta.type !== 'epub') {
      textBook = await textBookFor(id, blob, meta);
      if (!textBook) return;
    }
    try {
      await EB.open({
        book: b, kind: textBook ? 'text' : 'epub', blob: blob, textBook: textBook,
        marks: M.marksOf(state, id), pos: bs.pos, name: demo(meta.name), size: meta.size,
        onPos: function (pos) {
          state = M.setPosition(state, b, pos, new Date(), BOOKS);
          persist();
        },
        onMark: function (input) {
          const draft = M.makeMark(Object.assign({ bookId: id }, input), Date.now());
          state = M.addMark(state, draft, BOOKS);
          if (input && input.page) state = M.setPage(state, b, input.page, new Date(), BOOKS);
          persist();
          return M.marksOf(state, id).filter(function (m) { return m.id === draft.id; })[0] || draft;
        },
        onMarkDelete: function (markId) {
          state = M.removeMark(state, markId, BOOKS);
          persist();
          return true;
        },
        onClose: function () { render(); if (ui.open) renderDrawer(false); }
      });
    } catch (e) {
      flash('打开电子书失败：' + ((e && e.message) || '未知错误'));
    }
  }

  async function removeFile(id) {
    clearTimeout(unfile.timer);
    unfile = { id: '', timer: 0 };
    await delStoredFile(id);
    delete fileIndex[id];
    flash('已从本机移除电子书');
    render();
    if (ui.open) renderDrawer(false);
  }

  function flash(msg) {
    const t = el('lnToast');
    if (!t) return;
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastT);
    toastT = setTimeout(function () { t.hidden = true; }, 2200);
  }

  function statusLabel(s) { return s === 'done' ? '已读' : s === 'reading' ? '在读' : '未读'; }
  function tagTone(tone) { return tone === 'blue' ? 'blue' : tone === 'green' ? 'green' : tone === 'amber' ? 'amber' : ''; }
  function nodeName(b, i) { return b.nodes && b.nodes[i] ? b.nodes[i].t : ''; }
  function locText(b, m) {
    const node = m.node != null ? nodeName(b, m.node) : '';
    const ch = !m.loc && m.chapter != null && !node ? '第 ' + (m.chapter + 1) + ' 章' : '';
    return [ch, m.loc || '', node, m.page ? 'p.' + m.page : ''].filter(Boolean).join(' · ');
  }

  /* ---------------- 封面 ---------------- */
  function cover(b, size) {
    const long = String(b.title || '').length > 24 ? ' long' : '';
    return '<div class="ln-cover tone-' + esc(b.tone || 'blue') + (size ? ' ' + size : '') + '" aria-hidden="true">'
      + '<span class="ln-c-spine"></span>'
      + '<span class="ln-c-dir">' + esc(b.dir || '') + '</span>'
      + '<span class="ln-c-mark ln-serif">' + esc(b.mark || b.no || '·') + '</span>'
      + '<span class="ln-c-title' + long + '">' + esc(b.title || '') + '</span>'
      + '<span class="ln-c-sub">' + esc(b.cn || b.sub || '') + '</span>'
      + '<span class="ln-c-foot">SA WORKBENCH · FY27</span>'
      + '</div>';
  }

  /* ---------------- 顶部 ---------------- */
  function renderHero(st) {
    const goal = DATA.goal || {};
    const cont = M.continueBook(BOOKS, state);
    const allDone = st.total > 0 && st.done === st.total;
    let html = '<article class="ln-goal">'
      + '<div class="ln-goal-main">'
      + '<span class="ln-kicker">' + esc(goal.period || 'FY27') + ' · ' + esc(goal.source || 'OKR') + '</span>'
      + '<h3 class="ln-serif">今年读三本书</h3>'
      + '<p>' + esc(goal.note || '按 AI Agent 架构、工业软件 / 数字孪生、技术管理三个方向各读一本。') + '</p>'
      + '<div class="ln-goal-tags">' + BOOKS.map(function (b) {
        return '<span class="ln-gtag tone-' + esc(b.tone || 'blue') + '">' + esc(b.dir || b.title) + '</span>';
      }).join('') + '</div>'
      + '<a class="ln-goal-link" href="' + esc(safeUrl(goal.href || 'okr.html')) + '">在 OKR 中查看 ' + esc(goal.kr || 'KR2') + ' →</a>'
      + '</div>'
      + '<div class="ln-goal-side">'
      + '<div class="ln-ring" style="--p:' + st.avgPct + '%"><div><b class="ln-serif">' + st.avgPct + '<i>%</i></b><span>平均进度</span></div></div>'
      + '<div class="ln-goal-count"><b>' + st.done + '</b> / ' + st.total + ' 本已读</div>'
      + '</div></article>';

    if (cont) {
      const pct = cont.pct;
      const bs = cont.state;
      const hasFile = !!fileIndex[cont.book.id] || !!cont.book.file;
      const posText = M.posLabel(bs.pos);
      html += '<article class="ln-continue">'
        + '<span class="ln-kicker">' + (allDone ? '三本收齐' : '继续阅读') + '</span>'
        + '<div class="ln-cont-body">' + cover(cont.book, 'sm')
        + '<div class="ln-cont-main">'
        + '<h4 class="ln-serif">' + esc(cont.book.title) + '</h4>'
        + '<p>' + esc(cont.book.cn || cont.book.sub || '') + '</p>'
        + '<div class="ln-bar"><i style="width:' + pct + '%"></i></div>'
        + '<div class="ln-cont-meta">' + statusLabel(cont.status) + ' · ' + pct + '%'
        + (bs.page ? ' · 读到 p.' + esc(bs.page) : '')
        + (posText ? ' · 读到 ' + esc(posText) : '') + '</div>'
        + '<div class="ln-cont-acts">'
        + '<button type="button" class="ln-btn primary" data-ln-open="' + esc(cont.book.id) + '"'
        + (allDone ? ' data-ln-open-tab="notes"' : '') + '>' + (allDone ? '回看记录' : '打开阅读台') + '</button>'
        + (hasFile ? '<button type="button" class="ln-btn" data-ln-read="' + esc(cont.book.id) + '">'
          + (bs.pos ? '继续阅读' : '阅读电子书') + '</button>' : '')
        + '</div></div></div></article>';
    }
    el('lnHero').innerHTML = html;
  }

  function renderKpis(st) {
    el('lnKpis').innerHTML = ''
      + '<div class="ln-kpi done"><b>' + st.done + '</b><span>本已读</span></div>'
      + '<div class="ln-kpi reading"><b>' + st.reading + '</b><span>本在读</span></div>'
      + '<div class="ln-kpi mark"><b>' + st.bookmarks + '</b><span>条书签</span></div>'
      + '<div class="ln-kpi hl"><b>' + st.highlights + '</b><span>条划线</span></div>'
      + '<div class="ln-kpi note"><b>' + st.notes + '</b><span>条想法</span></div>';
  }

  function renderCounts(st) {
    const set = function (id, n) { const e = el(id); if (e) e.textContent = n; };
    set('lnCAll', st.total); set('lnCReading', st.reading); set('lnCUnread', st.unread); set('lnCDone', st.done);
  }

  /* ---------------- 书架 ---------------- */
  function card(r) {
    const b = r.book, bs = r.state;
    const bm = M.marksOf(state, b.id, 'bookmark').length;
    const hl = M.marksOf(state, b.id, 'highlight').length;
    const nt = M.marksOf(state, b.id, 'note').length;
    const totalNodes = (b.nodes || []).length;
    const meta = fileIndex[b.id];
    const posText = M.posLabel(bs.pos);
    return '<div class="ln-card" role="button" tabindex="0" data-ln-open="' + esc(b.id) + '"'
      + ' aria-label="打开《' + esc(b.title) + '》阅读台">'
      + cover(b)
      + '<div class="ln-card-main">'
      + '<div class="ln-card-top"><span class="tag ' + tagTone(b.tone) + '">' + esc(b.dir || '') + '</span>'
      + '<span class="ln-st ' + r.status + '">' + statusLabel(r.status) + '</span></div>'
      + '<h4 class="ln-card-title">' + esc(b.title) + '</h4>'
      + '<p class="ln-card-cn">' + esc(b.cn || '') + '</p>'
      + '<p class="ln-card-author">' + esc(b.author || '') + ' · ' + esc(b.pub || '') + '</p>'
      + '<p class="ln-card-why">' + esc(b.why || '') + '</p>'
      + '<div class="ln-card-prog"><div class="ln-bar"><i style="width:' + r.pct + '%"></i></div><span>' + r.pct + '%</span></div>'
      + (posText ? '<p class="ln-card-pos">上次读到 ' + esc(posText) + '</p>' : '')
      + '<div class="ln-card-file">'
      + (meta
        ? '<span class="ln-file-badge">' + (meta.type === 'pdf' ? 'PDF' : 'EPUB') + '</span><span class="ln-file-name">' + esc(demo(meta.name)) + '</span>'
        : b.file
          ? '<span class="ln-file-badge">随包</span><span class="ln-file-name">PDF</span>'
          : '<span class="ln-file-none">未导入电子书</span>')
      + '<button type="button" class="ln-mini ln-read-btn" data-ln-read="' + esc(b.id) + '">'
      + (meta ? '阅读' : b.file ? '载入' : '导入电子书') + '</button></div>'
      + '<div class="ln-card-foot"><span>' + bs.done.length + '/' + totalNodes + ' 节点</span>'
      + '<span>书签 ' + bm + ' · 划线 ' + hl + ' · 想法 ' + nt + '</span><span class="ln-go">进入阅读台 →</span></div>'
      + '</div></div>';
  }

  function renderShelf(st) {
    const q = ui.q;
    const rows = st.rows.filter(function (r) {
      if (ui.filter !== 'all' && r.status !== ui.filter) return false;
      if (!q) return true;
      const b = r.book;
      return [b.title, b.cn, b.sub, b.dir, b.author].join(' ').toLowerCase().indexOf(q) >= 0;
    });
    el('lnShelf').innerHTML = rows.length
      ? rows.map(card).join('')
      : '<div class="ln-empty card">' + (q ? '没有匹配「' + esc(ui.q) + '」的书。' : '这个筛选下还没有书。') + '</div>';
    const nodeTotal = BOOKS.reduce(function (n, b) { return n + ((b.nodes || []).length); }, 0);
    el('lnShelfHint').textContent = BOOKS.length + ' 本 · ' + nodeTotal + ' 个阅读节点 · 节点为工作台整理，非原书目录';
    document.querySelectorAll('#lnFilter button').forEach(function (btn) {
      btn.classList.toggle('on', btn.getAttribute('data-ln-filter') === ui.filter);
    });
  }

  /* ---------------- 阅读记录 ---------------- */
  function markRow(m) {
    const b = BOOK[m.bookId];
    if (!b) return '';
    const loc = locText(b, m);
    return '<div class="ln-frow"><span class="ln-fdot ' + (m.type === 'note' ? 'note' : m.type === 'highlight' ? 'hl' : '') + '"></span>'
      + '<div class="ln-fmain"><div class="ln-fhead">'
      + '<button type="button" class="ln-fbook" data-ln-open="' + esc(b.id) + '" data-ln-open-tab="' + (TAB_OF[m.type] || 'bookmarks') + '">' + esc(b.title) + '</button>'
      + '<span class="ln-fmeta">' + (TYPE_LABEL[m.type] || '书签') + ' · ' + esc(rel(m.at)) + '</span></div>'
      + (m.quote ? '<blockquote class="ln-fquote">' + esc(demo(m.quote)) + '</blockquote>' : '')
      + (m.text ? '<p class="ln-ftext">' + esc(demo(m.text)) + '</p>' : '')
      + (loc ? '<div class="ln-floc">' + esc(loc) + '</div>' : '')
      + '</div></div>';
  }

  function renderFeed() {
    const all = M.marksOf(state);
    const list = all.slice(0, 12);
    el('lnFeedHint').textContent = all.length ? '共 ' + all.length + ' 条 · 最近优先' + (all.length > list.length ? ' · 显示最近 12 条' : '') : '';
    el('lnFeed').innerHTML = list.length
      ? list.map(markRow).join('')
      : '<div class="ln-fempty">还没有记录。打开任意一本书，选中正文里的句子就能划线、写想法或复制；也可以勾选阅读节点。</div>';
  }

  function renderFoot() {
    el('lnFoot').innerHTML = '<b>数据边界</b>：进度、书签、划线与想法只写入本机浏览器（localStorage · sa.learn），电子书文件与 PDF 重排结果只存本机 IndexedDB，不上传、不回写 CRD。'
      + '清理站点数据会丢失，重要内容请先「导出笔记」。书目与阅读节点维护在 <code>assets/data/learn-books.js</code>'
      + (DATA.updatedAt ? '（更新 ' + esc(DATA.updatedAt) + '）' : '') + '。';
  }

  /* ---------------- 阅读台 ---------------- */
  function fileHtml(b) {
    const meta = fileIndex[b.id];
    if (!meta) {
      if (b.file) {
        return '<span class="ln-file-none">随包 PDF 已随工作台提供，打开时载入本机并重排成正文，不上传。</span>'
          + '<button type="button" class="ln-btn primary" data-ln-read="' + esc(b.id) + '">载入并阅读</button>';
      }
      return '<span class="ln-file-none">尚未导入电子书。PDF 会先抽出文字层重排成正文，EPUB 直接阅读；文件只存本机浏览器，不上传。</span>'
        + '<button type="button" class="ln-btn primary" data-ln-read="' + esc(b.id) + '">导入电子书</button>';
    }
    const armed = unfile.id === b.id;
    const tag = meta.type === 'pdf' ? 'PDF · 重排' : 'EPUB';
    return '<span class="ln-file-badge">' + tag + '</span>'
      + '<span class="ln-file-name">' + esc(demo(meta.name)) + ' · ' + esc(EM ? EM.formatBytes(meta.size) : '') + '</span>'
      + '<button type="button" class="ln-btn primary" data-ln-read="' + esc(b.id) + '">打开阅读</button>'
      + '<button type="button" class="ln-btn ghost' + (armed ? ' danger-armed' : '') + '" data-ln-unfile="' + esc(b.id) + '">'
      + (armed ? '确认移除' : '移除') + '</button>';
  }

  function renderDrawer(resetScroll) {
    const b = ui.open ? BOOK[ui.open] : null;
    if (!b) return;
    const bs = M.bookState(state, b.id);
    const pct = M.progressOf(b, bs);
    const bms = M.marksOf(state, b.id, 'bookmark');
    const hls = M.marksOf(state, b.id, 'highlight');
    const nts = M.marksOf(state, b.id, 'note');
    el('lnDKicker').textContent = (b.dir || '') + ' · ' + (b.no || '');
    el('lnDTitle').textContent = b.title + (b.cn ? ' · ' + b.cn : '');

    const html = '<div class="ln-dtop">' + cover(b, 'lg')
      + '<div class="ln-dmeta"><span class="tag ' + tagTone(b.tone) + '">' + esc(b.dir || '') + '</span>'
      + '<h4>' + esc(b.title) + '</h4>'
      + (b.cn ? '<p class="ln-dcn">' + esc(b.cn) + '</p>' : '')
      + (b.sub ? '<p class="ln-dsub">' + esc(b.sub) + '</p>' : '')
      + '<p class="ln-dby">' + esc(b.author || '') + ' · ' + esc(b.pub || '') + '</p>'
      + (b.link ? '<a href="' + esc(safeUrl(b.link)) + '" target="_blank" rel="noopener">书目信息 ↗</a>' : '')
      + '</div></div>'
      + (b.why ? '<p class="ln-why">' + esc(b.why) + '</p>' : '')
      + '<div class="ln-dprog">'
      + '<div class="ln-dp-row"><b class="ln-serif">' + pct + '%</b>'
      + '<span>' + bs.done.length + ' / ' + (b.nodes || []).length + ' 个阅读节点 · ' + statusLabel(M.statusOf(b, bs, bms.length + hls.length + nts.length > 0))
      + (M.posLabel(bs.pos) ? ' · 读到 ' + esc(M.posLabel(bs.pos)) : '') + '</span>'
      + '<button type="button" class="ln-btn' + (pct >= 100 ? '' : ' primary') + '" data-ln-all="' + (pct >= 100 ? 'off' : 'on') + '">'
      + (pct >= 100 ? '取消已读' : '标记整本已读') + '</button></div>'
      + '<div class="ln-bar big"><i style="width:' + pct + '%"></i></div>'
      + '<div class="ln-dp-row2"><label>当前页 <input id="lnPageIn" type="number" min="0" inputmode="numeric" value="' + esc(bs.page || '') + '" placeholder="—"></label>'
      + '<button type="button" class="ln-btn" data-ln-page="1">记录页</button>'
      + '<span class="ln-dp-hint">书签 / 想法里的页码会同步到这里</span></div>'
      + '<div class="ln-dfile">' + fileHtml(b) + '</div>'
      + '</div>'
      + '<div class="ln-tabs" role="tablist" aria-label="阅读台分区">'
      + tabBtn('nodes', '阅读节点', (b.nodes || []).length, ui.tab)
      + tabBtn('bookmarks', '书签', bms.length, ui.tab)
      + tabBtn('highlights', '划线', hls.length, ui.tab)
      + tabBtn('notes', '想法', nts.length, ui.tab)
      + '</div>'
      + '<div class="ln-tabp" id="lnDPanel">' + panelHtml(b, bs) + '</div>';

    const sc = el('lnDScroll');
    const y = sc ? sc.scrollTop : 0;
    const active = document.activeElement;
    const focusId = active && active.id;
    sc.innerHTML = html;
    sc.scrollTop = resetScroll ? 0 : y;
    if (focusId) { const f = document.getElementById(focusId); if (f) try { f.focus(); } catch { /* 忽略 */ } }
  }

  function tabBtn(id, label, n, cur) {
    return '<button type="button" class="ln-tab' + (id === cur ? ' on' : '') + '" role="tab" aria-selected="' + (id === cur) + '"'
      + ' data-ln-tab="' + id + '">' + esc(label) + '<span class="n">' + n + '</span></button>';
  }

  function panelHtml(b, bs) {
    if (ui.tab === 'bookmarks') return bookmarksPanel(b);
    if (ui.tab === 'highlights') return highlightsPanel(b);
    if (ui.tab === 'notes') return notesPanel(b);
    return nodesPanel(b, bs);
  }

  function nodesPanel(b, bs) {
    return '<div class="ln-nodes">' + (b.nodes || []).map(function (n, i) {
      const on = bs.done.indexOf(i) >= 0;
      const bm = M.marksOf(state, b.id, 'bookmark').filter(function (m) { return m.node === i; }).length;
      return '<div class="ln-node' + (on ? ' on' : '') + '">'
        + '<button type="button" class="ln-check' + (on ? ' on' : '') + '" role="checkbox" aria-checked="' + on + '"'
        + ' data-ln-node="' + i + '" aria-label="' + (on ? '取消已读' : '标记已读') + '：' + esc(n.t) + '">'
        + '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg></button>'
        + '<div class="ln-node-main"><b>' + (i + 1) + '. ' + esc(n.t) + '</b><p>' + esc(n.d || '') + '</p></div>'
        + '<div class="ln-node-side">' + (bm ? '<span class="ln-bmc">' + bm + ' 书签</span>' : '')
        + '<button type="button" class="ln-mini" data-ln-quickbm="' + i + '">加书签</button></div></div>';
    }).join('') + '</div>';
  }

  function optionsHtml(b, selected) {
    return '<option value="">不指定节点</option>' + (b.nodes || []).map(function (n, i) {
      return '<option value="' + i + '"' + (selected === i ? ' selected' : '') + '>' + (i + 1) + '. ' + esc(n.t) + '</option>';
    }).join('');
  }

  function editingMark(kind) {
    if (!ui.editing) return null;
    const m = M.marksOf(state, ui.open).filter(function (x) { return x.id === ui.editing && x.type === kind; })[0];
    return m || null;
  }

  function bookmarksPanel(b) {
    const edit = editingMark('bookmark');
    const node = edit ? edit.node : ui.presetNode;
    return '<form class="ln-form" data-ln-form="bookmark">'
      + '<div class="ln-form-h">' + (edit ? '编辑书签' : '添加书签') + '<span>记下位置与摘录，之后可一键回到节点</span></div>'
      + (edit && edit.loc ? '<div class="ln-floc">电子书位置：' + esc(edit.loc) + '</div>' : '')
      + '<div class="ln-frow"><label>阅读节点<select name="node">' + optionsHtml(b, node) + '</select></label>'
      + '<label>页码<input name="page" type="number" min="0" inputmode="numeric" placeholder="42" value="' + esc(edit ? edit.page : '') + '"></label></div>'
      + '<label>原文摘录<textarea name="quote" rows="2" placeholder="原书句子，可留空">' + esc(edit ? edit.quote : '') + '</textarea></label>'
      + '<label>备注<textarea name="text" rows="2" placeholder="为什么重要 / 对客怎么用，可留空">' + esc(edit ? edit.text : '') + '</textarea></label>'
      + (ui.formErr ? '<div class="ln-err">' + esc(ui.formErr) + '</div>' : '')
      + '<div class="ln-fact"><button type="submit" class="ln-btn primary">' + (edit ? '保存修改' : '添加书签') + '</button>'
      + (edit ? '<button type="button" class="ln-btn ghost" data-ln-cancel="1">取消</button>' : '')
      + '<span class="ln-dp-hint">至少填写节点、页码、摘录或备注中的一项</span></div></form>'
      + markList(b, 'bookmark');
  }

  function notesPanel(b) {
    const edit = editingMark('note');
    const node = edit ? edit.node : ui.presetNode;
    return '<form class="ln-form" data-ln-form="note">'
      + '<div class="ln-form-h">' + (edit ? '编辑想法' : '写一条想法') + '<span>结论、疑问或可复用的对客话术</span></div>'
      + (edit && edit.loc ? '<div class="ln-floc">电子书位置：' + esc(edit.loc) + '</div>' : '')
      + '<div class="ln-frow"><label>关联节点<select name="node">' + optionsHtml(b, node) + '</select></label>'
      + '<label>页码<input name="page" type="number" min="0" inputmode="numeric" placeholder="—" value="' + esc(edit ? edit.page : '') + '"></label></div>'
      + '<label>想法<textarea name="text" rows="3" placeholder="这条想法想留下什么？">' + esc(edit ? edit.text : '') + '</textarea></label>'
      + (ui.formErr ? '<div class="ln-err">' + esc(ui.formErr) + '</div>' : '')
      + '<div class="ln-fact"><button type="submit" class="ln-btn primary">' + (edit ? '保存修改' : '保存想法') + '</button>'
      + (edit ? '<button type="button" class="ln-btn ghost" data-ln-cancel="1">取消</button>' : '')
      + '</div></form>'
      + markList(b, 'note');
  }

  function highlightsPanel(b) {
    if (!M.marksOf(state, b.id, 'highlight').length) {
      return '<div class="ln-empty2">还没有划线。打开阅读台，选中正文里的句子，点「划线」即可留存；点划线本身可以回到原文位置。</div>'
        + '<div class="ln-dp-hint">划线与想法、书签一样只存本机，可导出 Markdown。</div>';
    }
    return '<div class="ln-dp-hint">划线在阅读台里产生，点条目可回到原句。</div>' + markList(b, 'highlight');
  }

  function markList(b, kind) {
    const list = M.marksOf(state, b.id, kind);
    if (!list.length) {
      return '<div class="ln-empty2">' + (kind === 'highlight'
        ? '还没有划线。在阅读台选中正文即可划线。'
        : kind === 'note'
          ? '还没有想法。读到有判断的段落，随手记一条。'
          : '还没有书签。在阅读节点右侧点「加书签」，或在上方表单添加。') + '</div>';
    }
    return list.map(function (m) {
      const loc = locText(b, m);
      const armed = ui.confirm === m.id;
      return '<div class="ln-mark' + (kind === 'highlight' ? ' hl' : '') + '">'
        + '<div class="ln-mark-h"><span class="tag ' + (kind === 'note' ? 'amber' : kind === 'highlight' ? 'green' : 'blue') + '">' + (TYPE_LABEL[kind] || '书签') + '</span>'
        + (loc ? '<span>' + esc(loc) + '</span>' : '')
        + '<span class="ln-mark-t">' + esc(rel(m.at)) + '</span></div>'
        + (m.quote ? '<blockquote>' + esc(demo(m.quote)) + '</blockquote>' : '')
        + (m.text ? '<p>' + esc(demo(m.text)) + '</p>' : '')
        + '<div class="ln-mark-a">'
        + (kind === 'highlight' ? '' : '<button type="button" data-ln-edit="' + esc(m.id) + '">编辑</button>')
        + '<button type="button" class="danger' + (armed ? ' danger-armed' : '') + '" data-ln-del="' + esc(m.id) + '">'
        + (armed ? '确认删除' : '删除') + '</button></div></div>';
    }).join('');
  }

  function render() {
    const st = M.stats(BOOKS, state);
    renderHero(st);
    renderKpis(st);
    renderCounts(st);
    renderShelf(st);
    renderFeed();
    renderFoot();
    if (ui.open) renderDrawer(false);
  }

  /* ---------------- 抽屉开关 ---------------- */
  function openDrawer(id, tab) {
    if (!BOOK[id]) return;
    ui.open = id;
    ui.tab = tab === 'bookmarks' || tab === 'highlights' || tab === 'notes' ? tab : 'nodes';
    ui.editing = null; ui.presetNode = null; ui.confirm = null; ui.formErr = '';
    lastFocus = document.activeElement;
    renderDrawer(true);
    const d = el('lnDrawer');
    d.hidden = false;
    document.documentElement.classList.add('ln-lock');
    requestAnimationFrame(function () { d.classList.add('on'); });
    setTimeout(function () { const p = d.querySelector('.ln-panel'); if (p) p.focus(); }, 30);
  }

  function closeDrawer() {
    const d = el('lnDrawer');
    d.classList.remove('on');
    document.documentElement.classList.remove('ln-lock');
    ui.open = null; ui.editing = null; ui.presetNode = null; ui.confirm = null; ui.formErr = '';
    clearTimeout(confirmT);
    setTimeout(function () { if (!ui.open) d.hidden = true; }, 220);
    if (lastFocus && document.contains(lastFocus)) { try { lastFocus.focus(); } catch { /* 忽略 */ } }
  }

  function focusForm() {
    setTimeout(function () {
      const f = document.querySelector('#lnDScroll form[data-ln-form] textarea');
      if (f) { try { f.focus(); f.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch { /* 忽略 */ } }
    }, 40);
  }

  /* ---------------- 事件：点击 ---------------- */
  function onClick(e) {
    const t = e.target.closest('[data-ln-read],[data-ln-unfile],[data-ln-open],[data-ln-close],[data-ln-filter],[data-ln-tab],[data-ln-node],[data-ln-all],[data-ln-page],[data-ln-quickbm],[data-ln-edit],[data-ln-del],[data-ln-cancel],[data-ln-export]');
    if (!t) return;

    if (t.hasAttribute('data-ln-read')) {
      openReader(t.getAttribute('data-ln-read'));
      return;
    }
    if (t.hasAttribute('data-ln-unfile')) {
      const id = t.getAttribute('data-ln-unfile');
      if (unfile.id === id) { removeFile(id); return; }
      clearTimeout(unfile.timer);
      unfile.id = id;
      renderDrawer(false);
      unfile.timer = setTimeout(function () {
        if (unfile.id === id) { unfile.id = ''; if (ui.open) renderDrawer(false); }
      }, 3200);
      return;
    }
    if (t.hasAttribute('data-ln-export')) {
      exportFile(t.getAttribute('data-ln-export'));
      return;
    }
    if (t.hasAttribute('data-ln-close')) { closeDrawer(); return; }
    if (t.hasAttribute('data-ln-open')) {
      openDrawer(t.getAttribute('data-ln-open'), t.getAttribute('data-ln-open-tab'));
      return;
    }
    if (t.hasAttribute('data-ln-filter')) {
      ui.filter = t.getAttribute('data-ln-filter');
      renderShelf(M.stats(BOOKS, state));
      return;
    }

    const b = ui.open ? BOOK[ui.open] : null;
    if (!b) return;

    if (t.hasAttribute('data-ln-tab')) {
      ui.tab = t.getAttribute('data-ln-tab');
      ui.editing = null; ui.presetNode = null; ui.confirm = null; ui.formErr = '';
      renderDrawer(true);
      return;
    }
    if (t.hasAttribute('data-ln-node')) {
      state = M.toggleNode(state, b, Number(t.getAttribute('data-ln-node')), new Date(), BOOKS);
      save();
      return;
    }
    if (t.hasAttribute('data-ln-all')) {
      const on = t.getAttribute('data-ln-all') === 'on';
      state = M.setAllNodes(state, b, on, new Date(), BOOKS);
      save();
      flash(on ? '已标记整本读完' : '已取消整本已读');
      return;
    }
    if (t.hasAttribute('data-ln-page')) {
      const input = el('lnPageIn');
      state = M.setPage(state, b, input ? input.value : 0, new Date(), BOOKS);
      save();
      flash('当前页已记录');
      return;
    }
    if (t.hasAttribute('data-ln-quickbm')) {
      ui.tab = 'bookmarks'; ui.editing = null; ui.formErr = '';
      ui.presetNode = Number(t.getAttribute('data-ln-quickbm'));
      renderDrawer(false);
      focusForm();
      return;
    }
    if (t.hasAttribute('data-ln-edit')) {
      const id = t.getAttribute('data-ln-edit');
      const m = M.marksOf(state, ui.open).filter(function (x) { return x.id === id; })[0];
      if (!m) return;
      ui.tab = TAB_OF[m.type] || 'bookmarks';
      ui.editing = id; ui.presetNode = null; ui.confirm = null; ui.formErr = '';
      renderDrawer(false);
      focusForm();
      return;
    }
    if (t.hasAttribute('data-ln-del')) {
      const id = t.getAttribute('data-ln-del');
      if (ui.confirm === id) {
        clearTimeout(confirmT);
        state = M.removeMark(state, id, BOOKS);
        ui.confirm = null;
        save();
        flash('已删除');
      } else {
        ui.confirm = id;
        renderDrawer(false);
        clearTimeout(confirmT);
        confirmT = setTimeout(function () {
          if (ui.confirm === id) { ui.confirm = null; if (ui.open) renderDrawer(false); }
        }, 3200);
      }
      return;
    }
    if (t.hasAttribute('data-ln-cancel')) {
      ui.editing = null; ui.formErr = ''; ui.confirm = null;
      renderDrawer(false);
    }
  }

  /* ---------------- 事件：提交表单 ---------------- */
  function onSubmit(e) {
    const form = e.target.closest ? e.target.closest('form[data-ln-form]') : null;
    if (!form) return;
    e.preventDefault();
    const b = ui.open ? BOOK[ui.open] : null;
    if (!b) return;
    const kind = form.getAttribute('data-ln-form');
    const fd = new FormData(form);
    const nodeRaw = fd.get('node');
    const node = nodeRaw === null || nodeRaw === '' ? null : Number(nodeRaw);
    const page = String(fd.get('page') || '').trim();
    const quote = String(fd.get('quote') || '').trim();
    const text = String(fd.get('text') || '').trim();
    const now = new Date();

    if (kind === 'bookmark') {
      if (node == null && !page && !quote && !text) { ui.formErr = '至少填写节点、页码、摘录或备注中的一项'; renderDrawer(false); return; }
      if (ui.editing) {
        state = M.updateMark(state, ui.editing, { node: node, page: page, quote: quote, text: text, at: now.toISOString() }, BOOKS);
        if (page) state = M.setPage(state, b, page, now, BOOKS);
        ui.editing = null;
        flash('书签已更新');
      } else {
        const mark = M.makeMark({ bookId: b.id, type: 'bookmark', node: node, page: page, quote: quote, text: text }, now.getTime());
        state = M.addMark(state, mark, BOOKS);
        if (page) state = M.setPage(state, b, page, now, BOOKS);
        flash('书签已添加');
      }
    } else {
      if (!text) { ui.formErr = '想法正文不能为空'; renderDrawer(false); return; }
      if (ui.editing) {
        state = M.updateMark(state, ui.editing, { node: node, page: page, text: text, at: now.toISOString() }, BOOKS);
        if (page) state = M.setPage(state, b, page, now, BOOKS);
        ui.editing = null;
        flash('想法已更新');
      } else {
        const mark = M.makeMark({ bookId: b.id, type: 'note', node: node, page: page, text: text }, now.getTime());
        state = M.addMark(state, mark, BOOKS);
        if (page) state = M.setPage(state, b, page, now, BOOKS);
        flash('想法已保存');
      }
    }
    ui.formErr = ''; ui.presetNode = null;
    save();
  }

  /* ---------------- 导出 ---------------- */
  function exportFile(kind) {
    const now = new Date();
    const ymd = now.getFullYear() + String(now.getMonth() + 1).padStart(2, '0') + String(now.getDate()).padStart(2, '0');
    const period = (DATA.goal && DATA.goal.period) || 'FY27';
    const md = kind === 'md';
    const text = md ? M.exportMarkdown(DATA, state, now) : M.exportJson(DATA, state, now);
    const blob = new Blob([text], { type: md ? 'text/markdown;charset=utf-8' : 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.download = '我的学习-' + period + '-' + ymd + (md ? '.md' : '.json');
    a.href = url;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 3000);
    flash(md ? '阅读记录已导出 Markdown' : '数据已导出 JSON');
  }

  /* ---------------- 键盘与静态事件 ---------------- */
  function focusables(panel) {
    return Array.prototype.slice.call(panel.querySelectorAll('button,[href],input,select,textarea,[tabindex]:not([tabindex="-1"])'))
      .filter(function (n) { return !n.disabled && n.offsetParent !== null; });
  }

  function onKeydown(e) {
    if (e.key === 'Escape') {
      if (ui.open) { closeDrawer(); return; }
      const s = el('lnSearch');
      if (s && s.value) { s.value = ''; ui.q = ''; renderShelf(M.stats(BOOKS, state)); }
      return;
    }
    if (ui.open && e.key === 'Tab') {
      const panel = document.querySelector('.ln-panel');
      if (!panel) return;
      const list = focusables(panel);
      if (!list.length) return;
      const first = list[0], last = list[list.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      return;
    }
    const card = e.target.closest ? e.target.closest('.ln-card') : null;
    if (card && !(e.target.closest && e.target.closest('[data-ln-read],[data-ln-unfile]')) && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      openDrawer(card.getAttribute('data-ln-open'));
    }
  }

  function bind() {
    document.addEventListener('click', onClick);
    document.addEventListener('submit', onSubmit);
    document.addEventListener('keydown', onKeydown);
    const search = el('lnSearch');
    if (search) {
      search.addEventListener('input', function () {
        ui.q = search.value.trim().toLowerCase();
        renderShelf(M.stats(BOOKS, state));
      });
    }
    const bookFile = el('lnBookFile');
    if (bookFile) {
      bookFile.addEventListener('change', function (e) {
        const f = e.target.files && e.target.files[0];
        e.target.value = '';
        if (f) importBook(importTarget, f);
      });
    }
  }

  function start() {
    if (!BOOKS.length) {
      el('lnHero').innerHTML = '<div class="card pad"><b>学习书目未配置</b>'
        + '<div class="ln-foot" style="margin-top:6px">在 <code>assets/data/learn-books.js</code> 填入书目与阅读节点后刷新本页。</div></div>';
      return;
    }
    state = loadState();
    bind();
    render();
    refreshFileIndex();
    S.onUser(function () { state = loadState(); render(); });
  }

  S.boot(start);
})();
