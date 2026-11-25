/* AgentLoop 观测：LoongSuite Pilot → AgentLoop workspace（SLS）→ CreateTicket 免登嵌入
   三重降级：本地桥离线 → 终端指引卡；未配置 AKSK → 页内配置表单；出票失败 → 错误卡 + 管理入口。
   嵌入区满高铺满主区；「全屏操作」进入沉浸模式（body.agfs，不移动 iframe DOM 以保活 SLS 会话）。
   凭据只写不回显：表单提交后立即清空输入框，页面只显示掩码。 */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc;
  const CONSOLE_URL = 'https://agentloop.example.com/agentloop/home';
  const TAB_KEY = 'sa.agentloop.tab';
  let status = null;   /* GET /agentloop：configured / mask / views */
  let panelOpen = false;

  const zone = () => document.getElementById('alZone');
  const bar = () => document.getElementById('alBar');
  const panel = () => document.getElementById('alCredPanel');

  function card(inner) { return '<div class="card pad" style="text-align:center;padding:30px 20px">' + inner + '</div>'; }
  function p(txt, cls) { return '<p style="font-size:var(--fs-sub);color:' + (cls || 'var(--ink-3)') + ';margin-top:8px">' + txt + '</p>'; }

  /* ---------------- 顶栏状态条 ---------------- */
  function renderBar(tk) {
    const el = bar(); if (!el) return;
    const on = S.bridge.state().on;
    const st = [];
    st.push('<div class="st" title="本地服务（随开机常驻）"><span class="d" style="background:' + (on ? 'var(--green)' : '#e11d48') + '"></span>桥 ' + (on ? '在线' : '离线') + '</div>');
    st.push(status && status.configured
      ? '<div class="st" title="凭据加密托管于 ~/.open-workbench/credentials.enc（agentloop-sls 条目），值不入页面"><span class="d" style="background:var(--green)"></span>AK ' + esc(status.mask) + '</div>'
      : '<div class="st"><span class="d" style="background:#e11d48"></span>AKSK 未配置</div>');
    if (tk && tk.ok) {
      st.push('<div class="st" title="免登票据 ' + esc(tk.issuedAt) + ' 出票，' + esc(tk.expireAt) + ' 失效（⟳ 刷新票据可换新）"><span class="d" style="background:var(--green)"></span>票据至 ' + esc(String(tk.expireAt).slice(11, 16)) + '</div>');
    }
    st.push('<button class="rfr" id="alTkt" title="CreateTicket 重新出票并重载嵌入视图">⟳ 刷新票据</button>');
    st.push('<button class="rfr" id="alCred" title="配置 / 测试 / 清除阿里云 AKSK">⚙ 凭据</button>');
    st.push('<a class="rfr" href="' + CONSOLE_URL + '" target="_blank" rel="noopener" title="AgentLoop 控制台（新窗口，需登录）">AgentLoop 控制台 ↗</a>');
    el.innerHTML = st.join('');
    const tkt = document.getElementById('alTkt'), cred = document.getElementById('alCred');
    if (tkt) tkt.onclick = function () { refreshTicket(false); };
    if (cred) cred.onclick = togglePanel;
  }

  /* ---------------- 凭据表单 / 管理面板 ---------------- */
  function formHtml(akId) {
    return '<form id="alForm" style="display:grid;gap:10px;max-width:460px;margin:0 auto;text-align:left">'
      + '<label style="font-size:var(--fs-sub);color:var(--ink-3)">AccessKey ID<input id="alAk" value="' + esc(akId || '') + '" autocomplete="off" spellcheck="false" placeholder="LTAI…" style="margin-top:4px" /></label>'
      + '<label style="font-size:var(--fs-sub);color:var(--ink-3)">AccessKey Secret<input id="alSk" type="password" autocomplete="new-password" placeholder="••••••••••••" style="margin-top:4px" /></label>'
      + '<div id="alFormNote" style="font-size:var(--fs-sub);color:var(--ink-4)">须为 Pilot 上报账号（agentloop workspace 所属阿里云账号）的 AK，具备两个 SLS 项目的只读权限。</div>'
      + '<div style="display:flex;gap:8px;justify-content:flex-end"><button class="btn primary" type="submit">保存并测试</button></div>'
      + '</form>';
  }

  function bindForm(mount, onSaved) {
    const f = mount.querySelector('#alForm');
    if (!f) return;
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      const ak = (mount.querySelector('#alAk') || {}).value || '';
      const sk = (mount.querySelector('#alSk') || {}).value || '';
      const note = mount.querySelector('#alFormNote');
      if (!ak.trim() || !sk.trim()) { note.textContent = '两格都必填。'; note.style.color = '#e11d48'; return; }
      note.textContent = '保存中：加密入库并逐项目连通性测试…'; note.style.color = 'var(--ink-4)';
      S.bridge.put('/agentloop/credentials', { accessKeyId: ak.trim(), accessKeySecret: sk.trim() }, 40000).then(function (j) {
        /* 提交即清空输入，Secret 不留在 DOM */
        const akEl = mount.querySelector('#alAk'), skEl = mount.querySelector('#alSk');
        if (akEl) akEl.value = ''; if (skEl) skEl.value = '';
        if (!j || j.ok === undefined) { note.textContent = '保存失败：' + ((j && j.note) || '桥不可达'); note.style.color = '#e11d48'; return; }
        if (j.ok === false && j.note) { note.textContent = j.note; note.style.color = '#e11d48'; return; }
        status = j;
        if (onSaved) onSaved(j);
      });
    });
  }

  function testRows(t) {
    if (!t) return '';
    const rows = (t.targets || []).map(function (x) {
      return '<div style="font-size:var(--fs-sub);display:flex;gap:8px;align-items:baseline"><span style="color:' + (x.ok ? 'var(--green)' : '#e11d48') + ';font-weight:700">' + (x.ok ? '✓' : '✗') + '</span><b>' + esc(x.t || x.id) + '</b><span style="color:var(--ink-3)">' + esc(x.note || '') + '</span></div>';
    }).join('');
    const tk = t.ticket ? '<div style="font-size:var(--fs-sub);display:flex;gap:8px;align-items:baseline"><span style="color:' + (t.ticket.ok ? 'var(--green)' : '#e11d48') + ';font-weight:700">' + (t.ticket.ok ? '✓' : '✗') + '</span><b>CreateTicket</b><span style="color:var(--ink-3)">' + esc(t.ticket.note || '') + '</span></div>' : '';
    return '<div style="display:grid;gap:6px;margin-top:10px">' + rows + tk + '</div>';
  }

  function renderPanel(testResult) {
    const el = panel(); if (!el) return;
    el.style.display = panelOpen ? '' : 'none';
    if (!panelOpen) return;
    let h = '<div class="card pad"><div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">'
      + '<b style="font-size:var(--fs-body)">阿里云 AKSK · AgentLoop 免登嵌入</b>'
      + (status && status.configured
        ? '<span class="tag green">已托管 ' + esc(status.mask) + '</span><span style="font-size:var(--fs-sub);color:var(--ink-4)">更新于 ' + esc(String(status.updatedAt || '').replace('T', ' ').slice(0, 16)) + '</span>'
        : '<span class="tag tbd">未配置</span>')
      + '<span style="flex:1"></span>'
      + '<button class="btn sm" id="alTest" type="button">测试连接</button>'
      + (status && status.configured ? '<button class="btn sm" id="alClear" type="button">清除凭据</button>' : '')
      + '</div>'
      + '<div id="alTestOut">' + (testResult ? testRows(testResult) : '') + '</div>'
      + '<div style="border-top:1px solid var(--line);margin-top:12px;padding-top:12px">'
      + '<div style="font-size:var(--fs-sub);color:var(--ink-4);margin-bottom:8px">' + (status && status.configured ? '更新凭据（留空提交不会覆盖）：' : '首次配置：') + '加密存 ~/.open-workbench/credentials.enc（AES-256-GCM，站点目录之外），只写不回显。</div>'
      + formHtml('')
      + '</div></div>';
    el.innerHTML = h;
    bindForm(el, function (j) {
      renderPanel(j.test);
      if (j.test && j.test.ok) loadTicket(); else renderBar();
    });
    const t = document.getElementById('alTest');
    if (t) t.onclick = function () {
      const out = document.getElementById('alTestOut');
      out.innerHTML = '<div style="font-size:var(--fs-sub);color:var(--ink-4);margin-top:10px">测试中：逐项目列 logstore ＋ 出票…</div>';
      S.bridge.post('/agentloop/test', {}, 40000).then(function (j) {
        out.innerHTML = testRows(j && j.test);
        if (j && j.test && j.test.ok) loadTicket();
      });
    };
    const c = document.getElementById('alClear');
    if (c) c.onclick = function () {
      if (!confirm('清除已托管的阿里云 AKSK？清除后本页无法免登嵌入，需重新配置。')) return;
      S.bridge.del('/agentloop/credentials', {}, 10000).then(function (j) {
        if (!j || !j.ok) { alert('清除失败：' + ((j && j.note) || '桥不可达')); return; }
        status = j;
        panelOpen = false;
        load();
      });
    };
  }
  function togglePanel() { panelOpen = !panelOpen; renderPanel(null); }

  /* ---------------- 四个降级视图 ---------------- */
  /* 桥离线自动重连：15s 探一轮（ping 强制绕过 30s 缓存），起桥后自动接续，免手动刷新本页 */
  let bridgeWait = null;
  function waitBridge() {
    if (bridgeWait) return;
    bridgeWait = setInterval(function () {
      S.bridge.ping(true).then(function (on) {
        if (!on) return;
        clearInterval(bridgeWait);
        bridgeWait = null;
        load();
      });
    }, 15000);
  }

  function mountOffline() {
    renderBar();
    waitBridge();
    zone().innerHTML = card('<b style="font-size:var(--fs-body)">本地桥未启动</b>'
      + p('AgentLoop 免登嵌入需要本地服务执行 <code>CreateTicket</code> 出票。本地服务运行后本页自动接续（无需刷新）。')
      + p('或先在浏览器登录后直接使用：<a href="' + CONSOLE_URL + '" target="_blank" rel="noopener" style="color:var(--brand);font-weight:700">AgentLoop 控制台 ↗</a>', 'var(--ink-4)'));
  }

  function mountConfig(errNote) {
    renderBar();
    zone().innerHTML = '<div class="card pad" style="max-width:560px;margin:0 auto">'
      + '<div style="text-align:center"><b style="font-size:var(--fs-body)">配置阿里云 AKSK</b>'
      + p('凭据用于读取 LoongSuite Pilot 上报的 AgentLoop workspace（SLS 项目）并出免登票据；加密托管、只写不回显。')
      + '</div>'
      + '<div id="alFormWrap">' + formHtml('')
      + (errNote ? '<div style="font-size:var(--fs-sub);color:#e11d48;margin-top:8px;text-align:center">' + esc(errNote) + '</div>' : '')
      + '</div></div>';
    bindForm(zone().querySelector('#alFormWrap'), function (j) {
      renderPanel(j.test);
      panelOpen = true;
      if (j.test && j.test.ok) loadTicket();
    });
  }

  function mountTicketErr(tk) {
    renderBar();
    zone().innerHTML = card('<b style="font-size:var(--fs-body);color:#e11d48">免登票据获取失败</b>'
      + p(esc((tk && tk.note) || '未知错误'), 'var(--ink-3)')
      + p((tk && tk.code === 'auth' ? 'AKSK 无权访问出票接口或目标项目——' : '') + '可点上方「⚙ 凭据」测试连接 / 更新凭据后重试。', 'var(--ink-4)'));
  }

  function mountViews(tk) {
    renderBar(tk);
    scheduleTicket(tk);
    /* 直接挂 #alZone：tabs / iframe-wrap 作为其直接 flex 子级接管满高链 */
    S.wakeFrames(zone(), {
      base: tk.base,
      key: TAB_KEY,
      brand: 'SLS',
      tabs: (tk.views || []).map(function (v) { return { id: v.id, t: v.t + ' · ' + v.sub, path: v.path }; })
    });
  }

  /* ---------------- 全屏操作台（CSS 沉浸模式，不移动 iframe DOM 以保活 SLS 会话） ---------------- */  function enterFs() {
    document.body.classList.add('agfs');
    try {
      const p = document.documentElement.requestFullscreen();
      if (p && p.catch) p.catch(function () { /* 原生全屏被拒绝时仍保留 CSS 沉浸 */ });
    } catch (e) { /* 旧浏览器忽略 */ }
  }
  function exitFs() {
    document.body.classList.remove('agfs');
    try {
      if (document.fullscreenElement && document.exitFullscreen) {
        const p = document.exitFullscreen();
        if (p && p.catch) p.catch(function () {});
      }
    } catch (e) { /* 旧浏览器忽略 */ }
  }
  function bindFs() {
    const fsBtn = document.getElementById('fsBtn');
    if (fsBtn) fsBtn.onclick = enterFs;
    const fabExit = document.getElementById('fabExit');
    if (fabExit) fabExit.onclick = exitFs;
    const fabHome = document.getElementById('fabHome');
    if (fabHome) fabHome.onclick = function () { location.href = 'index.html'; };
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && document.body.classList.contains('agfs')) exitFs();
    });
    document.addEventListener('fullscreenchange', function () {
      if (!document.fullscreenElement) document.body.classList.remove('agfs'); /* Esc 退出原生全屏时同步退出沉浸 */
    });
  }

  /* ---------------- 主流程 ---------------- */
  /* ---------------- 票据自动续期（免「⟳ 刷新票据」手动操作） ----------------
   * 到期前 6 分钟自动 refresh=1 出新票并重挂视图（active tab 由 localStorage 保持）；
   * 出票失败每 5 分钟重试（桥离线 / 上游抖动自愈），AKSK 失效时错误卡常显、重试不弹打扰。 */
  const MIN = 60 * 1000;
  let ticketTimer = null;
  function scheduleTicket(tk, failed) {
    if (ticketTimer) { clearTimeout(ticketTimer); ticketTimer = null; }
    if (!failed && !isFinite(Date.parse((tk && tk.expireAt) || ''))) return; /* 无期可依且非重试：不排程 */
    let delay = failed ? 5 * MIN : Date.parse(tk.expireAt) - Date.now() - 6 * MIN;
    if (delay < 0) delay = 0;
    if (delay > 2147000000) delay = 2147000000;
    ticketTimer = setTimeout(function () {
      ticketTimer = null;
      refreshTicket(true);
    }, delay);
  }

  function refreshTicket(auto) {
    const btn = document.getElementById('alTkt');
    if (btn) btn.textContent = auto ? '⟳ 自动续期…' : '⟳ 出票中…';
    S.bridge.get('/agentloop/ticket?refresh=1', 30000).then(function (j) {
      if (!j || !j.ok) {
        if (btn) btn.textContent = '⟳ 刷新票据';
        mountTicketErr(j);
        scheduleTicket(null, true);
        return;
      }
      mountViews(j);
    });
  }

  function loadTicket() {
    /* 每次挂载都向 SLS 出新票：免登票是一次票，桥里缓存的票只要被任一 iframe 消费过，
     * 再复用就会得 TicketUnavailable——嵌入区跨域读不到失败，只会把原始 JSON 吐在页面上。
     * 成本为一次页面打开一张票，可接受；长会话仍靠 scheduleTicket 到期前自动续。 */
    S.bridge.get('/agentloop/ticket?refresh=1', 30000).then(function (j) {
      if (!j || !j.ok) {
        if (j && j.code === 'no-creds') { mountConfig(); return; } /* 首配凭据：保持手动，不自动重试 */
        mountTicketErr(j);
        scheduleTicket(null, true);
        return;
      }
      mountViews(j);
    });
  }

  function load() {
    S.bridge.ping().then(function (on) {
      if (!on) { status = null; mountOffline(); return; }
      S.bridge.get('/agentloop', 5000).then(function (j) {
        status = j && j.ok ? j : null;
        renderBar();
        if (!status) { mountOffline(); return; }
        if (!status.configured) { mountConfig(); return; }
        loadTicket();
      });
    });
  }

  S.boot(function () {
    if (!S.cap('agentloop')) return; /* 能力未开通：capGate 会跳回驾驶舱，此处兜底防渲染 */
    load();
    bindFs();
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && panelOpen) { panelOpen = false; renderPanel(null); }
    });
  });
})();
