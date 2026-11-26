/* SA 客户全生命周期：A 识别机会 → B 塑造方案 → C 赢单交付 → D 持续经营（默认）
   状态视图：客户现在在哪个环节、下一步是什么；方法视图见 workflow.html */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc;
  const WF = window.OW_WORKFLOW || {};
  const LM = window.OW_LIFECYCLE_MODEL || null;
  const PHASES = WF.phases || [];
  function phaseMeta(id) { return PHASES.find(function (p) { return p.id === id; }) || { id: id, no: id, name: id, color: '' }; }
  function stageMeta(id) { return (WF.stages || []).find(function (s) { return s.id === id; }) || null; }
  function stageLabel(id) { const m = stageMeta(id); return m ? m.no + ' ' + m.name : (id || ''); }

  const TABS = [
    { id: 'discover', t: '识别机会', step: 'A' },
    { id: 'shape', t: '塑造方案', step: 'B' },
    { id: 'land', t: '赢单交付', step: 'C' },
    { id: 'grow', t: '持续经营', step: 'D' }
  ];
  /* 无 hash 时固定默认 D 持续经营（不记忆上次 Tab） */
  const DEFAULT_TAB = 'grow';
  /* C 阶段漏斗展示完整序列；卡计数以 pplStageMap 单一归属为准（技术方案计入 B，避免双算） */
  const FUNNEL = ['商机确认', '技术方案', '商务谈判', '商务方案', '合同签署'];
  const GROWING = ['开始上量', '资源上量'];
  const EVIDENCE = ['discovery', 'solution', 'validate'];
  const TOUCH_SRC = { group: '群活跃', calendar: '钉钉日历', report: '钉钉日志', worklog: '历史工作', doc: '钉钉知识库', file: '本地文件' };
  /* 客户运营卡分类 Tab：四类口径全部取战役人工层（tools/campaign.json → meta 的 seg / qwen·qoder / tn）；
     DataMate 归因快照配置后仅作卡内用量数字补充，不参与归类 */
  const CARD_TABS = [
    { id: 'ka', t: 'KA 客户', hint: '重点 KA · 基本盘（战役层 seg = KA）' },
    { id: 'agent', t: 'Agent 客户', hint: 'Qoder · QoderCN · 千问办公（战役层 qwen / qoder 标记）' },
    { id: 'maas', t: 'MaaS 平台客户', hint: 'MaaS 平台类客户（战役层 seg = MaaS 平台类）' },
    { id: 'nu', t: '拓新客户', hint: '拓新名单（战役层 tn 标记）' }
  ];
  let active = DEFAULT_TAB, cardTab = 'ka', growTab = 'card', landTab = 'funnel', pplOnlyPool = true, pplQuery = '';
  /* A 潜在商机明细：搜索 / 只看无触达或超 30 天；B 子 Tab；D 客户卡排序与「其他有客户群客户」折叠 */
  let latentQuery = '', latentStaleOnly = false;
  let shapeTab = 'proj', cardSort = 'score', uncatOpen = false;
  let usageQuery = '';
  /* 资源台账：搜索 / 只看提醒下降（跨子 Tab 保留）；三期环比与趋势指标两张表共享 */
  let resLedgerQuery = '', resLedgerDown = false, resPeriod = 'wow', resTrend = 'ecs';
  /* 客户台账：总览 / 员工两种维度；筛选与选中人跨子 Tab 保留 */
  let ldView = 'overview', ldPerson = '', ldFilter = 'all', ldQuery = '', ldCustFilter = '', ldExpand = false, ldMatrixQ = '';
  /* 本周关注：默认 4 条（首屏要给客户运营卡留位），展开到全部（上限 10）；跨阶段常驻，不记忆 */
  let laAll = false;
  const BAND_SHOW = 4;

  function ppl() { return window.__PPL__ || { status: 'unconfigured', rows: [] }; }
  function presales() { return window.__PRESALES__ || { endpoints: [], obsidian: { notes: [] }, dingWiki: { nodes: [], spaces: [] } }; }
  function ops() { return window.__OPS__ || { status: 'unconfigured', groups: [] }; }
  function dingtalk() { return window.__DINGTALK__ || { groups: [] }; }
  function worklog() { return window.__WORKLOG__ || { stages: {}, rows: [] }; }
  function custFiles() { return window.__CUST_FILES__ || { byCustomer: {}, maxFilesPerGroup: 0 }; }
  function profiles() { return window.__CUST_PROFILES__ || {}; }
  function oppty() { return window.__OPPTY__ || null; }
  function amount(v) { const n = +(String(v == null ? '' : v).replace(/,/g, '')); return isFinite(n) ? n : 0; }
  function wanAmount(v) { const n = amount(v); return n ? (n / 10000).toLocaleString('zh-CN', { maximumFractionDigits: 1 }) + ' 万' : '—'; }
  function pct(v) { let n = amount(v); if (!n) return 0; if (n > 1) n /= 100; return Math.max(0, Math.min(n, 1)); }
  function fmtAt(v) { const s = String(v || ''); return s.length >= 10 ? s.slice(0, 10) : (s || '—'); }
  function customerKey(row) {
    const name = row.poolName || row.customerName || '';
    return S.CUST_SHORT[name] || S.CUST_SHORT[String(name).replace(/网络技术有限公司|股份有限公司|集团有限公司|有限公司/g, '')] || '';
  }
  function custButton(key, label) {
    return key ? S.atom.custChip(key, { label: label || key, plain: true }) : '<span>' + esc(label || key || '—') + '</span>';
  }
  function kpi(n, label, sub, color) {
    return '<div class="card kpi"><div class="n"' + (color ? ' style="color:' + color + '"' : '') + '>' + esc(n) + '</div><div class="l">' + esc(label) + '</div><div class="s">' + esc(sub || '') + '</div></div>';
  }
  function empty(title, note) {
    return '<div class="card pad life-empty"><b>' + esc(title) + '</b><p>' + esc(note) + '</p></div>';
  }
  /* 能力未开通 → 整段隐藏（含段头），不出「运行 npm run refresh」空态 */
  function capSec(id, html) { return S.cap(id) ? html : ''; }
  /* 阶段内子 Tab：同阶段的几块板不并列长滚，一次只看一块（仅剩一块时不出 Tab 条） */
  function subTabs(group, blocks, cur) {
    if (blocks.length < 2) return '';
    return '<div class="tabs life-stabs">' + blocks.map(function (b) {
      return '<button class="tabbtn' + (b.id === cur ? ' active' : '') + '" data-life-sub="' + group + ':' + b.id + '"'
        + (b.hint ? ' title="' + esc(b.hint) + '"' : '') + '>' + esc(b.t)
        + (b.n != null ? '<span class="c">' + b.n + '</span>' : '') + '</button>';
    }).join('') + '</div>';
  }
  function pplMap(r) { return (WF.pplPhaseOf || function () { return { phase: 'unclassified', stageIds: [], rank: 0 }; })(r); }

  /* ---------------- 全生命周期模型输入（快照只读，单次缓存） ----------------
   * 触达索引与带 key 的 PPL 行在一次加载里只构建一次：阶段轴 / 该动清单 / 客户卡共用。 */
  let touchIdxCache = null, keyedRowsCache = null;
  function touchIdx() { if (!touchIdxCache) touchIdxCache = buildTouchIndex(); return touchIdxCache; }
  function keyedPplRows() {
    if (!keyedRowsCache) keyedRowsCache = (ppl().rows || []).map(function (r) { return Object.assign({}, r, { key: customerKey(r) }); });
    return keyedRowsCache;
  }
  function resourceAlerts() {
    if (!usageOn()) return null;
    return (usageData().rows || []).map(function (r) {
      return Object.assign({}, r, { key: S.CUST_SHORT[r.name] || '' });
    }).filter(function (r) { return r.key && Array.isArray(r.wowAlert) && r.wowAlert.length; });
  }
  function ledgerActions() {
    const ov = ldOn() ? ldOverview() : null;
    return ov && Array.isArray(ov.teamActions) ? ov.teamActions : null;
  }
  function crsGaps() {
    if (!S.cap('crs')) return null;
    return crsJoin().filter(function (j) { return j.gap; }).map(function (j) {
      return { key: (j.d || {}).key || '', model: (j.d || {}).model || '', why: j.why || '', at: (j.d || {}).at || '' };
    });
  }
  function inboundItems() {
    const od = oppty();
    if (!od || !Array.isArray(od.items)) return null;
    return od.items.filter(function (x) { return !((x.ppl || {}).covered); }).map(function (x) {
      const key = S.CUST_SHORT[x.customer] || x.customer || '';
      return { key: key, customer: x.customer || key, need: x.need || x.title || '', at: x.at, link: x.link || '', groupName: x.groupName || '' };
    });
  }
  function lifecycleInput() {
    return {
      now: Date.now(),
      pplRows: S.cap('ppl') ? keyedPplRows() : null,
      profileKeys: S.cap('cust') ? Object.keys(profiles()) : null,
      inboundOpen: inboundItems() ? inboundItems().length : null,
      inbound: inboundItems(),
      resourceAlerts: resourceAlerts(),
      ledgerActions: ledgerActions(),
      crsGaps: crsGaps(),
      ledgerP0: ledgerActions() ? ledgerActions().filter(function (a) { return a.pri === 'P0'; }).length : null,
      touch: touchIdx(),
      customers: Object.keys(profiles()).map(function (k) {
        const p = profiles()[k] || {};
        return { key: k, lmGaap: +p.lmGaap || 0, gaapD: +p.gaapD || 0, gaapDRate: +p.gaapDRate || 0 };
      }),
      lag: {
        ppl: ppl().status !== 'ok',
        ledger: !!(ldData() && ldData().status === 'degraded'),
        crs: crsReports().status === 'degraded',
        usage: !!(usageData() && usageData().status === 'degraded')
      }
    };
  }
  function stageView() {
    const m = LM ? LM.stageMetrics(lifecycleInput()) : null;
    return m || {
      discover: { n: null, pending: [] }, shape: { n: null, pending: [] },
      land: { n: null, pending: [] }, grow: { n: null, pending: [] }
    };
  }
  function pendingTone(n) { return n == null ? 'na' : n === 0 ? 'ok' : n <= 2 ? 'warn' : 'bad'; }

  /* ---------------- 触达时间轴（六源：已打标群活跃 + 日历 + 日志 + 历史工作 + 钉钉知识库 + 本地文件目录） ---------------- */
  function buildTouchIndex() {
    const idx = {};
    function push(key, ev) { (idx[key] || (idx[key] = [])).push(ev); }
    (dingtalk().groups || []).forEach(function (g) {
      const atMs = g.lastActiveAtMs || Date.parse(g.lastActiveAt || '') || 0;
      if (!atMs) return;
      (g.custKeys || []).forEach(function (k) {
        push(k, { atMs: atMs, at: g.lastActiveAt, source: 'group', title: g.name || '客户群', stage: 'operate' });
      });
    });
    (dingtalk().calendarEvents || []).forEach(function (e) {
      const atMs = e.startMs || Date.parse(e.start || '') || 0;
      if (!atMs) return;
      (e.custKeys || []).forEach(function (k) {
        push(k, { atMs: atMs, at: e.start, source: 'calendar', title: e.title || '日程', stage: 'operate', future: atMs > Date.now() });
      });
    });
    (dingtalk().reportEvents || []).forEach(function (e) {
      const atMs = e.atMs || Date.parse(e.time || '') || 0;
      if (!atMs) return;
      (e.custKeys || []).forEach(function (k) {
        const ex = (e.excerpts || {})[k] || e.excerpt || '';
        push(k, { atMs: atMs, at: e.time, source: 'report', title: (e.title || '日志') + (ex ? ' · ' + ex : ''), stage: 'operate' });
      });
    });
    (worklog().rows || []).forEach(function (r) {
      const key = r.customer && (profiles()[r.customer] ? r.customer : S.CUST_SHORT[r.customer]);
      if (!key) return;
      push(key, { atMs: Date.parse(r.date || '') || 0, at: r.date, source: 'worklog', title: r.title || r.category || '历史工作', stage: r.stageId || '' });
    });
    (((presales().dingWiki || {}).nodes) || []).forEach(function (n) {
      const title = n.title || '';
      if (!title) return;
      Object.keys(profiles()).forEach(function (key) {
        if (title.indexOf(key) >= 0) push(key, { atMs: 0, at: '', source: 'doc', title: title, stage: 'reuse', url: n.url || '' });
      });
    });
    /* 本地文件：按客户子目录聚合成一条触达（fid 供展开单目录文件明细） */
    const cfBy = custFiles().byCustomer || {};
    Object.keys(cfBy).forEach(function (key) {
      (cfBy[key] || []).forEach(function (g, i) {
        push(key, {
          atMs: Date.parse(g.last || '') || 0, at: g.last, source: 'file', title: g.dir,
          fid: key + '-' + i, count: g.n, types: g.types, files: g.files
        });
      });
    });
    Object.keys(idx).forEach(function (k) { idx[k].sort(function (a, b) { return b.atMs - a.atMs; }); });
    return idx;
  }
  function typeTxt(types) {
    return Object.keys(types || {}).map(function (t) { return t + ' ' + types[t]; }).join(' · ');
  }
  function fileLine(f) {
    return '<div class="file-line"><span class="t">' + esc(fmtAt(f.at)) + '</span><span class="touch-src">' + esc(f.t || '文件') + '</span><span class="mn" title="' + esc(f.s || f.n || '') + '">' + esc(f.n || '未命名') + '</span></div>';
  }
  function fileGroup(ev) {
    const files = ev.files || [], shown = files.length, cap = custFiles().maxFilesPerGroup || shown;
    const more = ev.count > shown ? '<div class="file-more">另有 ' + (ev.count - shown) + ' 个文件未纳入（每目录最多 ' + cap + ' 条）</div>' : '';
    return '<div class="touch-line"><span class="t">' + esc(fmtAt(ev.at)) + '</span><span class="touch-src">' + esc(TOUCH_SRC.file) + '</span>'
      + '<span class="mn fdir"><button class="fexp" data-file-toggle="' + esc(ev.fid) + '">' + esc(ev.title) + '</button>'
      + '<span class="sub">' + ev.count + ' 个文件' + (ev.types ? ' · ' + esc(typeTxt(ev.types)) : '') + '</span></span></div>'
      + '<div class="file-list" id="file-' + esc(ev.fid) + '" hidden>' + files.map(fileLine).join('') + more + '</div>';
  }
  function touchLine(ev) {
    if (ev.source === 'file') return fileGroup(ev);
    const st = ev.stage ? stageLabel(ev.stage) : '';
    const title = ev.url
      ? '<a href="' + esc(S.safeUrl(ev.url)) + '" target="_blank" rel="noopener">' + esc(ev.title) + '</a>'
      : esc(ev.title);
    return '<div class="touch-line"><span class="t">' + esc(fmtAt(ev.at)) + '</span><span class="touch-src">' + esc(TOUCH_SRC[ev.source] || ev.source) + '</span><span class="mn">' + title + '</span>' + (ev.future ? '<span class="tag green">未开始</span>' : '') + (st ? '<span class="sub">' + esc(st) + '</span>' : '') + '</div>';
  }
  /* 最近触达环节：时间轴最近一条带环节的事件（本地文件无环节归属，跳过）；无则回退该客户最高进展 PPL 的映射环节 */
  function recentStageOf(key, rows, evs) {
    const last = (evs || []).find(function (e) { return e.stage; });
    if (last) return stageLabel(last.stage);
    let best = null;
    rows.forEach(function (r) {
      if (customerKey(r) !== key) return;
      const m = pplMap(r);
      if (m.phase !== 'unclassified' && (!best || m.rank > best.rank)) best = m;
    });
    return best ? (best.stageIds[0] ? stageLabel(best.stageIds[0]) : phaseMeta(best.phase).name) + '（按最高进展 PPL）' : '';
  }
  /* ---------------- 阶段导航（FR-1） ----------------
   * 每节点固定两行读数：主指标（唯一单位）＋ 待处理（可点，落到对应视图）。
   * 数字口径在 lifecycle-model.js；无数据源显示 —，不拿 0 冒充。 */
  function renderStages() {
    const m = stageView();
    document.getElementById('lifeStages').innerHTML = TABS.map(function (t) {
      const v = m[t.id] || {};
      const pending = (v.pending || []).map(function (p) {
        const n = p.n == null ? '—' : p.n;
        return '<button type="button" class="lp-chip ' + pendingTone(p.n) + '" data-life-pending="' + t.id + ':' + p.key
          + '" title="' + esc(p.l + '：' + (p.n == null ? '暂无数据源' : p.n + ' 项，点击查看')) + '">' + esc(p.l) + ' <b>' + n + '</b></button>';
      }).join('');
      return '<div class="life-node' + (t.id === active ? ' active' : '') + '" role="tab" tabindex="0" aria-selected="' + (t.id === active) + '" data-life-tab="' + t.id + '">'
        + '<span class="nd">' + t.step + '</span>'
        + '<span class="nb"><b>' + esc(phaseMeta(t.id).name || t.t) + '</b>'
        + '<strong>' + esc(v.n == null ? '—' : v.n + ' ' + (v.unit || '')) + '</strong>'
        + '<small class="life-metric-l">' + esc(v.label || '') + '</small>'
        + (pending ? '<span class="life-pending">' + pending + '</span>' : '') + '</span></div>';
    }).join('');
  }
  /* ---------------- 本周该动（跨阶段行动层） ----------------
   * 规则、去重、排序、封顶都在 lifecycle-model.js；这里只做四要素排版：
   * 客户 · 原因 · 证据（时间 + 来源）· 一个主按钮。 */
  function laFreshText() {
    const src = [
      ['PPL', ppl().fetchedAt], ['资源', usageData() && usageData().fetchedAt],
      ['台账', ldData() && ldData().fetchedAt], ['报备', crsReports().fetchedAt], ['钉群', dingtalk()._fetchedAt]
    ].map(function (x) {
      const t = x[1] ? Date.parse(String(x[1]).replace(' ', 'T')) : 0;
      return t ? { l: x[0], t: t } : null;
    }).filter(Boolean);
    if (!src.length) return '基于本地快照';
    const max = src.reduce(function (a, b) { return b.t > a.t ? b : a; });
    return '基于 ' + fmtMin(max.t) + ' 快照';
  }
  function laRow(it) {
    const meta = (LM.REASON_META || {})[it.reason] || { t: it.reason };
    const chip = it.key ? S.atom.custChip(it.key, { label: it.cust || it.key, plain: true }) : '<b>' + esc(it.cust || '—') + '</b>';
    return '<li class="la-row' + (it.stale ? ' la-lag-row' : '') + '" tabindex="0"'
      + ' data-la-key="' + esc(it.key || '') + '" data-la-owner="' + esc(it.owner || '') + '"'
      + ' title="' + esc(it.stale ? '该规则的数据源可能滞后，请点开确认' : '') + '">'
      + '<span class="la-tag ' + esc(it.tone) + '">' + esc(meta.t) + '</span>'
      + '<span class="la-cust">' + chip + '</span>'
      + '<span class="la-title">' + esc(it.title) + '</span>'
      + '<span class="la-ev">' + esc(it.evidence) + '</span>'
      + (it.more ? '<span class="la-more" title="同客户同原因另有 ' + it.more + ' 条">+' + it.more + '</span>' : '')
      + (it.stale ? '<span class="la-lag">数据可能滞后</span>' : '')
      + '<button type="button" class="la-go" data-la-go="' + esc(it.reason) + '">' + esc(it.act || '查看') + '</button>'
      + '</li>';
  }
  function renderActionBand() {
    const box = document.getElementById('lifeActions');
    if (!box) return;
    if (!LM) { box.innerHTML = ''; return; }
    const res = LM.actionItems(lifecycleInput());
    const show = laAll ? res.items : res.items.slice(0, BAND_SHOW);
    const head = '<div class="la-h"><div class="la-tt"><h3>本周关注</h3>'
      + (res.total ? '<span class="la-count">' + res.total + '</span>' : '')
      + S.tipIcon('只收 30 天内仍有变化的信号：台账 P0、签约逾期 / 预警、资源周降、报备缺口、来信未立项、触达停滞（22–30 天窗口）、收入异动；同客户同原因去重，最多展示 10 条。更早的事项留在阶段轴、台账与客户卡里，不重复占位。', '本周关注口径')
      + '</div><span class="la-fresh">' + esc(laFreshText()) + '</span>'
      + (res.total > BAND_SHOW || laAll ? '<button type="button" class="la-morebtn" data-la-expand>' + (laAll ? '收起 ▴' : '全部 ' + res.total + ' 条 ▾') + '</button>' : '')
      + '</div>';
    if (!res.items.length) {
      box.innerHTML = head + '<div class="la-empty">本周没有 30 天内需要推进的事项（更早的留在台账 / 项目 / 客户卡）。'
        + '<button type="button" class="la-morebtn" data-la-grow>查看全部客户 →</button></div>';
      return;
    }
    box.innerHTML = head + '<ol class="la-list">' + show.map(laRow).join('') + '</ol>';
  }
  /* 主按钮路由：台账→员工维度；资源→周环比；报备→MaaS；来信→A 阶段；其余打开客户画像 */
  function goLifeAction(reason, key, owner) {
    if (reason === 'ledgerP0') {
      active = 'grow'; growTab = 'ledger'; ldView = owner ? 'member' : 'overview'; ldPerson = owner || '';
      ldFilter = 'all'; ldQuery = ''; ldCustFilter = '';
      if (location.hash !== '#grow:ledger') location.hash = 'grow:ledger';
      renderActive();
      const el = document.getElementById('ld-items');
      if (el && el.scrollIntoView) setTimeout(function () { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 60);
      return;
    }
    if (reason === 'resourceDrop') {
      active = 'grow'; growTab = 'resledger';
      if (location.hash !== '#grow:resource:wow') location.hash = 'grow:resource:wow';
      renderActive();
      return;
    }
    if (reason === 'crsGap') {
      active = 'grow'; growTab = 'maas';
      if (location.hash !== '#grow:maas') location.hash = 'grow:maas';
      renderActive();
      return;
    }
    if (reason === 'inbound') {
      if (location.hash !== '#discover') location.hash = 'discover';
      renderActive();
      return;
    }
    if (key && S.custOpenable && S.custOpenable(key)) S.openCust(key);
  }
  function initActionBand() {
    const box = document.getElementById('lifeActions');
    if (!box) return;
    box.addEventListener('click', function (e) {
      const t = e.target;
      if (t.closest('[data-la-expand]')) { laAll = !laAll; renderActionBand(); return; }
      if (t.closest('[data-la-grow]')) { active = 'grow'; growTab = 'card'; if (location.hash !== '#grow:cards') location.hash = 'grow:cards'; renderActive(); return; }
      const go = t.closest('[data-la-go]');
      const row = t.closest('.la-row');
      if (go) { goLifeAction(go.dataset.laGo, row && row.dataset.laKey, row && row.dataset.laOwner); return; }
      if (row && !t.closest('.cchip')) {
        const key = row.dataset.laKey;
        if (key && S.custOpenable && S.custOpenable(key)) S.openCust(key);
      }
    });
    box.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const row = e.target.closest ? e.target.closest('.la-row') : null;
      if (!row || e.target.closest('a,button')) return;
      e.preventDefault();
      const key = row.dataset.laKey;
      if (key && S.custOpenable && S.custOpenable(key)) S.openCust(key);
    });
  }
  function renderFresh() {
    const business = window.__BUSINESS_SYNC_STATUS__ || {};
    const w = worklog(), wst = window.__WORKLOG_STATUS__ || {};
    const cf = custFiles(), cfst = window.__CUST_FILES_STATUS__ || {};
    /* 采集降级不再单列一项，直接把对应源标红并带上降级原因（右上角只保留一个结论）；
       九项各归一个能力，能力未开通（CAPS 显式 false）时整行隐藏，不出「无快照」红点 */
    const wBad = wst.status === 'degraded', cfBad = cfst.status === 'degraded', bBad = business.status === 'degraded';
    const fresh = [
      { cap: 'cust', label: 'A · 客户画像', fetchedMs: window.__CUST_FETCHED_AT__ != null ? window.__CUST_FETCHED_AT__ : null, warnMs: 7 * 86400000, hint: '鲲鹏客户池 + 企典画像（cust_profiles）' },
      { cap: 'presales', label: 'B · 售前知识', fetchedAt: presales().fetchedAt, warnMs: 86400000, hint: 'Obsidian / 钉钉知识库（B 阶段知识关联）' },
      { cap: 'ppl', label: 'C · PPL', fetchedAt: ppl().fetchedAt, warnMs: 86400000, hint: ppl().note || '鲲鹏商务项目' },
      { cap: 'ops', label: 'D · 钉群概要', fetchedAt: ops().fetchedAt, warnMs: 86400000, hint: ops().note || '仅保存 AI 概要，不保存消息原文' },
      { cap: 'crs', label: 'D · MaaS 报备', fetchedAt: crsReports().fetchedAt, warnMs: 3 * 86400000,
        bad: crsReports().status === 'degraded',
        note: crsReports().status === 'degraded' ? (crsReports().note || 'inbox 陈旧或降级') : '',
        hint: 'CRS 百炼报备单（inbox 由 Qoder 宿主产出，本站只做归一）' },
      { cap: 'dingtalk', label: 'D · 钉群台账', fetchedAt: dingtalk()._fetchedAt, warnMs: 86400000, hint: '群打标与活跃时间（触达证据）' },
      { cap: 'dingtalk', label: 'D · 日历/日志', fetchedAt: dingtalk()._fetchedAt, warnMs: 86400000, hint: '钉钉日程与已提交日志中的客户触达（触达证据）' },
      { cap: 'worklog', label: 'D · 历史工作', fetchedAt: w._fetchedAt, warnMs: 86400000, bad: wBad, note: wBad ? (wst.note || '同步降级 · 沿用 last-good') : '', hint: '钉钉 AI 表格历史分类' },
      { cap: 'custfiles', label: 'D · 客户文件', fetchedAt: cf._fetchedAt, warnMs: 7 * 86400000, bad: cfBad, note: cfBad ? (cfst.note || '同步降级 · 沿用 last-good') : '', hint: cfst.note || '本地文件清单（钉钉 AI 表格，仅文档/笔记，按子目录聚合）' },
      { cap: 'wake', label: 'D · 业务同步', fetchedAt: business.lastSuccessAt, warnMs: 86400000, bad: bBad, note: bBad ? (business.note || '同步降级 · 沿用 last-good') : '', hint: '本地 QoderWake 同步' }
    ];
    S.setFresh(fresh.filter(function (it) { return S.cap(it.cap); }));
  }

  /* ---------------- 客户盘面（自 customers.html 迁入 · D 阶段子 Tab） ----------------
   * 池口径读数条 / 述职口径分层 / 战役口径榜单 / 重点关注项 / 全量明细；
   * 归在持续经营下，与客户运营卡、MaaS 报备并列。 */
  const BOARD_TABS = [
    { id: 'segs', t: '客户分层' },
    { id: 'camp', t: '战役榜单' },
    { id: 'focus', t: '重点关注' },
    { id: 'table', t: '客户明细' }
  ];
  let boardTab = 'segs', boardQuery = '', custLiveEl = null;

  function custPool() { return window.__CUST_POOL__ || []; }
  function boardChip(key, cls, label, title) {
    return S.atom.custChip(key, { cls: cls, label: label, title: title, naTitle: title || '客户池无 ECID 映射，暂无画像' });
  }
  /* 盘面指标一行读数条（沿用钉钉盘面 dt-k 视觉）：口径明细进悬浮提示 */
  function boardKpis() {
    const pool = custPool();
    if (!pool.length) return '<span class="dt-k" tabindex="0" data-tip="客户池暂无数据：本地服务会自动更新（需鲲鹏登录态）"><b>—</b>客户池暂无数据</span>';
    const total = pool.reduce(function (a, r) { return a + (+r.lmGaap || 0); }, 0);
    const positive = pool.filter(function (r) { return (+r.lmGaap || 0) > 0; }).length;
    const activeD = pool.filter(function (r) { return (+r.gaapD || 0) > 0; }).length;
    const k = function (n, l, s, color) {
      return '<span class="dt-k" tabindex="0" data-tip="' + esc(l + '：' + s) + '"><b' + (color ? ' style="color:' + color + '"' : '') + '>' + n + '</b>' + esc(l) + '</span>';
    };
    return k(S.wan(total), '上月 GAAP（万）', pool.length + ' 户 · devata 客户池口径')
      + k(positive + ' / ' + pool.length, '有收入客户', '上月 GAAP > 0 的客户数', positive / pool.length > 0.4 ? '#0f9d58' : '#d97706')
      + k(activeD, '当日有消耗', '日 GAAP > 0 · 周度盯盘对象')
      + k(pool.length, '画像按需覆盖', '点击客户名实时拉鲲鹏 ECID（本地数据兜底）');
  }
  function boardSegs() {
    const segs = S.CAMP_SEGS || [];
    return segs.map(function (s) {
      const keys = s.keys || Object.keys(S.CUST_META || {}).filter(function (k) { return (S.CUST_META[k] || {}).seg === s.seg; });
      const members = keys.map(function (k) { return boardChip(k, s.cls); }).join('');
      const soft = s.cls ? 'background:var(--' + (s.cls === 'blue' ? 'blue' : s.cls === 'purple' ? 'purple' : 'amber') + '-soft);color:var(--' + (s.cls === 'blue' ? 'blue' : s.cls === 'purple' ? 'purple' : 'amber') + ')' : '';
      return '<div class="card ins"><div class="num" style="' + soft + '">' + esc(s.label) + '</div><div><h4>' + esc(s.desc) + ' · ' + keys.length + ' 户</h4><p>' + members + '</p></div></div>';
    }).join('');
  }
  function boardCampaign() {
    const L = S.CAMP_LABELS || {}, CAMP = window.__CAMPAIGN__ || {};
    const segCls = {};
    (S.CAMP_SEGS || []).forEach(function (s) { segCls[s.seg] = s.cls; });
    const daily = {};
    custPool().forEach(function (r) {
      const key = S.CUST_SHORT[r.name];
      if (key) daily[key] = { lm: +r.lmGaap || 0, d: +r.gaapD || 0 };
    });
    const w2 = function (n) { return (+n).toFixed(2); };
    const tag = function (t, cls) { return '<span class="tag' + (cls ? ' ' + cls : '') + '">' + esc(t) + '</span>'; };
    const lane = function (f) {
      const rows = S.campaign(f.field).filter(function (r) { return r.w > 0; });
      const sum = rows.reduce(function (a, r) { return a + r.w; }, 0);
      const base = S.CAMPAIGN_BASE[f.field] || {};
      const list = rows.slice(0, 5).map(function (r, i) {
        const d = daily[r.key], metas = [];
        if (r.rk) metas.push(tag('第 ' + r.rk));
        if (r.sh) metas.push(tag('占 ' + r.sh + '%'));
        if (r.mc) metas.push(tag(r.mc));
        if (f.field === 'maas' && r.agentW === 0) metas.push(tag('Agent 0', 'amber'));
        if (d && d.lm > 0 && d.d <= 0) metas.push(tag('当日归零', 'amber'));
        return '<div class="lrow"><span class="lrk">' + (r.rk || i + 1) + '</span>' + boardChip(r.key, segCls[(S.CUST_META[r.key] || {}).seg])
          + '<span class="lval">' + w2(r.w) + ' 万</span><span class="ltags">' + metas.join('') + '</span></div>';
      }).join('');
      const act = (L.acts || {})[f.field];
      return '<div class="lane ' + f.field + '"><div class="lane-h">' + S.svgIcon(f.ico, 'lane-ico')
        + '<div class="lane-tt"><h3>' + esc(f.title) + '</h3><div class="lane-sub">'
        + esc(rows.length ? '述职池 ' + rows.length + ' 户合计' + (base.total ? ' · 推算大盘 ' + base.total + ' 万' : '') : '暂无数值') + '</div></div>'
        + '<div class="lane-num">' + esc(rows.length ? w2(sum) + ' 万' : '—') + '</div></div>'
        + '<div class="lane-b">' + (list || '<div class="lrow dim">暂无数据</div>') + '</div>'
        + (act ? '<div class="lane-f">▸ ' + esc(act) + '</div>' : '') + '</div>';
    };
    const maasBase = (S.CAMPAIGN_BASE || {}).maas || {};
    const live = CAMP.live
      ? '战役最新值实时抓取于 ' + String(CAMP.fetchedAt || '').replace('T', ' ').slice(0, 16) + '（FBI 看板经本机 Chrome CDP）'
      : '战役数字来自人工口径层 tools/campaign.json，非实时';
    return lane({ field: 'agent', ico: 'bot', title: 'Agent 战役' })
      + lane({ field: 'maas', ico: 'trend', title: 'MaaS 收入' })
      + '<div class="note"><b>口径：</b>' + esc(L.scope || 'Agent / MaaS 金额为战役口径，此处只列述职池内有数值的客户，合计不等于战役大盘。')
      + (maasBase && maasBase.basis ? ' 大盘为推算值 —— ' + esc(maasBase.basis) + '；' + esc(((S.CAMPAIGN_BASE || {}).agent || {}).basis) + '。' : '')
      + '<br><b>不可相加：</b>' + esc(L.nosum || '三套口径分别标注来源') + '。'
      + '<br><b>数据：</b>' + esc(live) + '。</div>';
  }
  function boardFocus() {
    return (S.CAMP_FOCUS || []).map(function (f) {
      const chips = (f.keys || []).map(function (k) { return boardChip(k, f.cls); }).join(' ＋ ');
      return '<li>' + chips + ' — ' + esc(f.text)
        + (f.tag ? ' <span class="tag ' + esc(f.tagCls || '') + '">' + esc(f.tag) + '</span>' : '')
        + (f.note ? ' <span style="color:var(--ink-3)">' + esc(f.note) + '</span>' : '') + '</li>';
    }).join('');
  }
  function boardTableRows(q) {
    const query = String(q || '').trim().toLowerCase();
    const rows = custPool().slice().sort(function (a, b) { return (+b.lmGaap || 0) - (+a.lmGaap || 0); })
      .filter(function (r) {
        return !query || (r.name || '').toLowerCase().indexOf(query) >= 0 || (r.biz || '').toLowerCase().indexOf(query) >= 0 || (r.area || '').toLowerCase().indexOf(query) >= 0 || (r.gc || '').toLowerCase().indexOf(query) >= 0;
      });
    return rows.map(function (r) {
      const key = S.CUST_SHORT[r.name] || S.CUST_SHORT[String(r.name || '').replace(/网络技术有限公司|股份有限公司|集团有限公司|有限公司/g, '')];
      const has = !!key, seg = (S.CUST_META[key] || {}).seg;
      const name = has
        ? boardChip(key, seg === 'MaaS 平台类' ? 'blue' : seg === 'AICoding' ? 'purple' : seg === '其他' ? 'amber' : '')
        : '<b style="font-size:var(--fs-sub)">' + esc(r.name) + '</b>';
      const rate = +r.gaapDRate, rateCls = isFinite(rate) ? (rate > 0 ? 'up' : rate < 0 ? 'down' : '') : '';
      const area = (r.area || '—').split('/').pop(), gc = (r.gc || '').replace(/^GC/i, '');
      const subline = [gc ? 'GC' + gc : null, r.biz || null, area && area !== '—' ? area : null].filter(Boolean).join(' · ');
      return '<tr><td>' + name + (subline ? '<div class="tsub">' + esc(subline) + '</div>' : '') + '</td><td class="dim">' + esc(seg || '池内其他') + '</td>'
        + '<td class="num">' + (r.lmGaap != null && r.lmGaap !== '' ? S.wan(r.lmGaap) : '—') + '</td>'
        + '<td class="num">' + (r.gaapD != null && r.gaapD !== '' ? S.wan(r.gaapD) : '—') + '</td>'
        + '<td class="num ' + rateCls + '">' + S.fmtPct(r.gaapDRate) + '</td>'
        + '<td>' + (has ? '<span class="tag green">有</span>' : '<span class="dim">—</span>') + '</td></tr>';
    }).join('') || '<tr><td colspan="6" class="dim" style="text-align:center;padding:20px">无匹配客户</td></tr>';
  }
  function boardHasCampaign() {
    return ['agent', 'maas'].some(function (f) { return S.campaign(f).some(function (r) { return r.w > 0; }); });
  }
  function boardVisibleTabs() {
    return BOARD_TABS.filter(function (t) {
      if (t.id === 'segs') return (S.CAMP_SEGS || []).length > 0;
      if (t.id === 'camp') return boardHasCampaign();
      if (t.id === 'focus') return (S.CAMP_FOCUS || []).length > 0;
      return true;
    });
  }
  function boardPanel(id) {
    if (id === 'segs') {
      return '<div class="sec-h"><h3>客户分层（述职池口径）' + S.tipIcon('点击客户查看画像', '客户分层说明') + '</h3></div>'
        + '<div class="grid insight">' + boardSegs() + '</div>';
    }
    if (id === 'camp') {
      return '<div class="sec-h"><h3>战役口径榜单' + S.tipIcon('Agent 战役 / MaaS 收入：述职池内有数值的客户 TOP5。&#10;口径红线：战役口径 / 述职池口径 / BI 全产品口径三套不可相加。', '战役口径说明') + '</h3></div>'
        + boardCampaign();
    }
    if (id === 'focus') {
      return '<div class="sec-h"><h3>重点关注项' + S.tipIcon('按优先级排列，含处置方向', '重点关注项说明') + '</h3></div>'
        + '<div class="card pad" style="padding:6px 0"><ul class="ul" style="margin:6px 0">' + boardFocus() + '</ul></div>';
    }
    return '<div class="sec-h"><h3>客户明细' + S.tipIcon('客户池全量 · 按上月 GAAP 降序 · 点击客户名查看画像&#10;&#10;口径：GAAP 为 devata 客户池口径；分层标注来自述职口径（KA / MaaS 平台类 / AICoding / 其他），未标注者为池内其他户；「有」表示已接入画像抽屉（鲲鹏 + 企典）。', '客户明细说明') + '</h3></div>'
      + '<div class="card pad" style="padding:12px 14px"><input class="ct-search" id="ct-q" aria-label="搜索客户名、行业或地区" placeholder="搜索客户名 / 行业 / 地区…" value="' + esc(boardQuery) + '">'
      + '<div class="ctbl-wrap"><table class="ctbl"><thead><tr><th scope="col">客户</th><th scope="col">分层</th>'
      + '<th class="num" scope="col">上月 GAAP(万)</th><th class="num" scope="col">日 GAAP(万)</th><th class="num" scope="col">日环比</th><th scope="col">画像</th>'
      + '</tr></thead><tbody id="ct-body">' + boardTableRows(boardQuery) + '</tbody></table></div></div>';
  }
  function boardHtml() {
    const tabs = boardVisibleTabs();
    if (!tabs.some(function (t) { return t.id === boardTab; })) boardTab = tabs[0].id;
    return '<div class="dt-kstrip pg-kstrip" id="custKpis">' + boardKpis() + '</div>'
      + '<div class="live-bar" id="custLiveBar" style="display:none"></div>'
      + '<div class="tabs life-ctabs">' + tabs.map(function (t) {
        return '<button class="tabbtn' + (t.id === boardTab ? ' active' : '') + '" data-board-tab="' + t.id + '">' + esc(t.t) + '</button>';
      }).join('') + '</div>'
      + '<div id="custBoardBody">' + boardPanel(boardTab) + '</div>';
  }
  /* 我的客户总览（实时）：桥在线才挂；kunpeng_my_overview，SSO 失效时如实显示修复指引。
     子 Tab 切换会整段重绘，成功结果缓存后直接回填，避免每点一次 Tab 就再请求一轮 */
  let custLiveHtml = '';
  function mountCustLive() {
    const el = document.getElementById('custLiveBar');
    if (!el || !S.live) { custLiveEl = null; return; }
    el.style.display = '';
    if (el === custLiveEl) return;
    custLiveEl = el;
    if (custLiveHtml) { el.innerHTML = custLiveHtml; return; }
    S.live.bind(el, 'cust.overview', {}, function (d, meta) {
      custLiveHtml = S.live.badgeHtml(meta) + '<span><b>我的客户总览（实时）</b> </span>' + (S.bizErrHtml(d) || S.overviewHtml(d));
      return custLiveHtml;
    }, { skel: 1, timeoutMs: 35000 });
  }
  /* ⌘K 客户池跳转的搜索词（sessionStorage 一次性种子）：落到客户明细并预填 */
  function consumeBoardSeed() {
    const seed = sessionStorage.getItem('sa.custQuery');
    if (seed == null) return;
    sessionStorage.removeItem('sa.custQuery');
    growTab = 'board'; boardTab = 'table'; boardQuery = seed;
  }

  /* ---------------- D 持续经营 · 云资源用量（七大件） ----------------
     口径：FBI 616045「公共云资源管理看板 · 客户资源保有量明细」，与 devata「资源」页同源；数据日 T+2。
     明细表按客户给资源保有量（不含收入）：弹性计算 / 存储 / 网络 / 数据库 / 云原生 / 大数据 有列，
     「安全」没有按客户列、「大数据」接口返回全空 → 如实标「未覆盖」，不臆造数字。
     行覆盖以接口声明行数（expected）为准；限流窗口内未取全时标「未采集」，不补造。 */
  function usageData() {
    const d = window.__CUST_USAGE__;
    return d && Array.isArray(d.rows) && d.rows.length ? d : null;
  }
  function usageOn() { return S.capState('custUsage') !== 'disabled' && !!usageData(); }
  function uFmt(v) {
    if (v == null) return '—';
    const n = +v;
    if (!isFinite(n)) return '—';
    if (n === 0) return '0';
    if (Math.abs(n) >= 1000) return Math.round(n).toLocaleString('zh-CN');
    if (Math.abs(n) >= 10) return String(Math.round(n * 10) / 10);
    return String(Math.round(n * 100) / 100);
  }
  const USAGE_RES_KEYS = ['ecs_vcpu', 'ecs_inst', 'oss_tb', 'net_cu', 'bw95', 'net_up', 'net_down', 'line_out', 'line_in',
    'db_cpu', 'db_inst', 'db_mem', 'db_disk', 'ack_cpu', 'eci_cpu', 'bd_cu', 'bd_store', 'ehpc_vcpu'];
  function uHasRes(r) { return USAGE_RES_KEYS.some(function (k) { return (+r[k] || 0) > 0; }); }
  /* 七大件：sum = 主指标（列里与读数条都用它），extra = 卡片补一句次要合计 */
  const USAGE_PIECES = [
    { id: 'ecs', t: '弹性计算', d: 'ECS 保有量（核）', unit: '核',
      sum: function (r) { return +r.ecs_vcpu || 0; },
      extra: function (has) { const n = has.reduce(function (a, r) { return a + (+r.ecs_inst || 0); }, 0); return n ? uFmt(n) + ' 实例' : ''; } },
    { id: 'oss', t: '存储', d: 'OSS 存储量', unit: 'TB',
      sum: function (r) { return +r.oss_tb || 0; } },
    { id: 'net', t: '网络', d: '网络网元 CU 数', unit: 'CU',
      sum: function (r) { return +r.net_cu || 0; },
      extra: function (has) {
        const flow = has.reduce(function (a, r) { return a + (+r.net_up || 0) + (+r.net_down || 0); }, 0);
        const line = has.reduce(function (a, r) { return a + (+r.line_out || 0) + (+r.line_in || 0); }, 0);
        return [flow > 0 ? '公网流量 ' + uFmt(flow) + ' GB' : '', line > 0 ? '专线 ' + uFmt(line) + ' GB' : ''].filter(Boolean).join(' · ');
      } },
    { id: 'sec', t: '安全', miss: '明细表没有按客户的用量列，不臆造' },
    { id: 'db', t: '数据库', d: '数据库 CPU 核数', unit: '核',
      sum: function (r) { return +r.db_cpu || 0; },
      extra: function (has) { const n = has.reduce(function (a, r) { return a + (+r.db_inst || 0); }, 0); return n ? uFmt(n) + ' 实例' : ''; } },
    { id: 'cloud', t: '云原生', d: '容器 ECS / ECI 日核数', unit: '核',
      sum: function (r) { return (+r.ack_cpu || 0) + (+r.eci_cpu || 0); },
      extra: function (has) {
        const ack = has.reduce(function (a, r) { return a + (+r.ack_cpu || 0); }, 0);
        const eci = has.reduce(function (a, r) { return a + (+r.eci_cpu || 0); }, 0);
        return [ack > 0 ? 'ECS ' + uFmt(ack) : '', eci > 0 ? 'ECI ' + uFmt(eci) : ''].filter(Boolean).join(' · ');
      } },
    { id: 'bd', t: '大数据', d: '大数据 CU 数', unit: 'CU',
      sum: function (r) { return +r.bd_cu || 0; },
      empty: '接口返回该列全为空值（未覆盖）' }
  ];
  function usageKpis(d) {
    const rows = d.rows, tot = d.totals || {};
    const withRes = rows.filter(uHasRes).length;
    const gap = Math.max(0, (+d.expected || rows.length) - (+d.captured || rows.length));
    const def = resPeriodDef();
    const worst = rows.reduce(function (m, r) {
      const v = periodCell(r, 'ecs');
      return v ? Math.min(m, v.p) : m;
    }, 0);
    const k = function (n, l, tip, color) {
      return '<span class="dt-k" tabindex="0" data-tip="' + esc(tip) + '"><b' + (color ? ' style="color:' + color + '"' : '') + '>' + n + '</b>' + esc(l) + '</span>';
    };
    return k(withRes + ' / ' + rows.length, '有资源客户', '已采回客户中任一七大件资源有保有量的户数 / 已采回户数', withRes ? '#0f9d58' : '')
      + k(uFmt(tot.ecs_vcpu), 'ECS 保有量（核）', '已采回客户的 ECS vCPU 保有量合计（不含 EHPC：该列本期全为 0）')
      + k(uFmt(tot.oss_tb), 'OSS 存储（TB）', '对象存储保有量合计')
      + k(uFmt(tot.db_cpu), '数据库 CPU（核）', '数据库 CPU 核数合计（逐户加总，只统计已采回客户）')
      + k(uFmt((+tot.ack_cpu || 0) + (+tot.eci_cpu || 0)), '容器日核数（核）', 'ACK ECS 日核数 + ECI 日核数合计')
      + k((+d[def.coveredKey] || 0) + ' / ' + rows.length, def.t + '覆盖',
        def.t + '：' + def.hint + '；两期都有数值才计算，缺基数不推算')
      + k(d[def.baseKey] ? S.fmtPct(worst) : '待累积', def.t + '最大降幅（ECS）',
        d[def.baseKey] ? '逐户 ECS 核数' + def.t + '的最小值（对比 ' + wowDateTxt(d[def.baseKey]) + '）' : '还没有该周期的对比数据日：' + def.hint,
        d[def.baseKey] && worst < 0 ? '#e11d48' : '')
      + k((+d.captured || rows.length) + ' / ' + (+d.expected || rows.length), '采集覆盖', '接口声明行数 / 已采回户数；限流窗口内没取全时下次刷新继续补齐', gap ? '#d97706' : '');
  }
  function usagePieceCards(rows) {
    return USAGE_PIECES.map(function (p) {
      const bdEmpty = p.id === 'bd' && !rows.some(function (r) { return (p.sum(r) || 0) > 0; });
      const missTxt = p.miss || (bdEmpty ? p.empty : '');
      if (missTxt) {
        return '<div class="card ins"><div class="num" style="background:var(--line-2);color:var(--ink-3)">—</div>'
          + '<div><h4>' + esc(p.t) + ' · 未覆盖</h4><p>' + esc(missTxt) + '</p></div></div>';
      }
      const has = rows.filter(function (r) { return (p.sum(r) || 0) > 0; });
      const total = has.reduce(function (a, r) { return a + p.sum(r); }, 0);
      const extra = p.extra ? p.extra(has) : '';
      return '<div class="card ins"><div class="num">' + has.length + '</div>'
        + '<div><h4>' + esc(p.t) + ' · ' + esc(uFmt(total)) + ' ' + esc(p.unit) + '</h4>'
        + '<p>' + esc([p.d, extra, has.length + ' 户'].filter(Boolean).join(' · ')) + '</p></div></div>';
    }).join('');
  }
  function usageMovers(d) {
    const rows = d.rows.filter(function (r) {
      return (+r.ecs_vcpu || 0) > 0 && typeof r.ecs_vcpu_d === 'number' && Math.abs(r.ecs_vcpu_d) > 1e-9;
    });
    /* 先按绝对增减、再按幅度：避免小基数客户靠百分比占满 Top3 */
    const absOf = function (r) { return Math.abs((+r.ecs_vcpu || 0) * r.ecs_vcpu_d / (1 + r.ecs_vcpu_d)); };
    const up = rows.filter(function (r) { return r.ecs_vcpu_d > 0; })
      .sort(function (a, b) { return absOf(b) - absOf(a) || b.ecs_vcpu_d - a.ecs_vcpu_d; }).slice(0, 3);
    const down = rows.filter(function (r) { return r.ecs_vcpu_d < 0; })
      .sort(function (a, b) { return absOf(b) - absOf(a) || a.ecs_vcpu_d - b.ecs_vcpu_d; }).slice(0, 3);
    const line = function (r) {
      const key = S.CUST_SHORT[r.name] || '';
      const absDelta = Math.abs((+r.ecs_vcpu || 0) * r.ecs_vcpu_d / (1 + r.ecs_vcpu_d));
      return '<li>' + (key ? boardChip(key) : '<b>' + esc(r.name) + '</b>')
        + ' <span class="tag ' + (r.ecs_vcpu_d > 0 ? 'green' : 'amber') + '">' + S.fmtPct(r.ecs_vcpu_d) + '</span>'
        + ' <span style="color:var(--ink-3)">' + (r.ecs_vcpu_d < 0 ? '减 ' : '增 ') + esc(uFmt(absDelta)) + ' 核 · 当前 ' + esc(uFmt(r.ecs_vcpu)) + ' 核</span></li>';
    };
    const card = function (title, list, note) {
      return '<div class="card pad"><h4 style="font-size:var(--fs-body);font-weight:700;margin-bottom:6px">' + esc(title) + '</h4>'
        + '<p style="font-size:var(--fs-sub);color:var(--ink-4);margin-bottom:6px">' + esc(note) + '</p>'
        + '<ul class="ul" style="margin:6px 0">' + (list.map(line).join('') || '<li class="dim">本期无变化</li>') + '</ul></div>';
    };
    if (!up.length && !down.length) return '<div class="life-note">ECS 保有量本期无日环比变化。</div>';
    return '<div class="grid insight">'
      + card('ECS 保有量 · 日环比上升', up, '按绝对增减优先、幅度次之，取前三（源字段自带日环比）')
      + card('ECS 保有量 · 日环比下降', down, '按绝对减少量优先、幅度次之，取前三（源字段自带日环比）')
      + '</div>';
  }
  function usagePoolGap(d) {
    const have = {};
    d.rows.forEach(function (r) { if (r.cid) have[String(r.cid)] = 1; });
    const pool = custPool();
    if (!pool.length) return '';
    const miss = pool.filter(function (r) { return r.cid != null && !have[String(r.cid)]; });
    if (!miss.length) return '';
    const gaap = miss.filter(function (r) { return (+r.lmGaap || 0) > 0; });
    const names = (gaap.length ? gaap : miss).slice(0, 8).map(function (r) {
      const key = S.CUST_SHORT[r.name] || '';
      return key ? boardChip(key) : esc(r.name);
    }).join('、');
    return '<div class="life-note">池内 <b>' + miss.length + '</b> 户在明细表无记录（其中 ' + gaap.length
      + ' 户上月 GAAP &gt; 0，属「有收入、明细表无资源保有量」的核对 / 机会对象）：' + names
      + (miss.length > 8 ? ' 等' : '') + '</div>';
  }
  function usageTableRows(q) {
    const d = usageData();
    if (!d) return '';
    const query = String(q || '').trim().toLowerCase();
    const byCid = {};
    custPool().forEach(function (r) { if (r.cid != null) byCid[String(r.cid)] = r; });
    const rows = d.rows.filter(function (r) {
      const p = byCid[String(r.cid)] || {};
      return !query || [r.name, r.gc, p.biz || '', p.area || ''].join(' ').toLowerCase().indexOf(query) >= 0;
    }).sort(function (a, b) {
      return (+b.ecs_vcpu || 0) - (+a.ecs_vcpu || 0) || (+b.oss_tb || 0) - (+a.oss_tb || 0);
    });
    /* 主值 + 选定周期的环比副行；安全 / 大数据没有按客户列，不参与 */
    const cell = function (r, v, sub, k) {
      const n = +v || 0;
      const main = n > 0 ? uFmt(n) + (sub ? '<div class="tsub">' + esc(sub) + '</div>' : '') : '<span class="dim">0</span>';
      const pc = periodCell(r, k);
      if (!pc) return main + '<div class="tsub dim" title="' + esc(resPeriodDef().t + '：两期都有数值才计算') + '">—</div>';
      return main + periodPctHtml(pc);
    };
    const body = rows.map(function (r) {
      const p = byCid[String(r.cid)] || {};
      const key = S.CUST_SHORT[r.name] || '';
      const name = key ? boardChip(key) : '<b style="font-size:var(--fs-sub)">' + esc(r.name) + '</b>';
      const subline = [r.gc || null, p.biz || null].filter(Boolean).join(' · ');
      const cloud = (+r.ack_cpu || 0) + (+r.eci_cpu || 0);
      const cloudSub = [r.ack_cpu > 0 ? 'ECS ' + uFmt(r.ack_cpu) : '', r.eci_cpu > 0 ? 'ECI ' + uFmt(r.eci_cpu) : ''].filter(Boolean).join(' · ');
      return '<tr><td>' + name + (subline ? '<div class="tsub">' + esc(subline) + '</div>' : '')
        + (p.name && p.name !== r.name && !key ? '<div class="tsub">' + esc(p.name) + '</div>' : '') + '</td>'
        + '<td class="num">' + cell(r, r.ecs_vcpu, (+r.ecs_inst || 0) > 0 ? uFmt(r.ecs_inst) + ' 实例' : '', 'ecs') + '</td>'
        + '<td class="num">' + cell(r, r.oss_tb, '', 'oss') + '</td>'
        + '<td class="num">' + cell(r, r.net_cu, (+r.bw95 || 0) > 0 ? '95峰 ' + uFmt(r.bw95) + ' Gbps' : '', 'net') + '</td>'
        + '<td class="num dim" title="明细表没有按客户的用量列">—</td>'
        + '<td class="num">' + cell(r, r.db_cpu, (+r.db_inst || 0) > 0 ? uFmt(r.db_inst) + ' 实例' : '', 'db') + '</td>'
        + '<td class="num">' + cell(r, cloud, cloudSub, 'cloud') + '</td>'
        + '<td class="num dim" title="接口返回该列全为空值">—</td>'
        + '<td class="cu-trendcell">' + trendSpark(r, resTrend) + '<div class="tsub">' + esc(trendCaption(r, resTrend)) + '</div></td></tr>';
    }).join('');
    return body || '<tr><td colspan="9" class="dim" style="text-align:center;padding:20px">无匹配客户</td></tr>';
  }
  function usagePanel() {
    const d = usageData();
    if (!d) {
      return '<div class="sec-h"><h3>云资源用量（七大件）</h3></div>'
        + empty('暂无云资源用量数据', 'FBI 616045「客户资源保有量明细」尚未取回：浏览器登录 FBI 后运行 npm run refresh -- --only custusage。');
    }
    const dateTxt = String(d.dataDate || '');
    const dateShow = dateTxt.length === 8 ? dateTxt.slice(0, 4) + '-' + dateTxt.slice(4, 6) + '-' + dateTxt.slice(6) : (dateTxt || '—');
    const gap = Math.max(0, (+d.expected || d.rows.length) - (+d.captured || d.rows.length));
    return '<div class="sec-h"><h3>云资源用量（七大件）'
      + S.tipIcon('口径：FBI 616045「公共云资源管理看板 · 客户资源保有量明细」，与 devata「资源」页同源；数据日 ' + dateShow
        + '（上游 T+2 更新）。\n\n明细表按客户给七大件里的六类保有量：弹性计算（ECS 核 / 实例）、存储（OSS TB）、网络（网元 CU / 月95峰值 / 公网与专线流量）、数据库（CPU 核 / 实例 / 内存 / 磁盘）、云原生（ACK / ECI 日核数）、大数据（CU / 存储）；「安全」在该表没有按客户列 → 标未覆盖。\n\n环比：每格主值下方是选定周期（周 / 月 / 季度）的环比 % 与绝对增减，来自本地按数据日累积的同一明细表；两期都有数值才计算，缺基数显示「—」。上游明细约保留 30 天，月环比基线通常取近 4 周；季度环比需本地历史累积 ≥90 天。\n\n趋势：每行末尾是选定指标的最近数据日折线（最多 26 期），悬停看逐期数值；不插值。\n\n行覆盖：接口声明 ' + (+d.expected || 0) + ' 户，已采回 ' + (+d.captured || d.rows.length) + ' 户；接口单页固定 10 行且忽略分页参数，同会话约 9~10 次请求后限流，按客户 GC 分区取样 + 多次刷新补齐，未取全的户不臆造。', '云资源用量口径')
      + '</h3><span class="hint">数据日 ' + esc(dateShow) + ' · ' + (+d.captured || d.rows.length) + '/' + (+d.expected || d.rows.length) + ' 户 · ' + esc(resBaseHint(d)) + '</span></div>'
      + '<div class="dt-kstrip pg-kstrip">' + usageKpis(d) + '</div>'
      + '<div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(230px,1fr))">' + usagePieceCards(d.rows) + '</div>'
      + '<div class="sec-h"><h3>环比异动' + S.tipIcon('只取源字段自带的「日环比」（ECS 保有量），按幅度排序取前三，不做任何推算；周 / 月 / 季度环比见下方矩阵。', '环比异动说明') + '</h3></div>'
      + usageMovers(d)
      + '<div class="sec-h"><h3>客户 × 七大件' + S.tipIcon('每格主指标：弹性计算 ECS 核 / 存储 OSS TB / 网络 网元 CU / 数据库 CPU 核 / 云原生 容器日核数；副行给实例数等明细。\n\n主值下方是选定周期（周 / 月 / 季度）的环比 % 与绝对增减；切换周期只改变对比列，不重新取数。「安全性」「大数据」两列在本明细表无按客户数据，固定显示「—」，不当 0 参与合计。\n\n行末「近期趋势」是选定指标的最近数据日折线（默认弹性计算；最多 26 期），悬停看逐期数值。\n\n按 ECS 保有量降序；搜索支持客户名 / GC / 行业 / 地区。', '客户 × 七大件说明') + '</h3></div>'
      + '<div class="card pad" style="padding:12px 14px"><div class="toolbar res-toolbar">'
      + '<input class="ct-search" id="cu-q" aria-label="搜索客户名、GC、行业或地区" placeholder="搜索客户名 / GC / 行业 / 地区…" value="' + esc(usageQuery) + '" style="margin-bottom:0">'
      + resPeriodBar('cu')
      + '<span class="hint">' + esc(resBaseHint(d)) + '</span>'
      + '<span class="cu-hint">← 左右滑动查看全部列</span></div>'
      + '<div class="ctbl-wrap"><table class="ctbl cu-table"><thead><tr><th scope="col">客户</th>'
      + '<th class="num" scope="col">弹性计算(核)</th><th class="num" scope="col">存储(TB)</th><th class="num" scope="col">网络(CU)</th>'
      + '<th class="num" scope="col">安全</th><th class="num" scope="col">数据库(核)</th><th class="num" scope="col">云原生(核)</th>'
      + '<th class="num" scope="col">大数据(CU)</th>'
      + '<th scope="col" title="' + esc(trendHeadTip()) + '">' + esc(trendHead()) + '</th>'
      + '</tr></thead><tbody id="cu-body">' + usageTableRows(usageQuery) + '</tbody></table></div></div>'
      + (gap ? '<div class="life-note"><b>未采集 ' + gap + ' 户</b>：接口限流窗口内未取全（声明 ' + (+d.expected || 0) + ' 户，已采回 ' + (+d.captured || d.rows.length) + ' 户），下次刷新继续补齐；表内合计只统计已采回的户。</div>' : '')
      + usagePoolGap(d)
      + resPeriodNote(d)
      + '<div class="note"><b>口径：</b>七大件 = 弹性计算 / 存储 / 网络 / 安全 / 数据库 / 云原生 / 大数据；本表数字为 FBI 616045 明细表的客户级保有量'
      + '（数据日 ' + esc(dateShow) + '，上游 T+2）。<b>不可相加：</b>ECS 核数与基础设施指标不等价于收入，收入看「客户盘面」的 GAAP 口径。'
      + '<b>未覆盖：</b>安全（明细表无按客户列）、大数据（接口返回全空）。单独一个客户占比过高时，合计会被单户主导，解读请看矩阵而不是只看合计。'
      + '<b>趋势：</b>折线取自本地累积的数据日序列（当前 ' + (+d.trendDays || 0) + ' 期），数据日不足时按实际点数绘制。</div>';
  }

  /* ---------------- D 持续经营 · 资源台账（客户维度周环比 + 下降提醒） ----------------
     周环比 = 当前数据日 vs 7 天前（优先精确 7 天，允许 ±1 天），来自抓取器按数据日累积的
     tools/inbox/cust_usage_cache.json history；两边都有数值才计算，缺基数显示「—」、不推算。
     提醒规则由抓取器写在每行 wowAlert（核心件降幅 ≥1% 且绝对减少达最小单位；网络 ≥10% 且 ≥10 CU），
     刷新时 refresh.js 按「客户 × 数据日」幂等入消息中心；页面只读、不直接发消息。 */
  const WOW_KEYS = ['ecs', 'oss', 'db', 'cloud', 'net'];
  const WOW_DEF = {
    ecs: { t: '弹性计算', u: '核', cur: function (r) { return +r.ecs_vcpu || 0; } },
    oss: { t: '存储', u: 'TB', cur: function (r) { return +r.oss_tb || 0; } },
    db: { t: '数据库', u: '核', cur: function (r) { return +r.db_cpu || 0; } },
    cloud: { t: '云原生', u: '核', cur: function (r) { return (+r.ack_cpu || 0) + (+r.eci_cpu || 0); } },
    net: { t: '网络', u: 'CU', cur: function (r) { return +r.net_cu || 0; } }
  };
  function wowCell(r, k) { return r && r.wow && r.wow[k] && typeof r.wow[k].p === 'number' ? r.wow[k] : null; }
  /* 三期环比（周 / 月 / 季度）：口径与对比日由抓取器按本地 history 计算，页面只读。
     月环比基线受上游明细约 30 天保留期约束；季度环比需本地累积 ≥90 天，缺基线如实显示。 */
  const RES_PERIODS = {
    wow: { id: 'wow', t: '周环比', short: '周', days: 7, field: 'wow', baseKey: 'wowBaseDate', daysKey: 'wowDays', coveredKey: 'wowCovered', hint: '当前数据日 vs 7 天前（允许 ±1 天）' },
    mom: { id: 'mom', t: '月环比', short: '月', days: 30, field: 'mom', baseKey: 'momBaseDate', daysKey: 'momDays', coveredKey: 'momCovered', hint: '当前数据日 vs 30 天前（允许 ±4 天；上游明细仅保留约 30 天）' },
    qoq: { id: 'qoq', t: '季度环比', short: '季', days: 90, field: 'qoq', baseKey: 'qoqBaseDate', daysKey: 'qoqDays', coveredKey: 'qoqCovered', hint: '当前数据日 vs 90 天前（允许 ±10 天）；需本地历史累积 ≥90 天' }
  };
  const RES_PERIOD_IDS = ['wow', 'mom', 'qoq'];
  /* 趋势指标：与矩阵列同名，取值走抓取器输出的 per-row trend 序列 */
  const TREND_DEF = {
    ecs: { t: '弹性计算', u: '核', get: function (r) { return +r.ecs_vcpu || 0; } },
    oss: { t: '存储', u: 'TB', get: function (r) { return +r.oss_tb || 0; } },
    db: { t: '数据库', u: '核', get: function (r) { return +r.db_cpu || 0; } },
    cloud: { t: '云原生', u: '核', get: function (r) { return (+r.ack_cpu || 0) + (+r.eci_cpu || 0); } },
    net: { t: '网络', u: 'CU', get: function (r) { return +r.net_cu || 0; } }
  };
  function resPeriodDef() { return RES_PERIODS[resPeriod] || RES_PERIODS.wow; }
  function periodCell(r, k, pid) {
    const f = (RES_PERIODS[pid] || resPeriodDef()).field;
    return r && r[f] && r[f][k] && typeof r[f][k].p === 'number' ? r[f][k] : null;
  }
  function periodHits(r, pid) {
    const id = pid || resPeriod;
    if (r && r.alerts && Array.isArray(r.alerts[id])) return r.alerts[id];
    return id === 'wow' && Array.isArray(r && r.wowAlert) ? r.wowAlert : [];
  }
  function periodPctHtml(v, withUnit) {
    const cls = v.p > 1e-9 ? 'up' : v.p < -1e-9 ? 'down' : 'flat';
    const d = Math.abs(v.d) > 1e-9 ? ' · ' + (v.d > 0 ? '+' : '') + uFmt(v.d) + (withUnit ? ' ' + withUnit : '') : '';
    return '<div class="tsub rl-wow ' + cls + '">' + S.fmtPct(v.p) + d + '</div>';
  }
  function trendPoints(r, key) {
    const t = r && r.trend;
    if (!t || !Array.isArray(t.d) || !Array.isArray(t[key])) return [];
    const out = [];
    for (let i = 0; i < t.d.length; i += 1) {
      const v = t[key][i];
      if (typeof v === 'number' && isFinite(v)) out.push({ d: String(t.d[i] || ''), v: v });
    }
    return out.slice(-26);
  }
  /* 行内迷你趋势图：SVG 折线 + 末点；首尾对比决定颜色（绿升 / 红降） */
  function trendSpark(r, key) {
    const pts = trendPoints(r, key);
    if (pts.length < 2) return '<span class="dim" title="趋势需 ≥2 个数据日">—</span>';
    const W = 112, H = 26, pad = 3;
    const vals = pts.map(function (p) { return p.v; });
    const min = Math.min.apply(null, vals), max = Math.max.apply(null, vals);
    const span = max - min || 1;
    const px = function (i) { return pad + i * (W - pad * 2) / (pts.length - 1); };
    /* 全平的序列画在中间，贴底会误导成“降到 0” */
    const py = function (v) { return max === min ? H / 2 : H - pad - (v - min) / span * (H - pad * 2); };
    const poly = pts.map(function (p, i) { return px(i).toFixed(1) + ',' + py(p.v).toFixed(1); }).join(' ');
    const last = pts[pts.length - 1], first = pts[0];
    const cls = last.v > first.v ? 'up' : last.v < first.v ? 'down' : 'flat';
    const tip = pts.map(function (p) { return wowDateTxt(p.d) + ' · ' + uFmt(p.v) + ' ' + TREND_DEF[key].u; }).join('\n');
    return '<svg class="cu-spark ' + cls + '" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H
      + '" role="img" aria-label="' + esc(TREND_DEF[key].t + '近期趋势') + '"><title>' + esc(tip) + '</title>'
      + '<polyline points="' + poly + '"></polyline>'
      + '<circle cx="' + px(pts.length - 1).toFixed(1) + '" cy="' + py(last.v).toFixed(1) + '" r="2.2"></circle></svg>';
  }
  function trendCaption(r, key) {
    const pts = trendPoints(r, key);
    if (pts.length < 2) return '待累积';
    const a = wowDateTxt(pts[0].d).slice(5), b = wowDateTxt(pts[pts.length - 1].d).slice(5);
    return pts.length + ' 期 · ' + a + '→' + b;
  }
  function trendHead() { return '近期趋势'; }
  function trendHeadTip() {
    const d = TREND_DEF[resTrend] || TREND_DEF.ecs;
    return '近期趋势 · ' + d.t + '（' + d.u + '），可在工具栏切换指标；悬停折线看逐期数值';
  }
  /* 三期切换器 + 趋势指标选择（两张表共用同一状态） */
  function resPeriodBar(scope) {
    const pid = scope === 'rl' ? 'rl' : 'cu';
    return '<div class="life-pills res-periodbar" role="group" aria-label="环比周期">' + RES_PERIOD_IDS.map(function (id) {
      const def = RES_PERIODS[id];
      return '<button type="button" class="lp-pill' + (id === resPeriod ? ' active' : '') + '" data-' + pid + '-period="' + id
        + '" title="' + esc(def.hint) + '">' + esc(def.t) + '</button>';
    }).join('') + '</div>'
      + '<select class="chip res-trendsel" id="' + pid + '-trend" aria-label="趋势指标">'
      + Object.keys(TREND_DEF).map(function (k) {
        return '<option value="' + k + '"' + (k === resTrend ? ' selected' : '') + '>' + esc('趋势：' + TREND_DEF[k].t) + '</option>';
      }).join('') + '</select>';
  }
  function resBaseHint(d) {
    const def = resPeriodDef();
    const base = d[def.baseKey] || '';
    if (!base) return def.t + ' 待累积';
    return def.t + ' 对比 ' + wowDateTxt(base) + (d[def.daysKey] ? '（' + (+d[def.daysKey]) + ' 天前）' : '');
  }
  function resPeriodNote(d) {
    const def = resPeriodDef();
    const missing = d[def.baseKey] ? '' : '当前还没有该周期的对比数据日，相关格显示「—」。';
    return '<div class="life-note"><b>' + esc(def.t) + '：</b>' + esc(def.hint) + '。' + esc(missing)
      + '切换周期只改变对比列，不改采集口径；缺基数的客户不插值、不推算。</div>';
  }
  function wowHits(r) { return r && Array.isArray(r.wowAlert) ? r.wowAlert : []; }
  /* 台账判定跟随选定周期：升 / 微降只看当前周期，不要拿周环比代替月 / 季 */
  function periodMicroDown(r) {
    return WOW_KEYS.some(function (k) { const v = periodCell(r, k); return v && v.p < -1e-9; });
  }
  function periodAnyUp(r) {
    return WOW_KEYS.some(function (k) { const v = periodCell(r, k); return v && v.p > 1e-9; });
  }
  function wowSeverity(r) {
    return wowHits(r).reduce(function (m, k) { const v = wowCell(r, k); return v ? Math.max(m, Math.abs(v.p)) : m; }, 0);
  }
  function wowDateTxt(v) {
    const s = String(v || '');
    return s.length === 8 ? s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6) : (s || '—');
  }
  function wowPctHtml(v) {
    const cls = v.p > 1e-9 ? 'up' : v.p < -1e-9 ? 'down' : 'flat';
    const d = Math.abs(v.d) > 1e-9 ? ' · ' + (v.d > 0 ? '+' : '') + uFmt(v.d) : '';
    return '<div class="tsub rl-wow ' + cls + '">' + S.fmtPct(v.p) + d + '</div>';
  }
  function resLedgerKpis(d) {
    const rows = d.rows, hits = rows.filter(function (r) { return wowHits(r).length; });
    const def = resPeriodDef();
    const momHits = rows.filter(function (r) { return periodHits(r, 'mom').length; }).length;
    const qoqHits = rows.filter(function (r) { return periodHits(r, 'qoq').length; }).length;
    const k = function (n, l, tip, color) {
      return '<span class="dt-k" tabindex="0" data-tip="' + esc(tip) + '"><b' + (color ? ' style="color:' + color + '"' : '') + '>' + n + '</b>' + esc(l) + '</span>';
    };
    return k(rows.filter(uHasRes).length + ' / ' + rows.length, '台账户数', '已采回客户中任一七大件有保有量的户数 / 已采回户数')
      + k(hits.length + ' 户', '周环比下降', 'ECS / OSS / 数据库 / 云原生任一件降幅 ≥1% 且绝对减少达最小单位；网络需降幅 ≥10% 且 ≥10 CU。只统计有 7 天前基数的客户', hits.length ? '#e11d48' : '')
      + k(d.momBaseDate ? momHits + ' 户' : '待累积', '月环比下降',
        d.momBaseDate ? '同一阈值下的月环比（对比 ' + wowDateTxt(d.momBaseDate) + '）' : '月环比基线待累积：上游明细约保留 30 天，回补 26 天前的数据日即可建立基线', d.momBaseDate && momHits ? '#e11d48' : '')
      + k(d.qoqBaseDate ? qoqHits + ' 户' : '待累积', '季环比下降',
        d.qoqBaseDate ? '同一阈值下的季度环比（对比 ' + wowDateTxt(d.qoqBaseDate) + '）' : '季度环比需本地历史 ≥90 天；上游明细不保留 90 天，靠每天刷新累积', d.qoqBaseDate && qoqHits ? '#e11d48' : '')
      + k(d[def.baseKey] ? wowDateTxt(d[def.baseKey]) : '待累积', '对比数据日 · ' + def.t,
        def.t + '：' + def.hint + '；对比值来自本地按数据日累积的同一明细表')
      + k((+d[def.coveredKey] || 0) + ' / ' + rows.length, def.t + '覆盖', '两期都有数值、可计算' + def.t + '的户数 / 已采回户数；缺基数的户不推算');
  }
  function resLedgerAlerts(d) {
    if (!d.wowBaseDate) {
      return '<div class="life-note"><b>周环比待累积：</b>本地历史还没有 7 天前的数据日。可先回补一天：'
        + '<code>python3 tools/fetch/cust_usage_fetch.py --date &lt;7天前&gt;</code>，之后每天刷新自动累积；'
        + '没有基数的客户不推算、也不会触发提醒。</div>';
    }
    const hits = d.rows.filter(function (r) { return wowHits(r).length; })
      .sort(function (a, b) { return wowSeverity(b) - wowSeverity(a); });
    const momHits = d.momBaseDate ? d.rows.filter(function (r) { return periodHits(r, 'mom').length; }).length : null;
    const qoqHits = d.qoqBaseDate ? d.rows.filter(function (r) { return periodHits(r, 'qoq').length; }).length : null;
    const periodLine = '<div class="life-note">三期对比：周环比' + (d.wowBaseDate ? ' 对比 ' + esc(wowDateTxt(d.wowBaseDate)) + ' 降 ' + hits.length + ' 户' : ' 待累积')
      + ' · 月环比' + (d.momBaseDate ? ' 对比 ' + esc(wowDateTxt(d.momBaseDate)) + ' 降 ' + momHits + ' 户' : ' 待累积')
      + ' · 季环比' + (d.qoqBaseDate ? ' 对比 ' + esc(wowDateTxt(d.qoqBaseDate)) + ' 降 ' + qoqHits + ' 户' : ' 待累积')
      + '。提醒只按周环比推送，月 / 季环比仅台账展示。</div>';
    if (!hits.length) {
      return '<div class="life-note">对比 ' + esc(wowDateTxt(d.wowBaseDate)) + '，本周没有达到提醒阈值的周环比下降；台账仍展示所有件的环比变化。</div>' + periodLine;
    }
    const line = function (r) {
      const key = S.CUST_SHORT[r.name] || '';
      const pieces = wowHits(r).slice().sort(function (a, b) { return Math.abs(wowCell(r, b).p) - Math.abs(wowCell(r, a).p); })
        .map(function (k) { return WOW_DEF[k].t + ' ' + S.fmtPct(wowCell(r, k).p); }).join(' · ');
      return '<li>' + (key ? boardChip(key) : '<b>' + esc(r.name) + '</b>')
        + ' <span class="tag amber">' + wowHits(r).length + ' 件下降</span>'
        + ' <span class="dim">' + esc(pieces) + '</span></li>';
    };
    return '<div class="card pad rl-alert"><h4 style="font-size:var(--fs-body);font-weight:700;margin-bottom:4px">本周周环比下降 · '
      + hits.length + ' 户</h4>'
      + '<p style="font-size:var(--fs-sub);color:var(--ink-4);margin-bottom:6px">按最大降幅排序；完整明细见下方台账。</p>'
      + '<ul class="ul" style="margin:6px 0">' + hits.slice(0, 8).map(line).join('') + '</ul>'
      + (hits.length > 8 ? '<div class="life-note">其余 ' + (hits.length - 8) + ' 户可用「只看提醒下降」筛选查看。</div>' : '')
      + '<div class="life-note">刷新时按「客户 × 数据日」去重推送消息中心（每客户每周一条）；页外分发（钉钉 / AI 表格）取决于 tools/notifier.json 配置。'
      + '阈值：核心件（ECS / OSS / 数据库 / 云原生）周环比降幅 ≥1% 且绝对减少 ≥1 核（OSS ≥0.1 TB）；网络网元 ≥10% 且 ≥10 CU。</div>'
      + periodLine + '</div>';
  }
  function resLedgerFiltered(q) {
    const d = usageData();
    if (!d) return [];
    const query = String(q || '').trim().toLowerCase();
    const byCid = {};
    custPool().forEach(function (r) { if (r.cid != null) byCid[String(r.cid)] = r; });
    return d.rows.filter(function (r) {
      const p = byCid[String(r.cid)] || {};
      if (resLedgerDown && !wowHits(r).length) return false;
      return !query || [r.name, r.gc, p.biz || '', p.area || ''].join(' ').toLowerCase().indexOf(query) >= 0;
    }).sort(function (a, b) {
      return (+b.ecs_vcpu || 0) - (+a.ecs_vcpu || 0) || (+b.oss_tb || 0) - (+a.oss_tb || 0);
    });
  }
  function resLedgerRows(q) {
    const d = usageData();
    if (!d) return '';
    const def = resPeriodDef();
    const byCid = {};
    custPool().forEach(function (r) { if (r.cid != null) byCid[String(r.cid)] = r; });
    const cell = function (r, k) {
      const mdef = WOW_DEF[k], cur = mdef.cur(r), v = periodCell(r, k);
      const main = cur > 0 ? uFmt(cur) : '<span class="dim">0</span>';
      if (!v) {
        return '<td class="num" title="' + esc(def.t + '：对比日没有这户的数值或基数为 0，不推算') + '">'
          + main + '<div class="tsub dim">无基数</div></td>';
      }
      const base = cur - v.d;
      return '<td class="num" title="' + esc('当前 ' + uFmt(cur) + ' ' + mdef.u + ' · ' + def.t + '对比日 ' + uFmt(base) + ' ' + mdef.u) + '">'
        + main + periodPctHtml(v) + '</td>';
    };
    const body = resLedgerFiltered(q).map(function (r) {
      const p = byCid[String(r.cid)] || {};
      const key = S.CUST_SHORT[r.name] || '';
      const name = key ? boardChip(key) : '<b style="font-size:var(--fs-sub)">' + esc(r.name) + '</b>';
      const subline = [r.gc || null, p.biz || null].filter(Boolean).join(' · ');
      const ph = periodHits(r);
      let verdict;
      if (!d[def.baseKey]) verdict = '<span class="tag">' + def.t + '无基数</span>';
      else if (ph.length) verdict = '<span class="tag amber">' + def.short + '降 ' + ph.length + ' 件</span>';
      else if (!periodCell(r, 'ecs') && !periodCell(r, 'oss') && !periodCell(r, 'db') && !periodCell(r, 'cloud') && !periodCell(r, 'net')) {
        verdict = '<span class="tag">' + def.t + '无基数</span>';
      }
      else if (periodMicroDown(r) && periodAnyUp(r)) verdict = '<span class="tag">升 / 微降</span>';
      else if (periodMicroDown(r)) verdict = '<span class="tag">微降</span>';
      else if (periodAnyUp(r)) verdict = '<span class="tag green">升</span>';
      else verdict = '<span class="tag">持平</span>';
      return '<tr><td>' + name + '<div class="tsub">' + esc(subline) + '</div></td>'
        + cell(r, 'ecs') + cell(r, 'oss') + cell(r, 'db') + cell(r, 'cloud') + cell(r, 'net')
        + '<td>' + verdict + '</td>'
        + '<td class="cu-trendcell">' + trendSpark(r, resTrend) + '<div class="tsub">' + esc(trendCaption(r, resTrend)) + '</div></td></tr>';
    }).join('');
    return body || '<tr><td colspan="8" class="dim" style="text-align:center;padding:20px">无匹配客户</td></tr>';
  }
  function resLedgerCount(q) {
    const rows = resLedgerFiltered(q);
    return rows.length + ' 户' + (resLedgerDown ? '（只看提醒下降）' : '');
  }
  function resLedgerPaint() {
    const body = document.getElementById('rl-body');
    if (body) body.innerHTML = resLedgerRows(resLedgerQuery);
    const cnt = document.getElementById('rl-count');
    if (cnt) cnt.textContent = resLedgerCount(resLedgerQuery);
  }
  function resLedgerPanel() {
    const d = usageData();
    if (!d) {
      return '<div class="sec-h"><h3>资源台账（客户 × 七大件 · 周 / 月 / 季度环比）</h3></div>'
        + empty('暂无云资源台账', '先取回 FBI 616045 客户资源保有量明细：npm run refresh -- --only custusage。');
    }
    const dateShow = wowDateTxt(d.dataDate);
    const baseShow = d[resPeriodDef().baseKey] ? wowDateTxt(d[resPeriodDef().baseKey]) : '待累积';
    return '<div class="sec-h"><h3>资源台账（客户 × 七大件 · 周 / 月 / 季度环比）'
      + S.tipIcon('客户维度资源保有量台账：每户给 ECS / OSS / 数据库 / 云原生 / 网络当前值与选定周期（周 / 月 / 季度）的环比，行末折线是该户选定指标的近期趋势。\n\n周环比 = 当前数据日 vs 7 天前（±1 天）；月环比 = vs 30 天前（±4 天，上游明细约保留 30 天，基线通常取近 4 周）；季度环比 = vs 90 天前（±10 天，需本地历史累积 ≥90 天）。三期都来自 FBI 616045 同一明细表，本地按数据日累积；两边都有数值才计算，缺基数 / 基数为 0 显示「无基数」，不插值、不推算。\n\n提醒：按周环比触发（ECS / OSS / 数据库 / 云原生降幅 ≥1% 且绝对减少 ≥1 核（OSS ≥0.1 TB），或网络降幅 ≥10% 且 ≥10 CU）→ 刷新时按「客户 × 数据日」去重推送消息中心，每客户每周一条；页外分发取决于 tools/notifier.json。月 / 季环比仅台账展示，不推送。\n\n趋势：每行折线取自本地累积的数据日序列（最多 26 期），悬停看逐期数值；数据日不足时按实际点数绘制。\n\n覆盖：安全与大数据在本明细表无按客户数据，不纳入台账。', '资源台账口径')
      + '</h3><span class="hint">数据日 ' + esc(dateShow) + ' · ' + esc(resBaseHint(d))
      + ' · ' + (+d.captured || d.rows.length) + '/' + (+d.expected || d.rows.length) + ' 户</span></div>'
      + '<div class="dt-kstrip pg-kstrip">' + resLedgerKpis(d) + '</div>'
      + resLedgerAlerts(d)
      + '<div class="sec-h"><h3>客户资源台账</h3></div>'
      + '<div class="card pad" style="padding:12px 14px"><div class="toolbar res-toolbar">'
      + '<input class="ct-search" id="rl-q" aria-label="搜索客户名、GC、行业或地区" placeholder="搜索客户名 / GC / 行业 / 地区…" value="' + esc(resLedgerQuery) + '" style="margin-bottom:0">'
      + '<label class="life-check"><input id="rl-down" type="checkbox"' + (resLedgerDown ? ' checked' : '') + '> 只看周提醒下降</label>'
      + resPeriodBar('rl')
      + '<span class="hint" id="rl-count">' + esc(resLedgerCount(resLedgerQuery)) + '</span>'
      + '<span class="cu-hint">← 左右滑动查看全部列</span></div>'
      + '<div class="ctbl-wrap"><table class="ctbl cu-table"><thead><tr><th scope="col">客户</th>'
      + '<th class="num" scope="col">弹性计算(核)</th><th class="num" scope="col">存储(TB)</th><th class="num" scope="col">数据库(核)</th>'
      + '<th class="num" scope="col">云原生(核)</th><th class="num" scope="col">网络(CU)</th><th scope="col">' + esc(resPeriodDef().t + '判定') + '</th>'
      + '<th scope="col" title="' + esc(trendHeadTip()) + '">' + esc(trendHead()) + '</th>'
      + '</tr></thead><tbody id="rl-body">' + resLedgerRows(resLedgerQuery) + '</tbody></table></div></div>'
      + resPeriodNote(d)
      + '<div class="note"><b>环比：</b>当前数据日 ' + esc(dateShow) + ' 对比 ' + esc(baseShow)
      + (d[resPeriodDef().daysKey] ? '（' + (+d[resPeriodDef().daysKey]) + ' 天前）' : '') + '；每个指标下方是环比 % 与绝对增减（单位同列）。'
      + '<b>只看周提醒下降：</b>勾选后只保留达到周提醒阈值的客户，微降仍在全量台账中可查。'
      + '<b>提醒：</b>消息中心按客户 × 数据日去重，同一周重复刷新不会重复提醒；触发的是客户级提醒，不替代「云资源用量」的采集覆盖说明。'
      + '<b>趋势：</b>折线取自本地累积的数据日序列（当前 ' + (+d.trendDays || 0) + ' 期），指标可在工具栏切换。'
      + '<b>未覆盖：</b>安全 / 大数据（明细表无按客户数据）。</div>';
  }

  /* ---------------- D 持续经营（默认 Tab，FR-2） ---------------- */
  /* 归类单一来源：战役人工层 meta（seg / qwen·qoder / tn），DataMate 不参与 */
  function custInCardTab(id, key) {
    const meta = S.CUST_META[key] || {};
    if (id === 'ka') return meta.seg === 'KA';
    if (id === 'maas') return meta.seg === 'MaaS 平台类';
    if (id === 'agent') return !!(meta.qwen || meta.qoder);
    return !!meta.tn;
  }
  /* Agent 产品归属标签（千问办公 / Qoder），仅战役层有标记的客户展示 */
  function agentLine(key) {
    const meta = S.CUST_META[key] || {};
    const tags = [];
    if (meta.qwen) tags.push('<span class="tag blue">千问办公</span>');
    if (meta.qoder) tags.push('<span class="tag purple">Qoder</span>');
    return tags.length ? '<div class="tsub biz-agent">Agent 归属：' + tags.join(' ') + '</div>' : '';
  }
  /* ---------------- 客户群聊（客户运营卡）：类型 / 成员 / 群概要 / 客户端深链 ---------------- */
  function dtGroups() { return window.__DT_GROUPS__ || { status: 'unconfigured', groups: {} }; }
  function dtToday() {
    const v = window.__DINGTALK_TODAY__;
    return v && Array.isArray(v.conversations) ? v.conversations : [];
  }
  /* 与页面侧 dingtalk.js / 聚合脚本同一白名单：只放行客户端数值 ID 深链 */
  function dtGroupUrl(link) {
    const s = String(link || '');
    return /^dingtalk:\/\/dingtalkclient\/page\/(?:conversation|singleconversation)\?[a-z]+=[0-9:]+$/.test(s) ? s : '';
  }
  function groupsForCustomer(key) {
    const all = dtGroups().groups || {};
    return Object.keys(all).map(function (id) { return all[id]; })
      .filter(function (g) { return g && (g.custKeys || []).indexOf(key) >= 0; })
      .sort(function (a, b) {
        return (+b.lastMsgAtMs || 0) - (+a.lastMsgAtMs || 0)
          || (+b.lastActiveAtMs || 0) - (+a.lastActiveAtMs || 0)
          || String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN');
      });
  }
  /* 群名/群概要含客户名，演示模式下同样走脱敏词典（人名保持可读） */
  function gText(t) { return S.demoText ? S.demoText(String(t || '')) : String(t || ''); }
  function fmtMin(ms) {
    const n = +ms;
    if (!n) return '';
    const d = new Date(n), p = function (x) { return (x < 10 ? '0' : '') + x; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function talkText(g) {
    const ms = +g.lastMsgAtMs || 0;
    if (ms) return fmtMin(ms) + '（' + S.relAgeMs(ms).text + '）';
    if (g.lastMsgAtFetchedAt) return '暂无消息';
    return '未取到';
  }
  function groupKind(kind) {
    return {
      internal: { t: '内部', c: 'blue' }, external: { t: '外部', c: 'purple' },
      normal: { t: '普通群', c: '' }, unknown: { t: '未标注', c: 'tbd' }
    }[kind] || { t: '未标注', c: 'tbd' };
  }
  function groupPeople(g) {
    const members = (g.members || []).filter(function (m) { return m && m.name; });
    if (members.length) return { list: members, label: '参与人' };
    const conv = dtToday().filter(function (c) { return c.id === g.id; })[0];
    const senders = ((conv && conv.senders) || []).map(function (s) { return { name: s.name, role: '' }; });
    return senders.length ? { list: senders, label: '今日发言人' } : { list: [], label: '参与人' };
  }
  /* 群概要优先级：ops AI 群概要（配置群）→ 当日任务候选 → 窗口内群待办计数；只出概要，不落消息原文 */
  function groupTask(g) {
    const og = (ops().groups || []).filter(function (x) { return x.group === g.name; })[0];
    if (og && og.ai) {
      const todos = (og.ai.todos || []).length;
      if (og.ai.summary || todos) return { label: 'AI 群概要', text: og.ai.summary || '', todos: todos, at: og.lastAt || '' };
    }
    const conv = dtToday().filter(function (c) { return c.id === g.id; })[0];
    if (conv && (conv.tasks || []).length) {
      return {
        label: '今日任务',
        text: conv.tasks.slice(0, 2).map(function (t) { return t.aiTitle || t.title; }).filter(Boolean).join('；'),
        todos: conv.tasks.length, at: (conv.tasks[0] || {}).at || ''
      };
    }
    const todos = (dingtalk().todos || []).filter(function (t) { return t.convId === g.id; });
    if (todos.length) return { label: '群内待办', text: '', todos: todos.length, at: (todos[0] || {}).time || '' };
    return null;
  }
  function memberLabel(m) {
    const role = String(m.role || '');
    const show = /群主|管理员/.test(role) ? ' <span class="gchat-role">' + esc(role) + '</span>' : '';
    return '<span class="gchat-person">' + esc(m.name) + show + '</span>';
  }
  /* ---------------- 客户群聊：右侧明细抽屉 ---------------- */
  const GCHAT = { key: '', filter: 'all' };
  function groupFacet(g) {
    return g.kind === 'internal' ? 'internal' : g.kind === 'external' ? 'external' : 'other';
  }
  function gchatDetail(g) {
    const K = groupKind(g.kind), link = dtGroupUrl(g.link), people = groupPeople(g), ti = groupTask(g);
    const total = g.memberTotal != null ? g.memberTotal : (g.memberCount != null ? g.memberCount : people.list.length);
    const shown = people.list.slice(0, 12);
    const more = Math.max(people.list.length, total) - shown.length;
    const created = ((dingtalk().groups || []).filter(function (x) { return x.id === g.id; })[0] || {}).createdAt;
    const meta = [
      '<span><b>最新对话</b> ' + esc(talkText(g)) + '</span>',
      total ? '<span><b>人数</b> ' + esc(String(total)) + ' 人</span>' : '',
      g.myRole ? '<span><b>我的角色</b> ' + esc(g.myRole) + '</span>' : '',
      created ? '<span><b>创建</b> ' + esc(fmtAt(created)) + '</span>' : ''
    ].filter(Boolean).join('');
    const name = link
      ? '<a class="gdet-name" href="' + esc(S.safeUrl(link)) + '" title="在钉钉中打开该群">' + esc(gText(g.name)) + '</a>'
      : '<span class="gdet-name" title="钉钉索引里没有该群的消息，暂无客户端深链">' + esc(gText(g.name)) + '</span>';
    const open = link
      ? '<a class="gdet-open" href="' + esc(S.safeUrl(link)) + '" title="在钉钉中打开该群">打开钉钉 ↗</a>'
      : '<span class="gdet-open na" title="钉钉索引里没有该群的消息，暂无客户端深链">无深链</span>';
    return '<div class="gdet"><div class="gdet-h">'
      + '<span class="tag ' + esc(K.c) + '">' + esc(K.t) + '</span>' + name + open + '</div>'
      + '<div class="gdet-meta">' + meta + '</div>'
      + '<div class="gdet-people"><b>' + esc(people.label) + '</b> '
      + (shown.length
        ? shown.map(memberLabel).join(' · ') + (more > 0 ? ' <span class="sub">+' + more + ' 人</span>' : '')
        : '<span class="dim">未取到（群成员接口无返回）</span>') + '</div>'
      + (ti
        ? '<div class="gdet-task"><b>' + esc(ti.label) + '</b>' + (ti.text ? ' ' + esc(clipText(gText(ti.text), 240)) : '')
          + (ti.todos ? ' <span class="tag tbd">待办 ' + ti.todos + '</span>' : '')
          + (ti.at ? ' <span class="sub">' + esc(fmtAt(ti.at)) + '</span>' : '') + '</div>'
        : '<div class="gdet-task dim">暂无群概要（未纳入 AI 分析，或窗口内无消息）</div>')
      + '</div>';
  }
  function renderGChat() {
    const dr = document.getElementById('gchat-drawer');
    if (!dr || !GCHAT.key) return;
    const all = groupsForCustomer(GCHAT.key);
    const counts = { all: all.length, internal: 0, external: 0, other: 0 };
    all.forEach(function (g) { counts[groupFacet(g)] += 1; });
    document.getElementById('gchat-title').textContent = gText(GCHAT.key) + ' · 客户群聊 ' + all.length + ' 个';
    document.getElementById('gchat-filters').innerHTML = [
      ['all', '全部', counts.all], ['internal', '内部', counts.internal],
      ['external', '外部', counts.external], ['other', '其他', counts.other]
    ].filter(function (x) { return x[0] === 'all' || x[2]; }).map(function (x) {
      return '<button type="button" class="chip' + (GCHAT.filter === x[0] ? ' active' : '') + '" data-gchat-filter="' + x[0] + '">'
        + esc(x[1]) + ' ' + x[2] + '</button>';
    }).join('') + '<span class="sub">按最新一次对话排序</span>';
    const list = all.filter(function (g) { return GCHAT.filter === 'all' || groupFacet(g) === GCHAT.filter; });
    document.getElementById('gchat-body').innerHTML = list.length
      ? list.map(gchatDetail).join('')
      : '<div class="gdet dim">该分组暂无可核对的群</div>';
  }
  function ensureGChatDrawer() {
    if (document.getElementById('gchat-drawer')) return;
    document.body.insertAdjacentHTML('beforeend',
      '<div class="drawer-mask" id="gchat-mask"></div>'
      + '<aside class="drawer gchat-drawer" id="gchat-drawer" aria-hidden="true">'
      + '<header><b id="gchat-title">客户群聊</b><button type="button" class="chip" id="gchat-close">关闭 ✕</button></header>'
      + '<div class="db"><div class="gchat-filters" id="gchat-filters"></div><div id="gchat-body"></div></div>'
      + '</aside>');
    document.getElementById('gchat-mask').onclick = closeGChat;
    document.getElementById('gchat-close').onclick = closeGChat;
    document.getElementById('gchat-filters').addEventListener('click', function (e) {
      const b = e.target.closest ? e.target.closest('[data-gchat-filter]') : null;
      if (!b) return;
      GCHAT.filter = b.dataset.gchatFilter;
      renderGChat();
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeGChat(); });
  }
  function openGChat(key) {
    if (!key) return;
    ensureGChatDrawer();
    GCHAT.key = key;
    GCHAT.filter = 'all';
    renderGChat();
    document.getElementById('gchat-mask').classList.add('on');
    const dr = document.getElementById('gchat-drawer');
    dr.classList.add('on');
    dr.setAttribute('aria-hidden', 'false');
  }
  function closeGChat() {
    const dr = document.getElementById('gchat-drawer');
    if (!dr || !dr.classList.contains('on')) return;
    document.getElementById('gchat-mask').classList.remove('on');
    dr.classList.remove('on');
    dr.setAttribute('aria-hidden', 'true');
  }
  function initGChatDrawer() {
    ensureGChatDrawer();
    const box = document.getElementById('lifeContent');
    if (!box) return;
    box.addEventListener('click', function (e) {
      const b = e.target.closest ? e.target.closest('[data-gchat-open]') : null;
      if (b) openGChat(b.dataset.gchatOpen);
    });
  }
  function bizGroups(key, gs) {
    if (!gs.length) return '<div class="biz-groups"><b>客户群聊</b> 暂无（群目录未关联该客户）</div>';
    const inN = gs.filter(function (g) { return g.kind === 'internal'; }).length;
    const outN = gs.filter(function (g) { return g.kind === 'external'; }).length;
    const otherN = gs.length - inN - outN;
    const sum = ['内部 ' + inN, '外部 ' + outN, otherN ? '其他 ' + otherN : ''].filter(Boolean).join(' · ');
    const withTask = gs.filter(function (g) { return !!groupTask(g); }).length;
    const newest = gs.reduce(function (m, g) { return Math.max(m, +g.lastMsgAtMs || 0, +g.lastActiveAtMs || 0); }, 0);
    return '<div class="biz-groups"><b>客户群聊</b> 共 ' + gs.length + ' 个 <span class="sub">' + esc(sum) + '</span></div>'
      + '<div class="tsub biz-gchat-last">最新对话 <b>' + (newest ? esc(fmtMin(newest)) + '（' + esc(S.relAgeMs(newest).text) + '）' : '暂无消息记录')
      + '</b></div>'
      + '<div class="toolbar"><button class="chip" data-gchat-open="' + esc(key) + '">群聊明细 →</button>'
      + '<span class="sub">' + withTask + ' 个有群概要 · 右侧展开参与人 / 群概要 / 跳转</span></div>';
  }
  /* 环比异常：|环比| > 100% 或基数 < 1 万时百分比失真 → 显示绝对增减并标注，不参与关注分 */
  function rateAnomaly(p) {
    return Math.abs(+(p.gaapDRate || 0)) > 1 || (+p.lmGaap || 0) < 10000;
  }
  /* 客户级关注信号：全部来自现有快照，与「本周该动」同一套判定；只用于排序，不作为绩效 */
  const SIGNAL_TONE = { contractDue: 'red', ledgerP0: 'red', resourceDrop: 'amber', touchStale: 'amber', crsGap: 'amber', inbound: 'amber', revenueDrop: 'amber' };
  function buildCardSignals() {
    const map = {};
    function note(key, sig, text) {
      if (!key) return;
      const m = map[key] || (map[key] = { counts: {}, notes: {} });
      m.counts[sig] = (m.counts[sig] || 0) + 1;
      if (!m.notes[sig]) m.notes[sig] = text;
    }
    if (S.cap('ppl')) keyedPplRows().forEach(function (r) {
      if (FUNNEL.indexOf(r.projectStageNameCn) < 0 || r.projectStageNameCn === '技术方案') return;
      const left = dueLeft(r.expectedContractDate || '');
      if (left == null) return;
      if (left < 0) note(r.key, 'contractDue', '签约逾期 ' + Math.abs(left) + ' 天');
      else if (left <= 30) note(r.key, 'contractDue', '签约预警 ' + left + ' 天');
    });
    (resourceAlerts() || []).forEach(function (r) { note(r.key, 'resourceDrop', '资源周降 ' + r.wowAlert.length + ' 项'); });
    (crsGaps() || []).forEach(function (g) { note(g.key, 'crsGap', '报备缺口' + (g.model ? ' · ' + g.model : '')); });
    (inboundItems() || []).forEach(function (x) { note(x.key, 'inbound', '来信未立项'); });
    (ledgerActions() || []).forEach(function (a) { if (a.pri === 'P0') note(a.cust, 'ledgerP0', '台账 P0 停滞 ' + a.age + ' 天'); });
    const tIdx = touchIdx();
    Object.keys(profiles()).forEach(function (k) {
      const p = profiles()[k] || {}, gaap = +p.lmGaap || 0;
      const evs = (tIdx[k] || []).filter(function (e) { return !e.future && e.atMs; });
      const last = evs.length ? evs.reduce(function (m, e) { return e.atMs > m ? e.atMs : m; }, 0) : 0;
      if (gaap >= 50000) {
        const days = last ? Math.floor((Date.now() - last) / 86400000) : null;
        if (days == null || days > 21) note(k, 'touchStale', days == null ? '无触达记录' : '触达停滞 ' + days + ' 天');
      }
      if (gaap >= 100000 && (+p.gaapDRate || 0) <= -0.2 && !rateAnomaly(p)) note(k, 'revenueDrop', '日环比 ' + S.fmtPct(+p.gaapDRate || 0));
    });
    const out = {};
    Object.keys(map).forEach(function (k) {
      const m = map[k], sig = {};
      Object.keys(m.counts).forEach(function (s) { sig[s] = m.counts[s]; });
      const att = LM && LM.attentionOf ? LM.attentionOf(sig) : { score: 0, reasons: [] };
      out[k] = {
        score: att.score,
        reasons: att.reasons.map(function (r) {
          return { k: r.k, t: m.counts[r.k] > 1 ? r.t + ' ×' + m.counts[r.k] : r.t, note: m.notes[r.k] || '' };
        })
      };
    });
    return out;
  }
  function bizCard(key, p, idx, rows, sig) {
    const growing = rows.filter(function (r) { return customerKey(r) === key && GROWING.indexOf(r.projectStageNameCn) >= 0; });
    const evs = idx[key] || [];
    const stageTxt = recentStageOf(key, rows, evs);
    const dRate = +(p.gaapDRate || 0);
    const anom = rateAnomaly(p);
    const cls = dRate > 0 ? 'color:#0f9d58' : dRate < 0 ? 'color:#e11d48' : 'color:var(--ink-4)';
    const sign = dRate > 0 ? '↑' : dRate < 0 ? '↓' : '';
    const deltaTxt = anom
      ? (sign ? sign + ' ' : '') + S.wan(Math.abs(+p.gaapD || 0)) + ' 万 · <span class="biz-anom">口径异常</span>'
      : sign + Math.abs(Math.round(dRate * 100)) + '%';
    const growingTxt = growing.length
      ? growing.map(function (r) { return esc(r.projectName || r.projectId || '未命名'); }).join('、')
      : '暂无上量中项目';
    const touchTxt = evs.length
      ? esc(fmtAt(evs[0].at)) + ' · ' + esc(TOUCH_SRC[evs[0].source] || evs[0].source) + ' · ' + esc(evs[0].title) + (evs[0].source === 'file' ? ' · ' + evs[0].count + ' 个文件' : '')
      : '暂无触达记录';
    const fileN = evs.filter(function (e) { return e.source === 'file'; }).length, evN = evs.length - fileN;
    const touchSum = (evN ? evN + ' 条触达' + (fileN ? ' + ' : '') : '') + (fileN ? fileN + ' 个文件目录' : '');
    const sigs = (sig && sig.reasons) || [], shown = sigs.slice(0, 3), rest = sigs.slice(3);
    const sigHtml = shown.map(function (x) {
      return '<span class="tag ' + (SIGNAL_TONE[x.k] || '') + ' biz-sig" title="' + esc(x.note || x.t) + '">' + esc(x.t) + '</span>';
    }).join('') + (rest.length ? '<span class="tag biz-sig" title="' + esc(rest.map(function (x) { return x.t; }).join(' · ')) + '">+' + rest.length + '</span>' : '');
    return '<div class="card pad biz-card" data-biz-card="' + esc(key) + '"><div class="biz-head"><div class="biz-name">' + custButton(key)
      + '<span class="tag">' + esc((p.gc || 'GC?') + ' · ' + ((p.value || {}).layerLabel || '未分层')) + '</span></div>'
      + '<div class="biz-gaap"><b>' + S.wan(p.lmGaap) + ' 万</b><small>环比 <span style="' + cls + '">' + deltaTxt + '</span></small></div></div>'
      + (sigHtml ? '<div class="biz-sigs">' + sigHtml + '</div>' : '')
      + '<div class="biz-exp"><button class="chip" data-biz-toggle="' + esc(key) + '">展开详情 ▾</button></div>'
      + '<div class="biz-more" hidden>'
      + (rest.length ? '<div class="biz-sigs">' + rest.map(function (x) { return '<span class="tag ' + (SIGNAL_TONE[x.k] || '') + ' biz-sig" title="' + esc(x.note || x.t) + '">' + esc(x.t) + (x.note ? ' · ' + esc(x.note) : '') + '</span>'; }).join('') + '</div>' : '')
      + '<div class="tsub">上量中（' + growing.length + '）：' + growingTxt + '</div>'
      + agentLine(key)
      + '<div class="biz-touch"><b>最近触达</b> ' + touchTxt + (stageTxt ? ' · <span class="tag green">' + esc(stageTxt) + '</span>' : '') + '</div>'
      + (evs.length ? '<div class="toolbar"><button class="chip" data-touch-toggle="' + esc(key) + '">触达时间轴 ▾</button><span class="sub">' + touchSum + '</span></div><div class="touch-list" id="touch-' + esc(key) + '" hidden>' + evs.map(touchLine).join('') + '</div>' : '')
      + (window.__DT_GROUPS__ ? bizGroups(key, groupsForCustomer(key)) : '')
      + '</div></div>';
  }
  function renderCardTabs(all) {
    return '<div class="tabs life-ctabs">' + CARD_TABS.map(function (t) {
      const n = all.filter(function (x) { return custInCardTab(t.id, x.key); }).length;
      return '<button class="tabbtn' + (t.id === cardTab ? ' active' : '') + '" data-card-tab="' + t.id + '" title="' + esc(t.hint) + '">' + esc(t.t) + '<span class="c">' + n + '</span></button>';
    }).join('') + '</div>';
  }
  function cardTabEmpty() {
    const t = CARD_TABS.filter(function (x) { return x.id === cardTab; })[0] || { t: '客户' };
    if (!Object.keys(S.CUST_META || {}).length) {
      return empty(t.t + ' 暂无客户', '战役人工层未配置（tools/campaign.json 维护后会自动带上）。');
    }
    const label = { ka: 'KA', agent: 'Agent（qwen / qoder 标记）', maas: 'MaaS 平台类', nu: '拓新（tn 标记）' }[cardTab] || cardTab;
    return empty(t.t + ' 暂无客户', '战役人工层没有标为「' + label + '」的客户。');
  }
  /* D 阶段四个入口：客户组合 / 客户台账 / 资源 / MaaS 报备。
   * 客户组合与资源内部用视图 pills（第 3 级），不再出现第三条 Tab 条；
   * growTab 仍保留旧值（board / card / usage / resledger），旧链接与状态不受影响。 */
  function growEntryOf(tab) {
    if (tab === 'card') return 'board';
    if (tab === 'resledger') return 'usage';
    return tab;
  }
  function lifePills(items, cur) {
    return '<div class="life-pills" role="group">' + items.map(function (x) {
      return '<button type="button" class="lp-pill' + (x.id === cur ? ' active' : '') + '" data-life-sub="grow:' + x.id + '"'
        + (x.hint ? ' title="' + esc(x.hint) + '"' : '') + '>' + esc(x.t)
        + (x.n != null ? '<span class="c">' + x.n + '</span>' : '') + '</button>';
    }).join('') + '</div>';
  }
  function portfolioPanel() {
    return '<div class="sec-h"><h3>客户盘面' + S.tipIcon('名下客户盘面的经营视图：分层结构、战役榜单与重点关注项。GAAP 为 devata 客户池口径；分层与战役口径来自 tools/campaign.json（战役人工层）。点击客户名查看鲲鹏 + 企典画像。', '客户盘面说明') + '</h3>'
      + '<button type="button" class="lp-pill" data-grow-card title="回到客户运营卡：按关注分或金额排的客户卡">客户运营卡 →</button></div>' + boardHtml();
  }
  function cardPanel(all, items, idx, rows, unprofiled, uncat) {
    const sigMap = cardSigMap;
    return '<div class="life-cardbar"><h3 class="life-cardbar-t">客户运营卡' + S.tipIcon('四类口径全部取战役人工层 tools/campaign.json（随刷新写入 data/campaign.js）：KA = seg「KA」；Agent = qwen / qoder 产品标记（千问办公 · Qoder / QoderCN）；MaaS 平台 = seg「MaaS 平台类」；拓新 = tn 名单标记。卡内含分层 / GAAP / 上量项目 / Agent 归属 / 最近触达；点击客户名打开画像抽屉，展开查看触达时间轴（「本地文件」一行可再展开该目录的文件明细）', '客户运营卡说明') + '</h3>'
      + '<div class="life-pills">'
      + '<button type="button" class="lp-pill' + (cardSort === 'score' ? ' active' : '') + '" data-card-sort="score" title="关注分降序：签约逾期 / 资源周降 / 触达停滞 / 台账 P0 等风险优先">推荐排序</button>'
      + '<button type="button" class="lp-pill' + (cardSort === 'gaap' ? ' active' : '') + '" data-card-sort="gaap" title="按上月 GAAP 降序（原有心智）">按金额</button>'
      + '</div><button type="button" class="lp-pill" data-grow-board title="组合视图：分层 / 战役 / 关注 / 明细 / 客户池读数条">组合视图 →</button></div>'
      + renderCardTabs(all)
      + (unprofiled.length ? '<div class="life-note">名单内未建画像：' + unprofiled.map(esc).join('、') + '（无客户池数据，暂不成卡）</div>' : '')
      + '<div class="grid biz-grid">' + (items.length ? items.map(function (x) { return bizCard(x.key, x.p, idx, rows, sigMap[x.key]); }).join('') : cardTabEmpty()) + '</div>'
      + (uncat && uncat.items.length ? '<div class="sec-h"><h3>其他有客户群客户'
        + S.tipIcon('未纳入战役四类口径（KA / Agent / MaaS 平台 / 拓新），但在 data/dingtalk.json 里已关联钉钉客户群；按上月 GAAP 降序单独成组，避免客户群漏看。', '其他有客户群客户说明')
        + '</h3><button class="chip" data-uncat-toggle>' + (uncatOpen ? '收起 ▴' : '展开 ' + uncat.items.length + ' 户 ▾') + '</button></div>'
        + (uncatOpen ? '<div class="grid biz-grid">' + uncat.items.map(function (x) { return bizCard(x.key, x.p, idx, rows, sigMap[x.key]); }).join('') + '</div>'
          : '<div class="life-note">未纳入四类口径但有客户群的客户 ' + uncat.items.length + ' 户，默认收起；展开后与上方卡片同构。</div>') : '');
  }
  /* 关注分索引：一次整页渲染只算一次，客户卡排序与信号标签共用 */
  let cardSigMap = {};
  function maasPanel() {
    return '<div class="sec-h"><h3>MaaS 资源报备</h3><span class="hint">CRS 百炼（SFM）报备单 · 本机草稿队列</span></div>'
      + '<details class="life-scope"><summary>口径与操作边界</summary>'
      + '<p><b>口径：</b>CRS 百炼（SFM）报备单台账 ＋ 群里大模型资源诉求对齐；缺口＝客户提了额度但没有有效报备单（被拒 / 已取消同样算缺口）。</p>'
      + '<p><b>数据：</b>inbox <code>tools/inbox/crs_reports.json</code> 由 Qoder 宿主调 crs_demand_mcp 产出（本机自持 token 被 CRS 拒 403），本站只做归一，不自动拉取。</p>'
      + '<p><b>写操作：</b>缺口 / 回复侧只自动建草稿；草稿补齐后人工确认入队，由 Qoder 宿主按提示词执行 validate → 建单 → 提交并回写结果。扩容续报同理：台账里对已生效的单子点「翻倍续报」只生成草稿。页面不直连 CRS、不自动提交、不撤回 / 不取消报备单。</p>'
      + '</details>'
      + renderCrs();
  }
  function renderGrow() {
    const rows = ppl().rows || [], idx = touchIdx();
    cardSigMap = buildCardSignals();
    const all = Object.keys(profiles()).map(function (key) { return { key: key, p: profiles()[key] }; });
    const items = all.filter(function (x) { return custInCardTab(cardTab, x.key); })
      .sort(function (a, b) {
        const ma = S.CUST_META[a.key] || {}, mb = S.CUST_META[b.key] || {};
        const sa = (cardSigMap[a.key] || {}).score || 0, sb = (cardSigMap[b.key] || {}).score || 0;
        if (cardSort === 'score' && sb !== sa) return sb - sa;
        if (cardTab === 'agent' && cardSort === 'score') return (+mb.agentW || 0) - (+ma.agentW || 0) || (+b.p.lmGaap || 0) - (+a.p.lmGaap || 0);
        if (cardTab === 'maas' && cardSort === 'score') return (+mb.maasW || 0) - (+ma.maasW || 0) || (+b.p.lmGaap || 0) - (+a.p.lmGaap || 0);
        return (+b.p.lmGaap || 0) - (+a.p.lmGaap || 0);
      });
    /* 本 Tab 名单内但无客户池画像的客户（如拓新名单池外对象）：不成卡，一行注记防止榜上无名 */
    const unprofiled = Object.keys(S.CUST_META || {}).filter(function (k) { return custInCardTab(cardTab, k) && !profiles()[k]; });
    /* 有客户群但未纳入战役四类的客户：单独成组，保证「每个客户」都能在经营卡里看到群聊 */
    const categorized = {};
    Object.keys(S.CUST_META || {}).forEach(function (k) {
      if (CARD_TABS.some(function (t) { return custInCardTab(t.id, k); })) categorized[k] = 1;
    });
    const uncatItems = window.__DT_GROUPS__ ? all.filter(function (x) {
      return !categorized[x.key] && groupsForCustomer(x.key).length;
    }).sort(function (a, b) { return (+b.p.lmGaap || 0) - (+a.p.lmGaap || 0); }) : [];
    const uncat = { items: uncatItems };

    const blocks = [];
    if (S.cap('cust')) {
      const isCard = growTab === 'card';
      blocks.push({
        id: 'board', t: '客户运营', n: custPool().length,
        hint: '客户运营卡：KA / Agent / MaaS 平台 / 拓新；组合视图：分层 / 战役 / 关注 / 明细',
        html: isCard ? cardPanel(all, items, idx, rows, unprofiled, uncat) : portfolioPanel()
      });
    }
    if (ldOn()) blocks.push({
      id: 'ledger', t: '客户台账', n: (ldData().people || []).length, hint: '团队台账逐人研判：AI 分析 / Action 建议 / 客户与客户群关联',
      html: renderLedger()
    });
    if (usageOn()) blocks.push({
      id: 'usage', t: '资源', n: (+usageData().wowAlerted || 0),
      hint: '保有量（七大件）+ 周 / 月 / 季度环比台账 + 逐户趋势 + 下降提醒',
      html: lifePills([
        { id: 'usage', t: '保有量', n: usageData().rows.length, hint: '客户 × 七大件资源保有量（FBI 616045，数据日 T+2）· 周/月/季度环比 + 趋势' },
        { id: 'resledger', t: '环比台账', n: (+usageData().wowAlerted || 0), hint: '客户维度七大件台账：周 / 月 / 季度环比 + 逐户趋势 + 周下降提醒（按客户 × 数据日去重）' }
      ], growTab === 'resledger' ? 'resledger' : 'usage')
        + (growTab === 'resledger' ? resLedgerPanel() : usagePanel())
    });
    if (S.cap('crs')) blocks.push({
      id: 'maas', t: 'MaaS 报备', n: crsPlans().length, hint: 'CRS 百炼报备单台账 ＋ 缺口草稿与宿主任务队列 ＋ 扩容续报（原单翻倍）',
      html: maasPanel()
    });
    if (!blocks.length) return '';
    const entry = growEntryOf(growTab);
    const cur = blocks.some(function (b) { return b.id === entry; }) ? entry : blocks[0].id;
    return subTabs('grow', blocks, cur) + blocks.filter(function (b) { return b.id === cur; })[0].html;
  }

  /* ---------------- D 持续经营 · 客户台账（团队台账 → 每人研判与 Action） ---------------- */
  const LD_FILTERS = [
    { id: 'all', t: '在办' }, { id: 'risk', t: '停滞 / 积压' },
    { id: 'pending', t: '待确认' }, { id: 'confirmed', t: '已确认' }, { id: 'closed', t: '已关闭' }
  ];
  /* 台账屏蔽名单：这两人只在别人分表的「协同人」列出现、没有自己的台账分表，
   * 历史上各被误归属 1 条事项并因此成卡；整体不进客户台账（人物卡 / 事项 / 协作人 / 成员维度同步剔除），
   * 数据快照不动，刷新后仍然生效。 */
  const LD_HIDDEN = ['思乎', '高旻旻'];
  let ldFiltered = null;
  function ldData() {
    const d = window.__CUSTOMER_LEDGER__;
    if (!d || !Array.isArray(d.items) || !d.items.length) return null;
    if (!LD_HIDDEN.length) return d;
    if (ldFiltered && ldFiltered.src === d) return ldFiltered.out;
    const hide = {};
    LD_HIDDEN.forEach(function (n) { hide[n] = 1; });
    const items = d.items.filter(function (it) { return !hide[it.owner]; }).map(function (it) {
      if (!it.crossOwners) return it;
      const co = String(it.crossOwners).split(/[,，]/).map(function (x) { return x.trim(); })
        .filter(function (x) { return x && !hide[x]; });
      return Object.assign({}, it, { crossOwners: co.join(',') });
    });
    const people = (d.people || []).filter(function (p) { return !hide[p.name]; });
    const out = Object.assign({}, d, { items: items, people: people });
    ldFiltered = { src: d, out: out };
    return out;
  }
  function ldGroups() { return dingtalk().groups || []; }
  function ldOn() {
    /* 快照存在即渲染（首次 refresh 前 _caps 可能还没物化）；显式关闭仍然隐藏 */
    return S.capState('ledger') !== 'disabled' && !!ldData();
  }
  function ldMeta(name, d) {
    const L = d || ldData();
    return ((L && L.customers) || []).filter(function (c) { return c.name === name; })[0] || { name: name };
  }
  const LD_PKEY = {};
  function ldProfileKey(name) {
    if (LD_PKEY[name] !== undefined) return LD_PKEY[name];
    const P = profiles();
    if (P[name]) return (LD_PKEY[name] = name);
    const meta = ldMeta(name);
    const keys = Object.keys(P);
    const cands = [].concat(meta.aliases || [], meta.groupKeys || []);
    for (let i = 0; i < cands.length; i++) if (P[cands[i]]) return (LD_PKEY[name] = cands[i]);
    for (let i = 0; i < cands.length; i++) {
      const a = String(cands[i] || '');
      if (a.length < 2) continue;
      const hit = keys.filter(function (k) { return k.indexOf(a) >= 0 || a.indexOf(k) >= 0; })[0];
      if (hit) return (LD_PKEY[name] = hit);
    }
    return (LD_PKEY[name] = '');
  }
  function ldCust(name) {
    const key = ldProfileKey(name);
    if (key && S.custOpenable(key)) return S.atom.custChip(key, { label: name });
    return '<span class="cchip na" title="客户池未接入该客户画像">' + esc(name) + '</span>';
  }
  /* 钉钉台账的 ?q 是按群名 / custKeys 子串过滤，客户正式名不一定出现在每组群名里
   * （如「广州安昂」4 个群只有 1 个带正式名，其余只用「安昂」）。
   * 在「正式名 + 别名 + 命中群 custKeys」里选能覆盖最多客户群的种子，保证深链落到全部客户群。 */
  function ldGroupSeed(name, gs) {
    const meta = ldMeta(name);
    const cands = [name].concat(meta.aliases || [], meta.groupKeys || []);
    gs.groups.forEach(function (g) { cands.push.apply(cands, g.custKeys || []); });
    let best = name, bestN = -1;
    cands.forEach(function (c) {
      const q = String(c || '').toLowerCase();
      if (!q) return;
      const n = gs.groups.filter(function (g) {
        return ((g.name || '') + ' ' + (g.custKeys || []).join(' ')).toLowerCase().indexOf(q) >= 0;
      }).length;
      if (n > bestN || (n === bestN && c === name)) { best = c; bestN = n; }
    });
    return best;
  }
  function ldGroup(name) {
    const M = window.OW_LEDGER_MODEL;
    const gs = M.groupSummary(ldMeta(name), ldGroups());
    if (!gs.count) return '<span class="ld-glink na" title="钉钉群列表里没有匹配到该客户的群">无客户群</span>';
    const names = gs.groups.map(function (g) { return g.name || ''; }).join(' / ');
    const txt = gs.count === 1 ? M.clip(gs.groups[0].name, 18) : '客户群 ' + gs.count;
    return '<a class="ld-glink" href="dingtalk.html?q=' + encodeURIComponent(ldGroupSeed(name, gs))
      + '#ledger" title="' + esc(names) + '">' + esc(txt) + '</a>';
  }
  function ldLevel(cls) { return cls === 'green' ? '#0f9d58' : cls === 'amber' ? '#d97706' : '#e11d48'; }
  function ldTag(level) { return '<span class="tag ' + level.cls + '">' + esc(level.t) + '</span>'; }
  function ldStatus(it) {
    return '<span class="ld-st st-' + it.status + '">' + esc(it.statusRaw) + '</span>';
  }
  function ldDays(it) {
    if (it.closed) return '<span class="dim">—</span>';
    const cls = it.critical ? 'red' : (it.stalled || it.backlog) ? 'amber' : it.stagnationDays >= 4 ? 'watch' : 'green';
    return '<span class="ld-days ' + cls + '">' + it.stagnationDays + ' 天</span>';
  }
  function ldDept(name) {
    const t = window.__TEAM__;
    const p = ((t && t.people) || []).filter(function (x) { return x.name === name; })[0];
    return p && p.dept ? p.dept : '';
  }
  function ldAvatar(name) { return '<span class="ld-avatar">' + esc(String(name || '?').slice(0, 1)) + '</span>'; }
  function ldPersonSub(p) {
    const bits = [];
    if (p.role) bits.push(p.role);
    bits.push(p.scope === 'team' ? '全队 ' + p.stats.open + ' 项在办 / ' + p.stats.customers + ' 户'
      : p.stats.open + ' 项在办 / ' + p.stats.customers + ' 户');
    const dept = ldDept(p.name);
    if (dept) bits.push(dept);
    if (p.empId) bits.push('工号 ' + p.empId);
    return bits.join(' · ');
  }
  function ldOverview() {
    const M = window.OW_LEDGER_MODEL;
    const d = ldData();
    if (!M || !d) return null;
    return M.overview(d, { now: Date.now(), groups: ldGroups() });
  }

  function ldNote(d) {
    return '<details class="life-scope"><summary>台账口径与数据（' + d.items.length + ' 条事项 · ' + d.people.length + ' 人 · ' + d.customers.length + ' 户）</summary>'
      + '<p><b>台账口径：</b>「已确认」视为对外承诺，停滞 ≥7 天预警、≥14 天标红；'
      + '「待确认 / 已采集」是证据层，按积压 ≥14 天判断。两者分开看，避免低成熟度台账把所有人一起判成高危。</p>'
      + '<p><b>数据：</b>' + esc(d.source || '钉钉电子表格 · 客户台账') + ' · 更新于 '
      + esc(String(d.fetchedAt || '').replace('T', ' ').slice(0, 16))
      + '；仅本机快照，不入仓库。'
      + (d.note ? '<br><b style="color:#d97706">降级：</b>' + esc(d.note) : '') + '</p>'
      + '<p><b>AI 研判：</b>基于台账事实的可解释规则推导（负荷 / 节奏 / 成熟度 / 集中度 / 协同），不调用外部模型；'
      + '分数 0–100 只用于排序与找风险，不是绩效评价。</p></details>';
  }
  function ldKpis(ov) {
    const k = ov.kpis;
    return '<div class="dt-kstrip pg-kstrip ld-kpis">'
      + kpi(k.total, '在办事项', '已关闭 ' + k.closed + ' 项')
      + kpi(k.customers, '覆盖客户', k.people + ' 位成员')
      + kpi(k.stalled, '承诺停滞', k.critical + ' 项 ≥14 天', k.stalled ? '#e11d48' : '#0f9d58')
      + kpi(k.unverified, '待补事实', k.backlog + ' 项积压 ≥14 天', k.backlog ? '#d97706' : null)
      + kpi(k.unassigned, '未指派责任人', '跨客户协同最易掉球', k.unassigned ? '#d97706' : null)
      + kpi(k.active7, '7 天内有进展', '含证据层事项') + '</div>';
  }
  function ldPri(p) { return '<span class="ld-pri ' + String(p || 'P2').toLowerCase() + '">' + esc(p || 'P2') + '</span>'; }
  function ldActionRow(a, withWhy) {
    return '<div class="ld-act">' + ldPri(a.pri)
      + '<div class="ld-act-i"><b>' + esc(a.title) + '</b>'
      + '<div class="ld-act-m">' + (a.cust ? '<span>' + esc(a.cust) + '</span>' : '')
      + (a.kind ? '<span class="ld-kind ' + (a.committed ? 'c' : 'e') + '">' + esc(a.kind) + '</span>' : '')
      + (a.age ? '<span>' + a.age + ' 天无更新</span>' : '') + (a.why && withWhy ? '<span>' + esc(a.why) + '</span>' : '') + '</div>'
      + (a.act ? '<div class="ld-act-do">→ ' + esc(a.act) + '</div>' : '') + '</div>'
      + (a.owner ? '<button class="ld-linkbtn" data-ledger-person="' + esc(a.owner) + '">看研判</button>' : '') + '</div>';
  }
  function ldTeamActions(ov) {
    return '<div class="card pad ld-panel"><div class="ld-ph"><h4>团队 Action 清单</h4>'
      + '<span class="sub">承诺停滞优先 · 先处理停得最久的</span></div>'
      + (ov.teamActions.length ? ov.teamActions.map(function (a) { return ldActionRow(a, false); }).join('')
        : '<div class="dim ld-pad">没有需要立刻止血的事项。</div>') + '</div>';
  }
  function ldPeopleCards(ov) {
    const teamP = ov.people.filter(function (x) { return x.scope === 'team'; })[0];
    const list = ov.people.filter(function (x) { return x.scope !== 'team'; })
      .sort(function (a, b) { return a.score - b.score || b.stats.open - a.stats.open; });
    const teamBar = teamP
      ? '<div class="ld-teambar"><b>团队视角</b><span>' + teamP.stats.open + ' 在办 / ' + teamP.stats.stalled + ' 承诺停滞 / '
        + teamP.stats.backlog + ' 事实积压 · 推进分 ' + teamP.score + '</span>'
        + '<button class="ld-linkbtn" data-ledger-person="' + esc(teamP.name) + '">看团队研判 →</button></div>'
      : '';
    return teamBar + '<div class="grid ld-people">' + list.map(function (p) {
      const s = p.stats;
      const team = p.scope === 'team';
      const top = p.actions[0];
      return '<div class="card pad ld-person lv-' + p.level.cls + '">'
        + '<div class="ld-pc-h">' + ldAvatar(p.name) + '<div class="ld-pc-n"><b>' + esc(p.name)
        + (team ? ' <span class="ld-teamflag">团队视角</span>' : '') + '</b><small>' + esc(ldPersonSub(p)) + '</small></div>'
        + ldTag(p.level) + '</div>'
        + '<div class="ld-meter" title="推进健康分 ' + p.score + ' / 100"><i class="' + p.level.cls + '" style="width:' + p.score + '%"></i></div>'
        + '<p class="ld-pc-hl">' + esc(p.headline) + '</p>'
        + '<div class="ld-pc-nums"><span><b>' + s.open + '</b> 在办</span><span class="' + (s.stalled ? 'warn' : '') + '"><b>' + s.stalled + '</b> 承诺停滞</span>'
        + '<span class="' + (s.backlog ? 'warn' : '') + '"><b>' + s.backlog + '</b> 事实积压</span></div>'
        + '<div class="ld-pc-f"><span class="ld-pc-s">' + p.score + ' 分</span>'
        + (top ? '<span class="ld-pc-top">' + esc(top.pri) + ' · ' + esc(top.title) + '</span>' : '')
        + '<button class="ld-linkbtn" data-ledger-person="' + esc(p.name) + '">查看研判 →</button></div></div>';
    }).join('') + '</div>';
  }
  function ldMatrixRows(rows) {
    return rows.map(function (c) {
      return '<tr><td>' + ldCust(c.name) + '</td>'
        + '<td class="ld-ow">' + (c.owners.length ? c.owners.map(function (o) {
          return '<button class="ld-owner" data-ledger-person="' + esc(o) + '">' + esc(o) + '</button>';
        }).join('') : '<span class="dim">未指派</span>') + '</td>'
        + '<td class="num">' + c.total + '</td>'
        + '<td class="num">' + (c.stalled ? '<b class="ld-num-red">' + c.stalled + '</b>' : '0') + '</td>'
        + '<td class="num">' + c.unverified + '</td>'
        + '<td class="dim">' + esc(c.lastProgressDate || '—') + '</td>'
        + '<td>' + ldGroup(c.name) + '</td>'
        + '<td><button class="ld-linkbtn" data-ledger-cust="' + esc(c.name) + '">看事项</button></td></tr>';
    }).join('');
  }
  function ldMatrixRowsFiltered(ov) {
    const q = ldMatrixQ.toLowerCase();
    const rows = ov.customers.slice().sort(function (a, b) { return b.stalled - a.stalled || b.total - a.total; })
      .filter(function (c) { return !q || (c.name + ' ' + c.owners.join(' ')).toLowerCase().indexOf(q) >= 0; });
    return { rows: rows, show: ldExpand ? rows : rows.slice(0, 12) };
  }
  function ldMatrix(ov) {
    const f = ldMatrixRowsFiltered(ov);
    return '<div class="card pad ld-panel"><div class="ld-ph"><h4>客户 × 责任人</h4>'
      + '<span class="sub">按承诺停滞排序 · 客户名可开画像，客户群直达钉钉台账</span>'
      + '<input class="ld-search" data-ledger-matrix-q placeholder="搜客户 / 责任人…" value="' + esc(ldMatrixQ) + '" aria-label="搜索客户或责任人"></div>'
      + (f.rows.length ? '<div class="ctbl-wrap ld-tblwrap"><table class="ctbl ld-matrix"><thead><tr><th scope="col">客户</th><th scope="col">责任人</th>'
        + '<th class="num" scope="col">在办</th><th class="num" scope="col">承诺停滞</th><th class="num" scope="col">待补事实</th>'
        + '<th scope="col">最近进展</th><th scope="col">客户群</th><th scope="col"></th></tr></thead>'
        + '<tbody id="ld-matrix-body">' + ldMatrixRows(f.show) + '</tbody></table></div>'
        : '<div class="dim ld-pad">没有匹配的客户。</div>')
      + (f.rows.length > 12 ? '<div class="ld-more"><button class="chip" data-ledger-expand="1">'
        + (ldExpand ? '收起，只看 TOP12' : '展开全部 ' + f.rows.length + ' 户') + '</button></div>' : '')
      + '</div>';
  }
  function ldOverviewHtml(ov) {
    return ldKpis(ov) + ldTeamActions(ov)
      + '<div class="sec-h ld-sec-h"><h3>成员推进看板' + S.tipIcon('按推进健康分升序：风险高的人排前面。团队负责人卡统计全队台账，其余人只看自己名下事项。', '成员看板说明') + '</h3>'
      + '<span class="sub">点任意成员进入员工维度，看 AI 研判与 Action</span></div>'
      + ldPeopleCards(ov) + '<div class="sec-h ld-sec-h"><h3>客户矩阵</h3></div>' + ldMatrix(ov);
  }

  function ldMemberBar(ov) {
    return '<div class="ld-members" role="tablist" aria-label="成员">' + ov.people.map(function (p) {
      return '<button class="ld-member ' + p.level.cls + (p.name === ldPerson ? ' active' : '') + '" data-ledger-person="' + esc(p.name) + '">'
        + '<span class="dot"></span>' + esc(p.name) + '<span class="sc">' + p.score + '</span></button>';
    }).join('') + '</div>';
  }
  function ldSignals(p) {
    return '<div class="ld-signals">' + p.signals.map(function (s) {
      return '<span class="ld-sig ' + s.cls + '" title="' + esc(s.tip) + '"><b>' + esc(s.k) + '</b>' + esc(s.v) + '</span>';
    }).join('') + '</div>';
  }
  function ldHero(p) {
    const c = ldLevel(p.level.cls);
    const team = p.scope === 'team';
    return '<div class="card pad ld-hero lv-' + p.level.cls + '">'
      + '<div class="ld-ring" style="background:conic-gradient(' + c + ' ' + p.score + '%, var(--line-2) 0)">'
      + '<span><b>' + p.score + '</b><small>推进分</small></span></div>'
      + '<div class="ld-hero-main"><div class="ld-hero-h"><h3>' + esc(p.name) + '</h3>' + ldTag(p.level)
      + (team ? '<span class="ld-teamflag">团队视角</span>' : '') + '</div>'
      + '<div class="ld-role">' + esc(ldPersonSub(p)) + '</div>'
      + '<p class="ld-hl">' + esc(p.headline) + '</p>' + ldSignals(p) + '</div></div>';
  }
  function ldBreakRow(k, v, rate, color, tip) {
    const w = Math.round(Math.max(0, Math.min(1, rate || 0)) * 100);
    return '<div class="ld-brow" title="' + esc(tip) + '"><span class="ld-bk">' + esc(k) + '</span>'
      + '<span class="ld-bv">' + esc(v) + '</span><i class="ld-bbar"><b style="width:' + w + '%;background:' + color + '"></b></i></div>';
  }
  function ldAnalysis(p) {
    const s = p.stats;
    const badDates = p.items.filter(function (it) { return it.dateInconsistent; }).length;
    return '<div class="card pad ld-panel"><div class="ld-ph"><h4>AI 研判依据</h4><span class="sub">规则可解释 · 分数 0–100</span></div>'
      + '<div class="ld-break">'
      + ldBreakRow('承诺停滞率', s.stalled + ' / ' + s.committed, s.stalledRate, '#e11d48', '已确认事项中，最近进展 ≥7 天没有更新')
      + ldBreakRow('严重停滞率', s.critical + ' / ' + s.committed, s.criticalRate, '#b91c1c', '已确认事项中，≥14 天没有更新')
      + ldBreakRow('待补事实占比', s.evidence + ' / ' + s.open, s.evidenceRate, '#d97706', '待确认 / 已采集事项在全部在办事项中的占比')
      + ldBreakRow('事实积压率', s.backlog + ' / ' + s.open, s.backlogRate, '#f59e0b', '待补事实中 ≥14 天没有更新')
      + ldBreakRow('近 7 天活跃', s.active7 + ' / ' + s.open, s.activeRate, '#0f9d58', '全部在办事项中 7 天内有进展')
      + '</div>'
      + '<div class="ld-callouts">'
      + (p.scope === 'team' ? '<div class="ld-callout">团队视角：统计包含全队 ' + p.stats.open + ' 项在办事项；点上方其他成员可看个人研判。</div>' : '')
      + (s.cross.length ? '<div class="ld-callout blue">同客户协同：' + esc(s.cross.join(' / ')) + '，注意主谈 / 交付 / 留痕边界。</div>' : '')
      + (s.unassigned ? '<div class="ld-callout amber">名下还有 ' + s.unassigned + ' 项未指派责任人。</div>' : '')
      + (badDates ? '<div class="ld-callout amber">' + badDates + ' 条事项的「最近进展」早于「首次发现」（人工回填错年份），已按首次发现日重算停滞天数。</div>' : '')
      + '</div></div>';
  }
  function ldActionPlan(p) {
    return '<div class="card pad ld-panel"><div class="ld-ph"><h4>Action 建议</h4>'
      + '<span class="sub">P0 今天 / P1 本周 / P2 下个客户节点</span></div>'
      + (p.actions.length ? p.actions.map(function (a) { return ldActionRow(a, true); }).join('')
        : '<div class="dim ld-pad">没有在办事项，暂无建议。</div>') + '</div>';
  }
  function ldCustCards(p) {
    const list = p.stats.customerList || [];
    if (!list.length) return '';
    return '<div class="sec-h ld-sec-h"><h3>客户分布</h3><span class="sub">' + list.length + ' 户 · 点「看事项」过滤下方明细</span></div>'
      + '<div class="grid ld-custgrid">' + list.map(function (c) {
        return '<div class="ld-ccard"><div class="ld-cc-h">' + ldCust(c.name)
          + '<span class="ld-cc-n">' + c.n + ' 项</span></div>'
          + '<div class="ld-cc-m"><span class="' + (c.stalled ? 'warn' : '') + '">承诺停滞 ' + c.stalled + '</span>'
          + '<span>待补 ' + c.unverified + '</span></div>'
          + '<div class="ld-cc-f">' + ldGroup(c.name)
          + '<button class="ld-linkbtn" data-ledger-cust="' + esc(c.name) + '">看事项</button></div></div>';
      }).join('') + '</div>';
  }

  function ldRiskRank(it) {
    if (it.critical) return 0;
    if (it.stalled) return 1;
    if (it.backlog) return 2;
    if (it.unverified && !it.closed) return 3;
    if (it.closed) return 6;
    return 4;
  }
  function ldItemsFiltered(p) {
    let arr = (p.items || []).slice();
    if (ldCustFilter) arr = arr.filter(function (it) { return it.customer === ldCustFilter; });
    if (ldFilter === 'risk') arr = arr.filter(function (it) { return it.stalled || it.backlog; });
    else if (ldFilter === 'pending') arr = arr.filter(function (it) { return it.status === 'pending'; });
    else if (ldFilter === 'confirmed') arr = arr.filter(function (it) { return it.status === 'confirmed' && !it.closed; });
    else if (ldFilter === 'closed') arr = arr.filter(function (it) { return it.closed; });
    else arr = arr.filter(function (it) { return !it.closed; });
    const q = ldQuery.toLowerCase();
    if (q) arr = arr.filter(function (it) {
      return (it.customer + ' ' + it.title + ' ' + (it.lastProgress || '')).toLowerCase().indexOf(q) >= 0;
    });
    arr.sort(function (a, b) { return ldRiskRank(a) - ldRiskRank(b) || b.stagnationDays - a.stagnationDays; });
    return arr;
  }
  function ldItemRows(arr, p) {
    const team = p.scope === 'team';
    return arr.map(function (it) {
      return '<tr class="ld-row lv-' + it.risk + '"><td>' + ldCust(it.customer) + '</td>'
        + '<td class="ld-title"><b>' + esc(it.title) + '</b>'
        + (it.lastProgress ? '<span title="' + esc(it.lastProgress) + '">' + esc(clipText(it.lastProgress, 90)) + '</span>' : '') + '</td>'
        + '<td>' + ldStatus(it) + '</td>'
        + '<td>' + ldDays(it) + '</td>'
        + '<td class="dim">' + esc(it.lastProgressDate || it.firstSeen || '—') + '</td>'
        + '<td>' + ldGroup(it.customer) + '</td>'
        + (team ? '<td>' + (it.owner ? '<button class="ld-owner" data-ledger-person="' + esc(it.owner) + '">' + esc(it.owner) + '</button>' : '<span class="dim">未指派</span>') + '</td>' : '')
        + '</tr>';
    }).join('');
  }
  function clipText(s, n) {
    const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    return t.length > n ? t.slice(0, Math.max(1, n - 1)) + '…' : t;
  }
  function ldFilterBtn(f, p) {
    const n = ldFilterCount(f.id, p);
    return '<button class="chip' + (ldFilter === f.id ? ' active' : '') + '" data-ledger-filter="' + f.id + '">'
      + esc(f.t) + '<span class="c">' + n + '</span></button>';
  }
  function ldFilterCount(id, p) {
    const all = p.items || [];
    if (id === 'risk') return all.filter(function (it) { return it.stalled || it.backlog; }).length;
    if (id === 'pending') return all.filter(function (it) { return it.status === 'pending'; }).length;
    if (id === 'confirmed') return all.filter(function (it) { return it.status === 'confirmed' && !it.closed; }).length;
    if (id === 'closed') return all.filter(function (it) { return it.closed; }).length;
    const open = all.filter(function (it) { return !it.closed; });
    return ldCustFilter ? open.filter(function (it) { return it.customer === ldCustFilter; }).length : open.length;
  }
  function ldItems(p) {
    const arr = ldItemsFiltered(p);
    const show = ldExpand ? arr : arr.slice(0, 14);
    const team = p.scope === 'team';
    return '<div class="card pad ld-panel" id="ld-items"><div class="ld-ph"><h4>事项明细</h4>'
      + '<span class="sub"><span id="ld-count">' + arr.length + '</span> 条' + (ldCustFilter ? ' · 客户「' + esc(ldCustFilter) + '」' : '') + '</span>'
      + '<input class="ld-search" data-ledger-q placeholder="搜客户 / 事项 / 进展…" value="' + esc(ldQuery) + '" aria-label="搜索台账事项"></div>'
      + '<div class="ld-filters">' + LD_FILTERS.map(function (f) { return ldFilterBtn(f, p); }).join('')
      + (ldCustFilter ? '<button class="chip active" data-ledger-clear-cust="1">' + esc(ldCustFilter) + ' ×</button>' : '') + '</div>'
      + '<div class="ctbl-wrap ld-tblwrap"><table class="ctbl ld-items"><thead><tr><th scope="col">客户</th><th scope="col">事项 / 最近进展</th>'
      + '<th scope="col">状态</th><th scope="col">停滞</th><th scope="col">最近进展日</th><th scope="col">客户群</th>'
      + (team ? '<th scope="col">责任人</th>' : '') + '</tr></thead><tbody id="ld-items-body">'
      + (show.length ? ldItemRows(show, p) : '<tr><td colspan="' + (team ? 7 : 6) + '" class="dim ld-pad">没有匹配的事项。</td></tr>')
      + '</tbody></table></div>'
      + (arr.length > 14 ? '<div class="ld-more"><button class="chip" data-ledger-expand="1">'
        + (ldExpand ? '收起，只看前 14 条' : '展开全部 ' + arr.length + ' 条') + '</button></div>' : '') + '</div>';
  }
  function ldRefreshItems() {
    const ov = ldOverview();
    if (!ov) return;
    const p = ldCurrentPerson(ov);
    if (!p) return;
    const arr = ldItemsFiltered(p);
    const body = document.getElementById('ld-items-body');
    if (body) body.innerHTML = arr.length ? ldItemRows(ldExpand ? arr : arr.slice(0, 14), p)
      : '<tr><td colspan="' + (p.scope === 'team' ? 7 : 6) + '" class="dim ld-pad">没有匹配的事项。</td></tr>';
    const c = document.getElementById('ld-count');
    if (c) c.textContent = arr.length;
  }
  function ldRefreshMatrix() {
    const ov = ldOverview();
    const body = document.getElementById('ld-matrix-body');
    if (!ov || !body) return;
    const f = ldMatrixRowsFiltered(ov);
    body.innerHTML = f.show.length ? ldMatrixRows(f.show) : '<tr><td colspan="8" class="dim ld-pad">没有匹配的客户。</td></tr>';
  }
  function ldCurrentPerson(ov) {
    let p = ov.people.filter(function (x) { return x.name === ldPerson; })[0];
    if (!p) {
      const cand = ov.people.filter(function (x) { return x.scope !== 'team'; });
      p = (cand.length ? cand : ov.people).slice().sort(function (a, b) { return a.score - b.score; })[0];
      ldPerson = p ? p.name : '';
    }
    return p;
  }
  function ldMemberHtml(ov) {
    const p = ldCurrentPerson(ov);
    if (!p) return empty('台账里还没有可分析的成员', '刷新客户台账后再看。');
    return ldMemberBar(ov) + ldHero(p)
      + '<div class="ld-grid2">' + ldAnalysis(p) + ldActionPlan(p) + '</div>'
      + ldCustCards(p) + ldItems(p);
  }
  function renderLedger() {
    const ov = ldOverview();
    if (!ov) return empty('客户台账尚未生成', '配置 tools/customer_ledger.json 后运行 npm run refresh -- --only ledger；数据只落本机快照。');
    const d = ldData();
    return '<div class="sec-h"><h3>客户台账' + S.tipIcon('团队台账 + 成员分表按事项ID 去重；每人一张研判卡：负荷 / 节奏 / 成熟度 / 集中度 / 协同，给出 P0–P2 Action。'
      + '客户名接客户画像，客户群直达钉钉台账并按客户过滤。', '客户台账说明') + '</h3>'
      + '<span class="sub">' + d.items.length + ' 条事项 · ' + d.people.length + ' 人 · ' + d.customers.length + ' 户</span></div>'
      + ldNote(d)
      + '<div class="ld-modebar"><div class="tabs ld-modes">'
      + '<button class="tabbtn' + (ldView === 'overview' ? ' active' : '') + '" data-ledger-view="overview">总览</button>'
      + '<button class="tabbtn' + (ldView === 'member' ? ' active' : '') + '" data-ledger-view="member">员工维度</button>'
      + '</div><span class="ld-mode-note">' + (ldView === 'overview' ? '先看团队风险，再下钻到人' : '单人研判 · Action · 客户与群明细') + '</span></div>'
      + (ldView === 'member' ? ldMemberHtml(ov) : ldOverviewHtml(ov));
  }

  /* ---------------- C 赢单交付（FR-3） ---------------- */
  function dueLeft(due) {
    if (!due) return null;
    if (LM && LM.daysUntil) return LM.daysUntil(due, Date.now());
    const t = new Date(due).getTime(); if (isNaN(t)) return null;
    const a = new Date(); a.setHours(0, 0, 0, 0);
    const b = new Date(t); b.setHours(0, 0, 0, 0);
    return Math.round((b.getTime() - a.getTime()) / 86400000);
  }
  function dueTag(left) {
    if (left == null) return '';
    if (left < 0) return '<span class="tag red">逾期 ' + Math.abs(left) + ' 天</span>';
    if (left === 0) return '<span class="tag amber">今日应签</span>';
    if (left <= 30) return '<span class="tag amber">' + left + ' 天内签约</span>';
    return '';
  }
  function pplCard(r) {
    const due = r.expectedContractDate || '';
    return '<div class="ppl-card"><b>' + esc(r.projectName || r.projectId || '未命名') + '</b><small>' + esc(r.customerName || '—') + '</small><span>' + wanAmount(r.projectPrice) + (due ? ' · ' + esc(due) : '') + '</span>' + dueTag(dueLeft(due)) + '</div>';
  }
  function funnelBoard(rows) {
    return '<div class="ppl-board ppl-board-5">' + FUNNEL.map(function (name) {
      const all = rows.filter(function (r) { return r.projectStageNameCn === name; });
      const inC = name !== '技术方案';
      return '<div class="ppl-col"><div class="ppl-col-h"><b>' + esc(name) + '</b><span>' + (inC ? all.length : 0) + '</span></div>'
        + (inC ? '' : '<div class="funnel-note">' + all.length + ' 个计入 B · 塑造方案，不在此双算</div>')
        + (inC ? all.slice(0, 12).map(pplCard).join('') : '') + '</div>';
    }).join('') + '</div>';
  }
  function renderLandTable(pred) {
    const body = document.getElementById('pplBody'); if (!body) return;
    const rows = (ppl().rows || []).filter(pred).filter(function (r) {
      if (pplOnlyPool && !r.inPool) return false;
      const q = pplQuery.toLowerCase();
      return !q || [r.projectName, r.projectId, r.customerName, r.projectStageNameCn, r.businessManager].join(' ').toLowerCase().indexOf(q) >= 0;
    });
    body.innerHTML = rows.map(function (r) {
      const key = customerKey(r), due = r.expectedContractDate || '—';
      const left = r.expectedContractDate ? dueLeft(r.expectedContractDate) : null;
      const cls = left == null ? 'dim' : left < 0 ? 'down' : left <= 30 ? 'up' : 'dim';
      return '<tr><td class="wc"><b>' + esc(r.projectName || r.projectId || '未命名项目') + '</b><div class="tsub">' + esc(r.projectId || '') + '</div></td><td>' + custButton(key, r.customerName) + '</td><td>' + esc(r.projectStageNameCn || r.projectStage || '—') + '</td><td class="num">' + wanAmount(r.projectPrice) + '</td><td class="num">' + (pct(r.winRate) ? Math.round(pct(r.winRate) * 100) + '%' : '—') + '</td><td class="' + cls + '">' + esc(due) + (left == null ? '' : left < 0 ? ' <span class="tag red">逾期 ' + Math.abs(left) + ' 天</span>' : left <= 30 ? ' <span class="tag amber">' + left + ' 天内</span>' : '') + '</td><td>' + (r.inPool ? '<span class="tag green">池内</span>' : '<span class="tag">池外</span>') + '</td></tr>';
    }).join('') || '<tr><td colspan="7" class="dim" style="text-align:center;padding:20px">无匹配 PPL</td></tr>';
  }
  function detailTable(pred) {
    const html = '<div class="card pad"><div class="toolbar"><input class="ct-search" id="pplQuery" aria-label="搜索项目、客户或负责人" placeholder="搜索项目 / 客户 / 负责人…"><label class="life-check"><input id="pplPool" type="checkbox"' + (pplOnlyPool ? ' checked' : '') + '> 仅客户池内</label></div><div class="ctbl-wrap"><table class="ctbl"><thead><tr><th>项目</th><th>客户</th><th>阶段</th><th class="num">金额</th><th class="num">赢率</th><th>预计签约</th><th>范围</th></tr></thead><tbody id="pplBody"></tbody></table></div></div>';
    setTimeout(function () {
      const q = document.getElementById('pplQuery'), box = document.getElementById('pplPool');
      if (q) { q.value = pplQuery; q.oninput = function () { pplQuery = q.value; renderLandTable(pred); }; }
      if (box) box.onchange = function () { pplOnlyPool = box.checked; renderLandTable(pred); };
      renderLandTable(pred);
    }, 0);
    return html;
  }
  function renderLand() {
    const rows = ppl().rows || [];
    const mapped = rows.filter(function (r) { return pplMap(r).phase === 'land'; });
    const inFlight = mapped.filter(function (r) { const s = r.projectStageNameCn; return FUNNEL.indexOf(s) >= 0 && s !== '技术方案'; });
    const delivering = mapped.filter(function (r) { return r.projectStageNameCn === '项目赢单' || r.projectStageNameCn === '履约完成'; });
    const near = inFlight.filter(function (r) { const d = new Date(r.expectedContractDate || '').getTime(); return d >= Date.now() && d - Date.now() <= 30 * 86400000; });
    const overdue = inFlight.filter(function (r) { const l = dueLeft(r.expectedContractDate || ''); return l != null && l < 0; });
    const total = inFlight.reduce(function (a, r) { return a + amount(r.projectPrice); }, 0);
    const status = ppl().status !== 'ok' ? '<div class="note"><b>数据状态：</b>' + esc(ppl().note || '暂无商务项目数据') + '</div>' : '';
    const blocks = [
      { id: 'funnel', t: '商机漏斗', n: inFlight.length, hint: '商机确认 → 合同签署（技术方案计入 B）',
        html: '<div class="sec-h"><h3>商机漏斗' + S.tipIcon('展示完整漏斗序列；卡计数以映射表单一归属为准，技术方案计入 B 塑造方案，避免双算', '漏斗口径说明') + '</h3><a class="cfg-open" href="https://opportunity.devata.example.com/newProject/" target="_blank" rel="noopener">打开鲲鹏商务项目 ↗</a></div>'
          + funnelBoard(rows) },
      { id: 'delivering', t: '交付中', n: delivering.length, hint: '项目赢单 + 履约完成',
        html: '<div class="sec-h"><h3>交付中' + S.tipIcon('项目赢单与履约完成项目，已进入 07 交付与上线环节', '交付中说明') + '</h3></div>'
          + '<div class="ppl-board">' + (delivering.map(pplCard).join('') || '<div class="card pad dim">暂无交付中项目</div>') + '</div>' },
      { id: 'detail', t: 'PPL 明细', n: mapped.length, hint: '默认仅客户池内项目',
        html: '<div class="sec-h"><h3>PPL 明细（本阶段）' + S.tipIcon('默认仅显示客户池内项目（可取消勾选查看全量）', 'PPL 明细说明') + '</h3></div>'
          + detailTable(function (r) { return pplMap(r).phase === 'land'; }) }
    ];
    if (!blocks.some(function (b) { return b.id === landTab; })) landTab = 'funnel';
    return capSec('ppl', status
      + '<div class="grid kpis">'
      + kpi(wanAmount(total), '在途金额', inFlight.length + ' 个项目 · 鲲鹏商务项目口径')
      + kpi(String(near.length), '30 天内预计签约', '需重点跟进', '#d97706')
      + kpi(String(overdue.length), '逾期未签', overdue.length ? '已过预计签约日，逐项确认' : '无逾期，节奏正常', overdue.length ? '#b91c1c' : undefined)
      + kpi(String(delivering.length), '交付中', '项目赢单 + 履约完成')
      + '</div>'
      + subTabs('land', blocks, landTab)
      + blocks.filter(function (b) { return b.id === landTab; })[0].html);
  }

  /* ---------------- B 塑造方案（FR-4） ---------------- */
  function evidenceCard(id) {
    const st = (worklog().stages || {})[id] || {}, meta = stageMeta(id) || {};
    const ex = (st.examples || []).map(function (x) {
      return '<div class="li"><div class="col2"><span class="mn">' + esc(x.title || '') + '</span><span class="sub">' + esc([x.date, x.customer, x.confidence].filter(Boolean).join(' · ')) + '</span></div></div>';
    }).join('');
    const custs = (st.customers || []).map(function (c) { return '<span class="tag">' + esc(c.name) + ' · ' + c.count + '</span>'; }).join('');
    return '<div class="card pad"><div class="life-source"><b>' + esc((meta.no || '') + ' ' + (meta.name || id)) + '</b>' + (st.highConfidence ? '<span class="tag green">高置信 ' + st.highConfidence + '</span>' : '') + '</div>'
      + '<p>' + (st.count || 0) + ' 项 · ' + (st.customers || []).length + ' 户客户 <a class="cfg-open" href="workflow.html#' + esc(id) + '">蓝图 →</a></p>'
      + '<div class="badge-row">' + (custs || '<span class="dim">暂无客户归属</span>') + '</div>'
      + '<div class="list">' + (ex || '<div class="li"><span class="sub">暂无历史分类数据 · ' + esc(S.fresh.note('worklog')) + '</span></div>') + '</div></div>';
  }
  function customerKnowledge() {
    const ps = presales(), ob = ps.obsidian || {}, dw = ps.dingWiki || {};
    const out = [];
    Object.keys(profiles()).forEach(function (key) {
      const matches = (ob.notes || []).filter(function (n) { return ((n.title || '') + ' ' + (n.path || '')).indexOf(key) >= 0; }).length
        + (dw.nodes || []).filter(function (n) { return (n.title || '').indexOf(key) >= 0; }).length;
      if (matches) out.push({ key: key, matches: matches });
    });
    return out;
  }
  function renderShape() {
    const rows = ppl().rows || [];
    const tech = rows.filter(function (r) { return r.projectStageNameCn === '技术方案'; });
    const st = worklog().stages || {};
    const evidenceTotal = EVIDENCE.reduce(function (a, id) { return a + ((st[id] || {}).count || 0); }, 0);
    const kl = customerKnowledge();
    const ps = presales();
    const wst = window.__WORKLOG_STATUS__ || {};
    const degraded = wst.status === 'degraded' ? '<div class="note"><b>AI 表格同步降级：</b>' + esc(wst.note || '沿用上次成功结果') + '</div>' : '';
    const psNote = (ps.status && ps.status !== 'ok') || window.__PRESALES_ERR__
      ? '<div class="note"><b>知识源状态：</b>' + esc(ps.note || '暂无知识源数据') + '</div>' : '';
    const knN = ((ps.obsidian || {}).notes || []).length + ((ps.dingWiki || {}).nodes || []).length;
    const blocks = [
      { id: 'proj', t: '方案项目', n: tech.length, hint: 'PPL 技术方案阶段，经映射表归位 B 塑造方案',
        html: '<div class="sec-h"><h3>技术方案阶段项目' + S.tipIcon('PPL 技术方案阶段，经映射表归位 B 塑造方案；卡头可跳 workflow 蓝图', '技术方案说明') + '</h3><span class="sub">' + tech.length + ' 个 · 映射 03-05 环节</span></div>'
          + '<div class="ppl-board">' + (tech.map(function (r) {
            const m = pplMap(r), stg = (m.stageIds || [])[0] || '';
            return pplCard(r) + (stg ? '<a class="cfg-open" href="workflow.html#' + esc(stg) + '">' + esc(stageLabel(stg)) + ' 蓝图 →</a>' : '');
          }).join('') || '<div class="card pad dim">暂无技术方案阶段项目</div>') + '</div>' },
      { id: 'evidence', t: '历史证据', n: evidenceTotal, hint: '需求澄清 / 方案与架构 / 验证与测算，含日期、客户与置信度',
        html: capSec('worklog', '<div class="sec-h"><h3>历史证据' + S.tipIcon('历史工作按需求澄清 / 方案与架构 / 验证与测算分组，含日期、客户与置信度', '历史证据说明') + '</h3><span class="sub">' + evidenceTotal + ' 项</span></div>'
          + '<div class="grid insight">' + EVIDENCE.map(evidenceCard).join('') + '</div>') },
      { id: 'knowledge', t: '客户知识关联', n: kl.length, hint: 'Obsidian / 钉钉知识库按客户短名匹配标题与路径',
        html: capSec('presales', '<div class="sec-h"><h3>客户知识关联' + S.tipIcon('Obsidian / 钉钉知识库按客户短名匹配标题与路径；Console 与知识源列表已移交数字员工页', '知识关联说明') + '</h3><span class="sub">' + knN + ' 条知识 · 匹配 ' + kl.length + '/' + Object.keys(profiles()).length + ' 户</span></div>'
          + '<div class="card pad"><div class="badge-row">' + (kl.map(function (x) { return custButton(x.key, x.key + ' · ' + x.matches); }).join('') || '<span class="dim">未匹配到客户知识条目：知识库条目按客户短名匹配标题与路径，命中 0 户时保持空态，不隐藏入口。</span>') + '</div></div>') }
    ];
    if (!blocks.some(function (b) { return b.id === shapeTab; })) shapeTab = 'proj';
    return degraded + psNote
      + '<div class="grid kpis">'
      + kpi(String(tech.length), '技术方案项目', '映射 03-05 环节')
      + kpi(String(evidenceTotal), '历史证据', '需求澄清 + 方案与架构 + 验证与测算')
      + kpi(String(kl.length), '客户知识关联', '匹配 ' + kl.length + '/' + Object.keys(profiles()).length + ' 户', '#7c3aed')
      + kpi(String(knN), '知识条目', 'Obsidian + 钉钉知识库')
      + '</div>'
      + subTabs('shape', blocks, shapeTab)
      + blocks.filter(function (b) { return b.id === shapeTab; })[0].html;
  }


  /* ---------------- A 识别机会（FR-5） ---------------- */
  function radarCard() {
    if (!S.cap('leads')) return '';
    const rows = (window.__LEADS__ || {}).rows || [];
    if (!rows.length) return '';
    const LV = { '高': 1, '中高': 1 };
    const LINES = [['maas', 'MaaS'], ['qoder', 'Qoder'], ['qw', '千问办公'], ['agent', 'Agent 席位']];
    const open = rows.filter(function (r) { return r.bucket === 'open'; });
    const verify = rows.filter(function (r) { return r.bucket === 'verify'; });
    /* 快照已按 档位 → 优先级 → 产品线最高等级 排序，取前 5 即本周该动；等级代替已下线的综合分 */
    const top = open.concat(verify).slice(0, 5);
    const lines = function (r) {
      return LINES.filter(function (l) { return LV[r[l[0]]]; }).slice(0, 2)
        .map(function (l) { return l[1] + ' ' + r[l[0]]; }).join(' · ');
    };
    return '<div class="sec-h"><h3>外部拓新雷达' + S.tipIcon('池外 AI 创业公司线索（lead-radar → 鲲鹏三查判定关联 → 钉钉 AI 表格）；完整看板见拓新雷达页', '拓新雷达说明') + '</h3><a class="hint" href="leads.html">打开拓新雷达 →</a></div>'
      + '<div class="card pad"><div class="badge-row" style="margin-top:0"><span class="tag">线索 ' + rows.length + '</span><span class="tag green">可以关联 ' + open.length + '</span>'
      + '<span class="tag amber">待核验 ' + verify.length + '</span>'
      + '<span class="tag b">优先区域 ' + rows.filter(function (r) { return r.isPriority; }).length + '</span></div>'
      + '<div class="badge-row">' + (top.map(function (r) {
        const ln = lines(r);
        return '<a class="tag ' + (r.bucket === 'verify' ? 'amber' : 'green') + '" href="leads.html" title="' + esc(r.summary || '') + '">' + esc(r.name) + (ln ? ' · ' + esc(ln) : '') + '</a>';
      }).join('') || '<span class="dim">本轮没有可以关联的线索</span>') + '</div></div>';
  }
  /* 客户找过来：群聊 / 微信 / 听记里的来信，按客户合并；名下没有 PPL 的进待办。
   * 只展示摘要与跳转，不展示消息原文；识别口径在 scripts/lib/oppty/inbound.js。 */
  function opptyAgo(ms) {
    const n = Math.floor((Date.now() - (Number(ms) || 0)) / 86400000);
    return n <= 0 ? '今天' : n + ' 天前';
  }
  function opptyCard() {
    const d = oppty();
    if (!d || !Array.isArray(d.items)) return '';
    const srcT = { group: '群聊', wechat: '微信', minutes: '听记' };
    const open = d.items.filter(function (x) { return !((x.ppl || {}).covered); });
    const covered = d.items.filter(function (x) { return (x.ppl || {}).covered; });
    const mins = (d.sources || {}).minutes || {};
    const srcStat = (d.sources || {});
    const note = mins.status === 'unconfigured'
      ? '<div class="note"><b>听记未接入：</b>终端执行 <code>dws auth login</code> 后自动并入识别；当前只用群聊与微信信号。</div>'
      : mins.status === 'degraded'
        ? '<div class="note"><b>听记读取降级：</b>' + esc(mins.note || '沿用上次成功结果') + '</div>' : '';
    const row = function (x) {
      const link = x.link ? S.safeUrl(x.link) : '';
      return '<article class="oppty-row">'
        + '<div class="oppty-h">' + custButton(x.customer, x.customer)
        + '<span class="tag b">' + esc(x.intentT || '待确认') + '</span>'
        + '<span class="tag">' + esc(srcT[x.source] || x.source || '') + '</span>'
        + (x.signalCount > 1 ? '<span class="tag">共 ' + x.signalCount + ' 条</span>' : '')
        + '<time>' + esc(opptyAgo(x.at)) + '</time></div>'
        + '<p>' + esc(x.need || x.title || '') + '</p>'
        + '<div class="oppty-f"><span>' + esc(x.groupName || '') + '</span>'
        + '<span class="oppty-acts">'
        + (link ? '<a class="hint" href="' + esc(S.safeUrl(link)) + '">查看会话 →</a>' : '')
        + '<a class="hint" href="todo.html">加入待办 →</a>'
        + '</span></div></article>';
    };
    return '<div class="sec-h"><h3>客户找过来 · 未立项' + S.tipIcon('群聊 / 微信 / 听记里的客户来信，按客户合并；客户名下没有任意 PPL 才收进待办。窗口 ' + ((d.window || {}).days || 45) + ' 天。', '未立项商机说明') + '</h3>'
      + '<a class="hint" href="todo.html">待办清单 →</a></div>'
      + '<div class="card pad" style="margin-bottom:18px">'
      + '<div class="badge-row" style="margin-top:0">'
      + '<span class="tag green">群聊 ' + ((srcStat.group || {}).count || 0) + '</span>'
      + '<span class="tag blue">微信 ' + ((srcStat.wechat || {}).count || 0) + '</span>'
      + '<span class="tag purple">听记 ' + ((srcStat.minutes || {}).count || 0) + '</span>'
      + '<span class="tag ' + (open.length ? 'amber' : '') + '">待立项 ' + open.length + '</span>'
      + '<span class="tag">已在 PPL ' + covered.length + '</span></div>'
      + note
      + (open.length ? '<div class="oppty-list">' + open.map(row).join('') + '</div>'
        : '<div class="dim" style="padding:6px 2px">近 ' + ((d.window || {}).days || 45) + ' 天没有未立项的客户来信。</div>')
      + (covered.length ? '<div class="oppty-doing">已在 PPL：' + covered.map(function (x) {
        return custButton(x.customer, x.customer + ' · ' + ((x.ppl || {}).stage || '已立项'));
      }).join('') + '</div>' : '')
      + '</div>';
  }
  function renderDiscover() {
    const rows = ppl().rows || [];
    const latent = rows.filter(function (r) { return r.projectStageNameCn === '潜在商机'; });
    const od = oppty();
    const openN = od && Array.isArray(od.items) ? od.items.filter(function (x) { return !((x.ppl || {}).covered); }).length : 0;
    const covN = od && Array.isArray(od.items) ? od.items.length - openN : 0;
    return '<div class="grid kpis">'
      + kpi(String(latent.length), '潜在商机', 'PPL 潜在商机阶段 · 按预计起量升序')
      + kpi(String(openN), '待立项商机', '群聊/微信/听记来信 · 客户名下无 PPL', openN ? '#b45309' : '')
      + kpi(String(covN), '已由 PPL 承接', '来信已对应到任意 PPL 阶段')
      + '</div>'
      + opptyCard()
      + latentTable(latent)
      + radarCard();
  }
  /* 潜在商机明细：133 条按预计起量升序（无日期垫底），搜索 + 只看无触达/超 30 天；客户 chip 打开画像抽屉 */
  function latentLastTouch(key) {
    const evs = (touchIdx()[key] || []).filter(function (e) { return !e.future && e.atMs; });
    if (!evs.length) return null;
    return evs.reduce(function (m, e) { return e.atMs > m.atMs ? e : m; });
  }
  function latentRowsHtml(list) {
    const q = latentQuery.toLowerCase(), now = Date.now();
    const out = list.filter(function (r) {
      const key = customerKey(r), last = latentLastTouch(key);
      if (latentStaleOnly) {
        if (last && now - last.atMs <= 30 * 86400000) return false;
      }
      return !q || [r.projectName, r.projectId, r.customerName, r.businessManager].join(' ').toLowerCase().indexOf(q) >= 0;
    }).map(function (r) {
      const key = customerKey(r), last = latentLastTouch(key);
      const stale = !last || now - last.atMs > 30 * 86400000;
      return '<tr><td class="wc"><b>' + esc(r.projectName || r.projectId || '未命名项目') + '</b><div class="tsub">' + esc(r.projectId || '') + (r.businessManager ? ' · ' + esc(r.businessManager) : '') + '</div></td><td>' + custButton(key, r.customerName) + '</td><td class="num">' + wanAmount(r.projectPrice) + '</td><td class="' + (r.expectedGaapStartDate ? 'dim' : 'dim') + '">' + esc(r.expectedGaapStartDate || '—') + '</td><td>' + (last ? esc(fmtAt(last.at)) + ' <span class="dim">' + esc(TOUCH_SRC[last.source] || last.source) + '</span>' : '<span class="tag amber">无触达</span>') + (stale && last ? ' <span class="tag amber">>' + Math.floor((now - last.atMs) / 86400000) + ' 天</span>' : '') + '</td><td>' + (r.inPool ? '<span class="tag green">池内</span>' : '<span class="tag">池外</span>') + '</td></tr>';
    }).join('');
    return out || '<tr><td colspan="6" class="dim" style="text-align:center;padding:20px">无匹配潜在商机</td></tr>';
  }
  function latentList() {
    return (ppl().rows || []).filter(function (r) { return r.projectStageNameCn === '潜在商机'; }).slice().sort(function (a, b) {
      const da = a.expectedGaapStartDate || '9999-12-31', db = b.expectedGaapStartDate || '9999-12-31';
      return da < db ? -1 : da > db ? 1 : 0;
    });
  }
  function latentRepaint() {
    const body = document.getElementById('latent-body');
    if (body) body.innerHTML = latentRowsHtml(latentList());
  }
  function latentTable(latent) {
    if (!latent.length) return '';
    const list = latentList();
    const staleN = list.filter(function (r) {
      const last = latentLastTouch(customerKey(r));
      return !last || Date.now() - last.atMs > 30 * 86400000;
    }).length;
    return '<div class="sec-h"><h3>潜在商机明细' + S.tipIcon('PPL 潜在商机阶段全量，按预计起量日期升序（无日期垫底）。「最近客户触达」取群活跃 / 日历 / 日志 / 历史工作 / 知识库 / 本地文件六源最近一次；勾选只看无触达或 >30 天未触达。', '潜在商机明细说明') + '</h3><span class="sub">' + list.length + ' 个 · 待首触 / 超 30 天 ' + staleN + ' 个</span></div>'
      + capSec('ppl', '<div class="card pad"><div class="toolbar"><input class="ct-search" id="latent-q" aria-label="搜索潜在商机项目、客户或负责人" placeholder="搜索项目 / 客户 / 负责人…" value="' + esc(latentQuery) + '">'
        + '<label class="life-check"><input id="latent-stale" type="checkbox"' + (latentStaleOnly ? ' checked' : '') + '> 只看无触达或 >30 天未触达</label></div>'
        + '<div class="ctbl-wrap"><table class="ctbl"><thead><tr><th>项目</th><th>客户</th><th class="num">金额</th><th>预计起量</th><th>最近客户触达</th><th>范围</th></tr></thead><tbody id="latent-body">' + latentRowsHtml(list) + '</tbody></table></div></div>');
  }

  /* ---------------- PPL 实时基线（ppl.myProjects · crs OAuth） ----------------
   * 不进页面流：#pplLiveBar 即右下角悬浮角标容器，默认隐藏，仅在异常（失败 / 待授权 /
   * 回落快照 / 兜底缓存 / 上游业务错误）时出现；悬浮或键盘聚焦展开详情与重试/去授权。
   * 桥在线才挂载（file:// 纯快照阅读模式不出现）；fix 后角标自动消失。
   * 实时为 crs 口径、快照为鲲鹏口径：跨系统只做同名对照，不做精确漂移断言。 */
  const PPL_FAB_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.7 18-8-14a2 2 0 0 0-3.4 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>';
  /* 异常分级：实时不可用/待授权/业务错误 → bad（红）；回落快照/兜底缓存 → warn（黄）；正常 → null 保持隐藏 */
  function pplLiveIssue(r) {
    if (!r || !r.ok) {
      const auth = r && r.code === 'need_auth';
      return { level: 'bad', label: auth ? '待授权' : '实时不可用', auth: auth };
    }
    if (S.bizErrHtml(r.data)) return { level: 'bad', label: '上游业务错误', auth: false };
    if (r.via === 'snapshot') return { level: 'warn', label: '稍早数据', auth: r.code === 'need_auth' };
    if (r.via === 'stale') return { level: 'warn', label: '兜底缓存', auth: false };
    return null;
  }
  function pplLiveBody(r) {
    const body = [];
    if (r.note) body.push(esc(r.note));
    const biz = S.bizErrHtml(r.data);
    if (biz) body.push(biz);
    if (r.via === 'live' || r.via === 'cache' || r.via === 'stale') {
      const arr = S.normPplRows(r.data), snapRows = ppl().rows || [];
      if (arr) {
        const names = {};
        snapRows.forEach(function (x) { names[String(x.projectName || '').trim()] = 1; });
        const same = arr.reduce(function (a, x) { return a + (names[String(x.projectName || '').trim()] ? 1 : 0); }, 0);
        body.push(esc(arr.length + ' 个在管项目 · ' + (same === arr.length && same === snapRows.length ? '与本地数据一致' : '同名 ' + same + '/' + arr.length + '，本地 ' + snapRows.length + ' 行（实时为 crs 口径，跨系统数量差异属正常）')));
      }
    }
    return body.length ? '<div class="lvpop-note">' + body.join('<br>') + '</div>' : '';
  }
  function paintPplLive(r) {
    const dock = document.getElementById('pplLiveBar');
    if (!dock) return;
    const issue = pplLiveIssue(r);
    if (!issue) { dock.hidden = true; dock.innerHTML = ''; return; }
    dock.innerHTML = '<div class="lvpop"><div class="lvpop-h"><span class="tag ' + (issue.level === 'bad' ? 'red' : 'amber') + '">' + esc(issue.label) + '</span><b>PPL 实时基线</b></div>'
      + pplLiveBody(r)
      + '<div class="lvpop-act">' + (issue.auth ? '<button type="button" class="btn" data-lv-auth>去授权</button>' : '') + '<button type="button" class="btn" data-lv-retry>重试</button></div></div>'
      + '<button type="button" class="lvfab ' + issue.level + '" aria-label="PPL 实时基线：' + esc(issue.label) + '，悬浮查看详情">' + PPL_FAB_ICON + '</button>';
    dock.hidden = false;
  }
  const PPL_ARGS = { pageSize: '50' }; /* 与网关缓存 key 对齐，改参数会另起缓存 */
  function loadPplLive(force) {
    return (force ? S.live.revalidate('ppl.myProjects', PPL_ARGS) : S.live.get('ppl.myProjects', PPL_ARGS, { timeoutMs: 35000 }))
      .then(paintPplLive).catch(function (e) {
        paintPplLive({ ok: false, note: '请求失败：' + String(e && e.message || e), code: 'offline' });
      });
  }
  function mountPplLive() {
    if (!S.live) return;
    const dock = document.getElementById('pplLiveBar');
    if (!dock) return;
    dock.addEventListener('click', function (ev) {
      const t = ev.target.closest ? ev.target.closest('[data-lv-retry],[data-lv-auth]') : null;
      if (!t) return;
      if (t.hasAttribute('data-lv-retry')) { loadPplLive(true); return; }
      S.live.serverOf('ppl.myProjects').then(function (srv) {
        t.disabled = true;
        t.textContent = '等待浏览器授权…';
        return S.live.authorize(srv);
      }).then(function () { return loadPplLive(true); });
    });
    loadPplLive(false);
  }

  /* ---------------- MaaS 资源报备（CRS 百炼 SFM） ----------------
   * 报备单：data/crs_reports.js（宿主侧调 crs_demand_mcp 产出 inbox tools/inbox/crs_reports.json
   *          → tools/fetch/crs_report_fetch.js 归一；口径 = 本人作为 SA / BTE 跟进的客户所提报备单，一单一模型）。
   * 需求任务：群里对大模型的资源诉求，两源合并——规则层 data/dingtalk-todos.js（category=maas 或点名模型）
   *          ＋ AI 概要层 data/ops.js（groups[].ai.maasDemands）。
   * 状态归桶 / 模型对齐 / 缺口判定在 assets/models/crs-model.js（与 fetcher 共用一份口径），本段只渲染。
   * 草稿 / 任务：本机桥 /crs/*（scripts/lib/crs，存 OW_HOME/crs-jobs.json，0600，不进快照）；
   *          草稿 → 人工确认入队 → Qoder 宿主执行 validate → 建单 → 提交 → 回写。
   *          页面不直连 CRS、不自动提交、不撤回 / 不取消报备单。 */
  const CRS = window.OW_CRS || {};
  let crsFilter = 'all', crsQuery = '';

  function crsReports() { return window.__CRS_REPORTS__ || { status: 'unconfigured', plans: [] }; }
  function crsPlans() { return crsReports().plans || []; }
  /* 客户短名：报备单给的是工商全称，与群需求（客户短名）对齐前必须先过 CUST_SHORT 反查 */
  function crsKeyOf(p) { return customerKey({ customerName: p.customerName }); }
  function crsDemands() { return (CRS.demands || function () { return []; })({ todos: window.__DINGTALK_TODOS__, ops: ops() }); }
  function crsJoin() { return (CRS.join || function () { return []; })(crsDemands(), crsPlans(), crsKeyOf); }
  function crsStats(joined) { return (CRS.stats || function () { return {}; })(crsPlans(), joined); }
  function crsStateTag(p) {
    const s = (CRS.state || function () { return { t: '未知', cls: 'tbd' }; })(p);
    return '<span class="tag ' + esc(s.cls) + '">' + esc(s.t) + '</span>';
  }
  function crsAt(v) { return (CRS.at || function (x) { return String(x || '—'); })(v); }
  function crsQuota(p) { return (CRS.quota || function () { return '—'; })(p); }
  function crsLink(p) {
    const label = p.deliveryPlanId || (p.demandPlanId == null ? '—' : '#' + p.demandPlanId);
    const url = (CRS.linkUrl || function () { return ''; })(p, crsReports().linkTemplate);
    if (!url) return '<span class="dim">' + esc(label) + '</span>';
    return '<a href="' + esc(S.safeUrl(url)) + '" target="_blank" rel="noopener noreferrer"'
      + ' title="在 CRS 大客户接洽平台打开这张报备单（只读跳转，页面内不提单）">' + esc(label) + ' ↗</a>';
  }
  /* 报备单 bpid 与 PPL 的 projectId 同源，能对上就带出商务项目名（这张报备挂在哪个商机下） */
  function crsProject(bpid) {
    if (!bpid) return '';
    const hit = (ppl().rows || []).filter(function (r) { return String(r.projectId || '') === String(bpid); })[0];
    return hit ? String(hit.projectName || '') : '';
  }
  /* 可续报 = 原单已经进了交付（通过待交付 / 交付中 / 已交付）；草稿与审批中的单还没生效，不能当基数 */
  function crsRenewable(p) {
    const s = (CRS.state || function () { return { id: '' }; })(p).id;
    return ['approved', 'delivering', 'delivered'].indexOf(s) >= 0;
  }
  function crsRenew(p) { return (CRS.renew || function () { return { ok: false }; })(p, {}); }

  /* ---------------- 报备任务面板（草稿 → 人工确认 → 宿主任务队列，2026-10-28） ----------------
   * 本段只做本机状态流转：草稿可编辑、确认后入队、任务可取消 / 重试。
   * 写 CRS（validate → save → submit）只在 Qoder 宿主里执行（tools/prompts/qoderwake_crs_autofile_prompt.txt），
   * 结果由宿主用 tools/crs_jobs.js result 或 POST /crs/job/result 回写；页面不直连 CRS。
   * 草稿与任务只存本机 OW_HOME，不进快照；草稿里只有结构化字段，没有群消息 / 会话原文。 */
  const CRSF = window.OW_CRS_FILE || {};
  const CRSL = { on: false, loaded: false, busy: '', msg: '', msgKind: '', data: null };
  let crsLoading = null;
  const CRS_SRC = { reply: '自动回复', gap: '缺口扫描', manual: '手工' };
  const CRS_MISS = { customerName: '客户全称', bpid: 'bpid', model: '模型', quota: '额度' };
  const CRS_FIELDS = [
    ['customerName', '客户全称', 'text'],
    ['bpid', 'bpid 商务项目', 'text'],
    ['model', '模型', 'text'],
    ['rpm', 'RPM', 'number'],
    ['tpm', 'TPM', 'number'],
    ['concurrency', '并发', 'number'],
    ['expectedRampUpTime', '期望上量', 'date'],
    ['reasonCategory', '报备原因', 'text']
  ];
  function crsData() { return CRSL.data || { drafts: [], jobs: [], stats: {}, worker: {}, host: {} }; }
  function crsFlash(msg, kind) { CRSL.msg = msg || ''; CRSL.msgKind = kind || 'ok'; }
  function crsQuotaText(f) { return (CRSF.quotaText || function () { return ''; })(f || {}); }
  function crsFpOf(f) { return (CRSF.fpOf || function () { return ''; })(f || {}); }

  function loadCrs(force) {
    if (crsLoading) return crsLoading;
    if (CRSL.loaded && !force) return Promise.resolve(crsData());
    crsLoading = S.bridge.get('/crs/view', 15000).then(function (j) {
      CRSL.loaded = true;
      if (j && j.ok) { CRSL.on = true; CRSL.data = j; }
      else { CRSL.on = false; CRSL.data = null; }
      paintCrs();
      return j;
    }).catch(function (e) {
      CRSL.loaded = true; CRSL.on = false; CRSL.data = null;
      crsFlash('读取报备队列失败：' + String(e && e.message || e), 'err');
      paintCrs();
    }).then(function (r) { crsLoading = null; return r; });
    return crsLoading;
  }
  /* 动作统一收口：POST → 失败只改提示条，成功重读队列；入队 / 提交本页都不做 */
  function crsAct(path, body, note) {
    CRSL.msg = ''; CRSL.busy = String((body && body.id) || path);
    return S.bridge.post(path, body, 30000).then(function (j) {
      CRSL.busy = '';
      if (!j || !j.ok) {
        crsFlash(j && j.offline ? '本地服务未运行，无法操作报备队列' : ((j && (j.note || j.code)) || '操作失败'), 'err');
        paintCrs();
        return null;
      }
      if (note) crsFlash(note, 'ok');
      return loadCrs(true).then(function () { return j; });
    }).catch(function (e) {
      CRSL.busy = '';
      crsFlash('请求失败：' + String(e && e.message || e), 'err');
      paintCrs();
      return null;
    });
  }
  /* 表单以草稿现有值为底，只覆盖面板上出现过的字段（uid / cid / rateLimitType 等不能被空值冲掉） */
  function crsFormFrom(id, base) {
    const patch = {};
    document.querySelectorAll('[data-crsf="' + id + '"]').forEach(function (el) {
      patch[el.dataset.crsfField] = el.value;
    });
    return Object.assign({}, base || {}, patch);
  }
  function crsDraftCard(d) {
    const f = d.form || {};
    const miss = (d.missing || []).map(function (k) { return CRS_MISS[k] || k; });
    const warn = d.warnings || [];
    const quota = crsQuotaText(f);
    const fields = CRS_FIELDS.map(function (x) {
      const v = f[x[0]] == null ? '' : String(f[x[0]]);
      return '<label>' + esc(x[1]) + '<input type="' + x[2] + '" data-crsf="' + esc(d.id) + '" data-crsf-field="' + x[0] + '" value="' + esc(v) + '"></label>';
    }).join('')
      + '<label class="wide">场景（≤160 字，只写业务场景，不抄群消息原文）<input type="text" data-crsf="' + esc(d.id) + '" data-crsf-field="scenario" value="' + esc(f.scenario || '') + '"></label>';
    return '<div class="crsf-item">'
      + '<div class="crsf-h"><div><b>' + esc(f.customerName || f.customerKey || '未命名客户') + '</b> '
      + '<span class="tag ' + (miss.length ? 'amber' : 'green') + '">' + (miss.length ? '待补 ' + miss.length + ' 项' : '可入队') + '</span> '
      + '<span class="tag">' + esc(CRS_SRC[d.source] || d.source || '手工') + '</span>'
      + '<div class="crsf-meta">' + esc(d.id) + ' · ' + esc(crsAt(d.updatedAt || d.at))
      + (quota ? ' · ' + esc(quota) : '') + (f.uid ? ' · uid ' + esc(f.uid) : '') + '</div></div>'
      + '<div class="crsf-acts"><button class="btn xs" data-crs-act="queue" data-id="' + esc(d.id) + '">确认并加入队列</button>'
      + '<button class="btn xs" data-crs-act="del" data-id="' + esc(d.id) + '">删除</button></div></div>'
      + (miss.length ? '<div class="crsf-meta" style="color:#b45309">缺：' + esc(miss.join('、')) + '</div>' : '')
      + (warn.length ? '<div class="crsf-meta">' + esc(warn.join('；')) + '</div>' : '')
      + '<div class="crsf-grid">' + fields + '</div></div>';
  }
  function crsJobRow(j) {
    const f = j.form || {}, s = j.state || { t: j.status, cls: 'tbd' }, r = j.result || {};
    const demand = r.demandPlanId || r.demandId || (j.resume && j.resume.demandId) || '';
    const note = j.status === 'failed' ? (r.error || '执行失败')
      : j.status === 'submitted' ? ('CRS 单号 ' + (demand || '—'))
        : j.status === 'cancelled' ? '已取消，可重试'
          : j.claimedBy ? ('认领：' + j.claimedBy + '（30 分钟未回写会自动重新分派）') : '等待宿主认领';
    const acts = [];
    if (j.status === 'queued') acts.push('<button class="btn xs" data-crs-act="cancel" data-id="' + esc(j.id) + '">取消</button>');
    if (j.status === 'failed' || j.status === 'cancelled') acts.push('<button class="btn xs" data-crs-act="retry" data-id="' + esc(j.id) + '">重试</button>');
    return '<tr><td><span class="tag ' + esc(s.cls) + '">' + esc(s.t) + '</span></td>'
      + '<td class="wc"><b>' + esc(f.customerName || f.customerKey || '—') + '</b><div class="tsub">'
      + esc(f.model || '—') + ' · ' + esc(crsQuotaText(f) || '额度未填') + '</div></td>'
      + '<td class="dim">' + esc(crsAt(j.updatedAt || j.at)) + (j.attempts ? ' · 第 ' + j.attempts + ' 次' : '') + '</td>'
      + '<td class="wc dim">' + esc(note) + (r.approvalStatus ? '<div class="tsub">审批 ' + esc(r.approvalStatus) + '</div>' : '') + '</td>'
      + '<td>' + (acts.join(' ') || '<span class="dim">—</span>') + '</td></tr>';
  }
  function crsJobsHtml() {
    const host = crsData().host || {};
    const head = '<div class="sec-sub"><h4>报备任务</h4>'
      + '<p>缺口 / 回复侧只自动建草稿；草稿补齐后人工确认入队，由 Qoder 宿主执行 validate → 建单 → 提交并回写。'
      + '入队与提交本页不做，宿主命令 <code>node tools/crs_jobs.js claim --limit 1 --by qoder</code>，'
      + '提示词 <code>' + esc(host.prompt || 'tools/prompts/qoderwake_crs_autofile_prompt.txt') + '</code>。</p></div>';
    if (!CRSL.loaded) return head + '<div class="card pad dim">正在读取本机报备队列…</div>';
    if (!CRSL.on) {
      return head + '<div class="card pad dim">本地服务未运行：草稿编辑、入队与任务状态只在本地服务在线时可用（上方台账仍按快照渲染）。'
        + '<div class="crsf-acts"><button class="btn xs" data-crs-act="reload">连接本地服务</button></div></div>';
    }
    const d = crsData(), st = d.stats || {}, w = d.worker || {};
    const drafts = d.drafts || [], jobs = (d.jobs || []).slice(0, 30);
    const wline = w.enabled === false
      ? '定时扫描已关停（OW_CRS_AI=off 或 crsAi.mode=off）'
      : '定时扫描每 ' + Math.round((w.cadenceMs || 0) / 3600000) + ' 小时一轮'
        + (w.nextAt ? '，下次 ' + crsAt(w.nextAt) : '')
        + (w.running ? '（本轮进行中）' : '')
        + (w.lastStatus === 'error' && w.lastError ? ' · 上次失败：' + w.lastError : '');
    return head
      + '<div class="card pad" style="padding:12px 14px">'
      + '<div class="toolbar" style="margin-bottom:10px">'
      + '<button class="btn xs" data-crs-act="scan"' + (w.enabled === false ? ' disabled' : '') + '>扫描缺口</button>'
      + '<button class="btn xs" data-crs-act="reload">刷新队列</button>'
      + '<span class="dim" style="font-size:var(--fs-meta)">' + esc(wline) + '</span></div>'
      + (CRSL.msg ? '<div class="crsf-msg ' + esc(CRSL.msgKind || 'ok') + '">' + esc(CRSL.msg) + '</div>' : '')
      + '<div class="crsf-meta" style="margin-bottom:8px">草稿 ' + (st.drafts || 0) + ' · 排队 ' + (st.queued || 0)
      + ' · 执行中 ' + (st.claimed || 0) + ' · 已提交 ' + (st.submitted || 0) + ' · 失败 ' + (st.failed || 0)
      + ' · 已取消 ' + (st.cancelled || 0) + '</div>'
      + (drafts.length ? drafts.map(crsDraftCard).join('')
        : '<div class="dim" style="padding:6px 2px">暂无待确认草稿。缺口行点「生成草稿」，或在消息中心待回复卡片的报备诉求里生成。</div>')
      + '</div>'
      + (jobs.length
        ? '<div class="card pad" style="padding:12px 14px;margin-top:10px"><div class="sec-sub" style="margin-top:0"><h4>执行记录</h4></div>'
          + '<div class="ctbl-wrap"><table class="ctbl"><thead><tr>'
          + '<th scope="col">状态</th><th scope="col">报备</th><th scope="col">更新时间</th><th scope="col">回写</th><th scope="col">操作</th>'
          + '</tr></thead><tbody>' + jobs.map(crsJobRow).join('') + '</tbody></table></div></div>'
        : '');
  }
  /* 面板局部重绘：不清整块 tab，避免丢表格筛选与滚动位置 */
  function paintCrs() {
    const box = document.getElementById('crsJobsBox');
    if (!box) return;
    box.innerHTML = crsJobsHtml();
  }
  function doCrsQueue(id) {
    const d = (crsData().drafts || []).filter(function (x) { return x.id === id; })[0];
    if (!d || CRSL.busy) return;
    const form = crsFormFrom(id, d.form);
    const g = (CRSF.gate || function () { return { ok: true, missing: [] }; })(form);
    if (!g.ok) {
      crsFlash('还缺：' + g.missing.map(function (k) { return CRS_MISS[k] || k; }).join('、'), 'err');
      paintCrs();
      return;
    }
    const f = (CRSF.normalizeForm || function (x) { return x; })(form);
    if (!window.confirm('确认把「' + (f.customerName || f.customerKey) + ' / ' + f.model + '」加入报备队列？\n\n'
      + '· 入队后由 Qoder 宿主执行 validate → 建单 → 提交，本页不直连 CRS\n'
      + '· 提交后不可撤回，撤销请到 CRS 前端由人操作')) return;
    crsAct('/crs/draft/update', { id: id, form: form }, '').then(function (u) {
      if (!u) return null;
      return crsAct('/crs/draft/queue', { id: id, confirm: true }, '已加入报备队列，等待宿主执行（消息中心已放提醒）');
    });
  }
  /* 扩容续报：按原单生效值翻倍生成一张新草稿（只建草稿，不排队、不提交） */
  function doCrsRenew(planId) {
    const p = crsPlans().filter(function (x) { return String(x.demandPlanId) === String(planId); })[0];
    if (!p || CRSL.busy) return;
    if (!CRSL.on) { crsFlash('本地服务未运行，无法生成续报草稿（台账仍可查看）', 'err'); paintCrs(); return; }
    const r = crsRenew(p);
    if (!r.ok) { crsFlash('这张单没有可翻倍的限流值，请到 CRS 手工建单', 'err'); paintCrs(); return; }
    const key = crsKeyOf(p);
    const form = Object.assign({ customerKey: key }, r.form);
    const fp = crsFpOf(form);
    const dupDraft = (crsData().drafts || []).filter(function (x) { return crsFpOf(x.form) === fp; })[0];
    const dupJob = (crsData().jobs || []).filter(function (j) {
      return (j.fp || crsFpOf(j.form)) === fp && (CRSF.ACTIVE || []).indexOf(j.status) >= 0;
    })[0];
    if (dupDraft || dupJob) {
      crsFlash('该客户该模型已有草稿或在队任务（' + ((dupDraft || dupJob).id || '—') + '），先处理那一张', 'err');
      paintCrs();
      return;
    }
    if (!window.confirm('按报备单 #' + (p.demandPlanId == null ? '—' : p.demandPlanId) + ' 翻倍续报？\n\n'
      + '· ' + r.note + '\n'
      + '· 预计上量 ' + form.expectedRampUpTime + ' · 原因分类 ' + form.reasonCategory + '\n\n'
      + '只建草稿，核对额度与 bpid 后再到「报备任务」确认入队；本页不直连 CRS。')) return;
    crsAct('/crs/draft', {
      source: 'manual', customerKey: key, customerName: p.customerName || key,
      form: form, notes: r.note,
      sourceRef: { model: p.model || '', at: '' }
    }, '已生成翻倍续报草稿：核对额度与 bpid 后到「报备任务」确认入队');
  }
  function doCrsGap(btn) {
    const key = btn.dataset.key || '';
    const model = btn.dataset.model || '';
    if (!key || !model || CRSL.busy) return;
    crsAct('/crs/draft', {
      source: 'gap', customerKey: key, customerName: key,
      text: btn.dataset.text || '', crs: { model: model },
      sourceRef: { gapKey: key, model: model, group: btn.dataset.group || '', at: btn.dataset.at || '' }
    }, '已生成报备草稿：到「报备任务」核对额度与 bpid 后确认入队');
  }
  function crsGapState(d) {
    const fp = crsFpOf({ customerKey: d.key, model: d.model });
    if (!fp) return '';
    const hit = (crsData().drafts || []).filter(function (x) { return crsFpOf(x.form) === fp; })[0];
    if (hit) return '<span class="tag amber">已建草稿</span>';
    const active = (crsData().jobs || []).filter(function (j) {
      return (j.fp || crsFpOf(j.form)) === fp && (CRSF.ACTIVE || []).indexOf(j.status) >= 0;
    })[0];
    if (active) return '<span class="tag blue">已在队列</span>';
    return '<button class="btn xs" data-crs-act="gap" data-key="' + esc(d.key) + '" data-model="' + esc(d.model)
      + '" data-text="' + esc(d.text || '') + '" data-group="' + esc(d.group || '') + '" data-at="' + esc(d.at || '') + '">生成草稿</button>';
  }

  function renderCrsGaps(joined) {
    const gaps = joined.filter(function (j) { return j.gap; });
    const rows = gaps.map(function (j) {
      const d = j.d;
      const srcTag = d.src === 'both' ? '<span class="tag">规则＋AI</span>'
        : d.src === 'rule' ? '<span class="tag blue">实时规则</span>' : '<span class="tag purple">AI 概要</span>';
      const text = String(d.text || '');
      return '<tr>'
        + '<td>' + custButton(d.key) + '</td>'
        + '<td>' + (d.model ? '<span class="tag purple">' + esc(d.model) + '</span>' : '<span class="dim">未点名</span>') + '</td>'
        + '<td class="wc" title="' + esc(text) + '">' + esc(text.length > 90 ? text.slice(0, 90) + '…' : text)
        + '<div class="tsub">' + esc(d.group || '—') + ' · ' + srcTag
        + (d.priority ? ' <span class="tag">' + esc(d.priority === 'high' ? '高优先' : d.priority === 'medium' ? '中优先' : '低优先') + '</span>' : '')
        + '</div></td>'
        + '<td class="dim">' + esc(crsAt(d.at)) + '</td>'
        + '<td class="wc"><span class="tag red">待报备</span> <span class="dim">' + esc(j.why) + '</span>'
        + (j.plan ? '<div class="tsub">' + crsStateTag(j.plan) + ' ' + crsLink(j.plan) + '</div>' : '')
        + '<div class="crsf-acts">' + (d.model ? crsGapState(d) : '<span class="dim">先确认模型名</span>') + '</div></td>'
        + '</tr>';
    }).join('');
    return '<div class="sec-sub"><h4>报备缺口 · ' + gaps.length + ' 项</h4>'
      + '<p>群里提出的大模型资源诉求，按「客户短名 ＋ 模型名」对齐报备单后仍未被覆盖的项（被拒 / 已取消同样算缺口，资源没到位）。'
      + '诉求来自实时监听（规则层）与刷新时的群 AI 概要，两源去重。点「生成草稿」只建草稿，额度 / bpid 核对后到「报备任务」人工确认入队。</p></div>'
      + (rows
        ? '<div class="card pad" style="padding:12px 14px"><div class="ctbl-wrap"><table class="ctbl"><thead><tr>'
          + '<th scope="col">客户</th><th scope="col">模型</th><th scope="col">群内诉求</th><th scope="col">时间</th><th scope="col">报备对齐</th>'
          + '</tr></thead><tbody>' + rows + '</tbody></table></div></div>'
        : '<div class="life-note"><b>暂无报备缺口：</b>窗口内的模型资源诉求都能对上有效报备单（也可能两源都没提到模型诉求；实时监听未启动时只有 AI 概要层，需在 tools/lifecycle.json 配置 ops.groups）。</div>');
  }

  /* 扩容续报场景卡：把 2026-11-04 示例客户甲 qwen-mt-flash 的实操路径沉淀成可复用步骤 + 三个坑 */
  function crsRenewNote() {
    return '<div class="note crs-play"><b>扩容续报场景（RPM / TPM 翻一倍）</b>：客户已有交付生效的报备单，'
      + '但限流仍跟不上业务增长时，按原单生效值翻倍再提一张新单（旧单不撤回，新单生效后以新值为准）。'
      + '台账里「通过待交付 / 交付中 / 已交付」的行点「翻倍续报」，会按原单带出客户、BPID、UID、地域、限流类型，'
      + '并翻倍限流值、上量时间取今天、原因分类置「触发限流」——只建草稿，核对后仍需到「报备任务」人工确认入队。'
      + '<details><summary>CRS 前端四步与三个坑（2026-11-04 示例客户甲 qwen-mt-flash 实单验证）</summary>'
      + '<ol>'
      + '<li>我的报备 → 对上一张生效单点「复制」，在新草稿里改 RPM / TPM、预计上量时间、原因分类与申请原因。</li>'
      + '<li>先「保存」，回到列表核对额度与时间已落库。</li>'
      + '<li>在列表行上点「提交审批」→ 确认，状态从草稿变审批中。</li>'
      + '<li>审批通过后 T+3 内在资源调度系统排队分配；窗口内没分配到会自动取消，需要重提。</li>'
      + '</ol>'
      + '<p><b>三个坑：</b>① 预计上量时间不能早于当天，否则提交报「报备起始时间不能小于当前日期」；'
      + '② 复制后原因分类会重置为「请选择」，必须重选；③ 编辑抽屉里的「保存并提交」不发起审批流，'
      + '必须用列表行的「提交审批」。</p>'
      + '<p class="dim">示例：中国示例客户甲 / qwen-mt-flash，RPM 60→120、TPM 70,000→140,000，上量时间 2026-11-04，'
      + '原因分类「触发限流」，单号 20178490（审批中）。</p>'
      + '</details></div>';
  }

  function renderCrsTable() {
    const body = document.getElementById('crsBody');
    if (!body) return;
    const rows = crsPlans().filter(function (p) {
      return (CRS.matchFilter || function () { return true; })(p, crsFilter, crsQuery, crsKeyOf);
    });
    body.innerHTML = rows.map(function (p) {
      const proj = crsProject(p.bpid);
      return '<tr>'
        + '<td class="wc">' + custButton(crsKeyOf(p), p.customerName)
        + (proj ? '<div class="tsub">' + esc(proj) + '</div>' : '') + '</td>'
        + '<td><b>' + esc(p.model || '—') + '</b>'
        + '<div class="tsub">' + esc(p.resourceTypeDesc || p.resourceType || '') + (p.region ? ' · ' + esc(p.region) : '') + '</div></td>'
        + '<td class="num">' + esc(crsQuota(p)) + '</td>'
        + '<td class="wc">' + esc(p.reasonCategory || '—')
        + (p.scenario ? '<div class="tsub">' + esc(p.scenario) + '</div>' : '') + '</td>'
        + '<td class="dim">' + esc(p.rampUpAt || '—') + '</td>'
        + '<td>' + crsStateTag(p) + '<div class="tsub">' + esc(p.deliveryStatusDesc || '') + '</div></td>'
        + '<td class="dim" title="' + esc(p.gmtModified || p.gmtCreate || '') + '">' + esc(crsAt(p.gmtModified || p.gmtCreate)) + '</td>'
        + '<td>' + crsLink(p)
        + (crsRenewable(p) ? '<div class="crsf-acts"><button class="btn xs" data-crs-act="renew" data-plan="'
          + esc(String(p.demandPlanId == null ? '' : p.demandPlanId)) + '" title="按这张单的生效值翻倍，生成一张新报备草稿">翻倍续报</button></div>' : '')
        + '</td>'
        + '</tr>';
    }).join('') || '<tr><td colspan="8" class="dim" style="text-align:center;padding:20px">无匹配报备单</td></tr>';
    const cnt = document.getElementById('crsCount');
    if (cnt) cnt.textContent = '显示 ' + rows.length + ' / ' + crsPlans().length + ' 张';
  }
  /* 表格骨架 + 筛选态：绑定走 setTimeout（与 C 阶段 PPL 明细表同构），避免整段重渲染丢输入焦点 */
  function crsTableHtml(st) {
    const counts = (st && st.filterCounts) || {};
    const chips = (CRS.FILTERS || []).map(function (f) {
      return '<button class="chip' + (crsFilter === f.id ? ' active' : '') + '" data-crs-filter="' + esc(f.id) + '">'
        + esc(f.t) + '<span class="c">' + (counts[f.id] || 0) + '</span></button>';
    }).join('');
    setTimeout(function () {
      const q = document.getElementById('crsQuery');
      if (q) { q.value = crsQuery; q.oninput = function () { crsQuery = q.value; renderCrsTable(); }; }
      document.querySelectorAll('[data-crs-filter]').forEach(function (b) {
        b.onclick = function () { crsFilter = b.dataset.crsFilter; renderActive(); };
      });
      renderCrsTable();
    }, 0);
    return '<div class="sec-sub"><h4>报备台账 <span class="dim" id="crsCount"></span></h4>'
      + '<p>口径：' + esc(crsReports().scopeDesc || '本人作为 SA / BTE 跟进的客户所提报备单')
      + '；一单一模型（sfm 硬约束），多子单只记首个。点单号跳 CRS 前端。</p></div>'
      + '<div class="card pad" style="padding:12px 14px"><div class="toolbar">' + chips
      + '<input class="ct-search" id="crsQuery" placeholder="搜索客户 / 模型 / 单号 / 场景…" aria-label="搜索报备单"></div>'
      + '<div class="ctbl-wrap"><table class="ctbl"><thead><tr>'
      + '<th scope="col">客户 / 商务项目</th><th scope="col">模型 / 资源</th><th class="num" scope="col">申请额度</th>'
      + '<th scope="col">报备原因</th><th scope="col">期望上量</th><th scope="col">审批 · 交付</th>'
      + '<th scope="col">最近更新</th><th scope="col">报备单</th>'
      + '</tr></thead><tbody id="crsBody"></tbody></table></div></div>';
  }

  function renderCrs() {
    const d = crsReports(), plans = d.plans || [];
    const joined = crsJoin(), st = crsStats(joined);
    const win = d.window || {};
    const ageNote = d.inboxAgeDays == null ? ''
      : ' · inbox 更新于 ' + esc(String(d.inboxFetchedAt || '').replace('T', ' ').slice(0, 16)) + '（' + esc(String(d.inboxAgeDays)) + ' 天前）';
    /* 首次进本 Tab / 桥刚连上：读一次草稿与队列；面板不在 DOM 时 paintCrs 自然跳过 */
    setTimeout(function () { if (!CRSL.loaded) loadCrs(false); }, 0);
    return '<div class="note"><b>写操作边界：</b>缺口 / 回复侧只自动建草稿 → 人工确认入队 → Qoder 宿主执行 validate → 建单 → 提交并回写；'
      + '本页不直连 CRS、不自动提交、不撤回 / 不取消报备单。草稿与任务只存本机（不进快照）。'
      + '<br><b>口径：</b>' + esc(d.scopeDesc || '本人作为 SA / BTE 跟进的客户所提报备单')
      + (win.days ? '；窗口近 ' + esc(String(win.days)) + ' 天（起 ' + esc(win.start || '—') + '）' : '')
      + '；共 ' + (st.total || 0) + ' 张 / ' + (st.customers || 0) + ' 户 / ' + (st.models || 0) + ' 个模型。'
      + '<br><b>数据：</b>' + esc(d.source || 'tools/inbox/crs_reports.json → tools/fetch/crs_report_fetch.js') + ageNote
      + (d.status === 'degraded' ? '；<b style="color:#d97706">' + esc(d.note || '数据降级') + '</b>' : '') + '。</div>'
      + '<div class="grid kpis">'
      + kpi(String(st.total || 0), '报备单', '窗口内全部单据')
      + kpi(String(st.open || 0), '在途', '草稿 ' + (st.draft || 0) + ' · 审批中 ' + (st.approving || 0) + ' · 待交付 ' + (st.awaiting || 0),
        st.open ? '#d97706' : null)
      + kpi(String(st.delivered || 0), '已交付', '限流 / 额度已下发')
      + kpi(String(st.gaps || 0), '待报备缺口', '群内模型诉求未覆盖', st.gaps ? '#e11d48' : '#0f9d58')
      + '</div>'
      + '<div id="crsJobsBox">' + crsJobsHtml() + '</div>'
      + (plans.length || joined.length
        ? crsRenewNote() + renderCrsGaps(joined) + crsTableHtml(st)
        : empty('暂无报备数据', '窗口内没有报备单，两源也没提到模型资源诉求。inbox 产出方式见 tools/prompts/qoderwake_crs_sync_prompt.txt。'))
      + '<div class="life-note">' + (joined.length
        ? '群内模型诉求 ' + joined.length + ' 条（实时规则层 ' + (st.ruleDemands || 0)
          + ' · AI 概要层 ' + (st.aiDemands || 0) + ' · 两源重合 ' + (st.bothDemands || 0) + '）；'
        : '两源暂无模型诉求（实时监听未启动时只有 AI 概要层，且需在 tools/lifecycle.json 配置 ops.groups）；')
      + '其中 ' + (st.silent || 0) + ' 张报备单在群里找不到对应诉求（计划性报备）。</div>';
  }

  /* ---------------- 路由与启动 ---------------- */
  function renderActive() {
    if (active === 'grow') consumeBoardSeed();
    renderStages();
    renderActionBand();
    const content = document.getElementById('lifeContent');
    content.innerHTML = active === 'discover' ? renderDiscover() : active === 'shape' ? renderShape() : active === 'land' ? renderLand() : renderGrow();
    document.querySelectorAll('[data-board-tab]').forEach(function (b) { b.onclick = function () { boardTab = b.dataset.boardTab; renderActive(); }; });
    /* 经营卡 → 客户盘面：同页切子 Tab（hash 未变时锚点不触发 hashchange，故走点击） */
    document.querySelectorAll('[data-grow-board]').forEach(function (a) { a.onclick = function (e) { e.preventDefault(); growTab = 'board'; renderActive(); }; });
    document.querySelectorAll('[data-grow-card]').forEach(function (a) { a.onclick = function (e) { e.preventDefault(); growTab = 'card'; renderActive(); }; });
    const ctq = document.getElementById('ct-q');
    if (ctq) ctq.oninput = function () {
      boardQuery = ctq.value;
      const body = document.getElementById('ct-body');
      if (body) body.innerHTML = boardTableRows(boardQuery);
    };
    const cuq = document.getElementById('cu-q');
    if (cuq) {
      cuq.value = usageQuery;
      cuq.oninput = function () {
        usageQuery = cuq.value;
        const body = document.getElementById('cu-body');
        if (body) body.innerHTML = usageTableRows(usageQuery);
      };
    }
    const lq = document.getElementById('latent-q'), lst = document.getElementById('latent-stale');
    if (lq) {
      lq.oninput = function () { latentQuery = lq.value; latentRepaint(); };
    }
    if (lst) {
      lst.onchange = function () { latentStaleOnly = lst.checked; latentRepaint(); };
    }
    const rlq = document.getElementById('rl-q');    if (rlq) {
      rlq.value = resLedgerQuery;
      rlq.oninput = function () { resLedgerQuery = rlq.value; resLedgerPaint(); };
    }
    const rld = document.getElementById('rl-down');
    if (rld) {
      rld.checked = resLedgerDown;
      rld.onchange = function () { resLedgerDown = rld.checked; resLedgerPaint(); };
    }
    /* 三期环比切换 + 趋势指标：两张表共享状态；整体重绘保证 KPI / 表头 / 台账判定同步 */
    document.querySelectorAll('[data-cu-period],[data-rl-period]').forEach(function (b) {
      b.onclick = function () {
        const v = b.dataset.cuPeriod || b.dataset.rlPeriod;
        if (RES_PERIODS[v] && v !== resPeriod) { resPeriod = v; renderActive(); }
      };
    });
    ['cu-trend', 'rl-trend'].forEach(function (id) {
      const el = document.getElementById(id);
      if (el) el.onchange = function () {
        if (TREND_DEF[el.value] && el.value !== resTrend) { resTrend = el.value; renderActive(); }
      };
    });
    mountCustLive();
    document.querySelectorAll('[data-life-sub]').forEach(function (b) {
      b.onclick = function () {
        const p = String(b.dataset.lifeSub || '').split(':');
        if (p[0] === 'grow') growTab = p[1];
        else if (p[0] === 'land') landTab = p[1];
        else if (p[0] === 'shape') shapeTab = p[1];
        renderActive();
      };
    });
    document.querySelectorAll('[data-card-tab]').forEach(function (b) { b.onclick = function () { cardTab = b.dataset.cardTab; renderActive(); }; });
    document.querySelectorAll('[data-card-sort]').forEach(function (b) { b.onclick = function () { cardSort = b.dataset.cardSort; renderActive(); }; });
    document.querySelectorAll('[data-uncat-toggle]').forEach(function (b) { b.onclick = function () { uncatOpen = !uncatOpen; renderActive(); }; });
    document.querySelectorAll('[data-biz-toggle]').forEach(function (b) {
      b.onclick = function () {
        const card = b.closest('.biz-card'); if (!card) return;
        const more = card.querySelector('.biz-more'); if (!more) return;
        more.hidden = !more.hidden;
        b.textContent = more.hidden ? '展开详情 ▾' : '收起详情 ▴';
      };
    });
    /* 两级展开：客户时间轴（data-touch-toggle）→ 单目录文件明细（data-file-toggle，箭头由 .fexp::after 切换） */
    document.querySelectorAll('[data-touch-toggle],[data-file-toggle]').forEach(function (b) {
      const id = b.dataset.touchToggle ? 'touch-' + b.dataset.touchToggle : 'file-' + b.dataset.fileToggle;
      b.onclick = function () {
        const list = document.getElementById(id);
        if (!list) return;
        list.hidden = !list.hidden;
        b.classList.toggle('active', !list.hidden);
        if (b.dataset.touchToggle) b.textContent = list.hidden ? '触达时间轴 ▾' : '收起时间轴 ▴';
      };
    });
  }
  /* 阶段轴待处理信号 → 落到能处理它的视图：grow 复用行动清单路由，land 回到漏斗，来信滚到 A 来信列表 */
  function goPending(spec) {
    const p = String(spec || '').split(':'), tab = p[0], key = p[1];
    if (!TABS.some(function (t) { return t.id === tab; })) return;
    if (tab === 'grow') {
      goLifeAction(key === 'resource' ? 'resourceDrop' : key === 'crs' ? 'crsGap' : 'ledgerP0', '', '');
      return;
    }
    if (tab === 'land') { landTab = 'funnel'; setTab('land', true); return; }
    setTab(tab, true);
    if (tab === 'discover' && key === 'inbound') {
      const el = document.querySelector('.oppty-list');
      if (el && el.scrollIntoView) setTimeout(function () { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, 60);
    }
  }
  function setTab(id, pushHash) {
    if (!TABS.some(function (t) { return t.id === id; })) return;
    active = id;
    if (pushHash && location.hash !== '#' + id) location.hash = id;
    renderActive();
  }
  function route() {
    if (location.hash.indexOf('#/cust/') === 0) return;
    const tab = fromHash(location.hash);
    if (tab) setTab(tab, false);
  }
  /* hash 支持「阶段:子板」深链（#grow:maas）。D 阶段新入口：
   * #grow:portfolio[:segs|camp|focus|table] / :cards[:ka|agent|maas|nu] / :ledger[:overview|member]
   * / :resource[:holdings|wow] / :maas；旧值 board / card / usage / resledger 全部别名兼容。 */
  const BOARD_SUBS = ['segs', 'camp', 'focus', 'table'];
  /* 旧深链名兜底（模型缺失时仍可解析）：顺序即页内 D 子 Tab 顺序 */
  const GROW_LEGACY_TABS = ['board', 'card', 'ledger', 'usage', 'resledger', 'maas'];
  function applyGrow(g) {
    if (!g) return;
    if (g.entry === 'portfolio') {
      growTab = 'board';
      if (g.sub && BOARD_SUBS.indexOf(g.sub) >= 0) boardTab = g.sub;
    } else if (g.entry === 'cards') {
      growTab = 'card';
      if (g.sub && CARD_TABS.some(function (t) { return t.id === g.sub; })) cardTab = g.sub;
    } else if (g.entry === 'ledger') {
      growTab = 'ledger';
      if (g.sub === 'member' || g.sub === 'overview') ldView = g.sub;
    } else if (g.entry === 'resource') {
      growTab = g.sub === 'wow' ? 'resledger' : 'usage';
    } else if (g.entry === 'maas') {
      growTab = 'maas';
    }
  }
  function fromHash(raw) {
    const p = String(raw || '').replace(/^#/, '').split(':');
    const tab = TABS.some(function (t) { return t.id === p[0]; }) ? p[0] : '';
    if (!tab) return '';
    if (tab === 'grow') {
      /* 首屏口径：裸 #grow（导航 D / 刷新）落到「客户运营卡」；显式 #grow:portfolio 或旧 #grow:board 仍看组合视图 */
      if (p.length === 1) growTab = 'card';
      else if (LM && LM.parseGrow) applyGrow(LM.parseGrow(p.slice(1)));
      else if (GROW_LEGACY_TABS.indexOf(p[1]) >= 0) growTab = p[1];
    }
    if (tab === 'land' && ['funnel', 'delivering', 'detail'].indexOf(p[1]) >= 0) landTab = p[1];
    if (tab === 'shape' && ['proj', 'evidence', 'knowledge'].indexOf(p[1]) >= 0) shapeTab = p[1];
    return tab;
  }
  /* 客户台账：维度切换 / 选人 / 客户过滤 / 搜索都在整块重渲染的区块里，统一走 #lifeContent 委托 */
  function initLedgerActions() {
    const box = document.getElementById('lifeContent');
    if (!box) return;
    box.addEventListener('click', function (e) {
      const t = e.target;
      const view = t.closest ? t.closest('[data-ledger-view]') : null;
      if (view) {
        ldView = view.dataset.ledgerView === 'member' ? 'member' : 'overview';
        renderActive();
        return;
      }
      const person = t.closest ? t.closest('[data-ledger-person]') : null;
      if (person) {
        ldView = 'member';
        ldPerson = person.dataset.ledgerPerson || '';
        ldCustFilter = ''; ldFilter = 'all'; ldQuery = '';
        renderActive();
        return;
      }
      const cust = t.closest ? t.closest('[data-ledger-cust]') : null;
      if (cust) {
        const name = cust.dataset.ledgerCust || '';
        const ov = ldOverview();
        const cur = ov && ov.people.filter(function (x) { return x.name === ldPerson; })[0];
        const mine = cur && cur.stats.customerList.some(function (c) { return c.name === name; });
        const cc = ov && ov.customers.filter(function (c) { return c.name === name; })[0];
        /* 当前人没有该客户时切到该客户的责任人；全部未指派则用团队视角，保证能看全事项 */
        if (!mine && cc) ldPerson = cc.owners[0] || (ov.people.filter(function (x) { return x.scope === 'team'; })[0] || {}).name || ldPerson;
        ldView = 'member'; ldCustFilter = name; ldFilter = 'all'; ldQuery = '';
        renderActive();
        const el = document.getElementById('ld-items');
        if (el && el.scrollIntoView) setTimeout(function () { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 40);
        return;
      }
      const clear = t.closest ? t.closest('[data-ledger-clear-cust]') : null;
      if (clear) { ldCustFilter = ''; renderActive(); return; }
      const filter = t.closest ? t.closest('[data-ledger-filter]') : null;
      if (filter) { ldFilter = filter.dataset.ledgerFilter || 'all'; renderActive(); return; }
      const expand = t.closest ? t.closest('[data-ledger-expand]') : null;
      if (expand) { ldExpand = !ldExpand; renderActive(); return; }
    });
    box.addEventListener('input', function (e) {
      const t = e.target;
      if (!t.matches) return;
      if (t.matches('[data-ledger-q]')) { ldQuery = t.value; ldRefreshItems(); }
      else if (t.matches('[data-ledger-matrix-q]')) { ldMatrixQ = t.value; ldRefreshMatrix(); }
    });
  }

  /* 报备任务：按钮与输入都在会整体重渲染的区块里，统一用 #lifeContent 事件委托 */
  function initCrsActions() {
    const box = document.getElementById('lifeContent');
    if (!box) return;
    box.addEventListener('click', function (e) {
      const b = e.target.closest ? e.target.closest('[data-crs-act]') : null;
      if (!b) return;
      const act = b.dataset.crsAct || '', id = b.dataset.id || '';
      if (CRSL.busy && act !== 'reload') return;
      if (act === 'queue') doCrsQueue(id);
      else if (act === 'del') { if (window.confirm('删除这张报备草稿？')) crsAct('/crs/draft/delete', { id: id }, '草稿已删除'); }
      else if (act === 'cancel') crsAct('/crs/job/cancel', { id: id }, '任务已取消（草稿回到待确认）');
      else if (act === 'retry') crsAct('/crs/job/retry', { id: id }, '已重新排队，等待宿主执行');
      else if (act === 'scan') crsAct('/crs/scan', {}, '已触发缺口扫描（只建草稿，入队仍需人工确认）');
      else if (act === 'gap') doCrsGap(b);
      else if (act === 'renew') doCrsRenew(b.dataset.plan || '');
      else if (act === 'reload') loadCrs(true);
    });
  }
  /* 宿主认领 / 回写、扫描出新草稿都走 SSE：只带计数，页面收到就重读队列 */
  function initCrsEvents(live) {
    if (!live || typeof live.eventsReady !== 'function') return;
    live.eventsReady(function (es) {
      es.addEventListener('crs-jobs', function (e) {
        let j = null;
        try { j = JSON.parse(e.data || '{}'); } catch (x) { j = null; }
        if (j && j.kind === 'scan') crsFlash('缺口扫描完成：新建 ' + (j.created || 0) + ' 张草稿（只建草稿，入队仍需人工确认）', 'ok');
        loadCrs(true);
      });
    });
  }

  S.boot(function () {
    const hashTab = fromHash(location.hash);
    active = hashTab || DEFAULT_TAB;
    renderFresh(); renderActive();
    initCrsActions();
    initLedgerActions();
    initGChatDrawer();
    initActionBand();
    /* PPL 实时基线（ppl.myProjects）：桥在线才挂；crs OAuth 未授权时角标内「去授权」，页面其余照旧按快照渲染 */
    S.bridge.ping().then(function (on) {
      if (!on) return;
      S.loadLive().then(function (live) {
        mountPplLive();
        initCrsEvents(live);
        mountCustLive();
      });
    });
    document.addEventListener('click', function (e) {
      const p = e.target.closest('[data-life-pending]');
      if (p) { e.stopPropagation(); goPending(p.dataset.lifePending); return; }
      const b = e.target.closest('[data-life-tab]');
      if (b) setTab(b.dataset.lifeTab, true);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const b = e.target && e.target.closest ? e.target.closest('.life-node[data-life-tab]') : null;
      if (!b) return;
      e.preventDefault(); setTab(b.dataset.lifeTab, true);
    });
    window.addEventListener('hashchange', route);
  });
})();
