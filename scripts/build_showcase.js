#!/usr/bin/env node
/* 展示页单文件自维护构建：shots/*.png → showcase.html 内嵌截图区间
 * 截图以 WebP q80 base64 data URI 直接写入 showcase.html（cwebp 不可用或 --png 时兜底 PNG）。
 * showcase.html 既是产物也是源：脚本只原地重建 SHOTS-BEGIN/END 区间，页面文案与结构照常手改、构建不覆盖。
 * 用法：npm run showcase [-- --png]（--png 跳过转码直嵌 PNG，保真但体积大） */
'use strict';
const { readFileSync, writeFileSync, existsSync, statSync, renameSync, unlinkSync } = require('fs');
const { execFileSync } = require('child_process');
const { tmpdir } = require('os');
const { join } = require('path');

const ROOT = join(__dirname, '..');
const PAGE = join(ROOT, 'showcase.html');
const SHOTS = join(ROOT, 'shots');
const FORCE_PNG = process.argv.includes('--png');
const WEBP_Q = 80;

function fail(msg) { console.error('build_showcase: ' + msg); process.exit(1); }

function hasBin(bin) {
  try { execFileSync('which', [bin], { stdio: 'pipe' }); return true; } catch (e) { return false; }
}
const USE_WEBP = !FORCE_PNG && hasBin('cwebp');

function encode(file) {
  if (!USE_WEBP) return { mime: 'image/png', b64: readFileSync(file).toString('base64') };
  const tmp = join(tmpdir(), 'sa-showcase-' + process.pid + '-' + Math.random().toString(36).slice(2) + '.webp');
  try {
    execFileSync('cwebp', ['-q', String(WEBP_Q), '-quiet', file, '-o', tmp], { stdio: 'pipe' });
    return { mime: 'image/webp', b64: readFileSync(tmp).toString('base64') };
  } finally { try { unlinkSync(tmp); } catch (e) { /* 临时文件已不存在 */ } }
}

if (!existsSync(PAGE)) fail('缺少 showcase.html（单文件既是产物也是源，脚本无法凭空生成页面骨架；请从本机既有版本恢复后再构建）');
const page = readFileSync(PAGE, 'utf8');

const blockRe = /\/\* SHOTS-BEGIN[\s\S]*?SHOTS-END \*\//;
const blockMatch = page.match(blockRe);
if (!blockMatch) fail('showcase.html 缺少 SHOTS-BEGIN/END 标记区间');
/* 区间内条目形如 "key": "data:image/...（产物态）或 "key": "shots/key.png"（初始态），均可提取 key */
const keyRe = /"([A-Za-z0-9-]+)":\s*"(?:data:image|shots\/)/g;
const keys = [];
let m;
while ((m = keyRe.exec(blockMatch[0]))) if (!keys.includes(m[1])) keys.push(m[1]);
if (!keys.length) fail('SHOTS 区间未发现截图条目');

const lines = keys.map(function (k) {
  const src = join(SHOTS, k + '.png');
  if (!existsSync(src)) fail('缺少截图 shots/' + k + '.png（先补齐截图再构建）');
  const e = encode(src);
  const uri = 'data:' + e.mime + ';base64,' + e.b64;
  console.log('  ' + k.padEnd(20) + (e.mime === 'image/webp' ? 'webp q' + WEBP_Q : 'png      ')
    + String(Math.round(uri.length / 1024)).padStart(6) + ' KB');
  return '    "' + k + '": "' + uri + '"';
});

const block = '/* SHOTS-BEGIN（scripts/build_showcase.js 生成的 base64 data URI 区间，勿手工编辑；npm run showcase 原地重建） */\n'
  + '  var SHOTS = {\n' + lines.join(',\n') + '\n  };\n'
  + '  /* SHOTS-END */';
const out = page.replace(blockRe, () => block);

const tmpOut = PAGE + '.tmp-' + process.pid;
writeFileSync(tmpOut, out);
renameSync(tmpOut, PAGE);

console.log('showcase.html 已原地重建：' + (statSync(PAGE).size / 1048576).toFixed(2) + ' MB'
  + '（' + keys.length + ' 张截图' + (USE_WEBP ? '，WebP q' + WEBP_Q : '，PNG 直嵌') + '，页面其余内容保持不变）');
