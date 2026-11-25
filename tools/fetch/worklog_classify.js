#!/usr/bin/env node
/* 将 Qoder 历史工作清单归入 SA 全生命周期。零依赖，输出本机快照。 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const model = require('../../assets/models/workflow-model.js');

const ROOT = path.join(__dirname, '..', '..');
const DEFAULT_SOURCE = path.join(__dirname, '..', 'inbox', 'worklog.md');
const OUT_JSON = path.join(ROOT, 'data', 'worklog.json');
const OUT_JS = path.join(ROOT, 'data', 'worklog.js');
const CATEGORY_DEFAULT = {
  '客户项目': 'opportunity', '分享材料': 'reuse', '平台建设': 'reuse', '测算评估': 'validate',
  '调研选型': 'insight', '自动化任务': 'operate', '知识技能': 'reuse', '个人事务': 'operate', '其他': 'discovery'
};
const CATEGORY_BIAS = {
  '客户项目': { account: 2, discovery: 1, solution: 2, validate: 1, opportunity: 2, delivery: 1, operate: 1 },
  '分享材料': { opportunity: 2, reuse: 4 }, '平台建设': { delivery: 2, reuse: 4 },
  '测算评估': { validate: 8 }, '调研选型': { insight: 7, discovery: 1 },
  '自动化任务': { operate: 4, reuse: 3 }, '知识技能': { reuse: 7 },
  '个人事务': { operate: 3, reuse: 2 }, '其他': { discovery: 2, solution: 1 }
};
const CLUSTERS = [
  ['材料制作与优化', ['ppt', '材料', '汇报', '大纲', '页面', 'html', '导出', '文案', '文章']],
  ['调研与选型', ['调研', '选型', '对比', '分析', '评估', '搜索', '查询']],
  ['测算与报价', ['测算', '报价', '成本', 'tpm', 'token', 'gpu', '带宽', '规格']],
  ['部署与排障', ['部署', '排查', '修复', '上线', '发布', '环境', '流水线', '容器']],
  ['数据采集与报表', ['取数', '提取', '清单', '报表', '看板', '数据', 'excel']],
  ['智能体与自动化', ['数字员工', '自动化', 'qoderwake', 'mcp', 'agent', '定时任务']],
  ['知识与技能', ['知识库', 'skill', '技能', '沉淀', '培训', '教程', '模板']],
  ['客户经营与跟进', ['客户', 'crm', '跟进', '商机', '运营', '消费', 'gaap']]
];

function sourceArg(argv) {
  const i = argv.indexOf('--source');
  return process.env.OW_WORKLOG_SOURCE || (i >= 0 && argv[i + 1]) || DEFAULT_SOURCE;
}
function atomicWrite(fp, content) {
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const tmp = fp + '.tmp'; fs.writeFileSync(tmp, content, 'utf8'); fs.renameSync(tmp, fp);
}
function parse(md) {
  const body = md.split(/^## 附录 A：/m)[0];
  let category = '其他', topic = '', customer = '', lastWasItem = false;
  const items = [];
  for (const line of body.split(/\r?\n/)) {
    if (!line.trim()) { if (lastWasItem && category !== '客户项目') topic = ''; lastWasItem = false; continue; }
    const h2 = line.match(/^## ([^（(]+)(?:[（(]\d+[）)])?\s*$/);
    if (h2) { category = h2[1].trim(); topic = ''; customer = ''; lastWasItem = false; continue; }
    const h3 = line.match(/^###\s+(.+?)(?:[（(]\d+[）)])?\s*$/);
    if (h3) { topic = h3[1].trim(); customer = category === '客户项目' ? topic : ''; lastWasItem = false; continue; }
    const bold = line.match(/^\*\*(.+?)\*\*(?:[（(]\d+[）)])?/);
    if (bold) { topic = bold[1].trim(); lastWasItem = false; continue; }
    const m = line.match(/^-\s+(20\d{2}-\d{2}-\d{2})\s+(.+)$/);
    if (!m) continue;
    items.push({ date: m[1], title: m[2].trim(), category, topic, customer });
    lastWasItem = true;
  }
  return items;
}
function normalize(s) { return String(s || '').toLowerCase().replace(/\s+/g, ''); }
function classify(item) {
  const knownStages = new Set(model.stages.map(s => s.id));
  if (item.stageOverride && knownStages.has(item.stageOverride)) {
    return { ...item, stageId: item.stageOverride, confidence: item.confidence || 'medium' };
  }
  // 分类名只用于先验分，不参与关键词命中；否则“客户项目”会让每条记录都误命中“客户”。
  const text = normalize([item.title, item.topic].join(' '));
  const scores = {};
  model.stages.forEach(s => {
    scores[s.id] = ((CATEGORY_BIAS[item.category] || {})[s.id] || 0);
    s.keywords.forEach(k => { if (text.includes(normalize(k))) scores[s.id] += normalize(k).length >= 4 ? 4 : 3; });
  });
  // 强语义覆盖，避免“制作客户材料”一律落到客户建档。
  const force = [
    ['delivery', /部署|上线|发布|排查|故障|修复|验收|流水线|容器化|迁移/],
    ['validate', /测算|压测|测试报告|报价|费用|成本|tpm|token|gpu|带宽|规格|台数|poc/],
    ['opportunity', /投标|标书|高层交流|谈参|招标|采购|商务项目|汇报方案/],
    ['discovery', /需求分析|需求拆解|问题清单|卡点|用户故事|prd|brd/],
    ['insight', /拓新|融资日报|一级市场|竞品|趋势调研|目标客户/]
  ];
  force.forEach(([id, re]) => { if (re.test(text)) scores[id] += 10; });
  const ranked = model.stages.map(s => ({ id: s.id, score: scores[s.id] })).sort((a, b) => b.score - a.score);
  const fallback = CATEGORY_DEFAULT[item.category] || 'reuse';
  // 仅有分类先验（1~2 分）时使用该分类的默认环节，避免并列分受数组顺序影响。
  const stageId = ranked[0].score >= 3 ? ranked[0].id : fallback;
  const confidence = ranked[0].score >= 10 ? 'high' : ranked[0].score >= 5 ? 'medium' : 'low';
  return { ...item, stageId, confidence };
}
function cluster(title) {
  const text = normalize(title); let best = ['其他模式', 0];
  CLUSTERS.forEach(([name, words]) => {
    const score = words.reduce((n, word) => n + (text.includes(word) ? 1 : 0), 0);
    if (score > best[1]) best = [name, score];
  });
  return best[0];
}
function countBy(list, key) {
  return list.reduce((out, x) => { const k = typeof key === 'function' ? key(x) : x[key]; out[k || '未标记'] = (out[k || '未标记'] || 0) + 1; return out; }, {});
}
function topEntries(obj, max) { return Object.entries(obj).sort((a, b) => b[1] - a[1]).slice(0, max).map(([name, count]) => ({ name, count })); }
function build(items, source) {
  const rows = items.map(classify);
  const stages = {};
  model.stages.forEach(stage => {
    const list = rows.filter(x => x.stageId === stage.id);
    stages[stage.id] = {
      count: list.length,
      highConfidence: list.filter(x => x.confidence === 'high').length,
      categories: topEntries(countBy(list, 'category'), 6),
      customers: topEntries(countBy(list.filter(x => x.customer), 'customer'), 8),
      examples: list.slice().sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8)
    };
  });
  const repeat = topEntries(countBy(rows, x => x.repeatPattern || cluster(x.title)), 8).map(x => ({ ...x, ratio: rows.length ? x.count / rows.length : 0 }));
  const customers = topEntries(countBy(rows.filter(x => x.customer), 'customer'), 30).map(c => {
    const customerRows = rows.filter(x => x.customer === c.name);
    return { ...c, stages: countBy(customerRows, 'stageId'), lastAt: customerRows.map(x => x.date).sort().pop() || '' };
  });
  return {
    _fetchedAt: new Date().toISOString(), source: path.basename(source), modelVersion: model.version,
    total: rows.length, range: rows.length ? [rows.map(x => x.date).sort()[0], rows.map(x => x.date).sort().pop()] : [],
    categories: topEntries(countBy(rows, 'category'), 20), stages, repeat, customers, rows
  };
}
function main() {
  const source = path.resolve(sourceArg(process.argv));
  if (!fs.existsSync(source)) { console.error('历史工作清单不存在：' + source + '\n请传 --source <Qoder历史工作清单.md>'); process.exit(1); }
  const data = build(parse(fs.readFileSync(source, 'utf8')), source);
  atomicWrite(OUT_JSON, JSON.stringify(data, null, 2) + '\n');
  atomicWrite(OUT_JS, '// Open Workbench · 历史工作全生命周期分类快照\nwindow.__WORKLOG__ = ' + JSON.stringify(data) + ';\n');
  console.log(JSON.stringify({ total: data.total, range: data.range, stages: Object.fromEntries(Object.entries(data.stages).map(([k, v]) => [k, v.count])), output: 'data/worklog.js + data/worklog.json' }));
}
if (require.main === module) main();
module.exports = { parse, classify, cluster, build };
