'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const live = require('../../tools/fetch/worklog_live.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'sa-wlive-')); }
function mkVscdb(fp, rows) {
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const db = new DatabaseSync(fp);
  db.exec('CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT)');
  const ins = db.prepare('INSERT INTO ItemTable (key, value) VALUES (?, ?)');
  ins.run('lingma.chat.localHistory.test', JSON.stringify(rows));
  db.close();
}
function mkAgents(fp, rows) {
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  try { fs.unlinkSync(fp); } catch (e) { /* 首次不存在 */ }
  const db = new DatabaseSync(fp);
  db.exec('CREATE TABLE chats (id TEXT, name TEXT, created_at INTEGER, chat_type TEXT, deleted_at INTEGER, archived_at INTEGER)');
  const ins = db.prepare('INSERT INTO chats (id, name, created_at, chat_type) VALUES (?, ?, ?, ?)');
  for (const r of rows) ins.run(r.id, r.name, r.created_at, 'task');
  db.close();
}
function mkPaths(root) {
  return {
    stateFile: path.join(root, 'state.json'),
    outJs: path.join(root, 'out.js'),
    outJson: path.join(root, 'out.json'),
    statusFile: path.join(root, 'status.json'),
    ledgerJson: path.join(root, 'ledger.json')
  };
}

test('scanInstances discovers desktop and codex instances, honors exclude', () => {
  const t = tmpdir();
  mkVscdb(path.join(t, 'Qoder', 'User', 'globalStorage', 'state.vscdb'), []);
  mkVscdb(path.join(t, 'QoderCN', 'User', 'globalStorage', 'state.vscdb'), []);
  mkAgents(path.join(t, 'QoderWork', 'data', 'agents.db'), []);
  mkAgents(path.join(t, 'QwenWorkCN', 'data', 'agents.db'), []);
  fs.mkdirSync(path.join(t, 'Unrelated'), { recursive: true });
  const codex = path.join(t, 'session_index.jsonl');
  fs.writeFileSync(codex, '{"id":"a","thread_name":"t","updated_at":"2026-10-01T00:00:00Z"}\n');
  const found = live.scanInstances({ appSupport: t, codexIndex: codex });
  assert.deepEqual(found.map(x => x.kind).sort(), ['agents', 'agents', 'codex', 'vscdb', 'vscdb']);
  const excluded = live.scanInstances({ appSupport: t, codexIndex: codex, exclude: ['QoderCN', 'Codex'] });
  assert.deepEqual(excluded.map(x => x.instance).sort(), ['Qoder', 'QoderWork', 'QwenWorkCN']);
});

test('codex index parser reads id/title/updated_at and skips bad lines', () => {
  const t = tmpdir();
  const idx = path.join(t, 'session_index.jsonl');
  fs.writeFileSync(idx, [
    '{"id":"s1","thread_name":"测算 GPU","updated_at":"2026-10-10T01:00:00Z"}',
    '{"id":"s2","thread_name":"修复部署","updated_at":"2026-10-11T01:00:00Z"}',
    '{"broken":true}',
    'not-json'
  ].join('\n'));
  const r = live._private.fromCodex({ db: idx });
  assert.equal(r.sessions.length, 2);
  assert.equal(r.sessions[0].sessionId, 's1');
  assert.equal(r.sessions[0].title, '测算 GPU');
  assert.ok(r.sessions[0].lastTs > 0);
});

test('ruleStage hits keyword and returns null on miss', () => {
  assert.equal(live.ruleStage('客户 POC 测算报价').stageId, 'validate');
  assert.equal(live.ruleStage('打开').stageId, null);
});

test('aiClassify validates stage ids and tolerates bad entries', async () => {
  const items = [
    { key: 'k1', instance: 'Qoder', date: '2026-10-16', title: 'A' },
    { key: 'k2', instance: 'Qoder', date: '2026-10-16', title: 'B' }
  ];
  const askJson = async () => ({ ok: true, data: { items: [
    { key: 'k1', stage: 'delivery', confidence: 'high' },
    { key: 'k2', stage: 'not-a-stage', confidence: 'high' },
    { stage: 'reuse' }
  ] }, engine: 'fake', model: 'fake' });
  const r = await live.aiClassify(items, { askJson });
  assert.equal(r.ok, true);
  assert.deepEqual(r.map.get('k1'), { stageId: 'delivery', confidence: 'high' });
  assert.deepEqual(r.map.get('k2'), { stageId: null, confidence: 'low' });
});

test('obsidian source parses frontmatter tags and maps stage, deep link format', () => {
  const t = tmpdir();
  const vault = path.join(t, 'MyVault');
  fs.mkdirSync(path.join(vault, '.obsidian'), { recursive: true });
  fs.mkdirSync(path.join(vault, 'notes'), { recursive: true });
  fs.writeFileSync(path.join(vault, 'notes', 'a.md'), '---\ntags: [测算, 客户/示例信息]\ntitle: PPU 吞吐测算\ncreated: 2026-10-10\n---\n# PPU 吞吐测算\n参见 [[示例信息]] 与 [[KAP-2027]]\n');
  fs.writeFileSync(path.join(vault, '欢迎.md'), '# 欢迎\n模板页不应入清单\n');
  const head = live.parseMdHead(fs.readFileSync(path.join(vault, 'notes', 'a.md'), 'utf8'));
  assert.deepEqual(head.tags, ['测算', '客户/示例信息']);
  assert.equal(head.title, 'PPU 吞吐测算');
  assert.deepEqual(head.links, ['示例信息', 'KAP-2027']);
  const model = require('../../assets/models/workflow-model.js');
  assert.equal(model.obsidianStageOf(head.tags), 'validate');
  assert.equal(model.obsidianStageOf(['复盘', '案例']), 'reuse');
  assert.equal(model.obsidianStageOf(['随便']), null);
  const r = live.scanVault({ name: 'MyVault', path: vault }, 0);
  assert.equal(r.sessions.length, 1);
  assert.equal(r.sessions[0].title, 'PPU 吞吐测算');
  assert.match(r.sessions[0].url, /^obsidian:\/\/open\?vault=MyVault&file=notes%2Fa$/);
  /* 家目录直挂大目录默认排除 */
  const reg = path.join(t, 'obsidian.json');
  fs.writeFileSync(reg, JSON.stringify({ vaults: {
    a: { path: vault, open: true },
    b: { path: path.join(os.homedir(), 'Documents'), open: false },
    c: { path: path.join(t, '.hidden'), open: false }
  } }));
  const found = live.discoverVaults(reg, {});
  assert.deepEqual(found.map(v => v.name), ['MyVault']);
  const wl = live.discoverVaults(reg, { obsidianVaults: ['nope'] });
  assert.deepEqual(wl, []);
});

test('runOnce baselines history, skips in-flight sessions, dedupes on second run', async () => {
  const t = tmpdir();
  const now = Date.now();
  mkVscdb(path.join(t, 'Qoder', 'User', 'globalStorage', 'state.vscdb'), [
    { sessionId: 'old', title: '十天前的部署排障', timestamp: now - 10 * 86400000 },
    { sessionId: 'recent', title: '昨天的 POC 测算', timestamp: now - 86400000 },
    { sessionId: 'flying', title: '进行中的会话', timestamp: now - 60000 }
  ]);
  const codex = path.join(t, 'session_index.jsonl');
  fs.writeFileSync(codex, '{"id":"cx1","thread_name":"Codex 客户材料","updated_at":"' + new Date(now - 86400000).toISOString() + '"}\n');
  const paths = mkPaths(t);
  fs.writeFileSync(paths.ledgerJson, JSON.stringify({ rows: [{ sourceKey: 'qoder:Qoder:recent' }] }));

  const cfg = { ai: false, silenceMin: 10, maxItems: 500, watchDirs: [], exclude: [] };
  const r1 = await live.runOnce({ cfg, paths, appSupport: t, codexIndex: codex, obsidianReg: path.join(t, "no-obs.json") });
  assert.equal(r1.fresh, 2);
  const snap1 = JSON.parse(fs.readFileSync(paths.outJson, 'utf8'));
  assert.equal(snap1.items.length, 2);
  const keys = snap1.items.map(x => x.key).sort();
  assert.deepEqual(keys, ['codex:Codex:cx1', 'qoder:Qoder:recent']);
  assert.equal(snap1.items.find(x => x.key === 'qoder:Qoder:recent').ledger, true);
  assert.equal(snap1.items.find(x => x.key === 'codex:Codex:cx1').ledger, false);
  assert.equal(snap1.items.find(x => x.key === 'qoder:Qoder:recent').stageId, 'validate');
  assert.ok(fs.existsSync(paths.outJs));

  const r2 = await live.runOnce({ cfg, paths, appSupport: t, codexIndex: codex, obsidianReg: path.join(t, "no-obs.json") });
  assert.equal(r2.fresh, 0);
  assert.equal(r2.changed, false);
  const snap2 = JSON.parse(fs.readFileSync(paths.outJson, 'utf8'));
  assert.equal(snap2.items.length, 2);
});

test('runOnce picks up new sessions after baseline without re-adding old ones', async () => {
  const t = tmpdir();
  const now = Date.now();
  const db = path.join(t, 'QoderWork', 'data', 'agents.db');
  mkAgents(db, [{ id: 'a1', name: '首日任务', created_at: Math.floor((now - 86400000) / 1000) }]);
  const paths = mkPaths(t);
  fs.writeFileSync(paths.ledgerJson, JSON.stringify({ rows: [] }));
  const cfg = { ai: false, silenceMin: 10, maxItems: 500, watchDirs: [], exclude: [] };
  const r1 = await live.runOnce({ cfg, paths, appSupport: t, codexIndex: path.join(t, 'none.jsonl'), obsidianReg: path.join(t, 'no-obs.json') });
  assert.equal(r1.fresh, 1);
  /* 模拟运行间隔后新增任务：库 mtime 变化 → 重扫 */
  mkAgents(db, [
    { id: 'a1', name: '首日任务', created_at: Math.floor((now - 86400000) / 1000) },
    { id: 'a2', name: '新拓新调研', created_at: Math.floor((now - 3600000) / 1000) }
  ]);
  const r2 = await live.runOnce({ cfg, paths, appSupport: t, codexIndex: path.join(t, 'none.jsonl'), force: true, obsidianReg: path.join(t, 'no-obs.json') });
  assert.equal(r2.fresh, 1);
  const snap = JSON.parse(fs.readFileSync(paths.outJson, 'utf8'));
  assert.equal(snap.items.length, 2);
  assert.equal(snap.items.find(x => x.key === 'qoder:QoderWork:a2').stageId, 'insight');
});
