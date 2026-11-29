'use strict';
/* 分身群事件接线（T1）· scripts/lib/live/twinfeed.js
 *
 * 覆盖：
 *   ① 开关：默认关闭；twinFeed.mode auto/on 启用；OW_TWIN_FEED=off 硬关停（含运行中关停）
 *   ② 未绑定群 / 非 active 绑定跳过并记账（convId 只以哈希进账本）
 *   ③ 触发条件：沿用「@本人」，非 @ 的群消息不触发、不调 QCA
 *   ④ 去重：同一 message_id 双事件文件只生成一次草稿（进程内 seen + ingest 持久挡轮）
 *   ⑤ 隐私：正文不进日志、不进账本（整文件断言），账本只记元数据
 *   ⑥ 草稿进的是桥单例同一实例：事件草稿可经 twin.handle（HTTP 面）放行
 *   ⑦ 单源降级：坏事件文件不抛错、账本记 unavailable，后续事件照常；bus 其他事件忽略
 */
const test = require('node:test');
const { beforeEach } = test;
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.OW_HOME = process.env.OW_HOME || fs.mkdtempSync(path.join(os.tmpdir(), 'sa-twin-feed-'));
process.env.OW_TWIN_DB = ':memory:';

const store = require('../../scripts/lib/twin/store');
const twin = require('../../scripts/lib/twin');
const channel = require('../../scripts/lib/twin/channel/dingtalk');
const twinfeed = require('../../scripts/lib/live/twinfeed');
const busMod = require('../../scripts/lib/live/bus');
const ledgerMod = require('../../scripts/lib/ledger');

const NOW = Date.now();
const SENT = 'SENTINEL-FEED-客户在群里问的原话：这个方案的部署步骤是什么';
const ANSWER = '结论：按引用材料推进 [1]。';

beforeEach(function () {
  store.reset();
  channel.reset();
  twin.resetDefault();
  delete process.env.OW_TWIN_FEED;
});
process.on('exit', function () { store.close(); });

function fakeCatalog() {
  return {
    loads: function () { return { cases: { status: 'ok' }, ontology: true }; },
    measure: function (mounts) {
      return { itemCount: mounts.length, charCount: mounts.reduce((n, m) => n + (Number(m.item.charCount) || 0), 0) };
    },
    search: function (items) {
      return items.map(function (m) {
        return { ref: m.item.ref, title: m.item.name || m.item.ref, snippet: '材料摘要', sensitivity: m.item.sensitivity };
      });
    }
  };
}
function fakeQca() {
  const q = {
    configured: true,
    prompts: [],
    createAgent: async function () { return { id: 'agent_1' }; },
    createEnvironment: async function () { return { id: 'env_1' }; },
    createSession: async function () { return { id: 'sess_1' }; },
    ask: async function (sid, prompt) {
      q.prompts.push(prompt);
      return { answer: ANSWER, tokens: 12, toolCalls: [] };
    }
  };
  return q;
}
function fakeChannel() {
  const sent = [];
  return {
    sent: sent,
    send: async function (d) {
      sent.push(d);
      return { ok: true, messageId: 'mid_' + sent.length, delivery: 'sent', aiTag: true, chars: d.text.length };
    }
  };
}

/* 播种桥单例（与 twin.handle 同一 def）：fake qca/channel 注入，草稿正文只留内存 */
function seedSingleton() {
  const qca = fakeQca();
  const ch = fakeChannel();
  const inst = twin.getDefault({
    root: path.join(os.tmpdir(), 'sa-twin-feed-root'),
    store: store, catalog: fakeCatalog(), qca: qca, channel: ch,
    appSecret: 'test-secret', snapshotOnWrite: false, now: () => NOW
  });
  return { inst: inst, qca: qca, channel: ch };
}
async function call(inst, method, p, body) {
  let got = null;
  const u = new URL('http://127.0.0.1' + p);
  const handled = await inst.handle({
    m: method, url: u.pathname + u.search, u: u, body: body || {}, actor: '', headers: {},
    send: function (code, obj) { got = { code: code, obj: obj }; }
  });
  assert.notEqual(handled, false, 'route not matched: ' + method + ' ' + p);
  assert.ok(got, 'no response for ' + method + ' ' + p);
  return got;
}

const ITEMS = [
  { kind: 'kb', ref: 'kb:space/public', name: '公开文档', sensitivity: 'L1', charCount: 100, scope: { space: ['public'] } }
];
/* 与 twin_service.test.js 同口径的最小合规 behavior/runtime（publish 校验必填项） */
const BEHAVIOR = {
  tone: '专业', language: 'zh', maxChars: 300, citeRequired: true,
  prohibited: ['quote', 'commit', 'poc'], escalation: '不确定时转人工'
};
const RUNTIME = { model: 'auto', maxTurns: 6, timeoutMs: 20000, concurrency: 1, dailyTokenCap: 50000, node: 'local' };
/* 建分身 → 发布 → 入驻内部群（trigger 默认 at），返回绑定 */
async function setupBinding(inst, convId, trigger) {
  const created = await call(inst, 'POST', '/twins', { name: '接线助手', role: 'presales', ownerUid: 'u_owner' });
  assert.equal(created.code, 200, JSON.stringify(created.obj));
  const id = created.obj.twin.id;
  const cap = await call(inst, 'PUT', '/twins/' + id + '/context', { capability: { gradeCap: 'L2', items: ITEMS } });
  assert.equal(cap.code, 200, JSON.stringify(cap.obj));
  const patched = await call(inst, 'PATCH', '/twins/' + id, { draft: { behavior: BEHAVIOR, runtime: RUNTIME, toolset: ['kb.search'] } });
  assert.equal(patched.code, 200, JSON.stringify(patched.obj));
  const pub = await call(inst, 'POST', '/twins/' + id + '/publish', {});
  assert.equal(pub.code, 200, JSON.stringify(pub.obj));
  const detail = await call(inst, 'GET', '/twins/' + id);
  const items = detail.obj.capability.items.map(it => ({ itemId: it.id, mountMode: 'materialize' }));
  const b = await call(inst, 'POST', '/bindings', {
    twinId: id, version: pub.obj.version.version, convId: convId, convName: '内部协作群',
    groupType: 'internal', mode: 'draft', trigger: trigger || 'at', items: items
  });
  assert.equal(b.code, 200, JSON.stringify(b.obj));
  return b.obj.binding;
}

/* 每个用例独立工作区：事件目录 + 账本目录互不串味 */
function workspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-feed-ws-'));
  const eventsDir = path.join(root, 'data', 'dingtalk-events');
  fs.mkdirSync(eventsDir, { recursive: true });
  const bus = busMod.create();
  const logs = [];
  const cfgObj = { twinFeed: { mode: 'auto' } };
  const ledger = ledgerMod.create({ root: root, cfg: () => ({}) });
  const feed = twinfeed.create({
    root: root, cfg: () => cfgObj, bus: bus, ledger: ledger,
    log: m => logs.push(String(m)), now: () => NOW
  });
  let n = 0;
  return {
    root: root, bus: bus, feed: feed, ledger: ledger, logs: logs, cfg: cfgObj,
    writeEvent: function (ev, name) {
      n += 1;
      const fp = path.join(eventsDir, (name || 'ev-test-' + n) + '.json');
      fs.writeFileSync(fp, JSON.stringify(ev) + '\n', { mode: 0o600 });
      return fp;
    },
    ledgerText: function () {
      const dir = path.join(root, 'data', 'ledger');
      let out = '';
      try {
        for (const f of fs.readdirSync(dir)) out += fs.readFileSync(path.join(dir, f), 'utf8');
      } catch { /* 尚未记账 */ }
      return out;
    }
  };
}
function atEvent(msgId, convId, text) {
  return {
    type: 'user_im_message_receive_at', message_id: msgId, conversation_id: convId,
    content: { text: '@分身 ' + (text || SENT) }, event_time: NOW, sender: '客户甲'
  };
}
async function waitFor(fn, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < (ms || 2000)) {
    if (fn()) return true;
    await new Promise(r => setTimeout(r, 20));
  }
  return fn();
}

test('开关：默认关闭；mode auto/on 启用；OW_TWIN_FEED=off 硬关停', async function () {
  const ws = workspace();
  const off = twinfeed.create({ root: ws.root, cfg: () => ({}), bus: ws.bus });
  assert.equal(off.enabled(), false);
  assert.equal(off.start(), false);
  assert.equal(ws.bus.subscriberCount(), 0);

  assert.equal(ws.feed.enabled(), true);
  assert.equal(ws.feed.start(), true);
  assert.equal(ws.bus.subscriberCount(), 1);
  ws.feed.stop();
  assert.equal(ws.bus.subscriberCount(), 0);

  /* stop() 与 today/host 同口径是永久停（stopping=true），后续场景换新实例验证 */
  const feed2 = twinfeed.create({
    root: ws.root, cfg: () => ws.cfg, bus: ws.bus, ledger: ws.ledger,
    log: m => ws.logs.push(String(m)), now: () => NOW
  });
  ws.cfg.twinFeed.mode = 'on';
  assert.equal(feed2.enabled(), true);
  process.env.OW_TWIN_FEED = 'off';
  assert.equal(feed2.enabled(), false);
  assert.equal(feed2.start(), false);
  assert.equal(ws.bus.subscriberCount(), 0);
  delete process.env.OW_TWIN_FEED;

  /* 运行中关停：已订阅也按 enabled() 逐事件早退 */
  const s = seedSingleton();
  await setupBinding(s.inst, 'cid_alpha');
  ws.cfg.twinFeed.mode = 'auto';
  assert.equal(feed2.start(), true);
  ws.cfg.twinFeed.mode = 'off';
  const r = await feed2.process(ws.writeEvent(atEvent('msg_off', 'cid_alpha')));
  assert.equal(r.reason, 'disabled');
  assert.equal(store.listQa().length, 0);
  assert.equal(s.qca.prompts.length, 0);
});

test('未绑定群与非 active 绑定跳过并记账；convId 不以明文进账本', async function () {
  const s = seedSingleton();
  const b = await setupBinding(s.inst, 'cid_alpha');
  const ws = workspace();

  const r1 = await ws.feed.process(ws.writeEvent(atEvent('msg_x', 'cid_other')));
  assert.equal(r1.state, 'skipped');
  assert.equal(r1.reason, 'no_binding');
  assert.equal(store.listQa().length, 0);
  assert.equal(s.qca.prompts.length, 0);

  store.updateBinding(b.id, { status: 'paused' });
  const r2 = await ws.feed.process(ws.writeEvent(atEvent('msg_p', 'cid_alpha')));
  assert.equal(r2.reason, 'no_binding'); /* getBindingByConv 只回 active，paused 视同未绑定 */

  const rows = ws.ledger.query({ source: 'twinfeed' });
  assert.equal(rows.length, 2);
  assert.ok(rows.every(r => r.gate.pass === false && r.decision === 'ignore'));
  assert.ok(rows.every(r => r.gate.reason === 'no_binding'));
  const txt = ws.ledgerText();
  assert.ok(!txt.includes('cid_other'), '未绑定群 convId 明文不得进账本');
  assert.ok(!txt.includes('cid_alpha'), '已绑定群 convId 明文不得进账本');
  assert.ok(txt.includes('conv:'), '未绑定群只留哈希线索');
});

test('触发条件：非 @ 的群消息不触发（沿用 @本人 语义）', async function () {
  const s = seedSingleton();
  await setupBinding(s.inst, 'cid_alpha', 'at');
  const ws = workspace();

  const ev = atEvent('msg_g', 'cid_alpha');
  ev.type = 'user_im_message_receive_group_all';
  const r = await ws.feed.process(ws.writeEvent(ev));
  assert.equal(r.state, 'skipped');
  assert.equal(r.reason, 'not_triggered');
  assert.equal(store.listQa().length, 0);
  assert.equal(s.qca.prompts.length, 0);
  const rows = ws.ledger.query({ source: 'twinfeed' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].gate.reason, 'not_triggered');
  assert.equal(rows[0].decision, 'ignore');

  /* 非群消息类型（如单聊/反应）直接忽略 */
  const r2 = await ws.feed.process(ws.writeEvent({ type: 'user_im_message_receive_single', message_id: 'm2', conversation_id: 'cid_alpha', content: { text: 'x' }, event_time: NOW }));
  assert.equal(r2.reason, 'not_group_message');
});

test('去重：同一 message_id 的两个事件文件只生成一次草稿', async function () {
  const s = seedSingleton();
  await setupBinding(s.inst, 'cid_alpha');
  const ws = workspace();

  const r1 = await ws.feed.process(ws.writeEvent(atEvent('msg_dup', 'cid_alpha'), 'ev-a'));
  assert.equal(r1.state, 'draft');
  assert.ok(r1.qaId);
  const r2 = await ws.feed.process(ws.writeEvent(atEvent('msg_dup', 'cid_alpha'), 'ev-b'));
  assert.equal(r2.reason, 'duplicate');
  assert.equal(store.listQa().length, 1);
  assert.equal(s.qca.prompts.length, 1);
  assert.equal(ws.feed.state().duplicates, 1);
  const rows = ws.ledger.query({ source: 'twinfeed' });
  assert.equal(rows.length, 2);
  assert.ok(rows.some(r => r.gate.reason === 'duplicate' && r.decision === 'ignore'));
  assert.ok(rows.some(r => r.decision === 'accept' && r.correlation === r1.qaId));
});

test('隐私：正文不进日志与账本（账本整文件断言），只记元数据', async function () {
  const s = seedSingleton();
  await setupBinding(s.inst, 'cid_alpha');
  const ws = workspace();

  const r = await ws.feed.process(ws.writeEvent(atEvent('msg_priv', 'cid_alpha')));
  assert.equal(r.state, 'draft');
  const txt = ws.ledgerText();
  assert.ok(txt.length > 0, '应已记账');
  assert.ok(!txt.includes(SENT), '群消息正文不得进账本');
  assert.ok(!txt.includes(ANSWER), '草稿答案正文不得进账本');
  assert.ok(!txt.includes('cid_alpha'), '群 ID 不得进账本');
  assert.ok(!txt.includes('客户甲'), '发送者姓名不得进账本');
  assert.ok(!ws.logs.some(l => l.includes(SENT)), '正文不得进日志');
  const rows = ws.ledger.query({ source: 'twinfeed' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].decision, 'accept');
  assert.equal(rows[0].gate.pass, true);
  assert.ok(rows[0].thread && rows[0].thread.indexOf('cid_') !== 0, 'thread 用 bindingId 而非 convId');
});

test('草稿进桥单例：事件草稿可经 twin.handle 放行（同一 drafts Map）', async function () {
  const s = seedSingleton();
  await setupBinding(s.inst, 'cid_alpha');
  const ws = workspace();
  /* feed 不注入 twin：懒取 getDefault，必须命中已播种的同一 def */
  assert.equal(twin.getDefault(), s.inst);

  const r = await ws.feed.process(ws.writeEvent(atEvent('msg_single', 'cid_alpha')));
  assert.equal(r.state, 'draft');
  const sent = await call(s.inst, 'POST', '/qa/' + r.qaId + '/send', {});
  assert.equal(sent.code, 200, JSON.stringify(sent.obj));
  assert.equal(sent.obj.state, 'sent');
  assert.equal(s.channel.sent.length, 1);
  assert.ok(s.channel.sent[0].text.includes(ANSWER), '放行的正文必须来自事件草稿（同实例 drafts）');
  assert.equal(store.getQa(r.qaId).state, 'sent');
});

test('单源降级：坏文件不抛错、记 unavailable，后续事件照常；bus 只认 im-event', async function () {
  const s = seedSingleton();
  await setupBinding(s.inst, 'cid_alpha');
  const ws = workspace();

  const badJson = path.join(ws.root, 'data', 'dingtalk-events', 'ev-bad.json');
  fs.writeFileSync(badJson, '{not-json', { mode: 0o600 });
  const r1 = await ws.feed.process(badJson);
  assert.equal(r1.ok, false);
  assert.equal(r1.reason, 'parse_failed');
  const r2 = await ws.feed.process(path.join(ws.root, 'data', 'dingtalk-events', 'ev-missing.json'));
  assert.equal(r2.reason, 'read_failed');
  const rows = ws.ledger.query({ source: 'twinfeed' });
  assert.ok(rows.every(x => x.decision === 'unavailable' && x.gate.pass === false));

  /* bus 接线：host-status 忽略；im-event 异步处理不抛进 bus，后续好事件照常出草稿 */
  assert.equal(ws.feed.start(), true);
  ws.bus.emit('host-status', { status: 'ready' });
  ws.bus.emit('im-event', { at: new Date(NOW).toISOString(), file: badJson });
  const good = ws.writeEvent(atEvent('msg_bus', 'cid_alpha'));
  ws.bus.emit('im-event', { at: new Date(NOW).toISOString(), file: good });
  const ok = await waitFor(() => store.listQa().length === 1);
  assert.ok(ok, 'bus 事件应产出草稿');
  assert.equal(s.qca.prompts.length, 1);
  assert.ok(ws.feed.state().events >= 2);
  assert.ok(ws.feed.state().errors >= 1);
  /* 其他订阅者不受影响 */
  let got = null;
  ws.bus.subscribe(e => { got = e.type; });
  ws.bus.emit('today-active', { at: 'x' });
  assert.equal(got, 'today-active');
});