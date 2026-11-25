/* Open Workbench · 关系全景装配层（dingtalk.html「关系全景」Tab）
 * 数据：本体生效图单源（data/ontology_effective.js）→ OW_GRAPH_MODEL.starView 业务核（无群层）。
 * 渲染：左右栏由本文件拼装，中央星图统一交 OW_ONGRAPH（force 布局）。
 * 口径：协作人只连「我」；触达未入管线的客户只进右栏；客户节点可点击打开画像抽屉。 */
(function () {
  'use strict';
  const S = window.SA, GM = window.OW_GRAPH_MODEL, esc = S.esc;
  const BASIS_LABEL = { fact: '事实', confirmed: '人工确认', aligned: '对齐', inferred: '名称推断' };
  const VERDICT_CLS = { '达成': 'green', '推进中': 'blue', '部分达成': 'amber', '风险': 'red' };
  const LINK_LEN = { own: 86, col: 96, lead: 120, direct: 150 };
  const RING_FRAC = { col: 0.42, be: 0.60, direct: 0.74, cust: 0.86 };
  const dn = (s) => (S && S.demoText ? S.demoText(s) : s);

  function fmtWan(w) { w = Number(w) || 0; return w >= 10000 ? (Math.round(w / 100) / 100) + '亿' : (w % 1 ? w.toFixed(1) : String(w)) + '万'; }
  function thou(n) { return String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function dayShort(d) { const m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(String(d || '')); return m ? m[2] + '-' + m[3] : ''; }
  function tags(list, cls) { return (list || []).map(t => '<span class="tag ' + (cls || 'blue') + '">' + esc(t) + '</span>').join(''); }

  /* ---------------- 左栏：身份 / 组织链 / OKR ---------------- */
  function railLeft(v) {
    const me = v.me;
    const krSum = me.okr.reduce((s, o) => s + (o.kr || 0), 0);
    const chain = me.deptChain.map(d => '<div class="dstep">' + esc(d.t) + '</div>').join('');
    const okr = me.okr.map(o =>
      '<div class="okr-o"><span class="onum">' + esc(o.id || '') + '</span><span>' + esc(o.title) + '</span></div>'
      + (o.progress > 0 ? '<div class="okr-bar"><i style="width:' + Math.min(100, o.progress) + '%"></i></div>' : '')
    ).join('');
    const verdicts = me.verdicts.map(x => '<span class="tag ' + (VERDICT_CLS[x.label] || 'tbd') + '">' + esc(x.label) + ' ' + x.count + '</span>').join('');
    return '<aside class="rel-side">'
      + '<div class="rcard rel-id"><div class="idhead">' + S.avatarHtml({ avatar: me.avatar, nick: me.name }, 44)
      + '<div><div class="idname">' + esc(me.name) + '</div><div class="idjob">' + esc(me.job || me.fullName || '') + '</div></div></div>'
      + '<div class="idmeta"><span class="tag b">' + esc(me.deptChain.length ? me.deptChain[me.deptChain.length - 1].t : 'SA') + '</span>'
      + '<span class="tag blue">' + v.stats.cust + ' 客户</span><span class="tag purple">' + v.stats.col + ' 协作人</span></div></div>'
      + (chain ? '<div class="rcard"><h4>组织链</h4><div class="deptchain">' + chain + '</div></div>' : '')
      + (okr || verdicts ? '<div class="rcard"><h4>OKR 对齐<span class="h4n">' + me.okr.length + ' 目标' + (krSum ? ' · ' + krSum + ' KR' : '') + '</span></h4>'
        + '<div class="okr-mini">' + okr + '</div>' + (verdicts ? '<div class="idmeta" style="margin-top:9px">' + verdicts + '</div>' : '') + '</div>' : '')
      + '</aside>';
  }

  /* ---------------- 右栏：销售榜 / 触达 / 协作人 / 群与我 ---------------- */
  function railRight(v) {
    const rank = v.salesRank.slice(0, 6).map((b, i) =>
      '<div class="rankrow" data-focus="be:' + esc(b.name) + '"><span class="rkn">' + (i + 1) + '</span>'
      + '<div class="rkbody"><div class="rkname">' + esc(b.name) + '</div><div class="rksub">在管 ' + b.custs + ' 家客户</div></div>'
      + '<div class="rkval"><b>' + thou(b.wan) + '</b><span>万管线</span></div></div>').join('');
    const touches = v.touches.map(t => {
      const pending = t.basis === 'unresolved';
      const flag = pending ? '待确认' : t.basis === 'inferred' ? '推断' : '';
      const tip = pending
        ? (t.reason === 'ambiguous' ? '多个候选：' + (t.candidates || []).join('、') : '客户池/画像/管线均无此客户') + '\n在 data/entity_alias.js 登记 ECID 即确认'
        : '→ ' + t.entity + '（' + (BASIS_LABEL[t.basis] || t.basis || '') + '）' + (t.inPipe ? '' : '\n不在管线，不上星图');
      return '<div class="touchrow"' + (t.custId ? ' data-focus="' + esc(t.custId) + '"' : '') + ' data-tip="' + esc(tip) + '">'
        + '<span class="tn-dot" style="background:' + (t.inPipe ? 'var(--green)' : 'var(--line)') + '"></span>'
        + '<span class="tn-name">' + esc(t.name)
        + (flag ? ' <i style="font-style:normal;font-weight:550;color:' + (pending ? 'var(--amber)' : 'var(--ink-4)') + '">' + flag + '</i>' : '') + '</span>'
        + '<span class="tn-meta">×' + t.count + ' · ' + dayShort(t.lastAt) + '</span></div>';
    }).join('');
    const rels = v.relTop.map(p => {
      const id = focusColId(v, p.name);
      return '<div class="touchrow"' + (id ? ' data-focus="' + id + '"' : '') + '>'
        + '<span class="tn-name">' + esc(p.name) + (p.nick ? ' <i style="font-style:normal;color:var(--ink-4);font-weight:550">' + esc(p.nick) + '</i>' : '') + '</span>'
        + '<span class="tn-meta">' + esc((p.roles || []).join('/')) + (p.domain ? ' · ' + esc(p.domain) : '') + '</span></div>';
    }).join('');
    return '<aside class="rel-aside">'
      + '<div class="rcard"><h4>客户销售 · 管线榜</h4><div class="ranklist">' + (rank || '<div class="rel-note">暂无商务项目数据</div>') + '</div>'
      + (v.directCusts ? '<div class="rel-note" style="margin-top:8px">另有 ' + v.directCusts + ' 家直客由我直连 · ' + fmtWan(v.directWan) + '</div>' : '') + '</div>'
      + '<div class="rcard"><h4>近期触达<span class="h4n">台账 ' + v.stats.touch + ' 家' + (v.stats.unresolved ? ' · 待确认 ' + v.stats.unresolved : '') + '</span></h4><div class="touchlist">' + (touches || '<div class="rel-note">暂无触达台账数据</div>') + '</div></div>'
      + '<div class="rcard"><h4>协作人<span class="h4n">' + (v.stats.col ? v.stats.col + ' · 已对接 ' + v.stats.met : '未配置') + '</span></h4>'
      + '<div class="touchlist">' + (rels || '<div class="rel-note">协作关系表暂无数据（tools/aitable_relations.json），配置后随本体构建自动带上</div>') + '</div></div>'
      + imCard(v)
      + '</aside>';
  }
  function focusColId(v, name) {
    const n = v.nodes.find(x => x.kind === 'col' && x.name === name);
    return n ? n.id : '';
  }

  function imCard(v) {
    const im = v.im || {};
    const wxBad = im.sourceStatus && im.sourceStatus.wechat && im.sourceStatus.wechat.ok === false;
    const rows = (im.groups || []).map(g =>
      '<div class="touchrow"' + (g.id ? ' data-focus="' + esc(g.id) + '"' : '') + '><span class="tn-dot" style="background:' + (g.awaiting ? 'var(--amber)' : 'var(--line)') + '"></span>'
      + '<span class="tn-name">' + esc(g.name) + (g.platform === 'wechat' ? ' <i style="font-style:normal;color:var(--ink-4);font-weight:550">微信</i>' : '') + '</span>'
      + '<span class="tn-meta">' + (g.awaiting ? '@我 ' + g.awaiting + ' · ' : '') + (g.msgCount7 ? '近窗 ' + g.msgCount7 + ' 条' : (g.memberCount ? g.memberCount + ' 人' : '')) + '</span></div>').join('');
    return '<div class="rcard"><h4>群与我<span class="h4n">' + (im.groupsCount || 0) + ' 群 · ' + (im.personsCount || 0) + ' 人</span></h4>'
      + '<div class="touchlist">' + (rows || '<div class="rel-note">本体层尚无群数据（在数据源页更新「个人本体」后即见）</div>') + '</div>'
      + (wxBad ? '<div class="rel-note" style="margin-top:8px;color:#b45309">微信源未接入：' + esc(im.sourceStatus.wechat.note || '') + '</div>' : '')
      + '</div>';
  }

  /* ---------------- 悬浮卡 / 图例 ---------------- */
  function tipHtml(n) {
    if (n.kind === 'cust') {
      const go = n.drawerKey ? '<br><span style="color:var(--brand-ink);font-weight:650">点击查看客户画像 →</span>' : '';
      return '<div class="tp-h">' + esc(dn(n.fullName || n.name)) + '<span class="tag" style="background:' + n.color + ';color:#fff">' + esc(n.bucketLabel) + '</span></div>'
        + '<div class="tp-d">管线 <b>¥' + fmtWan(n.wan) + '</b> · ' + n.projects + ' 个项目 · ' + esc(n.stageName || '') + '<br>'
        + '客户销售：' + esc((n.bes || []).length ? n.bes.join('、') : '直客') + (n.touched ? '<br>台账触达 ' + n.touched + ' 次 · ' + dayShort(n.lastTouch) + (n.touchBasis === 'inferred' ? '（名称推断）' : '') : '') + go + '</div>';
    }
    if (n.kind === 'be')
      return '<div class="tp-h">' + esc(dn(n.name)) + '<span class="tag" style="background:' + n.color + ';color:#fff">客户销售</span></div>'
        + '<div class="tp-d">在管 <b>' + n.custs + '</b> 家客户 · 管线 <b>¥' + fmtWan(n.wan) + '</b></div>';
    if (n.kind === 'group')
      return '<div class="tp-h">' + esc(dn(n.name)) + '<span class="tag" style="background:' + n.color + ';color:#fff">' + (n.data.platform === 'wechat' ? '微信群' : '钉钉群') + '</span></div>'
        + '<div class="tp-d">' + (n.data.awaiting ? '<b>@我待回 ' + n.data.awaiting + '</b> · ' : '')
        + (n.data.msgCount7 ? '近窗 ' + n.data.msgCount7 + ' 条 · ' : '') + (n.data.memberCount ? n.data.memberCount + ' 人' : '')
        + ((n.data.custKeys || []).length ? '<br>客户：' + esc((n.data.custKeys || []).map(dn).join('/')) : '') + '</div>';
    return '<div class="tp-h">' + esc(dn(n.name)) + (n.nick ? ' <i style="font-style:normal;color:var(--ink-4)">' + esc(n.nick) + '</i>' : '')
      + (n.met ? '<span class="tag green">已对接</span>' : '') + '</div>'
      + '<div class="tp-d">' + tags(n.roles) + (n.domain ? '<br>' + esc(n.domain) : '') + '</div>';
  }

  function legendHtml(v) {
    return v.buckets.map(x => '<span class="lg"><i style="background:' + x.color + '"></i>' + esc(x.label) + '</span>').join('')
      + '<span class="lg"><i style="background:#0f766e"></i>客户销售</span>'
      + '<span class="lg"><i style="background:#334155"></i>协作人·已对接</span>'
      + '<span class="lg"><i style="background:#b6c2d4"></i>协作人</span>'
      + '<span class="lg"><i style="background:transparent;box-shadow:0 0 0 1.5px var(--green)"></i>近期触达</span>';
  }

  /* ---------------- 挂载 ---------------- */
  function mount() {
    const root = document.getElementById('relRoot');
    if (!root || root.dataset.mounted) return;
    root.dataset.mounted = '1';
    const eff = window.__ONTOLOGY_EFFECTIVE__;
    const v = eff ? GM.starView(eff) : { ok: false, missing: ['ontology'] };
    if (!v.ok) {
      root.innerHTML = '<section class="rel-stage"><div class="rel-canvas"><div class="rel-empty">本体生效图未就绪，关系数据不可用。<br>'
        + '到<a href="datasource.html">数据源页</a>更新「个人本体」后回到本页即见。</div></div></section>';
      return;
    }
    /* 生效图名字可能来自钉钉快照之外的源（微信群等）：喂进演示词典，否则 dn() 漏真名 */
    if (S.demoLearn) {
      const names = [];
      (Array.isArray(eff.objects) ? eff.objects : Object.keys(eff.objects || {}).map(k => eff.objects[k]))
        .forEach(function (o) {
          if (!o || o.type === 'person') return;
          if (o.name) names.push(o.name);
          (o.aliases || []).forEach(function (a) { if (a) names.push(a); });
        });
      if (names.length) S.demoLearn(names);
    }
    root.innerHTML = railLeft(v) + '<div id="relMount" style="min-width:0;min-height:0;display:flex"></div>' + railRight(v);
    const sub = v.stats.cust + ' 家客户 · 管线 ' + fmtWan(v.stats.pipelineWan) + ' · 客户销售 ' + v.stats.be + ' · 协作人 ' + v.stats.col + '（已对接 ' + v.stats.met + '）'
      + (v.stats.unresolved ? ' · 待确认 ' + v.stats.unresolved : '');
    const filters = [{ id: 'cust', label: '客户', count: v.stats.cust, enabled: true, match: n => n.kind === 'cust' || n.kind === 'be' }]
      .concat(v.roleChips.map(c => ({
        id: 'role:' + c.role, label: c.role, count: c.count, enabled: true,
        match: n => n.kind !== 'cust' && n.kind !== 'be' && (n.roles || []).indexOf(c.role) >= 0
      })));
    window.OW_ONGRAPH.mount(document.getElementById('relMount'), {
      layout: 'force', view: { nodes: v.nodes, links: v.links }, centerId: 'me',
      ringFrac: RING_FRAC, linkLen: LINK_LEN,
      toolbar: '<span class="rt-title">关系全景<span class="ti" tabindex="0" aria-label="关系全景口径" data-tip-html="#tip-rel-lead"></span></span>'
        + '<span class="rt-sub">' + esc(sub) + '</span>'
        + '<div id="tip-rel-lead" hidden>「我」居中：内环为<b>协作人</b>（钉钉 AI 表格协作关系表，只连我、不与客户连线），中环为<b>客户销售</b>，外环为<b>客户</b>——点大小按管线金额、颜色按推进阶段、绿圈为台账近期有触达。悬停看关系卡与关联高亮，客户节点点击打开画像抽屉；节点可拖拽，松手自动回稳。全量关系探索（含钉钉群/微信群层）在<b>本体管理 → 关系图谱</b>。<br>口径：客户以 ECID 归一；台账触达按「人工别名 → 画像/客户池精确对齐 → 名称唯一推断」连回，多候选或无候选标<b>待确认</b>、不上星图，在 data/entity_alias.js 登记即确认。</div>',
      tipHtml: tipHtml,
      onNodeClick: function (n) {
        if (n.kind === 'cust' && n.drawerKey && S.openCust) S.openCust(n.drawerKey);
      },
      filters: filters,
      legend: legendHtml(v)
    });
    root.querySelectorAll('[data-focus]').forEach(row => {
      row.addEventListener('pointerenter', function () { window.OW_ONGRAPH.focus(row.dataset.focus); });
      row.addEventListener('pointerleave', function () { window.OW_ONGRAPH.blur(); });
    });
  }

  window.OW_REL = { mount: mount };
})();
