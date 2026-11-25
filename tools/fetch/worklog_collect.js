#!/usr/bin/env node
/* 本地任务增量采集：Qoder / QoderCN（state.vscdb localHistory，人发起的交互会话）
   与 QoderWork / QwenWorkCN（agents.db chats，chat_type='task'）按水位扫新，
   追加进 tools/inbox/worklog-inbox.json 供 aitable_worklog_sync.js push 幂等上推。
   只读打开本地库，不触碰 dws 登录态与 AI 表格。 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
let DatabaseSync = null;
try { ({ DatabaseSync } = require('node:sqlite')); } catch (e) { /* Node < 22.5 */ }

const ROOT = path.join(__dirname, '..', '..');
const INBOX_FILE = path.join(__dirname, '..', 'inbox', 'worklog-inbox.json');
const STATE_FILE = path.join(ROOT, 'data', 'worklog-collect-state.json');
const APP_SUPPORT = path.join(os.homedir(), 'Library', 'Application Support');
/* 基线水位：2026-10-10 全量生成 worklog.md 已覆盖当日及之前的交互会话（2026-10-11 00:00 +0800） */
const DEFAULT_WATERMARK = Date.UTC(2026, 9, 10, 16, 0, 0);
const TITLE_MAX = 160;
/* 水位推进保留 24h 余量：localHistory 可能懒写盘，纯推到 maxTs 会漏掉同期未落盘的会话；
   余量内重复扫描由 sourceKey 幂等吸收 */
const SAFETY_MS = 24 * 60 * 60 * 1000;
const SOURCES = [
  { instance: 'Qoder', kind: 'vscdb', db: () => path.join(APP_SUPPORT, 'Qoder', 'User', 'globalStorage', 'state.vscdb') },
  { instance: 'QoderCN', kind: 'vscdb', db: () => path.join(APP_SUPPORT, 'QoderCN', 'User', 'globalStorage', 'state.vscdb') },
  { instance: 'QoderWork', kind: 'agents', db: () => path.join(APP_SUPPORT, 'QoderWork', 'data', 'agents.db') },
  { instance: 'QwenWorkCN', kind: 'agents', db: () => path.join(APP_SUPPORT, 'QwenWorkCN', 'data', 'agents.db') }
];

function now() { return new Date().toISOString(); }
function readJson(fp, fallback) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return fallback; } }
function atomicWrite(fp, content) {
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const tmp = fp + '.tmp'; fs.writeFileSync(tmp, content, 'utf8'); fs.renameSync(tmp, fp);
}
function localDate(ms) {
  const d = new Date(ms);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
/* 不可见/双向控制字符：localHistory 里 slash 命令等输入常带零宽字符，dws aitable 会整单拒绝 */
const INVISIBLE_RE = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
function clipTitle(s) { s = String(s || '').replace(INVISIBLE_RE, '').trim().replace(/\s+/g, ' '); return s.length > TITLE_MAX ? s.slice(0, TITLE_MAX) + '…' : s; }

/* vscdb localHistory：同一 sessionId 按用户轮次存多条，取最早一条的标题代表任务；首轮晚于水位才算新会话 */
function sessionsFromLocalHistory(keys, watermarkMs) {
  const sessions = new Map(); let maxTs = 0;
  for (const { value } of keys) {
    let entries; try { entries = JSON.parse(value); } catch (e) { continue; }
    if (!Array.isArray(entries)) continue;
    for (const e of entries) {
      const ts = Number(e.timestamp) || 0;
      if (ts > maxTs) maxTs = ts;
      if (!e.sessionId || !e.title) continue;
      const prev = sessions.get(e.sessionId);
      if (!prev || ts < prev.ts) sessions.set(String(e.sessionId), { sessionId: String(e.sessionId), ts, title: String(e.title) });
    }
  }
  const fresh = [];
  for (const s of sessions.values()) if (s.ts > watermarkMs) fresh.push(s);
  return { fresh, maxTs };
}
/* agents.db chats：created_at 秒级（兼容毫秒形态） */
function sessionsFromChats(rows, watermarkMs) {
  let maxTs = 0; const fresh = [];
  for (const r of rows) {
    const raw = Number(r.created_at) || 0;
    const ts = raw > 0 && raw < 1e12 ? raw * 1000 : raw;
    if (ts > maxTs) maxTs = ts;
    if (ts <= watermarkMs || !r.name) continue;
    fresh.push({ sessionId: String(r.id), ts, title: String(r.name) });
  }
  return { fresh, maxTs };
}
function appendFresh(items, fresh, instance) {
  const known = new Set(items.map(i => i.sourceKey));
  let added = 0;
  for (const s of fresh) {
    const sourceKey = 'qoder:' + instance + ':' + s.sessionId;
    if (known.has(sourceKey)) continue;
    known.add(sourceKey); added++;
    items.push({ sourceKey, instance, sessionId: s.sessionId, date: localDate(s.ts), title: clipTitle(s.title), collectedAt: now() });
  }
  return added;
}

function scanSource(src, watermark) {
  const dbPath = src.db();
  if (!fs.existsSync(dbPath)) return { skipped: '未安装' };
  let db;
  try { db = new DatabaseSync(dbPath, { readOnly: true }); }
  catch (e) { return { error: e.message }; }
  try {
    if (src.kind === 'vscdb') {
      const keys = db.prepare("SELECT value FROM ItemTable WHERE key LIKE 'lingma.chat.localHistory.%'").all();
      return sessionsFromLocalHistory(keys, watermark);
    }
    const rows = db.prepare("SELECT id, name, created_at FROM chats WHERE chat_type = 'task' AND deleted_at IS NULL AND archived_at IS NULL").all();
    return sessionsFromChats(rows, watermark);
  } finally { try { db.close(); } catch (e) { /* ignore */ } }
}

/* 按源推进：水位只吃到 min(该源 maxTs, now-余量)；失败/跳过源不推进。
 * 全局单水位的坑：死源期间其他源照推水位，死源复活后只能从已推进的水位续扫，
 * 其间超出 24h 余量窗口的会话永久漏采。 */
function advanceWatermark(prev, maxTs, nowMs) {
  return Math.max(prev, Math.min(Math.max(Number(maxTs) || 0, 0), nowMs - SAFETY_MS));
}

function collect() {
  if (!DatabaseSync) throw new Error('node:sqlite 不可用（需 Node >= 22.5）');
  const state = readJson(STATE_FILE, null);
  /* schemaVersion 2 起按源分水位；旧文件只有全局 watermark，迁移时各源回退全局值 */
  const legacy = Number(state && state.watermark) > 0 ? Number(state.watermark) : DEFAULT_WATERMARK;
  const saved = (state && state.watermarks && typeof state.watermarks === 'object' && !Array.isArray(state.watermarks)) ? state.watermarks : {};
  const wmOf = instance => { const v = Number(saved[instance]); return v > 0 ? v : legacy; };
  const inbox = readJson(INBOX_FILE, null);
  const items = Array.isArray(inbox && inbox.items) ? inbox.items.slice() : [];
  const sources = {}, watermarks = {};
  for (const src of SOURCES) {
    const prev = wmOf(src.instance);
    const r = scanSource(src, prev);
    if (r.error || r.skipped) { sources[src.instance] = r; watermarks[src.instance] = prev; continue; }
    const added = appendFresh(items, r.fresh, src.instance);
    sources[src.instance] = { newSessions: r.fresh.length, added };
    watermarks[src.instance] = advanceWatermark(prev, r.maxTs, Date.now());
  }
  const nextWatermark = Math.max.apply(null, Object.values(watermarks).concat([legacy]));
  atomicWrite(INBOX_FILE, JSON.stringify({ schemaVersion: 1, updatedAt: now(), items }, null, 2) + '\n');
  atomicWrite(STATE_FILE, JSON.stringify({ schemaVersion: 2, watermark: nextWatermark, watermarks, updatedAt: now() }, null, 2) + '\n');
  return { newItems: items.length - (Array.isArray(inbox && inbox.items) ? inbox.items.length : 0), inboxTotal: items.length, watermark: nextWatermark, sources };
}

function main() {
  try { console.log(JSON.stringify(collect())); }
  catch (e) { console.error(JSON.stringify({ status: 'error', error: String(e.message || e) })); process.exitCode = 1; }
}
if (require.main === module) main();
module.exports = { DEFAULT_WATERMARK, sessionsFromLocalHistory, sessionsFromChats, appendFresh, localDate, clipTitle, advanceWatermark, collect };
