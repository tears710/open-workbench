/* ============================================================
 * 待办清单 todo.html —— @我 / 待回复 / 聊天任务 / 审批 / 任务 / 钉钉待办 汇总页
 *
 * 数据：data/todo.js（__TODO__，file:// 可读的上次汇总）→ 本机桥 GET /todo 现场重算。
 * 状态：POST /todo/state {id,state:done|ignored|todo}，返回重建后的整份清单；
 *       reply 来源（tg: 前缀）写回 triage 表，与驾驶舱 / 消息中心同一口径。
 * 视图：清单（按逾期 / 今天 / 明天 / 本周 / 更晚分组）· 日历（截止时间 + 钉钉日程）· 已完成。
 * 桥离线时只读：保留快照展示，完成 / 忽略按钮置灰，横幅给出恢复入口。
 * 所有动态文本走 S.esc，所有链接走 S.safeUrl；不新增任何正文采集。
 * ============================================================ */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc;
  const DAY = 86400000;
  const GROUPS = [
    { k: 'overdue', t: '已逾期' },
    { k: 'today', t: '今天' },
    { k: 'tomorrow', t: '明天' },
    { k: 'week', t: '本周' },
    { k: 'later', t: '更晚' }
  ];
  const SRC_T = { reply: '待回复', atme: '@我', chat: '聊天任务', approval: '审批', task: '任务', dcard: '钉钉待办', feishu: '飞书待办', oppty: '项目跟进' };
  const SRC_CLS = { reply: 'blue', atme: 'red', chat: 'purple', approval: 'amber', task: 'green', dcard: '', feishu: 'blue', oppty: 'b' };
  const WEEK_T = ['日', '一', '二', '三', '四', '五', '六'];
  const F = { src: 'all' };
  const ST = { doc: window.__TODO__ || null, live: false, offline: false, busy: '', cal: new Date(), sel: '', tab: 'list', subscribed: false };
  let TABS = null, FLASH_T = 0, LOAD_T = 0;

  function q(id) { return document.getElementById(id); }
  function errNote(e) { return (e && (e.message || String(e))) || '未知错误'; }
  function clip(s, n) { const t = String(s == null ? '' : s); return t.length > n ? t.slice(0, n - 1) + '…' : t; }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function startOfDay(ms) { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); }
  function dayKey(ms) { const d = new Date(ms); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function todayKey() { return dayKey(Date.now()); }
  function fmtHM(ms) { const d = new Date(ms); return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function fmtAt(ms) {
    const t = Number(ms);
    if (!isFinite(t) || !t) return '—';
    const d = new Date(t);
    return (d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + fmtHM(t);
  }
  function docItems() { return (ST.doc && Array.isArray(ST.doc.items)) ? ST.doc.items : []; }
  function docClosed() { return (ST.doc && Array.isArray(ST.doc.closed)) ? ST.doc.closed : []; }
  function docEvents() { return (ST.doc && Array.isArray(ST.doc.events)) ? ST.doc.events : []; }
  function stats() { return (ST.doc && ST.doc.stats) || {}; }
  function itemsOf() {
    const all = docItems();
    if (F.src === 'all') return all;
    if (F.src === '@me') return all.filter(function (it) { return it.atMe; });
    return all.filter(function (it) { return it.src === F.src; });
  }
  function findItem(id) {
    return docItems().concat(docClosed()).filter(function (it) { return it.id === id; })[0] || null;
  }

  /* ---------------- 文案 / 标记 ---------------- */
  function srcTag(it) {
    const t = it.srcT || SRC_T[it.src] || '待办';
    const cls = SRC_CLS[it.src] || '';
    return '<span class="tag ' + cls + '">' + esc(t) + '</span>';
  }
  function dueLabel(it) {
    if (!it.dueMs) return { t: '无截止', cls: 'soft' };
    if (it.bucket === 'overdue') {
      const days = Math.max(1, Math.ceil((startOfDay(Date.now()) - startOfDay(it.dueMs)) / DAY));
      return { t: '逾期 ' + days + ' 天', cls: 'od' };
    }
    if (it.dueKind === 'soft') return { t: '今天', cls: 'soft' };
    const k = dayKey(it.dueMs);
    const now = Date.now();
    const prefix = k === dayKey(now) ? '今天' : k === dayKey(now + DAY) ? '明天'
      : (new Date(it.dueMs).getMonth() + 1) + '月' + new Date(it.dueMs).getDate() + '日';
    const d = new Date(it.dueMs);
    const hm = (d.getHours() || d.getMinutes()) ? ' ' + fmtHM(it.dueMs) : '';
    return { t: prefix + hm, cls: '' };
  }
  function linkOf(it) {
    const u = it.link ? S.safeUrl(it.link) : '';
    return u && u !== '#' ? u : '';
  }
  function linkBtn(it) {
    const u = linkOf(it);
    if (!u) return '';
    const ext = /^https?:/i.test(u) || /^\/\//.test(u);
    return '<a class="btn sm" href="' + esc(S.safeUrl(u)) + '"' + (ext ? ' target="_blank" rel="noopener noreferrer"' : '') + '>打开</a>';
  }
  function flash(text, bad) {
    const el = q('todoFlash');
    if (!el) return;
    el.hidden = !text;
    el.innerHTML = text ? '<b' + (bad ? ' style="color:#b91c1c"' : '') + '>' + esc(text) + '</b>' : '';
    clearTimeout(FLASH_T);
    if (text) FLASH_T = setTimeout(function () { el.hidden = true; }, 6000);
  }
  function disabledAttr() { return ST.live ? '' : ' disabled'; }

  /* ---------------- KPI / 来源 / 离线 ---------------- */
  function renderKpis() {
    const s = stats();
    const weekN = (s.tomorrow || 0) + (s.week || 0);
    const cells = [
      ['待办总数', s.pending || 0, ''],
      ['已逾期', s.overdue || 0, s.overdue ? 'hot' : ''],
      ['今天', s.today || 0, s.today ? 'brand' : ''],
      ['未来 7 天', weekN, ''],
      ['@我', s.atMe || 0, s.atMe ? 'warn' : ''],
      ['钉钉日程', s.events || 0, '']
    ];
    q('todoKpis').innerHTML = cells.map(function (c) {
      return '<span class="dt-k"><b' + (c[2] ? ' class="' + c[2] + '"' : '') + '>' + c[1] + '</b>' + esc(c[0]) + '</span>';
    }).join('');
  }
  function renderSources() {
    const s = (ST.doc && ST.doc.sources) || {};
    const order = ['reply', 'dingtalk', 'today', 'oppty', 'devata', 'feishu'];
    const html = order.filter(function (k) { return s[k]; }).map(function (k) {
      const x = s[k] || {};
      const bad = !x.ok;
      const note = x.note ? clip(x.note, 30) : '';
      const tip = [x.t, x.note || (bad ? '当前不可用' : '正常')].filter(Boolean).join(' · ');
      return '<span class="todo-src' + (bad ? ' bad' : '') + '" title="' + esc(tip) + '"><i></i>' + esc(x.t || k)
        + ' <b>' + (x.count || 0) + '</b>' + (bad && note ? ' <span class="warn">' + esc(note) + '</span>' : '') + '</span>';
    }).join('');
    q('todoSources').innerHTML = html;
  }
  function renderOffline() {
    const el = q('todoOffline');
    if (!el) return;
    el.hidden = false;
    if (!ST.offline) { el.hidden = true; el.innerHTML = ''; return; }
    el.innerHTML = '<div class="offline-note">' + S.svgIcon('plug') + '<div><b>本地服务未运行</b>：'
      + (ST.doc ? '当前展示上次汇总结果（只读），完成 / 忽略暂不可用。' : '还没有可展示的汇总结果。')
      + '<button class="btn sm" type="button" data-act="reping" style="margin:0 6px">重新检测</button></div></div>';
  }
  function renderSrcFilter() {
    const s = stats(), bySrc = s.bySrc || {};
    const opts = [{ v: 'all', t: '全部', n: s.pending || 0 }, { v: '@me', t: '@我', n: s.atMe || 0 }];
    ['reply', 'chat', 'approval', 'task', 'dcard', 'feishu', 'oppty'].forEach(function (k) {
      if (bySrc[k]) opts.push({ v: k, t: SRC_T[k], n: bySrc[k] });
    });
    if (F.src !== 'all' && F.src !== '@me' && !bySrc[F.src]) F.src = 'all';
    q('todoSrc').innerHTML = opts.map(function (o) {
      const on = o.v === F.src;
      return '<button type="button"' + (on ? ' class="on"' : '') + ' data-v="' + esc(o.v) + '" aria-pressed="' + on + '">'
        + esc(o.t) + '<span class="n">' + o.n + '</span></button>';
    }).join('');
  }
  function setFreshTop() {
    const doc = ST.doc;
    if (!doc || !doc.updatedAt) {
      S.setFresh([{ label: '待办清单', bad: true, hint: '本地服务启动后自动汇总；也可先运行一次数据刷新' }]);
      return;
    }
    const s = stats();
    S.setFresh([{
      label: '待办清单 ' + (s.pending || 0) + ' 项',
      fetchedAt: doc.updatedAt,
      warnMs: 6 * 3600000,
      hint: '本机快照聚合 · Devata 审批 / 任务与钉钉待办自动刷新'
    }]);
  }

  /* ---------------- 清单一 ---------------- */
  function listItemHtml(it) {
    const d = dueLabel(it);
    const meta = [];
    meta.push('<span class="due ' + d.cls + '">' + esc(d.t) + '</span>');
    if (it.convName) meta.push('<span class="sep">·</span><span>' + esc(clip(it.convName, 34)) + '</span>');
    if (it.cust) meta.push('<span class="sep">·</span><span>' + esc(it.cust) + '</span>');
    if (it.channel === 'devata') meta.push('<span class="sep">·</span><span>Devata</span>');
    const atTag = it.atMe && it.src !== 'atme' ? '<span class="tag red">@我</span>' : '';
    const pri = it.priority === 'high' && it.bucket !== 'overdue' ? '<span class="todo-pri">高</span>' : '';
    return '<article class="todo-item ' + (it.bucket === 'overdue' ? 'overdue ' : '') + (it.priority === 'high' ? 'high' : '')
      + '" data-id="' + esc(it.id) + '">'
      + '<button class="todo-check" type="button" data-act="done" aria-label="标记完成"' + disabledAttr() + '></button>'
      + '<div class="todo-main">'
      + '<div class="todo-t1">' + srcTag(it) + atTag + pri + '<b>' + esc(it.title || '待办') + '</b></div>'
      + (it.detail ? '<div class="todo-d2">' + esc(it.detail) + '</div>' : '')
      + '<div class="todo-meta">' + meta.join('') + '</div>'
      + '</div>'
      + '<div class="todo-acts">' + linkBtn(it)
      + '<button class="btn sm xs" type="button" data-act="ignore" aria-label="忽略"' + disabledAttr() + '>忽略</button>'
      + '</div></article>';
  }
  function renderList() {
    const items = itemsOf();
    const host = q('todoList');
    if (!items.length) {
      host.innerHTML = emptyHtml();
      return;
    }
    const buckets = {};
    items.forEach(function (it) { (buckets[it.bucket] = buckets[it.bucket] || []).push(it); });
    host.innerHTML = GROUPS.filter(function (g) { return buckets[g.k] && buckets[g.k].length; }).map(function (g) {
      const rows = buckets[g.k];
      return '<div class="todo-group" data-g="' + g.k + '">'
        + '<h4><span class="dot"></span>' + g.t + '<span class="n">' + rows.length + '</span></h4>'
        + '<div class="todo-rows">' + rows.map(listItemHtml).join('') + '</div></div>';
    }).join('');
  }
  function emptyHtml() {
    if (!ST.doc) {
      return '<div class="todo-empty"><b>还没有待办汇总</b><span>本地服务启动后会自动汇总钉钉 @我、待回复、聊天任务、审批与 Devata 任务。</span>'
        + '<span>也可以先看 <a href="msgcenter.html">消息中心</a> 或 <a href="dingtalk.html">钉钉办公</a>。</span></div>';
    }
    if (F.src !== 'all') {
      return '<div class="todo-empty"><b>该来源下暂无待办</b><span>切换到「全部」查看其他来源。</span></div>';
    }
    return '<div class="todo-empty"><b>当前没有待办</b><span>新消息或任务出现后会自动汇总到这里。</span>'
      + '<span><a href="msgcenter.html">消息中心</a> · <a href="dingtalk.html">钉钉办公</a></span></div>';
  }

  /* ---------------- 已完成 ---------------- */
  function closedItemHtml(it) {
    const ignored = it.state === 'ignored';
    return '<article class="todo-item todo-closed-item" data-id="' + esc(it.id) + '">'
      + '<span class="todo-check" aria-hidden="true"></span>'
      + '<div class="todo-main">'
      + '<div class="todo-t1">' + srcTag(it) + '<b>' + esc(it.title || '已处理待办') + '</b></div>'
      + (it.detail ? '<div class="todo-d2">' + esc(it.detail) + '</div>' : '')
      + '<div class="todo-meta"><span class="todo-state-tag' + (ignored ? ' ignored' : '') + '">'
      + (ignored ? '已忽略' : '已完成') + '</span>'
      + (it.closedAt ? '<span class="todo-closed-at">' + esc(fmtAt(it.closedAt)) + '</span>' : '')
      + '</div></div>'
      + '<div class="todo-acts"><button class="btn sm xs" type="button" data-act="restore"' + disabledAttr() + '>放回清单</button></div>'
      + '</article>';
  }
  function renderClosed() {
    const rows = docClosed();
    const host = q('todoClosed');
    host.innerHTML = rows.length
      ? '<div class="todo-rows">' + rows.map(closedItemHtml).join('') + '</div>'
      : '<div class="todo-empty"><b>还没有处理记录</b><span>在「清单」里完成或忽略的待办会出现在这里，随时可以放回。</span></div>';
  }

  /* ---------------- 日历 ---------------- */
  function dayEntries() {
    const items = itemsOf();
    const events = docEvents();
    const map = {};
    function put(k, e) { (map[k] = map[k] || []).push(e); }
    items.forEach(function (it) {
      if (!it.dueMs) return;
      put(dayKey(it.dueMs), { kind: 'it', ms: it.dueMs, it: it });
    });
    events.forEach(function (ev) {
      if (!ev.startMs) return;
      put(dayKey(ev.startMs), { kind: 'ev', ms: ev.startMs, ev: ev });
    });
    Object.keys(map).forEach(function (k) {
      map[k].sort(function (a, b) { return (a.ms || 0) - (b.ms || 0); });
    });
    return map;
  }
  function cellHtml(day, cls, entries) {
    const shown = (entries || []).slice(0, 3);
    const more = (entries || []).length - shown.length;
    let inner = '';
    shown.forEach(function (e) {
      if (e.kind === 'ev') {
        inner += '<span class="cal-ev" title="' + esc(e.ev.title || '日程') + '">' + esc(e.ev.title || '日程') + '</span>';
      } else {
        const it = e.it;
        const soft = it.dueKind === 'soft' ? ' soft' : (it.bucket === 'overdue' ? ' overdue' : '');
        inner += '<span class="cal-it' + soft + '" title="' + esc(it.title || '待办') + '">' + esc(it.title || '待办') + '</span>';
      }
    });
    if (more > 0) inner += '<span class="cal-more">+' + more + '</span>';
    return '<button type="button" class="cal-cell ' + cls + '" data-day="' + dayKey(day) + '" aria-label="' + esc(dayKey(day)) + '">'
      + '<span class="cal-d">' + new Date(day).getDate() + '</span>' + inner + '</button>';
  }
  function renderCal() {
    const base = ST.cal || new Date();
    const y = base.getFullYear(), m = base.getMonth();
    q('calTitle').textContent = y + ' 年 ' + (m + 1) + ' 月';
    const first = new Date(y, m, 1);
    const offset = (first.getDay() + 6) % 7;
    const gridStart = new Date(y, m, 1 - offset);
    const tk = todayKey();
    const map = dayEntries();
    const cells = [];
    for (let i = 0; i < 42; i++) {
      const d = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
      const k = dayKey(d.getTime());
      const cls = [d.getMonth() !== m ? 'other' : '', k === tk ? 'today' : '', k === ST.sel ? 'sel' : ''].filter(Boolean).join(' ');
      cells.push(cellHtml(d, cls, map[k]));
    }
    q('calGrid').innerHTML = cells.join('');
    renderCalDay(map);
  }
  function renderCalDay(map) {
    const host = q('calDay');
    const k = ST.sel;
    if (!k) { host.innerHTML = ''; return; }
    const entries = map[k] || [];
    const d = new Date(k + 'T00:00:00');
    const head = (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日 · 周' + WEEK_T[d.getDay()];
    const evs = entries.filter(function (e) { return e.kind === 'ev'; });
    const its = entries.filter(function (e) { return e.kind === 'it'; });
    let html = '<h4>' + esc(head) + '<span class="n">' + its.length + ' 项待办 · ' + evs.length + ' 个日程</span></h4>';
    if (!entries.length) {
      host.innerHTML = html + '<div class="cal-empty">这一天没有待办与日程。</div>';
      return;
    }
    evs.forEach(function (e) {
      const ev = e.ev;
      const time = ev.allDay ? '全天' : fmtHM(ev.startMs) + (ev.endMs ? '–' + fmtHM(ev.endMs) : '');
      html += '<div class="cal-day-ev"><span class="t">' + esc(time) + '</span><b>' + esc(ev.title || '日程') + '</b>'
        + (ev.cust ? '<span class="cust">' + esc(ev.cust) + '</span>' : '') + '</div>';
    });
    its.forEach(function (e) {
      const it = e.it;
      const dl = dueLabel(it);
      html += '<div class="cal-day-item" data-id="' + esc(it.id) + '">'
        + '<button class="cal-done" type="button" data-act="done" aria-label="标记完成"' + disabledAttr() + '></button>'
        + '<div class="ct"><b>' + esc(it.title || '待办') + '</b><div class="cm">'
        + '<span>' + esc(it.srcT || SRC_T[it.src] || '待办') + '</span>'
        + '<span class="' + (dl.cls === 'od' ? 'due od' : '') + '">' + esc(dl.t) + '</span>'
        + (it.convName ? '<span>' + esc(clip(it.convName, 28)) + '</span>' : '')
        + '</div></div>'
        + '<div class="todo-acts">' + linkBtn(it) + '</div></div>';
    });
    host.innerHTML = html;
  }

  /* ---------------- 状态 ---------------- */
  function act(id, state) {
    if (!ST.live) { flash('本地服务未连接，暂时不能修改状态', true); return; }
    if (ST.busy) return;
    const it = findItem(id);
    if (!it) return;
    ST.busy = id;
    S.bridge.post('/todo/state', {
      id: it.id, state: state, src: it.src || '', title: it.title || '', detail: it.detail || ''
    }, 10000).then(function (j) {
      ST.busy = '';
      if (!j || !j.ok) { flash('状态更新失败：' + ((j && j.note) || '未知错误'), true); return; }
      if (j.todo) ST.doc = j.todo;
      flash(state === 'done' ? '已完成：' + (it.title || '')
        : state === 'ignored' ? '已忽略：' + (it.title || '')
          : '已放回清单：' + (it.title || ''));
      renderAll();
    }).catch(function (e) {
      ST.busy = '';
      flash('状态更新失败：' + errNote(e), true);
    });
  }
  function onClick(e) {
    const b = e.target.closest ? e.target.closest('[data-act]') : null;
    if (b) {
      const actName = b.getAttribute('data-act');
      if (actName === 'reping') { connect(); return; }
      const host = b.closest('[data-id]');
      if (!host) return;
      const id = host.getAttribute('data-id') || '';
      if (actName === 'done') { act(id, 'done'); return; }
      if (actName === 'ignore') { act(id, 'ignored'); return; }
      if (actName === 'restore') { act(id, 'todo'); return; }
      return;
    }
    const seg = e.target.closest ? e.target.closest('#todoSrc [data-v]') : null;
    if (seg) {
      F.src = seg.getAttribute('data-v') || 'all';
      renderSrcFilter();
      renderList();
      renderCal();
      return;
    }
    const cell = e.target.closest ? e.target.closest('.cal-cell[data-day]') : null;
    if (cell) {
      ST.sel = cell.getAttribute('data-day') || '';
      renderCal();
    }
  }

  /* ---------------- 加载 ---------------- */
  function renderAll() {
    renderKpis();
    renderSources();
    renderOffline();
    renderSrcFilter();
    renderList();
    renderClosed();
    renderCal();
    setFreshTop();
    if (TABS) {
      TABS.setCount('list', (stats().pending || 0) || null);
      TABS.setCount('closed', (stats().closed || 0) || null);
    }
  }
  function load() {
    return S.bridge.get('/todo', 15000).then(function (j) {
      if (!j || j.offline) {
        ST.live = false; ST.offline = true; renderAll(); return;
      }
      if (!Array.isArray(j.items)) {
        ST.live = true; ST.offline = false;
        flash('待办汇总返回异常：' + ((j && j.note) || '缺少条目字段'), true);
        renderAll();
        return;
      }
      ST.doc = j;
      ST.live = true;
      ST.offline = false;
      renderAll();
    });
  }
  function connect() {
    S.bridge.ping(true).then(function (on) {
      ST.live = !!on;
      ST.offline = !on;
      if (on) load().catch(function (e) { flash('加载失败：' + errNote(e), true); });
      else renderAll();
    });
  }
  function scheduleLoad() {
    clearTimeout(LOAD_T);
    LOAD_T = setTimeout(function () { if (ST.live) load().catch(function () { /* 下一轮再试 */ }); }, 800);
  }
  function subscribe() {
    if (ST.subscribed) return;
    ST.subscribed = true;
    S.loadLive().then(function (live) {
      if (!live || typeof live.eventsReady !== 'function') return;
      live.eventsReady(function (es) {
        if (!es) return;
        ['todo-state', 'triage-tasks', 'reply-candidates'].forEach(function (name) {
          es.addEventListener(name, scheduleLoad);
        });
      });
    });
  }
  function bind() {
    document.addEventListener('click', onClick);
    q('todoRefresh').addEventListener('click', function () {
      if (ST.live) load().catch(function (e) { flash('刷新失败：' + errNote(e), true); });
      else connect();
    });
    q('calPrev').addEventListener('click', function () {
      ST.cal = new Date(ST.cal.getFullYear(), ST.cal.getMonth() - 1, 1);
      ST.sel = dayKey(ST.cal.getTime());
      renderCal();
    });
    q('calNext').addEventListener('click', function () {
      ST.cal = new Date(ST.cal.getFullYear(), ST.cal.getMonth() + 1, 1);
      ST.sel = dayKey(ST.cal.getTime());
      renderCal();
    });
    q('calToday').addEventListener('click', function () {
      ST.cal = new Date();
      ST.sel = todayKey();
      renderCal();
      if (TABS) TABS.set('cal');
    });
  }

  S.boot(function () {
    bind();
    ST.sel = todayKey();
    ST.cal = new Date();
    const wantCal = /(^|[#/])cal(endar)?$/.test(location.hash || '');
    TABS = S.panelTabs('#todoTabs', {
      persist: 'todo',
      initial: wantCal ? 'cal' : 'list',
      onChange: function (id) { ST.tab = id; if (id === 'cal') renderCal(); }
    });
    if (wantCal) TABS.set('cal');
    renderAll();
    subscribe();
    connect();
  });
})();
