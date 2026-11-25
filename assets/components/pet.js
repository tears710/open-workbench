/* ============================================================
 * Open Workbench · pet.js（桌宠，零依赖；由 core.js 按需加载，须在 core.js 之后执行）
 * 行为对齐 Qoder 桌宠：动作优先级 拖拽(running-left/right) > 视线跟随(look) > 悬停(jumping) > 状态相位；
 *   首次进站挥手 2.6s；新消息跳一下并冒泡；单击唤起「工作台问答」浮层（右键菜单仍可看运行动态），
 *   右键菜单换宠物/尺寸/隐藏。
 * 状态相位（工作台信号映射）：running=桥动作/后台通道运行中 · failed=后台通道报错(未确认)
 *   · waiting=有新未读消息(未确认) · review=快照已更新待加载 · idle。
 * 宠物：内置 SVG「小橙」（CSS 动画）+ 本机 Petdex/Codex 包（桥 /pet/list、/pet/sheet；8 列 × 9|11 行图集，
 *   行序 idle·running-right·running-left·waving·jumping·failed·waiting·running·review，v2 追加 2 行 16 向视线）。
 * 偏好 localStorage(sa.pet)；确认状态 sessionStorage(sa.pet.ack)，跨页面同一会话有效。
 * ============================================================ */
(function () {
  'use strict';
  const S = window.SA;
  if (!S || !S.bridge || S.pet) return;

  const PREF_KEY = 'sa.pet', ACK_KEY = 'sa.pet.ack', GREET_KEY = 'sa.pet.greeted';
  const SIZES = { s: 72, m: 96, l: 128 };
  const ROWS = {
    idle: [0, 6, 280], 'running-right': [1, 8, 100], 'running-left': [2, 8, 100], waving: [3, 4, 160],
    jumping: [4, 5, 140], failed: [5, 8, 150], waiting: [6, 6, 200], running: [7, 6, 130], review: [8, 6, 200]
  };
  const PHASE_T = { idle: '空闲中', running: '忙碌中', waiting: '有新消息', review: '有新数据', failed: '出错了' };
  const CH = [
    { k: 'today', t: '钉钉当日活跃扫描' }, { k: 'taskAi', t: '钉钉任务 AI 提炼' },
    { k: 'dttask', t: '钉钉任务入表' }, { k: 'triage', t: '待回复任务识别' },
    { k: 'events', t: '钉钉事件宿主' }
  ];

  function readJson(store, key) { try { return JSON.parse(store.getItem(key) || 'null'); } catch (e) { return null; } }
  function writeJson(store, key, v) { try { store.setItem(key, JSON.stringify(v)); } catch (e) { /* 隐私模式忽略 */ } }
  const PREF = Object.assign({ off: false, pet: 'builtin', size: 'm', r: 84, b: 18 }, readJson(localStorage, PREF_KEY) || {});
  const ACK = Object.assign({ err: [], unread: 0 }, readJson(sessionStorage, ACK_KEY) || {});
  function savePref() { writeJson(localStorage, PREF_KEY, PREF); }

  const SIG = { online: false, busy: null, bg: [], errors: [], unread: 0, fresh: false };
  const ST = {
    root: null, art: null, pop: null, menu: null, dot: null, mounted: false,
    motion: '', phase: 'idle', greet: false, hover: false, track: false, dragDir: null, react: null,
    sheet: null, packs: null, reviewAck: false, frameTm: null, frame: 0, lookDir: 0, toastTm: null
  };
  const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------------- 内置宠物「小橙」：SVG 部件 + CSS 状态动画（app.css .pet-*） ---------------- */
  const BUILTIN_SVG = '<svg class="pb" viewBox="0 0 120 130" aria-hidden="true">'
    + '<defs><linearGradient id="saPetG" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffa45c"/><stop offset="1" stop-color="#ff6a00"/></linearGradient></defs>'
    + '<ellipse class="pb-shadow" cx="60" cy="123" rx="30" ry="5"/>'
    + '<g class="pb-fig">'
    + '<g class="pb-speed"><path d="M4 70h14M0 82h16M6 94h12"/></g>'
    + '<ellipse class="pb-foot" cx="45" cy="116" rx="10" ry="6"/><ellipse class="pb-foot" cx="75" cy="116" rx="10" ry="6"/>'
    + '<g class="pb-body">'
    + '<rect class="pb-arm pb-arm-l" x="13" y="66" width="14" height="26" rx="7"/>'
    + '<rect class="pb-arm pb-arm-r" x="93" y="66" width="14" height="26" rx="7"/>'
    + '<g class="pb-leaf"><path d="M60 25Q58 15 63 9" fill="none" stroke="#15803d" stroke-width="3" stroke-linecap="round"/>'
    + '<path d="M63 10C70 2 80 4 82 8C76 14 68 14 63 10Z" fill="#22c55e"/></g>'
    + '<path class="pb-skin" d="M60 22C88 22 104 46 104 76C104 102 86 118 60 118C34 118 16 102 16 76C16 46 32 22 60 22Z" fill="url(#saPetG)"/>'
    + '<ellipse cx="60" cy="94" rx="27" ry="19" fill="#fff3ea" opacity=".85"/>'
    + '<g class="pb-face">'
    + '<g class="pb-eyes"><ellipse cx="46" cy="64" rx="6" ry="8"/><ellipse cx="74" cy="64" rx="6" ry="8"/>'
    + '<circle class="pb-hl" cx="48" cy="61" r="2.2"/><circle class="pb-hl" cx="76" cy="61" r="2.2"/></g>'
    + '<g class="pb-heyes"><path d="M39 67Q46 57 53 67M67 67Q74 57 81 67"/></g>'
    + '<g class="pb-xeyes"><path d="M41 59l10 10M51 59l-10 10M69 59l10 10M79 59l-10 10"/></g>'
    + '<ellipse class="pb-cheek" cx="35" cy="77" rx="6" ry="4"/><ellipse class="pb-cheek" cx="85" cy="77" rx="6" ry="4"/>'
    + '<path class="pb-m pb-m-smile" d="M54 77Q60 83 66 77"/>'
    + '<ellipse class="pb-m pb-m-o" cx="60" cy="80" rx="4" ry="5"/>'
    + '<path class="pb-m pb-m-wave" d="M51 81q4.5-4 9 0q4.5 4 9 0"/>'
    + '</g></g>'
    + '<g class="pb-gear"><circle cx="99" cy="22" r="9" fill="none" stroke="#64748b" stroke-width="6" stroke-dasharray="3.6 3.47"/><circle cx="99" cy="22" r="6" fill="#94a3b8"/><circle cx="99" cy="22" r="2.6" fill="#fff"/></g>'
    + '<g class="pb-q"><rect x="86" y="6" width="26" height="24" rx="8" fill="#fff" stroke="#e6e9ef"/><path d="M93 30l3 6 4-6" fill="#fff"/><text x="99" y="25" text-anchor="middle">?</text></g>'
    + '<g class="pb-mag"><circle cx="100" cy="54" r="11" fill="rgba(255,255,255,.55)" stroke="#334155" stroke-width="4"/><path d="M93 62l-8 9" stroke="#334155" stroke-width="5" stroke-linecap="round"/></g>'
    + '<path class="pb-sweat" d="M95 34c4 6 6 9 6 12a6 6 0 0 1-12 0c0-3 2-6 6-12Z"/>'
    + '</g></svg>';

  /* ---------------- 信号 ---------------- */
  function chErr(c, s) {
    if (!s || !s.enabled) return null;
    if (c.k === 'events') {
      const h = s.host || {};
      return s.hostStatus === 'backoff' ? { key: 'events:' + (h.updatedAt || ''), t: c.t, note: h.note || s.lastError || '' } : null;
    }
    return s.lastStatus === 'error' ? { key: c.k + ':' + (s.lastRunAt || ''), t: c.t, note: s.lastError || '' } : null;
  }
  let POLL_TM = null;
  function poll() {
    clearTimeout(POLL_TM);
    const next = function () { POLL_TM = setTimeout(poll, SIG.busy || SIG.bg.length ? 5000 : 15000); };
    if (document.hidden) { next(); return; }
    S.bridge.get('/freshness', 8000).then(function (j) {
      SIG.online = !!(j && j.ok);
      if (SIG.online) {
        SIG.busy = j.busy || null;
        SIG.bg = CH.filter(function (c) { return j[c.k] && j[c.k].running && c.k !== 'events'; }).map(function (c) { return c.t; });
        SIG.errors = CH.map(function (c) { return chErr(c, j[c.k]); }).filter(Boolean);
      } else { SIG.busy = null; SIG.bg = []; SIG.errors = []; }
      update();
    }).catch(function () { /* 桥离线：静默 */ }).then(next);
  }
  function readLocal() {
    const n = S.notify && S.notify.state;
    SIG.unread = n && n.mounted ? (n.unread || 0) : 0;
    if (SIG.unread < ACK.unread) { ACK.unread = SIG.unread; writeJson(sessionStorage, ACK_KEY, ACK); }
    SIG.fresh = !!document.getElementById('topNew');
  }
  function newErrors() { return SIG.errors.filter(function (e) { return ACK.err.indexOf(e.key) < 0; }); }
  function phase() {
    if (SIG.busy || SIG.bg.length) return 'running';
    if (newErrors().length) return 'failed';
    if (SIG.unread > ACK.unread) return 'waiting';
    if (SIG.fresh && !ST.reviewAck) return 'review';
    return 'idle';
  }
  function ack() {
    ACK.err = SIG.errors.map(function (e) { return e.key; });
    ACK.unread = SIG.unread;
    ST.reviewAck = true;
    writeJson(sessionStorage, ACK_KEY, ACK);
  }

  /* ---------------- 动作合成（Qoder 同款优先级） ---------------- */
  function motion() {
    if (ST.dragDir) return 'running-' + ST.dragDir;
    if (ST.greet && !ST.hover) return 'waving';
    if (ST.track) return 'look';
    if (ST.hover) return 'jumping';
    return ST.react || ST.phase;
  }
  function update() {
    if (!ST.mounted) return;
    readLocal();
    ST.phase = phase();
    const m = motion();
    ST.root.dataset.phase = ST.phase;
    const att = newErrors().length ? 'error' : (SIG.unread > ACK.unread || (SIG.fresh && !ST.reviewAck)) ? 'pending' : '';
    ST.dot.className = 'pet-dot' + (att ? ' ' + att : '');
    ST.root.setAttribute('aria-label', '桌宠 · ' + PHASE_T[ST.phase] + ' · 单击打开小橙对话');
    if (m !== ST.motion) { ST.motion = m; ST.root.dataset.motion = m; if (ST.sheet) startFrames(); }
    if (m === 'look') applyLook();
  }

  /* ---------------- 精灵图渲染 ---------------- */
  function sheetPos(row, col) {
    const w = SIZES[PREF.size];
    return (-col * w) + 'px ' + (-row * w * 13 / 12) + 'px';
  }
  function startFrames() {
    clearInterval(ST.frameTm);
    const sh = ST.sheet, m = ST.motion;
    if (m === 'look') return applyLook();
    const r = ROWS[m] || ROWS.idle;
    ST.frame = 0;
    sh.el.style.backgroundPosition = sheetPos(r[0], 0);
    if (reduced) return;
    ST.frameTm = setInterval(function () {
      ST.frame = (ST.frame + 1) % r[1];
      sh.el.style.backgroundPosition = sheetPos(r[0], ST.frame);
    }, r[2]);
  }
  function applyLook() {
    if (ST.sheet) {
      clearInterval(ST.frameTm);
      ST.sheet.el.style.backgroundPosition = sheetPos(9 + Math.floor(ST.lookDir / 8), ST.lookDir % 8);
    }
  }
  function sizeSheet() {
    if (!ST.sheet) return;
    const w = SIZES[PREF.size];
    ST.sheet.el.style.backgroundSize = (w * 8) + 'px ' + (w * 13 / 12 * ST.sheet.rows) + 'px';
    startFrames();
  }
  function loadSheet(slug) {
    const base = S.bridge.state().base;
    if (!base) return Promise.reject(new Error('桥离线'));
    return fetch(base + '/pet/sheet?slug=' + encodeURIComponent(slug), { headers: { 'X-Open-Workbench': '1' } })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.blob(); })
      .then(function (b) {
        const url = URL.createObjectURL(b);
        return new Promise(function (resolve, reject) {
          const img = new Image();
          img.onload = function () {
            const cw = img.naturalWidth / 8, rows = Math.round(img.naturalHeight / (cw * 13 / 12));
            if (img.naturalWidth % 8 || cw < 48 || (rows !== 9 && rows !== 11)) { URL.revokeObjectURL(url); reject(new Error('图集尺寸不符（需 8 列 × 9/11 行）')); return; }
            resolve({ url: url, rows: rows });
          };
          img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('图片解码失败')); };
          img.src = url;
        });
      });
  }
  function renderArt() {
    clearInterval(ST.frameTm);
    if (ST.sheet) { URL.revokeObjectURL(ST.sheet.url); ST.sheet = null; }
    ST.root.style.setProperty('--pw', SIZES[PREF.size] + 'px');
    ST.root.dataset.kind = 'builtin';
    ST.art.innerHTML = BUILTIN_SVG;
    ST.motion = '';
    if (PREF.pet === 'builtin') { update(); return; }
    const slug = PREF.pet;
    S.bridge.ping().then(function (on) {
      if (!on) throw new Error('桥离线');
      return loadSheet(slug);
    }).then(function (sh) {
      if (PREF.pet !== slug) { URL.revokeObjectURL(sh.url); return; }
      ST.art.innerHTML = '<div class="pet-sheet"></div>';
      ST.sheet = { url: sh.url, rows: sh.rows, el: ST.art.firstChild };
      ST.sheet.el.style.backgroundImage = 'url("' + sh.url + '")';
      ST.root.dataset.kind = 'sheet';
      ST.motion = '';
      sizeSheet();
      update();
    }).catch(function (e) {
      toast('宠物「' + slug + '」加载失败，已用内置小橙：' + (e && e.message || e));
    });
  }

  /* ---------------- 位置 / 拖拽 / 指针 ---------------- */
  function clampPos(r, b) {
    const w = SIZES[PREF.size], h = w * 13 / 12;
    const cr = Math.max(0, Math.min(window.innerWidth - w, r == null ? PREF.r : r));
    const cb = Math.max(0, Math.min(window.innerHeight - h, b == null ? PREF.b : b));
    ST.root.style.right = cr + 'px';
    ST.root.style.bottom = cb + 'px';
    const rc = ST.root.getBoundingClientRect();
    ST.root.classList.toggle('pop-left', rc.left + rc.width / 2 < window.innerWidth / 2);
    ST.root.classList.toggle('pop-down', rc.top < 320);
    return { r: cr, b: cb };
  }
  function lookFrom(x, y) {
    const hit = ST.root.querySelector('.pet-hit').getBoundingClientRect();
    const cx = hit.left + hit.width / 2, cy = hit.top + hit.height / 2, dx = x - cx, dy = y - cy;
    const dist = Math.hypot(dx, dy);
    const inside = x >= hit.left && x <= hit.right && y >= hit.top && y <= hit.bottom;
    const canLook = !ST.sheet || ST.sheet.rows === 11;
    const track = canLook && !ST.greet && dist >= Math.max(18, hit.width * 0.42) && Math.abs(dx) <= 320 && Math.abs(dy) <= 320;
    ST.lookDir = Math.round(((Math.atan2(dx, -dy) * 180 / Math.PI + 360) % 360) / 22.5) % 16;
    const k = Math.min(1, dist / 160);
    ST.root.style.setProperty('--lx', (dx / (dist || 1) * 4.5 * k).toFixed(2) + 'px');
    ST.root.style.setProperty('--ly', (dy / (dist || 1) * 3.5 * k).toFixed(2) + 'px');
    ST.root.style.setProperty('--lr', (dx / (dist || 1) * 5 * k).toFixed(2) + 'deg');
    if (track !== ST.track || inside !== ST.hover || track) { ST.track = track; ST.hover = inside; update(); }
  }
  let RAF = 0, LAST = null;
  function onMove(e) {
    LAST = e;
    if (RAF || DRAG || !ST.mounted) return;
    RAF = requestAnimationFrame(function () { RAF = 0; if (LAST) lookFrom(LAST.clientX, LAST.clientY); });
  }
  let DRAG = null;
  function onDown(e) {
    if (e.button !== 0) return;
    DRAG = { id: e.pointerId, x: e.clientX, y: e.clientY, lx: e.clientX, r: parseFloat(ST.root.style.right) || 0, b: parseFloat(ST.root.style.bottom) || 0, moved: false };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch (err) { /* 指针已失效（自动化/竞态）：拖拽退化为元素内跟踪 */ }
    endGreet();
  }
  function onDragMove(e) {
    if (!DRAG || DRAG.id !== e.pointerId) return;
    const dx = e.clientX - DRAG.x, dy = e.clientY - DRAG.y;
    if (!DRAG.moved && Math.hypot(dx, dy) > 4) { DRAG.moved = true; closeAll(); ST.root.classList.add('dragging'); }
    if (!DRAG.moved) return;
    const p = clampPos(DRAG.r - dx, DRAG.b - dy);
    PREF.r = p.r; PREF.b = p.b;
    const step = e.clientX - DRAG.lx;
    if (Math.abs(step) >= 2) { ST.dragDir = step > 0 ? 'right' : 'left'; DRAG.lx = e.clientX; ST.track = false; update(); }
  }
  function onUp(e) {
    if (!DRAG || DRAG.id !== e.pointerId) return;
    const moved = DRAG.moved;
    DRAG = null; ST.dragDir = null;
    ST.root.classList.remove('dragging');
    if (moved) savePref(); else openAsk();
    update();
  }
  function endGreet() { if (ST.greet) { ST.greet = false; update(); } }

  /* ---------------- 动态面板 / 右键菜单 / 冒泡 ---------------- */
  function row(cls, label, val, href) {
    const inner = '<span class="pet-rl">' + S.esc(label) + '</span><span class="pet-rv">' + val + '</span>';
    return href
      ? '<a class="pet-row ' + cls + '" href="' + S.esc(S.safeUrl(href)) + '">' + inner + '</a>'
      : '<div class="pet-row ' + cls + '">' + inner + '</div>';
  }
  function popHtml() {
    const name = PREF.pet === 'builtin' ? '小橙' : ((ST.packs || []).filter(function (p) { return p.slug === PREF.pet; })[0] || { name: PREF.pet }).name;
    let h = '<div class="pet-ph"><b>' + S.esc(name) + '</b><span class="tag ' + ({ idle: 'b', running: 'blue', waiting: 'amber', review: 'purple', failed: 'red' })[ST.phase] + '">' + S.esc(PHASE_T[ST.phase]) + '</span></div>';
    if (!SIG.online) return h + '<div class="pet-row muted"><span class="pet-rl">本地服务未连接 · 显示上次结果</span><span class="pet-rv">—</span></div>';
    h += row(SIG.busy || SIG.bg.length ? 'on' : '', '后台动作', S.esc(SIG.busy || SIG.bg.join('、') || '空闲'));
    h += row(SIG.unread ? 'warn' : '', '未读消息', SIG.unread ? '<b>' + SIG.unread + '</b> 条 →' : '无', 'msgcenter.html');
    h += row('', '小橙设置', '人设 · 技能 · 记忆 →', 'pet.html');
    if (SIG.fresh) h += '<button type="button" class="pet-row warn" data-pet-reload><span class="pet-rl">数据已更新</span><span class="pet-rv">点击载入 ⟳</span></button>';
    SIG.errors.forEach(function (e) { h += row('bad', e.t, S.esc(String(e.note || '运行失败').slice(0, 40)) + ' →', 'health.html'); });
    return h;
  }
  /* 单击：唤起小橙对话浮层；组件未就绪（加载失败 / 旧版本）时退回原「运行动态」面板 */
  function openAsk() {
    closeAll();
    endGreet();
    const p = S.loadAsk ? S.loadAsk() : Promise.resolve(null);
    p.then(function (a) {
      if (!a) { togglePop(); return; }
      if (typeof a.open === 'function') a.open({ profile: 'pet' });
      else a.open();
    });
  }
  function togglePop() {
    if (ST.pop.classList.contains('on')) { closeAll(); return; }
    closeAll();
    ST.pop.innerHTML = popHtml();
    ST.pop.classList.add('on');
    ack();
    update();
  }
  function menuHtml() {
    const packs = [{ slug: 'builtin', name: '小橙（内置）' }].concat(ST.packs || []);
    let h = '<a class="pet-mi pet-config" href="' + S.esc(S.safeUrl('pet.html')) + '">小橙设置<i>人设 · 技能 · 记忆 · 进化</i></a>'
      + '<button type="button" class="pet-mi" data-pet-status>运行动态<i>未读 · 后台动作 · 异常</i></button><div class="pet-mh">换宠物</div>';
    packs.forEach(function (p) {
      h += '<button type="button" class="pet-mi' + (p.slug === PREF.pet ? ' on' : '') + '" data-pet-pick="' + S.esc(p.slug) + '">' + S.esc(p.name) + (p.source ? '<i>' + S.esc(p.source) + '</i>' : '') + '</button>';
    });
    if (ST.packs === null) h += '<div class="pet-mt">宠物包列表不可用：本地服务未运行或版本过旧</div>';
    else if (!ST.packs.length) h += '<div class="pet-mt">安装更多：<code>npx petdex install &lt;slug&gt;</code></div>';
    h += '<div class="pet-mh">尺寸</div><div class="pet-seg">' + ['s', 'm', 'l'].map(function (k) {
      return '<button type="button" data-pet-size="' + k + '"' + (k === PREF.size ? ' class="on"' : '') + '>' + ({ s: '小', m: '中', l: '大' })[k] + '</button>';
    }).join('') + '</div>';
    return h + '<button type="button" class="pet-mi pet-hide" data-pet-hide>隐藏桌宠<i>⌘K 可再唤出</i></button>';
  }
  function openMenu() {
    closeAll();
    ST.menu.innerHTML = menuHtml();
    ST.menu.classList.add('on');
    S.bridge.get('/pet/list', 6000).then(function (j) {
      ST.packs = j && j.ok ? (j.pets || []) : null;
      if (ST.menu.classList.contains('on')) ST.menu.innerHTML = menuHtml();
    });
  }
  function closeAll() {
    if (!ST.pop) return;
    ST.pop.classList.remove('on', 'toast');
    ST.menu.classList.remove('on');
  }
  function toast(text) {
    if (!ST.mounted || ST.menu.classList.contains('on') || (ST.pop.classList.contains('on') && !ST.pop.classList.contains('toast'))) return;
    ST.pop.innerHTML = '<div class="pet-toast">' + S.esc(text) + '</div>';
    ST.pop.classList.add('on', 'toast');
    clearTimeout(ST.toastTm);
    ST.toastTm = setTimeout(function () { if (ST.pop.classList.contains('toast')) closeAll(); }, 5000);
  }
  function react(m, ms) {
    ST.react = m; update();
    setTimeout(function () { if (ST.react === m) { ST.react = null; update(); } }, ms);
  }

  /* ---------------- 挂载 ---------------- */
  function mount() {
    if (ST.mounted || PREF.off) return;
    const root = document.createElement('div');
    root.className = 'pet';
    root.setAttribute('role', 'button');
    root.tabIndex = 0;
    root.innerHTML = '<div class="pet-pop" role="dialog"></div><div class="pet-menu" role="menu"></div>'
      + '<div class="pet-hit"><div class="pet-art"></div><span class="pet-dot"></span></div>';
    document.body.appendChild(root);
    ST.root = root; ST.art = root.querySelector('.pet-art'); ST.pop = root.querySelector('.pet-pop');
    ST.menu = root.querySelector('.pet-menu'); ST.dot = root.querySelector('.pet-dot');
    ST.mounted = true;

    const hit = root.querySelector('.pet-hit');
    hit.addEventListener('pointerdown', onDown);
    hit.addEventListener('pointermove', onDragMove);
    hit.addEventListener('pointerup', onUp);
    hit.addEventListener('pointercancel', onUp);
    hit.addEventListener('contextmenu', function (e) { e.preventDefault(); endGreet(); openMenu(); });
    hit.addEventListener('pointerleave', function () { if (!DRAG) { ST.hover = false; ST.track = false; update(); } });
    root.addEventListener('keydown', function (e) {
      if (e.target !== root) return;
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openAsk(); }
      if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { e.preventDefault(); openMenu(); }
    });
    root.addEventListener('click', function (e) {
      const t = e.target.closest ? e.target.closest('[data-pet-pick],[data-pet-size],[data-pet-hide],[data-pet-reload],[data-pet-status]') : null;
      if (!t) return;
      if (t.hasAttribute('data-pet-reload')) { location.reload(); return; }
      if (t.hasAttribute('data-pet-status')) { togglePop(); return; }
      if (t.hasAttribute('data-pet-hide')) { hide(); return; }
      if (t.hasAttribute('data-pet-size')) { PREF.size = t.getAttribute('data-pet-size'); savePref(); renderArt(); clampPos(); ST.menu.innerHTML = menuHtml(); return; }
      PREF.pet = t.getAttribute('data-pet-pick'); savePref(); closeAll(); renderArt();
    });
    if (!ST.wired) {
      ST.wired = true;
      document.addEventListener('pointerdown', function (e) { if (ST.mounted && !ST.root.contains(e.target)) closeAll(); }, true);
      document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeAll(); });
      document.addEventListener('pointermove', onMove, { passive: true });
      document.addEventListener('visibilitychange', function () { if (ST.mounted && !document.hidden) poll(); });
      window.addEventListener('resize', function () { if (ST.mounted) clampPos(); });
    }

    renderArt();
    clampPos();
    if (!sessionStorage.getItem(GREET_KEY)) {
      try { sessionStorage.setItem(GREET_KEY, '1'); } catch (e) { /* 忽略 */ }
      ST.greet = true;
      setTimeout(endGreet, 2600);
    }
    update();
    ST.tick = setInterval(update, 1500);
    poll();
    if (S.loadLive) S.loadLive().then(function (live) {
      if (!live || typeof live.eventsReady !== 'function') return;
      live.eventsReady(function (es) {
        if (!es) return;
        es.addEventListener('notify', function (e) {
          let it = null;
          try { it = JSON.parse(e.data); } catch (x) { return; }
          if (!it || !it.title) return;
          react('jumping', 1600);
          toast('新消息 · ' + it.title);
        });
      });
    });
  }
  function hide() {
    PREF.off = true; savePref();
    if (!ST.mounted) return;
    clearInterval(ST.frameTm); clearInterval(ST.tick); clearTimeout(POLL_TM);
    if (ST.sheet) URL.revokeObjectURL(ST.sheet.url);
    ST.root.remove();
    ST.mounted = false; ST.sheet = null; ST.motion = '';
  }
  function show() { PREF.off = false; savePref(); mount(); }

  S.pet = { show: show, hide: hide, toggle: function () { if (ST.mounted) hide(); else show(); }, on: function () { return ST.mounted; }, state: ST, signals: SIG };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
