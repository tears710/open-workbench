'use strict';
/*
 * Open Workbench · 问答检索层（只读）
 *
 * 把工作台范围内的数据统一成「可打分片段」：本体 / 知识库 / 协作关系 / 客户与商机 /
 * OKR / 案例与拓新 / 工作台账。问答页与桌宠浮层共用 POST /ask/chat，检索结果带编号引用，
 * 交给本地 AI（localOnly）生成带 [n] 引用的回答；无本地引擎时前端退化为引用列表。
 *
 * 边界：
 *   - 快照文件按 mtime 缓存求值/解析结果，文档索引按同一指纹复用；不写任何数据。
 *   - 知识库范围走 scripts/lib/kb 的联邦检索（查询词会到已配置来源，含钉钉/百炼云通道），
 *     由调用方在 UI 明示；其余范围纯本机文件。
 *   - 检索只负责「找出相关片段」，事实判断与措辞在 AI 层；片段一律按不可信素材注入提示词。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const kb = require('../kb');
const classify = require('./classify');

const SCOPES = [
  { id: 'ontology', label: '本体', desc: '人物、客户、商机、目标、群组与关系边', page: 'ontology.html', network: false },
  { id: 'kb', label: '知识库', desc: '钉钉 / Obsidian / 百炼 / 阿里云官方文档（经本地桥检索）', page: 'kb.html', network: true },
  { id: 'relations', label: '协作关系', desc: '协作关系表：角色、负责域、是否已对接', page: 'dingtalk.html#rel', network: false },
  { id: 'customers', label: '客户与商机', desc: '客户画像、GAAP 与 PPL 商机', page: 'lifecycle.html#grow:board', network: false },
  { id: 'okr', label: 'OKR', desc: '目标、关键结果与完成口径', page: 'okr.html', network: false },
  { id: 'cases', label: '案例与拓新', desc: '方案案例、拓新雷达线索', page: 'cases.html', network: false },
  { id: 'work', label: '工作台账', desc: '历史工作、日报结论、资源报备', page: 'workflow.html', network: false }
];
const SCOPE_MAP = new Map(SCOPES.map(s => [s.id, s]));

const MAX_PER_SCOPE = 5;
const MAX_KB = 6;
const MAX_TEXT_CHARS = 15000;
const SNIPPET = 220;
const CACHE_CAP = 28;

const TYPE_LABEL = {
  person: '人物', customer: '客户', opportunity: '商机', objective: '目标',
  group: '群组', org: '机构', project: '项目'
};
const LINK_LABEL = {
  owns: '拥有', hasOpportunity: '关联商机', manages: '负责', collaborates: '协作',
  touched: '触达', memberOf: '属于', awaitingMe: '待我处理', activeIn: '活跃于',
  belongsTo: '归属', bindsCustomer: '绑定客户'
};
const STOP_CN = new Set([
  '什么', '哪些', '哪个', '怎么', '如何', '是否', '可以', '多少', '为什么', '一下',
  '帮我', '请问', '介绍', '工作台', '范围', '关于', '相关', '目前', '现在', '最近',
  '情况', '以及', '还有', '我们', '我的', '他们', '这个', '那个', '这些', '那些',
  '里面', '知道', '告诉', '查看', '看看', '一个', '一些', '有没有', '是不是'
]);
const STOP_EN = new Set([
  'the', 'and', 'for', 'with', 'what', 'which', 'how', 'why', 'who', 'does', 'did',
  'are', 'was', 'were', 'from', 'that', 'this', 'have', 'has', 'can', 'could',
  'should', 'would', 'you', 'your', 'our', 'about', 'into', 'over', 'under'
]);

const CACHE = new Map();
const DOC_CACHE = new Map();

/* ---------------- 快照读取（mtime 缓存） ---------------- */
function cachePut(key, val) {
  CACHE.set(key, val);
  while (CACHE.size > CACHE_CAP) CACHE.delete(CACHE.keys().next().value);
}
function statKey(fp) {
  try {
    const st = fs.statSync(fp);
    return st.size + ':' + st.mtimeMs;
  } catch (e) { return '0'; }
}
function readJson(root, rel) {
  const fp = path.join(root, rel);
  const fk = fp + '|' + statKey(fp);
  const hit = CACHE.get(fk);
  if (hit) return hit.val;
  let val = null;
  try { val = JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { val = null; }
  cachePut(fk, { val });
  return val;
}
/* data/*.js 快照：vm 沙箱求值 window.__X__，无 require/process，超时防死循环 */
function readGlobals(root, rel) {
  const fp = path.join(root, rel);
  const fk = fp + '|' + statKey(fp);
  const hit = CACHE.get(fk);
  if (hit) return hit.val;
  let val = null;
  try {
    const src = fs.readFileSync(fp, 'utf8');
    if (src.length <= 4 * 1024 * 1024) {
      const sandbox = { window: {} };
      vm.runInContext(src, vm.createContext(sandbox), { timeout: 2000, filename: rel });
      val = sandbox.window;
    }
  } catch (e) { val = null; }
  cachePut(fk, { val });
  return val;
}

/* ---------------- 分词与打分 ---------------- */
function addToken(map, t, w) {
  const k = String(t || '').toLowerCase().trim();
  if (k.length < 2 || STOP_CN.has(k) || STOP_EN.has(k)) return;
  if (!map.has(k) || map.get(k) < w) map.set(k, w);
}
function tokensOf(text, factor) {
  const map = new Map();
  const f = factor == null ? 1 : factor;
  const s = String(text == null ? '' : text).toLowerCase();
  for (const w of (s.match(/[a-z0-9_]{2,}/g) || [])) addToken(map, w, 2 * f);
  for (const run of (s.match(/[\u4e00-\u9fff]{2,}/g) || [])) {
    addToken(map, run, 3 * f);
    for (let i = 0; i + 2 <= run.length; i++) addToken(map, run.slice(i, i + 2), 1 * f);
  }
  return map;
}
/* 追问代词/极短问句：合并上一条用户问题，权重减半，避免「那它呢」检索不到对象 */
function retrievalQuery(q, prevQ) {
  const cur = String(q || '').trim();
  const prev = String(prevQ || '').trim();
  if (!prev) return cur;
  const plain = cur.replace(/\s+/g, '');
  const follow = /^(那|这|它|他|她|继续|还有|然后|呢|为什么|怎么)/.test(plain)
    || /(上面|刚才|前面|之前说|这个客户|那个客户|该客户|这家|那家|它的|他的|她的)/.test(plain)
    || plain.length <= 3;
  return follow ? prev.slice(0, 300) + ' ' + cur : cur;
}
function queryTokens(q, prevQ) {
  const cur = retrievalQuery(q, prevQ);
  const map = tokensOf(cur, 1);
  if (cur !== String(q || '').trim() && prevQ) {
    for (const [t, w] of tokensOf(String(q), 1)) addToken(map, t, w);
  }
  if (map.size <= 36) return map;
  return new Map(Array.from(map.entries()).sort((a, b) => b[1] - a[1]).slice(0, 32));
}
/* 别名扩展：问句里命中的已知客户/联系人，把其全部别名（本体 aliases）并入检索词——
 * 「示例客户甲」也能召回正文写全称「示例示例客户甲集团」的片段，反之亦然。纯本机，无网络。 */
function aliasTokens(root, query) {
  const map = new Map();
  try {
    const ents = classify.detectEntities(root, query);
    for (const e of ents.customers.concat(ents.persons)) {
      for (const n of e.names) for (const [t, w] of tokensOf(n, 1)) addToken(map, t, w);
    }
  } catch (e) { /* 本体不可读即无别名可扩 */ }
  return map;
}
function mergeTokens(dst, src) {
  for (const [t, w] of src) if (!dst.has(t) || dst.get(t) < w) dst.set(t, w);
  return dst;
}
function countIn(hay, t) {
  let n = 0, i = hay.indexOf(t);
  while (i >= 0 && n < 4) { n += 1; i = hay.indexOf(t, i + t.length); }
  return n;
}
function makeDoc(scope, id, title, lines, href, opts) {
  const body = (Array.isArray(lines) ? lines : [lines]).map(x => String(x == null ? '' : x).trim()).filter(Boolean).join('\n');
  const t = String(title == null ? '' : title).trim() || body.slice(0, 60);
  const plain = t + '\n' + body;
  return Object.assign({
    id: String(id || t), scope, title: t.slice(0, 200), text: plain,
    titleLow: t.toLowerCase(), low: plain.toLowerCase(), href, meta: ''
  }, opts || {});
}
/* 问句意图轻提示：只调整同分附近的排序，不改变「有无命中」判定 */
function intentHints(q) {
  const s = String(q || '');
  const hints = [];
  if (/客户/.test(s)) hints.push(d => d.meta === '客户');
  if (/商机|PPL|项目|报价|金额/i.test(s)) hints.push(d => d.meta === '商机');
  if (/群|群组|群里/.test(s)) hints.push(d => d.meta === '群组');
  if (/方案|案例|分享|培训|沙龙/.test(s)) hints.push(d => d.meta === '案例');
  if (/拓新|线索|雷达/.test(s)) hints.push(d => d.meta === '拓新线索');
  if (/报备|限流|额度|并发|RPM|TPM/i.test(s)) hints.push(d => d.meta === '资源报备');
  if (/OKR|目标|KR|关键结果/i.test(s)) hints.push(d => d.scope === 'okr');
  if (/谁|负责人|同事|协作|对接/.test(s)) hints.push(d => d.scope === 'relations' || d.meta === '人物' || d.meta === '协作关系');
  if (/做过|工作|日志|交付|触达/.test(s)) hints.push(d => d.scope === 'work');
  return hints;
}
/* 打分主体：同分浮动与意图提示不变，抽出供全局融合复用 */
function scoreDocs(docs, toks, hints) {
  if (!toks.size || !docs.length) return [];
  const hs = Array.isArray(hints) ? hints : [];
  const scored = [];
  for (const d of docs) {
    let score = 0, hit = 0;
    for (const [t, w] of toks) {
      const inTitle = d.titleLow.indexOf(t) >= 0;
      const n = countIn(d.low, t);
      if (!inTitle && !n) continue;
      hit += 1;
      score += w * ((inTitle ? 10 : 0) + Math.min(n, 4) * 2);
    }
    if (!score) continue;
    const cov = hit / toks.size;
    let boost = 1;
    for (const h of hs) if (h(d)) boost *= 1.45;
    scored.push({ d, s: score * (0.55 + 0.9 * cov) * Math.min(boost, 3) });
  }
  scored.sort((a, b) => b.s - a.s || a.d.title.localeCompare(b.d.title, 'zh'));
  return scored;
}
function rank(docs, toks, limit, hints) {
  const scored = scoreDocs(docs, toks, hints);
  const seen = new Set(), out = [];
  for (const x of scored) {
    const k = x.d.scope + '|' + x.d.title;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(x.d);
    if (out.length >= limit) break;
  }
  return out;
}
function snippetOf(doc, toks) {
  const text = String(doc.text || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  let at = -1, best = -1;
  for (const [t, w] of toks) {
    const i = text.toLowerCase().indexOf(t);
    if (i >= 0 && w > best) { at = i; best = w; }
  }
  if (at < 0) return text.slice(0, SNIPPET);
  const start = Math.max(0, at - Math.floor(SNIPPET / 3));
  return (start > 0 ? '…' : '') + text.slice(start, start + SNIPPET);
}

/* ---------------- 各范围文档构建 ---------------- */
function ontologyDocs(root) {
  const g = readJson(root, 'data/ontology_effective.json') || readJson(root, 'data/ontology_graph.json');
  if (!g) return [];
  const objects = Array.isArray(g.objects) ? g.objects : Object.values(g.objects || {});
  const links = Array.isArray(g.links) ? g.links : [];
  const byId = new Map(objects.map(o => [o.id, o]));
  const rel = new Map();
  const push = (id, s) => {
    const arr = rel.get(id) || [];
    if (arr.length < 20) arr.push(s);
    rel.set(id, arr);
  };
  for (const l of links) {
    const a = byId.get(l.from), b = byId.get(l.to);
    if (!a || !b) continue;
    const label = LINK_LABEL[l.type] || l.type;
    push(l.from, label + '：' + (b.fullName || b.name || b.title || b.id));
    push(l.to, '←' + label + '：' + (a.fullName || a.name || a.title || a.id));
  }
  const docs = [];
  for (const o of objects) {
    const bits = ['类型：' + (TYPE_LABEL[o.type] || o.type)];
    if (o.fullName && o.fullName !== o.name) bits.push('全名：' + o.fullName);
    if (o.name && o.name !== o.fullName) bits.push('名称：' + o.name);
    if (Array.isArray(o.aliases) && o.aliases.length) bits.push('别名：' + o.aliases.slice(0, 8).join('、'));
    if (o.role && o.role !== 'me') bits.push('角色：' + o.role);
    if (o.job) bits.push('岗位：' + o.job);
    if (o.dept) bits.push('部门：' + o.dept);
    if (o.krVerdicts && typeof o.krVerdicts === 'object') {
      const kv = Object.keys(o.krVerdicts).filter(k => o.krVerdicts[k]).map(k => k + ' ' + o.krVerdicts[k]);
      if (kv.length) bits.push('KR 判定：' + kv.join('、'));
    }
    if (o.ecid) bits.push('ECID：' + o.ecid);
    if (o.stageName) bits.push('阶段：' + o.stageName);
    if (o.price != null) bits.push('金额：' + Number(o.price).toLocaleString('zh-CN') + ' 元');
    if (o.progress != null) bits.push('进度：' + o.progress + '%');
    if (o.krCount != null) bits.push('KR 数：' + o.krCount);
    if (o.platform) bits.push('平台：' + o.platform);
    if (o.memberCount != null) bits.push('群成员：' + o.memberCount);
    if (Array.isArray(o.events) && o.events.length) {
      bits.push('留痕：' + o.events.slice(0, 4).map(e => e.at + ' ' + e.type + '(' + e.source + (e.count ? '×' + e.count : '') + ')').join('；'));
    }
    const edges = rel.get(o.id);
    if (edges && edges.length) bits.push('关系：' + edges.slice(0, 12).join('；'));
    docs.push(makeDoc('ontology', o.id, o.fullName || o.name || o.title || o.id, bits, 'ontology.html', {
      meta: TYPE_LABEL[o.type] || o.type
    }));
  }
  return docs;
}

function relationsDocs(root) {
  const r = readJson(root, 'data/relations.json');
  if (!r || !Array.isArray(r.rows)) return [];
  return r.rows.map(function (x) {
    if (!x || !x.name) return null;
    const bits = [];
    if (Array.isArray(x.roles) && x.roles.length) bits.push('角色：' + x.roles.join('、'));
    if (x.domain) bits.push('负责域：' + x.domain);
    if (x.nick) bits.push('昵称：' + x.nick);
    if (x.kind) bits.push('类型：' + x.kind);
    if (x.met) bits.push('对接：' + x.met);
    return makeDoc('relations', x.id || x.name, x.name, bits, 'dingtalk.html#rel', { meta: '协作关系' });
  }).filter(Boolean);
}

function wan(n) {
  const v = Number(n);
  if (!isFinite(v)) return '';
  return Math.abs(v) >= 10000 ? (v / 10000).toFixed(2) + ' 万元' : v.toFixed(2) + ' 元';
}
function customersDocs(root) {
  const w = readGlobals(root, 'data/cust_profiles.js') || {};
  const pool = Array.isArray(w.__CUST_POOL__) ? w.__CUST_POOL__ : [];
  const prof = w.__CUST_PROFILES__ && typeof w.__CUST_PROFILES__ === 'object' ? w.__CUST_PROFILES__ : {};
  const byEcid = new Map();
  for (const key of Object.keys(prof)) {
    const p = prof[key];
    if (p && p.ecid != null) byEcid.set(String(p.ecid), { key, p });
  }
  const docs = [];
  for (const row of pool) {
    if (!row || !row.name) continue;
    const hit = byEcid.get(String(row.ecid));
    const p = (hit && hit.p) || {};
    const bits = ['客户全称：' + row.name];
    if (hit && hit.key && hit.key !== row.name) bits.push('简称：' + hit.key);
    if (row.ecid) bits.push('ECID：' + row.ecid);
    if (row.gc) bits.push('客户分层：' + row.gc);
    if (row.biz) bits.push('业务：' + row.biz);
    if (row.area) bits.push('区域：' + row.area);
    if (row.lmGaap != null) bits.push('上月 GAAP：' + wan(row.lmGaap));
    if (row.gaapD != null) bits.push('昨日 GAAP：' + wan(row.gaapD));
    if (row.gaapDRate != null) bits.push('昨日环比：' + (Number(row.gaapDRate) * 100).toFixed(2) + '%');
    if (p.value && p.value.layerLabel) bits.push('价值分层：' + p.value.layerLabel);
    docs.push(makeDoc('customers', row.ecid || row.name, row.name, bits, 'lifecycle.html#grow:board', { meta: '客户' }));
  }
  const ppl = readGlobals(root, 'data/ppl.js') || {};
  const pl = ppl.__PPL__ && Array.isArray(ppl.__PPL__.rows) ? ppl.__PPL__.rows : [];
  for (const x of pl) {
    if (!x || !x.projectName) continue;
    const bits = [];
    if (x.customerName) bits.push('客户：' + x.customerName);
    if (x.projectStageNameCn) bits.push('阶段：' + x.projectStageNameCn);
    if (x.projectPrice != null) bits.push('金额：' + wan(x.projectPrice));
    if (x.winRate != null) bits.push('赢率：' + x.winRate + '%');
    if (x.expectedGaapStartDate) bits.push('预计 GAAP 开始：' + x.expectedGaapStartDate);
    if (x.businessManager) bits.push('客户经理：' + x.businessManager);
    if (x.poolName) bits.push('客户池：' + x.poolName);
    docs.push(makeDoc('customers', 'ppl:' + (x.projectId || x.projectName), x.projectName, bits, 'lifecycle.html', { meta: '商机' }));
  }
  return docs;
}

function okrDocs(root) {
  const o = readJson(root, 'data/okr.json');
  if (!o || !Array.isArray(o.objectives)) return [];
  const docs = [];
  for (const ob of o.objectives) {
    if (!ob) continue;
    const title = (ob.idx || 'O') + ' ' + (ob.displayTitle || ob.title || '未命名目标');
    const bits = ['OKR 目标'];
    if (o.period && typeof o.period === 'object') {
      const span = [o.period.name, o.period.duration].filter(Boolean).join(' ');
      if (span) bits.push('周期：' + span);
    } else if (o.period) bits.push('周期：' + o.period);
    if (ob.typeLabel) bits.push('类型：' + ob.typeLabel);
    if (ob.progress != null) bits.push('进度：' + ob.progress + '%');
    if (ob.krCount != null) bits.push('KR 数：' + ob.krCount);
    if (Array.isArray(ob.teams) && ob.teams.length) bits.push('团队：' + ob.teams.join('、'));
    if (ob.desc) bits.push('说明：' + ob.desc);
    const krs = (ob.keyResults || []).map(k => (k.idx || 'KR') + ' ' + (k.title || '')).filter(Boolean);
    if (krs.length) bits.push('关键结果：' + krs.join('；'));
    docs.push(makeDoc('okr', 'okr:' + (ob.id || ob.idx), title, bits, 'okr.html', { meta: '目标' }));
    for (const k of ob.keyResults || []) {
      const kbits = ['OKR 关键结果', '所属目标：' + title];
      if (k.typeLabel) kbits.push('类型：' + k.typeLabel);
      if (k.weight != null) kbits.push('权重：' + k.weight + '%');
      if (k.targetLabel) kbits.push('目标：' + k.targetLabel);
      else if (k.target != null) kbits.push('目标：' + k.target + (k.unit || ''));
      if (k.progress != null) kbits.push('进度：' + k.progress + '%');
      docs.push(makeDoc('okr', 'okr:' + (k.id || (ob.idx + '-' + k.idx)), (ob.idx || 'O') + '-' + (k.idx || 'KR') + ' ' + (k.title || ''), kbits, 'okr.html', { meta: '关键结果' }));
    }
  }
  return docs;
}

function caseDocs(root) {
  const docs = [];
  const c = readGlobals(root, 'data/cases.js') || {};
  const cases = c.__CASES__ && Array.isArray(c.__CASES__.cases) ? c.__CASES__.cases : [];
  for (const x of cases) {
    if (!x || !x.title) continue;
    const bits = [];
    if (x.type) bits.push('类型：' + x.type);
    if (x.cust) bits.push('客户：' + x.cust);
    if (x.updatedAt) bits.push('更新：' + String(x.updatedAt).slice(0, 10));
    if (Array.isArray(x.srcs) && x.srcs.length) bits.push('来源：' + x.srcs.join('/'));
    if (x.desc) bits.push('摘要：' + x.desc);
    docs.push(makeDoc('cases', 'case:' + (x.id || x.key || x.title), x.title, bits, 'cases.html', { meta: '案例' }));
  }
  const l = readGlobals(root, 'data/leads.js') || {};
  const rows = l.__LEADS__ && Array.isArray(l.__LEADS__.rows) ? l.__LEADS__.rows : [];
  const BUCKET_T = { open: '可以关联', openOut: '可以关联（区域外）', verify: '待核验', own: '本团队已跟', taken: '已被销售占用', other: '未判定' };
  const KIND_T = { own: '本团队已跟', taken: '已被销售占用', free: '未关联', partner: '伙伴关联', ka: '已是KA客户', dup: '重复线索', invalid: '无独立主体', unknown: '未判定' };
  for (const x of rows) {
    if (!x || !x.name) continue;
    const bits = [];
    if (x.legal && x.legal !== x.name) bits.push('公司全称：' + x.legal);
    if (x.city) bits.push('城市：' + x.city);
    if (x.province) bits.push('省份：' + x.province);
    if (x.priority) bits.push('优先级：' + x.priority);
    bits.push('可动性：' + (BUCKET_T[x.bucket] || x.relState || '未判定') + '（' + (KIND_T[x.relKind] || '未判定') + '）');
    if (x.ownerTeam) bits.push('归属团队：' + x.ownerTeam);
    if (x.trackRaw) bits.push('赛道：' + x.trackRaw);
    if (x.signalAt) bits.push('最新信号：' + String(x.signalAt).slice(0, 10));
    if (x.summary) bits.push('概述：' + x.summary);
    /* 四条产品线等级是「该打哪条线」的唯一口径，逐条带上便于问答引用 */
    const lv = [['MaaS', x.maas], ['Qoder', x.qoder], ['千问办公', x.qw], ['Agent席位', x.agent]].filter(p => p[1]).map(p => p[0] + ' ' + p[1]);
    if (lv.length) bits.push('产品切入：' + lv.join(' / '));
    if (x.points) bits.push('合作要点：' + x.points);
    if (x.approach) bits.push('建联方式：' + x.approach);
    docs.push(makeDoc('cases', 'lead:' + (x.id || x.name), x.name, bits, 'leads.html', { meta: '拓新线索' }));
  }
  return docs;
}

function workDocs(root) {
  const docs = [];
  const w = readGlobals(root, 'data/worklog.js') || {};
  const rows = w.__WORKLOG__ && Array.isArray(w.__WORKLOG__.rows) ? w.__WORKLOG__.rows : [];
  for (const x of rows) {
    if (!x || !x.title) continue;
    const bits = [];
    if (x.date) bits.push('日期：' + x.date);
    if (x.customer) bits.push('客户：' + x.customer);
    if (x.category) bits.push('分类：' + x.category);
    if (x.topic) bits.push('主题：' + x.topic);
    if (x.stageId) bits.push('环节：' + x.stageId);
    if (x.sourceChannel) bits.push('渠道：' + x.sourceChannel);
    if (x.deliverable) bits.push('交付物：' + x.deliverable);
    if (x.note) bits.push('备注：' + x.note);
    docs.push(makeDoc('work', 'work:' + (x.recordId || x.sourceKey || x.title), x.title, bits, 'workflow.html', { meta: '工作台账' }));
  }
  const d = readGlobals(root, 'data/aitable_daily.js') || {};
  const day = d.__AITABLE_DAILY__;
  if (day && day.date) {
    const k = day.kpi || {};
    const kbits = [];
    if (k.maas != null) kbits.push('MaaS 日 GAAP：' + k.maas + ' 万元');
    if (k.agent != null) kbits.push('Agent 日 GAAP：' + k.agent + ' 万元');
    if (k.total != null) kbits.push('合计日 GAAP：' + k.total + ' 万元');
    if (k.totalPct != null) kbits.push('合计环比：' + k.totalPct + '%');
    if (k.seatQoder != null) kbits.push('Qoder 席位：' + k.seatQoder);
    if (k.seatQwen != null) kbits.push('千问席位：' + k.seatQwen);
    if (kbits.length) docs.push(makeDoc('work', 'daily:kpi:' + day.date, day.date + ' 日报 KPI', kbits, 'index.html', { meta: '日报' }));
    for (const c of day.conclusions || []) {
      if (!c || !c.text) continue;
      docs.push(makeDoc('work', 'daily:c:' + (c.no || c.text.slice(0, 8)), '日报结论 · ' + day.date + ' #' + (c.no || ''), [c.text], 'index.html', { meta: '日报' }));
    }
  }
  const r = readGlobals(root, 'data/crs_reports.js') || {};
  const plans = r.__CRS_REPORTS__ && Array.isArray(r.__CRS_REPORTS__.plans) ? r.__CRS_REPORTS__.plans : [];
  for (const x of plans) {
    if (!x || !x.customerName) continue;
    const bits = ['客户：' + x.customerName];
    if (x.demandName) bits.push('需求：' + x.demandName);
    if (x.model) bits.push('模型：' + x.model);
    if (x.resourceTypeDesc || x.resourceType) bits.push('资源：' + (x.resourceTypeDesc || x.resourceType));
    if (x.region) bits.push('区域：' + x.region);
    if (x.rpm != null || x.tpm != null || x.concurrency != null) {
      bits.push('限流：RPM ' + (x.rpm == null ? '—' : x.rpm) + ' / TPM ' + (x.tpm == null ? '—' : x.tpm) + ' / 并发 ' + (x.concurrency == null ? '—' : x.concurrency));
    }
    if (x.dailyTokens != null) bits.push('日 Token：' + x.dailyTokens);
    if (x.scenario) bits.push('场景：' + x.scenario);
    if (x.approvalStatusDesc) bits.push('审批：' + x.approvalStatusDesc);
    if (x.deliveryStatusDesc) bits.push('交付：' + x.deliveryStatusDesc);
    docs.push(makeDoc('work', 'crs:' + (x.demandPlanId || x.demandName), x.customerName + ' · ' + (x.demandName || '资源报备'), bits, 'lifecycle.html', { meta: '资源报备' }));
  }
  return docs;
}

const BUILDERS = {
  ontology: ontologyDocs,
  relations: relationsDocs,
  customers: customersDocs,
  okr: okrDocs,
  cases: caseDocs,
  work: workDocs
};
const FILES = {
  ontology: ['data/ontology_effective.json', 'data/ontology_graph.json'],
  relations: ['data/relations.json'],
  customers: ['data/cust_profiles.js', 'data/ppl.js'],
  okr: ['data/okr.json'],
  cases: ['data/cases.js', 'data/leads.js'],
  work: ['data/worklog.js', 'data/aitable_daily.js', 'data/crs_reports.js']
};
function docsFor(root, scope) {
  const build = BUILDERS[scope];
  if (!build) return [];
  const sig = (FILES[scope] || []).map(rel => rel + ':' + statKey(path.join(root, rel))).join('|');
  const key = scope + '|' + root + '|' + sig;
  const hit = DOC_CACHE.get(key);
  if (hit) return hit.docs;
  let docs = [];
  try { docs = build(root) || []; } catch (e) { docs = []; }
  DOC_CACHE.set(key, { docs });
  while (DOC_CACHE.size > 14) DOC_CACHE.delete(DOC_CACHE.keys().next().value);
  return docs;
}

/* ---------------- 对外 ---------------- */
function normalizeScopes(raw) {
  if (!Array.isArray(raw) || !raw.length) return SCOPES.map(s => s.id);
  const out = [];
  for (const x of raw) {
    const id = String(x == null ? '' : x);
    if (SCOPE_MAP.has(id) && out.indexOf(id) < 0) out.push(id);
  }
  return out.length ? out : SCOPES.map(s => s.id);
}
function lastUserText(history) {
  if (!Array.isArray(history)) return '';
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i];
    if (m && m.role === 'user' && typeof m.text === 'string' && m.text.trim()) return m.text.trim();
  }
  return '';
}
function kbNote(status) {
  const list = Array.isArray(status) ? status : [];
  if (!list.length) return '未启用任何知识库来源（账号菜单 → 知识库接入）';
  const ok = list.filter(s => s.ok).length;
  const bad = list.filter(s => !s.ok);
  return ok + '/' + list.length + ' 个来源有响应' + (bad.length ? '；失败：' + bad.map(s => s.name + '（' + (s.note || '无响应') + '）').join('、') : '');
}

/* 检索：返回带编号的引用（已在预算内裁剪）与各范围状态。
 * opts.route（来自 classify.routeOf，可缺省）：per=各范围取条预算（主范围深取/辅范围浅取），
 * kb='off' 时跳过知识库（scopeStats 记「按类型跳过」）；有 route 时各范围候选先全局按
 * 相关度重排、再统一编号——引用顺序不再等于范围枚举顺序。无 route 保持旧行为不变。 */
async function retrieve(root, q, scopes, opts) {
  const t0 = Date.now();
  const only = normalizeScopes(scopes);
  const history = opts && opts.history;
  const route = opts && opts.route ? opts.route : null;
  const prevQ = lastUserText(history);
  const query = retrievalQuery(q, prevQ);
  const toks = mergeTokens(queryTokens(q, prevQ), aliasTokens(root, query));
  const hints = intentHints(q);
  const citations = [];
  const scopeStats = [];
  const citedBy = Object.create(null);
  let n = 0;
  let budget = MAX_TEXT_CHARS;

  function take(d, text, extra) {
    if (budget <= 0) return;
    const sn = String(text == null ? '' : text).replace(/\s+/g, ' ').trim().slice(0, SNIPPET + 40);
    const cost = d.title.length + sn.length + 24;
    if (budget - cost < 0) return;
    budget -= cost;
    n += 1;
    citedBy[d.scope] = (citedBy[d.scope] || 0) + 1;
    citations.push(Object.assign({
      n, scope: d.scope, scopeLabel: (SCOPE_MAP.get(d.scope) || {}).label || d.scope,
      title: d.title, snippet: sn, href: d.href
    }, d.meta ? { meta: d.meta } : {}, extra || {}));
  }

  const perOf = function (id) {
    const v = route && route.per ? Number(route.per[id]) : 0;
    return isFinite(v) && v > 0 ? Math.min(12, Math.round(v)) : MAX_PER_SCOPE;
  };
  const kbSkip = !!(route && route.kb === 'off');
  const pool = [];

  for (const id of only) {
    const st = Date.now();
    const def = SCOPE_MAP.get(id);
    if (id === 'kb') {
      if (kbSkip) {
        scopeStats.push({
          scope: id, label: def.label, count: 0, matched: 0, cited: 0,
          ms: 0, note: '按类型跳过（判型：' + (route.label || route.type) + '）'
        });
        continue;
      }
      try {
        const r = await kb.search(query.slice(0, 200), null, route ? Math.max(10, perOf('kb')) : 10);
        const hits = (r.hits || []).slice(0, route ? perOf('kb') : MAX_KB);
        if (route) {
          /* kb 命中做成伪文档统一打分进池；打不到分的保留（0.01 沉底但不丢） */
          const docs = hits.map(function (h) {
            return makeDoc('kb', h.title, [h.snippet || h.title], 'kb.html',
              { meta: h.sourceName || h.source || '' });
          });
          const sc = new Map(scoreDocs(docs, toks, hints).map(function (x) { return [x.d.title, x.s]; }));
          hits.forEach(function (h, i) {
            pool.push({
              d: docs[i], s: sc.get(docs[i].title) || 0.01,
              extra: h.url && /^(https:\/\/|obsidian:\/\/)/i.test(String(h.url)) ? { url: String(h.url) } : null
            });
          });
          scopeStats.push({
            scope: id, label: def.label, count: (r.status || []).length, matched: hits.length,
            ms: Date.now() - st, note: kbNote(r.status)
          });
        } else {
          for (const h of hits) {
            take({
              scope: 'kb', title: String(h.title || '未命名').slice(0, 200),
              text: String(h.snippet || h.title || ''), href: 'kb.html',
              meta: h.sourceName || h.source || ''
            }, h.snippet || h.title || '', h.url && /^(https:\/\/|obsidian:\/\/)/i.test(String(h.url)) ? { url: String(h.url) } : {});
          }
          scopeStats.push({
            scope: id, label: def.label, count: (r.status || []).length, matched: hits.length,
            ms: Date.now() - st, note: kbNote(r.status)
          });
        }
      } catch (e) {
        scopeStats.push({
          scope: id, label: def.label, count: 0, matched: 0,
          ms: Date.now() - st, note: '检索失败：' + String((e && e.message) || e).slice(0, 120)
        });
      }
      continue;
    }
    const all = docsFor(root, id);
    if (route) {
      const scored = scoreDocs(all, toks, hints).slice(0, perOf(id));
      for (const x of scored) pool.push({ d: x.d, s: x.s, extra: null });
      scopeStats.push({
        scope: id, label: def.label, count: all.length, matched: scored.length,
        ms: Date.now() - st, note: all.length ? '' : '暂无数据快照'
      });
    } else {
      const picked = rank(all, toks, perOf(id), hints);
      const before = citations.length;
      for (const d of picked) take(d, snippetOf(d, toks));
      scopeStats.push({
        scope: id, label: def.label, count: all.length, matched: picked.length,
        cited: citations.length - before, ms: Date.now() - st,
        note: all.length ? '' : '暂无数据快照'
      });
    }
  }
  if (route) {
    /* 全局融合：跨范围按相关度重排后统一编号（去重按 范围|标题） */
    const seen = new Set();
    pool.sort(function (a, b) { return b.s - a.s; });
    for (const x of pool) {
      const k = x.d.scope + '|' + x.d.title;
      if (seen.has(k)) continue;
      seen.add(k);
      take(x.d, snippetOf(x.d, toks), x.extra || null);
    }
    for (let i = 0; i < scopeStats.length; i++) scopeStats[i].cited = citedBy[scopeStats[i].scope] || 0;
  }
  return { citations, scopeStats, query, ms: Date.now() - t0 };
}

function meta() {
  return SCOPES.map(s => ({ id: s.id, label: s.label, desc: s.desc, page: s.page, network: s.network === true }));
}

module.exports = {
  SCOPES, SCOPE_MAP, meta, normalizeScopes, retrieve, retrieveQuery: retrievalQuery,
  tokensOf, queryTokens, aliasTokens, mergeTokens, rank, scoreDocs, snippetOf, docsFor,
  readJson, readGlobals, wan
};
