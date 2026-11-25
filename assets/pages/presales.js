/* 方案工坊：AI 听记 → 需求卡（本机提炼 + 人工确认）→ Multica 小队 / Archify 架构图。
   数据面：桥 GET /presales/state、/presales/minute；离线回落 data/minutes.js。
   示例：?demo=1 开启演示脱敏（仍用真实听记与真实链路）；?demo=1&play=1 自动播放真实流程
   （提炼 → 人工确认 → Archify；不自动派发，云端建单仍由现场勾选确认）。 */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc;
  const MIN = window.__MINUTES__ || null;
  const CLSNAP = window.__PRESALES_CLASSIFY__ || null;
  const RUNSNAP = window.__PRESALES_RUNS__ || null;
  const Q = (function () { try { return new URLSearchParams(location.search); } catch (e) { return null; } })();
  const DEMO = !!(Q && Q.get('demo') === '1');
  const STEPS = [
    { n: 1, t: '听记明细' },
    { n: 2, t: '需求卡' },
    { n: 3, t: '执行方式' },
    { n: 4, t: '运行与架构' }
  ];
  const STAGE = {
    draft: '草稿', card_confirmed: '需求卡已确认', dispatched: '已派发小队',
    dispatch_failed: '派发失败', archify_ready: '架构图已生成'
  };
  const PRI = { high: '高', medium: '中', low: '低' };
  const OWNER = ['售前', '客户', '产品', '交付', '其他'];
  const st = {
    mode: DEMO ? 'demo' : 'live',
    ready: false, offline: false, minutes: [], runs: [], caps: null,
    fetchedAt: '', q: '', filter: 'all', selId: '', minute: null, loadingDetail: false,
    cls: null, clsTimer: null,
    step: 1, card: null, cardNote: '', run: null, busy: '', note: null,
    ack: false, gate: false, auto: false
  };

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function clone(x) { return x ? JSON.parse(JSON.stringify(x)) : x; }
  function pad(n) { return String(n).padStart(2, '0'); }
  function atText(s) {
    const d = new Date(s || '');
    if (!s || isNaN(d.getTime())) return '—';
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function shortAt(s) {
    const d = new Date(s || '');
    if (!s || isNaN(d.getTime())) return '—';
    return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function sizeText(n) {
    const v = Number(n) || 0;
    return v > 1048576 ? (v / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(v / 1024)) + ' KB';
  }
  function getPath(o, p) { return String(p).split('.').reduce(function (a, k) { return a == null ? undefined : a[k]; }, o); }
  function setPath(o, p, v) {
    const ps = String(p).split('.'); let cur = o;
    for (let i = 0; i < ps.length - 1; i++) {
      if (!cur[ps[i]] || typeof cur[ps[i]] !== 'object') cur[ps[i]] = {};
      cur = cur[ps[i]];
    }
    cur[ps[ps.length - 1]] = v;
  }
  function lines(v) { return String(v || '').split('\n').map(function (x) { return x.trim(); }).filter(Boolean); }

  /* ---------------- 安全 Markdown（先转义再上最小语法） ---------------- */
  function inline(s) {
    return s.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<i>$2</i>')
      .replace(/`([^`]+)`/g, '<code>$1</code>');
  }
  function md(text) {
    const src = String(text || '').replace(/\r/g, '').split('\n');
    const out = []; let list = null;
    function flush() { if (list) { out.push('</' + list + '>'); list = null; } }
    src.forEach(function (raw) {
      const l = raw.trim(); let m;
      if (!l) { flush(); return; }
      if (/^-{3,}$/.test(l) || /^\*{3,}$/.test(l)) { flush(); out.push('<hr/>'); return; }
      if ((m = l.match(/^#{1,6}\s+(.*)$/))) { flush(); out.push('<h4>' + inline(esc(m[1])) + '</h4>'); return; }
      if ((m = l.match(/^>\s?(.*)$/))) { flush(); out.push('<blockquote>' + inline(esc(m[1])) + '</blockquote>'); return; }
      if ((m = l.match(/^[-*+]\s+(.*)$/))) {
        if (list !== 'ul') { flush(); out.push('<ul>'); list = 'ul'; }
        out.push('<li>' + inline(esc(m[1])) + '</li>'); return;
      }
      if ((m = l.match(/^(\d+)[.)]\s+(.*)$/))) {
        if (list !== 'ol') { flush(); out.push('<ol start="' + Number(m[1]) + '">'); list = 'ol'; }
        out.push('<li>' + inline(esc(m[2])) + '</li>'); return;
      }
      flush(); out.push('<p>' + inline(esc(l)) + '</p>');
    });
    flush();
    return out.join('');
  }

  /* ---------------- 数据 ---------------- */
  function normalizeCard(c) {
    const x = clone(c) || {};
    ['goals', 'painPoints', 'currentState', 'risks', 'openQuestions'].forEach(function (k) { if (!Array.isArray(x[k])) x[k] = []; });
    ['requirements', 'stakeholders', 'nextActions'].forEach(function (k) { if (!Array.isArray(x[k])) x[k] = []; });
    if (!x.proposal || typeof x.proposal !== 'object') x.proposal = {};
    ['modules', 'differentiators'].forEach(function (k) { if (!Array.isArray(x.proposal[k])) x.proposal[k] = []; });
    return x;
  }
  function rawMinute(id) {
    const items = (MIN && Array.isArray(MIN.items)) ? MIN.items : [];
    const m = items.find(function (x) { return x && String(x.id) === id; });
    if (!m) return null;
    return {
      id: String(m.id), title: String(m.title || ''), startTime: String(m.startTime || ''),
      creator: String(m.creator || ''), participants: (m.participants || []).slice(0, 12),
      summary: String(m.summary || ''),
      todos: (m.todos || []).slice(0, 20).map(function (t) { return { text: String((t && t.text) || ''), atMs: (t && t.atMs) || null }; }).filter(function (t) { return t.text; }),
      url: /^https:\/\//.test(String(m.url || '')) ? String(m.url) : '',
      cls: ((CLSNAP && CLSNAP.items) || {})[String(m.id)] || null
    };
  }
  function offlineMinutes() {
    const items = (MIN && Array.isArray(MIN.items)) ? MIN.items : [];
    const cls = (CLSNAP && CLSNAP.items) || {};
    return items.map(function (m) {
      return {
        id: String(m.id), title: String(m.title || ''), startTime: String(m.startTime || ''),
        creator: String(m.creator || ''), participants: (m.participants || []).slice(0, 12),
        hasSummary: !!m.summary, todoCount: (m.todos || []).length,
        url: /^https:\/\//.test(String(m.url || '')) ? String(m.url) : '',
        cls: cls[String(m.id)] || null
      };
    }).sort(function (a, b) { return String(b.startTime).localeCompare(String(a.startTime)); });
  }
  function latestRunFor(id) {
    return st.runs.find(function (r) { return r && r.minute && r.minute.id === id; }) || null;
  }
  function upsertRun(run) {
    if (!run) return;
    const i = st.runs.findIndex(function (r) { return r && r.id === run.id; });
    if (i >= 0) st.runs[i] = run; else st.runs.unshift(run);
    st.runs = st.runs.slice(0, 40);
  }
  function minuteTitle() {
    if (st.minute && st.minute.title) return st.minute.title;
    if (st.run && st.run.minute && st.run.minute.title) return st.run.minute.title;
    const m = st.minutes.find(function (x) { return x.id === st.selId; });
    return m ? m.title : '—';
  }

  /* 本机草稿：只留本人这台机器，确认后清除 */
  function draftKey(id) { return 'sa.presales.draft.' + id; }
  function loadDraft(id) {
    try { const raw = localStorage.getItem(draftKey(id)); return raw ? normalizeCard(JSON.parse(raw)) : null; } catch (e) { return null; }
  }
  function saveDraft(id, card) {
    if (!id || !card) return;
    try { localStorage.setItem(draftKey(id), JSON.stringify(card)); } catch (e) { /* 隐私模式忽略 */ }
  }
  function clearDraft(id) { try { localStorage.removeItem(draftKey(id)); } catch (e) { /* 忽略 */ } }
  let draftTmr = null;
  function queueDraft() {
    clearTimeout(draftTmr);
    draftTmr = setTimeout(function () { if (st.card && st.selId) saveDraft(st.selId, st.card); }, 350);
  }

  /* ---------------- 全局提示 / 新鲜度 ---------------- */
  function setNote(text, kind) { st.note = text ? { text: String(text), kind: kind || 'info' } : null; renderNote(); }
  function renderNote() {
    const el = document.getElementById('psNote');
    const parts = [];
    if (st.offline) parts.push('<div class="note"><b>本地服务未运行：</b>可浏览听记明细与历史运行；提炼、确认、派发与架构生成需要本地桥（<code>npm run bridge</code>）。</div>');
    if (st.note) parts.push('<div class="note"' + (st.note.kind === 'err' ? ' style="border-color:#f8c9d3;color:#9f1239"' : '') + '><b>' + (st.note.kind === 'err' ? '未完成：' : '提示：') + '</b>' + esc(st.note.text) + '</div>');
    el.innerHTML = parts.join('');
  }
  function renderFresh() {
    S.setFresh([{
      label: 'AI 听记 ' + st.minutes.length + ' 条',
      fetchedAt: st.fetchedAt || (MIN && MIN.fetchedAt),
      warnMs: 26 * 3600000,
      note: st.offline ? '离线快照' : (st.mode === 'demo' ? '演示脱敏' : ''),
      hint: 'npm run refresh --only ops · 窗口 ' + ((MIN && MIN.source && MIN.source.windowDays) || 60) + ' 天 · 仅摘要/待办/参会人'
    }]);
  }

  /* ---------------- 左栏 ---------------- */
  function filtered() {
    const q = st.q.trim().toLowerCase();
    return st.minutes.filter(function (m) {
      if (st.filter === 'summary' && !m.hasSummary) return false;
      if (st.filter === 'todo' && !(m.todoCount > 0)) return false;
      if (st.filter === 'visit' && !(m.cls && m.cls.kind === '客户拜访')) return false;
      if (st.filter === 'internal' && !(m.cls && m.cls.kind === '内部沟通')) return false;
      if (!q) return true;
      return (m.title + ' ' + (m.creator || '') + ' ' + (m.participants || []).join(' ')
        + ' ' + (m.cls ? m.cls.kind + ' ' + (m.cls.customer || '') : '')).toLowerCase().indexOf(q) >= 0;
    });
  }
  function classifyText() {
    const c = st.cls || {};
    if (st.offline) return c.updatedAt ? '离线快照 · 拜访 ' + (c.visit || 0) + ' / 内部 ' + (c.internal || 0) : '离线快照无分类';
    if (c.status === 'running') return '识别中 ' + (c.done || 0) + '/' + (c.total || 0) + (c.note ? ' · ' + c.note : '');
    if (!c.total) return '暂无听记';
    if (c.pending) return (c.updatedAt ? '新听记待识别 ' : '尚未识别') + c.pending + ' 条';
    return '已识别 ' + c.done + ' 条 · 拜访 ' + (c.visit || 0) + ' / 内部 ' + (c.internal || 0);
  }
  function renderRail() {
    const all = st.minutes;
    const summary = all.filter(function (m) { return m.hasSummary; }).length;
    const todos = all.filter(function (m) { return m.todoCount > 0; }).length;
    const visit = all.filter(function (m) { return m.cls && m.cls.kind === '客户拜访'; }).length;
    const internal = all.filter(function (m) { return m.cls && m.cls.kind === '内部沟通'; }).length;
    document.getElementById('psRailCount').textContent = all.length ? all.length + ' 条 · 近 60 天' : '—';
    document.getElementById('psChips').innerHTML = [
      ['all', '全部', all.length], ['visit', '客户拜访', visit], ['internal', '内部沟通', internal],
      ['summary', '有摘要', summary], ['todo', '有待办', todos]
    ].map(function (c) {
      return '<button type="button" class="ps-chip' + (st.filter === c[0] ? ' on' : '') + '" data-filter="' + c[0] + '">' + esc(c[1]) + ' ' + c[2] + '</button>';
    }).join('');
    const running = !!(st.cls && st.cls.status === 'running');
    document.getElementById('psCls').innerHTML = '<span class="self" title="' + esc((st.cls && st.cls.note) || '') + '">' + esc(classifyText()) + '</span>'
      + (st.offline ? '' : '<button type="button" class="btn xs" data-act="classify"' + (running || !all.length ? ' disabled' : '') + '>'
        + (running ? '识别中…' : (st.cls && st.cls.updatedAt ? '重新识别' : 'AI 识别')) + '</button>');
    const list = filtered();
    const box = document.getElementById('psMinutes');
    if (!st.ready) { box.innerHTML = '<div class="ps-empty">正在读取听记…</div>'; return; }
    if (!list.length) { box.innerHTML = '<div class="ps-empty">没有匹配的听记</div>'; return; }
    box.innerHTML = list.map(function (m) {
      const tags = [];
      if (m.cls) {
        tags.push('<span class="tag ' + (m.cls.kind === '客户拜访' ? 'blue' : 'tbd') + '">' + (m.cls.kind === '客户拜访' ? '拜访' : '内部') + '</span>');
        if (m.cls.customer) tags.push('<span class="tag green">' + esc(m.cls.customer) + '</span>');
      }
      if (m.hasSummary) tags.push('<span class="tag">摘要</span>');
      if (m.todoCount) tags.push('<span class="tag amber">待办 ' + m.todoCount + '</span>');
      const run = latestRunFor(m.id);
      if (run) tags.push('<span class="tag b">已建运行</span>');
      return '<button type="button" class="ps-item' + (m.id === st.selId ? ' on' : '') + '" data-minute="' + esc(m.id) + '">'
        + '<span class="t">' + esc(m.title || '未命名听记') + '</span>'
        + '<span class="m"><span>' + esc(shortAt(m.startTime)) + '</span>' + tags.join('') + '</span></button>';
    }).join('');
  }

  /* ---------------- 步骤条 / 运行记录 ---------------- */
  function renderSteps() {
    document.getElementById('psSteps').innerHTML = STEPS.map(function (s) {
      const cls = st.step === s.n ? ' on' : (st.step > s.n ? ' done' : '');
      const dis = (s.n === 2 && !st.card) || (s.n === 3 && !st.run) || (s.n === 4 && !st.run);
      return '<button type="button" class="ps-step' + cls + '" data-act="goto" data-step="' + s.n + '"' + (dis ? ' title="先完成上一步"' : '') + '>'
        + '<span class="n">' + (st.step > s.n ? '✓' : s.n) + '</span>' + esc(s.t) + '<i></i></button>';
    }).join('');
  }
  function runLabel(r) {
    const stage = STAGE[r.stage] || STAGE[r.status] || r.status || '—';
    return '<button type="button" class="ps-run' + (st.run && st.run.id === r.id ? ' on' : '') + '" data-run="' + esc(r.id) + '">'
      + esc((r.minute && r.minute.title) || r.id) + '<span class="tag tbd">' + esc(stage) + '</span></button>';
  }
  function renderRuns() {
    const box = document.getElementById('psRuns');
    if (!st.runs.length) { box.innerHTML = ''; return; }
    box.innerHTML = '<div class="ps-topline" style="margin-bottom:2px"><span class="self">运行记录</span><div class="ps-runs">'
      + st.runs.slice(0, 8).map(runLabel).join('') + '</div></div>';
  }

  /* ---------------- 面板 ---------------- */
  function renderPanel() {
    const box = document.getElementById('psPanel');
    if (st.step === 1) box.innerHTML = stepMinutes();
    else if (st.step === 2) box.innerHTML = stepCard();
    else if (st.step === 3) box.innerHTML = stepExec();
    else box.innerHTML = stepRun();
  }
  function busyBtn(act, label, cls, busy) {
    const on = st.busy === busy;
    return '<button type="button" class="btn ' + cls + '" data-act="' + act + '"' + (on || (st.busy && !on) ? ' disabled' : '') + '>'
      + (on ? '<span class="ps-wait"><span class="ps-spin"></span>处理中…</span>' : esc(label)) + '</button>';
  }

  function stepMinutes() {
    if (!st.minute && st.loadingDetail) {
      return '<div class="card pad"><div class="ps-arch-empty"><span class="ps-spin"></span><span>正在读取听记明细…</span></div></div>';
    }
    if (!st.minute) {
      return '<div class="card pad"><div class="ps-arch-empty"><b>选择左侧一条听记</b><span>查看摘要、待办与参会人，再提炼需求卡。</span></div></div>';
    }
    const m = st.minute;
    const ppl = m.participants || [];
    /* 钉钉听记列表接口多数不带参会人；无数据就整块不渲染，不占位也不写「未记录」。 */
    const peopleRow = ppl.length
      ? '<div><div class="ps-kv"><div><span class="k">参会人</span><span class="v ps-people">'
        + ppl.map(function (p) { return '<span class="tag">' + esc(p) + '</span>'; }).join('') + '</span></div></div></div>'
      : '';
    const todos = (m.todos || []).length
      ? m.todos.map(function (t, i) { return '<div class="row"><i>' + (i + 1) + '</i><span>' + esc(t.text) + '</span></div>'; }).join('')
      : '<div class="self" style="font-size:var(--fs-sub);color:var(--ink-4)">该听记没有待办</div>';
    const sum = m.summary ? md(m.summary) : '<p class="self" style="color:var(--ink-4)">该听记没有 AI 摘要，可直接提炼兜底草稿。</p>';
    const long = String(m.summary || '').length > 900;
    return '<div class="card pad">'
      + '<div class="ps-head"><div class="who"><h3>' + esc(m.title || '未命名听记') + '</h3>'
      + '<div class="ps-meta"><span>' + esc(atText(m.startTime)) + '</span>'
      + (m.creator ? '<span>发起人 ' + esc(m.creator) + '</span>' : '')
      + (ppl.length ? '<span>' + ppl.length + ' 位参会人</span>' : '')
      + '<span>钉钉 AI 听记</span>'
      + (m.cls ? '<span class="tag ' + (m.cls.kind === '客户拜访' ? 'blue' : 'tbd') + '">' + esc(m.cls.kind) + '</span>' : '')
      + (m.cls && m.cls.customer ? '<span class="tag green">' + esc(m.cls.customer) + '</span>' : '')
      + '</div></div>'
      + '<div class="ps-acts">'
      + (m.url ? '<a class="btn sm" href="' + esc(S.safeUrl(m.url)) + '" target="_blank" rel="noopener">打开听记 ↗</a>' : '')
      + busyBtn('extract', '提炼需求卡 →', 'primary sm', 'extract')
      + '</div></div>'
      + '<div class="ps-block" style="margin-top:16px">'
      + peopleRow
      + '<div class="ps-sum' + (long ? ' clip' : '') + '" id="psSum">' + sum + '</div>'
      + (long ? '<div><button type="button" class="btn sm" data-act="toggle-sum">展开全文</button></div>' : '')
      + '<div class="sec-h"><h3>听记待办</h3><span class="hint">' + (m.todos || []).length + ' 条 · 已进入需求卡「下一步」草稿</span></div>'
      + '<div class="ps-todo">' + todos + '</div>'
      + assocBlock(m)
      + '</div></div>';
  }

  /* 客户档案关联：分类给出客户后，台账 / 案例 / 运行记录 / 同客户听记一起回查 */
  function assocBlock(m) {
    const a = m.assoc;
    if (!a) return '';
    const groups = [];
    if (a.ledger.length) {
      groups.push('<div class="ps-assoc-g"><b>客户台账 ' + a.ledger.length + '</b><ul>'
        + a.ledger.map(function (x) {
          return '<li>' + esc(x.title) + '<span>' + esc([x.at, x.status, x.source].filter(Boolean).join(' · ')) + '</span></li>';
        }).join('') + '</ul></div>');
    }
    if (a.cases.length) {
      groups.push('<div class="ps-assoc-g"><b>方案案例 ' + a.cases.length + '</b><ul>'
        + a.cases.map(function (x) { return '<li>' + esc(x.title) + '</li>'; }).join('') + '</ul></div>');
    }
    if (a.runs.length) {
      groups.push('<div class="ps-assoc-g"><b>运行记录 ' + a.runs.length + '</b><div class="ps-assoc-acts">'
        + a.runs.map(function (x) {
          return '<button type="button" class="btn xs" data-run="' + esc(x.id) + '">' + esc(x.minuteTitle || x.id) + '</button>';
        }).join('') + '</div></div>');
    }
    if (a.minutes.length) {
      groups.push('<div class="ps-assoc-g"><b>同客户听记 ' + a.minutes.length + '</b><div class="ps-assoc-acts">'
        + a.minutes.map(function (x) {
          return '<button type="button" class="btn xs" data-minute="' + esc(x.id) + '">' + esc(shortAt(x.startTime) + ' ' + x.title) + '</button>';
        }).join('') + '</div></div>');
    }
    if (!groups.length) return '';
    return '<div class="sec-h"><h3>关联记录</h3><span class="hint">' + esc(a.customer) + ' · 台账 / 案例 / 运行记录自动回查</span></div>'
      + '<div class="ps-assoc">' + groups.join('') + '</div>';
  }

  function emptyCardPanel(title, sub, actLabel) {
    return '<div class="card pad"><div class="ps-arch-empty"><b>' + esc(title) + '</b><span>' + esc(sub) + '</span>'
      + busyBtn('extract', actLabel, 'primary', 'extract') + '</div></div>';
  }

  function stepCard() {
    if (!st.card) return emptyCardPanel('还没有需求卡', '从当前听记提炼一份可编辑草稿，再逐项核对。', '提炼需求卡');
    const c = normalizeCard(st.card);
    return '<div class="card pad">'
      + '<div class="ps-head"><div class="who"><h3>需求卡 · 人工确认</h3>'
      + '<div class="ps-meta"><span>' + esc(minuteTitle()) + '</span><span>1 项会议</span>'
      + '<span>' + (st.cardNote ? esc(st.cardNote) : 'AI 提炼后可直接编辑') + '</span></div></div>'
      + '<div class="ps-acts">' + busyBtn('extract', '重新提炼', 'sm', 'extract') + '</div></div>'
      + '<div style="height:14px"></div>'
      + cardForm(c)
      + '</div>';
  }

  function fieldInput(label, path, value, hint) {
    return '<div class="ps-field"><label>' + esc(label) + (hint ? '<small>' + esc(hint) + '</small>' : '') + '</label>'
      + '<input data-f="' + esc(path) + '" value="' + esc(value || '') + '" /></div>';
  }
  function fieldArea(label, path, value, hint) {
    return '<div class="ps-field"><label>' + esc(label) + (hint ? '<small>' + esc(hint) + '</small>' : '') + '</label>'
      + '<textarea data-list="' + esc(path) + '">' + esc((value || []).join('\n')) + '</textarea></div>';
  }
  function reqRows(c) {
    const rows = c.requirements.length ? c.requirements : [{ need: '', priority: 'medium', evidence: '' }];
    return rows.map(function (r, i) {
      return '<div class="ps-row" data-ev="' + esc(r.evidence || '') + '"><span class="no">' + (i + 1) + '</span>'
        + '<input data-k="need" value="' + esc(r.need || '') + '" placeholder="客户需求" />'
        + '<select data-k="priority">' + Object.keys(PRI).map(function (p) {
          return '<option value="' + p + '"' + ((r.priority || 'medium') === p ? ' selected' : '') + '>' + PRI[p] + '</option>';
        }).join('') + '</select>'
        + '<button type="button" class="x" data-act="del" title="删除">×</button></div>'
        + '<div class="ps-lines">依据：' + esc(r.evidence || '—') + '</div>';
    }).join('');
  }
  function twoRows(list, k1, k2, ph1, ph2, isOwner) {
    const rows = list.length ? list : [{}];
    return rows.map(function (r) {
      const second = isOwner
        ? '<select data-k="' + k2 + '">' + OWNER.map(function (o) { return '<option value="' + o + '"' + ((r[k2] || '售前') === o ? ' selected' : '') + '>' + o + '</option>'; }).join('') + '</select>'
        : '<input data-k="' + k2 + '" value="' + esc(r[k2] || '') + '" placeholder="' + esc(ph2) + '" />';
      return '<div class="ps-row two"><input data-k="' + k1 + '" value="' + esc(r[k1] || '') + '" placeholder="' + esc(ph1) + '" />'
        + second + '<button type="button" class="x" data-act="del" title="删除">×</button></div>';
    }).join('');
  }
  function cardForm(c) {
    return '<div class="ps-form" id="psCardForm">'
      + '<div class="ps-f2">' + fieldInput('客户', 'customer', c.customer) + fieldInput('行业', 'industry', c.industry) + '</div>'
      + '<div class="ps-field"><label>会议背景</label><textarea data-f="background">' + esc(c.background || '') + '</textarea></div>'
      + '<div class="ps-f2">' + fieldArea('业务目标', 'goals', c.goals, '每行一条') + fieldArea('现状与痛点', 'painPoints', c.painPoints, '每行一条') + '</div>'
      + '<div class="ps-field"><label>需求清单<small>优先级用于小队排期；依据只做回溯，不进派发正文</small></label>'
      + '<div class="ps-rows" data-rows="requirements">' + reqRows(c) + '</div>'
      + '<button type="button" class="btn sm ps-add" data-act="add" data-list="requirements">+ 添加需求</button></div>'
      + '<div class="ps-f2">' + fieldInput('建议方案方向', 'proposal.direction', c.proposal.direction)
      + '<div class="ps-field"><label>适配理由<small>用 / 分隔</small></label><input data-list="proposal.differentiators" value="'
      + esc(c.proposal.differentiators.join(' / ')) + '" /></div></div>'
      + '<div class="ps-field"><label>能力模块</label><div class="ps-rows" data-rows="proposal.modules">'
      + twoRows(c.proposal.modules, 'name', 'role', '模块名', '解决什么') + '</div>'
      + '<button type="button" class="btn sm ps-add" data-act="add" data-list="proposal.modules">+ 添加模块</button></div>'
      + '<div class="ps-field"><label>关键角色与关注点</label><div class="ps-rows" data-rows="stakeholders">'
      + twoRows(c.stakeholders, 'role', 'concern', '角色', '关注点') + '</div>'
      + '<button type="button" class="btn sm ps-add" data-act="add" data-list="stakeholders">+ 添加角色</button></div>'
      + '<div class="ps-f2">' + fieldArea('风险', 'risks', c.risks, '每行一条') + fieldArea('待确认', 'openQuestions', c.openQuestions, '每行一条') + '</div>'
      + '<div class="ps-field"><label>下一步</label><div class="ps-rows" data-rows="nextActions">'
      + twoRows(c.nextActions, 'text', 'ownerRole', '动作', '', true) + '</div>'
      + '<button type="button" class="btn sm ps-add" data-act="add" data-list="nextActions">+ 添加动作</button></div>'
      + '<label class="ps-confirm"><input type="checkbox" id="psAck"' + (st.ack ? ' checked' : '') + ' />'
      + '我已逐项核对需求卡，确认用于生成方案（需求卡与派发正文不含个人姓名与摘要原文）</label>'
      + '<div class="ps-foot"><span class="hint">确认会建立一条运行记录；派发到云端仍是下一步的独立动作。</span>'
      + '<div class="ps-acts">' + busyBtn('confirm', '确认需求卡 → 进入执行', 'primary', 'confirm') + '</div></div>'
      + '</div>';
  }

  function collectCard() {
    const f = document.getElementById('psCardForm');
    if (!f) return st.card;
    const c = normalizeCard(st.card || {});
    f.querySelectorAll('[data-f]').forEach(function (el) { setPath(c, el.dataset.f, el.value.trim()); });
    f.querySelectorAll('[data-list]').forEach(function (el) {
      const k = el.dataset.list;
      if (k === 'proposal.differentiators') setPath(c, k, lines(el.value.replace(/\//g, '\n')));
      else setPath(c, k, lines(el.value));
    });
    ['requirements', 'proposal.modules', 'stakeholders', 'nextActions'].forEach(function (list) {
      const rows = Array.prototype.map.call(f.querySelectorAll('[data-rows="' + list + '"] .ps-row'), function (row) {
        const o = {};
        row.querySelectorAll('[data-k]').forEach(function (el) { o[el.dataset.k] = el.value.trim(); });
        /* 依据是只读文本，不在输入框里；不带上就会在确认时丢掉回溯线索 */
        const ev = row.getAttribute('data-ev');
        if (ev !== null) o.evidence = ev;
        return o;
      }).filter(function (o) { return o.need || o.name || o.role || o.text; });
      setPath(c, list, rows);
    });
    return c;
  }

  function stepExec() {
    if (!st.run) {
      return '<div class="card pad"><div class="ps-arch-empty"><b>先确认需求卡</b>'
        + '<span>确认需求卡后，才能派给数字员工小队或生成架构图。</span>'
        + '<button type="button" class="btn" data-act="goto" data-step="2">返回需求卡</button></div></div>';
    }
    const c = normalizeCard(st.card || st.run.card || {});
    const caps = st.caps || {};
    const mc = caps.multica || {};
    const ar = caps.archify || {};
    const mcReady = !!(mc.ready && mc.configured);
    const arReady = !!ar.ready;
    const issue = st.run.multica;
    const summary = '<div class="ps-kv"><div><span class="k">客户</span><span class="v">' + esc(c.customer || '待确认') + '</span></div>'
      + '<div><span class="k">需求</span><span class="v">' + c.requirements.length + ' 条 · 高优先级 ' + c.requirements.filter(function (r) { return r.priority === 'high'; }).length + '</span></div>'
      + '<div><span class="k">来源</span><span class="v">' + esc(minuteTitle()) + '</span></div></div>';
    const mcBody = issue
      ? '<div class="ps-issue"><span class="t">' + esc(issue.identifier || issue.id) + ' · ' + esc(issue.status || '已建单') + '</span>'
        + '<span class="m">' + esc(mc.squadName || '解决方案构建小队') + ' · ' + esc(mc.projectTitle || '解决方案构建') + '</span>'
        + (issue.url ? '<div><a class="btn sm" href="' + esc(S.safeUrl(issue.url)) + '" target="_blank" rel="noopener">在 Multica 打开 ↗</a></div>' : '')
        + '</div>'
      : '<label class="ps-confirm"><input type="checkbox" id="psGate"' + (st.gate ? ' checked' : '') + (mcReady ? '' : ' disabled') + ' />'
        + '我确认把需求卡派发到云端 Multica 小队建单</label>'
        + '<div class="foot">' + busyBtn('dispatch', '派发到 Multica 小队', 'primary', 'dispatch') + '</div>';
    return '<div class="card pad"><div class="ps-head"><div class="who"><h3>执行方式</h3>'
      + '<div class="ps-meta"><span>需求卡已确认</span><span>' + esc(st.run.id) + '</span></div></div>'
      + '<div class="ps-acts">' + busyBtn('archify', '生成架构图', 'sm', 'archify') + '</div></div>'
      + '<div style="height:14px"></div>' + summary + '<div style="height:14px"></div>'
      + '<div class="ps-choices">'
      + '<div class="ps-choice' + (issue ? ' on' : '') + '"><h4>数字员工小队 <span class="tag b">Multica</span></h4>'
      + '<p>把小队当作执行方：需求卡 → Multica 建单 → 小队按门禁产出对客方案与交付物。派发是云端动作，需勾选确认。</p>'
      + '<div class="meta"><span>小队：<b>' + esc(mc.squadName || '未配置') + '</b></span>'
      + '<span>项目：<b>' + esc(mc.projectTitle || '未配置') + '</b></span>'
      + '<span>状态：<b>' + (mcReady ? '通道就绪' : '通道未就绪') + '</b></span></div>'
      + (mcReady ? '' : '<div class="meta" style="color:#9f1239">' + esc(mc.note || 'multica CLI 或小队配置缺失，见 ~/.open-workbench/config.json') + '</div>')
      + mcBody + '</div>'
      + '<div class="ps-choice' + (st.run.archify ? ' on' : '') + '"><h4>需求架构 <span class="tag purple">Archify</span></h4>'
      + '<p>先用 Archify 把需求卡画成客户需求架构图：本机生成、沙箱预览，不派发、不建单，适合会前对齐。</p>'
      + '<div class="meta"><span>产物：<b>architecture.html</b></span><span>运行位置：<b>本机</b></span>'
      + '<span>状态：<b>' + (arReady ? '通道就绪' : '未就绪') + '</b></span></div>'
      + (st.run.archify
        ? '<div class="ps-issue"><span class="t">' + esc(st.run.archify.file) + ' · ' + sizeText(st.run.archify.size) + '</span>'
          + '<span class="m">' + esc(atText(st.run.archify.at)) + '</span>'
          + '<div><button type="button" class="btn sm" data-act="goto" data-step="4">查看架构图</button></div></div>'
        : '<div class="foot">' + busyBtn('archify', '生成需求架构图', 'primary', 'archify') + '</div>')
      + '</div></div></div>';
  }

  function stepRun() {
    if (!st.run) {
      return '<div class="card pad"><div class="ps-arch-empty"><b>还没有运行记录</b><span>确认需求卡后可生成架构图或派发小队。</span>'
        + '<button type="button" class="btn" data-act="goto" data-step="1">从听记开始</button></div></div>';
    }
    const r = st.run;
    const issue = r.multica;
    const arch = r.archify;
    const events = (r.events || []).slice().reverse();
    return '<div class="card pad"><div class="ps-head"><div class="who"><h3>运行 ' + esc(r.id) + '</h3>'
      + '<p>' + esc(minuteTitle()) + '</p></div><div class="ps-acts">'
      + busyBtn('refresh', '回读小队状态', 'sm', 'refresh')
      + (issue && issue.url ? '<a class="btn sm" href="' + esc(S.safeUrl(issue.url)) + '" target="_blank" rel="noopener">打开 Multica ↗</a>' : '')
      + '</div></div>'
      + '<div style="height:14px"></div>'
      + '<div class="ps-status">'
      + '<div class="ps-stat"><span class="k">阶段</span><span class="v">' + esc(STAGE[r.stage] || r.stage || '—') + '</span></div>'
      + '<div class="ps-stat"><span class="k">Multica</span><span class="v">' + esc(issue ? ((issue.identifier || '已建单') + ' · ' + (issue.status || '—')) : '未派发') + '</span></div>'
      + '<div class="ps-stat"><span class="k">架构图</span><span class="v">' + esc(arch ? sizeText(arch.size) : '未生成') + '</span></div>'
      + '<div class="ps-stat"><span class="k">更新</span><span class="v">' + esc(atText(r.updatedAt)) + '</span></div>'
      + '</div>'
      + '<div class="sec-h"><h3>需求架构</h3><span class="hint">' + (arch ? esc(arch.file + ' · ' + atText(arch.at)) : '由需求卡本机生成，沙箱预览') + '</span></div>'
      + (arch
        ? '<div class="ps-frame"><div class="ps-frame-h"><span>' + esc(minuteTitle()) + '</span>'
          + '<span class="ps-acts"><button type="button" class="btn xs" data-act="archify">重新生成</button>'
          + '<a class="btn xs" href="' + esc(S.safeUrl(arch.url)) + '" target="_blank" rel="noopener">新窗口打开 ↗</a></span></div>'
          + '<iframe src="' + esc(S.safeUrl(arch.url)) + '" title="需求架构图" loading="lazy"></iframe></div>'
        : '<div class="ps-frame"><div class="ps-arch-empty"><b>还没有架构图</b><span>用当前需求卡生成一张客户需求架构。</span>'
          + busyBtn('archify', '生成需求架构图', 'primary', 'archify') + '</div></div>')
      + '<div class="sec-h"><h3>运行事件</h3><span class="hint">仅记录需求卡与云端状态，不含摘要原文</span></div>'
      + '<div class="ps-events">' + (events.length ? events.map(function (e) {
        return '<div class="ps-ev"><span class="at">' + esc(shortAt(e.at)) + '</span><span class="tx"><b>' + esc(e.type || 'event') + '</b>' + esc(e.note || '') + '</span></div>';
      }).join('') : '<div class="ps-ev"><span class="at">—</span><span class="tx">暂无事件</span></div>') + '</div>'
      + '</div>';
  }

  /* 架构产物是沙箱 iframe（不透明源），父页面改不到它的 DOM；演示态把卡内客户名换成别名，
   * 在生成前就替换掉，产物里不落真名。 */
  function demoMaskPairs(card) {
    const api = window.OW_DEMO_UI;
    if (!DEMO || !api || !card) return [];
    const seen = new Map();
    const walk = function (x) {
      if (typeof x === 'string') {
        (api.nameRanges(x) || []).forEach(function (r) {
          if (!seen.has(r.real)) seen.set(r.real, api.alias(r.kind || 'c', r.real));
        });
      } else if (Array.isArray(x)) x.forEach(walk);
      else if (x && typeof x === 'object') Object.keys(x).forEach(function (k) { walk(x[k]); });
    };
    walk(card);
    return Array.from(seen.entries());
  }

  function render() {
    renderNote();
    renderRail();
    renderSteps();
    renderRuns();
    renderPanel();
    renderDemoBar();
  }

  function renderDemoBar() {
    const el = document.getElementById('psDemoBar');
    if (st.mode !== 'demo') { el.innerHTML = ''; return; }
    el.innerHTML = '<div class="ps-demo-bar"><b>演示脱敏</b><span>真实听记与真实运行链路 · 客户名与数值按工作台演示模式脱敏</span>'
      + '<button type="button" class="btn sm" data-act="demo-play"' + (st.auto || st.offline ? ' disabled' : '') + '>' + (st.auto ? '正在播放…' : '播放真实流程 ▶') + '</button></div>';
  }

  /* ---------------- 动作 ---------------- */
  async function selectMinute(id, opts) {
    const o = opts || {};
    st.selId = id;
    st.minute = null;
    st.run = null;
    st.card = null;
    st.cardNote = '';
    st.ack = false;
    st.gate = false;
    if (!o.keepStep) st.step = 1;
    if (o.step) st.step = o.step;
    const run = o.run || (o.fresh ? null : latestRunFor(id));
    if (run) { st.run = run; st.card = run.card ? normalizeCard(run.card) : null; }
    const draft = (run || o.fresh) ? null : loadDraft(id);
    if (!st.card && draft) { st.card = draft; st.cardNote = '已恢复本机草稿（未确认）'; }
    st.loadingDetail = true;
    render();
    const r = await S.bridge.get('/presales/minute?id=' + encodeURIComponent(id), 10000);
    st.loadingDetail = false;
    if (r && r.ok && r.minute) st.minute = r.minute;
    else if (st.offline || (r && r.offline)) st.minute = rawMinute(id);
    else setNote((r && r.note) || '听记明细读取失败', 'err');
    render();
  }

  /* AI 识别会议类型：桥在后台分批跑，页面只轮询进度，不占住当前操作 */
  async function classify() {
    if (st.offline || st.busy) return;
    st.busy = 'classify';
    renderRail();
    const r = await S.bridge.post('/presales/classify', { force: true }, 20000);
    st.busy = '';
    if (!r || !r.ok) { setNote((r && r.note) || '识别启动失败：本地桥未运行', 'err'); renderRail(); return; }
    if (r.classify) st.cls = r.classify;
    renderRail();
    pollClassify();
  }
  function pollClassify() {
    clearTimeout(st.clsTimer);
    st.clsTimer = setTimeout(async function () {
      const r = await S.bridge.get('/presales/state', 10000);
      if (!r || !r.ok) { renderRail(); return; }
      st.cls = r.classify || st.cls;
      if (r.minutes && r.minutes.items && r.minutes.items.length) st.minutes = r.minutes.items;
      st.runs = r.runs || st.runs;
      renderRail();
      renderRuns();
      if (st.cls && st.cls.status === 'running') { pollClassify(); return; }
      /* 识别完成后当前听记的关联记录会变：重取详情，避免停在上一次的关联 */
      if (st.selId) {
        const m = await S.bridge.get('/presales/minute?id=' + encodeURIComponent(st.selId), 10000);
        if (m && m.ok && m.minute) { st.minute = m.minute; if (st.step === 1) renderPanel(); }
      }
      if (st.cls && st.cls.note) setNote(st.cls.note, 'info');
    }, 2500);
  }
  function offlineClassify() {
    if (!CLSNAP || !CLSNAP.items) return null;
    const items = offlineMinutes();
    let visit = 0, internal = 0;
    items.forEach(function (m) {
      if (!m.cls) return;
      if (m.cls.kind === '客户拜访') visit += 1;
      else if (m.cls.kind === '内部沟通') internal += 1;
    });
    return { status: 'done', updatedAt: CLSNAP.updatedAt || '', total: items.length, done: visit + internal, visit: visit, internal: internal, pending: 0 };
  }

  async function extract() {
    if (st.busy || !st.selId) return false;
    if (st.card && !st.ack) {
      /* 重新提炼覆盖未确认的编辑：给出一次确认，避免误丢 */
      const ok = window.confirm('重新提炼会覆盖当前编辑内容，继续？');
      if (!ok) return false;
    }
    st.busy = 'extract';
    st.cardNote = '';
    renderPanel();
    const r = await S.bridge.post('/presales/extract', { minuteId: st.selId }, 200000);
    st.busy = '';
    if (!r || !r.ok) {
      setNote((r && r.note) || '提炼失败：本地桥未运行或引擎不可用', 'err');
      renderPanel();
      return false;
    }
    st.card = normalizeCard(r.card);
    st.cardNote = r.note || ('本机模型 ' + (r.model || r.engine || '') + ' · ' + Math.round((r.ms || 0) / 1000) + 's');
    st.step = 2;
    saveDraft(st.selId, st.card);
    render();
    return true;
  }

  async function confirmCard() {
    if (st.busy) return false;
    const c = collectCard();
    if (!c || !(c.requirements.length || c.goals.length || (c.background || '').trim())) {
      setNote('需求卡至少需要一条目标、需求或背景', 'err');
      return false;
    }
    if (!st.ack) { setNote('请先勾选「我已逐项核对需求卡」', 'err'); return false; }
    st.busy = 'confirm';
    renderPanel();
    const body = { minuteId: st.selId, card: c };
    if (st.run && !st.run.multica) body.runId = st.run.id;
    const r = await S.bridge.post('/presales/confirm', body, 20000);
    st.busy = '';
    if (!r || !r.ok) {
      setNote((r && r.note) || '确认失败', 'err');
      renderPanel();
      return false;
    }
    st.run = r.run;
    st.card = normalizeCard(r.run.card);
    upsertRun(r.run);
    clearDraft(st.selId);
    st.step = 3;
    setNote('');
    render();
    return true;
  }

  async function dispatch() {
    if (st.busy || !st.run || !st.gate) return false;
    st.busy = 'dispatch';
    renderPanel();
    const r = await S.bridge.post('/presales/dispatch', { runId: st.run.id, confirm: true }, 140000);
    st.busy = '';
    if (!r || !r.ok) {
      if (r && r.run) { st.run = r.run; upsertRun(r.run); }
      setNote(r ? r.note : '派发失败', 'err');
      render();
      return false;
    }
    st.run = r.run;
    upsertRun(r.run);
    setNote('已派发 ' + ((r.run.multica && r.run.multica.identifier) || '小队') + '，后续状态可在「运行与架构」回读。');
    st.step = 4;
    render();
    return true;
  }

  async function archify() {
    if (st.busy || !st.run) return false;
    st.busy = 'archify';
    renderPanel();
    const r = await S.bridge.post('/presales/archify', { runId: st.run.id, mask: demoMaskPairs(st.run.card) }, 220000);
    st.busy = '';
    if (!r || !r.ok) {
      if (r && r.run) { st.run = r.run; upsertRun(r.run); }
      setNote((r && r.note) || '架构图生成失败', 'err');
      render();
      return false;
    }
    st.run = r.run;
    upsertRun(r.run);
    setNote('');
    st.step = 4;
    render();
    return true;
  }

  async function refreshRun() {
    if (st.busy || !st.run) return;
    st.busy = 'refresh';
    renderPanel();
    const r = await S.bridge.post('/presales/run/refresh', { runId: st.run.id }, 30000);
    st.busy = '';
    if (!r || !r.ok) { setNote((r && r.note) || '状态回读失败', 'err'); render(); return; }
    st.run = r.run;
    upsertRun(r.run);
    setNote(r.changed ? '状态已更新为 ' + ((r.run.multica && r.run.multica.status) || '—') : '状态无变化');
    render();
  }

  /* ---------------- 演示播放 ---------------- */
  /* 演示播放：真实听记 → 真实提炼 → 人工确认 → 真实 Archify。
   * 不自动派发（云端建单是显式动作），派发入口留给现场手动确认。 */
  async function playDemo() {
    if (st.auto || st.mode !== 'demo') return;
    if (st.offline) { setNote('播放需要本地桥在线：真实听记与真实运行链路都走 /presales/*。', 'err'); return; }
    const target = st.minutes.find(function (m) { return m.hasSummary && m.todoCount; })
      || st.minutes.find(function (m) { return m.hasSummary; }) || st.minutes[0];
    if (!target) { setNote('没有可播放的听记：先刷新听记快照。', 'err'); return; }
    st.auto = true;
    st.note = null;
    st.ack = false;
    st.gate = false;
    renderDemoBar();
    await selectMinute(target.id, { fresh: true });
    st.step = 1;
    render();
    await sleep(3000);
    if (!st.auto) return;
    const okExtract = await extract();
    if (!okExtract) { st.auto = false; renderDemoBar(); return; }
    await sleep(3800);
    if (!st.auto) return;
    st.ack = true;
    renderPanel();
    await sleep(1000);
    const okConfirm = await confirmCard();
    if (!okConfirm) { st.auto = false; renderDemoBar(); return; }
    await sleep(2600);
    if (!st.auto) return;
    const okArch = await archify();
    st.auto = false;
    renderDemoBar();
    if (okArch) setNote('真实流程已完成：听记 → 需求卡 → 运行 → 需求架构。派发 Multica 需现场勾选确认。');
  }

  /* ---------------- 事件 ---------------- */
  function onClick(ev) {
    const t = ev.target.closest ? ev.target.closest('[data-act]') : null;
    if (t) {
      const act = t.dataset.act;
      ev.preventDefault();
      if (act === 'classify') classify();
      else if (act === 'extract') extract();
      else if (act === 'confirm') confirmCard();
      else if (act === 'dispatch') dispatch();
      else if (act === 'archify') archify();
      else if (act === 'refresh') refreshRun();
      else if (act === 'goto') {
        const n = Number(t.dataset.step) || 1;
        if (n === 2 && !st.card) return;
        if ((n === 3 || n === 4) && !st.run) return;
        st.step = n;
        render();
      } else if (act === 'toggle-sum') {
        const el = document.getElementById('psSum');
        if (!el) return;
        const clip = el.classList.toggle('clip');
        t.textContent = clip ? '展开全文' : '收起';
      } else if (act === 'add') {
        const before = collectCard();
        if (before) st.card = before;
        const list = t.dataset.list;
        const c = normalizeCard(st.card || {});
        if (list === 'requirements') c.requirements.push({ need: '', priority: 'medium', evidence: '' });
        else if (list === 'proposal.modules') c.proposal.modules.push({ name: '', role: '' });
        else if (list === 'stakeholders') c.stakeholders.push({ role: '', concern: '' });
        else if (list === 'nextActions') c.nextActions.push({ text: '', ownerRole: '售前' });
        st.card = c;
        st.ack = false;
        queueDraft();
        renderPanel();
      } else if (act === 'del') {
        const row = t.closest('.ps-row');
        const wrap = row && row.parentElement;
        const list = wrap && wrap.dataset.rows;
        const before = collectCard();
        if (before) st.card = before;
        const c = normalizeCard(st.card || {});
        const idx = row ? Array.prototype.indexOf.call(wrap.querySelectorAll('.ps-row'), row) : -1;
        if (idx >= 0) {
          if (list === 'requirements') c.requirements.splice(idx, 1);
          else if (list === 'proposal.modules') c.proposal.modules.splice(idx, 1);
          else if (list === 'stakeholders') c.stakeholders.splice(idx, 1);
          else if (list === 'nextActions') c.nextActions.splice(idx, 1);
        }
        st.card = c;
        st.ack = false;
        queueDraft();
        renderPanel();
      } else if (act === 'demo-play') playDemo();
      else if (act === 'demo-reset') {
        st.auto = false;
        st.card = null;
        st.run = null;
        st.ack = false;
        st.gate = false;
        st.step = 1;
        setNote('');
        render();
      }
      return;
    }
    const chip = ev.target.closest ? ev.target.closest('[data-filter]') : null;
    if (chip) { st.filter = chip.dataset.filter; renderRail(); return; }
    const item = ev.target.closest ? ev.target.closest('[data-minute]') : null;
    if (item) { selectMinute(item.dataset.minute); return; }
    const run = ev.target.closest ? ev.target.closest('[data-run]') : null;
    if (run) {
      const r = st.runs.find(function (x) { return x.id === run.dataset.run; });
      if (r) { selectMinute((r.minute && r.minute.id) || st.selId, { run: r, keepStep: true, step: 4 }); }
    }
  }
  function onChange(ev) {
    const t = ev.target;
    if (!t) return;
    if (t.id === 'psAck') { st.ack = !!t.checked; return; }
    if (t.id === 'psGate') { st.gate = !!t.checked; return; }
    if (t.closest && t.closest('#psCardForm')) {
      const c = collectCard();
      if (c) { st.card = c; queueDraft(); }
    }
  }

  /* ---------------- 启动 ---------------- */
  function boot() {
    renderNote();
    renderRail();
    renderSteps();
    renderDemoBar();
    document.addEventListener('click', onClick);
    document.addEventListener('change', onChange);
    document.addEventListener('input', function (ev) {
      if (ev.target && ev.target.closest && ev.target.closest('#psCardForm')) {
        const c = collectCard();
        if (c) { st.card = c; queueDraft(); }
      }
    });
    let qTmr = null;
    document.getElementById('psQ').addEventListener('input', function () {
      clearTimeout(qTmr);
      qTmr = setTimeout(function () { st.q = document.getElementById('psQ').value || ''; renderRail(); }, 160);
    });

    S.bridge.get('/presales/state', 8000).then(function (r) {
      if (!r || !r.ok) {
        st.offline = true;
        st.ready = true;
        st.minutes = offlineMinutes();
        st.runs = (RUNSNAP && Array.isArray(RUNSNAP.runs)) ? RUNSNAP.runs : [];
        st.cls = offlineClassify();
        st.caps = null;
        st.fetchedAt = (MIN && MIN.fetchedAt) || (RUNSNAP && RUNSNAP.updatedAt) || '';
        render();
        renderFresh();
        if (st.minutes.length) selectMinute(st.minutes[0].id);
        return;
      }
      st.ready = true;
      st.minutes = (r.minutes && r.minutes.items) || [];
      st.runs = r.runs || [];
      st.cls = r.classify || null;
      st.caps = r.capabilities || null;
      st.fetchedAt = (r.minutes && r.minutes.fetchedAt) || '';
      render();
      renderFresh();
      if (st.cls && st.cls.status === 'running') pollClassify();
      if (st.minutes.length) selectMinute(st.minutes[0].id);
      else setNote('还没有听记：终端运行 npm run refresh --only ops 拉取钉钉 AI 听记。');
      if (DEMO && Q && Q.get('play') === '1') setTimeout(playDemo, 800);
    }).catch(function () {
      st.offline = true;
      st.ready = true;
      st.minutes = offlineMinutes();
      st.runs = (RUNSNAP && RUNSNAP.runs) || [];
      st.cls = offlineClassify();
      st.fetchedAt = (MIN && MIN.fetchedAt) || '';
      render();
      renderFresh();
      if (st.minutes.length) selectMinute(st.minutes[0].id);
      if (DEMO && Q && Q.get('play') === '1') setNote('播放需要本地桥在线：当前为离线快照，只能浏览听记。', 'err');
    });
  }

  S.boot(boot);
})();
