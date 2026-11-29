'use strict';
/*
 * Open Workbench · 待回复上下文取数（纯内存，任何路径都不写文件）
 *
 * 两个渠道都能拿到真上下文，但代价不同，这里如实区分：
 *   wechat   —— 本机解密库已在盘上，直读该会话最近 N 条，零额外成本
 *   dingtalk —— 当日扫描按隐私口径不落正文，发布的会话对象也没有 summary；
 *               改由 dws chat +chat-messages 按 openConversationId 现取（实测无需额外授权）。
 *               只在人点开某条建议时拉一次，绝不进 60s 聚合轮询；拉不到才退回元数据 +
 *               任务摘要（partial:true），由提示词的 gaps 字段显式标出、UI 如实告知。
 *
 * 红线：返回的 messages 只在进程内流转，交 suggest.js 拼进 prompt 送本机 QoderCLI；
 *       调用方不得把它写进 data/ 或日志（日志只记条数与字符数）。
 */
/* 公共核心快照不含本机微信工具：可选加载，缺失时微信支路如实降级为「不可读」。 */
const wx = require('../wxkey-safe').build;
const WX_NOTE = '当前构建不含本机微信读取工具，无法取微信会话上下文';
/* 走 fetch_dingtalk 的 dws 定位链（OW_DWS_BIN/DWS_BIN → ~/.qoderwork → ~/.qoder → PATH），
 * 不用 config bins.dws：那个键指向新版二进制，桥进程内 spawn 会被 esa 企业安全策略按祖先链
 * 恒拒（ENTERPRISE_NOT_AUTHORIZED，见 ~/.qoder/bin/.dws/esa/agent.log）；QoderWork shim 自管
 * OAuth、不经 esa，正是当日扫描在桥内能跑通的原因。若环境里显式设了 DWS_BIN 指回新版，
 * 这里会拿到 no_enterprise 并如实报出，不做绕过。 */
const dtCli = require('../../../tools/fetch/fetch_dingtalk.js');

const DEF = Object.freeze({ maxMsgs: 20, maxChars: 4000, clipPerMsg: 400 });
const DT_DEF = Object.freeze({ dtLimit: 20, dtTimeoutMs: 25000 });
const MSG_DBS = ['message_0.db', 'message_1.db', 'message_2.db'];

function clip(s, n) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}
function budgetTrim(rows, maxChars) {
  /* 从最近往前保留，超预算即停：宁可少给几条也不要截断到半句 */
  const out = [];
  let left = maxChars;
  for (let i = rows.length - 1; i >= 0; i--) {
    const line = rows[i];
    const cost = line.text.length + 24;
    if (left - cost < 0 && out.length) break;
    out.unshift(line);
    left -= cost;
  }
  return out;
}

/* ---------------- 微信：直读解密库 ----------------
 * 表名 = Msg_<md5(user_name)>，同库 Name2Id 反查；发送者 real_sender_id = Name2Id.rowid。
 * 三个消息分库都要找——会话落在哪个库由微信自己决定。
 * 显示名取自 contact.db（remark 优先，其次 nick_name）；取不到就退回 wxid，不猜。 */
function contactNames() {
  if (!wx) return {};
  const db = wx.open('contact.db');
  if (!db) return {};
  try {
    const m = {};
    for (const r of wx.all(db, 'select username, nick_name, remark from contact')) {
      if (!r.username) continue;
      m[r.username] = String(r.remark || '').trim() || String(r.nick_name || '').trim() || r.username;
    }
    return m;
  } finally {
    try { db.close(); } catch (e) { /* 已关 */ }
  }
}

function wechatThread(convId, meWxid, opts) {
  const o = Object.assign({}, DEF, opts || {});
  const id = String(convId || '');
  if (!id) return { ok: false, note: '缺会话 id', messages: [] };
  if (!wx) return { ok: false, note: WX_NOTE, messages: [] };
  const me = String(meWxid || '');
  const table = 'Msg_' + wx.md5(id);
  for (const dbName of MSG_DBS) {
    const db = wx.open(dbName);
    if (!db) continue;
    try {
      const has = wx.all(db, 'select name from sqlite_master where type=? and name=?', ['table', table]);
      if (!has.length) continue;
      const n2i = {};
      for (const r of wx.all(db, 'select rowid, user_name from Name2Id')) n2i[r.rowid] = r.user_name;
      const names = contactNames();
      const rows = wx.all(db,
        'select create_time, local_type, real_sender_id, message_content, WCDB_CT_message_content from "' + table
        + '" order by create_time desc limit ?', [o.maxMsgs * 2]);
      const out = [];
      for (const r of rows) {
        const lt = Number(r.local_type);
        /* 系统提示与撤回不是对话内容，喂给模型只会让它误判「对方说了什么」 */
        if (lt === 10000 || lt === 10002) continue;
        const raw = wx.text(r.message_content, r.WCDB_CT_message_content);
        if (!raw) continue;
        /* 群消息正文形如 "wxid_xxx:\n实际内容"，单聊没有前缀 —— 先去前缀再交给 snippet，
         * 因为 snippet 会把换行压成空格，顺序反了就剥不掉前缀了 */
        let body = String(raw);
        let senderId = n2i[r.real_sender_id] || '';
        const m = /^([A-Za-z0-9_@.-]+):\n([\s\S]*)$/.exec(body);
        if (m) { senderId = senderId || m[1]; body = m[2]; }
        /* 非纯文本（图片/链接/文件/引用回复）走 build.js 的 snippet：只出类型标签或标题，
         * 绝不把原始 XML 塞进 prompt——既撑爆字符预算又污染上下文 */
        body = clip(lt === 1 ? body : wx.snippet(body, lt, o.clipPerMsg), o.clipPerMsg);
        if (!body) continue;
        const mine = !!me && senderId === me;
        out.push({
          t: Number(r.create_time) * 1000,
          mine: mine,
          /* 单聊里对方就是会话本身；群里才需要逐条区分发言人 */
          name: mine ? '' : (names[senderId] || (id.endsWith('@chatroom') ? senderId : (names[id] || ''))),
          text: body
        });
        if (out.length >= o.maxMsgs) break;
      }
      if (!out.length) continue;
      out.reverse();                                     /* 库里取的是倒序，翻回时间正序 */
      return { ok: true, channel: 'wechat', messages: budgetTrim(out, o.maxChars), truncated: rows.length > out.length };
    } finally {
      try { db.close(); } catch (e) { /* 已关 */ }
    }
  }
  return { ok: false, note: '本机解密库里找不到该会话（可能超出 90 天窗口，或库未重解密）', messages: [] };
}

/* 只取「对方最后一条消息」的纯文本，供聚合层做寒暄判定（零模型调用）。
 * 与 wechatThread 不同：不读 contact.db、不取整段上下文——判定只需要最后一句，
 * 且文本只在进程内流转、不落盘（判定结果才落盘，见 reply/index.js 的 follow 字段）。 */
function lastPeerMessage(convId, meWxid, opts) {
  const o = Object.assign({}, DEF, opts || {});
  const id = String(convId || '');
  if (!id) return { ok: false, text: '' };
  if (!wx) return { ok: false, text: '' };
  const me = String(meWxid || '');
  const table = 'Msg_' + wx.md5(id);
  for (const dbName of MSG_DBS) {
    const db = wx.open(dbName);
    if (!db) continue;
    try {
      const has = wx.all(db, 'select name from sqlite_master where type=? and name=?', ['table', table]);
      if (!has.length) continue;
      const n2i = {};
      for (const r of wx.all(db, 'select rowid, user_name from Name2Id')) n2i[r.rowid] = r.user_name;
      const rows = wx.all(db,
        'select create_time, local_type, real_sender_id, message_content, WCDB_CT_message_content from "' + table
        + '" order by create_time desc limit ?', [o.maxMsgs]);
      for (const r of rows) {
        const lt = Number(r.local_type);
        if (lt === 10000 || lt === 10002) continue;
        let body = String(wx.text(r.message_content, r.WCDB_CT_message_content) || '');
        let senderId = n2i[r.real_sender_id] || '';
        const m = /^([A-Za-z0-9_@.-]+):\n([\s\S]*)$/.exec(body);
        if (m) { senderId = senderId || m[1]; body = m[2]; }
        if (me && senderId === me) continue;   /* 跳过我自己说的，找还在等回的那一句 */
        return { ok: true, text: clip(body, o.clipPerMsg), t: Number(r.create_time) * 1000, type: lt };
      }
      return { ok: true, text: '', t: 0, type: 0 };
    } finally {
      try { db.close(); } catch (e) { /* 已关 */ }
    }
  }
  return { ok: false, text: '' };
}

/* ---------------- 钉钉：dws 现取，失败退回快照元数据 ---------------- */
function dtMetaThread(conv, opts) {
  const o = Object.assign({}, DEF, opts || {});
  const c = conv || {};
  const lines = [];
  if (c.summary) lines.push({ t: c.lastMsgAtMs || 0, mine: false, name: c.lastSender || '', text: clip(c.summary, o.clipPerMsg) });
  for (const t of (c.tasks || []).slice(0, 4)) {
    if (t && t.summary) lines.push({ t: t.atMs || 0, mine: false, name: t.sender || '', text: clip(t.summary, o.clipPerMsg) });
  }
  if (!lines.length) return { ok: true, channel: 'dingtalk', messages: [], partial: true, note: '当日快照没有可用摘要' };
  lines.sort((a, b) => a.t - b.t);
  return { ok: true, channel: 'dingtalk', messages: budgetTrim(lines, o.maxChars), partial: true, via: 'snapshot' };
}

function dtErrOf(res) {
  const json = (res && res.json) || {};
  /* shim 的业务失败是 {success:false, errorCode, errorMsg}，fetch_dingtalk.dws 会当成功返回 */
  const biz = json.success === false ? json : null;
  const msg = String((biz && (biz.errorMsg || biz.errorCode)) || (res && res.message) || (res && res.code) || 'dws 调用失败');
  const code = (biz && biz.errorCode) || (res && res.code) || '';
  const kind = (res && res.auth) || /not_authenticated|未登录|auth login/i.test(msg + code) ? 'need_auth'
    : /ENTERPRISE_NOT_AUTHORIZED|no_enterprise/i.test(msg + code) ? 'no_enterprise' : 'dws-error';
  return { note: msg.slice(0, 160), code: kind, raw: String(code).slice(0, 60) };
}
function runDt(args, timeoutMs) { return dtCli.dws(args, timeoutMs); }
/* createTime 是本地时区的 "YYYY-MM-DD HH:mm:ss"；用 Date.parse 会当 UTC，差 8 小时会让模型判错「隔了多久」 */
function parseStamp(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(String(v == null ? '' : v));
  if (m) return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
  const n = Number(v);
  if (!n) return 0;
  return n > 1e12 ? n : n * 1000;
}
function fmtStamp(ms) {
  const d = new Date(ms), p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' '
    + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}
/* 「我」按显示名比对（与 tools/fetch/dingtalk_today.js 的 nameIsMe 同口径）：
 * 快照只发布 me.names，不发布我的 openDingTalkId，拿 id 比反而永远匹配不上。 */
async function dingtalkFetch(convId, meNames, opts) {
  const o = Object.assign({}, DEF, DT_DEF, opts || {});
  const id = String(convId || '');
  if (!id) return { ok: false, note: '缺会话 id', messages: [] };
  if (o.dtFetch === false) return { ok: false, note: '钉钉现取已关停', messages: [] };
  const run = o.run || runDt;
  const nowMs = (o.now || Date.now)();
  /* direction=older + time=now：从当下往回取最近 N 条（单聊 cid 也走 --group，实测通用） */
  const args = ['chat', 'message', 'list', '--group', id, '--time', fmtStamp(nowMs),
    '--direction', 'older', '--limit', String(o.dtLimit), '--format', 'json'];
  const res = await run(args, o.dtTimeoutMs);
  if (!res || !res.ok) { const e = dtErrOf(res); return { ok: false, note: e.note, code: e.code, messages: [] }; }
  if (res.json && res.json.success === false) { const e = dtErrOf(res); return { ok: false, note: e.note, code: e.code, messages: [] }; }
  const rows = (((res.json || {}).result) || {}).messages || [];
  const names = Array.isArray(meNames) ? meNames : [];
  const out = [];
  /* 发言人显示名 → openDingTalkId（仅内存）：本体找人后要 @ 对方，真 @ 需要这个 id；
   * 名单只覆盖近期在群里发过言的人，没人发言的成员后续由发送前的兜底解析处理 */
  const senderIds = {};
  for (const m of rows) {
    const text = clip(m && m.content, o.clipPerMsg);
    const sender = String((m && m.sender) || '');
    const oid = String((m && m.senderOpenDingTalkId) || '');
    if (sender && oid && !senderIds[sender]) senderIds[sender] = oid;
    if (!text) continue;                    /* 图片/文件等非文本消息不进 prompt */
    const mine = names.indexOf(sender) >= 0;
    out.push({ t: parseStamp(m && m.createTime), mine: mine, name: mine ? '' : sender, text: text });
  }
  if (!out.length) return { ok: false, note: '该会话没有可读的文本消息', messages: [] };
  out.sort(function (a, b) { return a.t - b.t; });
  return {
    ok: true, channel: 'dingtalk', messages: budgetTrim(out.slice(-o.maxMsgs), o.maxChars),
    partial: false, via: 'dws', count: rows.length, senderIds: senderIds
  };
}
async function dingtalkThread(item, extra, opts) {
  const ex = extra || {};
  const got = await dingtalkFetch(item && item.convId, ex.meNames, opts);
  if (got.ok && got.messages.length) return got;
  const meta = dtMetaThread(ex.conv, opts);
  if (meta.messages.length) return Object.assign(meta, { note: '钉钉现取未拿到消息（' + (got.note || '无') + '），退回当日快照摘要' });
  return {
    ok: true, channel: 'dingtalk', messages: [], partial: true,
    note: '钉钉现取未拿到消息（' + (got.note || '无') + '），当日快照也没有可用摘要'
  };
}

/* 统一出口：按渠道分发，返回 {ok, channel, messages, partial?, note?}
 * extra = { meWxid }（微信）| { conv, meNames }（钉钉：当日扫描的会话元数据 + 我的显示名）
 * 钉钉支路要跑 dws 子进程，所以这里是 async（微信支路仍是同步读盘，await 无副作用）。 */
async function threadOf(item, extra, opts) {
  if (!item) return { ok: false, note: '候选不存在', messages: [] };
  if (item.channel === 'wechat') return wechatThread(item.convId, (extra || {}).meWxid, opts);
  if (item.channel === 'dingtalk') return dingtalkThread(item, extra, opts);
  return { ok: false, note: '未知渠道 ' + item.channel, messages: [] };
}

/* 拼进 prompt 的纯文本形态：时间 + 发言人 + 正文，一行一条。
 * 「我」用固定标记而不是真实姓名，避免把本机身份带进模型上下文。
 * 时间用本机时区而非 toISOString 的 UTC：模型要据此判断「隔了多久」，差 8 小时会判错。 */
function stampLocal(ms) {
  const d = new Date(ms), p = n => String(n).padStart(2, '0');
  return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}
function render(messages) {
  return (messages || []).map(function (m) {
    const who = m.mine ? '我' : (m.name ? '对方(' + m.name + ')' : '对方');
    return (m.t ? '[' + stampLocal(m.t) + '] ' : '') + who + '：' + m.text;
  }).join('\n');
}

module.exports = {
  threadOf, wechatThread, dingtalkThread, dingtalkFetch, dtMetaThread, dtErrOf, parseStamp, fmtStamp,
  contactNames, lastPeerMessage, render, stampLocal, clip, budgetTrim, DEF, DT_DEF, MSG_DBS
};
