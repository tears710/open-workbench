'use strict';
/*
 * Open Workbench · 待回复候选 worker（消息中心「待回复」聚合区的数据端）
 *
 * 每 intervalMs：把微信 + 钉钉的「谁在等我回」聚合成统一收件流落盘；随后对
 * 「新出现 / 对话推进」的候选批跑一次百炼决策模型（reply/decide.js，2026-10-21 起，
 * 判定层出机口径见该文件头注）。判定结果是谓词（是否需回复 / 寒暄 / 问句 / 紧急度），
 * 不生成文本；建议正文仍由页面展开时按需走本机 QoderCLI（POST /reply/suggest）。
 *
 * 决策调用有多重护栏：只在候选指纹变化时调（state.decidedFp 缓存）、每轮 maxPerTick 条、
 * 小并发、失败退避 retryMs；引擎缺失或失败一律旁路，聚合照常、规则层结论保留。
 * 无增量零动作：候选指纹集合与上一轮一致就不写盘、不推 SSE，页面也就不会无谓重渲染。
 * 护栏（与 today.js / taskai.js 同款）：BUSY 让路、单飞、失败指数退避、
 * OW_REPLY_AI=off 或 config replyAi.mode:'off' 关停（单测据此不触发真实链路）。
 *
 * SSE 只推计数（total / high / 渠道数），不推会话名与正文；
 * 入消息中心的通知同样只带会话名 + 时间 + 紧急度。
 *
 * 统一账本（P0）：注入 ledger 后每轮记 summary 行、每条判定记 decide 行（只记 fp/id/urgency/谓词，
 * 正文与 convName 永不过 redact）；pushNotify 的规则层判定（urgency 白名单 + 幂等）走 admit
 * 权威档，admit 未注入/关闭时回落旧逻辑（行为等价）。
 */
const path = require('path');
const replyIndex = require('../reply');
const replyDecide = require('../reply/decide');
const replyWflow = require('../reply/workflow');
const config = require('../config');
const notify = require('../notify');

const DEF = Object.freeze({
  mode: 'auto',
  intervalMs: 60000,
  startDelayMs: 30000,
  maxPrewarm: 0,          /* >0 才预热高优条目的建议；默认纯按需 */
  prewarmUrgency: ['urgent', 'high'],
  notify: true,
  notifyMax: 5,           /* 单轮最多入队几条通知，避免一次性刷屏 */
  /* 已拖延只是拖得久、对方没在等答案（2026-10-19 用户拍板「无需优先关注」）：不进提醒也不预热 */
  notifyUrgency: ['urgent', 'high'],
  maxBackoffMs: 1800000,
  collect: null           /* 透传给 replyIndex.collect 的 cfg（maxItems / 天数窗口等） */
});
const URGENCY_T = { urgent: '紧急', overdue: '已拖延', high: '较紧急', mid: '待回复', low: '可稍后' };
/* 本机时区的「月-日 时:分」——不能用 toISOString，那是 UTC，给中国用户看会差 8 小时 */
function stampLocal(ms) {
  const d = new Date(ms), p = n => String(n).padStart(2, '0');
  return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

function create(opts) {
  const o = opts || {};
  const root = o.root || process.cwd();
  const cfg = typeof o.cfg === 'function' ? o.cfg : (() => o.cfg || {});
  const busyFn = typeof o.busyFn === 'function' ? o.busyFn : (() => null);
  const bus = o.bus && typeof o.bus.emit === 'function' ? o.bus : null;
  const setTimeoutFn = o.setTimeoutFn || setTimeout;
  const clearTimeoutFn = o.clearTimeoutFn || clearTimeout;
  const nowFn = o.now || (() => Date.now());
  const collectFn = typeof o.collector === 'function' ? o.collector : (x => replyIndex.collect(x));
  const suggestFn = typeof o.suggest === 'function' ? o.suggest : null;
  const decideFn = typeof o.decide === 'function' ? o.decide : replyDecide.decideOne;
  const engineFn = typeof o.decideEngine === 'function' ? o.decideEngine : (x => replyDecide.engine(x));
  const enqueueFn = typeof o.enqueue === 'function' ? o.enqueue : ((r, raw) => notify.enqueue(r, raw));
  const ledger = o.ledger || null;
  const admit = o.admit || null;
  const observe = o.observe || null;
  /* 回复工作流分类（2026-10-24）：与判定层同一轮里跑，规则层零成本、模型层按
   * replyAi.wflow.maxPerRound 限流；单测注入 classifyFn 假实现即可不触发真实链路 */
  const classifyFn = typeof o.classify === 'function' ? o.classify : replyWflow.classifyRound;

  const conf = () => Object.assign({}, DEF, cfg().replyAi || {});
  let timer = null;
  let running = false;
  let stopping = false;
  let fails = 0;
  let runs = 0;
  let skippedBusy = 0;
  let skippedOverlap = 0;
  let nextAt = null;
  let lastSig = '';                     /* 上一轮候选指纹签名，用于「无增量零动作」 */
  const notified = new Set();           /* 已入队的候选 id；notify 侧还有一层按 id 去重，重启后重发无害 */
  let last = {
    status: 'not_started', at: null, okAt: null, error: null, ms: null,
    total: 0, high: 0, wechat: 0, dingtalk: 0, changed: false, notified: 0, prewarmed: 0, engine: null,
    decided: 0, decideTried: 0, decisionEngine: null,
    wflowClassified: 0, wflowRuled: 0
  };

  function enabled() {
    if (String(process.env.OW_REPLY_AI || '').toLowerCase() === 'off') return false;
    return conf().mode !== 'off';
  }
  /* 账本只记决策与元数据：id/fp/urgency/谓词与计数，正文与 convName 永不过 redact */
  function ledAppend(rec) {
    if (!ledger || !ledger.enabled()) return;
    ledger.append(rec);
  }
  function schedule(delayMs) {
    if (stopping) return;
    if (timer) clearTimeoutFn(timer);
    const after = Math.max(1000, Number(delayMs) || 0);
    nextAt = nowFn() + after;
    timer = setTimeoutFn(tick, after);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  /* 清掉已经发出去、但如今不再该提醒的 reply 通知：候选消失了（对话推进/超窗/被忽略）
   * 或被判为寒暄 / AI 判过无需跟进的。用户原话：只是正常问候、没有事件要跟进的无需提醒——
   * 只拦新的不够，已经躺在收件箱里的噪声也得收走。只动 kind='reply'，其余消息不碰。 */
  function pruneReplies(items) {
    const alive = new Set(items.filter(function (x) { return !replyIndex.isNoFollow(x); })
      .map(function (x) { return 'reply-' + x.id; }));
    const box = notify.readInbox(root);
    const keep = box.items.filter(function (it) { return it.kind !== 'reply' || alive.has(it.id); });
    if (keep.length === box.items.length) return 0;
    notify.writeInbox(root, keep);
    return box.items.length - keep.length;
  }

  /* 高优新条目入消息中心：只带会话名 + 时间 + 紧急度，不带正文。
   * 规则层判定（urgency 白名单 + 幂等）走 admit 权威档；admit 缺失/关闭时回落旧逻辑，行为等价。 */
  function pushNotify(items) {
    const c = conf();
    if (c.notify === false || !items.length) return 0;
    const want = c.notifyUrgency || DEF.notifyUrgency;
    /* observe 干跑：不通知不写不发送，只记账 would_act（拟通知摘要） */
    if (observe && observe.modeOf('reply.notify') === 'observe') {
      let recorded = 0;
      for (const it of items) {
        if (want.indexOf(it.urgency) < 0 || notified.has(it.id)) continue;
        observe.wouldAct('reply.notify',
          '待回复通知 · ' + String(it.convName || it.convId).slice(0, 40) + ' · ' + (URGENCY_T[it.urgency] || it.urgency));
        recorded += 1;
        if (recorded >= (c.notifyMax || DEF.notifyMax)) break;
      }
      return 0;
    }
    let n = 0;
    for (const it of items) {
      if (n >= (c.notifyMax || DEF.notifyMax)) break;
      const pass = admit && admit.enabled()
        ? admit.check('reply.notify', 'push', { key: it.id, allow: want.indexOf(it.urgency) >= 0, quiet: false }).pass
        : (want.indexOf(it.urgency) >= 0 && !notified.has(it.id));
      if (!pass) continue;
      const when = it.at ? stampLocal(it.at) : '';
      const r = enqueueFn(root, {
        id: 'reply-' + it.id,
        kind: 'reply',
        title: '待回复 · ' + String(it.convName || it.convId).slice(0, 60),
        summary: (URGENCY_T[it.urgency] || '待回复') + (when ? ' · ' + when : '')
          + (it.reason ? ' · ' + String(it.reason).slice(0, 80) : ''),
        source: it.channel === 'wechat' ? '微信' : '钉钉',
        link: 'msgcenter.html',
        at: new Date(nowFn()).toISOString()
      });
      notified.add(it.id);
      if (r && r.ok) n += 1;
    }
    return n;
  }

  /* 预热（默认关）：只在显式配了 maxPrewarm>0 且注入 suggest 时跑，串行、失败不重试 */
  async function prewarm(items) {
    const c = conf();
    const n = Number(c.maxPrewarm) || 0;
    if (n <= 0 || typeof suggestFn !== 'function') return 0;
    const want = c.prewarmUrgency || DEF.prewarmUrgency;
    const todo = items.filter(x => want.indexOf(x.urgency) >= 0 && x.state.suggested !== 'ready').slice(0, n);
    let done = 0;
    for (const it of todo) {
      try {
        const r = await suggestFn(root, it.id, { cfg: c.suggest || null, ctxCfg: c.context || null });
        if (r && r.ok) done += 1;
      } catch (e) { /* 预热失败不影响候选聚合 */ }
    }
    return done;
  }

  /* 决策模型批跑（百炼 decision-model-preview 经 bl 子进程）：
   *   · 只处理「新出现 / 对话推进（fp 变）」的候选 —— state.decidedFp 命中即跳过，稳态零调用；
   *   · 取不到对方最后一条的候选不发判定（拿元数据猜「需不需要回」会误杀），保留规则层结论；
   *   · 失败写 decideFailAt 退避 retryMs，绝不让聚合与规则兜底中断。
   * 只改内存中的 urgency/follow 与 state.decided（结论与概率，无输入文本）。 */
  async function decidePass(items, c) {
    const dc = Object.assign({}, replyDecide.DEF, c.decision || {});
    let eng;
    try { eng = engineFn({ cfg: dc }); } catch (e) { eng = { ready: false, note: '' }; }
    /* mode 单独回传：enabled=false 既可能是真关停、也可能是自动模式下引擎未就绪，
     * 状态面（启动日志 / 设置页）要能区分「关闭」与「降级兜底」 */
    const off = String(process.env.OW_REPLY_DECIDE || '').toLowerCase() === 'off' || dc.mode === 'off';
    const mode = off ? 'off' : (dc.mode || 'auto');
    if (!replyDecide.enabled(dc, eng)) {
      return { enabled: false, ready: !!(eng && eng.ready), mode: mode, done: 0, tried: 0, engine: eng };
    }
    const now = nowFn();
    const dtDoc = config.readJson(path.join(root, 'data', 'dingtalk-today.json'));
    const retryMs = Number(dc.retryMs) || replyDecide.DEF.retryMs;
    const todo = items.filter(function (it) {
      const st = it.state || {};
      if (st.decidedFp === it.fp) return false;
      if (st.decideFailAt && now - st.decideFailAt < retryMs) return false;
      return !!replyDecide.lastTextOf(root, it, { maxMsgChars: dc.maxMsgChars, dtDoc: dtDoc });
    }).slice(0, Math.max(0, Number(dc.maxPerTick) || replyDecide.DEF.maxPerTick));
    if (!todo.length) return { enabled: true, ready: true, mode: mode, done: 0, tried: 0, engine: eng };

    const conc = Math.min(4, Math.max(1, Number(dc.concurrency) || replyDecide.DEF.concurrency));
    let done = 0, tried = 0, i = 0;
    async function runOne() {
      while (i < todo.length) {
        const it = todo[i++];
        tried += 1;
        let r;
        try {
          r = await decideFn(root, it, { cfg: dc, engine: eng, dtDoc: dtDoc });
        } catch (e) {
          r = { ok: false, code: 'error', note: String((e && e.message) || e).slice(0, 160) };
        }
        const st = it.state;
        if (r && r.ok) {
          const ap = replyDecide.apply(it, r, dc);
          if (ap) {
            if (ap.follow) it.follow = ap.follow; else delete it.follow;
            it.urgency = ap.urgency;
            st.noFollow = ap.noFollow;
          }
          st.decidedFp = it.fp;
          /* 只存结论与概率；请求素材（最后一条消息）在这里已被丢弃 */
          st.decided = {
            needReply: r.needReply, courtesy: r.courtesy, hasQuestion: r.hasQuestion,
            urgency: r.urgency ? { level: r.urgency.level, score: r.urgency.score, confidence: r.urgency.confidence } : null,
            model: r.model || dc.model, ms: r.ms || 0, at: new Date(now).toISOString()
          };
          st.decideFailAt = null;
          st.decideNote = null;
          done += 1;
          ledAppend({
            id: 'reply-decide-' + it.fp, source: 'reply.decide', thread: it.fp, trigger: 'decision-pass',
            gate: { pass: !!ap, reason: ap ? 'decided' : 'bad_response', level: 'model' },
            decision: ap ? (ap.follow ? 'accept' : 'ignore') : 'unavailable',
            ref: { id: it.id, urgency: it.urgency, needReply: r.needReply, courtesy: r.courtesy },
            correlation: it.id
          });
        } else {
          st.decideFailAt = now;
          st.decideNote = String((r && (r.code || r.note)) || 'error').slice(0, 120);
          ledAppend({
            id: 'reply-decide-' + it.fp, source: 'reply.decide', thread: it.fp, trigger: 'decision-pass',
            gate: { pass: false, reason: String((r && (r.code || r.note)) || 'error').slice(0, 160), level: 'model' },
            decision: 'unavailable', correlation: it.id
          });
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(conc, todo.length) }, runOne));
    return { enabled: true, ready: true, mode: mode, done: done, tried: tried, engine: eng };
  }

  async function tick() {
    if (timer) { clearTimeoutFn(timer); timer = null; }
    nextAt = null;
    if (stopping || !enabled()) return;
    const c = conf();
    if (running) { skippedOverlap += 1; schedule(c.intervalMs); return; }
    const busy = busyFn();
    if (busy) { skippedBusy += 1; schedule(c.intervalMs); return; }

    running = true;
    runs += 1;
    const startedAt = nowFn();
    try {
      const doc = collectFn({ root: root, now: startedAt, cfg: c.collect || undefined });
      const items = (doc && doc.items) || [];
      let dec = { enabled: false, ready: false, mode: null, done: 0, tried: 0, engine: null };
      try { dec = await decidePass(items, c); } catch (e) {
        dec = { enabled: false, ready: false, mode: null, done: 0, tried: 0, engine: null, error: String((e && e.message) || e).slice(0, 160) };
      }
      /* 工作流分类轮（2026-10-24）：旁路增强，失败/未启用绝不挡聚合。分类只在指纹变化时
       * 重判（wflow 表 fp 缓存），稳态零模型调用；只推计数进 SSE。 */
      let wf = { ok: false, ruled: 0, judged: 0 };
      try {
        wf = await classifyFn(root, { doc: { items: items }, cfg: c.wflow || {},
          log: m => console.log('  [' + stamp() + '] ' + m) }) || wf;
      } catch (e) { /* 分类失败旁路 */ }
      if (dec.done) {
        replyIndex.sortItems(items);       /* 判定改写了紧急度：按同一口径重排、重算统计 */
        replyIndex.recount(doc);
      }
      const sig = items.map(x => x.fp + ':' + x.urgency).join(',');
      const changed = sig !== lastSig;
      /* 判定失败/无文本也改写 state：只靠 sig 会漏存，退避就形同虚设、下一轮又打一遍 */
      const dirty = dec.tried > 0;
      if (changed || dirty) { replyIndex.save(root, doc); if (changed) lastSig = sig; }
      const s = (doc && doc.stats) || {};
      /* 每轮都清一次过期/寒暄通知：候选没变时也可能因判定（state.noFollow）而该收走 */
      const pruned = pruneReplies(items);

      last = {
        status: 'ok',
        at: new Date(startedAt).toISOString(),
        okAt: new Date(startedAt).toISOString(),
        error: null,
        ms: nowFn() - startedAt,
        total: s.total || 0, high: s.high || 0,
        wechat: s.wechat || 0, dingtalk: s.dingtalk || 0,
        ready: s.ready || 0,
        changed: changed,
        notified: 0, prewarmed: 0, pruned: pruned,
        engine: null,
        decided: dec.done, decideTried: dec.tried,
        decisionEngine: {
          enabled: !!dec.enabled, ready: !!(dec.engine && dec.engine.ready), mode: dec.mode || 'auto',
          model: (dec.engine && dec.engine.model) || replyDecide.MODEL,
          workspaceId: (dec.engine && dec.engine.workspaceId) || '',
          note: (dec.engine && dec.engine.note) || dec.error || ''
        },
        wflowClassified: (wf.judged || 0) + (wf.ruled || 0), wflowRuled: wf.ruled || 0
      };
      ledAppend({
        id: 'reply-run-' + startedAt, source: 'reply', trigger: 'tick',
        gate: { pass: true, reason: 'round', level: 'rule' },
        ref: { total: s.total || 0, high: s.high || 0, changed: changed, decided: dec.done, decideTried: dec.tried, pruned: pruned }
      });
      if (changed) {
        last.notified = pushNotify(items);
        last.prewarmed = await prewarm(items);
        /* SSE 只推计数与时间：页面据此重拉 /reply/candidates，正文永远走单独请求 */
        if (bus) bus.emit('reply-candidates', {
          at: last.at, total: last.total, high: last.high,
          wechat: last.wechat, dingtalk: last.dingtalk, ready: last.ready || 0
        });
      }
      fails = 0;
    } catch (e) {
      fails += 1;
      last = Object.assign({}, last, {
        status: 'error', at: new Date(startedAt).toISOString(),
        error: String((e && e.message) || e).slice(0, 200), ms: nowFn() - startedAt, changed: false
      });
    } finally {
      running = false;
    }
    if (stopping) return;
    schedule(fails > 0
      ? Math.min(c.intervalMs * Math.pow(2, Math.min(fails, 6)), c.maxBackoffMs)
      : c.intervalMs);
  }

  function start() {
    if (stopping || timer || running) return false;
    if (!enabled()) return false;
    schedule(conf().startDelayMs);
    return true;
  }
  function stop() {
    stopping = true;
    if (timer) { clearTimeoutFn(timer); timer = null; }
    nextAt = null;
  }
  function runNow() {
    if (running || !enabled()) return Promise.resolve(null);
    return Promise.resolve(tick());
  }
  function state() {
    const c = conf();
    return {
      enabled: enabled(), running: running, cadenceMs: c.intervalMs, runs: runs, fails: fails,
      skippedBusy: skippedBusy, skippedOverlap: skippedOverlap,
      nextAt: nextAt ? new Date(nextAt).toISOString() : null,
      lastStatus: last.status, lastError: last.error, lastRunAt: last.at, lastOkAt: last.okAt, lastMs: last.ms,
      total: last.total, high: last.high, wechat: last.wechat, dingtalk: last.dingtalk,
      ready: last.ready || 0, changed: last.changed, notified: last.notified, pruned: last.pruned || 0,
      decided: last.decided || 0, decideTried: last.decideTried || 0, decisionEngine: last.decisionEngine || null,
      wflowClassified: last.wflowClassified || 0, wflowRuled: last.wflowRuled || 0,
      prewarm: Number(c.maxPrewarm) || 0, notifyOn: c.notify !== false
    };
  }

  return { start, stop, state, enabled, runNow, tick };
}

module.exports = { create, DEF, URGENCY_T };
