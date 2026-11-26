/* SA 工作流蓝图：阶段模型 + 历史工作证据 */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc;
  const M = window.OW_WORKFLOW || { phases: [], stages: [], crosscuts: [] };
  const W = window.__WORKLOG__ || { total: 0, stages: {}, repeat: [], customers: [], rows: [] };
  let active = (location.hash || '').replace(/^#/, ''), ledgerStage = 'all', ledgerQuery = '';
  if (!M.stages.some(function (x) { return x.id === active; })) active = 'insight';
  let TABS = null;

  /* LIVE 待复核层并入蓝图：未入账条目（已入账的台账里已有同源行，跳过防重复） */
  let LIVE_CACHE = null;
  function liveRows() {
    if (LIVE_CACHE) return LIVE_CACHE;
    const L = window.__WORKLOG_LIVE__;
    const items = L && Array.isArray(L.items) ? L.items : [];
    LIVE_CACHE = items.filter(function (x) { return !x.ledger; }).map(function (x) {
      return { date: x.date, title: x.title, stageId: x.stageId || '', customer: '',
        category: x.instance, topic: x.source === 'human' ? '人工文件' : (x.source === 'obsidian' ? '知识库笔记' : '实时采集'),
        live: true, confidence: x.confidence, ts: x.ts, url: x.url || null };
    });
    return LIVE_CACHE;
  }
  function liveCount(stageId) { return liveRows().filter(function (x) { return x.stageId === stageId; }).length; }
  function stageData(id) { return W.stages[id] || { count: 0, examples: [], categories: [], customers: [] }; }
  function totalCount(id) { return stageData(id).count + liveCount(id); }
  function phaseOf(id) { return M.phases.find(function (p) { return p.id === id; }) || {}; }
  function n(v) { return Number(v || 0).toLocaleString('zh-CN'); }
  function list(items, ordered) {
    const tag = ordered ? 'ol' : 'ul';
    return '<' + tag + '>' + (items || []).map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</' + tag + '>';
  }

  function renderHero() {
    const status = window.__WORKLOG_STATUS__ || {}, sync = W._sync || {};
    const on = S.cap('worklog'), total = document.getElementById('wfTotal');
    if (!total) return;
    total.textContent = on ? n(W.total) : '—';
    document.getElementById('wfRange').textContent = on ? (W.range && W.range.length ? W.range.join(' → ') : '运行 worklog 刷新后显示') : 'worklog 能力未开通';
    if (!on) return;
    const degraded = status.status === 'degraded';
    S.setFresh([{
      label: W.source === 'dingtalk-aitable' ? '钉钉 AI 表格' : '历史工作分类',
      fetchedAt: sync.lastSuccessAt || W._fetchedAt, warnMs: 30 * 86400000, bad: degraded,
      note: degraded ? (status.note || '同步失败，沿用上次成功结果') : '',
      hint: status.note || W.source || 'data/worklog.js',
      link: sync.url ? { href: sync.url, text: '维护 AI 表格 ↗' } : null
    }]);
  }

  function renderPhases() {
    document.getElementById('wfPhases').innerHTML = M.phases.map(function (phase) {
      const stages = M.stages.filter(function (x) { return x.phase === phase.id; });
      const total = stages.reduce(function (sum, x) { return sum + totalCount(x.id); }, 0);
      return '<article class="wf-phase" style="--phase:' + phase.color + '"><header><span>' + phase.no + '</span><div><b>' + esc(phase.name) + '</b><small>' + esc(phase.promise) + '</small></div><strong>' + n(total) + '</strong></header><div class="wf-stage-list">' + stages.map(function (stage) {
        const d = stageData(stage.id), lc = liveCount(stage.id);
        return '<button class="wf-stage' + (active === stage.id ? ' active' : '') + '" data-wf-stage="' + stage.id + '"><span>' + stage.no + '</span><div><b>' + esc(stage.name) + '</b><small>' + esc(stage.question) + '</small></div><strong>' + n(d.count + lc) + (lc ? '<em class="wf-live-n">+' + lc + '</em>' : '') + '</strong></button>';
      }).join('') + '</div></article>';
    }).join('');
  }

  function evidenceRows(stage) {
    const rows = stageData(stage.id).examples || [];
    if (!rows.length) return '<div class="wf-empty">暂无分类记录。' + esc(S.fresh.note('worklog')) + '。</div>';
    return '<div class="wf-evidence">' + rows.map(function (x) {
      const meta = [x.date, x.customer || x.category, x.topic].filter(Boolean).join(' · ');
      return '<div><span>' + esc(meta) + '</span><b>' + esc(x.title) + '</b><i class="' + esc(x.confidence) + '">' + (x.confidence === 'high' ? '高置信' : x.confidence === 'medium' ? '中置信' : '待复核') + '</i></div>';
    }).join('') + '</div>';
  }

  function renderDetail() {
    const stage = M.stages.find(function (x) { return x.id === active; }) || M.stages[0];
    const phase = phaseOf(stage.phase), data = stageData(stage.id), lc = liveCount(stage.id);
    document.getElementById('wfDetail').innerHTML = '<article class="wf-detail" style="--phase:' + (phase.color || '#ff6a00') + '">'
      + '<header><div class="wf-detail-no">' + stage.no + '</div><div><span>' + esc(phase.name || '') + '</span><h3>' + esc(stage.name) + '</h3><p>' + esc(stage.question) + '</p></div><div class="wf-detail-count"><strong>' + n(data.count + lc) + (lc ? '<em class="wf-live-n">+' + lc + '</em>' : '') + '</strong><small>历史工作' + (lc ? '（含实时）' : '') + '</small></div></header>'
      + '<div class="wf-goal"><b>阶段目标</b><p>' + esc(stage.goal) + '</p></div>'
      + '<div class="wf-spec-grid"><div><h4>标准输出</h4>' + list(stage.outputs) + '</div><div><h4>建议 SOP</h4>' + list(stage.sop, true) + '</div><div><h4>工具组合</h4><div class="badge-row">' + stage.tools.map(function (x) { return '<span class="tag">' + esc(x) + '</span>'; }).join('') + '</div><h4 class="wf-metric-title">结果指标</h4><div class="badge-row">' + stage.metrics.map(function (x) { return '<span class="tag blue">' + esc(x) + '</span>'; }).join('') + '</div></div></div>'
      + '<div class="wf-gap"><div><span>当前工作台</span><p>' + esc(stage.current) + '</p></div><i>→</i><div><span>建议完善</span><p>' + esc(stage.next) + '</p></div></div>'
      + (S.cap('worklog') ? '<div class="wf-evidence-head"><b>最近证据</b><span>' + n(data.highConfidence) + ' 项高置信分类 · 共 ' + n(data.count) + ' 项</span></div>' + evidenceRows(stage) : '') + '</article>';
  }

  /* 历史段容器可能已被 applyCaps 按 worklog 能力移除：先判空再写 */
  function renderDist() {
    const el = document.getElementById('wfDist'); if (!el) return;
    const max = Math.max.apply(null, M.stages.map(function (x) { return totalCount(x.id); }).concat([1]));
    el.innerHTML = M.stages.map(function (stage) {
      const data = stageData(stage.id), phase = phaseOf(stage.phase), lc = liveCount(stage.id);
      return '<button class="wf-bar" data-wf-stage="' + stage.id + '"><span>' + stage.no + ' ' + esc(stage.name) + '</span><i><em style="width:' + Math.max(1, data.count / max * 100) + '%;background:' + phase.color + '"></em>' + (lc ? '<u style="width:' + (lc / max * 100) + '%"></u>' : '') + '</i><strong>' + n(data.count + lc) + (lc ? '<em class="wf-live-n">+' + lc + '</em>' : '') + '</strong></button>';
    }).join('');
  }
  const AUTO = {
    '材料制作与优化': '模板化页面骨架 + 内容/遮挡/口径质量门禁',
    '调研与选型': '标准研究 Brief + 来源证据 + 差异矩阵',
    '测算与报价': '参数化计算器 + 价格版本 + 交叉校验',
    '部署与排障': '环境清单 + Runbook + 自动采集诊断证据',
    '数据采集与报表': '固定口径连接器 + 定时取数 + 异常提醒',
    '智能体与自动化': '统一运行台 + 成功率/耗时/人工接管指标',
    '知识与技能': '完成即归档 + 复用计数 + Skill 晋级机制',
    '客户经营与跟进': '触发式行动队列 + KAP/PPL 回写'
  };
  function renderRepeat() {
    const el = document.getElementById('wfRepeat'); if (!el) return;
    el.innerHTML = (W.repeat || []).filter(function (x) { return x.name !== '其他模式'; }).slice(0, 7).map(function (x, i) {
      return '<div class="wf-candidate"><span>' + String(i + 1).padStart(2, '0') + '</span><div><b>' + esc(x.name) + '</b><small>' + esc(AUTO[x.name] || '先统一输入输出，再判断是否自动化') + '</small></div><strong>' + n(x.count) + '</strong></div>';
    }).join('') || '<div class="wf-empty">暂无重复模式统计</div>';
  }

  function renderLedger() {
    const select = document.getElementById('wfStageFilter');
    if (!select) return;
    if (!select.options.length) select.innerHTML = '<option value="all">全部环节</option>' + M.stages.map(function (s) { return '<option value="' + s.id + '">' + s.no + ' · ' + esc(s.name) + '</option>'; }).join('');
    select.value = ledgerStage;
    const q = ledgerQuery.trim().toLowerCase();
    const rows = liveRows().concat(W.rows || []).filter(function (x) {
      if (ledgerStage !== 'all' && x.stageId !== ledgerStage) return false;
      return !q || [x.title, x.customer, x.category, x.topic].join(' ').toLowerCase().indexOf(q) >= 0;
    }).sort(function (a, b) { return (b.ts || 0) - (a.ts || 0) || b.date.localeCompare(a.date); });
    const cnt = document.getElementById('wfLedgerCount'), ledger = document.getElementById('wfLedger');
    if (!cnt || !ledger) return;
    const liveN = rows.filter(function (x) { return x.live; }).length;
    cnt.textContent = '匹配 ' + n(rows.length) + ' 项' + (liveN ? '（含 LIVE ' + liveN + ' 项）' : '') + (rows.length > 120 ? ' · 显示最近 120 项' : '');
    ledger.innerHTML = rows.slice(0, 120).map(function (x) {
      const stage = M.stages.find(function (s) { return s.id === x.stageId; }) || {};
      if (x.live) {
        const d = new Date(x.ts || x.date), p = function (v) { return String(v).padStart(2, '0'); };
        const today = new Date().toDateString() === d.toDateString();
        const when = today ? p(d.getHours()) + ':' + p(d.getMinutes()) : p(d.getMonth() + 1) + '-' + p(d.getDate());
        const conf = x.confidence === 'high' ? '高置信' : x.confidence === 'medium' ? '中置信' : '待复核';
        const titleHtml = x.url ? '<a href="' + esc(S.safeUrl(x.url)) + '" title="在 Obsidian 中打开">' + esc(x.title) + ' ↗</a>' : esc(x.title);
        return '<div class="live"><time>' + when + '</time><span class="wf-ledger-stage">' + esc(stage.no ? stage.no + ' ' + stage.name : '待分类') + '</span><b>' + titleHtml + '</b><small><i class="wf-live-tag">LIVE</i>' + esc(x.category) + ' · ' + conf + '</small></div>';
      }
      return '<div><time>' + esc(x.date) + '</time><span class="wf-ledger-stage">' + esc(stage.no || '') + ' ' + esc(stage.name || '') + '</span><b>' + esc(x.title) + '</b><small>' + esc(x.customer || x.topic || x.category) + '</small></div>';
    }).join('') || '<div class="wf-empty">没有匹配记录</div>';
  }

  function heatCell(count, max) {
    const level = !count ? 0 : Math.max(1, Math.ceil(count / Math.max(max, 1) * 4));
    return '<td><span class="heat h' + level + '" title="' + count + ' 项">' + (count || '') + '</span></td>';
  }
  function renderHeat() {
    const el = document.getElementById('wfHeat'); if (!el) return;
    const customers = (W.customers || []).slice(0, 12), max = Math.max.apply(null, customers.flatMap(function (c) { return Object.values(c.stages || {}); }).concat([1]));
    el.innerHTML = '<thead><tr><th>客户</th>' + M.stages.map(function (s) { return '<th title="' + esc(s.name) + '">' + s.no + '</th>'; }).join('') + '<th>合计</th></tr></thead><tbody>' + customers.map(function (c) {
      return '<tr><th><span>' + esc(c.name) + '</span><small>' + esc(c.lastAt) + '</small></th>' + M.stages.map(function (s) { return heatCell((c.stages || {})[s.id] || 0, max); }).join('') + '<td class="wf-total">' + n(c.count) + '</td></tr>';
    }).join('') + '</tbody>';
  }

  function renderCross() {
    document.getElementById('wfCross').innerHTML = M.crosscuts.map(function (x, i) { return '<article><span>0' + (i + 1) + '</span><div><b>' + esc(x.name) + '</b><p>' + esc(x.brief) + '</p></div></article>'; }).join('');
  }

  /* 平台自进化建议：由运行快照自动生成（治理 → 推进 → 观察），只读证据、不自动改蓝图环节。
     数据面：__SA_CAPS__.lastRun（链路状态）+ LIVE 待入账 + 台账/重复模式 + 环节证据分布 */
  const EVO_SRC = { data: '客户/健康主数据', maas: 'Agent&MaaS 日报', aitable: '钉钉 AI 表格' };
  function renderEvo() {
    const loop = document.getElementById('wfEvoLoop'), list = document.getElementById('wfEvoList');
    if (!list) return;
    if (loop) loop.innerHTML = ['采集运行', '证据台账', '差距信号', '改进建议', '实施复测'].map(function (s, i) {
      return '<span class="tag' + (i === 3 ? ' b' : '') + '">' + s + '</span>' + (i < 4 ? '<i aria-hidden="true">→</i>' : '<i aria-hidden="true">⟲</i>');
    }).join('');
    if (!S.cap('worklog')) {
      list.innerHTML = '<div class="wf-empty">自进化以历史工作台账为证据底座：开通 worklog 能力并完成数据刷新后，此处自动生成建议。</div>';
      return;
    }
    const caps = window.__SA_CAPS__ || {}, lastRun = caps.lastRun || {};
    const srcName = function (k) { return (caps.caps && caps.caps[k] && caps.caps[k].t) || EVO_SRC[k] || k; };
    const items = [];
    /* ① 治理：采集链路失败/降级——证据底座不牢，先修复再谈进化 */
    const runs = Object.keys(lastRun).map(function (k) { return { name: srcName(k), at: String(lastRun[k].at || ''), state: lastRun[k].state }; });
    const err = runs.filter(function (x) { return x.state === 'error'; });
    const degraded = runs.filter(function (x) { return x.state === 'degraded'; }).sort(function (a, b) { return a.at.localeCompare(b.at); });
    if (err.length) items.push({ lv: '治理', cls: 'amber', title: err.length + ' 个数据源刷新失败：' + err.map(function (x) { return x.name; }).slice(0, 3).join('、') + (err.length > 3 ? ' 等' : ''), body: '失败期间沿用旧快照；按设置页提示恢复会话/口径后重跑，链路恢复是自进化的前提。' });
    if (degraded.length) items.push({ lv: '治理', cls: 'amber', title: degraded.length + ' 个数据源降级运行，最久的是「' + degraded[0].name + '」（' + degraded[0].at.slice(5, 10) + '）', body: '旧快照仍在支撑展示，但证据时效在衰减；按上次成功时间从旧到新逐个修复。' });
    /* ② 治理：LIVE 待入账积压——台账质量决定自进化输入口径 */
    const live = liveRows().length;
    if (live >= 5) items.push({ lv: '治理', cls: 'amber', title: '近实时清单有 ' + n(live) + ' 项工作待复核入账', body: '积压越久 AI 初分类失真越大；建议在执行台账按环节批量复核后入账，保持证据口径可信。' });
    /* ③ 推进：证据最厚环节 → 平台支撑优先级（账本自己指出该建设哪） */
    const top = M.stages.map(function (s) { return { s: s, c: totalCount(s.id) }; }).sort(function (a, b) { return b.c - a.c; })[0];
    if (top && top.c > 0) items.push({ lv: '推进', cls: 'b', title: '「' + top.s.no + ' ' + top.s.name + '」证据最厚（' + n(top.c) + ' 项），值得优先补平台支撑', body: top.s.next || '按环节建议落地下一步建设。' });
    /* ④ 推进：Top 重复模式 → 模板/Skill/数字员工晋级 */
    const rep = (W.repeat || []).filter(function (x) { return x.name !== '其他模式'; })[0];
    if (rep) items.push({ lv: '推进', cls: 'b', title: '重复模式「' + rep.name + '」累计 ' + n(rep.count) + ' 次，推进自动化晋级', body: (AUTO[rep.name] || '先统一输入输出，再判断是否自动化') + '；按 模板 → Skill → 数字员工 逐级晋升。' });
    /* ⑤ 观察：零证据环节——蓝图与实际工作错位 */
    const zero = M.stages.filter(function (s) { return totalCount(s.id) === 0; });
    if (zero.length) items.push({ lv: '观察', cls: 'blue', title: zero.length + ' 个环节暂无工作证据：' + zero.map(function (s) { return s.no + ' ' + s.name; }).join('、'), body: '蓝图环节与实际工作出现错位；要么补对应数据源，要么在下次蓝图修订时收敛环节。' });
    /* ⑥ 观察：台账规模——检索与复核质量随体量衰减 */
    if (W.total >= 500) items.push({ lv: '观察', cls: 'blue', title: '历史台账已达 ' + n(W.total) + ' 项，建议引入热度分层与季度归档', body: '近期高频条目常驻、冷数据按季度归档并保留可追溯链接，让台账在更大体量下仍可复核。' });
    list.innerHTML = items.length ? items.map(function (x) {
      return '<div class="wf-evo-item"><span class="tag ' + x.cls + '">' + x.lv + '</span><div><b>' + esc(x.title) + '</b><p>' + esc(x.body) + '</p></div></div>';
    }).join('') : '<div class="wf-empty">当前运行证据健康、分布均衡，暂无改进信号——继续保持采集即可。</div>';
  }

  function setStage(id, updateHash) {
    if (!M.stages.some(function (x) { return x.id === id; })) return;
    active = id; if (updateHash && location.hash !== '#' + id) history.replaceState(null, '', '#' + id);
    /* 环节卡可能从复盘分布等他 Tab 点击：先切回作战地图再滚动定位 */
    if (TABS && TABS.active !== 'map') TABS.set('map');
    renderPhases(); renderDetail();
    const detail = document.getElementById('wfDetail'); if (detail) detail.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /* LIVE 待复核区：本地 watcher 近实时清单；无快照/无条目 → 隐藏（未配置即隐藏约定） */
  function renderLive() {
    const sec = document.getElementById('wfLiveSec'), card = document.getElementById('wfLiveCard');
    if (!sec || !card) return;
    const L = window.__WORKLOG_LIVE__;
    const items = L && Array.isArray(L.items) ? L.items : [];
    const rows = items.filter(function (x) { return Date.now() - x.ts < 48 * 3600e3; }).slice(0, 50);
    if (!rows.length) { sec.hidden = true; card.hidden = true; return; }
    const stageName = function (id) { const s = M.stages.find(function (x) { return x.id === id; }); return s ? s.no + ' ' + s.name : '待分类'; };
    const fmtTs = function (ts) {
      const d = new Date(ts), p = function (x) { return String(x).padStart(2, '0'); };
      const today = new Date().toDateString() === d.toDateString();
      return (today ? '' : p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ') + p(d.getHours()) + ':' + p(d.getMinutes());
    };
    const confTag = function (x) {
      if (x.ledger) return '已入账';
      return x.confidence === 'high' ? '高置信' : x.confidence === 'medium' ? '中置信' : '待复核';
    };
    const okInst = (L.instances || []).filter(function (x) { return x.ok; }).length;
    sec.hidden = false; card.hidden = false;
    document.getElementById('wfLiveCount').textContent = '近 48h ' + rows.length + ' 项 · 待入账 ' + rows.filter(function (x) { return !x.ledger; }).length + ' 项';
    document.getElementById('wfLiveMeta').textContent = '采集于 ' + String(L.generatedAt || '').replace('T', ' ').slice(0, 16) + ' · 实例在线 ' + okInst + '/' + (L.instances || []).length;
    document.getElementById('wfLive').innerHTML = rows.map(function (x) {
      const titleHtml = x.url ? '<a href="' + esc(S.safeUrl(x.url)) + '" title="在 Obsidian 中打开">' + esc(x.title) + ' ↗</a>' : esc(x.title);
      return '<div><time>' + fmtTs(x.ts) + '</time>'
        + '<span class="wf-ledger-stage">' + esc(x.instance) + (x.source === 'human' ? '·人工' : '') + '</span>'
        + '<b>' + titleHtml + '</b>'
        + '<small>' + esc(stageName(x.stageId)) + ' · ' + confTag(x) + '</small></div>';
    }).join('');
  }

  S.boot(function () {
    TABS = S.panelTabs('#wfRoot', { persist: 'workflow' });
    if ((location.hash || '').length > 1) TABS.set('map'); /* 环节深链直达：无视上次停留的 Tab */
    renderHero(); renderPhases(); renderDetail(); renderDist(); renderRepeat(); renderLedger(); renderHeat(); renderCross(); renderLive(); renderEvo();
    document.addEventListener('click', function (e) { const b = e.target.closest('[data-wf-stage]'); if (b) setStage(b.dataset.wfStage, true); });
    const q = document.getElementById('wfQuery'), sel = document.getElementById('wfStageFilter');
    if (q) q.addEventListener('input', function (e) { ledgerQuery = e.target.value; renderLedger(); });
    if (sel) sel.addEventListener('change', function (e) { ledgerStage = e.target.value; renderLedger(); });
    window.addEventListener('hashchange', function () { setStage(location.hash.replace(/^#/, ''), false); });
  });
})();
