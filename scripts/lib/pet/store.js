'use strict';
/*
 * Open Workbench · 小橙记忆库（node:sqlite，零依赖）
 *
 * 库文件：OW_HOME/pet/pet.db（仓库外、0600），只进本机，不进任何同步/上推链路。
 * 五层数据：
 *   daily    每日记忆 —— 当天与小橙的对话摘要、手记；保留 dailyKeepDays 天
 *   short    短期记忆 —— 每日复盘抽出的一两句主题；带 expires_at，保留 shortKeepDays 天
 *   long     长期记忆 —— 稳定事实/偏好/决定；hash 去重，可置顶
 *   proposal 进化提案 —— 人设/技能改动，待用户确认；payload 与回滚快照都在库内
 *   journal  进化日志 —— 每天一次复盘的结果/跳过/失败原因
 * 另有 kv 表记录「某天是否已复盘」一类水位。
 *
 * 口径：正文（用户问题、AI 回答摘要）只落这张本机库；日志、接口回包只给计数与标题，
 *      不转述正文。所有写入截断到上限，避免库无限膨胀。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
let DatabaseSync = null;
try { ({ DatabaseSync } = require('node:sqlite')); } catch (e) { /* Node < 22.5：小橙记忆库不可用，桥仍可启动 */ }

const config = require('../config');

const LAYERS = ['daily', 'short', 'long', 'proposal', 'journal'];
const MAX = Object.freeze({
  title: 160, text: 4000, summary: 2000, topic: 120, key: 120, value: 2000,
  rationale: 1200, evidence: 1000, journal: 6000, payload: 20000
});
const SCHEMA = `
CREATE TABLE IF NOT EXISTS daily(
  id      TEXT PRIMARY KEY,
  day     TEXT NOT NULL,
  at      INTEGER NOT NULL,
  kind    TEXT NOT NULL,
  title   TEXT NOT NULL,
  text    TEXT NOT NULL,
  tags    TEXT,
  source  TEXT,
  meta    TEXT
);
CREATE INDEX IF NOT EXISTS idx_pet_daily_day ON daily(day);
CREATE INDEX IF NOT EXISTS idx_pet_daily_at ON daily(at);
CREATE TABLE IF NOT EXISTS short(
  id         TEXT PRIMARY KEY,
  at         INTEGER NOT NULL,
  day        TEXT NOT NULL,
  topic      TEXT NOT NULL,
  summary    TEXT NOT NULL,
  weight     REAL NOT NULL DEFAULT 1,
  source     TEXT,
  meta       TEXT,
  expires_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_pet_short_at ON short(at);
CREATE TABLE IF NOT EXISTS long(
  id           TEXT PRIMARY KEY,
  at           INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  kind         TEXT NOT NULL,
  key          TEXT NOT NULL,
  value        TEXT NOT NULL,
  confidence   REAL NOT NULL DEFAULT 0.8,
  source       TEXT,
  evidence     TEXT,
  last_used_at INTEGER,
  use_count    INTEGER NOT NULL DEFAULT 0,
  pinned       INTEGER NOT NULL DEFAULT 0,
  hash         TEXT NOT NULL UNIQUE,
  meta         TEXT
);
CREATE INDEX IF NOT EXISTS idx_pet_long_updated ON long(updated_at);
CREATE TABLE IF NOT EXISTS proposal(
  id         TEXT PRIMARY KEY,
  at         INTEGER NOT NULL,
  day        TEXT,
  kind       TEXT NOT NULL,
  title      TEXT NOT NULL,
  rationale  TEXT,
  payload    TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'pending',
  applied_at INTEGER,
  meta       TEXT
);
CREATE INDEX IF NOT EXISTS idx_pet_proposal_status ON proposal(status);
CREATE TABLE IF NOT EXISTS journal(
  id      TEXT PRIMARY KEY,
  at      INTEGER NOT NULL,
  day     TEXT NOT NULL,
  kind    TEXT NOT NULL,
  title   TEXT,
  text    TEXT,
  meta    TEXT
);
CREATE INDEX IF NOT EXISTS idx_pet_journal_at ON journal(at);
CREATE TABLE IF NOT EXISTS kv(
  k  TEXT PRIMARY KEY,
  v  TEXT,
  at INTEGER
);
`;

function dbFile() { return path.join(config.home(), 'pet', 'pet.db'); }
function now() { return Date.now(); }
function nid() { return crypto.randomBytes(12).toString('hex'); }
function clean(v, max) {
  const s = String(v == null ? '' : v).replace(/\0/g, '').trim();
  return s.length <= max ? s : s.slice(0, max);
}
function cleanMultiline(v, max) {
  return clean(String(v == null ? '' : v).replace(/\r\n/g, '\n'), max);
}
function json(v) {
  if (v == null) return null;
  try { return JSON.stringify(v); } catch (e) { return null; }
}
function parse(v) {
  if (!v) return null;
  try { return JSON.parse(v); } catch (e) { return null; }
}
function clampNum(v, lo, hi, dflt) {
  const n = Number(v);
  if (!isFinite(n)) return dflt;
  return Math.min(Math.max(n, lo), hi);
}
function longHash(kind, key, value) {
  return crypto.createHash('sha256')
    .update(String(kind || '').toLowerCase().trim() + '\u0001'
      + String(key || '').toLowerCase().replace(/\s+/g, ' ').trim() + '\u0001'
      + String(value || '').toLowerCase().replace(/\s+/g, ' ').trim())
    .digest('hex');
}
function dayOf(ts) {
  const d = ts ? new Date(ts) : new Date();
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

const CACHE = new Map();
function open() {
  if (!DatabaseSync) throw new Error('小橙记忆库需要 Node.js >= 22.5（当前 ' + process.version + '，缺少 node:sqlite）');
  const fp = dbFile();
  const hit = CACHE.get(fp);
  if (hit) return hit;
  fs.mkdirSync(path.dirname(fp), { recursive: true, mode: 0o700 });
  try { fs.chmodSync(path.dirname(fp), 0o700); } catch (e) { /* 非本人目录忽略 */ }
  const db = new DatabaseSync(fp);
  db.exec(SCHEMA);
  try { fs.chmodSync(fp, 0o600); } catch (e) { /* 非本人文件忽略 */ }
  return CACHE.get(fp) || (CACHE.set(fp, db), db);
}

/* ---------------- daily ---------------- */
function addDaily(rec) {
  const r = rec || {};
  const at = Number(r.at) || now();
  const row = {
    id: nid(), day: clean(r.day, 10) || dayOf(at), at: at,
    kind: clean(r.kind, 30) || 'note', title: clean(r.title, MAX.title) || '未命名',
    text: cleanMultiline(r.text, MAX.text), tags: clean(r.tags, 200) || null,
    source: clean(r.source, 30) || 'manual', meta: json(r.meta)
  };
  if (!row.text && !row.title) return null;
  open().prepare('INSERT INTO daily(id,day,at,kind,title,text,tags,source,meta) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(row.id, row.day, row.at, row.kind, row.title, row.text, row.tags, row.source, row.meta);
  return row;
}
function listDaily(o) {
  const opt = o || {};
  const lim = Math.min(Math.max(Math.round(Number(opt.limit) || 50), 1), 500);
  const off = Math.max(Math.round(Number(opt.offset) || 0), 0);
  const where = [], args = [];
  if (opt.day) { where.push('day=?'); args.push(clean(opt.day, 10)); }
  if (opt.since) { where.push('at>=?'); args.push(Number(opt.since) || 0); }
  if (opt.q) { where.push('(title LIKE ? OR text LIKE ?)'); const like = '%' + clean(opt.q, 80) + '%'; args.push(like, like); }
  const sql = 'SELECT * FROM daily' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY at DESC LIMIT ? OFFSET ?';
  const st = open().prepare(sql);
  return st.all.apply(st, args.concat([lim, off])).map(rowOut);
}

/* ---------------- short ---------------- */
function addShort(rec) {
  const r = rec || {};
  const at = Number(r.at) || now();
  const row = {
    id: nid(), at: at, day: clean(r.day, 10) || dayOf(at),
    topic: clean(r.topic, MAX.topic) || '短期记忆',
    summary: cleanMultiline(r.summary, MAX.summary),
    weight: clampNum(r.weight, 0, 10, 1),
    source: clean(r.source, 30) || 'evolve', meta: json(r.meta),
    expires_at: Number(r.expires_at) || null
  };
  if (!row.summary) return null;
  open().prepare('INSERT INTO short(id,at,day,topic,summary,weight,source,meta,expires_at) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(row.id, row.at, row.day, row.topic, row.summary, row.weight, row.source, row.meta, row.expires_at);
  return row;
}
function listShort(o) {
  const opt = o || {};
  const lim = Math.min(Math.max(Math.round(Number(opt.limit) || 50), 1), 500);
  const where = ['(expires_at IS NULL OR expires_at>?)'], args = [now()];
  if (opt.q) { where.push('(topic LIKE ? OR summary LIKE ?)'); const like = '%' + clean(opt.q, 80) + '%'; args.push(like, like); }
  const st = open().prepare('SELECT * FROM short WHERE ' + where.join(' AND ') + ' ORDER BY at DESC LIMIT ?');
  return st.all.apply(st, args.concat([lim])).map(rowOut);
}

/* ---------------- long ---------------- */
function addLong(rec) {
  const r = rec || {};
  const at = Number(r.at) || now();
  const kind = clean(r.kind, 30) || 'fact';
  const key = clean(r.key, MAX.key);
  const value = cleanMultiline(r.value, MAX.value);
  if (!key || !value) return null;
  const hash = longHash(kind, key, value);
  const db = open();
  const old = db.prepare('SELECT * FROM long WHERE hash=?').get(hash);
  if (old) {
    db.prepare('UPDATE long SET updated_at=?, confidence=MAX(confidence,?), evidence=COALESCE(?,evidence) WHERE id=?')
      .run(at, clampNum(r.confidence, 0, 1, 0.8), clean(r.evidence, MAX.evidence) || null, old.id);
    return Object.assign(rowOut(Object.assign({}, old, { updated_at: at })), { duplicate: true });
  }
  const row = {
    id: nid(), at: at, updated_at: at, kind: kind, key: key, value: value,
    confidence: clampNum(r.confidence, 0, 1, 0.8), source: clean(r.source, 30) || 'evolve',
    evidence: clean(r.evidence, MAX.evidence) || null, last_used_at: null, use_count: 0,
    pinned: r.pinned === true ? 1 : 0, hash: hash, meta: json(r.meta)
  };
  db.prepare('INSERT INTO long(id,at,updated_at,kind,key,value,confidence,source,evidence,last_used_at,use_count,pinned,hash,meta) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(row.id, row.at, row.updated_at, row.kind, row.key, row.value, row.confidence, row.source,
      row.evidence, row.last_used_at, row.use_count, row.pinned, row.hash, row.meta);
  return Object.assign(rowOut(row), { duplicate: false });
}
function listLong(o) {
  const opt = o || {};
  const lim = Math.min(Math.max(Math.round(Number(opt.limit) || 200), 1), 1000);
  const where = [], args = [];
  if (opt.kind) { where.push('kind=?'); args.push(clean(opt.kind, 30)); }
  if (opt.q) { where.push('(key LIKE ? OR value LIKE ?)'); const like = '%' + clean(opt.q, 80) + '%'; args.push(like, like); }
  const sql = 'SELECT * FROM long' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY pinned DESC, updated_at DESC LIMIT ?';
  const st = open().prepare(sql);
  return st.all.apply(st, args.concat([lim])).map(rowOut);
}
function updateLong(id, patch) {
  const key = clean(id, 40);
  const db = open();
  const old = db.prepare('SELECT * FROM long WHERE id=?').get(key);
  if (!old) return null;
  const p = patch || {};
  const next = {
    pinned: p.pinned == null ? old.pinned : (p.pinned ? 1 : 0),
    confidence: p.confidence == null ? old.confidence : clampNum(p.confidence, 0, 1, old.confidence),
    value: p.value == null ? old.value : cleanMultiline(p.value, MAX.value),
    key: p.key == null ? old.key : clean(p.key, MAX.key),
    kind: p.kind == null ? old.kind : (clean(p.kind, 30) || old.kind)
  };
  if (!next.key || !next.value) return null;
  db.prepare('UPDATE long SET pinned=?,confidence=?,value=?,key=?,kind=?,updated_at=?,hash=? WHERE id=?')
    .run(next.pinned, next.confidence, next.value, next.key, next.kind, now(), longHash(next.kind, next.key, next.value), key);
  return rowOut(db.prepare('SELECT * FROM long WHERE id=?').get(key));
}
function touchLong(ids) {
  const list = Array.isArray(ids) ? ids.slice(0, 50) : [];
  if (!list.length) return 0;
  const db = open(), at = now();
  const st = db.prepare('UPDATE long SET last_used_at=?, use_count=use_count+1 WHERE id=?');
  let n = 0;
  for (const id of list) { try { st.run(at, clean(id, 40)); n += 1; } catch (e) { /* 单条失败忽略 */ } }
  return n;
}

/* ---------------- proposal ---------------- */
function addProposal(rec) {
  const r = rec || {};
  const at = Number(r.at) || now();
  const row = {
    id: nid(), at: at, day: clean(r.day, 10) || dayOf(at),
    kind: clean(r.kind, 20) || 'persona', title: clean(r.title, MAX.title) || '进化提案',
    rationale: cleanMultiline(r.rationale, MAX.rationale), payload: json(r.payload) || '{}',
    status: 'pending', applied_at: null, meta: json(r.meta)
  };
  if (row.payload.length > MAX.payload) return null;
  open().prepare('INSERT INTO proposal(id,at,day,kind,title,rationale,payload,status,applied_at,meta) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(row.id, row.at, row.day, row.kind, row.title, row.rationale, row.payload, row.status, row.applied_at, row.meta);
  return rowOut(row);
}
function listProposals(o) {
  const opt = o || {};
  const lim = Math.min(Math.max(Math.round(Number(opt.limit) || 30), 1), 200);
  const where = [], args = [];
  if (opt.status) { where.push('status=?'); args.push(clean(opt.status, 20)); }
  if (opt.kind) { where.push('kind=?'); args.push(clean(opt.kind, 20)); }
  const sql = 'SELECT * FROM proposal' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY at DESC LIMIT ?';
  const st = open().prepare(sql);
  return st.all.apply(st, args.concat([lim])).map(rowOut);
}
function getProposal(id) {
  const row = open().prepare('SELECT * FROM proposal WHERE id=?').get(clean(id, 40));
  return row ? rowOut(row) : null;
}
function setProposalStatus(id, status, meta) {
  const key = clean(id, 40);
  const st = clean(status, 20);
  if (['pending', 'applied', 'dismissed', 'reverted'].indexOf(st) < 0) return null;
  const db = open();
  const old = db.prepare('SELECT * FROM proposal WHERE id=?').get(key);
  if (!old) return null;
  db.prepare('UPDATE proposal SET status=?, applied_at=?, meta=? WHERE id=?')
    .run(st, st === 'applied' || st === 'reverted' ? now() : old.applied_at, meta ? json(meta) : old.meta, key);
  return rowOut(db.prepare('SELECT * FROM proposal WHERE id=?').get(key));
}

/* ---------------- journal / kv ---------------- */
function addJournal(rec) {
  const r = rec || {};
  const at = Number(r.at) || now();
  const row = {
    id: nid(), at: at, day: clean(r.day, 10) || dayOf(at),
    kind: clean(r.kind, 20) || 'evolve', title: clean(r.title, MAX.title) || null,
    text: cleanMultiline(r.text, MAX.journal), meta: json(r.meta)
  };
  open().prepare('INSERT INTO journal(id,at,day,kind,title,text,meta) VALUES(?,?,?,?,?,?,?)')
    .run(row.id, row.at, row.day, row.kind, row.title, row.text, row.meta);
  return rowOut(row);
}
function listJournal(o) {
  const opt = o || {};
  const lim = Math.min(Math.max(Math.round(Number(opt.limit) || 20), 1), 200);
  const where = [], args = [];
  if (opt.day) { where.push('day=?'); args.push(clean(opt.day, 10)); }
  if (opt.kind) { where.push('kind=?'); args.push(clean(opt.kind, 20)); }
  const sql = 'SELECT * FROM journal' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY at DESC LIMIT ?';
  const st = open().prepare(sql);
  return st.all.apply(st, args.concat([lim])).map(rowOut);
}
function kvGet(k) {
  const row = open().prepare('SELECT v FROM kv WHERE k=?').get(clean(k, 120));
  return row ? parse(row.v) : null;
}
function kvSet(k, v) {
  open().prepare('INSERT INTO kv(k,v,at) VALUES(?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, at=excluded.at')
    .run(clean(k, 120), json(v), now());
}

/* ---------------- 通用读取 / 删除 / 统计 ---------------- */
function all(layer, o) {
  const opt = o || {};
  const lim = Math.min(Math.max(Math.round(Number(opt.limit) || 1000), 1), 2000);
  if (layer === 'daily') return listDaily(Object.assign({ limit: lim }, opt));
  if (layer === 'short') return listShort(Object.assign({ limit: lim }, opt));
  if (layer === 'long') return listLong(Object.assign({ limit: lim }, opt));
  if (layer === 'proposal') return listProposals(Object.assign({ limit: lim }, opt));
  if (layer === 'journal') return listJournal(Object.assign({ limit: lim }, opt));
  return [];
}
function remove(layer, id) {
  const key = clean(id, 40);
  if (LAYERS.indexOf(layer) < 0 || !key) return false;
  const table = layer === 'proposal' ? 'proposal' : layer;
  const r = open().prepare('DELETE FROM ' + table + ' WHERE id=?').run(key);
  return !!(r && r.changes);
}
function prune(policy) {
  const p = policy || {};
  const db = open(), at = now();
  const dailyKeep = clampNum(p.dailyKeepDays, 1, 365, 30) * 86400000;
  const shortKeep = clampNum(p.shortKeepDays, 1, 365, 14) * 86400000;
  const journalKeep = clampNum(p.journalKeepDays, 7, 730, 180) * 86400000;
  const dailyMax = clampNum(p.dailyMax, 50, 20000, 2000);
  const shortMax = clampNum(p.shortMax, 10, 5000, 200);
  const longMax = clampNum(p.longMax, 20, 5000, 500);
  const out = {};
  const cut = (sql, args) => { try { const st = db.prepare(sql); return st.run.apply(st, args).changes; } catch (e) { return 0; } };
  out.dailyByAge = cut('DELETE FROM daily WHERE at<?', [at - dailyKeep]);
  out.shortByAge = cut('DELETE FROM short WHERE (expires_at IS NOT NULL AND expires_at<?) OR at<?', [at, at - shortKeep]);
  out.journalByAge = cut('DELETE FROM journal WHERE at<?', [at - journalKeep]);
  /* 上限裁剪：保留 pinned 与最新；daily/short 只留最近 N 条 */
  out.dailyOverflow = cut('DELETE FROM daily WHERE id NOT IN (SELECT id FROM daily ORDER BY at DESC LIMIT ?)', [dailyMax]);
  out.shortOverflow = cut('DELETE FROM short WHERE id NOT IN (SELECT id FROM short ORDER BY at DESC LIMIT ?)', [shortMax]);
  out.longOverflow = cut('DELETE FROM long WHERE pinned=0 AND id NOT IN (SELECT id FROM long ORDER BY pinned DESC, updated_at DESC LIMIT ?)', [longMax]);
  return out;
}
function stats() {
  const db = open();
  const one = (sql, args) => { try { const st = db.prepare(sql); const r = st.get.apply(st, args || []); return r ? Number(r.n) || 0 : 0; } catch (e) { return 0; } };
  const today = dayOf();
  return {
    daily: one('SELECT COUNT(*) AS n FROM daily'),
    dailyToday: one('SELECT COUNT(*) AS n FROM daily WHERE day=?', [today]),
    short: one('SELECT COUNT(*) AS n FROM short WHERE expires_at IS NULL OR expires_at>?', [now()]),
    long: one('SELECT COUNT(*) AS n FROM long'),
    longPinned: one('SELECT COUNT(*) AS n FROM long WHERE pinned=1'),
    proposalsPending: one("SELECT COUNT(*) AS n FROM proposal WHERE status='pending'"),
    journal: one('SELECT COUNT(*) AS n FROM journal'),
    dbBytes: (function () { try { return fs.statSync(dbFile()).size; } catch (e) { return 0; } })(),
    today: today
  };
}
function rowOut(row) {
  if (!row) return null;
  const o = Object.assign({}, row);
  for (const k of ['meta']) if (o[k]) o[k] = parse(o[k]);
  if (o.pinned != null) o.pinned = !!o.pinned;
  return o;
}

function reset() {
  for (const [fp, db] of CACHE.entries()) { try { db.close(); } catch (e) { /* 已关 */ } CACHE.delete(fp); }
}

module.exports = {
  LAYERS, MAX, dbFile, open, reset, dayOf, longHash,
  addDaily, listDaily, addShort, listShort,
  addLong, listLong, updateLong, touchLong,
  addProposal, listProposals, getProposal, setProposalStatus,
  addJournal, listJournal, kvGet, kvSet,
  all, remove, prune, stats
};
