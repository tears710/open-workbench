'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const caps = require(path.join(root, 'scripts', 'lib', 'caps'));
const config = require(path.join(root, 'scripts', 'lib', 'config'));
const capsdoc = require(path.join(root, 'scripts', 'lib', 'capsdoc'));
const PLUGINS = require(path.join(root, 'assets', 'models', 'plugins-model'));
const MODEL = require(path.join(root, 'assets', 'models', 'datasource-model'));

function withHome(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-plugins-'));
  const prev = process.env.OW_HOME;
  process.env.OW_HOME = dir;
  t.after(() => { if (prev === undefined) delete process.env.OW_HOME; else process.env.OW_HOME = prev; });
  return dir;
}
const byId = arr => Object.fromEntries(arr.map(p => [p.id, p]));
const allState = s => Object.fromEntries(MODEL.caps.map(c => [c.id, { state: s }]));

test('插件注册表与 core.js PAGES 双向对齐（一对一，id==页面 id）', () => {
  const core = fs.readFileSync(path.join(root, 'assets', 'components', 'core.js'), 'utf8');
  const block = core.match(/const PAGES = \[([\s\S]*?)\n  \];/);
  assert.ok(block, 'core.js 应存在 PAGES 数组');
  const pageIds = Array.from(block[1].matchAll(/\{ id: '([\w-]+)', file: '/g)).map(m => m[1]);
  const pluginIds = PLUGINS.plugins.map(p => p.id);
  assert.equal(new Set(pluginIds).size, pluginIds.length, '插件 id 不可重复');
  assert.deepEqual([...pluginIds].sort(), [...pageIds].sort(), '每个 PAGES 页面必须有且仅有一个插件登记');
  assert.deepEqual(PLUGINS.plugins.filter(p => p.core).map(p => p.id).sort(),
    ['access', 'index', 'profile', 'settings', 'setup'], 'core 插件恰为驾驶舱/个人中心/系统设置/接入向导/访问与设备');
  for (const p of PLUGINS.plugins) {
    if (p.guide) assert.ok(!p.core, p.id + '：core 页不需要接入指引');
    assert.ok(p.d && p.d.length > 0, p.id + '：缺一句话说明');
  }
});

test('pluginsVisible：auto 跟随能力判定，无控制能力常显', () => {
  const v = byId(caps.pluginsVisible(allState('unconfigured'), { plugins: {} }));
  assert.equal(v.workflow.visible, true, '无控制能力的页 auto 常显');
  assert.equal(v.workflow.depsOk, true);
  assert.equal(v.okr.visible, false, '控制能力未就绪即隐藏');
  assert.equal(v.okr.depsOk, false);
  const ok = byId(caps.pluginsVisible(allState('ok'), { plugins: {} }));
  assert.equal(ok.okr.visible, true);
  assert.equal(ok.lifecycle.visible, true);
});

test('pluginsVisible：off 隐藏 / on 强制可见 / core 恒可见', () => {
  let v = byId(caps.pluginsVisible(allState('ok'), { plugins: { okr: 'off', workflow: 'off' } }));
  assert.equal(v.okr.visible, false);
  assert.equal(v.okr.mode, 'off');
  assert.equal(v.workflow.visible, false, '无依赖页也可手动关闭');

  v = byId(caps.pluginsVisible(allState('unconfigured'), { plugins: { okr: 'on' } }));
  assert.equal(v.okr.visible, true, 'on 忽略依赖缺失');
  assert.equal(v.okr.depsOk, false);

  v = byId(caps.pluginsVisible(allState('unconfigured'), { plugins: { index: 'off', settings: 'off' } }));
  assert.equal(v.index.visible, true, 'core 插件不可关闭');
  assert.equal(v.settings.mode, 'core');
});

test('pluginsVisible：guide 与控制能力随结果携带（不重复登记，由 caps[].pages 反推）', () => {
  const v = byId(caps.pluginsVisible(allState('unconfigured'), { plugins: {} }));
  assert.equal(v.leads.guide, 'aitable-leads');
  assert.deepEqual(v.leads.caps, ['leads']);
  assert.equal(v.report.guide, 'aitable-daily-report');
  assert.equal(v.workflow.guide, null);
});

test('capsdoc.doc 物化 plugins 与 setup 段；空配置 setup.done=false', (t) => {
  const dir = withHome(t);
  config.save({ plugins: { okr: 'off' }, setup: { done: true, steps: { env: 'done' }, completedAt: '2026-10-17T00:00:00Z' } });
  const d = capsdoc.doc({}, []);
  assert.ok(d.plugins, '物化应带 plugins 段');
  assert.equal(d.plugins.okr.visible, false);
  assert.equal(d.plugins.index.visible, true, 'core 恒可见');
  assert.equal(d.plugins.workflow.visible, true, '空能力结果下无 caps 控制的页仍可见');
  assert.equal(d.setup.done, true);

  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-plugins-empty-'));
  process.env.OW_HOME = dir2;
  const d2 = capsdoc.doc(null, null);
  process.env.OW_HOME = dir;
  assert.ok(d2.generatedAt);
  assert.equal(d2.setup.done, false, '空配置：向导未完成');
  assert.equal(d2.plugins.okr.visible, false, '空能力结果下受控页 auto 跟随能力（未就绪）');
  fs.rmSync(dir2, { recursive: true, force: true });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('config sanitize：plugins 只收 auto/on/off，setup.steps 只收合法状态', () => {
  const out = config.sanitize({
    plugins: { okr: 'off', Bad: 'on', leads: 'yes', workflow: 'auto' },
    setup: { done: true, completedAt: '2026-10-17T00:00:00.000Z', junk: 1, steps: { env: 'done', cookie: 'skipped', bad: 'x', 'Bad Key': 'done' } }
  });
  assert.deepEqual(out.plugins, { okr: 'off', workflow: 'auto' });
  assert.equal(out.setup.done, true);
  assert.equal(out.setup.completedAt, '2026-10-17T00:00:00.000Z');
  assert.deepEqual(out.setup.steps, { env: 'done', cookie: 'skipped' });
  assert.equal(out.setup.junk, undefined);
});

test('config save：plugins 为整段替换语义（与 features 同款）', (t) => {
  const dir = withHome(t);
  config.save({ plugins: { okr: 'off' } });
  config.save({ plugins: { leads: 'on' } });
  assert.deepEqual(config.load().plugins, { leads: 'on' }, '第二次提交整段替换，不残留 okr');
  assert.deepEqual(config.resolved().plugins, { leads: 'on' }, 'resolved() 须带 plugins（设置页回显依赖）');
  assert.equal(config.resolved().setup.done, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('setup.js plugin 子命令：合法写入 / 未知 id 拒绝 / core 拒绝关闭', (t) => {
  const dir = withHome(t);
  const saRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-plugins-root-'));
  const runSetup = (args) => {
    const env = { OW_HOME: dir, OW_ROOT: saRoot, HOME: dir, PATH: '/usr/bin:/bin', NO_PROXY: '127.0.0.1,localhost' };
    try {
      const out = execFileSync(process.execPath, [path.join(root, 'scripts', 'setup.js')].concat(args),
        { env, encoding: 'utf8', timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'] });
      return { code: 0, json: JSON.parse(out.trim().split('\n').pop()) };
    } catch (e) {
      return { code: e.status, json: JSON.parse(String(e.stdout).trim().split('\n').pop()) };
    }
  };
  const ok = runSetup(['plugin', 'okr', 'off']);
  assert.equal(ok.json.ok, true, JSON.stringify(ok.json));
  assert.equal(ok.json.mode, 'off');
  assert.equal(config.readJson(path.join(dir, 'config.json')).plugins.okr, 'off');

  const core = runSetup(['plugin', 'index', 'off']);
  assert.equal(core.json.ok, false);
  assert.match(core.json.error, /核心页/);

  const bad = runSetup(['plugin', 'nope', 'on']);
  assert.equal(bad.json.ok, false);
  assert.match(bad.json.error, /未知插件 id/);

  const badMode = runSetup(['plugin', 'okr', 'enable']);
  assert.equal(badMode.json.ok, false);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(saRoot, { recursive: true, force: true });
});

test('前端契约：core.js 插件优先可见性 / 设置页插件中心 / settings.html 挂载注册表', () => {
  const core = fs.readFileSync(path.join(root, 'assets', 'components', 'core.js'), 'utf8');
  assert.match(core, /CAPS\.plugins/);
  assert.match(core, /function pageVisible\(id\)/);
  assert.match(core, /setup\.html#guide\//, 'capGate 应给接入指引出口');
  const st = fs.readFileSync(path.join(root, 'assets', 'pages', 'settings.js'), 'utf8');
  assert.match(st, /function pluginsSec\(\)/);
  assert.match(st, /data-pluginf/);
  assert.match(st, /插件中心/);
  const html = fs.readFileSync(path.join(root, 'pages', 'settings.html'), 'utf8');
  assert.match(html, /\.\.\/assets\/models\/plugins-model\.js/);
});
