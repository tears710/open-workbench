'use strict';
/*
 * Open Workbench · 数字分身本地库（node:sqlite，零依赖）
 *
 * 库文件在 OW_HOME（~/.open-workbench/twins.db），仓库外、0600，不进同步/上推链路。
 * 表与 docs/twin-management-requirements.md §8.3 对齐：
 *   twin / twin_version / context_pack / context_item / binding / binding_mount /
 *   mount_snapshot / session_map / qa / audit_event
 *
 * 口径：
 *   - twin_version 不可变：只增不改；回滚只改 twin.current_version 指针。
 *   - context_item 只存引用（ref + scope + 分级），不复制正文。
 *   - binding_mount 是部署授权落点；撤销写 revoked_at，运行时下一次取数即过滤。
 *   - qa 只存 question_hash / answer_hash / 引用 / 工具结论；正文不落库。
 *   - audit_event 只存元数据。
 * 测试隔离：OW_TWIN_DB 可指到临时文件或 ':memory:'（memory 库不跨连接复用）。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
let DatabaseSync = null;
try { ({ DatabaseSync } = require('node:sqlite')); } catch (e) { /* Node < 22.5：分身库不可用，桥仍可启动 */ }

const config = require('../config');

/* 建表脚本幂等（IF NOT EXISTS）；user_version 供运维核对库结构版本。
 * 后续增量变更按 PRAGMA user_version 判断是否需要 ALTER，不做破坏性重建。 */
const SCHEMA_VERSION = 1;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS twin(
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  avatar        TEXT,
  role          TEXT NOT NULL,
  owner_uid     TEXT,
  oncall_uid    TEXT,
  intro         TEXT,
  status        TEXT NOT NULL,
  current_version TEXT,
  draft_json    TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS twin_version(
  id              TEXT PRIMARY KEY,
  twin_id         TEXT NOT NULL,
  version         TEXT NOT NULL,
  model           TEXT,
  system          TEXT,
  context_pack_id TEXT,
  toolset_json    TEXT,
  policy_json     TEXT,
  run_json        TEXT,
  hash            TEXT NOT NULL,
  created_by      TEXT,
  created_at      INTEGER NOT NULL,
  published_at    INTEGER NOT NULL,
  UNIQUE(twin_id, version)
);
CREATE TABLE IF NOT EXISTS context_pack(
  id          TEXT PRIMARY KEY,
  twin_id     TEXT NOT NULL,
  version     TEXT NOT NULL,
  name        TEXT,
  grade_cap   TEXT NOT NULL,
  allow_l3    INTEGER NOT NULL DEFAULT 0,
  hash        TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  UNIQUE(twin_id, version)
);
CREATE TABLE IF NOT EXISTS context_item(
  id           TEXT NOT NULL,
  pack_id      TEXT NOT NULL,
  pack_version TEXT NOT NULL,
  kind         TEXT NOT NULL,
  ref          TEXT NOT NULL,
  name         TEXT,
  scope_json   TEXT,
  sensitivity  TEXT NOT NULL,
  refreshable  INTEGER NOT NULL DEFAULT 1,
  char_count   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(pack_id, pack_version, id)
);
CREATE TABLE IF NOT EXISTS binding(
  id             TEXT PRIMARY KEY,
  twin_id        TEXT NOT NULL,
  version        TEXT NOT NULL,
  channel        TEXT NOT NULL,
  conv_id        TEXT NOT NULL,
  conv_name      TEXT,
  cust_keys      TEXT,
  group_type     TEXT NOT NULL,
  mode           TEXT NOT NULL,
  trigger        TEXT NOT NULL,
  keywords       TEXT,
  oncall_uid     TEXT,
  quiet_hours    TEXT,
  rate_limit     INTEGER,
  max_reply_chars INTEGER,
  status         TEXT NOT NULL,
  fail_streak    INTEGER NOT NULL DEFAULT 0,
  config_rev     INTEGER NOT NULL DEFAULT 1,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_binding_conv ON binding(conv_id) WHERE status != 'left';
CREATE TABLE IF NOT EXISTS binding_mount(
  id              TEXT PRIMARY KEY,
  binding_id      TEXT NOT NULL,
  context_item_id TEXT NOT NULL,
  mount_mode      TEXT NOT NULL,
  scope_json      TEXT,
  effective_from  INTEGER NOT NULL,
  effective_to    INTEGER,
  revoked_at      INTEGER,
  config_hash     TEXT NOT NULL,
  created_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mount_binding ON binding_mount(binding_id);
CREATE TABLE IF NOT EXISTS mount_snapshot(
  id              TEXT PRIMARY KEY,
  binding_id      TEXT NOT NULL,
  config_hash     TEXT NOT NULL,
  item_count      INTEGER NOT NULL,
  char_count      INTEGER NOT NULL,
  sens_stats_json TEXT NOT NULL,
  created_at      INTEGER NOT NULL,
  created_by      TEXT
);
CREATE INDEX IF NOT EXISTS idx_snapshot_binding ON mount_snapshot(binding_id);
CREATE TABLE IF NOT EXISTS session_map(
  binding_id      TEXT PRIMARY KEY,
  cloud_agent_id  TEXT,
  cloud_env_id    TEXT,
  cloud_session_id TEXT,
  last_event_id   TEXT,
  last_active_at  INTEGER,
  state           TEXT
);
CREATE TABLE IF NOT EXISTS qa(
  id                TEXT PRIMARY KEY,
  binding_id        TEXT NOT NULL,
  twin_id           TEXT NOT NULL,
  msg_id            TEXT,
  question_hash     TEXT NOT NULL,
  state             TEXT NOT NULL,
  answer_hash       TEXT,
  citations_json    TEXT,
  tool_calls_json   TEXT,
  mount_snapshot_id TEXT,
  latency_ms        INTEGER,
  tokens            INTEGER,
  handoff_reason    TEXT,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL,
  UNIQUE(binding_id, msg_id)
);
CREATE INDEX IF NOT EXISTS idx_qa_binding ON qa(binding_id);
CREATE INDEX IF NOT EXISTS idx_qa_twin ON qa(twin_id);
CREATE TABLE IF NOT EXISTS audit_event(
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at          INTEGER NOT NULL,
  kind        TEXT NOT NULL,
  twin_id     TEXT,
  binding_id  TEXT,
  actor       TEXT,
  detail_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_twin ON audit_event(twin_id, at);
CREATE INDEX IF NOT EXISTS idx_audit_binding ON audit_event(binding_id, at);
`;

const CACHE = new Map();

function dbFile(opts) {
  const o = opts || {};
  if (o.file) return o.file;
  if (process.env.OW_TWIN_DB) return process.env.OW_TWIN_DB;
  return path.join(config.paths().home, 'twins.db');
}
function open(opts) {
  if (!DatabaseSync) throw new Error('分身本地库需要 Node.js >= 22.5（当前 ' + process.version + '，缺少 node:sqlite）');
  const o = opts || {};
  const fp = dbFile(o);
  if (fp === ':memory:') {
    if (CACHE.has(fp)) return CACHE.get(fp);
    const mem = new DatabaseSync(':memory:');
    mem.exec(SCHEMA);
    mem.exec('PRAGMA user_version = ' + SCHEMA_VERSION);
    CACHE.set(fp, mem);
    return mem;
  }
  if (CACHE.has(fp)) return CACHE.get(fp);
  fs.mkdirSync(path.dirname(fp), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(fp);
  db.exec(SCHEMA);
  db.exec('PRAGMA user_version = ' + SCHEMA_VERSION);
  try { fs.chmodSync(fp, 0o600); } catch (e) { /* 只读挂载等场景忽略 */ }
  CACHE.set(fp, db);
  return db;
}
function close() {
  for (const db of CACHE.values()) { try { db.close(); } catch (e) { /* 已关闭 */ } }
  CACHE.clear();
}
function reset(opts) {
  const db = open(opts);
  db.exec('DELETE FROM audit_event; DELETE FROM qa; DELETE FROM session_map; DELETE FROM mount_snapshot;'
    + ' DELETE FROM binding_mount; DELETE FROM binding; DELETE FROM context_item;'
    + ' DELETE FROM context_pack; DELETE FROM twin_version; DELETE FROM twin;');
  return db;
}

function sha(v, n) {
  return crypto.createHash('sha256').update(typeof v === 'string' ? v : JSON.stringify(v == null ? null : v), 'utf8').digest('hex').slice(0, n || 16);
}
function uid(prefix) { return prefix + '_' + crypto.randomBytes(8).toString('hex'); }
function iso(ms) { return new Date(ms == null ? Date.now() : ms).toISOString(); }
function json(v, def) {
  if (v == null) return def;
  try { return JSON.parse(v); } catch (e) { return def; }
}
function str(v, max) { return typeof v === 'string' ? v.slice(0, max || 500) : ''; }

/* ---------------- twin ---------------- */
function rowTwin(r) {
  if (!r) return null;
  return {
    id: r.id, name: r.name, avatar: r.avatar || '', role: r.role, ownerUid: r.owner_uid || '',
    oncallUid: r.oncall_uid || '', intro: r.intro || '', status: r.status,
    currentVersion: r.current_version || '', draft: json(r.draft_json, {}),
    createdAt: r.created_at, updatedAt: r.updated_at
  };
}
function listTwins() {
  const db = open();
  const rows = db.prepare('SELECT * FROM twin ORDER BY updated_at DESC').all();
  return rows.map(r => {
    const t = rowTwin(r);
    const b = db.prepare("SELECT COUNT(*) AS n FROM binding WHERE twin_id=? AND status='active'").get(t.id);
    const v = db.prepare('SELECT COUNT(*) AS n FROM twin_version WHERE twin_id=?').get(t.id);
    const q = db.prepare('SELECT COUNT(*) AS n FROM qa WHERE twin_id=? AND created_at>=?').get(t.id, Date.now() - 86400000);
    t.bindingCount = b ? b.n : 0;
    t.versionCount = v ? v.n : 0;
    t.qa24h = q ? q.n : 0;
    return t;
  });
}
function getTwin(id) {
  const r = open().prepare('SELECT * FROM twin WHERE id=?').get(String(id));
  return rowTwin(r);
}
function createTwin(d) {
  const db = open();
  const now = Date.now();
  const id = uid('twin');
  db.prepare('INSERT INTO twin(id,name,avatar,role,owner_uid,oncall_uid,intro,status,current_version,draft_json,created_at,updated_at)'
    + ' VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(
    id, str(d.name, 60), str(d.avatar, 300), str(d.role, 30), str(d.ownerUid, 64), str(d.oncallUid, 64),
    str(d.intro, 500), 'draft', '', JSON.stringify(d.draft || {}), now, now);
  return getTwin(id);
}
function updateTwin(id, patch) {
  const t = getTwin(id);
  if (!t) return null;
  const p = patch || {};
  const next = {
    name: p.name != null ? str(p.name, 60) : t.name,
    avatar: p.avatar != null ? str(p.avatar, 300) : t.avatar,
    role: p.role != null ? str(p.role, 30) : t.role,
    ownerUid: p.ownerUid != null ? str(p.ownerUid, 64) : t.ownerUid,
    oncallUid: p.oncallUid != null ? str(p.oncallUid, 64) : t.oncallUid,
    intro: p.intro != null ? str(p.intro, 500) : t.intro,
    status: p.status != null ? str(p.status, 20) : t.status,
    currentVersion: p.currentVersion != null ? str(p.currentVersion, 20) : t.currentVersion,
    draft: p.draft !== undefined ? Object.assign({}, t.draft, p.draft) : t.draft
  };
  open().prepare('UPDATE twin SET name=?,avatar=?,role=?,owner_uid=?,oncall_uid=?,intro=?,status=?,current_version=?,draft_json=?,updated_at=? WHERE id=?')
    .run(next.name, next.avatar, next.role, next.ownerUid, next.oncallUid, next.intro, next.status,
      next.currentVersion, JSON.stringify(next.draft), Date.now(), id);
  return getTwin(id);
}
function deleteTwin(id) {
  const db = open();
  const tid = String(id);
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM audit_event WHERE twin_id=?').run(tid);
    db.prepare('DELETE FROM qa WHERE twin_id=?').run(tid);
    for (const b of db.prepare('SELECT id FROM binding WHERE twin_id=?').all(tid)) {
      db.prepare('DELETE FROM session_map WHERE binding_id=?').run(b.id);
      db.prepare('DELETE FROM mount_snapshot WHERE binding_id=?').run(b.id);
      db.prepare('DELETE FROM binding_mount WHERE binding_id=?').run(b.id);
      db.prepare('DELETE FROM binding WHERE id=?').run(b.id);
    }
    for (const p of db.prepare('SELECT id FROM context_pack WHERE twin_id=?').all(tid)) {
      db.prepare('DELETE FROM context_item WHERE pack_id=?').run(p.id);
      db.prepare('DELETE FROM context_pack WHERE id=?').run(p.id);
    }
    db.prepare('DELETE FROM twin_version WHERE twin_id=?').run(tid);
    db.prepare('DELETE FROM twin WHERE id=?').run(tid);
    db.exec('COMMIT');
    return true;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/* ---------------- 能力声明与上下文包 ---------------- */
function rowItem(r) {
  return {
    id: r.id, kind: r.kind, ref: r.ref, name: r.name || '', scope: json(r.scope_json, {}),
    sensitivity: r.sensitivity, refreshable: !!r.refreshable, charCount: r.char_count || 0
  };
}
function putCapability(twinId, cap) {
  const db = open();
  const now = Date.now();
  const pack = db.prepare("SELECT * FROM context_pack WHERE twin_id=? AND version='draft'").get(String(twinId));
  const packId = pack ? pack.id : uid('pack');
  const hash = sha({ gradeCap: cap.gradeCap, items: cap.items });
  db.exec('BEGIN');
  try {
    if (pack) {
      db.prepare("UPDATE context_pack SET grade_cap=?,allow_l3=?,hash=?,created_at=? WHERE id=?").run(cap.gradeCap, cap.allowL3 ? 1 : 0, hash, now, packId);
    } else {
      db.prepare("INSERT INTO context_pack(id,twin_id,version,name,grade_cap,allow_l3,hash,created_at) VALUES(?,?,?,?,?,?,?,?)")
        .run(packId, String(twinId), 'draft', '可挂载目录', cap.gradeCap, cap.allowL3 ? 1 : 0, hash, now);
    }
    db.prepare("DELETE FROM context_item WHERE pack_id=? AND pack_version='draft'").run(packId);
    const ins = db.prepare('INSERT INTO context_item(id,pack_id,pack_version,kind,ref,name,scope_json,sensitivity,refreshable,char_count)'
      + ' VALUES(?,?,?,?,?,?,?,?,?,?)');
    for (const it of cap.items) {
      ins.run(it.id, packId, 'draft', it.kind, it.ref, it.name || '', JSON.stringify(it.scope || {}),
        it.sensitivity, it.refreshable === false ? 0 : 1, Number(it.charCount) || 0);
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return getCapability(twinId, 'draft');
}
function getCapability(twinId, version) {
  const db = open();
  const v = version || 'draft';
  const pack = db.prepare('SELECT * FROM context_pack WHERE twin_id=? AND version=?').get(String(twinId), v);
  if (!pack) return null;
  const items = db.prepare('SELECT * FROM context_item WHERE pack_id=? AND pack_version=? ORDER BY kind,ref').all(pack.id, v).map(rowItem);
  return {
    id: pack.id, twinId: pack.twin_id, version: pack.version, name: pack.name || '',
    gradeCap: pack.grade_cap, allowL3: !!pack.allow_l3, hash: pack.hash, items: items, createdAt: pack.created_at
  };
}

/* ---------------- 版本 ---------------- */
function rowVersion(r) {
  if (!r) return null;
  return {
    id: r.id, twinId: r.twin_id, version: r.version, model: r.model || '', system: r.system || '',
    contextPackId: r.context_pack_id, toolset: json(r.toolset_json, []), policy: json(r.policy_json, {}),
    runtime: json(r.run_json, {}), hash: r.hash, createdBy: r.created_by || '',
    createdAt: r.created_at, publishedAt: r.published_at
  };
}
function publishVersion(d) {
  const db = open();
  const now = Date.now();
  const pack = getCapability(d.twinId, 'draft');
  if (!pack) throw new Error('capability_missing');
  const hash = sha({
    version: d.version, model: d.model, system: d.system, toolset: d.toolset, policy: d.policy,
    runtime: d.runtime, capability: { gradeCap: pack.gradeCap, items: pack.items }
  }, 32);
  const id = uid('tv');
  db.exec('BEGIN');
  try {
    const frozen = db.prepare("SELECT * FROM context_pack WHERE twin_id=? AND version='draft'").get(String(d.twinId));
    const packedId = uid('pack');
    db.prepare('INSERT INTO context_pack(id,twin_id,version,name,grade_cap,allow_l3,hash,created_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(packedId, String(d.twinId), d.version, pack.name, pack.gradeCap, pack.allowL3 ? 1 : 0, pack.hash, now);
    const ins = db.prepare('INSERT INTO context_item(id,pack_id,pack_version,kind,ref,name,scope_json,sensitivity,refreshable,char_count)'
      + ' VALUES(?,?,?,?,?,?,?,?,?,?)');
    for (const it of pack.items) {
      ins.run(it.id, packedId, d.version, it.kind, it.ref, it.name || '', JSON.stringify(it.scope || {}),
        it.sensitivity, it.refreshable ? 1 : 0, Number(it.charCount) || 0);
    }
    db.prepare('INSERT INTO twin_version(id,twin_id,version,model,system,context_pack_id,toolset_json,policy_json,run_json,hash,created_by,created_at,published_at)'
      + ' VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
      id, String(d.twinId), d.version, d.model, d.system, packedId,
      JSON.stringify(d.toolset || []), JSON.stringify(d.policy || {}), JSON.stringify(d.runtime || {}),
      hash, str(d.createdBy, 64), now, now);
    db.prepare('UPDATE twin SET current_version=?, status=?, updated_at=? WHERE id=?')
      .run(d.version, d.status || 'published', now, String(d.twinId));
    if (frozen) { /* draft 包保留，供继续编辑 */ }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return getVersion(d.twinId, d.version);
}
function getVersion(twinId, version) {
  const r = open().prepare('SELECT * FROM twin_version WHERE twin_id=? AND version=?').get(String(twinId), String(version));
  return rowVersion(r);
}
function listVersions(twinId) {
  return open().prepare('SELECT * FROM twin_version WHERE twin_id=? ORDER BY published_at DESC').all(String(twinId)).map(rowVersion);
}
function versionExists(twinId, version) {
  const r = open().prepare('SELECT 1 AS n FROM twin_version WHERE twin_id=? AND version=?').get(String(twinId), String(version));
  return !!(r && r.n);
}

/* ---------------- 绑定与挂载 ---------------- */
function rowBinding(r) {
  if (!r) return null;
  return {
    id: r.id, twinId: r.twin_id, version: r.version, channel: r.channel, convId: r.conv_id,
    convName: r.conv_name || '', custKeys: json(r.cust_keys, []), groupType: r.group_type,
    mode: r.mode, trigger: r.trigger, keywords: json(r.keywords, []), oncallUid: r.oncall_uid || '',
    quietHours: r.quiet_hours || '', rateLimit: r.rate_limit || 0, maxReplyChars: r.max_reply_chars || 0,
    status: r.status, failStreak: r.fail_streak || 0, configRev: r.config_rev || 1,
    createdAt: r.created_at, updatedAt: r.updated_at
  };
}
function createBinding(d) {
  const db = open();
  const now = Date.now();
  const id = uid('bind');
  db.prepare('INSERT INTO binding(id,twin_id,version,channel,conv_id,conv_name,cust_keys,group_type,mode,trigger,keywords,oncall_uid,quiet_hours,rate_limit,max_reply_chars,status,fail_streak,config_rev,created_at,updated_at)'
    + ' VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
    id, String(d.twinId), String(d.version), str(d.channel || 'dingtalk', 20), str(d.convId, 120),
    str(d.convName, 120), JSON.stringify(d.custKeys || []), d.groupType, d.mode, d.trigger,
    JSON.stringify(d.keywords || []), str(d.oncallUid, 64), str(d.quietHours, 40),
    Number(d.rateLimit) || 0, Number(d.maxReplyChars) || 0, 'active', 0, 1, now, now);
  return getBinding(id);
}
function getBinding(id) {
  return rowBinding(open().prepare('SELECT * FROM binding WHERE id=?').get(String(id)));
}
function getBindingByConv(convId) {
  return rowBinding(open().prepare("SELECT * FROM binding WHERE conv_id=? AND status='active'").get(String(convId)));
}
function listBindings(q) {
  const o = q || {};
  const db = open();
  const rows = o.twinId
    ? db.prepare('SELECT * FROM binding WHERE twin_id=? ORDER BY created_at DESC').all(String(o.twinId))
    : db.prepare('SELECT * FROM binding ORDER BY created_at DESC').all();
  return rows.map(rowBinding);
}
function updateBinding(id, patch) {
  const b = getBinding(id);
  if (!b) return null;
  const p = patch || {};
  const next = {
    version: p.version != null ? str(p.version, 20) : b.version,
    mode: p.mode != null ? str(p.mode, 20) : b.mode,
    trigger: p.trigger != null ? str(p.trigger, 20) : b.trigger,
    keywords: p.keywords != null ? p.keywords : b.keywords,
    oncallUid: p.oncallUid != null ? str(p.oncallUid, 64) : b.oncallUid,
    quietHours: p.quietHours != null ? str(p.quietHours, 40) : b.quietHours,
    rateLimit: p.rateLimit != null ? (Number(p.rateLimit) || 0) : b.rateLimit,
    maxReplyChars: p.maxReplyChars != null ? (Number(p.maxReplyChars) || 0) : b.maxReplyChars,
    status: p.status != null ? str(p.status, 20) : b.status,
    failStreak: p.failStreak != null ? (Number(p.failStreak) || 0) : b.failStreak
  };
  open().prepare('UPDATE binding SET version=?,mode=?,trigger=?,keywords=?,oncall_uid=?,quiet_hours=?,rate_limit=?,max_reply_chars=?,status=?,fail_streak=?,updated_at=? WHERE id=?')
    .run(next.version, next.mode, next.trigger, JSON.stringify(next.keywords || []), next.oncallUid,
      next.quietHours, next.rateLimit, next.maxReplyChars, next.status, next.failStreak, Date.now(), String(id));
  return getBinding(id);
}
function rowMount(r) {
  return {
    id: r.id, bindingId: r.binding_id, itemId: r.context_item_id, mountMode: r.mount_mode,
    scope: json(r.scope_json, {}), effectiveFrom: r.effective_from, effectiveTo: r.effective_to,
    revokedAt: r.revoked_at, configHash: r.config_hash, createdAt: r.created_at
  };
}
function listMounts(bindingId, includeRevoked) {
  const rows = open().prepare('SELECT * FROM binding_mount WHERE binding_id=? ORDER BY created_at DESC').all(String(bindingId));
  return rows.map(rowMount).filter(m => includeRevoked || !m.revokedAt);
}
function insertMounts(bindingId, mounts, at) {
  const db = open();
  const ins = db.prepare('INSERT INTO binding_mount(id,binding_id,context_item_id,mount_mode,scope_json,effective_from,effective_to,revoked_at,config_hash,created_at)'
    + ' VALUES(?,?,?,?,?,?,?,?,?,?)');
  const ts = at || Date.now();
  for (const m of mounts) {
    ins.run(uid('bm'), String(bindingId), m.itemId, m.mountMode, JSON.stringify(m.scope || {}),
      m.effectiveFrom || ts, m.effectiveTo || null, null, m.configHash || '', ts);
  }
}
function revokeMounts(bindingId, itemIds, at) {
  const db = open();
  const ts = at || Date.now();
  const stmt = db.prepare('UPDATE binding_mount SET revoked_at=? WHERE binding_id=? AND context_item_id=? AND revoked_at IS NULL');
  for (const id of itemIds) stmt.run(ts, String(bindingId), String(id));
  db.prepare('UPDATE binding SET config_rev=config_rev+1, updated_at=? WHERE id=?').run(ts, String(bindingId));
}
function bumpBindingConfig(bindingId, at) {
  open().prepare('UPDATE binding SET config_rev=config_rev+1, updated_at=? WHERE id=?').run(at || Date.now(), String(bindingId));
}
function rowSnapshot(r) {
  if (!r) return null;
  return {
    id: r.id, bindingId: r.binding_id, configHash: r.config_hash, itemCount: r.item_count,
    charCount: r.char_count, sensStats: json(r.sens_stats_json, {}), createdAt: r.created_at,
    createdBy: r.created_by || ''
  };
}
function insertSnapshot(d) {
  const id = uid('snap');
  open().prepare('INSERT INTO mount_snapshot(id,binding_id,config_hash,item_count,char_count,sens_stats_json,created_at,created_by)'
    + ' VALUES(?,?,?,?,?,?,?,?)').run(id, String(d.bindingId), d.configHash, d.itemCount, d.charCount,
    JSON.stringify(d.sensStats || {}), d.createdAt || Date.now(), str(d.createdBy, 64));
  return getSnapshot(id);
}
function getSnapshot(id) {
  return rowSnapshot(open().prepare('SELECT * FROM mount_snapshot WHERE id=?').get(String(id)));
}
function latestSnapshot(bindingId) {
  return rowSnapshot(open().prepare('SELECT * FROM mount_snapshot WHERE binding_id=? ORDER BY created_at DESC LIMIT 1').get(String(bindingId)));
}

/* ---------------- 会话映射 ---------------- */
function getSession(bindingId) {
  const r = open().prepare('SELECT * FROM session_map WHERE binding_id=?').get(String(bindingId));
  if (!r) return null;
  return {
    bindingId: r.binding_id, cloudAgentId: r.cloud_agent_id || '', cloudEnvId: r.cloud_env_id || '',
    cloudSessionId: r.cloud_session_id || '', lastEventId: r.last_event_id || '',
    lastActiveAt: r.last_active_at, state: r.state || ''
  };
}
function putSession(bindingId, s) {
  const db = open();
  const now = Date.now();
  db.prepare('INSERT INTO session_map(binding_id,cloud_agent_id,cloud_env_id,cloud_session_id,last_event_id,last_active_at,state)'
    + ' VALUES(?,?,?,?,?,?,?) ON CONFLICT(binding_id) DO UPDATE SET'
    + ' cloud_agent_id=excluded.cloud_agent_id, cloud_env_id=excluded.cloud_env_id,'
    + ' cloud_session_id=excluded.cloud_session_id, last_event_id=excluded.last_event_id,'
    + ' last_active_at=excluded.last_active_at, state=excluded.state').run(
    String(bindingId), str(s.cloudAgentId, 120), str(s.cloudEnvId, 120), str(s.cloudSessionId, 120),
    str(s.lastEventId, 120), s.lastActiveAt || now, str(s.state, 20));
  return getSession(bindingId);
}

/* ---------------- 问答 ---------------- */
function rowQa(r) {
  if (!r) return null;
  return {
    id: r.id, bindingId: r.binding_id, twinId: r.twin_id, msgId: r.msg_id || '',
    questionHash: r.question_hash, state: r.state, answerHash: r.answer_hash || '',
    citations: json(r.citations_json, []), toolCalls: json(r.tool_calls_json, []),
    mountSnapshotId: r.mount_snapshot_id || '', latencyMs: r.latency_ms || 0, tokens: r.tokens || 0,
    handoffReason: r.handoff_reason || '', createdAt: r.created_at, updatedAt: r.updated_at
  };
}
function createQa(d) {
  const db = open();
  const now = d.at || Date.now();
  const id = uid('qa');
  db.prepare('INSERT INTO qa(id,binding_id,twin_id,msg_id,question_hash,state,answer_hash,citations_json,tool_calls_json,mount_snapshot_id,latency_ms,tokens,handoff_reason,created_at,updated_at)'
    + ' VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
    id, String(d.bindingId), String(d.twinId), d.msgId ? String(d.msgId) : null,
    d.questionHash || sha(''), d.state, d.answerHash || null, JSON.stringify(d.citations || []),
    JSON.stringify(d.toolCalls || []), d.mountSnapshotId || null, Number(d.latencyMs) || 0,
    Number(d.tokens) || 0, str(d.handoffReason, 40), now, now);
  return getQa(id);
}
function getQa(id) {
  return rowQa(open().prepare('SELECT * FROM qa WHERE id=?').get(String(id)));
}
function getQaByMsg(bindingId, msgId) {
  return rowQa(open().prepare('SELECT * FROM qa WHERE binding_id=? AND msg_id=?').get(String(bindingId), String(msgId)));
}
function updateQa(id, patch) {
  const q = getQa(id);
  if (!q) return null;
  const p = patch || {};
  open().prepare('UPDATE qa SET state=?,answer_hash=?,citations_json=?,tool_calls_json=?,latency_ms=?,tokens=?,handoff_reason=?,updated_at=? WHERE id=?')
    .run(p.state != null ? p.state : q.state,
      p.answerHash != null ? p.answerHash : q.answerHash,
      JSON.stringify(p.citations != null ? p.citations : q.citations),
      JSON.stringify(p.toolCalls != null ? p.toolCalls : q.toolCalls),
      p.latencyMs != null ? Number(p.latencyMs) : q.latencyMs,
      p.tokens != null ? Number(p.tokens) : q.tokens,
      p.handoffReason != null ? str(p.handoffReason, 40) : q.handoffReason,
      Date.now(), String(id));
  return getQa(id);
}
function listQa(q) {
  const o = q || {};
  const db = open();
  const cond = [], args = [];
  if (o.twinId) { cond.push('twin_id=?'); args.push(String(o.twinId)); }
  if (o.bindingId) { cond.push('binding_id=?'); args.push(String(o.bindingId)); }
  if (o.state) { cond.push('state=?'); args.push(String(o.state)); }
  if (o.from) { cond.push('created_at>=?'); args.push(Number(o.from)); }
  if (o.to) { cond.push('created_at<=?'); args.push(Number(o.to)); }
  const where = cond.length ? ' WHERE ' + cond.join(' AND ') : '';
  const limit = Math.max(1, Math.min(500, Number(o.limit) || 100));
  return db.prepare('SELECT * FROM qa' + where + ' ORDER BY created_at DESC LIMIT ' + limit).all(...args).map(rowQa);
}
function countQaSince(bindingId, since) {
  const r = open().prepare('SELECT COUNT(*) AS n FROM qa WHERE binding_id=? AND created_at>=? AND state NOT IN (\'skipped\')')
    .get(String(bindingId), Number(since));
  return r ? r.n : 0;
}
function activeHandoff(bindingId) {
  return rowQa(open().prepare("SELECT * FROM qa WHERE binding_id=? AND state='handoff' ORDER BY updated_at DESC LIMIT 1").get(String(bindingId)));
}
function lockThread(bindingId, state, at) {
  const db = open();
  const ts = at || Date.now();
  const s = getSession(bindingId);
  if (!s) return;
  db.prepare('UPDATE session_map SET state=?,last_active_at=? WHERE binding_id=?').run(state, ts, String(bindingId));
}

/* ---------------- 审计 ---------------- */
function audit(e) {
  const detail = e.detail && typeof e.detail === 'object' ? e.detail : {};
  open().prepare('INSERT INTO audit_event(at,kind,twin_id,binding_id,actor,detail_json) VALUES(?,?,?,?,?,?)').run(
    e.at || Date.now(), String(e.kind), e.twinId ? String(e.twinId) : null,
    e.bindingId ? String(e.bindingId) : null, str(e.actor, 64), JSON.stringify(detail));
  return true;
}
function listAudit(q) {
  const o = q || {};
  const cond = [], args = [];
  if (o.twinId) { cond.push('twin_id=?'); args.push(String(o.twinId)); }
  if (o.bindingId) { cond.push('binding_id=?'); args.push(String(o.bindingId)); }
  if (o.kind) { cond.push('kind=?'); args.push(String(o.kind)); }
  if (o.from) { cond.push('at>=?'); args.push(Number(o.from)); }
  if (o.to) { cond.push('at<=?'); args.push(Number(o.to)); }
  const where = cond.length ? ' WHERE ' + cond.join(' AND ') : '';
  const limit = Math.max(1, Math.min(500, Number(o.limit) || 100));
  return open().prepare('SELECT * FROM audit_event' + where + ' ORDER BY at DESC LIMIT ' + limit).all(...args)
    .map(r => ({ id: r.id, at: r.at, kind: r.kind, twinId: r.twin_id || '', bindingId: r.binding_id || '', actor: r.actor || '', detail: json(r.detail_json, {}) }));
}

module.exports = {
  SCHEMA, dbFile, open, close, reset, sha, uid, iso, json,
  listTwins, getTwin, createTwin, updateTwin, deleteTwin,
  putCapability, getCapability,
  publishVersion, getVersion, listVersions, versionExists,
  createBinding, getBinding, getBindingByConv, listBindings, updateBinding,
  listMounts, insertMounts, revokeMounts, bumpBindingConfig,
  insertSnapshot, getSnapshot, latestSnapshot,
  getSession, putSession,
  createQa, getQa, getQaByMsg, updateQa, listQa, countQaSince, activeHandoff, lockThread,
  audit, listAudit
};
