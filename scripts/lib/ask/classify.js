'use strict';
/*
 * Open Workbench · 问答「判型层」——问题类型识别 + 数据源路由（2026-10-25）
 *
 * 用户拍板（覆盖 ask 通道既有的「七范围平摊检索」）：
 *   1. 精准区分问题类型：规则层（关键词 + 本体实体命中）先判，强信号直接出结论；
 *   2. 拿不准的走百炼决策模型 decision-model-preview（choice 题型，一次前向出类型与概率），
 *      与 reply 判定层同级显式出机项：只发问题文本（截断 maxQChars）+ 实体提示（已识别的
 *      客户/人名），JSON 走 stdin，key 只经子进程 env，不进 argv/日志/落盘；
 *   3. 判型结论驱动检索路由：主范围深取、辅范围浅取、非产品/案例类不打知识库；
 *   4. 决策层不可用（未配置/超时/出错）一律旁路到规则或 misc，绝不挡回答。
 *
 * 隐私：本文件只落判型结论（类型/置信度/耗时）进内存缓存与应答；问题原文只经内存流转。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const config = require('../config');
const { spawnBl, keyOf, blAuthStored } = require('../reply/decide');

const MODEL = 'decision-model-preview';

/* ---------------- 类型注册表 ----------------
 * primary/secondary：检索路由的主/辅范围（retrieval SCOPES 的 id）；
 * kb：true=该类型该打知识库；false=跳过（即使勾选，scopeStats 记「按类型跳过」）；null=按用户勾选；
 * criteria：决策模型 choice 题型的选项描述（与 keywords 双口径，改一处要同步另一处）；
 * answerGuide：注入生成层的问题类型侧重提示。 */
const TYPES = {
  okr: {
    label: '目标进度', primary: ['okr'], secondary: ['work'], kb: false,
    criteria: '问目标、关键结果、OKR、完成进度、风险缺口',
    keywords: [/OKR/i, /关键结果/, /\bKR\b/, /目标.*(进度|风险|缺口|完成)/, /(完成率|进度).*目标/],
    answerGuide: '先给目标与关键结果的当前进度结论，再列风险与缺口；数字来自 OKR 快照，不推算。'
  },
  product: {
    label: '产品技术', primary: ['kb', 'cases'], secondary: ['work'], kb: true,
    criteria: '问产品能力、模型/接口、技术方案、配置方法、限流、报备',
    keywords: [/限流|报备|额度|并发|RPM|TPM|QPS/i, /怎么(配|设置|开通|申请)/, /(支持吗|能不能|可以吗)/, /报错|异常|故障/, /\b(qwen|ECS|OSS|PAI|SLS|VPC|CDN|FC|GPU|Pod)\b/i, /模型|接口|部署|配置/],
    answerGuide: '产品能力与配置口径优先引阿里云官方文档片段；限流/报备给当前已报备数据与口径，没有就说缺。'
  },
  case: {
    label: '案例方案', primary: ['cases', 'kb'], secondary: ['work'], kb: true,
    criteria: '要案例、方案材料、PPT、对标做法、分享素材',
    /* 裸「方案」不进规则词：「部署方案怎么做」是 product 问法，只有索取语境（有没有/要一份）才吃「方案」 */
    keywords: [/案例|材料|PPT|ppt|对标|分享|最佳实践/, /(有没有|要一份|要个|找一份|给一份).*(案例|方案|参考)/, /参考案例/],
    answerGuide: '给可复用的案例/方案条目（客户、场景、要点），并指出材料在哪个范围可取；不编造未收录的案例。'
  },
  person: {
    label: '找人协作', primary: ['relations', 'ontology'], secondary: ['work'], kb: false,
    criteria: '找人：谁负责、找谁协作、谁对接过、谁能支持',
    keywords: [/谁(负责|对接|支持|管|做过)/, /找谁|找个人|对的人/, /(可以|能)找谁/, /协作|求助|支援/],
    answerGuide: '从协作关系与本体给人选：角色、负责域、是否已对接；区分事实与推断，给可找的人而非泛泛名单。'
  },
  worklog: {
    label: '工作台账', primary: ['work'], secondary: ['customers'], kb: false,
    criteria: '问我/我们做过什么、历史工作、日报台账、待跟进',
    keywords: [/(我|我们)[^，。？!！]{0,6}(做了|干过|干了|在忙|忙什么|忙啥)/, /待跟进|待办/, /日报|台账|周报/, /历史工作|做过什么/],
    answerGuide: '按时间线汇总工作台账与日报结论，先总量再分项；「待跟进」单列。'
  },
  customer: {
    label: '客户与商机', primary: ['customers', 'work'], secondary: ['ontology', 'relations'], kb: false,
    criteria: '问客户、商机、进展、画像、GAAP、报价、商务阶段',
    keywords: [/进展|情况怎么样|最近动态|画像|分层|GAAP|商机|PPL|报价|金额|阶段|推什么|下一步/],
    answerGuide: '先给该客户的一句话现状（分层/GAAP/最新触达），再列商机与最近工作记录；没覆盖到的客户直说快照里没有。'
  },
  misc: {
    label: '未分类', primary: [], secondary: [], kb: null,
    criteria: '其他：闲聊、日程、无关、无法归类',
    keywords: [],
    answerGuide: ''
  }
};
const TYPE_IDS = Object.keys(TYPES);
const MISC = 'misc';

const DEF = Object.freeze({
  mode: 'auto',              /* auto = bl + key + workspace 齐备即启用；on / off 强制 */
  workspaceId: '',           /* 空 = 复用 replyAi.decision.workspaceId（同一百炼业务空间） */
  model: MODEL,
  region: 'cn-beijing',
  timeoutMs: 8000,           /* 交互式问答：判型挂太久不能挡回答，超时旁路 */
  maxQChars: 300,            /* 出机的问题文本截断上限 */
  minConfidence: 0.35,       /* 决策模型置信度低于此值时视为未判中，回落 misc */
  cacheMax: 200
});

const CACHE = new Map();     /* hash(q+entities) → 判型结论；LRU；只存结论不存原文 */

function cfgOf(over) { return Object.assign({}, DEF, over || {}); }

/* ---------------- 实体探测（纯本机：本体生效图） ---------------- */
/* 客户/人物对象自带 aliases 数组（L2 归一时的确认别名），按 mtime 缓存。 */
const ENT_CACHE = new Map();
function entCachePut(key, val) {
  ENT_CACHE.set(key, { val }); /* 读写都走 {val} 包装（与 retrieval CACHE 同构），裸存会让读端拿到 undefined */
  while (ENT_CACHE.size > 8) ENT_CACHE.delete(ENT_CACHE.keys().next().value);
}
function loadEntities(root) {
  const fp = path.join(root, 'data', 'ontology_effective.json');
  let st;
  try { st = fs.statSync(fp); } catch (e) { return { customers: [], persons: [], revC: new Map(), revP: new Map() }; }
  const key = fp + ':' + st.size + ':' + st.mtimeMs;
  const hit = ENT_CACHE.get(key);
  if (hit) return hit.val;
  let doc = null;
  try { doc = JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { doc = null; }
  const customers = [], persons = [];
  const objs = doc && doc.objects && typeof doc.objects === 'object' ? doc.objects : {};
  for (const id of Object.keys(objs)) {
    const o = objs[id];
    if (!o || typeof o !== 'object') continue;
    const names = [o.name, o.fullName, ...(Array.isArray(o.aliases) ? o.aliases : [])]
      .map(x => String(x == null ? '' : x).trim()).filter(x => x.length >= 2);
    if (!names.length) continue;
    const ent = { id: String(o.id || ''), name: names[0], names };
    if (o.type === 'customer') customers.push(ent);
    else if (o.type === 'person' && o.role !== 'me') persons.push(ent);
  }
  /* 倒排索引随实体池一起缓存：token → 实体下标集合。构建端就排除通用后缀，
   * 查询端（revHit）只认 DF ≤ REV_DF_MAX 的 token——问句「示例客户甲」靠别名「中国示例客户甲」
   * 的 bigram 命中，本体只存全称也兜得住常见的二字简称。 */
  const val = { customers, persons, revC: buildRev(customers), revP: buildRev(persons) };
  entCachePut(key, val);
  return val;
}
/* 在问句里找已知实体：按名字长度降序匹配，防止短名先吃掉长名；各取前 5。
 * 实体池自带倒排索引：问句常只用简称（「示例客户甲」），而本体只存全称/长别名
 * （「示例重型汽车集团有限公司」），精确子串匹配对不上——简称经倒排低文档频命中
 * 也算实体线索；通用企业后缀 bigram（公司/集团/数据…）出机前直接排除防误报。 */
const GENERIC_TOKENS = new Set(['中国', '公司', '集团', '有限', '股份', '控股', '银行', '大学', '学院', '医院',
  '中心', '科技', '技术', '智能', '数据', '信息', '服务', '网络', '系统', '平台', '汽车', '工业', '国际', '能源']);
const REV_DF_MAX = 3; /* token 出现在 >3 个实体里就不是区分性简称 */
/* 轻量分词：拉丁/数字整词 + CJK bigram（与 retrieval.tokensOf 同口径，但不可反向依赖） */
function nameTokens(s) {
  const out = new Set();
  const str = String(s == null ? '' : s).toLowerCase();
  const latin = str.match(/[a-z0-9]{2,20}/g) || [];
  for (const w of latin) out.add(w);
  const cjk = [];
  for (const ch of str) cjk.push(/[\u4e00-\u9fff]/.test(ch) ? ch : null);
  for (let i = 0; i + 1 < cjk.length; i++) if (cjk[i] && cjk[i + 1]) out.add(cjk[i] + cjk[i + 1]);
  return out;
}
/* 倒排构建：把每个实体的全部 name/别名拆成 token，指向实体下标（Set 去重同实体多别名） */
function buildRev(list) {
  const rev = new Map();
  list.forEach((e, i) => {
    for (const n of e.names) {
      for (const t of nameTokens(n)) {
        if (GENERIC_TOKENS.has(t)) continue;
        let set = rev.get(t);
        if (!set) rev.set(t, (set = new Set()));
        set.add(i);
      }
    }
  });
  return rev;
}
function detectEntities(root, q) {
  const s = String(q == null ? '' : q);
  const pool = loadEntities(root);
  const hit = list => list
    .map(e => {
      const m = e.names.filter(n => s.indexOf(n) >= 0);
      /* names 必须随命中对象带出：aliasTokens 靠它把全部别名并入检索词 */
      return m.length ? { id: e.id, name: e.name, names: e.names, matched: m } : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.matched[0].length - a.matched[0].length)
    .slice(0, 5);
  const revHit = (list, rev) => {
    const out = [], added = new Set();
    for (const t of nameTokens(s)) {
      if (GENERIC_TOKENS.has(t)) continue;
      const set = rev && rev.get(t);
      if (!set || set.size > REV_DF_MAX) continue;
      for (const i of set) {
        const e = list[i];
        if (added.has(e.id)) continue;
        added.add(e.id);
        out.push({ id: e.id, name: e.name, names: e.names, matched: [t] });
      }
    }
    return out;
  };
  const merge = (exact, rev) => {
    const seen = new Set(exact.map(e => e.id));
    return exact.concat(rev.filter(e => !seen.has(e.id)))
      .sort((a, b) => b.matched[0].length - a.matched[0].length)
      .slice(0, 5);
  };
  const customers = merge(hit(pool.customers), revHit(pool.customers, pool.revC));
  const persons = merge(hit(pool.persons), revHit(pool.persons, pool.revP));
  return { customers, persons };
}
function entityHint(entities) {
  const parts = [];
  if (entities.customers.length) parts.push('问题中的「' + entities.customers.map(e => e.matched[0]).join('」「') + '」是已录入的客户');
  if (entities.persons.length) parts.push('「' + entities.persons.map(e => e.matched[0]).join('」「') + '」是已录入的联系人');
  return parts.join('；');
}

/* ---------------- 规则判型（零成本、不出机） ---------------- */
function classifyByRule(q, entities) {
  const s = String(q == null ? '' : q);
  /* case 在 product 前：product 的宽词 /模型|部署|配置/ 会先吃掉「大模型案例」——
   * case 的「案例/材料/PPT」是强信号，误吃 product 问法的风险已用去裸「方案」压低 */
  const order = ['okr', 'case', 'product', 'person', 'worklog'];
  for (const id of order) {
    if ((TYPES[id].keywords || []).some(re => re.test(s))) return id;
  }
  /* customer 必须实体命中 + 进展类词同时成立（防「客户案例谁写的」误判成 customer） */
  if (entities.customers.length && (TYPES.customer.keywords || []).some(re => re.test(s))) return 'customer';
  return null;
}

/* ---------------- 决策判型（choice 一次前向；出机素材只此一处组装） ---------------- */
function criteriaOf() {
  const c = {};
  for (const id of TYPE_IDS) c[id] = TYPES[id].criteria;
  return c;
}
function buildState(q, entities, max) {
  const st = { question: clipText(q, max) };
  const hint = entityHint(entities);
  if (hint) st.hint = hint;
  return st;
}
function clipText(s, n) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

function classifyByDecision(root, q, entities, opts) {
  const o = opts || {};
  const cfg = cfgOf(o.cfg);
  const eng = o.engine;
  if (!eng || !eng.ready) return Promise.resolve({ ok: false, code: 'no_engine', note: (eng && eng.note) || '判型引擎未就绪' });
  const args = ['decision', '--request-file', '-', '--workspace-id', eng.workspaceId,
    '--region', cfg.region, '--model', cfg.model, '--output', 'json',
    '--timeout', String(Math.max(2, Math.ceil(cfg.timeoutMs / 1000)))];
  if (!process.env.DASHSCOPE_BASE_URL) args.push('--base-url',
    'https://' + eng.workspaceId + '.' + cfg.region + '.maas.aliyuncs.com');
  const payload = {
    state: buildState(q, entities, cfg.maxQChars),
    questions: {
      qtype: {
        type: 'choice',
        instructions: '判断这条工作台问句属于哪一类，只从给定选项中选最贴切的一类',
        criteria: criteriaOf()
      }
    }
  };
  const run = typeof o.run === 'function' ? o.run : spawnBl;
  return run(eng.bl, args, payload, { timeoutMs: cfg.timeoutMs, key: keyOf(o) }).then(r => {
    if (!r || !r.ok) return { ok: false, code: (r && r.code) || 'bl_error', note: (r && r.note) || '判型调用失败' };
    const a = r.data && r.data.answers && r.data.answers.qtype;
    const pick = a && typeof a.choice === 'string' ? a.choice : '';
    if (!TYPE_IDS.includes(pick)) return { ok: false, code: 'bad_response', note: '决策模型未返回有效类型', ms: r.ms || 0 };
    const conf = Number(a.confidence);
    return {
      ok: true, type: pick, confidence: isFinite(conf) ? conf : null,
      probabilities: a.probabilities && typeof a.probabilities === 'object' ? a.probabilities : null,
      model: (r.data && r.data.model) || cfg.model, ms: r.ms || 0
    };
  });
}

/* ---------------- 引擎就绪度（只回布尔，绝不回 key） ---------------- */
function engine(opts) {
  const o = opts || {};
  let cfgFull = {};
  try { cfgFull = config.load(); } catch (e) { /* 配置不可读按缺省 */ }
  const own = (cfgFull.askAi && cfgFull.askAi.classify) || {};
  const cfg = cfgOf(o.cfg || own);
  /* 空间未单独配置时复用 reply 判定层的空间（同一百炼账号） */
  const ws = String(cfg.workspaceId || '').trim()
    || String(((cfgFull.replyAi || {}).decision || {}).workspaceId || '').trim();
  const want = (cfgFull.bins && cfgFull.bins.bl) || 'bl';
  let bin = { exists: false, resolved: '' };
  try { bin = config.resolveBin(want); } catch (e) { /* 保持缺失 */ }
  const hasKey = !!keyOf(o) || blAuthStored();
  const notes = [];
  if (!bin.exists) notes.push('未安装百炼 CLI（npm i -g bailian-cli）');
  if (!hasKey) notes.push('未配置百炼 API Key（bl auth login / credctl llm-api-key / DASHSCOPE_API_KEY）');
  if (!ws) notes.push('未配置百炼业务空间 ID（ask 判型未单独配置时复用「待回复判定」的空间）');
  return {
    ready: !!bin.exists && hasKey && !!ws,
    bl: bin.exists ? bin.resolved : '', key: hasKey, workspaceId: ws,
    model: cfg.model || MODEL, note: notes.join('；')
  };
}
function enabled(cfg, eng) {
  if (String(process.env.OW_ASK_CLASSIFY || '').toLowerCase() === 'off') return false;
  const c = cfgOf(cfg);
  if (c.mode === 'off') return false;
  if (c.mode === 'on') return true;
  return !!(eng && eng.ready);
}

/* ---------------- 主流程 ---------------- */
function hashOf(q, entities) {
  const names = entities.customers.map(e => e.id).concat(entities.persons.map(e => e.id)).sort().join(',');
  return crypto.createHash('sha1').update(String(q || '').trim() + '|' + names).digest('hex').slice(0, 20);
}
function cachePut(key, val, cap) {
  CACHE.set(key, val);
  while (CACHE.size > cap) CACHE.delete(CACHE.keys().next().value);
}
/* 判型：规则强信号直出；否则决策模型；失败/未启用回落 misc。
 * 返回 {type, label, by, confidence, kb, primary, secondary, answerGuide, entities, ms}；
 * by = rule|decision|cache|fallback。结论可安全进应答与日志（无原文）。 */
async function classify(root, q, opts) {
  const o = opts || {};
  const t0 = Date.now();
  let cfgFull = {};
  try { cfgFull = config.load(); } catch (e) { /* 按缺省 */ }
  const cfg = cfgOf(o.cfg || (cfgFull.askAi && cfgFull.askAi.classify));
  const entities = o.entities || detectEntities(root, q);
  const key = hashOf(q, entities);
  const hit = CACHE.get(key);
  if (hit) return Object.assign({}, hit, { by: 'cache', entities, ms: 0 });

  const rule = classifyByRule(q, entities);
  if (rule) {
    const out = shape(rule, 'rule', 0.9, entities, 0);
    cachePut(key, out, cfg.cacheMax);
    return out;
  }
  const eng = o.engine || engine({ cfg });
  if (!enabled(cfg, eng)) {
    return shape(MISC, 'fallback', null, entities, Date.now() - t0);
  }
  try {
    const r = await classifyByDecision(root, q, entities, {
      cfg, engine: eng, run: o.run, key: o.key,
      baseUrl: o.baseUrl
    });
    if (r && r.ok && (r.confidence == null || r.confidence >= cfg.minConfidence)) {
      const out = shape(r.type, 'decision', r.confidence, entities, Date.now() - t0, r);
      cachePut(key, out, cfg.cacheMax);
      return out;
    }
    /* 低置信度或失败：不缓存（下次判型可能恢复），直接回落 misc */
    return shape(MISC, 'fallback', null, entities, Date.now() - t0, r && r.ok ? r : { note: r && r.note });
  } catch (e) {
    return shape(MISC, 'fallback', null, entities, Date.now() - t0, { note: String((e && e.message) || e).slice(0, 120) });
  }
}
function shape(type, by, confidence, entities, ms, extra) {
  const t = TYPES[type] || TYPES[MISC];
  return Object.assign({
    type, label: t.label, by, confidence,
    primary: t.primary.slice(), secondary: t.secondary.slice(),
    kb: t.kb, answerGuide: t.answerGuide,
    entities: { customers: entities.customers, persons: entities.persons },
    ms: ms || 0
  }, extra && extra.ok ? { model: extra.model, note: '' } : (extra && extra.note ? { note: String(extra.note).slice(0, 120) } : {}));
}
/* 路由视图：把判型结论换算成每个范围的取条预算与 kb 取舍（retrieval 消费） */
function routeOf(cls, scopes) {
  const c = cls || shape(MISC, 'fallback', null, { customers: [], persons: [] }, 0);
  const per = {};
  for (const id of c.primary) if (scopes.includes(id)) per[id] = 10;
  for (const id of c.secondary) if (scopes.includes(id) && !per[id]) per[id] = 3;
  for (const id of scopes) if (!per[id]) per[id] = c.type === MISC ? 5 : 2;
  return {
    type: c.type, label: c.label,
    per, kb: c.kb === true ? 'on' : (c.kb === false ? 'off' : 'auto')
  };
}

module.exports = {
  TYPES, TYPE_IDS, MISC, DEF, MODEL,
  classify, classifyByRule, classifyByDecision, detectEntities, loadEntities,
  entityHint, buildState, criteriaOf, clipText,
  engine, enabled, routeOf, hashOf
};
