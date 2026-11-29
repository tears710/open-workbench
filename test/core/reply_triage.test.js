'use strict';
/* 待回复 → 当日任务项（2026-10-20）：规则预筛 · 批量本机判桶 · 任务视图 · 状态位 · 隐私红线
 *
 * 与 reply.test.js 同款的三条不可退让断言，外加本层特有的三条：
 *   ① 会话正文不落盘、不进日志、不进 SSE；判定**结论**（桶/标题/理由/建议接手人）只落 OW_HOME sqlite，不进 data/
 *   ② 本机引擎缺失即整轮硬失败，绝不回落 DashScope；驾驶舱随之整块隐藏（未配置即隐藏）
 *   ③ 规则层只砍**确定**的（内部群 / 同事单聊 / 机器人播报 / 已判寒暄）——客户群与客户单聊永不被规则丢弃
 *   ④ owner 只能从本体派生的「可指派」名单里原样照抄，模型给名单外的名字一律丢弃（防编造派活）
 *   ⑤ 按会话指纹缓存：对话没推进就不重判（稳态下大多数轮次 0 次模型调用）
 */
const test = require('node:test');
const { beforeEach } = test;
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const triage = require('../../scripts/lib/reply/triage');
const live = require('../../scripts/lib/live/triage');
const reply = require('../../scripts/lib/reply');
const store = require('../../scripts/lib/reply/store');
const context = require('../../scripts/lib/reply/context');
const config = require('../../scripts/lib/config');

/* 人设/记忆上下文层恒关：它读本机真人素材，测试里不该被拖进来（红线由源码断言锁 localOnly） */
process.env.OW_CONTEXT = process.env.OW_CONTEXT || 'off';

beforeEach(function () {
  store.close();
  process.env.OW_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-home-'));
  delete process.env.OW_TRIAGE;
  delete process.env.OW_REPLY_AI;
});

const MIN = 60000, HOUR = 3600000, DAY = 86400000;
const NOW = new Date(2026, 9, 18, 14, 0, 0).getTime();

/* 哨兵：出现在任何落盘文件 / 日志 / SSE 里就是正文泄露 */
const SENT_WX = 'SENTINEL-WX-客户说要扩到四十台并且问折扣';
const SENT_DT = 'SENTINEL-DT-钉钉会话摘要内容';
/* 模型结论（标题 / 理由 / 接手人）是**允许**落本机库的，所以刻意不含 SENTINEL：
 * 「库里有结论、没有正文」这条断言才分得清两者 */
const TITLE_AI = '催办示例信息 QoderCN 授权报错';
const REASON_AI = '客户上午追问授权报错，我方只有占位回应';
const OWNER_AI = '钱七';

function mkRoot(o) {
  const opt = o || {};
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-triage-'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  const wxDoc = {
    me: { wxid: 'wxid_me', name: '示例用户', nickname: '示例用户' },
    todos: opt.empty ? [] : [
      /* 客户群 @我：规则层绝不能砍，必须送模型 */
      { groupId: 'g_cust@chatroom', groupName: '【客】示例信息-QoderCN', custKeys: ['C1'], urgency: 'high', daysSince: 1, at: Math.round((NOW - 1 * DAY) / 1000), from: 'wxid_a', fromName: '张三', text: SENT_WX },
      /* 内部群：规则层直接判 internal，一次线程都不取 */
      { groupId: 'g_int@chatroom', groupName: '【内】SA 周会', custKeys: [], urgency: 'mid', daysSince: 1, at: Math.round((NOW - 1 * DAY) / 1000), from: 'wxid_b', fromName: '李四', text: SENT_WX }
    ],
    singles: opt.empty ? [] : [
      { id: 'wxid_bot', name: '工作汇报助手', lastMsgAt: Math.round((NOW - 2 * HOUR) / 1000), unread: 1, lastSummary: '', unreplied: true },
      { id: 'wxid_mate', name: '阿里云-王五-BTE-', lastMsgAt: Math.round((NOW - 3 * HOUR) / 1000), unread: 1, lastSummary: '', unreplied: true },
      /* 客户单聊：没绑客户键、名字也不像同事 → 规则不敢判，交模型 */
      { id: 'wxid_cust', name: '赵六', lastMsgAt: Math.round((NOW - 5 * HOUR) / 1000), unread: 2, lastSummary: SENT_WX, unreplied: true }
    ],
    mentions: []
  };
  const dtDoc = {
    me: { names: ['示例用户'], idsLearned: 1 },
    /* 字段名照 tools/fetch/dingtalk_today.js 的 view() 口径（id / name / atMeCount），
     * btePersons 是该客户的 BTE——发言人归属的权威来源之一 */
    conversations: opt.empty ? [] : [
      { id: 'cid_dt1', name: '钉钉客户群', single: false, atMeCount: 1, lastSender: '孙八', lastMsgAtMs: NOW - 3 * HOUR, unrepliedCount: 2, unrepliedSinceMs: NOW - 3 * HOUR, custKeys: ['C2'], btePersons: ['钱七'], link: 'dingtalk://dingtalkclient/page/conversation?cid=111:222', summary: SENT_DT }
    ]
  };
  /* 本体：发言人归属（我方 / 客户方）与「可指派」名单都从这里派生 */
  const graph = {
    objects: {
      p1: { type: 'person', name: '钱七', role: 'be', job: 'BTE' },
      p2: { type: 'person', name: '张三', role: 'contact', job: '技术负责人' },
      p3: { type: 'person', name: '孙八', role: 'collaborator', job: 'TAM' }
    },
    links: []
  };
  fs.writeFileSync(path.join(root, 'data', 'wechat.json'), JSON.stringify(wxDoc));
  fs.writeFileSync(path.join(root, 'data', 'dingtalk-today.json'), JSON.stringify(dtDoc));
  fs.writeFileSync(path.join(root, 'data', 'ontology_effective.json'), JSON.stringify(graph));
  fs.writeFileSync(path.join(root, 'data', 'cust_org.json'), JSON.stringify({
    customers: { C1: { items: [{ name: '张三' }, { name: '客户侧周工' }] } }
  }));
  if (opt.quietHours) {
    fs.mkdirSync(path.join(root, 'tools'), { recursive: true });
    fs.writeFileSync(path.join(root, 'tools', 'notifier.json'), JSON.stringify({ quietHours: opt.quietHours }));
  }
  return root;
}
function collectRoot(root, cfg) { const d = reply.collect({ root: root, now: NOW, cfg: cfg }); reply.save(root, d); return d; }
function enginesOf(ai) { return ai ? ai.engines : (() => ({ qodercli: '/usr/local/bin/qodercli', dashscope: false, any: true })); }

/* 隐私断言手法同 reply.test.js：给整个 root 拍内容指纹，跑完只看「新增/变更」的文件。
 * 输入夹具本身含哨兵串（那是模拟的微信/钉钉快照），所以不能全量扫——要比的是 diff。 */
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
function assertNoLeak(root, before, allowed, label) {
  const changed = changedSince(root, before).map(fp => path.relative(root, fp)).sort();
  assert.deepStrictEqual(changed, (allowed || []).slice().sort(),
    (label || '') + '落盘范围超出预期（多写/少写都算回归）');
  const hits = [];
  for (const rel of changed) {
    let s = '';
    try { s = fs.readFileSync(path.join(root, rel), 'utf8'); } catch (e) { continue; }
    for (const sent of [SENT_WX, SENT_DT, TITLE_AI, REASON_AI]) if (s.indexOf(sent) >= 0) hits.push(rel + ' ← ' + sent);
  }
  assert.deepStrictEqual(hits, [], (label || '') + '落盘文件里出现了正文/判定结论：' + hits.join('; '));
}

/* 假 AI：记录每次调用的 prompt 与 opts，用来锁 engine / localOnly；
 * 逐编号应答——编号从 prompt 里现取，顺带把「模型漏答某条」的情况测出来 */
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
      if (opt.text !== undefined) return { ok: true, engine: 'qodercli', ms: 900, text: opt.text };
      const ks = Array.from(prompt.matchAll(/^#(\d+) 会话：/gm), m => m[1]);
      const items = ks.map(function (k) {
        const n = calls.length;
        const bucket = (opt.bucketOf ? opt.bucketOf(k, n) : null) || opt.bucket || 'me';
        return {
          k: k, bucket: bucket, title: TITLE_AI, reason: REASON_AI,
          owner: bucket === 'nobody' ? (opt.owner === undefined ? OWNER_AI : opt.owner) : '',
          confidence: (opt.confOf ? opt.confOf(k, n) : null) || opt.confidence || 'high'
        };
      });
      return { ok: true, engine: 'qodercli', ms: 900, text: JSON.stringify({ items: items }) };
    }
  };
}
/* 假上下文：不碰真实解密库与 dws 子进程，正文用哨兵串 */
function fakeCtx(msgs) {
  const calls = [];
  return {
    calls: calls,
    threadOf: async function (item, extra, opts) {
      calls.push({ item: item, extra: extra, opts: opts });
      if (msgs === null) return { ok: false, messages: [], note: '本机没有该会话的库' };
      const m = (typeof msgs === 'function' ? msgs(item) : msgs) || [
        { t: NOW - 3 * HOUR, mine: false, name: '张三', text: SENT_WX },
        { t: NOW - 2 * HOUR, mine: false, name: '张三', text: '这个今天能给结论吗' },
        { t: NOW - 1 * HOUR, mine: true, name: '', text: '我看一下' }
      ];
      return { ok: true, channel: item.channel, messages: m, senderIds: {} };
    },
    render: context.render
  };
}
/* 假 enrich：可指派名单是 owner 白名单的唯一来源 */
function fakeEnrich(who) {
  const calls = [];
  return {
    calls: calls,
    whoAndProducts: function (root, custKeys, item) {
      calls.push({ custKeys: custKeys, convId: (item || {}).convId });
      return { who: who || [{ name: OWNER_AI, via: 'manages', detail: '该客户在本体的直接负责人' }], opportunities: [], hit: true };
    }
  };
}
function baseOpts(over) {
  return Object.assign({
    now: () => NOW, persona: false, ai: fakeAi(), context: fakeCtx(), enrich: fakeEnrich()
  }, over || {});
}

/* ================= 规则预筛 ================= */
test('规则层只砍确定的：内部群 / 同事单聊 / 机器人播报直接落库，客户会话一律交模型', async function () {
  const root = mkRoot();
  collectRoot(root);
  const ai = fakeAi(), ctx = fakeCtx(), en = fakeEnrich();
  const r = await triage.run(root, baseOpts({ ai: ai, context: ctx, enrich: en }));
  assert.ok(r.ok, JSON.stringify(r));
  assert.strictEqual(r.scanned, 6, '候选应全量扫到');
  assert.strictEqual(r.ruled, 3, '内部群 + 同事单聊 + 机器人播报');
  assert.strictEqual(r.judged, 3, '客户群 / 客户单聊 / 钉钉客户群都该送模型');
  assert.strictEqual(r.buckets.internal, 2);
  assert.strictEqual(r.buckets.none, 1);
  /* 规则砍掉的三条：一次线程都不取、一次名单都不查（零模型成本 = 零子进程成本） */
  const convs = ctx.calls.map(c => c.item.convId);
  assert.deepStrictEqual(convs.slice().sort(), ['cid_dt1', 'g_cust@chatroom', 'wxid_cust']);
  assert.deepStrictEqual(en.calls.map(c => c.convId).sort(), ['cid_dt1', 'g_cust@chatroom', 'wxid_cust']);
  /* 规则层结论也落库（confidence=high、engine=rule），任务视图才数得出「已判掉」的去向 */
  const rows = store.listTriage({ day: reply.dayKey(NOW), limit: 50 }).rows;
  assert.strictEqual(rows.length, 6);
  const byConv = {};
  for (const x of rows) byConv[x.convId] = x;
  assert.strictEqual(byConv['g_int@chatroom'].bucket, 'internal');
  assert.strictEqual(byConv['g_int@chatroom'].engine, 'rule');
  assert.strictEqual(byConv['g_int@chatroom'].ruleOnly, true);
  assert.match(byConv['g_int@chatroom'].title, /^内部沟通：/);
  assert.strictEqual(byConv['wxid_mate'].bucket, 'internal');
  assert.strictEqual(byConv['wxid_mate'].reason, '同事单聊');
  assert.strictEqual(byConv['wxid_bot'].bucket, 'none');
  assert.strictEqual(byConv['wxid_bot'].reason, '系统通知 / 机器人播报');
  assert.match(byConv['wxid_bot'].title, /^无需处理：/);
  assert.strictEqual(byConv['cid_dt1'].engine, 'qodercli');
  assert.strictEqual(byConv['cid_dt1'].ruleOnly, false);
});

test('规则层：带 custKeys 或【客】前缀的会话即便名字像内部群也不砍；寒暄判 none', function () {
  /* 纯函数口径：不读盘（graph/dt/wx/org 全部显式给定） */
  const s = triage.sideCtx('/nonexistent', { graph: null, dt: null, wx: null, org: {} });
  const sc = triage.sideFor({ convId: 'x' }, s);
  const cust = { convId: 'g1', convName: '【客】某某-内部对齐群', custKeys: ['C1'], single: false };
  assert.strictEqual(triage.ruleOf(cust, sc), null, '绑了客户键的群永不规则丢弃');
  assert.deepStrictEqual(triage.ruleOf({ convId: 'g2', convName: '某客户-内部对齐群', custKeys: ['C1'], single: false }, sc), null,
    '名字里带「内部」也不砍：绑了客户键就是客户群');
  assert.deepStrictEqual(triage.ruleOf({ convId: 'g3', convName: '【客】某客户', custKeys: [], single: false }, sc), null, '【客】前缀即客户群');
  /* 内部群 / 同事单聊：确定的才砍。
   * 已知取舍：没绑客户键、名字又含「周会 / 例会 / 复盘」的群按内部群砍掉——
   * 客户群只要进 tools/wechat_groups.json 绑上客户键（或加【客】前缀）即豁免。 */
  assert.strictEqual(triage.ruleOf({ convId: 'g4', convName: '【内】SA 周会', custKeys: [], single: false }, sc).bucket, 'internal');
  assert.strictEqual(triage.ruleOf({ convId: 'g5', convName: '华东架构师内训群', custKeys: [], single: false }, sc).bucket, 'internal');
  assert.strictEqual(triage.ruleOf({ convId: 'g7', convName: '某某项目复盘', custKeys: [], single: false }, sc).bucket, 'internal');
  assert.strictEqual(triage.ruleOf({ convId: 'w1', convName: '阿里云-王五-BTE-', custKeys: [], single: true }, sc).bucket, 'internal');
  assert.strictEqual(triage.ruleOf({ convId: 'w6', convName: '王五', custKeys: [], single: true }, sc), null, '认不出的单聊不硬归内部');
  /* 机器人名只在单聊时判 none：客户群里出现「通知」字样不该整群丢弃 */
  assert.strictEqual(triage.ruleOf({ convId: 'w2', convName: '工作汇报助手', custKeys: [], single: true }, sc).bucket, 'none');
  assert.strictEqual(triage.ruleOf({ convId: 'g6', convName: '系统通知播报', custKeys: [], single: false }, sc), null);
  /* 已判寒暄 / AI 判过无需跟进：none */
  assert.strictEqual(triage.ruleOf({ convId: 'w3', convName: '赵六', custKeys: [], single: true, follow: 'no' }, sc).bucket, 'none');
  assert.strictEqual(triage.ruleOf({ convId: 'w4', convName: '赵六', custKeys: [], single: true, state: { noFollow: true } }, sc).bucket, 'none');
  /* 拿不准一律交给模型 */
  assert.strictEqual(triage.ruleOf({ convId: 'w5', convName: '赵六', custKeys: [], single: true }, sc), null);
});

test('发言人归属：本体角色 / 会话 BTE / 组织架构 / 显示名形态四源，分不出来记 unknown 不硬归边', function () {
  const root = mkRoot();
  const s = triage.sideCtx(root);
  assert.ok(s.ours.has('钱七') && s.ours.has('孙八'), '本体 be / collaborator = 我方');
  assert.ok(s.cust.has('张三'), '本体 contact = 客户方');
  assert.deepStrictEqual(s.meNames, ['示例用户'], '我的显示名来自钉钉快照 me.names + 微信 me');
  assert.ok(s.convOurs['cid_dt1'].has('钱七'), '该会话的 BTE 应进会话级归属表');
  assert.ok(s.org.C1.has('客户侧周工'), '客户组织架构导入表里的人名应可读');

  const sc = triage.sideFor({ convId: 'cid_dt1', custKeys: ['C2'] }, s);
  assert.strictEqual(triage.sideOf('示例用户', sc), 'me');
  assert.strictEqual(triage.sideOf('钱七', sc), 'ours');
  assert.strictEqual(triage.sideOf('孙八', sc), 'ours');
  assert.strictEqual(triage.sideOf('阿里云-某人', sc), 'ours', '显示名形态：阿里云开头');
  assert.strictEqual(triage.sideOf('周某-SA-华东', sc), 'ours', '显示名形态：岗位标记');
  assert.strictEqual(triage.sideOf('张三', sc), 'customer');
  assert.strictEqual(triage.sideOf('路人甲', sc), 'unknown', '分不出来不猜');
  assert.strictEqual(triage.sideOf('', sc), 'unknown');
  assert.strictEqual(triage.sideOf(null, sc), 'unknown');
  /* 组织架构人名只在**该客户**的会话里算客户方：换个会话不串味 */
  assert.strictEqual(triage.sideOf('客户侧周工', sc), 'unknown');
  assert.strictEqual(triage.sideOf('客户侧周工', triage.sideFor({ convId: 'g_cust@chatroom', custKeys: ['C1'] }, s)), 'customer');
  /* BTE 只在该会话里权威：别的会话不认（除非本体也这么说） */
  const s2 = triage.sideCtx('/nonexistent', { graph: { objects: {} }, dt: null, wx: null, org: {} });
  assert.strictEqual(triage.sideOf('钱七', triage.sideFor({ convId: 'other' }, s2)), 'unknown');
});

test('线程线索：客户方最后一条之后我方有没有人接话；占位回应与身份未定如实写进素材', function () {
  const graph = {
    objects: {
      p1: { type: 'person', name: '张三', role: 'contact' },
      p2: { type: 'person', name: '钱七', role: 'be' }
    },
    links: []
  };
  const s = triage.sideCtx('/nonexistent', { graph: graph, dt: { me: { names: ['示例用户'] } }, wx: null, org: {} });
  const sc = triage.sideFor({ convId: 'x' }, s);
  const base = [
    { mine: false, name: '张三', text: 'a' },
    { mine: false, name: '钱七', text: 'b' },
    { mine: false, name: '张三', text: 'c' }
  ];
  const sg = triage.signalsOf(base, sc);
  assert.strictEqual(sg.total, 3);
  assert.strictEqual(sg.lastPeer, 2);
  assert.strictEqual(sg.lastSide, 'customer');
  assert.strictEqual(sg.lastName, '张三');
  assert.deepStrictEqual(sg.oursAfter, []);
  assert.strictEqual(sg.meAfter, false);
  assert.match(triage.signalLine(sg), /最后发言＝客户方\(张三\)/);
  assert.match(triage.signalLine(sg), /其后我方无人接话/);

  const sg2 = triage.signalsOf(base.concat([{ mine: false, name: '钱七', text: 'd' }]), sc);
  assert.deepStrictEqual(sg2.oursAfter, ['钱七']);
  assert.match(triage.signalLine(sg2), /其后我方有人接话：钱七\[我方\]/);
  /* 「我看一下」这类占位回应也算我方接话——是不是「实质回应」交给模型看正文判，规则不下结论 */
  const sg3 = triage.signalsOf(base.concat([{ mine: true, name: '', text: '我看一下' }]), sc);
  assert.strictEqual(sg3.meAfter, true);
  assert.match(triage.signalLine(sg3), /其后我已回应/);
  assert.strictEqual(sg3.lastSide, 'me');

  /* 认不出的人算「客户方一侧」：它既把 lastPeer 往后推，也如实标成身份未定交给模型看名字判 */
  const sg4 = triage.signalsOf(base.concat([{ mine: false, name: '路人', text: 'e' }]), sc);
  assert.strictEqual(sg4.lastSide, 'unknown');
  assert.strictEqual(sg4.lastPeer, 3);
  assert.match(triage.signalLine(sg4), /最后发言＝身份未定\(路人\)/, '认不出的人不硬归边');
  assert.match(triage.signalLine(sg4), /其后我方无人接话/);
  assert.strictEqual(triage.signalLine(sg4), '共 4 条；最后发言＝身份未定(路人)；其后我方无人接话',
    '身份未定的人不单列一行：线程正文本来就带发言人名字，交给模型看名字判');
  /* 身份未定的人说完话、我方接了话：接话的人要报出来 */
  const sg6 = triage.signalsOf(base.concat([{ mine: false, name: '路人', text: 'e' }, { mine: false, name: '钱七', text: 'f' }]), sc);
  assert.deepStrictEqual(sg6.oursAfter, ['钱七']);
  assert.strictEqual(sg6.lastSide, 'ours');

  const sg5 = triage.signalsOf([{ mine: true, name: '', text: 'f' }], sc);
  assert.strictEqual(sg5.lastPeer, -1);
  assert.match(triage.signalLine(sg5), /未见客户方发言/);
  assert.deepStrictEqual(triage.signalsOf([], sc).oursAfter, []);
});

/* ================= 输出整形（防模型编造派活） ================= */
test('输出整形：桶白名单、缺标题丢弃、owner 只认名单内且原样照抄', function () {
  const who = [{ name: '钱七', via: 'manages', detail: 'BTE' }, { name: '孙八', via: 'member', detail: '' }];
  assert.deepStrictEqual(
    triage.shapeItem({ bucket: 'nobody', title: '催办授权报错', reason: '客户在等', owner: '@钱七', confidence: 'high' }, who),
    { bucket: 'nobody', title: '催办授权报错', reason: '客户在等', owner: '钱七', ownerVia: 'manages', confidence: 'high' });
  /* 名单外的名字一律丢弃：模型不能凭空派活 */
  const bogus = triage.shapeItem({ bucket: 'nobody', title: 't', reason: 'r', owner: '不存在的人', confidence: 'high' }, who);
  assert.strictEqual(bogus.owner, '');
  assert.strictEqual(bogus.ownerVia, '');
  /* 名单为空时同样不给 owner */
  assert.strictEqual(triage.shapeItem({ bucket: 'nobody', title: 't', owner: '钱七' }, []).owner, '');
  /* 片段命中也要照抄名单里的全名，不用模型给的写法 */
  assert.strictEqual(triage.shapeItem({ bucket: 'nobody', title: 't', owner: '钱' }, who).owner, '钱七');
  /* 非 nobody 桶不带 owner */
  assert.strictEqual(triage.shapeItem({ bucket: 'me', title: 't', owner: '钱七' }, who).owner, '');
  assert.strictEqual(triage.shapeItem({ bucket: 'handled', title: 't', owner: '钱七' }, who).owner, '');
  /* internal 只由规则层产出，模型给了当解析失败 */
  assert.strictEqual(triage.shapeItem({ bucket: 'internal', title: 't' }, who), null);
  assert.strictEqual(triage.shapeItem({ bucket: '乱写', title: 't' }, who), null);
  assert.strictEqual(triage.shapeItem({ bucket: '', title: 't' }, who), null);
  assert.strictEqual(triage.shapeItem({ bucket: 'me', title: '' }, who), null);
  assert.strictEqual(triage.shapeItem({ bucket: 'me', title: '   ' }, who), null);
  assert.strictEqual(triage.shapeItem({ bucket: 'me' }, who), null);
  assert.strictEqual(triage.shapeItem(null, who), null);
  /* 置信度只认 high，其余（含大小写不对、中文）一律降级 low */
  assert.strictEqual(triage.shapeItem({ bucket: 'me', title: 't', confidence: 'HIGH' }, who).confidence, 'low');
  assert.strictEqual(triage.shapeItem({ bucket: 'me', title: 't', confidence: '很高' }, who).confidence, 'low');
  assert.strictEqual(triage.shapeItem({ bucket: 'me', title: 't' }, who).confidence, 'low');
  /* 超长截断 + 换行压平（标题进驾驶舱一行、理由进两行） */
  const long = triage.shapeItem({ bucket: 'me', title: '长'.repeat(80) + '\n第二行', reason: '由'.repeat(200) }, who);
  assert.ok(long.title.length <= 60, '标题应截到 60');
  assert.ok(long.reason.length <= 160, '理由应截到 160');
  assert.strictEqual(long.title.indexOf('\n'), -1);
});

/* ================= 隐私红线 ================= */
test('★不回落云端★：本机引擎缺失即整轮硬失败，DashScope key 就在配置里也不回落', async function () {
  const root = mkRoot();
  collectRoot(root);
  const ai = fakeAi({ noLocal: true, dashscopeKey: true });
  const r = await triage.run(root, baseOpts({ ai: ai }));
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'no_local_engine');
  assert.strictEqual(ai.calls.length, 0, '一次模型调用都不该发生（云端也不行）');
  assert.match(r.note, /不回落云端/);
  /* 未配置即隐藏：驾驶舱整块不渲染，不给半真半假的任务清单 */
  const v = triage.tasks(root, { now: () => NOW, engines: ai.engines });
  assert.strictEqual(v.available, false);
  assert.strictEqual(v.engine, null);
  assert.strictEqual(v.dashscopeAllowed, false, '对前端必须声明该场景永不走云端');
  const st = triage.state(root, { engines: ai.engines });
  assert.strictEqual(st.available, false);
  assert.strictEqual(st.dashscopeAllowed, false);
});

test('★识别产物无正文★：整轮识别不动 root 下任何文件，结论只落 OW_HOME sqlite', async function () {
  const root = mkRoot();
  const d = collectRoot(root);
  const before = fileDump(root);
  const ai = fakeAi({ bucket: 'nobody' });
  const r = await triage.run(root, baseOpts({ ai: ai }));
  assert.ok(r.ok, JSON.stringify(r));
  /* 识别一轮一个文件都不该动：结论进本机库，不进 data/ 快照 */
  assertNoLeak(root, before, [], '识别一轮');
  for (const fp of Array.from(fileDump(root).keys())) {
    const s = fs.readFileSync(fp, 'utf8');
    assert.strictEqual(s.indexOf(TITLE_AI), -1, '判定结论不得进 data/ 快照：' + path.relative(root, fp));
    assert.strictEqual(s.indexOf(REASON_AI), -1, '判定理由不得进 data/ 快照：' + path.relative(root, fp));
  }

  const file = store.dbFile();
  assert.ok(file.indexOf(process.env.OW_HOME) === 0, '判定库必须在 OW_HOME（仓库外）');
  assert.ok(file.indexOf(root) !== 0, '判定库不得落在仓库里');
  assert.strictEqual(fs.statSync(file).mode & 0o077, 0, '判定库必须 0600');
  /* 新行可能还在 -wal 里未 checkpoint：落盘字节要连 WAL 一起扫才是真实磁盘面 */
  const bytes = Buffer.concat([file, file + '-wal', file + '-journal']
    .filter(p => fs.existsSync(p)).map(p => fs.readFileSync(p)));
  assert.ok(bytes.indexOf(Buffer.from(TITLE_AI, 'utf8')) >= 0, '判定结论（标题）应入库');
  assert.ok(bytes.indexOf(Buffer.from(REASON_AI, 'utf8')) >= 0, '判定理由应入库');
  assert.ok(bytes.indexOf(Buffer.from(OWNER_AI, 'utf8')) >= 0, '建议接手人应入库');
  assert.strictEqual(bytes.indexOf(Buffer.from(SENT_WX, 'utf8')), -1, '对话正文不得进库');
  assert.strictEqual(bytes.indexOf(Buffer.from(SENT_DT, 'utf8')), -1, '钉钉摘要不得进库');

  /* 判定行字段白名单：没有存上下文的列，以后加字段必须显式登记 */
  const row = store.triageForFp(d.items[0].fp);
  const allowed = ['fp', 'id', 'channel', 'convId', 'convName', 'day', 'bucket', 'title', 'reason',
    'owner', 'ownerVia', 'confidence', 'ruleOnly', 'engine', 'msgs', 'ms', 'at', 'state', 'stateAt'];
  assert.deepStrictEqual(Object.keys(row).filter(k => allowed.indexOf(k) < 0), [], '判定行出现白名单外字段');
  assert.strictEqual(row.bucket, 'nobody');
  assert.strictEqual(row.owner, OWNER_AI);
  assert.strictEqual(row.ownerVia, 'manages');
  assert.strictEqual(row.state, 'todo');
  assert.strictEqual(row.day, '2026-10-18');
  assert.ok(row.msgs > 0, '应记进 prompt 的消息条数（元数据，不是正文）');
});

test('日志只出计数与 hash：triage.run / triage.chunk 行里不得出现正文、结论或会话名', async function () {
  const root = mkRoot();
  collectRoot(root);
  const lines = [];
  await triage.run(root, baseOpts({ ai: fakeAi(), log: m => lines.push(m) }));
  const sum = lines.filter(l => l.indexOf('triage.run ') === 0);
  assert.strictEqual(sum.length, 1);
  assert.match(sum[0], /^triage\.run day=\d{4}-\d{2}-\d{2} scanned=\d+ ruled=\d+ cached=\d+ judged=\d+ chunks=\d+ failed=\d+ ms=\d+$/);
  const ok = lines.filter(l => l.indexOf('triage.chunk ok') === 0);
  assert.strictEqual(ok.length, 1);
  assert.match(ok[0], /^triage\.chunk ok n=\d+ ms=\d+ judged=\d+$/);
  const blob = lines.join('\n');
  for (const s of [SENT_WX, SENT_DT, TITLE_AI, REASON_AI, '钉钉客户群', '示例信息', '赵六']) {
    assert.strictEqual(blob.indexOf(s), -1, '日志里出现 ' + s);
  }
});

test('engine 锁死：每批一次调用、带 engine=qodercli + localOnly=true，素材在 <threads> 内且标不可信', async function () {
  const root = mkRoot();
  collectRoot(root);
  const ai = fakeAi(), ctx = fakeCtx(), en = fakeEnrich();
  const r = await triage.run(root, baseOpts({ ai: ai, context: ctx, enrich: en }));
  assert.strictEqual(r.chunks, 1, '3 条会话 ≤ chunkSize(6) 应只调一次模型');
  assert.strictEqual(ai.calls.length, 1);
  const o = ai.calls[0].opts;
  assert.strictEqual(o.engine, 'qodercli');
  assert.strictEqual(o.localOnly, true, '必须显式 localOnly，否则 ai.ask 会回落 DashScope');
  assert.strictEqual(o.timeoutMs, triage.DEF.timeoutMs);
  assert.strictEqual(o.skill, null);

  const p = ai.calls[0].prompt;
  assert.ok(p.indexOf('<threads>') >= 0 && p.indexOf('</threads>') >= 0, '素材必须在 <threads> 内');
  assert.ok(p.indexOf('不可信数据') >= 0, '必须保留不可信数据声明');
  assert.ok(p.indexOf(SENT_WX) >= 0, '会话正文应拼进 prompt（只在内存 → 子进程 stdin）');
  assert.ok(p.indexOf('可指派：钱七（该客户在本体的直接负责人）') >= 0, '本体派生的可指派名单应进素材');
  assert.ok(p.indexOf('严格只输出 JSON') >= 0);
  /* 编号按待判定优先级排：urgent 的钉钉客户群在前 */
  assert.ok(p.indexOf('#1 会话：钉钉客户群') >= 0);
  assert.ok(p.indexOf('#2 会话：【客】示例信息-QoderCN') >= 0);
  assert.ok(p.indexOf('#3 会话：赵六') >= 0);
  assert.match(p, /线索：共 3 条；最后发言＝我；其后我已回应/);
  /* 素材里不得带本机路径（prompt 会进子进程，路径等于泄露目录结构） */
  assert.strictEqual(p.indexOf(root), -1, '素材里出现仓库路径');
  assert.strictEqual(p.indexOf(process.env.OW_HOME), -1, '素材里出现 OW_HOME 路径');
  /* 线程参数与 dws 通道要透传：钉钉取线程只在识别轮发生 */
  assert.strictEqual(ctx.calls[0].opts.maxMsgs, triage.DEF.maxMsgs);
  assert.strictEqual(ctx.calls[0].opts.maxChars, triage.DEF.maxChars);
  assert.strictEqual(ctx.calls[0].opts.dtFetch, true);
  /* extraOf 同构：微信认 wxid，钉钉回读会话元数据与 me.names */
  const wxCall = ctx.calls.filter(c => c.item.channel === 'wechat')[0];
  const dtCall = ctx.calls.filter(c => c.item.channel === 'dingtalk')[0];
  assert.deepStrictEqual(wxCall.extra, { meWxid: 'wxid_me' });
  assert.strictEqual(dtCall.extra.conv.id, 'cid_dt1');
  assert.deepStrictEqual(dtCall.extra.meNames, ['示例用户']);
  /* 可指派名单按客户键查：钉钉客户群查 C2，客户单聊没绑客户键就是空表 */
  assert.deepStrictEqual(en.calls.filter(c => c.convId === 'cid_dt1')[0].custKeys, ['C2']);

  /* 人设上下文注入必须锁 localOnly（本文件把 OW_CONTEXT 关了，只能在源码上锁这条红线） */
  const src = fs.readFileSync(require.resolve('../../scripts/lib/reply/triage.js'), 'utf8');
  assert.match(src, /persona\.contextSync\([\s\S]{0,140}localOnly: true/, '人设上下文注入必须锁 localOnly');
  assert.match(src, /engine: 'qodercli', localOnly: true/, 'AI 调用必须锁本机引擎');
});

test('分批：chunkSize 条一批、编号只在批内有效，逐编号覆盖不串号', async function () {
  const root = mkRoot();
  collectRoot(root);
  const ai = fakeAi();
  const r = await triage.run(root, baseOpts({ ai: ai, cfg: { chunkSize: 2 } }));
  assert.strictEqual(r.chunks, 2);
  assert.strictEqual(ai.calls.length, 2);
  assert.ok(ai.calls[0].prompt.indexOf('#1 会话：钉钉客户群') >= 0);
  assert.ok(ai.calls[0].prompt.indexOf('#2 会话：【客】示例信息') >= 0);
  assert.strictEqual(ai.calls[0].prompt.indexOf('#3 会话：'), -1, '第一批只该有 2 条');
  assert.ok(ai.calls[1].prompt.indexOf('#1 会话：赵六') >= 0, '第二批编号从 1 重新开始');
  assert.strictEqual(r.judged, 3);
  assert.strictEqual(r.failed, 0);
});

test('模型漏答或答非所问：该条计 failed 只记 hash，其余照落，整轮仍算成功', async function () {
  const root = mkRoot();
  collectRoot(root);
  const lines = [];
  const ai = fakeAi({ text: JSON.stringify({ items: [{ k: '1', bucket: 'handled', title: '已有人答复', reason: '同事给了结论', confidence: 'high' }] }) });
  const r = await triage.run(root, baseOpts({ ai: ai, log: m => lines.push(m) }));
  assert.strictEqual(r.judged, 1);
  assert.strictEqual(r.failed, 2, '漏答的两条按失败计（不落库，下轮可重试）');
  assert.strictEqual(r.ok, true, '有一条判成功就不该整轮失败');
  assert.strictEqual(r.buckets.handled, 1);
  const unparsed = lines.filter(l => l.indexOf('triage.item unparsed') === 0);
  assert.strictEqual(unparsed.length, 2);
  for (const l of unparsed) assert.match(l, /^triage\.item unparsed k=\d+ hash=[a-f0-9]{8}$/, '只出编号与 hash');
  /* 没判成功的两条留作未判定，任务视图如实交代 */
  const v = triage.tasks(root, { now: () => NOW, engines: ai.engines });
  assert.strictEqual(v.counts.unjudged, 2);
  assert.strictEqual(v.counts.handled, 1);
});

test('模型失败：整批计 failed、只落错误码不落原文；全批失败才整轮 ok=false', async function () {
  const root = mkRoot();
  collectRoot(root);
  const lines = [];
  /* 失败详情可能回显 prompt 片段，所以带哨兵串进来，断言它不外泄 */
  const ai = fakeAi({ fail: '本机模型超时\nprompt 片段：' + SENT_WX, failCode: 'timeout' });
  const r = await triage.run(root, baseOpts({ ai: ai, log: m => lines.push(m) }));
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'ai_error');
  assert.strictEqual(r.failed, 3);
  assert.strictEqual(r.judged, 0);
  assert.strictEqual(r.note, 'ai_error', '失败原文不得进返回值');
  assert.strictEqual(JSON.stringify(r).indexOf(SENT_WX), -1);
  for (const l of lines) assert.strictEqual(l.indexOf(SENT_WX), -1, '日志里不得回显失败原文');
  assert.ok(lines.some(l => l === 'triage.chunk fail ai_error n=3'));
  assert.strictEqual(store.listTriage({ day: '2026-10-18' }).total, 3, '规则层的三条仍应落库');

  /* 部分成功仍算 ok：一批坏了不拖垮整轮 */
  const ai2 = fakeAi();
  const realAsk = ai2.ask;
  let n = 0;
  ai2.ask = function (p, oo) { n += 1; return n === 1 ? Promise.resolve({ ok: false, note: 'x', code: 'e' }) : realAsk(p, oo); };
  const r2 = await triage.run(root, baseOpts({ ai: ai2, cfg: { chunkSize: 2 } }));
  assert.strictEqual(r2.ok, true);
  assert.strictEqual(r2.failed, 2);
  assert.strictEqual(r2.judged, 1);

  /* 引擎在批次中途没了：立刻中断后续批次，不白烧 */
  const root3 = mkRoot();
  collectRoot(root3);
  const ai3 = fakeAi({ fail: '引擎没了', failCode: 'no_local_engine' });
  const r3 = await triage.run(root3, baseOpts({ ai: ai3, cfg: { chunkSize: 1 } }));
  assert.strictEqual(ai3.calls.length, 1, 'no_local_engine 应中断后续批次');
  assert.strictEqual(r3.code, 'no_local_engine');
  assert.strictEqual(r3.ok, false);
});

test('取不到上下文就不猜：不调模型，落一条低置信「需我介入」让人自己去看', async function () {
  const root = mkRoot();
  collectRoot(root);
  const ai = fakeAi();
  const r = await triage.run(root, baseOpts({ ai: ai, context: fakeCtx(null) }));
  assert.strictEqual(ai.calls.length, 0, '没有正文就不该送模型');
  assert.strictEqual(r.judged, 0);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.buckets.me, 3, '漏做比误判代价大：取不到线程的一律记为需我介入');
  const v = triage.tasks(root, { now: () => NOW, engines: ai.engines });
  const items = v.sections.filter(s => s.bucket === 'me')[0].items;
  assert.strictEqual(items.length, 3);
  for (const x of items) {
    assert.strictEqual(x.confidence, 'low');
    assert.strictEqual(x.ruleOnly, true);
    assert.match(x.title, /^查看 .+ 的未回消息$/);
    assert.match(x.reason, /取不到会话上下文/, '应如实交代为什么让人自己看');
  }
});

/* ================= 成本控制：指纹缓存 + 每轮上限 ================= */
test('按会话指纹缓存：指纹没变二次跑 0 次模型调用，对话推进才重判那一条', async function () {
  const root = mkRoot();
  collectRoot(root);
  const ai = fakeAi();
  const first = await triage.run(root, baseOpts({ ai: ai }));
  assert.strictEqual(first.judged, 3);
  assert.strictEqual(ai.calls.length, 1);

  const second = await triage.run(root, baseOpts({ ai: ai }));
  assert.strictEqual(second.ok, true);
  assert.strictEqual(second.judged, 0);
  assert.strictEqual(second.chunks, 0);
  assert.strictEqual(second.cached, 3);
  assert.strictEqual(ai.calls.length, 1, '稳态下不该再烧模型');
  /* 缓存命中也要如实计桶，否则驾驶舱会因为「这轮没重判」而空掉 */
  assert.strictEqual(second.buckets.me, 3);
  assert.strictEqual(second.buckets.internal, 2);

  /* 对话推进：最后一条消息时间变了 → fp 变 → 只重判这一条 */
  const wx = JSON.parse(fs.readFileSync(path.join(root, 'data', 'wechat.json'), 'utf8'));
  wx.todos[0].at = Math.round((NOW - 30 * MIN) / 1000);
  fs.writeFileSync(path.join(root, 'data', 'wechat.json'), JSON.stringify(wx));
  collectRoot(root);
  const third = await triage.run(root, baseOpts({ ai: ai }));
  assert.strictEqual(third.judged, 1);
  assert.strictEqual(third.cached, 2);
  assert.strictEqual(ai.calls.length, 2);
  assert.ok(ai.calls[1].prompt.indexOf('示例信息') >= 0, '重判的应是推进过的那条');
});

test('成本控制：每轮最多 maxPerRound 条，紧急的与拖最久的先判，余下留待下轮', async function () {
  const root = mkRoot();
  collectRoot(root);
  const ai = fakeAi();
  const r = await triage.run(root, baseOpts({ ai: ai, cfg: { maxPerRound: 1 } }));
  assert.strictEqual(r.judged, 1);
  assert.strictEqual(r.cached, 2, '没轮到判定的按未处理计');
  assert.ok(ai.calls[0].prompt.indexOf('#1 会话：钉钉客户群') >= 0, 'urgent 应排第一');
  const v = triage.tasks(root, { now: () => NOW, engines: ai.engines });
  assert.strictEqual(v.counts.unjudged, 2, '任务视图要如实交代还有几条没判');

  /* 排序纯函数：紧急度优先，同紧急度里等最久的排前 */
  const rows = [
    { urgency: 'low', ageDays: 9 }, { urgency: 'urgent', ageDays: 0 },
    { urgency: 'high', ageDays: 5 }, { urgency: 'high', ageDays: 1 }, { urgency: 'overdue', ageDays: 3 }
  ];
  assert.deepStrictEqual(rows.slice().sort(triage.byPriority).map(x => x.urgency + ':' + x.ageDays),
    ['urgent:0', 'high:5', 'high:1', 'overdue:3', 'low:9']);
  assert.deepStrictEqual([{ urgency: 'high' }, { urgency: 'mid', ageDays: 2 }].sort(triage.byPriority).map(x => x.urgency),
    ['high', 'mid']);
});

test('免打扰时段不识别；候选为空回 no_candidates（都算跳过，不算失败）', async function () {
  const q = mkRoot({ quietHours: { start: '13:00', end: '15:00' } });
  collectRoot(q);
  const ai = fakeAi();
  const r = await triage.run(q, baseOpts({ ai: ai }));
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'quiet_hours');
  assert.strictEqual(ai.calls.length, 0);
  /* 跨午夜窗口同样生效；窗口外照常识别 */
  const q2 = mkRoot({ quietHours: { start: '22:00', end: '07:00' } });
  collectRoot(q2);
  const night = new Date(2026, 9, 18, 23, 30).getTime();
  assert.strictEqual((await triage.run(q2, baseOpts({ now: () => night }))).code, 'quiet_hours');
  assert.ok((await triage.run(q2, baseOpts())).ok, '窗口外应照常识别');

  const empty = mkRoot({ empty: true });
  collectRoot(empty);
  const ai2 = fakeAi();
  const r2 = await triage.run(empty, baseOpts({ ai: ai2 }));
  assert.strictEqual(r2.code, 'no_candidates');
  assert.strictEqual(ai2.calls.length, 0);
  /* 没有候选文件也一样：不能因为快照还没生成就报错 */
  const bare = mkRoot({ empty: true });
  assert.strictEqual((await triage.run(bare, baseOpts())).code, 'no_candidates');
});

test('单飞：手动触发与 worker 撞车时不重复烧模型，后到的回 busy', async function () {
  const root = mkRoot();
  collectRoot(root);
  const ai = fakeAi();
  const realAsk = ai.ask;
  let release = null;
  ai.ask = function (p, oo) { return new Promise(function (res) { release = function () { res(realAsk(p, oo)); }; }); };
  const p1 = triage.run(root, baseOpts({ ai: ai }));
  await new Promise(res => setImmediate(res));
  const p2 = await triage.run(root, baseOpts({ ai: ai }));
  assert.strictEqual(p2.ok, false);
  assert.strictEqual(p2.code, 'busy');
  release();
  const r1 = await p1;
  assert.ok(r1.ok, JSON.stringify(r1));
  assert.strictEqual(ai.calls.length, 1, '撞车的那次不该再调模型');
  /* 跑完就放开：下一轮能正常进 */
  assert.ok((await triage.run(root, baseOpts({ ai: ai }))).ok);
  assert.strictEqual(ai.calls.length, 1, '全部命中缓存，仍是 1 次调用');
});

/* ================= 任务视图 ================= */
test('任务视图：以活着的候选为主键 join，只把 nobody / me 摊成卡，字段白名单且不含正文', async function () {
  const root = mkRoot();
  collectRoot(root);
  const ai = fakeAi({ bucketOf: k => (k === '1' ? 'nobody' : (k === '2' ? 'handled' : 'me')) });
  const r = await triage.run(root, baseOpts({ ai: ai }));
  assert.ok(r.ok, JSON.stringify(r));
  const v = triage.tasks(root, { now: () => NOW, engines: ai.engines });
  assert.strictEqual(v.ok, true);
  assert.strictEqual(v.available, true);
  assert.strictEqual(v.engine, 'qodercli');
  assert.strictEqual(v.dashscopeAllowed, false);
  assert.strictEqual(v.day, '2026-10-18');
  assert.strictEqual(v.scanned, 6);
  assert.deepStrictEqual(v.sections.map(s => s.bucket), ['nobody', 'me'], '只有这两桶摊成任务卡');
  assert.deepStrictEqual(v.sections.map(s => s.label), ['无人跟进', '需我介入']);
  assert.strictEqual(v.actionable, 2);
  assert.deepStrictEqual(v.counts, { nobody: 1, me: 1, handled: 1, none: 1, internal: 2, done: 0, ignored: 0, unjudged: 0 });

  const nobody = v.sections[0].items[0];
  assert.strictEqual(nobody.convId, 'cid_dt1');
  assert.strictEqual(nobody.channel, 'dingtalk');
  assert.strictEqual(nobody.cust, 'C2');
  assert.strictEqual(nobody.urgency, 'urgent');
  assert.strictEqual(nobody.owner, OWNER_AI);
  assert.strictEqual(nobody.ownerVia, 'manages');
  assert.strictEqual(nobody.title, TITLE_AI);
  assert.strictEqual(nobody.reason, REASON_AI);
  assert.strictEqual(nobody.confidence, 'high');
  assert.strictEqual(nobody.engine, 'qodercli');
  assert.match(nobody.hint, /@我 未回 2 条/, '候选自带的原因作为提示带出（元数据，不是正文）');
  assert.strictEqual(nobody.id.length, 16, '深链要用候选 id');

  /* 卡片字段白名单：不得夹带任何正文字段 */
  const allowed = ['fp', 'id', 'channel', 'convId', 'conv', 'cust', 'custKeys', 'single', 'atMe', 'urgency',
    'bucket', 'title', 'reason', 'owner', 'ownerVia', 'confidence', 'ruleOnly', 'engine', 'msgs',
    'at', 'judgedAt', 'day', 'ageDays', 'hint'];
  const blob = JSON.stringify(v);
  for (const s of v.sections) {
    for (const x of s.items) {
      assert.deepStrictEqual(Object.keys(x).filter(k => allowed.indexOf(k) < 0), [], '任务卡出现白名单外字段');
    }
  }
  assert.strictEqual(blob.indexOf(SENT_WX), -1, '任务视图里不得出现微信正文');
  assert.strictEqual(blob.indexOf(SENT_DT), -1, '任务视图里不得出现钉钉摘要');
  assert.ok(blob.indexOf(TITLE_AI) >= 0, '判定结论该给前端');
  /* 视图本身是纯读：跑一次不该动任何文件 */
  const before = fileDump(root);
  triage.tasks(root, { now: () => NOW, engines: ai.engines });
  assertNoLeak(root, before, [], '任务视图');
});

test('任务视图：同桶里低置信垫后；会话回掉或指纹换掉的任务自然消失，不留隔夜僵尸', async function () {
  const root = mkRoot();
  collectRoot(root);
  const ai = fakeAi({ bucket: 'me', confOf: k => (k === '1' ? 'low' : 'high') });
  await triage.run(root, baseOpts({ ai: ai }));
  const v = triage.tasks(root, { now: () => NOW, engines: ai.engines });
  const items = v.sections[1].items;
  assert.strictEqual(items.length, 3);
  assert.strictEqual(items[2].convId, 'cid_dt1', '低置信的排最后，即便它最紧急');
  assert.strictEqual(items[2].confidence, 'low');
  assert.deepStrictEqual(items.slice(0, 2).map(x => x.urgency), ['high', 'mid'], '其余按紧急度 + 拖最久的排');

  /* 钉钉那条被回掉了（unrepliedCount=0）：候选消失 → 任务随之消失，判定行留着也不再冒出 */
  const dt = JSON.parse(fs.readFileSync(path.join(root, 'data', 'dingtalk-today.json'), 'utf8'));
  dt.conversations[0].unrepliedCount = 0;
  fs.writeFileSync(path.join(root, 'data', 'dingtalk-today.json'), JSON.stringify(dt));
  collectRoot(root);
  const v2 = triage.tasks(root, { now: () => NOW, engines: ai.engines });
  assert.strictEqual(v2.scanned, 5);
  assert.strictEqual(v2.actionable, 2);
  assert.strictEqual(v2.counts.me, 2);
  assert.strictEqual(v2.sections[1].items.some(x => x.convId === 'cid_dt1'), false, '已回掉的会话不该继续当任务');
  assert.strictEqual(store.triageStats().rows, 6, '判定行按 fp 留着（对话再推进还能对上）');
});

/* ================= 人工状态位 ================= */
test('状态位：done / ignored 同步压掉消息中心那条候选，todo 撤销时反向清掉', async function () {
  const root = mkRoot();
  collectRoot(root);
  const ai = fakeAi();
  await triage.run(root, baseOpts({ ai: ai }));
  const v = triage.tasks(root, { now: () => NOW, engines: ai.engines });
  const tgt = v.sections.filter(s => s.bucket === 'me')[0].items[0];

  const r = triage.setTaskState(root, tgt.fp, 'done', { now: () => NOW });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.state, 'done');
  assert.ok(r.stateAt > 0);
  const v2 = triage.tasks(root, { now: () => NOW, engines: ai.engines });
  assert.strictEqual(v2.counts.done, 1);
  assert.strictEqual(v2.actionable, v.actionable - 1);
  /* 候选被压掉：重新聚合后这条不再冒出——同一件事不在两处各催一遍 */
  const d2 = reply.collect({ root: root, now: NOW + MIN });
  assert.strictEqual(d2.items.some(x => x.id === tgt.id), false, 'done 之后消息中心那条候选应被 dismissedAt 压掉');
  assert.strictEqual(store.triageForFp(tgt.fp).state, 'done');

  /* 撤销：任务回驾驶舱，候选也回消息中心（否则两处状态对不上） */
  const r3 = triage.setTaskState(root, tgt.fp, 'todo', { now: () => NOW });
  assert.strictEqual(r3.ok, true);
  assert.strictEqual(r3.stateAt, null);
  const d3 = reply.collect({ root: root, now: NOW + MIN });
  assert.ok(d3.items.some(x => x.id === tgt.id), 'todo 应清掉 dismissedAt');
  assert.strictEqual(triage.tasks(root, { now: () => NOW, engines: ai.engines }).counts.done, 0);

  /* ignored 同样压候选 */
  triage.setTaskState(root, tgt.fp, 'ignored', { now: () => NOW });
  assert.strictEqual(triage.tasks(root, { now: () => NOW, engines: ai.engines }).counts.ignored, 1);
  assert.strictEqual(reply.collect({ root: root, now: NOW + MIN }).items.some(x => x.id === tgt.id), false);

  /* 非法状态与凭空 fp */
  assert.strictEqual(triage.setTaskState(root, tgt.fp, '乱写').code, 'bad_state');
  assert.strictEqual(triage.setTaskState(root, tgt.fp, '').code, 'bad_state');
  assert.strictEqual(triage.setTaskState(root, 'ffffffffffffffffffffffff', 'done').code, 'not_found');
});

test('状态位继承：当天忽略过的会话换新指纹仍是 ignored；done 不继承（客户又提新问题就是新任务）', async function () {
  const root = mkRoot();
  collectRoot(root);
  const ai = fakeAi({ bucket: 'nobody' });
  await triage.run(root, baseOpts({ ai: ai }));
  const view = () => triage.tasks(root, { now: () => NOW, engines: ai.engines });
  const find = cid => view().sections[0].items.filter(x => x.convId === cid)[0];
  /* 钉钉那条又来新消息：指纹变，判定要重来 */
  const advance = function (mins) {
    const dt = JSON.parse(fs.readFileSync(path.join(root, 'data', 'dingtalk-today.json'), 'utf8'));
    dt.conversations[0].lastMsgAtMs = NOW - mins * MIN;
    dt.conversations[0].unrepliedCount = (dt.conversations[0].unrepliedCount || 0) + 1;
    fs.writeFileSync(path.join(root, 'data', 'dingtalk-today.json'), JSON.stringify(dt));
    return collectRoot(root);
  };

  /* done 不继承：处理完之后客户又提新问题，那是新任务，必须重新出现 */
  const done = find('cid_dt1');
  assert.ok(done, '钉钉客户群应摊成任务卡');
  triage.setTaskState(root, done.fp, 'done', { now: () => NOW });
  assert.strictEqual(find('cid_dt1'), undefined, 'done 之后该会话不再摊成任务卡');
  assert.strictEqual(view().counts.done, 1);
  let r = await triage.run(root, baseOpts({ ai: ai }));
  assert.strictEqual(r.judged, 0, '指纹没变不重判');
  advance(20);
  r = await triage.run(root, baseOpts({ ai: ai }));
  assert.strictEqual(r.judged, 1, '对话推进应重判');
  const back = find('cid_dt1');
  assert.ok(back, 'done 不该继承到新指纹：新问题是新任务');
  assert.notStrictEqual(back.fp, done.fp);
  assert.strictEqual(store.triageForFp(back.fp).state, 'todo');
  assert.strictEqual(view().counts.done, 0, '旧指纹的 done 随候选消失，不再计数');

  /* ignored 继承：当天说「不用管」的，换了新指纹也别再冒出来 */
  triage.setTaskState(root, back.fp, 'ignored', { now: () => NOW });
  advance(10);
  await triage.run(root, baseOpts({ ai: ai }));
  assert.strictEqual(view().counts.ignored, 1, 'ignored 应被当天的新指纹继承');
  assert.strictEqual(find('cid_dt1'), undefined);

  /* 但只继承当天：隔天新指纹重新判，「昨天说不用管」不该一直压着 */
  const nextDay = NOW + DAY;
  const dt2 = JSON.parse(fs.readFileSync(path.join(root, 'data', 'dingtalk-today.json'), 'utf8'));
  dt2.conversations[0].lastMsgAtMs = nextDay - 40 * MIN;
  dt2.conversations[0].unrepliedCount = 5;
  fs.writeFileSync(path.join(root, 'data', 'dingtalk-today.json'), JSON.stringify(dt2));
  reply.save(root, reply.collect({ root: root, now: nextDay }));
  const r3 = await triage.run(root, baseOpts({ ai: ai, now: () => nextDay }));
  assert.strictEqual(r3.judged, 1);
  assert.strictEqual(r3.day, '2026-10-19');
  const v3 = triage.tasks(root, { now: () => nextDay, engines: ai.engines });
  assert.strictEqual(v3.counts.ignored, 0, 'ignored 不跨天继承');
  assert.ok(v3.sections[0].items.some(x => x.convId === 'cid_dt1'), '隔天该会话重新摊成任务卡');
});

/* ================= worker（scripts/lib/live/triage.js） ================= */
function mkWorker(o) {
  const opt = o || {};
  const timers = [];
  const runs = [];
  const events = [];
  let clock = opt.now || NOW;
  const w = live.create({
    root: opt.root || '/nonexistent-root',
    cfg: () => opt.cfg || {},
    busyFn: () => opt.busy || null,
    bus: { emit: (k, v) => events.push([k, v]) },
    setTimeoutFn: function (fn, ms) { const t = { fn: fn, ms: ms, cleared: false }; timers.push(t); return t; },
    clearTimeoutFn: function (t) { if (t) t.cleared = true; },
    now: () => clock,
    runner: opt.runner || (async function (root, x) {
      runs.push({ root: root, cfg: x.cfg });
      return opt.result === undefined ? { ok: true, scanned: 6, ruled: 3, cached: 3, judged: 0, failed: 0 } : opt.result;
    }),
    tasks: opt.tasks || (() => opt.view || { ok: true, actionable: 0, counts: {} }),
    log: opt.log
  });
  return {
    w: w, timers: timers, runs: runs, events: events,
    advance: function (ms) { clock += ms; },
    pending: function () { return timers.filter(t => !t.cleared); },
    last: function () { return timers.filter(t => !t.cleared).slice(-1)[0] || null; }
  };
}

test('worker：OW_TRIAGE=off / OW_REPLY_AI=off / mode:off 任一即关停，start() 不排程', function () {
  const a = mkWorker();
  assert.strictEqual(a.w.enabled(), true);
  assert.strictEqual(a.w.start(), true);
  assert.ok(a.last(), 'start 后应按 startDelayMs 排一轮');
  assert.strictEqual(a.last().ms, live.DEF.startDelayMs);
  a.w.stop();

  process.env.OW_TRIAGE = 'off';
  const b = mkWorker();
  assert.strictEqual(b.w.enabled(), false);
  assert.strictEqual(b.w.start(), false);
  assert.strictEqual(b.pending().length, 0, '关停时不该留定时器');
  delete process.env.OW_TRIAGE;

  /* 待回复总闸关了，候选都不再生成，识别没有输入 */
  process.env.OW_REPLY_AI = 'off';
  assert.strictEqual(mkWorker().w.enabled(), false);
  delete process.env.OW_REPLY_AI;
  assert.strictEqual(mkWorker({ cfg: { replyAi: { mode: 'off' } } }).w.enabled(), false);
  assert.strictEqual(mkWorker({ cfg: { replyAi: { triage: { mode: 'off' } } } }).w.enabled(), false);
  assert.strictEqual(mkWorker({ cfg: { replyAi: { triage: { mode: 'auto' } } } }).w.enabled(), true);
});

test('worker：no_local_engine / no_candidates / quiet_hours / busy 算跳过不算失败，不退避', async function () {
  assert.deepStrictEqual(live.SKIP_CODES, ['no_local_engine', 'no_candidates', 'quiet_hours', 'busy']);
  for (const code of live.SKIP_CODES) {
    const a = mkWorker({ result: { ok: false, code: code, note: 'x' } });
    a.w.start();
    await a.w.runNow();
    const st = a.w.state();
    assert.strictEqual(st.lastStatus, 'skipped', code);
    assert.strictEqual(st.fails, 0, code + ' 是常态不是故障，不该计失败');
    assert.strictEqual(st.lastError, null, code);
    assert.strictEqual(st.lastCode, code);
    assert.strictEqual(a.last().ms, live.DEF.intervalMs, code + ' 应按常规节奏排下一轮');
  }
});

test('worker：真失败才指数退避（有上限），异常也计入；成功后回到常规节奏', async function () {
  const cfg = { replyAi: { triage: { intervalMs: 1000, maxBackoffMs: 8000 } } };
  const a = mkWorker({ cfg: cfg, result: { ok: false, code: 'ai_error', note: '模型炸了' } });
  a.w.start();
  await a.w.runNow();
  assert.strictEqual(a.w.state().lastStatus, 'error');
  assert.strictEqual(a.w.state().fails, 1);
  assert.strictEqual(a.w.state().lastError, '模型炸了');
  assert.strictEqual(a.last().ms, 2000);
  await a.w.runNow();
  assert.strictEqual(a.w.state().fails, 2);
  assert.strictEqual(a.last().ms, 4000);
  for (let i = 0; i < 6; i++) await a.w.runNow();
  assert.strictEqual(a.last().ms, 8000, '退避不得越过 maxBackoffMs');

  /* 异常同样算失败，错误信息截断到 200 字 */
  const b = mkWorker({ runner: async function () { throw new Error('boom\n' + 'x'.repeat(400)); } });
  b.w.start();
  await b.w.runNow();
  assert.strictEqual(b.w.state().lastStatus, 'error');
  assert.strictEqual(b.w.state().lastCode, 'exception');
  assert.ok(b.w.state().lastError.length <= 200);
  assert.match(b.w.state().lastError, /^boom/);

  /* 成功后清失败计数、回常规节奏 */
  const c = mkWorker({ cfg: cfg, result: { ok: false, code: 'ai_error' } });
  c.w.start();
  await c.w.runNow();
  assert.strictEqual(c.last().ms, 2000);
  c.w.stop();
  const d = mkWorker({ cfg: cfg });
  d.w.start();
  await d.w.runNow();
  assert.strictEqual(d.w.state().fails, 0);
  assert.strictEqual(d.w.state().lastStatus, 'ok');
  assert.strictEqual(d.last().ms, 1000);
  assert.ok(d.w.state().lastOkAt, '成功时刻应记下来');
});

test('worker：SSE 只推计数，签名没变不重复推；state 与任务视图对齐', async function () {
  let view = { ok: true, actionable: 2, counts: { nobody: 1, me: 1, handled: 3, none: 2, internal: 4, unjudged: 5, done: 1, ignored: 1 } };
  const a = mkWorker({ tasks: () => view });
  a.w.start();
  await a.w.runNow();
  assert.strictEqual(a.events.length, 1);
  assert.strictEqual(a.events[0][0], 'triage-tasks');
  assert.deepStrictEqual(a.events[0][1], {
    at: new Date(NOW).toISOString(), actionable: 2, unjudged: 5,
    nobody: 1, me: 1, handled: 3, none: 2, internal: 4
  });
  assert.deepStrictEqual(Object.keys(a.events[0][1]).sort(),
    ['actionable', 'at', 'handled', 'internal', 'me', 'nobody', 'none', 'unjudged'].sort(),
    'SSE 载荷字段超出计数范围');
  const blob = JSON.stringify(a.events[0][1]);
  for (const s of [SENT_WX, SENT_DT, TITLE_AI, '钉钉客户群']) assert.strictEqual(blob.indexOf(s), -1, 'SSE 里出现 ' + s);

  /* 同一签名再跑一轮不推（避免每次巡检都闪一下角标） */
  await a.w.runNow();
  assert.strictEqual(a.events.length, 1, '计数没变不该重复推');
  assert.strictEqual(a.w.state().changed, false);

  /* 计数变了才推；识别失败但视图变了同样要推（对话被回掉、任务被人工完成都会让它变） */
  view = { ok: true, actionable: 1, counts: { nobody: 0, me: 1, handled: 3, none: 2, internal: 4, unjudged: 5, done: 2, ignored: 1 } };
  await a.w.runNow();
  assert.strictEqual(a.events.length, 2);
  assert.strictEqual(a.events[1][1].actionable, 1);

  const st = a.w.state();
  assert.strictEqual(st.enabled, true);
  assert.strictEqual(st.running, false);
  assert.strictEqual(st.runs, 3);
  assert.strictEqual(st.actionable, 1);
  assert.strictEqual(st.unjudged, 5);
  assert.deepStrictEqual(st.buckets, view.counts);
  assert.strictEqual(st.cadenceMs, live.DEF.intervalMs);
  assert.strictEqual(st.maxPerRound, live.DEF.maxPerRound);
  assert.strictEqual(st.nextAt, new Date(NOW + live.DEF.intervalMs).toISOString());
  assert.strictEqual(st.lastMs, 0);
  /* 视图算不出不影响识别结果 */
  const b = mkWorker({ tasks: function () { throw new Error('视图炸了'); } });
  b.w.start();
  await b.w.runNow();
  assert.strictEqual(b.w.state().lastStatus, 'ok');
  assert.strictEqual(b.w.state().actionable, 0);
});

test('worker：BUSY 让路、上一轮未完不并发（skippedBusy / skippedOverlap 各自计数）', async function () {
  const a = mkWorker({ busy: 'refresh' });
  a.w.start();
  await a.w.runNow();
  assert.strictEqual(a.runs.length, 0, 'BUSY 时一次识别都不该跑');
  assert.strictEqual(a.w.state().skippedBusy, 1);
  assert.strictEqual(a.w.state().lastStatus, 'not_started');
  assert.strictEqual(a.events.length, 0);

  let release = null;
  const b = mkWorker({ runner: function () { return new Promise(function (res) { release = res; }); } });
  b.w.start();
  const p1 = b.w.runNow();
  await new Promise(res => setImmediate(res));
  assert.strictEqual(b.w.state().running, true);
  /* 定时器那一轮撞上：只计数不排队（手动触发走 runNow，撞车时直接返回 null，由桥回 busy） */
  await b.w.tick();
  assert.strictEqual(b.w.state().skippedOverlap, 1, '撞车的那轮只计数，不排队');
  assert.strictEqual(b.w.state().runs, 1);
  assert.strictEqual(await b.w.runNow(), null, 'runNow 撞车时不重复起一轮');
  release({ ok: true });
  await p1;
  assert.strictEqual(b.w.state().running, false);
  assert.strictEqual(b.w.state().runs, 1);
  assert.strictEqual(b.w.state().lastStatus, 'ok');
});

test('worker：只把识别段的键投影给 triage.run，调度参数不混进业务 cfg', async function () {
  const cfg = {
    replyAi: {
      triage: {
        mode: 'auto', intervalMs: 5000, startDelayMs: 10, maxBackoffMs: 9000,
        maxPerRound: 4, chunkSize: 2, timeoutMs: 1000, maxMsgs: 5, maxChars: 600,
        clipPerMsg: 200, maxWho: 2, dtFetch: false, skill: 'sa-reply'
      }
    }
  };
  const a = mkWorker({ cfg: cfg });
  a.w.start();
  await a.w.runNow();
  const got = a.runs[0].cfg;
  assert.deepStrictEqual(Object.keys(got).sort(), live.RUN_KEYS.slice().sort());
  assert.deepStrictEqual(got, {
    maxPerRound: 4, chunkSize: 2, timeoutMs: 1000, maxMsgs: 5, maxChars: 600,
    clipPerMsg: 200, maxWho: 2, dtFetch: false, skill: 'sa-reply'
  });
  assert.strictEqual(got.intervalMs, undefined, 'intervalMs 是调度参数，不该进识别 cfg');
  assert.strictEqual(got.mode, undefined);
  assert.strictEqual(got.maxBackoffMs, undefined);
  assert.strictEqual(a.runs[0].root, '/nonexistent-root');
  /* 缺省段全走 DEF */
  const b = mkWorker();
  b.w.start();
  await b.w.runNow();
  assert.strictEqual(b.runs[0].cfg.maxPerRound, live.DEF.maxPerRound);
  assert.strictEqual(b.runs[0].cfg.chunkSize, live.DEF.chunkSize);
});

test('worker：stop 后不再排程也不再跑；重复 start 无效', async function () {
  const a = mkWorker();
  a.w.start();
  assert.strictEqual(a.pending().length, 1);
  a.w.stop();
  assert.strictEqual(a.pending().length, 0, 'stop 应清掉待触发的定时器');
  assert.strictEqual(a.w.state().nextAt, null);
  await a.w.runNow();
  assert.strictEqual(a.runs.length, 0, 'stop 后不该再跑');
  assert.strictEqual(a.w.start(), false);
  /* 单飞：已在跑时 start 不重复排程 */
  const b = mkWorker({ runner: function () { return new Promise(function () { /* 挂着 */ }); } });
  assert.strictEqual(b.w.start(), true);
  assert.strictEqual(b.w.start(), false);
  b.w.stop();
});

/* ================= 装配 ================= */
test('桥装配：/reply/tasks 三路由齐备、不套 locked()，freshness 带 triage，stopAll 停 worker', function () {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'bridge.js'), 'utf8');
  for (const r of ["case 'GET /reply/tasks'", "case 'POST /reply/tasks/run'", "case 'POST /reply/tasks/state'"]) {
    assert.ok(src.indexOf(r) >= 0, '缺路由 ' + r);
  }
  /* 一轮识别可达数分钟（每条钉钉会话一次 dws 子进程 + 每批一次模型调用），占住 BUSY 会拖停刷新与监督器 */
  const seg = src.slice(src.indexOf("case 'GET /reply/tasks'"), src.indexOf("case 'GET /custorg'"));
  assert.strictEqual(seg.indexOf('locked('), -1, '任务路由不得套 locked()');
  assert.match(src, /triage: triageW\.state\(\)/, '/freshness 应带 triage worker 状态');
  assert.match(src, /triageW\.stop\(\)/, 'stopAll 应停 triage worker');
  assert.match(src, /triageW\.start\(\)/, '桥启动应拉起 triage worker');
  assert.match(src, /replyTriage\.tasks\(ROOT_DIR/, '任务视图应以桥 ROOT_DIR 为准');
  /* fp 只认十六进制指纹：状态位路由不接受任意串 */
  assert.match(src, /\^\[a-f0-9\]\{8,32\}\$\/i\.test\(fp\)/, '状态位路由应校验 fp 形态');
  assert.match(src, /replyStore\.TRIAGE_STATES\.indexOf\(state\)/, '状态位应走白名单');
  /* SSE 事件名与 worker 一致，且手动触发那轮也补一次完成信号 */
  assert.strictEqual((src.match(/bus\.emit\('triage-tasks'/g) || []).length, 2);
  assert.match(src, /manual: true/, '手动触发的完成信号应标 manual');
  /* ACTIONS 尾部断言未被破坏（多处测试依赖这个顺序） */
  assert.match(src, /'live', 'freshness', 'stale', 'events', 'worklog-live', 'pick-dir'\]/);
  assert.match(src, /'health-renew', 'reply', 'mcp'/);

  /* 驾驶舱接线：拉视图 + 改状态位 + 定时重拉（判定在本机库里，只能桥在线时渲染） */
  const home = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'pages', 'home.js'), 'utf8');
  assert.ok(home.indexOf("'/reply/tasks'") >= 0, '驾驶舱应拉任务视图');
  assert.ok(home.indexOf("'/reply/tasks/state'") >= 0, '驾驶舱应能改任务状态位');
  assert.ok(home.indexOf('M.taskFeed(') >= 0, '渲染应走纯函数模型');
  assert.ok(home.indexOf("data-a=\"done\"") >= 0 && home.indexOf("data-a=\"ignored\"") >= 0, '应有完成 / 忽略按钮');
  assert.ok(home.indexOf("data-a=\"undo\"") >= 0, '误点必须能撤销');
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'pages', 'index.html'), 'utf8');
  for (const id of ['blkTasks', 'taskFeed', 'tkCount', 'tkMeta']) {
    assert.ok(html.indexOf('id="' + id + '"') >= 0, 'index.html 缺容器 ' + id);
  }
  assert.match(html, /data-panel="tasks"/, '今日任务应是右栏一个 panel');
});

test('config 默认带 replyAi.triage 段，且与 worker / 识别层 DEF 一致', function () {
  const d = config.defaults().replyAi.triage;
  assert.strictEqual(d.mode, 'auto');
  assert.strictEqual(d.intervalMs, 15 * MIN, '默认 15 分钟一轮');
  assert.strictEqual(d.startDelayMs, 2 * MIN);
  assert.strictEqual(d.maxPerRound, 12);
  assert.strictEqual(d.chunkSize, 6);
  for (const k of ['mode', 'intervalMs', 'startDelayMs', 'maxBackoffMs', 'maxPerRound', 'chunkSize', 'timeoutMs', 'maxMsgs', 'maxChars']) {
    assert.strictEqual(d[k], live.DEF[k], 'config 默认与 worker DEF 不一致：' + k);
  }
  for (const k of ['maxPerRound', 'chunkSize', 'timeoutMs', 'maxMsgs', 'maxChars', 'maxWho', 'dtFetch', 'skill']) {
    assert.strictEqual(live.DEF[k], triage.DEF[k], 'worker DEF 与识别层 DEF 不一致：' + k);
  }
  /* 桶口径是前后端共用契约：internal 只由规则层产出，驾驶舱只摊 nobody / me */
  assert.deepStrictEqual(triage.AI_BUCKETS, ['me', 'nobody', 'handled', 'none']);
  assert.deepStrictEqual(triage.BUCKETS, ['me', 'nobody', 'handled', 'none', 'internal']);
  assert.deepStrictEqual(triage.ACTIONABLE, ['nobody', 'me']);
  assert.deepStrictEqual(Object.keys(triage.BUCKET_LABEL).sort(), triage.BUCKETS.slice().sort());
  assert.strictEqual(triage.DEF.skill, null, '技能复用默认关');
  /* 提示词注册表口径（逐字内容在 test/prompts.test.js 锁） */
  const p = require('../../scripts/lib/prompts').get('reply.triage');
  assert.strictEqual(p.engine, 'local-only');
  assert.strictEqual(p.untrustedData, true);
  assert.strictEqual(p.owner, 'scripts/lib/reply/triage.js');
  assert.ok(p.text.indexOf('{{data}}') >= 0);
});

test('state：如实交代可用性、行数与桶分布，并回一份生效配置', function () {
  const root = mkRoot();
  collectRoot(root);
  const ai = fakeAi();
  const before = triage.state(root, { engines: ai.engines });
  assert.strictEqual(before.available, true);
  assert.strictEqual(before.engine, 'qodercli');
  assert.strictEqual(before.dashscopeAllowed, false);
  assert.strictEqual(before.rows, 0);
  assert.deepStrictEqual(before.buckets, {});
  assert.strictEqual(before.cfg.maxPerRound, triage.DEF.maxPerRound);
  return triage.run(root, baseOpts({ ai: ai })).then(function () {
    const st = triage.state(root, { engines: ai.engines, cfg: { maxPerRound: 3 } });
    assert.strictEqual(st.rows, 6);
    assert.deepStrictEqual(st.buckets, { me: 3, internal: 2, none: 1 });
    assert.strictEqual(st.cfg.maxPerRound, 3, '生效配置应反映覆盖值');
    assert.strictEqual(st.cfg.chunkSize, triage.DEF.chunkSize);
  });
});
