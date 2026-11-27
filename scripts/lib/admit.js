'use strict';
/*
 * Open Workbench · 公共两级准入闸门（借鉴 Super-agent「程序规则先筛、模型判断在后」的第一级）
 *
 * 与 scripts/lib/live/gate.js 的分工：那是 /live 网关的并发闸（singleflight+令牌桶），
 * 这是准入判定闸——生产者把「能不能做」的规则层判断交给 check()，模型层判断仍留在各
 * 判定模块（reply/decide、triage 等）。闸门结论由生产者写进自己的账本行 gate 字段，
 * 本模块不产生账本行（避免双记）。
 *
 * 内置规则（全部可选，按 opts 显式给出才生效）：
 *   allow===false      白名单拒绝
 *   key                幂等键：同 key 二次 check 拒绝
 *   quiet===true       静默时段
 *   minGapMs           按 source+trigger 的水位（距上次放行不足即拒）
 *   windowMs+maxPerWindow  滑动窗口预算
 *   maxPerRound        按 source 的每轮预算（resetRound 重置，对齐 reply notifyMax 等现状口径）
 *   backoff            经 note(key,false) 回填失败后 retryMs 内拒绝
 * 逃生舱：OW_ADMIT=off 或 config.admit.mode:'off' → check 恒 pass（等价旧逻辑）。
 */
const DEF = Object.freeze({ mode: 'auto', retryMs: 600000 });

function create(opts) {
  const o = opts || {};
  const cfg = typeof o.cfg === 'function' ? o.cfg : (() => o.cfg || {});
  const nowFn = o.now || (() => Date.now());
  const inQuietFn = typeof o.inQuiet === 'function' ? o.inQuiet : null;

  const seen = new Set();
  const lastPass = new Map();      /* source|trigger -> ms */
  const round = new Map();         /* source -> n */
  const backoffUntil = new Map();  /* key -> ms */

  function enabled() {
    if (String(process.env.OW_ADMIT || '').toLowerCase() === 'off') return false;
    return String((cfg().admit || {}).mode || DEF.mode) !== 'off';
  }

  function conf() { return Object.assign({}, DEF, cfg().admit || {}); }

  function quietNow(date) {
    if (!inQuietFn) return false;
    try { return !!inQuietFn({}, date); } catch (e) { return false; }
  }

  function check(source, trigger, o2) {
    const opts = o2 || {};
    const t = nowFn();
    const deny = reason => ({ pass: false, reason: reason, level: 'rule' });
    if (!enabled()) return { pass: true, reason: 'admit-off', level: 'rule' };
    if (opts.allow === false) return deny('not-allowed');
    if (opts.key != null) {
      const k = String(opts.key);
      if (seen.has(k)) return deny('duplicate');
      if (backoffUntil.has(k) && backoffUntil.get(k) > t) return deny('backoff');
    }
    if (opts.quiet === true) return deny('quiet');
    if (opts.quiet !== false && quietNow(new Date(t))) return deny('quiet');
    const sk = source + '|' + trigger;
    if (opts.minGapMs && lastPass.has(sk) && t - lastPass.get(sk) < Number(opts.minGapMs)) return deny('watermark');
    if (opts.windowMs) {
      const lastW = (round.get(sk + ':wt') || 0);
      if (t - lastW >= Number(opts.windowMs)) round.set(sk + ':w', 0);
      if ((round.get(sk + ':w') || 0) >= Number(opts.maxPerWindow || 0)) return deny('window-budget');
    }
    if (opts.maxPerRound != null && (round.get(source) || 0) >= Number(opts.maxPerRound)) return deny('round-budget');

    if (opts.key != null) seen.add(String(opts.key));
    lastPass.set(sk, t);
    round.set(source, (round.get(source) || 0) + 1);
    if (opts.windowMs) {
      const skw = sk + ':w';
      if (!round.has(skw + 't') || t - round.get(skw + 't') >= Number(opts.windowMs)) { round.set(skw, 0); round.set(skw + 't', t); }
      round.set(skw, (round.get(skw) || 0) + 1);
    }
    return { pass: true, reason: 'ok', level: 'rule' };
  }

  /* 生产者回填成败：失败按 key 进 backoff（retryMs 默认 10min），成功清除 */
  function note(key, ok, retryMs) {
    const k = String(key == null ? '' : key);
    if (!k) return;
    if (ok) { backoffUntil.delete(k); return; }
    backoffUntil.set(k, nowFn() + (Number(retryMs) || conf().retryMs));
  }

  function resetRound(source) { round.set(source, 0); }

  function state() {
    return {
      enabled: enabled(),
      seen: seen.size,
      backoff: backoffUntil.size,
      bySource: Array.from(round.entries()).filter(([k]) => !k.endsWith(':w') && !k.endsWith(':wt')).map(([k, v]) => ({ source: k, n: v })).slice(0, 20)
    };
  }

  return { check, note, resetRound, state, enabled };
}

module.exports = { create, DEF };
