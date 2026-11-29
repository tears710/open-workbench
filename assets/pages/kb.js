/* ============================================================
 * 知识库 kb.html —— 已开启知识库的浏览 / 统一检索 / 预览 / AI 总结
 * 数据：本地桥 GET /kb/sources · /kb/list · /kb/search · /kb/read · POST /kb/summary
 * 仅在线：本地桥离线时只给启动提示（不读快照）。外来文本一律先 esc 再渲染，
 * 预览只渲染文字结构，不加载图片 / 不跳链接；「打开原文」只放行 https:// 与 obsidian://。
 * ============================================================ */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc;
  const root = document.getElementById('kbRoot');
  const TYPE = {
    obsidian: { t: 'Obsidian', cls: 'purple', ico: 'book' },
    folder: { t: '本地文件夹', cls: 'amber', ico: 'file' },
    dingtalk: { t: '钉钉', cls: 'blue', ico: 'message' },
    bailian: { t: '百炼', cls: 'b', ico: 'cloud' },
    aliyundoc: { t: '阿里云文档', cls: 'green', ico: 'globe' }
  };
  const ST = { sources: null, open: {}, nav: null, items: null, listErr: '', listing: false, q: '', only: null, res: null, searching: false, sum: null, summing: false, doc: null };
  let $tree, $filter, $body, $doc, $q;

  function typ(t) { return TYPE[t] || { t: t, cls: 'tbd', ico: 'database' }; }
  function safeUrl(u) { return /^(https:\/\/|obsidian:\/\/)/i.test(String(u || '')) ? String(u) : ''; }
  function when(ts) { const r = S.relAge(ts); return r.text === '—' ? '' : r.text; }
  function terms() { return Array.from(new Set(ST.q.toLowerCase().split(/\s+/).filter(Boolean))).slice(0, 8); }
  /* 先在原文上按词切分再逐段转义：避免在转义后的 HTML 上替换而切坏 &amp; 等实体 */
  function mark(text) {
    const ts = terms();
    if (!ts.length) return esc(text);
    const re = new RegExp('(' + ts.map(function (t) { return t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }).join('|') + ')', 'gi');
    return String(text == null ? '' : text).split(re).map(function (p, i) { return i % 2 ? '<mark>' + esc(p) + '</mark>' : esc(p); }).join('');
  }

  /* 极简 Markdown：标题 / 列表 / 代码块 / 表格 / 粗体 / 行内代码；链接与图片只留文字 */
  function md(src) {
    const inline = function (s) {
      return esc(s).replace(/!\[([^\]]*)\]\([^)]*\)/g, '[图片 $1]').replace(/\[([^\]]+)\]\([^)]*\)/g, '<u>$1</u>')
        .replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
    };
    const lines = String(src || '').replace(/\r/g, '').replace(/^---\n[\s\S]*?\n---\n/, '').split('\n');
    let out = '', i = 0;
    while (i < lines.length) {
      const l = lines[i];
      if (/^```/.test(l)) {
        const buf = []; i++;
        while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
        out += '<pre>' + esc(buf.join('\n')) + '</pre>'; i++; continue;
      }
      if (/^\s*\|.*\|\s*$/.test(l)) {
        const rows = [];
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
          if (!/^\s*\|[\s:|-]+\|\s*$/.test(lines[i])) rows.push(lines[i].trim().slice(1, -1).split('|'));
          i++;
        }
        out += '<div class="kb-tw"><table>' + rows.map(function (r, ri) {
          return '<tr>' + r.map(function (c) { return (ri ? '<td>' : '<th>') + inline(c.trim().replace(/<br\s*\/?>/gi, ' ')) + (ri ? '</td>' : '</th>'); }).join('') + '</tr>';
        }).join('') + '</table></div>';
        continue;
      }
      const h = /^(#{1,6})\s+(.*)$/.exec(l);
      if (h) { const n = Math.min(h[1].length + 2, 6); out += '<h' + n + '>' + inline(h[2]) + '</h' + n + '>'; i++; continue; }
      if (/^\s*([-*+]|\d+[.)])\s+/.test(l)) {
        const items = [];
        while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*([-*+]|\d+[.)])\s+/, ''));
        out += '<ul>' + items.map(function (x) { return '<li>' + inline(x) + '</li>'; }).join('') + '</ul>';
        continue;
      }
      if (/^\s*>/.test(l)) { out += '<blockquote>' + inline(l.replace(/^\s*>\s?/, '')) + '</blockquote>'; i++; continue; }
      if (!l.trim()) { i++; continue; }
      const para = [];
      while (i < lines.length && lines[i].trim() && !/^(```|#{1,6}\s|\s*([-*+]|\d+[.)])\s|\s*\||\s*>)/.test(lines[i])) para.push(lines[i++]);
      out += '<p>' + inline(para.join(' ')) + '</p>';
    }
    return out;
  }

  /* ---------------- 左侧来源树 ---------------- */
  function renderTree() {
    const list = ST.sources || [];
    let h = '<div class="kb-th">已开启知识库<button type="button" class="kb-th-btn" data-kbsetup title="管理知识库接入" aria-label="管理知识库接入">' + S.svgIcon('wrench') + '</button></div>';
    if (!list.length) {
      h += '<div class="kb-empty">还没有开启任何知识库。<br/><button type="button" class="kb-linkbtn" data-kbsetup>去「知识库接入」开启 →</button></div>';
    }
    list.forEach(function (s) {
      const t = typ(s.type), open = ST.open[s.id] !== false;
      h += '<div class="kb-src">'
        + '<button type="button" class="kb-sh" data-tog="' + esc(s.id) + '" aria-expanded="' + open + '">'
        + '<span class="kb-car' + (open ? ' on' : '') + '">▸</span>' + S.svgIcon(t.ico) + '<span class="kb-sn">' + esc(s.name) + '</span>'
        + '<span class="tag ' + t.cls + '">' + t.t + '</span></button>';
      if (open) {
        if (!s.ok) h += '<div class="kb-err" title="' + esc(s.note || '') + '">不可用：' + esc(s.note || '未知错误') + '</div>';
        else if (!s.spaces.length) h += '<div class="kb-err muted">未选择空间 / 索引，<button type="button" class="kb-linkbtn" data-kbsetup>去配置</button></div>';
        s.spaces.forEach(function (sp) {
          const on = ST.nav && ST.nav.source === s.id && ST.nav.space === sp.id;
          h += '<button type="button" class="kb-sp' + (on ? ' on' : '') + '" data-src="' + esc(s.id) + '" data-sp="' + esc(sp.id) + '" data-spn="' + esc(sp.name) + '" title="' + esc(sp.name) + '">'
            + '<span>' + esc(sp.name) + '</span>' + (sp.count != null ? '<small>' + sp.count + '</small>' : '') + '</button>';
        });
      }
      h += '</div>';
    });
    $tree.innerHTML = h;
  }

  function renderFilter() {
    const list = ST.sources || [];
    if (list.length < 2) { $filter.innerHTML = ''; return; }
    $filter.innerHTML = '<span class="kb-fl">检索范围</span>' + list.map(function (s) {
      const on = !ST.only || ST.only.has(s.id);
      return '<label class="kb-chip' + (on ? ' on' : '') + '"><input type="checkbox" data-only="' + esc(s.id) + '"' + (on ? ' checked' : '') + '/>' + esc(s.name) + '</label>';
    }).join('');
  }

  /* ---------------- 中栏：检索结果 / 浏览列表 ---------------- */
  function hitHtml(h, i) {
    const t = typ(h.type);
    const meta = [h.sourceName, h.space, when(h.mtime)].filter(Boolean).map(esc).join(' · ');
    return '<div class="kb-hit' + (ST.doc && ST.doc.h === h ? ' on' : '') + '" data-hit="' + i + '" tabindex="0" role="button">'
      + '<div class="kb-h1"><span class="kb-no">' + (i + 1) + '</span><span class="tag ' + t.cls + '">' + t.t + '</span><b>' + mark(h.title) + '</b></div>'
      + (meta ? '<div class="kb-meta">' + meta + '</div>' : '')
      + (h.snippet ? '<div class="kb-snip">' + mark(h.snippet) + '</div>' : '') + '</div>';
  }
  function sumHtml() {
    const r = ST.res;
    if (!r || !r.hits.length) return '';
    if (ST.summing) return '<div class="card pad kb-sum"><div class="kb-sum-h">' + S.svgIcon('zap') + 'AI 总结</div><div class="pf-note">qodercli 正在读取排名靠前的命中正文并生成回答（约 15–40 秒）…</div></div>';
    if (!ST.sum) return '<div class="kb-sum-bar"><button class="btn sm" type="button" data-a="sum">' + S.svgIcon('zap') + 'AI 总结</button><span class="pf-note">基于命中片段生成带引用的回答，按需触发</span></div>';
    if (!ST.sum.ok) return '<div class="card pad kb-sum"><div class="kb-sum-h">' + S.svgIcon('zap') + 'AI 总结</div><div class="kb-err">' + esc(ST.sum.note) + '</div><button class="btn sm" type="button" data-a="sum">重试</button></div>';
    const n = ST.sum.n;
    /* 判型徽章（/kb/summary 回包 type）：misc/未判出不展示；决策模型带置信度 */
    const tp = ST.sum.type && ST.sum.type.id && ST.sum.type.id !== 'misc' ? ST.sum.type : null;
    const tpLine = tp
      ? ' · 判型：' + esc(tp.label || tp.id)
        + (tp.by === 'decision' ? '（决策模型' + (typeof tp.confidence === 'number' ? ' ' + Math.round(tp.confidence * 100) + '%' : '') + '）'
          : (tp.by === 'rule' ? '（规则判定）' : ''))
      : '';
    const body = md(ST.sum.answer).replace(/\[(\d{1,2})\]/g, function (m, d) {
      const k = +d;
      return k >= 1 && k <= n ? '<button type="button" class="kb-cite" data-cite="' + (k - 1) + '">' + k + '</button>' : m;
    });
    return '<div class="card pad kb-sum"><div class="kb-sum-h">' + S.svgIcon('zap') + 'AI 总结<span class="pf-note">qodercli · 仅依据前 ' + n + ' 条命中' + (ST.sum.ms ? ' · ' + Math.round(ST.sum.ms / 1000) + 's' : '') + tpLine + '</span>'
      + '<button class="btn sm" type="button" data-a="sum">重新生成</button></div><div class="kb-md">' + body + '</div></div>';
  }
  function renderBody() {
    let h = '';
    if (ST.searching) h = '<div class="card pad pf-note">正在检索 ' + esc(ST.q) + ' …</div>';
    else if (ST.res) {
      const r = ST.res;
      h += '<div class="kb-stat">' + r.status.map(function (s) {
        return '<span class="tag ' + (s.ok ? 'green' : 'red') + '" title="' + esc(s.note || '') + '">' + esc(s.name) + ' · ' + (s.ok ? s.n + ' 条 · ' + s.ms + 'ms' : '失败') + '</span>';
      }).join('') + '<span class="pf-note">共 ' + r.hits.length + ' 条（按名次融合排序）</span><button class="btn sm" type="button" data-a="clear">清除检索</button></div>';
      h += sumHtml();
      h += r.hits.length ? '<div class="card kb-list">' + r.hits.map(hitHtml).join('') + '</div>'
        : '<div class="card pad pf-note">没有命中“' + esc(ST.q) + '”。换个关键词，或在左侧确认空间 / 索引已选择。</div>';
    } else if (ST.nav) {
      const nv = ST.nav;
      h += '<div class="kb-crumb"><button type="button" class="kb-bc" data-bc="-1">' + esc(nv.spaceName) + '</button>'
        + nv.trail.map(function (f, i) { return '<span>/</span><button type="button" class="kb-bc" data-bc="' + i + '">' + esc(f.name) + '</button>'; }).join('') + '</div>';
      if (ST.listing) h += '<div class="card pad pf-note">加载中…</div>';
      else if (ST.listErr) h += '<div class="card pad kb-err">' + esc(ST.listErr) + '</div>';
      else if (!ST.items.length) h += '<div class="card pad pf-note">空目录。</div>';
      else h += '<div class="card kb-list">' + ST.items.map(function (it, i) {
        const t = typ(it.type);
        return '<div class="kb-hit kb-it' + (ST.doc && ST.doc.h === it ? ' on' : '') + '" data-item="' + i + '" tabindex="0" role="button">'
          + '<div class="kb-h1">' + (it.folder ? S.svgIcon('file') + '<b>' + esc(it.title) + '/</b>' : '<span class="tag ' + t.cls + '">' + esc(it.ext || t.t) + '</span><b>' + esc(it.title) + '</b>') + '</div>'
          + '<div class="kb-meta">' + [it.path, it.status, when(it.mtime)].filter(Boolean).map(esc).join(' · ') + '</div></div>';
      }).join('') + '</div>';
    } else {
      h = '<div class="card pad kb-hello">' + S.svgIcon('search') + '<div><b>跨知识库检索</b><p class="pf-note">在上方输入关键词，同时检索左侧所有已开启的知识库；或点击左侧空间 / 目录浏览内容。⌘K 输入关键词也可直达这里。</p></div></div>';
    }
    $body.innerHTML = h;
  }

  /* ---------------- 右栏：预览 ---------------- */
  function renderDoc() {
    const d = ST.doc;
    if (!d) { $doc.hidden = true; root.firstChild.classList.remove('has-doc'); return; }
    $doc.hidden = false; root.firstChild.classList.add('has-doc');
    const h = d.h, t = typ(h.type), url = safeUrl((d.doc && d.doc.url) || h.url);
    let body;
    if (d.loading) body = '<div class="pf-note">读取中…</div>';
    else if (d.err) body = '<div class="kb-err">' + esc(d.err) + '</div>';
    else if (!d.doc) body = '<div class="pf-note">该条目不支持预览' + (url ? '，请打开原文查看' : '') + '。</div>';
    else body = d.doc.format === 'md' ? '<div class="kb-md">' + md(d.doc.body) + '</div>' : '<pre class="kb-txt">' + esc(d.doc.body) + '</pre>';
    $doc.innerHTML = '<div class="kb-dh"><span class="tag ' + t.cls + '">' + t.t + '</span><b title="' + esc(h.title) + '">' + esc((d.doc && d.doc.title) || h.title) + '</b>'
      + '<button type="button" class="btn sm" data-a="close" aria-label="关闭预览">✕</button></div>'
      + '<div class="kb-meta">' + [h.sourceName, h.space, h.path].filter(Boolean).map(esc).join(' · ')
      + (url ? ' · <a href="' + esc(S.safeUrl(url)) + '" target="_blank" rel="noopener noreferrer">打开原文 ↗</a>' : '') + '</div>'
      + '<div class="kb-db">' + body + '</div>';
  }

  /* ---------------- 动作 ---------------- */
  function loadSources() {
    return S.bridge.get('/kb/sources', 60000).then(function (j) {
      ST.sources = j && j.ok ? j.sources : [];
      if (j && !j.ok) $tree.innerHTML = '<div class="kb-err">' + esc(j.note || '读取失败') + '</div>';
      else renderTree();
      renderFilter();
    });
  }
  function browse(source, space, spaceName, trail) {
    ST.res = null; ST.sum = null;
    ST.nav = { source: source, space: space, spaceName: spaceName, trail: trail || [] };
    ST.listing = true; ST.listErr = ''; ST.items = [];
    renderTree(); renderBody();
    const parent = ST.nav.trail.length ? ST.nav.trail[ST.nav.trail.length - 1].id : '';
    const nv = ST.nav;
    S.bridge.get('/kb/list?source=' + encodeURIComponent(source) + '&space=' + encodeURIComponent(space) + (parent ? '&parent=' + encodeURIComponent(parent) : ''), 70000).then(function (j) {
      if (ST.nav !== nv) return;
      ST.listing = false;
      if (j && j.ok) ST.items = j.items.map(function (it) { return Object.assign(it, { sourceName: (ST.sources.find(function (s) { return s.id === source; }) || {}).name }); });
      else ST.listErr = (j && j.note) || '读取失败';
      renderBody();
    });
  }
  function search(q) {
    ST.q = String(q || '').trim().slice(0, 200);
    if (!ST.q) return;
    try { history.replaceState(null, '', 'kb.html?q=' + encodeURIComponent(ST.q)); } catch (e) { /* file:// 下忽略 */ }
    ST.searching = true; ST.res = null; ST.sum = null; ST.nav = null;
    renderTree(); renderBody();
    const only = ST.only && ST.sources && ST.only.size < ST.sources.length ? '&sources=' + encodeURIComponent(Array.from(ST.only).join(',')) : '';
    const q0 = ST.q;
    S.bridge.get('/kb/search?q=' + encodeURIComponent(q0) + only, 90000).then(function (j) {
      if (q0 !== ST.q) return;
      ST.searching = false;
      ST.res = j && j.ok ? { hits: j.hits, status: j.status } : { hits: [], status: [{ name: '检索', ok: false, n: 0, note: (j && j.note) || '失败' }] };
      renderBody();
    });
  }
  function summarize() {
    const r = ST.res;
    if (!r || !r.hits.length || ST.summing) return;
    const used = r.hits.slice(0, 12);
    ST.summing = true; ST.sum = null; renderBody();
    S.bridge.post('/kb/summary', {
      q: ST.q, hits: used.map(function (h) { return { sourceId: h.sourceId, id: h.id, title: h.title, snippet: h.snippet || '', source: h.sourceName }; })
    }, 240000).then(function (j) {
      ST.summing = false;
      ST.sum = j && j.ok
        ? { ok: true, answer: j.answer, ms: j.ms, n: j.n || used.length, type: j.type || null }
        : { ok: false, note: (j && j.note) || '生成失败' };
      renderBody();
    });
  }
  function openDoc(h) {
    ST.doc = { h: h, loading: !!(h.id && !h.noPreview && !h.folder) };
    renderDoc(); renderBody();
    if (!ST.doc.loading) return;
    const d = ST.doc;
    S.bridge.get('/kb/read?source=' + encodeURIComponent(h.sourceId) + '&id=' + encodeURIComponent(h.id), 70000).then(function (j) {
      if (ST.doc !== d) return;
      d.loading = false;
      if (j && j.ok) d.doc = j; else d.err = (j && j.note) || '读取失败';
      renderDoc();
    });
  }

  function mount() {
    root.innerHTML = '<div class="kb-lay"><aside class="card kb-tree" id="kbTree"></aside><div class="kb-main">'
      + '<form class="card kb-search" id="kbForm" role="search">' + S.svgIcon('search') + '<input id="kbQ" type="search" maxlength="200" placeholder="跨知识库检索：输入关键词，空格分隔多个词" autocomplete="off" spellcheck="false"/>'
      + '<button class="btn primary sm" type="submit">检索</button></form><div class="kb-filter" id="kbFilter"></div><div id="kbBody"></div></div>'
      + '<aside class="card kb-doc" id="kbDoc" hidden></aside></div>';
    $tree = document.getElementById('kbTree'); $filter = document.getElementById('kbFilter');
    $body = document.getElementById('kbBody'); $doc = document.getElementById('kbDoc'); $q = document.getElementById('kbQ');
    $tree.innerHTML = '<div class="pf-note">读取知识库…</div>';
    document.getElementById('kbForm').addEventListener('submit', function (e) { e.preventDefault(); search($q.value); });
    root.addEventListener('click', onClick);
    root.addEventListener('keydown', function (e) { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.kb-hit')) { e.preventDefault(); e.target.click(); } });
    root.addEventListener('change', function (e) {
      const id = e.target.dataset && e.target.dataset.only;
      if (!id) return;
      if (!ST.only) ST.only = new Set(ST.sources.map(function (s) { return s.id; }));
      if (e.target.checked) ST.only.add(id); else ST.only.delete(id);
      if (!ST.only.size) { ST.only.add(id); e.target.checked = true; }
      renderFilter();
      if (ST.res) search(ST.q);
    });
    renderBody();
    const q0 = new URLSearchParams(location.search).get('q');
    loadSources().then(function () { if (q0) { $q.value = q0; search(q0); } });
  }
  function onClick(e) {
    const t = e.target.closest('[data-tog],[data-sp],[data-hit],[data-item],[data-bc],[data-cite],[data-a]');
    if (!t) return;
    const ds = t.dataset;
    if (ds.tog) { ST.open[ds.tog] = ST.open[ds.tog] === false; renderTree(); return; }
    if (ds.sp != null) { browse(ds.src, ds.sp, ds.spn); return; }
    if (ds.hit != null) { openDoc(ST.res.hits[+ds.hit]); return; }
    if (ds.cite != null) { const h = ST.res && ST.res.hits[+ds.cite]; if (h) openDoc(h); return; }
    if (ds.item != null) {
      const it = ST.items[+ds.item];
      if (it.folder && it.hasChildren !== false) browse(ST.nav.source, ST.nav.space, ST.nav.spaceName, ST.nav.trail.concat([{ id: it.id, name: it.title }]));
      else openDoc(it);
      return;
    }
    if (ds.bc != null) { const nv = ST.nav; browse(nv.source, nv.space, nv.spaceName, nv.trail.slice(0, +ds.bc + 1)); return; }
    if (ds.a === 'sum') summarize();
    else if (ds.a === 'close') { ST.doc = null; renderDoc(); renderBody(); }
    else if (ds.a === 'clear') { ST.res = null; ST.sum = null; ST.q = ''; $q.value = ''; try { history.replaceState(null, '', 'kb.html'); } catch (x) { /* 忽略 */ } renderBody(); }
    else if (ds.a === 'reping') start();
  }

  /* 知识库接入配置（kb-settings.js）就地从页面展开，首次展开时才挂载与拉取配置 */
  function setupToggle(open) {
    const box = document.getElementById('kbSetup');
    if (!box) return;
    if (!open) { box.hidden = true; return; }
    if (box.hidden) {
      box.hidden = false;
      const body = document.getElementById('kbSetupBody');
      if (body && !body.dataset.mounted && window.OW_KB_SETTINGS) {
        body.dataset.mounted = '1';
        window.OW_KB_SETTINGS.mount(body);
      }
    }
    box.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  function start() {
    if (!S.cap('kb')) return; /* 能力未开通：capGate 会跳回驾驶舱，此处兜底防渲染 */
    S.bridge.ping(true).then(function (on) {
      if (on) { mount(); return; }
      root.innerHTML = '<div class="offline-note">' + S.svgIcon('plug') + '<div><b>本地服务未运行</b>：知识库浏览与检索需要实时访问各知识库。服务恢复后'
        + '<button class="btn sm" type="button" data-a="reping" style="margin:0 6px">重新检测</button>。</div></div>';
      const b = root.querySelector('[data-a="reping"]');
      if (b) b.addEventListener('click', start);
    });
  }

  document.addEventListener('click', function (e) {
    const t = e.target.closest('[data-kbsetup],[data-kbsetup-close]');
    if (!t) return;
    e.preventDefault();
    setupToggle(!t.hasAttribute('data-kbsetup-close'));
  });
  window.addEventListener('ow:kb-config', function () { if (ST.sources) loadSources(); });

  S.boot(start);
})();
