'use strict';
/* 一次性审批令牌：签发 / 消费 / 过期 / 吊销 / 绑定 / 账本权限 / CLI 闭环 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const A = require('../../scripts/lib/approvals');

const root = path.join(__dirname, '..', '..');

function env(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-approvals-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  let now = Date.parse('2026-11-26T10:00:00Z');
  const svc = A.create({ home, now: () => now });
  return { home, svc, svcAt: ms => { now = ms; }, file: path.join(home, 'approvals.json') };
}

test('issue → consume 单次有效，绑定 kind + ref', (t) => {
  const e = env(t);
  const r = e.svc.issue({ kind: 'report.weekly', ref: 'W47' });
  assert.equal(r.ok, true);
  assert.match(r.approval.id, A.ID_RE);
  assert.equal(r.approval.state, 'issued');
  assert.equal(r.approval.ref, 'W47');

  assert.equal(e.svc.consume({ id: r.approval.id, kind: 'crs.scan', ref: 'W47' }).code, 'kind_mismatch');
  assert.equal(e.svc.consume({ id: r.approval.id, kind: 'report.weekly', ref: 'W48' }).code, 'ref_mismatch');

  const ok = e.svc.consume({ id: r.approval.id, kind: 'report.weekly', ref: 'W47', usedBy: 'agent:qoder' });
  assert.equal(ok.ok, true);
  assert.equal(ok.approval.state, 'used');
  assert.equal(ok.approval.usedBy, 'agent:qoder');

  const again = e.svc.consume({ id: r.approval.id, kind: 'report.weekly', ref: 'W47' });
  assert.equal(again.code, 'used');
  assert.equal(e.svc.list({ state: 'used' }).count, 1);
});

test('过期 / 吊销 / 未知 id', (t) => {
  const e = env(t);
  const a = e.svc.issue({ kind: 'crs.scan', ttlMs: 1000 }).approval;
  e.svcAt(Date.parse(a.expiresAt) + 1);
  assert.equal(e.svc.consume({ id: a.id, kind: 'crs.scan' }).code, 'expired');
  assert.equal(e.svc.list().items[0].state, 'expired');

  const b = e.svc.issue({ kind: 'crs.scan' }).approval;
  assert.equal(e.svc.revoke(b.id).ok, true);
  assert.equal(e.svc.consume({ id: b.id, kind: 'crs.scan' }).code, 'revoked');

  const used = e.svc.issue({ kind: 'crs.scan' }).approval;
  e.svc.consume({ id: used.id, kind: 'crs.scan' });
  assert.equal(e.svc.revoke(used.id).code, 'used');

  assert.equal(e.svc.consume({ id: 'apr_nope0000', kind: 'crs.scan' }).code, 'not_found');
  assert.equal(e.svc.consume({ id: 'bad', kind: 'crs.scan' }).code, 'bad_id');
  assert.equal(e.svc.issue({}).code, 'bad_kind');
});

test('by 绑定与 ttl 上限；账本 0600、正文裁剪', (t) => {
  const e = env(t);
  const a = e.svc.issue({ kind: 'reply.triage.run', by: 'agent:qoder', note: 'x'.repeat(300) }).approval;
  assert.equal(e.svc.consume({ id: a.id, kind: 'reply.triage.run', by: 'agent:other' }).code, 'by_mismatch');
  assert.equal(e.svc.consume({ id: a.id, kind: 'reply.triage.run', by: 'agent:qoder' }).ok, true);
  if (process.platform !== 'win32') assert.equal(fs.statSync(e.file).mode & 0o777, 0o600);

  const long = e.svc.issue({ kind: 'crs.scan', ttlMs: 99 * 60000 }).approval;
  const span = Date.parse(long.expiresAt) - Date.parse(long.issuedAt);
  assert.equal(span, A.MAX_TTL_MS, 'ttl 上限 30 分钟');
  assert.ok(a.note.length <= 120);
});

test('CLI：issue → list → revoke 闭环', (t) => {
  const e = env(t);
  const run = (argv) => execFileSync(process.execPath, [path.join(root, 'scripts', 'approvals.js')].concat(argv), {
    env: Object.assign({}, process.env, { OW_HOME: e.home }), encoding: 'utf8', timeout: 20000
  });
  const out = run(['issue', '--kind', 'report.weekly', '--ref', 'W47', '--ttl', '5']);
  const id = (out.match(/apr_[a-z0-9]+/) || [])[0];
  assert.ok(id, out);
  const rows = JSON.parse(run(['list', '--json']));
  assert.equal(rows.items.length, 1);
  assert.equal(rows.items[0].id, id);
  assert.equal(rows.items[0].state, 'issued');
  run(['revoke', id]);
  const after = JSON.parse(run(['list', '--json', '--state', 'revoked']));
  assert.equal(after.items[0].id, id);
  let usage = '';
  try { run([]); } catch (err) { usage = String(err.stderr || ''); }
  assert.match(usage, /用法/, '无参数给用法');
});
