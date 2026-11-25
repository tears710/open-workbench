/* 数字员工 · 分身管理 / 群管理（docs/twin-management-requirements.md）
 *
 * 页面级 Tab 由 core.js 的 S.panelTabs 驱动；本文件只负责两个面板的内容：
 *   分身管理：编队 → 详情（概览 / 上下文能力 / 群入驻 / 问答与接管 / 版本）→ 五步向导
 *   群管理：钉钉群目录 + 在驻分身 + 挂载摘要 + 健康
 *
 * 数据只走本地桥（/twins /bindings /qa /groups）；桥离线时按 data/twins.js 脱敏快照只读展示。
 * 红线：页面不接触 QCA PAT、钉钉应用密钥；待放行草稿正文只来自桥的进程内存，不落 data/*.js。
 */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc;

  const ROLE = { presales: '售前方案', delivery: '交付支持', product: '产品答疑', success: '客户成功' };
  const STATUS = { draft: '草稿', published: '运行中', paused: '已暂停', offline: '已下线' };
  const QA_STATE = {
    draft: '待放行', dryrun: '试问', sent: '已发送', handoff: '人工接管', handoff_released: '已交还',
    ignored: '已忽略', intercepted: '口径拦截', unknown: '需人工', skipped: '已跳过'
  };
  const QA_CLASS = { draft: 'amber', sent: 'green', handoff: 'blue', intercepted: 'purple', unknown: '', skipped: '' };
  const SENS = { L1: 'L1 对外', L2: 'L2 受控', L3: 'L3 私有' };
  const KIND = { kb: '知识库', case: '案例', fact: '本体事实', tool: '工具', group: '群上下文', persona: '人格口径' };
  const TOOLS = { 'kb.search': '知识库检索', 'case.search': '案例检索', 'fact.customer': '客户事实卡', 'ontology.read': '本体只读' };
  const NODES = { local: '本机', macmini: 'MacMini', ecs: 'ECS' };

  const T = {
    inited: false, twins: [], groups: [], ledger: '',
    curId: '', detail: null, bindings: [], qa: [], dtab: 'overview',
    wiz: null, msg: '', busy: false,
    options: null, qk: null
  };
  const GRADES = ['L1', 'L2', 'L3'];
  const FILL_LABEL = { capability: '目录', behavior: '口径', runtime: '运行配置', toolset: '工具' };

  function $(id) { return document.getElementById(id); }
  function twinsRoot() { return $('twinRoot'); }
  function groupsRoot() { return $('groupRoot'); }

  function fmtTs(ms) {
    if (!ms) return '—';
    const d = new Date(Number(ms));
    if (isNaN(d.getTime())) return '—';
    const p = function (n) { return (n < 10 ? '0' : '') + n; };
    return (d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function fmtRel(ms) {
    if (!ms) return '—';
    const s = Math.max(0, Math.round((Date.now() - Number(ms)) / 1000));
    if (s < 60) return s + ' 秒前';
    if (s < 3600) return Math.round(s / 60) + ' 分钟前';
    if (s < 86400) return Math.round(s / 3600) + ' 小时前';
    return Math.round(s / 86400) + ' 天前';
  }
  function tag(text, cls) { return '<span class="tag ' + (cls || '') + '">' + esc(text) + '</span>'; }
  function statusTag(s) {
    return tag(STATUS[s] || s, s === 'published' ? 'green' : s === 'paused' ? 'amber' : '');
  }
  function qaTag(s) { return tag(QA_STATE[s] || s, QA_CLASS[s] || ''); }
  function sensStats(items) {
    const out = { L1: 0, L2: 0, L3: 0 };
    (items || []).forEach(function (it) { out[it.sensitivity] = (out[it.sensitivity] || 0) + 1; });
    return out;
  }
  function statsLine(stats) {
    return 'L1 ' + stats.L1 + ' · L2 ' + stats.L2 + ' · L3 ' + stats.L3;
  }
  function errText(e) { return String((e && e.message) || e || '操作失败'); }

  /* ---------------- 桥请求 ---------------- */
  const BRIDGE_FN = { GET: 'get', POST: 'post', PUT: 'put', PATCH: 'patch', DELETE: 'del' };
  async function api(method, path, body) {
    const name = BRIDGE_FN[method];
    if (!name || !S.bridge[name]) throw new Error('本地桥不支持 ' + method);
    const out = name === 'get' ? await S.bridge.get(path) : await S.bridge[name](path, body);
    if (!out) throw new Error('本地桥无响应');
    if (out.offline) return out;
    if (out.ok === false) {
      const e = new Error(out.note || out.code || ('HTTP ' + (out.code || 'error')));
      e.payload = out;
      throw e;
    }
    return out;
  }
  function offlineCard(what) {
    return '<div class="offline-note">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>' +
      '<div><b>本地桥未运行</b>，' + esc(what || '分身管理') + '需要桥的写入与审计接口。' +
      '<div style="margin-top:4px">在仓库目录运行 <code>npm run bridge</code> 后刷新本页；托管与审计都在本机，不经浏览器。</div></div></div>';
  }
  function msgBar() {
    if (!T.msg) return '';
    return '<div class="tw-msg ' + (T.msg.kind === 'err' ? 'err' : 'ok') + '">' + esc(T.msg.text) + '</div>';
  }
  function setMsg(text, kind) {
    T.msg = text ? { text: text, kind: kind || 'ok' } : '';
    const el = $('twMsg');
    if (el) { el.className = 'tw-msg ' + (kind === 'err' ? 'err' : 'ok'); el.textContent = text || ''; el.hidden = !text; }
  }

  /* ---------------- 角色预设（/twins/options） ---------------- */
  async function loadOptions(force) {
    if (T.options && !force) return T.options;
    try {
      const out = await api('GET', '/twins/options');
      if (!out.offline && out.presets) T.options = out;
    } catch (e) { /* 预设取不到就退回手工向导，不影响既有能力 */ }
    return T.options;
  }
  function presetOf(role) {
    return ((T.options && T.options.presets) || []).filter(function (p) { return p.role === role; })[0] || null;
  }
  function presetItems(role) {
    const p = presetOf(role);
    return p ? p.items.map(function (it) {
      return { kind: it.kind, ref: it.ref, name: it.name, sensitivity: it.sensitivity, scope: {} };
    }) : [];
  }
  function runtimeDefaults() {
    const d = (T.options && T.options.defaults && T.options.defaults.runtime) || {};
    return {
      model: d.model || 'auto', maxTurns: d.maxTurns || 6, timeoutMs: d.timeoutMs || 20000,
      concurrency: d.concurrency || 1, dailyTokenCap: d.dailyTokenCap || 50000, node: d.node || 'local'
    };
  }
  function behaviorOfPreset(p) {
    const b = Object.assign({}, (T.options && T.options.defaults && T.options.defaults.behavior) || {});
    if (p) { b.tone = p.tone; b.escalation = p.escalation; }
    b.language = 'zh'; b.maxChars = Number(b.maxChars) || 600; b.citeRequired = true;
    b.prohibited = ['quote', 'commit', 'poc'];
    return b;
  }
  function itemKey(it) { return it.kind + '|' + it.ref; }
  function topGrade(items) {
    let top = 'L1';
    (items || []).forEach(function (it) { if (GRADES.indexOf(it.sensitivity) > GRADES.indexOf(top)) top = it.sensitivity; });
    return top;
  }
  function uniqueNameLocal(base) {
    const used = new Set((T.twins || []).map(function (t) { return String(t.name || '').toLowerCase(); }));
    if (!used.has(String(base).toLowerCase())) return base;
    for (let i = 2; i < 100; i++) {
      const n = String(base).slice(0, 58) + '（' + i + '）';
      if (!used.has(n.toLowerCase())) return n;
    }
    return base;
  }
  function tplCounts(p) {
    const s = p.stats || {};
    const bits = ['目录 ' + ((p.items || []).length), 'L1 ' + (s.L1 || 0), 'L2 ' + (s.L2 || 0)];
    if (s.entries) bits.push('本机 ' + s.entries + ' 条');
    return bits;
  }
  function groupCandidates() {
    if (T.options && T.options.groups && T.options.groups.groups) {
      return T.options.groups.groups.filter(function (g) { return !g.bound && !g.customer; });
    }
    return (T.groups || []).filter(function (g) {
      if (g.customer || (g.tags || []).indexOf('customer') >= 0) return false;
      return !(g.binding && g.binding.status === 'active');
    });
  }

  /* ---------------- 分身编队 ---------------- */
  async function loadTwins() {
    const root = twinsRoot();
    if (!root || T.curId) return;
    root.innerHTML = '<div class="tw-empty">加载分身编队…</div>';
    try {
      const out = await api('GET', '/twins');
      if (out.offline) { renderTwinOffline(); return; }
      T.twins = out.twins || [];
      renderTwins();
    } catch (e) {
      root.innerHTML = '<div class="tw-msg err">读取分身列表失败：' + esc(errText(e)) + '</div>';
    }
  }
  function renderTwinOffline() {
    const snap = window.__TWINS__ || {};
    const list = Array.isArray(snap.twins) ? snap.twins : [];
    const root = twinsRoot();
    let html = offlineCard('分身管理');
    if (list.length) {
      html += '<div class="tw-head"><div><h3>分身编队 · 只读快照</h3>' +
        '<p class="tw-sub">生成于 ' + esc(fmtTs(Date.parse(snap.generatedAt || ''))) + ' · 只含脱敏元数据</p></div></div>' +
        '<div class="tw-kpis">' +
        '<div class="tw-kpi"><b>' + list.length + '</b><span>分身</span></div>' +
        '<div class="tw-kpi"><b>' + (snap.groupCount || 0) + '</b><span>在驻群</span></div>' +
        '</div><div class="tw-cards">' + list.map(function (t) {
          return '<div class="tw-card"><div class="tw-card-h"><b>' + esc(t.name) + '</b>' +
            statusTag(t.status) + '<span class="tw-v">' + esc(t.currentVersion || '—') + '</span></div>' +
            '<div class="tw-meta">' + esc(ROLE[t.role] || t.role) + '</div>' +
            '<div class="tw-stats"><span>在驻群 <b>' + t.bindingCount + '</b></span><span>版本 <b>' + t.versionCount + '</b></span>' +
            '<span>上下文 <b>' + ((t.capability && t.capability.itemCount) || 0) + '</b></span></div></div>';
        }).join('') + '</div>';
    }
    root.innerHTML = html;
  }
  function renderTwins() {
    const root = twinsRoot();
    if (!root) return;
    const st = { run: 0, draft: 0, bind: 0, qa: 0 };
    T.twins.forEach(function (t) {
      if (t.status === 'published') st.run++;
      if (t.status === 'draft') st.draft++;
      st.bind += Number(t.bindingCount) || 0;
      st.qa += Number(t.qa24h) || 0;
    });
    let html = '<div id="twMsg" class="tw-msg ' + (T.msg && T.msg.kind === 'err' ? 'err' : 'ok') + '"' + (T.msg ? '' : ' hidden') + '>' +
      esc(T.msg ? T.msg.text : '') + '</div>' +
      '<div class="tw-head"><div><h3>分身编队</h3>' +
      '<p class="tw-sub">运行中 ' + st.run + ' · 草稿 ' + st.draft + ' · 在驻群 ' + st.bind + ' · 今日问答 ' + st.qa + '</p></div>' +
      '<div class="tw-actions"><button class="btn primary sm" data-tw="quick">快速创建</button>' +
      '<button class="btn sm" data-tw="new">精细配置</button></div></div>' +
      '<div class="tw-kpis">' +
      '<div class="tw-kpi"><b>' + T.twins.length + '</b><span>分身总数</span></div>' +
      '<div class="tw-kpi"><b>' + st.run + '</b><span>运行中</span></div>' +
      '<div class="tw-kpi"><b>' + st.bind + '</b><span>在驻群</span></div>' +
      '<div class="tw-kpi"><b>' + st.qa + '</b><span>今日问答</span></div>' +
      '</div>';
    if (!T.twins.length) {
      html += '<div class="tw-empty"><b>还没有分身</b>' +
        '<p>选一个角色模板，一步创建并发布 v1.0：名称、口径、运行配置与可挂载目录都按本机数据预填，之后可随时改。</p>' +
        '<button class="btn primary sm" data-tw="quick">快速创建第一个分身</button> ' +
        '<button class="btn sm" data-tw="new">精细配置</button></div>';
    } else {
      html += '<div class="tw-cards">' + T.twins.map(function (t) {
        return '<div class="tw-card">' +
          '<div class="tw-card-h"><b>' + esc(t.name) + '</b>' + statusTag(t.status) +
          '<span class="tw-v">' + esc(t.currentVersion || '未发布') + '</span></div>' +
          '<div class="tw-meta">' + esc(ROLE[t.role] || t.role) +
          (t.oncallUid ? ' · 值班 ' + esc(t.oncallUid) : '') + '</div>' +
          (t.intro ? '<p class="tw-intro">' + esc(t.intro) + '</p>' : '') +
          '<div class="tw-stats"><span>在驻群 <b>' + (t.bindingCount || 0) + '</b></span>' +
          '<span>版本 <b>' + (t.versionCount || 0) + '</b></span>' +
          '<span>今日问答 <b>' + (t.qa24h || 0) + '</b></span></div>' +
          '<div class="tw-card-a"><button class="btn sm" data-tw="open" data-id="' + esc(t.id) + '">查看</button>' +
          '<button class="btn sm" data-tw="edit" data-id="' + esc(t.id) + '">编辑配置</button></div>' +
          '</div>';
      }).join('') + '</div>';
    }
    root.innerHTML = html;
  }

  /* ---------------- 快速创建（模板 → v1.0 → 可选入驻） ---------------- */
  function closeModals() { document.querySelectorAll('.tw-modal').forEach(function (m) { m.remove(); }); }
  async function openQuick(role) {
    await loadOptions();
    if (!T.options) { setMsg('预设读取失败，请用「精细配置」手工创建', 'err'); return; }
    T.qk = { role: role || 'presales', name: '', convId: '', touched: false, msg: '' };
    applyQuickDefaults();
    renderQuick();
  }
  function applyQuickDefaults() {
    const q = T.qk;
    const p = presetOf(q.role);
    q.name = p ? uniqueNameLocal(p.defaultName) : '数字分身';
    q.touched = false;
  }
  function renderQuick() {
    closeModals();
    const q = T.qk;
    const p = presetOf(q.role);
    const groups = groupCandidates();
    const html = '<div class="tw-modal" id="twQuickModal"><div class="tw-modal-in">' +
      '<h4>快速创建分身</h4>' +
      '<p class="tw-line tw-hint">选角色模板即可：名称、简介、行为口径、运行配置与可挂载目录都按本机数据预填，创建后直接发布 v1.0。仅内部群 · 仅 @ 触发 · 草稿放行。</p>' +
      '<div class="tw-tpls">' + ((T.options.presets) || []).map(function (x) {
        return '<button type="button" class="tw-tpl' + (x.role === q.role ? ' on' : '') + '" data-tw="qk-role" data-role="' + esc(x.role) + '">' +
          '<b>' + esc(x.label) + '</b>' +
          '<p>' + esc(x.intro) + '</p>' +
          '<span class="tw-tpl-k">' + tplCounts(x).map(function (b) { return '<span>' + esc(b) + '</span>'; }).join('') + '</span>' +
          '</button>';
      }).join('') + '</div>' +
      '<div class="tw-form2">' +
      '<label class="tw-field"><span>名称</span><input id="twqkName" maxlength="60" value="' + esc(q.name) + '"><small>同名会自动加序号，可直接改。</small></label>' +
      '<label class="tw-field"><span>顺带入驻内部群（可选）</span><select id="twqkConv"><option value="">暂不入驻</option>' +
      groups.map(function (g) {
        return '<option value="' + esc(g.convId) + '" data-name="' + esc(g.name) + '">' + esc(g.name || g.convId) + '</option>';
      }).join('') + '</select><small>选中后按模板目录作为初始挂载。</small></label>' +
      '</div>' +
      (p ? '<p class="tw-line">将勾选：' + p.items.map(function (it) { return esc(it.name || it.ref); }).join(' · ') + '</p>' : '') +
      '<div class="tw-actions"><button class="btn primary sm" data-tw="qk-submit">创建并发布 v1.0</button>' +
      '<button class="btn sm" data-tw="qk-advanced">先看细节</button>' +
      '<button class="btn sm" data-tw="qk-cancel">取消</button>' +
      '<span class="tw-hint" id="twqkMsg">' + esc(q.msg || '') + '</span></div>' +
      '</div></div>';
    const host = document.createElement('div');
    host.innerHTML = html;
    document.body.appendChild(host.firstChild);
  }
  async function submitQuick() {
    const q = T.qk;
    if (!q) return;
    const nameEl = $('twqkName');
    const convEl = $('twqkConv');
    const name = nameEl ? nameEl.value.trim() : q.name;
    if (!name) { setQkMsg('名称必填'); return; }
    const convId = convEl ? convEl.value : '';
    const convName = convEl && convSelName(convEl);
    setQkMsg('创建并发布中…');
    try {
      const r = await api('POST', '/twins/quick', {
        role: q.role, name: name, convId: convId, convName: convName
      });
      closeModals();
      T.qk = null;
      await loadTwins();
      await loadGroups();
      await openTwin(r.twin.id);
      setMsg('已创建 ' + r.twin.name + ' 并发布 ' + ((r.version && r.version.version) || '') +
        (r.binding ? '，已入驻 ' + (convName || convId) : '') + '。');
    } catch (e) { setQkMsg('创建失败：' + errText(e)); }
  }
  function convSelName(sel) {
    return sel && sel.value ? (sel.options[sel.selectedIndex].dataset.name || '') : '';
  }
  function setQkMsg(text) {
    if (T.qk) T.qk.msg = text || '';
    const el = $('twqkMsg');
    if (el) { el.textContent = text || ''; el.className = 'tw-hint'; }
  }

  /* ---------------- 详情 ---------------- */
  async function openTwin(id) {
    T.curId = id; T.dtab = 'overview'; T.msg = '';
    const root = twinsRoot();
    root.innerHTML = '<div class="tw-empty">加载分身详情…</div>';
    try {
      const checks = await Promise.all([
        api('GET', '/twins/' + encodeURIComponent(id)),
        api('GET', '/bindings?twinId=' + encodeURIComponent(id)),
        api('GET', '/twins/' + encodeURIComponent(id) + '/qa?limit=100')
      ]);
      if (checks[0].offline) { renderTwinOffline(); return; }
      T.detail = checks[0];
      T.bindings = checks[1].bindings || [];
      T.qa = checks[2].qa || [];
      renderDetail();
    } catch (e) {
      root.innerHTML = '<div class="tw-msg err">读取分身详情失败：' + esc(errText(e)) + '</div>' +
        '<div class="tw-actions"><button class="btn sm" data-tw="back">返回编队</button></div>';
    }
  }
  function detailTabs() {
    const tabs = [
      { id: 'overview', t: '概览' }, { id: 'context', t: '上下文能力' }, { id: 'bindings', t: '群入驻' },
      { id: 'qa', t: '问答与接管' }, { id: 'versions', t: '版本' }
    ];
    return '<div class="tw-tabs">' + tabs.map(function (x) {
      return '<button type="button" class="tabbtn' + (T.dtab === x.id ? ' active' : '') + '" data-tw="dtab" data-tab="' + x.id + '">' + x.t +
        (x.id === 'qa' && T.qa.filter(q => q.state === 'draft').length ? '<span class="qcnt">' + T.qa.filter(q => q.state === 'draft').length + '</span>' : '') +
        '</button>';
    }).join('') + '</div>';
  }
  function renderDetail() {
    const d = T.detail || {};
    const t = d.twin || {};
    const cap = d.capability;
    const stats = sensStats(cap ? cap.items : []);
    let html = '<div id="twMsg" class="tw-msg ' + (T.msg && T.msg.kind === 'err' ? 'err' : 'ok') + '"' + (T.msg ? '' : ' hidden') + '>' +
      esc(T.msg ? T.msg.text : '') + '</div>' +
      '<div class="tw-head"><div class="tw-crumb"><button class="tw-back" data-tw="back">← 返回编队</button>' +
      '<h3>' + esc(t.name) + ' ' + statusTag(t.status) + '</h3>' +
      '<p class="tw-sub">' + esc(ROLE[t.role] || t.role) + ' · 当前版本 ' + esc(t.currentVersion || '未发布') +
      ' · 上下文 ' + ((cap && cap.items.length) || 0) + ' 项（' + statsLine(stats) + '）</p></div>' +
      '<div class="tw-actions">' + (!t.currentVersion ? '<button class="btn primary sm" data-tw="complete" data-id="' + esc(t.id) + '">一键补全并发布</button>' : '') +
      '<button class="btn sm" data-tw="edit" data-id="' + esc(t.id) + '">编辑配置</button>' +
      '<button class="btn sm" data-tw="publish" data-id="' + esc(t.id) + '">发布新版本</button></div></div>' +
      detailTabs() + '<div id="twdBody"></div>';
    twinsRoot().innerHTML = html;
    renderDetailBody();
  }
  function renderDetailBody() {
    const el = $('twdBody');
    if (!el) return;
    if (T.dtab === 'overview') el.innerHTML = viewOverview();
    else if (T.dtab === 'context') el.innerHTML = viewContext();
    else if (T.dtab === 'bindings') el.innerHTML = viewBindings();
    else if (T.dtab === 'qa') el.innerHTML = viewQa();
    else el.innerHTML = viewVersions();
  }
  function viewOverview() {
    const d = T.detail || {}, t = d.twin || {}, cap = d.capability;
    const active = T.bindings.filter(function (b) { return b.status === 'active'; });
    const pending = T.qa.filter(function (q) { return q.state === 'draft'; }).length;
    const unknown = T.qa.filter(function (q) { return q.state === 'unknown'; }).length;
    const stats = sensStats(cap ? cap.items : []);
    const qa24h = (d.metrics && d.metrics.qa24h) || t.qa24h || 0;
    const notice = !t.currentVersion
      ? '<div class="card pad tw-cardbox"><h4>尚未发布</h4>' +
        '<p class="tw-line">按「' + esc(ROLE[t.role] || t.role) + '」模板自动补齐空缺的能力声明 / 口径 / 运行配置，并发布 v1.0。' +
        '已经人工改过的内容不会被覆盖，发布后仍可继续调整。</p>' +
        '<div class="tw-actions"><button class="btn primary sm" data-tw="complete" data-id="' + esc(t.id) + '">一键补全并发布</button>' +
        '<button class="btn sm" data-tw="edit" data-id="' + esc(t.id) + '">先看细节</button></div></div>'
      : '';
    return notice + '<div class="tw-kpis">' +
      '<div class="tw-kpi"><b>' + active.length + '</b><span>在驻群</span></div>' +
      '<div class="tw-kpi"><b>' + qa24h + '</b><span>今日问答</span></div>' +
      '<div class="tw-kpi"><b>' + pending + '</b><span>待放行</span></div>' +
      '<div class="tw-kpi"><b>' + unknown + '</b><span>需人工</span></div>' +
      '<div class="tw-kpi"><b>' + (d.versions || []).length + '</b><span>已发布版本</span></div>' +
      '</div>' +
      '<div class="tw-grid2">' +
      '<div class="card pad tw-cardbox"><h4>上下文能力</h4>' +
      (cap
        ? '<p class="tw-line">分级上限 ' + esc(cap.gradeCap) + ' · L3 ' + (cap.allowL3 ? '已由 owner 开启' : '未开启') + '</p>' +
          '<p class="tw-line">' + (cap.items.length) + ' 项：' + statsLine(stats) + '</p>' +
          '<p class="tw-line mono">hash ' + esc(cap.hash) + '</p>'
        : '<p class="tw-line tw-warn">尚未声明上下文能力，无法发布。</p>') +
      '<div class="tw-actions"><button class="btn sm" data-tw="dtab" data-tab="context">查看目录</button>' +
      '<button class="btn sm" data-tw="edit" data-id="' + esc(t.id) + '">编辑</button></div></div>' +
      '<div class="card pad tw-cardbox"><h4>试问（dry-run）</h4>' +
      '<p class="tw-line">走同一套检索与 QCA 调用，不发到群；结果只用于发布前验证。</p>' +
      '<div class="tw-field"><textarea id="twDryQ" rows="3" maxlength="1000" placeholder="输入一个真实问题，例如：这套架构的落地步骤是什么？"></textarea></div>' +
      '<div class="tw-actions"><button class="btn primary sm" data-tw="dry" data-id="' + esc(t.id) + '">试问</button>' +
      '<span class="tw-hint">口径类问题（报价 / 承诺 / POC / 合同）会直接拦截</span></div>' +
      '<div id="twDryOut" class="tw-dry-out"></div></div>' +
      '</div>';
  }
  function viewContext() {
    const cap = (T.detail || {}).capability;
    const t = (T.detail || {}).twin || {};
    if (!cap) return '<div class="tw-empty">尚未声明上下文能力。<button class="btn sm" data-tw="edit" data-id="' + esc(t.id) + '">去声明</button></div>';
    return '<div class="card pad tw-cardbox"><div class="tw-row-h"><h4>可挂载目录</h4>' +
      '<span class="tw-hint">能力声明 ⊇ 部署授权 ⊇ 运行时上下文：这里只声明目录，入驻时再按群选择子集。</span></div>' +
      '<table class="tw-table"><thead><tr><th>类型</th><th>目录</th><th>分级</th><th>范围</th></tr></thead><tbody>' +
      cap.items.map(function (it) {
        return '<tr><td>' + esc(KIND[it.kind] || it.kind) + '</td><td><b>' + esc(it.name || it.ref) + '</b>' +
          '<div class="mono tw-dim">' + esc(it.ref) + '</div></td>' +
          '<td>' + tag(SENS[it.sensitivity] || it.sensitivity, it.sensitivity === 'L3' ? 'purple' : it.sensitivity === 'L2' ? 'amber' : 'green') + '</td>' +
          '<td class="mono tw-dim">' + esc(Object.keys(it.scope || {}).length ? JSON.stringify(it.scope) : '—') + '</td></tr>';
      }).join('') + '</tbody></table>' +
      '<p class="tw-line">分级上限 <b>' + esc(cap.gradeCap) + '</b> · L3 ' + (cap.allowL3 ? 'owner 已开启（仍禁止进入客户群）' : '未开启') + '</p></div>';
  }
  function viewBindings() {
    const t = (T.detail || {}).twin || {};
    let html = '<div class="card pad tw-cardbox"><div class="tw-row-h"><h4>群入驻</h4>' +
      '<span class="tw-hint">P0 仅内部群 · 仅 @ 触发 · 草稿放行；一个群一个主分身。</span></div>';
    if (!T.bindings.length) {
      html += '<div class="tw-empty sm">还没有入驻任何群。发布版本后可在下方选择内部群入驻。</div>';
    } else {
      html += '<table class="tw-table"><thead><tr><th>群</th><th>版本</th><th>模式</th><th>触发</th><th>挂载</th><th>状态</th><th></th></tr></thead><tbody>' +
        T.bindings.map(function (b) {
          const m = b.mount;
          return '<tr class="' + (b.status === 'active' ? '' : 'tw-off') + '"><td><b>' + esc(b.convName || b.convId) + '</b>' +
            '<div class="mono tw-dim">' + esc(b.convId) + '</div></td>' +
            '<td>' + esc(b.version) + '</td><td>' + esc(b.mode === 'draft' ? '草稿放行' : b.mode) + '</td>' +
            '<td>' + esc(b.trigger === 'at' ? '仅 @' : b.trigger) + '</td>' +
            '<td>' + (m ? (m.itemCount + ' 项 · ' + statsLine(m.sensStats || {})) : '—') + '</td>' +
            '<td>' + (b.status === 'active' ? tag('生效中', 'green') : b.status === 'paused' ? tag('已暂停', 'amber') : tag('已退群', '')) + '</td>' +
            '<td class="tw-td-a">' + (b.status === 'active'
              ? '<button class="btn xs" data-tw="b-health" data-id="' + esc(b.id) + '">健康</button>' +
                '<button class="btn xs" data-tw="b-pause" data-id="' + esc(b.id) + '">暂停</button>' +
                '<button class="btn xs" data-tw="b-mount" data-id="' + esc(b.id) + '">调整挂载</button>' +
                '<button class="btn xs danger" data-tw="b-leave" data-id="' + esc(b.id) + '">退群</button>'
              : b.status === 'paused'
                ? '<button class="btn xs" data-tw="b-health" data-id="' + esc(b.id) + '">健康</button>' +
                  '<button class="btn xs" data-tw="b-resume" data-id="' + esc(b.id) + '">恢复</button>' +
                  '<button class="btn xs danger" data-tw="b-leave" data-id="' + esc(b.id) + '">退群</button>'
                : '') + '</td></tr>';
        }).join('') + '</tbody></table>';
    }
    html += '</div>' + bindingForm('#twdBindMsg');
    return html;
  }
  function viewQa() {
    const rows = T.qa;
    const counts = {};
    rows.forEach(function (q) { counts[q.state] = (counts[q.state] || 0) + 1; });
    let html = '<div class="card pad tw-cardbox"><div class="tw-row-h"><h4>问答与接管</h4>' +
      '<span class="tw-hint">正文只在本地桥内存流转；重启桥后待放行草稿需重新生成。</span></div>' +
      '<div class="tw-filters">' + ['draft', 'handoff', 'unknown', 'intercepted', 'sent'].map(function (s) {
        return '<span class="tw-fchip">' + qaTag(s) + ' <b>' + (counts[s] || 0) + '</b></span>';
      }).join('') + '</div>';
    if (!rows.length) {
      html += '<div class="tw-empty sm">还没有问答记录。群内 @ 分身并收到消息后，这里出现草稿与需人工队列。</div>';
    } else {
      html += '<div class="tw-qalist">' + rows.slice(0, 50).map(function (q) {
        const b = T.bindings.filter(function (x) { return x.id === q.bindingId; })[0];
        return '<div class="tw-qa" data-qa="' + esc(q.id) + '">' +
          '<div class="tw-qa-h">' + qaTag(q.state) +
          '<span class="tw-dim">' + esc(b ? (b.convName || b.convId) : '试问') + '</span>' +
          '<span class="tw-dim">' + fmtRel(q.createdAt) + '</span>' +
          (q.handoffReason ? '<span class="tw-dim">原因：' + esc(q.handoffReason) + '</span>' : '') +
          '<span class="tw-dim mono">' + q.latencyMs + 'ms · ' + q.tokens + ' tok</span></div>' +
          (q.citations && q.citations.length
            ? '<div class="tw-cites">' + q.citations.map(function (c) { return '<span class="tag">' + esc(c.title || c.ref) + '</span>'; }).join('') + '</div>'
            : '') +
          (q.state === 'draft'
            ? (q.draft && q.draft.text
              ? '<textarea class="tw-draft" rows="4" data-draft-for="' + esc(q.id) + '">' + esc(q.draft.text) + '</textarea>'
              : '<div class="tw-warn tw-line">草稿正文未在内存中（本地桥可能已重启），请让分身重新生成后再放行。</div>') +
              '<div class="tw-actions"><button class="btn primary sm" data-tw="qa-send" data-id="' + esc(q.id) + '">放行并发送</button>' +
              '<button class="btn sm" data-tw="qa-take" data-id="' + esc(q.id) + '">接管</button>' +
              '<button class="btn sm" data-tw="qa-ignore" data-id="' + esc(q.id) + '">忽略</button></div>'
            : q.state === 'handoff'
              ? '<div class="tw-actions"><button class="btn sm" data-tw="qa-release" data-id="' + esc(q.id) + '">交还机器人</button></div>'
              : '') +
          '</div>';
      }).join('') + '</div>';
    }
    html += '</div>';
    return html;
  }
  function viewVersions() {
    const t = (T.detail || {}).twin || {};
    const versions = (T.detail || {}).versions || [];
    if (!versions.length) return '<div class="tw-empty"><b>尚未发布版本</b>' +
      '<p>可按角色模板一键补全空缺项并发布 v1.0，也可以先编辑配置再发布。</p>' +
      '<div class="tw-actions" style="justify-content:center">' +
      '<button class="btn primary sm" data-tw="complete" data-id="' + esc(t.id) + '">一键补全并发布</button>' +
      '<button class="btn sm" data-tw="edit" data-id="' + esc(t.id) + '">编辑配置</button></div></div>';
    return '<div class="card pad tw-cardbox"><div class="tw-row-h"><h4>版本</h4>' +
      '<span class="tw-hint">版本发布后不可变；回滚只切换当前指针，历史会话按版本钉住。</span></div>' +
      '<table class="tw-table"><thead><tr><th>版本</th><th>模型</th><th>发布时间</th><th>hash</th><th></th></tr></thead><tbody>' +
      versions.map(function (v) {
        const cur = v.version === t.currentVersion;
        return '<tr><td><b>' + esc(v.version) + '</b> ' + (cur ? tag('当前', 'green') : '') + '</td>' +
          '<td>' + esc(v.model || '—') + '</td><td>' + fmtTs(v.publishedAt) + '</td>' +
          '<td class="mono tw-dim">' + esc(v.hash) + '</td>' +
          '<td class="tw-td-a">' + (cur ? '' : '<button class="btn xs" data-tw="rollback" data-version="' + esc(v.version) + '">回滚到此版本</button>') + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }

  /* ---------------- 入驻表单（详情 / 向导第 5 步共用） ---------------- */
  function capItemsOf() {
    const cap = (T.detail || {}).capability || (T.wiz && T.wiz.cap);
    return (cap && cap.items) || [];
  }
  function recommendedRefs(role, items) {
    const recs = presetItems(role);
    const have = {};
    (items || []).forEach(function (it) { have[itemKey(it)] = true; });
    const refs = recs.filter(function (it) { return have[itemKey(it)]; }).map(function (it) { return it.ref; });
    if (refs.length) return refs;
    return (items || []).filter(function (it) { return it.sensitivity === 'L1'; }).map(function (it) { return it.ref; });
  }
  function bindingForm(msgId) {
    const t = (T.detail || {}).twin || {};
    const versions = (T.detail || {}).versions || [];
    if (!versions.length) return '<div class="card pad tw-cardbox"><h4>入驻群</h4><p class="tw-line tw-warn">请先发布版本，再选择内部群入驻。</p></div>';
    const items = capItemsOf();
    const groups = T.groups || [];
    const recRefs = recommendedRefs(t.role, items);
    return '<div class="card pad tw-cardbox" id="twBindForm"><div class="tw-row-h"><h4>入驻内部群</h4>' +
      '<span class="tw-hint">默认不预勾选：只挂这个群确实需要的目录；也可一键套用模板推荐。</span></div>' +
      '<div class="tw-form2">' +
      '<label class="tw-field"><span>群</span><select id="twBindConv">' +
      '<option value="">选择群…</option>' +
      groups.map(function (g) {
        const cust = g.customer || (g.tags || []).indexOf('customer') >= 0;
        const used = g.binding && g.binding.status === 'active' && g.binding.twinId !== t.id;
        return '<option value="' + esc(g.convId) + '" data-name="' + esc(g.name) + '"' + ((used || cust) ? ' disabled' : '') + '>' +
          esc(g.name || g.convId) + (cust ? '（客户群，P0 不支持）' : used ? '（已绑定其他分身）' : '') + '</option>';
      }).join('') +
      '</select><small>目录来自钉钉群台账；目录为空时可直接填群会话 ID。</small></label>' +
      '<label class="tw-field"><span>群会话 ID（可手填）</span><input id="twBindConvId" placeholder="openConversationId" maxlength="120"></label>' +
      '<label class="tw-field"><span>版本</span><select id="twBindVersion">' +
      versions.map(function (v) { return '<option value="' + esc(v.version) + '"' + (v.version === t.currentVersion ? ' selected' : '') + '>' + esc(v.version) + '</option>'; }).join('') +
      '</select></label>' +
      '<label class="tw-field"><span>触发</span><select id="twBindTrigger"><option value="at" selected>仅 @ 机器人</option><option value="keyword">关键词</option><option value="all">全部消息（不推荐）</option></select></label>' +
      '<label class="tw-field"><span>授权模式</span><select id="twBindMode"><option value="draft" selected>草稿 + 人工放行</option></select></label>' +
      '<label class="tw-field"><span>速率上限（次/分钟）</span><input id="twBindRate" type="number" min="1" max="60" value="6"></label>' +
      '</div>' +
      '<div class="tw-mounts"><div class="tw-mount-h">挂载子集' +
      '<span class="tw-chips"><button type="button" class="tw-chip" data-tw="bind-fill" data-kind="rec">推荐 ' + recRefs.length + ' 项</button>' +
      '<button type="button" class="tw-chip" data-tw="bind-fill" data-kind="l1">仅 L1</button>' +
      '<button type="button" class="tw-chip" data-tw="bind-fill" data-kind="clear">清空</button></span>' +
      '<span class="tw-hint" id="twBindStats"></span></div>' +
      items.map(function (it) {
        return '<label class="tw-mount"><input type="checkbox" name="tw-mount" value="' + esc(it.id) + '" data-sens="' + esc(it.sensitivity) + '" data-char="' + (Number(it.charCount) || 0) + '" data-ref="' + esc(it.ref) + '">' +
          '<span>' + esc(it.name || it.ref) + ' ' + tag(SENS[it.sensitivity] || it.sensitivity, it.sensitivity === 'L3' ? 'purple' : it.sensitivity === 'L2' ? 'amber' : 'green') + '</span></label>';
      }).join('') +
      '</div>' +
      '<div class="tw-actions"><button class="btn primary sm" data-tw="bind-submit">确认入驻</button>' +
      '<span class="tw-hint" id="' + esc(msgId || 'twBindMsg') + '"></span></div></div>';
  }
  function readMounts(scope) {
    const out = [];
    (scope || document).querySelectorAll('input[name="tw-mount"]:checked').forEach(function (x) { out.push({ itemId: x.value }); });
    return out;
  }
  function refreshMountStats(scope, statId) {
    const el = $(statId || 'twBindStats');
    if (!el) return;
    const sel = [];
    let chars = 0;
    (scope || document).querySelectorAll('input[name="tw-mount"]:checked').forEach(function (x) {
      sel.push(x.dataset.sens);
      chars += Number(x.dataset.char) || 0;
    });
    const st = sensStats(sel.map(function (s) { return { sensitivity: s }; }));
    el.textContent = '已选 ' + sel.length + ' 项 · ' + statsLine(st) + (chars ? ' · 约 ' + chars + ' 字' : '');
  }
  function fillMounts(kind) {
    const form = $('twBindForm');
    if (!form) return;
    const t = (T.detail || {}).twin || {};
    const recRefs = new Set(recommendedRefs(t.role, capItemsOf()));
    form.querySelectorAll('input[name="tw-mount"]').forEach(function (x) {
      if (kind === 'rec') x.checked = recRefs.has(x.dataset.ref);
      else if (kind === 'l1') x.checked = x.dataset.sens === 'L1';
      else x.checked = false;
    });
    refreshMountStats(form, 'twBindStats');
  }
  async function submitBinding() {
    const t = (T.detail || {}).twin || {};
    const convSel = $('twBindConv');
    const convId = ($('twBindConvId').value || (convSel && convSel.value) || '').trim();
    const convName = convSel && convSel.value ? (convSel.options[convSel.selectedIndex].dataset.name || '') : '';
    const version = $('twBindVersion').value;
    const trigger = $('twBindTrigger').value;
    if (!convId) { setMsg('请选择或填写群会话 ID', 'err'); return; }
    const items = readMounts($('twBindForm'));
    if (!items.length) { setMsg('至少挂载一项上下文（最小集）', 'err'); return; }
    setMsg('入驻中…');
    try {
      await api('POST', '/bindings', {
        twinId: t.id, version: version, convId: convId, convName: convName,
        groupType: 'internal', mode: 'draft', trigger: trigger,
        rateLimit: Number($('twBindRate').value) || 6, items: items
      });
      T.wiz = null;
      await openTwin(t.id);
      T.dtab = 'bindings';
      renderDetail();
      setMsg('已入驻 ' + (convName || convId));
      await loadGroups();
    } catch (e) {
      setMsg('入驻失败：' + errText(e), 'err');
    }
  }

  /* ---------------- 问答动作 ---------------- */
  async function qaAction(action, id) {
    const q = T.qa.filter(function (x) { return x.id === id; })[0];
    if (!q) return;
    let note = '';
    try {
      if (action === 'send') {
        const ta = document.querySelector('[data-draft-for="' + id + '"]');
        const body = ta ? ta.value.trim() : '';
        if (!body) { setMsg('草稿正文为空，无法发送', 'err'); return; }
        await api('POST', '/qa/' + encodeURIComponent(id) + '/send', { text: body });
        note = '已按本人身份 + AI 角标发送。';
      } else if (action === 'take') {
        const reason = window.prompt('接管原因（必填，≤40 字）', '知识缺失');
        if (!reason) return;
        await api('POST', '/qa/' + encodeURIComponent(id) + '/takeover', { reason: reason.slice(0, 40) });
        note = '已接管：该线程机器人静默，可用本人身份继续。';
      } else if (action === 'ignore') {
        await api('POST', '/qa/' + encodeURIComponent(id) + '/ignore', {});
        note = '已忽略该草稿。';
      } else if (action === 'release') {
        await api('POST', '/qa/' + encodeURIComponent(id) + '/release', {});
        note = '已交还机器人。';
      }
      await openTwin(T.curId);
      T.dtab = 'qa';
      renderDetail();
      setMsg(note);
    } catch (e) {
      setMsg('操作失败：' + errText(e), 'err');
    }
  }

  /* ---------------- 绑定动作 ---------------- */
  async function bindingAction(action, id) {
    const b = T.bindings.filter(function (x) { return x.id === id; })[0];
    let note = '';
    try {
      if (action === 'pause') {
        await api('PATCH', '/bindings/' + encodeURIComponent(id), { status: 'paused' });
        note = '已暂停：群内不再响应，会话与审计保留。';
      } else if (action === 'resume') {
        await api('PATCH', '/bindings/' + encodeURIComponent(id), { status: 'active' });
        note = '已恢复。';
      } else if (action === 'leave') {
        if (!window.confirm('退群会撤销全部挂载并使机器人停止响应，确认？')) return;
        await api('DELETE', '/bindings/' + encodeURIComponent(id));
        note = '已退群；挂载已撤销，审计保留。';
      } else if (action === 'mount') {
        openMountEditor(b);
        return;
      }
      await openTwin(T.curId);
      T.dtab = 'bindings';
      renderDetail();
      setMsg(note);
      await loadGroups();
    } catch (e) {
      setMsg('操作失败：' + errText(e), 'err');
    }
  }
  async function openMountEditor(b) {
    const cap = (T.detail || {}).capability;
    if (!cap) { setMsg('缺少能力声明，无法调整挂载', 'err'); return; }
    let current = [];
    try {
      const r = await api('GET', '/bindings/' + encodeURIComponent(b.id) + '/mount');
      current = (r.mounts || []).filter(function (m) { return !m.revokedAt; }).map(function (m) { return m.itemId; });
    } catch (e) { /* 读取失败按空集展示，保存仍走全量校验 */ }
    const html = '<div class="tw-modal" id="twMountModal"><div class="tw-modal-in">' +
      '<h4>调整挂载 · ' + esc(b.convName || b.convId) + '</h4>' +
      '<p class="tw-line tw-hint">保存后下一次取数立即按新挂载执行；已勾选为当前生效项。</p>' +
      '<div class="tw-mounts">' + cap.items.map(function (it) {
        return '<label class="tw-mount"><input type="checkbox" name="tw-mount" value="' + esc(it.id) + '" data-sens="' + esc(it.sensitivity) + '" data-char="' + (Number(it.charCount) || 0) + '"' +
          (current.indexOf(it.id) >= 0 ? ' checked' : '') + '>' +
          '<span>' + esc(it.name || it.ref) + ' ' + tag(SENS[it.sensitivity] || it.sensitivity, it.sensitivity === 'L3' ? 'purple' : it.sensitivity === 'L2' ? 'amber' : 'green') + '</span></label>';
      }).join('') + '</div>' +
      '<div class="tw-actions"><button class="btn primary sm" data-tw="mount-save" data-id="' + esc(b.id) + '">保存挂载</button>' +
      '<button class="btn sm" data-tw="mount-cancel">取消</button><span class="tw-hint" id="twMountStats"></span></div>' +
      '</div></div>';
    const host = document.createElement('div');
    host.innerHTML = html;
    document.body.appendChild(host.firstChild);
    refreshMountStats($('twMountModal'), 'twMountStats');
  }
  async function bindingHealth(id) {
    try {
      const r = await api('GET', '/bindings/' + encodeURIComponent(id) + '/health');
      setMsg('健康：' + (r.status === 'active' ? '生效中' : r.status === 'paused' ? '已暂停' : r.status) +
        ' · 连续失败 ' + (r.failStreak || 0) + ' 次 · 挂载 ' + (r.mounts || 0) + ' 项' +
        (r.session && r.session.hasSession ? ' · 会话在线' : ' · 无会话') +
        (r.lastQaAt ? ' · 最近问答 ' + fmtRel(r.lastQaAt) : ''));
    } catch (e) { setMsg('健康读取失败：' + errText(e), 'err'); }
  }
  async function saveMounts(id) {
    const items = readMounts($('twMountModal'));
    if (!items.length) { setMsg('至少保留一项挂载；如需全部撤销请退群', 'err'); return; }
    try {
      await api('PUT', '/bindings/' + encodeURIComponent(id) + '/mount', { items: items });
      document.querySelectorAll('.tw-modal').forEach(function (m) { m.remove(); });
      await openTwin(T.curId);
      T.dtab = 'bindings';
      renderDetail();
      setMsg('挂载已更新，下一次取数即生效。');
    } catch (e) {
      setMsg('调整挂载失败：' + errText(e), 'err');
    }
  }

  /* ---------------- 试问 ---------------- */
  function dryHtml(r) {
    const cls = r.state === 'dryrun' ? 'ok' : r.state === 'intercepted' ? 'warn' : 'err';
    return '<div class="tw-dry ' + cls + '">' +
      '<div class="tw-row-h">' + qaTag(r.state) + (r.mock ? '<span class="tw-dim">本地模拟（未配置 QCA）</span>' : '') +
      '<span class="tw-dim">' + (r.latencyMs || 0) + 'ms</span></div>' +
      (r.answer ? '<div class="tw-answer">' + esc(r.answer) + '</div>' : '') +
      (r.reason ? '<p class="tw-line tw-warn">原因：' + esc(r.reason) + (r.handoffReason ? ' · 转人工：' + esc(r.handoffReason) : '') + '</p>' : '') +
      (r.citations && r.citations.length ? '<div class="tw-cites">' + r.citations.map(function (c) { return '<span class="tag">' + esc(c.title || c.ref) + '</span>'; }).join('') + '</div>' : '') +
      '</div>';
  }
  async function dryRun(twinId) {
    const q = ($('twDryQ') || {}).value ? $('twDryQ').value.trim() : '';
    if (!q) { setMsg('请输入试问内容', 'err'); return; }
    const out = $('twDryOut');
    out.innerHTML = '<div class="tw-dim">检索并调用 QCA…</div>';
    try {
      const r = await api('POST', '/twins/' + encodeURIComponent(twinId) + '/test', { question: q });
      out.innerHTML = dryHtml(r);
    } catch (e) {
      /* 口径拦截按业务结果返回（ok:false + state），仍需把原因展示给 owner */
      if (e && e.payload && e.payload.state) { out.innerHTML = dryHtml(e.payload); return; }
      out.innerHTML = '<div class="tw-dry err">试问失败：' + esc(errText(e)) + '</div>';
    }
  }

  /* ---------------- 五步向导 ---------------- */
  function newWizard(role) {
    const r = role || 'presales';
    const W = {
      step: 1, id: '', version: '', presetName: '', presetIntro: '', isNew: true,
      base: { name: '', role: r, intro: '', ownerUid: '', oncallUid: '' },
      cap: { gradeCap: 'L2', allowL3: false, items: [] },
      behavior: behaviorOfPreset(null),
      runtime: runtimeDefaults()
    };
    applyPreset(W, r);
    return W;
  }
  function applyPreset(W, role) {
    const p = presetOf(role);
    if (!p) return;
    if (!W.base.name || W.base.name === W.presetName) W.base.name = uniqueNameLocal(p.defaultName);
    if (!W.base.intro || W.base.intro === W.presetIntro) W.base.intro = p.intro;
    W.presetName = W.base.name;
    W.presetIntro = p.intro;
    W.cap.items = presetItems(role);
    const top = topGrade(W.cap.items);
    W.cap.gradeCap = top === 'L3' ? 'L2' : top;
    W.cap.allowL3 = false;
    W.behavior = behaviorOfPreset(p);
    W.runtime = runtimeDefaults();
  }
  function realItems(W) {
    return ((W && W.cap && W.cap.items) || []).filter(function (it) { return it.ref; });
  }
  function wizFromDetail() {
    const d = T.detail || {}, t = d.twin || {}, cap = d.capability;
    const w = newWizard(t.role || 'presales');
    w.base = { name: t.name || '', role: t.role || 'presales', intro: t.intro || '', ownerUid: t.ownerUid || '', oncallUid: t.oncallUid || '' };
    w.id = t.id;
    w.isNew = false;
    w.presetName = w.base.name;
    w.presetIntro = w.base.intro;
    if (cap) w.cap = { gradeCap: cap.gradeCap, allowL3: !!cap.allowL3, items: cap.items.map(function (it) { return { kind: it.kind, ref: it.ref, name: it.name, sensitivity: it.sensitivity, scope: it.scope || {}, charCount: it.charCount || 0 }; }) };
    const dr = t.draft || {};
    if (dr.behavior) w.behavior = Object.assign(w.behavior, dr.behavior);
    if (dr.runtime) w.runtime = Object.assign(w.runtime, dr.runtime);
    return w;
  }
  function openWizard(w) {
    T.msg = '';
    T.curId = '';
    function go() { T.wiz = w || newWizard(); renderWizard(); switchTo('twins'); }
    if (T.options) { go(); return; }
    twinsRoot().innerHTML = '<div class="tw-empty">加载角色模板…</div>';
    loadOptions().then(go);
  }
  function renderWizard() {
    const W = T.wiz;
    const steps = ['基本信息', '上下文能力', '行为口径', '运行配置', '入驻与发布'];
    let html = '<div class="tw-head"><div><h3>' + (W.id && !W.isNew ? '编辑分身' : '新建分身') + '</h3>' +
      '<p class="tw-sub">' + steps.map(function (s, i) {
        return '<span class="tw-step' + (W.step === i + 1 ? ' on' : W.step > i + 1 ? ' done' : '') + '">' + (i + 1) + ' ' + s + '</span>';
      }).join('') + '</p></div>' +
      '<div class="tw-actions"><button class="btn sm" data-tw="wiz-cancel">退出</button></div></div>' +
      '<div id="twMsg" class="tw-msg ' + (T.msg && T.msg.kind === 'err' ? 'err' : 'ok') + '"' + (T.msg ? '' : ' hidden') + '>' + esc(T.msg ? T.msg.text : '') + '</div>' +
      '<div class="card pad tw-cardbox">';
    if (W.step === 1) html += wizStep1(W);
    else if (W.step === 2) html += wizStep2(W);
    else if (W.step === 3) html += wizStep3(W);
    else if (W.step === 4) html += wizStep4(W);
    else html += wizStep5(W);
    html += '</div>';
    twinsRoot().innerHTML = html;
    refreshMountStats($('twBindForm'), 'twBindStats');
  }
  function wizStep1(W) {
    return '<h4>1 · 基本信息</h4>' +
      '<div class="tw-form2">' +
      '<label class="tw-field"><span>名称 *</span><input id="wzName" maxlength="60" value="' + esc(W.base.name) + '" placeholder="群内展示名，需与机器人昵称一致"></label>' +
      '<label class="tw-field"><span>角色 *</span><select id="wzRole">' +
      Object.keys(ROLE).map(function (k) { return '<option value="' + k + '"' + (W.base.role === k ? ' selected' : '') + '>' + ROLE[k] + '</option>'; }).join('') + '</select></label>' +
      '<label class="tw-field"><span>负责人（empId）</span><input id="wzOwner" value="' + esc(W.base.ownerUid) + '" placeholder="缺省为当前登录人"></label>' +
      '<label class="tw-field"><span>值班人（empId）</span><input id="wzOncall" value="' + esc(W.base.oncallUid) + '"></label>' +
      '</div>' +
      '<label class="tw-field"><span>对外简介</span><textarea id="wzIntro" rows="2" maxlength="500">' + esc(W.base.intro) + '</textarea></label>' +
      wizFooter(W);
  }
  function wizStep2(W) {
    const recs = presetItems(W.base.role);
    const p = presetOf(W.base.role);
    const recKeys = {};
    recs.forEach(function (it) { recKeys[itemKey(it)] = true; });
    const picked = {};
    realItems(W).forEach(function (it) { picked[itemKey(it)] = true; });
    const nonePicked = !W.id && !Object.keys(picked).length;
    const manual = (W.cap.items || []).filter(function (it) { return !recKeys[itemKey(it)]; });
    const items = manual.map(function (it, i) {
      return '<div class="tw-item" data-key="' + esc(itemKey(it)) + '">' +
        '<select class="tw-it-kind">' + Object.keys(KIND).map(function (k) { return '<option value="' + k + '"' + (it.kind === k ? ' selected' : '') + '>' + KIND[k] + '</option>'; }).join('') + '</select>' +
        '<input class="tw-it-ref" placeholder="目录引用：kb:空间/目录 · case:案例ID · 工具名" value="' + esc(it.ref) + '">' +
        '<input class="tw-it-name" placeholder="展示名（可选）" value="' + esc(it.name || '') + '">' +
        '<select class="tw-it-sens">' + Object.keys(SENS).map(function (k) { return '<option value="' + k + '"' + (it.sensitivity === k ? ' selected' : '') + '>' + SENS[k] + '</option>'; }).join('') + '</select>' +
        '<button type="button" class="btn xs danger" data-tw="wiz-del" data-key="' + esc(itemKey(it)) + '">删除</button>' +
        '</div>';
    }).join('');
    const entries = p && p.stats ? Number(p.stats.entries) || 0 : 0;
    return '<h4>2 · 上下文能力 <span class="ti" tabindex="0" aria-label="能力说明" data-tip="只声明可挂载目录，不复制数据。入驻时再从声明里选子集。&#10;L3 私有目录需 owner 显式开启；客户群永远禁止 L3。"></span></h4>' +
      '<p class="tw-line tw-hint">已按「' + esc(p ? p.label : '默认') + '」模板勾选本机目录' +
      (entries ? '（本机约 ' + entries + ' 条）' : '') + '；取消勾选即不声明。分级上限随勾选项自动计算。</p>' +
      '<div class="tw-mounts"><div class="tw-mount-h">推荐目录' +
      '<span class="tw-chips"><button type="button" class="tw-chip" data-tw="wiz-rec-all">全选推荐</button>' +
      '<button type="button" class="tw-chip" data-tw="wiz-rec-none">清空</button></span>' +
      '<span class="tw-hint" id="wzRecStats"></span></div>' +
      (recs.length ? recs.map(function (it) {
        const k = itemKey(it);
        return '<label class="tw-mount"><input type="checkbox" name="tw-rec" value="' + esc(k) + '" data-sens="' + esc(it.sensitivity) + '"' +
          (picked[k] || nonePicked ? ' checked' : '') + '>' +
          '<span>' + esc(it.name || it.ref) + ' ' + tag(SENS[it.sensitivity] || it.sensitivity, it.sensitivity === 'L3' ? 'purple' : it.sensitivity === 'L2' ? 'amber' : 'green') + '</span></label>';
      }).join('') : '<span class="tw-hint">角色模板不可用，请手工添加目录项。</span>') +
      '</div>' +
      '<details class="tw-adv"' + (manual.length ? ' open' : '') + '><summary>高级：手工补充目录项（' + manual.length + '）</summary>' +
      '<div class="tw-items" id="wzItems">' + items + '</div>' +
      '<div class="tw-actions"><button type="button" class="btn sm" data-tw="wiz-add">+ 添加目录</button>' +
      '<span class="tw-hint">工具只允许只读白名单：' + Object.keys(TOOLS).join(' · ') + '</span></div></details>' +
      '<div class="tw-form2">' +
      '<label class="tw-field"><span>分级上限（自动）</span><input value="' + esc(W.cap.gradeCap) + '" disabled></label>' +
      '<label class="tw-field tw-check"><input type="checkbox" id="wzAllowL3"' + (W.cap.allowL3 ? ' checked' : '') + '><span>允许挂载 L3 私有目录（仅内部群；需 owner 确认）</span></label>' +
      '</div>' +
      wizFooter(W);
  }
  function wizStep3(W) {
    const pr = W.behavior.prohibited || [];
    return '<h4>3 · 行为口径</h4>' +
      '<div class="tw-form2">' +
      '<label class="tw-field"><span>语气</span><input id="wzTone" maxlength="60" value="' + esc(W.behavior.tone || '') + '"></label>' +
      '<label class="tw-field"><span>语言</span><select id="wzLang"><option value="zh"' + (W.behavior.language !== 'en' ? ' selected' : '') + '>中文</option><option value="en"' + (W.behavior.language === 'en' ? ' selected' : '') + '>英文</option></select></label>' +
      '<label class="tw-field"><span>回答长度上限（字）</span><input id="wzMaxChars" type="number" min="50" max="1200" value="' + Number(W.behavior.maxChars || 600) + '"></label>' +
      '</div>' +
      '<div class="tw-field"><span>禁止事项（固定开启口径红线）</span>' +
      '<div class="tw-prohib">' +
      [['quote', '不报价 / 不询价'], ['commit', '不承诺交付与 SLA'], ['poc', 'POC / 合同不对客']].map(function (x) {
        return '<label class="tw-mount"><input type="checkbox" data-proh="' + x[0] + '"' + (pr.indexOf(x[0]) >= 0 ? ' checked' : '') + ' disabled><span>' + x[1] + '</span></label>';
      }).join('') + '</div></div>' +
      '<label class="tw-field"><span>升级规则 *</span><textarea id="wzEsc" rows="2" maxlength="200">' + esc(W.behavior.escalation || '') + '</textarea><small>例如：无引用或不确定时明确说不知道，并 @ 值班人。</small></label>' +
      '<div class="tw-actions"><button type="button" class="tw-chip" data-tw="wiz-reset-behavior">恢复模板口径</button>' +
      '<span class="tw-hint">模板口径来自角色，人工改过后可一键还原。</span></div>' +
      wizFooter(W);
  }
  function wizStep4(W) {
    return '<h4>4 · 运行配置</h4>' +
      '<div class="tw-form2">' +
      '<label class="tw-field"><span>模型</span><input id="wzModel" value="' + esc(W.runtime.model || 'auto') + '"><small>从 QCA 可用模型列表选；凭据只在运行节点。</small></label>' +
      '<label class="tw-field"><span>常驻节点</span><select id="wzNode">' + Object.keys(NODES).map(function (k) { return '<option value="' + k + '"' + (W.runtime.node === k ? ' selected' : '') + '>' + NODES[k] + '</option>'; }).join('') + '</select></label>' +
      '<label class="tw-field"><span>最大轮次</span><input id="wzTurns" type="number" min="1" max="20" value="' + Number(W.runtime.maxTurns || 6) + '"></label>' +
      '<label class="tw-field"><span>超时（毫秒）</span><input id="wzTimeout" type="number" min="1000" max="120000" value="' + Number(W.runtime.timeoutMs || 20000) + '"></label>' +
      '<label class="tw-field"><span>并发</span><input id="wzConc" type="number" min="1" max="10" value="' + Number(W.runtime.concurrency || 1) + '"></label>' +
      '<label class="tw-field"><span>日 token 上限 *</span><input id="wzCap" type="number" min="1" value="' + Number(W.runtime.dailyTokenCap || 50000) + '"></label>' +
      '</div>' +
      '<div class="tw-actions"><button type="button" class="tw-chip" data-tw="wiz-reset-runtime">恢复默认运行配置</button>' +
      '<span class="tw-hint">默认值对内部群小流量足够，可上线后再调。</span></div>' + wizFooter(W);
  }
  function wizStep5(W) {
    const cap = { items: realItems(W) };
    const st = sensStats(cap.items);
    let html = '<h4>5 · 入驻与发布</h4>' +
      '<div class="tw-kpis sm">' +
      '<div class="tw-kpi"><b>' + cap.items.length + '</b><span>目录项</span></div>' +
      '<div class="tw-kpi"><b>' + st.L1 + '</b><span>L1 对外</span></div>' +
      '<div class="tw-kpi"><b>' + st.L2 + '</b><span>L2 受控</span></div>' +
      '<div class="tw-kpi"><b>' + st.L3 + '</b><span>L3 私有</span></div>' +
      '</div>';
    if (!W.version) {
      html += '<p class="tw-line">发布生成不可变版本；发布后可回滚。P0 入驻仅内部群、草稿放行。</p>' +
        '<div class="tw-actions"><button class="btn primary sm" data-tw="wiz-publish">发布 v1.0</button>' +
        '<span class="tw-hint">发布前建议先在详情页试问（dry-run）。</span></div>';
    } else {
      html += '<p class="tw-line">已发布 <b>' + esc(W.version) + '</b>。可立即入驻内部群，也可稍后在详情页操作。</p>';
      if (T.detail && (T.detail.twin || {}).id === W.id) html += bindingForm('#wizBindMsg');
      html += '<div class="tw-actions"><button class="btn sm" data-tw="wiz-open" data-id="' + esc(W.id) + '">进入分身详情</button>' +
        '<span class="tw-hint">入驻后默认仅 @ 触发 + 草稿放行。</span></div>';
    }
    return html;
  }
  function wizFooter(W) {
    return '<div class="tw-actions tw-wiz-foot">' +
      '<button class="btn sm" data-tw="wiz-prev"' + (W.step <= 1 ? ' disabled' : '') + '>上一步</button>' +
      (W.step < 5
        ? '<button class="btn primary sm" data-tw="wiz-next">保存并继续</button>'
        : '') +
      '<span class="tw-hint">步骤间保存草稿；退出后可再次编辑恢复。</span></div>';
  }
  function readStep(W) {
    function val(id) { const el = $(id); return el ? el.value : ''; }
    if (W.step === 1) {
      W.base.name = val('wzName').trim();
      W.base.role = val('wzRole');
      W.base.ownerUid = val('wzOwner').trim();
      W.base.oncallUid = val('wzOncall').trim();
      W.base.intro = val('wzIntro').trim();
    } else if (W.step === 2) {
      const recs = presetItems(W.base.role);
      const byKey = {};
      recs.forEach(function (it) { byKey[itemKey(it)] = it; });
      const rows = [];
      document.querySelectorAll('input[name="tw-rec"]:checked').forEach(function (x) {
        const it = byKey[x.value];
        if (it) rows.push({ kind: it.kind, ref: it.ref, name: it.name, sensitivity: it.sensitivity, scope: {} });
      });
      document.querySelectorAll('#wzItems .tw-item').forEach(function (row) {
        const kind = row.querySelector('.tw-it-kind').value;
        const ref = row.querySelector('.tw-it-ref').value.trim();
        const name = row.querySelector('.tw-it-name').value.trim();
        const sens = row.querySelector('.tw-it-sens').value;
        rows.push({ kind: kind, ref: ref, name: name, sensitivity: sens, scope: {} });
      });
      W.cap.items = rows;
      W.cap.allowL3 = !!($('wzAllowL3') && $('wzAllowL3').checked);
      const top = topGrade(rows);
      W.cap.gradeCap = top === 'L3' && !W.cap.allowL3 ? 'L2' : top;
    } else if (W.step === 3) {
      W.behavior.tone = val('wzTone').trim();
      W.behavior.language = val('wzLang');
      W.behavior.maxChars = Number(val('wzMaxChars')) || 600;
      W.behavior.citeRequired = true;
      W.behavior.prohibited = ['quote', 'commit', 'poc'];
      W.behavior.escalation = val('wzEsc').trim();
    } else if (W.step === 4) {
      W.runtime = {
        model: val('wzModel').trim(), node: val('wzNode'),
        maxTurns: Number(val('wzTurns')) || 6, timeoutMs: Number(val('wzTimeout')) || 20000,
        concurrency: Number(val('wzConc')) || 1, dailyTokenCap: Number(val('wzCap')) || 0
      };
    }
  }
  async function wizNext() {
    const W = T.wiz;
    readStep(W);
    if (W.step === 1) {
      if (!W.base.name) { setMsg('名称必填', 'err'); return; }
      try {
        if (!W.id) {
          const tools = presetItems(W.base.role).filter(function (it) { return it.kind === 'tool'; }).map(function (it) { return it.ref; });
          const out = await api('POST', '/twins', {
            name: W.base.name, role: W.base.role, intro: W.base.intro,
            ownerUid: W.base.ownerUid, oncallUid: W.base.oncallUid,
            draft: { behavior: W.behavior, runtime: W.runtime, toolset: tools }
          });
          W.id = out.twin.id;
        } else {
          await api('PATCH', '/twins/' + encodeURIComponent(W.id), {
            name: W.base.name, role: W.base.role, intro: W.base.intro, ownerUid: W.base.ownerUid, oncallUid: W.base.oncallUid
          });
        }
      } catch (e) { setMsg('保存失败：' + errText(e), 'err'); return; }
    } else if (W.step === 2) {
      const items = W.cap.items.filter(function (it) { return it.ref; });
      if (!items.length) { setMsg('至少声明一项可挂载目录', 'err'); return; }
      try {
        W.cap.items = items;
        const out = await api('PUT', '/twins/' + encodeURIComponent(W.id) + '/context', {
          capability: { gradeCap: W.cap.gradeCap, allowL3: W.cap.allowL3, items: items }
        });
        W.cap.items = out.capability.items;
        const tools = W.cap.items.filter(function (it) { return it.kind === 'tool'; }).map(function (it) { return it.ref; });
        await api('PATCH', '/twins/' + encodeURIComponent(W.id), { draft: { toolset: tools } });
      } catch (e) { setMsg('能力声明未通过校验：' + errText(e), 'err'); return; }
    } else if (W.step === 3) {
      try {
        await api('PATCH', '/twins/' + encodeURIComponent(W.id), { draft: { behavior: W.behavior } });
      } catch (e) { setMsg('行为口径未通过校验：' + errText(e), 'err'); return; }
    } else if (W.step === 4) {
      try {
        await api('PATCH', '/twins/' + encodeURIComponent(W.id), { draft: { runtime: W.runtime } });
      } catch (e) { setMsg('运行配置未通过校验：' + errText(e), 'err'); return; }
    }
    setMsg('');
    W.step = Math.min(5, W.step + 1);
    renderWizard();
    if (W.step === 5) await loadGroups();
  }
  async function wizPublish() {
    const W = T.wiz;
    try {
      const out = await api('POST', '/twins/' + encodeURIComponent(W.id) + '/publish', {});
      W.version = out.version.version;
      try { T.detail = await api('GET', '/twins/' + encodeURIComponent(W.id)); } catch (e) { T.detail = null; }
      setMsg('已发布 ' + W.version);
      renderWizard();
    } catch (e) { setMsg('发布失败：' + errText(e), 'err'); }
  }

  /* ---------------- 群管理 ---------------- */
  async function loadGroups() {
    const root = groupsRoot();
    if (!root) return;
    try {
      const out = await api('GET', '/groups');
      if (out.offline) { root.innerHTML = offlineCard('群管理'); return; }
      T.groups = out.groups || [];
      T.ledger = (out.ledger && out.ledger.status) || '';
      renderGroups();
      refreshMountStats($('twBindForm'), 'twBindStats');
    } catch (e) {
      root.innerHTML = '<div class="tw-msg err">读取群目录失败：' + esc(errText(e)) + '</div>';
    }
  }
  function renderGroups() {
    const root = groupsRoot();
    if (!root) return;
    const bound = T.groups.filter(function (g) { return g.binding && g.binding.status === 'active'; }).length;
    const paused = T.groups.filter(function (g) { return g.binding && g.binding.status === 'paused'; }).length;
    let html = '<div class="tw-head"><div><h3>群管理</h3>' +
      '<p class="tw-sub">钉钉群台账 ' + (T.groups.length ? '· ' + T.groups.length + ' 个群' : '· 目录未接入') +
      ' · 生效中 ' + bound + ' · 已暂停 ' + paused + '</p></div>' +
      '<div class="tw-actions"><button class="btn sm" data-tw="gp-refresh">刷新</button></div></div>';
    if (T.ledger === 'unconfigured' || !T.groups.length) {
      html += '<div class="tw-empty"><b>群目录尚未接入</b>' +
        '<p>群台账来自钉钉快照（数据源页刷新后生成）。也可以先在分身详情直接填群会话 ID 入驻。</p>' +
        '<p class="tw-hint">群成员名单、踢人、群公告不在本期范围。</p></div>';
    } else {
      html += '<div class="card pad tw-cardbox"><table class="tw-table"><thead><tr>' +
        '<th>群</th><th>成员</th><th>在驻分身</th><th>模式</th><th>挂载</th><th>状态</th><th></th></tr></thead><tbody>' +
        T.groups.map(function (g) {
          const b = g.binding;
          return '<tr><td><b>' + esc(g.name || g.convId) + '</b><div class="mono tw-dim">' + esc(g.convId) + '</div></td>' +
            '<td>' + (g.memberCount || '—') + '</td>' +
            '<td>' + (b ? esc(b.twinName) + ' <span class="tw-dim">' + esc(b.version) + '</span>' : '<span class="tw-dim">—</span>') + '</td>' +
            '<td>' + (b ? esc(b.mode === 'draft' ? '草稿放行' : b.mode) : '—') + '</td>' +
            '<td>' + (b && b.mount ? (b.mount.itemCount + ' 项 · ' + statsLine(b.mount.sensStats || {})) : '—') + '</td>' +
            '<td>' + (!b ? tag('未入驻', '') : b.status === 'active' ? tag('生效中', 'green') : b.status === 'paused' ? tag('已暂停', 'amber') : tag('已退群', '')) + '</td>' +
            '<td class="tw-td-a">' + (b ? '<button class="btn xs" data-tw="open" data-id="' + esc(b.twinId) + '">查看分身</button>' : '') + '</td></tr>';
        }).join('') + '</tbody></table></div>';
    }
    root.innerHTML = html;
  }

  /* ---------------- 事件 ---------------- */
  function switchTo(panel) {
    const tabs = document.querySelector('#agTabs');
    const btn = tabs && tabs.querySelector('[data-tab="' + panel + '"]');
    if (btn) btn.click();
  }
  function bindEvents() {
    document.addEventListener('click', function (e) {
      const el = e.target.closest('[data-tw]');
      if (!el) return;
      const act = el.dataset.tw;
      const id = el.dataset.id || '';
      if (act === 'new') { openWizard(null); return; }
      if (act === 'quick') { openQuick(); return; }
      if (act === 'qk-role') {
        const q = T.qk; if (!q) return;
        const nameEl = $('twqkName');
        if (nameEl && nameEl.value.trim() !== q.name) q.touched = true;
        q.role = el.dataset.role;
        if (!q.touched) applyQuickDefaults();
        q.msg = '';
        renderQuick();
        return;
      }
      if (act === 'qk-submit') { submitQuick(); return; }
      if (act === 'qk-advanced') {
        const role = T.qk ? T.qk.role : 'presales';
        const nameEl = $('twqkName');
        const typed = nameEl ? nameEl.value.trim() : '';
        closeModals();
        T.qk = null;
        const W = newWizard(role);
        if (typed && !T.twins.some(function (t) { return t.name.toLowerCase() === typed.toLowerCase(); })) W.base.name = typed;
        openWizard(W);
        return;
      }
      if (act === 'qk-cancel') { closeModals(); T.qk = null; return; }
      if (act === 'complete') { completeTwin(id); return; }
      if (act === 'bind-fill') { fillMounts(el.dataset.kind); return; }
      if (act === 'open') { openTwin(id); return; }
      if (act === 'edit') { openEdit(id); return; }
      if (act === 'back') { T.curId = ''; T.detail = null; T.msg = ''; loadTwins(); return; }
      if (act === 'dtab') {
        T.dtab = el.dataset.tab;
        document.querySelectorAll('[data-tw="dtab"]').forEach(function (b) { b.classList.toggle('active', b.dataset.tab === T.dtab); });
        renderDetailBody();
        return;
      }
      if (act === 'dry') { dryRun(id); return; }
      if (act === 'publish') { quickPublish(id); return; }
      if (act === 'rollback') { rollback(id, el.dataset.version); return; }
      if (act === 'bind-submit') { submitBinding(); return; }
      if (act === 'b-pause') { bindingAction('pause', id); return; }
      if (act === 'b-resume') { bindingAction('resume', id); return; }
      if (act === 'b-leave') { bindingAction('leave', id); return; }
      if (act === 'b-mount') { bindingAction('mount', id); return; }
      if (act === 'b-health') { bindingHealth(id); return; }
      if (act === 'mount-save') { saveMounts(id); return; }
      if (act === 'mount-cancel') { document.querySelectorAll('.tw-modal').forEach(function (m) { m.remove(); }); return; }
      if (act === 'qa-send') { qaAction('send', id); return; }
      if (act === 'qa-take') { qaAction('take', id); return; }
      if (act === 'qa-ignore') { qaAction('ignore', id); return; }
      if (act === 'qa-release') { qaAction('release', id); return; }
      if (act === 'gp-refresh') { loadGroups(); return; }
      if (act === 'wiz-cancel') { T.wiz = null; T.msg = ''; loadTwins(); return; }
      if (act === 'wiz-prev') { T.wiz.step = Math.max(1, T.wiz.step - 1); setMsg(''); renderWizard(); return; }
      if (act === 'wiz-next') { wizNext(); return; }
      if (act === 'wiz-add') {
        const W = T.wiz; readStep(W);
        W.cap.items.push({ kind: 'kb', ref: '', name: '', sensitivity: 'L1', scope: {} });
        renderWizard();
        return;
      }
      if (act === 'wiz-del') {
        const W = T.wiz; readStep(W);
        const key = el.dataset.key || '';
        const i = W.cap.items.map(itemKey).indexOf(key);
        if (i >= 0) W.cap.items.splice(i, 1);
        renderWizard();
        return;
      }
      if (act === 'wiz-rec-all' || act === 'wiz-rec-none') {
        const on = act === 'wiz-rec-all';
        document.querySelectorAll('input[name="tw-rec"]').forEach(function (x) { x.checked = on; });
        const hint = $('wzRecStats');
        if (hint) hint.textContent = on ? '已全选推荐目录' : '已清空推荐目录';
        return;
      }
      if (act === 'wiz-reset-behavior') {
        const W = T.wiz; readStep(W);
        W.behavior = behaviorOfPreset(presetOf(W.base.role));
        renderWizard();
        setMsg('已恢复模板口径');
        return;
      }
      if (act === 'wiz-reset-runtime') {
        const W = T.wiz; readStep(W);
        W.runtime = runtimeDefaults();
        renderWizard();
        setMsg('已恢复默认运行配置');
        return;
      }
      if (act === 'wiz-publish') { wizPublish(); return; }
      if (act === 'wiz-open') { T.wiz = null; T.msg = ''; openTwin(id); return; }
    });
    document.addEventListener('change', function (e) {
      if (e.target && e.target.id === 'wzRole' && T.wiz && !T.wiz.id) {
        const W = T.wiz;
        readStep(W);
        applyPreset(W, e.target.value);
        renderWizard();
        return;
      }
      if (!e.target || e.target.name !== 'tw-mount') return;
      const modal = e.target.closest('.tw-modal');
      if (modal) refreshMountStats(modal, 'twMountStats');
      else refreshMountStats($('twBindForm'), 'twBindStats');
    });
  }
  async function openEdit(id) {
    await loadOptions();
    if (T.detail && (T.detail.twin || {}).id === id) { openWizard(wizFromDetail()); return; }
    try {
      const d = await api('GET', '/twins/' + encodeURIComponent(id));
      T.detail = d;
      openWizard(wizFromDetail());
    } catch (e) { setMsg('读取配置失败：' + errText(e), 'err'); }
  }
  async function completeTwin(id) {
    if (!window.confirm('按角色模板补全空缺项（已填写的内容不覆盖）并发布新版本，确认？')) return;
    setMsg('补全并发布中…');
    try {
      const r = await api('POST', '/twins/' + encodeURIComponent(id) + '/complete', {});
      await openTwin(id);
      T.dtab = 'versions';
      renderDetail();
      const filled = (r.filled || []).map(function (k) { return FILL_LABEL[k] || k; });
      setMsg('已补全' + (filled.length ? '：' + filled.join(' / ') : '（无需补全）') + '，发布 ' + (r.version ? r.version.version : '—'));
    } catch (e) { setMsg('补全失败：' + errText(e), 'err'); }
  }
  async function quickPublish(id) {
    try {
      await api('POST', '/twins/' + encodeURIComponent(id) + '/publish', {});
      await openTwin(id);
      T.dtab = 'versions';
      renderDetail();
      setMsg('已发布新版本。');
    } catch (e) { setMsg('发布失败：' + errText(e), 'err'); renderDetail(); }
  }
  async function rollback(id, version) {
    try {
      await api('POST', '/twins/' + encodeURIComponent(id) + '/rollback', { version: version });
      await openTwin(id);
      T.dtab = 'versions';
      renderDetail();
      setMsg('已回滚到 ' + version + '。');
    } catch (e) { setMsg('回滚失败：' + errText(e), 'err'); renderDetail(); }
  }
  function init() {
    if (T.inited) return;
    T.inited = true;
    bindEvents();
    loadOptions();
    loadTwins();
    loadGroups();
  }

  window.SATwin = { init: init, refresh: function () { T.curId = ''; T.detail = null; loadOptions(true); loadTwins(); loadGroups(); } };
})();
