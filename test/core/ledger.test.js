'use strict';
/* 统一 Trigger 账本（scripts/lib/ledger.js）：append / 幂等 / 日切轮转 / 权限 / redact / query */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ledgerMod = require('../../scripts/lib/ledger');

const NOW = new Date(2026, 9, 18, 10, 0, 0).getTime();
const DAY = 86400000;

function mkRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-ledger-'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  return root;
}
function mk(o) {
  const opt = o || {};
  const root = opt.root || mkRoot();
  const led = ledgerMod.create({
    root: root,
    cfg: () => Object.assign({ ledger: opt.ledger || {} }, opt.cfg || {}),
    now: opt.now || (() => NOW),
    redactFn: opt.redactFn
  });
  return { root, led };
}
function rec(over) {
  return Object.assign({
    id: 't-' + Math.random().toString(36).slice(2, 10),
    source: 'test', trigger: 'tick',
    gate: { pass: true, reason: 'ok', level: 'rule' }
  }, over || {});
}
function linesOf(fp) {
  return fs.readFileSync(fp, 'utf8').split('\n').filter(s => s.trim()).map(s => JSON.parse(s));
}

test('append 落盘：0600 文件 / 0700 目录 / 行结构 / stats', function () {
  const { root, led } = mk();
  const r = led.append(rec({ id: 'a1', decision: 'accept', ref: { n: 1 } }));
  assert.equal(r.ok, true);
  const fp = path.join(root, 'data', 'ledger', '2026-10-18.jsonl');
  assert.ok(fs.existsSync(fp));
  assert.equal(fs.statSync(path.join(root, 'data', 'ledger')).mode & 0o777, 0o700);
  assert.equal(fs.statSync(fp).mode & 0o777, 0o600);
  const rows = linesOf(fp);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].v, 1);
  assert.equal(rows[0].id, 'a1');
  assert.equal(rows[0].decision, 'accept');
  assert.equal(rows[0].gate.pass, true);
  assert.equal(rows[0].gate.level, 'rule');
  assert.equal(rows[0].ref, '{"n":1}');
  const st = led.stats();
  assert.equal(st.enabled, true);
  assert.equal(st.lines, 1);
  assert.ok(st.lastAt);
});

test('幂等：同 id 二次 append 跳过且不写第二行', function () {
  const { root, led } = mk();
  assert.equal(led.append(rec({ id: 'dup-1' })).ok, true);
  const r2 = led.append(rec({ id: 'dup-1' }));
  assert.equal(r2.ok, false);
  assert.equal(r2.code, 'duplicate');
  const fp = path.join(root, 'data', 'ledger', '2026-10-18.jsonl');
  assert.equal(linesOf(fp).length, 1);
});

test('bad_id 拒绝；ref 超长截断到 512 字符', function () {
  const { root, led } = mk();
  assert.equal(led.append(rec({ id: 'bad id!' })).code, 'bad_id');
  assert.equal(led.append(rec({ id: 'x', ref: '！'.repeat(900) })).ok, true);
  const rows = linesOf(path.join(root, 'data', 'ledger', '2026-10-18.jsonl'));
  assert.equal(rows[0].ref.length, 512);
});

test('redact 兜底：40+ hex 与 token 键值不落原文', function () {
  const { root, led } = mk();
  const secret = 'deadbeef' + '0123456789abcdef' + '0123456789abcdef' + 'cafe';  /* 40 hex */
  led.append(rec({ id: 'secret-1', ref: 'token=' + secret + '&x=1' }));
  const raw = fs.readFileSync(path.join(root, 'data', 'ledger', '2026-10-18.jsonl'), 'utf8');
  assert.ok(!raw.includes(secret), '原文长 hex 不得落盘');
  assert.ok(!/token=[A-Za-z0-9]{40,}/.test(raw), 'token 键值不得落盘');
});

test('写失败静默：root 指向文件时 append 返回 write_error 不抛', function () {
  const root = mkRoot();
  fs.writeFileSync(path.join(root, 'data', 'ledger'), 'occupied');
  const led = ledgerMod.create({ root: root, cfg: () => ({}), now: () => NOW });
  assert.doesNotThrow(() => led.append(rec({ id: 'w1' })));
  assert.equal(led.append(rec({ id: 'w2' })).code, 'write_error');
});

test('日切：跨天开新文件，query 按时间窗倒序过滤', function () {
  let t = NOW;
  const led = ledgerMod.create({ root: mkRoot(), cfg: () => ({}), now: () => t });
  led.append(rec({ id: 'd1', source: 'a', thread: 'th1' }));
  led.append(rec({ id: 'd2', source: 'b', thread: 'th1' }));
  t += DAY;
  led.append(rec({ id: 'd3', source: 'a', thread: 'th2' }));
  const q1 = led.query({ source: 'a' });
  assert.deepEqual(q1.map(x => x.id).sort(), ['d1', 'd3']);
  const q2 = led.query({ thread: 'th1' });
  assert.deepEqual(q2.map(x => x.id).sort(), ['d1', 'd2']);
  const q3 = led.query({ since: new Date(NOW + DAY - 1000).toISOString() });
  assert.deepEqual(q3.map(x => x.id), ['d3']);
  const q4 = led.query({ limit: 1 });
  assert.equal(q4.length, 1);
});

test('单日超 maxDayBytes 加序号后缀轮转', function () {
  const { root, led } = mk({ ledger: { maxDayBytes: 600 } });
  for (let i = 0; i < 10; i++) led.append(rec({ id: 'rot-' + i, ref: '！'.repeat(100) }));
  const dir = path.join(root, 'data', 'ledger');
  const names = fs.readdirSync(dir).sort();
  assert.ok(names.length >= 2, '应出现 2026-10-18.1.jsonl 等序号文件');
  assert.ok(names[0].startsWith('2026-10-18'));
});

test('开关：OW_LEDGER=off 与 config mode off 均不写盘', function () {
  const root = mkRoot();
  const old = process.env.OW_LEDGER;
  process.env.OW_LEDGER = 'off';
  try {
    const led = ledgerMod.create({ root: root, cfg: () => ({}), now: () => NOW });
    assert.equal(led.enabled(), false);
    assert.equal(led.append(rec({ id: 'off1' })).code, 'disabled');
  } finally {
    if (old === undefined) delete process.env.OW_LEDGER; else process.env.OW_LEDGER = old;
  }
  const led2 = ledgerMod.create({ root: root, cfg: () => ({ ledger: { mode: 'off' } }), now: () => NOW });
  assert.equal(led2.append(rec({ id: 'off2' })).code, 'disabled');
  assert.ok(!fs.existsSync(path.join(root, 'data', 'ledger')));
});
