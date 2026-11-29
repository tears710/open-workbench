'use strict';
/* 团队空间 v1（只读）：口令校验、登录会话、按文件 ACL、登出与限流。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const share = require('../../scripts/lib/share');
const team = require('../../scripts/lib/team');

function bundle() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-team-'));
  fs.mkdirSync(path.join(dir, 'pages'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'pages', 'index.html'), '<!DOCTYPE html><title>shared</title>');
  fs.writeFileSync(path.join(dir, 'data', 'secret.json'), '{"team":true}\n');
  fs.writeFileSync(path.join(dir, 'share.json'), JSON.stringify({ generator: 'open-workbench share', version: '2.0.0', mode: 'demo', containsPersonalData: false, files: [] }));
  return dir;
}

function usersConfig() {
  const alice = team.hashPassword('alice-password-123');
  const bob = team.hashPassword('bob-password-1234');
  return {
    schema: 1,
    users: [
      { name: 'alice', role: 'admin', salt: alice.salt, hash: alice.hash },
      { name: 'bob', role: 'viewer', salt: bob.salt, hash: bob.hash }
    ],
    acl: [{ path: 'data/', roles: ['admin'] }]
  };
}

async function listen(server) {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return 'http://127.0.0.1:' + server.address().port;
}

function close(server) {
  return new Promise(r => server.close(r));
}

async function login(base, name, password) {
  return fetch(base + '/__login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ name, password }).toString(),
    redirect: 'manual'
  });
}

test('口令：加盐校验、错误口令与非法配置', () => {
  const u = team.hashPassword('a-very-long-password');
  assert.equal(team.verifyPassword('a-very-long-password', u), true);
  assert.equal(team.verifyPassword('wrong-password-123', u), false);
  assert.equal(team.verifyPassword('anything', null), false);
  assert.throws(() => team.hashPassword('short'), /12/);

  const errs = team.validateConfig({ schema: 1, users: [
    { name: 'a', role: 'admin', salt: 'x', hash: 'y' },
    { name: 'A', role: 'bad role', salt: 'x', hash: 'y' }
  ], acl: [{ path: '../etc', roles: [] }] });
  assert.ok(errs.some(e => /salt\/hash/.test(e)));
  assert.ok(errs.some(e => /重复/.test(e)));
  assert.ok(errs.some(e => /ACL 路径/.test(e)));
  assert.deepEqual(team.validateConfig(usersConfig()), []);
});

test('ACL：目录前缀最长匹配，未命中默认允许', () => {
  const acl = [{ path: 'data/', roles: ['admin'] }, { path: 'data/public/', roles: ['admin', 'viewer'] }];
  assert.equal(team.allowed('admin', 'data/secret.json', acl), true);
  assert.equal(team.allowed('viewer', 'data/secret.json', acl), false);
  assert.equal(team.allowed('viewer', 'data/public/x.json', acl), true);
  assert.equal(team.allowed('viewer', 'pages/index.html', acl), true);
});

test('登录 → 会话 → ACL → 登出；令牌仍可越权', async () => {
  const dir = bundle();
  const token = 't'.repeat(32);
  const server = share.createServer({ dir: dir, users: usersConfig(), token: token });
  const base = await listen(server);
  try {
    const anon = await fetch(base + '/pages/index.html', { headers: { Accept: 'text/html' }, redirect: 'manual' });
    assert.equal(anon.status, 303);
    assert.equal(anon.headers.get('location'), '/__login');

    const page = await fetch(base + '/__login');
    assert.equal(page.status, 200);
    assert.match(await page.text(), /name="password"/);
    assert.match(page.headers.get('content-security-policy') || '', /default-src 'none'/);

    const bad = await login(base, 'alice', 'nope-nope-nope');
    assert.equal(bad.status, 401);

    const evil = await fetch(base + '/__login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'http://evil.example' },
      body: 'name=alice&password=alice-password-123',
      redirect: 'manual'
    });
    assert.equal(evil.status, 403);

    const ok = await login(base, 'alice', 'alice-password-123');
    assert.equal(ok.status, 303);
    const setCookie = ok.headers.get('set-cookie') || '';
    assert.match(setCookie, /ow_team=[0-9a-f]{64}; Path=\/; HttpOnly; SameSite=Strict/);
    const cookie = setCookie.split(';')[0];

    const index = await fetch(base + '/pages/index.html', { headers: { Cookie: cookie } });
    assert.equal(index.status, 200);

    const secret = await fetch(base + '/data/secret.json', { headers: { Cookie: cookie } });
    assert.equal(secret.status, 200);

    const bob = await login(base, 'bob', 'bob-password-1234');
    const bobCookie = (bob.headers.get('set-cookie') || '').split(';')[0];
    const denied = await fetch(base + '/data/secret.json', { headers: { Cookie: bobCookie } });
    assert.equal(denied.status, 403);
    const allowedPage = await fetch(base + '/pages/index.html', { headers: { Cookie: bobCookie } });
    assert.equal(allowedPage.status, 200);

    const owner = await fetch(base + '/data/secret.json?t=' + token);
    assert.equal(owner.status, 200);

    const noToken = await fetch(base + '/pages/index.html', { headers: { Cookie: bobCookie }, redirect: 'manual' });
    const noTokenNoAccept = await fetch(base + '/data/secret.json', { headers: { Cookie: bobCookie } });
    assert.equal(noToken.status, 200);
    assert.equal(noTokenNoAccept.status, 403);

    const out = await fetch(base + '/__logout', { method: 'POST', headers: { Cookie: cookie }, redirect: 'manual' });
    assert.equal(out.status, 303);
    assert.match(out.headers.get('set-cookie') || '', /Max-Age=0/);
    const after = await fetch(base + '/pages/index.html', { headers: { Cookie: cookie, Accept: 'text/html' }, redirect: 'manual' });
    assert.equal(after.status, 303);
  } finally {
    await close(server);
  }
});

test('登录失败限流，且用户配置与令牌至少给一个', async () => {
  const dir = bundle();
  assert.throws(() => share.createServer({ dir: dir }), /令牌或用户配置/);
  assert.throws(() => share.createServer({ dir: dir, users: { schema: 1, users: [{ name: 'x' }] } }), /用户配置非法/);
  assert.throws(() => share.createServer({ dir: dir, users: { schema: 1, users: [], acl: [] } }), /用户配置为空/);
  const server = share.createServer({ dir: dir, users: usersConfig() });
  const base = await listen(server);
  try {
    let last;
    for (let i = 0; i < 9; i++) last = await login(base, 'alice', 'wrong-password-123');
    assert.equal(last.status, 429);
    assert.equal(last.headers.get('retry-after'), '300');
  } finally {
    await close(server);
  }
});

test('CLI：passwd 从 stdin 读口令，acl 增改删规则', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-team-cli-'));
  const file = path.join(dir, 'users.json');
  const cli = require('../../scripts/share');
  const parsed = cli.parseArgs(['passwd', '--users', file, '--name', 'alice', '--role', 'admin']);
  assert.equal(parsed.users, file);
  assert.equal(cli.parseArgs(['acl', '--users', file, '--path', 'data/', '--roles', 'a,b']).roles, 'a,b');
  assert.ok(cli.parseArgs(['acl', '--users', file, '--path', 'data/', '--remove']).remove);

  const r = require('node:child_process').spawnSync(process.execPath, [
    path.join(__dirname, '..', '..', 'scripts', 'share.js'), 'passwd', '--users', file, '--name', 'alice', '--role', 'admin'
  ], { input: 'team-password-123\n', encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const cfg = team.loadConfig(file);
  assert.equal(cfg.users.length, 1);
  assert.equal(team.verifyPassword('team-password-123', cfg.users[0]), true);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  const created = team.setAcl(file, { path: 'data/', roles: 'admin,viewer' });
  assert.equal(created.action, 'created');
  assert.equal(team.setAcl(file, { path: 'data/', roles: 'admin' }).action, 'updated');
  assert.equal(team.loadConfig(file).acl[0].roles.join(','), 'admin');
  assert.equal(team.setAcl(file, { path: 'data/', remove: true }).action, 'removed');
  assert.equal(team.loadConfig(file).acl.length, 0);
  assert.throws(() => team.setAcl(file, { path: '../etc', roles: 'admin' }), /ACL 路径/);
  assert.throws(() => team.upsertUser(file, { name: 'bob', role: 'admin', password: 'short' }), /12/);
});

test('用户配置不得放进分享目录', () => {
  const dir = bundle();
  assert.equal(share.inside(dir, path.join(dir, 'users.json')), true);
  assert.equal(share.inside(dir, dir), true);
  assert.equal(share.inside(dir, path.join(os.tmpdir(), 'ow-users.json')), false);
});
