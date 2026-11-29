'use strict';
/* 桥侧 Skill 分发：临时 OW_HOME / OW_ROOT / OW_SKILL_DEST 拉起 bridge，走真实 HTTP 安装 → 幂等 → 卸载 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.join(__dirname, '..', '..');
const PORT = 19765 + Math.floor(Math.random() * 1000);
const BASE = 'http://127.0.0.1:' + PORT;
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

let home, sroot, dest, child;

function req(method, p, body) {
  return fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Open-Workbench': '1' },
    body: body ? JSON.stringify(body) : undefined
  }).then(async r => ({ status: r.status, json: await r.json() }));
}

test.before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-skill-home-'));
  sroot = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-skill-root-'));
  dest = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-skill-dest-'));
  fs.mkdirSync(path.join(sroot, 'data'), { recursive: true });
  fs.cpSync(path.join(root, 'skill'), path.join(sroot, 'skill'), { recursive: true });
  fs.writeFileSync(path.join(sroot, 'package.json'), JSON.stringify({ name: 'open-workbench', version: pkg.version }));
  child = spawn(process.execPath, [path.join(root, 'scripts', 'bridge.js')], {
    env: Object.assign({}, process.env, {
      OW_HOME: home, OW_ROOT: sroot, OW_BRIDGE_PORT: String(PORT),
      OW_EVENTS_HOST: 'off', OW_SKILL_DEST: dest
    }),
    stdio: 'ignore'
  });
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/health'); if (r.ok) return; } catch (e) { /* 等待启动 */ }
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('bridge 未在预期时间内启动');
});

test.after(() => {
  if (child) child.kill('SIGKILL');
  for (const d of [home, sroot, dest]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { /* 忽略 */ } }
});

test('POST /skill/install → 幂等 → GET /skill/status → POST /skill/uninstall', async () => {
  const empty = await req('GET', '/skill/status');
  assert.equal(empty.status, 200);
  assert.equal(empty.json.dest, dest);
  assert.deepEqual(empty.json.installed, []);

  const first = await req('POST', '/skill/install', {});
  assert.equal(first.status, 200);
  assert.equal(first.json.action, 'created');
  assert.equal(first.json.version, pkg.version);
  assert.ok(fs.existsSync(path.join(dest, 'open-workbench', 'SKILL.md')));

  const again = await req('POST', '/skill/install', {});
  assert.equal(again.status, 200);
  assert.equal(again.json.action, 'unchanged');

  const st = await req('GET', '/skill/status');
  assert.equal(st.json.installed.length, 1);
  assert.equal(st.json.installed[0].name, 'open-workbench');
  assert.equal(st.json.installed[0].version, pkg.version);
  assert.equal(st.json.installed[0].modified, false);
  assert.equal(st.json.installed[0].outdated, false);
  assert.equal(st.json.summary.total, 1);

  /* 安装后被改动：默认与 force:true 都拒绝，只有 confirm:"overwrite" 才覆盖 */
  fs.appendFileSync(path.join(dest, 'open-workbench', 'SKILL.md'), '\n本地改动');
  const blocked = await req('POST', '/skill/install', {});
  assert.equal(blocked.status, 409);
  const legacy = await req('POST', '/skill/install', { force: true });
  assert.equal(legacy.status, 409, 'force 字段不再生效，需显式 confirm');
  const overwrite = await req('POST', '/skill/install', { confirm: 'overwrite' });
  assert.equal(overwrite.status, 200);
  assert.equal(overwrite.json.action, 'updated');

  const gone = await req('POST', '/skill/uninstall', {});
  assert.equal(gone.status, 200);
  assert.equal(gone.json.action, 'uninstalled');
  assert.equal(fs.existsSync(path.join(dest, 'open-workbench')), false);
  const trash = fs.readdirSync(path.join(dest, '.open-workbench-trash'));
  assert.equal(trash.length, 1, '卸载移入回收目录而不是删除');

  const after = await req('GET', '/skill/status');
  assert.deepEqual(after.json.installed, []);
});
