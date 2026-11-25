/* 数字员工：单行工具条（标题 / 三端 Tab / 视图 Tab / 状态 / 全屏）+ Console 内嵌铺满主区。
 * 内嵌授权现状：daemon（≥1.1.10）对内嵌 Console 另有前端访问会话门槛，未通过时其 SPA 会
 * 进入「401 → 跳登录页 → 回跳」的重定向循环。core.js 的熔断会在 ~10s 内停住循环并给出
 * 恢复卡（新窗口打开 / 重试）——独立窗口不受该门槛影响，是目前可靠的打开方式。
 * ECS 另经桥侧根挂载反代注入 Basic Auth。功能描述性文案收敛为 icon，悬浮 / 聚焦显示。 */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc, stColor = S.stColor, stText = S.stText;

  /* ECS 网关地址随 config.wake.endpoints 走（scripts/lib/lifecycle/presales.js 探测 → data/presales.js 快照）；
   * 未配置时 ECS Tab 整体不渲染。Basic Auth 凭据由 credctl 加密托管，快照只带条目名。 */
  const ECS_EP = (((window.__PRESALES__ || {}).endpoints) || []).filter(function (e) { return e.id === 'ecs'; })[0] || null;
  const ECS_URL = (ECS_EP && ECS_EP.url) || '';
  const ENV_KEY = 'sa.agents.env';
  const VIEW_KEY = 'sa.agents.view.'; /* 每端记住各自视图，切回不丢上下文 */

  const VIEWS = [
    { id: 'console', t: 'Console' },
    { id: 'wakers', t: 'Wakers' },
    { id: 'knowledge', t: 'Knowledge' },
    { id: 'conversations', t: 'Conversations' }
  ];

  function daemon() {
    const d = (window.__SA_DATA__ || {}).daemons || {};
    return d.qoderwake || d.wake || null; /* refresh 写入 daemons.qoderwake */
  }

  /* ---------------- 工具条右段：daemon 状态 + 数据源折叠 icon + 生成时间 ---------------- */
  function renderStatus() {
    const el = document.getElementById('agStatus');
    if (!el) return;
    const dw = daemon();
    const D = window.__SA_DATA__ || {};
    const srcTip = Object.entries(D.sources || {}).map(function (kv) {
      const label = { chromeTabs: 'Chrome', aoneRepos: 'Aone', repos: 'Codeup', knowledge: '知识库', agents: 'QoderWake' }[kv[0]] || kv[0];
      return label + ' · ' + stText(kv[1].status);
    }).join('\n');
    const gen = String(D.generatedAt || '');
    const tsShort = gen.length >= 16 ? gen.slice(5, 10) + ' ' + gen.slice(11, 16) : (gen || '—');
    el.innerHTML =
      (dw
        ? '<span class="ag-st" title="' + esc(dw.note || '') + ' · ' + esc(dw.url || '') + '"><span class="d" style="background:' + stColor(dw.status === 'ok' ? 'ok' : 'down') + '"></span><span class="ag-stw">daemon ' + (dw.status === 'ok' ? '在线' : '离线') + '</span><span class="ag-port">:' + esc((dw.port || '19820') + '') + '</span></span>'
        : '<span class="ag-st" title="更新时旁路探测"><span class="d" style="background:#9ca3af"></span><span class="ag-stw">daemon 未探测</span></span>') +
      (srcTip ? S.tipIcon(srcTip, '数据源状态') : '') +
      '<span class="ag-ts" title="' + esc(gen) + '">生成于 ' + esc(tsShort) + '</span>' +
      (location.protocol === 'file:'
        ? S.tipIcon('本页经 file:// 打开：内嵌 Console 属跨站上下文，会话 Cookie（SameSite=Lax）不持久。\n终端运行 npm run bridge 后重开本页，可改为 http 同站打开；daemon 前端门槛若拦截内嵌，本页会暂停循环并给出新窗口入口。', '嵌入授权说明')
        : '');
  }

  /* ---------------- 三端 Tab（ECS 未配置不渲染） ---------------- */
  const ENVS = [{ id: 'local', t: '本地 daemon', sub: '本机 127.0.0.1' }]
    .concat(ECS_URL ? [{ id: 'ecs', t: 'ECS 云端', sub: ECS_URL.replace(/^https?:\/\//, '').replace(/\/+$/, '') }] : [])
    .concat([{ id: 'macmini', t: 'MacMini', sub: '第三节点 · 规划中', tbd: true }]);

  /* ECS 网关状态：优先 sysstatus 的 waker 探针；未配该探针（healthState 恒回 unknown）时
   * 回退 presales 端点探活——那一路带 Basic Auth，能区分「网关可达」与「凭据通过」。 */
  function wakerState() {
    const h = S.healthState ? S.healthState('waker') : null;
    if (!ECS_URL || (h && h.status !== 'unknown')) return h;
    return {
      status: ECS_EP.status,
      detail: ECS_EP.note || '',
      at: String((window.__PRESALES__ || {}).fetchedAt || '').replace('T', ' ').slice(0, 19) + ' · 上次结果'
    };
  }

  function envDot(env) {
    if (env.id === 'macmini') return '#c7cdd8';
    if (env.id === 'local') {
      const dw = daemon();
      return dw && dw.status === 'ok' ? 'var(--green)' : '#e11d48';
    }
    const w = wakerState();
    return w && w.status === 'ok' ? 'var(--green)' : '#d97706';
  }

  function envStateText(env) {
    if (env.id === 'macmini') return '预留';
    if (env.id === 'local') {
      const dw = daemon();
      return dw ? (dw.status === 'ok' ? '在线' : '离线') : '未探测';
    }
    const w = wakerState();
    return w && w.status === 'ok' ? '网关正常' : (w && w.status ? ('网关 ' + w.status) : '未探测');
  }

  let curEnv = 'local';
  const FRAMES = {}; /* env → wakeFrames 句柄（iframe 保活，切端不重载） */
  let ecsProxied = false;

  function renderEnvTabs() {
    const el = document.getElementById('envTabs');
    if (!el) return;
    el.innerHTML = ENVS.map(function (env) {
      const w = env.id === 'ecs' ? wakerState() : null;
      const tip = envStateText(env) + ' · ' + env.sub + (w && w.detail ? ' · ' + w.detail : '');
      return '<button class="envtab' + (env.tbd ? ' tbd' : '') + '" data-env="' + esc(env.id) + '" role="tab" aria-selected="' + (env.id === curEnv) + '" title="' + esc(tip) + '">' +
        '<span class="dot" style="background:' + envDot(env) + '"></span>' + esc(env.t) +
        '<small>' + esc(envStateText(env)) + '</small>' +
        '</button>';
    }).join('');
  }

  /* ---------------- 视图 Tab（外置到工具条，驱动当前端 iframe） ---------------- */
  function curView() {
    let v = null;
    try { v = localStorage.getItem(VIEW_KEY + curEnv); } catch (e) { /* 隐私模式忽略 */ }
    return VIEWS.some(function (x) { return x.id === v; }) ? v : 'console';
  }
  function renderViewTabs() {
    const el = document.getElementById('viewTabs');
    if (!el) return;
    const active = curView();
    el.innerHTML = VIEWS.map(function (v) {
      return '<button class="tabbtn' + (v.id === active ? ' active' : '') + '" data-view="' + esc(v.id) + '" role="tab" aria-selected="' + (v.id === active) + '">' + esc(v.t) + '</button>';
    }).join('');
  }
  function switchView(id) {
    if (!VIEWS.some(function (v) { return v.id === id; })) return;
    try { localStorage.setItem(VIEW_KEY + curEnv, id); } catch (e) { /* 隐私模式忽略 */ }
    renderViewTabs();
    if (FRAMES[curEnv]) FRAMES[curEnv].switchTab(id);
  }

  /* ---------------- ECS 说明 icon（ⓘ 口径 + ↗ 直连），仅 ECS 端出现 ---------------- */
  function credName() { return (ECS_EP && ECS_EP.cred) || ''; }
  function credHint() {
    const name = credName();
    if (!name) return '未配 Basic Auth 凭据（浏览器弹框时手动输入）';
    if (ECS_EP.auth === 'missing') return '凭据缺失：node tools/credctl.js set ' + name;
    return '凭据托管：node tools/credctl.js get ' + name;
  }
  function ecsHintTip() {
    return 'ECS 网关 · Basic Auth：A1–E1 数字员工矩阵由 multica daemon 承载。\n' +
      (ecsProxied
        ? '凭据由本地桥自动注入（credctl ' + (credName() || '未命名') + '），网关认证免手动输入；「↗」为绕过代理的直连入口。'
        : '本地桥离线：Basic Auth 需在「↗」新窗口手动输入一次（浏览器缓存后直连可用）。' + credHint());
  }
  function renderExtra() {
    const el = document.getElementById('envExtra');
    if (!el) return;
    el.innerHTML = curEnv === 'ecs'
      ? S.tipIcon(ecsHintTip(), 'ECS 网关认证说明') +
        '<a class="hint-a" href="' + esc(S.safeUrl(ECS_URL)) + '" target="_blank" rel="noopener" data-tip="新窗口直连网关（绕过本地桥代理）">↗</a>'
      : '';
  }

  /* ---------------- 三端面板：iframe 铺满（Tab 行外置，bare 挂载） ---------------- */
  function mountLocal() {
    const pane = document.getElementById('env-local');
    if (!pane) return;
    const dw = daemon();
    if (!dw || dw.status !== 'ok') {
      pane.innerHTML =
        '<div class="card pad ag-down"><div style="font-size:var(--fs-body);font-weight:700;color:var(--ink-2)">QoderWake daemon 离线' + (dw && dw.note ? ' · ' + esc(dw.note) : '') + '</div>' +
        '<p style="font-size:var(--fs-sub);color:var(--ink-3);margin-top:8px">启动方式：<code>qoderwake start</code>（或 qoderwake CLI 重启 daemon），随后等本地服务自动更新（或到<a href="datasource.html">数据源页</a>立即更新），再重新打开本页即可内嵌 Console。</p>' +
        '<p style="font-size:var(--fs-sub);color:var(--ink-4);margin-top:6px">daemon 状态由数据更新时旁路探测（file:// 下浏览器直连 127.0.0.1 会被 CORS null origin 拦截）；iframe 内嵌 Console 本身不受影响。</p></div>';
      return;
    }
    FRAMES.local = S.wakeFrames(pane, {
      base: dw.url || 'http://127.0.0.1:19820',
      key: 'sa.agentsTab.local',
      bare: true,
      initial: viewFor('local')
    });
  }

  /* ECS 路由（缓存一次）：桥在线且已起 ECS 反代监听（/health.proxies）时 iframe 直指根挂载
   * 端口——上游 SPA 的 pathname 路由 / 相对资源 / SSE 按直连语义工作，Basic Auth 桥侧注入；
   * 桥离线或未起监听回退直连，维持「新窗口手动认证一次」的老路。 */
  let ecsRouteP = null;
  function ecsRoute() {
    if (ecsRouteP) return ecsRouteP;
    ecsRouteP = S.bridge.ping().then(function (on) {
      const h = S.bridge.state().health;
      const px = ((h && h.proxies) || []).filter(function (p) { return p && p.id === 'ecs' && p.port; })[0];
      ecsProxied = !!(on && px);
      renderExtra();
      return ecsProxied ? 'http://127.0.0.1:' + px.port : ECS_URL;
    }).catch(function () { return ECS_URL; });
    return ecsRouteP;
  }

  /* 挂载延迟到首次切到 ECS Tab：避免不可见的远端 Console 在后台加载（若其进入重定向循环，
   * 熔断虽能停住，但用户看不到也没有收益——「点击才加载」本就是本页约定）。 */
  let ecsMounting = false;
  function mountEcs() {
    const pane = document.getElementById('env-ecs');
    if (!pane || !ECS_URL || FRAMES.ecs || ecsMounting) return;
    ecsMounting = true;
    ecsRoute().then(function (rt) {
      ecsMounting = false;
      if (FRAMES.ecs || !rt) return;
      pane.innerHTML = '<div class="env-mount"></div>';
      FRAMES.ecs = S.wakeFrames(pane.querySelector('.env-mount'), {
        base: rt,
        key: 'sa.agentsTab.ecs',
        bare: true,
        initial: viewFor('ecs')
      });
    });
  }

  function mountMacmini() {
    const pane = document.getElementById('env-macmini');
    if (!pane) return;
    pane.innerHTML =
      '<div class="card pad ag-down"><div style="font-size:var(--fs-body);font-weight:700;color:var(--ink-2)">MacMini 数字员工宿主 · 预留' +
      S.tipIcon('第三节点规划：MacMini 常开机器承载 QoderWake daemon，与本地 / ECS 形成「本机 · 云端 · 家庭机房」三节点矩阵。\n在 tools/lifecycle.json 的 wake.endpoints 配好 url 后，本 Tab 自动内嵌 Console（与其他环境同构）。', 'MacMini 说明') + '</div>' +
      '<p style="font-size:var(--fs-sub);color:var(--ink-3);margin-top:8px">部署后此处直接内嵌 Console（与其他环境同构）；daemon 探测项随数据更新自动接入。</p></div>';
  }

  function viewFor(env) {
    let v = null;
    try { v = localStorage.getItem(VIEW_KEY + env); } catch (e) { /* 隐私模式忽略 */ }
    return VIEWS.some(function (x) { return x.id === v; }) ? v : 'console';
  }

  function switchEnv(id) {
    if (!ENVS.some(function (e) { return e.id === id; })) return;
    curEnv = id;
    document.querySelectorAll('#envTabs .envtab').forEach(function (b) {
      const on = b.dataset.env === id;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    });
    document.querySelectorAll('#envWrap .env-pane').forEach(function (p) { p.classList.toggle('active', p.id === 'env-' + id); });
    try { localStorage.setItem(ENV_KEY, id); } catch (e) { /* 隐私模式忽略 */ }
    if (id === 'ecs') mountEcs();
    renderViewTabs();
    renderExtra();
  }

  function renderConsole() {
    renderEnvTabs();
    renderViewTabs();
    mountLocal();
    mountMacmini();
    let saved = null;
    try { saved = localStorage.getItem(ENV_KEY); } catch (e) { /* 隐私模式忽略 */ }
    switchEnv(ENVS.some(function (e) { return e.id === saved; }) ? saved : 'local');
    const envs = document.getElementById('envTabs');
    if (envs) envs.addEventListener('click', function (e) {
      const b = e.target.closest('[data-env]');
      if (b) switchEnv(b.dataset.env);
    });
    const views = document.getElementById('viewTabs');
    if (views) views.addEventListener('click', function (e) {
      const b = e.target.closest('[data-view]');
      if (b) switchView(b.dataset.view);
    });
  }

  /* ---------------- 全屏操作台（CSS 沉浸模式，不移动 iframe DOM 以保活） ---------------- */
  function enterFs() {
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

  function start() {
    renderStatus();
    renderConsole();
    bindFs();
    S.panelTabs('#agRoot', { persist: 'agents' });
    if (window.SATwin && window.SATwin.init) window.SATwin.init();
  }

  S.boot(function () {
    if (!S.cap('wake')) return; /* 能力未开通：capGate 会跳回驾驶舱，此处兜底防渲染 */
    /* file:// 下内嵌 Console 属跨站上下文：会话 Cookie（SameSite=Lax）带不上也存不住，
     * 每次打开都要重新授权。桥在线时整页改经桥 http 打开（与 Console 同站）即免重复授权。 */
    if (location.protocol === 'file:') {
      S.bridge.ping().then(function (on) {
        if (on) location.replace(S.bridge.state().base + '/agents.html');
        else start();
      });
      return;
    }
    start();
  });
})();
