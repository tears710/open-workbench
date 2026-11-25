'use strict';
/* 周报 Tab「PPL 核对」纯函数层：周期解析 / 客户词典 / 日报文本客户抽取与 PPL 匹配。
 * 无 I/O——数据（CRM 快照、客户池、别名、本期日报）由 scripts/lib/report/index.js 注入。
 * 口径：客户词典由 客户池 + cust_map 简称 + PPL 行 + 别名表（entity_alias）合成；
 * 文本按段拆分（换行 / " - " / "：- "），每段归属到段内最早出现的客户关键词；
 * 可能误报的名称（同一关键词指向多个客户）直接丢弃，歧义不猜。 */

const SUFFIX_RE = /网络技术有限公司|股份有限公司|集团有限公司|有限公司/g;

function compactName(s) {
  return String(s == null ? '' : s).replace(SUFFIX_RE, '').trim();
}
function parsePeriod(name) {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{4})(\d{2})(\d{2})$/.exec(String(name || '').trim());
  if (!m) return null;
  return { start: m[1] + '-' + m[2] + '-' + m[3], end: m[4] + '-' + m[5] + '-' + m[6] };
}
function withinPeriod(day, period) {
  const d = String(day || '').slice(0, 10);
  return !!d && !!period && d >= period.start && d <= period.end;
}
/* 品牌短名 ↔ 法人全名 双向包含（与 ontology.nameJoin 同口径：≥2 字防误连） */
function joinName(a, b) {
  const x = String(a || '').trim(), y = String(b || '').trim();
  if (!x || !y) return false;
  if (x === y) return true;
  return x.length >= 2 && y.length >= 2 && (y.indexOf(x) >= 0 || x.indexOf(y) >= 0);
}

/* ---------------- 客户词典 ----------------
 * src = { pool: [{name,cid,ecid}], custs: [{short,name}], ppl: [row], alias: {customers:{别名:ecid}, ignore:[]} } */
function buildLexicon(src) {
  src = src || {};
  const pool = src.pool || [], custs = src.custs || [], ppl = src.ppl || [];
  const alias = (src.alias || {}).customers || {};
  const ignore = new Set(((src.alias || {}).ignore || []).map(function (s) { return String(s || '').trim(); }));
  const byKey = new Map(), keyByEcid = new Map();

  function keyOf(r) {
    if (r.ecid) return 'ecid:' + r.ecid;
    if (r.cid) return 'cid:' + r.cid;
    const n = compactName(r.name || r.customerName);
    return n ? 'name:' + n : '';
  }
  function put(r, displayShort) {
    const key = keyOf(r);
    if (!key) return '';
    const full = String(r.name || r.customerName || '').trim();
    const c = byKey.get(key) || { key: key, ecid: String(r.ecid || ''), cid: r.cid || '', full: '', name: '', shortSet: false, kws: new Set() };
    if (full && !c.full) c.full = full;
    if (displayShort && !c.shortSet) { c.name = displayShort; c.shortSet = true; }
    else if (!c.name) c.name = compactName(full) || full;
    if (c.full) c.kws.add(c.full);
    if (c.full) c.kws.add(compactName(c.full));
    byKey.set(key, c);
    if (c.ecid) keyByEcid.set(c.ecid, key);
    return key;
  }

  const custByFull = new Map();
  for (const p of pool) {
    const key = put(p, '');
    if (key && p.name) custByFull.set(String(p.name).trim(), key);
  }
  for (const m of custs) {
    const nm = String(m.name || '').trim();
    let key = custByFull.get(nm);
    if (!key) { /* 池里没有精确名：按 compact 互含兜底 */
      for (const [full, k] of custByFull) if (joinName(compactName(full), compactName(nm))) { key = k; break; }
    }
    if (!key) key = put({ name: nm || m.short }, String(m.short || '').trim());
    const c = byKey.get(key);
    if (c && m.short) {
      /* 简称是人工维护的展示名：优先于池名的 compact 自动名 */
      if (!c.shortSet) { c.name = String(m.short).trim(); c.shortSet = true; }
      c.kws.add(String(m.short).trim());
    }
  }
  for (const r of ppl) {
    const key = keyOf(r);
    if (!key) continue;
    if (!byKey.has(key)) put({ name: r.poolName || r.customerName, cid: r.cid, ecid: r.ecid }, '');
    const c = byKey.get(key);
    if (!c) continue;
    if (r.customerName) { c.kws.add(String(r.customerName).trim()); c.kws.add(compactName(r.customerName)); }
    if (r.poolName) { c.kws.add(String(r.poolName).trim()); c.kws.add(compactName(r.poolName)); }
    if (r.customerName && !c.full) c.full = String(r.customerName).trim();
    if (!c.name) c.name = compactName(r.poolName || r.customerName);
  }
  /* 别名表：人工确认的短名（force 覆盖自动归属；ignore 直接排除） */
  const kwToKey = new Map(); /* kw → key | null（歧义） */
  function addKw(w, key, force) {
    const k = String(w || '').trim();
    if (!k || k.length < 2 || ignore.has(k)) return;
    const cur = kwToKey.get(k);
    if (cur === undefined || force) kwToKey.set(k, key);
    else if (cur !== key) kwToKey.set(k, null);
  }
  for (const c of byKey.values()) for (const w of c.kws) addKw(w, c.key);
  for (const [aliasName, ecid] of Object.entries(alias)) {
    const key = keyByEcid.get(String(ecid));
    if (!key || !byKey.has(key)) continue;
    byKey.get(key).kws.add(String(aliasName).trim());
    addKw(aliasName, key, true);
  }
  const kws = [];
  for (const [w, k] of kwToKey) if (k) kws.push({ w: w, k: k });
  kws.sort(function (a, b) { return b.w.length - a.w.length; });
  return { byKey: byKey, kws: kws };
}

/* ---------------- 日报文本 → 客户 ----------------
 * 段拆分：换行 / " - " / "：- " 等列表分隔；每段归属段内最早出现的关键词（同位置取更长者）。 */
function segmentsOf(text) {
  return String(text || '')
    .split(/(?:^|[\s：:；]+)-\s+|(?:\r?\n)+/)
    .map(function (s) { return s.trim(); })
    .filter(Boolean);
}
function firstCustomer(seg, lex) {
  let best = null;
  for (const k of lex.kws) {
    const i = seg.indexOf(k.w);
    if (i < 0) continue;
    if (!best || i < best.i || (i === best.i && k.w.length > best.len)) best = { i: i, len: k.w.length, key: k.k };
  }
  return best ? best.key : '';
}

/* ---------------- 组装核对结果 ---------------- */
const SNIP_MAX = 220, ITEMS_MAX = 8, LIST_MAX = 40;
function projectView(r, period) {
  const created = String(r.gmtCreateTime || '').slice(0, 10);
  return {
    name: String(r.projectName || '').slice(0, 120),
    stage: String(r.projectStageNameCn || '').slice(0, 40),
    price: isFinite(Number(r.projectPrice)) ? Number(r.projectPrice) : null,
    winRate: isFinite(Number(r.winRate)) ? Number(r.winRate) : null,
    gaap: String(r.expectedGaapStartDate || '').slice(0, 10),
    created: created,
    isNew: withinPeriod(created, period)
  };
}
function rowKey(r) {
  if (r.ecid) return 'ecid:' + r.ecid;
  if (r.cid) return 'cid:' + r.cid;
  const n = compactName(r.poolName || r.customerName);
  return n ? 'name:' + n : '';
}
function rowsFor(cust, rows) {
  return rows.filter(function (r) {
    if (rowKey(r) === cust.key) return true;
    return joinName(compactName(r.poolName || r.customerName), compactName(cust.full || cust.name));
  });
}
/* reports: [{date, at, title, text}]；返回 { hits, gaps, newProjects, dates } */
function buildReview(period, reports, pplRows, lex) {
  const agg = new Map(); /* key → {cust, items:[{date,text}]} */
  for (const rep of reports) {
    for (const seg of segmentsOf(rep.text)) {
      const key = firstCustomer(seg, lex);
      if (!key) continue;
      const c = lex.byKey.get(key);
      if (!c) continue;
      const e = agg.get(key) || { cust: c, items: [] };
      if (e.items.length < ITEMS_MAX) e.items.push({ date: rep.date, text: seg.slice(0, SNIP_MAX) });
      agg.set(key, e);
    }
  }
  const hits = [], gaps = [];
  for (const e of agg.values()) {
    const projects = rowsFor(e.cust, pplRows).map(function (r) { return projectView(r, period); });
    const view = {
      name: e.cust.name || e.cust.full, full: e.cust.full || '', ecid: e.cust.ecid || '', cid: e.cust.cid || '',
      projects: projects, items: e.items
    };
    (projects.length ? hits : gaps).push(view);
  }
  const byItems = function (a, b) { return b.items.length - a.items.length; };
  hits.sort(byItems); gaps.sort(byItems);
  const newProjects = pplRows.filter(function (r) { return withinPeriod(String(r.gmtCreateTime || '').slice(0, 10), period); })
    .map(function (r) {
      const v = projectView(r, period);
      return { customer: String(r.customerName || r.poolName || '').slice(0, 80), name: v.name, stage: v.stage, price: v.price, created: v.created };
    });
  return {
    period: period,
    reports: { n: reports.length, dates: reports.map(function (r) { return r.date; }) },
    hits: hits.slice(0, LIST_MAX), gaps: gaps.slice(0, LIST_MAX),
    counts: { hits: hits.length, gaps: gaps.length, newProjects: newProjects.length },
    newProjects: newProjects.slice(0, LIST_MAX)
  };
}

module.exports = { compactName, parsePeriod, withinPeriod, joinName, buildLexicon, segmentsOf, firstCustomer, buildReview, rowKey };
