'use strict';
/*
 * Open Workbench · Waker 微信接入（/waker 路由 + 草稿引擎）
 *
 * 定位：把 QoderWake 的 Waker 绑定到本人微信的某个群聊 / 单聊，用该 Waker 拟回复草稿。
 *   · 事实源在 QoderWake：本地只存「会话 ↔ Waker」绑定与问答复元数据（store.js，OW_HOME/waker.db）；
 *   · 会话清单与上下文复用既有链路：data/wechat.json（会话名/最后时间）+ lib/reply/context.js（直读解密库）；
 *   · P0 只产出**草稿**：不发送、不点微信 UI。微信侧真发送需要侧车与落地校验（P1/P2），
 *     没有通道时页面只给「复制 / 打开微信」，与 reply 的既有口径一致；
 *   · 草稿正文只驻进程内存（与 twin 的放行草稿同口径）；日志只记会话哈希、长度与耗时。
 *
 * 两处调用方：
 *   ① 消息中心「AI 建议回复」：会话已绑定 Waker 时改由 Waker 拟稿（reply/suggest.js 注入 waker）；
 *   ② 微信页「分身绑定」：手工绑定/解绑，并可对某会话立即试拟一条草稿。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const clientMod = require('./client');
const storeMod = require('./store');
const replyContext = require('../reply/context');

const DEF = Object.freeze({
  maxMsgs: 20,
  maxChars: 4000,
  clipPerMsg: 400,
  waitSeconds: 240,
  draftTtlMs: 10 * 60 * 1000,
  draftCap: 60,
  wakersTtlMs: 30 * 1000,
  maxListed: 300
});

function bodyOf(ctx) { return ctx && ctx.body && typeof ctx.body === 'object' ? ctx.body : {}; }
function pathOf(ctx) {
  if (ctx && ctx.u && typeof ctx.u.pathname === 'string') return ctx.u.pathname;
  return String((ctx && ctx.url) || '').split('?')[0];
}
function qp(ctx, k) {
  if (ctx && ctx.u && ctx.u.searchParams) return String(ctx.u.searchParams.get(k) || '');
  return '';
}
function sha(s, n) { return crypto.createHash('sha256').update(String(s == null ? '' : s), 'utf8').digest('hex').slice(0, n || 16); }
function readJson(fp) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; } }
function cleanText(s, max) {
  let t = String(s == null ? '' : s).trim();
  const fence = /^```[A-Za-z]*\s*\n([\s\S]*?)\n```$/.exec(t);
  if (fence) t = fence[1].trim();
  if (t.startsWith('{')) {
    try {
      const j = JSON.parse(t);
      if (j && typeof j.text === 'string') t = j.text.trim();
    } catch (e) { /* 不是 JSON，按纯文本处理 */ }
  }
  t = t.replace(/^\s*(?:回复|草稿|答复)[:：]\s*/, '');
  if (/^["“「].*["”」]$/.test(t)) t = t.slice(1, -1).trim();
  return t.length > (max || 600) ? t.slice(0, max || 600) : t;
}

function create(opts) {
  const o = opts || {};
  const root = o.root || path.join(__dirname, '..', '..', '..');
  const cfg = Object.assign({}, DEF, o.cfg || {});
  const now = typeof o.now === 'function' ? o.now : (() => Date.now());
  const log = typeof o.log === 'function' ? o.log : null;
  const CL = o.client || clientMod.create();
  const CONTEXT = o.context || replyContext;

  let ST = o.store || null;
  let storeNote = '';
  if (!ST) {
    try { ST = storeMod.open(o.storeOpts); } catch (e) { storeNote = String((e && e.message) || e).slice(0, 120); }
  }

  /* 草稿正文只在这里：key = convId|对话指纹，重启即失（与 twin / reply 的内存草稿同口径） */
  const drafts = new Map();
  function draftGet(key) {
    const d = drafts.get(key);
    if (!d) return null;
    if (now() - d.at > cfg.draftTtlMs) { drafts.delete(key); return null; }
    return d;
  }
  function draftSet(key, entry) {
    drafts.set(key, entry);
    while (drafts.size > cfg.draftCap) drafts.delete(drafts.keys().next().value);
  }

  let wakersCache = { at: 0, items: null };
  async function wakers(force) {
    const t = now();
    if (!force && wakersCache.items && t - wakersCache.at < cfg.wakersTtlMs) return { ok: true, items: wakersCache.items, cached: true };
    try {
      const items = await CL.listWakers();
      wakersCache = { at: t, items: items };
      return { ok: true, items: items, cached: false };
    } catch (e) {
      return { ok: false, code: (e && e.code) || 'cli_error', note: String((e && e.message) || e).slice(0, 160), items: [] };
    }
  }

  function snapshot() {
    const doc = readJson(path.join(root, 'data', 'wechat.json'));
    if (!doc || !doc.updatedAt) return { available: false, doc: null, reason: '微信数据尚未生成（先在本机跑 tools/wxkey 取密钥并解密）' };
    return { available: true, doc: doc, reason: '' };
  }
  function meWxid() {
    const s = snapshot();
    return String(((s.doc || {}).me || {}).wxid || '');
  }
  function conversations() {
    const s = snapshot();
    if (!s.available) return { available: false, reason: s.reason, items: [] };
    const doc = s.doc;
    const bound = {};
    for (const b of (ST ? ST.listBindings() : [])) bound[b.chatId] = b;
    const out = [];
    for (const g of doc.groups || []) {
      if (!g || !g.id) continue;
      out.push({
        convId: String(g.id), name: String(g.name || g.id), kind: 'group',
        custKeys: Array.isArray(g.custKeys) ? g.custKeys.slice(0, 8) : [],
        memberCount: Number(g.memberCount) || 0,
        lastAt: Number(g.lastMsgAt) || 0, unread: Number(g.unread) || 0,
        msg30: Number((g.msg || {}).d30) || 0, waker: bound[String(g.id)] || null
      });
    }
    for (const x of doc.singles || []) {
      if (!x || !x.id) continue;
      out.push({
        convId: String(x.id), name: String(x.name || x.id), kind: 'private',
        custKeys: [], memberCount: 0,
        lastAt: Number(x.lastMsgAt) || 0, unread: Number(x.unread) || 0,
        msg30: Number((x.msg || {}).d30) || 0, waker: bound[String(x.id)] || null
      });
    }
    out.sort((a, b) => (b.waker ? 1 : 0) - (a.waker ? 1 : 0) || b.lastAt - a.lastAt);
    return { available: true, me: doc.me || {}, updatedAt: doc.updatedAt, items: out };
  }
  function convOf(convId) {
    const id = String(convId || '');
    const all = conversations();
    return all.items.filter(x => x.convId === id)[0] || null;
  }

  /* 供 reply/suggest 同步查询：只要生效中的草稿绑定 */
  function bindingFor(convId) {
    if (!ST) return null;
    const b = ST.getBinding(String(convId || ''));
    return b && b.enabled && b.mode === 'draft' ? b : null;
  }

  function promptOf(d) {
    const max = Math.max(60, Number(d.maxChars) || 200);
    const kindTxt = d.kind === 'private' ? '单聊' : '群聊';
    const lines = (d.msgs || []).map(m => (m.mine ? '我' : (m.name || '对方')) + '：' + String(m.text || '').replace(/\s+/g, ' ').trim()).join('\n');
    const parts = [
      '你在 Open Workbench 里以用户本人的身份起草一条微信' + kindTxt + '回复，会话名「' + String(d.convName || '').slice(0, 60) + '」。',
      '输出要求：',
      '1. 只输出可以直接发送的回复正文：纯文本，不用 Markdown 标题/代码块/列表符号，不要解释，不要加引号或“回复：”前缀。',
      '2. 用第一人称，语气自然、简洁；不超过 ' + max + ' 字。',
      '3. 只回应需要接话的内容；不编造事实，不承诺价格、合同、交付时间等未确认事项；缺关键信息时用一句话直接问对方。',
      '4. 不 @ 任何人，不写表情符号。'
    ];
    if (d.rules) parts.push('【本类会话的特别要求】', String(d.rules).trim());
    if (d.contextText) parts.push('【背景资料】', String(d.contextText).trim().slice(0, 2000));
    parts.push('以下是最近的会话记录（“我”＝用户本人）：', lines);
    return parts.join('\n');
  }

  /* 一次拟稿：绑定的 Waker 以本会话为上下文回一段可直接发送的文本。
   * 返回 {ok:true,text,ms,waker,sessionId,fp,cached} 或 {ok:false,code,note} */
  async function draftFor(d) {
    if (!ST) return { ok: false, code: 'store_unavailable', note: storeNote || '绑定库不可用' };
    const convId = String((d && d.convId) || '');
    if (!convId) return { ok: false, code: 'bad_request', note: '缺会话 id' };
    const b = ST.getBinding(convId);
    if (!b) return { ok: false, code: 'not_bound', note: '该会话还没有绑定 Waker' };
    if (!b.enabled) return { ok: false, code: 'disabled', note: '该绑定已停用' };
    if (b.mode !== 'draft') return { ok: false, code: 'mode_unsupported', note: 'P0 只支持草稿模式' };
    const msgs = Array.isArray(d.msgs) ? d.msgs.filter(m => m && m.text) : [];
    if (!msgs.length) return { ok: false, code: 'no_context', note: d.note || '取不到该会话的消息' };
    const last = msgs[msgs.length - 1];
    const fp = sha([convId, last.t || 0, last.mine ? 'me' : (last.name || ''), last.text].join('|'), 16);
    const key = convId + '|' + fp;
    const hit = d.again ? null : draftGet(key);
    if (hit) return Object.assign({ cached: true }, hit, { ok: true });

    const t0 = now();
    let r;
    try {
      r = await CL.ask({
        wakerId: b.wakerAgentId,
        message: promptOf({ convName: d.convName, kind: d.kind, msgs: msgs, rules: d.rules, contextText: d.contextText, maxChars: d.maxChars }),
        sessionId: b.sessionId,
        baseline: b.lastSequence,
        title: '微信回复草稿 · ' + String(d.convName || convId).slice(0, 40),
        timeoutSeconds: Number(d.timeoutSeconds) || cfg.waitSeconds
      });
    } catch (e) {
      const ms = Math.max(0, now() - t0);
      const code = (e && e.code) || 'waker_error';
      try { ST.recordRun({ bindingId: convId, chatId: convId, wakerAgentId: b.wakerAgentId, msgHash: fp, state: 'error', errorCode: code, latencyMs: ms, at: now() }); } catch (e2) { /* 旁路 */ }
      if (log) log('waker.draft fail conv=' + sha(convId, 8) + ' code=' + code + ' ms=' + ms + ' msgs=' + msgs.length);
      return { ok: false, code: code, note: String((e && e.message) || e).slice(0, 200) };
    }
    const ms = Math.max(0, now() - t0);
    const text = cleanText(r.text, 600);
    if (!text) {
      try { ST.recordRun({ bindingId: convId, chatId: convId, wakerAgentId: b.wakerAgentId, msgHash: fp, state: 'error', errorCode: 'empty_reply', latencyMs: ms, at: now() }); } catch (e) { /* 旁路 */ }
      return { ok: false, code: 'empty_reply', note: 'Waker 没有产出可用的回复文本' };
    }
    try {
      ST.markSeen(convId, { sessionId: r.sessionId, lastSequence: r.sequence, cursorTs: Math.floor(Number(last.t || now()) / 1000) || 0, lastRunAt: now() });
      ST.recordRun({ bindingId: convId, chatId: convId, wakerAgentId: b.wakerAgentId, msgHash: fp, state: 'draft', latencyMs: ms, sessionId: r.sessionId, at: now() });
    } catch (e) { /* 记录是旁路，不影响本次草稿 */ }
    const entry = { text: text, at: now(), ms: ms, waker: { agentId: b.wakerAgentId, name: b.wakerName }, sessionId: r.sessionId, fp: fp };
    draftSet(key, entry);
    if (log) log('waker.draft ok conv=' + sha(convId, 8) + ' waker=' + sha(b.wakerAgentId, 6) + ' ms=' + ms + ' len=' + text.length + ' msgs=' + msgs.length);
    return Object.assign({ ok: true, cached: false }, entry);
  }

  /* 手工试拟（微信页）：会话必须在当前快照里，上下文直读解密库 */
  async function draftOfConv(convId, extra) {
    const conv = convOf(convId);
    if (!conv) return { ok: false, code: 'not_found', note: '该会话不在当前微信数据里（先同步一次）' };
    const thread = CONTEXT.wechatThread(conv.convId, meWxid(), { maxMsgs: cfg.maxMsgs, maxChars: cfg.maxChars, clipPerMsg: cfg.clipPerMsg });
    if (!thread.ok || !thread.messages.length) return { ok: false, code: 'no_context', note: thread.note || '取不到该会话的消息' };
    return draftFor({
      convId: conv.convId, convName: conv.name, kind: conv.kind, msgs: thread.messages,
      again: !!(extra && extra.again), maxChars: (extra && extra.maxChars) || 200
    });
  }

  /* ---------------- 路由 ---------------- */
  async function handle(ctx) {
    const send = ctx.send;
    const m = String(ctx.m || 'GET').toUpperCase();
    const p = pathOf(ctx);
    if (!/^\/waker(\/|$)/.test(p)) return false;
    const B = bodyOf(ctx);
    /* 返回 true = 本服务已接管；桥据此短路后续路由（返回 undefined 会让请求继续往下走） */
    const ok = (obj) => { send(200, Object.assign({ ok: true }, obj || {})); return true; };
    const err = (code, obj) => { send(code, Object.assign({ ok: false }, obj || {})); return true; };
    const noStore = () => {
      if (ST) return false;
      err(503, { code: 'store_unavailable', note: storeNote || '本机绑定库不可用（需 Node ≥ 22.5）' });
      return true;
    };

    try {
      if (m === 'GET' && p === '/waker/status') {
        let st = { installed: !!CL.installed, running: false, reachable: false, version: '', agents: 0, sessions: 0, error: '' };
        try { st = await CL.status(); } catch (e) { st.error = String((e && e.message) || e).slice(0, 160); }
        return ok({
          available: !!st.installed && !st.error,
          bin: CL.installed ? path.basename(CL.bin) : '',
          status: st,
          store: ST ? path.basename(ST.file) : '',
          storeNote: storeNote,
          counts: ST ? ST.counts() : { bindings: 0, drafts: 0, errors: 0 },
          cachedDrafts: drafts.size
        });
      }
      if (m === 'GET' && p === '/waker/wakers') {
        const w = await wakers(qp(ctx, 'refresh') === '1');
        if (!w.ok) return err(503, { code: w.code, note: w.note, items: [] });
        return ok({ items: w.items, cached: !!w.cached });
      }
      if (m === 'GET' && p === '/waker/conversations') {
        const all = conversations();
        if (!all.available) return ok({ available: false, reason: all.reason, items: [] });
        const kind = qp(ctx, 'kind');
        const q = qp(ctx, 'q').trim().toLowerCase();
        const boundOnly = qp(ctx, 'bound') === '1';
        let items = all.items;
        if (kind === 'group' || kind === 'private') items = items.filter(x => x.kind === kind);
        if (boundOnly) items = items.filter(x => !!x.waker);
        if (q) items = items.filter(x => x.name.toLowerCase().indexOf(q) >= 0 || x.convId.toLowerCase().indexOf(q) >= 0);
        return ok({
          available: true, me: all.me, updatedAt: all.updatedAt,
          total: items.length, items: items.slice(0, cfg.maxListed)
        });
      }
      if (m === 'GET' && p === '/waker/bindings') {
        if (noStore()) return;
        return ok({ items: ST.listBindings(), counts: ST.counts() });
      }
      if (m === 'POST' && p === '/waker/bindings') {
        if (noStore()) return;
        const convId = String(B.convId || '').slice(0, 128);
        const wakerAgentId = String(B.wakerAgentId || '').slice(0, 128);
        if (!convId || !wakerAgentId) return err(400, { code: 'bad_request', note: '缺 convId / wakerAgentId' });
        if (B.mode && B.mode !== 'draft') return err(400, { code: 'mode_unsupported', note: 'P0 只支持草稿模式（不自动发送）' });
        const conv = convOf(convId);
        if (!conv) return err(400, { code: 'conv_unknown', note: '该会话不在当前微信数据里：先同步微信数据再绑定' });
        const w = await wakers(false);
        if (!w.ok) return err(503, { code: w.code, note: '读取 Waker 列表失败：' + w.note });
        const hit = w.items.filter(x => x.id === wakerAgentId)[0];
        if (!hit) return err(400, { code: 'waker_not_found', note: 'Waker 不在本机 QoderWake 列表里' });
        const saved = ST.upsertBinding({
          chatId: conv.convId, chatName: conv.name, kind: conv.kind,
          wakerAgentId: hit.id, wakerName: hit.name, mode: 'draft',
          trigger: B.trigger === 'all' ? 'all' : 'at', enabled: B.enabled !== false,
          cursorTs: Math.floor(now() / 1000), now: now()
        });
        if (log) log('waker.bind conv=' + sha(conv.convId, 8) + ' waker=' + sha(hit.id, 6) + ' kind=' + conv.kind);
        return ok({ binding: saved, waker: { agentId: hit.id, name: hit.name } });
      }
      if (m === 'POST' && p === '/waker/bindings/remove') {
        if (noStore()) return;
        const convId = String(B.convId || '').slice(0, 128);
        if (!convId) return err(400, { code: 'bad_request', note: '缺 convId' });
        ST.deleteBinding(convId);
        if (log) log('waker.unbind conv=' + sha(convId, 8));
        return ok({ convId: convId });
      }
      if (m === 'POST' && p === '/waker/bindings/toggle') {
        if (noStore()) return;
        const convId = String(B.convId || '').slice(0, 128);
        if (!convId) return err(400, { code: 'bad_request', note: '缺 convId' });
        const b = ST.setEnabled(convId, B.enabled !== false);
        if (!b) return err(404, { code: 'not_found', note: '绑定不存在' });
        return ok({ binding: b });
      }
      if (m === 'POST' && p === '/waker/drafts') {
        const convId = String(B.convId || '').slice(0, 128);
        if (!convId) return err(400, { code: 'bad_request', note: '缺 convId' });
        if (!CL.installed) return err(503, { code: 'cli_missing', note: '未找到本机 qoderwake（QODERWAKE_BIN / ~/.qoderwake / PATH）' });
        const r = await draftOfConv(convId, { again: B.again === true, maxChars: Number(B.maxChars) || 200 });
        if (!r.ok) return err(r.code === 'not_bound' || r.code === 'not_found' ? 404 : r.code === 'no_context' ? 422 : 200, r);
        return ok({ convId: convId, text: r.text, ms: r.ms, waker: r.waker, cached: !!r.cached });
      }
      if (m === 'GET' && p === '/waker/runs') {
        if (noStore()) return;
        return ok({ items: ST.listRuns(Number(qp(ctx, 'limit')) || 30) });
      }
      return err(404, { code: 'not_found', note: '未知 /waker 路由' });
    } catch (e) {
      if (log) log('waker.route fail ' + String((e && e.message) || e).slice(0, 120));
      return err(500, { code: 'internal', note: String((e && e.message) || e).slice(0, 160) });
    }
  }

  function state() {
    return {
      available: !!CL.installed,
      client: { bin: CL.installed ? path.basename(CL.bin) : '', installed: !!CL.installed },
      store: ST ? { file: ST.file, counts: ST.counts() } : { file: '', counts: null, note: storeNote },
      cachedDrafts: drafts.size, wakersCached: (wakersCache.items || []).length
    };
  }
  function close() { drafts.clear(); if (o.store == null && ST) { try { ST.close(); } catch (e) { /* 已关 */ } } }

  return { handle, state, bindingFor, draftFor, conversations, meWxid, close, drafts: drafts, client: CL, store: ST };
}

module.exports = { create, DEF, cleanText };
