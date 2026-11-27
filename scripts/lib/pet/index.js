'use strict';
/*
 * Open Workbench · 小橙个人助手服务（桥内单例）
 *
 * 组成：人设（persona.js）＋ 技能（skills.js）＋ 分层记忆（memory.js + store.js）＋ 每日进化（evolve.js）。
 * 对外两条面：
 *   ① handle(ctx) —— /pet/* 路由（页面读写人设、技能、记忆、提案、配置）；
 *   ② contextFor(q) / recordTurn() —— 供 /ask/chat 的小橙模式注入背景与留痕。
 * 常驻 worker：每 5 分钟检查一次「今天到点且还没复盘」，到点调一次本机引擎；
 *   OW_PET_EVOLVE=off 或 config.pet.enabled=false 时整轮早退。
 * 红线：全部数据在 OW_HOME/pet（0600）；接口只回标题/摘要/计数，不回显模型提示词；
 *   本机引擎缺失时复盘失败但不回落云端；页面写入一律走 config.sanitize 白名单。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const config = require('../config');
const store = require('./store');
const persona = require('./persona');
const memory = require('./memory');
const skills = require('./skills');
const evolve = require('./evolve');
const voice = require('./voice');

const DEFAULT_ROOT = path.join(__dirname, '..', '..', '..');
const INTERVAL_MS = 5 * 60 * 1000;
const START_DELAY_MS = 30 * 1000;
const CONTEXT_MAX = 12000;

function tilde(p) {
  const h = os.homedir();
  return String(p || '').indexOf(h) === 0 ? '~' + String(p).slice(h.length) : String(p || '');
}
function clean(v, max) {
  return String(v == null ? '' : v).replace(/\0/g, '').trim().slice(0, max);
}
function petCfgOf(cfg) { return (cfg || config.load()).pet || {}; }
function nameOf(petCfg) { return clean(petCfg.name, 20) || '小橙'; }
function hourGreeting(address) {
  const h = new Date().getHours();
  const base = h < 6 ? '夜深了' : h < 12 ? '早上好' : h < 18 ? '下午好' : '晚上好';
  return base + (address ? '，' + address : '');
}
function suggestionList(petCfg) {
  const scopes = skills.allowedScopes(petCfg);
  const has = id => scopes.indexOf(id) >= 0;
  const out = [];
  if (has('work') || has('customers')) out.push('总结一下我今天的工作重点');
  if (has('customers')) out.push('我最近在跟进哪些客户？');
  if (has('okr')) out.push('我的 OKR 最近有什么进展？');
  if (skills.on(petCfg, 'memory')) {
    out.push('帮我回忆一下上次和小橙聊了什么');
    out.push('你记得我偏好的工作方式吗？');
  }
  if (!out.length) out.push('小橙现在能帮我做什么？');
  return out.slice(0, 3);
}

function create(opts) {
  const o = opts || {};
  const root = o.root || DEFAULT_ROOT;
  const cfgFn = o.cfg || (() => config.load());
  const busyFn = o.busyFn || (() => false);
  const saveFn = o.save || (patch => config.save(patch));
  const state = {
    startedAt: null, lastAt: null, lastResult: null, lastError: null,
    running: false, timer: null, enabled: false
  };

  function petCfg() { return petCfgOf(cfgFn()); }
  function storage() {
    const dir = path.join(config.home(), 'pet');
    return { dir: tilde(dir), db: tilde(store.dbFile()), persona: tilde(persona.dir()), versions: tilde(persona.versionsDir()) };
  }

  /* ---------------- 上下文组装（供 ask 小橙模式） ---------------- */
  function contextFor(q, extra) {
    const pc = petCfg();
    if (pc.enabled === false || String(process.env.OW_PET || '').toLowerCase() === 'off') return '';
    const blocks = [persona.compose(pc)];
    const mem = memory.contextFor(q, pc, extra || {});
    if (mem.text) blocks.push(mem.text);
    const sk = skills.contextOf(pc);
    if (sk) blocks.push('【可用能力】\n' + sk);
    let text = blocks.filter(Boolean).join('\n\n');
    if (text.length > CONTEXT_MAX) text = text.slice(0, CONTEXT_MAX) + '\n…（小橙上下文按 ' + CONTEXT_MAX + ' 字截断）';
    return text;
  }
  function recordTurn(rec) {
    const pc = petCfg();
    if (pc.enabled === false) return null;
    return memory.recordTurn(rec, pc);
  }
  function allowedScopes() {
    const pc = petCfg();
    return pc.enabled === false ? [] : skills.allowedScopes(pc);
  }
  function meta() {
    const pc = petCfg();
    const stats = store.stats();
    const eng = (function () { try { return require('../ai').engines(); } catch (e) { return { qodercli: null }; } })();
    return {
      ok: true,
      profile: 'pet',
      name: nameOf(pc),
      ownerName: clean(pc.ownerName, 40),
      address: clean(pc.address, 20),
      greeting: hourGreeting(clean(pc.address, 20)),
      enabled: pc.enabled !== false,
      engine: { local: !!eng.qodercli, ready: !!eng.qodercli, name: eng.qodercli ? 'QoderCLI' : '' },
      capture: memory.captureOn(pc),
      skills: skills.enabledOf(pc).map(id => (skills.BUILTIN_MAP.get(id) || {}).name).filter(Boolean),
      scopes: skills.allowedScopes(pc),
      memory: { long: stats.long, short: stats.short, today: stats.dailyToday },
      suggestions: suggestionList(pc)
    };
  }
  function overview() {
    const pc = petCfg();
    const stats = store.stats();
    let engine = { qodercli: null };
    try { engine = require('../ai').engines(); } catch (e) { /* 引擎探测失败不阻塞页面 */ }
    return {
      ok: true,
      name: nameOf(pc),
      enabled: pc.enabled !== false,
      ownerName: clean(pc.ownerName, 40),
      address: clean(pc.address, 20),
      greeting: hourGreeting(clean(pc.address, 20)),
      chatCapture: memory.captureOn(pc),
      voice: voice.status(),
      engine: { local: !!engine.qodercli, ready: !!engine.qodercli, name: engine.qodercli ? 'QoderCLI' : '', note: engine.qodercli ? '' : '未找到 QoderCLI：小橙可检索资料，但不能生成回答与每日复盘' },
      stats: stats,
      memory: { cfg: memory.cfgOf(pc), storage: storage() },
      persona: persona.list(),
      skills: skills.view(cfgFn()),
      evolve: evolve.view(pc),
      worker: worker.state(),
      privacy: '人设、技能、记忆与进化日志都只存本机 OW_HOME/pet（0600）；回答只走本机 QoderCLI，不回落云端；勾选「知识库」检索时查询词会发往已配置来源。'
    };
  }

  /* ---------------- 配置 ---------------- */
  const NUM_RANGES = {
    dailyKeepDays: [1, 365], shortKeepDays: [1, 365], journalKeepDays: [7, 730],
    dailyMax: [50, 20000], shortMax: [10, 5000], longMax: [20, 5000],
    maxContextDaily: [0, 20], maxContextShort: [0, 20], maxContextLong: [0, 20],
    maxChars: [1000, 20000]
  };
  function configView() {
    const pc = petCfg();
    const m = memory.cfgOf(pc);
    return {
      ok: true,
      cfg: {
        enabled: pc.enabled !== false,
        name: nameOf(pc), ownerName: clean(pc.ownerName, 40), address: clean(pc.address, 20),
        chatCapture: memory.captureOn(pc),
        evolve: {
          enabled: ((pc.evolve || {}).enabled !== false),
          at: clean((pc.evolve || {}).at, 5) || '22:30',
          autoPersona: (pc.evolve || {}).autoPersona === true,
          autoSkills: (pc.evolve || {}).autoSkills === true
        },
        memory: m,
        skills: { enabled: skills.enabledOf(pc), qoder: skills.qoderOf(pc) },
        voice: {
          enabled: ((pc.voice || {}).enabled !== false),
          autoTts: ((pc.voice || {}).autoTts !== false),
          ttsVoice: clean((pc.voice || {}).ttsVoice, 40) || 'Cherry',
          asrModel: clean((pc.voice || {}).asrModel, 40) || 'qwen3-asr-flash',
          ttsModel: clean((pc.voice || {}).ttsModel, 40) || 'qwen3-tts-flash'
        }
      },
      storage: storage()
    };
  }
  function saveConfig(patch) {
    const p = patch && typeof patch === 'object' ? patch : {};
    const out = {};
    if (typeof p.enabled === 'boolean') out.enabled = p.enabled;
    if (p.name != null) {
      const v = clean(p.name, 20);
      if (!v) return { ok: false, note: '名字不能为空' };
      out.name = v;
    }
    if (p.ownerName != null) out.ownerName = clean(p.ownerName, 40);
    if (p.address != null) out.address = clean(p.address, 20);
    if (typeof p.chatCapture === 'boolean') out.chatCapture = p.chatCapture;
    if (p.evolve && typeof p.evolve === 'object') {
      const e = p.evolve, eo = {};
      if (typeof e.enabled === 'boolean') eo.enabled = e.enabled;
      if (e.at != null) {
        if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(e.at).trim())) return { ok: false, note: '复盘时间格式应为 HH:MM' };
        eo.at = String(e.at).trim();
      }
      if (typeof e.autoPersona === 'boolean') eo.autoPersona = e.autoPersona;
      if (typeof e.autoSkills === 'boolean') eo.autoSkills = e.autoSkills;
      out.evolve = eo;
    }
    if (p.memory && typeof p.memory === 'object') {
      const m = p.memory, mo = {};
      for (const [k, range] of Object.entries(NUM_RANGES)) {
        if (m[k] == null || m[k] === '') continue;
        const n = Number(m[k]);
        if (!isFinite(n)) return { ok: false, note: k + ' 须为数字' };
        mo[k] = Math.min(Math.max(Math.round(n), range[0]), range[1]);
      }
      if (m.minConfidence != null && m.minConfidence !== '') {
        const n = Number(m.minConfidence);
        if (!isFinite(n) || n < 0 || n > 1) return { ok: false, note: 'minConfidence 须在 0–1' };
        mo.minConfidence = Math.round(n * 100) / 100;
      }
      out.memory = mo;
    }
    if (p.skills && typeof p.skills === 'object') {
      const s = p.skills, so = {};
      if (s.enabled != null) {
        if (!Array.isArray(s.enabled)) return { ok: false, note: 'skills.enabled 须为数组' };
        so.enabled = skills.ids(s.enabled);
      }
      if (s.qoder != null) {
        if (!Array.isArray(s.qoder)) return { ok: false, note: 'skills.qoder 须为数组' };
        so.qoder = s.qoder.slice(0, skills.QODER_MAX)
          .map(x => clean(x, 80)).filter(x => /^[\w@.:\u4e00-\u9fa5 -]{1,80}$/.test(x));
      }
      out.skills = so;
    }
    if (p.voice && typeof p.voice === 'object') {
      const w = p.voice, wo = {};
      if (typeof w.enabled === 'boolean') wo.enabled = w.enabled;
      if (typeof w.autoTts === 'boolean') wo.autoTts = w.autoTts;
      if (w.ttsVoice != null && String(w.ttsVoice).trim() !== '') wo.ttsVoice = String(w.ttsVoice).trim().slice(0, 40);
      out.voice = wo; /* 模型枚举与音色正则由 config.sanitize 二次白名单 */
    }
    try {
      saveFn({ pet: out });
      skills.resetCache();
      return Object.assign({ ok: true }, configView());
    } catch (e) {
      return { ok: false, note: '保存失败：' + clean(e && e.message, 200) };
    }
  }

  /* ---------------- worker ---------------- */
  function envOff() { return String(process.env.OW_PET_EVOLVE || '').toLowerCase() === 'off'; }
  function minsOf(hhmm) {
    const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm || ''));
    return m ? Number(m[1]) * 60 + Number(m[2]) : 22 * 60 + 30;
  }
  function dueNow() {
    const pc = petCfg();
    if (pc.enabled === false || (pc.evolve || {}).enabled === false) return false;
    const now = new Date();
    const cur = now.getHours() * 60 + now.getMinutes();
    return cur >= minsOf((pc.evolve || {}).at);
  }
  async function runNow(extra) {
    if (state.running) return { ok: false, note: '复盘正在进行中' };
    state.running = true;
    state.lastAt = Date.now();
    try {
      const r = await evolve.run(Object.assign({ cfg: cfgFn(), save: saveFn, force: true }, extra || {}));
      state.lastResult = { at: Date.now(), ok: !!r.ok, skipped: !!r.skipped, note: r.note || '', day: r.day, summary: r.summary || '', longs: r.longs || 0, proposals: r.proposals || 0 };
      state.lastError = r.ok ? null : (r.note || '复盘失败');
      return r;
    } catch (e) {
      state.lastError = clean(e && e.message, 300);
      return { ok: false, note: state.lastError };
    } finally {
      state.running = false;
    }
  }
  async function tick() {
    if (state.running || envOff()) return;
    if (!dueNow()) return;
    const day = store.dayOf();
    if (store.kvGet('evolve.done:' + day)) return;
    if (Number(store.kvGet('evolve.attempt:' + day) || 0) >= 3) return;
    if (busyFn()) return;
    try {
      const r = await evolve.run({ cfg: cfgFn(), save: saveFn, force: false });
      state.lastAt = Date.now();
      state.lastResult = { at: Date.now(), ok: !!r.ok, skipped: !!r.skipped, note: r.note || '', day: r.day, summary: r.summary || '', longs: r.longs || 0, proposals: r.proposals || 0 };
      if (!r.ok) state.lastError = r.note || '复盘失败';
      else state.lastError = null;
    } catch (e) {
      state.lastError = clean(e && e.message, 300);
    }
  }
  const worker = {
    start() {
      if (state.timer || envOff()) return false;
      state.startedAt = Date.now();
      state.enabled = true;
      const first = setTimeout(function () { tick(); }, START_DELAY_MS);
      if (first.unref) first.unref();
      state.timer = setInterval(function () { tick(); }, INTERVAL_MS);
      if (state.timer.unref) state.timer.unref();
      return true;
    },
    stop() {
      if (state.timer) { clearInterval(state.timer); state.timer = null; }
      state.enabled = false;
      return true;
    },
    state() {
      const pc = petCfg();
      const day = store.dayOf();
      const done = store.kvGet('evolve.done:' + day);
      return {
        enabled: state.enabled && !envOff() && pc.enabled !== false && (pc.evolve || {}).enabled !== false,
        envOff: envOff(),
        at: clean((pc.evolve || {}).at, 5) || '22:30',
        cadenceMs: INTERVAL_MS,
        running: state.running,
        startedAt: state.startedAt,
        lastAt: state.lastAt,
        lastResult: state.lastResult,
        lastError: state.lastError,
        today: { day: day, done: !!done, result: done || null, attempts: Number(store.kvGet('evolve.attempt:' + day) || 0) },
        proposalsPending: store.stats().proposalsPending
      };
    },
    runNow
  };

  /* ---------------- 记忆视图 / 编辑 ---------------- */
  function memoryView(q) {
    const pc = petCfg();
    const c = memory.cfgOf(pc);
    const day = store.dayOf();
    return {
      ok: true,
      cfg: c,
      stats: store.stats(),
      capture: memory.captureOn(pc),
      day: day,
      long: store.listLong({ limit: 300, q: q || undefined }),
      short: store.listShort({ limit: 100, q: q || undefined }),
      daily: store.listDaily({ limit: 100, q: q || undefined }),
      journal: store.listJournal({ limit: 30 })
    };
  }
  function addNote(body) {
    const title = clean(body && body.title, 80);
    const text = String((body && (body.text || body.body)) || '').replace(/\0/g, '').slice(0, 4000);
    if (!title && !text.trim()) return { ok: false, note: '标题与正文不能都为空' };
    const row = memory.addNote(title, text);
    return row ? { ok: true, row: row } : { ok: false, note: '笔记未写入' };
  }
  function addLong(body) {
    const b = body || {};
    const row = memory.addLongManual({
      kind: clean(b.kind, 30) || 'fact',
      key: clean(b.key || b.title, 120),
      value: String(b.value || b.text || '').replace(/\0/g, '').slice(0, 2000),
      confidence: b.confidence
    });
    return row ? { ok: true, row: row } : { ok: false, note: '需要键名与内容' };
  }
  function editLong(body) {
    const b = body || {};
    const row = store.updateLong(b.id, { key: b.key, value: b.value, kind: b.kind, pinned: b.pinned, confidence: b.confidence });
    return row ? { ok: true, row: row } : { ok: false, note: '长期记忆不存在或内容为空' };
  }
  function pinLong(body) {
    const b = body || {};
    const row = store.updateLong(b.id, { pinned: b.pinned !== false });
    return row ? { ok: true, row: row } : { ok: false, note: '长期记忆不存在' };
  }
  function searchMemory(q, opts) {
    const query = clean(q, 200);
    if (!query) return { ok: true, hits: [] };
    return { ok: true, q: query, hits: memory.search(query, opts || { limit: 30 }) };
  }

  /* ---------------- 路由 ---------------- */
  function fail(send, code, note) { send(code, { ok: false, note: clean(note, 300) }); }
  async function handle(ctx) {
    const { m, url, body, send, redact } = ctx;
    if (!url.startsWith('/pet/')) return false;
    const safe = v => (redact ? redact(String(v == null ? '' : v)).slice(0, 300) : clean(v, 300));
    const u = ctx.u;
    try {
      if (m === 'GET' && url === '/pet/meta') { send(200, meta()); return true; }
      if (m === 'GET' && url === '/pet/overview') { send(200, overview()); return true; }
      if (m === 'GET' && url === '/pet/config') { send(200, configView()); return true; }
      if (m === 'PUT' && url === '/pet/config') {
        const r = saveConfig(body);
        send(r.ok ? 200 : 400, r);
        return true;
      }
      if (m === 'GET' && url === '/pet/persona') {
        send(200, { ok: true, files: persona.list(), dir: tilde(persona.dir()) });
        return true;
      }
      if (m === 'GET' && url === '/pet/persona/doc') {
        const doc = persona.readDoc(u.searchParams.get('id') || '');
        if (!doc) return fail(send, 404, '未知人设文件');
        send(200, doc);
        return true;
      }
      if (m === 'PUT' && url === '/pet/persona/doc') {
        const r = persona.writeDoc(body && body.id, body && body.text);
        send(r.ok ? 200 : 400, r);
        return true;
      }
      if (m === 'GET' && url === '/pet/persona/versions') {
        send(200, { ok: true, versions: persona.versions(u.searchParams.get('id') || '') });
        return true;
      }
      if (m === 'POST' && url === '/pet/persona/restore') {
        const r = persona.restore(body && body.id, body && body.name);
        send(r.ok ? 200 : 400, r);
        return true;
      }
      if (m === 'GET' && url === '/pet/skills') { send(200, skills.view(cfgFn())); return true; }
      if (m === 'PUT' && url === '/pet/skills') {
        const r = saveConfig({ skills: body || {} });
        send(r.ok ? 200 : 400, r);
        return true;
      }
      if (m === 'GET' && url === '/pet/memory') { send(200, memoryView(u.searchParams.get('q') || '')); return true; }
      if (m === 'GET' && url === '/pet/memory/search') {
        const layers = (u.searchParams.get('layers') || '').split(',').filter(Boolean);
        send(200, searchMemory(u.searchParams.get('q') || '', { layers: layers, limit: 30 }));
        return true;
      }
      if (m === 'POST' && url === '/pet/memory/note') {
        const r = addNote(body);
        send(r.ok ? 200 : 400, r);
        return true;
      }
      if (m === 'POST' && url === '/pet/memory/long') {
        const r = addLong(body);
        send(r.ok ? 200 : 400, r);
        return true;
      }
      if (m === 'PUT' && url === '/pet/memory/long') {
        const r = editLong(body);
        send(r.ok ? 200 : 400, r);
        return true;
      }
      if (m === 'POST' && url === '/pet/memory/pin') {
        const r = pinLong(body);
        send(r.ok ? 200 : 400, r);
        return true;
      }
      const del = /^\/pet\/memory\/(daily|short|long|proposal)\/([a-f0-9]{24})$/.exec(url);
      if (m === 'DELETE' && del) {
        const ok = store.remove(del[1], del[2]);
        send(ok ? 200 : 404, ok ? { ok: true } : { ok: false, note: '记录不存在' });
        return true;
      }
      if (m === 'GET' && url === '/pet/evolve') { send(200, Object.assign({ ok: true }, evolve.view(petCfg()), { worker: worker.state() })); return true; }
      if (m === 'POST' && url === '/pet/evolve/run') {
        const r = await runNow({ force: true });
        send(200, Object.assign({ ok: !!r.ok, note: r.note || '' }, r));
        return true;
      }
      if (m === 'POST' && url === '/pet/evolve/apply') {
        const r = evolve.applyProposal(body && body.id, petCfg(), { cfg: cfgFn, save: saveFn });
        send(r.ok ? 200 : 400, r);
        return true;
      }
      if (m === 'POST' && url === '/pet/evolve/revert') {
        const r = evolve.revertProposal(body && body.id, { cfg: cfgFn, save: saveFn });
        send(r.ok ? 200 : 400, r);
        return true;
      }
      if (m === 'POST' && url === '/pet/evolve/dismiss') {
        const r = evolve.dismissProposal(body && body.id);
        send(r.ok ? 200 : 400, r);
        return true;
      }
      if (m === 'GET' && url === '/pet/voice/status') { send(200, voice.status()); return true; }
      if (m === 'POST' && url === '/pet/voice/tts') {
        const r = await voice.tts(body);
        send(r.code, r.obj);
        return true;
      }
      if (m === 'GET' && url === '/pet/context') {
        const q = u.searchParams.get('q') || '';
        const text = contextFor(q);
        send(200, { ok: true, q: q.slice(0, 200), text: text, chars: text.length });
        return true;
      }
      return false;
    } catch (e) {
      fail(send, 500, (e && e.message) || e);
      return true;
    }
  }

  return {
    root, store, persona, memory, skills, evolve, voice, worker,
    petCfg, meta, overview, contextFor, recordTurn, allowedScopes,
    configView, saveConfig, memoryView, searchMemory, addNote, addLong, editLong, pinLong,
    voiceStatus: () => voice.status(),
    voiceAsrUpload: (req, u, send) => voice.asrUpload(req, u, send),
    applyProposal: (id) => evolve.applyProposal(id, petCfg(), { cfg: cfgFn, save: saveFn }),
    revertProposal: (id) => evolve.revertProposal(id, { cfg: cfgFn, save: saveFn }),
    dismissProposal: (id) => evolve.dismissProposal(id),
    runEvolve: runNow,
    start: worker.start, stop: worker.stop,
    handle
  };
}

module.exports = { create, DEFAULT_ROOT, INTERVAL_MS };
