'use strict';
/*
 * Open Workbench · Waker 本机绑定库（node:sqlite，0600）
 *
 * 两份数据：
 *   · 绑定：会话 ↔ Waker、模式/触发/启停、游标与会话续接；
 *   · 回复明细：每次拟稿/发送/拦截/人工处理一行，含问答内容与动作时间线，供本人审计。
 *
 * 口径：明细只在本机库 ~/.open-workbench/waker.db（0600），不上传、不进日志；
 * 页面接口不回传消息哈希；绑定删除不清明细，审计记录按原样保留。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS binding(
  chat_id TEXT PRIMARY KEY,
  chat_name TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT '',
  waker_agent_id TEXT NOT NULL,
  waker_name TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT 'draft',
  trigger TEXT NOT NULL DEFAULT 'at',
  enabled INTEGER NOT NULL DEFAULT 1,
  auto INTEGER NOT NULL DEFAULT 0,
  session_id TEXT NOT NULL DEFAULT '',
  last_sequence INTEGER NOT NULL DEFAULT 0,
  cursor_ts INTEGER NOT NULL DEFAULT 0,
  last_run_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS run(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  binding_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  chat_name TEXT,
  kind TEXT,
  waker_agent_id TEXT NOT NULL,
  msg_hash TEXT NOT NULL,
  state TEXT NOT NULL,
  origin TEXT,
  trigger TEXT,
  inbound_text TEXT,
  context_json TEXT,
  draft_text TEXT,
  final_text TEXT,
  guard_status TEXT,
  guard_reason TEXT,
  guard_tags TEXT,
  sender TEXT,
  error_code TEXT,
  latency_ms INTEGER,
  session_id TEXT,
  resolution TEXT,
  resolution_note TEXT,
  resolved_at INTEGER,
  resolved_by TEXT,
  resend_of INTEGER,
  resend_key TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER,
  UNIQUE(binding_id, msg_hash)
);
CREATE INDEX IF NOT EXISTS idx_run_binding ON run(binding_id, created_at);
CREATE INDEX IF NOT EXISTS idx_run_chat ON run(chat_id, created_at);
CREATE INDEX IF NOT EXISTS idx_run_state ON run(state, created_at);
CREATE TABLE IF NOT EXISTS alert(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  binding_id TEXT NOT NULL DEFAULT '',
  chat_id TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL,
  note TEXT,
  resolved_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_alert_chat ON alert(chat_id, kind, created_at);
CREATE TABLE IF NOT EXISTS run_event(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT '',
  note TEXT,
  payload TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_run_event ON run_event(run_id, created_at);
`;

/* 旧库补列：新库由 SCHEMA 一次建好，旧库逐列 ALTER */
const RUN_COLUMNS = {
  chat_name: 'TEXT',
  kind: 'TEXT',
  origin: 'TEXT',
  trigger: 'TEXT',
  inbound_text: 'TEXT',
  context_json: 'TEXT',
  draft_text: 'TEXT',
  final_text: 'TEXT',
  guard_status: 'TEXT',
  guard_reason: 'TEXT',
  guard_tags: 'TEXT',
  sender: 'TEXT',
  resolution: 'TEXT',
  resolution_note: 'TEXT',
  resolved_at: 'INTEGER',
  resolved_by: 'TEXT',
  resend_of: 'INTEGER',
  resend_key: 'TEXT',
  updated_at: 'INTEGER'
};

function jsonOf(v) {
  if (v == null) return null;
  if (typeof v === 'string') return v;
  try { return JSON.stringify(v); } catch (e) { return null; }
}
function parseJson(s, fallback) {
  if (s == null || s === '') return fallback;
  if (typeof s !== 'string') return s;
  try { const j = JSON.parse(s); return j == null ? fallback : j; } catch (e) { return fallback; }
}
function str(v, max) {
  if (v == null) return '';
  const s = String(v);
  return max ? s.slice(0, max) : s;
}

function migrate(db) {
  const cols = new Set(db.prepare('PRAGMA table_info(run)').all().map(c => c.name));
  for (const name of Object.keys(RUN_COLUMNS)) {
    if (cols.has(name)) continue;
    db.exec('ALTER TABLE run ADD COLUMN ' + name + ' ' + RUN_COLUMNS[name]);
  }
  const bcols = new Set(db.prepare('PRAGMA table_info(binding)').all().map(c => c.name));
  if (!bcols.has('auto')) db.exec('ALTER TABLE binding ADD COLUMN auto INTEGER NOT NULL DEFAULT 0');
}

function open(opts) {
  const o = opts || {};
  const { DatabaseSync } = require('node:sqlite');   /* Node ≥ 22.5；缺点由上层给可读提示 */
  const home = o.home || process.env.OW_HOME || path.join(os.homedir(), '.open-workbench');
  const file = o.file || path.join(home, 'waker.db');
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  if (file !== ':memory:') { try { fs.chmodSync(file, 0o600); } catch (e) { /* 文件系统不支持就算了 */ } }
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(SCHEMA);
  migrate(db);

  function all(sql, args) { try { return db.prepare(sql).all(...(args || [])); } catch (e) { return []; } }
  function one(sql, args) { const rows = all(sql, args); return rows[0] || null; }
  function run(sql, args) { return db.prepare(sql).run(...(args || [])); }
  function nowMs() { return Date.now(); }

  function mapBinding(r) {
    if (!r) return null;
    return {
      chatId: r.chat_id, chatName: r.chat_name || '', kind: r.kind || '',
      wakerAgentId: r.waker_agent_id, wakerName: r.waker_name || '',
      mode: r.mode || 'draft', trigger: r.trigger || 'at',
      enabled: !!r.enabled, auto: !!r.auto,
      sessionId: r.session_id || '', lastSequence: Number(r.last_sequence) || 0,
      cursorTs: Number(r.cursor_ts) || 0, lastRunAt: Number(r.last_run_at) || 0,
      createdAt: Number(r.created_at) || 0, updatedAt: Number(r.updated_at) || 0
    };
  }

  function upsertBinding(d) {
    const n = Number(d.now) || nowMs();
    const prev = one('SELECT * FROM binding WHERE chat_id = ?', [String(d.chatId)]);
    const sameWaker = prev && prev.waker_agent_id === String(d.wakerAgentId || '');
    const mode = d.mode === 'auto' ? 'auto' : (d.mode === 'draft' ? 'draft' : (prev ? prev.mode : 'draft'));
    const trigger = d.trigger === 'all' ? 'all' : (d.trigger === 'at' ? 'at' : (prev ? prev.trigger : 'at'));
    const enabled = d.enabled == null ? (prev ? !!prev.enabled : true) : d.enabled !== false;
    const auto = typeof d.auto === 'boolean' ? (d.auto ? 1 : 0) : (prev ? Number(prev.auto) || 0 : 0);
    /* 游标只由 markSeen 推进：改绑/改模式不能把历史消息当成新消息 */
    const cursorTs = prev ? Number(prev.cursor_ts) || 0 : (d.cursorTs != null ? Number(d.cursorTs) || 0 : 0);
    run(`INSERT INTO binding(chat_id,chat_name,kind,waker_agent_id,waker_name,mode,trigger,enabled,auto,
          session_id,last_sequence,cursor_ts,last_run_at,created_at,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(chat_id) DO UPDATE SET
           chat_name=excluded.chat_name, kind=excluded.kind,
           waker_agent_id=excluded.waker_agent_id, waker_name=excluded.waker_name,
           mode=excluded.mode, trigger=excluded.trigger, enabled=excluded.enabled, auto=excluded.auto,
           session_id=excluded.session_id, last_sequence=excluded.last_sequence,
           cursor_ts=excluded.cursor_ts, last_run_at=excluded.last_run_at, updated_at=excluded.updated_at`,
    [
      String(d.chatId), str(d.chatName), str(d.kind), String(d.wakerAgentId || ''), str(d.wakerName),
      mode, trigger, enabled ? 1 : 0, auto,
      sameWaker ? (prev.session_id || '') : '', sameWaker ? Number(prev.last_sequence) || 0 : 0,
      cursorTs, prev ? Number(prev.last_run_at) || 0 : 0, prev ? Number(prev.created_at) || n : n, n
    ]);
    return mapBinding(one('SELECT * FROM binding WHERE chat_id = ?', [String(d.chatId)]));
  }

  function getBinding(chatId) { return mapBinding(one('SELECT * FROM binding WHERE chat_id = ?', [String(chatId)])); }

  function listBindings(opts) {
    const o2 = opts || {};
    const sql = 'SELECT * FROM binding' + (o2.enabledOnly ? ' WHERE enabled = 1' : '') + ' ORDER BY auto DESC, updated_at DESC';
    return all(sql).map(mapBinding);
  }

  function setEnabled(chatId, enabled) {
    run('UPDATE binding SET enabled = ?, updated_at = ? WHERE chat_id = ?', [enabled ? 1 : 0, nowMs(), String(chatId)]);
    return getBinding(chatId);
  }
  function setAuto(chatId, auto) {
    run('UPDATE binding SET auto = ?, updated_at = ? WHERE chat_id = ?', [auto ? 1 : 0, nowMs(), String(chatId)]);
    return getBinding(chatId);
  }
  function deleteBinding(chatId) {
    run('DELETE FROM binding WHERE chat_id = ?', [String(chatId)]);
  }
  function markSeen(chatId, d) {
    const x = d || {};
    run(`UPDATE binding SET session_id = ?, last_sequence = ?, cursor_ts = ?, last_run_at = ?, updated_at = ?
         WHERE chat_id = ?`,
    [str(x.sessionId), Number(x.lastSequence) || 0, Number(x.cursorTs) || 0, Number(x.lastRunAt) || nowMs(), nowMs(), String(chatId)]);
    return getBinding(chatId);
  }

  /* ---------------- 回复明细 ---------------- */

  function mapRun(r) {
    if (!r) return null;
    const chatId = String(r.chat_id || '');
    return {
      id: Number(r.id) || 0,
      bindingId: String(r.binding_id || ''),
      chatId: chatId,
      chatHash: crypto.createHash('sha256').update(chatId, 'utf8').digest('hex').slice(0, 10),
      chatName: String(r.chat_name || ''),
      kind: String(r.kind || ''),
      wakerAgentId: String(r.waker_agent_id || ''),
      sessionId: String(r.session_id || ''),
      state: String(r.state || ''),
      origin: String(r.origin || ''),
      trigger: String(r.trigger || ''),
      question: String(r.inbound_text || ''),
      inboundText: String(r.inbound_text || ''),
      context: parseJson(r.context_json, []),
      reply: String(r.draft_text || ''),
      draftText: String(r.draft_text || ''),
      finalText: String(r.final_text || ''),
      guardStatus: String(r.guard_status || ''),
      guardReason: String(r.guard_reason || ''),
      guardTags: parseJson(r.guard_tags, []),
      sender: String(r.sender || ''),
      errorCode: String(r.error_code || ''),
      latencyMs: Number(r.latency_ms) || 0,
      resolution: String(r.resolution || 'none'),
      resolutionNote: String(r.resolution_note || ''),
      resolvedAt: Number(r.resolved_at) || 0,
      resolvedBy: String(r.resolved_by || ''),
      resendOf: Number(r.resend_of) || 0,
      resendKey: String(r.resend_key || ''),
      createdAt: Number(r.created_at) || 0,
      updatedAt: Number(r.updated_at) || Number(r.created_at) || 0
    };
  }

  function recordRun(d) {
    const x = d || {};
    const at = Number(x.at) || nowMs();
    const bindingId = String(x.bindingId || x.chatId || '');
    const chatId = String(x.chatId || bindingId);
    const msgHash = String(x.msgHash || '');
    if (!bindingId || !msgHash) return 0;
    const state = String(x.state || 'error');
    run(`INSERT INTO run(binding_id,chat_id,chat_name,kind,waker_agent_id,msg_hash,state,origin,trigger,
        inbound_text,context_json,draft_text,final_text,guard_status,guard_reason,guard_tags,sender,
        error_code,latency_ms,session_id,resolution,resolution_note,resolved_at,resolved_by,resend_of,resend_key,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(binding_id,msg_hash) DO UPDATE SET
          chat_id=excluded.chat_id,
          chat_name=COALESCE(excluded.chat_name, run.chat_name),
          kind=COALESCE(excluded.kind, run.kind),
          waker_agent_id=excluded.waker_agent_id,
          state=excluded.state,
          origin=excluded.origin,
          trigger=excluded.trigger,
          inbound_text=COALESCE(excluded.inbound_text, run.inbound_text),
          context_json=COALESCE(excluded.context_json, run.context_json),
          draft_text=COALESCE(excluded.draft_text, run.draft_text),
          final_text=COALESCE(excluded.final_text, run.final_text),
          guard_status=excluded.guard_status,
          guard_reason=COALESCE(excluded.guard_reason, run.guard_reason),
          guard_tags=excluded.guard_tags,
          sender=excluded.sender,
          error_code=excluded.error_code,
          latency_ms=excluded.latency_ms,
          session_id=excluded.session_id,
          resolution=COALESCE(excluded.resolution, run.resolution),
          resolution_note=COALESCE(excluded.resolution_note, run.resolution_note),
          resolved_at=COALESCE(excluded.resolved_at, run.resolved_at),
          resolved_by=COALESCE(excluded.resolved_by, run.resolved_by),
          resend_of=COALESCE(excluded.resend_of, run.resend_of),
          resend_key=COALESCE(excluded.resend_key, run.resend_key),
          updated_at=excluded.updated_at`,
    [
      bindingId, chatId,
      x.chatName != null ? str(x.chatName) : null,
      x.kind != null ? str(x.kind) : null,
      str(x.wakerAgentId), msgHash, state,
      x.origin != null ? str(x.origin, 20) : null,
      x.trigger != null ? str(x.trigger, 20) : null,
      x.inboundText != null ? str(x.inboundText) : null,
      jsonOf(x.context),
      x.draftText != null ? str(x.draftText) : null,
      x.finalText != null ? str(x.finalText) : null,
      x.guardStatus != null ? str(x.guardStatus, 20) : null,
      x.guardReason != null ? str(x.guardReason, 300) : null,
      jsonOf(x.guardTags),
      x.sender != null ? str(x.sender, 40) : null,
      x.errorCode != null ? str(x.errorCode, 40) : null,
      x.latencyMs != null ? Number(x.latencyMs) || 0 : null,
      x.sessionId != null ? str(x.sessionId) : null,
      x.resolution != null ? str(x.resolution, 40) : null,
      x.resolutionNote != null ? str(x.resolutionNote, 300) : null,
      x.resolvedAt != null ? Number(x.resolvedAt) || null : null,
      x.resolvedBy != null ? str(x.resolvedBy, 40) : null,
      x.resendOf != null ? Number(x.resendOf) || null : null,
      x.resendKey != null ? str(x.resendKey, 80) : null,
      at, Number(x.updatedAt) || at
    ]);
    /* UPSERT 更新时 lastInsertRowid 可能是连接上更早一次插入的旧 id，不能拿来挂事件 */
    const row = one('SELECT id FROM run WHERE binding_id = ? AND msg_hash = ?', [bindingId, msgHash]);
    return Number(row && row.id) || 0;
  }

  const RUN_FIELD = {
    state: 'state', origin: 'origin', trigger: 'trigger', chatName: 'chat_name', kind: 'kind',
    wakerAgentId: 'waker_agent_id', inboundText: 'inbound_text', context: 'context_json',
    draftText: 'draft_text', finalText: 'final_text', guardStatus: 'guard_status',
    guardReason: 'guard_reason', guardTags: 'guard_tags', sender: 'sender',
    errorCode: 'error_code', latencyMs: 'latency_ms', sessionId: 'session_id',
    resolution: 'resolution', resolutionNote: 'resolution_note', resolvedAt: 'resolved_at',
    resolvedBy: 'resolved_by', resendOf: 'resend_of', resendKey: 'resend_key'
  };

  function updateRun(id, patch) {
    const runId = Number(id) || 0;
    if (!runId) return null;
    const p = patch || {};
    const sets = [];
    const args = [];
    for (const k of Object.keys(RUN_FIELD)) {
      if (!Object.prototype.hasOwnProperty.call(p, k)) continue;
      let v = p[k];
      if (k === 'context' || k === 'guardTags') v = jsonOf(v);
      else if (k === 'latencyMs' || k === 'resolvedAt' || k === 'resendOf') v = v == null ? null : Number(v) || 0;
      else if (v != null) v = typeof v === 'string' ? str(v) : v;
      sets.push(RUN_FIELD[k] + ' = ?');
      args.push(v == null ? null : v);
    }
    if (!sets.length) return getRun(runId);
    sets.push('updated_at = ?');
    args.push(nowMs());
    args.push(runId);
    run('UPDATE run SET ' + sets.join(', ') + ' WHERE id = ?', args);
    return getRun(runId);
  }

  function getRun(id) { return mapRun(one('SELECT * FROM run WHERE id = ?', [Number(id) || 0])); }

  function getRunByHash(bindingId, msgHash) {
    return mapRun(one('SELECT * FROM run WHERE binding_id = ? AND msg_hash = ?', [String(bindingId), String(msgHash)]));
  }
  function hasDraft(chatId, msgHash) {
    return !!one("SELECT 1 AS x FROM run WHERE chat_id = ? AND msg_hash = ? AND state = 'draft'", [String(chatId), String(msgHash)]);
  }

  const VIEW_STATES = {
    draft: ['received', 'draft', 'drafting'],
    sent: ['sent'],
    blocked: ['intercepted', 'blocked'],
    failed: ['send_failed', 'error'],
    manual: ['manual_handled'],
    pending: ['received', 'draft', 'drafting', 'intercepted', 'blocked', 'send_failed', 'error']
  };

  function listRuns(limit, opts) {
    const o2 = opts || {};
    const n = Math.max(1, Math.min(Number(limit) || 30, 500));
    const where = [];
    const args = [];
    const view = String(o2.view || '');
    if (view && VIEW_STATES[view]) {
      where.push('state IN (' + VIEW_STATES[view].map(() => '?').join(',') + ')');
      for (const s of VIEW_STATES[view]) args.push(s);
    }
    if (o2.chatId) { where.push('chat_id = ?'); args.push(String(o2.chatId)); }
    const q = String(o2.q || '').trim();
    if (q) {
      where.push('(inbound_text LIKE ? OR draft_text LIKE ? OR final_text LIKE ? OR chat_name LIKE ?)');
      const like = '%' + q.replace(/[%_]/g, '') + '%';
      args.push(like, like, like, like);
    }
    const sql = 'SELECT * FROM run' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY COALESCE(updated_at, created_at) DESC, id DESC LIMIT ?';
    args.push(n);
    return all(sql, args).map(mapRun);
  }

  function addRunEvent(d) {
    const x = d || {};
    const runId = Number(x.runId) || 0;
    if (!runId) return null;
    const at = Number(x.at) || nowMs();
    const res = run('INSERT INTO run_event(run_id,action,actor,note,payload,created_at) VALUES(?,?,?,?,?,?)',
      [runId, str(x.action, 40) || 'note', str(x.actor, 40), x.note != null ? str(x.note, 300) : null, jsonOf(x.payload), at]);
    return { id: Number(res && res.lastInsertRowid) || 0, runId: runId };
  }

  function listRunEvents(runId, limit) {
    const n = Math.max(1, Math.min(Number(limit) || 60, 200));
    return all('SELECT * FROM run_event WHERE run_id = ? ORDER BY created_at ASC, id ASC LIMIT ?', [Number(runId) || 0, n])
      .map(r => ({
        id: Number(r.id) || 0, action: String(r.action || ''), actor: String(r.actor || ''),
        note: String(r.note || ''), payload: parseJson(r.payload, null),
        createdAt: Number(r.created_at) || 0
      }));
  }

  function addAlert(d) {
    const x = d || {};
    const chatId = String(x.chatId || '');
    if (chatId) {
      const open = one('SELECT id FROM alert WHERE chat_id = ? AND kind = ? AND resolved_at IS NULL', [chatId, str(x.kind, 40)]);
      if (open) return { id: Number(open.id), deduped: true };
    }
    const r = run('INSERT INTO alert(binding_id,chat_id,kind,note,created_at) VALUES(?,?,?,?,?)',
      [str(x.bindingId), chatId, str(x.kind, 40), x.note != null ? str(x.note, 300) : null, Number(x.at) || nowMs()]);
    return { id: Number(r && r.lastInsertRowid) || 0, deduped: false };
  }
  function listAlerts(limit) {
    return all('SELECT * FROM alert WHERE resolved_at IS NULL ORDER BY created_at DESC LIMIT ?', [Math.max(1, Math.min(Number(limit) || 30, 200))])
      .map(r => ({
        id: Number(r.id) || 0, bindingId: String(r.binding_id || ''), chatId: String(r.chat_id || ''),
        chatHash: crypto.createHash('sha256').update(String(r.chat_id || ''), 'utf8').digest('hex').slice(0, 10),
        kind: String(r.kind || ''), note: String(r.note || ''), createdAt: Number(r.created_at) || 0
      }));
  }
  function resolveAlert(id) { run('UPDATE alert SET resolved_at = ? WHERE id = ?', [nowMs(), Number(id) || 0]); }

  function sentStats(chatId, sinceMs) {
    const r = one("SELECT count(*) c, max(created_at) last FROM run WHERE chat_id = ? AND state = 'sent' AND created_at >= ?",
      [String(chatId), Number(sinceMs) || 0]);
    return { count: Number(r && r.c) || 0, lastAt: Number(r && r.last) || 0 };
  }
  function sentTotal(sinceMs) {
    const r = one("SELECT count(*) c FROM run WHERE state = 'sent' AND created_at >= ?", [Number(sinceMs) || 0]);
    return Number(r && r.c) || 0;
  }
  function lastRun(chatId) {
    const r = one('SELECT * FROM run WHERE chat_id = ? ORDER BY created_at DESC, id DESC LIMIT 1', [String(chatId)]);
    if (!r) return null;
    return { id: Number(r.id) || 0, state: String(r.state || ''), createdAt: Number(r.created_at) || 0 };
  }

  function counts() {
    const r = one(`SELECT count(*) total,
      SUM(CASE WHEN state IN ('draft','drafting') THEN 1 ELSE 0 END) drafts,
      SUM(CASE WHEN state='sent' THEN 1 ELSE 0 END) sent,
      SUM(CASE WHEN state='sent' AND COALESCE(origin,'')='auto' THEN 1 ELSE 0 END) sent_auto,
      SUM(CASE WHEN state='sent' AND COALESCE(origin,'')<>'auto' THEN 1 ELSE 0 END) sent_manual,
      SUM(CASE WHEN state='error' THEN 1 ELSE 0 END) errors,
      SUM(CASE WHEN state IN ('send_failed','error') THEN 1 ELSE 0 END) failed,
      SUM(CASE WHEN state IN ('intercepted','blocked') THEN 1 ELSE 0 END) blocked,
      SUM(CASE WHEN state='manual_handled' THEN 1 ELSE 0 END) handled
      FROM run`) || {};
    const a = one('SELECT count(*) c FROM alert WHERE resolved_at IS NULL') || {};
    const b = one('SELECT count(*) c FROM binding') || {};
    return {
      bindings: Number(b.c) || 0,
      drafts: Number(r.drafts) || 0,
      errors: Number(r.errors) || 0,
      sent: Number(r.sent) || 0,
      alerts: Number(a.c) || 0,
      total: Number(r.total) || 0,
      failed: Number(r.failed) || 0,
      blocked: Number(r.blocked) || 0,
      intercepted: Number(r.blocked) || 0,
      manualHandled: Number(r.handled) || 0,
      sentAuto: Number(r.sent_auto) || 0,
      sentManual: Number(r.sent_manual) || 0
    };
  }

  return {
    file: file, db: db,
    upsertBinding: upsertBinding, getBinding: getBinding, listBindings: listBindings,
    setEnabled: setEnabled, setAuto: setAuto, deleteBinding: deleteBinding, markSeen: markSeen,
    recordRun: recordRun, updateRun: updateRun, getRun: getRun, getRunByHash: getRunByHash, hasDraft: hasDraft,
    listRuns: listRuns, addRunEvent: addRunEvent, listRunEvents: listRunEvents,
    addAlert: addAlert, listAlerts: listAlerts, resolveAlert: resolveAlert,
    sentStats: sentStats, sentTotal: sentTotal, lastRun: lastRun, counts: counts,
    close: () => { try { db.close(); } catch (e) { /* 已关 */ } }
  };
}

module.exports = { open, SCHEMA };
