/* 团队管理：钉钉日志收件箱（我能看到的团队周报/日报）→ AI 整体判断 + SA / BTE / 其他成员进展 + 原始周报浏览。
 * 数据面 data/team.js（npm run refresh · team 组）；角色归类消费协作关系表快照（relations.js）。
 * 页级 Tab（core.js panelTabs · persist 'team'）：整体判断 / SA / BTE / 其他 / 原始周报；空数据 Tab 自动隐藏。 */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc;
  const T = window.__TEAM__ || { status: 'unconfigured' };
  const REPORTS = Array.isArray(T.reports) ? T.reports : [];
  const PEOPLE = Array.isArray(T.people) ? T.people : [];
  const AI = T._ai || null;
  const KIND_CN = { daily: '日报', weekly: '周报', other: '日志' };
  const KIND_CLS = { daily: 'blue', weekly: 'purple', other: '' };
  const HL_CLS = { 交付: 'green', 商机: 'amber', 风险: 'red', 协同: 'blue', 其他: '' };
  const CLS_CN = { sa: 'SA', bte: 'BTE', tl: 'TL', other: '其他' };
  const state = { kind: 'all', q: '' };
  let TABS = null;   /* core.js panelTabs 句柄：整体判断 / sa / bte / other / raw 五面板 */

  function day(s) { return s ? String(s).slice(5, 10).replace('-', '/') : '—'; }
  function stamp(s) { const d = s ? new Date(s) : null; return d && !isNaN(d) ? d.toLocaleString('zh-CN', { hour12: false }).slice(0, 16) : '—'; }
  function unconfigured() { return T.status === 'unconfigured' || (!T._fetchedAt && !REPORTS.length); }
  function hlTag(h) {
    const k = h.kind && HL_CLS[h.kind] != null ? '<span class="tag ' + HL_CLS[h.kind] + '">' + esc(h.kind) + '</span>' : '';
    const imp = h.important ? '<span class="tag red">需关注</span>' : '';
    return k + imp;
  }
  function custChip(name) {
    if (!name) return '';
    return S.atom.custChip(name, { plain: true });
  }
  function roleTags(p) {
    return (p.roles || []).map(function (r) { return '<span class="tag">' + esc(r) + '</span>'; }).join('');
  }

  /* ---------------- 新鲜度 ---------------- */
  function renderFresh() {
    if (unconfigured()) { S.setFresh([{ label: '团队周报', bad: true, hint: '未接入 · 见页面配置指引' }]); return; }
    const deg = T.status === 'degraded';
    S.setFresh([{
      label: '团队周报 ' + REPORTS.length + ' 篇', fetchedAt: T._fetchedAt, warnMs: 26 * 3600000, bad: deg,
      note: deg ? (T.note || '部分数据 · 沿用已取内容') : '',
      hint: 'npm run refresh --only team · 钉钉日志收件箱（回看 ' + (T.days || 14) + ' 天）'
    }]);
  }

  /* ---------------- 未配置 / 空窗口 ---------------- */
  function renderNote() {
    const el = document.getElementById('tmNote');
    if (unconfigured()) {
      el.innerHTML = '<div class="card pad tm-setup"><b>团队周报尚未接入</b>'
        + '<ol><li>确认本机钉钉 CLI 已授权：<code>dws auth login</code>（健康页 CLI 登录态应显示钉钉 DWS 正常）</li>'
        + '<li>确认你在钉钉「日志」应用里是团队成员的<b>收件人</b>（能收到他们的日报/周报）</li>'
        + '<li>终端运行 <code>npm run refresh --only team</code>（或等整点自动刷新），回到本页</li>'
        + '<li>可选：复制 <code>tools/team_watch.json.example</code> 为 <code>tools/team_watch.json</code> 调整回看窗口与素材预算</li></ol>'
        + '<p class="hint" style="margin-top:8px">协作关系表（tools/aitable_relations.json）配置后，成员会按 roles 精确归类 SA / BTE；未配置时按日志部门名兜底。</p></div>';
      document.getElementById('tmRoot').hidden = true;
      return false;
    }
    if (!REPORTS.length) {
      el.innerHTML = '<div class="card pad tm-setup"><b>回看窗口（' + esc(T.days || 14) + ' 天）内没有收到团队成员日志</b>'
        + '<p class="hint" style="margin-top:6px">可能原因：成员尚未提交 / 你不是其日志收件人 / 窗口太短（可在 tools/team_watch.json 调大 days，上限 20 天）。</p></div>';
      document.getElementById('tmRoot').hidden = true;
      return false;
    }
    el.innerHTML = T.status === 'degraded' && T.note
      ? '<div class="note" style="margin-top:12px"><b>部分数据：</b>' + esc(T.note) + '</div>' : '';
    document.getElementById('tmRoot').hidden = false;
    return true;
  }

  /* ---------------- KPI 条 ---------------- */
  function kpi(n, l, s) { return '<span class="dt-k" tabindex="0" data-tip="' + esc(l + '：' + s) + '"><b>' + n + '</b>' + esc(l) + '</span>'; }
  function renderKpis() {
    const st = T.stats || {};
    const k = st.kinds || {};
    document.getElementById('tmKpis').innerHTML = [
      kpi(REPORTS.length, '篇周报', '回看 ' + (T.days || 14) + ' 天（' + day(T.windowStart) + ' – ' + day(T.windowEnd) + '）'),
      kpi(PEOPLE.length, '名成员', '按发送人去重 · SA ' + PEOPLE.filter(function (p) { return p.cls === 'sa'; }).length
        + ' · BTE ' + PEOPLE.filter(function (p) { return p.cls === 'bte'; }).length),
      kpi(k.daily || 0, '日报', '模板含「日报/日志」'),
      kpi(k.weekly || 0, '周报', '模板含「周报/双周」'),
      kpi(AI ? (AI.highlights || []).length : 0, '条进展', AI ? 'AI 从周报提炼，重要项已置顶' : '无 AI 判定')
    ].join('');
  }

  /* ---------------- 整体判断 ---------------- */
  function renderVerdict() {
    const box = document.getElementById('blkVerdict');
    const on = !!AI;
    if (TABS) TABS.show('verdict', on); else box.hidden = !on;
    if (!AI) return;
    document.getElementById('tmAiTag').outerHTML = '<span class="qcnt" id="tmAiTag">'
      + (AI.stale ? '<span class="tag amber" title="模型不可用或判定失败，以下为上一期素材的判定">上期判定</span>' : '<span class="tag green">AI 判定</span>') + '</span>';
    document.getElementById('tmVerdictMeta').textContent =
      '素材 ' + (T.stats && T.stats.reports || REPORTS.length) + ' 篇 · 判定于 ' + stamp(AI.at)
      + (AI.model ? ' · ' + AI.model : '') + (AI.stale && T.note ? ' · ' + T.note : '');
    document.getElementById('tmOverall').textContent = AI.overall || '（本期判定为空）';
    document.getElementById('tmFocus').innerHTML = (AI.focus || []).map(function (f, i) {
      return '<div class="tm-fw"><span class="b">' + (i + 1) + '.</span><div><b>' + esc(f.title) + '</b>'
        + (f.why ? '<span class="w"> — ' + esc(f.why) + '</span>' : '')
        + (f.names && f.names.length ? '<div class="tm-meta">' + f.names.map(function (n) { return '<span class="tag">' + esc(n) + '</span>'; }).join('') + '</div>' : '')
        + '</div></div>';
    }).join('');
  }

  /* ---------------- 成员进展三列 ---------------- */
  /* AI highlights 按 name 归到人（先精确后包含）；未匹配的进「其他成员」区尾部的未识别清单 */
  function matchHighlights() {
    const byName = new Map();
    (AI && AI.highlights || []).forEach(function (h) {
      let p = PEOPLE.find(function (x) { return x.name === h.name; });
      if (!p && h.name) p = PEOPLE.find(function (x) { return x.name && (x.name.indexOf(h.name) >= 0 || h.name.indexOf(x.name) >= 0); });
      if (p) { if (!byName.has(p.name)) byName.set(p.name, []); byName.get(p.name).push(h); }
      else { if (!byName.has('§' + h.name)) byName.set('§' + h.name, []); byName.get('§' + h.name).push(h); }
    });
    return byName;
  }
  function personBlock(p, hls) {
    const head = '<div class="tm-r1"><b>' + esc(p.name) + '</b>' + roleTags(p)
      + (p.domain ? '<span class="dm">' + esc(p.domain) + '</span>' : '')
      + (p.fromLedger ? '' : '<span class="tag tbd" title="未命中协作关系表，按日志部门名归类">兜底</span>')
      + '<span class="dm">' + p.count + ' 篇 · 最近 ' + day(p.lastAt) + '</span></div>';
    const lines = (hls || []).map(function (h) {
      return '<div class="tm-row"><div class="tm-meta" style="margin:0">' + hlTag(h) + (h.at ? '<span>' + esc(h.at.slice(5)) + '</span>' : '') + '</div>'
        + '<div class="tm-txt hl">' + custChip(h.cust) + ' ' + esc(h.text) + '</div></div>';
    }).join('');
    const fallback = (hls && hls.length) ? '' :
      '<div class="tm-none">本期无 AI 提炼要点 · 最近一篇「' + esc((REPORTS.find(function (r) { return r.sender === p.name; }) || {}).title || '—') + '」' + day(p.lastAt) + '</div>';
    return '<div class="card pad" style="margin-bottom:10px">' + head + lines + fallback + '</div>';
  }
  function unmatchedBlock(byName) {
    const rows = [...byName.entries()].filter(function (e) { return e[0].charAt(0) === '§'; });
    if (!rows.length) return '';
    return rows.map(function (e) {
      const name = e[0].slice(1);
      return e[1].map(function (h) {
        return '<div class="tm-row"><div class="tm-r1"><b>' + esc(name) + '</b><span class="tag tbd" title="未进协作关系表，无法归类 SA / BTE">未归类</span></div>'
          + '<div class="tm-txt hl">' + custChip(h.cust) + ' ' + esc(h.text) + '</div>'
          + '<div class="tm-meta">' + hlTag(h) + (h.at ? '<span>' + esc(h.at.slice(5)) + '</span>' : '') + '</div></div>';
      }).join('');
    }).join('');
  }
  function renderPeople() {
    const byName = matchHighlights();
    const groups = { sa: [], bte: [], other: [] };
    PEOPLE.forEach(function (p) { (groups[p.cls === 'tl' ? 'other' : p.cls] || groups.other).push(p); });
    const sect = function (id, list, extra) {
      const box = document.getElementById(id === 'sa' ? 'blkSa' : id === 'bte' ? 'blkBte' : 'blkOther');
      const rows = document.getElementById('tm' + id.charAt(0).toUpperCase() + id.slice(1) + 'Rows');
      const html = list.map(function (p) { return personBlock(p, byName.get(p.name)); }).join('') + (id === 'other' ? extra || '' : '');
      if (TABS) TABS.show(id, !!html); else box.hidden = !html;
      rows.innerHTML = html;
      return list.length;
    };
    document.getElementById('tmSaCount').textContent = groups.sa.length + ' 人';
    document.getElementById('tmBteCount').textContent = groups.bte.length + ' 人';
    document.getElementById('tmOtherCount').textContent = groups.other.length + ' 人';
    sect('sa', groups.sa);
    sect('bte', groups.bte);
    sect('other', groups.other, unmatchedBlock(byName));
  }

  /* ---------------- 原始周报浏览 ---------------- */
  function secHtml(r) {
    return (r.sections || []).map(function (s) {
      return '<div class="tm-sec"><div class="k">' + esc(s.key) + '</div><div class="v">' + esc(s.value) + '</div></div>';
    }).join('') || '<div class="tm-none">（无正文）</div>';
  }
  function filteredReports() {
    const q = state.q.trim().toLowerCase();
    return REPORTS.filter(function (r) {
      if (state.kind !== 'all' && r.kind !== state.kind) return false;
      if (!q) return true;
      return (r.sender + ' ' + r.title + ' ' + (r.sections || []).map(function (s) { return s.value; }).join(' '))
        .toLowerCase().indexOf(q) >= 0;
    });
  }
  function renderRaw() {
    const list = filteredReports();
    document.getElementById('tmRawCount').textContent = list.length + ' 篇';
    const st = T.stats || {};
    const k = st.kinds || {};
    document.getElementById('tmKindChips').innerHTML = [['all', '全部', REPORTS.length], ['daily', '日报', k.daily || 0], ['weekly', '周报', k.weekly || 0], ['other', '其他', k.other || 0]]
      .map(function (c) {
        return '<button type="button" class="tm-chip' + (state.kind === c[0] ? ' on' : '') + '" data-kind="' + c[0] + '">'
          + esc(c[1]) + ' ' + c[2] + '</button>';
      }).join('');
    const byPerson = new Map();
    list.forEach(function (r) {
      if (!byPerson.has(r.sender)) byPerson.set(r.sender, []);
      byPerson.get(r.sender).push(r);
    });
    const peopleOrder = PEOPLE.map(function (p) { return p.name; });
    const names = [...byPerson.keys()].sort(function (a, b) {
      const ia = peopleOrder.indexOf(a), ib = peopleOrder.indexOf(b);
      return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || a.localeCompare(b, 'zh');
    });
    document.getElementById('tmRawMeta').textContent = names.length + ' 人 · 按人折叠 · 点击单篇展开正文' + (state.q ? ' · 搜索命中自动展开' : '');
    document.getElementById('tmRaw').innerHTML = names.map(function (name) {
      const rs = byPerson.get(name);
      const p = PEOPLE.find(function (x) { return x.name === name; });
      const open = state.q ? ' open' : '';
      return '<details class="tm-p"' + open + '><summary>' + esc(name)
        + (p && p.cls !== 'other' ? '<span class="tag ' + (p.cls === 'sa' ? 'green' : 'blue') + '">' + CLS_CN[p.cls] + '</span>' : '')
        + (p && p.domain ? '<span class="dm" style="font-weight:400;color:var(--ink-4);font-size:var(--fs-sub)">' + esc(p.domain) + '</span>' : '')
        + '<span class="cnt">' + rs.length + ' 篇 · 最近 ' + day(rs[0].at) + '</span></summary>'
        + '<div class="tm-reports">' + rs.map(function (r) {
          return '<details class="tm-r"><summary><span class="tag ' + (KIND_CLS[r.kind] || '') + '">' + (KIND_CN[r.kind] || r.kind) + '</span>'
            + '<span>' + esc(stamp(r.at)) + '</span><b style="font-weight:600">' + esc(r.title) + '</b>'
            + (r.dept ? '<span class="dm" style="color:var(--ink-4)">' + esc(r.dept) + '</span>' : '') + '</summary>'
            + secHtml(r) + '</details>';
        }).join('') + '</div></details>';
    }).join('') || '<div class="card pad tm-none">没有匹配的周报。</div>';
  }

  S.boot(function () {
    if (!renderNote()) { renderFresh(); return; }
    renderFresh();
    TABS = S.panelTabs('#tmRoot', { persist: 'team' });
    renderKpis();
    renderVerdict();
    renderPeople();
    renderRaw();
    document.getElementById('tmKindChips').addEventListener('click', function (ev) {
      const b = ev.target.closest ? ev.target.closest('button[data-kind]') : null;
      if (!b) return;
      state.kind = b.dataset.kind;
      renderRaw();
    });
    let tmr = null;
    document.getElementById('tmQ').addEventListener('input', function () {
      clearTimeout(tmr);
      tmr = setTimeout(function () { state.q = document.getElementById('tmQ').value || ''; renderRaw(); }, 160);
    });
  });
})();
