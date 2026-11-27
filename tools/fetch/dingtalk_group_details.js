#!/usr/bin/env node
'use strict';
/*
 * Open Workbench · 客户钉群明细边车（客户经营卡「客户群聊」数据源）
 *
 * 口径：覆盖 data/dingtalk.json 中已关联客户的群（custKeys 非空），外加三类补齐——
 * tools/lifecycle.json 里 ops.groups 配置但群目录未自动匹配到客户的群（按群名补 cust）、
 * 群名带客户简称（去地域前缀与公司/行业后缀，如 示例客户丙动力→示例客户丙、上海示例客户戊→示例客户戊）但台账未关联的群、
 * 以及 tools/dingtalk_watch.json extraKeywords 里的品牌别名（如 示例现代→山东示例客户壬）。
 * 群名可能同时命中多个客户，按最长别名归属，避免「示例客户丙雷沃」的群挂到「示例客户丙动力」。
 * 每群落四类明细：
 *   类型   groupType（INTERNAL_GROUP / NEW_EXTERNAL_GROUP / OLD_EXTERNAL_GROUP / NORMAL_GROUP /
 *          UNKNOWN_TYPE）→ internal / external / normal / unknown；缺类型时退回群名前缀【内】/【客】。
 *   成员   dws chat group members（群主优先），只落展示名与角色，不落任何 ID。
 *   时间   dws chat message list --direction older --limit 1 取最新一条消息的 createTime，
 *          只落时间戳，不落消息内容。
 *   深链   aisearch enterprise --types im 按群名搜消息，结果项 openConversationId 精确对回，
 *          从 applink url 取数值 cid 拼 dingtalk://dingtalkclient/page/conversation?cid=<数字>；
 *          群名有重名或索引无消息时宁可不给链，页面降级为纯文本。
 *
 * 缓存：成员 7 天（群人数变化立即失效）；深链命中永久复用，未命中 3 天后重试；最新消息时间 3 小时。
 * 预算：单轮成员最多 maxMembers 个、深链最多 maxLinks 个、最新消息最多 maxLastMsgs 个（按最近活跃降序），
 *       并发默认 4。
 * 隐私：仅群元数据 / 成员展示名 / 时间戳 / 深链，不含消息正文与任何钉钉 ID；产物 gitignore、0600。
 *
 * 手动跑一轮：node tools/fetch/dingtalk_group_details.js --once
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const dt = require('./fetch_dingtalk.js');

const ROOT = path.resolve(__dirname, '..', '..');
const VERSION = 1;
const DEFAULTS = Object.freeze({
  dataDir: path.join(ROOT, 'data'),
  maxMembers: 240,        /* 单轮成员抓取上限（客户群通常 30 户 / 200 群内，一轮可补齐） */
  maxLinks: 100,          /* 单轮深链解析上限：按最近活跃降序，未轮到的下一轮继续 */
  maxLastMsgs: 400,       /* 单轮最新消息时间抓取上限（约 0.9s/群，并发 4 时一整轮约 1 分钟） */
  concurrency: 4,
  timeoutMs: 30000,
  memberCacheDays: 7,
  lastMsgCacheHours: 3,
  linkRetryDays: 3,       /* 深链未命中后的重试间隔（命中永久复用） */
  maxMemberPages: 4,
  publishMembers: 60,     /* 每群发布成员上限（大群只留前 60，memberTotal 记真实人数） */
  opsConfig: path.join(ROOT, 'tools', 'lifecycle.json')
});

const DAY_MS = 86400000;

function atomicWrite(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (e2) { /* 已清 */ }
    throw e;
  }
}
function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; } }
function paths(dataDir) {
  return {
    snapshot: path.join(dataDir, 'dingtalk.json'),
    json: path.join(dataDir, 'dingtalk-group-details.json'),
    js: path.join(dataDir, 'dingtalk-group-details.js'),
    state: path.join(dataDir, 'dingtalk-group-details.state.json')
  };
}
function iso(ms) { return new Date(ms).toISOString(); }
function tsOf(v) { const n = Date.parse(v || ''); return Number.isFinite(n) ? n : 0; }
function fmtLocal(ms) {
  const d = new Date(ms), p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' '
    + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}
function applinkCidOf(url) {
  /* 与 dingtalk_today.js / 页面侧 dingtalkConvUrl 同一口径：只认 applink 的 conversation?cid=<数字> */
  const m = /applink\.dingtalk\.com\/page\/conversation\?cid=([0-9]+(?::[0-9]+)?)/.exec(String(url || ''));
  return m ? m[1] : '';
}
function convLinkOf(link) {
  const s = String(link || '');
  return /^dingtalk:\/\/dingtalkclient\/page\/(?:conversation|singleconversation)\?[a-z]+=[0-9:]+$/.test(s) ? s : '';
}
function classifyKind(groupType, name, empCount, memberCount) {
  const t = String(groupType || '').toUpperCase();
  if (t === 'INTERNAL_GROUP') return 'internal';
  if (t === 'NEW_EXTERNAL_GROUP' || t === 'OLD_EXTERNAL_GROUP' || t === 'EXTERNAL_GROUP') return 'external';
  const n = String(name || '');
  if (/^【内】/.test(n) || /内部/.test(n)) return 'internal';
  if (/^【客】|^【外】|外部/.test(n)) return 'external';
  /* NORMAL_GROUP / UNKNOWN_TYPE 的类型不可靠：外部群的成员在企业通讯录里查不到工号，
   * 内部群成员都有 memberEmpName。全员有工号 → 内部；有外部成员 → 外部（含混合群）。 */
  const total = +memberCount || 0;
  if (total > 0 && empCount != null) {
    const emp = +empCount || 0;
    if (emp === total) return 'internal';
    return 'external';
  }
  if (t === 'NORMAL_GROUP') return 'normal';
  return 'unknown';
}
function memberNameOf(it) {
  return String((it && (it.memberNick || it.memberEmpName || it.memberName)) || '').trim();
}
function memberRoleOf(it) {
  return String((it && (it.memberRoleDesc || it.memberRoleName || it.roleDesc)) || '').trim();
}
function normalizeMembers(list, limit) {
  const seen = new Set();
  const out = [];
  for (const it of list || []) {
    const id = String((it && (it.openDingtalkId || it.memberDingtalkId)) || '');
    const name = memberNameOf(it);
    if (!name) continue;
    const key = id || name;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name, role: memberRoleOf(it) });
  }
  /* 群主 / 管理员排前，其余保持接口返回顺序 */
  out.sort((a, b) => roleWeight(b.role) - roleWeight(a.role));
  return out.slice(0, Math.max(1, limit));
}
function roleWeight(role) {
  if (/群主|创建者/.test(String(role || ''))) return 3;
  if (/管理员/.test(String(role || ''))) return 2;
  return 1;
}
/* ops 配置的群 → 客户：群目录自动匹配不到的客户群按配置补齐，避免经营卡漏群 */
function loadOpsGroups(configPath) {
  const cfg = readJson(configPath);
  const list = cfg && cfg.ops && Array.isArray(cfg.ops.groups) ? cfg.ops.groups : [];
  return list.filter(x => x && x.group && x.cust).map(x => ({ group: String(x.group), cust: String(x.cust) }));
}
/* 客户简称/品牌别名：群名常只写品牌（维快 / 示例客户丙 / 示例客户戊），台账全名匹配不到时用于补关联。
 * 逐层剥离地域前缀与公司/行业后缀，如「山东维快网络科技有限公司」→ 维快网络科技 → 维快网络 → 维快；
 * 「示例客户丙动力」→ 示例客户丙；「上海示例客户戊」→ 示例客户戊。剥离后只剩通用词（重工/日报/北方）时不收，避免误挂。 */
const REGION_PREFIX = new RegExp('^(?:' + [
  '山东省', '山东', '济南市', '济南', '青岛市', '青岛', '北京市', '北京', '上海市', '上海',
  '广东省', '广东', '广州市', '广州', '深圳市', '深圳', '浙江省', '浙江', '杭州市', '杭州',
  '江苏省', '江苏', '南京市', '南京', '湖北省', '湖北', '湖南省', '湖南', '四川省', '四川',
  '河南省', '河南', '河北省', '河北', '山西省', '山西', '陕西省', '陕西', '天津市', '天津',
  '重庆市', '重庆', '中国'
].join('|') + ')');
const NAME_SUFFIX = new RegExp('(?:' + [
  '股份有限公司', '集团股份有限公司', '集团有限公司', '有限责任公司', '有限公司', '公司', '集团', '控股', '股份',
  '信息技术', '信息', '技术', '网络', '智能', '数字', '数据', '软件', '智慧', '数智', '创智',
  '科技', '健康', '医疗', '医药', '制药', '药业', '生物', '重工', '动力', '汽车', '能源', '农业',
  '新材料', '新材', '装备', '机械', '环保', '食品', '证券', '银行', '保险', '地产', '传媒', '文化',
  '教育', '电子', '电气', '通信', '系统', '工程', '实业', '投资', '发展', '服务', '互联', '平台',
  '咨询', '商贸', '物流', '建设', '零售', '电器'
].join('|') + ')$');
const GENERIC_ALIAS = new Set([
  '信息', '科技', '软件', '智能', '数据', '集团', '网络', '数字', '时代', '传媒', '文化', '教育',
  '能源', '电子', '机械', '汽车', '医药', '生物', '化工', '证券', '银行', '保险', '地产', '互联',
  '服务', '技术', '平台', '系统', '工程', '实业', '控股', '投资', '中国', '国家', '重工', '动力',
  '健康', '医疗', '制药', '药业', '智慧', '数智', '创智', '新材', '装备', '环保', '食品', '通信',
  '电气', '商贸', '物流', '建设', '零售', '电器', '北方', '南方', '东方', '西方', '日报', '周报', '月报'
]);
function aliasForms(base) {
  const s = String(base || '').replace(/[(（][^)）]*[)）]/g, '').trim();
  if (!s) return [];
  const out = [s];
  const regionless = s.replace(REGION_PREFIX, '');
  if (regionless !== s) out.push(regionless);
  for (const start of out.slice()) {
    let cur = start;
    let next = cur.replace(NAME_SUFFIX, '');
    while (next !== cur && next.length >= 2) {
      if (out.indexOf(next) < 0) out.push(next);
      cur = next;
      next = cur.replace(NAME_SUFFIX, '');
    }
  }
  /* 只剩地域名（山东 / 上海…）的候选丢弃：「示例客户庚集团有限公司」逐层去后缀会剥出「山东」，
   * 拿去匹配群名会把省内无关群全挂进来 */
  return out.filter(v => v.length >= 2 && !GENERIC_ALIAS.has(v) && v.replace(REGION_PREFIX, '') !== '');
}
function withSuffixAliases(c) {
  const alias = new Set((c && c.alias) || []);
  [c && c.short, c && c.full].forEach(base => aliasForms(base).forEach(v => alias.add(v)));
  return Object.assign({}, c, { alias: Array.from(alias).filter(v => v.length >= 2) });
}
/* watch.extraKeywords：品牌名与工商名无字面关系时人工给的别名（如 示例现代 → 山东示例客户壬），挂到该客户 */
function attachExtraAliases(customers, extraKeywords) {
  const list = (Array.isArray(customers) ? customers : []).map(withSuffixAliases);
  const byKey = new Map();
  list.forEach(c => {
    [c.short, c.full].forEach(k => { if (k) byKey.set(String(k), c); });
  });
  const rules = typeof dt.normalizeAliases === 'function' ? dt.normalizeAliases(extraKeywords) : [];
  rules.forEach(rule => {
    const target = byKey.get(rule.cust);
    if (!target) return;
    if (!target.alias) target.alias = [];
    if (target.alias.indexOf(rule.needle) < 0) target.alias.push(rule.needle);
  });
  return list;
}
function loadCustomers() {
  return attachExtraAliases(
    typeof dt.loadCustomers === 'function' ? dt.loadCustomers() : [],
    typeof dt.loadWatch === 'function' ? (dt.loadWatch() || {}).extraKeywords : []
  );
}
function normText(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[\s\u3000()（）[\]【】{}《》「」『』,，.。;；:：'"“”‘’·・\-—_\/\\|+&]/g, '');
}
/* 群名 → 客户：取最长命中别名，长名优先（「示例客户丙雷沃」的群不会被「示例客户丙」抢走）；
 * 同长才并列归属（如两个客户共用品牌时宁可在两侧都列出，也不漏群）。 */
function matchGroups(name, customers) {
  const n = normText(name);
  let best = 0;
  let bestAlias = '';
  let keys = [];
  for (const c of Array.isArray(customers) ? customers : []) {
    const key = c && (c.short || c.full);
    if (!key) continue;
    let len = 0;
    let alias = '';
    [c.short, c.full].concat((c && c.alias) || []).forEach(cand => {
      const cn = normText(cand);
      if (cn.length >= 2 && n.indexOf(cn) >= 0 && cn.length > len) { len = cn.length; alias = String(cand); }
    });
    if (!len) continue;
    if (len > best) { best = len; bestAlias = alias; keys = []; }
    if (len === best) keys.push(String(key));
  }
  return { custKeys: keys, matchedBy: keys.length ? 'alias' : '', alias: bestAlias };
}
function customerGroups(snap, opsGroups, customers) {
  const list = Array.isArray(snap && snap.groups) ? snap.groups : [];
  const byName = new Map();
  const out = [];
  for (const g of list) {
    if (!g || !g.id) continue;
    byName.set(String(g.name || ''), g);
    if ((g.custKeys || []).length) out.push(g);
  }
  const seen = new Set(out.map(g => String(g.id)));
  for (const og of opsGroups) {
    const g = byName.get(og.group);
    if (!g || !g.id || seen.has(String(g.id))) continue;
    seen.add(String(g.id));
    out.push(Object.assign({}, g, { custKeys: [og.cust], matchedBy: 'ops' }));
  }
  /* 台账只关联了近 30 天有消息的群；群名带客户简称/品牌别名的老群按别名补关联，避免经营卡漏群 */
  for (const g of list) {
    if (!g || !g.id || seen.has(String(g.id))) continue;
    const hit = matchGroups(g.name, customers);
    if (!hit.custKeys.length) continue;
    seen.add(String(g.id));
    out.push(Object.assign({}, g, { custKeys: hit.custKeys, matchedBy: hit.matchedBy, matchedAlias: hit.alias }));
  }
  return out;
}
async function pool(items, concurrency, worker) {
  let next = 0;
  const runners = Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      await worker(item);
    }
  });
  await Promise.all(runners);
}
function argOf(name, fallback) {
  const i = process.argv.indexOf('--' + name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

async function runOnce(options) {
  const opts = Object.assign({}, DEFAULTS, options || {});
  const dataDir = path.resolve(opts.dataDir);
  const p = paths(dataDir);
  const snap = readJson(p.snapshot);
  if (!snap || !Array.isArray(snap.groups)) {
    return { ok: false, status: 'error', note: '缺少 data/dingtalk.json（先跑 fetch_dingtalk.js）', stats: null };
  }
  const startedAt = Date.now();
  const now = typeof opts.now === 'function' ? opts.now() : (opts.now || startedAt);
  const call = opts.dwsCall || (args => dt.dws(args, opts.timeoutMs));
  const sleep = opts.sleep || (ms => new Promise(r => setTimeout(r, ms)));
  const opsGroups = Array.isArray(opts.opsGroups) ? opts.opsGroups : loadOpsGroups(opts.opsConfig);
  const customers = Array.isArray(opts.customers)
    ? attachExtraAliases(opts.customers, opts.extraKeywords)
    : loadCustomers();
  const groups = customerGroups(snap, opsGroups, customers);
  const oldState = readJson(p.state) || {};
  const state = {
    members: oldState.members && typeof oldState.members === 'object' ? oldState.members : {},
    links: oldState.links && typeof oldState.links === 'object' ? oldState.links : {},
    lastMsgs: oldState.lastMsgs && typeof oldState.lastMsgs === 'object' ? oldState.lastMsgs : {}
  };

  const ordered = groups.slice().sort((a, b) =>
    (+b.lastActiveAtMs || 0) - (+a.lastActiveAtMs || 0)
    || String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN'));

  const counters = {
    members: 0, links: 0, lastMsgs: 0,
    memberFailures: 0, linkFailures: 0, linkMisses: 0, lastMsgFailures: 0, lastMsgEmpty: 0
  };
  async function callOnce(args) {
    let r = null;
    try { r = await call(args); } catch (e) { r = null; }
    for (let i = 1; i < 2 && r && !r.ok && r.retryable; i++) {
      await sleep(800 * i);
      try { r = await call(args); } catch (e) { r = null; }
    }
    return r;
  }
  async function fetchMembers(g) {
    const base = ['chat', 'group', 'members', '--id', String(g.id), '--format', 'json'];
    const members = [];
    let hasMore = false;
    let cursor = '';
    let pages = 0;
    do {
      const args = cursor ? ['chat', 'group', 'members', '--id', String(g.id), '--cursor', String(cursor), '--format', 'json'] : base;
      const r = await callOnce(args);
      if (!r || !r.ok) {
        counters.memberFailures += 1;
        return;
      }
      const result = (r.json && r.json.result) || {};
      if (Array.isArray(result.list)) members.push.apply(members, result.list);
      hasMore = result.hasMore === true;
      cursor = result.nextCursor != null ? result.nextCursor : (result.cursor != null ? result.cursor : '');
      pages += 1;
    } while (hasMore && cursor && pages < opts.maxMemberPages);
    state.members[g.id] = {
      at: iso(now),
      memberTotal: hasMore ? (g.memberCount == null ? members.length : +g.memberCount) : members.length,
      empCount: members.filter(it => String((it && it.memberEmpName) || '').trim()).length,
      complete: !hasMore,
      members: normalizeMembers(members, opts.publishMembers)
    };
    counters.members += 1;
  }
  async function fetchLink(g) {
    if (!g.name || g.name === '未知') {
      state.links[g.id] = { at: iso(now), link: null };
      counters.linkMisses += 1;
      return;
    }
    const r = await callOnce(dt.buildDwsCommands({ imQuery: g.name }).imSearch);
    if (!r || !r.ok) {
      counters.linkFailures += 1;
      state.links[g.id] = { at: iso(now), link: null };
      return;
    }
    const items = Array.isArray(r.json && r.json.result) ? r.json.result : [];
    const hit = items.find(it => it && it.sourceType === 'im'
      && String(it.openConversationId || '') === String(g.id));
    const cid = hit ? applinkCidOf(hit.url) : '';
    const link = cid ? convLinkOf('dingtalk://dingtalkclient/page/conversation?cid=' + cid) : '';
    state.links[g.id] = { at: iso(now), link: link || null };
    if (link) counters.links += 1;
    else counters.linkMisses += 1;
  }
  /* 最新一条消息的 createTime：只落时间戳，不落消息正文 */
  async function fetchLastMsg(g) {
    const r = await callOnce([
      'chat', 'message', 'list', '--group', String(g.id), '--time', fmtLocal(now),
      '--direction', 'older', '--limit', '1', '--format', 'json'
    ]);
    const result = (r && r.ok && r.json && r.json.result) || {};
    const list = Array.isArray(result.messages) ? result.messages : (Array.isArray(result.list) ? result.list : []);
    const first = list[0] || null;
    const time = first ? String(first.createTime || first.create_time || '') : '';
    state.lastMsgs[g.id] = { at: iso(now), time: time || null };
    counters.lastMsgs += 1;
    if (!r || !r.ok) counters.lastMsgFailures += 1;
    else if (!time) counters.lastMsgEmpty += 1;
  }

  const memberWork = ordered.filter(g => {
    const cached = state.members[g.id];
    if (!cached || !Array.isArray(cached.members) || !cached.members.length) return true;
    /* 老缓存没有成员工号覆盖证据（empCount / complete），内外部判定会失真，按过期处理 */
    if (cached.complete === undefined || cached.empCount == null) return true;
    if (now - tsOf(cached.at) > opts.memberCacheDays * DAY_MS) return true;
    return cached.memberTotal != null && g.memberCount != null && +cached.memberTotal !== +g.memberCount;
  }).slice(0, opts.maxMembers);
  await pool(memberWork, opts.concurrency, fetchMembers);

  const linkWork = ordered.filter(g => {
    const cached = state.links[g.id];
    if (cached && cached.link) return false;
    return !cached || now - tsOf(cached.at) >= opts.linkRetryDays * DAY_MS;
  }).slice(0, opts.maxLinks);
  await pool(linkWork, opts.concurrency, fetchLink);

  const lastMsgWork = ordered.filter(g => {
    const cached = state.lastMsgs[g.id];
    return !cached || now - tsOf(cached.at) >= opts.lastMsgCacheHours * 3600000;
  }).slice(0, opts.maxLastMsgs);
  await pool(lastMsgWork, opts.concurrency, fetchLastMsg);

  /* 只保留当前客户群的状态，群目录删群后缓存自然收敛 */
  const ids = new Set(groups.map(g => String(g.id)));
  for (const k of Object.keys(state.members)) if (!ids.has(k)) delete state.members[k];
  for (const k of Object.keys(state.links)) if (!ids.has(k)) delete state.links[k];
  for (const k of Object.keys(state.lastMsgs)) if (!ids.has(k)) delete state.lastMsgs[k];

  const published = {};
  const stats = {
    customers: 0, groups: groups.length,
    internal: 0, external: 0, normal: 0, unknown: 0,
    withLink: 0, withMembers: 0, withLastMsg: 0,
    memberCalls: counters.members, linkCalls: counters.links, lastMsgCalls: counters.lastMsgs,
    memberFailures: counters.memberFailures, linkFailures: counters.linkFailures, linkMisses: counters.linkMisses,
    lastMsgFailures: counters.lastMsgFailures, lastMsgEmpty: counters.lastMsgEmpty
  };
  const customerKeys = new Set();
  groups.forEach(g => {
    const m = state.members[g.id] || {};
    const l = state.links[g.id] || {};
    const lm = state.lastMsgs[g.id] || {};
    const kind = classifyKind(
      g.groupType, g.name,
      m.complete && +m.memberTotal > 0 ? m.empCount : null,
      m.complete ? m.memberTotal : 0
    );
    (g.custKeys || []).forEach(k => customerKeys.add(k));
    if (stats[kind] != null) stats[kind] += 1;
    if (l.link) stats.withLink += 1;
    if ((m.members || []).length) stats.withMembers += 1;
    if (lm.time) stats.withLastMsg += 1;
    published[g.id] = {
      id: g.id,
      name: g.name || '',
      custKeys: (g.custKeys || []).slice(),
      kind,
      groupType: g.groupType || null,
      memberCount: g.memberCount == null ? null : +g.memberCount,
      myRole: g.myRole || '',
      link: l.link || null,
      linkAt: l.link ? (l.at || null) : null,
      members: Array.isArray(m.members) ? m.members : [],
      memberTotal: m.memberTotal == null ? null : +m.memberTotal,
      memberAt: m.at || null,
      lastActiveAt: g.lastActiveAt || null,
      lastActiveAtMs: +g.lastActiveAtMs || 0,
      lastMsgAt: lm.time || null,
      lastMsgAtMs: tsOf(lm.time),
      lastMsgAtFetchedAt: lm.at || null
    };
  });
  stats.customers = customerKeys.size;

  const failures = stats.memberFailures + stats.linkFailures + stats.lastMsgFailures;
  const got = stats.withMembers + stats.withLink + stats.withLastMsg;
  const status = failures && !got ? 'error' : failures ? 'degraded' : 'ok';
  const notes = [];
  if (stats.memberFailures) notes.push(stats.memberFailures + ' 个群成员抓取失败');
  if (stats.linkFailures) notes.push(stats.linkFailures + ' 个群深链解析失败');
  if (stats.lastMsgFailures) notes.push(stats.lastMsgFailures + ' 个群最新消息时间抓取失败');
  const note = notes.join('；');

  const payload = {
    version: VERSION,
    _fetchedAt: iso(now),
    status,
    note,
    source: 'data/dingtalk.json → dws chat group members / aisearch enterprise',
    stats,
    groups: published
  };
  fs.mkdirSync(dataDir, { recursive: true });
  atomicWrite(p.json, JSON.stringify(payload, null, 2));
  atomicWrite(p.js,
    '// Open Workbench · 客户钉群明细（npm run refresh 生成；仅群元数据/成员展示名/深链，个人数据不入仓库）\n'
    + 'window.__DT_GROUPS__ = ' + JSON.stringify(payload) + ';\n'
    + 'window.__DT_GROUPS_FETCHED_AT__ = ' + now + ';\n');
  atomicWrite(p.state, JSON.stringify({
    version: VERSION,
    updatedAt: iso(now),
    members: state.members,
    links: state.links,
    lastMsgs: state.lastMsgs
  }, null, 2));

  return { ok: status !== 'error', status, note, stats, ms: Date.now() - startedAt };
}

async function main() {
  const dataDir = path.resolve(argOf('data-dir', DEFAULTS.dataDir));
  const maxMembers = Number(argOf('max-members', DEFAULTS.maxMembers));
  const maxLinks = Number(argOf('max-links', DEFAULTS.maxLinks));
  const concurrency = Number(argOf('concurrency', DEFAULTS.concurrency));
  const r = await runOnce({
    dataDir,
    maxMembers: Number.isFinite(maxMembers) ? maxMembers : DEFAULTS.maxMembers,
    maxLinks: Number.isFinite(maxLinks) ? maxLinks : DEFAULTS.maxLinks,
    concurrency: Number.isFinite(concurrency) ? concurrency : DEFAULTS.concurrency
  });
  process.stdout.write(JSON.stringify({
    ok: r.ok, status: r.status, note: r.note || null, stats: r.stats
  }) + '\n');
  if (!r.ok) process.exitCode = 1;
}

if (require.main === module) main().catch(e => {
  process.stdout.write(JSON.stringify({ ok: false, status: 'error', note: String((e && e.message) || e).slice(0, 200) }) + '\n');
  process.exitCode = 1;
});

module.exports = {
  VERSION, DEFAULTS, paths, atomicWrite, applinkCidOf, convLinkOf, classifyKind,
  normalizeMembers, loadOpsGroups, aliasForms, withSuffixAliases, attachExtraAliases,
  loadCustomers, matchGroups, customerGroups, runOnce
};
