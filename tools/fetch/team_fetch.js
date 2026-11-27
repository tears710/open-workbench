#!/usr/bin/env node
/*
 * Open Workbench · 团队周报采集与判定（钉钉日志收件箱 → data/team.js + team.json）
 *
 * 数据源：dws report inbox list（「我收到的日志」——团队成员提交、本人为收件人的日报/周报；
 *         服务端单次查询窗口 ≤20 天）逐条 report entry get 拉正文。
 * 增量：正文按 reportId 缓存于 tools/inbox/team_cache.json，重跑只补新报；缓存按时间保留最近 N 条。
 * 角色：协作关系表快照（data/relations.json）按姓名/花名映射 roles（SA/BTE/TL/…）与负责域；
 *       无台账命中时按部门名兜底（*SA* / *BTE*）。
 * 判定：ai.askJson 单次调用产出 { overall, highlights[], focus[] }；素材内容 hash 不变即复用上次
 *       判定（零调用）；调用失败保留旧判定并标 stale。正文摘录逐条截断，不整篇外发。
 * 降级：dws 未授权 → unconfigured；列表/正文部分失败 → degraded（保留已取数据）；AI 失败不阻断。
 * 隐私：报告正文含客户信息，只落本机 gitignore 快照；凭据不经过本脚本（dws CLI 自管 OAuth）。
 *
 * 用法：node tools/fetch/team_fetch.js（末行输出统计 JSON 供 refresh 汇总）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { dws, findDwsBin, dwsPageAll, extractItems, extractReportId } = require('./fetch_dingtalk');
const ai = require('../../scripts/lib/ai');

const ROOT = path.join(__dirname, '..', '..');
const DATA = path.join(ROOT, 'data');
const CACHE_FILE = path.join(ROOT, 'tools', 'inbox', 'team_cache.json');
const RELATIONS_FILE = path.join(DATA, 'relations.json');
const PROFILE_FILE = () => path.join(require('../../scripts/lib/config').paths().users, String(process.env.OW_USER_ID || ''), 'profile.json');

const DEFAULTS = {
  days: 14,               /* 回看窗口（服务端上限 20） */
  maxEntries: 80,         /* 拉正文的报告条数上限（按日期倒序截取） */
  maxSectionChars: 1600,  /* 单节正文保留字符数 */
  aiMaxReports: 40,       /* 判定素材最多覆盖篇数 */
  aiMaxCharsPerReport: 500, /* 判定素材单篇摘录上限 */
  excludeSenders: [],     /* 额外排除的发送人（默认仅排除本人） */
  aiTimeoutMs: 240000
};
function clampInt(v, def, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}
function loadWatch() {
  const out = Object.assign({}, DEFAULTS);
  try {
    const doc = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'team_watch.json'), 'utf8'));
    if (doc && typeof doc === 'object') {
      out.days = clampInt(doc.days, out.days, 1, 20);
      out.maxEntries = clampInt(doc.maxEntries, out.maxEntries, 10, 200);
      out.maxSectionChars = clampInt(doc.maxSectionChars, out.maxSectionChars, 200, 8000);
      out.aiMaxReports = clampInt(doc.aiMaxReports, out.aiMaxReports, 5, 80);
      out.aiMaxCharsPerReport = clampInt(doc.aiMaxCharsPerReport, out.aiMaxCharsPerReport, 100, 2000);
      if (Array.isArray(doc.excludeSenders)) out.excludeSenders = doc.excludeSenders.map(String).filter(Boolean).slice(0, 20);
      if (Number.isFinite(+doc.aiTimeoutMs)) out.aiTimeoutMs = clampInt(doc.aiTimeoutMs, out.aiTimeoutMs, 30000, 600000);
    }
  } catch (e) { /* 未配置走默认 */ }
  return out;
}

/* ---------------- 归一（纯函数，测试直呼） ---------------- */
function strHash(s) {
  let h = 5381;
  const str = String(s || '');
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
  return h.toString(36) + '-' + str.length.toString(36);
}
function clip(s, n) {
  const str = String(s == null ? '' : s).replace(/\r/g, '').trim();
  return str.length <= n ? str : str.slice(0, n - 1) + '…';
}
function oneLine(s, n) { return clip(String(s == null ? '' : s).replace(/\s+/g, ' '), n); }
/* 「东港的日志-1020」是按日提交的日志，与日报同类；周报/双周报另列 */
function kindOf(template, title) {
  const s = String(template || '') + ' ' + String(title || '');
  if (/双周|周报|weekly/i.test(s)) return 'weekly';
  if (/日报|日志|daily/i.test(s)) return 'daily';
  return 'other';
}
function parseCnTime(s) {
  const m = String(s || '').match(/(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  if (!m) return 0;
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime();
}
function normalizeInboxRow(row) {
  if (!row || typeof row !== 'object') return null;
  const sender = oneLine(row['发送人'] || row.sender || '', 40);
  const title = oneLine(row['标题'] || row.title || '', 120);
  const link = String(row['钉钉链接'] || row.link || row.url || '');
  const id = extractReportId(link);
  if (!sender || !id) return null;
  return { id, sender, title, atMs: parseCnTime(row['日期'] || row.date || '') };
}
/* 正文归一：只留文本节（type 1），空值节丢弃；images/附件不落快照 */
function normalizeEntry(entry, row, maxSectionChars) {
  if (!entry || typeof entry !== 'object') return null;
  const content = Array.isArray(entry.report_content) ? entry.report_content : [];
  const sections = content
    .filter(sec => sec && sec.type === 1 && String(sec.value || '').trim())
    .map(sec => ({ key: oneLine(sec.key, 60), value: clip(sec.value, maxSectionChars) }));
  const at = +entry.createTime || row.atMs || 0;
  return {
    id: row.id,
    sender: oneLine(entry.creatorName || row.sender, 40),
    dept: oneLine(entry.deptName, 60),
    template: oneLine(entry.report_template_name, 60),
    kind: kindOf(entry.report_template_name, row.title),
    title: oneLine(entry.report_name || row.title, 120),
    at: at ? new Date(at).toISOString() : '',
    sections,
    chars: sections.reduce((n, s) => n + s.value.length, 0)
  };
}
/* 角色归类：协作关系台账（姓名/花名精确命中）优先；
 * 台账无角色时看报告模板/标题里的 BTE/SA 字样（如「AI企业三部BTE日报」），
 * 最后才按部门名兜底——钉钉部门名（拓新组/KA组/Agent Go）往往不含岗位字样 */
const ROLE_CLASS = { SA: 'sa', BTE: 'bte', TL: 'tl' };
function classifyPerson(name, dept, relations, hint) {
  const rel = (relations || []).find(r => r && (r.name === name || r.nick === name)) || null;
  const roles = rel && Array.isArray(rel.roles) ? rel.roles.slice(0, 6) : [];
  let cls = 'other';
  for (const r of roles) if (ROLE_CLASS[r]) { cls = ROLE_CLASS[r]; break; }
  if (cls === 'other') {
    const s = String(hint || '') + ' ' + String(dept || '');
    if (/BTE/.test(s)) cls = 'bte';
    else if (/SA|解决方案/.test(s)) cls = 'sa';
  }
  return { roles, domain: rel ? oneLine(rel.domain, 60) : '', cls, met: !!(rel && rel.hasMet), fromLedger: !!rel };
}
function buildPeople(reports, relations) {
  const byName = new Map();
  for (const r of reports) {
    let p = byName.get(r.sender);
    if (!p) { p = { name: r.sender, dept: r.dept, hints: [], ids: [] }; byName.set(r.sender, p); }
    p.hints.push(r.template + ' ' + r.title);
    p.ids.push(r.id);
  }
  const order = { sa: 0, bte: 1, tl: 2, other: 3 };
  const people = [...byName.values()].map(p => {
    const c = classifyPerson(p.name, p.dept, relations, p.hints.join(' '));
    const mine = reports.filter(r => r.sender === p.name);
    return Object.assign({}, c, {
      name: p.name, dept: p.dept, count: mine.length,
      lastAt: mine.reduce((m, r) => (r.at > m ? r.at : m), ''),
      reportIds: p.ids
    });
  });
  /* 同类内按最近提交倒序；SA、BTE、其他依次排列 */
  return people.sort((a, b) => (order[a.cls] - order[b.cls]) || (a.lastAt < b.lastAt ? 1 : -1));
}

/* ---------------- AI 判定素材与调用 ---------------- */
function buildDigest(reports, people, cfg) {
  const cls = new Map(people.map(p => [p.name, p.cls]));
  const pick = reports
    .slice()
    .sort((a, b) => (a.at < b.at ? 1 : -1))
    .slice(0, cfg.aiMaxReports);
  return pick.map(r => {
    const body = r.sections.map(s => s.key.replace(/\*+$/, '') + '：' + s.value).join('\n');
    const kindCn = { daily: '日报', weekly: '周报', other: '日志' }[r.kind] || '日志';
    return '[' + kindCn + '][' + (cls.get(r.sender) || 'other').toUpperCase() + '] '
      + r.sender + ' ' + (r.at || '').slice(0, 10) + ' ' + r.title + '\n' + clip(body, cfg.aiMaxCharsPerReport);
  }).join('\n\n');
}
const PROMPT_HEAD = [
  '你是阿里云 SA 团队的管理助手。下面是团队成员近期提交的钉钉日报/周报摘录（每篇已截断）。',
  '请只输出严格 JSON（不要多余文字、不要 markdown 围栏），结构：',
  '{"overall":"整体判断，2-4 句中文：团队整体节奏、共性亮点、共性风险",',
  ' "highlights":[{"name":"发送人名（必须用摘录原文的署名）","cust":"涉及客户名，无则空串","text":"一句话进展或风险（不超过48字）","kind":"交付|商机|风险|协同|其他","at":"YYYY-MM-DD，摘录未标日期则空串","important":true或false}],',
  ' "focus":[{"title":"值得团队管理者关注的点（不超过20字）","why":"为什么值得关注（不超过60字）","names":["相关人名"]},最多4条]}',
  '要求：highlights 最多 24 条、每人最多 4 条、按重要性降序；只依据摘录原文归纳，不得编造；',
  '风险与阻塞一律 important=true；客户进展（割接/交付/验收/POC/商机推进）优先于日常琐事。',
  '以下是摘录：'
].join('\n');
function sanitizeAi(data, people) {
  if (!data || typeof data !== 'object') return null;
  const known = new Set(people.map(p => p.name));
  const norm = v => oneLine(v, 160);
  const highlights = (Array.isArray(data.highlights) ? data.highlights : [])
    .filter(h => h && (h.text || h.cust))
    .slice(0, 24)
    .map(h => ({
      name: norm(h.name) || '未知',
      cust: oneLine(h.cust, 40),
      text: norm(h.text),
      kind: ['交付', '商机', '风险', '协同', '其他'].indexOf(h.kind) >= 0 ? h.kind : '其他',
      at: /^\d{4}-\d{2}-\d{2}$/.test(String(h.at || '')) ? h.at : '',
      important: h.important === true || h.kind === '风险',
      known: known.has(String(h.name || '').trim())
    }))
    .filter(h => h.text || h.cust);
  const focus = (Array.isArray(data.focus) ? data.focus : [])
    .filter(f => f && (f.title || f.why))
    .slice(0, 4)
    .map(f => ({
      title: oneLine(f.title, 30),
      why: norm(f.why),
      names: (Array.isArray(f.names) ? f.names : []).map(n => oneLine(n, 20)).filter(Boolean).slice(0, 4)
    }));
  if (!highlights.length && !focus.length && !String(data.overall || '').trim()) return null;
  return { overall: clip(data.overall, 400), highlights, focus };
}
/* 返回 {ai, mode}: mode = fresh(新判定) | cached(hash 未变复用) | stale(沿用旧判定) | skipped | failed */
async function judge(reports, people, cfg, prevAi) {
  const digest = buildDigest(reports, people, cfg);
  if (!digest.trim()) return { ai: null, mode: 'skipped', note: '无素材' };
  const hash = strHash(digest);
  if (prevAi && prevAi.hash === hash && prevAi.overall != null) {
    return { ai: Object.assign({}, prevAi, { stale: false }), mode: 'cached', note: '素材未变化，复用上次判定' };
  }
  const eng = ai.engines();
  if (!eng.any) {
    return prevAi
      ? { ai: Object.assign({}, prevAi, { stale: true }), mode: 'stale', note: 'AI 通道不可用，沿用上期判定' }
      : { ai: null, mode: 'skipped', note: 'AI 通道未配置（QoderCLI / llm-api-key），仅展示原始周报' };
  }
  const r = await ai.askJson(PROMPT_HEAD + '\n\n' + digest, { timeoutMs: cfg.aiTimeoutMs, temperature: 0.2 });
  if (!r.ok) {
    return prevAi
      ? { ai: Object.assign({}, prevAi, { stale: true }), mode: 'stale', note: '判定失败（' + clip(r.note, 80) + '），沿用上期' }
      : { ai: null, mode: 'failed', note: '判定失败：' + clip(r.note, 120) };
  }
  const clean = sanitizeAi(r.data, people);
  if (!clean) {
    return prevAi
      ? { ai: Object.assign({}, prevAi, { stale: true }), mode: 'stale', note: '判定输出不可用，沿用上期' }
      : { ai: null, mode: 'failed', note: '判定输出不可用' };
  }
  return {
    ai: Object.assign({ hash, at: new Date().toISOString(), engine: r.engine || '', model: r.model || '', stale: false }, clean),
    mode: 'fresh', note: ''
  };
}

/* ---------------- 本人识别 ---------------- */
function selfName() {
  const id = String(process.env.OW_USER_ID || '');
  if (!id) return '';
  try {
    const p = JSON.parse(fs.readFileSync(PROFILE_FILE(), 'utf8'));
    const u = (p && p.user) || {};
    return oneLine(u.nick || u.realName || '', 40);
  } catch (e) { return ''; }
}

/* ---------------- 缓存 ---------------- */
function loadCache() {
  try {
    const doc = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
    if (doc && typeof doc.byId === 'object') return doc;
  } catch (e) { /* 无缓存 */ }
  return { byId: {} };
}
/* 只保留当前窗口内候选的正文（窗口滚动后旧条目自然淘汰） */
function saveCache(cache, keepIds) {
  const byId = {};
  for (const id of keepIds) if (cache.byId[id]) byId[id] = cache.byId[id];
  fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
  fs.writeFileSync(CACHE_FILE, JSON.stringify({ savedAt: new Date().toISOString(), byId }, null, 1));
}

/* ---------------- 主流程 ---------------- */
function fail(code, message) {
  console.log(JSON.stringify({ ok: false, status: 'error', code, message }));
  process.exitCode = 1;
}
async function main() {
  const cfg = loadWatch();
  const end = Date.now();
  const start = end - cfg.days * 86400000;
  const iso = ms => new Date(ms).toISOString();

  /* 1) 收件箱列表（分页；--size 上限 20） */
  const list = await dwsPageAll(
    ['report', 'inbox', 'list', '--size', '20', '--start', iso(start), '--end', iso(end), '--format', 'json'],
    { maxPages: 6, timeoutMs: 30000, extract: extractItems, tailAsExhausted: true }
  );
  if (!list.ok && !list.items.length) {
    const r = list.result || {};
    if (r.auth) { console.log(JSON.stringify({ ok: false, status: 'unconfigured', code: 'dws_auth', message: 'dws 未授权：dws auth login 后重试' })); return; }
    fail('inbox_list', oneLine(r.message || '收件箱拉取失败', 160));
    return;
  }
  const rows = list.items.map(normalizeInboxRow).filter(Boolean);
  const skip = new Set([selfName()].concat(cfg.excludeSenders).filter(Boolean));
  const mine = rows.filter(r => !skip.has(r.sender));
  /* 去重（同 id 取日期新的一条）后按日期倒序截取预算 */
  const seen = new Map();
  for (const r of mine) { const p = seen.get(r.id); if (!p || r.atMs > p.atMs) seen.set(r.id, r); }
  const candidates = [...seen.values()].sort((a, b) => b.atMs - a.atMs).slice(0, cfg.maxEntries);

  /* 2) 正文：缓存优先，缺失逐条 entry get */
  const cache = loadCache();
  const reports = [];
  let detailFails = 0;
  let lastErr = '';
  for (const row of candidates) {
    const hit = cache.byId[row.id];
    if (hit && hit.sender === row.sender) { reports.push(hit); continue; }
    const r = await dws(['report', 'entry', 'get', '--report-id', row.id, '--format', 'json'], 30000);
    if (r.ok) {
      const entry = (r.json && r.json.result) || r.json;
      const norm = normalizeEntry(entry, row, cfg.maxSectionChars);
      if (norm) { cache.byId[row.id] = norm; reports.push(norm); continue; }
    }
    detailFails++;
    lastErr = oneLine((r && r.message) || '正文拉取失败', 120);
    if (r && r.auth) { console.log(JSON.stringify({ ok: false, status: 'unconfigured', code: 'dws_auth', message: 'dws 未授权：dws auth login 后重试' })); return; }
  }
  if (candidates.length) saveCache(cache, candidates.map(c => c.id));
  reports.sort((a, b) => (a.at < b.at ? 1 : -1));

  /* 3) 角色归类（协作关系台账；未配置时全部走部门名兜底） */
  let relations = [];
  try { relations = (JSON.parse(fs.readFileSync(RELATIONS_FILE, 'utf8')).rows) || []; } catch (e) { /* 台账缺失走兜底 */ }
  const people = buildPeople(reports, relations);

  /* 4) AI 判定（hash 缓存；失败降级不阻断） */
  const prev = (() => { try { return JSON.parse(fs.readFileSync(path.join(DATA, 'team.json'), 'utf8'))._ai || null; } catch (e) { return null; } })();
  const j = reports.length ? await judge(reports, people, cfg, prev) : { ai: null, mode: 'skipped', note: '窗口内无报告' };

  /* 5) 快照 */
  const data = {
    _fetchedAt: iso(end),
    status: detailFails || (!list.ok) ? 'degraded' : 'ok',
    note: [detailFails ? detailFails + ' 篇正文拉取失败' : '', (!list.ok && list.items.length) ? '收件箱翻页不完整' : '', j.note].filter(Boolean).join('；'),
    days: cfg.days,
    windowStart: iso(start),
    windowEnd: iso(end),
    stats: {
      reports: reports.length,
      senders: people.length,
      kinds: reports.reduce((m, r) => { m[r.kind] = (m[r.kind] || 0) + 1; return m; }, {}),
      detailFails,
      aiMode: j.mode
    },
    people,
    reports,
    _ai: j.ai
  };
  const atomicWrite = (fp, body) => {
    const tmp = fp + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, fp);
  };
  atomicWrite(path.join(DATA, 'team.json'), JSON.stringify(data, null, 1));
  atomicWrite(path.join(DATA, 'team.js'),
    '// Open Workbench · 团队周报快照（npm run refresh 生成；钉钉日志收件箱，无凭据）\nwindow.__TEAM__ = ' + JSON.stringify(data) + ';\n');

  console.log(JSON.stringify({
    ok: true,
    status: data.status,
    reports: reports.length,
    senders: people.length,
    kinds: data.stats.kinds,
    ai: j.mode,
    note: data.note
  }));
}

if (require.main === module) main().catch(e => fail('unexpected', String((e && e.message) || e)));
module.exports = {
  DEFAULTS, loadWatch, strHash, clip, oneLine, kindOf, parseCnTime,
  normalizeInboxRow, normalizeEntry, classifyPerson, buildPeople,
  buildDigest, sanitizeAi, judge, selfName, PROMPT_HEAD
};
