'use strict';
/*
 * Open Workbench · 待办汇总（@我 / 待回复 / 聊天任务 / 审批 / 任务）
 *
 * 目标：把散落在钉钉快照、待回复候选、当日活跃会话与 Devata 任务中心的待办收成一张清单，
 * 并给出统一的截止时间供日历视图使用。所有源都是本机快照或本机判定结论：
 *   - data/dingtalk.json        @我待办卡 / 任务卡 / 日历事件
 *   - data/dingtalk-today.json  当日活跃会话里识别出的任务（dtt-*）
 *   - data/reply-candidates.json  微信/钉钉待回复候选（不含正文）
 *   - reply-suggest.db triage 表  候选 → 任务判定结论（me / nobody）
 *   - data/todo-devata.json     Devata 任务中心「待我处理」审批 + PROCESSING 任务
 *
 * 状态位（完成 / 忽略）存 OW_HOME/todo-state.json（0600、仓库外）：只存条目 id、状态与标题，
 * 不存消息正文。reply 来源条目的状态写回 triage 表，保证与驾驶舱 / 消息中心同一口径。
 *
 * 本模块被 refresh.js（写 data/todo.js / todo.json）与 bridge.js（GET /todo）共用。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');
const im = require('../im');

const VERSION = 1;
const STATE_FILE = 'todo-state.json';
const DAY = 86400000;
const CLOSED_KEEP_DAYS = 90;
const CLOSED_LIMIT = 80;

const SRC = Object.freeze({
  reply: { t: '待回复', ico: '↩' },
  atme: { t: '@我', ico: '@' },
  chat: { t: '聊天任务', ico: '✎' },
  approval: { t: '审批', ico: '✓' },
  task: { t: '任务', ico: '☑' },
  dcard: { t: '钉钉待办', ico: '◆' },
  feishu: { t: '飞书待办', ico: '❖' },
  oppty: { t: '商机跟进', ico: '◎' }
});
const PRIORITY_RANK = { high: 3, mid: 2, low: 1 };
const BUCKET_ORDER = { overdue: 0, today: 1, tomorrow: 2, week: 3, later: 4 };

function readJson(fp) {
  try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; }
}
function safe(fn, fallback) { try { return fn(); } catch (e) { return fallback; } }
function uniq(a) { return Array.from(new Set((a || []).filter(Boolean))); }
function clip(s, n) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}
function hashId(s) { return crypto.createHash('sha1').update(String(s || '')).digest('hex').slice(0, 12); }
function msOf(v) {
  if (typeof v === 'number' && isFinite(v) && v > 0) return v;
  const t = Date.parse(String(v == null ? '' : v).replace(' ', 'T'));
  return isFinite(t) ? t : null;
}
function startOfDay(ms) { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); }
function endOfDay(ms) { return startOfDay(ms) + DAY - 1; }
function addDays(ms, n) { const d = new Date(ms); d.setDate(d.getDate() + n); return d.getTime(); }
function dowMon(ms) { const d = new Date(ms).getDay(); return d === 0 ? 6 : d - 1; }
function endOfWeek(ms) { return endOfDay(addDays(ms, 6 - dowMon(ms))); }

/* 截止时间文本 → 毫秒。钉钉待办卡的 deadline 是自然语言（今天 / 本周 / 11:42 / 10月30日），
 * 解析不出来就返回 null 交给「今日待办」兜底，绝不猜一个看似精确的时间。 */
function parseDueText(text, now, atMs) {
  const s = String(text == null ? '' : text).trim();
  if (!s) return null;
  if (/^(今天|今日)$/.test(s)) return endOfDay(now);
  if (/^(明天|明日)$/.test(s)) return endOfDay(addDays(now, 1));
  if (/^(后天)$/.test(s)) return endOfDay(addDays(now, 2));
  if (/^(本周|本周内|这周)$/.test(s)) return endOfWeek(now);
  if (/^(下周|下周内)$/.test(s)) return endOfWeek(addDays(now, 7));
  if (/^(尽快|马上|立即|asap)$/i.test(s)) return endOfDay(now);
  let m = s.match(/^(\d{1,2}):(\d{2})$/);
  if (m) {
    const d = new Date(Math.max(Number(atMs) || now, startOfDay(now)));
    d.setHours(Number(m[1]), Number(m[2]), 0, 0);
    let t = d.getTime();
    if (t < startOfDay(now)) t += DAY;
    return t;
  }
  m = s.match(/^(\d{1,2})[月/\-](\d{1,2})[日号]?$/);
  if (m) {
    const y = new Date(now).getFullYear();
    let t = new Date(y, Number(m[1]) - 1, Number(m[2]), 23, 59, 59, 999).getTime();
    if (t < now - 180 * DAY) t = new Date(y + 1, Number(m[1]) - 1, Number(m[2]), 23, 59, 59, 999).getTime();
    return t;
  }
  m = s.match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 999).getTime();
  m = s.match(/^(下?)(?:周|星期|礼拜)([一二三四五六日天])$/);
  if (m) {
    const map = { 一: 0, 二: 1, 三: 2, 四: 3, 五: 4, 六: 5, 日: 6, 天: 6 };
    const base = startOfDay(now) - dowMon(now) * DAY + (m[1] ? 7 : 0) * DAY + map[m[2]] * DAY;
    const t = endOfDay(new Date(base).getTime());
    return t < startOfDay(now) ? t + 7 * DAY : t;
  }
  return null;
}

function bucketOf(dueMs, dueKind, now) {
  const t0 = startOfDay(now);
  if (dueKind === 'due' && dueMs < t0) return 'overdue';
  if (dueMs < t0 + DAY) return 'today';
  if (dueMs < t0 + 2 * DAY) return 'tomorrow';
  if (dueMs <= endOfWeek(now)) return 'week';
  return 'later';
}
function priorityOf(v) {
  const s = String(v || '').toLowerCase();
  if (/high|urgent|紧急|加急|p0|p1/.test(s)) return 'high';
  if (/low|p3|p4/.test(s)) return 'low';
  return 'mid';
}
function dueShape(text, atMs, now) {
  const parsed = parseDueText(text, now, atMs);
  if (parsed != null) return { dueMs: parsed, dueKind: 'due', dueText: String(text || '').trim() || '有截止' };
  return { dueMs: endOfDay(now), dueKind: 'soft', dueText: '今天' };
}
function safeLink(u) {
  const s = String(u == null ? '' : u).trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  if (/^(\.{0,2}\/|#|\?)/.test(s)) return s;
  if (/^[a-z0-9_-]+\.html(?:[?#].*)?$/i.test(s)) return s;
  return '';
}
function urlIn(s) {
  const m = String(s || '').match(/https?:\/\/[^\s"'<>]+/i);
  return m ? m[0] : '';
}
function convPage(channel, convId, single) {
  if (!convId) return '';
  const id = encodeURIComponent(String(convId));
  if (channel === 'wechat') return 'wechat.html?conv=' + id + (single ? '#mine' : '#ledger');
  return 'dingtalk.html?conv=' + id + '#today';
}
function custOf(keys, name) { return (keys && keys[0]) || name || ''; }

function makeItem(o) {
  const now = o.now;
  const due = dueShape(o.dueText, o.atMs, now);
  if (o.dueMs && isFinite(o.dueMs)) {
    due.dueMs = o.dueMs;
    due.dueKind = 'due';
    due.dueText = o.dueText || '有截止';
  }
  const item = {
    id: o.id,
    src: o.src,
    srcT: (SRC[o.src] || {}).t || o.src,
    title: clip(o.title || '', 120) || (SRC[o.src] || {}).t || '待办',
    detail: clip(o.detail || '', 160),
    channel: o.channel || (o.src === 'approval' || o.src === 'task' ? 'devata' : ''),
    convId: o.convId || '',
    convName: clip(o.convName || '', 80),
    single: !!o.single,
    cust: clip(o.cust || '', 60),
    custKeys: (o.custKeys || []).slice(0, 6),
    atMs: o.atMs || null,
    dueMs: due.dueMs,
    dueKind: due.dueKind,
    dueText: due.dueText,
    bucket: bucketOf(due.dueMs, due.dueKind, now),
    priority: o.priority || 'mid',
    atMe: !!o.atMe,
    owner: clip(o.owner || '', 40),
    tags: uniq(o.tags || []),
    link: safeLink(o.link || ''),
    fp: o.fp || ''
  };
  return item;
}

/* ---------------- 各源 → 统一条目 ---------------- */
function triageItems(triRes, now) {
  const out = [];
  if (!triRes || !Array.isArray(triRes.sections)) return out;
  for (const sec of triRes.sections) {
    for (const it of sec.items || []) {
      const high = it.urgency === 'high' || it.urgency === 'urgent' || it.bucket === 'me';
      out.push(makeItem({
        id: 'tg:' + it.fp,
        src: 'reply',
        title: it.title || ('回复 ' + (it.conv || '会话')),
        detail: it.reason || it.hint || '',
        channel: it.channel,
        convId: it.convId,
        convName: it.conv,
        single: it.single,
        cust: custOf(it.custKeys, it.cust),
        custKeys: it.custKeys,
        atMs: it.at,
        priority: high ? 'high' : 'mid',
        atMe: it.atMe,
        owner: it.owner,
        tags: ['待回复', it.bucket === 'nobody' ? '无人跟进' : '需我介入'],
        link: convPage(it.channel, it.convId, it.single),
        fp: it.fp,
        now: now
      }));
    }
  }
  return out;
}

function candidateItems(candDoc, rows, triRes, now) {
  const out = [];
  if (!candDoc || !Array.isArray(candDoc.items)) return out;
  /* 已被判定为 me/nobody 的候选由 triageItems 出；handled/none/internal 不该出现在待办；
   * 未判定的候选仍是「谁在等我回」，按 @我 / 未回 收录。 */
  const judged = {};
  if (triRes && Array.isArray(triRes.sections)) {
    for (const sec of triRes.sections) for (const it of sec.items || []) if (it.fp) judged[it.fp] = 1;
  }
  for (const it of candDoc.items) {
    const row = rows && rows[it.fp];
    if (row || judged[it.fp]) continue;
    out.push(makeItem({
      id: 'rp:' + (it.fp || it.id),
      src: 'atme',
      title: (it.atMe ? '@我 · ' : '未回 · ') + (it.convName || '会话'),
      detail: it.reason || (it.single ? '单聊未回' : '群消息未回'),
      channel: it.channel,
      convId: it.convId,
      convName: it.convName,
      single: it.single,
      cust: custOf(it.custKeys),
      custKeys: it.custKeys,
      atMs: it.at,
      priority: it.urgency === 'urgent' || it.urgency === 'high' ? 'high' : (it.urgency === 'mid' ? 'mid' : 'low'),
      atMe: it.atMe,
      tags: [it.atMe ? '@我' : '待回复', '未判定'],
      link: convPage(it.channel, it.convId, it.single),
      fp: it.fp,
      now: now
    }));
  }
  return out;
}

function chatItems(todayDoc, now) {
  const out = [];
  for (const c of (todayDoc && todayDoc.conversations) || []) {
    for (const t of c.tasks || []) {
      const pr = priorityOf(t.priority);
      out.push(makeItem({
        id: 'dtt:' + (t.id || hashId(c.id + '|' + (t.aiTitle || t.title))),
        src: 'chat',
        title: t.aiTitle || t.title || '聊天任务',
        detail: t.summary || (t.reasons || []).join(' · '),
        channel: 'dingtalk',
        convId: c.id,
        convName: c.name,
        single: c.single,
        cust: custOf(c.custKeys),
        custKeys: c.custKeys,
        atMs: t.atMs || msOf(t.at),
        dueText: t.dueHint,
        priority: pr === 'high' ? 'high' : (t.score >= 5 ? 'high' : pr),
        atMe: !!t.atMe,
        tags: ['聊天任务', t.atMe ? '@我' : '', t.category || ''],
        link: convPage('dingtalk', c.id, c.single),
        now: now
      }));
    }
  }
  return out;
}

function mentionItems(dtDoc, skipConvs, now) {
  const out = [];
  for (const t of (dtDoc && dtDoc.todos) || []) {
    if (!t || !t.convId) continue;
    /* 原始 todo 卡里绝大多数是「群里有人 @ 了别人」的请求与机器人播报，只有 kind=at-me
     * 才是真正点到我的；其余交给待回复候选与 AI 判定层，避免一页几十条噪声。 */
    if (t.kind !== 'at-me') continue;
    if (skipConvs[t.convId]) continue;
    const text = String(t.text || '').replace(/\[图片消息\]\([^)]*\)/g, '[图片]');
    out.push(makeItem({
      id: 'dm:' + hashId([t.convId, t.atMs, text].join('|')),
      src: 'atme',
      title: t.convName || '钉钉消息',
      detail: text,
      channel: 'dingtalk',
      convId: t.convId,
      convName: t.convName,
      single: t.single,
      atMs: t.atMs,
      dueText: t.deadline,
      priority: t.score >= 4 ? 'high' : 'mid',
      atMe: true,
      tags: ['@我', t.sender ? '来自 ' + t.sender : '', t.deadline ? '有截止' : ''],
      link: convPage('dingtalk', t.convId, t.single),
      now: now
    }));
  }
  return out;
}

function taskCards(dtDoc, now) {
  const out = [];
  for (const t of (dtDoc && dtDoc.tasks) || []) {
    const dueMs = t.dueMs || msOf(t.due);
    /* 2025 年的老卡片没有更新痕迹，拉进今日清单只会制造噪声 */
    if (dueMs && dueMs < now - 180 * DAY) continue;
    const raw = String(t.title || '');
    const url = urlIn(raw);
    out.push(makeItem({
      id: 'dc:' + (t.taskId || hashId(raw)),
      src: 'dcard',
      title: raw.replace(url, '').replace(/^[\s#-]+/, '').trim() || raw || '钉钉待办',
      detail: url ? '点击打开源任务' : '',
      channel: 'dingtalk',
      atMs: t.createdMs || msOf(t.created),
      dueMs: dueMs || null,
      dueText: dueMs ? '有截止' : '',
      priority: t.priority >= 20 ? 'high' : 'mid',
      tags: ['钉钉待办'],
      link: url,
      now: now
    }));
  }
  return out;
}

/* 客户找过来但名下没有 PPL：收口成一条「确认是否立项」的待办。
 * 口径由 scripts/lib/oppty/inbound 产出（data/oppty.js），这里只挑 uncovered；
 * 与 reply / chat 条目可能指向同一会话，但动作不同（那边是回消息，这边是补立项），不互相吞并。 */
function opptyItems(doc, now) {
  const out = [];
  if (!doc || !Array.isArray(doc.items)) return out;
  const rows = doc.items.filter(function (it) {
    return it && !((it.ppl || {}).covered);
  }).sort(function (a, b) {
    return (b.score || 0) - (a.score || 0) || (b.at || 0) - (a.at || 0);
  }).slice(0, 8);
  for (const it of rows) {
    const srcT = it.source === 'wechat' ? '微信' : it.source === 'minutes' ? '听记' : '群聊';
    out.push(makeItem({
      id: 'op:' + (it.id || hashId(it.customer + '|' + (it.title || ''))),
      src: 'oppty',
      title: (it.customer || '客户') + ' · ' + (it.title || it.intentT || '待确认是否立项'),
      detail: [srcT + '：' + (it.need || it.title || ''), it.signalCount > 1 ? '另有 ' + (it.signalCount - 1) + ' 条线索' : '', '客户名下无 PPL']
        .filter(Boolean).join(' · '),
      channel: it.channel || '',
      convId: it.convId || '',
      convName: it.groupName || '',
      cust: it.customer || '',
      custKeys: [it.customer || ''],
      atMs: it.at || null,
      priority: it.confidence === 'high' ? 'high' : 'mid',
      tags: ['商机跟进', srcT, it.intentT || '', it.confidence === 'high' ? '高置信' : '待确认'],
      link: it.link || '',
      now: now
    }));
  }
  return out;
}

/* 外部 IM 适配器（飞书等）产出的标准条目；字段校验与去完成在 scripts/lib/im。 */
function imItems(id, res, now) {
  const out = [];
  for (const t of (res && res.items) || []) {
    out.push(makeItem({
      id: 'im:' + id + ':' + (t.id || hashId(t.title + '|' + (t.dueMs || ''))),
      src: id,
      title: t.title,
      detail: t.detail,
      channel: id,
      atMs: t.atMs,
      dueMs: t.dueMs,
      dueText: t.dueMs ? '有截止' : '',
      priority: t.priority,
      atMe: t.atMe,
      tags: t.tags,
      link: t.link,
      now: now
    }));
  }
  return out;
}

function approvalItems(devata, now) {
  const out = [];
  const rows = (devata && devata.approval && devata.approval.items) || [];
  for (const a of rows) {
    const id = a.instanceId || a.taskId || hashId((a.instanceName || '') + '|' + (a.createMs || a.createTime));
    const tag = a.tagName || a.tagDesc || '';
    out.push(makeItem({
      id: 'ap:' + id,
      src: 'approval',
      title: a.instanceName || '待我处理审批',
      detail: [tag, a.creator && (a.creator.nickName || a.creator.name) ? '发起人 ' + (a.creator.nickName || a.creator.name) : '', a.customerName || ''].filter(Boolean).join(' · '),
      channel: 'devata',
      cust: a.customerName || '',
      atMs: a.createMs || msOf(a.createTime),
      priority: /紧急|加急|urgent/i.test(tag) ? 'high' : 'mid',
      tags: ['审批', tag],
      link: a.url || '',
      now: now
    }));
  }
  return out;
}

function devataTaskItems(devata, now) {
  const out = [];
  const rows = (devata && devata.task && devata.task.items) || [];
  for (const t of rows) {
    const dueMs = t.planCompleteMs || msOf(t.planComplete);
    const remain = typeof t.remainDays === 'number' ? t.remainDays : (dueMs ? Math.ceil((dueMs - now) / DAY) : null);
    out.push(makeItem({
      id: 'dk:' + (t.taskId || hashId(t.taskName || '')),
      src: 'task',
      title: t.taskName || '任务',
      detail: [t.taskStatusZH || '', t.customerName || ''].filter(Boolean).join(' · '),
      channel: 'devata',
      cust: t.customerName || '',
      atMs: t.createMs || msOf(t.createTime),
      dueMs: dueMs || null,
      dueText: dueMs ? '有截止' : '',
      priority: remain == null ? 'mid' : (remain <= 2 ? 'high' : (remain <= 7 ? 'mid' : 'low')),
      tags: ['任务', t.taskStatusZH || ''],
      link: t.jumpUrl || '',
      now: now
    }));
  }
  return out;
}

function eventItems(dtDoc) {
  const out = [];
  const seen = {};
  for (const e of (dtDoc && dtDoc.calendarEvents) || []) {
    const startMs = e.startMs || msOf(e.start);
    if (!startMs) continue;
    const id = 'ev:' + (e.eventId || hashId(e.title + '|' + startMs));
    if (seen[id]) continue;
    seen[id] = 1;
    out.push({
      id: id,
      title: clip(e.title || '日程', 80),
      startMs: startMs,
      endMs: e.endMs || startMs + 3600000,
      allDay: !!e.allDay,
      cust: custOf(e.custKeys),
      custKeys: (e.custKeys || []).slice(0, 6),
      source: 'dingtalk'
    });
  }
  return out;
}

/* ---------------- 去重与合并 ---------------- */
function dedupe(items) {
  const byId = {};
  for (const it of items) if (!byId[it.id]) byId[it.id] = it;
  return Object.keys(byId).map(k => byId[k]);
}
/* dtt 任务与原始 @我 卡都是聊天里的话：有结构化任务就不再重复摆一条原文 */
function chatConvs(items) {
  const out = {};
  for (const it of items) {
    if ((it.src === 'reply' || it.src === 'atme' || it.src === 'chat') && it.convId) out[it.convId] = 1;
  }
  return out;
}
function dedupeTasks(items) {
  /* Devata 任务优先于钉钉任务卡：同一个 taskId 只留任务中心那条（状态与截止更权威） */
  const byTask = {};
  const out = [];
  for (const it of items) {
    const key = (it.src === 'task' || it.src === 'dcard') ? it.id.slice(3) : null;
    if (!key) { out.push(it); continue; }
    const prevIdx = byTask[key];
    if (prevIdx == null) { byTask[key] = out.length; out.push(it); continue; }
    if (out[prevIdx].src === 'dcard' && it.src === 'task') out[prevIdx] = it;
  }
  return out;
}

/* ---------------- 状态位 ---------------- */
function statePath(opts) {
  const o = opts || {};
  if (o.stateFile) return o.stateFile;
  const home = o.home || config.paths().home;
  return path.join(home, STATE_FILE);
}
function loadState(opts) {
  const doc = readJson(statePath(opts));
  if (!doc || typeof doc !== 'object') return { version: VERSION, updatedAt: null, items: {} };
  return {
    version: VERSION,
    updatedAt: doc.updatedAt || null,
    items: (doc.items && typeof doc.items === 'object') ? doc.items : {}
  };
}
function saveState(doc, opts) {
  const fp = statePath(opts);
  const dir = path.dirname(fp);
  try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch (e) { /* 已存在 */ }
  config.secureWrite(fp, JSON.stringify(doc, null, 2));
  return fp;
}
function pruneState(doc, liveIds, now) {
  const items = {};
  let n = 0;
  for (const id of Object.keys(doc.items || {})) {
    const e = doc.items[id];
    if (!e) continue;
    const at = Number(e.at) || 0;
    const recent = now - at < CLOSED_KEEP_DAYS * DAY;
    if ((liveIds[id] || recent) && n < 1000) { items[id] = e; n++; }
  }
  doc.items = items;
  return doc;
}
/* 写状态：reply 来源写回 triage 表（与驾驶舱/消息中心同源），其余写本机 todo-state.json */
function setState(opts) {
  const o = opts || {};
  const id = String(o.id || '');
  const state = String(o.state || '');
  if (!id) return { ok: false, code: 'bad_id', note: '缺少条目 id' };
  if (['todo', 'done', 'ignored'].indexOf(state) < 0) return { ok: false, code: 'bad_state', note: 'state 只支持 todo / done / ignored' };
  if (id.indexOf('tg:') === 0) {
    const triage = require('../reply/triage');
    return triage.setTaskState(o.root, id.slice(3), state, o.triageOpts);
  }
  const doc = loadState(o);
  const now = Number(o.now) || Date.now();
  if (state === 'todo') delete doc.items[id];
  else {
    doc.items[id] = {
      state: state,
      at: now,
      src: String(o.src || '').slice(0, 16),
      title: clip(o.title || '', 120),
      detail: clip(o.detail || '', 160)
    };
  }
  doc.version = VERSION;
  doc.updatedAt = new Date(now).toISOString();
  pruneState(doc, {}, now);
  try { saveState(doc, o); } catch (e) {
    return { ok: false, code: 'write_failed', note: '写入本机待办状态失败' };
  }
  return { ok: true, id: id, state: state, stateAt: state === 'todo' ? null : now };
}

/* ---------------- 组装 ---------------- */
function compose(input) {
  const now = input.now || Date.now();
  const dingtalk = input.dingtalk || null;
  const today = input.today || null;
  const candidates = input.candidates || null;
  const devata = input.devata || null;
  const oppty = input.oppty || null;
  const triRes = input.triage || null;
  const triRows = input.triageRows || {};
  const triClosed = input.triageClosed || null;
  const state = input.state && input.state.items ? input.state : { items: {} };
  const imDocs = input.im || {};
  const imRes = {};
  for (const id of im.ids()) imRes[id] = im.collect(id, imDocs[id] || null, { now: now });
  const docsAt = {
    reply: candidates && candidates.updatedAt,
    dingtalk: dingtalk && (dingtalk._fetchedAt || dingtalk.fetchedAt),
    today: today && (today.updatedAt || today.day),
    devata: devata && devata.fetchedAt,
    oppty: oppty && oppty.updatedAt
  };

  let items = [];
  items = items.concat(triageItems(triRes, now));
  items = items.concat(candidateItems(candidates, triRows, triRes, now));
  const chat = chatItems(today, now);
  const chatSeen = chatConvs(items.concat(chat));
  const mentions = mentionItems(dingtalk, chatSeen, now);
  items = items.concat(chat, mentions);
  /* 任务中心接入后以它为准；钉钉任务卡是聊天消息形态，只在任务中心缺席时兜底 */
  const devataTasks = (devata && devata.task && devata.task.items) || [];
  if (!devataTasks.length) items = items.concat(taskCards(dingtalk, now));
  items = items.concat(approvalItems(devata, now));
  items = items.concat(devataTaskItems(devata, now));
  items = items.concat(opptyItems(oppty, now));
  for (const id of im.ids()) items = items.concat(imItems(id, imRes[id], now));
  items = dedupeTasks(dedupe(items));

  const closed = [];
  const active = [];
  const stateSeen = {};
  for (const it of items) {
    const st = state.items[it.id];
    if (st && (st.state === 'done' || st.state === 'ignored')) {
      stateSeen[it.id] = 1;
      closed.push(Object.assign({}, it, { state: st.state, closedAt: st.at || null }));
      continue;
    }
    active.push(it);
  }
  /* triage 的完成/忽略是另一套库：并进同一份「最近处理」，让清单切完成页时不空 */
  if (triClosed) {
    for (const r of triClosed) {
      const id = 'tg:' + r.fp;
      stateSeen[id] = 1;
      closed.push(makeItem({
        id: id,
        src: 'reply',
        title: r.title || '待回复',
        detail: r.reason || '',
        channel: r.channel,
        convId: r.convId,
        convName: r.convName,
        atMs: r.at,
        priority: 'mid',
        atMe: false,
        tags: [r.state === 'ignored' ? '已忽略' : '已完成', '待回复'],
        link: convPage(r.channel, r.convId),
        now: now
      }));
      const last = closed[closed.length - 1];
      last.state = r.state;
      last.closedAt = r.stateAt || null;
      last.dueKind = 'soft';
      last.bucket = 'today';
    }
  }
  /* 源已消失但人处理过的条目：用状态文件里的标题补进完成页，避免清空后无从回看 */
  for (const id of Object.keys(state.items)) {
    if (stateSeen[id]) continue;
    const e = state.items[id];
    if (!e || (e.state !== 'done' && e.state !== 'ignored')) continue;
    if (now - (Number(e.at) || 0) > CLOSED_KEEP_DAYS * DAY) continue;
    closed.push({
      id: id,
      src: e.src || 'task',
      srcT: (SRC[e.src] || {}).t || '待办',
      title: e.title || '已处理待办',
      detail: e.detail || '',
      channel: e.src === 'approval' || e.src === 'task' ? 'devata' : '',
      convId: '', convName: '', single: false, cust: '', custKeys: [],
      atMs: null, dueMs: null, dueKind: 'soft', dueText: '—', bucket: 'today',
      priority: 'mid', atMe: false, owner: '', tags: [e.state === 'ignored' ? '已忽略' : '已完成'],
      link: '', fp: '', state: e.state, closedAt: e.at || null
    });
  }
  closed.sort(function (a, b) { return (b.closedAt || 0) - (a.closedAt || 0); });
  const closedOut = closed.slice(0, CLOSED_LIMIT);

  active.sort(function (a, b) {
    const c = (BUCKET_ORDER[a.bucket] || 9) - (BUCKET_ORDER[b.bucket] || 9);
    if (c !== 0) return c;
    const p = (PRIORITY_RANK[b.priority] || 0) - (PRIORITY_RANK[a.priority] || 0);
    if (p !== 0 && a.bucket !== 'overdue') return p;
    const d = (a.dueMs || 0) - (b.dueMs || 0);
    if (d !== 0) return d;
    return (b.atMs || 0) - (a.atMs || 0);
  });

  const bySrc = {};
  const byBucket = { overdue: 0, today: 0, tomorrow: 0, week: 0, later: 0 };
  for (const it of active) {
    bySrc[it.src] = (bySrc[it.src] || 0) + 1;
    byBucket[it.bucket] = (byBucket[it.bucket] || 0) + 1;
  }
  const events = eventItems(dingtalk);

  const sources = {
    reply: {
      t: '待回复 / 候选',
      ok: !!(candidates && Array.isArray(candidates.items)),
      updatedAt: docsAt.reply || null,
      count: (candidates && candidates.items && candidates.items.length) || 0,
      note: candidates ? '' : '未生成待回复候选'
    },
    dingtalk: {
      t: '钉钉会话',
      ok: !!dingtalk,
      updatedAt: docsAt.dingtalk || null,
      count: ((dingtalk && dingtalk.conversations) || []).length,
      note: dingtalk && dingtalk.status === 'degraded' ? '部分数据（采集有缺页）' : (dingtalk ? '' : '未采集')
    },
    today: {
      t: '当日活跃会话',
      ok: !!(today && Array.isArray(today.conversations)),
      updatedAt: docsAt.today || null,
      count: ((today && today.conversations) || []).length,
      note: today ? '' : '未运行当日扫描'
    },
    devata: {
      t: 'Devata 审批 / 任务',
      ok: !!(devata && devata.ok !== false),
      auth: !!(devata && devata.auth),
      stale: !!(devata && devata.ok === false && devata.fetchedAt),
      updatedAt: docsAt.devata || null,
      count: ((devata && devata.approval && devata.approval.items) || []).length
        + ((devata && devata.task && devata.task.items) || []).length,
      note: (devata && devata.note) || (devata ? '' : '未接入')
    },
    oppty: {
      t: '客户找过来',
      ok: !!(oppty && Array.isArray(oppty.items)),
      updatedAt: docsAt.oppty || null,
      count: ((oppty && oppty.items) || []).filter(function (x) { return !((x.ppl || {}).covered); }).length,
      note: (oppty && (oppty.note || ((oppty.sources || {}).minutes || {}).note)) || (oppty ? '' : '未生成商机信号')
    }
  };
  /* 只有本机确实放了 data/<id>.json 才出现在源状态栏，避免给不用飞书的客户挂红点 */
  for (const id of im.ids()) {
    if (!imDocs[id]) continue;
    const r = imRes[id];
    sources[id] = {
      t: (im.providerOf(id) || {}).label || id,
      ok: r.ok,
      updatedAt: r.updatedAt,
      count: r.count,
      note: r.note || ''
    };
  }

  return {
    version: VERSION,
    updatedAt: new Date(now).toISOString(),
    generatedBy: 'scripts/lib/todo · 本机快照聚合（不含凭据）',
    now: now,
    stats: {
      pending: active.length,
      overdue: byBucket.overdue,
      today: byBucket.today,
      tomorrow: byBucket.tomorrow,
      week: byBucket.week,
      later: byBucket.later,
      high: active.filter(function (x) { return x.priority === 'high'; }).length,
      atMe: active.filter(function (x) { return x.atMe; }).length,
      closed: closedOut.length,
      events: events.length,
      bySrc: bySrc,
      byBucket: byBucket
    },
    sources: sources,
    items: active,
    closed: closedOut,
    events: events
  };
}

function build(opts) {
  const o = opts || {};
  const root = o.root || path.join(__dirname, '..', '..', '..');
  const now = Number(o.now) || Date.now();
  const dataDir = path.join(root, 'data');
  const dingtalk = o.dingtalk !== undefined ? o.dingtalk : readJson(path.join(dataDir, 'dingtalk.json'));
  const today = o.today !== undefined ? o.today : readJson(path.join(dataDir, 'dingtalk-today.json'));
  const candidates = o.candidates !== undefined ? o.candidates : readJson(path.join(dataDir, 'reply-candidates.json'));
  const devata = o.devata !== undefined ? o.devata : readJson(path.join(dataDir, 'todo-devata.json'));
  const oppty = o.oppty !== undefined ? o.oppty : readJson(path.join(dataDir, 'oppty.json'));
  let imDocs = o.im;
  if (imDocs === undefined) {
    imDocs = {};
    for (const id of im.ids()) imDocs[id] = im.readSnapshot(root, id);
  }
  let triageRes = o.triage;
  let triageRows = o.triageRows;
  let triageClosed = o.triageClosed;
  if (triageRes === undefined || triageRows === undefined || triageClosed === undefined) {
    const triage = require('../reply/triage');
    const store = require('../reply/store');
    if (triageRes === undefined) triageRes = safe(function () { return triage.tasks(root, { now: now }); }, null);
    const fps = ((candidates && candidates.items) || []).map(function (x) { return x.fp; });
    if (triageRows === undefined) triageRows = safe(function () { return store.triageForFps(fps); }, {});
    if (triageClosed === undefined) {
      triageClosed = safe(function () {
        return store.listTriage({ state: 'done', limit: 40 }).rows
          .concat(store.listTriage({ state: 'ignored', limit: 40 }).rows);
      }, null);
    }
  }
  const state = o.state !== undefined ? o.state : loadState({ home: o.home, stateFile: o.stateFile });
  return compose({
    now: now, dingtalk: dingtalk, today: today, candidates: candidates, devata: devata, oppty: oppty,
    im: imDocs,
    triage: triageRes, triageRows: triageRows, triageClosed: triageClosed, state: state
  });
}

module.exports = {
  VERSION, STATE_FILE, SRC, parseDueText, bucketOf, compose, build,
  loadState, saveState, setState, statePath, dueShape, safeLink
};
