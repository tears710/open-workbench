'use strict';
/*
 * 方案工坊服务（本地桥 /presales/*）
 *
 * 人工闸门：只有 POST /presales/confirm（本人确认需求卡）才会建运行记录；
 * extract 只出草稿不落库，dispatch 必须带 confirm:true 才真的调 Multica 建单。
 * 素材只有听记「摘要 + 待办 + 参与人」，转写原文从不进入本模块。
 *
 * 路由：
 *   GET  /presales/state                 运行记录 + 听记目录（不含摘要正文）+ 能力就绪度
 *   GET  /presales/minute?id=            单篇听记明细（摘要/待办/参与人）
 *   POST /presales/classify              AI 判定听记类型（客户拜访/内部沟通）与客户归属（异步，状态随 state 返回）
 *   POST /presales/extract               听记 → 需求卡草稿（本机模型；失败给确定性兜底）
 *   POST /presales/confirm               人工确认需求卡 → 建运行记录
 *   POST /presales/dispatch              confirm:true 后派发 Multica 小队建单
 *   POST /presales/run/refresh           回读 Multica issue 状态
 *   POST /presales/archify               需求卡 → Archify 架构图（独立于派发）
 *   GET  /presales/artifact/<runId>/...  架构产物沙箱预览（在 X-Open-Workbench 之前接线）
 */
const fs = require('fs');
const path = require('path');
const config = require('../config');
const ai = require('../ai');
const store = require('./store');
const cardMod = require('./card');
const multica = require('./multica');
const archify = require('./archify');
const classifyMod = require('./classify');

const MINUTE_ID = /^[\w-]{4,80}$/;
const RUN_ID = /^[\w-]{4,64}$/;
const ARTIFACT_FILE = /^(architecture\.html|candidate\.json)$/;

let minutesCache = { at: 0, mtime: 0, doc: null };

function minutesFile(root) { return path.join(root || config.ROOT, 'data', 'minutes.json'); }

function readMinutes(root) {
  const fp = minutesFile(root);
  let st = null;
  try { st = fs.statSync(fp); } catch (e) { return { status: 'unconfigured', items: [], note: '听记快照未生成：npm run refresh --only minutes' }; }
  if (minutesCache.doc && minutesCache.mtime === st.mtimeMs && Date.now() - minutesCache.at < 60000) return minutesCache.doc;
  const doc = config.readJson(fp);
  if (!doc || !Array.isArray(doc.items)) return { status: 'error', items: [], note: '听记快照无法解析' };
  const items = doc.items.filter(x => x && x.id && MINUTE_ID.test(String(x.id)))
    .sort((a, b) => (b.startMs || 0) - (a.startMs || 0));
  const out = {
    status: String(doc.status || 'ok'),
    note: String(doc.note || ''),
    fetchedAt: String(doc.fetchedAt || ''),
    windowDays: Number(doc.source && doc.source.windowDays) || 0,
    items: items.map(m => ({
      id: String(m.id),
      title: String(m.title || ''),
      startTime: String(m.startTime || ''),
      creator: String(m.creator || ''),
      participants: (m.participants || []).slice(0, 12),
      hasSummary: !!m.summary,
      todoCount: (m.todos || []).length,
      url: /^https:\/\//.test(String(m.url || '')) ? String(m.url) : ''
    }))
  };
  minutesCache = { at: Date.now(), mtime: st.mtimeMs, doc: out };
  return out;
}
function minuteOf(id, root) {
  const doc = readMinutes(root);
  const meta = doc.items.find(x => x.id === id);
  if (!meta) return null;
  const raw = config.readJson(minutesFile(root));
  const item = raw && Array.isArray(raw.items) ? raw.items.find(x => x && String(x.id) === id) : null;
  if (!item) return null;
  const out = {
    id: meta.id,
    title: String(item.title || ''),
    startTime: String(item.startTime || ''),
    creator: String(item.creator || ''),
    participants: (item.participants || []).slice(0, 12),
    summary: String(item.summary || ''),
    todos: (item.todos || []).slice(0, 20).map(t => ({ text: String((t && t.text) || '').slice(0, 200), atMs: (t && t.atMs) || null })).filter(t => t.text),
    url: meta.url,
    status: doc.status
  };
  const cls = classifyMod.forMinutes(root)[out.id];
  if (cls) {
    out.cls = cls;
    /* 关联记录只在详情返回：台账 / 案例 / 运行记录 / 同客户听记，按客户名回查 */
    const assoc = cls.customer ? classifyMod.assocFor(cls.customer, { root: root, excludeId: out.id }) : null;
    if (assoc) out.assoc = assoc;
  }
  return out;
}

function capabilities() {
  const mb = multica.resolveBin();
  const names = multica.statusNames();
  const ar = archify.ready();
  let aiReady = false, aiNote = '';
  try {
    aiReady = !!ai.qodercliBin();
    aiNote = aiReady ? '' : '未找到 QoderCLI：需求卡将走确定性兜底';
  } catch (e) { aiNote = 'AI 引擎探测失败'; }
  return {
    multica: {
      ready: mb.configured, bin: mb.configured ? mb.bin : '', raw: mb.raw,
      squadName: names.squadName, projectTitle: names.projectTitle, appUrl: names.appUrl,
      configured: !!(names.squadId && names.projectId),
      note: mb.configured ? '' : '未找到 multica CLI：终端确认 which multica'
    },
    archify: {
      ready: ar, note: ar ? '' : '未找到 Archify CLI：' + archify.binPath()
    },
    ai: { ready: aiReady, localOnly: true, note: aiNote }
  };
}

function runView(run) {
  if (!run) return null;
  return {
    id: run.id,
    status: run.status,
    stage: run.stage,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    minute: run.minute || null,
    card: run.card || null,
    multica: run.multica || null,
    archify: run.archify || null,
    events: (run.events || []).slice(-12)
  };
}

/* ---------------- 听记分类（异步任务，状态随 state 返回） ---------------- */
let classifyJob = null;

function classifyView() {
  const s = classifyMod.summarize();
  let status = s.updatedAt ? (s.pending ? 'partial' : 'done') : (s.total ? 'idle' : 'empty');
  if (classifyJob && classifyJob.status === 'running') status = 'running';
  if (classifyJob && classifyJob.status === 'error') status = 'error';
  return Object.assign({}, s, { status: status, note: (classifyJob && classifyJob.note) || '' });
}

function startClassify(opts) {
  if (classifyJob && classifyJob.status === 'running') return { ok: true, running: true, note: '识别进行中' };
  const s = classifyMod.summarize();
  const job = { status: 'running', done: 0, total: s.pending, note: '', startedAt: new Date().toISOString() };
  classifyJob = job;
  classifyMod.classifyAll({
    force: !!(opts && opts.force),
    onProgress: function (p) { job.done = p.done; if (p.total) job.total = p.total; }
  }).then(function (r) {
    job.status = 'done';
    job.done = r.done || job.done;
    job.total = r.total || job.total;
    job.note = r.failed ? ('部分批次失败，已用台账别名与标题规则兜底：' + (r.note || '')) : '';
  }).catch(function (e) {
    job.status = 'error';
    job.note = '识别失败：' + String((e && e.message) || e).slice(0, 200);
  });
  return { ok: true, running: true };
}

function withClassify(items, root) {
  const cls = classifyMod.forMinutes(root);
  return items.map(function (m) {
    const c = cls[m.id];
    return c ? Object.assign({}, m, { cls: c }) : m;
  });
}

function state(root) {
  /* 页面以 <script> 引入离线快照；首次运行（尚无任何运行记录）也要有文件可加载 */
  try { if (!fs.existsSync(store.snapshotFile())) store.materialize(store.readDoc()); } catch (e) { /* 快照失败不影响在线态 */ }
  const mins = readMinutes(root);
  const caps = capabilities();
  return {
    ok: true,
    updatedAt: new Date().toISOString(),
    minutes: {
      status: mins.status, note: mins.note, fetchedAt: mins.fetchedAt, windowDays: mins.windowDays,
      total: mins.items.length,
      items: withClassify(mins.items, root).slice(0, 200)
    },
    runs: store.list().slice(0, 40).map(runView),
    classify: classifyView(),
    capabilities: caps
  };
}

function fail(code, note, extra) {
  return Object.assign({ ok: false, code, note }, extra || {});
}

async function extract(body) {
  const id = String(body.minuteId || '');
  if (!MINUTE_ID.test(id)) return fail('bad_minute', '听记 id 非法');
  const minute = minuteOf(id);
  if (!minute) return fail('not_found', '听记不存在或已过期（重跑 refresh 可校正）');
  if (!minute.summary.trim()) {
    return { ok: true, card: cardMod.fallbackCard(minute), note: '该听记没有 AI 摘要，已按待办生成兜底草稿' };
  }
  const r = await ai.askJson(cardMod.buildPrompt(minute), { localOnly: true, timeoutMs: 180000 });
  if (!r || !r.ok) {
    return {
      ok: true,
      card: cardMod.fallbackCard(minute),
      fallback: true,
      note: 'AI 提炼不可用（' + String((r && r.note) || '本机引擎未就绪') + '），已给确定性兜底草稿'
    };
  }
  const card = cardMod.sanitizeCard(r.data, minute, { engine: r.engine || 'qodercli', model: r.model || '' });
  if (!cardMod.isUsable(card)) return { ok: true, card: cardMod.fallbackCard(minute), fallback: true, note: 'AI 输出信息量不足，已给确定性兜底草稿' };
  return { ok: true, card: card, engine: r.engine || '', model: r.model || '', ms: r.ms || 0 };
}

function confirm(body) {
  const id = String(body.minuteId || '');
  if (!MINUTE_ID.test(id)) return fail('bad_minute', '听记 id 非法');
  const minute = minuteOf(id);
  if (!minute) return fail('not_found', '听记不存在（重跑 refresh 可校正）');
  const input = body.card && typeof body.card === 'object' ? body.card : null;
  if (!input) return fail('bad_card', '缺少需求卡');
  const card = cardMod.sanitizeCard(input, minute, { engine: 'human-confirmed', model: '', fallback: false });
  if (!cardMod.isUsable(card)) return fail('bad_card', '需求卡至少需要一条目标或需求');
  const prevId = String(body.runId || '');
  let run = RUN_ID.test(prevId) ? store.get(prevId) : null;
  if (run && run.multica) return fail('already_dispatched', '该运行已派发，请新建运行再修改需求卡');
  if (run) {
    run.minute = {
      id: minute.id, title: minute.title, startTime: minute.startTime, url: minute.url
    };
    run.card = card;
    run.status = 'confirmed';
    run.stage = 'card_confirmed';
    store.event(run, 'confirmed', '人工确认需求卡');
    store.save(run);
    return { ok: true, run: runView(run) };
  }
  run = store.create({ minute: { id: minute.id, title: minute.title, startTime: minute.startTime, url: minute.url } });
  run.card = card;
  run.status = 'confirmed';
  run.stage = 'card_confirmed';
  store.event(run, 'confirmed', '人工确认需求卡');
  store.save(run);
  return { ok: true, run: runView(run) };
}

function pickRun(body) {
  const id = String(body.runId || '');
  if (!RUN_ID.test(id)) return { err: fail('bad_run', '运行 id 非法') };
  const run = store.get(id);
  if (!run) return { err: fail('not_found', '运行记录不存在') };
  return { run };
}

async function dispatch(body) {
  if (body.confirm !== true) return fail('need_confirm', '派发是云端动作，需显式确认（confirm:true）');
  const p = pickRun(body);
  if (p.err) return p.err;
  const run = p.run;
  if (run.multica && run.multica.id) return fail('already_dispatched', '该运行已派发', { run: runView(run) });
  if (!run.card || !cardMod.isUsable(run.card)) return fail('no_card', '需求卡尚未确认');
  const description = cardMod.renderIssueDescription(run.card, { note: String(body.note || '').slice(0, 300) });
  const title = cardMod.buildIssueTitle(run.card);
  const r = await multica.createIssue({ title: title, description: description });
  if (!r.ok) {
    run.status = 'dispatch_failed';
    run.stage = 'dispatch_failed';
    store.event(run, 'dispatch_failed', r.note || r.code || 'multica 派发失败');
    store.save(run);
    return fail(r.code || 'multica_failed', r.note || 'Multica 派发失败', { run: runView(run) });
  }
  const issue = r.issue;
  run.multica = {
    id: issue.id,
    identifier: issue.identifier,
    title: issue.title,
    status: issue.status,
    statusCategory: issue.statusCategory,
    url: multica.issueUrl(issue),
    projectId: issue.projectId,
    assigneeId: issue.assigneeId,
    createdAt: issue.createdAt,
    updatedAt: issue.updatedAt,
    syncedAt: new Date().toISOString()
  };
  run.status = 'dispatched';
  run.stage = 'dispatched';
  store.event(run, 'dispatched', '已派发 ' + (issue.identifier || issue.id) + ' · ' + multica.statusNames().squadName);
  store.save(run);
  return { ok: true, run: runView(run) };
}

async function refreshRun(body) {
  const p = pickRun(body);
  if (p.err) return p.err;
  const run = p.run;
  if (!run.multica || !run.multica.id) return fail('not_dispatched', '该运行尚未派发');
  const r = await multica.getIssue(run.multica.id);
  if (!r.ok) return fail(r.code || 'multica_failed', r.note || '状态回读失败', { run: runView(run) });
  const issue = r.issue;
  const changed = issue.status !== run.multica.status;
  run.multica = Object.assign({}, run.multica, {
    status: issue.status || run.multica.status,
    statusCategory: issue.statusCategory || run.multica.statusCategory,
    title: issue.title || run.multica.title,
    url: multica.issueUrl(issue),
    updatedAt: issue.updatedAt || run.multica.updatedAt,
    syncedAt: new Date().toISOString()
  });
  if (changed) store.event(run, 'status', 'Multica 状态 → ' + (issue.status || '未知'));
  store.save(run);
  return { ok: true, changed: changed, run: runView(run) };
}

async function makeArchify(body) {
  const p = pickRun(body);
  if (p.err) return p.err;
  const run = p.run;
  if (!run.card || !cardMod.isUsable(run.card)) return fail('no_card', '需求卡尚未确认');
  const r = await archify.render(run.card, run.id, { mask: body.mask });
  if (!r.ok) {
    store.event(run, 'archify_failed', r.note || r.code || 'archify 失败');
    store.save(run);
    return fail(r.code || 'archify_failed', r.note || '架构图生成失败', { run: runView(run) });
  }
  run.archify = {
    file: r.file,
    size: r.size,
    url: '/presales/artifact/' + run.id + '/' + r.file,
    at: new Date().toISOString()
  };
  if (run.status === 'confirmed') run.stage = 'archify_ready';
  store.event(run, 'archify', '架构图已生成 ' + r.file + '（' + Math.round(r.size / 1024) + ' KB）');
  store.save(run);
  return { ok: true, run: runView(run) };
}

async function handle(ctx) {
  const { m, u, body, send } = ctx;
  const p = String((u && u.pathname) || '');
  if (!p.startsWith('/presales/')) return false;
  const qp = k => String((u && u.searchParams && u.searchParams.get(k)) || '');
  try {
    if (m === 'GET' && p === '/presales/state') {
      const payload = state();
      /* 听记有未识别/新到条目且本机模型可用时自动开跑；前端只显示进度，不必先点按钮 */
      const st = payload.classify;
      if ((st.status === 'idle' || st.status === 'partial') && payload.capabilities.ai.ready) {
        startClassify();
        payload.classify = classifyView();
        payload.classify.note = payload.classify.note || '已自动开始识别会议类型';
      }
      send(200, payload); return true;
    }
    if (m === 'GET' && p === '/presales/minute') {
      const id = qp('id');
      if (!MINUTE_ID.test(id)) { send(400, fail('bad_minute', '听记 id 非法')); return true; }
      const minute = minuteOf(id);
      if (!minute) { send(404, fail('not_found', '听记不存在或已过期')); return true; }
      send(200, { ok: true, minute: minute }); return true;
    }
    if (m === 'POST' && p === '/presales/classify') {
      const r = startClassify({ force: !!(body && body.force) });
      send(200, Object.assign({}, r, { classify: classifyView() })); return true;
    }
    if (m === 'POST' && p === '/presales/extract') { send(200, await extract(body || {})); return true; }
    if (m === 'POST' && p === '/presales/confirm') {
      const r = confirm(body || {});
      send(r.ok ? 200 : 400, r); return true;
    }
    if (m === 'POST' && p === '/presales/dispatch') { send(200, await dispatch(body || {})); return true; }
    if (m === 'POST' && p === '/presales/run/refresh') { send(200, await refreshRun(body || {})); return true; }
    if (m === 'POST' && p === '/presales/archify') { send(200, await makeArchify(body || {})); return true; }
    return false;
  } catch (e) {
    send(500, fail('error', ctx.redact ? ctx.redact(String((e && e.message) || e)).slice(0, 300) : String((e && e.message) || e).slice(0, 300)));
    return true;
  }
}

/* 产物预览：<iframe> 带不了 X-Open-Workbench，桥在自定义头检查之前调用。
 * 只放行本运行目录下的 architecture.html / candidate.json；HTML 加 CSP sandbox（拿不到桥接口）。 */
function serveArtifact(req, res, ctx, root) {
  const rest = String(ctx.url || '').slice('/presales/artifact/'.length);
  const seg = rest.split('/').filter(Boolean);
  const runId = decodeURIComponent(seg[0] || '');
  const file = decodeURIComponent(seg[1] || '');
  const deny = (code, note) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ok: false, note: note }));
  };
  if (!RUN_ID.test(runId) || seg.length !== 2 || !ARTIFACT_FILE.test(file)) return deny(404, '产物不存在');
  const run = store.get(runId);
  if (!run || !run.archify || run.archify.file !== file) return deny(404, '产物尚未生成');
  const abs = path.join(store.artifactDir(runId), file);
  let real = null, st = null;
  try { real = fs.realpathSync(abs); st = fs.statSync(real); } catch (e) { return deny(404, '产物已删除，重跑生成即可'); }
  const artRoot = (function () { try { return fs.realpathSync(store.artifactsDir()); } catch (e) { return store.artifactsDir(); } })();
  if (real.indexOf(artRoot + path.sep) !== 0) return deny(403, '越界路径');
  if (!st.isFile() || st.size > 16 * 1024 * 1024) return deny(404, '产物不可预览');
  const isHtml = /\.html$/.test(file);
  const head = {
    'Content-Type': isHtml ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8',
    'Content-Length': st.size,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer'
  };
  if (isHtml) head['Content-Security-Policy'] = 'sandbox allow-scripts allow-popups allow-forms';
  res.writeHead(200, head);
  if (ctx.m === 'HEAD') return res.end();
  const s = fs.createReadStream(real);
  s.on('error', () => { try { res.destroy(); } catch (e) { /* 已断 */ } });
  return s.pipe(res);
}

module.exports = {
  MINUTE_ID, RUN_ID, readMinutes, minuteOf, capabilities, state, extract, confirm,
  dispatch, refreshRun, makeArchify, handle, serveArtifact
};
