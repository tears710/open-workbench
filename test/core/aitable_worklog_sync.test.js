'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const sync = require('../../tools/sync/aitable_worklog_sync.js');

const cfg = { fields: {
  title:{id:'title'}, date:{id:'date'}, customer:{id:'customer'}, category:{id:'category'}, topic:{id:'topic'},
  stage:{id:'stage'}, stageSource:{id:'stageSource'}, confidence:{id:'confidence'}, pattern:{id:'pattern'},
  source:{id:'source'}, sourceKey:{id:'sourceKey'}, status:{id:'status'}, deliverable:{id:'deliverable'}, note:{id:'note'}
}};

test('extracts JSON from DWS warning and pagination output', () => {
  assert.deepEqual(sync.parseJsonOutput('warning\n[pagination] done\n{"data":{"complete":true}}\n'), {data:{complete:true}});
});

test('normalizes AI table cell values and preserves manual stage', () => {
  const row = sync.normalizeRemote({ recordId:'rec1', cells:{
    title:'客户方案', date:'2026-10-10T00:00:00+08:00', customer:'客户甲', category:{name:'客户项目'},
    stage:{name:'04 方案与架构'}, stageSource:{name:'人工'}, confidence:{name:'高'}, pattern:{name:'材料制作与优化'},
    source:{name:'手工'}, sourceKey:'manual-1', status:{name:'有效'}, deliverable:{text:'材料',link:'https://example.com'}
  }}, cfg);
  assert.equal(row.date, '2026-10-10');
  assert.equal(row.stageOverride, 'solution');
  assert.equal(row.confidence, 'high');
  assert.equal(row.deliverable, 'https://example.com');
});

test('source cells never overwrite manually maintained stage fields', () => {
  const cells = sync.cellsForSource({ title:'任务', date:'2026-10-10', category:'客户项目', sourceKey:'k1', stageId:'validate', confidence:'high', repeatPattern:'测算与报价' }, cfg, { stageSource:'人工' });
  assert.equal(cells.stage, undefined);
  assert.equal(cells.stageSource, undefined);
  assert.equal(cells.title, '任务');
});

test('detects duplicate source keys', () => {
  assert.deepEqual(sync.duplicateKeys([{sourceKey:'a'},{sourceKey:'a'},{sourceKey:'b'}]), ['a']);
});

test('computes added updated unchanged and deleted records', () => {
  const rowA = {recordId:'a',title:'A'}, rowB = {recordId:'b',title:'B'};
  const first = sync.syncDiff({records:{}}, [rowA,rowB]);
  assert.equal(first.added, 2);
  const previous = {modelVersion:'2026-10-10',records:first.records};
  const second = sync.syncDiff(previous, [rowA,{recordId:'b',title:'B2'}]);
  assert.equal(second.unchanged, 1);
  assert.equal(second.updated, 1);
  const third = sync.syncDiff({modelVersion:'2026-10-10',records:second.records}, [rowA]);
  assert.equal(third.deleted, 1);
});

test('redacts unmasked credential-like values but keeps masked marker', () => {
  assert.equal(sync.redact('token=secret-value'), '[已脱敏]');
  assert.equal(sync.redact('token***'), 'token***');
});

test('inboxToRows: rule-classified rows with stable sourceKey and low confidence', () => {
  const rows = sync.inboxToRows([
    { sourceKey: 'qoder:Qoder:abc', date: '2026-10-12', title: '部署与上线验证' },
    { sourceKey: 'qoder:QwenWorkCN:def', date: '2026-10-13', title: '调研对比选型' },
    { sourceKey: '', date: '2026-10-13', title: '缺 sourceKey 应被跳过' }
  ]);
  assert.equal(rows.length, 2);
  const r = rows[0];
  assert.equal(r.sourceKey, 'qoder:Qoder:abc');
  assert.equal(r.sourceChannel, 'Qoder历史');
  assert.equal(r.confidence, 'low');
  assert.equal(r.status, '有效');
  assert.equal(r.customer, '');
  assert.ok(r.stageId, '应有规则分类环节');
  assert.ok(r.repeatPattern, '应有重复模式');
  assert.equal(rows[1].stageId, 'discovery');
});
