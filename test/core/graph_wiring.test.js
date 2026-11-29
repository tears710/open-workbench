'use strict';
/* 统一关系图谱接线契约：微信/钉钉两个旧图谱已合并为本体管理主场，三挂载点共用一套引擎与派生层
 * —— rel-graph.js / rel-model.js 已退役；数据单源 = 本体生效图（data/ontology_effective.js）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

test('旧组件退役：无任何页面/脚本再引用 rel-graph / rel-model', () => {
  for (const dir of ['pages', 'assets', 'scripts']) {
    const walk = d => fs.readdirSync(path.join(root, d), { withFileTypes: true })
      .flatMap(e => e.isDirectory() ? walk(d + '/' + e.name) : [d + '/' + e.name])
      .filter(f => /\.(js|html|css)$/.test(f));
    for (const f of walk(dir)) {
      const c = read(f);
      assert.doesNotMatch(c, /rel-graph\.js|rel-model\.js|OW_REL_MODEL/, f + ' 仍引用已退役组件');
    }
  }
  assert.equal(fs.existsSync(path.join(root, 'assets/components/rel-graph.js')), false, 'rel-graph.js 应已删除');
  assert.equal(fs.existsSync(path.join(root, 'assets/models/rel-model.js')), false, 'rel-model.js 应已删除');
});

test('三个挂载点统一引用：生效图 + graph-model + ontology-graph 引擎', () => {
  for (const p of ['pages/dingtalk.html', 'pages/wechat.html']) {
    const h = read(p);
    assert.match(h, /data\/ontology_effective\.js/, p + ' 未引入生效图快照');
    assert.match(h, /assets\/models\/graph-model\.js/, p + ' 未引入统一派生层');
    assert.match(h, /assets\/components\/ontology-graph\.js/, p + ' 未引入统一渲染引擎');
  }
  const ont = read('pages/ontology.html');
  assert.match(ont, /assets\/models\/graph-model\.js/, 'ontology.html 未引入统一派生层');
  assert.match(ont, /assets\/components\/ontology-graph\.js/, 'ontology.html 未引入统一渲染引擎');
  /* dingtalk 关系全景保持 OW_REL.mount 入口（dingtalk.js onChange 零改动） */
  const dt = read('pages/dingtalk.html');
  assert.match(dt, /assets\/components\/rel-view\.js/, 'dingtalk.html 未引入关系全景装配层');
  assert.match(read('assets/pages/dingtalk.js'), /id === 'rel' && window\.OW_REL\) window\.OW_REL\.mount\(\)/);
  assert.match(read('assets/components/rel-view.js'), /window\.OW_REL = \{ mount: mount \}/);
});

test('派生层与引擎契约：三视图导出齐全、引擎双布局、生效图物化模板在库', () => {
  const GM = require('../../assets/models/graph-model');
  for (const k of ['asGraph', 'starView', 'wxRadialView', 'entity360', 'bucketOf', 'shortName']) {
    assert.equal(typeof GM[k], 'function', 'graph-model 缺 ' + k);
  }
  const og = read('assets/components/ontology-graph.js');
  assert.match(og, /layout === 'radial' \? initRadial/, '引擎缺双布局分派');
  assert.match(og, /window\.OW_ONGRAPH = \{/, '引擎未导出 OW_ONGRAPH');
  /* 视图禁止名称模糊拼接：图谱边一律来自本体链接（bindsCustomer） */
  const gmSrc = read('assets/models/graph-model.js');
  assert.match(gmSrc, /bindsCustomer/, '派生层未消费本体绑定边');
  const css = read('assets/css/app.css');
  for (const cls of ['re-k-gcust', 're-k-gme', 're-rings', 'rn.is-hot', 'rn.unbound', 'og-radial']) {
    assert.match(css, new RegExp(cls.replace(/\./g, '\\.')), 'app.css 缺引擎样式 ' + cls);
  }
  assert.match(read('data/ontology_effective.js.example'), /window\.__ONTOLOGY_EFFECTIVE__=/, '生效图物化模板缺失');
});
