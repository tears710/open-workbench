/* Open Workbench · 驾驶舱模型（docs/cockpit-revamp-spec.md）
 * 纯函数、无 DOM：浏览器（home.js）、本地桥（偏好校验）与 node --test 共用。
 * 输入为各快照原样对象；某来源传 null 即视为未开通，其规则整类不运行。
 * 视图：Agent&MaaS 日报（aitableView）· 本周重点客户安排（weekPlan）· 客户群 @我（todoFeed）
 *      · 今日任务（taskFeed，输入是桥 /reply/tasks 的应答而非快照）。 */
(function (root, factory) {
  const model = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = model;
  else root.OW_COCKPIT = model;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const DEFAULTS = {
    atRecentH: 48, atMaxD: 7,
    staleDingtalkH: 24, staleCustH: 36, stalePplH: 72, staleOkrH: 168
  };
  const LIMITS = {
    atRecentH: [1, 168], atMaxD: [1, 30],
    staleDingtalkH: [1, 720], staleCustH: [1, 720], stalePplH: [1, 720], staleOkrH: [1, 2160]
  };
  const LABELS = {
    atRecentH: '客户群@我进「今天」(小时)', atMaxD: '客户群@我淘汰(天)',
    staleDingtalkH: '钉钉过期(小时)', staleCustH: '客户池过期(小时)', stalePplH: 'PPL 过期(小时)', staleOkrH: 'OKR 过期(小时)'
  };
  const DAY = 86400000, HOUR = 3600000;

  function sanitize(o) {
    const out = {};
    if (!o || typeof o !== 'object') return out;
    Object.keys(LIMITS).forEach(function (k) {
      const n = Number(o[k]);
      if (o[k] === '' || o[k] == null || !isFinite(n)) return;
      out[k] = Math.min(LIMITS[k][1], Math.max(LIMITS[k][0], Math.round(n)));
    });
    return out;
  }
  function thresholds(over) { return Object.assign({}, DEFAULTS, sanitize(over)); }

  function dayStart(ms) { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); }
  function parseDay(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''));
    return m ? new Date(+m[1], +m[2] - 1, +m[3]).getTime() : null;
  }
  function parseTs(v) {
    if (v == null || v === '') return null;
    if (typeof v === 'number') return v > 0 ? v : null;
    const t = new Date(String(v).replace(' ', 'T')).getTime();
    return isNaN(t) ? null : t;
  }
  function ago(ms, now) {
    const h = Math.floor((now - ms) / HOUR);
    if (h < 1) return '刚刚';
    if (h < 24) return h + ' 小时前';
    return Math.floor(h / 24) + ' 天前';
  }
  function clip(s, n) { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; }

  /* 客户解析：全称/短名映射优先，其次在文本中找最长的已知短名 */
  function makeResolver(names, shorts) {
    const keys = shorts.slice().sort(function (a, b) { return b.length - a.length; });
    return {
      exact: function (n) { return (n && names[n]) || null; },
      within: function (text) {
        if (!text) return null;
        for (let i = 0; i < keys.length; i++) if (text.indexOf(keys[i]) >= 0) return keys[i];
        return null;
      }
    };
  }
  /* 驾驶舱各视图共用同一份名字典（快照短名 + 画像 pool 全名反查） */
  function resolverFrom(input) {
    const profiles = (input && input.profiles) || {};
    const names = Object.assign({}, (input && input.custNames) || {});
    Object.keys(profiles).forEach(function (k) { names[k] = k; if (profiles[k] && profiles[k].pool) names[profiles[k].pool] = k; });
    return makeResolver(names, Object.keys(names).filter(function (k) { return names[k] === k; }));
  }

  const WEEKDAY = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  function dayLabel(ms) { const d = new Date(ms); return WEEKDAY[d.getDay()] + ' ' + (d.getMonth() + 1) + '/' + d.getDate(); }
  function hhmm(ms) { const d = new Date(ms), p = function (n) { return (n < 10 ? '0' : '') + n; }; return p(d.getHours()) + ':' + p(d.getMinutes()); }
  /* 本地日 key：toISOString 是 UTC，东八区会把 10/13 写成 10/12 */
  function dayKey(ms) { const d = new Date(ms), p = function (n) { return (n < 10 ? '0' : '') + n; }; return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()); }
  function dueText(ms, today) {
    if (!ms) return '';
    const d = new Date(ms), p = function (n) { return (n < 10 ? '0' : '') + n; };
    const md = (d.getMonth() + 1) + '/' + d.getDate(), hm = p(d.getHours()) + ':' + p(d.getMinutes());
    const dd = Math.round((dayStart(ms) - today) / DAY);
    if (dd < 0) return '逾期 ' + (-dd) + ' 天 · ' + md;
    if (dd === 0) return '今天 ' + hm;
    if (dd === 1) return '明天 ' + hm;
    return md + '（' + dd + ' 天后）';
  }

  /* ---- Agent&MaaS 日报（钉钉 AI 表格快照，取数侧已归一；此处整理分结构并算口径摘要，未配置返回 null 整块隐藏） ---- */
  function aitableView(input) {
    const ad = input && input.aitable;
    if (!ad || ad.status === 'unconfigured' || !ad.date) return null;
    const arr = function (v) { return Array.isArray(v) ? v.filter(Boolean) : []; };
    const kpi = (ad.kpi && typeof ad.kpi === 'object') ? ad.kpi : {};
    const custTop10 = {
      agent: arr(ad.custTop10 && ad.custTop10.agent),
      maas: arr(ad.custTop10 && ad.custTop10.maas)
    };
    const campaign = arr(ad.campaign);
    const conclusions = arr(ad.conclusions);
    /* 无核心指标且客户 TOP10 不足 3 条视为空快照，整块隐藏 */
    if (kpi.total == null && kpi.maas == null && kpi.agent == null
      && custTop10.agent.length + custTop10.maas.length < 3) return null;
    const launchesAll = arr(ad.launches);
    const seats = (ad.seats && typeof ad.seats === 'object') ? ad.seats : {};
    const verdictCount = {};
    campaign.forEach(function (r) { if (r.verdict) verdictCount[r.verdict] = (verdictCount[r.verdict] || 0) + 1; });
    const verdictSummary = Object.keys(verdictCount)
      .sort(function (a, b) { return verdictCount[b] - verdictCount[a]; })
      .map(function (k) { return { label: k, n: verdictCount[k] }; });
    const date = String(ad.date || '');
    const qwen = qwenView(kpi, seats, arr(ad.trend), date);
    return {
      date: String(ad.date), fetchedAt: String(ad.fetchedAt || ''),
      source: String(ad.source || ''), href: typeof ad.href === 'string' ? ad.href : '',
      kpi: kpi, trend: arr(ad.trend),
      custTop10: custTop10,
      modelTop10: arr(ad.modelTop10),
      productChanges: arr(ad.productChanges),
      launches: { new: launchesAll.filter(function (l) { return l.kind === 'new'; }), surge: launchesAll.filter(function (l) { return l.kind !== 'new'; }) },
      scenarios: arr(ad.scenarios),
      campaign: campaign, verdictSummary: verdictSummary,
      conclusions: conclusions,
      seats: seats,
      qwen: qwen,
      allocRows: allocRows(seats, qwen, date)
    };
  }

  /* ---- 千问办公：席位使用率 × 积分消耗（指标在「席位与收入结构」千问办公行，这里只做口径换算） ----
   * 使用率＝当日消耗 credits 席位 ÷ 在用席位；分配率＝已分配 ÷ 在用（上游注明两口径不可相互倒推，只做比值展示）。
   * 席位与收入结构行缺失时回退核心指标里的在用/付费/试用席位数，此时算不出使用率。 */
  const QWEN_METRICS = {
    seats: ['在用席位数', '在用席位', '当前在用席位数'],
    paid: ['付费权益席位数', '付费权益席位', '付费权益'],
    trial: ['免费试用席位数', '免费试用席位', '免费试用'],
    assigned: ['已分配席位数', '已分配席位', '已分配'],
    active: ['当日消耗credits席位数', '当日消耗Credits席位数', '消耗credits席位数', '消耗credits席位', '消耗Credits席位'],
    credits: ['当日消耗Credits', '当日消耗credits', '消耗Credits', '消耗credits'],
    gaap: ['当日GAAP', 'GAAP']
  };
  function metricOf(metrics, keys) {
    for (let i = 0; i < keys.length; i++) {
      const m = metrics[keys[i]];
      if (m && (m.cur != null || m.prev != null)) return m;
    }
    return null;
  }
  function ratioOf(a, b) { return a != null && b ? Math.round(a / b * 1000) / 10 : null; }
  function changePct(cur, prev) { return cur != null && prev ? Math.round((cur / prev - 1) * 1000) / 10 : null; }
  function qwenView(kpi, seats, trendRows, date) {
    kpi = kpi || {};
    const item = Object.keys(seats || {}).map(function (k) { return seats[k]; })
      .filter(function (it) { return it && /千问/.test(String(it.product || '')); })[0] || null;
    const metrics = (item && item.metrics) || {};
    const pick = function (keys, fallback) {
      const raw = metricOf(metrics, keys);
      if (raw) {
        const prev = raw.prev == null ? null : raw.prev, cur = raw.cur == null ? null : raw.cur;
        return { prev: prev, cur: cur, delta: raw.delta == null ? null : raw.delta, unit: raw.unit || '', note: raw.note || '', pct: changePct(cur, prev) };
      }
      if (fallback == null) return null;
      return { prev: null, cur: fallback, delta: null, unit: '', note: '', pct: null };
    };
    const mSeats = pick(QWEN_METRICS.seats, kpi.seatQwen);
    const paid = pick(QWEN_METRICS.paid, kpi.qwenPaid);
    const trial = pick(QWEN_METRICS.trial, kpi.qwenTrial);
    const assigned = pick(QWEN_METRICS.assigned, null);
    const active = pick(QWEN_METRICS.active, kpi.qwenCredits);
    const credits = pick(QWEN_METRICS.credits, null);
    if (!mSeats && !paid && !trial && !assigned && !active && !credits) return null;
    const sc = mSeats ? mSeats.cur : null;
    const ac = active ? active.cur : null;
    const asc = assigned ? assigned.cur : null;
    const cc = credits ? credits.cur : null;
    const trend = (Array.isArray(trendRows) ? trendRows : []).filter(function (t) { return t && t.qwen; }).map(function (t) {
      const q = t.qwen;
      const seatsCur = q.seats == null ? null : q.seats, activeCur = q.active == null ? null : q.active;
      return {
        date: String(t.date), seats: seatsCur, assigned: q.assigned == null ? null : q.assigned,
        active: activeCur, credits: q.credits == null ? null : q.credits,
        useRate: ratioOf(activeCur, seatsCur), allocRate: ratioOf(q.assigned == null ? null : q.assigned, seatsCur)
      };
    }).slice(-30);
    /* 已分配席位在最新分区可能缺行（2026-11-03 起上游只回了在用/付费/试用/活跃/Credits）。
     * 分配率是驾驶舱重点指标，允许回退到最近 7 天内最后一个已分配值，但必须带 asOf 日期，不能冒充当日。 */
    let allocAssigned = asc, allocSeats = sc, allocAsOf = asc != null ? date : null, allocFallback = false;
    if (allocAssigned == null && date) {
      const today = parseDay(date);
      for (let i = trend.length - 1; i >= 0; i--) {
        const row = trend[i];
        if (!row || row.date >= date || row.assigned == null) continue;
        const at = parseDay(row.date);
        if (today == null || at == null || today - at > 7 * DAY) break;
        allocAssigned = row.assigned;
        allocSeats = row.seats == null ? sc : row.seats;
        allocAsOf = row.date;
        allocFallback = true;
        break;
      }
    }
    /* 旧快照的 trend 行还没有 qwen（本次升级前生成）：用当日席位行补齐最新点，避免趋势永远缺今天 */
    if (date && mSeats && (!trend.length || trend[trend.length - 1].date < date)) {
      trend.push({
        date: date, seats: sc, assigned: asc, active: ac, credits: cc,
        useRate: ratioOf(ac, sc), allocRate: ratioOf(asc, sc)
      });
      if (trend.length > 30) trend.splice(0, trend.length - 30);
    }
    return {
      seats: mSeats, paid: paid, trial: trial, assigned: assigned, active: active, credits: credits,
      gaap: pick(QWEN_METRICS.gaap, null),
      rates: {
        use: ratioOf(ac, sc), alloc: ratioOf(allocAssigned, allocSeats), activeAlloc: ratioOf(ac, allocAssigned),
        paidShare: ratioOf(paid ? paid.cur : null, sc)
      },
      allocMeta: {
        assigned: allocAssigned, seats: allocSeats, asOf: allocAsOf || date || '', fallback: allocFallback
      },
      perActive: cc != null && ac ? Math.round(cc / ac * 100) / 100 : null,
      trend: trend
    };
  }
  /* 各产品席位分配率台账：只统计上游同时给出「在用」与「已分配」的产品；
   * 千问办公用 qwenView 的回退口径（含 asOf），排在最前作为驾驶舱主读数。 */
  function allocRows(seats, qwen, date) {
    const rows = [];
    Object.keys(seats || {}).forEach(function (k) {
      const item = seats[k], metrics = (item && item.metrics) || {};
      const a = metricOf(metrics, QWEN_METRICS.assigned);
      const s = metricOf(metrics, QWEN_METRICS.seats);
      if (!a || a.cur == null || !s || s.cur == null) return;
      const md = /(\d{4}-\d{2}-\d{2})/.exec(String(a.note || s.note || ''));
      rows.push({
        name: String(item.product || k), pct: ratioOf(a.cur, s.cur),
        assigned: a.cur, seats: s.cur, asOf: md ? md[1] : String(date || '')
      });
    });
    if (qwen && qwen.rates && qwen.rates.alloc != null) {
      const meta = qwen.allocMeta || {};
      const row = {
        name: '千问办公', pct: qwen.rates.alloc, assigned: meta.assigned, seats: meta.seats,
        asOf: meta.asOf || String(date || ''), fallback: !!meta.fallback, primary: true
      };
      const i = rows.findIndex(function (r) { return /千问/.test(r.name); });
      if (i >= 0) rows[i] = row; else rows.push(row);
    }
    rows.sort(function (a, b) {
      return (b.primary === true) - (a.primary === true) || (b.seats || 0) - (a.seats || 0);
    });
    return rows;
  }

  /* ---- 本周重点客户安排：钉钉日程 × PPL 关联 ---- */
  function pplNextNode(r, today) {
    const cands = [];
    const sign = parseDay(r.expectedContractDate);
    const gaap = parseDay(r.expectedGaapStartDate);
    if (sign) cands.push({ label: '签约', ms: sign });
    if (gaap) cands.push({ label: '起量', ms: gaap });
    if (!cands.length) return null;
    cands.sort(function (a, b) { return Math.abs(a.ms - today) - Math.abs(b.ms - today); });
    const d = Math.round((dayStart(cands[0].ms) - today) / DAY);
    return { label: cands[0].label, d: d, text: d < 0 ? cands[0].label + '逾期 ' + (-d) + ' 天' : d === 0 ? cands[0].label + '今天' : cands[0].label + ' ' + d + ' 天后' };
  }
  /* 会前该看哪几个商机：在谈阶段优先，其次节点最近，再次金额 */
  function pickDeals(rows, today, n) {
    if (!rows || !rows.length) return { deals: [], total: 0, potential: 0 };
    const scored = rows.map(function (r) {
      const stage = String(r.projectStageNameCn || '');
      return { r: r, active: stage && stage !== '潜在商机' ? 1 : 0, node: pplNextNode(r, today), amt: +r.projectPrice || 0, stage: stage };
    });
    scored.sort(function (a, b) {
      return b.active - a.active
        || ((a.node ? Math.abs(a.node.d) : 1e9) - (b.node ? Math.abs(b.node.d) : 1e9))
        || (b.amt - a.amt);
    });
    return {
      deals: scored.slice(0, n || 3).map(function (s) {
        return { name: clip(s.r.projectName, 40), stage: s.stage, price: s.amt, node: s.node ? s.node.text : '' };
      }),
      total: rows.length,
      potential: scored.filter(function (s) { return !s.active; }).length
    };
  }
  function weekPlan(input) {
    const dt = input && input.dingtalk;
    if (!dt || !Array.isArray(dt.calendarEvents)) return null;
    const now = (input && input.now) || Date.now();
    const today = dayStart(now);
    const span = Math.max(1, Math.min(14, (input && input.days) || 7));
    const end = today + span * DAY;
    const R = resolverFrom(input);
    const rows = input && input.ppl && Array.isArray(input.ppl.rows) ? input.ppl.rows : null;
    const byCust = {};
    if (rows) rows.forEach(function (r) {
      const c = R.exact(r.poolName) || R.exact(r.customerName) || R.within(r.customerName);
      if (c) (byCust[c] = byCust[c] || []).push(r);
    });
    const byDay = {};
    let eventCount = 0;
    const custs = {};
    dt.calendarEvents.forEach(function (e) {
      const st = parseTs(e.startMs) || parseTs(e.start);
      if (!st || st < today || st >= end) return;
      if (!(e.custKeys && e.custKeys.length)) return;
      const cust = R.exact(e.custKeys[0]) || String(e.custKeys[0]);
      const en = parseTs(e.endMs) || st;
      const picked = pickDeals(byCust[cust], today, 3);
      const item = {
        cust: cust, title: clip(e.title, 40), startMs: st, endMs: en, allDay: !!e.allDay,
        time: e.allDay ? '全天' : hhmm(st) + (en > st ? '–' + hhmm(en) : ''),
        deals: picked.deals, dealTotal: picked.total, dealPotential: picked.potential,
        href: 'dingtalk.html'
      };
      const dk = dayStart(st);
      (byDay[dk] = byDay[dk] || []).push(item);
      eventCount++;
      custs[cust] = 1;
    });
    const days = Object.keys(byDay).map(Number).sort(function (a, b) { return a - b; }).map(function (ms) {
      const items = byDay[ms].sort(function (a, b) { return a.startMs - b.startMs; });
      return { ms: ms, key: dayKey(ms), label: dayLabel(ms), isToday: ms === today, items: items };
    });
    return { days: days, eventCount: eventCount, custCount: Object.keys(custs).length, span: span, hasPpl: !!rows };
  }

  /* ---- 客户群 @我：只保留已打客户标的群聊 @我（会话 custKeys 判定），单聊 / 内部群不进驾驶舱 ---- */
  const TODO_BUCKETS = [{ id: 'over', t: '已逾期' }, { id: 'today', t: '今天' }, { id: 'week', t: '本周' }];
  function todoFeed(input) {
    const dt = input && input.dingtalk;
    if (!dt || !Array.isArray(dt.todos) || !Array.isArray(dt.conversations)) return null;
    const th = thresholds(input && input.th);
    const now = (input && input.now) || Date.now();
    const today = dayStart(now);
    const R = resolverFrom(input);
    const custOf = {};
    /* 客户群 = 会话已打客户标且非【内】/【弹内】前缀；内部群的 custKeys 是触达证据口径，不进 @我 队列 */
    dt.conversations.forEach(function (c) {
      if (!c || !c.id || !c.custKeys || !c.custKeys.length) return;
      if (/^【(弹内|内)】/.test(String(c.name || ''))) return;
      custOf[c.id] = c.custKeys[0];
    });
    const byConv = {};
    (dt.todos || []).forEach(function (t) {
      if (!t || t.single || !custOf[t.convId]) return;
      (byConv[t.convId] = byConv[t.convId] || []).push(t);
    });
    const items = [];
    Object.keys(byConv).forEach(function (k) {
      const list = byConv[k].slice().sort(function (a, b) { return (b.atMs || 0) - (a.atMs || 0); });
      const last = list[0];
      const latest = parseTs(last.atMs) || parseTs(last.time);
      if (!latest) return;
      const dl = list.map(function (t) { return parseDay(t.deadline) || parseTs(t.deadline); }).filter(Boolean).sort(function (a, b) { return a - b; })[0] || null;
      let bucket;
      if (dl) {
        const d = Math.round((dayStart(dl) - today) / DAY);
        bucket = d < 0 ? 'over' : d === 0 ? 'today' : d <= 7 ? 'week' : null;
      } else {
        const ageH = (now - latest) / HOUR;
        bucket = ageH <= th.atRecentH ? 'today' : ageH <= th.atMaxD * 24 ? 'week' : null;
      }
      if (!bucket) return;
      const ck = custOf[k];
      items.push({
        src: 'at', id: 'at:' + k, cust: (R.exact(ck) || ck) || R.within(last.convName),
        title: '回复「' + clip(last.convName, 24) + '」' + (list.length > 1 ? '中的 ' + list.length + ' 条 @我' : '的 @我'),
        detail: clip((last.sender ? last.sender + '：' : '') + (last.text || ''), 48),
        dueMs: dl, at: latest, count: list.length,
        dueText: dl ? dueText(dl, today) : ago(latest, now) + ' @我',
        bucket: bucket, href: 'dingtalk.html', go: '钉钉'
      });
    });
    const keep = items.filter(function (i) { return i.bucket; });
    const buckets = { over: [], today: [], week: [] };
    keep.forEach(function (i) { buckets[i.bucket].push(i); });
    Object.keys(buckets).forEach(function (b) {
      buckets[b].sort(function (x, y) { return (x.dueMs || 0) - (y.dueMs || 0) || (y.at || 0) - (x.at || 0); });
    });
    const counts = {};
    TODO_BUCKETS.forEach(function (b) { counts[b.id] = buckets[b.id].length; });
    return {
      buckets: buckets, counts: counts, total: keep.length, th: th,
      convCount: Object.keys(byConv).length, hasAt: true
    };
  }

  /* ---- 今日任务：待回复识别结果（桥 GET /reply/tasks · 判定落本机 sqlite，不进快照） ----
   * 桥离线或本机引擎缺失（available!==true）即返回 null，整块隐藏——驾驶舱不显示半截能力。
   * 服务端已按「低置信垫后 + 紧急度 + 拖了多久」排好序，这里只做展示派生：分组、标签、等待时长、
   * 以及「N 条待回复 → M 项任务」的过滤账（被规则/模型判掉的去向要看得见，否则像是漏了）。 */
  const TASK_BUCKETS = [{ id: 'nobody', t: '无人跟进', d: '客户问题没人接' }, { id: 'me', t: '需我介入', d: '点名我或无人可代答' }];
  const TASK_URGENCY = { urgent: ['red', '紧急'], overdue: ['b', '已拖延'], high: ['amber', '较紧急'], mid: ['blue', '待回复'], low: ['b', '可稍后'] };
  const TASK_CHANNEL = { wechat: '微信', dingtalk: '钉钉' };

  function waitText(at, ageDays, now) {
    if (!at) return '';
    const d = ageDays == null ? (now - at) / DAY : ageDays;
    if (d >= 1) return '等了 ' + Math.round(d) + ' 天';
    const h = Math.floor((now - at) / HOUR);
    if (h >= 1) return '等了 ' + h + ' 小时';
    return '刚来';
  }

  /* 候选自带的 hint 里常带「（等了 813 分钟）」，与 wait 标签重复且单位更差，展示前去掉 */
  function taskFeed(input) {
    const t = input && input.tasks;
    if (!t || t.ok !== true || t.available !== true) return null;
    const now = (input && input.now) || Date.now();
    const secs = Array.isArray(t.sections) ? t.sections : [];
    const cnt = (t.counts && typeof t.counts === 'object') ? t.counts : {};
    const sections = TASK_BUCKETS.map(function (b) {
      const sec = secs.filter(function (s) { return s && s.bucket === b.id; })[0] || {};
      const items = (Array.isArray(sec.items) ? sec.items : []).filter(function (x) { return x && x.fp; }).map(function (x) {
        const u = TASK_URGENCY[x.urgency] || ['', ''];
        return {
          fp: String(x.fp), id: String(x.id || ''), cust: x.cust || '', conv: clip(x.conv, 28),
          title: clip(x.title, 40) || ('查看 ' + clip(x.conv, 20) + ' 的未回消息'),
          reason: clip(x.reason, 90), owner: clip(x.owner, 20),
          channel: TASK_CHANNEL[x.channel] || '', single: !!x.single, atMe: !!x.atMe,
          urgCls: u[0], urgText: u[1], wait: waitText(x.at, x.ageDays, now),
          hint: clip(String(x.hint || '').replace(/（等了[^）]*）/g, ''), 40), lowConf: x.confidence === 'low',
          at: x.at || null, bucket: b.id,
          href: x.id ? 'msgcenter.html#reply=' + encodeURIComponent(x.id) : 'msgcenter.html'
        };
      });
      return { id: b.id, title: b.t, desc: b.d, items: items, count: items.length };
    });
    const total = sections.reduce(function (n, s) { return n + s.count; }, 0);
    /* 过滤账：判掉的去向（他人已支持 / 无需任务 / 内部沟通）+ 尚未判定的条数 */
    const dropped = [
      { n: cnt.handled || 0, l: '他人已支持' }, { n: cnt.none || 0, l: '无需任务' },
      { n: cnt.internal || 0, l: '内部沟通' }
    ].filter(function (x) { return x.n > 0; });
    return {
      sections: sections, total: total, counts: cnt, dropped: dropped,
      scanned: t.scanned || 0, unjudged: cnt.unjudged || 0,
      day: String(t.day || ''), updatedAt: t.updatedAt ? parseTs(t.updatedAt) : null,
      updatedAgo: t.updatedAt && parseTs(t.updatedAt) ? ago(parseTs(t.updatedAt), now) : '',
      running: !!(t.worker && t.worker.running),
      engine: String(t.engine || ''),
      empty: total ? '' : '今日待回复都已有人跟进或无需回复，没有要你亲自处理的任务。'
    };
  }

  /* ---- 战略方向：人工维护的会议提炼（data/strategy.js），未配置或无主线返回 null 整块隐藏 ---- */
  const ST_COLORS = ['b', 'blue', 'green', 'purple', 'amber'];
  function strategyView(input) {
    const s = input && input.strategy;
    if (!s || s.status === 'unconfigured') return null;
    const arr = function (v) { return Array.isArray(v) ? v.filter(function (x) { return x && typeof x === 'object'; }) : []; };
    const color = function (c) { return ST_COLORS.indexOf(c) >= 0 ? c : ''; };
    const pillars = arr(s.pillars).map(function (p) {
      return { tag: clip(p.tag, 16), t: clip(p.t, 24), d: clip(p.d, 140), color: color(p.color) };
    }).filter(function (p) { return p.t; });
    const headline = clip(s.headline, 120);
    if (!headline && !pillars.length) return null;
    const src = s.source && typeof s.source === 'object' ? s.source : {};
    const link = function (o) { return typeof o.href === 'string' ? o.href : ''; };
    return {
      headline: headline,
      paths: (Array.isArray(s.paths) ? s.paths : []).map(function (x) { return clip(x, 20); }).filter(Boolean),
      stats: arr(s.stats).map(function (k) { return { n: clip(k.n, 14), l: clip(k.l, 20), s: clip(k.s, 24) }; }).filter(function (k) { return k.n && k.l; }),
      pillars: pillars,
      shifts: arr(s.shifts).map(function (x) { return { from: clip(x.from, 20), to: clip(x.to, 32) }; }).filter(function (x) { return x.from && x.to; }),
      plans: arr(s.plans).map(function (x) { return { t: clip(x.t, 20), d: clip(x.d, 60) }; }).filter(function (x) { return x.t; }),
      planNote: clip(s.planNote, 80),
      actions: arr(s.actions).map(function (x) { return { t: clip(x.t, 90), href: link(x), go: clip(x.go, 10) }; }).filter(function (x) { return x.t; }),
      readMore: s.readMore && typeof s.readMore === 'object' && s.readMore.t ? { t: clip(s.readMore.t, 40), href: link(s.readMore) } : null,
      source: { title: clip(src.title, 40), date: clip(src.date, 10), href: link(src) },
      updatedAt: clip(s.updatedAt, 10)
    };
  }

  /* ---- 数字穿透：数字 → 客户归因（drillMetric）· 客户全链（custChain） ----
   * 全部由现有快照派生，不造基线、不引入新数据源；来源未开通即对应分区缺失（null → 前端整块隐藏）。
   * 席位只有产品级快照：席位穿透的客户列以 Agent GAAP 变化做近似口径，显式标注「近似」，不把近似说成归因。 */

  function sideRows(v, side) {
    return side === 'total'
      ? v.custTop10.maas.concat(v.custTop10.agent)
      : v.custTop10[side] || [];
  }
  /* 合计侧两表同客户并存：按客户合并变化额，驱动模型/归因取绝对值更大的一侧 */
  function mergeTotalRows(rows) {
    const by = {};
    rows.forEach(function (r) {
      const c = r.cust, cur = by[c];
      if (!cur) { by[c] = { cust: c, prev: r.prev, cur: r.cur, delta: r.delta, pct: r.pct, models: r.models, attribution: r.attribution, product: r.product, dual: r.dual, side: r.side }; return; }
      cur.delta = (cur.delta || 0) + (r.delta || 0);
      if (Math.abs(r.delta || 0) > Math.abs(cur.deltaRaw || 0)) {
        cur.deltaRaw = r.delta;
        cur.models = r.models; cur.attribution = r.attribution; cur.side = r.side;
      }
      cur.dual = !!cur.dual || !!r.dual;
    });
    return Object.keys(by).map(function (k) { const o = by[k]; delete o.deltaRaw; return o; });
  }

  function drillMetric(input, key) {
    const v = aitableView(input);
    if (!v) return null;
    const k = v.kpi;
    if (key === 'seat') {
      const prods = Object.keys(v.seats).map(function (pk) {
        const it = v.seats[pk], mks = it.metrics || {};
        return { name: it.product || pk, metrics: Object.keys(mks).map(function (mk) {
          const m = mks[mk];
          return { k: mk, prev: m.prev, cur: m.cur, delta: m.delta, unit: m.unit || '', note: m.note || '' };
        }) };
      });
      const contrib = v.custTop10.agent.slice().sort(function (a, b) { return Math.abs(b.delta || 0) - Math.abs(a.delta || 0); });
      const sum = contrib.reduce(function (s, r) { return s + Math.abs(r.delta || 0); }, 0);
      contrib.forEach(function (r) { r.share = sum ? Math.round(Math.abs(r.delta || 0) / sum * 100) : 0; });
      const split = [
        { label: 'Qoder', n: k.seatQoder }, { label: 'Qoder CN', n: k.seatQoderCn }, { label: '千问', n: k.seatQwen }
      ].filter(function (s) { return s.n != null; });
      const cls = v.conclusions.filter(function (c) { return !c.cust || /席位/.test(c.kind) || contrib.some(function (r) { return r.cust === c.cust; }); });
      return {
        key: 'seat', side: 'seat', title: 'Agent 席位', unit: '席',
        cur: k.seatTotal, delta: k.seatDelta, pct: null,
        split: split, products: prods,
        contributors: contrib, shareNote: contrib.length ? '客户列按 Agent GAAP 变化近似（席位无客户级快照）' : '',
        proxy: true, conclusions: cls,
        empty: contrib.length || prods.length ? '' : '席位快照还没有产品明细'
      };
    }
    const cur = k[key], pctv = k[key + 'Pct'];
    if (cur == null) return null;
    let rows = sideRows(v, key);
    if (key === 'total') rows = mergeTotalRows(rows.map(function (r) { return Object.assign({ side: v.custTop10.maas.indexOf(r) >= 0 ? 'maas' : 'agent' }, r); }));
    rows = rows.slice().sort(function (a, b) { return Math.abs(b.delta || 0) - Math.abs(a.delta || 0); });
    const sum = rows.reduce(function (s, r) { return s + Math.abs(r.delta || 0); }, 0);
    rows.forEach(function (r) { r.share = sum ? Math.round(Math.abs(r.delta || 0) / sum * 100) : 0; });
    const custs = {};
    rows.forEach(function (r) { custs[r.cust] = 1; });
    const kw = { maas: 'MaaS', agent: 'Agent', total: '' }[key];
    const cls = v.conclusions.filter(function (c) {
      if (!kw) return true;
      return (c.cust && custs[c.cust]) || c.kind.indexOf(kw) >= 0;
    });
    const title = { total: '合计 GAAP', maas: 'MaaS GAAP', agent: 'Agent GAAP' }[key];
    return {
      key: key, side: key, title: title, unit: '万',
      cur: cur, delta: k[key + 'Delta'] != null ? k[key + 'Delta'] : null, pct: pctv,
      contributors: rows, shareNote: rows.length ? '占比＝该客户 |Δ| ÷ 已列客户 |Δ| 合计' : '',
      proxy: false,
      signals: v.launches.new.concat(v.launches.surge).filter(function (l) { return key !== 'agent'; }),
      conclusions: cls, campaign: key === 'maas' ? [] : v.campaign,
      empty: rows.length ? '' : '当日' + title + '没有客户级变化（可能整体持平或快照稀疏）'
    };
  }

  /* ---- 客户全链：日报证据 → 动作时间线 → 相关人 → 后续规划 ---- */
  function custChain(input, cust) {
    if (!cust) return null;
    const now = (input && input.now) || Date.now();
    const today = dayStart(now);
    const v = aitableView(input);
    const R = resolverFrom(input);
    const key = R.exact(cust) || cust;
    const P = (input && input.profiles) || {};
    const prof = P[key] || null;
    const dt = input && input.dingtalk;
    const arr = function (x) { return Array.isArray(x) ? x.filter(Boolean) : []; };

    /* 日报证据：客户级 GAAP 变化 / 驱动模型 / 归因 / 判断 */
    const sides = [];
    if (v) {
      ['maas', 'agent'].forEach(function (sd) {
        const r = v.custTop10[sd].filter(function (x) { return x.cust === key; })[0];
        if (r) sides.push({ side: sd, prev: r.prev, cur: r.cur, delta: r.delta, pct: r.pct, models: arr(r.models), attribution: r.attribution || '', product: r.product || '' });
      });
    }
    const campaign = v ? v.campaign.filter(function (r) { return r.cust === key; })[0] || null : null;
    const launches = v ? v.launches.new.concat(v.launches.surge).filter(function (l) { return l.cust === key; }) : [];
    const scenarios = v ? v.scenarios.filter(function (s) { return s.cust === key; }) : [];
    const conclusions = v ? v.conclusions.filter(function (c) { return c.cust === key; }) : [];

    /* 动作时间线：工作日志（active）按日期倒序 */
    const wl = input && input.worklog && arr(input.worklog.rows).filter(function (r) { return r && r.active !== false; }) || [];
    const myActs = wl.filter(function (r) {
      const c = R.exact(r.customer) || R.within(r.customer);
      return c === key;
    }).sort(function (a, b) { return String(b.date || '').localeCompare(String(a.date || '')); });
    const acts = myActs.slice(0, 12).map(function (r) {
      return { date: String(r.date || '').slice(5), title: clip(r.title, 60), category: r.category || '', topic: clip(r.topic, 40),
        note: clip(r.note, 80), channel: r.sourceChannel || '', deliverable: r.deliverable || '' };
    });

    /* 触达与相关人：客户群最近消息 + BTE 对接人 + 动作来源（谁做的动作：会话/渠道） */
    const convs = dt && arr(dt.conversations).filter(function (c) { return c && c.custKeys && c.custKeys[0] === key; }) || [];
    const convIds = {}; convs.forEach(function (c) { convIds[c.id] = c; });
    const msgs = dt && arr(dt.contextMsgs).filter(function (m) { return convIds[m.convId]; })
      .sort(function (a, b) { return (b.atMs || 0) - (a.atMs || 0); }).slice(0, 5) || [];
    const touches = msgs.map(function (m) {
      return { time: m.time || '', sender: m.sender || '', atMe: !!m.atMe, conv: clip(m.convName, 18), text: clip(m.text, 60) };
    });
    const bte = {}; const senders = {};
    convs.forEach(function (c) { arr(c.btePersons).forEach(function (n) { bte[n] = 1; }); });
    msgs.forEach(function (m) { if (m.sender) senders[m.sender] = 1; });
    const srcCount = {};
    myActs.forEach(function (r) { if (r.sourceKey) srcCount[r.sourceKey] = (srcCount[r.sourceKey] || 0) + 1; });
    const sources = Object.keys(srcCount).sort(function (a, b) { return srcCount[b] - srcCount[a]; })
      .slice(0, 4).map(function (n) { return { name: clip(n, 20), n: srcCount[n] }; });

    /* 商机与规划：PPL 项目节点 / 钉钉待办与日程 / 场景建议与转化判断 */
    const rows = input && input.ppl && arr(input.ppl.rows) || [];
    const deals = rows.filter(function (r) {
      const c = R.exact(r.poolName) || R.exact(r.customerName) || R.within(r.customerName);
      return c === key;
    }).map(function (r) {
      const stage = String(r.projectStageNameCn || '');
      return { name: clip(r.projectName, 44), stage: stage, price: +r.projectPrice || 0,
        node: pplNextNode(r, today), projectId: r.projectId ? String(r.projectId) : '' };
    });
    const todos = dt && arr(dt.tasks).filter(function (t) { return t && t.custKeys && t.custKeys.indexOf(key) >= 0; }).slice(0, 6).map(function (t) {
      const dl = t.dueMs || parseTs(t.due);
      return { title: clip(t.title, 60), dueText: dl ? dueText(dl, today) : '', overdue: !!dl && dl < today };
    }) || [];
    const end = today + 14 * DAY;
    const events = dt && arr(dt.calendarEvents).filter(function (e) {
      const st = parseTs(e.startMs) || parseTs(e.start);
      return st && st >= today && st < end && e.custKeys && e.custKeys.indexOf(key) >= 0;
    }).sort(function (a, b) { return (parseTs(a.startMs) || 0) - (parseTs(b.startMs) || 0); }).slice(0, 6).map(function (e) {
      const st = parseTs(e.startMs) || parseTs(e.start);
      return { label: dayLabel(st), time: e.allDay ? '全天' : hhmm(st), title: clip(e.title, 40) };
    }) || [];
    const groupTodos = dt && arr(dt.todos).filter(function (t) { return t && convIds[t.convId]; })
      .sort(function (a, b) { return (parseTs(b.atMs) || parseTs(b.time) || 0) - (parseTs(a.atMs) || parseTs(a.time) || 0); }).slice(0, 4).map(function (t) {
        const dl = parseDay(t.deadline) || parseTs(t.deadline);
        return { title: '群「' + clip(t.convName, 16) + '」@我：' + clip(t.text, 40), dueText: dl ? dueText(dl, today) : ago(parseTs(t.atMs) || parseTs(t.time) || now, now), overdue: !!dl && dl < today };
      }) || [];
    const advice = scenarios.map(function (s) { return clip(s.advice, 80); }).filter(Boolean);
    const nodes = deals.filter(function (d) { return d.node; }).map(function (d) { return { label: d.node.text, project: d.name }; });

    const val = prof && prof.value || {};
    const found = !!(prof || sides.length || myActs.length || convs.length || deals.length);
    return {
      cust: key, now: now, found: found,
      profile: prof ? { pool: prof.pool && prof.pool !== key ? prof.pool : key, biz: prof.biz || '', area: prof.area || '',
        lmGaap: prof.lmGaap, gaapD: prof.gaapD, gaapDRate: prof.gaapDRate, layer: val.layerLabel || '', ecid: prof.ecid || '' } : null,
      daily: { sides: sides, verdict: campaign && campaign.verdict || '', dual: !!(campaign && campaign.verdict !== '' && sides.length === 2),
        launches: launches.map(function (l) { return { kind: l.kind === 'new' ? '新上量' : '显著放量', model: l.model, delta: l.delta, pct: l.pct, versionSignal: !!l.versionSignal }; }),
        scenarios: scenarios.map(function (s) { return { ability: s.ability || '', scene: clip(s.scene, 60), mix: clip(s.mix, 60), single: s.single }; }),
        conclusions: conclusions.map(function (c) { return { kind: c.kind || '', priority: c.priority || '', text: clip(c.text, 90) }; }) },
      actions: { rows: acts, total: myActs.length },
      touches: { rows: touches, total: msgs.length },
      people: { bte: Object.keys(bte).slice(0, 6), senders: Object.keys(senders).slice(0, 6), sources: sources },
      deals: deals, dealTotal: deals.length,
      plans: { todos: todos, groupTodos: groupTodos, events: events, nodes: nodes, advice: advice, verdict: campaign && campaign.verdict || '' },
      empty: found ? '' : '客户池、日报、工作日志与钉钉快照都没有该客户的记录'
    };
  }

  /* 团队动向：data/team.js 快照 → 右栏摘要。AI 判定在列 SA+BTE 进展（重要置顶，截 6 条）；
   * 无 AI（模型不可用/失败）回退「各人最新一篇」。返回 null = 未配置或空窗口，整块隐藏。 */
  function teamFeed(input) {
    const t = input && input.team;
    if (!t || t.status === 'unconfigured') return null;
    const reports = Array.isArray(t.reports) ? t.reports : [];
    if (!reports.length) return null;
    const people = Array.isArray(t.people) ? t.people : [];
    const ai = t._ai || null;
    const hls = (ai && Array.isArray(ai.highlights)) ? ai.highlights : [];
    const findPerson = function (name) {
      if (!name) return null;
      return people.find(function (p) { return p.name === name; })
        || people.find(function (p) { return p.name && (p.name.indexOf(name) >= 0 || name.indexOf(p.name) >= 0); }) || null;
    };
    const cls = function (name) { const p = findPerson(name); return p ? p.cls : 'other'; };
    const fallback = !hls.length;
    let items;
    if (fallback) {
      items = people.slice(0, 6).map(function (p) {
        const r = reports.find(function (x) { return x.sender === p.name; });
        return { name: p.name, cls: p.cls, cust: '', text: r ? clip(r.title, 80) : '', at: r ? r.at : '', kind: '', important: false };
      });
    } else {
      items = hls.filter(function (h) { return h.text || h.cust; })
        .sort(function (a, b) { return (b.important === true) - (a.important === true); })
        .slice(0, 6)
        .map(function (h) {
          return { name: h.name, cls: cls(h.name), cust: h.cust || '', text: clip(h.text, 90), at: h.at || '', kind: h.kind || '', important: h.important === true };
        });
    }
    return {
      total: fallback ? reports.length : hls.length,
      fallback: fallback,
      overall: ai ? clip(ai.overall, 160) : '',
      stale: ai ? ai.stale === true : false,
      aiAt: ai ? ai.at : '',
      days: t.days || 14,
      items: items,
      at: t._fetchedAt
    };
  }

  return { DEFAULTS: DEFAULTS, LIMITS: LIMITS, LABELS: LABELS, TODO_BUCKETS: TODO_BUCKETS,
    TASK_BUCKETS: TASK_BUCKETS, TASK_URGENCY: TASK_URGENCY,
    sanitize: sanitize, thresholds: thresholds,
    aitableView: aitableView, qwenView: qwenView, weekPlan: weekPlan, todoFeed: todoFeed, pplNextNode: pplNextNode, pickDeals: pickDeals,
    taskFeed: taskFeed, waitText: waitText,
    strategyView: strategyView,
    drillMetric: drillMetric, custChain: custChain,
    teamFeed: teamFeed };
});
