'use strict';
/*
 * Open Workbench · Waker 绑定库（node:sqlite，零依赖）
 *
 * 库文件在 OW_HOME（~/.open-workbench/waker.db，0600、仓库外）：
 *   binding  会话 ↔ QoderWake Waker 绑定；游标与 Waker 会话 ID 一起存
 *   run      每次问答复的元数据（状态/耗时/错误码/session），只存消息哈希，不存正文
 *
 * 口径：
 *   - 首次绑定把游标设为绑定时刻，不回灌历史消息；
 *   - 正文只在桥进程内存，草稿不落库、不进快照、不进日志；
 *   - Waker 变更清空会话与序号，游标保留（不重放已处理消息）。
 * 测试隔离：OW_WAKER_DB 可指到临时文件或 ':memory:'。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');

let DatabaseSync = null;
try { ({ DatabaseSync } = require('node:sqlite')); } catch (e) { /* Node < 22.5：绑定库不可用，桥仍可启动 */ }

const SCHEMA = `
CREATE TABLE IF NOT EXISTS binding(
  chat_id        TEXT PRIMARY KEY,
  chat_name      TEXT,
  kind           TEXT NOT NULL,
  waker_agent_id TEXT NOT NULL,
  waker_name     TEXT,
  mode           TEXT NOT NULL DEFAULT 'draft',
  trigger        TEXT NOT NULL DEFAULT 'at',
  enabled        INTEGER NOT NULL DEFAULT 1,
  session_id     TEXT,
  last_sequence  INTEGER NOT NULL DEFAULT 0,
  cursor_ts      INTEGER NOT NULL DEFAULT 0,
  last_run_at    INTEGER,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS run(
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  binding_id  TEXT NOT NULL,
  chat_id     TEXT NOT NULL,
  waker_agent_id TEXT NOT NULL,
  msg_hash    TEXT NOT NULL,
  state       TEXT NOT NULL,
  error_code  TEXT,
  latency_ms  INTEGER,
  session_id  TEXT,
  created_at  INTEGER NOT NULL,
  UNIQUE(binding_id, msg_hash)
);
CREATE INDEX IF NOT EXISTS idx_run_binding ON run(binding_id, created_at);
`;

function dbFile(opts) {
  const o = opts || {};
  if (o.file) return o.file;
  if (process.env.OW_WAKER_DB) return process.env.OW_WAKER_DB;
  return path.join(config.paths().home, 'waker.db');
}

function rowOut(r) {
  if (!r) return null;
  return {
    chatId: r.chat_id,
    chatName: r.chat_name || '',
    kind: r.kind,
    wakerAgentId: r.waker_agent_id,
    wakerName: r.waker_name || '',
    mode: r.mode,
    trigger: r.trigger,
    enabled: Number(r.enabled) !== 0,
    sessionId: r.session_id || '',
    lastSequence: Number(r.last_sequence) || 0,
    cursorTs: Number(r.cursor_ts) || 0,
    lastRunAt: Number(r.last_run_at) || 0,
    createdAt: Number(r.created_at) || 0,
    updatedAt: Number(r.updated_at) || 0
  };
}

function open(opts) {
  if (!DatabaseSync) throw new Error('当前 Node 不支持 node:sqlite');
  const fp = dbFile(opts);
  if (fp !== ':memory:') fs.mkdirSync(path.dirname(fp), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(fp);
  db.exec('PRAGMA busy_timeout=3000;');
  db.exec(SCHEMA);
  if (fp !== ':memory:') { try { fs.chmodSync(fp, 0o600); } catch (e) { /* 文件系统不支持时忽略 */ } }

  function all(sql, args) { try { return db.prepare(sql).all(...(args || [])); } catch (e) { return []; } }
  function one(sql, args) { try { return db.prepare(sql).get(...(args || [])); } catch (e) { return null; } }
  function run(sql, args) { return db.prepare(sql).run(...(args || [])); }

  function listBindings(filter) {
    const f = filter || {};
    const rows = f.enabledOnly
      ? all('select * from binding where enabled=1 order by updated_at desc')
      : all('select * from binding order by updated_at desc');
    return rows.map(rowOut);
  }
  function getBinding(chatId) {
    return rowOut(one('select * from binding where chat_id=?', [String(chatId || '')]));
  }
  function upsertBinding(b) {
    const now = Number(b.now) || Date.now();
    const prev = getBinding(b.chatId);
    if (!prev) {
      run(`insert into binding(chat_id,chat_name,kind,waker_agent_id,waker_name,mode,trigger,enabled,
             session_id,last_sequence,cursor_ts,last_run_at,created_at,updated_at)
           values(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [b.chatId, b.chatName || '', b.kind, b.wakerAgentId, b.wakerName || '', b.mode || 'draft', b.trigger || 'at',
        b.enabled === false ? 0 : 1, '', 0, Number(b.cursorTs) || 0, null, now, now]);
    } else {
      const wakerChanged = String(prev.wakerAgentId) !== String(b.wakerAgentId);
      run(`update binding set chat_name=?,kind=?,waker_agent_id=?,waker_name=?,mode=?,trigger=?,enabled=?,
             session_id=?,last_sequence=?,updated_at=? where chat_id=?`,
      [b.chatName || prev.chatName, b.kind || prev.kind, b.wakerAgentId, b.wakerName || prev.wakerName,
        b.mode || prev.mode, b.trigger || prev.trigger, b.enabled === false ? 0 : 1,
        wakerChanged ? '' : prev.sessionId, wakerChanged ? 0 : prev.lastSequence, now, b.chatId]);
    }
    return getBinding(b.chatId);
  }
  function setEnabled(chatId, enabled) {
    run('update binding set enabled=?, updated_at=? where chat_id=?', [enabled ? 1 : 0, Date.now(), String(chatId || '')]);
    return getBinding(chatId);
  }
  function deleteBinding(chatId) {
    run('delete from binding where chat_id=?', [String(chatId || '')]);
    return true;
  }
  function markSeen(chatId, d) {
    const m = d || {};
    run('update binding set cursor_ts=?, session_id=?, last_sequence=?, last_run_at=?, updated_at=? where chat_id=?',
      [Number(m.cursorTs) || 0, m.sessionId != null ? String(m.sessionId) : '', Number(m.lastSequence) || 0,
        Number(m.lastRunAt) || Date.now(), Date.now(), String(chatId || '')]);
    return getBinding(chatId);
  }
  function runOf(bindingId, msgHash) {
    return one('select * from run where binding_id=? and msg_hash=?', [String(bindingId), String(msgHash)]);
  }
  function hasDraft(bindingId, msgHash) {
    const r = runOf(bindingId, msgHash);
    return !!(r && r.state === 'draft');
  }
  function recordRun(d) {
    const now = Number(d.at) || Date.now();
    run(`insert into run(binding_id,chat_id,waker_agent_id,msg_hash,state,error_code,latency_ms,session_id,created_at)
         values(?,?,?,?,?,?,?,?,?)
         on conflict(binding_id,msg_hash) do update set
           state=excluded.state, error_code=excluded.error_code, latency_ms=excluded.latency_ms,
           session_id=excluded.session_id, created_at=excluded.created_at`,
    [String(d.bindingId), String(d.chatId), String(d.wakerAgentId || ''), String(d.msgHash), String(d.state || 'error'),
      d.errorCode ? String(d.errorCode).slice(0, 40) : null, Number(d.latencyMs) || null,
      d.sessionId ? String(d.sessionId) : null, now]);
  }
  function counts() {
    const b = one('select count(*) n from binding');
    const d = one("select count(*) n from run where state='draft'");
    const e = one("select count(*) n from run where state='error'");
    return { bindings: Number(b && b.n) || 0, drafts: Number(d && d.n) || 0, errors: Number(e && e.n) || 0 };
  }
  function listRuns(limit) {
    const n = Math.max(1, Math.min(Number(limit) || 20, 200));
    return all('select * from run order by created_at desc limit ?', [n]).map(r => ({
      id: Number(r.id), bindingId: r.binding_id,
      chatHash: crypto.createHash('sha256').update(String(r.chat_id || ''), 'utf8').digest('hex').slice(0, 10),
      wakerAgentId: r.waker_agent_id, state: r.state, errorCode: r.error_code || '',
      latencyMs: Number(r.latency_ms) || 0, sessionId: r.session_id || '', createdAt: Number(r.created_at) || 0
    }));
  }
  function close() { try { db.close(); } catch (e) { /* 已关闭 */ } }

  return {
    file: fp,
    listBindings,
    getBinding,
    upsertBinding,
    setEnabled,
    deleteBinding,
    markSeen,
    hasDraft,
    recordRun,
    counts,
    listRuns,
    close
  };
}

module.exports = { open, SCHEMA };
