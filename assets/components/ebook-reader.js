/* Open Workbench · 电子书阅读器（全屏层）
 *
 * 两种来源，同一套阅读界面：
 *   · PDF：页面层先用 assets/components/pdf-text.js 抽出文字层，再由
 *     assets/models/pdf-text-model.js 重排成章节 / 段落（ctx.textBook）。
 *     阅读器只渲染重排后的正文，不再调起浏览器原生 PDF 查看器。
 *   · EPUB：assets/models/ebook-model.js 解包，正文按章取回。
 * 正文统一放在 sandbox="allow-same-origin" 的 iframe 内，文档自带 CSP，脚本 / 表单 /
 * 远程资源全部剥离；划线与想法由页面层（learn.js）落库，本组件只回传。
 * 依赖：window.OW_EBOOK_MODEL、window.OW_PDF_TEXT、window.SA（safeUrl）。 */
(function () {
  'use strict';
  const EM = window.OW_EBOOK_MODEL;
  const PT = window.OW_PDF_TEXT;

  const MIME = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
    svg: 'image/svg+xml', bmp: 'image/bmp', woff: 'font/woff', woff2: 'font/woff2',
    ttf: 'font/ttf', otf: 'font/otf'
  };
  const PREF_KEY = 'sa.learn.reader';
  const THEMES = ['paper', 'sepia', 'night'];
  const THEME_LABEL = { paper: '纸', sepia: '米', night: '夜' };
  const TABS = [['toc', '目录'], ['notes', '笔记'], ['search', '搜索']];
  const MARK_LABEL = { bookmark: '书签', note: '想法', highlight: '划线' };

  let root, frame, titleEl, subEl, sideEl, loading, hint, locEl, pctEl, barEl, metaEl, toastEl;
  let ctx = null;
  let kind = '';
  let info = null;
  let tb = null;
  let marks = [];
  let chapter = 0;
  let ratio = 0;
  let pendingHash = '';
  let pendingRestore = 0;
  let pendingBlock = null;
  let pendingMark = '';
  let restoring = false;
  let saveTimer = 0;
  let toastTimer = 0;
  let armTimer = 0;
  let armedId = '';
  let pendingSel = null;
  let sideOpen = false;
  let sideTab = 'toc';
  let searchQ = '';
  let searchHits = [];
  let lastFocus = null;
  let isOpen = false;
  let urls = [];
  let urlCache = new Map();
  let pref = { theme: 'paper', font: 18 };

  function $(id) { return document.getElementById(id); }
  function escText(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function escAttr(s) { return escText(s).replace(/'/g, '&#39;'); }

  function readPref() {
    try {
      const raw = JSON.parse(localStorage.getItem(PREF_KEY) || 'null');
      if (raw && THEMES.indexOf(raw.theme) >= 0) pref.theme = raw.theme;
      const f = Number(raw && raw.font);
      if (isFinite(f) && f >= 14 && f <= 26) pref.font = Math.round(f);
    } catch (e) { /* 默认即可 */ }
  }
  function savePref() {
    try { localStorage.setItem(PREF_KEY, JSON.stringify(pref)); } catch (e) { /* 忽略 */ }
  }

  function toast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.hidden = true; }, 1800);
  }

  function setLoading(text) {
    if (!loading) return;
    loading.hidden = !text;
    if (text) loading.textContent = text;
  }
  function setHint(text) {
    if (!hint) return;
    hint.hidden = !text;
    hint.textContent = text || '';
  }

  function mimeOf(path) {
    const m = /\.([a-z0-9]+)$/i.exec(String(path || ''));
    return (m && MIME[m[1].toLowerCase()]) || 'application/octet-stream';
  }
  function resetUrls() {
    urls.forEach(function (u) { try { URL.revokeObjectURL(u); } catch (e) { /* 忽略 */ } });
    urls = [];
    urlCache = new Map();
  }
  function blobFor(path, bytes) {
    if (urlCache.has(path)) return urlCache.get(path);
    const u = URL.createObjectURL(new Blob([bytes], { type: mimeOf(path) }));
    urlCache.set(path, u);
    urls.push(u);
    return u;
  }
  function assetUrl(ref, basePath) {
    const raw = String(ref || '').trim();
    if (!raw || /^data:/i.test(raw)) return raw;
    if (/^(https?:)?\/\//i.test(raw)) return '';
    if (/^(javascript|vbscript):/i.test(raw)) return '';
    const p = EM.resolvePath(EM.dirOf(basePath), raw);
    const b = EM.lookupEntry(info.entries, p.path);
    return b ? blobFor(p.path, b) : '';
  }

  function rewriteCss(text, basePath) {
    let css = String(text || '').replace(/@import[^;]+;/gi, '');
    css = css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, function (m, q, ref) {
      const u = assetUrl(ref, basePath);
      return u ? 'url("' + u + '")' : m;
    });
    return css;
  }

  function collectCss(doc, chapterPath) {
    const parts = [];
    doc.querySelectorAll('link').forEach(function (l) {
      const rel = String(l.getAttribute('rel') || '').toLowerCase().split(/\s+/);
      if (rel.indexOf('stylesheet') < 0) { l.remove(); return; }
      const ref = l.getAttribute('href') || '';
      const p = EM.resolvePath(EM.dirOf(chapterPath), ref);
      const b = EM.lookupEntry(info.entries, p.path);
      if (b) parts.push(rewriteCss(EM.decodeUtf8(b), p.path));
      l.remove();
    });
    doc.querySelectorAll('style').forEach(function (s) {
      const css = rewriteCss(s.textContent || '', chapterPath);
      if (css.trim()) parts.push(css);
      s.remove();
    });
    return parts.join('\n');
  }

  function sanitizeDoc(doc, chapterPath) {
    doc.querySelectorAll('script,iframe,object,embed,form,input,button,textarea,select,meta,base,video,audio,canvas,noscript').forEach(function (n) { n.remove(); });
    doc.querySelectorAll('img,image,source').forEach(function (n) {
      const ref = n.getAttribute('src') || n.getAttribute('href') || n.getAttribute('xlink:href') || '';
      const u = assetUrl(ref, chapterPath);
      if (u) {
        if (n.hasAttribute('src')) n.setAttribute('src', u);
        if (n.hasAttribute('href')) n.setAttribute('href', u);
        if (n.hasAttribute('xlink:href')) n.setAttribute('xlink:href', u);
      } else if (n.tagName.toLowerCase() === 'img') {
        n.remove();
      }
    });
    doc.querySelectorAll('*').forEach(function (node) {
      Array.prototype.slice.call(node.attributes || []).forEach(function (a) {
        const name = a.name.toLowerCase();
        const val = String(a.value || '');
        if (name.indexOf('on') === 0 || name === 'srcdoc' || name === 'formaction' || name === 'srcset') {
          node.removeAttribute(a.name);
          return;
        }
        if (name === 'style' && /url\s*\(/i.test(val)) { node.removeAttribute(a.name); return; }
        if ((name === 'href' || name === 'src' || name === 'xlink:href') && /^\s*(javascript|vbscript|data:text\/html)/i.test(val)) {
          node.removeAttribute(a.name);
        }
      });
    });
    return doc;
  }

  const READER_CSS = ''
    + ':root{--paper:#fbf7ef;--ink:#2b2620;--dim:#7a7266;--line:rgba(0,0,0,.14);--accent:#b35c00}'
    + 'html[data-theme="sepia"]{--paper:#f2e7cf;--ink:#3b2f21;--dim:#7a6a52;--line:rgba(0,0,0,.16);--accent:#9a4c00}'
    + 'html[data-theme="night"]{--paper:#1c1e21;--ink:#d9d5cd;--dim:#98938b;--line:rgba(255,255,255,.16);--accent:#ffb066}'
    + 'html,body{margin:0;padding:0;background:var(--paper) !important;color:var(--ink) !important}'
    + 'html{color-scheme:light}'
    + 'html[data-theme="night"]{color-scheme:dark}'
    + 'body{max-width:44rem;margin:0 auto;padding:44px 26px 120px;font-family:"Songti SC",Georgia,"PingFang SC",serif;line-height:1.85;overflow-wrap:break-word;text-rendering:optimizeLegibility}'
    + 'h1,h2,h3,h4,h5,h6{font-family:"Songti SC",Georgia,serif;line-height:1.35;margin:1.6em 0 .6em;font-weight:700}'
    + 'h1{font-size:1.7em}h2{font-size:1.4em}h3{font-size:1.2em}'
    + 'p{margin:0 0 1.05em;text-align:justify}'
    + 'img,svg{max-width:100%;height:auto}'
    + 'pre,code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.88em}'
    + 'pre{overflow-x:auto;padding:14px;background:rgba(127,127,127,.12);border-radius:8px;line-height:1.55}'
    + 'blockquote{margin:1.2em 0;padding:.2em 1em;border-left:3px solid var(--line);color:var(--dim)}'
    + 'a{color:var(--accent);text-decoration-thickness:1px;text-underline-offset:2px}'
    + 'table{border-collapse:collapse;max-width:100%;display:block;overflow-x:auto}'
    + 'td,th{border:1px solid var(--line);padding:6px 10px}'
    + 'hr{border:0;border-top:1px solid var(--line);margin:2em 0}'
    + '::selection{background:rgba(255,150,0,.32)}'
    + '.rd-ch{margin:0 0 1.6em;padding-bottom:.5em;border-bottom:1px solid var(--line);font-size:1.5em}'
    + '.rd-h{font-size:1.18em;margin-top:1.8em}'
    + '.rd-mark{background:rgba(255,196,0,.42);border-bottom:1px solid rgba(179,92,0,.75);cursor:pointer;padding:0 .06em;border-radius:2px}'
    + 'html[data-theme="night"] .rd-mark{background:rgba(255,176,102,.24);border-bottom-color:rgba(255,176,102,.7)}'
    + '.rd-sel{position:fixed;z-index:9;display:flex;gap:2px;padding:4px;border-radius:10px;background:#2f2b26;box-shadow:0 8px 24px rgba(0,0,0,.28)}'
    + '.rd-sel[hidden],.rd-note[hidden]{display:none}'
    + '.rd-sel button{appearance:none;border:0;background:transparent;color:#f6f1e8;font:600 13px/1 -apple-system,"PingFang SC",sans-serif;padding:7px 11px;border-radius:7px;cursor:pointer}'
    + '.rd-sel button:hover{background:rgba(255,255,255,.14)}'
    + '.rd-note{position:fixed;z-index:10;left:50%;bottom:0;transform:translateX(-50%);width:min(34rem,92vw);padding:14px;border-radius:12px 12px 0 0;background:var(--paper);border:1px solid var(--line);box-shadow:0 -10px 30px rgba(0,0,0,.22)}'
    + '.rd-note textarea{width:100%;box-sizing:border-box;min-height:78px;resize:vertical;font:inherit;font-size:15px;line-height:1.7;color:var(--ink);background:transparent;border:1px solid var(--line);border-radius:8px;padding:10px}'
    + '.rd-note div{display:flex;justify-content:flex-end;gap:10px;margin-top:10px}'
    + '.rd-note button{appearance:none;border:1px solid var(--line);background:transparent;color:var(--ink);font:600 14px/1 -apple-system,"PingFang SC",sans-serif;padding:9px 16px;border-radius:8px;cursor:pointer}'
    + '.rd-note button[data-rd-note="save"]{background:var(--accent);border-color:transparent;color:#fff}';

  function buildDoc(bodyHtml, bookCss) {
    const theme = pref.theme;
    return '<!DOCTYPE html><html lang="zh-CN" data-theme="' + theme + '"><head><meta charset="utf-8">'
      + '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src blob: data:; font-src blob: data:; style-src \'unsafe-inline\'; media-src blob: data:">'
      + '<style>' + bookCss + '</style>'
      + '<style>' + READER_CSS + 'body{font-size:' + pref.font + 'px !important}</style>'
      + '</head><body>' + bodyHtml
      + '<div class="rd-sel" id="ebSel" hidden>'
      + '<button type="button" data-rd-sel="highlight">划线</button>'
      + '<button type="button" data-rd-sel="note">想法</button>'
      + '<button type="button" data-rd-sel="copy">复制</button>'
      + '</div>'
      + '<div class="rd-note" id="ebNote" hidden><textarea placeholder="写下你的想法…" maxlength="20000"></textarea>'
      + '<div><button type="button" data-rd-note="cancel">取消</button>'
      + '<button type="button" data-rd-note="save">保存想法</button></div></div>'
      + '</body></html>';
  }

  function chapterCount() {
    if (kind === 'text') return tb && tb.chapters ? tb.chapters.length : 0;
    return info && info.spine ? info.spine.length : 0;
  }
  function currentPath() { return info && info.spine[chapter] ? info.spine[chapter].path : ''; }

  function ratioOf(doc) {
    const se = doc.scrollingElement || doc.documentElement;
    if (!se) return 0;
    const max = se.scrollHeight - se.clientHeight;
    return max > 0 ? Math.min(1, Math.max(0, se.scrollTop / max)) : 0;
  }

  /* 当前视口顶部的段落序号（重排正文用） */
  function visibleBlock(doc) {
    const els = doc.querySelectorAll('[data-b]');
    for (let i = 0; i < els.length; i++) {
      if (els[i].getBoundingClientRect().bottom > 40) return Number(els[i].getAttribute('data-b'));
    }
    return els.length ? Number(els[els.length - 1].getAttribute('data-b')) : 0;
  }
  function blockPage(bi) {
    if (kind !== 'text' || !tb) return 0;
    const ch = tb.chapters[chapter];
    const b = ch && ch.blocks[bi];
    return b && isFinite(b.page) ? b.page + 1 : (ch && isFinite(ch.page) ? ch.page + 1 : 0);
  }
  function pageNow() {
    if (kind !== 'text') return 0;
    const doc = frameDoc();
    return doc ? blockPage(visibleBlock(doc)) : 0;
  }

  function posNow() {
    const at = new Date().toISOString();
    if (kind === 'text') {
      return {
        kind: 'text',
        chapter: chapter,
        ratio: Math.round(ratio * 1000) / 1000,
        page: pageNow(),
        at: at
      };
    }
    return { kind: 'epub', chapter: chapter, ratio: Math.round(ratio * 1000) / 1000, page: 0, at: at };
  }
  function savePosition() {
    if (!ctx || !ctx.onPos) return;
    ctx.onPos(posNow());
  }
  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(savePosition, 600);
  }

  function updateLoc() {
    const total = chapterCount();
    if (!total) return;
    let overall = 0;
    if (kind === 'text' && tb && tb.chars > 0) {
      let before = 0;
      for (let i = 0; i < chapter; i++) before += tb.chapters[i].chars || 0;
      const cur = before + ratio * ((tb.chapters[chapter] && tb.chapters[chapter].chars) || 0);
      overall = Math.round((cur / tb.chars) * 100);
    } else {
      overall = Math.round(((chapter + ratio) / total) * 100);
    }
    overall = Math.min(100, Math.max(0, overall));
    if (locEl) locEl.textContent = '第 ' + (chapter + 1) + ' / ' + total + ' 章';
    if (pctEl) pctEl.textContent = overall + '%';
    if (barEl) barEl.style.width = overall + '%';
  }

  function chapterLoc(ci, r) {
    const total = chapterCount();
    return '第 ' + (Math.max(0, ci) + 1) + (total ? ' / ' + total : '') + ' 章' + (r ? ' · ' + Math.round(r * 100) + '%' : '');
  }

  /* ---------------- 渲染：重排文本 ---------------- */

  function textChapterHtml(ci) {
    const ch = tb.chapters[ci];
    if (!ch) return '';
    return ch.blocks.map(function (b, bi) {
      const attr = ' data-b="' + bi + '"';
      if (b.type === 'h1') return '<h1 class="rd-ch"' + attr + '>' + escText(b.text) + '</h1>';
      if (b.type === 'h2') return '<h2 class="rd-h"' + attr + '>' + escText(b.text) + '</h2>';
      return '<p' + attr + '>' + escText(b.text) + '</p>';
    }).join('');
  }

  function renderTextChapter(ci, keepRatio) {
    if (!tb || !chapterCount()) return;
    chapter = Math.max(0, Math.min(chapterCount() - 1, ci));
    pendingHash = '';
    pendingRestore = keepRatio ? ratio : 0;
    if (!keepRatio) ratio = 0;
    restoring = true;
    resetUrls();
    frame.setAttribute('sandbox', 'allow-same-origin');
    frame.removeAttribute('src');
    frame.srcdoc = buildDoc(textChapterHtml(chapter), '');
    updateLoc();
    renderSide();
  }

  /* ---------------- 渲染：EPUB ---------------- */

  function renderChapter(i, hash, keepRatio) {
    if (kind === 'text') { renderTextChapter(i, keepRatio); return; }
    if (!info) return;
    const total = chapterCount();
    if (!total) return;
    chapter = Math.max(0, Math.min(total - 1, i));
    pendingHash = hash || '';
    if (pendingHash || !keepRatio) { ratio = 0; pendingRestore = 0; }
    else pendingRestore = ratio;
    restoring = true;
    resetUrls();
    const raw = EM.chapterText(info, chapter);
    const doc = new DOMParser().parseFromString(raw, 'text/html');
    const bookCss = collectCss(doc, currentPath());
    sanitizeDoc(doc, currentPath());
    const body = doc.body ? doc.body.innerHTML : '';
    frame.setAttribute('sandbox', 'allow-same-origin');
    frame.removeAttribute('src');
    frame.srcdoc = buildDoc(body, bookCss);
    updateLoc();
    renderSide();
  }

  /* ---------------- 划线 / 想法 ---------------- */

  function findHost(doc, quote) {
    if (!doc.body) return null;
    const all = doc.body.querySelectorAll('p,li,blockquote,td,dd,h1,h2,h3,h4,h5,h6,div');
    let best = null;
    for (let i = 0; i < all.length; i++) {
      const el = all[i];
      if (String(el.textContent || '').indexOf(quote) < 0) continue;
      let deeper = false;
      for (let k = 0; k < el.children.length; k++) {
        if (String(el.children[k].textContent || '').indexOf(quote) >= 0) { deeper = true; break; }
      }
      if (!deeper) return el;
      best = best || el;
    }
    return best;
  }

  function wrapQuote(doc, host, quote, mid) {
    if (!host) return false;
    const walker = doc.createTreeWalker(host, 4, null);
    const nodes = [];
    let full = '';
    let n;
    while ((n = walker.nextNode())) {
      nodes.push({ node: n, start: full.length });
      full += n.nodeValue || '';
    }
    const at = full.indexOf(quote);
    if (at < 0) return false;
    const end = at + quote.length;
    let sNode = null, sOff = 0, eNode = null, eOff = 0;
    nodes.forEach(function (o) {
      const len = o.node.nodeValue.length;
      if (!sNode && at >= o.start && at < o.start + len) { sNode = o.node; sOff = at - o.start; }
      if (!eNode && end > o.start && end <= o.start + len) { eNode = o.node; eOff = end - o.start; }
    });
    if (!sNode || !eNode) return false;
    try {
      const range = doc.createRange();
      range.setStart(sNode, sOff);
      range.setEnd(eNode, eOff);
      const mk = doc.createElement('mark');
      mk.className = 'rd-mark';
      mk.setAttribute('data-mid', mid);
      range.surroundContents(mk);
      return true;
    } catch (e) { return false; }
  }

  function cssEsc(s) { return String(s == null ? '' : s).replace(/["\\]/g, '\\$&'); }

  function applyHighlights(doc, list) {
    if (!doc) return;
    const src = list || marks;
    src.forEach(function (m) {
      if (!m || m.type === 'bookmark' || !m.quote) return;
      if (m.chapter != null && m.chapter !== chapter) return;
      if (doc.querySelector('mark[data-mid="' + cssEsc(m.id) + '"]')) return;
      const host = (kind === 'text' && m.block != null)
        ? doc.querySelector('[data-b="' + Number(m.block) + '"]')
        : findHost(doc, m.quote);
      if (!host) return;
      wrapQuote(doc, host, m.quote, m.id);
    });
  }

  function hideSel(doc) {
    const box = doc && doc.getElementById('ebSel');
    if (box) box.hidden = true;
  }
  function hideNote(doc) {
    const box = doc && doc.getElementById('ebNote');
    if (box) box.hidden = true;
  }

  function selectionInfo(doc) {
    const sel = doc.getSelection ? doc.getSelection() : null;
    if (!sel || !sel.rangeCount) return null;
    const quote = String(sel.toString() || '').replace(/\s+/g, ' ').trim().slice(0, 6000);
    if (!quote) return null;
    const node = sel.anchorNode;
    const el = node && node.nodeType === 3 ? node.parentElement : node;
    if (!el || !el.closest) return null;
    const host = el.closest('[data-b]');
    if (!host && kind === 'text') return null;
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    return {
      quote: quote,
      block: host ? Number(host.getAttribute('data-b')) : null,
      chapter: chapter,
      rect: rect
    };
  }

  function showSelection(doc) {
    const found = selectionInfo(doc);
    if (!found) { hideSel(doc); return; }
    pendingSel = found;
    const box = doc.getElementById('ebSel');
    if (!box) return;
    box.hidden = false;
    const vw = doc.documentElement.clientWidth || 360;
    const w = box.offsetWidth || 168;
    const left = found.rect.left + found.rect.width / 2 - w / 2;
    box.style.left = Math.max(8, Math.min(vw - w - 8, left)) + 'px';
    box.style.top = Math.max(8, found.rect.top - (box.offsetHeight || 38) - 8) + 'px';
  }

  function markPayload(type, text) {
    const sel = pendingSel;
    return {
      type: type,
      quote: sel && sel.quote ? sel.quote : '',
      text: text || '',
      chapter: chapter,
      block: sel ? sel.block : null,
      page: sel && sel.block != null ? blockPage(sel.block) : pageNow(),
      loc: chapterLoc(chapter, ratio),
      node: null
    };
  }

  function commitMark(payload) {
    if (!ctx || !ctx.onMark) return null;
    let saved = null;
    try { saved = ctx.onMark(payload); } catch (e) { saved = null; }
    if (!saved) { toast('保存失败，请重试'); return null; }
    const mark = Object.assign({}, payload, saved);
    marks.push(mark);
    const doc = frameDoc();
    if (doc) applyHighlights(doc, [mark]);
    renderSide();
    return mark;
  }

  function copySelection(doc) {
    const text = pendingSel && pendingSel.quote;
    if (!text) return;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () { toast('已复制'); });
        return;
      }
    } catch (e) { /* 回退 */ }
    try { doc.execCommand('copy'); toast('已复制'); } catch (e) { toast('复制失败'); }
  }

  function addBookmark() {
    const doc = frameDoc();
    const sel = doc ? selectionInfo(doc) : null;
    pendingSel = sel && sel.quote ? sel : null;
    const saved = commitMark(markPayload('bookmark', ''));
    pendingSel = null;
    if (saved) toast('已加入书签');
  }

  /* ---------------- 侧栏 ---------------- */

  function tocHtml() {
    const rows = [];
    if (kind === 'text' && tb) {
      tb.chapters.forEach(function (c, i) { rows.push({ i: i, title: c.title, page: c.page, hash: '' }); });
    } else if (info) {
      const list = (info.toc && info.toc.length) ? info.toc : info.spine.map(function (s, i) {
        return { label: '第 ' + (i + 1) + ' 章', path: s.path, hash: '' };
      });
      list.forEach(function (t) {
        const idx = EM.chapterIndex(info, t.path);
        if (idx >= 0) rows.push({ i: idx, title: t.label, page: 0, hash: t.hash || '' });
      });
    }
    if (!rows.length) return '<div class="eb-side-empty">这本书没有目录信息。</div>';
    return '<div class="eb-side-cap">共 ' + rows.length + ' 章</div>'
      + rows.map(function (r) {
        return '<button type="button" class="eb-toc-i' + (r.i === chapter ? ' on' : '') + '" data-eb-gochap="' + r.i + '"'
          + (r.hash ? ' data-eb-hash="' + escAttr(r.hash) + '"' : '') + '>'
          + '<span class="eb-toc-n">' + (r.i + 1) + '</span>'
          + '<span class="eb-toc-t">' + escText(r.title) + '</span>'
          + (r.page ? '<span class="eb-toc-p">p.' + (r.page + 1) + '</span>' : '')
          + '</button>';
      }).join('');
  }

  function sortedMarks() {
    return marks.slice().sort(function (a, b) {
      const ca = a.chapter == null ? -1 : a.chapter;
      const cb = b.chapter == null ? -1 : b.chapter;
      if (ca !== cb) return ca - cb;
      return (a.block == null ? 0 : a.block) - (b.block == null ? 0 : b.block);
    });
  }

  function notesHtml() {
    const list = sortedMarks();
    if (!list.length) {
      return '<div class="eb-side-empty">还没有划线或想法。<br>选中正文里的句子，就能划线、写想法或复制。</div>';
    }
    return '<div class="eb-side-cap">' + list.length + ' 条阅读记录</div>'
      + list.map(function (m) {
        const armed = armedId === m.id;
        return '<div class="eb-note-i">'
          + '<div class="eb-note-h"><span class="eb-tag t-' + escAttr(m.type) + '">' + (MARK_LABEL[m.type] || '记录') + '</span>'
          + '<span class="eb-note-loc">' + escText(m.loc || (m.chapter != null ? chapterLoc(m.chapter, 0) : '')) + '</span></div>'
          + (m.quote ? '<blockquote class="eb-note-q">' + escText(m.quote) + '</blockquote>' : '')
          + (m.text ? '<p class="eb-note-t">' + escText(m.text) + '</p>' : '')
          + '<div class="eb-note-a">'
          + '<button type="button" data-eb-gomark="' + escAttr(m.id) + '">定位</button>'
          + '<button type="button" class="danger' + (armed ? ' armed' : '') + '" data-eb-delmark="' + escAttr(m.id) + '">'
          + (armed ? '确认删除' : '删除') + '</button>'
          + '</div></div>';
      }).join('');
  }

  function searchHtml() {
    if (kind !== 'text') {
      return '<div class="eb-side-empty">EPUB 暂不做全文检索，先用目录跳转。</div>';
    }
    const head = '<form class="eb-search" data-eb-search="1" autocomplete="off">'
      + '<input id="ebQ" type="search" name="q" placeholder="在全书里搜一句话" value="' + escAttr(searchQ) + '">'
      + '<button type="submit">搜索</button></form>';
    if (!searchQ) return head + '<div class="eb-side-empty">输入关键词，全书检索。</div>';
    if (!searchHits.length) return head + '<div class="eb-side-empty">没有找到「' + escText(searchQ) + '」。</div>';
    return head + '<div class="eb-side-cap">' + searchHits.length + ' 处命中</div>'
      + searchHits.map(function (h) {
        return '<button type="button" class="eb-hit" data-eb-hit="' + h.chapter + ':' + h.block + '">'
          + '<span class="eb-hit-p">p.' + (h.page + 1) + '</span>'
          + '<span class="eb-hit-t">' + escText(h.text) + '</span></button>';
      }).join('');
  }

  function renderSide() {
    if (!sideEl || !sideOpen) return;
    const body = sideTab === 'notes' ? notesHtml() : sideTab === 'search' ? searchHtml() : tocHtml();
    sideEl.innerHTML = '<div class="eb-side-t">'
      + TABS.map(function (t) {
        return '<button type="button" class="eb-side-tab' + (sideTab === t[0] ? ' on' : '') + '"'
          + ' data-eb-tab="' + t[0] + '">' + t[1] + '</button>';
      }).join('')
      + '</div><div class="eb-side-b">' + body + '</div>';
    root.querySelectorAll('[data-eb-act^="side-"]').forEach(function (b) {
      const on = sideOpen && b.getAttribute('data-eb-act') === 'side-' + sideTab;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }

  function setSide(open, tab) {
    sideOpen = !!open;
    if (tab) sideTab = tab;
    if (!sideEl) return;
    sideEl.hidden = !sideOpen;
    if (!sideOpen) {
      sideEl.innerHTML = '';
      root.querySelectorAll('[data-eb-act^="side-"]').forEach(function (b) {
        b.classList.remove('on');
        b.setAttribute('aria-pressed', 'false');
      });
      return;
    }
    renderSide();
  }

  function runSearch() {
    const input = root.querySelector('#ebQ');
    searchQ = input ? String(input.value || '').trim() : searchQ;
    searchHits = (PT && kind === 'text' && searchQ) ? PT.search(tb, searchQ, 60) : [];
    renderSide();
    const again = root.querySelector('#ebQ');
    if (again) { try { again.focus(); again.select(); } catch (e) { /* 忽略 */ } }
  }

  /* ---------------- 定位 / 删除 ---------------- */

  function jumpToMark(id) {
    const m = marks.filter(function (x) { return x.id === id; })[0];
    if (!m) return;
    if (m.chapter == null) { toast('这条记录没有章节信息'); return; }
    savePosition();
    ratio = 0;
    pendingBlock = m.block != null ? m.block : null;
    pendingMark = m.id;
    renderChapter(m.chapter, '');
  }

  function deleteMark(id) {
    if (armedId !== id) {
      armedId = id;
      clearTimeout(armTimer);
      armTimer = setTimeout(function () { armedId = ''; renderSide(); }, 3000);
      renderSide();
      return;
    }
    clearTimeout(armTimer);
    armedId = '';
    let ok = true;
    try { ok = ctx && ctx.onMarkDelete ? ctx.onMarkDelete(id) : true; } catch (e) { ok = false; }
    if (!ok) { toast('删除失败'); return; }
    marks = marks.filter(function (m) { return m.id !== id; });
    renderSide();
    if (kind === 'text') renderTextChapter(chapter, true);
    toast('已删除');
  }

  /* ---------------- 帧内事件 ---------------- */

  function frameDoc() {
    try { return frame.contentDocument; } catch (e) { return null; }
  }

  function noteFromSelection() {
    const doc = frameDoc();
    if (!doc || !pendingSel) return;
    hideSel(doc);
    const box = doc.getElementById('ebNote');
    if (!box) return;
    box.hidden = false;
    const ta = box.querySelector('textarea');
    if (ta) { ta.value = ''; setTimeout(function () { try { ta.focus(); } catch (e) { /* 忽略 */ } }, 20); }
  }

  function saveNote() {
    const doc = frameDoc();
    if (!doc) return;
    const box = doc.getElementById('ebNote');
    const ta = box ? box.querySelector('textarea') : null;
    const text = String(ta ? ta.value : '').trim().slice(0, 20000);
    if (!text) { hideNote(doc); return; }
    const saved = commitMark(markPayload('note', text));
    hideNote(doc);
    pendingSel = null;
    if (saved) toast('已记下想法');
  }

  function bindFrame() {
    const doc = frameDoc();
    if (!doc) return;
    restoring = true;
    doc.addEventListener('scroll', function () {
      hideSel(doc);
      if (restoring) return;
      ratio = ratioOf(doc);
      updateLoc();
      scheduleSave();
    }, { passive: true });

    const pick = function () { setTimeout(function () { showSelection(doc); }, 10); };
    doc.addEventListener('mouseup', pick);
    doc.addEventListener('touchend', pick);

    /* 工具条按钮按下时浏览器会收掉选区，划线 / 想法就丢了原文，这里先拦掉 */
    doc.addEventListener('mousedown', function (e) {
      const t = e.target && e.target.closest ? e.target.closest('button[data-rd-sel],button[data-rd-note]') : null;
      if (t) e.preventDefault();
    });

    doc.addEventListener('click', function (e) {
      const selBtn = e.target && e.target.closest ? e.target.closest('[data-rd-sel]') : null;
      if (selBtn) {
        const what = selBtn.getAttribute('data-rd-sel');
        if (what === 'highlight') {
          if (commitMark(markPayload('highlight', ''))) toast('已划线');
          hideSel(doc);
          pendingSel = null;
        } else if (what === 'note') {
          noteFromSelection();
        } else {
          copySelection(doc);
          hideSel(doc);
        }
        return;
      }
      const noteBtn = e.target && e.target.closest ? e.target.closest('[data-rd-note]') : null;
      if (noteBtn) {
        if (noteBtn.getAttribute('data-rd-note') === 'save') saveNote();
        else { hideNote(doc); pendingSel = null; }
        return;
      }
      const mk = e.target && e.target.closest ? e.target.closest('mark.rd-mark') : null;
      if (mk) { setSide(true, 'notes'); return; }
      const a = e.target && e.target.closest ? e.target.closest('a') : null;
      if (!a || kind === 'text') return;
      const href = a.getAttribute('href') || '';
      if (!href) return;
      e.preventDefault();
      if (/^(https?:|mailto:)/i.test(href)) {
        try {
          const u = new URL(href, location.href);
          if (u.protocol === 'http:' || u.protocol === 'https:') {
            const safe = window.SA ? window.SA.safeUrl(u.href) : '#';
            if (safe !== '#' && window.SA) window.open(window.SA.safeUrl(safe), '_blank', 'noopener');
          }
        } catch (err) { /* 非法链接忽略 */ }
        return;
      }
      if (href.charAt(0) === '#') {
        const target = doc.getElementById(href.slice(1));
        if (target && target.scrollIntoView) target.scrollIntoView();
        return;
      }
      const p = EM.resolvePath(EM.dirOf(currentPath()), href);
      const idx = EM.chapterIndex(info, p.path);
      if (idx >= 0) { savePosition(); renderChapter(idx, p.hash); }
    });

    doc.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (pendingSel || !doc.getElementById('ebSel').hidden) { hideSel(doc); return; }
        close();
        return;
      }
      if (/^(INPUT|TEXTAREA)$/.test(e.target && e.target.tagName || '')) return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
    });

    applyHighlights(doc);

    if (pendingBlock != null) {
      const el = doc.querySelector('[data-b="' + Number(pendingBlock) + '"]');
      if (el) el.scrollIntoView();
      pendingBlock = null;
      pendingMark = '';
    } else if (pendingMark) {
      const el = doc.querySelector('mark[data-mid="' + cssEsc(pendingMark) + '"]');
      if (el) el.scrollIntoView();
      pendingMark = '';
    } else if (pendingHash) {
      const target = doc.getElementById(pendingHash);
      if (target && target.scrollIntoView) target.scrollIntoView();
      pendingHash = '';
    } else if (pendingRestore > 0) {
      const se = doc.scrollingElement || doc.documentElement;
      if (se) se.scrollTop = pendingRestore * Math.max(0, se.scrollHeight - se.clientHeight);
      pendingRestore = 0;
    }
    ratio = ratioOf(doc);
    updateLoc();
    setTimeout(function () { restoring = false; }, 60);
  }

  function applyPref() {
    if (!root) return;
    root.setAttribute('data-eb-theme', pref.theme);
  }

  function step(delta) {
    if (!chapterCount()) return;
    const next = chapter + delta;
    if (next < 0 || next >= chapterCount()) { toast(delta < 0 ? '已是第一章' : '已是最后一章'); return; }
    savePosition();
    ratio = 0;
    pendingBlock = null;
    pendingMark = '';
    renderChapter(next, '');
  }

  async function loadEpub(blob) {
    setLoading('正在解压电子书…');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (!EM.isEpubMagic(bytes)) throw new Error('文件不是 EPUB 或已损坏');
    const zip = await EM.parseZip(bytes);
    setLoading('正在解析章节…');
    info = await EM.openEpub(zip);
    if (!chapterCount()) throw new Error('EPUB 没有可读章节');
    chapter = ctx.pos && ctx.pos.kind === 'epub' ? Math.min(chapterCount() - 1, Math.max(0, ctx.pos.chapter || 0)) : 0;
    ratio = ctx.pos && ctx.pos.kind === 'epub' ? Math.min(1, Math.max(0, ctx.pos.ratio || 0)) : 0;
    setLoading('');
    if (info.encrypted) setHint('这本书检测到 DRM 加密；若正文为空，请换无 DRM 的 EPUB 版本。');
    renderChapter(chapter, '', true);
    subEl.textContent = [info.title || ctx.book.title, info.creator || (ctx.book.cn || '')].filter(Boolean).join(' · ');
    metaEl.textContent = chapterCount() + ' 章 · ' + (ctx.name || 'EPUB') + (ctx.size ? ' · ' + EM.formatBytes(ctx.size) : '');
  }

  function loadText() {
    if (!tb || !chapterCount()) throw new Error('这本书没有可阅读的正文');
    chapter = ctx.pos && ctx.pos.kind === 'text'
      ? Math.min(chapterCount() - 1, Math.max(0, ctx.pos.chapter || 0)) : 0;
    ratio = ctx.pos && ctx.pos.kind === 'text' ? Math.min(1, Math.max(0, ctx.pos.ratio || 0)) : 0;
    subEl.textContent = [ctx.book ? (ctx.book.cn || ctx.book.dir || '') : '', '已重排正文'].filter(Boolean).join(' · ');
    metaEl.textContent = tb.pageCount + ' 页 · ' + chapterCount() + ' 章 · 约 ' + formatChars(tb.chars)
      + (ctx.size ? ' · ' + (EM ? EM.formatBytes(ctx.size) : Math.round(ctx.size / 1024) + ' KB') : '');
    renderChapter(chapter, '', true);
  }

  function formatChars(n) {
    const v = Number(n) || 0;
    if (v >= 10000) return (Math.round(v / 1000) / 10) + ' 万字';
    return v + ' 字';
  }

  async function open(opts) {
    if (isOpen) close(true);
    ctx = opts || {};
    kind = ctx.kind === 'text' ? 'text' : 'epub';
    if (kind === 'text' && !ctx.textBook) throw new Error('文本重排结果缺失');
    if (kind === 'epub' && !EM) throw new Error('电子书解析模块未加载');
    tb = kind === 'text' ? ctx.textBook : null;
    info = null;
    marks = Array.isArray(ctx.marks) ? ctx.marks.slice() : [];
    chapter = 0; ratio = 0;
    pendingHash = ''; pendingRestore = 0; pendingBlock = null; pendingMark = '';
    pendingSel = null; searchQ = ''; searchHits = []; armedId = ''; restoring = false;
    readPref();
    applyPref();
    lastFocus = document.activeElement;
    isOpen = true;
    root.hidden = false;
    document.documentElement.classList.add('eb-lock');
    try { const app = document.querySelector('.app'); if (app) app.inert = true; } catch (e) { /* 旧浏览器 */ }
    titleEl.textContent = ctx.book ? (ctx.book.title || '电子书') : '电子书';
    subEl.textContent = '';
    metaEl.textContent = '';
    frame.title = titleEl.textContent;
    frame.setAttribute('sandbox', 'allow-same-origin');
    frame.srcdoc = '';
    setHint('');
    setSide(false);
    const themeBtn = root.querySelector('[data-eb-act="theme"]');
    if (themeBtn) themeBtn.textContent = THEME_LABEL[pref.theme];
    const closeBtn = root.querySelector('[data-eb-act="close"]');
    requestAnimationFrame(function () { root.classList.add('on'); });
    if (closeBtn) setTimeout(function () { try { closeBtn.focus(); } catch (e) { /* 忽略 */ } }, 30);

    try {
      if (kind === 'text') loadText();
      else await loadEpub(ctx.blob);
      updateLoc();
    } catch (e) {
      setLoading('');
      setHint(e && e.message ? e.message : '电子书打开失败');
    }
  }

  function teardown() {
    clearTimeout(saveTimer);
    clearTimeout(armTimer);
    resetUrls();
    frame.removeAttribute('srcdoc');
    frame.removeAttribute('src');
    frame.setAttribute('sandbox', 'allow-same-origin');
    if (chapterCount()) savePosition();
    info = null;
    tb = null;
    marks = [];
    ctx = null;
    chapter = 0; ratio = 0;
    pendingHash = ''; pendingRestore = 0; pendingBlock = null; pendingMark = '';
    pendingSel = null;
    setLoading('');
    setHint('');
  }

  function close(immediate) {
    if (!isOpen) return;
    isOpen = false;
    savePosition();
    root.classList.remove('on');
    document.documentElement.classList.remove('eb-lock');
    try { const app = document.querySelector('.app'); if (app) app.inert = false; } catch (e) { /* 忽略 */ }
    const done = function () {
      if (isOpen) return;
      root.hidden = true;
      teardown();
    };
    if (immediate) done(); else setTimeout(done, 180);
    if (lastFocus && document.contains(lastFocus)) { try { lastFocus.focus(); } catch (e) { /* 忽略 */ } }
    if (ctx && ctx.onClose) ctx.onClose();
  }

  function onKeydown(e) {
    if (!isOpen) return;
    if (e.key === 'Escape') {
      if (sideOpen) { setSide(false); return; }
      e.preventDefault();
      close();
      return;
    }
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement && document.activeElement.tagName || '')) return;
    if (e.key === 'ArrowLeft') step(-1);
    else if (e.key === 'ArrowRight') step(1);
  }

  function setTheme() {
    pref.theme = THEMES[(THEMES.indexOf(pref.theme) + 1) % THEMES.length];
    savePref();
    applyPref();
    const btn = root.querySelector('[data-eb-act="theme"]');
    if (btn) btn.textContent = THEME_LABEL[pref.theme];
    if (chapterCount()) { savePosition(); renderChapter(chapter, '', true); }
  }

  function setFont(delta) {
    pref.font = Math.max(14, Math.min(26, pref.font + delta));
    savePref();
    toast('字号 ' + pref.font + 'px');
    if (chapterCount()) { savePosition(); renderChapter(chapter, '', true); }
  }

  function initDom() {
    root = $('ebRoot');
    if (!root) return false;
    frame = $('ebFrame');
    titleEl = $('ebTitle');
    subEl = $('ebSub');
    sideEl = $('ebToc');
    loading = $('ebLoading');
    hint = $('ebHint');
    locEl = $('ebLoc');
    pctEl = $('ebPct');
    barEl = $('ebBar');
    metaEl = $('ebMeta');
    toastEl = $('ebToast');

    root.addEventListener('click', function (e) {
      const t = e.target.closest ? e.target.closest('[data-eb-act],[data-eb-toc],[data-eb-tab],[data-eb-gochap],[data-eb-hit],[data-eb-gomark],[data-eb-delmark]') : null;
      if (!t) return;
      if (t.hasAttribute('data-eb-gochap')) {
        const idx = Number(t.getAttribute('data-eb-gochap'));
        if (isFinite(idx) && idx >= 0) {
          savePosition();
          ratio = 0;
          pendingBlock = null;
          pendingMark = '';
          renderChapter(idx, t.getAttribute('data-eb-hash') || '');
          if (window.matchMedia && window.matchMedia('(max-width: 720px)').matches) setSide(false);
        }
        return;
      }
      if (t.hasAttribute('data-eb-tab')) { setSide(true, t.getAttribute('data-eb-tab')); return; }
      if (t.hasAttribute('data-eb-hit')) {
        const parts = String(t.getAttribute('data-eb-hit')).split(':');
        const ci = Number(parts[0]);
        const bi = Number(parts[1]);
        if (isFinite(ci) && ci >= 0) {
          savePosition();
          ratio = 0;
          pendingBlock = isFinite(bi) ? bi : null;
          pendingMark = '';
          renderChapter(ci, '');
          if (window.matchMedia && window.matchMedia('(max-width: 720px)').matches) setSide(false);
        }
        return;
      }
      if (t.hasAttribute('data-eb-gomark')) { jumpToMark(t.getAttribute('data-eb-gomark')); return; }
      if (t.hasAttribute('data-eb-delmark')) { deleteMark(t.getAttribute('data-eb-delmark')); return; }
      const act = t.getAttribute('data-eb-act');
      if (act === 'close') { close(); return; }
      if (act === 'prev') { step(-1); return; }
      if (act === 'next') { step(1); return; }
      if (act === 'mark') { addBookmark(); return; }
      if (act === 'font-') { setFont(-1); return; }
      if (act === 'font+') { setFont(1); return; }
      if (act === 'theme') { setTheme(); return; }
      if (act && act.indexOf('side-') === 0) {
        const tab = act.slice(5);
        setSide(!(sideOpen && sideTab === tab), tab);
        return;
      }
      if (act === 'toc') { setSide(!sideOpen, 'toc'); }
    });

    root.addEventListener('submit', function (e) {
      const form = e.target;
      if (!form || !form.getAttribute || !form.getAttribute('data-eb-search')) return;
      e.preventDefault();
      runSearch();
    });

    frame.addEventListener('load', function () {
      if (chapterCount()) bindFrame();
    });
    document.addEventListener('keydown', onKeydown);
    readPref();
    applyPref();
    const themeBtn = root.querySelector('[data-eb-act="theme"]');
    if (themeBtn) themeBtn.textContent = THEME_LABEL[pref.theme];
    return true;
  }

  if (typeof window !== 'undefined') {
    window.OW_EBOOK = {
      open: open,
      close: close,
      isOpen: function () { return isOpen; },
      ready: initDom()
    };
  }
})();
