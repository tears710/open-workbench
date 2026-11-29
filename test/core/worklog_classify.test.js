'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const subject = require('../../tools/fetch/worklog_classify.js');

test('parses dated work items and preserves customer context', () => {
  const rows = subject.parse('# X\n## 客户项目（2）\n### 示例客户丁（2）\n- 2026-06-01 需求分析\n- 2026-06-02 POC容量测算\n## 附录 A：忽略\n- 2026-06-03 不应进入');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].customer, '示例客户丁');
  assert.equal(rows[1].category, '客户项目');
});

test('classifies strong lifecycle semantics', () => {
  assert.equal(subject.classify({ title: '客户需求拆解与验收标准', topic: '', category: '客户项目' }).stageId, 'discovery');
  assert.equal(subject.classify({ title: '测算 2000W TPM 所需网络带宽', topic: '', category: '测算评估' }).stageId, 'validate');
  assert.equal(subject.classify({ title: '部署服务并排查流水线故障', topic: '', category: '平台建设' }).stageId, 'delivery');
});

test('build returns stage totals equal to parsed total', () => {
  const data = subject.build([
    { date: '2026-01-01', title: 'AI 企业拓新', category: '自动化任务', topic: '', customer: '' },
    { date: '2026-01-02', title: '制作报价单', category: '客户项目', topic: '客户甲', customer: '客户甲' }
  ], 'sample.md');
  const total = Object.values(data.stages).reduce((n, x) => n + x.count, 0);
  assert.equal(data.total, 2);
  assert.equal(total, 2);
  assert.equal(data.customers[0].name, '客户甲');
});
