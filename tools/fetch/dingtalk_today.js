#!/usr/bin/env node
'use strict';
/*
 * Open Workbench · 钉钉「当日活跃会话 + 与我有关任务」聚合器（钉钉办公页实时区块的数据源）
 *
 * 列表口径（当日 = 本机时间今日 00:00 → 现在）：
 *   客户群聊 —— 按真实 CID 命中群台账 customerStatus==='matched'；台账无此 CID 时退回群名匹配
 *   客户/BTE 私聊 —— 会话名（＝对端昵称）或首条消息发言人展示名命中客户名单/别名，或命中 watch.btes
 *   @我 的会话 —— 任何会话（含内部群）只要窗口内有 @我 消息就进列表，标 partial（只纳入 @我 消息）
 * 归类在会话当日首次出现时确定（会话名 + 首条发言人名），之后不随发言人变化改判；
 * 未列入的会话不落名字与明细，只留 CID 做「其他 N 个」去重计数（口径透明，不静默丢弃）。
 *
 * 「与我有关」＝任务候选 + 未回复态：
 *   任务候选 —— 复用 tools/fetch/dingtalk_realtime_todo.js 的评分器（@我 / 强请求词 / 行动词 / 截止时间 /
 *     风险词 / 机会词 / 模型资源词 / 点名模型），分数达 taskMinScore 且 eligible 才成候选；
 *     LLM 提炼的标题走边车 data/dingtalk-tasks.ai.json（tools/fetch/dingtalk_task_ai.js 写），发布时合并。
 *   未回复 —— 会话当日最后一条消息不是「我」发的即未回复（红点）；unrepliedSinceMs 给出等待时长。
 *     「我」＝watch.me（names / openDingTalkId）优先，缺省回退当前激活用户 profile 的 realName/nick；
 *     发言人名命中 names 时把 senderOpenDingTalkId 自学习进 state.me.ids，之后按 ID 判定（群名片不失配）。
 *
 * 通道＝增量扫描而非事件推送：历史上的 dws v1.0.52（QoderWork shim）只暴露 3 个 IM 事件键，
 * 单聊/群聊订阅都必须指定对端，无法「全部」订阅；支持 all-direct/all-group 的 v1.0.62 当时未登录。
 * QoderWork shim 已升级到 v1.0.68（+listen-im 可用），但本通道仍按游标独立工作，不依赖事件推送：
 * 因此按游标（上轮成功窗口末端 − overlap）增量跑 `chat message list-all`，靠消息 ID 去重；
 * `chat message list-mentions` 走独立游标（失败不推进，@我 不漏），两通道结果并入同一 state。
 * 事件宿主恢复可用后可在同一 state 上叠加推送增量，聚合口径不变。
 *
 * 会话深链＝数值 cid 反查：钉钉客户端 scheme 只认内部数值 ID（openConversationId 直塞报
 * 「会话不存在」），可得通道有二——`aisearch enterprise --types im` 按会话名搜消息（结果项
 * openConversationId 精确对回、applink url 里取数值 cid，群聊/单聊通用），单聊再兜底
 * `aisearch person` 按姓名搜人（唯一精确同名才采信，url 即 singleconversation?uid=）；
 * 缓存进 state 跨日复用（见 resolveDeepLinks）。
 *
 * 隐私：会话级只落元数据（名称、单聊/群聊、客户键、条数、首末消息时间、发言人展示名与计数、
 * 未回复态）；**任务候选会落该条消息的脱敏短摘要**（≤ taskSummaryLimit 字，经 realtime_todo.cleanScalar
 * 去掉 token/cookie/PEM/Bearer 与 URL），非候选消息的正文一律不落；消息 ID 只在 state。
 * 产物（json / js / state / ai 边车）均 gitignore、0600。
 *
 * 手动跑一轮：node tools/fetch/dingtalk_today.js --once [--data-dir DIR]
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const dt = require('./fetch_dingtalk.js');
const rt = require('./dingtalk_realtime_todo.js');

const ROOT = path.resolve(__dirname, '..', '..');
const VERSION = 2;   /* v2：会话增未回复态与任务候选；旧 state 直接重置（当日冷启动回填重建计数） */
const DEFAULTS = Object.freeze({
  dataDir: path.join(ROOT, 'data'),
  overlapMs: 120000,      /* 相邻两轮窗口重叠，配合消息 ID 去重吃掉边界与轻微迟到 */
  maxPages: 40,           /* 单轮翻页上限；冷启动（当日全量回填）可能触顶 → 如实标 truncated */
  mentionsMaxPages: 4,    /* @我 通道翻页上限（每页 50 条，当日 @我 量级远低于全量） */
  timeoutMs: 45000,
  maxIdsPerConv: 1500,    /* 每会话保留的消息 ID 上限，超出后去重能力降级并标 idsTruncated */
  maxSendersPerConv: 50,  /* 每会话发言人计数上限（发布时只出前 N） */
  maxSendersPublished: 8,
  maxOtherCids: 500,      /* 未列入会话的 CID 计数上限；触顶后「其他 N 个」按 500+ 呈现 */
  maxTasksPerConv: 20,    /* 每会话保留的任务候选上限（超出按分数淘汰） */
  maxTasksPublished: 10,  /* 每会话发布到页面的任务候选上限 */
  maxAtMeIds: 200,        /* 每会话 @我 消息 ID 上限（只用于去重计数，不进页面） */
  taskMinScore: 3,        /* 成候选的最低分（与 realtime_todo 的 eligible 阈值同口径） */
  taskSummaryLimit: 200,  /* 任务摘要长度上限（发布与 state 同值） */
  unrepliedNotifyMin: 30, /* 未回复满该分钟数才推消息中心（每会话每日至多一次） */
  maxNotifyPerRun: 20,    /* 单轮入队上限：其余留到下一轮，冷启动回填时不刷屏 */
  notifiedLimit: 2000,    /* state.notified.ids 上限：只用于避免重复入队 outbox */
  maxDeepLinksPerRun: 6,  /* 每轮最多解析几个会话的深链（aisearch 逐会话一次，其余留到后续轮次） */
  deepLinkRetryMs: 30 * 60 * 1000, /* 深链解析失败（无命中/调用失败）后的重试退避 */
  maxDeepLinks: 1000      /* state.deepLinks 缓存条目上限（数值 ID 永久稳定，跨日复用） */
});
/* tools/dingtalk_watch.json 的 tasks.* 只认这些数值键（其余忽略，防手滑注入奇怪配置） */
const TASK_CFG_KEYS = ['taskMinScore', 'maxTasksPerConv', 'maxTasksPublished', 'maxAtMeIds',
  'unrepliedNotifyMin', 'maxNotifyPerRun', 'mentionsMaxPages', 'taskSummaryLimit'];
function taskCfgOf(watch) {
  const t = (watch && watch.tasks) || {};
  const out = {};
  for (const k of TASK_CFG_KEYS) {
    const n = Number(t[k]);
    if (t[k] != null && isFinite(n) && n >= 0) out[k] = n;
  }
  return out;
}

/* ---------------- 时间口径（本机时区，与 dws 的 "YYYY-MM-DD HH:MM:SS" 一致） ---------------- */
const pad = n => String(n).padStart(2, '0');
function fmtTime(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
function dayOf(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function dayStartMs(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}
function msgId(m) {
  const v = m && (m.openMessageId || m.messageId || m.msgId || m.id);
  return v == null ? '' : String(v);
}
function stripParen(name) { return String(name || '').replace(/[(（][^)）]*[)）]/g, '').trim(); }

/* ---------------- 落盘（原子写 0600；tmp 命名匹配 .gitignore 的 /data/dingtalk-*.tmp-*） ---------------- */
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
    json: path.join(dataDir, 'dingtalk-today.json'),
    js: path.join(dataDir, 'dingtalk-today.js'),
    state: path.join(dataDir, 'dingtalk-today.state.json'),
    aiTitles: path.join(dataDir, 'dingtalk-tasks.ai.json'),
    snapshotSource: path.join(dataDir, 'dingtalk.json')
  };
}

/* ---------------- 「我」的身份（未回复判定与 @我 判定的基准） ---------------- */
/* 优先级：watch.me.names / watch.me.openDingTalkId（个人配置，显式）→ 当前激活用户 profile 的
 * realName / nick（BUC 登录后可用）。names 命中时把 senderOpenDingTalkId 学进 state.me.ids，
 * 之后按 ID 判定——群名片与真名不一致（如「阿里云-示例用户」）也不失配。 */
function profileMeNames() {
  try {
    const p = require('../../scripts/lib/userspace.js').activeProfile();
    const u = (p && p.user) || p || {};
    return [u.realName, u.nick];
  } catch (e) { return []; }
}
function pushName(list, raw) {
  const v = stripParen(raw);
  if (v && v.length >= 2 && list.indexOf(v) < 0) list.push(v);
  return list;
}
function loadMe(options) {
  const o = options || {};
  const me = (o.watch || dt.loadWatch() || {}).me || {};
  const names = [];
  (Array.isArray(me.names) ? me.names : []).forEach(n => pushName(names, n));
  if (!names.length) profileMeNames().forEach(n => pushName(names, n));
  const ids = [];
  if (me.openDingTalkId) ids.push(String(me.openDingTalkId).slice(0, 120));
  return { names, ids, configured: !!(me.names || me.openDingTalkId) };
}
function senderIdOf(m) {
  const v = m && (m.senderOpenDingTalkId || m.senderStaffId || m.senderId);
  return v == null ? '' : String(v).slice(0, 120);
}
function nameIsMe(name, me) {
  const base = stripParen(name);
  return !!base && (me.names || []).indexOf(base) >= 0;
}
/* 严格口径：ID 命中，或去括号后的展示名与配置名完全相等（不做包含匹配，避免同姓名误判成我） */
function senderIsMe(m, me, learnedIds) {
  const id = senderIdOf(m);
  if (id && ((learnedIds || []).indexOf(id) >= 0 || (me.ids || []).indexOf(id) >= 0)) return true;
  return nameIsMe((dt.msgSender(m) || {}).name, me);
}
function learnMeId(state, m, me) {
  const id = senderIdOf(m);
  if (!id || !nameIsMe((dt.msgSender(m) || {}).name, me)) return false;
  const ids = state.me.ids;
  if (ids.indexOf(id) >= 0) return false;
  if (ids.length >= 5) return false;
  ids.push(id);
  return true;
}

/* ---------------- 任务候选文本（脱敏 + 去链接，规则评分与页面摘要共用） ---------------- */
const URL_RE = /\b(?:https?|dingtalk):\/\/[^\s\])>]+/gi;
const MD_LINK_RE = /\[([^\]]*)\]\([^)]*\)/g;
const PLACEHOLDER_RE = /\[[^\]]{0,24}\]/g;
function taskText(content) {
  /* rt.contentSummary 先做敏感值脱敏（token/cookie/PEM/Bearer/authorization）与 JSON 展开 */
  return rt.cleanScalar(String(rt.contentSummary(content) || '')
    .replace(MD_LINK_RE, '$1')
    .replace(URL_RE, ' ')
    .replace(PLACEHOLDER_RE, ' '), 400);
}
/* 规则标题：取第一个有信息量的分句，去掉开头的 @某某；LLM 提炼结果走 aiTitle，不覆盖本字段 */
function taskTitle(text) {
  const body = String(text || '').replace(/(?:^|\s)@[^\s@]{1,30}/g, ' ').replace(/\s+/g, ' ').trim();
  const clause = body.split(/[，,。；;！？!?\r\n]+/).map(s => s.trim()).filter(s => s.length >= 4)[0] || body;
  return clause.slice(0, 60) || body.slice(0, 60);
}
function taskIdOf(cid, mid) {
  return 'dtt-' + crypto.createHash('sha1').update(String(cid) + '|' + String(mid)).digest('hex').slice(0, 14);
}
function makeTask(m, conv, opts, atMe) {
  const text = taskText(m.content);
  if (text.length < 4) return null;
  const analysis = rt.scoreEvent({ valid: true, contentSummary: text, atMe: !!atMe });
  if (!analysis.eligible || analysis.score < opts.taskMinScore) return null;
  const t = dt.msgTime(m);
  return {
    id: taskIdOf(conv.id, msgId(m)),
    msgId: msgId(m),
    atMs: t,
    at: t ? fmtTime(t) : null,
    sender: String((dt.msgSender(m) || {}).name || '').slice(0, 40),
    atMe: !!analysis.atMe,
    title: taskTitle(text),
    summary: text.slice(0, opts.taskSummaryLimit),
    category: analysis.category,
    priority: analysis.priority,
    score: analysis.score,
    reasons: (analysis.reasons || []).slice(0, 6),
    dueHint: analysis.dueHint || '',
    models: (analysis.evidence && analysis.evidence.models || []).slice(0, 5),
    status: 'new'
  };
}
/* 每会话按分数（同分按时间倒序）留 maxTasksPerConv 条，淘汰低分而不是丢最新 */
function pushTask(conv, task, opts) {
  if (!task) return false;
  if ((conv.tasks || []).some(x => x.id === task.id)) return false;
  conv.tasks.push(task);
  conv.tasks.sort((a, b) => (b.score || 0) - (a.score || 0) || (b.atMs || 0) - (a.atMs || 0));
  if (conv.tasks.length > opts.maxTasksPerConv) {
    conv.tasksTruncated = true;
    conv.tasks = conv.tasks.slice(0, opts.maxTasksPerConv);
  }
  return true;
}
/* @我 通道可能后于 list-all 命中同一条消息（已被消息 ID 去重拦下）：补标已有候选的 atMe */
function markTaskAtMe(conv, mid) {
  const t = (conv.tasks || []).filter(x => x.msgId === mid)[0];
  if (!t || t.atMe) return false;
  t.atMe = true;
  if (t.reasons.indexOf('@我 +3') < 0) t.reasons.unshift('@我 +3');
  t.score = (t.score || 0) + 3;
  if (t.score >= 6) t.priority = 'high';
  else if (t.score >= 4 && t.priority !== 'high') t.priority = 'medium';
  return true;
}
/* AI 提炼标题边车：{ day, titles: { <taskId>: { title, at } } }；跨日整体作废 */
function loadAiTitles(dataDir, day) {
  const v = readJson(paths(dataDir).aiTitles);
  if (!v || v.day !== day || !v.titles || typeof v.titles !== 'object') return {};
  const out = {};
  for (const [id, item] of Object.entries(v.titles)) {
    const title = typeof item === 'string' ? item : (item && item.title);
    if (typeof title === 'string' && title.trim()) out[id] = title.trim().slice(0, 80);
  }
  return out;
}

/* ---------------- 上下文：客户名单 / BTE 名单 / 群台账 CID 索引 ---------------- */
/* 群台账来自 npm run refresh -- --only dingtalk 的快照：CID → 客户关联是权威口径，优先于群名匹配 */
function groupIndexOf(snapshot) {
  const index = new Map();
  for (const g of (snapshot && Array.isArray(snapshot.groups) ? snapshot.groups : [])) {
    if (!g || !g.id) continue;
    index.set(String(g.id), {
      name: g.name || '',
      custKeys: Array.isArray(g.custKeys) ? g.custKeys : [],
      customerStatus: g.customerStatus || 'pending'
    });
  }
  return index;
}
/* 上下文缓存：客户名单（tools/*.json，约 200KB）与群台账（data/dingtalk.json，约 330KB）
 * 只在 refresh 后变化，别每轮（默认 90s）重解析堵住桥的事件循环。
 * 失效条件＝群台账 mtime 变化（refresh 刚跑完）或超过 CTX_TTL_MS（客户名单被别的组刷新）。 */
const CTX_TTL_MS = 10 * 60 * 1000;
let CTX_CACHE = null;
function fileStamp(file) { try { return fs.statSync(file).mtimeMs; } catch (e) { return 0; } }
function loadContext(options) {
  const o = options || {};
  const dataDir = o.dataDir || DEFAULTS.dataDir;
  const snapshotFile = o.snapshotFile || paths(dataDir).snapshotSource;
  const stamp = dataDir + '|' + snapshotFile + '|' + fileStamp(snapshotFile);
  const now = Date.now();
  if (CTX_CACHE && CTX_CACHE.stamp === stamp && now - CTX_CACHE.at < CTX_TTL_MS) return CTX_CACHE.ctx;

  const watch = o.watch || dt.loadWatch();
  const snapshot = o.snapshot === undefined ? readJson(snapshotFile) : o.snapshot;
  const ctx = {
    customers: o.customers || dt.loadCustomers(),
    extraKeywords: Array.isArray(watch.extraKeywords) ? watch.extraKeywords : [],
    bteNames: (Array.isArray(watch.btes) ? watch.btes : []).map(b => String((b && b.name) || '').trim()).filter(Boolean),
    bteGroupKeywords: (Array.isArray(watch.bteGroupKeywords) && watch.bteGroupKeywords.length
      ? watch.bteGroupKeywords : ['BTE']).map(String),
    groupIndex: o.groupIndex || groupIndexOf(snapshot),
    groupLedgerAt: (snapshot && snapshot._fetchedAt) || null,
    me: o.me || loadMe({ watch })
  };
  CTX_CACHE = { stamp, at: now, ctx };
  return ctx;
}

/* ---------------- 会话归类：决定「进不进列表」与关联客户 ---------------- */
function btePersonHit(names, bteNames) {
  const hits = [];
  for (const raw of names) {
    const base = stripParen(raw);
    if (base.length < 2) continue;
    for (const n of bteNames) {
      if (!n || n.length < 2) continue;
      if (base.indexOf(n) >= 0 || n.indexOf(base) >= 0) { if (!hits.includes(n)) hits.push(n); break; }
    }
  }
  return hits;
}
function classifyConv(conv, ctx) {
  const name = conv.name || '';
  const custKeys = [];
  const push = k => { if (k && !custKeys.includes(String(k))) custKeys.push(String(k)); };

  if (conv.single) {
    /* 私聊会话名＝对端昵称；再带上当日已见发言人展示名（群名片/花名与昵称不一致时兜底） */
    dt.matchCustomersInText(name, ctx.customers, ctx.extraKeywords).forEach(push);
    for (const s of Object.keys(conv.senders || {})) {
      if (custKeys.length) break;
      dt.matchCustomersInText(s, ctx.customers, ctx.extraKeywords).forEach(push);
    }
    conv.btePersons = btePersonHit([name].concat(Object.keys(conv.senders || {})), ctx.bteNames);
    conv.bte = conv.btePersons.length > 0;
  } else {
    const ledger = ctx.groupIndex.get(conv.id);
    if (ledger && ledger.customerStatus === 'matched' && ledger.custKeys.length) ledger.custKeys.forEach(push);
    else dt.matchCustomersForGroup(name, ctx.customers).custKeys.forEach(push);
    conv.bte = ctx.bteGroupKeywords.some(k => k && name.indexOf(k) >= 0);
    conv.btePersons = [];
  }

  conv.custKeys = custKeys;
  conv.customerStatus = custKeys.length ? 'matched' : 'pending';
  /* 列表口径：群必须已关联客户；私聊命中客户或 BTE 之一即可 */
  conv.include = conv.single ? (custKeys.length > 0 || conv.bte) : custKeys.length > 0;
  return conv;
}

/* ---------------- state ---------------- */
function emptyState(day, startMs) {
  return {
    version: VERSION,
    day,
    dayStartMs: startMs,
    cursorMs: startMs,          /* 下轮 list-all 窗口起点 = cursorMs − overlapMs；扫描失败不推进 */
    cursorMentionMs: startMs,   /* @我 通道独立游标：该通道失败不推进，@我 不漏 */
    updatedAt: null,
    groupLedgerAt: null,
    me: { names: [], ids: [] },
    scan: {
      runs: 0, lastRunAt: null, lastOkAt: null, status: 'not_started', lastError: null,
      pages: 0, messages: 0, truncated: false,
      mentions: { status: 'not_started', lastError: null, pages: 0, messages: 0, promoted: 0, truncated: false },
      deepLinks: { at: null, resolved: 0, missing: 0 }
    },
    counters: { counted: 0, duplicates: 0, outOfWindow: 0, noCid: 0, otherGroups: 0, otherSingles: 0, otherCapped: false, promoted: 0 },
    notified: { ids: [] },      /* 已入队消息中心的指纹（任务 / 未回复），避免每轮重复写 outbox */
    convs: {},
    deepLinks: {},              /* openConversationId → { link, at }：客户端数值 cid 深链缓存（跨日有效） */
    otherCids: { groups: [], singles: [] },
    _sets: null                 /* 运行期：CID → Set(messageId)，只用于去重，不落盘 */
  };
}
/* ids 在 JSON 里存数组（可读、可 diff），运行期用 Set 保 O(1) 去重 */
function hydrate(state) {
  const sets = new Map();
  for (const [cid, conv] of Object.entries((state && state.convs) || {})) {
    sets.set(cid, new Set(Array.isArray(conv.ids) ? conv.ids : []));
    if (!conv.senders || typeof conv.senders !== 'object') conv.senders = {};
    if (!Array.isArray(conv.tasks)) conv.tasks = [];
  }
  if (!state.me || typeof state.me !== 'object') state.me = { names: [], ids: [] };
  if (!Array.isArray(state.me.names)) state.me.names = [];
  if (!Array.isArray(state.me.ids)) state.me.ids = [];
  if (!state.notified || !Array.isArray(state.notified.ids)) state.notified = { ids: [] };
  if (!state.scan.mentions) state.scan.mentions = emptyState(state.day, state.dayStartMs).scan.mentions;
  if (!state.scan.deepLinks) state.scan.deepLinks = emptyState(state.day, state.dayStartMs).scan.deepLinks;
  if (!state.deepLinks || typeof state.deepLinks !== 'object' || Array.isArray(state.deepLinks)) state.deepLinks = {};
  state._sets = sets;
  return state;
}
function serialized(state) {
  const out = Object.assign({}, state);
  out._sets = null;
  return out;
}
function loadState(dataDir, day, startMs) {
  const prev = readJson(paths(dataDir).state);
  /* 跨日或版本不符：当日口径整体重置（旧日数据不并入，也不保留）。
   * 深链缓存例外——数值 cid/uid 永久稳定，跨日带过来省得每天冷启动重查一轮。 */
  if (!prev || prev.version !== VERSION || prev.day !== day) {
    const fresh = emptyState(day, startMs);
    if (prev && prev.deepLinks && typeof prev.deepLinks === 'object' && !Array.isArray(prev.deepLinks)) {
      fresh.deepLinks = prev.deepLinks;
    }
    return fresh;
  }
  return prev;
}

/* ---------------- 扫描窗口规划 ---------------- */
function planScan(state, nowMs, opts) {
  const day = dayOf(nowMs);
  const start0 = dayStartMs(nowMs);
  if (state.day !== day) return { fresh: true, day, dayStartMs: start0, startMs: start0, endMs: nowMs };
  const startMs = Math.max(start0, Math.min(state.cursorMs || start0, nowMs) - opts.overlapMs);
  return { fresh: false, day, dayStartMs: start0, startMs, endMs: nowMs };
}

/* ---------------- 聚合：把一批消息并入 state ---------------- */
/* flags: { atMe: true } ＝本批来自 list-mentions（消息本身即 @我）；
 *        { viaMention: true } ＝该批允许把「未列入」会话提升进列表（只纳入 @我 消息，标 partial） */
function contentAtMe(m, me) {
  const raw = m && m.content;
  const s = typeof raw === 'string' ? raw : (raw == null ? '' : JSON.stringify(raw));
  if (!s || s.indexOf('@') < 0) return false;
  return (me.names || []).some(n => n && s.indexOf('@' + n) >= 0);
}
function applyEntries(state, entries, ctx, opts, flags) {
  const f = flags || {};
  const me = ctx.me || { names: [], ids: [] };
  const added = { counted: 0, duplicates: 0, skipped: 0, tasks: 0, atMe: 0, promoted: 0 };
  for (const m of (Array.isArray(entries) ? entries : [])) {
    if (!m || typeof m !== 'object') continue;
    const cid = String(dt.convId(m) || '');
    if (!cid) { state.counters.noCid += 1; continue; }
    const t = dt.msgTime(m);
    /* 窗口外的消息（重叠区回捞到的昨日消息）只丢不记，避免污染当日计数 */
    if (!t || t < state.dayStartMs) { state.counters.outOfWindow += 1; continue; }

    const single = m.singleChat === true || dt.isSingleConv(m);
    const senderName = String((dt.msgSender(m) || {}).name || '').trim();
    const mine = senderIsMe(m, me, state.me.ids);
    if (mine) learnMeId(state, m, me);
    const atMe = !mine && (!!f.atMe || contentAtMe(m, me));

    let conv = state.convs[cid];
    if (!conv) {
      conv = {
        id: cid, name: dt.convName(m) || m.conversationName || '', single: !!single,
        msgCount: 0, firstMsgAtMs: t, lastMsgAtMs: t, senders: {},
        ids: [], idsTruncated: false, include: false, custKeys: [], customerStatus: 'pending', bte: false, btePersons: [],
        tasks: [], tasksTruncated: false, atMeIds: [],
        myLastMsgAtMs: null, lastMsgByMe: null, lastSender: '', unrepliedSinceMs: null, unrepliedCount: 0,
        partial: false
      };
      if (senderName) conv.senders[senderName] = 1;
      classifyConv(conv, ctx);
      /* @我 即入列表（含内部群）：这是「所有会话都要有与我有关的任务清单」的口径扩展点 */
      if (!conv.include && atMe) {
        conv.include = true;
        conv.partial = !!f.viaMention;
        if (promoteOther(state, cid, !!single)) added.promoted += 1;
      }
      state._sets.set(cid, new Set());
      if (!conv.include) { countOther(state, cid, !!single, opts); added.skipped += 1; continue; }
      state.convs[cid] = conv;
    } else {
      const name = dt.convName(m) || m.conversationName || '';
      if (name && name !== conv.name) {
        conv.name = name;
        classifyConv(conv, ctx);
        if (conv.partial) conv.include = true;   /* 因 @我 提升的会话不被改名后的重判踢出列表 */
      }
    }

    const mid = msgId(m);
    const seen = state._sets.get(cid);
    if (mid && seen) {
      if (seen.has(mid)) {
        state.counters.duplicates += 1; added.duplicates += 1;
        /* 两个通道命中同一条 @我：补标已有候选，atMeIds 天然去重不重复计数 */
        if (atMe) { markTaskAtMe(conv, mid); noteAtMe(conv, mid, opts, added); }
        continue;
      }
      if (seen.size < opts.maxIdsPerConv) { seen.add(mid); conv.ids.push(mid); }
      else conv.idsTruncated = true;
    }
    conv.msgCount += 1;
    added.counted += 1;
    state.counters.counted += 1;
    if (t > conv.lastMsgAtMs) conv.lastMsgAtMs = t;
    if (t < conv.firstMsgAtMs) conv.firstMsgAtMs = t;
    if (senderName && (conv.senders[senderName] != null || Object.keys(conv.senders).length < opts.maxSendersPerConv)) {
      conv.senders[senderName] = (conv.senders[senderName] || 0) + 1;
    }

    /* 未回复态：我发言即清零；他人消息晚于我最后发言则累计（乱序到达的旧消息不误计） */
    if (mine) {
      conv.myLastMsgAtMs = Math.max(conv.myLastMsgAtMs || 0, t);
      conv.unrepliedSinceMs = null;
      conv.unrepliedCount = 0;
    } else if (conv.myLastMsgAtMs == null || t > conv.myLastMsgAtMs) {
      if (conv.unrepliedSinceMs == null || t < conv.unrepliedSinceMs) conv.unrepliedSinceMs = t;
      conv.unrepliedCount += 1;
    }
    if (t === conv.lastMsgAtMs) {
      conv.lastMsgByMe = mine;
      conv.lastSender = mine ? '' : senderName;
    }

    if (atMe) noteAtMe(conv, mid, opts, added);
    /* 自己发的消息不成任务；@我 恒 +3 分即达 taskMinScore，不会漏 */
    if (!mine && pushTask(conv, makeTask(m, conv, opts, atMe), opts)) added.tasks += 1;
  }
  return added;
}
function noteAtMe(conv, mid, opts, added) {
  if (!mid || conv.atMeIds.indexOf(mid) >= 0 || conv.atMeIds.length >= (opts.maxAtMeIds || 200)) return;
  conv.atMeIds.push(mid);
  if (added) added.atMe += 1;
}
/* @我 提升：把该 CID 从「未列入」计数里摘出来（口径透明，不让总数悄悄膨胀） */
function promoteOther(state, cid, single) {
  const bucket = single ? state.otherCids.singles : state.otherCids.groups;
  const i = bucket.indexOf(cid);
  if (i < 0) return false;
  bucket.splice(i, 1);
  if (single) state.counters.otherSingles = bucket.length;
  else state.counters.otherGroups = bucket.length;
  state.counters.promoted = (state.counters.promoted || 0) + 1;
  return true;
}
/* 未列入的会话：只记 CID（去重计数），不存名字/发言人/消息 */
function countOther(state, cid, single, opts) {
  const bucket = single ? state.otherCids.singles : state.otherCids.groups;
  if (bucket.indexOf(cid) >= 0) return;
  if (bucket.length >= opts.maxOtherCids) { state.counters.otherCapped = true; return; }
  bucket.push(cid);
  if (single) state.counters.otherSingles = bucket.length;
  else state.counters.otherGroups = bucket.length;
}

/* ---------------- 会话深链：openConversationId → 客户端数值 cid ----------------
 * 钉钉客户端 scheme 只认内部数值 ID（群聊 page/conversation?cid=<数字>；单聊同路由接受
 * cid=<uidA>:<uidB>，或 page/singleconversation?uid=<对端uid>）；openConversationId 直塞
 * 必报「会话不存在」——客户端只把它当字符串查表，不做任何解析（实测阿里钉 9.0.1）。
 * 数值 ID 的可得通道有二（均实测阿里钉 9.0.1）：AI 搜问企业内容检索（im）——按会话名搜消息，
 * 结果项 openConversationId 精确对回本校验，从 applink url 提取数值 cid（群聊纯数字、单聊 uid 对
 * 都走这条）；单聊的兜底——im 索引查不到该人时按姓名搜人（person），结果项 url 即
 * singleconversation?uid= 深链，常见姓名会命中多人，只有「唯一精确同名」才采信。
 * 数值 ID 永久稳定，结果缓存进 state 跨日复用；未命中按 deepLinkRetryMs 退避重试；单轮最多
 * maxDeepLinksPerRun 个（其余活跃会话留到后续轮次，不拖慢扫描主通道）。 */
function applinkCidOf(url) {
  const m = /applink\.dingtalk\.com\/page\/conversation\?cid=([0-9]+(?::[0-9]+)?)/.exec(String(url || ''));
  return m ? m[1] : '';
}
function aisearchImItems(json) {
  const r = json && json.result;
  return Array.isArray(r) ? r : [];
}
function personNameOf(it) {
  return String(((it && it.meta) || {}).name || (it && it.author) || '');
}
function singleLinkOf(url) {
  return /^dingtalk:\/\/dingtalkclient\/page\/singleconversation\?uid=[0-9]+$/.test(String(url || '')) ? String(url) : '';
}
/* 已发布深链的形状白名单（群 cid=<数字>[:<数字>] / 单聊 uid=<数字>），与页面侧
 * dingtalk.js 的 dingtalkConvUrl、msgcenter.js 的 dtConvUrl 同一口径：
 * 只有过了这一关的串才允许被当 href 用或附进应答。 */
function convLinkOf(link) {
  const s = String(link || '');
  return /^dingtalk:\/\/dingtalkclient\/page\/(?:conversation|singleconversation)\?[a-z]+=[0-9:]+$/.test(s) ? s : '';
}
async function resolveDeepLinks(state, o) {
  const out = { attempted: 0, resolved: 0 };
  if (o.deepLinks === false) return out;
  const call = o.dwsCall || (args => dt.dws(args, o.timeoutMs));
  const now = Date.now();
  const wanted = Object.values(state.convs || {})
    .filter(c => c.include && c.name)
    .sort((a, b) => (b.lastMsgAtMs || 0) - (a.lastMsgAtMs || 0));
  for (const conv of wanted) {
    if (out.attempted >= o.maxDeepLinksPerRun) break;
    const cached = state.deepLinks[conv.id];
    /* 已有链接的永久复用；最近失败过的按退避间隔重试 */
    if (cached && (cached.link || now - (Date.parse(cached.at || '') || 0) < o.deepLinkRetryMs)) continue;
    out.attempted += 1;
    const entry = { link: null, at: new Date(now).toISOString() };
    let res = null;
    try { res = await call(dt.buildDwsCommands({ imQuery: conv.name }).imSearch); } catch (e) { res = null; }
    if (res && res.ok) {
      const hit = aisearchImItems(res.json).find(it => it && it.sourceType === 'im'
        && String(it.openConversationId || '') === String(conv.id));
      const cid = hit ? applinkCidOf(hit.url) : '';
      if (cid) entry.link = 'dingtalk://dingtalkclient/page/conversation?cid=' + cid;
    }
    /* 单聊兜底：im 索引没有该人时按姓名搜人；多人同名不猜，宁可无链（页面降级为纯文本名） */
    if (!entry.link && conv.single) {
      let p = null;
      try { p = await call(dt.buildDwsCommands({ imQuery: conv.name }).imPerson); } catch (e) { p = null; }
      if (p && p.ok) {
        const exact = aisearchImItems(p.json).filter(it => it && it.sourceType === 'person'
          && personNameOf(it) === conv.name);
        if (exact.length === 1) entry.link = singleLinkOf(exact[0].url);
      }
    }
    if (entry.link) out.resolved += 1;
    state.deepLinks[conv.id] = entry;
  }
  const keys = Object.keys(state.deepLinks);
  if (keys.length > o.maxDeepLinks) {
    keys.map(k => [k, Date.parse((state.deepLinks[k] || {}).at || '') || 0])
      .sort((a, b) => a[1] - b[1])
      .slice(0, keys.length - o.maxDeepLinks)
      .forEach(pair => { delete state.deepLinks[pair[0]]; });
  }
  state.scan.deepLinks = {
    at: new Date(now).toISOString(),
    resolved: wanted.filter(c => (state.deepLinks[c.id] || {}).link).length,
    missing: wanted.filter(c => !(state.deepLinks[c.id] || {}).link).length
  };
  return out;
}

/* ---------------- 发布视图（页面消费的快照；不含消息 ID，CID 仅供深链） ---------------- */
function publishedTask(t, ai) {
  return {
    id: t.id,
    title: t.title,
    aiTitle: (ai && ai[t.id]) || '',
    summary: t.summary,
    category: t.category,
    priority: t.priority,
    score: t.score,
    reasons: (t.reasons || []).slice(),
    sender: t.sender,
    at: t.at,
    atMs: t.atMs,
    atMe: !!t.atMe,
    dueHint: t.dueHint || '',
    models: (t.models || []).slice()
  };
}
function view(state, opts, aiTitles) {
  const ai = aiTitles || {};
  const list = Object.values(state.convs || {}).filter(c => c.include).map(c => {
    /* 未回复＝有实据的未回复：末条不是我 且 累计计数与起始时间都在。
     * 计数为 0 或起始缺失的「末条不是我」是同秒并列（我与他人的消息同 createTime）——
     * 没有可依的等待时长，不作为未回复（消息中心侧同样以 unrepliedSinceMs 为准）。 */
    const unreplied = (c.msgCount || 0) > 0 && c.lastMsgByMe === false
      && (c.unrepliedCount || 0) > 0 && c.unrepliedSinceMs != null;
    return {
      /* id（openConversationId）是页面去重与任务展开键；钉钉客户端跳转用 link（数值 cid 深链，
       * 由 resolveDeepLinks 经 AI 搜问反查后随快照发布——openConversationId 拼链必报「会话不存在」）。
       * 去重用消息 ID 仍只留在 state，不进页面。 */
      id: c.id,
      link: ((state.deepLinks || {})[c.id] || {}).link || '',
      name: c.name || '（未知会话）',
      single: !!c.single,
      custKeys: (c.custKeys || []).slice(),
      customerStatus: c.customerStatus || 'pending',
      bte: !!c.bte,
      btePersons: (c.btePersons || []).slice(),
      msgCount: c.msgCount || 0,
      senders: Object.entries(c.senders || {})
        .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]), 'zh-CN'))
        .slice(0, opts.maxSendersPublished)
        .map(([name, count]) => ({ name, count })),
      firstMsgAt: c.firstMsgAtMs ? fmtTime(c.firstMsgAtMs) : null,
      firstMsgAtMs: c.firstMsgAtMs || null,
      lastMsgAt: c.lastMsgAtMs ? fmtTime(c.lastMsgAtMs) : null,
      lastMsgAtMs: c.lastMsgAtMs || null,
      idsTruncated: !!c.idsTruncated,
      /* 与我有关：未回复态 + 任务候选（partial＝只因 @我 进列表，只纳入 @我 消息） */
      unreplied: unreplied,
      unrepliedCount: unreplied ? (c.unrepliedCount || 0) : 0,
      unrepliedSince: unreplied && c.unrepliedSinceMs ? fmtTime(c.unrepliedSinceMs) : null,
      unrepliedSinceMs: unreplied ? (c.unrepliedSinceMs || null) : null,
      myLastMsgAt: c.myLastMsgAtMs ? fmtTime(c.myLastMsgAtMs) : null,
      lastSender: c.lastSender || '',
      atMeCount: (c.atMeIds || []).length,
      partial: !!c.partial,
      tasksTruncated: !!c.tasksTruncated,
      tasks: (c.tasks || []).slice(0, opts.maxTasksPublished).map(t => publishedTask(t, ai))
    };
  }).sort((a, b) => (b.lastMsgAtMs || 0) - (a.lastMsgAtMs || 0)
    || String(a.name).localeCompare(String(b.name), 'zh-CN'));

  const groups = list.filter(c => !c.single);
  const singles = list.filter(c => c.single);
  const unreplied = list.filter(c => c.unreplied);
  const allTasks = list.reduce((acc, c) => acc.concat(c.tasks), []);
  return {
    version: VERSION,
    day: state.day,
    updatedAt: state.updatedAt,
    me: { names: (state.me.names || []).slice(), idsLearned: (state.me.ids || []).length },
    source: {
      kind: 'dws chat message list-all + list-mentions（当日增量扫描）',
      cadence: '桥内定时轮询（非事件推送）',
      coveredFrom: state.dayStartMs ? fmtTime(state.dayStartMs) : null,
      coveredTo: state.cursorMs ? fmtTime(state.cursorMs) : null,
      overlapSec: Math.round(opts.overlapMs / 1000),
      maxPages: opts.maxPages,
      taskMinScore: opts.taskMinScore,
      unrepliedNotifyMin: opts.unrepliedNotifyMin,
      groupLedgerAt: state.groupLedgerAt || null
    },
    scan: Object.assign({}, state.scan),
    stats: {
      conversations: list.length,
      groups: groups.length,
      singles: singles.length,
      customers: new Set(list.reduce((acc, c) => acc.concat(c.custKeys), [])).size,
      messages: list.reduce((n, c) => n + (c.msgCount || 0), 0),
      bteSingles: singles.filter(c => c.bte).length,
      partialConvs: list.filter(c => c.partial).length,
      atMeConvs: list.filter(c => c.atMeCount > 0).length,
      atMe: list.reduce((n, c) => n + (c.atMeCount || 0), 0),
      unreplied: unreplied.length,
      unrepliedGroups: unreplied.filter(c => !c.single).length,
      unrepliedSingles: unreplied.filter(c => c.single).length,
      tasks: allTasks.length,
      tasksHigh: allTasks.filter(t => t.priority === 'high').length,
      tasksMedium: allTasks.filter(t => t.priority === 'medium').length,
      tasksTruncated: list.some(c => c.tasksTruncated),
      otherGroups: state.counters.otherGroups || 0,
      otherSingles: state.counters.otherSingles || 0,
      otherCapped: !!state.counters.otherCapped,
      promoted: state.counters.promoted || 0,
      duplicates: state.counters.duplicates || 0
    },
    conversations: list
  };
}

/* ---------------- 消息中心推送（生产者侧只出指纹与文案，入队由调用方注入） ---------------- */
/* 指纹：任务＝dt-task-<taskId>（天然幂等）；未回复＝dt-unreplied-<sha1(cid) 前 12 位>-<日期>
 * （每会话每日至多一次；CID 不原文进消息中心，与页面暴露级别解耦）。 */
function convFingerprint(cid) {
  return crypto.createHash('sha1').update(String(cid)).digest('hex').slice(0, 12);
}
/* 消息中心「打开」直落阿里钉会话：深链（数值 cid）不写进收件箱，只在桥应答时按通知 id 现查
 * （与 /reply/candidates 附深链同口径，能不落盘就不落）。通知 id 由本模块发出，反推规则也只能住这儿：
 * 任务 id 只在当日快照里反查得到；未回复是 sha1(cid) 指纹，靠 state.deepLinks 跨日命中（数值 cid 永久稳定）。
 * dingtalk_realtime_todo 那一族（dt-<sha256(dedupeKey)>）反查不了——公开快照不带 conversationId，仍退回页面链接。 */
const UNREPLIED_ID_RE = /^dt-unreplied-([0-9a-f]{12})-\d{4}-\d{2}-\d{2}$/;
function notifyLinkIndex(dataDir) {
  const p = paths(dataDir);
  /* by*Conv 与 by* 分开登记：深链可能没解析出来（仍要能用 convId 把通知关联回待回复候选） */
  const idx = { byId: {}, byFp: {}, byIdConv: {}, byFpConv: {} };
  const snap = readJson(p.json);
  const day = String((snap && snap.day) || '');
  for (const c of ((snap && snap.conversations) || [])) {
    if (!c || !c.id) continue;
    const link = convLinkOf(c.link);
    const convId = String(c.id);
    const fp = convFingerprint(convId);
    idx.byFpConv[fp] = convId;
    if (day) idx.byIdConv['dt-unreplied-' + fp + '-' + day] = convId;
    for (const t of (c.tasks || [])) if (t && t.id) idx.byIdConv['dt-task-' + t.id] = convId;
    if (!link) continue;
    idx.byFp[fp] = link;
    if (day) idx.byId['dt-unreplied-' + fp + '-' + day] = link;
    for (const t of (c.tasks || [])) if (t && t.id) idx.byId['dt-task-' + t.id] = link;
  }
  const st = readJson(p.state);
  const deep = st && st.deepLinks && typeof st.deepLinks === 'object' && !Array.isArray(st.deepLinks) ? st.deepLinks : {};
  for (const cid of Object.keys(deep)) {
    const link = convLinkOf((deep[cid] || {}).link);
    if (!link) continue;
    const fp = convFingerprint(cid);
    if (!idx.byFp[fp]) idx.byFp[fp] = link;
    if (!idx.byFpConv[fp]) idx.byFpConv[fp] = String(cid);
  }
  return idx;
}
function notifyLinkOf(idx, notifyId) {
  const id = String(notifyId || '');
  if (!idx || !id) return '';
  if (idx.byId[id]) return idx.byId[id];
  const m = UNREPLIED_ID_RE.exec(id);
  return (m && idx.byFp[m[1]]) || '';
}
/* 通知 id → 会话 id（与深链同一套反查规则；用于消息明细把条目关联回待回复候选）。
 * convId 只在桥应答里出现，不写进收件箱。 */
function notifyConvOf(idx, notifyId) {
  const id = String(notifyId || '');
  if (!idx || !id) return '';
  if (idx.byIdConv && idx.byIdConv[id]) return idx.byIdConv[id];
  const m = UNREPLIED_ID_RE.exec(id);
  return (m && idx.byFpConv && idx.byFpConv[m[1]]) || '';
}
const PRIORITY_ORDER = { high: 3, medium: 2, low: 1 };
function pendingNotifications(state, v, opts, nowMs) {
  const out = [];
  const notified = new Set((state.notified && state.notified.ids) || []);
  const now = Number(nowMs) || Date.now();
  const minMs = Math.max(0, Number(opts.unrepliedNotifyMin) || 0) * 60000;
  for (const c of (v.conversations || [])) {
    for (const t of (c.tasks || [])) {
      const id = 'dt-task-' + t.id;
      if (notified.has(id)) continue;
      out.push({
        id, kind: 'dingtalk', priority: t.priority, atMs: t.atMs || now,
        title: (t.priority === 'high' ? '【高优先】' : '') + (t.aiTitle || t.title),
        summary: [
          c.name ? '会话：' + c.name : '',
          t.sender ? '发起人：' + t.sender : '',
          (t.reasons || []).length ? '判定：' + t.reasons.join('、') : ''
        ].filter(Boolean).join(' · '),
        source: '钉钉·与我有关', link: 'dingtalk.html',
        at: new Date(t.atMs || now).toISOString()
      });
    }
    if (!c.unreplied || !c.unrepliedSinceMs) continue;
    if (now - c.unrepliedSinceMs < minMs) continue;
    const id = 'dt-unreplied-' + convFingerprint(c.id) + '-' + v.day;
    if (notified.has(id)) continue;
    out.push({
      id, kind: 'dingtalk',
      /* 客户/BTE 相关会话的未回复比「仅 @我 的内部会话」更该被看到 */
      priority: (c.custKeys || []).length || c.bte ? 'medium' : 'low',
      atMs: now,
      title: '待回复：' + c.name,
      summary: [
        (c.unrepliedCount || 0) + ' 条待回复',
        '等待 ' + Math.max(1, Math.round((now - c.unrepliedSinceMs) / 60000)) + ' 分钟',
        c.lastSender ? '最近发言人：' + c.lastSender : '',
        (c.custKeys || []).length ? '客户：' + c.custKeys.join('、') : ''
      ].filter(Boolean).join(' · '),
      source: '钉钉·未回复', link: 'dingtalk.html',
      at: new Date(now).toISOString()
    });
  }
  /* 高优先与新消息先走；每轮只入队 maxNotifyPerRun 条，其余留到下一轮（90s）自然消化，
   * 既不刷屏也不静默丢弃（冷启动整日回填时可能几十条待推）。 */
  return out.sort((a, b) => (PRIORITY_ORDER[b.priority] || 0) - (PRIORITY_ORDER[a.priority] || 0)
    || (b.atMs || 0) - (a.atMs || 0));
}
function markNotified(state, ids, limit) {
  for (const id of ids) {
    if (state.notified.ids.indexOf(id) < 0) state.notified.ids.push(id);
  }
  if (state.notified.ids.length > limit) {
    state.notified.ids = state.notified.ids.slice(-limit);
  }
  return state.notified.ids.length;
}

function persist(state, o, p, aiTitles, precomputed) {
  const v = precomputed || view(state, o, aiTitles);
  if (o.write === false) return v;
  atomicWrite(p.state, JSON.stringify(serialized(state), null, 2) + '\n');
  atomicWrite(p.json, JSON.stringify(v, null, 2) + '\n');
  atomicWrite(p.js, `window.__DINGTALK_TODAY__ = ${JSON.stringify(v, null, 2)};\n`);
  return v;
}

/* ---------------- 一轮扫描 ---------------- */
/* @我 通道：独立游标，失败不推进（list-all 成功也不掩盖 @我 漏采）；
 * 命中「未列入」会话时提升进列表并标 partial（只纳入 @我 消息，计数不是该会话全量）。 */
async function scanMentions(state, ctx, o, plan) {
  const info = state.scan.mentions;
  const startMs = Math.max(state.dayStartMs, Math.min(state.cursorMentionMs || plan.startMs, plan.endMs) - o.overlapMs);
  const args = dt.buildDwsCommands({ start: fmtTime(startMs), end: fmtTime(plan.endMs) }).mentions;
  const res = await dt.dwsPageAll(args, {
    extract: dt.extractMessageEntries,
    maxPages: o.mentionsMaxPages,
    timeoutMs: o.timeoutMs,
    tailAsExhausted: true,
    dwsCall: o.dwsMentionCall || o.dwsCall
  });
  if (!res.ok) {
    const err = res.result || {};
    info.status = 'error';
    info.lastError = String(err.message || err.code || '@我 通道扫描失败').slice(0, 200);
    return { ok: false, note: info.lastError, added: null };
  }
  const added = applyEntries(state, res.items, ctx, o, { atMe: true, viaMention: true });
  state.cursorMentionMs = plan.endMs;
  const paging = (res.result && res.result.json && res.result.json.result) || {};
  info.truncated = paging.stopReason === 'page_limit';
  info.status = info.truncated ? 'truncated' : 'ok';
  info.lastError = info.truncated ? `@我 通道翻页触顶（${o.mentionsMaxPages} 页）` : null;
  info.pages = res.pages || 0;
  info.messages = (info.messages || 0) + (Array.isArray(res.items) ? res.items.length : 0);
  info.promoted = state.counters.promoted || 0;
  return { ok: true, added, window: { start: fmtTime(startMs), end: fmtTime(plan.endMs) } };
}

async function runOnce(options) {
  const injected = options || {};
  /* 任务口径的个人旋钮放 tools/dingtalk_watch.json 的 tasks.*（白名单键，数值化）；
   * 显式传入的 options（桥 config / 单测）优先级最高。 */
  const watch = injected.watch !== undefined ? injected.watch : dt.loadWatch();
  const o = Object.assign({}, DEFAULTS, taskCfgOf(watch), injected);
  o.watch = watch;
  const nowMs = (o.now || (() => Date.now()))();
  const p = paths(o.dataDir);
  const ctx = o.context || loadContext(o);

  let state = hydrate(o.state || loadState(o.dataDir, dayOf(nowMs), dayStartMs(nowMs)));
  const plan = planScan(state, nowMs, o);
  if (plan.fresh) state = hydrate(emptyState(plan.day, plan.dayStartMs));
  state.groupLedgerAt = ctx.groupLedgerAt || state.groupLedgerAt || null;
  /* 「我」的身份每轮重读配置（watch.me 改了立即生效），学到的 ID 留在 state 里跨轮复用 */
  state.me.names = (ctx.me && ctx.me.names) || state.me.names || [];
  for (const id of ((ctx.me && ctx.me.ids) || [])) if (state.me.ids.indexOf(id) < 0) state.me.ids.push(id);

  state.scan.runs += 1;
  state.scan.lastRunAt = new Date(nowMs).toISOString();
  const startedAt = Date.now();
  const aiTitles = o.aiTitles !== undefined ? o.aiTitles : loadAiTitles(o.dataDir, state.day);

  const baseArgs = dt.buildDwsCommands({ start: fmtTime(plan.startMs), end: fmtTime(plan.endMs) }).messages;
  const res = await dt.dwsPageAll(baseArgs, {
    extract: dt.extractMessageEntries,
    maxPages: o.maxPages,
    timeoutMs: o.timeoutMs,
    tailAsExhausted: true,
    dwsCall: o.dwsCall
  });

  if (!res.ok) {
    /* 失败不推进游标：下一轮从同一起点重扫，当日计数不留空洞 */
    const err = res.result || {};
    state.scan.status = 'error';
    state.scan.lastError = String(err.message || err.code || '扫描失败').slice(0, 200);
    state.updatedAt = new Date(nowMs).toISOString();
    const v = persist(state, o, p, aiTitles);
    return { ok: false, note: state.scan.lastError, view: v, state, ms: Date.now() - startedAt };
  }

  const added = applyEntries(state, res.items, ctx, o);
  const paging = (res.result && res.result.json && res.result.json.result) || {};
  state.cursorMs = plan.endMs;
  state.scan.truncated = paging.stopReason === 'page_limit';
  state.scan.status = state.scan.truncated ? 'truncated' : 'ok';
  state.scan.lastError = state.scan.truncated
    ? `单轮翻页触顶（${o.maxPages} 页），窗口内更早的消息可能未纳入`
    : null;
  state.scan.lastOkAt = new Date(nowMs).toISOString();
  state.scan.pages = res.pages || 0;
  state.scan.messages = (state.scan.messages || 0) + (Array.isArray(res.items) ? res.items.length : 0);
  state.updatedAt = state.scan.lastOkAt;

  /* @我 通道降级不影响主通道：如实记状态，页面据此提示「@我 可能不全」 */
  const mention = o.mentions === false ? { ok: true, skipped: true } : await scanMentions(state, ctx, o, plan);

  /* 会话深链解析：失败不影响扫描（无链接＝页面纯文本展示会话名） */
  const deepLinks = await resolveDeepLinks(state, o);

  const v = view(state, o, aiTitles);
  const notify = typeof o.enqueue === 'function'
    ? enqueueNotifications(state, v, o, nowMs)
    : { enqueued: 0, pending: pendingNotifications(state, v, o, nowMs).length };
  persist(state, o, p, aiTitles, v);

  return {
    ok: true, view: v, state, added, mention, deepLinks, notify,
    window: { start: fmtTime(plan.startMs), end: fmtTime(plan.endMs) },
    ms: Date.now() - startedAt
  };
}

/* 入队成功才记指纹：失败的原样留在待推队列，下一轮重试（不静默丢） */
function enqueueNotifications(state, v, o, nowMs) {
  const pending = pendingNotifications(state, v, o, nowMs);
  const batch = pending.slice(0, Math.max(1, Number(o.maxNotifyPerRun) || 20));
  let enqueued = 0;
  const done = [];
  for (const item of batch) {
    const payload = { id: item.id, kind: item.kind, title: item.title, summary: item.summary,
      source: item.source, link: item.link, at: item.at };
    let r = null;
    try { r = o.enqueue(payload); } catch (e) { r = { ok: false, note: String((e && e.message) || e).slice(0, 120) }; }
    if (r && r.ok) { done.push(item.id); enqueued += 1; }
  }
  markNotified(state, done, o.notifiedLimit);
  return { enqueued, failed: batch.length - enqueued, pending: pending.length - enqueued };
}

/* ---------------- CLI ---------------- */
function argOf(name, fallback) {
  const i = process.argv.indexOf('--' + name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
/* 手动一轮也走消息中心：直接写 outbox（桥每 10s 收件），--no-notify 可关 */
function cliEnqueue() {
  if (process.argv.includes('--no-notify')) return undefined;
  try {
    const notify = require('../../scripts/lib/notify');
    return payload => notify.enqueue(ROOT, payload);
  } catch (e) { return undefined; }
}
async function main() {
  const dataDir = path.resolve(argOf('data-dir', DEFAULTS.dataDir));
  const r = await runOnce({
    dataDir,
    mentions: !process.argv.includes('--no-mentions'),
    enqueue: cliEnqueue()
  });
  const s = r.view.stats;
  process.stdout.write(JSON.stringify({
    ok: r.ok, day: r.view.day, status: r.view.scan.status, note: r.note || null,
    mentions: r.view.scan.mentions ? { status: r.view.scan.mentions.status, note: r.view.scan.mentions.lastError } : null,
    window: r.window || null, ms: r.ms,
    listed: s.conversations, groups: s.groups, singles: s.singles, customers: s.customers,
    messages: s.messages, otherGroups: s.otherGroups, otherSingles: s.otherSingles, promoted: s.promoted,
    unreplied: s.unreplied, tasks: s.tasks, tasksHigh: s.tasksHigh, atMe: s.atMe,
    notify: r.notify || null, duplicates: s.duplicates
  }) + '\n');
  if (!r.ok) process.exitCode = 1;
}

if (require.main === module) main().catch(e => {
  process.stdout.write(JSON.stringify({ ok: false, note: String((e && e.message) || e).slice(0, 200) }) + '\n');
  process.exitCode = 1;
});

module.exports = {
  VERSION, DEFAULTS, TASK_CFG_KEYS, paths, atomicWrite, fmtTime, dayOf, dayStartMs, msgId, stripParen,
  taskCfgOf, loadMe, profileMeNames, senderIdOf, nameIsMe, senderIsMe, learnMeId,
  taskText, taskTitle, taskIdOf, makeTask, pushTask, markTaskAtMe, contentAtMe, loadAiTitles,
  groupIndexOf, loadContext, classifyConv, btePersonHit, countOther, promoteOther, noteAtMe,
  emptyState, hydrate, serialized, loadState, planScan, applyEntries, scanMentions,
  applinkCidOf, aisearchImItems, personNameOf, singleLinkOf, convLinkOf, resolveDeepLinks,
  publishedTask, view, convFingerprint, notifyLinkIndex, notifyLinkOf, notifyConvOf,
  pendingNotifications, markNotified, enqueueNotifications,
  persist, runOnce
};
