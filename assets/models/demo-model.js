/* Open Workbench · 演示模式脱敏词典（客户名 / 项目名）
 * 纯函数、无 DOM：浏览器（core.js 演示模式）与 node（refresh 生成全站词典、node --test）共用。
 * 为什么要单独生成一份全站词典：每个页面只 <script> 引自己那份快照，运行时现收会因页面而异
 * （日周报 / 知识库 / 消息中心页快照稀疏 → 词典缺名 → 真名漏出）。故 refresh 末尾用本模块
 * 把 data/*.js 全量喂一遍，产出 data/demo_alias.js，各页统一引用；运行时收集降级为兜底。
 *
 * 口径红线：
 *   · 只收「企业」与「项目」，绝不收人名——relations / dingtalk / wechat 里的 name 是同事真名
 *     与群名，通用遍历（"递归收集所有 name 字段"）会把人一起换成「客户NN」。故逐源显式取值。
 *   · 同一家企业的各种叫法（短名 / 法人全称 / CRM 名 / 人工别名）按 ecid 并查集归并成一个实体，
 *     共用一个别名编号；本体 unresolved 的 candidates 是「疑似同名」未确认，不归并（不替用户猜）。
 *   · 通用词（日报 / 钉钉 / 数据 / ECS …）一律不收：脏 custKey 与 PPL 里"续费""数据库"这类
 *     项目名一旦入典，全站正文会被整片换成「客户NN / 项目NN」。 */
(function (root, factory) {
  const node = typeof module !== 'undefined' && module.exports;
  const model = factory();
  if (node) module.exports = model;
  else root.OW_DEMO = model;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  /* 地名前缀：客户在群名 / 日程 / 消息摘录里常被省掉地名（"上海示例客户戊"→"示例客户戊"、
   * "示例客户庚"→"重工"），只收全称会漏一大半 */
  const GEO = ['黑龙江', '内蒙古', '中国', '中华', '上海', '北京', '天津', '重庆', '江苏', '浙江', '广东', '广州', '深圳', '山东', '济南', '青岛', '潍坊', '河南', '郑州', '河北', '山西', '湖北', '武汉', '湖南', '长沙', '四川', '成都', '安徽', '合肥', '福建', '厦门', '江西', '陕西', '西安', '辽宁', '大连', '吉林', '云南', '贵州', '甘肃', '广西', '新疆', '西藏', '宁夏', '青海', '海南', '宁波', '苏州', '无锡', '杭州', '南京'];
  const STOP = new Set(['日报', '周报', '月报', '钉钉', '微信', '飞书', '阿里', '阿里云', '客户', '项目', '数据', '智能', '科技', '数字', '信息', '网络', '技术', '集团', '公司', '声音', '同心', '云智', '智慧', '算力', '模型', '平台', '服务', '重工行业']);
  /* 项目名门槛：PPL 里大量项目名就是通用产品词（"续费"、"数据库"、"ECS服务器"、"资源包"） */
  const PROJ_MIN = 8;

  /* 收词门槛：单字会误伤普通文案；超长串只出现在自由文本里、由子串命中覆盖；
   * 纯 ASCII 要求 ≥4 字（放过 ECS/OSS 这类产品缩写，留住 OPPO 这类真企业名） */
  function norm(v) {
    if (typeof v !== 'string') return null;
    v = v.trim();
    if (v.length < 2 || v.length > 60) return null;
    if (STOP.has(v)) return null;
    if (!/[\u3400-\u9fff]/.test(v) && v.length < 4) return null;
    return v;
  }
  /* 只剥地名前缀、且最多两层。继续剥公司后缀（科技/数据/动力…）会把"深圳声音动力科技"
   * 剥成"声音"、"济南日报"剥成"日报"，正文里的普通词全被换掉。去后缀的短名（矩云 / 红力 /
   * 示例客户戊）本来就在 custKeys 与客户画像键里，不需要派生。 */
  function derive(name) {
    const res = [];
    let head = name;
    for (let g = 0; g < 2; g++) {
      let cut = null;
      for (let i = 0; i < GEO.length; i++) {
        const w = GEO[i];
        if (head.indexOf(w) === 0 && head.length - w.length >= 2) { cut = head.slice(w.length); break; }
      }
      if (!cut) break;
      head = cut;
      const n = norm(cut);
      if (n && n !== name && res.indexOf(n) < 0) res.push(n);
    }
    return res;
  }

  /* w: 承载 window.__X__ 快照的对象（浏览器传 window，node 传 vm 沙箱的 window）
   * extra: { groups: [[name,…]], projects: [name,…], names: [name,…] }
   *        —— 预生成的全站词典（data/demo_alias.js）、桥接页 demoLearn、DOM 兜底采集
   * 返回 { entities: [[同实体各种叫法,…],…], projects: [name,…] } */
  function collect(w, extra) {
    w = w || {};
    extra = extra || {};
    const par = new Map();
    const find = function (v) {
      let r = v;
      while (par.get(r) !== r) r = par.get(r);
      let c = v;
      while (par.get(c) !== c) { const nx = par.get(c); par.set(c, r); c = nx; }
      return r;
    };
    /* uni：把一组叫法并成同一实体（单个名字＝独立实体）；\0 前缀是只做连接、不当展示名的合成键 */
    const uni = function (names) {
      const list = [];
      for (let i = 0; i < names.length; i++) {
        const v = names[i];
        if (typeof v !== 'string' || !v) continue;
        const s = v.charCodeAt(0) === 0 ? v : norm(v);
        if (!s) continue;
        if (!par.has(s)) par.set(s, s);
        list.push(s);
      }
      for (let i = 1; i < list.length; i++) par.set(find(list[i]), find(list[0]));
    };
    /* ecid 做跨源连接键（客户画像 ↔ 客户池 ↔ 人工别名表）；它是数字、不能当展示名，
     * 否则会与数值模糊打架，故用 \0 合成 token 参与归并、末尾过滤掉 */
    const ek = function (ecid) { return ecid ? '\0e' + ecid : null; };
    const each = function (a, fn) { if (Array.isArray(a)) for (let i = 0; i < a.length; i++) fn(a[i]); };
    const one = function (v) { uni([v]); };
    const keys = function (o) { if (o && typeof o === 'object') Object.keys(o).forEach(one); };
    const custKeys = function (o) { if (o) each(o.custKeys, one); };
    const proj = new Set();
    const addP = function (v) { const s = norm(v); if (s && s.length >= PROJ_MIN) proj.add(s); };

    const P = w.__CUST_PROFILES__ || {};
    Object.keys(P).forEach(function (k) { const p = P[k] || {}; uni([k, p.pool, ek(p.ecid)]); });
    each(w.__CUST_POOL__, function (r) { if (r) uni([r.name, ek(r.ecid)]); });
    const CM = w.__CAMPAIGN__ || {};
    keys(CM.meta);
    each(CM.segDefs, function (s) { each(s && s.keys, one); });
    each(CM.focus, function (f) { each(f && f.keys, one); });
    keys((w.__CUST_FILES__ || {}).byCustomer);
    each((w.__OPS__ || {}).groups, function (g) { if (g) one(g.cust); });
    const WL = w.__WORKLOG__ || {};
    each(WL.customers, function (c) { if (c) one(c.name); });
    each(WL.rows, function (r) { if (r) one(r.customer); });
    each((w.__PPL__ || {}).rows, function (r) {
      if (!r) return;
      uni([r.customerName, r.poolName]);
      addP(r.projectName);
    });
    each((w.__LEADS__ || {}).rows, function (r) { if (r) uni([r.name, r.legal]); });
    each((w.__CASES__ || {}).cases, function (c) { if (c) one(c.cust); });
    /* 千问办公案例库：客户名在 customers / 两份表的 customer 字段都有 */
    const QW = w.__QWC__ || {};
    each(QW.customers, function (c) { if (c) one(c.name); });
    each(QW.scenes, function (s) { if (s) one(s.customer); });
    /* 案例标题前缀是客户在这份材料里的叫法，常短于规范名（"示例钢铁" ↔ "示例客户己集团"、"金陵酒店" ↔
     * "金陵饭店"）。不并成同一实体，子串替换命不中短名，演示模式就把真名漏出去。 */
    each(QW.practices, function (p) {
      if (!p) return;
      const m = /^\s*([^：:]{2,16})[：:]/.exec(p.title || '');
      uni([p.customer, m && m[1]]);
    });
    /* 视频案例：一级目录＝案例集（项目名），文件名＝案例标题。视频为真实客户素材，标题里常带客户名，
     * 演示模式下一律按项目词入典；渲染层另有 html.demo 遮罩兜底（不发起视频请求）。 */
    each(((w.__CASES__ || {}).videos || {}).items, function (v) { if (v) { addP(v.group); addP(v.title); } });
    each((w.__CRS_REPORTS__ || {}).plans, function (p) { if (p) { one(p.customerName); addP(p.demandName); } });
    const AD = w.__AITABLE_DAILY__ || {};
    each((AD.custTop10 || {}).agent, function (r) { if (r) one(r.cust); });
    each((AD.custTop10 || {}).maas, function (r) { if (r) one(r.cust); });
    each(AD.launches, function (r) { if (r) one(r.cust); });
    each(AD.scenarios, function (r) { if (r) one(r.cust); });
    each(AD.campaign, function (r) { if (r) one(r.cust); });
    each(AD.conclusions, function (r) { if (r) one(r.cust); });
    /* 团队周报：客户名只有 AI highlights 抽出的 cust 是结构化的；正文长文本不逐词收 */
    const TM = w.__TEAM__ || {};
    each(TM._ai && TM._ai.highlights, function (h) { if (h && h.cust) one(h.cust); });
    const EA = (w.__ENTITY_ALIAS__ || {}).customers || {};
    Object.keys(EA).forEach(function (k) { uni([k, ek(EA[k])]); });
    const DT = w.__DINGTALK__ || {};
    each(DT.conversations, custKeys);
    each(DT.reportEvents, function (r) { keys(r && r.excerpts); });
    each((w.__DINGTALK_TODAY__ || {}).conversations, custKeys);
    const WX = w.__SA_WECHAT__ || {};
    each(WX.groups, custKeys); each(WX.todos, custKeys); each(WX.mentions, custKeys);
    const ON = w.__ONTOLOGY__ || {};
    each(ON.unresolved, function (u) {
      if (!u) return;
      uni([u.name, u.rawName]);
      each(u.candidates, function (c) { one(typeof c === 'string' ? c : (c && c.name)); });   /* 候选未确认 → 各自独立实体 */
    });
    each((ON.im || {}).groups, custKeys);
    /* 本体生效图（refresh 物化）：已做过实体解析，name + aliases 天然是同实体 */
    const OE = w.__ONTOLOGY_EFF__ || null;
    if (OE && OE.objects) {
      const objs = Array.isArray(OE.objects) ? OE.objects : Object.keys(OE.objects).map(function (k) { return OE.objects[k]; });
      each(objs, function (o) {
        if (!o || o.type === 'person' || o.type === 'group') return;
        if (o.type === 'opportunity') { addP(o.name); return; }
        const g = [o.name, ek(o.ecid)].concat(o.aliases || []);
        uni(g);
      });
    }
    /* 预生成全站词典 / 桥接页喂入 / DOM 兜底采集 */
    each(extra.groups, function (g) { uni(g || []); });
    each(extra.names, one);
    each(extra.projects, addP);

    /* 简称派生：基名收全后统一做（先快照名单再并，避免边遍历边改 Map） */
    const base = [];
    par.forEach(function (v, name) { if (name.charCodeAt(0) !== 0) base.push(name); });
    for (let i = 0; i < base.length; i++) {
      const dv = derive(base[i]);
      for (let j = 0; j < dv.length; j++) uni([base[i], dv[j]]);
    }
    /* 落地成组，合成 token 过滤掉 */
    const byRoot = new Map(), entities = [];
    par.forEach(function (v, name) {
      if (name.charCodeAt(0) === 0) return;
      const r = find(name);
      if (!byRoot.has(r)) { byRoot.set(r, []); entities.push(byRoot.get(r)); }
      byRoot.get(r).push(name);
    });
    return { entities: entities, projects: Array.from(proj) };
  }

  return { GEO: GEO, STOP: STOP, PROJ_MIN: PROJ_MIN, norm: norm, derive: derive, collect: collect };
});
