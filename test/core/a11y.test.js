'use strict';
/* 无障碍与链接安全静态冒烟（零依赖，替代 Playwright+axe 的最小门禁）
 *
 * 页面是同构的静态壳，主要可访问性风险在骨架与手写对话框：
 * lang / viewport / 标题层级之外，先挡住「重复 id、控件无名字、label 悬空、
 * 图片缺 alt、新窗口链接缺 rel」这几类确定性问题。真正的运行时 axe 扫描
 * 需要引入 Playwright，与「零运行依赖」红线冲突，留作可选开发依赖。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');

function pageFiles() {
  const out = fs.readdirSync(path.join(root, 'pages')).filter(f => f.endsWith('.html')).map(f => 'pages/' + f);
  const pdir = path.join(root, 'plugins');
  let packs = [];
  try { packs = fs.readdirSync(pdir); } catch (e) { /* 仓库可无插件包目录 */ }
  for (const d of packs) {
    const dir = path.join(pdir, d, 'pages');
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) if (f.endsWith('.html')) out.push('plugins/' + d + '/pages/' + f);
  }
  return out.sort();
}

const FILES = pageFiles();

function read(rel) { return fs.readFileSync(path.join(root, rel), 'utf8'); }

test('骨架基线：doctype / lang / charset / viewport', () => {
  assert.ok(FILES.length >= 19, '页面数量异常：' + FILES.length);
  for (const rel of FILES) {
    const s = read(rel);
    assert.match(s, /^<!DOCTYPE html>/i, rel + ' 缺 doctype');
    assert.match(s, /<html[^>]*\blang="zh-CN"/, rel + ' 缺 lang="zh-CN"');
    assert.match(s, /<meta[^>]*charset="utf-8"/i, rel + ' 缺 charset');
    assert.match(s, /<meta[^>]*name="viewport"/, rel + ' 缺 viewport');
  }
});

test('id 唯一、label for 有落点', () => {
  for (const rel of FILES) {
    const s = read(rel);
    const ids = [...s.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]);
    const dup = [...new Set(ids.filter((x, i) => ids.indexOf(x) !== i))];
    assert.deepEqual(dup, [], rel + ' 存在重复 id：' + dup.join('、'));
    const fors = [...s.matchAll(/<label[^>]*\bfor="([^"]+)"/g)].map(m => m[1]);
    const dangling = [...new Set(fors.filter(x => ids.indexOf(x) < 0))];
    assert.deepEqual(dangling, [], rel + ' 的 label for 无对应控件：' + dangling.join('、'));
  }
});

test('表单控件与按钮都有可访问名称', () => {
  for (const rel of FILES) {
    const s = read(rel);
    const ctrls = [...s.matchAll(/<(input|select|textarea)\b([^>]*)>/g)];
    for (const c of ctrls) {
      const attrs = c[2] || '';
      assert.match(attrs, /\bid=|\baria-label=|\btitle=/, rel + ' 的 <' + c[1] + '> 缺 id / aria-label / title');
    }
    const btns = [...s.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)];
    for (const b of btns) {
      const name = String(b[2]).replace(/<[^>]*>/g, '').trim();
      assert.ok(name || /aria-label=|\btitle=/.test(b[1] || ''), rel + ' 有空名按钮：' + String(b[1]).slice(0, 60));
    }
  }
});

test('图片 alt 与新窗口链接 rel', () => {
  for (const rel of FILES) {
    const s = read(rel);
    for (const m of s.matchAll(/<img\b([^>]*)>/g)) {
      assert.match(m[1] || '', /\balt=/, rel + ' 的 <img> 缺 alt');
    }
    for (const m of s.matchAll(/<a\b([^>]*)>/g)) {
      const attrs = m[1] || '';
      if (!/\btarget="_blank"/.test(attrs)) continue;
      assert.match(attrs, /\brel="[^"]*noopener/, rel + ' 的 target=_blank 链接缺 rel="noopener"');
    }
  }
});
