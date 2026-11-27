/* 日志审计：异常诊断 / 日志流 / 日志源与运行上下文
 * 数据来自 GET /logs/audit（桥在线，现场计算）或 data/logaudit.js 快照（离线）。
 * 所有日志正文先经 S.demoText（演示脱敏）再 esc 输出；本页不执行日志中的任何内容。 */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc;
  const HOURS_KEY = 'sa.logs.hours', AUTO_KEY = 'sa.logs.auto';
  const AUTO_MS = 30000;

  const UI = { sev: '', cat: '', q: '', lvl: '', src: '', lq: '', hours: 24, auto: true };
  let DOC = window.__SA_LOGAUDIT__ || null;
  let TABS = null;
  let LIVE = false;      /* 最近一次读取是否来自桥 */
  let CHECKED = false;   /* 是否已完成第一次读取（避免首帧误报离线） */
  let BUSY = false;
  let TIMER = null;
  let LAST_LOAD = 0;
  let TOAST_T = null;

  try {
    const h = +localStorage.getItem(HOURS_KEY);
    if ([6, 12, 24, 48].indexOf(h) >= 0) UI.hours = h;
  } catch (e) { /* 隐私模式忽略 */ }
  try {
    if (localStorage.getItem(AUTO_KEY) === '0') UI.auto = false;
  } catch (e) { /* 隐私模式忽略 */ }

  /* ---------------- 小工具 ---------------- */
  function t(x) { return S.demoText(String(x == null ? '' : x)); }
  function e(x) { return esc(t(x)); }
  function pad(n) { return String(n).padStart(2, '0'); }

  function fmtAt(iso, approx) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '—';
    const now = new Date();
    const clock = pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
    const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    const date = pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ';
    return (approx ? '约 ' : '') + (sameDay ? clock : date + clock);
  }
  function ago(iso) { return iso ? S.relAge(iso).text : '—'; }

  function fmtBytes(n) {
    n = +n || 0;
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1048576).toFixed(1) + ' MB';
  }
  function fmtDur(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    if (s < 60) return s + ' 秒';
    const m = Math.floor(s / 60);
    if (m < 60) return m + ' 分钟';
    const h = Math.floor(m / 60);
    if (h < 24) return h + ' 小时 ' + (m % 60) + ' 分';
    return Math.floor(h / 24) + ' 天 ' + (h % 24) + ' 小时';
  }

  const LV = {
    error: { t: '严重', cls: 'error' },
    warn: { t: '关注', cls: 'warn' },
    info: { t: '信息', cls: 'info' }
  };
  function lvTag(l) {
    const x = LV[l] || LV.info;
    return '<span class="lg-lvl ' + x.cls + '">' + x.t + '</span>';
  }
  function sevTag(s) {
    return '<span class="lg-sev ' + (s === 'error' ? 'error' : 'warn') + '">' + (s === 'error' ? '严重' : '关注') + '</span>';
  }
  const CONF = { high: '高', medium: '中', low: '低' };
  const CAT_LINK = {
    auth: { href: 'health.html', t: '去系统健康' }, config: { href: 'health.html', t: '去系统健康' },
    model: { href: 'health.html', t: '去系统健康' }, fetch: { href: 'health.html', t: '去系统健康' },
    network: { href: 'health.html', t: '去系统健康' }, port: { href: 'health.html', t: '去系统健康' },
    crash: { href: 'health.html', t: '去系统健康' }, permission: { href: 'health.html', t: '去系统健康' },
    parse: { href: 'datasource.html', t: '去数据源' }, refresh: { href: 'datasource.html', t: '去数据源' },
    circuit: { href: 'datasource.html', t: '去数据源' }, stale: { href: 'datasource.html', t: '去数据源' },
    action: { href: 'datasource.html', t: '去数据源' }
  };

  function toast(msg, bad) {
    const el = document.getElementById('lgToast');
    if (!el) return;
    el.textContent = msg;
    el.className = 'lg-toast' + (bad ? ' bad' : '');
    el.hidden = false;
    clearTimeout(TOAST_T);
    TOAST_T = setTimeout(function () { el.hidden = true; }, 2400);
  }
  function copy(text, okMsg) {
    S.copyText(text).then(function (ok) { toast(ok ? okMsg : '复制失败，请手动选择', !ok); });
  }

  /* ---------------- 汇总条 ---------------- */
  function stat(v, label, cls) {
    return '<div class="lg-stat"><b' + (cls ? ' class="' + cls + '"' : '') + '>' + esc(String(v)) + '</b><span>' + esc(label) + '</span></div>';
  }
  function renderKpis(d) {
    const el = document.getElementById('lgKpis');
    if (!el) return;
    if (!d) {
      el.innerHTML = '<div class="lg-empty">' + (CHECKED
        ? '<b>暂无日志审计数据</b><div>本地桥未运行，且尚未生成 data/logaudit.js 快照。启动本地桥或常驻服务恢复后，本页会自动读取。</div>'
        : '正在读取日志审计数据…') + '</div>';
      return;
    }
    const s = d.summary || {}, trend = d.trend || [];
    const levelText = s.level === 'error' ? '发现需处理的异常' : s.level === 'warn' ? '有异常信号待关注' : '未发现异常';
    const levelCls = s.level === 'error' ? 'v-error' : s.level === 'warn' ? 'v-warn' : 'v-ok';
    const liveTag = !CHECKED
      ? '<span class="tag tbd">读取中</span>'
      : LIVE ? '<span class="tag green">桥实时</span>' : '<span class="tag amber">上次快照</span>';
    const max = trend.reduce(function (m, x) { return Math.max(m, (+x.error || 0) + (+x.warn || 0)); }, 0);
    const bars = trend.map(function (x) {
      const er = +x.error || 0, wa = +x.warn || 0, total = er + wa;
      const h = total && max ? Math.max(6, Math.round(total / max * 44)) : 0;
      const eh = total ? Math.round(h * er / total) : 0;
      const wh = Math.max(0, h - eh);
      return '<span class="lg-b" title="' + esc(x.label + ' · 严重 ' + er + ' · 关注 ' + wa) + '">'
        + (er ? '<i class="e" style="height:' + eh + 'px"></i>' : '')
        + (wa ? '<i class="w" style="height:' + wh + 'px"></i>' : '')
        + (!total ? '<i class="n" style="height:1px"></i>' : '')
        + '</span>';
    }).join('');
    const first = trend[0], last = trend[trend.length - 1];
    el.innerHTML = '<div class="lg-top">'
      + '<div class="card lg-verdict ' + levelCls + '">'
      + '<div class="lg-vh"><i class="lg-dot"></i><b>' + esc(levelText) + '</b>' + liveTag + '</div>'
      + '<p class="lg-vp">' + e(s.note || '') + '</p>'
      + '<div class="lg-vmeta">生成 ' + esc(fmtAt(d.generatedAt)) + ' · 最近事件 ' + esc(s.lastEventAt ? ago(s.lastEventAt) : '—') + '</div>'
      + '<div class="lg-stats">'
      + stat(s.errors || 0, '严重', s.errors ? 'bad' : '')
      + stat(s.warns || 0, '关注', s.warns ? 'warn' : '')
      + stat(s.events || 0, '窗口事件', '')
      + stat((s.sourcesPresent || 0) + '/' + (s.sources || 0), '日志源', '')
      + stat(s.restarts || 0, '窗口重启', s.restarts >= 3 ? 'warn' : '')
      + '</div></div>'
      + '<div class="card lg-trend-card">'
      + '<div class="lg-trend-h"><b>事件趋势</b><div class="lg-legend">'
      + '<span><i style="background:#e11d48"></i>严重</span><span><i style="background:#f59e0b"></i>关注</span>'
      + '</div></div>'
      + '<div class="lg-bars">' + bars + '</div>'
      + '<div class="lg-axis"><span>' + esc(first ? first.label : '') + '</span><span>' + esc(last ? last.label : '') + '</span></div>'
      + '<div class="lg-trend-h"><span class="lg-trend-note">近 ' + (d.window ? d.window.hours : '') + ' 小时 · '
      + (s.errorEvents || 0) + ' 严重 / ' + (s.warnEvents || 0) + ' 关注事件</span></div>'
      + '</div></div>';
  }

  /* ---------------- 离线提示 ---------------- */
  function renderOffline(d) {
    const el = document.getElementById('lgOffline');
    if (!el) return;
    if (LIVE || !CHECKED) { el.hidden = true; el.innerHTML = ''; return; }
    el.hidden = false;
    el.className = 'lg-offline';
    el.innerHTML = '<span>' + (d
      ? '本地桥不可达，正在显示上次快照（生成于 ' + esc(fmtAt(d.generatedAt)) + '，' + esc(ago(d.generatedAt)) + '）。桥恢复后自动切回实时数据。'
      : '本地桥不可达，且尚无日志快照。启动本地桥或常驻服务恢复后，本页会自动读取。') + '</span>'
      + '<button type="button" class="btn xs" data-retry>重试</button>';
    const b = el.querySelector('[data-retry]');
    if (b) b.onclick = function () { load(true); };
  }

  /* ---------------- 异常诊断 ---------------- */
  function sourceName(id) {
    if (id === 'context') return '运行上下文';
    const list = (DOC && DOC.sources) || [];
    for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i].name;
    return id || '—';
  }
  function hayAnom(a) {
    return [a.title, a.catLabel, a.cause, a.advice, a.sample, (a.evidence || []).join(' '),
      a.kind === 'context' ? '运行上下文' : sourceName(a.source)].join(' ').toLowerCase();
  }
  function filterAnoms(d) {
    let list = (d && d.anomalies) || [];
    if (UI.sev) list = list.filter(function (a) { return a.sev === UI.sev; });
    if (UI.cat) list = list.filter(function (a) { return a.cat === UI.cat; });
    const q = UI.q.trim().toLowerCase();
    if (q) list = list.filter(function (a) { return hayAnom(a).indexOf(q) >= 0; });
    return list;
  }
  function anomCard(a, opened) {
    const src = a.kind === 'context' ? '运行上下文' : sourceName(a.source);
    const link = CAT_LINK[a.cat];
    const ev = (a.evidence || []).filter(Boolean);
    const sample = !ev.length && a.sample ? a.sample : '';
    return '<article class="lg-anom ' + (a.sev === 'error' ? 'error' : 'warn') + '">'
      + '<div class="lg-anom-h">' + sevTag(a.sev) + '<b>' + e(a.title) + '</b>'
      + '<span class="tag tbd">' + e(a.catLabel || a.cat) + '</span>'
      + '<span class="lg-anom-meta"><span>' + (a.count || 1) + ' 次</span>'
      + '<span>最近 ' + esc(fmtAt(a.lastAt)) + '</span><span>' + e(src) + '</span></span></div>'
      + '<div class="lg-body">'
      + '<div class="lg-cause"><span class="lg-k">可能原因 · 置信度' + esc(CONF[a.confidence] || '中') + '</span>'
      + '<p class="lg-p">' + e(a.cause) + '</p></div>'
      + '<div class="lg-advice"><span class="lg-k">处理建议</span>'
      + '<p class="lg-p">' + e(a.advice) + '</p></div>'
      + '</div>'
      + (sample ? '<div class="lg-sample">' + e(sample) + '</div>' : '')
      + (ev.length ? '<details class="lg-ev" data-ev="' + esc(a.id) + '"' + (opened ? ' open' : '') + '>'
        + '<summary>证据 ' + ev.length + ' 条</summary><pre>' + esc(ev.map(function (x) { return '· ' + t(x); }).join('\n')) + '</pre></details>' : '')
      + '<div class="lg-anom-f">'
      + (link ? '<a href="' + link.href + '">' + esc(link.t) + ' →</a>' : '')
      + '<button type="button" class="btn xs" data-copy-anom="' + esc(a.id) + '">复制诊断</button>'
      + (!link && a.kind === 'log' ? '<a href="datasource.html">去数据源 →</a>' : '')
      + '</div>'
      + '</article>';
  }
  function renderAnoms(d) {
    const listEl = document.getElementById('lgAnomList');
    const meta = document.getElementById('lgAnomMeta');
    if (!listEl) return;
    if (!d) { listEl.innerHTML = '<div class="lg-empty">' + (CHECKED ? '暂无日志审计数据。' : '正在读取…') + '</div>'; if (meta) meta.textContent = ''; return; }
    const all = d.anomalies || [];
    const list = filterAnoms(d);
    if (meta) meta.textContent = '显示 ' + list.length + ' / ' + all.length + ' 类';
    if (!list.length) {
      listEl.innerHTML = !all.length
        ? '<div class="lg-empty ok"><b>未发现异常</b><div>最近 ' + (d.window ? d.window.hours : '') + ' 小时日志与运行上下文未出现需要处理的信号。</div></div>'
        : '<div class="lg-empty">没有匹配当前筛选的异常。可清空搜索或切回「全部」。</div>';
      return;
    }
    const opened = {};
    listEl.querySelectorAll('details[data-ev][open]').forEach(function (x) { opened[x.getAttribute('data-ev')] = 1; });
    listEl.innerHTML = list.map(function (a) { return anomCard(a, !!opened[a.id]); }).join('');
  }

  /* ---------------- 日志流 ---------------- */
  function hayEvent(ev) {
    return [ev.text, ev.sourceName, ev.level, (ev.evidence || []).join(' ')].join(' ').toLowerCase();
  }
  function filterEvents(d) {
    const list = [];
    const arr = (d && d.events) || [];
    const q = UI.lq.trim().toLowerCase();
    for (let i = 0; i < arr.length; i++) {
      const ev = arr[i];
      if (UI.lvl && ev.level !== UI.lvl) continue;
      if (UI.src && ev.source !== UI.src) continue;
      if (q && hayEvent(ev).indexOf(q) < 0) continue;
      list.push({ ev: ev, i: i });
    }
    return list;
  }
  function renderStream(d) {
    const tb = document.getElementById('lgStreamBody');
    const meta = document.getElementById('lgStreamMeta');
    if (!tb) return;
    if (!d) {
      tb.innerHTML = '<tr><td colspan="5" class="lg-td-empty">' + (CHECKED ? '暂无日志事件。' : '正在读取…') + '</td></tr>';
      if (meta) meta.textContent = '';
      return;
    }
    const rows = filterEvents(d);
    if (meta) {
      const cap = (d.summary && d.summary.events) || 0;
      meta.textContent = '显示 ' + rows.length + ' / ' + (d.events || []).length + ' 条'
        + (cap > (d.events || []).length ? ' · 仅列出最近 ' + (d.events || []).length + ' 条' : '');
    }
    if (!rows.length) {
      tb.innerHTML = '<tr><td colspan="5" class="lg-td-empty">没有匹配当前筛选的日志。</td></tr>';
      return;
    }
    tb.innerHTML = rows.map(function (r) {
      const ev = r.ev;
      const stack = (ev.evidence || []).length
        ? '<details class="lg-ev"><summary>堆栈 ' + ev.evidence.length + ' 行</summary><pre>'
          + esc(ev.evidence.map(function (x) { return t(x); }).join('\n')) + '</pre></details>' : '';
      return '<tr class="lv-' + (ev.level || 'info') + '">'
        + '<td class="lg-t">' + esc(fmtAt(ev.at, ev.approx)) + '</td>'
        + '<td>' + lvTag(ev.level) + '</td>'
        + '<td class="lg-cellsrc">' + e(ev.sourceName) + '</td>'
        + '<td class="lg-tx">' + e(ev.text) + stack + '</td>'
        + '<td class="lg-op"><button type="button" class="btn xs" data-copy-ev="' + r.i + '" title="复制这条日志">复制</button></td>'
        + '</tr>';
    }).join('');
  }

  /* ---------------- 日志源 ---------------- */
  const SRC_ST = {
    ok: ['green', '正常'], warn: ['amber', '有异常'], error: ['red', '严重异常'],
    missing: ['tbd', '未生成'], idle: ['tbd', '窗口内无日志']
  };
  function renderSources(d) {
    const el = document.getElementById('lgSrcGrid');
    if (!el) return;
    if (!d) { el.innerHTML = '<div class="lg-empty">' + (CHECKED ? '暂无日志源信息。' : '正在读取…') + '</div>'; return; }
    const list = d.sources || [];
    if (!list.length) { el.innerHTML = '<div class="lg-empty">未发现日志源。</div>'; return; }
    el.innerHTML = list.map(function (s) {
      const st = SRC_ST[s.level] || ['tbd', s.level || '未知'];
      return '<div class="lg-src ' + esc(s.level || 'idle') + '">'
        + '<div class="lg-src-h"><b>' + e(s.name) + '</b><span class="tag ' + st[0] + '">' + st[1] + '</span>'
        + '<span class="tag tbd">' + (s.kind === 'jsonl' ? 'JSONL' : '文本') + '</span></div>'
        + '<code class="lg-path">' + e(s.path) + '</code>'
        + '<div class="lg-src-m"><span>' + fmtBytes(s.size) + '</span>'
        + '<span>解析 ' + (s.parsed || 0) + ' 行</span>'
        + '<span>窗口事件 ' + (s.events || 0) + '</span>'
        + '<span>异常 ' + (s.anomalies || 0) + ' 类</span>'
        + (s.mtime ? '<span>更新 ' + esc(ago(s.mtime)) + '</span>' : '') + '</div>'
        + '<div class="lg-src-note">' + e(s.note || s.desc || '') + '</div>'
        + '</div>';
    }).join('');
  }

  /* ---------------- 运行上下文 ---------------- */
  function kv(k, v, cls) {
    return '<div class="lg-kv"><span>' + esc(k) + '</span><b' + (cls ? ' class="' + cls + '"' : '') + '>'
      + esc(v == null || v === '' ? '—' : String(v)) + '</b></div>';
  }
  function ctxCard(title, rows, extra) {
    return '<div class="lg-ctx"><h4>' + esc(title) + '</h4>' + rows.join('') + (extra || '') + '</div>';
  }
  function renderContext(d) {
    const el = document.getElementById('lgCtx');
    if (!el) return;
    if (!d) { el.innerHTML = '<div class="lg-empty">' + (CHECKED ? '暂无运行上下文。' : '正在读取…') + '</div>'; return; }
    const c = d.context || {};
    const b = c.bridge || {};
    const pid = c.pidFile || {};
    const rst = c.restarts || {};
    const stale = c.stale;
    const lock = c.lock || {};
    const mon = c.monitor || {};
    const cards = [];

    cards.push(ctxCard('桥进程', [
      kv('PID', b.pid), kv('端口', b.port), kv('版本', b.version),
      kv('启动于', b.startedAt ? fmtAt(b.startedAt) : '—'),
      kv('运行时长', b.uptimeSec != null ? fmtDur(b.uptimeSec) : '—')
    ]));
    cards.push(ctxCard('PID 文件', [
      kv('路径', pid.path),
      kv('PID', pid.pid),
      kv('进程存活', pid.exists === false ? '未生成' : pid.alive ? '是' : '否', pid.exists === false ? '' : pid.alive ? 'good' : 'bad'),
      kv('与当前桥一致', pid.exists === false ? '—' : pid.consistent ? '是' : '否', pid.exists === false ? '' : pid.consistent ? 'good' : 'bad')
    ]));
    cards.push(ctxCard('近 1 小时重启', [
      kv('窗口内重启', rst.inWindow != null ? rst.inWindow + ' 次' : '—'),
      kv('近 1 小时', rst.lastHour != null ? rst.lastHour + ' 次' : '—',
        rst.lastHour >= 6 ? 'bad' : rst.lastHour >= 3 ? 'warn' : 'good'),
      kv('最近一次', rst.lastAt ? fmtAt(rst.lastAt) : '—')
    ]));

    if (!stale) {
      cards.push(ctxCard('自动更新熔断', [kv('状态', '无熔断记录', 'good')],
        '<div class="lg-ctx-note">data/.stale-circuit.json 不存在或尚未生成。</div>'));
    } else {
      const groups = stale.groups || [];
      const active = groups.filter(function (g) { return g.active; }).length;
      const chips = groups.length
        ? '<div class="lg-chips">' + groups.map(function (g) {
          return '<span class="tag ' + (g.active ? 'amber' : 'tbd') + '">' + e(g.id) + ' · 失败 ' + (g.fails || 0) + '</span>';
        }).join('') + '</div>' : '';
      cards.push(ctxCard('自动更新熔断', [
        kv('全局熔断', stale.halted ? '是' : '否', stale.halted ? 'bad' : 'good'),
        kv('全局连续失败', stale.globalFails != null ? stale.globalFails + ' 次' : '—', stale.globalFails ? 'warn' : 'good'),
        kv('组熔断', groups.length ? active + ' / ' + groups.length + ' 组生效' : '无', active ? 'warn' : 'good'),
        kv('更新于', stale.updatedAt ? fmtAt(stale.updatedAt) : '—')
      ], chips));
    }

    cards.push(ctxCard('刷新锁', lock.present ? [
      kv('路径', lock.path),
      kv('PID', lock.pid),
      kv('进程存活', lock.alive ? '是' : '否', lock.alive ? 'good' : 'bad'),
      kv('已持有', lock.ageSec != null ? fmtDur(lock.ageSec) : '—', lock.ageSec > 7200 ? 'bad' : 'good')
    ] : [
      kv('状态', '当前未持有', 'good'),
      kv('路径', lock.path)
    ]));

    cards.push(ctxCard('审计监控', [
      kv('上次扫描', mon.lastRunAt ? fmtAt(mon.lastRunAt) : '—'),
      kv('扫描周期', mon.intervalMs ? fmtDur(mon.intervalMs / 1000) : '—'),
      kv('上次错误', mon.lastError || '无', mon.lastError ? 'bad' : 'good'),
      kv('快照', 'data/logaudit.js')
    ]));

    el.innerHTML = cards.join('');
  }

  /* ---------------- 数据组最近刷新 ---------------- */
  const RUN_ST = {
    ok: ['green', '正常'], warn: ['amber', '降级'], error: ['red', '失败'], unknown: ['tbd', '未知']
  };
  function renderRun(d) {
    const tb = document.getElementById('lgRun');
    const meta = document.getElementById('lgRunMeta');
    if (!tb) return;
    if (!d) { tb.innerHTML = '<tr><td colspan="4" class="lg-td-empty">' + (CHECKED ? '暂无数据组记录。' : '正在读取…') + '</td></tr>'; if (meta) meta.textContent = ''; return; }
    const rows = ((d.context || {}).lastRun) || [];
    if (meta) {
      const bad = rows.filter(function (x) { return x.level === 'error' || x.level === 'warn'; }).length;
      meta.textContent = rows.length ? rows.length + ' 个数据组' + (bad ? ' · ' + bad + ' 个需关注' : '') : '';
    }
    if (!rows.length) {
      tb.innerHTML = '<tr><td colspan="4" class="lg-td-empty">本轮没有数据组刷新记录（data/_caps.js 的 lastRun 为空）。</td></tr>';
      return;
    }
    tb.innerHTML = rows.map(function (r) {
      const st = RUN_ST[r.level] || RUN_ST.unknown;
      return '<tr>'
        + '<td style="font-weight:650">' + e(r.group) + '</td>'
        + '<td><span class="tag ' + st[0] + '">' + st[1] + '</span></td>'
        + '<td class="dim">' + esc(fmtAt(r.at)) + '<span class="tsub">' + esc(ago(r.at)) + '</span></td>'
        + '<td class="wc">' + e(r.note || '—') + '</td>'
        + '</tr>';
    }).join('');
  }

  /* ---------------- 筛选器选项 ---------------- */
  function syncSelect(el, opts, value) {
    if (!el) return;
    const sig = opts.map(function (o) { return o.v + '\u0001' + o.t; }).join('\u0002');
    if (el.dataset.sig !== sig) {
      el.innerHTML = opts.map(function (o) {
        return '<option value="' + esc(o.v) + '">' + esc(o.t) + '</option>';
      }).join('');
      el.dataset.sig = sig;
    }
    const hit = opts.filter(function (o) { return o.v === value; })[0];
    el.value = hit ? value : '';
  }
  function renderFilters(d) {
    const cats = [], seen = {};
    ((d && d.anomalies) || []).forEach(function (a) {
      const k = a.cat || 'other';
      if (!seen[k]) { seen[k] = { v: k, t: a.catLabel || k, n: 0 }; cats.push(seen[k]); }
      seen[k].n++;
    });
    cats.sort(function (a, b) { return b.n - a.n; });
    syncSelect(document.getElementById('lgCat'),
      [{ v: '', t: '全部分类' }].concat(cats.map(function (x) { return { v: x.v, t: x.t + '（' + x.n + '）' }; })), UI.cat);

    const srcs = ((d && d.sources) || []).filter(function (s) { return s.exists; });
    syncSelect(document.getElementById('lgSrc'),
      [{ v: '', t: '全部来源' }].concat(srcs.map(function (s) { return { v: s.id, t: s.name }; })), UI.src);
  }
  function renderCounts(d) {
    const s = (d && d.summary) || {};
    const all = (d && d.anomalies) || [];
    const set = function (id, v) { const el = document.getElementById(id); if (el) el.textContent = v; };
    set('lgSevAll', all.length);
    set('lgSevErr', all.filter(function (a) { return a.sev === 'error'; }).length);
    set('lgSevWarn', all.filter(function (a) { return a.sev === 'warn'; }).length);
    if (TABS) {
      TABS.setCount('diag', all.length || null);
      TABS.setCount('stream', s.events || null);
      TABS.setCount('sources', s.sources || null);
    }
  }

  /* ---------------- 顶栏与刷新状态 ---------------- */
  function renderPill(d) {
    const el = document.getElementById('topLogs');
    if (!el) return;
    let cls = 'pill lg-pill', text = '日志 · 读取中';
    if (d) {
      const s = d.summary || {};
      text = '日志 · ' + (s.errors || 0) + ' 严重 / ' + (s.warns || 0) + ' 关注';
      cls += s.level === 'error' ? ' bad' : s.level === 'warn' ? ' warn' : '';
    }
    el.className = cls;
    el.innerHTML = '<i></i>' + esc(text);
    el.title = d ? '最近 ' + ((d.window && d.window.hours) || '') + ' 小时 · 点击重新读取' : '点击重新读取';
  }
  function syncRefresh() {
    const btn = document.getElementById('lgRefresh');
    if (btn) {
      btn.disabled = BUSY;
      btn.textContent = BUSY ? '读取中…' : '刷新';
    }
    const up = document.getElementById('lgUpdated');
    if (up) {
      if (BUSY) up.textContent = '读取中…';
      else if (LIVE && DOC) up.textContent = '更新于 ' + ago(DOC.generatedAt);
      else if (DOC) up.textContent = '快照 ' + ago(DOC.generatedAt);
      else up.textContent = '';
    }
  }
  function syncAuto() {
    const b = document.getElementById('lgAuto');
    if (!b) return;
    b.classList.toggle('on', UI.auto);
    b.textContent = UI.auto ? '自动 · 30s' : '自动已关';
    b.setAttribute('aria-pressed', UI.auto ? 'true' : 'false');
  }

  /* ---------------- 读取 ---------------- */
  function load(manual) {
    if (BUSY) return;
    BUSY = true;
    syncRefresh();
    S.bridge.get('/logs/audit?hours=' + UI.hours + '&events=400', 20000).then(function (r) {
      BUSY = false;
      CHECKED = true;
      LAST_LOAD = Date.now();
      if (r && r.ok && r.summary) {
        DOC = r;
        LIVE = true;
        renderAll();
        if (manual) toast('已刷新');
      } else {
        LIVE = false;
        renderAll();
        if (manual) toast((r && r.note) || '读取失败，已保留上次结果', true);
      }
    });
  }
  function schedule() {
    if (TIMER) { clearInterval(TIMER); TIMER = null; }
    if (!UI.auto) return;
    TIMER = setInterval(function () {
      if (document.hidden || BUSY) return;
      load(false);
    }, AUTO_MS);
  }

  function renderAll() {
    renderKpis(DOC);
    renderOffline(DOC);
    renderCounts(DOC);
    renderFilters(DOC);
    renderAnoms(DOC);
    renderStream(DOC);
    renderSources(DOC);
    renderContext(DOC);
    renderRun(DOC);
    renderPill(DOC);
    syncRefresh();
  }

  /* ---------------- 交互 ---------------- */
  function copyAnom(id) {
    const a = ((DOC && DOC.anomalies) || []).filter(function (x) { return x.id === id; })[0];
    if (!a) return;
    const src = a.kind === 'context' ? '运行上下文' : sourceName(a.source);
    const lines = [
      '【' + (a.sev === 'error' ? '严重' : '关注') + '】' + t(a.title) + '（' + t(a.catLabel || a.cat) + '）',
      '原因：' + t(a.cause),
      '建议：' + t(a.advice),
      '出现 ' + (a.count || 1) + ' 次 · 最近 ' + fmtAt(a.lastAt) + ' · 来源 ' + t(src)
    ];
    if ((a.evidence || []).length) lines.push('证据：\n' + a.evidence.map(function (x) { return '- ' + t(x); }).join('\n'));
    copy(lines.join('\n'), '已复制诊断');
  }
  function copyEvent(i) {
    const ev = ((DOC && DOC.events) || [])[i];
    if (!ev) return;
    let text = '[' + fmtAt(ev.at, ev.approx) + '] ' + String(ev.level || 'info').toUpperCase()
      + ' [' + t(ev.sourceName) + '] ' + t(ev.text);
    if ((ev.evidence || []).length) text += '\n' + ev.evidence.map(function (x) { return '  ' + t(x); }).join('\n');
    copy(text, '已复制该条日志');
  }
  function copyAll() {
    if (!DOC) { toast('暂无可复制的日志', true); return; }
    const rows = filterEvents(DOC);
    if (!rows.length) { toast('当前筛选下没有日志', true); return; }
    copy(rows.map(function (r) {
      return '[' + fmtAt(r.ev.at, r.ev.approx) + '] ' + String(r.ev.level || 'info').toUpperCase()
        + ' [' + t(r.ev.sourceName) + '] ' + t(r.ev.text);
    }).join('\n'), '已复制 ' + rows.length + ' 条日志');
  }

  function wire() {
    const root = document.getElementById('lgRoot');
    if (root) {
      root.addEventListener('click', function (ev) {
        const sevBtn = ev.target.closest('#lgSev button');
        if (sevBtn) {
          UI.sev = sevBtn.getAttribute('data-sev') || '';
          root.querySelectorAll('#lgSev button').forEach(function (b) { b.classList.toggle('on', b === sevBtn); });
          renderAnoms(DOC);
          return;
        }
        const lvlBtn = ev.target.closest('#lgLvl button');
        if (lvlBtn) {
          UI.lvl = lvlBtn.getAttribute('data-lvl') || '';
          root.querySelectorAll('#lgLvl button').forEach(function (b) { b.classList.toggle('on', b === lvlBtn); });
          renderStream(DOC);
          return;
        }
        const ca = ev.target.closest('[data-copy-anom]');
        if (ca) { copyAnom(ca.getAttribute('data-copy-anom')); return; }
        const ce = ev.target.closest('[data-copy-ev]');
        if (ce) { copyEvent(+ce.getAttribute('data-copy-ev')); return; }
      });
      root.addEventListener('input', function (ev) {
        if (ev.target.id === 'lgQ') { UI.q = ev.target.value; renderAnoms(DOC); }
        if (ev.target.id === 'lgStreamQ') { UI.lq = ev.target.value; renderStream(DOC); }
      });
      root.addEventListener('change', function (ev) {
        if (ev.target.id === 'lgCat') { UI.cat = ev.target.value; renderAnoms(DOC); }
        if (ev.target.id === 'lgSrc') { UI.src = ev.target.value; renderStream(DOC); }
      });
    }
    const hours = document.getElementById('lgHours');
    if (hours) hours.addEventListener('change', function () {
      UI.hours = +hours.value || 24;
      try { localStorage.setItem(HOURS_KEY, String(UI.hours)); } catch (e) { /* 忽略 */ }
      load(true);
    });
    const auto = document.getElementById('lgAuto');
    if (auto) auto.addEventListener('click', function () {
      UI.auto = !UI.auto;
      try { localStorage.setItem(AUTO_KEY, UI.auto ? '1' : '0'); } catch (e) { /* 忽略 */ }
      syncAuto();
      schedule();
      toast(UI.auto ? '自动刷新已开启（30s）' : '自动刷新已关闭');
    });
    const refresh = document.getElementById('lgRefresh');
    if (refresh) refresh.addEventListener('click', function () { load(true); });
    const copyAllBtn = document.getElementById('lgCopyAll');
    if (copyAllBtn) copyAllBtn.addEventListener('click', copyAll);
    const top = document.getElementById('topLogs');
    if (top) top.addEventListener('click', function () { load(true); });
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && UI.auto && !BUSY && Date.now() - LAST_LOAD > AUTO_MS) load(false);
    });
  }

  S.boot(function () {
    TABS = S.panelTabs('#lgRoot', { persist: 'logs' });
    const hours = document.getElementById('lgHours');
    if (hours) hours.value = String(UI.hours);
    syncAuto();
    wire();
    renderAll();
    schedule();
    load(false);
  });
})();
