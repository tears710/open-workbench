'use strict';
/* 页面门禁（D1/D3）：显式登记才可见 —— caps[].pages 是唯一事实源。
 * 覆盖：悬空 cap / 页面归属 / 空配置默认矩阵 / on 强制 / 通用壳空态。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const MODEL = require(path.join(root, 'assets/models/datasource-model'));
const PLUGINS = require(path.join(root, 'assets/models/plugins-model'));
const caps = require(path.join(root, 'scripts/lib/caps'));
const demoSnapshots = require(path.join(root, 'scripts/lib/demo-snapshot'));

/* core.js 的 PAGES 是浏览器 IIFE，按对象字面量解析（与 nav_modules 同法，不执行页面代码） */
function pagesOf() {
  const src = fs.readFileSync(path.join(root, 'assets/components/core.js'), 'utf8');
  const start = src.indexOf('const PAGES = [');
  const block = src.slice(start, src.indexOf('];', start));
  const out = [];
  for (const m of block.matchAll(/\{ id: '([^']+)', file: '([^']+)'([^}]*)\}/g)) {
    const cm = /cap: '([^']+)'/.exec(m[3]);
    out.push({ id: m[1], file: m[2], cap: cm ? cm[1] : null });
  }
  return out;
}

function allResults(state) {
  const out = {};
  for (const c of MODEL.caps) out[c.id] = { t: c.t, state, enabled: true, missing: [] };
  return out;
}

function visMap(results, cfg) {
  return Object.fromEntries(caps.pluginsVisible(results || {}, cfg || {}).map(p => [p.id, p]));
}

test('能力登记无悬空：PAGES 的 cap 与 requires 里的 cap 都存在', () => {
  const ids = new Set(MODEL.caps.map(c => c.id));
  const pages = pagesOf();
  assert.ok(pages.length >= 20, 'PAGES 解析失败：' + pages.length);
  for (const p of pages) if (p.cap) assert.ok(ids.has(p.cap), p.id + ' 引用了不存在的能力 ' + p.cap);
  for (const c of MODEL.caps) {
    for (const token of c.requires || []) {
      for (const group of caps.parseToken(token)) {
        for (const atom of group) {
          const m = /^cap:(.+)$/.exec(atom);
          if (m) assert.ok(ids.has(m[1]), c.id + ' 依赖了不存在的能力 ' + m[1]);
        }
      }
    }
  }
  for (const c of MODEL.caps) for (const id of c.pages || []) {
    assert.ok(pages.some(p => p.id === id), c.id + ' 的 pages 指向不存在的页面 ' + id);
  }
});

test('页面归属：每个 PAGES 都有插件开关，受控页都能反查到能力', () => {
  const pages = pagesOf();
  const pluginIds = new Set(PLUGINS.plugins.map(p => p.id));
  const pageIds = new Set(pages.map(p => p.id));
  for (const p of pages) assert.ok(pluginIds.has(p.id), p.id + ' 缺少插件层开关');
  for (const pl of PLUGINS.plugins) assert.ok(pageIds.has(pl.id), '插件 ' + pl.id + ' 没有对应页面');
  assert.deepEqual(PLUGINS.plugins.filter(p => p.id === 'ipd'), [], '内置插件表不应再有 ipd');
  for (const id of ['env', 'datasource', 'arch', 'health', 'logs']) {
    assert.equal(PLUGINS.pluginOf(id).core, true, id + ' 应为核心页（不可关闭）');
  }
  const ctl = new Set(MODEL.caps.flatMap(c => c.pages || []));
  for (const id of ['msgcenter', 'reply-workflow', 'ask', 'ontology', 'intel']) {
    assert.ok(ctl.has(id), id + ' 缺少控制能力（D3）');
  }
  assert.ok(MODEL.caps.some(c => c.id === 'intel'), 'intel 能力应已登记，不再是悬空引用');
});

test('空配置默认矩阵：非 core 无能力页隐藏，core 页常显，受控页不可见', () => {
  const vis = visMap(allResults('unconfigured'));
  for (const id of ['index', 'env', 'datasource', 'arch', 'health', 'logs', 'setup', 'profile', 'settings', 'access']) {
    assert.equal(vis[id].visible, true, id + ' 应为核心页常显');
    assert.equal(vis[id].mode, 'core');
  }
  for (const id of ['msgcenter', 'reply-workflow', 'ask', 'pet', 'ontology', 'intel', 'dingtalk', 'todo', 'wechat', 'cases', 'industry', 'qwc', 'kb']) {
    assert.equal(vis[id].visible, false, id + ' 空配置下应隐藏');
  }
  assert.equal(vis.pet.depsOk, false, '无控制能力不应报依赖就绪');
});

test('on 强制显示 / off 隐藏：无控制能力的页 auto 不再常显', () => {
  const none = allResults('unconfigured');
  const on = visMap(none, { plugins: { pet: 'on', msgcenter: 'on' } });
  assert.equal(on.pet.visible, true, 'on 应强制显示无能力页');
  assert.equal(on.msgcenter.visible, true, 'on 应强制显示受控页');
  assert.equal(on.pet.depsOk, false, '强制显示不改变依赖就绪度');
  const off = visMap(none, { plugins: { env: 'off' } });
  assert.equal(off.env.visible, true, 'core 页不可被 off 关闭');
  assert.equal(off.env.mode, 'core');
});

test('补齐能力后页面自动出现：im / ask / intel / ontology 归属生效', () => {
  const ok = { t: '', state: 'ok', enabled: true, missing: [] };
  const im = allResults('unconfigured');
  im.im = ok;
  const a = visMap(im);
  assert.equal(a.msgcenter.visible, true, 'im 就绪 → 消息中心出现');
  assert.equal(a['reply-workflow'].visible, true, 'im 就绪 → 回复工作流出现');
  assert.equal(a.dingtalk.visible, false, '页面只跟随自身控制能力，不被兄弟页带走');
  assert.equal(a.ask.visible, false, '问答与消息通道无关');

  const ask = allResults('unconfigured');
  ask.ask = ok;
  assert.equal(visMap(ask).ask.visible, true, 'ask 就绪 → 问答页出现');

  const ix = allResults('unconfigured');
  ix.intel = ok;
  assert.equal(visMap(ix).intel.visible, true, 'intel 就绪 → 案例索引出现');

  const onto = allResults('unconfigured');
  onto.ontology = ok;
  assert.equal(visMap(onto).ontology.visible, true, 'ontology 就绪 → 本体页出现');

  const all = visMap(allResults('ok'));
  for (const pl of PLUGINS.plugins) {
    /* pet 不登记控制能力：能力全就绪也不会自动出现，仍需设置页显式开启 */
    if (pl.id === 'pet') assert.equal(all[pl.id].visible, false, 'pet 无控制能力，保持默认隐藏');
    else assert.equal(all[pl.id].visible, true, pl.id + ' 全就绪时应可见');
  }
});

test('demo 快照显式登记 plugins/pages：core + 业务样例可见，其余隐藏', () => {
  const raw = demoSnapshots.build().get('_caps.js');
  const m = /window\.__SA_CAPS__ = ([\s\S]*);\s*$/.exec(raw);
  assert.ok(m, 'demo _caps.js 格式异常');
  const doc = JSON.parse(m[1]);
  assert.ok(doc.plugins && Object.keys(doc.plugins).length, 'demo 必须显式写 plugins，空对象会被当成全开放');
  assert.ok(doc.pages && Object.keys(doc.pages).length, 'demo 必须显式写 pages');
  const visible = new Set(Object.keys(doc.plugins).filter(id => doc.plugins[id].visible));
  const demoBiz = new Set(['todo', 'dingtalk', 'cases']);
  for (const pl of PLUGINS.plugins) {
    assert.equal(visible.has(pl.id), pl.core === true || demoBiz.has(pl.id), pl.id + ' 的演示可见性不符');
  }
  const ctl = Array.from(new Set(MODEL.caps.flatMap(c => c.pages || [])));
  for (const id of ctl) assert.equal(doc.pages[id], demoBiz.has(id), 'demo pages.' + id + ' 应为显式布尔');
});

test('通用壳接线：驾驶舱首启空态、案例统一库空态、桥首启补空门快照', () => {
  const idx = fs.readFileSync(path.join(root, 'pages/index.html'), 'utf8');
  assert.match(idx, /id="blkStart"/, '驾驶舱应有首启空态块');
  const home = fs.readFileSync(path.join(root, 'assets/pages/home.js'), 'utf8');
  assert.match(home, /function syncStart\(\)/, '驾驶舱应同步空态显隐');
  assert.match(home, /syncStart\(\);/, 'boot 结束时应收敛空态');

  assert.match(fs.readFileSync(path.join(root, 'pages/cases.html'), 'utf8'), /id="hbEmpty"/, '案例统一库应有空态');
  const cj = fs.readFileSync(path.join(root, 'assets/pages/cases.js'), 'utf8');
  assert.match(cj, /return libPanel\('hub'\) \? 'hub' : 'cases';/, 'firstLib 应回退统一库');
  assert.match(cj, /function syncHubEmpty\(\)/, '统一库空态应同步显隐');

  const br = fs.readFileSync(path.join(root, 'scripts/bridge.js'), 'utf8');
  assert.match(br, /if \(!fs\.existsSync\(fp\)\) capsdoc\.materialize\(\{\}, caps\.pagesVisible\(\{\}\)\)/,
    '桥 listening 时应为缺失的 _caps.js 补一份空门快照');
});