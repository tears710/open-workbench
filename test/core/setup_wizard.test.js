'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const config = require(path.join(root, 'scripts', 'lib', 'config'));
const capsdoc = require(path.join(root, 'scripts', 'lib', 'capsdoc'));

function withHome(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-wizard-'));
  const prev = process.env.OW_HOME;
  process.env.OW_HOME = dir;
  t.after(() => { if (prev === undefined) delete process.env.OW_HOME; else process.env.OW_HOME = prev; fs.rmSync(dir, { recursive: true, force: true }); });
  return dir;
}

test('setup.steps 逐键深合并（向导逐保存语义），done 整值落盘', (t) => {
  withHome(t);
  config.save({ setup: { steps: { env: 'done' } } });
  config.save({ setup: { steps: { cookie: 'skipped' } } });
  let c = config.load();
  assert.deepEqual(c.setup.steps, { env: 'done', cookie: 'skipped' }, '分步保存合并不覆盖');

  config.save({ setup: { done: true, completedAt: '2026-10-17T10:00:00Z' } });
  c = config.load();
  assert.equal(c.setup.done, true);
  assert.equal(c.setup.completedAt, '2026-10-17T10:00:00Z');
  assert.deepEqual(c.setup.steps, { env: 'done', cookie: 'skipped' }, 'done 落盘不清 steps');

  /* 完成态经 capsdoc 物化到 _caps.js（前端横幅判定依据） */
  const d = capsdoc.doc({}, []);
  assert.equal(d.setup.done, true);
});

test('doctor --json 带 setup 段（Agent 判定向导完成态的契约）', (t) => {
  const home = withHome(t);
  const saRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-wizard-root-'));
  t.after(() => fs.rmSync(saRoot, { recursive: true, force: true }));
  config.save({ setup: { done: true, steps: { env: 'done' } } });
  let out = '';
  try {
    out = execFileSync(process.execPath, [path.join(root, 'scripts', 'doctor.js'), '--json'],
      { env: { OW_HOME: home, OW_ROOT: saRoot, HOME: home, PATH: '/usr/bin:/bin', NO_PROXY: '127.0.0.1,localhost' }, encoding: 'utf8', timeout: 120000 });
  } catch (e) { out = String(e.stdout || ''); }
  /* 本仓 tools/ 下的真实配置可能让个别能力就绪（退出码 0 或 1 皆可），此处只验 setup 契约 */
  const doc = JSON.parse(out);
  assert.equal(doc.setup.done, true);
  assert.deepEqual(doc.setup.steps, { env: 'done' });
});

test('前端契约：首启横幅 + 向导页面装配', () => {
  const core = fs.readFileSync(path.join(root, 'assets', 'components', 'core.js'), 'utf8');
  assert.match(core, /function initSetupBanner\(\)/);
  assert.match(core, /setup\.done === true/);
  assert.match(core, /sa\.setupBannerOff/);
  assert.match(core, /setup\.html/);

  const setup = fs.readFileSync(path.join(root, 'assets', 'pages', 'setup.js'), 'utf8');
  assert.match(setup, /data-w/);
  assert.match(setup, /OW_GUIDE_LIB\.route/, '向导页须承接 #guide/<id> 指引路由');
  assert.match(setup, /capOf\('ontology'\)/, '本体步骤按能力登记出现（P3 接入后自动显示）');
  assert.match(setup, /setup: \{ done: true/);
  assert.match(setup, /\/collections/, '数据接入步骤叠加统一目录盘点');
  assert.match(setup, /method: 'HEAD'/, '目录不可用时退回快照 HEAD 探针');

  const html = fs.readFileSync(path.join(root, 'pages', 'setup.html'), 'utf8');
  for (const src of ['../assets/models/guides-model.js', '../assets/models/plugins-model.js', '../assets/pages/guide.js', '../assets/pages/setup.js']) {
    assert.ok(html.includes(src), 'setup.html 未加载 ' + src);
  }
});
