'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const config = require(path.join(root, 'scripts', 'lib', 'config'));
const provision = require(path.join(root, 'scripts', 'lib', 'aitable_provision'));
const schemasLib = require(path.join(root, 'scripts', 'lib', 'aitable_schemas'));

/* 测试写配置落点指到临时 ROOT（writeConfig 经 config.ROOT 动态解析） */
function withRoot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-provision-'));
  fs.mkdirSync(path.join(dir, 'tools'), { recursive: true });
  const prev = config.ROOT;
  config.ROOT = dir;
  t.after(() => { config.ROOT = prev; fs.rmSync(dir, { recursive: true, force: true }); });
  return dir;
}

function opt(args, flag) { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : ''; }

/* 有状态假 dws：base/table/field 全在内存，模拟 bootstrap + table get 读回 */
function fakeDws(state) {
  state = state || {};
  state.seq = state.seq || 0;
  state.bases = state.bases || [];
  state.tables = state.tables || [];
  state.createdTables = state.createdTables || [];
  return function run(args) {
    const a = args.join(' ');
    if (a.startsWith('auth status')) return { data: { authenticated: state.authed !== false } };
    if (a.startsWith('aitable base list')) return { data: { items: state.bases.map(b => ({ name: b.name, baseId: b.baseId })) } };
    if (a.startsWith('aitable +base-get')) {
      const bid = opt(args, '--base-id');
      return { data: { tables: state.tables.filter(t => t.baseId === bid).map(t => ({ name: t.name, tableId: t.tableId })) } };
    }
    if (a.startsWith('aitable +base-bootstrap')) {
      const name = opt(args, '--name');
      const tables = JSON.parse(opt(args, '--tables'));
      const baseId = 'b' + (++state.seq);
      state.bases.push({ name, baseId });
      for (const t of tables) {
        state.tables.push({ baseId, name: t.name, tableId: 't' + (++state.seq), fields: (t.fields || []).map(f => ({ fieldId: 'f' + (++state.seq), fieldName: f.fieldName, type: f.type })) });
      }
      return { data: { baseId } };
    }
    if (a.startsWith('aitable +table-bootstrap')) {
      const bid = opt(args, '--base-id'), name = opt(args, '--name');
      const fields = JSON.parse(opt(args, '--fields'));
      const tableId = 't' + (++state.seq);
      state.tables.push({ baseId: bid, name, tableId, fields: fields.map(f => ({ fieldId: 'f' + (++state.seq), fieldName: f.fieldName, type: f.type })) });
      state.createdTables.push(name);
      return { data: { tableId } };
    }
    if (a.startsWith('aitable table get')) {
      const ids = opt(args, '--table-ids').split(',');
      return { data: { tables: state.tables.filter(t => ids.indexOf(t.tableId) >= 0).map(t => ({ tableId: t.tableId, fields: t.fields })) } };
    }
    throw new Error('假 dws 未预期的调用：' + a);
  };
}

const ALL_IDS = schemasLib.list().map(s => s.id);

test('schema 登记与消费脚本必需字段常量对齐（防漂移）', () => {
  const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
  const arr = (src, re) => { const m = src.match(re); assert.ok(m, '常量未找到'); return Array.from(m[1].matchAll(/'([^']+)'/g)).map(x => x[1]); };

  /* worklog / custfiles / daily_report：id 映射，比 key 集 */
  const wl = arr(read('tools/sync/aitable_worklog_sync.js'), /REQUIRED_FIELDS = \[([^\]]+)\]/);
  assert.deepEqual(schemasLib.get('worklog').tables[0].fields.map(f => f.key).sort(), wl.sort());
  const cf = arr(read('tools/sync/aitable_custfiles_sync.js'), /REQUIRED_FIELDS = \[([^\]]+)\]/);
  assert.deepEqual(schemasLib.get('custfiles').tables[0].fields.map(f => f.key).sort(), cf.sort());
  const dr = arr(read('scripts/lib/report/index.js'), /READ_FIELDS = \[([^\]]+)\]/);
  assert.deepEqual(schemasLib.get('daily_report').tables[0].fields.map(f => f.key).sort(), dr.sort());

  /* dttask：双表各自对齐 */
  const dtSrc = read('tools/sync/aitable_dttask_sync.js');
  for (const key of ['conv', 'task']) {
    const keys = arr(dtSrc, new RegExp(key + ": \\[([\\s\\S]*?)\\]"));
    const tbl = schemasLib.get('dttask').tables.filter(t => t.key === key)[0];
    assert.deepEqual(tbl.fields.map(f => f.key).sort(), keys.sort(), 'dttask.' + key);
  }

  /* leads / relations / daily：名字映射，比必需字段名 */
  const leadsReq = arr(read('tools/sync/aitable_leads_sync.js'), /REQUIRED = \[([^\]]+)\]/);
  assert.deepEqual(schemasLib.get('leads').requiredNames.slice().sort(), leadsReq.sort());
  const relReq = arr(read('tools/sync/aitable_relations_sync.js'), /REQUIRED = \[([^\]]+)\]/);
  assert.deepEqual(schemasLib.get('relations').requiredNames.slice().sort(), relReq.sort());
  const dailyReq = arr(read('tools/fetch/aitable_daily_fetch.js'), /REQUIRED_FIELDS = \[([^\]]+)\]/);
  assert.deepEqual(schemasLib.get('daily').requiredNames.slice().sort(), dailyReq.sort());

  /* business：schema 文件存在且 4 表 */
  const biz = schemasLib.get('business');
  assert.equal(biz.tables.length, 4);
  assert.ok(biz.tables.every(t => t.fields.length > 0));
});

test('provision 全新建 base：12 表创建 + 8 配置写回 + 字段 id 映射正确', (t) => {
  const dir = withRoot(t);
  const run = fakeDws();
  const r = provision.provision(ALL_IDS, { run });
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
  assert.equal(r.configs.length, 8);
  assert.ok(r.baseId);

  const readCfg = f => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  const wl = readCfg('tools/aitable_worklog.json');
  assert.equal(wl.baseId, r.baseId);
  assert.equal(Object.keys(wl.fields).length, 14);
  assert.ok(wl.fields.title.id && wl.fields.title.name === '工作标题' && wl.fields.title.type === 'text');
  assert.equal(wl.fields.date.type, 'date');

  const leads = readCfg('tools/aitable_leads.json');
  assert.ok(leads.baseId && leads.tableId && !leads.fields, 'name 映射配置不含字段 id');
  assert.deepEqual(leads.priorityProvinces, ['北京', '山东', '河南', '山西', '河北'], 'extra 默认值补入');

  const dt = readCfg('tools/aitable_dttask.json');
  assert.ok(dt.tables.conv.tableId && dt.tables.task.tableId);
  assert.equal(Object.keys(dt.tables.task.fields).length, 15);

  const biz = readCfg('tools/aitable_business.json');
  assert.deepEqual(Object.keys(biz.tables).sort(), ['customerAliases', 'customerMetrics', 'customers', 'ppl']);
  assert.ok(biz.tables.customers.id && biz.tables.customers.name === '客户主数据');

  const daily = readCfg('tools/aitable_daily.json');
  assert.equal(daily.trendDays, 30);
  assert.equal(r.configs.every(c => c.missing.length === 0), true, '读回应覆盖全部字段');
});

test('provision 幂等：重跑全部复用，不再创建表；既有配置键保留', (t) => {
  const dir = withRoot(t);
  const state = {};
  const run = fakeDws(state);
  provision.provision(ALL_IDS, { run });
  const n0 = state.createdTables.length;
  /* 模拟用户已填写的自定义键 */
  const fp = path.join(dir, 'tools', 'aitable_custfiles.json');
  const j = JSON.parse(fs.readFileSync(fp, 'utf8'));
  j.dirAliases = { 我的目录: '客户甲' };
  fs.writeFileSync(fp, JSON.stringify(j));

  const r2 = provision.provision(ALL_IDS, { run });
  assert.equal(r2.ok, true);
  assert.equal(state.createdTables.length, n0, '二次运行不创建新表');
  assert.equal(r2.plan.every(p => p.action === 'reuse'), true);
  const cf = JSON.parse(fs.readFileSync(fp, 'utf8'));
  assert.deepEqual(cf.dirAliases, { 我的目录: '客户甲' }, '既有自定义键不被覆盖');
});

test('provision dryRun 只出计划不落盘；auth 未过即停在 auth 步', (t) => {
  const dir = withRoot(t);
  const run = fakeDws();
  const r = provision.provision(['leads'], { run, dryRun: true });
  assert.equal(r.ok, true);
  assert.equal(r.baseAction, 'create');
  assert.equal(r.plan.length, 1);
  assert.equal(fs.existsSync(path.join(dir, 'tools', 'aitable_leads.json')), false, 'dryRun 不写配置');

  const noAuth = provision.provision(['leads'], { run: fakeDws({ authed: false }) });
  assert.equal(noAuth.ok, false);
  assert.equal(noAuth.step, 'auth');
});

test('verify：配置+远端齐备 ok；缺字段报 missing', (t) => {
  const dir = withRoot(t);
  const state = {};
  const run = fakeDws(state);
  provision.provision(['worklog', 'daily'], { run });
  assert.equal(provision.verify('worklog', { run }).ok, true);
  assert.equal(provision.verify('daily', { run }).ok, true);

  /* 删掉远端一个字段再验 */
  const wlTable = state.tables.filter(t => t.name === '历史工作记录')[0];
  wlTable.fields = wlTable.fields.filter(f => f.fieldName !== '备注');
  const v = provision.verify('worklog', { run });
  assert.equal(v.ok, false);
  assert.match(v.note, /备注/);

  assert.equal(provision.verify('leads', { run }).ok, false, '未 provision 的 schema 校验不过');
});
