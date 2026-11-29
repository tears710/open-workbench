'use strict';
/* observe 干跑模式（scripts/lib/observe.js + reply/notify 挂载点）：modeOf / wouldAct / 白名单 / 双挂载 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const observeMod = require('../../scripts/lib/observe');
const config = require('../../scripts/lib/config');
const replyLive = require('../../scripts/lib/live/reply');
const notify = require('../../scripts/lib/notify');

function mkRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-obs-'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  return root;
}
function fakeLedger() {
  const rows = [];
  return {
    enabled: () => true,
    append: r => { rows.push(r); return { ok: true }; },
    rows: rows
  };
}

test('modeOf：缺省 act；config 覆盖生效；OW_OBSERVE=off 恒 act', function () {
  const mkObs = cfg => observeMod.create({ cfg: () => cfg || {}, ledger: null });
  const a = mkObs();
  assert.equal(a.modeOf('reply.notify'), 'act');
  const b = mkObs({ observe: { rules: { 'reply.notify': { mode: 'observe' } } } });
  assert.equal(b.modeOf('reply.notify'), 'observe');
  assert.equal(b.modeOf('report.reminder'), 'act');
  const old = process.env.OW_OBSERVE;
  process.env.OW_OBSERVE = 'off';
  try { assert.equal(b.modeOf('reply.notify'), 'act'); }
  finally { if (old === undefined) delete process.env.OW_OBSERVE; else process.env.OW_OBSERVE = old; }
});

test('wouldAct：记账本 would_act 行且计数；摘要截断 160', function () {
  const led = fakeLedger();
  const obs = observeMod.create({ cfg: () => ({ observe: { rules: { 'reply.notify': { mode: 'observe' } } } }), ledger: led });
  const r = obs.wouldAct('reply.notify', 'x'.repeat(300));
  assert.equal(r.ok, true);
  assert.equal(led.rows.length, 1);
  assert.equal(led.rows[0].decision, 'would_act');
  assert.equal(led.rows[0].source, 'reply.notify');
  assert.ok(String(led.rows[0].ref.summary).length <= 160, '摘要截断');
  assert.equal(obs.stats().rules[0].observed, 1);
});

test('config.sanitize：只收白名单规则的 mode，白名单外丢弃', function () {
  const out = config.sanitize({ observe: { mode: 'on', rules: { 'reply.notify': { mode: 'observe' }, 'report.reminder': { mode: 'notify' }, 'evil.rule': { mode: 'observe' } } } });
  assert.deepEqual(out.observe, { mode: 'on', rules: { 'reply.notify': { mode: 'observe' }, 'report.reminder': { mode: 'notify' } } });
});

test('reply 挂载：observe 下 pushNotify 零入队、逐条 wouldAct（tick 驱动真实分支）', async function () {
  const root = mkRoot();
  const led = fakeLedger();
  const obs = observeMod.create({ cfg: () => ({ observe: { rules: { 'reply.notify': { mode: 'observe' } } } }), ledger: led });
  const enqueued = [];
  const items = [
    { id: 'a', fp: 'fpa', convName: '客户A', urgency: 'urgent' },
    { id: 'b', fp: 'fpb', convName: '客户B', urgency: 'high' },
    { id: 'c', fp: 'fpc', convName: '内部群', urgency: 'mid' }
  ];
  const w = replyLive.create({
    root: root,
    cfg: () => ({ replyAi: { mode: 'auto', intervalMs: 60000, notify: true, notifyMax: 5 } }),
    busyFn: () => null,
    bus: null,
    observe: obs,
    ledger: null,
    admit: null,
    enqueue: (r, raw) => { enqueued.push(raw.id); return { ok: true }; },
    collector: () => ({ items: items, stats: { total: 3, high: 2 } }),
    decideEngine: () => ({ ready: false, note: 'test' }),
    classify: () => ({ ok: false, ruled: 0, judged: 0 })
  });
  await w.runNow();
  assert.equal(enqueued.length, 0, 'observe 下不得入队');
  const rows = led.rows.filter(r => r.decision === 'would_act');
  assert.equal(rows.length, 2, '只有白名单内 urgent/high 两条记 would_act');
  assert.ok(rows.every(r => r.source === 'reply.notify'));
});

test('notify 挂载：日报提醒 observe 下不落 inbox、记 would_act', async function () {
  const root = mkRoot();
  fs.mkdirSync(path.join(root, 'tools'), { recursive: true });
  fs.mkdirSync(path.join(root, 'data', 'notifications'), { recursive: true });
  const ids = { topic: 'a1', dept: 'a2', workStatus: 'a3', date: 'a4', followup: 'a5', opportunity: 'a6', risk: 'a7', other: 'a8' };
  fs.writeFileSync(path.join(root, 'tools', 'daily_report.json'), JSON.stringify({ baseId: 'Bx1', tableId: 'T1', fields: Object.fromEntries(Object.entries(ids).map(([k, v]) => [k, { id: v }])) }));
  const bj = new Date(Date.now() + 8 * 3600 * 1000);
  const hhmm = String(bj.getUTCHours()).padStart(2, '0') + ':' + String(bj.getUTCMinutes()).padStart(2, '0');
  fs.writeFileSync(path.join(root, 'tools', 'notifier.json'), JSON.stringify({ rules: { reportReminder: { at: hhmm, weekdays: [bj.getUTCDay()] } } }));
  const led = fakeLedger();
  const obs = observeMod.create({ cfg: () => ({ observe: { rules: { 'report.reminder': { mode: 'observe' } } } }), ledger: led });
  const r = await notify.reminderTick({
    root: root, cfg: notify.loadConfig(root) || {}, nowMs: Date.now(), observe: obs,
    deps: { outboxToday: () => Promise.resolve({ n: 0 }) }
  });
  assert.equal(r.fired, false);
  assert.equal(r.reason, 'observe');
  assert.equal(led.rows.filter(x => x.decision === 'would_act').length, 1);
  assert.ok(!fs.existsSync(path.join(root, 'data', 'notifications', 'inbox.json')), '不落 inbox');
});
