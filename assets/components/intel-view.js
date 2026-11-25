/* 内部案例索引视图（cases.html 第四子库）
 * 由 assets/pages/cases.js 的切换壳调 init(ctx) 起，不自己 boot；只读 data/case-index.js（window.__CASE_INDEX__）。
 * 索引源是 tools/case-index.json（人工维护），本视图不采集、不写回；卡片与引用块只带摘要、口径与索引地址。
 * 深链：#/intel · #/intel/<id>；元素 id 统一 ix* 前缀，避免与 cs* / ind* / qwc* 撞。
 * 对客护栏：演示模式隐藏 C 级案例与非公开链接，主体真名替换为「某企业」，导出关闭。 */
(function () {
  'use strict';
  const S = window.SA, M = window.OW_CASE_INDEX;
  const C = window.__CASE_INDEX__ || { status: 'unconfigured', items: [], stats: {} };
  const ITEMS = (C.items || []).slice();
  const BY_ID = {};
  ITEMS.forEach(function (it) { BY_ID[it.id] = it; });
  const state = { lib: 'all', src: 'all', industry: 'all', product: 'all', scene: 'all', pub: 'all', access: 'all', q: '', sort: 'updated' };
  let TITLE_FN = null, TITLE = '案例索引';
  let bound = false, observer = null, OPEN_ID = '';

  const esc = S.esc, safeUrl = S.safeUrl;
  const isDemo = function () { return document.documentElement.classList.contains('demo'); };
  function sayTitle() { if (TITLE_FN) TITLE_FN(TITLE); }
  function unconfigured() { return !ITEMS.length || C.status === 'unconfigured'; }
  function libT(id) { return (M && M.SOURCE_LIBS[id]) || id; }
  function srcT(id) { return (M && M.SOURCES && M.SOURCES[id]) || id; }
  function pubT(id) { return (M && M.PUBLICITY[id]) || { t: id, tone: 'tbd' }; }
  function accT(id) { return (M && M.ACCESS[id]) || { t: id, tone: 'tbd' }; }
  function day(s) { return M ? M.day(s) : String(s || '').slice(0, 10); }
  function pubTag(id) { const p = pubT(id); return '<span class="tag ' + esc(p.tone) + '">' + esc(id + ' · ' + p.t) + '</span>'; }
  function accTag(id) { const a = accT(id); return '<span class="tag ' + esc(a.tone) + '">' + esc(a.t) + '</span>'; }
  function srcTag(id) { return id ? '<span class="tag ix-src">' + esc(srcT(id)) + '</span>' : ''; }
  function num(n) {
    if (typeof n !== 'number' || !isFinite(n) || n <= 0) return '';
    if (n >= 10000) return (n / 10000).toFixed(1).replace(/\.0$/, '') + '万';
    if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
    return String(n);
  }
  function metTxt(it) {
    const m = it.metrics || {}, parts = [];
    if (m.hit) parts.push('浏览 ' + num(m.hit));
    if (m.good) parts.push('赞 ' + num(m.good));
    if (m.mark) parts.push('收藏 ' + num(m.mark));
    if (m.rec) parts.push('推荐 ' + num(m.rec));
    return parts.join(' · ');
  }
  function flat(s) { return String(s || '').replace(/[\s。；;，,、.!！?？]/g, ''); }
  /* 卡片上摘要与首条事实常常是同一句话（观点类条目没有数字句），去掉重复那条 */
  function cardFacts(it) {
    const v = flat(it.value);
    return (it.facts || []).filter(function (f) {
      const t = flat(f.text);
      return t !== v && v.indexOf(t) < 0 && t.indexOf(v) < 0;
    }).slice(0, 2);
  }
  function accessSummary(it, demo) {
    const seen = {};
    (M ? M.linksOf(it, demo) : (it.links || [])).forEach(function (l) { seen[l.access] = 1; });
    return Object.keys(seen).map(function (k) { return accTag(k); }).join('');
  }
  function linkRows(it, demo) {
    const list = M ? M.linksOf(it, demo) : (it.links || []);
    if (!list.length) return '<div class="note">演示模式下不展示内网 / 受限链接。</div>';
    return '<ul class="ix-links">' + list.map(function (l) {
      const selfAbs = l.access === 'local' && /^\/artifact\/[0-9a-f]{12}$/.test(String(l.url));
      return '<li><span class="tag ' + esc((accT(l.access) || {}).tone || '') + '">' + esc((accT(l.access) || {}).t || l.access) + '</span>'
        + '<a href="' + esc(safeUrl(l.url)) + '"' + (selfAbs ? ' data-ixtok-link="' + esc(String(l.url).split('/').pop()) + '"' : '')
        + ' target="_blank" rel="noopener">' + esc(l.label) + ' ↗</a>'
        + '<span class="dim">' + esc(l.system || '') + '</span>'
        + (l.locator ? '<div class="ix-loc">' + esc(l.locator) + '</div>' : '') + '</li>';
    }).join('') + '</ul>';
  }

  /* ---------------- 本机封面（凌云直上等本机素材） ----------------
   * 快照里只有 cover token，真身路径留在 data/lingyun.index.json，出图走桥 /artifact/<token>；
   * 演示模式不渲染封面（与本地素材链接同一口径）。桥探测成功前留空，CSS 用底色占位。 */
  let BASE = '', BASE_TRIED = false;
  function hydrateCovers(sel) {
    if (isDemo() || !BASE) return;
    const root = document.querySelector(sel || '#ixGrid') || document;
    root.querySelectorAll('img[data-ixtok]').forEach(function (img) {
      if (img.getAttribute('src')) return;
      img.src = safeUrl(BASE + '/artifact/' + img.dataset.ixtok);
    });
    /* 本机素材链接写的是站内相对路径 /artifact/<token>，页面若从 file:// 或别的端口打开会 404；挂上桥的绝对地址 */
    root.querySelectorAll('a[data-ixtok-link]').forEach(function (a) {
      a.href = safeUrl(BASE + '/artifact/' + a.dataset.ixtokLink);
    });
  }
  function ensureBase() {
    if (BASE_TRIED || !S.bridge || !S.bridge.ping) return;
    BASE_TRIED = true;
    S.bridge.ping().then(function (on) {
      BASE = on ? ((S.bridge.state() || {}).base || '') : '';
      hydrateCovers(); hydrateCovers('#ixDBody');
    }, function () { /* 桥未启动：封面留空 */ });
  }
  function coverHtml(it, demo, cls) {
    if (demo || !it || !it.cover) return '';
    return '<div class="' + (cls || 'ix-cover') + '"><img data-ixtok="' + esc(it.cover) + '" alt="" loading="lazy" decoding="async"></div>';
  }

  /* ---------------- 新鲜度 / 状态 ---------------- */
  function freshItems() {
    if (unconfigured()) return [{ label: '案例索引', bad: true, hint: '未生成 data/case-index.js · 运行 npm run case-index' }];
    return [{
      label: '案例索引 ' + ITEMS.length + ' 条',
      fetchedAt: C.builtAt,
      warnMs: 90 * 86400000,
      bad: C.status === 'error',
      note: C.status === 'ok' ? '' : (C.note || C.status),
      hint: 'ATA / 云知道 / 钉钉文档近半年案例 + 宜搭·凌云直上精品案例 · 源 tools/case-index.json · A 级可对客 ' + ((C.stats && C.stats.byPublicity && C.stats.byPublicity.A) || 0) + ' 条'
    }];
  }

  function renderNote() {
    const el = document.getElementById('ixNote');
    if (!el) return;
    if (unconfigured()) {
      el.innerHTML = '<div class="card pad ld-setup"><b>尚未生成案例索引</b>'
        + '<ol><li>编辑 <code>tools/case-index.json</code>（ATA / 云知道 / 钉钉文档 近半年优秀案例，直接增删条目）</li>'
        + '<li>运行 <code>npm run case-index</code> 校验并生成 <code>data/case-index.js</code></li>'
        + '<li>刷新本页；校验失败会列出具体条目与缺失字段，不会覆盖旧快照</li></ol></div>';
      return;
    }
    el.innerHTML = '';
  }

  /* ---------------- 指标 / 筛选 ---------------- */
  function renderKpis() {
    const st = (M ? M.stats(C) : (C.stats || {}));
    const demo = isDemo();
    const n = function (v, l, tip) { return '<span class="cs-stat"' + (tip ? ' title="' + esc(tip) + '"' : '') + '><b>' + v + '</b>' + l + '</span>'; };
    const aCount = st.publicA || 0;
    const vis = demo ? ITEMS.filter(function (x) { return x.publicity !== 'C'; }) : ITEMS;
    const srcCount = {};
    vis.forEach(function (x) { if (x.source) srcCount[x.source] = (srcCount[x.source] || 0) + 1; });
    const srcTxt = Object.keys(srcCount).sort(function (a, b) { return srcCount[b] - srcCount[a]; })
      .map(function (k) { return srcT(k) + ' ' + srcCount[k]; }).join(' · ');
    document.getElementById('ixKpis').innerHTML =
      n(vis.length, '索引条目', '只存摘要 / 事实 / 口径 / 索引地址，不复制正文')
      + n(st.industries.length, '覆盖行业', '按行业筛选')
      + n(aCount, 'A 级可对客', 'A 可直接引用；B 需改写脱敏；C 仅内部')
      + n(srcTxt || '—', '来源站', 'ATA · 云知道 · 钉钉文档 · 宜搭·凌云直上')
      + n((st.bySourceLib && Object.keys(st.bySourceLib).length) || 0, '主题库', '行业 AI 项目 / 千问办公 / 云产品 / AI Coding / 数据合规')
      + (demo ? '<span class="hint dim" style="align-self:center">演示模式：C 级与非公开链接已隐藏</span>' : '');
  }

  function chip(f, v, label, count) {
    return '<button type="button" class="chip' + (state[f] === v ? ' active' : '') + '" data-if="' + f + '" data-iv="' + esc(v) + '">'
      + esc(label) + (count != null ? '<span class="c">' + count + '</span>' : '') + '</button>';
  }
  function select(id, f, label, opts) {
    return '<select class="chip" id="' + id + '" aria-label="' + esc(label) + '"><option value="all">' + esc(label) + '</option>'
      + opts.map(function (o) {
        return '<option value="' + esc(o.t) + '"' + (state[f] === o.t ? ' selected' : '') + '>' + esc(o.t) + '（' + o.n + '）</option>';
      }).join('') + '</select>';
  }
  function renderFilters() {
    const demo = isDemo();
    /* 演示模式不提供访问级别筛选；此前选中的内网 / 受限口径要复位，否则列表全空 */
    if (demo && state.access !== 'all') state.access = 'all';
    const pool = ITEMS.filter(function (it) { return !demo || it.publicity !== 'C'; });
    const libs = M ? M.facet(pool, 'sourceLib') : [];
    const srcs = M ? M.facet(pool.filter(function (it) { return it.source; }), 'source') : [];
    const inds = M ? M.facet(pool, 'industry') : [];
    const prods = M ? M.facet(pool, 'products') : [];
    const scenes = M ? M.facet(pool, 'scenes') : [];
    const pubs = M ? M.facet(pool, 'publicity') : [];
    const pubCount = {};
    pubs.forEach(function (x) { pubCount[x.t] = x.n; });
    const accCount = {};
    (demo ? [] : ITEMS).forEach(function (it) { (it.links || []).forEach(function (l) { accCount[l.access] = (accCount[l.access] || 0) + 1; }); });
    const accs = Object.keys(M ? M.ACCESS : {}).filter(function (k) { return accCount[k]; })
      .map(function (k) { return { t: k, n: accCount[k] }; })
      .sort(function (a, b) { return b.n - a.n; });

    const el = document.getElementById('ixFilters');
    el.innerHTML =
      '<div class="ix-frow"><span class="cs-fl">来源站</span>' + chip('src', 'all', '全部', pool.length)
      + srcs.map(function (x) { return chip('src', x.t, srcT(x.t), x.n); }).join('')
      + '<span class="pt-sp"></span><span class="cs-fl">主题库</span>' + chip('lib', 'all', '全部', pool.length)
      + libs.map(function (x) { return chip('lib', x.t, libT(x.t), x.n); }).join('')
      + '</div>'
      + '<div class="ix-frow"><span class="cs-fl">口径</span>' + chip('pub', 'all', '全部', pool.length)
      + pubs.map(function (x) { return chip('pub', x.t, x.t + ' ' + pubT(x.t).t, pubCount[x.t]); }).join('')
      + '<span class="pt-sp"></span><span class="cs-fl">访问</span>' + chip('access', 'all', '全部', null)
      + (demo ? '' : accs.map(function (x) { return chip('access', x.t, accT(x.t).t, accCount[x.t]); }).join(''))
      + '</div>'
      + '<div class="ix-frow">'
      + select('ixIndustry', 'industry', '全部行业', inds)
      + select('ixProduct', 'product', '全部产品', prods)
      + select('ixScene', 'scene', '全部场景', scenes)
      + '<span class="pt-sp"></span><select class="chip" id="ixSort" aria-label="排序"><option value="updated"' + (state.sort === 'updated' ? ' selected' : '') + '>最近更新</option><option value="title"' + (state.sort === 'title' ? ' selected' : '') + '>按标题</option></select>'
      + '</div>';
    const q = document.getElementById('ix-q');
    if (q) q.value = state.q;
  }

  /* ---------------- 卡片 ---------------- */
  function filtered() {
    return M ? M.query(ITEMS, {
      q: state.q, src: state.src, lib: state.lib, industry: state.industry, product: state.product,
      scene: state.scene, pub: state.pub, access: state.access, sort: state.sort, demo: isDemo()
    }) : ITEMS;
  }
  function card(it) {
    const demo = isDemo();
    const sub = M ? M.subjectOf(it, demo) : it.subject;
    const facts = cardFacts(it);
    const tags = (it.products || []).slice(0, 2).concat((it.scenes || []).slice(0, 2));
    return '<article class="cs-card ix-card" data-ix-open="' + esc(it.id) + '" role="button" tabindex="0">'
      + coverHtml(it, demo)
      + '<div class="ix-top">' + srcTag(it.source) + '<span class="tag b">' + esc(libT(it.sourceLib)) + '</span><span class="tag">' + esc(it.industry) + '</span>'
      + '<span class="ix-date">' + esc(day(it.date)) + '</span></div>'
      + '<h4>' + esc(it.title) + '</h4>'
      + '<div class="ix-subject">' + (sub ? esc(sub) + ' · ' : '') + esc(it.form || '案例')
      + (it.author ? ' · <span class="dim">' + esc(it.author) + '</span>' : '') + '</div>'
      + '<p class="cs-d">' + esc(it.value) + '</p>'
      + (facts.length ? '<ul class="ix-facts">' + facts.map(function (f) {
        return '<li>' + esc(f.text) + '</li>';
      }).join('') + '</ul>' : '')
      + (tags.length ? '<div class="cs-tags">' + tags.map(function (t) { return '<span class="tag">' + esc(t) + '</span>'; }).join('') + '</div>' : '')
      + '<div class="cs-meta">' + pubTag(it.publicity) + accessSummary(it, demo)
      + (metTxt(it) ? '<span class="ix-hot">' + esc(metTxt(it)) + '</span>' : '')
      + '<button type="button" class="rfbtn ix-copy" data-ix-copy="' + esc(it.id) + '">复制引用</button>'
      + '</div></article>';
  }
  function renderGrid() {
    const list = filtered();
    const total = document.getElementById('ixTotal');
    if (total) total.textContent = list.length + ' / ' + (isDemo() ? ITEMS.filter(function (x) { return x.publicity !== 'C'; }).length : ITEMS.length) + ' 条';
    document.getElementById('ixGrid').innerHTML = list.length ? list.map(card).join('')
      : '<div class="note" style="margin:6px 0 0">没有匹配的案例。清空筛选或换个关键词（客户 / 行业 / 产品 / 场景 / 事实均可搜）。</div>';
    ensureBase(); hydrateCovers();
    const exp = document.getElementById('ixExport');
    if (exp) exp.disabled = isDemo() || !list.length;
  }

  /* ---------------- 详情 ---------------- */
  function openDetail(id, viaRoute) {
    const it = BY_ID[id];
    if (!it || (isDemo() && it.publicity === 'C')) return;
    const demo = isDemo();
    const dr = document.getElementById('ixDrawer'), mask = document.getElementById('ixMask');
    document.getElementById('ixDTitle').textContent = it.title;
    const sub = M ? M.subjectOf(it, demo) : it.subject;
    const B = [];
    B.push(coverHtml(it, demo, 'ix-dcover'));
    B.push('<div class="ix-dmeta">' + srcTag(it.source) + '<span class="tag b">' + esc(libT(it.sourceLib)) + '</span>'
      + '<span class="tag">' + esc(it.industry) + '</span>' + pubTag(it.publicity)
      + (sub ? '<span class="tag">' + esc(sub) + '</span>' : '')
      + (it.form ? '<span class="tag">' + esc(it.form) + '</span>' : '')
      + (it.date ? '<span class="tag">' + esc(day(it.date)) + '</span>' : '')
      + (it.author ? '<span class="tag">作者 · ' + esc(it.author) + '</span>' : '')
      + (it.owner ? '<span class="tag">维护 · ' + esc(it.owner) + '</span>' : '') + '</div>');
    if (it.publishedAt || metTxt(it)) {
      B.push('<div class="ix-origin">'
        + (it.publishedAt ? '<span class="dim">发布 ' + esc(day(it.publishedAt)) + '</span>' : '')
        + (metTxt(it) ? '<span class="dim">' + esc(metTxt(it)) + '</span>' : '')
        + (it.source ? '<span class="dim">来源 ' + esc(srcT(it.source)) + '</span>' : '') + '</div>');
    }
    B.push('<div class="ix-value">' + esc(it.value) + '</div>');
    B.push('<div class="cd-sec"><h4>可引用事实<span class="hint dim">数字必须带口径；无口径的不进 PPT</span></h4></div>'
      + '<ul class="ix-factlist">' + (it.facts || []).map(function (f) {
        return '<li><b>' + esc(f.text) + '</b><div class="dim">口径：' + esc(f.basis || '待补') + (f.asOf ? ' · 时点：' + esc(f.asOf) : '') + '</div></li>';
      }).join('') + '</ul>');
    B.push('<div class="cd-sec"><h4>索引地址<span class="hint dim">' + (demo ? '演示模式只显示公开链接' : '内网链接需在公司网络 / VPN 打开') + '</span></h4></div>'
      + linkRows(it, demo));
    const cats = []
      .concat((it.products || []).map(function (x) { return ['产品', x]; }))
      .concat((it.scenes || []).map(function (x) { return ['场景', x]; }))
      .concat((it.tags || []).map(function (x) { return ['标签', x]; }));
    if (cats.length) {
      B.push('<div class="cd-sec"><h4>维度</h4></div><div class="cs-tags">' + cats.map(function (p) {
        return '<span class="tag">' + esc(p[0]) + ' · ' + esc(p[1]) + '</span>';
      }).join('') + '</div>');
    }
    if (it.note) B.push('<div class="cd-sec"><h4>使用备注</h4></div><div class="ix-note">' + esc(it.note) + '</div>');
    document.getElementById('ixDBody').innerHTML = B.join('');
    ensureBase(); hydrateCovers('#ixDBody');
    document.getElementById('ixDFoot').innerHTML = '<button type="button" class="rfbtn" data-ix-copy="' + esc(it.id) + '">复制引用块</button>'
      + (demo ? '<span class="hint dim">演示模式：C 级案例与非公开链接已隐藏</span>' : '')
      + '<span class="pt-sp"></span><button type="button" class="rfbtn" id="ixDClose2">关闭</button>';
    mask.classList.add('on'); dr.classList.add('on');
    dr.setAttribute('aria-hidden', 'false');
    document.body.classList.add('ix-open');
    OPEN_ID = id;
    const nh = '#/intel/' + encodeURIComponent(id);
    if (!viaRoute && location.hash !== nh) location.hash = nh;
  }
  function closeDetail(viaRoute) {
    const dr = document.getElementById('ixDrawer'), mask = document.getElementById('ixMask');
    if (!dr || !dr.classList.contains('on')) return;
    dr.classList.remove('on'); mask.classList.remove('on');
    dr.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('ix-open');
    OPEN_ID = '';
    if (!viaRoute && location.hash.indexOf('#/intel/') === 0) location.hash = '#/intel';
  }

  function copyText(text, btn) {
    const done = function (ok) {
      if (!btn) return;
      const old = btn.textContent;
      btn.textContent = ok ? '已复制' : '复制失败';
      setTimeout(function () { btn.textContent = old; }, 1600);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { done(true); }, function () { fallback(text, done); });
    } else fallback(text, done);
  }
  function fallback(text, done) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      const ok = document.execCommand('copy');
      ta.remove(); done(ok);
    } catch (e) { done(false); }
  }

  function exportMarkdown() {
    const list = filtered();
    if (!list.length || isDemo()) return;
    const lines = ['# 内部案例索引 · ' + new Date().toISOString().slice(0, 10), '', '共 ' + list.length + ' 条（当前筛选）。只含摘要、口径与索引地址。', ''];
    list.forEach(function (it) {
      lines.push('## [' + (it.source ? srcT(it.source) + ' · ' : '') + libT(it.sourceLib) + '] ' + it.title);
      lines.push('- 主体：' + (it.subject || '—') + ' · 行业：' + it.industry + ' · 形式：' + (it.form || '—') + ' · 口径：' + it.publicity + ' ' + pubT(it.publicity).t);
      if (it.author || it.publishedAt) lines.push('- 作者：' + (it.author || '—') + ' · 发布：' + (it.publishedAt || it.date || '—') + (metTxt(it) ? ' · ' + metTxt(it) : ''));
      lines.push('- 价值：' + it.value);
      (it.facts || []).forEach(function (f) { lines.push('- 事实：' + f.text + '（口径：' + (f.basis || '待补') + (f.asOf ? '；时点：' + f.asOf : '') + '）'); });
      (it.links || []).filter(function (l) { return l.access !== 'local'; }).forEach(function (l) { lines.push('- 索引地址：' + l.label + ' · ' + l.system + ' · ' + l.url); }); /* 本机素材链接离机无效，导出不带 */
      lines.push('');
    });
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = '案例索引_' + new Date().toISOString().slice(0, 10).replace(/-/g, '') + '.md';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
  }

  /* ---------------- 绑定 / 生命周期 ---------------- */
  function bind() {
    if (bound) return;
    bound = true;
    const root = document.getElementById('ixRoot');
    const filters = document.getElementById('ixFilters');

    filters.addEventListener('click', function (e) {
      const b = e.target.closest('[data-if]');
      if (!b) return;
      state[b.dataset.if] = b.dataset.iv;
      renderFilters(); renderGrid();
    });
    /* 筛选条每次重渲都会换掉 select 节点，change 监听必须委托在容器上 */
    filters.addEventListener('change', function (e) {
      const id = e.target.id;
      if (id === 'ixIndustry') state.industry = e.target.value;
      else if (id === 'ixProduct') state.product = e.target.value;
      else if (id === 'ixScene') state.scene = e.target.value;
      else if (id === 'ixSort') state.sort = e.target.value;
      else return;
      renderGrid();
    });
    document.getElementById('ix-q').addEventListener('input', function (e) { state.q = e.target.value; renderGrid(); });

    const clickCard = function (el) { if (el && el.dataset.ixOpen) openDetail(el.dataset.ixOpen); };
    root.addEventListener('click', function (e) {
      const cp = e.target.closest('[data-ix-copy]');
      if (cp) { e.stopPropagation(); copyText(M.quote(BY_ID[cp.dataset.ixCopy], { demo: isDemo() }), cp); return; }
      const cardEl = e.target.closest('[data-ix-open]');
      if (cardEl) clickCard(cardEl);
    });
    root.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const cardEl = e.target.closest('[data-ix-open]');
      if (!cardEl) return;
      e.preventDefault(); clickCard(cardEl);
    });
    document.addEventListener('click', function (e) {
      const cp = e.target.closest('#ixDrawer [data-ix-copy]');
      if (cp) { e.stopPropagation(); copyText(M.quote(BY_ID[cp.dataset.ixCopy], { demo: isDemo() }), cp); return; }
      if (e.target.id === 'ixDClose2' || e.target.closest('#ixDClose')) closeDetail();
    });
    document.getElementById('ixMask').addEventListener('click', function () { closeDetail(); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeDetail();
    });
    document.getElementById('ixExport').addEventListener('click', exportMarkdown);
    /* 演示模式可随时切换（按钮 / Shift+D），切换后按新口径重渲染；
     * 已打开的抽屉也要重算——否则先开详情再进演示，内网链接仍留在页面上 */
    if (window.MutationObserver) {
      observer = new MutationObserver(function () {
        renderKpis(); renderFilters(); renderGrid();
        const dr = document.getElementById('ixDrawer');
        if (dr && dr.classList.contains('on')) {
          if (OPEN_ID && !(isDemo() && BY_ID[OPEN_ID] && BY_ID[OPEN_ID].publicity === 'C')) openDetail(OPEN_ID, true);
          else closeDetail(true);
        }
      });
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    }
  }

  function renderAll() { renderNote(); renderKpis(); renderFilters(); renderGrid(); }

  function init(ctx) {
    TITLE_FN = (ctx || {}).title || null;
    ensureBase();
    renderAll(); /* 先渲出筛选条：bind 要挂 ixIndustry / ixProduct 等动态节点的监听 */
    bind();
    sayTitle();
  }
  function fresh() { return freshItems(); }
  function retitle() { sayTitle(); }
  function close() { closeDetail(true); }
  function resume() { renderKpis(); renderFilters(); renderGrid(); ensureBase(); hydrateCovers(); }

  function applyRoute() {
    const m = /^#\/intel\/(.+)$/.exec(location.hash || '');
    if (m && BY_ID[decodeURIComponent(m[1])] && !(isDemo() && BY_ID[decodeURIComponent(m[1])].publicity === 'C')) {
      openDetail(decodeURIComponent(m[1]), true); return true;
    }
    if ((location.hash || '').indexOf('#/intel/') === 0) closeDetail(true);
    return false;
  }

  /* 统一案例库（#/hub）复用接口：卡片渲染与详情抽屉由本视图提供；open 固定 viaRoute=true（不写 hash，
   * 统一视图里开抽屉不能把页面路由拽回 #/intel）。演示 C 级护栏在 cardHtml / open 内部生效。 */
  window.OW_INTEL_VIEW = {
    init: init, fresh: fresh, retitle: retitle, close: close, resume: resume, applyRoute: applyRoute,
    hub: { cardHtml: card, open: function (id) { openDetail(id, true); }, close: function () { closeDetail(true); }, hydrate: hydrateCovers }
  };
})();
