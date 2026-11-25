/* 拓新雷达：AI 表格「拓新企业清单」→ 归属可动性漏斗 / 本周该动 / 产品线进攻名单 / 明细 / 分布 / 详情抽屉
 * 口径：不合成综合分，只用四条产品线等级（MaaS / Qoder / 千问办公 / Agent 席位）+ 优先级 + 档位排序。 */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc, cdCell = S.cdCell, cdLi = S.cdLi;
  const L = window.__LEADS__ || { status: 'unconfigured', rows: [] };
  const ST = window.__LEADS_STATUS__ || {};
  const ROWS = L.rows || [];
  const BY_ID = {};
  ROWS.forEach(function (r) { BY_ID[r.id] = r; });

  /* 与 tools/sync/aitable_leads_sync.js 同口径（BUCKETS / REL_KIND / APPROACH / LV） */
  const BUCKETS = [
    { k: 'open', t: '可以关联', cls: 'green', bar: '#0f9d58', act: '发起关联并建联' },
    { k: 'openOut', t: '可以关联 · 区域外', cls: 'amber', bar: '#65a30d', act: '不交付 BTE，评估后再动' },
    { k: 'verify', t: '待核验', cls: 'amber', bar: '#d97706', act: '人工核实实体与归属' },
    { k: 'own', t: '本团队已跟', cls: 'blue', bar: '#2563eb', act: '内部协同补位，不重复触达' },
    { k: 'taken', t: '已被销售占用', cls: 'purple', bar: '#7c3aed', act: '联系归属销售做方案协同' },
    { k: 'other', t: '其他', cls: 'tbd', bar: '#cbd5e1', act: '已是 KA 客户 / 重复线索 / 无独立主体 / 未判定，按种类处理' }
  ];
  const BUCKET = {};
  BUCKETS.forEach(function (b, i) { b.i = i; BUCKET[b.k] = b; });
  const KIND = {
    own: '本团队已跟', taken: '已被销售占用', free: '未关联', partner: '伙伴关联',
    ka: '已是 KA 客户', dup: '重复线索', invalid: '无独立主体', unknown: '未判定'
  };
  const APPROACH = {
    coop: { t: '内部协同', cls: 'blue' }, cold: { t: '冷建联', cls: 'green' },
    verify: { t: '待核验', cls: 'amber' }, hold: { t: '不触达', cls: 'tbd' },
    other: { t: '其他', cls: 'tbd' }, unknown: { t: '无建议', cls: 'tbd' }
  };
  const LV = { '高': 5, '中高': 4, '中': 3, '低中': 2, '中低': 2, '低': 1, '不适用': 0, '无': 0 };
  const LINES = [['maas', 'MaaS', 'M'], ['qoder', 'Qoder', 'Q'], ['qw', '千问办公', '办'], ['agent', 'Agent 席位', 'A']];
  const STRONG = 4; /* 中高及以上算「这条线能打」 */
  const state = { bucket: 'all', region: 'all', track: 'all', line: 'all', approach: 'all', q: '', sort: 'default', adv: false };

  /* ---------------- 等级 / 派生 ---------------- */
  function lvRank(v) { const s = String(v == null ? '' : v).trim(); return s === '' ? null : (LV[s] != null ? LV[s] : null); }
  function lvCls(n) { return n == null ? 'tbd' : n >= 5 ? 'green' : n >= STRONG ? 'blue' : 'tbd'; }
  function lvOf(r, key) { return lvRank(r[key]); }
  function vec(r) { return LINES.map(function (l) { return lvOf(r, l[0]); }).filter(function (v) { return v != null; }).sort(function (a, b) { return b - a; }); }
  function topLv(r) { const v = vec(r); return v.length ? v[0] : null; }
  function strongLines(r) { return LINES.filter(function (l) { const v = lvOf(r, l[0]); return v != null && v >= STRONG; }); }
  /* 四格等级矩阵：单字母 + 底色，悬浮看全称 */
  function mxStrip(r) {
    return '<span class="ld-mx" tabindex="0" data-tip="' + esc(LINES.map(function (l) {
      return l[1] + '：' + (r[l[0]] || '未评级');
    }).join('　')) + '">' + LINES.map(function (l) {
      const v = lvOf(r, l[0]);
      return '<i class="' + (v == null ? 'na' : 'l' + v) + '">' + esc(l[2]) + '</i>';
    }).join('') + '</span>';
  }
  function lvTag(r, key, label) {
    const v = r[key], n = lvRank(v);
    if (!v) return '<span class="tag tbd">' + esc(label) + ' —</span>';
    return '<span class="tag ' + lvCls(n) + '">' + esc(label) + ' ' + esc(v) + '</span>';
  }
  function bucketTag(r) { const b = BUCKET[r.bucket] || BUCKET.other; return '<span class="tag ' + b.cls + '">' + esc(b.t) + '</span>'; }
  /* 种类与档位同词时（本团队已跟 / 已被销售占用）不重复挂标签 */
  function kindText(r) {
    if (!r.relKind || r.relKind === 'unknown') return '';
    const t = KIND[r.relKind] || '';
    const b = BUCKET[r.bucket];
    return t && (!b || b.t !== t) ? t : '';
  }
  function kindTag(r) {
    const t = kindText(r);
    if (!t) return '';
    return '<span class="tag ' + (r.relKind === 'free' ? 'green' : r.relKind === 'own' ? 'blue' : r.relKind === 'taken' ? 'purple' : 'tbd') + '">' + esc(t) + '</span>';
  }
  function approachTag(r) { const a = APPROACH[r.approachKind] || APPROACH.unknown; return '<span class="tag ' + a.cls + '">' + esc(a.t) + '</span>'; }
  function ownersText(r) {
    if (r.owners && r.owners.length) {
      return r.owners.map(function (o) { return o.n + (o.alias ? '（' + o.alias + '）' : '') + (o.c ? ' · ' + o.c : ''); }).join('、');
    }
    return r.ownerHidden ? '归属人不可见' : '';
  }
  function day(s) { return s ? String(s).slice(5, 10).replace('-', '/') : '—'; }
  function localTime(s) { const d = s ? new Date(s) : null; return d && !isNaN(d) ? d.toLocaleString('zh-CN', { hour12: false }).slice(0, -3) : '—'; }
  function ageDays(s) { const t = s ? new Date(s).getTime() : NaN; return isFinite(t) ? (Date.now() - t) / 86400000 : Infinity; }
  function count(arr, fn) { return arr.filter(fn).length; }
  function kpi(n, l, s, color) { return '<span class="dt-k" tabindex="0" data-tip="' + esc(l + '：' + s) + '"><b' + (color ? ' style="color:' + color + '"' : '') + '>' + n + '</b>' + esc(l) + '</span>'; }
  function leadBtn(r) { return '<button type="button" class="ld-name" data-lead="' + esc(r.id) + '">' + esc(r.name) + '</button>'; }
  function regionText(r) { return [r.province, r.city && r.city.replace(/市$/, '') !== r.province ? r.city.replace(/市$/, '') : ''].filter(Boolean).join(' · ') || '未披露'; }
  function contactText(r) { return [r.hasPhone ? '有电话' : '', r.hasEmail ? '有邮箱' : ''].filter(Boolean).join(' · ') || '无公开联系方式'; }

  /* ---------------- 状态 / 新鲜度 ---------------- */
  function unconfigured() { return L.status === 'unconfigured' || (!ROWS.length && !L._fetchedAt); }
  function renderFresh() {
    if (unconfigured()) { S.setFresh([{ label: '拓新企业清单', bad: true, hint: '未配置 · 见页面配置指引' }]); return; }
    const deg = ST.status === 'degraded';
    const ev = ROWS.reduce(function (m, r) { return r.evidenceAt && r.evidenceAt > m ? r.evidenceAt : m; }, '');
    S.setFresh([
      { label: '拓新企业清单 ' + ROWS.length + ' 条', fetchedAt: L._fetchedAt, warnMs: 86400000, bad: deg, note: deg ? (ST.note || '同步降级 · 沿用 last-good') : '', hint: 'npm run leads:pull（或 refresh --only leads）', link: L.url ? { href: L.url, text: '在 AI 表格中打开 ↗' } : null },
      { label: '关联判定证据 ' + (ev ? String(ev).slice(0, 10) : '—'), fetchedAt: ev || null, warnMs: 14 * 86400000, hint: '鲲鹏关联判定证据时点（关联详情里的最大值）。归属随 CRM 变化，发起关联前须在鲲鹏复核。' },
      { label: '最新信号 ' + day(L.signalLatestAt), fetchedAt: L.signalLatestAt, warnMs: 7 * 86400000, hint: 'AI 表格「最新信号时间」最大值 · 新线索需显式跑 lead-radar（花 LLM 调用费）' }
    ]);
  }
  function renderNote() {
    const el = document.getElementById('ldNote');
    if (unconfigured()) {
      el.innerHTML = '<div class="card pad ld-setup"><b>尚未接入「拓新企业清单」</b>'
        + '<ol><li>复制 <code>tools/aitable_leads.json.example</code> 为 <code>tools/aitable_leads.json</code></li>'
        + '<li>从 AI 表格链接 <code>/i/nodes/&lt;baseId&gt;?sheetId=&lt;tableId&gt;&amp;viewId=&lt;viewId&gt;</code> 填入三个 ID（字段按名称映射，无需字段 ID）</li>'
        + '<li>终端运行 <code>npm run leads:pull</code>（需 dws 已授权钉钉），刷新本页</li></ol></div>';
      document.getElementById('ldRoot').hidden = true;
      document.getElementById('ldKpis').hidden = true;
      return;
    }
    el.innerHTML = ST.status === 'degraded' ? '<div class="note" style="margin-top:12px"><b>同步降级：</b>' + esc(ST.note || '沿用上次成功结果') + '</div>' : '';
  }
  function renderBar() {
    const el = document.getElementById('ldBar');
    if (unconfigured()) { el.innerHTML = ''; return; }
    const canRfr = S.atom ? S.atom.enabled('refresh-group') : true;
    el.innerHTML = (L.url ? '<a class="chip" href="' + esc(S.safeUrl(L.url)) + '" target="_blank" rel="noopener">在 AI 表格中打开 ↗</a>' : '')
      + '<button type="button" class="rfbtn" id="ldRfr"' + (canRfr ? '' : ' disabled title="刷新组动作能力已关闭（系统设置 · 能力与页面）"') + '>↻ 同步 AI 表格</button>'
      + '<span class="hint dim" id="ldBridge" style="font-size:var(--fs-sub)">本地桥检测中…</span>'
      + (L.radarCmd ? S.tipChip('雷达采集命令', '新增线索需先跑 lead-radar（抓信源 + LLM 抽取 + 鲲鹏关联判定，花 LLM 调用费，须显式触发）：\n' + L.radarCmd + '\n跑完后点「同步 AI 表格」拉取。') : '');
    const btn = document.getElementById('ldRfr');
    let online = false;
    S.bridge.ping().then(function (on) {
      online = !!on;
      document.getElementById('ldBridge').textContent = on ? '本地桥在线 · 可页内同步' : '本地桥离线 · 点击查看终端命令';
    });
    btn.onclick = function () {
      if (!canRfr) return;
      if (!online) { S.fresh.offlineBar(true); return; }
      btn.disabled = true; btn.textContent = '同步中…';
      S.atom.refreshGroup('leads').then(function (j) {
        if (j && j.ok) { location.reload(); return; }
        btn.disabled = false; btn.textContent = '↻ 同步 AI 表格';
        alert('同步失败：' + ((j && j.note) || '未知错误'));
      });
    };
  }

  /* ---------------- KPI ---------------- */
  function renderKpis() {
    const n = function (k) { return count(ROWS, function (r) { return r.bucket === k; }); };
    const recent = count(ROWS, function (r) { return ageDays(r.signalAt) <= 7; });
    const pri = count(ROWS, function (r) { return r.isPriority; });
    const strong = count(ROWS, function (r) { return strongLines(r).length > 0; });
    document.getElementById('ldKpis').innerHTML =
      kpi(ROWS.length, '线索总数', '近 7 天新信号 ' + recent + ' 条 · 最新信号 ' + day(L.signalLatestAt) + ' · 有「中高」及以上产品线的 ' + strong + ' 条') +
      kpi(n('open'), '可以关联', '我能自己发起关联的线索 · 其中优先区域 ' + count(ROWS.filter(function (r) { return r.bucket === 'open'; }), function (r) { return r.isPriority; }) + ' · 区域外 ' + n('openOut'), n('open') ? '#0f9d58' : null) +
      kpi(n('verify'), '待核验', '鲲鹏未匹配到工商主体，暂不触达，先人工核实', n('verify') ? '#d97706' : null) +
      kpi(n('own'), '本团队已跟', '内部协同补位，不重复触达', null) +
      kpi(n('taken'), '已被销售占用', '不能关联，可联系归属销售做方案协同（MaaS / Qoder / 千问办公 / Agent 席位）', null) +
      kpi(pri, '优先区域', (L.priorityProvinces || []).join(' / ') + ' 命中 ' + pri + ' 条 · 区域外不交付 BTE ' + count(ROWS, function (r) { return r.outOfRegion; }) + ' 条');
  }

  /* ---------------- 归属可动性漏斗 ---------------- */
  function renderFunnel() {
    const live = BUCKETS.filter(function (b) { return count(ROWS, function (r) { return r.bucket === b.k; }); });
    const total = ROWS.length || 1;
    const bar = live.map(function (b) {
      const c = count(ROWS, function (r) { return r.bucket === b.k; });
      return '<i style="flex:' + c + ';background:' + b.bar + '" title="' + esc(b.t + ' · ' + c + ' 条（' + Math.round(c * 100 / total) + '%）') + '"></i>';
    }).join('');
    const legend = live.map(function (b) {
      const c = count(ROWS, function (r) { return r.bucket === b.k; });
      return '<button type="button" class="ld-tier' + (state.bucket === b.k ? ' active' : '') + '" data-bucket="' + b.k + '">'
        + '<span class="sw" style="background:' + b.bar + '"></span><b>' + esc(b.t) + '</b><span class="c">' + c + '</span>'
        + '<span class="act">' + esc(b.act) + '</span></button>';
    }).join('');
    document.getElementById('ldFunnel').innerHTML = '<div class="ld-bar">' + bar + '</div><div class="ld-legend">' + legend + '</div>';
  }

  /* ---------------- 本周该动 ---------------- */
  function actCard(r) {
    const strong = strongLines(r);
    return '<div class="ld-act" data-lead="' + esc(r.id) + '">'
      + '<div class="hd">' + leadBtn(r) + bucketTag(r)
      + (r.priority ? '<span class="tag ' + (r.priority === '高' ? 'amber' : '') + '">优先级 ' + esc(r.priority) + '</span>' : '')
      + (r.isPriority ? '<span class="tag b">' + esc(regionText(r)) + '</span>' : '<span class="tag tbd">' + esc(regionText(r)) + '</span>')
      + '<span class="rt">' + approachTag(r) + '<span class="dim ld-ev">证据 ' + esc(r.evidenceAt ? String(r.evidenceAt).slice(5, 10) : '—') + '</span></span></div>'
      + '<div class="pl">' + (strong.length
        ? strong.map(function (l) { return lvTag(r, l[0], l[1]); }).join('')
        : '<span class="dim" style="font-size:var(--fs-sub)">无「中高」及以上产品线，先看合作要点再定</span>') + '</div>'
      + '<div class="sum">' + esc(r.summary || r.trackRaw || '—') + '</div>'
      + '<div class="ft"><span class="dim">' + esc(r.track) + '</span><span class="dim">·</span><span class="dim">' + esc(contactText(r)) + '</span>'
      + '<span class="dim">·</span><span class="' + (ageDays(r.signalAt) <= 7 ? 'up' : 'dim') + '">信号 ' + esc(day(r.signalAt)) + '</span>'
      + (r.outOfRegion ? '<span class="tag amber">区域外 · 不交付 BTE</span>' : '') + '</div>'
      + '</div>';
  }
  function actBlock(title, tip, rows, empty) {
    return '<div class="card"><div class="panel-h" style="padding:13px 16px"><span class="pt">' + esc(title) + '</span>' + S.tipIcon(tip)
      + '<span class="pc">' + rows.length + '</span></div><div class="ld-acts">'
      + (rows.length ? rows.map(actCard).join('') : '<div class="li"><span class="sub dim">' + esc(empty) + '</span></div>') + '</div></div>';
  }
  function renderTodo() {
    const open = ROWS.filter(function (r) { return r.bucket === 'open' || r.bucket === 'openOut'; });
    const verify = ROWS.filter(function (r) { return r.bucket === 'verify'; });
    document.getElementById('ldTodo').innerHTML =
      actBlock('可以关联 · 我能自己动的', '销售关联状态＝可以关联：鲲鹏三查（全站客户 / 商务项目 / 我的客户）无人占用，可直接发起关联。已按 优先级 → 产品线最高等级 → 最新信号 排序。发起前请在鲲鹏复核归属。', open, '本轮没有可以关联的线索') +
      actBlock('待核验 · 先核实再动', '销售关联状态＝待核验：鲲鹏未匹配到工商主体（或匹配结果存疑），暂不触达。动作是人工核实企业全称 / ECID 后重跑雷达判定。', verify, '没有待核验线索');
  }

  /* ---------------- 产品线进攻名单 ---------------- */
  function lineRows(key) {
    const hit = function (r) {
      if (key === 'all') return strongLines(r).length > 0;
      const v = lvOf(r, key);
      return v != null && v >= STRONG;
    };
    return ROWS.filter(hit);
  }
  function lineLi(r, key) {
    const v = key === 'all' ? null : lvOf(r, key);
    return '<div class="li ld-li" data-lead="' + esc(r.id) + '"><div class="col2"><span class="mn">' + leadBtn(r) + ' ' + bucketTag(r)
      + (r.priority === '高' ? ' <span class="tag amber">优先级 高</span>' : '')
      + (r.isPriority ? ' <span class="tag b">' + esc(r.province) + '</span>' : '') + '</span>'
      + '<span class="sub">' + esc((key === 'all' ? strongLines(r).map(function (l) { return l[1] + ' ' + (r[l[0]] || ''); }).join(' · ') : (LINES.filter(function (l) { return l[0] === key; })[0][1] + ' ' + (r[key] || ''))) + '　' + (r.summary || '')) + '</span></div>'
      + '<div class="rt">' + approachTag(r) + (v != null ? '<span class="tag ' + lvCls(v) + '">' + esc(r[key]) + '</span>' : mxStrip(r)) + '</div></div>';
  }
  function renderLines() {
    const key = state.line;
    const rows = lineRows(key);
    const groups = BUCKETS.filter(function (b) { return ['open', 'openOut', 'verify', 'own', 'taken'].indexOf(b.k) >= 0; });
    const seg = '<div class="ld-seg" role="tablist" aria-label="产品线切换">' + [['all', '全部']].concat(LINES.map(function (l) { return [l[0], l[1]]; })).map(function (x) {
      const n = lineRows(x[0]).length;
      return '<button type="button" role="tab" class="chip' + (key === x[0] ? ' active' : '') + '" data-line="' + x[0] + '" aria-selected="' + (key === x[0]) + '">' + esc(x[1]) + '<span class="c">' + n + '</span></button>';
    }).join('') + '</div>';
    const body = groups.map(function (b) {
      const g = rows.filter(function (r) { return r.bucket === b.k; });
      if (!g.length) return '';
      const shown = g.slice(0, 6);
      return '<div class="card"><div class="panel-h" style="padding:12px 16px"><span class="pi" style="background:' + b.bar + '1a;color:' + b.bar + '">' + esc(b.t.slice(0, 1)) + '</span>'
        + '<span class="pt">' + esc(b.t) + '</span>' + S.tipIcon(b.act) + '<span class="pc">' + g.length + '</span>'
        + (g.length > shown.length ? '<button type="button" class="chip ld-more" data-bucket="' + b.k + '">看全部 ' + g.length + ' 条 →</button>' : '') + '</div>'
        + '<div class="list" style="max-height:none">' + shown.map(function (r) { return lineLi(r, key); }).join('') + '</div></div>';
    }).join('');
    document.getElementById('ldLines').innerHTML = seg
      + (body || '<div class="card pad"><span class="dim">该产品线暂无「中高」及以上等级的线索</span></div>');
  }

  /* ---------------- 明细表 ---------------- */
  function tracks() {
    const m = {};
    ROWS.forEach(function (r) { m[r.track] = (m[r.track] || 0) + 1; });
    return Object.keys(m).sort(function (a, b) { return m[b] - m[a]; }).map(function (k) { return [k, m[k]]; });
  }
  function chip(group, val, label, n) {
    return '<button type="button" class="chip' + (state[group] === val ? ' active' : '') + '" data-f="' + group + '" data-v="' + esc(val) + '">' + esc(label) + (n != null ? '<span class="c">' + n + '</span>' : '') + '</button>';
  }
  function sel(id, label, opts, cur) {
    return '<select class="ld-sel" id="' + id + '" aria-label="' + esc(label) + '">' + opts.map(function (o) {
      return '<option value="' + esc(o[0]) + '"' + (cur === o[0] ? ' selected' : '') + '>' + esc(o[1]) + '</option>';
    }).join('') + '</select>';
  }
  /* 高级筛选（折叠区）：区域 + 赛道 / 产品线 / 建联 / 排序，默认收起，有生效项时按钮带计数 */
  function advCount() {
    return count(['region', 'track', 'line', 'approach'], function (k) { return state[k] !== 'all'; })
      + (state.sort !== 'default' ? 1 : 0);
  }
  function renderFilters() {
    document.getElementById('ldFilters').innerHTML =
      chip('bucket', 'all', '全部', ROWS.length)
      + BUCKETS.filter(function (b) { return count(ROWS, function (r) { return r.bucket === b.k; }); }).map(function (b) { return chip('bucket', b.k, b.t, count(ROWS, function (r) { return r.bucket === b.k; })); }).join('');
    renderAdv();
  }
  function renderAdv() {
    const el = document.getElementById('ldAdv');
    const lineOpts = [['all', '全部产品线（不限等级）']].concat(LINES.map(function (l) { return [l[0], l[1] + ' 中高及以上']; }));
    const apOpts = [['all', '全部建联方式'], ['coop', '内部协同'], ['cold', '冷建联'], ['verify', '待核验'], ['hold', '不触达']];
    const sortOpts = [['default', '档位 → 优先级 → 等级'], ['signal', '最新信号'], ['priority', '优先级 → 等级'], ['lv', '产品线最高等级']];
    el.classList.toggle('on', state.adv);
    el.innerHTML = chip('region', 'all', '全部区域') + chip('region', 'pri', '优先区域', count(ROWS, function (r) { return r.isPriority; })) + chip('region', 'other', '其他区域') + chip('region', 'out', '区域外不交付', count(ROWS, function (r) { return r.outOfRegion; }))
      + '<span style="width:8px"></span>'
      + sel('ld-track', '赛道筛选', [['all', '全部赛道']].concat(tracks().map(function (t) { return [t[0], t[0] + '（' + t[1] + '）']; })), state.track)
      + sel('ld-line', '产品线筛选', lineOpts, state.line)
      + sel('ld-approach', '建联方式筛选', apOpts, state.approach)
      + sel('ld-sort', '排序', sortOpts, state.sort);
    const n = advCount();
    const tg = document.getElementById('ldAdvTg');
    tg.setAttribute('aria-expanded', state.adv ? 'true' : 'false');
    tg.textContent = state.adv ? '收起 ▴' : (n ? '筛选 ' + n + ' ▾' : '筛选 ▾');
    tg.classList.toggle('active', !!n);
  }
  function matchLine(r) {
    if (state.line === 'all') return true;
    const v = lvOf(r, state.line);
    return v != null && v >= STRONG;
  }
  function filtered() {
    const q = state.q.trim().toLowerCase();
    const rows = ROWS.filter(function (r) {
      if (state.bucket !== 'all' && r.bucket !== state.bucket) return false;
      if (state.region === 'pri' && !r.isPriority) return false;
      if (state.region === 'other' && r.isPriority) return false;
      if (state.region === 'out' && !r.outOfRegion) return false;
      if (state.track !== 'all' && r.track !== state.track) return false;
      if (state.approach !== 'all' && r.approachKind !== state.approach) return false;
      if (!matchLine(r)) return false;
      if (q && [r.name, r.legal, r.summary, r.points, r.trackRaw, r.city, r.province, r.ownerTeam, ownersText(r), r.relDetail].join(' ').toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    const bi = function (r) { return (BUCKET[r.bucket] || BUCKET.other).i; };
    const pri = function (r) { return r.priority === '高' ? 3 : r.priority === '中' ? 2 : r.priority ? 1 : 0; };
    const tlv = function (r) { return topLv(r) == null ? -1 : topLv(r); };
    if (state.sort === 'signal') rows.sort(function (a, b) { return String(b.signalAt || '').localeCompare(String(a.signalAt || '')); });
    else if (state.sort === 'priority') rows.sort(function (a, b) { return (pri(b) - pri(a)) || (tlv(b) - tlv(a)); });
    else if (state.sort === 'lv') rows.sort(function (a, b) { return (tlv(b) - tlv(a)) || (strongLines(b).length - strongLines(a).length); });
    else rows.sort(function (a, b) { return (bi(a) - bi(b)) || (pri(b) - pri(a)) || (tlv(b) - tlv(a)) || String(b.signalAt || '').localeCompare(String(a.signalAt || '')); });
    return rows;
  }
  function renderTable() {
    const rows = filtered();
    document.getElementById('ld-body').innerHTML = rows.map(function (r) {
      const fresh = ageDays(r.signalAt) <= 7;
      const who = ownersText(r);
      const sub = [kindText(r), r.priority ? (r.priority === '高' ? '<span class="amber">优先级高</span>' : '优先级' + esc(r.priority)) : ''].filter(Boolean).join(' · ');
      return '<tr class="ld-row" data-lead="' + esc(r.id) + '"><td>' + leadBtn(r) + ' <span class="dim" style="font-size:var(--fs-meta)">' + esc(r.track) + '</span><div class="tsub ld-sum" title="' + esc(r.summary || '') + '">' + esc(r.summary || r.legal || '') + '</div></td>'
        + '<td>' + bucketTag(r) + (sub ? '<div class="tsub dim">' + sub + '</div>' : '') + '</td>'
        + '<td class="ld-who">' + (who ? esc(who) : '<span class="dim">—</span>') + (r.ownerTeam ? '<div class="tsub dim ld-team" title="' + esc(r.ownerTeam) + '">' + esc(r.ownerTeam) + '</div>' : '') + '</td>'
        + '<td>' + mxStrip(r) + '</td>'
        + '<td>' + (r.isPriority ? '<span class="tag b">' + esc(regionText(r)) + '</span>' : '<span class="dim">' + esc(regionText(r)) + '</span>') + (r.outOfRegion ? '<div class="tsub amber">区域外</div>' : '') + '</td>'
        + '<td>' + approachTag(r) + '<div class="tsub ' + (fresh ? 'up' : 'dim') + '">' + esc(day(r.signalAt)) + '</div></td></tr>';
    }).join('') || '<tr><td colspan="6" class="dim" style="text-align:center;padding:20px">无匹配线索</td></tr>';
    const n = document.getElementById('ldCount');
    if (n) n.textContent = rows.length + ' / ' + ROWS.length + ' 条';
  }

  /* ---------------- 分布 ---------------- */
  function distCard(title, tip, items) {
    const max = Math.max.apply(null, items.map(function (x) { return x.n; }).concat([1]));
    return '<div class="card pad"><b style="font-size:var(--fs-h)">' + esc(title) + '</b>' + (tip ? S.tipIcon(tip) : '') + '<div class="ld-dist">' + items.map(function (x) {
      return '<div class="ld-dr"><span class="k' + (x.hi ? ' hi' : '') + '">' + esc(x.k) + '</span><span class="bar"><i class="all" style="width:' + (x.n * 100 / max) + '%"></i><i class="op" style="width:' + (x.open * 100 / max) + '%"></i></span><span class="v">' + x.n + (x.open ? ' · 可动 ' + x.open : '') + '</span></div>';
    }).join('') + '</div></div>';
  }
  function agg(keyFn) {
    const m = {};
    ROWS.forEach(function (r) {
      const k = keyFn(r);
      const o = m[k] || (m[k] = { k: k, n: 0, open: 0, hi: false });
      o.n++;
      if (r.bucket === 'open' || r.bucket === 'openOut' || r.bucket === 'verify') o.open++;
      if (r.isPriority) o.hi = true;
    });
    return Object.keys(m).map(function (k) { return m[k]; }).sort(function (a, b) { return b.n - a.n; });
  }
  /* 四条产品线的等级堆叠条：一眼看出哪条线的可打面厚 */
  function renderLineDist() {
    const names = ['高', '中高', '中', '低中', '低', '不适用'];
    const colors = { '高': '#0f9d58', '中高': '#2563eb', '中': '#94a3b8', '低中': '#cbd5e1', '低': '#e2e8f0', '不适用': '#f1f5f9' };
    const el = document.getElementById('ldLineDist');
    el.innerHTML = '<div class="ld-stack">' + LINES.map(function (l) {
      const cells = {};
      let none = 0;
      ROWS.forEach(function (r) {
        const v = r[l[0]];
        if (!v) { none++; return; }
        cells[v] = (cells[v] || 0) + 1;
      });
      const seg = names.filter(function (n) { return cells[n]; }).map(function (n) {
        return '<i style="flex:' + cells[n] + ';background:' + colors[n] + '" title="' + esc(l[1] + ' ' + n + ' · ' + cells[n] + ' 条') + '"></i>';
      }).join('');
      const strong = (cells['高'] || 0) + (cells['中高'] || 0);
      return '<div class="ld-srow"><span class="k">' + esc(l[1]) + '</span><span class="bar">' + seg + '</span>'
        + '<span class="v">中高及以上 <b>' + strong + '</b> · 未评 ' + none + '</span></div>';
    }).join('') + '</div>'
      + '<div class="ld-sl">' + names.map(function (n) { return '<span><i style="background:' + colors[n] + '"></i>' + esc(n) + '</span>'; }).join('') + '</div>';
  }
  function renderDist() {
    renderLineDist();
    document.getElementById('ldDist').innerHTML =
      distCard('建联方式', '雷达给出的建联路径：内部协同＝找归属同事补位；冷建联＝自行触达（先补联系人）；待核验＝暂不触达；不触达＝本轮不动。', agg(function (r) { return (APPROACH[r.approachKind] || APPROACH.unknown).t; }).map(function (x) { x.hi = false; return x; }))
      + distCard('赛道分布', '赛道由雷达自由文本归一到工作台方向口径。', agg(function (r) { return r.track; }).map(function (x) { x.hi = false; return x; }))
      + distCard('区域分布（橙色为优先区域）', '优先区域＝' + (L.priorityProvinces || []).join(' / ') + '。区域外线索不交付 BTE。', agg(function (r) { return r.province || '未披露'; }));
  }

  /* ---------------- 详情抽屉（复用 #cust-drawer，不写 hash） ---------------- */
  function poolKey(r) {
    const pool = window.__CUST_POOL__ || [];
    const hit = r.cid ? pool.filter(function (p) { return String(p.cid) === String(r.cid); })[0] : null;
    if (!hit) return null;
    const key = S.CUST_SHORT[hit.name];
    return { name: hit.name, key: key && (window.__CUST_PROFILES__ || {})[key] && S.CUST_META[key] ? key : null };
  }
  function openLead(id) {
    const r = BY_ID[id];
    if (!r) return;
    const dr = document.getElementById('cust-drawer');
    document.getElementById('cd-name').textContent = r.name;
    document.getElementById('cd-pool').textContent = r.legal || '工商主体待补全';
    const badges = [bucketTag(r), kindTag(r)];
    if (r.priority) badges.push('<span class="tag ' + (r.priority === '高' ? 'amber' : '') + '">优先级 ' + esc(r.priority) + '</span>');
    badges.push('<span class="tag ' + (r.isPriority ? 'b' : 'tbd') + '">' + esc(regionText(r)) + '</span>');
    badges.push('<span class="tag">' + esc(r.track) + '</span>');
    if (r.outOfRegion) badges.push('<span class="tag amber">区域外 · 不交付 BTE</span>');
    document.getElementById('cd-badges').innerHTML = badges.join('');
    const B = [];
    const pk = poolKey(r);
    if (pk) B.push('<div class="note" style="margin:0 0 12px"><b>已在我的客户池：</b>' + esc(pk.name) + (pk.key ? ' ' + S.atom.custChip(pk.key, { label: '查看客户画像', title: '打开客户画像' }) : '') + '</div>');

    B.push('<div class="cd-sec"><h4>怎么动' + S.tipIcon('建联方式建议与归属证据来自 lead-radar 的鲲鹏三查（全站客户 / 商务项目 / 我的客户）。归属随 CRM 变化，发起关联前须在鲲鹏复核。') + '</h4></div>'
      + '<div class="cd-dyn"><b>' + esc((APPROACH[r.approachKind] || APPROACH.unknown).t) + '</b>　' + esc(r.approach || '无建联建议') + '</div>'
      + '<div class="cd-grid">' + cdCell('销售关联状态', r.relState || '—') + cdCell('关联种类', r.relKind && r.relKind !== 'unknown' ? KIND[r.relKind] : '—')
      + cdCell('归属销售', ownersText(r) || '—') + cdCell('归属团队', r.ownerTeam || '—')
      + cdCell('判定证据时点', r.evidenceAt || '—') + cdCell('最新信号', r.signalAt ? String(r.signalAt).slice(0, 10) : '—') + '</div>'
      + (r.relDetail ? cdLi('关联详情（原文证据）', esc(r.relDetail)) : ''));

    B.push('<div class="cd-sec"><h4>产品切入（等级矩阵，不合成综合分）' + S.tipIcon('四条产品线等级由雷达按公开信号研判：高 > 中高 > 中 > 低中 > 低 > 不适用。中高及以上视为「这条线能打」。工作台不把它合成分数，避免造出雷达之外的第二套口径。') + '</h4></div>'
      + '<div class="cd-grid">' + LINES.map(function (l) { return cdCell(l[1], r[l[0]] || '未评级'); }).join('') + '</div>'
      + '<div class="ld-lvbar">' + LINES.map(function (l) {
        const v = lvOf(r, l[0]);
        return '<div class="ld-sr"><span>' + esc(l[1]) + '</span><span class="bar"><i style="width:' + (v == null ? 0 : v * 100 / 5) + '%;background:' + (v == null ? 'var(--line)' : v >= 5 ? '#0f9d58' : v >= STRONG ? '#2563eb' : '#94a3b8') + '"></i></span><b>' + esc(r[l[0]] || '—') + '</b></div>';
      }).join('') + '</div>'
      + (r.points ? cdLi('合作要点', esc(r.points)) : ''));

    B.push('<div class="cd-sec"><h4>拓新信号</h4></div>'
      + '<div class="cd-dyn">' + esc(r.summary || '—') + '</div>'
      + '<div class="cd-grid">' + cdCell('赛道（原文）', r.trackRaw || '—') + cdCell('信号时间', r.signalAt ? String(r.signalAt).slice(0, 16).replace('T', ' ') : '—') + '</div>');

    B.push('<div class="cd-sec"><h4>企业主体</h4></div><div class="cd-grid">'
      + cdCell('企业全称', r.legal || '—') + cdCell('区域', regionText(r)) + cdCell('ECID', r.ecid || '—')
      + cdCell('CID', r.cid || '—') + cdCell('联系方式', contactText(r)) + cdCell('表内序号', r.seq != null ? String(r.seq) : '—') + '</div>'
      + (r.website ? cdLi('官网', /^https?:\/\//.test(r.website)
        ? '<a href="' + esc(S.safeUrl(r.website)) + '" target="_blank" rel="noopener">' + esc(r.website) + ' ↗</a>'
        : '<a href="' + esc(S.safeUrl('https://' + r.website)) + '" target="_blank" rel="noopener">' + esc(r.website) + ' ↗</a>') : '')
      + '<div class="note" style="margin:10px 0 0">电话 / 邮箱按隐私护栏不入工作台快照，只保留「有无」用于判断冷建联可行性；需要具体联系方式时在 AI 表格里看。</div>');

    document.getElementById('cd-body').innerHTML = B.join('');
    dr.querySelector('.cd-foot').innerHTML = '来源：钉钉 AI 表格「' + esc(L.tableName || '拓新企业清单') + '」（lead-radar 写入，本页只读）· 数据 ' + esc(localTime(L._fetchedAt))
      + (L.url ? ' · <a href="' + esc(S.safeUrl(L.url)) + '" target="_blank" rel="noopener">在 AI 表格中查看 ↗</a>' : '') + '。销售关联状态以鲲鹏实时关联为准，申请前请在鲲鹏复核。';
    document.getElementById('cust-mask').classList.add('on');
    dr.classList.add('on');
    dr.setAttribute('aria-hidden', 'false');
    document.getElementById('cd-body').scrollTop = 0;
  }

  function renderAll() { renderFunnel(); renderFilters(); renderTable(); }

  S.boot(function () {
    if (!S.cap('leads')) return; /* 能力未开通：capGate 会跳回驾驶舱，此处兜底防渲染 */
    const TABS = S.panelTabs('#ldRoot', { persist: 'leads' });
    renderFresh();
    renderNote();
    renderBar();
    if (unconfigured()) return;
    renderKpis();
    renderTodo();
    renderLines();
    renderDist();
    renderAll();
    document.getElementById('ld-q').addEventListener('input', function (e) { state.q = e.target.value; renderTable(); });
    document.querySelector('.wrap').addEventListener('change', function (e) {
      const map = { 'ld-track': 'track', 'ld-line': 'line', 'ld-approach': 'approach', 'ld-sort': 'sort' };
      const k = map[e.target.id];
      if (!k) return;
      state[k] = e.target.value;
      if (k === 'line') { renderLines(); renderFilters(); }
      renderTable();
    });
    document.querySelector('.wrap').addEventListener('click', function (e) {
      if (e.target.closest('#ldAdvTg')) { state.adv = !state.adv; renderAdv(); return; }
      const ln = e.target.closest('[data-line]');
      if (ln) { state.line = ln.dataset.line; renderLines(); renderFilters(); renderTable(); return; }
      const more = e.target.closest('.ld-more');
      if (more) {
        state.bucket = more.dataset.bucket; renderAll();
        if (TABS && TABS.active !== 'detail') TABS.set('detail');
        document.getElementById('ld-q').scrollIntoView({ block: 'center', behavior: 'smooth' });
        return;
      }
      const t = e.target.closest('[data-bucket]');
      if (t) {
        state.bucket = state.bucket === t.dataset.bucket ? 'all' : t.dataset.bucket;
        renderAll();
        if (TABS && TABS.active !== 'detail') TABS.set('detail');
        document.getElementById('ld-q').scrollIntoView({ block: 'center', behavior: 'smooth' });
        return;
      }
      const f = e.target.closest('[data-f]');
      if (f) { state[f.dataset.f] = f.dataset.v; renderAll(); return; }
      if (e.target.closest('a')) return;
      const l = e.target.closest('[data-lead]');
      if (l) openLead(l.dataset.lead);
    });
  });
})();
