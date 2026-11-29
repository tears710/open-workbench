/* 微信办公：群聊 / 与我有关 / @我待办 / 关系图谱
 * 数据源 data/wechat.js —— 微信办公只读快照（由本机构建产出，全程本地、不联网）。公共核心不含取密钥工具。
 * 口径：@我 = 消息 source 的 atuserlist 含我的 wxid；免打扰群同样计入（本机 109/112 群设了免打扰，
 * 所以不走系统通知）。群→客户绑定：confirmed 人工 / matched 群名自动推断 / pending 待确认。 */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc;
  let TABS = null, BRIDGE_ON = false, META = null, STATE = null;
  let SCOPES = null; /* 客户触发构建的已存范围（GET /wechat 顶层 scopes） */
  const ST = {
    ledger: { scope: 'related', cust: '', q: '', sort: 'at' },
    mine: { kind: 'all', days: 30, q: '' },
    waker: { kind: 'all', bound: false, q: '' },
    graph: { cust: '', people: 40, scope: 'related', sel: null }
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
    const m = { high: ['red', '急'], mid: ['amber', '中'], low: ['blue', '不急'], overdue: ['tbd', '更早'] };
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
      k('群', s.groups, '本机微信里读到的群，一共多少个') +
      k('近期活跃', s.groupsActive30, '近 30 天里有人说过话的群') +
      k('客户群', s.custBound, '已经归到客户名下的群') +
      k('@我·30天', s.atMe30, '近 30 天里有人在群里点了你，免打扰群也算') +
      k('待回 @', s.todos, '有人 @你之后，你还没在那个群说过话') +
      k('私聊没回', s.singleUnreplied, '私聊里最后一条是对方发的') +
      k('未读', s.unread, '还没点开的消息总数');
    const hint = document.getElementById('wxWindowHint');
    if (hint) hint.textContent = '统计范围 · 近 ' + n(d.source && d.source.window || 90) + ' 天 · 共 ' + n(s.messages).toLocaleString() + ' 条消息';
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
      chip('related', '客户群', cnt('related')) + chip('active', '近期有消息', cnt('active')) + chip('all', '所有群', cnt('all')) +
      '<select class="chip" id="wxCustSel" data-tip="只看某个客户名下的群"><option value="">所有客户</option>' + opts + '</select>' +
      '<select class="chip" id="wxSortSel" data-tip="决定列表的先后顺序">' +
        '<option value="at"' + (st.sort === 'at' ? ' selected' : '') + '>先看 @我 没回的</option>' +
        '<option value="d30"' + (st.sort === 'd30' ? ' selected' : '') + '>近 30 天最热闹</option>' +
        '<option value="d7"' + (st.sort === 'd7' ? ' selected' : '') + '>近 7 天最热闹</option>' +
        '<option value="last"' + (st.sort === 'last' ? ' selected' : '') + '>最近有新消息</option>' +
        '<option value="atAll"' + (st.sort === 'atAll' ? ' selected' : '') + '>@我 次数最多</option>' +
      '</select>' +
      '<input class="chip" id="wxQ" type="search" placeholder="搜群名 / 客户" value="' + esc(st.q) + '" style="min-width:200px" />' +
      (BRIDGE_ON ? '<button type="button" class="chip" id="wxRefresh" data-tip="重新读一次微信里最新的消息（约 1 秒）">↻ 刷新数据</button>' : '');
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
      '<label>这个群属于哪个客户？（可以填多个，用逗号隔开；清空就是不改归属）<br/>' +
      '<input class="chip" type="text" id="wxBind_' + esc(g.id) + '" value="' + esc(cur) + '" list="wxCustOpts" style="min-width:280px" placeholder="' + esc(opts.slice(0, 6).join(' / ')) + '" /></label>' +
      '<label>备注（选填）<br/><input class="chip" type="text" id="wxNote_' + esc(g.id) + '" value="' + esc(g.bindNote || '') + '" style="min-width:220px" placeholder="比如：项目群 / 客户＋集成商" /></label>' +
      '<div class="wx-bind-act"><button type="button" class="chip" data-save="' + esc(g.id) + '">保存</button>' +
      '<span class="dim" id="wxBindMsg_' + esc(g.id) + '">' + (BRIDGE_ON ? '保存后，这个群会显示在对应客户下' : '需要本地服务在线才能保存') + '</span></div>' +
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
      '<div class="wx-drow"><span class="dim">消息数</span><b>近 7 天 ' + n(g.msg.d7) + '</b><b>近 30 天 ' + n(g.msg.d30) + '</b><b>统计范围 ' + n(g.msg.dWin) + '</b><b>累计 ' + n(g.msg.all) + '</b>' +
        '<span class="dim">说过话的人</span><b>近 7 天 ' + n(g.senders.d7) + '</b><b>近 30 天 ' + n(g.senders.d30) + '</b>' +
        '<span class="dim">我发过</span><b>' + n(g.mine.all) + ' 条</b><span class="dim">上次发言</span><b>' + (g.mine.lastAt ? ago(g.mine.lastAt) : '还没发过') + '</b></div>' +
      '<div class="wx-drow"><span class="dim">最近 @我</span>' + (ats.length ? '' : '<span class="dim">这段时间没人 @ 你</span>') + '</div>' +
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
    if (!rows.length) { el.innerHTML = '<div class="card pad dim">没有符合条件的群。试试换个范围，或者清空搜索。</div>'; return; }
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
          '<span class="num" data-tip="近 7 天的消息条数">7天 ' + n(g.msg.d7) + '</span>' +
          '<span class="num" data-tip="近 30 天的消息条数">30天 ' + n(g.msg.d30) + '</span>' +
          '<span class="num" data-tip="近 30 天里说过话的人（同一人只算一次）">' + n(g.senders.d30) + ' 人</span>' +
          (n(g.atMe.all) ? '<span class="tag ' + (g.atMe.unreplied ? 'red' : 'purple') + '" data-tip="这段时间一共 @你 ' + n(g.atMe.all) + ' 次' + (g.atMe.unreplied ? '，最后一次之后你还没在这个群说过话' : '') + '">@我 ' + n(g.atMe.all) + (g.atMe.unreplied ? ' · 没回' : '') + '</span>' : '') +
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
    el.innerHTML = chip('all', '全部', all.length) + chip('at', '群里 @我', cntAt) + chip('single', '私聊没回', cntS) +
      '<select class="chip" id="wxMineDays" data-tip="看多久以内的消息">' + [7, 30, 90].map(function (x) {
        return '<option value="' + x + '"' + (Number(st.days) === x ? ' selected' : '') + '>近 ' + x + ' 天</option>';
      }).join('') + '</select>' +
      '<input class="chip" id="wxMineQ" type="search" placeholder="搜群名 / 人名 / 内容" value="' + esc(st.q) + '" style="min-width:200px" />';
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
    if (!rows.length) { el.innerHTML = '<div class="card pad dim">这段时间没有需要你看一眼的消息。</div>'; return; }
    let lastDay = '';
    const items = rows.slice(0, 400).map(function (m) {
      const day = dayOf(m.t).slice(0, 10);
      const head = day !== lastDay ? '<div class="wx-daysep">' + esc(day) + '</div>' : '';
      lastDay = day;
      return head + '<div class="li wx-row" data-id="' + esc(m.convId) + '">' +
        (m.unread ? '<span class="dot-red" data-tip="该会话仍有未读"></span>' : '<span class="wx-dot"></span>') +
        '<div class="col2">' +
          '<div class="mn">' + (m.focusOnly ? '<span class="tag blue">私聊</span> ' : m.kind === 'at' ? '<span class="tag purple">@我</span> ' : '<span class="tag amber">等你回</span> ') +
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
    if (!todos.length) { el.innerHTML = '<div class="card pad">没有还没回的 @。群里的 @ 都回过了。</div>'; return; }
    const order = ['high', 'mid', 'low', 'overdue'];
    const label = { high: '2 天内', mid: '7 天内', low: '30 天内', overdue: '更早（多半已线下处理）' };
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
              urgPill(t.urgency) + '<span class="num" data-tip="最后一次 @你：' + esc(dayOf(t.at)) + '">拖了 ' + n(t.daysSince) + ' 天</span>' +
              '<button type="button" class="chip" data-jump="' + esc(t.groupId) + '">去这个群</button></div>' +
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

  /* ---------------- 分身绑定（QoderWake Waker · 草稿 / 接管发送） ----------------
   * 绑定与拟稿都在本地桥（/waker/*）：本页做绑定 / 停用 / 解绑 / 试拟 / 发送 / 接管开关。
   * 发送通道是 macOS 界面自动化（默认关闭，页面二次确认后才开）；回复明细（对方消息 / AI 原稿 / 实发 / 拦截依据）落本机 waker.db 供审计，不上传。
   * 桥离线时页面其余部分仍可读快照，这里给补齐说明而不是空白。 */
  const WK = {
    ready: false, loading: false, err: '', status: null,
    wakers: [], wakersNote: '', convs: [], total: 0,
    drafts: {}, busy: {}, notes: {}, alerts: [], convNote: '',
    runs: [], openRun: 0,
    runEditor: null, runBusy: {}, runNotes: {}, runEvents: {}, runsErr: '',
    /* 观测与装配提案（/harness/*、/twins/:id/proposals）：只读摘要 + 行级 diff，正文不落库 */
    hx: { backends: [], obs: null, err: '', busy: false, wakerId: '' },
    prop: { twins: [], twinId: '', bindings: [], items: [], busy: false, err: '', diffs: {}, open: {}, sel: { wakerId: '', bindingId: '', kind: 'persona' } },
    /* 执行记录挂在每个会话行下方：cid → { open, loading, err, items }，点开才拉这个会话的明细 */
    chatRuns: {}
  };
  const RUN_STATE = {
    received: ['blue', '已收到'], drafting: ['amber', '拟稿中'], draft: ['amber', '待处理'], sent: ['green', '已发送'], intercepted: ['red', '已拦截'],
    blocked: ['red', '已拦截'], send_failed: ['red', '发送失败'], error: ['red', '生成失败'],
    manual_handled: ['blue', '人工已处理']
  };
  const RUN_EVENT = {
    received: '已收到消息', drafted: 'AI 拟稿', redrafted: '重新拟稿', draft_failed: '拟稿失败', intercepted: '规则拦截',
    send_blocked: '发送未就绪', wait_idle: '等待空闲', manual_send: '人工发送', auto_send: '自动发送', send_failed: '发送失败',
    resend: '重发', resent: '被重发', blocked: '人工拦截', manual_handled: '人工处理', resolved: '对账结论'
  };
  const RUN_RESOLUTION = {
    none: '', confirmed_sent: '已确认发出', confirmed_failed: '已确认未发', no_action: '无需处理'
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
    el.innerHTML = chip('all', '全部', cnt('all')) + chip('group', '群聊', cnt('group')) + chip('private', '私聊', cnt('private'))
      + '<button type="button" class="chip' + (st.bound ? ' active' : '') + '" data-wk-bound>只看已绑定<span class="c">'
        + WK.convs.filter(function (c) { return c.waker; }).length + '</span></button>'
      + '<input class="chip" id="wxWakerQ" type="search" placeholder="搜群名 / 人名" value="' + esc(st.q) + '" style="min-width:200px" />'
      + '<button type="button" class="chip" id="wxWakerReload" data-tip="重新读一次 AI 帮手和会话列表（可能有 30 秒缓存）">↻ 刷新</button>';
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
    if (!WK.wakers.length) return '<span class="dim">' + esc(WK.wakersNote || '还没读到 AI 帮手列表，先去装好 QoderWake') + '</span>';
    const opts = WK.wakers.map(function (w) {
      return '<option value="' + esc(w.id) + '"' + (wakerPick === w.id ? ' selected' : '') + '>' + esc(w.name)
        + (w.onlineStatus ? '（' + esc(w.onlineStatus) + '）' : '') + '</option>';
    }).join('');
    return '<select class="chip" data-wk-sel="' + esc(c.convId) + '" data-tip="用哪个 AI 帮手来写">' + opts + '</select>'
      + '<button type="button" class="chip" data-wk-bind="' + esc(c.convId) + '">绑定</button>';
  }
  function wakerBindBox(c) {
    const wb = c.waker;
    const busy = !!WK.busy[c.convId];
    return wb
      ? '<span class="tag green" data-tip="这个会话的新消息，可以交给这个 AI 帮手先写回复">AI 帮手 · ' + esc(wb.wakerName || wb.wakerAgentId) + '</span>'
        + '<button type="button" class="chip' + (wb.auto ? ' active' : '') + '" data-wk-auto="' + esc(c.convId) + '" data-en="' + (wb.auto ? '0' : '1') + '"'
          + ' data-tip="' + (wb.auto ? '已开：有新消息会先写好回复；「允许直接发到微信」也开着时会真发。点一下关闭' : '打开后，这个会话有新消息时 AI 会先写好回复（只处理 10 分钟内的）') + '">'
          + (wb.auto ? '自动回复：开' : '自动回复：关') + '</button>'
        + '<button type="button" class="chip" data-wk-toggle="' + esc(c.convId) + '" data-en="' + (wb.enabled ? '0' : '1') + '" data-tip="'
          + (wb.enabled ? '暂停后这个会话暂时不找 AI 写，绑定还留着' : '恢复让这个 AI 帮手写') + '">' + (wb.enabled ? '暂停' : '恢复') + '</button>'
        + '<button type="button" class="chip" data-wk-draft="' + esc(c.convId) + '"' + (busy ? ' disabled' : '')
          + ' data-tip="照着最近的消息，试写一条回复看看效果">' + (busy ? '正在写…' : '试写一条') + '</button>'
        + '<button type="button" class="chip" data-wk-unbind="' + esc(c.convId) + '" data-tip="取消这个会话的 AI 绑定">解绑</button>'
      : wakerSelect(c);
  }
  /* 草稿与操作提示放在行外整块展示：塞进行尾会被长文本压扁会话名 */
  function wakerExtra(c) {
    const d = WK.drafts[c.convId];
    const note = WK.notes[c.convId];
    if (!d && !note) return '';
    const send = (WK.status && WK.status.send) || {};
    let h = '';
    if (d) {
      h += '<div class="rp-text">' + esc(d.text).replace(/\n/g, '<br>') + '</div>'
        + '<div class="wx-bind-act"><button type="button" class="chip" data-wk-copy="' + esc(c.convId) + '">复制</button>'
        + '<button type="button" class="chip" data-wk-send="' + esc(c.convId) + '"' + (send.ready ? '' : '')
          + ' data-tip="' + esc(send.ready ? '直接通过微信发出去（发送前会再问你一次）' : (send.note || '还不能直接发：先到上面打开「允许直接发到微信」')) + '">发送到微信</button>'
        + '<a class="chip" href="weixin://" title="打开微信后自己粘贴发送">打开微信</a>'
        + '<button type="button" class="chip" data-wk-again="' + esc(c.convId) + '">换一条</button>'
        + '<span class="dim">由 ' + esc((d.waker && d.waker.name) || 'AI') + ' 写 · 用了 ' + Math.max(0, Math.round((d.ms || 0) / 100) / 10) + ' 秒'
        + (send.ready ? ' · 可以直接发（会再确认一次）' : ' · 还不能直接发，先复制或自己发') + '</span></div>';
    }
    if (note) h += '<div class="wx-bind-act"><span class="dim">' + esc(note) + '</span></div>';
    return '<div class="wx-detail">' + h + '</div>';
  }
  /* 执行记录挂在会话行下方：默认收起，点一下才拉这个会话的明细（问 / 答 / 状态 / 动作） */
  function wakerRunsBox(c) {
    if (!c.waker) return '';
    const st = WK.chatRuns[c.convId] || {};
    const open = !!st.open;
    const recent = (WK.runs || []).filter(function (r) { return String(r.chatId || '') === c.convId; });
    const count = st.items ? st.items.length : recent.length;
    let h = '<div class="wx-detail wx-run-fold">'
      + '<div class="wx-bind-act"><button type="button" class="chip' + (open ? ' active' : '') + '" data-wk-runs="' + esc(c.convId) + '">'
      + (open ? '收起执行记录' : '执行记录') + '<span class="c">' + n(count) + '</span></button>'
      + (open ? '<span class="ti" tabindex="0" aria-label="执行记录说明" data-tip-html="#tip-wx-runs"></span>' : '')
      + (st.err ? '<span class="dim">' + esc(st.err) + '</span>' : '')
      + '</div>';
    if (open) {
      if (st.loading) h += '<div class="dim">正在读这个会话的执行记录…</div>';
      else if (!st.items || !st.items.length) h += '<div class="dim">这个会话还没有执行记录。AI 写过的回复会出现在这里。</div>';
      else h += '<div class="wx-run-list">' + st.items.map(runItemHtml).join('') + '</div>';
    }
    return h + '</div>';
  }
  function loadChatRuns(cid, force) {
    const st = WK.chatRuns[cid];
    if (!st || st.loading) return Promise.resolve();
    if (st.items && !force) return Promise.resolve();
    st.loading = true; st.err = '';
    renderWaker();
    return S.bridge.get('/waker/runs?limit=30&chatId=' + encodeURIComponent(cid), 20000).then(function (j) {
      st.loading = false;
      if (j && j.ok) st.items = Array.isArray(j.items) ? j.items : [];
      else st.err = (j && (j.note || j.code)) || '读取执行记录失败';
      renderWaker();
    }).catch(function (e) {
      st.loading = false;
      st.err = String((e && e.message) || e).slice(0, 80);
      renderWaker();
    });
  }
  function wakerRunsToggle(cid) {
    const st = WK.chatRuns[cid] || (WK.chatRuns[cid] = { items: null });
    st.open = !st.open;
    renderWaker();
    if (st.open) return loadChatRuns(cid);
    return Promise.resolve();
  }
  function renderWaker() {
    const el = document.getElementById('wxWaker');
    if (!el) return;
    renderTakeover();
    renderHarness();
    renderProposal();
    const hint = document.getElementById('wx-waker-hint');
    const bound = WK.convs.filter(function (c) { return c.waker; }).length;
    const st = WK.status || {};
    if (hint) {
      hint.textContent = !BRIDGE_ON ? '本地服务没开'
        : WK.loading ? '读取中…'
        : WK.err ? '读取失败'
        : (st.available ? 'AI 帮手已就绪' : '还没装 AI 帮手')
          + (WK.convs.length
            ? ' · 已绑定 ' + bound + ' / ' + WK.convs.length + ' 个会话'
              + (st.send && st.send.ready ? ' · 可以直接发到微信' : ' · 只能出草稿')
            : ' · 还没有能绑定的会话');
    }
    if (!BRIDGE_ON) {
      el.innerHTML = '<div class="card pad wx-empty"><h3>本地服务没开</h3>'
        + '<p class="dim">AI 分身要靠本机服务才能工作。回到启动工作台的窗口，确认它还在运行，然后刷新本页。</p></div>';
      return;
    }
    if (WK.loading) { el.innerHTML = '<div class="card pad dim">正在读 AI 帮手和会话…</div>'; return; }
    if (WK.err) {
      el.innerHTML = '<div class="card pad wx-empty"><h3>没读出来</h3>'
        + '<p class="dim">' + esc(WK.err) + '</p>'
        + '<div class="wx-guide-act"><button type="button" class="chip" data-wk-retry>重新读一次</button></div></div>';
      const rt = el.querySelector('[data-wk-retry]');
      if (rt) rt.addEventListener('click', function () { WK.ready = false; wakerEnsure(true); });
      return;
    }
    if (!st.available) {
      el.innerHTML = '<div class="card pad wx-empty"><h3>还差一步：装上 AI 帮手</h3>'
        + '<p class="dim">AI 分身用的是 QoderWake。装好、登录，并至少创建一个帮手之后，就能在这里给群和私聊配上了。</p>'
        + '<div class="wx-guide-act"><button type="button" class="btn primary" data-wk-gosetup>去安装</button>'
        + '<button type="button" class="chip" data-wk-retry>我装好了，重新检测</button></div>'
        + '<details class="wx-more"><summary>技术详情</summary><div class="wx-setup-kv"><span class="dim">'
        + esc((st.status && st.status.error) || '未找到本机 qoderwake（QODERWAKE_BIN / ~/.qoderwake / PATH）') + '</span></div></details></div>';
      const gs = el.querySelector('[data-wk-gosetup]');
      if (gs) gs.addEventListener('click', function () { TABS && TABS.set('setup'); });
      const rt = el.querySelector('[data-wk-retry]');
      if (rt) rt.addEventListener('click', function () { WK.ready = false; wakerEnsure(true); });
      return;
    }
    const rows = wakerRows();
    if (!WK.convs.length) {
      el.innerHTML = '<div class="card pad wx-empty"><h3>还没有能绑定的会话</h3>'
        + '<p class="dim">先把微信接进来。接好并同步一次后，你的群聊和私聊会出现在这里。</p>'
        + '<div class="wx-guide-act"><button type="button" class="btn primary" data-wk-gosetup>去接入微信</button></div>'
        + (WK.convNote ? '<details class="wx-more"><summary>技术详情</summary><div class="wx-setup-kv"><span class="dim">' + esc(WK.convNote) + '</span></div></details>' : '')
        + '</div>';
      const gs = el.querySelector('[data-wk-gosetup]');
      if (gs) gs.addEventListener('click', function () { TABS && TABS.set('setup'); });
      return;
    }
    if (!rows.length) { el.innerHTML = '<div class="card pad dim">没有符合条件的会话。换个范围，或者清空搜索。</div>'; return; }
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
      + '</div>' + wakerExtra(c) + wakerRunsBox(c);
    }).join('') + '</div></div>';

    el.querySelectorAll('.wx-waker-row').forEach(function (row) {
      const cid = row.dataset.cid;
      const sel = row.querySelector('[data-wk-sel]');
      if (sel) sel.addEventListener('change', function () { wakerPick = sel.value; });
      const bind = row.querySelector('[data-wk-bind]');
      if (bind) bind.addEventListener('click', function () { wakerBind(cid, sel && sel.value); });
      const tg = row.querySelector('[data-wk-toggle]');
      if (tg) tg.addEventListener('click', function () { wakerToggle(cid, tg.dataset.en === '1'); });
      const au = row.querySelector('[data-wk-auto]');
      if (au) au.addEventListener('click', function () { wakerAutoToggle(cid, au.dataset.en === '1'); });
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
        wakerNote(b.dataset.wkCopy, '✅ 已复制，去微信里粘贴就能发');
        renderWaker();
      });
    });
    el.querySelectorAll('[data-wk-send]').forEach(function (b) {
      b.addEventListener('click', function () { wakerSend(b.dataset.wkSend); });
    });
    el.querySelectorAll('[data-wk-again]').forEach(function (b) {
      b.addEventListener('click', function () { wakerTry(b.dataset.wkAgain, true); });
    });
    el.querySelectorAll('[data-wk-runs]').forEach(function (b) {
      b.addEventListener('click', function () { wakerRunsToggle(b.dataset.wkRuns); });
    });
    wireRunActions(el);
  }
  function wakerConvPatch(cid, patch) {
    WK.convs.forEach(function (c) { if (c.convId === cid) Object.assign(c, patch); });
  }
  /* ---------------- QoderWake 观测 / 装配提案（只读） ----------------
   * 观测走 /harness/observe（服务端 TTL 缓存，只回计数与文件名，正文不入页面存储）；
   * 提案编译只回当次 diff，落库只有 hash 与增删行数；批准/驳回可用，写回按钮置灰（服务端 409）。 */
  const PROP_STATUS = { pending: ['amber', '待审批'], approved: ['green', '已批准'], rejected: ['red', '已驳回'] };
  const PROP_KIND = { identity: '身份', persona: '语气', bible: '红线' };
  function hxWakerId() {
    if (WK.hx.wakerId && WK.wakers.some(function (w) { return w.id === WK.hx.wakerId; })) return WK.hx.wakerId;
    return WK.wakers.length ? WK.wakers[0].id : '';
  }
  function renderHarness() {
    const el = document.getElementById('wxHarness');
    if (!el) return;
    if (!BRIDGE_ON) {
      el.innerHTML = '<div class="card pad wx-empty"><h3>AI 帮手状态</h3><p class="dim">本地服务没开，读不到 QoderWake 的只读观测。</p></div>';
      return;
    }
    const hx = WK.hx;
    const tagOf = function (r) {
      if (!r.installed) return '<span class="tag amber">未安装</span>';
      if (r.ready) return '<span class="tag green">在线</span>';
      return '<span class="tag red">' + esc(r.configured ? '连不上' : '未配置') + '</span>';
    };
    const rows = (hx.backends || []).map(function (r) {
      return '<div class="li"><div class="col2"><div class="mn">' + esc(r.label || r.id)
        + (r.version ? ' <span class="dim">v' + esc(r.version) + '</span>' : '') + '</div></div>'
        + '<div class="rt">' + tagOf(r) + '</div></div>';
    }).join('');
    let body = '<h3>AI 帮手状态 <span class="dim">· 只读</span></h3>';
    body += rows ? '<div class="list wx-list">' + rows + '</div>' : '<p class="dim">还没有可用的执行器。</p>';
    const wakerId = hxWakerId();
    if (!wakerId) {
      body += '<p class="dim">还没读到本机 Waker。装好并登录 QoderWake 后，这里会显示它的员工类型、通道、群与记忆摘要。</p>';
    } else if (hx.busy && !hx.obs) {
      body += '<p class="dim">正在读 Waker 观测…</p>';
    } else if (hx.err) {
      body += '<p class="dim">' + esc(hx.err) + '</p>';
    } else if (hx.obs) {
      const ob = hx.obs;
      if (ob.ok === false && ob.note) {
        body += '<p class="dim">观测不可用：' + esc(String(ob.note).slice(0, 120)) + '</p>';
      } else {
        const c = ob.counts || {};
        const mem = ob.memory && ob.memory.index;
        body += '<div class="wx-setup-kv">'
          + '<span class="dim">' + esc(ob.waker ? (ob.waker.name || '本机 Waker') : '本机 Waker')
          + (ob.employeeType ? ' · ' + esc(ob.employeeType) : '') + '</span>'
          + '<span class="dim">通道 ' + n(c.channels) + ' · 群 ' + n(c.groups) + ' · 自动化 ' + n(c.automations)
          + ' · 技能 ' + n(c.skills) + ' · 记忆文件 ' + n(c.memoryFiles) + '</span>'
          + (mem && mem.files && mem.files.length
            ? '<span class="dim">' + mem.files.map(function (f) { return esc(f.name) + '（' + n(f.chars) + ' 字）'; }).join(' · ') + '</span>'
            : '')
          + '</div>';
        (ob.notes || []).forEach(function (x) { body += '<p class="dim">· ' + esc(x) + '</p>'; });
      }
      body += '<p class="dim">memoryWrite 保持 only_after_confirmed；观测有 60 秒缓存。</p>';
    }
    body += '<div class="wx-guide-act"><button type="button" class="chip" data-hx-refresh>↻ 刷新观测</button></div>';
    el.innerHTML = '<div class="card pad">' + body + '</div>';
    const rf = el.querySelector('[data-hx-refresh]');
    if (rf) rf.addEventListener('click', function () { harnessLoad(true); });
  }
  function harnessLoad(force) {
    if (!BRIDGE_ON) { renderHarness(); return Promise.resolve(); }
    const id = hxWakerId();
    WK.hx.wakerId = id;
    if (!id) { WK.hx.obs = null; WK.hx.busy = false; WK.hx.err = ''; renderHarness(); return Promise.resolve(); }
    WK.hx.busy = true; WK.hx.err = ''; renderHarness();
    return S.bridge.get('/harness/observe?wakerId=' + encodeURIComponent(id) + (force ? '&refresh=1' : ''), 60000)
      .then(function (j) {
        WK.hx.busy = false;
        if (j && j.ok && j.observation) WK.hx.obs = j.observation;
        else { WK.hx.obs = null; WK.hx.err = (j && (j.note || j.code)) || '读取观测失败'; }
        renderHarness();
      })
      .catch(function (e) {
        WK.hx.busy = false; WK.hx.obs = null;
        WK.hx.err = '观测失败：' + String((e && e.message) || e).slice(0, 80);
        renderHarness();
      });
  }
  function propTwinId() {
    if (WK.prop.twinId && WK.prop.twins.some(function (t) { return t.id === WK.prop.twinId; })) return WK.prop.twinId;
    return WK.prop.twins.length ? WK.prop.twins[0].id : '';
  }
  function propBindings() {
    const id = propTwinId();
    return WK.prop.bindings.filter(function (b) { return b.twinId === id && b.status !== 'left'; });
  }
  function renderProposal() {
    const el = document.getElementById('wxProposal');
    if (!el) return;
    if (!BRIDGE_ON) { el.innerHTML = '<div class="card pad wx-empty"><h3>装配提案</h3><p class="dim">本地服务没开。</p></div>'; return; }
    if (!WK.prop.twins.length) {
      el.innerHTML = '<div class="card pad wx-empty"><h3>装配提案</h3>'
        + '<p class="dim">还没有数字分身。先在「分身管理」发布一个版本，再把它的身份 / 语气 / 红线装配成 QoderWake 的人格提案。</p></div>';
      return;
    }
    const tid = propTwinId();
    const sel = WK.prop.sel;
    const twinOpts = WK.prop.twins.map(function (t) {
      return '<option value="' + esc(t.id) + '"' + (t.id === tid ? ' selected' : '') + '>' + esc(t.name || t.id) + '</option>';
    }).join('');
    const binds = propBindings();
    const bindOpts = '<option value="">不绑定（用分身草稿）</option>' + binds.map(function (b) {
      return '<option value="' + esc(b.id) + '"' + (sel.bindingId === b.id ? ' selected' : '') + '>' + esc(b.convName || b.convId) + '</option>';
    }).join('');
    const wakerOpts = WK.wakers.length
      ? '<option value="">选 Waker</option>' + WK.wakers.map(function (w) {
        return '<option value="' + esc(w.id) + '"' + (sel.wakerId === w.id ? ' selected' : '') + '>' + esc(w.name || w.id) + '</option>';
      }).join('')
      : '<option value="">' + esc(WK.wakersNote || '还没读到 Waker') + '</option>';
    const kindOpts = ['identity', 'persona', 'bible'].map(function (k) {
      return '<option value="' + k + '"' + (sel.kind === k ? ' selected' : '') + '>' + PROP_KIND[k] + '</option>';
    }).join('');
    let body = '<h3>装配提案 <span class="dim">· 只读，审批后才算数</span></h3>'
      + '<div class="wx-filters">'
      + '<select class="chip" id="wxPropTwin" aria-label="选择分身">' + twinOpts + '</select>'
      + '<select class="chip" id="wxPropBinding" aria-label="选择绑定">' + bindOpts + '</select>'
      + '<select class="chip" id="wxPropWaker" aria-label="选择 Waker">' + wakerOpts + '</select>'
      + '<select class="chip" id="wxPropKind" aria-label="提案类型">' + kindOpts + '</select>'
      + '<button type="button" class="chip" data-prop-compile>' + (WK.prop.busy ? '生成中…' : '生成提案') + '</button>'
      + '</div>';
    if (WK.prop.err) body += '<p class="dim">' + esc(WK.prop.err) + '</p>';
    const items = WK.prop.items || [];
    if (!items.length) {
      body += '<p class="dim">还没有提案。选择 Waker 与类型后点「生成提案」看看差异。</p>';
    } else {
      body += '<div class="list wx-list">' + items.map(function (p) {
        const st = PROP_STATUS[p.status] || ['blue', p.status];
        const d = p.diff || {};
        const open = !!WK.prop.open[p.id];
        const diff = WK.prop.diffs[p.id];
        return '<div class="li"><div class="col2"><div class="mn">'
          + esc(PROP_KIND[p.kind] || p.kind) + ' · ' + esc((p.target && p.target.file) || '')
          + ' <span class="tag ' + st[0] + '">' + esc(st[1]) + '</span></div>'
          + '<div class="sub"><span class="dim">+' + n(d.added) + ' / -' + n(d.removed) + ' 行'
          + (p.target && p.target.baseFound === false ? ' · Waker 里还没有此文件' : '') + '</span></div></div>'
          + '<div class="rt">'
          + (diff ? '<button type="button" class="chip" data-prop-open="' + esc(p.id) + '">' + (open ? '收起' : '看差异') + '</button>' : '')
          + (p.status === 'pending'
            ? '<button type="button" class="chip" data-prop-approve="' + esc(p.id) + '">批准</button>'
              + '<button type="button" class="chip" data-prop-reject="' + esc(p.id) + '">驳回</button>'
            : '')
          + '<button type="button" class="chip" disabled title="首期不写回 QoderWake">写回</button>'
          + '</div></div>'
          + (diff && open ? '<div class="wx-setup-kv">' + diff.slice(0, 200).map(function (op) {
            const cls = op.op === '+' ? 'green' : (op.op === '-' ? 'red' : 'dim');
            return '<span class="' + cls + '">' + esc(op.op === ' ' ? '  ' + op.line : op.op + ' ' + op.line) + '</span>';
          }).join('') + '</div>' : '');
      }).join('') + '</div>';
    }
    el.innerHTML = '<div class="card pad">' + body + '</div>';
    const tw = el.querySelector('#wxPropTwin');
    if (tw) tw.addEventListener('change', function () { WK.prop.twinId = tw.value; WK.prop.sel.bindingId = ''; proposalLoad(); });
    const bd = el.querySelector('#wxPropBinding');
    if (bd) bd.addEventListener('change', function () { WK.prop.sel.bindingId = bd.value; });
    const wk = el.querySelector('#wxPropWaker');
    if (wk) wk.addEventListener('change', function () { WK.prop.sel.wakerId = wk.value; });
    const kd = el.querySelector('#wxPropKind');
    if (kd) kd.addEventListener('change', function () { WK.prop.sel.kind = kd.value; });
    const cp = el.querySelector('[data-prop-compile]');
    if (cp) cp.addEventListener('click', propCompile);
    el.querySelectorAll('[data-prop-open]').forEach(function (b) {
      b.addEventListener('click', function () { WK.prop.open[b.dataset.propOpen] = !WK.prop.open[b.dataset.propOpen]; renderProposal(); });
    });
    el.querySelectorAll('[data-prop-approve]').forEach(function (b) {
      b.addEventListener('click', function () { propDecide(b.dataset.propApprove, true); });
    });
    el.querySelectorAll('[data-prop-reject]').forEach(function (b) {
      b.addEventListener('click', function () { propDecide(b.dataset.propReject, false); });
    });
  }
  function proposalLoad() {
    if (!BRIDGE_ON) { renderProposal(); return Promise.resolve(); }
    const id = propTwinId();
    WK.prop.twinId = id;
    if (!id) { WK.prop.items = []; renderProposal(); return Promise.resolve(); }
    WK.prop.busy = true; renderProposal();
    return S.bridge.get('/twins/' + encodeURIComponent(id) + '/proposals', 15000)
      .then(function (j) {
        WK.prop.busy = false;
        WK.prop.items = (j && j.ok && Array.isArray(j.proposals)) ? j.proposals : [];
        WK.prop.err = (j && j.ok) ? '' : ((j && (j.note || j.code)) || '读取提案失败');
        renderProposal();
      })
      .catch(function (e) {
        WK.prop.busy = false; WK.prop.items = [];
        WK.prop.err = '读取提案失败：' + String((e && e.message) || e).slice(0, 80);
        renderProposal();
      });
  }
  function propCompile() {
    const id = propTwinId();
    const wakerId = WK.prop.sel.wakerId;
    if (!id || !wakerId) { WK.prop.err = '先选分身和 Waker，再生成提案'; renderProposal(); return; }
    WK.prop.busy = true; WK.prop.err = ''; renderProposal();
    S.bridge.post('/twins/' + encodeURIComponent(id) + '/proposals/compile', {
      wakerId: wakerId, bindingId: WK.prop.sel.bindingId || '', kind: WK.prop.sel.kind || 'persona'
    }, 60000).then(function (j) {
      WK.prop.busy = false;
      if (!j || !j.ok) { WK.prop.err = (j && (j.note || j.code)) || '生成失败'; renderProposal(); return; }
      if (j.proposal && j.proposal.id) {
        WK.prop.diffs[j.proposal.id] = Array.isArray(j.diff) ? j.diff : [];
        WK.prop.open[j.proposal.id] = true;
      }
      return proposalLoad();
    }).catch(function (e) {
      WK.prop.busy = false;
      WK.prop.err = '生成失败：' + String((e && e.message) || e).slice(0, 80);
      renderProposal();
    });
  }
  function propDecide(pid, approve) {
    if (!pid) return;
    S.bridge.post('/proposals/' + encodeURIComponent(pid) + (approve ? '/approve' : '/reject'), approve ? { confirm: true } : {}, 20000)
      .then(function (j) {
        if (!j || !j.ok) throw new Error((j && (j.note || j.code)) || '操作失败');
        return proposalLoad();
      })
      .catch(function (e) { WK.prop.err = String((e && e.message) || e).slice(0, 80); renderProposal(); });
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
      get('/waker/conversations', 20000),
      get('/waker/alerts?limit=20', 15000),
      get('/waker/runs?limit=120', 20000),
      get('/harness/backends', 20000),
      get('/twins', 15000),
      get('/bindings', 15000)
    ]).then(function (rs) {
      WK.loading = false; WK.ready = true;
      const st = rs[0] || {}, wk = rs[1] || {}, cv = rs[2] || {}, al = rs[3] || {}, rn = rs[4] || {};
      const hb = rs[5] || {}, tw = rs[6] || {}, bd = rs[7] || {};
      WK.status = st.ok ? st : null;
      WK.alerts = (al.ok && Array.isArray(al.items)) ? al.items : [];
      WK.runs = (rn.ok && Array.isArray(rn.items)) ? rn.items : [];
      WK.runsErr = rn.ok ? '' : ((rn.note || rn.code || '读取回复明细失败') + '');
      WK.wakers = (wk.ok && Array.isArray(wk.items)) ? wk.items : [];
      WK.wakersNote = wk.ok ? '' : ((wk.note || wk.code || '读取 Waker 列表失败') + '');
      WK.hx.backends = (hb.ok && Array.isArray(hb.backends)) ? hb.backends : [];
      WK.hx.wakerId = '';
      WK.prop.twins = (tw.ok && Array.isArray(tw.twins)) ? tw.twins : [];
      WK.prop.bindings = (bd.ok && Array.isArray(bd.bindings)) ? bd.bindings : [];
      WK.prop.twinId = propTwinId();
      if (!WK.prop.sel.wakerId && WK.wakers.length) WK.prop.sel.wakerId = WK.wakers[0].id;
      if (cv.ok && cv.available) {
        WK.convs = Array.isArray(cv.items) ? cv.items : [];
        WK.total = n(cv.total) || WK.convs.length;
        WK.convNote = '';
      } else if (cv.ok) {
        /* 会话还没生成（没接入微信）：这是首次使用的正常状态，引导去接入而不是报错 */
        WK.convs = [];
        WK.convNote = (cv.reason || cv.note || '') + '';
      } else {
        WK.convs = [];
        WK.err = (cv.note || cv.reason || '读取微信会话失败') + '';
      }
      if (!st.ok && !WK.err) WK.err = (st.note || '读取 QoderWake 状态失败') + '';
      wakerFilters();
      renderWaker();
      harnessLoad(force);
      proposalLoad();
    }).catch(function (e) {
      WK.loading = false; WK.ready = true; WK.err = '请求失败：' + String((e && e.message) || e).slice(0, 80);
      renderWaker();
    });
  }
  function wakerBind(cid, wakerAgentId) {
    if (!wakerAgentId) { wakerNote(cid, '先选一个 AI 帮手'); renderWaker(); return; }
    wakerNote(cid, '绑定中…'); renderWaker();
    S.bridge.post('/waker/bindings', { convId: cid, wakerAgentId: wakerAgentId, mode: 'draft' }, 60000)
      .then(function (j) {
        if (!j || !j.ok) throw new Error((j && j.note) || '绑定失败');
        wakerPick = wakerAgentId;
        wakerConvPatch(cid, { waker: j.binding });
        wakerNote(cid, '✅ 绑定好了：' + ((j.waker && j.waker.name) || 'AI 帮手') + ' 会帮你写回复。默认只出草稿，不会自己发。');
        wakerFilters(); renderWaker();
      })
      .catch(function (e) { wakerNote(cid, '✖ ' + String((e && e.message) || e).slice(0, 60)); renderWaker(); });
  }
  async function wakerUnbind(cid) {
    const c = WK.convs.filter(function (x) { return x.convId === cid; })[0];
    if (c) {
      const ok = await OWGlass.confirm({
        title: '取消「' + (c.name || cid) + '」的 AI 绑定？',
        message: '取消后这个会话不再找 AI 写回复。',
        okText: '取消绑定',
        tone: 'danger'
      });
      if (!ok) return;
    }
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
        wakerNote(cid, enabled ? '✅ 已恢复：有新消息时 AI 会帮你写' : '已暂停：这个会话暂时不找 AI，绑定还留着');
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
        WK.drafts[cid] = { text: j.text, fp: j.fp, ms: j.ms, waker: j.waker, at: Date.now() };
        wakerNote(cid, j.cached ? '这个会话没有新消息，给的是刚才写好的那条' : '✅ 写好了：可以直接发（会再问你一次），也可以复制下来自己发');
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

  /* ---------------- 接管与发送通道状态（分身绑定页顶部） ----------------
   * 两层开关：会话级 auto（/waker/bindings/auto）+ 全局发送通道（config.wechat.send.enabled）。
   * 全局 worker 节奏在 config.wakerAuto（off/auto）；页面只做开关与「立即检查」。
   * 发送由 macOS 界面自动化真实操作微信窗口，页面对每次开启与每次发送都二次确认。 */
  const ALERT_LABEL = {
    rate_limited: '太频繁，先缓缓', day_limit: '今天的次数用完了', intercepted: '需要你亲自回',
    send_failed: '没发出去', send_not_ready: '还不能发', draft_failed: '没写出来'
  };
  /* 收到消息就要看到状态：停在「AI 分身」页时每 3 秒拉一次执行记录，状态变了再重绘 */
  let runsSig = '';
  function runsFingerprint(items) {
    return JSON.stringify((items || []).map(function (r) {
      return [r.id, r.state, r.updatedAt || r.createdAt, r.latencyMs || 0];
    }));
  }
  function runsBusyTyping() {
    const box = document.getElementById('wxWaker');
    const ae = document.activeElement;
    return !!(box && ae && box.contains(ae) && (ae.tagName === 'TEXTAREA' || ae.tagName === 'INPUT'));
  }
  function wakerPollRuns() {
    if (!BRIDGE_ON || !WK.ready || document.hidden) return;
    if (TABS && TABS.active !== 'waker') return;
    S.bridge.get('/waker/runs?limit=60', 15000).then(function (j) {
      if (!j || !j.ok || !Array.isArray(j.items)) return;
      const sig = runsFingerprint(j.items);
      if (sig === runsSig) return;
      WK.runs = j.items;
      Object.keys(WK.chatRuns).forEach(function (cid) {
        const st = WK.chatRuns[cid];
        if (!st.open || !st.items) return;
        const merged = st.items.slice();
        j.items.forEach(function (r) {
          if (String(r.chatId || '') !== cid) return;
          const i = merged.map(function (x) { return x.id; }).indexOf(r.id);
          if (i >= 0) merged[i] = r; else merged.push(r);
        });
        merged.sort(function (a, b) {
          return Number(b.updatedAt || b.createdAt || 0) - Number(a.updatedAt || a.createdAt || 0) || Number(b.id) - Number(a.id);
        });
        st.items = merged.slice(0, 30);
      });
      /* 正在输入或整页还在加载时不重绘：不打断输入，下次轮询再补渲染 */
      if (runsBusyTyping() || WK.loading) return;
      runsSig = sig;
      renderWaker();
    }).catch(function () { /* 轮询失败不影响页面 */ });
  }
  function wakerRefreshStatus() {
    const get = function (p, ms) {
      return S.bridge.get(p, ms).catch(function (e) { return { ok: false, note: String((e && e.message) || e) }; });
    };
    return Promise.all([
      get('/waker/status', 90000), get('/waker/alerts?limit=20', 15000), get('/waker/runs?limit=120', 20000)
    ]).then(function (rs) {
      const st = rs[0] || {}, al = rs[1] || {}, rn = rs[2] || {};
      if (st && st.ok) WK.status = st;
      if (al && al.ok && Array.isArray(al.items)) WK.alerts = al.items;
      if (rn && rn.ok && Array.isArray(rn.items)) { WK.runs = rn.items; WK.runsErr = ''; }
      else if (rn && !rn.ok) WK.runsErr = (rn.note || rn.code || '读取回复明细失败') + '';
      renderWaker();
    }).catch(function () { renderWaker(); });
  }
  function cfgPut(patch) {
    return S.bridge.put('/config', patch, 30000).then(function (j) {
      if (!j || !j.ok) throw new Error((j && j.note) || '保存配置失败');
      return j;
    });
  }
  async function toggleSendChannel(on) {
    if (on) {
      const ok = await OWGlass.confirm({
        title: '允许 AI 直接把回复发到微信？',
        message: '打开后，AI 写好的回复只要过了口径校验就直接发出去（不经过任何服务器），不用逐条人工放行；'
          + '只有你正在微信里打字时会先等一等。报价、承诺类内容会拦下转给你。\n\n需要这台电脑给过「辅助功能」权限。可以随时关闭。',
        okText: '允许直发',
        tone: 'danger'
      });
      if (!ok) return;
    }
    cfgPut({ wechat: { send: { enabled: !!on } } })
      .then(function () { return wakerRefreshStatus(); })
      .catch(function (e) { window.alert('✖ ' + String((e && e.message) || e)); });
  }
  async function toggleAutoWorker(on) {
    if (on) {
      const ok = await OWGlass.confirm({
        title: '让它自己在后台盯着新消息？',
        message: '打开后，你打开过「自动回复」的会话，一有新消息 AI 就会先写好回复；'
          + '如果「允许直接发到微信」也开着，校验通过就直接发出去，不用逐条人工放行（你正在微信里打字时先等一等）。\n\n'
          + '只处理 10 分钟内的新消息，单会话 30 秒冷却、每小时 ≤20 条、每天 ≤200 条。可以随时暂停。',
        okText: '开启后台盯盘'
      });
      if (!ok) return;
    }
    cfgPut({ wakerAuto: { mode: on ? 'auto' : 'off' } })
      .then(function () { return wakerRefreshStatus(); })
      .catch(function (e) { window.alert('✖ ' + String((e && e.message) || e)); });
  }
  function runAutoNow() {
    const b = document.getElementById('wxAutoRun');
    if (b) { b.disabled = true; b.textContent = '检查中…'; }
    S.bridge.post('/waker/auto/run', {}, 180000).then(function (j) {
      const r = (j && j.result) || {};
      const msg = r.ok
        ? '检查完了：看了 ' + n(r.result && r.result.scanned) + ' 个已自动回复的会话 · 有动静 ' + n(r.result && r.result.triggered)
          + ' 条 · 发出 ' + n(r.result && r.result.sent) + ' 条 · 拦下 ' + n(r.result && r.result.intercepted) + ' 条（需要你亲自回）'
          + ' · 跳过 ' + n(r.result && r.result.skipped) + ' 条'
        : ('这次没检查成：' + ((r.note || r.code) || '原因不明'));
      return wakerRefreshStatus().then(function () { WK.autoMsg = msg; renderTakeover(); });
    }).catch(function (e) { WK.autoMsg = '✖ ' + String((e && e.message) || e).slice(0, 80); renderTakeover(); });
  }
  function resolveAlert(id) {
    S.bridge.post('/waker/alerts/resolve', { id: id }, 15000).then(function () { return wakerRefreshStatus(); })
      .catch(function () { /* 旁路 */ });
  }
  function renderTakeover() {
    const el = document.getElementById('wxTakeover');
    if (!el) return;
    if (!BRIDGE_ON) { el.innerHTML = ''; return; }
    const st = WK.status || {};
    if (WK.loading && !WK.ready) { el.innerHTML = ''; return; }
    if (!st.available) return;   /* 未装 QoderWake 时由主区卡片给安装引导 */
    const send = st.send || {};
    const auto = st.auto || {};
    const counts = st.counts || {};
    const tag = function (ok, onTxt, offTxt) { return '<span class="tag ' + (ok ? 'green' : 'tbd') + '">' + esc(ok ? onTxt : offTxt) + '</span>'; };
    const alerts = WK.alerts || [];
    const alertsH = alerts.map(function (a) {
      return '<div class="wx-alert-row"><span class="tag amber">' + esc(ALERT_LABEL[a.kind] || a.kind) + '</span>'
        + '<span class="dim" style="flex:1;min-width:0">' + esc(a.note || '') + (a.createdAt ? ' · ' + esc(ago(Math.floor(a.createdAt / 1000))) : '') + '</span>'
        + '<button type="button" class="chip" data-tk-alert="' + n(a.id) + '">知道了</button></div>';
    }).join('');
    const nextTxt = (function () {
      if (!auto.nextAt) return '';
      const s = Math.max(0, Math.round((Date.parse(auto.nextAt) - Date.now()) / 1000));
      return ' · 下一次约 ' + Math.max(1, Math.round(s / 60)) + ' 分钟后';
    })();
    const sendOn = !!send.enabled;
    const autoOn = !!(auto.mode && auto.mode !== 'off');
    const autoBound = WK.convs.filter(function (c) { return c.waker && c.waker.auto; }).length;
    el.innerHTML = '<div class="card pad">'
      + '<div class="sec-h" style="margin-top:0"><h3>自动回复怎么开</h3><span class="hint">只有你在下面亲手打开过的会话才会自动处理</span></div>'
      + '<div class="wx-switch-row"><div class="wx-switch-main"><b>1. 在会话上打开「自动回复」</b>'
        + '<span>在下面的列表里，把想让 AI 先接手的群或私聊打开。现在打开了 ' + autoBound + ' 个。没打开的会话，AI 一条都不会发。</span></div></div>'
      + '<div class="wx-switch-row"><div class="wx-switch-main"><b>2. 允许直接发到微信</b>'
        + '<span>打开后，AI 写好的回复过了口径校验就直接发出去，不用逐条人工放行；只有你正在微信里打字时会先等一等（超过 2 分钟也会发）。报价、承诺类内容会拦下转给你。需要这台电脑给过「辅助功能」权限。</span></div>'
        + '<div class="wx-switch-act">' + tag(sendOn, '已打开', '未打开')
        + '<button type="button" class="btn' + (sendOn ? '' : ' primary') + '" data-tk-send-en="' + (sendOn ? '0' : '1') + '">' + (sendOn ? '关闭' : '打开') + '</button></div></div>'
      + '<div class="wx-switch-row"><div class="wx-switch-main"><b>让它自己盯着</b>'
        + '<span>打开后它会在后台隔一会儿看看有没有新消息；关掉后只能手动点「试写一条」。</span></div>'
        + '<div class="wx-switch-act">' + tag(autoOn, '已打开', '已关')
        + '<button type="button" class="btn' + (autoOn ? '' : ' primary') + '" data-tk-auto-en="' + (autoOn ? '0' : '1') + '">' + (autoOn ? '暂停' : '打开') + '</button>'
        + '<button type="button" class="chip" id="wxAutoRun" data-tk-run>现在检查一次</button></div></div>'
      + (sendOn && !send.ready ? '<p class="wx-guide-lead">还不能真的发出去：' + esc(send.note || '微信没打开，或还没给「辅助功能」权限') + '。</p>' : '')
      + (alerts.length ? '<div class="sec-h" style="margin:14px 0 4px"><h3 style="font-size:var(--fs-meta)">需要你留意</h3><span class="hint">' + alerts.length + ' 条</span></div>' + alertsH : '')
      + (WK.autoMsg ? '<p class="wx-guide-lead">' + esc(WK.autoMsg) + '</p>' : '')
      + '<details class="wx-more"><summary>运行详情</summary>'
        + '<div class="wx-setup-kv"><span class="dim">系统</span>' + tag(send.supported !== false, 'macOS', '不支持')
        + '<span class="dim">微信</span>' + tag(!!send.wechatRunning, '运行中', '没打开')
        + '<span class="dim">辅助功能权限</span>' + tag(!!send.accessibility, '已给', '没给')
        + '<span class="dim">发送通道</span>' + tag(sendOn, '已打开', '未打开') + '</div>'
        + '<div class="wx-setup-kv"><span class="dim">已经发出 ' + n(counts.sent) + ' 条 · 写过草稿 ' + n(counts.drafts) + ' 条 · 告警 ' + n(counts.alerts) + ' 条</span></div>'
        + '<div class="wx-setup-kv"><span class="dim">后台检查过 ' + n(auto.runs) + ' 轮 · 发出 ' + n(auto.sent) + ' 条 · 拦下 ' + n(auto.intercepted) + ' 条' + nextTxt + '</span></div>'
      + '</details>'
      + '</div>';
    const se = el.querySelector('[data-tk-send-en]');
    if (se) se.addEventListener('click', function () { toggleSendChannel(se.dataset.tkSendEn === '1'); });
    const ae = el.querySelector('[data-tk-auto-en]');
    if (ae) ae.addEventListener('click', function () { toggleAutoWorker(ae.dataset.tkAutoEn === '1'); });
    const rn = el.querySelector('[data-tk-run]');
    if (rn) rn.addEventListener('click', runAutoNow);
    el.querySelectorAll('[data-tk-alert]').forEach(function (b) {
      b.addEventListener('click', function () { resolveAlert(Number(b.dataset.tkAlert)); });
    });
  }
  async function wakerAutoToggle(cid, on) {
    if (on) {
      const c = WK.convs.filter(function (x) { return x.convId === cid; })[0] || {};
      const ok = await OWGlass.confirm({
        title: '让 AI 自动帮「' + (c.name || cid) + '」回消息？',
        message: '打开后，这个会话有新 @你 或对方最后一条没回时，AI 会先写好回复。'
          + '如果上面「允许直接发到微信」也开着，它会直接发出去，不用你逐条放行（你正在微信里打字时会先等一等）；否则只留草稿等你处理。\n\n'
          + '只处理 10 分钟内的新消息，报价、承诺类内容会转给你。可以随时关闭。',
        okText: '开启自动回复'
      });
      if (!ok) return;
    }
    S.bridge.post('/waker/bindings/auto', { convId: cid, auto: !!on }, 20000)
      .then(function (j) {
        if (!j || !j.ok) throw new Error((j && j.note) || '操作失败');
        wakerConvPatch(cid, { waker: j.binding });
        wakerNote(cid, on ? '⚠ 自动回复已打开：有新消息会先让 AI 写；要真发还得打开「允许直接发到微信」' : '已关闭自动回复：这个会话不再自动处理');
        wakerFilters(); renderWaker();
      })
      .catch(function (e) { wakerNote(cid, '✖ ' + String((e && e.message) || e).slice(0, 60)); renderWaker(); });
  }
  async function wakerSend(cid) {
    const d = WK.drafts[cid];
    if (!d || !d.fp) { wakerNote(cid, '这条草稿过期了（本地服务可能重启过）。点「换一条」重新写一条再发。'); renderWaker(); return; }
    const c = WK.convs.filter(function (x) { return x.convId === cid; })[0] || {};
    const preview = String(d.text || '').replace(/\s+/g, ' ').slice(0, 120);
    const ok = await OWGlass.confirm({
      title: '把这条回复真的发到微信「' + (c.name || cid) + '」？',
      message: preview + '\n\n发错群的话 2 分钟内在微信里右键「撤回」；报价、承诺类内容会被拦下。',
      okText: '发送',
      tone: 'danger'
    });
    if (!ok) return;
    if (!WK.drafts[cid] || WK.drafts[cid].fp !== d.fp) return;
    wakerNote(cid, '发送中…'); renderWaker();
    S.bridge.post('/waker/send', { convId: cid, fp: d.fp, confirm: true }, 120000)
      .then(function (j) {
        if (!j || !j.ok) {
          const code = (j && j.code) || '';
          if (code === 'draft_expired' || code === 'not_bound') delete WK.drafts[cid];
          wakerNote(cid, '✖ ' + ((j && (j.note || j.code)) || '发送失败'));
          return wakerRefreshStatus();
        }
        delete WK.drafts[cid];
        wakerNote(cid, '✅ 已经发到「' + (j.convName || c.name || cid) + '」了（用了 ' + Math.round((j.ms || 0) / 100) / 10 + ' 秒）');
        return wakerRefreshStatus();
      })
      .catch(function (e) { wakerNote(cid, '✖ 请求失败：' + String((e && e.message) || e).slice(0, 60)); renderWaker(); });
  }

  /* ---------------- 回复明细（审计 / 重发 / 放行 / 拦截） ----------------
   * 每次自动或人工回复都会在本机明细里留一行：问、AI 原稿、实际发送、拦截原因、动作时间线。
   * 明细只在本机库；页面只做展示与动作，不把正文发到任何外部服务。 */
  function runStateTag(r) {
    const s = RUN_STATE[r.state] || ['tbd', r.state || '未知'];
    return '<span class="tag ' + s[0] + '">' + esc(s[1]) + '</span>';
  }
  function runOriginTag(r) {
    return r.origin === 'auto' ? '<span class="tag purple">自动</span>' : '<span class="tag blue">手动</span>';
  }
  function runTriggerText(r) {
    return r.trigger === 'all' ? '全部消息' : r.trigger === 'at' ? '仅 @ 我' : (r.trigger || '—');
  }
  function runTime(ms) { return ms ? ago(Math.floor(ms / 1000)) : '—'; }
  function runTextBlock(s) {
    const t = String(s == null ? '' : s);
    return '<div class="rp-text">' + (t ? esc(t).replace(/\n/g, '<br>') : '<span class="dim">（无）</span>') + '</div>';
  }
  function runViewMatch(r, view) {
    if (view === 'draft') return r.state === 'draft';
    if (view === 'sent') return r.state === 'sent';
    if (view === 'blocked') return r.state === 'intercepted' || r.state === 'blocked';
    if (view === 'failed') return r.state === 'send_failed' || r.state === 'error';
    if (view === 'manual') return r.state === 'manual_handled';
    return true;
  }
  function runActions(r) {
    const id = n(r.id);
    const open = WK.openRun === r.id;
    const busy = !!WK.runBusy[r.id];
    const hasText = !!(r.draftText || r.finalText);
    let h = '<div class="wx-run-acts"><button type="button" class="chip" data-run-open="' + id + '">' + (open ? '收起详情' : '详情') + '</button>';
    if (r.state !== 'sent' && hasText) h += '<button type="button" class="chip" data-run-compose="' + id + '"' + (busy ? ' disabled' : '') + '>放行发送</button>';
    if (hasText) h += '<button type="button" class="chip" data-run-resend="' + id + '"' + (busy ? ' disabled' : '') + '>重发</button>';
    if (r.state !== 'sent' && hasText) h += '<button type="button" class="chip" data-run-block="' + id + '"' + (busy ? ' disabled' : '') + '>拦截</button>';
    if (r.state !== 'manual_handled') h += '<button type="button" class="chip" data-run-handled="' + id + '"' + (busy ? ' disabled' : '') + '>人工处理</button>';
    return h + '</div>';
  }
  function runEditorBox(r) {
    const e = WK.runEditor;
    if (!e || e.id !== r.id) return '';
    return '<div class="wx-run-edit"><textarea data-run-text rows="3" placeholder="发给对方的正文">' + esc(e.text || '') + '</textarea>'
      + '<div class="wx-bind-act"><button type="button" class="btn primary" data-run-go>确认发送</button>'
      + '<button type="button" class="chip" data-run-cancel>取消</button>'
      + '<span class="dim">' + (e.mode === 'resend' ? '会新建一条重发记录，原记录保留' : '发送结果会落在当前这条记录上')
      + '；发送前仍会过报价 / 承诺拦截。</span></div></div>';
  }
  function runDetailHtml(r) {
    const ev = WK.runEvents[r.id];
    const ctx = Array.isArray(r.context) ? r.context : [];
    const guard = !!(r.guardStatus || r.guardReason || (r.guardTags && r.guardTags.length));
    let h = '<div class="wx-run-detail">'
      + '<div class="wx-setup-kv">'
        + '<span class="dim">会话</span><span>' + esc(r.chatName || r.chatId || '—') + '</span>'
        + '<span class="dim">来源 / 触发</span><span>' + (r.origin === 'auto' ? '自动' : '手动') + ' · ' + esc(runTriggerText(r)) + '</span>'
        + '<span class="dim">耗时</span><span>' + (r.latencyMs ? (Math.round(r.latencyMs / 100) / 10) + ' 秒' : '—') + '</span>'
        + '<span class="dim">Waker / 会话</span><span>' + esc(r.wakerAgentId || '—') + ' · ' + esc(r.sessionId || '—') + '</span>'
        + (r.errorCode ? '<span class="dim">错误码</span><span>' + esc(r.errorCode) + '</span>' : '')
        + (r.resendOf ? '<span class="dim">重发自</span><span>#' + n(r.resendOf) + '</span>' : '')
      + '</div>'
      + '<div class="wx-run-block"><b>对方消息</b>' + runTextBlock(r.inboundText) + '</div>'
      + (ctx.length ? '<details class="wx-more" open><summary>最近上下文 ' + ctx.length + ' 条</summary><div class="wx-run-ctx">'
        + ctx.map(function (m) {
          return '<div class="wx-run-ctx-row"><span class="dim">' + esc(runTime(Number(m.t) || 0)) + '</span>'
            + '<span class="tag ' + (m.mine ? 'blue' : 'purple') + '">' + (m.mine ? '我' : esc(m.name || '对方')) + '</span>'
            + '<span>' + esc(String(m.text || '').slice(0, 400)) + '</span></div>';
        }).join('') + '</div></details>' : '')
      + '<div class="wx-run-block"><b>AI 原稿</b>' + runTextBlock(r.draftText) + '</div>'
      + '<div class="wx-run-block"><b>实际发送 / 待发</b>' + runTextBlock(r.finalText) + '</div>'
      + (guard ? '<div class="wx-run-block"><b>规则拦截</b>'
        + '<div class="wx-bind-act">' + (r.guardTags || []).map(function (t) { return '<span class="tag red">' + esc(t) + '</span>'; }).join('')
        + '<span class="dim">' + esc(r.guardReason || (r.guardStatus === 'passed' ? '未命中拦截规则' : '')) + '</span></div></div>' : '')
      + '<div class="wx-run-block"><b>动作时间线</b>'
        + (ev === undefined ? '<div class="dim">读取中…</div>'
          : (ev.length ? '<ul class="wx-run-events">' + ev.map(function (e) {
            return '<li><span class="dim">' + esc(runTime(e.createdAt)) + '</span>'
              + '<span class="tag tbd">' + esc(RUN_EVENT[e.action] || e.action) + '</span>'
              + '<span>' + esc(e.note || '') + '</span></li>';
          }).join('') + '</ul>' : '<div class="dim">还没有动作记录</div>'))
      + '</div>'
      + '<div class="wx-run-block"><b>人工结论</b>'
        + (r.resolution && r.resolution !== 'none'
          ? '<div class="wx-bind-act"><span class="tag green">' + esc(RUN_RESOLUTION[r.resolution] || r.resolution) + '</span>'
            + '<span class="dim">' + esc(r.resolutionNote || '') + (r.resolvedAt ? ' · ' + esc(runTime(r.resolvedAt)) : '') + '</span></div>'
          : '<div class="wx-bind-act"><span class="dim">未对账</span>'
            + '<button type="button" class="chip" data-run-resolve="confirmed_sent">确认已发</button>'
            + '<button type="button" class="chip" data-run-resolve="confirmed_failed">确认未发</button></div>')
      + '</div>'
      + '</div>';
    return h;
  }
  /* 单条执行记录（会话行下方列表与详情）：问 / 答 / 状态 / 动作，点「详情」展开时间线 */
  function runItemHtml(r) {
    const note = WK.runNotes[r.id];
    return '<div class="wx-run-item" data-run="' + n(r.id) + '">'
      + '<div class="wx-run-head">' + runStateTag(r) + runOriginTag(r)
        + '<span class="dim">' + esc(runTime(r.updatedAt || r.createdAt)) + '</span>'
        + (r.latencyMs ? '<span class="dim">' + (Math.round(r.latencyMs / 100) / 10) + ' 秒</span>' : '')
        + (r.resendOf ? '<span class="dim">重发自 #' + n(r.resendOf) + '</span>' : '')
      + '</div>'
      + '<div class="wx-run-q"><b>问</b><span>' + esc(String(r.inboundText || '（没有取到消息正文）').replace(/\s+/g, ' ').slice(0, 160)) + '</span></div>'
      + '<div class="wx-run-a"><b>答</b><span>' + esc(String(r.finalText || r.draftText || '（未生成）').replace(/\s+/g, ' ').slice(0, 160)) + '</span></div>'
      + (r.guardReason && r.state !== 'sent' ? '<div class="wx-run-guard">' + esc(r.guardReason) + '</div>' : '')
      + runActions(r)
      + runEditorBox(r)
      + (WK.openRun === r.id ? runDetailHtml(r) : '')
      + (note ? '<div class="wx-run-note">' + esc(note) + '</div>' : '')
      + '</div>';
  }
  function wireRunActions(el) {
    el.querySelectorAll('[data-run-open]').forEach(function (b) {
      b.addEventListener('click', function () { runOpen(Number(b.dataset.runOpen)); });
    });
    el.querySelectorAll('[data-run-compose]').forEach(function (b) {
      b.addEventListener('click', function () { runCompose(Number(b.dataset.runCompose), 'send'); });
    });
    el.querySelectorAll('[data-run-resend]').forEach(function (b) {
      b.addEventListener('click', function () { runCompose(Number(b.dataset.runResend), 'resend'); });
    });
    el.querySelectorAll('[data-run-block]').forEach(function (b) {
      b.addEventListener('click', function () { runBlock(Number(b.dataset.runBlock)); });
    });
    el.querySelectorAll('[data-run-handled]').forEach(function (b) {
      b.addEventListener('click', function () { runHandled(Number(b.dataset.runHandled)); });
    });
    el.querySelectorAll('[data-run-resolve]').forEach(function (b) {
      b.addEventListener('click', function () { runResolve(b.closest('[data-run]').dataset.run, b.dataset.runResolve); });
    });
    el.querySelectorAll('[data-run-cancel]').forEach(function (b) {
      b.addEventListener('click', function () { WK.runEditor = null; renderWaker(); });
    });
    el.querySelectorAll('[data-run-text]').forEach(function (ta) {
      ta.addEventListener('input', function () { if (WK.runEditor) WK.runEditor.text = ta.value; });
    });
    el.querySelectorAll('[data-run-go]').forEach(function (b) {
      b.addEventListener('click', function () {
        const row = b.closest('[data-run]');
        const ta = row && row.querySelector('[data-run-text]');
        const e = WK.runEditor;
        if (!row || !e) return;
        runSend(Number(row.dataset.run), e.mode, ta ? ta.value : '');
      });
    });
  }
  function runById(id) {
    const rid = Number(id);
    const hit = WK.runs.filter(function (r) { return r.id === rid; })[0];
    if (hit) return hit;
    const keys = Object.keys(WK.chatRuns);
    for (let i = 0; i < keys.length; i++) {
      const list = WK.chatRuns[keys[i]].items || [];
      const x = list.filter(function (r) { return r.id === rid; })[0];
      if (x) return x;
    }
    return null;
  }
  function patchRunEverywhere(run) {
    if (!run) return;
    WK.runs = WK.runs.map(function (r) { return r.id === run.id ? run : r; });
    Object.keys(WK.chatRuns).forEach(function (cid) {
      const st = WK.chatRuns[cid];
      if (st.items) st.items = st.items.map(function (r) { return r.id === run.id ? run : r; });
    });
  }
  function runOpen(id) {
    if (WK.openRun === id) { WK.openRun = 0; renderWaker(); return; }
    WK.openRun = id;
    if (WK.runEvents[id] === undefined) {
      S.bridge.get('/waker/runs/detail?id=' + encodeURIComponent(id), 20000).then(function (j) {
        if (j && j.ok) {
          WK.runEvents[id] = j.events || [];
          patchRunEverywhere(j.run);
        } else {
          WK.runNotes[id] = '✖ ' + ((j && (j.note || j.code)) || '读取明细失败');
        }
        renderWaker();
      }).catch(function (e) {
        WK.runNotes[id] = '✖ ' + String((e && e.message) || e).slice(0, 80);
        renderWaker();
      });
    }
    renderWaker();
  }
  function runCompose(id, mode) {
    const r = runById(id);
    if (!r) return;
    const key = mode === 'resend' ? (String(Date.now()) + '-' + Math.random().toString(36).slice(2, 8)) : '';
    WK.runEditor = { id: id, mode: mode, text: r.finalText || r.draftText || '', key: key };
    WK.openRun = 0;
    renderWaker();
  }
  async function runSend(id, mode, text) {
    const r = runById(id);
    if (!r) return;
    const body = String(text || '').trim();
    if (!body) { WK.runNotes[id] = '✖ 正文不能为空'; renderWaker(); return; }
    const preview = body.replace(/\s+/g, ' ').slice(0, 120);
    const ok = await OWGlass.confirm({
      title: '把这条回复真的发到微信「' + (r.chatName || r.chatId) + '」？',
      message: preview + '\n\n发错群的话 2 分钟内在微信里右键「撤回」；报价、承诺类内容会被拦下。',
      okText: '发送',
      tone: 'danger'
    });
    if (!ok) return;
    if (WK.runBusy[id]) return;
    const e = WK.runEditor || {};
    const path = mode === 'resend' ? '/waker/runs/resend' : '/waker/runs/send';
    const payload = mode === 'resend'
      ? { id: id, text: body, confirm: true, key: e.key || String(Date.now()) }
      : { id: id, text: body, confirm: true };
    WK.runBusy[id] = true; WK.runNotes[id] = '发送中…'; renderWaker();
    S.bridge.post(path, payload, 120000).then(function (j) {
      delete WK.runBusy[id];
      if (!j || !j.ok) {
        WK.runNotes[id] = '✖ ' + ((j && (j.note || j.code)) || '发送失败');
        return wakerRefreshStatus();
      }
      WK.runEditor = null;
      WK.runNotes[id] = mode === 'resend' ? '✅ 已重发，新的明细已留档' : '✅ 已发送，结果已落回这条明细';
      return wakerRefreshStatus();
    }).catch(function (e) {
      delete WK.runBusy[id];
      WK.runNotes[id] = '✖ 请求失败：' + String((e && e.message) || e).slice(0, 80);
      wakerRefreshStatus();
    });
  }
  function runBlock(id) {
    const r = runById(id);
    if (!r) return;
    WK.runBusy[id] = true; WK.runNotes[id] = '';
    S.bridge.post('/waker/runs/block', { id: id }, 20000).then(function (j) {
      delete WK.runBusy[id];
      WK.runNotes[id] = j && j.ok ? '已拦截：保留原稿和命中原因' : ('✖ ' + ((j && (j.note || j.code)) || '拦截失败'));
      return wakerRefreshStatus();
    }).catch(function (e) {
      delete WK.runBusy[id];
      WK.runNotes[id] = '✖ ' + String((e && e.message) || e).slice(0, 80);
      wakerRefreshStatus();
    });
  }
  function runHandled(id) {
    const r = runById(id);
    if (!r) return;
    WK.runBusy[id] = true; WK.runNotes[id] = '';
    S.bridge.post('/waker/runs/handled', { id: id }, 20000).then(function (j) {
      delete WK.runBusy[id];
      WK.runNotes[id] = j && j.ok ? '已标记人工处理，不会再让 AI 跟这条' : ('✖ ' + ((j && (j.note || j.code)) || '操作失败'));
      return wakerRefreshStatus();
    }).catch(function (e) {
      delete WK.runBusy[id];
      WK.runNotes[id] = '✖ ' + String((e && e.message) || e).slice(0, 80);
      wakerRefreshStatus();
    });
  }
  async function runResolve(id, resolution) {
    const note = await OWGlass.prompt({
      title: '记录人工结论',
      message: '为这条明细写一条对账备注（可留空）。',
      label: '备注',
      okText: '保存'
    });
    if (note == null) return;
    const r = runById(Number(id));
    if (!r) return;
    S.bridge.post('/waker/runs/resolve', { id: Number(id), resolution: resolution, note: note }, 20000).then(function (j) {
      WK.runNotes[Number(id)] = j && j.ok ? '已记录人工结论' : ('✖ ' + ((j && (j.note || j.code)) || '对账失败'));
      return wakerRefreshStatus();
    }).catch(function (e) {
      WK.runNotes[Number(id)] = '✖ ' + String((e && e.message) || e).slice(0, 80);
      wakerRefreshStatus();
    });
  }

  /* ---------------- 接入说明与 AI 帮手（只读定位 / 向导可用性 / QoderWake 引导） ----------------
   * 公共核心构建不含取密钥工具：桥返回 wizard.available=false 时本区只显示说明，不提供执行按钮；
   * 带本机工具的构建仍走 /wechat/keys/*（风险步骤二次确认、日志只显示脱敏尾）。 */
  const WXSET = {
    ready: false, loading: false, err: '', msg: '',
    locate: null, watcher: null, send: null, wizard: null, wake: null, cfg: null,
    polling: null, busy: ''
  };
  /* 六步的机器名 → 小白看得懂的话（键与 scripts/lib/wechat/wizard.js 对齐） */
  const WX_PLAIN_STEP = {
    doctor: { t: '看看电脑和微信合不合适', d: '只检查不改动：确认微信版本、数据位置和运行条件。' },
    prepare: { t: '给微信做一份临时副本', d: '会先退出微信、把原始数据备份好，再在副本上操作。' },
    capture: { t: '获取钥匙', d: '在副本上抓取解开聊天记录的钥匙；如果停在扫码页，用手机微信扫一下。' },
    verify: { t: '核对钥匙', d: '用钥匙逐个试着打开数据库，确认都能用。' },
    decrypt: { t: '解开聊天记录', d: '把加密的聊天记录解开，只放在这台电脑的工作目录里。' },
    restore: { t: '恢复正常微信', d: '收拾临时副本，把原始数据放回去，重新打开微信。' }
  };
  function stepPlain(s) {
    return WX_PLAIN_STEP[s && s.k] || { t: (s && s.label) || '这一步', d: (s && s.desc) || '' };
  }
  function setupWizardState() {
    const w = WXSET.wizard || {};
    const steps = Array.isArray(w.steps) ? w.steps : [];
    const doneN = steps.filter(function (s) { return s.done; }).length;
    return { w: w, steps: steps, doneN: doneN, allDone: steps.length > 0 && doneN === steps.length, next: steps.filter(function (s) { return !s.done; })[0] || null };
  }
  function setupProgress(foundWx, keysDone, wakeOk) {
    const items = [['找到微信', foundWx], ['拿到钥匙', keysDone], ['装上 AI 帮手', wakeOk]];
    return '<div class="wx-guide-progress">' + items.map(function (it, i) {
      return '<span class="wx-gp' + (it[1] ? ' ok' : '') + '"><i>' + (it[1] ? '' : (i + 1)) + '</i>' + esc(it[0]) + '</span>';
    }).join('') + '</div>';
  }
  async function setupStepRun(k) {
    const w = WXSET.wizard || {};
    const s = (w.steps || []).filter(function (x) { return x.k === k; })[0] || {};
    if (!s.ready || WXSET.busy) return;
    const p = stepPlain(s);
    if (s.risky) {
      const ok = await OWGlass.confirm({
        title: p.t,
        message: p.d + '\n\n开始后微信会退出一下；原始数据会先备份，之后可以用最后一步「恢复正常微信」找回。',
        okText: '现在开始',
        tone: 'danger'
      });
      if (!ok) return;
    }
    WXSET.busy = k; WXSET.msg = '正在开始：' + p.t; renderSetup();
    S.bridge.post('/wechat/keys/job', { step: k, confirm: !!s.risky }, 30000).then(function (j) {
      if (!j || !j.ok) throw new Error((j && (j.note || j.code)) || '没启动成功');
      if (j.wizard) WXSET.wizard = j.wizard;
      WXSET.busy = ''; WXSET.msg = '已开始：' + p.t; renderSetup(); startWizardPoll();
    }).catch(function (e) {
      WXSET.busy = ''; WXSET.msg = '✖ ' + String((e && e.message) || e).slice(0, 80); renderSetup();
    });
  }
  function setupCancel() {
    S.bridge.post('/wechat/keys/job/cancel', {}, 15000).then(function (j) {
      WXSET.msg = (j && j.ok) ? '已经让它停下，当前步骤会安全收尾' : ('✖ ' + ((j && j.note) || '这一步没法中断'));
      renderSetup();
    }).catch(function (e) { WXSET.msg = '✖ ' + String((e && e.message) || e).slice(0, 60); renderSetup(); });
  }
  function startWizardPoll() {
    if (WXSET.polling) return;
    WXSET.polling = setInterval(function () {
      S.bridge.get('/wechat/keys/job', 15000).then(function (j) {
        if (!j || !j.ok) return;
        WXSET.wizard = j.wizard;
        renderSetup();
        if (!j.wizard.running) {
          clearInterval(WXSET.polling); WXSET.polling = null;
          const job = j.wizard.job || {};
          const jp = stepPlain({ k: job.step, label: job.label });
          WXSET.msg = job.status === 'done' ? '✅ 完成了：' + jp.t
            : job.status === 'failed' ? '✖ 这一步没成功：' + jp.t + '。点「技术详情」看原因，或者再试一次。'
            : '· ' + jp.t + ' ' + (job.status || '');
          setupEnsure(true);
          /* 解密完成后数据目录有了新库：刷新定位并提示重建页面数据 */
          if (job.step === 'decrypt' && job.status === 'done') loadSnapIfReady();
        }
      }).catch(function () { /* 下一轮 */ });
    }, 1800);
  }
  function loadSnapIfReady() {
    reloadSnap().then(function () { rerenderAll(); });
  }
  function setupEnsure(force) {
    if (!BRIDGE_ON) { WXSET.ready = true; WXSET.err = ''; renderSetup(); return Promise.resolve(); }
    if (WXSET.loading) return Promise.resolve();
    if (WXSET.ready && !force) return Promise.resolve();
    WXSET.loading = true; WXSET.err = ''; renderSetup();
    const get = function (p, ms) {
      return S.bridge.get(p, ms).catch(function (e) { return { ok: false, note: String((e && e.message) || e) }; });
    };
    return Promise.all([
      get('/wechat/locate?quiet=1', 30000),
      get('/wechat/keys/job', 15000),
      get('/config', 25000),
      get('/waker/status', 90000)
    ]).then(function (rs) {
      WXSET.loading = false; WXSET.ready = true;
      const loc = rs[0] || {}, job = rs[1] || {}, cfg = rs[2] || {}, st = rs[3] || {};
      if (loc.ok) { WXSET.locate = loc.locate; WXSET.watcher = loc.watcher; WXSET.send = loc.send; }
      else WXSET.err = loc.note || '本机扫描失败';
      if (job.ok) WXSET.wizard = job.wizard;
      if (cfg.ok) WXSET.cfg = cfg;
      WXSET.wake = st.ok ? st : null;
      renderSetup();
      if (WXSET.wizard && WXSET.wizard.running) startWizardPoll();
    }).catch(function (e) {
      WXSET.loading = false; WXSET.ready = true;
      WXSET.err = '请求失败：' + String((e && e.message) || e).slice(0, 80);
      renderSetup();
    });
  }
  function setupLocateHtml() {
    const L = WXSET.locate || {};
    if (L.available === false) {
      return '<div class="card pad wx-guide"><div class="wx-guide-head"><span class="wx-guide-num">1</span><h3>本机微信接入</h3>'
        + '<span class="tag tbd">当前构建未提供</span></div>'
        + '<p class="wx-guide-lead">公共核心构建不扫描本机微信、也不提供密钥提取工具。已有的 data/wechat.js 快照仍可只读查看；'
        + '如需在本机接入微信，请使用带本机工具的构建。</p></div>';
    }
    const app = L.app || {}, ct = L.container || {}, work = L.work || {}, keys = work.keys || {}, dec = work.decrypted || {};
    const accounts = Array.isArray(L.accounts) ? L.accounts : [];
    const found = !!app.exists;
    const tag = function (ok, onTxt, offTxt) { return '<span class="tag ' + (ok ? 'green' : 'tbd') + '">' + esc(ok ? onTxt : offTxt) + '</span>'; };
    const accTxt = accounts.length
      ? accounts.map(function (a) { return esc(a.id) + '（' + n(a.dbCount) + ' 个聊天数据库）'; }).join('、')
      : '';
    return '<div class="card pad wx-guide' + (found ? ' ok' : '') + '">'
      + '<div class="wx-guide-head"><span class="wx-guide-num">1</span><h3>找到你电脑上的微信</h3>'
        + (found ? '<span class="tag green">已找到</span>' : '<span class="tag tbd">还没找到</span>') + '</div>'
      + '<p class="wx-guide-lead">' + (found
        ? '已找到微信' + (app.version ? ' ' + esc(app.version) : '') + (accTxt ? '，也找到了你的聊天数据。' : '，但还没找到登录后的聊天数据——先在微信里登录一次，再点「重新查找」。')
        : '这台电脑上还没找到微信。先安装并登录电脑版微信，再回来点「重新查找」。') + '</p>'
      + '<div class="wx-guide-act">'
        + '<button type="button" class="btn' + (found ? '' : ' primary') + '" data-wx-rescan>' + (found ? '重新查找' : '查找微信') + '</button>'
        + '<a class="chip" href="weixin://">打开微信</a>'
        + '<span class="dim">只查看，不会改动你的微信</span></div>'
      + '<details class="wx-more"><summary>技术详情</summary>'
        + '<div class="wx-setup-kv"><span class="dim">微信客户端</span>' + tag(app.exists, '已找到', '未找到')
          + (app.version ? '<b>' + esc(app.version) + '</b>' : '') + '<code>' + esc(app.path || '—') + '</code></div>'
        + '<div class="wx-setup-kv"><span class="dim">数据容器</span>' + tag(ct.exists, '已找到', '未找到')
          + (ct.backup ? '<span class="tag amber">有 .sabak 备份</span>' : '') + '<code>' + esc(ct.path || '—') + '</code></div>'
        + '<div class="wx-setup-kv"><span class="dim">账号目录</span>' + (accTxt || '<span class="dim">未找到</span>') + '</div>'
        + '<div class="wx-setup-kv"><span class="dim">流程</span>' + tag(!!(work.state && work.state.stage && work.state.stage !== 'none'), '进行过（' + esc((work.state && work.state.stage) || '') + '）', '未开始')
          + '<span class="dim">密钥表</span>' + tag(keys.exists, '有（' + n(keys.matched) + '/' + n(keys.total) + '）', '无')
          + '<span class="dim">解密库</span>' + tag(dec.exists, '有（' + n(dec.files) + ' 个）', '无')
          + '<span class="dim">工作副本</span>' + tag(work.clone && work.clone.exists, '存在', '无') + '</div>'
        + '<div class="wx-setup-kv"><span class="dim">扫描只读；微信、容器或账号变化时这张卡会自动刷新</span></div>'
      + '</details></div>';
  }
  function setupWizardHtml() {
    const W0 = WXSET.wizard || {};
    if (W0.available === false) {
      return '<div class="card pad wx-guide"><div class="wx-guide-head"><span class="wx-guide-num">2</span><h3>获取聊天记录的钥匙</h3>'
        + '<span class="tag tbd">当前构建未提供</span></div>'
        + '<p class="wx-guide-lead">公共核心构建不含本机微信密钥提取 / 解密工具，因此不提供密钥向导与实时同步。'
        + '把本机构建生成的 data/wechat.js 快照放进数据目录后，群聊与待回消息仍可只读查看。</p></div>';
    }
    const W = setupWizardState();
    const w = W.w, steps = W.steps, job = w.job || {};
    const cur = w.running ? (steps.filter(function (s) { return s.running; })[0] || null) : W.next;
    const p = cur ? stepPlain(cur) : null;
    const segs = (steps.length ? steps : [{ k: 'doctor' }, { k: 'prepare' }, { k: 'capture' }, { k: 'verify' }, { k: 'decrypt' }, { k: 'restore' }])
      .map(function (s, i) {
        return '<i class="wx-seg' + (s.done ? ' done' : s.running ? ' run' : '') + '" data-tip="第 ' + (i + 1) + ' 步：' + esc(stepPlain(s).t) + '"></i>';
      }).join('');
    let lead;
    if (w.running && p) lead = '正在：' + p.t + '。' + p.d + ' 做的时候先别关微信、别关机，等它自己走完。';
    else if (W.allDone) lead = '六步都完成了，钥匙和聊天记录都在你电脑上。以后有新消息会自动更新，不用再取一次。';
    else if (W.next) {
      const prepped = steps.some(function (s) { return s.k === 'prepare' && s.done; });
      lead = (W.doneN ? '下一步：' : '第一步：') + stepPlain(W.next).t + '。' + stepPlain(W.next).d
        + (prepped ? ' 原始数据已经备份，中途可以停。' : ' 中途可以停。');
    } else lead = '先点下面的按钮，检查一下这台电脑能不能取钥匙。';
    let act;
    if (w.running) act = '<button type="button" class="btn danger" data-wx-cancel>停下来</button><span class="dim">当前步骤会安全收尾，已备份的数据不会丢</span>';
    else if (W.allDone) act = '<button type="button" class="btn primary" data-wx-gogroups>去看看我的群聊</button><button type="button" class="chip" data-wx-rebuild>刷新数据</button>';
    else if (W.next) act = '<button type="button" class="btn primary" data-wx-next' + (WXSET.busy ? ' disabled' : '') + '>'
      + (W.doneN ? '继续：' : '开始：') + esc(stepPlain(W.next).t) + '</button><span class="dim">第 ' + (W.doneN + 1) + '/6 步 · 大约 1–3 分钟</span>';
    else act = '<button type="button" class="btn primary" data-wx-refreshsteps>重新读取步骤</button>';
    const rows = steps.map(function (s) {
      const sp = stepPlain(s);
      const stTag = s.running ? '<span class="tag amber">在做</span>'
        : s.done ? '<span class="tag green">完成</span>'
          : s.ready ? '' : '<span class="tag tbd">等前面完成</span>';
      const btn = s.running ? '' : '<button type="button" class="chip" data-wx-step="' + esc(s.k) + '"'
        + (s.ready && !WXSET.busy ? '' : ' disabled') + '>' + (s.done ? '重做' : '执行') + '</button>';
      return '<li><div class="ws-main"><div class="ws-label">' + esc(sp.t) + (s.risky ? ' <span class="tag amber">中途微信会退出</span>' : '') + '</div>'
        + '<div class="ws-desc">' + esc(sp.d) + '</div>'
        + '<div class="ws-desc"><code>' + esc(s.label || s.k) + '</code>' + (s.note ? ' · <b>' + esc(s.note) + '</b>' : '') + '</div></div>'
        + '<div class="ws-act">' + stTag + btn + '</div></li>';
    }).join('');
    const tail = String(w.logTail || '').slice(-4000);
    return '<div class="card pad wx-guide' + (W.allDone ? ' ok' : '') + '">'
      + '<div class="wx-guide-head"><span class="wx-guide-num">2</span><h3>获取聊天记录的钥匙</h3>'
        + (w.running ? '<span class="tag amber">进行中 · 第 ' + Math.min(6, W.doneN + 1) + '/6 步</span>'
          : W.allDone ? '<span class="tag green">已完成</span>'
            : '<span class="tag tbd">第 ' + Math.min(6, W.doneN + 1) + '/6 步</span>') + '</div>'
      + '<div class="wx-progress-seg">' + segs + '</div>'
      + '<p class="wx-guide-lead">' + lead + '</p>'
      + '<div class="wx-guide-act">' + act + '</div>'
      + (WXSET.msg ? '<p class="wx-guide-lead">' + esc(WXSET.msg) + '</p>' : '')
      + '<details class="wx-more"><summary>技术详情</summary>'
        + '<ul class="wx-step-list">' + (rows || '<li><span class="dim">没读到步骤，点上面的「重新读取步骤」</span></li>') + '</ul>'
        + '<div class="wx-bind-act" style="margin-top:8px">'
          + '<button type="button" class="chip" data-wx-rebuild>用已解密的库刷新页面数据</button>'
          + '<span class="dim">' + (job.status ? '上次：' + esc((job.label || job.step || '')) + ' ' + esc(job.status || '') : '日志只保留脱敏过的末尾') + '</span></div>'
        + (tail ? '<pre class="wx-log">' + esc(tail) + '</pre>' : '')
      + '</details></div>';
  }
  function setupWakeHtml() {
    const wake = WXSET.wake || {};
    const cfg = WXSET.cfg || {};
    const qw = cfg.qoderwake || {};
    const ok = !!wake.available;
    const ver = (wake.status && wake.status.version) || '';
    const link = function (href, label, cls) {
      return '<a class="' + (cls || 'chip') + '" href="' + esc(S.safeUrl(href)) + '" target="_blank" rel="noopener">' + esc(label) + '</a>';
    };
    const act = ok
      ? '<button type="button" class="btn primary" data-wx-gowaker>去绑定</button><a class="chip" href="weixin://">打开微信</a>'
      : (qw.downloadUrl
        ? link(qw.downloadUrl, '下载 QoderWake', 'btn primary') + '<button type="button" class="chip" data-wx-wakecheck>我装好了，重新检查</button>'
        : '<button type="button" class="chip" data-wx-wakecheck>我装好了，重新检查</button><span class="dim">还没有安装包：向帮你开通工作台的同事或管理员要 QoderWake for macOS。</span>');
    return '<div class="card pad wx-guide' + (ok ? ' ok' : '') + '">'
      + '<div class="wx-guide-head"><span class="wx-guide-num">3</span><h3>装上 AI 帮手（QoderWake）</h3>'
        + (ok ? '<span class="tag green">已装好</span>' : '<span class="tag tbd">还没装</span>') + '</div>'
      + '<p class="wx-guide-lead">' + (ok
        ? '本机版本' + (ver ? ' ' + esc(ver) : '') + '。到「AI 分身」挑一个群或私聊绑定，它就能帮你先写回复。'
        : '想让 AI 帮你写回复，需要先装 QoderWake：下载安装、登录、建一个帮手，再回来这里。不装也不影响看群聊和待回消息。') + '</p>'
      + '<div class="wx-guide-act">' + act + '</div>'
      + '<details class="wx-more"><summary>技术详情</summary>'
        + '<div class="wx-setup-kv">' + (ok
          ? '<span class="tag green">QoderWake 可用</span>' + (ver ? '<b>' + esc(ver) + '</b>' : '')
          : '<span class="tag tbd">未找到本机 qoderwake</span><span class="dim">QODERWAKE_BIN / ~/.qoderwake / PATH</span>')
          + (qw.docsUrl ? link(qw.docsUrl, '使用文档') : '') + '</div>'
        + (!qw.downloadUrl ? '<div class="wx-setup-kv"><span class="dim">未配置官方下载链接：在 <code>config.json</code> 设置 <code>qoderwake.downloadUrl</code>（仅接受 https），或向管理员索取安装包。</span></div>' : '')
        + '<div class="wx-setup-kv"><span class="dim">装好后：登录 → 至少建一个 Waker 帮手 → 回到「AI 分身」绑定；要自动回复再在上面打开两个开关。</span></div>'
      + '</details></div>';
  }
  function renderSetup() {
    const hint = document.getElementById('wx-setup-hint');
    const f = document.getElementById('wxSetupFilters');
    const lc = document.getElementById('wxSetupLocate');
    const wz = document.getElementById('wxSetupWizard');
    const wk = document.getElementById('wxSetupWake');
    const L = WXSET.locate || {};
    const foundWx = !!(L.app && L.app.exists);
    const keysDone = !!(L.work && L.work.keys && L.work.keys.exists)
      || !!((WXSET.wizard && WXSET.wizard.steps) || []).some(function (s) { return s.k === 'decrypt' && s.done; });
    const wakeOk = !!(WXSET.wake && WXSET.wake.available);
    if (hint) {
      hint.textContent = !BRIDGE_ON ? '本地服务没开'
        : WXSET.loading ? '正在看…'
        : WXSET.err && !WXSET.locate ? '没扫描成功'
        : (L.available === false ? '当前构建不含本机微信工具（快照只读）'
          : (foundWx ? '微信已找到' : '还没找到微信') + ' · ' + (keysDone ? '钥匙已拿到' : '还没拿钥匙'));
    }
    if (f) {
      f.innerHTML = setupProgress(foundWx, keysDone, wakeOk)
        + '<button type="button" class="chip" id="wxSetupScan">重新检查</button>'
        + '<span class="dim">密钥和解密副本只放在本机 ~/.open-workbench/wx/（0600）</span>';
      const sc = document.getElementById('wxSetupScan');
      if (sc) sc.addEventListener('click', function () { setupEnsure(true); });
    }
    if (!lc || !wz || !wk) return;
    if (!BRIDGE_ON) {
      lc.innerHTML = '<div class="card pad wx-empty"><h3>本地服务没开</h3>'
        + '<p class="dim">接入微信要靠本机服务。回到启动工作台的窗口，确认它还在运行，然后刷新本页。</p></div>';
      wz.innerHTML = ''; wk.innerHTML = '';
      return;
    }
    if (WXSET.loading && !WXSET.locate) {
      lc.innerHTML = '<div class="card pad dim">正在看这台电脑上的微信…</div>';
      wz.innerHTML = ''; wk.innerHTML = '';
      return;
    }
    if (WXSET.err && !WXSET.locate) {
      lc.innerHTML = '<div class="card pad wx-empty"><h3>没扫描成功</h3><p class="dim">' + esc(WXSET.err) + '</p>'
        + '<div class="wx-guide-act"><button type="button" class="btn primary" data-wx-rescan>再试一次</button></div></div>';
      wz.innerHTML = ''; wk.innerHTML = '';
      const rs0 = lc.querySelector('[data-wx-rescan]');
      if (rs0) rs0.addEventListener('click', function () { setupEnsure(true); });
      return;
    }
    lc.innerHTML = setupLocateHtml();
    wz.innerHTML = setupWizardHtml();
    wk.innerHTML = setupWakeHtml();
    lc.querySelectorAll('[data-wx-rescan]').forEach(function (b) {
      b.addEventListener('click', function () { setupEnsure(true); });
    });
    wz.querySelectorAll('[data-wx-step]').forEach(function (b) {
      b.addEventListener('click', function () { setupStepRun(b.dataset.wxStep); });
    });
    const nx = wz.querySelector('[data-wx-next]');
    if (nx) nx.addEventListener('click', function () {
      const W = setupWizardState();
      if (W.next) setupStepRun(W.next.k); else setupEnsure(true);
    });
    const rf = wz.querySelector('[data-wx-refreshsteps]');
    if (rf) rf.addEventListener('click', function () { setupEnsure(true); });
    const cc = wz.querySelector('[data-wx-cancel]');
    if (cc) cc.addEventListener('click', setupCancel);
    wz.querySelectorAll('[data-wx-rebuild]').forEach(function (rb) {
      rb.addEventListener('click', function () { doRefresh(); });
    });
    const gg = wz.querySelector('[data-wx-gogroups]');
    if (gg) gg.addEventListener('click', function () { TABS && TABS.set('ledger'); });
    const gw = wk.querySelector('[data-wx-gowaker]');
    if (gw) gw.addEventListener('click', function () { TABS && TABS.set('waker'); });
    const wc = wk.querySelector('[data-wx-wakecheck]');
    if (wc) wc.addEventListener('click', function () { setupEnsure(true); });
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

  /* ---------------- 按客户构建（圈选群聊/私聊 + 记录窗口 → 同步本体） ----------------
   * 只写范围（会话 id + 窗口）到 tools/wechat_groups.json（L2 构建输入），桥随后重建快照与本体生效图；
   * 聊天正文不复制、不上传。私聊在本体里合成为 single 群形态会话（对端人 + 未回信号）。 */
  function allCustomerNames() {
    const eff = window.__ONTOLOGY_EFFECTIVE__, GM = window.OW_GRAPH_MODEL;
    const g = (eff && GM && GM.asGraph) ? GM.asGraph(eff) : null;
    if (!g) return [];
    return Object.keys(g.objects).map(function (k) { return g.objects[k]; })
      .filter(function (o) { return o && o.type === 'customer' && o.name; })
      .map(function (o) { return String(o.name); })
      .sort(function (a, b) { return a.localeCompare(b, 'zh'); });
  }
  function scopeSel(st) {
    if (st.sel && st.sel.forCust === st.cust) return st.sel;
    const sc = (SCOPES && st.cust && SCOPES[st.cust]) || null;
    const groups = {}, singles = {};
    ((sc && sc.groups) || []).forEach(function (id) { groups[id] = true; });
    ((sc && sc.singles) || []).forEach(function (id) { singles[id] = true; });
    st.sel = { forCust: st.cust, groups: groups, singles: singles, win: sc ? Number(sc.windowDays) : 30 };
    return st.sel;
  }
  function fmtBuildAt(s) {
    const d = new Date(s);
    if (!isFinite(d.getTime())) return '';
    const p = function (x) { return String(x).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  const WIN_LABEL = { 7: '近 7 天', 30: '近 30 天', 0: '整个快照窗口' };

  function scopeRowHtml(kind, id, name, sub, snip, checked) {
    return '<label class="wx-ck-row" data-search="' + esc(String(name + ' ' + id).toLowerCase()) + '">' +
      '<input type="checkbox" data-scope-' + kind + '="' + esc(id) + '"' + (checked ? ' checked' : '') + '>' +
      '<span class="wx-ck-main"><span class="mn">' + esc(name || id) + '</span>' +
        '<span class="sub">' + sub + '</span>' +
        (snip ? '<span class="wx-ck-snip">' + esc(snip) + '</span>' : '') + '</span></label>';
  }

  function renderBuild(v) {
    const el = document.getElementById('wxBuild');
    if (!el) return;
    const d = D(), st = ST.graph;
    const sc = (SCOPES && st.cust && SCOPES[st.cust]) || null;
    const sel = scopeSel(st);
    const names = allCustomerNames();
    const scopedKeys = Object.keys(SCOPES || {}).filter(function (k) { return names.indexOf(k) < 0; });
    const custOpts = '<option value="">选择客户…</option>' + scopedKeys.map(function (k) {
      return '<option value="' + esc(k) + '"' + (st.cust === k ? ' selected' : '') + '>' + esc(k) + '（已构建）</option>';
    }).join('') + names.map(function (k) {
      return '<option value="' + esc(k) + '"' + (st.cust === k ? ' selected' : '') + '>' + esc(k) + '</option>';
    }).join('');
    const status = sc
      ? '<span class="tag green">已构建</span> ' + n(sc.groups && sc.groups.length) + ' 群 · ' + n(sc.singles && sc.singles.length) + ' 私聊 · '
        + (WIN_LABEL[Number(sc.windowDays)] || '近 30 天') + (sc.at ? ' · ' + esc(fmtBuildAt(sc.at)) : '')
        + ' · <a href="ontology.html">本体管理已同步</a>'
      : '<span class="tag tbd">未构建</span> <span class="dim">圈选后构建，客户与这些群/私聊的连接会写进个人本体</span>';
    const gCount = Object.keys(sel.groups).length, sCount = Object.keys(sel.singles).length;

    let body = '';
    if (!d) body = '<div class="dim">本机还没有微信快照：先到「接入微信」接好并刷新一次，再来圈选。</div>';
    else if (!v.ok) body = '<div class="dim">本体生效图未就绪：先更新个人本体，再来按客户构建。</div>';
    else if (!st.cust) body = '<div class="dim">先选一个客户，再圈选与这个客户相关的群聊和私聊。</div>';
    else {
      const groups = (d.groups || []).slice().sort(function (a, b) {
        const ra = (a.custKeys || []).indexOf(st.cust) >= 0 ? 0 : 1, rb = (b.custKeys || []).indexOf(st.cust) >= 0 ? 0 : 1;
        return (ra - rb) || (n(b.atMe && b.atMe.unreplied) - n(a.atMe && a.atMe.unreplied)) || (n(b.msg && b.msg.d30) - n(a.msg && a.msg.d30)) || (n(b.lastMsgAt) - n(a.lastMsgAt));
      }).slice(0, 200);
      const singles = (d.singles || []).slice().sort(function (a, b) {
        return (n(b.unreplied) - n(a.unreplied)) || (n(b.lastMsgAt) - n(a.lastMsgAt));
      }).slice(0, 200);
      const gRows = groups.map(function (g) {
        const sub = custPills(g) + ' <span class="dim">成员 ' + n(g.memberCount) + ' · 近30天 ' + n(g.msg && g.msg.d30) + '</span>' +
          (n(g.atMe && g.atMe.all) ? ' <span class="tag ' + (g.atMe.unreplied ? 'red' : 'purple') + '">@我 ' + n(g.atMe.all) + (g.atMe.unreplied ? ' · 没回' : '') + '</span>' : '');
        const ats = g.recentAtMe || [];
        const snip = ats.length ? String((ats[ats.length - 1] && ats[ats.length - 1].text) || '') : String(g.lastSummary || '');
        return scopeRowHtml('g', g.id, g.name || g.id, sub, snip, !!sel.groups[g.id]);
      }).join('') || '<div class="dim">本机快照里没有群。</div>';
      const sRows = singles.map(function (s) {
        const sub = '<span class="dim">私聊 · 近7天 ' + n(s.msg && s.msg.d7) + ' · 近30天 ' + n(s.msg && s.msg.d30) + ' · 最近 ' + esc(ago(s.lastMsgAt)) + '</span>' +
          (s.unreplied ? ' <span class="tag amber">没回</span>' : '') + (s.unread ? ' <span class="tag red">未读 ' + n(s.unread) + '</span>' : '');
        return scopeRowHtml('s', s.id, s.name || s.id, sub, String(s.lastSummary || ''), !!sel.singles[s.id]);
      }).join('') || '<div class="dim">本机快照里没有私聊。</div>';

      body =
        '<details class="wx-scope" id="wxScopeBox"' + ((gCount || sCount) ? ' open' : '') + '>' +
          '<summary>圈选会话 <b id="wxScopeCount">' + gCount + ' 群 / ' + sCount + ' 私聊</b></summary>' +
          '<input class="chip" id="wxScopeQ" type="search" placeholder="过滤会话名 / ID" style="min-width:220px;margin:8px 0" />' +
          '<div class="wx-scope-cols">' +
            '<div class="wx-scope-col"><div class="wx-scope-h">群聊 <span class="dim" id="wxScopeGCount">共 ' + groups.length + ' 个，已选 ' + gCount + '</span>' +
              '<button type="button" class="chip" id="wxScopeRel">全选与客户相关的群</button></div>' +
              '<div class="wx-scope-list" id="wxScopeGroups">' + gRows + '</div></div>' +
            '<div class="wx-scope-col"><div class="wx-scope-h">私聊 <span class="dim" id="wxScopeSCount">共 ' + singles.length + ' 个，已选 ' + sCount + '</span>' +
              '<button type="button" class="chip" id="wxScopeUnrep">全选未回私聊</button></div>' +
              '<div class="wx-scope-list" id="wxScopeSingles">' + sRows + '</div></div>' +
          '</div>' +
        '</details>';
    }

    el.innerHTML = '<div class="card pad wx-build-card">' +
      '<div class="wx-build-hd"><b>按客户构建关系图谱</b><span class="dim">选客户 → 圈选群聊 / 私聊 → 选聊天记录窗口</span></div>' +
      '<div class="wx-build-row">' +
        '<select class="chip" id="wxBuildCust" data-tip="以客户为起点圈定入图会话">' + custOpts + '</select>' +
        '<select class="chip" id="wxBuildWin" data-tip="只影响统计口径：入图消息量按这个窗口计算">' +
          [7, 30, 0].map(function (k) {
            return '<option value="' + k + '"' + (Number(sel.win) === k ? ' selected' : '') + '>' + WIN_LABEL[k] + '</option>';
          }).join('') + '</select>' +
        '<button type="button" class="btn primary" id="wxBuildGo"' + (!st.cust || !d || !v.ok ? ' disabled' : '') + '>构建并同步本体</button>' +
        (sc ? '<button type="button" class="chip" id="wxBuildUn">撤销该客户构建</button>' : '') +
        '<span class="dim" id="wxBuildMsg"></span>' +
      '</div>' +
      '<div class="wx-build-status">' + status + '</div>' + body + '</div>';

    const cs = document.getElementById('wxBuildCust');
    if (cs) cs.addEventListener('change', function () { st.cust = cs.value; st.sel = null; renderGraph(); });
    const wn = document.getElementById('wxBuildWin');
    if (wn) wn.addEventListener('change', function () { scopeSel(st).win = Number(wn.value); });
    const go = document.getElementById('wxBuildGo');
    if (go) go.addEventListener('click', doBuild);
    const un = document.getElementById('wxBuildUn');
    if (un) un.addEventListener('click', doUnbuild);

    const syncCount = function () {
      const s = scopeSel(st), g = Object.keys(s.groups).length, p = Object.keys(s.singles).length;
      const c = document.getElementById('wxScopeCount');
      if (c) c.innerHTML = g + ' 群 / ' + p + ' 私聊';
      const gc = document.getElementById('wxScopeGCount');
      if (gc && d) gc.textContent = '共 ' + (d.groups || []).length + ' 个，已选 ' + g;
      const pc = document.getElementById('wxScopeSCount');
      if (pc && d) pc.textContent = '共 ' + (d.singles || []).length + ' 个，已选 ' + p;
    };
    el.querySelectorAll('[data-scope-g]').forEach(function (b) {
      b.addEventListener('change', function () {
        const s = scopeSel(st);
        if (b.checked) s.groups[b.dataset.scopeG] = true; else delete s.groups[b.dataset.scopeG];
        syncCount();
      });
    });
    el.querySelectorAll('[data-scope-s]').forEach(function (b) {
      b.addEventListener('change', function () {
        const s = scopeSel(st);
        if (b.checked) s.singles[b.dataset.scopeS] = true; else delete s.singles[b.dataset.scopeS];
        syncCount();
      });
    });
    const rel = document.getElementById('wxScopeRel');
    if (rel) rel.addEventListener('click', function () {
      const s = scopeSel(st);
      (d.groups || []).forEach(function (g) { if ((g.custKeys || []).indexOf(st.cust) >= 0) s.groups[g.id] = true; });
      renderBuild(v); /* 勾选状态需要回填到控件 */
    });
    const unrep = document.getElementById('wxScopeUnrep');
    if (unrep) unrep.addEventListener('click', function () {
      const s = scopeSel(st);
      (d.singles || []).forEach(function (x) { if (x.unreplied) s.singles[x.id] = true; });
      renderBuild(v);
    });
    const q = document.getElementById('wxScopeQ');
    if (q) q.addEventListener('input', function () {
      const k = String(q.value || '').trim().toLowerCase();
      el.querySelectorAll('.wx-ck-row').forEach(function (row) {
        row.style.display = (!k || String(row.dataset.search || '').indexOf(k) >= 0) ? '' : 'none';
      });
    });
  }

  function reloadEffectiveGraph() {
    return new Promise(function (resolve) {
      const s = document.createElement('script');
      s.src = '../data/ontology_effective.js?t=' + Date.now();
      s.onload = function () { resolve(true); };
      s.onerror = function () { resolve(false); };
      document.head.appendChild(s);
    });
  }
  function afterBuild(j) {
    if (j.meta) META = j.meta;
    if (j.state) STATE = j.state;
    SCOPES = j.scopes || SCOPES || {};
    ST.graph.sel = null;
    ST.graph.scope = 'all';
    return Promise.all([reloadSnap(), reloadEffectiveGraph()]).then(function () {
      rerenderAll();
      return j;
    });
  }
  function doBuild() {
    const st = ST.graph, sel = scopeSel(st);
    const groups = Object.keys(sel.groups), singles = Object.keys(sel.singles);
    const msg = document.getElementById('wxBuildMsg');
    if (!st.cust) { if (msg) msg.textContent = '先选择客户'; return; }
    if (!groups.length && !singles.length) { if (msg) msg.textContent = '至少圈选一个群或一个私聊'; return; }
    if (!BRIDGE_ON) { if (msg) msg.textContent = '构建需本地服务在线'; S.fresh.offlineBar(true); return; }
    const btn = document.getElementById('wxBuildGo');
    if (btn) { btn.disabled = true; btn.textContent = '构建中…'; }
    if (msg) msg.textContent = '正在同步快照并重建本体（约十几秒）…';
    const counts = groups.length + ' 群 / ' + singles.length + ' 私聊';
    S.bridge.put('/wechat', {
      action: 'build', custKey: st.cust, groups: groups, singles: singles, windowDays: sel.win
    }, 300000).then(function (j) {
      if (!j || !j.ok) throw new Error((j && j.note) || '构建失败');
      const ontBad = j.ontology && j.ontology.ok === false;
      return afterBuild(j).then(function (jj) {
        const m2 = document.getElementById('wxBuildMsg');
        if (m2) m2.textContent = ontBad
          ? '⚠ 会话范围已保存，但本体重建失败：' + String(jj.ontology.note || '').slice(0, 60)
          : '✅ 已构建并同步本体：' + counts;
      });
    }).catch(function (e) {
      const b2 = document.getElementById('wxBuildGo');
      if (b2) { b2.disabled = false; b2.textContent = '构建并同步本体'; }
      const m2 = document.getElementById('wxBuildMsg');
      if (m2) m2.textContent = '✖ ' + String(e.message || e).slice(0, 120);
    });
  }
  async function doUnbuild() {
    const st = ST.graph;
    if (!st.cust) return;
    if (!BRIDGE_ON) { const m = document.getElementById('wxBuildMsg'); if (m) m.textContent = '撤销需本地服务在线'; return; }
    const ok = await OWGlass.confirm({
      title: '撤销「' + st.cust + '」的构建？',
      message: '只回收构建时自动加的群绑定，手工绑定不动；本体生效图随后重建。',
      okText: '撤销并重建',
      tone: 'danger'
    });
    if (!ok) return;
    const btn = document.getElementById('wxBuildUn');
    if (btn) btn.disabled = true;
    const msg = document.getElementById('wxBuildMsg');
    if (msg) msg.textContent = '正在撤销并重建本体…';
    S.bridge.put('/wechat', { action: 'unbuild', custKey: st.cust }, 300000).then(function (j) {
      if (!j || !j.ok) throw new Error((j && j.note) || '撤销失败');
      return afterBuild(j).then(function () {
        const m2 = document.getElementById('wxBuildMsg');
        if (m2) m2.textContent = '✅ 已撤销「' + st.cust + '」的构建';
      });
    }).catch(function (e) {
      const b2 = document.getElementById('wxBuildUn');
      if (b2) b2.disabled = false;
      const m2 = document.getElementById('wxBuildMsg');
      if (m2) m2.textContent = '✖ ' + String(e.message || e).slice(0, 120);
    });
  }

  /* ---------------- 关系图谱（本体生效图单源 · 统一引擎 radial 布局） ----------------
   * 节点身份一律本体（群/客户/人），data/wechat.js 仅作分钟级活统计覆盖（权重/热态）。
   * 本体生效图未构建时空态降级，指引到本体管理页。 */
  function renderGraph() {
    const el = document.getElementById('wxGraph');
    if (!el) return;
    const st = ST.graph;
    const fEl = document.getElementById('wxGraphFilters');
    const eff = window.__ONTOLOGY_EFFECTIVE__;
    const GM = window.OW_GRAPH_MODEL;
    const wxLive = ((window.__SA_WECHAT__ || {}).groups) || [];
    const build = (st.cust && SCOPES && SCOPES[st.cust]) || null;
    const v = (eff && GM && window.OW_ONGRAPH)
      ? GM.wxRadialView(eff, { scope: st.scope, cust: st.cust, peopleTop: n(st.people), wxLive: wxLive, build: build })
      : { ok: false, missing: ['ontology'] };

    if (fEl) {
      let opts = (v.ok ? v.custOptions : []).map(function (c) {
        return '<option value="' + esc(c.k) + '"' + (st.cust === c.k ? ' selected' : '') + '>' + esc(c.k) + '</option>';
      }).join('');
      /* 已选客户还没有绑定群时（构建前），下拉里补一项，避免控件显示「全部客户」 */
      if (st.cust && !(v.ok && v.custOptions.some(function (c) { return c.k === st.cust; })))
        opts = '<option value="' + esc(st.cust) + '" selected>' + esc(st.cust) + '</option>' + opts;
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
      if (gc) gc.addEventListener('change', function () { st.cust = gc.value; st.sel = null; renderGraph(); });
      const gp = document.getElementById('wxGraphPeople');
      if (gp) gp.addEventListener('change', function () { st.people = Number(gp.value); renderGraph(); });
    }

    renderBuild(v);

    const hint = document.getElementById('wx-graph-hint');
    if (hint) {
      hint.textContent = v.ok
        ? '客户 ' + v.stats.cust + ' · 群 ' + v.stats.groups + (v.stats.singles ? '（私聊 ' + v.stats.singles + '）' : '')
          + (v.stats.unbound ? '（未绑定 ' + v.stats.unbound + '）' : '') + ' · 人 ' + v.stats.people
          + (v.stats.awaiting ? ' · @我待回 ' + v.stats.awaiting : '')
          + (build ? ' · 已按「' + st.cust + '」构建范围' : '')
        : '本体生效图未构建';
    }
    if (!v.ok) {
      el.innerHTML = '<div class="card pad wx-empty"><h3>本体生效图未就绪，图谱暂不可用</h3>'
        + '<p class="dim">关系图谱已并入个人本体（单源）：在本页点「刷新」更新「个人本体」，'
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
          const win = Number(dta.scopeWindow) || 0;
          return '<div class="tp-h">' + esc(dn(o.name)) + (dta.single ? '<span class="tag blue">私聊</span>' : '') + (dta.awaiting ? '<span class="tag amber">@我待回 ' + dta.awaiting + '</span>' : '') + '</div>'
            + '<div class="tp-d">消息 <b>' + n(dta.msgAll).toLocaleString() + '</b> 条' + (dta.msgD30 ? '（近30天 ' + n(dta.msgD30) + '）' : '')
            + (win && dta.msgWin ? '<br>构建窗口（' + (WIN_LABEL[win] || win + ' 天') + '）消息 <b>' + n(dta.msgWin) + '</b> 条' : '')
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
        + '<span class="lg"><i style="background:#0f9d58"></i>私聊会话（悬停看对端与窗口消息量）</span>'
        + '<span class="lg"><i style="background:transparent;box-shadow:0 0 0 1.5px #ffd9b3"></i>@我未回复</span>'
        + '<span class="lg"><i style="background:#94a3b8"></i>人（外环 · 悬停看名字）</span>'
    });
  }

  /* ---------------- 空态与新鲜度 ---------------- */
  function emptyHtml() {
    const bad = !!window.__SA_WECHAT_ERR__;
    const st = STATE || {};
    return '<div class="card pad wx-empty">' +
      '<h3>' + (bad ? '微信数据没加载出来' : '还没有微信办公快照') + '</h3>' +
      '<p class="dim">' + (bad
        ? '页面数据脚本没加载成功。先刷新一次；还不行，就看看本地服务是不是没开。'
        : '这里展示的是 data/wechat.js 只读快照：群聊、谁在找你、哪些 @ 还没回。公共核心构建不含本机取密钥工具，快照需由本机构建生成后放入数据目录。') + '</p>' +
      '<div class="wx-guide-act"><button type="button" class="btn primary" data-wx-gosetup>查看接入说明</button>' +
        '<a class="chip" href="weixin://">打开微信</a></div>' +
      '<details class="wx-more"><summary>公共核心构建说明</summary>' +
        '<div class="wx-setup-kv"><span class="dim">本构建只读 data/wechat.js；不包含本机微信密钥提取 / 解密工具，也不会自动同步本机微信。</span></div>' +
      '</details>' +
      (st && st.note ? '<p class="dim">上次同步：' + esc(String(st.status || '')) + ' · ' + esc(String(st.note || '')) + '</p>' : '') +
      '</div>';
  }

  function renderFresh() {
    const d = D();
    if (!d) {
      S.setFresh([{ group: 'wechat', label: S.fresh.label('wechat'), bad: true, hint: '还没有微信数据 · 需要先放入微信快照' }]);
      return;
    }
    const items = [{ group: 'wechat', label: S.fresh.label('wechat'), fetchedAt: d.updatedAt, hint: '只读微信快照 · ' + S.fresh.note('wechat') }];
    if (STATE && STATE.lastRunAt) {
      items.push({
        label: '微信同步', fetchedAt: STATE.lastRunAt,
        hint: '变化库重解密 ' + n(STATE.decrypted) + ' 个 · 跳过 ' + n(STATE.skipped)
          + (STATE.watch && STATE.watch.on ? ' · 实时监听已开' : '') + (STATE.note ? ' · ' + STATE.note : '')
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
    if (b) { b.disabled = true; b.textContent = '正在刷新…'; }
    S.bridge.put('/wechat', { action: 'refresh' }, 120000).then(function (j) {
      if (!j || !j.ok) throw new Error((j && j.note) || '刷新失败');
      return S.bridge.get('/wechat', 20000);
    }).then(function (j) {
      STATE = (j && j.state) || null; META = (j && j.meta) || null;
      SCOPES = (j && j.scopes) || SCOPES;
      return reloadSnap();
    }).then(function () {
      rerenderAll();
      const b2 = document.getElementById('wxRefresh');
      if (b2) { b2.disabled = false; b2.textContent = '↻ 已刷新'; setTimeout(function () { b2.textContent = '↻ 刷新数据'; }, 2000); }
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
        if (TABS && TABS.active === 'waker') wakerEnsure(true);
        if (TABS && TABS.active === 'setup') setupEnsure(true);
      });
      es.addEventListener('wechat-env', function () {
        /* 微信客户端/容器/账号变化：接入页在开则刷新定位；否则等切过去时再读 */
        BRIDGE_ON = true;
        if (TABS && TABS.active === 'setup') setupEnsure(true);
      });
      es.addEventListener('wechat-sync', function () {
        BRIDGE_ON = true;
        reloadSnap().then(function () {
          S.bridge.get('/wechat', 15000).then(function (j) {
            /* 合并而非覆盖：hello 里 worker 的 watch/lastRun 等元信息要留着（/wechat 只回 locate 状态） */
            if (j && j.ok) { STATE = Object.assign({}, STATE, j.state || {}); META = j.meta || META; SCOPES = j.scopes || SCOPES; }
            rerenderAll();
          }).catch(function () { rerenderAll(); });
        });
      });
      es.addEventListener('waker-auto', function () {
        wakerPollRuns();
        if (TABS && TABS.active === 'waker') wakerRefreshStatus();
      });
    });
  }

  S.boot(function () {
    TABS = S.panelTabs('#wxRoot', {
      persist: 'wechat', initial: 'ledger',
      onChange: function (id) {
        if (id === 'waker') { wakerEnsure(); wakerPollRuns(); }
        if (id === 'setup') setupEnsure();
      }
    });
    /* 空态里的「开始接入微信」会随列表重渲染重建，用事件委托兜住 */
    document.addEventListener('click', function (ev) {
      const b = ev.target.closest && ev.target.closest('[data-wx-gosetup]');
      if (b && TABS) TABS.set('setup');
    });
    renderNote();
    renderKpis();
    ledgerFilters(); renderLedger();
    mineFilters(); renderMine();
    renderTodos();
    wakerFilters(); renderWaker();
    renderSetup();
    renderGraph();
    renderFresh();
    focusConv();
    initLive();
    setInterval(wakerPollRuns, 3000);
    S.bridge.ping().then(function (on) {
      BRIDGE_ON = !!on;
      if (!on) return;
      S.bridge.get('/wechat', 20000).then(function (j) {
        if (!j || !j.ok) return;
        META = j.meta || null; STATE = j.state || null; SCOPES = j.scopes || SCOPES;
        renderFresh(); ledgerFilters(); renderGraph();
      }).catch(function () { /* 桥在线但无此路由：静默，页面仍可读快照 */ });
      if (TABS && TABS.active === 'waker') wakerEnsure(true);
      if (TABS && TABS.active === 'setup') setupEnsure(true);
    });
  });
})();
