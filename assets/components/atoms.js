/* Open Workbench · 原子组件层（须在 core.js 之后、页面脚本之前加载）
 *
 * 每个组件只做三件事：读 __SA_CAPS__.atoms 判断能力是否开启 → 用 atoms-model 归一化 →
 * 输出与旧页面逐字一致的标记。页面不再各自拼 chip / 卡片，后续新页面直接复用。
 * 能力关闭时组件降级为只读文本或空串（由调用页给出说明），绝不抛错。 */
(function () {
  'use strict';
  const S = window.SA;
  const M = window.OW_ATOMS_MODEL;
  if (!S || !M) return;
  const esc = S.esc;

  function enabled(id) { return S.atomEnabled ? S.atomEnabled(id) : true; }
  function day(s) { return s ? String(s).slice(0, 10) : '—'; }

  /* ---------------- 客户 chip ---------------- */
  function custChip(key, opts) {
    if (!key) return '';
    const o = opts || {};
    const openable = o.openable != null ? !!o.openable : (S.custOpenable ? S.custOpenable(key) : true);
    const v = M.custChip(key, Object.assign({}, o, { openable: openable, disabled: !enabled('cust-profile') }));
    if (!v.openable || v.disabled) {
      if (o.plain && !v.disabled) return '<span>' + esc(v.label) + '</span>';
      return '<span class="cchip na' + (v.cls ? ' ' + esc(v.cls) : '') + '" title="' + esc(v.title) + '">' + esc(v.label) + '</span>';
    }
    return '<button type="button" class="cchip' + (v.cls ? ' ' + esc(v.cls) : '') + '" data-cust="' + esc(v.key) + '" title="' + esc(v.title) + '">' + esc(v.label) + '</button>';
  }

  /* ---------------- 案例卡 ---------------- */
  /* opts.shareUrl 可由调用页传入（需要 cases-model 计算）；缺省尝试 window.OW_CASES
   * 卡面照千问办公案例库的字段版式直出：客户 / 类型 / 渠道丸 → 标题 → 简介 →
   * 目录内页面清单 → 访问渠道链接（含可见范围）→ 更新时间 → 动作；全量页面与内嵌预览仍在详情抽屉。 */
  function caseCard(c, opts) {
    if (!c || !enabled('case-card')) return '';
    const o = opts || {};
    const shareUrl = o.shareUrl != null ? o.shareUrl : (window.OW_CASES ? window.OW_CASES.shareUrl(c) : '');
    const v = M.caseCard(c, { shareUrl: shareUrl, entryUrl: o.entryUrl });
    const cust = v.cust ? custChip(v.cust) : '<span class="cs-pill na">未关联客户</span>';
    const pages = v.pages.length
      ? '<div class="cs-fl-l">目录内页面</div><ul class="cs-pages">'
        + v.pages.map(function (p) {
          return '<li><a href="' + esc(S.safeUrl(p.url)) + '" target="_blank" rel="noopener noreferrer" title="' + esc(p.title) + '">' + esc(p.title) + '</a></li>';
        }).join('')
        + (v.pagesMore ? '<li class="more">另有 ' + v.pagesMore + ' 个页面 · 点「详情」看全</li>' : '')
        + '</ul>'
      : '';
    const links = v.links.length
      ? '<div class="cs-fl-l">访问渠道</div><div class="cs-links">'
        + v.links.map(function (l) {
          return '<a href="' + esc(S.safeUrl(l.url)) + '" target="_blank" rel="noopener noreferrer" title="' + esc(l.url) + '">'
            + (l.scopeHidden ? '' : '<span class="tag ' + esc(l.cls) + '">' + esc(l.scope) + '</span>')
            + esc(l.srcLabel) + ' ↗</a>';
        }).join('') + '</div>'
      : '';
    return '<article class="cs-card cs-case" data-case="' + esc(v.id) + '" tabindex="0" role="button" aria-label="查看案例 ' + esc(v.title) + '">'
      + '<div class="cs-pillrow">' + cust
      + (v.type ? '<span class="cs-pill t">' + esc(v.type) + '</span>' : '')
      + v.srcs.map(function (s) { return '<span class="cs-pill src">' + esc(v.srcT[s] || s) + '</span>'; }).join('')
      + (v.pocPublic ? '<span class="cs-pill poc">POC 对外 · 不对客</span>' : '')
      + '</div>'
      + '<div class="cs-fv-title">' + esc(v.title) + '</div>'
      + (v.desc ? '<p class="cs-d">' + esc(v.desc) + '</p>' : '')
      + pages
      + links
      + '<div class="cs-meta">'
      + '<span title="' + (v.updatedBasis === 'repo' ? 'Code 平台无逐文件时间，取仓库最近活跃' : '文件修改时间') + '">'
      + day(v.updatedAt) + (v.updatedBasis === 'repo' ? ' · 仓库活跃' : '') + '</span>'
      + '<span>' + v.pageCount + ' 页</span>'
      + '</div>'
      + '<div class="cs-act">'
      + '<a class="rfbtn" href="' + esc(S.safeUrl(v.entryUrl)) + '" target="_blank" rel="noopener noreferrer">打开</a>'
      + (v.shareUrl ? '<button type="button" class="rfbtn" data-copy="' + esc(v.id) + '">复制对外链接</button>' : '')
      + '<button type="button" class="rfbtn" data-case="' + esc(v.id) + '">详情</button>'
      + '</div></article>';
  }

  /* ---------------- 收件箱条目 ---------------- */
  function dispatchText(d) {
    if (!d || typeof d !== 'object') return '';
    const parts = [];
    if (d.chat) parts.push('单聊 ' + (M.DSG_T[d.chat] || d.chat));
    if (d.aitable) parts.push('记录 ' + (M.DSG_T[d.aitable] || d.aitable));
    if (!parts.length) return '';
    const bad = d.chat === 'failed' || d.aitable === 'failed';
    return '<span class="mc-dsg' + (bad ? ' bad' : '') + '"' + (d.note ? ' title="' + esc(d.note) + '"' : '') + '>页外分发：' + esc(parts.join(' · ')) + '</span>';
  }
  /* 附加动作（页面提供「AI 建议回复」「打开微信」这类页面特有入口）：
   * 只认两种形态——站内链接过 safeUrl，客户端唤起过 atoms-model 的白名单；
   * 白名单不过的整颗按钮丢弃，绝不把未校验的串塞进 href。 */
  function actHtml(a) {
    if (!a || !a.label) return '';
    const title = a.title ? ' title="' + esc(a.title) + '"' : '';
    if (a.href) {
      const client = a.ext ? M.clientUrl(a.ext, a.href) : '';
      if (a.ext && !client) return '';
      // href 已过客户端白名单或 safeUrl：两种来源都在 actHtml 内唯一收口，拼标记时只做 HTML 转义
      const href = client || S.safeUrl(a.href);
      if (!href || href === '#') return '';
      const safe = esc(href);
      return '<a class="btn xs" href="' + safe + '" data-a="' + (client ? 'open-ext' : 'open') + '"'
        + ' data-href="' + safe + '"' + title + '>' + esc(a.label) + '</a>';
    }
    if (!a.a) return '';
    return '<button class="btn xs" type="button" data-a="' + esc(a.a) + '"' + title + '>' + esc(a.label) + '</button>';
  }
  /* opts.dtPageUrl(it)：钉钉深链反查不到时的站内兜底链接（由页面提供，保持页面路由知识不外溢）。
   * opts.open：页面接管「打开」按钮（客户端优先 + 站内兜底），结构 {href, ext, label, title, fallback}；
   * opts.acts：页面附加动作数组（AI 建议回复等），渲染在已读动作左侧。 */
  function msgItem(it, opts) {
    if (!it || !enabled('msg-item')) return '';
    const o = opts || {};
    const v = M.msgItem(it, { link: it.link });
    let link = '';
    if (o.open) {
      link = actHtml({ href: o.open.href, ext: o.open.ext, label: o.open.label || '打开 →', title: o.open.title });
      if (o.open.fallback && o.open.fallback.href) {
        link += actHtml({
          href: o.open.fallback.href, label: o.open.fallback.label || '站内',
          title: o.open.fallback.title || '在站内页面定位该会话'
        });
      }
    } else {
      link = v.dtUrl
        ? '<a class="ntf-go" href="' + v.dtUrl + '" data-a="open" title="在阿里钉客户端打开该会话">打开钉钉 →</a>'
        : (v.link ? '<a class="ntf-go" href="' + esc(S.safeUrl(o.link || v.link)) + '" data-a="open">打开 →</a>' : '');
    }
    const acts = (o.acts || []).map(actHtml).join('');
    const toggle = v.read
      ? '<button class="btn xs" type="button" data-a="unread">还原未读</button>'
      : '<button class="btn xs" type="button" data-a="read">标已读</button>';
    return '<div class="mc-item' + (v.read ? '' : ' unread') + '" data-id="' + esc(v.id) + '">'
      + '<div class="mc-h"><span class="tag ' + v.kindCls + '">' + esc(v.kindLabel) + '</span>'
      + '<b class="mc-ti" title="' + esc(v.title) + '">' + esc(v.title) + '</b>'
      + '<span class="mc-at" title="' + esc(o.fmtAt ? o.fmtAt(v.at) : '') + '">' + esc(o.fmtAt ? o.fmtAt(v.at) : '')
      + (o.rel && o.rel(v.at) ? ' · ' + esc(o.rel(v.at)) : '') + '</span></div>'
      + (v.summary ? '<div class="mc-su">' + esc(v.summary) + '</div>' : '')
      + '<div class="mc-f">' + (v.source ? '<span class="mc-me">来源：' + esc(v.source) + '</span>' : '')
      + dispatchText(v.dispatch)
      + '<span class="mc-acts">' + acts + toggle + link + '</span></div>'
      + '</div>';
  }

  /* ---------------- 刷新组动作 ---------------- */
  function refreshGroup(group) {
    if (!enabled('refresh-group')) return Promise.resolve(M.refresh({ ok: false, disabled: true, note: '刷新组动作能力已关闭' }));
    return S.refreshMine(group).then(function (j) { return M.refresh(j); });
  }

  window.SA.atom = {
    enabled: enabled,
    custChip: custChip,
    caseCard: caseCard,
    msgItem: msgItem,
    dispatchText: dispatchText,
    refreshGroup: refreshGroup,
    dingTalkConvUrl: M.dingTalkConvUrl,
    clientUrl: M.clientUrl,
    DT_APP_URL: M.DT_APP_URL,
    WX_APP_URL: M.WX_APP_URL,
    MSG_KIND: M.MSG_KIND,
    MSG_KIND_ORDER: M.MSG_KIND_ORDER
  };
})();
