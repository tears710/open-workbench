'use strict';
/* 判定层切换（2026-10-21）：自动回复的判定改走百炼决策模型 decision-model-preview，经百炼 CLI（bl）调用。
 *
 * 锁四条：
 *   ① 出机素材只走 stdin，key 只走子进程 env —— 正文与 key 都不进 argv（ps 对同机进程可见）；
 *   ② 四问一次前向的结论能合并进候选（问句置顶 / 寒暄压 low / 超龄沉底 / 钉钉@我保底），fp 缓存不重跑；
 *   ③ 失败只记退避：不挡聚合、不改规则层结论、退避期内不重试；
 *   ④ 落盘只有概率与标签 —— 对方最后一条消息一个字节都不进 data/ 与 state.decided。
 */
const test = require('node:test');
const { beforeEach } = test;
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const decide = require('../../scripts/lib/reply/decide');
const reply = require('../../scripts/lib/reply');
const live = require('../../scripts/lib/live/reply');
const config = require('../../scripts/lib/config');

process.env.OW_CONTEXT = process.env.OW_CONTEXT || 'off';

beforeEach(function () {
  process.env.OW_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-decide-home-'));
  /* bl 自有登录态探测指向不存在的文件 = 未登录；要测 bl auth login 链的用例自行写这个文件 */
  process.env.BAILIAN_CONFIG_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sa-blcfg-')), 'config.json');
  delete process.env.OW_REPLY_DECIDE;
});

const MIN = 60000, HOUR = 3600000, DAY = 86400000;
const NOW = new Date(2026, 9, 21, 14, 0, 0).getTime();
const SENT_WX = 'SENTINEL-WX-客户说扩容到四十台并问折扣';
const SENT_DT = 'SENTINEL-DT-钉钉会话摘要';
const LONG_INPUT = '开头' + 'x'.repeat(300) + '尾部哨兵';

const ENG = { ready: true, bl: '/fake/bl', workspaceId: 'llm-ws', model: 'decision-model-preview', note: '' };

function mkRoot(o) {
  const opt = o || {};
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-decide-'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  const wxDoc = {
    me: { wxid: 'wxid_me', name: '我本人' },
    todos: [], mentions: [],
    singles: opt.singles === null ? [] : (opt.singles || [
      { id: 'wxid_p', name: '客户甲', lastMsgAt: Math.round((NOW - 2 * DAY) / 1000), unread: 1, lastSummary: '', unreplied: true }
    ])
  };
  const dtDoc = {
    me: { names: ['我本人'] },
    conversations: opt.conversations || []
  };
  fs.writeFileSync(path.join(root, 'data', 'wechat.json'), JSON.stringify(wxDoc));
  fs.writeFileSync(path.join(root, 'data', 'dingtalk-today.json'), JSON.stringify(dtDoc));
  return root;
}
/* 假本机上下文：lastPeerMessage 只喂给 collect 的内存字段 _last（不落盘） */
function ctxOf(text) {
  return { lastPeerMessage: function () { return { ok: true, text: text || SENT_WX, t: NOW, type: 1 }; } };
}
function collectorOf(ctx) {
  return function (x) { return reply.collect(Object.assign({}, x, { context: ctx || ctxOf() })); };
}
function fakeDecider(resp) {
  const calls = [];
  return {
    calls: calls,
    fn: async function (root, it, o) {
      calls.push({ it: it, o: o });
      return typeof resp === 'function' ? resp(it, calls.length) : resp;
    }
  };
}
const OK = {
  ok: true, needReply: 0.9, courtesy: 0.05, hasQuestion: 0.9,
  urgency: { score: 3, level: 'urgent', confidence: 0.9 },
  model: 'decision-model-preview', ms: 11
};
function worker(root, dec, extra) {
  const o = extra || {};
  return live.create(Object.assign({
    root: root, now: () => NOW,
    cfg: () => ({ replyAi: { decision: { mode: 'auto', workspaceId: 'llm-ws' } } }),
    collector: collectorOf(o.context),
    decide: dec.fn,
    decideEngine: () => ENG,
    enqueue: () => ({ ok: true })
  }, o.overrides || {}));
}

/* ================= 引擎就绪度 ================= */
test('引擎就绪度：bl + key + 业务空间三者缺一不可；mode 开关压过就绪度', function () {
  const orig = config.resolveBin;
  try {
    config.resolveBin = () => ({ exists: false, resolved: '' });
    let e = decide.engine({ cfg: { workspaceId: 'llm-ws' }, key: 'k' });
    assert.strictEqual(e.ready, false);
    assert.ok(/百炼 CLI/.test(e.note), '缺 bl 要说清装法：' + e.note);

    config.resolveBin = () => ({ exists: true, resolved: '/opt/homebrew/bin/bl' });
    e = decide.engine({ cfg: { workspaceId: '' }, key: 'k' });
    assert.strictEqual(e.ready, false);
    assert.ok(/业务空间/.test(e.note), '缺空间要说清：' + e.note);

    e = decide.engine({ cfg: { workspaceId: 'llm-ws' }, key: '' });
    assert.strictEqual(e.ready, false);
    assert.ok(/API Key/.test(e.note), '缺 key 要说清：' + e.note);

    e = decide.engine({ cfg: { workspaceId: 'llm-ws' }, key: 'k' });
    assert.strictEqual(e.ready, true);
    assert.strictEqual(e.bl, '/opt/homebrew/bin/bl');
    assert.strictEqual(e.key, true, 'engine 只回布尔，绝不回 key 本身');
    assert.strictEqual(e.workspaceId, 'llm-ws');
  } finally { config.resolveBin = orig; }

  assert.strictEqual(decide.enabled({ mode: 'auto' }, { ready: true }), true);
  assert.strictEqual(decide.enabled({ mode: 'auto' }, { ready: false }), false);
  assert.strictEqual(decide.enabled({ mode: 'on' }, { ready: false }), true, 'on 强制（缺件时失败退避）');
  assert.strictEqual(decide.enabled({ mode: 'off' }, { ready: true }), false);
  process.env.OW_REPLY_DECIDE = 'off';
  assert.strictEqual(decide.enabled({ mode: 'on' }, { ready: true }), false, 'OW_REPLY_DECIDE=off 一刀切');
  delete process.env.OW_REPLY_DECIDE;
});

/* 裸调 engine() 必须读已保存的 replyAi.decision：早先只吃 DEF，配置里填了空间仍恒显「未配置」 */
test('引擎就绪度：裸调 engine() 读持久化配置的业务空间', function () {
  const orig = config.resolveBin;
  try {
    config.resolveBin = () => ({ exists: true, resolved: '/opt/homebrew/bin/bl' });
    config.save({ replyAi: { decision: { workspaceId: 'llm-saved' } } });
    const e = decide.engine({});
    assert.strictEqual(e.workspaceId, 'llm-saved');
    assert.ok(/API Key/.test(e.note), '缺 key 仍要报：' + e.note);
    assert.ok(!/业务空间/.test(e.note), '空间已配置就不该报缺：' + e.note);
  } finally { config.resolveBin = orig; }
});

/* bl auth login 写的是 bl 自家配置，工作台只判存在、不读值——key 明文全程不经工作台 */
test('引擎就绪度：bl 自有登录态（~/.bailian/config.json）算已配置，且明文不外泄', function () {
  const orig = config.resolveBin;
  const SECRET = 'sk-bl-stored-SECRET-0123456789';
  try {
    config.resolveBin = () => ({ exists: true, resolved: '/opt/homebrew/bin/bl' });
    fs.writeFileSync(process.env.BAILIAN_CONFIG_FILE, JSON.stringify({ api_key: SECRET, base_url: 'https://dashscope.aliyuncs.com' }));
    const e = decide.engine({ cfg: { workspaceId: 'llm-ws' } });
    assert.strictEqual(e.ready, true);
    assert.strictEqual(e.key, true);
    assert.strictEqual(JSON.stringify(e).indexOf(SECRET), -1, 'engine() 返回值不得含 key 明文');

    /* profiles 子结构也要认；明文照样不外泄 */
    fs.writeFileSync(process.env.BAILIAN_CONFIG_FILE,
      JSON.stringify({ profiles: { default: { api_key: SECRET } } }));
    assert.strictEqual(decide.engine({ cfg: { workspaceId: 'llm-ws' } }).ready, true);

    fs.writeFileSync(process.env.BAILIAN_CONFIG_FILE, JSON.stringify({ api_key: '' }));
    assert.strictEqual(decide.engine({ cfg: { workspaceId: 'llm-ws' } }).ready, false, '空 api_key 不算已配置');
  } finally { config.resolveBin = orig; }
});

/* ================= 请求形态 ================= */
test('decideOne：四问一次前向；正文截断后进 payload，key 只经 opts 交给子进程 env', async function () {
  const root = mkRoot();
  const calls = [];
  const run = async function (bin, args, payload, opts) {
    calls.push({ bin: bin, args: args, payload: payload, opts: opts });
    return {
      ok: true, ms: 9,
      data: {
        answers: {
          needReply: { noul: 0.9 }, courtesy: { noul: 0.1 }, hasQuestion: { noul: 0.95 },
          urgency: { score: 2.6, confidence: 0.8 }
        },
        model: 'decision-model-preview', request_id: 'req-1'
      }
    };
  };
  const it = {
    channel: 'wechat', convId: 'wxid_p', convName: '客户甲', single: true, atMe: false,
    ageDays: 2, fromName: '客户甲', reason: '单聊未回',
    _last: { ok: true, text: LONG_INPUT, t: NOW }
  };
  const r = await decide.decideOne(root, it, {
    run: run, engine: ENG, key: 'SECRET-KEY-XYZ',
    cfg: { workspaceId: 'llm-ws', maxMsgChars: 120 }
  });
  assert.ok(r.ok, JSON.stringify(r));
  assert.strictEqual(r.needReply, 0.9);
  assert.strictEqual(r.courtesy, 0.1);
  assert.strictEqual(r.hasQuestion, 0.95);
  assert.deepStrictEqual(r.urgency, { score: 2.6, level: 'urgent', confidence: 0.8 });
  assert.strictEqual(r.model, 'decision-model-preview');

  assert.strictEqual(calls.length, 1);
  const c = calls[0];
  assert.strictEqual(c.bin, '/fake/bl');
  assert.ok(c.args.indexOf('--request-file') >= 0 && c.args[c.args.indexOf('--request-file') + 1] === '-',
    '请求必须走 stdin（--request-file -）');
  assert.strictEqual(c.args.indexOf('--api-key'), -1, 'key 不得进 argv');
  assert.strictEqual(JSON.stringify(c.args).indexOf('SECRET-KEY-XYZ'), -1, 'key 不得进 argv');
  assert.strictEqual(JSON.stringify(c.args).indexOf('SENTINEL'), -1, '正文不得进 argv');
  assert.strictEqual(c.opts.key, 'SECRET-KEY-XYZ', 'key 只在子进程 env');
  assert.strictEqual(c.args[c.args.indexOf('--workspace-id') + 1], 'llm-ws');
  assert.strictEqual(c.args[c.args.indexOf('--base-url') + 1],
    'https://llm-ws.cn-beijing.maas.aliyuncs.com',
    '显式拼空间级 SystemOne 端点，防止 bl 自存 base_url 覆盖成 dashscope 主站');
  assert.strictEqual(c.args[c.args.indexOf('--base-url') + 1].indexOf('SENTINEL'), -1, 'base-url 不含正文');
  assert.deepStrictEqual(Object.keys(c.payload.questions).sort(), ['courtesy', 'hasQuestion', 'needReply', 'urgency']);
  assert.ok(c.payload.state.lastMessage.length <= 120, '出机素材要按 maxMsgChars 截断');
  assert.strictEqual(c.payload.state.lastMessage.indexOf('尾部哨兵'), -1, '超长正文应截断');
  assert.strictEqual(c.payload.state.channel, '微信');
  assert.strictEqual(c.payload.state.type, '单聊');
});

test('decideOne：引擎未就绪直接 no_engine，一次子进程都不跑', async function () {
  let ran = 0;
  const r = await decide.decideOne(mkRoot(), { convId: 'x' }, {
    run: async function () { ran += 1; return { ok: true }; },
    engine: { ready: false, note: '未配置百炼业务空间 ID' }, key: 'k'
  });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'no_engine');
  assert.strictEqual(ran, 0);
});

/* ================= 判定 → 候选字段 ================= */
test('apply：问句置顶 urgent、寒暄/无需回复压 low+noFollow、超龄沉底、钉钉 @我 保底 high', function () {
  const base = { channel: 'wechat', single: true, ageDays: 1, urgency: 'mid', atMe: false, follow: null };
  let ap = decide.apply(base, { ok: true, needReply: 0.9, courtesy: 0.05, hasQuestion: 0.9, urgency: { level: 'mid' } });
  assert.strictEqual(ap.urgency, 'urgent', '客户问句没人回 = 紧急（2026-10-19 用户口径）');
  assert.strictEqual(ap.follow, 'yes');
  assert.strictEqual(ap.noFollow, false);

  ap = decide.apply(base, { ok: true, needReply: 0.05, courtesy: 0.9, hasQuestion: 0.1, urgency: { level: 'high' } });
  assert.strictEqual(ap.urgency, 'low');
  assert.strictEqual(ap.follow, 'no');
  assert.strictEqual(ap.noFollow, true);

  /* 「谢谢，另外窗口改周五行吗」式：寒暄高但问句也高，不能被寒暄误杀 */
  ap = decide.apply(base, { ok: true, needReply: 0.6, courtesy: 0.9, hasQuestion: 0.8, urgency: { level: 'mid' } });
  assert.strictEqual(ap.noFollow, false, '寒暄分高但问句分更高：按需回复处理');
  assert.strictEqual(ap.urgency, 'urgent');

  ap = decide.apply(base, { ok: true, needReply: 0.1, courtesy: 0.2, hasQuestion: 0.1, urgency: { level: 'mid' } });
  assert.strictEqual(ap.noFollow, true, '明确无需回复也压 low');

  ap = decide.apply(Object.assign({}, base, { ageDays: 6 }),
    { ok: true, needReply: 0.9, courtesy: 0.1, hasQuestion: 0.1, urgency: { level: 'mid' } });
  assert.strictEqual(ap.urgency, 'overdue', '单聊拖过 5 天沉底');

  ap = decide.apply({ channel: 'dingtalk', single: false, ageDays: 1, urgency: 'low', atMe: true },
    { ok: true, needReply: 0.9, courtesy: 0.1, hasQuestion: 0.1, urgency: { level: 'low' } });
  assert.strictEqual(ap.urgency, 'high', '钉钉 @我 是快照里唯一硬信号：保底 high');
  assert.strictEqual(decide.apply(base, null), null, '无判定时返回 null，调用方保留规则层结论');
});

/* ================= worker 接线 ================= */
test('worker：判定改写紧急度并落概率结论；fp 命中缓存后零调用', async function () {
  const root = mkRoot();
  const dec = fakeDecider(OK);
  const w = worker(root, dec);
  await w.runNow();

  assert.strictEqual(dec.calls.length, 1, '新候选应判定一次');
  const saved = reply.load(root);
  const it = saved.items[0];
  assert.strictEqual(it.urgency, 'urgent');
  assert.strictEqual(it.follow, 'yes');
  assert.strictEqual(it.state.decidedFp, it.fp);
  assert.strictEqual(it.state.decided.needReply, 0.9);
  assert.strictEqual(it.state.decided.hasQuestion, 0.9);
  assert.strictEqual(it.state.decided.urgency.level, 'urgent');
  assert.strictEqual(it.state.decided.urgency.score, 3);
  assert.strictEqual(it.state.decideNote, null);
  assert.strictEqual(w.state().decided, 1);
  assert.strictEqual(w.state().decideTried, 1);
  assert.strictEqual(w.state().decisionEngine.ready, true);
  assert.strictEqual(w.state().decisionEngine.workspaceId, 'llm-ws');

  /* 输入正文只在内存：候选文件里没有、state.decided 里也没有 */
  const blob = JSON.stringify(saved);
  assert.strictEqual(blob.indexOf(SENT_WX), -1, '对方最后一条不得落盘');
  assert.strictEqual(blob.indexOf('lastMessage'), -1, 'state.decided 只存结论与概率');

  await w.runNow();
  assert.strictEqual(dec.calls.length, 1, 'fp 未变：不该重跑判定');
  assert.strictEqual(w.state().decided, 0);
});

test('worker：判定失败只记退避，不改规则层结论；退避期内不重试，到期再试', async function () {
  let now = NOW;
  const root = mkRoot();
  const dec = fakeDecider({ ok: false, code: 'auth', note: 'Workspace endpoint access denied' });
  const w = worker(root, dec, { overrides: { now: () => now } });
  await w.runNow();

  const it0 = reply.load(root).items[0];
  assert.strictEqual(it0.state.decideNote, 'auth');
  assert.strictEqual(it0.state.decideFailAt, NOW);
  assert.strictEqual(it0.state.decidedFp, null);
  assert.notStrictEqual(it0.urgency, 'urgent', '失败时保留规则层结论');
  assert.strictEqual(w.state().decideTried, 1);
  assert.strictEqual(w.state().decided, 0);

  now = NOW + MIN;
  await w.runNow();
  assert.strictEqual(dec.calls.length, 1, '退避期内（1 分钟）不得重试');
  now = NOW + 11 * MIN;
  await w.runNow();
  assert.strictEqual(dec.calls.length, 2, '退避到期（10 分钟）再试');
});

test('worker：取不到对方最后一条的候选不发判定（纯元数据猜需不需要回会误杀）', async function () {
  const root = mkRoot();
  const dec = fakeDecider(OK);
  const w = worker(root, dec, { context: { lastPeerMessage: () => ({ ok: false, text: '' }) } });
  await w.runNow();
  assert.strictEqual(dec.calls.length, 0);
  assert.strictEqual(reply.load(root).items[0].state.decidedFp, null);
  assert.strictEqual(w.state().decideTried, 0);
});

test('worker：mode:off 时一次判定都不跑，聚合照常', async function () {
  const root = mkRoot();
  const dec = fakeDecider(OK);
  const w = live.create({
    root: root, now: () => NOW,
    cfg: () => ({ replyAi: { decision: { mode: 'off', workspaceId: 'llm-ws' } } }),
    collector: collectorOf(), decide: dec.fn,
    decideEngine: () => ENG, enqueue: () => ({ ok: true })
  });
  await w.runNow();
  assert.strictEqual(dec.calls.length, 0);
  assert.ok(reply.load(root).items.length > 0, '判定关停不影响候选聚合');
  assert.strictEqual(w.state().decisionEngine.enabled, false);
  assert.strictEqual(w.state().decisionEngine.mode, 'off', '真关停与自动未就绪要能区分');
});

/* ================= 钉钉侧素材 ================= */
test('decide：钉钉候选以当日快照摘要作出机素材，不触发 dws', async function () {
  const root = mkRoot({
    singles: null,
    conversations: [{
      id: 'cid_dt1', name: '钉钉客户群', single: false, atMeCount: 1, lastSender: '孙八',
      lastMsgAtMs: NOW - 3 * HOUR, unrepliedCount: 2, summary: SENT_DT
    }]
  });
  const d = reply.collect({ root: root, now: NOW });
  assert.strictEqual(d.items.length, 1);
  const seen = [];
  const run = async function (bin, args, payload) {
    seen.push(payload);
    return { ok: true, ms: 1, data: { answers: { needReply: { noul: 0.8 }, courtesy: { noul: 0.1 }, hasQuestion: { noul: 0.7 }, urgency: { score: 2, confidence: 0.5 } } } };
  };
  const r = await decide.decideOne(root, d.items[0], { run: run, engine: ENG, key: 'k' });
  assert.ok(r.ok, JSON.stringify(r));
  assert.strictEqual(seen[0].state.lastMessage, SENT_DT);
  assert.strictEqual(seen[0].state.channel, '钉钉');
  assert.strictEqual(seen[0].state.atMe, true);
});

/* ================= 子进程通道（真 spawn 一个假 bl） ================= */
test('spawnBl：正文走 stdin、key 只经子进程 env，argv 里两者都不可见', async function () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-bl-'));
  const cap = path.join(dir, 'cap');
  const script = path.join(dir, 'bl');
  fs.writeFileSync(script,
    '#!/bin/sh\ncat > "' + cap + '.stdin"\nprintf "%s" "$@" > "' + cap + '.args"\n'
    + 'printf "%s" "$DASHSCOPE_API_KEY" > "' + cap + '.key"\n'
    + 'printf \'{"answers":{"needReply":{"noul":0.9}}}\'\n',
    { mode: 0o755 });

  const payload = { state: { lastMessage: SENT_WX }, questions: { needReply: { type: 'noul' } } };
  const r = await decide.spawnBl(script, ['decision', '--request-file', '-', '--workspace-id', 'llm-ws'],
    payload, { key: 'SECRET-KEY-XYZ', timeoutMs: 5000 });
  assert.ok(r.ok, JSON.stringify(r));
  assert.strictEqual(r.data.answers.needReply.noul, 0.9);

  const stdin = fs.readFileSync(cap + '.stdin', 'utf8');
  const args = fs.readFileSync(cap + '.args', 'utf8');
  assert.ok(stdin.indexOf(SENT_WX) >= 0, '请求 JSON 必须经 stdin 传入');
  assert.strictEqual(args.indexOf(SENT_WX), -1, '正文不得进 argv');
  assert.strictEqual(args.indexOf('SECRET-KEY-XYZ'), -1, 'key 不得进 argv');
  assert.strictEqual(fs.readFileSync(cap + '.key', 'utf8'), 'SECRET-KEY-XYZ', 'key 只经子进程 env');

  /* 链上无 key 时不得注入空 DASHSCOPE_API_KEY：空串会盖掉 bl auth login 的自有凭据 */
  const r2 = await decide.spawnBl(script, ['decision', '--request-file', '-'], payload, { key: '', timeoutMs: 5000 });
  assert.ok(r2.ok, JSON.stringify(r2));
  assert.strictEqual(fs.readFileSync(cap + '.key', 'utf8'), '', '无链上 key 时不注入 env，留给 bl 自有登录态');
});

test('spawnBl：401 / Invalid API-key 归类 auth（排障要看真因而非笼统 bl_error）', async function () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-bl401-'));
  const script = path.join(dir, 'bl');
  fs.writeFileSync(script,
    '#!/bin/sh\ncat > /dev/null\n'
    + 'printf \'%s\' \'{"error":{"message":"Invalid API-key provided.","http_status":401}}\'\n',
    { mode: 0o755 });
  const r = await decide.spawnBl(script, ['decision', '--request-file', '-'], { state: {}, questions: {} },
    { key: 'dummy', timeoutMs: 5000 });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'auth');
  assert.ok(/Invalid API-key/.test(r.note));
});

/* ================= 配置与装配 ================= */
test('config：bins.bl + replyAi.decision 默认；sanitize 白名单与两段共存', function () {
  const d = config.defaults();
  assert.strictEqual(d.bins.bl, 'bl');
  assert.strictEqual(config.ENV_MAP['bins.bl'], 'BAILIAN_BIN');
  assert.ok(d.replyAi.decision, 'defaults 应有 replyAi.decision 段');
  assert.strictEqual(d.replyAi.decision.mode, 'auto');
  assert.strictEqual(d.replyAi.decision.model, 'decision-model-preview');
  assert.strictEqual(d.replyAi.decision.workspaceId, '', '空间必须显式配置，绝不能猜');
  assert.strictEqual(d.replyAi.decision.maxMsgChars, decide.DEF.maxMsgChars);
  assert.strictEqual(d.replyAi.decision.maxPerTick, decide.DEF.maxPerTick);
  assert.strictEqual(d.replyAi.decision.retryMs, decide.DEF.retryMs);

  const out = config.sanitize({ replyAi: { decision: {
    mode: 'on', workspaceId: 'llm-abc_1', maxPerTick: 99, timeoutMs: 1000,
    questionYes: 0.856, maxMsgChars: 9999, model: 'BAD MODEL', region: 'mars'
  } } });
  assert.strictEqual(out.replyAi.decision.mode, 'on');
  assert.strictEqual(out.replyAi.decision.workspaceId, 'llm-abc_1');
  assert.strictEqual(out.replyAi.decision.maxPerTick, 20, '数值要夹紧');
  assert.strictEqual(out.replyAi.decision.timeoutMs, 3000);
  assert.strictEqual(out.replyAi.decision.maxMsgChars, 2000);
  assert.strictEqual(out.replyAi.decision.questionYes, 0.86);
  assert.strictEqual(out.replyAi.decision.model, undefined, '非法模型名一律丢');
  assert.strictEqual(out.replyAi.decision.region, undefined, '非法 region 一律丢');

  const both = config.sanitize({ replyAi: {
    context: { kb: { enabled: true, sources: ['s1'] }, maxKbHits: 2, maxChars: 900 },
    decision: { mode: 'auto', workspaceId: '' }
  } });
  assert.ok(both.replyAi.context && both.replyAi.decision, '两段同时提交不得互相顶掉');
  assert.strictEqual(both.replyAi.decision.workspaceId, '', '空串 = 显式清空');
});

test('装配：候选应答带判定引擎能力位；回复工作流页有判定分区；worker 状态含 decided', function () {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'bridge.js'), 'utf8');
  assert.ok(src.indexOf("require('./lib/reply/decide')") >= 0, '桥应加载判定层模块');
  assert.match(src, /replyDecide\.engine\(\{ cfg: ra\.decision \}\)/, '能力位要按 replyAi.decision 解析');
  assert.match(src, /decision: decideView/, '候选应答的 engine 段应带 decision');
  assert.strictEqual(src.indexOf('bl: de.bl'), -1, 'bl 本机路径不必回传前端');

  const rw = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'pages', 'reply-workflow.js'), 'utf8');
  assert.ok(rw.indexOf('data-rkd="workspaceId"') >= 0, '回复工作流页应有业务空间 ID 输入');
  assert.ok(rw.indexOf('data-rkd="mode"') >= 0, '回复工作流页应有启用方式');
  assert.ok(rw.indexOf('decision: { mode: dval(\'mode\')') >= 0, '保存时应提交 decision 段');
  const settings = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'pages', 'settings.js'), 'utf8');
  assert.ok(settings.indexOf('data-rkd="mode"') < 0, '设置页不再承载判定配置');
  assert.ok(settings.indexOf("bl: { t: '百炼 CLI（bl）'") >= 0, '可执行文件分区应能配置 bl');

  const cfgSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'lib', 'config.js'), 'utf8');
  assert.ok(cfgSrc.indexOf('decisionEngine:') >= 0, '系统设置视图应透出判定引擎就绪度');

  const liveSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'lib', 'live', 'reply.js'), 'utf8');
  assert.ok(liveSrc.indexOf('async function decidePass(') >= 0, 'worker 应有决策批跑');
  assert.ok(liveSrc.indexOf('decidedFp === it.fp') >= 0, 'fp 缓存判定应在');
  assert.ok(liveSrc.indexOf('last.decided') >= 0 && liveSrc.indexOf('decisionEngine') >= 0, '状态面应暴露判定计数');
});
