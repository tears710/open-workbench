/* Open Workbench · 客户台账研判模型（UMD · 纯函数）
 *
 * 台账来源：钉钉电子表格「客户台账」的团队台账 + 成员分表。
 * 本模型只做「事实 → 判断」的可解释推导，不调用模型服务：
 *   - normalizeItem()   统一状态 / 日期 / 停滞天数 / 主题
 *   - analyzePerson()   单人气压：健康分、负荷、节奏、成熟度、集中度、协同与 Action 建议
 *   - overview()        团队总览：KPI、员工排行、客户 × 责任人矩阵、跨人风险动作
 *   - matchGroups()     客户 → 钉钉客户群匹配（custKeys 优先，名称兜底）
 * 页面与 tools/fetch/customer_ledger_fetch.js 共用，保证快照与页面口径一致。 */
(function (root, factory) {
  const model = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = model;
  else root.OW_LEDGER_MODEL = model;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const DAY = 86400000;

  const STATUS_T = { closed: '已关闭', confirmed: '已确认', collected: '已采集', pending: '待确认' };
  const STATUS_CLS = { closed: 'tbd', confirmed: 'green', collected: 'blue', pending: 'amber' };

  /* 主题：按标题 / 最近进展 / 原话关键词打分，取最高分；同分按声明顺序 */
  const THEMES = [
    { id: 'deliver', t: '交付与迁移', kw: ['割接', '迁移', '上云', '交付', '上线', '部署', '专属云', '数据上云', '保障', '扩容实施'] },
    { id: 'poc', t: '验证与 POC', kw: ['poc', '验证', '试点', '测试', '效果', 'demo', '评测', '灰度'] },
    { id: 'qwen', t: '千问办公上量', kw: ['千问办公', '席位', '坐席', '账号', '培训', '推广', '个人工作台', '积分', '续期', 'workbuddy'] },
    { id: 'qoder', t: 'Qoder 落地', kw: ['qoder', '灵码', 'ide', '客户端', '登录', '云桌面', 'vpc', '出口', '网络异常', '卡顿'] },
    { id: 'model', t: '模型调用治理', kw: ['模型', '百炼', 'api', '限流', '报错', '调用量', 'token', 'tpm', '并发', '推理', '后训练', '微调', 'vl'] },
    { id: 'product', t: '产品需求闭环', kw: ['需求', '能力', '监控', '权限', '审计', '组织信息', '批量', '产品', '后台', 'aone'] },
    { id: 'resource', t: '资源与算力', kw: ['gpu', 'ppu', '算力', '资源', '报备', '额度', '扩容', '预付', '到货', '存储'] },
    { id: 'agent', t: 'Agent 场景', kw: ['agent', '智能体', '数字人', '数字分身', '工作台', '知识库', 'qmind', '自动化', 'mcp'] },
    { id: 'biz', t: '商务推进', kw: ['签约', '合同', '招标', '下单', '续费', '报价', '商务', '采购', '框架', '合作'] },
    { id: 'security', t: '安全合规', kw: ['安全', '合规', '泄露', '出口', '网络策略', '数据出境', '监管', '审计', '加密'] }
  ];
  const THEME_ACTION = {
    deliver: '把交付收尾拆成「问题清单 + 负责人 + 复验日期」，本周在客户群同步一次状态',
    poc: '把 POC 收敛为验收清单（指标、样本、时间点），与客户确认本周验证计划',
    qwen: '按部门盘点席位使用率，先处理闲置/休眠账号，再定下一批推广对象',
    qoder: '把客户端/登录/网络问题归并为一张故障单，明确临时绕行与正式修复时间',
    model: '按客户列出限流/报错 Top 模型与时段，给出扩容或参数修正的闭环时间',
    product: '把客户诉求转成可排期的需求条目，明确版本、影响范围与临时兜底方案',
    resource: '核对报备与到货计划，把预付/扩容节点写成客户可确认的时间表',
    agent: '选 1 个可量化场景做样板，明确数据、接口、验收人与验收标准',
    biz: '把商务节点（报价/招标/合同/续费）倒排到周，明确决策人与下一步材料',
    security: '先给客户可执行的临时管控措施，再同步产品长期方案与时间点',
    other: '明确下一次客户确认动作与时间点，并在客户群留痕'
  };
  const THEME_ORDER = THEMES.map(function (t) { return t.id; });

  function clip(s, n) {
    const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    return t.length > n ? t.slice(0, Math.max(1, n - 1)) + '…' : t;
  }
  function num(v) {
    const n = +(String(v == null ? '' : v).replace(/[^\d.-]/g, ''));
    return isFinite(n) ? n : 0;
  }
  function pct(v) { return Math.round(Math.max(0, Math.min(1, v || 0)) * 100); }
  function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }
  function uniq(list) { return list.filter(function (v, i, a) { return v && a.indexOf(v) === i; }); }

  function parseDay(v) {
    const s = String(v == null ? '' : v).trim();
    const m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
    if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3]);
    const t = Date.parse(s);
    return isFinite(t) ? t : 0;
  }
  function fmtDay(ms) {
    if (!ms) return '';
    const d = new Date(ms), p = function (n) { return String(n).padStart(2, '0'); };
    return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate());
  }
  function ageDays(since, now) {
    if (!since) return 0;
    return Math.max(0, Math.floor(((now || Date.now()) - since) / DAY));
  }

  function statusOf(raw) {
    const s = String(raw == null ? '' : raw).trim();
    /* 已归一过的 status 再次进入 normalizeItem（页面二次研判）必须幂等 */
    if (s === 'closed' || s === 'confirmed' || s === 'collected' || s === 'pending') return s;
    if (/关闭|完成|结束|归档|取消/.test(s)) return 'closed';
    if (/已确认|^确认$/.test(s)) return 'confirmed';
    if (/已采集|采集/.test(s)) return 'collected';
    return 'pending';
  }

  function themeOf(item) {
    const text = [item.title, item.lastProgress, item.quote].filter(Boolean).join(' ').toLowerCase();
    if (!text) return { id: 'other', t: '综合推进', score: 0 };
    let best = { id: 'other', t: '综合推进', score: 0 };
    THEMES.forEach(function (t) {
      let score = 0;
      t.kw.forEach(function (k) {
        const low = k.toLowerCase();
        if (text.indexOf(low) >= 0) score += low.length >= 4 ? 2 : 1;
      });
      if (score > best.score) best = { id: t.id, t: t.t, score: score };
    });
    return best;
  }

  /* 单条台账归一：状态、日期、动态停滞天数、主题、风险档 */
  function normalizeItem(raw, opts) {
    const o = opts || {}, now = o.now || Date.now();
    const it = Object.assign({}, raw || {});
    it.id = String(it.id || '').trim();
    it.customer = String(it.customer || '未标注客户').trim();
    it.owner = String(it.owner || '').trim();
    it.title = clip(it.title, 120);
    it.status = statusOf(it.status);
    it.statusRaw = STATUS_T[it.status];
    it.statusCls = STATUS_CLS[it.status];
    it.firstSeenMs = parseDay(it.firstSeen);
    it.lastProgressMs = parseDay(it.lastProgressDate);
    it.firstSeen = fmtDay(it.firstSeenMs) || String(it.firstSeen || '');
    it.lastProgressDate = fmtDay(it.lastProgressMs) || String(it.lastProgressDate || '');
    /* 停滞口径：优先「最近进展日期」，没有进展就看首次发现；与表内停滞天数取大值，
       避免源表隔天才刷新时把已经变旧的项显示成新鲜。
       源表偶有「最近进展早于首次发现」的脏日期（人工回填错年份/月份）：视为不可信，
       以较晚的首次发现日为基线，避免把 400 多天的假停滞顶到看板上。 */
    const inconsistent = !!(it.lastProgressMs && it.firstSeenMs && it.lastProgressMs < it.firstSeenMs);
    it.dateInconsistent = inconsistent;
    const baseMs = Math.max(it.lastProgressMs || 0, it.firstSeenMs || 0);
    const dynamic = ageDays(baseMs, now);
    /* 脏日期行的源表停滞天数同样是错的（按更早的假日期算出），直接丢弃 */
    const sheetDays = inconsistent ? 0 : Math.max(0, Math.round(num(it.stagnationDays)));
    it.stagnationDays = Math.max(dynamic, sheetDays);
    it.stagnationWeeks = Math.max(0, Math.floor(it.stagnationDays / 7));
    it.stagnationFrom = it.lastProgressMs && !inconsistent ? 'lastProgress' : 'firstSeen';
    it.closed = it.status === 'closed';
    it.verified = it.status === 'confirmed';
    it.committed = it.status === 'confirmed';
    it.unverified = it.status === 'pending' || it.status === 'collected';
    it.evidence = it.unverified;
    /* 停滞只对「已确认」的承诺项成立；待确认 / 已采集是事实积压，单独计 backlog，
       否则低成熟度台账会把所有人一起判成高危，风险信号反而失效 */
    it.stalled = !it.closed && it.committed && it.stagnationDays >= 7;
    it.critical = !it.closed && it.committed && it.stagnationDays >= 14;
    it.backlog = !it.closed && it.evidence && it.stagnationDays >= 14;
    it.fresh = !it.closed && it.stagnationDays <= 3;
    const th = themeOf(it);
    it.theme = th.id;
    it.themeT = th.t;
    it.risk = it.closed ? 'closed' : it.critical ? 'critical' : (it.stalled || it.backlog) ? 'risk' : it.stagnationDays >= 4 ? 'watch' : 'fresh';
    return it;
  }

  function normalizeItems(list, opts) { return (list || []).map(function (it) { return normalizeItem(it, opts); }); }

  function personStats(items, opts) {
    const o = opts || {};
    const all = items || [];
    const open = all.filter(function (it) { return !it.closed; });
    const byCust = {};
    open.forEach(function (it) {
      const c = byCust[it.customer] || (byCust[it.customer] = { name: it.customer, n: 0, stalled: 0, critical: 0, unverified: 0, items: [] });
      c.n += 1;
      c.items.push(it);
      if (it.stalled) c.stalled += 1;
      if (it.critical) c.critical += 1;
      if (it.unverified) c.unverified += 1;
    });
    const customers = Object.keys(byCust).map(function (k) { return byCust[k]; }).sort(function (a, b) { return b.n - a.n || b.stalled - a.stalled; });
    const th = {};
    open.forEach(function (it) { th[it.theme] = (th[it.theme] || 0) + 1; });
    const themes = Object.keys(th).map(function (id) {
      const meta = THEMES.filter(function (t) { return t.id === id; })[0] || { t: id };
      return { id: id, t: meta.t, n: th[id] };
    }).sort(function (a, b) { return b.n - a.n; });
    const committed = open.filter(function (it) { return it.committed; });
    const evidence = open.filter(function (it) { return it.evidence; });
    const stalled = committed.filter(function (it) { return it.stalled; });
    const critical = committed.filter(function (it) { return it.critical; });
    const backlog = evidence.filter(function (it) { return it.backlog; });
    const active7 = open.filter(function (it) { return it.stagnationDays <= 7; });
    const commitActive7 = committed.filter(function (it) { return it.stagnationDays <= 7; });
    const unverified = evidence;
    const confirmed = committed;
    const top = customers[0] || null;
    const concentration = open.length && top ? top.n / open.length : 0;
    return {
      total: all.length, open: open.length, closed: all.length - open.length,
      active7: active7.length, stalled: stalled.length, critical: critical.length,
      backlog: backlog.length, unverified: unverified.length, confirmed: confirmed.length,
      committed: committed.length, evidence: evidence.length,
      customers: customers.length, customerList: customers,
      stalledRate: committed.length ? stalled.length / committed.length : 0,
      criticalRate: committed.length ? critical.length / committed.length : 0,
      unverifiedRate: open.length ? unverified.length / open.length : 0,
      evidenceRate: open.length ? evidence.length / open.length : 0,
      backlogRate: open.length ? backlog.length / open.length : 0,
      activeRate: open.length ? active7.length / open.length : 0,
      commitActiveRate: committed.length ? commitActive7.length / committed.length : 0,
      concentration: concentration, topCustomer: top,
      themes: themes, topTheme: themes[0] || null,
      cross: uniq(open.map(function (it) { return it.crossOwners || ''; }).join(',').split(',')).filter(function (x) { return x && x !== (o.owner || ''); }),
      unassigned: open.filter(function (it) { return !it.owner; }).length
    };
  }

  /* 推进健康分：承诺项停滞 / 严重停滞 / 事实积压 / 成熟度 / 近期活跃，
   * 每项都有明确口径，页面可拆解展示，不做黑箱打分 */
  function personScore(st) {
    if (!st.open) return 70;
    let score = 100;
    score -= st.stalledRate * 35;
    score -= st.criticalRate * 20;
    score -= st.evidenceRate * 20;
    score -= st.backlogRate * 15;
    score += st.activeRate * 8;
    return clamp(Math.round(score), 0, 100);
  }
  function levelOf(score) {
    if (score >= 75) return { id: 'healthy', t: '节奏健康', cls: 'green' };
    if (score >= 55) return { id: 'watch', t: '需要关注', cls: 'amber' };
    if (score >= 35) return { id: 'risk', t: '风险预警', cls: 'red' };
    return { id: 'danger', t: '高危', cls: 'red' };
  }

  function actionOfTheme(id) { return THEME_ACTION[id] || THEME_ACTION.other; }
  function priOf(age) { return age >= 14 ? 'P0' : age >= 7 ? 'P1' : 'P2'; }

  function makeActions(person, items, st, opts) {
    const o = opts || {}, out = [], seen = {};
    function add(a) {
      if (!a || seen[a.title]) return;
      seen[a.title] = 1;
      out.push(a);
    }
    const open = items.filter(function (it) { return !it.closed; });
    /* 承诺项停滞优先，其次才是待补事实积压 */
    const risk = open.filter(function (it) { return it.stalled || it.backlog; })
      .sort(function (a, b) {
        if (a.committed !== b.committed) return a.committed ? -1 : 1;
        return b.stagnationDays - a.stagnationDays;
      });

    /* 1. 最旧的 2 条风险事项：先止血 */
    risk.slice(0, 2).forEach(function (it) {
      add({
        pri: priOf(it.stagnationDays),
        title: (it.committed ? '推进 ' : '补齐 ') + it.customer + ' · ' + clip(it.title, 26),
        why: '最近进展停在 ' + (it.lastProgressDate || it.firstSeen || '未记录') + '，已 ' + it.stagnationDays + ' 天没有新记录'
          + (it.committed ? '；该事项已确认，属于承诺停滞' : '；当前状态仍是「' + it.statusRaw + '」，先确认事实是否成立'),
        act: actionOfTheme(it.theme),
        cust: it.customer, owner: it.owner, age: it.stagnationDays, ids: [it.id]
      });
    });

    /* 1b. 台账卫生：长期无更新的历史项集中归档，否则风险信号会一直失真 */
    const ancient = open.filter(function (it) { return it.stagnationDays >= 60; });
    if (ancient.length >= 3) {
      add({
        pri: 'P1',
        title: '集中归档 / 关闭 ' + ancient.length + ' 项 ≥60 天无更新事项',
        why: '这些项已经半年没有新记录，仍以在办状态存在，会把「停滞」和「高危」放大成噪音。',
        act: '逐条判定「已完结 / 已失单 / 仍需跟进」；已完结的关闭，仍需跟进的写清下一次客户动作与时间点。',
        cust: '', owner: person, age: 0, ids: ancient.slice(0, 20).map(function (it) { return it.id; })
      });
    }

    /* 2. 台账成熟度：待确认 / 已采集过多，先补事实 */
    if (st.unverified >= 3 && st.unverifiedRate >= 0.35) {
      add({
        pri: st.unverifiedRate >= 0.6 ? 'P0' : 'P1',
        title: '复核 ' + st.unverified + ' 项待确认 / 已采集事项',
        why: '台账中 ' + pct(st.unverifiedRate) + '% 的事项尚未经过确认，采集事实容易被当成经营进展。',
        act: '逐项确认「下一步动作 / 决策人 / 时间点」；能关闭的关闭，推不动的写清卡点与需要的支持。',
        cust: '', owner: person, age: 0, ids: []
      });
    }

    /* 3. 团队台账：未指派先补人 */
    if (st.unassigned > 0 && o.isLead) {
      add({
        pri: st.unassigned >= 10 ? 'P0' : 'P1',
        title: '补齐 ' + st.unassigned + ' 项未指派事项的责任人',
        why: '团队台账仍有 ' + st.unassigned + ' 项没有责任人，跨客户协同最容易在这些项上掉球。',
        act: '按客户 / 产品线指定 owner，优先处理停滞 ≥7 天的项；无法推进的显式关闭。',
        cust: '', owner: person, age: 0, ids: []
      });
    }

    /* 4. 单客户集中：把节奏固定下来 */
    if (st.topCustomer && st.concentration >= 0.7 && st.open >= 4) {
      add({
        pri: 'P1',
        title: '为 ' + st.topCustomer.name + ' 固定周节奏',
        why: st.topCustomer.name + ' 占全部在办事项的 ' + pct(st.concentration) + '%，当前是单点推进，缺少团队级节奏。',
        act: '固定周会 + 群内同步决策项；把 ' + st.topCustomer.stalled + ' 项停滞事项拆到下一次会的议程里。',
        cust: st.topCustomer.name, owner: person, age: 0, ids: []
      });
    }

    /* 5. 跨人协同：同一客户多人跟进时先对齐边界 */
    if (st.cross.length) {
      const shared = st.customerList.filter(function (c) {
        return c.items.some(function (it) { return (it.crossOwners || '').indexOf(st.cross[0]) >= 0; });
      })[0];
      add({
        pri: 'P2',
        title: '与 ' + st.cross.slice(0, 2).join(' / ') + ' 对齐' + (shared ? ' ' + shared.name : '协同客户') + '分工',
        why: '同一客户存在多人跟进，台账里已有重复事项或责任边界不清的迹象。',
        act: '明确「谁主谈、谁交付、谁留痕」，把分工写回台账，避免重复触达客户。',
        cust: shared ? shared.name : '', owner: person, age: 0, ids: []
      });
    }

    /* 6. 主线主题：给出这个人的下一步主线动作 */
    if (st.topTheme && st.topTheme.n >= 2) {
      add({
        pri: st.critical ? 'P1' : 'P2',
        title: '把「' + st.topTheme.t + '」收敛成本周主线',
        why: st.topTheme.t + ' 占在办事项 ' + st.topTheme.n + ' 项，是最能撬动结果的一组。',
        act: actionOfTheme(st.topTheme.id),
        cust: '', owner: person, age: 0, ids: []
      });
    }

    /* 7. 兜底：没有明显风险也要给出下一步 */
    if (out.length < 2) {
      add({
        pri: 'P2',
        title: '从台账里挑 1 项本周可关闭',
        why: '当前事项都有进展，但台账仍然偏「过程记录」，需要一个可交付的关闭动作。',
        act: '选影响面最大的 1 项，约客户确认验收标准，关闭后把结论同步到客户群。',
        cust: st.topCustomer ? st.topCustomer.name : '', owner: person, age: 0, ids: []
      });
    }
    const rank = { P0: 0, P1: 1, P2: 2 };
    return out.sort(function (a, b) {
      const pa = rank[a.pri] == null ? 9 : rank[a.pri], pb = rank[b.pri] == null ? 9 : rank[b.pri];
      return pa - pb || (b.age || 0) - (a.age || 0);
    }).slice(0, 5);
  }

  function analyzePerson(person, items, opts) {
    const o = opts || {}, now = o.now || Date.now();
    const name = person && typeof person === 'object' ? person.name : String(person || '');
    const norm = normalizeItems(items || [], { now: now });
    const st = personStats(norm, { now: now, owner: name });
    const score = personScore(st);
    const level = levelOf(score);
    const load = st.open >= 30 ? '高负荷' : st.open >= 12 ? '中高负荷' : st.open ? '聚焦' : '暂无在办';
    const parts = [];
    if (!st.open) {
      parts.push('当前没有在办台账事项');
      if (st.closed) parts.push('，已关闭 ' + st.closed + ' 项');
    } else {
      parts.push(load + '：' + st.open + ' 项在办 / ' + st.customers + ' 户');
      if (st.topCustomer && st.concentration >= 0.3) parts.push('，' + st.topCustomer.name + ' 占 ' + pct(st.concentration) + '%');
      if (st.committed) {
        parts.push(st.stalled
          ? '；' + st.committed + ' 项已确认事项中 ' + st.stalled + ' 项 ≥7 天无更新' + (st.critical ? '（' + st.critical + ' 项 ≥14 天）' : '')
          : '；' + st.committed + ' 项已确认事项均有近期进展');
      }
      if (st.evidence) {
        parts.push(st.backlog
          ? '；' + st.evidence + ' 项待确认 / 已采集中有 ' + st.backlog + ' 项积压 ≥14 天'
          : '；' + st.evidence + ' 项待补事实但均在近期');
      }
      if (st.topTheme) parts.push('。主线是' + st.topTheme.t + '（' + st.topTheme.n + ' 项）');
      if (st.unassigned) parts.push('；另有 ' + st.unassigned + ' 项未指派责任人');
    }
    const headline = parts.join('') + '。';
    const rhythm = st.committed ? st.commitActiveRate : st.activeRate;
    const maturity = st.open ? st.confirmed.length / st.open : 0;
    const signals = [
      { k: '负荷', v: load.replace('负荷', ''), cls: st.open >= 30 ? 'amber' : 'green', tip: st.open + ' 项在办，覆盖 ' + st.customers + ' 户' },
      { k: '节奏', v: rhythm >= 0.5 ? '稳' : rhythm >= 0.25 ? '偏慢' : '停滞', cls: rhythm >= 0.5 ? 'green' : rhythm >= 0.25 ? 'amber' : 'red', tip: st.committed ? pct(rhythm) + '% 的已确认事项 7 天内有进展' : pct(rhythm) + '% 的在办事项 7 天内有进展' },
      { k: '成熟度', v: maturity >= 0.5 ? '较高' : maturity >= 0.25 ? '中' : '待补', cls: maturity >= 0.5 ? 'green' : maturity >= 0.25 ? 'amber' : 'red', tip: '已确认 ' + st.committed + ' 项 · 待确认/已采集 ' + st.evidence + ' 项' },
      { k: '集中度', v: st.concentration >= 0.7 ? '单客户' : '分散', cls: st.concentration >= 0.7 ? 'amber' : 'green', tip: st.topCustomer ? st.topCustomer.name + ' ' + pct(st.concentration) + '%' : '—' }
    ];
    if (st.cross.length) signals.push({ k: '协同', v: st.cross.length + ' 人', cls: 'blue', tip: '同客户协同：' + st.cross.join(' / ') });
    return {
      person: person, name: name, score: score, level: level, headline: headline,
      signals: signals, actions: makeActions(name, norm, st, { now: now, isLead: !!o.isLead }),
      stats: st, items: norm
    };
  }

  /* 客户 → 客户群：custKeys 精确命中优先，其次按名称 / 别名包含。
   * groups: [{name, custKeys, lastActiveAtMs, memberCount, id}]
   * customer: {name, aliases:[], groupKeys:[]} */
  function matchGroups(customer, groups) {
    if (!customer) return [];
    const aliases = uniq([customer.name].concat(customer.aliases || [], customer.groupKeys || []));
    const keys = uniq([customer.name].concat(customer.groupKeys || [], customer.aliases || []));
    const exact = [], byName = [];
    (groups || []).forEach(function (g) {
      const gk = g.custKeys || [];
      const hitExact = gk.some(function (k) { return keys.indexOf(k) >= 0; });
      if (hitExact) { exact.push(g); return; }
      const name = String(g.name || '');
      const hitName = aliases.some(function (a) { return a && a.length >= 2 && name.indexOf(a) >= 0; });
      if (hitName) byName.push(g);
    });
    return exact.concat(byName.filter(function (g) { return exact.indexOf(g) < 0; }));
  }

  function groupSummary(customer, groups) {
    const list = matchGroups(customer, groups);
    let last = 0;
    list.forEach(function (g) { last = Math.max(last, g.lastActiveAtMs || 0); });
    return { count: list.length, lastMs: last, groups: list };
  }

  function overview(ledger, opts) {
    const o = opts || {}, now = o.now || Date.now();
    const raw = (ledger && ledger.items) || [];
    const items = normalizeItems(raw, { now: now });
    const people = ((ledger && ledger.people) || []).map(function (p) {
      /* 团队负责人看全队台账（分表本身也是团队台账），其余人只看自己名下 */
      const mine = p.scope === 'team' ? items : items.filter(function (it) { return it.owner === p.name; });
      return Object.assign({}, p, analyzePerson(p, mine, { now: now, isLead: !!(p.isLead || p.role === 'lead' || p.scope === 'team') }));
    });
    /* 台账里出现但 people 名单没有的 owner（如临时协同人）也要成卡，避免漏人 */
    const known = {};
    people.forEach(function (p) { known[p.name] = 1; });
    items.forEach(function (it) {
      if (!it.owner || known[it.owner]) return;
      known[it.owner] = 1;
      people.push(Object.assign({ name: it.owner, dynamic: true }, analyzePerson({ name: it.owner }, items.filter(function (x) { return x.owner === it.owner; }), { now: now })));
    });
    const open = items.filter(function (it) { return !it.closed; });
    const stalled = open.filter(function (it) { return it.stalled; });
    const critical = open.filter(function (it) { return it.critical; });
    const unassigned = open.filter(function (it) { return !it.owner; });
    const byCust = {};
    open.forEach(function (it) {
      const c = byCust[it.customer] || (byCust[it.customer] = {
        name: it.customer, total: 0, stalled: 0, critical: 0, unverified: 0, owners: [], items: [], lastProgressMs: 0
      });
      c.total += 1;
      if (it.stalled) c.stalled += 1;
      if (it.critical) c.critical += 1;
      if (it.unverified) c.unverified += 1;
      if (it.owner) c.owners.push(it.owner);
      c.lastProgressMs = Math.max(c.lastProgressMs, it.lastProgressMs || it.firstSeenMs || 0);
      c.items.push(it);
    });
    const customers = Object.keys(byCust).map(function (k) {
      const c = byCust[k];
      c.owners = uniq(c.owners);
      c.lastProgressDate = fmtDay(c.lastProgressMs);
      c.risk = c.critical ? 'critical' : c.stalled ? 'risk' : 'fresh';
      return c;
    }).sort(function (a, b) { return b.stalled - a.stalled || b.total - a.total; });
    const custRows = ((ledger && ledger.customers) || []);
    const custMeta = {};
    custRows.forEach(function (c) { custMeta[c.name] = c; });
    customers.forEach(function (c) { c.meta = custMeta[c.name] || { name: c.name }; });

    const backlog = open.filter(function (it) { return it.backlog; });
    /* 团队 Action 不走「全按最老排序」：承诺停滞最多 5 条，另留 3 条事实积压，
       否则 100+ 条待补事实永远排不到看板上。 */
    const byAge = function (a, b) { return b.stagnationDays - a.stagnationDays; };
    const teamActions = stalled.slice().sort(byAge).slice(0, 5)
      .concat(backlog.slice().sort(byAge).slice(0, 3))
      .map(function (it) {
        return {
          id: it.id, cust: it.customer, title: it.title, owner: it.owner || '未指派',
          age: it.stagnationDays, pri: priOf(it.stagnationDays), committed: it.committed,
          kind: it.committed ? '承诺停滞' : '待补事实',
          status: it.status, statusRaw: it.statusRaw,
          act: actionOfTheme(it.theme), why: '停在 ' + (it.lastProgressDate || it.firstSeen || '未记录')
        };
      });
    const noGroup = customers.filter(function (c) { return o.groups && groupSummary(c.meta, o.groups).count === 0; });
    return {
      items: items, people: people, customers: customers,
      kpis: {
        total: open.length, all: items.length, closed: items.length - open.length,
        people: people.length, customers: customers.length,
        stalled: stalled.length, critical: critical.length, backlog: backlog.length,
        active7: open.filter(function (it) { return it.stagnationDays <= 7; }).length,
        committed: open.filter(function (it) { return it.committed; }).length,
        unverified: open.filter(function (it) { return it.unverified; }).length,
        unassigned: unassigned.length,
        noGroup: noGroup.length
      },
      stalled, critical, unassigned, teamActions,
      matrix: customers.map(function (c) {
        return { name: c.name, total: c.total, stalled: c.stalled, critical: c.critical, owners: c.owners, meta: c.meta };
      })
    };
  }

  return {
    DAY: DAY, THEMES: THEMES, THEME_ORDER: THEME_ORDER,
    statusOf: statusOf, themeOf: themeOf, normalizeItem: normalizeItem, normalizeItems: normalizeItems,
    personStats: personStats, personScore: personScore, levelOf: levelOf,
    analyzePerson: analyzePerson, overview: overview, matchGroups: matchGroups, groupSummary: groupSummary,
    parseDay: parseDay, fmtDay: fmtDay, ageDays: ageDays, clip: clip, pct: pct
  };
});
