#!/usr/bin/env node
/*
 * 钉钉 AI 表格「拓新企业清单」→ data/leads.js（拓新雷达页）
 *
 * 只读拉取：线索由 lead-radar（外部信源 → LLM 抽取 → 鲲鹏关联判定）写入 AI 表格，本脚本不回写。
 * dws 自管钉钉凭据，本脚本不读也不落任何 Cookie/Token；自由文本一律过 redact()。
 * 字段按「字段名」映射（雷达按名 upsert，字段 ID 随表而变）；必需字段缺失即判定 schema 漂移、拒绝覆盖。
 * 隐私护栏：电话 / 邮箱等联系人字段不入快照，只落 hasPhone / hasEmail 布尔（够判断冷建联可行性）。
 * 安全：分页未结束、记录为空或较上次快照腰斩时拒绝覆盖（--allow-empty / --allow-shrink 可放行）。
 * 用法：node tools/sync/aitable_leads_sync.js pull [--allow-empty] [--allow-shrink]
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const CONFIG_FILE = path.join(__dirname, '..', 'aitable_leads.json');
const OUT_JSON = path.join(ROOT, 'data', 'leads.json');
const OUT_JS = path.join(ROOT, 'data', 'leads.js');
const STATUS_JS = path.join(ROOT, 'data', 'leads-status.js');
const DWS = process.env.QODERWAKE_DWS_CLI_PATH || process.env.DWS_BIN || [
  path.join(os.homedir(), '.qoderwork', 'bin', 'dws'),
  path.join(os.homedir(), '.qoder', 'bin', 'dws'),
  '/usr/local/bin/dws'
].find(fp => fs.existsSync(fp)) || 'dws';

/* 字段名 → 快照键（白名单：电话 / 邮箱走 CONTACT_FIELDS，只留布尔） */
const FIELD_MAP = {
  '企业名称': 'name', '企业全称': 'legal', '官网': 'website', '序号': 'seq',
  '省份': 'province', '城市': 'city', '赛道': 'trackRaw', '一句话': 'summary', '合作要点': 'points',
  '最新信号时间': 'signalAt', 'ECID': 'ecid', '优先级': 'priority',
  '销售关联状态': 'relState', '关联详情': 'relDetail', '建联方式建议': 'approach',
  'MaaS等级': 'maas', 'Qoder等级': 'qoder', '千问办公等级': 'qw', 'Agent席位等级': 'agent'
};
const CONTACT_FIELDS = { '电话': 'hasPhone', '邮箱': 'hasEmail' };
const REQUIRED = [
  '企业名称', '企业全称', '官网', '省份', '城市', '赛道', '一句话', '合作要点', '最新信号时间', 'ECID', '优先级',
  '销售关联状态', '关联详情', '建联方式建议', 'MaaS等级', 'Qoder等级', '千问办公等级', 'Agent席位等级'
];
const NUM_KEYS = new Set(['seq']);
const DEFAULT_PRIORITY = ['北京', '山东', '河南', '山西', '河北'];
const PLACEHOLDER_RE = /^(待补全|待补充|待CRM扫描|未知|无|—|-|N\/A)$/i;
const SECRET_RE = /(?:sk-[A-Za-z0-9_-]{16,}|(?:api[_-]?key|token|password|cookie)\s*[:=]\s*(?!\*{3})[^\s,;]+)/ig;

/* 产品线等级：高 > 中高 > 中 > 低中 > 低 > 不适用；空值不入档（页面显示 —） */
const LEVELS = ['高', '中高', '中', '低中', '低', '不适用'];
const LV = { '高': 5, '中高': 4, '中': 3, '低中': 2, '中低': 2, '低': 1, '不适用': 0, '无': 0 };
const PRODUCT_LINES = [['maas', 'MaaS'], ['qoder', 'Qoder'], ['qw', '千问办公'], ['agent', 'Agent 席位']];

/* 销售关联状态 → 可动性；relKind 由「关联详情」证据串判定，决定协同打法 */
const REL = { '可以关联': 'open', '不可以关联': 'blocked', '待核验': 'verify' };
const REL_KIND = {
  own: { t: '本团队已跟', act: '内部协同，不重复触达' },
  taken: { t: '已被销售占用', act: '联系归属销售做方案协同' },
  free: { t: '未关联', act: '可直接发起关联' },
  partner: { t: '伙伴关联', act: '评估伙伴协同路径' },
  ka: { t: '已是 KA 客户', act: '走现有归属销售与服务体系协同' },
  dup: { t: '重复线索', act: '与既有记录合并，不重复建联' },
  invalid: { t: '无独立主体', act: '不具备工商主体，建议信源侧修正' },
  unknown: { t: '未判定', act: '跑雷达关联扫描补判定' }
};
const APPROACH = {
  coop: { t: '内部协同', act: '找归属同事补位，不重复触达' },
  cold: { t: '冷建联', act: '自行触达，先补联系人' },
  verify: { t: '待核验', act: '暂不触达，先人工核实实体' },
  hold: { t: '不触达', act: '本轮不动' },
  other: { t: '其他', act: '按建联建议执行' },
  unknown: { t: '无建议', act: '跑雷达补建联建议' }
};
/* 档位：可自己动的在前，区域外与协同盘依次靠后 */
const BUCKETS = [
  { k: 'open', t: '可以关联 · 区域内', act: '发起关联并建联' },
  { k: 'openOut', t: '可以关联 · 区域外', act: '不交付 BTE，评估后再动' },
  { k: 'verify', t: '待核验', act: '人工核实实体与归属' },
  { k: 'own', t: '本团队已跟', act: '内部协同补位' },
  { k: 'taken', t: '已被销售占用', act: '联系归属销售做方案协同' },
  { k: 'other', t: '其他 / 未判定', act: '跑雷达关联扫描' }
];

const TRACKS = [
  [/具身|机器人|人形/, '具身智能/机器人'], [/音频|语音|声音/, 'AI语音/音频'], [/AI4S|制药|医药|生命科学|生物/i, 'AI4S/医药'],
  [/自动驾驶|智驾/, '自动驾驶'], [/硬件|端侧|芯片|眼镜/, 'AI硬件/端侧'], [/算力|infra/i, 'AI Infra/算力'],
  [/编程|代码|coding/i, 'AI编程'], [/agent|智能体/i, 'Agent/智能体'], [/视频|多模态|图像|3D/i, '多模态/视频生成'],
  [/大模型|基座|LLM/i, '大模型/基座'], [/行业|AI\+/i, 'AI+行业应用']
];
const CITY_PROV = {
  '杭州': '浙江', '宁波': '浙江', '绍兴': '浙江', '嘉兴': '浙江', '盐城': '江苏', '深圳': '广东', '广州': '广东', '东莞': '广东', '珠海': '广东',
  '南京': '江苏', '苏州': '江苏', '无锡': '江苏', '武汉': '湖北', '西安': '陕西', '成都': '四川', '济南': '山东', '青岛': '山东', '烟台': '山东',
  '潍坊': '山东', '郑州': '河南', '洛阳': '河南', '太原': '山西', '石家庄': '河北', '保定': '河北', '雄安': '河北', '廊坊': '河北',
  '合肥': '安徽', '厦门': '福建', '福州': '福建', '长沙': '湖南'
};
const MUNICIPALITIES = ['北京', '上海', '天津', '重庆'];
const UNKNOWN_REGIONS = ['未披露', '未知', '不详'];

function now() { return new Date().toISOString(); }
function readJson(fp, fallback) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch { return fallback; } }
function atomicWrite(fp, content) {
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const tmp = fp + '.tmp'; fs.writeFileSync(tmp, content, 'utf8'); fs.renameSync(tmp, fp);
}
function redact(value) { return String(value == null ? '' : value).replace(SECRET_RE, '[已脱敏]'); }
function text(value) {
  if (value == null) return '';
  const out = typeof value === 'string' ? value
    : Array.isArray(value) ? value.map(text).filter(Boolean).join(',')
      : typeof value === 'object' ? (value.name || value.text || value.value || '')
        : String(value);
  const s = redact(out).replace(/\s+/g, ' ').trim();
  return PLACEHOLDER_RE.test(s) ? '' : s;
}
function num(value) { const n = Number(text(value)); return text(value) !== '' && isFinite(n) ? n : null; }
function parseJsonOutput(stdout) {
  const s = String(stdout || '').trim(), start = s.indexOf('{'), end = s.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('DWS 未返回 JSON');
  return JSON.parse(s.slice(start, end + 1));
}
function runDws(args, timeoutMs) {
  const r = spawnSync(DWS, args.concat(['--format', 'json']), {
    cwd: ROOT, env: process.env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs || 300000
  });
  if (r.error) throw r.error;
  let payload, last;
  for (const s of [r.stdout, r.stderr]) { try { payload = parseJsonOutput(s); break; } catch (e) { last = e; } }
  if (!payload) throw new Error(`DWS JSON 解析失败：${last && last.message}；${String(r.stderr || '').trim().split('\n').slice(-1)[0] || ''}`);
  if (r.status !== 0 || payload.success === false || (payload.error && Object.keys(payload.error).length)) {
    throw new Error(String(payload.error && (payload.error.message || payload.error.reason) || `DWS 退出码 ${r.status}`));
  }
  return payload;
}
function loadConfig() {
  const cfg = readJson(CONFIG_FILE, null);
  if (!cfg || !cfg.baseId || !cfg.tableId) throw new Error('缺少 tools/aitable_leads.json 或 baseId/tableId 配置');
  cfg.priorityProvinces = Array.isArray(cfg.priorityProvinces) && cfg.priorityProvinces.length ? cfg.priorityProvinces : DEFAULT_PRIORITY;
  return cfg;
}

/* ---------------- 归一 ---------------- */
function levelRank(v) { const s = String(v || '').trim(); return s === '' ? null : (LV[s] != null ? LV[s] : null); }
/* 等级向量：只用于排序与「最强线」判定，不外显为分数（口径：不打分，纯等级） */
function levelVector(r) {
  return PRODUCT_LINES.map(([k]) => levelRank(r[k])).filter(v => v != null).sort((a, b) => b - a);
}
function topLevel(r) { const v = levelVector(r); return v.length ? v[0] : null; }
function strongCount(r) { return levelVector(r).filter(v => v >= LV['中高']).length; }
function bestLines(r) {
  const top = topLevel(r);
  if (top == null) return [];
  return PRODUCT_LINES.filter(([k]) => levelRank(r[k]) === top).map(([, t]) => t);
}
function parseRelState(v, detail) {
  const s = String(v || '').trim();
  if (REL[s]) return REL[s];
  /* 状态列缺失时按证据串兜底：未关联 → 可动，命中占用 → 不可动 */
  if (/未关联/.test(String(detail || ''))) return 'open';
  if (/本团队已跟|已关联本团队|已被销售占用/.test(String(detail || ''))) return 'blocked';
  return 'unknown';
}
/* 「关联详情」是雷达写入的自由文本证据串，写法多样（〔命中〕/〔命中·日期 复核〕/〔截图核验〕/〔用户确认〕/
 * 重复线索/不可关联），故按标记与前缀判定种类，归属人按「名字(类别)」多形态正则抽取，不做整段结构化假设。 */
const OWNER_CATS = /(国内直销|区域电销|Maas电销|Maas伙伴客户|伙伴客户|挖掘|直销|电销)/;
function parseOwners(t) {
  const out = [];
  const push = (n, cat, alias) => {
    n = String(n || '').trim();
    if (!/^[\u4e00-\u9fa5]{2,4}$/.test(n)) return;
    const hit = out.find(o => o.n === n);
    if (hit) {
      if (cat && hit.c.split('/').indexOf(cat) < 0) hit.c = [hit.c, cat].filter(Boolean).join('/');
      if (alias && !hit.alias) hit.alias = alias;
      return;
    }
    out.push({ n: n, c: cat || '', alias: alias || '' });
  };
  let m;
  /* 名字(花名) 类别 */
  const re3 = /([\u4e00-\u9fa5]{2,4})[（(]([\u4e00-\u9fa5A-Za-z]{1,8})[)）]\s*(国内直销|区域电销|Maas电销|Maas伙伴客户|伙伴客户|挖掘)/g;
  while ((m = re3.exec(t))) push(m[1], m[3], m[2]);
  /* 名字(类别[，花名X]) */
  const re1 = /([\u4e00-\u9fa5]{2,4})\s*[（(]([^()（）]{1,30})[)）]/g;
  while ((m = re1.exec(t))) {
    const raw = m[2];
    if (!OWNER_CATS.test(raw)) continue;
    const cat = (raw.split(/[，,]/)[0] || '').trim();
    push(m[1], OWNER_CATS.test(cat) ? cat : OWNER_CATS.exec(raw)[1], ((/花名\s*([\u4e00-\u9fa5A-Za-z]{1,8})/.exec(raw) || [])[1] || '').trim());
  }
  /* 名字-类别 */
  const re2 = /([\u4e00-\u9fa5]{2,4})\s*[-–—]\s*(国内直销|区域电销|Maas电销|Maas伙伴客户|伙伴客户|挖掘)/g;
  while ((m = re2.exec(t))) push(m[1], m[2], '');
  return out;
}
function parseEvidenceAt(t) {
  const m = /证据时点\s*(\d{4}-\d{2}-\d{2})(?:\s*(\d{2}:\d{2}))?/.exec(t);
  if (m) return [m[1], m[2] || ''].filter(Boolean).join(' ');
  const head = /(\d{4}-\d{2}-\d{2})/.exec(t.slice(0, 60));
  if (head) return head[1];
  const any = /(\d{4}-\d{2}-\d{2})/.exec(t);
  return any ? any[1] : '';
}
function parseRelDetail(detail) {
  const t = String(detail || '');
  const outOfRegion = /区域外|不交付\s*BTE/i.test(t);
  let kind = 'unknown';
  if (t.startsWith('重复线索')) kind = 'dup';
  else if (t.startsWith('不可关联')) kind = 'invalid';
  else if (/已是\s*KA/.test(t)) kind = 'ka';
  else if (/本团队已跟|已关联本团队/.test(t)) kind = 'own';
  else if (/已被销售占用/.test(t)) kind = 'taken';
  else if (/未关联/.test(t)) kind = 'free';
  else if (/伙伴/.test(t)) kind = 'partner';
  const tm = /[；;]\s*团队\s*([^；;]+)/.exec(t);
  let team = tm ? tm[1].trim() : '';
  if (tm) {  /* 「本团队已跟」常并列两条团队路径，第二条无「团队」前缀 */
    const nxt = /^\s*[；;]\s*([^；;]+)/.exec(t.slice(tm.index + tm[0].length));
    const second = nxt ? nxt[1].trim() : '';
    if (second.indexOf('/') >= 0 && !/^(另|无|CID|ECID)/.test(second)) team = [team, second].filter(Boolean).join(' / ');
  }
  return {
    outOfRegion: outOfRegion, relKind: kind, owners: parseOwners(t), ownerHidden: /归属人不可见/.test(t),
    ownerTeam: team, cid: ((/(?<![A-Za-z])CID\s*(\d+)/.exec(t) || [])[1] || '').trim(), evidenceAt: parseEvidenceAt(t)
  };
}
function parseApproach(v) {
  const t = String(v || '').trim();
  if (!t) return 'unknown';
  if (t.startsWith('内部协同')) return 'coop';
  if (t.startsWith('冷建联')) return 'cold';
  if (t.startsWith('待核验')) return 'verify';
  if (t.startsWith('不触达')) return 'hold';
  return 'other';
}
function bucketOf(r) {
  if (r.rel === 'open') return r.outOfRegion ? 'openOut' : 'open';
  if (r.rel === 'verify') return 'verify';
  if (r.relKind === 'own') return 'own';
  if (r.relKind === 'taken') return 'taken';
  return 'other';
}
function normTrack(raw) {
  const s = String(raw || '');
  if (!s) return '其他';
  const hit = TRACKS.find(t => t[0].test(s));
  return hit ? hit[1] : '其他';
}
function normProvince(province, city) {
  const p = String(province || '').replace(/(省|市|自治区|壮族|回族|维吾尔)$/, '').trim();
  if (p && UNKNOWN_REGIONS.indexOf(p) < 0) return p;
  const c = String(city || '').replace(/市$/, '').trim();
  if (MUNICIPALITIES.indexOf(c) >= 0) return c;
  const k = Object.keys(CITY_PROV).find(x => c.indexOf(x) === 0);
  return k ? CITY_PROV[k] : '';
}
function normalize(cells, nameOf, priority) {
  const o = {};
  for (const [fid, raw] of Object.entries(cells || {})) {
    const fieldName = nameOf[fid];
    const contactKey = CONTACT_FIELDS[fieldName];
    if (contactKey) { o[contactKey] = text(raw) !== ''; continue; }  /* 联系人字段只留布尔 */
    const key = FIELD_MAP[fieldName];
    if (!key) continue;
    if (NUM_KEYS.has(key)) o[key] = num(raw);
    else o[key] = text(raw);
  }
  o.relState = o.relState || '';
  o.rel = parseRelState(o.relState, o.relDetail);
  Object.assign(o, parseRelDetail(o.relDetail));
  o.approachKind = parseApproach(o.approach);
  o.track = normTrack(o.trackRaw);
  o.province = normProvince(o.province, o.city);
  o.isPriority = priority.indexOf(o.province) >= 0;
  o.outOfRegion = !!o.outOfRegion && !o.isPriority;  /* 白名单内不算区域外 */
  o.bucket = bucketOf(o);
  return o;
}
/* 排序口径：档位 → 优先级 → 最高产品线等级 → 高/中高命中线数 → 最新信号时间（不合成综合分） */
function sortLeads(rows) {
  const bi = k => BUCKETS.findIndex(b => b.k === k);
  return rows.sort((a, b) => {
    const d = bi(a.bucket) - bi(b.bucket);
    if (d) return d;
    const p = (b.priority === '高' ? 1 : 0) - (a.priority === '高' ? 1 : 0);
    if (p) return p;
    const t = (topLevel(b) == null ? -1 : topLevel(b)) - (topLevel(a) == null ? -1 : topLevel(a));
    if (t) return t;
    const s = strongCount(b) - strongCount(a);
    if (s) return s;
    return String(b.signalAt || '').localeCompare(String(a.signalAt || ''));
  });
}

function queryRemote(cfg) {
  const meta = runDws(['aitable', 'table', 'get', '--base-id', cfg.baseId, '--table-ids', cfg.tableId], 120000);
  const table = (((meta || {}).data || {}).tables || [])[0];
  if (!table || table.tableId !== cfg.tableId) throw new Error('无法读回目标数据表');
  if (cfg.tableName && table.tableName !== cfg.tableName) throw new Error(`数据表漂移：期望 ${cfg.tableName}，实到 ${table.tableName}`);
  const nameOf = {};
  (table.fields || []).forEach(f => { nameOf[f.fieldId] = f.fieldName; });
  const names = new Set(Object.values(nameOf));
  const missing = REQUIRED.filter(n => !names.has(n));
  if (missing.length) throw new Error('字段漂移：缺少 ' + missing.join('、'));
  const payload = runDws(['aitable', 'record', 'query', '--base-id', cfg.baseId, '--table-id', cfg.tableId, '--all', '--page-limit', '0'], 600000);
  const data = payload.data || {};
  /* complete 字段仅新版 dws 返回（qoderwork shim 不带）；显式不完整或残留游标才拒绝 */
  if (data.complete === false || data.hasMore === true || data.cursor || data.nextCursor) throw new Error('AI 表格分页未完整结束，拒绝覆盖快照');
  const records = Array.isArray(data.records) ? data.records : [];
  if (data.fetchedCount != null && Number(data.fetchedCount) !== records.length) throw new Error('AI 表格 fetchedCount 与记录数不一致');
  return { table, nameOf, records };
}
function writeStatus(status) {
  atomicWrite(STATUS_JS, `// Open Workbench · AI 表格拓新企业清单同步状态\nwindow.__LEADS_STATUS__ = ${JSON.stringify(status)};\n`);
}
function pull(cfg, options) {
  const { table, nameOf, records } = queryRemote(cfg);
  const previous = readJson(OUT_JSON, null);
  const prevN = (previous && previous.total) || 0;
  if (!options.allowEmpty && prevN > 0 && records.length === 0) throw new Error('AI 表格意外为空，拒绝覆盖旧快照');
  if (!options.allowShrink && prevN >= 10 && records.length < prevN * 0.5) throw new Error(`AI 表格记录数由 ${prevN} 降至 ${records.length}，拒绝覆盖旧快照`);
  const rows = sortLeads(records.map(r => Object.assign({ id: r.recordId }, normalize(r.cells, nameOf, cfg.priorityProvinces))).filter(r => r.name));
  const signalLatestAt = rows.reduce((m, r) => (r.signalAt && r.signalAt > m ? r.signalAt : m), '');
  const view = table.views && table.views.find(v => v.viewId === cfg.viewId);
  const url = `https://alidocs.dingtalk.com/i/nodes/${cfg.baseId}?entrance=data&sheetId=${cfg.tableId}` + (view ? `&viewId=${view.viewId}` : '');
  const open = rows.filter(r => r.rel === 'open').length;
  const counts = {};
  BUCKETS.forEach(b => { counts[b.k] = rows.filter(r => r.bucket === b.k).length; });
  const snapshot = {
    _fetchedAt: now(), status: 'ok', source: 'dingtalk-aitable', tableName: table.tableName, url: url,
    signalLatestAt: signalLatestAt, priorityProvinces: cfg.priorityProvinces, radarCmd: cfg.radarCmd || '',
    levels: LEVELS, productLines: PRODUCT_LINES.map(([, t]) => t), counts: counts, total: rows.length, rows: rows
  };
  atomicWrite(OUT_JSON, JSON.stringify(snapshot, null, 2) + '\n');
  atomicWrite(OUT_JS, '// Open Workbench · 拓新雷达快照（钉钉 AI 表格「拓新企业清单」只读拉取，无凭据、联系人字段只落布尔）\n'
    + `window.__LEADS__ = ${JSON.stringify(snapshot)};\n`);
  writeStatus({
    status: 'ok', checkedAt: snapshot._fetchedAt, lastSuccessAt: snapshot._fetchedAt,
    note: `拓新企业清单同步完成：${rows.length} 条线索 / 可以关联 ${open} / 本团队已跟 ${counts.own} / 已被占用 ${counts.taken}`
  });
  return { total: rows.length, open: open, own: counts.own, taken: counts.taken, verify: counts.verify, signalLatestAt: signalLatestAt };
}
function main() {
  const command = process.argv[2] || 'pull';
  const options = { allowEmpty: process.argv.includes('--allow-empty'), allowShrink: process.argv.includes('--allow-shrink') };
  try {
    if (command !== 'pull') throw new Error('用法：aitable_leads_sync.js pull [--allow-empty] [--allow-shrink]');
    const result = pull(loadConfig(), options);
    console.log(JSON.stringify({ command: command, status: 'ok', ...result }));
  } catch (e) {
    const previous = readJson(OUT_JSON, null);
    writeStatus({ status: 'degraded', checkedAt: now(), lastSuccessAt: (previous && previous._fetchedAt) || '', note: redact(e.message || e) });
    console.error(JSON.stringify({ command: command, status: 'error', error: redact(e.message || e) }));
    process.exitCode = 1;
  }
}
if (require.main === module) main();
module.exports = {
  parseRelState, parseRelDetail, parseApproach, bucketOf, normTrack, normProvince, normalize, sortLeads, text,
  levelRank, levelVector, topLevel, strongCount, bestLines, BUCKETS, REL_KIND, APPROACH, LEVELS, PRODUCT_LINES, FIELD_MAP
};
