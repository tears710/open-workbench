'use strict';
/*
 * Open Workbench · magpie 适配层（yetone/magpie 本地模型网关）
 *
 * 读：`magpie ls`（每个 agent 的当前模型与字段）、`magpie profiles`（快照）、
 *     网关 /v1/models · /v1/magpie/quotas · /v1/magpie/usage（只读，仅本机回环）。
 * 写：`magpie <agent> <model>` 切模型、`magpie use|save|rm <profile>` 应用/保存/删除 profile。
 * 调度：白名单运行器（QoderCLI / Qwen Code / Claude Code，可由 config.magpie.dispatch.runtimes 覆盖），
 *     prompt 走 stdin 不进 argv；每个作业独立进程、超时/取消/输出上限，最多 maxConcurrent 个并发。
 *
 * 红线：命令与参数一律数组直传（不经 shell）；agent 名与模型名必须在已解析列表中；
 *      不读取 providers.json / logins.json 等含密钥文件；配额与用量只取网关只读端点。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');
const config = require('../config');

const MAX_OUT = 200 * 1024;
const MAX_JOBS = 20;
const MODEL_RE = /^[\w][\w./:@+~-]{0,199}$/;
const PROFILE_RE = /^[\w][\w .-]{0,39}$/;
const SCRUB = ['QODER_AGENT_SDK_ENTRYPOINT', 'QODER_SDK_AUTH_PAYLOAD_FILE', 'QODER_WORKER_CWD', 'QODER_WORKER_RUNTIME_ASSET_ROOT'];
const CACHE = { agentsAt: 0, agents: null, profilesAt: 0, profiles: null, modelsAt: 0, models: null, quotaAt: 0, quota: null };
const JOBS = new Map();
let jobSeq = 0;

function cfg() { return config.load().magpie || {}; }
function dispatchCfg() { return cfg().dispatch || {}; }
function gateway() { return String(cfg().gateway || 'http://127.0.0.1:3425').replace(/\/+$/, ''); }
function binInfo() {
  const c = config.load();
  return config.resolveBin((c.bins && c.bins.magpie) || 'magpie');
}
function magpieHome() {
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(base, 'magpie');
}
function stripAnsi(s) { return String(s || '').replace(/\x1b\[[0-9;]*m/g, ''); }
function clean(s) { return stripAnsi(s).replace(/\r/g, ''); }
function nowIso() { return new Date().toISOString(); }

function run(bin, args, opts) {
  const o = opts || {};
  const t0 = Date.now();
  return new Promise(function (resolve) {
    execFile(bin, args, {
      cwd: o.cwd || os.tmpdir(),
      env: Object.assign({}, config.childEnv(), o.env || {}),
      timeout: o.timeoutMs || 15000,
      maxBuffer: o.maxBuffer || 8 * 1024 * 1024
    }, function (err, stdout, stderr) {
      const res = { ok: !err, code: err && typeof err.code === 'number' ? err.code : 0, stdout: String(stdout || ''), stderr: String(stderr || ''), ms: Date.now() - t0 };
      if (err) {
        res.code = typeof err.code === 'number' ? err.code : (err.killed ? 'timeout' : 1);
        res.note = String(stderr || err.message || '').trim().split('\n').filter(Boolean).slice(-1)[0] || ('退出码 ' + res.code);
      }
      resolve(res);
    });
  });
}
async function magpie(args, opts) {
  const b = binInfo();
  if (!b.exists) return { ok: false, code: 'no_bin', note: '未找到 magpie（bins.magpie / MAGPIE_BIN）；安装：curl -fsSL https://usemagpie.ai/install.sh | sh' };
  const r = await run(b.resolved, args, opts);
  if (r.stdout) r.text = clean(r.stdout).trim();
  if (r.stderr) r.errText = clean(r.stderr).trim();
  return r;
}
async function gatewayJson(pathname, opts) {
  const o = opts || {};
  const ctrl = new AbortController();
  const timer = setTimeout(function () { ctrl.abort(); }, o.timeoutMs || 2500);
  try {
    const res = await fetch(gateway() + pathname, {
      signal: ctrl.signal,
      headers: Object.assign({ accept: 'application/json' }, o.headers || {})
    });
    if (!res.ok) return { ok: false, code: 'http_' + res.status, note: 'magpie 网关 HTTP ' + res.status };
    return { ok: true, data: await res.json() };
  } catch (e) {
    return { ok: false, code: 'offline', note: (e && e.name === 'AbortError') ? 'magpie 网关超时' : 'magpie 网关未响应' };
  } finally { clearTimeout(timer); }
}

/* ---------------- 解析 ---------------- */
/* `magpie ls`：`  <name 两空格对齐>  <值 · 值>  <配置路径>`；隐藏项名字后带 " hidden"。
 * 颜色先剥掉；路径（~ 或 / 开头）从行尾切走；名字与第一段值之间是 2+ 空格。 */
function parseAgents(text) {
  const rows = [];
  clean(text).split('\n').forEach(function (line) {
    if (!/^\s{2}\S/.test(line)) return;
    let s = line.replace(/\s+$/, '');
    let file = '';
    const pm = s.match(/\s{2,}(~?\/[^\s].*)$/);
    if (pm) { file = pm[1].trim(); s = s.slice(0, pm.index); }
    const nm = s.trim().match(/^(\S.*?)\s{2,}(.*)$/);
    if (!nm) return;
    let name = nm[1].trim();
    const hidden = /\s+hidden$/.test(name);
    if (hidden) name = name.replace(/\s+hidden$/, '');
    const vals = nm[2].split(/\s{2,}·\s{2,}/).map(function (x) { return x.trim(); }).filter(Boolean);
    /* 末段带 " —" 是「该项未生效」：值不在，段名降级成字段（如 `provider —` / `effort —`）。
     * 真正有值的模型（qwen3.6-plus / anthropic/claude-sonnet-4-5）保持原样。 */
    let head = vals.length ? vals[0] : '';
    let fields = vals.slice(1);
    if (/\s—$/.test(head)) {
      const key = head.replace(/\s—$/, '').trim();
      if (key && key !== '—') fields = [key + ' 默认'].concat(fields);
      head = '—';
    }
    fields = fields.filter(function (x) { return x !== '—'; })
      .map(function (x) { return x.replace(/\s+—$/, ' 默认'); });
    const model = head === '—' ? '' : head;
    const detected = !!model && model !== 'not detected' && model !== 'CLI not found' && !/^magpie \S+ add/.test(model);
    rows.push({
      name: name,
      id: name.toLowerCase(),
      model: detected ? model : '',
      fields: fields,
      file: file,
      hidden: hidden,
      detected: detected,
      importable: /add to add magpie/.test(vals.join(' '))
    });
  });
  return rows;
}

function parseProfiles(text) {
  const rows = [];
  clean(text).split('\n').forEach(function (line) {
    if (!line.trim()) return;
    const m = line.match(/^\s*(✓)?\s*(\S+)\s{2,}(.*)$/);
    if (m) rows.push({ name: m[2], current: !!m[1], summary: m[3].trim() });
  });
  return rows;
}

function parseModels(text) {
  const rows = [];
  clean(text).split('\n').forEach(function (line) {
    const m = line.match(/^\s{2}(\S+)\s{2,}(.*)$/);
    if (!m || m[1].indexOf('/') < 0) return;
    const id = m[1];
    const rest = m[2].trim();
    /* 第三段（若有）是推理档位；第二段是展示名 */
    const parts = rest.split(/\s{2,}/);
    rows.push({ id: id, name: parts[0] && parts[0] !== id ? parts[0] : '' });
  });
  return rows;
}

function normQuota(q) {
  const x = q || {};
  return {
    provider: String(x.provider || ''),
    name: String(x.name || x.provider || ''),
    plan: String(x.plan || ''),
    user: String(x.user || ''),
    balance: String(x.balance || ''),
    error: String(x.error || ''),
    asOf: x.asOf || null,
    windows: (Array.isArray(x.windows) ? x.windows : []).slice(0, 8).map(function (w) {
      return {
        name: String(w.name || ''),
        used: Number(w.used) || 0,
        display: String(w.display || ''),
        resetsAt: w.resetsAt || null,
        resetSecs: Number(w.resetSecs) || 0,
        text: !!w.text,
        unlimited: !!w.unlimited,
        amount: w.amount == null ? null : Number(w.amount),
        limit: w.limit == null ? null : Number(w.limit),
        unit: String(w.unit || '')
      };
    })
  };
}

function normUsage(u) {
  const x = u || {};
  return {
    period: String(x.period || ''),
    since: x.since || null,
    calls: Number(x.calls) || 0,
    errors: Number(x.errors) || 0,
    input: Number(x.input) || 0,
    output: Number(x.output) || 0,
    cacheRead: Number(x.cache_read) || 0,
    cost: Number(x.cost) || 0,
    models: (Array.isArray(x.models) ? x.models : []).slice(0, 12).map(function (g) {
      return { id: String(g.id || ''), calls: Number(g.calls) || 0, input: Number(g.input) || 0, output: Number(g.output) || 0, cost: Number(g.cost) || 0 };
    })
  };
}

/* ---------------- 读 ---------------- */
async function agents() {
  if (CACHE.agents && Date.now() - CACHE.agentsAt < 4000) return CACHE.agents;
  const r = await magpie(['ls'], { timeoutMs: 12000 });
  const rows = r.ok ? parseAgents(r.stdout) : [];
  const out = { ok: r.ok, rows: rows, note: r.ok ? (rows.length ? '' : 'magpie 未发现本机 agent') : (r.note || 'magpie ls 失败') };
  CACHE.agents = out; CACHE.agentsAt = Date.now();
  return out;
}
async function profiles() {
  if (CACHE.profiles && Date.now() - CACHE.profilesAt < 4000) return CACHE.profiles;
  const r = await magpie(['profiles'], { timeoutMs: 8000 });
  let rows = r.ok ? parseProfiles(r.stdout) : [];
  if (!rows.length) {
    try {
      const doc = JSON.parse(fs.readFileSync(path.join(magpieHome(), 'profiles.json'), 'utf8')) || {};
      rows = Object.keys(doc).map(function (n) { return { name: n, current: false, summary: '' }; });
    } catch (e) { /* 无 profile */ }
  }
  const out = { ok: r.ok || rows.length > 0, rows: rows };
  CACHE.profiles = out; CACHE.profilesAt = Date.now();
  return out;
}
async function models(refresh) {
  if (!refresh && CACHE.models && Date.now() - CACHE.modelsAt < 300000) return CACHE.models;
  let rows = [];
  let source = '';
  const g = await gatewayJson('/v1/models', { timeoutMs: 4000 });
  if (g.ok && g.data && Array.isArray(g.data.data)) {
    rows = g.data.data.map(function (m) { return { id: String(m.id || ''), name: String(m.name || '') }; }).filter(function (m) { return m.id; });
    source = 'gateway';
  }
  if (!rows.length) {
    const r = await magpie(['models'], { timeoutMs: 20000 });
    if (r.ok) { rows = parseModels(r.stdout); source = 'cli'; }
  }
  /* 去重（网关会同时给 provider/model 与裸 id） */
  const seen = new Set();
  rows = rows.filter(function (m) { if (seen.has(m.id)) return false; seen.add(m.id); return true; })
    .sort(function (a, b) { return a.id.localeCompare(b.id); });
  const out = { ok: rows.length > 0, rows: rows, source: source, note: rows.length ? '' : '暂无可用模型（先在 magpie 添加 provider）' };
  CACHE.models = out; CACHE.modelsAt = Date.now();
  return out;
}
async function quota(refresh) {
  if (!refresh && CACHE.quota && Date.now() - CACHE.quotaAt < 60000) return CACHE.quota;
  let rows = [];
  let source = '';
  const g = await gatewayJson('/v1/magpie/quotas' + (refresh ? '' : '?kept=1'), { timeoutMs: refresh ? 20000 : 4000 });
  if (g.ok && g.data && Array.isArray(g.data.data)) {
    rows = g.data.data.map(normQuota);
    source = 'gateway';
  }
  if (!rows.length) {
    const r = await magpie(['quota', '--json'], { timeoutMs: 30000 });
    if (r.ok) {
      try {
        const j = JSON.parse(r.stdout);
        rows = (Array.isArray(j) ? j : (j && j.data) || []).map(normQuota);
        source = 'cli';
      } catch (e) { /* 解析失败保持空 */ }
    }
  }
  const out = { ok: rows.length > 0, rows: rows, source: source, fetchedAt: nowIso(), note: rows.length ? '' : '暂无配额读数（订阅/套餐未接入或网关未启动）' };
  CACHE.quota = out; CACHE.quotaAt = Date.now();
  return out;
}
async function usage(period) {
  const p = ['today', '7d', '30d', 'all'].indexOf(period) >= 0 ? period : '7d';
  const g = await gatewayJson('/v1/magpie/usage?period=' + encodeURIComponent(p), { timeoutMs: 8000 });
  if (g.ok) return { ok: true, source: 'gateway', data: normUsage(g.data) };
  return { ok: false, source: '', data: normUsage({}), note: g.note || '用量不可读' };
}

/* ---------------- 写 ---------------- */
async function switchModel(agentName, model) {
  const name = String(agentName || '').trim();
  const id = String(model || '').trim();
  if (!name) return { ok: false, code: 'bad_agent', note: '缺少 agent' };
  if (!MODEL_RE.test(id)) return { ok: false, code: 'bad_model', note: '模型名不合法（应为 provider/model）' };
  const a = await agents();
  const hit = a.rows.find(function (x) { return x.name.toLowerCase() === name.toLowerCase() || x.id === name.toLowerCase(); });
  if (!hit) return { ok: false, code: 'unknown_agent', note: '本机未发现该 agent：' + name.slice(0, 60) };
  const r = await magpie([hit.name, id], { timeoutMs: 20000 });
  CACHE.agentsAt = 0;
  return { ok: r.ok, code: r.ok ? '' : 'cli_failed', note: r.ok ? '' : (r.note || '切换失败'), detail: (r.text || r.errText || '').slice(0, 400) };
}
async function profileAction(action, name) {
  const n = String(name || '').trim();
  if (['use', 'save', 'rm'].indexOf(action) < 0) return { ok: false, code: 'bad_action', note: '未知 profile 动作' };
  if (!PROFILE_RE.test(n)) return { ok: false, code: 'bad_name', note: 'profile 名只允许字母数字、空格、点、下划线与短横线（≤40）' };
  const r = await magpie([action, n], { timeoutMs: 30000 });
  CACHE.profilesAt = 0; CACHE.agentsAt = 0;
  return { ok: r.ok, code: r.ok ? '' : 'cli_failed', note: r.ok ? '' : (r.note || '操作失败'), detail: (r.text || r.errText || '').slice(0, 400) };
}

/* ---------------- 调度 ---------------- */
/* 内置运行器只给只读/非交互模板；真实执行需页面二次确认（confirm:true）。
 * QoderCLI 沿用 scripts/lib/ai.js 的 headless 口径（禁全部内置工具）；Qwen 用 -p 读 stdin；
 * Claude 必须解析到真实二进制（本机 shell 函数不算）。 */
function builtinRuntimes() {
  const c = config.load();
  return [
    {
      id: 'qodercli', label: 'QoderCLI', agent: 'Qoder', bin: (c.bins && c.bins.qodercli) || 'qodercli',
      args: ['--no-session-persistence', '--mcp-config', '{"mcpServers":{}}', '--strict-mcp-config', '--setting-sources', 'user', '--tools', '', '-p'],
      note: '只读：禁用全部内置工具与 MCP', stdin: true
    },
    {
      id: 'qwen', label: 'Qwen Code', agent: 'Qwen Code', bin: 'qwen', args: ['-p'],
      note: '非交互文本输出；遵循 ~/.qwen 当前模型', stdin: true
    },
    {
      id: 'claude', label: 'Claude Code', agent: 'Claude Code', bin: 'claude', args: ['-p'],
      note: '非交互输出；遵循 Claude Code 当前模型', stdin: true
    }
  ];
}
function runtimes() {
  const map = new Map();
  builtinRuntimes().forEach(function (r) { map.set(r.id, r); });
  const extra = dispatchCfg().runtimes || [];
  extra.forEach(function (r) {
    map.set(r.id, Object.assign({}, map.get(r.id) || {}, r));
  });
  return Array.from(map.values()).map(function (r) {
    const b = config.resolveBin(r.bin);
    return {
      id: r.id, label: r.label, agent: r.agent || '', bin: r.bin, args: r.args || [], note: r.note || '',
      stdin: r.stdin !== false, available: b.exists, resolved: b.resolved
    };
  });
}
function envForChild() {
  const env = Object.assign({}, config.childEnv());
  for (const k of SCRUB) delete env[k];
  return env;
}
function trimJob(job, full) {
  const out = {
    id: job.id, runtime: job.runtime, runtimeLabel: job.runtimeLabel, agent: job.agent, model: job.model,
    status: job.status, startedAt: job.startedAt, endedAt: job.endedAt, ms: job.ms,
    code: job.code, timedOut: job.timedOut, promptPreview: job.promptPreview, promptLen: job.promptLen,
    output: full ? job.output : job.output.slice(-6000), error: job.error.slice(-2000),
    truncated: job.truncated
  };
  return out;
}
function activeCount() {
  let n = 0;
  JOBS.forEach(function (j) { if (j.status === 'running') n++; });
  return n;
}
function evict() {
  if (JOBS.size <= MAX_JOBS) return;
  const done = Array.from(JOBS.values()).filter(function (j) { return j.status !== 'running'; })
    .sort(function (a, b) { return String(a.endedAt || '').localeCompare(String(b.endedAt || '')); });
  while (JOBS.size > MAX_JOBS && done.length) JOBS.delete(done.shift().id);
}
function dispatch(input) {
  const body = input || {};
  if (body.confirm !== true) return { ok: false, code: 'need_confirm', note: '需要显式确认（confirm:true）后才能把任务交给 agent 执行' };
  const rt = runtimes().filter(function (r) { return r.id === body.runtime; })[0];
  if (!rt) return { ok: false, code: 'bad_runtime', note: '未知运行器' };
  if (!rt.available) return { ok: false, code: 'no_bin', note: '运行器未安装或不可执行：' + rt.label + '（' + rt.bin + '）' };
  const prompt = String(body.prompt == null ? '' : body.prompt);
  if (!prompt.trim()) return { ok: false, code: 'empty_prompt', note: '任务内容为空' };
  if (prompt.length > 20000) return { ok: false, code: 'too_long', note: '任务内容超长（≤20000 字符）' };
  const max = Math.max(1, Math.min(4, Number(dispatchCfg().maxConcurrent) || 2));
  if (activeCount() >= max) return { ok: false, code: 'busy', note: '已有 ' + max + ' 个任务在跑，稍后再派发' };

  const id = 'j' + Date.now().toString(36) + '-' + (++jobSeq);
  const job = {
    id: id, runtime: rt.id, runtimeLabel: rt.label, agent: String(body.agent || rt.agent || ''), model: String(body.model || ''),
    status: 'running', startedAt: nowIso(), endedAt: null, ms: null, code: null, timedOut: false,
    promptPreview: prompt.replace(/\s+/g, ' ').slice(0, 120), promptLen: prompt.length,
    output: '', error: '', truncated: false, child: null, killTimer: null
  };
  JOBS.set(id, job);
  evict();

  const finish = function (status, code, extra) {
    if (job.status !== 'running') return;
    job.status = status; job.code = code; job.endedAt = nowIso(); job.ms = Date.now() - new Date(job.startedAt).getTime();
    if (extra) job.error = (job.error ? job.error + '\n' : '') + extra;
    job.child = null;
    if (job.killTimer) { clearTimeout(job.killTimer); job.killTimer = null; }
  };
  const append = function (s, isErr) {
    const text = String(s || '');
    if (!text) return;
    if (job.output.length >= MAX_OUT) { job.truncated = true; return; }
    const room = MAX_OUT - job.output.length;
    const part = text.slice(0, room);
    job.output += part;
    if (isErr) job.error = (job.error + part).slice(-8000);
    if (part.length < text.length) job.truncated = true;
  };

  (async function () {
    /* 可选的模型覆盖：先经 magpie 落盘，再启动新进程读配置 */
    if (job.model) {
      const sw = await switchModel(job.agent, job.model);
      if (!sw.ok) { finish('error', 'switch_failed', '切换模型失败：' + (sw.note || sw.code)); return; }
    }
    let child;
    try {
      child = spawn(rt.resolved || rt.bin, rt.args, { cwd: os.tmpdir(), env: envForChild(), stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      finish('error', 'spawn_failed', String((e && e.message) || e).slice(0, 300));
      return;
    }
    job.child = child;
    const timeoutMs = Math.max(30000, Math.min(3600000, Number(dispatchCfg().timeoutMs) || 600000));
    job.killTimer = setTimeout(function () {
      job.timedOut = true;
      try { child.kill('SIGTERM'); } catch (e) { /* 已退出 */ }
      setTimeout(function () { try { child.kill('SIGKILL'); } catch (e) { /* 已退出 */ } }, 2000);
    }, timeoutMs);
    child.stdout.on('data', function (b) { append(b.toString('utf8'), false); });
    child.stderr.on('data', function (b) { append(b.toString('utf8'), true); });
    child.on('error', function (e) { finish('error', 'spawn_failed', String((e && e.message) || e).slice(0, 300)); });
    child.on('close', function (code, signal) {
      if (job.status !== 'running') return;
      if (job.timedOut) return finish('error', 'timeout', '执行超时（' + Math.round(timeoutMs / 1000) + 's），已终止');
      if (code === 0) return finish('ok', 0, '');
      finish('error', signal || code, '退出码 ' + (signal || code));
    });
    child.stdin.on('error', function () { /* CLI 不读 stdin 时 EPIPE 正常 */ });
    child.stdin.end(prompt);
  })();

  return { ok: true, job: trimJob(job, true) };
}
function cancelJob(id) {
  const job = JOBS.get(String(id || ''));
  if (!job) return { ok: false, code: 'not_found', note: '作业不存在' };
  if (job.status !== 'running') return { ok: false, code: 'done', note: '作业已结束' };
  job.status = 'cancelled'; job.endedAt = nowIso(); job.ms = Date.now() - new Date(job.startedAt).getTime();
  try { job.child && job.child.kill('SIGTERM'); } catch (e) { /* 已退出 */ }
  if (job.killTimer) { clearTimeout(job.killTimer); job.killTimer = null; }
  return { ok: true };
}
function jobs() {
  return Array.from(JOBS.values()).map(function (j) { return trimJob(j, false); })
    .sort(function (a, b) { return String(b.startedAt).localeCompare(String(a.startedAt)); });
}
function job(id) {
  const j = JOBS.get(String(id || ''));
  return j ? { ok: true, job: trimJob(j, true) } : { ok: false, code: 'not_found', note: '作业不存在或已清理' };
}
function clearJobs() {
  let n = 0;
  Array.from(JOBS.values()).forEach(function (j) { if (j.status !== 'running') { JOBS.delete(j.id); n++; } });
  return { ok: true, removed: n };
}

/* ---------------- 汇总 ---------------- */
async function state() {
  const b = binInfo();
  const a = b.exists ? await agents() : { ok: false, rows: [], note: '未安装 magpie' };
  const p = b.exists ? await profiles() : { ok: false, rows: [] };
  const g = await gatewayJson('/v1', { timeoutMs: 1200 });
  const info = (g.ok && g.data && typeof g.data === 'object') ? g.data : null;
  const ai = config.load().ai || {};
  return {
    ok: true,
    magpie: {
      installed: b.exists,
      bin: (config.load().bins || {}).magpie || 'magpie',
      resolved: b.resolved,
      gateway: gateway(),
      /* /v1 是网关自述端点：有 name/version/models 任一即认为在线（不同版本字段不完全一致） */
      online: !!(info && (info.name === 'magpie' || info.version || info.models != null)),
      version: (info && info.version) || '',
      modelCount: (info && Number(info.models)) || 0,
      configDir: magpieHome(),
      note: b.exists ? '' : '未安装 magpie；点击「安装」复制安装命令'
    },
    agents: a.rows,
    agentsNote: a.note || '',
    profiles: p.rows,
    ai: {
      engine: ai.engine || 'auto',
      model: ai.model || '',
      engines: (function () {
        const engines = require('../ai').engines();
        return { qodercli: !!engines.qodercli, dashscope: !!engines.dashscope, magpie: b.exists };
      })()
    },
    dispatch: {
      runtimes: runtimes(),
      jobs: jobs(),
      limits: { timeoutMs: Number(dispatchCfg().timeoutMs) || 600000, maxConcurrent: Number(dispatchCfg().maxConcurrent) || 2 }
    }
  };
}

module.exports = {
  parseAgents, parseProfiles, parseModels, normQuota, normUsage,
  state, agents, profiles, models, quota, usage,
  switchModel, profileAction,
  runtimes, dispatch, cancelJob, jobs, job, clearJobs,
  gateway, binInfo, magpieHome
};
