'use strict';
/*
 * 下载「我的学习」随包电子书到 assets/books/（不入库）。
 * 三本均为免费/开放许可版本：Agentic Design Patterns（作者免费教育版）、
 * Digital Twins in Industry（MDPI，文章 CC BY / 汇编 CC BY-NC-ND）、
 * The Startup CTO's Handbook（作者 GitHub 公开 PDF）。
 * 幂等：已有文件校验 %PDF- 魔数与最小体积后跳过；--force 强制重下。
 */
const fs = require('fs');
const path = require('path');
const https = require('https');

const ROOT = path.resolve(__dirname, '../..');
const OUT = path.join(ROOT, 'assets', 'books');
const GH_RAW = { Accept: 'application/vnd.github.raw', 'User-Agent': 'open-workbench-learn-books' };

const BOOKS = [
  {
    file: 'agentic-design-patterns.pdf',
    name: 'Agentic Design Patterns · Antonio Gulli',
    url: 'https://api.github.com/repos/evoiz/Agentic-Design-Patterns/contents/book/Agentic_Design_Patterns_Complete.pdf',
    headers: GH_RAW,
    minBytes: 10 * 1024 * 1024
  },
  {
    file: 'digital-twins-in-industry.pdf',
    name: 'Digital Twins in Industry · MDPI',
    url: 'https://mdpi-res.com/bookfiles/book/4224/Digital_Twins_in_Industry.pdf',
    headers: { 'User-Agent': 'open-workbench-learn-books' },
    minBytes: 15 * 1024 * 1024
  },
  {
    file: 'startup-cto-handbook.pdf',
    name: "The Startup CTO's Handbook · Zach Goldberg",
    url: 'https://api.github.com/repos/ZachGoldberg/Startup-CTO-Handbook/contents/published_files/Oct16thFinal.pdf',
    headers: GH_RAW,
    minBytes: 1 * 1024 * 1024
  }
];

function get(url, headers, depth) {
  return new Promise(function (resolve, reject) {
    const req = https.get(url, { headers: headers }, function (res) {
      if ([301, 302, 307, 308].indexOf(res.statusCode) >= 0) {
        res.resume();
        const loc = res.headers.location;
        if (!loc || depth >= 5) { reject(new Error('重定向过多')); return; }
        resolve(get(new URL(loc, url).href, headers, depth + 1));
        return;
      }
      if (res.statusCode !== 200) { res.resume(); reject(new Error('HTTP ' + res.statusCode)); return; }
      resolve(res);
    });
    req.setTimeout(180000, function () { req.destroy(new Error('下载超时')); });
    req.on('error', reject);
  });
}

function validPdf(file, minBytes) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size < minBytes) return false;
    const fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(5);
    fs.readSync(fd, head, 0, 5, 0);
    fs.closeSync(fd);
    return head.toString('latin1') === '%PDF-';
  } catch (e) {
    return false;
  }
}

async function download(book, force) {
  const dest = path.join(OUT, book.file);
  if (!force && validPdf(dest, book.minBytes)) {
    console.log('[skip] ' + book.file + '（已存在）');
    return;
  }
  fs.mkdirSync(OUT, { recursive: true });
  const part = dest + '.part';
  console.log('[get ] ' + book.name);
  const res = await get(book.url, book.headers, 0);
  await new Promise(function (resolve, reject) {
    const ws = fs.createWriteStream(part);
    res.pipe(ws);
    ws.on('finish', resolve);
    ws.on('error', reject);
    res.on('error', reject);
  });
  if (!validPdf(part, book.minBytes)) {
    fs.rmSync(part, { force: true });
    throw new Error('下载内容不是有效的 PDF 或体积不足');
  }
  fs.renameSync(part, dest);
  console.log('[ok  ] ' + book.file + ' · ' + (fs.statSync(dest).size / 1024 / 1024).toFixed(1) + ' MB');
}

(async function main() {
  const force = process.argv.indexOf('--force') >= 0;
  let failed = 0;
  for (const book of BOOKS) {
    try {
      await download(book, force);
    } catch (e) {
      failed++;
      console.error('[fail] ' + book.file + '：' + (e && e.message ? e.message : e));
    }
  }
  if (failed) {
    console.error('\n有 ' + failed + ' 本未完成；网络恢复后重跑 npm run learn:books 即可，已完成的会跳过。');
    process.exitCode = 1;
  } else {
    console.log('\n电子书已就位：assets/books/（仅本机，不入仓库）');
  }
})();
