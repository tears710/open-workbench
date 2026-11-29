'use strict';
/* 钉钉「当日活跃会话」聚合器（tools/fetch/dingtalk_today.js）+ 产物护栏与页面接线 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..', '..');
const subject = require(path.join(root, 'tools', 'fetch', 'dingtalk_today.js'));

/* 固定「现在」＝本机 2026-10-15 14:30:00 */
const NOW = new Date(2026, 9, 15, 14, 30, 0).getTime();
const DAY_START = new Date(2026, 9, 15, 0, 0, 0).getTime();
const at = (h, m, s) => new Date(2026, 9, 15, h, m, s || 0).getTime();
const fmt = ms => subject.fmtTime(ms);

function tmpdir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/* dws chat message list-all 的真实载荷形状：result.conversationMessagesList[].messages[]，
 * 每条消息自带 openConversationId（extractMessageEntries 只回填会话名与单聊标记，CID 靠消息自身字段） */
function page(convs, hasMore, nextCursor) {
  return {
    ok: true,
    json: {
      result: {
        conversationMessagesList: convs.map(c => ({
          openConversationId: c.cid,
          title: c.title,
          singleChat: c.single === true,
          messages: c.messages.map(m => ({
            openMessageId: m.id, openConversationId: c.cid, sender: m.sender,
            createTime: fmt(m.t), content: m.content || ('正文不得外泄-' + m.id)
          }))
        })),
        hasMore: hasMore === true,
        nextCursor: hasMore === true ? String(nextCursor || 'cursor-next') : undefined
      },
      success: true
    }
  };
}
/* 按窗口顺序吐页的假 dwsCall；记下每轮请求的 --start/--end 供断言 */
function fakeDws(pages) {
  const calls = [];
  return {
    calls,
    call: args => {
      calls.push(args);
      const i = calls.length - 1;
      return Promise.resolve(typeof pages === 'function' ? pages(args, i) : (pages[i] || page([])));
    }
  };
}
function windowOf(args) {
  return { start: args[args.indexOf('--start') + 1], end: args[args.indexOf('--end') + 1] };
}

/* 客户名单 / BTE 名单 / 群台账 CID 索引：全部注入，不依赖本机 tools/*.json 个人数据 */
function context(over) {
  return Object.assign({
    customers: [
      { short: '示例客户丙动力', full: '示例客户丙股份有限公司', alias: ['示例客户丙'] },
      { short: '山东示例客户壬', full: '示例科技股份有限公司', alias: ['示例客户壬'] }
    ],
    extraKeywords: [{ needle: '示例现代', cust: '山东示例客户壬' }],
    bteNames: ['张蓬飞'],
    bteGroupKeywords: ['BTE'],
    groupIndex: new Map([
      ['cid-cust', { name: '【客】示例客户丙动力百炼沟通群', custKeys: ['示例客户丙动力'], customerStatus: 'matched' }],
      ['cid-pending', { name: '内部摸鱼群', custKeys: [], customerStatus: 'pending' }]
    ]),
    groupLedgerAt: '2026-10-15T06:00:00.000Z'
  }, over || {});
}
function run(opts) {
  return subject.runOnce(Object.assign({ now: () => NOW, context: context() }, opts));
}

test('当日聚合：客户群按 CID 命中台账列入，未关联群只进「未列入」计数且不落名字', async t => {
  const dir = tmpdir(t, 'dt-today-');
  const dws = fakeDws([page([
    { cid: 'cid-cust', title: '【客】示例客户丙动力百炼沟通群', messages: [{ id: 'm1', sender: '王文涛', t: at(13, 41) }, { id: 'm2', sender: '示例用户', t: at(14, 4) }] },
    { cid: 'cid-pending', title: '内部摸鱼群', messages: [{ id: 'm3', sender: '雪雀', t: at(11, 43) }] },
    { cid: 'cid-unknown', title: '某某项目群', messages: [{ id: 'm4', sender: '路人', t: at(9, 0) }] }
  ])]);

  const r = await run({ dataDir: dir, dwsCall: dws.call });
  assert.equal(r.ok, true);
  const v = r.view;
  assert.equal(v.day, '2026-10-15');
  assert.equal(v.stats.groups, 1, '只有台账已关联客户的群进列表');
  assert.equal(v.stats.otherGroups, 2, '其余群只计数');
  assert.deepEqual(v.conversations.map(c => c.name), ['【客】示例客户丙动力百炼沟通群']);
  assert.deepEqual(v.conversations[0].custKeys, ['示例客户丙动力']);
  assert.equal(v.conversations[0].msgCount, 2);
  assert.equal(v.conversations[0].lastMsgAt, fmt(at(14, 4)));
  assert.equal(v.conversations[0].firstMsgAt, fmt(at(13, 41)));
  assert.deepEqual(v.conversations[0].senders.map(s => s.name).sort(), ['示例用户', '王文涛']);

  /* 未列入会话的名字与发言人不得进任何产物 */
  const raw = ['dingtalk-today.json', 'dingtalk-today.js', 'dingtalk-today.state.json']
    .map(f => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
  for (const secret of ['内部摸鱼群', '某某项目群', '雪雀', '路人']) {
    assert.equal(raw.includes(secret), false, '未列入会话泄漏：' + secret);
  }
  assert.ok(raw.includes('cid-pending'), '未列入会话仅以 CID 计数（state 内）');
});

test('当日聚合：私聊只列客户/BTE，客户可由首条发言人兜底命中', async t => {
  const dir = tmpdir(t, 'dt-today-');
  const dws = fakeDws([page([
    { cid: 'cid-bte', title: '张蓬飞', single: true, messages: [{ id: 's1', sender: '张蓬飞', t: at(12, 3) }] },
    /* 会话名是花名，命中不到客户；首条发言人展示名带客户全名 → 兜底命中 */
    { cid: 'cid-alias', title: '老王', single: true, messages: [{ id: 's2', sender: '老王@示例客户丙动力', t: at(10, 0) }] },
    { cid: 'cid-noise', title: '同事小李', single: true, messages: [{ id: 's3', sender: '同事小李', t: at(9, 30) }] }
  ])]);

  const v = (await run({ dataDir: dir, dwsCall: dws.call })).view;
  assert.equal(v.stats.singles, 2);
  assert.equal(v.stats.bteSingles, 1);
  assert.equal(v.stats.otherSingles, 1);
  const byName = Object.fromEntries(v.conversations.map(c => [c.name, c]));
  assert.deepEqual(byName['张蓬飞'].btePersons, ['张蓬飞']);
  assert.equal(byName['张蓬飞'].bte, true);
  assert.deepEqual(byName['老王'].custKeys, ['示例客户丙动力'], '发言人兜底命中客户');
});

test('当日聚合：台账缺 CID 时退回群名匹配，口径与群台账一致（省市前缀别名可命中）', async t => {
  const dir = tmpdir(t, 'dt-today-');
  const ctx = context({
    customers: context().customers.concat([{ short: '示例客户庚', full: '示例客户庚集团有限公司', alias: ['重工'] }]),
    /* 台账（上次 refresh 的产物）里没有这两个新群 → 只能靠群名 */
    groupIndex: new Map()
  });
  const dws = fakeDws([page([
    { cid: 'cid-new-1', title: '重工-阿里云技术对接', messages: [{ id: 'g1', sender: '客户A', t: at(8, 0) }] },
    { cid: 'cid-new-2', title: '午饭吃什么', messages: [{ id: 'g2', sender: '同事', t: at(12, 0) }] }
  ])]);
  const v = (await subject.runOnce({ dataDir: dir, now: () => NOW, context: ctx, dwsCall: dws.call })).view;
  assert.equal(v.stats.groups, 1);
  assert.deepEqual(v.conversations[0].custKeys, ['示例客户庚'], '群名命中派生别名「重工」');
  assert.equal(v.stats.otherGroups, 1, '无客户关联的新群不列入');
});

test('当日聚合：台账 CID 命中优先于群名（群名改了也按台账客户关联）', async t => {
  const dir = tmpdir(t, 'dt-today-');
  const dws = fakeDws([page([
    { cid: 'cid-cust', title: '百炼沟通群（已改名，不含客户名）', messages: [{ id: 'g1', sender: '王文涛', t: at(8, 0) }] }
  ])]);
  const v = (await run({ dataDir: dir, dwsCall: dws.call })).view;
  assert.equal(v.stats.groups, 1);
  assert.deepEqual(v.conversations[0].custKeys, ['示例客户丙动力']);
  assert.equal(v.conversations[0].name, '百炼沟通群（已改名，不含客户名）', '会话名以本轮扫描为准');
});

test('增量：重叠窗口按消息 ID 去重，游标推进到本轮窗口末端', async t => {
  const dir = tmpdir(t, 'dt-today-');
  const first = fakeDws([page([
    { cid: 'cid-cust', title: '【客】示例客户丙动力百炼沟通群', messages: [{ id: 'm1', sender: '王文涛', t: at(13, 0) }, { id: 'm2', sender: '示例用户', t: at(13, 30) }] }
  ])]);
  const r1 = await run({ dataDir: dir, dwsCall: first.call });
  assert.equal(r1.view.stats.messages, 2);
  assert.equal(windowOf(first.calls[0]).start, fmt(DAY_START), '冷启动从当日 00:00 回填');
  assert.equal(windowOf(first.calls[0]).end, fmt(NOW));

  /* 第二轮：窗口起点 = 上轮末端 − overlap；重叠区重复投递 m2 + 新消息 m3 */
  const now2 = NOW + 90000;
  const second = fakeDws([page([
    { cid: 'cid-cust', title: '【客】示例客户丙动力百炼沟通群', messages: [{ id: 'm2', sender: '示例用户', t: at(13, 30) }, { id: 'm3', sender: '鸿未', t: at(14, 31) }] }
  ])]);
  const r2 = await subject.runOnce({ dataDir: dir, now: () => now2, context: context(), dwsCall: second.call, overlapMs: 120000 });
  assert.equal(r2.ok, true);
  assert.equal(windowOf(second.calls[0]).start, fmt(NOW - 120000), '增量窗口起点 = 上轮末端 − overlap');
  assert.equal(r2.view.stats.messages, 3, 'm2 不重复计数');
  assert.equal(r2.view.stats.duplicates, 1);
  assert.equal(r2.view.conversations[0].lastMsgAt, fmt(at(14, 31)));
  assert.equal(r2.view.source.coveredTo, fmt(now2), '游标推进到本轮窗口末端');

  /* 增量窗口只覆盖 90s + overlap，不回捞整日 */
  const state = JSON.parse(fs.readFileSync(path.join(dir, 'dingtalk-today.state.json'), 'utf8'));
  assert.equal(state.cursorMs, now2);
  assert.equal(state.scan.runs, 2);
});

test('增量：窗口外（昨日）消息不计入当日，扫描失败不推进游标', async t => {
  const dir = tmpdir(t, 'dt-today-');
  const yesterday = new Date(2026, 9, 14, 23, 59, 0).getTime();
  const dws = fakeDws([page([
    { cid: 'cid-cust', title: '【客】示例客户丙动力百炼沟通群', messages: [{ id: 'y1', sender: '王文涛', t: yesterday }, { id: 'm1', sender: '示例用户', t: at(9, 0) }] }
  ])]);
  const r = await run({ dataDir: dir, dwsCall: dws.call });
  assert.equal(r.view.stats.messages, 1, '昨日消息不计入');
  assert.equal(r.view.conversations[0].firstMsgAt, fmt(at(9, 0)));

  /* 失败轮：游标留在原地，下一轮从同一起点重扫（当日计数不留空洞） */
  const cursorBefore = JSON.parse(fs.readFileSync(path.join(dir, 'dingtalk-today.state.json'), 'utf8')).cursorMs;
  const bad = fakeDws([{ ok: false, code: 'rate_limit', message: 'RATE_LIMIT_ERROR' }]);
  const r2 = await subject.runOnce({ dataDir: dir, now: () => NOW + 300000, context: context(), dwsCall: bad.call });
  assert.equal(r2.ok, false);
  assert.equal(r2.view.scan.status, 'error');
  assert.match(r2.view.scan.lastError, /RATE_LIMIT/);
  const stateAfter = JSON.parse(fs.readFileSync(path.join(dir, 'dingtalk-today.state.json'), 'utf8'));
  assert.equal(stateAfter.cursorMs, cursorBefore, '失败不推进游标');
  assert.equal(stateAfter.counters.counted, 1, '失败轮不改动已有计数');
});

test('跨日：当日口径整体重置，旧日明细不并入', async t => {
  const dir = tmpdir(t, 'dt-today-');
  await run({ dataDir: dir, dwsCall: fakeDws([page([
    { cid: 'cid-cust', title: '【客】示例客户丙动力百炼沟通群', messages: [{ id: 'm1', sender: '王文涛', t: at(13, 0) }] }
  ])]).call });

  const nextDay = new Date(2026, 9, 16, 8, 0, 0).getTime();
  const dws = fakeDws([page([
    { cid: 'cid-cust', title: '【客】示例客户丙动力百炼沟通群', messages: [{ id: 'n1', sender: '示例用户', t: new Date(2026, 9, 16, 7, 50).getTime() }] }
  ])]);
  const r = await subject.runOnce({ dataDir: dir, now: () => nextDay, context: context(), dwsCall: dws.call });
  assert.equal(r.view.day, '2026-10-16');
  assert.equal(r.view.stats.messages, 1, '只算新当日的消息');
  assert.equal(windowOf(dws.calls[0]).start, subject.fmtTime(new Date(2026, 9, 16, 0, 0, 0).getTime()), '跨日窗口从新当日 00:00 起');
  assert.equal(r.view.stats.otherGroups, 0, '旧日「未列入」计数一并重置');
});

test('群台账刷新后下一轮即生效（上下文缓存按 mtime 失效，不等 TTL）', async t => {
  const dir = tmpdir(t, 'dt-today-');
  const ledgerFile = path.join(dir, 'dingtalk.json');
  const writeLedger = (groups, mtimeMs) => {
    fs.writeFileSync(ledgerFile, JSON.stringify({ groups }));
    const d = new Date(mtimeMs);
    fs.utimesSync(ledgerFile, d, d);
  };
  writeLedger([{ id: 'cid-x', name: '某新群', custKeys: [], customerStatus: 'pending' }], Date.parse('2026-10-15T01:00:00Z'));

  /* 客户名单与 watch 注入，群台账走磁盘（loadContext 的 groupIndex 分支） */
  const base = {
    dataDir: dir,
    customers: context().customers,
    watch: { btes: [], bteGroupKeywords: ['BTE'], extraKeywords: [] }
  };
  const mk = (id, t) => fakeDws([page([{ cid: 'cid-x', title: '某新群', messages: [{ id, sender: '客户A', t }] }])]);

  const r1 = await subject.runOnce(Object.assign({}, base, { now: () => NOW, dwsCall: mk('a1', at(9, 0)).call }));
  assert.equal(r1.view.stats.groups, 0, '台账里还是 pending → 不列入');
  assert.equal(r1.view.stats.otherGroups, 1);

  /* refresh 跑完：同一 CID 变成已关联客户，mtime 前移 */
  writeLedger([{ id: 'cid-x', name: '某新群', custKeys: ['示例客户丙动力'], customerStatus: 'matched' }], Date.parse('2026-10-15T06:10:00Z'));
  const r2 = await subject.runOnce(Object.assign({}, base, { now: () => NOW + 90000, dwsCall: mk('a2', at(14, 31)).call }));
  assert.equal(r2.view.stats.groups, 1, '台账刷新后立即按新口径归类');
  assert.deepEqual(r2.view.conversations[0].custKeys, ['示例客户丙动力']);
  assert.equal(r2.view.source.groupLedgerAt, null, '台账无 _fetchedAt 时如实为 null');
});

test('翻页触顶如实标 truncated，不假装完整', async t => {
  const dir = tmpdir(t, 'dt-today-');
  const dws = fakeDws((args, i) => page([
    { cid: 'cid-cust', title: '【客】示例客户丙动力百炼沟通群', messages: [{ id: 'm' + i, sender: '王文涛', t: at(10, 0) }] }
  ], true, 'cursor-' + i));
  /* 本用例只测主通道翻页上限：关 @我 通道与深链解析，否则它们复用同一假 dws 会干扰请求计数 */
  const r = await run({ dataDir: dir, dwsCall: dws.call, maxPages: 3, mentions: false, deepLinks: false });
  assert.equal(r.view.scan.truncated, true);
  assert.equal(r.view.scan.status, 'truncated');
  assert.match(r.view.scan.lastError, /翻页触顶/);
  assert.equal(dws.calls.length, 3, '按 maxPages 停');
});

test('「与我有关」：内部群经 list-mentions 提升进列表并标 partial（只纳入 @我 消息）', async t => {
  const dir = tmpdir(t, 'dt-today-');
  const main = fakeDws([page([
    { cid: 'cid-cust', title: '【客】示例客户丙动力百炼沟通群', messages: [{ id: 'm1', sender: '王文涛', t: at(10, 0) }] },
    { cid: 'cid-int', title: '研发周会群', messages: [{ id: 'm2', sender: '同事甲', t: at(10, 5) }] }
  ])]);
  const mentions = fakeDws([page([
    { cid: 'cid-int', title: '研发周会群', messages: [
      { id: 'm3', sender: '同事甲', t: at(10, 10), content: '@示例用户 请帮忙确认下周排期' }
    ] }
  ])]);
  const ctx = context({ me: { names: ['示例用户'], ids: [] } });
  const r = await subject.runOnce({
    dataDir: dir, now: () => NOW, context: ctx, dwsCall: main.call, dwsMentionCall: mentions.call
  });
  const v = r.view;
  assert.equal(v.stats.groups, 2, '内部群因 @我 进列表');
  assert.equal(v.stats.otherGroups, 0, '提升后不再计入「未列入」');
  assert.equal(v.stats.promoted, 1);
  assert.equal(v.stats.partialConvs, 1);
  const intConv = v.conversations.filter(c => c.name === '研发周会群')[0];
  assert.equal(intConv.partial, true, '只因 @我 进列表：计数口径是该会话的 @我 消息，不是全量');
  assert.equal(intConv.msgCount, 1, '非 @我 消息不并入 partial 会话');
  assert.equal(intConv.atMeCount, 1);
  assert.equal(intConv.tasks.length, 1);
  assert.equal(intConv.tasks[0].atMe, true, '@我 恒 +3 分直达候选阈值');
  assert.match(intConv.tasks[0].title, /排期/);
  assert.equal(v.scan.mentions.status, 'ok');
  assert.equal(v.scan.mentions.promoted, 1);
});

test('未回复口径：最后一条不是我发的即红点；我发言后清零，他人再发重新累积', async t => {
  const dir = tmpdir(t, 'dt-today-');
  const ctx = context({ me: { names: ['示例用户'], ids: [] } });
  const custPage = msgs => fakeDws([page([{ cid: 'cid-cust', title: '【客】示例客户丙动力百炼沟通群', messages: msgs }])]);

  const r1 = await subject.runOnce({
    dataDir: dir, now: () => NOW, context: ctx, mentions: false,
    dwsCall: custPage([{ id: 'm1', sender: '王文涛', t: at(13, 0) }]).call
  });
  let c = r1.view.conversations[0];
  assert.equal(c.unreplied, true);
  assert.equal(c.unrepliedCount, 1);
  assert.equal(c.unrepliedSince, fmt(at(13, 0)));
  assert.equal(c.lastSender, '王文涛');
  assert.equal(r1.view.stats.unreplied, 1);
  assert.equal(r1.view.stats.unrepliedGroups, 1);

  const r2 = await subject.runOnce({
    dataDir: dir, now: () => NOW + 60000, context: ctx, mentions: false,
    dwsCall: custPage([{ id: 'm1', sender: '王文涛', t: at(13, 0) }, { id: 'm2', sender: '示例用户', t: at(13, 30) }]).call
  });
  c = r2.view.conversations[0];
  assert.equal(c.unreplied, false, '我发言即清零');
  assert.equal(c.unrepliedCount, 0);
  assert.equal(c.myLastMsgAt, fmt(at(13, 30)));
  assert.equal(r2.view.stats.unreplied, 0);

  const r3 = await subject.runOnce({
    dataDir: dir, now: () => NOW + 120000, context: ctx, mentions: false,
    dwsCall: custPage([{ id: 'm2', sender: '示例用户', t: at(13, 30) }, { id: 'm3', sender: '王文涛', t: at(13, 40) }]).call
  });
  c = r3.view.conversations[0];
  assert.equal(c.unreplied, true);
  assert.equal(c.unrepliedCount, 1);
  assert.equal(c.unrepliedSince, fmt(at(13, 40)), '等待时长从我最后发言后的最早一条算起');

  /* 同秒并列（同一轮里我的回复与他人的追问同 createTime，末条为他人）：无等待时长可依，不作为未回复 */
  const r4 = await subject.runOnce({
    dataDir: dir, now: () => NOW + 180000, context: ctx, mentions: false,
    dwsCall: custPage([{ id: 'm5', sender: '示例用户', t: at(13, 40) }, { id: 'm6', sender: '王文涛', t: at(13, 40) }]).call
  });
  c = r4.view.conversations[0];
  assert.equal(c.unreplied, false, '同秒并列不算未回复');
  assert.equal(c.unrepliedCount, 0);
  assert.equal(c.unrepliedSinceMs, null);
  assert.equal(c.lastSender, '王文涛', '末条发言人如实保留');
  assert.equal(r4.view.stats.unreplied, 0);
});

test('@我 通道失败不影响主通道，两通道游标独立', async t => {
  const dir = tmpdir(t, 'dt-today-');
  const main = fakeDws([page([
    { cid: 'cid-cust', title: '【客】示例客户丙动力百炼沟通群', messages: [{ id: 'm1', sender: '王文涛', t: at(10, 0) }] }
  ])]);
  const bad = fakeDws([{ ok: false, code: 'rate_limit', message: 'RATE_LIMIT_ERROR' }]);
  const ctx = context({ me: { names: ['示例用户'], ids: [] } });
  const r = await subject.runOnce({ dataDir: dir, now: () => NOW, context: ctx, dwsCall: main.call, dwsMentionCall: bad.call });
  assert.equal(r.ok, true, '主通道成功即成功');
  assert.equal(r.view.scan.status, 'ok');
  assert.equal(r.view.scan.mentions.status, 'error');
  assert.match(r.view.scan.mentions.lastError, /RATE_LIMIT/);
  const st = JSON.parse(fs.readFileSync(path.join(dir, 'dingtalk-today.state.json'), 'utf8'));
  assert.equal(st.cursorMs, NOW, '主游标推进');
  assert.equal(st.cursorMentionMs, DAY_START, '@我 游标留在原地，下一轮重扫不漏');
});

test('消息中心：任务候选即推、超时未回复每会话每日一次、单轮批次上限不刷屏', async t => {
  const dir = tmpdir(t, 'dt-today-');
  const ctx = context({ me: { names: ['示例用户'], ids: [] } });
  const sent = [];
  const enqueue = p => { sent.push(p); return { ok: true }; };
  const custPage = () => fakeDws([page([
    { cid: 'cid-cust', title: '【客】示例客户丙动力百炼沟通群', messages: [
      { id: 'm1', sender: '王文涛', t: at(13, 0), content: '@示例用户 请帮忙确认 MaaS 报价，本周五前' }
    ] }
  ])]);
  const base = { dataDir: dir, context: ctx, mentions: false, enqueue, unrepliedNotifyMin: 0, maxNotifyPerRun: 1 };

  const r1 = await subject.runOnce(Object.assign({}, base, { now: () => NOW, dwsCall: custPage().call }));
  assert.equal(r1.notify.enqueued, 1, '单轮只入队 1 条（批次上限）');
  assert.equal(r1.notify.enqueued + r1.notify.pending, 2, '任务 + 未回复都在待推队列，余量不静默丢弃');
  const r2 = await subject.runOnce(Object.assign({}, base, { now: () => NOW + 90000, dwsCall: custPage().call }));
  assert.equal(r2.notify.enqueued, 1, '上一轮余量下一轮消化');
  const r3 = await subject.runOnce(Object.assign({}, base, { now: () => NOW + 180000, dwsCall: custPage().call }));
  assert.equal(r3.notify.enqueued, 0, '指纹已记，不重复推送');
  assert.equal(sent.length, 2);

  for (const p of sent) {
    assert.match(p.id, /^[A-Za-z0-9:_\-.]{1,120}$/, '消息中心 ID 约束');
    assert.equal(p.kind, 'dingtalk');
    assert.equal(p.link, 'dingtalk.html', '落盘只存页面兜底 link：客户端深链由桥应答时现查附加，数值 cid 不进收件箱');
    assert.ok(p.title && p.summary && p.source && p.at);
    assert.equal(/cid-cust/.test(p.id), false, 'CID 不原文进消息中心 ID');
    assert.equal(/正文不得外泄/.test(JSON.stringify(p)), false, '推送不带消息正文');
  }
  assert.ok(sent.some(p => /^dt-task-/.test(p.id) && p.source === '钉钉·与我有关'));
  assert.ok(sent.some(p => /^dt-unreplied-/.test(p.id) && /待回复/.test(p.title) && p.source === '钉钉·未回复'));
});

/* 消息明细里钉钉条目的「打开」要直落阿里钉该会话：深链不写进收件箱，桥应答时按通知 id 现查。
 * 反查两条路——任务 id / 当日未回复查当日快照；跨日未回复靠 state.deepLinks（数值 cid 永久稳定）。 */
test('消息中心深链反查：任务 id 与未回复指纹（含跨日）→ 客户端深链；形状不合法一律不发', t => {
  const dir = tmpdir(t, 'dt-notifylink-');
  const GROUP = 'dingtalk://dingtalkclient/page/conversation?cid=77105792335';
  const PAIR = 'dingtalk://dingtalkclient/page/conversation?cid=211612690:5765698043';
  const SINGLE = 'dingtalk://dingtalkclient/page/singleconversation?uid=11369744';
  assert.equal(subject.convLinkOf(GROUP), GROUP, '群聊数值 cid 放行');
  assert.equal(subject.convLinkOf(PAIR), PAIR, '单聊 uid 对放行');
  assert.equal(subject.convLinkOf(SINGLE), SINGLE, 'singleconversation 路由放行');
  assert.equal(subject.convLinkOf('dingtalk://dingtalkclient/page/link?url=https%3A%2F%2Fx'), '', '非会话路由不发');
  assert.equal(subject.convLinkOf('dingtalk://dingtalkclient/page/conversation?cid=cidXX=='), '', 'openConversationId 直塞不发');
  assert.equal(subject.convLinkOf('javascript:alert(1)'), '');

  fs.writeFileSync(path.join(dir, 'dingtalk-today.json'), JSON.stringify({
    day: '2026-10-19',
    conversations: [
      { id: 'cid-today', link: GROUP, tasks: [{ id: 'dtt-a1' }, { id: 'dtt-a2' }] },
      { id: 'cid-nolink', link: '', tasks: [{ id: 'dtt-b1' }] },
      { id: 'cid-bad', link: 'dingtalk://dingtalkclient/page/link?url=https%3A%2F%2Fx', tasks: [{ id: 'dtt-c1' }] }
    ]
  }));
  fs.writeFileSync(path.join(dir, 'dingtalk-today.state.json'), JSON.stringify({
    deepLinks: {
      'cid-old': { link: SINGLE, at: '2026-10-15T00:00:00.000Z' },
      'cid-junk': { link: 'javascript:alert(1)' }
    }
  }));

  const idx = subject.notifyLinkIndex(dir);
  const fp = cid => subject.convFingerprint(cid);
  assert.equal(subject.notifyLinkOf(idx, 'dt-task-dtt-a1'), GROUP, '当日任务反查到会话深链');
  assert.equal(subject.notifyLinkOf(idx, 'dt-task-dtt-a2'), GROUP);
  assert.equal(subject.notifyLinkOf(idx, 'dt-unreplied-' + fp('cid-today') + '-2026-10-19'), GROUP, '当日未回复按 id 直命中');
  assert.equal(subject.notifyLinkOf(idx, 'dt-unreplied-' + fp('cid-old') + '-2026-10-15'), SINGLE, '跨日未回复靠深链缓存的指纹命中');
  assert.equal(subject.notifyLinkOf(idx, 'dt-task-dtt-b1'), '', '会话没解析出深链就不发（页面退回站内钉钉页）');
  assert.equal(subject.notifyLinkOf(idx, 'dt-task-dtt-c1'), '', '非会话路由的 link 不发');
  assert.equal(subject.notifyLinkOf(idx, 'dt-unreplied-' + fp('cid-junk') + '-2026-10-19'), '', '缓存里的非法串不发');
  assert.equal(subject.notifyLinkOf(idx, 'dt-0123456789abcdef0123'), '', 'realtime 候选族无从反查，退回页面链接');
  assert.equal(subject.notifyLinkOf(idx, ''), '');
  assert.equal(subject.notifyLinkOf(null, 'dt-task-dtt-a1'), '');
  /* convId 与深链同源：深链没解析出来也要能反查，用于消息明细关联回待回复候选 */
  assert.equal(subject.notifyConvOf(idx, 'dt-task-dtt-a1'), 'cid-today');
  assert.equal(subject.notifyConvOf(idx, 'dt-unreplied-' + fp('cid-today') + '-2026-10-19'), 'cid-today');
  assert.equal(subject.notifyConvOf(idx, 'dt-task-dtt-b1'), 'cid-nolink', '没深链也要给 convId');
  assert.equal(subject.notifyConvOf(idx, 'dt-unreplied-' + fp('cid-old') + '-2026-10-15'), 'cid-old', '跨日靠指纹缓存');
  assert.equal(subject.notifyConvOf(idx, 'dt-0123456789abcdef0123'), '');
  assert.equal(subject.notifyConvOf(idx, ''), '');
  assert.equal(subject.notifyConvOf(null, 'dt-task-dtt-a1'), '');
  assert.deepEqual(subject.notifyLinkIndex(tmpdir(t, 'dt-notifylink-empty-')), { byId: {}, byFp: {}, byIdConv: {}, byFpConv: {} },
    '快照还没生成也不炸（桥照常应答，条目退回页面链接）');
});

test('隐私与权限：产物不含消息正文；消息 ID 不进页面、CID 仅以深链所需级别进页面；文件 0600', async t => {
  const dir = tmpdir(t, 'dt-today-');
  await run({ dataDir: dir, dwsCall: fakeDws([page([
    { cid: 'cid-cust', title: '【客】示例客户丙动力百炼沟通群', messages: [{ id: 'm1', sender: '王文涛', t: at(13, 0) }] }
  ])]).call });

  const published = ['dingtalk-today.json', 'dingtalk-today.js'].map(f => path.join(dir, f));
  for (const f of published.concat(path.join(dir, 'dingtalk-today.state.json'))) {
    const raw = fs.readFileSync(f, 'utf8');
    assert.equal(raw.includes('正文不得外泄'), false, path.basename(f) + ' 落了消息正文');
    assert.equal(/"content"/.test(raw), false, path.basename(f) + ' 含 content 字段');
    assert.equal((fs.statSync(f).mode & 0o777), 0o600, path.basename(f) + ' 权限应 0600');
  }
  for (const f of published) {
    const raw = fs.readFileSync(f, 'utf8');
    /* CID 进页面只为拼钉钉深链（与 data/dingtalk.js conversations[].id 同暴露级别）；消息 ID 仍禁入 */
    assert.ok(raw.includes('cid-cust'), path.basename(f) + ' 应带会话 CID（深链需要）');
    assert.equal(raw.includes('m1'), false, path.basename(f) + ' 不应带去重消息 ID');
  }
  const v = JSON.parse(fs.readFileSync(path.join(dir, 'dingtalk-today.json'), 'utf8'));
  assert.equal(v.conversations[0].id, 'cid-cust', '发布视图带 CID 供页面拼深链');
  const js = fs.readFileSync(path.join(dir, 'dingtalk-today.js'), 'utf8');
  assert.match(js, /^window\.__DINGTALK_TODAY__ = \{/);
});

test('隐私边界：任务候选只落脱敏且 ≤taskSummaryLimit 的短摘要；非候选正文与超长正文不进任何产物', async t => {
  const dir = tmpdir(t, 'dt-today-');
  const SECRET = 'supersecret-token-value-9f2c';
  const longTail = '后续进展请同步到群里讨论。'.repeat(40); /* 远超 400 字清洗上限 */
  const noise = '今天天气不错回头再聊别的事';               /* 非候选：无请求信号、非 @我、非我本人 */
  const ctx = context({ me: { names: ['示例用户'], ids: [] } });
  await subject.runOnce({
    now: () => NOW, context: ctx, dataDir: dir,
    dwsCall: fakeDws([page([
      { cid: 'cid-cust', title: '【客】示例客户丙动力百炼沟通群', messages: [
        { id: 'm1', sender: '王文涛', t: at(13, 0), content: '@示例用户 请帮忙确认 MaaS 报价，本周五前 token=' + SECRET + ' https://example.com/secret-path ' + longTail },
        { id: 'm2', sender: '实习生小张', t: at(13, 5), content: noise }
      ] }
    ])]).call
  });

  const files = ['dingtalk-today.json', 'dingtalk-today.js', 'dingtalk-today.state.json']
    .map(f => [f, fs.readFileSync(path.join(dir, f), 'utf8')]);
  for (const [name, raw] of files) {
    assert.equal(raw.includes(SECRET), false, name + ' 落了未脱敏敏感值');
    assert.equal(raw.includes('secret-path'), false, name + ' 落了链接');
    assert.equal(raw.includes(longTail), false, name + ' 落了超长正文（超出清洗上限即截断，不得原样留存）');
    assert.equal(raw.includes(noise), false, name + ' 落了非候选消息正文');
  }
  /* 候选摘要：有界 + 脱敏；发布与 state 同值（页面/AI 表格/消息中心消费同一字符串） */
  const pub = JSON.parse(files[0][1]);
  const tasks = pub.conversations[0].tasks;
  assert.equal(tasks.length, 1, '非候选不得产出任务');
  const summary = tasks[0].summary;
  assert.ok(summary.length <= subject.DEFAULTS.taskSummaryLimit, '摘要超上限');
  assert.ok(summary.length < longTail.length, '长正文必须被截断');
  /* cleanScalar 先把敏感值换成 [已脱敏]，其后的 PLACEHOLDER_RE 连标记一起剥掉：
   * 最终形态是「值整体消失」而非留标记——不得残留键名或值片段 */
  assert.equal(summary.includes(SECRET), false, '摘要残留敏感值');
  assert.equal(summary.includes('token='), false, '摘要残留敏感键');
  const state = JSON.parse(files[2][1]);
  assert.equal(state.convs['cid-cust'].tasks[0].summary, summary, 'state 与发布视图摘要同值');
});

test('护栏：gitignore 覆盖三个产物、example 形状与产物一致、页面已接线', () => {
  const ignore = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
  /* data/ 白名单模式：今日三产物与 tmp 通配统一由 /data/* 覆盖（模板 *.example 放行） */
  assert.match(ignore, /^\/data\/\*$/m, '.gitignore 缺 data/ 白名单');
  assert.match(ignore, /^!\/data\/\*\.example$/m, '.gitignore 缺模板放行');

  const example = JSON.parse(fs.readFileSync(path.join(root, 'data', 'dingtalk-today.json.example'), 'utf8'));
  const shape = o => Object.keys(o).sort().join(',');
  assert.equal(shape(example.stats), shape(subject.view(subject.emptyState('2026-10-15', DAY_START), subject.DEFAULTS).stats));
  assert.equal(shape(example.scan), shape(subject.view(subject.emptyState('2026-10-15', DAY_START), subject.DEFAULTS).scan));
  assert.equal(shape(example.source), shape(subject.view(subject.emptyState('2026-10-15', DAY_START), subject.DEFAULTS).source));
  assert.equal(example.conversations.length, 0);

  const html = fs.readFileSync(path.join(root, 'pages', 'dingtalk.html'), 'utf8');
  assert.ok(html.includes('../data/dingtalk-today.js'), 'dingtalk.html 未引入当日快照');
  assert.ok(html.includes('__DINGTALK_TODAY_ERR__'), 'dingtalk.html 缺加载失败兜底标记');
  assert.ok(html.includes('dt-today-body'), 'dingtalk.html 缺今日活跃表格挂载点');

  const pageJs = fs.readFileSync(path.join(root, 'assets', 'pages', 'dingtalk.js'), 'utf8');
  assert.ok(pageJs.includes("addEventListener('today-active'"), '页面未接 today-active SSE');
  assert.ok(pageJs.includes('dingtalkConvUrl(c.link)'), '会话名深链消费快照 link 字段（数值 cid 由扫描器反查）');
  assert.ok(pageJs.includes('(conversation|singleconversation)'), '深链形状白名单同时覆盖群/单聊路由');
  assert.ok(pageJs.includes('renderToday'), '页面缺 renderToday');
  assert.ok(pageJs.includes('reloadSnapshot'), '页面缺快照重读（避免整页刷新）');

  /* 数值 cid 深链在扫描器侧生成：路由模板与 applink 解析都在 tools 侧，页面不拼链 */
  const toolJs = fs.readFileSync(path.join(root, 'tools', 'fetch', 'dingtalk_today.js'), 'utf8');
  assert.ok(toolJs.includes("'dingtalk://dingtalkclient/page/conversation?cid='"), '扫描器缺数值 cid 路由模板');
  assert.ok(toolJs.includes('applinkCidOf'), '扫描器缺 applink cid 解析');

  /* 用户空间隔离：个人产物登记在 EXTRA_FILES（切换用户时归档/移除，不铺占位） */
  const userspace = fs.readFileSync(path.join(root, 'scripts', 'lib', 'userspace.js'), 'utf8');
  for (const f of ['dingtalk-today.js', 'dingtalk-today.json', 'dingtalk-today.state.json']) {
    assert.ok(userspace.includes("path.join('data', '" + f + "')"), 'userspace EXTRA_FILES 缺 ' + f);
  }
});

/* ---------------- 会话深链：openConversationId → 客户端数值 cid ----------------
 * 客户端 scheme 只认数值 ID，openConversationId 直塞报「会话不存在」；数值 ID 由
 * aisearch enterprise（im）反查，结果项 openConversationId 精确对回后才取 applink cid。 */
test('深链解析：openConversationId 精确对回才发链接，群/单聊 cid 形状都放行；失败按退避重试，命中跨轮与跨日缓存', async t => {
  assert.equal(subject.applinkCidOf('https://applink.dingtalk.com/page/conversation?cid=77105792335&msgId=1'), '77105792335');
  assert.equal(subject.applinkCidOf('https://applink.dingtalk.com/page/conversation?cid=211612690:5765698043&msgId=2'), '211612690:5765698043');
  assert.equal(subject.applinkCidOf('https://applink.dingtalk.com/page/conversation?cid=cidXX=='), '', '非数值 cid 不取');
  assert.equal(subject.applinkCidOf(''), '');

  const dir = tmpdir(t, 'dt-deeplink-');
  const imPage = (cid, urlCid) => ({
    ok: true,
    json: { result: [{ sourceType: 'im', openConversationId: cid, url: 'https://applink.dingtalk.com/page/conversation?cid=' + urlCid }] }
  });
  /* 主通道一页带两个已列入会话；im 搜索按 --queries 里的会话名返回不同命中：
   * 群名精确命中；单聊名搜不到本会话（返回别人的会话）→ 不发链接 */
  const main = fakeDws(args => {
    if (args[0] === 'aisearch') {
      const q = args[args.indexOf('--queries') + 1];
      if (q === '【客】示例客户丙动力百炼沟通群') return Promise.resolve(imPage('cid-cust', '77105792335'));
      return Promise.resolve(imPage('cid-别的会话', '123'));
    }
    return Promise.resolve(page([
      { cid: 'cid-cust', title: '【客】示例客户丙动力百炼沟通群', messages: [{ id: 'm1', sender: '王文涛', t: at(13, 41) }] },
      { cid: 'cid-bte', title: '张蓬飞', single: true, messages: [{ id: 's1', sender: '张蓬飞', t: at(12, 3) }] }
    ]));
  });
  const r1 = await run({ dataDir: dir, dwsCall: main.call, mentions: false, maxDeepLinksPerRun: 6 });
  const group = r1.view.conversations.filter(c => !c.single)[0];
  const single = r1.view.conversations.filter(c => c.single)[0];
  assert.equal(group.link, 'dingtalk://dingtalkclient/page/conversation?cid=77105792335', '群聊命中发数值 cid 深链');
  assert.equal(single.link, '', '搜不到本会话（openConversationId 对不回）不发链接');
  assert.equal(r1.deepLinks.resolved, 1);
  assert.equal(r1.view.scan.deepLinks.resolved, 1);
  assert.equal(r1.view.scan.deepLinks.missing, 1);

  /* 同轮不重复解析：已命中的直接用缓存，未命中的在退避窗口内不重试 */
  const calls2 = [];
  const main2 = fakeDws(args => {
    calls2.push(args);
    if (args[0] === 'aisearch') return Promise.resolve(imPage('cid-别的会话', '123'));
    return Promise.resolve(page([]));
  });
  await run({ dataDir: dir, dwsCall: main2.call, mentions: false, maxDeepLinksPerRun: 6 });
  assert.equal(calls2.filter(a => a[0] === 'aisearch').length, 0, '退避窗口内不重试未命中的会话');

  /* 超过退避窗口重试成功 */
  const main3 = fakeDws(args => {
    if (args[0] === 'aisearch') {
      const q = args[args.indexOf('--queries') + 1];
      if (q === '张蓬飞') return Promise.resolve(imPage('cid-bte', '211612690:5765698043'));
      return Promise.resolve(imPage('cid-别的会话', '123'));
    }
    return Promise.resolve(page([]));
  });
  const r3 = await run({
    dataDir: dir, dwsCall: main3.call, mentions: false, maxDeepLinksPerRun: 6,
    deepLinkRetryMs: 1, now: () => NOW + 60 * 60 * 1000
  });
  assert.equal(r3.view.conversations.filter(c => c.single)[0].link,
    'dingtalk://dingtalkclient/page/conversation?cid=211612690:5765698043', '单聊命中发 uid 对深链');
  assert.equal(r3.view.conversations.filter(c => !c.single)[0].link,
    'dingtalk://dingtalkclient/page/conversation?cid=77105792335', '已命中链接缓存复用');

  /* 跨日：当日口径重置但深链缓存带过去 */
  const nextDay = () => new Date(2026, 9, 16, 9, 5, 0).getTime();
  const main4 = fakeDws(args => Promise.resolve(args[0] === 'aisearch'
    ? imPage('cid-别的会话', '123')
    : page([{ cid: 'cid-cust', title: '【客】示例客户丙动力百炼沟通群', messages: [{ id: 'd1', sender: '王文涛', t: nextDay() - 60000 }] }])));
  const r4 = await run({ dataDir: dir, dwsCall: main4.call, mentions: false, deepLinkRetryMs: 1, now: nextDay });
  assert.equal(r4.view.day, '2026-10-16');
  assert.equal(r4.view.conversations[0].link, 'dingtalk://dingtalkclient/page/conversation?cid=77105792335', '跨日缓存命中，不再反查');
  assert.equal(main4.calls.filter(a => a[0] === 'aisearch').length, 0);
});

test('深链兜底：im 索引查不到的单聊按姓名搜人，唯一精确同名才发 singleconversation 链接', async t => {
  assert.equal(subject.personNameOf({ meta: { name: '邓少伟' }, author: 'x' }), '邓少伟');
  assert.equal(subject.personNameOf({ author: '张伟' }), '张伟');
  assert.equal(subject.singleLinkOf('dingtalk://dingtalkclient/page/singleconversation?uid=11369744'),
    'dingtalk://dingtalkclient/page/singleconversation?uid=11369744');
  assert.equal(subject.singleLinkOf('dingtalk://dingtalkclient/page/singleconversation?uid=abc'), '', 'uid 非数字不取');
  assert.equal(subject.singleLinkOf('https://evil.example/singleconversation?uid=1'), '', '非客户端 scheme 不取');

  const dir = tmpdir(t, 'dt-deeplink-person-');
  const person = (name, uid) => ({ sourceType: 'person', meta: { name }, author: name,
    url: 'dingtalk://dingtalkclient/page/singleconversation?uid=' + uid });
  /* im 搜索（enterprise）一律空——正是「索引里查不到该人」的场景；person 按 --keyword 分别返回 */
  const main = fakeDws(args => {
    if (args[0] === 'aisearch' && args[1] === 'person') {
      const q = args[args.indexOf('--keyword') + 1];
      if (q === '邓少伟') return Promise.resolve({ ok: true, json: { result: [person('邓少伟', '11369744')] } });
      if (q === '张伟') return Promise.resolve({
        ok: true,
        json: { result: [person('张伟', '111'), person('张伟', '222'), person('路人甲', '333')] }
      });
      return Promise.resolve({ ok: true, json: { result: [] } });
    }
    if (args[0] === 'aisearch') return Promise.resolve({ ok: true, json: { result: [] } });
    return Promise.resolve(page([
      { cid: 'cid-a', title: '邓少伟', single: true, messages: [{ id: 'p1', sender: '邓少伟', t: at(11, 2) }] },
      { cid: 'cid-b', title: '张伟', single: true, messages: [{ id: 'p2', sender: '张伟', t: at(10, 2) }] }
    ]));
  });
  const r = await run({
    dataDir: dir, dwsCall: main.call, mentions: false, maxDeepLinksPerRun: 6,
    context: context({ bteNames: ['邓少伟', '张伟'] })
  });
  const byName = {};
  for (const c of r.view.conversations) byName[c.name] = c.link;
  assert.equal(byName['邓少伟'], 'dingtalk://dingtalkclient/page/singleconversation?uid=11369744',
    'im 索引空时唯一精确同名兜底命中');
  assert.equal(byName['张伟'], '', '两人同名不猜，不发链接');
  /* 群聊不走去兜底：im 空结果后不该有 person 调用（本用例两条都是单聊，person 调用恰两次） */
  assert.equal(main.calls.filter(a => a[0] === 'aisearch' && a[1] === 'person').length, 2);
});

/* ---------------- 页面渲染：未回复红点 / 任务清单展开 / v1 快照降级 ----------------
 * vm 沙箱模拟 DOM（与 dingtalk_realtime_todo.test.js 同款）：只测 renderToday 的产出 HTML 与
 * 展开态持久性，不测浏览器行为。任务字段全部用恶意负载，同时验证逐字段转义。 */
function todaySnapshot(over) {
  const NOW = Date.now();
  const d = new Date(NOW);
  const day = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const mins = m => new Date(NOW - m * 60000).toISOString();
  const base = {
    version: 2,
    day,
    updatedAt: mins(1),
    me: { names: ['我'], idsLearned: 1 },
    source: { kind: 'x', cadence: 'x', coveredFrom: mins(870), coveredTo: mins(1), overlapSec: 120, maxPages: 40, taskMinScore: 3, unrepliedNotifyMin: 30, groupLedgerAt: null },
    scan: { runs: 3, lastRunAt: mins(1), lastOkAt: mins(1), status: 'ok', lastError: null, pages: 1, messages: 3, truncated: false, duplicates: 0 },
    stats: {
      conversations: 2, groups: 2, singles: 0, customers: 1, messages: 3, bteSingles: 0,
      partialConvs: 1, atMeConvs: 1, atMe: 1, unreplied: 1, unrepliedGroups: 1, unrepliedSingles: 0,
      tasks: 1, tasksHigh: 1, tasksMedium: 0, tasksTruncated: false,
      otherGroups: 0, otherSingles: 0, otherCapped: false, promoted: 0, duplicates: 0
    },
    conversations: [
      {
        id: 'cid-cust', name: '【客】示例客户丙动力百炼沟通群', single: false, custKeys: ['示例客户丙动力'],
        customerStatus: 'matched', bte: false, btePersons: [], msgCount: 3,
        senders: [{ name: '王文涛', count: 2 }, { name: '我', count: 1 }],
        firstMsgAt: mins(90), firstMsgAtMs: NOW - 90 * 60000, lastMsgAt: mins(30), lastMsgAtMs: NOW - 30 * 60000,
        idsTruncated: false, unreplied: true, unrepliedCount: 2, unrepliedSince: mins(45), unrepliedSinceMs: NOW - 45 * 60000,
        myLastMsgAt: mins(60), lastSender: '王文涛', atMeCount: 1, partial: false, tasksTruncated: false,
        tasks: [{
          id: 'sha1abc', title: '<img src=x onerror="globalThis.__xss=1">原句', aiTitle: '确认示例客户丙百炼扩容额度',
          summary: '<script>globalThis.__xss=2</script>摘要', category: 'maas', priority: 'high', score: 6,
          reasons: ['<b>强请求</b>'], sender: '王<i>涛</i>', at: mins(29), atMs: NOW - 29 * 60000,
          atMe: true, dueHint: '今天 18:00', models: ['qwen-max']
        }]
      },
      {
        id: 'cid-plain', name: '内部摸鱼群', single: false, custKeys: [], customerStatus: 'pending',
        bte: false, btePersons: [], msgCount: 1, senders: [{ name: '雪雀', count: 1 }],
        firstMsgAt: mins(120), firstMsgAtMs: NOW - 120 * 60000, lastMsgAt: mins(100), lastMsgAtMs: NOW - 100 * 60000,
        idsTruncated: false, unreplied: false, unrepliedCount: 0, unrepliedSince: null, unrepliedSinceMs: null,
        myLastMsgAt: null, lastSender: '', atMeCount: 0, partial: true, tasksTruncated: false, tasks: []
      }
    ]
  };
  return Object.assign(base, over || {});
}
function renderEnv(snapshot) {
  const NOW = Date.now();
  const escapeHtml = value => String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const elements = new Map();
  const chipByConv = new Map();
  const makeElement = id => ({
    id,
    innerHTML: '',
    textContent: '',
    value: id === 'dt-today-filter' ? 'all' : '',
    addEventListener() {},
    querySelectorAll(selector) {
      if (id !== 'dt-today-body' || selector !== '.taskchip[data-conv]') return [];
      const out = [];
      const re = /<button type="button" class="taskchip[^"]*" data-conv="([^"]*)"/g;
      let m;
      while ((m = re.exec(this.innerHTML))) {
        if (!chipByConv.has(m[1])) chipByConv.set(m[1], { dataset: { conv: m[1] }, onclick: null });
        out.push(chipByConv.get(m[1]));
      }
      return out;
    }
  });
  const document = {
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, makeElement(id));
      return elements.get(id);
    }
  };
  const window = {
    __SA_TEST__: true,
    __DINGTALK_TODAY__: snapshot,
    SA: {
      esc: escapeHtml,
      boot(cb) { window.__boot = cb; },
      relAgeMs() { return { cls: 'ok', text: '刚刚' }; },
      openCust() {},
      CUST_META: {},
      /* 客户 chip 现在走原子组件；vm 沙箱只喂页面用到的契约 */
      atom: { custChip(key, o) { o = o || {}; return '<button class="cchip' + (o.cls ? ' ' + o.cls : '') + '" data-cust="' + escapeHtml(key) + '">' + escapeHtml(o.label || key) + '</button>'; } }
    }
  };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'assets', 'pages', 'dingtalk.js'), 'utf8'),
    { window, document, Date: class extends Date { static now() { return NOW; } } });
  return { window, elements, chipByConv, test: window.__DINGTALK_PAGE_TEST__ };
}
const chipOf = (env, conv) => env.chipByConv.get(conv);

test('页面渲染：未回复红点 + 任务 chip 展开（SSE 重渲染保留）+ 全文转义 + v1 快照降级', () => {
  const env = renderEnv(todaySnapshot());
  const get = id => env.elements.get(id);
  env.test.renderToday();
  let html = get('dt-today-body').innerHTML;

  /* 红点与提示：未回复条数 / 等待时长 / 最近发言人 */
  assert.match(html, /class="dot-red" title="未回复 2 条 · 等待 45 分钟（超 30 分钟推消息中心提醒）· 最近发言人 王文涛"/);
  assert.match(html, /<tr data-conv-id="cid-cust" class="row-unreplied">/);
  /* 未回复筛选与有任务筛选进选项 */
  const pageHtml = fs.readFileSync(path.join(root, 'pages', 'dingtalk.html'), 'utf8');
  assert.match(pageHtml, /<option value="unreplied">未回复<\/option>/);
  assert.match(pageHtml, /<option value="tasks">有任务<\/option>/);

  /* KPI：与我有关任务 / 未回复会话 只在 v2 快照出现 */
  const kpis = get('dt-today-kpis').innerHTML;
  assert.match(kpis, /与我有关任务/);
  assert.match(kpis, /未回复会话/);
  assert.match(kpis, /高 1 · 中 0/);

  /* 任务 chip：数量 + 高优先红样式；未展开时无任务行 */
  assert.match(html, /class="taskchip hot" data-conv="cid-cust" aria-expanded="false" title="展开\/收起该会话与我有关的任务">任务 1<\/button>/);
  assert.equal(html.includes('task-row'), false, '默认不展开');
  assert.match(html, /仅@我/, '只因 @我 进列表的内部会话有标注');

  /* 点击 chip → 展开任务清单；恶意字段逐字段转义 */
  chipOf(env, 'cid-cust').onclick();
  html = get('dt-today-body').innerHTML;
  assert.equal(html.includes('task-row'), true);
  assert.match(html, /确认示例客户丙百炼扩容额度/, 'AI 提炼标题优先展示');
  assert.match(html, /规则原句：&lt;img src=x onerror=&quot;globalThis\.__xss=1&quot;&gt;原句/);
  assert.match(html, /&lt;script&gt;globalThis\.__xss=2&lt;\/script&gt;摘要/);
  assert.match(html, /规则分 6/);
  assert.match(html, /qwen-max/);
  assert.match(html, /AI 提炼/);
  assert.equal(html.includes('<img src=x'), false, '任务字段未转义');
  assert.equal(html.includes('<script>'), false, '任务摘要未转义');
  assert.equal(html.includes('<i>涛</i>'), false, '发言人未转义');
  assert.match(html, /aria-expanded="true"/);

  /* SSE 局部重渲染（reloadSnapshot → renderToday）：展开态保留 */
  env.test.renderToday();
  assert.equal(get('dt-today-body').innerHTML.includes('task-row'), true, '重渲染后展开态丢失');

  /* 点击第二次 → 收起 */
  chipOf(env, 'cid-cust').onclick();
  assert.equal(get('dt-today-body').innerHTML.includes('task-row'), false);

  /* 有任务筛选：无任务会话被过滤 */
  get('dt-today-filter').value = 'tasks';
  env.test.renderToday();
  html = get('dt-today-body').innerHTML;
  assert.equal(html.includes('示例客户丙动力百炼沟通群'), true);
  assert.equal(html.includes('内部摸鱼群'), false);

  /* v1 快照（无 tasks/unreplied 字段、stats 无任务计数）：隐藏任务 KPI、无红点/chip；
   * 新筛选项给出「旧版口径」说明而不是「无匹配」 */
  env.window.__DINGTALK_TODAY__ = Object.assign(todaySnapshot(), {
    version: 1,
    stats: undefined,
    conversations: [{
      id: 'cid-cust', name: '【客】示例客户丙动力百炼沟通群', single: false, custKeys: ['示例客户丙动力'],
      customerStatus: 'matched', bte: false, btePersons: [], msgCount: 3,
      senders: [{ name: '王文涛', count: 3 }],
      firstMsgAt: '2026-10-15T06:00:00.000Z', firstMsgAtMs: Date.now() - 60 * 60000,
      lastMsgAt: '2026-10-15T06:30:00.000Z', lastMsgAtMs: Date.now() - 30 * 60000,
      idsTruncated: false
    }]
  });
  get('dt-today-filter').value = 'all';
  env.test.renderToday();
  html = get('dt-today-body').innerHTML;
  assert.equal(html.includes('dot-red'), false, 'v1 快照不应凭空出红点');
  assert.equal(html.includes('taskchip'), false);
  assert.equal(get('dt-today-kpis').innerHTML.includes('与我有关任务'), false, 'v1 快照不应显示任务 KPI');
  get('dt-today-filter').value = 'unreplied';
  env.test.renderToday();
  assert.match(get('dt-today-body').innerHTML, /旧版口径/, 'v1 快照下新筛选需给出升级提示');
  assert.equal(typeof env.window.__boot, 'function', 'boot 回调应挂进 S.boot');
});
