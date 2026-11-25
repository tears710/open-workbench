/* Open Workbench · 解决方案案例库模型（cases.html 与 tools/fetch/cases_fetch.js 共用；UMD，浏览器挂 window.OW_CASES）
 * 快照契约 window.__CASES__ = { fetchedAt, status, note, sources:{code,oss}, total, cases[] }
 * case = { id, key, title, desc, type, cust, updatedAt, entry:{src,url}, links[], pages[], srcs[], pocPublic } */
(function (root, factory) {
  const model = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = model;
  else root.OW_CASES = model;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const SOURCES = {
    oss: { name: 'OSS', scope: '对外' },
    code: { name: 'Code 平台', scope: '内网' },
    codeup: { name: 'Codeup', scope: '仓库' },
    local: { name: '本机', scope: '本机' }
  };

  /* 首个命中即定类；POC 优先于「方案」，避免「xx 方案 POC」被归为方案 */
  const TYPE_RULES = [
    ['POC', /\bpoc\b/i],
    ['技术沙龙', /技术交流|沙龙|salon|tech-exchange|keynote/i],
    ['谈参', /谈参|会前|meeting-prep|call\s*-?high/i],
    ['培训', /培训|training|教程|handbook|手册|workshop/i],
    ['汇报', /汇报|复盘|述职|成果|briefing|report|deck/i],
    ['调研', /调研|研究|research|选型/i],
    ['方案', /方案|架构|solution|architecture|规划|蓝图|roadmap|参考/i],
    ['Demo', /demo|原型|prototype|演示|示例/i],
    ['实践分享', /实践|案例|分享|指南|启发|经验|范式/i]
  ];
  const TYPES = TYPE_RULES.map(r => r[0]).concat(['其他']);

  function inferType(text) {
    const s = String(text || '');
    for (const [t, re] of TYPE_RULES) if (re.test(s)) return t;
    return '其他';
  }

  const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·' };
  function decode(s) {
    return String(s || '')
      .replace(/&#x([0-9a-f]+);/ig, (m, h) => String.fromCodePoint(parseInt(h, 16)))
      .replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(+d))
      .replace(/&([a-z]+);/ig, (m, n) => ENT[n.toLowerCase()] != null ? ENT[n.toLowerCase()] : m);
  }
  function clean(s, max) {
    const t = decode(String(s || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
    return max && t.length > max ? t.slice(0, max) + '…' : t;
  }
  /* 只看 HTML 头部片段：title → og:title → 首个 h1；description → og:description */
  function extractMeta(html) {
    const h = String(html || '');
    const pick = re => { const m = re.exec(h); return m ? clean(m[1], 120) : ''; };
    const meta = name => pick(new RegExp('<meta[^>]+(?:name|property)=["\']' + name + '["\'][^>]*content=["\']([^"\']*)', 'i'))
      || pick(new RegExp('<meta[^>]+content=["\']([^"\']*)["\'][^>]*(?:name|property)=["\']' + name + '["\']', 'i'));
    return {
      title: pick(/<title[^>]*>([\s\S]*?)<\/title>/i) || meta('og:title') || pick(/<h1[^>]*>([\s\S]*?)<\/h1>/i),
      desc: meta('description') || meta('og:description')
    };
  }

  /* 跨源合并键：目录名 / 仓库名归一（大小写、分隔符不敏感） */
  function caseKey(name) {
    return String(name || '').toLowerCase().replace(/\.html?$/, '').replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '');
  }
  function fileTitle(p) {
    const base = String(p || '').split('/').pop().replace(/\.html?$/i, '');
    return base === 'index' ? '' : base.replace(/[_-]+/g, ' ').trim();
  }

  /* ---------------- 页面查询 API ---------------- */
  function hay(c) {
    return [c.title, c.desc, c.cust, c.type, c.key].concat((c.pages || []).map(p => p.title), (c.links || []).map(l => l.repo || l.path || ''))
      .join(' ').toLowerCase();
  }
  /* opts: {q, src, type, cust, scope, sort:'updated'|'title'} */
  function query(cases, opts) {
    const o = opts || {}, q = String(o.q || '').trim().toLowerCase();
    const out = (cases || []).filter(c =>
      (!o.src || (c.srcs || []).indexOf(o.src) >= 0)
      && (!o.type || c.type === o.type)
      && (!o.cust || c.cust === o.cust)
      && (!o.scope || (c.links || []).some(l => l.scope === o.scope))
      && (!q || q.split(/\s+/).every(w => hay(c).indexOf(w) >= 0)));
    if (o.sort === 'title') out.sort((a, b) => String(a.title).localeCompare(String(b.title), 'zh'));
    else out.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    return out;
  }
  function count(arr, fn) {
    const m = {};
    arr.forEach(x => [].concat(fn(x)).forEach(k => { if (k) m[k] = (m[k] || 0) + 1; }));
    return m;
  }
  function stats(cases, nowMs) {
    const arr = cases || [], now = nowMs || Date.now(), d30 = now - 30 * 86400000;
    return {
      total: arr.length,
      bySrc: count(arr, c => c.srcs || []),
      byType: count(arr, c => c.type),
      byScope: count(arr, c => Array.from(new Set((c.links || []).map(l => l.scope)))),
      customers: Object.keys(count(arr, c => c.cust)).length,
      recent30: arr.filter(c => c.updatedAt && Date.parse(c.updatedAt) >= d30).length,
      pocPublic: arr.filter(c => c.pocPublic).length
    };
  }
  function byCustomer(cases, cust) { return query(cases, { cust: cust }); }
  /* 对外可分享链接：只给 OSS（对外）渠道；内网 / 仓库链接不可对客 */
  function shareUrl(c) {
    const l = (c && c.links || []).filter(x => x.scope === '对外')[0];
    return l ? l.url : '';
  }

  return { SOURCES, TYPES, inferType, extractMeta, caseKey, fileTitle, clean, query, stats, byCustomer, shareUrl };
});
