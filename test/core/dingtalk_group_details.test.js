'use strict';
/* 客户钉群明细边车（tools/fetch/dingtalk_group_details.js）：客户群成员 / 内外部类型 / 深链 + 缓存与预算 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..', '..');
const subject = require(path.join(root, 'tools', 'fetch', 'dingtalk_group_details.js'));

const NOW = new Date(2026, 10, 10, 10, 0, 0).getTime();
const DAY = 86400000;

function tmpdir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dt-groups-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function writeSnapshot(dir, groups) {
  fs.writeFileSync(path.join(dir, 'dingtalk.json'), JSON.stringify({ groups }));
}
function snapshot(over) {
  return Object.assign({
    groups: [
      {
        id: 'cid-a', name: '【客】A客户技术群', custKeys: ['A客户'], customerStatus: 'matched',
        groupType: 'NEW_EXTERNAL_GROUP', memberCount: 3, myRole: '普通成员',
        createdAt: '2026-01-02T00:00:00.000Z', lastActiveAt: '2026-11-09T08:00:00.000Z', lastActiveAtMs: NOW - DAY
      },
      {
        id: 'cid-b', name: '【内】A客户内部群', custKeys: ['A客户'], customerStatus: 'matched',
        groupType: 'INTERNAL_GROUP', memberCount: 2, myRole: '普通成员', lastActiveAtMs: 0
      },
      {
        id: 'cid-c', name: '内部摸鱼群', custKeys: [], customerStatus: 'pending',
        groupType: 'INTERNAL_GROUP', memberCount: 5, lastActiveAtMs: 0
      },
      {
        id: 'cid-d', name: '【客】B客户群', custKeys: [], customerStatus: 'pending',
        groupType: null, memberCount: 2, lastActiveAtMs: 0
      }
    ]
  }, over || {});
}
const MEMBERS = {
  'cid-a': [
    { openDingtalkId: 'u1', memberNick: '张三', memberRoleDesc: '群主' },
    { openDingtalkId: 'u2', memberNick: '李四', memberRoleDesc: '普通成员' },
    { openDingtalkId: 'u3', memberNick: '王五', memberRoleDesc: '普通成员' }
  ],
  'cid-b': [
    { openDingtalkId: 'u4', memberNick: '赵六', memberRoleDesc: '普通成员' },
    { openDingtalkId: 'u5', memberNick: '示例用户', memberRoleDesc: '普通成员' }
  ],
  'cid-d': [
    { openDingtalkId: 'u6', memberNick: '孙七', memberRoleDesc: '管理员' },
    { openDingtalkId: 'u7', memberNick: '周八', memberRoleDesc: '普通成员' }
  ]
};
const NAME_ID = { '【客】A客户技术群': 'cid-a', '【内】A客户内部群': 'cid-b', '【客】B客户群': 'cid-d' };
function mockDws(handlers) {
  const calls = [];
  return {
    calls,
    call(args) {
      calls.push(args);
      if (args[0] === 'chat' && args[1] === 'group' && args[2] === 'members') {
        return Promise.resolve(handlers.members ? handlers.members(args) : {
          ok: true, json: { result: { list: MEMBERS[args[args.indexOf('--id') + 1]] || [], hasMore: false } }
        });
      }
      if (args[0] === 'chat' && args[1] === 'message' && args[2] === 'list') {
        return Promise.resolve(handlers.lastMsg ? handlers.lastMsg(args) : {
          ok: true, json: { result: { messages: [{ createTime: '2026-11-09 08:00:00' }] } }
        });
      }
      if (args[0] === 'aisearch') {
        return Promise.resolve(handlers.search ? handlers.search(args) : {
          ok: true,
          json: {
            result: [{
              sourceType: 'im',
              openConversationId: NAME_ID[args[args.indexOf('--queries') + 1]] || '',
              url: 'https://applink.dingtalk.com/page/conversation?cid=123456&msgId=1'
            }]
          }
        });
      }
      return Promise.resolve({ ok: false, message: 'unexpected ' + args.join(' ') });
    }
  };
}
function run(dir, dws, over) {
  return subject.runOnce(Object.assign({
    dataDir: dir, now: () => NOW, dwsCall: dws.call, customers: [],
    opsGroups: [{ group: '【客】B客户群', cust: 'B客户' }]
  }, over || {}));
}

test('类型判定：群类型优先，缺类型时退回群名前缀', () => {
  assert.equal(subject.classifyKind('INTERNAL_GROUP', '随便一个群'), 'internal');
  assert.equal(subject.classifyKind('NEW_EXTERNAL_GROUP', '随便一个群'), 'external');
  assert.equal(subject.classifyKind('OLD_EXTERNAL_GROUP', '随便一个群'), 'external');
  assert.equal(subject.classifyKind(null, '【内】重工交流群'), 'internal');
  assert.equal(subject.classifyKind(null, '【客】客户群'), 'external');
  assert.equal(subject.classifyKind('NORMAL_GROUP', '项目群'), 'normal');
  assert.equal(subject.classifyKind(null, '项目群'), 'unknown');
});

test('类型判定：NORMAL_GROUP 用成员工号证据区分内外部（全员有工号=内部，混入外部=外部）', () => {
  assert.equal(subject.classifyKind('NORMAL_GROUP', '项目群', 2, 2), 'internal');
  assert.equal(subject.classifyKind('NORMAL_GROUP', '项目群', 0, 2), 'external');
  assert.equal(subject.classifyKind('NORMAL_GROUP', '项目群', 1, 2), 'external');
  assert.equal(subject.classifyKind('NORMAL_GROUP', '项目群', null, 0), 'normal', '成员未取全时不猜');
});

test('成员归一：群主排前、去重、按上限截断，只保留展示名与角色', () => {
  const out = subject.normalizeMembers([
    { openDingtalkId: 'x1', memberNick: '甲', memberRoleDesc: '普通成员' },
    { openDingtalkId: 'x2', memberNick: '乙', memberRoleDesc: '群主' },
    { openDingtalkId: 'x1', memberNick: '甲重复', memberRoleDesc: '普通成员' },
    { memberNick: '', memberEmpName: '' }
  ], 10);
  assert.deepEqual(out, [{ name: '乙', role: '群主' }, { name: '甲', role: '普通成员' }]);
});

test('群名简称补齐：缺 custKeys 的群按客户简称（去公司后缀）关联', () => {
  const cust = subject.withSuffixAliases({ short: '维快网络', full: '山东维快网络科技有限公司', alias: [] });
  assert.ok(cust.alias.includes('维快'), '去公司后缀的简称进别名');
  assert.ok(cust.alias.includes('山东维快'), '多级后缀逐层剥离');
  const snap = { groups: [
    { id: 'g1', name: '维快双十一重保沟通', custKeys: [] },
    { id: 'g2', name: '维快eci转acs内部讨论群', custKeys: [] },
    { id: 'g3', name: '无关群', custKeys: [] },
    { id: 'g4', name: '维快-已关联', custKeys: ['维快网络'] }
  ] };
  const out = subject.customerGroups(snap, [], [cust]);
  assert.deepEqual(out.map(g => g.id), ['g4', 'g1', 'g2'], '已关联的在前，简称命中的补在其后');
  assert.equal(out[1].matchedBy, 'alias');
  assert.deepEqual(out[1].custKeys, ['维快网络']);
});

test('群归属：行业后缀简称可用，且最长别名优先（示例客户丙 vs 示例客户丙雷沃）', () => {
  const cs = [
    subject.withSuffixAliases({ short: '示例客户丙动力', full: '示例客户丙股份有限公司', alias: [] }),
    subject.withSuffixAliases({ short: '示例客户丙雷沃', full: '示例农业科技股份有限公司', alias: [] })
  ];
  assert.ok(cs[0].alias.includes('示例客户丙'), '示例客户丙动力 → 示例客户丙');
  assert.ok(cs[1].alias.indexOf('示例客户丙') < 0, '示例客户丙雷沃不生成更短的「示例客户丙」，避免抢群');
  const snap = { groups: [
    { id: 'g1', name: '示例客户丙PPU测试【内】', custKeys: [] },
    { id: 'g2', name: '示例客户丙雷沃春耕项目群', custKeys: [] }
  ] };
  const out = subject.customerGroups(snap, [], cs);
  assert.deepEqual(out.filter(g => g.id === 'g1')[0].custKeys, ['示例客户丙动力']);
  assert.deepEqual(out.filter(g => g.id === 'g2')[0].custKeys, ['示例客户丙雷沃']);
});

test('群归属：地域前缀剥离后取品牌，且只剩地域名的候选不收（示例客户庚≠山东）', () => {
  const c1 = subject.withSuffixAliases({ short: '上海示例客户戊', full: '示例网络技术有限公司', alias: [] });
  assert.ok(c1.alias.includes('示例客户戊'));
  const c2 = subject.withSuffixAliases({ short: '示例客户庚', full: '示例客户庚集团有限公司', alias: [] });
  assert.ok(c2.alias.indexOf('山东') < 0, '不把纯地域名当别名');
  const snap = { groups: [{ id: 'g1', name: '山东老乡群', custKeys: [] }] };
  assert.equal(subject.customerGroups(snap, [], [c2]).length, 0);
});

test('群归属：watch.extraKeywords 品牌别名挂到对应客户（示例现代→山东示例客户壬）', () => {
  const cs = subject.attachExtraAliases(
    [subject.withSuffixAliases({ short: '山东示例客户壬', full: '示例信息技术有限公司', alias: [] })],
    [{ alias: '示例现代', cust: '山东示例客户壬' }]
  );
  assert.ok(cs[0].alias.includes('示例现代'));
  const snap = { groups: [{ id: 'g1', name: '【客】示例现代&阿里云', custKeys: [] }] };
  const out = subject.customerGroups(snap, [], cs);
  assert.deepEqual(out[0].custKeys, ['山东示例客户壬']);
});

test('客户群明细：只落已关联客户的群，ops 配置补漏，成员/深链/类型齐备', async t => {
  const dir = tmpdir(t);
  writeSnapshot(dir, snapshot().groups);
  const dws = mockDws({});
  const r = await run(dir, dws);

  assert.equal(r.ok, true);
  assert.equal(r.status, 'ok');
  assert.equal(r.stats.groups, 3, '内部摸鱼群不落进客户群明细');
  assert.equal(r.stats.customers, 2);
  assert.equal(r.stats.internal, 1);
  assert.equal(r.stats.external, 2);
  assert.equal(r.stats.withMembers, 3);
  assert.equal(r.stats.withLink, 3);
  assert.equal(r.stats.withLastMsg, 3);

  const d = JSON.parse(fs.readFileSync(path.join(dir, 'dingtalk-group-details.json'), 'utf8'));
  assert.deepEqual(d.groups['cid-d'].custKeys, ['B客户'], 'ops 配置的群补上客户键');
  const a = d.groups['cid-a'];
  assert.equal(a.id, 'cid-a', '发布条目自带群 ID（页面按 ID 关联当日任务 / 群目录）');
  assert.equal(a.kind, 'external');
  assert.equal(a.link, 'dingtalk://dingtalkclient/page/conversation?cid=123456');
  assert.deepEqual(a.members.map(m => m.name), ['张三', '李四', '王五'], '群主排最前');
  assert.equal(a.memberTotal, 3);
  assert.equal(a.lastMsgAt, '2026-11-09 08:00:00', '最新一次对话时间');
  assert.equal(a.lastMsgAtMs, new Date(2026, 10, 9, 8, 0, 0).getTime());
  assert.equal(d.groups['cid-c'], undefined);

  const js = fs.readFileSync(path.join(dir, 'dingtalk-group-details.js'), 'utf8');
  assert.match(js, /^window\.__DT_GROUPS__ = \{/m);
  assert.match(js, /window\.__DT_GROUPS_FETCHED_AT__ = \d+;/);
  const ctx = { window: {} };
  vm.runInNewContext(js, ctx);
  assert.equal(ctx.window.__DT_GROUPS__.stats.groups, 3);
  const mode = fs.statSync(path.join(dir, 'dingtalk-group-details.json')).mode & 0o777;
  assert.equal(mode, 0o600);
});

test('缓存：成员未过期且群人数未变时不重复抓取，深链命中永久复用', async t => {
  const dir = tmpdir(t);
  writeSnapshot(dir, snapshot().groups);
  const first = mockDws({});
  await run(dir, first);
  const memberCalls = first.calls.filter(c => c[2] === 'members').length;
  const searchCalls = first.calls.filter(c => c[0] === 'aisearch').length;
  assert.equal(memberCalls, 3);
  assert.equal(searchCalls, 3);

  const second = mockDws({});
  const r2 = await run(dir, second, { now: () => NOW + 60 * 60 * 1000 });
  assert.equal(second.calls.length, 0, '缓存期内不再打 dws');
  assert.equal(r2.stats.withMembers, 3);
  assert.equal(r2.stats.withLink, 3);

  /* 群人数变化 → 只重抓该群成员 */
  const changed = snapshot();
  changed.groups[0].memberCount = 4;
  writeSnapshot(dir, changed.groups);
  const third = mockDws({});
  await run(dir, third, { now: () => NOW + 2 * 60 * 60 * 1000 });
  const ids = third.calls.filter(c => c[2] === 'members').map(c => c[c.indexOf('--id') + 1]);
  assert.deepEqual(ids, ['cid-a']);

  /* 老格式缓存（没有成员工号覆盖证据）→ 全部重抓，否则内外部判定会失真 */
  const statePath = path.join(dir, 'dingtalk-group-details.state.json');
  const old = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  Object.keys(old.members).forEach(id => { delete old.members[id].empCount; delete old.members[id].complete; });
  fs.writeFileSync(statePath, JSON.stringify(old));
  const fourth = mockDws({});
  await run(dir, fourth, { now: () => NOW + 3 * 60 * 60 * 1000 });
  assert.equal(fourth.calls.filter(c => c[2] === 'members').length, 3, '缺 empCount/complete 的老缓存按过期处理');
});

test('最新对话时间：3 小时内复用缓存，过期后重抓', async t => {
  const dir = tmpdir(t);
  writeSnapshot(dir, snapshot().groups);
  const first = mockDws({});
  await run(dir, first);
  assert.equal(first.calls.filter(c => c[1] === 'message').length, 3);

  const second = mockDws({});
  await run(dir, second, { now: () => NOW + 2 * 60 * 60 * 1000 });
  assert.equal(second.calls.filter(c => c[1] === 'message').length, 0, '缓存期内不重抓');

  const third = mockDws({});
  await run(dir, third, { now: () => NOW + 4 * 60 * 60 * 1000 });
  assert.equal(third.calls.filter(c => c[1] === 'message').length, 3, '超过 3 小时重抓');
});

test('最新对话时间抓取失败：不影响其他明细，状态降级并给出说明', async t => {
  const dir = tmpdir(t);
  writeSnapshot(dir, snapshot().groups);
  const r = await run(dir, mockDws({ lastMsg: () => ({ ok: false, message: 'timeout', retryable: false }) }));
  assert.equal(r.status, 'degraded');
  assert.match(r.note, /最新消息时间/);
  assert.equal(r.stats.withMembers, 3);
  const d = JSON.parse(fs.readFileSync(path.join(dir, 'dingtalk-group-details.json'), 'utf8'));
  assert.equal(d.groups['cid-a'].lastMsgAt, null);
});

test('深链未命中：退避期内不重试，过期后重试；非法 applink 不落链', async t => {
  const dir = tmpdir(t);
  writeSnapshot(dir, snapshot().groups);
  const miss = mockDws({ search: () => ({ ok: true, json: { result: [] } }) });
  const r1 = await run(dir, miss);
  assert.equal(r1.stats.withLink, 0);
  const d1 = JSON.parse(fs.readFileSync(path.join(dir, 'dingtalk-group-details.json'), 'utf8'));
  assert.equal(d1.groups['cid-a'].link, null);

  const early = mockDws({});
  await run(dir, early, { now: () => NOW + DAY });
  assert.equal(early.calls.filter(c => c[0] === 'aisearch').length, 0, '未命中 3 天内不重试');

  const badUrl = mockDws({
    search: () => ({ ok: true, json: { result: [{ sourceType: 'im', openConversationId: 'cid-a', url: 'https://evil.example/page/conversation?cid=1' }] } })
  });
  await run(dir, badUrl, { now: () => NOW + 4 * DAY });
  const d2 = JSON.parse(fs.readFileSync(path.join(dir, 'dingtalk-group-details.json'), 'utf8'));
  assert.equal(d2.groups['cid-a'].link, null, '非 applink 域名不进深链');
});

test('成员分页：hasMore 时按 --cursor 续抓', async t => {
  const dir = tmpdir(t);
  writeSnapshot(dir, snapshot().groups);
  const dws = mockDws({
    members(args) {
      const id = args[args.indexOf('--id') + 1];
      const cursor = args.indexOf('--cursor') >= 0 ? args[args.indexOf('--cursor') + 1] : '';
      if (id !== 'cid-a') return { ok: true, json: { result: { list: MEMBERS[id] || [], hasMore: false } } };
      if (!cursor) {
        return { ok: true, json: { result: { list: [MEMBERS['cid-a'][0]], hasMore: true, nextCursor: 'c1' } } };
      }
      return { ok: true, json: { result: { list: MEMBERS['cid-a'].slice(1), hasMore: false } } };
    }
  });
  const r = await run(dir, dws);
  const a = r.stats && JSON.parse(fs.readFileSync(path.join(dir, 'dingtalk-group-details.json'), 'utf8')).groups['cid-a'];
  assert.equal(a.memberTotal, 3);
  assert.deepEqual(a.members.map(m => m.name), ['张三', '李四', '王五']);
  const cursorCall = dws.calls.filter(c => c[2] === 'members' && c.indexOf('--cursor') >= 0)[0];
  assert.ok(cursorCall, '第二页带 --cursor');
});

test('全部失败：状态 error、保留客户群清单、不抛错', async t => {
  const dir = tmpdir(t);
  writeSnapshot(dir, snapshot().groups);
  const fail = mockDws({
    members: () => ({ ok: false, message: 'auth required', auth: true, retryable: false }),
    search: () => ({ ok: false, message: 'auth required', auth: true, retryable: false }),
    lastMsg: () => ({ ok: false, message: 'auth required', auth: true, retryable: false })
  });
  const r = await run(dir, fail);
  assert.equal(r.ok, false);
  assert.equal(r.status, 'error');
  assert.equal(r.stats.groups, 3);
  assert.equal(r.stats.withMembers, 0);
  assert.equal(r.stats.withLink, 0);
  const d = JSON.parse(fs.readFileSync(path.join(dir, 'dingtalk-group-details.json'), 'utf8'));
  assert.equal(d.status, 'error');
  assert.equal(Object.keys(d.groups).length, 3);
});

test('缺少群目录：明确失败，不写半截产物', async t => {
  const dir = tmpdir(t);
  const r = await run(dir, mockDws({}));
  assert.equal(r.ok, false);
  assert.match(r.note, /dingtalk\.json/);
  assert.equal(fs.existsSync(path.join(dir, 'dingtalk-group-details.json')), false);
});
