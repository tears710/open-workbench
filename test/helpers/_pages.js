'use strict';
/* 页面资产定位：核心 pages/ 与插件包 plugins/<id>/pages/ 二选一。
 * 页面迁出为插件包后，测试不再硬编码核心路径；找不到时明确报错，避免静默跳过。 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');

function packs() {
  const dir = path.join(root, 'plugins');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .map(id => ({ id: id, dir: path.join(dir, id) }))
    .filter(x => fs.existsSync(path.join(x.dir, 'plugin.json')));
}

function pageHtmlPath(id) {
  const core = path.join(root, 'pages', id + '.html');
  if (fs.existsSync(core)) return core;
  for (const p of packs()) {
    const f = path.join(p.dir, 'pages', id + '.html');
    if (fs.existsSync(f)) return f;
  }
  throw new Error('页面不存在（核心与插件包均未找到）：' + id);
}

function pageJsPath(id) {
  const core = path.join(root, 'assets', 'pages', id + '.js');
  if (fs.existsSync(core)) return core;
  for (const p of packs()) {
    const f = path.join(p.dir, 'assets', 'pages', id + '.js');
    if (fs.existsSync(f)) return f;
  }
  throw new Error('页面脚本不存在（核心与插件包均未找到）：' + id);
}

function readPage(id) { return fs.readFileSync(pageHtmlPath(id), 'utf8'); }
function readPageJs(id) { return fs.readFileSync(pageJsPath(id), 'utf8'); }

/* 核心 + 插件的全部页面脚本源码（消费层防漂移用） */
function allPageSources() {
  const out = [];
  const core = path.join(root, 'assets', 'pages');
  if (fs.existsSync(core)) {
    for (const f of fs.readdirSync(core)) if (f.endsWith('.js')) out.push(fs.readFileSync(path.join(core, f), 'utf8'));
  }
  for (const p of packs()) {
    const dir = path.join(p.dir, 'assets', 'pages');
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) if (f.endsWith('.js')) out.push(fs.readFileSync(path.join(dir, f), 'utf8'));
  }
  return out.join('\n');
}

/* 核心 PAGES id + 各插件清单声明的页面 id */
function pageIds() {
  const ids = [];
  const core = fs.readFileSync(path.join(root, 'assets', 'components', 'core.js'), 'utf8');
  const block = core.match(/const PAGES = \[([\s\S]*?)\n  \];/);
  if (block) for (const m of block[1].matchAll(/\{ id: '([\w-]+)'/g)) ids.push(m[1]);
  for (const p of packs()) {
    let m;
    try { m = JSON.parse(fs.readFileSync(path.join(p.dir, 'plugin.json'), 'utf8')); } catch (e) { continue; }
    for (const page of m.pages || []) ids.push(page.id);
  }
  return ids;
}

module.exports = { root, packs, pageHtmlPath, pageJsPath, readPage, readPageJs, allPageSources, pageIds };
