'use strict';
/*
 * Open Workbench · 最小 xlsx 读取器（零依赖）
 *
 * 只做一件事：把 .xlsx 里的「单元格现值」读成二维表，供 tools/fetch/qwc_fetch.js 消费。
 *   · ZIP：走中央目录（EOCD → cd entries → 本地文件头偏移），支持 stored(0) / deflate(8)；
 *   · 字符串：xl/sharedStrings.xml（含 rich text 多段 <t>）与 inlineStr 两种；
 *   · 数字 / 布尔：原样返回字符串，日期序列号由调用方决定是否换算（serialToDate）。
 * 不解析样式、公式缓存之外的内容、嵌入图片——这些对「按表格内容建案例库」没用。
 *
 * 已知边界：不支持 ZIP64（>4GB 或 >65535 条目）；xlsx 不会到那个量级。
 */
const fs = require('fs');
const zlib = require('zlib');

function readZip(buf) {
  let eocd = -1;
  const min = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 xlsx（缺 ZIP 目录）');
  const count = buf.readUInt16LE(eocd + 10);
  const cdOff = buf.readUInt32LE(eocd + 16);
  if (cdOff === 0xffffffff) throw new Error('不支持 ZIP64');
  const files = new Map();
  let p = cdOff;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    if (csize === 0xffffffff) throw new Error('不支持 ZIP64 条目：' + name);
    const lnameLen = buf.readUInt16LE(lho + 26);
    const lextraLen = buf.readUInt16LE(lho + 28);
    const start = lho + 30 + lnameLen + lextraLen;
    files.set(name, { method, data: buf.slice(start, start + csize) });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return {
    names() { return Array.from(files.keys()); },
    read(name) {
      const f = files.get(name);
      if (!f) return null;
      if (f.method === 0) return f.data;
      if (f.method === 8) return zlib.inflateRawSync(f.data);
      throw new Error('不支持的压缩方式 ' + f.method + '：' + name);
    }
  };
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function dec(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, function (m, k) {
    if (k[0] === '#') return String.fromCodePoint(k[1] === 'x' || k[1] === 'X' ? parseInt(k.slice(2), 16) : +k.slice(1));
    return ENT[k] != null ? ENT[k] : m;
  });
}
/* 一段 XML 里的所有 <t> 文本（富文本 <r><t>…</t></r> 会拼成一条） */
function texts(xml) {
  const out = [];
  const re = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
  let m;
  while ((m = re.exec(xml))) out.push(dec(m[1]));
  return out.join('');
}
function sharedStrings(xml) {
  const out = [];
  if (!xml) return out;
  const re = /<si\b[^>]*>([\s\S]*?)<\/si>|<si\b[^>]*\/>/g;
  let m;
  while ((m = re.exec(xml))) out.push(m[1] ? texts(m[1]) : '');
  return out;
}

function colIndex(ref) {
  let n = 0, seen = false;
  for (let i = 0; i < ref.length; i++) {
    const c = ref.charCodeAt(i);
    if (c >= 65 && c <= 90) { n = n * 26 + (c - 64); seen = true; }
    else if (c >= 97 && c <= 122) { n = n * 26 + (c - 96); seen = true; }
    else break;
  }
  return seen ? n - 1 : -1;
}

/* 单表：返回 [{ n, cells: [..] }]，cells 按列号补空串；空行保留（调用方按列判断） */
function parseSheet(xml, ss) {
  const rows = [];
  if (!xml) return rows;
  const rowRe = /<row\b([^>]*)>([\s\S]*?)<\/row>|<row\b([^>]*)\/>/g;
  let rm;
  while ((rm = rowRe.exec(xml))) {
    const attrs = rm[1] || rm[3] || '';
    const inner = rm[2] || '';
    const rn = (/ r="(\d+)"/.exec(attrs) || [])[1];
    const cells = [];
    let maxCol = -1;
    const cRe = /<c\b([^>]*?)\/>|<c\b([^>]*)>([\s\S]*?)<\/c>/g;
    let cm;
    while ((cm = cRe.exec(inner))) {
      const ca = cm[1] != null ? cm[1] : (cm[2] || '');
      const body = cm[3] || '';
      const rr = /r="([A-Za-z]+)\d+"/.exec(ca);
      if (!rr) continue;
      const ci = colIndex(rr[1]);
      if (ci < 0) continue;
      if (ci > maxCol) maxCol = ci;
      const t = (/ t="([^"]+)"/.exec(ca) || [])[1] || '';
      let v = '';
      if (t === 's') {
        const vm = /<v>([\s\S]*?)<\/v>/.exec(body);
        v = vm ? (ss[+vm[1]] || '') : '';
      } else if (t === 'inlineStr') {
        v = texts(body);
      } else {
        const vm = /<v>([\s\S]*?)<\/v>/.exec(body);
        v = vm ? dec(vm[1]) : '';
      }
      cells[ci] = v;
    }
    for (let i = 0; i <= maxCol; i++) if (cells[i] == null) cells[i] = '';
    rows.push({ n: rn ? +rn : rows.length + 1, cells });
  }
  return rows;
}

/* workbook.xml 的 sheet 名 ↔ sheetN.xml：优先走 _rels 映射，rel 缺失时按序号兜底 */
function sheetTargets(zip) {
  const wb = zip.read('xl/workbook.xml');
  const rels = zip.read('xl/_rels/workbook.xml.rels');
  const rid2target = {};
  if (rels) {
    const re = /<Relationship\b([^>]*)\/?>/g;
    let m;
    while ((m = re.exec(rels.toString('utf8')))) {
      const id = (/ Id="([^"]+)"/.exec(m[1]) || [])[1];
      const tg = (/ Target="([^"]+)"/.exec(m[1]) || [])[1];
      if (id && tg) rid2target[id] = tg.replace(/^\/?xl\//, '').replace(/^\//, '');
    }
  }
  const out = [];
  if (wb) {
    const re = /<sheet\b([^>]*)\/?>/g;
    let m;
    while ((m = re.exec(wb.toString('utf8')))) {
      const name = dec((/ name="([^"]*)"/.exec(m[1]) || [])[1] || '');
      const rid = (/ r:id="([^"]+)"/.exec(m[1]) || [])[1];
      const tg = rid && rid2target[rid];
      out.push({ name, path: tg ? 'xl/' + tg : null });
    }
  }
  const numbered = zip.names().filter(n => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
    .sort((a, b) => +(/sheet(\d+)/.exec(a)[1]) - +(/sheet(\d+)/.exec(b)[1]));
  out.forEach((s, i) => { if (!s.path || !zip.names().includes(s.path)) s.path = numbered[i] || null; });
  const known = out.filter(s => s.path);
  if (known.length) return known;
  return numbered.map((p, i) => ({ name: 'Sheet' + (i + 1), path: p }));
}

/* 主入口：读文件 → [{ name, rows }] */
function readXlsx(fp) {
  const zip = readZip(fs.readFileSync(fp));
  const ss = sharedStrings(zip.read('xl/sharedStrings.xml'));
  return sheetTargets(zip).map(function (s) {
    return { name: s.name, rows: parseSheet(zip.read(s.path), ss) };
  });
}
/* Excel 日期序列号（1900 体系，含 1900-02-29 的历史偏差）→ YYYY-MM-DD */
function serialToDate(v) {
  const n = +v;
  if (!isFinite(n) || n <= 0 || n > 80000) return '';
  const d = new Date(Date.UTC(1899, 11, 30) + Math.round(n) * 86400000);
  return d.toISOString().slice(0, 10);
}

module.exports = { readXlsx, parseSheet, sharedStrings, colIndex, serialToDate, dec, readZip };
