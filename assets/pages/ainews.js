/* AI 资讯：钉钉 AI 表格「拓新原始数据」新闻流 → AI 宽口径过滤 + 标题去重后的资讯流
 * 口径：只做 AI 产业相关性过滤与去重，不改写标题与摘要；原文链接直达信源。 */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc;
  const D = window.__AI_NEWS__ || { status: 'unconfigured', rows: [] };
  const ST = window.__AI_NEWS_STATUS__ || {};
  const ROWS = D.rows || [];
  const TAGS = D.tags || [];
  const TAG_SHORT = {
    '大模型 / Agent': '大模型/Agent', '算力 / 芯片': '算力/芯片', '具身智能 / 机器人': '具身/机器人',
    '融资 / 并购': '融资并购', '产品 / 应用': '产品应用', '政策 / 研究': '政策研究', '海外动态': '海外动态'
  };
  const TAG_CLS = {
    '大模型 / Agent': 'blue', '算力 / 芯片': 'purple', '具身智能 / 机器人': 'green',
    '融资 / 并购': 'amber', '产品 / 应用': 'b', '政策 / 研究': 'tbd', '海外动态': 'tbd'
  };
  const DAY = 86400000;
  const state = { days: 'all', tag: 'all', src: 'all', q: '' };

  function startOfDay(ms) { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); }
  function dayKey(iso) { const t = Date.parse(iso); return isFinite(t) ? startOfDay(t) : null; }
  function pubTime(iso) { const t = Date.parse(iso); if (!isFinite(t)) return null; return t; }
  function hhmm(iso) { const t = pubTime(iso); if (t == null) return '—'; const d = new Date(t); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }
  function dayLabel(key) {
    const today = startOfDay(Date.now());
    if (key === today) return '今日';
    if (key === today - DAY) return '昨天';
    const d = new Date(key);
    return (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日';
  }
  function tagShort(t) { return TAG_SHORT[t] || t; }
  function tagTag(t) { return '<span class="tag ' + (TAG_CLS[t] || 'tbd') + '">' + esc(tagShort(t)) + '</span>'; }

  function inWindow(r) {
    if (state.days === 'all') return true;
    const k = dayKey(r.pubAt);
    if (k == null) return false;
    const today = startOfDay(Date.now());
    return state.days === 'today' ? k === today : k >= today - 2 * DAY;
  }
  function pass(r) {
    if (!inWindow(r)) return false;
    if (state.tag !== 'all' && (r.tags || []).indexOf(state.tag) < 0) return false;
    if (state.src !== 'all' && r.source !== state.src) return false;
    if (state.q) {
      const hay = [r.title, r.summary, r.company, r.source, r.region].join(' ').toLowerCase();
      if (hay.indexOf(state.q) < 0) return false;
    }
    return true;
  }

  function renderKpis() {
    const el = document.getElementById('anKpis');
    if (!ROWS.length) { el.innerHTML = '<span class="dt-k"><b>—</b>暂无 AI 资讯</span>'; return; }
    const today = startOfDay(Date.now());
    const todayN = ROWS.filter(r => dayKey(r.pubAt) === today).length;
    const srcN = new Set(ROWS.map(r => r.source).filter(Boolean)).size;
    const kpi = (n, l, s, color) => '<span class="dt-k" tabindex="0" data-tip="' + esc(l + '：' + s) + '"><b' + (color ? ' style="color:' + color + '"' : '') + '>' + n + '</b>' + esc(l) + '</span>';
    el.innerHTML = kpi(ROWS.length, 'AI 资讯（去重后）', 'AI 宽口径过滤 + 标题归一去重后的条数')
      + kpi(todayN, '今日新增', '按发布时间落在今天统计', todayN ? '' : '#94a3b8')
      + kpi(srcN, '覆盖信源', '去重后资讯涉及的信源数')
      + kpi(D.rawTotal || ROWS.length, '原始新闻', '原始数据表中本次抓取的记录数（已被过滤与去重）');
  }

  function chip(k, label, n, active) {
    return '<button type="button" class="chip' + (active ? ' active' : '') + '" data-k="' + esc(k) + '">'
      + esc(label) + (n != null ? '<span class="c">' + n + '</span>' : '') + '</button>';
  }
  function renderBar() {
    const el = document.getElementById('anBar');
    const today = startOfDay(Date.now());
    const todayN = ROWS.filter(r => dayKey(r.pubAt) === today).length;
    const d3N = ROWS.filter(r => { const k = dayKey(r.pubAt); return k != null && k >= today - 2 * DAY; }).length;
    const tags = TAGS.map(t => ({ t: t, n: ROWS.filter(r => (r.tags || []).indexOf(t) >= 0).length })).filter(x => x.n > 0);
    el.innerHTML = '<span class="an-grp">时间</span>'
      + chip('days:all', '全部', ROWS.length, state.days === 'all')
      + chip('days:today', '今日', todayN, state.days === 'today')
      + chip('days:3d', '近 3 天', d3N, state.days === '3d')
      + '<span class="an-grp an-grp2">方向</span>'
      + chip('tag:all', '全部', null, state.tag === 'all')
      + tags.map(x => chip('tag:' + x.t, tagShort(x.t), x.n, state.tag === x.t)).join('');
    el.querySelectorAll('.chip').forEach(function (b) {
      b.addEventListener('click', function () {
        const v = b.dataset.k;
        if (v.indexOf('days:') === 0) state.days = v.slice(5);
        else state.tag = v.slice(4);
        renderBar();
        renderFeed();
      });
    });
  }

  function renderSources() {
    const el = document.getElementById('an-src');
    const list = (D.sources && D.sources.length ? D.sources : Array.from(new Set(ROWS.map(r => r.source)))).filter(Boolean).sort();
    el.innerHTML = '<option value="all">全部信源</option>' + list.map(s => '<option value="' + esc(s) + '">' + esc(s) + '</option>').join('');
  }

  function itemHtml(r) {
    const srcs = (r.srcs && r.srcs.length > 1) ? r.srcs.join(' / ') : (r.source || '未标注信源');
    const sub = [r.company && r.company !== '待补充' ? '企业：' + r.company : '', r.region ? '区域：' + r.region : ''].filter(Boolean).join('　');
    const linkable = /^https?:\/\//i.test(r.link || '');
    const head = '<h4 class="an-title">';
    const title = linkable
      ? '<a href="' + esc(S.safeUrl(r.link)) + '" target="_blank" rel="noopener">' + esc(r.title) + '</a>'
      : esc(r.title);
    return '<article class="an-item">'
      + '<div class="an-meta">' + (r.tags || []).map(tagTag).join('') + '<span class="an-src" title="' + esc(srcs) + '">' + esc(srcs) + '</span><time datetime="' + esc(r.pubAt) + '">' + esc(hhmm(r.pubAt)) + '</time></div>'
      + head + title + '</h4>'
      + (r.summary ? '<p class="an-sum">' + esc(r.summary) + '</p>' : '')
      + (sub ? '<div class="an-sub">' + esc(sub) + '</div>' : '')
      + '</article>';
  }

  function renderFeed() {
    const el = document.getElementById('anFeed');
    const list = ROWS.filter(pass);
    if (!list.length) {
      el.innerHTML = '<div class="card pad an-empty">' + (ROWS.length ? '当前筛选条件下没有资讯，试试「全部」时间或清空搜索。' : '暂无 AI 资讯：等待本地服务完成首次同步（钉钉 AI 表格「拓新原始数据」）。') + '</div>';
      return;
    }
    const groups = [];
    const byKey = {};
    list.forEach(function (r) {
      const k = dayKey(r.pubAt);
      const key = k == null ? 'unknown' : String(k);
      if (!byKey[key]) { byKey[key] = { key: k, rows: [] }; groups.push(byKey[key]); }
      byKey[key].rows.push(r);
    });
    el.innerHTML = groups.map(function (g) {
      return '<section class="an-day"><h3 class="an-day-h">' + esc(g.key == null ? '时间未知' : dayLabel(g.key)) + '<span>' + g.rows.length + ' 条</span></h3>'
        + g.rows.map(itemHtml).join('') + '</section>';
    }).join('');
  }

  function renderNote() {
    const note = document.getElementById('anNote');
    if (ST.status === 'degraded') {
      note.innerHTML = '<div class="note" style="margin-top:0;color:var(--amber)"><b>本次同步降级</b> · ' + esc(ST.note || '沿用上次成功快照') + '</div>';
    } else {
      note.innerHTML = '';
    }
    const foot = document.getElementById('anFoot');
    const link = D.url ? '<a href="' + esc(S.safeUrl(D.url)) + '" target="_blank" rel="noopener">打开原始数据表 ↗</a>' : '';
    const cadence = S.fresh && S.fresh.autoNote ? S.fresh.autoNote('ainews', D._fetchedAt) : '';
    foot.innerHTML = '<b>数据口径</b> · ' + link
      + (D.rawTotal ? ' · 原始 ' + D.rawTotal + ' 条，AI 相关去重后 ' + ROWS.length + ' 条' : '')
      + ' · 过滤：大模型 / 智能体 / 算力芯片 / 具身智能 / 机器人 / 自动驾驶 / AI 融资并购 / 政策研究；宏观、行情、财报与重复转载已剔除'
      + (cadence ? '<br>' + esc(cadence) : '');
  }

  S.boot(function () {
    if (!S.cap('ainews')) return;
    S.setFresh([{
      group: 'ainews', label: 'AI 资讯', fetchedAt: D._fetchedAt,
      bad: D.status === 'ok' ? ST.status === 'degraded' : true,
      note: ST.status === 'degraded' ? (ST.note || '同步降级，沿用旧快照') : '',
      hint: '钉钉 AI 表格「拓新原始数据」· tools/sync/aitable_ainews_sync.js'
    }]);
    renderKpis();
    renderBar();
    renderSources();
    renderNote();
    renderFeed();
    document.getElementById('an-src').addEventListener('change', function (e) { state.src = e.target.value; renderFeed(); });
    document.getElementById('an-q').addEventListener('input', function (e) { state.q = String(e.target.value || '').trim().toLowerCase(); renderFeed(); });
  });
})();
