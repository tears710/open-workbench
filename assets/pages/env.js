/* 环境入口（assets/models/datasource-model.js 的 envSections 驱动）
   一屏总控：全部入口按环境五组 ＋ 个人分组，在两列面板里平铺，页面不滚动。
   平台行 = 图标 · 名称/健康/认证/直达 · 描述 · 修复或探活说明；完整探活口径在悬停提示（data-tip）里。
   轻量入口 = 紧凑链接片。健康状态读现有本地数据（healthState），零现场请求。
   数据源清单在 datasource.html，检测明细在 health.html。 */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc, icoHtml = S.icoHtml, stTag = S.stTag, healthState = S.healthState;
  const M = window.OW_DATASOURCE || { envSections: [] };

  const ENV_CLS = { 内网: 'blue', 公网: 'purple', ECS: 'amber', 本地: 'green', 多账号: 'b' };
  const BAD_ST = { expired: 1, down: 1, error: 1, offline: 1 };

  /* 平台行：整行即入口（有地址才可点）。普通行两行 = 名称/健康/认证/直达 · 描述＋探活说明；
   * 状态异常（过期/不可达）的行把快照修复说明单独提行并标色，行动指引不被省略号吃掉。 */
  function platformRow(c) {
    const h = c.hkey ? healthState(c.hkey) : null;
    const open = c.url && c.url !== '#' ? c.url : null;
    const htag = h
      ? '<span class="stat" data-tip="' + esc((h.at || '') + (h.detail ? '\n' + h.detail : '')) + '">' + stTag(h.status) + '</span>'
      : '<span class="tag blue">直达入口</span>';
    /* 配置平台可不填 how / hkey：探活说明缺省回退占位，避免直接渲染 undefined */
    const how = c.how || '未登记探活方式';
    const note = h && h.detail ? h.detail : '探活：' + how;
    const noteTip = (h && h.detail ? h.detail + '\n' : '') + '探活：' + how;
    const bad = !!(h && BAD_ST[h.status]);
    const line2 = bad
      ? '<span class="pdesc">' + esc(c.d) + '</span>'
        + '<span class="pnote alert" data-tip="' + esc(noteTip) + '">' + esc(note) + '</span>'
      : '<span class="pdesc">' + esc(c.d) + '<span class="psep"> · </span><span class="pnote" data-tip="' + esc(noteTip) + '">' + esc(note) + '</span></span>';
    const inner = '<span class="pico" style="background:' + esc(c.bg || 'transparent') + ';color:' + esc(c.fg || 'inherit') + '">' + icoHtml(c.ico) + '</span>'
      + '<span class="pbody">'
        + '<span class="ptop"><b>' + esc(c.t) + '</b>'
          + (c.tbd ? '<span class="tag tbd">待确认</span>' : '')
          + htag + '<span class="tag">' + esc(c.auth) + '</span>'
          + (open ? '<span class="pgo">打开 ↗</span>' : '')
        + '</span>'
        + line2
      + '</span>';
    return open
      ? '<a class="prow" href="' + esc(S.safeUrl(open)) + '" target="_blank" rel="noopener">' + inner + '</a>'
      : '<div class="prow nolink">' + inner + '</div>';
  }

  /* 轻量入口片：图标 + 标题 + 描述（过长省略，悬停给全量）；无地址则不可点 */
  function linkChip(l) {
    const open = l.url && l.url !== '#' ? l.url : null;
    const tip = l.t + '：' + l.d + (l.tbd ? ' · 地址待确认' : '');
    const inner = '<span class="lico">' + icoHtml(l.ico) + '</span><b>' + esc(l.t) + '</b>'
      + '<span class="ldesc">' + esc(l.d) + (l.tbd ? ' · 待确认' : '') + '</span>';
    const cls = 'lchip' + (l.tbd ? ' tbdlink' : '') + (open ? '' : ' nolink');
    return open
      ? '<a class="' + cls + '" href="' + esc(S.safeUrl(open)) + '" target="_blank" rel="noopener" data-tip="' + esc(tip) + '">' + inner + '</a>'
      : '<span class="' + cls + '" data-tip="' + esc(tip) + '">' + inner + '</span>';
  }

  function sectionHtml(sec) {
    /* 平台行按健康键关联能力过滤：能力全未开通 → 整行隐藏（不出「未知」灰点） */
    const plats = (sec.platforms || []).filter(function (c) { return !c.hkey || S.hkVisible(c.hkey); });
    const links = sec.links || [];
    if (!plats.length && !links.length) return '';
    const cnt = [];
    if (plats.length) cnt.push(plats.length + ' 平台');
    if (links.length) cnt.push(links.length + ' 入口');
    return '<section class="egroup"><h3><span class="tag ' + (ENV_CLS[sec.env] || 'b') + '">' + esc(sec.env) + '</span>'
      + '<span class="gname">' + esc(sec.g) + '</span>'
      + '<span class="esub">' + esc(cnt.join(' · ') + (sec.d ? ' · ' + sec.d : '')) + '</span></h3>'
      + (plats.length ? '<div class="prows">' + plats.map(platformRow).join('') + '</div>' : '')
      + (links.length ? '<div class="lchips">' + links.map(linkChip).join('') + '</div>' : '')
      + '</section>';
  }

  S.boot(function () {
    const site = window.__SA_SITE__ || {};
    /* 平台矩阵（config.envSections → data/_site.js）：核心默认空，未配置不出现 */
    const siteSecs = Array.isArray(site.envSections) ? site.envSections : [];
    /* 个人入口分组（config.entries → data/_site.js）：平台矩阵之后追加渲染，未配置不出现 */
    const siteEnts = (site.entries || []).map(function (g) {
      return { g: g.g, env: '个人', d: 'config.entries', links: g.links || [] };
    });
    const list = document.getElementById('envList');
    const html = siteSecs.concat(M.envSections || [], siteEnts).map(sectionHtml).join('');
    /* 首启空态：核心不再内置任何入口/平台，未配置本机入口时给引导而非白屏 */
    list.innerHTML = html || '<div class="ck-empty" style="column-span:all">未配置环境入口<br/>把 config/env.example.json（平台矩阵）与 config/entries.example.json（入口分组）的数组内容并入 ~/.open-workbench/config.json 的 envSections / entries 字段后，入口会出现在这里</div>';
    /* 头部计数以实际渲染结果为准（含 hkVisible 过滤后的行数） */
    const cnt = document.getElementById('envCount');
    if (cnt) cnt.textContent = list.querySelectorAll('.egroup').length + ' 组 · '
      + list.querySelectorAll('.prow').length + ' 平台 · ' + list.querySelectorAll('.lchip').length + ' 入口';
  });
})();
