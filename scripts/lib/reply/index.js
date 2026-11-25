'use strict';
/*
 * Open Workbench · 待回复候选聚合（微信 + 钉钉 → 一条统一收件流）
 *
 * 只做「谁在等我回」的判定与去重，不碰消息正文：
 *   微信  data/wechat.json 的 todos[]（@我待办，带 urgency）/ singles[].unreplied（单聊未回）/ mentions[]
 *   钉钉  data/dingtalk-today.json 的 conversations[]（unrepliedCount > 0）
 *
 * 落盘 data/reply-candidates.json —— ★不含任何消息正文★，只有会话标识、发起人显示名、时间与紧急度。
 * 正文在生成建议时由 context.js 现取、只在内存里流转，建议文本本身也只驻进程内 LRU（见 suggest.js）。
 *
 * 幂等键 fp = sha256(渠道|会话|最后消息时间|最后发言人)：同一轮对话反复扫描只算一条，
 * 「已复制 / 已忽略 / 已生成」这些状态位靠 fp 跨轮次与跨桥重启保留。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const VERSION = 1;
/* 紧急度排序（2026-10-19 用户拍板）：客户问题没人回 = urgent 置顶；
 * 已拖延（overdue）只是拖得久、对方没在等答案，沉到待回复之后，无需优先关注 */
const URGENCY_RANK = { urgent: 0, high: 1, mid: 2, overdue: 3, low: 4 };
const DEF = Object.freeze({
  maxItems: 60,             /* 收件流上限：再多也看不过来，按紧急度截断 */
  singleMaxAgeDays: 7,      /* 单聊未回超过这个天数就不算「待回复」了（早该沉底） */
  groupMaxAgeDays: 3,
  /* @我 待办的收件窗口。微信快照的 todos 是按 30 天+全量 @我 建的台账，实测本机 45 条里
   * 41 条在 100–410 天前——那是台账，不是待办。这里只收两周内还值得回一句的，
   * 更老的计入 agedOut 由页面一句话交代去处（微信页看全量），不混进收件流。 */
  todoMaxAgeDays: 14,
  dismissedTtlDays: 14      /* 「已忽略」保留多久：期间同一 fp 不再冒出来 */
});

function readJson(fp) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; } }
function atomicWrite(fp, obj) {
  try {
    fs.mkdirSync(path.dirname(fp), { recursive: true, mode: 0o700 });
    const tmp = fp + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 1), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, fp);
    return true;
  } catch (e) { return false; }
}
function sha(s, n) { return crypto.createHash('sha256').update(String(s == null ? '' : s), 'utf8').digest('hex').slice(0, n || 16); }
function candidatesFile(root) { return path.join(root || process.cwd(), 'data', 'reply-candidates.json'); }
function dayKey(ms) { const d = new Date(ms), p = n => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()); }

/* 会话指纹：对话推进（有新消息或换人发言）就变，从而让「已忽略」不会永久压住新消息 */
function fpOf(channel, convId, lastAt, lastFrom) { return sha([channel, convId, lastAt || 0, lastFrom || ''].join('|'), 24); }

function urgencyOf(o) {
  const ageDays = o.ageDays == null ? 0 : o.ageDays;
  const base = o.base || 'low';
  if (base === 'urgent' || base === 'high' || base === 'overdue') return base;
  if (o.atMe && ageDays <= 1) return 'high';
  /* 单聊拖到 5 天才算「已拖延」：3 天太激进，实测会把大半收件流染红；
   * 群里 @我 两天没回就确实过了（有人等着） */
  if (ageDays >= (o.single ? 5 : 2)) return 'overdue';
  if (base === 'mid' || o.unread) return 'mid';
  return 'low';
}

/* ---------------- 是否真的需要跟进 ----------------
 * 用户反馈的原话：提醒里「只是一些正常的问候，没有事件需要跟进的无需提醒」。
 * 判定分两层，都不花模型钱：
 *   ① 本地规则（这里）：对方最后一条是纯寒暄/收尾（短 + 命中客套式 + 无问号）→ 'no'；
 *      拿不准一律 null，按「需跟进」对待——漏提醒比多提醒代价大，规则只保守地砍明确的寒暄。
 *   ② AI 判定（suggest.js）：展开生成建议时模型回 needReply=false → 状态位 noFollow，同样不再提醒。
 * 落盘只存结论（follow / state.noFollow），消息文本不进候选文件。 */
const COURTESY_RE = /^(?:[\[（(【]?\s*(?:你好|您好|早安|早上好|下午好|晚上好|晚安|谢谢|多谢|感谢|感恩|辛苦了?|劳驾|收到|收到了|好的?|好嘞|好滴|嗯+|唔|哦+|呵+|ok|okay|k|thx|thanks|明白|明白了|了解了|知道了|懂了|节日快乐|新年好|恭喜|抱拳|玫瑰|强|赞|咖啡|爱心|握手|表情|动画表情)\s*[\]）)】!！.。,，~～❤\s]*)+$/i;
const QUESTION_RE = /[？?]/;
function followUpOf(last) {
  if (!last || !last.ok) return null;                 /* 取不到上下文：保守当需跟进 */
  const t = String(last.text || '').replace(/\s+/g, ' ').trim();
  if (!t) return null;                                /* 纯图片/表情无文本，不猜 */
  if (QUESTION_RE.test(t)) return 'yes';
  if (t.length <= 14 && COURTESY_RE.test(t)) return 'no';
  return null;
}
function isNoFollow(it) { return it.follow === 'no' || (it.state || {}).noFollow === true; }

/* 排序抽成独立函数：worker 在决策模型改写紧急度后要按同一口径重排 */
function sortItems(items) {
  items.sort(function (a, b) {
    /* rank 0 = urgent，不能用 || 兜底否则最紧急的反而沉底 */
    const ra = URGENCY_RANK[a.urgency], rb = URGENCY_RANK[b.urgency];
    const d = (ra == null ? 9 : ra) - (rb == null ? 9 : rb);
    if (d !== 0) return d;
    /* 同紧急度钉钉排前（2026-10-19 用户拍板）：钉钉是对客主通道，微信多为同事闲聊 */
    const c = (a.channel === 'dingtalk' ? 0 : 1) - (b.channel === 'dingtalk' ? 0 : 1);
    if (c !== 0) return c;
    return (b.at || 0) - (a.at || 0);
  });
  return items;
}

/* 决策改写 urgency / follow / noFollow 之后重算统计位。
 * dropped / agedOut 是聚合阶段的窗口结论，保持原值。 */
function recount(doc) {
  const items = (doc && doc.items) || [];
  const n = f => items.filter(f).length;
  doc.stats = Object.assign({}, (doc && doc.stats) || {}, {
    total: items.length,
    wechat: n(x => x.channel === 'wechat'),
    dingtalk: n(x => x.channel === 'dingtalk'),
    high: n(x => x.urgency === 'urgent' || x.urgency === 'high'),
    ready: n(x => (x.state || {}).suggested === 'ready'),
    failed: n(x => (x.state || {}).suggested === 'failed'),
    copied: n(x => (x.state || {}).copiedAt),
    sent: n(x => (x.state || {}).sentAt),
    greet: n(isNoFollow)
  });
  doc.updatedAt = new Date().toISOString();
  return doc;
}

/* ---------------- 微信侧 ---------------- */
function fromWechat(doc, now, cfg, tally) {
  const out = [];
  const t = tally || {};
  if (!doc || typeof doc !== 'object') return out;
  const seen = new Set();     /* 已收进列表的会话 */
  const aged = new Set();     /* 已计过「更老的漏网」的会话：同一会话在三条支路里只计一次 */
  const push = function (c) {
    if (!c.convId || seen.has(c.convId)) return;
    seen.add(c.convId);
    if (aged.delete(c.convId)) t.agedOut = Math.max(0, (t.agedOut || 0) - 1);
    out.push(c);
  };
  /* 太老的不算「待回复」，但要如实计数，页面据此交代「另有 N 条更早的，去微信页看全量」 */
  const markAged = function (convId) {
    if (!convId || seen.has(convId) || aged.has(convId)) return;
    aged.add(convId);
    t.agedOut = (t.agedOut || 0) + 1;
  };
  /* ① @我 且未回的群消息：优先级最高，快照里已带 urgency（只收 todoMaxAgeDays 窗口内的） */
  for (const todo of (doc.todos || [])) {
    if (!todo || !todo.groupId) continue;
    if ((Number(todo.daysSince) || 0) > cfg.todoMaxAgeDays) { markAged(todo.groupId); continue; }
    push({
      channel: 'wechat', convId: todo.groupId, convName: todo.groupName || todo.groupId, single: false,
      custKeys: Array.isArray(todo.custKeys) ? todo.custKeys.slice(0, 8) : [],
      from: todo.from || '', fromName: todo.fromName || todo.from || '',
      at: Number(todo.at) * 1000 || null,
      ageDays: Number(todo.daysSince) || 0,
      urgency: URGENCY_RANK[todo.urgency] != null ? todo.urgency : 'mid',
      atMe: true, unread: false, reason: '群里 @我 未回'
    });
  }
  /* ② 单聊未回：unread>0 或 7 天内对方最后发言 */
  for (const s of (doc.singles || [])) {
    if (!s || !s.id || !s.unreplied) continue;
    const at = Number(s.lastMsgAt) * 1000 || null;
    const ageDays = at ? (now - at) / 86400000 : null;
    if (ageDays != null && ageDays > cfg.singleMaxAgeDays) { markAged(s.id); continue; }
    push({
      channel: 'wechat', convId: s.id, convName: s.name || s.id, single: true, custKeys: [],
      from: s.id, fromName: s.name || s.id, at: at, ageDays: ageDays,
      urgency: urgencyOf({ base: 'mid', single: true, ageDays: ageDays, unread: !!s.unread }),
      atMe: false, unread: !!s.unread,
      reason: '单聊未回' + (s.unread ? '（' + s.unread + ' 条未读）' : ''),
      /* lastSummary 只在它是微信自带的整段类型占位（[链接] [文件] [动画表情]）时才带；
       * 一旦是真实摘要片段就丢弃——候选清单里不留任何可能是正文的东西 */
      kindHint: /^\[[^\[\]]{1,12}\]$/.test(String(s.lastSummary || '')) ? String(s.lastSummary) : ''
    });
  }
  /* ③ 其余 @我 记录（含已回但近 30 天的），补前两类没覆盖到的会话 */
  for (const m of (doc.mentions || [])) {
    if (!m || !m.convId) continue;
    const at = Number(m.t) * 1000 || null;
    const ageDays = at ? (now - at) / 86400000 : null;
    const limit = m.group ? cfg.groupMaxAgeDays : cfg.singleMaxAgeDays;
    if (ageDays != null && ageDays > limit) {
      /* 只计真正 @我 的：其余 mentions 是已回或普通单聊消息，不算漏网的待回复 */
      if (m.kind === 'at') markAged(m.convId);
      continue;
    }
    push({
      channel: 'wechat', convId: m.convId, convName: m.convName || m.convId, single: !m.group,
      custKeys: Array.isArray(m.custKeys) ? m.custKeys.slice(0, 8) : [],
      from: m.from || '', fromName: m.fromName || m.from || '', at: at, ageDays: ageDays,
      urgency: urgencyOf({ base: 'low', single: !m.group, ageDays: ageDays, unread: !!m.unread, atMe: m.kind === 'at' }),
      atMe: m.kind === 'at', unread: !!m.unread, reason: m.kind === 'at' ? '@我' : '单聊消息'
    });
  }
  return out;
}

/* ---------------- 钉钉侧 ---------------- */
function fromDingtalk(doc, now, cfg, tally) {
  const out = [];
  const t = tally || {};
  if (!doc || !Array.isArray(doc.conversations)) return out;
  for (const c of doc.conversations) {
    if (!c || !(Number(c.unrepliedCount) > 0)) continue;
    const at = Number(c.lastMsgAtMs) || null;
    const ageDays = at ? (now - at) / 86400000 : null;
    const single = !!c.single;
    if (ageDays != null && ageDays > (single ? cfg.singleMaxAgeDays : cfg.groupMaxAgeDays)) {
      t.agedOut = (t.agedOut || 0) + 1;
      continue;
    }
    /* 快照的会话字段名是 id / name / atMeCount（tools/fetch/dingtalk_today.js 的 view()）：
     * 早先按 openConversationId / title / atMe 读，三个键都不存在 → convId 恒空 →
     * 钉钉候选在下面的 !convId 判定里被整批丢掉，页面上一条都不出。 */
    const atMe = Number(c.atMeCount) > 0;
    out.push({
      channel: 'dingtalk', convId: String(c.id || ''), convName: c.name || '未命名会话',
      single: single, custKeys: Array.isArray(c.custKeys) ? c.custKeys.slice(0, 8) : [],
      from: c.lastSender || '', fromName: c.lastSender || '', at: at, ageDays: ageDays,
      urgency: urgencyOf({ base: atMe ? 'urgent' : 'mid', single: single, ageDays: ageDays, atMe: atMe }),
      atMe: atMe, unread: false,
      reason: (atMe ? '@我 ' : '') + '未回 ' + c.unrepliedCount + ' 条'
        + (c.unrepliedSinceMs ? '（等了 ' + Math.round((now - c.unrepliedSinceMs) / 60000) + ' 分钟）' : '')
      /* 会话正文与脱敏摘要都不带进候选清单：生成建议时由 suggest.extraOf 回读
       * data/dingtalk-today.json 现取，只在内存里流转（见 reply/context.js） */
    });
  }
  return out;
}

/* ---------------- 聚合 + 状态位 ---------------- */
function blankState() {
  return {
    suggested: 'none', copiedAt: null, dismissedAt: null, sentAt: null, engineMs: null, note: null, noFollow: false,
    /* 决策模型判定（2026-10-21）：decided 只存结论与概率、不存输入；decidedFp 标识判定对应哪一轮对话 */
    decidedFp: null, decided: null, decideFailAt: null, decideNote: null
  };
}

function collect(opts) {
  const o = Object.assign({ root: process.cwd(), now: Date.now() }, opts || {});
  const cfg = Object.assign({}, DEF, o.cfg || {});
  const dataDir = path.join(o.root, 'data');
  const wxDoc = readJson(path.join(dataDir, 'wechat.json'));
  const dtDoc = readJson(path.join(dataDir, 'dingtalk-today.json'));
  const tally = { agedOut: 0 };
  const rows = fromWechat(wxDoc, o.now, cfg, tally).concat(fromDingtalk(dtDoc, o.now, cfg, tally));

  /* 已有状态位并回： dismissed 未过期的直接不再冒出；copied/suggested 保留供页面显示 */
  const prev = readJson(candidatesFile(o.root));
  const prevState = new Map((((prev || {}).items) || []).map(function (x) { return [x.fp, x.state || blankState()]; }));
  const dismissedCut = o.now - cfg.dismissedTtlDays * 86400000;

  const items = [];
  const meWxid = ((wxDoc || {}).me || {}).wxid || '';
  for (const r of rows) {
    if (!r.convId) continue;
    const fp = fpOf(r.channel, r.convId, r.at, r.from);
    const st = prevState.get(fp) || blankState();
    if (st.dismissedAt && st.dismissedAt > dismissedCut) continue;
    /* 寒暄判定只对微信侧做：它读本机解密库、零成本。钉钉侧取正文得跑 dws 子进程，
     * 绝不能塞进 60s 聚合轮询（N 个会话 = N 次网络调用），follow 留 null 按需跟进对待。 */
    let follow = null, lastMsg = null;
    if (r.channel === 'wechat' && meWxid) {
      const ctx = o.context || require('./context');
      lastMsg = ctx.lastPeerMessage(r.convId, meWxid);
      follow = followUpOf(lastMsg);
    }
    const noFollow = follow === 'no' || st.noFollow === true;
    const it = {
      id: sha(fp, 16), fp: fp, channel: r.channel, convId: r.convId, convName: r.convName,
      single: !!r.single, custKeys: r.custKeys || [], from: r.from || '', fromName: r.fromName || '',
      at: r.at, ageDays: r.ageDays == null ? null : Math.round(r.ageDays * 10) / 10,
      /* 寒暄 / AI 判过无需跟进的：压到 low；对方在问句里等答案的：urgent 置顶
       * （2026-10-19 用户拍板「客户问题没有人回复时标记为紧急」），其余按源紧急度 */
      urgency: noFollow ? 'low' : (follow === 'yes' ? 'urgent' : (URGENCY_RANK[r.urgency] != null ? r.urgency : 'low')),
      atMe: !!r.atMe, reason: r.reason || '', state: st
    };
    if (follow) it.follow = follow;
    if (r.kindHint) it.kindHint = r.kindHint;
    /* 对方最后一条原文只驻内存：决策模型（reply/decide.js）的出机素材，ITEM_FIELDS 白名单在 save 时剥掉 */
    if (lastMsg && lastMsg.ok && lastMsg.text) it._last = { ok: true, text: lastMsg.text, t: lastMsg.t };
    items.push(it);
  }
  sortItems(items);
  const kept = items.slice(0, cfg.maxItems);
  return {
    version: VERSION, updatedAt: new Date(o.now).toISOString(), items: kept,
    stats: {
      total: kept.length, dropped: Math.max(0, items.length - kept.length),
      wechat: kept.filter(x => x.channel === 'wechat').length,
      dingtalk: kept.filter(x => x.channel === 'dingtalk').length,
      high: kept.filter(x => x.urgency === 'urgent' || x.urgency === 'high').length,
      ready: kept.filter(x => x.state.suggested === 'ready').length,
      failed: kept.filter(x => x.state.suggested === 'failed').length,
      copied: kept.filter(x => x.state.copiedAt).length,
      sent: kept.filter(x => x.state.sentAt).length,
      /* 寒暄 / AI 判过无需跟进的条数：页面据此交代「另有 N 条寒暄已默认不提醒」 */
      greet: kept.filter(isNoFollow).length,
      /* 超出收件窗口而未列出的会话数：页面据此交代「另有 N 条更早的，去微信页看全量」 */
      agedOut: tally.agedOut || 0
    },
    sources: { wechat: !!wxDoc, dingtalk: !!(dtDoc && (dtDoc.conversations || []).length) },
    window: { todo: cfg.todoMaxAgeDays, single: cfg.singleMaxAgeDays, group: cfg.groupMaxAgeDays }
  };
}

/* 落盘字段白名单：这是「正文不落盘」的实际执行点——用允许清单而不是删除清单，
 * 以后往候选里加字段时默认不进文件，必须显式登记，避免手滑把正文带出去。 */
const ITEM_FIELDS = ['id', 'fp', 'channel', 'convId', 'convName', 'single', 'custKeys',
  'from', 'fromName', 'at', 'ageDays', 'urgency', 'atMe', 'reason', 'kindHint', 'follow', 'state'];

function save(root, doc) {
  const slim = {
    version: VERSION, updatedAt: doc.updatedAt, stats: doc.stats, sources: doc.sources, window: doc.window,
    items: (doc.items || []).map(function (x) {
      const o = {};
      for (const k of ITEM_FIELDS) if (x[k] !== undefined) o[k] = x[k];
      return o;
    })
  };
  return atomicWrite(candidatesFile(root), slim);
}
function load(root) { return readJson(candidatesFile(root)); }

/* 状态位变更（已复制 / 忽略 / 生成结果）；只认已存在的 fp，不接受凭空新增 */
function setState(root, id, patch) {
  const doc = load(root);
  if (!doc || !Array.isArray(doc.items)) return { ok: false, code: 'not_found', note: '候选清单尚未生成' };
  const it = doc.items.filter(function (x) { return x.id === id; })[0];
  if (!it) return { ok: false, code: 'not_found', note: '候选不存在或已过期' };
  it.state = Object.assign(blankState(), it.state || {}, patch || {});
  doc.updatedAt = new Date().toISOString();
  doc.stats = Object.assign({}, doc.stats, {
    ready: doc.items.filter(x => x.state.suggested === 'ready').length,
    failed: doc.items.filter(x => x.state.suggested === 'failed').length,
    copied: doc.items.filter(x => x.state.copiedAt).length,
    sent: doc.items.filter(x => x.state.sentAt).length
  });
  atomicWrite(candidatesFile(root), doc);
  return { ok: true, item: it };
}

module.exports = {
  collect, save, load, setState, candidatesFile, fpOf, sha, fromWechat, fromDingtalk,
  followUpOf, isNoFollow, COURTESY_RE, sortItems, recount,
  DEF, VERSION, URGENCY_RANK, ITEM_FIELDS, dayKey
};
