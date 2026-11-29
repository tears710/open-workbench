'use strict';

/* 千问办公采集的表格映射契约：
 * - 素材列一格里塞多个文件名时按中英文分隔符拆，人工截断的「...」尾项丢弃（目录补齐）；
 * - 列序漂移时按表头文字纠偏，对不上才退回固定列位；
 * - 客户索引把两张表的客户并集，场景侧带 hasPractice 供页面互链。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Q = require('../../tools/fetch/qwc_fetch.js');

test('parseList：中英文分隔符都能拆，截断尾项丢弃', () => {
  assert.deepEqual(Q.parseList('a.png,b.png；c.png'), ['a.png', 'b.png', 'c.png']);
  assert.deepEqual(Q.parseList('a.png,b.png...'), ['a.png'], '带省略号的尾项视为未写完，整项丢弃');
  assert.deepEqual(Q.parseList('a.png，b.png\n'), ['a.png', 'b.png']);
  assert.deepEqual(Q.parseList(''), []);
  assert.deepEqual(Q.parseList(null), []);
});

test('normDate：Excel 序列号与多种写法都归一到 YYYY-MM-DD', () => {
  assert.equal(Q.normDate('45300'), '2024-01-09');
  assert.equal(Q.normDate('2026/6/10'), '2026-06-10');
  assert.equal(Q.normDate('2026.6.1'), '2026-06-01');
  assert.equal(Q.normDate('2026-09-18'), '2026-09-18');
  assert.equal(Q.normDate(''), '');
});

test('pickCols：列序未变时用固定列位，变了按表头文字纠偏', () => {
  const rows = [{ cells: ['客户名称', '最佳实践文档链接', '所属行业', '销售三分钟逐字稿'] }];
  const cols = Q.pickCols(rows[0].cells, Q.PRACTICE_COLS, {
    customer: '客户名称', title: '最佳实践文档链接', industry: '所属行业', transcript: '销售三分钟逐字稿', owner: '对应BP同学'
  });
  assert.equal(cols.customer, 0);
  assert.equal(cols.industry, 2);
  assert.equal(cols.transcript, 3);
  assert.equal(cols.owner, Q.PRACTICE_COLS.owner, '表里没有的列退回固定列位');
});

test('mapPractice：素材列拆成名单，非 URL 的公众号列不进 article', () => {
  const cols = {};
  Object.keys(Q.PRACTICE_COLS).forEach(k => { cols[k] = Q.PRACTICE_COLS[k]; });
  const cells = [];
  cells[0] = '山东光擎';
  cells[1] = '标题：从降本到增收';
  cells[2] = '是';
  cells[3] = '量化投资,经营汇报';
  cells[8] = 'a.md';
  cells[18] = 'x.png,y.png...';
  cells[26] = '不是链接';
  cells[33] = '金融';
  cells[38] = '2026-06-10';
  const p = Q.mapPractice({ cells }, cols);
  assert.equal(p.customer, '山东光擎');
  assert.deepEqual(p.scenes, ['量化投资', '经营汇报']);
  assert.deepEqual(p.decl.transcript, ['a.md']);
  assert.deepEqual(p.decl.slide1, ['x.png']);
  assert.equal(p.article, '');
  assert.equal(p.date, '2026-06-10');
});

test('mapScene：prompt 全量保留，同款链接只认 http(s)', () => {
  const cells = [];
  cells[0] = '苏州光线能源';
  cells[1] = '企业文化结构化提炼';
  cells[2] = '组织管理';
  cells[3] = '制造';
  cells[4] = '管理者/一号位';
  cells[9] = '1.gif';
  cells[13] = '请设计一个工作台'.repeat(800);
  cells[16] = 'https://qwenwork.cn/app/?q=abc';
  const s = Q.mapScene({ cells }, Q.SCENE_COLS);
  assert.deepEqual(s.tags, ['组织管理']);
  assert.deepEqual(s.roles, ['管理者/一号位']);
  assert.equal(s.prompt.length, 6000, 'prompt 截断上限 6000 字');
  assert.equal(s.tryUrl, 'https://qwenwork.cn/app/?q=abc');
  assert.deepEqual(s.decl.gif, ['1.gif']);
});

test('buildCustomers：两表并集，场景标记是否有对应实践', () => {
  const practices = [{ customer: '酷太', industry: '互联网&电商' }];
  const scenes = [{ customer: '酷太', industry: '' }, { customer: '金陵饭店', industry: '酒旅' }];
  const list = Q.buildCustomers(practices, scenes);
  const byName = Object.fromEntries(list.map(c => [c.name, c]));
  assert.equal(byName['酷太'].practices, 1);
  assert.equal(byName['酷太'].scenes, 1);
  assert.equal(byName['酷太'].industry, '互联网&电商');
  assert.equal(byName['金陵饭店'].practices, 0);
  assert.equal(scenes[0].hasPractice, true);
  assert.equal(scenes[1].hasPractice, false);
});

/* 本机补充：登记 Excel 之外的案例，素材按路径直取，PDF 带页码，缺素材的条目要报出来 */
function stubResolver(missing) {
  const resolve = () => null;
  resolve.entryOf = f => {
    if (!fs.existsSync(f.abs)) { missing.push(f.name + '（不可读）'); return null; }
    return { token: 'tok-' + f.name, name: f.name, ext: f.ext.slice(1), size: 1 };
  };
  return resolve;
}

test('buildExtras：路径取素材、页码保留、id 与 origin 按补充口径', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qwc-x-'));
  fs.writeFileSync(path.join(dir, '合集.pdf'), 'x');
  const missing = [];
  const list = Q.buildExtras([{
    customer: '示例客户',
    title: '示例客户：一句话收益',
    industry: '制造',
    date: '2026/9/28',
    scenes: ['经营分析', ' 质量管理 '],
    assets: { pdf: [{ path: '合集.pdf', page: '8', title: '合集 P8' }] }
  }], stubResolver(missing), dir, missing);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, 'x1');
  assert.equal(list[0].origin, 'local');
  assert.equal(list[0].date, '2026-09-28');
  assert.deepEqual(list[0].scenes, ['经营分析', '质量管理']);
  assert.equal(list[0].assets.pdf[0].page, 8);
  assert.equal(list[0].assets.pdf[0].title, '合集 P8');
  assert.equal(missing.length, 0);
});

test('buildExtras：素材缺失或客户/标题不全的条目丢弃并计入 missing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qwc-x-'));
  const missing = [];
  const list = Q.buildExtras([
    { customer: '甲', title: '甲：案例', assets: { pdf: [{ path: '不存在.pdf' }] } },
    { customer: '', title: '无客户', assets: { pdf: [{ path: '不存在.pdf' }] } },
    { customer: '乙', title: '', assets: { pdf: [{ path: '不存在.pdf' }] } }
  ], stubResolver(missing), dir, missing);
  assert.equal(list.length, 0);
  assert.equal(missing.length, 2, '缺素材的条目：一条文件不可读，一条整条补充无素材');
  assert.match(missing[0], /不可读/);
  assert.match(missing[1], /本机补充条目无可读素材/);
});

test('loadExtras：读得懂文件，坏 JSON 只报错不抛', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qwc-x-'));
  const good = path.join(dir, 'ok.json');
  fs.writeFileSync(good, JSON.stringify({ practices: [{ customer: '甲', title: '甲：案例' }], scenes: [] }));
  const ok = Q.loadExtras({ extras: good });
  assert.equal(ok.error, '');
  assert.equal(ok.practices.length, 1);
  const bad = path.join(dir, 'bad.json');
  fs.writeFileSync(bad, '{oops');
  const err = Q.loadExtras({ extras: bad });
  assert.equal(err.practices.length, 0);
  assert.ok(err.error);
  assert.equal(Q.loadExtras({ extras: path.join(dir, 'none.json') }).file, '');
});

