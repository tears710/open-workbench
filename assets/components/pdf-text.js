/* Open Workbench · PDF 文本层提取（浏览器）
 *
 * 本地 pdf.js 只用来取文字层：逐页 getTextContent，坐标与字号交给
 * assets/models/pdf-text-model.js 重排成章节 / 段落。不做 canvas 渲染，
 * 因此 PDF 本身不会出现在页面上，阅读体验是重排后的正文。
 * 依赖：window.OW_PDF_TEXT；pdf.js 按需从 assets/vendor/pdfjs 加载。 */
(function () {
  'use strict';

  const BASE = '../assets/vendor/pdfjs/';
  let libPromise = null;

  function loadLib() {
    if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
    if (libPromise) return libPromise;
    libPromise = new Promise(function (resolve, reject) {
      const s = document.createElement('script');
      s.src = BASE + 'pdf.min.js';
      s.onload = function () {
        try {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(BASE + 'pdf.worker.min.js', document.baseURI).href;
          resolve(window.pdfjsLib);
        } catch (e) { reject(e); }
      };
      s.onerror = function () { libPromise = null; reject(new Error('PDF 解析库加载失败')); };
      document.head.appendChild(s);
    });
    return libPromise;
  }

  async function destPage(doc, dest) {
    let d = dest;
    try {
      if (typeof d === 'string') d = await doc.getDestination(d);
      if (!Array.isArray(d) || !d.length) return -1;
      const ref = d[0];
      if (ref && typeof ref === 'object') return await doc.getPageIndex(ref);
      if (typeof ref === 'number') return ref;
    } catch (e) { /* 大纲目标不可解析时忽略 */ }
    return -1;
  }

  async function readOutline(doc) {
    let raw = null;
    try { raw = await doc.getOutline(); } catch (e) { return []; }
    if (!raw || !raw.length) return [];
    const out = [];
    async function walk(nodes, depth) {
      if (depth > 2) return;
      for (let i = 0; i < nodes.length && out.length < 300; i++) {
        const n = nodes[i];
        const page = await destPage(doc, n.dest);
        if (page >= 0 && n.title) out.push({ title: String(n.title).replace(/\s+/g, ' ').trim(), page: page });
        if (n.items && n.items.length) await walk(n.items, depth + 1);
      }
    }
    await walk(raw, 0);
    return out;
  }

  async function extract(blob, onProgress) {
    const model = window.OW_PDF_TEXT;
    if (!model) throw new Error('文本重排模块未加载');
    const lib = await loadLib();
    const data = new Uint8Array(await blob.arrayBuffer());
    const doc = await lib.getDocument({ data: data, isEvalSupported: false, disableFontFace: true, useSystemFonts: true }).promise;
    const pages = [];
    try {
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        let vp = null;
        try { vp = page.getViewport({ scale: 1 }); } catch (e) { /* 忽略 */ }
        const tc = await page.getTextContent();
        const items = [];
        for (let k = 0; k < tc.items.length; k++) {
          const it = tc.items[k];
          if (!it || !it.str) continue;
          const tr = it.transform || [1, 0, 0, 1, 0, 0];
          items.push({
            s: it.str,
            x: tr[4],
            y: tr[5],
            w: it.width || 0,
            h: it.height || 0,
            size: Math.sqrt(tr[2] * tr[2] + tr[3] * tr[3]) || Math.abs(tr[3]) || it.height || 0,
            eol: !!it.hasEOL
          });
        }
        pages.push({ index: i - 1, h: vp ? vp.height : 0, items: items });
        if (onProgress) onProgress(i, doc.numPages);
        page.cleanup();
      }
      const outline = await readOutline(doc);
      const book = model.buildTextBook({ pages: pages, outline: outline });
      if (book.chars < 200) throw new Error('这本书没有可提取的文字层（可能是扫描版）');
      return book;
    } finally {
      try { doc.destroy(); } catch (e) { /* 忽略 */ }
    }
  }

  window.OW_PDFTEXT = { extract: extract, loadLib: loadLib };
})();
