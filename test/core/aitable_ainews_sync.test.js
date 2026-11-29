'use strict';
/* AI 资讯同步器：AI 宽口径判定 / 方向标签 / 标题归一 / 时间归一 / 去重与链路过滤。
 * 表内「商机方向初判」不参与 AI 相关性判定（AIHOT 等垂类信源的 AI 新闻普遍被标「不相关」）。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isAiRelated, aiTags, titleKey, pubIso, normalizeRow, dedupe, filterRows, TAGS, REQUIRED
} = require('../../tools/sync/aitable_ainews_sync');

test('isAiRelated：AI 产业信号命中，宏观 / 行情 / 纯财报不命中', () => {
  assert.equal(isAiRelated('vLLM 发布 Mistral Large 4 Day 0 支持', ''), true);
  assert.equal(isAiRelated('智元发布并开源具身智能原生操作系统-灵渠OS 1.0', ''), true);
  assert.equal(isAiRelated('算力超级周期扩容提速，AIDC基建迎来深度重构', ''), true);
  assert.equal(isAiRelated('某公司完成数亿元融资', '团队专注具身智能世界模型'), true);
  assert.equal(isAiRelated('美国9月核心PCE同比上涨3.1%，美联储12月或加息25个基点', ''), false);
  assert.equal(isAiRelated('万科A：第三季度净利润亏损89.93亿元', ''), false);
  assert.equal(isAiRelated('热门中概股美股盘前普跌，百度跌超2%', '市场关注 AI 业务进展'), false);
  assert.equal(isAiRelated('存储芯片价格上涨', ''), false);
  assert.equal(isAiRelated('', ''), false);
});

test('aiTags：按方向标签归类，最多两个', () => {
  assert.deepEqual(aiTags('OpenAI 发布新一代大模型', ''), ['大模型 / Agent', '海外动态']);
  assert.deepEqual(aiTags('某具身智能公司完成 B 轮融资', ''), ['具身智能 / 机器人', '融资 / 并购']);
  assert.deepEqual(aiTags('国产 GPU 芯片出货量创新高', ''), ['算力 / 芯片']);
  assert.deepEqual(aiTags('算力新规发布，智算中心建设提速', ''), ['算力 / 芯片', '产品 / 应用']);
  assert.ok(aiTags('完全没有方向词的新闻', '').length === 0);
  for (const t of TAGS) assert.ok(t.length > 0);
});

test('pubIso：发布时间文本归一到东八区 ISO，缺省回落抓取时间', () => {
  assert.equal(pubIso('2026-10-30 08:18'), '2026-10-30T08:18:00+08:00');
  assert.equal(pubIso('2026-10-30'), '2026-10-30T00:00:00+08:00');
  assert.equal(pubIso('2026-10-29T22:45:00+08:00'), '2026-10-29T22:45:00+08:00');
  assert.equal(pubIso('', '2026-10-30T01:00:00Z'), '2026-10-30T01:00:00Z');
});

test('normalizeRow：按字段名映射、链接只留 http(s)、标题去空字符', () => {
  const nameOf = { '原始标题': 't', '原始摘要': 's', '信源名称': 'src', '发布时间': 'pt', '抓取时间': 'ft', '原文链接': 'lk', '对应企业名': 'co', '区域': 'rg' };
  const row = normalizeRow({
    t: '  某 AI 公司\u200b发布大模型  ', s: '摘要', src: '机器之心', pt: '2026-10-30 08:18', ft: '2026-10-30T08:19:00+08:00',
    lk: { link: 'javascript:alert(1)', text: '原文' }, co: '某公司', rg: '北京'
  }, nameOf);
  assert.equal(row.title, '某 AI 公司发布大模型');
  assert.equal(row.link, '', '非 http(s) 链接不得入快照');
  assert.equal(row.pubAt, '2026-10-30T08:18:00+08:00');
  assert.deepEqual(row.tags, ['大模型 / Agent', '产品 / 应用']);
  for (const r of REQUIRED) assert.ok(nameOf[r], r + ' 应为必需字段');
});

test('dedupe：标题归一后合并多信源，保留摘要最完整的一条', () => {
  const a = { title: 'OpenAI 发布新模型', summary: '短', source: '量子位', pubAt: '2026-10-30T08:00:00+08:00' };
  const b = { title: 'OpenAI 发布新模型！', summary: '这条摘要更完整，包含模型参数与发布时间等细节', source: '36氪快讯', pubAt: '2026-10-30T08:05:00+08:00' };
  const c = { title: '另一条 AI 新闻', summary: 'x', source: '钛媒体', pubAt: '2026-10-30T07:00:00+08:00' };
  assert.equal(titleKey(a.title), titleKey(b.title));
  const out = dedupe([a, b, c]);
  assert.equal(out.length, 2);
  const merged = out.find(r => r.title.indexOf('OpenAI') === 0);
  assert.equal(merged.summary, b.summary);
  assert.deepEqual(merged.srcs.sort(), ['36氪快讯', '量子位']);
});

test('filterRows：先 AI 过滤、再去重、按发布时间倒序', () => {
  const rows = [
    { title: '美国抵押贷款利率连续第二周下降', summary: '', source: '36氪快讯', pubAt: '2026-10-30T09:00:00+08:00' },
    { title: '国产大模型开源新版本', summary: '', source: '机器之心', pubAt: '2026-10-30T08:00:00+08:00', tags: [] },
    { title: '国产大模型开源新版本', summary: '更完整摘要', source: '量子位', pubAt: '2026-10-30T08:00:00+08:00', tags: [] },
    { title: '某具身智能企业获天使轮融资', summary: '', source: 'IT桔子', pubAt: '2026-10-30T10:00:00+08:00', tags: [] }
  ];
  const out = filterRows(rows);
  assert.equal(out.length, 2);
  assert.deepEqual(out.map(r => r.title), ['某具身智能企业获天使轮融资', '国产大模型开源新版本']);
  assert.deepEqual(out[1].srcs.sort(), ['机器之心', '量子位']);
});
