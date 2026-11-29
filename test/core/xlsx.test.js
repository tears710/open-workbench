'use strict';
/* T: 零依赖 xlsx 读取器——自造最小 zip（stored）覆盖共享字符串 / 富文本 / 内联串 / 实体 / 日期序列号 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const X = require('../../scripts/lib/xlsx.js');

/* ---- 最小 zip 写入（stored，本地头 + 中央目录 + EOCD） ---- */
let CRC_TABLE = null;
function crc32(buf) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Int32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[i] = c;
    }
  }
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function makeZip(entries) {
  const locals = [], centrals = [];
  let off = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const data = Buffer.from(e.data, 'utf8');
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0, 6); lh.writeUInt16LE(0, 8);
    lh.writeUInt32LE(0, 10); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
    locals.push(lh, name, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0, 8);
    ch.writeUInt16LE(0, 10); ch.writeUInt32LE(0, 12); ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(off, 42);
    centrals.push(ch, name);
    off += 30 + name.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(off, 16);
  return Buffer.concat([Buffer.concat(locals), cd, eocd]);
}

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const REL_NS = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

function fixture(rowsXml, sharedXml) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-xlsx-'));
  const fp = path.join(dir, 't.xlsx');
  fs.writeFileSync(fp, makeZip([
    { name: 'xl/workbook.xml', data: '<workbook ' + NS + ' ' + REL_NS + '><sheets>'
      + '<sheet name="最佳实践" sheetId="1" r:id="rId1"/><sheet name="场景" sheetId="2" r:id="rId2"/></sheets></workbook>' },
    { name: 'xl/_rels/workbook.xml.rels', data: '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId2" Target="worksheets/data2.xml" Type="x"/>'
      + '<Relationship Id="rId1" Target="worksheets/data1.xml" Type="x"/></Relationships>' },
    { name: 'xl/sharedStrings.xml', data: sharedXml || ('<sst ' + NS + '><si><t>客户名称</t></si><si><r><t>山东</t></r><r><t>光擎</t></r></si>'
      + '<si><t>a &amp; b &lt;c&gt;</t></si><si/></sst>') },
    { name: 'xl/worksheets/data1.xml', data: '<worksheet ' + NS + '><sheetData>' + rowsXml + '</sheetData></worksheet>' },
    { name: 'xl/worksheets/data2.xml', data: '<worksheet ' + NS + '><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>' }
  ]));
  return fp;
}

test('xlsx：sheet 名按 workbook 顺序，目标走 rels 映射', () => {
  const fp = fixture('<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>标题</t></is></c></row>');
  const sheets = X.readXlsx(fp);
  assert.deepEqual(sheets.map(s => s.name), ['最佳实践', '场景']);
  assert.equal(sheets[0].rows[0].cells[0], '客户名称');
  assert.equal(sheets[0].rows[0].cells[1], '标题');
  assert.equal(sheets[1].rows[0].cells[0], '客户名称');
  fs.rmSync(path.dirname(fp), { recursive: true, force: true });
});

test('xlsx：富文本拼段、实体解码、空 si、数字与稀疏列补空', () => {
  const fp = fixture('<row r="1"><c r="A1" t="s"><v>1</v></c><c r="B1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c></row>'
    + '<row r="2"><c r="A2"><v>45300</v></c><c r="C2" t="inlineStr"><is><t>内联</t></is></c></row>');
  const s = X.readXlsx(fp)[0];
  assert.equal(s.rows[0].cells[0], '山东光擎');
  assert.equal(s.rows[0].cells[1], 'a & b <c>');
  assert.equal(s.rows[0].cells[2], '');
  assert.equal(s.rows[0].cells[3], '');
  assert.equal(s.rows[1].cells[0], '45300');
  assert.equal(s.rows[1].cells[1], '');
  assert.equal(s.rows[1].cells[2], '内联');
  fs.rmSync(path.dirname(fp), { recursive: true, force: true });
});

test('xlsx：日期序列号换算与列号解析', () => {
  assert.equal(X.serialToDate('45300'), '2024-01-09');
  assert.equal(X.serialToDate(''), '');
  assert.equal(X.serialToDate('abc'), '');
  assert.equal(X.colIndex('A'), 0);
  assert.equal(X.colIndex('Z'), 25);
  assert.equal(X.colIndex('AA'), 26);
  assert.equal(X.colIndex('AM'), 38);
});

test('xlsx：非 zip 输入给出可读错误', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-xlsx-'));
  const fp = path.join(dir, 'bad.xlsx');
  fs.writeFileSync(fp, 'not a zip');
  assert.throws(() => X.readXlsx(fp), /不是有效的 xlsx/);
  fs.rmSync(dir, { recursive: true, force: true });
});
