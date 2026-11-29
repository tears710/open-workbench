'use strict';
/* 钉钉当日台账 → AI 表格上推（tools/sync/aitable_dttask_sync.js）：行构造 / 幂等 / 自愈 / 护栏 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const sync = require('../../tools/sync/aitable_dttask_sync.js');

const DAY = '2026-10-16';
const CID = 'cid-RAW-CONVERSATION-ID-abcdef';

function tmpdir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function view() {
  return {
    version: 2, day: DAY,
    conversations: [
      {
        id: CID, name: '【客】示例客户戊-千问办公支持群', single: false, custKeys: ['上海示例客户戊'], customerStatus: 'matched',
        bte: false, btePersons: [], msgCount: 6, unreplied: true, unrepliedCount: 6,
        unrepliedSinceMs: 1792129080000, lastSender: '李大志', atMeCount: 1, partial: false,
        lastMsgAtMs: 1792132620000,
        tasks: [{
          id: 'dtt-31e6a81c2bb6ab', title: '这个问题尽快给解决一下吧', aiTitle: '尽快推进解决群内反馈问题',
          summary: '@示例用户 好的，这个问题尽快给解决一下吧', category: 'mention', priority: 'medium', score: 4,
          reasons: ['@我 +3', '截止时间（尽快） +1'], sender: '潘炫筱', at: '2026-10-16 13:26:07',
          atMs: 1792128367000, atMe: true, dueHint: '尽快', models: []
        }]
      },
      {
        id: 'cid-plain', name: '内部摸鱼群', single: false, custKeys: [], customerStatus: 'pending',
        bte: false, btePersons: [], msgCount: 2, unreplied: false, unrepliedCount: 0,
        unrepliedSinceMs: null, lastSender: '', atMeCount: 0, partial: true, lastMsgAtMs: 1792130000000, tasks: []
      }
    ]
  };
}
/* 测试用配置：字段 id 用 f-<key>，与实际建表后回读的 id 形状无关（映射逻辑一致即可） */
function testConfig(over) {
  const cfg = { baseId: 'base1', baseName: 'B', tables: {} };
  for (const spec of ['conv', 'task']) {
    cfg.tables[spec] = { tableId: spec === 'conv' ? 'tbl-conv' : 'tbl-task', tableName: spec === 'conv' ? '钉钉会话台账' : '与我有关任务', fields: {} };
    for (const key of sync.REQUIRED_FIELDS[spec]) {
      const type = key === 'day' || key === 'since' || key === 'lastMsgAt' || key === 'at' ? 'date'
        : ['unreplied', 'partial', 'atMe'].includes(key) ? 'checkbox'
          : ['msgCount', 'unrepliedCount', 'score'].includes(key) ? 'number'
            : ['kind', 'custState', 'category', 'priority'].includes(key) ? 'singleSelect' : 'text';
      cfg.tables[spec].fields[key] = { id: `${spec}-${key}`, name: key, type };
    }
  }
  return Object.assign(cfg, over || {});
}
function writeConfig(dir, cfg) {
  const fp = path.join(dir, 'aitable_dttask.json');
  fs.writeFileSync(fp, JSON.stringify(cfg));
  return fp;
}
/* 假 dws：schema 回读 / 键映射查询 / upsert 落盘；可注入一次性失败与字段漂移 */
function makeDws(opts) {
  const o = opts || {};
  const cfg = o.cfg || testConfig();
  const calls = [];
  const remote = { 'tbl-conv': new Map(), 'tbl-task': new Map() };
  const upserts = [];
  let seq = 0;
  let failUpserts = o.failNextUpsert || 0;
  const dws = async args => {
    calls.push(args.join(' '));
    if (args[0] === 'aitable' && args[1] === 'table' && args[2] === 'get') {
      return {
        data: {
          tables: ['conv', 'task'].map(spec => ({
            tableId: cfg.tables[spec].tableId,
            tableName: cfg.tables[spec].tableName,
            fields: Object.entries(cfg.tables[spec].fields).map(([key, f]) => ({
              fieldId: f.id,
              fieldName: o.drift && o.drift.spec === spec && o.drift.key === key ? o.drift.name : f.name,
              type: f.type
            }))
          }))
        }
      };
    }
    if (args[0] === 'aitable' && args[1] === 'record' && args[2] === 'query') {
      const tableId = args[args.indexOf('--table-id') + 1];
      const fid = args[args.indexOf('--field-ids') + 1];
      const records = Array.from((remote[tableId] || new Map()).entries())
        .map(([key, rid]) => ({ recordId: rid, cells: { [fid]: key } }));
      return { data: { complete: true, fetchedCount: records.length, records } };
    }
    if (args[0] === 'aitable' && args[1] === 'record' && args[2] === 'upsert') {
      // 失败注入（模拟 recordId 失效等写入错误）；抛错前先在「漂移」场景下不应到达此处
      if (failUpserts > 0) { failUpserts -= 1; throw new Error('record not found'); }
      const tableId = args[args.indexOf('--table-id') + 1];
      const file = args[args.indexOf('--records-file') + 1];
      const records = JSON.parse(fs.readFileSync(file, 'utf8'));
      upserts.push({ tableId, records });
      const keyFid = tableId === 'tbl-conv' ? 'conv-convKey' : 'task-taskKey';
      for (const rec of records) {
        const key = rec.cells[keyFid];
        if (rec.recordId) remote[tableId].set(key, rec.recordId);
        else if (!remote[tableId].has(key)) remote[tableId].set(key, `rec-${++seq}`);
      }
      return { data: { createdRecordIds: [], updatedRecordIds: [] } };
    }
    throw new Error('unexpected dws call: ' + args.join(' '));
  };
  dws.calls = calls;
  dws.upserts = upserts;
  dws.remote = remote;
  return dws;
}
function runOpts(dir, over) {
  return Object.assign({ dataDir: path.join(dir, 'data'), confirm: false, configFile: writeConfig(dir, testConfig()) }, over || {});
}
function putView(dir, v) {
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'data', 'dingtalk-today.json'), JSON.stringify(v));
}

test('行键哈希化：会话键/任务键不含原始 CID，同日稳定', () => {
  const convKey = sync.convKeyOf(CID, DAY);
  assert.equal(convKey, 'dtconv:2026-10-16:' + require('node:crypto').createHash('sha1').update(CID).digest('hex').slice(0, 12));
  assert.ok(!convKey.includes('RAW'));
  assert.equal(sync.taskKeyOf('dtt-x', DAY), 'dttask:2026-10-16:dtt-x');
});

test('会话行：未回复携等待起始；已回复清空等待起始（空串）；CID 不进 cells', () => {
  const [a, b] = view().conversations;
  const ra = sync.convRow(a, DAY), rb = sync.convRow(b, DAY);
  assert.equal(ra.cells.unreplied, true);
  assert.equal(ra.cells.unrepliedCount, 6);
  assert.equal(ra.cells.since, 1792129080000);
  assert.equal(ra.cells.kind, '群');
  assert.equal(ra.cells.custState, '已关联');
  assert.equal(ra.cells.customers, '上海示例客户戊');
  assert.equal(rb.cells.unreplied, false, '已回复');
  assert.equal(rb.cells.unrepliedCount, 0);
  assert.equal(rb.cells.since, '', '已回复必须显式清空等待起始（null 无效，实测）');
  assert.equal(rb.cells.partial, true);
  assert.ok(!JSON.stringify(ra).includes(CID), 'CID 不得出现在任何 cell');
});

test('任务行：AI 标题优先、类别/优先级中文化、线索合并且字段可脱敏', () => {
  const t = view().conversations[0].tasks[0];
  const row = sync.taskRow(t, { name: '群A' }, DAY);
  assert.equal(row.cells.title, '尽快推进解决群内反馈问题');
  assert.equal(row.cells.rawTitle, '这个问题尽快给解决一下吧');
  assert.equal(row.cells.category, '@我');
  assert.equal(row.cells.priority, '中');
  assert.equal(row.cells.reasons, '@我 +3、截止时间（尽快） +1');
  assert.equal(row.cells.at, 1792128367000);
  assert.equal(row.cells.conv, '群A');
  assert.equal(sync.taskRow({ id: 'dtt-1', title: 'x', sender: 'token=secret-value', atMs: 1 }, { name: 'n' }, DAY).cells.sender, '[已脱敏]');
});

test('pendingOf：内容未变不计入待推；recordId 缓存复用', () => {
  const rows = sync.buildRows(view());
  const empty = sync.pendingOf(rows.conv, {});
  assert.equal(empty.pending.length, 2);
  assert.equal(empty.unchanged, 0);
  const cached = {};
  for (const r of empty.pending) cached[r.sourceKey] = { recordId: 'rec-x', hash: r.hash };
  const again = sync.pendingOf(rows.conv, cached);
  assert.equal(again.pending.length, 0);
  assert.equal(again.unchanged, 2);
  const changed = sync.buildRows(Object.assign(view(), { conversations: [Object.assign(view().conversations[0], { msgCount: 7 }), view().conversations[1]] }));
  const diff = sync.pendingOf(changed.conv, cached);
  assert.equal(diff.pending.length, 1);
  assert.equal(diff.pending[0].recordId, 'rec-x', '缓存 recordId 直接复用');
});

test('plan 模式：不调远端、不写 state', async t => {
  const dir = tmpdir(t, 'dttask-');
  putView(dir, view());
  const dws = makeDws();
  const r = await sync.run(runOpts(dir, { dws }));
  assert.equal(r.ok, true);
  assert.equal(r.confirm, false);
  assert.equal(r.tables.conv.create, 2);
  assert.equal(r.tables.task.create, 1);
  assert.equal(dws.calls.length, 0, 'plan 不触网');
  assert.equal(fs.existsSync(path.join(dir, 'data', 'dttask.sync-state.json')), false);
});

test('push：cells 以 fieldId 写入 → 回读校验 → state 记 recordId；再跑零远端调用', async t => {
  const dir = tmpdir(t, 'dttask-');
  const cfg = testConfig();
  putView(dir, view());
  const dws = makeDws({ cfg });
  const r = await sync.run(runOpts(dir, { dws, confirm: true }));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.tables.conv.written, 2);
  assert.equal(r.tables.task.written, 1);
  /* upsert 的 cells 键必须是 fieldId，不是符号名 */
  const convBatch = dws.upserts.find(u => u.tableId === 'tbl-conv');
  assert.ok(convBatch.records.every(rec => Object.keys(rec.cells).every(k => k.startsWith('conv-'))), JSON.stringify(convBatch.records[0]));
  assert.equal(convBatch.records.length, 2);
  /* state 落盘 0600，含 recordId 与 hash */
  const st = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'dttask.sync-state.json'), 'utf8'));
  assert.equal(st.day, DAY);
  assert.equal(Object.keys(st.tables.conv.rows).length, 2);
  assert.ok(Object.values(st.tables.conv.rows).every(x => /^rec-/.test(x.recordId) && x.hash));
  /* 第二轮：全部 unchanged，且不再调远端 */
  const before = dws.calls.length;
  sync.resetSchemaCache();
  const r2 = await sync.run(runOpts(dir, { dws, confirm: true }));
  assert.equal(r2.tables.conv.unchanged, 2);
  assert.equal(r2.tables.conv.written, 0);
  assert.equal(dws.calls.length, before, '无变化不加调用');
});

test('push：upsert 失败（recordId 失效）→ 重查键映射自愈重试', async t => {
  const dir = tmpdir(t, 'dttask-');
  const cfg = testConfig();
  putView(dir, view());
  const dws = makeDws({ cfg });
  /* 先跑一轮拿到 recordId 缓存，再改内容并让远端行被「人工删除」 */
  await sync.run(runOpts(dir, { dws, confirm: true }));
  const stPath = path.join(dir, 'data', 'dttask.sync-state.json');
  const st = JSON.parse(fs.readFileSync(stPath, 'utf8'));
  dws.remote['tbl-conv'].clear();   /* 人工删行：缓存 recordId 全部失效 */
  const v2 = view();
  v2.conversations[1].msgCount = 9;
  putView(dir, v2);
  const failDws = makeDws({ cfg, failNextUpsert: 1 });
  failDws.remote['tbl-conv'] = dws.remote['tbl-conv'];
  failDws.remote['tbl-task'] = dws.remote['tbl-task'];
  const r = await sync.run(runOpts(dir, { dws: failDws, confirm: true }));
  assert.equal(r.ok, true, '自愈一次后成功：' + JSON.stringify(r));
  const st2 = JSON.parse(fs.readFileSync(stPath, 'utf8'));
  assert.equal(Object.keys(st2.tables.conv.rows).length, 2);
  assert.equal(JSON.stringify(st2.tables.conv.rows).includes('rec-'), true);
});

test('push：字段漂移拒绝写入；缺快照 skipped', async t => {
  const dir = tmpdir(t, 'dttask-');
  const cfg = testConfig();
  putView(dir, view());
  sync.resetSchemaCache();
  const drifted = makeDws({ cfg, drift: { spec: 'conv', key: 'unreplied', name: '未回复(改)' } });
  drifted.remote['tbl-conv'] = new Map();
  const r = await sync.run(runOpts(dir, { dws: drifted, confirm: true }));
  assert.equal(r.ok, false);
  assert.match(r.note, /字段漂移/);
  /* 表结构校验是两表合一的前置门槛：漂移即整体不写、state 不推进 */
  const st = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'dttask.sync-state.json'), 'utf8'));
  assert.equal(Object.keys(st.tables.conv.rows).length, 0);
  assert.equal(Object.keys(st.tables.task.rows).length, 0);
  assert.equal(st.lastSuccessAt, '');

  sync.resetSchemaCache();
  const dir2 = tmpdir(t, 'dttask-');
  const r2 = await sync.run(runOpts(dir2, { dws: makeDws({ cfg }) }));
  assert.equal(r2.skipped, true);
  assert.match(r2.note, /dingtalk-today\.json/);
});

test('fieldId 映射缺失键即抛；行键冲突即抛', () => {
  const cfg = testConfig();
  assert.throws(() => sync.toFieldIds('conv', { nope: 1 }, cfg), /配置缺少字段映射/);
  const v = view();
  v.conversations.push(v.conversations[0]);
  assert.throws(() => sync.buildRows(v), /行键冲突/);
});

test('state 剪枝：只保留近 N 天的行缓存', () => {
  const rows = {
    'dtconv:2026-10-16:aaa': { recordId: 'r1', hash: 'h' },
    'dtconv:2026-10-01:bbb': { recordId: 'r2', hash: 'h' },
    'dttask:2026-10-14:ccc': { recordId: 'r3', hash: 'h' }
  };
  const pruned = sync.pruneRows(rows, sync.cutoffOf('2026-10-16'));
  assert.deepEqual(Object.keys(pruned).sort(), ['dtconv:2026-10-16:aaa', 'dttask:2026-10-14:ccc']);
});
