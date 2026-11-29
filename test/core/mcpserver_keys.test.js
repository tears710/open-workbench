'use strict';
/* MCP 服务 key 库：add/verify/list/revoke、哈希存储纪律、0600 权限、令牌桶、mtime 热重载、容错 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const keys = require('../../scripts/lib/mcpserver/keys');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-mcpkeys-'));
const KEY_FILE = path.join(HOME, 'mcp-keys.json');

test.before(() => { process.env.OW_HOME = HOME; });
test.after(() => { delete process.env.OW_HOME; fs.rmSync(HOME, { recursive: true, force: true }); });

test('enabled：无文件 false；add 后 true；全部吊销后 false', () => {
  assert.equal(keys.enabled(), false);
  const { key } = keys.add('first', {});
  assert.equal(keys.enabled(), true);
  keys.revoke('1');
  assert.equal(keys.enabled(), false);
  assert.ok(key.startsWith('owk_'));
});

test('add：明文只出现在返回值；文件只存哈希与 hint（0600）', () => {
  const { key, record } = keys.add('qoder', { scopes: ['live', 'meta'], note: '宿主A' });
  const hash = require('crypto').createHash('sha256').update(key).digest('hex');
  const raw = fs.readFileSync(KEY_FILE, 'utf8');
  assert.ok(raw.indexOf(key) < 0, '明文 key 不得落盘');
  assert.ok(raw.indexOf(hash) >= 0, 'sha256 哈希在文件中');
  assert.equal(record.hint, key.slice(0, 12));
  assert.deepEqual(record.scopes, ['live', 'meta']);
  assert.equal(record.note, '宿主A');
  const st = fs.statSync(KEY_FILE);
  assert.equal(st.mode & 0o777, 0o600, 'key 文件必须 0600');
});

test('verify：正确 key 放行并刷新 lastUsedAt；错误/吊销拒绝', () => {
  const { key } = keys.add('agent', {});
  const rec = keys.verify(key);
  assert.ok(rec);
  assert.ok(rec.lastUsedAt, 'verify 即记录使用时间（内存口径）');
  assert.equal(keys.verify('owk_' + '0'.repeat(32)), null);
  assert.equal(keys.verify('garbage'), null);
  assert.equal(keys.verify(key + 'x'), null);
  const id = rec.id;
  keys.revoke(String(id));
  assert.equal(keys.verify(key), null, '吊销后同 key 拒绝');
});

test('list/state：出站视图不含 hash 字段；revoked 带标记', () => {
  const { key, record } = keys.add('tmp', {});
  const dump = JSON.stringify(keys.list());
  assert.ok(dump.indexOf('"hash"') < 0, 'list 视图不得带 hash');
  assert.ok(dump.indexOf(key) < 0, 'list 视图不得带明文');
  keys.revoke(record.hint);
  const hit = keys.list().find(k => k.id === record.id);
  assert.ok(hit.revokedAt);
  const st = keys.state();
  assert.equal(st.total >= 1, true);
  assert.equal(st.active >= 0, true);
  assert.equal(st.file, KEY_FILE);
});

test('revoke：按 id / hint / 完整 key 三种口径均可吊销', () => {
  const a = keys.add('byid', {});
  assert.ok(keys.revoke(String(a.record.id)));
  const b = keys.add('byhint', {});
  assert.ok(keys.revoke(b.record.hint));
  const c = keys.add('bykey', {});
  assert.ok(keys.revoke(c.key));
  assert.equal(keys.revoke('no-such'), null);
});

test('限流：每 key 独立令牌桶，capacity 可覆盖；不同 key 互不影响', () => {
  const a = keys.add('burst', { capacity: 2, refillPerSec: 0.01 });
  const b = keys.add('calm', { capacity: 5, refillPerSec: 0.01 });
  const ra = keys.verify(a.key), rb = keys.verify(b.key);
  assert.equal(keys.allow(ra), true);
  assert.equal(keys.allow(ra), true);
  assert.equal(keys.allow(ra), false, 'a 桶容量 2 已耗尽');
  assert.equal(keys.allow(rb), true, 'b 桶独立计数');
  assert.equal(keys.allow(rb), true);
  assert.equal(keys.allow(rb), true);
  assert.equal(keys.allow(rb), true);
  assert.equal(keys.allow(rb), true);
  assert.equal(keys.allow(rb), false);
});

test('热重载：外部改文件（CLI 吊销）下一请求即生效；损坏记录被丢弃不拖垮全体', () => {
  const { key, record } = keys.add('hot', {});
  assert.ok(keys.verify(key));
  /* 模拟另一进程（mcpkeys CLI）写盘：直接改 mcp-keys.json */
  const doc = JSON.parse(fs.readFileSync(KEY_FILE, 'utf8'));
  const hit = doc.keys.find(k => k.id === record.id);
  hit.revokedAt = new Date().toISOString();
  fs.writeFileSync(KEY_FILE, JSON.stringify(doc));
  assert.equal(keys.verify(key), null, '文件变更（mtime 变化）后立即重读');

  const other = keys.add('survivor', {});
  assert.ok(keys.verify(other.key), '未动过的 key 不受影响');

  /* 结构损坏：无 hash 的记录丢弃，合法记录保留 */
  const doc2 = JSON.parse(fs.readFileSync(KEY_FILE, 'utf8'));
  doc2.keys.push({ id: 999, name: 'broken' });
  fs.writeFileSync(KEY_FILE, JSON.stringify(doc2));
  assert.ok(keys.verify(other.key), '坏记录不拖垮整库');
  assert.equal(keys.list().some(k => k.id === 999), false);
});

test('scopes 清洗：未知 scope 丢弃；非法（非数组）回退默认收缩集；空数组=无权限；pack:<id> 保留', () => {
  const a = keys.add('weird', { scopes: ['live', 'nope', 'kb', 'pack:demo-pack', 'pack:Bad'] });
  assert.deepEqual(a.record.scopes, ['live', 'kb', 'pack:demo-pack'], 'pack scope 不被白名单静默丢弃');
  const doc = JSON.parse(fs.readFileSync(KEY_FILE, 'utf8'));
  const hit = doc.keys.find(k => k.id === a.record.id);
  hit.scopes = 'not-an-array';
  fs.writeFileSync(KEY_FILE, JSON.stringify(doc));
  assert.deepEqual(keys.verify(a.key).scopes, keys.DEFAULT_SCOPES, '非数组回退默认收缩集');
  hit.scopes = [];
  fs.writeFileSync(KEY_FILE, JSON.stringify(doc));
  assert.deepEqual(keys.verify(a.key).scopes, [], '显式空 = 无任何权限');
});

test('keys.SCOPE 枚举与 DEFAULT_LIMIT 常量口径', () => {
  assert.deepEqual(keys.SCOPES, ['live', 'snapshot', 'kb', 'report', 'meta', 'task']);
  assert.deepEqual(keys.DEFAULT_SCOPES, ['snapshot', 'kb', 'meta', 'task']);
  assert.equal(keys.isScope('live'), true);
  assert.equal(keys.isScope('pack:demo'), true);
  assert.equal(keys.isScope('pack:Bad'), false);
  assert.equal(keys.isScope('nope'), false);
  assert.equal(keys.DEFAULT_LIMIT.capacity, 20);
  assert.equal(keys.DEFAULT_LIMIT.refillPerSec, 0.2);
});
