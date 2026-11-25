/* Open Workbench · AI×工业软件（cases.html 的 AI×工业软件库面板与 tools/fetch/industry_fetch.js 共用；UMD，浏览器挂 window.OW_INDUSTRY）
 * 快照契约 window.__INDUSTRY__ = {
 *   fetchedAt, status, note, domains[], profile{name,pos,kernel,customers,lines[],ai[],entry[]},
 *   works[]{id,title,summary,domain,kind,date,tags[],session{cwd,turns},artifacts[],auto},
 *   cases[]{id,title,domain,vendor,customer,what,metrics[],year,tags[],links[]{label,url},note},
 *   salon{title,event,date,summary,steps[],guardrail,videos[]{file,title,desc,steps[]}},
 *   videos{status,note,count,at,items[]},
 *   discover{status,note,scanned,matched,roots[]}
 * } */
(function (root, factory) {
  const model = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = model;
  else root.OW_INDUSTRY = model;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const DOMAINS = [
    { id: 'cad', t: 'CAD / 设计', d: '参数化建模 · 云原生 CAD · 生成式设计' },
    { id: 'cae', t: 'CAE / 仿真', d: '代理模型 · 拓扑优化 · 物理仿真' },
    { id: 'plm', t: 'PLM / 数据', d: '产品数据 · 数字孪生 · 零部件复用' },
    { id: 'mom', t: 'MOM / 制造', d: 'MES · 工艺 · 车间执行与运营' },
    { id: 'eda', t: 'EDA / 芯片', d: '芯片设计 · 布局布线 · 设计空间搜索' },
    { id: 'gis', t: 'GIS / 空间', d: '遥感解译 · 空间分析 · 智能体' },
    { id: 'quality', t: '工业质检', d: '视觉检测 · 缺陷生成 · 小样本学习' },
    { id: 'kernel', t: '内核与工具链', d: '几何内核 · 约束求解 · Agent 接入' }
  ];
  const DOMAIN = {};
  DOMAINS.forEach(function (d) { DOMAIN[d.id] = d; });

  const KINDS = ['调研', '方案', 'POC', '分享', '客户', '培训', '其他'];

  function domainOf(id) { return DOMAIN[id] || { id: id || 'kernel', t: id || '其他', d: '' }; }
  function domainIds() { return DOMAINS.map(function (d) { return d.id; }); }

  function textOf(x) {
    return [x.title, x.summary, x.what, x.vendor, x.customer, x.note, x.domain, (x.tags || []).join(' '), (x.metrics || []).join(' ')]
      .join(' ').toLowerCase();
  }
  function matchQ(x, q) {
    if (!q) return true;
    const hay = textOf(x);
    return q.split(/\s+/).filter(Boolean).every(function (w) { return hay.indexOf(w) >= 0; });
  }

  /* opts: {q, domain, kind, tag, auto:'all'|'curated'|'auto'} */
  function queryWorks(works, opts) {
    const o = opts || {};
    return (works || []).filter(function (w) {
      if (o.domain && o.domain !== 'all' && w.domain !== o.domain) return false;
      if (o.kind && o.kind !== 'all' && w.kind !== o.kind) return false;
      if (o.tag && (w.tags || []).indexOf(o.tag) < 0) return false;
      if (o.auto === 'curated' && w.auto) return false;
      if (o.auto === 'auto' && !w.auto) return false;
      return matchQ(w, String(o.q || '').trim().toLowerCase());
    }).sort(function (a, b) { return String(b.date || '').localeCompare(String(a.date || '')); });
  }

  function queryCases(cases, opts) {
    const o = opts || {};
    return (cases || []).filter(function (c) {
      if (o.domain && o.domain !== 'all' && c.domain !== o.domain) return false;
      if (o.year && o.year !== 'all' && String(c.year) !== String(o.year)) return false;
      if (o.vendor && o.vendor !== 'all' && c.vendor !== o.vendor) return false;
      return matchQ(c, String(o.q || '').trim().toLowerCase());
    }).sort(function (a, b) { return String(b.year || '').localeCompare(String(a.year || '')) || String(a.title).localeCompare(String(b.title), 'zh'); });
  }

  function countBy(arr, keys) {
    const m = {};
    (arr || []).forEach(function (x) {
      [].concat(keys(x)).filter(Boolean).forEach(function (k) { m[k] = (m[k] || 0) + 1; });
    });
    return m;
  }
  function stats(snap) {
    const s = snap || {}, works = s.works || [], cases = s.cases || [], items = (s.videos || {}).items || [];
    return {
      works: works.length,
      curated: works.filter(function (w) { return !w.auto; }).length,
      auto: works.filter(function (w) { return w.auto; }).length,
      cases: cases.length,
      videos: items.length,
      videosMapped: ((s.salon || {}).videos || []).filter(function (v) { return v.id; }).length,
      byDomain: countBy(cases, function (c) { return c.domain; }),
      workByDomain: countBy(works, function (w) { return w.domain; }),
      vendors: Object.keys(countBy(cases, function (c) { return c.vendor; })).length,
      years: Object.keys(countBy(cases, function (c) { return c.year; })).sort()
    };
  }
  function tags(cases, works) {
    const m = {};
    (cases || []).concat(works || []).forEach(function (x) { (x.tags || []).forEach(function (t) { m[t] = (m[t] || 0) + 1; }); });
    return Object.keys(m).sort(function (a, b) { return m[b] - m[a] || a.localeCompare(b, 'zh'); });
  }
  function videoOf(snap, file) {
    const items = ((snap || {}).videos || {}).items || [];
    const base = String(file || '').split('/').pop();
    return items.filter(function (v) { return String(v.file || '').split('/').pop() === base; })[0] || null;
  }
  function byId(arr, id) { return (arr || []).filter(function (x) { return x.id === id; })[0] || null; }

  return { DOMAINS, KINDS, domainOf, domainIds, queryWorks, queryCases, stats, tags, videoOf, byId };
});
