'use strict';
/*
 * Open Workbench · Waker 接管自动回复 worker
 *
 * 触发：微信 LIVE 同步出事件（wechat-sync）或定时兜底，检查「绑定且开了接管」的会话：
 *   at  群聊里新 @我（快照 mentions，排除我自己）
 *   all 群里最后一条不是我发的（直读解密库的会话上下文）
 *   单聊一律按「对方最后一条未回」处理
 * 一有新消息先落「已收到」（recordReceipt，不烧模型），再排队拟稿：页面上收到就能看到记录。
 * 动作：Waker 拟稿 → 报价/承诺拦截（命中转告警，不发送）→ 补 AI 披露 → 发送通道发送。
 * 护栏：单飞、单轮逐会话串行、单会话冷却与每小时上限、全局每日上限、只回最近 maxAgeSec 的消息；
 *       只有本人正待在微信里且刚有键鼠动作（前台是 WeChat 且 HID 空闲 < idleMinSec）时才只拟稿不发：
 *       草稿留内存、游标不推进，停手后下一轮命中草稿缓存直接发，不重复烧模型也不打断打字；
 *       在别的应用里忙也照发（HID 空闲不区分在哪儿打字，否则永远等不到 30 秒空闲、草稿拖到过期
 *       只能人工放行）；微信里连续打字超过 idleMaxWaitSec 也兜底直接发（page 手动触发不拦）。
 * 每次决定都写本机回复明细（问、AI 原稿、实际发送、拦截原因），供本人在微信页审计。
 */
const fs = require('fs');
const path = require('path');
const policy = require('../twin/policy');
const idleMod = require('../wechat/idle');

const DEF = Object.freeze({
  mode: 'auto',
  intervalMs: 120000,
  startDelayMs: 15000,
  maxAgeSec: 600,
  maxPerHour: 20,
  maxPerDay: 200,
  cooldownSec: 30,
  minGapMs: 8000,
  maxBindings: 20,
  idleMinSec: 30,
  idleRetryMs: 15000,
  idleMaxWaitSec: 120
});

function iso(ms) { return new Date(ms).toISOString(); }
function readJson(fp) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; } }
function clip(s, n) { const t = String(s == null ? '' : s); return t.length > n ? t.slice(0, n) : t; }
function contextOf(thread) {
  const list = thread && Array.isArray(thread.messages) ? thread.messages : [];
  return list.slice(-20).map(m => ({
    t: Number(m && m.t) || 0, mine: !!(m && m.mine),
    name: clip(m && m.name, 80), text: clip(m && m.text, 1000)
  }));
}
function inboundOf(thread) {
  const list = thread && Array.isArray(thread.messages) ? thread.messages : [];
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i];
    if (m && !m.mine && String(m.text || '').trim()) return clip(m.text, 2000);
  }
  const last = list[list.length - 1];
  return last ? clip(last.text, 2000) : '';
}
function auditBase(b, thread, fp) {
  return {
    bindingId: b.chatId, chatId: b.chatId, chatName: b.chatName, kind: b.kind,
    wakerAgentId: b.wakerAgentId, msgHash: fp, origin: 'auto',
    trigger: b.kind === 'private' ? 'all' : b.trigger,
    inboundText: inboundOf(thread), context: contextOf(thread)
  };
}

function create(opts) {
  const o = opts || {};
  const root = o.root || path.join(__dirname, '..', '..', '..');
  const waker = o.waker;
  const store = o.store || (waker && waker.store);
  const sender = o.sender || (waker && waker.sender);
  const context = o.context || require('../reply/context');
  const bus = o.bus && typeof o.bus.subscribe === 'function' ? o.bus : null;
  const log = typeof o.log === 'function' ? o.log : null;
  const nowFn = o.now || (() => Date.now());
  const cfgFn = typeof o.cfg === 'function' ? o.cfg : (() => o.cfg || {});
  const idleFn = typeof o.idle === 'function' ? o.idle : (() => idleMod.idleMs());
  const frontFn = typeof o.front === 'function' ? o.front : (() => idleMod.frontApp());
  const setTimeoutFn = o.setTimeout || setTimeout;
  const clearTimeoutFn = o.clearTimeout || clearTimeout;

  const conf = () => Object.assign({}, DEF, (cfgFn() || {}).wakerAuto || {});
  let timer = null, running = false, stopping = false, pendingSync = false;
  let runs = 0, sent = 0, drafted = 0, intercepted = 0;
  let nextAt = null, last = null, unsub = null;
  /* convId|fp -> 首次为「人在微信里打字」让路的时刻：超过 idleMaxWaitSec 就兜底发送 */
  const holdSince = new Map();

  function enabled() {
    if (String(process.env.OW_WAKER_AUTO || '').toLowerCase() === 'off') return false;
    return conf().mode !== 'off';
  }
  function schedule(delayMs) {
    if (stopping) return;
    if (timer) clearTimeoutFn(timer);
    const after = Math.max(1000, Number(delayMs) || 0);
    nextAt = nowFn() + after;
    timer = setTimeoutFn(() => { tick('timer'); }, after);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }
  async function tick(by) {
    if (timer) { clearTimeoutFn(timer); timer = null; }
    nextAt = null;
    if (stopping) return;
    /* 关停期间也保持低频轮询：页面打开接管后无需重启桥即可生效 */
    if (!enabled()) return schedule(conf().intervalMs);
    if (running) return schedule(conf().intervalMs);
    const r = await run(by);
    if (stopping) return;
    /* 本轮拟稿/发送期间又来了新消息：立刻补一轮，别让执行记录干等下一个周期 */
    if (pendingSync) { pendingSync = false; schedule(1000); return; }
    schedule((r && r.result && r.result.retryInMs) || conf().intervalMs);
  }

  function snapshot() { return readJson(path.join(root, 'data', 'wechat.json')); }

  /* 返回 { ok, lastSec, msgHashHint } 或 { ok:false, code } */
  function detectAt(b, snap, nowSec) {
    const list = (snap && Array.isArray(snap.mentions)) ? snap.mentions : [];
    const hits = list.filter(m => m && m.convId === b.chatId && m.kind === 'at' && Number(m.t) > Number(b.cursorTs || 0));
    if (!hits.length) return { ok: false, code: 'no_new' };
    hits.sort((a, c) => Number(c.t) - Number(a.t));
    const top = Number(hits[0].t) || 0;
    if (nowSec - top > conf().maxAgeSec) return { ok: false, code: 'stale', lastSec: top };
    return { ok: true, lastSec: top };
  }
  function threadTail(b) {
    const me = waker && typeof waker.meWxid === 'function' ? waker.meWxid() : '';
    const t = context.wechatThread(b.chatId, me, { maxMsgs: 20, maxChars: 4000, clipPerMsg: 400 });
    if (!t.ok || !t.messages.length) return { ok: false, code: 'no_context' };
    const m = t.messages[t.messages.length - 1];
    const lastSec = Math.floor(Number(m.t || 0) / 1000);
    if (m.mine) return { ok: false, code: 'mine_last' };
    if (lastSec <= Number(b.cursorTs || 0)) return { ok: false, code: 'no_new' };
    if (Math.floor(nowFn() / 1000) - lastSec > conf().maxAgeSec) return { ok: false, code: 'stale', lastSec: lastSec, thread: t };
    return { ok: true, lastSec: lastSec, thread: t };
  }

  /* 只落「已收到」，不烧模型：sync 一来就调用，拟稿排队/正在拟别的会话时也能立刻看到新消息 */
  function scanReceipts() {
    if (!store || !waker || typeof waker.recordReceipt !== 'function') return 0;
    let fresh = 0;
    try {
      const c = conf();
      let bindings = store.listBindings({ enabledOnly: true }).filter(b => b.auto && b.enabled);
      if (bindings.length > Number(c.maxBindings)) bindings = bindings.slice(0, Number(c.maxBindings));
      if (!bindings.length) return 0;
      const snap = snapshot();
      const nowSec = Math.floor(nowFn() / 1000);
      for (const b of bindings) {
        const det = (b.kind === 'group' && b.trigger === 'at') ? detectAt(b, snap, nowSec) : threadTail(b);
        if (!det.ok) continue;
        const t = det.thread || context.wechatThread(b.chatId, waker.meWxid(), { maxMsgs: 20, maxChars: 4000, clipPerMsg: 400 });
        if (!t || !t.ok || !t.messages.length) continue;
        const r = waker.recordReceipt({
          convId: b.chatId, convName: b.chatName, kind: b.kind, msgs: t.messages,
          trigger: b.kind === 'private' ? 'all' : b.trigger
        });
        if (r && r.ok && !r.existed) { fresh += 1; if (log) log('waker.auto receipt conv=' + b.chatId.slice(0, 8)); }
      }
    } catch (e) { /* 收件记录是旁路，不影响主流程 */ }
    return fresh;
  }

  function gateOf(b) {
    const c = conf();
    const t = nowFn();
    if (store.sentTotal(t - 86400000) >= Number(c.maxPerDay)) return { ok: false, code: 'day_limit', note: '今日自动发送已达上限 ' + c.maxPerDay };
    const st = store.sentStats(b.chatId, t - 3600000);
    if (st.count >= Number(c.maxPerHour)) return { ok: false, code: 'rate_limited', note: '该会话近 1 小时已发 ' + st.count + ' 条' };
    if (st.lastAt && t - st.lastAt < Number(c.cooldownSec) * 1000) return { ok: false, code: 'cooldown' };
    /* 只有「刚发过」才节流：待发草稿（等空闲/等通道）不能被自己的审计行挡住 */
    const lr = store.lastRun(b.chatId);
    if (lr && lr.state === 'sent' && lr.createdAt && t - lr.createdAt < Number(c.minGapMs)) return { ok: false, code: 'throttle' };
    return { ok: true };
  }

  /* 人是否正在微信里打字：只有前台是微信且刚有键鼠动作（HID 空闲 < idleMinSec）时才让路。
   * 在别的应用里忙也照发——HID 空闲分不清在哪儿打字，否则真人一直有动作就永远等不到空闲，
   * 草稿拖到 maxAgeSec 过期后只能人工放行。page 触发（本人刚点按钮）不拦；读不到空闲时放行。 */
  function userBusy(by) {
    const c = conf();
    const min = Number(c.idleMinSec) || 0;
    if (by === 'page' || min <= 0) return { busy: false };
    const front = frontFn();
    if (front && front !== 'WeChat') return { busy: false, front: front };
    const ms = idleFn();
    if (ms == null) return { busy: false, unknown: true, front: front };
    return { busy: ms < min * 1000, idleMs: ms, front: front };
  }
  function retryAfterIdle() {
    const c = conf();
    return Math.min(Number(c.idleRetryMs) || 15000, Number(c.intervalMs) || 120000);
  }

  async function run(by) {
    if (running) return { ok: false, code: 'busy' };
    if (!store || !waker) return { ok: false, code: 'not_wired' };
    const c = conf();
    const startedAt = nowFn();
    running = true; runs += 1;
    const out = {
      at: iso(startedAt), by: by || 'timer', scanned: 0, triggered: 0, received: 0,
      drafted: 0, sent: 0, intercepted: 0, skipped: 0, idleSkipped: 0, retryInMs: 0,
      errors: 0, notes: []
    };
    try {
      let bindings = store.listBindings({ enabledOnly: true }).filter(b => b.auto && b.enabled);
      if (bindings.length > Number(c.maxBindings)) bindings = bindings.slice(0, Number(c.maxBindings));
      out.scanned = bindings.length;
      if (!bindings.length) { last = out; return { ok: true, result: out }; }
      const snap = snapshot();
      const nowSec = Math.floor(nowFn() / 1000);

      for (const b of bindings) {
        let det;
        if (b.kind === 'group' && b.trigger === 'at') det = detectAt(b, snap, nowSec);
        else det = threadTail(b);
        if (!det.ok) {
          /* 过期堆积：推进游标，避免每轮重复看到同一条老消息 */
          if (det.code === 'stale' && det.lastSec) {
            try { store.markSeen(b.chatId, { sessionId: b.sessionId, lastSequence: b.lastSequence, cursorTs: det.lastSec, lastRunAt: nowFn() }); } catch (e) { /* 旁路 */ }
          }
          out.skipped += 1;
          continue;
        }
        out.triggered += 1;
        const thread = det.thread || context.wechatThread(b.chatId, waker.meWxid(), { maxMsgs: 20, maxChars: 4000, clipPerMsg: 400 });
        if (!thread.ok || !thread.messages.length) { out.skipped += 1; continue; }
        /* 先落「已收到」再排队：被限频/冷却挡住、或正在拟别的会话，页面上也先看得到这条消息 */
        if (typeof waker.recordReceipt === 'function') {
          try {
            const rc = waker.recordReceipt({
              convId: b.chatId, convName: b.chatName, kind: b.kind, msgs: thread.messages,
              trigger: b.kind === 'private' ? 'all' : b.trigger
            });
            if (rc && rc.ok && !rc.existed) out.received += 1;
          } catch (e) { /* 旁路 */ }
        }
        const gate = gateOf(b);
        if (!gate.ok) {
          if (gate.code !== 'cooldown' && gate.code !== 'throttle') store.addAlert({ bindingId: b.chatId, chatId: b.chatId, kind: gate.code, note: gate.note || gate.code });
          out.skipped += 1;
          continue;
        }
        /* 拟稿不抢焦点：人在微信里打字时照样可以拟，只是先把游标留着、停手再发 */
        const d = await waker.draftFor({
          convId: b.chatId, convName: b.chatName, kind: b.kind, msgs: thread.messages, maxChars: 200,
          origin: 'auto', trigger: b.kind === 'private' ? 'all' : b.trigger, touch: false
        });
        if (!d.ok) {
          out.errors += 1;
          if (d.code !== 'disabled' && d.code !== 'not_bound') store.addAlert({ bindingId: b.chatId, chatId: b.chatId, kind: 'draft_failed', note: d.code || 'draft_failed' });
          continue;
        }
        out.drafted += 1; drafted += 1;
        const holdKey = b.chatId + '|' + (d.fp || '');
        const audit = auditBase(b, thread, d.fp);
        const text = policy.ensureDisclosure(d.text);
        const hit = policy.checkIntercept(text);
        if (hit.hit) {
          out.intercepted += 1; intercepted += 1;
          holdSince.delete(holdKey);
          try {
            const id = store.recordRun(Object.assign({}, audit, {
              state: 'intercepted', draftText: d.text, finalText: text,
              guardStatus: 'blocked', guardReason: hit.note, guardTags: hit.tags,
              latencyMs: d.ms, sessionId: d.sessionId, at: nowFn()
            }));
            if (id) store.addRunEvent({ runId: id, action: 'intercepted', actor: 'auto', note: hit.note, at: nowFn() });
            store.markSeen(b.chatId, { sessionId: d.sessionId, lastSequence: d.sequence, cursorTs: det.lastSec, lastRunAt: nowFn() });
          } catch (e) { /* 旁路 */ }
          store.addAlert({ bindingId: b.chatId, chatId: b.chatId, kind: 'intercepted', note: '命中 ' + hit.tags.join('/') + '：已转人工' });
          continue;
        }
        /* 人在微信里打字：草稿留内存、游标不推进，停手后下一轮直接发送（命中缓存，不重复烧模型）。
         * 让路也有上限：超过 idleMaxWaitSec 就照发，不让草稿拖到过期只能人工放行。 */
        const busy = userBusy(by);
        if (busy.busy) {
          if (!holdSince.has(holdKey)) holdSince.set(holdKey, nowFn());
          const waitedMs = nowFn() - holdSince.get(holdKey);
          if (waitedMs < Number(c.idleMaxWaitSec) * 1000) {
            out.idleSkipped += 1;
            out.retryInMs = retryAfterIdle();
            if (!d.cached) {
              try {
                const id = store.recordRun(Object.assign({}, audit, {
                  state: 'draft', draftText: d.text, finalText: text, guardStatus: 'passed',
                  latencyMs: d.ms, sessionId: d.sessionId, at: nowFn()
                }));
                if (id) store.addRunEvent({ runId: id, action: 'wait_idle', actor: 'auto', note: '人正在微信里打字，草稿等停手再发', at: nowFn() });
              } catch (e) { /* 旁路 */ }
            }
            if (log) log('waker.auto wait-idle idleMs=' + busy.idleMs + ' waited=' + Math.round(waitedMs / 1000) + 's conv=' + b.chatId.slice(0, 8));
            break;
          }
          if (log) log('waker.auto wait-idle-timeout waited=' + Math.round(waitedMs / 1000) + 's conv=' + b.chatId.slice(0, 8));
        }
        const probe = sender.probe();
        if (!probe.ready) {
          try {
            const id = store.recordRun(Object.assign({}, audit, {
              state: 'draft', draftText: d.text, finalText: text, guardStatus: 'passed',
              latencyMs: d.ms, sessionId: d.sessionId, at: nowFn()
            }));
            if (id && !d.cached) store.addRunEvent({ runId: id, action: 'send_blocked', actor: 'auto', note: probe.note || '发送通道未就绪', at: nowFn() });
          } catch (e) { /* 旁路 */ }
          store.addAlert({ bindingId: b.chatId, chatId: b.chatId, kind: 'send_not_ready', note: probe.note || '发送通道未就绪' });
          out.skipped += 1;
          continue;
        }
        const r = await sender.send({ convId: b.chatId, convName: b.chatName, text: text, confirm: true });
        if (r.ok) {
          out.sent += 1; sent += 1;
          holdSince.delete(holdKey);
          try {
            const id = store.recordRun(Object.assign({}, audit, {
              state: 'sent', draftText: d.text, finalText: text, guardStatus: 'passed',
              /* 拟稿 + 发送合计，别让「5 秒」盖掉真正等了很久的拟稿 */
              sender: 'applescript', latencyMs: (Number(d.ms) || 0) + (Number(r.ms) || 0), sessionId: d.sessionId, at: nowFn()
            }));
            if (id) store.addRunEvent({ runId: id, action: 'auto_send', actor: 'auto', note: '自动发送成功', at: nowFn() });
            /* 发送成功才推进游标：拟稿时不动，避免「拟了没发、之后再也不补」 */
            store.markSeen(b.chatId, { sessionId: d.sessionId, lastSequence: d.sequence, cursorTs: det.lastSec, lastRunAt: nowFn() });
            if (waker.drafts && typeof waker.drafts.delete === 'function') waker.drafts.delete(b.chatId + '|' + d.fp);
          } catch (e) { /* 记录是旁路 */ }
        } else {
          out.errors += 1;
          try {
            const id = store.recordRun(Object.assign({}, audit, {
              state: 'send_failed', draftText: d.text, finalText: text, guardStatus: 'passed',
              sender: 'applescript', errorCode: r.code, latencyMs: r.ms, sessionId: d.sessionId, at: nowFn()
            }));
            if (id) store.addRunEvent({ runId: id, action: 'send_failed', actor: 'auto', note: r.note || r.code, at: nowFn() });
            store.addAlert({ bindingId: b.chatId, chatId: b.chatId, kind: 'send_failed', note: r.note || r.code });
          } catch (e) { /* 旁路 */ }
        }
      }
      if (log) log('waker.auto ' + out.by + ' scanned=' + out.scanned + ' trig=' + out.triggered + ' recv=' + out.received + ' sent=' + out.sent + ' int=' + out.intercepted + ' err=' + out.errors);
      last = out;
      if (bus && (out.received || out.sent || out.drafted || out.intercepted)) {
        bus.emit('waker-auto', { at: out.at, received: out.received, sent: out.sent, drafted: out.drafted, intercepted: out.intercepted });
      }
      return { ok: true, result: out };
    } catch (e) {
      last = Object.assign({}, out, { error: String((e && e.message) || e).slice(0, 200) });
      if (log) log('waker.auto fail ' + last.error);
      return { ok: false, code: 'error', note: last.error };
    } finally {
      running = false;
    }
  }

  function start() {
    if (timer || running) return true;
    if (bus && !unsub) {
      unsub = bus.subscribe(e => {
        if (!e || e.type !== 'wechat-sync') return;
        if (!enabled()) return;
        /* 新消息一到先落「已收到」（零模型成本）：拟稿可能要几十秒，执行记录不该等模型返回 */
        const fresh = scanReceipts();
        if (fresh && bus) bus.emit('waker-auto', { at: iso(nowFn()), received: fresh, sent: 0, drafted: 0, intercepted: 0 });
        if (running) { pendingSync = true; return; }
        tick('sync');
      });
    }
    schedule(conf().startDelayMs);
    return true;
  }
  function stop() {
    stopping = true;
    if (timer) { clearTimeoutFn(timer); timer = null; }
    if (unsub) { try { unsub(); } catch (e) { /* 已退订 */ } unsub = null; }
    nextAt = null;
    return true;
  }
  function state() {
    const c = conf();
    return {
      mode: c.mode, enabled: enabled(), running: running, runs: runs,
      sent: sent, drafted: drafted, intercepted: intercepted,
      nextAt: nextAt ? iso(nextAt) : null, cadenceMs: c.intervalMs,
      maxPerHour: Number(c.maxPerHour), maxPerDay: Number(c.maxPerDay), cooldownSec: Number(c.cooldownSec),
      idleMinSec: Number(c.idleMinSec) || 0,
      last: last
    };
  }
  async function runNow(by) {
    if (!enabled()) return { ok: false, code: 'disabled', note: '接管总开关未开启（config.wakerAuto.mode）' };
    return run(by || 'page');
  }

  return { start, stop, state, runNow, run, enabled, DEF };
}

module.exports = { create, DEF };
