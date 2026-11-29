'use strict';
/* DSH 插件管理面：dump 装配解析、patch 启停文本保护、dsh plugin 装卸委托、桥/页面接线。
 * 不依赖真实 DSH：用假 dsh 脚本返回固定 dump，并把 plugin 子命令记录到日志。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-dsh-'));
const dshHome = path.join(tmp, 'dsh');
const owHome = path.join(tmp, 'ow');
process.env.OW_HOME = owHome;
process.env.DSH_HOME = dshHome;

const dshLib = require('../../scripts/lib/dshplugins');
const config = require('../../scripts/lib/config');

const dump = [
  '# == dshmarket',
  '- id: dsh-market',
  '  name: dshmarket',
  '# == @linxin666/dsh-web-all',
  '- id: web-ui-compat',
  "  name: '@linxin666/dsh-web-all'",
  '- id: web-ui-ssh',
  "  name: '@linxin666/dsh-web-all/ssh'",
  '  disabled: true',
  '- id: web-ui-conditional',
  "  name: '@linxin666/dsh-web-all/ssh'",
  "  disabled: !!js '!ctx.get(''profileContext'')'",
  '# == @deepseek-ai/dsh-base',
  '- id: core-row',
  "  name: '@deepseek-ai/dsh-core'",
  '- id: plugin-manager',
  "  name: '@deepseek-ai/dsh-plugin-manager'",
  '# == ' + path.join(dshHome, 'cordis.patch.yml'),
  '- id: loongsuite-pilot-observability',
  '  name: file:///tmp/plugin.mjs'
].join('\n') + '\n';

const fakeBin = path.join(tmp, 'bin', 'dsh');
fs.mkdirSync(path.dirname(fakeBin), { recursive: true });
fs.writeFileSync(fakeBin, '#!/usr/bin/env node\n'
  + 'const fs=require("fs");const a=process.argv.slice(2);\n'
  + 'if(a.includes("--dump-config")){process.stdout.write(process.env.DSH_TEST_DUMP||"");process.exit(0);}\n'
  + 'if(process.env.DSH_TEST_LOG)fs.appendFileSync(process.env.DSH_TEST_LOG,JSON.stringify(a)+"\\n");\n'
  + 'process.stdout.write("done\\n");\n', { mode: 0o755 });
fs.chmodSync(fakeBin, 0o755);
process.env.DSH_TEST_DUMP = dump;
const cmdLog = path.join(tmp, 'cmd.log');
process.env.DSH_TEST_LOG = cmdLog;

const profileDir = path.join(dshHome, 'profiles', 'web');
fs.mkdirSync(path.join(profileDir, 'node_modules', 'dshmarket'), { recursive: true });
fs.mkdirSync(path.join(profileDir, 'node_modules', '@linxin666', 'dsh-web-all'), { recursive: true });
fs.mkdirSync(path.join(profileDir, 'node_modules', 'dsh-orphan'), { recursive: true });
fs.writeFileSync(path.join(profileDir, 'package.json'), JSON.stringify({
  name: 'dsh-profile-web', private: true,
  dependencies: { dshmarket: '^1.66.15', '@linxin666/dsh-web-all': '^0.4.6', 'dsh-orphan': '^1.0.0' },
  dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'dshmarket', '@linxin666/dsh-web-all'], patchReload: 'live' } }
}, null, 2));
fs.writeFileSync(path.join(profileDir, 'node_modules', 'dshmarket', 'package.json'), JSON.stringify({
  name: 'dshmarket', version: '1.66.15', description: 'DSH market', dsh: { bundle: { patch: './cordis.patch.yml' } }
}));
fs.writeFileSync(path.join(profileDir, 'node_modules', '@linxin666', 'dsh-web-all', 'package.json'), JSON.stringify({
  name: '@linxin666/dsh-web-all', version: '0.4.6', description: 'web all',
  dsh: { engines: { dsh: '>=0.2.0-rc.2' }, bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web' } }
}));
fs.writeFileSync(path.join(profileDir, 'node_modules', 'dsh-orphan', 'package.json'), JSON.stringify({
  name: 'dsh-orphan', version: '1.0.0', dsh: { bundle: { patch: './cordis.patch.yml' } }
}));
const profilePatch = [
  '# 用户 patch：保留注释与配置',
  '- id: ui-settings-general',
  "  name: '@deepseek-ai/dsh-client-ui-settings-general'",
  '  config:',
  '    welcomeNoticeVersion: 2026-09-28.1',
  ''
].join('\n');
fs.writeFileSync(path.join(profileDir, 'cordis.patch.yml'), profilePatch);
const managed = [
  '# BEGIN PILOT-OBSERVABILITY-MANAGED (created-file: true)',
  '- insert:',
  "  - id: 'loongsuite-pilot-observability'",
  '    name: file:///tmp/plugin.mjs',
  '# END PILOT-OBSERVABILITY-MANAGED',
  ''
].join('\n');
const globalPatch = path.join(dshHome, 'cordis.patch.yml');
fs.writeFileSync(globalPatch, managed);

const cfg = {
  bins: { dsh: fakeBin },
  dsh: { home: dshHome, uiUrl: '' }
};

test.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* 忽略 */ } });

test('发现：只列外部装配，保留状态、版本、全局 patch 目标与未装配依赖', async () => {
  const r = await dshLib.list({ cfg: cfg });
  assert.equal(r.ok, true);
  assert.equal(r.bin.exists, true);
  assert.equal(r.bin.source, 'bins.dsh');
  assert.deepEqual(r.profiles.map(p => p.name), ['web']);
  const p = r.profiles[0];
  assert.equal(p.patchReload, 'live');
  const byId = {};
  p.rows.forEach(x => { if (x.id) byId[x.id] = x; });
  assert.ok(byId['dsh-market'], '市场行应出现');
  assert.equal(byId['dsh-market'].state, 'on');
  assert.equal(byId['dsh-market'].canToggle, true);
  assert.equal(byId['dsh-market'].canUninstall, true);
  assert.equal(byId['dsh-market'].version, '1.66.15');
  assert.equal(byId['web-ui-ssh'].state, 'off');
  assert.equal(byId['web-ui-ssh'].enginesDsh, '>=0.2.0-rc.2');
  assert.equal(byId['web-ui-conditional'].state, 'conditional');
  assert.equal(byId['web-ui-conditional'].canToggle, false, '条件行不允许启停');
  assert.equal(byId['loongsuite-pilot-observability'].target, 'global');
  assert.equal(byId['loongsuite-pilot-observability'].canUninstall, false);
  assert.equal(byId['core-row'], undefined, '应用内置行不进入列表');
  assert.equal(byId['plugin-manager'], undefined);
  const orphan = p.rows.find(x => x.package === 'dsh-orphan');
  assert.ok(orphan, '依赖未装配也要能被发现');
  assert.equal(orphan.state, 'unmounted');
  assert.equal(orphan.canToggle, false);
  assert.equal(orphan.canUninstall, true);
  assert.equal(r.summary.conditional, 1);
});

test('启停：profile patch 追加/更新覆盖行，注释与配置原样保留', async () => {
  await dshLib.toggle({ cfg: cfg, profile: 'web', id: 'dsh-market', enabled: false });
  let text = fs.readFileSync(path.join(profileDir, 'cordis.patch.yml'), 'utf8');
  assert.match(text, /- id: "dsh-market"[\s\S]*disabled: true/, '应追加覆盖行');
  assert.match(text, /# 用户 patch：保留注释与配置/);
  assert.match(text, /welcomeNoticeVersion: 2026-09-28\.1/);
  assert.equal((text.match(/dsh-market/g) || []).length, 1, '重复切换不应复制行');

  await dshLib.toggle({ cfg: cfg, profile: 'web', id: 'dsh-market', enabled: true });
  text = fs.readFileSync(path.join(profileDir, 'cordis.patch.yml'), 'utf8');
  assert.match(text, /- id: "dsh-market"[\s\S]*disabled: false/);
  assert.equal((text.match(/dsh-market/g) || []).length, 1);
});

test('启停：全局 patch 行写在全局文件，受管区块不动', async () => {
  await dshLib.toggle({ cfg: cfg, profile: 'web', id: 'loongsuite-pilot-observability', enabled: false });
  const text = fs.readFileSync(globalPatch, 'utf8');
  assert.ok(text.indexOf('# BEGIN PILOT-OBSERVABILITY-MANAGED') === 0, '受管区块仍在文件头');
  assert.match(text, /# END PILOT-OBSERVABILITY-MANAGED\n- id: "loongsuite-pilot-observability"\n  name: "file:\/\/\/tmp\/plugin\.mjs"\n  disabled: true/);
  assert.match(text, /- insert:/);
});

test('启停：未知/条件/非法 id 拒绝，补丁不被改动', async () => {
  const before = fs.readFileSync(path.join(profileDir, 'cordis.patch.yml'), 'utf8');
  await assert.rejects(() => dshLib.toggle({ cfg: cfg, profile: 'web', id: 'nope', enabled: false }), /未找到/);
  await assert.rejects(() => dshLib.toggle({ cfg: cfg, profile: 'web', id: 'web-ui-conditional', enabled: false }), /条件装配/);
  await assert.rejects(() => dshLib.toggle({ cfg: cfg, profile: 'web', id: 'core-row', enabled: false }), /未找到/);
  await assert.rejects(() => dshLib.toggle({ cfg: cfg, profile: 'web', id: 'x\ny', enabled: false }), /不合法/);
  await assert.rejects(() => dshLib.toggle({ cfg: cfg, profile: '../web', id: 'dsh-market', enabled: false }), /不合法/);
  assert.equal(fs.readFileSync(path.join(profileDir, 'cordis.patch.yml'), 'utf8'), before);
});

test('安装/卸载：委托 dsh plugin，拒绝注入与未声明依赖', async () => {
  fs.writeFileSync(cmdLog, '');
  const ins = await dshLib.install({ cfg: cfg, profile: 'web', spec: 'dsh-demo@1.2.3', confirm: true });
  assert.equal(ins.ok, true);
  const un = await dshLib.uninstall({ cfg: cfg, profile: 'web', package: 'dshmarket', confirm: true });
  assert.equal(un.ok, true);
  const lines = fs.readFileSync(cmdLog, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.deepEqual(lines[0], ['plugin', '--profile', 'web', 'add', 'dsh-demo@1.2.3']);
  assert.deepEqual(lines[1], ['plugin', '--profile', 'web', 'remove', 'dshmarket']);

  await assert.rejects(() => dshLib.install({ cfg: cfg, profile: 'web', spec: 'x; rm -rf /', confirm: true }), /只接受 npm 包名/);
  await assert.rejects(() => dshLib.install({ cfg: cfg, profile: 'web', spec: 'dsh-demo', confirm: false }), /confirm/);
  await assert.rejects(() => dshLib.uninstall({ cfg: cfg, profile: 'web', package: 'not-a-dep', confirm: true }), /不在 profile 依赖/);
  await assert.rejects(() => dshLib.uninstall({ cfg: cfg, profile: 'web', package: 'dshmarket', confirm: false }), /confirm/);
  assert.equal(fs.readFileSync(cmdLog, 'utf8').trim().split('\n').length, 2);
});

test('接线：桥路由与插件中心 DSH 分区', () => {
  const bridge = fs.readFileSync(path.join(root, 'scripts', 'bridge.js'), 'utf8');
  assert.match(bridge, /case 'GET \/dsh'/);
  assert.match(bridge, /case 'POST \/dsh\/toggle'/);
  assert.match(bridge, /case 'POST \/dsh\/install'/);
  assert.match(bridge, /case 'POST \/dsh\/uninstall'/);
  assert.match(bridge, /case 'POST \/dsh\/open'/);
  const page = fs.readFileSync(path.join(root, 'assets', 'pages', 'plugins.js'), 'utf8');
  assert.match(page, /DSH 插件/);
  assert.match(page, /data-dsh="toggle"/);
  assert.match(page, /data-dsh="install"/);
  assert.match(page, /data-dsh="uninstall"/);
  assert.match(page, /data-dsh="open"/);
  assert.match(page, /\/dsh\/toggle/);
  const html = fs.readFileSync(path.join(root, 'pages', 'plugins.html'), 'utf8');
  assert.match(html, /DSH 插件/);
  assert.ok(config.defaults().bins.dsh, '默认 bins 应登记 dsh');
  assert.equal(config.defaults().dsh.home, '');
});