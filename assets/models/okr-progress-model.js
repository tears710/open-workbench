/* Open Workbench · 述职进展回填模型（okr.html「⇪ 述职回填 CRD」）
 * 纯函数、无 DOM：页面（assets/pages/okr.js）与 node --test 共用。
 * 输入为 data/okr.js 快照原样对象；从 mount.evidence 按 O 聚合：
 *   ① O 级进展草稿——claim＋实测数字＋判定＋口径缺口，忠实述职原文，不推算百分比；
 *   ② KR 状态建议——仅映射自评判定：该 KR 证据全部「达成」→ 进度 100＋已完成(5)；
 *     含「风险」→ 风险态(3)；部分达成 / 推进中不产生建议（无百分比可写）。
 * 建议仅供参考，真正写入须页面逐项勾选（人工确认红线）。 */
(function (root, factory) {
  const model = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = model;
  else root.OW_OKR_PROG = model;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const STATUS_LABEL = { 0: '未开始', 1: '正常', 3: '风险', 5: '已完成', 6: '高风险' };
  const MAX_DESC = 4000; /* 与桥 POST /okr-progress 的 description 白名单上限一致 */

  function clip(s, n) {
    const t = String(s == null ? '' : s).trim();
    return t.length > n ? t.slice(0, n - 1) + '…' : t;
  }

  /* 单条证据 → 进展草稿行（markdown；判定/claim/实测/缺口全为述职原文口径） */
  function evLine(e) {
    const tgt = e.kr ? e.kr : 'O 层';
    let s = '- **' + tgt + ' · ' + clip(e.verdict, 12) + '** ' + clip(e.claim, 200);
    if ((e.nums || []).length) s += '\n  - 实测：' + e.nums.map(function (n) { return clip(n, 80); }).join('；');
    if (e.gap) s += '\n  - 口径缺口：' + clip(e.gap, 120);
    return s;
  }

  function buildDrafts(okr) {
    const out = { items: [], krSug: [], docTitle: '', at: '' };
    if (!okr || !Array.isArray(okr.objectives)) return out;
    const MT = okr.mount || {}, EV = MT.evidence || [];
    if (!EV.length) return out;
    out.docTitle = (MT.doc || {}).title || '述职';
    out.at = (okr._fetchedAt || okr.generatedAt || '').slice(0, 10);

    /* ① O 级进展草稿 */
    out.items = okr.objectives.map(function (o) {
      const evs = EV.filter(function (e) { return e.o === o.idx; });
      if (!evs.length) return null;
      const head = '**S1 述职进展回填**（源：《' + out.docTitle + '》' + (out.at ? ' · 快照 ' + out.at : '') + '）';
      const desc = clip(head + '\n' + evs.map(evLine).join('\n'), MAX_DESC);
      return { oIdx: o.idx, oId: o.id, title: clip(o.title || o.displayTitle || '', 80), evCount: evs.length, desc: desc };
    }).filter(Boolean);

    /* ② KR 状态建议：同一 KR 多条证据保守聚合（任一风险→风险；否则全达成→已完成 100） */
    const byKr = {};
    EV.forEach(function (e) {
      if (!e.kr) return;
      const key = e.o + '|' + e.kr;
      (byKr[key] = byKr[key] || []).push(e);
    });
    Object.keys(byKr).forEach(function (key) {
      const parts = key.split('|'), oi = parts[0], ki = parts[1];
      const o = okr.objectives.filter(function (x) { return x.idx === oi; })[0];
      const k = o && (o.keyResults || []).filter(function (x) { return x.idx === ki; })[0];
      if (!o || !k || !k.id) return; /* KR 已不在快照（可能被删），跳过 */
      const evs = byKr[key];
      const verdicts = evs.map(function (e) { return e.verdict || ''; });
      let sug = null;
      if (verdicts.length && verdicts.every(function (v) { return v === '达成'; })) {
        sug = { progress: 100, status: 5, label: '已完成 · 进度 100%' };
      } else if (verdicts.indexOf('风险') >= 0) {
        sug = { status: 3, label: '风险态' };
      }
      if (!sug) return;
      const already = k.status === sug.status && (sug.progress == null || Number(k.progress) === sug.progress);
      out.krSug.push({
        oIdx: oi, oId: o.id, krIdx: ki, krId: k.id, title: clip(k.title, 80),
        verdicts: verdicts, sug: sug,
        cur: { status: k.status, progress: k.progress, statusLabel: STATUS_LABEL[k.status] != null ? STATUS_LABEL[k.status] : '—' },
        already: already
      });
    });
    return out;
  }

  return { STATUS_LABEL: STATUS_LABEL, MAX_DESC: MAX_DESC, buildDrafts: buildDrafts };
});
