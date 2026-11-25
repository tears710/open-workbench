/* OKR 目标：CRD O/KR 原值 ＋ 当期财年述职挂载证据（纯快照，data/okr.js）
 * ＋ 本地编辑层（localStorage，导出后 npm run okr-sync 人工确认回写 CRD）
 * ＋ AI 辅助建议（data/okr_suggest.js，npm run okr-ai 生成；仅建议，采纳进编辑层）
 * ＋ 述职进展一键回填（assets/models/okr-progress-model.js 聚合证据 → 弹层勾选确认 →
 *   桥 POST /okr-progress 经 okr-public MCP 写 CRD 进展记录与 KR 状态）
 * ＋ 本地触发桥（npm run bridge 手动启动；探测到时「↻ 刷新 / ⟳ 生成建议 / ⇪ 同步到 CRD」
 *   可直接在页面执行，同步确认流在页面内完成；桥退出后自动降级为终端命令提示） */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc, stColor = S.stColor, stText = S.stText, healthState = S.healthState;
  const OKR = window.__OKR__ || null;
  /* 快照时间戳：_fetchedAt 优先，回落 generatedAt（tools/fetch/fetch_okr.py 只写后者） */
  const OKR_AT = OKR ? (OKR._fetchedAt || OKR.generatedAt || null) : null;

  /* ---------------- 实时基线（okr.mine → okr-public MCP 直连 CRD） ----------------
   * 只作对账基线与差异提示，不替换页面渲染（挂载证据绑定快照 idx）；
   * 编辑层 syncStats 优先用实时值重算 synced/pending/gone，写入前仍有 /sync-dry 按 CRD 实时值兜底冲突检测。 */
  let LIVE = null, LIVE_VIA = '';
  function normLive(d) {
    let arr = null;
    if (Array.isArray(d)) arr = d;
    else if (d && Array.isArray(d.objectives)) arr = d.objectives;
    else if (d && d.result && Array.isArray(d.result.objectives)) arr = d.result.objectives;
    if (!arr) return null;
    return arr.map(function (o) {
      return {
        id: String(o.id || ''), title: o.title, desc: o.description != null ? o.description : o.desc, weight: o.weight,
        krs: (o.krs || o.keyResults || []).map(function (k) {
          const ind = k.krNumIndex || k.indicator || null;
          return { id: String(k.id || ''), title: k.title, weight: k.weight, indicator: ind ? { targetValue: ind.targetValue, unit: ind.unit } : null };
        })
      };
    });
  }
  function liveNode(oId, krId) {
    if (!LIVE) return null;
    const o = LIVE.filter(function (x) { return x.id === oId; })[0];
    if (!o) return null;
    if (!krId) return o;
    return (o.krs || []).filter(function (x) { return x.id === krId; })[0] || null;
  }
  function liveVal(oId, krId, field) {
    const n = liveNode(oId, krId);
    if (!n) return undefined;
    if (!krId) return field === 'title' ? n.title : field === 'desc' ? n.desc : field === 'weight' ? n.weight : undefined;
    if (field === 'title') return n.title;
    if (field === 'weight') return n.weight;
    if (field === 'targetValue' || field === 'unit') return (n.indicator || {})[field];
    return undefined;
  }
  /* 对账基线取值：实时基线在且目标在 → 实时值；目标已不在 CRD → undefined（gone）；
   * 目标在但该字段缺（如 krNumIndex 已删）→ 回落快照，交 /sync-dry 写前校验兜底。 */
  function baseVal(oId, krId, field) {
    if (LIVE) {
      if (!liveNode(oId, krId)) return undefined;
      const v = liveVal(oId, krId, field);
      if (v !== undefined) return v;
    }
    return snapVal(oId, krId, field);
  }
  /* 实时 vs 快照漂移：变更/新增/快照多出 三计数 */
  function liveDrift() {
    if (!LIVE || !OKR) return null;
    const SO = OKR.objectives || [];
    let diff = 0, add = 0, gone = 0;
    const seq = function (v) { return String(v == null ? '' : v); };
    const smap = {}; SO.forEach(function (o) { smap[o.id] = o; });
    LIVE.forEach(function (o) {
      const so = smap[o.id];
      if (!so) { add++; return; }
      if (seq(o.title) !== seq(so.title) || seq(o.desc) !== seq(so.desc) || seq(o.weight) !== seq(so.weight)) diff++;
      const skmap = {}; (so.keyResults || []).forEach(function (k) { skmap[k.id] = k; });
      (o.krs || []).forEach(function (k) {
        const sk = skmap[k.id];
        if (!sk) { add++; return; }
        if (seq(k.title) !== seq(sk.title) || seq(k.weight) !== seq(sk.weight)) diff++;
        if (seq((k.indicator || {}).targetValue) !== seq((sk.indicator || {}).targetValue)
          || seq((k.indicator || {}).unit) !== seq((sk.indicator || {}).unit)) diff++;
      });
      Object.keys(skmap).forEach(function (kid) {
        if (!(o.krs || []).filter(function (k) { return k.id === kid; }).length) gone++;
      });
    });
    SO.forEach(function (o) { if (!LIVE.filter(function (x) { return x.id === o.id; }).length) gone++; });
    return { diff: diff, add: add, gone: gone };
  }
  /* 实时基线条渲染（bind 的 render 回调）：徽标 + O/KR 计数 + 漂移提示；到达后重算编辑层对账文案 */
  function renderLiveBase(data, meta) {
    const obj = normLive(data);
    if (!obj) { LIVE = null; LIVE_VIA = ''; return '<span style="color:var(--ink-3)">实时基线返回形状无法解析，编辑层仍按本地数据对账（写入前 /sync-dry 仍按 CRD 实时值校验）</span>'; }
    LIVE = obj; LIVE_VIA = meta.via || '';
    renderEditBar();
    const d = liveDrift();
    const driftTxt = !d || (!d.diff && !d.add && !d.gone) ? '与本地数据一致'
      : '与本地数据有差异：CRD 变更 ' + d.diff + ' · 新增 ' + d.add + ' · 本地多出 ' + d.gone + ((d.diff || d.add) && LIVE_VIA !== 'snapshot' ? ' · 建议更新数据后核对' : '');
    const nk = obj.reduce(function (a, o) { return a + (o.krs || []).length; }, 0);
    /* 展示短口径（差异总数），完整差异说明进 title，控制工具条一行宽度 */
    const driftShort = !d || (!d.diff && !d.add && !d.gone) ? '与本地数据一致'
      : '差异 ' + (d.diff + d.add + d.gone) + (d.gone ? '（多出 ' + d.gone + '）' : '');
    /* 快照回落 + need_auth：保留「去授权」入口（bind 的点击委托覆盖节点内 data-lv-auth） */
    const authBtn = meta.via === 'snapshot' && meta.code === 'need_auth'
      ? '<button type="button" class="btn" data-lv-auth title="一次性浏览器 OAuth 授权后，实时基线直连 CRD">去授权</button>' : '';
    return S.live.badgeHtml(meta) + '<span title="' + esc(driftTxt) + '"><b>实时基线</b> ' + obj.length + 'O · ' + nk + 'KR · ' + esc(driftShort) + '</span>' + authBtn;
  }
  /* 实时基线条挂载：桥在线才显示（file:// 纯快照阅读模式不出现）；
   * need_auth → 条内「去授权」（一次性浏览器 OAuth，会话失效只提示、不自动续期） */
  function mountLiveBar() {
    if (!S.live || !OKR) return;
    const wn = String((OKR.user || {}).openId || '');
    const el = document.getElementById('okrLiveBar');
    if (!el || !wn) return;
    el.style.display = '';
    S.live.bind(el, 'okr.mine', { executorWorkNo: wn }, renderLiveBase, { skel: 1, timeoutMs: 35000 });
  }

  function verdictTag(v) {
    const m = { '达成': 'green', '推进中': 'blue', '部分达成': 'amber' };
    if (m[v]) return '<span class="tag ' + m[v] + '">' + esc(v) + '</span>';
    if (v === '风险') return '<span class="tag" style="background:#fdecef;color:#e11d48">风险</span>';
    return '<span class="tag tbd">' + esc(v || '未判定') + '</span>';
  }
  /* 述职原文轻量渲染：加粗伪标题 → .mh 块，行内 **x** → <b>；先 esc 再替换，避免注入 */
  function okrMd(t) {
    if (!t) return '';
    return esc(t).split('\n').map(function (ln) {
      if (/^\*\*（[^*]*）[^*]*\*\*[：:]?$/.test(ln)) return '<span class="mh">' + ln.replace(/^\*\*/, '').replace(/\*\*[：:]?$/, '') + '</span>';
      return ln.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
    }).join('\n');
  }
  function okrEv(e) {
    const s = (e.sec && e.sec.id) ? e.sec : null;
    const nums = (e.nums || []).slice(0, 3).map(function (n) { return '<div style="font-size:var(--fs-sub);color:var(--ink-4);line-height:1.7">· ' + esc(n) + '</div>'; }).join('');
    return '<div class="okr-ev"><span class="evl">S1 证据</span>' + verdictTag(e.verdict) +
      (s ? '<button type="button" class="okrsec" data-sec="' + esc(s.id) + '" title="读《' + esc(s.path || '') + '》原文 L' + s.line + '–' + s.end + '">' + esc(s.title) + ' ↗</button>' : '') +
      '</div><div class="okr-md" style="font-size:var(--fs-sub);margin-top:6px">' + esc(e.claim || '') + '</div>' + nums +
      (e.gap ? '<div class="okr-md" style="font-size:var(--fs-sub);color:#b45309;margin-top:5px">口径缺口：' + esc(e.gap) + '</div>' : '');
  }
  function tr(v, n) {
    const s = String(v == null ? '' : v).replace(/\s+/g, ' ');
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
  }

  /* ---------------- 本地编辑层（localStorage，导出后经 npm run okr-sync 回写 CRD） ---------------- */
  /* 按用户隔离：sa.okrEdits:<工号>；首次登录迁移旧的全局 sa.okrEdits（未登录沿用旧键） */
  const EDITS_LEGACY = 'sa.okrEdits';
  const EDITS_KEY = window.SA.userKey(EDITS_LEGACY);
  function loadEdits() {
    try {
      if (EDITS_KEY !== EDITS_LEGACY && localStorage.getItem(EDITS_KEY) == null && localStorage.getItem(EDITS_LEGACY) != null) {
        localStorage.setItem(EDITS_KEY, localStorage.getItem(EDITS_LEGACY));
        localStorage.removeItem(EDITS_LEGACY);
      }
      const v = JSON.parse(localStorage.getItem(EDITS_KEY) || 'null');
      return v && Array.isArray(v.items) ? v : { baseAt: '', items: [] };
    } catch (e) { return { baseAt: '', items: [] }; }
  }
  let EDITS = loadEdits();
  function saveEdits() { try { localStorage.setItem(EDITS_KEY, JSON.stringify(EDITS)); } catch (e) { /* 隐私模式静默 */ } }

  function findO(oId) { return OKR && (OKR.objectives || []).filter(function (x) { return x.id === oId; })[0] || null; }
  function locate(oId, krId) {
    const o = findO(oId);
    if (!o) return null;
    if (!krId) return o;
    return (o.keyResults || []).filter(function (x) { return x.id === krId; })[0] || null;
  }
  /* 快照原值（不含编辑层），用于弹层基线 / 同步检测 */
  function snapVal(oId, krId, field) {
    const n = locate(oId, krId);
    if (!n) return undefined;
    if (!krId) return field === 'title' ? n.title : field === 'desc' ? n.desc : field === 'weight' ? n.weight : undefined;
    if (field === 'title') return n.title;
    if (field === 'weight') return n.weight;
    if (field === 'targetValue' || field === 'unit') return (n.indicator || {})[field];
    return undefined;
  }
  function editFor(oId, krId, field) {
    return EDITS.items.filter(function (x) { return x.oId === oId && (x.krId || null) === (krId || null) && x.field === field; })[0] || null;
  }
  function effVal(oId, krId, field, fallback) {
    const e = editFor(oId, krId, field);
    return e ? e.to : (fallback != null ? fallback : '');
  }
  function dirtyMark(oId, krId) {
    const n = EDITS.items.filter(function (x) { return x.oId === oId && (x.krId || null) === (krId || null); }).length;
    return n ? '<span class="okr-emk" title="本地已编辑 ' + n + ' 个字段（点击 ✎ 查看 / 修改）">✎ 已编辑</span>' : '';
  }
  /* 同步状态：refresh 重拉后编辑值 == 基线值 → 已同步；
   * 基线优先实时 CRD（LIVE 到达后自动重算），否则回落快照 */
  function syncStats() {
    let synced = 0, pending = 0, gone = 0;
    EDITS.items.forEach(function (e) {
      const cur = baseVal(e.oId, e.krId, e.field);
      if (cur === undefined) gone++;
      else if (String(cur) === String(e.to)) synced++;
      else pending++;
    });
    return { total: EDITS.items.length, synced: synced, pending: pending, gone: gone };
  }
  function setEdit(oId, krId, field, from, to) {
    const cur = editFor(oId, krId, field);
    if (String(to == null ? '' : to) === String(from == null ? '' : from)) {
      if (cur) EDITS.items = EDITS.items.filter(function (x) { return x !== cur; });
    } else if (cur) { cur.to = to; cur.at = Date.now(); }
    else EDITS.items.push({ kind: krId ? 'kr' : 'o', oId: oId, krId: krId || null, field: field, from: from, to: to, at: Date.now() });
    if (!EDITS.baseAt && OKR) EDITS.baseAt = OKR._fetchedAt || OKR.generatedAt || '';
    saveEdits();
    renderOkr(); renderEditBar(); renderSuggest();
  }
  function clearEdits() {
    if (!EDITS.items.length) return;
    if (!confirm('清除全部 ' + EDITS.items.length + ' 项本地编辑？（本地数据与 CRD 不受影响）')) return;
    EDITS = { baseAt: '', items: [] };
    saveEdits();
    renderOkr(); renderEditBar(); renderSuggest();
  }
  function exportEdits() {
    const data = {
      exportedAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
      baseSnapshotAt: EDITS.baseAt || (OKR ? (OKR._fetchedAt || OKR.generatedAt || '') : ''),
      edits: EDITS.items
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'okr_edits.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
    alert('已导出 okr_edits.json（' + EDITS.items.length + ' 项编辑）。\n\n下一步（二选一）：\n1. 页面内同步（推荐）：本地服务在线时回到本页点「⇪ 同步到 CRD」，在页面内完成勾选确认与回写\n2. 终端流：把下载的文件移动到项目 data/ 目录（覆盖旧的 okr_edits.json），在项目根目录运行 npm run okr-sync —— 逐项人工确认后回写 CRD');
  }

  /* ---------------- 本地触发桥（scripts/bridge.js，npm run bridge 手动启动） ---------------- */
  /* 统一走 core.js 的 SA.bridge（自动带 X-Open-Workbench 头；离线 resolve {ok:false, offline:true}） */
  const BRIDGE = { on: false };
  function bridgePing() { return window.SA.bridge.ping().then(function (on) { BRIDGE.on = !!on; }); }
  function bridgePost(path, body, timeoutMs) { return window.SA.bridge.post(path, body, timeoutMs || 320000); }
  function setBusy(btn, busy, txt) {
    if (!btn) return;
    if (busy) { btn.disabled = true; btn.dataset.orig = btn.textContent; btn.textContent = txt || '执行中…'; }
    else { btn.disabled = false; if (btn.dataset.orig) btn.textContent = btn.dataset.orig; }
  }
  /* 重读快照脚本：同 URL 会命中浏览器 memory cache（reload 也不协商），加时间戳绕过 */
  function reloadSnapshot(src) {
    return new Promise(function (resolve) {
      const s = document.createElement('script');
      s.src = src + '?_ts=' + Date.now();
      s.onload = function () { resolve(true); };
      s.onerror = function () { resolve(false); };
      document.head.appendChild(s);
    });
  }
  /* ⟳ 生成 AI 建议：okr_ai.js 落 data/okr_suggest.js，重读快照后局部重渲染（不整页刷新） */
  function trigOkAi(btn) {
    if (!BRIDGE.on) return;
    setBusy(btn, true, '生成中…（LLM 约 30–90 秒）');
    bridgePost('/okr-ai', {}, 200000).then(function (j) {
      if (!j || !j.ok) {
        setBusy(btn, false);
        alert('AI 建议生成失败：' + ((j && j.note) || '未知错误') + (j && j.output ? '\n\n' + String(j.output).slice(-600) : ''));
        return;
      }
      reloadSnapshot('../data/okr_suggest.js').then(function () {
        setBusy(btn, false);
        renderSuggest();
        renderEditBar();
      });
    }).catch(function (e) {
      setBusy(btn, false);
      alert('触发桥请求失败：' + e + '（桥可能已退出，刷新页面恢复终端模式）');
    });
  }
  /* ↻ 刷新 OKR 快照：fetch_okr.py 直连 CRD，完成后重载页面 */
  function trigRefresh(btn) {
    if (!BRIDGE.on) return;
    setBusy(btn, true, '刷新中…（直连 CRD 取数）');
    bridgePost('/refresh-okr', {}, 330000).then(function (j) {
      if (j && j.ok) { location.reload(); return; }
      setBusy(btn, false);
      alert('数据更新失败：' + ((j && j.note) || '未知错误') + (j && j.output ? '\n\n' + String(j.output).slice(-600) : ''));
    }).catch(function (e) {
      setBusy(btn, false);
      alert('触发桥请求失败：' + e + '（桥可能已退出，刷新页面恢复终端模式）');
    });
  }

  /* ⇪ 同步到 CRD 对话框：dry-run 差异表（只读）→ 页面勾选（=逐项人工确认）→ confirm 写入 → 重拉快照 */
  const SYNC_LBL = { pending: '待写入', written: '已写入', already: '一致·无需写', conflict: '冲突·默认跳过', 'kr-missing': 'KR 已不在 CRD', failed: '失败' };
  let SYNC_REFRESH_GO = null; /* 当次 dry-run 的勾选统计（change 委托只挂一次，经此变量指向最新闭包） */
  function syncStateTag(st) {
    const cls = { pending: 'blue', written: 'green', already: 'tbd', conflict: 'amber', 'kr-missing': 'tbd' }[st];
    if (st === 'failed') return '<span class="tag" style="background:#fdecef;color:#e11d48">' + SYNC_LBL[st] + '</span>';
    return '<span class="tag ' + (cls || 'tbd') + '">' + (SYNC_LBL[st] || st) + '</span>';
  }
  function syncTgt(r) {
    return (r.oId || '').slice(-4) + (r.kind === 'kr' ? '·' + (r.krId || '').slice(-4) + '（KR）' : '（O）');
  }
  function ensureSyncDlg() {
    if (document.getElementById('okrSyncMask')) return;
    const mask = document.createElement('div');
    mask.className = 'okr-emask'; mask.id = 'okrSyncMask';
    mask.innerHTML = '<div class="okr-edlg okr-sdlg" role="dialog" aria-modal="true" aria-label="同步到 CRD" style="max-width:780px">' +
      '<div class="okr-edlg-h"><b id="okrSyncT">⇪ 同步到 CRD</b><button type="button" class="okr-edlg-x" aria-label="关闭">✕</button></div>' +
      '<div class="okr-edlg-b" id="okrSyncB"></div>' +
      '<div class="okr-edlg-f"><span>' + S.tipIcon('dry-run 只读不落笔；勾选 = 逐项人工确认，冲突项（CRD 已被他人修改）默认不勾', '同步说明') + '</span><span id="okrSyncFbtns"></span></div></div>';
    document.body.appendChild(mask);
    mask.addEventListener('click', function (e) { if (e.target === mask) mask.classList.remove('on'); });
    mask.addEventListener('change', function (e) { if (e.target.classList.contains('okr-sck') && SYNC_REFRESH_GO) SYNC_REFRESH_GO(); });
    mask.querySelector('.okr-edlg-x').onclick = function () { mask.classList.remove('on'); };
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') mask.classList.remove('on'); });
  }
  function closeSyncDlg() { const m = document.getElementById('okrSyncMask'); if (m) m.classList.remove('on'); }
  function openSyncDlg() {
    if (!EDITS.items.length || !BRIDGE.on) return;
    ensureSyncDlg();
    document.getElementById('okrSyncFbtns').innerHTML = '';
    document.getElementById('okrSyncB').innerHTML = '<div class="okr-sbusy">⏳ 正在 dry-run：读取 CRD 当前值（只读，不写任何数据）…</div>';
    document.getElementById('okrSyncMask').classList.add('on');
    bridgePost('/sync-dry', { edits: EDITS.items, baseSnapshotAt: EDITS.baseAt || (OKR ? (OKR._fetchedAt || '') : '') }, 260000)
      .then(function (j) { renderSyncDry(j); })
      .catch(function (e) {
        document.getElementById('okrSyncB').innerHTML = '<div class="okr-serr">✗ 触发桥请求失败：' + esc(String(e)) +
          '<br>桥可能已退出——刷新页面恢复终端模式（npm run okr-sync）。</div>';
      });
  }
  function renderSyncDry(j) {
    const B = document.getElementById('okrSyncB'), F = document.getElementById('okrSyncFbtns');
    if (!j || !j.json) { /* 桥层失败（4xx/5xx）才整体报错；json.ok=false（逐项 failed）仍渲染表格展示原因 */
      B.innerHTML = '<div class="okr-serr">✗ dry-run 失败：' + esc((j && j.note) || '写通道无输出') + '</div>';
      F.innerHTML = '<button type="button" class="okr-etbtn" id="okrSyncClose">关闭</button>';
      document.getElementById('okrSyncClose').onclick = closeSyncDlg;
      return;
    }
    const rs = j.json.results || [];
    const rows = rs.map(function (r, i) {
      const ck = r.state === 'pending' || r.state === 'conflict';
      return '<tr' + (r.state === 'conflict' ? ' class="cfl"' : '') + '>' +
        '<td style="text-align:center">' + (ck ? '<input type="checkbox" class="okr-sck" data-i="' + i + '" aria-label="确认写入该项"' + (r.state === 'pending' ? ' checked' : '') + '>' : '·') + '</td>' +
        '<td>' + esc(syncTgt(r)) + '</td><td>' + esc(FIELD_T[r.field] || r.field) + '</td>' +
        '<td>' + esc(tr(r.from, 18)) + ' → <b>' + esc(tr(r.to, 26)) + '</b></td>' +
        '<td class="num">' + esc(r.crd == null ? '—' : tr(r.crd, 14)) + '</td>' +
        '<td>' + syncStateTag(r.state) + ((r.note && (r.state === 'conflict' || r.state === 'failed' || r.state === 'kr-missing')) ? '<div class="okr-snote">' + esc(tr(r.note, 80)) + '</div>' : '') + '</td></tr>';
    }).join('');
    B.innerHTML = (j.json.note ? '<div class="okr-snote" style="margin:0 0 8px">' + esc(j.json.note) + '</div>' : '') +
      '<table class="okr-stbl"><thead><tr><th></th><th>目标</th><th>字段</th><th>导出原值 → 新值</th><th>CRD 当前</th><th>状态</th></tr></thead><tbody>' +
      (rows || '<tr><td colspan="6" class="dim" style="text-align:center;padding:16px">没有可同步的编辑项</td></tr>') + '</tbody></table>';
    F.innerHTML = '<button type="button" class="okr-etbtn" id="okrSyncClose">关闭</button> ' +
      '<button type="button" class="okr-etbtn primary" id="okrSyncGo"></button>';
    document.getElementById('okrSyncClose').onclick = closeSyncDlg;
    function sel() {
      return Array.prototype.filter.call(document.querySelectorAll('#okrSyncB .okr-sck'), function (c) { return c.checked; })
        .map(function (c) { return rs[+c.dataset.i]; });
    }
    function refreshGo() {
      const chosen = sel(), btn = document.getElementById('okrSyncGo');
      const cfl = chosen.filter(function (r) { return r.state === 'conflict'; });
      btn.disabled = !chosen.length;
      btn.textContent = chosen.length ? ('确认写入 ' + chosen.length + ' 项到 CRD' + (cfl.length ? '（含 ' + cfl.length + ' 项冲突覆盖）' : '')) : '勾选要写入的项';
    }
    SYNC_REFRESH_GO = refreshGo;
    document.getElementById('okrSyncGo').onclick = function () {
      const chosen = sel();
      if (!chosen.length) return;
      const cfl = chosen.filter(function (r) { return r.state === 'conflict'; });
      if (!confirm('将把勾选的 ' + chosen.length + ' 项 PUT 到 CRD（objective/user/update）' + (cfl.length ? '，其中 ' + cfl.length + ' 项会覆盖他人已改的值' : '') + '。\nokr_write.py 写前还会按 CRD 实时值再校验一遍。继续？')) return;
      const btn = this;
      const cks = document.querySelectorAll('#okrSyncB .okr-sck');
      Array.prototype.forEach.call(cks, function (c) { c.disabled = true; });
      setBusy(btn, true, '写入中…');
      bridgePost('/sync-confirm', {
        items: chosen.map(function (r) { return { kind: r.kind, oId: r.oId, krId: r.krId, field: r.field, from: r.from, to: r.to }; }),
        acceptConflicts: cfl.length > 0,
        baseSnapshotAt: EDITS.baseAt || ''
      }, 260000).then(function (j2) { renderSyncRes(j2); }).catch(function (e) {
        setBusy(btn, false);
        Array.prototype.forEach.call(cks, function (c) { c.disabled = false; });
        alert('触发桥请求失败：' + e + '（确认文件已保留在 data/okr_edits.confirm.json，可终端重试）');
      });
    };
    refreshGo();
  }
  function renderSyncRes(j) {
    const B = document.getElementById('okrSyncB'), F = document.getElementById('okrSyncFbtns');
    if (!j || !j.json) {
      B.innerHTML = '<div class="okr-serr">✗ 写入异常：' + esc((j && j.note) || '写通道无输出') + '</div>' +
        '<div class="okr-snote">确认文件保留在 data/okr_edits.confirm.json，可终端运行 npm run okr-sync 重试。</div>';
      F.innerHTML = '<button type="button" class="okr-etbtn" id="okrSyncClose">关闭</button>';
      document.getElementById('okrSyncClose').onclick = closeSyncDlg;
      return;
    }
    const rs = j.json.results || [];
    const written = rs.filter(function (r) { return r.state === 'written'; });
    const failed = rs.filter(function (r) { return r.state === 'failed'; });
    const rows = rs.map(function (r) {
      return '<tr><td>' + esc(syncTgt(r)) + '</td><td>' + esc(FIELD_T[r.field] || r.field) + '</td>' +
        '<td>' + esc(tr(r.from, 18)) + ' → <b>' + esc(tr(r.to, 26)) + '</b></td><td>' + syncStateTag(r.state) +
        (r.note && r.state === 'failed' ? '<div class="okr-snote">' + esc(tr(r.note, 90)) + '</div>' : '') + '</td></tr>';
    }).join('');
    B.innerHTML = '<div class="okr-sres">' + (written.length ? '✓ 已写入 ' + written.length + ' 项' : '') +
      (failed.length ? (written.length ? ' · ' : '') + '✗ ' + failed.length + ' 项失败' : '') +
      (!written.length && !failed.length ? '没有项被写入' : '') + '</div>' +
      '<table class="okr-stbl"><thead><tr><th>目标</th><th>字段</th><th>原值 → 新值</th><th>结果</th></tr></thead><tbody>' + rows + '</tbody></table>' +
      (written.length ? '<div class="okr-snote">重新拉取数据后，已写入的编辑项会标记「已同步」并可一键清除编辑层。</div>' : '');
    F.innerHTML = '<button type="button" class="okr-etbtn" id="okrSyncClose">关闭</button>' +
      (written.length ? ' <button type="button" class="okr-etbtn primary" id="okrSyncRfr">↻ 重新拉取并刷新页面</button>' : '');
    document.getElementById('okrSyncClose').onclick = closeSyncDlg;
    const rf = document.getElementById('okrSyncRfr');
    if (rf) rf.onclick = function () { trigRefresh(rf); };
  }

  /* ---------------- ⇪ 述职进展一键回填（桥 POST /okr-progress · okr-public MCP OAuth） ----------------
   * assets/models/okr-progress-model.js 把 mount.evidence 聚合成 O 进展草稿＋KR 状态建议；
   * 弹层逐项勾选（勾选 = 逐项人工确认红线）后写入 CRD 进展记录。
   * CRD 端每次写入即新增记录（无幂等），会话内写入过则提示防重。 */
  const PROG = window.OW_OKR_PROG || null;
  let PROG_DRAFT = null;   /* buildDrafts 产物（弹层打开时重建） */
  let PROG_AUTH = 'checking';
  let PROG_LAST = null;    /* {at, n}：本页会话内上次写入（防重提示） */
  let PROG_GO = null;      /* 勾选变化 → 刷新确认按钮文案（change 委托只挂一次，经此指向最新闭包） */
  function progHasEvidence() { return !!(OKR && ((OKR.mount || {}).evidence || []).length); }

  function ensureProgDlg() {
    if (document.getElementById('okrProgMask')) return;
    const mask = document.createElement('div');
    mask.className = 'okr-emask'; mask.id = 'okrProgMask';
    mask.innerHTML = '<div class="okr-edlg okr-sdlg okr-pdlg" role="dialog" aria-modal="true" aria-label="述职进展回填 CRD" style="max-width:840px">' +
      '<div class="okr-edlg-h"><b>⇪ 述职进展回填 CRD</b><button type="button" class="okr-edlg-x" aria-label="关闭">✕</button></div>' +
      '<div class="okr-edlg-b" id="okrProgB"></div>' +
      '<div class="okr-edlg-f"><span>' + S.tipIcon('左侧勾选 = 逐项人工确认；进展文本可编辑。KR 状态仅映射述职自评判定（全部达成→已完成·进度100，含风险→风险态），不推算百分比。写入通道：okr-public MCP（OAuth）', '回填说明') + '</span><span id="okrProgFbtns"></span></div></div>';
    document.body.appendChild(mask);
    mask.addEventListener('click', function (e) { if (e.target === mask) mask.classList.remove('on'); });
    mask.addEventListener('change', function (e) {
      if ((e.target.classList.contains('okr-pck') || e.target.classList.contains('okr-pkck')) && PROG_GO) PROG_GO();
    });
    mask.querySelector('.okr-edlg-x').onclick = function () { mask.classList.remove('on'); };
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') mask.classList.remove('on'); });
  }
  function closeProgDlg() { const m = document.getElementById('okrProgMask'); if (m) m.classList.remove('on'); }
  function fmtHm(ts) { const d = new Date(ts), p = function (n) { return String(n).padStart(2, '0'); }; return p(d.getHours()) + ':' + p(d.getMinutes()); }

  function openProgDlg() {
    if (!BRIDGE.on) return;
    if (!PROG) return;
    const D = PROG.buildDrafts(OKR);
    if (!D.items.length && !D.krSug.length) {
      alert('述职挂载证据为空：先在 tools/okr_mount.json 配置「章节 → O/KR」映射，等自动更新跑过一轮（或在数据源页立即更新 OKR），再回来回填。');
      return;
    }
    PROG_DRAFT = D;
    ensureProgDlg();
    document.getElementById('okrProgFbtns').innerHTML = '';
    renderProgBody('checking');
    document.getElementById('okrProgMask').classList.add('on');
    S.bridge.get('/live/auth?server=okr-public', 20000).then(function (j) {
      renderProgBody(j && j.authorized ? 'ok' : 'need');
    }).catch(function () { renderProgBody('need'); });
  }

  /* 弹层主体：授权条（可「去授权」）＋ 防重提示 ＋ O 进展草稿（可编辑）＋ KR 状态建议表 */
  function renderProgBody(authState) {
    PROG_AUTH = authState;
    const B = document.getElementById('okrProgB'), F = document.getElementById('okrProgFbtns');
    const D = PROG_DRAFT;
    if (!B || !D) return;
    let h = '';
    if (authState === 'checking') {
      h += '<div class="okr-sbusy">⏳ 正在检查 okr-public OAuth 授权状态…</div>';
    } else if (authState !== 'ok') {
      h += '<div class="okr-pauth">⚠ okr-public 尚未授权——写入进展需先完成一次性浏览器 OAuth。<button type="button" class="okr-etbtn" id="okrProgAuth">去授权</button></div>';
    }
    if (PROG_LAST) {
      h += '<div class="okr-pauth note">ℹ 本页会话内已于 ' + esc(PROG_LAST.at) + ' 写入 ' + PROG_LAST.n + ' 项：CRD 每次写入即新增进展记录，重复回填会产生重复。</div>';
    }
    h += '<div class="okr-psec">O 级进展记录 <span class="dim">addProgress · 每条勾选项写入一条新记录（文本可编辑）</span></div>';
    h += D.items.map(function (it, i) {
      return '<div class="okr-pitem">' +
        '<label class="okr-pitem-h"><input type="checkbox" class="okr-pck" data-i="' + i + '" checked> ' +
        '<span class="tag blue">' + esc(it.oIdx) + '</span> ' + esc(it.title || '（未填写标题）') +
        ' <span class="dim" style="font-weight:400">· ' + it.evCount + ' 条证据</span></label>' +
        '<textarea class="okr-ptxt" rows="6" data-i="' + i + '" aria-label="' + esc(it.oIdx) + ' 进展内容（可编辑）">' + esc(it.desc) + '</textarea></div>';
    }).join('');
    if (D.krSug.length) {
      h += '<div class="okr-psec">KR 状态建议 <span class="dim">updateKrProgress · 仅映射述职自评判定，不推算百分比</span></div>' +
        '<table class="okr-stbl"><thead><tr><th></th><th>目标</th><th>判定依据</th><th class="num">当前</th><th>建议</th></tr></thead><tbody>' +
        D.krSug.map(function (s, i) {
          const cur = s.cur.statusLabel + (s.cur.progress != null && s.cur.progress !== '' ? ' · ' + esc(String(s.cur.progress)) + '%' : '');
          return '<tr' + (s.already ? ' style="opacity:.55"' : '') + '>' +
            '<td style="text-align:center">' + (s.already ? '·' : '<input type="checkbox" class="okr-pkck" data-i="' + i + '" checked aria-label="确认更新该 KR 状态">') + '</td>' +
            '<td><b>' + esc(s.oIdx) + ' · ' + esc(s.krIdx) + '</b><div class="okr-snote">' + esc(tr(s.title, 44)) + '</div></td>' +
            '<td class="dim">' + esc(s.verdicts.join('、')) + '</td>' +
            '<td class="num">' + esc(cur) + '</td>' +
            '<td>' + (s.already ? '<span class="tag tbd">一致·无需写</span>' : '<span class="tag ' + (s.sug.status === 5 ? 'green' : 'amber') + '">' + esc(s.sug.label) + '</span>') + '</td></tr>';
        }).join('') + '</tbody></table>';
    }
    B.innerHTML = h;
    F.innerHTML = '<button type="button" class="okr-etbtn" id="okrProgClose">关闭</button> ' +
      '<button type="button" class="okr-etbtn primary" id="okrProgGo"></button>';
    document.getElementById('okrProgClose').onclick = closeProgDlg;
    const ab = document.getElementById('okrProgAuth');
    if (ab) ab.onclick = function () {
      setBusy(ab, true, '浏览器授权中…');
      S.loadLive().then(function () { return S.live.authorize('okr-public'); }).then(function (j) {
        setBusy(ab, false);
        if (j && j.ok) renderProgBody('ok');
        else alert('授权未完成：' + ((j && j.note) || '未知原因'));
      }).catch(function (e) { setBusy(ab, false); alert('授权请求失败：' + e); });
    };
    const go = document.getElementById('okrProgGo');
    go.disabled = true;
    go.onclick = function () { progGo(go); };
    PROG_GO = function () { refreshProgGo(); };
    refreshProgGo();
  }

  function progChosen() {
    const D = PROG_DRAFT;
    if (!D) return { prog: [], krN: 0 };
    const prog = [], krBy = {};
    Array.prototype.forEach.call(document.querySelectorAll('#okrProgB .okr-pck'), function (c) {
      if (!c.checked) return;
      const it = D.items[+c.dataset.i];
      const ta = document.querySelector('#okrProgB .okr-ptxt[data-i="' + c.dataset.i + '"]');
      const desc = ta ? String(ta.value).trim() : it.desc;
      if (it && desc) prog.push({ oId: it.oId, description: desc });
    });
    Array.prototype.forEach.call(document.querySelectorAll('#okrProgB .okr-pkck'), function (c) {
      if (!c.checked) return;
      const s = D.krSug[+c.dataset.i];
      if (!s) return;
      const g = krBy[s.oId] = krBy[s.oId] || { oId: s.oId, krs: [] };
      const item = { krId: s.krId };
      if (s.sug.progress != null) item.progress = s.sug.progress;
      if (s.sug.status != null) item.status = s.sug.status;
      g.krs.push(item);
    });
    const krN = Object.keys(krBy).reduce(function (a, k) { return a + krBy[k].krs.length; }, 0);
    return { prog: prog, krBy: krBy, krN: krN };
  }
  function refreshProgGo() {
    const btn = document.getElementById('okrProgGo');
    if (!btn) return;
    const c = progChosen();
    const total = c.prog.length + c.krN;
    btn.disabled = !total || PROG_AUTH !== 'ok';
    btn.textContent = PROG_AUTH !== 'ok' ? '待授权后可写入' : (total ? '确认写入 ' + total + ' 项到 CRD' : '勾选要写入的项');
  }
  function progGo(btn) {
    const c = progChosen();
    const krUpdates = Object.keys(c.krBy || {}).map(function (k) { return c.krBy[k]; });
    const total = c.prog.length + c.krN;
    if (!total || !PROG_DRAFT) return;
    if (!confirm('将写入 CRD：' + c.prog.length + ' 条 O 进展记录（每次写入即新增，重复执行会产生重复记录）' +
      (c.krN ? ' ＋ ' + c.krN + ' 项 KR 状态更新' : '') + '。\n通道：okr-public MCP（OAuth）· 完成后建议重新拉取数据。继续？')) return;
    const inputs = document.querySelectorAll('#okrProgB input, #okrProgB textarea');
    Array.prototype.forEach.call(inputs, function (x) { x.disabled = true; });
    setBusy(btn, true, '写入中…');
    bridgePost('/okr-progress', { progress: c.prog, krUpdates: krUpdates }, 600000)
      .then(function (j) { renderProgRes(j); })
      .catch(function (e) {
        setBusy(btn, false);
        Array.prototype.forEach.call(inputs, function (x) { x.disabled = false; });
        alert('触发桥请求失败：' + e + '（桥可能已退出，刷新页面恢复）');
      });
  }
  function progTgt(r) {
    const D = PROG_DRAFT;
    if (!D) return (r.oId || '').slice(-4);
    if (r.kind === 'progress') {
      const it = D.items.filter(function (x) { return x.oId === r.oId; })[0];
      return (it ? it.oIdx : 'O?' ) + '（O 进展）';
    }
    const s = D.krSug.filter(function (x) { return x.krId === r.krId; })[0];
    return s ? s.oIdx + ' · ' + s.krIdx : (r.oId || '').slice(-4) + '·' + (r.krId || '').slice(-4);
  }
  function renderProgRes(j) {
    const B = document.getElementById('okrProgB'), F = document.getElementById('okrProgFbtns');
    if (!B || !PROG_DRAFT) return;
    if (!j || !j.ok) {
      B.innerHTML = '<div class="okr-serr">✗ 写入未完成：' + esc((j && j.note) || '未知错误') + '</div>' +
        (j && j.code === 'need_auth' ? '<div class="okr-snote">okr-public 授权已失效：关闭后重新打开回填弹层，点「去授权」续期。</div>' : '');
      F.innerHTML = '<button type="button" class="okr-etbtn" id="okrProgClose">关闭</button>';
      document.getElementById('okrProgClose').onclick = closeProgDlg;
      return;
    }
    const rs = j.results || [];
    const written = rs.filter(function (r) { return r.state === 'written'; });
    const failed = rs.filter(function (r) { return r.state === 'failed'; });
    if (written.length) PROG_LAST = { at: fmtHm(Date.now()), n: written.length };
    const rows = rs.map(function (r) {
      const s = PROG_DRAFT.krSug.filter(function (x) { return x.krId === r.krId; })[0];
      const chg = r.kind === 'kr' && s ? (s.sug.label + '（当前 ' + s.cur.statusLabel + '）') : '进展记录（新增）';
      return '<tr><td>' + esc(progTgt(r)) + '</td><td>' + esc(chg) + '</td>' +
        '<td>' + (r.state === 'written' ? '<span class="tag green">已写入</span>' : '<span class="tag" style="background:#fdecef;color:#e11d48">失败</span>') +
        (r.note && r.state === 'failed' ? '<div class="okr-snote">' + esc(tr(r.note, 90)) + '</div>' : '') + '</td></tr>';
    }).join('');
    B.innerHTML = '<div class="okr-sres">' + (written.length ? '✓ 已写入 ' + written.length + ' 项' : '') +
      (failed.length ? (written.length ? ' · ' : '') + '✗ ' + failed.length + ' 项失败' : '') +
      (!written.length && !failed.length ? '没有项被写入' : '') + '</div>' +
      '<table class="okr-stbl"><thead><tr><th>目标</th><th>变更</th><th>结果</th></tr></thead><tbody>' + rows + '</tbody></table>' +
      (written.length ? '<div class="okr-snote">CRD 进展记录已更新——重新拉取数据后，各 O 的「CRD 内进展记录」计数即体现本次回填。</div>' : '');
    F.innerHTML = '<button type="button" class="okr-etbtn" id="okrProgClose">关闭</button>' +
      (written.length ? ' <button type="button" class="okr-etbtn primary" id="okrProgRfr">↻ 重新拉取并刷新页面</button>' : '');
    document.getElementById('okrProgClose').onclick = closeProgDlg;
    const rf = document.getElementById('okrProgRfr');
    if (rf) rf.onclick = function () { trigRefresh(rf); };
  }

  /* 工具条右簇（okrHead 内，与 okrBar 芯片同一行）：打开 CRD / 刷新 / 编辑开关 ＋ 上下文按钮 */
  function renderEditBar() {
    const el = document.getElementById('okrEditBar');
    if (!el) return;
    if (!OKR || !S.cap('okr')) { el.innerHTML = ''; el.style.display = 'none'; return; }
    el.style.display = '';
    const st = syncStats();
    const editing = document.body.classList.contains('okr-edit');
    const SUG = window.__OKR_SUGGEST__ || null;
    const sugN = SUG && SUG.status === 'ok' ? (SUG.suggestions || []).length : 0;
    const hasProg = progHasEvidence() && BRIDGE.on && !!PROG;
    const src = OKR.source || {};
    let h = '<div class="okr-ebar">';
    if (st.total) {
      const liveBase = LIVE && (LIVE_VIA === 'live' || LIVE_VIA === 'cache' || LIVE_VIA === 'stale');
      h += '<span class="okr-ebinfo" title="' + esc('✎ 本地编辑 ' + st.total + ' 项'
        + (st.pending ? ' · 待同步 ' + st.pending : '')
        + (st.synced ? ' · 已同步 ' + st.synced : '')
        + (st.gone ? ' · ⚠ ' + st.gone + ' 项目标已不在' + (liveBase ? ' CRD' : '本地数据') : '')
        + ' · 对账基线：' + (liveBase ? '实时 CRD' : '本地数据')) + '">✎ ' + st.total + ' 项'
        + (st.pending ? ' · 待同步 ' + st.pending : ' · 已同步') + (st.gone ? ' · ⚠' + st.gone : '') + '</span>';
    } else if (editing) {
      h += '<span class="okr-ebinfo" title="点击 O / KR 标题旁 ✎ 修改标题、描述、权重与数值目标（只存本机，导出确认后才回写 CRD）">编辑中：点 ✎ 修改（仅存本机）</span>';
    }
    h += '<a class="okr-lnk" href="' + esc(S.safeUrl(src.myOkrUrl || src.base || '#')) + '" target="_blank" rel="noopener" title="打开 CRD 目标管理">打开 CRD ↗</a>';
    h += '<button type="button" class="rfr" id="okrRfr" title="本地服务未运行，无法在页面内更新数据">↻ 刷新</button>';
    h += '<button type="button" class="rfr' + (editing ? ' on' : '') + '" id="okrEditEnter" title="本地编辑 O/KR（存本机浏览器，导出后 npm run okr-sync 人工确认回写 CRD）">' + (editing ? '✓ 退出编辑' : '✎ 编辑') + '</button>';
    if (hasProg) h += '<button type="button" class="okr-etbtn" id="okrProgBtn" title="述职证据 → O 进展记录（可编辑）＋ KR 状态建议；弹层勾选确认后经 okr-public MCP（OAuth）写入 CRD 进展">⇪ 回填 CRD</button>';
    if (st.total) {
      h += '<button type="button" class="okr-etbtn" id="okrExport" title="下载 okr_edits.json，放入项目 data/ 后运行 npm run okr-sync">⇩ 导出 (' + st.total + ')</button>';
      if (st.pending && BRIDGE.on) h += '<button type="button" class="okr-etbtn primary" id="okrSyncBtn" title="经本地触发桥：dry-run 差异 → 页面勾选确认 → 回写 CRD">⇪ 同步到 CRD</button>';
      if (!st.pending) h += '<button type="button" class="okr-etbtn" id="okrClear">清除编辑层</button>';
    }
    if (sugN) h += '<button type="button" class="okr-etbtn sug" id="okrSugJump" title="查看 AI 辅助建议">✦ AI 建议 ' + sugN + '</button>';
    h += '</div>';
    el.innerHTML = h;
    const rfr = document.getElementById('okrRfr');
    if (rfr) rfr.onclick = function () {
      if (BRIDGE.on) { trigRefresh(rfr); return; }
      /* 本地服务离线：不再弹 alert 教人敲终端命令，改为顶栏常驻灰条（含可复制的修复命令） */
      S.fresh.offlineBar(true);
    };
    const tgl = document.getElementById('okrEditEnter');
    if (tgl) tgl.onclick = function () { document.body.classList.toggle('okr-edit'); renderEditBar(); };
    const pb = document.getElementById('okrProgBtn');
    if (pb) pb.onclick = function () { openProgDlg(); };
    const ex = document.getElementById('okrExport');
    if (ex) ex.onclick = exportEdits;
    const sb = document.getElementById('okrSyncBtn');
    if (sb) sb.onclick = function () { openSyncDlg(); };
    const cl = document.getElementById('okrClear');
    if (cl) cl.onclick = clearEdits;
    const jp = document.getElementById('okrSugJump');
    if (jp) jp.onclick = function () { SUG_OPEN = true; renderSuggest(); const p = document.getElementById('okrSuggest'); if (p) p.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  }

  /* 编辑弹层（O：标题/描述/权重；KR：标题/权重/数值目标） */
  let EDLG_CTX = null;
  function closeEdlg() {
    const m = document.getElementById('okrEdlgMask');
    if (m) m.classList.remove('on');
    EDLG_CTX = null;
  }
  function ensureEdlg() {
    if (document.getElementById('okrEdlgMask')) return;
    const mask = document.createElement('div');
    mask.className = 'okr-emask'; mask.id = 'okrEdlgMask';
    mask.innerHTML = '<div class="okr-edlg" role="dialog" aria-modal="true">' +
      '<div class="okr-edlg-h"><b id="okrEdlgT">编辑</b><button type="button" class="okr-edlg-x" aria-label="关闭">✕</button></div>' +
      '<div class="okr-edlg-b" id="okrEdlgB"></div>' +
      '<div class="okr-edlg-f"><span>' + S.tipIcon('保存只进本地编辑层（本机浏览器）；导出并经 npm run okr-sync 人工确认后才回写 CRD', '保存说明') + '</span>' +
      '<span><button type="button" class="okr-etbtn" id="okrEdlgCancel">取消</button> <button type="button" class="okr-etbtn primary" id="okrEdlgSave">保存</button></span></div></div>';
    document.body.appendChild(mask);
    mask.addEventListener('click', function (e) { if (e.target === mask) closeEdlg(); });
    mask.querySelector('.okr-edlg-x').onclick = closeEdlg;
    document.getElementById('okrEdlgCancel').onclick = closeEdlg;
    document.getElementById('okrEdlgSave').onclick = function () { saveEdlg(); };
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeEdlg(); });
  }
  function openEdlg(o, k) {
    ensureEdlg();
    EDLG_CTX = { o: o, k: k };
    const ind = k ? (k.indicator || null) : null;
    const hasInd = !!(ind && (ind.krId || ind.targetValue != null));
    document.getElementById('okrEdlgT').textContent = (o.idx || 'O') + (k ? ' · ' + (k.idx || 'KR') : '') + ' · 本地编辑';
    const fld = function (id, label, val, ph, type) {
      const v = esc(val == null ? '' : val);
      return '<label class="okr-efld"><span>' + label + '</span>' + (type === 'area'
        ? '<textarea id="' + id + '" rows="3" placeholder="' + esc(ph || '') + '">' + v + '</textarea>'
        : '<input id="' + id + '" type="' + (type === 'number' ? 'number' : 'text') + '" value="' + v + '" placeholder="' + esc(ph || '') + '">') + '</label>';
    };
    let h = '';
    if (!k) {
      h += fld('okrEfTitle', 'O 标题', effVal(o.id, null, 'title', o.title), '结果导向、可量化', 'text');
      h += fld('okrEfDesc', 'O 描述', effVal(o.id, null, 'desc', o.desc), '路径与口径一句话', 'area');
      h += fld('okrEfWeight', '权重（CRD 各自口径，不可相加）', effVal(o.id, null, 'weight', o.weight), '如 100', 'number');
    } else {
      h += fld('okrEfTitle', 'KR 标题', effVal(o.id, k.id, 'title', k.title), '关键结果描述', 'area');
      h += fld('okrEfWeight', '权重', effVal(o.id, k.id, 'weight', k.weight), '如 16', 'number');
      h += hasInd
        ? fld('okrEfTv', '数值目标（krNumIndex）', effVal(o.id, k.id, 'targetValue', ind.targetValue), '如 7.4') +
          fld('okrEfUnit', '单位', effVal(o.id, k.id, 'unit', ind.unit), '如 亿')
        : '<div class="okr-ehint">该 KR 无数值指标（krNumIndex）：目标值需先在 CRD 端创建指标后，数据更新才可本地编辑。</div>';
    }
    document.getElementById('okrEdlgB').innerHTML = h;
    document.getElementById('okrEdlgMask').classList.add('on');
    const first = document.getElementById('okrEfTitle');
    if (first) first.focus();
  }
  function saveEdlg() {
    if (!EDLG_CTX) return;
    const o = EDLG_CTX.o, k = EDLG_CTX.k;
    const gv = function (id) { const el = document.getElementById(id); return el ? String(el.value).trim() : ''; };
    if (!k) {
      setEdit(o.id, null, 'title', o.title, gv('okrEfTitle'));
      setEdit(o.id, null, 'desc', o.desc, gv('okrEfDesc'));
      setEdit(o.id, null, 'weight', o.weight, gv('okrEfWeight'));
    } else {
      setEdit(o.id, k.id, 'title', k.title, gv('okrEfTitle'));
      setEdit(o.id, k.id, 'weight', k.weight, gv('okrEfWeight'));
      if (document.getElementById('okrEfTv')) {
        setEdit(o.id, k.id, 'targetValue', (k.indicator || {}).targetValue, gv('okrEfTv'));
        setEdit(o.id, k.id, 'unit', (k.indicator || {}).unit, gv('okrEfUnit'));
      }
    }
    closeEdlg();
  }

  /* AI 辅助建议面板（data/okr_suggest.js，npm run okr-ai 生成；采纳 = 写入编辑层）
   * 默认收起为单行标题条（SUG_OPEN 为会话内展开态），点击展开卡片列表 */
  const FIELD_T = { title: '标题', desc: '描述', weight: '权重', targetValue: '目标值', unit: '单位' };
  let SUG_OPEN = false;
  function renderSuggest() {
    const el = document.getElementById('okrSuggest');
    if (!el) return;
    if (!S.cap('okrAi')) { el.innerHTML = ''; el.style.display = 'none'; return; }
    const SUG = window.__OKR_SUGGEST__ || null;
    if (!SUG) { el.innerHTML = ''; el.style.display = 'none'; return; }
    const list = SUG.suggestions || [];
    if (SUG.status !== 'ok') {
      el.style.display = '';
      el.innerHTML = '<div class="okr-sugbar ' + (SUG.status === 'unconfigured' ? 'amber' : '') + '">✦ AI 辅助建议：' + esc(SUG.note || SUG.status) + '</div>' +
        (BRIDGE.on ? '<div class="okr-sugact"><button type="button" class="okr-etbtn" id="okrSugGen" title="经本地触发桥运行 npm run okr-ai（LLM 花费，人工触发）">⟳ 生成建议（LLM）</button></div>' : '');
      const g = document.getElementById('okrSugGen');
      if (g) g.onclick = function () { trigOkAi(g); };
      return;
    }
    if (!list.length) { el.innerHTML = ''; el.style.display = 'none'; return; }
    el.style.display = '';
    const adoptedN = list.filter(function (s) {
      const e = editFor(s.oId, s.krId, s.field);
      return !!e && String(e.to) === String(s.suggested);
    }).length;
    el.innerHTML = '<div class="okr-sugbar2">' +
        '<button type="button" class="okr-sug-tgl" id="okrSugTgl" aria-expanded="' + (SUG_OPEN ? 'true' : 'false') + '" aria-controls="okrSugList">' +
          '<span aria-hidden="true">' + (SUG_OPEN ? '▾' : '▸') + '</span>✦ AI 辅助建议<span class="qcnt">' + list.length + '</span>' +
          (adoptedN ? '<span class="tag green">已采纳 ' + adoptedN + '</span>' : '') + '</button>' +
        '<span class="meta">' + esc(SUG.generatedAt || '—') + (SUG.model ? ' · ' + esc(SUG.model) : '') + '</span>' +
        S.tipIcon((SUG.model || '') + ' · 生成于 ' + (SUG.generatedAt || '—') + ' · 建议不落库：逐条「采纳」进本地编辑层，导出确认后才回写 CRD', 'AI 辅助建议说明') +
        (BRIDGE.on ? '<button type="button" class="okr-etbtn" id="okrSugGen" title="经本地触发桥重新运行 npm run okr-ai">⟳ 重新生成</button>' : '') +
      '</div>' +
      '<div class="okr-suglist" id="okrSugList" style="' + (SUG_OPEN ? '' : 'display:none') + '">' + list.map(function (s, i) {
        const e = editFor(s.oId, s.krId, s.field);
        const adopted = !!e && String(e.to) === String(s.suggested);
        return '<div class="okr-sug' + (adopted ? ' adopted' : '') + '">' +
          '<div class="okr-sug-h"><span class="tag blue">' + esc(s.target === 'o' ? s.oIdx : s.oIdx + ' · ' + s.krIdx) + '</span>' +
          '<span class="okr-sug-f">' + esc(FIELD_T[s.field] || s.field) + '</span>' +
          (adopted ? '<span class="tag green">已采纳</span>' : '<button type="button" class="chip okr-adopt" data-si="' + i + '">采纳</button>') + '</div>' +
          '<div class="okr-sug-diff"><span class="cur">' + esc(s.current === '' || s.current == null ? '（空）' : tr(s.current, 110)) + '</span><span class="arr">→</span><span class="new">' + esc(tr(s.suggested, 140)) + '</span></div>' +
          (s.reason ? '<div class="okr-sug-r">' + esc(s.reason) + '</div>' : '') +
          '</div>';
      }).join('') + '</div>';
    const tgl = document.getElementById('okrSugTgl');
    if (tgl) tgl.onclick = function () { SUG_OPEN = !SUG_OPEN; renderSuggest(); };
    const g2 = document.getElementById('okrSugGen');
    if (g2) g2.onclick = function () { trigOkAi(g2); };
  }

  /* 述职章节抽屉：复用客户抽屉外壳（core.js openCust 进入时会复原客户版页脚） */
  function openOkrSec(id) {
    if (!id || !OKR) return;
    const MT = OKR.mount || {}, SECS = MT.sections || [];
    const s = SECS.find(function (x) { return x.id === id; });
    if (!s) return;
    const dr = document.getElementById('cust-drawer');
    const foot = dr.querySelector('.cd-foot');
    document.getElementById('cd-name').textContent = s.title || '—';
    document.getElementById('cd-pool').textContent = s.path || (MT.doc && MT.doc.title) || '述职原文';
    const okr = Array.isArray(s.okr) ? s.okr : [];
    const badges = okr.map(function (x) { return ['blue', x]; }).concat([[s.sub ? 'purple' : null, (s.sub ? '伪标题子章节 · L' : '章节 · L') + s.level]]);
    document.getElementById('cd-badges').innerHTML = badges.map(function (b) { return '<span class="cchip' + (b[0] ? ' ' + b[0] : '') + '" style="pointer-events:auto;cursor:default">' + esc(b[1]) + '</span>'; }).join('');
    const B = [];
    const rel = (MT.evidence || []).filter(function (e) { return e.sec && e.sec.id === id; });
    if (rel.length) {
      B.push('<div class="cd-sec"><h4>挂载判定</h4></div>' + rel.map(function (e) {
        return '<div class="cd-li"><span class="d">' + esc(e.o) + (e.kr ? ' · ' + esc(e.kr) : ' · O 层') + '</span><span class="t">' + verdictTag(e.verdict) + '</span></div>' +
          '<div class="cd-dyn">' + esc(e.claim || '') + '</div>' +
          ((e.nums || []).length ? '<div class="cd-dyn" style="font-size:var(--fs-sub);color:var(--ink-4)">' + e.nums.map(function (n) { return '· ' + esc(n); }).join('<br>') + '</div>' : '') +
          (e.gap ? '<div class="cd-dyn" style="font-size:var(--fs-sub);color:#b45309">口径缺口：' + esc(e.gap) + '</div>' : '');
      }).join(''));
    }
    B.push('<div class="cd-sec"><h4>原文（L' + s.line + '–' + s.end + ' · ' + (s.chars || 0) + ' 字）</h4></div>' +
      (s.text ? '<div class="okr-md">' + okrMd(s.text) + '</div>' : '<div class="cd-dyn" style="color:var(--ink-4)">该章节为纯标题行，正文在其子章节内。</div>'));
    const kids = SECS.filter(function (x) { return x.sub && x.parent && x.parent === s.title; });
    if (kids.length) B.push('<div class="cd-sec"><h4>子章节</h4></div><div style="display:flex;flex-wrap:wrap;gap:6px">' +
      kids.map(function (k) { return '<button class="chip okrsec" type="button" data-sec="' + esc(k.id) + '">' + esc(k.title) + '</button>'; }).join('') + '</div>');
    document.getElementById('cd-body').innerHTML = B.join('');
    if (foot) foot.innerHTML = '来源：CRD · 目标管理（本地数据，取数于 ' + esc(OKR.generatedAt || '—') + '）＋《' + esc((MT.doc && MT.doc.title) || '述职文档') + '》Markdown 原文按行号区间内嵌。CRD 内 progress / jobReview 为空，本页判定为 SA 自评口径，非系统回填值。';
    document.getElementById('cust-mask').classList.add('on');
    dr.classList.add('on');
    dr.setAttribute('aria-hidden', 'false');
    document.getElementById('cd-body').scrollTop = 0;
  }

  function renderOkr() {
    const bar = document.getElementById('okrBar');
    if (!bar) return;
    /* 右上角统一新鲜度：label / 节奏 / 三档阈值全部由 S.fresh（datasource-model FRESH_TTL）给，
     * 页面不再自带 warnMs，避免与后端 stale 监督器各说各话 */
    S.setFresh(OKR
      ? [{ group: 'okr', label: S.fresh.label('okr'), fetchedAt: OKR_AT, hint: ((OKR.source || {}).system || 'CRD 目标管理') + ' · ' + S.fresh.note('okr') }]
      : [{ group: 'okr', label: S.fresh.label('okr'), bad: true, hint: '暂无 OKR 数据 · 本地服务会自动更新' }]);
    const ids = ['okrId', 'okrKpis', 'okrOs', 'okrMap', 'okrGaps'];
    if (!S.cap('okr')) {
      bar.innerHTML = '<div class="st mode off">○ OKR 能力未开通</div>' +
        '<div class="ts">缺少 python3 或 BUC 登录态。终端运行 <code>npm run doctor</code> 查看缺失项与修复指引。</div>';
      ids.forEach(function (i) { const el = document.getElementById(i); if (el) el.innerHTML = ''; });
      const n0 = document.getElementById('okrNote'); if (n0) n0.innerHTML = '';
      const nchip = document.getElementById('okrNoteChip'); if (nchip) nchip.style.display = 'none';
      return;
    }
    if (!OKR) {
      bar.innerHTML = '<div class="st mode off">○ 暂无 OKR 数据</div>' +
        '<div class="ts">本地服务运行后会自动取数；也可到<a href="datasource.html">数据源页</a>立即更新 OKR。</div>';
      ids.forEach(function (i) { const el = document.getElementById(i); if (el) el.innerHTML = ''; });
      const n0 = document.getElementById('okrNote'); if (n0) n0.innerHTML = '';
      const nchip = document.getElementById('okrNoteChip'); if (nchip) nchip.style.display = 'none';
      return;
    }
    const src = OKR.source || {}, u = OKR.user || {}, p = OKR.period || {}, a = OKR.audit || {}, T = OKR.totals || {}, rv = OKR.review || {};
    const MT = OKR.mount || {}, doc = MT.doc || {}, EV = MT.evidence || [], SECS = MT.sections || [];

    /* ① 状态条（本地数据模式：CRD 探活来自 data/data.js 的 syshealth.crd）
     * 只留芯片；长明细进 title，操作按钮由 renderEditBar 统一渲染进同一行工具条 */
    const crd = healthState('crd');
    const crdUnknown = crd.status === 'unknown';
    bar.innerHTML =
      '<div class="st mode off" title="数据取数于 ' + esc(OKR.generatedAt || '—') + ' · ' + esc(src.system || 'CRD') + '；本地服务会自动更新">○ 本地数据</div>' +
      '<div class="st" title="无凭据 HTTP 探活（每轮更新时执行）；302 表示网关可达，登录态需 user-browser-use 访问一次续期：' + esc(crd.detail || '') + '"><span class="d" style="background:' + (crdUnknown ? '#9ca3af' : stColor(crd.status)) + '"></span>CRD 网关 <span class="stt">' + esc(crdUnknown ? '尚未探测' : stText(crd.status)) + '</span></div>' +
      '<div class="st" title="CRD 直连 = 有登录态实拉；缓存重建 = 会话失效时用上次缓存的结果重建"><span class="d" style="background:' + (OKR.mode === 'live' ? '#0f9d58' : '#d97706') + '"></span>取数 <span class="stt">' + (OKR.mode === 'live' ? 'CRD 直连' : 'CRD 缓存重建') + '</span></div>';

    /* ② 身份与周期（部门/职位并一行，超宽省略；完整值在 title） */
    const nick = String(u.nick || u.name || '—').replace(/\(.*?\)/g, '').trim();
    const orgLine = [u.dept, u.job].filter(Boolean).join(' · ');
    document.getElementById('okrId').innerHTML =
      '<div class="av">' + esc(nick.slice(0, 2)) + '</div>' +
      '<div class="who"><div class="nm">' + esc(u.name || '—') + (u.username ? ' <span style="font-weight:600;color:var(--ink-4);font-size:var(--fs-sub)">' + esc(u.username) + '</span>' : '') + (u.deptNo ? ' <span style="color:var(--ink-4);font-size:var(--fs-meta)">· ' + esc(u.deptNo) + '</span>' : '') + '</div>' +
      '<div class="dp" title="' + esc(orgLine) + '">' + esc(orgLine) + '</div></div>' +
      '<div class="per"><div class="pn">' + esc(p.name || '—') + '</div><div class="pd">' + esc(p.duration || '') + '</div></div>' +
      '<div class="per"><div class="pn">' + esc(a.statusLabel || '—') + '</div><div class="pd">审批 ' + esc((a.gmtAudit || '').slice(0, 10) || '—') + ' · 截止 ' + esc((a.deadline || '').slice(0, 10) || '—') + '</div></div>';

    /* ③ 盘面读数条（一行：数值 + 标签，明细进悬浮提示） */
    const kpi = function (n, l, tip, warn) {
      return '<span class="dt-k" tabindex="0" data-tip="' + esc(l + '：' + tip) + '"><b' + (warn ? ' style="color:#d97706"' : '') + '>' + n + '</b>' + l + '</span>';
    };
    const noKr = T.oWithoutKr || [];
    const wTxt = Object.entries(T.weightByO || {}).map(function (kv) { return kv[0] + ' ' + kv[1]; }).join(' / ') || '—';
    document.getElementById('okrKpis').innerHTML =
      kpi(T.oCount != null ? T.oCount : '—', 'CRD 目标（O）', (p.name || '') + ' 年度周期 · 权重 ' + wTxt) +
      kpi(T.krCount != null ? T.krCount : '—', '关键结果（KR）', noKr.length ? noKr.join('、') + ' 未拆 KR' : '全部 O 均已拆 KR', !!noKr.length) +
      kpi(T.mountCount != null ? T.mountCount : '—', '述职挂载证据', doc.lines + ' 行 · ' + doc.headCount + ' 章 ＋ ' + doc.subCount + ' 子章') +
      kpi(T.crdProgressCount != null ? T.crdProgressCount : '—', 'CRD 内进展记录', (rv.crdStatusLabel || '—') + '（CRD 内未发起述职）', true);

    /* ④ O / KR ＋ 逐条挂载证据（编辑层 overlay：标题/描述/权重/数值目标优先显示本地编辑值） */
    const evOf = function (oid, kidx) { return EV.filter(function (e) { return e.o === oid && (kidx ? e.kr === kidx : e.kr == null); }); };
    const wmax = Math.max.apply(null, [100].concat(Object.values(T.weightByO || {}).map(Number).filter(isFinite)));
    document.getElementById('okrOs').innerHTML = (OKR.objectives || []).map(function (o) {
      const krs = o.keyResults || [];
      const oTitle = String(effVal(o.id, null, 'title', o.title)).trim();
      const oDesc = String(effVal(o.id, null, 'desc', o.desc)).trim();
      const oW = effVal(o.id, null, 'weight', o.weight);
      const hasTitle = !!oTitle;
      const align = (o.upAlign || []).map(function (x) { return x && x.name; }).filter(Boolean);
      const metas = ['<span class="tag ' + (o.typeLabel === '关键结果指标' ? 'blue' : 'purple') + '">' + esc(o.typeLabel || o.typeName || '—') + '</span>',
        '<span class="tag tbd">权重 ' + (oW != null && oW !== '' ? esc(oW) : '—') + (String(oW) !== String(o.weight) ? '（原 ' + esc(o.weight != null ? o.weight : '—') + '）' : '') + '</span>',
        '<span class="tag tbd">KR ' + (o.krCount != null ? o.krCount : krs.length) + '</span>'];
      if (align.length) metas.push('<span class="tag amber">↑ 对齐 ' + esc(align.join('、')) + '</span>');
      if (o.downAlignCount) metas.push('<span class="tag tbd">↓ 被对齐 ' + esc(o.downAlignCount) + '</span>');
      const oEvs = evOf(o.idx, null);
      const krHtml = krs.length ? krs.map(function (k) {
        const ind = k.indicator || null;
        const tv = effVal(o.id, k.id, 'targetValue', ind ? ind.targetValue : null);
        const tu = effVal(o.id, k.id, 'unit', ind ? ind.unit : '');
        const kW = effVal(o.id, k.id, 'weight', k.weight);
        const num = (tv != null && tv !== '') ? String(tv) + String(tu || '') : '';
        const evs = evOf(o.idx, k.idx);
        return '<div class="okr-kr"><div class="ki">' + esc(k.idx || 'KR') + '</div>' +
          '<div class="kc2"><div class="kt">' + esc(String(effVal(o.id, k.id, 'title', k.title)) || '—') +
          '<button type="button" class="okr-ebtn" data-eo="' + esc(o.id) + '" data-ek="' + esc(k.id) + '" title="本地编辑 KR（标题/权重/数值目标）">✎</button>' + dirtyMark(o.id, k.id) + '</div>' +
          '<div class="kmeta">' + (k.typeLabel ? '<span class="tag ' + (k.type === 2 ? 'purple' : 'blue') + '">' + esc(k.typeLabel) + '</span>' : '') +
          '<span class="tag tbd">权重 ' + (kW != null && kW !== '' ? esc(kW) : '—') + (String(kW) !== String(k.weight) ? '（原 ' + esc(k.weight != null ? k.weight : '—') + '）' : '') + '</span></div>' +
          (evs.length ? evs.map(okrEv).join('') : '<div class="okr-empty">述职中暂无可对齐该 KR 的证据</div>') +
          '</div><div class="krt"><div class="n">' + (num ? esc(num) : '100%') + '</div><div class="l">' + (num ? 'krNumIndex 数值目标' : '完成度口径 · 无数值指标') + '</div></div></div>';
      }).join('') : '<div class="okr-empty">CRD 侧未拆 KR（<code>keyResults</code> 为空）——S1 进展只能挂在 O 层；建议 S2 在 CRD 补 KR，否则无法在系统内按 KR 记进度。</div>';
      return '<div class="okr-o"><div class="okr-oh"><div class="okr-oi">' + esc(o.idx || 'O') + '</div><div class="okr-oc">' +
        '<div class="okr-ot">' + (hasTitle ? esc(oTitle) : '<span style="color:var(--ink-4)">（CRD 内未填写 O 标题，仅有类型「' + esc(o.displayTitle || o.typeLabel || '') + '」；下方 KR 即其实际内容）</span>') +
        '<button type="button" class="okr-ebtn" data-eo="' + esc(o.id) + '" title="本地编辑 O（标题/描述/权重）">✎</button>' + dirtyMark(o.id, null) + '</div>' +
        (oDesc ? '<div class="okr-odesc">' + esc(oDesc) + '</div>' : '') +
        '<div class="okr-om">' + metas.join('') + '</div>' +
        '<div class="okr-wbar" title="CRD 原值 ' + esc(o.weight) + '（各 O 口径不同，不可相加当 100%）"><i style="width:' + Math.max(2, Math.round((+oW || 0) / wmax * 100)) + '%"></i></div>' +
        '</div></div>' +
        '<div class="okr-krs">' + krHtml + (oEvs.length ? '<div style="padding-top:11px;border-top:1px dashed var(--line);margin-top:11px">' + oEvs.map(okrEv).join('') + '</div>' : '') + '</div></div>';
    }).join('') || '<div class="okr-empty">CRD 未返回目标。</div>';

    /* ⑤ 章节 → O/KR 归属表 */
    document.getElementById('okrMap').innerHTML = SECS.map(function (s) {
      const okr = Array.isArray(s.okr) ? s.okr : [];
      return '<tr' + (s.sub ? ' class="sub"' : '') + ' style="cursor:pointer" data-sec="' + esc(s.id) + '" title="点击读原文">' +
        '<td class="wc">' + (s.sub ? '↳ ' : '') + esc(s.title || '—') + (s.chars ? '' : ' <span class="dim">（纯标题行）</span>') + '</td>' +
        '<td class="dim">' + (okr.length ? esc(okr.join('、')) : '—') + '</td>' +
        '<td class="num">' + (s.chars || 0) + '</td><td class="num dim">L' + s.line + '–' + s.end + '</td>' +
        '<td><button class="chip" type="button" data-sec="' + esc(s.id) + '">读原文</button></td></tr>';
    }).join('') || '<tr><td colspan="5" class="dim" style="text-align:center;padding:20px">无章节索引</td></tr>';

    /* ⑥ 口径缺口 */
    const gaps = EV.filter(function (e) { return e.gap; });
    document.getElementById('okrGaps').innerHTML = gaps.length ? gaps.map(function (e) {
      return '<tr><td><b>' + esc(e.o) + '</b> · ' + esc(e.kr || 'O 层') + '</td><td>' + verdictTag(e.verdict) + '</td>' +
        '<td class="wc">' + esc((e.nums && e.nums[0]) || e.claim || '—') + '</td><td class="wc">' + esc(e.gap) + '</td></tr>';
    }).join('') : '<tr><td colspan="4" class="dim" style="text-align:center;padding:20px">无口径缺口</td></tr>';

    /* ⑦ 说明（纯静态口径） */
    const errKeys = Object.keys(OKR.errors || {});
    document.getElementById('okrNote').innerHTML =
      '<b>为什么不显示完成率</b>：CRD 内 <code>progress</code> 全为 0/null、<code>progressRecords</code> 为空、<code>jobReview</code> 状态 <code>' + esc(rv.crdStatus || 'NONE') + '</code>（' + esc(rv.crdStatusLabel || '—') + '），系统侧没有任何可采信的进度值，本页不做推算。' + esc(rv.note || '') + '<br>' +
      '<b>周期</b>：CRD 的 ' + esc(p.name || '当期财年') + ' 共 ' + ((OKR.periodsFY || []).length) + ' 个周期（年度 / S1 / S2 / 月度），O 与 KR 只维护在年度周期「' + esc(p.name || '—') + '」下，S1 不单独建周期目标——因此 S1 进展只能以述职材料挂载，无法在 CRD 内按半年周期取数。<br>' +
      '<b>取数管线</b>：<code>tools/fetch/fetch_okr.py</code> 用本机 Chrome cookie 直连 ' + esc(src.base || 'CRD') + '，产出 <code>data/okr.json</code> ＋ <code>data/okr.js</code>（由本地服务统一编排，过期自动补）；<code>tcsAuth</code> / <code>_sso_csrftoken_</code> 等凭据经白名单与 sanitize 过滤，不落盘、不进页面。浏览器受 CORS 与登录态限制无法直调内网，故数据必须由本地服务取回后进入页面。<br>' +
      '<b>编辑与同步</b>：本页 ✎ 编辑只存本机（localStorage）并叠加显示；「⇩ 导出待同步」产出 <code>data/okr_edits.json</code>，<code>npm run okr-sync</code> 逐项人工确认后经 <code>tools/sync/okr_write.py</code> 回写 CRD（find → patch → PUT update），成功后重新拉取数据、编辑项自动标记「已同步」。<code>npm run okr-ai</code> 用 LLM 生成改进建议（<code>data/okr_suggest.js</code>），建议仅展示，逐条采纳才进编辑层。本地服务在线时（默认随开机常驻，见 <code>npm run agent:install</code>），「↻ 更新 / ⟳ 生成建议 / ⇪ 同步到 CRD」可在页面直接执行（仅本机回环 + 命令白名单，同步仍在页面内逐项勾选确认）。<br>' +
      '<b>述职进展回填</b>：本地服务在线且有述职挂载证据时，「⇪ 述职回填 CRD」把证据按 O 聚合成进展草稿（claim＋实测数字＋判定＋缺口，文本可编辑、不推算百分比），并给出 KR 状态建议——仅映射述职自评（该 KR 证据全部「达成」→ 进度 100＋已完成；含「风险」→ 风险态），逐项勾选（勾选即人工确认）后经 okr-public MCP（OAuth）写入 CRD 进展记录（addProgress / updateKrProgress）；CRD 每次写入即新增记录，重复回填会产生重复，写入后重新拉取数据即可见。<br>' +
      '<b>挂载口径</b>：《' + esc(doc.title || '—') + '》' + doc.lines + ' 行 / ' + doc.chars + ' 字，' + doc.headCount + ' 个真实标题 ＋ ' + doc.subCount + ' 个加粗伪标题子章节，共 ' + T.mountCount + ' 条证据全部命中真实章节区间（<code>secMissing</code> 0' + (errKeys.length ? '；errors：' + esc(errKeys.join('、')) : '') + '）。章节正文按行号区间内嵌进本地数据，点击即读，无需打开本地文件。<br>' +
      '<b>判定口径</b>：达成 / 部分达成 / 推进中 / 风险 / 待补口径 / 无数据 为 SA 自评，非 CRD 系统回填值。';
  }

  S.boot(function () {
    S.panelTabs('#okrRoot', { persist: 'okr' });
    renderOkr();
    renderEditBar();
    renderSuggest();
    document.addEventListener('click', function (e) {
      /* 本地编辑按钮（编辑模式下 ✎） */
      const eb = e.target.closest('.okr-ebtn');
      if (eb && document.body.classList.contains('okr-edit')) {
        const o = findO(eb.dataset.eo);
        if (!o) return;
        const k = eb.dataset.ek ? (o.keyResults || []).filter(function (x) { return x.id === eb.dataset.ek; })[0] : null;
        openEdlg(o, k);
        return;
      }
      /* AI 建议采纳：写入本地编辑层（不直接改快照） */
      const ad = e.target.closest('.okr-adopt');
      if (ad) {
        const SUG = window.__OKR_SUGGEST__ || {};
        const s = (SUG.suggestions || [])[+ad.dataset.si];
        if (s) setEdit(s.oId, s.krId, s.field, s.current, s.suggested);
        return;
      }
      /* 「读原文」事件委托：归属表行 / 证据按钮 / 抽屉内子章节按钮 */
      const t = e.target.closest('.okrsec, tr[data-sec], button[data-sec]');
      if (!t) return;
      if (t.tagName === 'TR' && e.target.tagName === 'BUTTON' && !e.target.classList.contains('okrsec')) {
        openOkrSec(e.target.dataset.sec); return; /* 表内按钮：委托目标取按钮自身 */
      }
      openOkrSec(t.dataset.sec);
    });
    /* 本地触发桥探测：在线则把「↻ 刷新」升级为直连执行，并重渲染出「⇪ 同步 / ⟳ 生成建议」入口 */
    bridgePing().then(function () {
      if (!BRIDGE.on) return;
      const rfr = document.getElementById('okrRfr');
      if (rfr) rfr.title = '经本地服务更新 OKR 数据';
      renderEditBar();
      renderSuggest();
      /* T1.2 实时基线：loadLive 动态注入 assets/components/live.js 后挂载（工号取快照 user.openId） */
      S.loadLive().then(function () { mountLiveBar(); });
    });
  });
})();
