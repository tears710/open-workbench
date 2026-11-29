'use strict';
/* T3.11+T3.14 前端安全：safeUrl 白名单行为、全量 URL 拼接点覆盖、cdCell 二次转义清除、iframe error 死代码替换 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const read = fp => fs.readFileSync(path.join(ROOT, fp), 'utf8');

/* 从 core.js 源码切出 safeUrl 函数体并求值，保证测的就是线上那一份 */
function loadSafeUrl() {
  const src = read('assets/components/core.js');
  const m = src.match(/function safeUrl\(u\) \{[\s\S]*?\n  \}/);
  assert.ok(m, 'core.js 中存在 safeUrl 函数');
  return new Function('return (' + m[0].replace(/^function safeUrl/, 'function') + ')')();
}

test('safeUrl: javascript:/data:/vbscript: 等危险协议一律归为 #', () => {
  const safeUrl = loadSafeUrl();
  assert.equal(safeUrl('javascript:alert(1)'), '#');
  assert.equal(safeUrl('JaVaScRiPt:alert(1)'), '#');
  assert.equal(safeUrl(' javascript:alert(1)'), '#');
  assert.equal(safeUrl('data:text/html,<script>alert(1)</script>'), '#');
  assert.equal(safeUrl('vbscript:msgbox(1)'), '#');
  assert.equal(safeUrl('file:///etc/passwd'), '#');
});

test('safeUrl: http/https/协议相对/站内相对路径放行', () => {
  const safeUrl = loadSafeUrl();
  assert.equal(safeUrl('http://127.0.0.1:19820/console'), 'http://127.0.0.1:19820/console');
  assert.equal(safeUrl('https://aone.example.com/x'), 'https://aone.example.com/x');
  assert.equal(safeUrl('//host.example/path'), '//host.example/path');
  assert.equal(safeUrl('/customers.html'), '/customers.html');
  assert.equal(safeUrl('./page.html'), './page.html');
  assert.equal(safeUrl('../up.html'), '../up.html');
  assert.equal(safeUrl('#/cust/X'), '#/cust/X');
  assert.equal(safeUrl('?q=1'), '?q=1');
  assert.equal(safeUrl('health.html'), 'health.html');
});

test('safeUrl: 空值兜底为 #（不产生 href=""）', () => {
  const safeUrl = loadSafeUrl();
  assert.equal(safeUrl(''), '#');
  assert.equal(safeUrl(null), '#');
  assert.equal(safeUrl(undefined), '#');
});

test('T3.11: 全仓 href/window.open 拼接点必须经过 safeUrl', () => {
  const dir = path.join(ROOT, 'assets');
  const offenders = [];
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).forEach(e => {
    const fp = path.join(d, e.name);
    if (e.isDirectory()) return walk(fp);
    if (!e.name.endsWith('.js')) return;
    const src = fs.readFileSync(fp, 'utf8');
    const rel = path.relative(ROOT, fp);
    src.split('\n').forEach((line, i) => {
      if (/href="' \+ esc\(/.test(line) && !/safeUrl\(/.test(line)) offenders.push(rel + ':' + (i + 1) + ' href 未套 safeUrl');
      if (/window\.open\(/.test(line) && !/safeUrl\(/.test(line)) offenders.push(rel + ':' + (i + 1) + ' window.open 未套 safeUrl');
      if (/iframe[^>]*data-src="' \+ esc\(/.test(line) && !/safeUrl\(/.test(line)) offenders.push(rel + ':' + (i + 1) + ' iframe data-src 未套 safeUrl');
    });
  });
  walk(dir);
  assert.deepEqual(offenders, []);
});

test('M1: location.href 跳转面——非纯字面量赋值必须套 safeUrl（展示面有防护、跳转面不得裸奔）', () => {
  const offenders = [];
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).forEach(e => {
    const fp = path.join(d, e.name);
    if (e.isDirectory()) { if (e.name !== 'vendor') walk(fp); return; }
    if (!e.name.endsWith('.js')) return;
    const src = fs.readFileSync(fp, 'utf8');
    const rel = path.relative(ROOT, fp);
    src.split('\n').forEach((line, i) => {
      if (!/location\.href\s*=/.test(line) || /location\.href\s*===/.test(line)) return;
      if (/safeUrl\(/.test(line)) return;
      const rhs = line.replace(/^.*?location\.href\s*=\s*/, '');
      if (/^'[^']*'(\s*;.*)?$/.test(rhs)) return;
      offenders.push(rel + ':' + (i + 1) + ' location.href 非字面量未套 safeUrl');
    });
  });
  walk(path.join(ROOT, 'assets'));
  assert.deepEqual(offenders, []);
});

test('T3.11: cdCell 调用不再二次 esc（cdCell 内部已转义）', () => {
  const offenders = [];
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).forEach(e => {
    const fp = path.join(d, e.name);
    if (e.isDirectory()) return walk(fp);
    if (!e.name.endsWith('.js')) return;
    const src = fs.readFileSync(fp, 'utf8');
    const rel = path.relative(ROOT, fp);
    src.split('\n').forEach((line, i) => {
      if (/cdCell\([^)]*esc\(/.test(line)) offenders.push(rel + ':' + (i + 1));
    });
  });
  walk(path.join(ROOT, 'assets'));
  assert.deepEqual(offenders, []);
});

test('T3.14: iframe error 死代码已删，改为 no-cors fetch 探测 + load 清除', () => {
  const core = read('assets/components/core.js');
  /* 头像 IMG 的捕获阶段 error 监听（core.js avatarHtml）是有效代码；只断言 iframe 的 error 监听已删 */
  assert.doesNotMatch(core, /querySelectorAll\('iframe'\)[\s\S]{0,120}addEventListener\('error'/,
    'iframe error 事件监听（跨域永不触发）应已删除');
  assert.match(core, /function probeFrame\(/);
  assert.match(core, /mode: 'no-cors'/);
  assert.match(core, /probeFrame\(f, f\.dataset\.src\)/, 'switchTab 设 src 时必须挂探测');
  assert.match(core, /addEventListener\('load', function \(\) \{ f\.closest\('\.iframe-wrap'\)\.classList\.remove\('down'\)/, 'load 后必须清除 .down');
});

test('T3.11: safeUrl 已挂到 window.SA 导出', () => {
  const core = read('assets/components/core.js');
  assert.match(core, /esc: esc, safeUrl: safeUrl,/);
});
