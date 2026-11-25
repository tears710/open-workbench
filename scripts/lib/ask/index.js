'use strict';
/*
 * Open Workbench · 工作台问答（/ask/*）
 *
 * GET  /ask/meta  范围清单 + 本机引擎状态 + 隐私口径
 * POST /ask/chat  { q, scopes[], history[{role,text}], attachments[{id}] } -> 检索 + 本地 AI 回答 + 引用
 * POST /ask/stream 同 /ask/chat 入参，SSE 逐帧推过程与回答（首帧 <0.1s，不再整轮缓冲）：
 *   stage（判型/检索/知识库/引擎）· citations（本机检索先出预览，正式检索覆盖）· type（判型徽章+路由）
 *   · context（注入了哪几层人设/记忆，只报名称与字数）· engine/thinking/tool/text（QoderCLI 分段）· done/error
 * POST /ask/upload?name=<文件名>  原始字节上传附件（JSON 体上限 256KB，大文件必须走这条）
 *
 * 隐私：回答只走 QoderCLI（ai.ask localOnly:true），工作台数据不出本机；
 *   唯一可能的出网是「知识库」范围本身——查询词会发给已配置的来源（含钉钉/百炼云通道），
 *   UI 在勾选该范围时必须明示。无本地引擎时退化为引用列表，不回落云端模型。
 *   附件只存 OW_HOME/ask-attachments（0600，24h 清理），随问题以 --attachment 交给 QoderCLI。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');
const ai = require('../ai');
const prompts = require('../prompts');
const persona = require('../persona');
const classify = require('./classify');
const retrieval = require('./retrieval');

const MAX_Q = 1000;
const MAX_HISTORY = 12;
const MAX_HISTORY_CHARS = 12000;
const AI_TIMEOUT = 150000;
const MAX_ANSWER = 8000;
const DEFAULT_ROOT = path.join(__dirname, '..', '..', '..');
const MAX_ATTACHMENTS = 6;
const MAX_ATTACH_BYTES = 20 * 1024 * 1024;
const MAX_ATTACH_TOTAL = 60 * 1024 * 1024;
const ATTACH_TTL = 24 * 60 * 60 * 1000;
const ATTACH_ID_RE = /^[a-f0-9]{24}$/;
const ATTACH_IMAGE_EXT = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'];
const ATTACH_EXT = ATTACH_IMAGE_EXT.concat([
  'pdf', 'txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'log', 'xml', 'yaml', 'yml',
  'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx'
]);

function cleanText(v, max) {
  return String(v == null ? '' : v).replace(/\0/g, '').trim().slice(0, max);
}
function cleanFileName(v) {
  const base = String(v == null ? '' : v).replace(/\\/g, '/').split('/').pop()
    .replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return (base || '附件').slice(0, 140);
}
function attachExt(name) {
  const m = /\.([a-z0-9]{1,8})$/i.exec(String(name || ''));
  return m ? m[1].toLowerCase() : '';
}
function attachKind(ext) {
  return ATTACH_IMAGE_EXT.indexOf(ext) >= 0 ? 'image' : 'file';
}
function attachMime(ext, given) {
  const ct = String(given || '').split(';')[0].trim().toLowerCase();
  if (/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(ct)) return ct;
  const map = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp',
    pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  };
  return map[ext] || 'application/octet-stream';
}
function attachDir() {
  return path.join(config.paths().home, 'ask-attachments');
}
function unlinkQuiet(p) {
  try { fs.unlinkSync(p); } catch (e) { /* 已不存在 */ }
}
/* 到期清理与上传同路径执行：只在写新附件时扫一遍，避免常驻定时器 */
function pruneAttachments(dir) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch (e) { return; }
  const cutoff = Date.now() - ATTACH_TTL;
  for (const n of names) {
    const p = path.join(dir, n);
    try { if (fs.statSync(p).mtimeMs < cutoff) unlinkQuiet(p); } catch (e) { /* 并发删除忽略 */ }
  }
}
function publicAttachment(meta) {
  return { id: meta.id, name: meta.name, size: meta.size, mime: meta.mime, kind: meta.kind };
}
function saveAttachment(buffer, name, mime) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw Object.assign(new Error('附件为空'), { status: 400 });
  if (buffer.length > MAX_ATTACH_BYTES) throw Object.assign(new Error('单个附件超过 20MB'), { status: 413 });
  const display = cleanFileName(name);
  const ext = attachExt(display);
  if (!ext || ATTACH_EXT.indexOf(ext) < 0) {
    throw Object.assign(new Error('不支持的文件类型' + (ext ? '：.' + ext : '') + '（支持图片、PDF、Office、文本类）'), { status: 400 });
  }
  const dir = attachDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  pruneAttachments(dir);
  const id = crypto.randomBytes(12).toString('hex');
  const file = path.join(dir, id + '.' + ext);
  const sidecar = path.join(dir, id + '.json');
  const meta = {
    id, name: display, ext, mime: attachMime(ext, mime), size: buffer.length,
    kind: attachKind(ext), at: Date.now(), file: path.basename(file)
  };
  fs.writeFileSync(file, buffer, { mode: 0o600 });
  try { fs.writeFileSync(sidecar, JSON.stringify(meta), { mode: 0o600 }); }
  catch (e) { unlinkQuiet(file); throw e; }
  return publicAttachment(meta);
}
function readAttachment(id) {
  const key = String(id == null ? '' : id);
  if (!ATTACH_ID_RE.test(key)) return null;
  const dir = attachDir();
  let meta = null;
  try { meta = JSON.parse(fs.readFileSync(path.join(dir, key + '.json'), 'utf8')); } catch (e) { return null; }
  if (!meta || meta.id !== key || !ATTACH_ID_RE.test(String(meta.id))) return null;
  const file = path.join(dir, path.basename(String(meta.file || '')));
  if (!fs.existsSync(file)) return null;
  return { meta, file };
}
function pickAttachments(raw) {
  if (raw == null) return { items: [] };
  if (!Array.isArray(raw)) return { items: [], note: '附件参数不合法' };
  const ids = [];
  for (const x of raw) {
    const id = typeof x === 'string' ? x : (x && x.id);
    if (id && ids.indexOf(String(id)) < 0) ids.push(String(id));
  }
  if (ids.length > MAX_ATTACHMENTS) return { items: [], note: '单次最多 ' + MAX_ATTACHMENTS + ' 个附件' };
  const items = [];
  let total = 0;
  for (const id of ids) {
    const hit = readAttachment(id);
    if (!hit) return { items: [], note: '附件已过期或不存在，请重新上传' };
    total += hit.meta.size;
    if (total > MAX_ATTACH_TOTAL) return { items: [], note: '附件总大小超过 ' + Math.round(MAX_ATTACH_TOTAL / 1024 / 1024) + 'MB' };
    items.push(hit);
  }
  return { items };
}
function readRaw(req, limit) {
  return new Promise(function (resolve, reject) {
    let size = 0, done = false;
    const chunks = [];
    function fail(e) { if (done) return; done = true; reject(e); try { req.destroy(); } catch (x) { /* 已断 */ } }
    req.on('data', function (c) {
      if (done) return;
      size += c.length;
      if (size > limit) return fail(Object.assign(new Error('附件超过 ' + Math.round(limit / 1024 / 1024) + 'MB'), { status: 413 }));
      chunks.push(c);
    });
    req.on('end', function () { if (!done) { done = true; resolve(Buffer.concat(chunks)); } });
    req.on('error', fail);
  });
}
function cleanHistory(raw) {
  const src = Array.isArray(raw) ? raw.slice(-MAX_HISTORY) : [];
  const out = [];
  let total = 0;
  for (let i = src.length - 1; i >= 0; i--) {
    const m = src[i];
    if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.text !== 'string') continue;
    const text = cleanText(m.text, 2000);
    if (!text) continue;
    if (total + text.length > MAX_HISTORY_CHARS) break;
    total += text.length;
    out.unshift({ role: m.role, text });
  }
  return out;
}
function historyText(history) {
  const list = Array.isArray(history) ? history.slice(-6) : [];
  return list.map(m => (m.role === 'user' ? '用户：' : '助手：') + cleanText(m.text, 500).replace(/\s+/g, ' ')).join('\n');
}
function scopeLine(scopes) {
  return scopes.map(id => {
    const s = retrieval.SCOPE_MAP.get(id);
    return s ? s.label : id;
  }).join('、');
}
function dataBlock(citations) {
  return citations.map(c => '[' + c.n + '] 【' + c.scopeLabel + '】' + c.title + '\n' + c.snippet).join('\n\n');
}
function emptyAnswer(scopes) {
  return '当前筛选范围（' + scopeLine(scopes) + '）内没有检索到与问题相关的资料。可以换个关键词，或扩大筛选范围后再试。';
}
function fallbackAnswer(citations, note, attachments) {
  const head = '本地 AI 引擎未就绪（' + (note || '未找到 QoderCLI') + '），先把检索到的资料列在这里：';
  const body = citations.length ? citations.slice(0, 8).map(function (c) {
    return '- ' + c.title + '（' + c.scopeLabel + '）' + (c.snippet ? '：' + c.snippet.slice(0, 90) : '');
  }).join('\n') : '（本次范围内没有检索到资料）';
  const atts = Array.isArray(attachments) ? attachments : [];
  const attLine = atts.length
    ? '\n\n已收到附件：' + atts.map(function (a) { return a.name; }).join('、') + '（需要本地 AI 引擎才能解读内容）'
    : '';
  return head + '\n\n' + body + attLine + '\n\n配置好 QoderCLI 后可直接获得带引用的归纳回答。';
}
/* ---------------- 判型视图（2026-10-25）：问题类型徽章 + 提示词侧重行 ----------------
 * badge 进应答（前端渲染徽章），typeLine 进提示词【问题类型】；misc 不注入侧重（全范围照旧）。 */
const TONES = ['自动', '正式', '平实', '简短'];
const DRAFT_MAX_CHARS = 400;
function badgeOf(cls) {
  if (!cls) return null;
  /* primary/secondary 一并出：前端把范围 id 映射为标签，展示「主范围深取」提示 */
  return {
    id: cls.type, label: cls.label, by: cls.by,
    confidence: cls.confidence == null ? null : cls.confidence,
    primary: Array.isArray(cls.primary) ? cls.primary.slice() : [],
    secondary: Array.isArray(cls.secondary) ? cls.secondary.slice() : []
  };
}
function typeLineOf(cls) {
  if (!cls || cls.type === classify.MISC || !cls.answerGuide) return '';
  return cls.label + '；侧重：' + cls.answerGuide;
}

function metaView(deps, opts) {
  const e = ai.engines();
  let clsEngine = { ready: false, note: '' };
  try { clsEngine = classify.engine({}); } catch (e2) { /* 保持缺省 */ }
  const base = {
    ok: true,
    scopes: retrieval.meta(),
    engine: { local: !!e.qodercli, ready: !!e.qodercli, name: e.qodercli ? 'QoderCLI' : '', cloud: false },
    classifyEngine: { ready: !!clsEngine.ready, model: clsEngine.model || '', note: clsEngine.note || '' },
    limits: {
      q: MAX_Q, history: MAX_HISTORY, perScope: 5,
      attachments: MAX_ATTACHMENTS, attachmentBytes: MAX_ATTACH_BYTES, attachmentTotalBytes: MAX_ATTACH_TOTAL
    },
    privacy: {
      localOnly: true,
      note: '回答只在本机生成；附件只暂存本机临时目录（24 小时清理），随问题交给 QoderCLI 处理，不写入工作台快照；勾选「知识库」时查询词会发送到已配置的知识库来源（钉钉 / 百炼为云通道），其余范围只读本机快照。'
        + (clsEngine.ready
          ? '问句会经百炼决策模型判型（问题文本截断 300 字、附已识别的客户/人名），用于选对数据范围；设置页或 OW_ASK_CLASSIFY=off 关闭后仅本地规则判型。'
          : '')
    }
  };
  /* 小橙模式：范围收窄到已启用技能允许的检索源；人设/记忆/技能摘要由 pet 服务给。
   * 这里只回计数与名称，不回记忆正文。 */
  if (opts && opts.pet && deps && deps.pet) {
    const m = deps.pet.meta();
    if (!m.enabled) return Object.assign(base, { ok: false, note: '小橙未启用' });
    const allowed = new Set(m.scopes || []);
    return Object.assign(base, {
      profile: 'pet',
      scopes: retrieval.meta().filter(s => allowed.has(s.id)),
      pet: m,
      privacy: {
        localOnly: true,
        note: '小橙的回答只在本机生成，人设、记忆与进化日志只存本机 OW_HOME；对话摘要会写进当天记忆（可在小橙页关闭）。附件暂存本机临时目录（24 小时清理）。勾选「知识库」时查询词会发往已配置来源。'
      }
    });
  }
  return base;
}

/* ---------------- 问答编排（/ask/chat 与 /ask/stream 共用一套） ----------------
 * 唯一分叉是 emit：非流式给 NOOP，流式把它接到 SSE 帧（见 create().stream）。
 * 顺序按「先出可见内容、再等慢的」编排：
 *   ① 判型与本机检索并行——本机六范围是纯文件读（实测 7~60ms），引用立刻铺出去；
 *      判型走百炼决策模型（实测 2.2~4.5s），只决定徽章与知识库取舍，超上限即按未分类继续；
 *   ② 正式检索（含知识库联邦检索，实测 ~2.2s）——知识库按判型取舍，勾选且未被跳过才发查询；
 *   ③ 个人上下文（人设 / 记忆）——只报层名与字数，不回正文；
 *   ④ 本机引擎分段事件（init / thinking / tool / text）。
 * 隐私与出机口径与非流式完全一致：回答只走 QoderCLI（localOnly），出机项只有知识库查询词与判型问句。 */
const NOOP = function () { /* 非流式调用不消费事件 */ };
/* 判型上限：判型不该挡答案。超时按「未分类」路由继续（与决策模型失败同口径，知识库按用户勾选放行）。
 * 实测决策模型 2.2~4.5s，3s 上限能吃到多数判定，又把最坏等待钉住。OW_ASK_CLASSIFY_CAP 可覆盖（毫秒）。 */
const CLASSIFY_CAP_MS = Number(process.env.OW_ASK_CLASSIFY_CAP) > 0
  ? Number(process.env.OW_ASK_CLASSIFY_CAP) : 3000;
/* 返回 {value} 或 {capped:true}；被判定方的 promise 继续跑（判型结论仍进它自己的缓存），只是不再等 */
function withCap(promise, ms) {
  return new Promise(function (resolve) {
    let done = false;
    const timer = setTimeout(function () { if (!done) { done = true; resolve({ capped: true }); } }, ms);
    if (typeof timer.unref === 'function') timer.unref();
    Promise.resolve(promise).then(
      function (v) { if (!done) { done = true; clearTimeout(timer); resolve({ value: v || null }); } },
      function () { if (!done) { done = true; clearTimeout(timer); resolve({ value: null }); } });
  });
}
/* 个人上下文可见化：只报「注入了哪几层、哪些记忆条目、共多少字」，绝不回正文。
 * 直接扫注入文本的分块头（persona.js 的「── 人设/记忆 · x ──」、pet 的「【长期记忆】」等），
 * 报出来的就是真进模型的那些块，且不必二次读盘。 */
function contextView(text) {
  const s = String(text == null ? '' : text);
  if (!s.trim()) return { chars: 0, layers: [], note: '未注入个人上下文（人设 / 记忆层未开或本轮无命中）' };
  const layers = [];
  const re = /^──\s*(人设|Qoder 记忆)\s*·\s*(.+?)\s*──$|^【(长期记忆|短期记忆|今日记录[^】]*|可用能力)】$/gm;
  let m;
  while ((m = re.exec(s)) !== null && layers.length < 14) {
    if (m[1] === '人设') {
      layers.push({ layer: 'persona', title: '人设 · ' + m[2], detail: m[2] });
    } else if (m[1]) {
      /* 记忆块头下一行是「条目名：一句话描述」——只取这一行，正文不外露 */
      const line = String(s.slice(m.index + m[0].length).split('\n')[1] || '').trim();
      const cut = line.indexOf('：');
      const name = (cut > 0 ? line.slice(0, cut) : line).slice(0, 60);
      const desc = cut > 0 ? line.slice(cut + 1).trim().slice(0, 60) : '';
      layers.push({ layer: 'memory', title: desc || name || m[2], name: name, detail: m[2] });
    } else {
      layers.push({ layer: /记忆|记录/.test(m[3]) ? 'memory' : 'skill', title: m[3] });
    }
  }
  if (!layers.length) layers.push({ layer: 'persona', title: '个人上下文' });
  return { chars: s.length, layers: layers };
}

/* 入参清洗与校验：chat / chatStream 同一口径，失败回 {code,obj} */
function prepare(body, deps) {
  const q = cleanText(body && body.q, MAX_Q);
  if (!q) return { code: 400, obj: { ok: false, note: '问题不能为空' } };
  const petMode = !!(body && body.assistant === 'pet' && deps && deps.pet);
  if (body && body.assistant === 'pet' && !petMode) return { code: 400, obj: { ok: false, note: '小橙服务未接入' } };
  const petMeta = petMode ? deps.pet.meta() : null;
  if (petMode && !petMeta.enabled) return { code: 400, obj: { ok: false, note: '小橙未启用（可在小橙页打开）' } };
  let scopes;
  if (petMode) {
    const allowed = deps.pet.allowedScopes();
    const wanted = Array.isArray(body.scopes) && body.scopes.length ? retrieval.normalizeScopes(body.scopes) : null;
    /* normalizeScopes([]) 会回落到「全部范围」，因此小橙侧必须自己过滤，空数组就是「不检索、只靠记忆/附件」 */
    scopes = wanted ? wanted.filter(id => allowed.indexOf(id) >= 0) : allowed.slice();
  } else {
    scopes = retrieval.normalizeScopes(body && body.scopes);
  }
  const history = cleanHistory(body && body.history);
  const picked = pickAttachments(body && body.attachments);
  if (picked.note) return { code: 400, obj: { ok: false, note: picked.note } };
  return {
    ok: true, q: q, petMode: petMode, petMeta: petMeta, scopes: scopes, history: history,
    atts: picked.items, routeWanted: !(body && body.route === false)
  };
}

async function runChat(root, pre, deps, opts) {
  const o = opts || {};
  const emit = typeof o.emit === 'function' ? o.emit : NOOP;
  const t0 = o.t0 || Date.now();
  const at = function () { return Date.now() - t0; };
  const q = pre.q, petMode = pre.petMode, petMeta = pre.petMeta;
  const scopes = pre.scopes, history = pre.history, atts = pre.atts;

  /* ① 判型与本机检索并行。start 帧必须排在最前：判型的实体探测与本机检索都是同步重活
   *    （冷缓存下各几百毫秒），先把首帧写出去，页面才不会盯着空屏等。 */
  emit('start', { q: q, scopes: scopes, pet: petMode, capMs: petMode ? 0 : CLASSIFY_CAP_MS, at: 0 });
  if (!petMode) emit('stage', { stage: 'classify', state: 'run', label: '判定问题类型', at: at() });
  if (scopes.length) emit('stage', { stage: 'retrieve', state: 'run', label: '检索本机范围', at: at() });
  const clsP = petMode ? Promise.resolve(null) : classify.classify(root, q).catch(function () { return null; });
  const localScopes = scopes.filter(function (id) { return id !== 'kb'; });
  let previewMs = 0;
  if (localScopes.length) {
    try {
      const pv = await retrieval.retrieve(root, q, localScopes, { history: history });
      previewMs = pv.ms;
      emit('citations', { preview: true, citations: pv.citations, scopeStats: pv.scopeStats, ms: pv.ms, at: at() });
    } catch (e) {
      emit('stage', {
        stage: 'retrieve', state: 'warn', at: at(),
        note: '本机检索失败：' + String((e && e.message) || e).slice(0, 120)
      });
    }
  }
  let cls = null, route = null, capped = false;
  if (!petMode) {
    const got = await withCap(clsP, CLASSIFY_CAP_MS);
    capped = got.capped === true;
    cls = capped ? null : got.value;
    if (pre.routeWanted) route = classify.routeOf(cls, scopes);
    emit('type', { badge: badgeOf(cls), route: route, capped: capped, at: at() });
    emit('stage', {
      stage: 'classify', state: capped ? 'capped' : 'done', label: '判定问题类型', ms: cls ? cls.ms : 0,
      detail: cls ? cls.label + (cls.by === 'decision' ? '（决策模型）' : cls.by === 'cache' ? '（缓存）' : '（规则）')
        : (capped ? '判型超 ' + Math.round(CLASSIFY_CAP_MS / 1000) + 's，按未分类检索' : '未判出，按未分类检索'),
      at: at()
    });
  }

  /* ② 正式检索（含知识库） */
  const kbStat0 = Date.now();
  const kbWanted = scopes.indexOf('kb') >= 0 && !(route && route.kb === 'off');
  if (kbWanted) emit('stage', { stage: 'kb', state: 'run', label: '联邦检索知识库', detail: '查询词发往已配置来源', at: at() });
  const ret = scopes.length
    ? await retrieval.retrieve(root, q, scopes, { history: history, route: route })
    : { citations: [], scopeStats: [], ms: 0 };
  emit('citations', { preview: false, citations: ret.citations, scopeStats: ret.scopeStats, ms: ret.ms, at: at() });
  emit('stage', {
    stage: 'retrieve', state: 'done', label: '检索完成', ms: ret.ms,
    detail: ret.citations.length + ' 条引用 · ' + ret.scopeStats.filter(s => s.matched > 0).length + '/' + ret.scopeStats.length + ' 个范围命中',
    at: at()
  });
  if (kbWanted) {
    const kbRow = ret.scopeStats.filter(function (s) { return s.scope === 'kb'; })[0];
    emit('stage', {
      stage: 'kb', state: 'done', label: '联邦检索知识库',
      ms: kbRow ? kbRow.ms : Date.now() - kbStat0, detail: kbRow ? kbRow.note : '', at: at()
    });
  }

  const base = {
    ok: true, q: q, scopes: scopes, citations: ret.citations, scopeStats: ret.scopeStats,
    type: badgeOf(cls),
    attachments: atts.map(function (a) { return publicAttachment(a.meta); }),
    retrievalMs: ret.ms
  };
  if (capped) base.typeCapped = true;
  if (previewMs) base.previewMs = previewMs;
  if (!ret.citations.length && !atts.length && !petMode) {
    const obj = Object.assign(base, {
      answer: emptyAnswer(scopes), fallback: false, aiNote: '当前范围未检索到资料',
      engine: null, model: null, aiMs: 0, ms: at()
    });
    emit('done', obj);
    return { code: 200, obj: obj };
  }

  /* ③ 提示词 + 个人上下文 */
  const p = prompts.get(petMode ? 'pet.chat' : 'ask.qa');
  const prompt = p.render({
    q: q,
    history: historyText(history) || '（无）',
    scopeLine: petMode && !scopes.length ? '（仅人设、记忆与附件）' : scopeLine(scopes),
    typeLine: petMode ? '' : typeLineOf(cls),
    name: petMode ? petMeta.name : undefined,
    address: petMode ? (petMeta.address || '（未设置）') : undefined,
    attachments: atts.length
      ? atts.map(function (a, i) { return '[' + (i + 1) + '] ' + a.meta.name + '（' + (a.meta.kind === 'image' ? '图片' : '文件') + '，' + Math.round(a.meta.size / 1024) + 'KB）'; }).join('\n')
      : '（无）'
  }, dataBlock(ret.citations) || '（本次范围内没有检索到资料）');
  const context = petMode ? deps.pet.contextFor(q, { history: history }) : persona.contextSync(q, { kb: false });
  emit('context', Object.assign(contextView(context), { pet: petMode, promptChars: prompt.length, at: at() }));

  /* ④ 本机引擎（流式通道会分段吐 init/thinking/tool/text） */
  const gen = typeof o.gen === 'function' ? o.gen : function (pr, op) { return ai.ask(pr, op); };
  emit('stage', { stage: 'engine', state: 'run', label: '本机引擎生成', detail: 'QoderCLI · 回答不出本机', at: at() });
  const r = await gen(prompt, {
    localOnly: true, timeoutMs: AI_TIMEOUT, context: context, signal: o.signal,
    attachments: atts.map(function (a) { return a.file; })
  });
  const ok = !!(r && r.ok);
  const answer = ok ? cleanText(r.text, MAX_ANSWER) : fallbackAnswer(ret.citations, r && r.note, atts.map(function (a) { return a.meta; }));
  emit('stage', {
    stage: 'engine', state: ok ? 'done' : (r && r.aborted ? 'abort' : 'fail'),
    ms: (r && r.ms) || 0,
    detail: ok ? (r.cliMs ? '引擎自计 ' + (r.cliMs / 1000).toFixed(1) + 's' : '') : cleanText((r && r.note) || '', 160),
    at: at()
  });
  /* 对话留痕只记成功回答的摘要；是否真的落库由 config.pet.chatCapture 决定（service 内部判断） */
  if (petMode && ok) {
    try {
      deps.pet.recordTurn({
        q: q, answer: answer, scopes: scopes, citations: ret.citations.length, fallback: false,
        engine: r.engine || 'qodercli', ms: r.ms || 0,
        attachments: atts.map(function (a) { return a.meta.name; })
      });
    } catch (e) { /* 记忆写入失败不影响回答 */ }
  }
  const obj = Object.assign(base, {
    answer: answer,
    fallback: !ok,
    assistant: petMode ? 'pet' : null,
    aiNote: ok ? '' : cleanText((r && r.note) || 'AI 未返回内容', 300),
    engine: ok ? (r.engine || 'qodercli') : null,
    model: ok ? (r.model || 'QoderCLI') : null,
    aiMs: ok ? (r.ms || 0) : 0,
    thinkingChars: ok ? (r.thinkingChars || 0) : 0,
    ms: at()
  });
  emit('done', obj);
  return { code: 200, obj: obj };
}

async function chat(root, body, deps) {
  const pre = prepare(body, deps);
  if (!pre.ok) return { code: pre.code, obj: pre.obj };
  return runChat(root, pre, deps, {});
}

/* 流式问答：与 chat 同一套编排，AI 侧走 ai.stream，过程事件由 emit 逐帧外送（SSE）。
 * o.signal 中止（页面关闭 / 用户取消）会连带杀掉 QoderCLI 子进程。 */
async function chatStream(root, body, deps, opts) {
  const o = opts || {};
  const emit = typeof o.emit === 'function' ? o.emit : NOOP;
  const pre = prepare(body, deps);
  if (!pre.ok) {
    emit('error', { code: pre.code, note: pre.obj.note });
    return { code: pre.code, obj: pre.obj };
  }
  return runChat(root, pre, deps, Object.assign({}, o, {
    gen: function (prompt, aiOpts) {
      return ai.stream(prompt, aiOpts, function (ev) {
        if (!ev || !ev.kind) return;
        if (ev.kind === 'init') emit('engine', { kind: 'init', model: ev.model, version: ev.version, tools: ev.tools });
        else if (ev.kind === 'thinking') emit('thinking', { text: ev.text, chars: ev.text.length });
        else if (ev.kind === 'text') emit('text', { text: ev.text });
        else if (ev.kind === 'tool') emit('tool', { name: ev.name, input: ev.input });
      });
    }
  }));
}

/* 回复草稿（2026-10-25 双模式拍板）：把问答回答转成可直接发送的正文。
 * 与 chat 同一套判型+路由检索，但生成层只产 JSON（text/tone/gaps）、不带引用编号；
 * 仍 localOnly——草稿正文不出机。target/tone 由前端内联小表单给。 */
async function draft(root, body, deps) {
  const q = cleanText(body && body.q, MAX_Q);
  if (!q) return { code: 400, obj: { ok: false, note: '问题不能为空' } };
  const target = cleanText(body && body.target, 80);
  const toneRaw = cleanText(body && body.tone, 8) || '自动';
  const tone = TONES.indexOf(toneRaw) >= 0 ? toneRaw : '自动';
  const scopes = retrieval.normalizeScopes(body && body.scopes);
  const history = cleanHistory(body && body.history);

  let cls = null;
  let route = null;
  try { cls = await classify.classify(root, q); } catch (e) { cls = null; }
  if (!body || body.route !== false) route = classify.routeOf(cls, scopes);

  const ret = await retrieval.retrieve(root, q, scopes, { history, route });
  const base = {
    ok: true, q, scopes, type: badgeOf(cls),
    scopeStats: ret.scopeStats, citations: ret.citations, retrievalMs: ret.ms
  };
  if (!ret.citations.length) {
    return {
      code: 200,
      obj: Object.assign(base, {
        draft: { text: '', tone: '', gaps: ['当前范围内没有检索到相关资料'] },
        aiNote: '未检索到资料，草稿留空', engine: null, model: null, aiMs: 0
      })
    };
  }
  const p = prompts.get('ask.draft');
  const prompt = p.render({
    q,
    typeLine: typeLineOf(cls),
    target: target || '（未说明；按正式简洁处理）',
    tone: tone,
    history: historyText(history) || '（无）',
    maxChars: String(DRAFT_MAX_CHARS)
  }, dataBlock(ret.citations));
  const context = persona.contextSync(q, { kb: false });
  const r = await ai.ask(prompt, { localOnly: true, timeoutMs: AI_TIMEOUT, context });
  if (!r || !r.ok) {
    return {
      code: 200,
      obj: Object.assign(base, {
        draft: null, aiNote: cleanText((r && r.note) || 'AI 未返回草稿', 300),
        engine: null, model: null, aiMs: 0
      })
    };
  }
  const parsed = ai.parseJsonText(cleanText(r.text, MAX_ANSWER));
  const d = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  const text = d && typeof d.text === 'string' ? cleanText(d.text, DRAFT_MAX_CHARS * 2) : '';
  if (!text) {
    return {
      code: 200,
      obj: Object.assign(base, {
        draft: null, aiNote: 'AI 未返回有效草稿',
        engine: r.engine || 'qodercli', model: r.model, aiMs: r.ms || 0
      })
    };
  }
  return {
    code: 200,
    obj: Object.assign(base, {
      draft: {
        text: text,
        tone: d && typeof d.tone === 'string' ? cleanText(d.tone, 10) : '',
        gaps: (Array.isArray(d && d.gaps) ? d.gaps : []).map(g => cleanText(g, 80)).filter(Boolean).slice(0, 5)
      },
      engine: r.engine || 'qodercli', model: r.model, aiMs: r.ms || 0
    })
  };
}

function create(deps) {
  const root = (deps && deps.root) || DEFAULT_ROOT;
  /* SSE 出口：帧格式与 scripts/lib/live/bus.js 同口径（event: <kind>\ndata: <json>\n\n）。
   * 连接断开后 send 一律返回 false 并停止写，避免往已销毁的响应里写。 */
  function sseOf(res, headers) {
    res.writeHead(200, Object.assign({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no'
    }, headers || {}));
    let closed = false;
    res.on('close', function () { closed = true; });
    return {
      send: function (kind, data) {
        if (closed) return false;
        try {
          res.write('event: ' + String(kind) + '\ndata: ' + JSON.stringify(data == null ? {} : data) + '\n\n');
          return true;
        } catch (e) { closed = true; return false; }
      },
      end: function () { closed = true; try { res.end(); } catch (e) { /* 已收尾 */ } }
    };
  }
  /* POST /ask/stream：过程与回答逐帧推。断开（关页/取消）即 abort，连带杀掉 QoderCLI 子进程，
   * 不留孤儿进程；心跳防代理掐流。 */
  async function stream(req, res, ctx) {
    const sse = sseOf(res, ctx.headers);
    const ac = new AbortController();
    const onClose = function () { try { ac.abort(); } catch (e) { /* 已中止 */ } };
    res.on('close', onClose);
    const ping = setInterval(function () { try { res.write(': ping\n\n'); } catch (e) { /* 已断 */ } }, 15000);
    if (typeof ping.unref === 'function') ping.unref();
    try {
      await chatStream(root, ctx.body, deps, {
        signal: ac.signal,
        emit: function (kind, data) { sse.send(kind, data); }
      });
    } catch (e) {
      sse.send('error', { note: (ctx.redact || String)(String((e && e.message) || e)).slice(0, 300) });
    } finally {
      clearInterval(ping);
      res.removeListener('close', onClose);
      sse.end();
    }
    return true;
  }
  async function handle(ctx) {
    const { m, url, body, send, redact } = ctx;
    if (!url.startsWith('/ask/')) return false;
    const fail = (code, note) => send(code, { ok: false, note: redact(String(note)).slice(0, 300) });
    try {
      if (m === 'GET' && url === '/ask/meta') {
        const petMode = ctx.u && ctx.u.searchParams.get('assistant') === 'pet';
        const mv = metaView(deps, { pet: petMode });
        send(mv.ok === false ? 400 : 200, mv);
        return true;
      }
      if (m === 'POST' && url === '/ask/chat') {
        const r = await chat(root, body, deps);
        if (r.code !== 200) {
          fail(r.code, r.obj.note);
          return true;
        }
        send(200, r.obj);
        return true;
      }
      if (m === 'POST' && url === '/ask/draft') {
        const r = await draft(root, body, deps);
        if (r.code !== 200) {
          fail(r.code, r.obj.note);
          return true;
        }
        send(200, r.obj);
        return true;
      }
      return false;
    } catch (e) {
      fail(500, (e && e.message) || e);
      return true;
    }
  }
  async function upload(req, res, ctx) {
    const send = ctx.send;
    const redact = ctx.redact || String;
    const declared = Number(req.headers['content-length'] || 0);
    if (declared > MAX_ATTACH_BYTES) {
      send(413, { ok: false, note: '单个附件超过 20MB' });
      return true;
    }
    try {
      const buf = await readRaw(req, MAX_ATTACH_BYTES);
      const att = saveAttachment(buf, ctx.name, req.headers['content-type']);
      send(200, { ok: true, attachment: att });
    } catch (e) {
      send((e && e.status) || 500, { ok: false, note: redact(String((e && e.message) || e)).slice(0, 300) });
    }
    return true;
  }
  return {
    handle, upload, stream,
    chat: body => chat(root, body, deps),
    chatStream: (body, opts) => chatStream(root, body, deps, opts),
    draft: body => draft(root, body, deps),
    meta: opts => metaView(deps, opts)
  };
}

module.exports = {
  create, chat, chatStream, draft, metaView, prepare, runChat, contextView, withCap,
  cleanHistory, dataBlock, scopeLine, typeLineOf, badgeOf, CLASSIFY_CAP_MS,
  saveAttachment, readAttachment, pickAttachments, pruneAttachments, cleanFileName, attachDir,
  MAX_ATTACHMENTS, MAX_ATTACH_BYTES, MAX_ATTACH_TOTAL, ATTACH_TTL, ATTACH_EXT, DRAFT_MAX_CHARS, TONES
};
