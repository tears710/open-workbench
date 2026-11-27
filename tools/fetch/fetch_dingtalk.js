#!/usr/bin/env node
/*
 * Open Workbench · 钉钉办公快照拉取（零依赖，npm run refresh --only dingtalk 或直接 node 运行）
 *
 * 职责：经 dws CLI（钉钉统一接入层）汇集个人置顶、定向搜索及窗口消息中的会话（群聊+单聊），
 *       完成「客户 / BTE 相关」打标、近期活跃识别，从聊天记录启发式提取待办工作项，
 *       并拉取钉钉日历日程与已提交日志（日报/周报）中的客户相关条目作触达证据。
 * 产物：data/dingtalk.json + data/dingtalk.js（window.__DINGTALK__ / __DINGTALK_FETCHED_AT__，原子写）
 * 配置：tools/dingtalk_watch.json（个人关注配置：BTE 名单 / 窗口天数 / 关键词；模板 .example 入库）
 * 降级：dws 未登录 / 首个会话源失败时退出码非 0（refresh 编排保留旧快照）；
 *       后续搜索、消息、@我、日历或日志源失败/不完整时写入 degraded 快照及 sourceFailures；
 *       消息与日志摘录仅落本机 gitignore 快照，凭据不经过本脚本（dws CLI 自管 OAuth）。
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const DATA = path.join(ROOT, 'data');

/* ---------------- 基础工具 ---------------- */
function nowStamp() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  const tz = -d.getTimezoneOffset(), sg = tz >= 0 ? '+' : '-', ah = p(Math.floor(Math.abs(tz) / 60)), am = p(Math.abs(tz) % 60);
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}${sg}${ah}${am}`;
}
function readJson(fp) {
  try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; }
}
function atomicWrite(fp, content) {
  const tmp = fp + '.tmp';
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, fp);
}
function fail(code, message, extra) {
  process.stdout.write(JSON.stringify(Object.assign({ ok: false, code, message }, extra || {})) + '\n');
  process.exit(1);
}

/* ---------------- dws CLI 定位与调用 ---------------- */
/* 本机多套 dws 并存：QoderWork shim（~/.qoderwork/bin，自管 OAuth 常态已登录，纯子命令命令面）
 * 优先于新版 ~/.qoder/bin/dws；环境变量可强制指定。 */
function dwsBinCandidates(env, home) {
  const vars = env || process.env;
  const base = home || os.homedir();
  const cands = [];
  if (vars.OW_DWS_BIN) cands.push(vars.OW_DWS_BIN);
  if (vars.DWS_BIN) cands.push(vars.DWS_BIN);
  cands.push(path.join(base, '.qoderwork', 'bin', 'dws'),
    path.join(base, '.qoder', 'bin', 'dws'));
  cands.push('dws');
  return Array.from(new Set(cands));
}
function findDwsBin(options) {
  const opts = options || {};
  const candidates = dwsBinCandidates(opts.env, opts.home);
  return candidates.find(candidate => candidate === 'dws' || fs.existsSync(candidate)) || 'dws';
}
function parseJson(text) {
  try { return JSON.parse(String(text || '')); } catch (e) { return null; }
}
function isSensitiveKey(key) {
  const normalized = String(key || '').replace(/[^a-z0-9]/gi, '').toLowerCase();
  if (normalized === 'nexttoken' || normalized === 'pagetoken') return false;
  return normalized === 'stdout' || normalized === 'stderr'
    || normalized === 'token' || normalized.endsWith('token')
    || normalized.includes('secret') || normalized.includes('password')
    || normalized.includes('cookie') || normalized.includes('authorization')
    || normalized.includes('apikey');
}
function sanitizeDiagnostic(value) {
  if (Array.isArray(value)) return value.map(sanitizeDiagnostic);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (isSensitiveKey(key)) continue;
    out[key] = sanitizeDiagnostic(item);
  }
  return out;
}
function dws(args, timeoutMs, dependencies) {
  const deps = dependencies || {};
  return new Promise(resolve => {
    const bin = (deps.findDwsBin || findDwsBin)();
    const run = deps.execFile || execFile;
    run(bin, args, { timeout: timeoutMs || 30000, maxBuffer: 32 * 1024 * 1024, env: process.env },
      (err, stdout, stderr) => {
        const outJson = parseJson(stdout);
        const errJson = parseJson(stderr);
        /* dws 错误契约：顶层 { error: { category, code, message, hint, actions } }，通常在 stderr。 */
        const errorBody = [outJson, errJson].find(j => j && j.error);
        if (errorBody) {
          const error = errorBody.error;
          const structured = {
            ok: false,
            auth: error.category === 'auth',
            code: error.code || '',
            message: error.message || 'dws 调用失败',
            hint: error.hint || '',
            json: sanitizeDiagnostic(outJson || errJson)
          };
          for (const key of [
            'reason', 'retryable', 'trace_id', 'server_error_code', 'retry_after_seconds',
            'next_retry_at', 'details', 'actions'
          ]) {
            if (error[key] !== undefined) structured[key] = sanitizeDiagnostic(error[key]);
          }
          resolve(structured);
          return;
        }
        const json = outJson || errJson;
        if (err) {
          resolve({
            ok: false,
            partial: !!json,
            code: 'dws_exit',
            message: String(err.message || err).split('\n')[0],
            json: sanitizeDiagnostic(json)
          });
          return;
        }
        if (!json) {
          resolve({ ok: false, code: 'invalid_json', message: 'dws 未返回有效 JSON' });
          return;
        }
        resolve({ ok: true, json });
      });
  });
}

/* ---------------- 个人关注配置（tools/dingtalk_watch.json） ---------------- */
const DEFAULT_WATCH = {
  btes: [],                 /* 配合的商务经理名单 [{ name, note }] */
  bteGroupKeywords: ['BTE'],/* 群名含这些关键词也打 BTE 标 */
  extraKeywords: [],        /* 附加客户关键词（客户池之外） */
  windowDays: 7,            /* 消息扫描窗口（天） */
  maxSearchTargets: 40,     /* chat search 定向搜索的客户名上限（+BTE 名/关键词，90s 软预算） */
  maxTodos: 60,             /* 待办输出上限 */
  recentActiveDays: 3,      /* 旧会话分析的「近期活跃」阈值（天），需 <= windowDays */
  groupActivityDays: 30,    /* 群台账活跃窗口：页面台账只列窗口内活跃的客户群 */
  maxMessagePages: 40,      /* 消息扫描翻页上限（每页 100 条；扫描窗 = max(短窗口, 活跃窗口)） */
  maxMentionPages: 10,      /* message list-mentions 翻页上限（每页 50 条） */
  calendarPastDays: 14,     /* 日历日程回看天数（过去） */
  calendarFutureDays: 14,   /* 日历日程预约天数（未来） */
  reportDays: 20,           /* 日志（日报/周报）回看天数（服务端单次查询上限 20 天） */
  maxReportPages: 2,        /* report outbox 翻页上限（每页 20 条） */
  maxTodoPages: 3           /* 钉钉待办翻页上限（每页 20 条；未完成 × creator/executor/participant） */
};
function clampInt(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}
function normalizeWatch(value) {
  const watch = value || {};
  return {
    groupActivityDays: clampInt(watch.groupActivityDays, DEFAULT_WATCH.groupActivityDays, 1, 365),
    maxMessagePages: clampInt(watch.maxMessagePages, DEFAULT_WATCH.maxMessagePages, 1, 100),
    maxMentionPages: clampInt(watch.maxMentionPages, DEFAULT_WATCH.maxMentionPages, 1, 50),
    calendarPastDays: clampInt(watch.calendarPastDays, DEFAULT_WATCH.calendarPastDays, 0, 90),
    calendarFutureDays: clampInt(watch.calendarFutureDays, DEFAULT_WATCH.calendarFutureDays, 1, 90),
    reportDays: clampInt(watch.reportDays, DEFAULT_WATCH.reportDays, 1, 20),
    maxReportPages: clampInt(watch.maxReportPages, DEFAULT_WATCH.maxReportPages, 1, 10),
    maxTodoPages: clampInt(watch.maxTodoPages, DEFAULT_WATCH.maxTodoPages, 1, 10)
  };
}
function loadWatch() {
  const fp = path.join(ROOT, 'tools', 'dingtalk_watch.json');
  const j = readJson(fp);
  const merged = Object.assign({}, DEFAULT_WATCH, j || {});
  Object.assign(merged, normalizeWatch(j || {}));
  if (!j) merged._missing = true;
  return merged;
}

/* ---------------- 客户名单（客户池 + 画像短名 + 手工映射 + PPL 客户） ---------------- */
/* 返回 [{ short, full, alias[] }]：short 用于群名匹配（短），full 为池内实体全名，
 * alias 为省市前剥离变体（示例客户庚 → 重工），补日程/群名常用简称的召回。 */
const PROVINCE_CITY_RE = /^(山东省|山东|济南市|济南|青岛市|青岛|北京市|北京|上海市|上海|广东省|广东|广州市|广州|深圳市|深圳|浙江省|浙江|杭州市|杭州|江苏省|江苏|南京市|南京|湖北省|湖北|湖南省|湖南|四川省|四川|河南省|河南|河北省|河北|山西省|山西|陕西省|陕西|天津市|天津|重庆市|重庆|中国)/;
const COMPANY_SUFFIX_RE = /(股份有限公司|集团股份有限公司|集团有限公司|有限责任公司|有限公司)$/;
/* 剥离后仅剩通用词时不收（济南日报 → 日报 会误命中日志类日程） */
const GENERIC_ALIAS = new Set(['日报', '周报', '月报', '信息', '科技', '软件', '智能', '数据', '集团', '网络', '数字',
  '时代', '传媒', '文化', '教育', '能源', '电子', '机械', '汽车', '医药', '生物', '化工', '证券', '银行', '保险',
  '地产', '互联', '服务', '技术', '平台', '系统', '工程', '实业', '控股', '投资']);
function shortAliases(name) {
  const base = String(name || '').replace(/[(（][^)）]*[)）]/g, '').replace(COMPANY_SUFFIX_RE, '');
  const stripped = base.replace(PROVINCE_CITY_RE, '');
  if (!stripped || stripped === base || stripped.length < 2) return [];
  return GENERIC_ALIAS.has(stripped) ? [] : [stripped];
}
function loadCustomers() {
  const out = [];
  const seen = new Set();
  const shortByFull = new Map();
  const push = (short, full) => {
    if (!short || seen.has(short)) return;
    seen.add(short);
    if (full && full !== short) shortByFull.set(full, short);
    const alias = Array.from(new Set(shortAliases(short).concat(shortAliases(full))));
    out.push({ short, full: full || short, alias });
  };
  /* cust_map.json：{ custs: [{ short, name }] }（profiles_fetch 的输入映射） */
  const cm = readJson(path.join(ROOT, 'tools', 'cust_map.json'));
  (cm && Array.isArray(cm.custs) ? cm.custs : []).forEach(c => push(c.short, c.name));
  /* profiles.json：键为短名，值含 pool 全名 */
  const prof = readJson(path.join(ROOT, 'tools', 'inbox', 'profiles.json'));
  if (prof && typeof prof === 'object' && !Array.isArray(prof)) {
    Object.entries(prof).forEach(([short, v]) => push(short, v && v.pool));
  }
  /* pool_records.json / ppl_records.json：全名（长名匹配客户群命名习惯）；已有短名映射的以短名入库，
   * PPL 带出客户池之外的在谈客户（如尚未入池的潜在商机主体） */
  const pool = readJson(path.join(ROOT, 'tools', 'inbox', 'pool_records.json'));
  (Array.isArray(pool) ? pool : []).forEach(r => {
    if (!r || !r.name) return;
    push(shortByFull.get(r.name) || r.name, r.name);
  });
  const ppl = readJson(path.join(ROOT, 'tools', 'inbox', 'ppl_records.json'));
  (Array.isArray(ppl) ? ppl : (ppl && Array.isArray(ppl.rows) ? ppl.rows : [])).forEach(r => {
    if (!r) return;
    [r.poolName, r.customerName].forEach(n => { if (n) push(shortByFull.get(n) || n, n); });
  });
  return out;
}
function normalizeCustomerText(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[\s\u3000()（）[\]【】{}《》「」『』,，.。;；:：'"“”‘’·・\-—_\/\\|+&]/g, '');
}
/* extraKeywords 两种形态：字符串（关键词即客户键）与 { alias, cust }（昵称映射到客户短名，
 * 如「示例现代」→「山东示例客户壬」——品牌名与工商名无字面关系，只能人工给） */
function normalizeAliases(extraKeywords) {
  const out = [];
  (Array.isArray(extraKeywords) ? extraKeywords : []).forEach(k => {
    if (typeof k === 'string') {
      const s = k.trim();
      if (s) out.push({ needle: s, cust: s });
      return;
    }
    if (!k || typeof k !== 'object') return;
    const needle = String(k.alias || k.needle || '').trim();
    if (!needle) return;
    out.push({ needle, cust: String(k.cust || k.short || '').trim() || needle });
  });
  return out;
}
function matchCustomersForGroup(name, customers) {
  const normalizedName = normalizeCustomerText(name);
  const custKeys = [];
  const seen = new Set();
  for (const customer of (Array.isArray(customers) ? customers : [])) {
    if (!customer) continue;
    const key = customer.short || customer.full;
    const identity = normalizeCustomerText(key);
    if (!key || !identity || seen.has(identity)) continue;
    const candidates = [customer.short, customer.full].concat(customer.alias || [])
      .map(normalizeCustomerText)
      .filter(candidate => candidate.length >= 2);
    if (!candidates.some(candidate => normalizedName.includes(candidate))) continue;
    seen.add(identity);
    custKeys.push(String(key));
  }
  return { custKeys, customerStatus: custKeys.length ? 'matched' : 'pending' };
}

/* ---------------- 客户分层（述职口径，提取自 assets/components/core.js 的 CUST_META 静态层） ---------------- */
/* 页面侧另有 window.SA.CUST_META 兜底；此处提取使 data/dingtalk.json 对 Agent 跨会话自包含 */
function loadCustSeg() {
  const seg = {};
  try {
    const src = fs.readFileSync(path.join(ROOT, 'assets', 'components', 'core.js'), 'utf8');
    const re = /'([^'\n]{1,30})':\s*\{\s*seg:\s*'([^']+)'/g;
    let m;
    while ((m = re.exec(src))) seg[m[1]] = m[2]; /* 唯一命中 CUST_META 条目（'客户名': { seg: '分层'） */
  } catch (e) { /* core.js 缺失或格式变化时静默降级为空映射 */ }
  return seg;
}

/* ---------------- 解析（容忍 dws 各命令字段差异） ---------------- */
function pick(o, keys) {
  for (const k of keys) { if (o && o[k] != null && o[k] !== '') return o[k]; }
  return null;
}
/* 顶层可能是数组，或 result/data/data.data 下的 items/messages/conversations/groups/chats/list */
function responseContainers(j) {
  const out = [];
  const seen = new Set();
  const visit = value => {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    out.push(value);
    for (const key of ['result', 'data']) visit(value[key]);
  };
  visit(j);
  return out;
}
const ITEM_COLLECTION_FIELDS = ['items', 'messages', 'conversations', 'groups', 'chats', 'list'];
function directItems(value) {
  if (Array.isArray(value)) return value;
  for (const container of responseContainers(value)) {
    if (Array.isArray(container)) return container;
    for (const key of ITEM_COLLECTION_FIELDS) {
      if (Array.isArray(container[key])) return container[key];
    }
  }
  return [];
}
function partialFailureEnvelope(j) {
  for (const container of responseContainers(j)) {
    if (Array.isArray(container.succeeded) || Array.isArray(container.failed)) return container;
  }
  return null;
}
function extractItems(j) {
  const envelope = partialFailureEnvelope(j);
  if (envelope && Array.isArray(envelope.succeeded)) {
    return envelope.succeeded.flatMap(entry => directItems(entry));
  }
  return directItems(j);
}
const COMPLETENESS_FIELDS = [
  'complete', 'hasMore', 'partial', 'truncated', 'truncatedByPageLimit',
  'truncatedByResultLimit', 'failedCount', 'nextPage', 'nextToken', 'endpoint_exhausted', 'pagesFetched',
  'stopReason', 'failures'
];
const ERROR_DIAGNOSTIC_FIELDS = [
  'code', 'message', 'hint', 'reason', 'retryable', 'trace_id', 'server_error_code',
  'retry_after_seconds', 'next_retry_at', 'details', 'actions'
];
function extractCompleteness(j) {
  const containers = responseContainers(j).reverse();
  const out = {};
  for (const container of containers) {
    for (const key of COMPLETENESS_FIELDS) {
      if (container[key] !== undefined) out[key] = sanitizeDiagnostic(container[key]);
    }
  }
  const envelope = partialFailureEnvelope(j);
  if (envelope) {
    const succeeded = Array.isArray(envelope.succeeded) ? envelope.succeeded : [];
    const failed = Array.isArray(envelope.failed) ? envelope.failed : [];
    const pagination = j && j.meta && j.meta.pagination && typeof j.meta.pagination === 'object'
      ? j.meta.pagination : {};
    out.complete = false;
    out.partial = true;
    out.failedCount = failed.length;
    if (pagination.next_token !== undefined) out.nextToken = pagination.next_token;
    if (pagination.endpoint_exhausted !== undefined) out.endpoint_exhausted = pagination.endpoint_exhausted;
    out.pagesFetched = succeeded.reduce((sum, entry) => sum + Math.max(1, +entry.pagesFetched || 0), 0);
    out.failures = sanitizeDiagnostic(failed);
  }
  return out;
}
function sourceResult(source, result, itemCount) {
  const diagnostics = {};
  const completeness = extractCompleteness(result.json);
  for (const key of COMPLETENESS_FIELDS) {
    if (result[key] !== undefined) completeness[key] = sanitizeDiagnostic(result[key]);
  }
  if (!result.ok) {
    for (const key of ERROR_DIAGNOSTIC_FIELDS) {
      const value = key === 'message' ? (result.message || result.err || 'dws 调用失败') : result[key];
      if (value !== undefined && value !== '') diagnostics[key] = sanitizeDiagnostic(value);
    }
  }
  return Object.assign({
    source,
    ok: !!result.ok,
    itemCount: itemCount || 0
  }, completeness, diagnostics);
}
function assessSourceHealth(sources) {
  const sourceFailures = [];
  for (const source of sources) {
    const responseFailures = Array.isArray(source.failures) ? source.failures : [];
    const incomplete = source.complete === false || source.hasMore === true || source.partial === true
      || source.truncated === true || source.truncatedByPageLimit === true || source.truncatedByResultLimit === true
      || (+source.failedCount || 0) > 0 || responseFailures.length > 0
      || (source.stopReason && !['complete', 'completed', 'exhausted', 'endpoint_exhausted'].includes(source.stopReason));
    if (!source.ok || incomplete) {
      const failure = { source: source.source };
      for (const key of ERROR_DIAGNOSTIC_FIELDS.concat(COMPLETENESS_FIELDS)) {
        if (source[key] !== undefined && source[key] !== '') failure[key] = sanitizeDiagnostic(source[key]);
      }
      sourceFailures.push(failure);
    }
  }
  return { status: sourceFailures.length ? 'degraded' : 'ok', degraded: sourceFailures.length > 0, sourceFailures };
}
/* 命令面：桥内常用 dws（QoderWork shim，v1.0.52→v1.0.68）继续走纯子命令（兼容旧 shim 备份；
 * + 快捷方式在 1.0.62+ 才有，不作为桥内依赖）。
 * 各 list 源首页省略 --cursor，翻页由 dwsPageAll 追加 hasMore/nextCursor 驱动。 */
function buildDwsCommands(options) {
  const opts = options || {};
  return {
    /* 权威群目录（含 createAt 创建时间与 myRole，无需再逐群查详情） */
    groups: ['chat', 'group', 'list-all', '--limit', '200', '--format', 'json'],
    top: ['chat', 'list-top-conversations', '--limit', '100', '--format', 'json'],
    search: ['chat', 'search', '--query', String(opts.query || ''), '--limit', '20', '--format', 'json'],
    messages: [
      'chat', 'message', 'list-all', '--start', String(opts.start || ''), '--end', String(opts.end || ''),
      '--limit', '100', '--format', 'json'
    ],
    mentions: [
      'chat', 'message', 'list-mentions', '--start', String(opts.start || ''), '--end', String(opts.end || ''),
      '--limit', '50', '--format', 'json'
    ],
    /* 会话深链解析（dingtalk_today 复用）：按会话名搜 im 消息，结果项 openConversationId 可精确对回，
     * applink url 里的数值 cid 是钉钉客户端 scheme 唯一可用的会话标识（openConversationId 直塞报「会话不存在」） */
    imSearch: ['aisearch', 'enterprise', '--queries', String(opts.imQuery || ''), '--types', 'im', '--format', 'json'],
    /* 单聊兜底（im 索引查不到该人时）：按姓名搜人，结果项 url 即 singleconversation?uid= 深链；
     * 常见姓名会命中多人，采信判据「唯一精确同名」在调用侧把关 */
    imPerson: ['aisearch', 'person', '--keyword', String(opts.imQuery || ''), '--dimension', 'name', '--format', 'json'],
    agenda: ['calendar', 'event', 'list', '--start', String(opts.agendaStart || ''), '--end', String(opts.agendaEnd || ''), '--limit', '100', '--format', 'json'],
    reportOutbox: [
      'report', 'outbox', 'list', '--cursor', String(opts.reportCursor != null ? opts.reportCursor : 0),
      '--size', '20', '--start', String(opts.reportStart || ''), '--end', String(opts.reportEnd || ''), '--format', 'json'
    ],
    /* 真实钉钉待办（区别于从群消息启发式提取的 todos）：未完成 × 创建/执行/参与三角色并集 */
    tasks: [
      'todo', 'task', 'list', '--status', 'false', '--role-types', 'creator,executor,participant',
      '--size', '20', '--page', String(opts.todoPage || 1), '--format', 'json'
    ]
  };
}
function pageCursor(j) {
  for (const container of responseContainers(j)) {
    if (container.hasMore !== true) continue;
    const next = pick(container, ['nextCursor', 'cursor', 'nextPage', 'nextToken']);
    if (next != null && next !== '') return String(next);
  }
  return null;
}
/* 限流退避：dws 可重试错误（RATE_LIMIT 等）优先按 retry_after_seconds 退避，缺省线性 2s/4s */
function retryDelayMs(result, attempt) {
  const hinted = +result.retry_after_seconds;
  if (Number.isFinite(hinted) && hinted > 0) return Math.min(hinted * 1000, 10000);
  return Math.min(2000 * attempt, 8000);
}
/* --cursor 翻页驱动（首页省略 --cursor）。返回 { items, pages, result }：
 * - result：成功时为拼接摘要 { ok, json:{ result:{ hasMore, pagesFetched } } }，失败时为末次原始失败；
 * - 可重试失败（retryable）同游标退避重试 retryAttempts 次，不消耗页预算；
 * - 分析型源（消息/@我/搜索/日程）翻页尾部报错视为翻完（dws 已知尾页误报 business error），
 *   权威目录（群列表）尾部报错如实失败，靠已取行保留可用目录并降级（hasUsableGroupCatalog）。 */
async function dwsPageAll(baseArgs, options) {
  const opts = options || {};
  const extract = opts.extract || extractItems;
  const maxPages = Math.max(1, +opts.maxPages || 10);
  const timeoutMs = +opts.timeoutMs || 30000;
  const retryAttempts = Math.max(1, +opts.retryAttempts || 3);
  const call = opts.dwsCall || (args => dws(args, timeoutMs));
  const items = [];
  let pages = 0;
  let cursor;
  let last = null;
  while (pages < maxPages) {
    const args = cursor == null ? baseArgs.slice() : baseArgs.concat(['--cursor', String(cursor)]);
    last = await call(args);
    for (let attempt = 1; !last.ok && last.retryable === true && attempt < retryAttempts; attempt++) {
      await new Promise(resolve => setTimeout(resolve, retryDelayMs(last, attempt)));
      last = await call(args);
    }
    pages++;
    if (last.ok) {
      items.push(...extract(last.json));
      const next = pageCursor(last.json);
      if (!next) {
        return { ok: true, items, pages, result: { ok: true, json: { result: { hasMore: false, pagesFetched: pages } } } };
      }
      cursor = next;
      continue;
    }
    /* 失败：此前已有成功页且源允许 → 尾页误报按翻完处理（含首页 0 条的空窗口）；否则原样失败（保留已取 items） */
    if (opts.tailAsExhausted === true && pages > 1) {
      return { ok: true, items, pages, result: { ok: true, json: { result: { hasMore: false, pagesFetched: pages - 1 } } } };
    }
    if (items.length > 0) last.partial = true;
    return { ok: false, items, pages, result: last };
  }
  return { ok: true, items, pages, result: { ok: true, json: { result: { hasMore: true, pagesFetched: pages, stopReason: 'page_limit' } } } };
}
/* message list-all/list-mentions：result.conversationMessagesList = [{ openConversationId, title, singleChat, messages[] }]，
 * 摊平为消息并回填会话名/单聊标记，供会话索引与 @我 合并复用 */
function extractMessageEntries(j) {
  const out = [];
  for (const container of responseContainers(j)) {
    if (!Array.isArray(container.conversationMessagesList)) continue;
    for (const entry of container.conversationMessagesList) {
      if (!entry || !Array.isArray(entry.messages)) continue;
      for (const m of entry.messages) {
        if (!m || typeof m !== 'object') continue;
        out.push(Object.assign({}, m, {
          conversationName: entry.title || m.conversationName || '',
          singleChat: entry.singleChat === true || entry.singleChat === 'true'
        }));
      }
    }
    break;
  }
  return out;
}
function timeValueMs(value) {
  if (value == null || value === '') return 0;
  const n = Number(value);
  if (Number.isFinite(n) && n > 1e12) return Math.trunc(n);
  if (Number.isFinite(n) && n > 1e9 && n < 1e12) return Math.trunc(n * 1000);
  const parsed = new Date(String(value).replace(' ', 'T')).getTime();
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}
function extractGroupCreatedAt(group) {
  const source = unwrapBusinessObject(group);
  const value = pick(source, [
    'createTime', 'createdAt', 'createAt', 'gmtCreate', 'groupCreateTime',
    'createdTime', 'creationTime', 'create_time'
  ]);
  const createdAtMs = timeValueMs(value);
  return createdAtMs
    ? { createdAt: new Date(createdAtMs).toISOString(), createdAtMs, createdKnown: true }
    : { createdAt: null, createdAtMs: 0, createdKnown: false };
}
function activityTimeMs(item) {
  return timeValueMs(pick(item, [
    'latestMessageTime', 'lastMessageTime', 'lastMsgTime', 'lastMsgCreateAt', 'activeTime',
    'latestMsgTime', 'lastActiveAt', 'gmtModified'
  ]));
}
function hasUsableGroupCatalog(result, items) {
  return !!result && (result.ok === true || (Array.isArray(items) && items.length > 0));
}
function mapGroupActivity(groups, activityItems, startMs, nowMs, activityComplete) {
  const byId = new Map();
  for (const item of (Array.isArray(activityItems) ? activityItems : [])) {
    const id = convId(item);
    const atMs = activityTimeMs(item);
    if (!id || !atMs || atMs < startMs || atMs > nowMs) continue;
    const key = String(id);
    if (atMs > (byId.get(key) || 0)) byId.set(key, atMs);
  }
  const complete = activityComplete !== false;
  return (Array.isArray(groups) ? groups : []).map(group => {
    const lastActiveAtMs = byId.get(String(group.id)) || 0;
    const active = lastActiveAtMs > 0;
    return Object.assign({}, group, {
      active90: active ? true : complete ? false : null,
      activityKnown: active || complete,
      lastActiveAt: active ? new Date(lastActiveAtMs).toISOString() : null,
      lastActiveAtMs
    });
  });
}
/* 台账补群：客户命中且非单聊、CID 不在目录里的会话 → 台账群条目（ledgerSource=conv）。
 * 目录外客户群（外部群/互通群等）不进 chat group list-all，但定向搜索与消息扫描已见其
 * CID 与名称；创建时间与角色在目录外来源中不可得，如实标未知。 */
function convLedgerSupplement(conversations, directoryGroups) {
  const directoryCids = new Set((Array.isArray(directoryGroups) ? directoryGroups : []).map(g => g && g.id != null && String(g.id)));
  return (Array.isArray(conversations) ? conversations : [])
    .filter(c => c && !c.single && (c.custKeys || []).length && !directoryCids.has(String(c.id)))
    .map(c => ({
      id: String(c.id),
      name: c.name,
      custKeys: c.custKeys.slice(),
      customerStatus: 'matched',
      memberCount: c.memberCount != null ? c.memberCount : null,
      myRole: null,
      createdAt: null,
      createdAtMs: 0,
      createdKnown: false,
      ledgerSource: 'conv'
    }));
}
function unwrapBusinessObject(json) {
  let value = json;
  const seen = new Set();
  while (value && typeof value === 'object' && !Array.isArray(value) && !seen.has(value)) {
    seen.add(value);
    if (value.result && typeof value.result === 'object') { value = value.result; continue; }
    if (value.data && typeof value.data === 'object') { value = value.data; continue; }
    if (value.conversationInfo && typeof value.conversationInfo === 'object') { value = value.conversationInfo; continue; }
    break;
  }
  if (Array.isArray(value)) return value[0] || {};
  return value && typeof value === 'object' ? value : {};
}
/* 消息正文：钉钉 content 常为 JSON 串（{"content":"文本"}），也可能是纯文本 */
function msgText(m) {
  let c = pick(m, ['content', 'text', 'contentText', 'body']);
  if (c == null) return '';
  if (typeof c === 'object') {
    c = pick(c, ['content', 'text']) != null ? pick(c, ['content', 'text']) : JSON.stringify(c);
  }
  const s = String(c);
  try {
    const j = JSON.parse(s);
    if (j && typeof j === 'object') return String(pick(j, ['content', 'text']) != null ? pick(j, ['content', 'text']) : s);
  } catch (e) { /* 纯文本 */ }
  return s;
}
function msgTime(m) {
  const t = pick(m, ['createTime', 'createTimeMillis', 'sendTime', 'timestamp', 'time', 'gmtCreate']);
  const n = +t;
  if (isFinite(n) && n > 1e12) return n;            /* epoch ms */
  if (isFinite(n) && n > 1e9 && n < 1e12) return n * 1000; /* epoch s */
  const d = t ? new Date(String(t).replace(' ', 'T')) : null;
  return d && !isNaN(d.getTime()) ? d.getTime() : null;
}
function msgSender(m) {
  return {
    id: pick(m, ['senderStaffId', 'senderId', 'senderUserId', 'staffId']),
    name: pick(m, ['senderNick', 'senderName', 'nick', 'sender'])
  };
}
function isSingleConv(c) {
  if (c.singleChat === true || c.singleChat === 'true') return true;
  const t = pick(c, ['conversationType', 'type', 'chatType']);
  return t === '1' || t === 1 || t === 'single' || t === 'SingleChat' || t === 'C2C';
}
function convId(c) { return pick(c, ['openConversationId', 'conversationId', 'cid', 'openconversationId']); }
function convName(c) {
  const n = pick(c, ['title', 'name', 'conversationName', 'conversationTitle', 'nick']);
  return n ? String(n) : '';
}

/* ---------------- 钉钉日历 / 日志（触达证据扩展源） ---------------- */
function oneLineText(value, limit) {
  return String(value == null ? '' : value)
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limit || 200);
}
/* 日历事件在 data.events 容器下（extractItems 的集合字段不含 events），需专用提取 */
function extractCalendarEvents(j) {
  for (const container of responseContainers(j)) {
    if (Array.isArray(container.events)) return container.events;
  }
  return [];
}
function calendarEventTimeMs(event, key) {
  const slot = event && typeof event === 'object' ? event[key] : null;
  const value = slot && typeof slot === 'object' ? pick(slot, ['dateTime', 'date', 'time']) : slot;
  return timeValueMs(value);
}
/* 正文文本匹配客户：短名/全名/别名去标点后 includes，命中返回短名（同群名匹配口径，最短 2 字符） */
function matchCustomersInText(text, customers, extraKeywords) {
  const normalized = normalizeCustomerText(text);
  if (!normalized) return [];
  const hits = [];
  const push = key => { if (key && !hits.includes(String(key))) hits.push(String(key)); };
  for (const customer of (Array.isArray(customers) ? customers : [])) {
    if (!customer) continue;
    const candidates = [customer.short, customer.full].concat(customer.alias || [])
      .map(normalizeCustomerText)
      .filter(candidate => candidate && candidate.length >= 2);
    if (candidates.some(candidate => normalized.includes(candidate))) push(customer.short || customer.full);
  }
  normalizeAliases(extraKeywords).forEach(a => {
    const needle = normalizeCustomerText(a.needle);
    if (needle.length >= 2 && normalized.includes(needle)) push(a.cust);
  });
  return hits;
}
/* 日程归一：过滤取消事件，仅保留与窗口有交集且客户相关的条目（隐私口径同 contextMsgs） */
function normalizeCalendarEvents(events, options) {
  const opts = options || {};
  const customers = Array.isArray(opts.customers) ? opts.customers : [];
  const extraKeywords = Array.isArray(opts.extraKeywords) ? opts.extraKeywords : [];
  const windowStartMs = +opts.windowStartMs || 0;
  const windowEndMs = +opts.windowEndMs || 0;
  const out = [];
  for (const raw of (Array.isArray(events) ? events : [])) {
    if (!raw || typeof raw !== 'object') continue;
    if (String(pick(raw, ['status', 'eventStatus']) || '').toLowerCase() === 'cancelled') continue;
    const startAtMs = calendarEventTimeMs(raw, 'start');
    if (!startAtMs) continue;
    const endAtMs = calendarEventTimeMs(raw, 'end') || startAtMs;
    if (startAtMs > windowEndMs || endAtMs < windowStartMs) continue;
    const title = oneLineText(pick(raw, ['summary', 'title', 'subject']), 120);
    const haystack = title + ' ' + oneLineText(pick(raw, ['description', 'notes', 'content']), 400);
    const custKeys = matchCustomersInText(haystack, customers, extraKeywords);
    if (!custKeys.length) continue;
    out.push({
      eventId: String(pick(raw, ['eventId', 'id', 'uid']) || ''),
      title: title || '（无标题）',
      start: new Date(startAtMs).toISOString(),
      startMs: startAtMs,
      endMs: endAtMs,
      allDay: !(raw.start && raw.start.dateTime),
      custKeys
    });
  }
  return out.sort((a, b) => b.startMs - a.startMs);
}

/* ---------------- 钉钉待办（真实待办，非群消息启发式） ---------------- */
/* todoCards 不在 extractItems 的集合字段内，需专用提取；分页信息同容器 */
function extractTodoCards(j) {
  for (const container of responseContainers(j)) {
    if (Array.isArray(container.todoCards)) return container.todoCards;
  }
  return [];
}
function extractTodoPaging(j) {
  for (const container of responseContainers(j)) {
    if (Array.isArray(container.todoCards)) {
      return { hasMore: container.hasMore === true, page: Number(container.page) || 1, size: Number(container.size) || 20 };
    }
  }
  return { hasMore: false, page: 1, size: 20 };
}
/* 待办归一：--status false 仍会带回 finalStatusStage 非 0 的历史项，本地再过一遍；
 * 标题单行截断（含链接的长标题按 120 字裁），客户按标题匹配（口径同日程） */
function normalizeTodoTasks(cards, options) {
  const opts = options || {};
  const customers = Array.isArray(opts.customers) ? opts.customers : [];
  const limit = Math.max(1, +opts.limit || 60);
  const out = [];
  for (const raw of (Array.isArray(cards) ? cards : [])) {
    if (!raw || typeof raw !== 'object') continue;
    const stage = pick(raw, ['finalStatusStage', 'statusStage']);
    if (stage != null && Number(stage) !== 0) continue;
    const done = pick(raw, ['done', 'isDone', 'finished']);
    if (done === true || done === 'true') continue;
    const taskId = String(pick(raw, ['taskId', 'id']) || '');
    const title = oneLineText(pick(raw, ['subject', 'title', 'topic']), 120);
    if (!taskId || !title) continue;
    const dueMs = timeValueMs(pick(raw, ['dueTime', 'planFinishDate', 'planFinishTime']));
    const createdMs = timeValueMs(pick(raw, ['createdTime', 'createTime', 'gmtCreate']));
    out.push({
      taskId,
      title,
      dueMs,
      due: dueMs ? new Date(dueMs).toISOString() : null,
      createdMs,
      priority: Number(pick(raw, ['priority'])) || null,
      custKeys: matchCustomersInText(title, customers, opts.extraKeywords)
    });
    if (out.length >= limit) break;
  }
  /* 有截止的按截止升序（越逾期越靠前），无截止的排最后 */
  return out.sort((a, b) => (a.dueMs || Number.MAX_SAFE_INTEGER) - (b.dueMs || Number.MAX_SAFE_INTEGER));
}
/* 日志钉钉链接为 dingtalk://…redirect_url=https%3A%2F%2F…viewReport_new.html%3Fid%3D<hex>%26…：
   先按原文取 redirect_url 再单独解码（整体解码后内外层 & 无法区分）。 */
function extractReportId(link) {
  const raw = String(link || '');
  const wrapped = raw.match(/redirect_url=([^&\s"']+)/);
  if (wrapped) {
    try {
      const idm = decodeURIComponent(wrapped[1]).match(/[?&]id=([0-9a-zA-Z]+)/);
      if (idm) return idm[1];
    } catch (e) { /* 非法编码：走直接匹配回退 */ }
  }
  const direct = raw.match(/[?&]id=([0-9a-zA-Z]{8,})/);
  return direct ? direct[1] : '';
}
/* _internalDetailCommands 的 index 从 1 起，与 result 行序对应：index → reportId 映射 */
function reportDetailIdByIndex(commands) {
  const map = new Map();
  (Array.isArray(commands) ? commands : []).forEach(cmd => {
    const m = String((cmd && cmd.command) || '').match(/--report-id\s+([0-9a-zA-Z]+)/);
    const index = +((cmd && cmd.index) || 0);
    if (m && index > 0 && !map.has(index)) map.set(index, m[1]);
  });
  return map;
}
/* 按客户截取相关片段：正文以 ；/; 换行分段后取首个命中该客户的段；
   命中段超 120 字时以客户名出现位置为中心取窗，未命中回退头部（摘录 ≤120 字） */
function custExcerpt(text, custKey, customers, extraKeywords) {
  if (!text) return '';
  const customer = (Array.isArray(customers) ? customers : [])
    .find(c => c && (c.short === custKey || c.full === custKey));
  const baseNames = (customer ? [customer.short, customer.full] : [custKey]).filter(Boolean);
  const rawNames = baseNames.concat(baseNames.map(name => String(name).replace(/\s+/g, '')));
  const candidates = rawNames.map(normalizeCustomerText).filter(candidate => candidate && candidate.length >= 2);
  if (!candidates.length) return oneLineText(text, 120);
  const segments = String(text).split(/[；;\n]/);
  const hit = segments.find(segment => {
    const normalized = normalizeCustomerText(segment);
    return normalized && candidates.some(candidate => normalized.includes(candidate));
  });
  if (!hit) return oneLineText(segments[0], 120);
  if (hit.length <= 120) return oneLineText(hit, 120);
  const pos = rawNames.reduce((acc, name) => {
    if (acc >= 0) return acc;
    const p = hit.indexOf(name);
    return p >= 0 ? p : acc;
  }, -1);
  if (pos < 0) return oneLineText(hit, 120);
  const from = Math.max(0, Math.min(pos - 40, hit.length - 120));
  return oneLineText(hit.slice(from, from + 120), 120);
}
/* 日志行归一：仅保留客户相关条目，摘录 ≤120 字（本机 gitignore 快照，同 contextMsgs 口径）；
   excerpts 按客户存各自相关片段（时间轴按客户展示，避免所有客户共享同一段头部摘录） */
function normalizeReportRows(rows, options) {
  const opts = options || {};
  const customers = Array.isArray(opts.customers) ? opts.customers : [];
  const extraKeywords = Array.isArray(opts.extraKeywords) ? opts.extraKeywords : [];
  const windowStartMs = +opts.windowStartMs || 0;
  const detailIds = opts.detailIdByIndex instanceof Map ? opts.detailIdByIndex : new Map();
  const out = [];
  (Array.isArray(rows) ? rows : []).forEach((raw, index) => {
    if (!raw || typeof raw !== 'object') return;
    const atMs = timeValueMs(pick(raw, ['日期', 'date', 'createTime', 'time']));
    if (!atMs || atMs < windowStartMs) return;
    const title = oneLineText(pick(raw, ['标题', 'title', 'subject']), 120);
    const content = oneLineText(pick(raw, ['日志内容', 'content', '内容', 'summary']), 2000);
    const custKeys = matchCustomersInText(title + ' ' + content, customers, extraKeywords);
    if (!custKeys.length) return;
    const excerpts = {};
    custKeys.forEach(k => { excerpts[k] = custExcerpt(content, k, customers, extraKeywords); });
    out.push({
      reportId: extractReportId(pick(raw, ['钉钉链接', 'link', 'url'])) || detailIds.get(index + 1) || '',
      title: title || '（无标题）',
      sender: oneLineText(pick(raw, ['发送人', 'sender', 'creator']), 40),
      atMs,
      time: new Date(atMs).toISOString(),
      excerpt: content.slice(0, 120),
      excerpts,
      custKeys
    });
  });
  return out.sort((a, b) => b.atMs - a.atMs);
}

/* ---------------- 主流程 ---------------- */
async function main() {
  const watch = loadWatch();
  const customers = loadCustomers();
  const windowMs = Math.max(1, +watch.windowDays || 7) * 86400000;
  const now = Date.now();
  const startMs = now - windowMs;
  const recentMs = now - Math.max(1, +watch.recentActiveDays || 3) * 86400000;
  const groupActivityDays = watch.groupActivityDays;
  const groupActivityStartMs = now - groupActivityDays * 86400000;
  const fmt = ts => {
    const d = new Date(ts), p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  };

  /* 群台账：权威群目录与活跃源相互独立；页面台账只列窗口内活跃的客户群。
   * 活跃推导与短窗口分析共用一次消息扫描（窗口 = max(短窗口, 活跃窗口)），活跃只取 CID+时间，不落正文。 */
  const sourceIntegrity = [];
  const [groupsPage, topPage] = await Promise.all([
    dwsPageAll(buildDwsCommands({}).groups, { maxPages: 30, timeoutMs: 60000 }),
    dwsPageAll(buildDwsCommands({}).top, { maxPages: 1, timeoutMs: 30000 })
  ]);
  const groupItems = groupsPage.items;
  const groupSource = sourceResult('groups', groupsPage.result, groupItems.length);
  /* 游标走完（hasMore=false）即目录完整；页面据此显示「群目录完整」而非「可能不完整」 */
  if (groupSource.ok && groupSource.hasMore !== true) groupSource.complete = true;
  sourceIntegrity.push(groupSource);
  if (!hasUsableGroupCatalog(groupsPage.result, groupItems)) {
    fail('dws_groups', groupsPage.result.message || groupsPage.result.err || 'dws chat group list-all 失败', {
      auth: !!groupsPage.result.auth,
      hint: groupsPage.result.auth ? '运行 dws auth login 完成钉钉授权后重试' : (groupsPage.result.hint || '')
    });
  }
  const groupMap = new Map();
  groupItems.forEach(item => {
    const id = convId(item);
    if (!id) return;
    const key = String(id);
    const creation = extractGroupCreatedAt(item);
    const memberValue = pick(item, ['memberCount', 'member_count', 'userCount', 'memberTotal']);
    const memberNumber = memberValue == null || memberValue === '' ? null : Number(memberValue);
    const next = Object.assign({
      id: key,
      name: convName(item) || '未知',
      /* 群类型：INTERNAL_GROUP / NEW_EXTERNAL_GROUP / OLD_EXTERNAL_GROUP / NORMAL_GROUP / UNKNOWN_TYPE。
       * 客户经营卡据此标「内部 / 外部」，缺类型时退回群名前缀判定（见 dingtalk_group_details.js）。 */
      groupType: pick(item, ['groupType', 'type', 'chatType']) || null,
      custKeys: [],
      customerStatus: 'pending',
      memberCount: Number.isFinite(memberNumber) ? memberNumber : null,
      myRole: pick(item, ['myRole', 'role', 'memberRole', 'userRole']) || null
    }, creation);
    const previous = groupMap.get(key);
    if (!previous) {
      groupMap.set(key, next);
      return;
    }
    if (previous.name === '未知' && next.name !== '未知') previous.name = next.name;
    if (!previous.createdKnown && next.createdKnown) Object.assign(previous, creation);
    if (!previous.groupType && next.groupType) previous.groupType = next.groupType;
    if (previous.memberCount == null && next.memberCount != null) previous.memberCount = next.memberCount;
    if (!previous.myRole && next.myRole) previous.myRole = next.myRole;
  });
  let allGroups = Array.from(groupMap.values()).map(group => Object.assign(
    group,
    matchCustomersForGroup(group.name, customers)
  ));

  /* 消息扫描：一次 walk 同时供活跃推导（全窗）与短窗口分析（本地过滤）；仅 CID+时间用于台账 */
  const scanStartMs = now - Math.max(windowMs, groupActivityDays * 86400000);
  const messagePage = await dwsPageAll(buildDwsCommands({ start: fmt(scanStartMs), end: fmt(now) }).messages, {
    maxPages: watch.maxMessagePages, tailAsExhausted: true, timeoutMs: 45000, extract: extractMessageEntries
  });
  const messageItems = messagePage.items;
  const messageSource = sourceResult('messages', messagePage.result, messageItems.length);
  sourceIntegrity.push(messageSource);
  const msgPages = messagePage.pages;
  const messageDegraded = assessSourceHealth([messageSource]).degraded;
  const activityByCid = new Map();
  messageItems.forEach(m => {
    const id = pick(m, ['openConversationId', 'conversationId', 'cid']);
    const t = msgTime(m);
    if (!id || !t) return;
    const key = String(id);
    if (t > (activityByCid.get(key) || 0)) activityByCid.set(key, t);
  });
  const activityItems = Array.from(activityByCid, ([openConversationId, latestMessageTime]) => ({ openConversationId, latestMessageTime }));
  const activitySource = {
    source: 'activity',
    ok: messageSource.ok,
    complete: messageSource.ok && !messageDegraded,
    itemCount: activityItems.length
  };
  sourceIntegrity.push(activitySource);
  allGroups = mapGroupActivity(allGroups, activityItems, groupActivityStartMs, now, activitySource.complete);
  const groupLedgerHealth = assessSourceHealth([groupSource, activitySource]);

  /* ---------------- 会话索引：openConversationId → 会话（旧页面短窗口分析兼容） ---------------- */
  const convMap = new Map();
  const ensureConv = (id, single, name) => {
    let c = convMap.get(String(id));
    if (!c) {
      c = { id: String(id), name: name || ('会话 ' + String(id).slice(-6)), single: !!single, unread: 0, memberCount: null, msgCount: 0, lastMsgAt: null, lastMsgAtMs: 0, senders: new Set(), inferred: true };
      convMap.set(String(id), c);
    }
    return c;
  };
  /* 原始会话对象归一入表（置顶/搜索通道）；返回是否新增 */
  const addConvItem = c => {
    const id = convId(c);
    if (!id) return false;
    const ex = convMap.get(String(id));
    if (ex) {
      if ((!ex.name || ex.name.startsWith('会话 ')) && convName(c)) ex.name = convName(c);
      return false;
    }
    const fbMs = (() => {
      const t = pick(c, ['lastMessageTime', 'lastMsgTime', 'activeTime', 'updatedTime', 'latestMsgTime']);
      const n = +t;
      if (isFinite(n) && n > 1e12) return n;
      if (isFinite(n) && n > 1e9 && n < 1e12) return n * 1000;
      const d = t ? new Date(String(t).replace(' ', 'T')) : null;
      return d && !isNaN(d.getTime()) ? d.getTime() : 0;
    })();
    convMap.set(String(id), {
      id: String(id),
      name: convName(c) || ('会话 ' + String(id).slice(-6)),
      single: isSingleConv(c),
      unread: +(pick(c, ['unreadPoint', 'unreadCount', 'unread']) || 0) || 0,
      memberCount: +(pick(c, ['memberCount', 'userCount']) || 0) || null,
      msgCount: 0,
      lastMsgAt: fbMs ? fmt(fbMs) : null,
      lastMsgAtMs: fbMs,
      senders: new Set()
    });
    return true;
  };

  /* 1a) 置顶会话并入会话索引（旧会话分析来源；兼作登录态探针；置顶请求已与群目录并行发出） */
  let topCount = 0;
  topPage.items.forEach(c => { if (addConvItem(c)) topCount++; });
  sourceIntegrity.push(sourceResult('conversations', topPage.result, topPage.items.length));

  /* 1b) 定向搜索：客户短名 / BTE 名 / 附加关键词（服务端按会话名模糊匹配，可发现窗口内静默的客户群） */
  const bteNames = (watch.btes || []).map(b => (b && b.name) ? String(b.name) : '').filter(Boolean);
  const searchTargets = Array.from(new Set(
    customers.map(c => c.short).filter(s => s && s.length >= 2)
      .slice(0, Math.max(10, +watch.maxSearchTargets || 40))
      .concat(bteNames)
      .concat((watch.extraKeywords || []).map(String))
      .concat((watch.bteGroupKeywords || []).map(String))
  )).filter(Boolean);
  let searchCalls = 0, searchHits = 0;
  const searchSource = { source: 'search', ok: true, itemCount: 0, complete: true, failures: [] };
  const searchT0 = Date.now();
  for (const q of searchTargets) {
    if (Date.now() - searchT0 > 90000) {
      searchSource.complete = false;
      searchSource.stopReason = 'time_budget';
      break;
    }
    const page = await dwsPageAll(buildDwsCommands({ query: q }).search, { maxPages: 5, tailAsExhausted: true, timeoutMs: 20000 });
    searchCalls++;
    searchSource.itemCount += page.items.length;
    const completeness = extractCompleteness(page.result.json);
    if (completeness.complete === false) searchSource.complete = false;
    for (const key of ['hasMore', 'partial', 'truncated', 'truncatedByPageLimit', 'truncatedByResultLimit']) {
      if (completeness[key] === true) searchSource[key] = true;
    }
    if ((+completeness.failedCount || 0) > 0) searchSource.failedCount = (+searchSource.failedCount || 0) + (+completeness.failedCount || 0);
    if ((+completeness.pagesFetched || 0) > 0) searchSource.pagesFetched = (+searchSource.pagesFetched || 0) + (+completeness.pagesFetched || 0);
    if (completeness.nextPage !== undefined) searchSource.nextPage = completeness.nextPage;
    if (completeness.stopReason) searchSource.stopReason = completeness.stopReason;
    if (Array.isArray(completeness.failures) && completeness.failures.length) searchSource.failures.push(...completeness.failures);
    page.items.forEach(c => { if (addConvItem(c)) searchHits++; });
    if (!page.result.ok) {
      searchSource.ok = false;
      for (const key of ERROR_DIAGNOSTIC_FIELDS) {
        const value = key === 'message' ? (page.result.message || page.result.err || 'dws chat search 失败') : page.result[key];
        if (value !== undefined && value !== '') searchSource[key] = sanitizeDiagnostic(value);
      }
      break;
    }
  }
  sourceIntegrity.push(searchSource);

  /* 2) 短窗口分析：从全窗消息扫描（窗口 = max(短窗口, 活跃窗口)）中过滤短窗口消息；活跃推导已在群台账段完成 */
  const msgs = messageItems.filter(m => {
    const t = msgTime(m);
    return t && t >= startMs;
  });
  const truncated = messageDegraded;

  /* 3) @我 的消息（窗口内 list-mentions，独立通道更全） */
  const mentionPage = await dwsPageAll(buildDwsCommands({ start: fmt(startMs), end: fmt(now) }).mentions, {
    maxPages: watch.maxMentionPages, tailAsExhausted: true, timeoutMs: 45000, extract: extractMessageEntries
  });
  const mentionMsgs = mentionPage.items;
  sourceIntegrity.push(sourceResult('mentions', mentionPage.result, mentionMsgs.length));

  /* 3b) 钉钉日历日程（触达证据：标题/描述含客户名的日程；RFC3339 起止，单页 limit 100） */
  const calStartMs = now - Math.max(0, +watch.calendarPastDays || 14) * 86400000;
  const calEndMs = now + Math.max(1, +watch.calendarFutureDays || 14) * 86400000;
  const calendarPage = await dwsPageAll(buildDwsCommands({
    agendaStart: new Date(calStartMs).toISOString(), agendaEnd: new Date(calEndMs).toISOString()
  }).agenda, { maxPages: 5, tailAsExhausted: true, timeoutMs: 30000, extract: extractCalendarEvents });
  const calendarRaw = calendarPage.items;
  const calendarEvents = normalizeCalendarEvents(calendarRaw, {
    customers, extraKeywords: watch.extraKeywords, windowStartMs: calStartMs, windowEndMs: calEndMs
  });
  /* 日程量低于单页上限视为完整，避免对未翻满页误降级 */
  const calendarSource = sourceResult('calendar', calendarPage.result, calendarRaw.length);
  if (calendarPage.result.ok && calendarRaw.length < 100) calendarSource.complete = true;
  sourceIntegrity.push(calendarSource);

  /* 3b') 钉钉待办（真实待办：未完成 × creator/executor/participant；每页 20，翻页上限 maxTodoPages） */
  const taskCards = [];
  const taskSource = { source: 'tasks', ok: true, itemCount: 0, complete: true, failures: [] };
  let todoPage = 1;
  let todoHasMore = false;
  const maxTodoPages = Math.max(1, +watch.maxTodoPages || 3);
  for (let page = 0; page < maxTodoPages; page++) {
    const r = await dws(buildDwsCommands({ todoPage }).tasks, 30000);
    const cards = extractTodoCards(r.json);
    taskCards.push(...cards);
    taskSource.itemCount += cards.length;
    if (!r.ok) {
      taskSource.ok = false;
      taskSource.complete = false;
      for (const key of ERROR_DIAGNOSTIC_FIELDS) {
        const value = key === 'message' ? (r.message || r.err || 'dws 调用失败') : r[key];
        if (value !== undefined && value !== '') taskSource[key] = sanitizeDiagnostic(value);
      }
      break;
    }
    const paging = extractTodoPaging(r.json);
    todoHasMore = paging.hasMore && cards.length > 0;
    if (!todoHasMore) break;
    todoPage = paging.page + 1;
  }
  if (todoHasMore) {
    taskSource.complete = false;
    taskSource.stopReason = 'page_budget';
  }
  const tasks = normalizeTodoTasks(taskCards, {
    customers, extraKeywords: watch.extraKeywords, limit: Math.max(10, +watch.maxTodos || 60)
  });
  sourceIntegrity.push(taskSource);

  /* 3c) 已提交日志（日报/周报 outbox；列表自带标题与正文，无需逐条 entry get；服务端单查 ≤20 天） */
  const reportStartMs = now - Math.min(20, Math.max(1, +watch.reportDays || 20)) * 86400000;
  const reportRows = [];
  const detailCommands = [];
  const reportSource = { source: 'reports', ok: true, itemCount: 0, complete: true, failures: [] };
  let reportCursor = 0;
  let reportHasMore = false;
  const maxReportPages = Math.max(1, +watch.maxReportPages || 2);
  for (let page = 0; page < maxReportPages; page++) {
    const r = await dws(buildDwsCommands({
      reportCursor,
      reportStart: new Date(reportStartMs).toISOString(),
      reportEnd: new Date(now).toISOString()
    }).reportOutbox, 30000);
    const j = r.ok && r.json && typeof r.json === 'object' && !Array.isArray(r.json) ? r.json : null;
    const rows = j && Array.isArray(j.result) ? j.result : extractItems(r.json);
    reportRows.push(...rows);
    reportSource.itemCount += rows.length;
    if (j && Array.isArray(j._internalDetailCommands)) detailCommands.push(...j._internalDetailCommands);
    reportHasMore = false;
    if (!r.ok) {
      reportSource.ok = false;
      reportSource.complete = false;
      for (const key of ERROR_DIAGNOSTIC_FIELDS) {
        const value = key === 'message' ? (r.message || r.err || 'dws 调用失败') : r[key];
        if (value !== undefined && value !== '') reportSource[key] = sanitizeDiagnostic(value);
      }
      break;
    }
    if (!(j && j.hasMore === true && j.cursor != null)) break;
    reportHasMore = true;
    reportCursor = j.cursor;
  }
  if (reportHasMore) {
    reportSource.complete = false;
    reportSource.stopReason = 'page_budget';
  }
  const reportEvents = normalizeReportRows(reportRows, {
    customers, extraKeywords: watch.extraKeywords, windowStartMs: reportStartMs,
    detailIdByIndex: reportDetailIdByIndex(detailCommands)
  });
  sourceIntegrity.push(reportSource);

  const sourceHealth = assessSourceHealth(sourceIntegrity);

  /* 4) 消息聚合到会话 */
  const allMsgs = [];
  msgs.forEach(m => {
    const id = pick(m, ['openConversationId', 'conversationId', 'cid']);
    if (!id) return;
    const t = msgTime(m);
    const rec = {
      convId: String(id),
      single: m.singleChat === true || m.singleChat === 'true' || isSingleConv({ conversationType: m.conversationType }),
      text: msgText(m),
      atMs: t,
      sender: msgSender(m)
    };
    if (!rec.text || !rec.atMs) return; /* 无正文/无时间的消息跳过（卡片、系统消息等） */
    allMsgs.push(rec);
    const c = ensureConv(rec.convId, rec.single, pick(m, ['conversationName', 'conversationTitle', 'conversationTitle']));
    c.msgCount++;
    if (!c.name || c.name.startsWith('会话 ')) c.name = pick(m, ['conversationName', 'conversationTitle']) || c.name;
    if (rec.atMs > c.lastMsgAtMs) { c.lastMsgAtMs = rec.atMs; c.lastMsgAt = fmt(rec.atMs); }
    if (rec.sender.name) c.senders.add(rec.sender.name);
  });
  /* @我 结果并入待办候选（atMe 标记，去重靠下方 seenTodo） */
  mentionMsgs.forEach(m => {
    const id = pick(m, ['openConversationId', 'conversationId', 'cid']);
    if (!id) return;
    const t = msgTime(m);
    if (!t || !msgText(m)) return;
    allMsgs.push({
      convId: String(id),
      single: m.singleChat === true || m.singleChat === 'true',
      text: msgText(m),
      atMs: t,
      sender: msgSender(m),
      atMe: true
    });
  });

  /* 5) 客户匹配：会话名含客户短名/全名（含全名去括号变体与省市前剥离别名） */
  const custAliases = normalizeAliases(watch.extraKeywords);
  const custHit = name => {
    const hits = [];
    for (const c of customers) {
      const variants = [c.short, c.full].concat(c.alias || []).filter(Boolean);
      if (variants.some(v => name.indexOf(v) >= 0)) hits.push(c.short);
    }
    custAliases.forEach(a => { if (name.indexOf(a.needle) >= 0) hits.push(a.cust); });
    return Array.from(new Set(hits));
  };
  const bteHit = (name, single) => {
    if (!single) {
      const kws = (watch.bteGroupKeywords || []).map(s => String(s)).filter(Boolean);
      return kws.some(k => name.indexOf(k) >= 0);
    }
    return bteNames.some(n => name.indexOf(n) >= 0 || n.indexOf(name.replace(/\s*[(（].*$/, '')) >= 0);
  };

  /* 6) 待办提取（启发式打分） */
  const STRONG = ['麻烦', '帮忙', '帮我看', '帮我', '需要你', '请你', '请我', '能不能', '可否', '何时', '什么时候', '截止', 'deadline', 'DDL', 'ddl', '待办', 'TODO', 'todo', '别忘', '记得', '请跟进', '请确认'];
  const ACTION = ['跟进', '确认', '核实', '提供', '发送', '发我', '发一下', '看一下', '看下', '处理', '回复', '对接', '排期', '推动', '整理', '输出', '更新', '同步', '评估', '验证', '支持', '协助', '拉群', '约', '定', '报', '申请', '审批', '梳理', 'Review', 'review', '评审'];
  function extractDeadline(text) {
    const m = text.match(/(今天|明天|后天|本周|下周|这周|周[一二三四五六日天]|月底|\d{1,2}\s*月\s*\d{1,2}\s*[日号]|\d{1,2}[:：]\d{2})/);
    return m ? m[1] : null;
  }
  const todos = [];
  const seenTodo = new Set();
  allMsgs.sort((a, b) => b.atMs - a.atMs);
  for (const m of allMsgs) {
    const conv = convMap.get(m.convId) || ensureConv(m.convId, m.single, '');
    const senderName = (m.sender && m.sender.name) || '';
    /* 单聊排除自己：sender 与对方（会话名）互含视为对方发言；sender 缺省按对方处理；其余（自己/系统）只留 @我 */
    if (conv.single && !m.atMe) {
      const peer = conv.name.replace(/\s*[(（].*$/, '');
      const fromPeer = !senderName || (peer && (senderName.indexOf(peer) >= 0 || peer.indexOf(senderName) >= 0));
      if (!fromPeer) continue;
    }
    const isBte = bteNames.some(n => senderName.indexOf(n) >= 0 || (conv.single && conv.name.indexOf(n) >= 0));
    let score = 0;
    if (m.atMe) score += 3;
    if (isBte) score += 1;
    const strongHit = STRONG.filter(k => m.text.indexOf(k) >= 0).length;
    const actionHit = ACTION.filter(k => m.text.indexOf(k) >= 0).length;
    score += strongHit * 2 + actionHit;
    if (score < (m.atMe ? 3 : 4)) continue; /* @我 直接收录；其余需强请求+行动词 */
    const key = m.convId + '|' + m.text.slice(0, 60);
    if (seenTodo.has(key)) continue;
    seenTodo.add(key);
    todos.push({
      convId: m.convId,
      convName: conv.name,
      single: !!conv.single,
      sender: senderName,
      time: fmt(m.atMs),
      atMs: m.atMs,
      kind: m.atMe ? 'at-me' : isBte ? 'bte' : 'request',
      score,
      deadline: extractDeadline(m.text),
      text: m.text.length > 500 ? m.text.slice(0, 500) + '…' : m.text
    });
    if (todos.length >= Math.max(10, +watch.maxTodos || 60)) break;
  }

  /* 7) 会话打标与排序输出 */
  const conversations = Array.from(convMap.values()).map(c => {
    const custKeys = custHit(c.name);
    const bte = bteHit(c.name, c.single) || Array.from(c.senders).some(s => bteNames.some(n => s.indexOf(n) >= 0));
    const recent = c.lastMsgAtMs >= recentMs;
    const tags = [];
    if (custKeys.length) tags.push('customer');
    if (bte) tags.push('bte');
    if (recent) tags.push('recent');
    return {
      id: c.id,
      name: c.name,
      single: !!c.single,
      unread: c.unread,
      memberCount: c.memberCount,
      msgCount: c.msgCount,
      lastMsgAt: c.lastMsgAt,
      lastMsgAtMs: c.lastMsgAtMs,
      tags,
      custKeys,
      btePersons: bte ? (Array.from(c.senders).filter(s => bteNames.some(n => s.indexOf(n) >= 0))) : [],
      inferred: !!c.inferred
    };
  });
  /* 全量消息仅保留打标会话的样本（供页面展示上下文，最多 200 条，避免快照膨胀） */
  const taggedIds = new Set(conversations.filter(c => c.tags.length).map(c => c.id));
  const contextMsgs = allMsgs
    .filter(m => taggedIds.has(m.convId))
    .sort((a, b) => b.atMs - a.atMs)
    .slice(0, 200)
    .map(m => ({
      convId: m.convId,
      convName: (convMap.get(m.convId) || {}).name || '',
      sender: (m.sender && m.sender.name) || '',
      time: fmt(m.atMs),
      atMs: m.atMs,
      atMe: !!m.atMe,
      text: m.text.length > 300 ? m.text.slice(0, 300) + '…' : m.text
    }));

  /* 7b) 台账补群：部分客户群（外部群/互通群等）不进 chat group list-all 目录，但定向搜索与
   * 消息扫描已见其 CID 与名称。把会话索引里客户命中且非单聊的会话按 CID 去重补进台账，
   * 活跃判定与目录群同口径（重跑 mapGroupActivity，同一 activityByCid）。 */
  const directoryGroups = allGroups;
  const convLedgerAdds = convLedgerSupplement(conversations, directoryGroups);
  if (convLedgerAdds.length) {
    allGroups = mapGroupActivity(directoryGroups.concat(convLedgerAdds), activityItems, groupActivityStartMs, now, activitySource.complete);
  }

  const custSeg = loadCustSeg();
  const legacyGroups = conversations.filter(c => !c.single);
  const singles = conversations.filter(c => c.single);
  const custConvs = conversations.filter(c => c.tags.indexOf('customer') >= 0);
  const kaConvs = custConvs.filter(c => c.custKeys.some(k => custSeg[k] === 'KA'));
  const bteConvs = conversations.filter(c => c.tags.indexOf('bte') >= 0);
  const recentConvs = conversations.filter(c => c.tags.indexOf('recent') >= 0);
  const customerMatchedGroups = allGroups.filter(group => group.customerStatus === 'matched').length;
  const pendingCustomerGroups = allGroups.filter(group => group.customerStatus === 'pending').length;
  const activeGroups90 = allGroups.filter(group => group.active90).length;
  const knownCreatedGroups = allGroups.filter(group => group.createdKnown).length;
  const ledgerConvGroups = convLedgerAdds.length; /* 目录外补入的台账群（外部群/互通群） */
  const catalogGroups = directoryGroups.length;

  const snap = {
    _fetchedAt: nowStamp(),
    generatedBy: 'tools/fetch/fetch_dingtalk.js · dws CLI（钉钉统一接入层）',
    status: sourceHealth.status,
    degraded: sourceHealth.degraded,
    sourceFailures: sourceHealth.sourceFailures,
    groupLedgerStatus: groupLedgerHealth.status,
    groupLedgerFailures: groupLedgerHealth.sourceFailures,
    note: watch._missing ? '未找到 tools/dingtalk_watch.json，使用默认扫描参数（BTE 名单为空，请从 .example 复制配置）' : '',
    window: {
      days: Math.max(1, +watch.windowDays || 7),
      start: fmt(startMs),
      end: fmt(now),
      recentActiveDays: Math.max(1, +watch.recentActiveDays || 3),
      groupActivityDays,
      groupActivityStart: new Date(groupActivityStartMs).toISOString()
    },
    scan: {
      totalGroups: allGroups.length,
      catalogGroups,
      ledgerConvGroups,
      groupActivityDays,
      conversations: convMap.size,
      viaPinned: topCount,
      viaSearch: searchHits,
      searchCalls,
      messagesScanned: allMsgs.length,
      messagePages: msgPages,
      truncated: !!truncated,
      mentionMessages: mentionMsgs.length,
      calendarEvents: calendarRaw.length,
      calendarMatched: calendarEvents.length,
      todoCards: taskCards.length,
      todoTasks: tasks.length,
      reportRows: reportRows.length,
      reportMatched: reportEvents.length,
      sourceIntegrity,
      groupCatalog: '钉群目录来自 dws chat group list-all（含创建时间）；目录外客户群（外部群/互通群等）由定向搜索与消息扫描按 CID 补入台账（创建时间与角色未知）；近 ' + groupActivityDays + ' 天活跃由窗口内消息时间推导（仅取会话 ID 与消息时间，不落正文）',
      conversationAnalysis: '旧会话分析来源 = 置顶会话 + chat search 定向搜索（客户/BTE 名）+ 短窗口消息并集，不代表全部钉群'
    },
    custSeg, /* 客户 → 述职分层（KA / MaaS 平台类 / AICoding / 其他），提取自 assets/components/core.js CUST_META；页面另有 CUST_META 兜底 */
    btes: (watch.btes || []).map(b => ({ name: b.name, note: b.note || '' })),
    stats: {
      totalGroups: allGroups.length,
      catalogGroups,
      ledgerConvGroups,
      customerMatchedGroups,
      pendingCustomerGroups,
      activeGroups90,
      knownCreatedGroups,
      groupActivityDays,
      total: conversations.length,
      groups: legacyGroups.length,
      singles: singles.length,
      customerConvs: custConvs.length,
      kaConvs: kaConvs.length,
      bteConvs: bteConvs.length,
      recentActive: recentConvs.length,
      todos: todos.length,
      tasks: tasks.length,
      calendarFetched: calendarRaw.length,
      calendarMatched: calendarEvents.length,
      reportFetched: reportRows.length,
      reportMatched: reportEvents.length
    },
    groups: allGroups,
    conversations,
    todos,
    /* 真实钉钉待办（dws todo task list）：与 todos（群消息启发式提取）并列，来源徽标由页面区分 */
    tasks,
    contextMsgs,
    /* 触达证据扩展源：仅客户相关条目落快照（隐私口径同 contextMsgs，本机 gitignore 数据） */
    calendarEvents,
    reportEvents
  };

  fs.mkdirSync(DATA, { recursive: true });
  atomicWrite(path.join(DATA, 'dingtalk.json'), JSON.stringify(snap, null, 2));
  atomicWrite(path.join(DATA, 'dingtalk.js'),
    '// Open Workbench · 钉钉办公快照（npm run refresh 生成；dws CLI 扫描会话与消息，个人数据不入仓库）\n'
    + 'window.__DINGTALK__ = ' + JSON.stringify(snap) + ';\n'
    + 'window.__DINGTALK_FETCHED_AT__ = ' + Date.now() + ';\n');

  process.stdout.write(JSON.stringify({
    ok: true,
    status: sourceHealth.status,
    degraded: sourceHealth.degraded,
    sourceFailures: sourceHealth.sourceFailures,
    groupLedgerStatus: groupLedgerHealth.status,
    groupLedgerFailures: groupLedgerHealth.sourceFailures,
    sourceIntegrity,
    totalGroups: allGroups.length,
    catalogGroups,
    ledgerConvGroups,
    customerMatchedGroups,
    pendingCustomerGroups,
    activeGroups90,
    knownCreatedGroups,
    groupActivityDays,
    total: conversations.length,
    conversations: conversations.length,
    groups: legacyGroups.length,
    singles: singles.length,
    customerConvs: custConvs.length,
    kaConvs: kaConvs.length,
    bteConvs: bteConvs.length,
    recentActive: recentConvs.length,
    messagesScanned: allMsgs.length,
    mentionMessages: mentionMsgs.length,
    todos: todos.length,
    tasks: tasks.length,
    calendarFetched: calendarRaw.length,
    calendarMatched: calendarEvents.length,
    reportFetched: reportRows.length,
    reportMatched: reportEvents.length
  }) + '\n');
}

if (require.main === module) main().catch(e => fail('unexpected', e && e.message ? e.message : String(e)));

module.exports = {
  dws,
  findDwsBin,
  dwsBinCandidates,
  extractItems,
  extractCompleteness,
  sourceResult,
  assessSourceHealth,
  buildDwsCommands,
  pageCursor,
  dwsPageAll,
  extractMessageEntries,
  normalizeWatch,
  loadWatch,
  loadCustomers,
  /* 消息/会话字段取值器：当日活跃聚合（tools/fetch/dingtalk_today.js）复用同一口径，不另写一套 */
  msgTime,
  msgSender,
  convId,
  convName,
  isSingleConv,
  matchCustomersForGroup,
  convLedgerSupplement,
  extractGroupCreatedAt,
  hasUsableGroupCatalog,
  mapGroupActivity,
  extractCalendarEvents,
  calendarEventTimeMs,
  matchCustomersInText,
  normalizeCalendarEvents,
  normalizeAliases,
  shortAliases,
  extractTodoCards,
  extractTodoPaging,
  normalizeTodoTasks,
  extractReportId,
  reportDetailIdByIndex,
  custExcerpt,
  normalizeReportRows
};
