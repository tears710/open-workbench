/* Agent 调度：magpie 模型切换 + 配额/用量 + 任务派发 + 工作台 AI 通道
 * 数据：GET /magpie/state|models|quota|usage|jobs|job（桥在线）；离线只提示起桥，不做本地兜底。
 * 红线：写操作只走桥的白名单路由；本页不读取、不展示任何密钥；派发必须勾选确认。 */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc;
  const PERIOD_KEY = 'sa.dispatch.period';
  const POLL_MS = 2500;

  const UI = {
    state: null, models: null, modelsBusy: false, modelsNote: '',
    agentsOk: false, quota: null, usage: null, jobs: [], jobsAt: 0,
    period: '7d', showHidden: false, expanded: {}, pick: {}, aiPick: null,
    busy: false, poll: null, tab: 'matrix', lastLoad: 0, toastT: null
  };

  try { const p = localStorage.getItem(PERIOD_KEY); if (['today', '7d', '30d', 'all'].indexOf(p) >= 0) UI.period = p; } catch (e) { /* 隐私模式忽略 */ }

  const $ = function (id) { return document.getElementById(id); };
  function e(x) { return esc(String(x == null ? '' : x)); }
  function ts(x) {
    if (!x) return '—';
    const d = new Date(x);
    if (isNaN(d.getTime())) return '—';
    const p = function (n) { return String(n).padStart(2, '0'); };
    return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }
  function dur(ms) {
    const n = Number(ms);
    if (!isFinite(n) || n < 0) return '—';
    if (n < 1000) return n + 'ms';
    if (n < 60000) return (n / 1000).toFixed(1) + 's';
    const m = Math.floor(n / 60000), s = Math.round((n % 60000) / 1000);
    return m + 'm' + (s ? ' ' + s + 's' : '');
  }
  function num(n) {
    const v = Number(n) || 0;
    if (v >= 1e9) return (v / 1e9).toFixed(2) + 'B';
    if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M';
    if (v >= 1e4) return (v / 1e3).toFixed(1) + 'K';
    return String(v);
  }
  function toast(msg, bad) {
    const el = $('dpToast');
    if (!el) return;
    el.textContent = String(msg || '');
    el.className = 'lg-toast' + (bad ? ' bad' : '');
    el.hidden = false;
    if (UI.toastT) clearTimeout(UI.toastT);
    UI.toastT = setTimeout(function () { el.hidden = true; }, 3600);
  }
  function tagCls(st) {
    if (st === 'ok') return 'tag green';
    if (st === 'error') return 'tag red';
    if (st === 'cancelled') return 'tag amber';
    return 'tag blue';
  }
  function stText(st) {
    return ({ running: '执行中', ok: '已完成', error: '失败', cancelled: '已取消' })[st] || st || '—';
  }

  /* ---------------- 读取 ---------------- */
  function loadState(opts) {
    const o = opts || {};
    return S.bridge.get('/magpie/state', 30000).then(function (j) {
      if (!j || j.offline) { renderOffline(j && j.note); return; }
      if (!j.ok) { renderOffline((j && j.note) || '读取 magpie 状态失败'); return; }
      UI.state = j;
      UI.lastLoad = Date.now();
      UI.jobs = (j.dispatch && j.dispatch.jobs) || [];
      renderAll();
      if (j.magpie && j.magpie.installed && (!UI.models || o.models)) loadModels(o.models === true);
    });
  }
  function loadModels(refresh) {
    if (UI.modelsBusy) return Promise.resolve();
    UI.modelsBusy = true;
    renderModelsNote('模型列表加载中…');
    return S.bridge.get('/magpie/models' + (refresh ? '?refresh=1' : ''), 45000).then(function (j) {
      UI.modelsBusy = false;
      if (!j || j.offline) { renderModelsNote('本地服务未运行'); return; }
      UI.models = j.rows || [];
      UI.modelsNote = j.ok ? (UI.models.length + ' 个模型 · ' + (j.source === 'gateway' ? '网关' : 'CLI')) : (j.note || '暂无模型');
      renderAgents();
      renderDispatchSelects();
      renderAiModels();
      renderModelsNote('');
    }).catch(function () { UI.modelsBusy = false; renderModelsNote('模型列表读取失败'); });
  }
  function loadQuota(refresh) {
    const meta = $('dpQuotaMeta');
    if (meta) meta.textContent = '读取中…';
    return S.bridge.get('/magpie/quota' + (refresh ? '?refresh=1' : ''), refresh ? 45000 : 20000).then(function (j) {
      if (!j || j.offline) { if (meta) meta.textContent = '本地服务未运行'; return; }
      UI.quota = j;
      renderQuota();
      renderUsage();
      loadUsage();
    });
  }
  function loadUsage() {
    return S.bridge.get('/magpie/usage?period=' + encodeURIComponent(UI.period), 15000).then(function (j) {
      if (!j || j.offline) return;
      UI.usage = j;
      renderUsage();
    });
  }
  function loadJobs() {
    return S.bridge.get('/magpie/jobs', 8000).then(function (j) {
      if (!j || j.offline || !j.ok) return;
      UI.jobs = j.jobs || [];
      UI.jobsAt = Date.now();
      renderJobs();
      syncPoll();
    });
  }
  function loadJob(id) {
    return S.bridge.get('/magpie/job?id=' + encodeURIComponent(id), 10000).then(function (j) {
      if (!j || !j.ok) { toast((j && j.note) || '作业读取失败', true); return; }
      const i = UI.jobs.findIndex(function (x) { return x.id === id; });
      if (i >= 0) UI.jobs[i] = Object.assign({}, UI.jobs[i], j.job, { full: true });
      renderJobs();
    });
  }

  /* ---------------- 顶部：状态与横幅 ---------------- */
  function renderOffline(note) {
    const b = $('dpBanner');
    if (b) {
      b.hidden = false;
      b.className = 'dp-banner bad';
      b.innerHTML = '<b>本地服务未运行</b><span>' + e(note || '页面只读显示上次结果')
        + '</span><span>启动：<code>npm run bridge</code></span>';
    }
    const top = $('dpTop');
    if (top) { top.className = 'pill sdot red'; top.textContent = '本地服务 · 离线'; }
  }
  function renderKpis() {
    const st = UI.state;
    const host = $('dpKpis');
    if (!st || !host) return;
    const m = st.magpie || {};
    const k = [];
    k.push({ t: 'magpie', v: m.installed ? (m.online ? '在线' : '已安装') : '未安装',
      s: m.installed ? (m.version ? 'v' + m.version : 'CLI 已就绪') : '需先安装 CLI',
      c: m.online ? 'ok' : (m.installed ? 'warn' : 'bad') });
    k.push({ t: 'Agent', v: String((st.agents || []).length), s: '本机已识别', c: '' });
    k.push({ t: '模型', v: m.modelCount ? String(m.modelCount) : (UI.models ? String(UI.models.length) : '—'),
      s: m.online ? '网关在册' : '网关离线', c: m.online ? 'ok' : 'warn' });
    const ai = st.ai || {};
    k.push({ t: '工作台 AI', v: ai.engine || 'auto', s: ai.model || '未指定模型', c: '' });
    const rts = (st.dispatch && st.dispatch.runtimes) || [];
    k.push({ t: '可用运行器', v: String(rts.filter(function (r) { return r.available; }).length) + ' / ' + String(rts.length), s: '派发白名单', c: '' });
    host.innerHTML = k.map(function (x) {
      return '<span class="dt-k" tabindex="0" data-tip="' + e(x.t + '：' + x.s) + '"><b class="' + (x.c || '') + '">'
        + e(x.v) + '</b>' + e(x.t) + '</span>';
    }).join('');

    const banner = $('dpBanner');
    if (!banner) return;
    if (!m.installed) {
      banner.hidden = false;
      banner.className = 'dp-banner';
      banner.innerHTML = '<b>未检测到 magpie</b><span>安装（macOS 菜单栏应用 + CLI）：</span>'
        + '<code>curl -fsSL https://usemagpie.ai/install.sh | sh</code>'
        + '<button type="button" class="btn sm" id="dpCopyInstall">复制命令</button>'
        + '<span>安装后在菜单栏完成 provider 登录，本页刷新即读取到 Agent 与模型。</span>';
      const c = $('dpCopyInstall');
      if (c) c.addEventListener('click', function () { S.copyText('curl -fsSL https://usemagpie.ai/install.sh | sh').then(function () { toast('已复制安装命令'); }); });
    } else if (!m.online) {
      banner.hidden = false;
      banner.className = 'dp-banner';
      banner.innerHTML = '<b>magpie 已安装，网关未响应</b><span>本页仍可读取 Agent 与切换模型；模型列表 / 配额 / 用量需媒体栏应用运行。</span>'
        + '<span>网关地址：<code>' + e(m.gateway || '') + '</code></span>';
    } else {
      banner.hidden = true;
    }

    const top = $('dpTop');
    if (top) {
      top.className = 'pill sdot ' + (m.online ? 'green' : (m.installed ? 'amber' : 'red'));
      top.textContent = 'magpie · ' + (m.online ? '在线' : (m.installed ? '网关离线' : '未安装'));
    }
    const upd = $('dpUpdated');
    if (upd) upd.textContent = UI.lastLoad ? '读取于 ' + ts(new Date(UI.lastLoad).toISOString()) : '';
  }

  /* ---------------- Agent 矩阵 ---------------- */
  function renderModelsNote(msg) {
    const n = $('dpModelsNote');
    if (n) n.textContent = msg || UI.modelsNote || '';
  }
  function optList(selected, extra) {
    const rows = [];
    const seen = {};
    const add = function (id, label, off) {
      if (!id || seen[id]) return;
      seen[id] = 1;
      rows.push('<option value="' + e(id) + '"' + (id === selected ? ' selected' : '') + (off ? ' disabled' : '') + '>'
        + e(label || id) + '</option>');
    };
    if (extra) add(extra, extra + '（当前）');
    (UI.models || []).forEach(function (m) { add(m.id, m.name && m.name !== m.id ? m.id + ' · ' + m.name : m.id); });
    return rows.join('');
  }
  function renderAgents() {
    const host = $('dpAgentBody');
    if (!host) return;
    const st = UI.state;
    const rows = (st && st.agents) || [];
    const vis = rows.filter(function (a) { return UI.showHidden || !a.hidden; });
    if (!st) { host.innerHTML = '<tr><td colspan="6" class="dp-qempty">读取中…</td></tr>'; return; }
    if (!st.magpie || !st.magpie.installed) {
      host.innerHTML = '<tr><td colspan="6" class="dp-qempty">未安装 magpie：安装后本页自动列出本机 Agent。</td></tr>';
      return;
    }
    if (!vis.length) {
      host.innerHTML = '<tr><td colspan="6" class="dp-qempty">magpie 未发现本机 Agent。'
        + (rows.length ? '有 ' + rows.length + ' 个隐藏项，勾选「显示隐藏项」查看。' : '先在各 Agent 里完成一次登录。') + '</td></tr>';
      return;
    }
    host.innerHTML = vis.map(function (a) {
      const pick = UI.pick[a.name] != null ? UI.pick[a.name] : a.model;
      const tags = [];
      if (a.hidden) tags.push('<span class="tag tbd">隐藏</span>');
      if (a.importable) tags.push('<span class="tag amber">可导入</span>');
      if (!a.detected) tags.push('<span class="tag tbd">未检测</span>');
      return '<tr class="' + (a.detected ? '' : 'off') + '">'
        + '<td><b>' + e(a.name) + '</b>' + (tags.length ? '<div class="dp-flds" style="margin-top:4px">' + tags.join('') + '</div>' : '') + '</td>'
        + '<td>' + (a.model ? '<span class="tag b">' + e(a.model) + '</span>' : '<span class="hint">—</span>') + '</td>'
        + '<td>' + (a.fields && a.fields.length
          ? '<div class="dp-flds">' + a.fields.map(function (f) { return '<span class="tag">' + e(f) + '</span>'; }).join('') + '</div>'
          : '<span class="hint">—</span>') + '</td>'
        + '<td class="dp-file" title="' + e(a.file || '') + '">' + e(a.file || '—') + '</td>'
        + '<td><select class="dp-model-sel" data-agent="' + e(a.name) + '" aria-label="为 ' + e(a.name) + ' 选择模型">'
        + optList(pick, a.model) + '</select></td>'
        + '<td><button type="button" class="btn sm" data-switch="' + e(a.name) + '">切换</button></td>'
        + '</tr>';
    }).join('');

    const note = $('dpAgentsNote');
    if (note) note.textContent = st.agentsNote || (vis.length + ' 个 Agent' + (rows.length !== vis.length ? '（已隐藏 ' + (rows.length - vis.length) + '）' : ''));

    host.querySelectorAll('select[data-agent]').forEach(function (sel) {
      sel.addEventListener('change', function () { UI.pick[sel.dataset.agent] = sel.value; });
    });
    host.querySelectorAll('button[data-switch]').forEach(function (btn) {
      btn.addEventListener('click', function () { switchModel(btn.dataset.switch, btn); });
    });
  }
  function switchModel(agent, btn) {
    const sel = Array.prototype.filter.call(document.querySelectorAll('select[data-agent]'), function (x) { return x.dataset.agent === agent; })[0];
    const model = sel ? sel.value : '';
    if (!model) { toast('先选择一个模型', true); return; }
    if (btn) { btn.disabled = true; btn.textContent = '切换中'; }
    S.bridge.post('/magpie/model', { agent: agent, model: model }, 40000).then(function (j) {
      if (btn) { btn.disabled = false; btn.textContent = '切换'; }
      if (!j || !j.ok) { toast((j && (j.note || j.code)) || '切换失败', true); return; }
      toast(agent + ' → ' + model);
      UI.pick[agent] = model;
      loadState();
    });
  }
  function renderProfiles() {
    const host = $('dpProfiles');
    if (!host) return;
    const st = UI.state;
    if (!st) return;
    const rows = st.profiles || [];
    if (!st.magpie || !st.magpie.installed) { host.innerHTML = '<div class="dp-qempty">安装 magpie 后可保存与应用 Profile。</div>'; return; }
    if (!rows.length) { host.innerHTML = '<div class="dp-qempty">还没有 Profile。调好各 Agent 的模型后，在下方命名并保存。</div>'; return; }
    host.innerHTML = rows.map(function (p) {
      return '<span class="dp-chip' + (p.current ? ' cur' : '') + '"><b>' + e(p.name) + '</b>'
        + (p.summary ? '<span class="hint" style="font-size:var(--fs-meta)">' + e(p.summary) + '</span>' : '')
        + (p.current ? '<span class="tag green">当前</span>' : '')
        + '<button type="button" data-pact="use" data-name="' + e(p.name) + '"' + (p.current ? ' disabled' : '') + '>应用</button>'
        + '<button type="button" data-pact="rm" data-name="' + e(p.name) + '">删除</button></span>';
    }).join('');
    host.querySelectorAll('button[data-pact]').forEach(function (btn) {
      btn.addEventListener('click', function () { profileAct(btn.dataset.pact, btn.dataset.name, btn); });
    });
  }
  function profileAct(action, name, btn) {
    if (action === 'rm' && !window.confirm('删除 Profile「' + name + '」？')) return;
    if (btn) btn.disabled = true;
    S.bridge.post('/magpie/profile', { action: action, name: name }, 45000).then(function (j) {
      if (btn) btn.disabled = false;
      if (!j || !j.ok) { toast((j && j.note) || '操作失败', true); return; }
      toast('已' + (action === 'use' ? '应用' : action === 'rm' ? '删除' : '保存') + '「' + name + '」');
      loadState();
    });
  }
  function saveProfile() {
    const inp = $('dpProfileName');
    const name = inp ? inp.value.trim() : '';
    if (!name) { toast('先填写 Profile 名称', true); return; }
    profileAct('save', name, $('dpProfileSave'));
    if (inp) inp.value = '';
  }

  /* ---------------- 配额与用量 ---------------- */
  function pct(used, limit) {
    const u = Number(used), l = Number(limit);
    if (!isFinite(u) || !isFinite(l) || l <= 0) return null;
    return Math.max(0, Math.min(100, Math.round(u / l * 100)));
  }
  function renderQuota() {
    const host = $('dpQuota');
    if (!host) return;
    const q = UI.quota;
    const meta = $('dpQuotaMeta');
    if (!q) { host.innerHTML = '<div class="dp-qempty">读取中…</div>'; return; }
    if (meta) meta.textContent = (q.source === 'gateway' ? '网关' : q.source === 'cli' ? 'CLI' : '—') + (q.fetchedAt ? ' · ' + ts(q.fetchedAt) : '');
    if (!q.ok || !(q.rows || []).length) {
      host.innerHTML = '<div class="dp-qempty">' + e(q.note || '暂无配额读数') + '</div>';
      return;
    }
    host.innerHTML = q.rows.map(function (c) {
      const win = (c.windows || []).map(function (w) {
        const p = pct(w.used, w.limit);
        const val = w.unlimited ? '不限' : (w.display || (w.limit ? (num(w.used) + ' / ' + num(w.limit) + (w.unit ? ' ' + w.unit : '')) : (w.used ? num(w.used) : '—')));
        return '<div class="dp-qw-row"><span class="nm">' + e(w.name || '额度') + '</span><span class="vl">' + e(val) + '</span>'
          + (p == null ? '' : '<div class="dp-qw-bar"><i class="' + (p >= 85 ? 'hot' : '') + '" style="width:' + p + '%"></i></div>')
          + (w.resetSecs ? '<span class="hint" style="grid-column:1/-1;font-size:var(--fs-meta);color:var(--ink-4)">重置于 ' + e(Math.round(w.resetSecs / 60)) + ' 分钟后</span>' : '')
          + '</div>';
      }).join('');
      return '<div class="dp-qcard"><h4>' + e(c.name || c.provider || 'provider')
        + (c.plan ? '<span class="tag blue">' + e(c.plan) + '</span>' : '')
        + (c.error ? '<span class="tag red">' + e(c.error) + '</span>' : '') + '</h4>'
        + (c.user || c.balance ? '<div class="sub">' + e([c.user, c.balance].filter(Boolean).join(' · ')) + '</div>' : '')
        + (win ? '<div class="dp-qw">' + win + '</div>' : '<div class="sub">未返回额度窗口</div>')
        + '</div>';
    }).join('');
  }
  function renderUsage() {
    const host = $('dpUsage');
    if (!host) return;
    const u = UI.usage;
    if (!u) { host.innerHTML = '<div class="dp-qempty">读取中…</div>'; return; }
    const d = u.data || {};
    const meta = $('dpUsageMeta');
    if (meta) meta.textContent = (u.ok ? '' : (u.note || '不可读') + ' · ') + (d.period || UI.period) + (d.since ? ' · 自 ' + ts(d.since) : '');
    const kpis = [
      { t: '调用', v: num(d.calls) }, { t: '错误', v: num(d.errors), c: d.errors ? 'bad' : '' },
      { t: '输入 token', v: num(d.input) }, { t: '输出 token', v: num(d.output) },
      { t: '缓存读取', v: num(d.cacheRead) }, { t: '估算成本', v: (Number(d.cost) || 0).toFixed(2) }
    ];
    const models = (d.models || []).map(function (m) {
      return '<tr><td><b>' + e(m.id) + '</b></td><td>' + e(num(m.calls)) + '</td><td>' + e(num(m.input)) + '</td>'
        + '<td>' + e(num(m.output)) + '</td><td>' + e((Number(m.cost) || 0).toFixed(2)) + '</td></tr>';
    }).join('');
    host.innerHTML = '<div class="dp-kpis" style="margin-top:0">' + kpis.map(function (x) {
      return '<div class="dp-kpi"><b class="' + (x.c || '') + '">' + e(x.v) + '</b><span>' + e(x.t) + '</span></div>';
    }).join('') + '</div>'
      + (models ? '<div class="ctbl-wrap" style="max-height:340px"><table class="ctbl"><thead><tr><th scope="col">模型</th>'
        + '<th scope="col">调用</th><th scope="col">输入</th><th scope="col">输出</th><th scope="col">成本</th></tr></thead>'
        + '<tbody>' + models + '</tbody></table></div>' : '<div class="dp-qempty">该区间没有按模型的调用记录。</div>');
  }

  /* ---------------- 任务派发 ---------------- */
  const QUICK = [
    { t: '代码审阅', p: '请审阅下面这段代码，先给结论，再按「必须改 / 建议改 / 可以不改」列出问题，每条给最小修改建议。\n\n```\n\n```' },
    { t: '总结要点', p: '把下面的材料压缩成不超过 5 条的要点，每条一句话，保留关键数字与结论。\n\n' },
    { t: '生成测试', p: '为下面的函数补单元测试，覆盖正常路径与边界条件，输出可直接运行的测试文件内容。\n\n' },
    { t: '方案对比', p: '给出两个可选方案的对比：目标、做法、代价、风险、适用条件，最后给推荐结论与前提。\n\n' }
  ];
  function renderQuick() {
    const host = $('dpQuick');
    if (!host) return;
    host.innerHTML = QUICK.map(function (q, i) { return '<button type="button" class="chip" data-quick="' + i + '">' + e(q.t) + '</button>'; }).join('');
    host.querySelectorAll('button[data-quick]').forEach(function (b) {
      b.addEventListener('click', function () {
        const ta = $('dpPrompt');
        if (!ta) return;
        ta.value = QUICK[+b.dataset.quick].p;
        syncPrompt();
        ta.focus();
      });
    });
  }
  function renderDispatchSelects() {
    const rs = $('dpRuntime');
    const st = UI.state;
    if (rs && st) {
      const cur = rs.value;
      const rows = (st.dispatch && st.dispatch.runtimes) || [];
      rs.innerHTML = rows.map(function (r) {
        return '<option value="' + e(r.id) + '"' + (r.available ? '' : ' disabled') + '>' + e(r.label)
          + (r.available ? '' : ' · 未安装') + '</option>';
      }).join('');
      const pick = rows.filter(function (r) { return r.id === cur && r.available; })[0]
        || rows.filter(function (r) { return r.available; })[0];
      if (pick) rs.value = pick.id;
      renderRuntimeNote();
      const lim = st.dispatch && st.dispatch.limits;
      const limEl = $('dpLimits');
      if (lim && limEl) limEl.textContent = '超时 ' + Math.round(lim.timeoutMs / 60000) + ' 分钟 · 最多 ' + lim.maxConcurrent + ' 个并发';
    }
    const ag = $('dpAgent');
    if (ag && st) {
      const cur = ag.value;
      const rows = (st.agents || []).filter(function (a) { return a.detected !== false || a.model; });
      ag.innerHTML = '<option value="">不切换</option>' + rows.map(function (a) {
        return '<option value="' + e(a.name) + '">' + e(a.name) + (a.model ? ' · ' + e(a.model) : '') + '</option>';
      }).join('');
      ag.value = rows.some(function (a) { return a.name === cur; }) ? cur : '';
    }
    const md = $('dpModel');
    if (md) {
      const cur = md.value;
      md.innerHTML = '<option value="">不切换</option>' + optList('');
      if (cur && (UI.models || []).some(function (m) { return m.id === cur; })) md.value = cur;
    }
    syncRuntimeNote();
  }
  function renderRuntimeNote() {
    const st = UI.state, sel = $('dpRuntime'), note = $('dpRuntimeNote');
    if (!st || !sel || !note) return;
    const r = ((st.dispatch && st.dispatch.runtimes) || []).filter(function (x) { return x.id === sel.value; })[0];
    if (!r) { note.textContent = '—'; return; }
    note.textContent = (r.note || '') + (r.available ? '' : '（未找到 ' + r.bin + '）') + ' · 工作目录：临时目录';
  }
  function syncRuntimeNote() {
    const sel = $('dpRuntime');
    if (sel) sel.addEventListener('change', renderRuntimeNote);
  }
  function syncPrompt() {
    const ta = $('dpPrompt'), c = $('dpPromptLen'), run = $('dpRun'), ck = $('dpConfirm');
    const n = ta ? ta.value.length : 0;
    if (c) c.textContent = String(n);
    if (run) run.disabled = !(ck && ck.checked) || !n || UI.busy;
  }
  function doDispatch() {
    const rt = $('dpRuntime'), ta = $('dpPrompt'), ck = $('dpConfirm');
    const agent = $('dpAgent'), model = $('dpModel');
    if (!rt || !ta || !ck || !ck.checked) { toast('请先勾选确认', true); return; }
    const prompt = ta.value;
    if (!prompt.trim()) { toast('任务内容为空', true); return; }
    const body = { runtime: rt.value, prompt: prompt, confirm: true };
    if (agent && agent.value) body.agent = agent.value;
    if (agent && agent.value && model && model.value) body.model = model.value;
    UI.busy = true;
    syncPrompt();
    S.bridge.post('/magpie/dispatch', body, 30000).then(function (j) {
      UI.busy = false;
      syncPrompt();
      if (!j || j.offline) { toast('本地服务未运行', true); return; }
      if (!j.ok) { toast((j.note || j.code || '派发失败'), true); return; }
      toast('已派发：' + j.job.id);
      UI.expanded[j.job.id] = true;
      ta.value = '';
      if (ck) ck.checked = false;
      syncPrompt();
      UI.jobs.unshift(j.job);
      renderJobs();
      syncPoll();
      switchTab('dispatch');
    });
  }
  function renderJobs() {
    const host = $('dpJobs');
    if (!host) return;
    const rows = UI.jobs || [];
    const running = rows.filter(function (j) { return j.status === 'running'; }).length;
    const meta = $('dpJobsMeta');
    if (meta) meta.textContent = rows.length ? (running ? running + ' 个执行中 · ' : '') + '共 ' + rows.length + ' 条' : '暂无作业';
    const cnt = $('dpJobCnt');
    if (cnt) { cnt.hidden = !running; cnt.textContent = String(running); }
    if (!rows.length) { host.innerHTML = '<div class="dp-qempty">还没有派发记录。作业在桥进程内执行，桥重启后列表清空。</div>'; return; }
    host.innerHTML = rows.map(function (j) {
      const open = !!UI.expanded[j.id];
      const started = j.startedAt ? ts(j.startedAt) : '—';
      const ms = j.ms != null ? j.ms : (j.status === 'running' ? Date.now() - new Date(j.startedAt).getTime() : null);
      return '<div class="dp-job' + (j.status === 'error' ? ' err' : '') + '" data-job="' + e(j.id) + '">'
        + '<div class="head">'
        + '<span class="' + tagCls(j.status) + '">' + e(stText(j.status)) + '</span>'
        + '<span class="who">' + e(j.runtimeLabel || j.runtime) + '</span>'
        + (j.agent ? '<span class="meta">' + e(j.agent) + (j.model ? ' · ' + e(j.model) : '') + '</span>' : '')
        + '<span class="meta">' + e(started) + ' · ' + e(dur(ms)) + (j.timedOut ? ' · 超时' : '') + '</span>'
        + '<span class="pt-sp" style="flex:1"></span>'
        + '<button type="button" class="btn xs" data-expand="' + e(j.id) + '">' + (open ? '收起' : '查看输出') + '</button>'
        + (j.status === 'running' ? '<button type="button" class="btn xs danger" data-cancel="' + e(j.id) + '">取消</button>' : '')
        + '</div>'
        + '<div class="prev">' + e(j.promptPreview || '') + (j.promptLen > 120 ? ' …（' + e(j.promptLen) + ' 字符）' : '') + '</div>'
        + (open ? '<pre>' + e((j.output || '') + (j.error && j.error !== j.output ? '\n[stderr]\n' + j.error : '')
          + (j.truncated ? '\n…（输出已截断）' : '')) + '</pre>' : '')
        + '</div>';
    }).join('');
    host.querySelectorAll('button[data-expand]').forEach(function (b) {
      b.addEventListener('click', function () {
        const id = b.dataset.expand;
        const j = UI.jobs.filter(function (x) { return x.id === id; })[0];
        if (UI.expanded[id]) { delete UI.expanded[id]; renderJobs(); return; }
        UI.expanded[id] = true;
        if (j && !j.full) loadJob(id); else renderJobs();
      });
    });
    host.querySelectorAll('button[data-cancel]').forEach(function (b) {
      b.addEventListener('click', function () {
        b.disabled = true;
        S.bridge.post('/magpie/dispatch/cancel', { id: b.dataset.cancel }, 15000).then(function (j) {
          if (!j || !j.ok) { b.disabled = false; toast((j && j.note) || '取消失败', true); return; }
          toast('已取消'); loadJobs();
        });
      });
    });
  }
  function syncPoll() {
    const running = (UI.jobs || []).some(function (j) { return j.status === 'running'; });
    if (running && !UI.poll) {
      UI.poll = setInterval(function () {
        if (document.hidden) return;
        loadJobs().then(function () { if (!(UI.jobs || []).some(function (j) { return j.status === 'running'; })) stopPoll(); });
      }, POLL_MS);
    } else if (!running) stopPoll();
  }
  function stopPoll() { if (UI.poll) { clearInterval(UI.poll); UI.poll = null; } }
  function clearJobs() {
    S.bridge.post('/magpie/dispatch/clear', {}, 15000).then(function (j) {
      if (!j || !j.ok) { toast('清理失败', true); return; }
      UI.expanded = {};
      UI.jobs = j.jobs || [];
      renderJobs();
      toast('已清理 ' + j.removed + ' 条');
    });
  }

  /* ---------------- 工作台 AI 通道 ---------------- */
  function renderAi() {
    const st = UI.state;
    if (!st) return;
    const ai = st.ai || {};
    const en = $('dpAiEngine'), md = $('dpAiModel'), now = $('dpAiModelNow'), note = $('dpAiNote'), eng = $('dpAiEngines');
    if (en && document.activeElement !== en) en.value = ai.engine || 'auto';
    /* 未改动过下拉时跟随已保存值；用户选了未保存的模型不被后台刷新重置 */
    if (UI.aiPick == null || UI.aiPick === UI.aiSaved) UI.aiPick = ai.model || '';
    UI.aiSaved = ai.model || '';
    if (now) now.textContent = ai.model || '未指定';
    if (note) note.textContent = ai.engine === 'magpie' && !ai.model ? '选择 magpie 通道时必须在右侧指定模型，否则调用会直接失败。' : '';
    const eg = (st.ai && st.ai.engines) || {};
    const mb = st.magpie || {};
    const avail = [];
    if (eg.qodercli) avail.push('QoderCLI');
    if (eg.dashscope) avail.push('DashScope');
    if (eg.magpie || mb.installed) avail.push('magpie');
    if (eng) eng.textContent = '当前可用：' + (avail.length ? avail.join(' · ') : '无（本机能力会直接拒绝）');
    renderAiModels();
    if (md) md.disabled = (en ? en.value : ai.engine) !== 'magpie';
  }
  function renderAiModels() {
    const md = $('dpAiModel');
    if (!md) return;
    const sel = UI.aiPick || '';
    md.innerHTML = '<option value="">未指定</option>' + optList(sel, sel && !(UI.models || []).some(function (m) { return m.id === sel; }) ? sel : null);
    md.value = sel;
  }
  function saveAi() {
    const en = $('dpAiEngine'), md = $('dpAiModel');
    if (!en) return;
    const engine = en.value;
    const model = md && engine === 'magpie' ? md.value : (UI.state && UI.state.ai ? UI.state.ai.model : '');
    if (engine === 'magpie' && !model) { toast('选择 magpie 通道时必须指定模型', true); return; }
    S.bridge.post('/magpie/ai', { engine: engine, model: model }, 20000).then(function (j) {
      if (!j || !j.ok) { toast((j && j.note) || '保存失败', true); return; }
      toast('已保存：' + engine + (model && engine === 'magpie' ? ' · ' + model : ''));
      loadState();
    });
  }

  /* ---------------- 渲染汇总 ---------------- */
  function renderAll() {
    renderKpis();
    renderAgents();
    renderProfiles();
    renderAi();
    renderDispatchSelects();
    renderJobs();
    syncPoll();
  }
  function renderTab(id) {
    UI.tab = id;
    if (id === 'quota' && !UI.quota) loadQuota(false);
    if (id === 'quota' && UI.quota && !UI.usage) loadUsage();
    if (id === 'dispatch') loadJobs();
  }
  function switchTab(id) { if (window.__dpTabs) window.__dpTabs.set(id); }

  /* ---------------- 初始化 ---------------- */
  function wire() {
    const rf = $('dpRefresh');
    if (rf) rf.addEventListener('click', function () { rf.disabled = true; loadState().then(function () { rf.disabled = false; if (UI.tab === 'quota') loadQuota(false); }); });
    const top = $('dpTop');
    if (top) top.addEventListener('click', function () { loadState(); });
    const sh = $('dpShowHidden');
    if (sh) sh.addEventListener('change', function () { UI.showHidden = sh.checked; renderAgents(); });
    const mr = $('dpModelsRefresh');
    if (mr) mr.addEventListener('click', function () { loadModels(true); });
    const ps = $('dpProfileSave');
    if (ps) ps.addEventListener('click', saveProfile);
    const pn = $('dpProfileName');
    if (pn) pn.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') saveProfile(); });
    const qr = $('dpQuotaRefresh');
    if (qr) qr.addEventListener('click', function () { loadQuota(true).then(loadUsage); });
    const per = $('dpPeriod');
    if (per) per.querySelectorAll('button[data-period]').forEach(function (b) {
      b.addEventListener('click', function () {
        UI.period = b.dataset.period;
        try { localStorage.setItem(PERIOD_KEY, UI.period); } catch (e) { /* 忽略 */ }
        per.querySelectorAll('button').forEach(function (x) { x.classList.toggle('on', x === b); });
        loadUsage();
      });
    });
    const ta = $('dpPrompt');
    if (ta) ta.addEventListener('input', syncPrompt);
    const ck = $('dpConfirm');
    if (ck) ck.addEventListener('change', syncPrompt);
    const run = $('dpRun');
    if (run) run.addEventListener('click', doDispatch);
    const cl = $('dpClear');
    if (cl) cl.addEventListener('click', clearJobs);
    const en = $('dpAiEngine');
    if (en) en.addEventListener('change', function () {
      const md = $('dpAiModel');
      if (md) md.disabled = en.value !== 'magpie';
      if (en.value === 'magpie') loadModels(false);
    });
    const md = $('dpAiModel');
    if (md) md.addEventListener('change', function () { UI.aiPick = md.value; });
    const sv = $('dpAiSave');
    if (sv) sv.addEventListener('click', saveAi);
  }

  S.boot(function () {
    window.__dpTabs = S.panelTabs('#dpRoot', { persist: 'dispatch', onChange: renderTab });
    renderQuick();
    wire();
    const per = $('dpPeriod');
    if (per) per.querySelectorAll('button[data-period]').forEach(function (b) { b.classList.toggle('on', b.dataset.period === UI.period); });
    syncPrompt();
    renderAgents();
    loadState();
    loadJobs();
  });
})();
