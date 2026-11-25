'use strict';
/* Open Workbench · AI 表格建表 schema 登记（scripts/lib/aitable_provision.js 的唯一结构来源）
 *
 * 8 个依赖点的字段口径取自现网实证（dws aitable table get 读回），singleSelect/multipleSelect
 * 一律不带 options——现网实证 DingTalk 在记录写入时自动创建选项，建表只登记名称与类型。
 * mode：
 *   name          配置只含 baseId/tableId/tableName（消费方按字段名映射：leads/relations/daily）
 *   fields        配置含 fields{key:{id,name,type}}（消费方按字段 id 取数：worklog/custfiles/daily_report）
 *   tables-fields 多表且各表含 fields 映射（dttask：conv + task）
 *   idonly        多表只登记 tables.{key}.{id,name}（business；字段结构见 tools/aitable_business_schema.json）
 * requiredNames / requiredKeys 与消费脚本内常量对齐，test/aitable_provision.test.js 做防漂移断言。
 */
const fs = require('fs');
const path = require('path');

const BASE_NAME = 'Open Workbench 数据';

function f(fieldName, type, key) {
  const o = { fieldName, type };
  if (key) o.key = key;
  return o;
}

const schemas = [
  {
    id: 'leads', cap: 'leads', configFile: 'tools/aitable_leads.json',
    tableName: '拓新企业清单', mode: 'name',
    fields: [
      f('序号', 'number'), f('企业名称', 'text'), f('企业全称', 'text'), f('官网', 'text'),
      f('省份', 'text'), f('城市', 'text'), f('赛道', 'text'), f('一句话', 'text'), f('合作要点', 'text'),
      f('最新信号时间', 'date'), f('ECID', 'text'), f('优先级', 'singleSelect'),
      f('销售关联状态', 'singleSelect'), f('关联详情', 'text'), f('建联方式建议', 'text'),
      f('MaaS等级', 'singleSelect'), f('Qoder等级', 'singleSelect'), f('千问办公等级', 'singleSelect'),
      f('Agent席位等级', 'singleSelect'), f('电话', 'text'), f('邮箱', 'text')
    ],
    requiredNames: [
      '企业名称', '企业全称', '官网', '省份', '城市', '赛道', '一句话', '合作要点', '最新信号时间', 'ECID', '优先级',
      '销售关联状态', '关联详情', '建联方式建议', 'MaaS等级', 'Qoder等级', '千问办公等级', 'Agent席位等级'
    ],
    extra: { priorityProvinces: ['北京', '山东', '河南', '山西', '河北'], radarCmd: '' }
  },
  {
    id: 'relations', cap: 'relations', configFile: 'tools/aitable_relations.json',
    tableName: '协作关系表', mode: 'name',
    fields: [
      f('姓名', 'text'), f('花名', 'text'), f('角色', 'multipleSelect'), f('内外部', 'singleSelect'),
      f('负责领域/产品', 'text'), f('是否线下对接过', 'singleSelect'), f('备注', 'text')
    ],
    requiredNames: ['姓名', '角色', '内外部']
  },
  {
    id: 'daily', cap: 'aitableDaily', configFile: 'tools/aitable_daily.json',
    tableName: 'Agent&MaaS日报', mode: 'name',
    fields: [
      f('数据类别', 'singleSelect'), f('板块', 'singleSelect'), f('序号', 'number'),
      f('数据日期', 'date'), f('对象名称', 'text'), f('数据JSON', 'text')
    ],
    requiredNames: ['数据类别', '板块', '序号', '数据日期', '对象名称', '数据JSON'],
    extra: { href: '', trendDays: 30, maxDrivers: 3 }
  },
  {
    id: 'worklog', cap: 'worklog', configFile: 'tools/aitable_worklog.json',
    tableName: '历史工作记录', mode: 'fields',
    fields: [
      f('工作标题', 'text', 'title'), f('工作日期', 'date', 'date'), f('客户', 'text', 'customer'),
      f('原始分类', 'singleSelect', 'category'), f('主题', 'text', 'topic'), f('生命周期环节', 'singleSelect', 'stage'),
      f('环节来源', 'singleSelect', 'stageSource'), f('分类置信度', 'singleSelect', 'confidence'),
      f('重复模式', 'singleSelect', 'pattern'), f('来源渠道', 'singleSelect', 'source'),
      f('源记录键', 'text', 'sourceKey'), f('记录状态', 'singleSelect', 'status'),
      f('交付物', 'url', 'deliverable'), f('备注', 'text', 'note')
    ]
  },
  {
    id: 'custfiles', cap: 'custfiles', configFile: 'tools/aitable_custfiles.json',
    tableName: '客户文件清单', mode: 'fields',
    fields: [
      f('客户/子目录', 'text', 'subPath'), f('文件名', 'text', 'name'), f('类型', 'text', 'type'),
      f('修改时间', 'text', 'mtime'), f('创建时间', 'text', 'ctime'), f('概要', 'text', 'summary')
    ],
    extra: { schemaVersion: 1, keepTypes: ['文档', '笔记'], dirAliases: {}, subAliases: {}, maxFilesPerGroup: 12 }
  },
  {
    id: 'dttask', cap: null, configFile: 'tools/aitable_dttask.json',
    mode: 'tables-fields',
    tables: [
      {
        key: 'conv', tableName: '钉钉会话台账',
        fields: [
          f('会话', 'text', 'name'), f('发布日', 'date', 'day'), f('会话键', 'text', 'convKey'),
          f('类型', 'singleSelect', 'kind'), f('关联客户', 'text', 'customers'), f('客户状态', 'singleSelect', 'custState'),
          f('BTE联系人', 'text', 'bte'), f('消息数', 'number', 'msgCount'), f('未回复', 'checkbox', 'unreplied'),
          f('未回复条数', 'number', 'unrepliedCount'), f('等待起始', 'date', 'since'), f('最后发言人', 'text', 'lastSender'),
          f('@我数', 'number', 'atMe'), f('仅@我', 'checkbox', 'partial'), f('最近消息时间', 'date', 'lastMsgAt')
        ]
      },
      {
        key: 'task', tableName: '与我有关任务',
        fields: [
          f('任务标题', 'text', 'title'), f('发布日', 'date', 'day'), f('任务键', 'text', 'taskKey'),
          f('规则标题', 'text', 'rawTitle'), f('摘要', 'text', 'summary'), f('类别', 'singleSelect', 'category'),
          f('优先级', 'singleSelect', 'priority'), f('规则分', 'number', 'score'), f('判定线索', 'text', 'reasons'),
          f('@我', 'checkbox', 'atMe'), f('截止提示', 'text', 'dueHint'), f('涉及模型', 'text', 'models'),
          f('发送人', 'text', 'sender'), f('消息时间', 'date', 'at'), f('会话', 'text', 'conv')
        ]
      }
    ]
  },
  {
    id: 'daily_report', cap: 'report', configFile: 'tools/daily_report.json',
    tableName: '日报记录', mode: 'fields',
    fields: [
      f('日报主题', 'text', 'topic'), f('所属部门', 'singleSelect', 'dept'), f('工作状态', 'singleSelect', 'workStatus'),
      f('日报日期', 'date', 'date'), f('关键阶段目标跟进', 'text', 'followup'), f('新方案/新商机拓展', 'text', 'opportunity'),
      f('重大问题/风险', 'text', 'risk'), f('其他（思考/竞对等）', 'text', 'other')
    ],
    note: 'oa.templateName 与 weekly/remote 段需在 tools/daily_report.json 里另行手工维护（指引只建表与字段）'
  },
  {
    id: 'business', cap: null, configFile: 'tools/aitable_business.json',
    mode: 'idonly', schemaFile: 'tools/aitable_business_schema.json'
  }
];

/* business 的字段结构单一登记在已入库的 schema 文件（含字段级 config），此处只做挂载 */
function businessTables() {
  const fp = path.join(__dirname, '..', '..', 'tools', 'aitable_business_schema.json');
  const j = JSON.parse(fs.readFileSync(fp, 'utf8'));
  return Object.keys(j.tables).map(k => ({ key: k, tableName: j.tables[k].name, fields: j.tables[k].fields }));
}

/* 展开为统一视图：{ id, cap, configFile, mode, note?, extra?, tables:[{key, tableName, fields}] } */
function expand(s) {
  if (s.mode === 'idonly') return Object.assign({}, s, { tables: businessTables() });
  if (s.tables) return s;
  return Object.assign({}, s, { tables: [{ key: null, tableName: s.tableName, fields: s.fields }] });
}

function list() { return schemas.map(expand); }
function get(id) { const s = schemas.filter(x => x.id === id)[0]; return s ? expand(s) : null; }

module.exports = { BASE_NAME, list, get };
