#!/usr/bin/env node
/*
 * 本机补充案例 → 展示图（data/qwc-extras-media/<key>.png）
 *
 * 每条补充案例从原始材料取一帧，作为卡片封面与「案例页」素材（qwc_fetch 自动挂载）：
 *   · PDF   ：pdftoppm 渲染登记的那一页（案例合集里一页一案例）
 *   · PPT   ：登记了 slide 就抽该页里最大的那张图（整页截图），否则 qlmanage 出首页封面
 *   · HTML  ：Chrome 无头截首屏
 * 工具缺失只跳过对应条目并打印原因，不阻塞；素材目录里的旧图保持不动。
 * 用法：node tools/fetch/qwc_media.js [--force]
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const Q = require('./qwc_fetch.js');
const { readZip } = require('../../scripts/lib/xlsx.js');

const ROOT = path.join(__dirname, '..', '..');
const CONFIG = path.join(__dirname, '..', 'qwc.json');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const MIN_SLIDE_IMG = 60 * 1024;

function homePath(p) {
  const s = String(p || '');
  return s === '~' || s.indexOf('~/') === 0 ? path.join(os.homedir(), s.slice(1)) : s;
}

function sourceRoot() {
  let cfg = null;
  try { cfg = JSON.parse(fs.readFileSync(CONFIG, 'utf8')); } catch (e) { return ''; }
  const root = cfg && cfg.source && cfg.source.root;
  return root ? homePath(root) : '';
}

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.error) return { ok: false, why: (r.error.code === 'ENOENT' ? cmd + ' 未安装' : r.error.message) };
  if (r.status !== 0) {
    const msg = String(r.stderr || r.stdout || '').trim().split('\n').pop();
    return { ok: false, why: (msg || cmd + ' 退出码 ' + r.status).slice(-160) };
  }
  return { ok: true };
}

function tmpFile(tag, ext) {
  return path.join(os.tmpdir(), 'qwc-media-' + tag + '-' + process.pid + '-' + Date.now() + ext);
}

function fromPdf(src, decl, out) {
  const page = Math.max(1, Math.floor(Number(decl.page) || 1));
  const stem = tmpFile('pdf', '');
  const r = run('pdftoppm', ['-f', String(page), '-l', String(page), '-r', '150', '-png', '-singlefile', src, stem]);
  if (!r.ok) return r;
  try {
    fs.copyFileSync(stem + '.png', out);
    fs.unlinkSync(stem + '.png');
  } catch (e) { return { ok: false, why: '第 ' + page + ' 页没出图（页码超出？）' }; }
  return { ok: true };
}

/* PPT 没法直接栅格化：该页若贴了整页截图，抽最大的那张；否则退回首页封面 */
function fromSlide(src, decl, out) {
  const n = Math.floor(Number(decl.slide) || 0);
  if (!n) return { ok: false, why: '' };
  let zip;
  try { zip = readZip(fs.readFileSync(src)); } catch (e) { return { ok: false, why: 'pptx 结构读不了' }; }
  const rels = zip.read('ppt/slides/_rels/slide' + n + '.xml.rels');
  if (!rels) return { ok: false, why: '没有第 ' + n + ' 页' };
  const names = (String(rels).match(/media\/[^"']+\.(?:png|jpe?g)/gi) || []).map(function (s) { return 'ppt/' + s; });
  let best = null, bestSize = 0;
  names.forEach(function (nm) {
    let buf = null;
    try { buf = zip.read(nm); } catch (e) { return; }
    if (buf && buf.length > bestSize) { best = buf; bestSize = buf.length; }
  });
  if (!best || bestSize < MIN_SLIDE_IMG) return { ok: false, why: '' };
  fs.writeFileSync(out, best);
  return { ok: true };
}

function fromQuickLook(src, out) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qwc-ql-'));
  const r = run('qlmanage', ['-t', '-s', '1600', '-o', dir, src]);
  const made = r.ok ? fs.readdirSync(dir).filter(function (n) { return /\.png$/i.test(n); })[0] : '';
  if (made) fs.copyFileSync(path.join(dir, made), out);
  fs.rmSync(dir, { recursive: true, force: true });
  return made ? { ok: true } : { ok: false, why: r.ok ? 'QuickLook 没出图' : r.why };
}

function fromHtml(src, out) {
  if (!fs.existsSync(CHROME)) return { ok: false, why: '未装 Chrome' };
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'qwc-chr-'));
  const r = run(CHROME, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
    '--no-default-browser-check', '--user-data-dir=' + profile, '--window-size=1500,940',
    '--virtual-time-budget=6000', '--screenshot=' + out, 'file://' + src]);
  fs.rmSync(profile, { recursive: true, force: true });
  if (!r.ok) return r;
  return fs.existsSync(out) ? { ok: true } : { ok: false, why: 'Chrome 没出图' };
}

function firstOf(raw) {
  const arts = (raw && raw.assets) || {};
  const kinds = ['pdf', 'deck', 'html'];
  for (let i = 0; i < kinds.length; i++) {
    const list = Array.isArray(arts[kinds[i]]) ? arts[kinds[i]] : [];
    if (list.length) return { kind: kinds[i], decl: list[0] };
  }
  return null;
}

function render(src, kind, decl, out) {
  if (kind === 'pdf') return fromPdf(src, decl, out);
  if (kind === 'html') return fromHtml(src, out);
  const shot = fromSlide(src, decl, out);
  if (shot.ok) return shot;
  const cover = fromQuickLook(src, out);
  if (!cover.ok) return { ok: false, why: (shot.why ? shot.why + '；' : '') + cover.why };
  return { ok: true };
}

function main() {
  const force = process.argv.indexOf('--force') >= 0;
  const ex = Q.loadExtras({});
  if (!ex.file) { console.log('未找到 tools/qwc-extras.json，跳过（模板见 tools/qwc-extras.example）'); return; }
  if (ex.error) { console.log('tools/qwc-extras.json 解析失败：' + ex.error); process.exitCode = 1; return; }
  const root = sourceRoot() || path.dirname(ex.file);
  const media = Q.EXTRAS_MEDIA;
  fs.mkdirSync(media, { recursive: true });

  const rows = [];
  ex.practices.forEach(function (raw, i) {
    const pick = firstOf(raw);
    if (!pick) return;
    const name = String(raw.customer || '') + (raw.title ? '：' + String(raw.title).slice(0, 24) : '');
    const src = path.resolve(root, homePath(String(pick.decl.path || '')));
    const out = path.join(media, Q.extrasKey(raw, i) + '.png');
    if (!fs.existsSync(src)) { rows.push(['✗', name, '源文件不存在：' + pick.decl.path]); return; }
    if (!force && fs.existsSync(out) && fs.statSync(out).mtimeMs >= fs.statSync(src).mtimeMs) {
      rows.push(['·', name, '已有展示图']);
      return;
    }
    const r = render(src, pick.kind, pick.decl, out);
    rows.push([r.ok ? '✓' : '✗', name, r.ok ? path.basename(out) : r.why || '未渲染']);
  });

  rows.forEach(function (r) { console.log(r[0] + ' ' + r[1] + ' — ' + r[2]); });
  const ok = rows.filter(function (r) { return r[0] === '✓'; }).length;
  console.log('展示图：新生成 ' + ok + ' 张，共 ' + rows.length + ' 条；重新生成快照：node tools/fetch/qwc_fetch.js');
}

if (require.main === module) main();

module.exports = { render, firstOf };
