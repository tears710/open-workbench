/* Open Workbench · 千问办公案例库（cases.html 的千问办公库面板与 tools/fetch/qwc_fetch.js 共用；UMD，浏览器挂 window.OW_QWC）
 * 快照契约 window.__QWC__ = {
 *   fetchedAt, status, note,
 *   source{root,xlsx,assets},
 *   stats{practices,scenes,customers,files,linked,missing},
 *   customers[]{name,industry,practices,scenes},
 *   practices[]{id,customer,title,pr,industry,owner,date,article,origin?,
 *               scenes[], assets{transcript[],html[],deck1[],deckEdit[],deck2[],slide1[],slide2[],cards[],pdf[],deck[],page[]}},
 *   scenes[]{id,customer,scene,tags[],industry,roles[],prompt,tryUrl,hasPractice,
 *            assets{gif[],html[],video[]}}
 * }
 * 素材项统一 {token,name,ext,size,page?}：token 走桥 /artifact/<token>，快照里不含本机路径；
 * page 仅 PDF 用，预览时按 #page 定位。origin='local' 表示 Excel 之外的本机补充案例。 */
(function (root, factory) {
  const model = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = model;
  else root.OW_QWC = model;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const SCENE_ASSETS = { html: '还原产物', gif: '效果 GIF', video: '操作视频' };
  const PRACTICE_ASSETS = {
    html: 'AI 实践页', transcript: '三分钟逐字稿', deck1: '风格 1 PPT', deck2: '风格 2 PPT',
    deckEdit: '可编辑 PPT', slide1: '风格 1 页', slide2: '风格 2 页', cards: '外发案例卡',
    pdf: '案例合集 PDF', deck: '案例材料 PPT', page: '案例页'
  };
  const TRY_BASE = 'https://qwenwork.cn/app/?q=';

  function textOf(x) {
    return [x.customer, x.scene, x.title, x.industry, x.owner, x.prompt,
      (x.tags || []).join(' '), (x.roles || []), (x.scenes || []).join(' ')].join(' ').toLowerCase();
  }
  function matchQ(x, q) {
    if (!q) return true;
    const hay = textOf(x);
    return q.split(/\s+/).filter(Boolean).every(function (w) { return hay.indexOf(w) >= 0; });
  }
  /* 计数排序，用于筛选条：出现多的排前面，同频按名称 */
  function tally(list, key) {
    const m = new Map();
    (list || []).forEach(function (x) {
      const arr = key === 'tags' || key === 'roles' ? (x[key] || []) : [x[key]];
      arr.filter(Boolean).forEach(function (v) { m.set(v, (m.get(v) || 0) + 1); });
    });
    return Array.from(m.entries()).map(function (e) { return { k: e[0], n: e[1] }; })
      .sort(function (a, b) { return b.n - a.n || a.k.localeCompare(b.k, 'zh'); });
  }
  function industries(list) { return tally(list, 'industry'); }

  function queryScenes(scenes, opts) {
    const o = opts || {};
    return (scenes || []).filter(function (s) {
      if (o.industry && o.industry !== 'all' && s.industry !== o.industry) return false;
      if (o.tag && o.tag !== 'all' && (s.tags || []).indexOf(o.tag) < 0) return false;
      if (o.demoOnly && !(s.assets && s.assets.html && s.assets.html.length)) return false;
      return matchQ(s, String(o.q || '').trim().toLowerCase());
    });
  }
  function queryPractices(practices, opts) {
    const o = opts || {};
    return (practices || []).filter(function (p) {
      if (o.industry && o.industry !== 'all' && p.industry !== o.industry) return false;
      if (o.pr === 'yes' && !/^是/.test(String(p.pr || ''))) return false;
      if (o.pr === 'no' && /^是/.test(String(p.pr || ''))) return false;
      if (o.shareable && !/^是/.test(String(p.pr || ''))) return false;
      return matchQ(p, String(o.q || '').trim().toLowerCase());
    });
  }
  /* 「制作同款」：表格里给的就是整条链接（含原文提示词），缺失时按提示词重建 */
  function tryUrl(scene) {
    if (scene && /^https?:\/\//.test(scene.tryUrl || '')) return scene.tryUrl;
    const q = String((scene && scene.prompt) || '').trim();
    return q ? TRY_BASE + encodeURIComponent(q) : '';
  }
  function stats(snap) {
    const s = (snap && snap.stats) || {};
    return {
      practices: s.practices || ((snap && snap.practices) || []).length,
      scenes: s.scenes || ((snap && snap.scenes) || []).length,
      customers: s.customers || ((snap && snap.customers) || []).length,
      linked: s.linked || 0,
      missing: s.missing || 0
    };
  }
  function assetCount(assets) {
    return Object.keys(assets || {}).reduce(function (n, k) { return n + ((assets[k] || []).length); }, 0);
  }

  return {
    SCENE_ASSETS: SCENE_ASSETS, PRACTICE_ASSETS: PRACTICE_ASSETS, TRY_BASE: TRY_BASE,
    industries: industries, tally: tally, queryScenes: queryScenes, queryPractices: queryPractices,
    tryUrl: tryUrl, stats: stats, assetCount: assetCount, matchQ: matchQ
  };
});
