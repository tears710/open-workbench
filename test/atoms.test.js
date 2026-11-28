'use strict';

/* 原子能力层（assets/models/atoms-model.js + assets/components/atoms.js）：
 * 一个原子 = 一处数据契约 + 一个共享组件 + 可独立关闭。
 * 这里锁三件事：注册表自洽（页面 / 依赖真实存在）、组件降级不抛错、页面接线与开关物化链路完整。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const MODEL = require('../assets/models/atoms-model.js');
const P = require('./_pages');
const caps = require('../scripts/lib/caps');

function parsePages() {
  const ids = P.pageIds();
  return ids.filter(function (id, i) { return ids.indexOf(id) === i; });
}

test('原子注册表：id 唯一、影响页面真实存在、依赖能力真实存在', () => {
  const pages = new Set(parsePages());
  const capIds = new Set(require('../assets/models/datasource-model.js').caps.map(c => c.id));
  const ids = MODEL.atoms.map(a => a.id);
  assert.equal(new Set(ids).size, ids.length, '原子 id 不可重复');
  assert.ok(ids.length >= 4, '至少登记客户画像 / 案例卡 / 消息条目 / 刷新组');
  for (const a of MODEL.atoms) {
    assert.ok(a.t && a.d && a.d.length >= 8, a.id + '：缺标题或可读说明');
    assert.ok(Array.isArray(a.pages) && a.pages.length, a.id + '：未声明影响页面');
    for (const p of a.pages) assert.ok(pages.has(p), a.id + ' 引用了不存在的页面 ' + p);
    for (const d of a.deps || []) assert.ok(capIds.has(d), a.id + ' 依赖了不存在的能力 ' + d);
    if (a.defaultMode != null) assert.equal(a.defaultMode, 'off', a.id + '：defaultMode 目前只支持 off');
  }
  assert.equal(MODEL.atomOf('scene-value').defaultMode, 'off', '场景价值头必须声明默认关闭');
});

test('custChip 模型：可点 / 不可点 / 被关闭三种归一化', () => {
  const ok = MODEL.custChip('甲客户', { cls: 'blue' });
  assert.equal(ok.openable, true);
  assert.equal(ok.title, '查看客户画像');
  assert.equal(ok.cls, 'blue');

  const no = MODEL.custChip('外部公司', { openable: false, naTitle: '不在池' });
  assert.equal(no.openable, false);
  assert.equal(no.title, '不在池');

  const off = MODEL.custChip('甲客户', { disabled: true });
  assert.equal(off.disabled, true);
  assert.equal(off.title, '客户画像能力已关闭');
});

test('msgItem 模型：钉钉深链白名单，其余退回站内页', () => {
  const DEEP = 'dingtalk://dingtalkclient/page/conversation?cid=77105792335';
  const dt = MODEL.msgItem({ id: '1', kind: 'dingtalk', title: 't', link: DEEP });
  assert.equal(dt.dtUrl, DEEP);
  assert.equal(dt.link, '');
  assert.equal(dt.kindLabel, '钉钉');

  const bad = MODEL.msgItem({ id: '2', kind: 'dingtalk', link: 'dingtalk://evil/x' });
  assert.equal(bad.dtUrl, '');
  assert.equal(bad.link, 'dingtalk://evil/x', '校验不过的原串只作为站内链接候选，组件仍会过 safeUrl');

  const lead = MODEL.msgItem({ id: '3', kind: 'lead', link: 'leads.html' });
  assert.equal(lead.dtUrl, '');
  assert.equal(lead.link, 'leads.html');
  assert.equal(lead.kindLabel, '线索');
});

test('clientUrl：客户端唤起只认钉钉会话深链 / openapp / weixin://，其余一律空', () => {
  const DEEP = 'dingtalk://dingtalkclient/page/conversation?cid=77105792335';
  assert.equal(MODEL.clientUrl('dingtalk', DEEP), DEEP);
  assert.equal(MODEL.clientUrl('dingtalk', 'dingtalk://evil/x'), '');
  assert.equal(MODEL.clientUrl('dingtalk-app', MODEL.DT_APP_URL), MODEL.DT_APP_URL);
  assert.equal(MODEL.clientUrl('dingtalk-app', 'dingtalk://dingtalkclient/action/openapp?x=1'), '');
  assert.equal(MODEL.clientUrl('weixin', MODEL.WX_APP_URL), MODEL.WX_APP_URL);
  assert.equal(MODEL.clientUrl('weixin', 'weixin://evil'), '');
  assert.equal(MODEL.clientUrl('', 'leads.html'), '', '站内链接不由本函数放行');
});

test('refresh 模型：成功 / 离线 / 能力关闭', () => {
  assert.deepEqual(MODEL.refresh({ ok: true }), { ok: true, offline: false, disabled: false, note: '' });
  assert.equal(MODEL.refresh(null).offline, true);
  const off = MODEL.refresh({ ok: false, disabled: true, note: '刷新组动作能力已关闭' });
  assert.equal(off.ok, false);
  assert.equal(off.disabled, true);
  assert.equal(off.note, '刷新组动作能力已关闭');
});

test('atomsVisible：auto 跟随依赖，on 强制，off 关闭', () => {
  const results = { cases: { state: 'ok' } };
  const auto = caps.atomsVisible(results, { atoms: {} });
  assert.equal(auto['case-card'].enabled, true, '依赖就绪 → 自动开启');
  assert.equal(auto['cust-profile'].enabled, true, '无依赖恒开');

  const bad = caps.atomsVisible({ cases: { state: 'unconfigured' } }, { atoms: {} });
  assert.equal(bad['case-card'].enabled, false, '依赖未就绪 → 自动关闭');

  const off = caps.atomsVisible(results, { atoms: { 'msg-item': 'off' } });
  assert.equal(off['msg-item'].enabled, false);
  assert.equal(off['msg-item'].mode, 'off');

  const on = caps.atomsVisible({ cases: { state: 'unconfigured' } }, { atoms: { 'case-card': 'on' } });
  assert.equal(on['case-card'].enabled, true, '强制开启不看依赖');
  assert.equal(on['case-card'].depsOk, false, '依赖就绪度如实上报');

  const defOff = caps.atomsVisible(results, { atoms: {} })['scene-value'];
  assert.equal(defOff.enabled, false, 'defaultMode:off 的原子缺省关闭');
  assert.equal(defOff.mode, 'off');
  assert.equal(caps.atomsVisible(results, { atoms: { 'scene-value': 'auto' } })['scene-value'].enabled, false, '自动在 defaultMode:off 下等于关');
});

test('配置层：atoms 只收合法键与 auto/on/off，且整段替换', () => {
  const config = require('../scripts/lib/config');
  const out = config.sanitize({ atoms: { 'cust-profile': 'off', 'case-card': 'on', bad: 'yes', 'X': 'on', 'msg-item': 'auto' } });
  assert.deepEqual(out.atoms, { 'cust-profile': 'off', 'case-card': 'on', 'msg-item': 'auto' });
  assert.equal(config.defaults().atoms && typeof config.defaults().atoms, 'object');
  assert.match(read('scripts/lib/config.js'), /if \(clean && clean\.atoms\) next\.atoms = clean\.atoms;/, 'save 必须整段替换 atoms');
});

test('物化链路：capsdoc 写 atoms，core 导出 atomEnabled，/caps 实时视图同口径', () => {
  const doc = read('scripts/lib/capsdoc.js');
  assert.match(doc, /d\.atoms = capsLib\.atomsVisible\(/);
  const core = read('assets/components/core.js');
  assert.match(core, /function atomEnabled\(id\)/);
  assert.match(core, /atomEnabled: atomEnabled/);
  assert.match(core, /CAPS\.atoms/);
  const bridge = read('scripts/bridge.js');
  assert.match(bridge, /atoms: caps\.atomsVisible\(results, cfg\)/, 'GET /caps 必须与快照同口径下发 atoms');
  assert.match(bridge, /setup: \{ done: !!\(cfg\.setup && cfg\.setup\.done === true\) \}/, 'GET /caps 补齐 setup 段');
});

test('组件层：能力关闭时降级为只读 / 空串，不抛错；开启时输出原标记', async () => {
  const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let on = true;
  let refreshed = null;
  global.window = global;
  global.SA = {
    esc: esc,
    safeUrl: u => String(u || ''),
    custOpenable: k => k !== 'nope',
    atomEnabled: () => on,
    refreshMine: g => { refreshed = g; return Promise.resolve({ ok: true }); }
  };
  global.window.OW_ATOMS_MODEL = MODEL;
  delete require.cache[require.resolve('../assets/components/atoms.js')];
  require('../assets/components/atoms.js');
  const A = global.SA.atom;
  assert.ok(A, '应挂到 SA.atom');

  const chipHtml = A.custChip('甲', { cls: 'blue' });
  assert.match(chipHtml, /data-cust="甲"/);
  assert.match(chipHtml, /class="cchip blue"/);
  assert.equal(A.custChip('nope'), '<span class="cchip na" title="不在客户池，无画像">nope</span>');
  assert.equal(A.custChip('nope', { plain: true }), '<span>nope</span>', 'plain 模式对不可点客户只输出文本');
  assert.match(A.custChip('甲', { plain: true }), /data-cust="甲"/, 'plain 不改变可点客户的按钮形态');

  const deep = 'dingtalk://dingtalkclient/page/conversation?cid=77105792335';
  const item = A.msgItem({ id: 'x', kind: 'dingtalk', title: 't', link: deep, at: '2026-10-27T00:00:00Z' });
  assert.match(item, /href="dingtalk:\/\/dingtalkclient\/page\/conversation\?cid=77105792335"/, '深链原样进 href');
  assert.match(item, /打开钉钉/);

  /* 页面接管的「打开」与附加动作：客户端链接过白名单、站内兜底过 safeUrl */
  const opened = A.msgItem({ id: 'w', kind: 'reply', title: '待回复', at: '2026-10-27T00:00:00Z' }, {
    open: { href: 'weixin://', ext: 'weixin', label: '打开微信', title: '唤起微信', fallback: { href: 'wechat.html', label: '站内' } },
    acts: [{ a: 'ai', label: '✦ AI 建议回复' }]
  });
  assert.match(opened, /href="weixin:\/\/" data-a="open-ext" data-href="weixin:\/\/"/, '微信唤起原样进 href');
  assert.match(opened, /href="wechat.html" data-a="open" data-href="wechat.html"/, '站内兜底走 open');
  assert.match(opened, /data-a="ai"/, '附加动作照常渲染');
  const bad = A.msgItem({ id: 'w2', kind: 'reply', title: 't' }, {
    open: { href: 'javascript:alert(1)', ext: 'weixin', label: '打开微信' }
  });
  assert.equal(bad.indexOf('javascript'), -1, '白名单不过的客户端串绝不进 href');

  /* 可见范围跟着渠道链接走（卡面直出「访问渠道」），字段化版式的细节见 cases_library_merge.test.js */
  const card = A.caseCard({ id: 'c1', title: '案例', srcs: ['oss'], links: [{ src: 'oss', scope: '对外', url: 'http://x/c1.html' }], pageCount: 3, entry: { url: 'http://x/c1.html' } });
  assert.match(card, /data-case="c1"/);
  assert.match(card, /<span class="tag green">对外<\/span>OSS ↗/);

  const r = await A.refreshGroup('cust');
  assert.equal(r.ok, true);
  assert.equal(refreshed, 'cust');

  on = false;
  assert.match(A.custChip('甲'), /class="cchip na"/, '关闭后降级为只读 chip');
  assert.match(A.custChip('甲'), /客户画像能力已关闭/, '关闭文案要说明原因');
  assert.equal(A.caseCard({ id: 'c1', title: '案例' }), '', '案例卡关闭后不渲染');
  assert.equal(A.msgItem({ id: 'x', kind: 'dingtalk', title: 't' }), '', '消息条目关闭后不渲染');
  const offR = await A.refreshGroup('cust');
  assert.equal(offR.disabled, true);
  assert.equal(refreshed, 'cust', '关闭后不得再触达桥');
});

test('设置页：能力与页面是「域 → 能力」两级，保存一次提交三层开关', () => {
  const st = read('assets/pages/settings.js');
  assert.match(st, /data-plgall/, '域级批量开关');
  assert.match(st, /data-atomf/, '原子能力开关');
  assert.match(st, /data-capsf/, '数据能力开关');
  assert.match(st, /data-pluginf/, '页面开关');
  assert.match(st, /S\.MODULES/, '按产品域分组');
  assert.match(st, /pl-row-main/, '能力行复用同一渲染结构');
  assert.match(st, /q\('\[data-atomf\]'\)[\s\S]{0,200}atoms\[/, 'collect 要收原子开关');
  assert.match(st, /return \{ features: features, plugins: plugins, atoms: atoms \}/);
  const css = read('assets/css/app.css');
  assert.match(css, /\.pl-grp-ctl\{/);
  assert.match(css, /\.pl-row\{/);
});

test('页面接线：使用原子的页面先加载模型与组件，再加载页面脚本', () => {
  const pages = [['index', 'home'], ['msgcenter', 'msgcenter'], ['profile', 'profile'],
    ['cases', 'cases'], ['dingtalk', 'dingtalk'],
    ['datasource', 'datasource'], ['settings', 'settings']];
  for (const [id, script] of pages) {
    const html = P.readPage(id);
    const a = html.indexOf('../assets/models/atoms-model.js');
    const b = html.indexOf('../assets/components/atoms.js');
    const c = html.indexOf('/assets/pages/' + script + '.js');
    assert.ok(a >= 0 && b >= 0, id + ' 未加载原子层');
    assert.ok(a < b && b < c, id + ' 原子层加载顺序错误（模型 → 组件 → 页面）');
  }
  /* 页面不得再各自拼客户 chip / 案例卡 / 收件箱条目 */
  for (const [id, bad] of [['cases', /data-cust="/], ['msgcenter', /function dispatchHtml\(/]]) {
    assert.doesNotMatch(P.readPageJs(id), bad, id + ' 仍保留旧的手工标记');
  }
});
