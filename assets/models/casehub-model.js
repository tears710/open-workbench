/* Open Workbench · 案例统一库模型（cases.html #/hub 统一视图与 tools/fetch/casehub_build.js 共用；UMD，浏览器挂 window.OW_CASEHUB）
 * 快照契约 window.__CASEHUB__ = { builtAt, status, note, sources:{mine,qwc,intel,industry}, counts, items[] }
 * item = { id, src:'mine'|'qwc'|'intel'|'industry', kind:'release'|'practice'|'demo'|'evidence'|'vendor'|'video'|'work',
 *          title, desc, cust, subject, vendor, domain, industry, scenes[], products[], tags[],
 *          publicity:'shareable'|'internal'|'confirm', pubNote, date, ref:{from,id}, demoHide? }
 * 归一化规则在构建脚本里维护（口径表两边一一对应）；本模型只做筛选 / 分面 / 统计，不写快照。 */
(function (root, factory) {
  const model = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = model;
  else root.OW_CASEHUB = model;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  /* 来源库（筛选轴「来源」与 KPI 分行） */
  const SOURCES = {
    mine: { t: '发布材料', tone: 'b', d: 'Code 平台 ＋ OSS 发布的 HTML-PPT / 方案页 ＋ 本地视频' },
    qwc: { t: '千问办公', tone: 'b', d: '官方案例弹药库镜像：可复现 Demo ＋ 对外可讲实践' },
    intel: { t: '内部证据', tone: 'b', d: 'ATA / 云知道 / 钉钉文档的案例索引，做 PPT 先找这里' },
    industry: { t: '工业软件', tone: 'b', d: 'AI×工业软件：厂商案例 ＋ 工作沉淀 ＋ 沙龙视频' }
  };
  /* 形态（筛选轴「形态」：这条素材是什么、怎么用） */
  const KINDS = {
    release: { t: '发布材料', d: '我自己发布过的 HTML-PPT / 方案页，有可打开的链接' },
    practice: { t: '实践案例', d: '千问办公最佳实践：PPT / 案例卡 / 逐字稿，按对外口径标注' },
    demo: { t: '可复现 Demo', d: '千问办公场景实践：提示词 ＋ 还原产物 ＋ 效果 GIF / 操作视频' },
    evidence: { t: '文章证据', d: '内部案例索引：可引用事实带口径与时点，先在这里找数字' },
    vendor: { t: '厂商案例', d: '工业软件厂商公开案例，只存摘要与官方来源链接' },
    video: { t: '视频', d: '本地挂载的案例视频：演示 / 培训 / 沙龙现场' },
    work: { t: '工作沉淀', d: '历史工作记录与自动发现线索（内部）' }
  };
  /* 统一可用口径（「能不能对外讲」的统一答案，跨四库映射见构建脚本） */
  const PUBLICITY = {
    shareable: { t: '对外可讲', tone: 'green', d: '有对外渠道或官方标注可复用；POC 类复制前二次确认' },
    confirm: { t: '需确认', tone: 'amber', d: '需脱敏 / 需客户确认 / 口径未标注，对外使用前先确认' },
    internal: { t: '仅内部', tone: 'red', d: '内网 / 仓库 / 仅内部可见，不对客' }
  };

  function day(s) { return s ? String(s).slice(0, 10) : ''; }

  /* 多维分面计数（筛选项）：数组字段逐值计，标量字段单值计 */
  function facet(items, key) {
    const m = new Map();
    (items || []).forEach(it => {
      const raw = it[key];
      (Array.isArray(raw) ? raw : [raw]).filter(Boolean).forEach(v => m.set(v, (m.get(v) || 0) + 1));
    });
    return Array.from(m.entries())
      .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]), 'zh'))
      .map(([t, n]) => ({ t: t, n: n }));
  }

  /* 检索全文：标题 / 描述 / 客户与主体 / 厂商 / 行业 / 场景 / 产品 / 标签 */
  function hay(it) {
    return [it.title, it.desc, it.cust, it.subject, it.vendor, it.industry, it.pubNote,
      (it.scenes || []).join(' '), (it.products || []).join(' '), (it.tags || []).join(' ')]
      .join(' ').toLowerCase();
  }

  /* opts: { q, src, kind, pub, cust, industry, sort:'updated'|'title' } —— 'all' 与空串等价 */
  function query(items, opts) {
    const o = opts || {}, q = String(o.q || '').trim().toLowerCase();
    const words = q ? q.split(/\s+/) : [];
    const out = (items || []).filter(it => {
      if (o.src && o.src !== 'all' && it.src !== o.src) return false;
      if (o.kind && o.kind !== 'all' && it.kind !== o.kind) return false;
      if (o.pub && o.pub !== 'all' && it.publicity !== o.pub) return false;
      if (o.cust && o.cust !== 'all' && (it.cust || it.subject) !== o.cust) return false;
      if (o.industry && o.industry !== 'all' && it.industry !== o.industry) return false;
      if (words.length) {
        const h = hay(it);
        if (!words.every(w => h.indexOf(w) >= 0)) return false;
      }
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

  /* 统计：优先用构建步已算好的 counts（口径与页面侧一致），缺字段时现算兜底 */
  function stats(payload) {
    const items = (payload && payload.items) || [];
    const st = (payload && payload.counts) || {};
    return {
      total: st.total != null ? st.total : items.length,
      bySrc: st.bySrc || facet(items, 'src').reduce((m, x) => { m[x.t] = x.n; return m; }, {}),
      byKind: st.byKind || facet(items, 'kind').reduce((m, x) => { m[x.t] = x.n; return m; }, {}),
      byPub: st.byPub || facet(items, 'publicity').reduce((m, x) => { m[x.t] = x.n; return m; }, {}),
      customers: st.customers != null ? st.customers : facet(items, 'cust').length,
      industries: st.industries != null ? st.industries : facet(items, 'industry').length,
      recent30: st.recent30 != null ? st.recent30 : items.filter(it => {
        if (!it.date) return false;
        const t = new Date(it.date).getTime();
        return isFinite(t) && (Date.now() - t) <= 30 * 86400000;
      }).length
    };
  }

  return { SOURCES, KINDS, PUBLICITY, day, facet, query, stats, hay };
});
