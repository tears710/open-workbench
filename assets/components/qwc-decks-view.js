/* 千问办公 · 客户实践整册（cases.html → #/qwc → 「客户实践整册」页签）
 * 呈现形式取自内网 Slide / UI 资产库：封面缩略图 + 分享口径徽标 + 客户 / 行业 / 场景标签 + 册内页目录，
 * 每张卡与每一页都保留「看原册 / 看原页」外链（需内网 SSO）。
 * 数据 data/qwc-decks.js（window.__QWC_DECKS__）→ 模型 assets/models/qwc-decks-model.js；
 * 缩略图 data/qwc-shots/*.jpg（本机快照，gitignored）；演示模式不展示缩略图与外链。 */
(function () {
  'use strict';
  const S = window.SA;
  const M = window.OW_QWC_DECKS;
  const D = window.__QWC_DECKS__ || { status: 'unconfigured', decks: [], loose: [], stats: {} };
  const esc = S.esc;
  const state = { view: 'deck', q: '', ind: 'all', pr: 'all', scene: 'all' };
  let BOUND = false, MODAL = null, CUR = null;

  function isDemo() { return document.documentElement.classList.contains('demo'); }
  function ready() { return !!(M && M.ready(D) && S.cap('qwc')); }
  function st() { return D.stats || {}; }

  /* ---------------- 卡片 ---------------- */
  function prBadge(pr) {
    return '<span class="tag ' + M.prClass(pr) + '">' + esc(M.prLabel(pr)) + '</span>';
  }
  function shot(src, cls) {
    if (!src) return '';
    return '<img class="' + cls + '" src="' + esc(src) + '" alt="" loading="lazy" decoding="async" '
      + 'referrerpolicy="no-referrer" onerror="this.parentNode.classList.add(\'noimg\');this.remove()">';
  }
  function coverHtml(d) {
    const shots = (d.cover || []).slice(0, 3);
    const imgs = shots.map(function (s, i) {
      return '<span class="qdc-shot qdc-s' + i + '">' + shot(s, '') + '</span>';
    }).join('');
    return '<div class="qdc-cover' + (shots.length ? '' : ' noimg') + '" aria-hidden="true">'
      + (imgs || '<span class="qdc-ph">' + esc(String(d.pages)) + '<i>页</i></span>')
      + '<span class="qdc-badge">' + prBadge(d.pr) + '</span>'
      + '<span class="qdc-pg">' + d.pages + ' 页 · ' + esc(d.fmt) + '</span>'
      + '</div>';
  }
  function pageChips(d, max) {
    const n = Math.min(d.pages, max || 10);
    let h = '<div class="qdc-cht">';
    for (let i = 1; i <= n; i++) {
      h += '<button type="button" class="qdc-chip" data-dpage="' + esc(d.id) + '" data-n="' + i + '" '
        + 'title="' + esc('第 ' + i + ' 页') + '">' + i + '</button>';
    }
    if (d.pages > n) h += '<span class="qdc-more">+' + (d.pages - n) + '</span>';
    return h + '</div>';
  }
  function scenesHtml(d, max) {
    const s = M.tags(d, max || 4);
    return s.length ? '<div class="cs-tags">' + s.map(function (t) {
      return '<span class="qdc-tag">' + esc(t) + '</span>';
    }).join('') + '</div>' : '';
  }
  function deckCard(d) {
    const inds = (d.industry || []).filter(function (x) { return x !== '通用'; }).slice(0, 2);
    return '<article class="cs-card qdc-card" data-did="' + esc(d.id) + '" tabindex="0">'
      + coverHtml(d)
      + '<div class="qdc-top">'
      + (d.kind === 'solution' ? '<span class="tag tbd">方案 / 产品</span>' : '')
      + inds.map(function (x) { return '<span class="tag">' + esc(x) + '</span>'; }).join('')
      + (d.use || []).slice(0, 2).map(function (x) { return '<span class="tag">' + esc(x) + '</span>'; }).join('')
      + (d.dup ? '<span class="tag blue" title="同客户另有 ' + d.dup + ' 册不同版本">另一版</span>' : '')
      + (d.customer ? '<span class="qwc-cust">' + esc(d.customer) + '</span>' : '')
      + '</div>'
      + '<h4>' + esc(d.title) + '</h4>'
      + scenesHtml(d)
      + pageChips(d, 10)
      + '<div class="cs-meta"><span>' + esc(d.updatedAt || d.createdAt) + '</span>'
      + '<span>' + d.indexed + ' / ' + d.pages + ' 页已索引</span>'
      + (d.sizeMB ? '<span>' + d.sizeMB + ' MB</span>' : '') + '</div>'
      + '<div class="qdc-acts"><button type="button" class="rfbtn" data-dopen="' + esc(d.id) + '">册内页</button>'
      + '<a class="qdc-link" href="' + esc(S.safeUrl(d.raw)) + '" target="_blank" rel="noopener noreferrer">看原册 ↗</a></div>'
      + '</article>';
  }

  function pageCard(p) {
    const inds = (p.industry || []).filter(function (x) { return x !== '通用'; }).slice(0, 1);
    return '<article class="cs-card qdc-pcard" data-did="' + esc(p.deckId) + '" data-n="' + p.n + '" tabindex="0">'
      + '<div class="qdc-cover qdc-pcover' + (p.shot ? '' : ' noimg') + '">'
      + (p.shot ? shot(p.shot, '') : '<span class="qdc-ph">P' + p.n + '</span>')
      + '<span class="qdc-badge">' + prBadge(p.pr) + '</span>'
      + '<span class="qdc-pg">P' + p.n + ' · ' + esc(p.deckTitle) + '</span>'
      + '</div>'
      + '<div class="qdc-top">' + (p.loose ? '<span class="tag tbd">未成册</span>' : '')
      + inds.map(function (x) { return '<span class="tag">' + esc(x) + '</span>'; }).join('')
      + (p.customer ? '<span class="qwc-cust">' + esc(p.customer) + '</span>' : '') + '</div>'
      + '<h4>' + esc(p.t) + '</h4>'
      + scenesHtml({ scene: p.scene }, 3)
      + '<div class="cs-meta"><span>' + esc(p.up || '') + '</span><span>' + esc(p.deckTitle) + '</span></div>'
      + '<div class="qdc-acts"><button type="button" class="rfbtn" data-dopen="' + esc(p.deckId) + '" data-pn="' + p.n + '">册内页</button>'
      + (p.path ? '<a class="qdc-link" href="' + esc(S.safeUrl(M.pageLink(D, p))) + '" target="_blank" rel="noopener noreferrer">看原页 ↗</a>' : '')
      + '</div></article>';
  }

  /* ---------------- 筛选 / 渲染 ---------------- */
  function chipRow(f, label, pairs) {
    return '<span class="cs-fl">' + label + '</span>' + pairs.map(function (p) {
      return '<button type="button" class="chip' + (state[f] === p[0] ? ' active' : '') + '" data-df="' + f + '" data-dv="' + esc(p[0]) + '">'
        + esc(p[1]) + (p[2] != null ? '<span class="c">' + p[2] + '</span>' : '') + '</button>';
    }).join('');
  }
  function renderFilters() {
    const el = document.getElementById('dFilters');
    if (!el) return;
    const inds = M.industries(D), scs = M.scenes(D), prs = M.prOptions(D);
    el.innerHTML = chipRow('ind', '行业', [['all', '全部']].concat(inds.map(function (x) { return [x.v, x.v, x.n]; })))
      + chipRow('pr', '口径', [['all', '全部']].concat(prs.map(function (x) { return [x.v, x.label, x.n]; })))
      + (scs.length ? '<select class="chip" id="d-scene" aria-label="按场景筛选"><option value="all">全部场景</option>'
        + scs.slice(0, 40).map(function (x) {
          return '<option value="' + esc(x.v) + '"' + (state.scene === x.v ? ' selected' : '') + '>' + esc(x.v) + '（' + x.n + '）</option>';
        }).join('') + '</select>' : '')
      + '<span class="qdc-demo" hidden>演示模式：缩略图与外链不展示</span>';
  }
  function render() {
    if (!ready()) return;
    const grid = document.getElementById('dGrid');
    if (!grid) return;
    const seg = document.getElementById('dSeg');
    if (seg) {
      const ds = st().decks || 0, ps = st().slides || 0, lp = st().loosePages || 0;
      seg.querySelectorAll('[data-dview]').forEach(function (b) {
        b.classList.toggle('on', b.dataset.dview === state.view);
        const n = b.dataset.dview === 'deck' ? ds : ps;
        b.innerHTML = (b.dataset.dview === 'deck' ? '整册' : '单页') + '<span class="n">' + n + '</span>';
      });
      const lead = document.getElementById('dLoose');
      if (lead) lead.textContent = lp ? '另有 ' + (st().looseGroups || 0) + ' 组未成册散页 ' + lp + ' 页，并入「单页」视图' : '';
    }
    const f = state;
    if (state.view === 'deck') {
      const list = M.decks(D, f);
      grid.className = 'cs-grid qdc-grid';
      grid.innerHTML = list.length ? list.map(deckCard).join('')
        : '<div class="qdc-empty">没有符合条件的整册，换个行业 / 口径试试</div>';
      const tot = document.getElementById('dTotal');
      if (tot) tot.textContent = list.length + ' 册 / ' + list.reduce(function (a, d) { return a + d.indexed; }, 0) + ' 页';
    } else {
      const list = M.pages(D, f);
      grid.className = 'cs-grid qdc-grid qdc-pgrid';
      grid.innerHTML = list.length ? list.map(pageCard).join('')
        : '<div class="qdc-empty">没有符合条件的页面</div>';
      const tot = document.getElementById('dTotal');
      if (tot) tot.textContent = list.length + ' 页';
    }
    grid.querySelectorAll('img').forEach(function (im) {
      if (im.complete && im.naturalWidth === 0) im.parentNode.classList.add('noimg');
    });
  }

  /* ---------------- 册内页弹层 ---------------- */
  function ensureModal() {
    if (MODAL) return MODAL;
    MODAL = document.createElement('div');
    MODAL.className = 'qdc-modal';
    MODAL.hidden = true;
    MODAL.innerHTML = '<div class="qdc-dialog" role="dialog" aria-modal="true" aria-label="册内页">'
      + '<header class="qdc-dhead"><div class="qdc-dtitle"></div>'
      + '<div class="qdc-dmeta"></div>'
      + '<div class="qdc-dacts"><a class="qdc-link qdc-dlink" target="_blank" rel="noopener noreferrer">看原册 ↗</a>'
      + '<button type="button" class="rfbtn qdc-close" aria-label="关闭">✕</button></div></header>'
      + '<div class="qdc-dbody"></div></div>';
    document.body.appendChild(MODAL);
    MODAL.addEventListener('click', function (e) {
      if (e.target === MODAL || e.target.closest('.qdc-close')) closeModal();
    });
    return MODAL;
  }
  function openModal(id, pageNo) {
    if (!ready() || isDemo()) return;
    const d = M.deckById(D, id);
    if (!d) return;
    const box = ensureModal();
    CUR = d;
    box.querySelector('.qdc-dtitle').innerHTML = esc(d.title)
      + (d.customer && d.customer !== d.title ? ' <span class="qdc-dcust">' + esc(d.customer) + '</span>' : '');
    box.querySelector('.qdc-dmeta').innerHTML = prBadge(d.pr)
      + (d.industry || []).map(function (x) { return '<span class="tag">' + esc(x) + '</span>'; }).join('')
      + '<span class="tag">' + d.pages + ' 页 · ' + esc(d.fmt) + '</span>'
      + '<span class="tag">' + esc(d.updatedAt || '') + '</span>'
      + (d.download ? '<a class="qdc-dl" href="' + esc(S.safeUrl(d.download)) + '" target="_blank" rel="noopener noreferrer">下载原文件</a>' : '');
    const link = box.querySelector('.qdc-dlink');
    if (d.raw) { link.href = S.safeUrl(d.raw); link.hidden = false; } else link.hidden = true;
    box.querySelector('.qdc-dbody').innerHTML = (d.pagesList || []).map(function (p) {
      return '<div class="qdc-pitem" data-n="' + p.n + '">'
        + '<div class="qdc-pshot' + (p.shot ? '' : ' noimg') + '">' + (p.shot ? shot(p.shot, '') : '<span class="qdc-ph">P' + p.n + '</span>')
        + '<b>P' + p.n + '</b></div>'
        + '<div class="qdc-pinfo"><div class="qdc-ptitle">' + esc(p.t) + '</div>'
        + ((p.scene || []).length ? '<div class="cs-tags">' + p.scene.map(function (t) { return '<span class="qdc-tag">' + esc(t) + '</span>'; }).join('') + '</div>' : '')
        + '</div>'
        + (p.path ? '<a class="qdc-plink" href="' + esc(S.safeUrl(D.site + p.path)) + '" target="_blank" rel="noopener noreferrer">看原页 ↗</a>' : '')
        + '</div>';
    }).join('') || '<div class="qdc-empty">该册暂无可索引页面</div>';
    box.hidden = false;
    document.documentElement.classList.add('qdc-lock');
    const target = pageNo ? box.querySelector('.qdc-pitem[data-n="' + pageNo + '"]') : null;
    if (target) {
      target.classList.add('hit');
      setTimeout(function () { target.scrollIntoView({ block: 'center', behavior: 'auto' }); }, 30);
    }
  }
  function closeModal() {
    if (MODAL) MODAL.hidden = true;
    CUR = null;
    document.documentElement.classList.remove('qdc-lock');
  }

  /* ---------------- 事件 ---------------- */
  function bind() {
    if (BOUND) return;
    BOUND = true;
    document.addEventListener('click', function (e) {
      const seg = e.target.closest('#dSeg [data-dview]');
      if (seg) { state.view = seg.dataset.dview; render(); return; }
      const chip = e.target.closest('#dDecks [data-df]');
      if (chip) { state[chip.dataset.df] = chip.dataset.dv; renderFilters(); render(); return; }
      if (e.target.closest('a')) return;
      const pg = e.target.closest('[data-dpage]');
      if (pg) { openModal(pg.dataset.dpage, Number(pg.dataset.n) || 0); return; }
      const open = e.target.closest('[data-dopen]');
      if (open) { openModal(open.dataset.dopen, Number(open.dataset.pn) || 0); return; }
      const card = e.target.closest('.qdc-card[data-did], .qdc-pcard[data-did]');
      if (card) { openModal(card.dataset.did, Number(card.dataset.n) || 0); return; }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && MODAL && !MODAL.hidden) closeModal();
    });
    document.addEventListener('change', function (e) {
      if (e.target.id === 'd-scene') { state.scene = e.target.value; render(); }
    });
    document.addEventListener('input', function (e) {
      if (e.target.id === 'd-q') { state.q = e.target.value.trim(); render(); }
    });
    /* 键盘可开卡 */
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' || e.target.tagName !== 'ARTICLE') return;
      const card = e.target.closest('.qdc-card[data-did], .qdc-pcard[data-did]');
      if (card) openModal(card.dataset.did, Number(card.dataset.n) || 0);
    });
  }

  function init() {
    if (!ready()) return;
    bind();
    renderFilters();
    render();
    const demo = document.querySelector('#dDecks .qdc-demo');
    if (demo) demo.hidden = !isDemo();
  }

  function freshItem() {
    if (!ready()) return null;
    return {
      label: '整册 ' + (st().decks || 0) + ' 册 / ' + (st().slides || 0) + ' 页',
      fetchedAt: D.fetchedAt, warnMs: 30 * 86400000,
      hint: '客户实践完整 Slide：封面 / 册内页 / 分享口径，看原册需内网 SSO'
    };
  }

  function retitle() {}

  window.OW_QWC_DECKS_VIEW = {
    init: init, fresh: freshItem, retitle: retitle, close: closeModal, render: render,
    open: openModal, stats: st
  };
})();
