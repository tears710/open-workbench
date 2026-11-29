'use strict';
/* 客户找过来商机识别：意图打分 / 任意 PPL 覆盖 / 窗口 / 多源合并 / 快照读写 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const oppty = require('../../scripts/lib/oppty/inbound');

const NOW = new Date(2026, 10, 9, 10, 0, 0).getTime(); /* 2026-11-09 */
const DAY = 86400000;
const PROFILES = { 示例机械: { ecid: 'e-shan' }, 示例客户丁: { ecid: '' } };
const PPL = [
  { poolName: '示例机械有限公司', projectName: '座舱 AI', projectStageNameCn: '商务方案', ecid: 'e-shan' },
  { poolName: '矩云科技', projectName: 'AICoding', projectStageNameCn: '潜在商机', ecid: '' }
];

test('compact / scoreText：剥离公司后缀，采购/扩容为正，运维噪声为负', () => {
  assert.equal(oppty.compact('示例机械有限公司'), '山东示例机械机械');
  assert.equal(oppty.scoreText('麻烦报价一下，预算多少？').intent, 'quote');
  assert.ok(oppty.scoreText('麻烦给个报价？').score >= 6);
  assert.ok(oppty.scoreText('帮忙看下报错，登录不了').score < 0);
  assert.equal(oppty.scoreText('客户想扩容并发').intent, 'expand');
});

test('pplFor：任意阶段 PPL 都算已立项，按最高阶段回填', () => {
  const idx = { list: PPL.map(r => ({ row: r, names: [oppty.compact(r.poolName)], ecid: r.ecid })), byEcid: {}, profiles: PROFILES };
  const hit = oppty.pplFor('示例机械', idx);
  assert.equal(hit.covered, true);
  assert.equal(hit.stage, '商务方案');
  assert.equal(oppty.pplFor('示例客户丁', idx).covered, false);
});

test('compose：群聊 + 微信同客户合并，未立项与已立项分开', () => {
  const doc = oppty.compose({
    now: NOW,
    profiles: PROFILES,
    pplRows: PPL,
    ops: {
      opportunities: [
        { id: 'o1', customer: '示例客户丁', title: 'TokenHub 扩容', need: '客户要做扩容，问并发能否提到 200', evidence: '客户在群里问扩容', confidence: 'high', evidenceAt: NOW - 2 * DAY, groups: [{ name: '示例客户丁TokenHub' }] },
        { id: 'o2', customer: '示例机械', title: '座舱 AI 方案', need: '方案选型', evidence: '客户确认方案', confidence: 'mid', evidenceAt: NOW - 3 * DAY, groups: [{ name: '示例机械-座舱' }] }
      ]
    },
    dingtalk: { groups: [{ id: 'cid1', name: '示例客户丁TokenHub' }] },
    wechat: {
      todos: [{ custKeys: ['示例客户丁'], groupName: '示例客户丁TokenHub', text: '那这样的话你们还参与么？', fromName: '客户张总', at: NOW - DAY, groupId: 'wx1' }],
      groups: []
    },
    today: { conversations: [] },
    minutes: { status: 'ok', items: [] }
  });
  const qilu = doc.items.find(x => x.customer === '示例客户丁');
  assert.ok(qilu, '示例客户丁应出现在商机里');
  assert.equal(qilu.ppl.covered, false);
  assert.equal(qilu.signalCount, 2);
  assert.equal(doc.stats.uncovered, 1);
  const shantui = doc.items.find(x => x.customer === '示例机械');
  assert.equal(shantui.ppl.covered, true);
  assert.equal(doc.status, 'ok');
});

test('compose：窗口外的信号与内部群/同事发言被丢弃', () => {
  const doc = oppty.compose({
    now: NOW,
    profiles: PROFILES,
    pplRows: PPL,
    ops: { opportunities: [
      { id: 'old', customer: '示例客户丁', title: '报价', need: '报价', evidence: '报价', evidenceAt: NOW - 46 * DAY, groups: [] }
    ] },
    wechat: {
      todos: [
        { custKeys: ['示例客户丁'], groupName: '阿里云内部群', text: '这个方案报价多少？', fromName: '同事', at: NOW - DAY },
        { custKeys: ['示例客户丁'], groupName: '客户群', text: '这个方案报价多少？', fromName: '阿里云-示例用户', at: NOW - DAY }
      ],
      groups: []
    },
    today: { conversations: [] },
    minutes: { status: 'unconfigured', items: [] }
  });
  assert.equal(doc.items.length, 0);
  assert.equal(doc.sources.minutes.status, 'unconfigured');
});

test('compose：听记按参与人/标题匹配客户，摘要进意图打分', () => {
  const doc = oppty.compose({
    now: NOW,
    profiles: Object.assign({}, PROFILES, { 聚云科技: {} }),
    pplRows: PPL,
    ops: { opportunities: [] },
    wechat: { todos: [], groups: [] },
    today: { conversations: [] },
    minutes: {
      status: 'ok',
      items: [{
        id: 'm1', title: '聚云周会', participants: ['聚云科技-王总', '阿里云-示例用户'], summary: '客户计划扩容并发，下月做 POC 验证',
        todos: [{ text: '补充 POC 验证方案' }], startMs: NOW - 2 * DAY
      }]
    }
  });
  const hit = doc.items.find(x => x.customer === '聚云科技');
  assert.ok(hit, '参与人里的客户名应被识别');
  assert.equal(hit.source, 'minutes');
  assert.equal(hit.ppl.covered, false);
  assert.equal(doc.stats.bySource.minutes, 1);
});

test('compose：客户来信都已在 PPL 时 uncovered 为 0', () => {
  const doc = oppty.compose({
    now: NOW, profiles: PROFILES, pplRows: PPL,
    ops: { opportunities: [{ id: 'o2', customer: '示例机械', title: '扩容', need: '扩容', evidence: '扩容', evidenceAt: NOW - DAY, groups: [] }] },
    wechat: { todos: [], groups: [] }, today: { conversations: [] }, minutes: { status: 'ok', items: [] }
  });
  assert.equal(doc.stats.uncovered, 0);
  assert.equal(doc.stats.covered, 1);
});

test('detect/write：容忍 window.X= 无空格与行尾注释，产物双写', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-oppty-'));
  const data = path.join(root, 'data');
  fs.mkdirSync(data);
  const win = (file, global, obj) => fs.writeFileSync(path.join(data, file), '// 注释；带分号\nwindow.' + global + '=' + JSON.stringify(obj) + ';\n');
  win('ops.js', '__OPS__', { opportunities: [] });
  win('wechat.js', '__SA_WECHAT__', { todos: [], groups: [] });
  win('dingtalk.js', '__DINGTALK__', { groups: [] });
  win('ppl.js', '__PPL__', { rows: [] });
  win('cust_profiles.js', '__CUST_PROFILES__', {});
  fs.writeFileSync(path.join(data, 'dingtalk-today.json'), '{}');
  fs.writeFileSync(path.join(data, 'minutes.json'), JSON.stringify({ status: 'unconfigured', items: [] }));

  const doc = oppty.detect({ root: root, now: NOW });
  assert.equal(doc.status, 'ok');
  oppty.write(root, doc);
  assert.ok(fs.existsSync(path.join(data, 'oppty.json')));
  const js = fs.readFileSync(path.join(data, 'oppty.js'), 'utf8');
  assert.match(js, /window\.__OPPTY__ = /);
  assert.equal(JSON.parse(fs.readFileSync(path.join(data, 'oppty.json'), 'utf8')).version, oppty.VERSION);
});
