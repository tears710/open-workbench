/* ============================================================
 * 消息中心明细页 msgcenter.html —— 铃铛面板「明细管理 →」的落地页（仅在线，桥离线只给启动提示）
 *
 * 三块互不干扰：
 * ①「待回复」（本页顶部）GET /reply/candidates —— 微信 @我未回/单聊未回 + 钉钉未回会话汇成一条收件流，
 *    点开「✦ AI 建议回复」才 POST /reply/suggest 按需生成（本机 QoderCLI，约 15–60s），一键复制 / 换一个 / 忽略。
 *    生成前自动注入客户画像 / 客户组织架构 / 本体找人 / 产品知识库片段（reply/enrich.js，kb 源默认关、设置页开）；
 *    模型建议求助时回 atList，钉钉可勾选随发送真 @（--at-open-dingtalk-ids）。
 *    隐私口径：列表不含消息正文；建议草稿存本机 sqlite（只存结论不存正文），页内 RP.cache 仅作本次会话热缓存；本机模型不可用则整块隐藏、
 *    绝不改走云端。发送口径（2026-10-18 起）：钉钉侧人工确认后 POST /reply/send 直接发出（以本人身份、
 *    保留钉钉「AI 角标」、审计落本机 sqlite）；微信侧没有任何发送通道，只有一键复制 + weixin:// 唤起客户端，
 *    发送这一下始终由人完成。右下角 .lv-dock 角标只在异常或有较紧急项时出现。
 * ②「消息明细」GET /notify/items（全量收件箱 + savedAt/unread）
 *    POST /notify/read {ids|all, read:false 还原未读}
 *    钉钉条目的「打开钉钉」直落阿里钉该会话：深链（数值 cid）由桥按通知 id 现查附加，不写进收件箱；
 *    反查不到才退回站内钉钉页。深链不过 safeUrl（会被打成 #），护栏是 dtConvUrl 的白名单正则。
 *    筛选（端上，全量数据一次拉取）：类型 / 已读状态 / 时间范围 / 关键词，facet 计数
 *    （每维计数在其余维度已应用的基础上算）；加载更多 50 条一页。
 * ③「草稿历史」GET /reply/history —— 本机 sqlite 里生成过的全部建议草稿（只读回看 + 复制）。
 * 同步：标已读/还原后调 S.notify.refresh() 刷新右上角铃铛徽标；SSE 'notify' / 'reply-candidates' 事件防抖重拉。
 * 消息含客户名与会话标题（个人数据），只经回环桥读写，不入快照不入 git。
 * ============================================================ */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc;
  const A = S.atom || null;
  const PAGE = 50;
  /* 类型徽章与顺序的唯一来源在 assets/models/atoms-model.js（收件箱条目原子），页面只做筛选消费 */
  const KIND_T = {};
  (A ? A.MSG_KIND_ORDER : []).forEach(function (k) { KIND_T[k] = A.MSG_KIND[k].t; });
  const KIND_ORDER = (A && A.MSG_KIND_ORDER) || Object.keys(KIND_T);
  const READ_STATES = [['all', '全部'], ['unread', '未读'], ['read', '已读']];
  const TIME_RANGES = [['all', '全部时间'], ['today', '今天'], ['7', '近 7 天'], ['30', '近 30 天']];

  const F = { kind: 'all', read: 'all', time: 'all', q: '', adv: false };
  const ST = { all: [], savedAt: '', unread: 0, total: 0, shown: PAGE, busy: '', mounted: false };
  let REFRESH_T = 0, FLASH_T = 0;

  /* ---------------- 工具 ---------------- */
  function q(id) { return document.getElementById(id); }
  function atMs(it) { const t = Date.parse(String((it && it.at) || '')); return isFinite(t) ? t : 0; }
  /* 同时收 ISO 串与毫秒数：收件箱给 ISO，待回复候选给 ms */
  function fmtAt(v) {
    const t = typeof v === 'number' ? v : Date.parse(String(v || ''));
    if (!isFinite(t) || !t) return '—';
    const d = new Date(t), p = n => (n < 10 ? '0' : '') + n;
    return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function rel(iso) { const r = S.relAgeMs(atMs({ at: iso })); return r.text === '—' ? '' : r.text; }
  function relMs(ms) { const t = Number(ms); if (!isFinite(t) || !t) return ''; const r = S.relAgeMs(t); return r.text === '—' ? '' : r.text; }
  /* 钉钉客户端深链的形状白名单（与 dingtalk.js 的 dingtalkConvUrl、tools/fetch/dingtalk_today.js 的
   * convLinkOf 同口径）：两个面板都靠它决定「打开」是唤起阿里钉会话还是跳站内页。
   * core.js 的 safeUrl 只放行 http(s) 与站内路径，dingtalk: 会被打成 #，所以深链不过 safeUrl——
   * 护栏就是这条正则，不匹配一律退回站内页链接，绝不把未校验的串塞进 href。 */
  function dtConvUrl(link) {
    return /^dingtalk:\/\/dingtalkclient\/page\/(?:conversation|singleconversation)\?[a-z]+=[0-9:]+$/.test(String(link || '')) ? String(link) : '';
  }
  /* 站内兜底页：两页都支持 ?conv=<会话 id> 定位并高亮。
   * 微信页群会话在「群聊」，单聊在「与我有关」；钉钉页固定在「今日活跃会话」。
   * 站内链接一律过 safeUrl；客户端深链不过（会被打成 #），护栏是上面的 dtConvUrl 正则。 */
  function dtPageUrl(it) {
    const conv = String((it && it.convId) || '');
    return S.safeUrl('dingtalk.html' + (conv ? '?conv=' + encodeURIComponent(conv) : '') + '#today');
  }
  function wxPageUrl(it) {
    const conv = String((it && it.convId) || '');
    const hash = it && it.single === true ? '#mine' : (it && it.single === false ? '#ledger' : '');
    return S.safeUrl('wechat.html' + (conv ? '?conv=' + encodeURIComponent(conv) : '') + hash);
  }
  /* 客户端唤起协议（与 atoms-model 的 clientUrl 白名单同口径）：没有会话深链时只能拉起应用 */
  const DT_APP = (A && A.DT_APP_URL) || 'dingtalk://dingtalkclient/action/openapp';
  const WX_APP = (A && A.WX_APP_URL) || 'weixin://';
  /* 直达口径（2026-10-21 用户拍板）：客户端优先、站内兜底。
   * 钉钉有数值 cid 深链就直达客户端会话；没有深链也仍然给「打开钉钉」拉起应用（定位不到具体会话），
   * 站内定位另给一个入口。微信没有公开的「定位到具体聊天」深链，同样只唤起应用 + 站内定位。 */
  function rpJump(it, convUrl) {
    if (it.channel === 'dingtalk') {
      return convUrl
        ? { href: convUrl, label: '打开钉钉', ext: true, title: '在阿里钉客户端打开该会话', fallback: { href: dtPageUrl(it), label: '站内' } }
        : { href: DT_APP, label: '打开钉钉', ext: true, title: '唤起钉钉客户端（未解析到会话深链，不会自动定位到该会话）', fallback: { href: dtPageUrl(it), label: '站内' } };
    }
    return { href: WX_APP, label: '打开微信', ext: true, title: '唤起微信客户端（无法定位到具体聊天，请按会话名查找）', fallback: { href: wxPageUrl(it), label: '站内' } };
  }
  function timeCutoff(v) {
    if (v === 'today') { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); }
    if (v === '7') return Date.now() - 7 * 86400000;
    if (v === '30') return Date.now() - 30 * 86400000;
    return null;
  }
  function pass(it, f) {
    if (f.kind !== 'all' && it.kind !== f.kind) return false;
    if (f.read === 'unread' && it.read) return false;
    if (f.read === 'read' && !it.read) return false;
    const cut = timeCutoff(f.time);
    if (cut != null && atMs(it) < cut) return false;
    if (f.q) {
      const hay = ((it.title || '') + ' ' + (it.summary || '') + ' ' + (it.source || '')).toLowerCase();
      if (hay.indexOf(f.q) < 0) return false;
    }
    return true;
  }
  function facetCount(dim, value) {
    const f = Object.assign({}, F);
    f[dim] = value;
    return ST.all.reduce(function (n, it) { return n + (pass(it, f) ? 1 : 0); }, 0);
  }
  function errNote(e) { return (e && (e.message || String(e))) || '未知错误'; }
  function flash(text, bad) {
    const el = q('mcFlash');
    if (!el) return;
    el.hidden = !text;
    el.innerHTML = text ? (bad ? '<b style="color:#b91c1c">' : '<b>') + esc(text) + '</b>' : '';
    clearTimeout(FLASH_T);
    if (text) FLASH_T = setTimeout(function () { el.hidden = true; }, 6000);
  }

  /* ---------------- 过滤行 ---------------- */
  function segHtml(sel, opts) {
    return opts.map(function (o) {
      return '<button type="button"' + (o.v === sel ? ' class="on"' : '') + ' data-v="' + esc(o.v) + '" aria-pressed="' + (o.v === sel ? 'true' : 'false') + '">'
        + esc(o.t) + (o.n != null ? '<span class="n">' + o.n + '</span>' : '') + '</button>';
    }).join('');
  }
  function renderFilters() {
    q('mcKind').innerHTML = segHtml(F.kind, [{ v: 'all', t: '全部类型', n: facetCount('kind', 'all') }]
      .concat(KIND_ORDER.map(function (k) { return { v: k, t: KIND_T[k], n: facetCount('kind', k) }; })));
    q('mcRead').innerHTML = segHtml(F.read, READ_STATES.map(function (r) { return { v: r[0], t: r[1], n: facetCount('read', r[0]) }; }));
    q('mcTime').innerHTML = segHtml(F.time, TIME_RANGES.map(function (r) { return { v: r[0], t: r[1], n: facetCount('time', r[0]) }; }));
    syncAdv('mcAdv', 'mcAdvTg', F.adv, (F.read !== 'all' ? 1 : 0) + (F.time !== 'all' ? 1 : 0));
  }
  /* 折叠筛选区：「筛选 ▾」默认收起，有生效的次级条件时按钮带计数（同 leads 明细的交互） */
  function syncAdv(boxId, tgId, open, n) {
    const box = q(boxId), tg = q(tgId);
    if (!box || !tg) return;
    box.classList.toggle('on', !!open);
    tg.setAttribute('aria-expanded', open ? 'true' : 'false');
    tg.textContent = open ? '收起 ▴' : (n ? '筛选 ' + n + ' ▾' : '筛选 ▾');
    tg.classList.toggle('active', !!n);
  }

  /* ---------------- 统计条 + 新鲜度 ---------------- */
  function renderStats() {
    q('mcStats').innerHTML =
      '<span class="mc-stat unread"><b>' + ST.unread + '</b>未读</span>'
      + '<span class="mc-stat"><b>' + ST.total + '</b>收件箱</span>'
      + '<span class="mc-stat">已读<b>' + (ST.total - ST.unread) + '</b></span>'
      + '<span class="mc-stat">最近写入<b>' + esc(rel(ST.savedAt) || '—') + '</b></span>';
    if (MC_TABS) MC_TABS.setCount('inbox', ST.unread || null);
    S.setFresh([ST.savedAt
      ? { label: '消息明细 ' + ST.total + ' 条', fetchedAt: ST.savedAt, warnMs: 7 * 86400000, hint: '收件箱 data/notifications/inbox.json · 个人数据不入仓库' }
      : { label: '消息明细', bad: true, hint: '收件箱为空 · 桥运行中，收到消息后自动出现' }]);
  }

  /* ---------------- 列表 ----------------
   * 条目标记与钉钉深链白名单统一走原子组件 SA.atom.msgItem（assets/components/atoms.js）；
   * 页面只保留筛选 / 已读 / 换页等交互，不再各自拼卡片。 */
  /* 消息明细 → 待回复候选：reply-<候选 id> 直接对号；钉钉条目靠桥在应答里附加的 convId 对号
   * （convId 不落收件箱，反查不到的老消息只给打开，不给 AI 入口）。 */
  function replyCandOf(it) {
    if (!it) return null;
    if (it.kind === 'reply') {
      const cid = String(it.id || '').replace(/^reply-/, '');
      return RP.items.filter(function (x) { return x.id === cid; })[0] || null;
    }
    if (it.kind === 'dingtalk' && it.convId) {
      return RP.items.filter(function (x) { return x.channel === 'dingtalk' && String(x.convId) === String(it.convId); })[0] || null;
    }
    return null;
  }
  function inboxChannel(it, cand) {
    if (cand) return cand.channel;
    if (it.kind === 'dingtalk') return 'dingtalk';
    if (it.kind === 'reply') {
      const s = String(it.source || '');
      if (s.indexOf('微信') >= 0) return 'wechat';
      if (s.indexOf('钉钉') >= 0) return 'dingtalk';
    }
    return '';
  }
  /* 明细条目的打开口径与待回复一致：客户端优先、站内兜底。
   * 钉钉深链来自候选或桥附加；没有深链就拉起应用（ext 交给原子层白名单校验）。 */
  function inboxOpen(it, cand) {
    const ch = inboxChannel(it, cand);
    if (ch === 'dingtalk') {
      const deep = dtConvUrl((cand && cand.link) || it.link);
      return {
        href: deep || DT_APP,
        ext: deep ? 'dingtalk' : 'dingtalk-app',
        label: '打开钉钉',
        title: deep ? '在阿里钉客户端打开该会话' : '唤起钉钉客户端（未解析到会话深链，不会自动定位到该会话）',
        fallback: { href: dtPageUrl(cand || it), label: '站内' }
      };
    }
    if (ch === 'wechat') {
      return {
        href: WX_APP, ext: 'weixin', label: '打开微信',
        title: '唤起微信客户端（无法定位到具体聊天，请按会话名查找）',
        fallback: { href: wxPageUrl(cand || it), label: '站内' }
      };
    }
    return null;
  }
  function itemHtml(it) {
    if (!A) return '';
    const cand = replyCandOf(it);
    const acts = [];
    if (cand) acts.push({ a: 'ai', label: '✦ AI 建议回复', title: '到「待回复」展开该会话并按需生成（只走本机模型，正文不出本机）' });
    return A.msgItem(it, { fmtAt: fmtAt, rel: rel, acts: acts, open: inboxOpen(it, cand) || undefined });
  }
  function filtered() {
    return ST.all.filter(function (it) { return pass(it, F); }).sort(function (a, b) { return atMs(b) - atMs(a); });
  }
  function renderList() {
    const rows = filtered(), listEl = q('mcList'), moreEl = q('mcMore');
    if (!A || !A.enabled('msg-item')) {
      listEl.innerHTML = '<div class="mc-empty">消息条目能力已关闭。<br>在「系统设置 · 能力与页面」开启「消息条目」后，这里才会显示收件箱明细。</div>';
      moreEl.hidden = true;
      return;
    }
    if (!ST.total) {
      listEl.innerHTML = '<div class="mc-empty">收件箱为空。<br>刷新降级 / 定时提醒 / 新线索与钉钉动静会出现在这里（桥内 outbox 每 10s 收件）。</div>';
      moreEl.hidden = true;
      return;
    }
    if (!rows.length) {
      listEl.innerHTML = '<div class="mc-empty">没有符合筛选条件的消息。<br><button class="btn sm" type="button" id="mcClear">清除筛选条件</button></div>';
      const c = q('mcClear');
      if (c) c.addEventListener('click', clearFilters);
      moreEl.hidden = true;
      return;
    }
    listEl.innerHTML = rows.slice(0, ST.shown).map(itemHtml).join('');
    moreEl.hidden = rows.length <= ST.shown;
    q('mcMoreT').textContent = moreEl.hidden ? '' : '已显示 ' + Math.min(ST.shown, rows.length) + ' / ' + rows.length + ' 条';
  }
  function renderAll() { renderStats(); renderFilters(); renderList(); }

  /* ---------------- 数据 ---------------- */
  function load(silent) {
    return S.bridge.get('/notify/items', 8000).then(function (j) {
      if (!j || !j.ok) throw new Error('桥应答异常');
      ST.all = (j.items || []).slice();
      ST.savedAt = j.savedAt || '';
      ST.unread = j.unread || 0;
      ST.total = j.total != null ? j.total : ST.all.length;
      if (!silent) ST.shown = PAGE;
      renderAll();
    });
  }
  function markRead(ids, read) {
    const body = ids ? { ids: ids } : { all: true };
    if (read === false) body.read = false;
    return S.bridge.post('/notify/read', body, 8000).then(function (j) {
      if (!j || !j.ok) throw new Error('标记失败：桥应答异常');
      return j;
    });
  }
  function applyLocal(ids, read) {
    ST.all.forEach(function (it) { if (!ids || ids.indexOf(it.id) >= 0) it.read = read; });
    ST.unread = ST.all.reduce(function (n, it) { return n + (it.read ? 0 : 1); }, 0);
  }
  function syncBell() { if (S.notify && S.notify.refresh) S.notify.refresh(); }
  function opDone(msg) { ST.busy = ''; renderAll(); syncBell(); if (msg) flash(msg, false); }
  function opFail(e) { ST.busy = ''; renderAll(); flash('操作失败：' + errNote(e), true); }

  function onListClick(e) {
    const item = e.target.closest ? e.target.closest('.mc-item') : null;
    if (!item) return;
    const id = item.getAttribute('data-id');
    const act = e.target.closest ? e.target.closest('[data-a]') : null;
    const a = act ? act.getAttribute('data-a') : '';
    if (a === 'open' || a === 'open-ext') {
      const it = ST.all.filter(function (x) { return x.id === id; })[0];
      /* 原子层给链接都带 data-href（站内兜底 / 客户端唤起）；默认深链锚点没有，退回条目自带 link */
      const href = (act && act.getAttribute && act.getAttribute('data-href')) || (it && it.link) || '';
      if (!it || !href) { e.preventDefault(); return; }
      /* 深链不拦默认动作：唤起外部客户端要用户手势，等 markRead 回来再赋值 location 就可能被浏览器丢掉；
       * 已读照旧落盘，只是不再跳转（页面留在原处）。站内页链接仍先标已读再换页。 */
      if (a === 'open-ext' || dtConvUrl(href)) {
        markRead([id], true).then(function () { applyLocal([id], true); opDone(); }).catch(function () { /* 已读失败不影响唤起 */ });
        return;
      }
      e.preventDefault();
      markRead([id], true).then(function () { applyLocal([id], true); syncBell(); location.href = S.safeUrl(href); })
        .catch(function () { location.href = S.safeUrl(href); });
      return;
    }
    if (a === 'ai') {
      e.preventDefault();
      const it = ST.all.filter(function (x) { return x.id === id; })[0];
      const cand = replyCandOf(it);
      if (!cand) { flash('该会话已不在待回复清单（可能已回复或已过期）', true); return; }
      markRead([id], true).then(function () { applyLocal([id], true); opDone(); }).catch(function () { /* 已读失败不影响跳转 */ });
      rpShowCandidate(cand.id, { suggest: true });
      return;
    }
    if (a === 'read' || a === 'unread') {
      if (ST.busy) return;
      ST.busy = id;
      const want = a === 'read';
      markRead([id], want).then(function () { applyLocal([id], want); opDone(want ? '已标为已读' : '已还原为未读'); }).catch(opFail);
    }
  }
  function clearFilters() {
    F.kind = 'all'; F.read = 'all'; F.time = 'all'; F.q = ''; F.adv = false;
    const inp = q('mcQ'); if (inp) inp.value = '';
    ST.shown = PAGE;
    renderAll();
  }
  function bindSeg(elId, dim) {
    q(elId).addEventListener('click', function (e) {
      const b = e.target.closest ? e.target.closest('button[data-v]') : null;
      if (!b) return;
      F[dim] = b.getAttribute('data-v');
      ST.shown = PAGE;
      renderAll();
    });
  }

  /* ================= 待回复（微信 + 钉钉 → 本机 AI 建议） =================
   * 与下面的「消息明细」同页但互不干扰：明细读收件箱，这里读 GET /reply/candidates。
   * 隐私口径与后端 scripts/lib/reply/ 一致，前端不得放宽：
   *   · 列表里只有会话名 / 时间 / 紧急度 / 未回原因，没有消息正文；
   *   · 建议正文只在点开时按需生成；生成过的草稿落本机 reply-suggest.db（0600、仓库外、不含对话正文），重启后展开直接回草稿；
   *   · 本机 QoderCLI 不可用时整块隐藏 + 右下角角标说明原因，绝不改走云端；
   *   · 发送分渠道：钉钉可在人工确认后直接发出（POST /reply/send，本人身份 + AI 角标 + 本机审计），
   *     微信没有发送通道——只给一键复制与 weixin:// 唤起，粘贴与发送始终由人在客户端完成。 */
  const RP_PAGE = 8;   /* 收件流首屏只给最紧急的几条，其余「显示更多」；整页滚动下不挤占消息明细 */
  const RP_URG = { urgent: ['red', '紧急'], overdue: ['b', '已拖延'], high: ['amber', '较紧急'], mid: ['blue', '待回复'], low: ['b', '可稍后'] };
  const RP_CH = { wechat: ['green', '微信'], dingtalk: ['blue', '钉钉'] };
  /* 默认「需跟进」：寒暄与 AI 判过无需跟进的不进默认视图，也不发提醒；切「全部」仍可看到 */
  const RP_FILTERS = [['follow', '需跟进'], ['all', '全部'], ['urgent', '紧急'], ['wechat', '微信'], ['dingtalk', '钉钉']];
  /* 时间筛选按候选的对方最后发言时间算；关键词只搜会话名/客户/来源/原因，不读消息正文 */
  const RP_TIMES = [['all', '全部时间'], ['today', '今天'], ['3', '近 3 天'], ['7', '近 7 天']];
  const RP = {
    items: [], stats: null, engine: null, worker: null, window: null, sources: null, send: null,
    updatedAt: '', filter: 'follow', q: '', time: 'all', adv: false, shown: RP_PAGE, busy: {}, sendingId: '', mounted: false, cache: {}, gotData: false,
    atSel: {},   /* id -> Set(勾选随发送的 @ 名字)；默认勾上能寻到址（有 dtId）的 */
    wfNames: {} /* wfId -> 类名：卡片上的分类标签用它渲染（GET /reply/workflows，仅在线） */
  };
  let RP_T = 0, RP_FLASH_T = 0;
  let MC_TABS = null;   /* core.js panelTabs 句柄：待回复 / 消息明细 两个面板 */

  /* 生成中的会话集合：3 路并行，多个条目可同时出骨架屏（服务端再做并发池） */
  function rpBusy(id) { return !!(id && RP.busy[id]); }
  function rpFlash(text, bad) {
    const el = q('rpFlash');
    if (!el) return;
    el.hidden = !text;
    el.innerHTML = text ? (bad ? '<b style="color:#b91c1c">' : '<b>') + esc(text) + '</b>' : '';
    clearTimeout(RP_FLASH_T);
    if (text) RP_FLASH_T = setTimeout(function () { el.hidden = true; }, 6000);
  }
  /* 高优 = 客户问题没人回（urgent）或被 @（较紧急）；已拖延只是拖得久，不染红不进「紧急」筛选 */
  function rpHot(it) { return it.urgency === 'urgent' || it.urgency === 'high'; }
  function rpNoFollow(it) { return it.follow === 'no' || (it.state || {}).noFollow === true; }
  /* 发送按钮的「未配置即隐藏」：通道关停（config replyAi.send.enabled / OW_REPLY_SEND=off）就不出按钮 */
  function rpCanSend() { return !!(RP.send && RP.send.enabled); }
  function rpCut(v) {
    if (v === 'today') { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); }
    if (v === '3') return Date.now() - 3 * 86400000;
    if (v === '7') return Date.now() - 7 * 86400000;
    return null;
  }
  function rpPass(it) {
    if (RP.filter === 'follow' && rpNoFollow(it)) return false;
    if (RP.filter === 'urgent' && !rpHot(it)) return false;
    if ((RP.filter === 'wechat' || RP.filter === 'dingtalk') && it.channel !== RP.filter) return false;
    const cut = rpCut(RP.time);
    if (cut != null && !(Number(it.at) >= cut)) return false;
    if (RP.q) {
      const hay = [it.convName, it.fromName, it.reason, it.kindHint]
        .concat((it.custKeys || []).map(function (k) { return (S.CUST_SHORT && S.CUST_SHORT[k]) || k; }))
        .join(' ').toLowerCase();
      if (hay.indexOf(RP.q) < 0) return false;
    }
    return true;
  }
  /* facet 计数：只替换待测维度，其余维度（含关键词）保持已应用状态 */
  function rpFacet(dim, v) {
    return RP.items.reduce(function (n, it) {
      const f = RP.filter, t = RP.time;
      if (dim === 'filter') RP.filter = v; else if (dim === 'time') RP.time = v;
      const ok = rpPass(it);
      RP.filter = f; RP.time = t;
      return n + (ok ? 1 : 0);
    }, 0);
  }
  function rpCount(v) { return rpFacet('filter', v); }
  function rpFiltered() { return RP.items.filter(rpPass); }

  function renderRpStats() {
    const s = RP.stats || {}, w = RP.window || {};
    /* 渠道计数在筛选条的 facet 里已有，统计条不重复摆；只留需要扫一眼的量 */
    const parts = [
      '<span class="mc-stat' + (s.high ? ' hot' : '') + '"><b>' + (s.high || 0) + '</b>紧急</span>',
      '<span class="mc-stat"><b>' + (s.total || 0) + '</b>待回复</span>'
    ];
    if (s.agedOut) parts.push('<span class="mc-stat" title="超出收件窗口（群 @我 ' + (w.todo || 14) + ' 天 / 单聊 '
      + (w.single || 7) + ' 天），全量列表见微信页与钉钉页">更早<b>' + s.agedOut + '</b></span>');
    if (s.greet) parts.push('<span class="mc-stat" title="寒暄 / AI 判过无需跟进：不发提醒，默认不进「需跟进」视图，切「全部」可见">寒暄<b>' + s.greet + '</b></span>');
    /* 时间口径拆成两个（2026-10-27）：worker 每 60s 重算，但「无增量零动作」不写盘，
     * updatedAt 只在候选集合真变了才推进。只摆 updatedAt 会让人以为聚合停摆——
     * 核对时间取 worker.lastRunAt（每轮都动），变化时间取 updatedAt（有变动才动）。 */
    const chkAt = RP.worker && RP.worker.lastRunAt ? Date.parse(RP.worker.lastRunAt) : 0;
    if (chkAt) parts.push('<span class="mc-stat" title="每 60 秒重算一次候选清单（无变化时不重写文件）">最近核对<b>' + esc(relMs(chkAt) || '—') + '</b></span>');
    if (RP.updatedAt) parts.push('<span class="mc-stat" title="候选清单最后一次实际变动的时间（新消息、对话推进或判定改写）">上次变化<b>' + esc(relMs(Date.parse(RP.updatedAt)) || '—') + '</b></span>');
    parts.push('<a class="mc-stat" href="reply-workflow.html" title="分类驱动的回复流程：先按对话分类（产品答疑 / 技术求助 / …），每类可配专属要求、语气、上下文与引擎">⚙ 回复工作流</a>');
    q('rpStats').innerHTML = parts.join('');
    q('rpFilter').innerHTML = segHtml(RP.filter, RP_FILTERS.map(function (f) { return { v: f[0], t: f[1], n: rpCount(f[0]) }; }));
    q('rpTime').innerHTML = segHtml(RP.time, RP_TIMES.map(function (f) { return { v: f[0], t: f[1], n: rpFacet('time', f[0]) }; }));
    syncAdv('rpAdv', 'rpAdvTg', RP.adv, RP.time !== 'all' ? 1 : 0);
    if (MC_TABS) MC_TABS.setCount('reply', s.high || null);
  }
  /* 忽略 / 状态变化后从列表重算计数：逐项打补丁必然漏（曾只减 total 没减渠道数，
   * 统计条与筛选 facet 当场对不上） */
  function rpRecount() {
    if (!RP.stats) return;
    RP.stats = Object.assign({}, RP.stats, {
      total: RP.items.length,
      wechat: RP.items.filter(function (x) { return x.channel === 'wechat'; }).length,
      dingtalk: RP.items.filter(function (x) { return x.channel === 'dingtalk'; }).length,
      high: RP.items.filter(rpHot).length
    });
  }

  /* 上下文注入摘要（只给计数不给内容）+ @求助对象切换。
   * atSel 默认勾上能寻到址（有 openDingTalkId）的对象；寻不到址的只读展示（发送时仅文本提及）。 */
  function rpAtSel(id, c) {
    if (!RP.atSel[id]) RP.atSel[id] = new Set((c.atList || []).filter(x => x.dtId).map(x => x.name));
    return RP.atSel[id];
  }
  function rpCtxLine(c) {
    const x = c.ctx || {};
    const parts = [];
    if (x.profile) parts.push('<span class="tag b">客户画像</span>');
    if (x.org) parts.push('<span class="tag b">组织架构</span>');
    if (x.kb) parts.push('<span class="tag b" title="产品知识库片段（设置页可开）">知识库 ' + x.kb + ' 条</span>');
    return parts.length ? '<div class="rp-ctx">已注入：' + parts.join('') + '</div>' : '';
  }
  function rpAtLine(it, c) {
    if (it.channel !== 'dingtalk' || !c.atList || !c.atList.length) return '';
    const sel = rpAtSel(it.id, c);
    const chips = c.atList.map(function (w) {
      if (!w.dtId) return '<span class="rp-at noid" title="对方近期未在该群发言，寻不到钉钉 id；发送时只会在正文里提及，不会真 @"><input type="checkbox" disabled> ' + esc(w.name) + '</span>';
      return '<label class="rp-at" title="发送时在群里真 @（正文末尾追加钉钉 @ 占位）">'
        + '<input type="checkbox" data-atname="' + esc(w.name) + '"' + (sel.has(w.name) ? ' checked' : '') + '> @' + esc(w.name) + '</label>';
    }).join('');
    return '<div class="rp-ctx">@求助对象：' + chips + '</div>';
  }
  /* 建议正文的操作区：复制是两侧都有的底座，钉钉多一个真发送，微信多一个唤起客户端。
   * 微信不做发送不是偷懒——本机解密库只读，UI 脚本只能坐标点击、发错人不可撤回。 */
  function rpActs(it) {
    const sending = RP.sendingId === it.id;
    const out = ['<button class="btn primary xs" type="button" data-a="copy">一键复制</button>'];
    if (it.channel === 'dingtalk' && rpCanSend()) {
      out.push('<button class="btn xs' + (sending ? '' : ' primary') + '" type="button" data-a="send"'
        + (sending ? ' disabled' : '') + ' title="以我本人身份发进该会话'
          + (RP.send && RP.send.aiTag === false ? '' : '，消息带钉钉「AI」角标') + '；发送前会再确认一次">'
        + (sending ? '发送中…' : '发送到钉钉') + '</button>');
    } else if (it.channel === 'wechat') {
      out.push('<a class="btn xs" href="weixin://" title="唤起微信后自己粘贴发送：微信没有可用的自动发送通道">打开微信</a>');
    }
    out.push('<button class="btn xs" type="button" data-a="again">换一个</button>');
    return out.join('');
  }
  /* 报备诉求卡（2026-10-28）：模型从对话里识别出「要申请模型额度」时展示，一键生成报备草稿。
   * 只把结构化字段发给桥（模型/额度/原因/场景），绝不回传会话正文；客户按候选的 custKeys 现查档案。
   * 草稿生成后不在这里排队——入队与提交都在客户运营页由人确认。 */
  function rpCrsCard(it, c) {
    const k = c && c.crs;
    if (!k || !k.model) return '';
    const bits = [];
    if (k.rpm != null) bits.push('RPM ' + Number(k.rpm).toLocaleString('zh-CN'));
    if (k.tpm != null) bits.push('TPM ' + Number(k.tpm).toLocaleString('zh-CN'));
    if (k.concurrency != null) bits.push('并发 ' + Number(k.concurrency).toLocaleString('zh-CN'));
    if (k.queueTask != null) bits.push('队列 ' + Number(k.queueTask).toLocaleString('zh-CN'));
    if (!bits.length && k.dailyTokens != null) bits.push('日 Token ' + Number(k.dailyTokens).toLocaleString('zh-CN'));
    const head = '<div class="rp-ctx" style="margin-top:8px" title="AI 从对话里识别的报备诉求（结构化字段，不含会话原文）">'
      + '报备诉求：<span class="tag b">' + esc(k.model) + '</span>'
      + (bits.length ? ' · ' + esc(bits.join(' · ')) : '')
      + (k.reasonCategory ? ' · ' + esc(k.reasonCategory) : '')
      + (k.expectedRampUpTime ? ' · 期望 ' + esc(k.expectedRampUpTime) : '')
      + (k.scenario ? '<div class="dim" style="margin-top:4px">' + esc(k.scenario) + '</div>' : '')
      + '</div>';
    const st = c.crsDraft;
    if (st && st.id) {
      return head + '<div class="rp-act"><span class="tag green">已生成报备草稿</span></div>';
    }
    if (st && st.err) {
      return head + '<div class="rp-err">' + esc(st.err) + '</div>'
        + '<div class="rp-act"><button class="btn xs" type="button" data-a="crsdraft">重试生成草稿</button></div>';
    }
    const key = (it.custKeys || [])[0] || '';
    if (!key) {
      return head + '<div class="rp-act"><span class="dim" title="该会话没绑定客户，无法自动带出 bpid/cid/uid；请到客户运营页手填">'
        + '未识别到客户，暂不能自动建档</span></div>';
    }
    return head + '<div class="rp-act"><button class="btn xs" type="button" data-a="crsdraft"'
      + ' title="按客户档案补 bpid/cid/uid，生成报备草稿；提交仍需人工确认">生成报备草稿</button></div>';
  }
  /* 建议正文只在内存里；这一段是它在页面上的唯一出口 */
  function rpAiBody(it) {
    const c = RP.cache[it.id];
    if (rpBusy(it.id)) {
      return it.waker
        ? '<div class="rp-skel"><span class="rp-spin"></span>正在请 Waker「' + esc(it.waker.name || '已绑定') + '」拟稿…（约 10–60 秒 · 只出草稿，发送仍需人工确认）</div>'
        : '<div class="rp-skel"><span class="rp-spin"></span>正在请本机模型阅读上下文并拟稿…（约 15–60 秒 · 正文不出本机）</div>';
    }
    if (c && c.err) {
      return '<div class="rp-err">' + esc(c.err) + '</div>'
        + '<div class="rp-act"><button class="btn xs" type="button" data-a="again">重试</button></div>';
    }
    if (!c) return '<div class="rp-skel dim">展开后按需生成</div>';
    const crs = rpCrsCard(it, c);
    const act = '<div class="rp-act">' + rpActs(it) + '</div>';
    if (!c.needReply) {
      return '<div class="rp-noreply">模型判断这条暂不需要回复' + (c.reason ? '：' + esc(c.reason) : '') + '</div>'
        + crs
        + '<div class="rp-act"><button class="btn xs" type="button" data-a="again">换一个</button></div>';
    }
    const meta = [c.engine === 'waker' ? 'Waker 拟稿' + (c.waker && c.waker.name ? ' · ' + c.waker.name : '') : '',
      c.tone ? '语气 ' + c.tone : '', c.reason || '', c.ms ? Math.round(c.ms / 1000) + 's' : '',
      c.viaSkill ? '经技能 ' + c.viaSkill : '', c.via === 'db' ? '取自本地草稿库' : '',
      c.partial ? '钉钉侧上下文有限' : ''].filter(Boolean).join(' · ');
    return '<div class="rp-text">' + esc(c.text).replace(/\n/g, '<br>') + '</div>'
      + (meta ? '<div class="rp-meta2">' + esc(meta) + '</div>' : '')
      + (c.gaps && c.gaps.length ? '<div class="rp-gaps">还需确认：' + c.gaps.map(function (g) { return '<span class="tag amber">' + esc(g) + '</span>'; }).join('') + '</div>' : '')
      + rpCtxLine(c) + rpAtLine(it, c) + crs
      + act;
  }
  function rpSummaryText(it) {
    const st = it.state || {};
    const head = it.waker ? '✦ Waker 建议回复' : '✦ AI 建议回复'; // taste-skill-ignore: ✦ 是工作台全站 AI 记号（okr.js 同款），非 emoji
    if (RP.cache[it.id] || rpBusy(it.id)) return head;
    /* 草稿库里有这个会话的最近草稿：展开即取库，不必重新生成 */
    if (it.draft) return head + ' · 本地已有草稿'; // taste-skill-ignore: ✦ 为工作台全站 AI 记号（okr.js 同款），非 emoji
    if (st.suggested === 'failed') return head + ' · 上次失败，点击重试'; // taste-skill-ignore: ✦ 为工作台全站 AI 记号（okr.js 同款），非 emoji
    /* 状态位是落盘的、建议正文只在内存：桥或页面重启后 ready 意味着「生成过但文本已不在」，如实说明 */
    if (st.suggested === 'ready') return head + ' · 需重新生成';  /* 无草稿库记录时才这么说 */ // taste-skill-ignore: ✦ 为工作台全站 AI 记号（okr.js 同款），非 emoji
    return head; // taste-skill-ignore: ✦ 为工作台全站 AI 记号（okr.js 同款），非 emoji
  }
  function replyCard(it) {
    const ch = RP_CH[it.channel] || ['b', it.channel];
    const ug = RP_URG[it.urgency] || ['b', it.urgency];
    const st = it.state || {};
    const open = !!RP.cache[it.id] || rpBusy(it.id);
    const chips = (it.custKeys || []).slice(0, 3).map(function (k) {
      return '<span class="tag b" title="关联客户 ' + esc(k) + '">' + esc((S.CUST_SHORT && S.CUST_SHORT[k]) || k) + '</span>';
    }).join('');
    const flags = (it.waker ? '<span class="tag purple" title="该会话已在微信页绑定 Waker：草稿由 QoderWake 出，发送仍需人工确认">Waker · '
        + esc(it.waker.name || '已绑定') + '</span>' : '')
      + (st.sentAt ? rpSentTag(st.sentAt) : '')
      + (st.copiedAt ? '<span class="tag green">已复制 ' + esc(relMs(st.copiedAt)) + '</span>' : '')
      + (st.suggested === 'failed' && !RP.cache[it.id] ? '<span class="tag red">生成失败</span>' : '');
    /* 分类标签（2026-10-24）：候选带 wf 即渲染类名；引擎出机（cloud）的加红色提示 */
    const wfT = it.wf && RP.wfNames[it.wf.wf]
      ? '<span class="tag purple" title="回复工作流：' + esc(RP.wfNames[it.wf.wf])
        + (it.wf.via === 'rule' ? ' · 规则命中' : it.wf.via === 'model' ? ' · 模型判定' : it.wf.via === 'manual' ? ' · 人工指定' : '')
        + ' · 去回复工作流页可调该类流程">' + esc(RP.wfNames[it.wf.wf])
        + (it.wf.engine === 'cloud' ? ' · 云端' : '') + '</span>'
      : '';
    /* 会话原始 id（wxid_… / …@chatroom / cid…）只对排查有用：进 title，不占可见文案。
     * 钉钉有深链时会话名可点，直接唤起客户端该会话（与钉钉页同一口径）；
     * 快照没解析出数值 cid 时 link 为空，会话名退回纯文本，绝不把未校验的串塞进 href。 */
    const whenTxt = fmtAt(it.at) + (relMs(it.at) ? ' · ' + relMs(it.at) : '');
    /* 会话名与动作按钮都直达：钉钉有深链走客户端、没有则站内定位；微信客户端只能唤起应用，
     * 站内定位另给入口。链接形状都已校验（深链过 dtConvUrl，站内页由 encodeURIComponent 拼）。 */
    const convUrl = it.channel === 'dingtalk' ? dtConvUrl(it.link) : '';
    const jump = rpJump(it, convUrl);
    const nameHref = it.channel === 'dingtalk' ? (convUrl || dtPageUrl(it)) : wxPageUrl(it);
    const nameTitle = it.channel === 'dingtalk'
      ? (convUrl ? '在阿里钉客户端打开该会话' : '在站内钉钉页定位该会话')
      : '在站内微信页定位该会话';
    const nameHtml = '<a href="' + nameHref + '" title="' + nameTitle + '">' + esc(it.convName) + '</a>';
    /* nameHref/jump.href 三种来源都已校验：dtConvUrl 白名单 / safeUrl / 常量 weixin://，此处不再二次 esc */
    const jumpActs = (jump.fallback
      ? '<a class="btn xs" href="' + jump.fallback.href + '" title="在站内页面定位该会话">' + esc(jump.fallback.label) + '</a>' : '')
      + '<a class="btn xs" href="' + jump.href + '" title="' + esc(jump.title || (jump.ext ? '在客户端打开该会话' : '在站内定位该会话')) + '">' + esc(jump.label) + ' →</a>';
    return '<div class="rp-item' + (rpHot(it) ? ' hot' : '') + '" data-id="' + esc(it.id)
      + '" title="会话 ' + esc(String(it.convId || '')) + '">'
      + '<div class="mc-h"><span class="tag ' + ch[0] + '">' + esc(ch[1]) + '</span>'
      + '<span class="tag ' + ug[0] + '">' + esc(ug[1]) + '</span>'
      + (rpNoFollow(it) ? '<span class="tag b" title="对方最后一条是问候/收尾，或 AI 已判无需回复；不发提醒">' + ((it.state || {}).noFollow ? 'AI 判无需跟进' : '寒暄') + '</span>' : '')
      + '<b class="mc-ti" title="' + esc(it.convName) + '">' + nameHtml + '</b>'
      + '<span class="mc-at" title="' + esc(fmtAt(it.at)) + '">' + esc(whenTxt) + '</span>'
      + '<span class="rp-acts">' + jumpActs + '<button class="btn xs" type="button" data-a="dismiss">忽略</button></span></div>'
      /* 窄栏（右栏 / 手机）里时间从标题行挪到原因行开头，省一整行；宽栏仍走标题行右端 */
      + '<div class="mc-su"><span class="rp-when">' + esc(whenTxt + (it.reason ? ' · ' : '')) + '</span>'
      + esc(it.reason || '')
      + (it.single || !it.fromName ? '' : ' · 最后发言 ' + esc(it.fromName))
      + (it.kindHint ? ' · ' + esc(it.kindHint) : '') + '</div>'
      + (chips || flags || wfT ? '<div class="rp-f">' + wfT + chips + flags + '</div>' : '')
      + '<details class="rp-ai"' + (open ? ' open' : '') + '><summary>' + esc(rpSummaryText(it)) + '</summary>' /* taste-skill-ignore: ✦ 是工作台全站 AI 记号（okr.js 同款），非 emoji */
      + '<div class="rp-ai-b">' + rpAiBody(it) + '</div></details>'
      + '</div>';
  }
  function renderRpList() {
    const rows = rpFiltered(), el = q('rpList'), more = q('rpMore');
    if (!RP.items.length) {
      el.innerHTML = '<div class="mc-empty">当前没有等你回复的消息。<br>本地服务每 60 秒聚合一轮微信与钉钉的未回会话，有新的会自动出现在这里。</div>';
      more.hidden = true;
      return;
    }
    if (!rows.length) {
      el.innerHTML = '<div class="mc-empty">该筛选下没有待回复。<br><button class="btn sm" type="button" data-a="clearfilter">显示全部</button></div>';
      more.hidden = true;
      return;
    }
    el.innerHTML = rows.slice(0, RP.shown).map(replyCard).join('');
    more.hidden = rows.length <= RP.shown;
    q('rpMoreT').textContent = more.hidden ? '' : '已显示 ' + Math.min(RP.shown, rows.length) + ' / ' + rows.length + ' 条';
  }
  function renderReplies() { renderRpStats(); renderRpList(); paintRpDock(); }

  /* 深链定位：驾驶舱「今日任务」点「消息中心 ›」跳过来带 #reply=<候选 id>。
   * 清单默认筛选是「需跟进」、首屏只渲染 8 条，直接 scrollIntoView 大概率找不到节点，
   * 所以先把它弄进可见集合（必要时切「全部」并抬高 shown），渲染完再滚过去高亮一下。 */
  function rpDeepLink() {
    const m = /^#reply=([A-Za-z0-9_-]{4,32})$/.exec(String(location.hash || ''));
    return m ? m[1] : '';
  }
  /* 定位到某条候选：驾驶舱深链与消息明细的「AI 建议回复」共用。
   * opts.suggest=true 时展开建议区并直接按需生成（本机模型），否则只定位高亮。 */
  function rpShowCandidate(id, opts) {
    if (!id) return false;
    if (MC_TABS) MC_TABS.set('reply');
    const it = RP.items.filter(function (x) { return x.id === id; })[0];
    if (!it) { rpFlash('该会话已不在待回复清单（已回复、已忽略或候选已过期）', true); return false; }
    /* 先把筛选松到能看见它：优先保留渠道/紧急度筛选，仍不通过再清关键词与时间 */
    if (!rpPass(it)) RP.filter = 'all';
    if (!rpPass(it)) {
      RP.q = ''; RP.time = 'all';
      const inp = q('rpQ');
      if (inp) inp.value = '';
    }
    const rows = rpFiltered();
    const pos = rows.map(function (x) { return x.id; }).indexOf(id);
    if (pos >= RP.shown) RP.shown = Math.ceil((pos + 1) / RP_PAGE) * RP_PAGE;
    renderReplies();
    const el = q('rpList').querySelector('.rp-item[data-id="' + id + '"]');
    if (el) {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.classList.add('rp-hit');
      setTimeout(function () { el.classList.remove('rp-hit'); }, 2400);
      const det = el.querySelector('.rp-ai');
      if (det && opts && opts.suggest) det.open = true;
    }
    if (opts && opts.suggest && !RP.cache[id] && !rpBusy(id)) doSuggest(id, false);
    return true;
  }
  function rpFocus(id) {
    return rpShowCandidate(id, {});
  }

  /* 右下角角标：实时层状态不进页面流，默认隐藏，只在异常或有较紧急项时出现 */
  const RP_FAB_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';
  /* 待回复整块的可用性：本机 QoderCLI 缺失时，若已有 Waker 绑定的会话仍可用（Waker 自带拟稿能力） */
  function rpOff() {
    const e = RP.engine || {};
    return !e.qodercli && !(e.waker && e.waker.available && e.waker.bindings > 0);
  }
  function rpIssue() {
    if (!RP.gotData) return null;
    if (rpOff()) {
      return { level: 'bad', label: '本机模型不可用', note: '未检测到本机 QoderCLI，「待回复」整块已隐藏。该能力只走本机模型，不会改走云端。<br>装好后（<code>bins.qodercli</code>）刷新本页即恢复；或到微信页「AI 分身」把帮手绑到会话，让它先写回复。' };
    }
    if (RP.engine && !RP.engine.qodercli) {
      return { level: 'warn', label: '仅 Waker 可拟稿', note: '未检测到本机 QoderCLI：只有已绑定 Waker 的微信会话能出草稿，其余会话展开会失败。' };
    }
    const w = RP.worker || {};
    if (w.lastStatus === 'error') return { level: 'warn', label: '聚合失败', note: '待回复聚合上一轮失败：' + esc(w.lastError || '未知错误') };
    if (w.enabled === false) return { level: 'warn', label: '聚合已关停', note: 'config <code>replyAi.mode</code> 为 off 或设了 <code>OW_REPLY_AI=off</code>，列表不会自动更新。' };
    const high = (RP.stats || {}).high || 0;
    if (high > 0) return { level: 'warn', label: high + ' 条紧急', note: '有 ' + high + ' 条客户问题无人回复（紧急/较紧急），建议先处理。', jump: true };
    return null;
  }
  function paintRpDock() {
    const dock = q('rpDock');
    if (!dock) return;
    const issue = rpIssue();
    if (!issue) { dock.hidden = true; dock.innerHTML = ''; return; }
    dock.innerHTML = '<div class="lvpop"><div class="lvpop-h"><span class="tag ' + (issue.level === 'bad' ? 'red' : 'amber') + '">'
      + esc(issue.label) + '</span><b>待回复</b></div>'
      + '<div class="lvpop-note">' + issue.note + '</div>'
      + (issue.jump ? '<div class="lvpop-act"><button type="button" class="btn" data-rp-jump>查看较紧急</button></div>' : '')
      + '</div>'
      + '<button type="button" class="lvfab ' + issue.level + '" aria-label="待回复：' + esc(issue.label) + '，悬浮查看详情">' + RP_FAB_ICON + '</button>';
    dock.hidden = false;
  }

  function loadReplies(silent) {
    return S.bridge.get('/reply/candidates', 12000).then(function (j) {
      if (!j || !j.ok) throw new Error('桥应答异常');
      RP.items = (j.items || []).slice();
      RP.stats = j.stats || null;
      RP.engine = j.engine || null;
      RP.worker = j.worker || null;
      RP.send = j.send || null;
      RP.window = j.window || null;
      RP.sources = j.sources || null;
      RP.updatedAt = j.updatedAt || '';
      RP.gotData = true;
      /* 分类标签（2026-10-24）：候选上带 wf（来自 wflow 表 join），类名要另拉一次清单；
       * 失败静默——没有类名时标签降级为不显示，不影响列表本身 */
      if (j.wfs && Array.isArray(j.wfs)) {
        RP.wfNames = {};
        j.wfs.forEach(function (w) { RP.wfNames[w.id] = w.name; });
      } else {
        S.bridge.get('/reply/workflows', 10000).then(function (v) {
          if (v && v.ok && Array.isArray(v.wfs)) {
            RP.wfNames = {};
            v.wfs.forEach(function (w) { RP.wfNames[w.id] = w.name; });
            renderRpList();
          }
        }).catch(function () { /* 离线/旧桥：标签降级隐藏 */ });
      }
      /* 本机模型不可用 → 整块隐藏（含筛选与统计），只留角标说明原因。
       * 例外：已有 Waker 绑定会话时，待回复仍可列、草稿由 Waker 出。 */
      const off = rpOff();
      if (MC_TABS) MC_TABS.show('reply', !off);
      if (off) { RP.items = []; paintRpDock(); return; }
      if (!silent) RP.shown = RP_PAGE;
      renderReplies();
      /* 消息明细里的「AI 建议回复」依赖候选：候选晚于收件箱到达时补一次渲染 */
      if (ST.all.length) renderList();
    });
  }
  function rpSentTag(at) {
    return '<span class="tag blue" title="已按当前会话指纹发出；对方有新消息后该标记自动失效">已发送 ' + esc(relMs(at)) + '</span>';
  }
  /* 状态标签补进卡片（不整表重渲：整表重渲会冲掉展开态与已生成文本） */
  function rpAddFlag(el, cls, html) {
    const f = el.querySelector('.rp-f');
    if (f) {
      if (f.querySelector('.tag.' + cls)) return;
      f.insertAdjacentHTML('beforeend', html);
      return;
    }
    const su = el.querySelector('.mc-su');
    if (su) su.insertAdjacentHTML('afterend', '<div class="rp-f">' + html + '</div>');
  }
  /* 只重画一张卡的建议区：整表重渲会把展开状态与已生成文本一起冲掉 */
  function paintCard(id) {
    const it = RP.items.filter(function (x) { return x.id === id; })[0];
    const el = q('rpList').querySelector('.rp-item[data-id="' + id + '"]');
    if (!it || !el) return;
    const body = el.querySelector('.rp-ai-b');
    if (body) body.innerHTML = rpAiBody(it);
    const sum = el.querySelector('summary');
    if (sum) sum.textContent = rpSummaryText(it);
    const st = it.state || {};
    if (st.sentAt) rpAddFlag(el, 'blue', rpSentTag(st.sentAt));
    if (st.copiedAt) rpAddFlag(el, 'green', '<span class="tag green">已复制 ' + esc(relMs(st.copiedAt)) + '</span>');
  }
  /* 生成报备草稿：只发结构化 crs 块 + 客户键（不回传会话正文）；
   * 生成的只是草稿，入队/提交仍在客户运营页由人确认。 */
  function doCrsDraft(id) {
    const it = RP.items.filter(function (x) { return x.id === id; })[0];
    const c = RP.cache[id];
    if (!it || !c || !c.crs || !c.crs.model) { rpFlash('没有可用的报备诉求', true); return Promise.resolve(null); }
    const key = (it.custKeys || [])[0] || '';
    if (!key) { rpFlash('该会话未绑定客户，无法自动带出 bpid/cid/uid', true); return Promise.resolve(null); }
    return S.bridge.post('/crs/draft', {
      source: 'reply',
      customerKey: key,
      crs: c.crs,
      sourceRef: { replyId: id, model: c.crs.model || '', at: String(it.at || '') }
    }, 20000).then(function (j) {
      if (!j || !j.ok) {
        c.crsDraft = { err: '生成失败：' + ((j && j.note) || '桥应答异常') };
        paintCard(id);
        return null;
      }
      c.crsDraft = { id: j.draft.id, warnings: j.warnings || [] };
      paintCard(id);
      rpFlash('已生成报备草稿（' + (j.draft.form.bpid ? 'bpid ' + j.draft.form.bpid : '缺 bpid，需补') + '）：到客户运营报备核对后确认入队', false);
      return j;
    }).catch(function (e) {
      c.crsDraft = { err: '请求失败：' + errNote(e) };
      paintCard(id);
      return null;
    });
  }
  function doSuggest(id, again) {
    if (rpBusy(id)) return Promise.resolve(null);
    RP.busy[id] = true;
    paintCard(id);
    /* 600s：3 路并行 + 最多 9 条排队，按单条 120s 超时兜住最坏等待 */
    return S.bridge.post('/reply/suggest', again ? { id: id, again: true } : { id: id }, 600000).then(function (j) {
      delete RP.busy[id];
      if (!j || !j.ok) {
        const msg = j && j.code === 'no_local_engine' ? '本机模型不可用，建议回复只走本机、不改走云端'
          : j && j.code === 'waker_error' ? ('Waker 拟稿失败：' + ((j && j.note) || '未知错误'))
            : j && j.code === 'rate_limited' ? (j.note || '前面还有建议在生成')
              : '生成失败：' + ((j && j.note) || '桥应答异常');
        RP.cache[id] = { err: msg };
        paintCard(id);
        return null;
      }
      RP.cache[id] = j;
      const it = RP.items.filter(function (x) { return x.id === id; })[0];
      if (it) { it.state = Object.assign({}, it.state, { suggested: 'ready', engineMs: j.ms, note: null }); }
      paintCard(id);
      renderRpStats();
      return j;
    }).catch(function (e) {
      delete RP.busy[id];
      RP.cache[id] = { err: '请求失败：' + errNote(e) };
      paintCard(id);
      return null;
    });
  }
  function doState(id, action) {
    return S.bridge.post('/reply/state', { id: id, action: action }, 8000).then(function (j) {
      if (!j || !j.ok) throw new Error((j && j.note) || '桥应答异常');
      return j;
    });
  }
  function rpSendNote(j) {
    if (!j) return '桥应答异常';
    const code = j.code || '';
    if (code === 'need_auth') return '发送失败：dws 未登录，请在终端跑 dws auth login 后重试';
    if (code === 'no_enterprise') return '发送失败：dws 被企业安全策略拒绝（ENTERPRISE_NOT_AUTHORIZED），桥内需用 QoderWork shim';
    if (code === 'unsupported_channel' || code === 'disabled') return j.note || '该渠道不能直接发送';
    if (code === 'too_long' || code === 'no_text') return j.note || '正文不可发送';
    return '发送失败：' + (j.note || code || '未知错误');
  }
  /* 发送到钉钉：真发消息，所以确认框里把会话名与整段正文都摊给人看，确认后才发。
   * 服务端按会话指纹挡重复提交；回 already_sent 时再问一次，明确要重发才带 force。
   * 勾选的 @求助对象随请求带上（send 侧只认带 openDingTalkId 的条目，正文末尾补 @ 占位符）。 */
  async function doSend(id, force) {
    const it = RP.items.filter(function (x) { return x.id === id; })[0];
    const c = RP.cache[id];
    if (!it || !c || !c.text) { rpFlash('请先生成建议再发送', true); return null; }
    const ats = (c.atList || []).filter(x => x.dtId && rpAtSel(id, c).has(x.name))
      .map(x => ({ name: x.name, dtId: x.dtId }));
    if (!force) {
      const ok = await OWGlass.confirm({
        title: '发送到钉钉「' + it.convName + '」？',
        message: '以我本人身份发送'
          + (RP.send && RP.send.aiTag === false ? '' : '（消息带钉钉 AI 角标）')
          + (ats.length ? '，并在群里 @ ' + ats.map(x => x.name).join('、') : '')
          + '：\n\n' + c.text,
        okText: '确认发送'
      });
      if (!ok) return null;
    }
    RP.sendingId = id;
    paintCard(id);
    const body = { id: id, text: c.text };
    if (ats.length) body.at = ats;
    if (force) body.force = true;
    return S.bridge.post('/reply/send', body, 60000).then(async function (j) {
      RP.sendingId = '';
      if (!j || !j.ok) {
        if (j && j.code === 'already_sent' && !force) {
          const retry = await OWGlass.confirm({
            title: '这条会话已发过同样内容',
            message: (j.note || '服务端按会话指纹挡住了重复提交。') + '\n\n仍要再发一次？',
            okText: '再发一次',
            tone: 'danger'
          });
          if (retry) return doSend(id, true);
          paintCard(id);
          return null;
        }
        paintCard(id);
        rpFlash(rpSendNote(j), true);
        return null;
      }
      it.state = Object.assign({}, it.state, { sentAt: j.at || Date.now() });
      paintCard(id);
      rpFlash('已发送到「' + (j.convName || it.convName) + '」'
        + (j.ats && j.ats.length ? '（已 @ ' + j.ats.map(x => x.name).join('、') + '）' : '')
        + (j.messageId ? '' : '（未取到消息 ID，请在钉钉里核对）')
        + (j.audited ? '' : '；审计未写入本机库'), false);
      return j;
    }).catch(function (e) {
      RP.sendingId = '';
      paintCard(id);
      rpFlash('发送请求失败：' + errNote(e), true);
      return null;
    });
  }
  function onRpClick(e) {
    const t = e.target;
    const clear = t.closest ? t.closest('[data-a="clearfilter"]') : null;
    if (clear) {
      RP.filter = 'all'; RP.q = ''; RP.time = 'all'; RP.adv = false; RP.shown = RP_PAGE;
      const inp = q('rpQ');
      if (inp) inp.value = '';
      renderReplies();
      return;
    }
    const sum = t.closest ? t.closest('summary') : null;
    const card = t.closest ? t.closest('.rp-item') : null;
    if (!card) return;
    const id = card.getAttribute('data-id');
    /* @求助对象勾选：只改本地选择集，不重渲染（重渲染会把展开态与已生成文本冲掉） */
    if (t.matches && t.matches('input[data-atname]')) {
      const set = rpAtSel(id, RP.cache[id] || {});
      const nm = t.getAttribute('data-atname');
      if (t.checked) set.add(nm); else set.delete(nm);
      return;
    }
    if (sum && sum.parentNode && sum.parentNode.classList.contains('rp-ai')) {
      /* 点 summary 时浏览器还没执行默认动作，此刻 open 反映的是「点击前」的状态 */
      const det = sum.parentNode;
      if (!det.open && !RP.cache[id] && !rpBusy(id)) doSuggest(id, false);
      return;
    }
    const act = t.closest ? t.closest('[data-a]') : null;
    const a = act ? act.getAttribute('data-a') : '';
    if (a === 'again') { doSuggest(id, true); return; }
    if (a === 'crsdraft') { doCrsDraft(id); return; }
    if (a === 'send') { doSend(id, false); return; }
    if (a === 'copy') {
      const c = RP.cache[id];
      if (!c || !c.text) return;
      S.copyText(c.text).then(function (ok) {
        if (act) { act.textContent = ok ? '已复制' : '复制失败，请手动选择'; setTimeout(function () { act.textContent = '一键复制'; }, 2000); }
        if (!ok) return;
        const it = RP.items.filter(function (x) { return x.id === id; })[0];
        if (it) it.state = Object.assign({}, it.state, { copiedAt: Date.now() });
        paintCard(id);
        doState(id, 'copied').catch(function () { /* 状态位没存上不影响本次复制 */ });
      });
      return;
    }
    if (a === 'dismiss') {
      if (act) { act.disabled = true; act.textContent = '忽略中…'; }
      doState(id, 'dismiss').then(function () {
        RP.items = RP.items.filter(function (x) { return x.id !== id; });
        rpRecount();
        renderReplies();
        rpFlash('已忽略该会话；对话有新消息时会重新出现', false);
      }).catch(function (e2) {
        if (act) { act.disabled = false; act.textContent = '忽略'; }
        rpFlash('忽略失败：' + errNote(e2), true);
      });
    }
  }
  function mountReplies() {
    if (RP.mounted) return;
    RP.mounted = true;
    q('rpRefresh').addEventListener('click', function () {
      loadReplies(false).catch(function (e) { rpFlash('刷新失败：' + errNote(e), true); });
    });
    q('rpFilter').addEventListener('click', function (e) {
      const b = e.target.closest ? e.target.closest('button[data-v]') : null;
      if (!b) return;
      RP.filter = b.getAttribute('data-v');
      RP.shown = RP_PAGE;
      renderReplies();
    });
    q('rpTime').addEventListener('click', function (e) {
      const b = e.target.closest ? e.target.closest('button[data-v]') : null;
      if (!b) return;
      RP.time = b.getAttribute('data-v');
      RP.shown = RP_PAGE;
      renderReplies();
    });
    q('rpAdvTg').addEventListener('click', function () {
      RP.adv = !RP.adv;
      renderRpStats();
    });
    q('rpQ').addEventListener('input', function (e) {
      RP.q = String(e.target.value || '').trim().toLowerCase();
      RP.shown = RP_PAGE;
      renderReplies();
    });
    q('rpMoreBtn').addEventListener('click', function () { RP.shown += RP_PAGE; renderRpList(); });
    q('rpList').addEventListener('click', onRpClick);
    /* 页面已开着时再从驾驶舱点另一条任务：hash 变了要重新定位 */
    window.addEventListener('hashchange', function () { rpFocus(rpDeepLink()); });
    q('rpDock').addEventListener('click', function (e) {
      const b = e.target.closest ? e.target.closest('[data-rp-jump]') : null;
      if (!b) return;
      RP.filter = 'urgent'; RP.shown = RP_PAGE;
      renderReplies();
      if (MC_TABS) MC_TABS.set('reply');
      window.scrollTo(0, 0);
    });
  }

  /* ================= 草稿历史（本机 sqlite 只读回看） =================
   * 每条生成过的建议都在：同一会话「换一个」留多行，按时间倒序；正文可复制。
   * 数据含建议正文（不是消息正文），仍只经回环桥出、不入任何快照。 */
  const HS_PAGE = 50;
  const HS = { rows: [], stats: null, shown: HS_PAGE, filter: 'all', mounted: false };
  function hsCount(v) { return v === 'all' ? HS.rows.length : HS.rows.filter(r => r.channel === v).length; }
  function hsRow(r) {
    const ch = RP_CH[r.channel] || ['b', r.channel];
    const meta = [r.tone, r.engine, r.ms ? Math.round(r.ms / 1000) + 's' : '',
      r.partial ? '钉钉侧上下文有限' : '', r.copiedAt ? '曾被复制' : ''].filter(Boolean).join(' · ');
    return '<div class="mc-item" data-sid="' + esc(r.sid) + '">'
      + '<div class="mc-h"><span class="tag ' + ch[0] + '">' + esc(ch[1]) + '</span>'
      + (r.needReply ? '' : '<span class="tag b" title="模型判无需回复">免回</span>')
      + '<b class="mc-ti" title="' + esc(r.convName || r.convId || '') + '">' + esc(r.convName || r.convId || '未命名会话') + '</b>'
      + '<span class="mc-at">' + esc(fmtAt(r.at)) + (relMs(r.at) ? ' · ' + esc(relMs(r.at)) : '') + '</span></div>'
      + (r.text
        ? '<div class="mc-su" style="white-space:pre-wrap">' + esc(r.text) + '</div>'
        : '<div class="mc-su">（判为暂不需要回复，无正文）</div>')
      + '<div class="mc-f">' + (meta ? '<span class="mc-me">' + esc(meta) + '</span>' : '')
      + '<span class="mc-acts">' + (r.text ? '<button class="btn xs" type="button" data-a="hscopy">复制</button>' : '') + '</span></div>'
      + '</div>';
  }
  function renderHistory() {
    const rows = HS.rows.filter(r => HS.filter === 'all' || r.channel === HS.filter);
    const el = q('hsList'), more = q('hsMore');
    const st = HS.stats || {};
    q('hsStats').innerHTML =
      '<span class="mc-stat"><b>' + (st.rows != null ? st.rows : HS.rows.length) + '</b>条草稿</span>'
      + '<span class="mc-stat"><b>' + (st.convs || 0) + '</b>个会话</span>'
      + (st.copied ? '<span class="mc-stat">被复制<b>' + st.copied + '</b></span>' : '')
      + '<span class="mc-stat" title="库文件 ' + esc(String(st.file || '')) + '">上限<b>' + (st.maxRows || 1000) + '</b>条</span>';
    q('hsFilter').innerHTML = segHtml(HS.filter, [['all', '全部'], ['wechat', '微信'], ['dingtalk', '钉钉']]
      .map(f => ({ v: f[0], t: f[1], n: hsCount(f[0]) })));
    if (!rows.length) {
      el.innerHTML = '<div class="mc-empty">还没有草稿。<br>在「待回复」里生成过的每条建议都会自动存进本机库（0600、仓库外），这里按时间倒序回看。</div>';
      more.hidden = true;
      return;
    }
    el.innerHTML = rows.slice(0, HS.shown).map(hsRow).join('');
    more.hidden = rows.length <= HS.shown;
    q('hsMoreT').textContent = more.hidden ? '' : '已显示 ' + Math.min(HS.shown, rows.length) + ' / ' + rows.length + ' 条';
  }
  function loadHistory() {
    return S.bridge.get('/reply/history?limit=200', 10000).then(function (j) {
      if (!j || !j.ok) throw new Error('桥应答异常');
      HS.rows = (j.rows || []).slice();
      HS.stats = j.stats || null;
      HS.shown = HS_PAGE;
      renderHistory();
    });
  }
  function mountHistory() {
    if (HS.mounted) return;
    HS.mounted = true;
    q('hsRefresh').addEventListener('click', function () {
      loadHistory().catch(function (e) {
        q('hsFlash').hidden = false;
        q('hsFlash').innerHTML = '<b style="color:#b91c1c">加载失败：' + esc(errNote(e)) + '</b>';
      });
    });
    q('hsFilter').addEventListener('click', function (e) {
      const b = e.target.closest ? e.target.closest('button[data-v]') : null;
      if (!b) return;
      HS.filter = b.getAttribute('data-v');
      HS.shown = HS_PAGE;
      renderHistory();
    });
    q('hsMoreBtn').addEventListener('click', function () { HS.shown += HS_PAGE; renderHistory(); });
    q('hsList').addEventListener('click', function (e) {
      const act = e.target.closest ? e.target.closest('[data-a="hscopy"]') : null;
      if (!act) return;
      const sid = (e.target.closest('.mc-item') || {}).getAttribute ?
        e.target.closest('.mc-item').getAttribute('data-sid') : '';
      const r = HS.rows.filter(x => x.sid === sid)[0];
      if (!r || !r.text) return;
      S.copyText(r.text).then(function (ok) {
        act.textContent = ok ? '已复制' : '复制失败，请手动选择';
        setTimeout(function () { act.textContent = '复制'; }, 2000);
      });
    });
  }

  /* ---------------- 骨架 ---------------- */
  function setMode(mode) {
    q('mcBody').hidden = mode !== 'body';
    q('mcOffline').hidden = mode !== 'offline';
  }
  function offline() {
    setMode('offline');
    /* 待回复整块依赖桥（聚合 + 本机模型），离线一并收起，只留顶栏灰条说明 */
    if (MC_TABS) MC_TABS.show('reply', false);
    q('rpDock').hidden = true;
    q('rpDock').innerHTML = '';
    RP.gotData = false;
    q('mcOffline').innerHTML = '<div class="offline-note">' + S.svgIcon('plug') + '<div><b>本地服务未运行</b>：消息明细读写收件箱（data/notifications/inbox.json）需要本地服务。服务恢复后'
      + '<button class="btn sm" type="button" data-a="reping" style="margin:0 6px">重新检测</button>。</div></div>';
    const b = q('mcOffline').querySelector('[data-a="reping"]');
    if (b) b.addEventListener('click', start);
  }
  function mount() {
    if (ST.mounted) return;
    ST.mounted = true;
    q('mcRefresh').addEventListener('click', function () { load(false).catch(function (e) { flash('刷新失败：' + errNote(e), true); }); });
    q('mcReadAll').addEventListener('click', function () {
      if (ST.busy || !ST.unread) return;
      ST.busy = 'all';
      markRead(null, true).then(function () { applyLocal(null, true); opDone('已全部标为已读（' + ST.total + ' 条）'); }).catch(opFail);
    });
    q('mcMoreBtn').addEventListener('click', function () { ST.shown += PAGE; renderList(); });
    q('mcQ').addEventListener('input', function (e) {
      F.q = String(e.target.value || '').trim().toLowerCase();
      ST.shown = PAGE;
      renderAll();
    });
    bindSeg('mcKind', 'kind');
    bindSeg('mcRead', 'read');
    bindSeg('mcTime', 'time');
    q('mcAdvTg').addEventListener('click', function () {
      F.adv = !F.adv;
      renderFilters();
    });
    q('mcList').addEventListener('click', onListClick);
    mountReplies();
    mountHistory();
    /* SSE：新消息到达（桥轮询 outbox 后扇出）防抖重拉，筛选与已读位保持不变。
     * reply-candidates 同理重拉待回复；reply-ready 只带 id（不带正文，那是隐私口径），
     * 本页自己发起的生成已在 RP.cache 里，这里只用于同步别的标签页生成的状态位。 */
    S.loadLive().then(function (live) {
      if (!live || typeof live.eventsReady !== 'function') return;
      live.eventsReady(function (es) {
        if (!es) return;
        es.addEventListener('notify', function () {
          clearTimeout(REFRESH_T);
          REFRESH_T = setTimeout(function () { load(true).catch(function () { /* 下条消息再试 */ }); }, 800);
        });
        es.addEventListener('reply-candidates', function () {
          clearTimeout(RP_T);
          RP_T = setTimeout(function () { loadReplies(true).catch(function () { /* 下一轮再试 */ }); }, 800);
        });
        es.addEventListener('reply-ready', function (ev) {
          /* SSE data 是 JSON 字符串（bus.js 的 send）；载荷只有 id 与耗时，没有正文 */
          let d = null;
          try { d = JSON.parse((ev && ev.data) || 'null'); } catch (e) { d = null; }
          const id = d && d.id ? String(d.id).slice(0, 32) : '';
          if (!id || RP.cache[id] || rpBusy(id)) return;
          const it = RP.items.filter(function (x) { return x.id === id; })[0];
          if (it) it.state = Object.assign({}, it.state, { suggested: 'ready' });
        });
        es.addEventListener('reply-sent', function (ev) {
          /* 别的标签页发出去的：载荷只有 id / 字数 / 耗时，没有正文。只补状态标签，
           * 不重画建议区——本页可能正展开着同一条，重画会把手上的文本冲掉 */
          let d = null;
          try { d = JSON.parse((ev && ev.data) || 'null'); } catch (e) { d = null; }
          const id = d && d.id ? String(d.id).slice(0, 32) : '';
          if (!id) return;
          const it = RP.items.filter(function (x) { return x.id === id; })[0];
          if (!it) return;
          it.state = Object.assign({}, it.state, { sentAt: Date.parse(d.at) || Date.now() });
          const el = q('rpList').querySelector('.rp-item[data-id="' + id + '"]');
          if (el) rpAddFlag(el, 'blue', rpSentTag(it.state.sentAt));
        });
      });
    });
  }
  function start() {
    setMode('body');
    /* 默认落在「待回复」：这是要人动手的那一块；明细是查账的，按需切 */
    if (!MC_TABS) MC_TABS = S.panelTabs('#mcTabs', { initial: 'reply' });
    S.bridge.ping(true).then(function (on) {
      if (!on) { offline(); return; }
      mount();
      /* 待回复拉取失败不打扰：它不是本页主体，收起整块即可，顶栏灰条会说桥的情况 */
      loadReplies(false).then(function () {
        try { rpFocus(rpDeepLink()); } catch (e) { /* 深链定位失败不影响清单本身 */ }
      }).catch(function () { if (MC_TABS) MC_TABS.show('reply', false); });
      loadHistory().catch(function () {
        q('hsList').innerHTML = '<div class="mc-empty">草稿历史加载失败（本机库只读通道异常不影响生成与发送）。</div>';
      });
      load(false).catch(function (e) {
        q('mcList').innerHTML = '<div class="mc-empty">消息明细加载失败：' + esc(errNote(e)) + '<br><button class="btn sm" type="button" data-a="retry">重试</button></div>';
        q('mcMore').hidden = true;
        const b = q('mcList').querySelector('[data-a="retry"]');
        if (b) b.addEventListener('click', function () { load(false).catch(function () { /* 保持重试按钮 */ }); });
      });
    });
  }

  S.boot(function () { start(); });
})();
