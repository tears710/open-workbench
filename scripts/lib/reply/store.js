'use strict';
/*
 * Open Workbench · AI 建议草稿库 + 发送审计（node:sqlite，零依赖）
 *
 * 用户 2026-10-18 明确要求：生成过的任何 AI 建议都要落本地 sqlite、支持本地读取。
 * 这是对早期「建议只驻进程内 LRU」约定的显式变更，边界仍然收紧在：
 *   · suggest 表只存**建议草稿与其元数据**（结论 / 语气 / 理由 / 缺口 / 耗时 / 引擎），
 *     **不存输入上下文**——对话正文、渲染后的 prompt 一律不进库；
 *   · send 表存**实际发出去的那一段正文与投递结果**（2026-10-18 钉钉真发送上线时加），
 *     失败只记错误码不记 dws 错误原文；shim 无幂等键，这张表兼作重复发送的挡轮凭据；
 *   · triage 表存**当日任务项的判定结论**（2026-10-20 加）：归属桶 / 任务标题 / 一句话理由 /
 *     建议接手人 / 置信度 / 人工状态位。标题与理由是从对话里提炼的结论，不是原文摘录，
 *     同样按「结论可落本机库、上下文不落」的口径处理；主键是会话指纹 fp，对话一推进即重判覆写。
 *   · wflow 表存**回复工作流的分类结论**（2026-10-24 加，lib/reply/workflow.js 写）：命中哪一类
 *     工作流 / 判定来源（规则或模型）/ 置信度 / 一句话依据。同样是结论不是摘录；主键 fp，
 *     对话推进即重判覆写。分类决定了生成建议时用哪套提示词与上下文，所以必须跨桥重启留得住。
 *   · suggest.crs 存**模型从对话里抽出的报备字段**（2026-10-28 加，MaaS 资源报备）：模型 / 额度 /
 *     报备原因 / 场景（≤160 字）/ 期望上量时间。是结构化结论不是原文；客户名与 bpid 不存这里
 *     （建草稿时按客户键现查快照）。
 *   · 库文件在 OW_HOME（~/.open-workbench/reply-suggest.db），仓库外、0600，不进任何同步/上推链路；
 *   · 读取面：桥 GET /reply/history（草稿）、GET /reply/sends（发送审计）、GET /reply/tasks（当日任务项）、
 *     命令行 scripts/replyhist.js，以及本页展开时按 fp 取最近草稿。
 * 行键 sid = sha256(fp|at)：同一会话「换一个」会留下多行历史，latestForFp 取最新一行。
 * 容量上限 maxRows 行（各表分别计），写入时裁最旧——是回看用途，不是台账。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
let DatabaseSync = null;
try { ({ DatabaseSync } = require('node:sqlite')); } catch (e) { /* Node < 22.5：草稿库不可用，桥仍可启动 */ }

const config = require('../config');

const DEF = Object.freeze({ maxRows: 1000 });
/* 各表主键：prune 按主键裁最旧，triage / wflow 用会话指纹（同一对话只留最新一次判定） */
const PKS = Object.freeze({ suggest: 'sid', send: 'sid', triage: 'fp', wflow: 'fp' });
const SCHEMA = `
CREATE TABLE IF NOT EXISTS suggest(
  sid          TEXT PRIMARY KEY,
  id           TEXT NOT NULL,
  fp           TEXT NOT NULL,
  channel      TEXT NOT NULL,
  conv_id      TEXT NOT NULL,
  conv_name    TEXT,
  need_reply   INTEGER NOT NULL,
  text         TEXT NOT NULL,
  tone         TEXT,
  reason       TEXT,
  gaps         TEXT,
  engine       TEXT,
  via_skill    TEXT,
  partial      INTEGER,
  context_msgs INTEGER,
  ms           INTEGER,
  at           INTEGER NOT NULL,
  copied_at    INTEGER,
  crs          TEXT
);
CREATE INDEX IF NOT EXISTS idx_suggest_fp ON suggest(fp);
CREATE INDEX IF NOT EXISTS idx_suggest_at ON suggest(at);
CREATE TABLE IF NOT EXISTS send(
  sid          TEXT PRIMARY KEY,
  id           TEXT NOT NULL,
  fp           TEXT NOT NULL,
  channel      TEXT NOT NULL,
  conv_id      TEXT NOT NULL,
  conv_name    TEXT,
  text         TEXT NOT NULL,
  ok           INTEGER NOT NULL,
  code         TEXT,
  message_id   TEXT,
  delivery     TEXT,
  idem         TEXT,
  ms           INTEGER,
  at           INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_send_fp ON send(fp);
CREATE INDEX IF NOT EXISTS idx_send_at ON send(at);
CREATE TABLE IF NOT EXISTS triage(
  fp           TEXT PRIMARY KEY,
  id           TEXT NOT NULL,
  channel      TEXT NOT NULL,
  conv_id      TEXT NOT NULL,
  conv_name    TEXT,
  day          TEXT,
  bucket       TEXT NOT NULL,
  title        TEXT,
  reason       TEXT,
  owner        TEXT,
  owner_via    TEXT,
  confidence   TEXT,
  rule_only    INTEGER,
  engine       TEXT,
  msgs         INTEGER,
  ms           INTEGER,
  at           INTEGER NOT NULL,
  state        TEXT NOT NULL,
  state_at     INTEGER
);
CREATE INDEX IF NOT EXISTS idx_triage_at ON triage(at);
CREATE INDEX IF NOT EXISTS idx_triage_day ON triage(day);
CREATE TABLE IF NOT EXISTS wflow(
  fp           TEXT PRIMARY KEY,
  id           TEXT NOT NULL,
  channel      TEXT NOT NULL,
  conv_id      TEXT NOT NULL,
  conv_name    TEXT,
  wf           TEXT NOT NULL,
  wf_name      TEXT,
  via          TEXT,
  confidence   TEXT,
  reason       TEXT,
  engine       TEXT,
  msgs         INTEGER,
  ms           INTEGER,
  at           INTEGER NOT NULL,
  manual       INTEGER
);
CREATE INDEX IF NOT EXISTS idx_wflow_at ON wflow(at);
CREATE INDEX IF NOT EXISTS idx_wflow_wf ON wflow(wf);
`;

function dbFile(opts) {
  const o = opts || {};
  return o.file || path.join(config.paths().home, 'reply-suggest.db');
}
const CACHE = new Map();   /* file -> DatabaseSync（桥进程内复用句柄） */

function open(opts) {
  if (!DatabaseSync) return null;
  const o = opts || {};
  const fp = dbFile(o);
  if (!o.readOnly && CACHE.has(fp)) return CACHE.get(fp);
  if (o.readOnly && !fs.existsSync(fp)) return null;
  if (!o.readOnly) fs.mkdirSync(path.dirname(fp), { recursive: true, mode: 0o700 });
  let db;
  try {
    /* options 必须省略而非传 undefined：node:sqlite 会抛 "options argument must be an object" */
    db = o.readOnly ? new DatabaseSync(fp, { readOnly: true }) : new DatabaseSync(fp);
  } catch (e) {
    return null;
  }
  if (!o.readOnly) {
    try {
      db.exec(SCHEMA);
      /* 老库没有 suggest.crs 列（2026-10-28 加）：建表语句不生效时补一次 ALTER */
      const cols = db.prepare('PRAGMA table_info(suggest)').all().map(c => c.name);
      if (cols.indexOf('crs') < 0) db.exec('ALTER TABLE suggest ADD COLUMN crs TEXT');
      fs.chmodSync(fp, 0o600);
    } catch (e) { /* 只读挂载等场景忽略 */ }
    CACHE.set(fp, db);
  }
  return db;
}
function close() { for (const db of CACHE.values()) { try { db.close(); } catch (e) { /* 已关 */ } } CACHE.clear(); }

function sha(s, n) { return crypto.createHash('sha256').update(String(s == null ? '' : s), 'utf8').digest('hex').slice(0, n || 16); }

function rowToEntry(r) {
  let gaps = [];
  try { gaps = JSON.parse(r.gaps || '[]'); } catch (e) { gaps = []; }
  let crs = null;
  if (r.crs) { try { crs = JSON.parse(r.crs); } catch (e) { crs = null; } }
  return {
    sid: r.sid, id: r.id, fp: r.fp, channel: r.channel, convId: r.conv_id, convName: r.conv_name || '',
    needReply: !!r.need_reply, text: r.text, tone: r.tone || '', reason: r.reason || '', gaps: gaps,
    engine: r.engine || 'qodercli', viaSkill: r.via_skill || null, partial: !!r.partial,
    contextMsgs: r.context_msgs || 0, ms: r.ms || 0, at: r.at, copiedAt: r.copied_at || null,
    crs: crs, via: 'db'
  };
}

/* 记一条草稿。存储失败不得影响建议主链路：调用方包 try/catch，这里也兜一层返回 null */
function record(e, opts) {
  if (!e || !e.fp || typeof e.text !== 'string') return null;
  const db = open(opts);
  if (!db) return null;
  const at = Number(e.at) || Date.now();
  const sid = sha(e.fp + '|' + at, 16);
  try {
    db.prepare('INSERT INTO suggest(sid,id,fp,channel,conv_id,conv_name,need_reply,text,tone,reason,gaps,engine,via_skill,partial,context_msgs,ms,at,copied_at,crs)'
      + ' VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
      sid, String(e.id || ''), String(e.fp), String(e.channel || ''), String(e.convId || ''), String(e.convName || ''),
      e.needReply ? 1 : 0, e.text, String(e.tone || ''), String(e.reason || ''), JSON.stringify(Array.isArray(e.gaps) ? e.gaps : []),
      String(e.engine || 'qodercli'), e.viaSkill ? String(e.viaSkill) : null,
      e.partial ? 1 : 0, Number(e.contextMsgs) || 0, Number(e.ms) || 0, at, e.copiedAt ? Number(e.copiedAt) : null,
      e.crs && typeof e.crs === 'object' ? JSON.stringify(e.crs) : null);
    prune(opts);
    return sid;
  } catch (err) {
    return null;
  }
}

function latestForFp(fp, opts) {
  const db = open(Object.assign({ readOnly: true }, opts));
  if (!db) return null;
  try {
    const r = db.prepare('SELECT * FROM suggest WHERE fp=? ORDER BY at DESC LIMIT 1').get(String(fp));
    return r ? rowToEntry(r) : null;
  } catch (e) { return null; }
}
/* 批量问「这些会话有没有存过草稿」：候选清单据此标 draft，页面不再说「需重新生成」 */
function hasDrafts(fps, opts) {
  const out = {};
  const db = open(Object.assign({ readOnly: true }, opts));
  if (!db || !Array.isArray(fps) || !fps.length) return out;
  try {
    const marks = fps.map(() => '?').join(',');
    for (const r of db.prepare('SELECT DISTINCT fp FROM suggest WHERE fp IN (' + marks + ')').all(...fps.map(String))) out[r.fp] = true;
  } catch (e) { /* 库坏时当没有草稿 */ }
  return out;
}
function list(o, opts) {
  const q = o || {};
  const db = open(Object.assign({ readOnly: true }, opts));
  if (!db) return { rows: [], total: 0 };
  const where = [];
  const args = [];
  if (q.channel) { where.push('channel=?'); args.push(String(q.channel)); }
  if (q.fp) { where.push('fp=?'); args.push(String(q.fp)); }
  if (q.id) { where.push('id=?'); args.push(String(q.id)); }
  const w = where.length ? ' WHERE ' + where.join(' AND ') : '';
  let total = 0;
  try { total = db.prepare('SELECT COUNT(*) AS n FROM suggest' + w).get(...args).n; } catch (e) { total = 0; }
  const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 500);
  const offset = Math.max(Number(q.offset) || 0, 0);
  let rows = [];
  try {
    rows = db.prepare('SELECT * FROM suggest' + w + ' ORDER BY at DESC LIMIT ? OFFSET ?').all(...args, limit, offset).map(rowToEntry);
  } catch (e) { rows = []; }
  return { rows: rows, total: total, limit: limit, offset: offset };
}
function markCopied(fp, atMs, opts) {
  const db = open(opts);
  if (!db) return false;
  try {
    db.prepare('UPDATE suggest SET copied_at=? WHERE sid=(SELECT sid FROM suggest WHERE fp=? ORDER BY at DESC LIMIT 1)')
      .run(Number(atMs) || Date.now(), String(fp));
    return true;
  } catch (e) { return false; }
}
function prune(opts) {
  const db = open(opts);
  if (!db) return 0;
  const max = ((opts || {}).maxRows) || DEF.maxRows;
  let cut = 0;
  /* 不在 DELETE 的子查询里用 LIMIT（SQLite 未必开 UPDATE_DELETE_LIMIT）：先取保留集再参数化删。
   * triage 的主键是会话指纹 fp（同一对话只留最新判定），另两张是 sid。 */
  for (const [table, pk] of Object.entries(PKS)) {
    try {
      const n = db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n;
      if (n <= max) continue;
      const keep = new Set(db.prepare('SELECT ' + pk + ' FROM ' + table + ' ORDER BY at DESC LIMIT ?').all(max).map(r => r[pk]));
      const del = db.prepare('SELECT ' + pk + ' FROM ' + table).all().filter(r => !keep.has(r[pk])).map(r => r[pk]);
      if (!del.length) continue;
      db.prepare('DELETE FROM ' + table + ' WHERE ' + pk + ' IN (' + del.map(() => '?').join(',') + ')').run(...del);
      cut += del.length;
    } catch (e) { /* 单表裁不动不影响另一张 */ }
  }
  return cut;
}

/* ---------------- 发送审计（钉钉真发送） ----------------
 * 与建议草稿同库同口径：OW_HOME 内 0600、仓库外、上限 maxRows 行。
 * 存的是「实际发出去的那一段正文 + 结果」，失败也记（只记错误码，不记 dws 的错误原文，
 * 免得把可能含正文回显的报文落盘）。shim v1.0.52 没有幂等键，这张表就是重复发送的唯一凭据。 */
function rowToSend(r) {
  return {
    sid: r.sid, id: r.id, fp: r.fp, channel: r.channel, convId: r.conv_id, convName: r.conv_name || '',
    text: r.text, ok: !!r.ok, code: r.code || '', messageId: r.message_id || '', delivery: r.delivery || '',
    idem: r.idem || '', ms: r.ms || 0, at: r.at
  };
}
function recordSend(e, opts) {
  if (!e || !e.fp || typeof e.text !== 'string') return null;
  const db = open(opts);
  if (!db) return null;
  const at = Number(e.at) || Date.now();
  const sid = sha('send|' + e.fp + '|' + at, 16);
  try {
    db.prepare('INSERT INTO send(sid,id,fp,channel,conv_id,conv_name,text,ok,code,message_id,delivery,idem,ms,at)'
      + ' VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
      sid, String(e.id || ''), String(e.fp), String(e.channel || ''), String(e.convId || ''), String(e.convName || ''),
      e.text, e.ok ? 1 : 0, String(e.code || ''), String(e.messageId || ''), String(e.delivery || ''),
      String(e.idem || ''), Number(e.ms) || 0, at);
    prune(opts);
    return sid;
  } catch (err) {
    return null;
  }
}
/* 同一会话指纹上最近一次成功发送：发送前的重复挡轮就靠它（对话一推进 fp 变，挡轮自然解除） */
function lastOkSendForFp(fp, opts) {
  const db = open(Object.assign({ readOnly: true }, opts));
  if (!db) return null;
  try {
    const r = db.prepare('SELECT * FROM send WHERE fp=? AND ok=1 ORDER BY at DESC LIMIT 1').get(String(fp));
    return r ? rowToSend(r) : null;
  } catch (e) { return null; }
}
function listSends(o, opts) {
  const q = o || {};
  const db = open(Object.assign({ readOnly: true }, opts));
  if (!db) return { rows: [], total: 0 };
  const where = [];
  const args = [];
  if (q.channel) { where.push('channel=?'); args.push(String(q.channel)); }
  if (q.fp) { where.push('fp=?'); args.push(String(q.fp)); }
  if (q.id) { where.push('id=?'); args.push(String(q.id)); }
  const w = where.length ? ' WHERE ' + where.join(' AND ') : '';
  let total = 0;
  try { total = db.prepare('SELECT COUNT(*) AS n FROM send' + w).get(...args).n; } catch (e) { total = 0; }
  const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 500);
  const offset = Math.max(Number(q.offset) || 0, 0);
  let rows = [];
  try {
    rows = db.prepare('SELECT * FROM send' + w + ' ORDER BY at DESC LIMIT ? OFFSET ?').all(...args, limit, offset).map(rowToSend);
  } catch (e) { rows = []; }
  return { rows: rows, total: total, limit: limit, offset: offset };
}
function sendStats(opts) {
  const db = open(Object.assign({ readOnly: true }, opts));
  if (!db) return { rows: 0, ok: 0, failed: 0, convs: 0 };
  let rows = 0, ok = 0, failed = 0, convs = 0;
  try {
    rows = db.prepare('SELECT COUNT(*) AS n FROM send').get().n;
    ok = db.prepare('SELECT COUNT(*) AS n FROM send WHERE ok=1').get().n;
    failed = db.prepare('SELECT COUNT(*) AS n FROM send WHERE ok=0').get().n;
    convs = db.prepare('SELECT COUNT(DISTINCT fp) AS n FROM send WHERE ok=1').get().n;
  } catch (e) { /* 空库 */ }
  return { rows: rows, ok: ok, failed: failed, convs: convs, file: dbFile(opts), maxRows: DEF.maxRows };
}
function stats(opts) {
  const db = open(Object.assign({ readOnly: true }, opts));
  if (!db) return { rows: 0, convs: 0, copied: 0, file: dbFile(opts), bytes: 0 };
  let rows = 0, convs = 0, copied = 0;
  try {
    rows = db.prepare('SELECT COUNT(*) AS n FROM suggest').get().n;
    convs = db.prepare('SELECT COUNT(DISTINCT fp) AS n FROM suggest').get().n;
    copied = db.prepare('SELECT COUNT(*) AS n FROM suggest WHERE copied_at IS NOT NULL').get().n;
  } catch (e) { /* 空库 */ }
  let bytes = 0;
  try { bytes = fs.statSync(dbFile(opts)).size; } catch (e) { bytes = 0; }
  return { rows: rows, convs: convs, copied: copied, file: dbFile(opts), bytes: bytes, maxRows: DEF.maxRows };
}

/* ---------------- 当日任务项判定（scripts/lib/reply/triage.js 写、驾驶舱读） ----------------
 * 与草稿同库同口径：OW_HOME 内 0600、仓库外。存的是**判定结论**（归属桶 / 任务标题 /
 * 一句话理由 / 建议接手人），对话正文与渲染后的 prompt 一律不进库。
 * 主键是会话指纹 fp：对话一推进 fp 就变，旧判定自然作废、新判定另起一行；
 * 同一 fp 重判时**保留人工状态位**（已完成/已忽略是人对这条任务的处理结论，不因模型重跑而丢）。 */
const TRIAGE_STATES = ['todo', 'done', 'ignored'];
const TRIAGE_COLS = 'fp,id,channel,conv_id,conv_name,day,bucket,title,reason,owner,owner_via,confidence,rule_only,engine,msgs,ms,at,state,state_at';

function rowToTriage(r) {
  return {
    fp: r.fp, id: r.id, channel: r.channel, convId: r.conv_id, convName: r.conv_name || '',
    day: r.day || '', bucket: r.bucket, title: r.title || '', reason: r.reason || '',
    owner: r.owner || '', ownerVia: r.owner_via || '', confidence: r.confidence || '',
    ruleOnly: !!r.rule_only, engine: r.engine || '', msgs: r.msgs || 0, ms: r.ms || 0,
    at: r.at, state: r.state || 'todo', stateAt: r.state_at || null
  };
}
/* 记一次判定；已有同 fp 的行则覆写结论、保留 state / state_at。存储失败不得影响主链路，返回 null */
function recordTriage(e, opts) {
  if (!e || !e.fp || !e.bucket) return null;
  const db = open(opts);
  if (!db) return null;
  const at = Number(e.at) || Date.now();
  const prev = triageForFp(e.fp, opts);
  const state = TRIAGE_STATES.indexOf(String(e.state || '')) >= 0 ? String(e.state) : (prev ? prev.state : 'todo');
  const stateAt = prev ? prev.stateAt : (state === 'todo' ? null : at);
  const row = {
    fp: String(e.fp), id: String(e.id || ''), channel: String(e.channel || ''), convId: String(e.convId || ''),
    convName: String(e.convName || '').slice(0, 120), day: String(e.day || ''), bucket: String(e.bucket),
    title: String(e.title || '').slice(0, 60), reason: String(e.reason || '').slice(0, 160),
    owner: String(e.owner || '').slice(0, 40), ownerVia: String(e.ownerVia || '').slice(0, 24),
    confidence: String(e.confidence || '').slice(0, 12), ruleOnly: e.ruleOnly ? 1 : 0,
    engine: String(e.engine || '').slice(0, 24), msgs: Number(e.msgs) || 0, ms: Number(e.ms) || 0,
    at: at, state: state, stateAt: stateAt
  };
  try {
    if (prev) {
      db.prepare('UPDATE triage SET id=?,channel=?,conv_id=?,conv_name=?,day=?,bucket=?,title=?,reason=?,'
        + 'owner=?,owner_via=?,confidence=?,rule_only=?,engine=?,msgs=?,ms=?,at=? WHERE fp=?').run(
        row.id, row.channel, row.convId, row.convName, row.day, row.bucket, row.title, row.reason,
        row.owner, row.ownerVia, row.confidence, row.ruleOnly, row.engine, row.msgs, row.ms, row.at, row.fp);
    } else {
      db.prepare('INSERT INTO triage(' + TRIAGE_COLS + ') VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
        row.fp, row.id, row.channel, row.convId, row.convName, row.day, row.bucket, row.title, row.reason,
        row.owner, row.ownerVia, row.confidence, row.ruleOnly, row.engine, row.msgs, row.ms, row.at, row.state, row.stateAt);
    }
    prune(opts);
    return row.fp;
  } catch (err) {
    return null;
  }
}
function triageForFp(fp, opts) {
  const db = open(Object.assign({ readOnly: true }, opts));
  if (!db) return null;
  try {
    const r = db.prepare('SELECT * FROM triage WHERE fp=?').get(String(fp));
    return r ? rowToTriage(r) : null;
  } catch (e) { return null; }
}
/* 批量取判定：任务视图据此把候选清单与结论对齐（一次查询，不逐条打库） */
function triageForFps(fps, opts) {
  const out = {};
  const db = open(Object.assign({ readOnly: true }, opts));
  if (!db || !Array.isArray(fps) || !fps.length) return out;
  try {
    const marks = fps.map(() => '?').join(',');
    for (const r of db.prepare('SELECT * FROM triage WHERE fp IN (' + marks + ')').all(...fps.map(String))) {
      const t = rowToTriage(r);
      out[t.fp] = t;
    }
  } catch (e) { /* 库坏时当没有判定 */ }
  return out;
}
/* 人工状态位：done（已处理）/ ignored（不用管）/ todo（放回任务列）。只认已存在的 fp */
function setTriageState(fp, state, opts) {
  const db = open(opts);
  if (!db) return { ok: false, code: 'no_store', note: '本机判定库不可用' };
  if (TRIAGE_STATES.indexOf(String(state)) < 0) return { ok: false, code: 'bad_state', note: 'state 只支持 todo / done / ignored' };
  try {
    const at = Date.now();
    const r = db.prepare('UPDATE triage SET state=?, state_at=? WHERE fp=?')
      .run(String(state), state === 'todo' ? null : at, String(fp));
    if (!r || !r.changes) return { ok: false, code: 'not_found', note: '该任务不存在或已过期' };
    return { ok: true, fp: String(fp), state: String(state), stateAt: state === 'todo' ? null : at };
  } catch (e) {
    return { ok: false, code: 'store_error', note: '写入判定库失败' };
  }
}
function listTriage(o, opts) {
  const q = o || {};
  const db = open(Object.assign({ readOnly: true }, opts));
  if (!db) return { rows: [], total: 0 };
  const where = [];
  const args = [];
  if (q.day) { where.push('day=?'); args.push(String(q.day)); }
  if (q.bucket) { where.push('bucket=?'); args.push(String(q.bucket)); }
  if (q.state) { where.push('state=?'); args.push(String(q.state)); }
  const w = where.length ? ' WHERE ' + where.join(' AND ') : '';
  let total = 0;
  try { total = db.prepare('SELECT COUNT(*) AS n FROM triage' + w).get(...args).n; } catch (e) { total = 0; }
  const limit = Math.min(Math.max(Number(q.limit) || 100, 1), 500);
  let rows = [];
  try {
    rows = db.prepare('SELECT * FROM triage' + w + ' ORDER BY at DESC LIMIT ?').all(...args, limit).map(rowToTriage);
  } catch (e) { rows = []; }
  return { rows: rows, total: total, limit: limit };
}
function triageStats(opts) {
  const db = open(Object.assign({ readOnly: true }, opts));
  if (!db) return { rows: 0, buckets: {}, file: dbFile(opts) };
  const buckets = {};
  let rows = 0;
  try {
    rows = db.prepare('SELECT COUNT(*) AS n FROM triage').get().n;
    for (const r of db.prepare('SELECT bucket, COUNT(*) AS n FROM triage GROUP BY bucket').all()) buckets[r.bucket] = r.n;
  } catch (e) { /* 空库 */ }
  return { rows: rows, buckets: buckets, file: dbFile(opts), maxRows: DEF.maxRows };
}

/* ---------------- 回复工作流分类（lib/reply/workflow.js） ----------------
 * 与 triage 同口径：主键 fp、对话推进即覆写、只存结论（命中类别 / 来源 / 置信度 / 一句话依据），
 * 对话正文与渲染后的 prompt 一律不进库。分类结果决定生成建议时用哪套提示词与上下文，
 * 所以必须跨桥重启留得住——放进程内 LRU 会在每次重启后重烧一遍模型。 */
const WFLOW_VIA = ['rule', 'model', 'manual', 'default'];
const WFLOW_COLS = 'fp,id,channel,conv_id,conv_name,wf,wf_name,via,confidence,reason,engine,msgs,ms,at,manual';

function rowToWflow(r) {
  return {
    fp: r.fp, id: r.id, channel: r.channel, convId: r.conv_id, convName: r.conv_name || '',
    wf: r.wf, wfName: r.wf_name || '', via: r.via || 'model', confidence: r.confidence || '',
    reason: r.reason || '', engine: r.engine || '', msgs: r.msgs || 0, ms: r.ms || 0,
    at: r.at, manual: !!r.manual
  };
}
/* 记一次分类；同 fp 已有行则整行覆写（结论随对话推进而变，不留历史）。失败返回 null，不挡主链路 */
function recordWflow(e, opts) {
  if (!e || !e.fp || !e.wf) return null;
  const db = open(opts);
  if (!db) return null;
  const at = Number(e.at) || Date.now();
  const via = WFLOW_VIA.indexOf(String(e.via || '')) >= 0 ? String(e.via) : 'model';
  const row = {
    fp: String(e.fp), id: String(e.id || ''), channel: String(e.channel || ''), convId: String(e.convId || ''),
    convName: String(e.convName || '').slice(0, 120), wf: String(e.wf).slice(0, 32),
    wfName: String(e.wfName || '').slice(0, 40), via: via,
    confidence: String(e.confidence || '').slice(0, 12), reason: String(e.reason || '').slice(0, 160),
    engine: String(e.engine || '').slice(0, 24), msgs: Number(e.msgs) || 0, ms: Number(e.ms) || 0,
    at: at, manual: via === 'manual' ? 1 : 0
  };
  try {
    db.prepare('INSERT INTO wflow(' + WFLOW_COLS + ') VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
      + ' ON CONFLICT(fp) DO UPDATE SET id=excluded.id,channel=excluded.channel,conv_id=excluded.conv_id,'
      + 'conv_name=excluded.conv_name,wf=excluded.wf,wf_name=excluded.wf_name,via=excluded.via,'
      + 'confidence=excluded.confidence,reason=excluded.reason,engine=excluded.engine,msgs=excluded.msgs,'
      + 'ms=excluded.ms,at=excluded.at,manual=excluded.manual').run(
      row.fp, row.id, row.channel, row.convId, row.convName, row.wf, row.wfName, row.via,
      row.confidence, row.reason, row.engine, row.msgs, row.ms, row.at, row.manual);
    prune(opts);
    return row.fp;
  } catch (err) {
    return null;
  }
}
function wflowForFp(fp, opts) {
  const db = open(Object.assign({ readOnly: true }, opts));
  if (!db) return null;
  try {
    const r = db.prepare('SELECT * FROM wflow WHERE fp=?').get(String(fp));
    return r ? rowToWflow(r) : null;
  } catch (e) { return null; }
}
/* 批量取分类：候选清单据此打分类标签（一次查询，不逐条打库） */
function wflowForFps(fps, opts) {
  const out = {};
  const db = open(Object.assign({ readOnly: true }, opts));
  if (!db || !Array.isArray(fps) || !fps.length) return out;
  try {
    const marks = fps.map(() => '?').join(',');
    for (const r of db.prepare('SELECT * FROM wflow WHERE fp IN (' + marks + ')').all(...fps.map(String))) {
      const w = rowToWflow(r);
      out[w.fp] = w;
    }
  } catch (e) { /* 库坏时当没有分类 */ }
  return out;
}
function listWflow(o, opts) {
  const q = o || {};
  const db = open(Object.assign({ readOnly: true }, opts));
  if (!db) return { rows: [], total: 0 };
  const where = [];
  const args = [];
  if (q.wf) { where.push('wf=?'); args.push(String(q.wf)); }
  if (q.channel) { where.push('channel=?'); args.push(String(q.channel)); }
  if (q.via) { where.push('via=?'); args.push(String(q.via)); }
  const w = where.length ? ' WHERE ' + where.join(' AND ') : '';
  let total = 0;
  try { total = db.prepare('SELECT COUNT(*) AS n FROM wflow' + w).get(...args).n; } catch (e) { total = 0; }
  const limit = Math.min(Math.max(Number(q.limit) || 100, 1), 500);
  let rows = [];
  try {
    rows = db.prepare('SELECT * FROM wflow' + w + ' ORDER BY at DESC LIMIT ?').all(...args, limit).map(rowToWflow);
  } catch (e) { rows = []; }
  return { rows: rows, total: total, limit: limit };
}
/* 每类命中数：配置页据此显示「这条分类最近真的被用上了吗」，也用于发现新分类时的样本挑选 */
function wflowStats(opts) {
  const db = open(Object.assign({ readOnly: true }, opts));
  if (!db) return { rows: 0, wfs: {}, via: {}, file: dbFile(opts) };
  const wfs = {}, via = {};
  let rows = 0;
  try {
    rows = db.prepare('SELECT COUNT(*) AS n FROM wflow').get().n;
    for (const r of db.prepare('SELECT wf, COUNT(*) AS n FROM wflow GROUP BY wf').all()) wfs[r.wf] = r.n;
    for (const r of db.prepare('SELECT via, COUNT(*) AS n FROM wflow GROUP BY via').all()) via[r.via] = r.n;
  } catch (e) { /* 空库 */ }
  return { rows: rows, wfs: wfs, via: via, file: dbFile(opts), maxRows: DEF.maxRows };
}

module.exports = {
  open, close, record, latestForFp, hasDrafts, list, markCopied, prune, stats,
  recordSend, lastOkSendForFp, listSends, sendStats, rowToSend,
  recordTriage, triageForFp, triageForFps, setTriageState, listTriage, triageStats, rowToTriage,
  recordWflow, wflowForFp, wflowForFps, listWflow, wflowStats, rowToWflow, WFLOW_COLS, WFLOW_VIA,
  dbFile, rowToEntry, DEF, PKS, TRIAGE_STATES
};
