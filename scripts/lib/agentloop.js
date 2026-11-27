'use strict';
/*
 * AgentLoop 观测（本地桥侧）：LoongSuite Pilot 上报的 SLS 项目 ＋ CreateTicket 免登嵌入
 *
 * 数据链路：Pilot hook 采集 Qoder / Claude Code / Codex 等编码 Agent 的会话与 Trace
 *   → 阿里云 AgentLoop workspace（SLS 项目，cn-beijing）
 *   → 工作台「AgentLoop」页经 CreateTicket 出票免登嵌入 SLS 检索页。
 *
 * 凭据：Pilot 上报账号的阿里云 AKSK，存加密凭据库（credctl `agentloop-sls` 条目，
 *   user=AccessKey ID，password=AccessKey Secret），只写不回显——响应只给掩码。
 * 本模块只做只读操作（listLogstores 探活 + 出票），不改任何云端状态。
 */
const credctl = require('../../tools/credctl.js');
const sls = require('./sls');
const config = require('./config');

const VAULT_NAME = 'agentloop-sls';
const CONSOLE = 'https://agentloop.example.com/agentloop/home';

/* 嵌入视图解析：config.agentloop.views 优先（[{id,t,sub,project,logstore,region}]），
 * 兜底解析 pilotConfig（~/.loongsuite-pilot/config.json）中带 project+logstore 的上报目标。
 * 都没有 → VIEWS 为空，test/ticket 返回 unconfigured，页面与导航据此隐藏。 */
function resolveViews() {
  const a = (config.loadFile() || {}).agentloop || {};
  if (Array.isArray(a.views) && a.views.length) return a.views;
  try {
    const fp = config.expand(a.pilotConfig || '~/.loongsuite-pilot/config.json');
    const seen = [];
    (function walk(x) {
      if (!x || typeof x !== 'object') return;
      if (Array.isArray(x)) { x.forEach(walk); return; }
      if (x.project && x.logstore) { seen.push(x); return; }
      Object.keys(x).forEach(k => { if (k !== 'views') walk(x[k]); });
    })(JSON.parse(require('fs').readFileSync(fp, 'utf8')));
    return seen.map(v => ({
      id: v.id || v.logstore, t: v.t || v.title || v.logstore, sub: v.sub || v.logstore,
      project: v.project, logstore: v.logstore, region: v.region || 'cn-beijing'
    }));
  } catch (e) { return []; }
}
const VIEWS = resolveViews();

const TICKET_TTL = 86400; /* 免登票据 24h（accessToken 上限即 1 天），到期前 5 分钟自动换新 */

function maskAk(ak) {
  return ak.length <= 8 ? ak.slice(0, 2) + '****' : ak.slice(0, 4) + '****' + ak.slice(-4);
}

function getCreds() {
  const it = credctl.get(VAULT_NAME);
  if (!it || !it.user || !it.password) return null;
  return { ak: String(it.user), sk: String(it.password), mask: maskAk(String(it.user)), updatedAt: it.updatedAt || null };
}

function setCreds(ak, sk) {
  CACHE = null; /* 换号后旧号的票立即作废 */
  credctl.set(VAULT_NAME, { url: '', user: ak, password: sk, note: 'AgentLoop 观测 SLS 免登嵌入（Pilot 上报账号 AK）' });
}

function clearCreds() {
  CACHE = null;
  return credctl.remove(VAULT_NAME);
}

function validate(akId, sk) {
  if (!/^[A-Za-z0-9]{10,64}$/.test(akId)) return 'AccessKey ID 不合法（10–64 位字母数字，LTAI 开头）';
  if (!/^[A-Za-z0-9]{24,64}$/.test(sk)) return 'AccessKey Secret 不合法（24–64 位字母数字）';
  return '';
}

/* 连通性测试：逐视图列 logstore（只读）＋ 出票。
 *   出票复用 ticket() 的同一张主票（不出独立短票）——SLS 账号内有效票据配额有限，
 *   新出一张会驱逐较早的票，把页面 iframe 正在用的主票挤失效（TicketUnavailable）。 */
async function test() {
  const c = getCreds();
  if (!c) return { ok: false, code: 'no-creds', note: '尚未配置凭据' };
  if (!VIEWS.length) return { ok: false, code: 'unconfigured', note: '未配置 agentloop 视图（config.agentloop.views）' };
  const targets = [];
  for (const v of VIEWS) {
    try {
      const stores = await sls.listLogstores(v.project, v.region, c);
      const has = stores.indexOf(v.logstore) >= 0;
      targets.push({ id: v.id, t: v.t, ok: has, note: has ? 'logstore ' + v.logstore + ' 可读' : '项目可访问但未见 ' + v.logstore + '（可能尚未上报）' });
    } catch (e) {
      targets.push({ id: v.id, t: v.t, ok: false, note: String(e.message || e).slice(0, 120) });
    }
  }
  let ticketOut = { ok: true, note: '出票成功' };
  try {
    const tk = await createTicketCached(false);
    ticketOut = { ok: true, note: '出票成功 · 有效至 ' + String(tk.expireAt).replace('T', ' ').slice(5, 16) };
  } catch (e) { ticketOut = { ok: false, note: String(e.message || e).slice(0, 120) }; }
  return { ok: targets.every(x => x.ok) && ticketOut.ok, targets: targets, ticket: ticketOut };
}

/* 出票（内存缓存；force=1 强制换新）。返回 views[].path 与 sls.CONSOLE_BASE 拼接即完整免登 URL */
let CACHE = null;
async function createTicketCached(force) {
  if (!VIEWS.length) { const e = new Error('未配置 agentloop 视图（config.agentloop.views）'); e.code = 'unconfigured'; throw e; }
  if (!force && CACHE && Date.now() < CACHE.expireAt - 5 * 60 * 1000) return CACHE.result;
  const c = getCreds();
  if (!c) { const e = new Error('尚未配置阿里云 AKSK'); e.code = 'no-creds'; throw e; }
  const t = await sls.createTicket(c, TICKET_TTL);
  const result = {
    ticket: t.ticket,
    ttl: t.ttl,
    issuedAt: new Date().toISOString(),
    expireAt: new Date(Date.now() + t.ttl * 1000).toISOString(),
    base: sls.CONSOLE_BASE,
    views: VIEWS.map(v => ({
      id: v.id, t: v.t, sub: v.sub, project: v.project, logstore: v.logstore, region: v.region,
      path: sls.embedLogsearchPath(v, t.ticket)
    }))
  };
  CACHE = { result: result, expireAt: Date.now() + t.ttl * 1000 };
  return result;
}

module.exports = { VIEWS, CONSOLE, getCreds, setCreds, clearCreds, validate, test, ticket: createTicketCached };
