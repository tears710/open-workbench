/* Open Workbench · CRS MaaS 资源报备模型（msgcenter.html 与 tools/fetch/crs_report_fetch.js 共用；UMD，浏览器挂 window.OW_CRS）
 * 快照契约 window.__CRS_REPORTS__ = { fetchedAt, status, note, source, scope, scopeDesc, window:{days,start},
 *   inboxFetchedAt, inboxAgeDays, total, count, linkTemplate, plans[] }
 * plan = { demandPlanId, deliveryPlanId, demandId, bpid, cid, uid, customerName, demandName, model,
 *          resourceType(Desc), region, site, rateLimitType, rpm, tpm, concurrency, queueTask, dailyTokens,
 *          reasonCategory, scenario, rampUpAt, quotaExpireAt, approvalStatus(Desc), approvalNodeStatus,
 *          deliveryStatus(Desc), itemCount, gmtCreate, gmtModified, state }
 * 需求侧两源：实时规则层 window.__DINGTALK_TODOS__.candidates（category=maas / models[]）
 *            ＋ AI 概要层 window.__OPS__.groups[].ai.maasDemands（{text,model,quota}）
 * 扩容续报：renew(plan) 在原单生效值上翻倍（RPM/TPM，异步回落并发/队列），只产出草稿字段。
 * 红线：本模型只做只读归一、对齐与草稿字段推导，不含任何提交 / 撤回 / 取消报备单的能力。
 * 报备写入走另一条链：crs-file-model.js（草稿字段与任务状态）→ scripts/lib/crs/store.js（OW_HOME 队列）
 * → Qoder 宿主按 tools/prompts/qoderwake_crs_autofile_prompt.txt 执行；本模型不参与。 */
(function (root, factory) {
  const model = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = model;
  else root.OW_CRS = model;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  /* 状态归桶：草稿未提交 / 审批中 / 通过待交付 / 交付中 / 已交付 / 已拒绝 / 已取消 */
  const STATES = {
    draft: { t: '草稿未提交', cls: 'amber' },
    approving: { t: '审批中', cls: 'blue' },
    approved: { t: '通过待交付', cls: 'blue' },
    delivering: { t: '交付中', cls: 'blue' },
    delivered: { t: '已交付', cls: 'green' },
    rejected: { t: '已拒绝', cls: 'red' },
    cancelled: { t: '已取消', cls: 'tbd' }
  };
  /* 在途 = 还需要人推进的单子（草稿差提交、审批中差催办、通过差交付） */
  const OPEN = ['draft', 'approving', 'approved', 'delivering'];
  /* 覆盖 = 诉求已经进了报备流程（草稿也算：单子已建，只差提交）；被拒 / 取消不算覆盖，仍是缺口 */
  const COVER = ['draft', 'approving', 'approved', 'delivering', 'delivered'];
  const FILTERS = [
    { id: 'all', t: '全部' },
    { id: 'open', t: '在途' },
    { id: 'draft', t: '草稿未提交' },
    { id: 'delivered', t: '已交付' },
    { id: 'closed', t: '已终止' }
  ];

  /* 状态推导的唯一口径：fetcher 落快照时盖章，页面对 live / 原始载荷也能重算 */
  /* 上游交付态两套写法都指「还没开始交付」：notStarted=未开始交付（草稿/拒绝单常见），pending=待交付（审批通过后）。
   * 把 pending 当交付中会把「通过待交付」误报成「交付中」，催办口径就错了（2026-10-28 实测单据 20176310）。 */
  const DELIVERY_NOT_STARTED = { notStarted: 1, pending: 1 };
  function stateOf(p) {
    const r = p || {};
    if (r.approvalStatus === 'draft') return 'draft';
    if (r.approvalStatus === 'rejected') return 'rejected';
    if (r.approvalStatus === 'cancelled' || r.deliveryStatus === 'cancelled') return 'cancelled';
    if (r.deliveryStatus === 'delivered') return 'delivered';
    if (r.deliveryStatus && !DELIVERY_NOT_STARTED[r.deliveryStatus]) return 'delivering';
    if (r.approvalStatus === 'passed') return 'approved';
    return 'approving';
  }
  function state(p) {
    const s = (p && p.state && STATES[p.state]) ? p.state : stateOf(p);
    return Object.assign({ id: s }, STATES[s] || { t: (p && (p.approvalStatusDesc || p.approvalNodeStatus)) || '未知', cls: 'tbd' });
  }
  function fmtInt(n) {
    const v = Number(n);
    return n == null || n === '' || !isFinite(v) ? '' : v.toLocaleString('zh-CN');
  }
  /* 申请额度：同步模型看 RPM/TPM，异步模型看并发/队列；都没有就退日 Token 估算 */
  function quota(p) {
    const bits = [];
    if (p && p.rpm != null) bits.push('RPM ' + fmtInt(p.rpm));
    if (p && p.tpm != null) bits.push('TPM ' + fmtInt(p.tpm));
    if (p && p.concurrency != null) bits.push('并发 ' + fmtInt(p.concurrency));
    if (p && p.queueTask != null) bits.push('队列 ' + fmtInt(p.queueTask));
    if (!bits.length && p && p.dailyTokens != null) bits.push('日 Token ' + fmtInt(p.dailyTokens));
    return bits.length ? bits.join(' · ') : '—';
  }
  /* 时间：上游有 'YYYY-MM-DD HH:mm:ss' 与 ISO 两种，统一压成 M-DD HH:mm（跨年由 title 兜全量） */
  function at(v) {
    const s = String(v == null ? '' : v).trim();
    if (!s) return '—';
    const ms = Date.parse(s.indexOf('T') >= 0 ? s : s.replace(' ', 'T'));
    if (!isFinite(ms)) return s.slice(0, 16);
    const d = new Date(ms), p = function (n) { return String(n).padStart(2, '0'); };
    return (d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function atMs(v) {
    const s = String(v == null ? '' : v).trim();
    if (!s) return 0;
    const ms = Date.parse(s.indexOf('T') >= 0 ? s : s.replace(' ', 'T'));
    return isFinite(ms) ? ms : 0;
  }
  /* 报备单详情页外链：模板来自 tools/lifecycle.json 的 crs.detailUrl（{id} 占位）；空模板即不出链接 */
  function linkUrl(plan, template) {
    const tpl = String(template || '');
    if (!tpl || !plan || plan.demandPlanId == null) return '';
    return tpl.replace('{id}', encodeURIComponent(String(plan.demandPlanId)));
  }

  /* ---------------- 扩容续报（在原单生效值上翻倍，只产出草稿字段） ----------------
   * 场景：客户已有交付/审批通过的单子，但限流仍跟不上业务增长（如翻译量持续上涨），
   * 需要在新一张单上把 RPM / TPM 各提一档。旧单不撤回，新单生效后以新值为准。
   * 边界：纯函数，不触网、不改任何单据；提交仍走「人工确认入队 → Qoder 宿主执行」。
   * 翻倍只作用于限流值（RPM/TPM；异步模型回落并发/队列），预估日均 Tokens 是业务量不跟着翻。 */
  function todayStr(nowMs) {
    const d = new Date(nowMs || Date.now());
    const pad = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function doubleOf(n) {
    const v = Number(n);
    return n == null || n === '' || !isFinite(v) || v <= 0 ? null : Math.round(v * 2);
  }
  function idOf(v) { return v == null ? '' : String(v); }
  function renew(plan, opts) {
    const p = plan || {}, o = opts || {};
    const rpm = doubleOf(p.rpm), tpm = doubleOf(p.tpm);
    /* 同步模型看 RPM/TPM；两个都没有才按异步模型的并发/队列翻倍 */
    const async = rpm == null && tpm == null;
    const concurrency = async ? doubleOf(p.concurrency) : null;
    const queueTask = async ? doubleOf(p.queueTask) : null;
    const bits = [];
    if (rpm != null) bits.push('RPM ' + fmtInt(p.rpm) + '→' + fmtInt(rpm));
    if (tpm != null) bits.push('TPM ' + fmtInt(p.tpm) + '→' + fmtInt(tpm));
    if (concurrency != null) bits.push('并发 ' + fmtInt(p.concurrency) + '→' + fmtInt(concurrency));
    if (queueTask != null) bits.push('队列 ' + fmtInt(p.queueTask) + '→' + fmtInt(queueTask));
    return {
      ok: bits.length > 0,
      change: bits.join(' · '),
      sourcePlanId: p.demandPlanId == null ? null : p.demandPlanId,
      /* 客户 UID / CID / BPID / 地域 / 限流类型全部继承原单，避免宿主再查一遍 */
      form: {
        customerName: p.customerName || '',
        bpid: idOf(p.bpid), cid: idOf(p.cid), uid: idOf(p.uid),
        model: p.model || '',
        resourceType: p.resourceType || '', region: p.region || '', site: p.site || '',
        rateLimitType: p.rateLimitType || '',
        rpm: rpm, tpm: tpm, concurrency: concurrency, queueTask: queueTask,
        dailyTokens: p.dailyTokens == null || p.dailyTokens === '' ? null : Number(p.dailyTokens),
        reasonCategory: o.reasonCategory || '触发限流',
        scenario: p.scenario || '',
        expectedRampUpTime: o.today || todayStr(o.now),
        quotaExpireTime: p.quotaExpireAt || ''
      },
      note: bits.length
        ? '按报备单 #' + idOf(p.demandPlanId || '—') + ' 翻倍续报：' + bits.join(' · ')
        : '原单没有可翻倍的限流值'
    };
  }

  /* ---------------- 需求侧归一（两源合并去重） ---------------- */
  /* 规则层：实时监听候选里 category=maas（限流 / 提额 / 配额 / 报备…）或点名了模型的条目；
   * 未关联客户群的候选无法对齐报备单，直接丢弃（页面不猜客户）。 */
  function ruleDemands(todos) {
    const cands = (todos && Array.isArray(todos.candidates)) ? todos.candidates : [];
    const out = [];
    cands.forEach(function (c) {
      const models = Array.isArray(c && c.models) ? c.models.filter(Boolean) : [];
      if (!c || (c.category !== 'maas' && !models.length)) return;
      const keys = (c.customerKeys || []).filter(Boolean);
      if (!keys.length) return;
      (models.length ? models : ['']).forEach(function (m) {
        out.push({
          key: keys[0], keys: keys, group: c.groupName || '', model: String(m || ''),
          text: String(c.contentSummary || c.title || ''), at: c.sourceAt || '',
          src: 'rule', priority: c.priority || ''
        });
      });
    });
    return out;
  }
  /* AI 概要层：刷新时按群提炼的大模型资源诉求（只有要点，无消息原文） */
  function aiDemands(ops) {
    const groups = (ops && Array.isArray(ops.groups)) ? ops.groups : [];
    const out = [];
    groups.forEach(function (g) {
      const list = ((g || {}).ai || {}).maasDemands || [];
      list.forEach(function (d) {
        if (!g || !g.cust || !d || !d.text) return;
        out.push({
          key: g.cust, keys: [g.cust], group: g.group || '', model: String(d.model || ''),
          text: d.quota ? d.text + '（' + d.quota + '）' : String(d.text),
          at: g.lastAt || (ops && ops.fetchedAt) || '', src: 'ai', priority: ''
        });
      });
    });
    return out;
  }
  /* 两源可能撞同一条诉求：客户 + 模型 + 摘要前 40 字去重，命中两源标 both（页面如实分开计数） */
  function demands(sources) {
    const s = sources || {};
    const all = ruleDemands(s.todos).concat(aiDemands(s.ops));
    all.sort(function (a, b) { return atMs(b.at) - atMs(a.at); });
    const seen = {}, out = [];
    all.forEach(function (d) {
      const k = d.key + '|' + d.model.toLowerCase() + '|' + d.text.slice(0, 40);
      if (seen[k]) {
        if (seen[k].src !== d.src && seen[k].src !== 'both') seen[k].src = 'both';
        return;
      }
      seen[k] = d;
      out.push(d);
    });
    return out;
  }

  /* ---------------- 需求 ↔ 报备单对齐 ---------------- */
  /* 模型名对齐：完全同名 = model；一方含另一方（glm-5.2 / glm-5.2-air）= family，弱匹配如实标注 */
  function modelMatch(a, b) {
    const x = String(a || '').trim().toLowerCase(), y = String(b || '').trim().toLowerCase();
    if (!x || !y) return null;
    if (x === y) return 'model';
    return x.indexOf(y) >= 0 || y.indexOf(x) >= 0 ? 'family' : null;
  }
  function byModifiedDesc(a, b) {
    return String(b.gmtModified || b.gmtCreate || '').localeCompare(String(a.gmtModified || a.gmtCreate || ''));
  }
  /* keyOf(plan) 由调用方注入：报备单给的是工商全称，页面用 CUST_SHORT 反查短名后才能与群需求对齐 */
  function join(demands, plans, keyOf) {
    const byCust = {};
    (plans || []).forEach(function (p) {
      const k = keyOf ? keyOf(p) : '';
      (byCust[k] || (byCust[k] = [])).push(p);
    });
    const coveredFirst = function (a, b) {
      const ra = COVER.indexOf(state(a).id) >= 0 ? 1 : 0, rb = COVER.indexOf(state(b).id) >= 0 ? 1 : 0;
      return rb - ra || byModifiedDesc(a, b);
    };
    return (demands || []).map(function (d) {
      const mine = byCust[d.key] || [];
      let hit = null, kind = null;
      if (d.model) {
        hit = mine.filter(function (p) { return modelMatch(p.model, d.model) === 'model'; }).sort(coveredFirst)[0] || null;
        kind = hit ? 'model' : null;
        if (!hit) {
          hit = mine.filter(function (p) { return !!modelMatch(p.model, d.model); }).sort(coveredFirst)[0] || null;
          kind = hit ? 'family' : null;
        }
      } else {
        /* 没点名模型：只有同客户存在在途单才算对上（已交付的历史单不能当挡箭牌） */
        hit = mine.slice().sort(coveredFirst).filter(function (p) { return OPEN.indexOf(state(p).id) >= 0; })[0] || null;
        kind = hit ? 'customer' : null;
      }
      const covered = !!hit && COVER.indexOf(state(hit).id) >= 0;
      let why = '';
      if (!hit) why = mine.length ? '该客户有报备单，但没有对上这个模型' : '该客户窗口内没有报备单';
      else if (!covered) why = '上次报备' + state(hit).t + '，资源未到位';
      return { d: d, plan: hit || null, kind: kind, gap: !covered, why: why };
    });
  }

  /* ---------------- 汇总与筛选 ---------------- */
  function stats(plans, joined) {
    const ps = plans || [], js = joined || [];
    const st = ps.map(function (p) { return state(p).id; });
    const count = function (list) { return list.reduce(function (a, s) { a[s] = (a[s] || 0) + 1; return a; }, {}); };
    const byState = count(st);
    const matched = {};
    js.forEach(function (j) { if (j.plan && j.plan.demandPlanId != null) matched[j.plan.demandPlanId] = 1; });
    return {
      total: ps.length,
      open: st.filter(function (s) { return OPEN.indexOf(s) >= 0; }).length,
      draft: byState.draft || 0,
      approving: byState.approving || 0,
      awaiting: (byState.approved || 0) + (byState.delivering || 0),
      delivered: byState.delivered || 0,
      rejected: byState.rejected || 0,
      cancelled: byState.cancelled || 0,
      gaps: js.filter(function (j) { return j.gap; }).length,
      demands: js.length,
      ruleDemands: js.filter(function (j) { return j.d.src === 'rule'; }).length,
      aiDemands: js.filter(function (j) { return j.d.src === 'ai'; }).length,
      bothDemands: js.filter(function (j) { return j.d.src === 'both'; }).length,
      /* 反向视角：报备单在群里找不到诉求来源 = 计划性报备（不是问题，但值得知道占比） */
      silent: ps.filter(function (p) { return !matched[p.demandPlanId]; }).length,
      customers: Object.keys(count(ps.map(function (p) { return p.customerName; }).filter(Boolean))).length,
      models: Object.keys(count(ps.map(function (p) { return p.model; }).filter(Boolean))).length,
      byState: byState,
      filterCounts: FILTERS.reduce(function (a, f) {
        a[f.id] = f.id === 'all' ? ps.length
          : f.id === 'open' ? st.filter(function (s) { return OPEN.indexOf(s) >= 0; }).length
            : f.id === 'closed' ? (byState.rejected || 0) + (byState.cancelled || 0)
              : byState[f.id] || 0;
        return a;
      }, {})
    };
  }
  function matchFilter(p, filter, query, keyOf) {
    const s = state(p).id;
    if (filter === 'open' && OPEN.indexOf(s) < 0) return false;
    if (filter === 'draft' && s !== 'draft') return false;
    if (filter === 'delivered' && s !== 'delivered') return false;
    if (filter === 'closed' && s !== 'rejected' && s !== 'cancelled') return false;
    const q = String(query || '').trim().toLowerCase();
    if (!q) return true;
    return [p.customerName, keyOf ? keyOf(p) : '', p.model, p.deliveryPlanId, p.demandPlanId,
      p.scenario, p.reasonCategory, p.demandName].join(' ').toLowerCase().indexOf(q) >= 0;
  }

  return {
    STATES, OPEN, COVER, FILTERS,
    stateOf, state, fmtInt, quota, at, atMs, linkUrl, renew, todayStr,
    ruleDemands, aiDemands, demands, modelMatch, join, stats, matchFilter
  };
});
