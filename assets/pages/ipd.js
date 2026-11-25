/* AI×IPD 认知库（独立页，知识资产域整段滚动页——自然高度，滚动归 .wrap，别套一屏壳）
 * 只读 data/ipd.js（window.__IPD__）：tools/ipd.json 人工策展，npm run ipd 物化。
 * 演示模式：内网（ATA）来源与链接整行隐藏（对客讲解不暴露内网索引），公开内容照常。
 * 版式（tasteskill app-screen 重排）：lead 一行三列；脉络紧排表；全链路横向流程带；
 * 六阶段真表格（DCP 投资决策 × TR 技术评审两轴）；词典三列释义；适用性左右分栏；
 * 案例与 AI 地图行式；相邻段落构图互不相同。 */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc;
  const C = window.__IPD__ || { status: 'unconfigured', terms: [], sources: [] };
  const isDemo = function () { return document.documentElement.classList.contains('demo'); };
  function el(id) { return document.getElementById(id); }

  const state = { tag: 'all', q: '' };
  const TAG_T = {};
  ((C.taxonomy || {}).termTags || []).forEach(function (t) { TAG_T[t.id] = t.t; });
  function tagTitle(id) { return TAG_T[id] || id; }

  function srcOf(id) {
    const list = C.sources || [];
    for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }
  /* ai 字段尾部的【公开】/【观点】口径签 → 标签化呈现 */
  function aiParts(s) {
    const t = String(s || '');
    const m = /【(公开|观点)】\s*$/.exec(t);
    return { text: t.replace(/【(公开|观点)】\s*$/, ''), kind: m ? m[1] : '' };
  }

  function show(id, on) { el(id).hidden = !on; }

  /* ---------------- lead：一句话 + 三个理由（一行三列） ---------------- */
  function renderLead() {
    const b = C.brief || {};
    if (!b.one) return false;
    el('ipdOne').textContent = b.one;
    el('ipdWhy').innerHTML = (b.why || []).map(function (w) {
      return '<div class="ipd-why-card"><b>' + esc(w.t) + '</b><p>' + esc(w.d) + '</p></div>';
    }).join('');
    show('ipdLead', true);
    return true;
  }

  /* ---------------- 脉络：年份左列紧排 ---------------- */
  function renderTimeline() {
    const list = C.timeline || [];
    if (!list.length) return false;
    el('ipdTimelineBody').innerHTML = '<div class="ipd-tl">' + list.map(function (x) {
      const srcs = (x.src || []).map(function (id) {
        const s = srcOf(id);
        return s ? '<span class="ipd-src" title="' + esc(s.title) + '">' + esc(s.where === 'ata' ? 'ATA' : '公开') + '</span>' : '';
      }).join('');
      return '<div class="ipd-tl-row"><b class="ipd-year num">' + esc(x.year) + '</b><p>' + esc(x.event) + '</p>'
        + (srcs ? '<span class="ipd-tl-src">' + srcs + '</span>' : '') + '</div>';
    }).join('') + '</div>';
    show('ipdTimeline', true);
    return true;
  }

  /* ---------------- 全链路：横向流程带（窄屏自动换行回落纵排） ---------------- */
  function renderChain() {
    const list = C.chain || [];
    if (!list.length) return false;
    el('ipdChainBody').innerHTML = list.map(function (x) {
      return '<div class="ipd-chain-node"><div class="ipd-chain-head"><b>' + esc(x.t) + '</b><span class="tag">' + esc(x.en) + '</span></div>'
        + '<p>' + esc(x.d) + '</p></div>';
    }).join('<span class="ipd-arr" aria-hidden="true">→</span>');
    show('ipdChain', true);
    return true;
  }

  /* ---------------- 六阶段：真表格（阶段 / 目标 / 主要活动 / 出口 / TR / AI） ---------------- */
  function renderPhases() {
    const list = C.phases || [];
    if (!list.length) return false;
    el('ipdPhaseGrid').innerHTML = '<table class="ipd-ptable"><thead><tr>'
      + '<th scope="col">阶段</th><th scope="col">目标</th><th scope="col">主要活动</th>'
      + '<th scope="col">出口 · 决策</th><th scope="col">TR</th><th scope="col">AI 切入点</th>'
      + '</tr></thead><tbody>' + list.map(function (p) {
        const ai = aiParts(p.ai);
        /* data-label：≤640px 表格变两行列表时的字段名（ux-guidelines: Table Handling） */
        return '<tr>'
          + '<th scope="row">' + esc(p.t) + '</th>'
          + '<td class="ipd-goal" data-label="目标">' + esc(p.goal) + '</td>'
          + '<td data-label="主要活动"><ul class="ipd-acts">' + (p.acts || []).map(function (a) { return '<li>' + esc(a) + '</li>'; }).join('') + '</ul></td>'
          + '<td class="ipd-dcp" data-label="出口 · 决策"><b>' + esc((p.dcp || {}).t || '—') + '</b><span>' + esc((p.dcp || {}).d || '') + '</span></td>'
          + '<td class="num ipd-trc" data-label="TR">' + esc(p.tr || '—') + '</td>'
          + '<td class="ipd-aic" data-label="AI 切入点">' + esc(ai.text) + (ai.kind ? '<span class="tag ' + (ai.kind === 'public' ? 'green' : 'amber') + '">' + esc(ai.kind) + '</span>' : '') + '</td>'
          + '</tr>';
      }).join('') + '</tbody></table>';
    show('ipdPhases', true);
    return true;
  }

  /* ---------------- 双评审两卡 + TR 表 + 组织分层（决策 / 执行 / 支撑） ---------------- */
  function renderReview() {
    const list = C.review || [], tr = C.trTable || [], org = C.org || [];
    if (!list.length && !tr.length && !org.length) return false;
    el('ipdReviewBody').innerHTML = list.map(function (r) {
      return '<div class="card pad ipd-rv"><div class="ipd-chain-head"><b>' + esc(r.t) + '</b><span class="tag b">' + esc(r.who) + '</span></div>'
        + '<p>' + esc(r.d) + '</p></div>';
    }).join('');
    el('ipdTrTable').innerHTML = tr.length ? '<h4 style="margin-bottom:8px">技术评审 TR1–TR6（外部公开综合口径；华为实践有扩展到 7 个 TR 的说法）</h4>'
      + '<div class="ipd-tr">' + tr.map(function (x) { return '<span class="ipd-tr-cell"><b>' + esc(x.id) + '</b>' + esc(x.t) + '</span>'; }).join('') + '</div>' : '';
    /* 组织按层分组：层名一列，成员横排一列 */
    const layers = [];
    (org || []).forEach(function (o) {
      let g = null;
      for (let i = 0; i < layers.length; i++) if (layers[i].layer === o.layer) { g = layers[i]; break; }
      if (!g) { g = { layer: o.layer, members: [] }; layers.push(g); }
      g.members.push(o);
    });
    el('ipdOrgGrid').innerHTML = layers.map(function (g) {
      return '<div class="ipd-org-layer"><b class="ipd-org-name">' + esc(g.layer) + '层</b>'
        + '<div class="ipd-org-members">' + g.members.map(function (o) {
          return '<div class="ipd-org-card"><b>' + esc(o.t) + '</b><span class="ipd-en">' + esc(o.en) + '</span><p>' + esc(o.d) + '</p></div>';
        }).join('') + '</div></div>';
    }).join('');
    show('ipdReview', !!(list.length || org.length));
    return !!(list.length || org.length);
  }

  /* ---------------- 词典：三列紧凑释义 ---------------- */
  function termQuery() {
    const q = state.q.trim().toLowerCase();
    return (C.terms || []).filter(function (t) {
      if (state.tag !== 'all' && t.tag !== state.tag) return false;
      if (!q) return true;
      return (t.term + ' ' + (t.en || '') + ' ' + t.d).toLowerCase().indexOf(q) >= 0;
    });
  }
  function renderTermTags() {
    const tally = {};
    (C.terms || []).forEach(function (t) { tally[t.tag] = (tally[t.tag] || 0) + 1; });
    const pairs = [['all', '全部', (C.terms || []).length]].concat(Object.keys(tally).map(function (k) { return [k, tagTitle(k), tally[k]]; }));
    el('ipdTermTags').innerHTML = '<span class="cs-fgrp"><span class="cs-fl">分类</span>' + pairs.map(function (p) {
      return '<button type="button" class="chip' + (state.tag === p[0] ? ' active' : '') + '" data-itag="' + esc(p[0]) + '">' + esc(p[1]) + '<span class="c">' + p[2] + '</span></button>';
    }).join('') + '</span>';
  }
  function renderTerms() {
    const list = termQuery();
    el('ipdTermCount').textContent = list.length + ' / ' + (C.terms || []).length + ' 条';
    el('ipdTermGrid').innerHTML = list.length ? list.map(function (t) {
      return '<div class="ipd-term"><div class="ipd-term-h"><b>' + esc(t.term) + '</b><span class="ipd-en">' + esc(t.en || '') + '</span><span class="tag">' + esc(tagTitle(t.tag)) + '</span></div>'
        + '<p>' + esc(t.d) + '</p></div>';
    }).join('') : '<div class="note">没有匹配的术语。</div>';
  }
  function renderTermsSection() {
    if (!(C.terms || []).length) return false;
    renderTermTags();
    renderTerms();
    show('ipdTerms', true);
    return true;
  }

  /* ---------------- 适用性：适合 / 要裁 左右分栏 ---------------- */
  function renderFit() {
    const list = C.fit || [];
    if (!list.length) return false;
    const col = function (kind, t) {
      const items = list.filter(function (f) { return f.kind === kind; });
      if (!items.length) return '';
      return '<div class="ipd-fit-col ' + kind + '"><h4>' + t + '</h4>' + items.map(function (f) {
        return '<div class="ipd-fit-item"><b>' + esc(f.t) + '</b><p>' + esc(f.d) + '</p></div>';
      }).join('') + '</div>';
    };
    el('ipdFitBody').innerHTML = col('pro', '什么时候用') + col('con', '什么时候裁');
    show('ipdFit', true);
    return true;
  }

  /* ---------------- 案例：行式（公司列 + 内容列） ---------------- */
  function renderCases() {
    const list = (C.cases || []).filter(function (k) { return !isDemo() || k.scope !== 'intranet'; });
    if (!(C.cases || []).length) return false;
    el('ipdCaseGrid').innerHTML = list.map(function (k) {
      const links = (k.links || []).filter(function (l) { return !isDemo() || k.scope !== 'intranet'; });
      return '<div class="ipd-case-row"><b class="ipd-case-co">' + esc(k.co)
        + (k.scope === 'intranet' ? '<span class="tag blue">内网口径</span>' : '<span class="tag green">公开</span>') + '</b>'
        + '<div class="ipd-case-main"><h4>' + esc(k.title) + '</h4><p>' + esc(k.d) + '</p>'
        + '<ul class="ipd-facts">' + (k.facts || []).map(function (f) { return '<li>' + esc(f) + '</li>'; }).join('') + '</ul>'
        + (links.length ? '<div class="ipd-links">' + links.map(function (l) {
          return '<a href="' + esc(S.safeUrl(l.url)) + '" target="_blank" rel="noopener">' + esc(l.label) + ' ↗</a>';
        }).join('') + '</div>' : '') + '</div></div>';
    }).join('');
    show('ipdCases', true);
    return true;
  }

  /* ---------------- AI×IPD 切入地图：行式（段名列 + 切入点列） ---------------- */
  function renderAi() {
    const list = C.aiMap || [];
    if (!list.length) return false;
    el('ipdAiGrid').innerHTML = list.map(function (a) {
      return '<div class="ipd-ai-row"><b class="ipd-ai-stage">' + esc(a.t) + '</b>'
        + '<ul class="ipd-ai-points">' + (a.points || []).map(function (p) {
          return '<li><b>' + esc(p.t) + (p.kind === 'public' ? '<span class="tag green">公开</span>' : '<span class="tag amber">观点</span>') + '</b><span>' + esc(p.d) + '</span></li>';
        }).join('') + '</ul></div>';
    }).join('');
    show('ipdAi', true);
    return true;
  }

  /* ---------------- 来源索引：紧凑行 ---------------- */
  function renderSources() {
    const demo = isDemo();
    const list = (C.sources || []).filter(function (s) { return !demo || s.access !== 'intranet'; });
    if (!(C.sources || []).length) return false;
    el('ipdSrcCount').textContent = demo
      ? '演示模式：' + list.length + ' / ' + (C.sources || []).length + ' 条（内网来源隐藏）'
      : list.length + ' 条 · 内网 ' + list.filter(function (s) { return s.access === 'intranet'; }).length + ' / 公开 ' + list.filter(function (s) { return s.access === 'public'; }).length;
    const WHERE_T = { ata: 'ATA', web: '外部公开' };
    el('ipdSrcBody').innerHTML = '<div class="ipd-src-list">' + list.map(function (s) {
      return '<div class="ipd-src-row"><span class="tag ' + (s.access === 'intranet' ? 'blue' : 'green') + '">' + esc(WHERE_T[s.where] || s.where) + '</span>'
        + '<div class="ipd-src-main"><b>' + esc(s.title) + '</b>'
        + '<span class="dim">' + esc(s.author || '') + (s.date ? ' · ' + esc(s.date) : '') + (s.hits ? ' · ' + s.hits + ' 阅' : '') + (s.note ? ' · ' + esc(s.note) : '') + '</span></div>'
        + '<a class="rfbtn" href="' + esc(S.safeUrl(s.url)) + '" target="_blank" rel="noopener">打开 ↗</a>'
        + '</div>';
    }).join('') + '</div>';
    show('ipdSources', true);
    return true;
  }

  function renderAll() {
    const ok = C.status === 'ok';
    /* 逐段渲染，不能短路：some() 会在第一段 true 时停下，后面的段落根本不跑 */
    let any = false;
    if (ok) [renderLead, renderTimeline, renderChain, renderPhases, renderReview,
      renderTermsSection, renderFit, renderCases, renderAi, renderSources]
      .forEach(function (fn) { if (fn()) any = true; });
    show('blkIpdEmpty', !any);
  }

  /* ---------------- 交互 ---------------- */
  function bind() {
    document.addEventListener('click', function (e) {
      const chip = e.target.closest('[data-itag]');
      if (chip) { state.tag = chip.dataset.itag; renderTermTags(); renderTerms(); return; }
    });
    el('ipd-q').addEventListener('input', function (e) { state.q = e.target.value; renderTerms(); });
    /* 演示模式随时切换（按钮 / Shift+D）：内网来源与链接按新口径重渲染 */
    if (window.MutationObserver) {
      new MutationObserver(function () { renderAll(); })
        .observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    }
  }

  S.boot(function () {
    renderAll();
    if (C.status !== 'ok') {
      /* 未配置：只显示空态指引，不渲染 Tab 条与面板容器 */
      el('ipdPanels').hidden = true;
      const bar = document.querySelector('#ipdRoot > .ptabs');
      if (bar) bar.hidden = true;
      return;
    }
    bind();
    /* 五 Tab 收口：页签吸顶（知识资产域整段滚动），Tab 状态 persist 记忆；总览默认回答「IPD 是什么」 */
    S.panelTabs('#ipdRoot', { persist: 'ipd', onChange: function () {} });
  });
})();
