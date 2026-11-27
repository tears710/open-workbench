#!/usr/bin/env node
/*
 * Open Workbench · 「Agent&MaaS日报」钉钉 AI 表格拉取（零依赖，npm run refresh --only aitable 或直接 node 运行）
 *
 * 职责：从钉钉 AI 表格按「数据日期」取最新分区的全部数据点，归一为驾驶舱消费的结构化快照。
 *       表结构：每行一个数据点，「数据类别」10 类（核心指标 / 客户变化TOP10 / 模型变化TOP10 / Agent产品变化 /
 *       客户模型归因 / 新上量与放量 / 场景归因 / 席位与收入结构 / 双战役客户 / 结论与建议）×「板块」3 类，
 *       完整属性以 JSON 存「数据JSON」字段；金额单位万元，席位单位个。
 * 产物：data/aitable_daily.js（window.__AITABLE_DAILY__，原子写；trend 含核心指标与千问办公席位/积分，
 *       按日期在本机快照累积，默认 ≤30 条）
 * 降级：dws 不可达 / 缺配置 / schema 漂移 / 最新分区无核心指标 → 退出码非 0 且不写快照（refresh 保留旧快照标 degraded）。
 *       凭据不经过本脚本（dws 自管 OAuth）；客户数据只落本机 gitignore 快照，仓库只提交 .example（虚构数据）。
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const CONFIG_FILE = path.join(__dirname, '..', 'aitable_daily.json');
const OUT_JS = path.join(ROOT, 'data', 'aitable_daily.js');
const DWS = process.env.QODERWAKE_DWS_CLI_PATH || process.env.DWS_BIN || [
  path.join(os.homedir(), '.qoderwork', 'bin', 'dws'),
  path.join(os.homedir(), '.qoder', 'bin', 'dws'),
  '/usr/local/bin/dws'
].find(fp => fs.existsSync(fp)) || 'dws';

/* 按字段名解析（字段 ID 随表而变），必需字段缺失即 schema 漂移 */
const REQUIRED_FIELDS = ['数据类别', '板块', '序号', '数据日期', '对象名称', '数据JSON'];
const CAT = {
  KPI: '核心指标', CUST_TOP: '客户变化TOP10', MODEL_TOP: '模型变化TOP10', PRODUCT: 'Agent产品变化',
  LAUNCH: '新上量与放量', SCENE: '场景归因', CAMPAIGN: '双战役客户', CONCL: '结论与建议', SEATS: '席位与收入结构'
};
const CLIP = { attribution: 200, scene: 160, advice: 200, text: 400, mix: 120, note: 120 };

function nowStamp() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  const tz = -d.getTimezoneOffset(), sg = tz >= 0 ? '+' : '-', ah = p(Math.floor(Math.abs(tz) / 60)), am = p(Math.abs(tz) % 60);
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}${sg}${ah}${am}`;
}
function fail(code, message) {
  process.stdout.write(JSON.stringify({ ok: false, code, message }) + '\n');
  process.exit(1);
}
function readJson(fp) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch { return null; } }
function clip(v, n) {
  const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
}
function num(v) { const n = Number(v); return v != null && v !== '' && isFinite(n) ? n : null; }
function bool(v) { return v === true || v === 'true' || v === '是' ? true : v === false || v === 'false' || v === '否' ? false : null; }
function atomicWrite(fp, content) {
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const tmp = fp + '.tmp'; fs.writeFileSync(tmp, content, 'utf8'); fs.renameSync(tmp, fp);
}

function parseJsonOutput(stdout) {
  const s = String(stdout || '').trim(), start = s.indexOf('{'), end = s.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('DWS 未返回 JSON');
  return JSON.parse(s.slice(start, end + 1));
}
function runDws(args, timeoutMs) {
  const r = spawnSync(DWS, args.concat(['--format', 'json']), {
    cwd: ROOT, env: process.env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs || 120000
  });
  if (r.error) throw r.error;
  let payload, last;
  for (const s of [r.stdout, r.stderr]) { try { payload = parseJsonOutput(s); break; } catch (e) { last = e; } }
  if (!payload) throw new Error(`DWS JSON 解析失败：${last && last.message}`);
  if (r.status !== 0 || payload.success === false || (payload.error && Object.keys(payload.error).length)) {
    throw new Error(String(payload.error && (payload.error.message || payload.error.reason) || `DWS 退出码 ${r.status}`));
  }
  return payload;
}
function loadConfig() {
  const cfg = readJson(CONFIG_FILE);
  if (!cfg || !cfg.baseId || !cfg.tableId) throw new Error('缺少 tools/aitable_daily.json 或 baseId/tableId 配置');
  return {
    baseId: String(cfg.baseId), tableId: String(cfg.tableId),
    href: typeof cfg.href === 'string' ? cfg.href : '',
    trendDays: Math.min(90, Math.max(2, Number(cfg.trendDays) || 30)),
    maxDrivers: Math.min(5, Math.max(1, Number(cfg.maxDrivers) || 3))
  };
}
/* select 单元格是 {id,name}，文本可能是字符串；按字段定义把 cells 还原成「字段名 → 值」 */
function cellValue(cells, fid, type) {
  const v = cells[fid];
  if (v == null) return null;
  if (type === 'select') return typeof v === 'object' ? v.name : String(v);
  if (type === 'number') return num(typeof v === 'object' ? v.value ?? v : v);
  return typeof v === 'object' ? (v.value ?? v.text ?? v.name ?? JSON.stringify(v)) : v;
}
function resolveFields(baseId, tableId) {
  const fields = ((runDws(['aitable', 'field', 'get', '--base-id', baseId, '--table-id', tableId], 60000).data || {}).fields) || [];
  const byName = {};
  fields.forEach(f => { if (f && f.fieldName) byName[f.fieldName] = { id: f.fieldId, type: f.type }; });
  const missing = REQUIRED_FIELDS.filter(n => !byName[n]);
  if (missing.length) throw new Error('schema 漂移：缺少字段 ' + missing.join('/'));
  return byName;
}
function fetchRows(baseId, tableId, F) {
  const payload = runDws(['aitable', 'record', 'query', '--base-id', baseId, '--table-id', tableId, '--all', '--page-limit', '100'], 120000);
  const records = ((payload.data || {}).records) || [];
  return records.map(r => {
    const c = (r && r.cells) || {};
    return {
      cat: cellValue(c, F['数据类别'].id, 'select'),
      blk: cellValue(c, F['板块'].id, 'select'),
      seq: num(cellValue(c, F['序号'].id, 'number')),
      date: String(cellValue(c, F['数据日期'].id, 'text') || '').slice(0, 10),
      obj: String(cellValue(c, F['对象名称'].id, 'text') || ''),
      data: readJsonStr(cellValue(c, F['数据JSON'].id, 'text'))
    };
  }).filter(r => r.cat && r.date);
}
function readJsonStr(s) {
  if (s == null || s === '') return null;
  try { return JSON.parse(s); } catch { return null; }
}

/* ---- 各类别归一（数据JSON 内键为中文且上游会改名，每个属性列别名、取首个非空；缺键落 null，页面显示 —） ---- */
const USED_KEYS = new Set();
function get(d, keys) {
  if (!d) return null;
  for (const k of [].concat(keys)) {
    USED_KEYS.add(k);
    if (d[k] != null && d[k] !== '') return d[k];
  }
  return null;
}
const KPI_KEYS = {
  maas: 'MaaS日GAAP万元', agent: 'Agent日GAAP万元', total: '合计日GAAP万元',
  maasPct: ['MaaS环比%', 'MaaS日GAAP环比%'], agentPct: ['Agent环比%', 'Agent日GAAP环比%'], totalPct: ['合计环比%', '合计日GAAP环比%'],
  seatQoder: ['Qoder在用席位', 'Qoder在用席位数'], seatQoderCn: ['QoderCN在用席位', 'QoderCN在用席位数'],
  seatQwen: ['千问办公在用席位', '千问办公在用席位数'],
  seatTotal: ['Agent席位合计', 'Agent在用席位合计'], seatDelta: ['席位变化', 'Agent在用席位合计变化'],
  qwenPaid: ['千问办公付费权益席位', '千问办公付费权益席位数'], qwenTrial: ['千问办公免费试用席位', '千问办公免费试用席位数'],
  qwenCredits: ['千问办公消耗credits席位', '千问办公消耗credits席位数']
};
/* 非展示用的已知键：读到即视为已映射，不算漂移 */
const IGNORED_KEYS = ['数据日期', '前一日基线', '自检', 'QoderCN席位备注', 'Qoder在用席位变化', 'QoderCN在用席位变化', '千问办公在用席位变化',
  '组合依据', '占该客户当日GAAP%', '条数', '合计元', '说明', '标注', '板块',
  'MaaS前一日GAAP元', 'Agent前一日GAAP元', 'MaaS有收入客户数', 'Agent有收入客户数', '数据降级说明',
  /* 2026-10-20 上游新增：KPI 口径备注 / 新上量汇总行 / 客户层结果 / 场景模型明细（与「当日模型组合TOP8」重复） */
  '备注', '条目数', '合计GAAP元', '结果', 'TOP8模型明细'];
function pickKeys(d, map) {
  const out = {};
  Object.keys(map).forEach(k => { out[k] = num(get(d, map[k])); });
  return out;
}
function round(v, n) { const f = Math.pow(10, n); return Math.round(v * f) / f; }
/* 金额统一万元：上游「新上量与放量」「双战役客户」用元，其余用万元；万元键优先，元÷10000 */
function amount(d, keys) {
  for (const k of [].concat(keys)) {
    const v = num(get(d, k));
    if (v == null) continue;
    return /元$/.test(k) && !/万元$/.test(k) ? round(v / 10000, 4) : v;
  }
  return null;
}
function pctOf(cur, prev) { return cur != null && prev ? round((cur / prev - 1) * 100, 2) : null; }
function drivers(d, key, max) {
  const v = get(d, key);
  const list = (Array.isArray(v) ? v : []).map(m => ({
    model: clip(m && (m['模型'] || m.model), 60),
    prev: num(m && (m['前一日万元'] ?? m.prev)), cur: num(m && (m['当日万元'] ?? m.cur)), delta: num(m && (m['变化万元'] ?? m.delta))
  })).filter(x => x.model);
  return list.slice(0, max);
}
/* 变化类行的金额键上游会整组缩成「前一日万元 / 当日万元 / 变化额万元」（2026-10-29 起），
 * 旧写法是「前一日GAAP万元 …」，两种都要认 */
const GAAP_KEYS = {
  prev: ['前一日GAAP万元', '前一日GAAP元', '前一日万元'],
  cur: ['当日GAAP万元', '当日GAAP元', '当日万元'],
  delta: ['变化额GAAP万元', '变化额GAAP元', '变化额万元', '变化万元'],
  pct: ['环比%']
};
function gaap(d, which) {
  if (which === 'pct') return num(get(d, GAAP_KEYS.pct));
  return amount(d, GAAP_KEYS[which]);
}
/* 排名键缺失时用行级「序号」 */
function rankOf(r, d, i) { return num(get(d, '排名')) || r.seq || i + 1; }
function buildKpi(rows) {
  const d = (rows.find(r => r.cat === CAT.KPI) || {}).data;
  if (!d) return null;
  const kpi = pickKeys(d, KPI_KEYS);
  if (kpi.total == null && kpi.maas == null && kpi.agent == null) return null;
  const base = pickKeys(get(d, '前一日基线'), KPI_KEYS);
  if (kpi.maasPct == null) kpi.maasPct = pctOf(kpi.maas, base.maas);
  if (kpi.agentPct == null) kpi.agentPct = pctOf(kpi.agent, base.agent);
  if (kpi.totalPct == null) kpi.totalPct = pctOf(kpi.total, base.total);
  if (kpi.seatDelta == null && kpi.seatTotal != null && base.seatTotal != null) kpi.seatDelta = kpi.seatTotal - base.seatTotal;
  return kpi;
}
function buildCustTop(rows, maxDrivers) {
  const out = { agent: [], maas: [] };
  /* 双战役 / 另一侧 GAAP / Agent 占比缺键时，从同分区「双战役客户」表补齐 */
  const camp = {}, campaign = buildCampaign(rows);
  campaign.forEach(c => { camp[c.cust] = c; });
  rows.filter(r => r.cat === CAT.CUST_TOP).forEach(r => {
    const d = r.data || {}, isAgent = r.blk === 'Agent', list = isAgent ? out.agent : out.maas;
    const cust = clip(r.obj || get(d, '客户名称'), 60), c = camp[cust];
    const dual = bool(get(d, '双战役客户'));
    const other = num(get(d, isAgent ? 'MaaS侧GAAP万元' : 'Agent侧GAAP万元'));
    const agentPct = num(get(d, 'Agent占比%'));
    list.push({
      rank: rankOf(r, d, list.length),
      cust,
      product: get(d, '主要Agent产品') ? clip(get(d, '主要Agent产品'), 20) : null,
      prev: gaap(d, 'prev'), cur: gaap(d, 'cur'), delta: gaap(d, 'delta'), pct: gaap(d, 'pct'),
      dual: dual != null ? dual : campaign.length ? !!c : null,
      otherGaap: other != null ? other : c ? (isAgent ? c.maas : c.agent) : null,
      agentPct: agentPct != null ? agentPct : c ? c.agentPct : null,
      models: drivers(d, '模型归因', maxDrivers),
      attribution: clip(get(d, '归因说明'), CLIP.attribution)
    });
  });
  out.agent.sort((a, b) => a.rank - b.rank);
  out.maas.sort((a, b) => a.rank - b.rank);
  return out;
}
function buildRanked(rows, cat) {
  return rows.filter(r => r.cat === cat).map((r, i) => {
    const d = r.data || {};
    return {
      rank: rankOf(r, d, i),
      name: clip(r.obj, 60),
      prev: gaap(d, 'prev'), cur: gaap(d, 'cur'), delta: gaap(d, 'delta'), pct: gaap(d, 'pct')
    };
  }).sort((a, b) => a.rank - b.rank);
}
/* 类型取值随上游变化（新上量 / 新上量模型 / 显著放量 / 显著放量模型）；无模型名的小额汇总、客户层新增/归零等说明行不进表 */
function buildLaunches(rows) {
  return rows.filter(r => r.cat === CAT.LAUNCH).map(r => {
    const d = r.data || {};
    const kind = /放量/.test(String(get(d, '类型') || '')) ? 'surge' : 'new';
    const cur = gaap(d, 'cur');
    let prev = gaap(d, 'prev'), delta = gaap(d, 'delta');
    if (prev == null && kind === 'new') prev = 0;
    if (delta == null && cur != null && prev != null) delta = round(cur - prev, 4);
    return {
      kind,
      cust: clip(get(d, '客户名称') || r.obj.split(' / ')[0], 60),
      model: clip(get(d, '模型名称'), 60),
      prev, cur, delta,
      pct: num(get(d, '增幅%')), versionSignal: bool(get(d, '版本升级信号')) === true
    };
  }).filter(l => l.model);
}
function buildScenes(rows) {
  return rows.filter(r => r.cat === CAT.SCENE).map(r => {
    const d = r.data || {};
    return {
      cust: clip(r.obj, 60),
      mix: clip(get(d, ['当日模型组合TOP8', '当日模型组合及占比', '当日模型组合']), CLIP.mix),
      ability: get(d, '能力类型') ? clip(get(d, '能力类型'), 40) : null,
      scene: clip(get(d, '场景推测'), CLIP.scene),
      advice: clip(get(d, '跟进建议'), CLIP.advice),
      single: bool(get(d, '单场景驱动'))
    };
  });
}
function buildCampaign(rows) {
  return rows.filter(r => r.cat === CAT.CAMPAIGN).map(r => {
    const d = r.data || {};
    const maas = amount(d, ['MaaS GAAP万元', 'MaaS当日GAAP万元', 'MaaS当日GAAP元', 'MaaS万元']);
    const agent = amount(d, ['Agent GAAP万元', 'Agent当日GAAP万元', 'Agent当日GAAP元', 'Agent万元']);
    let total = amount(d, ['合计GAAP万元', '合计当日GAAP万元', '合计当日GAAP元', '合计万元']);
    if (total == null && maas != null && agent != null) total = round(maas + agent, 4);
    let agentPct = num(get(d, 'Agent占比%'));
    if (agentPct == null && agent != null && total) agentPct = round(agent / total * 100, 2);
    const verdict = get(d, '转化判断');
    return { cust: clip(r.obj, 60), maas, agent, total, agentPct, verdict: verdict ? clip(verdict, 16) : null };
  }).sort((a, b) => (b.total || 0) - (a.total || 0));
}
const PRIORITY_ORDER = { '高': 0, '中': 1, '低': 2 };
function buildConclusions(rows) {
  return rows.filter(r => r.cat === CAT.CONCL).map(r => {
    const d = r.data || {};
    const kind = get(d, ['分类', '标签']), pri = get(d, '优先级'), cust = get(d, '关联客户');
    return {
      no: num(get(d, ['序号', '结论编号'])) || r.seq,
      kind: kind ? clip(kind, 24) : null,
      priority: pri ? clip(pri, 4) : null,
      cust: cust ? clip(cust, 60) : null,
      text: clip(get(d, ['内容', '结论与建议', '结论']), CLIP.text)
    };
  }).filter(x => x.text)
    .sort((a, b) => ((PRIORITY_ORDER[a.priority] ?? 9) - (PRIORITY_ORDER[b.priority] ?? 9)) || ((a.no || 0) - (b.no || 0)));
}
/* 席位结构行的指标有两种写法：旧版「指标」嵌套（前一日/当日/变化/单位/备注），
 * 2026-10-29 起上游改成平铺（在用席位 / 前一日在用席位 / 付费权益 / 免费试用 / …备注）。 */
function seatUnit(k) {
  if (/GAAP|万元/.test(k)) return '万元';
  if (/Credits/i.test(k)) return 'Credits';
  if (/%|率|占比/.test(k)) return '%';
  if (/席位|权益|试用/.test(k)) return '个';
  return null;
}
function seatMetricsOf(data) {
  const nested = get(data, '指标');
  const out = {};
  if (nested && typeof nested === 'object' && Object.keys(nested).length) {
    Object.keys(nested).forEach(k => {
      const m = nested[k] || {};
      out[clip(k, 24)] = {
        prev: num(m['前一日']), cur: num(m['当日']), delta: num(m['变化']),
        unit: m['单位'] ? clip(m['单位'], 10) : null, note: clip(m['备注'], CLIP.note)
      };
    });
    return out;
  }
  Object.keys(data || {}).forEach(k => {
    if (/^前一日/.test(k) || /备注$/.test(k)) return;
    const cur = num(get(data, k));
    if (cur == null) return;
    const prev = num(get(data, '前一日' + k));
    out[clip(k, 24)] = {
      prev: prev, cur: cur, delta: prev == null ? null : round(cur - prev, 4),
      unit: seatUnit(k), note: clip(get(data, k + '备注'), CLIP.note)
    };
  });
  return out;
}
function buildSeats(rows) {
  const out = {};
  rows.filter(r => r.cat === CAT.SEATS).forEach(r => {
    out[r.obj] = { product: clip(get(r.data, '产品') || r.obj, 20), metrics: seatMetricsOf(r.data) };
  });
  return out;
}
/* 千问办公在「席位与收入结构」里是指标最全的一行（在用 / 付费 / 试用 / 已分配 / 消耗 credits / 积分），
 * 驾驶舱「使用与积分」块直接消费；指标名同样会漂移，按别名取首个非空 */
const QWEN_METRIC_KEYS = {
  seats: ['在用席位数', '在用席位', '当前在用席位数'],
  paid: ['付费权益席位数', '付费权益席位', '付费权益'],
  trial: ['免费试用席位数', '免费试用席位', '免费试用'],
  assigned: ['已分配席位数', '已分配席位', '已分配'],
  active: ['当日消耗credits席位数', '当日消耗Credits席位数', '消耗credits席位数', '消耗credits席位', '消耗Credits席位'],
  credits: ['当日消耗Credits', '当日消耗credits', '消耗Credits', '消耗credits'],
  gaap: ['当日GAAP', 'GAAP']
};
function qwenMetricsRow(r) {
  const product = String(get(r.data, '产品') || r.obj || '');
  if (product.indexOf('千问') < 0) return null;
  const metrics = seatMetricsOf(r.data);
  const out = {};
  Object.keys(QWEN_METRIC_KEYS).forEach(k => {
    for (const name of QWEN_METRIC_KEYS[k]) {
      const m = metrics[name];
      if (m && m.cur != null) { out[k] = m.cur; break; }
    }
  });
  return Object.keys(out).length ? out : null;
}
/* 数据JSON 里未被任何别名读到的键 = 上游改名 / 新增，回报给 refresh 以便第一时间补映射 */
function unmappedKeys(rows) {
  const out = {};
  rows.forEach(r => Object.keys(r.data || {}).forEach(k => {
    if (USED_KEYS.has(k) || IGNORED_KEYS.includes(k)) return;
    (out[r.cat] = out[r.cat] || []).includes(k) || out[r.cat].push(k);
  }));
  return out;
}
function buildTrend(rows, cap) {
  const byDate = {};
  const slot = date => (byDate[date] = byDate[date] || { date, maas: null, agent: null, total: null, seats: null });
  rows.filter(r => r.cat === CAT.KPI).forEach(r => {
    const k = pickKeys(r.data || {}, KPI_KEYS), item = slot(r.date);
    item.maas = k.maas; item.agent = k.agent; item.total = k.total; item.seats = k.seatTotal;
  });
  rows.filter(r => r.cat === CAT.SEATS).forEach(r => {
    const qwen = qwenMetricsRow(r);
    if (qwen) slot(r.date).qwen = qwen;
  });
  return Object.keys(byDate).sort().slice(-cap).map(d => byDate[d]);
}
/* 上游表格按日重建、通常只留最新分区；本机快照按日期累积，使用率与积分才有多日可比。
 * 同日期以本次拉取为准（上游可能回补 / 修正），更早的历史沿用上次快照。 */
function mergeTrend(prev, cur, cap) {
  const by = {};
  (Array.isArray(prev) ? prev : []).forEach(r => { if (r && r.date) by[r.date] = r; });
  (Array.isArray(cur) ? cur : []).forEach(r => { if (r && r.date) by[r.date] = r; });
  return Object.keys(by).sort().slice(-cap).map(d => by[d]);
}
function readSnapshotTrend(fp) {
  try {
    const s = fs.readFileSync(fp, 'utf8');
    const a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    const o = JSON.parse(s.slice(a, b + 1));
    return Array.isArray(o.trend) ? o.trend : null;
  } catch { return null; }
}

function main() {
  let cfg;
  try { cfg = loadConfig(); } catch (e) { return fail('no_config', e.message); }
  let F, rows;
  try {
    F = resolveFields(cfg.baseId, cfg.tableId);
    rows = fetchRows(cfg.baseId, cfg.tableId, F);
  } catch (e) { return fail('dws_error', (e && e.message) || String(e)); }
  if (!rows.length) return fail('empty', '表格没有可解析的记录（schema 或权限变化）');
  const dates = rows.map(r => r.date).sort();
  const date = dates[dates.length - 1];
  const partition = rows.filter(r => r.date === date);
  const kpi = buildKpi(partition);
  if (!kpi || partition.length < 5) return fail('bad_partition', `最新分区 ${date} 缺核心指标或数据点过少（${partition.length} 行），保留旧快照`);
  const custTop10 = buildCustTop(partition, cfg.maxDrivers);
  if (custTop10.agent.length + custTop10.maas.length < 3) return fail('bad_partition', `最新分区 ${date} 客户变化TOP10 过少，保留旧快照`);
  const snap = {
    fetchedAt: nowStamp(),
    status: 'ok',
    source: 'tools/fetch/aitable_daily_fetch.js · dws aitable「Agent&MaaS日报」',
    href: cfg.href,
    date,
    kpi,
    trend: mergeTrend(readSnapshotTrend(OUT_JS), buildTrend(rows, cfg.trendDays), cfg.trendDays),
    custTop10,
    modelTop10: buildRanked(partition, CAT.MODEL_TOP),
    productChanges: buildRanked(partition, CAT.PRODUCT),
    launches: buildLaunches(partition),
    scenarios: buildScenes(partition),
    campaign: buildCampaign(partition),
    conclusions: buildConclusions(partition),
    seats: buildSeats(partition)
  };
  const unmapped = unmappedKeys(partition);
  atomicWrite(OUT_JS, 'window.__AITABLE_DAILY__ = ' + JSON.stringify(snap) + ';\n');
  process.stdout.write(JSON.stringify({
    ok: true, code: 'aitable_daily_ok', date,
    rows: partition.length, partitions: new Set(dates).size, trend: snap.trend.length,
    custTop: custTop10.agent.length + '/' + custTop10.maas.length,
    launches: snap.launches.length, scenes: snap.scenarios.length,
    campaign: snap.campaign.length, conclusions: snap.conclusions.length,
    unmapped: Object.keys(unmapped).map(c => c + '：' + unmapped[c].join('/')).join('；')
  }) + '\n');
}

if (require.main === module) main();

module.exports = {
  REQUIRED_FIELDS, CAT, KPI_KEYS, pickKeys, drivers, buildKpi, buildCustTop, buildRanked,
  buildLaunches, buildScenes, buildCampaign, buildConclusions, buildSeats, buildTrend, mergeTrend,
  readSnapshotTrend, qwenMetricsRow, unmappedKeys,
  cellValue, readJsonStr, loadConfig, resolveFields, fetchRows
};
