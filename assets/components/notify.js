/* ============================================================
 * Open Workbench · notify.js（消息中心铃铛，零依赖；由 core.js 按需加载，须在 core.js 之后执行）
 * 职责：
 *   mount()            往 .topbar .meta 注入铃铛（#topHealth 前，缺省锚定头像菜单 .uwrap 前）；桥离线则不渲染
 *   初始 GET /notify/state（未读数 + 最近 50 条）；SA.live SSE 'notify' 事件实时 +1
 *   面板：消息列表（类型徽标/标题/摘要/相对时间/链接）· 单条点击标已读 · 全部已读
 *   面板脚行「明细管理 →」进 msgcenter.html（全量 200 条 · 类型/状态/时间/关键词筛选）
 *   S.notify.refresh()  重新拉 state 并重绘（明细页标已读后同步铃铛徽标）
 * 已读/未读都在桥侧 inbox.json（POST /notify/read），跨页面一致；
 * 面板每次打开重新拉 state（SSE 不可用时的兜底）。面板在 .ntf-wrap（.topbar .meta 内）
 * 以 .umenu 同款相对定位展开；演示模式数值模糊由 core.js 的 MutationObserver 兜底（body 子树全覆盖）。
 * ============================================================ */
(function () {
  'use strict';
  const S = window.SA;
  if (!S || !S.bridge) return; /* core.js 未加载：本文件不生效 */

  const KIND_CLS = { dingtalk: 'blue', lead: 'green', cust: 'purple', reminder: 'amber', test: 'b' };
  const KIND_T = { dingtalk: '钉钉', lead: '线索', cust: '客户', reminder: '提醒', test: '测试' };

  const ST = { bell: null, badge: null, panel: null, listEl: null, footEl: null, items: [], unread: 0, total: 0, open: false, mounted: false };

  /* ---------------- 数据 ---------------- */
  function fetchState() {
    return S.bridge.get('/notify/state', 8000).then(function (j) {
      return j && j.ok ? j : null;
    }).catch(function () { return null; });
  }
  function paint() {
    if (!ST.bell) return;
    ST.bell.classList.toggle('has-unread', ST.unread > 0);
    if (ST.badge) {
      ST.badge.hidden = !(ST.unread > 0);
      ST.badge.textContent = ST.unread > 99 ? '99+' : String(ST.unread);
    }
    if (ST.footEl) ST.footEl.textContent = '共 ' + ST.total + ' 条 · 未读 ' + ST.unread;
    if (ST.open) renderList();
  }
  function applyState(st) {
    if (!st) { if (ST.bell) ST.bell.hidden = true; return; }
    if (ST.bell) ST.bell.hidden = false;
    ST.items = (st.items || []).slice();
    ST.unread = st.unread || 0;
    ST.total = st.total != null ? st.total : ST.items.length;
    paint();
  }
  function markRead(body) {
    return S.bridge.post('/notify/read', body, 8000).catch(function () { return null; });
  }

  /* ---------------- 渲染 ---------------- */
  function esc(s) { return S.esc(s == null ? '' : String(s)); }
  function relTime(iso) {
    const t = Date.parse(String(iso || ''));
    if (!isFinite(t)) return '';
    return S.relAgeMs(t).text;
  }
  function itemHtml(it) {
    const cls = KIND_CLS[it.kind] || 'b';
    const link = it.link && S.esc(it.link) ? '<a class="ntf-go" href="' + esc(S.safeUrl(it.link)) + '">打开 →</a>' : '';
    return '<div class="ntf-item' + (it.read ? '' : ' unread') + '" data-id="' + esc(it.id) + '"' + (it.link ? ' data-link="' + esc(it.link) + '"' : '') + '>'
      + '<div class="ntf-it-h"><span class="tag ' + cls + '">' + esc(KIND_T[it.kind] || it.kind) + '</span>'
      + '<b class="ntf-ti">' + esc(it.title) + '</b><span class="ntf-at">' + esc(relTime(it.at)) + '</span></div>'
      + (it.summary ? '<div class="ntf-su">' + esc(it.summary) + '</div>' : '')
      + '<div class="ntf-it-f">' + (it.source ? '<span>' + esc(it.source) + '</span>' : '') + link + '</div>'
      + '</div>';
  }
  function renderList() {
    if (!ST.listEl) return;
    ST.listEl.innerHTML = ST.items.length
      ? ST.items.map(itemHtml).join('')
      : '<div class="ntf-empty">暂无消息 · 刷新/提醒/线索变动会出现在这里</div>';
  }
  function close() {
    ST.open = false;
    if (ST.panel) ST.panel.classList.remove('on');
    document.removeEventListener('click', onDocClick, true);
    document.removeEventListener('keydown', onKey, true);
  }
  function onDocClick(e) {
    if (!ST.open) return;
    if (e.target.closest && (e.target.closest('.ntf-panel') || e.target.closest('.ntf-wrap'))) return;
    close();
  }
  function onKey(e) { if (e.key === 'Escape' && ST.open) { e.stopPropagation(); close(); } }

  function open() {
    if (!ST.panel) return;
    ST.open = true;
    ST.panel.classList.add('on');
    renderList();
    document.addEventListener('click', onDocClick, true);
    document.addEventListener('keydown', onKey, true);
    fetchState().then(function (st) { if (st) applyState(st); });
  }

  /* ---------------- 挂载 ---------------- */
  const BELL_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg>';
  function mount() {
    const meta = document.querySelector('.topbar .meta');
    if (!meta || ST.mounted) return;
    /* 锚定健康/新鲜度徽标前；都没有的页面锚定头像菜单（.uwrap）前，保证头像最右 */
    const anchor = document.getElementById('topHealth') || document.getElementById('topFresh') || meta.querySelector('.uwrap');
    const wrap = document.createElement('div');
    wrap.className = 'ntf-wrap';
    const bell = document.createElement('button');
    bell.className = 'pill sdot ntf-btn';
    bell.type = 'button';
    bell.id = 'ntfBell';
    bell.setAttribute('aria-label', '消息中心');
    bell.setAttribute('data-tip', '消息');
    bell.hidden = true; /* state 拉到再显示，避免离线时留下死按钮 */
    bell.innerHTML = BELL_SVG + '<span class="mk-t">消息</span><span class="ntf-badge" hidden></span>';
    const badge = bell.querySelector('.ntf-badge');
    bell.addEventListener('click', function () { if (ST.open) close(); else open(); });
    wrap.appendChild(bell);

    const panel = document.createElement('div');
    panel.className = 'ntf-panel';
    panel.innerHTML = '<div class="ntf-h"><b>消息中心</b>'
      + '<button type="button" class="ntf-readall">全部已读</button></div>'
      + '<div class="ntf-list"></div>'
      + '<div class="ntf-f"><span class="ntf-fc"></span><a class="ntf-all" href="msgcenter.html">明细管理 →</a></div>';
    panel.querySelector('.ntf-readall').addEventListener('click', function () {
      markRead({ all: true }).then(function (r) {
        if (r && r.ok) { ST.items.forEach(function (it) { it.read = true; }); ST.unread = 0; paint(); }
      });
    });
    panel.querySelector('.ntf-list').addEventListener('click', function (e) {
      const el = e.target.closest ? e.target.closest('.ntf-item') : null;
      if (!el) return;
      const link = el.getAttribute('data-link');
      markRead({ ids: [el.getAttribute('data-id')] }).then(function () {
        /* data-link 存的是原值（展示面 href 已过 safeUrl），跳转面同样必须过滤 */
        if (link) location.href = S.safeUrl(link);
        else {
          const it = ST.items.filter(function (x) { return x.id === el.getAttribute('data-id'); })[0];
          if (it && !it.read) { it.read = true; ST.unread = Math.max(0, ST.unread - 1); paint(); }
        }
      });
    });
    wrap.appendChild(panel);
    meta.insertBefore(wrap, anchor && anchor.parentNode === meta ? anchor : null);

    ST.bell = bell; ST.badge = badge; ST.panel = panel; ST.listEl = panel.querySelector('.ntf-list');
    ST.footEl = panel.querySelector('.ntf-fc');
    ST.mounted = true;

    fetchState().then(function (st) {
      if (!st) return; /* 桥离线：铃铛保持隐藏 */
      applyState(st);
      if (S.loadLive) {
        S.loadLive().then(function (live) {
          if (!live || typeof live.eventsReady !== 'function') return;
          live.eventsReady(function (es) {
            if (!es) return;
            es.addEventListener('notify', function (e) {
              let it = null;
              try { it = JSON.parse(e.data); } catch (err) { return; }
              if (!it || !it.id) return;
              if (ST.items.some(function (x) { return x.id === it.id; })) return;
              ST.items.unshift(it);
              ST.items = ST.items.slice(0, 50);
              ST.total += 1;
              ST.unread += it.read ? 0 : 1;
              paint();
            });
          });
        });
      }
    });
  }

  S.notify = {
    mount: mount, state: ST,
    /* 明细页标已读/还原后调用：重拉 state 同步徽标与面板（桥离线时静默） */
    refresh: function () { return fetchState().then(function (st) { if (st) applyState(st); return st; }); }
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
