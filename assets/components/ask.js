/* ============================================================
 * Open Workbench · 工作台问答组件（ask.html 页面内 + 桌宠浮层共用）
 * 依赖 core.js（window.SA）。桥接口：GET /ask/meta · POST /ask/stream（SSE 流式，老桥回落 POST /ask/chat）。
 * 流式：判型 / 检索 / 知识库 / 个人上下文（人设与记忆条目名）/ 引擎 / 思考 / 工具 逐帧上屏，
 *       本机检索的引用先出（实测 ~0.2s），不再整轮缓冲；生成中发送键即停止键，断开连带杀掉 QoderCLI。
 * 两种 profile：
 *   generic —— 工作台问答，七类范围可多选，问题即检索；
 *   pet     —— 小橙个人助手（点桌宠 / ask.html?assistant=pet），人设 + 记忆 + 已启用技能，
 *              范围可全关（只靠人设/记忆/附件），对话摘要由桥写入本地记忆。
 * 数据面：回答由本地 QoderCLI 归纳，引用编号 [n] 可点。
 * 语音（仅 pet）：麦克风→WAV→桥 /pet/voice/asr（百炼识别，出本机）→自动发送→本地回答→
 *              /pet/voice/tts（百炼合成，出本机）→朗读并驱动 3D 形象嘴形；开关存 localStorage。
 * 隐私：对话仅存本会话 sessionStorage（按 empId 与 profile 隔离）；勾选知识库时 UI 明示查询词外发。
 * 安全：所有回答/片段/标题先 esc；外链与站内跳转一律经 S.safeUrl。
 * ============================================================ */
(function () {
  'use strict';
  const S = window.SA;
  if (!S || !S.bridge || S.ask) return;

  /* 浮层在任意页面可用：随组件注入样式；ask.html 已自带同名 link 时不重复 */
  (function ensureCss() {
    if (document.querySelector('link[href$="ask.css"]')) return;
    const cur = document.currentScript;
    const href = cur && cur.src ? cur.src.replace(/components\/ask\.js.*$/, 'css/ask.css') : '../assets/css/ask.css';
    const l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = href;
    document.head.appendChild(l);
  })();

  const DEFAULT_SCOPES = [
    { id: 'ontology', label: '本体', desc: '人物、客户、商机、目标、群组与关系边', network: false },
    { id: 'kb', label: '知识库', desc: '钉钉 / Obsidian / 百炼 / 阿里云文档', network: true },
    { id: 'relations', label: '协作关系', desc: '角色、负责域、是否已对接', network: false },
    { id: 'customers', label: '客户与商机', desc: '客户画像、GAAP 与 PPL 商机', network: false },
    { id: 'okr', label: 'OKR', desc: '目标、关键结果与完成口径', network: false },
    { id: 'cases', label: '案例与拓新', desc: '方案案例、拓新雷达线索', network: false },
    { id: 'work', label: '工作台账', desc: '历史工作、日报结论、资源报备', network: false }
  ];
  const SUGS = [
    '我负责哪些客户？各自最近的进展是什么',
    '最近一周我做了什么、有哪些待跟进',
    '云网络方向可以找谁协作',
    '当前 OKR 有哪些风险或缺口'
  ];
  const PET_SUGS = [
    '帮我总结一下今天的工作重点',
    '你记得我偏好的工作方式吗？',
    '我最近在跟进哪些客户？'
  ];
  const STORE_MSGS = 20;
  const NET_KEYS = ['user', 'assistant'];
  const CITE_VISIBLE = 3;
  /* 回复草稿：对象/语气小表单。语气与后端 scripts/lib/ask/index.js 的 TONES 对齐 */
  const DRAFT_TONES = ['自动', '正式', '平实', '简短'];
  const MAX_FILES = 6;
  const MAX_FILE_BYTES = 20 * 1024 * 1024;
  const MAX_FILE_TOTAL = 40 * 1024 * 1024;
  const FILE_EXT = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'pdf', 'txt', 'md', 'markdown',
    'csv', 'tsv', 'json', 'log', 'xml', 'yaml', 'yml', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx'];
  const IMG_EXT = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'];

  const ST = {
    host: null, shell: null, mode: 'page', float: null, profile: 'generic',
    el: {}, defs: DEFAULT_SCOPES.slice(),
    scopes: new Set(DEFAULT_SCOPES.map(s => s.id)),
    messages: [], sending: false, meta: null, pet: null, offline: false, offlineNote: '',
    engine: null, loaded: false, savedScopes: null,
    openCites: new Set(), atts: [], attSeq: 0,
    smartRoute: true, /* 智能路由（按问题类型分配各范围检索预算），localStorage 持久化 */
    /* 流式活体消息：liveMi 指向 ST.messages 里那条正在生长的回答，只重绘它自己的气泡 */
    liveMi: -1, liveTimer: 0, liveCtl: null, liveTick: null,
    voice: null, audio: null, audioUrl: '', spkCtx: null, spkAn: null, spkRaf: 0
  };

  function isPet() { return ST.profile === 'pet'; }
  function petName() { return (ST.pet && ST.pet.name) || '小橙'; }
  /* 小橙画像（assets/pet-avatar/avatar.jpg，AI 生成虚构人物）：
   * 加载成功后 bot 气泡头像由「橙」字升级为真人风数字人缩略图；失败保持文字头像。 */
  const AVATAR_URL = (function () {
    const cur = document.currentScript;
    const base = cur && cur.src ? cur.src.replace(/components\/ask\.js.*$/, '') : '../assets/';
    return base + 'pet-avatar/avatar.jpg';
  })();
  let PET_AV = false;
  (function preloadAvatar() {
    const im = new Image();
    im.onload = function () {
      PET_AV = true;
      if (ST.el.list && ST.messages.length) renderList(); /* 已有消息在屏：补换画像头像 */
    };
    im.onerror = function () { PET_AV = false; };
    im.src = AVATAR_URL;
  })();
  function avHtml(fb) {
    if (isPet() && PET_AV) return '<span class="ask-av pav" title="AI 生成形象"><img src="' + S.esc(AVATAR_URL) + '" alt="' + S.esc(petName()) + '" draggable="false"></span>';
    return '<span class="ask-av">' + fb + '</span>';
  }
  function storeKey() { return S.userKey('sa.ask.v1' + (isPet() ? '.pet' : '')); }
  /* 智能路由开关存 localStorage（跨会话保持；问答正文仍在 sessionStorage） */
  function routeKey() { return S.userKey('sa.ask.route.v1'); }
  function loadRoute() {
    try {
      const v = localStorage.getItem(routeKey());
      ST.smartRoute = v !== 'off';
    } catch (e) { ST.smartRoute = true; }
  }
  function saveRoute() {
    try { localStorage.setItem(routeKey(), ST.smartRoute ? 'on' : 'off'); } catch (e) { /* 隐私模式忽略 */ }
  }
  function store() {
    try {
      /* 生成中的活体消息不落盘：过程轨只在当轮可见，收口后才写会话（避免半截答案被当成历史） */
      const messages = ST.messages.filter(m => m && !m.streaming && NET_KEYS.indexOf(m.role) >= 0).slice(-STORE_MSGS).map(function (m) {
        return {
          role: m.role, text: String(m.text || '').slice(0, 8000),
          citations: Array.isArray(m.citations) ? m.citations.slice(0, 40) : [],
          scopeStats: Array.isArray(m.scopeStats) ? m.scopeStats.slice(0, 12) : [],
          attachments: Array.isArray(m.attachments) ? m.attachments.slice(0, MAX_FILES) : [],
          fallback: m.fallback === true, error: m.error === true, retry: m.retry || '',
          retryAtts: Array.isArray(m.retryAtts) ? m.retryAtts.slice(0, MAX_FILES) : [],
          retrievalMs: m.retrievalMs || 0, aiMs: m.aiMs || 0,
          totalMs: m.totalMs || 0, thinkingChars: m.thinkingChars || 0,
          type: m.type || null /* 问题判型徽章数据（草稿态不持久化，纯会话内交互） */
        };
      });
      sessionStorage.setItem(storeKey(), JSON.stringify({ messages, scopes: Array.from(ST.scopes) }));
    } catch (e) { /* 隐私模式/容量超限忽略 */ }
  }
  function restore() {
    if (ST.loaded) return;
    ST.loaded = true;
    let raw = null;
    try { raw = JSON.parse(sessionStorage.getItem(storeKey()) || 'null'); } catch (e) { raw = null; }
    if (!raw || !Array.isArray(raw.messages)) return;
    ST.messages = raw.messages.filter(m => m && NET_KEYS.indexOf(m.role) >= 0 && typeof m.text === 'string');
    /* 小橙允许「一个范围都不选」，因此空数组也要记住：null = 从未选过，[] = 用户主动全关 */
    if (Array.isArray(raw.scopes)) {
      ST.savedScopes = raw.scopes.map(String).slice(0, 20);
      const known = new Set(ST.defs.map(s => s.id));
      const picked = raw.scopes.filter(id => known.has(id));
      if (picked.length || isPet()) ST.scopes = new Set(picked);
    }
  }

  function defOf(id) { return ST.defs.filter(s => s.id === id)[0] || null; }
  function scopeLabels() { return ST.defs.filter(s => ST.scopes.has(s.id)).map(s => s.label); }
  function kbOn() { return ST.scopes.has('kb'); }
  function fmtMs(ms) {
    const n = Number(ms) || 0;
    return n < 1000 ? n + 'ms' : (n / 1000).toFixed(1) + 's';
  }
  function scrollBottom() {
    const list = ST.el.list;
    if (list) list.scrollTop = list.scrollHeight;
  }
  function setStatus(cls, text, title) {
    const e = ST.el.engine;
    if (!e) return;
    e.className = 'ask-engine' + (cls ? ' ' + cls : '');
    e.textContent = text;
    if (title) e.title = title;
  }
  /* 头部/输入区随 profile 与 meta 更新（小橙名字以桥配置为准） */
  function applyChrome() {
    if (ST.el.title) ST.el.title.textContent = isPet() ? petName() : '工作台问答';
    if (ST.el.badge) ST.el.badge.hidden = !isPet();
    if (ST.el.settings) ST.el.settings.hidden = !isPet();
    if (ST.el.input) {
      ST.el.input.placeholder = isPet()
        ? '问' + petName() + '任何事，或让我记一条笔记…'
        : '问工作台里的任何事，或上传文件 / 图片…';
    }
    if (ST.shell) ST.shell.dataset.profile = ST.profile;
    if (ST.float) ST.float.setAttribute('aria-label', isPet() ? petName() + ' · 个人助手' : '工作台问答');
  }

  /* ---------------- 渲染 ---------------- */
  function inline(s) {
    return S.esc(s)
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\[(\d+)\]/g, function (m, n) { return '<button type="button" class="ask-cite" data-cite="' + n + '">' + n + '</button>'; });
  }
  function answerHtml(text) {
    const lines = String(text || '').replace(/\r/g, '').split('\n');
    let out = '', list = false, para = [];
    function flush() { if (para.length) { out += '<p>' + para.map(inline).join('<br>') + '</p>'; para = []; } }
    function closeList() { if (list) { out += '</ul>'; list = false; } }
    for (const raw of lines) {
      const l = raw.trim();
      if (!l) { flush(); closeList(); continue; }
      const bullet = /^[-*•]\s+/.test(l);
      const num = /^\d+[.、)]\s+/.test(l);
      if (bullet || num) {
        flush();
        if (!list) { out += '<ul>'; list = true; }
        out += '<li>' + inline(l.replace(/^[-*•]\s+/, '').replace(/^\d+[.、)]\s+/, '')) + '</li>';
      } else {
        closeList();
        para.push(l);
      }
    }
    flush(); closeList();
    return out || '<p>' + S.esc(text) + '</p>';
  }
  function fmtSize(n) {
    const v = Number(n) || 0;
    if (v < 1024) return v + 'B';
    if (v < 1024 * 1024) return (v / 1024).toFixed(v < 10 * 1024 ? 1 : 0) + 'KB';
    return (v / 1024 / 1024).toFixed(1) + 'MB';
  }
  function copyText(text) {
    return new Promise(function (resolve) {
      const t = String(text == null ? '' : text);
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(t).then(function () { resolve(true); }, function () { resolve(fallbackCopy(t)); });
        return;
      }
      resolve(fallbackCopy(t));
    });
  }
  function fallbackCopy(text) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:-1000px;left:-1000px;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return !!ok;
    } catch (e) { return false; }
  }
  function flashBtn(btn, text) {
    if (!btn) return;
    const old = btn.dataset.label || btn.textContent;
    btn.dataset.label = old;
    btn.textContent = text;
    btn.classList.add('ok');
    clearTimeout(btn._tm);
    btn._tm = setTimeout(function () { btn.textContent = old; btn.classList.remove('ok'); }, 1500);
  }
  function citeLine(c) {
    const meta = [c.scopeLabel, c.meta].filter(Boolean).join(' · ');
    let href = '';
    try { href = new URL(S.safeUrl(c.href), location.href).href; } catch (e) { href = S.safeUrl(c.href); }
    if (c.url && /^https?:\/\//i.test(String(c.url))) href = String(c.url);
    return '[' + c.n + '] ' + c.title + (meta ? '（' + meta + '）' : '')
      + (c.snippet ? '\n    ' + c.snippet : '') + (href ? '\n    ' + href : '');
  }
  function citeCard(c) {
    const href = S.safeUrl(c.href);
    const meta = [c.scopeLabel, c.meta].filter(Boolean).map(S.esc).join(' · ');
    const ext = c.url && /^https?:\/\//i.test(String(c.url))
      ? '<a class="ext" href="' + S.esc(S.safeUrl(c.url)) + '" target="_blank" rel="noopener">原文</a>' : '';
    return '<div class="ask-citecard" data-citecard="' + S.esc(c.n) + '">'
      + '<span class="cn">' + S.esc(c.n) + '</span>'
      + '<div class="cb">' + (href ? '<a class="ct" href="' + S.esc(href) + '"><b>' + S.esc(c.title) + '</b></a>' : '<span class="ct"><b>' + S.esc(c.title) + '</b></span>')
      + (meta ? '<span class="cm">' + meta + '</span>' : '')
      + (c.snippet ? '<span class="cs">' + S.esc(c.snippet) + '</span>' : '')
      + '</div>' + ext
      + '<button type="button" class="ask-citecopy" data-copy-cite="' + S.esc(c.n) + '" aria-label="复制这条引用" title="复制这条引用">复制</button>'
      + '</div>';
  }
  function userAttsHtml(m) {
    const list = Array.isArray(m.attachments) ? m.attachments : [];
    if (!list.length) return '';
    return '<div class="ask-matts">' + list.map(function (a) {
      const thumb = a.thumb && /^data:image\//i.test(String(a.thumb))
        ? '<img src="' + S.esc(a.thumb) + '" alt="">'
        : '<span class="af">' + (a.kind === 'image' ? '图' : '文') + '</span>';
      return '<span class="ask-matt" title="' + S.esc(a.name) + '">' + thumb
        + '<span class="an">' + S.esc(a.name) + '</span>'
        + '<span class="as">' + fmtSize(a.size) + '</span></span>';
    }).join('') + '</div>';
  }
  function citesHtml(m, i) {
    const cites = Array.isArray(m.citations) ? m.citations : [];
    if (!cites.length) return '';
    const open = ST.openCites.has(i);
    const shown = open ? cites : cites.slice(0, CITE_VISIBLE);
    const hidden = cites.length - shown.length;
    const toggle = cites.length > CITE_VISIBLE
      ? '<button type="button" class="ask-cites-btn" data-cites-toggle="' + i + '">' + (open ? '收起' : '展开全部 ' + cites.length + ' 条') + '</button>'
      : '';
    return '<div class="ask-cites"><div class="ask-cites-h"><span>引用 ' + cites.length + ' 条'
      + (cites.length > CITE_VISIBLE && !open ? ' · 默认展示前 ' + CITE_VISIBLE + ' 条' : '') + '</span>'
      + '<span class="ask-cites-tools">' + toggle
      + '<button type="button" class="ask-cites-btn" data-copy-cites="' + i + '">复制</button>'
      + '</span></div>'
      + shown.map(citeCard).join('')
      + (hidden > 0 ? '<div class="ask-cites-more">还有 ' + hidden + ' 条未展示</div>' : '')
      + '</div>';
  }
  /* 判型徽章：m.type = {id,label,by,confidence,primary,secondary}|null（/ask/chat 回包） */
  function scopeLabelOf(id) {
    const d = ST.defs.filter(function (s) { return s.id === id; })[0];
    return d ? d.label : id;
  }
  function typeChipHtml(m) {
    const t = m.type;
    if (!t || !t.id) return '';
    const src = t.by === 'decision'
      ? '决策模型' + (typeof t.confidence === 'number' ? ' ' + Math.round(t.confidence * 100) + '%' : '')
      : (t.by === 'rule' ? '规则判定' : (t.by === 'fallback' ? '未判出' : ''));
    const prim = (Array.isArray(t.primary) ? t.primary : []).filter(function (id) { return ST.scopes.has(id); });
    const sec = (Array.isArray(t.secondary) ? t.secondary : []).filter(function (id) { return ST.scopes.has(id); });
    const focus = [];
    if (prim.length) {
      focus.push('主范围深取：' + prim.map(scopeLabelOf).join('、'));
      if (sec.length) focus.push('辅：' + sec.map(scopeLabelOf).join('、'));
    }
    return '<div class="ask-typed"><span class="ask-type-chip">问题类型：' + S.esc(t.label || t.id) + '</span>'
      + (src ? '<span class="ask-type-src">' + S.esc(src) + '</span>' : '')
      + (focus.length && ST.smartRoute ? '<span class="ask-type-route">' + S.esc(focus.join(' · ')) + '</span>' : '')
      + '</div>';
  }
  /* 回复草稿：内联小表单（对象 + 语气）→ POST /ask/draft → 草稿卡。draft 态不进 sessionStorage */
  function draftFormHtml(m, i) {
    if (!m.draftOpen) return '';
    const target = String(m.draftTarget || '');
    const tone = DRAFT_TONES.indexOf(m.draftTone) >= 0 ? m.draftTone : '自动';
    return '<div class="ask-draft-form">'
      + '<input data-draft-target type="text" maxlength="80" placeholder="回复对象（如：客户 CTO 王总 / 项目群，可留空）" value="' + S.esc(target) + '" aria-label="回复对象">'
      + '<select data-draft-tone aria-label="语气">' + DRAFT_TONES.map(function (tn) {
        return '<option value="' + S.esc(tn) + '"' + (tn === tone ? ' selected' : '') + '>' + S.esc(tn) + '</option>';
      }).join('') + '</select>'
      + '<button type="button" class="ask-ib" data-draft-go="' + i + '"' + (m.draftBusy ? ' disabled' : '') + '>'
      + (m.draftBusy ? '生成中…' : (m.draft ? '重新生成' : '生成草稿')) + '</button>'
      + '<button type="button" class="ask-ib" data-draft-close="' + i + '"' + (m.draftBusy ? ' disabled' : '') + '>收起</button>'
      + '</div>';
  }
  function draftCardHtml(m, i) {
    const d = m.draft;
    if (!d) return '';
    if (m.draftBusy) return '<div class="ask-draft-card"><div class="ask-draft-h"><span class="ask-draft-t">回复草稿</span></div><div class="ask-typing"><span class="sp"></span>正在按检索结果拟稿…</div></div>';
    if (!d.ok) return '<div class="ask-draft-card"><div class="ask-draft-h"><span class="ask-draft-t">回复草稿</span></div>'
      + '<div class="ask-draft-err">' + S.esc(d.note || '生成失败') + '</div></div>';
    const gaps = Array.isArray(d.gaps) && d.gaps.length
      ? '<div class="ask-draft-gaps">待你确认或补充：' + d.gaps.map(function (g) { return S.esc(g); }).join('；') + '</div>'
      : '';
    return '<div class="ask-draft-card">'
      + '<div class="ask-draft-h"><span class="ask-draft-t">回复草稿</span>'
      + (d.tone ? '<span class="ask-draft-tone">' + S.esc(d.tone) + '</span>' : '')
      + '<span class="ask-draft-tools">'
      + '<button type="button" class="ask-ib" data-copy-draft="' + i + '">复制</button>'
      + '<button type="button" class="ask-ib" data-draft-go="' + i + '">重新生成</button>'
      + '</span></div>'
      + '<div class="ask-draft-text">' + S.esc(d.text) + '</div>'
      + gaps + '</div>';
  }
  function questionOf(mi) {
    for (let k = mi - 1; k >= 0; k--) {
      const m = ST.messages[k];
      if (m && m.role === 'user') return String(m.text || '');
    }
    return '';
  }
  function focusDraftInput(mi) {
    const wrap = ST.el.list ? ST.el.list.querySelector('[data-mi="' + mi + '"]') : null;
    const tin = wrap ? wrap.querySelector('[data-draft-target]') : null;
    if (tin) tin.focus();
  }
  async function draftFor(mi) {
    const m = ST.messages[mi];
    if (!m || m.error || m.draftBusy) return;
    if (ST.offline) {
      const ok = await connect();
      if (!ok) { m.draft = { ok: false, note: '本地服务未连接' }; renderList(); return; }
    }
    /* 先从 DOM 读表单值再重渲染（renderList 整体重建 DOM） */
    const wrap = ST.el.list ? ST.el.list.querySelector('[data-mi="' + mi + '"]') : null;
    const tin = wrap ? wrap.querySelector('[data-draft-target]') : null;
    const tsel = wrap ? wrap.querySelector('[data-draft-tone]') : null;
    if (tin) m.draftTarget = String(tin.value || '').slice(0, 80);
    if (tsel && DRAFT_TONES.indexOf(tsel.value) >= 0) m.draftTone = tsel.value;
    const q = questionOf(mi);
    if (!q) { m.draft = { ok: false, note: '未找到这条回答对应的问题' }; renderList(); return; }
    m.draftBusy = true;
    m.draft = null;
    renderList();
    const scopes = ST.defs.filter(s => ST.scopes.has(s.id)).map(s => s.id);
    const history = ST.messages.slice(0, mi)
      .filter(x => !x.error && (x.role === 'user' || x.role === 'assistant'))
      .slice(-12)
      .map(function (x) { return { role: x.role, text: String(x.text || '').slice(0, 2000) }; });
    const body = { q: q, scopes: scopes, history: history, target: m.draftTarget || '', tone: m.draftTone || '自动' };
    if (!ST.smartRoute) body.route = false;
    let r = null;
    try { r = await S.bridge.post('/ask/draft', body, 185000); } catch (e) { r = { ok: false, note: String((e && e.message) || e) }; }
    m.draftBusy = false;
    if (!r || r.ok !== true) {
      if (r && r.offline) { ST.offline = true; setStatus('bad', '本地服务未连接'); }
      m.draft = { ok: false, note: (r && r.note) || '生成失败' };
    } else if (r.draft && r.draft.text) {
      m.draft = {
        ok: true, text: String(r.draft.text),
        tone: String(r.draft.tone || ''),
        gaps: Array.isArray(r.draft.gaps) ? r.draft.gaps.map(function (g) { return String(g).slice(0, 80); }).slice(0, 5) : []
      };
    } else {
      m.draft = {
        ok: false,
        note: (r.draft && Array.isArray(r.draft.gaps) && r.draft.gaps.length)
          ? r.draft.gaps.join('；')
          : '当前范围内没有检索到相关资料，草稿无从生成'
      };
    }
    renderList();
  }
  /* ---------------- 过程轨（流式）：判型 / 检索 / 知识库 / 上下文 / 引擎 / 工具 ----------------
   * 桥按阶段推 frame，这里按 stage 键 upsert（run → done 覆盖），固定阶段序展示，未知阶段排后。 */
  const STAGE_LABEL = {
    classify: '判定问题类型', retrieve: '检索本机范围', kb: '知识库联邦检索',
    engine: '本机引擎生成', tool: '调用工具'
  };
  const STAGE_ORDER = ['classify', 'retrieve', 'kb', 'engine', 'tool'];
  function stageRank(key) {
    const i = STAGE_ORDER.indexOf(key);
    return i < 0 ? 90 : i;
  }
  function upsertStage(m, d) {
    if (!m || !d || !d.stage) return;
    const list = m.rail || (m.rail = []);
    const key = String(d.stage);
    let row = null;
    for (const r of list) if (r.key === key) { row = r; break; }
    if (!row) { row = { key: key, label: STAGE_LABEL[key] || key, state: 'run', detail: '', ms: 0 }; list.push(row); }
    if (d.label) row.label = String(d.label);
    if (d.state) row.state = String(d.state);
    if (d.detail != null && d.detail !== '') row.detail = String(d.detail);
    else if (d.note && !row.detail) row.detail = String(d.note);
    if (d.ms) row.ms = Number(d.ms) || 0;
    list.sort(function (a, b) { return stageRank(a.key) - stageRank(b.key); });
  }
  function fmtChars(n) {
    const v = Number(n) || 0;
    return v < 1000 ? v + ' 字' : (v / 1000).toFixed(1) + 'k 字';
  }
  const LAYER_LABEL = { persona: '人设', memory: '记忆', skill: '技能', context: '上下文' };
  /* 个人上下文一行：只报层数与字数（桥不回正文），点开列条目名 */
  function ctxHtml(m) {
    const c = m.ctx;
    if (!c) return '';
    const layers = Array.isArray(c.layers) ? c.layers : [];
    if (!c.chars) {
      return '<div class="ask-rr done"><span class="rr-i"></span><span class="rr-t">个人上下文</span>'
        + '<span class="rr-d">' + S.esc(c.note || '本轮未注入') + '</span></div>';
    }
    const bits = [];
    for (const k of ['persona', 'memory', 'skill']) {
      const n = layers.filter(function (l) { return l.layer === k; }).length;
      if (n) bits.push(LAYER_LABEL[k] + ' ' + n);
    }
    const sum = '个人上下文 · ' + fmtChars(c.chars) + (bits.length ? '（' + bits.join(' · ') + '）' : '');
    if (!layers.length) return '<div class="ask-rr done"><span class="rr-i"></span><span class="rr-t">' + S.esc(sum) + '</span></div>';
    const open = m.ctxOpen === true;
    return '<div class="ask-rr done ctx' + (open ? ' open' : '') + '">'
      + '<button type="button" class="rr-tog" data-ctx-tog="1" aria-expanded="' + (open ? 'true' : 'false') + '">'
      + '<span class="rr-i"></span><span class="rr-t">' + S.esc(sum) + '</span><span class="rr-x">' + (open ? '收起' : '展开') + '</span></button>'
      + (open ? '<ul class="rr-list">' + layers.map(function (l) {
        return '<li><b>' + S.esc(LAYER_LABEL[l.layer] || '上下文') + '</b>' + S.esc(l.title || '')
          + (l.detail && l.detail !== l.title ? '<em>' + S.esc(l.detail) + '</em>' : '') + '</li>';
      }).join('') + '</ul>' : '')
      + '</div>';
  }
  function railHtml(m) {
    const rows = Array.isArray(m.rail) ? m.rail : [];
    if (!rows.length && !m.ctx) return '';
    let h = '<div class="ask-rail">';
    for (const r of rows) {
      h += '<div class="ask-rr ' + S.esc(r.state) + '">'
        + '<span class="rr-i">' + (r.state === 'run' ? '<span class="sp"></span>' : '') + '</span>'
        + '<span class="rr-t">' + S.esc(r.label) + '</span>'
        + (r.detail ? '<span class="rr-d">' + S.esc(r.detail) + '</span>' : '')
        + (r.ms ? '<span class="rr-ms">' + fmtMs(r.ms) + '</span>' : '')
        + '</div>';
    }
    return h + ctxHtml(m) + '</div>';
  }
  /* 思考过程：生成中默认展开、收口后默认收起（正文优先）；折叠态用行数夹取，不开内层滚动窗 */
  function thinkHtml(m) {
    const t = String(m.thinking || '');
    if (!t) return '';
    const open = m.thinkOpen !== false;
    return '<div class="ask-think' + (open ? ' open' : '') + '">'
      + '<button type="button" class="ask-think-h" data-think-tog="1" aria-expanded="' + (open ? 'true' : 'false') + '">'
      + '<span>思考过程 · ' + fmtChars(t.length) + (m.streaming ? ' · 进行中' : '') + '</span>'
      + '<span class="rr-x">' + (open ? '收起' : '展开') + '</span></button>'
      + '<div class="ask-think-b' + (open ? '' : ' clamp') + '">' + S.esc(t).replace(/\n/g, '<br>') + '</div>'
      + '</div>';
  }
  function toolsHtml(m) {
    const list = Array.isArray(m.tools) ? m.tools : [];
    if (!list.length) return '';
    return '<div class="ask-tools">' + list.map(function (t) {
      const arg = t.input ? JSON.stringify(t.input).slice(0, 80) : '';
      return '<span class="ask-tool" title="' + S.esc(arg) + '">' + S.esc(t.name || '工具') + '</span>';
    }).join('') + '</div>';
  }
  /* bot 气泡内容（外壳由 msgHtml 套）：流式期间只重绘这一段，避免整表重建打断滚动与输入 */
  function botInner(m, i) {
    if (m.error) {
      let e = '<div class="ask-badge">' + (m.aborted ? '已停止' : '请求失败') + '</div>'
        + '<div class="ask-ans">' + answerHtml(m.text) + '</div>';
      e += railHtml(m) + thinkHtml(m);
      if (m.retry) e += '<div class="ask-stats"><button type="button" class="ask-ib" data-retry="' + i + '">重试</button></div>';
      return e;
    }
    let h = railHtml(m);
    h += thinkHtml(m);
    h += toolsHtml(m);
    if (m.text) {
      if (m.fallback) h += '<div class="ask-badge">AI 引擎未就绪 · 以下是检索结果</div>';
      h += '<div class="ask-ans">' + answerHtml(m.text) + '</div>';
    } else if (m.streaming) {
      h += '<div class="ask-typing"><span class="sp"></span>' + (isPet() ? '正在回想…' : '正在生成回答…') + '</div>';
    } else {
      h += '<div class="ask-ans">' + answerHtml(m.text || '（无回答）') + '</div>';
    }
    h += citesHtml(m, i);
    h += typeChipHtml(m);
    const st = Array.isArray(m.scopeStats) ? m.scopeStats.filter(s => s && (s.matched > 0 || s.note)) : [];
    const parts = [];
    if (st.length) parts.push('检索：' + st.map(s => s.label + ' ' + (s.matched || 0)).join(' · '));
    if (m.streaming) parts.push('进行中 · ' + fmtMs(Date.now() - (m.t0 || Date.now())));
    else {
      if (m.thinkingChars) parts.push('思考 ' + fmtChars(m.thinkingChars));
      if (m.totalMs || m.retrievalMs || m.aiMs) parts.push('耗时 ' + fmtMs(m.totalMs || ((m.retrievalMs || 0) + (m.aiMs || 0))));
    }
    if (m.aiNote && !m.streaming) parts.push(m.aiNote);
    if (parts.length) h += '<div class="ask-stats">' + S.esc(parts.join(' · ')) + '</div>';
    /* 回复草稿入口：正常回答（非 fallback/非 error）、非小橙模式、非流式中 */
    if (!isPet() && !m.fallback && !m.streaming && m.text) {
      h += '<div class="ask-draft-acts"><button type="button" class="ask-ib" data-draft-open="' + i + '">生成回复草稿</button>'
        + '<span class="ask-draft-tip">按这条回答拟一版可直接发送的回复（不带引用编号）</span></div>';
      h += draftFormHtml(m, i);
      h += draftCardHtml(m, i);
    }
    return h;
  }
  function msgHtml(m, i) {
    if (m.role === 'user') {
      return '<div class="ask-msg user"><span class="ask-av">我</span><div class="ask-bubble">'
        + (m.text ? S.esc(m.text) : '') + userAttsHtml(m) + '</div></div>';
    }
    return '<div class="ask-msg bot' + (m.streaming ? ' live' : '') + '" data-mi="' + i + '">'
      + avHtml(isPet() ? '橙' : '问') + '<div class="ask-bubble">' + botInner(m, i) + '</div></div>';
  }
  function offlineHtml() {
    if (isPet()) {
      return '<div class="ask-offline">' + S.esc(ST.offlineNote || '小橙当前不可用：本地服务未运行或小橙已关闭。')
        + ' 可在<a href="' + S.esc(S.safeUrl('pet.html')) + '">小橙设置</a>里检查；启动 <code>npm run bridge</code> 后'
        + '<button type="button" class="btn sm" data-act="retry">重新检测</button></div>';
    }
    return '<div class="ask-offline">本地服务未运行：问答需要本地桥做检索、QoderCLI 做归纳。'
      + '启动 <code>npm run bridge</code> 后<button type="button" class="btn sm" data-act="retry">重新检测</button></div>';
  }
  function renderScopes() {
    const box = ST.el.scopes;
    if (!box) return;
    if (isPet() && !ST.defs.length) { box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;
    box.innerHTML = '<span class="sk-label">检索范围</span>' + ST.defs.map(function (s) {
      const on = ST.scopes.has(s.id);
      return '<button type="button" class="ask-chip' + (on ? ' on' : '') + '" data-scope="' + s.id + '"'
        + ' aria-pressed="' + (on ? 'true' : 'false') + '" title="' + S.esc(s.desc || '') + '">'
        + '<span class="dot"></span>' + S.esc(s.label)
        + (s.network ? '<span class="net">外发</span>' : '') + '</button>';
    }).join('')
    /* 智能路由开关：判型→按类型给各范围分配检索预算；关掉则七范围均摊（旧行为） */
    + (isPet() ? '' : '<button type="button" class="ask-chip route' + (ST.smartRoute ? ' on' : '') + '" data-route-chip="1"'
      + ' aria-pressed="' + (ST.smartRoute ? 'true' : 'false') + '"'
      + ' title="自动判定问题类型（客户/案例/找人/OKR/台账…），主范围深取、其余浅取；判型仅发送问题文本">智能路由</button>');
  }
  function renderNote() {
    const n = ST.el.note;
    if (!n) return;
    if (kbOn()) {
      n.hidden = false;
      n.className = 'ask-note';
      n.textContent = '知识库范围会把查询词发送到已配置来源（钉钉 / 百炼为云通道）；其余范围只读本机快照。';
    } else {
      n.hidden = true;
    }
  }
  function renderFoot() {
    const hint = ST.el.hint;
    if (!hint) return;
    const labels = scopeLabels();
    if (isPet()) {
      const mem = ST.pet && ST.pet.capture !== false ? ' · 对话摘要存入小橙本地记忆' : '';
      const vp = voiceReady() ? ' · 语音识别与朗读经百炼（出本机）' : '';
      hint.textContent = (labels.length ? labels.join(' / ') : '仅人设、记忆与附件') + ' · 回答只在本机生成' + mem + vp;
      return;
    }
    hint.textContent = labels.length ? labels.join(' / ') + ' · 回答只在本机生成' : '至少选择一个检索范围';
  }

  /* ---------------- 附件 ---------------- */
  function fileExt(name) {
    const m = /\.([a-z0-9]{1,8})$/i.exec(String(name || ''));
    return m ? m[1].toLowerCase() : '';
  }
  function normFile(file) {
    let name = String(file.name || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
    let ext = fileExt(name);
    if (!ext && /^image\//i.test(file.type || '')) {
      ext = (String(file.type).split('/')[1] || 'png').toLowerCase().replace('jpeg', 'jpg');
      name = (name || '粘贴图片') + '.' + ext;
    }
    return { name: name || '附件', ext: ext, mime: file.type || '' };
  }
  function makeThumb(file) {
    return new Promise(function (resolve) {
      if (!/^image\//i.test(file.type || '')) { resolve(''); return; }
      try {
        const fr = new FileReader();
        fr.onload = function () {
          const img = new Image();
          img.onload = function () {
            try {
              const w = 160, h = Math.max(1, Math.round(img.height * w / img.width));
              const cv = document.createElement('canvas');
              cv.width = w; cv.height = h;
              cv.getContext('2d').drawImage(img, 0, 0, w, h);
              resolve(cv.toDataURL('image/jpeg', 0.72));
            } catch (e) { resolve(''); }
          };
          img.onerror = function () { resolve(''); };
          img.src = fr.result;
        };
        fr.onerror = function () { resolve(''); };
        fr.readAsDataURL(file);
      } catch (e) { resolve(''); }
    });
  }
  function attChip(a) {
    const thumb = a.thumb && /^data:image\//i.test(String(a.thumb))
      ? '<img src="' + S.esc(a.thumb) + '" alt="">'
      : '<span class="af">' + (a.kind === 'image' ? '图' : '文') + '</span>';
    const status = a.status === 'uploading'
      ? '<span class="sp"></span>'
      : a.status === 'error'
        ? '<em class="bad">上传失败</em><button type="button" class="ask-att-retry" data-att-retry="' + a.key + '">重试</button>'
        : '<em>' + fmtSize(a.size) + '</em>';
    return '<span class="ask-att ' + a.status + '" title="' + S.esc(a.status === 'error' ? (a.note || a.name) : a.name) + '">'
      + thumb + '<span class="an">' + S.esc(a.name) + '</span>' + status
      + '<button type="button" class="ask-att-x" data-att-remove="' + a.key + '" aria-label="移除附件">×</button></span>';
  }
  function renderAtts() {
    if (!ST.el.atts) return;
    ST.el.atts.hidden = !ST.atts.length;
    ST.el.atts.innerHTML = ST.atts.map(attChip).join('');
    updateSendState();
  }
  function liveMsg() {
    const m = ST.liveMi >= 0 ? ST.messages[ST.liveMi] : null;
    return m && m.streaming ? m : null;
  }
  function updateSendState() {
    const b = ST.el.send;
    if (!b) return;
    const up = ST.atts.some(function (a) { return a.status === 'uploading'; });
    /* 生成中：发送键变停止键（流式可中断，中断会连带杀掉本机 QoderCLI 子进程） */
    if (liveMsg()) {
      b.disabled = false;
      b.textContent = '停止';
      b.classList.add('stop');
      b.title = '停止本轮生成';
    } else {
      b.classList.remove('stop');
      b.title = '';
      b.disabled = ST.sending || up;
      b.textContent = ST.sending ? '归纳中…' : (up ? '上传中…' : '发送');
    }
    const f = ST.el.attach;
    if (f) f.disabled = ST.sending;
    const mic = ST.el.mic;
    if (mic) mic.disabled = ST.sending;
  }
  function uploadOne(att) {
    att.status = 'uploading';
    att.note = '';
    renderAtts();
    const file = att.file;
    S.bridge.ping().then(function (on) {
      if (!on) throw new Error('本地服务未连接');
      const base = S.bridge.state().base;
      const ctl = window.AbortController ? new AbortController() : null;
      att.ctl = ctl;
      const tm = ctl ? setTimeout(function () { ctl.abort(); }, 120000) : null;
      return fetch(base + '/ask/upload?name=' + encodeURIComponent(att.name), {
        method: 'POST',
        headers: { 'X-Open-Workbench': '1', 'Content-Type': att.mime || 'application/octet-stream' },
        body: file,
        signal: ctl ? ctl.signal : undefined
      }).finally(function () { if (tm) clearTimeout(tm); });
    }).then(function (r) {
      return r.json().catch(function () { return { ok: false, note: 'HTTP ' + r.status }; });
    }).then(function (j) {
      if (!j || j.ok !== true || !j.attachment) throw new Error((j && j.note) || '上传失败');
      const a = j.attachment;
      att.id = a.id; att.name = a.name || att.name; att.size = a.size || att.size;
      att.mime = a.mime || att.mime; att.kind = a.kind || att.kind;
      att.status = 'ready';
      renderAtts();
    }).catch(function (e) {
      if (!att.file || ST.atts.indexOf(att) < 0) return;
      att.status = 'error';
      att.note = String((e && e.message) || e);
      renderAtts();
    });
  }
  function addFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    if (ST.offline) { flashNote('本地服务未连接，附件无法上传'); return; }
    let total = ST.atts.reduce(function (n, a) { return n + (a.size || 0); }, 0);
    for (const file of files) {
      if (ST.atts.length >= MAX_FILES) { flashNote('单次最多 ' + MAX_FILES + ' 个附件'); break; }
      const nf = normFile(file);
      if (FILE_EXT.indexOf(nf.ext) < 0) { flashNote('不支持的文件类型：' + nf.name); continue; }
      if (file.size > MAX_FILE_BYTES) { flashNote(nf.name + ' 超过 20MB'); continue; }
      if (total + file.size > MAX_FILE_TOTAL) { flashNote('附件总大小超过 40MB'); break; }
      total += file.size;
      const att = {
        key: 'a' + (++ST.attSeq), id: '', file: file, name: nf.name, size: file.size, mime: nf.mime,
        kind: IMG_EXT.indexOf(nf.ext) >= 0 ? 'image' : 'file',
        status: 'uploading', thumb: '', url: '', note: '', ctl: null
      };
      if (att.kind === 'image') {
        att.url = URL.createObjectURL(file);
        makeThumb(file).then(function (t) { att.thumb = t; renderAtts(); });
      }
      ST.atts.push(att);
      renderAtts();
      uploadOne(att);
    }
  }
  function removeAtt(key) {
    const i = ST.atts.map(function (a) { return a.key; }).indexOf(key);
    if (i < 0) return;
    const a = ST.atts[i];
    if (a.ctl) { try { a.ctl.abort(); } catch (e) { /* 已结束 */ } }
    if (a.url) { try { URL.revokeObjectURL(a.url); } catch (e) { /* 忽略 */ } }
    ST.atts.splice(i, 1);
    renderAtts();
  }
  function clearAtts() {
    for (const a of ST.atts) {
      if (a.ctl) { try { a.ctl.abort(); } catch (e) { /* 已结束 */ } }
      if (a.url) { try { URL.revokeObjectURL(a.url); } catch (e) { /* 忽略 */ } }
    }
    ST.atts = [];
    renderAtts();
  }
  function attMeta(a) {
    return { id: a.id, name: a.name, size: a.size, mime: a.mime, kind: a.kind, thumb: a.thumb || '' };
  }
  function emptyHtml() {
    if (isPet()) {
      const sugs = ST.pet && Array.isArray(ST.pet.suggestions) && ST.pet.suggestions.length ? ST.pet.suggestions : PET_SUGS;
      const greeting = (ST.pet && ST.pet.greeting) || '';
      return '<div class="ask-empty ask-empty-pet"><div class="ae-ico">橙</div>'
        + '<h3>' + S.esc(greeting ? greeting + '，我是' + petName() : '我是' + petName()) + '</h3>'
        + '<p>我了解你的人设、记忆和已启用的工作台技能，回答只在本机生成；<br>对话摘要会写进当天记忆，人设与技能改动需要你确认后才生效。</p>'
        + '<div class="ask-sugs">' + sugs.slice(0, 6).map(function (q) {
          return '<button type="button" class="ask-sug" data-sug="' + S.esc(q) + '">' + S.esc(q) + '</button>';
        }).join('') + '</div></div>';
    }
    return '<div class="ask-empty"><div class="ae-ico">问</div><h3>工作台里的一切，直接问</h3>'
      + '<p>本体关系、知识库、协作关系、客户商机、OKR、案例拓新、工作台账；<br>自动判定问题类型、主范围深取，回答带引用编号可回原页核对；支持上传文件与截图，也能一键生成可发送的回复草稿。</p>'
      + '<div class="ask-sugs">' + SUGS.map(function (q) {
        return '<button type="button" class="ask-sug" data-sug="' + S.esc(q) + '">' + S.esc(q) + '</button>';
      }).join('') + '</div></div>';
  }
  function renderList() {
    const box = ST.el.list;
    if (!box) return;
    let h = '';
    if (ST.offline) h += offlineHtml();
    if (!ST.messages.length) {
      h += emptyHtml();
    } else {
      /* 生成中的那条回答本身就在 messages 里（streaming:true），不再另挂占位气泡 */
      h += ST.messages.map(msgHtml).join('');
    }
    box.innerHTML = h;
    scrollBottom();
  }
  /* 流式重绘：只换活体气泡的内部 HTML。整表重建会打断滚动位置、把展开的思考/上下文折回去，
   * 且每帧重建几十条消息的 DOM 会拖慢长对话；因此这里定位到最后那条 bot 气泡单点更新。 */
  function nearBottom() {
    const l = ST.el.list;
    if (!l) return true;
    return l.scrollHeight - l.scrollTop - l.clientHeight < 140;
  }
  function renderLive() {
    const mi = ST.liveMi;
    const m = mi >= 0 ? ST.messages[mi] : null;
    if (!m) return;
    const bubble = ST.el.list && ST.el.list.querySelector('[data-mi="' + mi + '"] .ask-bubble');
    if (!bubble) { renderList(); return; }
    const stick = nearBottom();
    bubble.innerHTML = botInner(m, mi);
    if (stick) scrollBottom();
  }
  function liveDirty() {
    if (ST.liveTimer) return;
    /* 用 setTimeout 而不是 requestAnimationFrame：页面切到后台时 rAF 会被完全暂停，
     * 生成过程就冻在上一帧（回到前台才补齐）；定时器在后台只是被降频到 ~1s，仍会走。 */
    ST.liveTimer = setTimeout(function () { ST.liveTimer = 0; renderLive(); }, 60);
  }
  /* 引擎生成阶段可能十几秒没有任何帧：靠这个心跳把「进行中 · Ns」走动，别看着像卡死 */
  function startLiveTick() {
    stopLiveTick();
    ST.liveTick = setInterval(liveDirty, 500);
  }
  function stopLiveTick() {
    if (ST.liveTick) { clearInterval(ST.liveTick); ST.liveTick = null; }
    if (ST.liveTimer) { clearTimeout(ST.liveTimer); ST.liveTimer = 0; }
  }
  function renderAll() { renderScopes(); renderNote(); renderFoot(); renderAtts(); renderList(); }
  function setSending(on) {
    ST.sending = on;
    updateSendState();
    renderList();
  }

  /* ---------------- 数据 ---------------- */
  async function connect() {
    setStatus('', '检测中…');
    const j = await S.bridge.get(isPet() ? '/ask/meta?assistant=pet' : '/ask/meta', 10000);
    if (!j || j.ok !== true) {
      ST.offline = true;
      ST.meta = null;
      ST.offlineNote = (j && j.note) || '';
      setStatus('bad', j && j.offline ? '本地服务未连接' : (isPet() ? '小橙不可用' : '问答接口不可用'), (j && j.note) || '');
      if (ST.el.engine) ST.el.engine.className = 'ask-engine bad';
      renderList();
      return false;
    }
    ST.offline = false;
    ST.offlineNote = '';
    ST.meta = j;
    ST.engine = j.engine || {};
    ST.pet = isPet() ? (j.pet || ST.pet) : null;
    if (Array.isArray(j.scopes)) {
      ST.defs = j.scopes.map(function (s) {
        return { id: String(s.id), label: String(s.label || s.id), desc: String(s.desc || ''), network: s.network === true };
      });
      const known = new Set(ST.defs.map(s => s.id));
      if (ST.savedScopes !== null) ST.scopes = new Set(ST.savedScopes.filter(id => known.has(id)));
      else ST.scopes = new Set(ST.defs.map(s => s.id));
      /* 通用问答至少保留一个范围；小橙显式全关时保持空集 */
      if (!isPet() && !ST.scopes.size && ST.defs.length) ST.scopes = new Set(ST.defs.map(s => s.id));
    }
    applyChrome();
    const ready = ST.engine && ST.engine.ready;
    setStatus(ready ? 'on' : 'bad', ready ? '本机 AI' : 'AI 引擎未就绪',
      (j.privacy && j.privacy.note) || '');
    renderAll();
    if (isPet()) {
      /* 语音通道就绪态（key/开关/时长上限）；失败不挡对话，只隐藏麦克风 */
      S.bridge.get('/pet/voice/status', 8000).then(function (v) {
        ST.voice = v && typeof v === 'object' && typeof v.enabled === 'boolean' ? v : null;
        if (ST.voice && ST.voice.maxSecs) Voice.maxMs = Math.min(60000, Number(ST.voice.maxSecs) * 1000);
        applyVoiceUi();
      }).catch(function () { ST.voice = null; applyVoiceUi(); });
    }
    return true;
  }
  function push(m) { ST.messages.push(m); store(); }
  function historyForApi() {
    return ST.messages.slice(0, -1)
      .filter(m => !m.error && (m.role === 'user' || m.role === 'assistant'))
      .slice(-12)
      .map(function (m) {
        const names = (Array.isArray(m.attachments) ? m.attachments : []).map(function (a) { return a.name; }).filter(Boolean);
        const suffix = names.length ? '（附件：' + names.join('、') + '）' : '';
        return { role: m.role, text: (String(m.text || '') + suffix).slice(0, 2000) };
      });
  }
  /* 流式问答通道：POST + ReadableStream 读 SSE（EventSource 不能 POST，也带不了 X-Open-Workbench 头）。
   * 帧格式与桥一致：event: <kind>\ndata: <json>\n\n；': ping' 心跳行与未知字段忽略。
   * 桥没这条通道（老版本 404）时回 unsupported，由 send() 回落一次性 /ask/chat。 */
  async function postStream(path, body, onFrame) {
    const on = await S.bridge.ping();
    if (!on) return { ok: false, offline: true, note: '本地服务未连接' };
    const base = S.bridge.state().base;
    const ctl = window.AbortController ? new AbortController() : null;
    if (ctl) ST.liveCtl = ctl;
    let res;
    try {
      res = await fetch(base + path, {
        method: 'POST',
        signal: ctl ? ctl.signal : undefined,
        headers: { 'X-Open-Workbench': '1', 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify(body || {})
      });
    } catch (e) {
      const aborted = !!(e && e.name === 'AbortError');
      return { ok: false, aborted: aborted, offline: !aborted, note: aborted ? '已停止' : '本地桥不可达：' + ((e && e.message) || e) };
    }
    const ct = String((res.headers && res.headers.get('content-type')) || '');
    if (!res.ok || ct.indexOf('text/event-stream') < 0 || !res.body || !res.body.getReader) {
      let j = null;
      try { j = await res.json(); } catch (e) { j = null; }
      return { ok: false, unsupported: true, note: (j && j.note) || ('HTTP ' + res.status) };
    }
    const reader = res.body.getReader();
    const dec = window.TextDecoder ? new TextDecoder('utf-8') : null;
    let buf = '';
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buf += dec ? dec.decode(chunk.value, { stream: true }) : String(chunk.value);
        let sep;
        while ((sep = buf.indexOf('\n\n')) >= 0) {
          const raw = buf.slice(0, sep);
          buf = buf.slice(sep + 2);
          let kind = 'message', data = '';
          for (const line of raw.split('\n')) {
            if (line.indexOf('event:') === 0) kind = line.slice(6).trim();
            else if (line.indexOf('data:') === 0) data += line.slice(5).replace(/^ /, '');
          }
          if (!data) continue;
          let obj = null;
          try { obj = JSON.parse(data); } catch (e) { continue; /* 半截帧不该出现，出现即跳过 */ }
          onFrame(kind, obj);
        }
        if (buf.length > 4 * 1024 * 1024) buf = ''; /* 异常长帧不无限堆积 */
      }
    } catch (e) {
      const aborted = !!(e && e.name === 'AbortError');
      return { ok: false, aborted: aborted, note: aborted ? '已停止' : '流式连接中断：' + ((e && e.message) || e) };
    } finally {
      if (ST.liveCtl === ctl) ST.liveCtl = null;
    }
    return { ok: true };
  }
  function onFrame(kind, d, m) {
    if (!m || !m.streaming || !d) return;
    if (kind === 'stage') upsertStage(m, d);
    else if (kind === 'citations') {
      if (Array.isArray(d.citations)) m.citations = d.citations;
      if (Array.isArray(d.scopeStats)) m.scopeStats = d.scopeStats;
    } else if (kind === 'type') {
      m.type = d.badge || null;
      m.typeCapped = !!d.capped;
    } else if (kind === 'context') {
      m.ctx = d;
    } else if (kind === 'engine') {
      if (d.kind === 'init') {
        upsertStage(m, {
          stage: 'engine', state: 'run',
          detail: 'QoderCLI' + (d.version ? ' ' + d.version : '') + (d.model ? ' · ' + d.model : '') + ' · 会话就绪'
        });
      }
    } else if (kind === 'thinking') {
      m.thinking += String(d.text || '');
    } else if (kind === 'tool') {
      m.tools = (m.tools || []).concat([{ name: d.name, input: d.input }]);
      upsertStage(m, { stage: 'tool', state: 'done', detail: String(d.name || '') });
    } else if (kind === 'text') {
      m.text += String(d.text || '');
    } else if (kind === 'done') {
      finalizeLive(m, d);
      return;
    } else if (kind === 'error') {
      failLive(m, '问答失败：' + (d.note || '未知错误'));
      return;
    } else {
      return;
    }
    liveDirty();
  }
  /* 收口：done 帧带的是与 /ask/chat 同形的完整对象，直接覆盖活体消息的展示字段 */
  function finalizeLive(m, d) {
    if (!m || m.error) return; /* 已被用户停掉的这一轮，迟到的响应不再复活它 */
    m.streaming = false;
    m.text = String((d && d.answer) || m.text || '');
    if (Array.isArray(d && d.citations)) m.citations = d.citations;
    if (Array.isArray(d && d.scopeStats)) m.scopeStats = d.scopeStats;
    if (d && d.type !== undefined) m.type = d.type || null;
    m.typeCapped = !!(d && d.typeCapped);
    m.fallback = !!(d && d.fallback);
    m.retrievalMs = (d && d.retrievalMs) || 0;
    m.aiMs = (d && d.aiMs) || 0;
    m.totalMs = (d && d.ms) || (Date.now() - (m.t0 || Date.now()));
    m.thinkingChars = (d && d.thinkingChars) || String(m.thinking || '').length;
    m.aiNote = (d && d.aiNote) || '';
    m.thinkOpen = false; /* 收口后思考默认收起，正文优先；可随时点开回看 */
    stopLiveTick();
    ST.liveMi = -1;
    setSending(false);
    store();
  }
  function failLive(m, note) {
    if (!m) return;
    m.streaming = false;
    m.error = true;
    m.text = note || '问答失败';
    if (m.q) { m.retry = m.q; m.retryAtts = m.stagedAtts || []; }
    stopLiveTick();
    ST.liveMi = -1;
    setSending(false);
  }
  /* 停止：中断 fetch（桥收到 close 会 abort 并杀掉 QoderCLI 子进程），已到手的正文保留 */
  function cancelLive() {
    const m = liveMsg();
    stopLiveTick();
    if (ST.liveCtl) { try { ST.liveCtl.abort(); } catch (e) { /* 已结束 */ } ST.liveCtl = null; }
    ST.liveMi = -1;
    if (!m) { setSending(false); return; }
    m.streaming = false;
    m.thinkOpen = false;
    if (m.text) {
      m.aiNote = '已停止：正文可能不完整';
      m.totalMs = Date.now() - (m.t0 || Date.now());
      store();
    } else {
      m.error = true;
      m.aborted = true;
      m.text = '已停止（本轮回答未生成）';
      if (m.q) { m.retry = m.q; m.retryAtts = m.stagedAtts || []; }
    }
    setSending(false);
  }
  async function send(text, retryAtts, opts) {
    const typed = String(text == null ? (ST.el.input ? ST.el.input.value : '') : text).trim();
    if (ST.sending) return;
    if (ST.atts.some(function (a) { return a.status === 'uploading'; })) { flashNote('附件上传中，请稍候再发送'); return; }
    if (ST.atts.some(function (a) { return a.status === 'error'; })) { flashNote('有附件上传失败，请重试或移除后再发送'); return; }
    const retry = (Array.isArray(retryAtts) ? retryAtts : []).filter(function (a) { return a && a.id; });
    const staged = retry.length ? retry : ST.atts.filter(function (a) { return a.status === 'ready' && a.id; }).map(attMeta);
    const q = typed || (staged.length ? '请解读我上传的附件。' : '');
    if (!q) return;
    if (!isPet() && !ST.scopes.size) { flashNote('至少选择一个检索范围'); return; }
    if (ST.offline) {
      const ok = await connect();
      if (!ok) return;
    }
    stopSpeak(); /* 新一轮对话打断上一条朗读 */
    if (ST.el.input) ST.el.input.value = '';
    if (ST.el.input) ST.el.input.style.height = '';
    push({ role: 'user', text: q, attachments: staged });
    if (!retry.length) clearAtts();
    /* history 必须在压入活体消息之前取：historyForApi() 去掉的正是「当前这条问题」 */
    const scopes = ST.defs.filter(s => ST.scopes.has(s.id)).map(s => s.id);
    const body = { q: q, scopes: scopes, history: historyForApi() };
    if (isPet()) body.assistant = 'pet';
    if (!isPet() && !ST.smartRoute) body.route = false; /* 关智能路由：各范围均摊取条；判型徽章与侧重仍给 */
    if (staged.length) body.attachments = staged.map(function (a) { return { id: a.id }; });
    const live = {
      role: 'assistant', streaming: true, text: '', thinking: '', tools: [], rail: [],
      citations: [], scopeStats: [], ctx: null, type: null,
      t0: Date.now(), thinkOpen: true, ctxOpen: false, q: q, stagedAtts: staged
    };
    ST.messages.push(live);
    ST.liveMi = ST.messages.length - 1;
    setSending(true);
    startLiveTick();
    const res = await postStream('/ask/stream', body, function (kind, d) { onFrame(kind, d, live); });
    if (live.streaming && res && res.unsupported) {
      /* 桥没有流式通道：回落一次性 /ask/chat，过程轨只留一行说明 */
      upsertStage(live, { stage: 'engine', state: 'run', label: '本机引擎生成', detail: '当前桥不支持流式，改整轮返回' });
      renderLive();
      let r = null;
      try { r = await S.bridge.post('/ask/chat', body, 185000); } catch (e) { r = { ok: false, note: String((e && e.message) || e) }; }
      if (!r || r.ok !== true) {
        if (r && r.offline) { ST.offline = true; setStatus('bad', '本地服务未连接'); }
        failLive(live, (r && r.offline) ? '本地服务未运行，无法检索与归纳。' : '问答失败：' + ((r && r.note) || '未知错误'));
      } else {
        finalizeLive(live, r);
      }
    } else if (live.streaming) {
      /* 流断在半路（桥重启 / 网络 / 用户停止）：已到手的正文留着，标成未完成 */
      if (res && res.offline) { ST.offline = true; setStatus('bad', '本地服务未连接'); }
      if (!(res && res.aborted)) failLive(live, (res && res.note) || '流式连接中断，请重试');
      else cancelLive();
    }
    stopLiveTick();
    ST.liveMi = -1;
    /* 语音闭环：这轮回答来自语音提问时，朗读（可关）与连续对话（可开） */
    if (opts && opts.voice && isPet()) {
      const m = ST.messages[ST.messages.length - 1];
      if (m && !m.error && !m.fallback && m.text) {
        if (voiceTtsOn()) speak(m.text);
        else if (voiceContOn() && voiceReady()) {
          setTimeout(function () { if (!ST.sending && !Voice.on) recStart(); }, 600);
        }
      }
    }
  }
  function flashNote(text) {
    const n = ST.el.note;
    if (!n) return;
    n.hidden = false;
    n.className = 'ask-note warn';
    n.textContent = text;
    clearTimeout(ST.noteTm);
    ST.noteTm = setTimeout(renderNote, 2600);
  }
  function newChat() {
    cancelLive();
    recStop(false);
    stopSpeak();
    ST.messages = [];
    ST.openCites.clear();
    clearAtts();
    try { sessionStorage.removeItem(storeKey()); } catch (e) { /* 忽略 */ }
    ST.savedScopes = null;
    renderList();
    if (ST.el.input) ST.el.input.focus();
  }
  function toggleScope(id) {
    if (ST.scopes.has(id)) {
      if (!isPet() && ST.scopes.size <= 1) { flashNote('至少保留一个检索范围'); return; }
      ST.scopes.delete(id);
    } else {
      ST.scopes.add(id);
    }
    ST.savedScopes = Array.from(ST.scopes);
    store();
    renderScopes(); renderNote(); renderFoot();
  }

  /* ---------------- 语音（仅 pet · 录音/识别/朗读） ---------------- */
  const VOICE_TTS_KEY = 'sa.pet.voice.tts';
  const VOICE_CONT_KEY = 'sa.pet.voice.cont';
  const Voice = {
    supported: !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia),
    busy: false, on: false, stream: null, ctx: null, src: null, node: null,
    chunks: [], count: 0, started: 0, timer: 0, lvT: 0, maxMs: 30000
  };
  let workletUrl = '';
  /* 录音 worklet：把输入帧原样转发主线程（slice 拷贝，避免内部池复用） */
  const WORKLET_SRC = 'class R extends AudioWorkletProcessor{process(i){var c=i[0]&&i[0][0];if(c)this.port.postMessage(c.slice(0));return true}}registerProcessor("sa-rec",R);';

  function voiceReady() {
    return !!(isPet() && ST.voice && ST.voice.enabled && ST.voice.keyReady && Voice.supported && !ST.offline);
  }
  function prefOf(key, dft) {
    try { const v = localStorage.getItem(key); return v === '1' ? true : v === '0' ? false : dft; } catch (e) { return dft; }
  }
  function setPref(key, v) { try { localStorage.setItem(key, v ? '1' : '0'); } catch (e) { /* 忽略 */ } }
  function voiceTtsOn() { return prefOf(VOICE_TTS_KEY, ST.voice ? ST.voice.autoTts !== false : true); }
  function voiceContOn() { return prefOf(VOICE_CONT_KEY, false); }
  function setAvatar(state) {
    try { if (window.SA.petAvatar && window.SA.petAvatar.setState) window.SA.petAvatar.setState(state); } catch (e) { /* 未挂 3D 形象 */ }
  }
  function driveAvatar(v) {
    try { if (window.SA.petAvatar && window.SA.petAvatar.driveLevel) window.SA.petAvatar.driveLevel(v); } catch (e) { /* 未挂 3D 形象 */ }
  }
  function recBar(show, text) {
    const r = ST.el.rec;
    if (!r) return;
    r.hidden = !show;
    if (show && text) {
      const t = r.querySelector('[data-el="recTxt"]');
      if (t) t.textContent = text;
    }
  }
  function applyVoiceUi() {
    const on = voiceReady();
    if (ST.el.mic) {
      ST.el.mic.hidden = !on;
      ST.el.mic.title = on
        ? '语音输入（最长 ' + Math.round(ST.voice.maxSecs || 30) + ' 秒）· 识别经百炼（出本机），回答生成仍只在本机'
        : '语音输入不可用';
    }
    if (ST.el.vt) { ST.el.vt.hidden = !on; ST.el.vt.classList.toggle('on', voiceTtsOn()); }
    if (ST.el.vc) { ST.el.vc.hidden = !on; ST.el.vc.classList.toggle('on', voiceContOn()); }
    renderFoot();
  }
  function recUiTick() {
    if (!Voice.on) return;
    const secs = Math.floor((Date.now() - Voice.started) / 1000);
    recBar(true, '录音中 ' + secs + 's / ' + Math.round(Voice.maxMs / 1000) + 's · 说完点麦克风结束');
    if (Date.now() - Voice.started >= Voice.maxMs) recStop(true);
  }
  async function recStart() {
    if (!voiceReady()) return;
    if (Voice.on) { recStop(true); return; }
    if (Voice.busy || ST.sending) return;
    Voice.busy = true;
    let stream = null, ctx = null;
    try {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
        });
      } catch (e) { flashNote('麦克风不可用：请在浏览器允许麦克风权限'); return; }
      try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { flashNote('音频上下文不可用'); return; }
      if (ctx.state === 'suspended') { try { await ctx.resume(); } catch (e) { /* 手势内一般已恢复 */ } }
      const src = ctx.createMediaStreamSource(stream);
      let node = null;
      try {
        if (!workletUrl) workletUrl = URL.createObjectURL(new Blob([WORKLET_SRC], { type: 'application/javascript' }));
        await ctx.audioWorklet.addModule(workletUrl);
        node = new AudioWorkletNode(ctx, 'sa-rec', { numberOfOutputs: 0 });
        node.port.onmessage = function (e) { recChunk(e.data); };
      } catch (e) {
        node = ctx.createScriptProcessor(4096, 1, 1);
        node.onaudioprocess = function (ev) { recChunk(ev.inputBuffer.getChannelData(0).slice(0)); };
      }
      Voice.stream = stream; Voice.ctx = ctx; Voice.src = src; Voice.node = node;
      Voice.chunks = []; Voice.count = 0;
      src.connect(node);
      if (node.numberOfOutputs > 0) node.connect(ctx.destination); /* ScriptProcessor 需挂目的端才运转 */
      Voice.on = true; Voice.started = Date.now();
      if (ST.el.mic) ST.el.mic.classList.add('rec');
      recBar(true, '录音中 0s / ' + Math.round(Voice.maxMs / 1000) + 's · 说完点麦克风结束');
      setAvatar('listening');
      driveAvatar(0);
      Voice.timer = setInterval(recUiTick, 250);
    } finally {
      /* 失败时回收已打开的资源 */
      if (!Voice.on) {
        try { if (stream) stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { /* 忽略 */ }
        try { if (ctx) ctx.close(); } catch (e) { /* 忽略 */ }
        Voice.stream = Voice.ctx = Voice.src = Voice.node = null;
      }
      Voice.busy = false;
    }
  }
  function recChunk(f32) {
    if (!Voice.on || !f32 || !f32.length) return;
    Voice.chunks.push(f32);
    Voice.count += f32.length;
    const now = Date.now();
    if (now - Voice.lvT > 120) {
      Voice.lvT = now;
      let s = 0; for (let i = 0; i < f32.length; i++) s += f32[i] * f32[i];
      const lv = Math.min(1, Math.sqrt(s / f32.length) * 5);
      driveAvatar(lv * 0.6);
      if (ST.el.mic) ST.el.mic.style.setProperty('--lv', String(lv));
    }
  }
  function recStop(process) {
    if (!Voice.on) return;
    Voice.on = false;
    clearInterval(Voice.timer);
    if (ST.el.mic) { ST.el.mic.classList.remove('rec'); ST.el.mic.style.removeProperty('--lv'); }
    recBar(false, '');
    setAvatar('idle');
    const stream = Voice.stream, ctx = Voice.ctx, node = Voice.node, src = Voice.src;
    Voice.stream = Voice.ctx = Voice.src = Voice.node = null;
    try { if (node) node.disconnect(); if (src) src.disconnect(); } catch (e) { /* 忽略 */ }
    try { if (stream) stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { /* 忽略 */ }
    const chunks = Voice.chunks, count = Voice.count, rate = ctx ? ctx.sampleRate : 48000;
    Voice.chunks = []; Voice.count = 0;
    const done = function () { try { if (ctx) ctx.close(); } catch (e) { /* 忽略 */ } };
    if (!process) { driveAvatar(0); done(); return; }
    if (!chunks.length || count < rate * 0.6) { done(); flashNote('录音太短，没听清'); return; }
    const raw = new Float32Array(count);
    let off = 0;
    for (const c of chunks) { raw.set(c, off); off += c.length; }
    const pcm = rate === 16000 ? raw : resample16k(raw, rate);
    const wav = encodeWav16(pcm);
    done();
    if (!wav || wav.byteLength < 800) { flashNote('录音异常，请重试'); return; }
    if (wav.byteLength > 4 * 1024 * 1024) { flashNote('录音超过 4MB 上限'); return; }
    setAvatar('thinking');
    recBar(true, '识别中…');
    const base = S.bridge.state().base;
    fetch(base + '/pet/voice/asr?format=wav', {
      method: 'POST',
      headers: { 'X-Open-Workbench': '1', 'Content-Type': 'audio/wav' },
      body: wav
    }).then(function (r) { return r.json().catch(function () { return { ok: false, note: 'HTTP ' + r.status }; }); })
      .then(function (j) {
        recBar(false, '');
        if (!j || j.ok !== true || !j.text) {
          setAvatar('idle');
          flashNote('语音识别失败：' + ((j && j.note) || '未知错误'));
          return;
        }
        send(j.text, null, { voice: true });
      })
      .catch(function (e) {
        recBar(false, '');
        setAvatar('idle');
        flashNote('语音识别失败：' + String((e && e.message) || e));
      });
  }
  function resample16k(f32, rate) {
    const ratio = rate / 16000;
    const n = Math.max(1, Math.floor(f32.length / ratio));
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const pos = i * ratio;
      const i0 = Math.floor(pos), i1 = Math.min(i0 + 1, f32.length - 1), k = pos - i0;
      out[i] = f32[i0] * (1 - k) + f32[i1] * k;
    }
    return out;
  }
  function encodeWav16(pcm) {
    const n = pcm.length;
    const buf = new ArrayBuffer(44 + n * 2);
    const dv = new DataView(buf);
    const ws = function (o, s) { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
    ws(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); ws(8, 'WAVE');
    ws(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, 16000, true); dv.setUint32(28, 32000, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
    ws(36, 'data'); dv.setUint32(40, n * 2, true);
    let o = 44;
    for (let i = 0; i < n; i++, o += 2) {
      const v = Math.max(-1, Math.min(1, pcm[i]));
      dv.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true);
    }
    return buf;
  }
  function stopSpeak() {
    if (ST.spkRaf) { cancelAnimationFrame(ST.spkRaf); ST.spkRaf = 0; }
    if (ST.audio) { try { ST.audio.pause(); } catch (e) { /* 忽略 */ } ST.audio = null; }
    if (ST.audioUrl) { try { URL.revokeObjectURL(ST.audioUrl); } catch (e) { /* 忽略 */ } ST.audioUrl = ''; }
    ST.spkAn = null;
    driveAvatar(0);
  }
  function speak(text) {
    const t = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 600);
    if (!t || !voiceReady()) return Promise.resolve(false);
    stopSpeak();
    return S.bridge.post('/pet/voice/tts', { text: t }, 45000).then(function (r) {
      if (!r || r.ok !== true || !r.audio) return false;
      let u8;
      try {
        const bin = atob(r.audio);
        u8 = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      } catch (e) { return false; }
      const url = URL.createObjectURL(new Blob([u8], { type: 'audio/wav' }));
      const au = new Audio(url);
      ST.audio = au; ST.audioUrl = url;
      return new Promise(function (resolve) {
        let settled = false;
        const finish = function (ok) {
          if (settled) return;
          settled = true;
          stopSpeak();
          setAvatar('idle');
          resolve(ok);
          /* 连续对话：朗读结束自动继续收音 */
          if (ok && voiceContOn() && voiceReady()) {
            setTimeout(function () { if (!ST.sending && !Voice.on) recStart(); }, 400);
          }
        };
        au.onended = function () { finish(true); };
        au.onerror = function () { finish(false); };
        try {
          const AC = window.AudioContext || window.webkitAudioContext;
          if (AC) {
            if (!ST.spkCtx) ST.spkCtx = new AC();
            if (ST.spkCtx.state === 'suspended') ST.spkCtx.resume().catch(function () { /* 忽略 */ });
            const an = ST.spkCtx.createAnalyser();
            an.fftSize = 512;
            const msrc = ST.spkCtx.createMediaElementSource(au);
            msrc.connect(an); an.connect(ST.spkCtx.destination);
            ST.spkAn = an;
          }
        } catch (e) { ST.spkAn = null; /* 分析失败不影响播放 */ }
        setAvatar('speaking');
        const buf = new Float32Array(ST.spkAn ? ST.spkAn.fftSize : 512);
        const tick = function () {
          if (!ST.audio || !ST.spkAn) return;
          ST.spkRaf = requestAnimationFrame(tick);
          try {
            ST.spkAn.getFloatTimeDomainData(buf);
            let s = 0; for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
            driveAvatar(Math.min(1, Math.sqrt(s / buf.length) * 6));
          } catch (e) { /* 忽略 */ }
        };
        au.play().then(tick).catch(function () { finish(false); });
      });
    }).catch(function () { setAvatar('idle'); return false; });
  }

  /* ---------------- 外壳 ---------------- */
  function shellHtml() {
    return '<div class="ask-shell' + (isPet() ? ' pet-mode' : '') + '" data-profile="' + ST.profile + '">'
      + '<div class="ask-head"><div class="ask-title"><b data-el="title">' + S.esc(isPet() ? petName() : '工作台问答') + '</b>'
      + '<span class="ask-pet" data-el="badge"' + (isPet() ? '' : ' hidden') + '>个人助手</span>'
      + '<span class="ask-engine">检测中…</span></div>'
      + '<div class="ask-acts">'
      + '<button type="button" class="ask-ib" data-act="new">新对话</button>'
      + '<a class="ask-ib" data-el="settings" href="' + S.esc(S.safeUrl('pet.html')) + '"' + (isPet() ? '' : ' hidden') + '>小橙设置</a>'
      + '<button type="button" class="ask-ib" data-act="expand">全页</button>'
      + '<button type="button" class="ask-ib" data-act="close" aria-label="关闭问答">×</button>'
      + '</div></div>'
      + '<div class="ask-scopes" data-el="scopes"></div>'
      + '<div class="ask-note" data-el="note" hidden></div>'
      + '<div class="ask-list" data-el="list" role="log" aria-live="polite"></div>'
      + '<div class="ask-composer"><div class="ask-atts" data-el="atts" hidden></div>'
      + '<div class="ask-rec" data-el="rec" hidden><span class="rd"></span>'
      + '<span data-el="recTxt"></span>'
      + '<button type="button" class="ask-ib" data-act="rec-cancel">取消</button></div>'
      + '<div class="ask-inwrap">'
      + '<button type="button" class="ask-file" data-act="attach" aria-label="上传文件或图片" title="上传文件或图片（也可拖拽、粘贴截图）">'
      + '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg></button>'
      + '<textarea class="ask-in" data-el="input" rows="1" placeholder="' + S.esc(isPet() ? '问' + petName() + '任何事，或让我记一条笔记…' : '问工作台里的任何事，或上传文件 / 图片…') + '" aria-label="问题"></textarea>'
      + '<button type="button" class="ask-mic" data-act="mic" hidden aria-label="语音输入">'
      + '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M5 10v1a7 7 0 0 0 14 0v-1"/><path d="M12 18v4"/></svg></button>'
      + '<button type="button" class="ask-send" data-act="send">发送</button>'
      + '</div><input type="file" data-el="file" aria-label="选择要上传的文件" multiple hidden accept=".png,.jpg,.jpeg,.webp,.gif,.bmp,.pdf,.txt,.md,.markdown,.csv,.tsv,.json,.log,.xml,.yaml,.yml,.doc,.docx,.xls,.xlsx,.ppt,.pptx">'
      + '<div class="ask-foot"><span class="grow" data-el="hint"></span>'
      + '<button type="button" class="ask-vtog" data-act="vt" hidden title="自动朗读回答（TTS 经百炼，出本机）">朗读</button>'
      + '<button type="button" class="ask-vcog" data-act="vc" hidden title="连续对话：回答播完后自动继续收音">连续</button>'
      + '<span><kbd>Enter</kbd> 发送 · <kbd>Shift</kbd>+<kbd>Enter</kbd> 换行</span></div></div>'
      + '</div>';
  }
  function closeFloat() {
    if (ST.mode !== 'float' || !ST.float) return;
    cancelLive();
    recStop(false);
    stopSpeak();
    if (ST.outside) document.removeEventListener('pointerdown', ST.outside, true);
    if (ST.esc) document.removeEventListener('keydown', ST.esc);
    ST.outside = null; ST.esc = null;
    ST.float.remove();
    ST.float = null; ST.host = null; ST.shell = null; ST.el = {};
  }
  function normalizeProfile(opts) {
    return opts && opts.profile === 'pet' ? 'pet' : 'generic';
  }
  /* 切换 profile 时清空该运行时的消息/范围/引擎状态；持久层按 profile 分开存 */
  function resetProfile(profile) {
    if (ST.profile === profile) return;
    cancelLive();
    recStop(false);
    stopSpeak();
    ST.voice = null;
    ST.profile = profile;
    ST.messages = [];
    ST.openCites.clear();
    clearAtts();
    ST.atts = [];
    ST.sending = false;
    ST.meta = null; ST.pet = null; ST.engine = null;
    ST.offline = false; ST.offlineNote = '';
    ST.loaded = false; ST.savedScopes = null;
    ST.defs = profile === 'pet' ? [] : DEFAULT_SCOPES.slice();
    ST.scopes = profile === 'pet' ? new Set() : new Set(DEFAULT_SCOPES.map(s => s.id));
  }
  function open(opts) {
    const profile = normalizeProfile(opts);
    if (document.body.dataset.page === 'ask') {
      if (profile !== ST.profile) {
        location.href = S.safeUrl(profile === 'pet' ? 'ask.html?assistant=pet' : 'ask.html');
        return;
      }
      if (ST.el.input) ST.el.input.focus();
      return;
    }
    if (ST.float) {
      if (ST.profile === profile) { closeFloat(); return; }
      mount(ST.float, { mode: 'float', profile: profile });
      if (ST.el.input) ST.el.input.focus();
      return;
    }
    const el = document.createElement('div');
    el.className = 'ask-float';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', profile === 'pet' ? petName() + ' · 个人助手' : '工作台问答');
    document.body.appendChild(el);
    ST.float = el;
    mount(el, { mode: 'float', profile: profile });
    if (ST.el.input) ST.el.input.focus();
  }
  function mount(host, opts) {
    if (!host) return null;
    resetProfile(normalizeProfile(opts));
    loadRoute(); /* 智能路由开关（localStorage，跨会话） */
    if (ST.host && ST.host !== host) ST.host.innerHTML = '';
    ST.host = host;
    ST.mode = (opts && opts.mode) || 'page';
    if (ST.outside) { document.removeEventListener('pointerdown', ST.outside, true); ST.outside = null; }
    if (ST.esc) { document.removeEventListener('keydown', ST.esc); ST.esc = null; }
    host.innerHTML = shellHtml();
    ST.shell = host.querySelector('.ask-shell');
    ST.el = {
      title: host.querySelector('[data-el="title"]'),
      badge: host.querySelector('[data-el="badge"]'),
      settings: host.querySelector('[data-el="settings"]'),
      scopes: host.querySelector('[data-el="scopes"]'),
      note: host.querySelector('[data-el="note"]'),
      list: host.querySelector('[data-el="list"]'),
      input: host.querySelector('[data-el="input"]'),
      hint: host.querySelector('[data-el="hint"]'),
      send: host.querySelector('[data-act="send"]'),
      attach: host.querySelector('[data-act="attach"]'),
      file: host.querySelector('[data-el="file"]'),
      atts: host.querySelector('[data-el="atts"]'),
      mic: host.querySelector('[data-act="mic"]'),
      vt: host.querySelector('[data-act="vt"]'),
      vc: host.querySelector('[data-act="vc"]'),
      rec: host.querySelector('[data-el="rec"]'),
      engine: host.querySelector('.ask-engine')
    };
    if (ST.mode === 'page') {
      const exp = host.querySelector('[data-act="expand"]');
      const cls = host.querySelector('[data-act="close"]');
      if (exp) exp.hidden = true;
      if (cls) cls.hidden = true;
    }
    const nav = host.querySelector('.ask-acts');
    if (nav) nav.addEventListener('click', function (e) {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      if (b.dataset.act === 'new') newChat();
      else if (b.dataset.act === 'close') closeFloat();
      else if (b.dataset.act === 'expand') {
        location.href = S.safeUrl(isPet() ? 'ask.html?assistant=pet' : 'ask.html');
      }
    });
    const scopes = host.querySelector('[data-el="scopes"]');
    if (scopes) scopes.addEventListener('click', function (e) {
      const rc = e.target.closest('[data-route-chip]');
      if (rc) {
        ST.smartRoute = !ST.smartRoute;
        saveRoute();
        renderScopes();
        return;
      }
      const b = e.target.closest('[data-scope]');
      if (b) toggleScope(b.dataset.scope);
    });
    const list = host.querySelector('[data-el="list"]');
    if (list) list.addEventListener('click', function (e) {
      /* 过程轨折叠：思考过程 / 个人上下文。活体期间只重绘那条气泡，收口后走整表重绘 */
      const tog = e.target.closest('[data-think-tog],[data-ctx-tog]');
      if (tog) {
        const wrapEl = tog.closest('[data-mi]');
        const mi = wrapEl ? +wrapEl.dataset.mi : -1;
        const m = mi >= 0 ? ST.messages[mi] : null;
        if (m) {
          if (tog.hasAttribute('data-think-tog')) m.thinkOpen = m.thinkOpen === false;
          else m.ctxOpen = m.ctxOpen !== true;
          if (mi === ST.liveMi && m.streaming) renderLive(); else renderList();
        }
        return;
      }
      const toggle = e.target.closest('[data-cites-toggle]');
      if (toggle) {
        const mi = +toggle.dataset.citesToggle;
        if (ST.openCites.has(mi)) ST.openCites.delete(mi); else ST.openCites.add(mi);
        renderList();
        return;
      }
      const copyAll = e.target.closest('[data-copy-cites]');
      if (copyAll) {
        const m = ST.messages[+copyAll.dataset.copyCites];
        const cites = m && Array.isArray(m.citations) ? m.citations : [];
        copyText(cites.map(citeLine).join('\n\n')).then(function (ok) { flashBtn(copyAll, ok ? '已复制' : '复制失败'); });
        return;
      }
      const copyOne = e.target.closest('[data-copy-cite]');
      if (copyOne) {
        const bubble = copyOne.closest('.ask-bubble');
        const wrap = bubble && bubble.closest('[data-mi]');
        const m = wrap ? ST.messages[+wrap.dataset.mi] : null;
        const c = m && Array.isArray(m.citations)
          ? m.citations.filter(function (x) { return String(x.n) === String(copyOne.dataset.copyCite); })[0] : null;
        if (c) copyText(citeLine(c)).then(function (ok) { flashBtn(copyOne, ok ? '已复制' : '复制失败'); });
        return;
      }
      const cite = e.target.closest('[data-cite]');
      if (cite) {
        const bubble = cite.closest('.ask-bubble');
        const wrap = bubble && bubble.closest('[data-mi]');
        const mi = wrap ? +wrap.dataset.mi : -1;
        const m = mi >= 0 ? ST.messages[mi] : null;
        const n = Number(cite.dataset.cite);
        if (m && Array.isArray(m.citations)) {
          const pos = m.citations.map(function (c) { return Number(c.n); }).indexOf(n);
          if (pos >= CITE_VISIBLE && !ST.openCites.has(mi)) { ST.openCites.add(mi); renderList(); }
        }
        const card = ST.el.list.querySelector('[data-mi="' + mi + '"] [data-citecard="' + n + '"]')
          || ST.el.list.querySelector('[data-citecard="' + n + '"]');
        if (card) {
          card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          card.classList.add('flash');
          setTimeout(function () { card.classList.remove('flash'); }, 1600);
        }
        return;
      }
      const retry = e.target.closest('[data-retry]');
      if (retry) {
        const m = ST.messages[+retry.dataset.retry];
        if (m && m.retry) send(m.retry, m.retryAtts);
        return;
      }
      const dopen = e.target.closest('[data-draft-open]');
      if (dopen) {
        const mi = +dopen.dataset.draftOpen;
        const m = ST.messages[mi];
        if (m) { m.draftOpen = true; if (!m.draftTone) m.draftTone = '自动'; renderList(); focusDraftInput(mi); }
        return;
      }
      const dgo = e.target.closest('[data-draft-go]');
      if (dgo) { draftFor(+dgo.dataset.draftGo); return; }
      const dclose = e.target.closest('[data-draft-close]');
      if (dclose) {
        const m = ST.messages[+dclose.dataset.draftClose];
        if (m) { m.draftOpen = false; renderList(); }
        return;
      }
      const dcopy = e.target.closest('[data-copy-draft]');
      if (dcopy) {
        const m = ST.messages[+dcopy.dataset.copyDraft];
        if (m && m.draft && m.draft.ok) copyText(m.draft.text).then(function (ok) { flashBtn(dcopy, ok ? '已复制' : '复制失败'); });
        return;
      }
      const sug = e.target.closest('[data-sug]');
      if (sug) { send(sug.dataset.sug); return; }
      if (e.target.closest('[data-act="retry"]')) { connect(); }
    });
    /* 草稿表单值同步到消息对象（renderList 会整体重建 DOM，输入值需先落 ST） */
    if (list) {
      list.addEventListener('input', function (e) {
        const t = e.target.closest('[data-draft-target]');
        if (!t) return;
        const wrap = t.closest('[data-mi]');
        const m = wrap ? ST.messages[+wrap.dataset.mi] : null;
        if (m) m.draftTarget = String(t.value || '').slice(0, 80);
      });
      list.addEventListener('change', function (e) {
        const t = e.target.closest('[data-draft-tone]');
        if (!t) return;
        const wrap = t.closest('[data-mi]');
        const m = wrap ? ST.messages[+wrap.dataset.mi] : null;
        if (m && DRAFT_TONES.indexOf(t.value) >= 0) m.draftTone = t.value;
      });
      list.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
        const t = e.target.closest('[data-draft-target]');
        if (!t) return;
        e.preventDefault();
        const wrap = t.closest('[data-mi]');
        if (wrap) draftFor(+wrap.dataset.mi);
      });
    }

    /* 附件：按钮选择 / 拖拽 / 粘贴截图；上传即时进行，发送只带已就绪的 id */
    if (ST.el.attach && ST.el.file) {
      ST.el.attach.addEventListener('click', function () { ST.el.file.click(); });
      ST.el.file.addEventListener('change', function () {
        addFiles(ST.el.file.files);
        ST.el.file.value = '';
      });
    }
    if (ST.el.atts) {
      ST.el.atts.addEventListener('click', function (e) {
        const rm = e.target.closest('[data-att-remove]');
        if (rm) { removeAtt(rm.dataset.attRemove); return; }
        const rt = e.target.closest('[data-att-retry]');
        if (rt) {
          const a = ST.atts.filter(function (x) { return x.key === rt.dataset.attRetry; })[0];
          if (a && a.file) uploadOne(a);
          return;
        }
      });
    }
    const composer = host.querySelector('.ask-composer');
    if (composer) {
      let depth = 0;
      composer.addEventListener('dragenter', function (e) {
        if (!e.dataTransfer || Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') < 0) return;
        e.preventDefault(); depth += 1; composer.classList.add('drop');
      });
      composer.addEventListener('dragover', function (e) {
        if (!e.dataTransfer || Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') < 0) return;
        e.preventDefault();
      });
      composer.addEventListener('dragleave', function () {
        depth = Math.max(0, depth - 1);
        if (!depth) composer.classList.remove('drop');
      });
      composer.addEventListener('drop', function (e) {
        if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
        e.preventDefault();
        depth = 0; composer.classList.remove('drop');
        addFiles(e.dataTransfer.files);
      });
    }
    const input = host.querySelector('[data-el="input"]');
    if (input) {
      input.addEventListener('input', function () {
        input.style.height = 'auto';
        input.style.height = Math.min(input.scrollHeight, 132) + 'px';
      });
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
      });
      input.addEventListener('paste', function (e) {
        const files = e.clipboardData && e.clipboardData.files;
        if (files && files.length) { e.preventDefault(); addFiles(files); }
      });
    }
    host.querySelector('[data-act="send"]').addEventListener('click', function () {
      if (liveMsg()) { cancelLive(); return; } /* 生成中：发送键即停止键 */
      send();
    });
    const micBtn = host.querySelector('[data-act="mic"]');
    if (micBtn) micBtn.addEventListener('click', function () { if (Voice.on) recStop(true); else recStart(); });
    const vtBtn = host.querySelector('[data-act="vt"]');
    if (vtBtn) vtBtn.addEventListener('click', function () {
      setPref(VOICE_TTS_KEY, !voiceTtsOn());
      if (!voiceTtsOn()) stopSpeak();
      applyVoiceUi();
    });
    const vcBtn = host.querySelector('[data-act="vc"]');
    if (vcBtn) vcBtn.addEventListener('click', function () { setPref(VOICE_CONT_KEY, !voiceContOn()); applyVoiceUi(); });
    const rcBtn = host.querySelector('[data-act="rec-cancel"]');
    if (rcBtn) rcBtn.addEventListener('click', function () { recStop(false); });

    if (ST.mode === 'float') {
      ST.outside = function (e) {
        if (!ST.float || ST.float.contains(e.target) || (e.target.closest && e.target.closest('.pet'))) return;
        closeFloat();
      };
      ST.esc = function (e) {
        if (e.key !== 'Escape') return;
        if (Voice.on) { recStop(false); return; } /* 录音中先取消录音，再关浮层 */
        closeFloat();
      };
      document.addEventListener('pointerdown', ST.outside, true);
      document.addEventListener('keydown', ST.esc);
    }
    restore();
    applyChrome();
    renderAll();
    if (!ST.meta) connect();
    else {
      const ready = ST.engine && ST.engine.ready;
      setStatus(ST.offline ? 'bad' : (ready ? 'on' : 'bad'), ST.offline ? '本地服务未连接' : (ready ? '本机 AI' : 'AI 引擎未就绪'));
      renderAll();
    }
    return api;
  }

  const api = {
    open: open,
    close: closeFloat,
    mount: mount,
    isOpen: function () { return !!(ST.float || ST.host); },
    scopes: function () { return Array.from(ST.scopes); }
  };
  S.ask = api;
  window.SA.ask = api;
})();
