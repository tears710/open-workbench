'use strict';
/* 战略机会模型（assets/models/opportunity-model.js）口径测试：
 * 轨道白名单 / 证据校验 / 跨群聚合 / 驾驶舱视图筛选。纯函数，不依赖 DOM。 */
const test = require('node:test');
const assert = require('node:assert');
const OM = require('../../assets/models/opportunity-model');

const LINES = [
  '[2026-11-04 10:00:00] 王工: 车机语音这块下个月要扩到 40 万辆车，先看并发能不能扛。',
  '[2026-11-04 10:02:00] 李工: 另外训练数据想直接放 OSS，别再拷来拷去了。'
];

test('轨道：只认白名单，字符串/数组都能归一，最多 3 个', () => {
  assert.deepEqual(OM.trackIds(['delta', 'beta', 'unknown', 'seats', 'physical']), ['delta', 'beta', 'seats']);
  assert.deepEqual(OM.trackIds('delta, nope，alpha'), ['delta', 'alpha']);
  assert.deepEqual(OM.trackIds([]), []);
  assert.equal(OM.TRACK.delta.pillar, 'δ 德尔塔');
});

test('证据校验：原话可定位并回填时间/发送人；省略号分段；查不到不冒充原话', () => {
  const ok = OM.verifyEvidence(LINES, '车机语音这块下个月要扩到 40 万辆车');
  assert.equal(ok.verified, true);
  assert.equal(ok.at, '2026-11-04 10:00:00');
  assert.equal(ok.sender, '王工');

  const split = OM.verifyEvidence(LINES, '扩到 40 万辆车…训练数据想直接放 OSS');
  assert.equal(split.verified, true);
  assert.equal(split.sender, '王工');

  assert.equal(OM.verifyEvidence(LINES, '客户已经决定采购 1000 席').verified, false);
  assert.equal(OM.verifyEvidence(LINES, '').verified, false);
});

test('归一：客户/标题/轨道缺一不可；fit 夹到 0-100；默认值兜底', () => {
  assert.equal(OM.normalize({ customer: '示例客户甲', title: '扩容', tracks: [] }), null);
  assert.equal(OM.normalize({ customer: '', title: '扩容', tracks: ['delta'] }), null);
  assert.equal(OM.normalize({ customer: '示例客户甲', title: '', tracks: ['delta'] }), null);

  const it = OM.normalize({ title: '车机语音 Agent 扩容', tracks: ['delta'], fit: 180, confidence: 'x', stage: 'x' },
    { cust: '中国示例客户甲', group: '示例客户甲群', lastAt: '2026-11-04 10:00:00' });
  assert.equal(it.customer, '中国示例客户甲');
  assert.equal(it.fit, 100);
  assert.equal(it.confidence, 'mid');
  assert.equal(it.stage, 'signal');
  assert.equal(it.groups[0].name, '示例客户甲群');
  assert.ok(it.id);
});

function group(name, cust, list, lastAt) {
  return { group: name, cust: cust, lastAt: lastAt || '2026-11-04 10:00:00', ai: { opportunities: list } };
}

test('跨群聚合：同客户+同轨道+同标题合并，fit/置信取高，证据取已校验', () => {
  const a = OM.normalize({ customer: '中国示例客户甲', title: '车机语音 Agent 扩容', tracks: ['delta'], fit: 60, confidence: 'low', stage: 'signal', evidence: '扩到 40 万辆车', evidenceVerified: false }, { group: 'A群' });
  const b = OM.normalize({ customer: '中国示例客户甲', title: '车机语音Agent扩容', tracks: ['delta'], fit: 82, confidence: 'high', stage: 'explore', evidence: '扩到 40 万辆车', evidenceVerified: true, evidenceAt: '2026-11-04 10:00:00', evidenceSender: '王工' }, { group: 'B群' });
  const out = OM.aggregate([group('A群', '中国示例客户甲', [a]), group('B群', '中国示例客户甲', [b])]);
  assert.equal(out.length, 1);
  assert.equal(out[0].fit, 82);
  assert.equal(out[0].confidence, 'high');
  assert.equal(out[0].stage, 'explore');
  assert.equal(out[0].evidenceVerified, true);
  assert.equal(out[0].evidenceSender, '王工');
  assert.deepEqual(out[0].groups.map(g => g.name).sort(), ['A群', 'B群']);

  /* 同一客户 + 同轨道 + 同一条原话，即使标题换了措辞也只留一张卡 */
  const c = OM.normalize({ customer: '中国示例客户甲', title: '座舱场景梳理', tracks: ['delta'], fit: 50, evidence: '扩到 40 万辆车', evidenceVerified: true }, { group: 'C群' });
  const dup = OM.aggregate([group('A群', '中国示例客户甲', [a]), group('C群', '中国示例客户甲', [c])]);
  assert.equal(dup.length, 1);
  assert.equal(dup[0].fit, 60);
});

test('视图：按轨道筛选、计数、高匹配数、战略摘要；未配置返回 null', () => {
  const ops = {
    fetchedAt: '2026-11-05T02:00:00.000Z',
    status: 'ok',
    strategy: { updatedAt: '2026-10-15', headline: 'Agentic AI × Physical AI', paths: ['Agentic AI'], tracks: [] },
    stats: { groups: 20, aiCalls: 8 },
    groups: [
      group('A群', '示例客户甲', [
        OM.normalize({ customer: '示例客户甲', title: '车机语音 Agent 扩容', tracks: ['delta'], fit: 82, confidence: 'high', stage: 'explore' }, { group: 'A群' }),
        OM.normalize({ customer: '示例客户甲', title: '训练数据入 OSS', tracks: ['beta'], fit: 66 }, { group: 'A群' })
      ]),
      group('B群', '华熙', [
        OM.normalize({ customer: '华熙', title: '千问办公席位', tracks: ['seats'], fit: 55 }, { group: 'B群' })
      ])
    ]
  };
  const all = OM.view({ ops: ops }, {});
  assert.equal(all.total, 3);
  assert.equal(all.customers, 2);
  assert.equal(all.high, 1);
  assert.equal(all.counts.delta, 1);
  assert.equal(all.counts.beta, 1);
  assert.equal(all.counts.seats, 1);
  assert.equal(all.strategy.headline, 'Agentic AI × Physical AI');

  const onlyDelta = OM.view({ ops: ops }, { track: 'delta' });
  assert.equal(onlyDelta.shown.length, 1);
  assert.equal(onlyDelta.shown[0].title, '车机语音 Agent 扩容');

  assert.equal(OM.view({ ops: { status: 'unconfigured' } }, {}), null);
});
