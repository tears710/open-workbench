'use strict';
/*
 * Open Workbench · /live 查询目录（声明式 registry）
 *
 * 一个数据面一条目，网关机械执行、页面按目录接线。通道数组即降级顺序（MCP 优先，CLI 兜底后补）。
 * spike 定下的契约坑在这里消化：
 *   - okr-public 每工具必须传固定 toolKey → constArgs；
 *   - crs-demand-mcp 的 pageSize 是 string → type:'string' 不想当然。
 * 清洗白名单：未声明的参数直接丢弃，超型/超长拒绝——/live 恒只读，写仍走 /sync-dry→confirm。
 *
 * 新增一个 live 面的固定五步（消费侧接线 checklist，防「注册但无人用」）：
 *   ① registry 声明（必含 ttlMs / swrMs / budgetMs 三件套；args 走白名单清洗）
 *   ② 归一函数：载荷形状归一（如 core.js normPplRows / normCustBase），须吃 live 原文与快照两种形态
 *   ③ render 函数：业务错误如实呈现（S.bizErrHtml），形状解析失败不渲染成空表
 *   ④ 快照兜底：仅与快照结构对得上的面才加 assets/components/live.js 的 SNAPSHOT 映射；对不上的不硬凑
 *   ⑤ 页面挂载：bind 前必须 bridge.ping() 门禁——file:// 纯快照阅读模式不出现实时区块
 *     （okr.js mountLiveBar 注释口径）；test/live_frontend.test.js「注册面必有消费方」断言兜底
 */
const ID_RE = /^[A-Za-z][A-Za-z0-9.:-]{1,63}$/;

/* 类型清洗器：返回 {v} 或 {err} */
const KINDS = {
  string: (a, s) => {
    if (typeof s !== 'string') return { err: a.name + ' 应为字符串' };
    const v = s.trim();
    if (v.length > (a.max || 256)) return { err: a.name + ' 超长（≤' + (a.max || 256) + '）' };
    if (a.pattern && !new RegExp(a.pattern).test(v)) return { err: a.name + ' 格式不合法' };
    return { v };
  },
  number: (a, n) => {
    const v = Number(n);
    if (n === '' || n == null || !isFinite(v)) return { err: a.name + ' 应为数字' };
    if (a.min != null && v < a.min) return { err: a.name + ' ≥ ' + a.min };
    if (a.max != null && v > a.max) return { err: a.name + ' ≤ ' + a.max };
    return { v: Math.round(v) };
  }
};

function cleanArgs(entry, raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const a of entry.args || []) {
    let v = r[a.name];
    if (v == null || v === '') {
      if (a.required) return { ok: false, note: '缺少必填参数：' + a.name };
      if (a.def !== undefined) out[a.name] = a.def;
      continue;
    }
    const c = (KINDS[a.type] || KINDS.string)(a, v);
    if (c.err) return { ok: false, note: c.err };
    out[a.name] = c.v;
  }
  return { ok: true, args: out };
}

function validateEntry(e) {
  if (!e || typeof e !== 'object') return '条目缺失';
  if (!ID_RE.test(String(e.id))) return 'id 非法：' + String(e.id).slice(0, 40);
  if (!Array.isArray(e.channel) || !e.channel.length) return e.id + ' 缺 channel';
  for (const c of e.channel) {
    if (!c || c.type !== 'mcp' || !c.server || !c.tool) return e.id + ' 通道项需 {type:mcp, server, tool}';
    if (c.paramKey != null && (typeof c.paramKey !== 'string' || !c.paramKey)) return e.id + ' paramKey 需为非空字符串';
  }
  return null;
}

function create(entries) {
  const byId = new Map();
  for (const e of entries || []) {
    const bad = validateEntry(e);
    if (bad) throw new Error('registry 条目不合法：' + bad);
    byId.set(e.id, e);
  }
  return {
    get: id => byId.get(String(id || '')) || null,
    list() {
      return Array.from(byId.values()).map(e => ({
        id: e.id, title: e.title || e.id, group: e.group || '',
        args: (e.args || []).map(a => ({ name: a.name, type: a.type, required: !!a.required, def: a.def, desc: a.desc || '' })),
        ttlMs: e.ttlMs, via: e.channel.map(c => c.type + ':' + c.server)
      }));
    },
    clean(id, raw) {
      const e = byId.get(String(id || ''));
      if (!e) return { ok: false, note: '未知数据面：' + String(id).slice(0, 60) };
      return cleanArgs(e, raw);
    }
  };
}

/* P0 目录：按 spike 实测结论填写（docs/live-architecture-plan.md §3/§4）。
 * okr.mine / ppl.myProjects 需 OAuth（bridge 自持 token，见 live/mcpauth.js），未授权时网关返回 401 口径。 */
function defaults() {
  const M = (server, tool, extra) => Object.assign({ type: 'mcp', server, tool }, extra || {});
  return [
    {
      id: 'cust.base', group: 'cust', title: '客户基本信息（ECID）',
      channel: [M('kunpeng-ecid', 'kunpeng_ecid_base_info')],
      args: [{ name: 'ecid', type: 'string', required: true, max: 64, pattern: '^[\\w-]+$', desc: '企业 ECID' }],
      ttlMs: 10 * 60 * 1000, swrMs: 60 * 60 * 1000, budgetMs: 20000
    },
    {
      id: 'cust.value', group: 'cust', title: '客户价值评分与分层',
      channel: [M('kunpeng-ecid', 'kunpeng_ecid_value_info')],
      args: [{ name: 'ecid', type: 'string', required: true, max: 64, pattern: '^[\\w-]+$' }],
      ttlMs: 10 * 60 * 1000, swrMs: 60 * 60 * 1000, budgetMs: 20000
    },
    {
      id: 'cust.overview', group: 'cust', title: '我的客户总览（客户数/GAAP）',
      channel: [M('kunpeng-ecid', 'kunpeng_my_overview')],
      args: [],
      ttlMs: 5 * 60 * 1000, swrMs: 30 * 60 * 1000, budgetMs: 20000
    },
    {
      id: 'okr.mine', group: 'okr', title: '本人 OKR（实时 CRD）', auth: 'oauth',
      channel: [M('okr-public', 'listUserObjectivesWithRulesOpen', { constArgs: { toolKey: 'lippi-goal.listUserObjectivesWithRules' }, paramKey: 'param' })],
      args: [{ name: 'executorWorkNo', type: 'string', required: true, max: 16, pattern: '^[0-9A-Za-z]+$', desc: '工号（快照 user.openId）' }],
      ttlMs: 2 * 60 * 1000, swrMs: 15 * 60 * 1000, budgetMs: 20000
    },
    {
      id: 'ppl.myProjects', group: 'ppl', title: '我的商务项目（PPL 管线）', auth: 'oauth',
      channel: [M('crs-demand-mcp', 'crs-account-my-projects')],
      args: [{ name: 'pageSize', type: 'string', required: false, def: '20', max: 4, pattern: '^[0-9]+$', desc: 'string，网关契约如此' }],
      ttlMs: 5 * 60 * 1000, swrMs: 30 * 60 * 1000, budgetMs: 20000
    },
    {
      id: 'ppl.custPipe', group: 'ppl', title: '客户商务项目管线（鲲鹏实时检索）',
      channel: [M('kunpeng-ecid', 'kunpeng_project_search')],
      args: [
        { name: 'customer', type: 'string', required: true, max: 64, desc: '客户名称模糊词（客户短名即可）' },
        { name: 'size', type: 'number', required: false, def: 20, min: 1, max: 50 }
      ],
      ttlMs: 5 * 60 * 1000, swrMs: 30 * 60 * 1000, budgetMs: 20000
    },
    {
      id: 'dingtalk.recentDocs', group: 'dingtalk', title: '钉钉最近文档',
      channel: [M('dingding-doc', 'get_recent_list')],
      args: [],
      ttlMs: 2 * 60 * 1000, swrMs: 15 * 60 * 1000, budgetMs: 20000
    }
  ];
}

module.exports = { create, defaults, cleanArgs, ID_RE };
