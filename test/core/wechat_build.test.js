'use strict';
/* 客户触发构建（微信）：范围文件模型 + 适配器并入 + 图谱只画圈选范围
 * 红线：只落会话 id 与窗口（不复制正文）；私聊合成 single 群形态；未解析/快照缺失不伪造。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const scope = require('../../scripts/lib/wechat/scope');
const wxAdapter = require('../../scripts/lib/ontology/adapters/wxdump');
const GM = require('../../assets/models/graph-model');

test('scope：读写归一 · 摘要裁剪 · 窗口与 id 形态', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wxscope-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  assert.deepEqual(scope.read(dir), { bindings: {}, scopes: {} }, '缺文件回落空文档');
  scope.write(dir, {
    bindings: { 'r1@chatroom': { custKeys: ['示例客户甲'], note: '' } },
    scopes: { 示例客户甲: { groups: ['r1@chatroom'], singles: ['wxid_a'], windowDays: 7, at: '2026-11-01T00:00:00.000Z', addedBindings: ['r1@chatroom'] } }
  });
  const doc = scope.read(dir);
  assert.deepEqual(doc.bindings['r1@chatroom'].custKeys, ['示例客户甲']);
  const st = fs.statSync(path.join(dir, 'tools', 'wechat_groups.json'));
  assert.equal(st.mode & 0o777, 0o600, '范围含会话标识，文件必须 0600');

  const sum = scope.summary(doc.scopes);
  assert.deepEqual(sum['示例客户甲'].groups, ['r1@chatroom']);
  assert.deepEqual(sum['示例客户甲'].singles, ['wxid_a']);
  assert.equal(sum['示例客户甲'].windowDays, 7);
  assert.equal(sum['示例客户甲'].addedBindings, undefined, '摘要不下发内部回滚字段');

  assert.equal(scope.windowOf(7), 7);
  assert.equal(scope.windowOf(0), 0);
  assert.equal(scope.windowOf(14), 30, '非法窗口回落 30 天');
  assert.equal(scope.isRoomId('123@chatroom'), true);
  assert.equal(scope.isRoomId('123@im.chatroom'), true);
  assert.equal(scope.isWxId('wxid_a.b'), true);
  assert.equal(scope.isWxId('123@chatroom'), false, '群 id 不算私聊 wxid');
  assert.equal(scope.isWxId('bad id'), false);
});

test('applyScopes：圈选群落 confirmed + 窗口消息量；私聊合成 single 会话与对端人', () => {
  const pack = {
    groups: [{ id: 'group:wx:r1', platform: 'wechat', name: '示例客户甲项目群', memberCount: 10, msgCount7: 3, lastMsgAt: '', awaiting: 0, tags: [] }],
    persons: [], activeIn: [], belongsTo: []
  };
  const snap = {
    updatedAt: 'x',
    groups: [{ id: 'r1', name: '示例客户甲项目群', custKeys: [], memberCount: 10, msg: { d7: 5, d30: 9, all: 20 }, lastMsgAt: 1760000000, atMe: { all: 0, unreplied: false } }],
    singles: [{ id: 'wxid_a', name: '王芳', msg: { d7: 2, d30: 6, all: 10 }, lastMsgAt: 1760000000, unreplied: true, unread: 2 }]
  };
  const scopes = { 示例客户甲: { groups: ['r1'], singles: ['wxid_a'], windowDays: 7, at: '2026-11-01T00:00:00.000Z' } };
  const out = wxAdapter.applyScopes(pack, snap, scopes);

  const r1 = out.groups.filter(g => g.id === 'group:wx:r1')[0];
  assert.deepEqual(r1.custKeys, ['示例客户甲']);
  assert.equal(r1.custStatus, 'confirmed');
  assert.equal(r1.scopeWindow, 7);
  assert.equal(r1.msgWin, 5, '窗口 7 天取 d7');

  const s = out.groups.filter(g => g.id === 'group:wx:wxid_a')[0];
  assert.ok(s, '私聊合成入 pack');
  assert.equal(s.single, true);
  assert.equal(s.memberCount, 2);
  assert.equal(s.awaiting, 1, '未回信号');
  assert.equal(s.msgWin, 2);
  assert.equal(s.msgAll, 10);
  assert.match(s.lastMsgAt, /^\d{4}-\d{2}-\d{2}T/, '秒级时间戳转 ISO');
  assert.ok(out.persons.some(p => p.id === 'person:wx:wxid_a'), '对端人立户');
  assert.ok(out.activeIn.some(a => a.person === 'person:wx:wxid_a' && a.group === 'group:wx:wxid_a' && a.basis === 'fact'));

  /* 多个客户选同一会话：custKeys 合并，窗口取最新构建 */
  const two = wxAdapter.applyScopes(
    { groups: [], persons: [], activeIn: [] },
    { groups: [], singles: [] },
    {
      示例客户甲: { groups: ['r1'], windowDays: 7, at: '2026-10-01T00:00:00.000Z' },
      示例客户癸: { groups: ['r1'], windowDays: 30, at: '2026-11-01T00:00:00.000Z' }
    }
  );
  const g1 = two.groups.filter(g => g.id === 'group:wx:r1')[0];
  assert.deepEqual(g1.custKeys.sort(), ['示例客户癸', '示例客户甲'].sort());
  assert.equal(g1.scopeWindow, 30, '最新构建的窗口生效');

  /* 快照已刷新且会话不在：不凭旧范围伪造 */
  const gone = wxAdapter.applyScopes(
    { groups: [], persons: [], activeIn: [] },
    { groups: [], singles: [] },
    { 示例客户甲: { groups: [], singles: ['wxid_ghost'], windowDays: 7, at: '2026-11-01T00:00:00.000Z' } }
  );
  assert.equal(gone.groups.length, 0);
  assert.equal(wxAdapter.applyScopes({ groups: [{ id: 'group:wx:r9' }] }, null, null).groups.length, 1, '无范围保持原 pack');
});

test('wxRadialView：build 范围只画圈选的群/私聊，私聊计入 singles', () => {
  const eff = {
    objects: [
      { id: 'person:me', type: 'person', role: 'me', name: '我' },
      { id: 'customer:1', type: 'customer', name: '示例客户甲', profileKey: '示例客户甲' },
      { id: 'group:wx:r1', type: 'group', platform: 'wechat', name: '示例客户甲项目群', custKeys: ['示例客户甲'] },
      { id: 'group:wx:r2', type: 'group', platform: 'wechat', name: '其他群', custKeys: ['示例客户甲'] },
      { id: 'group:wx:wxid_a', type: 'group', platform: 'wechat', name: '王芳', single: true, custKeys: ['示例客户甲'], msgAll: 10, msgWin: 2, scopeWindow: 7, awaiting: 1 },
      { id: 'person:wx:wxid_a', type: 'person', platform: 'wechat', role: 'contact', name: '王芳' }
    ],
    links: [
      { type: 'bindsCustomer', from: 'group:wx:r1', to: 'customer:1', basis: 'confirmed' },
      { type: 'bindsCustomer', from: 'group:wx:r2', to: 'customer:1', basis: 'confirmed' },
      { type: 'bindsCustomer', from: 'group:wx:wxid_a', to: 'customer:1', basis: 'confirmed' },
      { type: 'activeIn', from: 'person:wx:wxid_a', to: 'group:wx:wxid_a', msgCount7: 2 }
    ],
    unresolved: []
  };
  const all = GM.wxRadialView(eff, { scope: 'all', peopleTop: 10 });
  assert.equal(all.stats.groups, 3);
  assert.equal(all.stats.singles, 1);
  assert.deepEqual(all.custOptions, [{ k: '示例客户甲', c: 3 }]);

  const built = GM.wxRadialView(eff, { scope: 'all', peopleTop: 10, build: { groups: ['r1'], singles: ['wxid_a'], windowDays: 7 } });
  assert.equal(built.stats.groups, 2, '未圈选的群不画');
  const ids = built.nodes.filter(n => n.kind === 'group').map(n => n.id).sort();
  assert.deepEqual(ids, ['group:wx:r1', 'group:wx:wxid_a']);
  assert.equal(built.stats.singles, 1);
  const sg = built.nodes.filter(n => n.id === 'group:wx:wxid_a')[0];
  assert.equal(sg.data.single, true, '私聊标记透出到节点');
  assert.equal(sg.data.msgWin, 2);
  assert.equal(built.links.filter(l => l.k === 'gcust').length, 2);
  assert.equal(built.links.filter(l => l.k === 'pgrp').length, 1);

  /* 空范围对象不生效（避免把整个视图清空） */
  const emptyBuild = GM.wxRadialView(eff, { scope: 'all', build: { groups: [], singles: [] } });
  assert.equal(emptyBuild.stats.groups, 3);
});
