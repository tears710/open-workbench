'use strict';
/* 身份 Provider：解析规则 / 配置白名单 / profile 视图 / 站点快照（纯函数，不联网） */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const identity = require(path.join(root, 'scripts', 'lib', 'identity'));
const config = require(path.join(root, 'scripts', 'lib', 'config'));
const profile = require(path.join(root, 'scripts', 'lib', 'profile'));
const site = require(path.join(root, 'scripts', 'lib', 'site'));

function tmpHome(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-identity-'));
  const prev = process.env.OW_HOME;
  process.env.OW_HOME = dir;
  t.after(() => {
    if (prev == null) delete process.env.OW_HOME; else process.env.OW_HOME = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test('resolve：默认 generic，无内置登录入口与头像', () => {
  const r = identity.resolve({});
  assert.equal(r.configured, 'auto');
  assert.equal(r.provider, 'generic');
  assert.equal(r.loginUrl, '');
  assert.equal(r.avatarTemplate, '');
  assert.equal(r.identityUrl, '');
});

test('resolve：auto + 已配置会话域命中 → oa，仍用用户填写的入口', () => {
  const r = identity.resolve({ oaUrl: 'https://crd.corp.example.com', domains: ['corp.example.com'] });
  assert.equal(r.provider, 'oa');
  assert.equal(r.loginUrl, 'https://crd.corp.example.com');
  assert.equal(r.avatarTemplate, '');
});

test('config 读时迁移：显式 oaUrl 原值保留并推导会话域', (t) => {
  const home = tmpHome(t);
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ login: { oaUrl: 'https://crd.corp.example.com/okr' } }));
  const c = config.load();
  assert.equal(c.login.oaUrl, 'https://crd.corp.example.com/okr');
  assert.deepEqual(c.login.domains, ['crd.corp.example.com', 'example.com']);
  /* 迁移不写回：文件仍只有用户原始 oaUrl 字段 */
  const raw = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
  assert.deepEqual(raw, { login: { oaUrl: 'https://crd.corp.example.com/okr' } });
});

test('config 读时迁移：com.cn 等多级公共后缀只推导到注册域', (t) => {
  const home = tmpHome(t);
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ login: { oaUrl: 'https://sso.corp.com.cn/login' } }));
  const c = config.load();
  assert.deepEqual(c.login.domains, ['sso.corp.com.cn', 'corp.com.cn']);
  assert.equal(c.login.domains.includes('com.cn'), false);
  assert.equal(c.login.domains.includes('cn'), false);
});

test('config 读时迁移：3 段 com.cn 主机只保留自身，不产出公共后缀', (t) => {
  const home = tmpHome(t);
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ login: { oaUrl: 'https://example.com.cn/x' } }));
  const c = config.load();
  assert.deepEqual(c.login.domains, ['example.com.cn']);
  assert.equal(c.login.domains.includes('com.cn'), false);
});

test('domainsForUrl：3 段公共后缀主机不追加后缀本身', () => {
  assert.deepEqual(identity.domainsForUrl('https://example.com.cn/x'), ['example.com.cn']);
  assert.deepEqual(identity.domainsForUrl('https://weibo.com.cn/z'), ['weibo.com.cn']);
  assert.deepEqual(identity.domainsForUrl('https://sso.corp.com.cn/login'), ['sso.corp.com.cn', 'corp.com.cn']);
});

test('resolve：通用 SSO 不再回落阿里地址与头像', () => {
  const r = identity.resolve({ provider: 'generic', oaUrl: 'https://sso.corp.example.com/login' });
  assert.equal(r.provider, 'generic');
  assert.equal(r.loginUrl, 'https://sso.corp.example.com/login');
  assert.equal(r.avatarTemplate, '');
  assert.equal(r.identityUrl, '');
});

test('resolve：auto 按域名推断，非阿里域走通用', () => {
  const r = identity.resolve({ oaUrl: 'https://sso.corp.example.com/login' });
  assert.equal(r.provider, 'generic');
  assert.equal(r.avatarTemplate, '');
});

test('resolve：自定义身份接口与头像模板', () => {
  const r = identity.resolve({
    provider: 'generic',
    oaUrl: 'https://sso.corp.example.com/login',
    identityUrl: 'https://sso.corp.example.com/api/me',
    avatarTemplate: 'https://portal.example.com/avatar/{id}.png'
  });
  assert.equal(r.identityUrl, 'https://sso.corp.example.com/api/me');
  assert.equal(r.avatarTemplate, 'https://portal.example.com/avatar/{id}.png');
  assert.equal(identity.avatarFor('E 1/x', r), 'https://portal.example.com/avatar/E%201%2Fx.png');
});

test('resolve：非法地址与缺 {id} 的模板被忽略', () => {
  const r = identity.resolve({
    provider: 'generic',
    oaUrl: 'https://sso.corp.example.com/login',
    identityUrl: 'javascript:alert(1)',
    avatarTemplate: 'https://portal.example.com/avatar/me.png'
  });
  assert.equal(r.identityUrl, '');
  assert.equal(r.avatarTemplate, '');
});

test('publicView 只暴露展示字段', () => {
  const r = identity.resolve({
    provider: 'generic', oaUrl: 'https://sso.corp.example.com/login',
    identityUrl: 'https://sso.corp.example.com/api/me', oaName: '公司门户'
  });
  assert.deepEqual(identity.publicView(r), { provider: 'generic', displayName: '公司门户', avatarTemplate: '' });
});

test('config.sanitize：身份字段白名单与清空', () => {
  const ok = config.sanitize({
    login: {
      provider: 'generic', identityUrl: 'https://sso.corp.example.com/api/me',
      avatarTemplate: 'https://portal.example.com/a/{id}.png'
    }
  });
  assert.deepEqual(ok.login, {
    provider: 'generic', identityUrl: 'https://sso.corp.example.com/api/me',
    avatarTemplate: 'https://portal.example.com/a/{id}.png'
  });
  const bad = config.sanitize({ login: { provider: 'saml2', identityUrl: 'javascript:x', avatarTemplate: 'https://p/a.png' } });
  assert.equal(bad.login, undefined);
  const cleared = config.sanitize({ login: { identityUrl: '', avatarTemplate: '' } });
  assert.deepEqual(cleared.login, { identityUrl: '', avatarTemplate: '' });
});

test('loginView：通用配置透出 provider / identityUrl，头像仍为空', (t) => {
  tmpHome(t);
  config.save({ login: { provider: 'generic', oaUrl: 'https://sso.corp.example.com/login', identityUrl: 'https://sso.corp.example.com/api/me' } });
  const v = profile.loginView({});
  assert.equal(v.provider, 'generic');
  assert.equal(v.oaUrl, 'https://sso.corp.example.com/login');
  assert.equal(v.identityUrl, 'https://sso.corp.example.com/api/me');
  assert.equal(v.avatarTemplate, '');
});

test('site.doc：身份最小集进入 _site 快照', (t) => {
  tmpHome(t);
  config.save({ login: { provider: 'generic', oaUrl: 'https://sso.corp.example.com/login', oaName: '公司门户' } });
  const doc = site.doc();
  assert.equal(doc.identity.provider, 'generic');
  assert.equal(doc.identity.displayName, '公司门户');
  assert.equal(doc.identity.avatarTemplate, '');
  assert.ok(!JSON.stringify(doc.identity).includes('sso.corp.example.com'));
});
