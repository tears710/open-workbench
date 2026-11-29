'use strict';
/* 待回复（需求1 后端）：候选聚合 · 建议生成 · 隐私红线
 *
 * 重点是三条不可退让的断言：
 *   ① 消息正文与建议文本都不落盘（用哨兵串扫遍整个临时 root）
 *   ② 本机引擎缺失即硬失败，绝不回落 DashScope（哪怕 key 就在那儿）
 *   ③ SSE / 通知 / 日志只出计数与元数据，不出会话正文
 */
const test = require('node:test');
const { beforeEach } = test;
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const reply = require('../../scripts/lib/reply');
const suggest = require('../../scripts/lib/reply/suggest');
const send = require('../../scripts/lib/reply/send');
const context = require('../../scripts/lib/reply/context');
const live = require('../../scripts/lib/live/reply');
const enrich = require('../../scripts/lib/reply/enrich');
const custorg = require('../../scripts/lib/custorg');

/* 个人上下文层读本机真实 Qoder 记忆目录：测试关掉的不是功能而是外部依赖（保持 hermetic） */
process.env.OW_CONTEXT = process.env.OW_CONTEXT || 'off';

/* LRU / 单飞表 / 并发池都是模块级单例：不清干净的话，上一个用例缓存的指纹会让下一个用例
 * 直接命中缓存，额度、退避、失败重试这些断言就全成了假绿。
 * 草稿库落在 OW_HOME（全局路径），同样必须逐用例隔离，否则上一个用例入库的草稿会被
 * 下一个用例当「本地已有草稿」直接回库，模型一次都不调。 */
beforeEach(function () {
  suggest.reset();
  send.reset();
  process.env.OW_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-home-'));
});

const MIN = 60000, HOUR = 3600000, DAY = 86400000;
/* 固定「现在」：2026-10-18（周六）14:00 本地，落在正常作息内、不在免打扰窗内 */
const NOW = new Date(2026, 9, 18, 14, 0, 0).getTime();

/* 哨兵：只要它出现在任何落盘文件里，就是正文泄露 */
const SENT_WX = 'SENTINEL-WX-客户说要扩到四十台并且问折扣';
const SENT_DT = 'SENTINEL-DT-钉钉会话摘要内容';
const SENT_AI = 'SENTINEL-AI-模型生成的建议正文';

function mkRoot(o) {
  const opt = o || {};
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-reply-'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  const wxDoc = {
    me: { wxid: 'wxid_me', name: '我本人' },
    todos: (opt.todos === null ? [] : opt.todos) || [
      { groupId: 'g_recent@chatroom', groupName: '近三天群', custKeys: ['C1'], urgency: 'high', daysSince: 2, at: Math.round((NOW - 2 * DAY) / 1000), from: 'wxid_a', fromName: '张三', text: SENT_WX },
      { groupId: 'g_ancient@chatroom', groupName: '一年前群', custKeys: [], urgency: 'overdue', daysSince: 400, at: Math.round((NOW - 400 * DAY) / 1000), from: 'wxid_b', fromName: '李四', text: SENT_WX }
    ],
    singles: (opt.singles === null ? [] : opt.singles) || [
      { id: 'wxid_s1', name: '王五', lastMsgAt: Math.round((NOW - 6 * DAY) / 1000), unread: 2, lastSummary: '[链接/文件]', unreplied: true },
      { id: 'wxid_s2', name: '赵六', lastMsgAt: Math.round((NOW - 30 * DAY) / 1000), unread: 0, lastSummary: SENT_WX, unreplied: true },
      { id: 'wxid_s3', name: '已回过的', lastMsgAt: Math.round((NOW - 1 * DAY) / 1000), unread: 0, lastSummary: '', unreplied: false }
    ],
    mentions: (opt.mentions === null ? [] : opt.mentions) || [
      { convId: 'g_recent@chatroom', convName: '近三天群', group: true, kind: 'at', t: Math.round((NOW - 2 * DAY) / 1000), from: 'wxid_a', fromName: '张三', custKeys: ['C1'] },
      { convId: 'g_old@chatroom', convName: '老群', group: true, kind: 'at', t: Math.round((NOW - 20 * DAY) / 1000), from: 'wxid_c', fromName: '钱七', custKeys: [] }
    ]
  };
  const dtDoc = {
    me: { names: ['示例用户'], idsLearned: 1 },
    /* 字段名照 tools/fetch/dingtalk_today.js 的 view() 发布口径：id / name / link / atMeCount。
     * 早先夹具写成 openConversationId / title / atMe，与代码里的错读法互相自洽 → 测试全绿，
     * 但真实快照下 convId 恒空、钉钉候选被整批丢弃。夹具必须照真实产物写。 */
    conversations: opt.conversations === undefined ? [
      { id: 'cid_dt1', name: '钉钉客户群', single: false, atMeCount: 1, lastSender: '孙八', lastMsgAtMs: NOW - 3 * HOUR, unrepliedCount: 2, unrepliedSinceMs: NOW - 3 * HOUR, custKeys: ['C2'], link: 'dingtalk://dingtalkclient/page/conversation?cid=111:222', summary: SENT_DT },
      { id: 'cid_dt2', name: '已回完的群', single: false, atMeCount: 0, lastSender: '周九', lastMsgAtMs: NOW - HOUR, unrepliedCount: 0, summary: SENT_DT }
    ] : opt.conversations
  };
  fs.writeFileSync(path.join(root, 'data', 'wechat.json'), JSON.stringify(wxDoc));
  fs.writeFileSync(path.join(root, 'data', 'dingtalk-today.json'), JSON.stringify(dtDoc));
  if (opt.quietHours) {
    fs.mkdirSync(path.join(root, 'tools'), { recursive: true });
    fs.writeFileSync(path.join(root, 'tools', 'notifier.json'), JSON.stringify({ quietHours: opt.quietHours }));
  }
  return root;
}
function collectRoot(root, cfg) { const d = reply.collect({ root: root, now: NOW, cfg: cfg }); reply.save(root, d); return d; }

/* 隐私断言的核心手法：先给整个 root 拍一份内容指纹，跑完一轮后只看「新增/变更」的文件。
 * 输入夹具本身就含哨兵串（那是模拟的微信/钉钉快照），所以不能全量扫——
 * 要比的是 diff：这一轮新写出来的东西里有没有正文。 */
function fileDump(root) {
  const m = new Map();
  const walk = function (dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const fp = path.join(dir, e.name);
      if (e.isDirectory()) walk(fp);
      else if (e.isFile()) {
        try { m.set(fp, crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex')); } catch (err) { /* 忽略 */ }
      }
    }
  };
  walk(root);
  return m;
}
function changedSince(root, before) {
  const after = fileDump(root);
  const out = [];
  for (const [fp, h] of after) if (before.get(fp) !== h) out.push(fp);
  return out;
}
/* 断言：这一轮只允许动预期文件，且其中不得出现任何哨兵串 */
function assertNoLeak(root, before, allowed, label) {
  const changed = changedSince(root, before).map(fp => path.relative(root, fp)).sort();
  assert.deepStrictEqual(changed, (allowed || []).slice().sort(),
    (label || '') + '落盘范围超出预期（多写/少写都算回归）');
  const hits = [];
  for (const rel of changed) {
    let s = '';
    try { s = fs.readFileSync(path.join(root, rel), 'utf8'); } catch (e) { continue; }
    for (const sent of [SENT_WX, SENT_DT, SENT_AI]) if (s.indexOf(sent) >= 0) hits.push(rel + ' ← ' + sent);
  }
  assert.deepStrictEqual(hits, [], (label || '') + '落盘文件里出现了消息正文/建议正文：' + hits.join('; '));
}

/* 假 AI：记录每次调用的 opts，用来断言 localOnly 与 engine 锁死 */
function fakeAi(o) {
  const opt = o || {};
  const calls = [];
  return {
    calls: calls,
    engines: () => (opt.noLocal ? { qodercli: null, dashscope: true, model: 'qwen-plus', any: true }
      : { qodercli: '/usr/local/bin/qodercli', dashscope: !!opt.dashscopeKey, model: 'qwen-plus', any: true }),
    skillAllowed: () => null,
    parseJsonText: require('../../scripts/lib/ai').parseJsonText,
    ask: async function (prompt, opts) {
      calls.push({ prompt: prompt, opts: opts });
      if (opt.fail) return { ok: false, note: opt.fail, code: opt.failCode };
      return {
        ok: true, engine: 'qodercli', ms: 1200,
        text: opt.text === undefined
          ? JSON.stringify({ needReply: true, text: SENT_AI, tone: '正式', reason: '客户在等配额结论', gaps: ['缺部署地域'] })
          : opt.text
      };
    }
  };
}
/* 假上下文：不碰真实解密库，正文用哨兵串。senderIds 模拟钉钉现取的发言人 openDingTalkId 映射 */
function fakeContext(msgs, senderIds) {
  return {
    threadOf: () => ({ ok: true, channel: 'wechat', messages: msgs === null ? [] : (msgs || [
      { t: NOW - 2 * HOUR, mine: false, name: '张三', text: SENT_WX },
      { t: NOW - HOUR, mine: true, name: '', text: '我看一下' }
    ]), senderIds: senderIds || {} }),
    render: context.render
  };
}

/* ================= 候选聚合 ================= */
test('候选聚合：微信三类来源 + 钉钉未回会话，合成一条收件流', function () {
  const root = mkRoot();
  const d = collectRoot(root);
  const ids = d.items.map(x => x.convId);
  assert.ok(ids.indexOf('g_recent@chatroom') >= 0, '@我 群待办应入列');
  assert.ok(ids.indexOf('wxid_s1') >= 0, '单聊未回应入列');
  assert.ok(ids.indexOf('cid_dt1') >= 0, '钉钉未回会话应入列');
  assert.ok(ids.indexOf('wxid_s3') < 0, 'unreplied=false 的不该入列');
  assert.ok(ids.indexOf('cid_dt2') < 0, 'unrepliedCount=0 的不该入列');
  assert.strictEqual(d.stats.wechat + d.stats.dingtalk, d.stats.total);
  assert.strictEqual(d.stats.dingtalk, 1);
});

test('收件窗口：超期的 @我 / 单聊不进列表，但计入 agedOut 且同一会话只计一次', function () {
  const root = mkRoot();
  const d = collectRoot(root);
  const ids = d.items.map(x => x.convId);
  assert.ok(ids.indexOf('g_ancient@chatroom') < 0, '400 天前的 @我 不是待办');
  assert.ok(ids.indexOf('wxid_s2') < 0, '30 天前的单聊未回不该冒出来');
  assert.ok(ids.indexOf('g_old@chatroom') < 0, '20 天前的群 @我 超出窗口');
  /* 三个不同会话被窗口挡掉；g_recent 同时出现在 todos 与 mentions，只能算一条 */
  assert.strictEqual(d.stats.agedOut, 3, 'agedOut 应去重按会话计，实际 ' + d.stats.agedOut);
  assert.deepStrictEqual(d.window, { todo: 14, single: 7, group: 3 });
});

test('排序：urgent 置顶、overdue 沉到 mid 之后（客户问题没人回才算紧急，拖久的无需优先）', function () {
  const root = mkRoot({
    todos: [
      { groupId: 'g_fresh@chatroom', groupName: '客户在等', urgency: 'urgent', daysSince: 0.2, at: Math.round((NOW - 5 * HOUR) / 1000), from: 'wxid_y', fromName: '乙' },
      { groupId: 'g_late@chatroom', groupName: '拖了很久', urgency: 'overdue', daysSince: 10, at: Math.round((NOW - 10 * DAY) / 1000), from: 'wxid_x', fromName: '甲' },
      { groupId: 'g_mid@chatroom', groupName: '普通待回', urgency: 'mid', daysSince: 1, at: Math.round((NOW - 1 * DAY) / 1000), from: 'wxid_z', fromName: '丙' }
    ],
    singles: null, mentions: null, conversations: []
  });
  const d = collectRoot(root);
  assert.deepStrictEqual(d.items.map(x => x.convId),
    ['g_fresh@chatroom', 'g_mid@chatroom', 'g_late@chatroom'],
    'urgent 必须第一；已拖延(overdue)排在普通待回之后');
  assert.strictEqual(d.stats.high, 1, '统计口径 = urgent + high');
});

test('单聊紧急度：3 天不算已拖延，5 天才算（3 天会把大半收件流染红）', function () {
  const u = function (days) {
    const root = mkRoot({ todos: null, mentions: null, conversations: [], singles: [
      { id: 'wxid_u', name: '某人', lastMsgAt: Math.round((NOW - days * DAY) / 1000), unread: 0, lastSummary: '', unreplied: true }
    ] });
    return collectRoot(root).items[0].urgency;
  };
  assert.strictEqual(u(2.9), 'mid');
  assert.strictEqual(u(5.5), 'overdue');
});

test('状态位跨轮次保留：已复制/已生成随会话指纹并回，忽略后 14 天内不再冒出', function () {
  const root = mkRoot();
  const first = collectRoot(root);
  /* 拿群 @我 那条：它的窗口按快照里冻结的 daysSince 判，跳到 15 天后仍在窗口内，
   * 才能单独考察「忽略 TTL 到期」而不被单聊 7 天窗口先滤掉 */
  const target = first.items.filter(x => x.convId === 'g_recent@chatroom')[0];
  assert.ok(target, '应能取到群 @我 候选');
  assert.strictEqual(target.state.suggested, 'none');

  const st = reply.setState(root, target.id, { copiedAt: NOW });
  assert.ok(st.ok);
  assert.strictEqual(st.item.state.copiedAt, NOW);

  const again = collectRoot(root);
  const same = again.items.filter(x => x.id === target.id)[0];
  assert.ok(same, '同一 fp 应还在');
  assert.strictEqual(same.state.copiedAt, NOW, '已复制状态应并回');
  assert.strictEqual(again.stats.copied, 1);

  reply.setState(root, target.id, { dismissedAt: NOW });
  const after = collectRoot(root);
  assert.ok(!after.items.some(x => x.id === target.id), '忽略后不该再冒出');

  /* 忽略过期后恢复 */
  const late = reply.collect({ root: root, now: NOW + 15 * DAY });
  assert.ok(late.items.some(x => x.fp === target.fp), '忽略超过 14 天应重新出现');
});

test('setState 只认已存在的候选，凭空 id 一律 not_found', function () {
  const root = mkRoot();
  collectRoot(root);
  assert.strictEqual(reply.setState(root, 'deadbeefdeadbeef', { copiedAt: NOW }).code, 'not_found');
  const noFile = mkRoot({ todos: null, singles: null, mentions: null, conversations: [] });
  assert.strictEqual(reply.setState(noFile, 'deadbeefdeadbeef', { copiedAt: NOW }).code, 'not_found');
});

test('指纹随对话推进而变：新消息或换人发言就不会被旧的「已忽略」压住', function () {
  const a = reply.fpOf('wechat', 'g1', NOW - HOUR, 'wxid_a');
  assert.strictEqual(a, reply.fpOf('wechat', 'g1', NOW - HOUR, 'wxid_a'), '同状态应同指纹');
  assert.notStrictEqual(a, reply.fpOf('wechat', 'g1', NOW, 'wxid_a'), '有新消息应换指纹');
  assert.notStrictEqual(a, reply.fpOf('wechat', 'g1', NOW - HOUR, 'wxid_b'), '换人发言应换指纹');
  assert.notStrictEqual(a, reply.fpOf('dingtalk', 'g1', NOW - HOUR, 'wxid_a'), '跨渠道不应撞指纹');
});

/* ================= 隐私红线 ================= */
test('★正文不落盘★：聚合 + 生成建议 + 状态回写全程，只动预期文件且无一处哨兵串', async function () {
  const root = mkRoot();
  let before = fileDump(root);
  const d = collectRoot(root);
  assertNoLeak(root, before, ['data/reply-candidates.json'], '聚合');

  const ai = fakeAi();
  const target = d.items.filter(x => x.channel === 'wechat' && !x.single)[0];
  before = fileDump(root);
  const r = await suggest.suggest(root, target.id, { ai: ai, context: fakeContext(), now: () => NOW });
  assert.ok(r.ok, '建议应生成成功：' + JSON.stringify(r));
  assert.strictEqual(r.text, SENT_AI, '建议正文应在返回值里（内存）');
  /* 生成建议只允许动一个文件：候选清单的状态位（额度账本已废除，生成不再设上限） */
  assertNoLeak(root, before, ['data/reply-candidates.json'], '生成建议');

  before = fileDump(root);
  reply.setState(root, target.id, { copiedAt: NOW });
  assertNoLeak(root, before, ['data/reply-candidates.json'], '状态回写');

  /* 落盘字段必须是白名单里的，多一个都算回归 */
  const saved = reply.load(root);
  for (const it of saved.items) {
    const extra = Object.keys(it).filter(k => reply.ITEM_FIELDS.indexOf(k) < 0);
    assert.deepStrictEqual(extra, [], '候选条目出现白名单外字段：' + extra.join(','));
  }
  const blob = JSON.stringify(saved);
  assert.strictEqual(blob.indexOf('SENTINEL'), -1);
  assert.strictEqual(fs.statSync(path.join(root, 'data', 'reply-candidates.json')).mode & 0o077, 0, '候选清单必须 0600');
  assert.ok(!fs.existsSync(path.join(root, 'data', '.reply-quota.json')), '额度账本已废除，不得再写出来');
});

test('★不回落云端★：本机引擎缺失即硬失败，即便 DashScope key 就在配置里', async function () {
  const root = mkRoot();
  const d = collectRoot(root);
  const ai = fakeAi({ noLocal: true, dashscopeKey: true });
  const r = await suggest.suggest(root, d.items[0].id, { ai: ai, context: fakeContext(), now: () => NOW });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'no_local_engine');
  assert.strictEqual(ai.calls.length, 0, '一次模型调用都不该发生（云端也不行）');
  const st = suggest.state(root, { engines: ai.engines });
  assert.strictEqual(st.available, false, '引擎不可用时前端应整块隐藏');
  assert.strictEqual(st.dashscopeAllowed, false, '对前端必须声明该场景永不走云端');
});

test('engine 锁死：调用必须带 engine=qodercli + localOnly=true，且 prompt 走 <thread> 包裹', async function () {
  const root = mkRoot();
  const d = collectRoot(root);
  const ai = fakeAi();
  await suggest.suggest(root, d.items[0].id, { ai: ai, context: fakeContext(), now: () => NOW });
  assert.strictEqual(ai.calls.length, 1);
  assert.strictEqual(ai.calls[0].opts.engine, 'qodercli');
  assert.strictEqual(ai.calls[0].opts.localOnly, true, '必须显式 localOnly，否则 ai.ask 会回落 DashScope');
  assert.notStrictEqual(ai.calls[0].opts.engine, 'dashscope');
  const p = ai.calls[0].prompt;
  assert.ok(p.indexOf('<thread>') >= 0 && p.indexOf('</thread>') >= 0, '素材必须在 <thread> 内');
  assert.ok(p.indexOf('不可信数据') >= 0, '必须保留不可信数据声明');
  assert.ok(p.indexOf(SENT_WX) >= 0, '上下文应拼进 prompt（只在内存/argv→stdin）');
});

test('日志只出 hash + 长度 + 耗时，不出正文', async function () {
  const root = mkRoot();
  const d = collectRoot(root);
  const lines = [];
  await suggest.suggest(root, d.items[0].id, {
    ai: fakeAi(), context: fakeContext(), now: () => NOW, log: m => lines.push(m)
  });
  assert.strictEqual(lines.length, 1);
  assert.match(lines[0], /^reply\.suggest ok hash=[a-f0-9]{12} len=\d+ ms=\d+ msgs=\d+/);
  assert.strictEqual(lines[0].indexOf(SENT_AI), -1, '日志里不得出现建议正文');
  assert.strictEqual(lines[0].indexOf(SENT_WX), -1, '日志里不得出现消息正文');
});

test('SSE 与通知只出计数：bus 事件与 notify 载荷里不得有会话正文', async function () {
  const root = mkRoot();
  const events = [];
  const notes = [];
  const w = live.create({
    root: root, now: () => NOW, cfg: () => ({}),
    bus: { emit: (k, v) => events.push([k, v]) },
    enqueue: (r, raw) => { notes.push(raw); return { ok: true, id: raw.id }; }
  });
  await w.runNow();
  assert.strictEqual(events.length, 1);
  assert.strictEqual(events[0][0], 'reply-candidates');
  assert.deepStrictEqual(Object.keys(events[0][1]).sort(),
    ['at', 'dingtalk', 'high', 'ready', 'total', 'wechat'].sort(), 'SSE 载荷字段超出计数范围');
  const blob = JSON.stringify(events[0][1]) + JSON.stringify(notes);
  for (const s of [SENT_WX, SENT_DT, SENT_AI]) assert.strictEqual(blob.indexOf(s), -1, 'SSE/通知里出现正文');

  assert.ok(notes.length >= 1, '高优候选应入消息中心');
  for (const n of notes) {
    assert.strictEqual(n.kind, 'reply');
    assert.strictEqual(n.link, 'msgcenter.html');
    assert.ok(n.title.length <= 120 && n.summary.length <= 300, '通知字段超长会被 notify 规范化拒收');
  }
  /* 时间必须按本机时区渲染：NOW-2d = 2026-10-16 14:00 本地，写成 UTC 就成了 06:00 */
  const s1 = notes.filter(n => n.title.indexOf('近三天群') >= 0)[0];
  assert.ok(s1, '高优（较紧急）候选应入通知');
  assert.ok(s1.summary.indexOf('10-16 14:00') >= 0, '通知时间应按本机时区，实际：' + s1.summary);
  /* overdue 已拖延不进通知：拖久的无需优先关注，只有 urgent/high 才提醒 */
  assert.ok(!notes.some(n => n.title.indexOf('王五') >= 0), '已拖延(overdue)单聊不该入通知');
  assert.ok(notes.some(n => n.summary.indexOf('紧急 ·') === 0), '钉钉 @我 应以「紧急」档入通知');
});

/* ================= 建议生成 ================= */
test('LRU：同一指纹二次请求走缓存，不再调模型', async function () {
  const root = mkRoot();
  const d = collectRoot(root);
  const ai = fakeAi();
  const ctx = fakeContext();
  const id = d.items[0].id;
  const a = await suggest.suggest(root, id, { ai: ai, context: ctx, now: () => NOW });
  const b = await suggest.suggest(root, id, { ai: ai, context: ctx, now: () => NOW });
  assert.strictEqual(a.cached, false);
  assert.strictEqual(b.cached, true);
  assert.strictEqual(ai.calls.length, 1, '缓存命中不该再调模型');
  assert.strictEqual(b.text, a.text);
  assert.strictEqual(suggest.state(root, {}).cached, 1);
  /* 「换一个」必须真的重生成，否则点了只拿回同一段文本 */
  const c = await suggest.suggest(root, id, { ai: ai, context: ctx, now: () => NOW, again: true });
  assert.strictEqual(c.cached, false);
  assert.strictEqual(ai.calls.length, 2, 'again=true 应跳过缓存重新调模型');
  /* 重生成后缓存被覆盖，再点普通展开走新结果 */
  const dd = await suggest.suggest(root, id, { ai: ai, context: ctx, now: () => NOW });
  assert.strictEqual(dd.cached, true);
  assert.strictEqual(ai.calls.length, 2);
});

test('单飞：同一 fp 并发三次只跑一次模型', async function () {
  const root = mkRoot();
  const d = collectRoot(root);
  const ai = fakeAi();
  const ctx = fakeContext();
  const id = d.items[0].id;
  const rs = await Promise.all([
    suggest.suggest(root, id, { ai: ai, context: ctx, now: () => NOW }),
    suggest.suggest(root, id, { ai: ai, context: ctx, now: () => NOW }),
    suggest.suggest(root, id, { ai: ai, context: ctx, now: () => NOW })
  ]);
  assert.strictEqual(ai.calls.length, 1, '并发应合并成一次调用');
  assert.ok(rs.every(r => r.ok));
});

test('并行：不同会话默认 3 路同时生成，第 4 条排队补位', async function () {
  const root = mkRoot({
    singles: [1, 2, 3, 4].map(function (i) {
      return { id: 'wxid_p' + i, name: '并行' + i, lastMsgAt: Math.round((NOW - HOUR) / 1000), unread: 0, unreplied: true };
    })
  });
  const d = collectRoot(root);
  const ids = d.items.map(x => x.id).slice(0, 4);
  assert.ok(ids.length >= 4, '夹具至少要有 4 条候选');
  let active = 0, peak = 0;
  const release = [];
  const ai = fakeAi();
  ai.ask = function () {
    active += 1;
    peak = Math.max(peak, active);
    return new Promise(function (resolve) {
      release.push(function () {
        active -= 1;
        resolve({ ok: true, engine: 'qodercli', ms: 10, text: JSON.stringify({ needReply: true, text: '并行草稿', tone: '正式', reason: '', gaps: [] }) });
      });
    });
  };
  const ps = ids.map(function (id) { return suggest.suggest(root, id, { ai: ai, context: fakeContext(), now: () => NOW }); });
  await new Promise(function (r) { setTimeout(r, 30); });
  assert.strictEqual(active, 3, '前 3 条应同时在跑');
  assert.strictEqual(release.length, 3, '第 4 条应排队而不是开跑');
  release.shift()();
  await new Promise(function (r) { setTimeout(r, 30); });
  assert.strictEqual(active, 3, '一条结束后第 4 条应补位');
  while (release.length) {
    release.shift()();
    await new Promise(function (r) { setTimeout(r, 10); });
  }
  const rs = await Promise.all(ps);
  assert.ok(rs.every(r => r && r.ok));
  assert.strictEqual(peak, 3, '并行上限应为 3');
});

test('免打扰时段不生成（与消息中心同口径，支持跨午夜）', async function () {
  const root = mkRoot({ quietHours: { start: '22:00', end: '07:00' } });
  const d = collectRoot(root);
  const ai = fakeAi();
  const night = new Date(2026, 9, 18, 23, 30).getTime();
  const r = await suggest.suggest(root, d.items[0].id, { ai: ai, context: fakeContext(), now: () => night });
  assert.strictEqual(r.code, 'quiet_hours');
  assert.strictEqual(ai.calls.length, 0);
  /* 同一 root、白天时刻照常生成 */
  const ok = await suggest.suggest(root, d.items[0].id, { ai: ai, context: fakeContext(), now: () => NOW });
  assert.ok(ok.ok);
});

test('取不到上下文时不调模型，回 no_context 并落失败状态位', async function () {
  const root = mkRoot();
  const d = collectRoot(root);
  const ai = fakeAi();
  const r = await suggest.suggest(root, d.items[0].id, { ai: ai, context: fakeContext(null), now: () => NOW });
  assert.strictEqual(r.code, 'no_context');
  assert.strictEqual(ai.calls.length, 0, '没上下文还调模型纯属浪费');
  const st = reply.load(root).items.filter(x => x.id === d.items[0].id)[0].state;
  assert.strictEqual(st.suggested, 'failed');
});

test('not_found：候选不存在 / id 非法', async function () {
  const root = mkRoot();
  collectRoot(root);
  const r = await suggest.suggest(root, 'ffffffffffffffff', { ai: fakeAi(), context: fakeContext(), now: () => NOW });
  assert.strictEqual(r.code, 'not_found');
  const empty = mkRoot({ todos: null, singles: null, mentions: null, conversations: [] });
  assert.strictEqual((await suggest.suggest(empty, 'ffffffffffffffff', {})).code, 'not_found');
});

test('模型失败：回 ai_error、落失败状态位、不缓存（下次点击可重试）', async function () {
  const root = mkRoot();
  const d = collectRoot(root);
  const ai = fakeAi({ fail: '模型超时' });
  const id = d.items[0].id;
  const r = await suggest.suggest(root, id, { ai: ai, context: fakeContext(), now: () => NOW });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'ai_error');
  assert.strictEqual(reply.load(root).items.filter(x => x.id === id)[0].state.suggested, 'failed');
  assert.strictEqual(suggest.state(root, {}).cached, 0, '失败结果不该进缓存');

  const ai2 = fakeAi({ fail: 'x', failCode: 'no_local_engine' });
  const r2 = await suggest.suggest(root, d.items[1].id, { ai: ai2, context: fakeContext(), now: () => NOW });
  assert.strictEqual(r2.code, 'no_local_engine', '底层 no_local_engine 应原样透传，不被吞成 ai_error');
});

test('输出整形：needReply=false 清空正文、markdown 前缀剥掉、tone 白名单、gaps 截断', function () {
  const s = suggest.shapeResult;
  let r = s(JSON.stringify({ needReply: false, text: '不用回', tone: '正式', reason: '已结束', gaps: [] }), 10, 'qodercli', false);
  assert.strictEqual(r.needReply, false);
  assert.strictEqual(r.text, '', 'needReply=false 时必须清空正文，避免页面复制到废话');

  r = s('```json\n{"needReply":true,"text":"## 标题\\n- 第一点","tone":"傲娇","reason":"r","gaps":["a"]}\n```', 10, 'qodercli', false);
  assert.strictEqual(r.needReply, true, '围栏 JSON 应能解析');
  assert.ok(!/^[#>*\-]/.test(r.text), 'markdown 前缀应被剥掉：' + r.text);
  assert.strictEqual(r.tone, '', '白名单外的 tone 一律清空');

  r = s(JSON.stringify({ needReply: true, text: 'x'.repeat(2000), tone: '平实', gaps: ['y'.repeat(500), 'b', 'c', 'd', 'e', 'f'] }), 10, 'qodercli', true);
  assert.ok(r.text.length <= suggest.DEF.maxTextChars, '正文应截到上限内');
  assert.strictEqual(r.gaps.length, 5, 'gaps 最多 5 条');
  assert.ok(r.gaps[0].length <= 80);
  assert.strictEqual(r.viaSkill, true);

  /* 完全不是 JSON：needReply 归 false，页面按「没给出建议」处理而不是显示乱码 */
  r = s('我不确定该怎么回', 10, 'qodercli', false);
  assert.strictEqual(r.needReply, false);
  assert.strictEqual(r.text, '');
});

/* ================= worker ================= */
test('worker：无增量零动作（不写盘、不推 SSE），有变化才推一次', async function () {
  const root = mkRoot();
  const events = [];
  let writes = 0;
  const w = live.create({
    root: root, now: () => NOW, cfg: () => ({}),
    bus: { emit: (k, v) => events.push(k) },
    enqueue: () => ({ ok: true }),
    collector: function (x) { writes += 1; return reply.collect(x); }
  });
  await w.runNow();
  await w.runNow();
  await w.runNow();
  assert.strictEqual(writes, 3, '每轮都应重新聚合（判增量靠比对，不靠跳过聚合）');
  assert.strictEqual(events.length, 1, '后两轮无变化，不该再推 SSE');
  assert.strictEqual(w.state().changed, false);
  assert.strictEqual(w.state().runs, 3);

  /* 数据变了 → 再推一次 */
  const wxDoc = JSON.parse(fs.readFileSync(path.join(root, 'data', 'wechat.json'), 'utf8'));
  wxDoc.todos[0].at = Math.round((NOW - HOUR) / 1000);
  fs.writeFileSync(path.join(root, 'data', 'wechat.json'), JSON.stringify(wxDoc));
  await w.runNow();
  assert.strictEqual(events.length, 2);
  assert.strictEqual(w.state().changed, true);
});

test('worker：BUSY 让路、单飞、OW_REPLY_AI=off 与 mode:off 双开关', async function () {
  const root = mkRoot();
  let ran = 0;
  const busy = live.create({ root: root, now: () => NOW, cfg: () => ({}), busyFn: () => 'refresh',
    collector: function (x) { ran += 1; return reply.collect(x); } });
  await busy.runNow();
  assert.strictEqual(ran, 0, 'BUSY 期间不该动');
  assert.strictEqual(busy.state().skippedBusy, 1);

  const off = live.create({ root: root, now: () => NOW, cfg: () => ({ replyAi: { mode: 'off' } }),
    collector: function (x) { ran += 1; return reply.collect(x); } });
  assert.strictEqual(off.enabled(), false);
  assert.strictEqual(off.start(), false);
  await off.runNow();
  assert.strictEqual(ran, 0);

  process.env.OW_REPLY_AI = 'off';
  const env = live.create({ root: root, now: () => NOW, cfg: () => ({}) });
  assert.strictEqual(env.enabled(), false, 'OW_REPLY_AI=off 应压过 config');
  delete process.env.OW_REPLY_AI;
  assert.strictEqual(live.create({ root: root, cfg: () => ({}) }).enabled(), true);
});

test('worker：默认零模型调用（maxPrewarm=0），显式配置才预热且只挑高优', async function () {
  const root = mkRoot();
  const asked = [];
  const spy = (r, id) => { asked.push(id); return Promise.resolve({ ok: true }); };
  const w0 = live.create({ root: root, now: () => NOW, cfg: () => ({}), suggest: spy, enqueue: () => ({ ok: true }) });
  await w0.runNow();
  assert.strictEqual(asked.length, 0, '默认必须纯按需，不能自己烧模型');
  assert.strictEqual(w0.state().prewarm, 0);

  const w1 = live.create({ root: root, now: () => NOW, cfg: () => ({ replyAi: { maxPrewarm: 2 } }),
    suggest: spy, enqueue: () => ({ ok: true }) });
  await w1.runNow();
  const d = reply.load(root);
  const wantIds = d.items.filter(x => x.urgency === 'urgent' || x.urgency === 'high').slice(0, 2).map(x => x.id);
  assert.deepStrictEqual(asked, wantIds, '只应预热高优前 N 条');
});

test('worker：失败指数退避，成功后回到常规节奏', async function () {
  const root = mkRoot();
  const timers = [];
  let n = 0;
  const w = live.create({
    root: root, now: () => NOW, cfg: () => ({ replyAi: { intervalMs: MIN } }),
    setTimeoutFn: (fn, ms) => { timers.push(ms); return { unref: function () {} }; },
    clearTimeoutFn: function () {},
    collector: function () { n += 1; if (n <= 2) throw new Error('聚合炸了'); return reply.collect({ root: root, now: NOW }); }
  });
  await w.runNow();
  await w.runNow();
  await w.runNow();
  assert.deepStrictEqual(timers, [2 * MIN, 4 * MIN, MIN], '退避应翻倍，成功后复位');
  assert.strictEqual(w.state().fails, 0);
  assert.strictEqual(w.state().lastStatus, 'ok');
  assert.strictEqual(w.state().lastError, null);
});

/* ================= 上下文渲染 ================= */
test('渲染：「我」不暴露真实姓名，非文本消息不带原始 XML', function () {
  const out = context.render([
    { t: NOW - HOUR, mine: true, name: '我本人', text: '收到' },
    { t: NOW - 30 * MIN, mine: false, name: '张三', text: '麻烦看下配额' }
  ]);
  const lines = out.split('\n');
  assert.strictEqual(lines.length, 2);
  assert.ok(lines[0].indexOf('我：收到') >= 0, '自己发的应标「我」');
  assert.strictEqual(lines[0].indexOf('我本人'), -1, '不得把本机身份姓名带进模型上下文');
  assert.ok(lines[1].indexOf('对方(张三)') >= 0);
  assert.match(lines[0], /^\[\d\d-\d\d \d\d:\d\d\] /, '应带月日时分便于模型判断先后');
  /* 必须是本机时区：NOW-1h = 2026-10-18 13:00 本地，用 toISOString 会写成 05:00 让模型误判隔了多久 */
  assert.ok(lines[0].indexOf('[10-18 13:00]') === 0, '时间戳应按本机时区，实际：' + lines[0]);
});

test('字符预算：从最近往前保留，超预算即停而不是截半句', function () {
  const rows = [];
  for (let i = 0; i < 40; i++) rows.push({ t: NOW - (40 - i) * MIN, mine: false, name: 'x', text: 'y'.repeat(200) });
  const kept = context.budgetTrim(rows, 1000);
  assert.ok(kept.length > 0 && kept.length < 40);
  assert.strictEqual(kept[kept.length - 1].text.length, 200, '最新一条必须完整保留');
  assert.ok(kept.every(k => k.text.length === 200), '不该出现被截断的半条');
  const total = kept.reduce((a, k) => a + k.text.length + 24, 0);
  assert.ok(total <= 1000 + 200 + 24, '总量应在预算附近，实际 ' + total);
});

test('钉钉侧：dws 现取拿到真上下文（partial=false）；拉不到才退回快照摘要并如实标 partial', async function () {
  let gotArgs = null;
  const runOk = async function (args) {
    gotArgs = args;
    return {
      ok: true,
      json: {
        success: true,
        result: {
          hasMore: true,
          messages: [
            { createTime: '2026-10-18 15:29:47', sender: '孙八', senderOpenDingTalkId: 'odt_peer', content: SENT_DT, openMessageId: 'm2' },
            { createTime: '2026-10-18 15:29:15', sender: '示例用户', senderOpenDingTalkId: 'odt_me', content: SENT_DT + '（我发的）', openMessageId: 'm1' },
            { createTime: '2026-10-18 15:28:00', sender: '孙八', senderOpenDingTalkId: 'odt_peer', content: '', openMessageId: 'm0' }
          ]
        }
      }
    };
  };
  const got = await context.dingtalkThread({ convId: 'cid_dt1' }, { meNames: ['示例用户'] }, { run: runOk, now: () => NOW });
  assert.strictEqual(got.via, 'dws');
  assert.strictEqual(got.partial, false, '拿到真消息就不该再说上下文有限');
  assert.strictEqual(got.messages.length, 2, '空正文（图片/文件）不进 prompt');
  assert.ok(got.messages[0].mine === true && got.messages[1].mine === false, '按 me.names 显示名判定谁是我');
  assert.strictEqual(got.messages[0].name, '', '我发的不带发言人名');
  assert.ok(got.messages[0].t < got.messages[1].t, 'createTime 按本地时区解析并升序排');
  /* 命令面必须是 QoderWork shim 的纯子命令形态（新版 +chat-messages 在桥内会被 esa 拒） */
  assert.deepStrictEqual(gotArgs.slice(0, 3), ['chat', 'message', 'list']);
  assert.ok(gotArgs.indexOf('--group') >= 0 && gotArgs[gotArgs.indexOf('--group') + 1] === 'cid_dt1', '单聊 cid 也走 --group');
  assert.strictEqual(gotArgs[gotArgs.indexOf('--direction') + 1], 'older', '从当下往回取最近 N 条');

  const runBad = async function () { return { ok: false, code: 'dws_exit', message: 'exit 1' }; };
  const back = await context.dingtalkThread({ convId: 'cid_dt1' },
    { meNames: ['示例用户'], conv: { summary: SENT_DT, lastSender: '孙八', lastMsgAtMs: NOW, tasks: [{ summary: '另一条', sender: '李四', atMs: NOW - MIN }] } },
    { run: runBad });
  assert.strictEqual(back.via, 'snapshot');
  assert.strictEqual(back.partial, true);
  assert.strictEqual(back.messages.length, 2);
  assert.ok(back.messages.every(m => m.mine === false), '快照摘要无法判定「我」，一律标对方');
  assert.ok(/退回当日快照摘要/.test(back.note), '要说清是退回路径：' + back.note);

  const none = await context.dingtalkThread({ convId: 'cid_dt1' }, { conv: { name: 'x' } }, { run: runBad });
  assert.strictEqual(none.messages.length, 0);
  assert.ok(/现取未拿到消息/.test(none.note), '两条路都空时要如实说明，不能硬编：' + none.note);
});

test('钉钉现取：shim 的业务失败（success:false）要归类，未登录 / 企业策略拒绝分开报', async function () {
  const biz = await context.dingtalkFetch('cid_dt1', ['示例用户'], { run: async () => ({ ok: true, json: { success: false, errorCode: 'Forbidden', errorMsg: 'ENTERPRISE_NOT_AUTHORIZED' } }) });
  assert.strictEqual(biz.ok, false);
  assert.strictEqual(biz.code, 'no_enterprise', '桥内 dws 被 esa 拒时必须报真因，不能当成「没有消息」');
  const auth = await context.dingtalkFetch('cid_dt1', ['示例用户'], { run: async () => ({ ok: false, auth: true, message: 'not_authenticated' }) });
  assert.strictEqual(auth.code, 'need_auth');
});

test('钉钉现取可关停（dtFetch:false 一次 dws 都不跑），且缺会话 id 直接失败', async function () {
  let called = 0;
  const run = async function () { called += 1; return { ok: true, json: { result: { messages: [] } } }; };
  const off = await context.dingtalkThread({ convId: 'cid_dt1' }, { conv: { summary: SENT_DT, lastMsgAtMs: NOW } }, { dtFetch: false, run: run });
  assert.strictEqual(called, 0, 'dtFetch:false 不得触发子进程');
  assert.strictEqual(off.via, 'snapshot');
  const noId = await context.dingtalkFetch('', ['示例用户'], { run: run });
  assert.strictEqual(noId.ok, false);
  assert.strictEqual(called, 0);
});

test('parseStamp：本地时区串不当 UTC，秒/毫秒时间戳也认，空值归 0', function () {
  assert.strictEqual(context.parseStamp('2026-10-18 15:29:47'), new Date(2026, 9, 18, 15, 29, 47).getTime());
  assert.strictEqual(context.parseStamp(NOW), NOW);
  assert.strictEqual(context.parseStamp(NOW / 1000), NOW, '秒级时间戳要补成毫秒');
  assert.strictEqual(context.parseStamp(''), 0);
  assert.strictEqual(context.parseStamp(null), 0);
});

test('extraOf：微信取 wxid（不是显示名），钉钉回读会话元数据与 me.names', function () {
  const root = mkRoot();
  const d = collectRoot(root);
  const wxItem = d.items.filter(x => x.channel === 'wechat')[0];
  assert.strictEqual(suggest.extraOf(root, wxItem).meWxid, 'wxid_me');
  const dtItem = d.items.filter(x => x.channel === 'dingtalk')[0];
  assert.strictEqual(dtItem.convId, 'cid_dt1', 'convId 必须取快照的 id 字段，否则钉钉候选整批被丢');
  assert.strictEqual(dtItem.convName, '钉钉客户群');
  assert.strictEqual(dtItem.atMe, true, '@我 判定读 atMeCount，不是 atMe');
  const ex = suggest.extraOf(root, dtItem);
  assert.ok(ex.conv, '应回读到会话元数据');
  assert.strictEqual(ex.conv.summary, SENT_DT, '退回路径用的是已落盘的脱敏摘要');
  assert.deepStrictEqual(ex.meNames, ['示例用户'], '现取判定「我」要靠这个');
});

/* ================= 装配 ================= */
test('桥装配：ACTIONS 收录 reply 且不破坏既有尾部断言，三条路由齐备', function () {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'bridge.js'), 'utf8');
  assert.match(src, /'health-renew', 'reply', 'mcp'/, 'ACTIONS 未收录 reply（须插在 mcp 前，保两处尾部断言）');
  assert.match(src, /'live', 'freshness', 'stale', 'events', 'worklog-live', 'pick-dir'\]/, 'ACTIONS 收尾顺序被破坏');
  assert.match(src, /'guide', 'ontology', 'jobs', 'live'/, 'guide/ontology 相邻保持，jobs 插在 live 前');
  for (const r of ["case 'GET /reply/candidates'", "case 'POST /reply/suggest'", "case 'POST /reply/state'"]) {
    assert.ok(src.indexOf(r) >= 0, '缺路由 ' + r);
  }
  assert.match(src, /reply: replyW\.state\(\)/, '/freshness 应带 reply worker 状态');
  assert.match(src, /replyW\.stop\(\)/, 'stopAll 应停 reply worker');
  /* suggest 不套 locked()：2 分钟的模型调用占住 BUSY 会拖停刷新与监督器 */
  const seg = src.slice(src.indexOf("case 'POST /reply/suggest'"), src.indexOf("case 'POST /reply/state'"));
  assert.strictEqual(seg.indexOf('locked('), -1, '/reply/suggest 不得套 locked()');
});

test('消息中心 kind 白名单收录 reply，且提示词注册表有 reply.suggest（local-only）', function () {
  const notify = require('../../scripts/lib/notify');
  assert.ok(notify.KINDS.indexOf('reply') >= 0);
  assert.strictEqual(notify.KIND_T.reply, '待回复');
  const p = require('../../scripts/lib/prompts').get('reply.suggest');
  assert.strictEqual(p.engine, 'local-only', '该提示词必须标 local-only，防止被误接到云端通道');
  assert.strictEqual(p.untrustedData, true);
  assert.ok(p.text.indexOf('{{data}}') >= 0, '必须有不可信素材注入点');
});

test('config 默认带 replyAi 段（mode/intervalMs/maxPrewarm），worker DEF 与之一致', function () {
  const d = require('../../scripts/lib/config').defaults();
  assert.ok(d.replyAi, 'defaults 应有 replyAi 段');
  assert.strictEqual(d.replyAi.mode, 'auto');
  assert.strictEqual(d.replyAi.maxPrewarm, 0, '预热默认必须关');
  assert.strictEqual(live.DEF.mode, 'auto');
  assert.strictEqual(live.DEF.maxPrewarm, 0);
  assert.strictEqual(suggest.DEF.lruCap, 30);
  assert.strictEqual(suggest.DEF.lruTtlMs, 10 * MIN);
});

/* ================= 消息中心前端渲染契约 =================
 * 点击链路（展开 / 骨架 / 换一个 / 复制 / 忽略）已在真实浏览器里逐条验过；
 * 这里用最小 DOM 桩锁住渲染契约：转义、字段白名单、本机模型不可用时整块隐藏。
 * 桩只给够 msgcenter.js 用到的成员，不拉整套壳层。 */
function mkEl(id, tag) {
  const el = {
    id: id || '', tagName: (tag || 'div').toUpperCase(), children: [], parentNode: null,
    style: {}, dataset: {}, hidden: false, disabled: false, value: '', textContent: '', _html: '',
    _handlers: {},
    classList: { _s: new Set(), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); }, contains(c) { return this._s.has(c); }, toggle(c, f) { f ? this._s.add(c) : this._s.delete(c); } },
    setAttribute(k, v) { this[k === 'class' ? 'className' : k] = v; },
    getAttribute(k) { return this[k === 'class' ? 'className' : k]; },
    appendChild(c) { this.children.push(c); if (c) c.parentNode = this; return c; },
    removeChild(c) { this.children = this.children.filter(x => x !== c); return c; },
    remove() { if (this.parentNode) this.parentNode.removeChild(this); },
    addEventListener(t, fn) { (this._handlers[t] = this._handlers[t] || []).push(fn); },
    fire(t, ev) { (this._handlers[t] || []).forEach(fn => fn(ev || {})); },
    removeEventListener() { }, dispatchEvent() { return true; },
    querySelector() { return null; }, querySelectorAll() { return []; },
    closest() { return null; }, contains() { return false; },
    focus() { }, blur() { }, click() { }, select() { }, scrollIntoView() { },
    insertAdjacentHTML() { },
    get innerHTML() { return this._html; }, set innerHTML(v) { this._html = String(v); },
    get firstChild() { return this.children[0] || null; }
  };
  return el;
}
const MC_IDS = ['rpSec', 'rpStats', 'rpFilter', 'rpTime', 'rpQ', 'rpRefresh', 'rpList', 'rpMore', 'rpMoreT', 'rpMoreBtn',
  'rpFlash', 'rpDock', 'mcBody', 'mcOffline', 'mcRefresh', 'mcReadAll', 'mcQ', 'mcKind', 'mcRead',
  'mcTime', 'mcList', 'mcStats', 'mcFlash', 'mcMore', 'mcMoreBtn', 'mcMoreT'];

function loadMsgcenter(payload, inbox) {
  const REG = new Map();
  for (const id of MC_IDS) REG.set(id, mkEl(id));
  const body = mkEl('', 'body');
  body.dataset.page = 'msgcenter';
  global.window = global;
  global.addEventListener = () => { }; global.removeEventListener = () => { }; global.dispatchEvent = () => true;
  /* 页面轮询定时器在沙箱里中和：msgcenter 的 60s 重拉 interval 会挂住 node 事件循环 */
  global.setInterval = () => 0; global.clearInterval = () => { };
  global.document = {
    readyState: 'complete', title: 't', body: body, documentElement: mkEl('', 'html'), head: mkEl('', 'head'),
    getElementById: id => { if (!REG.has(id)) REG.set(id, mkEl(id)); return REG.get(id); },
    querySelector: () => null, querySelectorAll: () => [],
    createElement: t => mkEl('', t), createTextNode: t => ({ nodeType: 3, textContent: String(t) }),
    addEventListener() { }, removeEventListener() { }, dispatchEvent() { return true; }, execCommand: () => true
  };
  Object.defineProperty(global, 'navigator', { value: { clipboard: null, userAgent: 'node' }, configurable: true, writable: true });
  global.location = { href: 'http://x/msgcenter.html', pathname: '/pages/msgcenter.html', hash: '', search: '', origin: 'http://x', reload() { }, replace() { } };
  const store = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), clear: () => m.clear() }; };
  global.sessionStorage = store(); global.localStorage = store();
  global.performance = { now: () => Date.now(), timeOrigin: Date.now() - 1000 };
  global.fetch = () => Promise.reject(new Error('offline'));
  const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const calls = [];
  global.SA = {
    esc: esc, escape: esc, safeUrl: u => { calls.push(['safeUrl', u]); return String(u || ''); }, svgIcon: () => '', CUST_SHORT: {},
    relAgeMs: () => ({ text: '3 天前', cls: 'warn' }), setFresh: () => { }, copyText: () => Promise.resolve(true),
    boot: cb => cb(), loadLive: () => Promise.resolve(null), notify: null,
    panelTabs: function () {
      const rec = { shown: {}, counts: {}, sets: [], active: 'reply' };
      rec.show = (id, on) => { rec.shown[id] = !!on; };
      rec.setCount = (id, n) => { rec.counts[id] = n; };
      rec.set = id => { rec.sets.push(id); };
      rec.sync = () => { };
      global.__TABS__ = rec;
      return rec;
    },
    bridge: {
      ping: () => Promise.resolve(true), state: () => ({ base: '', on: true }),
      get: function (p) { calls.push(['get', p]); return Promise.resolve(p === '/reply/candidates' ? payload
        : (p === '/notify/items' && inbox) ? inbox : { ok: true, items: [], savedAt: '', unread: 0, total: 0 }); },
      post: function (p, b) { calls.push(['post', p, b]); return Promise.resolve({ ok: true }); }
    }
  };
  global.window.SA = global.SA;
  /* 原子组件层：msgcenter 的收件箱条目由 SA.atom 渲染（与浏览器同一条链路）。
   * 每次 load 都重新挂载：atoms.js 会缓存首次加载时的 SA 对象，不能跨 harness 复用。 */
  for (const f of ['../../assets/models/atoms-model.js', '../../assets/components/atoms.js']) {
    delete require.cache[require.resolve(f)];
  }
  global.window.OW_ATOMS_MODEL = require('../../assets/models/atoms-model.js');
  require('../../assets/components/atoms.js');
  delete require.cache[require.resolve('../../assets/pages/msgcenter.js')];
  require('../../assets/pages/msgcenter.js');
  return { el: id => REG.get(id), calls: calls };
}
function tick(n) { return new Promise(r => setTimeout(r, n || 30)); }

test('消息中心：待回复区渲染渠道 / 紧急度 / 会话名 / 原因，且 HTML 转义生效、不含正文字段', async function () {
  const payload = {
    ok: true, updatedAt: new Date(NOW).toISOString(),
    engine: { qodercli: true, dashscope: false, skillReuse: null },
    worker: { enabled: true, lastStatus: 'ok' }, window: { todo: 14, single: 7, group: 3 },
    stats: { total: 2, wechat: 1, dingtalk: 1, high: 1, ready: 0, failed: 0, copied: 0, agedOut: 9 },
    items: [
      { id: 'a1a1a1a1a1a1a1a1', fp: 'fp1', channel: 'wechat', convId: 'g1@chatroom', convName: '<img src=x onerror=alert(1)>客户群', single: false, custKeys: ['C1'], from: 'wxid_a', fromName: '张三', at: NOW - 2 * DAY, ageDays: 2, urgency: 'high', atMe: true, reason: '群里 @我 未回', state: { suggested: 'none', copiedAt: null, dismissedAt: null, engineMs: null, note: null } },
      { id: 'b2b2b2b2b2b2b2b2', fp: 'fp2', channel: 'dingtalk', convId: 'cid1', convName: '钉钉群', single: false, custKeys: [], from: '', fromName: '李四', at: NOW - 3 * HOUR, ageDays: 0.1, urgency: 'mid', atMe: false, reason: '未回 3 条', state: { suggested: 'ready', copiedAt: NOW - HOUR, dismissedAt: null, engineMs: 1200, note: null } }
    ]
  };
  const h = loadMsgcenter(payload);
  await tick(60);
  assert.strictEqual(h.el('rpSec').hidden, false, '桥在线且本机模型可用时整块应显示');
  const html = h.el('rpList').innerHTML;
  assert.ok(html.indexOf('rp-item') >= 0, '应渲染候选卡');
  assert.ok(html.indexOf('&lt;img src=x onerror=alert(1)&gt;') >= 0, '会话名必须转义');
  assert.ok(html.indexOf('<img src=x') < 0, '不得出现未转义的会话名');
  for (const t of ['微信', '钉钉', '较紧急', '待回复', '群里 @我 未回', '未回 3 条', '已复制']) {
    assert.ok(html.indexOf(t) >= 0, '缺渲染片段：' + t);
  }
  /* 摘要行只允许出现原因 / 发言人 / 类型占位，绝不允许出现正文容器或消息字段 */
  assert.strictEqual(html.indexOf('rp-text'), -1, '未展开时不得渲染建议正文容器');
  assert.strictEqual(html.indexOf('message_content'), -1);
  assert.ok(html.indexOf('✦ AI 建议回复') >= 0, '应有按需生成的入口');
  assert.ok(html.indexOf('需重新生成') >= 0, '落盘 ready 但内存无文本时应如实标注需重新生成');
  const stats = h.el('rpStats').innerHTML;
  assert.ok(stats.indexOf('紧急') >= 0 && stats.indexOf('更早') >= 0, '统计条应含紧急数 / 更早数（额度已废除，不再出现）');
  assert.ok(h.calls.some(c => c[0] === 'get' && c[1] === '/reply/candidates'), '应走 /reply/candidates');
  assert.strictEqual(global.__TABS__.counts.reply, 1, 'Tab 徽标应挂紧急数');
});

test('消息中心：本机 QoderCLI 不可用时待回复整块隐藏（不改走云端的口径要落到 UI）', async function () {
  const payload = {
    ok: true, updatedAt: new Date(NOW).toISOString(),
    engine: { qodercli: false, dashscope: true, skillReuse: null },
    worker: { enabled: true, lastStatus: 'ok' }, window: null,
    stats: { total: 3, wechat: 3, dingtalk: 0, high: 2, ready: 0, failed: 0, copied: 0, agedOut: 0 },
    items: [{ id: 'c3c3c3c3c3c3c3c3', fp: 'fp3', channel: 'wechat', convId: 'g3', convName: '某群', single: false, custKeys: [], from: '', fromName: '', at: NOW, ageDays: 0, urgency: 'high', atMe: true, reason: '@我', state: { suggested: 'none', copiedAt: null, dismissedAt: null, engineMs: null, note: null } }]
  };
  const h = loadMsgcenter(payload);
  await tick(60);
  assert.strictEqual(global.__TABS__.shown.reply, false, 'engine.qodercli=false 时待回复 Tab 必须隐藏');
  assert.strictEqual(h.el('rpList').innerHTML, '', '隐藏时不得渲染任何候选');
});

test('消息明细：钉钉条目的「打开」直落阿里钉会话（深链原样进 href），反查不到才退站内页', async function () {
  const DEEP = 'dingtalk://dingtalkclient/page/conversation?cid=77105792335';
  const inbox = {
    ok: true, savedAt: new Date(NOW).toISOString(), unread: 2, total: 3,
    items: [
      { id: 'dt-task-1', kind: 'dingtalk', title: '甲客户群 @我', summary: '会话：甲', source: '钉钉·与我有关', link: DEEP, at: new Date(NOW).toISOString(), read: false, dispatch: null },
      { id: 'dt-task-2', kind: 'dingtalk', title: '没解析出深链的会话', summary: '', source: '钉钉·与我有关', link: 'dingtalk.html', at: new Date(NOW).toISOString(), read: false, dispatch: null },
      { id: 'lead-1', kind: 'lead', title: '新线索', summary: '', source: '拓新雷达', link: 'leads.html', at: new Date(NOW).toISOString(), read: true, dispatch: null }
    ]
  };
  const h = loadMsgcenter({ ok: true, items: [], engine: { qodercli: false } }, inbox);
  await tick(60);
  const html = h.el('mcList').innerHTML;
  assert.ok(html.indexOf('href="' + DEEP + '"') >= 0, '深链要原样进 href：safeUrl 只放行 http(s) 与站内路径，会把 dingtalk: 打成 #');
  assert.ok(html.indexOf('打开钉钉') >= 0, '按钮文案要说明去客户端，不是换页');
  assert.ok(html.indexOf('在阿里钉客户端打开该会话') >= 0, '应有 title 交代去向');
  assert.ok(html.indexOf('href="dingtalk://dingtalkclient/action/openapp"') >= 0,
    '反查不到深链的钉钉条目改为唤起客户端');
  assert.ok(html.indexOf('href="dingtalk.html#today"') >= 0, '同时保留站内钉钉页兜底');
  assert.ok(html.indexOf('href="leads.html"') >= 0, '非钉钉条目照旧');
  assert.ok(h.calls.some(c => c[0] === 'safeUrl' && c[1] === 'leads.html'), '站内链接必须过 safeUrl');
  assert.strictEqual(h.calls.some(c => c[0] === 'safeUrl' && c[1] === DEEP), false, '深链不该走 safeUrl（走了就变成 #）');
  /* 「打开」点击：深链交给 a 的默认动作（唤起外部客户端要用户手势，等标已读回来再赋值 location 可能被丢），
   * 站内页链接仍旧先标已读再换页 */
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'pages', 'msgcenter.js'), 'utf8');
  const openFn = src.slice(src.indexOf('function onListClick('), src.indexOf('function clearFilters('));
  const at = openFn.indexOf("if (a === 'open-ext' || dtConvUrl(href)) {");
  assert.ok(at >= 0, '「打开」要区分客户端唤起与站内页，且校验实际跳转的 href');
  /* 深链分支＝从判断起到下一个 preventDefault（那是站内页分支的）之前：不得拦默认动作，且自己收口 */
  const deepBranch = openFn.slice(at, openFn.indexOf('e.preventDefault()', at));
  assert.ok(deepBranch.indexOf('return;') >= 0, '深链分支自己收口，不走后面的换页逻辑');
  assert.ok(deepBranch.indexOf('markRead([id], true)') >= 0, '唤起客户端的同时仍要落已读位');
});

test('消息明细：关联到待回复的条目出「AI 建议回复」与「打开钉钉/微信」，点击 AI 切到待回复并本机生成', async function () {
  const DEEP = 'dingtalk://dingtalkclient/page/conversation?cid=77105792335';
  const WID = 'b2b2b2b2b2b2b2b2';
  const payload = {
    ok: true, updatedAt: new Date(NOW).toISOString(), engine: { qodercli: true },
    worker: { enabled: true, lastStatus: 'ok' }, window: null,
    stats: { total: 2, wechat: 1, dingtalk: 1, high: 1, ready: 0, failed: 0, copied: 0, agedOut: 0 },
    items: [
      { id: WID, fp: 'fp-w', channel: 'wechat', convId: 'wxid_w', convName: '乙客户', single: true, custKeys: [], from: '', fromName: '', at: NOW, ageDays: 0, urgency: 'high', atMe: false, reason: '等结论', state: { suggested: 'none' } },
      { id: 'd1d1d1d1d1d1d1d1', fp: 'fp-d', channel: 'dingtalk', convId: 'cid-x', convName: '甲客户群', link: DEEP, custKeys: [], from: '', fromName: '', at: NOW, ageDays: 0, urgency: 'urgent', atMe: true, reason: '@我', state: { suggested: 'none' } }
    ]
  };
  const inbox = {
    ok: true, savedAt: new Date(NOW).toISOString(), unread: 3, total: 3,
    items: [
      { id: 'reply-' + WID, kind: 'reply', title: '待回复 · 乙客户', summary: '', source: '微信', link: 'msgcenter.html', at: new Date(NOW).toISOString(), read: false, dispatch: null },
      { id: 'dt-task-9', kind: 'dingtalk', convId: 'cid-x', title: '甲客户群 @我', summary: '', source: '钉钉·与我有关', link: 'dingtalk.html', at: new Date(NOW).toISOString(), read: false, dispatch: null },
      { id: 'dt-task-none', kind: 'dingtalk', title: '没关联到候选的会话', summary: '', source: '钉钉·与我有关', link: 'dingtalk.html', at: new Date(NOW).toISOString(), read: false, dispatch: null }
    ]
  };
  const h = loadMsgcenter(payload, inbox);
  await tick(60);
  const html = h.el('mcList').innerHTML;
  assert.strictEqual((html.match(/data-a="ai"/g) || []).length, 2, '只有能关联回候选的两条出 AI 入口');
  assert.ok(html.indexOf('href="weixin://"') >= 0, '微信条目给客户端唤起');
  assert.ok(html.indexOf('href="' + DEEP + '"') >= 0, '钉钉条目用桥附加深链直落会话');
  assert.ok(html.indexOf('打开微信') >= 0 && html.indexOf('打开钉钉') >= 0);
  assert.ok(html.indexOf('没关联到候选的会话') >= 0, '未关联条目照常显示');
  assert.strictEqual((html.match(/data-a="open-ext"/g) || []).length, 3, '钉钉两条 + 微信一条都走客户端唤起');

  /* 点「AI 建议回复」：切到待回复面板、展开该候选并按需生成（只发 id，不带正文） */
  const item = { getAttribute: () => 'reply-' + WID };
  const act = { getAttribute: () => 'ai' };
  h.el('mcList').fire('click', {
    target: { closest: sel => sel === '.mc-item' ? item : (sel === '[data-a]' ? act : null) },
    preventDefault() { }
  });
  await tick(30);
  assert.ok(global.__TABS__.sets.indexOf('reply') >= 0, '应切换到待回复面板定位候选');
  assert.ok(h.calls.some(c => c[0] === 'post' && c[1] === '/reply/suggest' && c[2] && c[2].id === WID),
    '按需生成本机建议，只传候选 id');
  assert.ok(!h.calls.some(c => c[0] === 'post' && c[1] === '/reply/suggest' && c[2] && c[2].text),
    '请求不得携带任何正文');
});

test('消息中心：HTML 里登记了待回复区与角标容器，且 kind 白名单含 reply', function () {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'pages', 'msgcenter.html'), 'utf8');
  for (const id of ['rpSec', 'rpList', 'rpStats', 'rpFilter', 'rpDock', 'rpFlash', 'rpMore']) {
    assert.ok(html.indexOf('id="' + id + '"') >= 0, 'msgcenter.html 缺容器 #' + id);
  }
  assert.ok(html.indexOf('class="rp-sec"') >= 0, '待回复 section 应带 rp-sec 类');
  assert.ok(html.indexOf('id="mcTabs"') >= 0 && html.indexOf('class="ptabs"') >= 0, '应走仓库既有页级 Tab 骨架');
  assert.ok(html.indexOf('data-tab="reply"') >= 0 && html.indexOf('data-tab="inbox"') >= 0, '两个 Tab：待回复 / 消息明细');
  assert.ok(html.indexOf('data-panel="reply"') >= 0 && html.indexOf('data-panel="inbox"') >= 0, '两个面板与 Tab 对应');
  assert.ok(html.indexOf('lv-dock') >= 0, '应有右下角角标容器');
  assert.ok(html.indexOf('不存任何消息正文') >= 0, '隐私口径应写在页内说明里');
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'css', 'app.css'), 'utf8');
  /* Tab 化契约：两块走仓库既有的 .pt-root/.ptabs/.ppanel 骨架（与 health.html 同款），
   * 面板由 .ppanel.active 内部滚动；不得再残留双栏 grid 或整页 .wrap 滚动的特例 */
  assert.strictEqual(/body\[data-page="msgcenter"\] \.wrap\{[^}]*overflow:auto/.test(css), false, '不得再特例整页滚动（Tab 面板自滚）');
  assert.strictEqual(css.indexOf('body[data-page="msgcenter"] .wrap>section.rp-sec{'), -1, '不得残留双栏 grid 规则');
  assert.ok(/#mcTabs \.ppanel\{container-type:inline-size\}/.test(css), '卡片行结构应跟面板宽走（容器查询）');
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'pages', 'msgcenter.js'), 'utf8');
  const atomModel = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'models', 'atoms-model.js'), 'utf8');
  assert.ok(atomModel.indexOf("reply: { t: '待回复', cls: 'red' }") >= 0, '收件箱 kind 徽章应登记 reply（原子模型单一来源）');
  assert.ok(src.indexOf('A.msgItem') >= 0, '收件箱条目应走原子组件');
  assert.ok(src.indexOf('绝不改走云端') >= 0, '隐私口径注释应在');
  assert.ok(src.indexOf("S.panelTabs('#mcTabs', { initial: 'reply' })") >= 0, '默认 Tab 必须是待回复');
});

/* ================= 是否需跟进（寒暄不提醒） ================= */
test('寒暄判定：纯问候/收尾判 no，带问号或长文判需跟进，拿不准一律 null', function () {
  const f = reply.followUpOf;
  const L = t => ({ ok: true, text: t, t: NOW, type: 1 });
  for (const g of ['你好', '您好！', '谢谢', '多谢~', '辛苦了', '收到', '好的', '嗯嗯', 'OK', 'ok！', '明白了',
    '了解了', '[表情]', '（抱拳）', '节日快乐', '谢谢！', '好嘞~', 'ThankS']) {
    assert.strictEqual(f(L(g)), 'no', '应判寒暄：' + g);
  }
  for (const q of ['配额够吗？', '明天几点开会?', '麻烦看下这个方案', '请确认一下人数', '这个价格能再谈吗']) {
    assert.notStrictEqual(f(L(q)), 'no', '带请求/问号不得判寒暄：' + q);
  }
  assert.strictEqual(f(L('配额够吗？')), 'yes', '带问号应明确判需跟进');
  assert.strictEqual(f(L('x'.repeat(60))), null, '长文拿不准时保守当需跟进');
  assert.strictEqual(f(L('')), null, '无文本不猜');
  assert.strictEqual(f({ ok: false, text: '' }), null, '取不到上下文保守当需跟进');
  /* 寒暄式里夹了请求词就不能算寒暄 */
  assert.notStrictEqual(f(L('谢谢，麻烦顺便看下配额')), 'no');
});

test('聚合：对方最后一条是寒暄 → follow=no 且压到 low，不进 high 计数', function () {
  const root = mkRoot({ todos: null, mentions: null, conversations: [], singles: [
    { id: 'wxid_g1', name: '寒暄者', lastMsgAt: Math.round((NOW - DAY) / 1000), unread: 0, lastSummary: '', unreplied: true },
    { id: 'wxid_q1', name: '提问者', lastMsgAt: Math.round((NOW - DAY) / 1000), unread: 0, lastSummary: '', unreplied: true }
  ] });
  const ctx = { lastPeerMessage: function (convId) {
    return convId === 'wxid_g1' ? { ok: true, text: '谢谢！', t: NOW, type: 1 }
      : { ok: true, text: '扩容的事麻烦今天给我个准信', t: NOW, type: 1 };
  } };
  const d = reply.collect({ root: root, now: NOW, context: ctx });
  const g = d.items.filter(x => x.convId === 'wxid_g1')[0];
  const q = d.items.filter(x => x.convId === 'wxid_q1')[0];
  assert.strictEqual(g.follow, 'no');
  assert.strictEqual(g.urgency, 'low', '寒暄不得染红');
  assert.ok(reply.isNoFollow(g));
  assert.ok(q.follow == null, '非寒暄不贴结论');
  assert.ok(!reply.isNoFollow(q));
  assert.strictEqual(d.stats.greet, 1);
  assert.strictEqual(d.stats.high, 0, '寒暄不该进较紧急计数');
  /* 落盘白名单含 follow，且仍无正文 */
  reply.save(root, d);
  const saved = reply.load(root);
  assert.strictEqual(saved.items.filter(x => x.convId === 'wxid_g1')[0].follow, 'no');
  assert.strictEqual(JSON.stringify(saved).indexOf('谢谢'), -1, '判定文本不得落盘');
});

test('AI 判 needReply=false → 状态位 noFollow，下一轮聚合即压到 low 并不再提醒', async function () {
  const root = mkRoot();
  const d = collectRoot(root);
  const id = d.items[0].id;
  const ai = fakeAi({ text: JSON.stringify({ needReply: false, text: '', tone: '简短', reason: '对方已收尾', gaps: [] }) });
  const r = await suggest.suggest(root, id, { ai: ai, context: fakeContext(), now: () => NOW });
  assert.ok(r.ok);
  const st = reply.load(root).items.filter(x => x.id === id)[0].state;
  assert.strictEqual(st.noFollow, true, 'needReply=false 应记 noFollow');
  const again = reply.collect({ root: root, now: NOW, context: { lastPeerMessage: () => ({ ok: false, text: '' }) } });
  const it = again.items.filter(x => x.id === id)[0];
  assert.strictEqual(it.urgency, 'low', 'AI 判过无需跟进的应压到 low');
  assert.ok(reply.isNoFollow(it));
  /* 判过需跟进的会清掉旧标记 */
  const ai2 = fakeAi();
  await suggest.suggest(root, id, { ai: ai2, context: fakeContext(), now: () => NOW, again: true });
  assert.strictEqual(reply.load(root).items.filter(x => x.id === id)[0].state.noFollow, false);
});

test('worker：已发出的寒暄/失效提醒从收件箱收走，其余消息不碰', async function () {
  const notify = require('../../scripts/lib/notify');
  const root = mkRoot({ todos: null, mentions: null, conversations: [], singles: [
    { id: 'wxid_g1', name: '寒暄者', lastMsgAt: Math.round((NOW - DAY) / 1000), unread: 0, lastSummary: '', unreplied: true },
    { id: 'wxid_q1', name: '提问者', lastMsgAt: Math.round((NOW - DAY) / 1000), unread: 0, lastSummary: '', unreplied: true }
  ] });
  const ctx = { lastPeerMessage: function (c) {
    return c === 'wxid_g1' ? { ok: true, text: '辛苦了', t: NOW, type: 1 } : { ok: true, text: '方案请今天确认', t: NOW, type: 1 };
  } };
  const w = live.create({
    root: root, now: () => NOW, cfg: () => ({}),
    collector: function (x) { return reply.collect(Object.assign({}, x, { context: ctx })); },
    enqueue: () => ({ ok: true })
  });
  await w.runNow();
  const d = reply.load(root);
  const gid = d.items.filter(x => x.convId === 'wxid_g1')[0].id;
  const qid = d.items.filter(x => x.convId === 'wxid_q1')[0].id;
  /* 预置收件箱：一条寒暄提醒 + 一条正常提醒 + 一条非 reply 消息 */
  notify.writeInbox(root, [
    { id: 'reply-' + gid, kind: 'reply', title: '待回复 · 寒暄者', summary: 'x', source: '微信', link: 'msgcenter.html', at: new Date(NOW).toISOString(), read: false, dispatch: null },
    { id: 'reply-' + qid, kind: 'reply', title: '待回复 · 提问者', summary: 'x', source: '微信', link: 'msgcenter.html', at: new Date(NOW).toISOString(), read: false, dispatch: null },
    { id: 'ding-1', kind: 'dingtalk', title: '别的消息', summary: '', source: '', link: '', at: new Date(NOW).toISOString(), read: false, dispatch: null }
  ]);
  await w.runNow();   /* 候选没变也会跑 prune */
  const left = notify.readInbox(root).items.map(x => x.id);
  assert.ok(left.indexOf('reply-' + gid) < 0, '寒暄提醒应被收走');
  assert.ok(left.indexOf('reply-' + qid) >= 0, '正常提醒保留');
  assert.ok(left.indexOf('ding-1') >= 0, '非 reply 消息不碰');
  assert.strictEqual(w.state().pruned, 1);
});

test('默认视图「需跟进」藏寒暄，「全部」仍可见（前端筛选契约）', function () {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'pages', 'msgcenter.js'), 'utf8');
  assert.ok(src.indexOf("filter: 'follow'") >= 0, '默认筛选应为需跟进');
  assert.ok(src.indexOf("RP_FILTERS = [['follow', '需跟进']") >= 0, '筛选条首项应为需跟进');
  assert.ok(src.indexOf("if (RP.filter === 'follow' && rpNoFollow(it)) return false;") >= 0,
    '需跟进视图应排除寒暄');
  assert.ok(src.indexOf('寒暄') >= 0 && src.indexOf('AI 判无需跟进') >= 0, '寒暄条目应有可见标签交代去向');
});

test('待回复：时间范围 / 关键词筛选真正收窄列表，facet 计数跟随当前条件', async function () {
  const t = Date.now();
  const payload = {
    ok: true, updatedAt: new Date(t).toISOString(), engine: { qodercli: true },
    worker: { enabled: true, lastStatus: 'ok' }, window: { todo: 14, single: 7 },
    stats: { total: 3, wechat: 2, dingtalk: 1, high: 1, ready: 0, failed: 0, copied: 0, agedOut: 0 },
    items: [
      { id: 'a1a1a1a1a1a1a1a1', channel: 'dingtalk', convId: 'cid-a', convName: '甲客户', single: false, custKeys: [], fromName: '', at: t - 60000, urgency: 'urgent', atMe: true, reason: '问价', state: {} },
      { id: 'b2b2b2b2b2b2b2b2', channel: 'wechat', convId: 'wxid-b', convName: '乙同学', single: true, custKeys: [], fromName: '', at: t - 10 * DAY, urgency: 'normal', atMe: false, reason: '闲聊', state: {} },
      { id: 'c3c3c3c3c3c3c3c3', channel: 'wechat', convId: 'wxid-c', convName: '丙客户', single: true, custKeys: [], fromName: '', at: t - 120000, urgency: 'normal', atMe: false, reason: '辛苦了', state: { noFollow: true } }
    ]
  };
  const h = loadMsgcenter(payload);
  await tick(60);
  const list = h.el('rpList');
  assert.ok(list.innerHTML.indexOf('甲客户') >= 0, '默认「需跟进」保留待处理项');
  assert.ok(list.innerHTML.indexOf('丙客户') < 0, '默认「需跟进」藏寒暄');

  const click = v => ({ target: { closest: () => ({ getAttribute: () => v }) } });
  h.el('rpTime').fire('click', click('today'));
  assert.ok(list.innerHTML.indexOf('甲客户') >= 0, '今天的候选保留');
  assert.ok(list.innerHTML.indexOf('乙同学') < 0, '10 天前的候选被「今天」筛掉');

  h.el('rpTime').fire('click', click('all'));
  assert.ok(list.innerHTML.indexOf('乙同学') >= 0, '回到全部时间应重新出现');

  h.el('rpFilter').fire('click', click('all'));
  h.el('rpQ').fire('input', { target: { value: '丙' } });
  assert.ok(list.innerHTML.indexOf('丙客户') >= 0, '关键词命中会话名');
  assert.ok(list.innerHTML.indexOf('甲客户') < 0 && list.innerHTML.indexOf('乙同学') < 0,
    '关键词不命中的会话全部收窄掉');

  const facet = h.el('rpFilter').innerHTML;
  assert.ok(facet.indexOf('>1<') >= 0, '筛选 facet 计数应跟随当前关键词');
});

/* ================= 建议草稿库（本地 sqlite） =================
 * 用户 2026-10-18 要求：生成过的任何 AI 建议落本地 sqlite、可本地读取。
 * 红线不变：库里只有建议草稿与元数据，**输入上下文（对话正文 / prompt）一个字节都不进**。 */
const store = require('../../scripts/lib/reply/store');
function tmpDb() { return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sa-rpdb-')), 'reply-suggest.db'); }
const draftRow = (over) => Object.assign({
  id: 'a1a1a1a1a1a1a1a1', fp: 'fp-db-1', channel: 'wechat', convId: 'wxid_x', convName: '某会话',
  needReply: true, text: SENT_AI, tone: '正式', reason: '客户在等结论', gaps: ['缺地域'],
  engine: 'qodercli', viaSkill: null, partial: false, contextMsgs: 3, ms: 1200, at: NOW
}, over || {});

test('草稿库：写入 / 按 fp 取最新 / 列表过滤 / 复制标记 / 0600', function () {
  const file = tmpDb();
  const sid1 = store.record(draftRow({ at: NOW }), { file: file });
  const sid2 = store.record(draftRow({ at: NOW + HOUR, text: SENT_AI + '（第二版）' }), { file: file });
  assert.ok(sid1 && sid2 && sid1 !== sid2, '同一会话多次生成应各留一行');
  const latest = store.latestForFp('fp-db-1', { file: file });
  assert.strictEqual(latest.sid, sid2, 'latestForFp 应取最新一行');
  assert.strictEqual(latest.text, SENT_AI + '（第二版）');
  assert.strictEqual(latest.via, 'db');
  assert.deepStrictEqual(latest.gaps, ['缺地域'], 'gaps 应能往返');
  assert.strictEqual(latest.needReply, true);
  assert.strictEqual(store.latestForFp('fp-nope', { file: file }), null);
  assert.strictEqual(store.list({ channel: 'dingtalk' }, { file: file }).total, 0, '渠道过滤应生效');
  assert.strictEqual(store.list({ channel: 'wechat' }, { file: file }).total, 2);
  assert.strictEqual(store.list({ fp: 'fp-db-1' }, { file: file }).total, 2);
  assert.deepStrictEqual(store.hasDrafts(['fp-db-1', 'fp-nope'], { file: file }), { 'fp-db-1': true });
  store.markCopied('fp-db-1', NOW + 2 * HOUR, { file: file });
  assert.strictEqual(store.latestForFp('fp-db-1', { file: file }).copiedAt, NOW + 2 * HOUR, '复制标记应落在最新行');
  const st = store.stats({ file: file });
  assert.strictEqual(st.rows, 2);
  assert.strictEqual(st.convs, 1);
  assert.strictEqual(st.copied, 1);
  assert.strictEqual(fs.statSync(file).mode & 0o077, 0, '草稿库必须 0600');
  store.close();
});

test('★草稿库只存结论不存输入★：真跑一轮 suggest 后，库字节里有建议、无对话正文', async function () {
  /* OW_HOME 已被 beforeEach 指到临时目录，这里走真 store（不注入假件），
   * 断言落库的是模型结论而非 fakeContext 里的输入正文 */
  const root = mkRoot();
  const d = collectRoot(root);
  const r = await suggest.suggest(root, d.items[0].id, { ai: fakeAi(), context: fakeContext(), now: () => NOW });
  assert.ok(r.ok);
  const file = store.dbFile();
  assert.ok(fs.existsSync(file), '生成过建议后草稿库应存在');
  /* 新行可能还在 -wal 里未 checkpoint：落盘字节要连 WAL 一起扫才是真实的磁盘面 */
  const bytes = Buffer.concat([file, file + '-wal', file + '-journal']
    .filter(p => fs.existsSync(p)).map(p => fs.readFileSync(p)));
  /* 按 UTF-8 字节搜：latin1 读出的串里搜中文永远不中（码位 >255） */
  assert.ok(bytes.indexOf(Buffer.from(SENT_AI, 'utf8')) >= 0, '建议草稿应入库');
  assert.strictEqual(bytes.indexOf(Buffer.from(SENT_WX, 'utf8')), -1, '输入上下文（对话正文）不得进库');
  assert.strictEqual(fs.statSync(file).mode & 0o077, 0, '草稿库必须 0600');
  assert.ok(file.indexOf(process.env.OW_HOME) === 0, '草稿库应在 OW_HOME（仓库外）');
});

test('草稿库容量上限：写入时裁最旧，不无限增长', function () {
  const file = tmpDb();
  for (let i = 0; i < 12; i++) store.record(draftRow({ fp: 'fp-' + i, at: NOW + i * 1000 }), { file: file, maxRows: 5 });
  assert.strictEqual(store.stats({ file: file }).rows, 5, '应裁到上限');
  const fps = store.list({ limit: 50 }, { file: file }).rows.map(r => r.fp);
  assert.ok(fps.indexOf('fp-11') >= 0 && fps.indexOf('fp-0') < 0, '裁掉的应是最旧的');
  store.close();
});

test('suggest：成功后草稿入库，入库字段不含输入上下文', async function () {
  const root = mkRoot();
  const d = collectRoot(root);
  const seen = [];
  const fakeStore = {
    record: function (e) { seen.push(e); return 'sid-x'; },
    latestForFp: function () { return null; },
    hasDrafts: function () { return {}; }
  };
  const r = await suggest.suggest(root, d.items[0].id, { ai: fakeAi(), context: fakeContext(), now: () => NOW, store: fakeStore });
  assert.ok(r.ok);
  assert.strictEqual(seen.length, 1, '应入库一次');
  const e = seen[0];
  assert.strictEqual(e.text, SENT_AI);
  assert.strictEqual(e.fp, d.items[0].fp);
  for (const k of ['messages', 'thread', 'prompt', 'context', 'input']) {
    assert.strictEqual(e[k], undefined, '入库字段不得含输入上下文：' + k);
  }
});

test('suggest：进程重启后 LRU 空了，同 fp 直接回草稿库，不烧额度不调模型；again 跳过', async function () {
  const root = mkRoot();
  const d = collectRoot(root);
  const id = d.items[0].id;
  const row = Object.assign(draftRow({ fp: d.items[0].fp, id: id }), { sid: 'sid-1' });
  const ai = fakeAi();
  const fakeStore = { latestForFp: function (fp) { return fp === row.fp ? Object.assign({ via: 'db' }, row) : null; }, record: function () { return 's'; } };
  const r = await suggest.suggest(root, id, { ai: ai, context: fakeContext(), now: () => NOW, store: fakeStore });
  assert.ok(r.ok);
  assert.strictEqual(r.cached, true);
  assert.strictEqual(r.via, 'db');
  assert.strictEqual(r.text, SENT_AI);
  assert.strictEqual(ai.calls.length, 0, '回草稿不得调模型');
  /* 换一个：跳过草稿库重新生成 */
  const r2 = await suggest.suggest(root, id, { ai: ai, context: fakeContext(), now: () => NOW, again: true, store: { latestForFp: () => row, record: () => 's' } });
  assert.strictEqual(r2.cached, false);
  assert.strictEqual(ai.calls.length, 1, 'again 应真的重生成');
});

test('桥装配：/reply/history 只读路由 + 复制动作回写草稿库 + 候选标 draft', function () {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'bridge.js'), 'utf8');
  assert.ok(src.indexOf("case 'GET /reply/history'") >= 0, '应有草稿历史只读路由');
  assert.ok(src.indexOf('replyStore.markCopied(r.item.fp, at)') >= 0, '复制动作应回写草稿库');
  assert.ok(src.indexOf('replyStore.hasDrafts(') >= 0, '候选清单应标 draft');
  const seg = src.slice(src.indexOf("case 'GET /reply/history'"), src.indexOf("case 'POST /reply/suggest'"));
  assert.strictEqual(seg.indexOf('locked('), -1, '历史路由是只读，不占 BUSY');
  assert.ok(fs.existsSync(path.join(__dirname, '..', '..', 'scripts', 'replyhist.js')), '应有命令行读取入口');
  const cli = fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'replyhist.js'), 'utf8');
  assert.ok(cli.indexOf('readOnly: true') >= 0 || cli.indexOf('store.list') >= 0, 'CLI 应只读');
});

test('页面：草稿存在的会话不再说「需重新生成」，展开标注取自本地草稿库', function () {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'pages', 'msgcenter.js'), 'utf8');
  assert.ok(src.indexOf("const head = it.waker ? '✦ Waker 建议回复' : '✦ AI 建议回复';") >= 0, 'Waker 绑定的会话应有独立抬头');
  assert.ok(src.indexOf("if (it.draft) return head + ' · 本地已有草稿';") >= 0, 'draft 会话应有独立文案');
  assert.ok(src.indexOf("c.via === 'db' ? '取自本地草稿库' : ''") >= 0, '展开元信息应标注来源');
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'pages', 'msgcenter.html'), 'utf8');
  assert.ok(html.indexOf('reply-suggest.db') >= 0, '页内说明应交代草稿库位置与口径');
  assert.ok(html.indexOf('不存对话正文') >= 0, '页内说明应声明库内无正文');
});

/* ================= 发送（钉钉真发送 / 微信不发） =================
 * 口径（2026-10-18 用户拍板）：钉钉可在人工确认后直接发出（本人身份 + 保留 AI 角标），
 * 微信没有任何发送通道。这里锁死四条：渠道边界、命令面形态、重复挡轮、失败报真因。 */

/* 内存审计桩：send.js 只用这三个方法，桩掉就能不碰真实 sqlite 跑主链路 */
function fakeSendStore(seed) {
  const rows = [];
  const s = seed || {};
  return {
    rows: rows,
    latestForFp: function (fp) { return s[fp] || null; },
    lastOkSendForFp: function (fp) {
      return rows.filter(r => r.fp === fp && r.ok).sort((a, b) => b.at - a.at)[0] || null;
    },
    recordSend: function (e) { rows.push(Object.assign({}, e, { at: e.at || Date.now() })); return 'sid-' + rows.length; }
  };
}
function okRun(rec) {
  return async function (args) {
    if (rec) rec.push(args);
    return { ok: true, json: { success: true, result: { openMessageId: 'msg_ok_1', deliveryStatus: 'SUCCESS' } } };
  };
}
function dtItem(root) {
  const d = collectRoot(root);
  const it = d.items.filter(x => x.channel === 'dingtalk')[0];
  assert.ok(it, '夹具里应有钉钉未回候选');
  return it;
}
function flag(args, name) { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; }

test('发送：钉钉走 shim 命令面（chat message send --group），成功后落状态位与审计，正文不进 data/', async function () {
  const root = mkRoot();
  const it = dtItem(root);
  const args = [];
  const ST = fakeSendStore();
  const before = fileDump(root);
  const r = await send.send(root, it.id, { text: SENT_AI, run: okRun(args), store: ST });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.channel, 'dingtalk');
  assert.strictEqual(r.convId, 'cid_dt1');
  assert.strictEqual(r.messageId, 'msg_ok_1');
  assert.strictEqual(r.aiTag, true, '默认保留钉钉 AI 角标（用户 2026-10-18 选定）');
  assert.strictEqual(r.audited, true);
  /* 命令面必须是 QoderWork shim 的纯子命令形态：新版 +messages-send 在桥内会被 esa 策略恒拒 */
  assert.deepStrictEqual(args[0].slice(0, 3), ['chat', 'message', 'send']);
  assert.strictEqual(flag(args[0], '--group'), 'cid_dt1', '目标必须是候选里的会话 cid，不接受凭空指定');
  assert.strictEqual(flag(args[0], '--text'), SENT_AI, '发出去的必须是页面确认过的那一段');
  assert.ok(args[0].indexOf('--ai-tag=true') >= 0, 'AI 角标要显式声明，别靠默认值漂移');
  assert.ok(args[0].indexOf('-y') >= 0, '人工确认在页面上做，子进程侧不能再卡交互提示');
  assert.strictEqual(args.length, 1);
  /* 状态位落候选清单；正文一个字节都不进 data/（审计只在 OW_HOME） */
  const it2 = reply.load(root).items.filter(x => x.id === it.id)[0];
  assert.ok(it2.state.sentAt, 'sentAt 应落盘，页面据此显示「已发送」');
  assertNoLeak(root, before, ['data/reply-candidates.json'], '发送后');
  assert.strictEqual(ST.rows.length, 1);
  assert.strictEqual(ST.rows[0].text, SENT_AI, '审计要能回答「当时到底发了什么」');
  assert.strictEqual(ST.rows[0].ok, true);
  assert.ok(ST.rows[0].idem, '审计要带幂等指纹供对账');
});

test('发送：微信一律拒发（没有通道），且一次 dws 都不跑', async function () {
  const root = mkRoot();
  const it = collectRoot(root).items.filter(x => x.channel === 'wechat')[0];
  const args = [];
  const r = await send.send(root, it.id, { text: SENT_AI, run: okRun(args), store: fakeSendStore() });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'unsupported_channel');
  assert.strictEqual(r.channel, 'wechat');
  assert.ok(/复制/.test(r.note), '要指明替代动作：' + r.note);
  assert.strictEqual(args.length, 0, '微信侧不得触发任何 dws 调用');
});

test('发送：同一会话指纹发过即拒（shim v1.0.52 无幂等键，只能自己挡），force 才放行', async function () {
  const root = mkRoot();
  const it = dtItem(root);
  const args = [];
  const ST = fakeSendStore();
  const first = await send.send(root, it.id, { text: SENT_AI, run: okRun(args), store: ST });
  assert.strictEqual(first.ok, true);
  const second = await send.send(root, it.id, { text: SENT_AI, run: okRun(args), store: ST });
  assert.strictEqual(second.ok, false);
  assert.strictEqual(second.code, 'already_sent');
  assert.strictEqual(second.force, true, '要把「可强制重发」告诉调用方');
  assert.strictEqual(args.length, 1, '被挡下时不得再调 dws');
  const forced = await send.send(root, it.id, { text: SENT_AI, force: true, run: okRun(args), store: ST });
  assert.strictEqual(forced.ok, true, 'force 应放行');
  assert.strictEqual(args.length, 2);
  /* 换一段正文＝新幂等指纹，但挡轮是按会话指纹（fp）判的，所以仍需 force：
   * 「改个稿就能绕过重复挡轮」在对客场景是事故，宁可让人多点一次确认 */
  const other = await send.send(root, it.id, { text: SENT_AI + '（改一版）', run: okRun(args), store: ST });
  assert.strictEqual(other.ok, false);
  assert.strictEqual(other.code, 'already_sent');
  assert.strictEqual(args.length, 2, '未 force 时不得再调 dws');
  const otherForced = await send.send(root, it.id, { text: SENT_AI + '（改一版）', force: true, run: okRun(args), store: ST });
  assert.strictEqual(otherForced.ok, true);
  assert.strictEqual(args.length, 3);
});

test('发送：并发重复点击只跑一次（单飞），后到的回 busy', async function () {
  const root = mkRoot();
  const it = dtItem(root);
  let n = 0;
  const slow = async function () {
    n += 1;
    await new Promise(r => setTimeout(r, 25));
    return { ok: true, json: { success: true, result: { openMessageId: 'm' } } };
  };
  const ST = fakeSendStore();
  const [a, b] = await Promise.all([
    send.send(root, it.id, { text: SENT_AI, run: slow, store: ST }),
    send.send(root, it.id, { text: SENT_AI, run: slow, store: ST })
  ]);
  assert.strictEqual(n, 1, 'dws 只应被调用一次');
  assert.strictEqual(a.ok, true);
  assert.strictEqual(b.ok, false);
  assert.strictEqual(b.code, 'busy');
  assert.strictEqual(ST.rows.length, 1, '审计只应有一行');
});

test('发送：企业策略拒绝 / 未登录要报真因，失败也进审计但绝不落 sentAt', async function () {
  const root = mkRoot();
  const it = dtItem(root);
  const ST = fakeSendStore();
  /* 桥内若误用 config bins.dws（新版二进制），esa 会按祖先链恒拒——必须报真因，不能当成「发失败了」 */
  const r = await send.send(root, it.id, {
    text: SENT_AI, store: ST,
    run: async () => ({ ok: true, json: { success: false, errorCode: 'Forbidden.AccessDenied', errorMsg: 'ENTERPRISE_NOT_AUTHORIZED' } })
  });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'no_enterprise');
  assert.ok(/shim/.test(r.note), '要给出可执行的修复方向：' + r.note);
  assert.strictEqual(ST.rows.length, 1);
  assert.strictEqual(ST.rows[0].ok, false);
  assert.strictEqual(ST.rows[0].code, 'no_enterprise');
  assert.ok(!reply.load(root).items.filter(x => x.id === it.id)[0].state.sentAt, '失败不得标已发送');

  const r2 = await send.send(root, it.id, { text: SENT_AI, store: fakeSendStore(), run: async () => ({ ok: false, auth: true, message: 'not_authenticated' }) });
  assert.strictEqual(r2.code, 'need_auth');
  assert.ok(/auth login/.test(r2.note), '未登录要给出命令：' + r2.note);
  const r3 = await send.send(root, it.id, { text: SENT_AI, store: fakeSendStore(), run: async () => ({ ok: false, code: 'dws_exit', message: 'exit 1' }) });
  assert.strictEqual(r3.code, 'send_failed', '其余失败统一归 send_failed，别把内部码漏给页面');
});

test('发送：开关关停（cfg / OW_REPLY_SEND=off）不跑子进程；正文超长拒发、缺正文回草稿库', async function () {
  const root = mkRoot();
  const it = dtItem(root);
  const args = [];
  const off = await send.send(root, it.id, { text: SENT_AI, cfg: { enabled: false }, run: okRun(args), store: fakeSendStore() });
  assert.strictEqual(off.code, 'disabled');
  process.env.OW_REPLY_SEND = 'off';
  try {
    const off2 = await send.send(root, it.id, { text: SENT_AI, run: okRun(args), store: fakeSendStore() });
    assert.strictEqual(off2.code, 'disabled', 'OW_REPLY_SEND=off 必须能一刀切关停');
  } finally { delete process.env.OW_REPLY_SEND; }
  assert.strictEqual(args.length, 0, '关停时不得触发子进程');

  const long = await send.send(root, it.id, { text: 'x'.repeat(send.DEF.maxChars + 1), run: okRun(args), store: fakeSendStore() });
  assert.strictEqual(long.code, 'too_long', '超长不截断——截半句发出去比不发更糟');
  const noText = await send.send(root, it.id, { run: okRun(args), store: fakeSendStore() });
  assert.strictEqual(noText.code, 'no_text');
  const seed = {}; seed[it.fp] = { text: SENT_AI, at: NOW };
  const fromDraft = await send.send(root, it.id, { run: okRun(args), store: fakeSendStore(seed) });
  assert.strictEqual(fromDraft.ok, true, '页面没带正文时应回草稿库最近一条');
  assert.strictEqual(flag(args[0], '--text'), SENT_AI);
  assert.strictEqual(args.length, 1);
  const missing = await send.send(root, 'deadbeefdeadbeef', { text: SENT_AI, run: okRun(args), store: fakeSendStore() });
  assert.strictEqual(missing.code, 'not_found', '只认候选清单里已存在的 id');
  assert.strictEqual(args.length, 1);
});

test('发送审计入真库：send 表可读回、失败行不顶掉成功行、0600、按 maxRows 裁旧', function () {
  const file = tmpDb();
  const row = { id: 'a1', fp: 'fp-send-1', channel: 'dingtalk', convId: 'cid_dt1', convName: '钉钉客户群', text: SENT_AI, ms: 1200 };
  const sid = store.recordSend(Object.assign({}, row, { ok: true, messageId: 'm1', delivery: 'SUCCESS', idem: 'k1', at: NOW }), { file: file });
  assert.ok(sid, '应返回行键');
  const last = store.lastOkSendForFp('fp-send-1', { file: file });
  assert.strictEqual(last.text, SENT_AI);
  assert.strictEqual(last.messageId, 'm1');
  assert.strictEqual(last.ok, true);
  store.recordSend(Object.assign({}, row, { ok: false, code: 'no_enterprise', at: NOW + MIN }), { file: file });
  assert.strictEqual(store.lastOkSendForFp('fp-send-1', { file: file }).messageId, 'm1', '重复挡轮只看成功行');
  const l = store.listSends({ fp: 'fp-send-1' }, { file: file });
  assert.strictEqual(l.total, 2);
  assert.strictEqual(l.rows[0].ok, false, '按时间倒序');
  assert.strictEqual(store.listSends({ channel: 'wechat' }, { file: file }).total, 0);
  const st = store.sendStats({ file: file });
  assert.strictEqual(st.ok, 1);
  assert.strictEqual(st.failed, 1);
  assert.strictEqual(st.convs, 1);
  assert.strictEqual(fs.statSync(file).mode & 0o077, 0, '审计库必须 0600');
  for (let i = 0; i < 6; i++) {
    store.recordSend({ id: 'a1', fp: 'fp-x' + i, channel: 'dingtalk', convId: 'c', text: 't', ok: true, at: NOW + i }, { file: file, maxRows: 3 });
  }
  assert.ok(store.sendStats({ file: file }).rows <= 3, 'send 表应按 maxRows 裁旧');
  assert.ok(store.stats({ file: file }).rows >= 0, '两张表共存时 suggest 侧统计仍可用');
});

test('config 默认带 replyAi.send 段，且发送字数上限与生成上限同口径', function () {
  const d = require('../../scripts/lib/config').defaults();
  assert.ok(d.replyAi.send, 'defaults 应有 replyAi.send 段');
  assert.strictEqual(d.replyAi.send.enabled, true);
  assert.strictEqual(d.replyAi.send.aiTag, true, '默认保留钉钉 AI 角标');
  assert.strictEqual(send.DEF.maxChars, suggest.DEF.maxTextChars, '能生成出来的就该能发出去');
  assert.strictEqual(d.replyAi.send.maxChars, suggest.DEF.maxTextChars);
  assert.strictEqual(send.DEF.aiTag, true);
});

test('桥装配：/reply/send + /reply/sends 路由齐备、不套 locked()，候选应答带发送能力位与钉钉深链', function () {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'bridge.js'), 'utf8');
  for (const r of ["case 'POST /reply/send'", "case 'GET /reply/sends'"]) {
    assert.ok(src.indexOf(r) >= 0, '缺路由 ' + r);
  }
  const seg = src.slice(src.indexOf("case 'POST /reply/send'"), src.indexOf("case 'GET /reply/sends'"));
  assert.strictEqual(seg.indexOf('locked('), -1, '/reply/send 不得套 locked()：重复提交由 send.js 单飞管');
  assert.match(src, /send: replySend\.state\(/, '候选应答应带发送通道能力位（未配置即隐藏）');
  assert.match(src, /replySend\.send\(ROOT_DIR, id/, '发送必须走 reply/send.js，不得在桥里直接拼 dws 命令');
  assert.match(src, /bus\.emit\('reply-sent'/, '应有 reply-sent 事件');
  const segEmit = src.slice(src.indexOf("bus.emit('reply-sent'"), src.indexOf("bus.emit('reply-sent'") + 200);
  assert.strictEqual(/text/.test(segEmit), false, 'SSE 只推 id 与字数，不得推正文');
  assert.match(src, /function dtLinkMap\(\)/, '深链只在应答里附加，不写进候选清单文件');
  assert.match(src, /Object\.assign\(\{\}, it, \{ link: links\[it\.convId\] \}\)/, '深链附加不得改动落盘的 doc.items');
});

test('页面：钉钉才出发送按钮、发送前必确认；微信只有复制与 weixin:// 唤起；深链经正则校验才进 href', function () {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'pages', 'msgcenter.js'), 'utf8');
  assert.ok(src.indexOf("it.channel === 'dingtalk' && rpCanSend()") >= 0, '发送按钮必须同时受渠道与能力位约束（未配置即隐藏）');
  assert.ok(src.indexOf('data-a="send"') >= 0, '应有发送入口');
  assert.ok(src.indexOf("href=\"weixin://\"") >= 0, '微信侧只给唤起客户端，不给发送');
  assert.strictEqual(src.indexOf("channel === 'wechat' && rpCanSend()"), -1, '微信侧不得出现发送按钮');
  const sendFn = src.slice(src.indexOf('function doSend('), src.indexOf('function onRpClick('));
  const confirmAt = Math.max(sendFn.indexOf('OWGlass.confirm'), sendFn.indexOf('window.confirm'));
  assert.ok(confirmAt >= 0, '发送前必须人工确认');
  assert.ok(confirmAt < sendFn.indexOf("'/reply/send'"), '确认必须在请求之前');
  assert.ok(sendFn.indexOf('c.text') >= 0, '发出去的必须是页面上那段文本');
  assert.ok(sendFn.indexOf('already_sent') >= 0, '被服务端挡下时要能强制重发');
  /* 深链只认 dingtalkConvUrl 那个形态，未经校验的串绝不进 href；消息明细渲染已下沉到原子组件，
   * 页面侧保留两处校验（待回复会话名 / 「打开」点击），注册表正则由原子模型统一提供 */
  assert.ok(/function dtConvUrl\(link\)/.test(src), '应有深链校验函数');
  assert.ok(src.indexOf('dtConvUrl(it.link)') >= 0, '待回复会话名要过校验');
  assert.ok(src.indexOf('dtConvUrl(href)') >= 0, '消息明细「打开」点击要按实际 href 过校验');
  const atomModelSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'models', 'atoms-model.js'), 'utf8');
  const atomUiSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'components', 'atoms.js'), 'utf8');
  assert.ok(atomModelSrc.indexOf('/^dingtalk:\\/\\/dingtalkclient\\/page\\/(?:conversation|singleconversation)\\?[a-z]+=[0-9:]+$/') >= 0,
    '深链正则应与 dingtalk.js 同口径');
  assert.ok(atomUiSrc.indexOf('M.dingTalkConvUrl') >= 0 || atomUiSrc.indexOf('dingTalkConvUrl') >= 0,
    '消息明细渲染必须走原子层的深链校验');
  /* 旧口径「不自动发送」已废，页面注释不得再自相矛盾 */
  assert.strictEqual(src.indexOf('不自动发送'), -1, '页面里不应再留「不自动发送」的旧口径');
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'pages', 'msgcenter.html'), 'utf8');
  assert.ok(html.indexOf('不自动发送') < 0, '页内说明的旧口径要改掉');
  assert.ok(html.indexOf('AI」角标') >= 0 || html.indexOf('「AI」角标') >= 0, '页内说明应交代消息带 AI 角标');
  assert.ok(html.indexOf('/reply/sends') >= 0, '页内说明应交代发送审计的读取面');
});

/* ================= 排序：同紧急度钉钉排前（2026-10-19 用户拍板的「默认打开位置」） ================= */
test('排序：同紧急度钉钉排前，同渠道内再按时间倒序', function () {
  const root = mkRoot({
    todos: [
      { groupId: 'g_wx@chatroom', groupName: '微信高优', custKeys: [], urgency: 'high', daysSince: 2, at: Math.round((NOW - 2 * DAY) / 1000), from: 'wxid_a', fromName: '张三' }
    ],
    singles: null, mentions: null,
    conversations: [
      { id: 'cid_early', name: '钉钉更早', single: false, atMeCount: 1, lastSender: '孙八', lastMsgAtMs: NOW - 5 * HOUR, unrepliedCount: 1, custKeys: [] },
      { id: 'cid_late', name: '钉钉更近', single: false, atMeCount: 1, lastSender: '周九', lastMsgAtMs: NOW - 3 * HOUR, unrepliedCount: 1, custKeys: [] }
    ]
  });
  const d = collectRoot(root);
  assert.deepStrictEqual(d.items.map(x => x.convId), ['cid_late', 'cid_early', 'g_wx@chatroom'],
    '同为 high：钉钉整体排在微信前，钉钉内部按时间倒序');
  assert.strictEqual(d.items[0].channel, 'dingtalk');
  assert.strictEqual(d.items[2].channel, 'wechat');
});

/* ================= 上下文增强（enrich.js，2026-10-19） =================
 * 四源：画像快照（JS 单行赋值）/ 组织架构（cust_org.json）/ 本体找人 / kb 联邦检索。
 * 红线断言：kb 查询词只由会话名/客户键/机会名拼出，**绝不含聊天正文**（哨兵串永不出现）。 */
function mkEnrichRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-enrich-'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'cust_profiles.js'),
    'window.__CUST_PROFILES__ = ' + JSON.stringify({
      C1: { gc: 'KA', lmGaap: 1234567, biz: '制造', area: '山东/济南', value: { layerLabel: '战略客户', finRound: 'B轮' }, hr: { compStaff: 5200, keyRecruit: ['云架构师'] } }
    }) + ';\n');
  fs.writeFileSync(path.join(root, 'data', 'cust_org.json'), JSON.stringify({
    version: 1, updatedAt: '2026-10-19T00:00:00.000Z',
    customers: { C1: { name: 'C1客户', items: [
      { dept: '信息部', name: '张三', title: '部长', contact: '' },
      { dept: '采购部', name: '李四', title: '', contact: '钉钉：李四' }
    ] } }
  }));
  fs.writeFileSync(path.join(root, 'data', 'ontology_effective.json'), JSON.stringify({
    objects: {
      c1: { id: 'c1', type: 'customer', name: 'C1客户', profileKey: 'C1' },
      p1: { id: 'p1', type: 'person', name: '王经理', job: '信息部CTO' },
      p2: { id: 'p2', type: 'person', name: '李工' },
      pme: { id: 'pme', type: 'person', name: '我本人', role: 'me' },
      g1: { id: 'g1', type: 'group', name: 'C1客户群' },
      o1: { id: 'o1', type: 'opportunity', name: 'MaaS 平台扩容' }
    },
    links: [
      { type: 'bindsCustomer', from: 'g1', to: 'c1', custKey: 'C1' },
      { type: 'manages', from: 'p1', to: 'c1' },
      { type: 'memberOf', from: 'p2', to: 'g1' },
      { type: 'memberOf', from: 'pme', to: 'g1' },
      { type: 'hasOpportunity', from: 'c1', to: 'o1' }
    ]
  }));
  return root;
}

test('enrich：画像/组织架构/本体找人纯本机拼段；kb 未启用时如实标 skipped 且一次检索都不发起', async function () {
  const root = mkEnrichRoot();
  const kbCalls = [];
  const r = await enrich.enrich(root, { custKeys: ['C1'], convName: '【客】C1 客户群' }, {
    kbSearch: async function (q, only, k) { kbCalls.push([q, only, k]); return { hits: [] }; }
  });
  assert.ok(r.flags.profile && r.flags.org && r.flags.who && r.flags.opp, '四源命中位：' + JSON.stringify(r.flags));
  assert.strictEqual(r.flags.kb, false);
  assert.strictEqual(r.flags.kbSkipped, true, 'kb 未启用必须显式跳过，而不是静默当零命中');
  assert.strictEqual(kbCalls.length, 0, '未启用时不得发起任何检索');
  assert.ok(r.text.indexOf('客户分层 KA') >= 0, '画像字段要拼进段：' + r.text);
  assert.ok(r.text.indexOf('信息部·张三·部长') >= 0, '组织架构行要拼进段');
  assert.ok(r.text.indexOf('王经理（信息部CTO）') >= 0, '本体找人应带证据（职位/via）');
  assert.strictEqual(r.text.indexOf('我本人'), -1, 'role=me 的不入求助名单');
  assert.strictEqual(r.text.indexOf('[产品知识库片段'), -1);
  assert.ok(r.query.indexOf('MaaS 平台扩容') >= 0, '查询词要带本体机会名：' + r.query);
  assert.strictEqual(r.query.indexOf('SENTINEL'), -1);
});

test('enrich：kb 开启后只查勾选的源、片段截到 maxKbHits、总预算截断', async function () {
  const root = mkEnrichRoot();
  const got = [];
  const r = await enrich.enrich(root, { custKeys: ['C1'], convName: '钉钉客户群' }, {
    cfg: { kb: { enabled: true, sources: ['src-a', 'src-b'] }, maxKbHits: 2, maxChars: 120 },
    kbSearch: async function (q, only) {
      got.push({ q: q, only: only });
      return { hits: [
        { title: 'T1', snippet: 's1', sourceName: 'S1' },
        { title: 'T2', snippet: 's2', sourceName: 'S2' },
        { title: 'T3', snippet: 's3', sourceName: 'S3' }
      ] };
    }
  });
  assert.strictEqual(got.length, 1);
  assert.deepStrictEqual(got[0].only, ['src-a', 'src-b'], '只查勾选的源');
  assert.ok(got[0].q.indexOf('钉钉客户群') === 0, '查询词以会话名开头：' + got[0].q);
  assert.strictEqual(r.kbHits.length, 2, '命中片段应截到 maxKbHits');
  assert.ok(r.flags.kb);
  assert.strictEqual(r.text.indexOf('T3'), -1, '超出上限的片段不进段');
  assert.ok(r.text.length <= 120, '总字符预算要截断，实际 ' + r.text.length);
});

test('queryOf：剥「【客】」前缀与分隔符，机会名拼接，总长截断', function () {
  assert.strictEqual(enrich.queryOf({ convName: '【客】A＆B 群' }, ['O1']), 'A B 群 O1');
  assert.strictEqual(enrich.queryOf({ convName: '' }, []).length, 0, '无会话名且无机会名时查询词为空');
  assert.ok(enrich.queryOf({ convName: 'x'.repeat(300) }, ['y'.repeat(100)]).length <= 160, '查询词总长 160 截断');
});

test('enrich 兜底：custKeys 为空时按会话 id 精确命中本体群绑定 / 会话名分词唯一命中客户名', async function () {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-enrich-fb-'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'ontology_effective.json'), JSON.stringify({
    objects: {
      'group:dt:cidABC==': { id: 'group:dt:cidABC==', type: 'group', name: '已绑定的群' },
      cBound: { id: 'cBound', type: 'customer', name: '_bound客户' },
      oBound: { id: 'oBound', type: 'opportunity', name: '绑定客户的机会' },
      cHt: { id: 'cHt', type: 'customer', name: '示例软件股份有限公司' },
      cHt2: { id: 'cHt2', type: 'customer', name: '示例创智软件有限公司' },
      pm: { id: 'pm', type: 'person', name: '赵总监', job: '交付负责人' },
      oHt: { id: 'oHt', type: 'opportunity', name: 'AICoding 一方项目' }
    },
    links: [
      { type: 'bindsCustomer', from: 'group:dt:cidABC==', to: 'cBound' },
      { type: 'hasOpportunity', from: 'cBound', to: 'oBound' },
      { type: 'manages', from: 'pm', to: 'cHt' },
      { type: 'hasOpportunity', from: 'cHt', to: 'oHt' }
    ]
  }));
  /* ① 会话 id 精确命中已绑定群：无 custKeys 也能顺 bindsCustomer 找到客户（以机会名带出为证） */
  const r1 = await enrich.enrich(root, { custKeys: [], convId: 'cidABC==', convName: '【客】_bound客户 项目群' }, {});
  assert.ok(r1.flags.opp, '群 id 精确命中绑定边，客户应被找到（机会名带出）：' + JSON.stringify(r1.flags));
  assert.ok(r1.query.indexOf('绑定客户的机会') >= 0, '查询词带该客户机会名：' + r1.query);
  /* ② 会话名分词唯一命中：示例客户辛软件 ⊂ 示例软件股份有限公司，且不误中「示例客户辛创智」 */
  const r2 = await enrich.enrich(root, { custKeys: [], convId: 'cidNONE==', convName: '【客】示例客户辛软件&阿里云-AutoWonder' }, {});
  assert.ok(r2.flags.who, '唯一命中要找到人');
  assert.ok(r2.who.some(w => w.name === '赵总监'), 'manages 人进名单：' + JSON.stringify(r2.who));
  assert.ok(r2.flags.opp, '机会名应随命中客户带出');
  assert.ok(r2.query.indexOf('AICoding 一方项目') >= 0, '查询词带机会名：' + r2.query);
  /* ③ 两个客户都含同一 token 时宁可放弃，不猜 */
  fs.writeFileSync(path.join(root, 'data', 'ontology_effective.json'), JSON.stringify({
    objects: {
      cA: { id: 'cA', type: 'customer', name: '甲示例客户辛软件股份有限公司' },
      cB: { id: 'cB', type: 'customer', name: '乙示例客户辛软件科技有限公司' },
      pA: { id: 'pA', type: 'person', name: '甲负责人' }
    },
    links: [{ type: 'manages', from: 'pA', to: 'cA' }]
  }));
  const r3 = await enrich.enrich(root, { custKeys: [], convId: '', convName: '【客】示例客户辛软件&阿里云-AutoWonder' }, {});
  assert.strictEqual(r3.flags.who, false, '多客户命中同一 token 必须放弃：' + JSON.stringify(r3.who));
  assert.strictEqual(r3.who.length, 0);
  /* ④ <4 字的噪声 token（阿里云）不参与匹配 */
  const r4 = await enrich.enrich(root, { custKeys: [], convId: '', convName: '【客】阿里云&某项目群' }, {});
  assert.strictEqual(r4.flags.who, false);
});

test('suggest：增强段进 prompt、kb 查询词绝无聊天正文、模型 atNames 对照本体名单后回传 atList', async function () {
  const root = mkRoot();
  /* 把 enrich 的三个本机源铺进同一 root：C1 是 g_recent 群的 custKey */
  fs.writeFileSync(path.join(root, 'data', 'cust_profiles.js'),
    'window.__CUST_PROFILES__ = ' + JSON.stringify({ C1: { gc: 'KA' } }) + ';\n');
  fs.writeFileSync(path.join(root, 'data', 'ontology_effective.json'), JSON.stringify({
    objects: {
      c1: { id: 'c1', type: 'customer', name: 'C1客户', profileKey: 'C1' },
      p1: { id: 'p1', type: 'person', name: '王经理', job: '信息部CTO' },
      g1: { id: 'g1', type: 'group', name: 'C1客户群' }
    },
    links: [
      { type: 'bindsCustomer', from: 'g1', to: 'c1', custKey: 'C1' },
      { type: 'manages', from: 'p1', to: 'c1' }
    ]
  }));
  const kbQs = [];
  const d = collectRoot(root);
  /* 新排序下 items[0] 不再必然是挂 C1 的群候选，显式挑 g_recent 考察增强四源 */
  const target = d.items.filter(x => x.convId === 'g_recent@chatroom')[0];
  const ai = fakeAi({ text: JSON.stringify({ needReply: true, text: SENT_AI, tone: '正式', reason: 'r', gaps: [], atNames: ['王经理', '路人甲'] }) });
  /* senderIds 模拟钉钉现取的发言人映射：王经理在群里发过言（可真 @），路人甲没对上名单直接丢 */
  const r = await suggest.suggest(root, target.id, {
    ai: ai, context: fakeContext(undefined, { 王经理: 'odt_wang' }), now: () => NOW,
    ctxCfg: { kb: { enabled: true, sources: ['s1'] }, maxKbHits: 3, maxChars: 1600 },
    kbSearch: async function (q) { kbQs.push(q); return { hits: [{ title: 'PAI 文档', snippet: 'x', sourceName: 'doc' }] }; }
  });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepStrictEqual(r.atList, [{ name: '王经理', via: 'manages', dtId: 'odt_wang' }],
    '名单外的「路人甲」必须丢；对上的要带发言人 openDingTalkId');
  assert.ok(r.ctx.profile === true && r.ctx.org === false && r.ctx.kb === 1 && r.ctx.who >= 1, '上下文注入摘要：' + JSON.stringify(r.ctx));
  assert.strictEqual(kbQs.length, 1);
  assert.strictEqual(kbQs[0].indexOf('SENTINEL'), -1, '★kb 查询词绝不含聊天正文★');
  const p = ai.calls[0].prompt;
  assert.ok(p.indexOf('[客户画像·本机快照]') >= 0, '增强段应拼进 prompt');
  assert.ok(p.indexOf('[产品知识库片段·外部文档，只可引用不可尽信]') >= 0);
  assert.ok(p.indexOf('[可求助人员·来自本体知识图谱]') >= 0);
  assert.ok(p.indexOf('PAI 文档') >= 0);
  /* kb 片段只在 prompt 与应答摘要里，不落盘 */
  const saved = JSON.stringify(reply.load(root));
  assert.strictEqual(saved.indexOf('PAI 文档'), -1, 'kb 片段不得写进候选清单');
});

/* ================= 发送 @（2026-10-19）：--at-open-dingtalk-ids + 正文 <@id> 占位符 ================= */
test('发送 @：只认带合法 openDingTalkId 的条目（去重、≤2），正文补占位符且命令面两参同给', async function () {
  const root = mkRoot();
  const it = dtItem(root);
  const args = [];
  const ST = fakeSendStore();
  const r = await send.send(root, it.id, {
    text: SENT_AI, run: okRun(args), store: ST,
    at: [
      { name: '王经理', dtId: 'odt_wang' },
      { name: '李工' },                       /* 无 dtId：没有寻址能力，丢弃 */
      { name: '坏id', dtId: 'has space' },    /* id 形态不合法：从严丢弃 */
      { name: '王经理', dtId: 'odt_wang' },   /* 重复：去重 */
      { name: '乙', dtId: 'odt_yi' },
      { name: '丙', dtId: 'odt_bing' }        /* 第三个：超出上限被裁 */
    ]
  });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual(r.ats, [{ name: '王经理', dtId: 'odt_wang' }, { name: '乙', dtId: 'odt_yi' }], '最多 @ 两人');
  const text = flag(args[0], '--text');
  assert.ok(text.indexOf(SENT_AI) === 0, '人话正文在前：' + JSON.stringify(text));
  assert.ok(text.endsWith('\n<@odt_wang><@odt_yi>'), '占位符必须追加在正文末尾');
  assert.strictEqual(flag(args[0], '--at-open-dingtalk-ids'), 'odt_wang,odt_yi', '占位符与 id 列表必须同时给');
  assert.strictEqual(ST.rows[0].text, text, '审计存的是含占位符的完整正文（回答「当时发了什么」）');
  assert.strictEqual(r.chars, SENT_AI.length, '占位符不算正文字数');

  /* 全部无效 → 命令面退回纯文本形态，一个 @ 参数都不出现 */
  const args2 = [];
  const r2 = await send.send(root, it.id, { text: SENT_AI + '2', force: true, run: okRun(args2), store: fakeSendStore(), at: [{ name: '李工' }] });
  assert.strictEqual(r2.ok, true);
  assert.deepStrictEqual(r2.ats, []);
  assert.strictEqual(args2[0].indexOf('--at-open-dingtalk-ids'), -1);
  assert.strictEqual(flag(args2[0], '--text'), SENT_AI + '2', '无 @ 时正文不得被改写');
});

/* ================= 客户组织架构（custorg.js，2026-10-19） ================= */
test('组织架构导入：JSON 三形态可解析，空行丢弃、解析不出有效行要报错', function () {
  const f1 = custorg.parseImport(JSON.stringify({ customers: { 中国示例客户甲: { name: '示例示例客户甲集团', items: [{ dept: '信息部', name: '张三', title: '部长' }, { dept: '', name: '', title: '' }] } } }));
  assert.ok(f1.ok, f1.note);
  assert.strictEqual(f1.convs, 1);
  assert.strictEqual(f1.n, 1, '全空行不入账');
  assert.strictEqual(f1.customers['中国示例客户甲'].name, '示例示例客户甲集团', '客户显示名随 JSON 带入');

  const f2 = custorg.parseImport(JSON.stringify({ 中国示例客户甲: [{ dept: '信息部', name: '张三' }], 浪潮: [{ dept: '采购部', name: '李四' }] }));
  assert.ok(f2.ok && f2.convs === 2, '裸 key:[items] 形态');

  const f3 = custorg.parseImport(JSON.stringify([{ customer: '中国示例客户甲', dept: '云事业部', name: '王五', title: '总经理', contact: '钉钉：王五' }]));
  assert.ok(f3.ok && f3.n === 1, '行数组形态');
  assert.strictEqual(f3.customers['中国示例客户甲'].items[0].contact, '钉钉：王五');

  assert.strictEqual(custorg.parseImport('   ').ok, false, '空导入要报错');
  assert.strictEqual(custorg.parseImport('{bad json').ok, false);
  assert.strictEqual(custorg.parseImport('[]').ok, false, '解析不出有效行要报错');
  assert.strictEqual(custorg.parseImport('{"customers":{}}').ok, false);
});

test('组织架构导入：CSV 表头须含「客户」列，TSV 与引号包裹可用', function () {
  const csv = custorg.parseImport('客户,部门,姓名,职位,联系方式\n中国示例客户甲,信息部,"张三, 博士",部长,\n浪潮,采购部,李四,,钉钉：李四\n');
  assert.ok(csv.ok, csv.note);
  assert.strictEqual(csv.n, 2);
  assert.strictEqual(csv.customers['中国示例客户甲'].items[0].name, '张三, 博士', '引号包裹的逗号不拆列');
  const tsv = custorg.parseImport('客户\t部门\t姓名\t职位\n中国示例客户甲\t信息部\t张三\t部长');
  assert.ok(tsv.ok && tsv.n === 1, 'TSV 应可用');
  const noCust = custorg.parseImport('部门,姓名\n信息部,张三');
  assert.strictEqual(noCust.ok, false);
  assert.ok(/客户/.test(noCust.note), '报错要说缺哪列：' + noCust.note);
});

test('组织架构落盘：按客户键合并（出现的整体替换、其余保留）、0600、view 只带前 8 行、clear 可按键', function () {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-co-'));
  custorg.save(root, custorg.parseImport('客户,部门,姓名\n中国示例客户甲,信息部,张三\n中国示例客户甲,采购部,李四\n浪潮,云事业部,王五'));
  custorg.save(root, custorg.parseImport('客户,部门,姓名\n中国示例客户甲,战略部,赵六'));
  const doc = custorg.load(root);
  assert.deepStrictEqual(Object.keys(doc.customers).sort(), ['中国示例客户甲', '浪潮'], '未出现的客户保留（增量导入不误伤）');
  assert.deepStrictEqual(doc.customers['中国示例客户甲'].items.map(i => i.dept), ['战略部'], '本次导入里出现的客户整体替换');
  assert.strictEqual(fs.statSync(custorg.file(root)).mode & 0o077, 0, '台账必须 0600');
  const v = custorg.view(root);
  assert.strictEqual(v.ok, true);
  assert.strictEqual(v.total, 2);
  const zq = v.customers.filter(c => c.key === '中国示例客户甲')[0];
  assert.strictEqual(zq.rows, 1);
  custorg.clear(root, ['浪潮']);
  assert.deepStrictEqual(Object.keys(custorg.load(root).customers), ['中国示例客户甲'], '按键清空只删指定的');
  custorg.clear(root, null);
  assert.deepStrictEqual(custorg.load(root).customers, {}, '全清');
});

/* ================= config：replyAi.context 段 ================= */
test('config：replyAi.context 默认关、sanitize 白名单（源 id 形态从严、数值夹紧）', function () {
  const config = require('../../scripts/lib/config');
  const d = config.defaults();
  assert.deepStrictEqual(d.replyAi.context, { kb: { enabled: false, sources: [] }, maxKbHits: 3, maxChars: 1600 });
  const out = config.sanitize({ replyAi: { context: {
    kb: { enabled: true, sources: ['ok-1', 'bad source', '', 'x'.repeat(50), 'ok-2'] },
    maxKbHits: 99, maxChars: '800'
  } } });
  assert.strictEqual(out.replyAi.context.kb.enabled, true);
  assert.deepStrictEqual(out.replyAi.context.kb.sources, ['ok-1', 'ok-2'], '非法形态的源 id 一律丢');
  assert.strictEqual(out.replyAi.context.maxKbHits, 8, '数值要夹紧');
  assert.strictEqual(out.replyAi.context.maxChars, 800);
  assert.strictEqual(config.sanitize({ replyAi: { context: 'x' } }).replyAi, undefined, '乱来的 patch 整段丢弃不炸');
});

/* ================= 装配：桥路由 + 回复工作流页上下文配置 + 消息中心历史页签 ================= */
test('装配：/custorg 三路由、组织模板入库、context 配置贯通 suggest、回复工作流页接线', function () {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'bridge.js'), 'utf8');
  for (const r of ["case 'GET /custorg'", "case 'POST /custorg/import'", "case 'POST /custorg/clear'"]) {
    assert.ok(src.indexOf(r) >= 0, '缺路由 ' + r);
  }
  assert.ok(fs.existsSync(path.join(__dirname, '..', '..', 'data', 'cust_org.json.example')), '入库模板应在');
  assert.match(src, /ctxCfg: ra\.context/, '建议生成要把 replyAi.context 配置传进 suggest');
  /* 上下文与判定配置已从系统设置迁到回复工作流页 */
  const rw = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'pages', 'reply-workflow.js'), 'utf8');
  assert.ok(rw.indexOf('AI 上下文与判定') >= 0, '页内应有上下文与判定分区');
  assert.ok(rw.indexOf("'/custorg/import'") >= 0 && rw.indexOf("'/custorg/clear'") >= 0, '导入/清除要接线');
  assert.ok(rw.indexOf('[data-rkbs]') >= 0, 'KB 源勾选要在');
  assert.ok(rw.indexOf("S.bridge.get('/kb/config')") >= 0, 'KB 源清单来自知识库配置');
  assert.ok(rw.indexOf("S.bridge.get('/custorg')") >= 0, '组织台账要在加载时拉取');
  assert.ok(rw.indexOf('data-rkd="workspaceId"') >= 0, '业务空间 ID 输入在');
  const rwh = fs.readFileSync(path.join(__dirname, '..', '..', 'pages', 'reply-workflow.html'), 'utf8');
  assert.ok(rwh.indexOf('id="rwCtxBody"') >= 0, '页面应有上下文容器');
  const settings = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'pages', 'settings.js'), 'utf8');
  assert.ok(settings.indexOf("{ id: 'reply', t: '待回复与上下文' }") < 0, '设置页不再有待回复分区');
  const msgHtml_ = fs.readFileSync(path.join(__dirname, '..', '..', 'pages', 'msgcenter.html'), 'utf8');
  assert.ok(msgHtml_.indexOf('data-tab="history"') >= 0 && msgHtml_.indexOf('data-panel="history"') >= 0, '应有草稿历史页签');
  for (const id of ['hsList', 'hsStats', 'hsRefresh']) assert.ok(msgHtml_.indexOf('id="' + id + '"') >= 0, '缺容器 #' + id);
  const mc = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'pages', 'msgcenter.js'), 'utf8');
  assert.ok(mc.indexOf("'/reply/history?limit=200'") >= 0, '历史页签应拉 /reply/history');
  assert.ok(mc.indexOf('data-a="hscopy"') >= 0, '历史条目应有复制动作');
  assert.ok(mc.indexOf('function rpCtxLine(') >= 0 && mc.indexOf('function rpAtLine(') >= 0, '建议区应渲染上下文摘要与 @ 勾选');
});
