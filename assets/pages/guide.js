/* ============================================================
 * 接入指引引擎（库形态，不自持 boot；由 assets/pages/setup.js 挂载）
 * 数据：本地桥 POST /guide/check · POST /guide/act；指引定义 assets/models/guides-model.js（前后端共用）
 * 桥离线：降级为只读清单 + 终端命令提示（与全站降级口径一致）。
 * ============================================================ */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc;
  const GUIDES = window.OW_GUIDES || { guides: [] };
  const ST = { on: false, guide: null, status: {}, busy: '' };
  let ROOT = null;

  function icon(state) {
    if (state === 'ok') return '<span class="tag green">✓ 就绪</span>';
    if (state === 'fail') return '<span class="tag red">✗ 未通过</span>';
    if (state === 'checking') return '<span class="tag amber">检测中…</span>';
    if (state === 'running') return '<span class="tag amber">执行中…</span>';
    return '<span class="tag tbd">待处理</span>';
  }

  function stepHtml(s, i) {
    const st = ST.status[s.id];
    const state = st ? st.state : '';
    let acts = '';
    if (!ST.on) {
      if (s.kind === 'check' && s.fix && s.fix.cmd) acts = '<code>' + esc(s.fix.cmd) + '</code>';
      if (s.kind === 'action' && s.action && s.action.type === 'terminal') acts = '<code>' + esc(s.action.cmd) + '</code>';
      if (s.kind === 'action' && s.action && s.action.type === 'aitable-provision') acts = '<span class="rs">一键建表需本地服务在线：服务恢复后刷新本页</span>';
    } else if (s.kind === 'check') {
      acts = '<button class="btn sm" type="button" data-check="' + esc(s.id) + '"' + (ST.busy ? ' disabled' : '') + '>检测</button>';
      if (state === 'fail' && s.fix && s.fix.cmd) acts += '<code style="margin-left:6px">' + esc(s.fix.cmd) + '</code>';
    } else if (s.kind === 'action') {
      if (s.action && s.action.type === 'terminal') {
        acts = '<code>' + esc(s.action.cmd) + '</code><button class="btn sm" type="button" data-copy="' + esc(s.action.cmd) + '">复制</button>';
      } else {
        acts = '<button class="btn sm primary" type="button" data-act="' + esc(s.id) + '"' + (ST.busy ? ' disabled' : '') + '>' + (state === 'ok' ? '重新执行' : '执行') + '</button>';
      }
    }
    const detail = st && st.detail
      ? '<div class="rs" style="margin-top:4px;color:' + (state === 'fail' ? '#b45309' : 'var(--ink-4)') + ';word-break:break-all">' + esc(st.detail) + '</div>' : '';
    return '<div class="card pad" style="margin:0;display:flex;gap:10px;align-items:flex-start">'
      + '<div class="mono" style="color:var(--ink-4);padding-top:2px">' + (i + 1) + '</div>'
      + '<div style="flex:1;min-width:0"><div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap"><b>' + esc(s.t) + '</b>' + icon(state) + '</div>'
      + (s.d ? '<div class="rs" style="margin-top:2px">' + esc(s.d) + '</div>' : '')
      + detail
      + (acts ? '<div style="margin-top:8px;display:flex;align-items:center;gap:6px;flex-wrap:wrap">' + acts + '</div>' : '')
      + '</div></div>';
  }

  function allOk(g) {
    return (g.steps || []).filter(function (s) { return s.kind === 'check'; }).every(function (s) { return ST.status[s.id] && ST.status[s.id].state === 'ok'; });
  }

  function renderGuide() {
    const g = ST.guide;
    if (!g) { renderIndex(); return; }
    const done = allOk(g);
    ROOT.innerHTML = '<div class="card pad"><div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">'
      + '<a href="setup.html" class="btn sm">← 全部指引</a><b style="font-size:var(--fs-h)">' + esc(g.t) + '</b>'
      + (done ? '<span class="tag green">已接入</span>' : '') + '</div>'
      + '<div class="sub" style="margin-top:4px">' + esc(g.d || '') + '</div></div>'
      + (!ST.on ? '<div class="offline-note">' + S.svgIcon('plug') + '<div><b>本地服务未运行</b>：在线检测与一键动作不可用，可按各步骤命令在终端手动执行。服务恢复后<button class="btn sm" type="button" data-a="reping" style="margin:0 6px">重新检测</button>。</div></div>' : '')
      + '<div style="display:grid;gap:10px;margin-top:12px">' + (g.steps || []).map(stepHtml).join('') + '</div>'
      + (done ? '<div class="card pad" style="margin-top:12px;border-color:var(--green)"><b>✓ 接入完成</b><div class="rs" style="margin-top:4px">前往 <a href="settings.html#caps">插件中心</a> 开启对应页面，或回 <a href="index.html">驾驶舱</a>。</div></div>' : '');
  }

  function renderIndex() {
    const cards = GUIDES.guides.map(function (g) {
      return '<a class="card pad" style="margin:0;display:block;text-decoration:none;color:inherit" href="setup.html#guide/' + esc(g.id) + '">'
        + '<b>' + esc(g.t) + '</b><div class="rs" style="margin-top:4px">' + esc(g.d || '') + '</div>'
        + '<div class="rs" style="margin-top:6px;color:var(--ink-4)">' + g.steps.length + ' 步 →</div></a>';
    }).join('');
    ROOT.innerHTML = '<div class="card pad"><b>接入指引</b><div class="sub" style="margin-top:4px">每个指引把一个外部依赖（钉钉授权 / AI 表格存储等）分步接入到本工作台；'
      + '从 <a href="settings.html#caps">插件中心</a> 开启缺依赖的页面时也会跳入这里。</div></div>'
      + '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:12px;margin-top:12px">' + cards + '</div>';
  }

  function setStatus(id, patch) { ST.status[id] = Object.assign({}, ST.status[id], patch); }

  function runCheck(stepId) {
    setStatus(stepId, { state: 'checking' }); renderGuide();
    return S.bridge.post('/guide/check', { guide: ST.guide.id, step: stepId }, 120000).then(function (j) {
      setStatus(stepId, j && j.ok ? { state: j.state, detail: j.detail } : { state: 'fail', detail: (j && j.note) || '检测失败' });
      renderGuide();
    });
  }
  async function runAct(stepId) {
    const s = (ST.guide.steps || []).filter(function (x) { return x.id === stepId; })[0];
    if (!s) return;
    if (s.needConfirm) {
      const ok = await OWGlass.confirm({
        title: '确认执行此步骤？',
        message: s.confirm || '确认执行该动作？',
        okText: '执行'
      });
      if (!ok) return;
    }
    ST.busy = stepId; setStatus(stepId, { state: 'running' }); renderGuide();
    S.bridge.post('/guide/act', { guide: ST.guide.id, step: stepId, confirm: true }, 600000).then(function (j) {
      ST.busy = '';
      if (j && j.ok) {
        const detail = j.terminal ? j.note
          : j.configs ? '已写回 ' + j.configs.length + ' 个配置：' + j.configs.map(function (c) { return c.file + (c.missing && c.missing.length ? '（缺字段 ' + c.missing.length + '）' : ''); }).join('；')
            : j.note || '完成';
        setStatus(stepId, { state: 'ok', detail: detail });
      } else {
        setStatus(stepId, { state: 'fail', detail: (j && j.note) || '执行失败' });
      }
      renderGuide();
      /* 动作成功后自动重跑后续检测步 */
      if (j && j.ok) {
        const idx = ST.guide.steps.findIndex(function (x) { return x.id === stepId; });
        ST.guide.steps.slice(idx + 1).filter(function (x) { return x.kind === 'check'; })
          .reduce(function (p, c) { return p.then(function () { return runCheck(c.id); }); }, Promise.resolve());
      }
    });
  }
  function runAllChecks() {
    if (!ST.on || !ST.guide) return;
    ST.guide.steps.filter(function (s) { return s.kind === 'check'; })
      .reduce(function (p, s) { return p.then(function () { return runCheck(s.id); }); }, Promise.resolve());
  }

  function open(id) {
    const g = GUIDES.guides.filter(function (x) { return x.id === id; })[0] || null;
    ST.guide = g; ST.status = {}; ST.busy = '';
    if (!g) { renderIndex(); return false; }
    renderGuide();
    if (ST.on) runAllChecks();
    return true;
  }

  /* 由 setup.js 挂载：root 容器 + 桥在线状态；返回 false 表示 hash 非指引（调用方继续走向导） */
  function mount(root, on) {
    ROOT = root; ST.on = !!on;
    ROOT.addEventListener('click', function (e) {
      const t = e.target.closest('button');
      if (!t) return;
      if (t.dataset.check) { runCheck(t.dataset.check); return; }
      if (t.dataset.act) { runAct(t.dataset.act); return; }
      if (t.dataset.copy && navigator.clipboard) { navigator.clipboard.writeText(t.dataset.copy); t.textContent = '已复制'; }
    });
  }
  function route() {
    const m = /^#guide\/([\w-]+)$/.exec(location.hash || '');
    if (m) return open(m[1]);
    return false;
  }
  function setOnline(on) { ST.on = !!on; }

  window.OW_GUIDE_LIB = { mount: mount, route: route, open: open, setOnline: setOnline, renderIndex: function () { ST.guide = null; renderIndex(); } };
})();
