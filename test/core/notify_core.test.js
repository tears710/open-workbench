'use strict';
/* 消息中心核心（scripts/lib/notify/index.js）：规范化 / 配置校验 / 免打扰 / outbox 收件去重 /
 * 分发状态机（deps 注入，不触网）/ 已读 / 日报提醒判定。OW_ROOT 指向临时目录隔离落盘。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.join(__dirname, '..', '..');
const notify = require(path.join(root, 'scripts', 'lib', 'notify', 'index.js'));

function tmpRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-notify-'));
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'tools'), { recursive: true });
  return dir;
}
function outboxFiles(rootDir) {
  try { return fs.readdirSync(notify.outboxDir(rootDir)).filter(f => f.endsWith('.json')); }
  catch (e) { return []; }
}
const DEPS_OK = {
  dwsChat: async () => ({ ok: true }),
  aitableCreate: async () => ({ ok: true }),
  outboxToday: async () => ({ n: 0, items: [] })
};

/* ---------------- normalizeIncoming ---------------- */
test('normalizeIncoming 白名单：id 必填、kind 回落 test、link 只收站内页、字段截断', () => {
  assert.equal(notify.normalizeIncoming({ title: 'x' }), null, '缺 id');
  assert.equal(notify.normalizeIncoming({ id: 'a b', title: 'x' }), null, 'id 含空格');
  assert.equal(notify.normalizeIncoming({ id: 'a', title: '' }), null, '缺 title');
  const it = notify.normalizeIncoming({
    id: 'a', kind: 'unknown-kind', title: 't'.repeat(200), summary: 's'.repeat(400),
    source: 'src', link: 'https://evil.example/x.html', extra: 'drop', at: '2026-10-13T10:00:00Z'
  });
  assert.equal(it.kind, 'test', '未知 kind 回落 test');
  assert.equal(it.title.length, 120);
  assert.equal(it.summary.length, 300);
  assert.equal(it.link, '', '外链拒绝');
  assert.equal(it.extra, undefined, '白名单外字段丢弃');
  assert.equal(it.read, false);
  assert.deepEqual(Object.keys(it).sort(), ['at', 'dispatch', 'id', 'kind', 'link', 'read', 'source', 'summary', 'title']);
  const hashLink = link => notify.normalizeIncoming({ id: 'h', title: 't', link }).link;
  assert.equal(hashLink('lifecycle.html#grow:resledger'), 'lifecycle.html#grow:resledger', '单段 hash 深链保留');
  assert.equal(hashLink('lifecycle.html#grow:ledger'), 'lifecycle.html#grow:ledger');
  assert.equal(hashLink('lifecycle.html#a/b'), '', '多段 hash 拒绝');
  assert.equal(hashLink('lifecycle.html#'), '', '空 hash 拒绝');
  assert.equal(hashLink('javascript:alert(1)#x'), '', '非 html 站内页拒绝');
});

/* ---------------- 配置 ---------------- */
test('cfgError 宽松：全缺省合法，只拦非法值', () => {
  assert.equal(notify.cfgError(null), '');
  assert.equal(notify.cfgError({}), '');
  assert.notEqual(notify.cfgError({ chat: { to: '' } }), '', 'chat.to 空串');
  assert.notEqual(notify.cfgError({ aitable: { baseId: 'b1' } }), '', 'aitable 只给一半');
  assert.equal(notify.cfgError({
    aitable: { baseId: 'b1', tableId: 't1', fields: { time: 'f1', kind: 'f2', title: 'f3', summary: 'f4', source: 'f5', link: 'f6' } }
  }), '');
  assert.notEqual(notify.cfgError({ quietHours: { start: '25:00', end: '08:00' } }), '');
  assert.notEqual(notify.cfgError({ rules: { reportReminder: { at: '19点' } } }), '');
});
test('channelsReady / aitableReady：六字段配齐才算台账就绪', () => {
  assert.deepEqual(notify.channelsReady({}), { chat: false, aitable: false });
  assert.equal(notify.channelsReady({ chat: { to: '张三' } }).chat, true);
  const full = { aitable: { baseId: 'b', tableId: 't', fields: {} } };
  notify.AITABLE_FIELDS.forEach((k, i) => { full.aitable.fields[k] = 'f' + i; });
  assert.equal(notify.channelsReady(full).aitable, true);
  assert.equal(notify.channelsReady({ aitable: { baseId: 'b', tableId: 't', fields: { time: 'f1' } } }).aitable, false);
});

/* ---------------- 免打扰 ---------------- */
test('inQuiet：普通窗口与跨午夜窗口（22:00–08:30）', () => {
  const cfg = { quietHours: { start: '22:00', end: '08:30' } };
  const mk = (h, m) => new Date(2026, 9, 13, h, m);
  assert.equal(notify.inQuiet(cfg, mk(23, 0)), true, '23:00 在跨午夜窗口');
  assert.equal(notify.inQuiet(cfg, mk(7, 0)), true, '07:00 在跨午夜窗口');
  assert.equal(notify.inQuiet(cfg, mk(12, 0)), false);
  assert.equal(notify.inQuiet({}, mk(23, 0)), false, '未配置不免打扰');
  const day = { quietHours: { start: '12:00', end: '14:00' } };
  assert.equal(notify.inQuiet(day, mk(13, 0)), true);
  assert.equal(notify.inQuiet(day, mk(15, 0)), false);
});

/* ---------------- enqueue + processOutbox：收件/去重/坏文件/批上限 ---------------- */
test('outbox 收件：入箱删源、重复指纹丢弃、坏文件归档 .invalid', async () => {
  const rootDir = tmpRoot();
  assert.equal(notify.enqueue(rootDir, { id: 'a-1', kind: 'lead', title: '甲' }).ok, true);
  assert.equal(notify.enqueue(rootDir, { id: 'a-1', kind: 'lead', title: '甲重复' }).ok, true, '同 id 重复入队也允许（收件侧去重）');
  assert.equal(notify.enqueue(rootDir, { title: 'no id' }).ok, false);
  const bad = path.join(notify.outboxDir(rootDir), '999-bad.json');
  fs.mkdirSync(notify.outboxDir(rootDir), { recursive: true });
  fs.writeFileSync(bad, '{oops');

  const r = await notify.processOutbox({ root: rootDir, deps: DEPS_OK, dryRun: true });
  assert.equal(r.added, 1, '重复指纹只入箱一次');
  assert.equal(outboxFiles(rootDir).length, 0, '源文件处理完即删');
  assert.equal(fs.existsSync(bad + '.invalid'), true, '坏文件改名归档不重复处理');
  const inbox = JSON.parse(fs.readFileSync(notify.inboxFile(rootDir), 'utf8'));
  assert.equal(inbox.items.length, 1);
  assert.equal(inbox.items[0].dispatch.chat, 'off', '未配置通道标 off');
});
test('outbox 批上限：单轮最多 BATCH_LIMIT 条，分轮收完', async () => {
  const rootDir = tmpRoot();
  for (let i = 0; i < notify.BATCH_LIMIT + 2; i++) notify.enqueue(rootDir, { id: 'b-' + i, title: 't' + i });
  const r1 = await notify.processOutbox({ root: rootDir, deps: DEPS_OK, dryRun: true });
  assert.equal(r1.added, notify.BATCH_LIMIT);
  const r2 = await notify.processOutbox({ root: rootDir, deps: DEPS_OK, dryRun: true });
  assert.equal(r2.added, 2);
  assert.equal(outboxFiles(rootDir).length, 0);
});
test('inbox 不封顶：旧消息原样保留', () => {
  const rootDir = tmpRoot();
  const items = [];
  for (let i = 0; i < 250; i++) items.push(notify.normalizeIncoming({ id: 'c-' + i, title: 't' + i }));
  notify.writeInbox(rootDir, items);
  const saved = JSON.parse(fs.readFileSync(notify.inboxFile(rootDir), 'utf8'));
  assert.equal(saved.items.length, 250, '用户要求消息明细不限制条数');
  assert.equal(saved.items[0].id, 'c-0', '最早一条不被裁掉');
  assert.equal(saved.items[249].id, 'c-249');
});

/* ---------------- dispatchItem：状态机 ---------------- */
test('dispatchItem：sent / failed 记因 / off / muted（免打扰页外不发）', async () => {
  const fullAitable = { baseId: 'b', tableId: 't', fields: {} };
  notify.AITABLE_FIELDS.forEach((k, i) => { fullAitable.fields[k] = 'f' + i; });
  const cfg = { chat: { to: '张三' }, aitable: fullAitable, quietHours: { start: '00:00', end: '23:59' } };
  const item = notify.normalizeIncoming({ id: 'd-1', kind: 'lead', title: '甲' });
  await notify.dispatchItem(item, { cfg: { chat: { to: '张三' } }, deps: DEPS_OK, now: new Date(2026, 9, 13, 12, 0) });
  assert.equal(item.dispatch.chat, 'sent');
  assert.equal(item.dispatch.aitable, 'off');

  const fail = notify.normalizeIncoming({ id: 'd-2', kind: 'lead', title: '乙' });
  await notify.dispatchItem(fail, {
    cfg: { chat: { to: '张三' } }, now: new Date(2026, 9, 13, 12, 0),
    deps: { dwsChat: async () => { throw new Error('boom'); }, aitableCreate: async () => ({}) }
  });
  assert.equal(fail.dispatch.chat, 'failed');
  assert.match(fail.dispatch.note, /chat: boom/);

  const muted = notify.normalizeIncoming({ id: 'd-3', kind: 'lead', title: '丙' });
  await notify.dispatchItem(muted, { cfg: cfg, deps: DEPS_OK, now: new Date(2026, 9, 13, 12, 0) });
  assert.equal(muted.dispatch.chat, 'muted', '免打扰时段页外标 muted');
  assert.equal(muted.dispatch.aitable, 'muted');

  const dry = notify.normalizeIncoming({ id: 'd-4', kind: 'lead', title: '丁' });
  await notify.dispatchItem(dry, { cfg: { chat: { to: '张三' } }, deps: DEPS_OK, dryRun: true, now: new Date(2026, 9, 13, 12, 0) });
  assert.equal(dry.dispatch.chat, 'dryrun');
  const offAitable = notify.normalizeIncoming({ id: 'd-5', kind: 'lead', title: '戊' });
  await notify.dispatchItem(offAitable, { cfg: { chat: { to: '张三' } }, deps: DEPS_OK, now: new Date(2026, 9, 13, 12, 0) });
  assert.equal(offAitable.dispatch.aitable, 'off', '未配置通道 off 优先于免打扰');
});
test('chatText 与 aitableCells：台账六字段映射', () => {
  const item = { kind: 'lead', title: '新线索：甲', summary: '一句话', source: '拓新雷达', link: 'leads.html', at: '2026-10-13T10:00:00.000Z' };
  assert.match(notify.chatText(item), /【Open Workbench·线索】新线索：甲\n一句话/);
  const a = { baseId: 'b', tableId: 't', fields: { time: 'f1', kind: 'f2', title: 'f3', summary: 'f4', source: 'f5', link: 'f6' } };
  assert.deepEqual(notify.aitableCells(a, item), {
    f1: '2026-10-13 10:00:00', f2: '线索', f3: '新线索：甲', f4: '一句话', f5: '拓新雷达', f6: 'leads.html'
  });
});

/* ---------------- markRead / stateView / itemsView ---------------- */
test('markRead：ids / all / 参数白名单', async () => {
  const rootDir = tmpRoot();
  notify.enqueue(rootDir, { id: 'e-1', title: 't1' });
  await notify.processOutbox({ root: rootDir, deps: DEPS_OK, dryRun: true });
  assert.equal(notify.markRead(rootDir, {}).code, 400);
  const r1 = notify.markRead(rootDir, { ids: ['e-1', 'nope', 42] });
  assert.equal(r1.obj.marked, 1);
  assert.equal(r1.obj.unread, 0);
  notify.enqueue(rootDir, { id: 'e-2', title: 't2' });
  await notify.processOutbox({ root: rootDir, deps: DEPS_OK, dryRun: true });
  const r2 = notify.markRead(rootDir, { all: true });
  assert.equal(r2.obj.marked, 1);
  const st = notify.stateView(rootDir);
  assert.equal(st.unread, 0);
  assert.equal(st.total, 2);
  assert.equal(st.pending, 0);
  assert.ok(Array.isArray(st.items) && st.items[0].id === 'e-2', '最新在前');
});
test('markRead read:false：单条与全部还原未读，已读的不重复计数', async () => {
  const rootDir = tmpRoot();
  notify.enqueue(rootDir, { id: 'f-1', title: 't1' });
  notify.enqueue(rootDir, { id: 'f-2', title: 't2' });
  await notify.processOutbox({ root: rootDir, deps: DEPS_OK, dryRun: true });
  notify.markRead(rootDir, { all: true });
  assert.equal(notify.markRead(rootDir, { ids: ['f-1'], read: false }).obj.unread, 1);
  const r = notify.markRead(rootDir, { ids: ['f-1'], read: false });
  assert.equal(r.obj.marked, 0, '已是未读再还原不重复计数');
  const strFalse = notify.markRead(rootDir, { ids: ['f-2'], read: 'false' });
  assert.equal(strFalse.obj.marked, 0, '只有严格 false 才还原未读，字符串 false 按已读处理（f-2 本就已读）');
  assert.equal(strFalse.obj.unread, 1);
  const all = notify.markRead(rootDir, { all: true, read: false });
  assert.equal(all.obj.marked, 1, 'all + read:false 只翻已读的那条');
  assert.equal(all.obj.unread, 2);
});
test('itemsView：全量明细 + savedAt + unread（端上筛选的数据面）', async () => {
  const rootDir = tmpRoot();
  for (let i = 0; i < 3; i++) notify.enqueue(rootDir, { id: 'g-' + i, title: 't' + i, kind: 'lead' });
  await notify.processOutbox({ root: rootDir, deps: DEPS_OK, dryRun: true });
  notify.markRead(rootDir, { ids: ['g-1'] });
  const v = notify.itemsView(rootDir);
  assert.equal(v.ok, true);
  assert.equal(v.total, 3);
  assert.equal(v.unread, 2);
  assert.match(v.savedAt, /^\d{4}-\d{2}-\d{2}T/, 'savedAt 有写入口径时间');
  assert.equal(v.items.length, 3);
  assert.deepEqual(v.items.map(it => it.id).sort(), ['g-0', 'g-1', 'g-2'], '全量明细（同 ms 入队时顺序即收件顺序，不依赖文件名）');
  assert.equal(v.items.filter(it => it.id === 'g-1')[0].read, true);
  assert.equal(v.items.filter(it => it.id === 'g-1')[0].kind, 'lead');
  assert.deepEqual(Object.keys(v.items[0]).sort(),
    ['at', 'dispatch', 'id', 'kind', 'link', 'read', 'source', 'summary', 'title'], '只出 publicView 白名单字段');
});

/* 消息明细里钉钉条目的「打开」直落阿里钉会话：深链只在应答里按通知 id 现查附加，
 * 收件箱照旧只存页面兜底 link（数值 cid 不落盘，与 /reply/candidates 附深链同口径）。 */
test('itemsView / stateView：钉钉条目现查客户端深链，反查不到退回页面链接，非钉钉条目不动', async () => {
  const rootDir = tmpRoot();
  const GROUP = 'dingtalk://dingtalkclient/page/conversation?cid=77105792335';
  const fp = cid => crypto.createHash('sha1').update(String(cid)).digest('hex').slice(0, 12);
  fs.writeFileSync(path.join(rootDir, 'data', 'dingtalk-today.json'), JSON.stringify({
    day: '2026-10-19',
    conversations: [{ id: 'cid-today', link: GROUP, tasks: [{ id: 'dtt-a1' }] }]
  }));
  notify.enqueue(rootDir, { id: 'dt-task-dtt-a1', kind: 'dingtalk', title: '任务', link: 'dingtalk.html' });
  notify.enqueue(rootDir, { id: 'dt-unreplied-' + fp('cid-today') + '-2026-10-19', kind: 'dingtalk', title: '待回复', link: 'dingtalk.html' });
  notify.enqueue(rootDir, { id: 'dt-0123456789abcdef0123', kind: 'dingtalk', title: '候选', link: 'dingtalk.html' });
  notify.enqueue(rootDir, { id: 'lead-1', kind: 'lead', title: '线索', link: 'leads.html' });
  await notify.processOutbox({ root: rootDir, deps: DEPS_OK, dryRun: true });

  const by = Object.fromEntries(notify.itemsView(rootDir).items.map(it => [it.id, it.link]));
  assert.equal(by['dt-task-dtt-a1'], GROUP, '任务条目换成客户端深链');
  assert.equal(by['dt-unreplied-' + fp('cid-today') + '-2026-10-19'], GROUP, '未回复条目按指纹换成客户端深链');
  assert.equal(by['dt-0123456789abcdef0123'], 'dingtalk.html', '反查不到仍给站内钉钉页');
  assert.equal(by['lead-1'], 'leads.html', '非钉钉条目 link 不动');
  /* convId 同样只在应答里出现：消息明细靠它把钉钉条目关联回待回复候选 */
  const view = notify.itemsView(rootDir).items;
  assert.equal(view.filter(it => it.id === 'dt-task-dtt-a1')[0].convId, 'cid-today');
  assert.equal(view.filter(it => it.id === 'dt-unreplied-' + fp('cid-today') + '-2026-10-19')[0].convId, 'cid-today');
  assert.strictEqual(view.filter(it => it.id === 'dt-0123456789abcdef0123')[0].convId, undefined,
    '反查不到就不带 convId');
  assert.strictEqual(view.filter(it => it.id === 'lead-1')[0].convId, undefined, '非钉钉条目不带 convId');
  assert.equal(notify.stateView(rootDir).items.filter(it => it.id === 'dt-task-dtt-a1')[0].link, GROUP,
    '铃铛数据面同口径（同一份 publicView）');

  const raw = JSON.parse(fs.readFileSync(notify.inboxFile(rootDir), 'utf8'));
  assert.deepEqual(raw.items.filter(i => i.kind === 'dingtalk').map(i => i.link),
    ['dingtalk.html', 'dingtalk.html', 'dingtalk.html'], '深链不写进收件箱（cid 不落盘）');
  assert.ok(raw.items.every(i => !('convId' in i)), 'convId 同样只在应答里附加，不写进收件箱');
  /* 快照缺失：整块降级为页面链接，应答照常 */
  const bare = tmpRoot();
  notify.enqueue(bare, { id: 'dt-task-x', kind: 'dingtalk', title: '任务', link: 'dingtalk.html' });
  await notify.processOutbox({ root: bare, deps: DEPS_OK, dryRun: true });
  assert.equal(notify.itemsView(bare).items[0].link, 'dingtalk.html');
});

/* ---------------- 提醒 ---------------- */
/* 2026-10-13 是周二；北京时间 19:30 = UTC 11:30 */
const TUE_1930 = Date.UTC(2026, 9, 13, 11, 30);
test('reminderDue：工作日窗口内才触发，enabled:false 关闭', () => {
  const cfg = { rules: { reportReminder: { enabled: true, weekdays: [1, 2, 3, 4, 5], at: '19:00' } } };
  assert.equal(notify.reminderDue(cfg, TUE_1930), '2026-10-13');
  assert.equal(notify.reminderDue(cfg, Date.UTC(2026, 9, 13, 9, 0)), null, 'bj 17:00 未到点');
  assert.equal(notify.reminderDue(cfg, Date.UTC(2026, 9, 13, 15, 1)), null, 'bj 23:01 超出补触发窗口');
  assert.equal(notify.reminderDue(cfg, Date.UTC(2026, 9, 17, 11, 30)), null, '周六');
  assert.equal(notify.reminderDue({ rules: { reportReminder: { enabled: false } } }, TUE_1930), null);
});
test('reminderTick：未提交才提醒、同日指纹只一次、已提交跳过', async () => {
  const rootDir = tmpRoot();
  fs.writeFileSync(path.join(rootDir, 'tools', 'daily_report.json'), JSON.stringify({
    baseId: 'b123', tableId: 'tbl1',
    fields: { topic: { id: 'f1' }, dept: { id: 'f2' }, workStatus: { id: 'f3' }, date: { id: 'f4' }, followup: { id: 'f5' }, opportunity: { id: 'f6' }, risk: { id: 'f7' }, other: { id: 'f8' } }
  }));
  const ctx = {
    root: rootDir, nowMs: TUE_1930, dryRun: true,
    cfg: { rules: { reportReminder: { enabled: true, at: '19:00' } } },
    deps: Object.assign({}, DEPS_OK)
  };
  const r1 = await notify.reminderTick(ctx);
  assert.equal(r1.fired, true);
  const inbox = JSON.parse(fs.readFileSync(notify.inboxFile(rootDir), 'utf8'));
  assert.equal(inbox.items[0].id, 'rmd-daily-2026-10-13');
  assert.ok(!inbox.items[0].link, '日周报页已移除，提醒不挂落地页');
  const r2 = await notify.reminderTick(ctx);
  assert.equal(r2.fired, false);
  assert.equal(r2.reason, 'already', '同日指纹不重复');
  ctx.deps.outboxToday = async () => ({ n: 1, items: [{ title: '已提交' }] });
  fs.rmSync(notify.inboxFile(rootDir));
  const r3 = await notify.reminderTick(ctx);
  assert.equal(r3.fired, false);
  assert.equal(r3.reason, 'submitted');
});
test('reminderTick：规则未配置即 not_due；规则开但日报通道未配置则不提醒', async () => {
  const rootDir = tmpRoot();
  const r = await notify.reminderTick({ root: rootDir, nowMs: TUE_1930, deps: DEPS_OK });
  assert.equal(r.fired, false);
  assert.equal(r.reason, 'not_due', 'notifier.json 未配 reportReminder → 提醒关闭（opt-in）');
  const r2 = await notify.reminderTick({
    root: rootDir, nowMs: TUE_1930, deps: DEPS_OK,
    cfg: { rules: { reportReminder: { enabled: true, at: '19:00' } } }
  });
  assert.equal(r2.fired, false);
  assert.equal(r2.reason, 'report_unconfigured');
});

/* ---------------- dingtalk 候选生产者 ---------------- */
test('candidateNotifyOk：minPriority 门控', () => {
  assert.equal(notify.candidateNotifyOk({}, { priority: 'high' }), false, '未配置规则不发');
  const cfg = { rules: { dingtalkTodo: { enabled: true, minPriority: 'high' } } };
  assert.equal(notify.candidateNotifyOk(cfg, { priority: 'high' }), true);
  assert.equal(notify.candidateNotifyOk(cfg, { priority: 'medium' }), false);
  const low = { rules: { dingtalkTodo: { enabled: true, minPriority: 'low' } } };
  assert.equal(notify.candidateNotifyOk(low, { priority: 'low' }), true);
});
test('enqueueCandidate：候选字段映射 + id 透传（幂等去重）', () => {
  const rootDir = tmpRoot();
  const r = notify.enqueueCandidate(rootDir, {
    id: 'dt-abc123', title: '[示例客户戊] 请跟进 POC', customer: '示例客户戊',
    groupName: '示例客户戊网络客户群', sender: '李四', priority: 'high', sourceAt: '2026-10-13T10:00:00Z'
  });
  assert.equal(r.ok, true);
  const file = outboxFiles(rootDir)[0];
  const raw = JSON.parse(fs.readFileSync(path.join(notify.outboxDir(rootDir), file), 'utf8'));
  assert.equal(raw.id, 'dt-abc123');
  assert.equal(raw.kind, 'dingtalk');
  assert.equal(raw.link, 'dingtalk.html');
  assert.match(raw.summary, /示例客户戊网络客户群/);
  assert.match(raw.summary, /李四/);
});
