/* 驾驶舱：可选接入的业务快照（指标 / 日报 / 用量结构）· 右栏：注意力（SMART 五要素卡）
 * · 机会信号（群聊 AI 扫描）· 今日任务（桥 /reply/tasks）· 本周安排 · 群聊 @我 · 团队动态。
 * 驾驶舱数据口径：机会信号、今日任务、本周安排与团队动态。
 * 金额与口径以接入源为准；规则在 assets/models/cockpit-model.js 与 attention-model.js。 */
(function () {
  'use strict';
  const S = window.SA, M = window.OW_COCKPIT, OM = window.OW_OPPORTUNITY, esc = S.esc;
  let TABS = null, TABS_SIDE = null;
  let SIDE_PREF = null, SIDE_CLAIMED = false;
  /* 右栏默认落点是「机会」：机会块同步渲染，比任务块先到位；但 panelTabs 构造时所有 tab 都还是
   * hidden，后续块渲染会按可见顺序乱写落点，所以构造前先读一份用户真实偏好，再由 preferSide /
   * claimSide 收敛。用户明确选过其他 tab 就不再抢。 */
  function claimSide() {
    if (SIDE_CLAIMED || !TABS_SIDE) return;
    SIDE_CLAIMED = true;
    if (SIDE_PREF === 'tasks') TABS_SIDE.set('tasks');
  }
  function preferSide(id) {
    if (!SIDE_PREF || SIDE_PREF === id) TABS_SIDE.set(id);
  }
  /* 双栏各一组页级 Tab；块显隐走对应实例的 show，缺失时回退 hidden 属性 */
  function blkShow(id, el, on) {
    el.hidden = !on;
    const t = (id === 'sum' || id === 'maas' || id === 'agent') ? TABS : TABS_SIDE;
    if (t) t.show(id, on);
    syncStart();
  }
  /* 通用首启空态：所有业务块都隐藏时露出「从这里开始」，任一区块出现即收起 */
  function syncStart() {
    const box = document.getElementById('blkStart');
    if (!box) return;
    box.hidden = !!document.querySelector('#blkFocus:not([hidden]),#blkDaily:not([hidden]),#blkSeats:not([hidden]),#blkQwen:not([hidden]),.ppanel:not([hidden])');
  }
  function secShow(id, el, on) {
    el.hidden = !on;
    const p = el.closest('.ppanel');
    if (p && on) p.hidden = false;
  }

  /* 未开通即不传入模型：优先能力清单，缺失时回退为「快照已注入且非 unconfigured」 */
  function on(glob, cap, nonEmpty) {
    if (typeof S.cap === 'function' && !S.cap(cap)) return null;
    const o = window[glob];
    if (!o || o.status === 'unconfigured') return null;
    return nonEmpty && !nonEmpty(o) ? null : o;
  }
  function custProfiles() {
    if (typeof S.cap === 'function' && !S.cap('cust')) return null;
    const p = window.__CUST_PROFILES__;
    return p && Object.keys(p).length ? p : null;
  }
  function prefs() {
    try { return (JSON.parse(localStorage.getItem(S.userKey('sa.prefs')) || 'null') || {}).cockpit || {}; } catch (e) { return {}; }
  }
  /* 群聊机会是扫描快照：设置里明确关闭才隐藏；依赖（dws / AI）暂时失效仍展示最近一次扫描并标注 */
  function opsData() {
    if (S.capState && S.capState('ops') === 'disabled') return null;
    const o = window.__OPS__;
    if (!o || o.status === 'unconfigured') return null;
    return o;
  }

  function input() {
    const th = M.thresholds(prefs());
    const dt = on('__DINGTALK__', 'dingtalk', function (o) { return !!(o._fetchedAt || o.fetchedAt); });
    const ppl = on('__PPL__', 'ppl', function (o) { return !!o.fetchedAt; });
    const okr = on('__OKR__', 'okr', function (o) { return (o.objectives || []).length > 0; });
    /* 日报是 T+1 快照：刷新凭据（dws 会话）过期只影响下一轮取数，不该让整块既有快照消失。
     * 只有用户在设置里明确关闭该数据源（capState=disabled）才隐藏；unconfigured 仍展示最近快照并标注。 */
    const ad = (function () {
      if (S.capState && S.capState('aitableDaily') === 'disabled') return null;
      const o = window.__AITABLE_DAILY__;
      return o && o.status !== 'unconfigured' && o.date ? o : null;
    })();
    const wl = on('__WORKLOG__', 'worklog', function (o) { return (o.rows || []).length > 0; });
    const team = on('__TEAM__', 'team', function (o) { return !!(o._fetchedAt && (o.reports || []).length); });
    const ops = opsData();
    const profiles = custProfiles();
    const fresh = [];
    if (dt) fresh.push({ id: 'dingtalk', label: '钉钉办公', group: 'dingtalk', ms: dt._fetchedAt || dt.fetchedAt, staleH: th.staleDingtalkH });
    if (profiles) fresh.push({ id: 'cust', label: '客户池', group: 'cust', ms: window.__CUST_FETCHED_AT__, staleH: th.staleCustH });
    if (ppl) fresh.push({ id: 'ppl', label: '商务项目', group: 'ppl', ms: ppl.fetchedAt, staleH: th.stalePplH });
    if (okr) fresh.push({ id: 'okr', label: '目标', group: 'okr', ms: okr._fetchedAt || okr.generatedAt, staleH: th.staleOkrH });
    if (team) fresh.push({ id: 'team', label: '团队动态', group: 'team', ms: team._fetchedAt, bad: team.status === 'degraded' });
    const names = Object.assign({}, S.CUST_SHORT);
    Object.keys(S.CUST_META || {}).forEach(function (k) { names[k] = k; });
    return { now: Date.now(), th: prefs(), dingtalk: dt, ppl: ppl, okr: okr, aitable: ad, worklog: wl, team: team,
      ops: ops, profiles: profiles, custNames: names, fresh: fresh,
      health: window.__SA_HEALTH__ || null, sysstatus: window.__SYS_STATUS__ || null };
  }

  function custChip(row) {
    const name = row.cust || row.label || '';
    if (!name) return '';
    return S.atom.custChip(name, { plain: true });
  }

  /* ---- 业务日报：KPI 带 + 三板块（汇总 / 业务线 / 产品线），按数据日期分区（T+1） ---- */
  /* 日报金额本身就是万元（与 S.wan 的元→万元换算不同口径），直接两位小数；
   * 上游「新上量与放量」以元计量的极小金额会舍成 0.00，小额保留四位避免看起来没数据 */
  function wan2(v) {
    const n = +v;
    if (!isFinite(n)) return String(v);
    return Math.abs(n) < 0.01 && n !== 0 ? n.toFixed(4) : n.toFixed(2);
  }
  function signed(v) {
    const n = +v;
    if (v == null || !isFinite(n)) return '—';
    if (Math.abs(n) < 0.00005) return '0.00';
    return (n > 0 ? '+' : '') + wan2(v);
  }
  function pct(v) { return v == null ? '—' : (v > 0 ? '+' : '') + Number(v).toFixed(1) + '%'; }
  function stamp(s) { return String(s || '').slice(0, 16).replace('T', ' '); }
  function fmtN(v) { const n = +v; return isFinite(n) ? (Math.abs(n) >= 1000 ? n.toLocaleString('en-US') : String(n)) : '—'; }
  function arrow(v) { const n = +v; if (v == null || !isFinite(n) || Math.abs(n) < 0.00005) return 'dim'; return n > 0 ? 'up' : 'down'; }
  function dualTag(dual) { return dual ? ' <span class="tag amber" title="重点客户（两条产品线均有量）">双</span>' : ''; }
  function drvCell(r) {
    const drv = (r.models || []).slice(0, 2).map(function (d) {
      return '<span class="mi-drv">' + esc(d.model) + ' <b class="' + arrow(d.delta) + '">' + esc(signed(d.delta)) + '</b></span>';
    }).join(' ') || '<span class="dm-nil">—</span>';
    return '<td title="' + esc(r.attribution || '') + '">' + drv + '</td>';
  }
  function prevCur(r) {
    return '<td class="num">' + (r.prev == null ? '—' : wan2(r.prev)) + ' → <b>' + wan2(r.cur) + '</b></td>'
      + '<td class="num ' + arrow(r.delta) + '"><b>' + esc(signed(r.delta)) + '</b></td>'
      + '<td class="num ' + (r.pct == null ? 'dim' : arrow(r.pct)) + '">' + esc(pct(r.pct)) + '</td>';
  }
  /* 客户表的 Δ 可穿透：点击打开该客户全链（变化证据 → 动作 → 相关人 → 规划） */
  function prevCurD(r) {
    return '<td class="num">' + (r.prev == null ? '—' : wan2(r.prev)) + ' → <b>' + wan2(r.cur) + '</b></td>'
      + '<td class="num ' + arrow(r.delta) + '"><button class="drillnum" type="button" data-drillcust="' + esc(r.cust) + '" title="穿透该客户全链：变化证据 · 动作 · 相关人 · 规划">' + esc(signed(r.delta)) + '</button></td>'
      + '<td class="num ' + (r.pct == null ? 'dim' : arrow(r.pct)) + '">' + esc(pct(r.pct)) + '</td>';
  }

  function renderDaily(inp) {
    const box = document.getElementById('blkDaily');
    const v = M.aitableView({ aitable: inp.aitable });
    if (!v) { box.hidden = true; return null; }
    box.hidden = false;
    const k = v.kpi;
    const bits = ['数据日期 ' + esc(v.date), '更新于 ' + (v.fetchedAt ? esc(stamp(v.fetchedAt)) : '—')];
    if (v.href) bits.push('<a href="' + esc(S.safeUrl(v.href)) + '" target="_blank" rel="noopener">打开原表 ›</a>');
    /* 快照可用但刷新凭据失效：明确标注，避免把最近一次快照误当成今日新数据 */
    if (S.capState && S.capState('aitableDaily') === 'unconfigured') {
      bits.push('<span class="tag amber" title="dws 会话失效：展示最近一次快照，终端执行 dws auth login 后下一轮自动恢复">刷新凭据失效 · 最近快照</span>');
    }
    document.getElementById('adMeta').innerHTML = bits.join(' · ');
    document.getElementById('adDate').textContent = v.date.slice(5);

    const tr = v.trend || [];
    const prevTot = tr.length >= 2 && tr[tr.length - 1].date === v.date ? tr[tr.length - 2].total : null;
    const vs = v.verdictSummary.slice(0, 2).map(function (x) { return x.label + ' ' + x.n; }).join(' · ');
    const kpis = [
      { l: '合计', n: wan2(k.total), u: '万', d: k.totalPct == null ? '' : pct(k.totalPct), dc: arrow(k.totalPct),
        t: '合计日收入（万）· 环比 ' + pct(k.totalPct) + (prevTot != null ? ' · 前日 ' + wan2(prevTot) : '') + ' · 点击穿透变化构成', drill: 'total' },
      { l: '业务线', n: wan2(k.maas), u: '万', d: k.maasPct == null ? '' : pct(k.maasPct), dc: arrow(k.maasPct),
        t: '业务线日收入（万）· 环比 ' + pct(k.maasPct) + ' · 点击穿透变化构成', drill: 'maas' },
      { l: '产品线', n: wan2(k.agent), u: '万', d: k.agentPct == null ? '' : pct(k.agentPct), dc: arrow(k.agentPct),
        t: '产品线日收入（万）· 环比 ' + pct(k.agentPct) + ' · 点击穿透变化构成', drill: 'agent' },
      { l: '在用席位', n: k.seatTotal == null ? '—' : fmtN(k.seatTotal),
        d: k.seatDelta ? (k.seatDelta > 0 ? '+' : '') + k.seatDelta : '', dc: arrow(k.seatDelta),
        t: '在用席位合计 · 按产品拆分：' + (k.seatQoder == null ? '—' : k.seatQoder) + ' / ' + (k.seatQoderCn == null ? '—' : k.seatQoderCn)
          + ' / ' + (k.seatQwen == null ? '—' : k.seatQwen) + (k.seatDelta ? ' · Δ' + (k.seatDelta > 0 ? '+' : '') + k.seatDelta : '') + ' · 点击穿透产品与客户构成', drill: 'seat' },
      { l: '重点客户', n: String(v.campaign.length), t: '重点客户 · ' + (vs || '两条产品线均有量的客户') }
    ];
    document.getElementById('adKpis').innerHTML = kpis.map(function (x) {
      return '<span class="ad-k' + (x.drill ? ' drillable' : '') + '"' + (x.drill ? ' data-drill="' + x.drill + '" role="button" tabindex="0"' : '')
        + ' title="' + esc(x.t) + '"><span class="ad-l">' + esc(x.l) + '</span><b>' + esc(x.n) + '</b>'
        + (x.u ? '<u>' + x.u + '</u>' : '') + (x.d ? '<i class="' + x.dc + '">' + esc(x.d) + '</i>' : '') + '</span>';
    }).join('');

    return v;
  }

  /* ---- 汇总板块：结论与建议 + 重点客户 ---- */
  const KIND_CLS = { '增长驱动': 'green', '风险关注': 'red', '信号识别': 'blue', '席位运营': 'purple', '转化机会': 'amber' };
  const VERDICT_CLS = { '待转化机会': 'amber', 'MaaS为主': 'blue', 'Agent为主': 'purple', '已转向Agent': 'green' };
  function renderSum(v) {
    let any = false;
    const cs = document.getElementById('cnSec');
    if (!v.conclusions.length) { secShow('cn', cs, false); } else {
      any = true;
      secShow('cn', cs, true);
      document.getElementById('cnCount').textContent = v.conclusions.length;
      document.getElementById('cnList').innerHTML = v.conclusions.map(function (c) {
        const kc = KIND_CLS[c.kind] || (/^MaaS/.test(c.kind) ? 'blue' : /^Agent/.test(c.kind) ? 'purple' : '');
        const kind = c.kind ? '<span class="tag ' + kc + '">' + esc(c.kind) + '</span>' : '';
        const pri = c.priority ? '<span class="tag' + (c.priority === '高' ? ' b' : '') + '">' + esc(c.priority) + '</span>' : '';
        return '<div class="qrow"><div class="qi"><div class="qm"><div class="qa">' + kind + pri + ' ' + esc(c.text) + '</div>'
          + (c.cust ? '<div class="qe">' + custChip({ cust: c.cust }) + '</div>' : '') + '</div></div></div>';
      }).join('');
    }

    const cb = document.getElementById('cbSec');
    if (!v.campaign.length) { secShow('cb', cb, false); } else {
      any = true;
      secShow('cb', cb, true);
      document.getElementById('cbCount').textContent = v.campaign.length;
      document.getElementById('cbMeta').textContent = '产品线占比＝产品线收入 ÷ 合计 · 按合计降序';
      const hasVerdict = v.campaign.some(function (r) { return r.verdict; });
      document.getElementById('cbTable').innerHTML = '<table class="ctbl"><thead><tr><th>客户</th>'
        + '<th class="num">业务线（万）</th><th class="num">产品线（万）</th><th class="num">合计（万）</th>'
        + '<th class="num">产品线占比</th>' + (hasVerdict ? '<th>转化判断</th>' : '') + '</tr></thead><tbody>'
        + v.campaign.map(function (r) {
          return '<tr><td class="dm-c">' + custChip({ cust: r.cust }) + '</td>'
            + '<td class="num">' + (r.maas == null ? '<span class="dm-nil">—</span>' : wan2(r.maas)) + '</td>'
            + '<td class="num">' + (r.agent == null ? '<span class="dm-nil">—</span>' : wan2(r.agent)) + '</td>'
            + '<td class="num"><b>' + (r.total == null ? '<span class="dm-nil">—</span>' : wan2(r.total)) + '</b></td>'
            + '<td class="num ' + (r.agentPct == null ? 'dim' : '') + '">' + esc(r.agentPct == null ? '—' : r.agentPct.toFixed(1) + '%') + '</td>'
            + (hasVerdict ? '<td>' + (r.verdict ? '<span class="tag ' + (VERDICT_CLS[r.verdict] || '') + '">' + esc(r.verdict) + '</span>' : '<span class="dm-nil">—</span>') + '</td>' : '') + '</tr>';
        }).join('') + '</tbody></table>';
    }
    return any;
  }

  /* ---- 机会信号：群聊 AI 扫描 × 目标匹配（口径在 assets/models/opportunity-model.js） ---- */
  let OP_TRACK = 'all';
  function opAt(s) { return String(s || '').slice(0, 16).replace('T', ' '); }
  function opTrackTag(t) { return '<span class="tag ' + esc(t.color) + '">' + esc(t.short) + '</span>'; }
  function opEvidence(it) {
    if (!it.evidence) return '';
    if (it.evidenceVerified) {
      return '<blockquote class="op-ev ok"><span class="tag green" title="已在群消息原文中逐字定位">原话</span><q>' + esc(it.evidence) + '</q>'
        + (it.evidenceAt || it.evidenceSender ? '<span class="op-ev-m">' + esc([it.evidenceAt, it.evidenceSender].filter(Boolean).join(' · ')) + '</span>' : '')
        + '</blockquote>';
    }
    return '<blockquote class="op-ev"><span class="tag tbd" title="AI 给出的证据未能在原消息中逐字定位，按转述看，勿当客户原话">AI 转述</span><q>' + esc(it.evidence) + '</q></blockquote>';
  }
  function opCard(it) {
    const confCls = it.confidence === 'high' ? 'green' : it.confidence === 'low' ? 'tbd' : 'blue';
    return '<article class="op-card">'
      + '<div class="op-card-h"><div class="op-card-t">' + esc(it.title) + '</div>'
      + '<div class="op-fit" title="机会与目标、客户现状的匹配度（0-100）"><b>' + it.fit + '</b><small>匹配</small></div></div>'
      + '<div class="op-tags">' + S.atom.custChip(it.customer, { plain: true }) + it.trackLabels.map(opTrackTag).join('')
      + '<span class="tag ' + confCls + '">' + esc(it.confidenceLabel) + '</span><span class="tag tbd">' + esc(it.stageLabel) + '</span></div>'
      + (it.need ? '<p class="op-need">' + esc(it.need) + '</p>' : '')
      + opEvidence(it)
      + (it.action ? '<div class="op-act"><span>下一步</span>' + esc(it.action) + '</div>' : '')
      + '<div class="op-foot">' + (it.groups.length ? '来源：' + esc(it.groups.map(function (g) { return g.name; }).slice(0, 2).join(' · ')) : '')
      + (it.lastAt ? (it.groups.length ? ' · ' : '') + '最近 ' + esc(opAt(it.lastAt)) : '') + '</div>'
      + '</article>';
  }
  function opFilters(v) {
    if (v.total < 2) return '';
    return '<button type="button" class="chip' + (v.track === 'all' ? ' active' : '') + '" data-optrack="all">全部<span class="c">' + v.total + '</span></button>'
      + v.tracks.filter(function (t) { return t.n > 0; }).map(function (t) {
        return '<button type="button" class="chip' + (v.track === t.id ? ' active' : '') + '" data-optrack="' + t.id + '" title="' + esc(t.desc) + '">'
          + '<i class="op-dot ' + esc(t.color) + '"></i>' + esc(t.short) + '<span class="c">' + t.n + '</span></button>';
      }).join('');
  }
  function opHead(v) {
    const sc = v.scan || {};
    const bits = ['扫描 ' + (sc.groups || 0) + ' 群', (sc.messages || 0) + ' 条消息'];
    if (sc.aiCalls) bits.push('AI 提炼 ' + sc.aiCalls + ' 群');
    if (sc.cached) bits.push('沿用缓存 ' + sc.cached + ' 群');
    if (sc.deferred) bits.push('待补跑 ' + sc.deferred);
    if (sc.error) bits.push('失败 ' + sc.error);
    bits.push('更新 ' + (v.fetchedAt ? opAt(v.fetchedAt) : '—'));
    const capDown = S.capState && S.capState('ops') === 'unconfigured';
    const warn = capDown ? '<span class="tag amber" title="dws / AI 依赖未就绪：展示最近一次扫描结果，恢复后下一轮自动刷新">依赖未就绪 · 最近扫描</span>'
      : v.status === 'degraded' ? '<span class="tag amber" title="' + esc(v.note || '部分群未完成，展示已识别机会') + '">部分群未完成</span>' : '';
    return '<div class="op-hero-h"><span class="tag b">目标匹配</span><b>' + esc(v.strategy.headline || '目标快照未配置') + '</b>' + warn + '</div>'
      + '<div class="op-hero-m">' + esc(bits.join(' · ')) + '</div>'
      + (v.strategy.paths.length ? '<div class="op-paths">' + v.strategy.paths.map(function (p) { return '<span>' + esc(p) + '</span>'; }).join('') + '</div>' : '');
  }
  function opEmpty(v) {
    const sc = v.scan || {};
    return '<div class="card pad op-empty"><b>本轮未识别出与目标匹配的机会</b><p>已扫描 ' + (sc.groups || 0) + ' 个群、' + (sc.messages || 0) + ' 条消息，AI 提炼 ' + (sc.aiCalls || 0) + ' 个群'
      + (sc.deferred ? '，另有 ' + sc.deferred + ' 个群因预算或依赖未跑' : '') + '。下一轮刷新会自动补跑；也可以在群聊里多给客户一些具体需求信号。</p></div>';
  }
  function renderOpp(inp) {
    const box = document.getElementById('blkOpp');
    if (!box || !OM) return null;
    const ops = inp && inp.ops;
    if (!ops) {
      box.hidden = true;
      if (TABS_SIDE) TABS_SIDE.show('opp', false);
      return null;
    }
    let v = OM.view({ ops: ops }, { track: OP_TRACK });
    if (v && OP_TRACK !== 'all' && !v.counts[OP_TRACK]) { OP_TRACK = 'all'; v = OM.view({ ops: ops }, { track: 'all' }); }
    if (!v) {
      box.hidden = true;
      if (TABS_SIDE) TABS_SIDE.show('opp', false);
      return null;
    }

    document.getElementById('opHead').innerHTML = opHead(v);
    const sec = document.getElementById('opSec'), empty = document.getElementById('opEmpty');
    if (!v.shown.length) {
      sec.hidden = true; empty.hidden = false; empty.innerHTML = opEmpty(v);
    } else {
      sec.hidden = false; empty.hidden = true;
      document.getElementById('opCount').textContent = v.track === 'all' ? v.total : v.shown.length + ' / ' + v.total;
      document.getElementById('opMeta').textContent = '按匹配度排序 · 原话证据优先 · 点客户打开全链';
      document.getElementById('opFilters').innerHTML = opFilters(v);
      document.getElementById('opList').innerHTML = v.shown.map(opCard).join('');
    }
    blkShow('opp', box, true);
    if (TABS_SIDE) {
      TABS_SIDE.setCount('opp', v.total);
      preferSide('opp');
    }
    return v;
  }

  /* ---- 业务线板块：客户 TOP10 / 模型 TOP10 / 新增与增长 / 场景归因 ---- */
  function renderMaasTab(v) {
    let any = false;
    const mc = document.getElementById('mcSec');
    if (!v.custTop10.maas.length) { secShow('mc', mc, false); } else {
      any = true;
      secShow('mc', mc, true);
      document.getElementById('mcCount').textContent = v.custTop10.maas.length;
      document.getElementById('mcMeta').textContent = '按变化额绝对值排序 · 另一侧为该客户同日产品线收入';
      document.getElementById('mcTable').innerHTML = '<table class="ctbl"><thead><tr><th class="num">#</th><th>客户</th>'
        + '<th class="num">前日 → 当日</th><th class="num">变化额（万）</th><th class="num">环比</th>'
        + '<th class="num">产品线（万）</th><th>主要驱动模型</th></tr></thead><tbody>'
        + v.custTop10.maas.map(function (r) {
          return '<tr><td class="num dim">' + r.rank + '</td><td class="dm-c">' + custChip({ cust: r.cust }) + dualTag(r.dual) + '</td>'
            + prevCurD(r)
            + '<td class="num ' + (r.otherGaap == null ? 'dim' : '') + '">' + (r.otherGaap == null ? '—' : wan2(r.otherGaap)) + '</td>'
            + drvCell(r) + '</tr>';
        }).join('') + '</tbody></table>';
    }

    const mo = document.getElementById('moSec');
    if (!v.modelTop10.length) { secShow('mo', mo, false); } else {
      any = true;
      secShow('mo', mo, true);
      document.getElementById('moCount').textContent = v.modelTop10.length;
      document.getElementById('moTable').innerHTML = '<table class="ctbl"><thead><tr><th class="num">#</th><th>模型</th>'
        + '<th class="num">前日 → 当日</th><th class="num">变化额（万）</th><th class="num">环比</th></tr></thead><tbody>'
        + v.modelTop10.map(function (r) {
          return '<tr><td class="num dim">' + r.rank + '</td><td class="dm-c"><code class="mono">' + esc(r.name) + '</code></td>'
            + prevCur(r) + '</tr>';
        }).join('') + '</tbody></table>';
    }

    const launches = v.launches.new.concat(v.launches.surge);
    const ln = document.getElementById('lnSec');
    if (!launches.length) { secShow('ln', ln, false); } else {
      any = true;
      secShow('ln', ln, true);
      document.getElementById('lnCount').textContent = launches.length;
      document.getElementById('lnMeta').textContent = '新增 ' + v.launches.new.length + ' · 显著增长 ' + v.launches.surge.length;
      document.getElementById('lnTable').innerHTML = '<table class="ctbl"><thead><tr><th>类型</th><th>客户</th><th>模型</th>'
        + '<th class="num">前日 → 当日</th><th class="num">变化额（万）</th><th class="num">增幅</th><th>信号</th></tr></thead><tbody>'
        + launches.map(function (l) {
          return '<tr><td><span class="tag ' + (l.kind === 'new' ? 'green' : 'blue') + '">' + (l.kind === 'new' ? '新增' : '显著增长') + '</span></td>'
            + '<td class="dm-c">' + custChip({ cust: l.cust }) + '</td>'
            + '<td><code class="mono">' + esc(l.model) + '</code></td>'
            + '<td class="num">' + (l.prev == null ? '—' : wan2(l.prev)) + ' → <b>' + wan2(l.cur) + '</b></td>'
            + '<td class="num ' + arrow(l.delta) + '"><b>' + esc(signed(l.delta)) + '</b></td>'
            + '<td class="num ' + (l.pct == null ? 'dim' : arrow(l.pct)) + '">' + esc(pct(l.pct)) + '</td>'
            + '<td>' + (l.versionSignal ? '<span class="tag amber">版本升级</span>' : '<span class="dm-nil">—</span>') + '</td></tr>';
        }).join('') + '</tbody></table>';
    }

    const sc = document.getElementById('scSec');
    if (!v.scenarios.length) { secShow('sc', sc, false); } else {
      any = true;
      secShow('sc', sc, true);
      document.getElementById('scCount').textContent = v.scenarios.length;
      document.getElementById('scList').innerHTML = v.scenarios.map(function (s) {
        return '<div class="card sc-card"><div class="sc-h">' + custChip({ cust: s.cust })
          + (s.ability ? '<span class="tag">' + esc(s.ability) + '</span>' : '')
          + (s.single == null ? '' : '<span class="tag ' + (s.single ? 'blue' : '') + '">' + (s.single ? '单场景驱动' : '多模型并行') + '</span>') + '</div>'
          + (s.mix ? '<div class="sc-mix">' + esc(s.mix) + '</div>' : '')
          + '<div class="sc-t">' + esc(s.scene) + '</div>'
          + (s.advice ? '<div class="sc-a"><b>跟进</b>' + esc(s.advice) + '</div>' : '') + '</div>';
      }).join('');
    }
    return any;
  }

  /* ---- 用量结构变化：置顶常显，不随板块 Tab 切换 ---- */
  function renderSeats(v) {
    const box = document.getElementById('blkSeats');
    const seats = v.seats, keys = Object.keys(seats);
    if (!keys.length) { box.hidden = true; return; }
    box.hidden = false;
    document.getElementById('sdCount').textContent = keys.length;
    document.getElementById('sdList').innerHTML = keys.map(function (pk) {
      const item = seats[pk], mks = Object.keys(item.metrics || {});
      return '<div class="card sd-card drillable" data-drill="seat" title="点击穿透用量变化构成（产品明细与客户近似归因）"><div class="sd-t">' + esc(item.product || pk) + '</div>'
        + mks.map(function (mk) {
          const m = item.metrics[mk];
          return '<div class="sd-m"><span class="sd-k">' + esc(mk) + '</span>'
            + '<span class="sd-v">' + (m.prev == null ? '—' : fmtN(m.prev)) + ' → <b>' + (m.cur == null ? '—' : fmtN(m.cur)) + '</b>'
            + (m.delta ? ' <i class="' + arrow(m.delta) + '">' + (m.delta > 0 ? '+' : '') + fmtN(m.delta) + '</i>' : '')
            + (m.unit ? '<u>' + esc(m.unit) + '</u>' : '') + '</span></div>'
            + (m.note ? '<div class="sd-note">' + esc(m.note) + '</div>' : '');
        }).join('') + '</div>';
    }).join('');
  }

  /* ---- 核心指标：产品线日收入 / 席位分配率 / 席位使用率（置顶放大，点击穿透构成） ---- */
  function renderFocus(v) {
    const box = document.getElementById('blkFocus');
    if (!box) return;
    const k = v.kpi || {}, q = v.qwen;
    const trend = (v.trend || []).filter(function (t) { return t && t.agent != null; });
    const tiles = [];
    if (k.agent != null) {
      const prev = trend.filter(function (t) { return t.date < v.date; }).slice(-1)[0] || null;
      const share = k.total ? k.agent / k.total * 100 : null;
      const series = trend.slice(-14);
      const max = Math.max.apply(null, series.map(function (t) { return +t.agent || 0; }).concat([0.0001]));
      const spark = series.length >= 2 ? '<div class="fc-spark" aria-hidden="true">' + series.map(function (t) {
        return '<i' + (t.date === v.date ? ' class="on"' : '') + ' style="height:' + Math.max(4, Math.round((+t.agent || 0) / max * 100))
          + '%" title="' + esc(String(t.date).slice(5) + ' · ' + wan2(t.agent) + ' 万') + '"></i>';
      }).join('') + '</div>' : '';
      tiles.push('<div class="card fc-card" data-tone="purple" data-drill="agent" role="button" tabindex="0" title="产品线日收入与近 14 天走势 · 点击穿透变化构成">'
        + '<div class="fc-top"><span class="fc-l">产品线收入</span><span class="tag purple">日收入</span><span class="fc-date">' + esc(v.date.slice(5)) + '</span></div>'
        + '<div class="fc-main"><b>' + wan2(k.agent) + '</b><u>万元</u>'
        + (k.agentPct == null ? '' : '<i class="' + arrow(k.agentPct) + '">' + esc(pct(k.agentPct)) + '</i>') + '</div>'
        + '<div class="fc-sub">占合计 ' + (share == null ? '—' : share.toFixed(1) + '%')
        + (prev ? ' · 前日 ' + wan2(prev.agent) + ' 万' : '') + '</div>' + spark + '</div>');
    }
    const qr = (q && q.rates) || {}, meta = (q && q.allocMeta) || null;
    if (qr.alloc != null && meta) {
      const other = (v.allocRows || []).filter(function (r) { return !r.primary; })[0] || null;
      const asOf = String(meta.asOf || v.date);
      const note = meta.fallback ? '已分配数据截至 ' + asOf.slice(5) + '，本分区未更新' : '数据日 ' + asOf.slice(5);
      tiles.push('<div class="card fc-card" data-tone="amber" data-drill="seat" role="button" tabindex="0" title="分配率＝已分配 ÷ 在用 · 点击穿透席位构成">'
        + '<div class="fc-top"><span class="fc-l">席位分配率</span><span class="tag">订阅</span></div>'
        + '<div class="fc-main"><b>' + qr.alloc.toFixed(1) + '</b><u>%</u></div>'
        + '<div class="fc-track"><i style="width:' + Math.min(100, qr.alloc) + '%"></i></div>'
        + '<div class="fc-sub">已分配 ' + fmtN(meta.assigned) + ' / 在用 ' + fmtN(meta.seats) + '</div>'
        + '<div class="fc-foot">' + esc(note) + (other ? ' · ' + esc(other.name) + ' ' + other.pct.toFixed(1) + '%' : '') + '</div></div>');
    } else {
      tiles.push('<div class="card fc-card" data-tone="amber"><div class="fc-top"><span class="fc-l">席位分配率</span><span class="tag">订阅</span></div>'
        + '<div class="fc-main"><b>—</b><u>%</u></div><div class="fc-foot">最新分区未产出「已分配席位」，暂无法计算分配率</div></div>');
    }
    if (qr.use != null) {
      const active = q.active ? q.active.cur : null, seats = q.seats ? q.seats.cur : null;
      const foot = [];
      if (qr.paidShare != null) foot.push('付费占比 ' + qr.paidShare.toFixed(1) + '%');
      if (qr.activeAlloc != null) foot.push('已分配活跃率 ' + qr.activeAlloc.toFixed(1) + '%');
      tiles.push('<div class="card fc-card" data-tone="green" data-drill="seat" role="button" tabindex="0" title="使用率＝当日活跃席位 ÷ 在用席位 · 点击穿透席位构成">'
        + '<div class="fc-top"><span class="fc-l">席位使用率</span><span class="tag">订阅</span></div>'
        + '<div class="fc-main"><b>' + qr.use.toFixed(1) + '</b><u>%</u>'
        + (q.active && q.active.delta ? '<i class="' + arrow(q.active.delta) + '">' + (q.active.delta > 0 ? '+' : '') + fmtN(q.active.delta) + '</i>' : '') + '</div>'
        + '<div class="fc-track"><i style="width:' + Math.min(100, qr.use) + '%"></i></div>'
        + '<div class="fc-sub">活跃 ' + fmtN(active) + ' / 在用 ' + fmtN(seats) + '</div>'
        + '<div class="fc-foot">' + esc(foot.join(' · ') || '当日活跃口径') + '</div></div>');
    } else {
      tiles.push('<div class="card fc-card" data-tone="green"><div class="fc-top"><span class="fc-l">席位使用率</span><span class="tag">订阅</span></div>'
        + '<div class="fc-main"><b>—</b><u>%</u></div><div class="fc-foot">最新分区未产出「当日消耗 credits 席位」，暂无法计算使用率</div></div>');
    }
    box.hidden = false;
    document.getElementById('fcDate').textContent = v.date.slice(5);
    document.getElementById('fcList').innerHTML = tiles.join('');
  }

  /* ---- 用量与付费结构（口径见悬浮提示；使用率/分配率见上方核心指标） ---- */
  function renderQwen(v) {
    const box = document.getElementById('blkQwen');
    const q = v.qwen;
    if (!q) { box.hidden = true; return; }
    box.hidden = false;
    document.getElementById('qwDate').textContent = v.date.slice(5);
    const cur = function (m) { return m && m.cur != null ? m.cur : null; };
    const fv = function (n) { return n == null ? '—' : fmtN(n); };
    const paidShare = q.rates.paidShare, activeAlloc = q.rates.activeAlloc;
    const cUnit = (q.credits && q.credits.unit) || 'Credits';
    const ac = cur(q.active), cc = cur(q.credits);
    let perN = null, perU = '';
    if (cc != null && ac) {
      if (cUnit === '万元') { perN = Math.round(cc / ac * 10000); perU = '元'; }
      else { perN = Math.round(cc / ac * 100) / 100; perU = cUnit; }
    }
    const cards = [
      { l: '积分消耗', n: fv(cc), u: cUnit,
        d: q.credits && q.credits.pct != null ? pct(q.credits.pct) : '', dc: arrow(q.credits && q.credits.pct),
        s: '前日 ' + fv(q.credits && q.credits.prev),
        t: '当日消耗 Credits 与环比（单位沿用上游口径）' },
      { l: '人均积分', n: perN == null ? '—' : fmtN(perN), u: perU,
        s: '活跃 ' + fv(ac) + ' 席位',
        t: '人均＝当日消耗 ÷ 当日活跃席位；上游单位为万元时按元换算' },
      { l: '付费 / 试用', n: fv(cur(q.paid)), u: '付费',
        s: '试用 ' + fv(cur(q.trial)) + ' · 付费占比 ' + (paidShare == null ? '—' : paidShare.toFixed(1) + '%'),
        t: '付费权益席位 / 免费试用席位；当日收入 ' + (cur(q.gaap) == null ? '—' : cur(q.gaap) + ' 万元') },
      { l: '已分配活跃率', n: activeAlloc == null ? '—' : activeAlloc.toFixed(1), u: '%',
        s: '活跃 ' + fv(ac) + ' / 已分配 ' + fv(q.allocMeta && q.allocMeta.assigned),
        t: '已分配活跃率＝当日活跃席位 ÷ 已分配席位；已分配席位取最近一次上游口径' }
    ];
    let trendHtml = '';
    if (q.trend.length >= 2) {
      const tr = q.trend.slice(-14);
      const max = Math.max.apply(null, tr.map(function (t) { return +t.credits || 0; }).concat([1]));
      trendHtml = '<div class="qw-trend"><div class="qw-trend-h">近 ' + tr.length + ' 天 · 积分消耗（' + esc(cUnit) + '）· 悬停看使用率</div>'
        + '<div class="ex-bars">' + tr.map(function (t) {
          const h = Math.max(4, Math.round((+t.credits || 0) / max * 100));
          return '<div class="ex-bar" style="height:' + h + '%" title="' + esc(String(t.date).slice(5) + ' · ' + cUnit + ' ' + fv(t.credits)
            + ' · 使用率 ' + (t.useRate == null ? '—' : t.useRate + '%') + ' · 活跃 ' + fv(t.active)) + '"><i></i></div>';
        }).join('') + '</div>'
        + '<div class="ex-bars-x"><span>' + esc(String(tr[0].date).slice(5)) + '</span><span>' + esc(String(tr[tr.length - 1].date).slice(5)) + '</span></div></div>';
    }
    /* 上游分区会缺指标（2026-10-29 全天没有活跃/已分配/Credits 行）：说清楚缺什么，别让 — 看起来像 0 */
    const gaps = [];
    if (!q.active) gaps.push('活跃席位数');
    if (!q.assigned && !(q.allocMeta && q.allocMeta.fallback)) gaps.push('已分配席位');
    if (!q.credits) gaps.push('Credits 消耗');
    const gapHtml = gaps.length
      ? '<div class="qw-gap">本分区未产出 ' + esc(gaps.join(' / ')) + '，对应指标暂缺，上游恢复产出口径后自动补齐</div>' : '';
    const fallbackHtml = q.allocMeta && q.allocMeta.fallback
      ? '<div class="qw-note">已分配席位沿用 ' + esc(String(q.allocMeta.asOf).slice(5)) + ' 数据（本分区未更新），分配率与已分配活跃率按该值计算</div>' : '';
    document.getElementById('qwBody').innerHTML = '<div class="qw-grid">' + cards.map(function (x) {
      return '<div class="qw-k" title="' + esc(x.t) + '"><span class="qw-l">' + esc(x.l) + '</span>'
        + '<span class="qw-v"><b>' + esc(x.n) + '</b>' + (x.u ? '<u>' + esc(x.u) + '</u>' : '')
        + (x.d ? '<i class="' + x.dc + '">' + esc(x.d) + '</i>' : '') + '</span>'
        + '<span class="qw-s">' + esc(x.s) + '</span></div>';
    }).join('') + '</div>' + fallbackHtml + gapHtml + trendHtml;
  }

  /* ---- 产品线板块：产品变化 / 客户 TOP10 ---- */
  function renderAgentTab(v) {
    let any = false;
    const pc = document.getElementById('pcSec');
    if (!v.productChanges.length) { secShow('pc', pc, false); } else {
      any = true;
      secShow('pc', pc, true);
      document.getElementById('pcCount').textContent = v.productChanges.length;
      document.getElementById('pcTable').innerHTML = '<table class="ctbl"><thead><tr><th class="num">#</th><th>产品</th>'
        + '<th class="num">前日 → 当日</th><th class="num">变化额（万）</th><th class="num">环比</th></tr></thead><tbody>'
        + v.productChanges.map(function (r) {
          return '<tr><td class="num dim">' + r.rank + '</td><td class="dm-c"><b>' + esc(r.name) + '</b></td>'
            + prevCur(r) + '</tr>';
        }).join('') + '</tbody></table>';
    }

    const ac = document.getElementById('acSec');
    if (!v.custTop10.agent.length) { secShow('ac', ac, false); } else {
      any = true;
      secShow('ac', ac, true);
      document.getElementById('acCount').textContent = v.custTop10.agent.length;
      document.getElementById('acMeta').textContent = '按变化额绝对值排序 · 另一侧为该客户同日业务线收入';
      document.getElementById('acTable').innerHTML = '<table class="ctbl"><thead><tr><th class="num">#</th><th>客户</th><th>主要产品</th>'
        + '<th class="num">前日 → 当日</th><th class="num">变化额（万）</th><th class="num">环比</th>'
        + '<th class="num">业务线（万）</th><th class="num">产品线占比</th><th>归因说明</th></tr></thead><tbody>'
        + v.custTop10.agent.map(function (r) {
          return '<tr><td class="num dim">' + r.rank + '</td><td class="dm-c">' + custChip({ cust: r.cust }) + dualTag(r.dual) + '</td>'
            + '<td>' + (r.product ? '<span class="tag purple">' + esc(r.product) + '</span>' : '<span class="dm-nil">—</span>') + '</td>'
            + prevCurD(r)
            + '<td class="num ' + (r.otherGaap == null ? 'dim' : '') + '">' + (r.otherGaap == null ? '—' : wan2(r.otherGaap)) + '</td>'
            + '<td class="num ' + (r.agentPct == null ? 'dim' : '') + '">' + esc(r.agentPct == null ? '—' : r.agentPct.toFixed(1) + '%') + '</td>'
            + '<td class="dm-note" title="' + esc(r.attribution || '') + '">' + (r.attribution ? '<div class="dm-t">' + esc(r.attribution) + '</div>' : '<span class="dm-nil">—</span>') + '</td></tr>';
        }).join('') + '</tbody></table>';
    }
    return any;
  }

  /* ---- 右栏：今日任务（待回复识别 · 桥 GET /reply/tasks） ----
   * 判定结论在本机 sqlite 里、不进 data/ 快照，所以这一块只能桥在线时渲染；桥离线或本机模型缺失
   * （available!==true）整块隐藏，与消息中心「未配置即隐藏」同口径。完成/忽略会连带压掉消息中心那条候选，
   * 两处不再各催一遍；因此误点必须能撤销，列表顶部给 8 秒撤销条。 */
  const TK = { data: null, err: '', busy: '', undo: null, undoTm: null };
  function tkNote(e) { return (e && (e.message || String(e))) || '未知错误'; }
  function tkItem(x) {
    const off = TK.busy ? ' disabled' : '';
    const tags = '<span class="tag' + (x.urgCls ? ' ' + x.urgCls : '') + '">' + esc(x.urgText || '待回复') + '</span>'
      + (x.channel ? '<span class="tag">' + esc(x.channel) + (x.single ? '单聊' : '群') + '</span>' : '')
      + (x.wait ? '<span class="tag">' + esc(x.wait) + '</span>' : '')
      + (x.lowConf ? '<span class="tag amber" title="模型置信度低，宁可多列一条也别漏">待确认</span>' : '');
    return '<div class="qrow tk-row">'
      + '<div class="qi"><div class="qm">'
      + '<div class="qa">' + custChip({ cust: x.cust, label: x.conv }) + ' ' + esc(x.title) + '</div>'
      + (x.reason ? '<div class="tk-rs">' + esc(x.reason) + '</div>' : '')
      + '<div class="qe">' + tags + (x.hint ? '<span class="qs">' + esc(x.hint) + '</span>' : '') + '</div>'
      + (x.owner ? '<div class="tk-own">建议指派 <b>' + esc(x.owner) + '</b></div>' : '')
      + '</div><div class="tk-act">'
      + '<a class="qgo" href="' + esc(S.safeUrl(x.href)) + '">消息中心 ›</a>'
      + '<button class="btn xs" type="button" data-a="done" data-fp="' + esc(x.fp) + '"' + off + '>完成</button>'
      + '<button class="btn xs" type="button" data-a="ignored" data-fp="' + esc(x.fp) + '"' + off + '>忽略</button>'
      + '</div></div></div>';
  }
  /* 过滤账：被规则/模型判掉的去向要看得见，否则「19 条待回复只剩 4 项」像是漏了 */
  function tkFiltered(v) {
    const parts = v.dropped.map(function (d) { return d.l + ' ' + d.n; });
    if (v.unjudged) parts.push('待判定 ' + v.unjudged);
    return parts.length ? '<div class="tk-note">已判掉 ' + parts.join(' · ') + '</div>' : '';
  }
  function renderTasks() {
    const box = document.getElementById('blkTasks');
    const v = M.taskFeed({ tasks: TK.data, now: Date.now() });
    if (!v) { blkShow('tasks', box, false); return; }
    blkShow('tasks', box, true);
    claimSide();
    document.getElementById('tkCount').textContent = v.total;
    if (TABS_SIDE) TABS_SIDE.setCount('tasks', v.total || '');
    document.getElementById('tkMeta').textContent = v.scanned + ' 条待回复 → ' + v.total + ' 项任务'
      + (v.updatedAgo ? ' · 判定于 ' + v.updatedAgo : '')
      + (v.running ? ' · 识别中…' : '');
    const undo = TK.undo
      ? '<div class="tk-undo">已标记「' + esc(TK.undo.label) + '」，消息中心那条也不再提醒。'
        + '<button class="btn xs" type="button" data-a="undo">撤销</button></div>'
      : '';
    const err = TK.err ? '<div class="tk-err">' + esc(TK.err) + '</div>' : '';
    const root = document.getElementById('taskFeed');
    if (!v.total) {
      root.innerHTML = err + '<div class="card"><div class="wk-none">' + esc(v.empty) + '</div>' + tkFiltered(v) + '</div>';
      return;
    }
    root.innerHTML = err + undo + v.sections.filter(function (s) { return s.count; }).map(function (s) {
      return '<div class="td-sec"><div class="wk-h' + (s.id === 'nobody' ? ' over' : '') + '">' + esc(s.title)
        + '<span class="qcnt">' + s.count + '</span><span class="tk-d">' + esc(s.desc) + '</span></div>'
        + '<div class="card qlist">' + s.items.map(tkItem).join('') + '</div></div>';
    }).join('') + '<div class="card">' + tkFiltered(v) + '</div>';
  }
  function loadTasks() {
    return S.bridge.get('/reply/tasks', 8000).then(function (j) {
      TK.data = j && j.ok ? j : null;
      TK.err = '';
      renderTasks();
    }).catch(function () { TK.data = null; TK.err = ''; renderTasks(); });
  }
  function tkState(fp, state) {
    TK.busy = fp;
    renderTasks();
    return S.bridge.post('/reply/tasks/state', { fp: fp, state: state }, 8000).then(function (j) {
      TK.busy = '';
      if (!j || !j.ok) { TK.err = '操作失败：' + ((j && j.note) || '桥应答异常'); renderTasks(); return; }
      if (j.tasks) TK.data = j.tasks;
      clearTimeout(TK.undoTm);
      TK.undo = state === 'todo' ? null : { fp: fp, label: state === 'done' ? '完成' : '忽略' };
      if (TK.undo) TK.undoTm = setTimeout(function () { TK.undo = null; renderTasks(); }, 8000);
      TK.err = '';
      renderTasks();
    }).catch(function (e) { TK.busy = ''; TK.err = '操作失败：' + tkNote(e); renderTasks(); });
  }

  /* ---- 右栏：本周安排 ---- */
  function evRow(e) {
    const deals = e.deals.map(function (d) {
      return '<div class="wk-dl"><span class="tag' + (d.stage && d.stage !== '潜在商机' ? ' b' : '') + '">' + esc(d.stage || '未标阶段') + '</span>'
        + '<span class="nm">' + esc(d.name) + '</span>'
        + (d.price ? '<span>' + esc(S.wan(d.price)) + ' 万</span>' : '')
        + (d.node ? '<span class="nd">' + esc(d.node) + '</span>' : '') + '</div>';
    }).join('');
    const rest = e.dealTotal > e.deals.length
      ? '<div class="wk-more">另有 ' + (e.dealTotal - e.deals.length) + ' 个项目'
        + (e.dealPotential ? '（含 ' + e.dealPotential + ' 个潜在项目）' : '') + '</div>'
      : '';
    return '<div class="wk-ev"><div class="wk-t">' + esc(e.time) + '</div><div class="wk-m">'
      + '<div class="wk-ti">' + custChip({ cust: e.cust }) + esc(e.title) + '</div>'
      + (deals ? '<div class="wk-deals">' + deals + '</div>' : '<div class="wk-more">该客户暂无商务项目记录</div>')
      + rest + '</div>'
      + '<a class="qgo" href="' + esc(S.safeUrl(e.href)) + '">钉钉日程 ›</a></div>';
  }
  function renderWeek(inp) {
    const box = document.getElementById('blkWeek');
    const v = M.weekPlan(inp);
    if (!v) { blkShow('week', box, false); return; }
    blkShow('week', box, true);
    document.getElementById('wkCount').textContent = v.eventCount;
    document.getElementById('wkMeta').textContent = v.eventCount + ' 场客户会议 · ' + v.custCount + ' 个客户 · 未来 ' + v.span + ' 天'
      + (v.hasPpl ? ' · 已关联商务项目' : ' · 商务项目未配置');
    const root = document.getElementById('weekPlan');
    if (!v.days.length) {
      root.innerHTML = '<div class="card"><div class="wk-none">未来 ' + v.span + ' 天没有匹配到客户的日程。日程按客户词典匹配，内部会议不进入驾驶舱。</div></div>';
      return;
    }
    root.innerHTML = v.days.map(function (d) {
      return '<div class="wk-day"><div class="wk-h' + (d.isToday ? ' today' : '') + '">' + esc(d.label)
        + (d.isToday ? ' · 今天' : '') + '<span class="qcnt">' + d.items.length + '</span></div>'
        + '<div class="card wk-list">' + d.items.map(evRow).join('') + '</div></div>';
    }).join('');
  }

  /* ---- 右栏：群聊 @我（单聊 / 内部群不进驾驶舱） ---- */
  function tdItem(i) {
    const due = i.dueText ? '<span class="tag' + (i.bucket === 'over' ? ' red' : '') + '">' + esc(i.dueText) + '</span>' : '';
    return '<div class="qrow"><div class="qi"><div class="qm"><div class="qa">' + custChip({ cust: i.cust }) + ' ' + esc(i.title) + '</div>'
      + '<div class="qe"><span class="tag blue">@我 ×' + (i.count || 1) + '</span>' + due
      + (i.detail ? '<span class="qs">' + esc(i.detail) + '</span>' : '') + '</div></div>'
      + '<a class="qgo" href="' + esc(S.safeUrl(i.href)) + '">' + esc(i.go) + ' ›</a></div></div>';
  }
  function renderTodo(inp) {
    const box = document.getElementById('blkTodo');
    const v = M.todoFeed(inp);
    if (!v) { blkShow('todo', box, false); return; }
    blkShow('todo', box, true);
    document.getElementById('tdCount').textContent = v.total;
    document.getElementById('tdMeta').textContent = v.convCount + ' 个群有 @我 · 同群合并 · 近 ' + v.th.atMaxD + ' 天';
    const root = document.getElementById('todoFeed');
    if (!v.total) {
      root.innerHTML = '<div class="card"><div class="wk-none">群聊没有需要回复的 @我，单聊不进驾驶舱。</div></div>';
      return;
    }
    root.innerHTML = M.TODO_BUCKETS.map(function (b) {
      const list = v.buckets[b.id];
      if (!list.length) return '';
      return '<div class="td-sec"><div class="wk-h' + (b.id === 'over' ? ' over' : '') + '">' + esc(b.t)
        + '<span class="qcnt">' + list.length + '</span></div><div class="card qlist">' + list.map(tdItem).join('') + '</div></div>';
    }).join('');
  }

  /* ---- 右栏：团队动态（日志收件箱 → M.teamFeed 聚合） ----
   * 成员在客户侧的新进展优先；无 AI 判定时回退各成员最新一篇，整块隐藏与「未配置即隐藏」同口径 */
  const TM_KIND_CLS = { '风险': 'red', '商机': 'green', '交付': 'blue', '协同': 'purple' };
  function tmItem(x) {
    const role = x.cls === 'sa' ? ['负责人', 'green'] : x.cls === 'bte' ? ['协作', 'blue'] : ['成员', ''];
    const kc = TM_KIND_CLS[x.kind];
    return '<div class="qrow"><div class="qi"><div class="qm">'
      + '<div class="qa"><span class="tag ' + role[1] + '">' + role[0] + '</span> <b>' + esc(x.name) + '</b>'
      + (x.important ? ' <span class="tag red">关注</span>' : '')
      + (x.kind && !x.important ? ' <span class="tag ' + (kc || '') + '">' + esc(x.kind) + '</span>' : '')
      + (x.cust ? ' ' + custChip({ cust: x.cust }) : '')
      + ' <span class="qs">' + esc(String(x.at || '').slice(5, 10)) + '</span></div>'
      + '<div class="tk-rs">' + esc(x.text) + '</div>'
      + '</div></div></div>';
  }
  function renderTeam(inp) {
    const box = document.getElementById('blkTeam');
    const v = M.teamFeed({ team: inp.team });
    if (!v) { blkShow('team', box, false); return; }
    blkShow('team', box, true);
    document.getElementById('tmCount').textContent = v.fallback ? v.total + ' 篇' : v.total + ' 条';
    document.getElementById('tmMeta').textContent = '近 ' + v.days + ' 天收件箱 · '
      + (v.fallback ? '各成员最新一篇（暂无 AI 判定）' : (v.stale ? '上期 AI 判定' : 'AI 判定'));
    let h = '';
    if (v.overall) {
      h += '<div class="tm-sum"><span class="tag ' + (v.stale ? 'amber' : 'green') + '">'
        + (v.stale ? '上期判断' : '整体判断') + '</span> ' + esc(v.overall) + '</div>';
    }
    h += '<div class="qlist">' + v.items.map(tmItem).join('') + '</div>';
    document.getElementById('teamFeed').innerHTML = h;
  }

  /* ---- 右栏：注意力（SMART 五要素卡） ----
   * 信号来自日报 / 商机 / 待办 / 群 @ / 目标 / 取数通道的既有快照，规则在 attention-model。
   * 完成/忽略只在本机留痕并压制 7 天（误点可撤销），不写 data/、不推任何通道。 */
  const ATT = { more: false, last: null, tm: null };
  function attnFbKey() {
    try { return S.userKey('sa.attention.feedback'); } catch { return 'sa.attention.feedback'; }
  }
  function attnFbLoad() {
    let o = {};
    try { o = JSON.parse(localStorage.getItem(attnFbKey()) || '{}') || {}; } catch { o = {}; }
    const ttl = (window.OW_ATTENTION && window.OW_ATTENTION.FB_TTL_D) || 7;
    let dirty = false;
    Object.keys(o).forEach(function (k) {
      const at = o[k] && +o[k].at;
      if (!isFinite(at) || Date.now() - at >= ttl * 86400000) { delete o[k]; dirty = true; }
    });
    if (dirty) attnFbSave(o);
    return o;
  }
  function attnFbSave(o) { try { localStorage.setItem(attnFbKey(), JSON.stringify(o)); } catch { /* 隐私模式：本机留痕失败不阻塞 */ } }
  function attnFbSet(fp, state) {
    if (!fp) return;
    const o = attnFbLoad();
    o[fp] = { state: state, at: Date.now() };
    attnFbSave(o);
    ATT.last = { fp: fp, label: state === 'done' ? '完成' : '忽略' };
    if (ATT.tm) clearTimeout(ATT.tm);
    ATT.tm = setTimeout(function () { ATT.last = null; if (LAST_INP) renderAttn(LAST_INP); }, 8000);
    renderAttn(LAST_INP);
  }
  function attnFbUndo() {
    if (!ATT.last) return;
    const o = attnFbLoad();
    delete o[ATT.last.fp];
    attnFbSave(o);
    ATT.last = null;
    if (ATT.tm) clearTimeout(ATT.tm);
    renderAttn(LAST_INP);
  }
  function attnFbReset() {
    attnFbSave({});
    ATT.last = null;
    if (ATT.tm) clearTimeout(ATT.tm);
    renderAttn(LAST_INP);
  }
  const ATTN_TAG = { metric: 'red', ppl: 'amber', todo: 'red', at: 'blue', okr: 'purple', health: 'amber' };
  function attnCard(it) {
    const t = it.target || {};
    const attrs = t.type === 'metric' ? ' data-attn-metric="' + esc(t.key) + '"'
      : t.type === 'cust' ? ' data-attn-cust="' + esc(t.cust) + '"'
        : ' data-attn-href="' + esc(S.safeUrl(t.href)) + '"';
    const rows = ['S', 'M', 'A', 'R', 'T'].map(function (k) {
      const tag = k === 'M' && !it.mBase ? ' <span class="tag amber" title="快照没有目标基线，不虚构目标">无目标基线</span>' : '';
      return '<div class="attn-k"><i>' + k + '</i><span>' + esc(it[k]) + tag + '</span></div>';
    }).join('');
    return '<article class="card attn-card"' + attrs + '>'
      + '<div class="attn-h"><span class="tag ' + (ATTN_TAG[it.kind] || '') + '">' + esc(it.kindLabel) + '</span>'
      + '<b>' + esc(it.title) + '</b><span class="attn-sc" title="排序分：' + esc(it.reason) + '">' + esc(String(it.score)) + '</span></div>'
      + '<div class="attn-smart">' + rows + '</div>'
      + '<div class="attn-why">依据：' + esc(it.why) + ' · ' + esc(it.reason) + '</div>'
      + '<div class="attn-act"><button class="attn-go" type="button">' + esc(t.label || '查看') + ' ›</button>'
      + '<button class="btn xs" type="button" data-attn-state="done" data-attn-fp="' + esc(it.fp) + '">完成</button>'
      + '<button class="btn xs" type="button" data-attn-state="ignored" data-attn-fp="' + esc(it.fp) + '">忽略</button>'
      + '</div></article>';
  }
  function attnOpen(el) {
    if (el.dataset.attnMetric) openDrillMetric(el.dataset.attnMetric);
    else if (el.dataset.attnCust) openDrillCust(el.dataset.attnCust);
    else if (el.dataset.attnHref) window.location.href = S.safeUrl(el.dataset.attnHref);
  }
  function renderAttn(inp) {
    const box = document.getElementById('blkAttn');
    if (!box) return;
    const AM = window.OW_ATTENTION;
    const v = AM ? AM.build(inp, { feedback: attnFbLoad() }) : null;
    if (!v) {
      blkShow('attn', box, false);
      if (TABS_SIDE) TABS_SIDE.setCount('attn', '');
      return;
    }
    blkShow('attn', box, true);
    /* 新模块是右栏默认落点；用户已选过其他 tab 时 preferSide 不动 */
    preferSide('attn');
    document.getElementById('atCount').textContent = v.total;
    if (TABS_SIDE) TABS_SIDE.setCount('attn', v.total || '');
    const src = v.sources.map(function (s) { return s.label + (s.n ? ' ' + s.n : ''); }).join(' · ');
    document.getElementById('atMeta').textContent = '按紧迫 × 影响 × 可执行排序 · ' + src
      + (v.items.length > v.firstN ? ' · 首屏 ' + v.firstN + ' 项' : '')
      + (v.suppressed ? ' · 已压制 ' + v.suppressed : '');
    const root = document.getElementById('attnFeed');
    const undo = ATT.last
      ? '<div class="tk-undo">已标记「' + esc(ATT.last.label) + '」，7 天内不再提醒。'
        + '<button class="btn xs" type="button" data-attn-undo>撤销</button></div>'
      : '';
    if (!v.total) {
      const reset = v.suppressed ? '<div class="attn-foot">已压制 ' + v.suppressed + ' 项'
        + '<button class="btn xs" type="button" data-attn-reset>全部恢复</button></div>' : '';
      root.innerHTML = undo + '<div class="card"><div class="wk-none">' + esc(v.empty) + '</div>' + reset + '</div>';
      return;
    }
    const list = ATT.more ? v.items : v.items.slice(0, v.firstN);
    const more = v.items.length > v.firstN
      ? '<button class="btn xs attn-more" type="button" data-attn-more>' + (ATT.more ? '收起' : '展开其余 ' + (v.items.length - v.firstN) + ' 项') + '</button>'
      : '';
    const foot = v.suppressed
      ? '<div class="attn-foot">已压制 ' + v.suppressed + ' 项（完成/忽略，7 天后重新评估）'
        + '<button class="btn xs" type="button" data-attn-reset>全部恢复</button></div>'
      : '';
    root.innerHTML = undo + '<div class="attn-list">' + list.map(attnCard).join('') + '</div>' + more + foot;
  }

  function renderFresh(inp) {
    const items = inp.fresh.map(function (f) {
      /* team 组无 staleH 阈值：warnMs 缺省时按 FRESH_TTL['team'] 的组级 TTL 判档（core.js freshState） */
      const it = { group: f.group, label: f.label, hint: S.fresh.note(f.group) };
      if (f.staleH != null) it.warnMs = f.staleH * 3600000;
      if (f.bad) it.bad = true;
      if (typeof f.ms === 'number') it.fetchedMs = f.ms; else it.fetchedAt = f.ms;
      return it;
    });
    if (inp.aitable) {
      /* 新鲜度锚在数据日期（T+1 上午更新），拉取时间每小时都变、不能反映数据新旧 */
      const anchor = new Date(inp.aitable.date + 'T09:00:00+08:00');
      const it = { label: '业务日报', warnMs: 36 * 3600000,
        hint: inp.aitable.source || (S.fresh.note('aitable') + ' · 数据日期 ' + inp.aitable.date) };
      if (!isNaN(anchor.getTime())) it.fetchedMs = anchor.getTime();
      else it.fetchedAt = inp.aitable.fetchedAt;
      if (inp.aitable.href) it.link = { href: inp.aitable.href, text: '打开原表' };
      items.push(it);
    }
    const ss = window.__SYS_STATUS__;
    if (ss && ss.generatedAt) items.push({ label: '登录态', fetchedAt: ss.generatedAt, hint: 'tools/fetch/gen_sysstatus.py' });
    if (items.length) S.setFresh(items);
  }

  /* ---- 数字穿透 ----
   * 穿透抽屉（#drill-drawer）与客户画像抽屉（#cust-drawer）分工：画像答「这客户是谁」，
   * 穿透答「数字为什么动 → 谁在做 → 接下来干什么」。z-index 低于画像，画像叠加其上。 */
  let LAST_INP = null;
  const DR = { on: false, level: null, metricKey: null, title: '', cust: null };

  /* ---- 穿透抽屉：数字层（归因构成）→ 客户层（证据 · 动作 · 相关人 · 规划） ---- */
  function ddFact(k, val) { return '<span class="dd-fact"><i>' + esc(k) + '</i><b>' + esc(val) + '</b></span>'; }
  function ddList(title, rows, fmtRow, emptyText) {
    return '<div class="cd-sec"><h4>' + esc(title) + '</h4>' + (rows.length
      ? '<div class="dd-list">' + rows.map(fmtRow).join('') + '</div>'
      : '<div class="dd-empty">' + esc(emptyText) + '</div>') + '</div>';
  }
  function ddDrv(r) {
    const models = (r.models || []).map(function (m) { return m.model + ' ' + signed(m.delta); }).join(' · ');
    return r.attribution || models || '';
  }
  function ddMetric(v) {
    const h = [];
    h.push('<div class="dd-sum"><span class="dd-big">' + (v.cur == null ? '—' : (v.side === 'seat' ? fmtN(v.cur) : wan2(v.cur))) + '</span><u>' + esc(v.unit) + '</u>'
      + (v.delta ? ' <i class="' + arrow(v.delta) + '">' + (v.delta > 0 ? '+' : '') + (v.side === 'seat' ? fmtN(v.delta) : signed(v.delta)) + '</i>' : '')
      + (v.pct != null ? ' <i class="' + arrow(v.pct) + '">' + esc(pct(v.pct)) + '</i>' : '')
      + (v.split && v.split.length ? '<span class="dd-split">' + v.split.map(function (s) { return esc(s.label) + ' ' + fmtN(s.n); }).join(' · ') + '</span>' : '')
      + '</div>');
    if (v.shareNote) h.push('<div class="dd-note">' + esc(v.shareNote) + '</div>');
    if (v.contributors.length) {
      h.push('<div class="cd-sec"><h4>客户贡献（' + v.contributors.length + '）</h4><div class="ctbl-wrap"><table class="ctbl">'
        + '<thead><tr><th>客户</th><th class="num">前日 → 当日</th><th class="num">Δ</th><th class="num" title="' + esc(v.shareNote || '占比') + '">占比</th>'
        + (v.side === 'seat' ? '' : '<th>驱动 / 归因</th>') + '<th class="num">全链</th></tr></thead><tbody>'
        + v.contributors.map(function (r) {
          return '<tr><td class="dm-c">' + custChip({ cust: r.cust }) + '</td>'
            + '<td class="num">' + (r.prev == null ? '—' : wan2(r.prev)) + ' → <b>' + wan2(r.cur) + '</b></td>'
            + '<td class="num ' + arrow(r.delta) + '"><b>' + esc(signed(r.delta)) + '</b></td>'
            + '<td class="num"><span class="dd-share" title="' + r.share + '%"><i style="width:' + Math.min(100, r.share) + '%"></i></span><span class="dd-pct">' + r.share + '%</span></td>'
            + (v.side === 'seat' ? '' : '<td class="dm-note">' + (ddDrv(r) ? '<div class="dm-t">' + esc(ddDrv(r)) + '</div>' : '<span class="dm-nil">—</span>') + '</td>')
            + '<td class="num"><button class="drillnum" type="button" data-drillcust="' + esc(r.cust) + '" title="穿透该客户全链">链 ›</button></td></tr>';
        }).join('') + '</tbody></table></div></div>');
    }
    if (v.products && v.products.length) {
      h.push('<div class="cd-sec"><h4>产品用量（' + v.products.length + '）</h4>'
        + v.products.map(function (p) {
          return '<div class="card sd-card"><div class="sd-t">' + esc(p.name) + '</div>'
            + p.metrics.map(function (m) {
              return '<div class="sd-m"><span class="sd-k">' + esc(m.k) + '</span><span class="sd-v">'
                + (m.prev == null ? '—' : fmtN(m.prev)) + ' → <b>' + (m.cur == null ? '—' : fmtN(m.cur)) + '</b>'
                + (m.delta ? ' <i class="' + arrow(m.delta) + '">' + (m.delta > 0 ? '+' : '') + fmtN(m.delta) + '</i>' : '')
                + (m.unit ? '<u>' + esc(m.unit) + '</u>' : '') + '</span></div>'
                + (m.note ? '<div class="sd-note">' + esc(m.note) + '</div>' : '');
            }).join('') + '</div>';
        }).join('') + '</div>');
    }
    if (v.signals && v.signals.length) {
      h.push('<div class="cd-sec"><h4>新增与增长（' + v.signals.length + '）</h4><div class="dd-signals">'
        + v.signals.map(function (l) {
          return '<span class="dd-sig"><span class="tag ' + (l.kind === 'new' ? 'green' : 'blue') + '">' + (l.kind === 'new' ? '新增' : '显著增长') + '</span>'
            + custChip({ cust: l.cust }) + ' <code class="mono">' + esc(l.model) + '</code> <i class="' + arrow(l.delta) + '">' + esc(signed(l.delta)) + '</i>'
            + (l.versionSignal ? '<span class="tag amber">版本升级</span>' : '') + '</span>';
        }).join('') + '</div></div>');
    }
    if (v.conclusions.length) {
      h.push('<div class="cd-sec"><h4>相关结论（' + v.conclusions.length + '）</h4><div class="card qlist">'
        + v.conclusions.map(function (c) {
          return '<div class="qrow"><div class="qi"><div class="qm"><div class="qa">' + (c.kind ? '<span class="tag">' + esc(c.kind) + '</span>' : '')
            + (c.priority === '高' ? '<span class="tag b">高</span>' : '') + ' ' + esc(c.text) + (c.cust ? ' ' + custChip({ cust: c.cust }) : '') + '</div></div></div></div>';
        }).join('') + '</div></div>');
    }
    if (v.campaign && v.campaign.length) {
      h.push('<div class="cd-sec"><h4>重点客户（' + v.campaign.length + '）</h4><div class="ctbl-wrap"><table class="ctbl">'
        + '<thead><tr><th>客户</th><th class="num">业务线（万）</th><th class="num">产品线（万）</th><th class="num">合计（万）</th><th>转化判断</th></tr></thead><tbody>'
        + v.campaign.map(function (r) {
          return '<tr><td class="dm-c">' + custChip({ cust: r.cust }) + '</td>'
            + '<td class="num">' + (r.maas == null ? '—' : wan2(r.maas)) + '</td>'
            + '<td class="num">' + (r.agent == null ? '—' : wan2(r.agent)) + '</td>'
            + '<td class="num"><b>' + (r.total == null ? '—' : wan2(r.total)) + '</b></td>'
            + '<td>' + (r.verdict ? '<span class="tag">' + esc(r.verdict) + '</span>' : '<span class="dm-nil">—</span>') + '</td></tr>';
        }).join('') + '</tbody></table></div></div>');
    }
    if (v.empty) h.push('<div class="dd-empty">' + esc(v.empty) + '</div>');
    return h.join('');
  }
  function ddCust(v) {
    if (!v.found) return '<div class="dd-empty">' + esc(v.empty) + '</div>';
    const h = [];
    const d = v.daily || {};
    let sum = '';
    if (v.profile) {
      sum += '<div class="dd-facts">'
        + ddFact('上月收入', v.profile.lmGaap != null ? S.wan(v.profile.lmGaap) + ' 万' : '—')
        + ddFact('当日收入', v.profile.gaapD != null && v.profile.gaapD !== '' ? S.wan(v.profile.gaapD) + ' 万' : '—')
        + ddFact('行业', v.profile.biz || '—') + ddFact('地区', v.profile.area || '—')
        + (v.profile.layer ? ddFact('分层', v.profile.layer) : '')
        + '</div>';
    }
    if (d.sides && d.sides.length) {
      sum += '<div class="dd-evside">' + d.sides.map(function (s) {
        return '<span class="dd-ev"><span class="tag ' + (s.side === 'maas' ? 'blue' : 'purple') + '">' + (s.side === 'maas' ? '业务线' : '产品线') + '</span> '
          + (s.prev == null ? '—' : wan2(s.prev)) + ' → <b>' + wan2(s.cur) + '</b> <i class="' + arrow(s.delta) + '">' + esc(signed(s.delta)) + '</i>'
          + (s.attribution ? '<span class="dd-evnote">' + esc(s.attribution) + '</span>' : '') + '</span>';
      }).join('') + '</div>';
    }
    if (d.verdict) sum += '<div class="dd-ev"><span class="tag green">转化判断</span> ' + esc(d.verdict) + '</div>';
    if (sum) h.push('<div class="cd-sec"><h4>为什么动（当日证据）</h4>' + sum + '</div>');
    if (d.scenarios && d.scenarios.length) {
      h.push('<div class="cd-sec"><h4>场景归因（' + d.scenarios.length + '）</h4>'
        + d.scenarios.map(function (s) {
          return '<div class="card sc-card"><div class="sc-h">' + (s.ability ? '<span class="tag">' + esc(s.ability) + '</span>' : '')
            + (s.single == null ? '' : '<span class="tag ' + (s.single ? 'blue' : '') + '">' + (s.single ? '单场景驱动' : '多模型并行') + '</span>') + '</div>'
            + (s.mix ? '<div class="sc-mix">' + esc(s.mix) + '</div>' : '')
            + '<div class="sc-t">' + esc(s.scene) + '</div></div>';
        }).join('') + '</div>');
    }
    h.push(ddList('做了什么（' + v.actions.total + ' 条工作记录）', v.actions.rows, function (a) {
      return '<div class="dd-tl"><span class="dd-date">' + esc(a.date) + '</span><div class="dd-tlm"><div class="dd-tlt">' + esc(a.title)
        + (a.category ? '<span class="tag">' + esc(a.category) + '</span>' : '')
        + (a.channel ? '<span class="tag blue">' + esc(a.channel) + '</span>' : '') + '</div>'
        + (a.topic ? '<div class="dd-tls">' + esc(a.topic) + '</div>' : '')
        + (a.note ? '<div class="dd-tls">' + esc(a.note) + '</div>' : '') + '</div></div>';
    }, '工作日志还没有该客户的记录，动作时间线暂缺'));
    h.push(ddList('群聊最近在说（' + v.touches.total + '）', v.touches.rows, function (t) {
      return '<div class="dd-tl"><span class="dd-date">' + esc(t.time) + '</span><div class="dd-tlm"><div class="dd-tlt">' + esc(t.sender)
        + (t.atMe ? '<span class="tag amber">@我</span>' : '') + '<span class="dim">· ' + esc(t.conv) + '</span></div>'
        + '<div class="dd-tls">' + esc(t.text) + '</div></div></div>';
    }, '快照窗口内没有该群的消息'));
    const pplBits = [];
    if (v.people.bte.length) pplBits.push('<div class="dd-prow"><span class="dd-pk">协作对接</span>' + v.people.bte.map(function (n) { return '<span class="tag">' + esc(n) + '</span>'; }).join('') + '</div>');
    if (v.people.senders.length) pplBits.push('<div class="dd-prow"><span class="dd-pk">客户侧</span>' + v.people.senders.map(function (n) { return '<span class="tag">' + esc(n) + '</span>'; }).join('') + '</div>');
    if (v.people.sources.length) pplBits.push('<div class="dd-prow"><span class="dd-pk" title="动作来自哪个会话 / 渠道">动作来源</span>'
      + v.people.sources.map(function (s) { return '<span class="tag purple">' + esc(s.name) + ' ×' + s.n + '</span>'; }).join('') + '</div>');
    if (pplBits.length) h.push('<div class="cd-sec"><h4>谁在上面</h4>' + pplBits.join('') + '</div>');
    if (v.deals.length) {
      h.push('<div class="cd-sec"><h4>进行中项目（' + v.dealTotal + '）</h4><div class="card qlist">'
        + v.deals.map(function (p) {
          return '<div class="qrow"><div class="qi"><div class="qm"><div class="qa"><span class="tag' + (p.stage && p.stage !== '潜在商机' ? ' b' : '') + '">'
            + esc(p.stage || '未标阶段') + '</span> ' + esc(p.name)
            + (p.price ? '<span class="dd-price">' + esc(S.wan(p.price)) + ' 万</span>' : '')
            + (p.node ? '<span class="tag ' + (p.node.d < 0 ? 'red' : 'blue') + '">' + esc(p.node.text) + '</span>' : '') + '</div></div></div></div>';
        }).join('') + '</div></div>');
    }
    const plans = [];
    v.plans.todos.forEach(function (t) {
      plans.push('<div class="qrow"><div class="qi"><div class="qm"><div class="qa"><span class="tag' + (t.overdue ? ' red' : '') + '">待办</span> ' + esc(t.title)
        + (t.dueText ? '<span class="dim"> · ' + esc(t.dueText) + '</span>' : '') + '</div></div></div></div>');
    });
    v.plans.groupTodos.forEach(function (t) {
      plans.push('<div class="qrow"><div class="qi"><div class="qm"><div class="qa"><span class="tag' + (t.overdue ? ' red' : 'blue') + '">群 @我</span> ' + esc(t.title)
        + (t.dueText ? '<span class="dim"> · ' + esc(t.dueText) + '</span>' : '') + '</div></div></div></div>');
    });
    v.plans.events.forEach(function (e) {
      plans.push('<div class="qrow"><div class="qi"><div class="qm"><div class="qa"><span class="tag">日程</span> ' + esc(e.title)
        + '<span class="dim"> · ' + esc(e.label) + ' ' + esc(e.time) + '</span></div></div></div></div>');
    });
    v.plans.nodes.forEach(function (n) {
      plans.push('<div class="qrow"><div class="qi"><div class="qm"><div class="qa"><span class="tag amber">节点</span> ' + esc(n.project)
        + '<span class="dim"> · ' + esc(n.label) + '</span></div></div></div></div>');
    });
    v.plans.advice.forEach(function (a) {
      plans.push('<div class="qrow"><div class="qi"><div class="qm"><div class="qa"><span class="tag green">跟进建议</span> ' + esc(a) + '</div></div></div></div>');
    });
    if (plans.length) h.push('<div class="cd-sec"><h4>后续规划（' + plans.length + '）</h4><div class="card qlist">' + plans.join('') + '</div></div>');
    h.push('<div class="dd-foot">再深一层：' + S.atom.custChip(v.cust, { label: '客户画像 ›' }) + '</div>');
    return h.join('');
  }

  function buildDrill() {
    if (document.getElementById('drill-drawer')) return;
    const frag = document.createElement('div');
    frag.innerHTML =
      '<div id="drill-mask"></div>' +
      '<aside id="drill-drawer" aria-hidden="true">' +
        '<div class="cd-head"><div class="row1"><h3 id="dd-title">数字穿透</h3><button class="cd-close" id="dd-close" title="关闭">✕</button></div>' +
        '<div class="dd-crumb" id="dd-crumb" aria-label="穿透路径"></div></div>' +
        '<div class="cd-body" id="dd-body"></div>' +
      '</aside>';
    while (frag.firstChild) document.body.appendChild(frag.firstChild);
    document.getElementById('drill-mask').addEventListener('click', closeDrill);
    document.getElementById('dd-close').addEventListener('click', closeDrill);
    document.getElementById('dd-crumb').addEventListener('click', function (e) {
      const b = e.target.closest('[data-dd="metric"]');
      if (b) openDrillMetric(DR.metricKey || 'total');
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && DR.on) closeDrill(); });
  }
  function openDrillMetric(key) {
    DR.on = true; DR.level = 'metric'; DR.metricKey = key || 'total'; DR.cust = null;
    renderDrill();
  }
  function openDrillCust(cust) {
    if (!cust) return;
    DR.on = true; DR.level = 'cust'; DR.cust = cust;
    renderDrill();
  }
  function closeDrill() {
    DR.on = false; DR.level = null; DR.cust = null;
    const dr = document.getElementById('drill-drawer');
    if (!dr) return;
    document.getElementById('drill-mask').classList.remove('on');
    dr.classList.remove('on');
    dr.setAttribute('aria-hidden', 'true');
  }
  function renderDrill() {
    const mask = document.getElementById('drill-mask'), dr = document.getElementById('drill-drawer');
    if (!dr) return;
    mask.classList.add('on'); dr.classList.add('on'); dr.setAttribute('aria-hidden', 'false');
    const crumb = document.getElementById('dd-crumb'), body = document.getElementById('dd-body');
    if (DR.level === 'metric') {
      const v = M.drillMetric({ aitable: LAST_INP && LAST_INP.aitable }, DR.metricKey);
      if (v) DR.title = v.title;
      document.getElementById('dd-title').textContent = v ? v.title + ' · 变化穿透' : '数字穿透';
      crumb.innerHTML = '<span class="dd-c on">数字层</span><span class="dd-hint">点客户「链」进入全链</span>';
      body.innerHTML = v ? ddMetric(v) : '<div class="dd-empty">业务快照未就绪，暂时无法穿透。</div>';
    } else {
      const v = M.custChain(LAST_INP, DR.cust);
      document.getElementById('dd-title').textContent = DR.cust + ' · 全链透视';
      crumb.innerHTML = '<button class="dd-c" type="button" data-dd="metric" title="返回数字层">' + esc(DR.title || '数字层') + '</button><i>›</i>'
        + '<span class="dd-c on">' + esc(DR.cust) + '</span>';
      body.innerHTML = v ? ddCust(v) : '<div class="dd-empty">该客户暂无可透视数据。</div>';
    }
    body.scrollTop = 0;
  }

  S.boot(function () {
    buildDrill();
    TABS = S.panelTabs('#ixMain', { persist: 'ixMain' });
    /* 「今日任务」是右栏默认落点，但它要等桥应答才知道该不该出现，而 panelTabs 构造时会把当时首个
     * 可见 tab（本周安排）写进 localStorage。所以构造前先读一份用户的真实偏好：没有偏好（或本来就选
     * 今日任务）才在任务块到达后把落点抢回来，用户自己选过的 tab 不动。
     * 升级前存过旧 tab 的偏好在新增「注意力」后需要一次性清掉（写迁移标记），
     * 否则老用户永远落在旧落点上，看不到新功能；标记写过之后就完全尊重用户选择。 */
    try {
      SIDE_PREF = localStorage.getItem('sa.ptab.ixSide');
      if (SIDE_PREF && !localStorage.getItem('sa.ptab.ixSide.v3')) {
        localStorage.removeItem('sa.ptab.ixSide');
        localStorage.setItem('sa.ptab.ixSide.v3', '1');
        SIDE_PREF = null;
      }
    } catch (e) { SIDE_PREF = null; }
    TABS_SIDE = S.panelTabs('#ixSide', { persist: 'ixSide' });
    const inp = input();
    LAST_INP = inp;
    renderFresh(inp);
    const daily = renderDaily(inp);
    if (daily) {
      renderFocus(daily);
      renderSeats(daily);
      renderQwen(daily);
      TABS.show('sum', renderSum(daily));
      TABS.show('maas', renderMaasTab(daily));
      TABS.show('agent', renderAgentTab(daily));
    }
    renderWeek(inp);
    renderTodo(inp);
    renderTeam(inp);
    renderOpp(inp);
    syncStart();
    renderAttn(inp);

    /* 注意力卡：卡体下钻复用穿透/页面；完成/忽略/撤销/展开都在块内处理，不冒泡到全局穿透委托 */
    const attnFeed = document.getElementById('attnFeed');
    attnFeed.addEventListener('click', function (ev) {
      const closest = function (sel) { return ev.target.closest ? ev.target.closest(sel) : null; };
      const st = closest('[data-attn-state]');
      if (st) { ev.preventDefault(); ev.stopPropagation(); attnFbSet(st.dataset.attnFp, st.dataset.attnState); return; }
      if (closest('[data-attn-undo]')) { ev.preventDefault(); ev.stopPropagation(); attnFbUndo(); return; }
      if (closest('[data-attn-reset]')) { ev.preventDefault(); ev.stopPropagation(); attnFbReset(); return; }
      if (closest('[data-attn-more]')) { ev.preventDefault(); ev.stopPropagation(); ATT.more = !ATT.more; renderAttn(LAST_INP); return; }
      const card = closest('[data-attn-metric],[data-attn-cust],[data-attn-href]');
      if (card) { ev.preventDefault(); ev.stopPropagation(); attnOpen(card); }
    });

    /* 全局委托：KPI / 席位卡（data-drill）与表格 Δ、贡献行（data-drillcust）穿透 */
    document.addEventListener('click', function (ev) {
      const ot = ev.target.closest ? ev.target.closest('[data-optrack]') : null;
      if (ot) { OP_TRACK = ot.dataset.optrack; renderOpp(LAST_INP); return; }
      const dm = ev.target.closest ? ev.target.closest('[data-drill]') : null;
      if (dm) { openDrillMetric(dm.dataset.drill); return; }
      const dc = ev.target.closest ? ev.target.closest('[data-drillcust]') : null;
      if (dc) { openDrillCust(dc.dataset.drillcust); return; }
    });

    document.getElementById('taskFeed').addEventListener('click', function (ev) {
      const b = ev.target.closest ? ev.target.closest('button[data-a]') : null;
      if (!b || TK.busy) return;
      if (b.dataset.a === 'undo') {
        if (TK.undo) tkState(TK.undo.fp, 'todo');
        return;
      }
      if (b.dataset.fp) tkState(b.dataset.fp, b.dataset.a);
    });
    /* 识别 worker 每 15 分钟一轮、候选每 60s 重聚合；任务块是纯读接口（sqlite + 候选文件，
     * 不碰模型也不碰 dws），跟着 60s 轮询就够，页面不可见时不轮询 */
    loadTasks();
    setInterval(function () { if (!document.hidden) loadTasks(); }, 60000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) loadTasks(); });
  });
})();
