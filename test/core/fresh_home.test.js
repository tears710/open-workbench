'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { hasInternalDomain } = require('../helpers/_internal_domains');

const root = path.join(__dirname, '..', '..');
const capsdoc = require(path.join(root, 'scripts', 'lib', 'capsdoc'));
const MODEL = require(path.join(root, 'assets', 'models', 'datasource-model'));
const { SNAPSHOT_FILES, CONFIG_TEMPLATES } = require(path.join(root, 'scripts', 'lib', 'userspace'));

/* 全新环境端到端：临时 OW_HOME + 仓库副本（仅代码与 *.example）+ 精简 PATH/裸 HOME，
 * 跑 init → doctor --json → refresh --only，断言未配置路径行为与快照物化契约。 */

const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'fresh-home-'));
const homeDir = path.join(tmpBase, 'home');
const repoDir = path.join(tmpBase, 'repo');
fs.mkdirSync(homeDir);

function copyFilter(src) {
  const rel = path.relative(root, src);
  if (!rel) return true;
  const top = rel.split(path.sep)[0];
  if (top === 'tools') return rel === 'tools' || rel === path.join('tools', 'credctl.js') || rel.endsWith('.example');
  if (top === 'data') return rel === 'data' || rel.endsWith('.example');
  if (['.git', 'node_modules', 'test', 'docs', '.backup', 'dist'].includes(top)) return false;
  return true;
}
fs.cpSync(root, repoDir, { recursive: true, filter: copyFilter });

function isolatedEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(OW_|SA_)/.test(k)) continue;
    if (/^(A1_BIN|DWS_BIN|QODERWAKE_BIN|CHROME_CDP|CHROME_PROFILE|NODE_OPTIONS)$/.test(k)) continue;
    env[k] = v;
  }
  env.OW_HOME = homeDir;
  env.HOME = homeDir;
  env.PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
  env.NO_PROXY = '127.0.0.1,localhost';
  delete env.http_proxy; delete env.https_proxy; delete env.all_proxy; delete env.HTTP_PROXY;
  return env;
}

function run(repoScript, args) {
  let code = 0, out = '';
  try {
    out = execFileSync(process.execPath, [path.join(repoDir, 'scripts', repoScript)].concat(args || []),
      { cwd: repoDir, env: isolatedEnv(), encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    code = e.status == null ? -1 : e.status;
    out = String(e.stdout || '') + String(e.stderr || '');
  }
  return { code, out };
}

after(() => { fs.rmSync(tmpBase, { recursive: true, force: true }); });

test('core model defaults carry no internal entries, platforms, or business health keys', () => {
  assert.deepEqual(MODEL.entries([]), []);
  assert.deepEqual(MODEL.envSections, []);
  const keys = MODEL.healthKeys().map(h => h.k);
  for (const k of ['kunpeng', 'devata', 'crd', 'codict', 'fbi', 'opportunity']) {
    assert.equal(keys.includes(k), false, k + ' 不应出现在核心健康键默认值里');
  }
});

test('init lays snapshot placeholders, materializes site+caps, and never spreads tools templates', () => {
  const r = run('init.js');
  assert.equal(r.code, 0, r.out.slice(0, 400));
  assert.match(r.out, /加密凭据库已创建/);
  assert.match(r.out, /站点快照已物化/);
  assert.match(r.out, /能力快照已物化/);
  assert.match(r.out, /未配置数据源 \d+ 个/);
  assert.equal(fs.existsSync(path.join(homeDir, '.open-workbench', 'credentials.enc')), true);

  for (const [target] of SNAPSHOT_FILES) assert.equal(fs.existsSync(path.join(repoDir, target)), true, target);
  for (const [target] of CONFIG_TEMPLATES) assert.equal(fs.existsSync(path.join(repoDir, target)), false, target + ' must stay absent');

  const site = fs.readFileSync(path.join(repoDir, 'data', '_site.js'), 'utf8');
  assert.match(site, /window\.__SA_SITE__/);
  /* 空配置首启：核心不给任何内置入口，也不出现内网域 */
  const siteDoc = JSON.parse(site.match(/window\.__SA_SITE__\s*=\s*([\s\S]+);\s*$/)[1]);
  assert.deepEqual(siteDoc.entries || [], []);
  assert.equal(hasInternalDomain(site), false);
  const capsDoc = capsdoc.readJs(path.join(repoDir, 'data', '_caps.js'));
  assert.ok(capsDoc);
  assert.deepEqual(capsDoc.caps, {});
  assert.deepEqual(capsDoc.pages, {});
});

test('doctor on a fresh home reports every capability unconfigured and hides every controlled page', () => {
  const r = run('doctor.js', ['--json']);
  assert.equal(r.code, 1, 'all-unready doctor must exit 1: ' + r.out.slice(0, 400));
  const doc = JSON.parse(r.out);
  assert.equal(doc.caps.length, MODEL.caps.length);
  for (const c of doc.caps) {
    assert.equal(c.state, 'unconfigured', c.id + ' should be unconfigured: ' + JSON.stringify(c.missing));
    assert.equal(c.enabled, true);
    assert.ok(c.missing.length > 0, c.id + ' should list missing items');
  }
  const controlled = Array.from(new Set(MODEL.caps.flatMap(c => c.pages || []))).sort();
  assert.deepEqual(doc.pages.map(p => p.id).sort(), controlled);
  assert.ok(doc.pages.every(p => p.visible === false));

  const capsDoc = capsdoc.readJs(path.join(repoDir, 'data', '_caps.js'));
  assert.equal(Object.keys(capsDoc.caps).length, MODEL.caps.length);
  assert.deepEqual(capsDoc.pages, Object.fromEntries(controlled.map(id => [id, false])));
});

test('refresh --only on an unconfigured group runs no children, keeps snapshots, and records lastRun', () => {
  const marker = '// fresh-home marker: must survive refresh';
  fs.writeFileSync(path.join(repoDir, 'data', 'dingtalk.js'), marker);

  const r = run('refresh.js', ['--only', 'dingtalk']);
  assert.equal(r.code, 0, r.out.slice(0, 400));
  assert.match(r.out, /能力未配置，对应页面隐藏/);
  assert.match(r.out, /未配置/);
  /* ##REFRESH_JSON## 是机器可读汇总行（键名含 degraded），非人类告警文案，剥掉后再查降级字样 */
  assert.doesNotMatch(r.out.split('\n').filter(l => l.indexOf('##REFRESH_JSON##') !== 0).join('\n'), /degraded|降级/);

  assert.equal(fs.readFileSync(path.join(repoDir, 'data', 'dingtalk.js'), 'utf8'), marker);
  const capsDoc = capsdoc.readJs(path.join(repoDir, 'data', '_caps.js'));
  assert.equal(capsDoc.lastRun.dingtalk.state, 'unconfigured');
  assert.match(capsDoc.lastRun.dingtalk.note, /能力未配置/);
});
