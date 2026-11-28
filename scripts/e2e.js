#!/usr/bin/env node
'use strict';
/* 端侧 E2E：在真实浏览器里打开受影响页面，断言渲染/控制台/CSP/布局/共享壳交互，并截图。
 *
 * 用法：
 *   npm run e2e -- --page pages/index.html
 *   npm run e2e -- --changed origin/master
 *   npm run e2e -- --all [--json] [--shots all]
 *   npm run e2e -- --changed origin/master --list   # 只选页，不开浏览器
 *
 * 无浏览器时输出 skipped 并以 0 退出；发现缺陷退出 1；参数错误退出 2。 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const rt = require('./lib/e2e_runtime');

const ROOT = path.join(__dirname, '..');

function usage() {
  console.log('用法：npm run e2e -- [--page <页面> ...] [--all] [--changed <git基线>] [选项]');
  console.log('选项：');
  console.log('  --out <目录>     证据目录，默认 artifacts/output/evidence/e2e/<时间戳>');
  console.log('  --list           只输出受影响页面，不启动浏览器');
  console.log('  --json           机器可读输出');
  console.log('  --shots all      额外截取命令面板/窄屏抽屉状态');
  console.log('  --no-shot        只断言不截图');
  console.log('  --base <url>     用已有 http 基址打开（默认自动起本地静态服务）');
  console.log('  --file           改用 file:// 直开（插件页不适用，会跳过）');
  console.log('  --timeout <ms>   单页加载超时，默认 8000');
  console.log('  --settle <ms>    加载后等待，默认 800');
  console.log('  --chrome <路径>  指定浏览器（等价 OW_CHROME）');
}

function gitMeta() {
  const run = (args) => {
    try { return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim(); } catch { return ''; }
  };
  return { commit: run(['rev-parse', '--short', 'HEAD']), remote: run(['remote', 'get-url', 'origin']) };
}

function resolvePages(opts) {
  let sel;
  if (opts.changed) {
    const files = rt.gitChangedFiles(ROOT, opts.changed);
    sel = Object.assign({ files }, rt.selectPagesFromChanges(ROOT, files));
  } else if (opts.all) {
    sel = { files: [], pages: rt.listPages(ROOT), notes: [], needsReview: false };
  } else {
    const pages = [];
    const notes = [];
    for (const p of opts.pages) {
      const norm = p.replace(/\\/g, '/').replace(/^\.\//, '');
      if (fs.existsSync(path.join(ROOT, norm))) pages.push(norm);
      else notes.push(norm + '：文件不存在，已跳过');
    }
    sel = { files: [], pages: Array.from(new Set(pages)), notes, needsReview: false };
  }
  if (opts.file || /^file:/i.test(opts.base)) {
    const skipped = sel.pages.filter((p) => p.startsWith('plugins/'));
    if (skipped.length) {
      sel.pages = sel.pages.filter((p) => !p.startsWith('plugins/'));
      sel.notes = sel.notes.concat(skipped.map((p) => p + '：插件页需 http 托管，file:// 模式不适用'));
    }
  }
  return sel;
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

async function main(argv) {
  let opts;
  try { opts = rt.parseArgs(argv); } catch (e) { console.error(e.message); return 2; }
  if (opts.help) { usage(); return 0; }
  if (!opts.pages.length && !opts.all && !opts.changed) { usage(); return 2; }

  let sel;
  try { sel = resolvePages(opts); } catch (e) { console.error('选页失败：' + e.message); return 2; }

  if (opts.list) {
    const out = {
      changed: opts.changed || null, files: sel.files, pages: sel.pages,
      notes: sel.notes, needsReview: sel.needsReview
    };
    if (opts.json) console.log(JSON.stringify(out, null, 2));
    else {
      console.log('E2E 选页（未启动浏览器）');
      if (opts.changed) console.log('基线：' + opts.changed + '（' + sel.files.length + ' 个改动文件）');
      console.log('页面（' + sel.pages.length + '）：' + (sel.pages.join(', ') || '无'));
      for (const n of sel.notes) console.log('  · ' + n);
      if (sel.needsReview) console.log('⚠ 触及端侧文件但未映射到页面：需人工判定是否补 E2E');
    }
    return 0;
  }

  if (!sel.pages.length) {
    console.log('E2E：未选中任何页面');
    for (const n of sel.notes) console.log('  · ' + n);
    if (sel.needsReview) console.log('⚠ 触及端侧文件但未映射到页面：需人工判定是否补 E2E');
    return 0;
  }

  const outDir = path.resolve(ROOT, opts.out || path.join('artifacts', 'output', 'evidence', 'e2e', stamp()));
  const startedAt = new Date().toISOString();
  const viewports = [rt.VIEWPORTS.desktop, rt.VIEWPORTS.narrow];
  let outcome;
  try {
    outcome = await rt.runPages(sel.pages, {
      root: ROOT, outDir, timeout: opts.timeout, settle: opts.settle,
      chrome: opts.chrome, base: opts.file ? 'file://' : opts.base, noShot: opts.noShot,
      shots: opts.shots, viewports
    });
  } catch (e) {
    console.error('E2E 启动失败：' + e.message);
    return 1;
  }

  if (outcome.skipped) {
    if (opts.json) console.log(JSON.stringify({ skipped: true, note: outcome.note, selected: sel }, null, 2));
    else console.log('△ ' + outcome.note);
    return 0;
  }

  const meta = gitMeta();
  const failed = outcome.results.filter((r) => !r.ok);
  const payload = {
    startedAt, finishedAt: new Date().toISOString(),
    cwd: ROOT, node: process.version, platform: process.platform + '-' + process.arch,
    chrome: outcome.chrome, base: outcome.base, commit: meta.commit, remote: meta.remote,
    changed: opts.changed || null, changedFiles: sel.files, notes: sel.notes,
    pages: sel.pages, viewports: viewports.map((v) => v.label), mode: opts.file ? 'file' : 'http',
    pass: outcome.results.length - failed.length, fail: failed.length,
    results: outcome.results
  };
  rt.writeEvidence(outDir, payload);

  if (opts.json) console.log(JSON.stringify(payload, null, 2));
  else {
    for (const r of outcome.results) {
      console.log((r.ok ? '✔ ' : '✖ ') + r.page + ' [' + r.screenshots.map((s) => s.label).join(',') + '] '
        + Object.keys(r.checks).length + ' checks · ' + (r.durationMs / 1000).toFixed(1) + 's');
      for (const f of r.failures) console.log('   - ' + f);
      for (const w of r.warnings.slice(0, 3)) console.log('   · ' + w);
    }
    console.log('结果：' + (outcome.results.length - failed.length) + ' 通过 / ' + failed.length + ' 失败');
    console.log('证据：' + path.relative(ROOT, path.join(outDir, 'summary.json')));
    console.log('截图：' + path.relative(ROOT, path.join(outDir, 'index.html')));
  }
  return failed.length ? 1 : 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }).catch((e) => { console.error(e); process.exitCode = 1; });
}

module.exports = { main };
