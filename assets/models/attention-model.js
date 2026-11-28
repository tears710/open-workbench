/* Open Workbench · 注意力模型（驾驶舱右栏 · SMART 五要素）
 * 纯函数、无 DOM：assets/pages/home.js 与 node --test 共用。
 * 只消费现有快照（日报 / PPL / 钉钉 / 目标 / 健康），不新增拉取、不造目标基线。
 * 排序 = 0.5·紧迫 + 0.3·影响 + 0.2·可执行；同 fp 去重，反馈（完成/忽略）由页面本地持久化后传入。 */
(function (root, factory) {
  const C = (typeof module !== 'undefined' && module.exports)
    ? require('./cockpit-model.js')
    : root.OW_COCKPIT;
  const model = factory(C);
  if (typeof module !== 'undefined' && module.exports) module.exports = model;
  else root.OW_ATTENTION = model;
})(typeof window !== 'undefined' ? window : globalThis, function (C) {
  'use strict';

  const DAY = 86400000, HOUR = 3600000;
  const FIRST_N = 5;
  const FB_TTL_D = 7;
  const TH = {
    metricPct: -5,      /* 指标环比跌幅达到 5% 才进注意力 */
    pplDays: 7,         /* 商机节点 7 天内临期或已超期 */
    atMinH: 4,          /* 群 @ 未回超过 4 小时 */
    okrStatus: [3, 6]   /* 3 风险 / 6 高风险 */
  };
  const BAD = { down: 1, error: 1, expired: 1 };
  const STATUS_CN = { ok: '正常', down: '不可达', error: '错误', expired: '已过期', degraded: '降级', unknown: '未知', disabled: '已禁用' };
  const KIND_LABEL = { metric: '指标', ppl: '商机', todo: '待办', at: '群 @', okr: '目标', health: '取数' };
  const GO_LABEL = { metric: '打开穿透', ppl: '看客户全链', todo: '去待办', at: '去钉钉', okr: '看目标', health: '去系统健康' };
  const CHANNEL_REL = {
    dws: '影响日报 / 商机 / 钉钉取数', crd: '影响目标同步', devata: '影响客户池画像',
    kunpeng: '影响客户价值信息', codict: '影响代码与知识检索', opportunity: '影响商机同步'
  };

  function num(v) { const n = +v; return isFinite(n) ? n : null; }
  function clip(s, n) {
    const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    return t.length > n ? t.slice(0, n - 1) + '…' : t;
  }
  function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)); }
  function round1(n) { return Math.round(n * 10) / 10; }
  function dayStart(ms) { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); }
  function parseDay(s) { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || '')); return m ? new Date(+m[1], +m[2] - 1, +m[3]).getTime() : null; }
  function parseTs(v) {
    if (v == null || v === '') return null;
    if (typeof v === 'number') return v > 0 ? v : null;
    const t = new Date(String(v).replace(' ', 'T')).getTime();
    return isNaN(t) ? null : t;
  }
  function p2(n) { return (n < 10 ? '0' : '') + n; }
  function md(ms) { const d = new Date(ms); return (d.getMonth() + 1) + '/' + d.getDate(); }
  function dtText(ms) { const d = new Date(ms); return md(ms) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes()); }
  function wan(n) { return (+n / 10000).toFixed(2); }
  function agoText(ms, now) {
    if (!ms) return '';
    const h = Math.floor((now - ms) / HOUR);
    if (h < 1) return '刚刚';
    if (h < 24) return h + ' 小时前';
    return Math.floor(h / 24) + ' 天前';
  }

  /* 客户短名解析：快照短名表 + 画像 pool 全名反查（与驾驶舱其他视图同口径） */
  function nameMap(input) {
    const m = Object.assign({}, (input && input.custNames) || {});
    const P = (input && input.profiles) || {};
    Object.keys(P).forEach(function (k) {
      m[k] = k;
      if (P[k] && P[k].pool) m[P[k].pool] = k;
    });
    return m;
  }
  function shortName(names, n) { return (n && names[n]) || n || ''; }

  function okrTitles(okr) {
    const out = [];
    ((okr && okr.objectives) || []).forEach(function (o) {
      if (!o) return;
      if (o.title) out.push(String(o.title));
      (o.keyResults || []).forEach(function (k) { if (k && k.title) out.push(String(k.title)); });
    });
    return out;
  }
  function hit(titles, text) {
    if (!text) return '';
    for (let i = 0; i < titles.length; i++) if (titles[i].indexOf(text) >= 0) return clip(titles[i], 30);
    return '';
  }
  /* R 相关：客户归属 / 日报重点客户 / 关联 KR；都没有时回到驾驶舱口径 */
  function relFor(cust, ctx) {
    const bits = [];
    if (cust) bits.push(ctx.profiles[cust] ? '客户池归属' : '客户线索');
    if (cust && ctx.daily && (ctx.daily.campaign || []).some(function (r) { return r && r.cust === cust; })) bits.push('日报重点客户');
    const kr = hit(ctx.titles, cust);
    if (kr) bits.push('关联 KR「' + kr + '」');
    if (!bits.length) bits.push('个人驾驶舱核心指标');
    return bits.join(' · ');
  }

  /* 健康快照归一：三类检查优先；无三类快照时退回旧 sysstatus（取数通道故障） */
  function healthList(input) {
    const H = input && input.health;
    const out = [];
    if (H) {
      (H.cli || []).forEach(function (c) { if (c) out.push({ layer: 'cli', key: c.k, name: c.name || c.k, status: c.status, note: c.note, checkedAt: c.checkedAt }); });
      (((H.cookie || {}).platforms) || []).forEach(function (p) { if (p) out.push({ layer: 'cookie', key: p.key, name: p.name || p.key, status: p.status, note: p.note, checkedAt: p.checkedAt }); });
      if (out.length) return out;
    }
    const ss = (input && input.sysstatus) || {};
    Object.keys(ss).forEach(function (k) {
      const v = ss[k];
      if (v && typeof v === 'object' && v.status) out.push({ layer: 'legacy', key: k, name: v.name || k, status: v.status, note: v.note, checkedAt: v.checkedAt });
    });
    return out;
  }

  function mk(o) {
    o.kindLabel = KIND_LABEL[o.kind] || o.kind;
    o.score = round1(o.urgency * 0.5 + o.impact * 0.3 + o.actionability * 0.2);
    o.reason = '紧迫 ' + o.urgency + ' × 0.5 + 影响 ' + o.impact + ' × 0.3 + 可执行 ' + o.actionability + ' × 0.2 = ' + o.score;
    return o;
  }

  /* ① 指标负向 Δ：日报合计 / 业务线 / 产品线环比跌破阈值 */
  function metricCards(view, ctx) {
    if (!view) return [];
    const out = [], k = view.kpi || {};
    [['total', '合计收入'], ['maas', '业务线收入'], ['agent', '产品线收入']].forEach(function (d) {
      const key = d[0], label = d[1];
      const pct = num(k[key + 'Pct']), cur = num(k[key]);
      if (pct == null || cur == null || pct > TH.metricPct) return;
      const severity = -pct;
      const dateMs = view.date ? parseDay(view.date) : null;
      const days = dateMs == null ? null : Math.round((ctx.today - dateMs) / DAY);
      out.push(mk({
        kind: 'metric', fp: 'metric:' + key + ':' + (view.date || ''),
        title: label + '环比 ' + pct.toFixed(1) + '% · ' + wan(cur) + ' 万',
        S: (view.date ? view.date + ' ' : '') + label + ' ' + wan(cur) + ' 万，环比 ' + pct.toFixed(1) + '%（日报口径）',
        M: '当前 ' + wan(cur) + ' 万 · 环比 ' + pct.toFixed(1) + '%',
        mBase: false,
        A: '打开穿透看客户贡献与驱动模型，锁定负向最大的客户（来源：日报穿透）',
        R: hit(ctx.titles, '收入') ? '关联 KR「' + hit(ctx.titles, '收入') + '」' : '个人驾驶舱核心指标',
        T: (dateMs ? '数据日 ' + md(dateMs) : '数据日未标注') + (days != null && days >= 0 ? ' · 距今 ' + days + ' 天' : ''),
        urgency: clamp(50 + severity * 3, 50, 95),
        impact: clamp(55 + severity * 2, 55, 90),
        actionability: 80,
        why: label + '环比 ' + pct.toFixed(1) + '%，低于 ' + TH.metricPct + '% 阈值',
        target: { type: 'metric', key: key, label: GO_LABEL.metric }
      }));
    });
    return out;
  }

  /* ② 商机节点：PPL 预计签约 / 起量节点在 7 天内或已超期 */
  function pplCards(input, ctx) {
    const rows = input.ppl && Array.isArray(input.ppl.rows) ? input.ppl.rows : [];
    const out = [];
    rows.forEach(function (r) {
      if (!r) return;
      const node = C.pplNextNode(r, ctx.today);
      if (!node || node.d > TH.pplDays) return;
      const cust = shortName(ctx.names, r.poolName || r.customerName);
      const price = num(r.projectPrice);
      const over = node.d < 0;
      const planMs = node.label === '签约' ? parseDay(r.expectedContractDate) : parseDay(r.expectedGaapStartDate);
      const plan = planMs ? md(planMs) : '';
      out.push(mk({
        kind: 'ppl', fp: 'ppl:' + (r.projectId || r.projectName || (cust + '|' + node.label)),
        title: (cust ? cust + ' · ' : '') + clip(r.projectName || '商机', 28) + ' · ' + node.text,
        S: [cust, clip(r.projectName, 40), r.projectStageNameCn].filter(Boolean).join(' · ') + '：' + node.text,
        M: (price != null ? '金额 ' + wan(price) + ' 万（PPL 预估）· ' : '') + '节点 ' + node.text + (plan ? ' · ' + node.label + '日 ' + plan : ''),
        mBase: false,
        A: over ? '确认节点是否顺延，更新 PPL 阶段与预计日期（来源：PPL 商机）' : '联系客户确认' + node.label + '条件，核对金额与阶段（来源：PPL 商机）',
        R: relFor(cust, ctx),
        T: node.text + (plan ? '（' + node.label + ' ' + plan + '）' : ''),
        urgency: over ? clamp(85 + Math.min(10, -node.d), 85, 95) : node.d <= 3 ? 85 : 70,
        impact: price != null ? clamp(40 + Math.log10(price / 10000 + 1) * 15, 40, 90) : 55,
        actionability: 85,
        why: '商机节点' + (over ? '已超期' : '临期') + '（' + node.text + '）',
        target: cust ? { type: 'cust', cust: cust, label: GO_LABEL.ppl } : { type: 'page', href: 'ask.html', label: '去核对' }
      }));
    });
    return out;
  }

  /* ③ 待办逾期：钉钉任务截止时间已过 */
  function dueMsOf(t) {
    let ms = num(t.dueMs) || parseTs(t.due);
    if (ms && typeof t.due === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(t.due)) {
      const d = parseDay(t.due);
      if (d != null) ms = d + DAY - 1; /* 纯日期按当日 23:59 截止，避免当天上午误判逾期 */
    }
    return ms;
  }
  function todoCards(input, ctx) {
    const tasks = input.dingtalk && Array.isArray(input.dingtalk.tasks) ? input.dingtalk.tasks : [];
    const out = [];
    tasks.forEach(function (t) {
      if (!t) return;
      const ms = dueMsOf(t);
      if (!ms || ms >= ctx.now) return;
      const days = Math.floor((ctx.now - ms) / DAY);
      const over = days < 1 ? '不足 1 天' : days + ' 天';
      const cust = shortName(ctx.names, (t.custKeys || [])[0]);
      out.push(mk({
        kind: 'todo', fp: 'todo:' + (t.taskId || t.title),
        title: clip(t.title || '待办', 36) + ' · 逾期 ' + over,
        S: '待办「' + clip(t.title, 50) + '」截止 ' + dtText(ms) + '，已逾期 ' + over,
        M: '截止 ' + dtText(ms) + ' · 当前 ' + dtText(ctx.now) + ' · 逾期 ' + over,
        mBase: false,
        A: '到待办清单处理或改期；需等外部信息的先标记阻塞（来源：钉钉待办）',
        R: relFor(cust, ctx),
        T: '已逾期 ' + over,
        urgency: clamp(60 + Math.max(0, days) * 10, 60, 95),
        impact: 60,
        actionability: 90,
        why: '待办已逾期（截止 ' + dtText(ms) + '）',
        target: { type: 'page', href: 'todo.html', label: GO_LABEL.todo }
      }));
    });
    return out;
  }

  /* ④ 群 @ 未回：客户群里 @我 超过 4 小时或已过回复时限（单聊 / 内部群由 cockpit todoFeed 挡掉） */
  function atCards(input, ctx) {
    if (!input.dingtalk) return [];
    const v = C.todoFeed({ dingtalk: input.dingtalk, now: ctx.now, th: input.th, profiles: input.profiles, custNames: input.custNames });
    if (!v) return [];
    const out = [];
    ['over', 'today', 'week'].forEach(function (b) {
      (v.buckets[b] || []).forEach(function (it) {
        const at = num(it.at) || parseTs(it.at);
        const ageH = at ? (ctx.now - at) / HOUR : 0;
        const over = it.bucket === 'over';
        if (!over && ageH < TH.atMinH) return;
        const aged = Math.max(1, Math.floor(ageH));
        out.push(mk({
          kind: 'at', fp: 'at:' + it.id,
          title: (it.cust ? it.cust + ' · ' : '') + clip(it.title, 34),
          S: it.title + (it.detail ? '：' + it.detail : ''),
          M: (over ? it.dueText + '（已过回复时限）' : '未回 ' + aged + ' 小时') + ' · @我 ' + it.count + ' 条',
          mBase: false,
          A: '到钉钉群回复或转交，明确下一步与时间（来源：客户群消息）',
          R: relFor(it.cust, ctx),
          T: it.dueText || ('已等 ' + aged + ' 小时'),
          urgency: over ? 85 : ageH >= 24 ? 85 : ageH >= 8 ? 70 : 55,
          impact: 55,
          actionability: 85,
          why: over ? '群 @我 已过回复时限' : '群 @我 已等 ' + aged + ' 小时',
          target: { type: 'page', href: 'dingtalk.html', label: GO_LABEL.at }
        }));
      });
    });
    return out;
  }

  /* ⑤ 目标风险：KR 状态为风险 / 高风险；有目标值才给差距，没有就显式标注无目标基线 */
  function progressPct(v) {
    const n = num(v);
    if (n == null) return null;
    return n > 0 && n <= 1 ? Math.round(n * 100) : Math.round(n);
  }
  function okrCards(input, ctx) {
    const objs = input.okr && Array.isArray(input.okr.objectives) ? input.okr.objectives : [];
    const out = [];
    objs.forEach(function (o) {
      if (!o) return;
      (o.keyResults || []).forEach(function (k) {
        if (!k) return;
        const st = Number(k.status);
        if (TH.okrStatus.indexOf(st) < 0) return;
        const p = progressPct(k.progress);
        const tgt = k.targetLabel || (num(k.target) != null ? '完成度 ' + k.target + (k.unit || '%') : '');
        const pm = /完成度\s*(\d+(?:\.\d+)?)\s*%/.exec(tgt);
        const pctTarget = pm ? +pm[1] : (k.unit === '%' && num(k.target) != null ? num(k.target) : null);
        const diff = pctTarget != null && p != null ? Math.max(0, pctTarget - p) : null;
        const endMs = o.period && o.period.end ? parseDay(o.period.end) : null;
        const endD = endMs == null ? null : Math.round((dayStart(endMs) - ctx.today) / DAY);
        const stText = st === 6 ? '高风险' : '风险';
        const mParts = [];
        if (tgt) mParts.push('目标 ' + tgt);
        if (p != null) mParts.push('当前 ' + p + '%');
        if (diff != null) mParts.push('差 ' + diff + 'pp');
        out.push(mk({
          kind: 'okr', fp: 'okr:' + (o.id || o.idx) + ':' + (k.id || k.idx),
          title: clip((o.idx || 'O') + ' ' + (o.title || ''), 26) + ' · ' + clip(k.title || k.idx || 'KR', 24) + ' · ' + stText,
          S: (o.idx || 'O') + '「' + clip(o.title || '', 50) + '」· ' + (k.idx || 'KR') + '「' + clip(k.title || '', 50) + '」状态 ' + stText + (p != null ? '（进度 ' + p + '%）' : ''),
          M: mParts.join(' · '),
          mBase: !!tgt,
          A: '到目标平台补齐进展或风险说明；确认 KR 是否需要调整（来源：目标看板）',
          R: '个人目标 ' + (o.idx || 'O'),
          T: endMs ? (endD < 0 ? '周期已结束 ' + (-endD) + ' 天' : '周期至 ' + md(endMs) + ' · 剩 ' + endD + ' 天') : '周期未标注',
          urgency: clamp((st === 6 ? 90 : 80) + (endD != null && endD < 0 ? 10 : 0), 50, 95),
          impact: num(k.weight) != null ? clamp(40 + num(k.weight), 40, 90) : 60,
          actionability: 45,
          why: '目标 KR 状态为' + stText + (diff != null && diff > 0 ? '，距目标差 ' + diff + 'pp' : ''),
          target: { type: 'page', href: 'ask.html', label: GO_LABEL.okr }
        }));
      });
    });
    return out;
  }

  /* ⑥ 取数通道故障：CLI / Cookie 三类检查非 ok；无三类快照时退回旧 sysstatus */
  function healthCards(input, ctx) {
    const out = [];
    healthList(input).forEach(function (h) {
      if (!BAD[h.status]) return;
      const cn = STATUS_CN[h.status] || h.status;
      const at = parseTs(h.checkedAt);
      out.push(mk({
        kind: 'health', fp: 'health:' + h.layer + ':' + h.key,
        title: '取数通道「' + clip(h.name || h.key, 24) + '」' + cn,
        S: '通道「' + clip(h.name || h.key, 30) + '」状态 ' + cn + (h.note ? '：' + clip(h.note, 80) : ''),
        M: '期望 ok · 当前 ' + h.status + '（' + cn + '）' + (h.checkedAt ? ' · 检测 ' + clip(h.checkedAt, 16) : ''),
        mBase: true,
        A: h.status === 'expired' ? '重新登录或刷新凭据后重跑 refresh（来源：系统健康）' : '到系统健康页重试并查看明细（来源：系统健康）',
        R: CHANNEL_REL[h.key] || '取数链路：影响驾驶舱快照更新',
        T: h.checkedAt ? '检测于 ' + clip(h.checkedAt, 16) + (at ? ' · ' + agoText(at, ctx.now) : '') : '检测时间未标注',
        urgency: h.status === 'expired' ? 85 : 90,
        impact: CHANNEL_REL[h.key] ? 85 : 65,
        actionability: 60,
        why: '取数通道 ' + h.status + (h.note ? '（' + clip(h.note, 40) + '）' : ''),
        target: { type: 'page', href: 'health.html', label: GO_LABEL.health }
      }));
    });
    return out;
  }

  function emptyText(sources) {
    return '已接入 ' + sources.map(function (s) { return s.label; }).join(' / ')
      + '，当前阈值下没有需要行动的项。阈值：指标环比 ≤ ' + TH.metricPct + '%、商机节点 ≤ ' + TH.pplDays
      + ' 天、待办已逾期、群 @ 超 ' + TH.atMinH + ' 小时、目标风险态、取数通道非 ok。';
  }

  function cmp(a, b) {
    return b.score - a.score || b.urgency - a.urgency || (a.fp < b.fp ? -1 : a.fp > b.fp ? 1 : 0);
  }

  function build(input, opts) {
    input = input || {};
    const now = num(input.now) || Date.now();
    const today = dayStart(now);
    const view = input.aitable ? C.aitableView({ aitable: input.aitable }) : null;
    const titles = okrTitles(input.okr);
    const ctx = {
      now: now, today: today, names: nameMap(input), profiles: input.profiles || {},
      daily: view, titles: titles
    };

    const sources = [];
    if (view) sources.push({ id: 'daily', label: '日报', n: (view.trend || []).length });
    if (input.ppl && Array.isArray(input.ppl.rows)) sources.push({ id: 'ppl', label: '商机', n: input.ppl.rows.length });
    if (input.dingtalk && (Array.isArray(input.dingtalk.tasks) || Array.isArray(input.dingtalk.todos))) {
      sources.push({ id: 'dingtalk', label: '钉钉', n: (input.dingtalk.tasks || []).length + (input.dingtalk.todos || []).length });
    }
    if (titles.length) sources.push({ id: 'okr', label: '目标', n: titles.length });
    const hl = healthList(input).filter(function (h) { return h.status; });
    if (hl.length) sources.push({ id: 'health', label: '取数通道', n: hl.length });
    if (!sources.length) return null;

    let items = [].concat(
      metricCards(view, ctx), pplCards(input, ctx), todoCards(input, ctx),
      atCards(input, ctx), okrCards(input, ctx), healthCards(input, ctx)
    );

    /* 同 fp（同指标日 / 同项目 / 同任务 / 同会话 / 同 KR / 同通道）去重合并 */
    const by = {};
    let merged = 0;
    items.forEach(function (it) {
      const cur = by[it.fp];
      if (!cur) { by[it.fp] = it; return; }
      merged++;
      if (it.score > cur.score) { it.dup = (cur.dup || 1) + 1; by[it.fp] = it; }
      else cur.dup = (cur.dup || 1) + 1;
    });
    items = Object.keys(by).map(function (k) { return by[k]; });
    const allCount = items.length;

    const fb = (opts && opts.feedback) || {};
    let suppressed = 0;
    items = items.filter(function (it) {
      const f = fb[it.fp];
      if (!f || (f.state !== 'done' && f.state !== 'ignored')) return true;
      const at = num(f.at);
      if (at != null && now - at >= FB_TTL_D * DAY) return true; /* 反馈过期，事项重新进入注意力 */
      suppressed++;
      return false;
    });
    items.sort(cmp);
    items.forEach(function (it, i) { it.rank = i + 1; });

    const empty = items.length ? ''
      : (allCount && suppressed === allCount
        ? '当前 ' + allCount + ' 项注意力都已标记完成/忽略，可在下方全部恢复（反馈 ' + FB_TTL_D + ' 天后自动失效）。'
        : emptyText(sources));

    return {
      items: items, total: items.length, allCount: allCount, suppressed: suppressed, merged: merged,
      sources: sources, firstN: FIRST_N, th: TH, empty: empty
    };
  }

  return { FIRST_N: FIRST_N, FB_TTL_D: FB_TTL_D, TH: TH, KIND_LABEL: KIND_LABEL, build: build };
});
