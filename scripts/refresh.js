#!/usr/bin/env node
/*
 * Open Workbench · 数据刷新编排（零依赖，一次性执行，替代旧 server.js 常驻自愈）
 *
 * 编排九组数据源（各源独立降级，单源失败退出码仍为 0）：
 *   data 组     a1 CLI + Chrome CDP + 配置探针（config.json probes）+ QoderWake daemon 探测
 *               + gen_sysstatus.py 登录态快照 → data/data.js + data/data.json + data/sysstatus.js
 *               + 四类健康检测（CLI 登录态 / MCP 连接器 / Cookie 逐平台 / Agent 应用扫描，scripts/lib/health.js + lib/scan.js）
 *               → data/health.js + data/health.json（health.html 唯一数据源）
 *   okr 组      tools/fetch/fetch_okr.py（CRD + 述职挂载）→ data/okr.json + data/okr.js（补 _fetchedAt）
 *   cust 组     tools/fetch/ecid_fetch.py + profiles_fetch.py（鲲鹏/企典画像）
 *               → data/cust_profiles.js（__CUST_PROFILES__ / __CUST_POOL__ / __CUST_FETCHED_AT__）
 *   custusage 组 tools/fetch/cust_usage_fetch.py（FBI 616045「客户资源保有量明细」按客户 GC 分区取样，
 *               限流窗口内重复取样 + 同数据日缓存合并）→ data/cust_usage.js（__CUST_USAGE__）
 *               依赖 cust 组快照定客户池；排在 cust 之后
 *   campaign 组 scripts/lib/campaign.js（tools/campaign.json 人工口径 + FBI 看板实时指标 via CDP 9222，可选）
 *               → data/campaign.js（__CAMPAIGN__；未配置不写快照，战役区块由页面隐藏）
 *   custfiles 组 tools/sync/aitable_custfiles_sync.js（钉钉 AI 表格「客户文件清单」→ 按子目录聚合，仅文档/笔记）
 *               → data/cust_files.js + cust_files.json + cust_files_status.js（__CUST_FILES__）
 *               依赖 cust 组快照 data/cust_profiles.js 定客户池；并行执行，最坏用上一轮池键集
 *   leads 组    tools/sync/aitable_leads_sync.js（钉钉 AI 表格「拓新企业清单」，lead-radar 写入，只读拉取）
 *               → data/leads.js + leads.json + leads-status.js（__LEADS__）
 *   ainews 组   tools/sync/aitable_ainews_sync.js（钉钉 AI 表格「拓新原始数据」新闻流，AI 宽口径过滤 + 标题去重，只读拉取）
 *               → data/ai-news.js + ai-news.json + ai-news-status.js（__AI_NEWS__）
 *   relations 组 tools/sync/aitable_relations_sync.js（钉钉 AI 表格「协作关系表」合作人台账，只读拉取）
 *               → data/relations.js + relations.json + relations-status.js（__RELATIONS__）
 *   dingtalk 组 tools/fetch/fetch_dingtalk.js（dws CLI 扫钉钉会话/消息 + 客户/BTE 打标 + 待办提取）
 *               → data/dingtalk.json + data/dingtalk.js（__DINGTALK__）
 *   ppl 组      tools/fetch/ppl_fetch.py（鲲鹏商务项目）→ tools/inbox/ppl_records.json → data/ppl.js（__PPL__）
 *   presales 组 scripts/lib/lifecycle/presales.js（QoderWake 端点 + Obsidian 元数据 + DWS 知识库）→ data/presales.js（__PRESALES__）
 *   ops 组      scripts/lib/lifecycle/ops.js（钉群 AI 概要；消息只驻内存不落盘）→ data/ops.js（__OPS__）
 *               同组先跑 tools/fetch/minutes_fetch.js（dws minutes；只取摘要/待办）→ data/minutes.js（__MINUTES__）
 *   todo 组     scripts/lib/todo（本机快照聚合）；写快照前先跑 scripts/lib/oppty/inbound
 *               （群聊/微信/听记 → 客户找过来未立项）→ data/oppty.js（__OPPTY__）
 *   worklog 组  钉钉 AI 表格增量同步（未配置时回退本地历史清单）→ data/worklog.js + worklog.json
 *   cases 组    tools/fetch/cases_fetch.js（Code 平台 a1 + OSS ossutil 发布的 HTML-PPT 案例，按源 last-good）
 *               → data/cases.js + cases.json（__CASES__）
 *   industry 组 tools/fetch/industry_fetch.js（Qoder 会话自动发现 + tools/industry.json 人工口径 + 沙龙视频挂载）
 *               → data/industry.js + industry.json（__INDUSTRY__）
 *   qwc 组      tools/fetch/qwc_fetch.js（千问办公官方案例弹药库 Excel + 同层素材树，零依赖解析）
 *               → data/qwc.js + qwc.json + qwc.index.json（__QWC__；素材只建 token 索引，不复制）
 *   aitable 组  tools/fetch/aitable_daily_fetch.js（钉钉 AI 表格「Agent&MaaS日报」，按数据日期取最新分区）
 *               → data/aitable_daily.js（__AITABLE_DAILY__；驾驶舱首屏，核心指标历史收为 trend）
 *   team 组     tools/fetch/team_fetch.js（钉钉日志收件箱 = 我能看到的团队周报/日报 + AI 整体判定，
 *               角色归类消费 relations 快照；判定按素材 hash 缓存，失败降级不阻断）
 *               → data/team.js + data/team.json（__TEAM__）
 *   ledger 组   tools/fetch/customer_ledger_fetch.js（钉钉电子表格「客户台账」团队台账 + 成员分表，
 *               按事项ID 去重合并；只落事实，刷新进程不写 AI 结论）
 *               → data/customer_ledger.js + customer_ledger.json（__CUSTOMER_LEDGER__）
 *   crs 组      tools/fetch/crs_report_fetch.js（CRS MaaS 资源报备：宿主侧产出的 inbox tools/inbox/crs_reports.json → 归一）
 *               → data/crs_reports.js（__CRS_REPORTS__）；本机自持 token 调 CRS 恒 [403/1008]，不在刷新进程内直连
 *
 * 用法：npm run refresh [-- --only data|okr|cust|custusage|campaign|custfiles|leads|ainews|relations|ppl|presales|ops|dingtalk|team|ledger|wechat|worklog|cases|industry|qwc|aitable|crs]
 * 触发：手动，或 Qoder schedule 定时调 npm run refresh；个人中心 / 账号菜单经本地桥 POST /refresh
 * 契约：所有快照原子写（.tmp → renameSync）；Chrome cookie 只在 Python 侧，Node 不碰凭据。
 * 账号：按当前登录用户（~/.open-workbench/active.json）向子进程注入 OW_PROFILE_FILE / OW_USER_ID / CHROME_PROFILE
 *       （Python 抓取器据此选 Cookie 来源）；每份快照写 _owner:{empId,nick,at}，刷新后写 data/.owner.json；
 *       okr 组成功后把 CRD 人员信息（头像 / 部门 / 职位 / 邮箱）补全进当前用户 profile。无登录用户时照常运行（打印 warning）。
 * 配置：bin 路径 / CDP / 刷新组开关 / 超时 经 scripts/lib/config.js（env > ~/.open-workbench/config.json > 默认值）。
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const config = require('./lib/config');
const profile = require('./lib/profile');
const userspace = require('./lib/userspace');
const campaign = require('./lib/campaign');
const site = require('./lib/site');
const caps = require('./lib/caps');
const capsdoc = require('./lib/capsdoc');
const health = require('./lib/health');
const util = require('./lib/util');
const MODEL = require('../assets/models/datasource-model');
/* 刷新组 = 核心组 + 已启用包声明的组（--only 与白名单同源）；包组没有核心 runner，交由包内后端 */
let PACK_GROUPS = [];
try { PACK_GROUPS = require('./lib/plugins').groupIds({}); } catch (e) { /* 插件目录不可读按空处理 */ }
const ALL_GROUPS = PACK_GROUPS.filter(g => config.GROUPS.indexOf(g) < 0).reduce((a, g) => a.concat(g), config.GROUPS.slice());

const ROOT = path.join(__dirname, '..');
const DATA = path.join(ROOT, 'data');
/* 运行期配置：main() 开头按当前用户重算（模块被测试 require 时不读用户目录） */
const RUN = { cfg: config.defaults(), env: { ...process.env, PATH: config.childPath() }, owner: null };
const a1Bin = () => config.expand(RUN.cfg.bins.a1);
const pyBin = () => config.expand(RUN.cfg.bins.python3) || 'python3';
const chromeCdp = () => RUN.cfg.browser.cdp;
/* 超时：config.refresh.timeoutSec[group]（10–7200 秒）覆盖脚本内置值 */
const tmo = (group, defMs) => {
  const v = Number(((RUN.cfg.refresh || {}).timeoutSec || {})[group]);
  return isFinite(v) && v >= 10 ? v * 1000 : defMs;
};
const WAKE_PORT_FILE = path.join(os.homedir(), '.qoderwake/run/daemon.port');
const WAKE_PORT_DEFAULT = 19820;

/* ---------------- 能力门控（caps，main 开头 evaluate） ---------------- */
const capState = id => (RUN.caps[id] || {}).state || 'unconfigured';
/* 组级状态：组内全部 disabled → disabled；没有一个 ok → unconfigured；否则可跑（data 组常驻，仅内部跳子项） */
function groupCapState(g) {
  const ids = MODEL.caps.filter(c => c.grp === g).map(c => c.id);
  if (!ids.length) return 'ok';
  const ss = ids.map(capState);
  if (ss.every(s => s === 'disabled')) return 'disabled';
  if (ss.every(s => s !== 'ok')) return 'unconfigured';
  return 'ok';
}
function capLabel(g) { return MODEL.caps.filter(c => c.grp === g).map(c => c.t).join(' ＋ ') || g; }
function capFixHint(g) {
  return MODEL.caps.filter(c => c.grp === g)
    .flatMap(c => ((RUN.caps[c.id] || {}).missing || []).map(m => m.fix))
    .slice(0, 3).join('；') || '依赖未就绪';
}

/* ---------------- 基础工具 ---------------- */
function nowStamp() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  const tz = -d.getTimezoneOffset(), sg = tz >= 0 ? '+' : '-', ah = p(Math.floor(Math.abs(tz) / 60)), am = p(Math.abs(tz) % 60);
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}${sg}${ah}${am}`;
}
function readJson(fp) {
  try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; }
}
/* 空占位（[] / {}）不算「有旧数据」：空占位残留不应把未配置误判成降级 */
function hasData(fp) {
  const v = readJson(fp);
  if (v == null) return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'object') return Object.keys(v).length > 0;
  return true;
}
/* 「有旧快照」判定（§2.3）：快照 _fetchedAt 非空——init 铺的空占位与 existsSync 均不算 */
function snapHasData(file) {
  const v = readJson(path.join(DATA, file));
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  return !!(v._fetchedAt || v.fetchedAt);
}
/* 原子写（tmp 带 pid，见 scripts/lib/util.js） */
const atomicWrite = util.atomicWrite;
/* spawn ENOENT → 可执行文件不存在，指路 doctor（原始 "spawn xxx ENOENT" 不好懂） */
function spawnNote(err, bin) {
  if (err && err.code === 'ENOENT') return '未找到 ' + bin + '，请运行 npm run doctor 检查可执行文件配置';
  return String((err && err.message) || err || '').split('\n')[0];
}

/* ---------------- 账号：当前用户 / 快照归属 ---------------- */
/* 当前用户：bridge 注入的 OW_USER_ID 优先，其次 active.json；无用户返回 null（照常刷新） */
function resolveOwner() {
  const a = profile.activeGet();
  const id = process.env.OW_USER_ID || (a && a.empId);
  if (!id || !profile.validEmp(String(id))) return null;
  const p = profile.load(String(id));
  return { empId: String(id), nick: (p && p.user && (p.user.nick || p.user.realName)) || '' };
}
function ownerStamp() { return RUN.owner ? { empId: RUN.owner.empId, nick: RUN.owner.nick, at: nowStamp() } : null; }
function withOwner(data) {
  const o = ownerStamp();
  if (o && data && typeof data === 'object' && !Array.isArray(data)) data._owner = o;
  return data;
}
/* 子脚本自写的快照（sysstatus / dingtalk / worklog）：按行定位 window.<G> = {...}; 补 _owner，解析失败则原样保留 */
function stampOwnerFile(file, globalName) {
  const o = ownerStamp();
  const fp = path.join(DATA, file);
  if (!o || !fs.existsSync(fp)) return false;
  const lines = fs.readFileSync(fp, 'utf8').split('\n');
  const head = 'window.' + globalName;
  let hit = false;
  for (let i = 0; i < lines.length; i++) {
    const m = /^(window\.[A-Za-z0-9_$]+\s*=\s*)(\{.*\});?\s*$/.exec(lines[i]);
    if (!m || m[1].replace(/\s*=\s*$/, '') !== head) continue;
    try { const d = JSON.parse(m[2]); d._owner = o; lines[i] = m[1] + JSON.stringify(d) + ';'; hit = true; } catch (e) { /* 非纯 JSON 字面量：跳过 */ }
    break;
  }
  if (hit) atomicWrite(fp, lines.join('\n'));
  return hit;
}
function stampOwnerJson(file) {
  const o = ownerStamp(), fp = path.join(DATA, file);
  const d = o && readJson(fp);
  if (!d || typeof d !== 'object' || Array.isArray(d)) return false;
  d._owner = o;
  atomicWrite(fp, JSON.stringify(d, null, 2));
  return true;
}
/* okr 成功后身份补全：CRD 执行人信息（同一工号才合并）→ profile.user（头像备用 / 部门 / 职位 / 邮箱） */
function enrichIdentity(okr) {
  if (!RUN.owner || !okr || !okr.user) return false;
  const u = okr.user;
  if (String(u.openId || '') !== RUN.owner.empId) return false;
  const p = profile.load(RUN.owner.empId);
  if (!p) return false;
  const add = {
    avatarAlt: u.avatarUrl, dept: u.dept, deptShort: u.deptShort, deptNo: u.deptNo, bu: u.bu,
    job: u.job, email: u.email, isManager: typeof u.isManager === 'boolean' ? u.isManager : undefined
  };
  let changed = false;
  for (const [k, v] of Object.entries(add)) {
    if (v == null || v === '' || p.user[k] === v) continue;
    if (k === 'avatarAlt' && !/^https:\/\/[a-z0-9.-]+\//i.test(String(v))) continue;  /* 头像只收 https 绝对地址 */
    p.user[k] = v; changed = true;
  }
  if (changed) profile.save(RUN.owner.empId, p);
  return changed;
}
function runPy(script, timeoutMs) {
  return new Promise(resolve => {
    const t0 = Date.now();
    /* py 全部在 tools/fetch/（sync 侧 py 只有 okr_write，由 bridge/okr_sync 直呼） */
    execFile(pyBin(), [path.join(ROOT, 'tools', 'fetch', script)],
      { timeout: timeoutMs, cwd: ROOT, env: RUN.env, maxBuffer: 24 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const ms = Date.now() - t0;
        /* note 只在失败时用：成功路径（err 为 null、stderr 为空）不该去碰 err.message */
        if (err) {
          const note = err.code === 'ENOENT'
            ? spawnNote(err, pyBin())
            : String(stderr || err.message || '').trim().split('\n').slice(-1)[0];
          resolve({ ok: false, ms, note, out: String(stdout || ''), err: String(stderr || '') });
          return;
        }
        resolve({ ok: true, ms, note: String(stdout || '').trim().split('\n').pop(), out: String(stdout || '') });
      });
  });
}
function runNodeJson(script, timeoutMs) {
  return new Promise(resolve => {
    const t0 = Date.now();
    execFile(process.execPath, [path.join(ROOT, 'scripts', 'lib', 'lifecycle', script)],
      { timeout: timeoutMs, cwd: ROOT, env: RUN.env, maxBuffer: 24 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const ms = Date.now() - t0;
        if (err) { resolve({ ok: false, ms, note: String(stderr || err.message || '').trim().split('\n').slice(-1)[0] }); return; }
        try { resolve({ ok: true, ms, data: JSON.parse(stdout) }); }
        catch (e) { resolve({ ok: false, ms, note: '子脚本 JSON 输出解析失败' }); }
      });
  });
}

/* ---------------- data 组：探针聚合（迁自 server.js buildData） ---------------- */
function getAoneRepos() {
  return new Promise(resolve => {
    execFile(a1Bin(), ['repo', 'list', '-f', 'json', '--per-page', '20', '--order-by', 'last_activity_at'],
      { timeout: 8000, env: RUN.env },
      (err, stdout) => {
        if (err) { resolve({ status: 'error', note: 'a1 CLI 调用失败：' + spawnNote(err, a1Bin()), repos: [] }); return; }
        try {
          const arr = JSON.parse(stdout);
          const repos = arr.map(r => ({
            name: (r.pathWithNamespace || '').split('/').pop() || r.nameWithNamespace,
            path: r.pathWithNamespace,
            desc: r.description || r.nameWithNamespace,
            lastActivityAt: (r.lastActivityAt || '').slice(0, 10),
            webUrl: r.webUrl && r.webUrl.length ? r.webUrl : `https://code.example.com/${r.pathWithNamespace}`
          }));
          resolve({ status: 'ok', repos });
        } catch (e) { resolve({ status: 'error', note: 'a1 输出解析失败', repos: [] }); }
      });
  });
}
async function getChromeTabs() {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 1500);
    const res = await fetch(chromeCdp(), { signal: ctrl.signal });
    clearTimeout(t);
    const arr = await res.json();
    const tabs = arr.filter(x => x.type === 'page').map(x => ({ title: x.title, url: x.url, selected: false }));
    return { status: 'ok', tabs };
  } catch (e) {
    return { status: 'degraded', note: 'Chrome 未开启调试端口(9222)。以调试端口重启 Chrome 后可实时。', tabs: [] };
  }
}
async function probeHttp(url, ms) {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), ms);
    const res = await fetch(url, { signal: ctrl.signal, redirect: 'manual' });
    clearTimeout(t);
    return { status: 'ok', http: res.status };
  } catch (e) {
    return { status: 'down', note: String(e && e.message || e).split('\n')[0] };
  }
}
/* 配置探针（config.json probes）：快照项附 name/fix，health 页按快照动态渲染检测行 */
async function probeOne(p) {
  const r = await probeHttp(p.url, p.ms || 2000);
  const out = { status: r.status, name: p.name || p.k, fix: p.fix || '', checkedAt: nowStamp() };
  if (r.http != null) out.http = r.http;
  if (r.note) out.note = r.note;
  if (r.status === 'ok' && Array.isArray(p.okCodes) && p.okCodes.length && p.okCodes.indexOf(r.http) < 0) {
    out.status = 'degraded';
    out.note = 'HTTP ' + r.http + '（期望 ' + p.okCodes.join('/') + '）';
  }
  return out;
}
/* QoderWake daemon：端口读 ~/.qoderwake/run/daemon.port（回退 19820），探 /api/health */
async function probeWakeDaemon() {
  let port = WAKE_PORT_DEFAULT;
  try { const v = parseInt(String(fs.readFileSync(WAKE_PORT_FILE, 'utf8')).trim(), 10); if (v > 0) port = v; } catch (e) { /* 回退默认 */ }
  const url = `http://127.0.0.1:${port}`;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 2000);
    const res = await fetch(`${url}/api/health`, { signal: ctrl.signal });
    clearTimeout(t);
    return { status: res.ok ? 'ok' : 'degraded', port, url, http: res.status, note: res.ok ? 'daemon 在线（/api/health ' + res.status + '）' : '/api/health HTTP ' + res.status, checkedAt: nowStamp() };
  } catch (e) {
    return { status: 'down', port, url, note: 'daemon 未连通（' + String(e && e.message || e).split('\n')[0] + '）', checkedAt: nowStamp() };
  }
}
/* 静态快照段（knowledge/repos/agents）：继承 data/data.json 现快照（v1 根级迁移已完结） */
function inheritStatic() {
  const snap = readJson(path.join(DATA, 'data.json'));
  return {
    chromeTabsFallback: (snap && snap.chromeTabs) || [],
    knowledge: (snap && snap.knowledge) || [],
    repos: (snap && snap.repos) || [],
    agents: (snap && snap.agents) || { status: 'offline', roster: [] }
  };
}
async function refreshData(results) {
  const t0 = Date.now();
  const statics = inheritStatic();
  /* 探针：内置健康键固定保留；其余由 config.json probes 驱动（k 与内置键冲突的项已由 sanitize 拒绝，此处兜底跳过） */
  const probeCfg = (RUN.cfg.probes || []).filter(p => config.PROBE_BUILTIN.indexOf(p && p.k) < 0);
  const skipped = (RUN.cfg.probes || []).length - probeCfg.length;
  if (skipped > 0) results.push({ name: 'probes', status: 'ok', ms: 0, out: skipped + ' 个探针与内置健康键同名，已跳过' });
  /* 能力门控子项：a1（aone 能力）/ daemon（wake 能力）未就绪时不发探测，沿旧值并记 unconfigured/disabled */
  const prevData = readJson(path.join(DATA, 'data.json')) || {};
  const mid = s => (s === 'unconfigured' || s === 'disabled') ? s : 'error';
  const [aone, chrome, crd, dyn, daemon] = await Promise.all([
    capState('aone') === 'ok' ? getAoneRepos()
      : { status: capState('aone'), note: '能力未就绪（' + capFixHint('aone') + '），跳过 a1', repos: prevData.aoneRepos || [] },
    getChromeTabs(),
    probeHttp('https://crd.example.com/', 2500),
    Promise.all(probeCfg.map(probeOne)),
    capState('wake') === 'ok' ? probeWakeDaemon()
      : { status: capState('wake'), note: '能力未就绪（' + capFixHint('wake') + '），跳过 daemon 探测', port: 0, url: '', checkedAt: nowStamp() }
  ]);
  const dynHealth = {};
  probeCfg.forEach((p, i) => { dynHealth[p.k] = dyn[i]; });

  const chromeOk = chrome.status === 'ok';
  const data = {
    generatedAt: nowStamp(),
    generatedBy: 'npm run refresh · 数据刷新编排',
    _fetchedAt: nowStamp(),
    syshealth: {
      chrome: chromeOk ? { status: 'ok', note: 'CDP 9222 已连接' } : { status: 'degraded', note: chrome.note },
      a1: aone.status === 'ok' ? { status: 'ok', note: (aone.repos || []).length + ' 库可列出' } : { status: mid(aone.status), note: aone.note },
      ...dynHealth,
      crd: crd,
      qoderwake: daemon.status === 'ok'
        ? { status: 'ok', note: daemon.note }
        : daemon.status === 'degraded' ? { status: 'degraded', note: daemon.note }
          : { status: mid(daemon.status) === 'error' ? 'down' : mid(daemon.status), note: daemon.note }
    },
    daemons: { qoderwake: daemon },
    sources: {
      chromeTabs: chromeOk ? { status: 'ok', via: 'CDP 9222' } : { status: 'degraded', via: 'CDP 9222', note: chrome.note },
      aoneRepos: aone.status === 'ok' ? { status: 'ok', via: 'a1 CLI' } : { status: mid(aone.status), via: 'a1 CLI', note: aone.note },
      knowledge: { status: 'snapshot', via: 'QMind（无本地直连，继承快照）' },
      repos: { status: 'snapshot', via: 'Codeup（无本地直连，继承快照）' },
      agents: (statics.agents && statics.agents.status) ? { status: 'snapshot', via: 'QoderWake（ECS 网关，继承快照）' } : { status: 'snapshot', via: 'QoderWake' }
    },
    chromeTabs: chromeOk ? chrome.tabs : (statics.chromeTabsFallback || []),
    aoneRepos: aone.repos,
    knowledge: statics.knowledge,
    repos: statics.repos,
    agents: statics.agents
  };
  withOwner(data);
  atomicWrite(path.join(DATA, 'data.js'),
    '// Open Workbench · 探针聚合快照（npm run refresh 生成）\nwindow.__SA_DATA__=' + JSON.stringify(data) + ';\n');
  atomicWrite(path.join(DATA, 'data.json'), JSON.stringify(data, null, 2));
  results.push({ name: 'data（a1+CDP+探活+daemon）', status: 'ok', ms: Date.now() - t0, out: 'data/data.js + data/data.json · ' + (aone.repos || []).length + ' 库 · daemon ' + daemon.status });

  /* 登录态快照（gen_sysstatus.py，只记状态/计数/时间戳，无凭据） */
  const sysR = await runPy('gen_sysstatus.py', tmo('data', 120 * 1000));
  if (sysR.ok) stampOwnerFile('sysstatus.js', '__SYS_STATUS__');
  results.push({
    name: 'sysstatus（登录态）',
    status: sysR.ok ? 'ok' : 'error',
    ms: sysR.ms,
    out: sysR.ok ? 'data/sysstatus.js · ' + sysR.note : '失败（保留旧快照）：' + sysR.note
  });

  /* 四类健康快照（CLI 登录态 / MCP 连接器 / Cookie 逐平台 / Agent 应用扫描）→ data/health.js。
   * 必须排在 gen_sysstatus 之后：Cookie 层直接读它落的 data/sysstatus.json，Node 侧不碰 Cookie。 */
  const h0 = Date.now();
  try {
    const snap = withOwner(await health.collect({ cfg: RUN.cfg, capState, by: 'npm run refresh · data 组' }));
    health.write(snap);
    const c = snap.counts;
    results.push({
      name: 'health（CLI+MCP+Cookie+Agent）', status: 'ok', ms: Date.now() - h0,
      out: `data/health.js · CLI ${c.cliOk}/${c.cli} · MCP 握手 ${c.mcpOk}/${c.mcp}（${c.mcpNotLoaded} 项未被生效宿主加载）· Cookie ${c.cookieOk}/${c.cookie} · Agent ${c.agentsOn}/${c.agents}`
    });
  } catch (e) {
    results.push({
      name: 'health（CLI+MCP+Cookie+Agent）', status: 'error', ms: Date.now() - h0,
      out: '失败（保留旧快照）：' + String((e && e.message) || e).split('\n')[0]
    });
  }
}

/* ---------------- okr 组 ---------------- */
/* okr 快照落地（fetch 成功或迁移旧快照共用）：补 _fetchedAt 后原子写 json + js */
function writeOkrSnapshot(data) {
  if (!data) return false;
  data._fetchedAt = data._fetchedAt || nowStamp();
  withOwner(data);
  atomicWrite(path.join(DATA, 'okr.json'), JSON.stringify(data, null, 1));
  atomicWrite(path.join(DATA, 'okr.js'),
    '// Open Workbench · OKR 快照（npm run refresh 生成；数据源 CRD 目标管理 + 本地述职材料，无凭据）\n'
    + 'window.__OKR__ = ' + JSON.stringify(data) + ';\n');
  return true;
}

async function refreshOkr(results) {
  const r = await runPy('fetch_okr.py', tmo('okr', 180 * 1000));
  if (r.ok) {
    const data = readJson(path.join(DATA, 'okr.json'));
    if (writeOkrSnapshot(data)) {
      let enriched = false;
      try { enriched = enrichIdentity(data); } catch (e) { /* 补全失败不影响快照 */ }
      results.push({ name: 'okr（CRD+述职）', status: 'ok', ms: r.ms, out: 'data/okr.json + data/okr.js · ' + r.note + (enriched ? ' · 已补全个人信息' : '') });
      return;
    }
  }
  /* 失败降级：data/ 已有旧快照则保留，否则报错（v1 根级 okr.json 迁移已完结） */
  results.push({ name: 'okr（CRD+述职）', status: 'error', ms: r.ms,
    out: (snapHasData('okr.json') ? '失败（保留 data/ 旧快照）：' : '失败且无旧快照可用：') + r.note });
}

/* ---------------- cust 组 ---------------- */
/* cust 快照拼装：tools 中间产物 → data/cust_profiles.js（fetch 成功或旧数据降级共用） */
function writeCustSnapshot() {
  const profiles = readJson(path.join(ROOT, 'tools', 'inbox', 'profiles.json'));
  const pool = readJson(path.join(ROOT, 'tools', 'inbox', 'pool_records.json'));
  if (!profiles || !pool) return null;
  const js =
    '// Open Workbench · 客户画像快照（npm run refresh 生成；鲲鹏 CRM + 企典 + devata 客户池，无凭据）\n'
    + 'window.__CUST_PROFILES__ = ' + JSON.stringify(profiles) + ';\n'
    + 'window.__CUST_POOL__ = ' + JSON.stringify(pool) + ';\n'
    + 'window.__CUST_FETCHED_AT__ = ' + Date.now() + ';\n'
    /* 画像表以客户名为键（cmdk 遍历），归属不能塞进去，单独一个全局 */
    + 'window.__CUST_OWNER__ = ' + JSON.stringify(ownerStamp()) + ';\n';
  atomicWrite(path.join(DATA, 'cust_profiles.js'), js);
  return { profiles: Object.keys(profiles).length, pool: pool.length };
}

async function refreshCust(results) {
  const poolFp = path.join(ROOT, 'tools', 'inbox', 'pool_records.json');
  const prevProfiles = readJson(path.join(ROOT, 'tools', 'inbox', 'profiles.json')) || {};
  const ecid = await runPy('ecid_fetch.py', tmo('cust', 240 * 1000));
  if (ecid.ok) {
    results.push({ name: 'cust（客户池）', status: 'ok', ms: ecid.ms, out: 'tools/inbox/pool_records.json · ' + ecid.note });
  } else {
    /* unconfigured（devata 参数缺失）→ 页面隐藏；有真实旧池数据则降级沿用 */
    const unconf = /unconfigured/.test(ecid.note || '');
    const hasOld = hasData(poolFp);
    results.push({
      name: 'cust（客户池）', status: unconf ? 'unconfigured' : hasOld ? 'degraded' : 'error', ms: ecid.ms,
      out: unconf ? ecid.note : 'ecid_fetch 失败（' + ecid.note + '）' + (hasOld ? '，沿用旧池数据' : '')
    });
  }

  const prof = await runPy('profiles_fetch.py', tmo('cust', 300 * 1000));
  if (!prof.ok && !hasData(path.join(ROOT, 'tools', 'inbox', 'profiles.json'))) {
    const unconf = /unconfigured/.test(prof.note || '');
    results.push({ name: 'cust（画像）', status: unconf ? 'unconfigured' : 'error', ms: prof.ms,
      out: unconf ? prof.note : 'profiles_fetch 失败且无旧画像可用：' + prof.note });
    return;
  }
  /* 后处理：拼独立快照 data/cust_profiles.js（替代旧版注入 index.html 的做法） */
  const stat = writeCustSnapshot();
  if (!stat) {
    results.push({ name: 'cust（画像）', status: 'error', ms: prof.ms, out: 'profiles_fetch 失败：' + prof.note });
    return;
  }
  const notified = notifyDiff('custChange', custDiffNotify(prevProfiles, readJson(path.join(ROOT, 'tools', 'inbox', 'profiles.json')) || {}));
  results.push({
    name: 'cust（画像）', status: prof.ok ? 'ok' : 'degraded', ms: prof.ms,
    out: 'data/cust_profiles.js · ' + stat.profiles + ' 户画像 + ' + stat.pool + ' 户池' + (prof.ok ? '' : '（旧数据，拉取失败：' + prof.note + '）') + (notified ? ' · 消息中心 +' + notified : '')
  });
}

/* ---------------- custusage 组 ---------------- */
/* 客户云资源用量（七大件）：FBI 616045「客户资源保有量明细」→ data/cust_usage.js。
 * 接口单页固定 10 行且忽略分页参数，同一会话约 9~10 次请求后触发反爬冷却；
 * 抓取器按客户 GC 等级分区取样，并把同一数据日的行并入 tools/inbox/cust_usage_cache.json，
 * 多次刷新逐步补齐。覆盖不足时如实写 captured/expected，页面标注未采集，不补造数据。 */
function writeCustUsageSnapshot() {
  const raw = readJson(path.join(ROOT, 'tools', 'inbox', 'cust_usage.json'));
  if (!raw || !Array.isArray(raw.rows) || !raw.rows.length) return null;
  const data = withOwner(raw);
  atomicWrite(path.join(DATA, 'cust_usage.json'), JSON.stringify(data, null, 1));
  atomicWrite(path.join(DATA, 'cust_usage.js'),
    '// Open Workbench · 客户云资源用量快照（npm run refresh 生成；FBI 616045 客户资源保有量明细，无凭据）\n'
    + 'window.__CUST_USAGE__ = ' + JSON.stringify(data) + ';\n');
  return {
    rows: data.rows.length, expected: Number(data.expected) || 0, date: data.dataDate || '',
    ecs: (data.totals || {}).ecs_vcpu || 0,
    wowBase: data.wowBaseDate || '', wowAlerted: Number(data.wowAlerted) || 0,
    fromCache: !!data.fromCache
  };
}

async function refreshCustUsage(results) {
  const NAME = 'custusage（云资源用量）';
  const r = await runPy('cust_usage_fetch.py', tmo('custusage', 300 * 1000));
  const stat = writeCustUsageSnapshot();
  if (!stat) {
    const hasOld = snapHasData('cust_usage.json');
    results.push({ name: NAME, status: hasOld ? 'degraded' : 'error', ms: r.ms,
      out: (hasOld ? '失败（保留 data/ 旧快照）：' : '失败且无旧快照：') + r.note });
    return;
  }
  const partial = !!stat.expected && stat.rows < stat.expected;
  let notified = 0;
  if (r.ok) {
    /* 周环比下降 → 消息中心：按客户 × 数据日幂等（同一周重复刷新不会重复入箱），单轮上限 20 条 */
    const fresh = readJson(path.join(DATA, 'cust_usage.json')) || {};
    notified = notifyItems('custUsage', custUsageNotify(fresh), 20);
  }
  results.push({
    name: NAME, status: r.ok && !partial && !stat.fromCache ? 'ok' : 'degraded', ms: r.ms,
    out: 'data/cust_usage.js · 数据日 ' + stat.date + ' · ' + stat.rows + '/' + stat.expected + ' 户 · ECS ' + stat.ecs + ' 核'
      + (stat.wowBase ? ' · 周环比对比 ' + stat.wowBase + (stat.wowAlerted ? '（' + stat.wowAlerted + ' 户下降）' : '') : ' · 周环比待累积')
      + (partial ? '（限流窗口未取全，下次刷新继续）' : '')
      + (stat.fromCache ? '（本次按本地缓存重算）' : '')
      + (r.ok ? '' : '（取数失败：' + r.note + '）')
      + (notified ? ' · 消息中心 +' + notified : '')
  });
}

/* ---------------- custfiles 组 ---------------- */
/* 钉钉 AI 表格「客户文件清单」→ 按客户子目录聚合的本地文件触达证据；客户池简称取自 cust 组快照 */
async function refreshCustfiles(results) {
  const NAME = 'custfiles（客户文件）';
  const ccfg = readJson(path.join(ROOT, 'tools', 'aitable_custfiles.json'));
  if (!ccfg || !ccfg.baseId || !ccfg.tableId) {
    const hasOld = snapHasData('cust_files.json');
    results.push({ name: NAME, status: hasOld ? 'degraded' : 'error', ms: 0, out: '未配置 tools/aitable_custfiles.json' + (hasOld ? '，沿用旧快照' : '') });
    return;
  }
  const r = await runNode('aitable_custfiles_sync.js', tmo('custfiles', 6 * 60 * 1000), ['pull']);
  if (!r.ok) {
    /* 工具自身已写 cust_files_status.js=degraded，这里只汇总 */
    results.push({ name: NAME, status: 'error', ms: r.ms, out: '失败（保留旧快照）：' + r.note });
    return;
  }
  stampOwnerFile('cust_files.js', '__CUST_FILES__');
  stampOwnerJson('cust_files.json');
  let stat = {};
  try { stat = JSON.parse(r.out.trim().split('\n').filter(Boolean).pop()); } catch (e) { /* 保留空统计 */ }
  results.push({
    name: NAME, status: 'ok', ms: r.ms,
    out: 'data/cust_files.js + cust_files.json · ' + (stat.customers || 0) + ' 户 / ' + (stat.groups || 0) + ' 目录组 / ' + (stat.files || 0) + ' 个文件'
  });
}

/* ---------------- campaign 组 ---------------- */
/* 战役口径：tools/campaign.json 人工层 + FBI 看板实时（CDP，可选）；未配置不写快照、相关区块由页面隐藏 */
async function refreshCampaign(results) {
  const NAME = 'campaign（战役口径）';
  const t0 = Date.now();
  const r = await campaign.run();
  if (r.status === 'unconfigured') {
    results.push({ name: NAME, status: 'unconfigured', ms: 0, out: r.note });
    return;
  }
  results.push({ name: NAME, status: r.status, ms: Date.now() - t0, out: 'data/campaign.js · ' + r.note });
}

/* ---------------- 消息中心 diff 生产者 ----------------
 * 只在子脚本成功覆盖快照后对比新旧（degraded 沿用旧数据时新旧相同，天然零通知）；
 * 基线为空（首次部署/无旧快照）跳过，避免把存量当新增刷屏；默认单次封顶 5 条；任何失败不阻断刷新。 */
function notifyItems(rulesKey, items, cap) {
  try {
    if (!Array.isArray(items) || !items.length) return 0;
    const notify = require('./lib/notify');
    const cfg = notify.loadConfig(ROOT) || {};
    const rule = (cfg.rules || {})[rulesKey];
    if (rule && rule.enabled === false) return 0;
    let n = 0;
    for (const it of items.slice(0, Math.max(1, cap || 5))) { if (notify.enqueue(ROOT, it).ok) n++; }
    return n;
  } catch (e) { return 0; }
}
function notifyDiff(rulesKey, items) {
  return notifyItems(rulesKey, items, 5);
}
/* 云资源台账：周环比下降（FBI 明细 + 本地 7 天前历史）→ 每客户每周一条消息；
 * 规则与抓取器一致：核心件降幅 ≥1% 且绝对减少达最小单位，网络需 ≥10% 且 ≥10 CU。 */
const WOW_META = {
  ecs: { t: 'ECS', unit: '核' }, oss: { t: 'OSS', unit: 'TB' },
  db: { t: '数据库', unit: '核' }, cloud: { t: '云原生', unit: '核' },
  net: { t: '网络', unit: 'CU' }
};
function wowNum(v) {
  const n = Number(v);
  if (!isFinite(n)) return '—';
  if (Math.abs(n) >= 1000) return Math.round(n).toLocaleString('zh-CN');
  if (Math.abs(n) >= 10) return String(Math.round(n * 10) / 10);
  return String(Math.round(n * 100) / 100);
}
function wowDate(d) {
  const s = String(d || '');
  return s.length === 8 ? s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6) : (s || '—');
}
function wowCur(r, k) {
  if (k === 'ecs') return Number(r.ecs_vcpu) || 0;
  if (k === 'oss') return Number(r.oss_tb) || 0;
  if (k === 'db') return Number(r.db_cpu) || 0;
  if (k === 'cloud') return (Number(r.ack_cpu) || 0) + (Number(r.eci_cpu) || 0);
  if (k === 'net') return Number(r.net_cu) || 0;
  return 0;
}
function custUsageNotify(data) {
  if (!data || !data.wowBaseDate || !Array.isArray(data.rows)) return [];
  const rows = data.rows.filter(function (r) {
    return r && r.cid && Array.isArray(r.wowAlert) && r.wowAlert.length && r.wow;
  }).map(function (r) {
    const hits = r.wowAlert.filter(function (k) { return r.wow[k] && isFinite(r.wow[k].p); });
    const sev = hits.reduce(function (m, k) { return Math.max(m, Math.abs(r.wow[k].p)); }, 0);
    return { r: r, hits: hits, sev: sev };
  }).filter(function (x) { return x.hits.length; })
    .sort(function (a, b) { return b.sev - a.sev; });
  return rows.map(function (x) {
    const r = x.r;
    const parts = x.hits.map(function (k) {
      const m = WOW_META[k], v = r.wow[k], cur = wowCur(r, k), base = cur - v.d;
      return m.t + ' ' + wowNum(base) + '→' + wowNum(cur) + ' ' + m.unit + '（' + (v.p > 0 ? '+' : '') + (v.p * 100).toFixed(1) + '%）';
    });
    return {
      id: 'custusage-' + String(data.dataDate || '') + '-' + String(r.cid),
      kind: 'cust',
      title: '云资源周环比下降：' + (r.name || r.cid),
      summary: parts.join(' · ') + ' · 对比 ' + wowDate(data.wowBaseDate) + '（' + (Number(data.wowDays) || 7) + ' 天前）',
      source: '云资源台账'
    };
  });
}
function leadsDiffNotify(prevRows, nextRows) {
  if (!Array.isArray(prevRows) || !prevRows.length || !Array.isArray(nextRows)) return [];
  const prevIds = new Set(prevRows.map(x => x && x.id).filter(Boolean));
  const bucketText = { open: '可以关联', openOut: '可以关联（区域外）', verify: '待核验', own: '本团队已跟', taken: '已被销售占用', other: '未判定' };
  return nextRows.filter(x => x && x.id && !prevIds.has(x.id)).map(x => ({
    id: 'lead-' + String(x.id), kind: 'lead',
    title: '新线索：' + (x.name || '未命名'),
    summary: [bucketText[x.bucket] || x.relState || '', x.summary || ''].filter(Boolean).join(' · '),
    source: '拓新雷达', at: x.signalAt || undefined
  }));
}
function custDiffNotify(prevProfiles, nextProfiles) {
  /* id 白名单仅 ASCII（ID_RE）：客户名/分层名是中文，用 djb2 稳定哈希入 id（跨次运行一致，指纹可去重） */
  const strHash = s => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; return h.toString(36); };
  const items = [];
  for (const key of Object.keys(nextProfiles || {})) {
    const ov = ((prevProfiles || {})[key] || {}).value || {};
    const nv = ((nextProfiles || {})[key] || {}).value || {};
    /* 只报「有分层 → 分层变化」；null→首评与价值分波动噪音大，不入通知 */
    if (ov.layerLabel && nv.layerLabel && ov.layerLabel !== nv.layerLabel) {
      items.push({
        id: 'cust-' + strHash(String(key)) + '-' + strHash(String(nv.layerLabel)), kind: 'cust',
        title: '客户分层变化：' + key + ' → ' + nv.layerLabel,
        summary: '价值分层由「' + ov.layerLabel + '」调整为「' + nv.layerLabel + '」（鲲鹏客户画像）',
        source: '客户画像'
      });
    }
  }
  return items;
}

/* ---------------- leads 组 ---------------- */
/* 钉钉 AI 表格「拓新企业清单」（lead-radar 写入）→ 拓新雷达页；只读拉取 */
async function refreshLeads(results) {
  const NAME = 'leads（拓新雷达）';
  const has = snapHasData('leads.json');
  const lcfg = readJson(path.join(ROOT, 'tools', 'aitable_leads.json'));
  if (!lcfg || !lcfg.baseId || !lcfg.tableId) {
    results.push({ name: NAME, status: has ? 'degraded' : 'error', ms: 0, out: '未配置 tools/aitable_leads.json' + (has ? '，沿用旧快照' : '') });
    return;
  }
  const prevRows = (readJson(path.join(DATA, 'leads.json')) || {}).rows || [];
  const r = await runNode('aitable_leads_sync.js', tmo('leads', 6 * 60 * 1000), ['pull']);
  if (!r.ok) {
    results.push({ name: NAME, status: 'error', ms: r.ms, out: '失败（保留旧快照）：' + r.note });
    return;
  }
  stampOwnerFile('leads.js', '__LEADS__');
  stampOwnerJson('leads.json');
  let stat = {};
  try { stat = JSON.parse(r.out.trim().split('\n').filter(Boolean).pop()); } catch (e) { /* 保留空统计 */ }
  const freshLeads = leadsDiffNotify(prevRows, (readJson(path.join(DATA, 'leads.json')) || {}).rows);
  const notified = notifyDiff('leads', freshLeads);
  results.push({ name: NAME, status: 'ok', ms: r.ms, out: 'data/leads.js + leads.json · ' + (stat.total || 0) + ' 条线索 / 可以关联 ' + (stat.open || 0) + ' · 待核验 ' + (stat.verify || 0) + ' · 本团队已跟 ' + (stat.own || 0) + ' · 已被占用 ' + (stat.taken || 0) + (notified ? ' · 消息中心 +' + notified : '') });
}

/* ---------------- ainews 组 ---------------- */
/* 钉钉 AI 表格「拓新原始数据」（新闻流）→ AI 资讯页；只读拉取 + AI 宽口径过滤 + 标题去重 */
async function refreshAiNews(results) {
  const NAME = 'ainews（AI 资讯）';
  const has = snapHasData('ai-news.json');
  const cfg = readJson(path.join(ROOT, 'tools', 'aitable_ainews.json'));
  if (!cfg || !cfg.baseId || !cfg.tableId) {
    results.push({ name: NAME, status: has ? 'degraded' : 'error', ms: 0, out: '未配置 tools/aitable_ainews.json' + (has ? '，沿用旧快照' : '') });
    return;
  }
  const r = await runNode('aitable_ainews_sync.js', tmo('ainews', 6 * 60 * 1000), ['pull']);
  if (!r.ok) {
    results.push({ name: NAME, status: 'error', ms: r.ms, out: '失败（保留旧快照）：' + r.note });
    return;
  }
  stampOwnerFile('ai-news.js', '__AI_NEWS__');
  stampOwnerJson('ai-news.json');
  let stat = {};
  try { stat = JSON.parse(r.out.trim().split('\n').filter(Boolean).pop()); } catch (e) { /* 保留空统计 */ }
  results.push({ name: NAME, status: 'ok', ms: r.ms, out: 'data/ai-news.js + ai-news.json · 原始 ' + (stat.rawTotal || 0) + ' 条 → AI 相关去重 ' + (stat.total || 0) + ' 条 / ' + (stat.sources || 0) + ' 个信源' });
}

/* ---------------- relations 组 ---------------- */
/* 钉钉 AI 表格「协作关系表」（合作人台账）→ 钉钉办公「关系全景」协作人层；只读拉取 */
async function refreshRelations(results) {
  const NAME = 'relations（协作关系）';
  const has = snapHasData('relations.json');
  const cfg = readJson(path.join(ROOT, 'tools', 'aitable_relations.json'));
  if (!cfg || !cfg.baseId || !cfg.tableId) {
    results.push({ name: NAME, status: has ? 'degraded' : 'error', ms: 0, out: '未配置 tools/aitable_relations.json' + (has ? '，沿用旧快照' : '') });
    return;
  }
  const r = await runNode('aitable_relations_sync.js', tmo('relations', 6 * 60 * 1000), ['pull']);
  if (!r.ok) {
    results.push({ name: NAME, status: 'error', ms: r.ms, out: '失败（保留旧快照）：' + r.note });
    return;
  }
  stampOwnerFile('relations.js', '__RELATIONS__');
  stampOwnerJson('relations.json');
  let stat = {};
  try { stat = JSON.parse(r.out.trim().split('\n').filter(Boolean).pop()); } catch (e) { /* 保留空统计 */ }
  results.push({ name: NAME, status: 'ok', ms: r.ms, out: 'data/relations.js + relations.json · ' + (stat.total || 0) + ' 人 / 已线下对接 ' + (stat.metTotal || 0) });
}

/* ---------------- dingtalk 组 ---------------- */
/* dws CLI 经 fetch_dingtalk.js 扫描钉群台账，以及短窗口会话/消息（个人关注配置 tools/dingtalk_watch.json） */
function parseDingtalkStat(output) {
  const lines = String(output || '').trim().split('\n').filter(Boolean);
  if (!lines.length) return { ok: false, code: 'missing_json' };
  try {
    const value = JSON.parse(lines[lines.length - 1]);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? value : { ok: false, code: 'invalid_json' };
  } catch (e) {
    return { ok: false, code: 'invalid_json' };
  }
}
function dingtalkResultStatus(stat) {
  if (!stat || typeof stat !== 'object' || stat.ok !== true) return 'error';
  if (stat.status === 'degraded' || stat.degraded === true) return 'degraded';
  if (stat.status === 'ok') return 'ok';
  return 'error';
}
function runNode(script, timeoutMs, args) {
  return new Promise(resolve => {
    const t0 = Date.now();
    /* 目录分派：同步器在 tools/sync/，其余取数脚本在 tools/fetch/ */
    const sub = script.indexOf('_sync.') >= 0 ? 'sync' : 'fetch';
    execFile(process.execPath, [path.join(ROOT, 'tools', sub, script)].concat(args || []),
      { timeout: timeoutMs, cwd: ROOT, env: RUN.env, maxBuffer: 24 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const ms = Date.now() - t0;
        if (err) resolve({ ok: false, ms, note: err.code === 'ENOENT' ? spawnNote(err, script) : String(err.message || '').split('\n')[0], out: String(stdout || ''), err: String(stderr || '') });
        else resolve({ ok: true, ms, out: String(stdout || '') });
      });
  });
}
/* ---------------- ontology 组：个人本体构建（钉钉快照 + 微信产物归一） ---------------- */
/* 微信办公：工具随构建存在时重解密变化的库并重建快照（末行输出 JSON）。
 * 排在 ontology 之前——本体的微信源吃的正是这里产出的 graph_data.json。
 * 公共核心快照不含本机微信工具：此时如实记为 degraded，保留既有快照，不执行子进程。 */
async function refreshWechat(results) {
  const NAME = 'wechat（微信办公）';
  const syncScript = path.join(ROOT, 'tools', 'wxkey', 'sync.js');
  if (!fs.existsSync(syncScript)) {
    results.push({
      name: NAME, status: snapHasData('wechat.js') ? 'degraded' : 'skipped', ms: 0,
      out: '当前构建不含本机微信同步工具；保留现有 data/wechat.js 快照（只读查看）'
    });
    return;
  }
  const r = await new Promise(resolve => {
    const t0 = Date.now();
    execFile(process.execPath, [syncScript],
      { timeout: tmo('wechat', 5 * 60 * 1000), cwd: ROOT, env: RUN.env, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const ms = Date.now() - t0;
        if (err) resolve({ ok: false, ms, note: String(err.message || '').split('\n')[0], out: String(stdout || ''), err: String(stderr || '') });
        else resolve({ ok: true, ms, out: String(stdout || '') });
      });
  });
  let stat = null;
  const lastLine = String(r.out || '').trim().split('\n').filter(Boolean).pop() || '';
  try { stat = JSON.parse(lastLine); } catch (e) { /* 无统计 JSON 按失败处理 */ }
  if (r.ok && stat && stat.ok) {
    stampOwnerFile('wechat.js', '__SA_WECHAT__');
    results.push({
      name: NAME, status: 'ok', ms: r.ms,
      out: 'data/wechat.js · 重解密 ' + stat.decrypted + ' 库 · 消息 ' + stat.messages + ' / 群 ' + stat.groups
        + ' / @我30天 ' + stat.atMe30 + ' / 待办 ' + stat.todos
    });
    return;
  }
  results.push({
    name: NAME, status: snapHasData('wechat.js') ? 'degraded' : 'error', ms: r.ms,
    out: ((stat && stat.note) || r.note || '同步失败') + (snapHasData('wechat.js') ? '；保留旧快照' : '')
  });
}

async function refreshOntology(results) {
  const NAME = 'ontology（个人本体）';
  const r = await new Promise(resolve => {
    const t0 = Date.now();
    execFile(process.execPath, [path.join(ROOT, 'scripts', 'lib', 'ontology', 'index.js'), 'build'],
      { timeout: tmo('ontology', 5 * 60 * 1000), cwd: ROOT, env: RUN.env, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const ms = Date.now() - t0;
        if (err) resolve({ ok: false, ms, note: String(err.message || '').split('\n')[0], out: String(stdout || ''), err: String(stderr || '') });
        else resolve({ ok: true, ms, out: String(stdout || '') });
      });
  });
  let stat = null;
  const lastLine = String(r.out || '').trim().split('\n').filter(Boolean).pop() || '';
  try { stat = JSON.parse(lastLine); } catch (e) { /* 无统计 JSON 按失败处理 */ }
  if (r.ok && stat && stat.ok) {
    stampOwnerFile('ontology.js', '__ONTOLOGY__');
    const wx = (stat.sourceStatus || {}).wechat || {};
    results.push({
      name: NAME, status: 'ok', ms: r.ms,
      out: 'data/ontology.js · 人 ' + stat.persons + ' / 群 ' + stat.groups + ' / 归一合并 ' + stat.mergedCount
        + ' · 待确认 ' + stat.unresolved + ' · 微信源：' + (wx.ok ? '已并入' : '未过门禁（' + String(wx.note || '').slice(0, 60) + '）')
    });
    return;
  }
  results.push({ name: NAME, status: snapHasData('ontology.js') ? 'degraded' : 'error', ms: r.ms,
    out: ((stat && stat.message) || r.note || '构建失败') + (snapHasData('ontology.js') ? '；保留旧快照' : '') });
}

/* ---------------- aitable 组：「Agent&MaaS日报」钉钉 AI 表格（驾驶舱首屏） ---------------- */
async function refreshAitable(results) {
  const r = await runNode('aitable_daily_fetch.js', tmo('aitable', 3 * 60 * 1000));
  let stat = null;
  const lastLine = String(r.out || '').trim().split('\n').pop() || '';
  try { stat = JSON.parse(lastLine); } catch (e) { /* 异常输出，按无统计处理 */ }
  if (r.ok && stat && stat.ok) {
    /* 有未映射键 = 上游改了数据JSON 键名，快照可能缺字段，标 degraded 提醒补别名 */
    results.push({ name: 'aitable（Agent&MaaS 日报）', status: stat.unmapped ? 'degraded' : 'ok', ms: r.ms,
      out: 'data/aitable_daily.js · ' + stat.date + ' 分区 ' + stat.rows + ' 行 · 客户TOP10 ' + stat.custTop
        + ' · 结论 ' + stat.conclusions + ' 条 · trend ' + stat.trend + ' 天'
        + (stat.unmapped ? ' · 未映射键（上游改名，需在 tools/fetch/aitable_daily_fetch.js 补别名）：' + stat.unmapped : '') });
    return;
  }
  const hasSnapshot = snapHasData('aitable_daily.js');
  const why = (stat && stat.message) || r.note || '拉取或解析失败';
  results.push({ name: 'aitable（Agent&MaaS 日报）', status: hasSnapshot ? 'degraded' : 'error', ms: r.ms,
    out: why + (hasSnapshot ? '；保留旧快照' : '') });
}

/* ---------------- crs 组：MaaS 资源报备（宿主侧产出 inbox → 本站归一） ----------------
 * 本机自持 OAuth token 调 crs_demand_mcp 恒 [403/1008] 禁止访问（2026-10-15 实测），故不在刷新进程内直连；
 * 原始单据由 Qoder 宿主写入 tools/inbox/crs_reports.json（任务提示词由宿主侧自备）。 */
async function refreshCrs(results) {
  const NAME = 'crs（MaaS 资源报备）';
  const r = await runNode('crs_report_fetch.js', tmo('crs', 60 * 1000));
  let stat = null;
  const lastLine = String(r.out || '').trim().split('\n').filter(Boolean).pop() || '';
  try { stat = JSON.parse(lastLine); } catch (e) { /* 无统计 JSON 按失败处理 */ }
  if (r.ok && stat && stat.ok) {
    stampOwnerFile('crs_reports.js', '__CRS_REPORTS__');
    results.push({
      name: NAME, status: stat.status === 'degraded' ? 'degraded' : 'ok', ms: r.ms,
      out: 'data/crs_reports.js · ' + stat.count + ' 张报备单 / ' + stat.customers + ' 户 / ' + stat.models + ' 个模型'
        + ' · 在途 ' + stat.open + '（草稿 ' + stat.draft + ' · 审批中 ' + stat.approving + '）· 已交付 ' + stat.delivered
        + (stat.note ? ' · ' + stat.note : '')
    });
    return;
  }
  if (stat && stat.code === 'unconfigured') {
    results.push({ name: NAME, status: 'unconfigured', ms: r.ms, out: stat.message || '未配置 inbox tools/inbox/crs_reports.json，报备区块隐藏' });
    return;
  }
  const hasSnapshot = snapHasData('crs_reports.js');
  results.push({
    name: NAME, status: hasSnapshot ? 'degraded' : 'error', ms: r.ms,
    out: ((stat && stat.message) || r.note || '归一失败') + (hasSnapshot ? '；保留旧快照' : '')
  });
}

/* ---------------- team 组：团队周报（钉钉日志收件箱 → AI 判定） ----------------
 * 排在 relations 之后的串行段执行：角色归类消费 data/relations.json（协作关系台账）。
 * AI 判定内置素材 hash 缓存（内容不变零调用），失败降级保留旧判定，不阻断刷新。 */
async function refreshTeam(results) {
  const NAME = 'team（团队周报）';
  const r = await runNode('team_fetch.js', tmo('team', 15 * 60 * 1000));
  let stat = null;
  const lastLine = String(r.out || '').trim().split('\n').filter(Boolean).pop() || '';
  try { stat = JSON.parse(lastLine); } catch (e) { /* 无统计 JSON 按失败处理 */ }
  if (r.ok && stat && stat.ok) {
    stampOwnerFile('team.js', '__TEAM__');
    stampOwnerJson('team.json');
    const k = stat.kinds || {};
    results.push({
      name: NAME, status: stat.status === 'degraded' ? 'degraded' : 'ok', ms: r.ms,
      out: 'data/team.js + team.json · ' + stat.reports + ' 篇 / ' + stat.senders + ' 人'
        + '（日报 ' + (k.daily || 0) + ' · 周报 ' + (k.weekly || 0) + ' · 其他 ' + (k.other || 0) + '）'
        + ' · 判定 ' + (stat.ai || 'skipped') + (stat.note ? ' · ' + stat.note : '')
    });
    return;
  }
  if (stat && stat.status === 'unconfigured') {
    results.push({ name: NAME, status: 'unconfigured', ms: r.ms, out: stat.message || 'dws 未授权，团队周报区块隐藏' });
    return;
  }
  const hasSnapshot = snapHasData('team.json');
  results.push({
    name: NAME, status: hasSnapshot ? 'degraded' : 'error', ms: r.ms,
    out: ((stat && (stat.message || stat.note)) || r.note || '采集失败') + (hasSnapshot ? '；保留旧快照' : '')
  });
}

/* ---------------- ledger 组：客户台账（钉钉电子表格 → 归一快照） ----------------
 * 团队台账 + 成员分表统一 13 列；按事项ID 去重合并。只落事实（状态 / 日期 / 进展原文），
 * 刷新进程不写 AI 结论。 */
async function refreshLedger(results) {
  const NAME = 'ledger（客户台账）';
  const r = await runNode('customer_ledger_fetch.js', tmo('ledger', 5 * 60 * 1000));
  let stat = null;
  const lastLine = String(r.out || '').trim().split('\n').filter(Boolean).pop() || '';
  try { stat = JSON.parse(lastLine); } catch (e) { /* 无统计 JSON 按失败处理 */ }
  if (r.ok && stat && stat.ok) {
    stampOwnerFile('customer_ledger.js', '__CUSTOMER_LEDGER__');
    stampOwnerJson('customer_ledger.json');
    results.push({
      name: NAME, status: stat.status === 'degraded' ? 'degraded' : 'ok', ms: r.ms,
      out: 'data/customer_ledger.js + customer_ledger.json · ' + stat.items + ' 条事项 / ' + stat.people + ' 人 / '
        + stat.customers + ' 户 · ' + stat.sheets + ' 张分表 · 未指派 ' + stat.unassigned
        + (stat.note ? ' · ' + stat.note : '')
    });
    return;
  }
  if (stat && stat.code === 'unconfigured') {
    results.push({ name: NAME, status: 'unconfigured', ms: r.ms, out: stat.message || '未配置 tools/customer_ledger.json，台账区块隐藏' });
    return;
  }
  const hasSnapshot = snapHasData('customer_ledger.json');
  results.push({
    name: NAME, status: hasSnapshot ? 'degraded' : 'error', ms: r.ms,
    out: ((stat && stat.message) || r.note || '台账拉取失败') + (hasSnapshot ? '；保留旧快照' : '')
  });
}

async function refreshDingtalk(results) {
  const r = await runNode('fetch_dingtalk.js', tmo('dingtalk', 15 * 60 * 1000));
  if (r.ok) {
    stampOwnerFile('dingtalk.js', '__DINGTALK__');
    stampOwnerJson('dingtalk.json');
    /* 客户群明细（成员 / 内外部类型 / 最新消息时间 / 客户端深链）：依赖刚写出的群目录，
     * 独立失败不影响钉钉主快照；成员+深链+最新时间三路抓取约 2~3 分钟，留足超时 */
    const d = await runNode('dingtalk_group_details.js', tmo('dingtalk', 8 * 60 * 1000));
    if (d.ok) {
      stampOwnerFile('dingtalk-group-details.js', '__DT_GROUPS__');
      stampOwnerJson('dingtalk-group-details.json');
      const ds = lastJsonLine(d.out);
      const st = (ds && ds.stats) || {};
      results.push({
        name: 'dingtalk 群聊明细（客户群成员/最新消息/深链）',
        status: ds && ds.status === 'degraded' ? 'degraded' : 'ok', ms: d.ms,
        out: 'data/dingtalk-group-details.json + .js · ' + (st.groups || 0) + ' 个客户群'
          + ' · 成员已取 ' + (st.withMembers || 0)
          + ' · 最新时间 ' + (st.withLastMsg || 0)
          + ' · 深链已解析 ' + (st.withLink || 0)
          + ((ds && ds.note) ? ' · ' + ds.note : '')
      });
    } else {
      results.push({
        name: 'dingtalk 群聊明细（客户群成员/最新消息/深链）', status: 'degraded', ms: d.ms,
        out: '明细抓取失败（沿用旧快照）：' + (d.note || '未知错误')
      });
    }
    const stat = parseDingtalkStat(r.out);
    const s = stat && stat.stats ? stat.stats : stat;
    const status = dingtalkResultStatus(stat);
    if (status === 'error') {
      const hasSnapshot = snapHasData('dingtalk.json');
      results.push({
        name: 'dingtalk（钉钉办公）', status: hasSnapshot ? 'degraded' : 'error', ms: r.ms,
        out: stat.code === 'missing_json'
          ? 'fetch_dingtalk 未返回统计 JSON' + (hasSnapshot ? '；现有快照状态未知' : '')
          : 'fetch_dingtalk 统计 JSON 非法或状态异常' + (hasSnapshot ? '；现有快照状态未知' : '')
      });
      return;
    }
    if (s && s.totalGroups != null) {
      results.push({
        name: 'dingtalk（钉钉办公）', status: dingtalkResultStatus(stat), ms: r.ms,
        out: 'data/dingtalk.json + data/dingtalk.js · ' + s.totalGroups + ' 钉群'
          + ' · 客户已关联 ' + (s.customerMatchedGroups || 0) + ' / 待确认 ' + (s.pendingCustomerGroups || 0)
          + ' · 近' + (s.groupActivityDays || 30) + '天活跃 ' + (s.activeGroups90 || 0)
          + ' · 创建时间已知 ' + (s.knownCreatedGroups || 0)
          + ' · 短窗口会话 ' + (s.total || s.conversations || 0) + ' / 待办 ' + (s.todos || 0)
          + ' · 日历 ' + (s.calendarMatched || 0) + '/' + (s.calendarFetched || 0) + ' · 日志 ' + (s.reportMatched || 0) + '/' + (s.reportFetched || 0)
          + (status === 'degraded' ? ' · 部分数据（详见完整性来源）' : '')
      });
      return;
    }
    if (s && s.total != null) {
      results.push({
        name: 'dingtalk（钉钉办公）', status: dingtalkResultStatus(stat), ms: r.ms,
        out: 'data/dingtalk.json + data/dingtalk.js · 旧格式快照 ' + s.total + ' 会话'
          + (status === 'degraded' ? ' · 部分数据' : '')
      });
      return;
    }
    results.push({ name: 'dingtalk（钉钉办公）', status: 'degraded', ms: r.ms, out: 'data/dingtalk.json + data/dingtalk.js · 统计字段缺失，快照需核查' });
    return;
  }
  /* 失败降级：保留旧快照；区分 dws 未授权与其他错误 */
  const hasOld = snapHasData('dingtalk.json');
  const authMiss = /not_authenticated|auth login|未登录/.test(r.out + r.err + r.note);
  results.push({
    name: 'dingtalk（钉钉办公）',
    status: hasOld ? 'degraded' : 'error', ms: r.ms,
    out: (authMiss ? 'dws 未授权（dws auth login 后重试）' : 'fetch_dingtalk 失败（' + r.note + '）') + (hasOld ? '，沿用旧快照' : '')
  });
}

/* ---------------- todo：待办汇总（本机快照 + Devata 任务中心） ---------------- */
/* Python 侧可能先打调试行，契约是「最后一段 JSON」 */
function lastJsonLine(out) {
  const lines = String(out || '').trim().split('\n').reverse();
  for (const line of lines) {
    const s = line.trim();
    if (!s || (s[0] !== '{' && s[0] !== '[')) continue;
    try { return JSON.parse(s); } catch (e) { /* 继续向前找 */ }
  }
  return null;
}
async function refreshTodo(results) {
  const NAME = 'todo（待办汇总）';
  const devataFp = path.join(DATA, 'todo-devata.json');
  const oldDevata = readJson(devataFp);
  const r = await runPy('devata_todo_fetch.py', tmo('todo', 120 * 1000));
  const fetched = r.ok ? lastJsonLine(r.out) : null;
  let devata = oldDevata;
  let devataNote = '';
  if (fetched && fetched.ok === true) {
    devata = fetched;
    atomicWrite(devataFp, JSON.stringify(fetched, null, 2));
  } else {
    devataNote = (fetched && fetched.note) || r.note || 'Devata 取数失败';
    /* 失败标记不覆盖旧数据：build 仍可用上次审批/任务清单，只是标注已过期 */
    const marker = Object.assign({}, oldDevata || {}, {
      ok: false,
      auth: !!(fetched && fetched.auth),
      note: devataNote,
      fetchedAt: (oldDevata && oldDevata.fetchedAt) || null
    });
    atomicWrite(devataFp, JSON.stringify(marker, null, 2));
  }
  /* 商机信号：吃 ppl / wechat / ops / minutes 快照，必须在 todo.build 之前重算，
   * 否则待办里的「客户找过来未立项」永远慢一拍（本组殿后，这些源都已落盘）。 */
  let opptyNote = '';
  try {
    const oppty = require('./lib/oppty/inbound');
    const od = oppty.write(ROOT, oppty.detect({ root: ROOT }));
    const os = od.stats || {};
    opptyNote = ' · 商机 ' + (os.uncovered || 0) + ' 未立项 / ' + (os.customers || 0) + ' 户来信';
  } catch (e) {
    opptyNote = ' · 商机信号失败（沿用旧快照）：' + String(e && e.message || e).slice(0, 80);
  }
  let doc;
  try {
    doc = require('./lib/todo').build({ root: ROOT });
  } catch (e) {
    results.push({ name: NAME, status: 'error', ms: r.ms, out: '汇总失败（保留旧快照）：' + String(e && e.message || e).slice(0, 160) });
    return;
  }
  atomicWrite(path.join(DATA, 'todo.json'), JSON.stringify(withOwner(doc), null, 2));
  writeWindowSnapshot('todo.js', '__TODO__', '待办汇总 ', doc);
  const status = (fetched && fetched.ok === true) ? 'ok' : 'degraded';
  const s = doc.stats || {};
  results.push({
    name: NAME, status, ms: r.ms,
    out: 'data/todo.js + todo.json · 待办 ' + (s.pending || 0)
      + '（逾期 ' + (s.overdue || 0) + ' / 今天 ' + (s.today || 0) + ' / 本周 ' + ((s.week || 0) + (s.tomorrow || 0)) + '）'
      + ' · @我 ' + (s.atMe || 0) + ' · 日历 ' + (s.events || 0)
      + ' · Devata ' + (fetched && fetched.ok === true ? '已同步' : '未同步（' + devataNote + '）')
      + opptyNote
  });
}

/* ---------------- lifecycle：PPL / 售前 / 运营 ---------------- */
function writeWindowSnapshot(file, globalName, label, data) {
  atomicWrite(path.join(DATA, file),
    '// Open Workbench · ' + label + '快照（npm run refresh 生成；无凭据）\nwindow.' + globalName + ' = ' + JSON.stringify(withOwner(data)) + ';\n');
}
async function refreshPpl(results) {
  const recFp = path.join(ROOT, 'tools', 'inbox', 'ppl_records.json');
  const r = await runPy('ppl_fetch.py', tmo('ppl', 240 * 1000));
  const rows = readJson(recFp);
  if (!r.ok && !hasData(recFp)) {
    /* lifecycle.json 缺失（init 不再铺模板）= 未配置；配置了但拉取失败才是错误 */
    const lc = readJson(path.join(ROOT, 'tools', 'lifecycle.json'));
    const unconf = !lc || !lc.ppl;
    results.push({ name: 'ppl（鲲鹏商务项目）', status: unconf ? 'unconfigured' : 'error', ms: r.ms,
      out: unconf ? '未配置 tools/lifecycle.json 的 ppl 段' : '拉取失败且无旧快照：' + r.note });
    return;
  }
  const data = { fetchedAt: nowStamp(), status: r.ok ? 'ok' : 'degraded', note: r.ok ? '' : '拉取失败，沿用旧数据：' + r.note, total: (rows || []).length, rows: rows || [] };
  writeWindowSnapshot('ppl.js', '__PPL__', 'PPL ', data);
  results.push({ name: 'ppl（鲲鹏商务项目）', status: data.status, ms: r.ms, out: 'data/ppl.js · ' + data.total + ' 个项目' + (r.ok ? '' : ' · ' + data.note) });
}
async function refreshPresales(results) {
  const r = await runNodeJson('presales.js', tmo('presales', 180 * 1000));
  if (!r.ok) { results.push({ name: 'presales（售前与知识）', status: 'error', ms: r.ms, out: '失败（保留旧快照）：' + r.note }); return; }
  writeWindowSnapshot('presales.js', '__PRESALES__', '售前与知识 ', r.data);
  const notes = ((r.data.obsidian || {}).notes || []).length, nodes = ((r.data.dingWiki || {}).nodes || []).length;
  const status = (r.data.dingWiki || {}).status === 'degraded' ? 'degraded' : 'ok';
  results.push({ name: 'presales（售前与知识）', status, ms: r.ms, out: 'data/presales.js · ' + notes + ' 篇 Obsidian + ' + nodes + ' 个钉钉节点' });
}
/* 听记独立取数：未授权时不阻塞 ops（ops 走另一套 dws 命令面），只记 unconfigured。 */
async function refreshMinutes(results) {
  const NAME = 'minutes（AI 听记）';
  const r = await runNode('minutes_fetch.js', tmo('minutes', 4 * 60 * 1000));
  const stat = lastJsonLine(r.out) || {};
  const snap = readJson(path.join(DATA, 'minutes.json')) || {};
  const raw = snap.status || stat.status || (r.ok ? 'ok' : 'error');
  const status = ['ok', 'degraded', 'unconfigured'].indexOf(raw) >= 0 ? raw : 'error';
  const note = snap.note || stat.note || '';
  results.push({
    name: NAME, status, ms: r.ms,
    out: r.ok
      ? 'data/minutes.js · ' + (stat.count || 0) + ' 条听记（窗口 60 天；仅摘要/待办）' + (note ? ' · ' + note : '')
      : '失败（保留旧快照）：' + (r.note || note)
  });
}
async function refreshOps(results) {
  await refreshMinutes(results);
  const r = await runNodeJson('ops.js', tmo('ops', 30 * 60 * 1000));
  if (!r.ok) { results.push({ name: 'ops（钉群 AI 概要）', status: 'error', ms: r.ms, out: '失败（保留旧快照）：' + r.note }); return; }
  /* 全群拉取失败时保留旧快照：否则页面会从「有 5 条机会」瞬变为空，而真实原因是 dws 不可用 */
  const st = r.data.stats || {};
  if (st.groups && st.error === st.groups) {
    results.push({ name: 'ops（钉群 AI 概要）', status: 'error', ms: r.ms, out: '全部 ' + st.groups + ' 个群拉取失败，保留旧快照：' + (r.data.note || '') });
    return;
  }
  writeWindowSnapshot('ops.js', '__OPS__', '钉群运营 AI 概要（原始消息不落盘）', r.data);
  /* ops.js 自身会判 unconfigured（未配置运营群）——透传，不再误标 degraded */
  const raw = r.data.status;
  const status = raw === 'ok' ? 'ok' : raw === 'unconfigured' ? 'unconfigured' : 'degraded';
  results.push({ name: 'ops（钉群 AI 概要）', status, ms: r.ms, out: 'data/ops.js · ' + (r.data.groups || []).length + ' 个群 · 仅保存概要/机会/风险/待办' + (r.data.note ? ' · ' + r.data.note : '') });
}
async function refreshWorklog(results) {
  const NAME = 'worklog（历史工作分类）';
  const wcfg = readJson(path.join(ROOT, 'tools', 'aitable_worklog.json'));
  const useAitable = wcfg && wcfg.baseId && wcfg.tableId;
  if (!useAitable) {
    const r = await runNode('worklog_classify.js', tmo('worklog', 60 * 1000));
    if (!r.ok) { results.push({ name: NAME, status: 'error', ms: r.ms, out: '失败（保留旧快照）：' + r.note }); return; }
    stampOwnerFile('worklog.js', '__WORKLOG__');
    stampOwnerJson('worklog.json');
    let stat = {};
    try { stat = JSON.parse(r.out.trim().split('\n').filter(Boolean).pop()); } catch (e) { /* 保留空统计 */ }
    results.push({ name: NAME, status: 'ok', ms: r.ms, out: 'data/worklog.js + data/worklog.json · ' + (stat.total || 0) + ' 项工作 · Markdown' });
    return;
  }
  /* AI 表格链路：本地增量采集（Qoder/QoderCN/QoderWork/QwenWorkCN）→ push 幂等上推并自动 pull 拉平快照 */
  const c = await runNode('worklog_collect.js', tmo('worklog', 2 * 60 * 1000));
  const collectNote = c.ok ? '' : '增量采集失败：' + c.note;
  const p = await runNode('aitable_worklog_sync.js', tmo('worklog', 6 * 60 * 1000), ['push', '--confirm']);
  if (p.ok) {
    stampOwnerFile('worklog.js', '__WORKLOG__');
    stampOwnerJson('worklog.json');
    let stat = {};
    try { stat = JSON.parse(p.out.trim().split('\n').filter(Boolean).pop()); } catch (e) { /* 保留空统计 */ }
    const total = (stat.pull && stat.pull.total) || stat.total || 0;
    const pushed = (stat.creates || 0) + (stat.updates || 0);
    results.push({
      name: NAME, status: collectNote ? 'degraded' : 'ok', ms: c.ms + p.ms,
      out: 'data/worklog.js + data/worklog.json · ' + total + ' 项工作 · AI 表格' + (pushed ? '（上推 +' + (stat.creates || 0) + '/~' + (stat.updates || 0) + '）' : '') + (collectNote ? ' · ' + collectNote : '')
    });
    return;
  }
  /* push 失败 → 兜底 pull，至少拉平人工在表格里的修改 */
  const r = await runNode('aitable_worklog_sync.js', tmo('worklog', 6 * 60 * 1000), ['pull']);
  if (r.ok) {
    stampOwnerFile('worklog.js', '__WORKLOG__');
    stampOwnerJson('worklog.json');
    let stat = {};
    try { stat = JSON.parse(r.out.trim().split('\n').filter(Boolean).pop()); } catch (e) { /* 保留空统计 */ }
    results.push({ name: NAME, status: 'degraded', ms: c.ms + p.ms + r.ms, out: 'data/worklog.js + data/worklog.json · ' + (stat.total || 0) + ' 项工作 · 上推失败兜底拉取：' + p.note + (collectNote ? ' · ' + collectNote : '') });
    return;
  }
  results.push({ name: NAME, status: 'error', ms: c.ms + p.ms + r.ms, out: '失败（保留旧快照）：push ' + p.note + '；pull ' + r.note });
}

async function refreshCases(results) {
  const NAME = 'cases（解决方案案例库）';
  const cfg = readJson(path.join(ROOT, 'tools', 'cases.json'));
  if (!cfg) {
    results.push({ name: NAME, status: 'unconfigured', ms: 0, out: '未配置 tools/cases.json（复制 .example 填写，缺失时页面隐藏）' });
    return;
  }
  /* 原样复制的模板（your-* 占位）不对占位桶/仓库发请求 */
  if (/your-(bucket|group|domain)/.test(JSON.stringify(cfg))) {
    results.push({ name: NAME, status: 'unconfigured', ms: 0, out: 'tools/cases.json 仍是模板占位（your-*），填写后重试' });
    return;
  }
  const r = await runNode('cases_fetch.js', tmo('cases', 10 * 60 * 1000));
  let stat = {};
  try { stat = JSON.parse((r.out || '').trim().split('\n').filter(Boolean).pop()); } catch (e) { /* 保留空统计 */ }
  if (!r.ok) { results.push({ name: NAME, status: 'error', ms: r.ms, out: '失败（保留旧快照）：' + ((r.err || '').trim().split('\n').pop() || r.note) }); return; }
  stampOwnerFile('cases.js', '__CASES__');
  stampOwnerJson('cases.json');
  results.push({
    name: NAME, status: stat.status === 'ok' ? 'ok' : 'degraded', ms: r.ms,
    out: 'data/cases.js + cases.json · ' + (stat.total || 0) + ' 个案例（Code ' + (stat.code || 0) + ' / OSS ' + (stat.oss || 0) + ' · 跨源合并 ' + (stat.merged || 0) + ' · 关联客户 ' + (stat.customers || 0) + '）'
      + (stat.videos ? ' · 视频 ' + stat.videos : '')
  });
}

async function refreshIndustry(results) {
  const NAME = 'industry（行业专题）';
  const cfg = readJson(path.join(ROOT, 'tools', 'industry.json'));
  if (!cfg) {
    results.push({ name: NAME, status: 'unconfigured', ms: 0, out: '未配置 tools/industry.json（复制 .example 填写，缺失时页面隐藏）' });
    return;
  }
  const r = await runNode('industry_fetch.js', tmo('industry', 5 * 60 * 1000));
  let stat = {};
  try { stat = JSON.parse((r.out || '').trim().split('\n').filter(Boolean).pop()); } catch (e) { /* 保留空统计 */ }
  if (!r.ok) { results.push({ name: NAME, status: 'error', ms: r.ms, out: '失败（保留旧快照）：' + ((r.err || '').trim().split('\n').pop() || r.note) }); return; }
  if (stat.ok === false) { results.push({ name: NAME, status: 'unconfigured', ms: r.ms, out: stat.note || '未配置' }); return; }
  stampOwnerFile('industry.js', '__INDUSTRY__');
  stampOwnerJson('industry.json');
  results.push({
    name: NAME, status: stat.status === 'ok' ? 'ok' : 'degraded', ms: r.ms,
    out: 'data/industry.js + industry.json · 工作 ' + (stat.works || 0) + ' 条（人工 ' + (stat.curated || 0) + ' / 自动 ' + (stat.auto || 0) + '）'
      + ' · 案例 ' + (stat.cases || 0) + ' 个 · 沙龙视频 ' + (stat.salonVideos || 0) + '/' + (stat.videos || 0)
      + ' · 扫描会话 ' + (stat.sessions || 0)
  });
}

async function refreshQwc(results) {
  const NAME = 'qwc（千问办公案例库）';
  const cfg = readJson(path.join(ROOT, 'tools', 'qwc.json'));
  if (!cfg) {
    results.push({ name: NAME, status: 'unconfigured', ms: 0, out: '未配置 tools/qwc.json（复制 .example 填写素材根目录，缺失时页面隐藏）' });
    return;
  }
  const r = await runNode('qwc_fetch.js', tmo('qwc', 3 * 60 * 1000));
  let stat = {};
  try { stat = JSON.parse((r.out || '').trim().split('\n').filter(Boolean).pop()); } catch (e) { /* 保留空统计 */ }
  if (!r.ok) { results.push({ name: NAME, status: 'error', ms: r.ms, out: '失败（保留旧快照）：' + ((r.err || '').trim().split('\n').pop() || r.note) }); return; }
  if (stat.ok === false) { results.push({ name: NAME, status: 'unconfigured', ms: r.ms, out: stat.note || '未配置' }); return; }
  stampOwnerFile('qwc.js', '__QWC__');
  stampOwnerJson('qwc.json');
  results.push({
    name: NAME, status: stat.status === 'ok' ? 'ok' : 'degraded', ms: r.ms,
    out: 'data/qwc.js + qwc.json · 场景 ' + (stat.scenes || 0) + ' 个 · 最佳实践 ' + (stat.practices || 0) + ' 个 · 客户 ' + (stat.customers || 0)
      + ' · 关联素材 ' + (stat.linked || 0) + '/' + (stat.files || 0) + (stat.missing ? '（未关联 ' + stat.missing + '）' : '')
  });
}

/* ---------------- 汇总 ---------------- */
function summaryCompletionLine(errorCount, degradedCount, unconfCount, disabledCount) {
  if (errorCount) {
    const t = [];
    if (unconfCount) t.push(`${unconfCount} 个源未配置（对应页面隐藏）`);
    if (disabledCount) t.push(`${disabledCount} 个源已关闭`);
    return `  ⚠ ${errorCount} 个源失败（独立降级，已保留旧快照）；页面仍可用，失败项按降级显示${t.length ? '，另有 ' + t.join('、') : ''}。`;
  }
  if (degradedCount) {
    const t = [];
    if (unconfCount) t.push(`${unconfCount} 个源未配置（对应页面隐藏）`);
    if (disabledCount) t.push(`${disabledCount} 个源已关闭`);
    return `  △ ${degradedCount} 个源降级（部分数据或旧快照，详见各项），其余数据源刷新完成${t.length ? '，另有 ' + t.join('、') : ''}。`;
  }
  if (unconfCount) return `  ○ ${unconfCount} 个源未配置（对应页面隐藏）${disabledCount ? `，另有 ${disabledCount} 个源已关闭` : ''}，其余数据源刷新完成。`;
  if (disabledCount) return `  × ${disabledCount} 个源已关闭（对应页面隐藏），其余数据源刷新完成。`;
  return '  全部源刷新完成。';
}
function summary(results) {
  const w = Math.max(...results.map(r => Math.min(r.name.length, 24)), 10);
  const lines = ['', '── Open Workbench · 数据刷新汇总 ' + '─'.repeat(20)];
  results.forEach(r => {
    const st = r.status === 'ok' ? '✓ ok' : r.status === 'degraded' ? '△ degraded'
      : r.status === 'unconfigured' ? '· 未配置' : r.status === 'disabled' ? '× 已关闭' : '✗ error';
    lines.push(`  ${r.name.padEnd(w)}  ${st.padEnd(12)}  ${(r.ms / 1000).toFixed(1)}s  ${r.out}`);
  });
  lines.push('  ' + '─'.repeat(w + 60));
  lines.push('  快照目录 data/：'
    + ['data.js', 'data.json', 'sysstatus.js', 'sysstatus.json', 'health.js', 'health.json', 'okr.js', 'okr.json', 'cust_profiles.js', 'cust_usage.js', 'cust_usage.json', 'campaign.js', 'cust_files.js', 'cust_files.json', 'cust_files_status.js', 'leads.js', 'leads.json', 'leads-status.js', 'ppl.js', 'presales.js', 'ops.js', 'minutes.js', 'minutes.json', 'oppty.js', 'oppty.json', 'dingtalk.js', 'dingtalk.json', 'todo.js', 'todo.json', 'todo-devata.json', 'team.js', 'team.json', 'customer_ledger.js', 'customer_ledger.json', 'worklog.js', 'worklog.json', 'worklog-status.js', 'cases.js', 'cases.json', 'industry.js', 'industry.json', 'qwc.js', 'qwc.json', 'qwc.index.json', 'aitable_daily.js', 'crs_reports.js']
      .filter(f => fs.existsSync(path.join(DATA, f))).join(' · '));
  const errs = results.filter(r => r.status === 'error').length;
  const degs = results.filter(r => r.status === 'degraded').length;
  const unconf = results.filter(r => r.status === 'unconfigured').length;
  const off = results.filter(r => r.status === 'disabled').length;
  lines.push(summaryCompletionLine(errs, degs, unconf, off));
  /* 机器可读汇总行：下游（aitable_business_sync collectSources 等）按标记解析，
   * 不再正则匹配上面的人类文案——文案一改守卫即穿透。行首标记必须保持原样。 */
  lines.push('##REFRESH_JSON## ' + JSON.stringify({ error: errs, degraded: degs, unconfigured: unconf, disabled: off }));
  lines.push('  浏览器刷新页面（file:// 双击）即可看到新数据。');
  lines.push('');
  console.log(lines.join('\n'));
}

async function main() {
  const t0 = Date.now();
  fs.mkdirSync(DATA, { recursive: true });
  const only = (() => {
    const i = process.argv.indexOf('--only');
    return i >= 0 ? process.argv[i + 1] : null;
  })();
  if (only && ALL_GROUPS.indexOf(only) < 0) {
    console.error('用法：npm run refresh [-- --only ' + ALL_GROUPS.join('|') + ']');
    process.exitCode = 1;
    return;
  }
  /* 刷新互斥：桥触发 / 定时任务 / 手动跑重叠时后到者直接跳过，避免并发写同一批快照 */
  const lockFp = path.join(DATA, '.refresh.lock');
  const lk = util.acquireLock(lockFp);
  if (!lk.ok) {
    console.log('已有刷新在运行（pid ' + lk.holder.pid + '，起于 ' + lk.holder.startedAt + '），本趟跳过。');
    return;
  }
  try {
    await runAll(only, t0);
  } finally {
    util.releaseLock(lockFp);
  }
}

async function runAll(only, t0) {
  RUN.cfg = config.load();
  RUN.owner = resolveOwner();
  site.materialize(); /* data/_site.js：brand + entries 每次刷新物化，页面注入不依赖触发桥 */
  /* bridge 已注入的 OW_* 优先；终端直跑时按 active.json 补齐 */
  const uenv = {};
  for (const [k, v] of Object.entries(profile.userEnv())) if (!process.env[k]) uenv[k] = v;
  RUN.env = config.childEnv(uenv);
  /* 能力判定（§2.3）：unconfigured / disabled 的组不启动子进程，结果直接记该状态 */
  let credNames = [];
  try { credNames = require('../tools/credctl').names(); } catch (e) { /* 无凭据库按空处理 */ }
  RUN.caps = caps.evaluate({ cfg: RUN.cfg, profile: userspace.activeProfile(), cred: credNames });
  const lastRun = {};
  const results = [];
  console.log(`[${nowStamp()}] Open Workbench 数据刷新开始${only ? '（--only ' + only + '）' : ''}…`);
  if (RUN.owner) console.log(`  当前用户：${RUN.owner.nick || ''}（${RUN.owner.empId}）· Cookie 来源按个人中心配置`);
  else console.warn('  ⚠ 未登录工作台用户：按本机 Chrome Default 取 Cookie，快照不标归属（个人中心登录后重跑可按用户取数）');
  const RUNNERS = { data: refreshData, okr: refreshOkr, cust: refreshCust, custusage: refreshCustUsage, campaign: refreshCampaign, custfiles: refreshCustfiles, leads: refreshLeads, ainews: refreshAiNews, relations: refreshRelations, ppl: refreshPpl, presales: refreshPresales, ops: refreshOps, dingtalk: refreshDingtalk, todo: refreshTodo, team: refreshTeam, ledger: refreshLedger, wechat: refreshWechat, worklog: refreshWorklog, cases: refreshCases, industry: refreshIndustry, qwc: refreshQwc, aitable: refreshAitable, crs: refreshCrs, ontology: refreshOntology };
  const enabled = (RUN.cfg.refresh || {}).groups || {};
  const skipped = [];

  /* 组级聚合（写 _caps.js lastRun）：error > degraded > ok；一项都没跑才是 disabled / unconfigured */
  function worstOf(items) {
    const ss = items.map(r => r.status);
    if (ss.indexOf('error') >= 0) return 'error';
    if (ss.indexOf('degraded') >= 0) return 'degraded';
    if (ss.length && ss.every(s => s === 'disabled')) return 'disabled';
    if (ss.length && ss.every(s => s === 'disabled' || s === 'unconfigured')) return 'unconfigured';
    if (ss.indexOf('ok') >= 0) return 'ok';
    return ss[0] || 'error';
  }
  async function runGroup(g) {
    const local = [];
    if (!RUNNERS[g]) {
      /* 包声明组：核心不执行（数据由包内后端刷新），显式 --only 时给可读说明 */
      local.push({ name: g, status: 'unconfigured', ms: 0, out: '包组由包内后端刷新，核心无 runner' });
      results.push(...local);
      lastRun[g] = { state: 'unconfigured', at: nowStamp(), note: local[0].out };
      return;
    }
    const cs = groupCapState(g);
    if (cs !== 'ok' && g !== 'data') {
      local.push({ name: capLabel(g), status: cs, ms: 0, out: cs === 'disabled'
        ? '已在系统设置关闭（features），对应页面隐藏'
        : '能力未配置，对应页面隐藏 · ' + capFixHint(g) });
    } else {
      /* 单组运行器抛错只降级本组（记 error + lastRun），不得 reject 整个 runGroup——
       * 否则 Promise.all 短路，并行批里剩余组全部跳过 */
      try { await RUNNERS[g](local); }
      catch (e) { local.push({ name: capLabel(g), status: 'error', ms: 0, out: '运行器异常（保留旧快照）：' + String(e && e.message || e).slice(0, 160) }); }
    }
    results.push(...local);
    const state = worstOf(local);
    const rep = local.find(r => r.status === state) || local[0] || {};
    lastRun[g] = { state, at: nowStamp(), note: String(rep.out || '').slice(0, 120) };
  }

  /* 包组只在显式 --only 时纳入（默认全量不跑无 runner 的组） */
  const plan = ALL_GROUPS.filter(g => {
    if (g.indexOf('pack.') === 0) return only === g;
    return only ? only === g : enabled[g] !== false;
  });
  if (!only) for (const g of config.GROUPS) if (enabled[g] === false) skipped.push(g);
  if (skipped.length) console.log('  已在系统设置停用：' + skipped.join(' · '));
  try {
    /* 依赖顺序：cust 先行（ppl / custfiles / cases 消费其产物）；wechat 次之（ontology 的微信源吃其 graph_data.json）；
     * 其余并行；team / todo / ontology 殿后（team 消费 relations 快照做角色归类；todo 消费 dingtalk 与当日会话；
     * ontology 消费 dingtalk/relations/ppl/wechat 快照） */
    for (const g of plan.filter(g => g === 'cust')) await runGroup(g);
    for (const g of plan.filter(g => g === 'custusage')) await runGroup(g);
    for (const g of plan.filter(g => g === 'wechat')) await runGroup(g);
    await Promise.all(plan.filter(g => g !== 'cust' && g !== 'custusage' && g !== 'wechat' && g !== 'team' && g !== 'todo' && g !== 'ontology').map(runGroup));
    for (const g of plan.filter(g => g === 'team' || g === 'todo' || g === 'ontology')) await runGroup(g);
  } catch (e) { console.error('刷新编排异常：', e.message || e); }
  results.forEach(r => { if (r.status === 'ok' && !r.ms) r.ms = Date.now() - t0; });
  /* 演示模式全站脱敏词典：吃全量快照 + 本体生效图，故排在所有组之后（含殿后的 ontology）。
   * 不进 results（它不是数据源，是各页共用的派生产物）；失败只告警——缺这份产物时 demo-mode.js
   * 退回按本页已加载快照现收，词典偏小但页面照常。 */
  try {
    const demoAlias = require('./lib/demo_alias');
    const dd = demoAlias.build();
    const wr = demoAlias.write(dd);
    if (wr.skipped) console.warn('  演示脱敏词典未更新：' + wr.note);
    else console.log(`  演示脱敏词典 data/demo_alias.js · 企业 ${dd.entities.length} 组 · 项目名 ${dd.projects.length} 个`);
  } catch (e) { console.warn('  写 data/demo_alias.js 失败：' + (e.message || e)); }
  /* 案例统一库（casehub）：四库快照的归一化派生产物，只读本地文件亚秒级。
   * 全量刷新，或 cases / qwc / industry 任一单组刷新后重建（对应上游快照可能已更新）；
   * intel 索引不在 refresh 组里，走 npm run case-index 后用 npm run casehub 单独重建。 */
  if (!only || ['cases', 'qwc', 'industry'].indexOf(only) >= 0) {
    try {
      const r = await runNode('casehub_build.js', 60 * 1000);
      if (r.ok) {
        try {
          const st = JSON.parse((r.out || '').trim().split('\n').filter(Boolean).pop());
          console.log(`  案例统一库 data/casehub.js · ${st.total} 条（发布材料 ${st.mine} / 千问办公 ${st.qwc} / 内部索引 ${st.intel} / 工业软件 ${st.industry}）· 可对外 ${st.shareable} · 近30天 ${st.recent30}`);
        } catch (e) { console.log('  案例统一库 data/casehub.js 已重建'); }
      } else console.warn('  casehub 重建失败（保留旧快照）：' + ((r.err || r.note || '').trim().split('\n').pop() || ''));
    } catch (e) { console.warn('  casehub 重建异常（保留旧快照）：' + (e.message || e)); }
  }
  if (RUN.owner && results.some(r => r.status !== 'error')) {
    try { userspace.writeOwner(ROOT, RUN.owner); } catch (e) { console.warn('  写 data/.owner.json 失败：' + (e.message || e)); }
  }
  summary(results);
  /* 能力快照回写：判定结果 + 页面可见性 + 各组 lastRun（--only 未跑的组保留旧值） */
  try {
    const prevLast = (capsdoc.readJs(path.join(DATA, '_caps.js')) || {}).lastRun || {};
    capsdoc.materialize(RUN.caps, caps.pagesVisible(RUN.caps), { lastRun: Object.assign({}, prevLast, lastRun) });
  } catch (e) { console.warn('  写 data/_caps.js 失败：' + (e.message || e)); }
  /* 退出码：有 error 为 1（定时任务可感知）；--lenient 保持旧行为恒 0。
   * 用 exitCode 而非 process.exit，保证 finally 里的锁释放先执行。 */
  if (!process.argv.includes('--lenient') && results.some(r => r.status === 'error')) process.exitCode = 1;
}

if (require.main === module) main().catch(e => {
  console.error('刷新编排异常：', (e && e.stack) || e);
  process.exitCode = 1;
});

module.exports = { dingtalkResultStatus, parseDingtalkStat, summaryCompletionLine, leadsDiffNotify, custDiffNotify, custUsageNotify };

