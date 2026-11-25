/* 千问办公 · 客户实践整册：纯函数模型（UMD，无依赖）
 * 数据来自 data/qwc-decks.js（window.__QWC_DECKS__，由 tools/fetch/qwc_decks_build.js 生成）。
 * 只做筛选 / 统计 / 口径文案，不碰 DOM；视图见 assets/components/qwc-decks-view.js。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OW_QWC_DECKS = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const PR_ORDER = ['yes', 'yes_auth', 'no', ''];
  const PR_LABEL = { yes: '可对外', yes_auth: '单独授权', no: '需先沟通', '': '口径未标注' };
  const PR_CLASS = { yes: 'green', yes_auth: 'blue', no: 'amber', '': 'tbd' };

  function empty() {
    return { status: 'unconfigured', fetchedAt: '', stats: null, decks: [], loose: [] };
  }
  function ready(D) { return !!(D && D.decks && D.decks.length); }

  function prLabel(pr) { return PR_LABEL[pr || ''] || PR_LABEL['']; }
  function prClass(pr) { return PR_CLASS[pr || ''] || PR_CLASS['']; }

  function stats(D) {
    if (!ready(D)) return { decks: 0, pages: 0, slides: 0, customers: 0, pr: {} };
    return D.stats;
  }

  function countBy(list, pick) {
    const m = {};
    list.forEach(function (x) {
      (pick(x) || []).forEach(function (v) { m[v] = (m[v] || 0) + 1; });
    });
    return Object.keys(m).map(function (v) { return { v: v, n: m[v] }; })
      .sort(function (a, b) { return b.n - a.n || a.v.localeCompare(b.v, 'zh'); });
  }
  function industries(D) { return ready(D) ? countBy(D.decks, function (d) { return d.industry; }) : []; }
  function scenes(D) { return ready(D) ? countBy(D.decks, function (d) { return d.scene; }) : []; }
  function prOptions(D) {
    if (!ready(D)) return [];
    const m = {};
    D.decks.forEach(function (d) { m[d.pr || ''] = (m[d.pr || ''] || 0) + 1; });
    return PR_ORDER.filter(function (p) { return m[p]; }).map(function (p) { return { v: p, n: m[p], label: prLabel(p) }; });
  }

  function text(x) { return String(x == null ? '' : x).toLowerCase(); }
  function hit(hay, q) { return !q || text(hay).indexOf(q) >= 0; }

  function matchDeck(d, f) {
    if (f.ind && f.ind !== 'all' && (d.industry || []).indexOf(f.ind) < 0) return false;
    if (f.pr && f.pr !== 'all' && (d.pr || '') !== f.pr) return false;
    if (f.scene && f.scene !== 'all' && (d.scene || []).indexOf(f.scene) < 0) return false;
    if (!f.q) return true;
    const q = text(f.q);
    if (hit(d.title, q) || hit(d.customer, q) || hit(d.sub, q)) return true;
    if ((d.industry || []).some(function (v) { return hit(v, q); })) return true;
    if ((d.scene || []).some(function (v) { return hit(v, q); })) return true;
    if ((d.use || []).some(function (v) { return hit(v, q); })) return true;
    return (d.pagesList || []).some(function (p) { return hit(p.t, q); });
  }

  function decks(D, f) {
    if (!ready(D)) return [];
    const o = f || {};
    return D.decks.filter(function (d) { return matchDeck(d, o); });
  }

  function deckById(D, id) {
    if (!ready(D)) return null;
    return D.decks.filter(function (d) { return d.id === id; })[0] || null;
  }

  /* 全部 380 页：册内页带上册信息，散页带上分组信息；单页视图与搜索共用 */
  function allPages(D) {
    if (!ready(D)) return [];
    const out = [];
    D.decks.forEach(function (d) {
      (d.pagesList || []).forEach(function (p) {
        out.push(flat(d, p));
      });
    });
    (D.loose || []).forEach(function (g) {
      g.pages.forEach(function (p) {
        out.push(flat({ id: g.id, title: g.title, customer: (g.customer || [])[0] || '', pr: g.pr, loose: true }, p));
      });
    });
    return out;
  }
  function flat(owner, p) {
    return {
      deckId: owner.id, deckTitle: owner.title, customer: owner.customer || '', loose: !!owner.loose,
      n: p.n, t: p.t, scene: p.scene, industry: p.industry, audience: p.audience, chain: p.chain,
      pr: p.pr || owner.pr || '', up: p.up, shot: p.shot, path: p.path, pv: p.pv
    };
  }

  function matchPage(p, f) {
    if (f.ind && f.ind !== 'all' && (p.industry || []).indexOf(f.ind) < 0) return false;
    if (f.pr && f.pr !== 'all' && (p.pr || '') !== f.pr) return false;
    if (f.scene && f.scene !== 'all' && (p.scene || []).indexOf(f.scene) < 0) return false;
    if (!f.q) return true;
    const q = text(f.q);
    return hit(p.t, q) || hit(p.deckTitle, q) || hit(p.customer, q)
      || (p.scene || []).some(function (v) { return hit(v, q); })
      || (p.industry || []).some(function (v) { return hit(v, q); });
  }
  function pages(D, f) {
    const o = f || {};
    return allPages(D).filter(function (p) { return matchPage(p, o); });
  }

  function pageLink(D, p) { return ready(D) && p && p.path ? D.site + p.path : ''; }
  function deckLink(D, d) { return ready(D) && d && d.raw ? d.raw : ''; }

  /* 卡片上最多显示的场景标签数与页码数 */
  function tags(d, max) {
    const out = [];
    (d.scene || []).forEach(function (s) { if (out.length < (max || 4)) out.push(s); });
    return out;
  }
  function upto(n) {
    const a = [];
    for (let i = 1; i <= n; i++) a.push(i);
    return a;
  }

  return {
    ready: ready, stats: stats, industries: industries, scenes: scenes, prOptions: prOptions,
    decks: decks, deckById: deckById, allPages: allPages, pages: pages,
    prLabel: prLabel, prClass: prClass, pageLink: pageLink, deckLink: deckLink,
    tags: tags, upto: upto
  };
});
