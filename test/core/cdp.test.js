'use strict';
/* CDP 会话拼装的纯逻辑：域名族过滤 / 过期剔除 / 同名按域长度优先 / 识别统计不含值 */
const test = require('node:test');
const assert = require('node:assert/strict');
const cdp = require('../../scripts/lib/cdp');

const HOST = 'crd.example.com';
const nowSec = Math.floor(Date.now() / 1000);

test('cookieHeader：只收 OA 域名族，过期剔除，同名按域长度优先', () => {
  const cookies = [
    { name: 'sso_ticket', value: 'AAA', domain: '.example.com', expires: nowSec + 3600 },
    { name: 'sso_ticket', value: 'BBB', domain: 'crd.example.com', expires: nowSec + 3600 },
    { name: 'csrf', value: 'CCC', domain: '.example.com', expires: -1 },
    { name: 'dead', value: 'DDD', domain: '.example.com', expires: nowSec - 10 },
    { name: 'other', value: 'EEE', domain: '.example.com', expires: nowSec + 3600 },
    { name: 'bad', value: 'has;sep', domain: '.example.com', expires: -1 }
  ];
  const header = cdp.cookieHeader(cookies, HOST, ['example.com', 'example.com']);
  const pairs = header.split('; ');
  assert.deepEqual(pairs.sort(), ['csrf=CCC', 'sso_ticket=BBB']);
  assert.ok(!header.includes('DDD'));
  assert.ok(!header.includes('EEE'));
  assert.ok(!header.includes('has;sep'));
});

test('cookieHeader：配置的会话域名后缀也纳入（跨域 SSO）', () => {
  const cookies = [
    { name: 'buc', value: 'X', domain: 'login.example.com', expires: -1 }
  ];
  const header = cdp.cookieHeader(cookies, 'oa.corp.example.com', ['example.com']);
  assert.equal(header, 'buc=X');
});

test('domainMatches / domainRelated 边界', () => {
  assert.equal(cdp.domainMatches('.example.com', 'crd.example.com'), true);
  assert.equal(cdp.domainMatches('example.com', 'example.com'), true);
  assert.equal(cdp.domainMatches('example.com', 'notexample.com'), false);
  assert.equal(cdp.domainRelated('crd.example.com', 'example.com'), true);
  assert.equal(cdp.domainRelated('evilexample.com', 'example.com'), false);
});

test('hostStats：按域计数、标 SSO，且结果不含 Cookie 值', () => {
  const stats = cdp.hostStats([
    { name: 'sso_ticket', value: 'SECRET', domain: '.example.com', expires: -1 },
    { name: 'a', value: 'SECRET', domain: '.example.com', expires: -1 },
    { name: 'b', value: 'SECRET', domain: 'old.example.com', expires: nowSec - 5 }
  ]);
  assert.equal(stats.length, 1);
  assert.deepEqual(stats[0], { host: 'example.com', count: 2, sso: true });
  assert.ok(!JSON.stringify(stats).includes('SECRET'));
});

test('userDataDir / profileSubdir：默认落在 OW_HOME 下，profile 子目录为 Default', () => {
  assert.equal(cdp.userDataDir('/tmp/ow'), '/tmp/ow/chrome-profile');
  assert.equal(cdp.userDataDir('/tmp/ow', '/custom/dir'), '/custom/dir');
  assert.equal(cdp.profileSubdir('/tmp/ow/chrome-profile'), '/tmp/ow/chrome-profile/Default');
});
