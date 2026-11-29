/* 案例库（壳）＋解决方案案例库视图
 *
 * 五个库同在 cases.html：#/hub 统一库（默认落地，assets/components/hub-view.js 编排四库快照）＋本页脚本是
 * 切换壳（面板显隐 / 标题 / 价值头 / 深链判库 / 新鲜度合成）＋解决方案案例库视图，另有三个视图模块——
 * industry-view.js（行业专题）、qwc-view.js（千问办公）与 intel-view.js（内部案例索引）。
 * 切库只改 hash（#/hub · #/cases · #/industry · #/qwc · #/intel），不重载页面，各库筛选态与页签原地保留；
 * 库切换条是 core.js 渲染的 .modtabs.sub，选中态由 core 跟 hash 同步。
 *
 * 解决方案案例库：Code 平台（Aone Pages）＋ OSS 发布桶的 HTML-PPT / 方案页元数据 ＋ 本地视频案例挂载 ＋ 本机 HTML 挂载
 * 只读 data/cases.js 快照；筛选 / 统计走 assets/models/cases-model.js（window.OW_CASES）；
 * 详情复用 #cust-drawer（不写客户 hash，用 #/case/<id> 深链）；预览为 iframe，被 XFO/CSP 拦时降级为新窗口打开。
 * 视频区：__CASES__.videos（tools/cases.json videos.dirs 本地挂载）——播放走本地桥 /media/video/<token>
 * 流式（seek 必需），桥离线回落 OSS 直连；#/vid/<id> 深链；演示模式不设 src（真实客户素材不外放）。 */
(function () {
  'use strict';
  const S = window.SA, M = window.OW_CASES, esc = S.esc, cdCell = S.cdCell, cdLi = S.cdLi;
  const C = window.__CASES__ || { status: 'unconfigured', cases: [] };
  const CASES = C.cases || [];
  const BY_ID = {};
  CASES.forEach(function (c) { BY_ID[c.id] = c; });
  const state = { src: 'all', type: 'all', cust: 'all', scope: 'all', q: '', sort: 'updated', vg: 'all', adv: false };

  /* ---------------- 视频案例（本地挂载） ---------------- */
  const V = C.videos || {};
  const VIDS = V.items || [];
  const V_BY_ID = {};
  VIDS.forEach(function (v) { V_BY_ID[v.id] = v; });
  const vstate = { q: '' };
  let TABS = null;
  const vidOn = !!(V.status && V.status !== 'unconfigured');
  function fmtSize(n) {
    if (!n) return '—';
    if (n >= 1024 * 1024 * 1024) return (n / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
    return Math.max(1, Math.round(n / (1024 * 1024))) + ' MB';
  }
  function fmtDur(s) {
    s = Math.round(+s || 0);
    if (!s) return '';
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, '0');
    return h ? h + ':' + String(m).padStart(2, '0') + ':' + sec : m + ':' + sec;
  }

  const SCOPE = { '对外': 'green', '内网': 'blue', '仓库': 'tbd', '本机': 'tbd' };
  const SRC_T = { oss: 'OSS', code: 'Code', codeup: 'Codeup', local: '本机' };
  const PREVIEW_MS = 9000;

  function day(s) { return s ? String(s).slice(0, 10) : '—'; }
  function localTime(s) { const d = s ? new Date(String(s).replace(' ', 'T')) : null; return d && !isNaN(d) ? d.toLocaleString('zh-CN', { hour12: false }).slice(0, -3) : '—'; }
  function scopeTag(sc) { return '<span class="tag ' + (SCOPE[sc] || '') + '">' + esc(sc) + '</span>'; }
  function srcTags(c) { return (c.srcs || []).map(function (s) { return '<span class="tag">' + esc(SRC_T[s] || s) + '</span>'; }).join(''); }
  function share(c) { return M.shareUrl(c); }
  function unconfigured() { return C.status === 'unconfigured' || (!CASES.length && !C.fetchedAt); }

  /* ---------------- 新鲜度 / 状态 ---------------- */
  /* 条目返回给壳层与另三库合成一次 setFresh：四库同页，顶栏只有一条数据徽标 */
  function freshItems() {
    if (unconfigured()) return [{ label: '案例库', bad: true, hint: '未配置 · 见页面配置指引' }];
    const ss = C.sources || {};
    const item = function (label, s, hint) {
      return { label: label + ' ' + (s.count || 0) + ' 个', fetchedAt: s.at || C.fetchedAt, warnMs: 7 * 86400000,
        bad: s.status === 'error', note: s.status === 'ok' ? '' : (s.note || s.status), hint: hint };
    };
    const items = [
      item('Code 平台案例', ss.code || {}, 'a1 CLI · NCS 登录态 · ' + S.fresh.note('cases')),
      item('OSS 案例', ss.oss || {}, 'ossutil · 本机配置 · ' + S.fresh.note('cases')),
      { label: 'Codeup', bad: true, note: (ss.codeup || {}).note || '未接入', hint: 'P2：需云效个人访问令牌' }
    ];
    const lc = ss.local || {};
    if (lc.status && lc.status !== 'unconfigured')
      items.push(item('本机挂载', lc, 'pages 下的本地产物 · tools/cases.json local.dirs · ' + S.fresh.note('cases')));
    if (vidOn) {
      items.push(item('视频案例挂载', { count: V.count, at: V.at, status: V.status, note: V.note },
        '本地目录扫描 · tools/cases.json videos.dirs · 播放走本地桥 /media/video · ' + S.fresh.note('cases')));
    }
    return items;
  }
  function renderNote() {
    const el = document.getElementById('csNote');
    if (unconfigured()) {
      el.innerHTML = '<div class="card pad ld-setup"><b>尚未接入案例库</b>'
        + '<ol><li>复制 <code>tools/cases.json.example</code> 为 <code>tools/cases.json</code></li>'
        + '<li>填入 Code 平台仓库白名单（<code>code.repos</code>，<code>mode</code> 为 <code>site</code> 整仓一案例 / <code>collection</code> 一级目录一案例）与 OSS 桶（<code>oss.bucket</code> / 对外域名 <code>publicBase</code>）</li>'
        + '<li>确认 a1 已登录 NCS、ossutil 已配置，然后在<a href="datasource.html">数据源页</a>立即更新「案例库」</li>'
        + '<li>只想挂本机产物：把 HTML 放进 <code>pages/</code> 下的归档目录，填 <code>local.dirs</code> 即可（链接相对 <code>pages/</code>，不做对外分享）</li></ol></div>';
      document.getElementById('csMain').hidden = true;
      return;
    }
    el.innerHTML = C.status === 'ok' ? '' : '<div class="note" style="margin-top:12px"><b>部分源降级：</b>' + esc(C.note || '沿用上次成功结果') + '</div>';
  }
  function renderBar() {
    const el = document.getElementById('csBar');
    el.innerHTML = '<button type="button" class="rfbtn" id="csRfr">↻ 刷新案例库</button>'
      + '<span class="hint dim" id="csBridge" style="font-size:var(--fs-sub)">本地桥检测中…</span>'
      + S.tipChip('采集口径', '一个案例 = 一个发布单元：Code 平台按仓库（site）或发布根一级目录（collection），OSS 按桶内一级目录，本机挂载按 local.dirs 下一级目录/一级 html。\n标题取 html 的 title / og:title / 首个 h1，按 etag 或文件大小缓存，未变化不重读。\n同一份材料跨渠道按目录名合并，标题完全相同且来源不重叠的也会合并（aliases 可手工并键）。\n只存元数据，不存 html 正文。');
    const btn = document.getElementById('csRfr'), tip = document.getElementById('csBridge');
    S.bridge.ping().then(function (on) {
      tip.textContent = on ? '本地服务在线 · 点击直接重跑采集' : '本地服务未运行 · 正在显示上次成功的结果';
      btn.disabled = !on;
      if (!on) return;
      btn.addEventListener('click', function () {
        btn.disabled = true; tip.textContent = '采集中（Code 平台 + OSS，约 1–2 分钟）…';
        S.bridge.post('/refresh', { group: 'cases' }, 900000).then(function (j) {
          if (j && j.ok) { tip.textContent = '刷新完成，重新加载…'; setTimeout(function () { location.reload(); }, 600); return; }
          btn.disabled = false; tip.textContent = '刷新失败：' + ((j && j.note) || '未知错误');
        });
      });
    });
  }

  /* ---------------- 指标条 / 筛选 / 卡片 ---------------- */
  /* 指标与页头文案 / 刷新按钮同一行：完整口径文案进 title 悬浮提示 */
  function renderKpis() {
    const st = C.stats || M.stats(CASES);
    const by = st.bySrc || {};
    const shareable = CASES.filter(share).length;
    const stat = function (n, l, tip, color) {
      return '<span class="cs-stat"' + (tip ? ' title="' + esc(tip) + '"' : '') + '><b' + (color ? ' style="color:' + color + '"' : '') + '>' + n + '</b>' + l + '</span>';
    };
    document.getElementById('csKpis').innerHTML =
      stat(st.total || CASES.length, '案例总数', 'Code ' + (by.code || 0) + ' · OSS ' + (by.oss || 0) + (by.local ? ' · 本机 ' + by.local : '') + ' · 跨渠道合并 ' + CASES.filter(function (c) { return (c.srcs || []).length > 1; }).length + ' 条')
      + stat(st.recent30 || 0, '近 30 天更新', 'Code 平台按仓库最近活跃计（无逐文件时间）')
      + stat(st.customers || 0, '关联客户', CASES.filter(function (c) { return c.cust; }).length + ' 条已归属客户池；点击客户名看画像')
      + stat(shareable, '可对外分享', 'OSS 对外渠道；POC 类 ' + (st.pocPublic || 0) + ' 条' + (st.pocPublic ? '（复制前二次确认）' : ''), st.pocPublic ? '#e11d48' : null)
      + (vidOn ? stat(V.count || 0, '视频案例',
        (V.groups || []).length + ' 个案例集 · 对外链接 ' + VIDS.filter(function (v) { return v.oss; }).length + ' 条 · 本地挂载经桥播放（桥离线回落 OSS 直连）') : '');
  }
  /* 一组分面 = 标签 + chips，包成一个 .cs-fgrp：窄屏整组换行，标签不会贴住上一组的末个 chip */
  function chips(f, label, pairs) {
    return '<span class="cs-fgrp"><span class="cs-fl">' + label + '</span>' + pairs.map(function (p) {
      return '<button type="button" class="chip' + (state[f] === p[0] ? ' active' : '') + '" data-f="' + f + '" data-v="' + esc(p[0]) + '">' + esc(p[1]) + (p[2] != null ? '<span class="c">' + p[2] + '</span>' : '') + '</button>';
    }).join('') + '</span>';
  }
  /* 主筛（常显）：平台 + 可见范围——都是「这材料发在哪、能不能给客户看」的一条轴。
   * 类型 / 客户 / 排序分面多、用得少，收进「筛选 ▾」默认折叠，有生效项时按钮带计数。 */
  function cntOf(f, v) {
    return CASES.filter(function (c) { return f === 'src' ? (c.srcs || []).indexOf(v) >= 0 : f === 'scope' ? (c.links || []).some(function (l) { return l.scope === v; }) : c[f] === v; }).length;
  }
  function renderFilters() {
    const srcPairs = [['all', '全部', CASES.length], ['code', 'Code 平台', cntOf('src', 'code')], ['oss', 'OSS', cntOf('src', 'oss')]];
    if (cntOf('src', 'local')) srcPairs.push(['local', '本机', cntOf('src', 'local')]);
    const scopePairs = [['all', '全部'], ['对外', '对外', cntOf('scope', '对外')], ['内网', '内网', cntOf('scope', '内网')], ['仓库', '仅仓库', cntOf('scope', '仓库')]];
    if (cntOf('scope', '本机')) scopePairs.push(['本机', '本机', cntOf('scope', '本机')]);
    document.getElementById('csFilters').innerHTML = chips('src', '平台', srcPairs) + chips('scope', '可见范围', scopePairs);
    renderAdv();
  }
  function advCount() {
    return (state.type !== 'all' ? 1 : 0) + (state.cust !== 'all' ? 1 : 0) + (state.sort !== 'updated' ? 1 : 0);
  }
  function renderAdv() {
    const el = document.getElementById('csAdv'), tg = document.getElementById('csAdvTg');
    if (!el || !tg) return;
    const types = M.TYPES.filter(function (t) { return cntOf('type', t); });
    const custList = Array.from(new Set(CASES.map(function (c) { return c.cust; }).filter(Boolean))).sort(function (a, b) { return a.localeCompare(b, 'zh'); });
    el.classList.toggle('on', state.adv);
    el.innerHTML = chips('type', '类型', [['all', '全部']].concat(types.map(function (t) { return [t, t, cntOf('type', t)]; })))
      + chips('cust', '客户', [['all', '全部']].concat(custList.map(function (c) { return [c, c, cntOf('cust', c)]; })))
      + '<select class="chip" id="cs-sort" aria-label="排序"><option value="updated"' + (state.sort === 'updated' ? ' selected' : '') + '>按更新时间</option><option value="title"' + (state.sort === 'title' ? ' selected' : '') + '>按标题</option></select>';
    const n = advCount();
    tg.setAttribute('aria-expanded', state.adv ? 'true' : 'false');
    tg.textContent = state.adv ? '收起 ▴' : (n ? '筛选 ' + n + ' ▾' : '筛选 ▾');
    tg.classList.toggle('active', !!n);
  }
  function current() {
    return M.query(CASES, { q: state.q, src: state.src === 'all' ? '' : state.src, type: state.type === 'all' ? '' : state.type, cust: state.cust === 'all' ? '' : state.cust, scope: state.scope === 'all' ? '' : state.scope, sort: state.sort });
  }
  /* 案例卡统一走原子组件（assets/components/atoms.js）：标签 / 客户 chip / 入口与分享链接同一份 */
  function card(c) { return S.atom.caseCard(c); }
  function renderGrid() {
    const list = current(), el = document.getElementById('csGrid');
    if (S.atom && !S.atom.enabled('case-card')) {
      el.innerHTML = '<div class="note" style="margin:6px 0 0">案例卡能力已关闭：到 <a href="settings.html#plugins">系统设置 · 能力与页面</a> 打开后可继续浏览。</div>';
      return;
    }
    el.innerHTML = list.length ? list.map(card).join('')
      : '<div class="note" style="margin:6px 0 0">没有匹配的案例。清空筛选或换个关键词（标题 / 客户 / 页面名 / 仓库名均可搜）。</div>';
  }

  /* ---------------- 视频案例区 ---------------- */
  function vQuery() {
    const q = vstate.q.trim().toLowerCase();
    return VIDS.filter(function (v) {
      if (state.vg !== 'all' && v.group !== state.vg) return false;
      if (!q) return true;
      return q.split(/\s+/).every(function (w) { return (v.title + ' ' + v.group + ' ' + v.file).toLowerCase().indexOf(w) >= 0; });
    });
  }
  function renderVidFilters() {
    const groups = V.groups || [];
    document.getElementById('vidFilters').innerHTML =
      chips('vg', '案例集', [['all', '全部', VIDS.length]].concat(groups.map(function (g) { return [g.name, g.name, g.count]; })))
      + '<span class="hint dim" id="vidBridge" style="font-size:var(--fs-sub);margin-left:auto">本地桥检测中…</span>';
    const tip = document.getElementById('vidBridge');
    S.bridge.ping().then(function (on) {
      tip.textContent = on ? '本地桥在线 · 视频即点即播' : '本地桥未运行 · 有 OSS 对外链接的可回落直连播放';
    });
  }
  function vidCard(v) {
    const dur = fmtDur(v.dur);
    return '<article class="vid-card">'
      + '<div class="vid-facade" data-vid="' + esc(v.id) + '" role="button" tabindex="0" aria-label="播放 ' + esc(v.title) + '">'
      + (v.cover ? '<img class="vid-poster" src="' + esc(S.safeUrl(v.cover)) + '" alt="" loading="lazy" decoding="async">' : '')
      + '<span class="vid-grp">' + esc(v.group) + '</span>'
      + '<span class="vid-play"><svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg></span>'
      + (dur ? '<span class="vid-dur">' + esc(dur) + '</span>' : '')
      + '</div>'
      + '<h4 title="' + esc(v.title) + '">' + esc(v.title) + '</h4>'
      + '<div class="cs-meta"><span class="dim">' + esc(fmtSize(v.size)) + '</span><span>' + day(v.mtime) + '</span>'
      + (v.oss ? '<span class="tag green">对外</span>' : '<span class="tag">仅本地</span>') + '</div>'
      + '<div class="cs-act">'
      + '<button type="button" class="rfbtn" data-vid="' + esc(v.id) + '">播放</button>'
      + (v.oss ? '<a class="rfbtn" href="' + esc(S.safeUrl(v.oss.open)) + '" target="_blank" rel="noopener noreferrer">OSS ↗</a>'
        + '<button type="button" class="rfbtn" data-vcopy="' + esc(v.id) + '">复制链接</button>' : '')
      + '</div></article>';
  }
  function renderVidGrid() {
    const el = document.getElementById('vidGrid'), note = document.getElementById('vidNote');
    const list = vQuery();
    note.innerHTML = V.status === 'error' ? '<div class="note" style="margin:6px 0 0"><b>视频挂载异常：</b>' + esc(V.note || '目录不可读') + '</div>'
      : (!list.length ? '<div class="note" style="margin:6px 0 0">没有匹配的视频。</div>' : '');
    el.innerHTML = list.map(vidCard).join('');
  }
  function initVideo() {
    if (!vidOn) return; /* 未配置源即隐藏（tab 按钮保持 hidden，panelTabs 自动收起整条 tab 栏） */
    const tab = document.getElementById('csTabVideos');
    tab.hidden = false;
    tab.innerHTML = '视频案例' + (V.count ? '<span class="qcnt">' + (V.count || 0) + '</span>' : '');
    document.getElementById('vidTotal').textContent = (V.count || 0) + ' 个视频 · ' + (V.groups || []).length + ' 个案例集';
    renderVidFilters();
    renderVidGrid();
  }

  /* ---------------- 播放模态（居中，#/vid/<id> 深链） ---------------- */
  function ensureVidModal() {
    if (document.getElementById('vidModal')) return;
    const m = document.createElement('div');
    m.id = 'vidModal';
    m.className = 'vid-modal';
    m.setAttribute('aria-hidden', 'true');
    m.innerHTML = '<div class="vm-mask" data-vm-close></div>'
      + '<div class="vm-box" role="dialog" aria-modal="true" aria-label="视频播放">'
      + '<div class="vm-head"><b id="vmTitle"></b><span id="vmTags"></span>'
      + '<button type="button" class="vm-x" data-vm-close aria-label="关闭视频">✕</button></div>'
      + '<video id="vmPlayer" controls preload="metadata" playsinline></video>'
      + '<div class="vm-demo">演示模式：视频为真实客户素材，内容不外放；退出演示模式后可播放。</div>'
      + '<div class="vm-foot"><span id="vmMeta" class="dim"></span><span id="vmActs"></span></div>'
      + '</div>';
    document.body.appendChild(m);
    m.addEventListener('click', function (e) { if (e.target.closest('[data-vm-close]')) closeVideo(); });
  }
  function openVideo(id, viaRoute) {
    const v = V_BY_ID[id];
    if (!v) return;
    if (TABS) TABS.set('videos'); /* 深链 / 卡片播放都先切到视频案例区 */
    ensureVidModal();
    const m = document.getElementById('vidModal');
    document.getElementById('vmTitle').textContent = v.title;
    document.getElementById('vmTags').innerHTML = '<span class="tag b">' + esc(v.group) + '</span>'
      + (v.oss ? '<span class="tag green">OSS 对外</span>' : '<span class="tag">仅本地挂载</span>');
    const dur = fmtDur(v.dur);
    document.getElementById('vmMeta').textContent = [dur, fmtSize(v.size), day(v.mtime), v.ext.replace('.', '').toUpperCase()].filter(Boolean).join(' · ');
    document.getElementById('vmActs').innerHTML = (v.oss
      ? '<a class="rfbtn" href="' + esc(S.safeUrl(v.oss.open)) + '" target="_blank" rel="noopener noreferrer">OSS 新窗口 ↗</a>'
        + '<button type="button" class="rfbtn" data-vcopy="' + esc(v.id) + '" id="vmCopy">复制对外链接</button>' : '');
    const player = document.getElementById('vmPlayer');
    const demo = document.documentElement.classList.contains('demo');
    if (demo) {
      player.removeAttribute('src'); /* 演示模式：不取流（真实客户素材） */
    } else {
      S.bridge.ping().then(function (on) {
        const base = on ? (S.bridge.state().base || '') : '';
        const src = base ? base + v.url : (v.oss && v.oss.open) || '';
        if (!src) {
          document.getElementById('vmMeta').textContent = '本地桥未运行，且该视频仅本地挂载——启动本地服务后可播。';
          return;
        }
        player.src = S.safeUrl(src);
        /* 取流失败别黑屏静默：把原因写进模态脚行（文件被移动 / 桥重启 / 解码不支持） */
        player.onerror = function () {
          document.getElementById('vmMeta').textContent = '视频取流失败' + (player.error ? '（code ' + player.error.code + '）' : '')
            + '：文件可能被移动或本地服务已重启，重跑刷新可校正；有 OSS 对外链接的可走「OSS 新窗口」。';
        };
        const p = player.play();
        if (p && p.catch) p.catch(function () { /* 自动播放被拒则等用户点播放键 */ });
      });
    }
    m.classList.add('on');
    m.setAttribute('aria-hidden', 'false');
    const nh = '#/vid/' + encodeURIComponent(id);
    if (!viaRoute && location.hash !== nh) location.hash = nh;
  }
  function closeVideo(viaRoute) {
    const m = document.getElementById('vidModal');
    if (!m || !m.classList.contains('on')) return;
    const player = document.getElementById('vmPlayer');
    try { player.pause(); } catch (e) { /* 已停 */ }
    player.removeAttribute('src');
    try { player.load(); } catch (e) { /* 释放缓冲 */ }
    m.classList.remove('on');
    m.setAttribute('aria-hidden', 'true');
    if (!viaRoute && location.hash.indexOf('#/vid/') === 0) location.hash = '';
  }
  function copyVideo(id, btn) {
    const v = V_BY_ID[id], url = v && v.oss && v.oss.share;
    if (!url) return;
    copyText(url).then(function (ok) {
      const old = btn.textContent;
      btn.textContent = ok ? '已复制' : '复制失败';
      btn.title = ok ? url : '浏览器拒绝写入剪贴板，请手动复制：' + url;
      setTimeout(function () { btn.textContent = old; }, 1600);
    });
  }

  /* ---------------- 详情抽屉（复用 #cust-drawer，#/case/<id> 深链） ---------------- */
  const FOOT = '来源：Code 平台（a1 CLI · Aone Pages）＋ OSS 发布桶（ossutil）· 数据 ' + localTime(C.fetchedAt) + '。只存元数据（标题 / 路径 / 链接），不存 html 正文；「对外」链接才可用于客户。';
  function linkRow(l) {
    const extra = l.repo ? '仓库 ' + l.repo + (l.path ? ' · ' + l.path : '') : l.bucket ? 'oss://' + l.bucket + '/' + l.path : '';
    /* cdLi 的第一列会转义，渠道徽标与链接都放第二列 */
    return cdLi(SRC_T[l.src] || l.src,
      scopeTag(l.scope) + ' <a href="' + esc(S.safeUrl(l.url)) + '" target="_blank" rel="noopener noreferrer">' + esc(l.url) + ' ↗</a>'
      + (l.alt ? ' · <a href="' + esc(S.safeUrl(l.alt)) + '" target="_blank" rel="noopener noreferrer">OSS 原生地址 ↗</a>' : '')
      + (extra ? '<div class="dim" style="font-size:var(--fs-meta);margin-top:2px">' + esc(extra) + '</div>' : ''));
  }
  function openCase(id, viaRoute) {
    const c = BY_ID[id];
    if (!c) return;
    if (TABS) TABS.set('cases');
    const dr = document.getElementById('cust-drawer');
    document.getElementById('cd-name').textContent = c.title;
    document.getElementById('cd-pool').textContent = (c.cust ? '关联客户：' + c.cust + ' · ' : '') + '类型 ' + c.type + ' · ' + (c.pageCount || 1) + ' 个页面';
    document.getElementById('cd-badges').innerHTML = '<span class="tag b">' + esc(c.type) + '</span>' + srcTags(c)
      + (c.links || []).map(function (l) { return scopeTag(l.scope); }).join('')
      + (c.pocPublic ? '<span class="tag" style="background:#fdecef;color:#e11d48">POC 对外 · 不对客</span>' : '');
    const B = [];
    if (c.desc) B.push('<div class="cd-dyn" style="margin-bottom:14px">' + esc(c.desc) + '</div>');
    B.push('<div class="cd-sec"><h4>访问渠道</h4></div>' + (c.links || []).map(linkRow).join('')
      + cdLi('更新时间', day(c.updatedAt) + (c.updatedBasis === 'repo' ? '（仓库最近活跃）' : '')));
    const sh = share(c);
    B.push('<div class="cd-sec"><h4>预览' + S.tipIcon('内嵌预览按需加载：站点禁止 iframe 嵌入（X-Frame-Options / CSP）、被内网安全网关拦截或需登录时会失败，此时用「新窗口打开」。') + '</h4></div>'
      + '<div class="cs-prev" id="csPrevWrap" data-src="' + esc(S.safeUrl(c.entry.url)) + '">'
      + '<div class="cs-prev-idle"><button type="button" class="rfbtn" id="csPrevBtn">加载预览</button>'
      + '<a class="rfbtn" href="' + esc(S.safeUrl(c.entry.url)) + '" target="_blank" rel="noopener noreferrer">新窗口打开 ↗</a></div>'
      + '<div class="cs-prev-down"><b>无法内嵌预览</b><div class="dim">站点禁止 iframe 嵌入、被安全网关拦截、需要登录或加载超时</div>'
      + '<a class="rfbtn" style="margin-top:10px" href="' + esc(S.safeUrl(c.entry.url)) + '" target="_blank" rel="noopener noreferrer">新窗口打开 ↗</a></div></div>');
    if ((c.pages || []).length) {
      B.push('<div class="cd-sec"><h4>目录内页面（' + c.pages.length + (c.pageCount > c.pages.length ? ' / 共 ' + c.pageCount : '') + '）</h4></div>'
        + c.pages.map(function (p) { return cdLi(esc(p.title), '<a href="' + esc(S.safeUrl(p.url)) + '" target="_blank" rel="noopener noreferrer">' + esc(p.path) + ' ↗</a>'); }).join(''));
    }
    if (c.cust) {
      const known = !!(window.__CUST_PROFILES__ || {})[c.cust];
      const canOpen = known && S.atom.enabled('cust-profile');
      B.push('<div class="cd-sec"><h4>客户</h4></div><div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center">'
        + S.atom.custChip(c.cust, { openable: known, naTitle: '不在客户池，无画像' })
        + (canOpen ? '<span class="dim" style="font-size:var(--fs-sub)">点击查看客户画像</span>'
          : '<span class="dim" style="font-size:var(--fs-sub)">' + (known ? '客户画像能力已关闭' : '不在客户池，无画像') + '</span>') + '</div>');
    }
    document.getElementById('cd-body').innerHTML = B.join('');
    dr.querySelector('.cd-foot').innerHTML = FOOT + (sh ? ' <button type="button" class="rfbtn" style="margin-left:6px" data-copy="' + esc(c.id) + '">复制对外链接</button>' : '');
    document.getElementById('cust-mask').classList.add('on');
    dr.classList.add('on');
    dr.setAttribute('aria-hidden', 'false');
    document.getElementById('cd-body').scrollTop = 0;
    /* 预览按需加载：点「加载预览」才建 iframe；到点未渲染出内容即降级为「新窗口打开」
       （被内网安全网关拦截的域名会返回错误页并触发 load，故 load 不等于成功） */
    const pw = document.getElementById('csPrevWrap'), pb = document.getElementById('csPrevBtn');
    if (pw && pb) pb.addEventListener('click', function () {
      pb.disabled = true; pb.textContent = '加载中…'; pw.classList.add('loading');
      const f = document.createElement('iframe');
      f.id = 'csPrev'; f.title = '案例预览'; f.referrerPolicy = 'no-referrer';
      const t = setTimeout(function () { pw.classList.add('down'); }, PREVIEW_MS);
      f.addEventListener('load', function () {
        try {
          const d = f.contentDocument;
          if (d && d.body && d.body.children.length) clearTimeout(t);
        } catch (e) { /* 跨域：无法验证，保留超时降级 */ }
      });
      pw.insertBefore(f, pw.firstChild);
      f.src = pw.dataset.src;
    });
    const nh = '#/case/' + encodeURIComponent(id);
    if (!viaRoute && location.hash !== nh) location.hash = nh;
  }
  function closeCase(viaRoute) {
    const dr = document.getElementById('cust-drawer');
    if (!dr) return;
    /* 抽屉与客户画像共用，core 的 Esc 先一步摘掉 .on：不能因此跳过 hash 清理，
     * 否则 #/case/<id> 残留在地址栏，刷新又把详情开回来 */
    if (dr.classList.contains('on')) {
      const f = document.getElementById('csPrev');
      if (f) f.src = 'about:blank';
      document.getElementById('cust-mask').classList.remove('on');
      dr.classList.remove('on');
      dr.setAttribute('aria-hidden', 'true');
    }
    if (!viaRoute && location.hash.indexOf('#/case/') === 0) location.hash = '';
  }
  function applyRoute() {
    const m = /^#\/case\/(.+)$/.exec(location.hash || '');
    if (m && BY_ID[decodeURIComponent(m[1])]) {
      if (TABS) TABS.set('cases'); /* 深链进入案例时回到案例 Tab（构建历程可能被持久化） */
      openCase(decodeURIComponent(m[1]), true); return true;
    }
    if (location.hash.indexOf('#/case/') === 0) closeCase(true);
    const vm = /^#\/vid\/(.+)$/.exec(location.hash || '');
    if (vm && V_BY_ID[decodeURIComponent(vm[1])]) {
      if (TABS && vidOn) TABS.set('videos');
      openVideo(decodeURIComponent(vm[1]), true); return true;
    }
    if (location.hash.indexOf('#/vid/') === 0) closeVideo(true);
    return false;
  }

  /* ---------------- 复制对外链接（POC 二次确认） ---------------- */
  /* 剪贴板：异步 API 需要文档聚焦（无头 / 后台标签会被拒），失败回落 execCommand */
  function legacyCopy(t) {
    const ta = document.createElement('textarea');
    ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
    return ok;
  }
  function copyText(t) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(t).then(function () { return true; }, function () { return legacyCopy(t); });
    }
    return Promise.resolve(legacyCopy(t));
  }
  async function onCopy(id, btn) {
    const c = BY_ID[id], url = c && share(c);
    if (!url) return;
    if (c.pocPublic) {
      const ok = await OWGlass.confirm({
        title: '复制 POC 对外链接？',
        message: '这是 POC 类材料且发布在对外渠道。口径红线「POC 不对客」——确认要复制对外链接？',
        okText: '仍要复制',
        tone: 'danger'
      });
      if (!ok) return;
    }
    copyText(url).then(function (ok) {
      const old = btn.textContent;
      btn.textContent = ok ? '已复制' : '复制失败';
      btn.title = ok ? url : '浏览器拒绝写入剪贴板，请从详情抽屉手动复制：' + url;
      setTimeout(function () { btn.textContent = old; }, 1600);
    });
  }

  /* ---------------- 五库切换壳（统一库 / 案例库 / 行业专题 / 千问办公 / 内部案例索引） ---------------- */
  const SRC_LIBS = ['cases', 'industry', 'qwc', 'intel'];
  const LIBS = ['hub'].concat(SRC_LIBS); /* hub（统一库）排最前：cases.html 默认落地 */
  const VIEWS = {};
  let LIB = '';
  let TITLE = '案例库', DOCTITLE = '案例库';
  function libPanel(id) { return document.querySelector('.cslib[data-lib="' + id + '"]'); }
  /* 库可见性＝插件/能力开关（与 core 子库条同一口径）；案例库本体被关时仍可进子库。
   * hub（统一库）没有独立能力键：任一来源库开着就可见（条目再按各库能力过滤）。 */
  function libOn(id) { return id === 'hub' ? SRC_LIBS.some(function (x) { return S.pageVisible(x); }) : S.pageVisible(id); }
  function firstLib() {
    for (let i = 0; i < LIBS.length; i++) if (libPanel(LIBS[i]) && libOn(LIBS[i])) return LIBS[i];
    /* 来源库全关：退回统一库通用壳（空态），不留一个被摘掉面板的白页 */
    return libPanel('hub') ? 'hub' : 'cases';
  }
  /* 统一库空态：来源库全关时不渲染筛选器，换成接入指引 */
  function syncHubEmpty() {
    const empty = document.getElementById('hbEmpty'), root = document.getElementById('hbRoot');
    if (!empty || !root) return;
    const any = SRC_LIBS.some(function (x) { return libOn(x); });
    empty.hidden = any;
    root.hidden = !any;
  }
  function sayTitle() {
    const h = document.getElementById('title');
    if (h) h.textContent = TITLE;
    document.title = DOCTITLE + ' · 个人本体工作台';
  }
  /* 案例库自己的标题跟内层页签走。retitle 时按当前页签重算而不是回放变量：
   * 三个视图 init 都会经 CTX.title 写一次标题，回放会把最后 init 的那库留在顶栏上 */
  function casesTitle(id) {
    TITLE = id === 'build' ? '案例库 · 构建历程' : '案例库';
    DOCTITLE = id === 'build' ? '构建历程' : '案例库';
  }
  /* 视图报自己的页签标题（顶栏与浏览器标题由壳层统一写，四库同页只有一处出口） */
  const CTX = { title: function (t) { if (t) { TITLE = t; DOCTITLE = t; } sayTitle(); } };
  function showLib(id) {
    if (!id || !libPanel(id) || !libOn(id)) id = firstLib();
    if (id === LIB) return;
    const prev = VIEWS[LIB];
    if (prev && prev.close) prev.close(); /* 切库前收掉上一库的抽屉 / 弹层 / 放映层与卡面视频 */
    LIB = id;
    LIBS.forEach(function (k) { const p = libPanel(k); if (p) p.hidden = k !== id; });
    document.body.dataset.cslib = id;
    /* 构建历程只属于案例库面板：body 标记跟着库走，别把别的库页头一起藏了 */
    if (id === 'cases') { if (TABS) document.body.dataset.cstab = TABS.active; }
    else delete document.body.dataset.cstab;
    if (S.sceneSet) S.sceneSet(id); /* 价值头换成当前库的通用口径 */
    const v = VIEWS[id];
    if (v && v.retitle) v.retitle();
    else { TITLE = '案例库'; DOCTITLE = '案例库'; sayTitle(); }
    /* 面板由 hidden 转可见：卡面视频的 IntersectionObserver 不一定会重放，进视口的主动补挂一次 */
    if (v && v.resume) v.resume();
    /* 换库回到顶部，别沿用上一个库的滚动深度（滚动归 window） */
    window.scrollTo(0, 0);
  }
  function libOfHash() {
    const h = location.hash || '';
    const m = /^#\/([a-z][a-z0-9-]*)(?:[/?]|$)/.exec(h);
    if (m && LIBS.indexOf(m[1]) >= 0) return m[1];
    /* 详情深链沿用既有前缀：#/case/<id>、#/vid/<id> 属案例库（#/industry/* 已被上面命中） */
    if (h.indexOf('#/case/') === 0 || h.indexOf('#/vid/') === 0) return 'cases';
    return '';
  }
  function route() {
    const lib = libOfHash();
    if (lib) showLib(lib);
    const v = VIEWS[LIB];
    if (v && v.applyRoute) v.applyRoute();
  }
  /* 四库的新鲜度条目合成一次：顶栏只有一条数据徽标，明细里按库分行 */
  function composeFresh(withCases) {
    const items = withCases ? freshItems() : [];
    LIBS.forEach(function (id) {
      if (id === 'cases' || !VIEWS[id] || !VIEWS[id].fresh) return;
      (VIEWS[id].fresh() || []).forEach(function (it) { items.push(it); });
    });
    S.setFresh(items);
  }

  /* ---------------- 案例库视图接线 ---------------- */
  function bind() {
    document.getElementById('cs-q').addEventListener('input', function (e) { state.q = e.target.value; renderGrid(); });
    if (vidOn) document.getElementById('vid-q').addEventListener('input', function (e) { vstate.q = e.target.value; renderVidGrid(); });
    document.addEventListener('change', function (e) { if (e.target.id === 'cs-sort') { state.sort = e.target.value; renderAdv(); renderGrid(); } });
    /* 监听 document：详情抽屉挂在 body 下（core.js 注入），其中的复制 / 客户 chips 也要能响应；
     * 卡片与筛选 chip 则限定在本库面板内——另两库同页，也用 data-f / data-case / data-vid */
    document.addEventListener('click', function (e) {
      if (e.target.closest('#csAdvTg')) { state.adv = !state.adv; renderAdv(); return; }
      const f = e.target.closest('#csRoot [data-f]');
      if (f) {
        state[f.dataset.f] = f.dataset.v;
        renderFilters(); renderGrid();
        if (f.dataset.f === 'vg') { renderVidFilters(); renderVidGrid(); }
        return;
      }
      const cp = e.target.closest('[data-copy]');
      if (cp) { e.stopPropagation(); onCopy(cp.dataset.copy, cp); return; }
      const vcp = e.target.closest('[data-vcopy]');
      if (vcp) { e.stopPropagation(); copyVideo(vcp.dataset.vcopy, vcp); return; }
      if (e.target.closest('a')) return;
      /* 卡内客户 chip 归 core（开客户画像）：卡片自身也是 data-case，不放过就会把详情抽屉叠上去 */
      if (e.target.closest('[data-cust]')) return;
      const vd = e.target.closest('#csRoot [data-vid]');
      if (vd) { openVideo(vd.dataset.vid); return; }
      const card = e.target.closest('#csRoot [data-case]');
      if (card) openCase(card.dataset.case);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      if (e.target.closest && e.target.closest('[data-cust],a,button')) return;
      const card = e.target.closest && e.target.closest('#csRoot .cs-card[data-case]');
      if (card) { e.preventDefault(); openCase(card.dataset.case); }
      const vf = e.target.closest && e.target.closest('#csRoot .vid-facade');
      if (vf) { e.preventDefault(); openVideo(vf.dataset.vid); }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (location.hash.indexOf('#/case/') === 0) closeCase();
      if (location.hash.indexOf('#/vid/') === 0) closeVideo();
    });
  }

  S.boot(function () {
    /* hub 是通用壳：来源库全关时也保留面板，由空态指引接入（capGate 对整页的拦截不变） */
    LIBS.forEach(function (id) {
      if (id === 'hub') return;
      const p = libPanel(id); if (p && !libOn(id)) p.remove();
    });
    /* 案例库本体也可能被单独关掉（只留两个子库）：面板已摘，别再往里面渲染 */
    const casesOn = libOn('cases');
    if (casesOn) {
      renderNote();
      renderBar();
      /* Tab 先接线：构建历程是静态内容，案例源未配置时也应可达（对外讲解不依赖本机案例数据） */
      TABS = S.panelTabs('#csRoot', {
        persist: 'cases',
        onChange: function (id) {
          document.body.dataset.cstab = id;
          casesTitle(id);
          sayTitle();
        }
      });
      VIEWS.cases = {
        retitle: function () { casesTitle(TABS ? TABS.active : 'cases'); sayTitle(); },
        applyRoute: applyRoute, fresh: freshItems,
        close: function () { closeCase(true); closeVideo(true); }
      };
      if (!unconfigured()) {
        renderKpis();
        renderFilters();
        renderGrid();
        initVideo();
        bind();
      } else if (TABS) TABS.show('cases', false);
    }
    /* 四个子库视图：同页只 boot 一次，由壳层起；能力关闭时整块面板已摘掉。
     * 统一库（hub）最后 init：三个子库 init 时先注册各自的 hub 复用接口（卡片渲染与详情弹层）。 */
    if (libOn('industry') && window.OW_IND_VIEW) { VIEWS.industry = window.OW_IND_VIEW; window.OW_IND_VIEW.init(CTX); }
    if (libOn('qwc') && window.OW_QWC_VIEW) { VIEWS.qwc = window.OW_QWC_VIEW; window.OW_QWC_VIEW.init(CTX); }
    if (libOn('intel') && window.OW_INTEL_VIEW) { VIEWS.intel = window.OW_INTEL_VIEW; window.OW_INTEL_VIEW.init(CTX); }
    /* 统一库的 mine 适配：cases 面板被关 / 源未配置时不提供（hub 里 mine 条目同口径隐藏）。
     * open 一律 viaRoute=true：不写 hash，否则 hashchange 会把整页路由拽回旧案例库面板；
     * 打开后把顶栏标题改回统一库（openCase/openVideo 内部会按 cases 页签写一次标题）。 */
    window.OW_HUB_MINE = casesOn && !unconfigured()
      ? {
        openCase: function (id) { openCase(id, true); if (VIEWS.hub && VIEWS.hub.retitle) VIEWS.hub.retitle(); },
        openVideo: function (id) { openVideo(id, true); if (VIEWS.hub && VIEWS.hub.retitle) VIEWS.hub.retitle(); },
        closeCase: function () { closeCase(true); },
        closeVideo: function () { closeVideo(true); }
      }
      : null;
    if (libOn('hub') && window.OW_HUB_VIEW) { VIEWS.hub = window.OW_HUB_VIEW; window.OW_HUB_VIEW.init(CTX); }
    composeFresh(casesOn);
    syncHubEmpty();
    showLib(libOfHash() || firstLib());
    window.addEventListener('hashchange', route);
    route();
  });
})();
