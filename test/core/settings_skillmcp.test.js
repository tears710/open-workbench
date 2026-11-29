'use strict';
/* 设置页「技能与 MCP」渲染冒烟：最小 DOM 桩 + 假桥数据，断言分区真的渲染出
 * 扫描范围 / 去重冲突 / 勾选行 / MCP key 列表，并且外部描述经过转义。
 * 浏览器截图在本环境不可用（headless Chrome 连静态页也不返回），故用渲染断言兜底。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const defaults = require('../../scripts/lib/config').defaults();
const skillsPayload = {
  ok: true, dest: '/tmp/ow-dest',
  sources: [{ role: 'user', label: '个人技能', shown: '~/.qoder/skills', exists: true, count: 1, effective: true }],
  skills: [{
    name: 'demo', description: '演示 <img onerror="x">', version: '1.0.0', status: 'ok', effective: true,
    reusable: true, reusability: 'prompt-only', sources: ['user'], conflict: true,
    conflictReason: ['version-diff'],
    variants: [
      { role: 'user', path: '~/.qoder/skills/demo', effective: true, status: 'ok', version: '1.0.0' },
      { role: 'qoderwork', path: '~/.qoderwork/plugins-x/skills/demo', effective: false, status: 'ok', version: '2.0.0' }
    ]
  }],
  summary: { total: 1, effective: 1, reusable: 1 },
  installed: [{ name: 'demo', version: '1.0.0', modified: false }],
  installedSummary: { total: 1 }
};

function mkEl(tag) {
  return {
    tagName: tag || 'div', dataset: {}, classList: { add() { }, remove() { }, contains() { return false; } },
    textContent: '', value: '', checked: false, disabled: false, files: [],
    querySelector() { return null; }, querySelectorAll() { return []; },
    closest() { return null; }, contains() { return false; }, addEventListener() { },
    focus() { }, blur() { }, click() { }, select() { },
    get innerHTML() { return this._html || ''; }, set innerHTML(v) { this._html = String(v); }
  };
}

function loadSettings(overrides) {
  const REG = new Map();
  const getEl = function (id) { if (!REG.has(id)) REG.set(id, mkEl()); return REG.get(id); };
  const root = getEl('stRoot');
  global.window = global;
  global.addEventListener = () => { }; global.removeEventListener = () => { };
  global.document = {
    readyState: 'complete', title: 't', body: mkEl('body'), documentElement: mkEl('html'), head: mkEl('head'),
    getElementById: getEl, querySelector: () => mkEl(), querySelectorAll: () => [],
    createElement: t => mkEl(t), createTextNode: t => ({ nodeType: 3, textContent: String(t) }),
    addEventListener() { }, removeEventListener() { }, dispatchEvent() { return true; }, execCommand: () => true
  };
  Object.defineProperty(global, 'navigator', { value: { clipboard: null, userAgent: 'node' }, configurable: true, writable: true });
  global.location = { href: 'http://x/pages/settings.html', pathname: '/pages/settings.html', hash: '', search: '', origin: 'http://x', reload() { }, replace() { } };
  const store = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), clear: () => m.clear() }; };
  global.sessionStorage = store(); global.localStorage = store();
  global.performance = { now: () => Date.now(), timeOrigin: Date.now() - 1000 };
  global.fetch = () => Promise.reject(new Error('offline'));

  const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const cfg = Object.assign({ ok: true }, JSON.parse(JSON.stringify(defaults)), { skills: defaults.skills, file: '/tmp/config.json' });
  const GET = {
    '/config': cfg,
    '/users': { ok: true, users: [], profiles: [] },
    '/caps': { ok: true, caps: {}, atoms: {}, pages: {} },
    '/wechat-qr': { ok: false }, '/worklog-live': { ok: false }, '/kb/config': { ok: false },
    '/custorg': { ok: false }, '/update/status': { ok: false }, '/plugins': { ok: true, packs: [], summary: {} },
    '/feedback': { ok: false }, '/skills': skillsPayload,
    '/mcp/keys': { ok: true, keys: [{ id: 7, name: 'page-test', hint: 'owk_12345678', scopes: ['live', 'snapshot'], revokedAt: null }], state: { total: 1, active: 1, revoked: 0 }, scopes: [], readScopes: [] }
  };
  global.SA = {
    esc: esc, safeUrl: u => String(u || ''), svgIcon: () => '', avatarHtml: () => '', srcLabel: () => '',
    PAGES: [], MODULES: [], moduleOf: () => null, plugins: [],
    boot: cb => cb(), panelTabs: () => ({ set() { } }), gotoLogin: () => { },
    bridge: {
      ping: () => Promise.resolve(true), state: () => ({ base: 'http://127.0.0.1:1', on: true, health: null }),
      get: p => Promise.resolve(overrides && p in overrides ? overrides[p] : (GET[p] || { ok: false })), put: () => Promise.resolve({ ok: true }), post: () => Promise.resolve({ ok: true }), del: () => Promise.resolve({ ok: true })
    }
  };
  global.window.SA = global.SA;
  const js = path.join(__dirname, '..', '..', 'assets', 'pages', 'settings.js');
  delete require.cache[require.resolve(js)];
  require(js);
  return root;
}

test('设置页「技能与 MCP」：渲染范围 / 冲突 / 勾选 / key 列表，外部文本转义', async () => {
  const root = loadSettings();
  await new Promise(r => setTimeout(r, 0));
  await new Promise(r => setTimeout(r, 0));
  const html = root.innerHTML;
  assert.ok(html.indexOf('data-tab="skillmcp"') >= 0, '应出现「技能与 MCP」页级 Tab');
  assert.ok(html.indexOf('id="skillmcp"') >= 0, '应渲染分区面板');
  assert.ok(html.indexOf('扫描范围') >= 0, '应有扫描范围设置');
  assert.ok(html.indexOf('data-skimp="demo"') >= 0, '应给每个去重后的技能一行勾选');
  assert.ok(html.indexOf('多源冲突') >= 0, '同名跨来源应标冲突');
  assert.ok(html.indexOf('data-skrole="demo"') >= 0, '多来源应可选题材来源');
  assert.ok(html.indexOf('data-skact="preview"') >= 0, '应有预览按钮（dryRun）');
  assert.ok(html.indexOf('MCP 服务密钥') >= 0, '应有 MCP key 分区');
  assert.ok(html.indexOf('data-mkrev="7"') >= 0, '已签发 key 应可吊销');
  assert.ok(html.indexOf('data-mks="task"') >= 0, 'task scope 应可勾选但默认不选');
  assert.ok(!/data-mks="task" checked/.test(html), 'task scope 默认不得勾选');
  assert.ok(html.indexOf('&lt;img onerror=&quot;x&quot;&gt;') >= 0, '技能描述必须转义');
  assert.equal(html.indexOf('<img onerror="x">'), -1, '不得把未转义的外部文本拼进 DOM');
  assert.ok(html.indexOf('owk_12345678') >= 0, '列表应显示 hint 前缀');
  assert.equal(/owk_[0-9a-f]{32}/.test(html), false, '任何完整 key 明文都不得出现在页面');
});

test('设置页「技能与 MCP」：/mcp/keys 响应缺 keys 字段时不崩溃，回退读取失败提示', async () => {
  const root = loadSettings({ '/mcp/keys': { ok: true } });
  await new Promise(r => setTimeout(r, 0));
  await new Promise(r => setTimeout(r, 0));
  const html = root.innerHTML;
  assert.ok(html.indexOf('id="skillmcp"') >= 0, '缺字段时分区仍应渲染');
  assert.ok(html.indexOf('读取 key 列表失败') >= 0, '缺 keys 字段应回退为读取失败提示');
  assert.equal(html.indexOf('data-mkrev='), -1, '缺字段时不得渲染吊销按钮');
});