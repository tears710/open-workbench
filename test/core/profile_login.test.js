'use strict';
/* 通用 OA 登录：域名推导、出站视图、多浏览器来源字段（纯函数，不触网不落盘） */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const profile = require(path.join(root, 'scripts', 'lib', 'profile'));

function tmpHome(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-profile-'));
  const prev = process.env.OW_HOME;
  process.env.OW_HOME = dir;
  t.after(() => { if (prev == null) delete process.env.OW_HOME; else process.env.OW_HOME = prev; fs.rmSync(dir, { recursive: true, force: true }); });
  return dir;
}

test('domainsForUrl derives host + parent, skips localhost/IP', () => {
  assert.deepEqual(profile.domainsForUrl('https://oa.corp.example.com/app'), ['oa.corp.example.com', 'example.com']);
  assert.deepEqual(profile.domainsForUrl('https://example.com'), ['example.com']);
  assert.deepEqual(profile.domainsForUrl('https://10.0.0.8/portal'), ['10.0.0.8']);
  assert.deepEqual(profile.domainsForUrl('http://localhost:8080'), []);
  assert.deepEqual(profile.domainsForUrl('not a url'), []);
});

test('cleanDomains accepts comma/space string and de-duplicates', () => {
  assert.deepEqual(profile.cleanDomains(' .Corp.Example.com, corp.example.com; bad_domain '), ['corp.example.com']);
  assert.deepEqual(profile.cleanDomains(['a.example.com', '.a.example.com']), ['a.example.com']);
});

test('loginView defaults to empty generic login and preserves per-user OA', (t) => {
  tmpHome(t);
  const def = profile.loginView({});
  assert.equal(def.oaUrl, '');
  assert.equal(def.provider, 'generic');
  const own = profile.loginView({ login: { oaUrl: 'https://oa.corp.example.com', oaName: '门户', domains: ['corp.example.com'] } });
  assert.equal(own.oaUrl, 'https://oa.corp.example.com');
  assert.equal(own.oaName, '门户');
  assert.deepEqual(own.domains, ['corp.example.com']);
});

test('publicView exposes OA + browser source but no cookie value', (t) => {
  tmpHome(t);
  const prof = {
    user: { empId: 'E100', nick: '小张' },
    login: { oaUrl: 'https://oa.corp.example.com', oaName: '门户', domains: ['corp.example.com'] },
    source: { mode: 'chrome', browser: 'edge', chromeProfile: 'Profile 1' },
    session: { value: 'SESSION=SECRET_CANARY', domains: ['corp.example.com'], lastCheck: { ok: true, at: '2026-01-01T00:00:00Z', note: 'ok' } },
    prefs: {}
  };
  const v = profile.publicView(prof);
  assert.equal(v.source.browser, 'edge');
  assert.equal(v.source.chromeProfile, 'Profile 1');
  assert.equal(v.login.oaUrl, 'https://oa.corp.example.com');
  assert.deepEqual(v.session.domains, ['corp.example.com']);
  assert.equal(v.session.state, 'ok');
  assert.deepEqual(v.platforms.map(p => p.key), ['oa']);
  assert.ok(!JSON.stringify(v).includes('SECRET_CANARY'));
});

test('blank profile carries config browser + login defaults', (t) => {
  tmpHome(t);
  const b = profile.blank('E200');
  assert.equal(b.source.browser, 'chrome');
  assert.equal(profile.validEmp(b.user.empId), true);
  assert.equal(typeof b.login, 'object');
});
