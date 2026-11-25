/* SA 客户全生命周期 · 阶段读数 / 本周该动 / 关注分（docs/lifecycle-redesign-plan.md）
 * 纯函数模型：页面只做渲染与交互，口径与排序在这里固化，Node 侧可直接单测。
 * 数据全部来自现有快照（PPL / 客户画像 / 台账 / 资源台账 / CRS / 触达索引），不新增采集。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OW_LIFECYCLE_MODEL = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DAY = 86400000;
  var FUNNEL = ['商机确认', '技术方案', '商务谈判', '商务方案', '合同签署'];
  /* 在途 = 漏斗去掉「技术方案」（技术方案计入 B，避免双算） */
  var IN_FLIGHT = ['商机确认', '商务谈判', '商务方案', '合同签署'];
  var GROWING = ['开始上量', '资源上量'];

  /* 行动规则优先级（1 最高）；同客户同原因去重后按此排序 */
  var REASON_PRIORITY = ['ledgerP0', 'contractOverdue', 'contractNear', 'resourceDrop', 'crsGap', 'inbound', 'touchStale', 'revenueDrop'];
  var REASON_META = {
    ledgerP0: { t: '台账 P0', tone: 'red', kind: 'ledger', act: '看研判' },
    contractOverdue: { t: '签约逾期', tone: 'red', kind: 'cust', act: '看客户' },
    contractNear: { t: '签约预警', tone: 'amber', kind: 'cust', act: '看客户' },
    resourceDrop: { t: '资源周降', tone: 'amber', kind: 'resource', act: '看资源' },
    crsGap: { t: '报备缺口', tone: 'amber', kind: 'crs', act: '去报备' },
    inbound: { t: '来信未立项', tone: 'amber', kind: 'oppty', act: '看来信' },
    touchStale: { t: '触达停滞', tone: 'amber', kind: 'cust', act: '看客户' },
    revenueDrop: { t: '收入异动', tone: 'amber', kind: 'cust', act: '看客户' }
  };
  /* 关注分只用于排序，不作为绩效；封顶 100 */
  var SCORE_WEIGHTS = { contractDue: 40, resourceDrop: 25, touchStale: 20, ledgerP0: 20, crsGap: 20, inbound: 15, revenueDrop: 10 };

  /* 旧 hash → 新入口；新入口原样返回 */
  var GROW_ENTRIES = ['portfolio', 'cards', 'ledger', 'resource', 'maas'];
  var LEGACY_GROW = { board: 'portfolio', card: 'cards', usage: 'resource', resledger: 'resource', ledger: 'ledger', maas: 'maas' };
  var GROW_SUBS = {
    portfolio: ['segs', 'camp', 'focus', 'table'],
    cards: ['ka', 'agent', 'maas', 'nu'],
    ledger: ['overview', 'member'],
    resource: ['holdings', 'wow']
  };

  function str(v) { return v == null ? '' : String(v); }
  function num(v) { var n = +v; return isFinite(n) ? n : 0; }
  function dayNum(y, m, d) { return Math.floor(Date.UTC(y, m - 1, d) / DAY); }
  function parseDay(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str(s));
    return m ? dayNum(+m[1], +m[2], +m[3]) : null;
  }
  function todayNum(now) {
    var d = new Date(now);
    return dayNum(d.getFullYear(), d.getMonth() + 1, d.getDate());
  }
  /* 签约日距今天数：正数=未来，负数=已逾期 */
  function daysUntil(due, now) {
    var t = parseDay(due);
    return t == null ? null : t - todayNum(now);
  }
  function daysSince(ms, now) {
    var n = +ms;
    if (!n && typeof ms === 'string' && ms) n = Date.parse(ms.replace(' ', 'T'));
    return n ? Math.floor((now - n) / DAY) : null;
  }
  function fmtWan(v) {
    var n = num(v);
    if (!n) return '—';
    if (Math.abs(n) >= 10000) return (n / 10000).toLocaleString('zh-CN', { maximumFractionDigits: 1 }) + ' 万';
    return n.toLocaleString('zh-CN') + ' 元';
  }
  function fmtPct(v) {
    var n = num(v);
    return (n > 0 ? '+' : '') + Math.round(n * 100) + '%';
  }
  function cut(s, n) {
    var t = str(s);
    return t.length > n ? t.slice(0, n) + '…' : t;
  }

  var RES_LABEL = { ecs: 'ECS', oss: 'OSS', db: '数据库', cloud: '云原生', net: '网络' };
  var RES_UNIT = { ecs: '核', oss: 'TB', db: '核', cloud: '核', net: 'CU' };

  /* ---------------- 阶段轴 ---------------- */
  /* input:
   *   now, pplRows([{projectStageNameCn, expectedContractDate, key}] | null),
   *   profileKeys([] | null), inboundOpen(number | null), worklogStages({} | null),
   *   resourceAlerts([{key}] | null), crsGaps([] | null), ledgerP0(number | null),
   *   touch({key:[{atMs}]} | null), staleDays(number)
   * 返回每阶段 { n, unit, label, pending:[{key,n,l}] }；n=null 表示无数据源（显示 —，不造假 0）。 */
  function stageMetrics(input) {
    var o = input || {};
    var now = o.now || Date.now();
    var rows = o.pplRows || null;
    var touch = o.touch || null;
    var staleD = o.staleDays == null ? 30 : o.staleDays;

    function count(stage) {
      if (!rows) return null;
      return rows.filter(function (r) { return r.projectStageNameCn === stage; }).length;
    }
    function inFlight() {
      return (rows || []).filter(function (r) { return IN_FLIGHT.indexOf(r.projectStageNameCn) >= 0; });
    }
    /* 已知触达且超过阈值的客户数；完全无触达记录的不算停滞（证据不足），有触达才会判 */
    function staleKeys(stage) {
      if (!rows || !touch) return null;
      var seen = {}, out = 0;
      rows.forEach(function (r) {
        if (r.projectStageNameCn !== stage || !r.key || seen[r.key]) return;
        var evs = touch[r.key] || [];
        var last = evs.reduce(function (m, e) { return Math.max(m, +e.atMs || 0); }, 0);
        if (!last) return;
        seen[r.key] = 1;
        if ((now - last) / DAY > staleD) out += 1;
      });
      return out;
    }
    function tone(n) { return n == null ? 'na' : n === 0 ? 'ok' : n <= 2 ? 'warn' : 'bad'; }

    var overdue = rows ? inFlight().filter(function (r) {
      var d = daysUntil(r.expectedContractDate, now);
      return d != null && d < 0;
    }).length : null;
    var near = rows ? inFlight().filter(function (r) {
      var d = daysUntil(r.expectedContractDate, now);
      return d != null && d >= 0 && d <= 30;
    }).length : null;
    var p0 = o.ledgerP0 == null ? null : num(o.ledgerP0);
    var resN = o.resourceAlerts ? o.resourceAlerts.length : null;
    var crsN = o.crsGaps ? o.crsGaps.length : null;
    var staleA = staleKeys('潜在商机');
    var staleB = staleKeys('技术方案');

    return {
      discover: {
        n: count('潜在商机'), unit: '个', label: '潜在商机',
        pending: [
          { key: 'inbound', n: o.inboundOpen == null ? null : num(o.inboundOpen), l: '待立项' },
          { key: 'stale', n: staleA, l: '停滞 >' + staleD + ' 天' }
        ]
      },
      shape: {
        n: count('技术方案'), unit: '个', label: '技术方案',
        pending: [{ key: 'stale', n: staleB, l: '触达 >' + staleD + ' 天' }]
      },
      land: {
        n: rows ? inFlight().length : null, unit: '个', label: '在途',
        pending: [
          { key: 'overdue', n: overdue, l: '逾期' },
          { key: 'near', n: near, l: '30 天签约' }
        ]
      },
      grow: {
        n: o.profileKeys ? o.profileKeys.length : null, unit: '户', label: '经营中',
        pending: [
          { key: 'resource', n: resN, l: '资源降' },
          { key: 'crs', n: crsN, l: '报备缺口' },
          { key: 'ledgerP0', n: p0, l: '台账 P0' }
        ]
      },
      tone: tone
    };
  }

  /* ---------------- 本周该动 ---------------- */
  /* input:
   *   now, pplRows（带 key）, ledgerActions（teamActions）, resourceAlerts（cust_usage 行）,
   *   crsGaps([{key, model, why, at}]), inbound([{key, customer, source, need, at, groupName, link}]),
   *   customers([{key, lmGaap, gaapDRate}]), touch({key:[{atMs, source, title}]}),
   *   lag({ledger, crs, usage, ppl}), thresholds({staleDays, staleGaap, revenueGaap, revenueDrop, freshDays}), cap
   *   freshDays：信号年龄超过它就不进「本周关注」（默认 30 天，老事项留在阶段轴 / 台账 / 客户卡）
   * 返回 { items(≤cap), total(去重后条数), hidden }。 */
  function actionItems(input) {
    var o = input || {};
    var now = o.now || Date.now();
    var cap = o.cap == null ? 10 : o.cap;
    var th = o.thresholds || {};
    var staleDays = th.staleDays == null ? 21 : th.staleDays;
    var freshDays = th.freshDays == null ? 30 : th.freshDays;
    var staleGaap = th.staleGaap == null ? 50000 : th.staleGaap;
    var revGaap = th.revenueGaap == null ? 100000 : th.revenueGaap;
    var revDrop = th.revenueDrop == null ? -0.2 : th.revenueDrop;
    var lag = o.lag || {};
    var items = [], seen = {};

    function add(item, group) {
      if (!item || !item.key && !item.projectId) return;
      var g = group || item.reason;
      var exist = seen[g];
      if (!exist) {
        item.more = 0;
        seen[g] = item;
        items.push(item);
        return;
      }
      exist.more += 1;
      if (num(item.severity) > num(exist.severity)) {
        var more = exist.more;
        Object.keys(exist).forEach(function (k) { delete exist[k]; });
        Object.assign(exist, item, { more: more });
      }
    }
    function base(reason, key, cust, title, evidence, severity, extra) {
      var meta = REASON_META[reason];
      return Object.assign({
        id: reason + ':' + str(key || extra && extra.projectId),
        reason: reason, pri: REASON_PRIORITY.indexOf(reason) + 1,
        key: key, cust: cust || key, title: title, evidence: evidence,
        severity: severity, tone: meta.tone, kind: meta.kind, act: meta.act,
        stale: !!lag[reason === 'ledgerP0' ? 'ledger' : reason === 'crsGap' ? 'crs' : reason === 'resourceDrop' ? 'usage' : 'ppl']
      }, extra || {});
    }

    /* 1 台账 P0：teamActions 已按停滞天数排好，全部 pri=P0；同客户合并 */
    (o.ledgerActions || []).forEach(function (a) {
      if (str(a.pri) !== 'P0') return;
      var days = num(a.age);
      if (days > freshDays) return;
      add(base('ledgerP0', a.cust, a.cust, a.title,
        days + ' 天无更新 · ' + (a.owner || '未指派') + ' · ' + (a.kind || '承诺停滞'),
        days, { owner: a.owner || '', why: a.why || '' }), 'ledgerP0|' + str(a.cust));
    });

    /* 2/3 签约逾期与 30 天预警：按项目去重（不同项目是不同承诺） */
    (o.pplRows || []).forEach(function (r) {
      if (IN_FLIGHT.indexOf(r.projectStageNameCn) < 0) return;
      var d = daysUntil(r.expectedContractDate, now);
      if (d == null) return;
      var key = r.key || '';
      var title = r.projectName || r.projectId || '未命名项目';
      if (d < 0) {
        if (-d > freshDays) return;
        add(base('contractOverdue', key, r.customerName, title,
          fmtWan(r.projectPrice) + ' · 逾期 ' + (-d) + ' 天（应签 ' + str(r.expectedContractDate).slice(0, 10) + '）',
          -d, { projectId: r.projectId }), 'overdue|' + str(r.projectId || title));
      } else if (d <= 30) {
        add(base('contractNear', key, r.customerName, title,
          fmtWan(r.projectPrice) + ' · ' + d + ' 天后签约（' + str(r.expectedContractDate).slice(0, 10) + '）',
          30 - d, { projectId: r.projectId }), 'near|' + str(r.projectId || title));
      }
    });

    /* 4 资源周降：客户级合并，一格列全部触发件 */
    var resBy = {};
    (o.resourceAlerts || []).forEach(function (r) {
      var key = r.key || '';
      if (!key || !Array.isArray(r.wowAlert) || !r.wowAlert.length) return;
      var g = resBy[key] || (resBy[key] = { key: key, name: r.name || key, parts: [], worst: 0 });
      r.wowAlert.forEach(function (k) {
        var v = (r.wow || {})[k];
        if (!v) return;
        var p = num(v.p), d = num(v.d);
        g.worst = Math.max(g.worst, Math.abs(p));
        g.parts.push((RES_LABEL[k] || k) + ' ' + fmtPct(p) + '（' + (d > 0 ? '+' : '') + d + ' ' + (RES_UNIT[k] || '') + '）');
      });
    });
    Object.keys(resBy).forEach(function (key) {
      var g = resBy[key];
      add(base('resourceDrop', key, g.name, g.parts.length + ' 项周环比下降',
        g.parts.join(' · '), g.worst * 100), 'resource|' + key);
    });

    /* 5 CRS 缺口：客户 × 模型合并 */
    (o.crsGaps || []).forEach(function (g) {
      var key = g.key || '';
      var gapDays = daysSince(g.at, now);
      if (gapDays != null && gapDays > freshDays) return;
      add(base('crsGap', key, key, (g.model ? g.model + ' 未报备' : '模型诉求未报备'),
        str(g.why || '群内诉求未匹配到有效报备单') + (g.at ? ' · ' + str(g.at).slice(0, 10) : ''),
        1), 'crs|' + key + '|' + str(g.model));
    });

    /* 6 来信未立项：同客户合并，记信号条数 */
    (o.inbound || []).forEach(function (x) {
      var key = x.key || '';
      var days = daysSince(x.at, now);
      if (days != null && days > freshDays) return;
      add(base('inbound', key, x.customer || key, cut(x.need || x.title || '客户来信待立项', 34),
        (x.groupName ? x.groupName + ' · ' : '') + (days == null ? '' : days + ' 天前'),
        days == null ? 0 : days, { link: x.link || '' }), 'inbound|' + key);
    });

    /* 7 触达停滞：有触达且 >21 天，且上月 GAAP ≥ 5 万 */
    var touch = o.touch || null;
    (o.customers || []).forEach(function (c) {
      if (!touch || !c.key) return;
      var evs = touch[c.key] || [];
      if (!evs.length) return;
      var last = evs.reduce(function (m, e) { return Math.max(m, +e.atMs || 0); }, 0);
      if (!last) return;
      var days = Math.floor((now - last) / DAY);
      if (days <= staleDays || days > freshDays || num(c.lmGaap) < staleGaap) return;
      add(base('touchStale', c.key, c.key, '最近触达 ' + days + ' 天前',
        (evs[0].source || '') + ' · ' + cut(evs[0].title || '', 26) + ' · 上月 GAAP ' + fmtWan(c.lmGaap),
        days), 'touch|' + c.key);
    });

    /* 8 收入异动：上月 GAAP ≥ 10 万且日环比 ≤ -20% */
    (o.customers || []).forEach(function (c) {
      var rate = num(c.gaapDRate);
      if (num(c.lmGaap) < revGaap || rate > revDrop) return;
      add(base('revenueDrop', c.key, c.key, '日环比 ' + fmtPct(rate),
        '上月 GAAP ' + fmtWan(c.lmGaap) + ' · 当日 ' + fmtWan(c.gaapD),
        Math.abs(rate) * 100), 'revenue|' + c.key);
    });

    var byReason = {};
    items.forEach(function (it) { (byReason[it.reason] || (byReason[it.reason] = [])).push(it); });
    function sev(a, b) {
      return (a.pri - b.pri) || (num(b.severity) - num(a.severity)) || str(a.cust).localeCompare(str(b.cust), 'zh-CN');
    }
    /* 先保证每个有数据的规则至少露一条（覆盖面），再按优先级补满 */
    var out = [];
    REASON_PRIORITY.forEach(function (r) {
      var first = (byReason[r] || []).slice().sort(sev)[0];
      if (first) out.push(first);
    });
    items.slice().sort(sev).forEach(function (it) {
      if (out.length >= cap) return;
      if (out.indexOf(it) < 0) out.push(it);
    });
    out = out.slice(0, cap);
    return { items: out, total: items.length, hidden: Math.max(0, items.length - out.length) };
  }

  /* ---------------- 关注分（客户卡排序） ---------------- */
  function attentionOf(signals) {
    var s = signals || {}, score = 0, reasons = [];
    [['contractDue', '签约预警'], ['resourceDrop', '资源周降'], ['touchStale', '触达停滞'],
      ['ledgerP0', '台账 P0'], ['crsGap', '报备缺口'], ['inbound', '来信未立项'], ['revenueDrop', '收入异动']
    ].forEach(function (x) {
      if (!s[x[0]]) return;
      score += SCORE_WEIGHTS[x[0]];
      reasons.push({ k: x[0], t: x[1], w: SCORE_WEIGHTS[x[0]] });
    });
    return { score: Math.min(100, score), reasons: reasons };
  }

  /* ---------------- 深链 ---------------- */
  /* 旧值：board / card / usage / resledger；新值：portfolio / cards / ledger / resource / maas。
   * 返回 { entry, sub, legacy }；未知输入落到 portfolio（首屏行动面），不空白。 */
  function parseGrow(parts) {
    var p = (Array.isArray(parts) ? parts : [parts]).map(str);
    var raw = p[0] || '', subRaw = p[1] || '';
    var entry = LEGACY_GROW[raw] || (GROW_ENTRIES.indexOf(raw) >= 0 ? raw : '');
    if (!entry && raw.indexOf(':') >= 0) {
      var sp = raw.split(':');
      entry = LEGACY_GROW[sp[0]] || sp[0];
      if (!subRaw) subRaw = sp[1] || '';
    }
    if (!entry) return { entry: 'portfolio', sub: '', legacy: false, unknown: raw };
    var sub = '';
    if (raw === 'resledger') sub = 'wow';
    else if (raw === 'usage') sub = 'holdings';
    else if (subRaw && (GROW_SUBS[entry] || []).indexOf(subRaw) >= 0) sub = subRaw;
    if (entry === 'resource' && !sub) sub = 'holdings';
    return { entry: entry, sub: sub, legacy: GROW_ENTRIES.indexOf(raw) < 0, unknown: '' };
  }
  function legacyGrowHash(part) { return parseGrow([part]).entry; }

  return {
    FUNNEL: FUNNEL, IN_FLIGHT: IN_FLIGHT, GROWING: GROWING,
    REASON_PRIORITY: REASON_PRIORITY, REASON_META: REASON_META, SCORE_WEIGHTS: SCORE_WEIGHTS,
    GROW_ENTRIES: GROW_ENTRIES, GROW_SUBS: GROW_SUBS,
    stageMetrics: stageMetrics,
    actionItems: actionItems,
    attentionOf: attentionOf,
    parseGrow: parseGrow,
    legacyGrowHash: legacyGrowHash,
    daysUntil: daysUntil,
    fmtWan: fmtWan
  };
});
