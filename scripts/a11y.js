#!/usr/bin/env node
'use strict';
/* 运行时无障碍冒烟：真实浏览器 + DevTools 协议，零依赖。
 *
 * 用法：
 *   npm run a11y:runtime -- --url http://127.0.0.1:8899/pages/index.html [--url ...]
 *   npm run a11y:runtime -- --all [--json]
 *   OW_CHROME=/path/to/chrome npm run a11y:runtime -- --all
 *
 * CI 没有浏览器时输出 skipped 并以 0 退出；发现问题退出 1。 */
const path = require('path');
const rt = require('./lib/a11y_runtime');

const ROOT = path.join(__dirname, '..');

function parseArgs(argv) {
  const out = { urls: [], json: false, all: false, timeout: 8000, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url') out.urls.push(argv[++i]);
    else if (a === '--all') out.all = true;
    else if (a === '--json') out.json = true;
    else if (a === '--timeout') out.timeout = Number(argv[++i]);
    else if (a === '--chrome') out.bin = argv[++i];
    else if (a === '-h' || a === '--help') out.help = true;
    else throw new Error('未知参数：' + a);
  }
  if (out.timeout && (!Number.isFinite(out.timeout) || out.timeout < 1000)) throw new Error('--timeout 需 ≥1000ms');
  return out;
}

function allPages() {
  const fs = require('fs');
  const out = fs.readdirSync(path.join(ROOT, 'pages')).filter(f => f.endsWith('.html'))
    .map(f => 'file://' + path.join(ROOT, 'pages', f));
  const pdir = path.join(ROOT, 'plugins');
  let packs = [];
  try { packs = fs.readdirSync(pdir); } catch (e) { /* 仓库可无插件包目录 */ }
  for (const d of packs) {
    const dir = path.join(pdir, d, 'pages');
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) if (f.endsWith('.html')) out.push('file://' + path.join(dir, f));
  }
  return out;
}

function main(argv) {
  let opts;
  try { opts = parseArgs(argv); }
  catch (e) { console.error(e.message); return 2; }
  if (opts.help || (!opts.urls.length && !opts.all)) {
    console.log('用法：npm run a11y:runtime -- --url <page> [--url <page>] [--all] [--json] [--timeout ms]');
    console.log('运行时检查：重复 id、控件名称、图片 alt、iframe title、lang/title/h1、新窗口 rel。');
    console.log('浏览器：OW_CHROME=/path/to/chrome；未安装时输出 skipped（退出码 0）。');
    return opts.help ? 0 : 2;
  }
  const urls = opts.all ? allPages() : opts.urls;
  return rt.run(urls, { timeout: opts.timeout, bin: opts.bin }).then(r => {
    if (r.skipped) {
      console.log((opts.json ? JSON.stringify(r) : '△ ' + r.note));
      return 0;
    }
    if (opts.json) { console.log(JSON.stringify(r, null, 2)); return r.ok ? 0 : 1; }
    let total = 0;
    for (const p of r.pages) {
      const issues = p.issues || [];
      const errs = p.exceptions || [];
      total += issues.length + errs.length;
      console.log((issues.length || errs.length ? '✖ ' : '✔ ') + p.url + '（' + issues.length + ' 项）');
      for (const i of issues) console.log('  - [' + i.rule + '] ' + i.target + '：' + i.detail);
      for (const e of errs) console.log('  - [runtime] ' + e);
    }
    console.log(total ? '✖ 共 ' + total + ' 项问题' : '✔ 全部通过');
    return total ? 1 : 0;
  }).catch(e => { console.error('✖ ' + e.message); return 1; });
}

if (require.main === module) main(process.argv.slice(2)).then(code => { process.exitCode = code; });

module.exports = { parseArgs, allPages, main };
