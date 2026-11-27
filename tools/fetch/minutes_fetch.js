#!/usr/bin/env node
/*
 * Open Workbench · 钉钉 AI 听记快照（零依赖）
 *
 * 通道：dws minutes（list all → get info / summary / todos）。
 * 产物：data/minutes.json + data/minutes.js（window.__MINUTES__，原子写）。
 * 口径：只取标题、参与人、AI 摘要、听记待办，不取转写原文（transcription 一律不调用）。
 * 降级：dws 未授权 / 未安装 / 列表失败 → 保留旧 items，status 标 unauth / degraded；
 *       首次接入且未授权 → unconfigured（页面不展示空板，只留提示）。
 * 增量：详情按 id 缓存，7 天内不重复拉；单次最多补 8 条详情，避免整点刷新打满限流。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { dws, findDwsBin } = require('./fetch_dingtalk');

const ROOT = path.join(__dirname, '..', '..');
const DATA = path.join(ROOT, 'data');
const DAY = 86400000;
const LIST_DAYS = 60;
const KEEP_DAYS = 120;
const DETAIL_TTL = 7 * DAY;
const MAX_ITEMS = 60;
const MAX_DETAIL = 8;
const MAX_PAGES = 2;

function nowStamp() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  const tz = -d.getTimezoneOffset(), sg = tz >= 0 ? '+' : '-', ah = p(Math.floor(Math.abs(tz) / 60)), am = p(Math.abs(tz) % 60);
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}${sg}${ah}:${am}`;
}
function atomicWrite(fp, content) {
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const tmp = fp + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, fp);
}
function readJson(fp) {
  try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; }
}
function clip(s, n) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}
/* 摘要保留换行：下游按行剔除「主题/时间/参与人」元信息 */
function clipLines(s, n) {
  const t = String(s == null ? '' : s).trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}
function num(v) { const n = Number(v); return v == null || v === '' || !isFinite(n) ? null : n; }
function msOf(v) {
  if (typeof v === 'number' && isFinite(v) && v > 0) return v < 1e12 ? v * 1000 : v;
  const n = num(v);
  if (n != null && n > 0) return n < 1e12 ? n * 1000 : n;
  const t = Date.parse(String(v == null ? '' : v).replace(' ', 'T'));
  return isFinite(t) ? t : 0;
}
function pick(obj, keys) {
  for (const k of keys) {
    const v = obj == null ? null : obj[k];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return null;
}
function uniq(a) { return Array.from(new Set((a || []).filter(Boolean))); }

/* ---------------- 解析（字段名按 dws 各版本差异容忍） ---------------- */
function envelopeRows(json) {
  if (!json) return [];
  let r = json.result !== undefined ? json.result : json;
  for (let depth = 0; depth < 3; depth++) {
    if (Array.isArray(r)) return r;
    if (!r || typeof r !== 'object') return [];
    const arr = ['items', 'itemList', 'list', 'data', 'records', 'rows', 'minutesList', 'resultList']
      .map(k => r[k]).find(Array.isArray);
    if (arr) return arr;
    const next = ['data', 'result', 'payload', 'body'].map(k => r[k]).find(v => v && typeof v === 'object');
    if (!next) return [];
    r = next;
  }
  return [];
}
function nextCursor(json) {
  const r = (json && (json.result !== undefined ? json.result : json)) || {};
  const p = r.pagination || r.page || {};
  return String(pick(r, ['nextCursor', 'nextToken', 'cursor', 'nextPageToken'])
    || pick(p, ['nextCursor', 'nextToken', 'cursor']) || '');
}
function namesOf(v) {
  if (!v) return [];
  if (typeof v === 'string') return v.split(/[,，、;；\s]+/).map(s => s.trim()).filter(Boolean);
  if (!Array.isArray(v)) return namesOf(pick(v, ['name', 'nick', 'nickName', 'displayName', 'userName']) || '');
  return uniq(v.map(x => {
    if (typeof x === 'string') return x.trim();
    return String(pick(x, ['nickName', 'name', 'nick', 'displayName', 'userName', 'staffName']) || '').trim();
  }));
}
function normMinute(x, source) {
  const id = String(pick(x, ['taskUuid', 'uuid', 'taskId', 'minutesId', 'bizId', 'id']) || '');
  const startMs = msOf(pick(x, ['startTime', 'startMs', 'beginTime', 'createTime', 'gmtCreate', 'createdAt', 'start']));
  return {
    id: id,
    title: clip(pick(x, ['title', 'name', 'subject', 'topic', 'minutesTitle']) || '', 120),
    startMs: startMs,
    startTime: startMs ? new Date(startMs).toISOString() : '',
    creator: String(pick(x, ['creator', 'creatorName', 'ownerName', 'owner', 'creatorNick']) || ''),
    participants: namesOf(pick(x, ['participants', 'members', 'attendees', 'participantList', 'memberNames'])).slice(0, 12),
    url: String(pick(x, ['url', 'shareUrl', 'link', 'minutesUrl', 'jumpUrl', 'detailUrl']) || ''),
    source: source || ''
  };
}
function summaryText(json) {
  let r = json && (json.result !== undefined ? json.result : json);
  if (typeof r === 'string') return r;
  if (Array.isArray(r)) return r.map(summaryText).filter(Boolean).join('\n');
  if (!r || typeof r !== 'object') return '';
  const v = pick(r, ['fullSummary', 'summary', 'markdown', 'content', 'text', 'aiSummary', 'result']);
  if (typeof v === 'string') return v;
  return v ? summaryText(v) : '';
}
function todoRows(json) {
  const r = (json && (json.result !== undefined ? json.result : json)) || {};
  const rows = Array.isArray(r.actions) ? r.actions : envelopeRows(json);
  return rows.map(t => {
    if (typeof t === 'string') {
      let text = t;
      /* dws todos 的 actions 是 JSON 串：{"mark":[],"value":"..."} */
      try { const o = JSON.parse(t); text = String((o && (o.value || o.text || o.content)) || t); } catch (e) { /* 原文 */ }
      return { text: clip(text, 200), atMs: null };
    }
    return {
      text: clip(pick(t, ['content', 'text', 'title', 'todoContent', 'description', 'name']) || '', 200),
      atMs: msOf(pick(t, ['time', 'todoTime', 'dueTime', 'deadline', 'createTime'])) || null
    };
  }).filter(t => t.text);
}
function detailOf(json) {
  const r = (json && (json.result !== undefined ? json.result : json)) || {};
  const first = Array.isArray(r) ? r[0] : r;
  if (!first || typeof first !== 'object') return {};
  return first;
}

/* ---------------- 取数 ---------------- */
async function listMinutes(opts) {
  const now = opts.now;
  const seen = {};
  const out = [];
  let cursor = '';
  let last = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const args = ['minutes', 'list', 'all',
      '--start', new Date(now - opts.days * DAY).toISOString(),
      '--end', new Date(now).toISOString(),
      '--limit', String(opts.limit), '-f', 'json'];
    if (cursor) args.push('--cursor', cursor);
    last = await dws(args, 30000);
    if (!last.ok) return { ok: false, auth: !!last.auth, note: last.message || last.code || '听记列表读取失败', rows: out };
    envelopeRows(last.json).forEach(x => {
      const m = normMinute(x, 'all');
      if (!m.id || seen[m.id]) return;
      seen[m.id] = 1;
      out.push(m);
    });
    cursor = nextCursor(last.json);
    if (!cursor) break;
  }
  return { ok: true, rows: out };
}
async function hydrate(item, cache, now) {
  const prev = cache || {};
  const fresh = prev.detailAt && now - prev.detailAt < DETAIL_TTL;
  if (fresh && prev.summary !== undefined && prev.todos) return prev;
  const idArgs = ['minutes', 'get'];
  const out = Object.assign({}, prev, { detailAt: now, detailNote: '' });
  let miss = 0;
  const info = await dws(idArgs.concat(['info', '--id', item.id, '-f', 'json']), 20000);
  if (info.ok) {
    const d = detailOf(info.json);
    out.participants = namesOf(pick(d, ['participants', 'members', 'attendees', 'participantList'])).slice(0, 12);
    out.creator = String(pick(d, ['creator', 'creatorName', 'ownerName', 'owner']) || prev.creator || '');
    out.url = String(pick(d, ['url', 'link', 'minutesUrl', 'jumpUrl']) || prev.url || '');
    out.title = clip(pick(d, ['title', 'name', 'subject', 'minutesTitle']) || prev.title || '', 120);
    out.startMs = msOf(pick(d, ['startTime', 'startMs', 'beginTime'])) || prev.startMs || item.startMs || 0;
  } else if (info.auth) { return { auth: true, note: info.message || '听记详情需要授权' }; } else miss++;
  const sum = await dws(idArgs.concat(['summary', '--id', item.id, '-f', 'json']), 20000);
  if (sum.ok) out.summary = clipLines(summaryText(sum.json), 1200);
  else if (sum.auth) { return { auth: true, note: sum.message || '听记摘要需要授权' }; } else miss++;
  const tds = await dws(idArgs.concat(['todos', '--id', item.id, '-f', 'json']), 20000);
  if (tds.ok) out.todos = todoRows(tds.json);
  else if (tds.auth) { return { auth: true, note: tds.message || '听记待办需要授权' }; } else miss++;
  if (miss === 3) { out.detailAt = prev.detailAt || 0; out.detailNote = '详情读取失败，沿用旧值'; }
  return out;
}

/* ---------------- 主流程 ---------------- */
async function main(argv) {
  const opts = { now: Date.now(), days: LIST_DAYS, limit: 20, maxDetail: MAX_DETAIL };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--days' && argv[i + 1]) opts.days = Math.max(1, Number(argv[++i]) || LIST_DAYS);
    else if (argv[i] === '--limit' && argv[i + 1]) opts.limit = Math.max(1, Math.min(50, Number(argv[++i]) || 20));
    else if (argv[i] === '--max-detail' && argv[i + 1]) opts.maxDetail = Math.max(0, Number(argv[++i]) || 0);
  }
  const old = readJson(path.join(DATA, 'minutes.json'));
  const oldItems = (old && Array.isArray(old.items)) ? old.items : [];
  const cache = {};
  oldItems.forEach(m => { if (m && m.id) cache[m.id] = m; });

  const bin = findDwsBin();
  if (!bin || (bin !== 'dws' && !fs.existsSync(bin))) {
    return write({ status: 'unconfigured', note: '未找到 dws CLI，听记源未接入', items: oldItems, fetched: false });
  }
  const list = await listMinutes(opts);
  if (!list.ok) {
    const status = list.auth ? (oldItems.length ? 'degraded' : 'unconfigured') : (oldItems.length ? 'degraded' : 'error');
    const note = list.auth ? 'dws 未授权：终端执行 dws auth login 后重试' : list.note;
    return write({ status: status, note: note, items: oldItems, fetched: false });
  }

  /* 合并：本次列表为准，旧条目按保留期补位（列表默认只回最近 60 天） */
  const byId = {};
  list.rows.forEach(m => { byId[m.id] = Object.assign({}, cache[m.id], m); });
  oldItems.forEach(m => {
    if (!m || !m.id || byId[m.id]) return;
    if (m.startMs && opts.now - m.startMs > KEEP_DAYS * DAY) return;
    byId[m.id] = m;
  });
  let items = Object.keys(byId).map(k => byId[k])
    .filter(m => !m.startMs || opts.now - m.startMs <= KEEP_DAYS * DAY)
    .sort((a, b) => (b.startMs || 0) - (a.startMs || 0))
    .slice(0, MAX_ITEMS);

  let fetchedCount = 0;
  let authNote = '';
  for (const m of items) {
    const need = !(m.detailAt && opts.now - m.detailAt < DETAIL_TTL) || m.summary === undefined || !m.todos;
    if (!need || fetchedCount >= opts.maxDetail) continue;
    const d = await hydrate(m, m, opts.now);
    if (d.auth) { authNote = d.note; break; }
    Object.assign(m, d);
    fetchedCount++;
  }
  const prepared = items.filter(m => m.summary || (m.todos && m.todos.length) || m.title);
  const status = authNote ? (prepared.length ? 'degraded' : 'unconfigured') : 'ok';
  return write({
    status: status,
    note: authNote || '',
    items: prepared,
    fetched: true,
    stats: { listed: list.rows.length, detailFetched: fetchedCount }
  });
}

function write(o) {
  const now = Date.now();
  const items = o.items || [];
  const snap = {
    version: 1,
    updatedAt: nowStamp(),
    fetchedAt: nowStamp(),
    status: o.status,
    note: o.note || '',
    source: { tool: 'dws minutes', windowDays: LIST_DAYS, detailTtlDays: DETAIL_TTL / DAY },
    stats: Object.assign({
      total: items.length,
      withSummary: items.filter(m => m.summary).length,
      withTodos: items.filter(m => (m.todos || []).length).length
    }, o.stats || {}),
    items: items
  };
  atomicWrite(path.join(DATA, 'minutes.json'), JSON.stringify(snap, null, 2));
  atomicWrite(path.join(DATA, 'minutes.js'),
    '// Open Workbench · 钉钉 AI 听记快照（npm run refresh 生成；仅摘要/待办，不落转写原文）\nwindow.__MINUTES__ = '
    + JSON.stringify(snap) + ';\n');
  process.stdout.write(JSON.stringify({
    ok: o.status !== 'error',
    code: 'minutes_' + o.status,
    status: o.status,
    count: items.length,
    detailFetched: (o.stats && o.stats.detailFetched) || 0,
    note: o.note || ''
  }) + '\n');
}

if (require.main === module) {
  main(process.argv.slice(2)).catch(e => {
    process.stdout.write(JSON.stringify({ ok: false, code: 'minutes_unexpected', message: String((e && e.message) || e).split('\n')[0] }) + '\n');
    process.exitCode = 1;
  });
}

module.exports = { envelopeRows, normMinute, summaryText, todoRows, namesOf, msOf, main };
