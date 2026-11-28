'use strict';
/*
 * Open Workbench · 三类健康检测（CLI / MCP / 本地 Cookie）→ data/health.js + data/health.json
 *
 * 只回答一个问题：现在还能不能取到数。按取数通道分三类，各类独立检测、独立降级：
 *   cli    本机 CLI 自管登录态（a1 / aliyun / ossutil / 钉钉 dws / 百炼）——跑各自的登录态子命令，
 *          解析身份与到期时间；规格登记在 assets/models/datasource-model.js CLI_CHECKS
 *   mcp    Qoder 连接器——scripts/lib/mcp.js 发现四处配置并按需握手（initialize + tools/list）
 *   cookie 本地 Cookie 直连内网平台——tools/fetch/gen_sysstatus.py 产出 data/sysstatus.json，本模块只读汇总
 *
 * 红线：未装 / 未配置的项整项隐藏（不渲染灰色行，与 caps「未配置即隐藏」同口径）；
 *       凭据值永不入快照——CLI 只落状态与非敏感身份字段，MCP 的 url query 与 env 值由 mcp.js 掩码，
 *       Cookie 层只有条数与域名，Node 侧全程不碰 Cookie。
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const config = require('./config');
const mcp = require('./mcp');
const scan = require('./scan');
const skills = require('./skills');
const MODEL = require('../../assets/models/datasource-model');

const ROOT = path.join(__dirname, '..', '..');
const DATA = path.join(ROOT, 'data');

function nowStamp() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function dotGet(obj, p) {
  let cur = obj;
  for (const k of String(p).split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[k];
  }
  return cur;
}
/* 子进程输出回传前脱敏：抹掉长 token 型 k=v 与疑似密钥行（CLI 输出偶发回显配置） */
function redact(text) {
  return mcp.redactTail(String(text || '').replace(/\b([A-Za-z0-9_-]{2,64})=([A-Za-z0-9%+/_.:-]{16,})/g, '$1=***'));
}
function lastJson(out) {
  const lines = String(out || '').trim().split('\n').filter(Boolean);
  /* dws 一类 CLI 会在 JSON 前打告警行，从后往前找第一个可解析的 JSON 块 */
  for (let i = lines.length; i > 0; i--) {
    const chunk = lines.slice(i - 1).join('\n');
    if (chunk[0] !== '{' && chunk[0] !== '[') continue;
    try { return JSON.parse(chunk); } catch (e) { /* 继续往前找 */ }
  }
  return null;
}

/* ---------------- 凭据解析（只在进程内使用，值永不入快照） ---------------- */
function credItem(name) {
  try { return require('../../tools/credctl.js').get(name); } catch (e) { return null; }
}
function credNames() {
  try { return require('../../tools/credctl.js').names(); } catch (e) { return []; }
}
/* LLM Key 口径与 scripts/okr_ai.js 一致：OW_LLM_API_KEY → DASHSCOPE_API_KEY → credctl（名字可被 lifecycle.ops.llm.cred 覆写） */
function llmKey() {
  if (process.env.OW_LLM_API_KEY) return process.env.OW_LLM_API_KEY;
  if (process.env.DASHSCOPE_API_KEY) return process.env.DASHSCOPE_API_KEY;
  const lc = config.readJson(path.join(ROOT, 'tools', 'lifecycle.json')) || {};
  const name = dotGet(lc, 'ops.llm.cred') || 'llm-api-key';
  const item = credItem(name);
  return (item && (item.password || item.apiKey || item.key || item.value || item.token)) || null;
}

/* ---------------- CLI 检测 ---------------- */
function binValue(cfg, name) {
  const b = (cfg && cfg.bins) || {};
  return b[name] || config.defaults().bins[name] || name;
}
function runExec(cmd, args, timeoutMs, env) {
  return new Promise(resolve => {
    const t0 = Date.now();
    execFile(cmd, args, { timeout: timeoutMs, cwd: ROOT, env: env || config.childEnv(), maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => resolve({
        ok: !err, ms: Date.now() - t0, out: String(stdout || ''), err: String(stderr || ''),
        code: err ? (err.code || 'ERR') : 0, timeout: !!(err && err.killed)
      }));
  });
}
/* 到期时间解析：ISO 串或 epoch 秒/毫秒 → epoch ms；解析不出返回 null */
function parseExpiry(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return v > 1e12 ? v : v * 1000;
  const t = Date.parse(String(v));
  return isFinite(t) ? t : null;
}
/* 单项检测：返回 null 表示「整项隐藏」（未装 / 未配置凭据 / 关联能力被关闭） */
async function checkCli(spec, ctx) {
  const cfg = ctx.cfg;
  if (spec.cap && ctx.capState && ctx.capState(spec.cap) !== 'ok') return null;
  if (spec.cred && !llmKey()) return null;
  const resolved = config.resolveBin(binValue(cfg, spec.bin || spec.k));
  if (!resolved.exists) return null;

  const base = {
    k: spec.k, name: spec.name, ico: spec.ico || '⌨️', group: 'cli',
    fix: spec.fix || '', fixCmd: spec.fixCmd || '', checkedAt: nowStamp()
  };
  if (spec.kind === 'http') {
    const key = llmKey();
    base.via = 'GET ' + spec.url + '（Bearer 由本机凭据注入，值不入快照）';
    const t0 = Date.now();
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), spec.timeoutMs || 15000);
      const res = await fetch(spec.url, { headers: { Authorization: 'Bearer ' + key }, signal: ctl.signal });
      clearTimeout(t);
      const ms = Date.now() - t0;
      if (res.status === 401 || res.status === 403) {
        return Object.assign(base, { status: 'expired', ms, note: 'HTTP ' + res.status + '：API Key 无效或已过期' });
      }
      if (!res.ok) return Object.assign(base, { status: 'down', ms, note: 'HTTP ' + res.status });
      let n = null;
      try { const j = await res.json(); n = Array.isArray(j.data) ? j.data.length : null; } catch (e) { /* 不解析也算通 */ }
      return Object.assign(base, { status: 'ok', ms, note: 'API Key 有效' + (n != null ? ' · ' + n + ' 个模型可用' : '') });
    } catch (e) {
      const msg = String((e && e.message) || e).split('\n')[0];
      return Object.assign(base, { status: 'down', ms: Date.now() - t0, note: /abort/i.test(msg) ? '请求超时' : '请求失败：' + msg.slice(0, 120) });
    }
  }

  const args = (spec.cmd || []).slice();
  base.via = (spec.bin || spec.k) + ' ' + args.join(' ');
  const r = await runExec(resolved.resolved, args, spec.timeoutMs || 20000);
  if (r.timeout) return Object.assign(base, { status: 'down', ms: r.ms, note: '命令超时（' + Math.round((spec.timeoutMs || 20000) / 1000) + 's）' });
  if (!r.ok) {
    return Object.assign(base, {
      status: 'down', ms: r.ms,
      note: redact(r.err || r.out) || ('命令退出码 ' + r.code)
    });
  }
  if (spec.out === 'json') {
    const j = lastJson(r.out);
    if (!j) return Object.assign(base, { status: 'degraded', ms: r.ms, note: '输出非 JSON，人工核对：' + redact(r.out) });
    if (spec.ok && !dotGet(j, spec.ok)) {
      return Object.assign(base, { status: 'expired', ms: r.ms, note: '未登录或登录态失效（' + spec.ok + ' 为空）' });
    }
    const identity = (spec.pick || []).map(([p, label]) => {
      const v = dotGet(j, p);
      return v == null || v === '' ? null : { label, value: String(v).slice(0, 80) };
    }).filter(Boolean);
    /* 身份已作为独立字段展示，note 只留身份之外的增量信息（到期时间 / 失效原因），避免页面重复一行 */
    const out = Object.assign(base, { status: 'ok', ms: r.ms, identity, note: identity.length ? '' : '登录态有效' });
    if (spec.expires) {
      const ms = parseExpiry(dotGet(j, spec.expires));
      if (ms != null) {
        out.expiresAt = new Date(ms).toISOString();
        const when = new Date(ms).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
        if (ms < Date.now()) { out.status = 'expired'; out.note = '登录态已过期（' + when + '）'; }
        else out.note = (out.note ? out.note + ' · ' : '') + '有效至 ' + when;
      }
    }
    return out;
  }
  /* 文本输出：按正则取计数（ossutil ls 的 Bucket Number is: N） */
  const [re, label, unit] = spec.match || [];
  const m = re ? new RegExp(re).exec(r.out) : null;
  if (re && !m) return Object.assign(base, { status: 'degraded', ms: r.ms, note: '输出格式变化，未匹配到 ' + (label || '计数') + '：' + redact(r.out) });
  return Object.assign(base, {
    status: 'ok', ms: r.ms, note: '',
    identity: m ? [{ label: label || '计数', value: m[1] + (unit || '') }] : []
  });
}
async function collectCli(ctx) {
  const cfg = ctx.cfg;
  /* 已接入项按开关过滤（config.integrations.cli 显式 false 即关闭：不再检测、不再进表） */
  const specs = MODEL.cliChecks().filter(s => scan.enabledOf(cfg, 'cli', s.k, true));
  const items = await Promise.all(specs.map(s => checkCli(s, ctx).catch(e => ({
    k: s.k, name: s.name, ico: s.ico || '⌨️', group: 'cli', status: 'down',
    note: '检测异常：' + String((e && e.message) || e).split('\n')[0].slice(0, 120),
    fix: s.fix || '', checkedAt: nowStamp()
  }))));
  /* 已开启的市场 CLI：以扫描结果出检测行（存在 + 版本） */
  const marketOn = ((ctx.scan && ctx.scan.cli) || [])
    .filter(i => !i.integrated && i.enabled)
    .map(i => scan.toCliRow(i));
  return items.filter(Boolean).concat(marketOn);
}

/* ---------------- Cookie 层（读 gen_sysstatus.py 产物，Node 不碰 Cookie） ---------------- */
function collectCookie(dataDir) {
  const dir = dataDir || DATA;
  const doc = config.readJson(path.join(dir, 'sysstatus.json'));
  const out = {
    status: 'unknown', source: null, platforms: [],
    note: '无登录态快照：npm run refresh 生成（tools/fetch/gen_sysstatus.py）',
    generatedAt: null
  };
  if (!doc) return out;
  out.generatedAt = doc.generatedAt || null;
  const c = doc.cookie;
  if (c && typeof c === 'object') {
    out.source = c.source || null;
    out.platforms = Array.isArray(c.platforms) ? c.platforms : [];
    out.status = out.source ? out.source.status : 'unknown';
    out.note = (out.source && out.source.note) || '';
    /* Cookie 接入扫描段（gen_sysstatus.py 域发现）：只有 host 与计数，无任何 Cookie 值 */
    if (c.scan && Array.isArray(c.scan.domains)) out.scan = c.scan;
    return out;
  }
  /* 旧快照（无 cookie 分组）：退化为按扁平键拼平台行，保证页面不空 */
  const plats = (config.readJson(path.join(ROOT, 'config', 'platforms.json')) || {}).platforms || [];
  const flat = { crd: 'crd', devata: 'devata', opportunity: 'opportunity' };
  out.platforms = plats.map(p => {
    const k = flat[p.key];
    const e = k ? doc[k] : null;
    return {
      key: p.key, name: p.name, domain: p.domain, renew: p.renew, usedBy: p.usedBy || [],
      status: e ? e.status : 'unknown', note: e ? (e.note || '') : '旧快照未逐平台判活',
      cookieCount: e && e.cookieCount != null ? e.cookieCount : null, checkedAt: e ? e.checkedAt : null
    };
  });
  out.status = doc.kunpeng ? doc.kunpeng.status : 'unknown';
  out.source = doc.kunpeng ? { mode: null, status: doc.kunpeng.status, cookieCount: doc.kunpeng.cookieCount, domainCount: doc.kunpeng.domainCount, note: doc.kunpeng.note } : null;
  out.note = (doc.kunpeng && doc.kunpeng.note) || '';
  return out;
}

/* ---------------- MCP 层 ---------------- */
/* live: 'none'（只发现不握手）| 'effective'（只握生效来源里的项，默认）| 'all' */
async function collectMcp(ctx) {
  const cfg = ctx.cfg;
  const live = ((cfg.mcp || {}).live) || 'effective';
  const disc = mcp.discover(cfg);
  const snap = {
    sources: disc.sources, summary: disc.summary, servers: disc.servers,
    live: live, checkedAt: nowStamp(), results: []
  };
  if (live === 'none' || ctx.skipMcpLive) return mergeMcp(snap);
  const r = await mcp.checkAll({
    cfg, discover: disc, all: live === 'all',
    concurrency: (cfg.mcp || {}).concurrency || 4,
    timeoutMs: (cfg.mcp || {}).timeoutMs || 25000,
    budgetMs: (cfg.mcp || {}).liveBudgetMs || 90000
  });
  snap.results = r.results;
  snap.liveMs = r.ms;
  snap.skipped = r.skipped;
  return mergeMcp(snap);
}
/* 把握手结果并进 servers（页面只消费一份列表） */
function mergeMcp(snap) {
  const byName = {};
  for (const r of snap.results || []) byName[r.name] = r;
  snap.servers = snap.servers.map(s => {
    const r = byName[s.name];
    if (!r) return Object.assign({}, s, { status: s.disabled ? 'disabled' : s.valid ? 'unknown' : 'unconfigured', note: s.disabled ? '配置里已禁用' : s.valid ? '未握手 · 页面点「重新检测」' : '定义缺 command / url' });
    return Object.assign({}, s, { status: r.status, note: r.note, toolCount: r.toolCount, tools: r.tools, ms: r.ms, checkedAt: r.checkedAt, serverInfo: r.server });
  });
  /* 排序：生效项在前；同生效性内 ok → 故障（按严重度）→ 安静态（未握手 / 已禁用）。
   * 已禁用是「主动关掉」不是故障；unauthorized（HTTP 型命令行恒 401）是「宿主授权型」，
   * 命令行本来就验不了，不是故障——都排在故障之后，别把真正坏掉的项挤下去。 */
  const order = { ok: 0, down: 1, error: 2, degraded: 3, expired: 4, unknown: 5, unauthorized: 6, unconfigured: 7, disabled: 8 };
  snap.servers.sort((a, b) => {
    if (a.effective !== b.effective) return a.effective ? -1 : 1;
    const d = (order[a.status] == null ? 9 : order[a.status]) - (order[b.status] == null ? 9 : order[b.status]);
    return d !== 0 ? d : a.name.localeCompare(b.name);
  });
  snap.summary = Object.assign({}, snap.summary, {
    ok: snap.servers.filter(s => s.status === 'ok').length,
    /* 故障只算 down / error；unauthorized 单独记 hostAuth（需宿主授权，命令行不可验证） */
    failed: snap.servers.filter(s => ['down', 'error'].indexOf(s.status) >= 0).length,
    hostAuth: snap.servers.filter(s => s.status === 'unauthorized').length,
    tools: snap.servers.reduce((n, s) => n + (s.toolCount || 0), 0)
  });
  return snap;
}

/* ---------------- 汇总与落盘 ---------------- */
/* 本机技能扫描：纯只读目录 + frontmatter，66ms 量级，不做任何握手（对齐 scan.js 的红线口径） */
function collectSkills(ctx) {
  const disc = skills.discover(ctx.cfg);
  return { sources: disc.sources, skills: disc.skills, summary: disc.summary, checkedAt: nowStamp() };
}
/* 引入成功后只重扫技能并并回上一份快照：不跑 CLI/MCP/scan，失败不阻塞引入结果 */
function refreshSkills(prev) {
  const snap = Object.assign({}, prev || {});
  snap.skills = collectSkills({ cfg: config.load() });
  if (!Array.isArray(snap.groups)) {
    snap.groups = MODEL.healthGroups().map(g => ({ id: g.id, t: g.t, ico: g.ico, d: g.d, runner: g.runner, registry: g.registry }));
  }
  if (!snap.generatedAt) snap.generatedAt = nowStamp();
  return recount(snap);
}
async function collect(opts) {
  const o = opts || {};
  const cfg = o.cfg || config.load();
  const ctx = { cfg, capState: o.capState || null, skipMcpLive: !!o.skipMcpLive };
  /* 扫描（CLI 市场 / Agent 应用）与 MCP 握手并行起步；CLI 检测等扫描结果（市场行依赖它） */
  const mcpP = collectMcp(ctx);
  const scn = await scan.scanAll(cfg);
  ctx.scan = scn;
  const [cli, mcpSnap] = await Promise.all([collectCli(ctx), mcpP]);
  const cookie = collectCookie();
  const sk = collectSkills(ctx);
  /* unauthorized 不算坏：HTTP 型 MCP 需宿主 OAuth，命令行握手恒 401 是预期而非故障 */
  const bad = s => ['down', 'error', 'expired'].indexOf(s) >= 0;
  return {
    generatedAt: nowStamp(),
    generatedBy: o.by || 'scripts/lib/health.js',
    groups: MODEL.healthGroups().map(g => ({ id: g.id, t: g.t, ico: g.ico, d: g.d, runner: g.runner, registry: g.registry })),
    cli, mcp: mcpSnap, cookie, skills: sk,
    /* 本机接入扫描：cli / agents 只含已装项（未装即隐藏），enabled 为生效开关 */
    scan: { checkedAt: scn.checkedAt, cli: scn.cli, agents: scn.agents },
    counts: Object.assign(countsOf({ cli, mcp: mcpSnap, cookie, skills: sk, scan: scn }), {})
  };
}
/* counts 单一算法：collect 与 recount 共用，避免两处各写一份后漂移 */
function countsOf(s) {
  const bad = x => ['down', 'error', 'expired'].indexOf(x) >= 0;
  const cli = s.cli || [], mcp = s.mcp || { servers: [], summary: {} }, cookie = s.cookie || { platforms: [] };
  const scn = s.scan || {}, sk = s.skills || { skills: [], summary: {} }, sum = sk.summary || {};
  const list = Array.isArray(sk.skills) ? sk.skills : [];
  return {
    cli: cli.length, cliOk: cli.filter(x => x.status === 'ok').length, cliBad: cli.filter(x => bad(x.status)).length,
    mcp: (mcp.servers || []).length, mcpOk: (mcp.servers || []).filter(x => x.status === 'ok').length,
    mcpBad: (mcp.servers || []).filter(x => bad(x.status)).length, mcpNotLoaded: (mcp.summary || {}).notLoaded || 0,
    cookie: (cookie.platforms || []).length, cookieOk: (cookie.platforms || []).filter(p => p.status === 'ok').length,
    cookieBad: (cookie.platforms || []).filter(p => bad(p.status)).length,
    agents: (scn.agents || []).length, agentsOn: (scn.agents || []).filter(a => a.enabled).length,
    cliFound: (scn.cli || []).length,
    skills: sum.total != null ? sum.total : list.length,
    skillsOk: sum.ok != null ? sum.ok : list.filter(x => x.status === 'ok').length,
    skillsEffective: sum.effective != null ? sum.effective : list.filter(x => x.effective).length,
    skillsNotLoaded: sum.notLoaded != null ? sum.notLoaded : list.filter(x => !x.effective).length,
    skillsReusable: sum.reusable != null ? sum.reusable : list.filter(x => x.reusable).length,
    skillsBroken: sum.broken != null ? sum.broken : list.filter(x => x.status === 'broken-link').length
  };
}
/* 分组重检后按最终段落重算 counts：桥把 prev 的 mcp / cookie / skills 段并回快照时，
 * collect 时的计数是基于「未握手 / 未重跑」结果的，不重算就会与明细脱节。 */
function recount(snap) {
  snap.counts = countsOf(snap);
  return snap;
}
function atomicWrite(fp, text) {
  const tmp = fp + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, fp);
}
/* 落 data/health.js（window.__SA_HEALTH__）+ data/health.json；调用方负责盖 _owner 戳 */
function write(snap, dataDir) {
  const dir = dataDir || DATA;
  fs.mkdirSync(dir, { recursive: true });
  atomicWrite(path.join(dir, 'health.js'),
    '// Open Workbench · 五类健康快照（CLI / MCP / Cookie / Agent 应用 / 本地技能，由 scripts/lib/health.js 生成，无凭据值）\nwindow.__SA_HEALTH__ = ' + JSON.stringify(snap) + ';\n');
  atomicWrite(path.join(dir, 'health.json'), JSON.stringify(snap, null, 1));
  return snap;
}

module.exports = {
  collect, write, recount, collectCli, collectCookie, collectMcp, refreshSkills, mergeMcp, checkCli,
  llmKey, credNames, lastJson, redact, parseExpiry, nowStamp, DATA, ROOT
};
