'use strict';
/* 空配置首启：核心代码与默认配置零内网域、零组织平台、身份默认 generic */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const MODEL = require(path.join(root, 'assets', 'models', 'datasource-model'));
const identity = require(path.join(root, 'scripts', 'lib', 'identity'));
const config = require(path.join(root, 'scripts', 'lib', 'config'));

const { INTERNAL_DOMAIN } = require('../helpers/_internal_domains');

function walk(dir, out) {
  for (const name of fs.readdirSync(dir)) {
    const fp = path.join(dir, name);
    const st = fs.statSync(fp);
    if (st.isDirectory()) walk(fp, out);
    else if (/\.js$/.test(name)) out.push(fp);
  }
  return out;
}

test('核心页面 / 模型 / 库与默认配置不含内网域（示例文件除外）', () => {
  const files = [];
  for (const rel of ['assets/models', 'assets/components', 'assets/pages', 'scripts/lib']) {
    walk(path.join(root, rel), files);
  }
  for (const f of fs.readdirSync(path.join(root, 'config'))) {
    if (f.endsWith('.json') && !f.endsWith('.example.json')) files.push(path.join(root, 'config', f));
  }
  const hits = files.filter(fp => INTERNAL_DOMAIN.test(fs.readFileSync(fp, 'utf8')))
    .map(fp => path.relative(root, fp));
  assert.deepEqual(hits, [], '核心默认文件出现内网域：' + hits.join(', '));
});

test('默认模型：入口 / 环境矩阵为空，健康键不含业务平台', () => {
  assert.deepEqual(MODEL.entries([]), []);
  assert.deepEqual(MODEL.envSections, []);
  const keys = MODEL.healthKeys().map(h => h.k);
  for (const k of ['kunpeng', 'devata', 'crd', 'codict', 'fbi', 'opportunity']) {
    assert.equal(keys.includes(k), false, k + ' 不应是默认健康键');
  }
});

test('默认身份解析为 generic，无登录入口 / 头像 / 组织域', () => {
  const r = identity.resolve({});
  assert.equal(r.provider, 'generic');
  assert.equal(r.loginUrl, '');
  assert.equal(r.identityUrl, '');
  assert.equal(r.avatarTemplate, '');
});

test('空 config.json 的默认值与迁移：provider generic、cookieDomains 为空、显式 oaUrl 保留', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-generic-'));
  const prev = process.env.OW_HOME;
  process.env.OW_HOME = home;
  t.after(() => {
    if (prev == null) delete process.env.OW_HOME; else process.env.OW_HOME = prev;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const c = config.load();
  assert.equal(c.login.provider, 'generic');
  assert.equal(c.login.oaUrl, '');
  assert.deepEqual(c.security.cookieDomains, []);
  assert.deepEqual(c.envSections, []);

  /* 旧配置显式值：原样保留，读时按 oaUrl 推导会话域，不写回文件 */
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ login: { oaUrl: 'https://sso.corp.example.com/login' } }));
  const c2 = config.load();
  assert.equal(c2.login.oaUrl, 'https://sso.corp.example.com/login');
  assert.deepEqual(c2.login.domains, ['sso.corp.example.com', 'example.com']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')),
    { login: { oaUrl: 'https://sso.corp.example.com/login' } });

  /* 多级公共后缀（com.cn）只推导到注册域，不得把公共后缀本身当会话域 */
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ login: { oaUrl: 'https://sso.corp.com.cn/login' } }));
  const c3 = config.load();
  assert.deepEqual(c3.login.domains, ['sso.corp.com.cn', 'corp.com.cn']);
  assert.equal(c3.login.domains.includes('com.cn'), false);

  /* 3 段公共后缀主机：注册域即 host 本身，不得再追加公共后缀 */
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ login: { oaUrl: 'https://example.com.cn/x' } }));
  const c4 = config.load();
  assert.deepEqual(c4.login.domains, ['example.com.cn']);
  assert.equal(c4.login.domains.includes('com.cn'), false);
});

test('环境矩阵：核心默认空，配置清洗白名单，站点快照带出 envSections', (t) => {
  assert.deepEqual(config.defaults().envSections, []);
  const section = {
    g: '内网 · 数据与研发', env: '内网', d: '公司内网',
    platforms: [{ t: 'CRM', url: 'https://crm.example.com/', ico: '🧭', auth: 'Cookie', d: '客户数据', how: '逐平台判活', hkey: 'crm', bg: 'var(--blue-soft)', fg: '#336699' }],
    links: [{ t: '控制台', url: 'https://console.example.com', d: '总控制台' }]
  };
  const cleaned = config.sanitize({
    envSections: [section, {
      g: '非法分组',
      platforms: [{ t: '危险链接', url: 'javascript:alert(1)', bg: '" onmouseover="alert(1)' }],
      links: []
    }, { g: '空分组', platforms: [], links: [] }]
  }).envSections;
  assert.equal(cleaned.length, 1);
  assert.deepEqual(cleaned[0], {
    g: '内网 · 数据与研发', env: '内网', d: '公司内网',
    platforms: [{ t: 'CRM', url: 'https://crm.example.com/', ico: '🧭', auth: 'Cookie', d: '客户数据', how: '逐平台判活', hkey: 'crm', bg: 'var(--blue-soft)', fg: '#336699' }],
    links: [{ t: '控制台', url: 'https://console.example.com', d: '总控制台' }]
  });

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-envsec-'));
  const prev = process.env.OW_HOME;
  process.env.OW_HOME = home;
  t.after(() => {
    if (prev == null) delete process.env.OW_HOME; else process.env.OW_HOME = prev;
    fs.rmSync(home, { recursive: true, force: true });
  });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ envSections: [section] }));
  const doc = require(path.join(root, 'scripts', 'lib', 'site')).doc();
  assert.deepEqual(doc.envSections, cleaned);
});
