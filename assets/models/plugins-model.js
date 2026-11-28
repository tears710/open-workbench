/* Open Workbench · 内置插件注册表（核心页面的页面级开关；与 assets/models/datasource-model.js 的 caps 能力层叠加）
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

  /* 产品域插件：默认安装并呈现，可在插件中心关闭或卸载（config.plugins['mod-<id>']）。
   * 域内页面仍由 core.js PAGES 单点登记；这里只登记域的身份与说明。 */
  const modules = [
    { id: 'cockpit', t: '驾驶舱', d: '今天先看什么：待办清单、指标快照、今日行动与团队动态' },
    { id: 'comm', t: '沟通协作', d: '谁在等我：待回复、钉钉与微信三渠道' },
    { id: 'knowledge', t: '知识资产', d: '找答案：工作台问答、多源知识库检索与个人助手' },
    { id: 'cases', t: '案例库', d: '多源案例与素材汇总：统一库、行业专题、产品案例与索引' },
    { id: 'ontology', t: '本体管理', d: '把人、客户、项目、群组与关系边沉淀成可查询的个人本体' }
  ];

  const plugins = [
    { id: 'index', core: true, guide: null, d: '首页：客户盘面 / 待办 / 业务指标总览' },
    { id: 'dingtalk', core: false, guide: 'dws', d: '钉钉会话 / 日历 / 日志 / 待办（DWS CLI）＋ 关系全景星图' },
    { id: 'todo', core: false, guide: null, d: '待办清单：@我 / 待回复 / 聊天任务 / 审批 / 任务 汇总，含日历视图' },
    { id: 'wechat', core: false, guide: null, d: '微信群聊 / @我待办 / 与我有关（本机微信库解密，全程本地）' },
    { id: 'msgcenter', core: false, guide: null, d: '站内通知聚合（仅 ⌘K / 账号菜单可达）' },
    { id: 'reply-workflow', core: false, guide: null, d: '回复工作流：按分类配专属要求/语气/上下文与引擎（消息中心可达）' },
    { id: 'kb', core: false, guide: null, d: '知识库检索（联邦源 + AI 总结）' },
    { id: 'ask', core: false, guide: null, d: '工作台范围问答：本体 / 知识库 / 关系 / 客户与项目 / 目标 / 案例 / 工作记录，回答带引用' },
    { id: 'pet', core: false, guide: null, d: '个人助手小橙：人设三文件 / 内置技能 / 分层记忆 / 每日回顾（全本机，不进域内 Tab，从桌宠 / ⌘K 进入）' },
    { id: 'ontology', core: false, guide: null, d: '个人本体：实体 / 关系 / 约束的查看与策展（overlay 操作日志）' },
    { id: 'cases', core: false, guide: null, d: '解决方案案例库（Code 平台 / OSS 发布桶）' },
    { id: 'industry', core: false, guide: null, d: '行业专题：历史工作沉淀、行业案例与沙龙现场视频' },
    { id: 'qwc', core: false, guide: null, d: '千问办公：官方案例弹药库（场景提示词 / 还原产物 / 客户级 PPT 与逐字稿）' },
    { id: 'intel', core: false, guide: null, d: '内部案例索引：跨来源案例的摘要、可引用事实与索引地址' },
    { id: 'arch', core: false, guide: null, d: '数据流架构：端侧 → 刷新组 → 取数通道 → 外部数据源，赛博朋克拓扑可逐层下钻' },
    { id: 'health', core: false, guide: null, d: '系统健康：CLI / MCP / Cookie / Agent 检测' },
    { id: 'logs', core: false, guide: null, d: '日志审计：本地桥日志异常聚合、趋势与原因归因' },
    { id: 'setup', core: true, guide: null, d: '接入向导：首启引导与依赖接入指引（关闭后指引入口将失效）' },
    { id: 'profile', core: true, guide: null, d: '个人中心：登录态 / 会话 / 用户空间' },
    { id: 'settings', core: true, guide: null, d: '系统设置：插件中心与配置管理' },
    { id: 'access', core: true, guide: null, d: '访问与设备：本地连接 MacMini、远端设备权限与会话管理' }
  ];

  function pluginOf(id) { return plugins.filter(function (p) { return p.id === id; })[0] || null; }

  return { version: '2026-11-28', plugins: plugins, modules: modules, pluginOf: pluginOf };
});
