'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const config = require('../../scripts/lib/config');

function withHome(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-config-'));
  const prev = process.env.OW_HOME;
  process.env.OW_HOME = dir;
  try { fn(dir); } finally {
    if (prev === undefined) delete process.env.OW_HOME; else process.env.OW_HOME = prev;
  }
}

test('defaults 包含能力扩展段且 GROUPS 含 campaign', () => {
  const d = config.defaults();
  assert.equal(config.GROUPS.includes('campaign'), true);
  assert.deepEqual(d.devata, { groupId: '', poolId: '', viewId: '' });
  assert.deepEqual(d.brand, { title: '个人本体工作台', subtitle: 'Personal Ontology Workbench', logo: '' });
  assert.deepEqual(d.features, {});
  assert.deepEqual(d.probes, []);
  assert.deepEqual(d.entries, []);
  assert.deepEqual(d.agentloop, { pilotConfig: '', views: [] });
  assert.equal(d.bins.ossutil, 'ossutil');
  assert.equal(d.bins.qodercli, 'qodercli');
});

test('sanitize skills：来源白名单、@repo/~ 前缀与 import 范围', () => {
  assert.deepEqual(config.defaults().skills, { sources: [], import: { roles: [], reusability: 'any' } });
  const out = config.sanitize({
    skills: {
      sources: [
        { role: 'team', label: '团队', dir: '~/team/skills', kind: 'flat', effective: true },
        { role: 'repo', dir: '@repo/skill', kind: 'single' },
        { role: 'bad', dir: '/etc/skills' },
        { role: 'BAD ROLE', dir: '~/x' },
        'junk'
      ],
      import: { roles: ['user', 'plugin', 'user', 'BAD'], reusability: 'prompt-only' }
    }
  });
  assert.deepEqual(out.skills.sources.map(s => s.role), ['team', 'repo'], '只收 ~/ 或 @repo/ 前缀与合法 role');
  assert.deepEqual(out.skills.sources[1], { role: 'repo', label: 'repo', dir: '@repo/skill', kind: 'single', effective: false });
  assert.deepEqual(out.skills.import, { roles: ['user', 'plugin'], reusability: 'prompt-only' });
  assert.equal(config.sanitize({ skills: { import: { reusability: 'whatever' } } }).skills, undefined);
  /* resolved 回传 skills，否则页面保存后读不回来 */
  withHome(() => {
    config.save({ skills: { import: { roles: ['user'], reusability: 'any' } } });
    assert.deepEqual(config.resolved().skills.import.roles, ['user']);
  });
});

test('sanitize features 只收合法键与 auto/on/off', () => {
  const out = config.sanitize({
    features: { okr: 'on', cust: 'off', bad: 'yes', 'X': 'on', ok2: 'auto' }
  });
  assert.deepEqual(out.features, { okr: 'on', cust: 'off', ok2: 'auto' });
});

test('sanitize probes 清洗非法项并截断数组', () => {
  const probes = [
    { k: 'waker', name: '网关', url: 'https://waker.example.com/health', ms: 1500, okCodes: [200, '204', 99, 700], fix: '看 nginx' },
    { k: 'bad url', url: 'https://x.example.com' },
    { k: 'nourl', url: 'ftp://x' },
    { k: 'inj', url: 'https://x.example.com/?a="><script>' }
  ];
  const out = config.sanitize({ probes });
  assert.equal(out.probes.length, 1);
  assert.deepEqual(out.probes[0], { k: 'waker', name: '网关', url: 'https://waker.example.com/health', ms: 1500, okCodes: [200, 204], fix: '看 nginx' });
  const many = Array.from({ length: 30 }, (_, i) => ({ k: 'p' + i, url: 'https://p' + i + '.example.com' }));
  assert.equal(config.sanitize({ probes: many }).probes.length, 20);
  assert.deepEqual(config.sanitize({ probes: [] }).probes, []);
});

test('sanitize entries 按分组结构清洗', () => {
  const out = config.sanitize({
    entries: [
      { g: '个人服务', links: [
        { t: 'harness', d: '本机服务', ico: '⚡', url: 'http://127.0.0.1:8010' },
        { t: 'no-url' },
        { url: 'https://x.example.com' }
      ] },
      { links: [] },
      { g: 'empty-links', links: [{ t: 'x', url: 'javascript:alert(1)' }] }
    ]
  });
  assert.equal(out.entries.length, 1);
  assert.deepEqual(out.entries[0], { g: '个人服务', links: [{ t: 'harness', d: '本机服务', ico: '⚡', url: 'http://127.0.0.1:8010' }] });
});

test('sanitize devata / agentloop / # 占位入口', () => {
  const out = config.sanitize({
    devata: { groupId: '64', poolId: '8', viewId: '186', extra: 'x' },
    entries: [{ g: 'g', links: [{ t: 'SkillsManager', d: '本地软件', ico: '⬡', url: '#' }] }],
    agentloop: {
      pilotConfig: '~/.loongsuite-pilot/config.json',
      views: [{ id: 'events', t: '事件日志', sub: 's', project: 'p', logstore: 'l', region: 'cn-beijing' }, { noid: true }]
    }
  });
  assert.deepEqual(out.devata, { groupId: '64', poolId: '8', viewId: '186' });
  assert.deepEqual(out.entries, [{ g: 'g', links: [{ t: 'SkillsManager', d: '本地软件', ico: '⬡', url: '#' }] }]);
  assert.deepEqual(out.agentloop, {
    pilotConfig: '~/.loongsuite-pilot/config.json',
    views: [{ id: 'events', t: '事件日志', sub: 's', project: 'p', logstore: 'l', region: 'cn-beijing' }]
  });
});

test('save 落盘后 load 可回读且 merge 保留旧段', () => {
  withHome(dir => {
    config.save({ devata: { groupId: '64' }, probes: [{ k: 'a', url: 'https://a.example.com' }] });
    config.save({ devata: { poolId: '8' } });
    const c = config.load();
    assert.equal(c.devata.groupId, '64');
    assert.equal(c.devata.poolId, '8');
    assert.equal(c.probes.length, 1);
    assert.equal(c.features.deep, undefined);
    const raw = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
    assert.ok(fs.statSync(path.join(dir, 'config.json')).mode & 0o600);
  });
});

test('brand 自定义：logo 白名单（图片地址 / ≤8 字符 / 空串清空）+ resolved 回显 + 前端注入契约', () => {
  const fs = require('fs');
  const path = require('path');
  const ok = config.sanitize({ brand: { title: '我的工作台', subtitle: 'MY WB', logo: 'https://x.example/l.png' } });
  assert.deepEqual(ok.brand, { title: '我的工作台', subtitle: 'MY WB', logo: 'https://x.example/l.png' });
  assert.equal(config.sanitize({ brand: { logo: '◎本体' } }).brand.logo, '◎本体', 'emoji/文本 ≤8 字符');
  assert.equal(config.sanitize({ brand: { logo: '九个字符的长文本x' } }).brand, undefined, '超 8 字符文本拒绝');
  assert.equal(config.sanitize({ brand: { logo: 'javascript:alert(1)' } }).brand, undefined, '非图片协议拒绝');
  assert.deepEqual(config.sanitize({ brand: { title: '', logo: '' } }).brand, { title: '', logo: '' }, '空串 = 显式清空回退默认');

  withHome(() => {
    config.save({ brand: { title: '我的工作台', logo: '本' } });
    assert.deepEqual(config.resolved().brand, { title: '我的工作台', subtitle: 'Personal Ontology Workbench', logo: '本' }, 'resolved 带 brand（设置页回显依赖）');
  });

  const root = path.join(__dirname, '..', '..');
  const core = fs.readFileSync(path.join(root, 'assets', 'components', 'core.js'), 'utf8');
  assert.match(core, /referrerPolicy = 'no-referrer'/, 'injectBrand 图片 logo 走 no-referrer（绕过桶 Referer 白名单）');
  assert.match(core, /b\.logo\.slice\(0, 8\)/, '文本 logo 截 8 字符');
  const st = fs.readFileSync(path.join(root, 'assets', 'pages', 'settings.js'), 'utf8');
  assert.match(st, /function brandSec\(\)/, '公众号 Tab 内品牌自定义区');
  assert.match(st, /data-brand="logo"/);
  assert.match(st, /公众号与品牌/);
  const html = fs.readFileSync(path.join(root, 'pages', 'index.html'), 'utf8');
  assert.match(html, /<h1>个人本体工作台<\/h1>/, '页面壳默认名');
  assert.match(html, /<div class="logo">本<\/div>/);
  assert.match(html, /· 个人本体工作台<\/title>/);
});

test('harness 观测缓存与装配开关：默认值、夹紧、回显、落盘', () => {
  const d = config.defaults();
  assert.deepEqual(d.harness, { observeTtlMs: 60000 });
  assert.deepEqual(d.wakerAssemble, { enabled: true });
  assert.deepEqual(config.sanitize({}).harness, undefined, '未声明不下发');
  assert.deepEqual(config.sanitize({ harness: { observeTtlMs: '1' } }).harness, { observeTtlMs: 5000 }, '低于下限夹紧');
  assert.deepEqual(config.sanitize({ harness: { observeTtlMs: 9999999 } }).harness, { observeTtlMs: 600000 }, '高于上限夹紧');
  assert.deepEqual(config.sanitize({ harness: { observeTtlMs: 30000 } }).harness, { observeTtlMs: 30000 });
  assert.deepEqual(config.sanitize({ harness: { writeBack: true, observeTtlMs: 1000 } }).harness, { observeTtlMs: 5000 }, '只收 observeTtlMs');
  assert.deepEqual(config.sanitize({ wakerAssemble: { enabled: false } }).wakerAssemble, { enabled: false });
  assert.deepEqual(config.sanitize({ wakerAssemble: { enabled: 'off', apply: true } }).wakerAssemble, undefined, '只收布尔 enabled，无写回项');

  withHome(() => {
    assert.deepEqual(config.resolved().harness, { observeTtlMs: 60000 });
    assert.deepEqual(config.resolved().wakerAssemble, { enabled: true });
    config.save({ harness: { observeTtlMs: 120000 }, wakerAssemble: { enabled: false } });
    assert.deepEqual(config.resolved().harness, { observeTtlMs: 120000 }, 'resolved 回显（页面读取）');
    assert.deepEqual(config.resolved().wakerAssemble, { enabled: false });
  });
});

test('childEnv 注入 OW_DEVATA_* / OW_CONFIG_FILE / OW_PYTHON', () => {
  withHome(() => {
    config.save({ devata: { groupId: '64', poolId: '8', viewId: '186' } });
    const env = config.childEnv();
    assert.equal(env.OW_DEVATA_GROUPID, '64');
    assert.equal(env.OW_DEVATA_POOLID, '8');
    assert.equal(env.OW_DEVATA_VIEWID, '186');
    assert.equal(env.OW_CONFIG_FILE, config.paths().config);
    assert.equal(env.OW_PYTHON, 'python3');
    assert.ok(env.OW_OSSUTIL);
    assert.ok(env.OW_QODERCLI);
  });
});
