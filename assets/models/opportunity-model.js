/* Open Workbench · 战略机会模型（UMD · 纯函数）
 *
 * 把钉群 AI 扫描出的机会归一到「战略轨道」，供三处共用：
 *   - scripts/lib/lifecycle/ops.js：跨群去重、证据校验后写 data/ops.js；
 *   - assets/pages/home.js：驾驶舱「机会」板块的筛选、排序与统计；
 *   - node --test：不依赖 DOM 的口径测试。
 *
 * 轨道定义与 data/strategy.js 的 S2 主线一一对应；seats 是「十百千」席位规模化，
 * 可与任一业务轨道叠加（一条机会可有多个 track）。 */
(function (root, factory) {
  const model = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = model;
  else root.OW_OPPORTUNITY = model;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const TRACKS = [
    { id: 'delta', label: '德尔塔 · 抢 Agent 入口', short: 'Agent 入口', color: 'purple', pillar: 'δ 德尔塔',
      desc: 'Agent / 数字员工 / Bot / 沙箱 / 容器 / 数据库；先占入口，再带资源消耗' },
    { id: 'beta', label: '贝塔 · 稳住基本盘', short: '数据上云', color: 'blue', pillar: 'β 贝塔',
      desc: '大数据 / 数据库 / OSS / 数据湖；先接数据管线再谈算力，不做低价值应用搬站' },
    { id: 'alpha', label: '阿尔法 · 做大拓新', short: '拓新与腰部', color: 'b', pillar: 'α 阿尔法',
      desc: '拓新转化质量、腰部客户（MC5–7）的 Agent 与多模态扩容' },
    { id: 'physical', label: 'Physical AI', short: 'Physical AI', color: 'green', pillar: 'Physical AI',
      desc: '具身智能、AI for Science、商业航天、气象等长期赛道' },
    { id: 'seats', label: '十百千席位', short: '席位规模化', color: 'amber', pillar: '十百千',
      desc: '10 户 × 1000 席 × 月消费 100 万；1000 户 × 100 席 × 月消费 10 万' }
  ];
  const TRACK = {};
  TRACKS.forEach(function (t) { TRACK[t.id] = t; });

  const CONF_LABEL = { high: '高置信', mid: '中置信', low: '低置信' };
  const STAGE_LABEL = { signal: '信号', explore: '待探索', solution: '方案中', commercial: '商务中' };
  const CONF_RANK = { high: 3, mid: 2, low: 1 };
  const STAGE_RANK = { commercial: 4, solution: 3, explore: 2, signal: 1 };

  function clip(s, n) {
    const v = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    return v.length > n ? v.slice(0, n) + '…' : v;
  }
  function now(v, def) { const n = Number(v); return isFinite(n) ? n : def; }
  function normText(s) { return String(s == null ? '' : s).replace(/\s+/g, '').toLowerCase(); }
  function normKey(s) { return normText(s).replace(/[，。；、！？,.;:!?''""“”‘’（）()【】[\]《》<>·\-—_/]/g, ''); }
  function uniq(a) { return a.filter(function (v, i, arr) { return arr.indexOf(v) === i; }); }
  function hash(s) {
    let h = 2166136261;
    const t = String(s || '');
    for (let i = 0; i < t.length; i += 1) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(36);
  }
  function trackIds(v) {
    const arr = Array.isArray(v) ? v : (typeof v === 'string' ? v.split(/[,，\s]+/) : []);
    return uniq(arr.map(function (x) { return String(x || '').trim().toLowerCase(); })
      .filter(function (id) { return !!TRACK[id]; })).slice(0, 3);
  }
  function maxAt(a, b) {
    const x = Date.parse(String(a || '').replace(' ', 'T'));
    const y = Date.parse(String(b || '').replace(' ', 'T'));
    if (!isFinite(x)) return b || a || '';
    if (!isFinite(y)) return a || b || '';
    return y > x ? b : a;
  }
  function dedupeGroups(list) {
    const by = {};
    (list || []).forEach(function (g) {
      if (!g || !g.name) return;
      const cur = by[g.name];
      if (!cur) { by[g.name] = { name: g.name, at: g.at || '' }; return; }
      cur.at = maxAt(cur.at, g.at);
    });
    return Object.keys(by).map(function (k) { return by[k]; });
  }

  /* 证据校验：模型给的原话必须能在原消息里找到（允许省略号分段）；找到后回填时间与发送人。
   * 找不到就标 evidenceVerified=false，页面按「AI 转述」呈现，不冒充原话。 */
  function verifyEvidence(lines, quote) {
    const q = String(quote || '').replace(/^[“"']|[”"']$/g, '').trim();
    if (!q) return { verified: false, at: '', sender: '' };
    const corpus = normText((lines || []).join('\n'));
    const probes = q.split(/…+|\.{3,}/).map(normText).filter(function (x) { return x.length >= 4; });
    const need = probes.length ? probes : [normText(q)];
    const ok = need.every(function (p) { return corpus.indexOf(p) >= 0; });
    if (!ok) return { verified: false, at: '', sender: '' };
    for (let i = 0; i < (lines || []).length; i += 1) {
      const line = String(lines[i] || '');
      if (normText(line).indexOf(need[0]) < 0) continue;
      const m = /^\[([^\]]*)\]\s*([^:：]*)[:：]\s*(.*)$/.exec(line);
      return { verified: true, at: m ? m[1] : '', sender: m ? m[2].trim() : '' };
    }
    return { verified: true, at: '', sender: '' };
  }

  function normalize(raw, ctx) {
    const o = ctx || {};
    if (!raw || typeof raw !== 'object') return null;
    const customer = clip(raw.customer || o.cust, 40);
    const title = clip(raw.title || raw.name || '', 44);
    if (!customer || !title) return null;
    const tracks = trackIds(raw.tracks || raw.track);
    if (!tracks.length) return null;
    const fit = Math.max(0, Math.min(100, Math.round(now(raw.fit, 50))));
    const confidence = CONF_LABEL[raw.confidence] ? raw.confidence : 'mid';
    const stage = STAGE_LABEL[raw.stage] ? raw.stage : 'signal';
    const groups = Array.isArray(raw.groups) ? raw.groups.map(function (g) {
      return typeof g === 'string' ? { name: clip(g, 60), at: '' } : { name: clip(g && g.name, 60), at: String((g && g.at) || '') };
    }).filter(function (g) { return g.name; }) : [];
    if (!groups.length && o.group) groups.push({ name: clip(o.group, 60), at: String(o.lastAt || '') });
    return {
      id: raw.id || hash(customer + '|' + tracks.slice().sort().join(',') + '|' + normKey(title)),
      customer: customer,
      title: title,
      tracks: tracks,
      fit: fit,
      confidence: confidence,
      stage: stage,
      need: clip(raw.need, 200),
      evidence: clip(raw.evidence, 200),
      evidenceVerified: raw.evidenceVerified === true,
      evidenceAt: String(raw.evidenceAt || ''),
      evidenceSender: clip(raw.evidenceSender, 40),
      action: clip(raw.action, 120),
      groups: dedupeGroups(groups),
      lastAt: String(raw.lastAt || o.lastAt || ''),
      source: String(raw.source || '')
    };
  }

  function compare(a, b) {
    return (b.fit - a.fit)
      || ((CONF_RANK[b.confidence] || 0) - (CONF_RANK[a.confidence] || 0))
      || ((STAGE_RANK[b.stage] || 0) - (STAGE_RANK[a.stage] || 0))
      || (String(b.lastAt).localeCompare(String(a.lastAt)))
      || String(a.title).localeCompare(String(b.title), 'zh-Hans-CN');
  }

  /* 跨群聚合：同客户 + 同轨道 + 同标题视为同一机会，合并证据与来源群；fit/置信/阶段取高。
   * 同一客户 + 同轨道 + 同一条原话证据也合并：模型常把同一段需求拆成两个标题返回，
   * 证据相同即视为同一机会，避免驾驶舱出现两张只换措辞的卡。 */
  function aggregate(groups) {
    const by = {}, byEv = {}, out = [];
    (groups || []).forEach(function (g) {
      const list = g && g.ai && Array.isArray(g.ai.opportunities) ? g.ai.opportunities : [];
      list.forEach(function (raw) {
        const it = normalize(raw, { cust: g.cust, group: g.group, lastAt: g.lastAt });
        if (!it) return;
        const trackKey = it.tracks.slice().sort().join(',');
        const key = normKey(it.customer) + '|' + trackKey + '|' + normKey(it.title);
        const evKey = it.evidence ? normKey(it.customer) + '|' + trackKey + '|ev|' + normKey(it.evidence).slice(0, 100) : '';
        const cur = by[key] || (evKey ? byEv[evKey] : null);
        if (!cur) {
          by[key] = it;
          if (evKey) byEv[evKey] = it;
          out.push(it);
          return;
        }
        by[key] = cur;
        if (evKey) byEv[evKey] = cur;
        cur.fit = Math.max(cur.fit, it.fit);
        if ((CONF_RANK[it.confidence] || 0) > (CONF_RANK[cur.confidence] || 0)) cur.confidence = it.confidence;
        if ((STAGE_RANK[it.stage] || 0) > (STAGE_RANK[cur.stage] || 0)) cur.stage = it.stage;
        if (!cur.evidenceVerified && it.evidenceVerified) {
          cur.evidence = it.evidence;
          cur.evidenceVerified = true;
          cur.evidenceAt = it.evidenceAt;
          cur.evidenceSender = it.evidenceSender;
        } else if (!cur.evidence && it.evidence) {
          cur.evidence = it.evidence;
        }
        if (!cur.need && it.need) cur.need = it.need;
        if (!cur.action && it.action) cur.action = it.action;
        cur.groups = dedupeGroups(cur.groups.concat(it.groups));
        cur.lastAt = maxAt(cur.lastAt, it.lastAt);
      });
    });
    return out.sort(compare);
  }

  function dedupeItems(list) {
    const by = {};
    return (list || []).filter(function (it) {
      if (!it) return false;
      if (by[it.id]) return false;
      by[it.id] = 1;
      return true;
    });
  }

  function trackMeta(ops) {
    const src = ops && ops.strategy && Array.isArray(ops.strategy.tracks) ? ops.strategy.tracks : [];
    return TRACKS.map(function (t) {
      const hit = src.filter(function (x) { return x && x.id === t.id; })[0];
      return Object.assign({}, t, hit ? { label: hit.label || t.label, desc: hit.desc || t.desc } : {});
    });
  }

  function view(input, opts) {
    const o = opts || {};
    const ops = input && input.ops;
    if (!ops || ops.status === 'unconfigured') return null;
    let items = Array.isArray(ops.opportunities)
      ? ops.opportunities.map(function (raw) { return normalize(raw, {}); }).filter(Boolean)
      : aggregate(ops.groups || []);
    items = dedupeItems(items).sort(compare);
    const tracks = trackMeta(ops);
    const counts = {};
    tracks.forEach(function (t) {
      counts[t.id] = items.filter(function (it) { return it.tracks.indexOf(t.id) >= 0; }).length;
    });
    const track = o.track && TRACK[o.track] ? o.track : 'all';
    const shown = track === 'all' ? items : items.filter(function (it) { return it.tracks.indexOf(track) >= 0; });
    const strategy = ops.strategy || {};
    const itemsView = shown.map(function (it) {
      return Object.assign({}, it, {
        confidenceLabel: CONF_LABEL[it.confidence],
        stageLabel: STAGE_LABEL[it.stage],
        trackLabels: it.tracks.map(function (id) { return TRACK[id]; }).filter(Boolean)
      });
    });
    return {
      total: items.length,
      shown: itemsView,
      track: track,
      counts: counts,
      tracks: tracks.map(function (t) { return Object.assign({}, t, { n: counts[t.id] || 0 }); }),
      customers: uniq(items.map(function (it) { return it.customer; })).length,
      /* 高置信 = AI 判定证据充分且方向明确；fit 分档依赖模型给分习惯，不适合当头部计数 */
      high: items.filter(function (it) { return it.confidence === 'high'; }).length,
      window: ops.window || null,
      fetchedAt: ops.fetchedAt || '',
      status: ops.status || '',
      note: ops.note || '',
      strategy: {
        updatedAt: strategy.updatedAt || '',
        headline: strategy.headline || '',
        paths: Array.isArray(strategy.paths) ? strategy.paths : []
      },
      scan: ops.stats || {}
    };
  }

  return {
    TRACKS: TRACKS, TRACK: TRACK,
    CONF_LABEL: CONF_LABEL, STAGE_LABEL: STAGE_LABEL,
    clip: clip, normKey: normKey, hash: hash, trackIds: trackIds,
    verifyEvidence: verifyEvidence, normalize: normalize, aggregate: aggregate,
    compare: compare, view: view
  };
});
