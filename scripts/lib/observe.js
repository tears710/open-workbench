'use strict';
/*
 * Open Workbench · observe 干跑模式（借鉴 Super-agent 的「默认观察再放开主动」）
 *
 * 规则级三档：act = 现行行为；notify = 执行并记账；observe = 不通知不写不发送，
 * 只往统一账本记一行 would_act（拟动作摘要 ≤160 字，整行过 redact）。
 * 首批只挂两个通知类规则（reply.notify / report.reminder）——绝不挂有副作用的
 * 写/发送动作（白名单在 config.sanitize 收紧，见 config.js observe 段）。
 */
const DEF = Object.freeze({ mode: 'auto' });
const OBSERVABLE_RULES = ['reply.notify', 'report.reminder'];

function create(opts) {
  const o = opts || {};
  const cfg = typeof o.cfg === 'function' ? o.cfg : (() => o.cfg || {});
  const nowFn = o.now || (() => Date.now());
  const ledger = o.ledger || null;
  const observed = new Map();

  function enabled() {
    if (String(process.env.OW_OBSERVE || '').toLowerCase() === 'off') return false;
    return String((cfg().observe || {}).mode || DEF.mode) !== 'off';
  }

  function rulesOf() {
    const r = (cfg().observe || {}).rules || {};
    return r && typeof r === 'object' && !Array.isArray(r) ? r : {};
  }

  function modeOf(rule) {
    if (!enabled()) return 'act';
    const m = rulesOf()[rule] && rulesOf()[rule].mode;
    return ['observe', 'notify', 'act'].indexOf(m) >= 0 ? m : 'act';
  }

  /* 干跑记录：只记拟动作摘要，不通知不写不发送。调用方必须在「本会执行」的位置调用 */
  function wouldAct(rule, summary) {
    observed.set(rule, (observed.get(rule) || 0) + 1);
    if (!ledger || !ledger.enabled()) return { ok: false, code: 'no_ledger' };
    return ledger.append({
      id: 'observe-' + rule + '-' + nowFn(),
      source: rule, trigger: 'would-act',
      gate: { pass: true, reason: 'observe', level: 'rule' },
      decision: 'would_act',
      ref: { summary: String(summary == null ? '' : summary).slice(0, 160) }
    });
  }

  function stats() {
    return {
      enabled: enabled(),
      rules: OBSERVABLE_RULES.map(function (r) {
        return { name: r, mode: modeOf(r), observed: observed.get(r) || 0 };
      })
    };
  }

  return { modeOf, wouldAct, stats, enabled, DEF, OBSERVABLE_RULES };
}

module.exports = { create, DEF, OBSERVABLE_RULES };
