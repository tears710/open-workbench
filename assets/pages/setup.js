/* ============================================================
 * 接入向导 setup.html 主控（首启本地化向导 + #guide/<id> 指引路由）
 * 数据：本地桥 GET /config · GET /health/state · GET /auth/status · POST /health/check · PUT /config
 * 步骤进度持久化 config.json setup.steps（done|skipped）；完成写 setup.done=true 并跳驾驶舱。
 * 桥离线：仅「欢迎 / 基础环境」可浏览，其余步骤给终端命令降级提示。
 * ============================================================ */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc;
  const ST = { on: false, cfg: null, health: null, auth: null, data: null, coll: null, cur: 'welcome', busy: '' };

  const WSTEPS = [
    { id: 'welcome', t: '欢迎', ico: '👋' },
    { id: 'env', t: '基础环境', ico: '🩺' },
    { id: 'data', t: '数据接入', ico: '🗂' },
    { id: 'cookie', t: 'Cookie 接入', ico: '🔑', optional: true },
    { id: 'cli', t: 'CLI 接入', ico: '⌨️', optional: true },
    { id: 'agent', t: 'Agent 接入', ico: '🤖' },
    { id: 'aitable', t: 'AI 表格存储', ico: '◱', optional: true },
    { id: 'ontology', t: '个人本体', ico: '◎', optional: true, cap: 'ontology' },
    { id: 'done', t: '完成', ico: '✓' }
  ];
  /* 数据接入盘点：页面只读 data/ 快照，任一路径先就位即可开箱（不联网、不猜地址） */
  const DATA_PROBES = [
    { id: 'todo', t: '待办快照', file: 'data/todo.json', how: 'npm run refresh -- --only todo' },
    { id: 'im', t: 'IM 待办（飞书）', file: 'data/feishu.json', how: '复制 data/feishu.json.example → data/feishu.json 后 refresh --only todo' },
    { id: 'conn', t: 'CSV / JSON 连接器', file: 'data/connectors.json', how: 'npm run connect -- add --name leads --file <路径>' },
    { id: 'dingtalk', t: '钉钉快照', file: 'data/dingtalk.json', how: 'npm run refresh -- --only dingtalk' }
  ];
  function steps() {
    const hasOnt = !!(window.OW_DATASOURCE && window.OW_DATASOURCE.capOf && window.OW_DATASOURCE.capOf('ontology'));
    return WSTEPS.filter(function (s) { return !s.cap || hasOnt; });
  }
  function savedSteps() { return (ST.cfg && ST.cfg.setup && ST.cfg.setup.steps) || {}; }

  /* ---------------- 状态判定（已保存的 done/skipped 优先，其次实时探测） ---------------- */
  function cliItems() { return (ST.health && ST.health.cli) || []; }
  function agentItems() { return ((ST.health && ST.health.scan) || {}).agents || []; }
  function cookieOk() { return !!(ST.auth && (ST.auth.user || ST.auth.authenticated === true)); }
  function collCounts() { return (ST.coll && ST.coll.counts) || null; }
  function dataReady() { return !!((collCounts() && collCounts().present) || (ST.data && DATA_PROBES.some(function (p) { return ST.data[p.id] === true; }))); }
  function autoState(id) {
    if (id === 'welcome' || id === 'done') return '';
    if (id === 'env') return ST.on ? 'done' : '';
    if (id === 'data') return dataReady() ? 'done' : '';
    if (id === 'cookie') return cookieOk() ? 'done' : '';
    if (id === 'cli') { const its = cliItems(); return its.length && its.every(function (i) { return i.status === 'ok'; }) ? 'done' : ''; }
    if (id === 'agent') { return agentItems().some(function (a) { return a.enabled; }) ? 'done' : ''; }
    return '';
  }
  function stateOf(id) { return savedSteps()[id] || autoState(id) || 'pending'; }
  function stateIco(id) {
    const s = stateOf(id);
    if (s === 'done') return '<span class="tag green">✓</span>';
    if (s === 'skipped') return '<span class="tag tbd">跳过</span>';
    return '<span class="tag amber">待办</span>';
  }

  /* ---------------- 面板 ---------------- */
  function btn(a, label, cls) { return '<button class="btn sm ' + (cls || '') + '" type="button" data-w="' + a + '"' + (ST.busy ? ' disabled' : '') + '>' + label + '</button>'; }
  function nextBtn(id) {
    const list = steps(), i = list.findIndex(function (s) { return s.id === id; });
    const next = list[i + 1];
    return next ? btn('goto:' + next.id, '下一步 →', 'primary') : '';
  }
  function skipBtn(id) { return btn('skip:' + id, '跳过', ''); }

  function welcomePanel() {
    const b = (ST.cfg && ST.cfg.brand) || {};
    return '<div class="card pad"><h3>👋 欢迎使用 ' + esc(b.title || '个人本体工作台') + '</h3>'
      + '<div class="sub" style="margin-top:8px;line-height:1.8">这是一个把「数据源 → 本地数据 → 静态页面」串起来的个人工作台。本向导带你按顺序完成本地化适配：<br/>'
      + '① 基础环境检测（本地桥）→ ② 数据接入（演示数据 / 本地快照 / CSV-JSON，任选其一先跑起来）→ ③ 可选：Cookie 与 CLI 接入（内网平台取数 / 命令行登录态）→ ④ Agent 接入（本机智能体）→ ⑤ 可选：AI 表格存储与个人本体。<br/>'
      + '每一步都可跳过，之后随时从「系统设置 → 插件中心 / 能力」或本页（setup.html）回来补接。</div>'
      + '<div style="margin-top:14px;display:flex;gap:8px">' + nextBtn('welcome') + '</div></div>';
  }
  function envPanel() {
    const counts = (ST.health && ST.health.counts) || {};
    const inner = !ST.on
      ? '<div class="offline-note">' + S.svgIcon('plug') + '<div><b>本地服务未运行</b>：向导的检测与写配置都依赖它。服务恢复后<button class="btn sm" type="button" data-w="reping" style="margin:0 6px">重新检测</button>。</div></div>'
      : '<div class="rs" style="line-height:2">本地桥 <span class="tag green">在线</span>'
        + (counts.cli != null ? ' · CLI ' + counts.cliOk + '/' + counts.cli + ' 就绪' : '')
        + (counts.mcp != null ? ' · MCP ' + counts.mcpOk + '/' + counts.mcp : '')
        + (counts.cookie != null ? ' · Cookie 平台 ' + counts.cookieOk + '/' + counts.cookie : '')
        + (counts.agents != null ? ' · Agent 启用 ' + counts.agentsOn : '') + '</div>'
        + '<div class="rs">健康检查由 ' + esc((ST.health && ST.health.generatedBy) || '本地服务') + ' 生成于 ' + esc((ST.health && ST.health.generatedAt) || '—') + '</div>';
    return '<div class="card pad"><h3>🩺 基础环境</h3>' + inner
      + '<div style="margin-top:14px;display:flex;gap:8px;flex-wrap:wrap">'
      + (ST.on ? btn('recheck', '现场重检') : '') + nextBtn('env') + '</div></div>';
  }
  /* 统一目录概览：与 MCP sa_collections 同源，插件 / 连接器自动纳入，不必逐项配置 */
  function collSummary() {
    const c = collCounts();
    if (!c) return '';
    return '<div class="rs" style="margin-top:10px;line-height:1.9">统一目录（MCP <code>sa_collections</code> 同源）：已就位 <b>' + c.present + '</b> 项'
      + ' · core ' + c.core + ' · 连接器 ' + c.connector + ' · IM ' + c.im + ' · 插件数据集 ' + c.plugin
      + '<br/>下面四条是开箱路径；连接器与已启用插件声明的数据集会自动进入盘点。</div>';
  }
  function dataPanel() {
    const rows = DATA_PROBES.map(function (p) {
      const ok = ST.data ? ST.data[p.id] === true : null;
      return '<tr><td><b>' + esc(p.t) + '</b></td>'
        + '<td>' + (ok === true ? '<span class="tag green">已就位</span>' : ok === false ? '<span class="tag tbd">未接入</span>' : '<span class="rs">—</span>') + '</td>'
        + '<td class="rs"><code>' + esc(p.how) + '</code></td></tr>';
    }).join('');
    return '<div class="card pad"><h3>🗂 数据接入</h3>'
      + '<div class="rs" style="line-height:1.9">工作台页面只读本地 <code>data/</code> 快照，不直连业务系统。三条路径任选：'
      + '<b>演示数据</b>（一条命令看全貌，不写 <code>data/</code>）、<b>放入 / 导入快照</b>（待办、IM 导出、CSV / JSON 连接器）、'
      + '<b>登录后自动采集</b>（Cookie / CLI，见后续步骤）。接入契约与字段说明见仓库 <code>docs/connectors.md</code>。</div>'
      + '<div class="rs" style="margin-top:10px">先看效果：<code>npm run demo</code>（内置合成数据，<code>http://127.0.0.1:8899</code>，不连本地桥）</div>'
      + (!ST.on ? '<div class="rs" style="margin-top:8px">本地服务未运行：快照盘点需要本地桥；服务恢复后点「重新检测」。</div>'
        : '<table class="st-users" style="margin-top:8px"><tbody>' + rows + '</tbody></table>')
      + collSummary()
      + '<div style="margin-top:14px;display:flex;gap:8px;flex-wrap:wrap">'
      + (ST.on ? btn('checkData', '重新盘点') : btn('reping', '重新检测'))
      + '<a class="btn sm" href="datasource.html">数据源管理 →</a>'
      + '<a class="btn sm" href="todo.html">待办页 →</a>'
      + skipBtn('data') + nextBtn('data') + '</div></div>';
  }
  function cookiePanel() {
    return '<div class="card pad"><h3>🔑 Cookie 接入（内网平台取数）</h3>'
      + '<div class="rs" style="line-height:1.9">内网平台共用同一份 OA 登录态：在个人中心填好 OA 系统链接（可选浏览器登录态或粘贴会话 Cookie）并校验一次即可，Cookie 只在 Python 侧内存拼请求头，不落盘。</div>'
      + '<div style="margin-top:10px">' + (cookieOk()
        ? '<span class="tag green">已登录</span> <span class="rs">' + esc(((ST.auth.user || {}).nick) || ((ST.auth.user || {}).empId) || '') + '</span>'
        : '<span class="tag amber">未登录</span>') + '</div>'
      + '<div style="margin-top:14px;display:flex;gap:8px;flex-wrap:wrap">'
      + '<a class="btn sm primary" href="profile.html#login" data-login="1">去个人中心登录 →</a>'
      + (ST.on ? btn('recheckAuth', '刷新状态') : '') + skipBtn('cookie') + nextBtn('cookie') + '</div></div>';
  }
  function cliPanel() {
    const rows = cliItems().map(function (i) {
      return '<tr><td>' + esc(i.ico || '') + ' <b>' + esc(i.name || i.k) + '</b></td>'
        + '<td>' + (i.status === 'ok' ? '<span class="tag green">正常</span>' : '<span class="tag amber">未就绪</span>') + '</td>'
        + '<td class="rs">' + (i.status === 'ok' ? esc(((i.identity || [])[0] || {}).value || '') : '<code>' + esc(i.fixCmd || '') + '</code>') + '</td></tr>';
    }).join('');
    return '<div class="card pad"><h3>⌨️ CLI 接入</h3>'
      + '<div class="rs">本机命令行自管登录态（工作台不持凭据）：a1 内网研发 / dws 钉钉 / ossutil 对象存储 / aliyun OpenAPI / QoderCLI。</div>'
      + (!ST.on ? '<div class="rs" style="margin-top:8px">本地服务未运行：服务恢复后会自动重检。</div>'
        : rows ? '<table class="st-users" style="margin-top:8px"><tbody>' + rows + '</tbody></table>' : '<div class="rs" style="margin-top:8px">尚无 CLI 检测结果，点「现场重检」。</div>')
      + '<div style="margin-top:14px;display:flex;gap:8px;flex-wrap:wrap">'
      + (ST.on ? btn('recheckCli', '现场重检') : '') + skipBtn('cli') + nextBtn('cli') + '</div></div>';
  }
  function agentPanel() {
    const rows = agentItems().map(function (a) {
      return '<tr><td>' + esc(a.ico || '') + ' <b>' + esc(a.name || a.k) + '</b></td>'
        + '<td>' + (a.bin || a.cfgDir ? '<span class="tag green">已发现</span>' : '<span class="tag tbd">未发现</span>') + '</td>'
        + '<td>' + (a.integrated ? '<span class="tag blue">已接入</span>' : (a.enabled ? '<span class="tag green">已开启</span>' : '<span class="tag tbd">未开启</span>')) + '</td>'
        + '<td class="rs mono">' + esc(a.version || '') + '</td></tr>';
    }).join('');
    return '<div class="card pad"><h3>🤖 Agent 接入</h3>'
      + '<div class="rs">自动扫描本机编码 / 协同智能体（QoderCLI、QoderWake 等）；已接入的默认开启，扫描发现的默认关闭——在「系统设置 → 系统健康 → Agent 应用」里管理。</div>'
      + (rows ? '<table class="st-users" style="margin-top:8px"><tbody>' + rows + '</tbody></table>' : '<div class="rs" style="margin-top:8px">未发现本机 Agent 应用。</div>')
      + '<div style="margin-top:14px;display:flex;gap:8px;flex-wrap:wrap">' + skipBtn('agent') + nextBtn('agent') + '</div></div>';
  }
  function aitablePanel() {
    return '<div class="card pad"><h3>◱ AI 表格存储（可选）</h3>'
      + '<div class="rs" style="line-height:1.9">工作台有 8 处功能以钉钉 AI 表格为存储介质（线索 / 协作关系 / 历史工作 / 周期报告等）。'
      + '一键接入会在你的钉钉创建「Open Workbench 数据」多维表、批量建好 12 张数据表并自动写回本地配置。</div>'
      + '<div style="margin-top:14px;display:flex;gap:8px;flex-wrap:wrap">'
      + '<a class="btn sm primary" href="setup.html#guide/aitable-all">进入「AI 表格一键接入」指引 →</a>'
      + skipBtn('aitable') + nextBtn('aitable') + '</div></div>';
  }
  function ontologyPanel() {
    return '<div class="card pad"><h3>◎ 个人本体（可选）</h3>'
      + '<div class="rs" style="line-height:1.9">把钉钉（会话 / 关系数据）与微信（wxdump 产物导入）的人脉 / 群 / 项目归一成个人本体，供关系星图与本体 MCP 服务消费。'
      + '微信源须先通过端侧登录与数据完备性预检。</div>'
      + '<div style="margin-top:14px;display:flex;gap:8px;flex-wrap:wrap">'
      + (ST.on ? btn('buildOntology', '立即构建', 'primary') : '') + skipBtn('ontology') + nextBtn('ontology') + '</div></div>';
  }
  function donePanel() {
    const ss = steps().filter(function (s) { return s.id !== 'welcome' && s.id !== 'done'; });
    const rows = ss.map(function (s) {
      return '<div style="display:flex;gap:8px;align-items:center;padding:4px 0">' + stateIco(s.id) + '<b>' + esc(s.t) + '</b></div>';
    }).join('');
    return '<div class="card pad"><h3>✓ 本地化适配完成</h3>' + rows
      + '<div class="rs" style="margin-top:10px">完成后不再显示首启横幅；随时可回 setup.html 重跑或进「插件中心」开关页面。</div>'
      + '<div style="margin-top:14px;display:flex;gap:8px">' + btn('finish', '完成并进入驾驶舱', 'primary') + '</div></div>';
  }
  const PANELS = { welcome: welcomePanel, env: envPanel, data: dataPanel, cookie: cookiePanel, cli: cliPanel, agent: agentPanel, aitable: aitablePanel, ontology: ontologyPanel, done: donePanel };

  function render() {
    const root = document.getElementById('setupRoot');
    if (!root) return;
    const list = steps();
    const rail = list.map(function (s) {
      return '<div class="wz-step' + (s.id === ST.cur ? ' active' : '') + '" data-w="goto:' + s.id + '" style="cursor:pointer;display:flex;gap:8px;align-items:center;padding:8px 10px;border-radius:8px'
        + (s.id === ST.cur ? ';background:var(--brand-soft)' : '') + '">'
        + stateIco(s.id) + '<span>' + esc(s.ico + ' ' + s.t) + (s.optional ? ' <span class="rs">可选</span>' : '') + '</span></div>';
    }).join('');
    root.innerHTML = '<div style="display:grid;grid-template-columns:220px 1fr;gap:14px;align-items:start">'
      + '<div class="card pad" style="margin:0">' + rail + '</div>'
      + '<div>' + (PANELS[ST.cur] ? PANELS[ST.cur]() : '') + '</div></div>';
  }

  /* ---------------- 动作 ---------------- */
  function saveSteps(patch, after) {
    return S.bridge.put('/config', { setup: { steps: patch } }).then(function (j) {
      if (j && j.ok) ST.cfg = j;
      if (after) after();
      render();
    });
  }
  function act(cmd) {
    if (cmd.startsWith('goto:')) { ST.cur = cmd.slice(5); render(); return; }
    if (cmd.startsWith('skip:')) {
      const id = cmd.slice(5);
      const list = steps(), i = list.findIndex(function (s) { return s.id === id; });
      if (list[i + 1]) ST.cur = list[i + 1].id;
      saveSteps({ [id]: 'skipped' });
      return;
    }
    if (cmd === 'reping') { bootLoad(); return; }
    if (cmd === 'checkData') { probeData().then(render); return; }
    if (cmd === 'recheck') { ST.busy = '1'; render(); S.bridge.post('/health/check', {}, 120000).then(loadHealth).finally(function () { ST.busy = ''; render(); }); return; }
    if (cmd === 'recheckCli') { ST.busy = '1'; render(); S.bridge.post('/health/check', { group: 'cli' }, 120000).then(loadHealth).finally(function () { ST.busy = ''; render(); }); return; }
    if (cmd === 'recheckAuth') { loadAuth().then(render); return; }
    if (cmd === 'buildOntology') { ST.busy = '1'; render(); S.bridge.post('/refresh', { group: 'ontology' }, 900000).then(function () { saveSteps({ ontology: 'done' }); }).finally(function () { ST.busy = ''; render(); }); return; }
    if (cmd === 'finish') {
      ST.busy = '1'; render();
      S.bridge.put('/config', { setup: { done: true, completedAt: new Date().toISOString() } }).then(function () {
        location.href = 'index.html';
      });
      return;
    }
  }

  function loadHealth() { return S.bridge.get('/health/state').then(function (j) { if (j && j.ok && j.snapshot) ST.health = j.snapshot; }); }
  function loadAuth() { return S.bridge.get('/auth/status').then(function (j) { ST.auth = j && j.ok ? j : null; }); }
  /* 快照盘点：同源 HEAD 探 data/*（只关心存在性）+ 统一目录 /collections（覆盖连接器 / 插件）；
   * file:// 或桥离线时保持“未知”，目录接口不可用时退回纯 HEAD 探针 */
  function probeData() {
    ST.data = null;
    ST.coll = null;
    if (!ST.on) return Promise.resolve();
    const head = Promise.all(DATA_PROBES.map(function (p) {
      return fetch('../' + p.file, { method: 'HEAD', cache: 'no-store' }).then(function (r) { return !!r.ok; }).catch(function () { return false; });
    })).then(function (rows) {
      const out = {};
      DATA_PROBES.forEach(function (p, i) { out[p.id] = rows[i]; });
      ST.data = out;
    });
    const coll = S.bridge.get('/collections').then(function (j) {
      if (j && j.ok && Array.isArray(j.collections)) ST.coll = j;
    });
    return Promise.all([head, coll]);
  }
  function bootLoad() {
    S.bridge.ping(true).then(function (on) {
      ST.on = !!on;
      if (!on) { render(); return; }
      Promise.all([S.bridge.get('/config'), loadHealth(), loadAuth()]).then(function (r) {
        ST.cfg = r[0] && r[0].ok ? r[0] : null;
        return probeData();
      }).then(render);
    });
  }

  S.boot(function () {
    const root = document.getElementById('setupRoot');
    if (!root) return;
    root.addEventListener('click', function (e) {
      const t = e.target.closest('[data-w]');
      if (t) { act(t.dataset.w); return; }
      const rp = e.target.closest('[data-a="reping"]');
      if (rp) { /* 指引引擎离线卡片的重新检测 */
        S.bridge.ping(true).then(function (on) {
          ST.on = !!on;
          if (window.OW_GUIDE_LIB) { window.OW_GUIDE_LIB.setOnline(on); if (!window.OW_GUIDE_LIB.route()) bootLoad(); }
          else bootLoad();
        });
        return;
      }
      const lg = e.target.closest('[data-login]');
      if (lg) { e.preventDefault(); S.gotoLogin(); }
    });
    if (window.OW_GUIDE_LIB) {
      window.addEventListener('hashchange', function () { routeOrWizard(); });
    }
    /* 桥状态先探再挂指引库（指引路由命中时向导面板让位） */
    S.bridge.ping(true).then(function (on) {
      ST.on = !!on;
      if (window.OW_GUIDE_LIB) window.OW_GUIDE_LIB.mount(root, on);
      routeOrWizard();
    });
  });
  function routeOrWizard() {
    if (window.OW_GUIDE_LIB && window.OW_GUIDE_LIB.route()) return; /* #guide/<id> 由指引引擎接管 */
    bootLoad();
  }
})();
