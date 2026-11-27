/* Open Workbench · 本体 schema 注册表（Palantir 式声明层：对象类型 / 链接类型 / 约束）
 *
 * 单一事实源：assets/models/ontology-model.js 的类型常量、scripts/lib/ontology/validate.js 的约束跑批、
 * 后续 ontology.html 的实体管理 UI 都消费本注册表，不再各自硬编码。
 * 个人扩展：overlay 的 schema.addType / addLink / addConstraint 操作经 mergePersonal() 叠加——
 * 共享词汇在仓库，个人词汇在个人数据文件（data/ontology_edits.json），分发新克隆即空扩展。
 * 约束为数据而非代码：validate.js 只实现算子（require/requireAny/enum/typeOf/max/forbidLink/forbidSelf），
 * 规则本体始终是本文件的 JSON 结构或个人叠加的同构 JSON。
 */
(function (root, factory) {
  const model = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = model;
  else root.OW_ONTOLOGY_SCHEMA = model;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const P = { str: 'string', num: 'number', bool: 'boolean' };

  const objectTypes = {
    person: {
      label: '人', key: '我 / 客户销售花名 / 协作关系表记录 ID / dt: 钉钉名 / wx: wxid',
      sources: ['okr', 'ppl', 'relations', 'dingtalk', 'wechat'],
      properties: [
        { key: 'name', label: '姓名', type: P.str, required: true },
        { key: 'nick', label: '花名', type: P.str },
        { key: 'role', label: '角色', type: P.str, enum: ['me', 'collaborator', 'bte', 'contact'] },
        { key: 'org', label: '机构', type: P.str },
        { key: 'platform', label: '来源平台', type: P.str },
        { key: 'wxId', label: '微信 wxid', type: P.str }
      ]
    },
    customer: {
      label: '客户', key: 'ECID（缺失回退 cid）', sources: ['ppl', 'custPool', 'custProfiles', 'alias'],
      properties: [
        { key: 'name', label: '客户名', type: P.str, required: true },
        { key: 'ecid', label: 'ECID', type: P.str },
        { key: 'cid', label: 'CID', type: P.str },
        { key: 'profileKey', label: '画像键', type: P.str }
      ]
    },
    opportunity: {
      label: '商务项目', key: 'projectId', sources: ['ppl'],
      properties: [
        { key: 'name', label: '项目名', type: P.str },
        { key: 'projectId', label: 'projectId', type: P.str },
        { key: 'stage', label: '阶段', type: P.num },
        { key: 'price', label: '金额（元）', type: P.num },
        { key: 'winRate', label: '赢率（%）', type: P.num },
        { key: 'expectedGaapStartDate', label: '预计起量日', type: P.str }
      ]
    },
    task: {
      label: '待办', key: 'task:<source>:<dedupeKey>', sources: ['dingtalk', 'manual'],
      properties: [
        { key: 'title', label: '标题', type: P.str, required: true },
        { key: 'status', label: '状态', type: P.str, enum: ['todo', 'doing', 'done', 'dropped'] },
        { key: 'due', label: '截止', type: P.str },
        { key: 'priority', label: '优先级', type: P.num },
        { key: 'source', label: '来源', type: P.str },
        { key: 'owner', label: '负责人', type: P.str },
        { key: 'url', label: '链接', type: P.str }
      ]
    },
    objective: {
      label: '目标', key: '目标 idx', sources: ['okr'],
      properties: [
        { key: 'title', label: '目标标题', type: P.str, required: true },
        { key: 'idx', label: '编号', type: P.str },
        { key: 'progress', label: '进度', type: P.num }
      ]
    },
    group: {
      label: '群 / 私聊会话', key: 'group:dt:<cid> / group:wx:<wxid 群|私聊对端>', sources: ['dingtalk', 'wechat'],
      properties: [
        { key: 'name', label: '群名 / 对端名', type: P.str, required: true },
        { key: 'platform', label: '平台', type: P.str, enum: ['dingtalk', 'wechat'] },
        { key: 'single', label: '私聊会话', type: P.bool },
        { key: 'memberCount', label: '成员数', type: P.num },
        { key: 'msgCount7', label: '近窗消息数', type: P.num },
        { key: 'msgWin', label: '构建窗口消息数', type: P.num },
        { key: 'scopeWindow', label: '构建窗口（天，0=全量）', type: P.num },
        { key: 'awaiting', label: '@我待回', type: P.num }
      ]
    },
    org: { label: '机构', key: 'org:<归一名称>', sources: ['wechat', 'dingtalk'], properties: [{ key: 'name', label: '机构名', type: P.str, required: true }] },
    project: { label: '项目', key: 'project:<规范化名称或 projectId>', sources: ['wechat', 'ppl'], properties: [{ key: 'name', label: '项目名', type: P.str, required: true }] }
  };

  const linkTypes = {
    hasOpportunity: { label: '有项目', from: 'customer', to: 'opportunity', source: 'ppl' },
    manages: { label: '负责人', from: 'person', to: 'customer', source: 'ppl' },
    collaborates: { label: '协作', from: 'person', to: 'person', source: 'relations' },
    touched: { label: '近期触达', from: 'person', to: 'customer', source: 'worklog' },
    owns: { label: '承接目标', from: 'person', to: 'objective', source: 'okr' },
    memberOf: { label: '群成员', from: 'person', to: 'group', source: 'dingtalk' },
    awaitingMe: { label: '@我待回', from: 'group', to: 'person', source: 'dingtalk' },
    activeIn: { label: '活跃于', from: 'person', to: 'group', source: 'wechat' },
    belongsTo: { label: '归属机构', from: 'person', to: 'org', source: 'wechat' },
    bindsCustomer: { label: '绑定客户', from: 'group', to: 'customer', source: 'dingtalk' },
    ownsTask: { label: '负责待办', from: 'person', to: 'task', source: 'dingtalk' },
    taskAbout: { label: '待办关联客户', from: 'task', to: 'customer', source: 'dingtalk' },
    taskInGroup: { label: '待办所属群', from: 'task', to: 'group', source: 'dingtalk' }
  };

  const basis = {
    fact: { label: '事实', d: '源系统字段直接给出' },
    confirmed: { label: '人工确认', d: '别名表 / overlay link.assert 登记' },
    aligned: { label: '对齐', d: '客户画像 / 客户池名称精确命中，按 ECID 归一' },
    inferred: { label: '推断', d: '名称互含且仅一个候选，未经确认' }
  };

  /* 约束种子（个人可经 overlay 追加同构规则）：
   * require/requireAny/enum/typeOf 作用于 when 命中的对象；max 限制命中对象总数；
   * forbidLink 禁止指定端点类型组合的链接；forbidSelf 禁自环。 */
  const constraints = [
    { id: 'person-name', when: { type: 'person' }, require: ['name'] },
    { id: 'customer-key', when: { type: 'customer' }, requireAny: ['ecid', 'cid'] },
    { id: 'group-platform', when: { type: 'group' }, enum: { platform: ['dingtalk', 'wechat'] } },
    { id: 'task-title', when: { type: 'task' }, require: ['title'] },
    { id: 'me-single', when: { type: 'person', role: 'me' }, max: 1 },
    { id: 'no-self-link', forbidSelf: true },
    { id: 'no-person-to-group-manages', forbidLink: [{ type: 'manages', from: 'person', to: 'group' }] }
  ];

  /* 个人扩展叠加：只增不删（共享类型/链接/约束不可被个人层移除，防止视图口径分叉） */
  function mergePersonal(personal) {
    if (!personal || typeof personal !== 'object') return snapshot();
    const out = snapshot();
    Object.keys(personal.objectTypes || {}).forEach(function (id) {
      if (/^[a-z][\w-]{0,31}$/.test(id) && !out.objectTypes[id]) out.objectTypes[id] = personal.objectTypes[id];
    });
    Object.keys(personal.linkTypes || {}).forEach(function (id) {
      const l = personal.linkTypes[id];
      if (/^[a-z][\w-]{0,31}$/.test(id) && !out.linkTypes[id] && l && out.objectTypes[l.from] && out.objectTypes[l.to]) out.linkTypes[id] = l;
    });
    (personal.constraints || []).forEach(function (c) {
      if (c && c.id && !out.constraints.some(function (x) { return x.id === c.id; })) out.constraints.push(c);
    });
    return out;
  }
  function snapshot() {
    return JSON.parse(JSON.stringify({ objectTypes: objectTypes, linkTypes: linkTypes, basis: basis, constraints: constraints }));
  }

  return { version: '2026-10-17', objectTypes: objectTypes, linkTypes: linkTypes, basis: basis, constraints: constraints, mergePersonal: mergePersonal, snapshot: snapshot };
});
