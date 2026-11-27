/* ============================================================
 * 小橙 · 个人助手设置页 pet.html
 * 分区：概览与设置 / 人设 / 技能 / 记忆 / 进化。
 * 数据：本地桥 /pet/*（人设、技能、分层记忆、每日复盘与提案）。
 * 红线：
 *   ① 人设、记忆、进化数据只存 OW_HOME/pet（0600）；页面只读写本机桥，不调云端；
 *   ② 回答与复盘只走本机 QoderCLI，页面不得提供云端降级入口；
 *   ③ 所有服务端文本先 esc 再拼 DOM；写动作只经 S.bridge 且带 X-Open-Workbench；
 *   ④ 人设/技能改动默认只生成待批提案，应用前必须用户确认，回滚快照由服务端保存。
 * ============================================================ */
(function () {
  'use strict';
  const S = window.SA, esc = S.esc;
  const root = document.getElementById('petRoot');
  if (!root) return;

  const TARGET_T = { identity: 'identity.md · 身份与边界', voice: 'voice.md · 语气与称呼', rules: 'rules.md · 红线' };
  const DOC_T = { identity: '身份与边界', voice: '语气与称呼', rules: '红线' };
  const KIND_T = { fact: '事实', preference: '偏好', decision: '决定', relationship: '关系', goal: '目标' };
  const KIND_IDS = ['fact', 'preference', 'decision', 'relationship', 'goal'];
  const SOURCE_T = { manual: '手动', evolve: '复盘', note: '手记', chat: '对话' };
  const JOURNAL_T = { evolve: '复盘', skip: '跳过', error: '失败' };
  const PROPOSAL_T = { pending: '待批', applied: '已应用', dismissed: '已忽略', reverted: '已回滚' };
  const MEM_LAYERS = [['long', '长期记忆'], ['short', '短期记忆'], ['daily', '当日记录'], ['journal', '复盘日志']];
  const MEM_FIELDS = [
    { k: 'dailyKeepDays', t: '当日记忆保留（天）', min: 1, max: 365, step: 1 },
    { k: 'shortKeepDays', t: '短期记忆保留（天）', min: 1, max: 365, step: 1 },
    { k: 'journalKeepDays', t: '复盘日志保留（天）', min: 7, max: 730, step: 1 },
    { k: 'dailyMax', t: '当日记忆上限（条）', min: 50, max: 20000, step: 10 },
    { k: 'shortMax', t: '短期记忆上限（条）', min: 10, max: 5000, step: 10 },
    { k: 'longMax', t: '长期记忆上限（条）', min: 20, max: 5000, step: 10 },
    { k: 'maxContextDaily', t: '注入当日记忆（条）', min: 0, max: 20, step: 1 },
    { k: 'maxContextShort', t: '注入短期记忆（条）', min: 0, max: 20, step: 1 },
    { k: 'maxContextLong', t: '注入长期记忆（条）', min: 0, max: 20, step: 1 },
    { k: 'maxChars', t: '记忆上下文上限（字）', min: 1000, max: 20000, step: 500 },
    { k: 'minConfidence', t: '长期记忆采纳阈值', min: 0, max: 1, step: 0.05 }
  ];

  const ST = {
    loaded: false, loading: null, offline: false, err: '', busy: '', msg: null,
    ov: null, cfg: null, skills: null, ev: null, tabs: null, voice: null,
    av: null, avSeq: 0,
    persona: { files: [], cur: 'identity', doc: null, loading: false, versions: [], showVers: false, draft: null, dirty: false, seq: 0 },
    mem: { loaded: false, loading: false, data: null, q: '', layer: 'long', edit: null, seq: 0 }
  };

  /* ---------------- 基础工具 ---------------- */
  function $(id) { return document.getElementById(id); }
  function v(id) { const e = $(id); return e ? String(e.value || '').trim() : ''; }
  function raw(id) { const e = $(id); return e ? String(e.value || '') : ''; }
  function checked(id) { const e = $(id); return !!(e && e.checked); }
  function num(id) { const e = $(id); if (!e || String(e.value).trim() === '') return null; const n = Number(e.value); return isFinite(n) ? n : NaN; }
  function clip(s, n) {
    const t = String(s == null ? '' : s);
    return t.length <= n ? t : t.slice(0, n) + '…';
  }
  function fmtTime(ts) {
    if (!ts) return '—';
    const d = new Date(ts);
    if (isNaN(d.getTime())) return '—';
    const p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function when(ts) {
    if (ts == null || ts === '') return '—';
    return typeof ts === 'number' ? S.relAgeMs(ts).text : S.relAge(ts).text;
  }
  function n(v2) { const x = Number(v2); return isFinite(x) ? x : 0; }
  function pct(v2) { return Math.round(Math.min(Math.max(n(v2), 0), 1) * 100) + '%'; }
  function parsePayload(v2) {
    try { return typeof v2 === 'string' ? JSON.parse(v2) : (v2 || null); } catch (e) { return null; }
  }
  function cfgOf() {
    if (ST.cfg) return ST.cfg;
    const ov = ST.ov || {};
    return {
      enabled: ov.enabled, name: ov.name, ownerName: ov.ownerName, address: ov.address,
      chatCapture: ov.chatCapture, evolve: ((ov.evolve || {}).cfg) || {},
      memory: (ov.memory && ov.memory.cfg) || {}, skills: {},
      voice: ov.voice || {}
    };
  }
  function skillName(id) {
    const b = ((ST.skills && ST.skills.builtin) || []).filter(function (x) { return x.id === id; })[0];
    return b ? b.name : id;
  }
  function statusTag(st) {
    if (st === 'applied') return '<span class="tag green">' + esc(PROPOSAL_T[st]) + '</span>';
    if (st === 'pending') return '<span class="tag amber">' + esc(PROPOSAL_T[st]) + '</span>';
    if (st === 'reverted') return '<span class="tag blue">' + esc(PROPOSAL_T[st]) + '</span>';
    return '<span class="tag tbd">' + esc(PROPOSAL_T[st] || st) + '</span>';
  }

  /* 消息条只更新现有 DOM，不整页重绘：保存失败时不丢用户刚填的表单内容 */
  function showMsg(kind, text) {
    ST.msg = { kind: kind, t: String(text == null ? '' : text) };
    const box = $('petMsg');
    if (!box) return;
    box.hidden = false;
    box.className = 'pet-msg' + (kind === 'bad' ? ' bad' : kind === 'info' ? ' info' : '');
    box.textContent = ST.msg.t;
  }
  function clearMsg() {
    ST.msg = null;
    const box = $('petMsg');
    if (box) { box.hidden = true; box.textContent = ''; }
  }
  function failMsg(j, fallback) {
    ST.busy = '';
    showMsg('bad', (j && j.note) || fallback || '操作失败');
  }
  function okMsg(text) { ST.busy = ''; showMsg('ok', text); }
  function busyMsg(text) { showMsg('info', text); }

  /* ---------------- 数据加载 ---------------- */
  function applyCore(r) {
    const ov = r[0] || {};
    if (!ov.ok) return false;
    ST.ov = ov;
    ST.offline = false;
    ST.err = '';
    if (Array.isArray(ov.persona)) ST.persona.files = ov.persona;
    if (r[1] && r[1].ok && r[1].cfg) ST.cfg = r[1].cfg;
    if (r[2] && r[2].ok) ST.skills = r[2];
    if (r[3] && r[3].ok) {
      ST.ev = r[3];
      if (!ST.ev.worker && ov.worker) ST.ev.worker = ov.worker;
    }
    if (r[4] && typeof r[4] === 'object' && typeof r[4].enabled === 'boolean') ST.voice = r[4];
    return true;
  }
  function pullCore() {
    return Promise.all([
      S.bridge.get('/pet/overview', 30000),
      S.bridge.get('/pet/config', 15000),
      S.bridge.get('/pet/skills', 30000),
      S.bridge.get('/pet/evolve', 15000),
      S.bridge.get('/pet/voice/status', 10000)
    ]).then(function (r) {
      applyCore(r);
      return r;
    });
  }
  function load(manual) {
    if (ST.loading) return ST.loading;
    if (manual) { ST.busy = 'reload'; busyMsg('刷新中…'); }
    render();
    ST.loading = pullCore().then(function (r) {
      const ov = (r && r[0]) || {};
      ST.loading = null;
      ST.busy = '';
      if (ov.ok) {
        ST.loaded = true;
        ST.offline = false;
        ST.err = '';
        if (manual) ST.msg = { kind: 'ok', t: '已刷新' };
      } else {
        ST.err = ov.note || '读取小橙数据失败';
        ST.offline = !!ov.offline;
        if (manual && ST.loaded) ST.msg = { kind: 'bad', t: ST.err };
      }
      render();
    }).catch(function (e) {
      ST.loading = null;
      ST.busy = '';
      ST.err = (e && e.message) || String(e);
      ST.offline = false;
      render();
    });
    return ST.loading;
  }
  /* 动作成功后的核心数据回读；保留当前消息条 */
  function refreshCore() {
    return pullCore().then(function () {
      if (ST.loaded) render();
    }).catch(function () { /* 保留上一次成功视图 */ });
  }

  /* ---------------- 渲染骨架 ---------------- */
  function render() {
    if (!ST.loaded) {
      root.innerHTML = (ST.err || ST.offline) ? offlineHtml() : '<div class="card pad">加载中…</div>';
      return;
    }
    const pending = (ST.ev && ST.ev.pending) ? ST.ev.pending.length : n((ST.ov && ST.ov.stats || {}).proposalsPending);
    root.innerHTML = heroHtml() + kpisHtml() + msgHtml()
      + '<div class="pt-root" id="petTabs">'
      + '<div class="ptabs">'
      + '<button type="button" class="tabbtn pt-tab" data-tab="home">概览与设置</button>'
      + '<button type="button" class="tabbtn pt-tab" data-tab="persona">人设</button>'
      + '<button type="button" class="tabbtn pt-tab" data-tab="skills">技能</button>'
      + '<button type="button" class="tabbtn pt-tab" data-tab="memory">记忆</button>'
      + '<button type="button" class="tabbtn pt-tab" data-tab="evolve">进化</button>'
      + '<span class="pt-sp"></span>'
      + '<button type="button" class="btn sm" data-a="reload">' + (ST.busy === 'reload' ? '刷新中…' : '刷新') + '</button>'
      + '</div>'
      + panel('home', homeHtml(), true)
      + panel('persona', personaHtml())
      + panel('skills', skillsHtml())
      + panel('memory', memoryHtml())
      + panel('evolve', evolveHtml())
      + '</div>';
    const hash = hashTab();
    ST.tabs = S.panelTabs('#petTabs', { persist: 'pet', initial: hash || 'home', onChange: onTab });
    if (hash && ST.tabs) ST.tabs.set(hash);
    if (ST.tabs && pending) ST.tabs.setCount('evolve', pending);
    scheduleTab(ST.tabs ? ST.tabs.active : 'home');
    scheduleAvatar();
  }
  function panel(id, html, active) {
    return '<div class="ppanel' + (active ? ' active' : '') + '" data-panel="' + id + '">' + html + '</div>';
  }
  function hashTab() {
    const h = String(location.hash || '').replace(/^#/, '');
    return ['home', 'persona', 'skills', 'memory', 'evolve'].indexOf(h) >= 0 ? h : '';
  }
  function onTab(id) {
    /* panelTabs 每次渲染都会触发 onChange；延迟到本次渲染结束后再按需拉取，避免嵌套重绘 */
    setTimeout(function () {
      if (id === 'persona' && !ST.persona.doc && !ST.persona.loading) loadDoc(ST.persona.cur);
      if (id === 'memory' && !ST.mem.loaded && !ST.mem.loading) loadMemory();
    }, 0);
  }
  function scheduleTab(id) { onTab(id); }

  function offlineHtml() {
    return '<div class="card pad" style="max-width:720px">'
      + '<h3 style="margin-bottom:8px">本地服务未运行</h3>'
      + '<p style="font-size:var(--fs-body);color:var(--ink-3);line-height:1.75">小橙的人设、技能、记忆与复盘都由本机桥（<span class="mono">127.0.0.1:8765–8769</span>）提供，数据只写 <span class="mono">~/.open-workbench/pet</span>。启动本地服务后再重试。</p>'
      + '<p class="pet-note" style="margin-top:8px">' + esc(ST.err || '本地服务不可达') + '</p>'
      + '<div class="pet-actions"><button class="btn primary" type="button" data-a="reload">重新检测</button>'
      + '<span class="pet-note">终端执行 <span class="mono">npm run bridge</span></span></div>'
      + '</div>';
  }

  const FACE = '<svg viewBox="0 0 120 130" aria-hidden="true">'
    + '<defs><linearGradient id="petHeroG" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffa45c"/><stop offset="1" stop-color="#ff6a00"/></linearGradient></defs>'
    + '<ellipse cx="60" cy="123" rx="28" ry="4.5" fill="rgba(0,0,0,.12)"/>'
    + '<path d="M60 22C88 22 104 46 104 76C104 102 86 118 60 118C34 118 16 102 16 76C16 46 32 22 60 22Z" fill="url(#petHeroG)"/>'
    + '<path d="M60 25Q58 15 63 9" fill="none" stroke="#15803d" stroke-width="3" stroke-linecap="round"/>'
    + '<path d="M63 10C70 2 80 4 82 8C76 14 68 14 63 10Z" fill="#22c55e"/>'
    + '<ellipse cx="60" cy="94" rx="27" ry="19" fill="#fff3ea" opacity=".85"/>'
    + '<ellipse cx="46" cy="64" rx="6" ry="8" fill="#0f172a"/><ellipse cx="74" cy="64" rx="6" ry="8" fill="#0f172a"/>'
    + '<circle cx="48" cy="61" r="2.2" fill="#fff"/><circle cx="76" cy="61" r="2.2" fill="#fff"/>'
    + '<ellipse cx="35" cy="77" rx="6" ry="4" fill="#ff8a5b" opacity=".55"/><ellipse cx="85" cy="77" rx="6" ry="4" fill="#ff8a5b" opacity=".55"/>'
    + '<path d="M54 77Q60 83 66 77" fill="none" stroke="#0f172a" stroke-width="3" stroke-linecap="round"/>'
    + '</svg>';

  function heroHtml() {
    const ov = ST.ov || {}, c = cfgOf(), eng = ov.engine || {};
    const st = ov.stats || {};
    const vs = ov.voice || {};
    return '<div class="pet-hero card">'
      + '<div class="pet-face" id="petFace">' + FACE + '<div class="pet-avstage" hidden></div></div>'
      + '<div class="pet-id">'
      + '<div class="pet-nm"><h3>' + esc(ov.name || c.name || '小橙') + '</h3>'
      + '<span class="tag ' + (ov.enabled === false ? 'amber' : 'green') + '">' + (ov.enabled === false ? '已停用' : '已启用') + '</span>'
      + '<span class="tag ' + (eng.ready ? 'green' : 'amber') + '">' + (eng.ready ? '本机引擎可用' : '本机引擎缺失') + '</span>'
      + (vs.enabled === false || !vs.keyReady
        ? '<span class="tag tbd">语音未就绪</span>'
        : '<span class="tag blue">语音就绪</span>')
      + '<span class="tag b">个人助手</span></div>'
      + '<div class="pet-greet">' + esc(ov.greeting || '') + (ov.ownerName ? ' · 服务 ' + esc(ov.ownerName) : '') + '</div>'
      + '<div class="pet-meta"><span>技能 <b>' + n((ov.skills || []).length) + '</b> 项</span>'
      + '<span>长期 <b>' + n(st.long) + '</b> / 短期 <b>' + n(st.short) + '</b></span>'
      + '<span>数据 <b class="mono">~/.open-workbench/pet</b></span></div>'
      + (eng.ready ? '' : '<div class="pet-note warn" style="margin-top:8px">未找到 QoderCLI：小橙可管理人设与记忆，但问答与复盘会直接报错，不回落云端。</div>')
      + '</div>'
      + '<div class="pet-hacts">'
      + '<button class="btn primary" type="button" data-a="openAsk">和小橙对话</button>'
      + '<a class="btn" href="' + esc(S.safeUrl('ask.html?assistant=pet')) + '">完整问答页</a>'
      + '</div></div>';
  }
  function kpisHtml() {
    const st = (ST.ov && ST.ov.stats) || {};
    const items = [
      ['今日记录', n(st.dailyToday), '对话摘要与手记'],
      ['短期记忆', n(st.short), '每日复盘提炼的主题句'],
      ['长期记忆', n(st.long), n(st.longPinned) ? '置顶 ' + n(st.longPinned) + ' 条' : '稳定事实 / 偏好 / 决定'],
      ['待批提案', n(st.proposalsPending), '人设与技能改动']
    ];
    return '<div class="pet-kpis">' + items.map(function (x) {
      return '<div class="pet-kpi"><div class="n">' + x[1] + '</div><div class="l">' + esc(x[0]) + '</div><div class="l" style="opacity:.75">' + esc(x[2]) + '</div></div>';
    }).join('') + '</div>';
  }
  function msgHtml() {
    const kind = ST.msg ? ST.msg.kind : '';
    return '<div id="petMsg" class="pet-msg' + (kind === 'bad' ? ' bad' : kind === 'info' ? ' info' : '') + '"' + (ST.msg ? '' : ' hidden') + '>'
      + esc(ST.msg ? ST.msg.t : '') + '</div>';
  }

  /* ---------------- 概览与设置 ---------------- */
  function homeHtml() {
    const c = cfgOf(), ov = ST.ov || {}, eng = ov.engine || {};
    const stg = (ov.memory && ov.memory.storage) || {};
    const ev = c.evolve || {};
    return '<section class="pet-sec">'
      + '<h4>基本设置</h4>'
      + '<p class="sub">这些信息会写进小橙的系统提示词；人设正文在「人设」页单独维护。</p>'
      + '<div class="pet-form">'
      + '<div class="row3">'
      + '<label class="fld"><span>小橙的名字</span><input id="petName" maxlength="20" value="' + esc(c.name || '小橙') + '"/></label>'
      + '<label class="fld"><span>主人姓名</span><input id="petOwnerName" maxlength="40" value="' + esc(c.ownerName || '') + '" placeholder="用在人设里：服务对象"/></label>'
      + '<label class="fld"><span>对话称呼</span><input id="petAddress" maxlength="20" value="' + esc(c.address || '') + '" placeholder="如：哲哥"/></label>'
      + '</div>'
      + '<div class="row2">'
      + '<label class="st-sw"><input id="petEnabled" type="checkbox"' + (c.enabled === false ? '' : ' checked') + '/>启用小橙助手</label>'
      + '<label class="st-sw"><input id="petCapture" type="checkbox"' + (c.chatCapture === false ? '' : ' checked') + '/>自动把对话摘要写入当日记忆</label>'
      + '</div>'
      + '<p class="pet-note">关闭「自动记录」后，只保留手动笔记与已有历史，不再新增对话记忆。</p>'
      + '<div class="pet-actions"><button class="btn primary" type="button" data-a="saveMain">保存基本设置</button>'
      + '<span class="pet-note">每日复盘时间与自动应用策略在「进化」页设置。</span></div>'
      + '</div></section>'
      + voiceHtml()
      + '<div class="pet-grid2">'
      + '<section class="pet-sec"><h4>本地引擎</h4>'
      + '<p class="sub">回答与复盘只走本机 QoderCLI（localOnly），不回落云端。</p>'
      + '<dl class="pet-kv"><dt>引擎</dt><dd>' + esc(eng.name || 'QoderCLI') + '</dd>'
      + '<dt>状态</dt><dd>' + (eng.ready ? '<span class="tag green">可用</span>' : '<span class="tag amber">未找到</span>') + '</dd>'
      + '<dt>降级</dt><dd>无 · 引擎缺失时直接报错</dd></dl>'
      + (eng.note ? '<p class="pet-note warn" style="margin-top:9px">' + esc(eng.note) + '</p>' : '')
      + '</section>'
      + '<section class="pet-sec"><h4>存储位置</h4>'
      + '<p class="sub">全部在本机 <span class="mono">OW_HOME/pet</span>，目录 0700 / 文件 0600，不进仓库。</p>'
      + '<dl class="pet-kv">'
      + '<dt>数据目录</dt><dd class="mono">' + esc(stg.dir || '~/.open-workbench/pet') + '</dd>'
      + '<dt>记忆库</dt><dd class="mono">' + esc(stg.db || '~/.open-workbench/pet/pet.db') + '</dd>'
      + '<dt>人设目录</dt><dd class="mono">' + esc(stg.persona || '~/.open-workbench/pet/persona') + '</dd>'
      + '<dt>版本目录</dt><dd class="mono">' + esc(stg.versions || '~/.open-workbench/pet/persona/versions') + '</dd>'
      + '</dl></section>'
      + '</div>'
      + '<section class="pet-sec"><h4>隔离与边界</h4>'
      + '<p class="sub">' + esc(ov.privacy || '人设、技能、记忆与进化日志只存本机；回答只走本机引擎。') + '</p>'
      + '<div class="pet-note">'
      + '<div>· 与「个人中心 → 人设与上下文」、Qoder 记忆完全独立，互不读取。</div>'
      + '<div>· 记忆素材只来自「与小橙的对话摘要」和你在本页写的笔记，不扫工作台快照。</div>'
      + '<div>· 每日复盘自动沉淀短期 / 长期记忆；人设与技能改动只生成提案，确认后生效并可回滚。</div>'
      + '<div>· 勾选「知识库检索」时，查询词会经已配置来源出本机；默认关闭。</div>'
      + '</div>'
      + '<p class="pet-note" style="margin-top:8px">复盘时间：<b>' + esc(ev.at || '22:30') + '</b> · 自动应用人设：<b>' + (ev.autoPersona === true ? '开' : '关') + '</b> · 自动应用技能：<b>' + (ev.autoSkills === true ? '开' : '关') + '</b></p>'
      + '</section>';
  }

  /* ---------------- 语音（百炼 ASR/TTS · 出本机项）与 3D 形象 ---------------- */
  function voiceHtml() {
    const v = ST.voice || (ST.ov && ST.ov.voice) || {};
    const c = cfgOf().voice || {};
    const ready = v.enabled === true && v.keyReady === true;
    return '<section class="pet-sec"><h4>语音交互（百炼 ASR / TTS）</h4>'
      + '<p class="sub">语音识别与朗读经百炼（出本机）；回答生成仍只走本机 QoderCLI。关闭后问答浮层隐藏麦克风，不再调用语音接口。</p>'
      + '<div class="pet-form">'
      + '<div class="row2">'
      + '<label class="st-sw"><input id="petVoiceOn" type="checkbox"' + (v.enabled === false ? '' : ' checked') + '/>启用语音输入与朗读</label>'
      + '<label class="st-sw"><input id="petVoiceTts" type="checkbox"' + (c.autoTts === false ? '' : ' checked') + '/>回答后自动朗读</label>'
      + '</div>'
      + '<div class="row3">'
      + '<label class="fld"><span>朗读音色（qwen3-tts 音色名）</span><input id="petVoiceName" maxlength="40" value="' + esc(c.ttsVoice || 'Cherry') + '" placeholder="Cherry"/></label>'
      + '<label class="fld"><span>识别模型</span><input value="' + esc(v.asrModel || 'qwen3-asr-flash') + '" disabled/></label>'
      + '<label class="fld"><span>合成模型</span><input value="' + esc(v.ttsModel || 'qwen3-tts-flash') + '" disabled/></label>'
      + '</div>'
      + '<div class="pet-actions">'
      + '<button class="btn primary" type="button" data-a="saveVoice">保存语音设置</button>'
      + '<button class="btn" type="button" data-a="voiceTest"' + (ready ? '' : ' disabled') + '>试听音色</button>'
      + '<span class="pet-note">最长录音 <b>' + n(v.maxSecs || 30) + '</b> 秒 · '
      + (v.keyReady ? '<b class="good">百炼 key 就绪</b>' : '未找到百炼 API key（credctl 或百炼登录后可用）') + '</span>'
      + '</div>'
      + (v.envOff ? '<p class="pet-note warn" style="margin-top:8px">环境变量 <span class="mono">OW_PET_VOICE=off</span>：语音通道整体关停，优先级高于上面的开关。</p>' : '')
      + '<p class="pet-note" style="margin-top:8px">' + esc(v.privacy || '语音识别与朗读经百炼（出本机）；回答生成仍只在本机 QoderCLI。') + '</p>'
      + '</div></section>';
  }
  function saveVoice() {
    const name = v('petVoiceName');
    if (name && !/^[\w.-]{1,40}$/.test(name.trim())) { showMsg('bad', '音色名只能包含字母、数字与 . _ -'); return; }
    ST.busy = 'saveVoice';
    busyMsg('保存语音设置…');
    const body = { voice: { enabled: checked('petVoiceOn'), autoTts: checked('petVoiceTts') } };
    if (name && name.trim()) body.voice.ttsVoice = name.trim();
    S.bridge.put('/pet/config', body, 20000).then(function (j) {
      if (!j || !j.ok) { failMsg(j, '保存失败'); return; }
      if (j.cfg) ST.cfg = j.cfg;
      okMsg('已保存语音设置');
      return refreshCore();
    }).catch(function (e) { failMsg(null, (e && e.message) || '保存失败'); });
  }
  function voiceTest() {
    const v = ST.voice || (ST.ov && ST.ov.voice) || {};
    if (v.enabled === false) { showMsg('bad', '语音通道已关闭：先打开上面的开关并保存'); return; }
    if (!v.keyReady) { showMsg('bad', '未找到百炼 API key：先在终端跑 credctl 或百炼登录'); return; }
    ST.busy = 'voiceTest';
    busyMsg('合成试听中…（经百炼，出本机）');
    S.bridge.post('/pet/voice/tts', { text: '你好，我是' + ((ST.ov && ST.ov.name) || '小橙') + '，你的个人助手。' }, 45000).then(function (j) {
      ST.busy = '';
      if (!j || j.ok !== true || !j.audio) { showMsg('bad', (j && j.note) || '合成失败'); return; }
      clearMsg();
      playTts(j.audio);
    }).catch(function (e) {
      ST.busy = '';
      showMsg('bad', (e && e.message) || '合成失败');
    });
  }
  function playTts(b64) {
    try {
      const bin = atob(String(b64 || ''));
      const u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([u8], { type: 'audio/wav' }));
      const au = new Audio(url);
      const av = window.SA.petAvatar;
      let raf = 0, an = null, actx = null;
      const stop = function () {
        if (raf) cancelAnimationFrame(raf);
        try { URL.revokeObjectURL(url); } catch (e) { /* 忽略 */ }
        try { if (actx) actx.close(); } catch (e) { /* 忽略 */ }
        if (av && av.setState) av.setState('idle');
        if (av && av.driveLevel) av.driveLevel(0);
      };
      au.onended = stop;
      au.onerror = stop;
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC && av) {
          actx = new AC();
          if (actx.state === 'suspended') actx.resume().catch(function () { /* 忽略 */ });
          an = actx.createAnalyser();
          an.fftSize = 512;
          const ms = actx.createMediaElementSource(au);
          ms.connect(an);
          an.connect(actx.destination);
        }
      } catch (e) { an = null; /* 分析失败不影响播放 */ }
      if (av && av.setState) av.setState('speaking');
      if (an) {
        const buf = new Float32Array(an.fftSize);
        const tick = function () {
          raf = requestAnimationFrame(tick);
          try {
            an.getFloatTimeDomainData(buf);
            let s = 0; for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
            if (av && av.driveLevel) av.driveLevel(Math.min(1, Math.sqrt(s / buf.length) * 6));
          } catch (e) { /* 忽略 */ }
        };
        tick();
      }
      au.play().catch(function () { stop(); });
    } catch (e) { showMsg('bad', '播放失败：' + ((e && e.message) || e)); }
  }
  let FACE_LOADER = null;
  function loadFace() {
    if (FACE_LOADER) return FACE_LOADER;
    FACE_LOADER = new Promise(function (resolve) {
      if (window.SA.mountFace) { resolve(window.SA.mountFace); return; }
      const s = document.createElement('script');
      s.src = '../assets/components/avatar-face.js';
      s.onload = function () { resolve(window.SA.mountFace || null); };
      s.onerror = function () { resolve(null); };
      document.head.appendChild(s);
    });
    return FACE_LOADER;
  }
  let AV3D_LOADER = null;
  function loadAvatar3d() {
    if (AV3D_LOADER) return AV3D_LOADER;
    AV3D_LOADER = new Promise(function (resolve) {
      if (window.SA.mountAvatar) { resolve(window.SA.mountAvatar); return; }
      const s = document.createElement('script');
      s.src = '../assets/components/avatar3d.js';
      s.onload = function () { resolve(window.SA.mountAvatar || null); };
      s.onerror = function () { resolve(null); };
      document.head.appendChild(s);
    });
    return AV3D_LOADER;
  }
  /* 形象挂载链：真人数字人（HD 四帧）→ three.js → SVG 脸。
   * 三者同钩子契约，语音链路（window.SA.petAvatar）无感。 */
  function scheduleAvatar() {
    const face = $('petFace');
    if (!face) return;
    const seq = ++ST.avSeq;
    if (ST.av) {
      try { ST.av.dispose(); } catch (e) { /* 忽略 */ }
      ST.av = null;
      window.SA.petAvatar = null;
    }
    const stage = face.querySelector('.pet-avstage');
    if (!stage) return;
    const adopt = function (inst, cls) {
      ST.av = inst;
      window.SA.petAvatar = { setState: inst.setState, driveLevel: inst.driveLevel, dispose: inst.dispose };
      stage.hidden = false;
      face.classList.add(cls);
    };
    loadFace().then(function (m) {
      if (seq !== ST.avSeq || typeof m !== 'function') return null; /* 走 3D 回退 */
      return m(stage, {}).then(function (inst) {
        if (seq !== ST.avSeq) { if (inst) inst.dispose(); return undefined; }
        return inst || null; /* 资产缺失：走 3D 回退 */
      });
    }).catch(function () { return null; }).then(function (inst) {
      if (seq !== ST.avSeq) return;
      if (inst) { adopt(inst, 'pet-hd'); return; }
      loadAvatar3d().then(function (m3) {
        if (typeof m3 !== 'function' || seq !== ST.avSeq) return;
        return m3(stage, {}).then(function (inst3) {
          if (seq !== ST.avSeq) { if (inst3) inst3.dispose(); return; }
          if (!inst3) return; /* WebGL 缺失：保留 SVG 脸 */
          adopt(inst3, 'pet-3d');
        });
      }).catch(function () { /* 加载失败：保留 SVG 脸 */ });
    });
  }

  /* ---------------- 人设 ---------------- */
  function personaHtml() {
    const p = ST.persona, stg = (ST.ov && ST.ov.memory && ST.ov.memory.storage) || {};
    const cur = p.doc && p.doc.id === p.cur ? p.doc : null;
    const files = p.files || [];
    let h = '<section class="pet-sec">'
      + '<h4>人设三文件</h4>'
      + '<p class="sub">身份边界、语气称呼、红线分文件维护；保存立即影响小橙下一次回答。每次保存会把上一版快照到 <span class="mono">versions/</span>，最多保留 30 版。</p>'
      + '<div class="pet-docs">' + files.map(function (f) {
        const on = f.id === p.cur;
        const meta = f.exists ? n(f.chars) + ' 字 · ' + when(f.updatedAt) : '未配置 · 使用内置默认';
        return '<button type="button" class="pet-docpick' + (on ? ' on' : '') + '" data-doc="' + esc(f.id) + '"><b>' + esc(f.file || f.id) + '</b>' + esc(DOC_T[f.id] || f.d) + '<span class="pet-note">' + esc(meta) + '</span></button>';
      }).join('') + '</div>'
      + '<div class="pet-docedit">';
    if (p.loading) {
      h += '<div class="pet-empty">正在载入人设…</div>';
    } else if (!cur) {
      h += '<div class="pet-empty">选择上方文件开始编辑；还没保存过的文件会显示内置默认内容。</div>';
    } else {
      const text = p.draft !== null ? p.draft : (cur.text || '');
      const usingDefault = !String(cur.text || '').trim();
      h += '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:7px">'
        + '<span class="mono" style="font-size:var(--fs-meta);color:var(--ink-4)">' + esc((stg.persona || '~/.open-workbench/pet/persona') + '/' + cur.file) + '</span>'
        + '<span class="pet-note" id="petDocState" style="margin-left:auto' + (p.dirty ? ';color:#b45309;font-weight:700' : '') + '">' + (p.dirty ? '有未保存改动' : (usingDefault ? '当前使用内置默认' : '更新于 ' + fmtTime(cur.updatedAt))) + '</span></div>'
        + '<textarea id="petDoc" spellcheck="false" placeholder="未配置：直接写入，或点「载入内置默认」后修改">' + esc(text) + '</textarea>'
        + '<div class="pet-actions">'
        + '<button class="btn primary" type="button" data-a="saveDoc">保存人设</button>'
        + (usingDefault ? '<button class="btn" type="button" data-a="fillDefault">载入内置默认</button>' : '')
        + '<button class="btn" type="button" data-a="loadVers">历史版本</button>'
        + '<span class="grow"></span>'
        + (usingDefault ? '' : '<button class="btn danger" type="button" data-a="clearDoc">清空（回内置默认）</button>')
        + '</div>';
      if (usingDefault && cur.defaultText) {
        h += '<details style="margin-top:10px"><summary class="pet-note" style="cursor:pointer">查看当前生效的内置默认</summary>'
          + '<div class="pet-prop pv" style="max-height:260px;margin-top:7px">' + esc(cur.defaultText) + '</div></details>';
      }
    }
    h += versionsHtml(cur);
    return h + '</div></section>';
  }
  function versionsHtml(cur) {
    const p = ST.persona;
    if (!p.showVers || !cur) return '';
    const list = p.versions || [];
    return '<div style="margin-top:14px"><div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap"><b style="font-size:var(--fs-sub)">历史版本</b>'
      + '<span class="pet-note">恢复会先给当前版本再快照一次，可再次回滚。</span>'
      + '<button class="btn xs" type="button" data-a="loadVers" style="margin-left:auto">刷新</button></div>'
      + '<div class="pet-vers">' + (list.length ? list.map(function (x) {
        return '<div class="pet-ver"><span class="grow">' + esc(x.name) + '</span><span>' + n(x.size) + ' 字</span>'
          + '<button class="btn xs" type="button" data-a="restoreVer" data-name="' + esc(x.name) + '">恢复</button></div>';
      }).join('') : '<div class="pet-empty" style="padding:6px 2px">还没有历史版本；首次保存后出现。</div>') + '</div></div>';
  }
  async function loadDoc(id) {
    if (id === ST.persona.cur && ST.persona.doc) return;
    if (ST.persona.dirty) {
      const ok = await OWGlass.confirm({
        title: '切换人设文件？',
        message: '当前人设有未保存改动，切换文件会丢弃。',
        okText: '丢弃并切换',
        tone: 'danger'
      });
      if (!ok) return;
    }
    ST.persona.cur = id;
    ST.persona.doc = null;
    ST.persona.draft = null;
    ST.persona.dirty = false;
    ST.persona.versions = [];
    ST.persona.showVers = false;
    ST.persona.loading = true;
    const seq = ++ST.persona.seq;
    render();
    S.bridge.get('/pet/persona/doc?id=' + encodeURIComponent(id), 15000).then(function (j) {
      if (seq !== ST.persona.seq) return;
      ST.persona.loading = false;
      if (j && j.ok) ST.persona.doc = j;
      else ST.msg = { kind: 'bad', t: (j && j.note) || '读取人设失败' };
      render();
    }).catch(function (e) {
      if (seq !== ST.persona.seq) return;
      ST.persona.loading = false;
      ST.msg = { kind: 'bad', t: (e && e.message) || '读取人设失败' };
      render();
    });
  }

  /* ---------------- 技能 ---------------- */
  function skillsHtml() {
    const sk = ST.skills;
    if (!sk) {
      return '<section class="pet-sec"><h4>技能</h4><div class="pet-empty">技能清单未加载。'
        + '<button class="btn sm" type="button" data-a="reload">重试</button></div></section>';
    }
    const builtin = sk.builtin || [];
    const q = sk.qoder || {};
    const sel = Array.isArray(q.selected) ? q.selected.slice(0) : [];
    const on = builtin.filter(function (b) { return b.enabled; });
    const scopes = sk.scopes || [];
    let h = '<section class="pet-sec"><h4>内置能力</h4>'
      + '<p class="sub">这些能力由工作台代码真正执行，勾选即生效。工作台检索决定问答可查的范围；知识库检索会把查询词发往已配置来源，默认关闭。</p>'
      + '<div>' + builtin.map(function (b) {
        return '<div class="pet-skill">'
          + '<div><label class="nm"><input type="checkbox" data-skill="' + esc(b.id) + '"' + (b.enabled ? ' checked' : '') + (b.usable === false ? ' disabled' : '') + '/>' + esc(b.name)
          + (b.def ? ' <span class="tag tbd">默认</span>' : '')
          + (b.network ? ' <span class="tag amber">查询词出本机</span>' : '')
          + '</label><div class="d">' + esc(b.desc) + '</div>'
          + '<div class="sc">' + (b.scopes || []).map(function (s) { return '<span class="tag blue">' + esc(s) + '</span>'; }).join('') + '</div></div>'
          + '<div class="rt">' + (b.usable === false ? '技能体系关闭' : b.enabled ? '已启用' : '未启用') + '</div>'
          + '</div>';
      }).join('') + '</div>'
      + (on.some(function (b) { return b.id === 'kb'; }) ? '<p class="pet-note warn" style="margin-top:10px">知识库检索已开启：查询词会经钉钉 / Obsidian / 百炼 / 阿里云官方文档等已配置来源出本机。回答仍只在本机生成。</p>' : '')
      + (!scopes.length ? '<p class="pet-note warn" style="margin-top:10px">当前没有任何检索能力：小橙只能依据人设与记忆回答。需要工作台资料时请勾选「工作台检索」。</p>' : '')
      + '<div class="pet-actions"><button class="btn primary" type="button" data-a="saveSkills">保存技能设置</button>'
      + '<span class="pet-note">当前可检索范围：' + esc(scopes.length ? scopes.join(' / ') : '无') + '</span></div>'
      + '</section>';

    h += '<section class="pet-sec"><h4>Qoder 参考技能</h4>'
      + '<p class="sub">只把 SKILL.md 的名称与描述作为「方法参考」注入上下文，不加载附属文件、不执行脚本。最多选 ' + n(q.max || 8) + ' 个。</p>'
      + '<div class="pet-search"><input id="petQq" type="text" placeholder="筛选参考技能（名称 / 描述）" autocomplete="off" spellcheck="false"/>'
      + '<span class="pet-note" id="petQCount">已选 ' + sel.length + ' / ' + n(q.max || 8) + '</span></div>'
      + '<div class="pet-qlist">' + ((q.available || []).length ? q.available.map(function (x) {
        const hay = (String(x.name || '') + ' ' + String(x.description || '') + ' ' + String(x.source || '')).toLowerCase();
        return '<label class="pet-qitem" data-q="' + esc(hay) + '"><input type="checkbox" data-qs="' + esc(x.name) + '"' + (sel.indexOf(x.name) >= 0 ? ' checked' : '') + '/>'
          + '<div><div class="qn">' + esc(x.name) + '</div>'
          + (x.description ? '<div class="qd">' + esc(x.description) + '</div>' : '')
          + '<div class="qs">' + esc(x.source || '') + (x.effective ? ' · 生效中' : '') + '</div></div></label>';
      }).join('') : '<div class="pet-empty">没有扫描到可参考的 prompt-only 技能。可在 Qoder 的技能目录里安装后再刷新。</div>') + '</div>'
      + '<div id="petQMsg" class="pet-note" style="margin-top:6px">' + esc(q.note || '参考技能只提供方法提示，不拥有工具权限。') + '</div>'
      + '<div class="pet-actions"><button class="btn primary" type="button" data-a="saveSkills">保存技能设置</button>'
      + '<span class="pet-note">选择题会随技能配置一起保存。</span></div>'
      + '</section>';
    return h;
  }

  /* ---------------- 记忆 ---------------- */
  function memStats() {
    const st = (ST.mem.data && ST.mem.data.stats) || (ST.ov && ST.ov.stats) || {};
    return st;
  }
  function memoryHtml() {
    const d = ST.mem.data, st = memStats();
    const capture = cfgOf().chatCapture !== false;
    let h = '<section class="pet-sec"><h4>分层记忆</h4>'
      + '<p class="sub">长期保存稳定事实与偏好，短期保存每日复盘主题句，当日记录保存对话摘要与手记。检索只在本机词法匹配，不上传内容。</p>'
      + '<form data-form="memsearch"><div class="pet-search"><input id="petMemQ" type="text" placeholder="按标题 / 内容搜索记忆" autocomplete="off" spellcheck="false" value="' + esc(ST.mem.q) + '"/>'
      + '<button class="btn primary sm" type="submit" data-a="memSearch">搜索</button>'
      + '<button class="btn sm" type="button" data-a="memClear">清空</button>'
      + '<span class="pet-note">对话记录：<b>' + (capture ? '开' : '关') + '</b> · 共 ' + n(st.long) + ' 长期 / ' + n(st.short) + ' 短期 / ' + n(st.daily) + ' 当日</span></div></form>'
      + '<div class="pet-actions" style="margin-top:10px">' + MEM_LAYERS.map(function (x) {
        return '<button class="tabbtn' + (ST.mem.layer === x[0] ? ' active' : '') + '" type="button" data-memlayer="' + x[0] + '">' + x[1] + '<span class="c">' + n(st[x[0]]) + '</span></button>';
      }).join('') + '</div>'
      + (ST.mem.loading ? '<div class="pet-empty">读取记忆中…</div>' : memListHtml())
      + '</section>';
    h += '<div class="pet-grid2">'
      + '<section class="pet-sec"><h4>写一条笔记</h4><p class="sub">直接写入当日记忆，参与今天与之后的复盘素材。</p>'
      + '<div class="pet-memform"><label class="fld"><span>标题</span><input id="noteTitle" maxlength="80" placeholder="如：客户侧关注点"/></label>'
      + '<label class="fld"><span>正文</span><textarea id="noteText" placeholder="只写需要长期记住的要点；不用写客套话"></textarea></label>'
      + '<div class="pet-actions"><button class="btn primary sm" type="button" data-a="memAddNote">写入当日记忆</button></div></div></section>'
      + '<section class="pet-sec"><h4>写一条长期记忆</h4><p class="sub">适合稳定事实、偏好、决定、关系与目标；达到采纳阈值后参与回答注入。</p>'
      + '<div class="pet-memform"><div class="row2">'
      + '<label class="fld"><span>类型</span><select id="newLongKind">' + KIND_IDS.map(function (k) { return '<option value="' + k + '">' + esc(KIND_T[k]) + '</option>'; }).join('') + '</select></label>'
      + '<label class="fld"><span>置信度</span><input id="newLongConf" type="number" min="0" max="1" step="0.05" value="0.8"/></label>'
      + '</div><label class="fld"><span>键名</span><input id="newLongKey" maxlength="120" placeholder="如：汇报偏好"/></label>'
      + '<label class="fld"><span>内容</span><textarea id="newLongValue" placeholder="用一句完整的话写清楚"></textarea></label>'
      + '<div class="pet-actions"><button class="btn primary sm" type="button" data-a="memAddLong">写入长期记忆</button></div></div></section>'
      + '</div>';
    h += memCfgHtml();
    return h;
  }
  function memListHtml() {
    const d = ST.mem.data;
    if (!d) return '<div class="pet-empty">还没有读取记忆；点上方「搜索」或切换 Tab 重试。</div>';
    const layer = ST.mem.layer;
    if (layer === 'long') return longRows(d.long || []);
    if (layer === 'short') return shortRows(d.short || []);
    if (layer === 'daily') return dailyRows(d.daily || []);
    return journalRows(d.journal || []);
  }
  function emptyRow(text) { return '<div class="pet-empty">' + esc(text) + '</div>'; }
  function longRows(rows) {
    if (!rows.length) return emptyRow(ST.mem.q ? '没有匹配「' + ST.mem.q + '」的长期记忆。' : '还没有长期记忆；每日复盘会自动沉淀，也可以手动写一条。');
    return '<div class="pet-memlist">' + rows.map(function (r) {
      if (ST.mem.edit === r.id) return longEditHtml(r);
      return '<div class="pet-mem' + (r.pinned ? ' pinned' : '') + '">'
        + '<div class="mh"><span class="tag b">' + esc(KIND_T[r.kind] || r.kind || '事实') + '</span><b>' + esc(r.key || '—') + '</b>'
        + (r.pinned ? '<span class="tag amber">置顶</span>' : '')
        + '<span class="mt">置信 ' + pct(r.confidence) + ' · 更新 ' + when(r.updated_at || r.at) + (n(r.use_count) ? ' · 引用 ' + n(r.use_count) + ' 次' : '') + '</span>'
        + '<span class="macts"><button class="btn sm" type="button" data-a="longEdit" data-id="' + esc(r.id) + '">编辑</button>'
        + '<button class="btn sm" type="button" data-a="longPin" data-id="' + esc(r.id) + '" data-on="' + (r.pinned ? '1' : '0') + '">' + (r.pinned ? '取消置顶' : '置顶') + '</button>'
        + '<button class="btn sm danger" type="button" data-a="memDel" data-layer="long" data-id="' + esc(r.id) + '">删除</button></span></div>'
        + '<div class="mv">' + esc(clip(r.value, 2400)) + '</div>'
        + '<div class="mt" style="margin-top:5px">来源 ' + esc(SOURCE_T[r.source] || r.source || '—') + (r.evidence ? ' · ' + esc(r.evidence) : '') + '</div>'
        + '</div>';
    }).join('') + '</div>';
  }
  function longEditHtml(r) {
    return '<div class="pet-memform" style="margin-top:0">'
      + '<div class="row3">'
      + '<label class="fld"><span>类型</span><select id="longKind">' + KIND_IDS.map(function (k) {
        return '<option value="' + k + '"' + (r.kind === k ? ' selected' : '') + '>' + esc(KIND_T[k]) + '</option>';
      }).join('') + '</select></label>'
      + '<label class="fld"><span>键名</span><input id="longKey" maxlength="120" value="' + esc(r.key) + '"/></label>'
      + '<label class="fld"><span>置信度</span><input id="longConf" type="number" min="0" max="1" step="0.05" value="' + esc(r.confidence) + '"/></label>'
      + '</div>'
      + '<label class="fld"><span>内容</span><textarea id="longValue" spellcheck="false">' + esc(r.value) + '</textarea></label>'
      + '<div class="pet-actions"><button class="btn primary sm" type="button" data-a="longSave" data-id="' + esc(r.id) + '">保存</button>'
      + '<button class="btn sm" type="button" data-a="longCancel">取消</button></div>'
      + '</div>';
  }
  function shortRows(rows) {
    if (!rows.length) return emptyRow(ST.mem.q ? '没有匹配「' + ST.mem.q + '」的短期记忆。' : '还没有短期记忆；每日复盘会从当天素材里提炼。');
    return '<div class="pet-memlist">' + rows.map(function (r) {
      return '<div class="pet-mem"><div class="mh"><span class="tag blue">短期</span><b>' + esc(r.topic || '短期记忆') + '</b>'
        + '<span class="mt">' + esc(r.day || '') + ' · ' + when(r.at) + (r.expires_at ? ' · 到期 ' + fmtTime(r.expires_at) : '') + '</span>'
        + '<span class="macts"><button class="btn sm danger" type="button" data-a="memDel" data-layer="short" data-id="' + esc(r.id) + '">删除</button></span></div>'
        + '<div class="mv">' + esc(clip(r.summary, 2400)) + '</div></div>';
    }).join('') + '</div>';
  }
  function dailyRows(rows) {
    if (!rows.length) return emptyRow(ST.mem.q ? '没有匹配「' + ST.mem.q + '」的当日记录。' : '还没有当日记录；和小橙对话或在本页写笔记后出现。');
    return '<div class="pet-memlist">' + rows.map(function (r) {
      const kind = r.kind === 'chat' ? '对话' : r.kind === 'note' ? '手记' : (r.kind || '记录');
      return '<div class="pet-mem"><div class="mh"><span class="tag ' + (r.kind === 'chat' ? 'blue' : 'green') + '">' + esc(kind) + '</span><b>' + esc(r.title || '未命名') + '</b>'
        + '<span class="mt">' + esc(r.day || '') + ' · ' + when(r.at) + '</span>'
        + '<span class="macts"><button class="btn sm danger" type="button" data-a="memDel" data-layer="daily" data-id="' + esc(r.id) + '">删除</button></span></div>'
        + '<div class="mv">' + esc(clip(r.text, 2400)) + '</div></div>';
    }).join('') + '</div>';
  }
  function journalRows(rows) {
    if (!rows.length) return emptyRow('还没有复盘日志；每天到点且当天有素材时生成。');
    return '<div class="pet-memlist">' + rows.map(function (r) {
      return '<div class="pet-mem"><div class="mh"><span class="tag ' + (r.kind === 'error' ? 'amber' : r.kind === 'skip' ? 'tbd' : 'b') + '">' + esc(JOURNAL_T[r.kind] || r.kind) + '</span><b>' + esc(r.title || '—') + '</b>'
        + '<span class="mt">' + esc(r.day || '') + ' · ' + fmtTime(r.at) + '</span></div>'
        + '<div class="mv">' + esc(clip(r.text, 2400)) + '</div></div>';
    }).join('') + '</div>';
  }
  function memCfgHtml() {
    const m = cfgOf().memory || {};
    return '<section class="pet-sec"><h4>保留与注入策略</h4>'
      + '<p class="sub">控制本地库的裁剪规模，以及每次回答最多注入多少条记忆。数值超出范围时服务端会自动夹紧。</p>'
      + '<div class="pet-memcfg">' + MEM_FIELDS.map(function (f) {
        return '<label class="fld"><span>' + esc(f.t) + '</span><input data-mc="' + f.k + '" type="number" min="' + f.min + '" max="' + f.max + '" step="' + f.step + '" value="' + esc(m[f.k] == null ? '' : m[f.k]) + '"/></label>';
      }).join('') + '</div>'
      + '<div class="pet-actions"><button class="btn primary" type="button" data-a="saveMemCfg">保存策略</button>'
      + '<span class="pet-note">裁剪在下次复盘时执行；把「注入」条数设为 0 可关闭该层注入。</span></div>'
      + '</section>';
  }
  function loadMemory(q) {
    if (q != null) ST.mem.q = String(q).trim();
    if (ST.mem.loading) return;
    ST.mem.loading = true;
    const seq = ++ST.mem.seq;
    const url = '/pet/memory' + (ST.mem.q ? '?q=' + encodeURIComponent(ST.mem.q) : '');
    busyMsg(ST.mem.q ? '检索「' + ST.mem.q + '」…' : '读取记忆中…');
    S.bridge.get(url, 30000).then(function (j) {
      if (seq !== ST.mem.seq) return;
      ST.mem.loading = false;
      if (j && j.ok) {
        ST.mem.data = j;
        ST.mem.loaded = true;
        ST.busy = '';
        if (ST.ov && j.stats) ST.ov.stats = j.stats;
        if (ST.ov && j.cfg) ST.ov.memory = Object.assign({}, ST.ov.memory || {}, { cfg: j.cfg });
        clearMsg();
      } else {
        failMsg(j, '读取记忆失败');
      }
      render();
    }).catch(function (e) {
      if (seq !== ST.mem.seq) return;
      ST.mem.loading = false;
      failMsg(null, (e && e.message) || '读取记忆失败');
      render();
    });
  }

  /* ---------------- 进化 ---------------- */
  function evolveHtml() {
    const ev = ST.ev;
    if (!ev) {
      return '<section class="pet-sec"><h4>每日复盘</h4><div class="pet-empty">进化状态未加载。'
        + '<button class="btn sm" type="button" data-a="reload">重试</button></div></section>';
    }
    const c = ev.cfg || cfgOf().evolve || {};
    const w = ev.worker || (ST.ov && ST.ov.worker) || {};
    const today = ev.today || {};
    const done = today.done;
    let doneText = '今日尚未复盘';
    if (done) {
      if (done.skipped) {
        const why = done.why === 'empty' ? '今天没有可复盘的素材' : done.why === 'daily-skill-off' ? '每日复盘技能已关闭' : (done.note || done.why || '已跳过');
        doneText = '今日已跳过：' + why;
      } else {
        doneText = '今日已完成' + (done.summary ? '：' + clip(done.summary, 120) : '');
      }
    }
    let h = '<section class="pet-sec"><h4>每日复盘</h4>'
      + '<p class="sub">到点后由常驻桥检查，当天有对话或手记时调用本机 QoderCLI 生成摘要、短期/长期记忆，以及人设与技能提案。没有素材就不调用模型。</p>'
      + '<div class="pet-form"><div class="row3">'
      + '<label class="st-sw"><input id="evEnabled" type="checkbox"' + (c.enabled === false ? '' : ' checked') + '/>启用每日复盘</label>'
      + '<label class="fld"><span>复盘时间</span><input id="evAt" type="time" value="' + esc(c.at || '22:30') + '"/></label>'
      + '<span class="pet-note" style="align-self:end;padding-bottom:7px">' + esc(doneText) + '</span>'
      + '</div>'
      + '<div class="row2">'
      + '<label class="st-sw"><input id="evAutoPersona" type="checkbox"' + (c.autoPersona === true ? ' checked' : '') + '/>自动应用人设提案</label>'
      + '<label class="st-sw"><input id="evAutoSkills" type="checkbox"' + (c.autoSkills === true ? ' checked' : '') + '/>自动应用技能提案</label>'
      + '</div>'
      + '<p class="pet-note warn">默认关闭自动应用：复盘只生成待批提案，必须由你确认；应用前服务端会保存回滚快照。</p>'
      + '<div class="pet-actions"><button class="btn primary" type="button" data-a="saveEvolve">保存复盘设置</button>'
      + '<button class="btn" type="button" data-a="evolveRun"' + (ST.busy === 'evolve' ? ' disabled' : '') + '>' + (ST.busy === 'evolve' ? '复盘进行中…' : '立即复盘') + '</button>'
      + '<span class="pet-note">手动复盘会忽略「今日已完成」，最长约 3 分钟。</span></div></div>'
      + '<div class="pet-worker" style="margin-top:12px">'
      + '<span>常驻检查 <b>每 5 分钟</b></span>'
      + '<span>状态 <b>' + (w.running ? '运行中' : w.enabled ? '待触发' : '未启用') + '</b></span>'
      + '<span>上次检查 <b>' + (w.lastAt ? when(w.lastAt) : '—') + '</b></span>'
      + '<span>今日尝试 <b>' + n(today.attempts) + ' / 3</b></span>'
      + '<span>待批提案 <b>' + n((ev.pending || []).length) + '</b></span>'
      + '</div>'
      + (w.envOff ? '<p class="pet-note warn" style="margin-top:8px">环境变量 <span class="mono">OW_PET_EVOLVE=off</span>：本次进程不会自动复盘，仍可手动运行。</p>' : '')
      + (w.lastError ? '<div class="pet-msg bad" style="margin-top:9px">上次错误：' + esc(w.lastError) + '</div>' : '')
      + '</section>';

    h += '<section class="pet-sec"><h4>待批提案 <span class="tag amber">' + n((ev.pending || []).length) + '</span></h4>'
      + '<p class="sub">人设提案会追加到对应文件；技能提案会直接修改开关。应用与忽略都会留痕。</p>'
      + ((ev.pending || []).length ? ev.pending.map(function (p) { return proposalHtml(p, true); }).join('') : '<div class="pet-empty">暂无待批提案。</div>')
      + '</section>';

    const recent = (ev.recent || []).filter(function (p) { return p.status !== 'pending'; });
    h += '<section class="pet-sec"><h4>最近处理</h4>'
      + (recent.length ? recent.map(function (p) { return proposalHtml(p, false); }).join('') : '<div class="pet-empty">还没有已处理的提案。</div>')
      + '</section>';

    h += '<section class="pet-sec"><h4>复盘日志</h4>'
      + '<p class="sub">只记摘要、计数与错误，不存模型提示词，也不把记忆正文写进日志文件。</p>'
      + '<div class="pet-memlist" style="max-height:380px">' + journalHtml(ev.journal || []) + '</div>'
      + '</section>';
    return h;
  }
  function proposalHtml(p, pending) {
    const x = parsePayload(p.payload);
    let preview = '';
    if (p.kind === 'persona') {
      const target = x && x.target ? String(x.target) : '';
      preview = '<div class="pv">目标：' + esc(TARGET_T[target] || target || '—') + '\n\n' + esc(clip(x && x.text, 1400)) + '</div>';
    } else if (p.kind === 'skill') {
      const list = ((x && x.skills) || []).map(skillName).join('、');
      preview = '<div class="pv">动作：' + esc(x && x.action === 'enable' ? '启用' : '关闭') + '\n技能：' + esc(list || '—') + '</div>';
    } else {
      preview = '<div class="pv">' + esc(clip(p.payload, 1400)) + '</div>';
    }
    const revertible = p.status === 'applied' && p.meta && p.meta.revert;
    let acts = '';
    if (pending && p.status === 'pending') {
      acts = '<div class="pa"><button class="btn primary sm" type="button" data-a="applyProp" data-id="' + esc(p.id) + '">应用</button>'
        + '<button class="btn sm" type="button" data-a="dismissProp" data-id="' + esc(p.id) + '">忽略</button></div>';
    } else if (revertible) {
      acts = '<div class="pa"><button class="btn sm" type="button" data-a="revertProp" data-id="' + esc(p.id) + '">回滚</button></div>';
    }
    return '<div class="pet-prop">'
      + '<div class="ph"><span class="tag b">' + (p.kind === 'persona' ? '人设' : p.kind === 'skill' ? '技能' : esc(p.kind)) + '</span>'
      + '<b>' + esc(p.title || '未命名提案') + '</b>' + statusTag(p.status)
      + '<span class="mt">' + esc(p.day || '') + (p.at ? ' · ' + when(p.at) : '') + '</span></div>'
      + (p.rationale ? '<div class="pr">' + esc(p.rationale) + '</div>' : '')
      + preview + acts + '</div>';
  }
  function journalHtml(list) {
    if (!list.length) return '<div class="pet-empty">还没有复盘日志。</div>';
    return list.map(function (j) {
      const meta = j.meta || {};
      const extra = [];
      if (meta.longs) extra.push('长期记忆 +' + n(meta.longs));
      if (meta.proposals) extra.push('提案 +' + n(meta.proposals));
      if (meta.material) extra.push('素材 ' + n(meta.material) + ' 条');
      if (meta.ms) extra.push('耗时 ' + (n(meta.ms) / 1000).toFixed(1) + 's');
      return '<div class="pet-journal"><div class="jh">'
        + '<span class="tag ' + (j.kind === 'error' ? 'amber' : j.kind === 'skip' ? 'tbd' : 'b') + '">' + esc(JOURNAL_T[j.kind] || j.kind) + '</span>'
        + '<b>' + esc(j.title || '—') + '</b><span class="jt">' + esc(j.day || '') + ' · ' + fmtTime(j.at) + '</span></div>'
        + '<div class="jb">' + esc(clip(j.text, 1600)) + '</div>'
        + (extra.length ? '<div class="jt" style="margin-top:3px">' + esc(extra.join(' · ')) + '</div>' : '')
        + '</div>';
    }).join('');
  }

  /* ---------------- 动作 ---------------- */
  function saveMain() {
    const name = v('petName');
    if (!name) { showMsg('bad', '小橙的名字不能为空'); return; }
    ST.busy = 'saveMain';
    busyMsg('保存基本设置…');
    const body = {
      name: name, ownerName: v('petOwnerName'), address: v('petAddress'),
      enabled: checked('petEnabled'), chatCapture: checked('petCapture')
    };
    S.bridge.put('/pet/config', body, 20000).then(function (j) {
      if (!j || !j.ok) { failMsg(j, '保存失败'); return; }
      if (j.cfg) ST.cfg = j.cfg;
      okMsg('已保存基本设置');
      return refreshCore();
    }).catch(function (e) { failMsg(null, (e && e.message) || '保存失败'); });
  }
  function saveEvolve() {
    const at = v('evAt');
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) { showMsg('bad', '复盘时间格式应为 HH:MM'); return; }
    ST.busy = 'saveEvolve';
    busyMsg('保存复盘设置…');
    const body = { evolve: { enabled: checked('evEnabled'), at: at, autoPersona: checked('evAutoPersona'), autoSkills: checked('evAutoSkills') } };
    S.bridge.put('/pet/config', body, 20000).then(function (j) {
      if (!j || !j.ok) { failMsg(j, '保存失败'); return; }
      if (j.cfg) ST.cfg = j.cfg;
      okMsg('已保存复盘设置');
      return refreshCore();
    }).catch(function (e) { failMsg(null, (e && e.message) || '保存失败'); });
  }
  function saveDoc() {
    const ta = $('petDoc');
    if (!ta) return;
    const text = ta.value;
    if (text.length > 20000) { showMsg('bad', '超过 20000 字上限（当前 ' + text.length + ' 字）'); return; }
    ST.persona.draft = text;
    ST.persona.dirty = true;
    ST.busy = 'saveDoc';
    busyMsg('保存人设…');
    S.bridge.put('/pet/persona/doc', { id: ST.persona.cur, text: text }, 20000).then(function (j) {
      if (!j || !j.ok) { ST.busy = ''; showMsg('bad', (j && j.note) || '保存失败'); return; }
      ST.persona.doc = j;
      ST.persona.draft = null;
      ST.persona.dirty = false;
      okMsg(j.version ? '人设已保存 · 已快照上一版' : '人设已保存');
      S.bridge.get('/pet/persona', 15000).then(function (r) {
        if (r && r.ok) ST.persona.files = r.files || ST.persona.files;
        render();
      }).catch(function () { render(); });
    }).catch(function (e) { ST.busy = ''; showMsg('bad', (e && e.message) || '保存失败'); });
  }
  function fillDefault() {
    const doc = ST.persona.doc;
    const ta = $('petDoc');
    if (!doc || !ta) return;
    ta.value = doc.defaultText || '';
    ST.persona.draft = ta.value;
    ST.persona.dirty = true;
    const st = $('petDocState');
    if (st) { st.textContent = '有未保存改动'; st.style.color = '#b45309'; st.style.fontWeight = '700'; }
    showMsg('info', '已载入内置默认到编辑器；点「保存人设」后才会生效。');
  }
  async function clearDoc() {
    const ok = await OWGlass.confirm({
      title: '清空当前人设文件？',
      message: '将回落到内置默认。清空前会把当前正文快照到历史版本。',
      okText: '清空',
      tone: 'danger'
    });
    if (!ok) return;
    ST.busy = 'clearDoc';
    busyMsg('清空人设…');
    S.bridge.put('/pet/persona/doc', { id: ST.persona.cur, text: '' }, 20000).then(function (j) {
      if (!j || !j.ok) { failMsg(j, '清空失败'); return; }
      ST.persona.doc = null;
      ST.persona.draft = null;
      ST.persona.dirty = false;
      ST.persona.versions = [];
      ST.persona.showVers = false;
      okMsg('已清空，当前使用内置默认');
      loadDoc(ST.persona.cur);
    }).catch(function (e) { failMsg(null, (e && e.message) || '清空失败'); });
  }
  function loadVersions(quiet) {
    if (!quiet) {
      ST.busy = 'vers';
      busyMsg('读取历史版本…');
    }
    S.bridge.get('/pet/persona/versions?id=' + encodeURIComponent(ST.persona.cur), 15000).then(function (j) {
      ST.busy = '';
      if (!j || !j.ok) {
        if (!quiet) showMsg('bad', (j && j.note) || '读取版本失败');
        return;
      }
      ST.persona.versions = j.versions || [];
      ST.persona.showVers = true;
      if (!quiet) clearMsg();
      render();
    }).catch(function (e) {
      if (!quiet) failMsg(null, (e && e.message) || '读取版本失败');
    });
  }
  async function restoreVersion(name) {
    if (!name) return;
    const ok = await OWGlass.confirm({
      title: '恢复到版本「' + name + '」？',
      message: '当前正文会先被快照，之后仍可回滚。',
      okText: '恢复'
    });
    if (!ok) return;
    ST.busy = 'restore';
    busyMsg('恢复版本…');
    S.bridge.post('/pet/persona/restore', { id: ST.persona.cur, name: name }, 20000).then(function (j) {
      if (!j || !j.ok) { failMsg(j, '恢复失败'); return; }
      ST.persona.doc = null;
      ST.persona.draft = null;
      ST.persona.dirty = false;
      okMsg('已恢复版本 ' + name);
      S.bridge.get('/pet/persona', 15000).then(function (r) {
        if (r && r.ok) ST.persona.files = r.files || ST.persona.files;
      }).catch(function () { /* 列表稍后刷新 */ });
      loadDoc(ST.persona.cur);
      loadVersions(true);
    }).catch(function (e) { failMsg(null, (e && e.message) || '恢复失败'); });
  }
  function saveSkills() {
    const sk = ST.skills;
    if (!sk) { showMsg('bad', '技能清单未加载'); return; }
    const enabled = (sk.builtin || []).filter(function (b) { return b.enabled; }).map(function (b) { return b.id; });
    const qoder = (sk.qoder && Array.isArray(sk.qoder.selected)) ? sk.qoder.selected.slice(0) : [];
    const max = n((sk.qoder || {}).max || 8);
    if (qoder.length > max) { showMsg('bad', '参考技能最多选 ' + max + ' 个'); return; }
    ST.busy = 'saveSkills';
    busyMsg('保存技能设置…');
    S.bridge.put('/pet/skills', { enabled: enabled, qoder: qoder }, 20000).then(function (j) {
      if (!j || !j.ok) { failMsg(j, '保存失败'); return; }
      if (j.cfg) ST.cfg = j.cfg;
      okMsg('技能设置已保存');
      return refreshCore();
    }).catch(function (e) { failMsg(null, (e && e.message) || '保存失败'); });
  }
  function saveMemCfg() {
    const body = {};
    const els = root.querySelectorAll('[data-mc]');
    for (let i = 0; i < els.length; i++) {
      const k = els[i].dataset.mc;
      const val = String(els[i].value).trim();
      if (val === '') continue;
      const x = Number(val);
      if (!isFinite(x)) { showMsg('bad', '「' + k + '」须为数字'); return; }
      body[k] = x;
    }
    ST.busy = 'saveMemCfg';
    busyMsg('保存记忆策略…');
    S.bridge.put('/pet/config', { memory: body }, 20000).then(function (j) {
      if (!j || !j.ok) { failMsg(j, '保存失败'); return; }
      if (j.cfg) ST.cfg = j.cfg;
      okMsg('已保存记忆保留策略（下次复盘时按新策略裁剪）');
      return refreshCore();
    }).catch(function (e) { failMsg(null, (e && e.message) || '保存失败'); });
  }
  function addNote() {
    const title = v('noteTitle'), text = raw('noteText');
    if (!title && !text.trim()) { showMsg('bad', '标题与正文不能都为空'); return; }
    ST.busy = 'addNote';
    busyMsg('写入当日记忆…');
    S.bridge.post('/pet/memory/note', { title: title, text: text }, 20000).then(function (j) {
      if (!j || !j.ok) { failMsg(j, '写入失败'); return; }
      ST.mem.layer = 'daily';
      ST.mem.loaded = false;
      ST.mem.q = '';
      okMsg('已写入当日记忆');
      loadMemory();
    }).catch(function (e) { failMsg(null, (e && e.message) || '写入失败'); });
  }
  function addLong() {
    const key = v('newLongKey'), value = raw('newLongValue');
    const conf = num('newLongConf');
    if (!key || !value.trim()) { showMsg('bad', '长期记忆需要键名与内容'); return; }
    if (conf != null && (isNaN(conf) || conf < 0 || conf > 1)) { showMsg('bad', '置信度须在 0–1'); return; }
    ST.busy = 'addLong';
    busyMsg('写入长期记忆…');
    const body = { kind: v('newLongKind') || 'fact', key: key, value: value };
    if (conf != null) body.confidence = conf;
    S.bridge.post('/pet/memory/long', body, 20000).then(function (j) {
      if (!j || !j.ok) { failMsg(j, '写入失败'); return; }
      ST.mem.layer = 'long';
      ST.mem.loaded = false;
      ST.mem.q = '';
      okMsg('已写入长期记忆');
      loadMemory();
    }).catch(function (e) { failMsg(null, (e && e.message) || '写入失败'); });
  }
  function editLong(id) { ST.mem.edit = id; render(); }
  function saveLong(id) {
    const key = v('longKey'), value = raw('longValue');
    const conf = num('longConf');
    if (!id) return;
    if (!key || !value.trim()) { showMsg('bad', '键名与内容不能为空'); return; }
    if (conf != null && (isNaN(conf) || conf < 0 || conf > 1)) { showMsg('bad', '置信度须在 0–1'); return; }
    ST.busy = 'saveLong';
    busyMsg('保存长期记忆…');
    const body = { id: id, kind: v('longKind') || 'fact', key: key, value: value };
    if (conf != null) body.confidence = conf;
    S.bridge.put('/pet/memory/long', body, 20000).then(function (j) {
      if (!j || !j.ok) { failMsg(j, '保存失败'); return; }
      ST.mem.edit = null;
      ST.mem.loaded = false;
      okMsg('长期记忆已更新');
      loadMemory();
    }).catch(function (e) { failMsg(null, (e && e.message) || '保存失败'); });
  }
  function pinLong(id, on) {
    if (!id) return;
    ST.busy = 'pin';
    busyMsg(on ? '取消置顶…' : '置顶…');
    S.bridge.post('/pet/memory/pin', { id: id, pinned: !on }, 15000).then(function (j) {
      if (!j || !j.ok) { failMsg(j, '操作失败'); return; }
      ST.mem.loaded = false;
      okMsg(on ? '已取消置顶' : '已置顶');
      loadMemory();
    }).catch(function (e) { failMsg(null, (e && e.message) || '操作失败'); });
  }
  async function delMemory(layer, id) {
    if (!layer || !id) return;
    const ok = await OWGlass.confirm({
      title: '删除这条记忆？',
      message: '删除后不可恢复。',
      okText: '删除',
      tone: 'danger'
    });
    if (!ok) return;
    ST.busy = 'del';
    busyMsg('删除中…');
    S.bridge.del('/pet/memory/' + encodeURIComponent(layer) + '/' + encodeURIComponent(id), null, 15000).then(function (j) {
      if (!j || !j.ok) { failMsg(j, '删除失败'); return; }
      ST.mem.loaded = false;
      ST.mem.edit = null;
      okMsg('已删除');
      loadMemory();
    }).catch(function (e) { failMsg(null, (e && e.message) || '删除失败'); });
  }
  async function runEvolve() {
    const ok = await OWGlass.confirm({
      title: '立即复盘？',
      message: '会调用本机 QoderCLI，可能耗时数分钟；期间不会回落云端。',
      okText: '开始复盘'
    });
    if (!ok) return;
    if (ST.busy) return;
    ST.busy = 'evolve';
    busyMsg('复盘进行中…（最长约 3 分钟）');
    S.bridge.post('/pet/evolve/run', {}, 220000).then(function (j) {
      ST.busy = '';
      if (!j || !j.ok) { showMsg('bad', (j && j.note) || '复盘失败'); }
      else if (j.skipped) { showMsg('info', j.note || '本次复盘已跳过'); }
      else {
        const bits = [];
        if (j.summary) bits.push(j.summary);
        if (n(j.longs)) bits.push('长期记忆 +' + n(j.longs));
        if (n(j.proposals)) bits.push('提案 +' + n(j.proposals));
        showMsg('ok', '复盘完成' + (bits.length ? '：' + bits.join(' · ') : ''));
      }
      /* 复盘只新增记忆与待批提案，不改人设文件；人设编辑器里的草稿保持不动 */
      ST.mem.loaded = false;
      return refreshCore();
    }).catch(function (e) { ST.busy = ''; showMsg('bad', (e && e.message) || '复盘失败'); });
  }
  async function proposalAction(a, id) {
    if (!id) return;
    const tips = {
      applyProp: { title: '应用这条提案？', message: '人设会追加到对应文件，技能会立即改变开关；应用前会保存回滚快照。', okText: '应用' },
      dismissProp: { title: '忽略这条提案？', message: '之后不会自动再次提示（新的复盘仍可能产生新提案）。', okText: '忽略' },
      revertProp: { title: '回滚这条已应用的提案？', message: '将恢复应用前的版本 / 技能开关。', okText: '回滚', tone: 'danger' }
    };
    const t = tips[a] || { title: '继续？', message: '', okText: '继续' };
    const ok = await OWGlass.confirm(t);
    if (!ok) return;
    if ((a === 'applyProp' || a === 'revertProp') && ST.persona.dirty) {
      showMsg('bad', '人设页有未保存草稿：请先保存或丢弃后再应用 / 回滚提案，避免草稿覆盖结果。');
      return;
    }
    const urls = { applyProp: '/pet/evolve/apply', dismissProp: '/pet/evolve/dismiss', revertProp: '/pet/evolve/revert' };
    const labels = { applyProp: '应用提案…', dismissProp: '忽略提案…', revertProp: '回滚提案…' };
    ST.busy = a;
    busyMsg(labels[a]);
    S.bridge.post(urls[a], { id: id }, 25000).then(function (j) {
      if (!j || !j.ok) { failMsg(j, '操作失败'); return; }
      if (a === 'dismissProp') okMsg('已忽略提案');
      else if (a === 'revertProp') okMsg('已回滚提案');
      else okMsg('提案已应用' + (j.target ? '：' + (TARGET_T[j.target] || j.target) : ''));
      if (a !== 'dismissProp') {
        ST.persona.doc = null;
        ST.persona.draft = null;
        ST.persona.dirty = false;
        ST.persona.versions = [];
        ST.persona.showVers = false;
        ST.mem.loaded = false;
      }
      return refreshCore();
    }).catch(function (e) { failMsg(null, (e && e.message) || '操作失败'); });
  }
  function openAsk() {
    S.loadAsk().then(function (a) {
      if (a && a.open) a.open({ profile: 'pet' });
      else showMsg('bad', '问答模块未加载，请刷新后重试');
    }).catch(function () { showMsg('bad', '问答模块未加载，请刷新后重试'); });
  }

  /* ---------------- 事件 ---------------- */
  function onClick(e) {
    const layer = e.target.closest('[data-memlayer]');
    if (layer) {
      ST.mem.edit = null;
      ST.mem.layer = layer.dataset.memlayer;
      render();
      return;
    }
    const doc = e.target.closest('[data-doc]');
    if (doc) {
      loadDoc(doc.dataset.doc);
      return;
    }
    const b = e.target.closest('[data-a]');
    if (!b) return;
    e.preventDefault();
    const a = b.dataset.a;
    if (a === 'dismissMsg') { clearMsg(); return; }
    if (ST.busy) return;
    if (a === 'reload') { load(true); return; }
    if (a === 'openAsk') { openAsk(); return; }
    if (a === 'saveMain') { saveMain(); return; }
    if (a === 'saveVoice') { saveVoice(); return; }
    if (a === 'voiceTest') { voiceTest(); return; }
    if (a === 'saveEvolve') { saveEvolve(); return; }
    if (a === 'saveDoc') { saveDoc(); return; }
    if (a === 'fillDefault') { fillDefault(); return; }
    if (a === 'clearDoc') { clearDoc(); return; }
    if (a === 'loadVers') { loadVersions(); return; }
    if (a === 'restoreVer') { restoreVersion(b.dataset.name); return; }
    if (a === 'saveSkills') { saveSkills(); return; }
    if (a === 'saveMemCfg') { saveMemCfg(); return; }
    if (a === 'memClear') {
      ST.mem.q = '';
      const q = $('petMemQ'); if (q) q.value = '';
      ST.mem.loaded = false;
      loadMemory('');
      return;
    }
    if (a === 'memSearch') { loadMemory(v('petMemQ')); return; }
    if (a === 'memAddNote') { addNote(); return; }
    if (a === 'memAddLong') { addLong(); return; }
    if (a === 'longEdit') { editLong(b.dataset.id); return; }
    if (a === 'longCancel') { ST.mem.edit = null; render(); return; }
    if (a === 'longSave') { saveLong(b.dataset.id); return; }
    if (a === 'longPin') { pinLong(b.dataset.id, b.dataset.on === '1'); return; }
    if (a === 'memDel') { delMemory(b.dataset.layer, b.dataset.id); return; }
    if (a === 'evolveRun') { runEvolve(); return; }
    if (a === 'applyProp' || a === 'dismissProp' || a === 'revertProp') { proposalAction(a, b.dataset.id); return; }
  }
  function onChange(e) {
    const cb = e.target;
    if (cb.dataset && cb.dataset.skill) {
      const b = ((ST.skills && ST.skills.builtin) || []).filter(function (x) { return x.id === cb.dataset.skill; })[0];
      if (b) b.enabled = !!cb.checked;
      return;
    }
    if (cb.dataset && cb.dataset.qs) {
      const max = n(((ST.skills || {}).qoder || {}).max || 8);
      let boxes = Array.prototype.slice.call(root.querySelectorAll('[data-qs]')).filter(function (x) { return x.checked; });
      if (boxes.length > max) {
        cb.checked = false;
        boxes = Array.prototype.slice.call(root.querySelectorAll('[data-qs]')).filter(function (x) { return x.checked; });
        const m = $('petQMsg');
        if (m) { m.textContent = '最多选择 ' + max + ' 个参考技能'; m.style.color = '#b91c1c'; }
      } else {
        const m = $('petQMsg');
        if (m) {
          m.textContent = ((ST.skills || {}).qoder || {}).note || '参考技能只提供方法提示，不拥有工具权限。';
          m.style.color = '';
        }
      }
      if (ST.skills && ST.skills.qoder) ST.skills.qoder.selected = boxes.map(function (x) { return x.dataset.qs; });
      const c = $('petQCount');
      if (c) c.textContent = '已选 ' + boxes.length + ' / ' + max;
    }
  }
  function onInput(e) {
    const t = e.target;
    if (t.id === 'petDoc') {
      ST.persona.draft = t.value;
      ST.persona.dirty = true;
      const st = $('petDocState');
      if (st) { st.textContent = '有未保存改动'; st.style.color = '#b45309'; st.style.fontWeight = '700'; }
      return;
    }
    if (t.id === 'petQq') {
      const q = String(t.value || '').trim().toLowerCase();
      const rows = root.querySelectorAll('.pet-qitem');
      let match = 0;
      for (let i = 0; i < rows.length; i++) {
        const hit = !q || String(rows[i].dataset.q || '').indexOf(q) >= 0;
        rows[i].hidden = !hit;
        if (hit) match++;
      }
      const m = $('petQMsg');
      if (m && q) { m.textContent = '匹配 ' + match + ' 个参考技能'; m.style.color = ''; }
      else if (m && !q) { m.textContent = ((ST.skills || {}).qoder || {}).note || '参考技能只提供方法提示，不拥有工具权限。'; m.style.color = ''; }
    }
  }
  function onSubmit(e) {
    const f = e.target.closest ? e.target.closest('form[data-form="memsearch"]') : null;
    if (!f) return;
    e.preventDefault();
    if (ST.busy) return;
    loadMemory(v('petMemQ'));
  }
  function onHash() {
    const t = hashTab();
    if (t && ST.tabs) ST.tabs.set(t);
  }

  /* ---------------- 启动 ---------------- */
  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  root.addEventListener('input', onInput);
  root.addEventListener('submit', onSubmit);
  window.addEventListener('hashchange', onHash);

  S.boot(function () {
    render();
    load();
  });
})();
