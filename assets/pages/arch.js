/* 数据流架构（arch.html）：注册表驱动的赛博朋克拓扑。
 * 一层一个数据源注册表实体：端侧页面 → 刷新组/快照 → 取数通道 → 外部数据源。
 * 默认只显示端侧；点击页面逐层展开上游，直到外部数据源；支持搜索 / 仅异常 / 全部展开。
 * 状态来自已注入快照的时间戳与 degraded 标记；本地服务在线时叠加 /freshness 与 /stale/report。 */
(function () {
  'use strict';
  const S = window.SA || {};
  const esc = S.esc || function (x) { return String(x == null ? '' : x); };
  const safeUrl = S.safeUrl || function (x) { return String(x == null ? '' : x); };
  const M = window.OW_DATASOURCE || {
    channels: [], sources: [], groups: [], caps: [],
    freshAtMs: function () { return null; }, freshState: function () { return 'ok'; },
    freshTtl: function () { return null; }, freshHuman: function () { return ''; },
    freshAgo: function () { return '尚无记录'; }, freshLabel: function (g) { return String(g || ''); },
    freshNote: function () { return ''; }, freshIsAuto: function () { return false; }
  };
  const SOURCES = (M.sources || []).slice();
  SOURCES.forEach(function (s, i) { s.idx = i; });
  const CH = {}, CH_ORDER = [];
  (M.channels || []).forEach(function (c) { CH[c.id] = c; CH_ORDER.push(c.id); });
  const GRP = {}, GRP_ORDER = [];
  (M.groups || []).forEach(function (g) { GRP[g.id] = g; GRP_ORDER.push(g.id); });
  const TTL = M.FRESH_TTL || {};
  const PAGE = {};
  (S.PAGES || []).forEach(function (p) { PAGE[p.id] = p; });
  const LEGACY = { customers: { id: 'customers', t: '客户盘面', file: 'lifecycle.html#grow:board' } };
  const HK_NAME = {};
  (S.HEALTH_KEYS || []).forEach(function (h) { HK_NAME[h.k] = h.name || h.k; });
  const MANUAL = '__manual';

  /* ---------------- 快照变量 → 时间戳 / 状态 ---------------- */
  const GMETA = {};
  function tsOf(v) {
    if (v == null) return null;
    if (typeof v === 'number' || typeof v === 'string') return M.freshAtMs ? M.freshAtMs(v) : null;
    if (typeof v !== 'object') return null;
    const cands = [v.fetchedAt, v.generatedAt, v._fetchedAt, v.updatedAt, v.checkedAt, v.lastSuccessAt, v.at];
    for (let i = 0; i < cands.length; i++) {
      const t = M.freshAtMs ? M.freshAtMs(cands[i]) : null;
      if (t != null) return t;
    }
    return null;
  }
  const GLOBAL_NAMES = ['__SA_DATA__', '__SA_HEALTH__', '__SYS_STATUS__', '__CUST_POOL__', '__CUST_PROFILES__',
    '__CUST_FETCHED_AT__', '__CUST_OWNER__', '__PPL__', '__OKR__', '__OKR_SUGGEST__', '__PRESALES__', '__OPS__',
    '__DINGTALK__', '__DINGTALK_FETCHED_AT__', '__DINGTALK_TODOS__', '__TODO__', '__WORKLOG__', '__WORKLOG_STATUS__',
    '__WORKLOG_LIVE__', '__CUST_FILES__', '__CUST_FILES_STATUS__', '__LEADS__', '__LEADS_STATUS__', '__AI_NEWS__',
    '__AI_NEWS_STATUS__', '__RELATIONS__', '__RELATIONS_STATUS__', '__BUSINESS_SYNC_STATUS__', '__CASES__',
    '__CAMPAIGN__', '__AITABLE_DAILY__', '__CRS_REPORTS__', '__TEAM__', '__INDUSTRY__', '__QWC__', '__ONTOLOGY__',
    '__SA_WECHAT__', '__STRATEGY__', '__CUSTOMER_LEDGER__', '__CUST_USAGE__'];
  GLOBAL_NAMES.forEach(function (name) {
    const v = window[name];
    if (v === undefined) return;
    GMETA[name] = { ts: tsOf(v), status: (v && typeof v === 'object' && v.status) || '' };
  });
  (function () {
    const ss = window.__SYS_STATUS__ || {};
    let newest = null;
    Object.keys(ss).forEach(function (k) {
      const t = tsOf(ss[k] || {});
      if (t != null && (newest == null || t > newest)) newest = t;
    });
    if (newest != null) GMETA.__SYS_STATUS__ = { ts: newest, status: '' };
  })();

  function sourceTs(s) {
    let best = null;
    (s.globals || []).forEach(function (g) {
      const meta = GMETA[g];
      if (meta && meta.ts != null && (best == null || meta.ts > best)) best = meta.ts;
    });
    return best;
  }
  function snapBad(s) {
    return (s.globals || []).some(function (g) {
      const st = GMETA[g] && GMETA[g].status;
      return st === 'degraded' || st === 'error';
    });
  }
  function ageText(ms) {
    return ms == null || !isFinite(ms) ? '尚无快照' : (M.freshAgo ? M.freshAgo(ms) : '');
  }
  function stateCls(kind) {
    return kind === 'ok' ? 'ok' : (kind === 'warn' || kind === 'degraded') ? 'warn'
      : (kind === 'hard' || kind === 'none') ? 'bad' : 'none';
  }
  function srcState(s, now) {
    if ((s.ch || []).indexOf('static') >= 0) return { kind: 'static', ts: null };
    const ts = sourceTs(s);
    const hasGlobals = (s.globals || []).length > 0;
    if (ts == null) {
      if (!hasGlobals) return { kind: s.grp ? 'config' : 'manual', ts: null };
      return { kind: 'none', ts: null };
    }
    if (snapBad(s)) return { kind: 'degraded', ts: ts };
    const st = M.freshState(s.grp || MANUAL, now - ts);
    if (st === 'hard') return { kind: 'hard', ts: ts };
    if (st === 'warn') return { kind: 'warn', ts: ts };
    return { kind: 'ok', ts: ts };
  }
  function isBad(s, now) {
    return ['warn', 'degraded', 'hard', 'none'].indexOf(srcState(s, now).kind) >= 0;
  }
  function healthInfo(s) {
    const k = (s.hk || [])[0];
    if (!k || !S.healthState) return null;
    const st = S.healthState(k);
    if (!st || !st.status || st.status === 'unknown') return null;
    const bad = ['down', 'error', 'expired', 'offline'].indexOf(st.status) >= 0;
    const mut = ['unconfigured', 'disabled'].indexOf(st.status) >= 0;
    return {
      k: k, name: HK_NAME[k] || k, status: st.status, detail: st.detail || '',
      cls: bad ? 'bad' : mut ? 'none' : st.status === 'degraded' ? 'warn' : 'ok'
    };
  }

  /* ---------------- 实时层 ---------------- */
  const LIVE = { on: false, busy: false, at: null, groups: null, trying: false };
  function paintLive() {
    const el = document.getElementById('dfLive');
    if (!el) return;
    el.className = 'df-btn df-live' + (LIVE.on ? ' on' : '');
    el.textContent = LIVE.on ? (LIVE.busy ? 'SYNC · 刷新中' : (LIVE.trying ? 'LIVE · 核对中' : 'LIVE · 服务在线'))
      : (LIVE.trying ? 'LINK · 连接中' : 'SNAP · 快照模式');
    el.title = LIVE.on ? '本地服务在线：每 60 秒核对 /freshness 与 /stale/report' : '本地服务未运行：按本机快照时间戳推断';
  }
  function pollBridge() {
    if (!S.bridge) { paintLive(); return; }
    LIVE.trying = true; paintLive();
    const seen = { ok: false };
    const fresh = S.bridge.get('/freshness', 6000).then(function (j) {
      if (j && j.ok) {
        seen.ok = true;
        LIVE.busy = !!j.busy;
        LIVE.at = Date.now();
      }
    }).catch(function () { /* 快照模式继续可看 */ });
    const report = S.bridge.get('/stale/report', 6000).then(function (j) {
      if (j && j.ok && j.groups) {
        seen.ok = true;
        LIVE.groups = {};
        j.groups.forEach(function (r) { LIVE.groups[r.group] = r; });
      }
    }).catch(function () { LIVE.groups = null; });
    Promise.all([fresh, report]).then(function () {
      LIVE.trying = false;
      LIVE.on = seen.ok;
      if (!LIVE.on) LIVE.groups = null;
      paintLive();
      pushFresh();
      render(false);
    });
  }

  /* ---------------- 节点 / 图层 ---------------- */
  const COL = {
    p: { x: 24, w: 380 }, g: { x: 464, w: 300 }, c: { x: 824, w: 240 }, s: { x: 1124, w: 300 }
  };
  const WORLD_W = 1464, NH = 36, STEP = 46, TOP = 92;
  const LAYER = {
    p: { no: 'L0', code: 'ENDPOINT', name: '端侧 · 消费面' },
    g: { no: 'L1', code: 'REFRESH', name: '刷新组 / 快照' },
    c: { no: 'L2', code: 'CHANNEL', name: '取数通道' },
    s: { no: 'L3', code: 'SOURCE', name: '外部数据源' }
  };
  const NEON = { blue: '#38bdf8', purple: '#a78bfa', green: '#3ef2a4', amber: '#ffb020', b: '#ff7a1a', tbd: '#7c8ea6' };
  let worldW = WORLD_W, worldH = 700;
  let EDGES = [], ADJ = {};
  const view = { x: 0, y: 0, s: 1 };
  const state = { page: '', grp: '', ch: '', all: false, q: '', bad: false, sel: '' };

  function pageOf(id) { return PAGE[id] || LEGACY[id] || null; }
  function pageTitle(id) { const p = pageOf(id); return p ? p.t : String(id); }
  function pageFile(id) { const p = pageOf(id); return p ? p.file : ''; }
  function mean(a) { let t = 0; for (let i = 0; i < a.length; i++) t += a[i]; return t / a.length; }
  function groupRank(s) { const i = GRP_ORDER.indexOf(s.grp || MANUAL); return i < 0 ? 999 : i; }
  function countCh(id) { return SOURCES.filter(function (s) { return (s.ch || []).indexOf(id) >= 0; }).length; }
  function countPage(id) { return SOURCES.filter(function (s) { return (s.pages || []).indexOf(id) >= 0; }).length; }
  function groupState(gid, now) {
    if (gid === MANUAL) return { state: 'none', at: null, ageMs: null, auto: false, ttlMs: null };
    const live = LIVE.groups && LIVE.groups[gid];
    if (live) {
      return {
        state: live.state || 'none',
        at: live.at == null ? null : (typeof live.at === 'number' ? live.at : (M.freshAtMs ? M.freshAtMs(live.at) : null)),
        ageMs: live.ageMs == null ? null : live.ageMs,
        auto: !!live.auto, ttlMs: live.ttlMs || M.freshTtl(gid)
      };
    }
    let newest = null;
    SOURCES.forEach(function (s) {
      if ((s.grp || MANUAL) !== gid) return;
      const t = sourceTs(s);
      if (t != null && (newest == null || t > newest)) newest = t;
    });
    const ageMs = newest == null ? null : now - newest;
    const ttl = M.freshTtl(gid);
    const st = ttl ? M.freshState(gid, ageMs) : (ageMs == null ? 'none' : 'ok');
    return { state: st, at: newest, ageMs: ageMs, auto: M.freshIsAuto(gid), ttlMs: ttl };
  }
  function grpStateCls(gm) {
    if (!gm || gm.state === 'none') return 'none';
    return gm.state === 'ok' ? 'ok' : gm.state === 'warn' ? 'warn' : 'bad';
  }
  function hay(s) {
    return [s.sys, s.via, s.api, s.snap, s.note, s.cmd,
      (s.globals || []).join(' '),
      (s.pages || []).map(pageTitle).join(' '),
      (s.ch || []).map(function (id) { return CH[id] ? CH[id].name : id; }).join(' '),
      s.grp ? M.freshLabel(s.grp) : ''
    ].join(' ').toLowerCase();
  }

  function layersOn() {
    if (state.all || state.q.trim() || state.bad) return { s: 1, c: 1, g: 1, p: 1 };
    if (state.ch) return { s: 1, c: 1, g: 1, p: 1 };
    if (state.grp) return { s: 1, c: 1, g: 1, p: 1 };
    if (state.page) return { s: 0, c: 1, g: 1, p: 1 };
    return { s: 0, c: 0, g: 1, p: 1 };
  }
  function scopeSources(now) {
    const q = state.q.trim().toLowerCase();
    return SOURCES.filter(function (s) {
      if (state.page && (s.pages || []).indexOf(state.page) < 0) return false;
      if (state.grp && (s.grp || MANUAL) !== state.grp) return false;
      if (state.ch && (s.ch || []).indexOf(state.ch) < 0) return false;
      if (state.bad && !isBad(s, now)) return false;
      if (q && hay(s).indexOf(q) < 0) return false;
      return true;
    });
  }
  const TOTALS = (function () {
    const p = {}, g = {}, c = {};
    SOURCES.forEach(function (s) {
      (s.pages || []).forEach(function (x) { if (pageOf(x)) p[x] = 1; });
      g[s.grp || MANUAL] = 1;
      (s.ch || []).forEach(function (x) { if (CH[x]) c[x] = 1; });
    });
    return { p: Object.keys(p).length, g: Object.keys(g).length, c: Object.keys(c).length, s: SOURCES.length };
  })();

  function collect(now) {
    const scoped = scopeSources(now);
    const on = layersOn();
    const pSet = {}, gSet = {}, cSet = {};
    scoped.forEach(function (s) {
      (s.pages || []).forEach(function (p) { if (pageOf(p)) pSet[p] = 1; });
      gSet[s.grp || MANUAL] = 1;
      (s.ch || []).forEach(function (c) { if (CH[c]) cSet[c] = 1; });
    });
    const pages = [];
    (S.PAGES || []).forEach(function (p) { if (pSet[p.id]) pages.push(p.id); });
    Object.keys(LEGACY).forEach(function (id) { if (pSet[id] && !PAGE[id]) pages.push(id); });
    Object.keys(pSet).forEach(function (id) { if (pages.indexOf(id) < 0) pages.push(id); });
    const groups = GRP_ORDER.filter(function (g) { return gSet[g]; });
    if (gSet[MANUAL]) groups.push(MANUAL);
    const channels = CH_ORDER.filter(function (c) { return cSet[c]; });
    const sources = scoped.slice().sort(function (a, b) {
      return groupRank(a) - groupRank(b) || String(a.sys).localeCompare(String(b.sys));
    });
    return { scoped: scoped, on: on, pages: pages, groups: groups, channels: channels, sources: sources };
  }

  function resolve(ids, pos) {
    ids.slice().sort(function (a, b) { return pos[a] - pos[b]; }).forEach(function (id, i, arr) {
      if (i) pos[id] = Math.max(pos[id], pos[arr[i - 1]] + STEP);
    });
  }
  function layout(data, now) {
    const srcList = data.sources;
    /* 自上而下排：端侧定序 → 刷新组取所连端侧的均值 → 通道取组均值 → 源取通道均值。
     * 上层隐藏时不参与取均值，避免「只展开端侧」还要为 54 个源撑出三屏高度。 */
    const pgY = {};
    data.pages.forEach(function (p, i) { pgY[p] = TOP + i * STEP; });
    const grpY = {};
    data.groups.forEach(function (g) {
      const ys = [];
      data.pages.forEach(function (p) {
        if (srcList.some(function (s) { return (s.grp || MANUAL) === g && (s.pages || []).indexOf(p) >= 0; })) ys.push(pgY[p]);
      });
      grpY[g] = ys.length ? mean(ys) : TOP;
    });
    resolve(data.groups, grpY);
    const chY = {};
    data.channels.forEach(function (c) {
      const ys = [];
      data.groups.forEach(function (g) {
        if (srcList.some(function (s) { return (s.grp || MANUAL) === g && (s.ch || []).indexOf(c) >= 0; })) ys.push(grpY[g]);
      });
      chY[c] = ys.length ? mean(ys) : TOP;
    });
    resolve(data.channels, chY);
    const srcY = {};
    srcList.forEach(function (s) {
      const ys = [];
      (s.ch || []).forEach(function (c) { if (chY[c] != null) ys.push(chY[c]); });
      if (!ys.length && grpY[s.grp || MANUAL] != null) ys.push(grpY[s.grp || MANUAL]);
      srcY[s.idx] = ys.length ? mean(ys) : TOP;
    });
    const srcIds = srcList.map(function (s) { return s.idx; });
    resolve(srcIds, srcY);

    let bottom = TOP;
    if (data.on.s) Object.keys(srcY).forEach(function (k) { bottom = Math.max(bottom, srcY[k] + NH / 2); });
    if (data.on.g) Object.keys(grpY).forEach(function (k) { bottom = Math.max(bottom, grpY[k] + NH / 2); });
    if (data.on.c) Object.keys(chY).forEach(function (k) { bottom = Math.max(bottom, chY[k] + NH / 2); });
    Object.keys(pgY).forEach(function (k) { bottom = Math.max(bottom, pgY[k] + NH / 2); });
    let right = COL.p.x + COL.p.w;
    if (data.on.g) right = Math.max(right, COL.g.x + COL.g.w);
    if (data.on.c) right = Math.max(right, COL.c.x + COL.c.w);
    if (data.on.s) right = Math.max(right, COL.s.x + COL.s.w);
    worldW = Math.min(WORLD_W, right + 40);
    worldH = Math.max(520, bottom + 64);

    const nodes = [], pos = {};
    function add(l, id, y, title, metric, led, tip, drill) {
      const c = COL[l];
      const nid = l + ':' + id;
      nodes.push({ id: nid, l: l, y: y, title: title, metric: metric, led: led || 'none', tip: tip || '', drill: !!drill });
      pos[nid] = { x: c.x, y: y, w: c.w };
    }
    if (data.on.p) data.pages.forEach(function (p) {
      add('p', p, pgY[p], pageTitle(p), countPage(p) + ' 源', 'none', '端侧：' + pageTitle(p) + ' · 点击展开上游', state.page === p);
    });
    if (data.on.g) data.groups.forEach(function (g) {
      const gm = groupState(g, now);
      const label = g === MANUAL ? '页面触发' : M.freshLabel(g);
      add('g', g, grpY[g], label, ageText(gm.ageMs), grpStateCls(gm), '刷新组：' + label, state.grp === g);
    });
    if (data.on.c) data.channels.forEach(function (c) {
      const ch = CH[c];
      add('c', c, chY[c], (ch && ch.short) || c, countCh(c) + ' 源', 'none', '通道：' + ((ch && ch.name) || c), state.ch === c);
    });
    if (data.on.s) data.sources.forEach(function (s) {
      const st = srcState(s, now);
      add('s', s.idx, srcY[s.idx], s.sys, ageText(st.ts == null ? null : now - st.ts), stateCls(st.kind),
        s.sys + ' · ' + (s.via || ''), false);
    });
    return { nodes: nodes, edges: buildEdges(data), pos: pos };
  }
  function buildEdges(data) {
    const out = [], cg = {}, gp = {};
    data.sources.forEach(function (s) {
      const g = s.grp || MANUAL;
      (s.ch || []).forEach(function (c) {
        if (!CH[c]) return;
        out.push({ a: 's:' + s.idx, b: 'c:' + c, color: NEON[CH[c].cls] || '#7c8ea6', w: 1.1, op: 0.24 });
        const k = c + '|' + g;
        cg[k] = (cg[k] || 0) + 1;
      });
      (s.pages || []).forEach(function (p) {
        if (!pageOf(p)) return;
        const k = g + '|' + p;
        gp[k] = (gp[k] || 0) + 1;
      });
    });
    Object.keys(cg).forEach(function (k) {
      const p = k.split('|'), n = cg[k];
      out.push({ a: 'c:' + p[0], b: 'g:' + p[1], color: '#22d3ee', w: Math.min(1.2 + n * 0.5, 3.4), op: 0.3 });
    });
    Object.keys(gp).forEach(function (k) {
      const p = k.split('|'), n = gp[k];
      out.push({ a: 'g:' + p[0], b: 'p:' + p[1], color: '#ff2d95', w: Math.min(1 + n * 0.3, 2.4), op: 0.15 });
    });
    return out;
  }

  /* ---------------- 渲染 ---------------- */
  function renderStats(data, now) {
    const el = document.getElementById('dfStats');
    if (!el) return;
    const bad = data.scoped.filter(function (s) { return isBad(s, now); }).length;
    let newest = null;
    data.scoped.forEach(function (s) {
      const t = sourceTs(s);
      if (t != null && (newest == null || t > newest)) newest = t;
    });
    const src = data.scoped.length < TOTALS.s ? data.scoped.length + '/' + TOTALS.s : String(TOTALS.s);
    el.innerHTML =
      stat('ENDPOINT', '端侧', data.pages.length) +
      stat('REFRESH', '刷新组', (data.on.g ? data.groups.length : TOTALS.g)) +
      stat('CHANNEL', '通道', (data.on.c ? data.channels.length : TOTALS.c)) +
      stat('SOURCE', '外部源', src) +
      stat('ALERT', '异常', bad, 'bad') +
      stat('FRESH', '最新写入', newest == null ? '—' : ageText(now - newest));
  }
  function stat(kicker, name, val, cls) {
    return '<div class="df-stat' + (cls ? ' ' + cls : '') + '"><b>' + esc(val) + '</b><span>' + esc(kicker) + ' · ' + esc(name) + '</span></div>';
  }
  function crumb(k, label, on, x) {
    return '<button class="df-crumb' + (on ? ' on' : '') + (x ? ' x' : '') + '" type="button" data-crumb="' + esc(k) + '">' + esc(label) + '</button>';
  }
  function renderCrumbs() {
    const el = document.getElementById('dfCrumbs');
    if (!el) return;
    const parts = [crumb('root', '端侧', !state.page && !state.grp && !state.ch && !state.all)];
    if (state.all) { parts.push('<span class="df-sep">›</span>'); parts.push(crumb('all', '全量拓扑', true, true)); }
    if (state.page) { parts.push('<span class="df-sep">›</span>'); parts.push(crumb('page', pageTitle(state.page), true, true)); }
    if (state.grp) {
      parts.push('<span class="df-sep">›</span>');
      parts.push(crumb('grp', state.grp === MANUAL ? '页面触发' : M.freshLabel(state.grp), true, true));
    }
    if (state.ch) {
      parts.push('<span class="df-sep">›</span>');
      parts.push(crumb('ch', (CH[state.ch] && CH[state.ch].name) || state.ch, true, true));
    }
    if (!state.page && !state.grp && !state.ch && !state.all) {
      parts.push('<span class="df-crumb" style="border:0;background:none;cursor:default;color:#4f7486">点击端侧页面，逐层展开上游</span>');
    }
    el.innerHTML = parts.join('');
    const allBtn = document.getElementById('dfAll');
    if (allBtn) { allBtn.textContent = state.all ? '收起拓扑' : '全部展开'; allBtn.classList.toggle('on', state.all); }
    const badEl = document.getElementById('dfBad');
    if (badEl) badEl.checked = state.bad;
  }
  function renderColHeads(data) {
    const el = document.getElementById('dfColHeads');
    if (!el) return;
    const vis = { p: data.pages.length, g: data.groups.length, c: data.channels.length, s: data.scoped.length };
    el.innerHTML = ['p', 'g', 'c', 's'].filter(function (k) { return k === 'p' || data.on[k]; }).map(function (k) {
      const L = LAYER[k], col = COL[k];
      const total = k === 'p' ? TOTALS.p : k === 'g' ? TOTALS.g : k === 'c' ? TOTALS.c : TOTALS.s;
      const n = vis[k] < total ? vis[k] + '/' + total : total;
      return '<div class="df-ch" data-k="' + k + '" style="left:' + col.x + 'px;width:' + col.w + 'px">'
        + '<span class="df-ch-k">' + L.no + ' // ' + L.code + '</span><b>' + esc(L.name) + '</b><i>' + esc(n) + '</i></div>';
    }).join('');
  }
  function renderWorld(L) {
    const world = document.getElementById('dfWorld');
    const nodesEl = document.getElementById('dfNodes');
    const edgesEl = document.getElementById('dfEdges');
    if (world) { world.style.width = worldW + 'px'; world.style.height = worldH + 'px'; }
    if (edgesEl) { edgesEl.setAttribute('width', worldW); edgesEl.setAttribute('height', worldH); edgesEl.setAttribute('viewBox', '0 0 ' + worldW + ' ' + worldH); }
    if (nodesEl) {
      nodesEl.innerHTML = L.nodes.map(function (n) {
        const c = COL[n.l];
        return '<button class="df-node df-' + n.l + (state.sel === n.id ? ' sel' : '') + (n.drill ? ' drill' : '') + '"'
          + ' type="button" data-node="' + esc(n.id) + '" title="' + esc(n.tip) + '"'
          + ' style="left:' + c.x + 'px;top:' + Math.round(n.y - NH / 2) + 'px;width:' + c.w + 'px">'
          + '<span class="df-tag">' + (n.l === 'p' ? 'EP' : n.l === 'g' ? 'RG' : n.l === 'c' ? 'CH' : 'SRC') + '</span>'
          + '<i class="df-led ' + n.led + '"></i>'
          + '<span class="df-nt">' + esc(n.title) + '</span><span class="df-nm">' + esc(n.metric) + '</span></button>';
      }).join('');
    }
    let out = '';
    L.edges.forEach(function (e) {
      const A = L.pos[e.a], B = L.pos[e.b];
      if (!A || !B) return;
      /* 上游在右、端侧在左：边从上游节点左沿出发，落到下游节点右沿，视觉流向 → 左 */
      const x1 = A.x, y1 = A.y, x2 = B.x + B.w, y2 = B.y;
      const dx = Math.max((x1 - x2) * 0.5, 30);
      const d = 'M' + x1 + ',' + y1 + ' C' + (x1 - dx) + ',' + y1 + ' ' + (x2 + dx) + ',' + y2 + ' ' + x2 + ',' + y2;
      out += '<path class="df-edge" data-a="' + esc(e.a) + '" data-b="' + esc(e.b) + '" d="' + d + '"'
        + ' style="stroke:' + e.color + ';stroke-width:' + e.w.toFixed(1) + 'px;--ec:' + e.color + ';opacity:' + (e.op || 0.26) + '"></path>';
    });
    if (edgesEl) edgesEl.innerHTML = out;
    const voidEl = document.getElementById('dfVoid');
    if (voidEl) {
      const empty = !L.nodes.length;
      voidEl.hidden = !empty;
      if (empty) voidEl.innerHTML = '<div><b>NO SIGNAL</b>没有匹配的数据流<br>换个关键词，或点「复位」回到端侧</div>';
    }
    applyHighlight(state.sel);
  }
  function applyHighlight(id) {
    const edgesEl = document.getElementById('dfEdges');
    if (edgesEl) {
      edgesEl.querySelectorAll('.df-edge').forEach(function (p) {
        const hot = !!id && (p.dataset.a === id || p.dataset.b === id);
        p.classList.toggle('hot', hot);
        p.classList.toggle('dim', !!id && !hot);
      });
    }
    const nodesEl = document.getElementById('dfNodes');
    if (!nodesEl) return;
    nodesEl.querySelectorAll('.df-node').forEach(function (n) {
      const nid = n.dataset.node;
      const keep = !id || nid === id || (ADJ[id] && ADJ[id][nid]);
      n.classList.toggle('fade', !!id && !keep);
    });
  }

  /* ---------------- 详情面板 ---------------- */
  function rowsHtml(rows) {
    return '<dl class="df-dl">' + rows.filter(function (r) { return r[1] != null && r[1] !== ''; }).map(function (r) {
      return '<dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd>';
    }).join('') + '</dl>';
  }
  function panelHtml(now) {
    const id = state.sel;
    if (!id) return '';
    const l = id.slice(0, 1), k = id.slice(2);
    if (l === 's') {
      const s = SOURCES[Number(k)];
      if (!s) return '';
      const st = srcState(s, now), h = healthInfo(s), gm = groupState(s.grp || MANUAL, now);
      return '<div class="df-p-head"><div><div class="df-p-kicker">' + s.idx + ' // EXTERNAL SOURCE</div><b>' + esc(s.sys) + '</b></div>'
        + '<button class="df-p-x" type="button" data-df-close="1" aria-label="关闭">×</button></div>'
        + '<div class="df-p-tags">' + (s.ch || []).map(function (c) {
          const ch = CH[c];
          return '<span class="df-ptag" style="border-color:' + (NEON[ch && ch.cls] || '#7c8ea6') + '">' + esc(ch ? ch.short : c) + '</span>';
        }).join('') + '<span class="df-ptag">' + esc(ageText(st.ts == null ? null : now - st.ts)) + '</span></div>'
        + rowsHtml([
          ['刷新组', s.grp ? M.freshLabel(s.grp) + (gm.auto ? ' · 自动 ' + M.freshHuman(gm.ttlMs || M.freshTtl(s.grp)) : ' · 按需') : '页面触发 / 只写回'],
          ['凭据', s.auth], ['取数入口', s.via], ['接口', s.api], ['产物', s.snap],
          ['全域变量', (s.globals || []).join(' · ')], ['说明', s.note]
        ])
        + (h ? '<div class="df-health"><i class="df-led ' + h.cls + '"></i>' + esc(h.name) + ' · ' + esc(S.stText ? S.stText(h.status) : h.status) + (h.detail ? ' · ' + esc(h.detail) : '') + '</div>' : '')
        + '<div class="df-p-list">' + (s.pages || []).map(function (p) {
          const pg = pageOf(p);
          return pg ? '<a class="df-p-item" href="' + esc(safeUrl(pg.file)) + '">' + esc(pg.t) + '<span>OPEN →</span></a>' : '';
        }).join('') + '</div>'
        + '<div class="df-p-actions">' + (s.cmd ? '<button class="df-btn" type="button" data-df-copy="' + esc(s.cmd) + '">复制命令</button>' : '')
        + (s.grp ? '<button class="df-btn" type="button" data-df-refresh="' + esc(s.grp) + '">刷新该组</button>' : '') + '</div>';
    }
    if (l === 'g') {
      const gm = groupState(k, now);
      const all = SOURCES.filter(function (s) { return (s.grp || MANUAL) === k; });
      const list = all.filter(function (s) {
        if (state.page && (s.pages || []).indexOf(state.page) < 0) return false;
        if (state.ch && (s.ch || []).indexOf(state.ch) < 0) return false;
        return true;
      });
      const label = k === MANUAL ? '页面触发 / 不进 refresh' : M.freshLabel(k);
      const g = GRP[k] || {};
      return '<div class="df-p-head"><div><div class="df-p-kicker">REFRESH GROUP</div><b>' + esc(label) + '</b></div>'
        + '<button class="df-p-x" type="button" data-df-close="1" aria-label="关闭">×</button></div>'
        + '<div class="df-p-tags"><span class="df-ptag">' + esc(ageText(gm.ageMs)) + '</span><span class="df-ptag">' + (gm.auto ? 'AUTO' : 'MANUAL') + '</span><span class="df-ptag">' + (list.length === all.length ? list.length : list.length + '/' + all.length) + ' 源</span></div>'
        + rowsHtml([
          ['节奏', gm.auto ? '每 ' + M.freshHuman(gm.ttlMs || M.freshTtl(k)) : '按需更新'],
          ['状态', gm.state === 'ok' ? '正常' : gm.state === 'warn' ? '偏旧' : gm.state === 'none' ? '无记录' : '过期'],
          ['说明', g.d || M.freshNote(k)]
        ])
        + '<div class="df-p-list">' + list.map(function (s) {
          return '<button class="df-p-item" type="button" data-df-sel="s:' + s.idx + '">' + esc(s.sys) + '<span>SRC</span></button>';
        }).join('') + '</div>'
        + (k === MANUAL ? '' : '<div class="df-p-actions"><button class="df-btn" type="button" data-df-refresh="' + esc(k) + '">立即刷新本组</button></div>');
    }
    if (l === 'c') {
      const ch = CH[k];
      if (!ch) return '';
      const groups = GRP_ORDER.filter(function (g) {
        return SOURCES.some(function (s) { return (s.grp || MANUAL) === g && (s.ch || []).indexOf(k) >= 0; });
      });
      return '<div class="df-p-head"><div><div class="df-p-kicker">CHANNEL</div><b>' + esc(ch.name || k) + '</b></div>'
        + '<button class="df-p-x" type="button" data-df-close="1" aria-label="关闭">×</button></div>'
        + '<div class="df-p-tags"><span class="df-ptag">' + countCh(k) + ' 源</span><span class="df-ptag" style="border-color:' + (NEON[ch.cls] || '#7c8ea6') + '">' + esc(ch.short || k) + '</span></div>'
        + rowsHtml([['凭据', ch.auth], ['管理', ch.mgmt], ['说明', ch.desc]])
        + '<div class="df-p-list">' + groups.map(function (g) {
          return '<button class="df-p-item" type="button" data-df-sel="g:' + esc(g) + '">' + esc(M.freshLabel(g)) + '<span>RG</span></button>';
        }).join('') + '</div>';
    }
    if (l === 'p') {
      const pg = pageOf(k);
      if (!pg) return '';
      const list = SOURCES.filter(function (s) { return (s.pages || []).indexOf(k) >= 0; });
      const groups = GRP_ORDER.filter(function (g) {
        return list.some(function (s) { return (s.grp || MANUAL) === g; });
      });
      const bad = list.filter(function (s) { return isBad(s, now); }).length;
      return '<div class="df-p-head"><div><div class="df-p-kicker">ENDPOINT</div><b>' + esc(pg.t) + '</b></div>'
        + '<button class="df-p-x" type="button" data-df-close="1" aria-label="关闭">×</button></div>'
        + '<div class="df-p-tags"><span class="df-ptag">' + list.length + ' 源</span><span class="df-ptag">' + groups.length + ' 组</span>'
        + (bad ? '<span class="df-ptag" style="border-color:#ff3860;color:#ffb6c5">' + bad + ' 异常</span>' : '') + '</div>'
        + (pg.file ? '<div class="df-p-actions"><a class="df-link" href="' + esc(safeUrl(pg.file)) + '">打开页面 →</a></div>' : '')
        + '<div class="df-p-list">' + groups.map(function (g) {
          return '<button class="df-p-item" type="button" data-df-sel="g:' + esc(g) + '">' + esc(M.freshLabel(g)) + '<span>RG</span></button>';
        }).join('') + '</div>';
    }
    return '';
  }
  function renderPanel(now) {
    const el = document.getElementById('dfPanel');
    if (!el) return;
    const html = panelHtml(now);
    el.hidden = !html;
    el.innerHTML = html;
  }

  function renderLegend() {
    const el = document.getElementById('dfLegend');
    if (!el) return;
    el.innerHTML = '<span><i style="background:#ff2d95"></i>端侧</span>'
      + '<span><i style="background:#22d3ee"></i>刷新组</span>'
      + '<span><i style="background:#ffb020"></i>通道</span>'
      + '<span><i style="background:#a78bfa"></i>外部源</span>'
      + '<span><i class="ln"></i>数据流向 · 源 → 端</span>'
      + '<span><i style="background:#3ef2a4"></i>正常</span>'
      + '<span><i style="background:#ffb020"></i>偏旧</span>'
      + '<span><i style="background:#ff3860"></i>过期 / 降级</span>';
  }
  function renderFoot(data) {
    const el = document.getElementById('dfFoot');
    if (!el) return;
    el.textContent = 'SYS://' + TOTALS.s + ' SOURCES · ' + TOTALS.g + ' GROUPS · ' + TOTALS.c + ' CHANNELS · ' + TOTALS.p
      + ' ENDPOINTS　//　' + (LIVE.on && LIVE.at ? '本地服务核对于 ' + new Date(LIVE.at).toTimeString().slice(0, 5) : '快照模式 · 尚未连上本地服务')
      + '　//　「立即刷新」经本地服务执行，本页不直连外部平台';
  }

  function render(fit) {
    const now = Date.now();
    const data = collect(now);
    const L = layout(data, now);
    EDGES = L.edges; ADJ = {};
    L.edges.forEach(function (e) {
      (ADJ[e.a] = ADJ[e.a] || {})[e.b] = 1;
      (ADJ[e.b] = ADJ[e.b] || {})[e.a] = 1;
    });
    renderCrumbs();
    renderStats(data, now);
    renderColHeads(data);
    renderWorld(L);
    renderPanel(now);
    renderFoot(data);
    if (fit) fitView(); else applyView();
  }

  /* ---------------- 视图：平移 / 缩放 ---------------- */
  function panelOpen() {
    const p = document.getElementById('dfPanel');
    return !!p && !p.hidden;
  }
  function applyView() {
    const w = document.getElementById('dfWorld');
    if (w) w.style.transform = 'translate(' + Math.round(view.x) + 'px,' + Math.round(view.y) + 'px) scale(' + view.s.toFixed(3) + ')';
  }
  function fitView() {
    const stage = document.getElementById('dfStage');
    if (!stage) return;
    const R = stage.getBoundingClientRect();
    const inset = panelOpen() && R.width > 760 ? 356 : 0;
    const availW = Math.max(R.width - inset, 240);
    let s = Math.min((availW - 30) / worldW, 1.02);
    const hs = (R.height - 28) / worldH;
    /* 高度也尽量收进舞台；下限 0.6 保证字仍可读，超出部分交给拖拽 */
    if (hs < s) s = Math.max(hs, 0.6);
    s = Math.max(0.24, s);
    view.s = s;
    view.x = (availW - worldW * s) / 2;
    const fitH = worldH * s;
    view.y = fitH <= R.height ? (R.height - fitH) / 2 : 10;
    applyView();
  }
  function zoomBy(f, cx, cy) {
    const stage = document.getElementById('dfStage');
    if (!stage) return;
    const R = stage.getBoundingClientRect();
    const px = cx == null ? R.width / 2 : cx, py = cy == null ? R.height / 2 : cy;
    const wx = (px - view.x) / view.s, wy = (py - view.y) / view.s;
    view.s = Math.min(2.2, Math.max(0.18, view.s * f));
    view.x = px - wx * view.s;
    view.y = py - wy * view.s;
    applyView();
  }

  /* ---------------- 交互 ---------------- */
  function toast(msg, err) {
    const stage = document.getElementById('dfStage');
    if (!stage) return;
    let el = document.getElementById('dfToast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'dfToast';
      stage.appendChild(el);
    }
    el.className = 'df-toast' + (err ? ' err' : '');
    el.textContent = msg;
    clearTimeout(el._t);
    el._t = setTimeout(function () { if (el && el.parentNode) el.parentNode.removeChild(el); }, 3400);
  }
  function onNodeClick(id) {
    const l = id.slice(0, 1), k = id.slice(2);
    state.sel = state.sel === id ? '' : id;
    if (l === 'p') {
      if (state.page === k) { state.page = ''; state.grp = ''; state.ch = ''; }
      else { state.page = k; state.grp = ''; state.ch = ''; state.all = false; }
    } else if (l === 'g') {
      if (state.grp === k) { state.grp = ''; state.ch = ''; }
      else { state.grp = k; state.ch = ''; state.all = false; }
    } else if (l === 'c') {
      if (state.ch === k) { state.ch = ''; }
      else { state.ch = k; state.all = false; }
    }
    render(true);
  }
  function doRefresh(gid, btn) {
    if (!gid || gid === MANUAL || !S.bridge) return;
    if (btn) { btn.disabled = true; btn.textContent = '刷新中…'; }
    toast('正在刷新「' + M.freshLabel(gid) + '」，完成后自动重载…');
    S.bridge.post('/refresh', { group: gid }, 900000).then(function (j) {
      if (j && j.ok) {
        toast('「' + M.freshLabel(gid) + '」刷新完成，正在重载…');
        setTimeout(function () { location.reload(); }, 700);
      } else {
        if (btn) { btn.disabled = false; btn.textContent = '立即刷新本组'; }
        toast('刷新未完成：' + ((j && (j.note || j.tag)) || '本地服务未运行'), true);
      }
    }).catch(function (e) {
      if (btn) { btn.disabled = false; btn.textContent = '立即刷新本组'; }
      toast('刷新请求失败：' + String((e && e.message) || e), true);
    });
  }
  function bind() {
    const stage = document.getElementById('dfStage');
    const nodesEl = document.getElementById('dfNodes');
    if (nodesEl) {
      nodesEl.addEventListener('click', function (e) {
        const n = e.target.closest('[data-node]');
        if (n) onNodeClick(n.dataset.node);
      });
      nodesEl.addEventListener('pointerover', function (e) {
        const n = e.target.closest('[data-node]');
        if (n) applyHighlight(n.dataset.node);
      });
      nodesEl.addEventListener('pointerout', function (e) {
        if (e.target.closest && !e.target.closest('[data-node]')) return;
        applyHighlight(state.sel);
      });
    }
    const crumbs = document.getElementById('dfCrumbs');
    if (crumbs) crumbs.addEventListener('click', function (e) {
      const b = e.target.closest('[data-crumb]');
      if (!b) return;
      const k = b.dataset.crumb;
      if (k === 'root') { state.page = ''; state.grp = ''; state.ch = ''; state.all = false; state.sel = ''; }
      else if (k === 'all') state.all = false;
      else if (k === 'page') { state.page = ''; state.grp = ''; state.ch = ''; }
      else if (k === 'grp') { state.grp = ''; state.ch = ''; }
      else if (k === 'ch') state.ch = '';
      render(true);
    });
    const q = document.getElementById('dfQ');
    let qt = 0;
    if (q) q.addEventListener('input', function () {
      clearTimeout(qt);
      qt = setTimeout(function () { state.q = q.value; state.sel = ''; render(true); }, 140);
    });
    const bad = document.getElementById('dfBad');
    if (bad) bad.addEventListener('change', function () { state.bad = bad.checked; state.sel = ''; render(true); });
    const all = document.getElementById('dfAll');
    if (all) all.addEventListener('click', function () {
      state.all = !state.all;
      if (state.all) {
        state.page = ''; state.grp = ''; state.ch = ''; state.bad = false;
        const b = document.getElementById('dfBad'); if (b) b.checked = false;
      }
      state.sel = '';
      render(true);
    });
    const reset = document.getElementById('dfReset');
    if (reset) reset.addEventListener('click', function () {
      state.page = ''; state.grp = ''; state.ch = ''; state.all = false; state.q = ''; state.bad = false; state.sel = '';
      if (q) q.value = '';
      const b = document.getElementById('dfBad'); if (b) b.checked = false;
      render(true);
    });
    const live = document.getElementById('dfLive');
    if (live) live.addEventListener('click', pollBridge);
    const panel = document.getElementById('dfPanel');
    if (panel) panel.addEventListener('click', function (e) {
      if (e.target.closest('[data-df-close]')) { state.sel = ''; render(false); return; }
      const copy = e.target.closest('[data-df-copy]');
      if (copy && S.copyText) {
        S.copyText(copy.dataset.dfCopy).then(function (ok) { toast(ok ? '命令已复制' : '复制失败，请手动选择', !ok); });
        return;
      }
      const r = e.target.closest('[data-df-refresh]');
      if (r) { doRefresh(r.dataset.dfRefresh, r); return; }
      const sel = e.target.closest('[data-df-sel]');
      if (sel) { state.sel = sel.dataset.dfSel; render(true); }
    });
    const hud = document.querySelector('.df-hud');
    if (hud) hud.addEventListener('click', function (e) {
      const b = e.target.closest('[data-z]');
      if (!b) return;
      if (b.dataset.z === 'in') zoomBy(1.25);
      else if (b.dataset.z === 'out') zoomBy(0.8);
      else fitView();
    });
    if (stage) {
      let drag = null;
      stage.addEventListener('pointerdown', function (e) {
        if (e.button !== 0) return;
        if (e.target.closest('.df-node,.df-panel,.df-hud,.df-toast')) return;
        drag = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
        stage.classList.add('dragging');
        if (stage.setPointerCapture) { try { stage.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ } }
      });
      stage.addEventListener('pointermove', function (e) {
        if (!drag) return;
        view.x = drag.vx + (e.clientX - drag.x);
        view.y = drag.vy + (e.clientY - drag.y);
        applyView();
      });
      function endDrag() { drag = null; stage.classList.remove('dragging'); }
      stage.addEventListener('pointerup', endDrag);
      stage.addEventListener('pointercancel', endDrag);
      stage.addEventListener('wheel', function (e) {
        e.preventDefault();
        const R = stage.getBoundingClientRect();
        zoomBy(Math.exp(-e.deltaY * 0.0012), e.clientX - R.left, e.clientY - R.top);
      }, { passive: false });
    }
    let rz = 0;
    window.addEventListener('resize', function () {
      if (rz) cancelAnimationFrame(rz);
      rz = requestAnimationFrame(function () { rz = 0; fitView(); });
    });
  }

  /* ---------------- 右上角新鲜度 ---------------- */
  function pushFresh() {
    if (!S.setFresh) return;
    const now = Date.now(), items = [];
    Object.keys(TTL).forEach(function (gid) {
      if (!GRP[gid]) return;
      const gm = groupState(gid, now);
      items.push({
        group: gid, label: M.freshLabel(gid), fetchedMs: gm.at,
        hint: (GRP[gid].d || '') + (M.freshNote(gid) ? ' · ' + M.freshNote(gid) : '')
      });
    });
    S.setFresh(items);
  }

  function boot() {
    const nodesEl = document.getElementById('dfNodes');
    if (!SOURCES.length) {
      const v = document.getElementById('dfVoid');
      if (v) { v.hidden = false; v.innerHTML = '<div><b>NO REGISTRY</b>数据源注册表未加载<br>请确认 assets/models/datasource-model.js 已在本页引入</div>'; }
      return;
    }
    renderLegend();
    bind();
    render(true);
    paintLive();
    pollBridge();
    setInterval(function () { render(false); }, 30000);
    setInterval(pollBridge, 60000);
    if (nodesEl && window.ResizeObserver) {
      /* 面板开合会改变可用宽度：交给 fitView 的 resize 兜底即可，这里只防首帧尺寸为 0 */
      requestAnimationFrame(function () { fitView(); });
    }
  }
  if (S.boot) S.boot(boot);
  else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
