/* Open Workbench · 内置插件注册表（7 个产品域的页面级开关；与 assets/models/datasource-model.js 的 caps 能力层叠加）
 *
 * 口径：插件 id == core.js PAGES 的页面 id（一对一）。页面可见性三层门禁：
 *   插件=off → 隐藏；插件=on → 强制可见；插件=auto（缺省）→ 跟随其控制能力的判定（无控制能力即常显）。
 * 控制能力不在这里重复登记：由 datasource-model caps[].pages 反推（单一事实源）。
 * core:true 为不可关闭的基础页（驾驶舱 / 个人中心 / 系统设置）。
 * guide = 缺依赖开启时跳入的接入指引 id（assets/models/guides-model.js 登记），无则 null。
 * UMD 同构：浏览器挂 window.OW_PLUGINS，Node 侧（caps.js / setup.js / 测试）直接 require。 */
(function (root, factory) {
  const model = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = model;
  else root.OW_PLUGINS = model;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const plugins = [
    { id: 'index', core: true, guide: null, d: '驾驶舱首屏：客户盘面 / 待办 / 战役指标总览' },
    { id: 'workflow', core: false, guide: null, d: '四阶段九环节方法模型与标准输出' },
    { id: 'strategy', core: false, guide: null, d: '战略方向提炼（人工维护 data/strategy.js）' },
    { id: 'learn', core: false, guide: null, d: '我的学习：FY27 读书 3 本的进度、书签与笔记（本机存储，可导出）' },
    { id: 'lifecycle', core: false, guide: null, d: '客户全生命周期：阶段推进与触达时间轴' },
    { id: 'presales', core: false, guide: 'dws', d: '方案工坊：钉钉听记入库 → 本机提炼需求卡 → 人工确认 → Multica 小队 / Archify 架构' },
    { id: 'leads', core: false, guide: 'aitable-leads', d: '拓新企业清单（钉钉 AI 表格存储）' },
    { id: 'ainews', core: false, guide: null, d: 'AI 资讯：拓新原始数据新闻流（AI 宽口径过滤 + 标题去重）' },
    { id: 'okr', core: false, guide: null, d: 'CRD OKR 原值与述职材料挂载' },
    { id: 'dingtalk', core: false, guide: 'dws', d: '钉钉会话 / 日历 / 日志 / 待办（DWS CLI）＋ 关系全景星图' },
    { id: 'todo', core: false, guide: null, d: '待办清单：@我 / 待回复 / 聊天任务 / 审批 / 任务 汇总，含日历视图' },
    { id: 'wechat', core: false, guide: null, d: '微信群-客户台账 / @我待办 / 与我有关（本机微信库解密，全程本地）' },
    { id: 'report', core: false, guide: 'aitable-daily-report', d: '日报跟踪与双周报（钉钉 AI 表格存储）' },
    { id: 'team', core: false, guide: 'dws', d: '团队管理：钉钉日志收件箱周报汇总与 AI 整体判断' },
    { id: 'msgcenter', core: false, guide: null, d: '站内通知聚合（仅 ⌘K / 账号菜单可达）' },
    { id: 'reply-workflow', core: false, guide: null, d: '回复工作流：按分类配专属要求/语气/上下文与引擎（消息中心与设置页可达）' },
    { id: 'agents', core: false, guide: null, d: 'QoderWake 数字员工端点与席位' },
    { id: 'agentloop', core: false, guide: null, d: 'AgentLoop 运行观测（SLS 日志）' },
    { id: 'dispatch', core: false, guide: null, d: 'Agent 调度：经 magpie 切换各 Agent 模型、查看配额与用量、派发任务' },
    { id: 'kb', core: false, guide: null, d: '售前知识库检索（联邦源 + AI 总结）' },
    { id: 'ask', core: false, guide: null, d: '工作台范围问答：本体 / 知识库 / 关系 / 客户商机 / OKR / 案例 / 台账，回答带引用' },
    { id: 'pet', core: false, guide: null, d: '个人助手小橙：人设三文件 / 内置技能 / 分层记忆 / 每日复盘（全本机，不进域内 Tab，从桌宠 / ⌘K 进入）' },
    { id: 'ontology', core: false, guide: null, d: '个人本体：实体 / 关系 / 约束的查看与策展（overlay 操作日志）' },
    { id: 'cases', core: false, guide: null, d: '解决方案案例库（Code 平台 / OSS 发布桶）' },
    { id: 'industry', core: false, guide: null, d: 'AI×工业软件：历史工作沉淀、行业案例与沙龙现场视频' },
    { id: 'qwc', core: false, guide: null, d: '千问办公：官方案例弹药库（场景提示词 / 还原产物 / 客户级 PPT 与逐字稿）' },
    { id: 'intel', core: false, guide: null, d: '内部案例索引：跨来源案例的摘要、可引用事实与索引地址' },
    { id: 'ipd', core: false, guide: null, d: 'AI×IPD 认知库：IPD 整体认知（脉络 / 六阶段 / 双评审 / 词典 / 案例）与 AI 切入地图，人工策展' },
    { id: 'env', core: false, guide: null, d: '环境入口目录（平台行 + 轻量入口一屏总控）' },
    { id: 'datasource', core: false, guide: null, d: '数据源注册表：通道 / 凭据 / 状态总览' },
    { id: 'arch', core: false, guide: null, d: '数据流架构：端侧 → 刷新组 → 取数通道 → 外部数据源，赛博朋克拓扑可逐层下钻' },
    { id: 'health', core: false, guide: null, d: '系统健康：CLI / MCP / Cookie / Agent 检测' },
    { id: 'logs', core: false, guide: null, d: '日志审计：本地桥日志异常聚合、趋势与原因归因' },
    { id: 'setup', core: true, guide: null, d: '接入向导：首启引导与依赖接入指引（关闭后指引入口将失效）' },
    { id: 'profile', core: true, guide: null, d: '个人中心：登录态 / 会话 / 用户空间' },
    { id: 'settings', core: true, guide: null, d: '系统设置：插件中心与配置管理' },
    { id: 'access', core: true, guide: null, d: '访问与设备：本地连接 MacMini、远端设备权限与会话管理' }
  ];

  function pluginOf(id) { return plugins.filter(function (p) { return p.id === id; })[0] || null; }

  return { version: '2026-10-17', plugins: plugins, pluginOf: pluginOf };
});
