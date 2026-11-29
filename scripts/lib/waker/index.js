'use strict';
/*
 * Open Workbench · Waker 微信接入（/waker 路由 + 草稿引擎）
 *
 * 定位：把 QoderWake 的 Waker 绑定到本人微信的某个群聊 / 单聊，用该 Waker 拟回复草稿。
 *   · 事实源在 QoderWake：本地存「会话 ↔ Waker」绑定与逐条回复明细（store.js，OW_HOME/waker.db）；
 *   · 会话清单与上下文复用既有链路：data/wechat.json（会话名/最后时间）+ lib/reply/context.js（直读解密库）；
 *   · P0 只产出**草稿**：不发送、不点微信 UI。微信侧真发送需要侧车与落地校验（P1/P2），
 *     没有通道时页面只给「复制 / 打开微信」，与 reply 的既有口径一致；
 *   · 回复明细（问、AI 原稿、实际发送、拦截原因、人工结论）只落本机 0600 库供审计，不上传、不进日志。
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
const policy = require('../twin/policy');
const senderMod = require('../wechat/sender');

const DEF = Object.freeze({
  maxMsgs: 20,
  maxChars: 4000,
  clipPerMsg: 400,
  waitSeconds: 90,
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
/* 审计明细：保留原文与换行，只做长度截断；页面按文本节点渲染 */
function clipRaw(s, max) {
  const t = String(s == null ? '' : s);
  return t.length > (max || 4000) ? t.slice(0, max || 4000) : t;
}
function contextOf(msgs) {
  return (Array.isArray(msgs) ? msgs : []).slice(-20).map(m => ({
    t: Number(m && m.t) || 0,
    mine: !!(m && m.mine),
    name: clipRaw(m && m.name, 80),
    text: clipRaw(m && m.text, 1000)
  }));
}
function inboundOf(msgs) {
  const list = Array.isArray(msgs) ? msgs : [];
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i];
    if (m && !m.mine && String(m.text || '').trim()) return clipRaw(m.text, 2000);
  }
  const last = list[list.length - 1];
  return last ? clipRaw(last.text, 2000) : '';
}

function create(opts) {
  const o = opts || {};
  const root = o.root || path.join(__dirname, '..', '..', '..');
  const cfg = Object.assign({}, DEF, o.cfg || {});
  const now = typeof o.now === 'function' ? o.now : (() => Date.now());
  const log = typeof o.log === 'function' ? o.log : null;
  const CL = o.client || clientMod.create();
  const CONTEXT = o.context || replyContext;
  const cfgFn = typeof o.cfgFn === 'function' ? o.cfgFn
    : (() => { try { return require('../config').load(); } catch (e) { return {}; } });
  /* 拟稿通道微调（config.waker）：微信回复默认走快模型 + 低推理；超时到点即失败重试 */
  function wakerTuning() {
    let w = {};
    try { w = (cfgFn() || {}).waker || {}; } catch (e) { /* 配置不可读时用内置口径 */ }
    return {
      model: String(w.model == null ? '' : w.model).trim(),
      reasoningEffort: String(w.reasoningEffort == null ? '' : w.reasoningEffort).trim(),
      timeoutSeconds: Math.max(30, Math.min(Number(w.timeoutSeconds) || cfg.waitSeconds, 600))
    };
  }
  const SENDER = o.sender || senderMod.create({
    home: o.home, workDir: o.workDir, cfg: cfgFn,
    root: root,
    convs: () => conversations(),
    log: log ? (m => log(m)) : null
  });
  let autoSvc = null;   /* 由桥注入：/waker/auto 查看与手动触发都转给它 */

  let ST = o.store || null;
  let storeNote = '';
  if (!ST) {
    try { ST = storeMod.open(o.storeOpts); } catch (e) { storeNote = String((e && e.message) || e).slice(0, 120); }
  }

  /* 「发送到微信」用的草稿缓存：key = convId|对话指纹，重启即失；审计用的回复明细另存本机库 */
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
    if (!doc || !doc.updatedAt) return { available: false, doc: null, reason: '微信数据尚未生成（本机构建不含密钥工具；可把生成的 data/wechat.json 快照放进数据目录）' };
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

  /* 供 reply/suggest 同步查询：生效中的绑定（草稿与接管两种模式都算） */
  function bindingFor(convId) {
    if (!ST) return null;
    const b = ST.getBinding(String(convId || ''));
    return b && b.enabled && (b.mode === 'draft' || b.mode === 'auto') ? b : null;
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

  /* 新消息一到先落「已收到」：拟稿要烧模型、几十秒起步，执行记录不该等模型返回才出现。
   * 同一条消息（同 fp）只落一次；worker 真正拟稿时再由 draftFor 把同一行推进到拟稿中。 */
  function recordReceipt(d) {
    if (!ST) return { ok: false, code: 'store_unavailable' };
    const q = d || {};
    const convId = String(q.convId || '');
    const msgs = Array.isArray(q.msgs) ? q.msgs.filter(m => m && m.text) : [];
    if (!convId || !msgs.length) return { ok: false, code: 'no_context' };
    const b = ST.getBinding(convId);
    if (!b) return { ok: false, code: 'not_bound' };
    const last = msgs[msgs.length - 1];
    const fp = sha([convId, last.t || 0, last.mine ? 'me' : (last.name || ''), last.text].join('|'), 16);
    const prior = ST.getRunByHash(convId, fp);
    if (prior) return { ok: true, fp: fp, existed: true, state: prior.state, runId: prior.id };
    const kind = q.kind || b.kind || '';
    let id = 0;
    try {
      id = ST.recordRun({
        bindingId: convId, chatId: convId, wakerAgentId: b.wakerAgentId, msgHash: fp,
        chatName: q.convName || b.chatName || '', kind: kind,
        origin: q.origin === 'manual' ? 'manual' : 'auto',
        trigger: q.trigger === 'all' || q.trigger === 'at' ? q.trigger : (kind === 'private' ? 'all' : (b.trigger || 'at')),
        inboundText: inboundOf(msgs), context: contextOf(msgs),
        state: 'received', at: now()
      });
      if (id) ST.addRunEvent({ runId: id, action: 'received', actor: 'auto', note: '收到新消息', at: now() });
    } catch (e) { /* 记录是旁路 */ }
    return { ok: !!id, fp: fp, existed: false, state: 'received', runId: id };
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
    if (b.mode !== 'draft' && b.mode !== 'auto') return { ok: false, code: 'mode_unsupported', note: '未知绑定模式' };
    const msgs = Array.isArray(d.msgs) ? d.msgs.filter(m => m && m.text) : [];
    if (!msgs.length) return { ok: false, code: 'no_context', note: d.note || '取不到该会话的消息' };
    const last = msgs[msgs.length - 1];
    const fp = sha([convId, last.t || 0, last.mine ? 'me' : (last.name || ''), last.text].join('|'), 16);
    const key = convId + '|' + fp;
    const hit = d.again ? null : draftGet(key);
    if (hit) return Object.assign({ cached: true }, hit, { ok: true });

    /* 审计字段：问、最近上下文、来源；同 fp 的重试按 UPSERT 覆盖状态，不重复留行 */
    const auditBase = {
      bindingId: convId, chatId: convId, wakerAgentId: b.wakerAgentId, msgHash: fp,
      chatName: d.convName || b.chatName || '', kind: d.kind || b.kind || '',
      origin: d.origin === 'auto' ? 'auto' : 'manual',
      trigger: d.trigger === 'all' || d.trigger === 'at' ? d.trigger : (d.kind === 'private' ? 'all' : (b.trigger || 'at')),
      inboundText: inboundOf(msgs), context: contextOf(msgs)
    };
    const tuning = wakerTuning();
    /* 收到消息就先落一行「拟稿中」：拟稿可能要几十秒，页面上立刻能看到这条消息在哪个环节。
     * 自动接管会先用 recordReceipt 落「已收到」，这里就只改状态，不再补一条重复的「已收到」 */
    try {
      const prior = ST.getRunByHash(convId, fp);
      const id = ST.recordRun(Object.assign({}, auditBase, { state: 'drafting', at: now() }));
      if (id && !(prior && prior.state === 'received')) {
        ST.addRunEvent({ runId: id, action: 'received', actor: auditBase.origin, note: '收到消息，开始拟稿', at: now() });
      }
    } catch (e) { /* 记录是旁路，不影响拟稿 */ }
    const t0 = now();
    let r;
    try {
      r = await CL.ask({
        wakerId: b.wakerAgentId,
        message: promptOf({ convName: d.convName, kind: d.kind, msgs: msgs, rules: d.rules, contextText: d.contextText, maxChars: d.maxChars }),
        sessionId: b.sessionId,
        baseline: b.lastSequence,
        title: '微信回复草稿 · ' + String(d.convName || convId).slice(0, 40),
        model: tuning.model,
        reasoningEffort: tuning.model ? tuning.reasoningEffort : '',
        timeoutSeconds: Number(d.timeoutSeconds) || tuning.timeoutSeconds
      });
    } catch (e) {
      const ms = Math.max(0, now() - t0);
      const code = (e && e.code) || 'waker_error';
      try {
        const id = ST.recordRun(Object.assign({}, auditBase, { state: 'error', errorCode: code, latencyMs: ms, at: now() }));
        if (id) ST.addRunEvent({ runId: id, action: 'draft_failed', actor: auditBase.origin, note: code, at: now() });
      } catch (e2) { /* 旁路 */ }
      if (log) log('waker.draft fail conv=' + sha(convId, 8) + ' code=' + code + ' ms=' + ms + ' msgs=' + msgs.length);
      return { ok: false, code: code, note: String((e && e.message) || e).slice(0, 200) };
    }
    const ms = Math.max(0, now() - t0);
    const text = cleanText(r.text, 600);
    if (!text) {
      try {
        const id = ST.recordRun(Object.assign({}, auditBase, { state: 'error', errorCode: 'empty_reply', latencyMs: ms, at: now() }));
        if (id) ST.addRunEvent({ runId: id, action: 'draft_failed', actor: auditBase.origin, note: 'empty_reply', at: now() });
      } catch (e) { /* 旁路 */ }
      return { ok: false, code: 'empty_reply', note: 'Waker 没有产出可用的回复文本' };
    }
    let runId = 0;
    try {
      /* 自动回复先拟稿、再等空闲发送：touch:false 时游标等发送成功后再推进，
       * 否则草稿生成了但没发出去，消息已被标记看过，之后再也不会补发 */
      if (!d || d.touch !== false) {
        ST.markSeen(convId, { sessionId: r.sessionId, lastSequence: r.sequence, cursorTs: Math.floor(Number(last.t || now()) / 1000) || 0, lastRunAt: now() });
      }
      runId = ST.recordRun(Object.assign({}, auditBase, {
        state: 'draft', latencyMs: ms, sessionId: r.sessionId, at: now(),
        draftText: clipRaw(r.text, 4000), finalText: text
      }));
      if (runId) ST.addRunEvent({ runId: runId, action: d.again ? 'redrafted' : 'drafted', actor: auditBase.origin, note: 'Waker 拟稿（' + text.length + ' 字）', at: now() });
    } catch (e) { /* 记录是旁路，不影响本次草稿 */ }
    const entry = { text: text, at: now(), ms: ms, waker: { agentId: b.wakerAgentId, name: b.wakerName }, sessionId: r.sessionId, sequence: Number(r.sequence) || 0, fp: fp, runId: runId };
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

  /* 草稿只驻内存：发送前凭 fp 取回，服务重启即失效（返回 draft_expired） */
  function takeDraft(convId, fp) {
    const key = String(convId || '') + '|' + String(fp || '');
    const d = draftGet(key);
    if (!d || d.fp !== String(fp || '')) return null;
    return d;
  }
  function sendGate() {
    const p = SENDER.probe();
    return {
      ready: p.ready, enabled: p.enabled, supported: p.supported,
      wechatRunning: p.wechatRunning, accessibility: p.accessibility, note: p.note
    };
  }
  /* 真发送（页面「发送」）：正文必须来自当前内存草稿，不接受客户端任意文本；
   * 报价/承诺类内容一律拦下，让本人复制后手动处理。 */
  async function sendDraft(d) {
    const q = d || {};
    if (!ST) return { ok: false, code: 'store_unavailable', note: storeNote || '绑定库不可用' };
    const convId = String(q.convId || '');
    if (!convId) return { ok: false, code: 'bad_request', note: '缺会话 id' };
    const b = ST.getBinding(convId);
    if (!b) return { ok: false, code: 'not_bound', note: '该会话还没有绑定 Waker' };
    if (!b.enabled) return { ok: false, code: 'disabled', note: '该绑定已停用' };
    const entry = takeDraft(convId, q.fp);
    if (!entry) return { ok: false, code: 'draft_expired', note: '草稿已过期或本地服务重启过，请重新拟稿' };
    if (q.confirm !== true) return { ok: false, code: 'need_confirm', note: '真实发送到微信需要二次确认' };
    const hit = policy.checkIntercept(entry.text);
    if (hit.hit) {
      const at = now();
      try {
        const id = ST.recordRun({
          bindingId: convId, chatId: convId, wakerAgentId: b.wakerAgentId, msgHash: entry.fp,
          state: 'intercepted', origin: 'manual', finalText: entry.text,
          guardStatus: 'blocked', guardReason: hit.note, guardTags: hit.tags,
          latencyMs: entry.ms, sessionId: entry.sessionId, at: at
        });
        if (id) ST.addRunEvent({ runId: id, action: 'intercepted', actor: 'manual', note: hit.note, at: at });
        ST.addAlert({ bindingId: convId, chatId: convId, kind: 'intercepted', note: '命中 ' + hit.tags.join('/') + '：已转人工', at: at });
      } catch (e) { /* 记录是旁路 */ }
      return { ok: false, code: 'policy_intercept', tags: hit.tags, note: hit.note + '：请本人编辑后手动发送' };
    }
    const probe = SENDER.probe();
    if (!probe.ready) {
      try {
        const row = ST.getRunByHash(convId, entry.fp);
        if (row) ST.addRunEvent({ runId: row.id, action: 'send_blocked', actor: 'manual', note: probe.note || (probe.enabled ? 'send_not_ready' : 'send_disabled'), at: now() });
      } catch (e) { /* 旁路 */ }
      return { ok: false, code: probe.enabled ? 'send_not_ready' : 'send_disabled', note: probe.note };
    }
    /* convId 为准：发送端按 id 取微信数据里的最新会话名，过期/改名的绑定名不会敲错搜索词 */
    const r = await SENDER.send({ convId: convId, convName: b.chatName, text: entry.text, confirm: true });
    const at = now();
    const sentText = (function () {
      try { return SENDER.applyDisclosure(entry.text).text; } catch (e) { return entry.text; }
    })();
    try {
      const id = ST.recordRun({
        bindingId: convId, chatId: convId, wakerAgentId: b.wakerAgentId, msgHash: entry.fp,
        state: r.ok ? 'sent' : 'send_failed', origin: 'manual',
        finalText: sentText, guardStatus: r.ok ? 'passed' : '', guardReason: r.ok ? '' : (r.note || ''),
        guardTags: [], sender: 'applescript', errorCode: r.ok ? null : r.code,
        latencyMs: r.ms, sessionId: entry.sessionId, at: at
      });
      if (id) ST.addRunEvent({ runId: id, action: r.ok ? 'manual_send' : 'send_failed', actor: 'manual', note: r.ok ? '人工点击发送' : (r.note || r.code), at: at });
      if (!r.ok) ST.addAlert({ bindingId: convId, chatId: convId, kind: 'send_failed', note: r.note, at: at });
    } catch (e) { /* 记录是旁路 */ }
    if (r.ok) { drafts.delete(convId + '|' + entry.fp); if (log) log('waker.send ok conv=' + sha(convId, 8) + ' ms=' + r.ms); }
    else if (log) log('waker.send fail conv=' + sha(convId, 8) + ' code=' + r.code);
    return Object.assign({ convId: convId, fp: entry.fp }, r);
  }

  /* ---------------- 明细审计 / 人工动作 ---------------- */
  function runRecord(id) { return ST ? ST.getRun(Number(id) || 0) : null; }
  function noteRun(runId, action, actor, note, payload) {
    try { if (runId && ST) ST.addRunEvent({ runId: runId, action: action, actor: actor, note: note, payload: payload, at: now() }); } catch (e) { /* 旁路 */ }
  }
  /* 人工对最新一条消息做了决定（放行/拦截/已处理）就推进游标：
   * 否则自动接管下一轮会把它当成「还没回」，同一条消息再拟一遍、发重复 */
  function markRunSeen(run) {
    try {
      const ctx = Array.isArray(run.context) ? run.context : [];
      const lastMsg = ctx[ctx.length - 1];
      const sec = Math.floor(Number(lastMsg && lastMsg.t) / 1000);
      if (!sec) return;
      const b = ST.getBinding(run.chatId);
      if (!b || Number(b.cursorTs) >= sec) return;
      ST.markSeen(run.chatId, {
        sessionId: b.sessionId, lastSequence: b.lastSequence,
        cursorTs: sec, lastRunAt: now()
      });
    } catch (e) { /* 旁路 */ }
  }
  function sendText(run, text) {
    const raw = String(text == null ? '' : text).trim().slice(0, 600);
    if (!raw) return '';
    return raw;
  }
  function appliedText(text) {
    try { return SENDER.applyDisclosure(text).text; } catch (e) { return text; }
  }
  /* 发送前的硬护栏：口径命中直接拦截；通道未就绪不触达微信 */
  async function deliver(run, text) {
    const hit = policy.checkIntercept(text);
    if (hit.hit) return { ok: false, code: 'policy_intercept', phase: 'guard', tags: hit.tags, note: hit.note, finalText: text };
    const probe = SENDER.probe();
    if (!probe.ready) {
      return { ok: false, code: probe.enabled ? 'send_not_ready' : 'send_disabled', phase: 'preflight', note: probe.note, finalText: appliedText(text) };
    }
    const conv = convOf(run.chatId);
    const r = await SENDER.send({
      convId: run.chatId, convName: run.chatName || (conv && conv.name) || '', text: text, confirm: true
    });
    return Object.assign({ phase: 'send', finalText: appliedText(text) }, r);
  }
  function recordAttempt(run, res, origin) {
    const at = now();
    if (res.phase === 'preflight') {
      noteRun(run.id, 'send_blocked', origin, res.note || res.code, { code: res.code });
      return;
    }
    const state = res.ok ? 'sent' : (res.phase === 'guard' ? 'intercepted' : 'send_failed');
    const patch = {
      state: state, origin: origin, finalText: res.finalText != null ? res.finalText : '',
      guardStatus: res.phase === 'guard' ? 'blocked' : (res.ok ? 'passed' : ''),
      guardReason: res.ok ? '' : (res.note || ''), guardTags: res.tags || [],
      sender: res.phase === 'send' ? 'applescript' : '',
      errorCode: res.ok ? null : (res.code || 'send_failed'), latencyMs: res.ms
    };
    try { ST.updateRun(run.id, patch); } catch (e) { /* 旁路 */ }
    noteRun(run.id, res.ok ? 'manual_send' : (res.phase === 'guard' ? 'intercepted' : 'send_failed'),
      origin, res.ok ? '发送成功' : (res.note || res.code), { code: res.code });
    if (res.phase === 'guard') {
      try { ST.addAlert({ bindingId: run.chatId, chatId: run.chatId, kind: 'intercepted', note: '命中 ' + (res.tags || []).join('/') + '：已转人工', at: at }); } catch (e) { /* 旁路 */ }
    } else if (!res.ok && res.phase === 'send') {
      try { ST.addAlert({ bindingId: run.chatId, chatId: run.chatId, kind: 'send_failed', note: res.note || res.code, at: at }); } catch (e) { /* 旁路 */ }
    }
  }

  /* 明细页「放行发送」：用当前明细的正文（允许本人编辑）真发一次，状态落回同一条记录 */
  async function sendRun(d) {
    if (!ST) return { ok: false, code: 'store_unavailable', note: storeNote || '绑定库不可用' };
    const q = d || {};
    const run = runRecord(q.id);
    if (!run) return { ok: false, code: 'not_found', note: '明细不存在' };
    if (run.state === 'sent') return { ok: false, code: 'already_sent', note: '该条已发送；如需再发请用「重发」' };
    if (q.confirm !== true) return { ok: false, code: 'need_confirm', note: '真实发送到微信需要二次确认' };
    const text = sendText(run, q.text != null ? q.text : (run.finalText || run.draftText));
    if (!text) return { ok: false, code: 'empty', note: '没有可发送的正文' };
    const res = await deliver(run, text);
    recordAttempt(run, res, 'manual');
    if (res.ok) markRunSeen(run);
    return { ok: !!res.ok, code: res.code, note: res.note, tags: res.tags, run: runRecord(run.id) };
  }

  /* 明细页「重发」：新建一条记录，保留原记录不动；同 key 幂等 */
  async function resendRun(d) {
    if (!ST) return { ok: false, code: 'store_unavailable', note: storeNote || '绑定库不可用' };
    const q = d || {};
    const src = runRecord(q.id);
    if (!src) return { ok: false, code: 'not_found', note: '原明细不存在' };
    if (q.confirm !== true) return { ok: false, code: 'need_confirm', note: '真实发送到微信需要二次确认' };
    const text = sendText(src, q.text != null ? q.text : (src.finalText || src.draftText));
    if (!text) return { ok: false, code: 'empty', note: '没有可重发的正文' };
    const key = String(q.key || '').slice(0, 80) || (String(now()) + '-' + Math.random().toString(36).slice(2, 8));
    const msgHash = 'resend:' + src.id + ':' + key;
    const dup = ST.getRunByHash(src.bindingId || src.chatId, msgHash);
    if (dup) return { ok: true, duplicate: true, run: dup, code: 'duplicate' };
    const at = now();
    const id = ST.recordRun({
      bindingId: src.bindingId || src.chatId, chatId: src.chatId, chatName: src.chatName, kind: src.kind,
      wakerAgentId: src.wakerAgentId, msgHash: msgHash, state: 'draft', origin: 'manual', trigger: src.trigger,
      inboundText: src.inboundText, context: src.context, draftText: src.draftText, finalText: text,
      sessionId: src.sessionId, resendOf: src.id, resendKey: key, at: at
    });
    const run = runRecord(id);
    noteRun(id, 'resend', 'manual', '重发原记录 #' + src.id, { from: src.id });
    noteRun(src.id, 'resent', 'manual', '已重发为 #' + id, { to: id });
    if (!run) return { ok: false, code: 'store_error', note: '重发记录写入失败' };
    const res = await deliver(run, text);
    recordAttempt(run, res, 'manual');
    return { ok: !!res.ok, code: res.code, note: res.note, tags: res.tags, run: runRecord(id), resendOf: src.id };
  }

  /* 明细页「拦截」：只改状态，保留 AI 原稿与命中原因，便于回看 */
  function blockRun(d) {
    if (!ST) return { ok: false, code: 'store_unavailable', note: storeNote || '绑定库不可用' };
    const run = runRecord((d || {}).id);
    if (!run) return { ok: false, code: 'not_found', note: '明细不存在' };
    if (run.state === 'sent') return { ok: false, code: 'already_sent', note: '已发送记录不能再拦截' };
    const note = String((d || {}).note || '').slice(0, 300);
    const updated = ST.updateRun(run.id, { state: 'blocked' });
    noteRun(run.id, 'blocked', 'manual', note || '人工拦截', null);
    markRunSeen(run);
    return { ok: true, run: updated };
  }

  /* 明细页「人工处理」：本人在微信外已回复，标记不再由 AI 处理 */
  function handledRun(d) {
    if (!ST) return { ok: false, code: 'store_unavailable', note: storeNote || '绑定库不可用' };
    const run = runRecord((d || {}).id);
    if (!run) return { ok: false, code: 'not_found', note: '明细不存在' };
    const note = String((d || {}).note || '').slice(0, 300);
    const updated = ST.updateRun(run.id, { state: 'manual_handled' });
    noteRun(run.id, 'manual_handled', 'manual', note || '本人已处理', null);
    markRunSeen(run);
    return { ok: true, run: updated };
  }

  /* 对账结论：已确认发出 / 已确认未发 / 无需处理 */
  function resolveRun(d) {
    if (!ST) return { ok: false, code: 'store_unavailable', note: storeNote || '绑定库不可用' };
    const q = d || {};
    const run = runRecord(q.id);
    if (!run) return { ok: false, code: 'not_found', note: '明细不存在' };
    const allowed = ['confirmed_sent', 'confirmed_failed', 'no_action'];
    const resolution = String(q.resolution || '');
    if (allowed.indexOf(resolution) < 0) return { ok: false, code: 'bad_request', note: '未知的对账结论' };
    const note = String(q.note || '').slice(0, 300);
    const updated = ST.updateRun(run.id, {
      resolution: resolution, resolutionNote: note, resolvedAt: now(), resolvedBy: '本人'
    });
    noteRun(run.id, 'resolved', 'manual', resolution + (note ? '：' + note : ''), { resolution: resolution });
    return { ok: true, run: updated };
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
          counts: ST ? ST.counts() : { bindings: 0, drafts: 0, errors: 0, sent: 0, alerts: 0, total: 0, failed: 0, blocked: 0, manualHandled: 0 },
          cachedDrafts: drafts.size,
          send: sendGate(),
          auto: autoSvc ? autoSvc.state() : null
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
        const mode = B.mode === 'auto' ? 'auto' : 'draft';
        const conv = convOf(convId);
        if (!conv) return err(400, { code: 'conv_unknown', note: '该会话不在当前微信数据里：先同步微信数据再绑定' });
        const w = await wakers(false);
        if (!w.ok) return err(503, { code: w.code, note: '读取 Waker 列表失败：' + w.note });
        const hit = w.items.filter(x => x.id === wakerAgentId)[0];
        if (!hit) return err(400, { code: 'waker_not_found', note: 'Waker 不在本机 QoderWake 列表里' });
        const saved = ST.upsertBinding({
          chatId: conv.convId, chatName: conv.name, kind: conv.kind,
          wakerAgentId: hit.id, wakerName: hit.name, mode: mode,
          trigger: B.trigger === 'all' ? 'all' : 'at', enabled: B.enabled !== false,
          auto: typeof B.auto === 'boolean' ? B.auto : undefined,
          cursorTs: Math.floor(now() / 1000), now: now()
        });
        if (log) log('waker.bind conv=' + sha(conv.convId, 8) + ' waker=' + sha(hit.id, 6) + ' kind=' + conv.kind + ' mode=' + mode);
        return ok({ binding: saved, waker: { agentId: hit.id, name: hit.name }, send: sendGate() });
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
      /* 会话级「接管自动回复」开关：真发送还要求全局发送通道开启（wechat.send.enabled） */
      if (m === 'POST' && p === '/waker/bindings/auto') {
        if (noStore()) return;
        const convId = String(B.convId || '').slice(0, 128);
        if (!convId) return err(400, { code: 'bad_request', note: '缺 convId' });
        const b = ST.setAuto(convId, B.auto === true);
        if (!b) return err(404, { code: 'not_found', note: '绑定不存在' });
        if (B.auto === true && !sendGate().enabled) {
          return ok({ binding: b, send: sendGate(), note: '已打开接管，但全局发送通道未开启：需要到设置里打开「微信发送通道」才会真发送' });
        }
        if (log) log('waker.auto conv=' + sha(convId, 8) + ' auto=' + (B.auto === true ? 1 : 0));
        return ok({ binding: b, send: sendGate() });
      }
      if (m === 'POST' && p === '/waker/send') {
        if (noStore()) return;
        const r = await sendDraft({ convId: B.convId, fp: B.fp, confirm: B.confirm === true });
        if (!r.ok) {
          const code = r.code === 'need_confirm' ? 428 : r.code === 'not_bound' || r.code === 'draft_expired' ? 404
            : r.code === 'policy_intercept' ? 400 : 200;
          return err(code, r);
        }
        return ok({ convId: r.convId, fp: r.fp, ms: r.ms, chars: r.chars });
      }
      if (m === 'GET' && p === '/waker/alerts') {
        if (noStore()) return;
        return ok({ items: ST.listAlerts(Number(qp(ctx, 'limit')) || 30), counts: ST.counts() });
      }
      if (m === 'POST' && p === '/waker/alerts/resolve') {
        if (noStore()) return;
        const id = Number(B.id) || 0;
        if (!id) return err(400, { code: 'bad_request', note: '缺告警 id' });
        ST.resolveAlert(id);
        return ok({ id: id, counts: ST.counts() });
      }
      if (m === 'GET' && p === '/waker/auto') {
        return ok({ auto: autoSvc ? autoSvc.state() : null, send: sendGate(), counts: ST ? ST.counts() : null });
      }
      if (m === 'POST' && p === '/waker/auto/run') {
        if (!autoSvc) return err(503, { code: 'auto_unavailable', note: '自动回复 worker 未装配' });
        const r = await autoSvc.runNow('page');
        return ok({ auto: autoSvc.state(), result: r });
      }
      if (m === 'POST' && p === '/waker/drafts') {
        const convId = String(B.convId || '').slice(0, 128);
        if (!convId) return err(400, { code: 'bad_request', note: '缺 convId' });
        if (!CL.installed) return err(503, { code: 'cli_missing', note: '未找到本机 qoderwake（QODERWAKE_BIN / ~/.qoderwake / PATH）' });
        const r = await draftOfConv(convId, { again: B.again === true, maxChars: Number(B.maxChars) || 200 });
        if (!r.ok) return err(r.code === 'not_bound' || r.code === 'not_found' ? 404 : r.code === 'no_context' ? 422 : 200, r);
        return ok({ convId: convId, text: r.text, fp: r.fp, ms: r.ms, waker: r.waker, cached: !!r.cached, send: sendGate() });
      }
      if (m === 'GET' && p === '/waker/runs') {
        if (noStore()) return;
        const limit = Number(qp(ctx, 'limit')) || 60;
        const items = ST.listRuns(limit, {
          view: qp(ctx, 'view'), chatId: qp(ctx, 'chatId'), q: qp(ctx, 'q')
        });
        return ok({ items: items, counts: ST.counts() });
      }
      if (m === 'GET' && p === '/waker/runs/detail') {
        if (noStore()) return;
        const id = Number(qp(ctx, 'id')) || 0;
        if (!id) return err(400, { code: 'bad_request', note: '缺明细 id' });
        const run = ST.getRun(id);
        if (!run) return err(404, { code: 'not_found', note: '明细不存在' });
        return ok({ run: run, events: ST.listRunEvents(id), counts: ST.counts() });
      }
      if (m === 'POST' && p === '/waker/runs/send') {
        if (noStore()) return;
        const r = await sendRun({ id: B.id, text: B.text, confirm: B.confirm === true });
        if (!r.ok) {
          const code = r.code === 'need_confirm' ? 428 : r.code === 'not_found' ? 404 : r.code === 'policy_intercept' ? 400 : 200;
          return err(code, Object.assign({ counts: ST.counts() }, r));
        }
        return ok({ run: r.run, counts: ST.counts() });
      }
      if (m === 'POST' && p === '/waker/runs/resend') {
        if (noStore()) return;
        const r = await resendRun({ id: B.id, text: B.text, key: B.key, confirm: B.confirm === true });
        if (!r.ok) {
          const code = r.code === 'need_confirm' ? 428 : r.code === 'not_found' ? 404 : r.code === 'policy_intercept' ? 400 : 200;
          return err(code, Object.assign({ counts: ST.counts() }, r));
        }
        return ok({ run: r.run, duplicate: !!r.duplicate, resendOf: r.resendOf, counts: ST.counts() });
      }
      if (m === 'POST' && p === '/waker/runs/block') {
        if (noStore()) return;
        const r = blockRun({ id: B.id, note: B.note });
        if (!r.ok) return err(r.code === 'not_found' ? 404 : 200, Object.assign({ counts: ST.counts() }, r));
        return ok({ run: r.run, counts: ST.counts() });
      }
      if (m === 'POST' && p === '/waker/runs/handled') {
        if (noStore()) return;
        const r = handledRun({ id: B.id, note: B.note });
        if (!r.ok) return err(r.code === 'not_found' ? 404 : 200, Object.assign({ counts: ST.counts() }, r));
        return ok({ run: r.run, counts: ST.counts() });
      }
      if (m === 'POST' && p === '/waker/runs/resolve') {
        if (noStore()) return;
        const r = resolveRun({ id: B.id, resolution: B.resolution, note: B.note });
        if (!r.ok) return err(r.code === 'not_found' ? 404 : 400, Object.assign({ counts: ST.counts() }, r));
        return ok({ run: r.run, counts: ST.counts() });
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
      cachedDrafts: drafts.size, wakersCached: (wakersCache.items || []).length,
      send: (function () { const p = sendGate(); return { ready: p.ready, enabled: p.enabled, note: p.note }; })(),
      auto: autoSvc ? autoSvc.state() : null
    };
  }
  function setAuto(svc) { autoSvc = svc || null; }
  function close() {
    drafts.clear();
    if (o.store == null && ST) { try { ST.close(); } catch (e) { /* 已关 */ } }
  }

  return {
    handle, state, bindingFor, draftFor, recordReceipt, draftOfConv, conversations, meWxid, close,
    drafts: drafts, client: CL, store: ST, sender: SENDER, setAuto, sendDraft, takeDraft, sendGate,
    sendRun, resendRun, blockRun, handledRun, resolveRun
  };
}

module.exports = { create, DEF, cleanText };
