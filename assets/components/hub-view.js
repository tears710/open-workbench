/* 案例统一库视图（cases.html #/hub，默认落地）
 *
 * 由 assets/pages/cases.js 的切换壳调 init(ctx) 起，不自己 boot（一页只能 boot 一次）。
 * 只读 data/casehub.js（window.__CASEHUB__）：四库快照的归一化条目 = 分面字段（筛选/排序/统计）
 * ＋ ref 指回原快照。卡片渲染与详情交互复用各库视图的 hub 复用接口
 * （window.OW_QWC_VIEW.hub / OW_INTEL_VIEW.hub / OW_IND_VIEW.hub / window.OW_HUB_MINE），
 * 统一视图只做编排：一套筛选（来源 / 形态 / 口径 / 客户·主体 / 行业 ＋「筛选 ▾」低频轴）
 * ＋ 卡片 / 紧凑两种呈现。
 *
 * 深层约定：
 * - 条目同口径随库门控：库能力关闭（S.cap）或原条目解析不到的条目不进列表。
 * - 演示模式：intel C 级（demoHide）整条隐藏；卡片内护栏（POC 标记 / 素材不展示 / 视频不外放）
 *   由各库视图的卡片渲染自带，紧凑列表是本视图自己的渲染（只隐藏 demoHide）。
 * - 卡片点击统一走 #hbRoot 委托：先认素材控件（data-fs / data-ix-copy），再按条目 kind 派发
 *   详情（mine 抽屉 / intel 抽屉 / industry 弹层）；视频走 data-vid 派发。
 * - 详情 open 一律不写 hash（各适配器内部 viaRoute=true），否则 hashchange 会把整页拽回旧库面板。
 * - 元素 id 一律 hb* 前缀，与 cs* / ind* / qwc* / ix* 互斥。 */
(function () {
  'use strict';
  const S = window.SA, M = window.OW_CASEHUB;
  const C = window.__CASEHUB__ || { status: 'unconfigured', sources: {}, counts: {}, items: [] };
  const esc = S.esc;
  const isDemo = function () { return document.documentElement.classList.contains('demo'); };
  function day(s) { return M ? M.day(s) : String(s || '').slice(0, 10); }
  function fmtSize(n) {
    if (!n) return '—';
    if (n >= 1024 * 1024 * 1024) return (n / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
    return Math.max(1, Math.round(n / (1024 * 1024))) + ' MB';
  }
  function fmtDur(s) {
    s = Math.round(+s || 0);
    if (!s) return '';
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, '0');
    return h ? h + ':' + String(m).padStart(2, '0') + ':' + sec : m + ':' + sec;
  }

  /* 条目 → 能力键：库关闭时条目同口径隐藏（与子库「同口径不出该条目」一致） */
  const SRC_CAP = { mine: 'cases', qwc: 'qwc', intel: 'intel', industry: 'industry' };
  const SRC_ORDER = ['mine', 'qwc', 'intel', 'industry'];

  /* ref.from → 原快照取数：页面已加载四份快照，统一条目只带指针 */
  const RAW = {};
  (function collectRaw() {
    const cs = window.__CASES__ || {}, q = window.__QWC__ || {}, ix = window.__CASE_INDEX__ || {}, ind = window.__INDUSTRY__ || {};
    const pools = {
      cases: cs.cases || [], vids: ((cs.videos || {}).items) || [],
      qsc: q.scenes || [], qpr: q.practices || [], ix: ix.items || [],
      indc: ind.cases || [], indw: ind.works || [], indv: ((ind.salon || {}).videos) || []
    };
    Object.keys(pools).forEach(function (k) {
      pools[k].forEach(function (x) { if (x && x.id && !RAW[k + ':' + x.id]) RAW[k + ':' + x.id] = x; });
    });
  })();
  function rawOf(it) { return it && it.ref ? RAW[it.ref.from + ':' + it.ref.id] || null : null; }

  /* 可用条目：解析得到原对象 ＋ 来源库能力开着 */
  const ALL = (C.items || []).filter(function (it) { return rawOf(it) && (!S.cap || S.cap(SRC_CAP[it.src])); });
  ALL.forEach(function (it) { it._cust = it.cust || it.subject; });

  function adapters() {
    return {
      qwc: ((window.OW_QWC_VIEW || {}).hub) || null,
      intel: ((window.OW_INTEL_VIEW || {}).hub) || null,
      industry: ((window.OW_IND_VIEW || {}).hub) || null,
      mine: window.OW_HUB_MINE || null
    };
  }
  /* ref.from + 原 id → 条目（视频 / 案例的 data-vid / data-case 派发用） */
  const REF = {};
  ALL.forEach(function (it) { if (it.ref) REF[it.ref.from + ':' + it.ref.id] = it; });

  const state = {
    src: 'all', kind: 'all', pub: 'all', cust: 'all', ind: 'all', q: '', sort: 'updated',
    tag: 'all', scene: 'all', product: 'all', domain: 'all', vendor: 'all', type: 'all',
    adv: false, view: 'card'
  };
  let TITLE_FN = null, TITLE = '案例统一库';
  function sayTitle() { if (TITLE_FN) TITLE_FN(TITLE); }

  function pool() {
    return ALL.filter(function (it) { return !isDemo() || !it.demoHide; });
  }

  /* ---------------- 指标 / 状态 ---------------- */
  function unconfigured() { return C.status === 'unconfigured' || !ALL.length; }
  function renderNote() {
    const el = document.getElementById('hbNote');
    if (!unconfigured()) { el.innerHTML = ''; return; }
    const miss = SRC_ORDER.filter(function (s) { return !(C.sources || {})[s] || (C.sources || {})[s].status === 'missing'; });
    el.innerHTML = '<div class="card pad ld-setup"><b>统一库还没有数据</b>'
      + '<ol><li>统一库是四库快照的归一化产物：先让至少一个来源库出数据（<a href="datasource.html">数据源页</a>更新「案例库 / 千问办公 / AI×工业软件」，内部索引跑 <code>npm run case-index</code>）</li>'
      + '<li>然后运行 <code>npm run casehub</code>（或任一次 <code>npm run refresh</code> 末步自动重建）</li></ol>'
      + (miss.length ? '<p class="dim" style="margin-top:8px">缺失的源快照：' + esc(miss.join(' · ')) + '</p>' : '')
      + '</div>';
  }
  function renderKpis() {
    const el = document.getElementById('hbKpis');
    if (!el) return;
    const demo = isDemo();
    const list = pool();
    const stat = function (n, l, tip) {
      return '<span class="cs-stat"' + (tip ? ' title="' + esc(tip) + '"' : '') + '><b>' + n + '</b>' + l + '</span>';
    };
    const shareable = list.filter(function (it) { return it.publicity === 'shareable'; }).length;
    const recent = list.filter(function (it) {
      if (!it.date) return false;
      const t = new Date(it.date).getTime();
      return isFinite(t) && (Date.now() - t) <= 30 * 86400000;
    }).length;
    const custs = {}; list.forEach(function (it) { if (it._cust) custs[it._cust] = 1; });
    const inds = {}; list.forEach(function (it) { if (it.industry) inds[it.industry] = 1; });
    el.innerHTML = stat(list.length, '案例总数', '四库去重后的归一条目；来源构成见「来源」筛选')
      + stat(shareable, '对外可讲', '有对外渠道或官方标注可复用；POC 类复制前二次确认')
      + stat(recent, '近 30 天更新', '按条目日期；无日期的条目不计入')
      + stat(Object.keys(custs).length, '客户 · 主体', '发布案例、千问办公实践与内部索引的主体去重')
      + stat(Object.keys(inds).length, '覆盖行业', '千问办公与内部索引的行业去重')
      + (demo ? '<span class="hint dim" style="align-self:center">演示模式：仅内部条目已隐藏</span>' : '');
  }

  /* ---------------- 筛选条 ---------------- */
  function chips(f, label, pairs) {
    return '<span class="cs-fgrp"><span class="cs-fl">' + label + '</span>' + pairs.map(function (p) {
      return '<button type="button" class="chip' + (state[f] === p[0] ? ' active' : '') + '" data-hf="' + f + '" data-hv="' + esc(p[0]) + '">' + esc(p[1]) + (p[2] != null ? '<span class="c">' + p[2] + '</span>' : '') + '</button>';
    }).join('') + '</span>';
  }
  function select(id, f, label, list) {
    if (!list.length) return '';
    const cur = state[f];
    return '<select class="chip" id="' + id + '" aria-label="' + esc(label) + '"><option value="all">' + esc(label) + '（全部）</option>'
      + list.map(function (x) {
        const v = x.v != null ? x.v : x.t;
        return '<option value="' + esc(v) + '"' + (cur === v ? ' selected' : '') + '>' + esc(x.t) + '（' + x.n + '）</option>';
      }).join('') + '</select>';
  }
  function domainLabel(id) {
    const IM = window.OW_INDUSTRY;
    return IM && IM.domainOf ? (IM.domainOf(id) || {}).t || id : id;
  }
  function cnt(f, v) { return pool().filter(function (it) { return f === 'src' ? it.src === v : f === 'kind' ? it.kind === v : f === 'pub' ? it.publicity === v : f === 'type' ? it.type === v : false; }).length; }
  function renderFilters() {
    const el = document.getElementById('hbFilters');
    if (!el) return;
    const demo = isDemo();
    if (demo && state.pub === 'internal') state.pub = 'all'; /* 演示模式无「仅内部」条目，复位避免空列表 */
    const list = pool();
    const srcPairs = [['all', '全部', list.length]].concat(SRC_ORDER.filter(function (s) { return cnt('src', s); })
      .map(function (s) { return [s, (M.SOURCES[s] || {}).t || s, cnt('src', s)]; }));
    const kindPairs = [['all', '全部', list.length]].concat(Object.keys(M.KINDS).filter(function (k) { return cnt('kind', k); })
      .map(function (k) { return [k, (M.KINDS[k] || {}).t || k, cnt('kind', k)]; }));
    const pubPairs = [['all', '全部', list.length]].concat(['shareable', 'confirm', 'internal'].filter(function (p) {
      return !demo || p !== 'internal';
    }).map(function (p) { return [p, (M.PUBLICITY[p] || {}).t || p, cnt('pub', p)]; }));
    el.innerHTML = chips('pub', '口径', pubPairs) + chips('kind', '形态', kindPairs) + chips('src', '来源', srcPairs)
      + '<span class="cs-fgrp">' + select('hb-cust', 'cust', '客户 · 主体', M.facet(list, '_cust')) + select('hb-ind', 'ind', '行业', M.facet(list, 'industry')) + '</span>'
      + '<span class="cs-fgrp"><select class="chip" id="hb-sort" aria-label="排序"><option value="updated"' + (state.sort === 'updated' ? ' selected' : '') + '>按更新时间</option><option value="title"' + (state.sort === 'title' ? ' selected' : '') + '>按标题</option></select></span>';
    renderAdv();
  }
  function advCount() {
    return ['tag', 'scene', 'product', 'domain', 'vendor', 'type'].filter(function (f) { return state[f] !== 'all'; }).length;
  }
  function renderAdv() {
    const el = document.getElementById('hbAdv'), tg = document.getElementById('hbAdvTg');
    if (!el || !tg) return;
    const list = pool();
    el.classList.toggle('on', state.adv);
    el.innerHTML = '<span class="cs-fgrp">' + select('hb-tag', 'tag', '标签', M.facet(list, 'tags'))
      + select('hb-scene', 'scene', '场景', M.facet(list, 'scenes'))
      + select('hb-product', 'product', '产品', M.facet(list, 'products'))
      + select('hb-domain', 'domain', '工业方向', M.facet(list, 'domain').map(function (x) { return { t: domainLabel(x.t), v: x.t, n: x.n }; }))
      + select('hb-vendor', 'vendor', '厂商', M.facet(list, 'vendor'))
      + select('hb-type', 'type', '类型', M.facet(list.filter(function (it) { return it.src === 'mine' && it.type; }), 'type')) + '</span>';
    const n = advCount();
    tg.setAttribute('aria-expanded', state.adv ? 'true' : 'false');
    tg.textContent = state.adv ? '收起 ▴' : (n ? '筛选 ' + n + ' ▾' : '筛选 ▾');
    tg.classList.toggle('active', !!n);
  }

  /* ---------------- 列表 ---------------- */
  function current() {
    const base = M.query(pool(), {
      q: state.q, src: state.src, kind: state.kind, pub: state.pub,
      cust: state.cust, industry: state.ind, sort: state.sort
    });
    return base.filter(function (it) {
      if (state.tag !== 'all' && (it.tags || []).indexOf(state.tag) < 0) return false;
      if (state.scene !== 'all' && (it.scenes || []).indexOf(state.scene) < 0) return false;
      if (state.product !== 'all' && (it.products || []).indexOf(state.product) < 0) return false;
      if (state.domain !== 'all' && it.domain !== state.domain) return false;
      if (state.vendor !== 'all' && it.vendor !== state.vendor) return false;
      if (state.type !== 'all' && it.type !== state.type) return false;
      return true;
    });
  }

  /* mine 视频：与壳层 vidCard 同一标记（facade / 播放按钮都带 data-vid，演示模式封面照常、点开不取流） */
  function mineVideoCard(v) {
    const dur = fmtDur(v.dur);
    return '<article class="vid-card">'
      + '<div class="vid-facade" data-vid="' + esc(v.id) + '" role="button" tabindex="0" aria-label="播放 ' + esc(v.title) + '">'
      + (v.cover ? '<img class="vid-poster" src="' + esc(S.safeUrl(v.cover)) + '" alt="" loading="lazy" decoding="async">' : '')
      + '<span class="vid-grp">' + esc(v.group || '') + '</span>'
      + '<span class="vid-play"><svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg></span>'
      + (dur ? '<span class="vid-dur">' + esc(dur) + '</span>' : '')
      + '</div>'
      + '<h4 title="' + esc(v.title) + '">' + esc(v.title) + '</h4>'
      + '<div class="cs-meta"><span class="dim">' + esc(fmtSize(v.size)) + '</span><span>' + esc(day(v.mtime)) + '</span>'
      + (v.oss ? '<span class="tag green">对外</span>' : '<span class="tag">仅本地</span>') + '</div>'
      + '<div class="cs-act">'
      + '<button type="button" class="rfbtn" data-vid="' + esc(v.id) + '">播放</button>'
      + (v.oss ? '<a class="rfbtn" href="' + esc(S.safeUrl(v.oss.open)) + '" target="_blank" rel="noopener">OSS ↗</a>'
        + '<button type="button" class="rfbtn" data-vcopy="' + esc(v.id) + '">复制链接</button>' : '')
      + '</div></article>';
  }

  function cardHtml(e) {
    const raw = rawOf(e), ad = adapters();
    if (!raw) return '';
    if (e.src === 'mine') return e.kind === 'video' ? mineVideoCard(raw) : S.atom.caseCard(raw);
    if (e.src === 'qwc' && ad.qwc) return e.kind === 'demo' ? ad.qwc.sceneCardHtml(raw) : ad.qwc.practiceCardHtml(raw);
    if (e.src === 'intel' && ad.intel) return ad.intel.cardHtml(raw);
    if (e.src === 'industry' && ad.industry) {
      return e.kind === 'video' ? ad.industry.videoCardHtml(raw)
        : e.kind === 'work' ? ad.industry.workCardHtml(raw) : ad.industry.caseCardHtml(raw);
    }
    return '';
  }

  /* 紧凑列表：一行一条（口径 / 形态 / 来源 / 标题 / 客户·主体 / 行业 / 日期），方便扫全库 */
  function compactRow(e) {
    const P = M.PUBLICITY[e.publicity] || {}, K = M.KINDS[e.kind] || {}, SR = M.SOURCES[e.src] || {};
    const cust = e._cust ? '<span class="hb-c">' + esc(e._cust) + '</span>' : '';
    return '<div class="hb-row" data-hb-open="' + esc(e.id) + '" role="button" tabindex="0" aria-label="' + esc(e.title) + '">'
      + '<span class="tag ' + esc(P.tone || '') + '">' + esc(P.t || '—') + '</span>'
      + '<span class="tag">' + esc(K.t || '—') + '</span>'
      + '<span class="hb-src">' + esc(SR.t || e.src) + '</span>'
      + '<b class="hb-t" title="' + esc(e.title) + '">' + esc(e.title) + '</b>'
      + cust
      + (e.industry ? '<span class="hb-i">' + esc(e.industry) + '</span>' : '')
      + '<span class="hb-d">' + esc(day(e.date) || '—') + '</span>'
      + '</div>';
  }

  function renderGrid() {
    const el = document.getElementById('hbGrid'), total = document.getElementById('hbTotal');
    if (!el) return;
    const list = current();
    if (total) total.textContent = list.length + ' / ' + pool().length + ' 条 · 数据随四库刷新自动重建';
    el.className = state.view === 'card' ? 'cs-grid' : 'hb-list';
    if (!list.length) {
      el.innerHTML = '<div class="note" style="margin:6px 0 0">没有匹配的案例。清空筛选或换个关键词（标题 / 客户 / 行业 / 场景 / 标签均可搜）。</div>';
      return;
    }
    el.innerHTML = list.map(state.view === 'card' ? cardHtml : compactRow).join('');
    if (state.view === 'card') {
      const ad = adapters();
      if (ad.qwc && ad.qwc.hydrate) ad.qwc.hydrate('#hbGrid'); /* 素材封面 + 卡面视频进视口挂流 */
      if (ad.intel && ad.intel.hydrate) ad.intel.hydrate('#hbGrid'); /* 内部案例的本机封面 */
    }
  }

  /* ---------------- 详情派发 ---------------- */
  /* 各库 open 内部会按自己面板的页签写一次顶栏标题（TABS.set → onChange）：统一视图派发后恢复自己的标题 */
  function openEntry(e) {
    const ad = adapters(), raw = rawOf(e);
    if (!e || !raw) return;
    if (e.src === 'mine' && ad.mine) ad.mine.openCase(raw.id);
    else if (e.src === 'intel' && ad.intel) ad.intel.open(raw.id);
    else if (e.src === 'industry' && ad.industry) {
      if (e.kind === 'work') ad.industry.openWork(raw.id); else ad.industry.openCase(raw.id);
    }
    sayTitle();
  }
  function openVideoEntry(e) {
    const ad = adapters(), raw = rawOf(e);
    if (!e || !raw) return;
    if (e.src === 'mine' && ad.mine) ad.mine.openVideo(raw.id);
    if (e.src === 'industry' && ad.industry) ad.industry.openVideo(raw.id);
    sayTitle();
  }
  /* 统一视图里的千问办公全屏放映：放映列表 = 当前筛选出的可复现 Demo（不是千问办公面板自己的筛选） */
  function hubShow(id) {
    const ad = adapters();
    if (!ad.qwc || !ad.qwc.openShow || isDemo()) return;
    const list = current().filter(function (e) { return e.kind === 'demo'; }).map(rawOf).filter(Boolean);
    let at = 0;
    for (let i = 0; i < list.length; i++) if (list[i] && list[i].id === id) { at = i; break; }
    ad.qwc.openShow(list, at);
  }
  function intelCopy(btn) {
    const e = REF['ix:' + String(btn.getAttribute('data-ix-copy') || '')];
    const raw = rawOf(e);
    const IM = window.OW_CASE_INDEX;
    if (!raw || !IM || !S.copyText) return;
    S.copyText(IM.quote(raw, { demo: isDemo() })).then(function (ok) {
      const old = btn.textContent;
      btn.textContent = ok ? '已复制' : '复制失败';
      setTimeout(function () { btn.textContent = old; }, 1600);
    });
  }

  /* ---------------- 交互 ---------------- */
  function onChip(f, v) {
    state[f] = v;
    if (f === 'src' || f === 'kind' || f === 'pub' || f === 'cust' || f === 'ind') { renderFilters(); renderGrid(); return; }
    renderAdv(); renderGrid();
  }
  function bind() {
    document.addEventListener('click', function (e) {
      /* 素材控件先行（都在 #hbRoot 内；千问办公的翻面 / 素材 / 复制由其全局委托处理） */
      const fsb = e.target.closest('#hbRoot [data-fs]');
      if (fsb) { hubShow(fsb.dataset.fs); return; }
      const ixcp = e.target.closest('#hbRoot [data-ix-copy]');
      if (ixcp) { e.stopPropagation(); intelCopy(ixcp); return; }
      /* 复制类按钮归壳层全局（data-copy / data-vcopy），不在这里开详情 */
      if (e.target.closest('[data-copy],[data-vcopy]')) return;
      /* 视频卡片：facade / 播放按钮都带 data-vid（mine 视频 + 沙龙视频共用） */
      const dv = e.target.closest('#hbRoot [data-vid]');
      if (dv) {
        const en = REF['vids:' + dv.dataset.vid] || REF['indv:' + dv.dataset.vid];
        if (en) openVideoEntry(en);
        return;
      }
      /* 各库卡片的原生标记（mine 案例 / 行业案例 / 工作沉淀 / 内部索引）——按 ref 派发到对应详情 */
      const dcm = e.target.closest('#hbRoot [data-case]');
      if (dcm) {
        const en = REF['cases:' + dcm.dataset.case] || REF['indc:' + dcm.dataset.case];
        if (en) openEntry(en);
        return;
      }
      const dwk = e.target.closest('#hbRoot [data-work]');
      if (dwk) {
        const en = REF['indw:' + dwk.dataset.work];
        if (en) openEntry(en);
        return;
      }
      const dix = e.target.closest('#hbRoot [data-ix-open]');
      if (dix) {
        const en = REF['ix:' + dix.dataset.ixOpen];
        if (en) openEntry(en);
        return;
      }
      /* 紧凑列表行 */
      const row = e.target.closest('#hbRoot [data-hb-open]');
      if (row) {
        let hit = null;
        for (let i = 0; i < ALL.length; i++) if (ALL[i].id === row.dataset.hbOpen) { hit = ALL[i]; break; }
        if (hit) (hit.kind === 'video' ? openVideoEntry : openEntry)(hit);
        return;
      }
      /* 筛选 chip */
      const chip = e.target.closest('#hbRoot [data-hf]');
      if (chip) { onChip(chip.dataset.hf, chip.dataset.hv); return; }
      if (e.target.closest('#hbAdvTg')) { state.adv = !state.adv; renderAdv(); return; }
      if (e.target.id === 'hbView') {
        state.view = state.view === 'card' ? 'compact' : 'card';
        e.target.setAttribute('aria-pressed', state.view === 'compact' ? 'true' : 'false');
        e.target.textContent = state.view === 'card' ? '☰ 紧凑' : '▦ 卡片';
        renderGrid();
      }
    });
    /* 筛选 select：每次重渲都会换节点，change 委托在 document 上 */
    document.addEventListener('change', function (e) {
      const map = { 'hb-cust': 'cust', 'hb-ind': 'ind', 'hb-tag': 'tag', 'hb-scene': 'scene', 'hb-product': 'product', 'hb-domain': 'domain', 'hb-vendor': 'vendor', 'hb-type': 'type', 'hb-sort': 'sort' };
      const f = map[e.target.id];
      if (f) { state[f] = e.target.value; renderFilters(); renderGrid(); }
    });
    document.getElementById('hb-q').addEventListener('input', function (e) { state.q = e.target.value; renderGrid(); });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const t = e.target.closest && e.target.closest('#hbRoot [data-hb-open],#hbRoot [data-case],#hbRoot [data-ix-open],#hbRoot [data-work],#hbRoot .vid-facade[data-vid]');
      if (!t || (e.target.closest && e.target.closest('a,button'))) return;
      e.preventDefault();
      let en = null;
      if (t.dataset.hbOpen) en = ALL.filter(function (x) { return x.id === t.dataset.hbOpen; })[0];
      else if (t.dataset.vid) en = REF['vids:' + t.dataset.vid] || REF['indv:' + t.dataset.vid];
      else if (t.dataset.case) en = REF['cases:' + t.dataset.case] || REF['indc:' + t.dataset.case];
      else if (t.dataset.work) en = REF['indw:' + t.dataset.work];
      else if (t.dataset.ixOpen) en = REF['ix:' + t.dataset.ixOpen];
      if (en) (en.kind === 'video' ? openVideoEntry : openEntry)(en);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      /* 统一视图里打开的详情抽屉 / 弹层 / 放映层一并收掉（各视图的 Esc 也各自处理，重复调用安全） */
      const ad = adapters();
      if (ad.mine) { ad.mine.closeCase(); ad.mine.closeVideo(); }
      if (window.OW_QWC_VIEW && window.OW_QWC_VIEW.close) window.OW_QWC_VIEW.close();
      if (ad.intel && ad.intel.close) ad.intel.close();
      if (ad.industry && window.OW_IND_VIEW.close) window.OW_IND_VIEW.close();
    });
    /* 演示模式随时切换（按钮 / Shift+D）：按新口径重渲染（C 级隐藏、口径轴复位） */
    if (window.MutationObserver) {
      new MutationObserver(function () { renderKpis(); renderFilters(); renderGrid(); })
        .observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    }
  }

  /* ---------------- 生命周期（壳层契约） ---------------- */
  function init(ctx) {
    TITLE_FN = (ctx && ctx.title) || null;
    renderNote();
    if (unconfigured()) return;
    renderKpis();
    renderFilters();
    renderGrid();
    bind();
    sayTitle();
  }
  function retitle() { sayTitle(); }
  function close() {
    const ad = adapters();
    if (ad.qwc && ad.qwc.pause) ad.qwc.pause('#hbGrid'); /* 卡面视频先停（与千问办公面板同一套） */
    if (ad.mine) { ad.mine.closeCase(); ad.mine.closeVideo(); }
    if (window.OW_QWC_VIEW && window.OW_QWC_VIEW.close) window.OW_QWC_VIEW.close();
    if (ad.intel && ad.intel.close) ad.intel.close();
    if (window.OW_IND_VIEW && window.OW_IND_VIEW.close) window.OW_IND_VIEW.close();
  }
  function resume() {
    const ad = adapters();
    if (ad.qwc && ad.qwc.hydrate) ad.qwc.hydrate('#hbGrid'); /* 面板转可见：卡面视频 IO 不一定重放，主动补挂 */
    if (ad.intel && ad.intel.hydrate) ad.intel.hydrate('#hbGrid');
    renderKpis(); renderFilters(); renderGrid();
  }

  window.OW_HUB_VIEW = { init: init, retitle: retitle, close: close, resume: resume };
})();
