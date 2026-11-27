/* 微信办公：群聊 / 与我有关 / @我待办 / 关系图谱
 * 数据源 data/wechat.js —— 由 tools/wxkey/build.js 从本机微信解密库产出（全程本地、不联网）。
 * 口径：@我 = 消息 source 的 atuserlist 含我的 wxid；免打扰群同样计入（本机 109/112 群设了免打扰，
 * 所以不走系统通知）。群→客户绑定：confirmed 人工 / matched 群名自动推断 / pending 待确认。 */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc;
  let TABS = null, BRIDGE_ON = false, META = null, STATE = null;
  const ST = {
    ledger: { scope: 'related', cust: '', q: '', sort: 'at' },
    mine: { kind: 'all', days: 30, q: '' },
    waker: { kind: 'all', bound: false, q: '' },
    graph: { cust: '', people: 40, scope: 'related' }
  };
  const EXPANDED = {};

  function D() {
    const v = window.__SA_WECHAT__;
    /* .example 占位没有 updatedAt：按「未生成」处理，别把空模板渲染成"没有微信数据" */
    return (v && v.updatedAt && Array.isArray(v.groups)) ? v : null;
  }
  function ago(ts) {
    if (!ts) return '—';
    const s = Math.floor(Date.now() / 1000) - Number(ts);
    if (s < 60) return '刚刚';
    if (s < 3600) return Math.floor(s / 60) + ' 分钟前';
    if (s < 86400) return Math.floor(s / 3600) + ' 小时前';
    if (s < 86400 * 30) return Math.floor(s / 86400) + ' 天前';
    const d = new Date(Number(ts) * 1000);
    return (d.getMonth() + 1) + '/' + d.getDate();
  }
  function dayOf(ts) {
    if (!ts) return '—';
    const d = new Date(Number(ts) * 1000);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
      + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }
  function n(v) { return Number(v || 0); }

  /* 客户绑定徽标：confirmed 绿（人工）/ matched 蓝（自动）/ pending 灰（待确认） */
  function custPills(g) {
    const keys = (g && g.custKeys) || [];
    if (!keys.length) return '<span class="tag tbd" data-tip="群名未命中客户名单，需人工判定">待确认</span>';
    const cls = g.customerStatus === 'confirmed' ? 'green' : 'blue';
    const tip = g.customerStatus === 'confirmed' ? '人工绑定（tools/wechat_groups.json）' : '群名自动命中客户名单/别名';
    return keys.map(function (k) { return '<span class="tag ' + cls + '" data-tip="' + esc(tip) + '">' + esc(k) + '</span>'; }).join('');
  }
  function urgPill(u) {
    const m = { high: ['red', '高'], mid: ['amber', '中'], low: ['blue', '低'], overdue: ['tbd', '过期'] };
    const x = m[u] || m.low;
    return '<span class="tag ' + x[0] + '">' + x[1] + '</span>';
  }
  function custList() {
    const d = D(); if (!d) return [];
    const set = {};
    d.groups.forEach(function (g) { (g.custKeys || []).forEach(function (k) { set[k] = (set[k] || 0) + 1; }); });
    return Object.keys(set).sort(function (a, b) { return set[b] - set[a] || (a < b ? -1 : 1); }).map(function (k) { return { k: k, c: set[k] }; });
  }
  function related(g) { return !!(g.custKeys && g.custKeys.length); }
  function active30(g) { return n(g.msg && g.msg.d30) > 0; }
  function inScope(g, scope) {
    if (scope === 'all') return true;
    if (scope === 'active') return active30(g) || related(g);
    return related(g);
  }

  /* ---------------- KPI ---------------- */
  function renderKpis() {
    const el = document.getElementById('wxKpis');
    if (!el) return;
    const d = D();
    if (!d) { el.innerHTML = ''; return; }
    const s = d.stats || {};
    const k = function (label, val, tip) {
      return '<span class="dt-k" data-tip="' + esc(tip || '') + '">' + esc(label) + '<b>' + esc(String(val)) + '</b></span>';
    };
    el.innerHTML =
      k('群', s.groups, '本机微信解密出的群会话数') +
      k('近30天活跃', s.groupsActive30, '窗口内有消息的群') +
      k('客户群', s.custBound, '已绑定客户（人工 confirmed + 自动 matched）') +
      k('@我·30天', s.atMe30, 'atuserlist 含我 wxid 的消息，近 30 天；免打扰群同样计入') +
      k('待办', s.todos, '@我 后我在该群未发言') +
      k('单聊未回', s.singleUnreplied, '最后一条不是我发的单聊') +
      k('未读', s.unread, '会话未读合计');
    const hint = document.getElementById('wxWindowHint');
    if (hint) hint.textContent = '统计窗口 · 近 ' + n(d.source && d.source.window || 90) + ' 天 · 消息 ' + n(s.messages).toLocaleString() + ' 条';
  }

  /* ---------------- 群聊列表 ---------------- */
  function ledgerFilters() {
    const el = document.getElementById('wxLedgerFilters');
    const d = D();
    if (!el || !d) return;
    const st = ST.ledger;
    const cnt = function (scope) { return d.groups.filter(function (g) { return inScope(g, scope); }).length; };
    const chip = function (id, label, c) {
      return '<button type="button" class="chip' + (st.scope === id ? ' active' : '') + '" data-scope="' + id + '">' + esc(label) + '<span class="c">' + c + '</span></button>';
    };
    const opts = custList().map(function (c) {
      return '<option value="' + esc(c.k) + '"' + (st.cust === c.k ? ' selected' : '') + '>' + esc(c.k) + '（' + c.c + '）</option>';
    }).join('');
    el.innerHTML =
      chip('related', '客户相关', cnt('related')) + chip('active', '近30天活跃', cnt('active')) + chip('all', '全部', cnt('all')) +
      '<select class="chip" id="wxCustSel"><option value="">全部客户</option>' + opts + '</select>' +
      '<select class="chip" id="wxSortSel">' +
        '<option value="at"' + (st.sort === 'at' ? ' selected' : '') + '>按 @我未回复</option>' +
        '<option value="d30"' + (st.sort === 'd30' ? ' selected' : '') + '>按近30天消息</option>' +
        '<option value="d7"' + (st.sort === 'd7' ? ' selected' : '') + '>按近7天消息</option>' +
        '<option value="last"' + (st.sort === 'last' ? ' selected' : '') + '>按最后消息</option>' +
        '<option value="atAll"' + (st.sort === 'atAll' ? ' selected' : '') + '>按 @我累计</option>' +
      '</select>' +
      '<input class="chip" id="wxQ" type="search" placeholder="搜群名 / 客户 / 群ID" value="' + esc(st.q) + '" style="min-width:200px" />' +
      (BRIDGE_ON ? '<button type="button" class="chip" id="wxRefresh" data-tip="对活容器重解密变化的库并重建本地数据（约 1 秒）">↻ 立即同步</button>' : '');
    el.querySelectorAll('[data-scope]').forEach(function (b) {
      b.addEventListener('click', function () { st.scope = b.dataset.scope; renderLedger(); ledgerFilters(); });
    });
    const cs = document.getElementById('wxCustSel');
    if (cs) cs.addEventListener('change', function () { st.cust = cs.value; renderLedger(); });
    const ss = document.getElementById('wxSortSel');
    if (ss) ss.addEventListener('change', function () { st.sort = ss.value; renderLedger(); });
    const q = document.getElementById('wxQ');
    if (q) q.addEventListener('input', function () { st.q = q.value; renderLedger(); });
    const rf = document.getElementById('wxRefresh');
    if (rf) rf.addEventListener('click', doRefresh);
  }

  function ledgerRows() {
    const d = D(), st = ST.ledger;
    const q = st.q.trim().toLowerCase();
    let rows = d.groups.filter(function (g) { return inScope(g, st.scope); });
    if (st.cust) rows = rows.filter(function (g) { return (g.custKeys || []).indexOf(st.cust) >= 0; });
    if (q) rows = rows.filter(function (g) {
      return (g.name || '').toLowerCase().indexOf(q) >= 0 || (g.id || '').toLowerCase().indexOf(q) >= 0 ||
        (g.custKeys || []).some(function (k) { return k.toLowerCase().indexOf(q) >= 0; });
    });
    const by = {
      at: function (a, b) { return (b.atMe.unreplied - a.atMe.unreplied) || (n(b.atMe.all) - n(a.atMe.all)) || (b.lastMsgAt - a.lastMsgAt); },
      d30: function (a, b) { return n(b.msg.d30) - n(a.msg.d30); },
      d7: function (a, b) { return n(b.msg.d7) - n(a.msg.d7); },
      last: function (a, b) { return n(b.lastMsgAt) - n(a.lastMsgAt); },
      atAll: function (a, b) { return n(b.atMe.all) - n(a.atMe.all); }
    };
    return rows.sort(by[st.sort] || by.at);
  }

  function bindBox(g) {
    const opts = custList().map(function (c) { return c.k; });
    const cur = (g.custKeys || []).join(', ');
    return '<div class="wx-bind">' +
      '<label>绑定客户（逗号分隔，留空即清除人工绑定回落自动推断）<br/>' +
      '<input class="chip" type="text" id="wxBind_' + esc(g.id) + '" value="' + esc(cur) + '" list="wxCustOpts" style="min-width:280px" placeholder="' + esc(opts.slice(0, 6).join(' / ')) + '" /></label>' +
      '<label>备注<br/><input class="chip" type="text" id="wxNote_' + esc(g.id) + '" value="' + esc(g.bindNote || '') + '" style="min-width:220px" placeholder="群性质，如：项目群/客户+集成商" /></label>' +
      '<div class="wx-bind-act"><button type="button" class="chip" data-save="' + esc(g.id) + '">保存绑定</button>' +
      '<span class="dim" id="wxBindMsg_' + esc(g.id) + '">' + (BRIDGE_ON ? '写入 tools/wechat_groups.json 并重建本地数据' : '需本地服务在线') + '</span></div>' +
      '<datalist id="wxCustOpts">' + opts.map(function (k) { return '<option value="' + esc(k) + '"></option>'; }).join('') + '</datalist></div>';
  }

  function detail(g) {
    const ats = (g.recentAtMe || []).slice(0, 8);
    return '<div class="wx-detail">' +
      '<div class="wx-drow"><span class="dim">群ID</span><code>' + esc(g.id) + '</code>' +
        (g.owner ? '<span class="dim">群主</span><code>' + esc(g.owner) + '</code>' : '') +
        '<span class="dim">成员</span><b>' + n(g.memberCount) + '</b>' +
        (g.muted ? '<span class="tag tbd">免打扰</span>' : '<span class="tag green">提醒开</span>') + '</div>' +
      (g.announcement ? '<div class="wx-drow"><span class="dim">群公告</span><span class="wx-ann">' + esc(g.announcement) + '</span></div>' : '') +
      '<div class="wx-drow"><span class="dim">消息</span><b>7天 ' + n(g.msg.d7) + '</b><b>30天 ' + n(g.msg.d30) + '</b><b>窗口 ' + n(g.msg.dWin) + '</b><b>累计 ' + n(g.msg.all) + '</b>' +
        '<span class="dim">活跃人数</span><b>7天 ' + n(g.senders.d7) + '</b><b>30天 ' + n(g.senders.d30) + '</b>' +
        '<span class="dim">我发言</span><b>' + n(g.mine.all) + '</b><span class="dim">最后</span><b>' + (g.mine.lastAt ? ago(g.mine.lastAt) : '从未') + '</b></div>' +
      '<div class="wx-drow"><span class="dim">最近 @我</span>' + (ats.length ? '' : '<span class="dim">窗口内无</span>') + '</div>' +
      (ats.length ? '<ul class="wx-ats">' + ats.map(function (a) {
        return '<li><span class="dim">' + esc(ago(a.t)) + '</span><b>' + esc(a.name || a.from) + '</b><span>' + esc(a.text || '') + '</span></li>';
      }).join('') + '</ul>' : '') +
      bindBox(g) + '</div>';
  }

  function renderLedger() {
    const el = document.getElementById('wxLedger');
    const d = D();
    if (!el) return;
    if (!d) { el.innerHTML = emptyHtml(); return; }
    const rows = ledgerRows();
    const hint = document.getElementById('wx-ledger-hint');
    if (hint) hint.textContent = rows.length + ' / ' + d.groups.length + ' 个群';
    if (!rows.length) { el.innerHTML = '<div class="card pad dim">当前筛选没有群——换个范围或清空搜索。</div>'; return; }
    el.innerHTML = '<div class="card"><div class="list wx-list">' + rows.map(function (g) {
      const open = !!EXPANDED[g.id];
      return '<div class="li wx-row' + (g.atMe.unreplied ? ' row-unreplied' : '') + (open ? ' open' : '') + '" data-id="' + esc(g.id) + '">' +
        (g.unread ? '<span class="dot-red" data-tip="未读 ' + n(g.unread) + ' 条"></span>' : '<span class="wx-dot"></span>') +
        '<div class="col2">' +
          '<div class="mn">' + esc(g.name || g.id) + '</div>' +
          '<div class="sub">' + custPills(g) +
            '<span class="dim">成员 ' + n(g.memberCount) + '</span>' +
            (g.muted ? '<span class="dim">· 免打扰</span>' : '') +
            '<span class="dim">· 最后 ' + esc(ago(g.lastMsgAt)) + '</span>' +
            (g.lastSummary ? '<span class="dim">· ' + esc(g.lastSummary) + '</span>' : '') + '</div>' +
        '</div>' +
        '<div class="rt">' +
          '<span class="num" data-tip="近7天消息数">' + n(g.msg.d7) + '</span>' +
          '<span class="num" data-tip="近30天消息数">' + n(g.msg.d30) + '</span>' +
          '<span class="num" data-tip="窗口内活跃人数（去重发言者）">' + n(g.senders.d30) + '人</span>' +
          (n(g.atMe.all) ? '<span class="tag ' + (g.atMe.unreplied ? 'red' : 'purple') + '" data-tip="@我 累计 ' + n(g.atMe.all) + ' 次' + (g.atMe.unreplied ? '，最后一次之后我未在该群发言' : '') + '">@我 ' + n(g.atMe.all) + (g.atMe.unreplied ? ' ·未回' : '') + '</span>' : '') +
          '<span class="dim">' + esc(ago(g.lastMsgAt)) + '</span>' +
        '</div>' +
      '</div>' + (open ? detail(g) : '');
    }).join('') + '</div></div>';

    el.querySelectorAll('.wx-row').forEach(function (row) {
      row.addEventListener('click', function (ev) {
        if (ev.target.closest('.wx-detail') || ev.target.closest('button') || ev.target.closest('input')) return;
        const id = row.dataset.id;
        EXPANDED[id] = !EXPANDED[id];
        renderLedger();
      });
    });
    el.querySelectorAll('[data-save]').forEach(function (b) {
      b.addEventListener('click', function () { saveBind(b.dataset.save); });
    });
  }

  /* ---------------- 与我有关 ---------------- */
  function mineFilters() {
    const el = document.getElementById('wxMineFilters');
    const d = D();
    if (!el || !d) return;
    const st = ST.mine;
    const all = d.mentions || [];
    const cntAt = all.filter(function (m) { return m.kind === 'at'; }).length;
    const cntS = all.filter(function (m) { return m.kind === 'single'; }).length;
    const chip = function (id, label, c) {
      return '<button type="button" class="chip' + (st.kind === id ? ' active' : '') + '" data-kind="' + id + '">' + esc(label) + '<span class="c">' + c + '</span></button>';
    };
    el.innerHTML = chip('all', '全部', all.length) + chip('at', '@我', cntAt) + chip('single', '单聊未回', cntS) +
      '<select class="chip" id="wxMineDays">' + [7, 30, 90].map(function (x) {
        return '<option value="' + x + '"' + (Number(st.days) === x ? ' selected' : '') + '>近 ' + x + ' 天</option>';
      }).join('') + '</select>' +
      '<input class="chip" id="wxMineQ" type="search" placeholder="搜群名 / 人 / 摘要" value="' + esc(st.q) + '" style="min-width:200px" />';
    el.querySelectorAll('[data-kind]').forEach(function (b) {
      b.addEventListener('click', function () { st.kind = b.dataset.kind; renderMine(); mineFilters(); });
    });
    const dd = document.getElementById('wxMineDays');
    if (dd) dd.addEventListener('change', function () { st.days = Number(dd.value); renderMine(); });
    const q = document.getElementById('wxMineQ');
    if (q) q.addEventListener('input', function () { st.q = q.value; renderMine(); });
  }

  function renderMine() {
    const el = document.getElementById('wxMine');
    const d = D();
    if (!el) return;
    if (!d) { el.innerHTML = emptyHtml(); return; }
    const st = ST.mine, q = st.q.trim().toLowerCase();
    const cutoff = Math.floor(Date.now() / 1000) - n(st.days) * 86400;
    let rows = (d.mentions || []).filter(function (m) { return n(m.t) >= cutoff; });
    if (st.kind !== 'all') rows = rows.filter(function (m) { return m.kind === st.kind; });
    if (q) rows = rows.filter(function (m) {
      return String(m.convName || '').toLowerCase().indexOf(q) >= 0 || String(m.fromName || '').toLowerCase().indexOf(q) >= 0 ||
        String(m.text || '').toLowerCase().indexOf(q) >= 0;
    });
    /* 站内定位兜底：候选单聊可能不在「与我有关」的 @我/消息明细里，
     * 用 singles 元数据补一行（只含会话名/时间/摘要，与列表已展示的口径一致） */
    if (convFocusSingle && !rows.some(function (m) { return String(m.convId || '') === convFocusSingle.id; })) {
      rows = [{
        convId: convFocusSingle.id, convName: convFocusSingle.name || convFocusSingle.id,
        kind: 'single', focusOnly: true, fromName: '最后消息',
        text: convFocusSingle.lastSummary || '', t: convFocusSingle.lastMsgAt,
        unread: convFocusSingle.unread, custKeys: []
      }].concat(rows);
    }
    const hint = document.getElementById('wx-mine-hint');
    if (hint) hint.textContent = rows.length + ' 条 · 近 ' + st.days + ' 天';
    if (!rows.length) { el.innerHTML = '<div class="card pad dim">这个窗口内没有需要你看一眼的消息。</div>'; return; }
    let lastDay = '';
    const items = rows.slice(0, 400).map(function (m) {
      const day = dayOf(m.t).slice(0, 10);
      const head = day !== lastDay ? '<div class="wx-daysep">' + esc(day) + '</div>' : '';
      lastDay = day;
      return head + '<div class="li wx-row" data-id="' + esc(m.convId) + '">' +
        (m.unread ? '<span class="dot-red" data-tip="该会话仍有未读"></span>' : '<span class="wx-dot"></span>') +
        '<div class="col2">' +
          '<div class="mn">' + (m.focusOnly ? '<span class="tag blue">单聊</span> ' : m.kind === 'at' ? '<span class="tag purple">@我</span> ' : '<span class="tag amber">单聊未回</span> ') +
            esc(m.convName || m.convId) + '</div>' +
          '<div class="sub"><b>' + esc(m.fromName || m.from || '') + '</b><span>' + esc(m.text || '') + '</span></div>' +
        '</div>' +
        '<div class="rt">' + (m.custKeys || []).map(function (k) { return '<span class="tag green">' + esc(k) + '</span>'; }).join('') +
          '<span class="dim" data-tip="' + esc(dayOf(m.t)) + '">' + esc(ago(m.t)) + '</span></div>' +
      '</div>';
    }).join('');
    el.innerHTML = '<div class="card"><div class="list wx-list">' + items + '</div></div>';
  }

  /* ---------------- @我待办 ---------------- */
  function renderTodos() {
    const el = document.getElementById('wxTodos');
    const d = D();
    if (!el) return;
    if (!d) { el.innerHTML = emptyHtml(); return; }
    const todos = d.todos || [];
    const hint = document.getElementById('wx-todos-hint');
    if (hint) hint.textContent = todos.length + ' 条待办';
    if (!todos.length) { el.innerHTML = '<div class="card pad">没有 @我 未回复的待办。</div>'; return; }
    const order = ['high', 'mid', 'low', 'overdue'];
    const label = { high: '高（≤2天）', mid: '中（≤7天）', low: '低（≤30天）', overdue: '过期（>30天，多已线下处理）' };
    el.innerHTML = order.map(function (u) {
      const rows = todos.filter(function (t) { return t.urgency === u; });
      if (!rows.length) return '';
      return '<div class="sec-h"><h3>' + esc(label[u]) + '</h3><span class="hint">' + rows.length + ' 条</span></div>' +
        '<div class="card"><div class="list wx-list">' + rows.map(function (t) {
          return '<div class="li wx-row" data-goto="' + esc(t.groupId) + '">' +
            '<span class="wx-dot"></span>' +
            '<div class="col2"><div class="mn">' + esc(t.groupName || t.groupId) + '</div>' +
              '<div class="sub"><b>' + esc(t.fromName || t.from || '') + '</b><span>' + esc(t.text || '') + '</span></div></div>' +
            '<div class="rt">' + (t.custKeys || []).map(function (k) { return '<span class="tag green">' + esc(k) + '</span>'; }).join('') +
              urgPill(t.urgency) + '<span class="num" data-tip="' + esc(dayOf(t.at)) + '">' + n(t.daysSince) + ' 天</span>' +
              '<button type="button" class="chip" data-jump="' + esc(t.groupId) + '">看群</button></div>' +
          '</div>';
        }).join('') + '</div></div>';
    }).join('');
    el.querySelectorAll('[data-jump]').forEach(function (b) {
      b.addEventListener('click', function (ev) {
        ev.stopPropagation();
        const id = b.dataset.jump;
        ST.ledger.scope = 'all'; ST.ledger.q = ''; ST.ledger.cust = '';
        EXPANDED[id] = true;
        TABS && TABS.set('ledger');
        ledgerFilters(); renderLedger();
        const row = document.querySelector('.wx-row[data-id="' + (window.CSS && CSS.escape ? CSS.escape(id) : id) + '"]');
        if (row && row.scrollIntoView) row.scrollIntoView({ block: 'center', behavior: 'smooth' });
      });
    });
  }

  /* ---------------- 分身绑定（QoderWake Waker · P0 只出草稿） ----------------
   * 绑定与拟稿都在本地桥（/waker/*）：本页只做绑定 / 停用 / 解绑 / 试拟 / 复制，
   * 没有发送通道——草稿正文只在桥进程内存与当前页面，不落盘、不进快照。
   * 桥离线时页面其余部分仍可读快照，这里给补齐说明而不是空白。 */
  const WK = {
    ready: false, loading: false, err: '', status: null,
    wakers: [], wakersNote: '', convs: [], total: 0,
    drafts: {}, busy: {}, notes: {}
  };
  function wakerNote(cid, text) { WK.notes[cid] = String(text || ''); }
  function wakerKindTag(c) {
    return c.kind === 'group' ? '<span class="tag purple">群聊</span>' : '<span class="tag blue">单聊</span>';
  }
  function wakerFilters() {
    const el = document.getElementById('wxWakerFilters');
    if (!el) return;
    const st = ST.waker;
    const cnt = function (k) { return WK.convs.filter(function (c) { return k === 'all' || c.kind === k; }).length; };
    const chip = function (k, label, c) {
      return '<button type="button" class="chip' + (st.kind === k ? ' active' : '') + '" data-wk-kind="' + k + '">'
        + esc(label) + '<span class="c">' + c + '</span></button>';
    };
    el.innerHTML = chip('all', '全部', cnt('all')) + chip('group', '群聊', cnt('group')) + chip('private', '单聊', cnt('private'))
      + '<button type="button" class="chip' + (st.bound ? ' active' : '') + '" data-wk-bound>仅已绑定<span class="c">'
        + WK.convs.filter(function (c) { return c.waker; }).length + '</span></button>'
      + '<input class="chip" id="wxWakerQ" type="search" placeholder="搜会话名 / 会话ID" value="' + esc(st.q) + '" style="min-width:200px" />'
      + '<button type="button" class="chip" id="wxWakerReload" data-tip="重读 QoderWake 的 Waker 列表与微信会话（Waker 列表有 30 秒缓存）">↻ 刷新</button>';
    el.querySelectorAll('[data-wk-kind]').forEach(function (b) {
      b.addEventListener('click', function () { st.kind = b.dataset.wkKind; wakerFilters(); renderWaker(); });
    });
    const bd = el.querySelector('[data-wk-bound]');
    if (bd) bd.addEventListener('click', function () { st.bound = !st.bound; wakerFilters(); renderWaker(); });
    const q = document.getElementById('wxWakerQ');
    if (q) q.addEventListener('input', function () { st.q = q.value; renderWaker(); });
    const rf = document.getElementById('wxWakerReload');
    if (rf) rf.addEventListener('click', function () { WK.ready = false; wakerEnsure(true); });
  }
  function wakerRows() {
    const st = ST.waker, q = st.q.trim().toLowerCase();
    let rows = WK.convs;
    if (st.kind !== 'all') rows = rows.filter(function (c) { return c.kind === st.kind; });
    if (st.bound) rows = rows.filter(function (c) { return !!c.waker; });
    if (q) rows = rows.filter(function (c) {
      return String(c.name || '').toLowerCase().indexOf(q) >= 0 || String(c.convId || '').toLowerCase().indexOf(q) >= 0;
    });
    return rows;
  }
  /* 未绑定行的 Waker 选择器：默认选上只读预览里选过的那个，减少重复选择 */
  let wakerPick = '';
  function wakerSelect(c) {
    if (!WK.wakers.length) return '<span class="dim">' + esc(WK.wakersNote || '未读取到 Waker 列表') + '</span>';
    const opts = WK.wakers.map(function (w) {
      return '<option value="' + esc(w.id) + '"' + (wakerPick === w.id ? ' selected' : '') + '>' + esc(w.name)
        + (w.onlineStatus ? '（' + esc(w.onlineStatus) + '）' : '') + '</option>';
    }).join('');
    return '<select class="chip" data-wk-sel="' + esc(c.convId) + '" data-tip="选择用哪个 Waker 拟稿">' + opts + '</select>'
      + '<button type="button" class="chip" data-wk-bind="' + esc(c.convId) + '">绑定</button>';
  }
  function wakerBindBox(c) {
    const wb = c.waker;
    const busy = !!WK.busy[c.convId];
    return wb
      ? '<span class="tag green" data-tip="该会话命中「@我」或单聊未回时，建议回复改由这个 Waker 拟稿">Waker · ' + esc(wb.wakerName || wb.wakerAgentId) + '</span>'
        + '<button type="button" class="chip" data-wk-toggle="' + esc(c.convId) + '" data-en="' + (wb.enabled ? '0' : '1') + '" data-tip="'
          + (wb.enabled ? '暂停后该会话不再由 Waker 拟稿（绑定保留）' : '恢复该会话的 Waker 拟稿') + '">' + (wb.enabled ? '停用' : '启用') + '</button>'
        + '<button type="button" class="chip" data-wk-draft="' + esc(c.convId) + '"' + (busy ? ' disabled' : '')
          + ' data-tip="按最近 20 条消息试拟一条草稿（不发送）">' + (busy ? '拟稿中…' : '试拟一条') + '</button>'
        + '<button type="button" class="chip" data-wk-unbind="' + esc(c.convId) + '" data-tip="删除绑定（会话与游标一起清）">解绑</button>'
      : wakerSelect(c);
  }
  /* 草稿与操作提示放在行外整块展示：塞进行尾会被长文本压扁会话名 */
  function wakerExtra(c) {
    const d = WK.drafts[c.convId];
    const note = WK.notes[c.convId];
    if (!d && !note) return '';
    let h = '';
    if (d) {
      h += '<div class="rp-text">' + esc(d.text).replace(/\n/g, '<br>') + '</div>'
        + '<div class="wx-bind-act"><button type="button" class="chip" data-wk-copy="' + esc(c.convId) + '">复制草稿</button>'
        + '<a class="chip" href="weixin://" title="唤起微信后自己粘贴发送：本工作台没有微信发送通道">打开微信</a>'
        + '<button type="button" class="chip" data-wk-again="' + esc(c.convId) + '">换一条</button>'
        + '<span class="dim">Waker · ' + esc((d.waker && d.waker.name) || '') + ' · ' + Math.max(0, Math.round((d.ms || 0) / 100) / 10) + 's'
        + ' · 草稿不自动发送</span></div>';
    }
    if (note) h += '<div class="wx-bind-act"><span class="dim">' + esc(note) + '</span></div>';
    return '<div class="wx-detail">' + h + '</div>';
  }
  function renderWaker() {
    const el = document.getElementById('wxWaker');
    if (!el) return;
    const hint = document.getElementById('wx-waker-hint');
    const bound = WK.convs.filter(function (c) { return c.waker; }).length;
    const st = WK.status || {};
    if (hint) {
      hint.textContent = !BRIDGE_ON ? '本地服务未连接'
        : WK.loading ? '读取中…'
        : WK.err ? WK.err
        : (st.available ? 'QoderWake 可用' : 'QoderWake 未就绪')
          + ' · Waker ' + WK.wakers.length + ' 个 · 已绑定 ' + bound + ' / ' + WK.convs.length + ' 个会话';
    }
    if (!BRIDGE_ON) {
      el.innerHTML = '<div class="card pad wx-empty"><h3>本地服务未连接</h3>'
        + '<p class="dim">分身绑定需要工作台桥在线（绑定库在 <code>~/.open-workbench/waker.db</code>，草稿由本机 QoderWake 生成）。启动本地服务后刷新本页。</p></div>';
      return;
    }
    if (WK.loading) { el.innerHTML = '<div class="card pad dim">读取 Waker 列表与会话绑定…</div>'; return; }
    if (WK.err) { el.innerHTML = '<div class="card pad dim">' + esc(WK.err) + '</div>'; return; }
    if (!st.available) {
      el.innerHTML = '<div class="card pad wx-empty"><h3>QoderWake 未就绪</h3>'
        + '<p class="dim">' + esc((st.status && st.status.error) || '未找到本机 qoderwake（QODERWAKE_BIN / ~/.qoderwake / PATH）')
        + '。装好并登录 QoderWake 后点「刷新」。技能与员工身份以 QoderWake 为事实源，本页不读取其凭据。</p></div>';
      return;
    }
    const rows = wakerRows();
    if (!WK.convs.length) {
      el.innerHTML = '<div class="card pad dim">没有可绑定的会话——先让微信数据同步一轮（群聊页「立即同步」）。</div>';
      return;
    }
    if (!rows.length) { el.innerHTML = '<div class="card pad dim">当前筛选没有会话——换个范围或清空搜索。</div>'; return; }
    el.innerHTML = '<div class="card"><div class="list wx-list">' + rows.map(function (c) {
      return '<div class="li wx-row wx-waker-row" data-cid="' + esc(c.convId) + '">'
        + (c.unread ? '<span class="dot-red" data-tip="未读 ' + n(c.unread) + ' 条"></span>' : '<span class="wx-dot"></span>')
        + '<div class="col2">'
          + '<div class="mn">' + wakerKindTag(c) + ' ' + esc(c.name || c.convId) + '</div>'
          + '<div class="sub">'
            + (c.custKeys || []).slice(0, 3).map(function (k) { return '<span class="tag green">' + esc(k) + '</span>'; }).join('')
            + (c.memberCount ? '<span class="dim">成员 ' + n(c.memberCount) + '</span>' : '')
            + '<span class="dim">近30天 ' + n(c.msg30) + ' 条 · 最后 ' + esc(ago(c.lastAt)) + '</span>'
          + '</div>'
        + '</div>'
        + '<div class="rt">' + wakerBindBox(c) + '</div>'
      + '</div>' + wakerExtra(c);
    }).join('') + '</div></div>';

    el.querySelectorAll('.wx-waker-row').forEach(function (row) {
      const cid = row.dataset.cid;
      const sel = row.querySelector('[data-wk-sel]');
      if (sel) sel.addEventListener('change', function () { wakerPick = sel.value; });
      const bind = row.querySelector('[data-wk-bind]');
      if (bind) bind.addEventListener('click', function () { wakerBind(cid, sel && sel.value); });
      const tg = row.querySelector('[data-wk-toggle]');
      if (tg) tg.addEventListener('click', function () { wakerToggle(cid, tg.dataset.en === '1'); });
      const ub = row.querySelector('[data-wk-unbind]');
      if (ub) ub.addEventListener('click', function () { wakerUnbind(cid); });
      const dr = row.querySelector('[data-wk-draft]');
      if (dr) dr.addEventListener('click', function () { wakerTry(cid, false); });
    });
    el.querySelectorAll('[data-wk-copy]').forEach(function (b) {
      b.addEventListener('click', function () {
        const d = WK.drafts[b.dataset.wkCopy];
        if (!d) return;
        S.copyText(d.text);
        wakerNote(b.dataset.wkCopy, '✅ 已复制到剪贴板');
        renderWaker();
      });
    });
    el.querySelectorAll('[data-wk-again]').forEach(function (b) {
      b.addEventListener('click', function () { wakerTry(b.dataset.wkAgain, true); });
    });
  }
  function wakerConvPatch(cid, patch) {
    WK.convs.forEach(function (c) { if (c.convId === cid) Object.assign(c, patch); });
  }
  function wakerEnsure(force) {
    if (!BRIDGE_ON) { WK.ready = true; WK.err = ''; renderWaker(); return Promise.resolve(); }
    if (WK.loading) return Promise.resolve();
    if (WK.ready && !force) return Promise.resolve();
    WK.loading = true; WK.err = ''; renderWaker();
    const get = function (p, ms) {
      return S.bridge.get(p, ms).catch(function (e) { return { ok: false, note: String((e && e.message) || e) }; });
    };
    return Promise.all([
      get('/waker/status', 90000),
      get('/waker/wakers' + (force ? '?refresh=1' : ''), 60000),
      get('/waker/conversations', 20000)
    ]).then(function (rs) {
      WK.loading = false; WK.ready = true;
      const st = rs[0] || {}, wk = rs[1] || {}, cv = rs[2] || {};
      WK.status = st.ok ? st : null;
      WK.wakers = (wk.ok && Array.isArray(wk.items)) ? wk.items : [];
      WK.wakersNote = wk.ok ? '' : ((wk.note || wk.code || '读取 Waker 列表失败') + '');
      if (cv.ok && cv.available) {
        WK.convs = Array.isArray(cv.items) ? cv.items : [];
        WK.total = n(cv.total) || WK.convs.length;
      } else {
        WK.convs = [];
        WK.err = (cv.note || cv.reason || '读取微信会话失败') + '';
      }
      if (!st.ok && !WK.err) WK.err = (st.note || '读取 QoderWake 状态失败') + '';
      wakerFilters();
      renderWaker();
    }).catch(function (e) {
      WK.loading = false; WK.ready = true; WK.err = '请求失败：' + String((e && e.message) || e).slice(0, 80);
      renderWaker();
    });
  }
  function wakerBind(cid, wakerAgentId) {
    if (!wakerAgentId) { wakerNote(cid, '先选一个 Waker'); renderWaker(); return; }
    wakerNote(cid, '绑定中…'); renderWaker();
    S.bridge.post('/waker/bindings', { convId: cid, wakerAgentId: wakerAgentId, mode: 'draft' }, 60000)
      .then(function (j) {
        if (!j || !j.ok) throw new Error((j && j.note) || '绑定失败');
        wakerPick = wakerAgentId;
        wakerConvPatch(cid, { waker: j.binding });
        wakerNote(cid, '✅ 已绑定 Waker「' + ((j.waker && j.waker.name) || '') + '」· 只出草稿，不自动发送');
        wakerFilters(); renderWaker();
      })
      .catch(function (e) { wakerNote(cid, '✖ ' + String((e && e.message) || e).slice(0, 60)); renderWaker(); });
  }
  function wakerUnbind(cid) {
    const c = WK.convs.filter(function (x) { return x.convId === cid; })[0];
    if (c && !window.confirm('解绑「' + (c.name || cid) + '」？该会话将不再由 Waker 拟稿。')) return;
    S.bridge.post('/waker/bindings/remove', { convId: cid }, 20000)
      .then(function (j) {
        if (!j || !j.ok) throw new Error((j && j.note) || '解绑失败');
        wakerConvPatch(cid, { waker: null });
        delete WK.drafts[cid];
        wakerNote(cid, '✅ 已解绑');
        wakerFilters(); renderWaker();
      })
      .catch(function (e) { wakerNote(cid, '✖ ' + String((e && e.message) || e).slice(0, 60)); renderWaker(); });
  }
  function wakerToggle(cid, enabled) {
    S.bridge.post('/waker/bindings/toggle', { convId: cid, enabled: !!enabled }, 20000)
      .then(function (j) {
        if (!j || !j.ok) throw new Error((j && j.note) || '操作失败');
        wakerConvPatch(cid, { waker: j.binding });
        wakerNote(cid, enabled ? '✅ 已恢复 Waker 拟稿' : '已停用：该会话不再由 Waker 拟稿');
        renderWaker();
      })
      .catch(function (e) { wakerNote(cid, '✖ ' + String((e && e.message) || e).slice(0, 60)); renderWaker(); });
  }
  /* 手工试拟：Waker 读最近消息后给一条草稿；只展示与复制，不发微信 */
  function wakerTry(cid, again) {
    if (WK.busy[cid]) return Promise.resolve(null);
    WK.busy[cid] = true;
    wakerNote(cid, '');
    renderWaker();
    return S.bridge.post('/waker/drafts', again ? { convId: cid, again: true } : { convId: cid }, 330000)
      .then(function (j) {
        delete WK.busy[cid];
        if (!j || !j.ok) {
          wakerNote(cid, '✖ ' + ((j && (j.note || j.code)) || '拟稿失败'));
          renderWaker();
          return null;
        }
        WK.drafts[cid] = { text: j.text, ms: j.ms, waker: j.waker, at: Date.now() };
        wakerNote(cid, j.cached ? '取到刚才的草稿（会话没有新消息）' : '✅ 草稿已生成：复制后到微信手动发送');
        renderWaker();
        return j;
      })
      .catch(function (e) {
        delete WK.busy[cid];
        wakerNote(cid, '✖ 请求失败：' + String((e && e.message) || e).slice(0, 60));
        renderWaker();
        return null;
      });
  }

  /* 站内定位（msgcenter 待回复卡片 → wechat.html?conv=<会话 id>#ledger|#mine）：
   * 群走群聊列表并展开详情，单聊走「与我有关」；命中首个渲染后滚到该行并短暂高亮，只执行一次 */
  const CONV_FOCUS = (function () {
    try { return String(new URLSearchParams(location.search).get('conv') || '').slice(0, 128); } catch (e) { return ''; }
  })();
  let convFocusDone = false;
  let convFocusSingle = null;   /* 候选单聊不在「与我有关」里时，用 singles 元数据补的定位行 */
  function hitConvRow(id) {
    /* 不拼属性选择器：会话 id 里可能有引号/等号，逐行比 dataset 更稳 */
    const rows = document.querySelectorAll('.wx-row[data-id]');
    for (let i = 0; i < rows.length; i += 1) {
      if (rows[i].dataset.id !== id) continue;
      rows[i].classList.remove('wx-hit');
      void rows[i].offsetWidth; /* 重新触发动画（重复点击同一链接时） */
      rows[i].classList.add('wx-hit');
      if (rows[i].scrollIntoView) rows[i].scrollIntoView({ block: 'center', behavior: 'smooth' });
      setTimeout(function () { rows[i].classList.remove('wx-hit'); }, 2600);
      return;
    }
  }
  function focusConv() {
    if (!CONV_FOCUS || convFocusDone) return;
    const d = D();
    if (!d) return;
    const isGroup = (d.groups || []).some(function (g) { return String(g.id || '') === CONV_FOCUS; });
    const inMine = !isGroup && (d.mentions || []).some(function (m) { return String(m.convId || '') === CONV_FOCUS; });
    const single = !isGroup && !inMine
      ? (d.singles || []).filter(function (s) { return String(s.id || '') === CONV_FOCUS; })[0]
      : null;
    if (!isGroup && !inMine && !single) return;
    convFocusDone = true;
    if (isGroup) {
      ST.ledger.scope = 'all'; ST.ledger.q = ''; ST.ledger.cust = '';
      EXPANDED[CONV_FOCUS] = true;
      TABS && TABS.set('ledger');
      ledgerFilters(); renderLedger();
    } else {
      /* 单聊候选按 90 天窗口找：与群聊筛选的最宽窗口一致 */
      convFocusSingle = single || null;
      ST.mine.kind = 'all'; ST.mine.days = 90; ST.mine.q = '';
      TABS && TABS.set('mine');
      mineFilters(); renderMine();
    }
    hitConvRow(CONV_FOCUS);
  }

  /* ---------------- 关系图谱（本体生效图单源 · 统一引擎 radial 布局） ----------------
   * 节点身份一律本体（群/客户/人），data/wechat.js 仅作分钟级活统计覆盖（权重/热态）。
   * 本体生效图未构建时空态降级，指引到数据源页。 */
  function renderGraph() {
    const el = document.getElementById('wxGraph');
    if (!el) return;
    const st = ST.graph;
    const fEl = document.getElementById('wxGraphFilters');
    const eff = window.__ONTOLOGY_EFFECTIVE__;
    const GM = window.OW_GRAPH_MODEL;
    const wxLive = ((window.__SA_WECHAT__ || {}).groups) || [];
    const v = (eff && GM && window.OW_ONGRAPH)
      ? GM.wxRadialView(eff, { scope: st.scope, cust: st.cust, peopleTop: n(st.people), wxLive: wxLive })
      : { ok: false, missing: ['ontology'] };

    if (fEl) {
      const opts = (v.ok ? v.custOptions : []).map(function (c) {
        return '<option value="' + esc(c.k) + '"' + (st.cust === c.k ? ' selected' : '') + '>' + esc(c.k) + '</option>';
      }).join('');
      fEl.innerHTML =
        '<button type="button" class="chip' + (st.scope === 'related' ? ' active' : '') + '" data-gscope="related">客户相关</button>' +
        '<button type="button" class="chip' + (st.scope === 'active' ? ' active' : '') + '" data-gscope="active">近30天活跃</button>' +
        '<button type="button" class="chip' + (st.scope === 'all' ? ' active' : '') + '" data-gscope="all">全部群</button>' +
        '<select class="chip" id="wxGraphCust"><option value="">全部客户</option>' + opts + '</select>' +
        '<select class="chip" id="wxGraphPeople">' + [0, 20, 40, 80].map(function (x) {
          return '<option value="' + x + '"' + (n(st.people) === x ? ' selected' : '') + '>' + (x ? '外环前 ' + x + ' 人' : '不画人') + '</option>';
        }).join('') + '</select>';
      fEl.querySelectorAll('[data-gscope]').forEach(function (b) {
        b.addEventListener('click', function () { st.scope = b.dataset.gscope; renderGraph(); });
      });
      const gc = document.getElementById('wxGraphCust');
      if (gc) gc.addEventListener('change', function () { st.cust = gc.value; renderGraph(); });
      const gp = document.getElementById('wxGraphPeople');
      if (gp) gp.addEventListener('change', function () { st.people = Number(gp.value); renderGraph(); });
    }

    const hint = document.getElementById('wx-graph-hint');
    if (hint) {
      hint.textContent = v.ok
        ? '客户 ' + v.stats.cust + ' · 群 ' + v.stats.groups + (v.stats.unbound ? '（未绑定 ' + v.stats.unbound + '）' : '') + ' · 人 ' + v.stats.people + (v.stats.awaiting ? ' · @我待回 ' + v.stats.awaiting : '')
        : '本体生效图未构建';
    }
    if (!v.ok) {
      el.innerHTML = '<div class="card pad wx-empty"><h3>本体生效图未就绪，图谱暂不可用</h3>'
        + '<p class="dim">关系图谱已并入个人本体（单源）：到<a href="datasource.html">数据源页</a>更新「个人本体」，'
        + '或在<b>本体管理 → 关系图谱</b>查看含钉钉侧的全量关系。</p></div>';
      return;
    }
    /* 生效图含钉钉侧名字（不在本页任何快照里）：喂进演示词典，否则 dn() 漏真名 */
    if (S.demoLearn) {
      const names = [];
      (Array.isArray(eff.objects) ? eff.objects : Object.keys(eff.objects || {}).map(function (k) { return eff.objects[k]; }))
        .forEach(function (o) {
          if (!o || o.type === 'person') return;
          if (o.name) names.push(o.name);
          (o.aliases || []).forEach(function (a) { if (a) names.push(a); });
        });
      if (names.length) S.demoLearn(names);
    }
    if (!v.nodes.length) { el.innerHTML = '<div class="card pad dim">当前筛选没有可画的群。</div>'; return; }

    window.OW_ONGRAPH.mount(el, {
      layout: 'radial',
      view: { nodes: v.nodes, links: v.links },
      centerId: 'me',
      rings: [{ kind: 'cust', frac: 0.36 }, { kind: 'group', frac: 0.74 }, { kind: 'person', frac: 1 }],
      tipHtml: function (o) {
        const dn = function (s) { return S && S.demoText ? S.demoText(s) : s; };
        if (o.kind === 'cust')
          return '<div class="tp-h">' + esc(dn(o.fullName || o.name)) + '<span class="tag" style="background:#d97706;color:#fff">客户</span></div>'
            + '<div class="tp-d">相关群 <b>' + o.groups + '</b> 个' + (o.drawerKey ? '<br><span style="color:var(--brand-ink);font-weight:650">点击查看客户画像 →</span>' : '') + '</div>';
        if (o.kind === 'group') {
          const dta = o.data || {};
          return '<div class="tp-h">' + esc(dn(o.name)) + (dta.awaiting ? '<span class="tag amber">@我待回 ' + dta.awaiting + '</span>' : '') + '</div>'
            + '<div class="tp-d">消息 <b>' + n(dta.msgAll).toLocaleString() + '</b> 条' + (dta.msgD30 ? '（近30天 ' + n(dta.msgD30) + '）' : '')
            + ' · 我发言 ' + n(dta.mineAll) + (dta.memberCount ? ' · ' + dta.memberCount + ' 人' : '')
            + (dta.unread ? ' · 未读 ' + dta.unread : '')
            + '<br>客户：' + esc((dta.custKeys || []).map(dn).join('/') || '待确认') + (dta.lastMsgAt ? '<br>最近消息 ' + esc(String(dta.lastMsgAt)) : '') + '</div>';
        }
        if (o.kind === 'person')
          return '<div class="tp-h">' + esc(dn(o.name)) + '</div><div class="tp-d">共同入图群 <b>' + (o.data && o.data.groups || 0) + '</b> 个'
            + (o.data && o.data.org ? '<br>' + esc(dn(o.data.org)) : '') + '</div>';
        return '<div class="tp-h">我</div>';
      },
      onNodeClick: function (o) {
        if (o.kind === 'cust' && o.drawerKey && S.openCust) { S.openCust(o.drawerKey); return; }
        /* 无画像页的节点（群/联系人/无画像客户）：出引擎内置实体明细卡 */
        window.OW_ONGRAPH.showNodeDetail(o);
      },
      legend: '<span class="lg"><i style="background:linear-gradient(135deg,var(--brand),#ff9548)"></i>我</span>'
        + '<span class="lg"><i style="background:#d97706"></i>客户（内环）</span>'
        + '<span class="lg"><i style="background:#64748b"></i>群（大小＝消息量 · 虚边＝未绑定客户）</span>'
        + '<span class="lg"><i style="background:transparent;box-shadow:0 0 0 1.5px #ffd9b3"></i>@我未回复</span>'
        + '<span class="lg"><i style="background:#94a3b8"></i>人（外环 · 悬停看名字）</span>'
    });
  }

  /* ---------------- 空态与新鲜度 ---------------- */
  function emptyHtml() {
    const bad = !!window.__SA_WECHAT_ERR__;
    const st = STATE || {};
    return '<div class="card pad wx-empty">' +
      '<h3>' + (bad ? '微信数据加载失败' : '还没有微信数据') + '</h3>' +
      '<p class="dim">数据来自本机微信加密库的本地解密，需要先在本机跑一次取密钥与解密（全程本地、不联网）：</p>' +
      '<ol class="wx-steps">' +
        '<li><code>node tools/wxkey/wxmac.js doctor</code><span class="dim">体检：微信版本/签名/加密库/容器</span></li>' +
        '<li><code>node tools/wxkey/wxmac.js prepare --yes --kill</code><span class="dim">原容器整份搬到 .sabak，克隆体上跑重签副本</span></li>' +
        '<li><code>node tools/wxkey/wxmac.js capture --seconds 200</code><span class="dim">LLDB 断点采集密钥候选并逐库校验</span></li>' +
        '<li><code>node tools/wxkey/wxmac.js decrypt</code><span class="dim">解密全部库到 ~/.open-workbench/wx/decrypted</span></li>' +
        '<li><code>node tools/wxkey/wxmac.js restore</code><span class="dim">还原原容器、清理副本、重启官方微信</span></li>' +
        '<li><code>node tools/wxkey/sync.js</code><span class="dim">重建页面数据 data/wechat.js</span></li>' +
      '</ol>' +
      (st && st.note ? '<p class="dim">上次同步：' + esc(String(st.status || '')) + ' · ' + esc(String(st.note || '')) + '</p>' : '') +
      '<p class="dim">密钥拿到后无需日常操作：常驻同步每分钟自动重解密变化的库（约 1 秒）。</p>' +
      '</div>';
  }

  function renderFresh() {
    const d = D();
    if (!d) {
      S.setFresh([{ group: 'wechat', label: S.fresh.label('wechat'), bad: true, hint: '暂无微信数据 · 见页面内的取密钥步骤' }]);
      return;
    }
    const items = [{ group: 'wechat', label: S.fresh.label('wechat'), fetchedAt: d.updatedAt, hint: 'tools/wxkey/build.js 从本机解密库重建 · ' + S.fresh.note('wechat') }];
    if (STATE && STATE.lastRunAt) {
      items.push({
        label: '微信同步', fetchedAt: STATE.lastRunAt,
        hint: '变化库重解密 ' + n(STATE.decrypted) + ' 个 · 跳过 ' + n(STATE.skipped) + (STATE.note ? ' · ' + STATE.note : '')
      });
    }
    S.setFresh(items);
  }

  function renderNote() {
    const chip = document.getElementById('wxNoteChip');
    if (!chip) return;
    const d = D();
    chip.setAttribute('data-tip-html', '#wxNote');
    if (d) chip.title = '数据口径 · 来源与隐私边界';
  }

  /* ---------------- 桥动作 ---------------- */
  function reloadSnap() {
    return new Promise(function (resolve) {
      const s = document.createElement('script');
      s.src = '../data/wechat.js?t=' + Date.now();
      s.onload = function () { resolve(true); };
      s.onerror = function () { resolve(false); };
      document.head.appendChild(s);
    });
  }
  function rerenderAll() { renderKpis(); ledgerFilters(); renderLedger(); mineFilters(); renderMine(); renderTodos(); renderGraph(); renderFresh(); }

  function doRefresh() {
    const b = document.getElementById('wxRefresh');
    if (b) { b.disabled = true; b.textContent = '↻ 同步中…'; }
    S.bridge.put('/wechat', { action: 'refresh' }, 120000).then(function (j) {
      if (!j || !j.ok) throw new Error((j && j.note) || '同步失败');
      return S.bridge.get('/wechat', 20000);
    }).then(function (j) {
      STATE = (j && j.state) || null; META = (j && j.meta) || null;
      return reloadSnap();
    }).then(function () {
      rerenderAll();
      const b2 = document.getElementById('wxRefresh');
      if (b2) { b2.disabled = false; b2.textContent = '↻ 已同步'; setTimeout(function () { b2.textContent = '↻ 立即同步'; }, 2000); }
    }).catch(function (e) {
      const b2 = document.getElementById('wxRefresh');
      if (b2) { b2.disabled = false; b2.textContent = '↻ 失败：' + String(e.message || e).slice(0, 24); }
    });
  }

  function saveBind(id) {
    const inp = document.getElementById('wxBind_' + (window.CSS && CSS.escape ? CSS.escape(id) : id));
    const noteEl = document.getElementById('wxNote_' + (window.CSS && CSS.escape ? CSS.escape(id) : id));
    const msg = document.getElementById('wxBindMsg_' + (window.CSS && CSS.escape ? CSS.escape(id) : id));
    const keys = String((inp && inp.value) || '').split(/[,，]/).map(function (s) { return s.trim(); }).filter(Boolean);
    if (!BRIDGE_ON) { if (msg) msg.textContent = '需本地服务在线'; S.fresh.offlineBar(true); return; }
    if (msg) msg.textContent = '保存中…';
    S.bridge.put('/wechat', { action: 'bind', id: id, custKeys: keys, note: String((noteEl && noteEl.value) || '').trim() }, 120000)
      .then(function (j) {
        if (!j || !j.ok) throw new Error((j && j.note) || '保存失败');
        return reloadSnap();
      })
      .then(function () {
        rerenderAll();
        const m2 = document.getElementById('wxBindMsg_' + (window.CSS && CSS.escape ? CSS.escape(id) : id));
        if (m2) m2.textContent = keys.length ? '✅ 已绑定 ' + keys.join(' / ') : '✅ 已清除人工绑定（回落自动推断）';
      })
      .catch(function (e) { if (msg) msg.textContent = '✖ ' + String(e.message || e).slice(0, 60); });
  }

  /* 实时：桥内轮询落盘新快照后推 wechat-sync（仅计数与时间）→ 重读 data/wechat.js 局部重渲染，不整页刷新 */
  function initLive() {
    if (!S.live || typeof S.live.eventsReady !== 'function') return;
    S.live.eventsReady(function (es) {
      es.addEventListener('hello', function (e) {
        let j = null;
        try { j = JSON.parse(e.data || '{}'); } catch (err) { j = null; }
        BRIDGE_ON = true;
        if (j && j.wechat) STATE = j.wechat;
        renderFresh();
        if (TABS && TABS.active === 'waker') wakerEnsure();
      });
      es.addEventListener('wechat-sync', function () {
        BRIDGE_ON = true;
        reloadSnap().then(function () {
          S.bridge.get('/wechat', 15000).then(function (j) {
            if (j && j.ok) { STATE = j.state || STATE; META = j.meta || META; }
            rerenderAll();
          }).catch(function () { rerenderAll(); });
        });
      });
    });
  }

  S.boot(function () {
    TABS = S.panelTabs('#wxRoot', {
      persist: 'wechat', initial: 'ledger',
      onChange: function (id) { if (id === 'waker') wakerEnsure(); }
    });
    renderNote();
    renderKpis();
    ledgerFilters(); renderLedger();
    mineFilters(); renderMine();
    renderTodos();
    wakerFilters(); renderWaker();
    renderGraph();
    renderFresh();
    focusConv();
    initLive();
    S.bridge.ping().then(function (on) {
      BRIDGE_ON = !!on;
      if (!on) return;
      S.bridge.get('/wechat', 20000).then(function (j) {
        if (!j || !j.ok) return;
        META = j.meta || null; STATE = j.state || null;
        renderFresh(); ledgerFilters();
      }).catch(function () { /* 桥在线但无此路由：静默，页面仍可读快照 */ });
      if (TABS && TABS.active === 'waker') wakerEnsure();
    });
  });
})();
