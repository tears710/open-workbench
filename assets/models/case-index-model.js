/* Open Workbench · 内部案例索引模型（cases.html 第四子库与 tools/fetch/case_index_build.js 共用）
 * 快照契约 window.__CASE_INDEX__ = { builtAt, status, note, total, stats, taxonomy, items[] }
 * item = { id, title, subject, source:'ata'|'yunzhidao', sourceLib, industry, products[], scenes[], value,
 *          facts:[{text,basis,asOf}], links:[{label,url,system,access,locator}],
 *          form, publicity:'A'|'B'|'C', date, publishedAt, author, metrics:{hit,good,mark,com,rec}, owner, tags[], note }
 * 只读：本模型不写快照；索引源是 tools/case-index.json（人工维护）。
 * 对客口径：A 可直接引用 / B 需改写脱敏 / C 仅内部；演示模式只保留 A、B，且隐藏非公开链接与主体真名。 */
(function (root, factory) {
  const model = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = model;
  else root.OW_CASE_INDEX = model;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const SOURCE_LIBS = {
    'ai-project': '行业 AI 项目',
    qwc: '千问办公',
    cloud: '云产品',
    'ai-coding': 'AI Coding',
    compliance: '数据合规',
    other: '其他'
  };
  const SOURCES = {
    ata: 'ATA',
    yunzhidao: '云知道',
    alidocs: '钉钉文档',
    lingyun: '宜搭·凌云直上'
  };
  const PUBLICITY = {
    A: { t: '可直接引用', tone: 'green' },
    B: { t: '需改写脱敏', tone: 'amber' },
    C: { t: '仅内部', tone: 'red' }
  };
  const ACCESS = {
    public: { t: '公开', tone: 'green' },
    intranet: { t: '内网', tone: 'blue' },
    vpn: { t: '需 VPN', tone: 'amber' },
    limited: { t: '受限', tone: 'red' },
    local: { t: '仅本机', tone: 'tbd' }
  };

  function day(s) { return s ? String(s).slice(0, 10) : ''; }
  function demoMode(opts) { return !!(opts && opts.demo); }
  function visible(item, demo) {
    return !!item && (!demo || item.publicity !== 'C');
  }
  function linksOf(item, demo) {
    const list = (item && item.links) || [];
    return demo ? list.filter(l => l.access === 'public') : list;
  }
  function subjectOf(item, demo) {
    if (!item) return '';
    if (demo && item.subject) return '某企业';
    return item.subject || '';
  }
  function hay(c) {
    return [c.title, c.subject, c.value, c.industry, c.form, c.author,
      (c.products || []).join(' '), (c.scenes || []).join(' '), (c.tags || []).join(' '),
      (c.facts || []).map(f => f.text + ' ' + f.basis).join(' ')]
      .join(' ').toLowerCase();
  }

  /* opts: { q, lib, src, industry, product, scene, pub, access, sort:'updated'|'title'|'recent', demo } */
  function query(items, opts) {
    const o = opts || {}, q = String(o.q || '').trim().toLowerCase();
    const demo = demoMode(o);
    const out = (items || []).filter(c => {
      if (!visible(c, demo)) return false;
      if (o.lib && o.lib !== 'all' && c.sourceLib !== o.lib) return false;
      if (o.src && o.src !== 'all' && c.source !== o.src) return false;
      if (o.industry && o.industry !== 'all' && c.industry !== o.industry) return false;
      if (o.product && o.product !== 'all' && (c.products || []).indexOf(o.product) < 0) return false;
      if (o.scene && o.scene !== 'all' && (c.scenes || []).indexOf(o.scene) < 0) return false;
      if (o.pub && o.pub !== 'all' && c.publicity !== o.pub) return false;
      if (o.access && o.access !== 'all' && !(c.links || []).some(l => l.access === o.access)) return false;
      if (q && hay(c).indexOf(q) < 0) return false;
      return true;
    });
    const by = o.sort || 'updated';
    out.sort((a, b) => {
      if (by === 'title') return String(a.title).localeCompare(String(b.title), 'zh');
      const d = String(b.date || '').localeCompare(String(a.date || ''));
      return d || String(a.title).localeCompare(String(b.title), 'zh');
    });
    return out;
  }

  function stats(payload) {
    const items = (payload && payload.items) || [];
    const st = (payload && payload.stats) || {};
    return {
      total: st.total != null ? st.total : items.length,
      bySourceLib: st.bySourceLib || {},
      bySource: st.bySource || facet(items.filter(x => x.source), 'source'),
      byPublicity: st.byPublicity || {},
      industries: st.industries || facet(items, 'industry'),
      products: st.products || facet(items, 'products'),
      scenes: st.scenes || facet(items, 'scenes'),
      qwc: st.bySourceLib ? (st.bySourceLib.qwc || 0) : 0,
      publicA: st.byPublicity ? (st.byPublicity.A || 0) : 0
    };
  }

  /* 多维计数（用于筛选条） */
  function facet(items, key) {
    const m = new Map();
    (items || []).forEach(it => {
      const raw = it[key];
      const vs = Array.isArray(raw) ? raw : [raw];
      vs.filter(Boolean).forEach(v => m.set(v, (m.get(v) || 0) + 1));
    });
    return Array.from(m.entries())
      .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]), 'zh'))
      .map(([t, n]) => ({ t, n }));
  }

  function primaryLink(item, demo) {
    const list = linksOf(item, demo);
    if (!list.length) return null;
    const pub = list.filter(l => l.access === 'public');
    return (pub.length ? pub : list)[0];
  }

  /* 复制到 PPT 的引用块：结论 / 数字 / 口径 / 出处一次带齐 */
  function quote(item, opts) {
    if (!item) return '';
    const demo = demoMode(opts);
    const sub = subjectOf(item, demo);
    /* 演示模式不止换掉主体标签，正文里出现的客户名也要盖住 */
    const mask = s => demo && item.subject ? String(s || '').split(item.subject).join('某企业') : String(s || '');
    const head = (sub ? '【' + sub + '】' : '【' + (item.industry || '案例') + '】') + mask(item.value);
    const facts = (item.facts || []).map(f => {
      const bits = [];
      if (f.basis) bits.push('口径：' + f.basis);
      if (f.asOf) bits.push('时点：' + f.asOf);
      return '- ' + mask(f.text) + (bits.length ? '（' + bits.join('；') + '）' : '');
    });
    const l = primaryLink(item, demo);
    const src = l ? '来源：' + l.label + ' · ' + day(item.date) + ' · ' + l.url : '来源：内部案例索引 · ' + day(item.date);
    return [head].concat(facts, [src]).join('\n');
  }

  return {
    SOURCE_LIBS, SOURCES, PUBLICITY, ACCESS,
    query, stats, facet, quote, primaryLink, linksOf, subjectOf, visible,
    day, demoMode
  };
});
