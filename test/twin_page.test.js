'use strict';
/* 数字员工页：页面级 Tab 接线 + 分身管理前端红线（结构契约） */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = fp => fs.readFileSync(path.join(ROOT, fp), 'utf8');

test('agents 页：运行台 / 分身管理 / 群管理 三个页面级 Tab 与面板', () => {
  const html = read('plugins/agentops/pages/agents.html');
  assert.match(html, /class="pt-root" id="agRoot"/);
  ['console', 'twins', 'groups'].forEach(function (id) {
    assert.match(html, new RegExp('class="[^"]*pt-tab[^"]*" data-tab="' + id + '"'));
    assert.match(html, new RegExp('data-panel="' + id + '"'));
  });
  assert.match(html, /assets\/pages\/twin\.js/);
  assert.match(html, /data\/twins\.js/);
  /* S.boot 命中登录缓存时同步执行 start()，此时 SATwin 必须已定义，否则分身/群面板永远空白 */
  assert.ok(html.indexOf('assets/pages/twin.js') < html.indexOf('/plugin-asset/agentops/assets/pages/agents.js'), 'twin.js 须先于 agents.js 加载');
});

test('agents.js：启动后挂载 panelTabs 与 SATwin', () => {
  const src = read('plugins/agentops/assets/pages/agents.js');
  assert.match(src, /S\.panelTabs\('#agRoot', \{ persist: 'agents' \}\)/);
  assert.match(src, /window\.SATwin\.init/);
});

test('全屏操作台：只保留运行台，#agRoot 承担满高链', () => {
  const css = read('assets/css/app.css');
  assert.match(css, /body\.agfs #agRoot\{display:flex/);
  assert.match(css, /body\.agfs #agRoot>\.ppanel:not\(\[data-panel="console"\]\)\{display:none!important\}/);
});

test('twin.js：离线读脱敏快照，不写本地存储、不携带凭据', () => {
  const src = read('assets/pages/twin.js');
  assert.match(src, /window\.__TWINS__/);
  assert.doesNotMatch(src, /localStorage\./);
  assert.doesNotMatch(src, /Authorization|Bearer\s|qca[_-]?pat|app[_-]?secret/i);
});

test('core.js：桥客户端支持 PATCH（绑定暂停 / 恢复）', () => {
  const src = read('assets/components/core.js');
  assert.match(src, /patch: function \(p, b, ms\) \{ return bridgeReq\('PATCH'/);
});
