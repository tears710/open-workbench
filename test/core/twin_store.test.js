'use strict';
/* 分身本地库 v1→v2 迁移：只加列不重建，旧数据可读；新表可写可清 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const store = require('../../scripts/lib/twin/store');

function tmpDb() {
  const fp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sa-twin-mig-')), 'twins.db');
  process.env.OW_TWIN_DB = fp;
  return fp;
}

const V1_SCHEMA = `
CREATE TABLE binding(
  id TEXT PRIMARY KEY, twin_id TEXT NOT NULL, version TEXT NOT NULL, channel TEXT NOT NULL,
  conv_id TEXT NOT NULL, conv_name TEXT, cust_keys TEXT, group_type TEXT NOT NULL,
  mode TEXT NOT NULL, trigger TEXT NOT NULL, keywords TEXT, oncall_uid TEXT, quiet_hours TEXT,
  rate_limit INTEGER, max_reply_chars INTEGER, status TEXT NOT NULL,
  fail_streak INTEGER NOT NULL DEFAULT 0, config_rev INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE session_map(
  binding_id TEXT PRIMARY KEY, cloud_agent_id TEXT, cloud_env_id TEXT, cloud_session_id TEXT,
  last_event_id TEXT, last_active_at INTEGER, state TEXT
);
CREATE TABLE twin_version(
  id TEXT PRIMARY KEY, twin_id TEXT NOT NULL, version TEXT NOT NULL, model TEXT, system TEXT,
  context_pack_id TEXT, toolset_json TEXT, policy_json TEXT, run_json TEXT, hash TEXT NOT NULL,
  created_by TEXT, created_at INTEGER NOT NULL, published_at INTEGER NOT NULL,
  UNIQUE(twin_id, version)
);
CREATE TABLE twin(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, avatar TEXT, role TEXT NOT NULL, owner_uid TEXT,
  oncall_uid TEXT, intro TEXT, status TEXT NOT NULL, current_version TEXT, draft_json TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
`;

test('v1 库打开即迁移到 v2：补列、保数据、可重复执行', function () {
  const fp = tmpDb();
  const raw = new DatabaseSync(fp);
  raw.exec(V1_SCHEMA);
  raw.exec("INSERT INTO binding(id,twin_id,version,channel,conv_id,group_type,mode,trigger,status,created_at,updated_at)"
    + " VALUES('b1','t1','v1','dingtalk','conv-1','customer','draft','mention','active',1,1)");
  raw.exec("INSERT INTO session_map(binding_id,cloud_session_id) VALUES('b1','sess-1')");
  raw.exec('PRAGMA user_version = 1');
  raw.close();

  const db = store.open();
  assert.strictEqual(db.prepare('PRAGMA user_version').get().user_version, store.SCHEMA_VERSION);
  assert.strictEqual(store.getBinding('b1').harness, 'qca', '旧绑定默认 qca');
  assert.strictEqual(store.getSession('b1').backend, 'qca', '旧会话默认 qca');
  const m = store.migrate(db);
  assert.deepStrictEqual(m.changed, [], '已迁移库再迁移不改任何列');
  assert.strictEqual(m.from, store.SCHEMA_VERSION);
  store.close();
});

test('新库一次性建到 v2：表与列齐全', function () {
  const fp = tmpDb();
  const db = store.open();
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
  for (const t of ['harness_profile', 'observation', 'observation_cursor', 'proposal']) {
    assert.ok(tables.indexOf(t) > -1, '缺表 ' + t);
  }
  assert.ok(db.prepare('PRAGMA table_info(binding)').all().some(r => r.name === 'harness'));
  assert.ok(db.prepare('PRAGMA table_info(twin_version)').all().some(r => r.name === 'harness_profile_id'));
  store.close();
});

test('harness_profile / observation / cursor / proposal 读写与 reset', function () {
  tmpDb();
  store.open();
  const hp = store.createHarnessProfile({
    twinId: 't1', name: 'QoderWake 帮哥', backend: 'qoderwake', agentRef: 'agent-1',
    model: 'qwen-plus', params: { temperature: 0.2 }, dataClassCeiling: 'L2',
    toolPolicy: { kb: true }, fallback: { backend: 'qca' }
  });
  assert.ok(hp.id.indexOf('hp_') === 0);
  assert.strictEqual(hp.hash.length, 16);
  assert.strictEqual(store.listHarnessProfiles('t1')[0].agentRef, 'agent-1');

  store.putObservation({
    scopeKind: 'twin', scopeId: 't1', backend: 'qoderwake', ttlMs: 60000,
    status: 'ok', payload: { counts: { groups: 0 }, notes: ['还没有群'] }
  });
  const ob = store.getObservation('twin', 't1', 'qoderwake');
  assert.strictEqual(ob.status, 'ok');
  assert.strictEqual(ob.payload.counts.groups, 0);
  assert.ok(ob.hash.length >= 16);

  store.putObservationCursor({ scopeKind: 'twin', scopeId: 't1', cursor: '42' });
  assert.strictEqual(store.getObservationCursor('twin', 't1').cursor, '42');

  const p = store.createProposal({
    twinId: 't1', bindingId: 'b1', backend: 'qoderwake', kind: 'persona',
    baseHash: 'base-1', target: { file: 'PERSONA.md' }, diff: [{ op: 'add', line: '+ 先结论' }]
  });
  assert.strictEqual(p.status, 'pending');
  const decided = store.updateProposal(p.id, { status: 'approved', decidedBy: 'owner', decidedAt: 123 });
  assert.strictEqual(decided.status, 'approved');
  assert.strictEqual(store.listProposals({ twinId: 't1', status: 'approved' }).length, 1);

  store.reset();
  assert.deepStrictEqual(store.listHarnessProfiles('t1'), []);
  assert.strictEqual(store.getObservation('twin', 't1', 'qoderwake'), null);
  assert.strictEqual(store.getObservationCursor('twin', 't1'), null);
  assert.deepStrictEqual(store.listProposals({ twinId: 't1' }), []);
  store.close();
});
