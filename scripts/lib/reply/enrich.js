'use strict';
/*
 * Open Workbench · 待回复上下文增强（2026-10-19）：客户画像 + 客户组织架构 + 本体找人 + 产品知识库检索
 *
 * 目标（用户需求）：AI 拟稿前按会话自动关联「产品上下文 & 客户数据」；知识库没有产品数据时，
 * 依据本体知识图谱给出「该找谁」，供生成侧建议在群里 @ 对方。
 *
 * 隐私口径（2026-10-19 用户拍板，红线不放宽）：
 *   · 全部输入只取自落盘白名单字段（会话名 convName / 客户键 custKeys / 本体图 / 画像快照），
 *     **聊天正文永远不进查询词、不进任何检索**——正文仍在 suggest.js 的内存线程里，与这里无交集；
 *   · kb 联邦检索默认整体关停（config replyAi.context.kb.enabled=false），设置页逐源手动开；
 *     打开后查询词只含客户名/产品机会名/会话名，经所选源的云通道出本机——这是用户显式授权的暴露面；
 *   · 检索到的片段只拼进 prompt 送本机 QoderCLI，不落盘、不进日志（与建议正文同口径）；
 *   · 本模块不改候选文件：所有产物只在内存里，ITEM_FIELDS 白名单不动。
 *
 * 数据源（全部本机已快照，零新增凭据）：
 *   · data/cust_profiles.js   鲲鹏 CRM + 企典 + devata 客户池画像（refresh 生成，window.__CUST_PROFILES__）
 *   · data/cust_org.json      客户组织架构（页面粘贴 JSON/CSV 导入，仓库外）
 *   · data/ontology_effective.json（回落 ontology_graph.json）本体生效图：customer↛person 经
 *     manages(person→customer)、group bindsCustomer + person memberOf/activeIn、collaborates 三条链路找人；
 *     hasOpportunity 取产品机会名做 kb 查询词与「产品数据存在性」判定。
 *     custKeys 为空时按会话 id/会话名对本体做精确/唯一匹配兜底（fallbackCustomerIds）。
 */
const fs = require('fs');
const path = require('path');

const DEF = Object.freeze({
  maxKbHits: 3,          /* 知识库片段上限：拟稿是辅助，不是文档阅读器 */
  kbSnippetChars: 300,   /* 每条片段截断 */
  maxChars: 1600,        /* 增强段总字符预算：prompt 主体留给对话线程 */
  maxWho: 3,             /* 可求助人员上限 */
  maxOrgRows: 8          /* 组织架构行上限 */
});
const KB_TIMEOUT_MS = 30000;

function readJson(fp) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; } }
function clip(s, n) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

/* ---------------- JS 快照解析（window.__X__ = {...}; 单行赋值，与 data/ 其余快照同构） ---------------- */
function snapshotVar(fp, varName) {
  let text = '';
  try { text = fs.readFileSync(fp, 'utf8'); } catch (e) { return null; }
  const re = new RegExp('^\\s*window\\.' + varName + '\\s*=\\s*(.+?)\\s*;\\s*$', 'm');
  const m = re.exec(text);
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch (e) { return null; }
}

/* ---------------- 客户画像 ---------------- */
function fmtWan(n) {
  const v = Number(n);
  if (!isFinite(v)) return '';
  if (Math.abs(v) >= 10000) return (v / 10000).toFixed(v % 10000 ? 1 : 0) + '万';
  return String(Math.round(v));
}
function profileText(root, custKeys) {
  const keys = (custKeys || []).filter(Boolean).slice(0, 8);
  if (!keys.length) return { text: '', hit: false };
  const doc = snapshotVar(path.join(root, 'data', 'cust_profiles.js'), '__CUST_PROFILES__');
  if (!doc || typeof doc !== 'object') return { text: '', hit: false };
  const lines = [];
  for (const k of keys) {
    const p = doc[k];
    if (!p || typeof p !== 'object') continue;
    const parts = [];
    if (p.gc) parts.push('客户分层 ' + p.gc);
    if (p.lmGaap != null) parts.push('近30天GAAP ' + fmtWan(p.lmGaap) + '元');
    if (p.gaapDRate != null && isFinite(Number(p.gaapDRate))) parts.push('日环比 ' + Math.round(Number(p.gaapDRate) * 100) + '%');
    if (p.biz) parts.push('行业 ' + p.biz);
    if (p.area) parts.push('区域 ' + String(p.area).replace(/\//g, '·'));
    const v = p.value || {};
    if (v.layerLabel) parts.push('价值标签 ' + v.layerLabel);
    if (v.finRound) parts.push('融资轮次 ' + v.finRound);
    const hr = p.hr || {};
    if (hr.compStaff) parts.push('规模约 ' + hr.compStaff + '人');
    if (Array.isArray(hr.keyRecruit) && hr.keyRecruit.length) parts.push('热招 ' + hr.keyRecruit.slice(0, 3).join('/'));
    if (!parts.length) continue;
    lines.push('客户「' + k + '」：' + parts.join('，'));
  }
  return { text: lines.join('\n'), hit: lines.length > 0 };
}

/* ---------------- 客户组织架构（data/cust_org.json，导入产物） ---------------- */
function orgText(root, custKeys) {
  const keys = (custKeys || []).filter(Boolean).slice(0, 8);
  if (!keys.length) return { text: '', hit: false };
  const doc = readJson(path.join(root, 'data', 'cust_org.json'));
  const map = (doc && doc.customers) || {};
  const lines = [];
  for (const k of keys) {
    const c = map[k];
    if (!c || !Array.isArray(c.items) || !c.items.length) continue;
    const rows = c.items.slice(0, DEF.maxOrgRows).map(function (r) {
      return [r.dept, r.name, r.title].filter(Boolean).join('·');
    }).filter(Boolean);
    if (!rows.length) continue;
    lines.push('「' + k + '」组织架构：' + rows.join('；') + (c.items.length > DEF.maxOrgRows ? '（等 ' + c.items.length + ' 人）' : ''));
  }
  return { text: lines.join('\n'), hit: lines.length > 0 };
}

/* ---------------- 本体找人 + 产品机会名 ----------------
 * 图结构（2026-10 实测）：customer 入边 manages(person→customer)/bindsCustomer(group→customer,custKey)/touched；
 * 出边 hasOpportunity(customer→opportunity)。person 经 memberOf/activeIn 挂到 group。
 * 「我」自己与 AI 无需求助，role==='me' 的剔除。 */
function customerIdsOf(g, custKeys) {
  const keys = (custKeys || []).filter(Boolean);
  if (!keys.length || !g) return new Map();
  const objs = g.objects || {};
  const links = g.links || [];
  const out = new Map();   /* customerId -> {custKey} */
  const hit = (id, key) => { if (!out.has(id)) out.set(id, { custKey: key }); };
  for (const l of links) {
    if (l.type !== 'bindsCustomer' || !l.to) continue;
    const lk = String(l.custKey || '');
    for (const k of keys) {
      if ((lk && lk.indexOf(k) >= 0) || String(l.to).indexOf(k) >= 0) { hit(l.to, k); break; }
    }
  }
  for (const o of Object.values(objs)) {
    if (o.type !== 'customer') continue;
    const hay = [o.name || '', ...(o.aliases || []), String(o.profileKey || ''), String(o.ecid || '')];
    for (const k of keys) {
      if (hay.some(h => h && String(h) === k || (h && String(h).indexOf(k) >= 0))) { hit(o.id, k); break; }
    }
  }
  return out;
}
function ontologyOf(root) {
  const eff = readJson(path.join(root, 'data', 'ontology_effective.json'));
  if (eff && eff.objects) return eff;
  return readJson(path.join(root, 'data', 'ontology_graph.json'));
}
/* custKeys 派生不出客户时的兜底（2026-10-19 实测：钉钉群没进客户快照时 custKeys 常为空，
 * 本体找人整链静默落空——恰是「没产品数据就查本体找谁」要覆盖的场景）。只走两条不猜的匹配：
 *   ① 会话 id 精确命中本体群对象，取其已有人工 bindsCustomer 绑定边；
 *   ② 会话名分词（≥4 字，排除「阿里云」这类短噪声）唯一命中某个本体客户名——
 *     命中多个宁可放弃，@错人比找不到人糟。画像/组织架构不走这条（快照键是短名，
 *     与本体客户名对不上），仍只认 custKeys。 */
function nameTokensOf(s) {
  return String(s || '').split(/[^\u4e00-\u9fa5A-Za-z0-9]+/).filter(t => t.length >= 4);
}
function fallbackCustomerIds(g, item) {
  const out = new Map();
  if (!g || !g.objects) return out;
  const objs = g.objects, links = g.links || [];
  const convId = String((item && item.convId) || '');
  if (convId) {
    for (const gid of ['group:dt:' + convId, 'group:wx:' + convId]) {
      if (!objs[gid]) continue;
      for (const l of links) {
        if (l.type === 'bindsCustomer' && l.from === gid && l.to && objs[l.to]) out.set(l.to, { custKey: '' });
      }
    }
  }
  if (!out.size) {
    const toks = nameTokensOf((item && (item.convName || item.conv)) || '');
    if (toks.length) {
      const hits = new Map();
      for (const o of Object.values(objs)) {
        if (o.type !== 'customer' || !o.name) continue;
        for (const t of toks) {
          if (String(o.name).indexOf(t) >= 0) { hits.set(o.id, t); break; }
        }
      }
      if (hits.size === 1) {
        const [id, t] = hits.entries().next().value;
        out.set(id, { custKey: t });
      }
    }
  }
  return out;
}
/* 返回 { who:[{name, via, detail}], opportunities:[名], hit:bool } */
function whoAndProducts(root, custKeys, item) {
  const g = ontologyOf(root);
  const empty = { who: [], opportunities: [], hit: false };
  if (!g || !g.objects) return empty;
  let custMap = customerIdsOf(g, custKeys);
  if (!custMap.size && item) custMap = fallbackCustomerIds(g, item);
  if (!custMap.size) return empty;
  const objs = g.objects, links = g.links || [];
  const opportunities = [];
  const whoById = new Map();   /* personId -> {name, via, detail} */
  const rank = { manages: 0, ownsCustomer: 1, member: 2, collaborates: 3 };
  const addWho = function (pid, via, detail) {
    const p = objs[pid];
    if (!p || p.type !== 'person' || p.role === 'me') return;
    const name = String(p.name || '').trim();
    if (!name) return;
    const prev = whoById.get(pid);
    if (!prev || rank[via] < rank[prev.via]) whoById.set(pid, { name: name, via: via, detail: detail || p.job || '' });
  };
  for (const cId of custMap.keys()) {
    const key = (custMap.get(cId) || {}).custKey || '';
    for (const l of links) {
      if (l.to !== cId) continue;
      if (l.type === 'manages') addWho(l.from, 'manages', (objs[l.from] || {}).job || '该客户在本体的直接负责人');
      if (l.type === 'touched') addWho(l.from, 'collaborates', '近期触达过该客户');
    }
    /* 群链路：绑定该客户的群里的成员（合作人/客户侧的人都在，按来源区分口径） */
    const groupIds = links.filter(l => l.type === 'bindsCustomer' && l.to === cId).map(l => l.from);
    const memberIds = new Set();
    for (const gid of groupIds) {
      for (const l of links) {
        if ((l.type === 'memberOf' || l.type === 'activeIn') && l.to === gid) memberIds.add(l.from);
      }
    }
    for (const pid of memberIds) {
      const p = objs[pid] || {};
      addWho(pid, 'member', p.role === 'be' ? '同项目组同事' : '该客户绑定的群成员');
    }
    /* collaborates：与我协作且触过该客户群的人 */
    for (const gid of groupIds) {
      for (const l of links) {
        if (l.type === 'collaborates' && (l.to === gid || l.from === gid)) {
          addWho(l.from === gid ? l.to : l.from, 'collaborates', '与我在该客户群协作');
        }
      }
    }
    for (const l of links) {
      if (l.type === 'hasOpportunity' && l.from === cId) {
        const o = objs[l.to];
        if (o && o.name) opportunities.push(String(o.name).slice(0, 60));
      }
    }
    if (key) opportunities.push(key);
  }
  const who = Array.from(whoById.values())
    .sort((a, b) => rank[a.via] - rank[b.via])
    .slice(0, DEF.maxWho);
  return { who: who, opportunities: Array.from(new Set(opportunities)).slice(0, 6), hit: who.length > 0 };
}

/* ---------------- 产品知识库检索（默认关；查询词只由白名单字段拼出） ----------------
 * kbSearch 注入点：默认 ../kb 的 search(q, only, k)；测试传 mock。 */
function queryOf(item, opportunities) {
  const name = clip((item && (item.convName || item.conv)) || '', 40)
    .replace(/^【[^】]{1,8}】/, '')      /* 「【客】」这类会话名前缀不带进检索词 */
    .replace(/[&＆＠@＃#|｜/／]+/g, ' ').trim();
  return [name].concat(opportunities || []).filter(Boolean).join(' ').slice(0, 160);
}
async function kbSearch(root, q, opts) {
  const o = opts || {};
  const cfgKb = o.kbCfg || {};
  if (!cfgKb.enabled || !Array.isArray(cfgKb.sources) || !cfgKb.sources.length) {
    return { hits: [], note: 'kb 未启用', skipped: true };
  }
  const search = o.kbSearch || require('../kb').search;
  try {
    const r = await withTimeout(Promise.resolve(search(q, cfgKb.sources, 6)), KB_TIMEOUT_MS);
    return { hits: (r && r.hits) || [], note: '', skipped: false };
  } catch (e) {
    return { hits: [], note: clip(String((e && e.message) || e), 80), skipped: false };
  }
}
function withTimeout(p, ms) {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error('超时（' + ms / 1000 + 's）')), ms); })])
    .finally(() => clearTimeout(t));
}

/* ---------------- 主入口 ----------------
 * enrich(root, item, opts) -> { text, kbHits, who, flags:{profile,org,kb,who,opp}, query }
 * text 为拼好的 <context> 段（可为空串）；调用方（suggest.js）负责把它交给提示词模板。 */
async function enrich(root, item, opts) {
  const o = opts || {};
  const cfg = Object.assign({}, DEF, o.cfg || {});
  const custKeys = (item && item.custKeys) || [];
  const prof = profileText(root, custKeys);
  const org = orgText(root, custKeys);
  const onto = whoAndProducts(root, custKeys, item);

  /* 产品数据存在性：画像/机会名/知识库命中任一即可；没有机会名时也试一次会话名本身 */
  const hasProductLead = onto.opportunities.length > 0;
  const q = queryOf(item, onto.opportunities);
  const kb = await kbSearch(root, q, { kbCfg: cfg.kb, kbSearch: o.kbSearch });

  const kbLines = (kb.hits || []).slice(0, cfg.maxKbHits).map(function (h, i) {
    return (i + 1) + '.「' + clip(h.title || h.key || '', 60) + '」（' + clip(h.sourceName || h.sourceId || '', 20) + '）：'
      + clip(h.snippet || '', cfg.kbSnippetChars);
  });

  const whoLines = onto.who.map(function (w) {
    return w.name + '（' + w.detail + '）';
  });

  const sections = [];
  if (prof.text) sections.push('[客户画像·本机快照]\n' + prof.text);
  if (org.text) sections.push('[客户组织架构·人工导入]\n' + org.text);
  if (kbLines.length) sections.push('[产品知识库片段·外部文档，只可引用不可尽信]\n' + kbLines.join('\n'));
  if (whoLines.length) sections.push('[可求助人员·来自本体知识图谱]\n' + whoLines.join('；'));

  let text = sections.join('\n\n');
  if (text.length > cfg.maxChars) text = text.slice(0, cfg.maxChars);

  return {
    text: text,
    kbHits: (kb.hits || []).slice(0, cfg.maxKbHits).map(h => ({ title: clip(h.title || '', 80), source: clip(h.sourceName || '', 24) })),
    who: onto.who,
    query: q,
    flags: {
      profile: prof.hit, org: org.hit,
      kb: kbLines.length > 0, kbSkipped: !!kb.skipped, kbNote: kb.note,
      who: onto.hit, opp: hasProductLead
    }
  };
}

module.exports = {
  enrich, profileText, orgText, whoAndProducts, customerIdsOf, fallbackCustomerIds, nameTokensOf, queryOf, snapshotVar, kbSearch,
  DEF, withTimeout
};
