/* AI×工业软件视图：概览 / 工作沉淀 / 行业案例 / 沙龙案例
 * cases.html 的库面板之一（不再是独立页面）：由 assets/pages/cases.js 的切换壳调 init(ctx) 起，
 * 自己不接 S.boot（一页只能 boot 一次）；深链路由由壳层判库后转交 applyRoute()。
 * 只读 data/industry.js 快照（window.__INDUSTRY__），筛选与统计走 assets/models/industry-model.js。
 * 工作沉淀 = tools/industry.json 人工口径 + Qoder 会话自动发现（auto:true，只留标题/摘要/轮次，不留原文）；
 * 行业案例只存摘要与官方来源链接；沙龙视频共用案例库的本地挂载与桥播放（/media/video/<token>）。
 * 深链：#/industry/work/<id> · #/industry/case/<id> · #/industry/video/<id>
 * 元素 id 一律 ind* / ivm* 前缀：与同页的案例库面板（cs* / vm*）不撞。 */
(function () {
  'use strict';
  const S = window.SA, M = window.OW_INDUSTRY;
  const C = window.__INDUSTRY__ || { status: 'unconfigured', works: [], cases: [], videos: { items: [] } };
  const WORKS = C.works || [];
  const CASES = C.cases || [];
  const PROF = C.profile || null;
  const SALON = C.salon || null;
  const SVIDS = (SALON && SALON.videos) || [];
  const VIDS = (C.videos && C.videos.items) || [];
  const V_BY_ID = {};
  SVIDS.forEach(function (v) { if (v.id) V_BY_ID[v.id] = v; });
  const W_BY_ID = {}, C_BY_ID = {}, ART_BY_TOKEN = {};
  WORKS.forEach(function (w) {
    W_BY_ID[w.id] = w;
    (w.artifacts || []).forEach(function (a) { if (a.token && !ART_BY_TOKEN[a.token]) ART_BY_TOKEN[a.token] = a; });
  });
  CASES.forEach(function (c) { C_BY_ID[c.id] = c; });
  const state = { wd: 'all', wkind: 'all', wsrc: 'all', wtag: 'all', wq: '', cd: 'all', cy: 'all', cv: 'all', cq: '' };
  let TABS = null;
  /* 标题由壳层写：记住当前页签的标题，切库回来时重报一次（retitle） */
  let TITLE_FN = null, TITLE = 'AI×工业软件';
  function sayTitle() { if (TITLE_FN) TITLE_FN(TITLE); }

  const esc = S.esc, safeUrl = S.safeUrl;
  const isDemo = function () { return document.documentElement.classList.contains('demo'); };
  const domainOf = function (id) { return M ? M.domainOf(id) : { t: id || '其他', d: '' }; };
  function day(s) { return s ? String(s).slice(0, 10) : '—'; }
  function fmtSize(n) {
    if (!n) return '—';
    if (n >= 1024 * 1024 * 1024) return (n / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
    return Math.max(1, Math.round(n / (1024 * 1024))) + ' MB';
  }
  function fmtArtSize(n) { return window.OW_ART ? window.OW_ART.fmtSize(n) : ''; }
  function fmtDur(s) {    s = Math.round(+s || 0);
    if (!s) return '';
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, '0');
    return h ? h + ':' + String(m).padStart(2, '0') + ':' + sec : m + ':' + sec;
  }
  function stats() { return M ? M.stats(C) : { works: WORKS.length, curated: 0, auto: 0, cases: CASES.length, videos: VIDS.length, byDomain: {}, workByDomain: {} }; }
  function unconfigured() { return C.status === 'unconfigured' || (!WORKS.length && !CASES.length && !SALON); }

  /* ---------------- 新鲜度 / 状态 / 刷新 ---------------- */
  /* 条目返回给壳层（cases.js）与另两库合成一次 setFresh：三库同页，顶栏只有一条数据徽标 */
  function freshItems() {
    if (unconfigured()) {
      return [{ label: 'AI×工业软件', bad: true, hint: '未配置 · 复制 tools/industry.json.example 填写' }];
    }
    const v = C.videos || {};
    const mapped = SVIDS.filter(function (x) { return x.id; }).length;
    return [
      { label: '工作沉淀 ' + WORKS.length + ' 条', fetchedAt: C.fetchedAt, warnMs: 30 * 86400000,
        bad: C.status === 'error', note: C.status === 'ok' ? '' : (C.note || C.status),
        hint: '人工口径 ' + stats().curated + ' 条 · 自动发现 ' + stats().auto + ' 条 · ' + S.fresh.note('industry') },
      { label: '行业案例 ' + CASES.length + ' 个', fetchedAt: C.fetchedAt, warnMs: 60 * 86400000,
        hint: 'tools/industry.json cases · 只存摘要与官方来源链接' },
      { label: '沙龙视频 ' + mapped + '/' + SVIDS.length + ' 段', fetchedAt: v.at, warnMs: 7 * 86400000,
        bad: v.status === 'error', note: v.status === 'ok' ? '' : (v.note || v.status),
        hint: 'tools/industry.json videos.dirs · 播放走本地桥 /media/video' }
    ];
  }
  function renderNote() {
    const el = document.getElementById('indNote');
    if (unconfigured()) {
      el.innerHTML = '<div class="card pad ld-setup"><b>尚未接入 AI×工业软件</b>'
        + '<ol><li>复制 <code>tools/industry.json.example</code> 为 <code>tools/industry.json</code></li>'
        + '<li>填客户画像、工作沉淀、行业案例与沙龙信息；<code>discover.roots</code> 指向 Qoder 会话目录（默认 <code>~/.qoder/projects</code> ＋ <code>~/.qoderwork/projects</code>）</li>'
        + '<li>沙龙视频放进 <code>tools/industry.json</code> 的 <code>videos.dirs</code> 挂载目录，文件名与 <code>salon.videos[].file</code> 一致（与案例库视频列表相互独立）</li>'
        + '<li>到<a href="datasource.html">数据源页</a>立即更新「AI×工业软件」，或在本页点「刷新」</li></ol></div>';
      return;
    }
    const notes = [];
    if (C.status === 'error') notes.push('<b>快照生成失败：</b>' + esc(C.note || '沿用上次结果'));
    else if (C.status === 'degraded') notes.push('<b>部分源降级：</b>' + esc(C.note || '沿用上次成功结果'));
    const miss = SVIDS.filter(function (v) { return v.missing; });
    if (miss.length) notes.push('<b>沙龙视频未找到：</b>' + esc(miss.map(function (v) { return v.file; }).join('、')) + '（确认已放进 videos.dirs 并刷新）');
    const d = C.discover || {};
    if (d.status === 'degraded') notes.push('<b>会话发现降级：</b>' + esc(d.note || '会话目录不可读'));
    el.innerHTML = notes.length ? '<div class="note">' + notes.join('<br>') + '</div>' : '';
  }
  function renderKpis() {
    const st = stats();
    const doms = Object.keys(st.byDomain || {}).length;
    const stat = function (n, l, tip) {
      return '<span class="cs-stat"' + (tip ? ' title="' + esc(tip) + '"' : '') + '><b>' + n + '</b>' + l + '</span>';
    };
    document.getElementById('indKpis').innerHTML =
      stat(st.works, '工作沉淀', '人工整理 ' + st.curated + ' 条；Qoder 会话自动发现 ' + st.auto + ' 条')
      + stat(st.cases, '行业案例', '覆盖 ' + doms + ' 个方向 · ' + (st.vendors || 0) + ' 家厂商 / 机构')
      + stat((SVIDS.length || 0), '沙龙视频', (SALON ? SALON.event + ' · ' + SALON.date : '未配置沙龙'))
      + stat((PROF && PROF.customers ? PROF.customers.length : 0), '标杆客户', PROF ? PROF.name : '未配置客户画像');
  }
  function renderBar() {
    const el = document.getElementById('indBar');
    el.innerHTML = '<button type="button" class="rfbtn" id="indRfr">↻ 刷新</button>'
      + '<span class="hint dim" id="indBridge" style="font-size:var(--fs-sub)">本地桥检测中…</span>';
    const btn = document.getElementById('indRfr'), tip = document.getElementById('indBridge');
    S.bridge.ping().then(function (on) {
      tip.textContent = on ? '本地桥在线 · 会话发现与视频播放可用' : '本地桥未运行 · 正在显示上次成功的结果';
      btn.disabled = !on;
      if (!on) return;
      btn.addEventListener('click', function () {
        btn.disabled = true; tip.textContent = '刷新中（扫描会话 + 视频挂载，约 10–30 秒）…';
        S.bridge.post('/refresh', { group: 'industry' }, 600000).then(function (j) {
          if (j && j.ok) { tip.textContent = '刷新完成，重新加载…'; setTimeout(function () { location.reload(); }, 600); return; }
          btn.disabled = false; tip.textContent = '刷新失败：' + ((j && j.note) || '未知错误');
        });
      });
    });
  }

  /* ---------------- 概览 ---------------- */
  function renderOverview() {
    const el = document.getElementById('indOverview');
    const st = stats();
    const B = [];
    if (PROF) {
      B.push('<div class="card pad ind-hero">'
        + '<div class="ind-hero-main"><span class="ind-kicker">客户画像</span><h3>' + esc(PROF.name) + '</h3>'
        + (PROF.pos ? '<p>' + esc(PROF.pos) + '</p>' : '')
        + (PROF.kernel ? '<p class="ind-kernel"><b>技术底座</b>' + esc(PROF.kernel) + '</p>' : '')
        + ((PROF.customers || []).length ? '<div class="ind-chips">' + PROF.customers.map(function (c) { return '<span class="tag">' + esc(c) + '</span>'; }).join('') + '</div>' : '')
        + '</div>'
        + '<div class="ind-hero-side"><div class="ind-num"><b>' + st.cases + '</b><span>行业案例</span></div>'
        + '<div class="ind-num"><b>' + st.works + '</b><span>工作沉淀</span></div>'
        + '<div class="ind-num"><b>' + Object.keys(st.byDomain || {}).length + '</b><span>覆盖方向</span></div></div>'
        + '</div>');
    }
    const cols = [];
    if (PROF && (PROF.lines || []).length) {
      cols.push('<div class="card pad ind-pane"><h4>产品线</h4><ul class="ind-list">'
        + PROF.lines.map(function (l) { return '<li><b>' + esc(l.t) + '</b><span>' + esc(l.d) + '</span></li>'; }).join('') + '</ul></div>');
    }
    if (PROF && (PROF.ai || []).length) {
      cols.push('<div class="card pad ind-pane"><h4>AI 能力</h4><ul class="ind-list">'
        + PROF.ai.map(function (l) { return '<li><b>' + esc(l.t) + '</b><span>' + esc(l.d) + '</span></li>'; }).join('') + '</ul></div>');
    }
    if (PROF && (PROF.entry || []).length) {
      cols.push('<div class="card pad ind-pane"><h4>AI 切入点</h4><ul class="ind-list">'
        + PROF.entry.map(function (l) { return '<li><b>' + esc(l.t) + '</b><span>' + esc(l.d) + '</span></li>'; }).join('') + '</ul></div>');
    }
    if (cols.length) B.push('<div class="ind-cols">' + cols.join('') + '</div>');

    const doms = (M ? M.DOMAINS : []).map(function (d) {
      return { id: d.id, t: d.t, d: d.d, n: (st.byDomain || {})[d.id] || 0, w: (st.workByDomain || {})[d.id] || 0 };
    }).filter(function (d) { return d.n || d.w; });
    if (doms.length) {
      const max = Math.max.apply(null, doms.map(function (d) { return d.n; }).concat([1]));
      B.push('<div class="card pad ind-pane"><h4>方向分布<span class="hint dim">案例数 · 工作数</span></h4><div class="ind-bars">'
        + doms.map(function (d) {
          return '<div class="ind-bar"><span class="ind-bar-t">' + esc(d.t) + '</span>'
            + '<span class="ind-bar-track"><i style="width:' + Math.max(4, Math.round(d.n / max * 100)) + '%"></i></span>'
            + '<span class="ind-bar-n">' + d.n + ' · ' + d.w + '</span></div>';
        }).join('') + '</div></div>');
    }

    const recent = WORKS.slice().sort(function (a, b) { return String(b.date || '').localeCompare(String(a.date || '')); }).slice(0, 5);
    if (recent.length) {
      B.push('<div class="card pad ind-pane"><h4>最近的工作沉淀</h4><div class="ind-recent">'
        + recent.map(function (w) {
          return '<button type="button" class="ind-recent-row" data-work="' + esc(w.id) + '">'
            + '<span class="tag b">' + esc(domainOf(w.domain).t) + '</span>'
            + '<span class="ind-recent-t">' + esc(w.title) + '</span>'
            + '<span class="dim">' + esc(day(w.date)) + '</span></button>';
        }).join('') + '</div>'
        + '<div class="ind-more"><button type="button" class="rfbtn" id="indGoWorks">查看全部 ' + WORKS.length + ' 条 →</button></div></div>');
    }

    const d = C.discover || {};
    if (d.status && d.status !== 'off') {
      B.push('<div class="ind-discover"><b>会话自动发现</b><span>' + esc(d.note || '') + '</span>'
        + (d.roots && d.roots.length ? '<span class="dim">' + esc(d.roots.join(' · ')) + '</span>' : '') + '</div>');
    }
    el.innerHTML = B.join('') || '<div class="note">暂无概览数据。</div>';
    const gw = document.getElementById('indGoWorks');
    if (gw) gw.addEventListener('click', function () { if (TABS) TABS.set('works'); });
  }

  /* ---------------- 筛选条 ---------------- */
  function chips(f, label, pairs) {
    return '<span class="cs-fl">' + label + '</span>' + pairs.map(function (p) {
      return '<button type="button" class="chip' + (state[f] === p[0] ? ' active' : '') + '" data-f="' + f + '" data-v="' + esc(p[0]) + '">' + esc(p[1]) + (p[2] != null ? '<span class="c">' + p[2] + '</span>' : '') + '</button>';
    }).join('');
  }
  function renderWorkFilters() {
    const cnt = function (f, v) {
      return WORKS.filter(function (w) {
        return f === 'domain' ? w.domain === v : f === 'kind' ? w.kind === v : f === 'auto' ? !!w.auto === v : true;
      }).length;
    };
    const doms = (M ? M.DOMAINS : []).filter(function (d) { return cnt('domain', d.id); });
    const kinds = (M ? M.KINDS : []).filter(function (k) { return cnt('kind', k); });
    const tagList = M ? M.tags([], WORKS) : [];
    document.getElementById('wkFilters').innerHTML =
      chips('wd', '方向', [['all', '全部', WORKS.length]].concat(doms.map(function (d) { return [d.id, d.t, cnt('domain', d.id)]; })))
      + chips('wkind', '类型', [['all', '全部']].concat(kinds.map(function (k) { return [k, k, cnt('kind', k)]; })))
      + chips('wsrc', '来源', [['all', '全部'], ['curated', '人工整理', cnt('auto', false)], ['auto', '自动发现', cnt('auto', true)]])
      + (tagList.length ? '<select class="chip" id="wk-tag" aria-label="按标签筛选"><option value="all">全部标签</option>'
        + tagList.map(function (t) { return '<option value="' + esc(t) + '"' + (state.wtag === t ? ' selected' : '') + '>' + esc(t) + '</option>'; }).join('') + '</select>' : '');
  }
  function renderCaseFilters() {
    const cnt = function (f, v) { return CASES.filter(function (c) { return f === 'domain' ? c.domain === v : f === 'year' ? String(c.year) === String(v) : f === 'vendor' ? c.vendor === v : true; }).length; };
    const doms = (M ? M.DOMAINS : []).filter(function (d) { return cnt('domain', d.id); });
    const years = Array.from(new Set(CASES.map(function (c) { return String(c.year || ''); }).filter(Boolean))).sort().reverse();
    const vendors = Array.from(new Set(CASES.map(function (c) { return c.vendor; }).filter(Boolean))).sort(function (a, b) { return a.localeCompare(b, 'zh'); });
    document.getElementById('indCsFilters').innerHTML =
      chips('cd', '方向', [['all', '全部', CASES.length]].concat(doms.map(function (d) { return [d.id, d.t, cnt('domain', d.id)]; })))
      + chips('cy', '年份', [['all', '全部']].concat(years.slice(0, 5).map(function (y) { return [y, y, cnt('year', y)]; })))
      + (vendors.length > 6 ? '<select class="chip" id="indCsVendor" aria-label="按厂商筛选"><option value="all">全部厂商</option>'
        + vendors.map(function (v) { return '<option value="' + esc(v) + '"' + (state.cv === v ? ' selected' : '') + '>' + esc(v) + '</option>'; }).join('') + '</select>'
        : chips('cv', '厂商', [['all', '全部']].concat(vendors.map(function (v) { return [v, v, cnt('vendor', v)]; }))));
  }

  /* ---------------- 工作沉淀 ---------------- */
  function filteredWorks() {
    if (!M) return WORKS;
    return M.queryWorks(WORKS, { q: state.wq, domain: state.wd, kind: state.wkind, tag: state.wtag === 'all' ? '' : state.wtag,
      auto: state.wsrc === 'all' ? '' : state.wsrc });
  }
  function workCard(w) {
    const art = isDemo() ? [] : (w.artifacts || []);
    return '<article class="cs-card ind-work" data-work="' + esc(w.id) + '" role="button" tabindex="0">'
      + '<div class="ind-top"><span class="tag b">' + esc(domainOf(w.domain).t) + '</span><span class="tag">' + esc(w.kind || '其他') + '</span>'
      + '<span class="ind-date">' + esc(day(w.date)) + '</span></div>'
      + '<h4>' + esc(w.title) + '</h4>'
      + (w.summary ? '<p class="cs-d">' + esc(w.summary) + '</p>' : '')
      + ((w.tags || []).length ? '<div class="cs-tags">' + w.tags.map(function (t) { return '<span class="tag">' + esc(t) + '</span>'; }).join('') + '</div>' : '')
      + '<div class="cs-meta"><span>' + (w.auto ? '自动发现' : '人工整理') + '</span>'
      + (w.session && w.session.turns ? '<span>' + esc(w.session.turns) + ' 轮对话</span>' : '')
      + (art.length ? '<span>' + art.length + ' 个产物</span>' : '') + '</div>'
      + '</article>';
  }
  function renderWorks() {
    const list = filteredWorks();
    document.getElementById('wkTotal').textContent = list.length + ' / ' + WORKS.length + ' 条';
    document.getElementById('wkGrid').innerHTML = list.length ? list.map(workCard).join('')
      : '<div class="note" style="margin:6px 0 0">没有匹配的工作。清空筛选或换个关键词（标题 / 摘要 / 标签均可搜）。</div>';
  }

  /* ---------------- 行业案例 ---------------- */
  function filteredCases() {
    if (!M) return CASES;
    return M.queryCases(CASES, { q: state.cq, domain: state.cd, year: state.cy, vendor: state.cv });
  }
  function caseCard(c) {
    return '<article class="cs-card ind-case" data-case="' + esc(c.id) + '" role="button" tabindex="0">'
      + '<div class="ind-top"><span class="tag b">' + esc(domainOf(c.domain).t) + '</span>'
      + (c.year ? '<span class="tag">' + esc(c.year) + '</span>' : '')
      + (c.vendor ? '<span class="ind-vendor">' + esc(c.vendor) + '</span>' : '') + '</div>'
      + '<h4>' + esc(c.title) + '</h4>'
      + (c.what ? '<p class="cs-d">' + esc(c.what) + '</p>' : '')
      + ((c.metrics || []).length ? '<div class="ind-metrics">' + c.metrics.map(function (m) { return '<span>' + esc(m) + '</span>'; }).join('') + '</div>' : '')
      + '<div class="cs-meta">' + (c.customer ? '<span>客户 · ' + esc(c.customer) + '</span>' : '')
      + ((c.links || []).length ? '<span>' + c.links.length + ' 个来源</span>' : '') + '</div>'
      + '</article>';
  }
  function renderCases() {
    const list = filteredCases();
    document.getElementById('indCsTotal').textContent = list.length + ' / ' + CASES.length + ' 个';
    document.getElementById('indCsGrid').innerHTML = list.length ? list.map(caseCard).join('')
      : '<div class="note" style="margin:6px 0 0">没有匹配的案例。清空筛选或换个关键词（标题 / 厂商 / 客户 / 标签均可搜）。</div>';
  }

  /* ---------------- 沙龙案例 ---------------- */
  /* 沙龙视频卡：沙龙页与统一案例库（#/hub 的 videoCardHtml）共用同一份标记 */
  function salonCard(v) {
    const dur = fmtDur(v.dur);
    const bad = !v.id;
    return '<article class="vid-card">'
      + '<div class="vid-facade' + (bad ? ' off' : '') + '"' + (bad ? '' : ' data-vid="' + esc(v.id) + '" role="button" tabindex="0" aria-label="播放 ' + esc(v.title) + '"') + '>'
      + (!bad && v.cover ? '<img class="vid-poster" src="' + esc(safeUrl(v.cover)) + '" alt="" loading="lazy" decoding="async">' : '')
      + '<span class="vid-grp">' + esc(v.order || '') + (v.group ? ' · ' + esc(v.group) : '') + '</span>'
      + (bad ? '<span class="ind-miss">文件未挂载</span>' : '<span class="vid-play"><svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg></span>')
      + (dur ? '<span class="vid-dur">' + esc(dur) + '</span>' : '')
      + '</div>'
      + '<h4>' + esc(v.title || v.file) + '</h4>'
      + (v.desc ? '<p class="ind-vdesc">' + esc(v.desc) + '</p>' : '')
      + ((v.steps || []).length ? '<ol class="ind-steps">' + v.steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>' : '')
      + '<div class="cs-meta"><span>' + esc(fmtSize(v.size)) + '</span><span>' + esc(day(v.mtime)) + '</span>'
      + (v.oss ? '<span class="tag green">对外</span>' : '<span class="tag">仅本地</span>') + '</div>'
      + '<div class="cs-act">'
      + (bad ? '<button type="button" class="rfbtn" disabled>文件未挂载</button>'
        : '<button type="button" class="rfbtn" data-vid="' + esc(v.id) + '">播放</button>')
      + (v.oss ? '<a class="rfbtn" href="' + esc(safeUrl(v.oss.open)) + '" target="_blank" rel="noopener">OSS ↗</a>' : '')
      + '</div></article>';
  }
  function renderSalon() {
    const head = document.getElementById('salonHead'), grid = document.getElementById('salonGrid');
    document.getElementById('salonTotal').textContent = SVIDS.length + ' 段视频';
    if (!SALON) {
      head.innerHTML = '<div class="note">未配置沙龙内容（tools/industry.json salon）。</div>';
      grid.innerHTML = '';
      return;
    }
    head.innerHTML = '<article class="card pad ind-salon">'
      + '<div class="ind-kicker">' + esc(SALON.event || '沙龙分享') + (SALON.date ? ' · ' + esc(SALON.date) : '') + '</div>'
      + '<h3>' + esc(SALON.title) + '</h3>'
      + (SALON.summary ? '<p class="ind-salon-lead">' + esc(SALON.summary) + '</p>' : '')
      + ((SALON.points || []).length ? '<ul class="ind-points">' + SALON.points.map(function (p) { return '<li>' + esc(p) + '</li>'; }).join('') + '</ul>' : '')
      + (SALON.guardrail ? '<div class="ind-guard">' + esc(SALON.guardrail) + '</div>' : '')
      + '</article>';
    grid.innerHTML = SVIDS.map(salonCard).join('');
  }

  /* ---------------- 详情弹层 ---------------- */
  function ensureModal() {
    if (document.getElementById('indModal')) return;
    const m = document.createElement('div');
    m.id = 'indModal'; m.className = 'ind-modal'; m.setAttribute('aria-hidden', 'true');
    m.innerHTML = '<div class="im-mask" data-im-close></div>'
      + '<div class="im-box" role="dialog" aria-modal="true" aria-label="详情">'
      + '<div class="im-head"><b id="imTitle"></b><button type="button" class="vm-x" data-im-close aria-label="关闭">✕</button></div>'
      + '<div class="im-body" id="imBody"></div><div class="im-foot" id="imFoot"></div></div>';
    document.body.appendChild(m);
    m.addEventListener('click', function (e) { if (e.target.closest('[data-im-close]')) closeModal(); });
  }
  function openWork(id, viaRoute) {
    const w = W_BY_ID[id];
    if (!w) return;
    closeArt();
    if (TABS) TABS.set('works');
    ensureModal();
    document.getElementById('imTitle').textContent = w.title;
    const B = [];
    B.push('<div class="ind-top"><span class="tag b">' + esc(domainOf(w.domain).t) + '</span><span class="tag">' + esc(w.kind || '其他') + '</span>'
      + '<span class="ind-date">' + esc(day(w.date)) + '</span><span class="tag">' + (w.auto ? '自动发现' : '人工整理') + '</span></div>');
    if (w.summary) B.push('<p class="im-lead">' + esc(w.summary) + '</p>');
    if ((w.tags || []).length) B.push('<div class="cs-tags" style="margin-top:10px">' + w.tags.map(function (t) { return '<span class="tag">' + esc(t) + '</span>'; }).join('') + '</div>');
    if (!isDemo() && w.session) {
      B.push('<div class="cd-sec"><h4>会话</h4></div>' + S.cdLi('Qoder 会话', esc(w.session.id || '—'))
        + S.cdLi('对话轮次', esc(String(w.session.turns || 0)))
        + (w.session.cwd ? S.cdLi('工作目录', esc(w.session.cwd)) : ''));
    }
    if (!isDemo() && (w.artifacts || []).length) {
      B.push('<div class="cd-sec"><h4>产物</h4></div><div class="art-list">' + w.artifacts.map(function (a) {
        const meta = '<span class="dim">' + esc(String(a.ext || '').toUpperCase()) + (a.size ? ' · ' + esc(fmtArtSize(a.size)) : '') + '</span>';
        if (!a.token) return '<div class="art-row off"><b>' + esc(a.title || a.name) + '</b>' + meta + '<span class="dim">未关联本机文件</span></div>';
        return '<div class="art-row"><button type="button" class="art-btn" data-art="' + esc(a.token) + '">'
          + '<b>' + esc(a.title || a.name) + '</b>' + meta + '</button>'
          + '<a class="art-dl" data-dl="' + esc(a.token) + '" href="#" download>下载</a></div>';
      }).join('') + '</div>');
      S.bridge.ping().then(function (on) {
        const base = on ? ((S.bridge.state() || {}).base || '') : '';
        const m2 = document.getElementById('indModal');
        if (!base || !m2 || !m2.classList.contains('on')) return;
        w.artifacts.forEach(function (a) {
          if (!a.token) return;
          const link = m2.querySelector('.art-dl[data-dl="' + a.token + '"]');
          if (link) link.href = safeUrl(base + '/artifact/' + a.token + '?dl=1');
        });
      });
    }
    if (w.auto) B.push('<div class="note" style="margin-top:12px">自动发现条目由会话首条人类消息与命中词生成，只作线索；结论以人工整理稿为准。</div>');
    document.getElementById('imBody').innerHTML = B.join('');
    document.getElementById('imFoot').innerHTML = '';
    const m = document.getElementById('indModal');
    m.classList.add('on'); m.setAttribute('aria-hidden', 'false');
    document.getElementById('imBody').scrollTop = 0;
    const nh = '#/industry/work/' + encodeURIComponent(id);
    if (!viaRoute && location.hash !== nh) location.hash = nh;
  }
  function openCase(id, viaRoute) {
    const c = C_BY_ID[id];
    if (!c) return;
    closeArt();
    if (TABS) TABS.set('cases');
    ensureModal();
    document.getElementById('imTitle').textContent = c.title;
    const B = [];
    B.push('<div class="ind-top"><span class="tag b">' + esc(domainOf(c.domain).t) + '</span>'
      + (c.year ? '<span class="tag">' + esc(c.year) + '</span>' : '')
      + (c.vendor ? '<span class="ind-vendor">' + esc(c.vendor) + '</span>' : '') + '</div>');
    if (c.what) B.push('<p class="im-lead">' + esc(c.what) + '</p>');
    if ((c.metrics || []).length) B.push('<div class="ind-metrics" style="margin-top:10px">' + c.metrics.map(function (x) { return '<span>' + esc(x) + '</span>'; }).join('') + '</div>');
    const rows = [];
    if (c.vendor) rows.push(S.cdLi('厂商 / 机构', esc(c.vendor)));
    if (c.customer) rows.push(S.cdLi('客户', esc(c.customer)));
    if (c.year) rows.push(S.cdLi('年份', esc(c.year)));
    if ((c.tags || []).length) rows.push(S.cdLi('标签', (c.tags || []).map(function (t) { return '<span class="tag">' + esc(t) + '</span>'; }).join(' ')));
    if (rows.length) B.push('<div class="cd-sec"><h4>信息</h4></div>' + rows.join(''));
    if ((c.links || []).length) {
      B.push('<div class="cd-sec"><h4>官方来源</h4></div>' + c.links.map(function (l) {
        return S.cdLi(esc(l.label || '来源'), '<a href="' + esc(safeUrl(l.url)) + '" target="_blank" rel="noopener">' + esc(l.url) + ' ↗</a>');
      }).join(''));
    }
    if (c.note) B.push('<div class="note" style="margin-top:12px">' + esc(c.note) + '</div>');
    document.getElementById('imBody').innerHTML = B.join('');
    document.getElementById('imFoot').innerHTML = '';
    const m = document.getElementById('indModal');
    m.classList.add('on'); m.setAttribute('aria-hidden', 'false');
    document.getElementById('imBody').scrollTop = 0;
    const nh = '#/industry/case/' + encodeURIComponent(id);
    if (!viaRoute && location.hash !== nh) location.hash = nh;
  }
  function closeModal(viaRoute) {
    const m = document.getElementById('indModal');
    if (!m || !m.classList.contains('on')) return;
    if (m.contains(document.activeElement) && document.activeElement.blur) document.activeElement.blur();
    m.classList.remove('on'); m.setAttribute('aria-hidden', 'true');
    closeArt();
    if (!viaRoute && location.hash.indexOf('#/industry/') === 0) location.hash = '';
  }

  /* ---------------- 产物预览 ----------------
   * 弹层与各类渲染在 assets/components/artview.js（千问办公案例库共用同一套预览）。
   * 真身走桥 /artifact/<token>，页面只拿 token；演示模式整块产物不展示。 */
  function openArtifact(token) {
    const a = ART_BY_TOKEN[token];
    if (!a || isDemo() || !window.OW_ART) return;
    window.OW_ART.open(a);
  }
  function closeArt() {
    return window.OW_ART ? window.OW_ART.close() : false;
  }

  /* ---------------- 视频播放 ---------------- */
  function ensureVidModal() {
    if (document.getElementById('indVidModal')) return;
    const m = document.createElement('div');
    m.id = 'indVidModal'; m.className = 'vid-modal'; m.setAttribute('aria-hidden', 'true');
    m.innerHTML = '<div class="vm-mask" data-vm-close></div>'
      + '<div class="vm-box" role="dialog" aria-modal="true" aria-label="视频播放">'
      + '<div class="vm-head"><b id="ivmTitle"></b><span id="ivmTags"></span><button type="button" class="vm-x" data-vm-close aria-label="关闭视频">✕</button></div>'
      + '<video id="ivmPlayer" controls preload="metadata" playsinline></video>'
      + '<div class="vm-demo">演示模式：案例视频来自客户现场，内容不外放；退出演示模式后可播放。</div>'
      + '<div class="vm-foot"><span id="ivmMeta" class="dim"></span><span id="ivmActs"></span></div>'
      + '</div>';
    document.body.appendChild(m);
    m.addEventListener('click', function (e) { if (e.target.closest('[data-vm-close]')) closeVideo(); });
  }
  function openVideo(id, viaRoute) {
    const v = V_BY_ID[id];
    if (!v) return;
    closeArt();
    if (TABS) TABS.set('salon');
    ensureVidModal();
    const m = document.getElementById('indVidModal');
    document.getElementById('ivmTitle').textContent = v.title || v.file;
    document.getElementById('ivmTags').innerHTML = '<span class="tag b">' + esc(SALON.title || '沙龙') + '</span>'
      + (v.oss ? '<span class="tag green">OSS 对外</span>' : '<span class="tag">仅本地挂载</span>');
    document.getElementById('ivmMeta').textContent = [fmtDur(v.dur), fmtSize(v.size), day(v.mtime), String(v.ext || '').replace('.', '').toUpperCase()].filter(Boolean).join(' · ');
    document.getElementById('ivmActs').innerHTML = v.oss
      ? '<a class="rfbtn" href="' + esc(safeUrl(v.oss.open)) + '" target="_blank" rel="noopener">OSS 新窗口 ↗</a>' : '';
    const player = document.getElementById('ivmPlayer');
    if (isDemo()) {
      player.removeAttribute('src');
    } else {
      S.bridge.ping().then(function (on) {
        const base = on ? (S.bridge.state().base || '') : '';
        const src = base ? base + v.url : (v.oss && v.oss.open) || '';
        if (!src) {
          document.getElementById('ivmMeta').textContent = '本地桥未运行，且该视频仅本地挂载——启动本地服务后可播。';
          return;
        }
        player.src = safeUrl(src);
        /* 取流失败别黑屏静默：把原因写进模态脚行（文件被移动 / 桥重启 / 解码不支持） */
        player.onerror = function () {
          document.getElementById('ivmMeta').textContent = '视频取流失败' + (player.error ? '（code ' + player.error.code + '）' : '')
            + '：文件可能被移动或本地服务已重启，重跑刷新可校正。';
        };
        const p = player.play();
        if (p && p.catch) p.catch(function () { /* 自动播放被拒则等用户点播放键 */ });
      });
    }
    m.classList.add('on'); m.setAttribute('aria-hidden', 'false');
    const nh = '#/industry/video/' + encodeURIComponent(id);
    if (!viaRoute && location.hash !== nh) location.hash = nh;
  }
  function closeVideo(viaRoute) {
    const m = document.getElementById('indVidModal');
    if (!m || !m.classList.contains('on')) return;
    const player = document.getElementById('ivmPlayer');
    try { player.pause(); } catch (e) { /* 已停 */ }
    player.removeAttribute('src');
    try { player.load(); } catch (e) { /* 释放缓冲 */ }
    if (m.contains(document.activeElement) && document.activeElement.blur) document.activeElement.blur();
    m.classList.remove('on'); m.setAttribute('aria-hidden', 'true');
    if (!viaRoute && location.hash.indexOf('#/industry/') === 0) location.hash = '';
  }

  /* ---------------- 路由 ---------------- */
  function applyRoute() {
    const h = location.hash || '';
    let m = /^#\/industry\/work\/(.+)$/.exec(h);
    if (m && W_BY_ID[decodeURIComponent(m[1])]) { closeVideo(true); closeModal(true); openWork(decodeURIComponent(m[1]), true); return; }
    m = /^#\/industry\/case\/(.+)$/.exec(h);
    if (m && C_BY_ID[decodeURIComponent(m[1])]) { closeVideo(true); closeModal(true); openCase(decodeURIComponent(m[1]), true); return; }
    m = /^#\/industry\/video\/(.+)$/.exec(h);
    if (m && V_BY_ID[decodeURIComponent(m[1])]) { closeModal(true); openVideo(decodeURIComponent(m[1]), true); return; }
    if (h.indexOf('#/industry/work/') === 0 || h.indexOf('#/industry/case/') === 0) closeModal(true);
    if (h.indexOf('#/industry/video/') === 0) closeVideo(true);
  }

  /* ---------------- 交互 ---------------- */
  function onFilterClick(f, v) {
    state[f] = v;
    if (f === 'wd' || f === 'wkind' || f === 'wsrc') { renderWorkFilters(); renderWorks(); }
    if (f === 'cd' || f === 'cy' || f === 'cv') { renderCaseFilters(); renderCases(); }
  }
  function bind() {
    document.addEventListener('click', function (e) {
      /* 三库同页：卡片类交互只认自己面板里的（cases / qwc 也用 data-f、data-case、data-vid）；
       * data-art / data-dl 例外——产物弹层挂在 body 下，不在面板里 */
      const chip = e.target.closest('#indRoot [data-f]');
      if (chip) { onFilterClick(chip.dataset.f, chip.dataset.v); return; }
      const art = e.target.closest('[data-art]');
      if (art) { openArtifact(art.dataset.art); return; }
      const dl = e.target.closest('[data-dl]');
      if (dl) { if (!/^https?:/.test(dl.getAttribute('href') || '')) e.preventDefault(); return; }
      const work = e.target.closest('#indRoot [data-work]');
      if (work) { openWork(work.dataset.work); return; }
      const cse = e.target.closest('#indRoot [data-case]');
      if (cse) { openCase(cse.dataset.case); return; }
      const vid = e.target.closest('#indRoot [data-vid]');
      if (vid) { openVideo(vid.dataset.vid); return; }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { if (closeArt()) return; closeVideo(); closeModal(); return; }
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const t = e.target.closest && e.target.closest('#indRoot [data-work],#indRoot [data-case],#indRoot [data-vid]');
      if (!t) return;
      e.preventDefault();
      if (t.dataset.work) openWork(t.dataset.work);
      else if (t.dataset.case) openCase(t.dataset.case);
      else if (t.dataset.vid) openVideo(t.dataset.vid);
    });
    document.addEventListener('change', function (e) {
      if (e.target.id === 'wk-tag') { state.wtag = e.target.value; renderWorks(); }
      if (e.target.id === 'indCsVendor') { state.cv = e.target.value; renderCases(); }
    });
    document.getElementById('wk-q').addEventListener('input', function (e) { state.wq = e.target.value; renderWorks(); });
    document.getElementById('indCsQ').addEventListener('input', function (e) { state.cq = e.target.value; renderCases(); });
    window.addEventListener('hashchange', applyRoute);
  }

  /* ctx.title(text)：顶栏与浏览器标题由壳层统一写（三库同页，标题跟当前库＋当前页签走） */
  function init(ctx) {
    if (!S.cap('industry')) return;
    TITLE_FN = (ctx && ctx.title) || null;
    renderNote();
    TABS = S.panelTabs('#indRoot', {
      persist: 'industry',
      onChange: function (id) {
        TITLE = { overview: 'AI×工业软件', works: 'AI×工业软件 · 工作沉淀', cases: 'AI×工业软件 · 行业案例', salon: 'AI×工业软件 · 沙龙案例' }[id] || 'AI×工业软件';
        sayTitle();
      }
    });
    if (unconfigured()) { if (TABS) TABS.show('overview', true); return; }
    renderKpis();
    renderBar();
    renderOverview();
    renderWorkFilters();
    renderWorks();
    renderCaseFilters();
    renderCases();
    renderSalon();
    bind();
  }
  /* 切库前收干净本库的覆盖层（viaRoute=true：不动 hash，免得和壳层的库路由互踩） */
  function close() { closeVideo(true); closeModal(true); }

  /* 统一案例库（#/hub）复用接口：卡片渲染与详情弹层由本视图提供；open 固定 viaRoute=true（不写 hash，
   * 统一视图里开弹层不能把页面路由拽回 #/industry）。 */
  window.OW_IND_VIEW = {
    init: init, fresh: freshItems, retitle: sayTitle, applyRoute: applyRoute, close: close,
    hub: {
      caseCardHtml: caseCard, workCardHtml: workCard, videoCardHtml: salonCard,
      openCase: function (id) { openCase(id, true); },
      openWork: function (id) { openWork(id, true); },
      openVideo: function (id) { openVideo(id, true); }
    }
  };
})();
