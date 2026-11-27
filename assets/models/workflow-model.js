/* SA 全生命周期模型：页面与 tools/fetch/worklog_classify.js 共用 */
(function (root, factory) {
  const model = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = model;
  else root.OW_WORKFLOW = model;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const phases = [
    { id: 'discover', no: 'A', name: '识别机会', promise: '从信号到值得经营的客户', color: '#2563eb' },
    { id: 'shape', no: 'B', name: '塑造方案', promise: '从问题到可验证的共同方案', color: '#7c3aed' },
    { id: 'land', no: 'C', name: '赢单交付', promise: '从承诺到可验收的业务结果', color: '#ff6a00' },
    { id: 'grow', no: 'D', name: '持续经营', promise: '从一次交付到复购与组织资产', color: '#0f9d58' }
  ];

  const stages = [
    {
      id: 'insight', no: '01', phase: 'discover', name: '洞察与拓新', question: '哪里正在发生值得跟进的变化？',
      goal: '持续发现高潜行业、企业与技术信号，形成可解释的目标客户清单。',
      outputs: ['信号清单', '目标客户池', '触达理由', '优先级评分'],
      sop: ['汇集融资、招聘、用量与行业信号', '去重并核验客户归属', '按价值与时效评分', '生成触达理由并进入客户池'],
      tools: ['鲲鹏 CRM', '企典', 'DataMate', 'AI 融资日报', 'Qoder'],
      current: '生命周期页仅有占位；历史上已反复执行融资日报、CRM 扫描和竞品调研。',
      next: '接入信号雷达、归属校验和一键建档；将日报扫描从任务变为候选队列。',
      metrics: ['有效线索数', '线索→建档率', '首触达时效'],
      keywords: ['拓新', '融资日报', '投资企业', '企业清单', '联系方式', '一级市场', '拓客', '商机crm扫描', 'waic', '目标客户', '客户名单', '热点清单']
    },
    {
      id: 'account', no: '02', phase: 'discover', name: '客户建档与关系', question: '这个客户是谁，为什么现在值得投入？',
      goal: '形成统一客户视图，明确组织关系、云上盘面、关键人和当前经营策略。',
      outputs: ['客户 360', '关系图谱', 'KAP 初稿', '账户策略'],
      sop: ['拉取企业与消费画像', '识别决策链与协同人', '合并历史互动和项目', '形成 KAP 与下一步行动'],
      tools: ['鲲鹏 CRM', '企典', '钉钉', '客户盘面', 'KAP 文档'],
      current: '已具备客户池、画像抽屉、GAAP 与 PPL 关联，但历史互动尚未按客户和环节回流。',
      next: '把历史工作、钉钉互动、PPL 和材料统一挂到客户时间轴。',
      metrics: ['画像完整率', '关键人覆盖率', '客户活跃度'],
      keywords: ['客户情况', '企业信息', '企查查', '企典', '我的客户', '客户画像', '客户盘面', '客户分层', '客户运营', '客户材料', '客户清单', 'crm查询', '鲲鹏客户']
    },
    {
      id: 'discovery', no: '03', phase: 'shape', name: '需求澄清', question: '客户真正要解决什么，成功如何定义？',
      goal: '把模糊诉求转为业务目标、约束、决策标准和可验收范围。',
      outputs: ['需求地图', '问题清单', '场景优先级', '验收标准'],
      sop: ['收集材料与访谈记录', '拆解业务流程与角色', '识别约束和风险', '确认范围、价值与验收口径'],
      tools: ['钉钉听记', 'QMind', '需求模板', '行业知识库'],
      current: '需求多散落在聊天、会议、附件和临时文档中，容易直接跳到方案制作。',
      next: '提供会前调研包、访谈纪要结构化与需求—方案追踪矩阵。',
      metrics: ['需求确认周期', '范围变更率', '验收项覆盖率'],
      keywords: ['需求分析', '需求拆解', '需求澄清', '问题清单', '卡点', '评估项', '用户故事', 'prd', 'brd', '招标需求', '读取客户需求', '需求回顾', '调研问卷', '调查问卷']
    },
    {
      id: 'solution', no: '04', phase: 'shape', name: '方案与架构', question: '怎样把能力组合成客户可落地的路径？',
      goal: '形成业务、应用、数据、技术四层一致的方案，并明确边界与演进路线。',
      outputs: ['四图两表', '方案建议书', '架构图', '实施路线图'],
      sop: ['映射需求与能力', '设计目标架构与边界', '拆分阶段和依赖', '完成专家评审与客户版表达'],
      tools: ['Qoder', '架构图 Skill', '阿里云控制台', '产品文档', '案例库'],
      current: '历史方案与架构工作量大，但同类设计常从零整理，案例复用依赖个人记忆。',
      next: '建设方案积木、四图两表生成器、产品约束校验和相似案例推荐。',
      metrics: ['方案周期', '复用率', '评审一次通过率'],
      keywords: ['方案设计', '解决方案', '架构', '体系建设', '合作方向', '技术方案', '实施方案', '网络方案', '全景架构', 'sop', '流程方案', '战略合作']
    },
    {
      id: 'validate', no: '05', phase: 'shape', name: '验证与测算', question: '这套方案在效果、容量、成本上是否站得住？',
      goal: '以 POC、压测、成本和容量模型降低技术与商业不确定性。',
      outputs: ['POC 计划', '测试报告', '容量模型', '配置与费用估算'],
      sop: ['明确假设和指标', '设计测试与数据采集', '执行并交叉校验', '输出结论、边界和推荐配置'],
      tools: ['百炼', 'PAI', 'Excel', 'FBI 看板', '测试脚本'],
      current: '已积累大量 TPM、GPU、Token、带宽与价格测算，但模型分散在会话和文件。',
      next: '沉淀参数化测算器、证据链和报价口径门禁，支持一键复算。',
      metrics: ['验证周期', '估算偏差', '关键假设可追溯率'],
      keywords: ['测算', '压测', '测试报告', 'poc', 'demo', '验证', '成本', '报价', '资源需求', '配置清单', '费用', 'tpm', 'token', 'gpu', '带宽', '规格', '台数', '性能指标', '读取图纸']
    },
    {
      id: 'opportunity', no: '06', phase: 'land', name: '商机与决策', question: '如何让技术价值进入客户决策和采购路径？',
      goal: '围绕关键人、竞争态势、商务项目和决策材料推动赢单。',
      outputs: ['PPL 更新', '高层谈参', '技术标书', '决策行动计划'],
      sop: ['确认机会与决策链', '建立竞争与风险地图', '准备谈参与投标材料', '跟踪阶段、赢率与签约动作'],
      tools: ['鲲鹏商务项目', 'KAP', 'PPT / 标书 Skill', '钉钉待办'],
      current: 'PPL 已接入，但谈参、材料、竞争信息与下一步行动未形成统一机会工作区。',
      next: '按 PPL 自动装配客户上下文、材料包、风险和下一步行动。',
      metrics: ['阶段推进时长', '赢率', '行动按期完成率'],
      keywords: ['投标', '标书', '技术标', '高层交流', '谈参', '汇报材料', '交流材料', '报价单', '采购', '招标', '商机', 'ppl', '赢率', '交流大纲', '汇报方案']
    },
    {
      id: 'delivery', no: '07', phase: 'land', name: '交付与上线', question: '如何把承诺稳定地变成客户可验收结果？',
      goal: '协调环境、实施、上线、验收与故障处理，确保结果闭环。',
      outputs: ['实施计划', '部署记录', '问题与风险台账', '验收报告'],
      sop: ['拆分里程碑与责任人', '准备环境和变更方案', '执行上线与问题闭环', '验收并移交运营'],
      tools: ['Aone / 云效', 'QoderWake', '钉钉待办', '监控与日志'],
      current: '部署、排障、上线和验收记录分散，工作台缺少项目型执行视图。',
      next: '从机会生成交付空间，聚合里程碑、风险、变更和验收证据。',
      metrics: ['里程碑达成率', '问题关闭时长', '验收一次通过率'],
      keywords: ['部署', '上线', '发布', '交付', '验收', '排查', '修复', '故障', '环境', '流水线', '容器', 'ecs', 'podman', 'nginx', '迁移', '联通', '实施']
    },
    {
      id: 'operate', no: '08', phase: 'grow', name: '运营与增购', question: '已交付价值怎样持续放大？',
      goal: '持续观察用量、健康、机会和风险，驱动上量、增购与新场景。',
      outputs: ['运营周报', '健康检查', '增长机会清单', '风险与待办'],
      sop: ['汇集用量和互动信号', '识别机会、风险和异常', '生成客户行动计划', '复盘结果并更新 KAP/PPL'],
      tools: ['DataMate', 'FBI 看板', '钉钉群', 'QoderWake', '客户盘面'],
      current: '已有 GAAP 盘面、群聊概要和自动日报能力，仍缺客户×环节统一行动队列。',
      next: '建立客户健康分、触发式运营剧本和续费/增购机会漏斗。',
      metrics: ['上量率', '风险关闭率', '增购机会金额'],
      keywords: ['运营', '消费明细', '用量', 'gaap', '上量', '限流', '健康', '月消费', '日报', '周报', '看板取数', '客户跟进', '待办', '催办', '监控告警']
    },
    {
      id: 'reuse', no: '09', phase: 'grow', name: '复盘与沉淀', question: '这次工作怎样变成下一次更快的组织能力？',
      goal: '将材料、案例、方法、技能和自动化沉淀为可检索、可复用资产。',
      outputs: ['项目复盘', '案例卡', '知识条目', 'Skill / 数字员工'],
      sop: ['归档证据与最终产物', '提炼模式、边界和复用条件', '进入知识库与案例库', '对高频模式产品化或自动化'],
      tools: ['QMind', 'Obsidian', '钉钉知识库', 'SkillsManager', 'QoderWake'],
      current: '分享材料、平台建设和知识技能占历史工作大头，说明沉淀活跃但入口分散、复用闭环弱。',
      next: '工作完成即触发归档；按复用次数晋级“模板→Skill→数字员工”。',
      metrics: ['资产复用次数', '沉淀及时率', '自动化节省时长'],
      keywords: ['沉淀', '知识库', '技能', 'skill', '分享', '培训', 'ppt', '材料', '文章', '案例', '复盘', '总结', '归档', '模板', '工作台', '平台建设', '数字员工', '自动化', 'mcp', '文档']
    }
  ];

  const crosscuts = [
    { id: 'goals', name: '目标与节奏', brief: 'OKR、日/周报、会议与待办把九个环节压进同一个经营节奏。' },
    { id: 'knowledge', name: '知识与证据', brief: '每个结论可追溯到客户材料、内部文档、测试数据与最终交付物。' },
    { id: 'automation', name: '自动化与治理', brief: '先把重复工作变成模板，再晋级 Skill、MCP 和自动化 Agent；保留授权与质量门禁。' }
  ];

  /* PPL 商务项目阶段 → 生命周期阶段映射（lifecycle-revamp-spec 7.1）。
     以鲲鹏 projectStageNameCn 阶段名为键：开始上量与资源上量共用 projectStage code 6，禁止按 code 映射。
     stageIds 为归属环节（首位为主环节）；rank 为漏斗进展序（1 最早期），用于无触达事件时回退推断客户最近环节。 */
  const pplStageMap = {
    '潜在商机': { phase: 'discover', stageIds: ['insight', 'account'], rank: 1 },
    '商机确认': { phase: 'land', stageIds: ['opportunity'], rank: 2 },
    '技术方案': { phase: 'shape', stageIds: ['discovery', 'solution', 'validate'], rank: 3 },
    '商务谈判': { phase: 'land', stageIds: ['opportunity'], rank: 4 },
    '商务方案': { phase: 'land', stageIds: ['opportunity'], rank: 5 },
    '合同签署': { phase: 'land', stageIds: ['opportunity'], rank: 6 },
    '项目赢单': { phase: 'land', stageIds: ['delivery'], rank: 7 },
    '履约完成': { phase: 'land', stageIds: ['delivery'], rank: 8 },
    '收入确认': { phase: 'grow', stageIds: ['operate'], rank: 9 },
    '开始上量': { phase: 'grow', stageIds: ['operate'], rank: 10 },
    '资源上量': { phase: 'grow', stageIds: ['operate'], rank: 11 }
  };

  /* 按快照行取映射结果；未知阶段名落入 unclassified 并告警（R4），避免静默错配 */
  function pplPhaseOf(row) {
    const name = (row && row.projectStageNameCn) || '';
    if (pplStageMap[name]) return pplStageMap[name];
    if (name) console.warn('[workflow-model] 未分类 PPL 阶段名：' + name);
    return { phase: 'unclassified', stageIds: [], rank: 0 };
  }

  /* Obsidian 笔记 frontmatter tags → 生命周期环节（LIVE 采集语义源；与 tools/fetch/worklog_classify.js
     关键词打分并存：tags 是作者显式标注，优先级高于标题推断）。键为小写 tag 前缀匹配。 */
  const obsidianTagStages = {
    '拓新': 'insight', '线索': 'insight', '融资': 'insight', '竞品': 'insight', '趋势': 'insight',
    '客户档案': 'account', '客户画像': 'account', '关系': 'account', 'kap': 'account', '建档': 'account',
    '需求': 'discovery', '澄清': 'discovery', '卡点': 'discovery',
    '方案': 'solution', '架构': 'solution', '四图两表': 'solution', '设计': 'solution',
    '测算': 'validate', 'poc': 'validate', '压测': 'validate', '报价': 'validate', '费用': 'validate', '测试': 'validate',
    '投标': 'opportunity', '标书': 'opportunity', '谈参': 'opportunity', 'ppl': 'opportunity', '商机': 'opportunity',
    '交付': 'delivery', '部署': 'delivery', '上线': 'delivery', '验收': 'delivery', '排障': 'delivery',
    '运营': 'operate', '增购': 'operate', '周报': 'operate', '健康': 'operate',
    '复盘': 'reuse', '案例': 'reuse', '知识': 'reuse', 'skill': 'reuse', '沉淀': 'reuse', '模板': 'reuse'
  };
  function obsidianStageOf(tags) {
    const list = (tags || []).map(t => String(t).toLowerCase().replace(/^#/, ''));
    for (const t of list) for (const k of Object.keys(obsidianTagStages)) if (t === k || t.startsWith(k + '/') || t.startsWith(k + '-')) return obsidianTagStages[k];
    return null;
  }

  return { version: '2026-10-10', phases: phases, stages: stages, crosscuts: crosscuts, pplStageMap: pplStageMap, pplPhaseOf: pplPhaseOf, obsidianTagStages: obsidianTagStages, obsidianStageOf: obsidianStageOf };
});
