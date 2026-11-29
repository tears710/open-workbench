'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const GUIDES = require(path.join(root, 'assets', 'models', 'guides-model'));
const PLUGINS = require(path.join(root, 'assets', 'models', 'plugins-model'));
const schemasLib = require(path.join(root, 'scripts', 'lib', 'aitable_schemas'));
const guides = require(path.join(root, 'scripts', 'lib', 'guides'));

test('指引注册表完整性：id 唯一、步骤形态合法、插件引用闭环', () => {
  const ids = GUIDES.guides.map(g => g.id);
  assert.equal(new Set(ids).size, ids.length, '指引 id 不可重复');

  /* 插件登记的 guide 必须存在；aitable 指引的 schema 必须已登记 */
  for (const p of PLUGINS.plugins) {
    if (p.guide) assert.ok(GUIDES.guideOf(p.guide), '插件 ' + p.id + ' 指向不存在的指引 ' + p.guide);
  }
  const schemaIds = schemasLib.list().map(s => s.id);
  for (const g of GUIDES.guides) {
    let hasDone = false;
    for (const s of g.steps) {
      assert.ok(['check', 'action', 'input', 'done'].includes(s.kind), g.id + '.' + s.id + ' 非法步骤类型');
      if (s.kind === 'check') assert.ok(s.check && s.check.type, g.id + '.' + s.id + ' 缺 check');
      if (s.kind === 'action') {
        assert.ok(s.action && s.action.type, g.id + '.' + s.id + ' 缺 action');
        if (s.needConfirm) assert.ok(s.confirm && s.confirm.length > 10, g.id + '.' + s.id + ' 缺确认文案');
      }
      if (s.kind === 'done') hasDone = true;
    }
    assert.ok(hasDone, g.id + ' 缺 done 步');
    for (const sid of g.schemas || []) assert.ok(schemaIds.includes(sid), g.id + ' 指向未登记 schema ' + sid);
  }
  /* 8 个 AI 表格 schema 各有专属指引，且都在 aitable-all 里 */
  const all = GUIDES.guideOf('aitable-all');
  assert.deepEqual(all.schemas.slice().sort(), schemaIds.slice().sort());
  for (const sid of schemaIds) {
    assert.ok(GUIDES.guides.some(g => (g.schemas || []).length === 1 && g.schemas[0] === sid && g.id !== 'aitable-all'), sid + ' 缺专属指引');
  }
});

test('checkStep：未知指引/步骤 404；bin 检测缺失报错', () => {
  assert.equal(guides.checkStep('nope', 'x', {}).code, 404);
  assert.equal(guides.checkStep('dws', 'nope', {}).code, 404);
  const r = guides.checkStep('dws', 'bin', {});
  assert.equal(r.code, 200);
  assert.ok(['ok', 'fail'].includes(r.obj.state));
  if (r.obj.state === 'fail') assert.match(r.obj.detail, /未找到/);
});

test('checkStep：cap 检测走注入的 capsView（就绪/未就绪）', () => {
  const okR = guides.checkStep('aitable-leads', 'cap', { capsView: () => ({ caps: { leads: { state: 'ok' } } }) });
  assert.equal(okR.obj.state, 'ok');
  const missR = guides.checkStep('aitable-leads', 'cap', { capsView: () => ({ caps: { leads: { state: 'unconfigured' } } }) });
  assert.equal(missR.obj.state, 'fail');
  assert.match(missR.obj.detail, /未就绪/);
});

test('actStep：terminal 不执行只回命令；provision 无确认 400；未知动作 400', async () => {
  const t = await guides.actStep('dws', 'auth', {}, {});
  assert.equal(t.code, 200);
  assert.equal(t.obj.terminal, true);
  assert.equal(t.obj.cmd, 'dws auth login');

  const nc = await guides.actStep('aitable-leads', 'provision', {}, {});
  assert.equal(nc.code, 400);
  assert.equal(nc.obj.needConfirm, true);
  assert.match(nc.obj.confirm, /Open Workbench 数据/);

  assert.equal((await guides.actStep('aitable-leads', 'nope', {}, {})).code, 404);
});

test('actStep：provision 经确认后调用 provision 层并回传报告（假 dws + 临时 ROOT）', async (t) => {
  const os = require('node:os');
  const config = require(path.join(root, 'scripts', 'lib', 'config'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-guides-'));
  fs.mkdirSync(path.join(dir, 'tools'), { recursive: true });
  const prevRoot = config.ROOT;
  config.ROOT = dir;
  t.after(() => { config.ROOT = prevRoot; fs.rmSync(dir, { recursive: true, force: true }); });

  let seq = 0;
  const tables = [];
  const fakeRun = (args) => {
    const a = args.join(' ');
    const opt = f => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : ''; };
    if (a.startsWith('auth status')) return { data: { authenticated: true } };
    if (a.startsWith('aitable base list')) return { data: { items: [] } };
    if (a.startsWith('aitable +table-bootstrap')) {
      const tableId = 't' + (++seq);
      const name = opt('--name');
      tables.push({ tableId, name, fields: JSON.parse(opt('--fields')).map(f => ({ fieldId: 'f' + (++seq), fieldName: f.fieldName, type: f.type })) });
      return { data: { tableId } };
    }
    if (a.startsWith('aitable table get')) {
      const ids = opt('--table-ids').split(',');
      return { data: { tables: tables.filter(x => ids.includes(x.tableId)) } };
    }
    if (a.startsWith('aitable +base-bootstrap')) return { data: { baseId: 'b1' } };
    if (a.startsWith('aitable +base-get')) return { data: { tables: [] } };
    throw new Error('unexpected ' + a);
  };
  const r = await guides.actStep('aitable-leads', 'provision', { confirm: true }, { provisionOpts: { run: fakeRun, baseId: 'b1' } });
  assert.equal(r.code, 200, JSON.stringify(r.obj).slice(0, 300));
  assert.equal(r.obj.ok, true);
  assert.equal(r.obj.configs.length, 1);
  const written = JSON.parse(fs.readFileSync(path.join(dir, 'tools', 'aitable_leads.json'), 'utf8'));
  assert.equal(written.baseId, 'b1');
  assert.ok(written.tableId);
});
