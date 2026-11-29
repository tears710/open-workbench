'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const sync = require('../../tools/sync/aitable_business_sync.js');

test('plans create update unchanged without deleting remote-only rows', () => {
  const table = {name:'客户主数据'}, defs = {
    name:{id:'f1',type:'text'}, customerKey:{id:'f2',type:'text'}, valueScore:{id:'f3',type:'number'}
  };
  const local = [
    {name:'甲',customerKey:'c1',valueScore:10},
    {name:'乙',customerKey:'c2',valueScore:20},
    {name:'丙',customerKey:'c3',valueScore:30}
  ];
  const remote = [
    {recordId:'r1',values:{name:'甲',customerKey:'c1',valueScore:10}},
    {recordId:'r2',values:{name:'乙旧',customerKey:'c2',valueScore:20}},
    {recordId:'r4',values:{name:'仅远端',customerKey:'c4',valueScore:1}}
  ];
  const p = sync.planTable(table, defs, local, 'customerKey', remote);
  assert.equal(p.creates.length, 1);
  assert.equal(p.updates.length, 1);
  assert.equal(p.unchanged.length, 1);
  assert.deepEqual(p.remoteOnly, ['c4']);
});

test('ignores collection timestamps when business fields are unchanged', () => {
  const defs = { key:{id:'k',type:'text'}, value:{id:'v',type:'number'}, sourceUpdatedAt:{id:'t',type:'date',config:{formatter:'YYYY-MM-DD HH:mm:ss'}} };
  const p = sync.planTable({name:'测试表'}, defs, [{key:'1',value:2,sourceUpdatedAt:'2026-10-10T10:00:00Z'}], 'key', [{recordId:'r1',values:{key:'1',value:2,sourceUpdatedAt:'2026-10-10T09:00:00Z'}}], ['sourceUpdatedAt']);
  assert.equal(p.updates.length, 0);
  assert.equal(p.unchanged.length, 1);
});

test('builds stable customer aliases and links PPL to customerKey', () => {
  const sources = {
    custFetchedAt: Date.parse('2026-10-10T08:00:00Z'),
    pool:[{name:'甲科技有限公司',cid:'cid1',ecid:'ecid1',gc:'GC1',lmGaap:100,gaapD:5,gaapDRate:0.1,biz:'软件',area:'山东'}],
    profiles:{'甲科技':{ecid:'ecid1',pool:'甲科技有限公司',value:{layerLabel:'KA',sumScore:88,finRound:'A轮'},hr:{compStaff:200,keyRecruit:'算法'}}},
    ppl:{fetchedAt:'2026-10-10T08:00:00Z',rows:[{projectId:'p1',projectName:'项目1',customerName:'甲科技有限公司',cid:'cid1',ecid:'ecid1',projectPrice:1000,inPool:true}]}
  };
  const built = sync.buildBusinessRows(sources, []);
  assert.equal(built.customers.length, 1);
  assert.equal(built.metrics.length, 1);
  assert.equal(built.projects.length, 1);
  assert.equal(built.projects[0].customerKey, built.customers[0].customerKey);
  assert.ok(built.aliases.some(x => x.type === 'ECID' && x.value === 'ecid1'));
  assert.ok(built.aliases.some(x => x.type === '短名' && x.value === '甲科技'));
});

test('reuses customerKey from existing alias rows', () => {
  const sources = {custFetchedAt:Date.now(),pool:[{name:'甲公司',cid:'cid1',lmGaap:0,gaapD:0,gaapDRate:0}],profiles:{},ppl:{rows:[]}};
  const remote = [{recordId:'r1',values:{type:'CID',value:'cid1',customerKey:'cust:fixed',active:true}}];
  const built = sync.buildBusinessRows(sources, remote);
  assert.equal(built.customers[0].customerKey, 'cust:fixed');
});

test('metrics statDate 用本地日：北京 0-8 点采集不再落到 UTC 前一日', () => {
  const ts = Date.parse('2026-10-10T17:30:00Z'); // 北京 2026-10-11 01:30，UTC 日为 10-10
  const sources = { custFetchedAt: ts, pool: [{ name: '甲公司', cid: 'cid1', lmGaap: 0, gaapD: 0, gaapDRate: 0 }], profiles: {}, ppl: { rows: [] } };
  const built = sync.buildBusinessRows(sources, []);
  const d = new Date(ts), expect = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  assert.equal(built.metrics[0].statDate, expect);
  assert.match(built.metrics[0].key, new RegExp(':' + expect + '$'), '主键必须带本地业务日');
});

test('M8: 采集判活优先解析 ##REFRESH_JSON## 标记行，文案正则只作兜底', () => {
  assert.equal(sync.refreshNotSubmittable('  ✓ ok   …\n  全部源刷新完成。\n##REFRESH_JSON## {"error":0,"degraded":0,"unconfigured":0,"disabled":0}'), false, '全 ok 放行');
  assert.equal(sync.refreshNotSubmittable('  ⚠ 1 个源失败（独立降级，已保留旧快照）\n##REFRESH_JSON## {"error":1,"degraded":0}'), true, '标记行 error>0 拒绝');
  assert.equal(sync.refreshNotSubmittable('  △ 1 个源降级\n##REFRESH_JSON## {"error":0,"degraded":1}'), true, '标记行 degraded>0 拒绝');
  assert.equal(sync.refreshNotSubmittable('  ✗ error   某源失败'), true, '无标记行（老版本 refresh）回退文案正则');
  assert.equal(sync.refreshNotSubmittable('  全部源刷新完成。'), false, '无标记行且无失败文案放行');
});

test('redacts unmasked secrets from business text', () => {
  assert.equal(sync.redact('password=abc123'), '[已脱敏]');
  assert.equal(sync.redact('token***'), 'token***');
});
