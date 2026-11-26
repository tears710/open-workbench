/* 战略方向（独立页）：工作台标准卡片版式。数据契约不变（cockpit-model.strategyView），
 * 经营数字（stats）与双十百千计划（plans）仅保留在契约中，页面不展示。
 * 未配置 / 无主线时显示空态指引。 */
(function () {
  'use strict';
  const S = window.SA, M = window.OW_COCKPIT, esc = S.esc;

  function el(id) { return document.getElementById(id); }

  function head(v) {
    el('sgHead').removeAttribute('hidden');
    var src = v.source || {};
    var meta = [];
    if (src.title) {
      meta.push('来源 ' + (src.href
        ? '<a href="' + esc(S.safeUrl(src.href)) + '" target="_blank" rel="noopener">' + esc(src.title) + ' ›</a>'
        : esc(src.title)));
    }
    if (src.date) meta.push(esc(src.date));
    if (v.updatedAt) meta.push('更新 ' + esc(v.updatedAt));
    el('sgMeta').innerHTML = meta.join(' · ');
    el('sgLine').textContent = v.headline;
    el('sgPaths').innerHTML = (v.paths || []).map(function (p) {
      return '<span class="tag">' + esc(p) + '</span>';
    }).join('');
  }

  function pillars(v) {
    if (!v.pillars.length) { el('sgPillars').hidden = true; return; }
    el('sgPillars').removeAttribute('hidden');
    el('sgPillarGrid').innerHTML = v.pillars.map(function (p) {
      var color = { blue: 'blue', b: 'b', purple: 'purple', green: 'green' }[p.color] || '';
      return '<div class="card pad sg-card"><span class="tag ' + color + '">' + esc(p.tag || '—') + '</span>'
        + '<h4>' + esc(p.t) + '</h4><p>' + esc(p.d) + '</p></div>';
    }).join('');
  }

  function shifts(v) {
    if (!v.shifts.length) { el('sgShifts').hidden = true; return; }
    el('sgShifts').removeAttribute('hidden');
    el('sgShiftList').innerHTML = v.shifts.map(function (x) {
      return '<div class="sg-shift"><span class="fr">' + esc(x.from)
        + '</span><span class="ar">→</span><span class="to">' + esc(x.to) + '</span></div>';
    }).join('');
  }

  function acts(v) {
    if (!v.actions.length) { el('sgCta').hidden = true; return; }
    el('sgCta').removeAttribute('hidden');
    el('sgActCount').textContent = v.actions.length + ' 条 · 对齐到本周';
    el('sgActList').innerHTML = v.actions.map(function (a) {
      return '<div class="sg-act"><span>' + esc(a.t) + '</span>'
        + (a.href ? '<a class="qgo" href="' + esc(S.safeUrl(a.href)) + '">' + esc(a.go || '前往') + ' ›</a>' : '') + '</div>';
    }).join('')
      + (v.readMore ? '<p class="dm-foot" style="margin-top:12px">延伸阅读：<a href="' + esc(S.safeUrl(v.readMore.href)) + '">'
        + esc(v.readMore.t) + ' ›</a></p>' : '');
  }

  function render() {
    const v = M.strategyView({ strategy: window.__STRATEGY__ || null });
    const empty = el('blkStratEmpty');
    if (!v) {
      Array.prototype.forEach.call(document.querySelectorAll('.ppanel.active > section'), function (s) { s.hidden = true; });
      empty.hidden = false;
      return;
    }
    empty.hidden = true;
    head(v); pillars(v); shifts(v); acts(v);
  }

  S.boot(function () { render(); });
})();
