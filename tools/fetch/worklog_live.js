#!/usr/bin/env node
/* 本地智能体 + 人工文件工作 · 实时清单快照（LIVE 链路，独立于 AI 表格权威台账）。

   实例自动扫描（不写死清单）：
     ~/Library/Application Support/<Qoder*>/User/globalStorage/state.vscdb  → vscdb（localHistory 会话）
     ~/Library/Application Support/<QoderWork|QwenWork*>/data/agents.db     → agents（chats chat_type='task'）
     ~/.codex/session_index.jsonl                                          → codex（Codex CLI 会话索引）
   采集口径与 tools/fetch/worklog_collect.js 对齐（sourceKey 同形 `qoder:<instance>:<sessionId>`，
   便于与 AI 表格台账 rows 精确对账）；仅会话/任务粒度，不采 file-history 编辑快照。

   治理边界：AI 分类走 scripts/lib/ai.js（QoderCLI 优先，DashScope 兜底）；
   AI 不可用退规则打分，置信度标 low（待复核）。原始会话内容不落盘，仅标题。
   人工文件：cfg.watchDirs 白名单目录（默认空=关闭），fs.watch 防抖归并。

   输出（原子写）：
     data/worklog-live.js / .json  → workflow 页 LIVE 待复核区
     data/worklog-live-status.json → 桥 /freshness 与健康展示
   模式：默认单次；--watch 常驻（轮询 + fs.watch）。SIGTERM 优雅停机。 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
let DatabaseSync = null;
try { ({ DatabaseSync } = require('node:sqlite')); } catch (e) { /* Node < 22.5：sqlite 源整体不可用 */ }

const model = require('../../assets/models/workflow-model.js');
const prompts = require('../../scripts/lib/prompts.js');
const collect = require('./worklog_collect.js');

const ROOT = path.join(__dirname, '..', '..');
const APP_SUPPORT = path.join(os.homedir(), 'Library', 'Application Support');
const CODEX_INDEX = path.join(os.homedir(), '.codex', 'session_index.jsonl');
const OBSIDIAN_REG = path.join(os.homedir(), 'Library', 'Application Support', 'obsidian', 'obsidian.json');
const CFG_FILE = path.join(__dirname, '..', 'worklog_live.json');
const STATE_FILE = path.join(ROOT, 'data', 'worklog-live-state.json');
const OUT_JS = path.join(ROOT, 'data', 'worklog-live.js');
const OUT_JSON = path.join(ROOT, 'data', 'worklog-live.json');
const STATUS_FILE = path.join(ROOT, 'data', 'worklog-live-status.json');
const LEDGER_JSON = path.join(ROOT, 'data', 'worklog.json');

const DEF = Object.freeze({
  silenceMin: 10,      /* 会话末轮距今不足 N 分钟 = 进行中，暂缓入清单 */
  pollSec: 45,         /* watch 模式轮询间隔 */
  ai: true,            /* AI 分类总开关；false = 全部走规则兜底 */
  maxItems: 500,       /* 快照清单上限（按最近活跃倒序截断） */
  aiBatch: 12,         /* 每轮最多送 AI 分类的新条目数（防抖动风暴） */
  watchDirs: [],       /* 人工治理目录白名单（相对仓库根），默认关闭 */
  obsidianVaults: [],  /* Obsidian vault 白名单（空=自动发现并排除家目录直挂大目录） */
  obsidianDays: 7,     /* Obsidian 笔记入 LIVE 的时间窗口（天） */
  exclude: []          /* 实例名排除清单 */
});
const HUMAN_EXCLUDE_RE = /(^|\/)(\.git|node_modules|data|dist|\.qoder|coverage)(\/|$)|(~$)|(\.tmp($|\.))|(\.DS_Store$)/;

function nowIso() { return new Date().toISOString(); }
function readJson(fp, fallback) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return fallback; } }
function atomicWrite(fp, content) {
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const tmp = fp + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, fp);
}
function loadCfg(cfgFile) {
  const c = readJson(cfgFile || CFG_FILE, null) || {};
  const out = Object.assign({}, DEF, c);
  out.watchDirs = Array.isArray(c.watchDirs) ? c.watchDirs.filter(x => typeof x === 'string' && x.trim()) : [];
  out.obsidianVaults = Array.isArray(c.obsidianVaults) ? c.obsidianVaults.filter(x => typeof x === 'string' && x.trim()) : [];
  out.exclude = Array.isArray(c.exclude) ? c.exclude : [];
  return out;
}
/* 测试可注入的输出路径组 */
function defaultPaths() {
  return { stateFile: STATE_FILE, outJs: OUT_JS, outJson: OUT_JSON, statusFile: STATUS_FILE, ledgerJson: LEDGER_JSON };
}

/* ---------------- 实例自动扫描 ---------------- */
function scanInstances(opts) {
  const o = opts || {};
  const appSupport = o.appSupport || APP_SUPPORT;
  const codexIndex = o.codexIndex || CODEX_INDEX;
  const exclude = new Set(o.exclude || []);
  const found = [];
  let dirs = [];
  try { dirs = fs.readdirSync(appSupport, { withFileTypes: true }); } catch (e) { /* 无目录=无桌面实例 */ }
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const name = d.name;
    if (/^Qoder/.test(name) && !/^QoderWork/.test(name)) {
      const db = path.join(appSupport, name, 'User', 'globalStorage', 'state.vscdb');
      if (fs.existsSync(db)) found.push({ instance: name, kind: 'vscdb', db });
    } else if (/^(QoderWork|QwenWork)/.test(name)) {
      const db = path.join(appSupport, name, 'data', 'agents.db');
      if (fs.existsSync(db)) found.push({ instance: name, kind: 'agents', db });
    }
  }
  if (fs.existsSync(codexIndex)) found.push({ instance: 'Codex', kind: 'codex', db: codexIndex });
  return found.filter(x => !exclude.has(x.instance));
}

/* db 本体或 -wal 的 mtime 未越过上次采集点 = 无变化，整源跳过（vscdb 懒 checkpoint，WAL 才是真实写点） */
function sourceMtime(fp) {
  let m = 0;
  for (const suffix of ['', '-wal', '-shm']) {
    try { const t = fs.statSync(fp + suffix).mtimeMs; if (t > m) m = t; } catch (e) { /* 文件不存在 */ }
  }
  return m;
}

/* ---------------- 各型采集（输出统一 {sessionId, ts, lastTs, turns, title}） ---------------- */
function openDb(fp) {
  if (!DatabaseSync) return null;
  try { return new DatabaseSync(fp, { readOnly: true }); } catch (e) { return null; }
}
function fromVscdb(inst) {
  const db = openDb(inst.db);
  if (!db) return { error: 'sqlite 不可用或库被占用' };
  try {
    const keys = db.prepare("SELECT value FROM ItemTable WHERE key LIKE 'lingma.chat.localHistory.%'").all();
    const sessions = new Map();
    for (const { value } of keys) {
      let entries; try { entries = JSON.parse(value); } catch (e) { continue; }
      if (!Array.isArray(entries)) continue;
      for (const e of entries) {
        const ts = Number(e.timestamp) || 0;
        if (!e.sessionId || !e.title) continue;
        const k = String(e.sessionId);
        const prev = sessions.get(k);
        if (!prev) sessions.set(k, { sessionId: k, ts, lastTs: ts, turns: 1, title: String(e.title) });
        else {
          prev.turns += 1;
          if (ts < prev.ts) prev.ts = ts;
          if (ts > prev.lastTs) prev.lastTs = ts;
        }
      }
    }
    return { sessions: [...sessions.values()] };
  } finally { try { db.close(); } catch (e) { /* ignore */ } }
}
function fromAgents(inst) {
  const db = openDb(inst.db);
  if (!db) return { error: 'sqlite 不可用或库被占用' };
  try {
    const rows = db.prepare("SELECT id, name, created_at FROM chats WHERE chat_type = 'task' AND deleted_at IS NULL AND archived_at IS NULL").all();
    return {
      sessions: rows.filter(r => r.name).map(r => {
        const raw = Number(r.created_at) || 0;
        const ts = raw > 0 && raw < 1e12 ? raw * 1000 : raw;
        return { sessionId: String(r.id), ts, lastTs: ts, turns: 1, title: String(r.name) };
      })
    };
  } finally { try { db.close(); } catch (e) { /* ignore */ } }
}
function fromCodex(inst) {
  let text;
  try { text = fs.readFileSync(inst.db, 'utf8'); } catch (e) { return { error: e.message }; }
  const sessions = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let j; try { j = JSON.parse(line); } catch (e) { continue; }
    if (!j || !j.id || !j.thread_name) continue;
    const ts = Date.parse(j.updated_at || '') || 0;
    if (!ts) continue;
    sessions.push({ sessionId: String(j.id), ts, lastTs: ts, turns: 1, title: String(j.thread_name) });
  }
  return { sessions };
}
const COLLECTORS = { vscdb: fromVscdb, agents: fromAgents, codex: fromCodex };

/* ---------------- Obsidian 语义源（frontmatter tags/双链/日记结构；只读头 4KB，不缓存正文） ---------------- */
/* 家目录直挂的大杂烩目录当 vault 扫描代价与噪音都不可接受；cfg.obsidianVaults 非空则改为白名单 */
const OBS_DEFAULT_EXCLUDE = new Set(['Documents', 'Desktop', 'Downloads', 'Home']);
function discoverVaults(regFile, cfg) {
  const reg = readJson(regFile || OBSIDIAN_REG, null) || {};
  const wl = Array.isArray(cfg && cfg.obsidianVaults) && cfg.obsidianVaults.length ? cfg.obsidianVaults : null;
  return Object.values(reg.vaults || {}).filter(v => v && v.path && fs.existsSync(v.path))
    .map(v => ({ name: path.basename(v.path), path: v.path, open: !!v.open }))
    .filter(v => {
      if (v.name.startsWith('.')) return false;
      if (wl) return wl.indexOf(v.name) >= 0;
      return !OBS_DEFAULT_EXCLUDE.has(v.name);
    });
}
function parseMdHead(text) {
  const head = String(text || '').slice(0, 4096);
  const tags = []; let title = '', created = 0;
  const front = head.match(/^---\s*\n([\s\S]*?)\n---/);
  if (front) {
    const one = front[1].match(/^tags:\s*\[([^\]]*)\]/m);
    if (one) tags.push(...one[1].split(',').map(x => x.trim().replace(/^['"]|['"]$/g, '').replace(/^#/, '')).filter(Boolean));
    const many = front[1].match(/^tags:\s*\n((?:\s*-\s*.+\n?)+)/m);
    if (many) tags.push(...many[1].split('\n').map(x => x.replace(/^\s*-\s*/, '').trim().replace(/^#/, '')).filter(Boolean));
    const t = front[1].match(/^title:\s*(.+)$/m);
    if (t) title = t[1].trim().replace(/^['"]|['"]$/g, '');
    const c = front[1].match(/^created:\s*(.+)$/m);
    if (c) created = Date.parse(c[1].trim()) || 0;
  }
  if (!title) {
    const h = head.replace(/^---[\s\S]*?\n---/, '').match(/^#\s+(.+)$/m);
    if (h) title = h[1].trim();
  }
  const links = [];
  const re = /\[\[([^\]|#]+)/g;
  let m;
  while ((m = re.exec(head)) && links.length < 5) {
    const l = m[1].trim();
    if (l && links.indexOf(l) < 0) links.push(l);
  }
  return { tags: tags.slice(0, 12), title, created, links };
}
function scanVault(vault, watermark) {
  const sessions = [];
  const TPL = /^(欢迎|welcome|readme|untitled|无标题|template)/i;
  (function walk(dir, depth) {
    if (depth > 10 || sessions.length >= 800) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const e of entries) {
      if (sessions.length >= 800) return;
      if (e.name.startsWith('.')) continue; /* .obsidian / .trash 等 */
      const fp = path.join(dir, e.name);
      if (e.isDirectory()) { walk(fp, depth + 1); continue; }
      if (!e.isFile() || !e.name.toLowerCase().endsWith('.md')) continue;
      const base = e.name.replace(/\.md$/i, '');
      if (TPL.test(base)) continue; /* 新建库模板页非工作记录 */
      let st;
      try { st = fs.statSync(fp); } catch (e) { continue; }
      if (st.mtimeMs <= watermark || st.size > 1024 * 1024) continue;
      let text = '';
      try { text = fs.readFileSync(fp, 'utf8'); } catch (e) { continue; }
      const rel = path.relative(vault.path, fp).split(path.sep).join('/');
      const head = parseMdHead(text);
      sessions.push({
        sessionId: rel, ts: st.mtimeMs, lastTs: st.mtimeMs, turns: 1,
        title: head.title || e.name.replace(/\.md$/i, ''),
        tags: head.tags, links: head.links, created: head.created,
        url: 'obsidian://open?vault=' + encodeURIComponent(vault.name) + '&file=' + encodeURIComponent(rel.replace(/\.md$/i, ''))
      });
    }
  })(vault.path, 0);
  return { sessions };
}

/* ---------------- 分类：AI 优先，规则兜底 ---------------- */
const STAGE_IDS = new Set(model.stages.map(s => s.id));
function normalize(s) { return String(s || '').toLowerCase().replace(/\s+/g, ''); }
function ruleStage(title) {
  const text = normalize(title);
  let best = null, bestScore = 0;
  for (const s of model.stages) {
    let score = 0;
    for (const k of (s.keywords || [])) {
      const nk = normalize(k);
      if (nk && text.includes(nk)) score += nk.length >= 4 ? 4 : 3;
    }
    if (score > bestScore) { bestScore = score; best = s.id; }
  }
  return best ? { stageId: best, confidence: 'low' } : { stageId: null, confidence: 'low' };
}
function aiPrompt(items) {
  const stages = model.stages.map(s => `${s.no} ${s.id} ${s.name}：${s.question}`).join('\n');
  const lines = items.map((x, i) => `${i + 1}. key=${x.key} | ${x.date} | ${x.instance} | ${x.title}`).join('\n');
  return prompts.get('worklog.classify').render({ stages }, lines);
}
async function aiClassify(items, deps) {
  const askJson = deps && deps.askJson;
  if (typeof askJson !== 'function') return { ok: false, note: 'AI 通道不可用' };
  const r = await askJson(aiPrompt(items), { timeoutMs: 150000 });
  if (!r.ok) return { ok: false, note: r.note || 'AI 调用失败', engine: r.engine, model: r.model };
  const arr = Array.isArray(r.data && r.data.items) ? r.data.items : [];
  const map = new Map();
  for (const x of arr) {
    if (!x || typeof x.key !== 'string') continue;
    const stage = typeof x.stage === 'string' && STAGE_IDS.has(x.stage) ? x.stage : null;
    const conf = ['high', 'medium', 'low'].includes(x.confidence) ? x.confidence : 'low';
    map.set(x.key, { stageId: stage, confidence: stage ? conf : 'low' });
  }
  return { ok: true, map, engine: r.engine, model: r.model, ms: r.ms };
}
function loadAi() {
  try { return require('../../scripts/lib/ai.js'); } catch (e) { return null; }
}

/* ---------------- 台账对账（已入账标注，精确 sourceKey 匹配，不模糊猜） ---------------- */
function ledgerKeys(ledgerJson) {
  const w = readJson(ledgerJson || LEDGER_JSON, null);
  const set = new Set();
  for (const r of (w && w.rows) || []) if (r && r.sourceKey) set.add(String(r.sourceKey));
  return set;
}

/* ---------------- 快照与状态 ---------------- */
function writeSnapshot(state, instReports, cfg, paths) {
  const p = paths || defaultPaths();
  const ledger = ledgerKeys(p.ledgerJson);
  const items = Object.values(state.items)
    .filter(x => !x.baseline)
    .sort((a, b) => b.lastTs - a.lastTs)
    .slice(0, cfg.maxItems)
    .map(x => ({
      key: x.key, instance: x.instance, kind: x.kind, source: x.source,
      date: x.date, ts: x.lastTs, title: x.title,
      stageId: x.stageId || null, confidence: x.confidence || 'low',
      tags: x.tags || [], links: x.links || [], url: x.url || null,
      ledger: ledger.has(x.key)
    }));
  const today = collect.localDate(Date.now());
  const payload = {
    schemaVersion: 1,
    generatedAt: nowIso(),
    instances: instReports,
    counts: {
      total: items.length,
      today: items.filter(x => x.date === today).length,
      pending: items.filter(x => !x.ledger).length
    },
    items
  };
  atomicWrite(p.outJson, JSON.stringify(payload, null, 2) + '\n');
  atomicWrite(p.outJs, '/* 本机智能体+人工文件工作 LIVE 清单（个人快照，勿提交；tools/fetch/worklog_live.js 生成） */\n'
    + 'window.__WORKLOG_LIVE__=' + JSON.stringify(payload) + ';\n');
  return payload;
}
function writeStatus(view, paths) {
  const p = paths || defaultPaths();
  atomicWrite(p.statusFile, JSON.stringify(Object.assign({ ok: true, updatedAt: nowIso() }, view), null, 2) + '\n');
}

/* ---------------- 单轮采集 ---------------- */
async function runOnce(opts) {
  const o = opts || {};
  const cfg = o.cfg || loadCfg(o.cfgFile);
  const paths = o.paths || defaultPaths();
  const silenceMs = (Number(cfg.silenceMin) || DEF.silenceMin) * 60000;
  const state = o.state || readJson(paths.stateFile, null) || { schemaVersion: 1, items: {}, mtimes: {} };
  state.items = state.items || {};
  state.mtimes = state.mtimes || {};
  const now = Date.now();
  /* LIVE 只收近 3 天的工作：更早条目标 baseline 留在 state（防下轮重复发现），不进快照不分类——
     历史归 AI 表格台账权威链路，避免裁剪释放后老会话回灌待复核层 */
  const BASELINE_RECENT_MS = 3 * 24 * 60 * 60 * 1000;
  const instReports = [];
  const fresh = [];

  for (const inst of scanInstances({ exclude: cfg.exclude, appSupport: o.appSupport, codexIndex: o.codexIndex })) {
    const mtime = sourceMtime(inst.db);
    if (!o.force && mtime && state.mtimes[inst.instance] >= mtime) {
      instReports.push({ instance: inst.instance, kind: inst.kind, ok: true, skipped: '无变化' });
      continue;
    }
    const r = COLLECTORS[inst.kind](inst);
    if (r.error) { instReports.push({ instance: inst.instance, kind: inst.kind, ok: false, note: r.error }); continue; }
    let added = 0, pending = 0, baselined = 0;
    for (const s of r.sessions) {
      if (now - s.lastTs < silenceMs) { pending++; continue; } /* 进行中 */
      const key = inst.kind === 'codex' ? `codex:${inst.instance}:${s.sessionId}` : `qoder:${inst.instance}:${s.sessionId}`;
      if (state.items[key]) continue;
      const item = {
        key, instance: inst.instance, kind: inst.kind, source: 'agent',
        date: collect.localDate(s.ts), lastTs: s.lastTs,
        title: collect.clipTitle(s.title), stageId: null, confidence: 'low', firstSeenAt: nowIso()
      };
      if (now - s.lastTs > BASELINE_RECENT_MS) { item.baseline = true; baselined++; } /* 老条目一律不入 LIVE 快照：历史归台账权威链路 */
      state.items[key] = item;
      if (!item.baseline) { fresh.push(item); added++; }
    }
    if (mtime) state.mtimes[inst.instance] = mtime;
    instReports.push({ instance: inst.instance, kind: inst.kind, ok: true, sessions: r.sessions.length, added, pending, baselined });
  }
  /* Obsidian 语义源：frontmatter tags 直接给环节（作者显式标注优先于标题推断）；
     笔记治理节奏慢于会话，独立窗口（默认 7 天） */
  const obsWindowMs = (Number(cfg.obsidianDays) || 7) * 24 * 60 * 60 * 1000;
  for (const vault of discoverVaults(o.obsidianReg, cfg)) {
    const mk = 'obsidian:' + vault.name;
    const r = scanVault(vault, Number(state.mtimes[mk]) || 0);
    let added = 0, pending = 0, baselined = 0;
    for (const s of r.sessions) {
      if (now - s.lastTs < silenceMs) { pending++; continue; }
      const key = 'obsidian:' + vault.name + ':' + s.sessionId;
      if (state.items[key]) continue;
      const tagStage = model.obsidianStageOf(s.tags);
      const item = {
        key, instance: 'Obsidian·' + vault.name, kind: 'note', source: 'obsidian',
        date: collect.localDate(s.ts), lastTs: s.lastTs,
        title: collect.clipTitle(s.title), tags: s.tags, links: s.links, url: s.url,
        stageId: tagStage, confidence: tagStage ? 'medium' : 'low', firstSeenAt: nowIso()
      };
      if (now - s.lastTs > obsWindowMs) { item.baseline = true; baselined++; } /* 老笔记不入 LIVE 快照 */
      state.items[key] = item;
      if (!item.baseline) { fresh.push(item); added++; }
    }
    state.mtimes[mk] = now - 5 * 60000; /* 5min 余量防同秒 mtime 漏采 */
    instReports.push({ instance: 'Obsidian·' + vault.name, kind: 'obsidian', ok: true, sessions: r.sessions.length, added, pending, baselined });
  }

  /* 新条目分类：tags 已映射 / AI 批量（限量防风暴）→ 剩余与失败者规则兜底 */
  let ai = { ran: false, ok: false, note: '无新条目' };
  const needAi = fresh.filter(function (x) { return !x.stageId; });
  if (needAi.length && cfg.ai) {
    const mod = loadAi();
    const eng = mod ? mod.engines() : { any: false };
    if (eng.any) {
      const batch = needAi.slice(0, cfg.aiBatch);
      const r = await aiClassify(batch, { askJson: mod.askJson });
      ai = { ran: true, ok: r.ok, engine: r.engine, model: r.model, ms: r.ms, note: r.note || '', classified: r.ok ? r.map.size : 0 };
      if (r.ok) for (const it of batch) {
        const got = r.map.get(it.key);
        if (got && got.stageId) { it.stageId = got.stageId; it.confidence = got.confidence; }
      }
    } else {
      ai = { ran: false, ok: false, note: 'AI 通道不可用（QoderCLI/DashScope 均未配置），规则兜底' };
    }
  }
  for (const it of fresh) {
    if (it.stageId) continue;
    const g = ruleStage(it.title);
    it.stageId = g.stageId; it.confidence = g.confidence;
  }

  const changed = fresh.length > 0 || !!o.humanChanged;
  const payload = writeSnapshot(state, instReports, cfg, paths);
  /* 状态文件同样需要上限（快照 maxItems 的 3 倍）：最旧条目早已入账或失去待复核价值 */
  const keys = Object.keys(state.items).sort((a, b) => state.items[b].lastTs - state.items[a].lastTs);
  if (keys.length > cfg.maxItems * 3) for (const k of keys.slice(cfg.maxItems * 3)) delete state.items[k];
  atomicWrite(paths.stateFile, JSON.stringify({ schemaVersion: 1, baselined: !!state.baselined, updatedAt: nowIso(), items: state.items, mtimes: state.mtimes }) + '\n');
  const statusView = {
    status: instReports.some(x => x.ok === false) ? 'degraded' : 'ok',
    mode: o.watch ? 'watch' : 'once',
    pid: process.pid,
    lastRunAt: nowIso(),
    lastChangeAt: changed ? nowIso() : (readJson(paths.statusFile, {}).lastChangeAt || null),
    counts: payload.counts,
    newItems: fresh.length,
    ai,
    instances: instReports,
    watchDirs: cfg.watchDirs,
    pollSec: cfg.pollSec
  };
  writeStatus(statusView, paths);
  return { changed, fresh: fresh.length, counts: payload.counts, ai, instances: instReports, payload };
}

/* ---------------- 人工目录监听（fs.watch，防抖归并） ---------------- */
function createHumanWatch(cfg, state, onChange) {
  const watchers = [];
  const pending = new Map();
  let timer = null;
  function flush() {
    timer = null;
    const paths = [...pending.values()];
    pending.clear();
    const now = Date.now();
    let changed = false;
    for (const rel of paths) {
      const key = 'human:file:' + rel;
      const prev = state.items[key];
      state.items[key] = {
        key, instance: 'human', kind: 'file', source: 'human',
        date: collect.localDate(now), lastTs: now,
        title: '人工编辑 ' + rel,
        stageId: (prev && prev.stageId) || ruleStage(rel).stageId,
        confidence: 'low',
        firstSeenAt: (prev && prev.firstSeenAt) || nowIso()
      };
      changed = true;
    }
    if (changed) onChange();
  }
  for (const dir of cfg.watchDirs) {
    /* 相对路径相对仓库根解析；绝对路径原样（白名单即授权，允许监听仓库外治理目录） */
    const abs = path.isAbsolute(dir) ? dir : path.resolve(ROOT, dir);
    if (!fs.existsSync(abs)) continue;
    try {
      const w = fs.watch(abs, { recursive: true }, (evt, name) => {
        if (!name) return;
        /* 相对目录给仓库内短路径；绝对目录拼全路径（key 须稳定可去重） */
        const rel = path.join(dir, name).split(path.sep).join('/');
        if (HUMAN_EXCLUDE_RE.test(rel)) return;
        pending.set(rel, rel);
        if (timer) clearTimeout(timer);
        timer = setTimeout(flush, 6000);
      });
      watchers.push(w);
    } catch (e) { /* 单个目录失败不影响其余 */ }
  }
  return { close() { for (const w of watchers) { try { w.close(); } catch (e) { /* ignore */ } } if (timer) clearTimeout(timer); } };
}

/* ---------------- 单例锁（多桥实例可能各自拉起 watcher；锁持有者存活则退出码 77 = standby） ---------------- */
const LOCK_FILE = path.join(ROOT, 'data', '.worklog-live.lock');
function acquireLock(lockFile) {
  const fp = lockFile || LOCK_FILE;
  try {
    const old = JSON.parse(fs.readFileSync(fp, 'utf8'));
    if (old && old.pid && old.pid !== process.pid) {
      try { process.kill(old.pid, 0); return false; }
      catch (e) { if (e.code === 'EPERM') return false; /* 他人持有 */ }
    }
  } catch (e) { /* 无锁文件 */ }
  atomicWrite(fp, JSON.stringify({ pid: process.pid, at: nowIso() }));
  return true;
}
function releaseLock(lockFile) {
  const fp = lockFile || LOCK_FILE;
  try {
    const cur = JSON.parse(fs.readFileSync(fp, 'utf8'));
    if (cur && cur.pid === process.pid) fs.unlinkSync(fp);
  } catch (e) { /* 已删/他人持有 */ }
}

/* ---------------- watch 常驻 ---------------- */
async function watch(opts) {
  if (!acquireLock(opts && opts.lockFile)) {
    /* 待命退出：不写状态文件（持锁者的状态才是真实口径）；桥管理器见 77 不再重启 */
    process.stdout.write(JSON.stringify({ type: 'standby', at: nowIso(), note: '另一 watcher 持锁运行中' }) + '\n');
    process.exit(77);
  }
  const cfg = (opts && opts.cfg) || loadCfg(opts && opts.cfgFile);
  const paths = (opts && opts.paths) || defaultPaths();
  const state = readJson(paths.stateFile, null) || { schemaVersion: 1, items: {}, mtimes: {} };
  state.items = state.items || {}; state.mtimes = state.mtimes || {};
  let running = false, stopped = false;
  const tick = async () => {
    if (running || stopped) return;
    running = true;
    try {
      const r = await runOnce({ cfg, cfgFile: opts.cfgFile, paths, state, watch: true, appSupport: opts.appSupport, codexIndex: opts.codexIndex });
      process.stdout.write(JSON.stringify({ type: 'tick', at: nowIso(), changed: r.changed, fresh: r.fresh, total: r.counts.total }) + '\n');
    } catch (e) {
      writeStatus({ status: 'error', mode: 'watch', pid: process.pid, note: String(e && e.message || e).slice(0, 300) }, paths);
    } finally { running = false; }
  };
  const human = createHumanWatch(cfg, state, () => { tick(); });
  const timer = setInterval(tick, Math.max(15, Number(cfg.pollSec) || DEF.pollSec) * 1000);
  await tick();
  const shutdown = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    human.close();
    releaseLock(opts && opts.lockFile);
    writeStatus({ status: 'stopped', mode: 'watch', pid: process.pid }, paths);
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

/* ---------------- CLI ---------------- */
function parseArgs(argv) {
  const o = { watch: false, force: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--watch') o.watch = true;
    else if (a === '--force') o.force = true;
    else if (a === '--help' || a === '-h') o.help = true;
  }
  return o;
}
if (require.main === module) {
  const o = parseArgs(process.argv.slice(2));
  if (o.help) {
    console.log('Usage: node tools/fetch/worklog_live.js [--watch] [--force]\n配置：tools/fetch/worklog_live.json（见 .example）');
    process.exit(0);
  }
  if (o.watch) {
    watch({}).catch(e => { console.error(JSON.stringify({ status: 'error', error: String(e && e.message || e) })); process.exit(1); });
  } else {
    runOnce({ force: o.force })
      .then(r => console.log(JSON.stringify({ ok: true, changed: r.changed, fresh: r.fresh, counts: r.counts, ai: { ran: r.ai.ran, ok: r.ai.ok, note: r.ai.note } })))
      .catch(e => { console.error(JSON.stringify({ status: 'error', error: String(e && e.message || e) })); process.exitCode = 1; });
  }
}

module.exports = {
  DEF, scanInstances, sourceMtime, ruleStage, aiClassify, aiPrompt,
  discoverVaults, parseMdHead, scanVault,
  runOnce, watch, createHumanWatch, writeSnapshot, loadCfg, defaultPaths,
  _private: { fromVscdb, fromAgents, fromCodex, ledgerKeys }
};
