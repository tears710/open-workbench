/* Open Workbench · 原子能力模型（UMD · 纯函数）
 *
 * 产品化的最小可开关单元：一个原子能力 = 一处数据契约 + 一个共享组件 + 可独立关闭。
 * 这里是全站唯一登记处，浏览器（assets/components/atoms.js）与 Node（capsdoc / 测试）共用：
 *   - atoms[]     能力声明：id / 标题 / 说明 / 影响页面 / 依赖的能力 id（datasource-model caps 同 id）
 *   - custChip()  客户 chip 视图模型（可点 / 只读 + 文案）
 *   - caseCard()  案例卡视图模型（客户 / 类型 / 渠道丸、目录内页面、访问链接、更新时间）
 *   - msgItem()   收件箱条目视图模型（类型、已读动作、深链）
 *   - refresh()   刷新组动作结果归一化（成功 / 离线 / 能力已关闭）
 * 开关本身不在这里判定（由 config.atoms → capsdoc 物化为 __SA_CAPS__.atoms），保持纯函数可测。 */
(function (root, factory) {
  const model = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = model;
  else root.OW_ATOMS_MODEL = model;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const atoms = [
    { id: 'cust-profile', t: '客户画像', d: '客户 chip 与画像抽屉（客户池盘面 / 实时企业信息 / 价值评估 / 项目）', pages: ['dingtalk', 'cases', 'index'], deps: [] },
    { id: 'case-card', t: '案例卡', d: '解决方案案例卡片、对外链接与详情预览', pages: ['cases'], deps: ['cases'] },
    { id: 'msg-item', t: '消息条目', d: '站内通知收件箱条目：类型 / 已读 / 钉钉深链', pages: ['msgcenter'], deps: [] },
    { id: 'refresh-group', t: '刷新组动作', d: '页面上一篇内触发刷新组（本地桥执行，离线降级为终端命令）', pages: ['datasource', 'profile'], deps: [] },
    { id: 'scene-value', t: '场景价值头', d: '页面首屏价值头：一句场景定位 + 价值/提效/风控三要点（全站 12 个页面复用）；默认关闭，开启后全站 12 页出现',
      pages: ['index', 'todo', 'msgcenter', 'dingtalk', 'wechat', 'reply-workflow', 'kb', 'ontology', 'cases', 'industry', 'qwc', 'intel'],
      deps: [], defaultMode: 'off' }
  ];

  /* 收件箱类型（与旧 msgcenter 的 KIND_T / KIND_CLS 同口径） */
  const MSG_KIND = {
    dingtalk: { t: '钉钉', cls: 'blue' },
    lead: { t: '线索', cls: 'green' },
    cust: { t: '客户', cls: 'purple' },
    reminder: { t: '提醒', cls: 'amber' },
    reply: { t: '待回复', cls: 'red' },
    test: { t: '测试', cls: 'b' }
  };
  const MSG_KIND_ORDER = ['dingtalk', 'lead', 'cust', 'reminder', 'reply', 'test'];
  /* 页外分发状态 */
  const DSG_T = { sent: '已发', dryrun: '演练', muted: '免打扰', off: '未配置', failed: '失败' };
  const CASE_SCOPE_CLS = { '对外': 'green', '内网': 'blue', '仓库': 'tbd', '本机': 'tbd' };
  const CASE_SRC_T = { oss: 'OSS', code: 'Code', codeup: 'Codeup', local: '本机' };
  /* 卡面直出的目录内页面上限：超出折叠成计数，全量在详情抽屉 */
  const CARD_PAGES = 4;
  /* 页面没抽到 title 时退回文件名（与 cases-model.fileTitle 同口径，模型之间不互相依赖） */
  function baseName(p) {
    const b = String(p || '').split('/').pop() || '';
    const t = b.replace(/\.html?$/i, '').replace(/[_-]+/g, ' ').trim();
    return t && t.toLowerCase() !== 'index' ? t : '页面';
  }

  function atomOf(id) { return atoms.filter(function (a) { return a.id === id; })[0] || null; }
  function unique(list) { return list.filter(function (v, i, a) { return a.indexOf(v) === i; }); }

  /* 客户 chip：openable=false（不在池 / 无 ECID）渲染为只读 .na；
   * disabled=true（能力被关闭）由组件层传「已关闭」文案，模型只负责归一化。 */
  function custChip(key, opts) {
    const o = opts || {};
    const label = o.label || key || '';
    const openable = o.openable !== false && !!key;
    return {
      key: key || '',
      label: label,
      openable: openable,
      disabled: !!o.disabled,
      cls: o.cls || '',
      title: o.title || (o.disabled ? '客户画像能力已关闭' : (openable ? '查看客户画像' : (o.naTitle || '不在客户池，无画像')))
    };
  }

  function caseCard(c, opts) {
    const o = opts || {};
    const links = c.links || [];
    const srcs = c.srcs || [];
    /* 渠道名与可见范围同名时不重复出签（本机：来源与可见范围都是「本机」） */
    const srcLabels = srcs.map(function (s) { return CASE_SRC_T[s] || s; });
    const pages = (c.pages || []).filter(function (p) { return p && p.url; }).map(function (p) {
      return { title: p.title || baseName(p.path), url: p.url };
    });
    return {
      id: c.id || '',
      title: c.title || '',
      desc: c.desc || '',
      type: c.type || '',
      srcs: srcs,
      scopes: unique(links.map(function (l) { return l.scope; }).filter(function (sc) { return sc && srcLabels.indexOf(sc) < 0; })),
      pocPublic: !!c.pocPublic,
      cust: c.cust || '',
      updatedAt: c.updatedAt || '',
      updatedBasis: c.updatedBasis || '',
      pageCount: c.pageCount || 1,
      entryUrl: o.entryUrl || (c.entry && c.entry.url) || '',
      shareUrl: o.shareUrl || '',
      scopeCls: CASE_SCOPE_CLS,
      srcT: CASE_SRC_T,
      /* 卡面直出：目录内页面取前 CARD_PAGES 条，其余折成计数（详情抽屉里看全） */
      pages: pages.slice(0, CARD_PAGES),
      pagesMore: Math.max(0, pages.length - CARD_PAGES),
      links: links.filter(function (l) { return l && l.url; }).map(function (l) {
        const srcLabel = CASE_SRC_T[l.src] || l.src || '';
        return {
          url: l.url, scope: l.scope || '', srcLabel: srcLabel,
          /* 来源与可见范围同名时只出一个词（本机 / 仓库） */
          scopeHidden: !l.scope || l.scope === srcLabel,
          cls: CASE_SCOPE_CLS[l.scope] || ''
        };
      })
    };
  }

  /* 深链白名单（与 dingtalk.js / fetch 同口径）：只认钉钉客户端会话深链，其余退回站内页 */
  function dingTalkConvUrl(link) {
    return /^dingtalk:\/\/dingtalkclient\/page\/(?:conversation|singleconversation)\?[a-z]+=[0-9:]+$/.test(String(link || '')) ? String(link) : '';
  }
  /* 客户端唤起协议：钉钉没有会话深链时只能拉起应用（定位不到具体会话，与微信 weixin:// 同口径）。
   * 只放行这两个常量形态，页面传什么都不能把未校验的串塞进 href。 */
  const DT_APP_URL = 'dingtalk://dingtalkclient/action/openapp';
  const WX_APP_URL = 'weixin://';
  function clientUrl(kind, href) {
    const s = String(href || '');
    if (kind === 'dingtalk') return dingTalkConvUrl(s);
    if (kind === 'dingtalk-app') return s === DT_APP_URL ? s : '';
    if (kind === 'weixin') return s === WX_APP_URL ? s : '';
    return '';
  }

  function msgItem(it, opts) {
    const o = opts || {};
    const kind = it.kind || 'test';
    const meta = MSG_KIND[kind] || { t: kind, cls: 'b' };
    const dtUrl = kind === 'dingtalk' ? dingTalkConvUrl(o.link || it.link) : '';
    return {
      id: it.id || '',
      kind: kind,
      kindLabel: meta.t,
      kindCls: meta.cls,
      title: it.title || '',
      summary: it.summary || '',
      at: it.at,
      source: it.source || '',
      read: !!it.read,
      action: it.read ? 'unread' : 'read',
      dispatch: it.dispatch || null,
      dtUrl: dtUrl,
      link: dtUrl ? '' : (o.link || it.link || '')
    };
  }

  function refresh(j) {
    if (!j) return { ok: false, offline: true, disabled: false, note: '本地服务未响应' };
    return {
      ok: j.ok === true,
      offline: !!j.offline,
      disabled: !!j.disabled,
      note: j.note || (j.ok ? '' : '更新失败')
    };
  }

  return {
    version: '2026-10-28',
    atoms: atoms, atomOf: atomOf,
    MSG_KIND: MSG_KIND, MSG_KIND_ORDER: MSG_KIND_ORDER, DSG_T: DSG_T,
    CASE_SCOPE_CLS: CASE_SCOPE_CLS, CASE_SRC_T: CASE_SRC_T, CARD_PAGES: CARD_PAGES,
    custChip: custChip, caseCard: caseCard, msgItem: msgItem, refresh: refresh,
    dingTalkConvUrl: dingTalkConvUrl, clientUrl: clientUrl, DT_APP_URL: DT_APP_URL, WX_APP_URL: WX_APP_URL
  };
});
