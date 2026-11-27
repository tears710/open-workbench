/* 千问办公案例库视图：场景实践 / 最佳实践
 * cases.html 的库面板之一（不再是独立页面）：由 assets/pages/cases.js 的切换壳调 init(ctx) 起，
 * 自己不接 S.boot（一页只能 boot 一次），新鲜度条目交壳层合成一次 setFresh。
 * 只读 data/qwc.js 快照（window.__QWC__），筛选与口径走 assets/models/qwc-model.js。
 * 素材（PPT / 案例卡 / 还原产物 / GIF / 视频 / 逐字稿）只在页面出现 token，
 * 预览统一走 assets/components/artview.js → 本地桥 /artifact/<token>；演示模式整块不展示。 */
(function () {
  'use strict';
  const S = window.SA, M = window.OW_QWC;
  const C = window.__QWC__ || { status: 'unconfigured', practices: [], scenes: [], customers: [], stats: {} };
  const PRACTICES = C.practices || [];
  const SCENES = C.scenes || [];
  const ART_BY_TOKEN = {}, P_BY_ID = {}, SC_BY_ID = {};
  PRACTICES.forEach(function (p) {
    P_BY_ID[p.id] = p;
    Object.keys(p.assets || {}).forEach(function (k) {
      (p.assets[k] || []).forEach(function (a) { if (a && a.token && !ART_BY_TOKEN[a.token]) ART_BY_TOKEN[a.token] = a; });
    });
  });
  SCENES.forEach(function (s) {
    SC_BY_ID[s.id] = s;
    Object.keys(s.assets || {}).forEach(function (k) {
      (s.assets[k] || []).forEach(function (a) { if (a && a.token && !ART_BY_TOKEN[a.token]) ART_BY_TOKEN[a.token] = a; });
    });
  });
  const state = { q: '', ind: 'all', tag: 'all', html: 'all', pq: '', pind: 'all', ppr: 'all' };
  let TABS = null;
  let BASE = '';
  /* 标题由壳层写：记住当前页签的标题，切库回来时重报一次（retitle） */
  let TITLE_FN = null, TITLE = '千问办公案例库';
  function sayTitle() { if (TITLE_FN) TITLE_FN(TITLE); }

  const esc = S.esc, safeUrl = S.safeUrl;
  const isDemo = function () { return document.documentElement.classList.contains('demo'); };
  function day(s) { return s ? String(s).slice(0, 10) : ''; }
  function unconfigured() { return C.status === 'unconfigured' || (!SCENES.length && !PRACTICES.length); }
  function fmtSize(n) { return window.OW_ART ? window.OW_ART.fmtSize(n) : ''; }

  /* 素材口径：可对外以表格为准（「是」「是（单独授权）」可复用，「否」需先沟通） */
  function prTag(pr) {
    const v = String(pr || '').trim();
    if (!v) return '<span class="tag tbd">分享口径未标注</span>';
    if (/^是/.test(v)) return /授权/.test(v) ? '<span class="tag blue">单独授权</span>' : '<span class="tag green">可对外</span>';
    return '<span class="tag amber">需先沟通</span>';
  }

  /* ---------------- 新鲜度 / 状态 / 刷新 ---------------- */
  /* 条目返回给壳层（cases.js）与另两库合成一次 setFresh：三库同页，顶栏只有一条数据徽标 */
  function freshItems() {
    const deckItem = window.OW_QWC_DECKS_VIEW && window.OW_QWC_DECKS_VIEW.fresh();
    if (unconfigured()) {
      return [deckItem, { label: '千问办公案例库', bad: true, hint: '未配置 · 复制 tools/qwc.json.example 填写素材根目录' }].filter(Boolean);
    }
    const st = M ? M.stats(C) : {};
    const note = S.fresh.note('qwc');
    return [
      deckItem,
      { label: '场景实践 ' + SCENES.length + ' 个', fetchedAt: C.fetchedAt, warnMs: 30 * 86400000,
        bad: C.status === 'error', note: C.status === 'ok' ? '' : (C.note || C.status),
        hint: '场景实践案例库 · 提示词 / 还原产物 / GIF / 操作视频' },
      { label: '最佳实践 ' + PRACTICES.length + ' 个', fetchedAt: C.fetchedAt, warnMs: 30 * 86400000,
        bad: C.status === 'error', note: C.status === 'ok' ? '' : (C.note || C.status),
        hint: '最佳实践弹药库 · PPT / 案例卡 / 逐字稿'},
      { label: '素材 ' + (st.linked || 0) + ' 个', fetchedAt: C.fetchedAt, warnMs: 30 * 86400000,
        bad: (st.missing || 0) > 0, note: st.missing ? st.missing + ' 个未关联到本机文件' : '',
        hint: note || '索引由 table 与素材树自动生成，素材不出本机' }
    ].filter(Boolean);
  }
  function renderNote() {
    const el = document.getElementById('qwcNote');
    if (unconfigured()) {
      el.innerHTML = '<div class="card pad ld-setup"><b>尚未接入千问办公案例库</b>'
        + '<ol><li>复制 <code>tools/qwc.json.example</code> 为 <code>tools/qwc.json</code></li>'
        + '<li><code>root</code> 指向「MKT千问办公最佳实践弹药库」目录：Excel 与 <code>-FILE</code> 素材树放在同一层</li>'
        + '<li>到<a href="datasource.html">数据源页</a>立即更新「千问办公」，或在本页点「刷新」</li></ol></div>';
      return;
    }
    const notes = [];
    if (window.__QWC_ERR__ && !window.__QWC__) notes.push('<b>快照缺失：</b>data/qwc.js 未生成（运行 npm run refresh 或在本页刷新）');
    if (C.status === 'error') notes.push('<b>快照生成失败：</b>' + esc(C.note || '沿用上次结果'));
    else if (C.status === 'degraded') notes.push('<b>部分源降级：</b>' + esc(C.note || '沿用上次成功结果'));
    const st = M ? M.stats(C) : {};
    if (st.missing) notes.push('<b>素材未全部关联：</b>' + st.missing + ' 个表格里登记的素材在素材树中没找到，刷新可校正。');
    el.innerHTML = notes.length ? '<div class="note">' + notes.join('<br>') + '</div>' : '';
  }
  function renderKpis() {
    const st = M ? M.stats(C) : {};
    const DK = window.__QWC_DECKS__ && window.__QWC_DECKS__.stats;
    const industries = new Set(PRACTICES.concat(SCENES).map(function (x) { return x.industry; }).filter(Boolean));
    const stat = function (n, l, tip) {
      return '<span class="cs-stat"' + (tip ? ' title="' + esc(tip) + '"' : '') + '><b>' + n + '</b>' + l + '</span>';
    };
    document.getElementById('qwcKpis').innerHTML =
      stat(industries.size, '覆盖行业', Array.from(industries).join(' / '))
      + stat(st.customers || 0, '客户', 'Excel 两份表与本机补充条目里出现的客户去重')
      + stat(SCENES.length, '场景实践', '可复现场景：提示词 + 还原产物 + 效果 GIF + 操作视频')
      + stat(PRACTICES.length, '最佳实践', '对外可讲的完整实践：PPT / 案例卡 / 逐字稿 / 案例合集')
      + (DK ? stat(DK.decks, '客户整册', DK.decks + ' 册 / ' + DK.slides + ' 页 · 客户实践完整 Slide（内网资产库快照）') : '')
      + stat((st.linked || 0), '已关联素材', (st.missing ? st.missing + ' 个未关联 · ' : '') + '素材不出本机，点开走本地桥');
  }
  function renderBar() {
    const el = document.getElementById('qwcBar');
    el.innerHTML = '<button type="button" class="rfbtn" id="qwcRfr">↻ 刷新</button>'
      + '<span class="hint dim" id="qwcBridge" style="font-size:var(--fs-sub)">本地桥检测中…</span>';
    const btn = document.getElementById('qwcRfr'), tip = document.getElementById('qwcBridge');
    S.bridge.ping().then(function (on) {
      tip.textContent = on ? '本地桥在线 · 素材预览可用' : '本地桥未运行 · 正在显示上次成功的结果';
      btn.disabled = !on;
      if (!on) return;
      btn.addEventListener('click', function () {
        btn.disabled = true; tip.textContent = '刷新中（读取 Excel + 素材树，约 3–10 秒）…';
        S.bridge.post('/refresh', { group: 'qwc' }, 600000).then(function (j) {
          if (j && j.ok) { tip.textContent = '刷新完成，重新加载…'; setTimeout(function () { location.reload(); }, 600); return; }
          btn.disabled = false; tip.textContent = '刷新失败：' + ((j && j.note) || '未知错误');
        });
      });
    });
  }

  /* ---------------- 筛选条 ---------------- */
  function chips(f, label, pairs) {
    return '<span class="cs-fl">' + label + '</span>' + pairs.map(function (p) {
      return '<button type="button" class="chip' + (state[f] === p[0] ? ' active' : '') + '" data-f="' + f + '" data-v="' + esc(p[0]) + '">' + esc(p[1]) + (p[2] != null ? '<span class="c">' + p[2] + '</span>' : '') + '</button>';
    }).join('');
  }
  function renderSceneFilters() {
    const inds = M ? M.industries(SCENES) : [];
    const tags = M ? M.tally(SCENES, 'tags') : [];
    const withHtml = SCENES.filter(function (s) { return (s.assets && s.assets.html || []).length; }).length;
    document.getElementById('qFilters').innerHTML =
      chips('ind', '行业', [['all', '全部', SCENES.length]].concat(inds.map(function (d) { return [d.k, d.k, d.n]; })))
      + chips('html', '素材', [['all', '全部'], ['yes', '有还原产物', withHtml]])
      + (tags.length ? '<select class="chip" id="q-tag" aria-label="按标签筛选"><option value="all">全部标签</option>'
        + tags.map(function (t) { return '<option value="' + esc(t.k) + '"' + (state.tag === t.k ? ' selected' : '') + '>' + esc(t.k) + '（' + t.n + '）</option>'; }).join('') + '</select>' : '');
  }
  function renderPracticeFilters() {
    const inds = M ? M.industries(PRACTICES) : [];
    const prYes = PRACTICES.filter(function (p) { return /^是/.test(String(p.pr || '')); }).length;
    document.getElementById('pFilters').innerHTML =
      chips('pind', '行业', [['all', '全部', PRACTICES.length]].concat(inds.map(function (d) { return [d.k, d.k, d.n]; })))
      + chips('ppr', '分享口径', [['all', '全部'], ['yes', '可对外', prYes], ['no', '需先沟通', PRACTICES.length - prYes]]);
  }

  /* ---------------- 场景实践 ---------------- */
  function filteredScenes() {
    if (!M) return SCENES;
    return M.queryScenes(SCENES, {
      q: state.q, industry: state.ind, tag: state.tag === 'all' ? '' : state.tag,
      demoOnly: state.html === 'yes'
    });
  }
  /* 卡面媒体：视频 / GIF 铺满卡宽，进视口才挂流；点击进弹层看带声音的全屏；
   * 右上放大镜进全屏滑动放映 */
  function sceneMedia(s) {
    if (isDemo()) return '';
    const acts = s.assets || {};
    const vid = (acts.video || [])[0], gif = (acts.gif || [])[0];
    const zoom = '<button type="button" class="qwc-zoom" data-fs="' + esc(s.id) + '" aria-label="全屏滑动查看该案例">⛶</button>';
    if (vid) {
      return '<div class="qwc-media"><video data-art="' + esc(vid.token) + '" data-artk="video" data-vtok="' + esc(vid.token)
        + '" muted loop playsinline preload="none" aria-label="操作视频：' + esc(s.scene || '') + '（点击全屏带声音）"></video>'
        + zoom + '<span class="qwc-media-tag">自动播放 · 点击全屏带声音</span></div>';
    }
    if (gif) {
      return '<div class="qwc-media"><img data-art="' + esc(gif.token) + '" data-artk="gif" data-tok="' + esc(gif.token)
        + '" alt="效果预览：' + esc(s.scene || '') + '" loading="lazy" decoding="async">' + zoom + '</div>';
    }
    return '';
  }
  /* 标签丸配色：按名字哈希取稳定色，同一标签全站同色 */
  const PILL_N = 6;
  function pillCls(name) {
    let h = 0;
    const t = String(name || '');
    for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) >>> 0;
    return 'qwc-pill c' + (h % PILL_N);
  }
  function sceneFields(s) {
    /* 演示模式不放同款链接：URL 的 ?q= 就是提示词原文，链接文本 / title 都会漏 */
    const link = isDemo() ? '' : (M ? M.tryUrl(s) : '');
    return '<div class="qwc-pillrow"><span class="qwc-pill cust">' + esc(s.customer || '未注明客户') + '</span>'
      + (s.industry ? '<span class="qwc-pill c-ind">' + esc(s.industry) + '</span>' : '')
      + (s.hasPractice ? '<span class="qwc-pill c-ok">已收录最佳实践</span>' : '') + '</div>'
      + '<div class="qwc-fl-l">核心场景</div>'
      + '<div class="qwc-fv-title">' + esc(s.scene || '未命名场景') + '</div>'
      + ((s.tags || []).length ? '<div class="qwc-fl-l">场景标签</div><div class="qwc-pills">'
        + s.tags.map(function (t) { return '<span class="' + pillCls(t) + '">' + esc(t) + '</span>'; }).join('') + '</div>' : '')
      + ((s.roles || []).length ? '<div class="qwc-fl-l">覆盖角色</div><div class="qwc-pills">'
        + s.roles.map(function (r) { return '<span class="' + pillCls(r) + '">' + esc(r) + '</span>'; }).join('') + '</div>' : '')
      + (link ? '<div class="qwc-fl-l">制作同款链接</div><a class="qwc-try" href="' + esc(safeUrl(link)) + '" target="_blank" rel="noopener" title="' + esc(link) + '">' + esc(link) + '</a>' : '');
  }
  function sceneActs(s) {
    if (isDemo()) return '<div class="qwc-demo">演示模式：案例素材不展示、不播放</div>';
    const acts = s.assets || {};
    const htmls = acts.html || [];
    const flip = '<button type="button" class="rfbtn qwc-flipbtn" data-flip="' + esc(s.id) + '" aria-label="翻面查看提示词">⇄ 提示词'
      + (String(s.prompt || '').trim() ? ' · ' + String(s.prompt).trim().length + ' 字' : ' · 未收录') + '</button>';
    const htmlBtn = htmls.length
      ? '<button type="button" class="rfbtn" data-art="' + esc(htmls[0].token) + '" data-artk="html">'
        + esc(M ? M.SCENE_ASSETS.html : '还原产物') + '<span class="c">' + htmls.length + '</span></button>'
      : '';
    if (!htmlBtn && !(acts.video || []).length && !(acts.gif || []).length) {
      return '<div class="cs-act"><span class="hint dim" style="font-size:var(--fs-sub)">该场景暂无本地素材</span>' + flip + '</div>';
    }
    return '<div class="cs-act">' + htmlBtn + flip + '</div>';
  }
  function promptBack(s) {
    const prompt = String(s.prompt || '').trim();
    const link = M ? M.tryUrl(s) : '';
    return '<div class="qwc-face back"><div class="qwc-backhead"><b>提示词' + (prompt ? ' · ' + prompt.length + ' 字' : ' · 未收录') + '</b>'
      + '<button type="button" class="rfbtn" data-flip="' + esc(s.id) + '" aria-label="翻回案例面">⇱ 翻回</button></div>'
      + (prompt ? '<pre class="qwc-pre">' + esc(prompt) + '</pre>' : '<p class="dim" style="font-size:var(--fs-sub)">表格里没有这一条提示词。</p>')
      + '<div class="qwc-prompt-acts">'
      + (prompt ? '<button type="button" class="rfbtn" data-copy="' + esc(s.id) + '">复制提示词</button>' : '')
      + (link ? '<a class="rfbtn" href="' + esc(safeUrl(link)) + '" target="_blank" rel="noopener">去千问办公试做 ↗</a>' : '')
      + '</div></div>';
  }
  function sceneCard(s) {
    const n = M ? M.assetCount(s.assets) : 0;
    return '<article class="cs-card qwc-scene" data-sid="' + esc(s.id) + '">'
      + '<div class="qwc-flip"><div class="qwc-flip-in">'
      + '<div class="qwc-face front">'
      + sceneMedia(s)
      + '<div class="qwc-fields">'
      + sceneFields(s)
      + sceneActs(s)
      + '<div class="cs-meta"><span>' + n + ' 个素材</span></div>'
      + '</div>'
      + '</div>'
      + (isDemo() ? '' : promptBack(s))
      + '</div></div>'
      + '</article>';
  }
  function renderScenes() {
    const list = filteredScenes();
    document.getElementById('qTotal').textContent = list.length + ' / ' + SCENES.length + ' 个';
    document.getElementById('qGrid').innerHTML = list.length ? list.map(sceneCard).join('')
      : '<div class="note" style="margin:6px 0 0">没有匹配的场景。清空筛选或换个关键词（场景 / 客户 / 行业 / 标签 / 提示词均可搜）。</div>';
    const fb = document.getElementById('qFsBtn');
    if (fb) fb.hidden = !list.length || isDemo();
    hydrateMedia();
    hydrateCovers();
  }

  /* ---------------- 最佳实践 ---------------- */
  function filteredPractices() {
    if (!M) return PRACTICES;
    return M.queryPractices(PRACTICES, { q: state.pq, industry: state.pind, pr: state.ppr });
  }
  function practiceActs(p) {
    if (isDemo()) return '<div class="qwc-demo">演示模式：客户素材不展示、不播放</div>';
    const arts = p.assets || {};
    const B = [];
    ['html', 'transcript', 'deck1', 'deck2', 'deckEdit', 'slide1', 'slide2', 'cards', 'page', 'pdf', 'deck'].forEach(function (k) {
      const list = arts[k] || [];
      if (!list.length) return;
      const label = (M && M.PRACTICE_ASSETS[k]) || k;
      B.push('<button type="button" class="rfbtn" data-gal="' + esc(p.id) + ':' + k + '">' + esc(label)
        + (list.length > 1 ? '<span class="c">' + list.length + '</span>' : '') + '</button>');
    });
    const share = String(p.pr || '').trim();
    if (!B.length && share) B.push('<span class="hint dim" style="font-size:var(--fs-sub)">表格登记了实践，但素材树里没有对应文件</span>');
    return B.length ? '<div class="cs-act">' + B.join('') + '</div>' : '<div class="qwc-demo">该实践暂无本地素材</div>';
  }
  function coverOf(p) {
    const arts = p.assets || {};
    const keys = ['slide1', 'slide2', 'cards', 'page'];
    for (let i = 0; i < keys.length; i++) {
      const hit = (arts[keys[i]] || [])[0];
      if (hit) return { item: hit, key: keys[i] };
    }
    return null;
  }
  function practiceCard(p) {
    const cover = isDemo() ? null : coverOf(p);
    const arts = p.assets || {};
    const n = M ? M.assetCount(arts) : 0;
    return '<article class="cs-card qwc-practice">'
      + (cover ? '<button type="button" class="qwc-cover" data-gal="' + esc(p.id) + ':' + cover.key + '" aria-label="预览 ' + esc(p.customer || p.title) + ' 的首图">'
        + '<img data-tok="' + esc(cover.item.token) + '" alt="" loading="lazy" decoding="async"></button>' : '')
      + '<div class="qwc-top"><span class="tag b">' + esc(p.industry || '其他') + '</span>' + prTag(p.pr)
      + (p.origin === 'local' ? '<span class="tag">本机补充</span>' : '')
      + '<span class="qwc-cust">' + esc(p.customer || '未注明客户') + '</span></div>'
      + '<h4>' + esc(p.title || '未命名实践') + '</h4>'
      + ((p.scenes || []).length ? '<div class="cs-tags">' + p.scenes.map(function (t) { return '<span class="tag">' + esc(t) + '</span>'; }).join('') + '</div>' : '')
      + practiceActs(p)
      + '<div class="cs-meta">'
      + (p.owner ? '<span>整理 · ' + esc(p.owner) + '</span>' : '')
      + (p.date ? '<span>' + esc(day(p.date)) + '</span>' : '')
      + '<span>' + n + ' 个素材</span>'
      + (p.article ? '<a class="qwc-link" href="' + esc(safeUrl(p.article)) + '" target="_blank" rel="noopener">原文 ↗</a>' : '')
      + '</div></article>';
  }
  function renderPractices() {
    const list = filteredPractices();
    document.getElementById('pTotal').textContent = list.length + ' / ' + PRACTICES.length + ' 个';
    document.getElementById('pGrid').innerHTML = list.length ? list.map(practiceCard).join('')
      : '<div class="note" style="margin:6px 0 0">没有匹配的实践。清空筛选或换个关键词（标题 / 客户 / 场景 / 负责人均可搜）。</div>';
    hydrateCovers();
  }

  /* ---------------- 素材预览 ---------------- */
  function openArt(item, list) {
    if (!item || isDemo() || !window.OW_ART) return;
    window.OW_ART.open(item, list && list.length > 1 ? list : undefined);
  }
  function openGallery(p, key) {
    if (isDemo() || !window.OW_ART) return;
    const list = ((p.assets || {})[key] || []).filter(function (a) { return a && a.token; });
    if (list.length) window.OW_ART.open(list[0], list);
  }
  function hydrateCovers() {
    if (isDemo() || !BASE) return;
    document.querySelectorAll('img[data-tok]').forEach(function (img) {
      if (img.getAttribute('src')) return;
      const a = ART_BY_TOKEN[img.dataset.tok];
      if (a) img.src = safeUrl(BASE + '/artifact/' + a.token);
    });
  }

  /* ---------------- 卡面视频：进视口播放、出视口释放 ---------------- */
  const REDUCED = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  let VID_IO = null;
  const VID_SEEN = new WeakSet();
  function vidOn(v) {
    if (!BASE || isDemo()) return;
    const a = ART_BY_TOKEN[v.dataset.vtok];
    if (!a) return;
    v.classList.remove('off');
    if (!v.getAttribute('src')) v.src = safeUrl(BASE + '/artifact/' + a.token);
    if (REDUCED && REDUCED.matches) return; /* 减少动态偏好：只挂帧不自动播 */
    const p = v.play();
    if (p && p.catch) p.catch(function () { /* 自动播放被拦：静帧在卡面，点击进弹层 */ });
  }
  function vidOff(v) {
    if (!v.paused) v.pause();
    if (v.getAttribute('src')) { v.removeAttribute('src'); v.load(); }
  }
  function pauseVideos(rootSel) {
    document.querySelectorAll((rootSel || '#qGrid') + ' video').forEach(function (v) { if (!v.paused) v.pause(); });
  }
  function resumeVisibleVideos() {
    const h = window.innerHeight || 800;
    document.querySelectorAll('#qGrid video[data-vtok]').forEach(function (v) {
      const r = v.getBoundingClientRect();
      if (r.bottom > 0 && r.top < h) vidOn(v);
    });
  }

  /* ---------------- 全屏滑动放映：案例区放大逐条滑动看 ---------------- */
  let FS = null; /* { root, list, at } */
  function fsMedia(s) {
    const acts = s.assets || {};
    const vid = (acts.video || [])[0], gif = (acts.gif || [])[0], html = (acts.html || [])[0];
    if (vid && BASE) {
      return '<div class="qwc-fs-media"><video controls autoplay muted loop playsinline src="'
        + esc(safeUrl(BASE + '/artifact/' + vid.token)) + '"></video></div>';
    }
    if (gif && BASE) {
      return '<div class="qwc-fs-media"><img src="' + esc(safeUrl(BASE + '/artifact/' + gif.token)) + '" alt="' + esc(s.scene || '') + '"></div>';
    }
    if (html && BASE) {
      return '<div class="qwc-fs-media"><iframe title="' + esc(s.scene || '') + '" sandbox="allow-scripts allow-popups allow-forms" src="'
        + esc(safeUrl(BASE + '/artifact/' + html.token)) + '"></iframe></div>';
    }
    return '<div class="qwc-fs-media"><div class="qwc-demo">该场景暂无可放映的本地素材' + (BASE ? '' : '（本地桥未运行）') + '</div></div>';
  }
  function fsInfo(s) {
    const prompt = String(s.prompt || '').trim();
    const link = M ? M.tryUrl(s) : '';
    return '<div class="qwc-fs-info">'
      + sceneFields(s)
      + (prompt ? '<div class="qwc-fl-l">提示词 · ' + prompt.length + ' 字</div><pre class="qwc-pre">' + esc(prompt) + '</pre>' : '')
      + '<div class="qwc-prompt-acts">'
      + (prompt ? '<button type="button" class="rfbtn" data-copy="' + esc(s.id) + '">复制提示词</button>' : '')
      + (link ? '<a class="rfbtn" href="' + esc(safeUrl(link)) + '" target="_blank" rel="noopener">去千问办公试做 ↗</a>' : '')
      + '</div></div>';
  }
  function fsRender(dir) {
    const s = FS.list[FS.at];
    if (!s) return;
    FS.root.querySelector('#qfsTitle').textContent = (s.customer || '未注明客户') + ' · ' + (s.scene || '未命名场景');
    FS.root.querySelector('#qfsCount').textContent = (FS.at + 1) + ' / ' + FS.list.length;
    const body = FS.root.querySelector('#qfsBody');
    body.className = 'qwc-fs-body' + (dir ? (dir > 0 ? ' anim-r' : ' anim-l') : '');
    body.innerHTML = fsMedia(s) + fsInfo(s);
    FS.root.querySelector('#qfsPrev').disabled = FS.list.length < 2;
    FS.root.querySelector('#qfsNext').disabled = FS.list.length < 2;
  }
  function fsStep(d) {
    if (!FS || FS.list.length < 2) return;
    FS.at = (FS.at + d + FS.list.length) % FS.list.length;
    fsRender(d);
  }
  function fsClose() {
    if (!FS) return;
    FS.root.hidden = true;
    document.body.classList.remove('qwc-fs-lock');
    document.removeEventListener('keydown', fsKeys, true);
    resumeVisibleVideos();
  }
  function fsKeys(e) {
    if (e.key === 'Escape') { e.stopPropagation(); fsClose(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); fsStep(-1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); fsStep(1); }
  }
  function fsOpen(list, at) {
    if (isDemo() || !list || !list.length) return;
    pauseVideos();
    if (!FS) {
      const root = document.createElement('div');
      root.className = 'qwc-fs';
      root.setAttribute('role', 'dialog');
      root.setAttribute('aria-modal', 'true');
      root.setAttribute('aria-label', '千问办公案例全屏放映');
      root.innerHTML = '<div class="qwc-fs-bar"><b id="qfsTitle"></b><span class="qwc-fs-count" id="qfsCount"></span>'
        + '<span class="qwc-fs-hint">← → 滑动 · Esc 退出</span>'
        + '<button type="button" class="rfbtn" id="qfsClose">退出</button></div>'
        + '<button type="button" class="qwc-fs-nav prev" id="qfsPrev" aria-label="上一个案例">‹</button>'
        + '<button type="button" class="qwc-fs-nav next" id="qfsNext" aria-label="下一个案例">›</button>'
        + '<div class="qwc-fs-body" id="qfsBody"></div>';
      root.addEventListener('click', function (e) {
        if (e.target === root) return fsClose();
        if (e.target.closest('#qfsClose')) return fsClose();
        if (e.target.closest('#qfsPrev')) return fsStep(-1);
        if (e.target.closest('#qfsNext')) return fsStep(1);
      });
      let tx = 0;
      root.addEventListener('touchstart', function (e) { tx = e.touches[0].clientX; }, { passive: true });
      root.addEventListener('touchend', function (e) {
        const dx = e.changedTouches[0].clientX - tx;
        if (Math.abs(dx) > 48) fsStep(dx < 0 ? 1 : -1);
      }, { passive: true });
      document.body.appendChild(root);
      FS = { root: root, list: list, at: at };
    } else {
      FS.list = list;
      FS.at = at;
    }
    FS.root.hidden = false;
    document.body.classList.add('qwc-fs-lock');
    document.addEventListener('keydown', fsKeys, true);
    fsRender(0);
  }
  function hydrateMedia(rootSel) {
    if (isDemo()) return;
    if (!VID_IO && 'IntersectionObserver' in window) {
      VID_IO = new IntersectionObserver(function (es) {
        es.forEach(function (en) { if (en.isIntersecting) vidOn(en.target); else vidOff(en.target); });
      }, { rootMargin: '240px 0px' });
    }
    /* rootSel：统一案例库（#/hub）复用本视图渲染时传自己的网格选择器 */
    document.querySelectorAll((rootSel || '#qGrid') + ' video[data-vtok]').forEach(function (v) {
      if (VID_IO && !VID_SEEN.has(v)) { VID_IO.observe(v); VID_SEEN.add(v); }
      else if (!VID_IO && BASE) vidOn(v);
      if (!BASE) v.classList.add('off');
    });
  }

  /* ---------------- 交互 ---------------- */
  function onFilterClick(f, v) {
    state[f] = v;
    if (f === 'ind' || f === 'tag' || f === 'html') { renderSceneFilters(); renderScenes(); }
    if (f === 'pind' || f === 'ppr') { renderPracticeFilters(); renderPractices(); }
  }
  function bind() {
    document.addEventListener('click', function (e) {
      /* 三库同页：只认自己面板里的筛选 chip，别把 cases / industry 的 chip 点击吃成自己的筛选 */
      const chip = e.target.closest('#qwcRoot [data-f]');
      if (chip) { onFilterClick(chip.dataset.f, chip.dataset.v); return; }
      const fl = e.target.closest('[data-flip]');
      if (fl) {
        const card = fl.closest('.qwc-scene');
        if (card && card.classList.toggle('flipped')) {
          const v = card.querySelector('video');
          if (v && !v.paused) v.pause();
        }
        return;
      }
      const fsb = e.target.closest('#qwcRoot [data-fs]');
      if (fsb) {
        const list = filteredScenes();
        const at = list.findIndex(function (x) { return x.id === fsb.dataset.fs; });
        fsOpen(list, at < 0 ? 0 : at);
        return;
      }
      const art = e.target.closest('[data-art]');
      if (art) {
        if (art.tagName === 'VIDEO' && !art.paused) art.pause();
        let list = null;
        const card = art.closest('[data-sid]');
        if (card && art.dataset.artk) {
          const sc = SC_BY_ID[card.dataset.sid];
          list = sc ? ((sc.assets || {})[art.dataset.artk] || []).filter(function (a) { return a && a.token; }) : null;
        }
        openArt(ART_BY_TOKEN[art.dataset.art], list);
        return;
      }
      const gal = e.target.closest('[data-gal]');
      if (gal) {
        const parts = String(gal.dataset.gal).split(':');
        const p = P_BY_ID[parts[0]];
        if (p) openGallery(p, parts[1]);
        return;
      }
      const cp = e.target.closest('[data-copy]');
      if (cp) {
        const s = SC_BY_ID[cp.dataset.copy];
        if (!s || !S.copyText) return;
        S.copyText(s.prompt || '').then(function (ok) {
          const old = cp.textContent;
          cp.textContent = ok ? '已复制' : '复制失败';
          setTimeout(function () { cp.textContent = old; }, 1400);
        });
      }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      document.querySelectorAll('.qwc-scene.flipped').forEach(function (c) { c.classList.remove('flipped'); });
    });
    document.addEventListener('visibilitychange', function () { if (document.hidden) pauseVideos(); });
    document.addEventListener('change', function (e) {
      if (e.target.id === 'q-tag') { state.tag = e.target.value; renderScenes(); }
    });
    document.getElementById('q-q').addEventListener('input', function (e) { state.q = e.target.value; renderScenes(); });
    document.getElementById('p-q').addEventListener('input', function (e) { state.pq = e.target.value; renderPractices(); });
    const fsBtn = document.getElementById('qFsBtn');
    if (fsBtn) fsBtn.addEventListener('click', function () { fsOpen(filteredScenes(), 0); });
  }

  /* ctx.title(text)：顶栏与浏览器标题由壳层统一写（三库同页，标题跟当前库＋当前页签走） */
  function init(ctx) {
    if (!S.cap('qwc')) return;
    TITLE_FN = (ctx && ctx.title) || null;
    renderNote();
    TABS = S.panelTabs('#qwcRoot', {
      persist: 'qwc',
      onChange: function (id) {
        pauseVideos();
        if (window.OW_QWC_DECKS_VIEW && window.OW_QWC_DECKS_VIEW.close && id !== 'decks') window.OW_QWC_DECKS_VIEW.close();
        TITLE = { scenes: '千问办公 · 场景实践', practices: '千问办公 · 最佳实践', decks: '千问办公 · 客户实践整册' }[id] || '千问办公案例库';
        sayTitle();
      }
    });
    if (window.OW_QWC_DECKS_VIEW) window.OW_QWC_DECKS_VIEW.init();
    if (unconfigured()) { if (TABS) TABS.show('scenes', true); return; }
    renderKpis();
    renderBar();
    renderSceneFilters();
    renderScenes();
    renderPracticeFilters();
    renderPractices();
    bind();
    S.bridge.ping().then(function (on) {
      BASE = on ? ((S.bridge.state() || {}).base || '') : '';
      hydrateCovers();
      hydrateMedia();
    });
  }

  /* 切库前收干净本库的覆盖层：放映层与翻面卡（卡面视频一并停） */
  function close() {
    if (FS) fsClose();
    if (window.OW_QWC_DECKS_VIEW && window.OW_QWC_DECKS_VIEW.close) window.OW_QWC_DECKS_VIEW.close();
    document.querySelectorAll('.qwc-scene.flipped').forEach(function (c) { c.classList.remove('flipped'); });
    pauseVideos();
  }

  /* 统一案例库（#/hub）复用接口：卡片渲染 / 放映层 / 素材水合由本视图提供，统一视图只做编排。
   * hub 卡片复用同一套标记（data-sid / data-flip / data-art / data-gal / data-copy 全局可认），
   * 只有放映入口 data-fs 在本视图里限定 #qwcRoot——统一视图的放映由它自己调 openShow。 */
  window.OW_QWC_VIEW = {
    init: init, fresh: freshItems, retitle: sayTitle, close: close, resume: resumeVisibleVideos,
    hub: {
      sceneCardHtml: sceneCard, practiceCardHtml: practiceCard, scenesById: SC_BY_ID,
      openShow: function (list, at) { fsOpen(list, at); },
      hydrate: function (rootSel) { hydrateCovers(); hydrateMedia(rootSel); },
      pause: function (rootSel) { pauseVideos(rootSel); }
    }
  };
})();
