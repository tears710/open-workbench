'use strict';
/* 方案工坊：需求卡归一 / 运行记录 / Multica 参数 / Archify 候选（不触网、不调模型）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const card = require(path.join(ROOT, 'scripts', 'lib', 'presales', 'card'));
const store = require(path.join(ROOT, 'scripts', 'lib', 'presales', 'store'));
const multica = require(path.join(ROOT, 'scripts', 'lib', 'presales', 'multica'));
const archify = require(path.join(ROOT, 'scripts', 'lib', 'presales', 'archify'));
const classify = require(path.join(ROOT, 'scripts', 'lib', 'presales', 'classify'));

const MINUTE = {
  id: 'mid_abc123', title: '客户A 需求沟通', startTime: '2026-11-10T10:00:00.000Z',
  creator: '张三', participants: ['张三', '李四', '客户业务负责人'],
  summary: [
    '**议题数** 3',
    '**听记时长** 45 分钟',
    '🕒 00:00 开场',
    '张三：客户希望把设备手册和故障工单统一检索，减少一线停机时间。',
    '李四：现有知识分散在多个系统，检索不到完整答案。',
    '客户业务负责人：需要与现有工单系统对接，验收标准是首轮命中率。',
    '1. 建设统一知识库与检索增强问答',
    '2. 与工单系统对接',
    '3. 给出四节点试点验收标准'
  ].join('\n'),
  todos: [{ text: '李四 整理接口清单', atMs: 1762000000000 }, { text: '张三 预约技术澄清会' }],
  url: 'https://alidocs.dingtalk.com/i/nodes/xxx'
};

test('需求卡：摘要里的个人姓名替换为角色，元信息行不进来', () => {
  const s = card.cleanSummary(MINUTE);
  assert.equal(s.indexOf('张三'), -1);
  assert.equal(s.indexOf('李四'), -1);
  assert.equal(s.indexOf('议题数'), -1);
  assert.equal(s.indexOf('听记时长'), -1);
  assert.match(s, /某同事/);
  assert.match(s, /设备手册/);
});

test('需求卡兜底：从摘要列表与待办生成可编辑需求，来源只取服务端快照', () => {
  const c = card.fallbackCard(MINUTE);
  assert.equal(c.source.minuteId, MINUTE.id);
  assert.equal(c.source.url, MINUTE.url);
  assert.ok(c.requirements.length >= 1);
  assert.ok(c.nextActions.length === 2);
  assert.equal(c.meta.fallback, true);
  const text = JSON.stringify(c);
  assert.equal(text.indexOf('张三'), -1);
  assert.equal(text.indexOf('李四'), -1);
});

test('需求卡归一：字段限长、优先级枚举、非数组丢弃、正文无摘要原文', () => {
  const c = card.sanitizeCard({
    customer: '客户A', industry: '制造',
    goals: ['目标一', '', 3],
    requirements: [
      { need: '统一检索', priority: '高', evidence: '摘要' },
      { need: 'x'.repeat(400), priority: '??', evidence: '' },
      '字符串需求',
      { bad: true }
    ],
    proposal: { direction: 'RAG', modules: [{ name: '知识库', role: '入库' }, { name: '' }] },
    risks: Array.from({ length: 20 }, (_, i) => '风险' + i)
  }, MINUTE, { engine: 'qodercli', model: 'm1' });
  assert.equal(c.customer, '客户A');
  assert.equal(c.goals.length, 2);
  assert.equal(c.requirements.length, 3);
  assert.equal(c.requirements[0].priority, 'high');
  assert.equal(c.requirements[1].priority, 'medium');
  assert.equal(c.requirements[1].need.length, 160);
  assert.equal(c.proposal.modules.length, 1);
  assert.equal(c.risks.length, 6);
  assert.equal(c.meta.engine, 'qodercli');
  assert.equal(c.source.minuteTitle, MINUTE.title);
  assert.equal(JSON.stringify(c).indexOf(MINUTE.summary), -1);
});

test('需求卡可用性与派发标题/正文：不含姓名与摘要原文', () => {
  assert.equal(card.isUsable({ goals: [], requirements: [], background: '' }), false);
  assert.equal(card.isUsable({ goals: ['x'], requirements: [] }), true);
  const c = card.fallbackCard(MINUTE);
  const title = card.buildIssueTitle(c);
  assert.match(title, /^\[售前方案\]/);
  assert.ok(title.length <= 90);
  const desc = card.renderIssueDescription(c);
  assert.match(desc, /需求卡（本人已确认）/);
  assert.match(desc, /交给方案小队/);
  assert.equal(desc.indexOf('张三'), -1);
  assert.equal(desc.indexOf('李四'), -1);
  assert.equal(desc.indexOf('甲方：'), -1);
});

test('运行记录：建/存/读/排序 + 快照物化 + 产物目录白名单', () => {
  const prev = process.env.OW_HOME;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-presales-'));
  process.env.OW_HOME = home;
  try {
    const run = store.create({ minute: { id: MINUTE.id, title: MINUTE.title, startTime: MINUTE.startTime, url: MINUTE.url } });
    assert.match(run.id, /^ps_/);
    assert.equal(store.get(run.id).minute.title, MINUTE.title);
    run.status = 'confirmed';
    store.event(run, 'confirmed', '人工确认');
    store.save(run);
    const doc = store.readDoc();
    assert.equal(doc.runs.length, 1);
    assert.equal(doc.runs[0].status, 'confirmed');
    const snap = fs.readFileSync(path.join(ROOT, 'data', 'presales-runs.js'), 'utf8');
    assert.match(snap, /window\.__PRESALES_RUNS__/);
    assert.match(snap, new RegExp(run.id));
    assert.throws(() => store.ensureArtifactDir('../etc'), /非法/);
    assert.equal(store.get('../../x'), null);
    fs.rmSync(path.join(ROOT, 'data', 'presales-runs.js'), { force: true });
  } finally {
    if (prev === undefined) delete process.env.OW_HOME; else process.env.OW_HOME = prev;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('Multica 参数：只走 argv 白名单，正文走 stdin，小队与项目默认挂载', () => {
  const args = multica.createArgs({ title: 'T', description: 'D', priority: 'high' });
  assert.equal(args[0], 'issue');
  assert.equal(args[1], 'create');
  assert.equal(args.indexOf('--description-stdin') >= 0, true);
  assert.equal(args.join(' ').indexOf('D'), -1);
  const raw = { id: 'i1', identifier: 'TEA-1', title: 'x', status: 'todo', status_category: 'backlog', project_id: 'p1', assignee_id: 's1' };
  const n = multica.normalizeIssue({ issue: raw });
  assert.equal(n.id, 'i1');
  assert.equal(n.statusCategory, 'backlog');
  assert.equal(multica.normalizeIssue(null), null);
  const S = multica.statusNames();
  if (S.squadId) assert.equal(args.indexOf(S.squadId) >= 0, true);
});

test('Archify 候选：两行五列、分支只走垂直通道、标签不超宽', () => {
  const c = card.fallbackCard(MINUTE);
  const g = archify.buildCandidate(c);
  assert.equal(g.diagram_type, 'architecture');
  assert.equal(g.components.length, 9);
  const byId = {};
  g.components.forEach(x => { byId[x.id] = x; });
  assert.ok(byId.users.pos[1] === byId.core.pos[1]);
  ['integration', 'knowledge', 'delivery', 'security'].forEach(id => {
    assert.ok(byId[id].pos[1] > byId.core.pos[1]);
    assert.ok(byId[id].size[0] >= 160);
  });
  const vertical = ['scenario-integration', 'agent-knowledge', 'core-delivery', 'cloud-security'];
  g.connections.filter(x => vertical.indexOf(x.id) >= 0).forEach(x => {
    assert.equal(x.fromSide, 'bottom');
    assert.equal(x.toSide, 'top');
    assert.equal(x.route, undefined);
    assert.equal(byId[x.from].pos[0], byId[x.to].pos[0]);
  });
  g.components.forEach(x => {
    assert.ok(x.label.length <= 12, x.id + ' 标签超宽：' + x.label);
  });
});

/* ================= 听记分类与客户关联 ================= */
function clsWorld() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-presales-cls-'));
  const data = path.join(dir, 'data');
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, 'customer_ledger.json'), JSON.stringify({
    customers: [
      { name: '示例客户甲', aliases: ['示例客户甲', '中国示例客户甲'], groupKeys: ['示例客户甲'] },
      { name: '汉知简', aliases: ['汉知简'], groupKeys: ['汉知简'] }
    ],
    items: [
      { customer: '示例客户甲', title: '示例客户甲总院车辆备案数据比对', status: '待确认', firstSeen: '2026/11/5', source: 'minutes' },
      { customer: '汉知简', title: '汉知简纸媒AI书组稿出书流程复制与客户推进', status: '待确认', firstSeen: '2026/11/6', source: 'minutes' }
    ]
  }));
  fs.writeFileSync(path.join(data, 'cases.json'), JSON.stringify([
    { id: 'c1', title: '汉知简 · 纸媒研发数字化', cust: '' },
    { id: 'c2', title: 'SBOM 爆炸图', cust: '中国示例客户甲' }
  ]));
  fs.writeFileSync(path.join(data, 'minutes.json'), JSON.stringify({ items: [
    { id: 'm_visit', title: '中国示例客户甲千问办公workshop会前议程评审（首轮）', startTime: '2026-11-10T02:00:00.000Z', summary: '与示例客户甲客户确认 workshop 议程与实操分工', todos: [{ text: '整理议程' }] },
    { id: 'm_prep', title: '11-10 示例客户甲 Workshop筹备：议程确认与实操设计', startTime: '2026-11-10T01:00:00.000Z', summary: '内部筹备会，讨论 Workshop 议程', todos: [] },
    { id: 'm_pub', title: '11-03 图书全生命周期系统原型设计', startTime: '2026-11-03T02:00:00.000Z', summary: '围绕出版社图书选题、组稿与排版流程原型', todos: [] },
    { id: 'm_internal', title: '企业三部MaaS周会', startTime: '2026-11-10T03:00:00.000Z', summary: '部门周会，同步项目进展', todos: [] }
  ] }));
  return dir;
}
function withTmpHome(fn) {
  const prev = process.env.OW_HOME;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-presales-home-'));
  process.env.OW_HOME = home;
  return Promise.resolve()
    .then(() => fn(home))
    .finally(() => {
      if (prev === undefined) delete process.env.OW_HOME; else process.env.OW_HOME = prev;
      fs.rmSync(home, { recursive: true, force: true });
    });
}

test('听记分类：台账别名优先匹配，客户名归一，规则兜底可用', () => {
  const dir = clsWorld();
  try {
    const dict = classify.buildDict(dir);
    assert.equal(classify.matchCustomer({ title: '中国示例客户甲千问办公workshop' }, dict), '示例客户甲');
    assert.equal(classify.matchCustomer({ title: '11-03 图书全生命周期系统原型设计', summary: '汉知简出版流程' }, dict), '汉知简');
    assert.equal(classify.resolveCustomer('中国示例客户甲', dict), '示例客户甲');
    assert.equal(classify.resolveCustomer('某客户', dict), '某客户');
    assert.equal(classify.ruleOf({ title: '企业三部MaaS周会' }, 'rule').kind, '内部沟通');
    assert.equal(classify.ruleOf({ title: '中国示例客户甲现场交流', customerHint: '示例客户甲' }, 'rule').kind, '客户拜访');
    assert.equal(classify.ruleOf({ title: '与梁小兵的语音通话_1030' }, 'rule').kind, '内部沟通');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('听记分类：AI 批量判定 + 客户归一 + 哈希增量 + 失败规则兜底', async () => {
  const dir = clsWorld();
  try {
    await withTmpHome(async () => {
      const answers = [
        { items: [
          { id: 'm_visit', kind: '客户拜访', customer: '中国示例客户甲', confidence: 'high' },
          { id: 'm_prep', kind: '内部沟通', customer: '示例客户甲', confidence: 'high' },
          { id: 'm_pub', kind: '客户拜访', customer: '汉知简', confidence: 'medium' }
        ] },
        { items: [{ id: 'm_internal', kind: '内部沟通', customer: '', confidence: 'high' }] }
      ];
      let calls = 0;
      const r1 = await classify.classifyAll({
        root: dir, batchSize: 3, assocPass: false,
        askJson: async () => ({ ok: true, data: answers[calls++] || { items: [] }, engine: 'fake' })
      });
      assert.equal(r1.total, 4);
      assert.equal(r1.done, 4);
      assert.equal(r1.failed, 0);
      assert.equal(calls, 2);
      const map = classify.forMinutes(dir);
      assert.equal(map.m_visit.kind, '客户拜访');
      assert.equal(map.m_visit.customer, '示例客户甲', 'AI 返回「中国示例客户甲」应归一到台账「示例客户甲」');
      assert.equal(map.m_prep.customer, '示例客户甲');
      assert.equal(map.m_pub.customer, '汉知简');
      const snap = fs.readFileSync(classify.snapshotFile(dir), 'utf8');
      assert.match(snap, /__PRESALES_CLASSIFY__/);
      assert.equal(snap.indexOf('与示例客户甲客户确认'), -1, '快照不得带摘要原文');
      assert.equal(Object.keys(classify.readCache().items).length, 4);
      assert.equal(classify.readCache().engine, 'fake');

      let again = 0;
      const r2 = await classify.classifyAll({ root: dir, askJson: async () => { again += 1; return { ok: true, data: { items: [] } }; } });
      assert.equal(r2.pending, 0);
      assert.equal(again, 0, '内容未变不应再调模型');

      const doc = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'minutes.json'), 'utf8'));
      doc.items[0].summary += '；补充：客户新增数据比对需求';
      fs.writeFileSync(path.join(dir, 'data', 'minutes.json'), JSON.stringify(doc));
      let seen = '';
      const r3 = await classify.classifyAll({
        root: dir, assocPass: false,
        askJson: async prompt => { seen = prompt; return { ok: true, data: { items: [{ id: 'm_visit', kind: '客户拜访', customer: '示例客户甲', confidence: 'high' }] } }; }
      });
      assert.equal(r3.pending, 1, '只有变化的听记重判');
      assert.ok(seen.indexOf('m_visit') >= 0 && seen.indexOf('m_prep') < 0, 'prompt 不带未变化条目');

      const dir2 = clsWorld();
      try {
        const rf = await classify.classifyAll({ root: dir2, batchSize: 4, assocPass: false, askJson: async () => ({ ok: false, note: '模型不可用' }) });
        assert.equal(rf.failed, 1);
        const m2 = classify.forMinutes(dir2);
        assert.equal(m2.m_visit.kind, '客户拜访', '失败时按台账别名回落到客户拜访');
        assert.equal(m2.m_internal.kind, '内部沟通');
      } finally { fs.rmSync(dir2, { recursive: true, force: true }); }
    });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('听记分类：第一轮没挂上客户时按近期记录补挂，只认台账里的客户', async () => {
  const dir = clsWorld();
  try {
    await withTmpHome(async () => {
      const prompts = [];
      const answers = [
        { items: [
          { id: 'm_visit', kind: '客户拜访', customer: '示例客户甲', confidence: 'high' },
          { id: 'm_prep', kind: '内部沟通', customer: '示例客户甲', confidence: 'high' },
          { id: 'm_pub', kind: '客户拜访', customer: '', confidence: 'low' },
          { id: 'm_internal', kind: '内部沟通', customer: '', confidence: 'high' }
        ] },
        { items: [
          { id: 'm_pub', customer: '汉知简' },
          { id: 'm_internal', customer: '阿里云' }
        ] }
      ];
      let calls = 0;
      const r = await classify.classifyAll({
        root: dir, batchSize: 4,
        askJson: async prompt => { prompts.push(prompt); return { ok: true, data: answers[calls++] || { items: [] }, engine: 'fake' }; }
      });
      assert.equal(calls, 2, '第一轮 + 补挂各一次');
      assert.equal(r.assocChanged, 1);
      const map = classify.forMinutes(dir);
      assert.equal(map.m_pub.customer, '汉知简', '出版类主题按近期记录补挂到汉知简');
      assert.equal(map.m_internal.customer, '', '台账外的客户名不采纳');
      assert.match(prompts[1], /客户近期记录/);
      assert.equal(prompts[1].indexOf('m_visit'), -1, '已有客户的听记不进入补挂');
    });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('听记分类：台账外新客户去后缀统一口径，文本里找不到企业名就丢弃', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-presales-new-'));
  fs.mkdirSync(path.join(dir, 'data'));
  fs.writeFileSync(path.join(dir, 'data', 'minutes.json'), JSON.stringify({ items: [
    { id: 'm_sq', title: '示例客户乙集团合作沟通', startTime: '2026-11-06T02:00:00.000Z', summary: '示例客户乙集团希望做 AI 方案重构', todos: [] },
    { id: 'm_dsw', title: '邓少伟发起的视频会议', startTime: '2026-11-04T02:00:00.000Z', summary: '云产品报价与 AI 应用探讨', todos: [] }
  ] }));
  try {
    await withTmpHome(async () => {
      await classify.classifyAll({
        root: dir, assocPass: false,
        askJson: async () => ({ ok: true, data: { items: [
          { id: 'm_sq', kind: '客户拜访', customer: '示例客户乙集团', confidence: 'high' },
          { id: 'm_dsw', kind: '内部沟通', customer: '中汽', confidence: 'low' }
        ] } })
      });
      const map = classify.forMinutes(dir);
      assert.equal(map.m_sq.customer, '示例客户乙', '台账外的「示例客户乙集团」应统一成「示例客户乙」，两个批次不会分裂成两个客户');
      assert.equal(map.m_dsw.customer, '', '听记文本里没有「中汽」，不采纳');
    });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('客户关联：台账 / 案例 / 同客户听记一起回查，示例客户甲与汉知简都能挂上', async () => {
  const dir = clsWorld();
  try {
    await withTmpHome(async () => {
      await classify.classifyAll({
        root: dir, assocPass: false,
        askJson: async () => ({ ok: true, data: { items: [
          { id: 'm_visit', kind: '客户拜访', customer: '示例客户甲', confidence: 'high' },
          { id: 'm_prep', kind: '内部沟通', customer: '示例客户甲', confidence: 'high' },
          { id: 'm_pub', kind: '客户拜访', customer: '汉知简', confidence: 'medium' },
          { id: 'm_internal', kind: '内部沟通', customer: '', confidence: 'high' }
        ] } })
      });
      const a = classify.assocFor('中国示例客户甲', { root: dir, excludeId: 'm_visit' });
      assert.equal(a.customer, '示例客户甲');
      assert.equal(a.ledger.length, 1);
      assert.equal(a.ledger[0].title, '示例客户甲总院车辆备案数据比对');
      assert.equal(a.cases.length, 1);
      assert.equal(a.cases[0].id, 'c2', '案例 cust=中国示例客户甲 也要命中台账「示例客户甲」');
      assert.deepEqual(a.minutes.map(x => x.id), ['m_prep'], '排除当前听记，带出同客户筹备会');

      const b = classify.assocFor('汉知简', { root: dir });
      assert.equal(b.ledger.length, 1);
      assert.equal(b.cases.length, 1, '案例 cust 为空时按标题命中客户');
      const sum = classify.summarize(dir);
      assert.equal(sum.total, 4);
      assert.equal(sum.done, 4);
      assert.equal(sum.visit, 2);
      assert.equal(sum.internal, 2);
      assert.equal(sum.pending, 0);
    });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('装配：自动识别入口、分类筛选、关联记录与桥路由齐备', () => {
  const page = fs.readFileSync(path.join(ROOT, 'assets', 'pages', 'presales.js'), 'utf8');
  for (const s of ['data-act="classify"', "'/presales/classify'", '客户拜访', '内部沟通', '关联记录', 'assocBlock', 'pollClassify']) {
    assert.ok(page.indexOf(s) >= 0, '页面缺 ' + s);
  }
  const html = fs.readFileSync(path.join(ROOT, 'pages', 'presales.html'), 'utf8');
  assert.ok(html.indexOf('../data/presales-classify.js') >= 0, '页面未引入分类快照');
  assert.ok(html.indexOf('id="psCls"') >= 0, '页面缺识别状态容器');
  const idx = fs.readFileSync(path.join(ROOT, 'scripts', 'lib', 'presales', 'index.js'), 'utf8');
  assert.match(idx, /p === '\/presales\/classify'/);
  assert.match(idx, /classify: classifyView\(\)/);
  assert.match(idx, /startClassify\(\);/, '打开页面应能自动开跑识别');
});
