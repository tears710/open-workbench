'use strict';
/*
 * Open Workbench · 本地日志审计（零依赖）
 *
 * 回答一个问题：本地工作台最近有没有出事、出在哪、为什么。
 *   · 日志源：~/.open-workbench/logs/ 下的 bridge.log / bridge.err.log / actions.jsonl，以及同目录自动发现的
 *     *.log / *.jsonl。只读文件末尾 2MB，不轮转、不改写。
 *   · 异常识别：强信号（error / failed / 失败 / 熔断 / 4xx…）优先，先剥离 failed=0 一类零计数，
 *     再过滤 SQLite ExperimentalWarning 等运行时噪声；启动横幅单独识别，用于重启风暴诊断。
 *   · 自动归因：确定性规则签名 + 运行上下文（刷新熔断 / 各组 lastRun / PID 文件 / 刷新锁），不调用任何模型。
 *   · 输出：GET /logs/audit 现场计算；常驻监控每 60s 物化 data/logaudit.js（0600，data/ 已 gitignore），
 *     页面离线时读上次快照。
 * 红线：日志正文一律先脱敏再出模块（Cookie / Authorization / Bearer / owk_ / sk- / LTAI / 长 token）；
 *       快照只落本地，不进 git；不执行日志里的任何内容。
 */
const fs = require('fs');
const path = require('path');
const config = require('./config');
const util = require('./util');

const ROOT_DEFAULT = process.env.OW_ROOT || path.join(__dirname, '..', '..');
const MAX_READ = 2 * 1024 * 1024;
const MAX_LINE = 2000;
const MAX_EVIDENCE = 6;
const MAX_ANOMALIES = 40;
const DEFAULT_EVENTS = 400;
const DEFAULT_INTERVAL = 60000;

const CATS = {
  auth: {
    label: '登录态与会话',
    cause: '平台登录态或共享会话失效，取数请求被拒（401/403 或跳 SSO）。',
    advice: '到「系统健康」查看对应通道并续期；Cookie 类在浏览器打开该平台一次即可自动续期，随后重新检测。',
    confidence: 'high'
  },
  network: {
    label: '网络与连通性',
    cause: '本机到上游服务的连接失败或超时（DNS、代理、内网不可达或服务端无响应）。',
    advice: '先确认本机网络与代理，再用「系统健康」重检；单组失败通常下一轮会自动重试。',
    confidence: 'high'
  },
  rate: {
    label: '限流与配额',
    cause: '上游接口触发限流或配额上限（429 / quota / 频率限制）。',
    advice: '降低并发或等待配额恢复；连续触发时暂停自动刷新，避免加重限流。',
    confidence: 'high'
  },
  port: {
    label: '端口与实例',
    cause: '桥端口被占用，或本机同时存在多个工作台实例。',
    advice: '检查是否在多个目录/终端启动过桥，仅保留当前工作台一个实例；端口被占时桥会自动顺延到 8766–8769。',
    confidence: 'high'
  },
  config: {
    label: '配置与依赖',
    cause: '所需 CLI、凭据或配置项缺失，相关能力未就绪。',
    advice: '按证据补齐配置；未配置的能力可在「系统设置」或「系统健康」查看接入状态，未接入项不会阻塞其他能力。',
    confidence: 'high'
  },
  parse: {
    label: '上游结构与解析',
    cause: '上游接口或表格结构变化、返回空响应/HTML 拦截页，本地解析失败（常见为字段改名）。',
    advice: '到「数据源」核对最近刷新与上游结构，必要时更新字段映射后手动刷新该组。',
    confidence: 'high'
  },
  model: {
    label: '本机模型调用',
    cause: '本机模型（QoderCLI / 百炼）调用失败或超时，该批任务被跳过。',
    advice: '确认本机 QoderCLI 登录态与百炼 Key；失败批次会在下一轮自动重试，无需手动补跑。',
    confidence: 'high'
  },
  refresh: {
    label: '数据刷新',
    cause: '刷新任务执行失败，页面继续使用上一次成功的快照。',
    advice: '在「数据源」查看该组状态并手动重试；连续失败会触发熔断，需先修复依赖再解除。',
    confidence: 'high'
  },
  circuit: {
    label: '自动更新熔断',
    cause: '连续失败触发熔断，自动更新已暂停该组或全局。',
    advice: '修复根因后到「数据源」手动刷新一次解除组熔断；全局熔断需重启桥清零计数。',
    confidence: 'high'
  },
  ticket: {
    label: '免登票据',
    cause: 'SLS/免登票据不可用或已过期（票据一次性，复用已消费的缓存票会失效）。',
    advice: '刷新票据后重试；不要复用已消费的缓存票据。',
    confidence: 'high'
  },
  permission: {
    label: '文件与权限',
    cause: '本地文件读写权限不足，动作或快照写入被拒。',
    advice: '检查 OW_HOME 与数据目录权限（目录 0700、文件 0600），修复后重试。',
    confidence: 'high'
  },
  resource: {
    label: '资源与容量',
    cause: '磁盘、内存或文件句柄不足。',
    advice: '清理磁盘或重启桥释放句柄，并确认日志轮转正常。',
    confidence: 'high'
  },
  crash: {
    label: '进程异常',
    cause: '桥或子进程崩溃、未捕获异常，或反复重启。',
    advice: '查看 bridge.err.log 末尾堆栈；launchd 会自动拉起，若反复出现需修复根因。',
    confidence: 'high'
  },
  fetch: {
    label: '取数脚本',
    cause: '本地取数脚本执行失败（登录态、网络或上游接口异常）。',
    advice: '按证据查看脚本输出，并到「系统健康」检查对应通道；修复后手动刷新该组。',
    confidence: 'medium'
  },
  stale: {
    label: '数据时效',
    cause: '数据源长时间未更新，快照可能已过期（上游停更或抓取链路未触发）。',
    advice: '确认上游是否仍在更新；若上游已停更，可降低该组刷新频率或移出自动刷新，避免持续降级。',
    confidence: 'medium'
  },
  action: {
    label: '动作执行',
    cause: '页面触发的动作（刷新/同步/检测）执行失败。',
    advice: '按动作提示处理后在页面重试；失败详情已脱敏记录在动作审计日志。',
    confidence: 'high'
  },
  other: {
    label: '其他异常',
    cause: '日志中出现未归类的异常信号。',
    advice: '展开证据查看原文；如持续出现，到「系统健康」做一次全量重检。',
    confidence: 'low'
  }
};

const NOISE_RES = [
  /ExperimentalWarning: SQLite is an experimental feature/i,
  /^\(Use `node --trace-warnings/,
  /^Debugger attached/,
  /^Waiting for the debugger/,
  /^For help, see: https:\/\/nodejs\.org\/en\/docs/,
  /^\s*--trace-warnings/
];

const HARD_ERR_RE = /\b(EADDRINUSE|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENOENT|EACCES|EPERM|ENOSPC|EMFILE|EPIPE)\b/;
const ERROR_RE = /(?:^|[^A-Za-z])(errors?|errs?|failed|failure|failures|fatal|exception|crash(?:ed)?|panic)(?:[^A-Za-z]|$)/i;
const ERROR_CN_RE = /(失败|异常|错误|超时|不可达|未授权|被拒|拒绝|崩溃|熔断|失效|溢出)/;
const EXPLICIT_HTTP_RE = /\bHTTP[ /]?[45]\d\d\b|\bstatus(?:Code)?[=: ]+[45]\d\d\b|\b(?:GET|POST|PUT|DELETE)\b.{0,80}\b[45]\d\d\b/;
const WARN_RE = /(?:^|[^A-Za-z])(warn|warning|degraded|retry|retrying|fallback|throttl\w*)(?:[^A-Za-z]|$)/i;
const WARN_CN_RE = /(降级|重试|回退|告警|未就绪|离线)/;

const CRASH_RE = /uncaught|unhandledRejection|FATAL|heap out of memory|Segmentation fault|\bcrash(?:ed)?\b|panic|abort/i;
const PORT_RE = /EADDRINUSE|端口.{0,6}占用|port.{0,12}in use/i;
const AUTH_RE = /\b40[13]\b|unauthori[sz]ed|forbidden|not logged in|login required|登录态|未登录|未授权|无权限|会话.{0,8}(失效|过期)|SSO|BUC|token.{0,10}(invalid|expired|失效|过期)/i;
const RATE_RE = /\b429\b|rate.?limit|too many requests|quota|限流|频率|throttl/i;
const TICKET_RE = /TicketUnavailable|ticket.{0,16}(unavailable|expired|invalid|失效|过期|不可用)|免登票/i;
const PERM_RE = /EACCES|EPERM|permission denied|权限不足|无权限|access denied/i;
const RESOURCE_RE = /ENOSPC|EMFILE|disk full|no space left|内存不足|out of memory|too many open files/i;
const PARSE_RE = /unexpected token|JSON.{0,16}(parse|解析|结构)|parse.{0,12}(error|fail|失败)|解析(?:失败|异常|错误)|结构.{0,8}(变化|异常|不符)|schema|字段.{0,12}(缺失|改名|未映射|不匹配)|未映射键|HTML.{0,8}(拦截|登录页)/i;
const STALE_RE = /(?:已|超过)?\s*\d+(?:\.\d+)?\s*天未更新|未更新|停更|长时间未更新|数据过期|inbox.{0,8}未/i;
const MODEL_RE = /\bai_error\b|triage\.(?:chunk|run)|LLM|qodercli|百炼|dashscope|generate/i;
const MODEL_WEAK_RE = /(?:model|模型).{0,20}(?:fail|error|失败|超时|异常|unavailable|未就绪)/i;
const CIRCUIT_RE = /熔断|circuit|halted|连续失败/i;
const REFRESH_RE = /refresh|刷新/i;
const FETCH_RE = /ecid|fetch|抓取|拉取|Command failed|子进程|python3?\s+\S+\.py/i;
const NET_RE = /ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|network|connection|timed? ?out|超时|不可达/i;
const CONFIG_RE = /command not found|not installed|未安装|未配置|missing (?:config|key|credential|token)|no such file|缺少|未找到|不存在/i;

function clamp(n, min, max, def) {
  n = Number(n);
  if (!isFinite(n)) return def;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function iso(ms) {
  if (!ms || !isFinite(ms)) return null;
  try { return new Date(ms).toISOString(); } catch (e) { return null; }
}

function short(s, n) {
  s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function hash(s) {
  let h = 5381;
  s = String(s || '');
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

function uniq(arr) {
  const seen = {}, out = [];
  for (const x of arr || []) { if (x && !seen[x]) { seen[x] = 1; out.push(x); } }
  return out;
}

/* ---------------- 脱敏 ---------------- */
function redact(text) {
  let s = String(text == null ? '' : text);
  s = s.replace(/^.*\bcookie\s*[:=].*$/gim, '[已脱敏：含 Cookie 的行]');
  s = s.replace(/\b(authorization|proxy-authorization)\s*:\s*[^\r\n]+/gi, '$1: ***');
  s = s.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/g, 'Bearer ***');
  s = s.replace(/\b(owk_[A-Za-z0-9]{6,}|sak_[A-Za-z0-9]{6,}|sk-[A-Za-z0-9_-]{8,}|LTAI[A-Za-z0-9]{8,})/g, '***');
  s = s.replace(/([?&](?:token|access_token|refresh_token|sig|signature|key|password|secret)=)[^&\s]+/gi, '$1***');
  s = s.replace(/\b([A-Za-z0-9_-]*(?:token|secret|password|passwd|api[_-]?key|apikey|access[_-]?key|signature))([A-Za-z0-9_-]*)\s*[=:]\s*("[^"]*"|'[^']*'|[^\s,;&]+)/gi,
    function (m, head, tail, val) {
      return m.slice(0, m.indexOf(val)) + '***';
    });
  s = s.replace(/\b[A-Fa-f0-9]{40,}\b/g, '***');
  s = s.replace(/\b[A-Za-z0-9+/_-]{64,}={0,2}\b/g, '***');
  return s;
}

/* ---------------- 文本解析 ---------------- */
function isNoise(line) {
  return NOISE_RES.some(function (re) { return re.test(line); });
}

/* failed=0 / errors=0 不是异常：先剥离零计数再判断，避免 triage 稳态每轮误报 */
function stripZeroCounts(s) {
  return String(s || '').replace(/\b(failed|fails|failures|errors|errs|n|count|failure)=0\b/gi, ' ');
}

function levelOf(line) {
  const s = stripZeroCounts(line);
  if (HARD_ERR_RE.test(s) || ERROR_RE.test(s) || ERROR_CN_RE.test(s)
    || /^\s*(✗|×)/.test(line) || /\[(?:error|fail(?:ed)?)\]/i.test(s)) return 'error';
  if (EXPLICIT_HTTP_RE.test(s) || /^\s*△/.test(line) || WARN_RE.test(s) || WARN_CN_RE.test(s)) return 'warn';
  return 'info';
}

function classify(text) {
  const s = stripZeroCounts(text);
  if (CRASH_RE.test(s)) return 'crash';
  if (PORT_RE.test(s)) return 'port';
  if (AUTH_RE.test(s)) return 'auth';
  if (RATE_RE.test(s)) return 'rate';
  if (TICKET_RE.test(s)) return 'ticket';
  if (PERM_RE.test(s)) return 'permission';
  if (RESOURCE_RE.test(s)) return 'resource';
  if (PARSE_RE.test(s)) return 'parse';
  if (STALE_RE.test(s)) return 'stale';
  if (CIRCUIT_RE.test(s)) return 'circuit';
  if (MODEL_RE.test(s) || MODEL_WEAK_RE.test(s)) return 'model';
  if (REFRESH_RE.test(s) && /(fail|失败|error|异常|超时|重试)/i.test(s)) return 'refresh';
  if (FETCH_RE.test(s) && /(fail|失败|error|异常|超时)/i.test(s)) return 'fetch';
  if (NET_RE.test(s)) return 'network';
  if (CONFIG_RE.test(s)) return 'config';
  return 'other';
}

function isRunSummary(line) {
  return /\b(failed|fails|errors)=[1-9]\d*/.test(stripZeroCounts(line))
    && /\.(?:run|batch|cycle|round)\b/.test(line);
}

function parseTime(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(s)) {
    const t = Date.parse(s);
    return isFinite(t) ? t : null;
  }
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/);
  if (!m) return null;
  const ms = m[7] ? +(m[7] + '00').slice(0, 3) : 0;
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], ms).getTime();
}

const TS_RES = [
  /^\s*\[(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)\]/,
  /^\s*(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)/,
  /^\s*(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?)/
];

function extractTs(line) {
  for (const re of TS_RES) {
    const m = line.match(re);
    if (!m) continue;
    const ms = parseTime(m[1]);
    if (ms) return { ms: ms, len: m[0].length };
  }
  return null;
}

/* 无时间戳的异常行（启动横幅、✗ 行）按文件顺序挂到最近的时间锚点，避免伪造时间 */
function anchorFor(seq, anchors, fallbackMs) {
  let next = null, prev = null;
  for (const a of anchors) {
    if (a.seq > seq) { if (!next || a.seq < next.seq) next = a; }
    else if (!prev || a.seq > prev.seq) prev = a;
  }
  return (next || prev) ? (next || prev).ms : fallbackMs;
}

function signature(text) {
  return String(text || '')
    .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?/g, '<ts>')
    .replace(/\(node:\d+\)/g, '(node:<pid>)')
    .replace(/\bpid[=: ]?\d+\b/gi, 'pid=<n>')
    .replace(/\b(ms|n|count|scanned|ruled|cached|judged|chunks|failed|fails|errors|day|size|bytes|port|code|status)=\S+/gi, '$1=#')
    .replace(/\/Users\/[^/\s]+|\/home\/[^/\s]+/g, '<home>')
    .replace(/[A-Za-z]:\\Users\\[^\\\s]+/g, '<home>')
    .replace(/\b\d{2,}\b/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
}

function parseText(text, sourceId, fallbackMs) {
  const lines = String(text || '').split(/\r?\n/);
  const events = [], anchors = [], restarts = [];
  let parsed = 0, noise = 0, lastEvent = null;
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    if (!line || !line.trim()) continue;
    parsed++;
    if (line.length > MAX_LINE) line = line.slice(0, MAX_LINE) + '…';
    if (isNoise(line)) { noise++; continue; }
    const ts = extractTs(line);
    const payload = (ts ? line.slice(ts.len) : line).trim();
    if (ts) anchors.push({ seq: i, ms: ts.ms });
    if (/^──\s*Open Workbench\s*·\s*本地触发桥/.test(payload)) {
      restarts.push({ seq: i, ms: ts ? ts.ms : null, approx: false, source: sourceId });
      continue;
    }
    const stackLine = /^\s+at\s|^[A-Za-z]*Error:|^\s*Caused by:/.test(line);
    if (stackLine && lastEvent && lastEvent.level !== 'info' && i - lastEvent._seq <= 8) {
      if (lastEvent.evidence.length < MAX_EVIDENCE) lastEvent.evidence.push(redact(line.trim()));
      continue;
    }
    /* 启动横幅与说明是固定文案，不参与异常判定（否则「降级」「未就绪」这类词会每次重启都误报）；
     * 无时间戳时只保留真正的服务端错误行（✗ / × / △ / 硬错误码） */
    if (!ts && !/^\s*(✗|×|△)/.test(line) && !HARD_ERR_RE.test(line) && !/^[A-Za-z]*Error:/.test(line)) {
      continue;
    }
    const lv = levelOf(line);
    if (lv === 'info' && !ts) continue;
    const ev = {
      _seq: i,
      ms: ts ? ts.ms : null,
      level: lv,
      source: sourceId,
      text: redact(payload),
      evidence: [],
      approx: false,
      cat: lv === 'info' ? null : classify(payload),
      summary: isRunSummary(line)
    };
    events.push(ev);
    lastEvent = ev;
  }
  for (const e of events) {
    if (e.ms == null) { e.ms = anchorFor(e._seq, anchors, fallbackMs); e.approx = true; }
  }
  for (const r of restarts) {
    if (r.ms == null) { r.ms = anchorFor(r.seq, anchors, fallbackMs); r.approx = true; }
  }
  return { events: events, restarts: restarts, parsed: parsed, noise: noise };
}

function parseJsonl(text, sourceId) {
  const lines = String(text || '').split(/\r?\n/).filter(Boolean).slice(-2000);
  const events = [];
  let parsed = 0;
  for (let i = 0; i < lines.length; i++) {
    let j;
    try { j = JSON.parse(lines[i]); } catch (e) { continue; }
    if (!j || typeof j !== 'object') continue;
    parsed++;
    const at = Date.parse(j.at);
    const ok = j.ok !== false;
    const tag = String(j.tag || 'action').slice(0, 80);
    const note = redact(j.note || '');
    const tail = redact(j.tail || '');
    const code = j.code == null ? '' : ' · code=' + j.code;
    if (!ok) {
      const cat = classify(tag + ' ' + note + ' ' + tail);
      events.push({
        _seq: i,
        ms: isFinite(at) ? at : null,
        level: 'error',
        source: sourceId,
        text: '动作 ' + tag + ' 失败' + code + (j.ms != null ? ' · ' + Math.round(j.ms) + 'ms' : '') + (note ? ' · ' + note : ''),
        evidence: tail ? tail.split(/\r?\n/).filter(Boolean).slice(-MAX_EVIDENCE) : [],
        approx: false,
        cat: cat === 'other' ? 'action' : cat,
        summary: false
      });
    } else {
      events.push({
        _seq: i,
        ms: isFinite(at) ? at : null,
        level: 'info',
        source: sourceId,
        text: '动作 ' + tag + ' 完成' + code + (j.ms != null ? ' · ' + Math.round(j.ms) + 'ms' : '') + (note ? ' · ' + note : ''),
        evidence: [],
        approx: false,
        cat: null,
        summary: false
      });
    }
  }
  return { events: events, restarts: [], parsed: parsed, noise: 0 };
}

/* ---------------- 日志源 ---------------- */
const KNOWN_SOURCES = [
  { id: 'bridge', name: '桥运行日志', file: 'bridge.log', kind: 'text', desc: '本地桥 stdout：启动、worker、刷新与告警' },
  { id: 'bridge-err', name: '桥错误日志', file: 'bridge.err.log', kind: 'text', desc: '本地桥 stderr：堆栈与运行时告警' },
  { id: 'actions', name: '动作审计', file: 'actions.jsonl', kind: 'jsonl', desc: '页面触发的刷新/同步/检测动作结果' }
];

function discoverSources(dir) {
  const out = KNOWN_SOURCES.map(function (k) {
    return { id: k.id, name: k.name, kind: k.kind, desc: k.desc, path: path.join(dir, k.file), extra: false };
  });
  let files = [];
  try { files = fs.readdirSync(dir); } catch (e) { return out; }
  const known = {};
  KNOWN_SOURCES.forEach(function (k) { known[k.file] = 1; });
  const extra = files.filter(function (f) {
    return !known[f] && /\.(?:log|jsonl)(?:\.\d+)?$/.test(f) && !/^bridge\.log\.\d+$/.test(f) && !/^bridge\.err\.log\.\d+$/.test(f);
  }).sort().slice(0, 6).map(function (f) {
    return {
      id: 'file:' + f, name: f, kind: /\.jsonl(?:\.\d+)?$/.test(f) ? 'jsonl' : 'text',
      desc: 'logs/ 目录自动发现', path: path.join(dir, f), extra: true
    };
  });
  return out.concat(extra);
}

function readTail(fp, maxRead) {
  const fd = fs.openSync(fp, 'r');
  try {
    const st = fs.fstatSync(fd);
    const start = Math.max(0, st.size - maxRead);
    const len = st.size - start;
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, start);
    let text = buf.toString('utf8');
    if (start > 0) {
      const i = text.indexOf('\n');
      if (i >= 0) text = text.slice(i + 1);
    }
    return { text: text, truncated: start > 0, size: st.size, mtimeMs: st.mtimeMs };
  } finally {
    fs.closeSync(fd);
  }
}

function safeReadJson(fp) {
  try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; }
}

function readCapsDoc(root) {
  try {
    const s = fs.readFileSync(path.join(root, 'data', '_caps.js'), 'utf8');
    const m = s.match(/window\.__SA_CAPS__\s*=\s*([\s\S]+?);\s*$/);
    return m ? JSON.parse(m[1]) : null;
  } catch (e) { return null; }
}

function displayPath(fp, home) {
  const h = path.resolve(String(home || ''));
  const r = path.resolve(String(fp || ''));
  if (h && (r === h || r.indexOf(h + path.sep) === 0)) return '~/.open-workbench' + r.slice(h.length);
  return String(fp || '');
}

function displayRootPath(fp, root) {
  const r = path.resolve(String(root || ''));
  const x = path.resolve(String(fp || ''));
  if (r && (x === r || x.indexOf(r + path.sep) === 0)) return x.slice(r.length + 1);
  return String(fp || '');
}

function collectSources(opts) {
  const dir = path.join(opts.home, 'logs');
  const list = discoverSources(dir);
  const sources = [], events = [], restarts = [];
  for (const s of list) {
    let st = null;
    try { st = fs.statSync(s.path); } catch (e) { /* 缺失源照常占位 */ }
    if (!st || !st.isFile()) {
      sources.push({
        id: s.id, name: s.name, kind: s.kind, desc: s.desc, _path: s.path,
        exists: false, size: 0, mtime: null, parsed: 0, noise: 0,
        events: [], truncated: false, note: '尚未生成（首次运行后出现）'
      });
      continue;
    }
    let read;
    try { read = readTail(s.path, opts.maxRead); }
    catch (e) {
      sources.push({
        id: s.id, name: s.name, kind: s.kind, desc: s.desc, _path: s.path,
        exists: true, size: st.size, mtime: new Date(st.mtimeMs).toISOString(), parsed: 0, noise: 0,
        events: [], truncated: false, note: '读取失败：' + short(e.message || e, 120)
      });
      continue;
    }
    const parsed = s.kind === 'jsonl'
      ? parseJsonl(read.text, s.id)
      : parseText(read.text, s.id, read.mtimeMs || st.mtimeMs);
    sources.push({
      id: s.id, name: s.name, kind: s.kind, desc: s.desc, _path: s.path,
      exists: true, size: read.size, mtime: new Date(st.mtimeMs).toISOString(),
      parsed: parsed.parsed, noise: parsed.noise, events: parsed.events,
      truncated: read.truncated, note: ''
    });
    events.push.apply(events, parsed.events);
    restarts.push.apply(restarts, parsed.restarts);
  }
  return { sources: sources, events: events, restarts: restarts };
}

/* ---------------- 异常聚合 ---------------- */
function finalizeAnomaly(g) {
  const meta = CATS[g.cat] || CATS.other;
  return {
    id: g.id || ('log:' + hash(g.key || g.title)),
    kind: g.kind || 'log',
    sev: g.sev,
    cat: g.cat,
    catLabel: meta.label,
    title: short(g.title, 120),
    cause: g.cause || meta.cause,
    advice: g.advice || meta.advice,
    confidence: g.confidence || meta.confidence,
    count: g.count || 1,
    firstAt: iso(g.firstMs),
    lastAt: iso(g.lastMs),
    source: g.source,
    sample: short(g.sample || '', 400),
    evidence: uniq(g.evidence || []).slice(0, MAX_EVIDENCE)
  };
}

function buildLogAnomalies(events) {
  const groups = new Map();
  for (const e of events) {
    if (e.level === 'info') continue;
    const cat = e.cat || classify(e.text);
    const sig = signature(e.text);
    const key = cat + '|' + sig;
    let g = groups.get(key);
    if (!g) {
      g = {
        key: key, sev: e.level, cat: cat, title: sig || e.text, count: 0,
        firstMs: 0, lastMs: 0, source: e.source, sample: e.text,
        evidence: [], summary: !!e.summary
      };
      groups.set(key, g);
    }
    g.count++;
    if (e.ms) {
      if (!g.firstMs || e.ms < g.firstMs) g.firstMs = e.ms;
      if (!g.lastMs || e.ms > g.lastMs) g.lastMs = e.ms;
    }
    if (e.level === 'error') g.sev = 'error';
    if (!e.summary) g.summary = false;
    if (g.evidence.length < MAX_EVIDENCE && e.text) g.evidence.push(short(e.text, 280));
    for (const x of e.evidence || []) {
      if (g.evidence.length < MAX_EVIDENCE) g.evidence.push(short(x, 280));
    }
  }
  const arr = Array.from(groups.values());
  /* run 级汇总行（failed=1 + ms=）只是同一事故的复述：15 分钟内已有明细异常时并入，不单独出卡 */
  for (let i = arr.length - 1; i >= 0; i--) {
    const g = arr[i];
    if (!g.summary) continue;
    const host = arr.find(function (x) {
      return x !== g && !x.summary && x.source === g.source && Math.abs((x.firstMs || 0) - (g.firstMs || 0)) <= 15 * 60 * 1000;
    });
    if (!host) continue;
    host.count += g.count;
    host.lastMs = Math.max(host.lastMs || 0, g.lastMs || 0);
    for (const x of g.evidence) if (host.evidence.length < MAX_EVIDENCE) host.evidence.push(x);
    arr.splice(i, 1);
  }
  return arr.map(finalizeAnomaly);
}

function ctxAnomaly(x) {
  const meta = CATS[x.cat] || CATS.other;
  return finalizeAnomaly({
    id: 'ctx:' + x.id,
    kind: 'context',
    sev: x.sev,
    cat: x.cat || 'other',
    title: x.title,
    cause: x.cause || meta.cause,
    advice: x.advice || meta.advice,
    confidence: x.confidence || 'medium',
    count: x.count || 1,
    firstMs: x.at || 0,
    lastMs: x.at || 0,
    source: 'context',
    sample: x.sample || '',
    evidence: x.evidence || []
  });
}

function buildContext(o) {
  const anomalies = [];
  const out = {
    bridge: null,
    pidFile: null,
    restarts: null,
    stale: null,
    lastRun: [],
    lock: null,
    monitor: o.monitor || null
  };
  const b = o.bridge || {};
  const pidDoc = safeReadJson(path.join(o.home, 'bridge.pid'));
  const pidNum = pidDoc ? Number(pidDoc.pid) : null;
  const pidAlive = pidNum ? util.pidAlive(pidNum) : false;
  const consistent = !!(pidDoc && b.pid && pidNum === Number(b.pid));
  out.pidFile = pidDoc
    ? { path: displayPath(path.join(o.home, 'bridge.pid'), o.home), pid: pidNum, port: pidDoc.port || null, startedAt: pidDoc.startedAt || null, alive: pidAlive, consistent: consistent }
    : { path: displayPath(path.join(o.home, 'bridge.pid'), o.home), exists: false };
  const startedMs = b.startedAt ? parseTime(b.startedAt) : null;
  out.bridge = {
    pid: b.pid || null, port: b.port || null, startedAt: b.startedAt || null, version: b.version || null,
    uptimeSec: startedMs ? Math.max(0, Math.round((o.now - startedMs) / 1000)) : null
  };
  if (pidDoc && pidAlive && b.pid && pidNum !== Number(b.pid)) {
    anomalies.push(ctxAnomaly({
      id: 'pid-mismatch', sev: 'warn', cat: 'port',
      title: '检测到另一个桥实例（PID ' + pidNum + '）',
      cause: 'PID 文件指向另一个仍在运行的桥，页面可能连到了非预期实例或旧目录。',
      advice: '检查是否在多个目录/终端启动过桥，仅保留当前工作台一个实例；重启桥会刷新 PID 文件。',
      confidence: 'high', at: o.now,
      evidence: ['当前进程 PID ' + b.pid, 'PID 文件 PID ' + pidNum]
    }));
  }

  const restarts = (o.restarts || []).slice().sort(function (a, b2) { return a.ms - b2.ms; });
  const recent = restarts.filter(function (r) { return r.ms >= o.now - 60 * 60 * 1000; });
  out.restarts = {
    inWindow: restarts.filter(function (r) { return r.ms >= o.now - o.windowMs; }).length,
    lastHour: recent.length,
    lastAt: recent.length ? iso(recent[recent.length - 1].ms) : null
  };
  if (recent.length >= 3) {
    anomalies.push(ctxAnomaly({
      id: 'restart-storm', sev: recent.length >= 6 ? 'error' : 'warn', cat: 'crash',
      title: '本地桥近 1 小时反复重启 ' + recent.length + ' 次',
      cause: '桥进程被反复拉起，常见于崩溃后 launchd 自动重启、端口冲突或手动重启排障。',
      advice: '查看 bridge.err.log 末尾堆栈；若没有崩溃堆栈，检查是否多个实例争抢端口或刚装完依赖被反复触发。',
      confidence: 'high', at: recent[recent.length - 1].ms, count: recent.length,
      evidence: recent.slice(-6).map(function (r) { return '重启 · ' + iso(r.ms); })
    }));
  }

  const stale = safeReadJson(path.join(o.root, 'data', '.stale-circuit.json'));
  if (stale) {
    out.stale = {
      halted: !!stale.halted,
      globalFails: Number(stale.globalFails) || 0,
      day: stale.day || null,
      updatedAt: stale.updatedAt || null,
      groups: []
    };
    const groups = Object.keys(stale.groups || {});
    for (const g of groups) {
      const x = stale.groups[g] || {};
      const untilMs = Date.parse(x.until);
      const active = isFinite(untilMs) && untilMs > o.now;
      if (!active && !(Number(x.fails) > 0)) continue;
      out.stale.groups.push({ id: g, fails: Number(x.fails) || 0, until: x.until || null, active: active });
    }
    if (stale.halted) {
      anomalies.push(ctxAnomaly({
        id: 'stale-halted', sev: 'error', cat: 'circuit',
        title: '自动更新已全局熔断',
        cause: '连续多轮刷新失败，监督器已停止自动补刷，页面数据会持续变旧。',
        advice: '先修复根因（看下方日志与数据组状态），再重启桥或在「数据源」手动刷新；重启会清零全局失败计数。',
        confidence: 'high', at: Date.parse(stale.updatedAt) || o.now,
        evidence: ['globalFails=' + (Number(stale.globalFails) || 0), '当日自动刷新 ' + ((stale.day && stale.day.count) || 0) + ' 组']
      }));
    }
    const active = out.stale.groups.filter(function (g) { return g.active; });
    if (active.length) {
      anomalies.push(ctxAnomaly({
        id: 'stale-groups', sev: 'warn', cat: 'circuit',
        title: '自动更新部分组熔断（' + active.length + ' 组）',
        cause: '这些组连续失败并进入冷却，冷却期内不会自动补刷。',
        advice: '查看对应组的失败原因；修复后到「数据源」手动刷新该组以解除熔断。',
        confidence: 'high', at: Date.parse(stale.updatedAt) || o.now, count: active.length,
        evidence: active.map(function (g) { return g.id + ' · 连续失败 ' + g.fails + ' 次 · 至 ' + (g.until || '—'); })
      }));
    }
  }

  const caps = readCapsDoc(o.root);
  const lastRun = (caps && caps.lastRun) || {};
  const rows = [];
  for (const g of Object.keys(lastRun)) {
    const x = lastRun[g] || {};
    const note = redact(String(x.note || ''));
    const failing = x.state === 'error'
      || (x.state === 'degraded' && /失败|未映射|未更新|超时|失效|异常|错误|error|failed/i.test(note) && !/不影响/.test(note));
    rows.push({
      group: g, state: x.state || 'unknown', at: x.at || null, note: short(note, 240),
      level: x.state === 'error' ? 'error' : failing ? 'warn' : 'ok'
    });
    if (!failing) continue;
    const cat = classify(note || ('degraded ' + x.state));
    const sev = x.state === 'error' ? 'error' : 'warn';
    anomalies.push(ctxAnomaly({
      id: 'caps:' + g, sev: sev, cat: cat,
      title: '数据组「' + g + '」' + (x.state === 'error' ? '刷新失败' : '降级'),
      cause: '该组最近一次刷新未成功，页面仍显示上一次成功的快照。' + (CATS[cat] || CATS.other).cause,
      advice: '先按「' + (CATS[cat] || CATS.other).label + '」方向排查（见证据），修复后到「数据源」手动刷新该组；自动更新也会在下一轮重试。',
      confidence: 'medium', at: Date.parse(x.at) || o.now,
      evidence: [short(note, 280)]
    }));
  }
  out.lastRun = rows.sort(function (a, b2) {
    const rank = { error: 0, warn: 1, ok: 2 };
    const ra = rank[a.level], rb = rank[b2.level];
    return (ra == null ? 3 : ra) - (rb == null ? 3 : rb) || String(b2.at || '').localeCompare(String(a.at || ''));
  }).slice(0, 16);

  const lock = util.lockStuckInfo(path.join(o.root, 'data', '.refresh.lock'), o.now);
  if (lock.present) {
    out.lock = {
      path: displayRootPath(path.join(o.root, 'data', '.refresh.lock'), o.root),
      present: true, pid: lock.pid, alive: lock.alive, startedAt: lock.startedAt, ageSec: lock.ageSec
    };
    if (lock.stuck) {
      anomalies.push(ctxAnomaly({
        id: 'lock-stuck', sev: 'warn', cat: 'refresh',
        title: '刷新锁已被持有 ' + Math.round(lock.ageSec / 60) + ' 分钟',
        cause: '刷新进程可能卡住（正常单组刷新远低于 2 小时）。卡住期间新的刷新会被跳过。',
        advice: '确认该 PID 是否仍在工作；若已卡死，结束该进程后重新触发刷新。',
        confidence: 'medium', at: Date.parse(lock.startedAt),
        evidence: ['PID ' + lock.pid + ' 仍存活 · 已持有 ' + Math.round(lock.ageSec / 60) + ' 分钟']
      }));
    }
  } else {
    out.lock = { path: displayRootPath(path.join(o.root, 'data', '.refresh.lock'), o.root), present: false };
  }

  return { context: out, anomalies: anomalies };
}

/* ---------------- 趋势 ---------------- */
function hourLabel(ms) {
  const d = new Date(ms), p = n => String(n).padStart(2, '0');
  return p(d.getHours()) + ':00';
}

function buildTrend(events, now, hours) {
  const bucketMs = 3600 * 1000;
  const endHour = Math.floor(now / bucketMs) * bucketMs;
  const n = Math.min(Math.max(hours, 1), 24);
  const buckets = [], map = {};
  for (let i = n - 1; i >= 0; i--) {
    const t = endHour - i * bucketMs;
    const b = { t: iso(t), label: hourLabel(t), info: 0, warn: 0, error: 0 };
    buckets.push(b);
    map[t] = b;
  }
  for (const e of events) {
    const t = Math.floor(e.ms / bucketMs) * bucketMs;
    const b = map[t];
    if (b) b[e.level] = (b[e.level] || 0) + 1;
  }
  return buckets;
}

/* ---------------- 汇总 ---------------- */
function sourceNote(s, inWindow) {
  if (!s.exists) return s.note || '尚未生成';
  if (s.note) return s.note;
  const parts = [];
  if (s.truncated) parts.push('仅解析末尾 2MB');
  if (s.noise) parts.push('已过滤 ' + s.noise + ' 条运行时噪声');
  if (!inWindow) parts.push('窗口内无新日志');
  return parts.join(' · ');
}

function view(opts) {
  const o = opts || {};
  const home = o.home || config.paths().home;
  const root = o.root || ROOT_DEFAULT;
  const now = Number(o.now) || Date.now();
  const hours = clamp(o.hours, 1, 168, 24);
  const maxEvents = clamp(o.maxEvents, 50, 2000, DEFAULT_EVENTS);
  const since = now - hours * 3600 * 1000;
  const collected = collectSources({ home: home, root: root, maxRead: o.maxRead || MAX_READ });

  const events = collected.events.filter(function (e) { return e.ms != null && e.ms >= since; });
  const ctx = buildContext({
    home: home, root: root, now: now, windowMs: hours * 3600 * 1000,
    selfPid: o.selfPid, bridge: o.bridge,
    restarts: collected.restarts,
    monitor: o.monitor || null
  });
  const anomalies = buildLogAnomalies(events).concat(ctx.anomalies);
  const sevRank = { error: 0, warn: 1 };
  anomalies.sort(function (a, b) {
    return (sevRank[a.sev] == null ? 2 : sevRank[a.sev]) - (sevRank[b.sev] == null ? 2 : sevRank[b.sev])
      || String(b.lastAt || '').localeCompare(String(a.lastAt || ''))
      || b.count - a.count;
  });

  const countBySource = {};
  const sevBySource = {};
  anomalies.forEach(function (a) {
    if (a.kind !== 'log') return;
    countBySource[a.source] = (countBySource[a.source] || 0) + 1;
    if (a.sev === 'error') sevBySource[a.source] = 'error';
    else if (!sevBySource[a.source]) sevBySource[a.source] = 'warn';
  });

  const sourceViews = collected.sources.map(function (s) {
    const inWin = s.events.filter(function (e) { return e.ms != null && e.ms >= since; }).length;
    let level = 'ok';
    if (!s.exists) level = 'missing';
    else if (sevBySource[s.id]) level = sevBySource[s.id];
    else if (!inWin) level = 'idle';
    return {
      id: s.id, name: s.name, kind: s.kind, desc: s.desc,
      path: displayPath(s._path, home),
      exists: s.exists, size: s.size, mtime: s.mtime,
      parsed: s.parsed, noise: s.noise, events: inWin,
      anomalies: countBySource[s.id] || 0,
      level: level, status: level,
      truncated: !!s.truncated,
      note: sourceNote(s, inWin)
    };
  });

  const nameById = {};
  sourceViews.forEach(function (s) { nameById[s.id] = s.name; });
  const eventViews = events.slice()
    .sort(function (a, b) { return (b.ms || 0) - (a.ms || 0); })
    .slice(0, maxEvents)
    .map(function (e) {
      return {
        at: iso(e.ms), approx: !!e.approx, level: e.level,
        source: e.source, sourceName: nameById[e.source] || e.source,
        text: short(e.text, 600),
        evidence: (e.evidence || []).slice(0, 3).map(function (x) { return short(x, 400); })
      };
    });

  const errors = anomalies.filter(function (a) { return a.sev === 'error'; }).length;
  const warns = anomalies.filter(function (a) { return a.sev === 'warn'; }).length;
  const level = errors ? 'error' : warns ? 'warn' : 'ok';
  const present = sourceViews.filter(function (s) { return s.exists; });
  const lastAt = events.reduce(function (m, e) { return Math.max(m, e.ms || 0); }, 0);
  const restartsInWindow = ctx.context.restarts ? ctx.context.restarts.inWindow : 0;

  return {
    ok: true,
    generatedAt: iso(now),
    window: { hours: hours, since: iso(since) },
    summary: {
      level: level,
      label: level === 'error' ? '发现需处理的异常' : level === 'warn' ? '有异常信号待关注' : '未发现异常',
      note: anomalies.length
        ? '共 ' + anomalies.length + ' 类异常（' + errors + ' 严重 / ' + warns + ' 关注），聚合自最近 ' + hours + ' 小时日志与运行上下文。'
        : '最近 ' + hours + ' 小时日志与运行上下文未发现异常信号。',
      anomalies: anomalies.length,
      errors: errors,
      warns: warns,
      logAnomalies: anomalies.filter(function (a) { return a.kind === 'log'; }).length,
      contextAnomalies: anomalies.filter(function (a) { return a.kind === 'context'; }).length,
      events: events.length,
      errorEvents: events.filter(function (e) { return e.level === 'error'; }).length,
      warnEvents: events.filter(function (e) { return e.level === 'warn'; }).length,
      sources: sourceViews.length,
      sourcesPresent: present.length,
      bytes: present.reduce(function (n, s) { return n + (s.size || 0); }, 0),
      restarts: restartsInWindow,
      lastEventAt: iso(lastAt),
    },
    anomalies: anomalies.slice(0, MAX_ANOMALIES),
    events: eventViews,
    trend: buildTrend(events, now, hours),
    sources: sourceViews,
    context: ctx.context
  };
}

/* ---------------- 动作审计（bridge run() 调用） ---------------- */
function appendAction(home, rec) {
  const dir = path.join(home, 'logs');
  const fp = path.join(dir, 'actions.jsonl');
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    let st = null;
    try { st = fs.statSync(fp); } catch (e) { /* 首次写入 */ }
    if (st && st.size > 2 * 1024 * 1024) {
      try { fs.renameSync(fp, fp + '.1'); } catch (e) { try { fs.unlinkSync(fp); } catch (e2) { /* 忽略 */ } }
    }
    const obj = {
      at: new Date().toISOString(),
      tag: String(rec.tag || 'action').slice(0, 80),
      ok: rec.ok !== false,
      code: rec.code == null ? null : rec.code,
      ms: Math.max(0, Math.round(Number(rec.ms) || 0)),
      pid: process.pid,
      note: redact(rec.note || '').slice(0, 300)
    };
    if (obj.ok === false && rec.tail) obj.tail = redact(rec.tail).slice(-1200);
    fs.appendFileSync(fp, JSON.stringify(obj) + '\n', { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(fp, 0o600); } catch (e) { /* 忽略 */ }
  } catch (e) { /* 审计写失败不影响动作本身 */ }
}

/* ---------------- 快照 + 常驻监控 ---------------- */
function materialize(root, doc) {
  const fp = path.join(root, 'data', 'logaudit.js');
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const tmp = fp + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp,
    '// Open Workbench · 日志审计快照（由 scripts/lib/logaudit.js 物化；日志已脱敏，data/ 已 gitignore）\n'
    + 'window.__SA_LOGAUDIT__=' + JSON.stringify(doc) + ';\n',
    { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, fp);
  try { fs.chmodSync(fp, 0o600); } catch (e) { /* 忽略 */ }
  return fp;
}

function disabled() {
  if (String(process.env.OW_LOGAUDIT || '').toLowerCase() === 'off') return true;
  try {
    const cfg = config.load();
    return !!(cfg && cfg.logaudit && cfg.logaudit.enabled === false);
  } catch (e) { return false; }
}

function createMonitor(opts) {
  const o = opts || {};
  const intervalMs = clamp(o.intervalMs, 15000, 3600 * 1000, DEFAULT_INTERVAL);
  let timer = null, lastAt = null, lastError = null, lastView = null;
  function runOnce(extra) {
    if (disabled()) return null;
    try {
      const at = new Date().toISOString();
      const monitor = { enabled: true, intervalMs: intervalMs, lastRunAt: at, lastError: lastError };
      const v = view(Object.assign({}, o, extra || {}, { monitor: monitor }));
      v.context.monitor = monitor;
      materialize(o.root || ROOT_DEFAULT, v);
      lastView = v;
      lastAt = at;
      lastError = null;
      return v;
    } catch (e) {
      lastAt = new Date().toISOString();
      lastError = short(e && e.message || e, 200);
      return null;
    }
  }
  function start() {
    if (disabled()) { lastError = 'disabled'; return false; }
    if (timer) return true;
    runOnce();
    timer = setInterval(function () { runOnce(); }, intervalMs);
    if (timer.unref) timer.unref();
    return true;
  }
  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }
  function state() {
    return { enabled: !!timer, intervalMs: intervalMs, lastRunAt: lastAt, lastError: lastError, lastView: lastView };
  }
  return { start: start, stop: stop, runOnce: runOnce, state: state };
}

module.exports = {
  CATS: CATS,
  view: view,
  materialize: materialize,
  appendAction: appendAction,
  createMonitor: createMonitor,
  redact: redact,
  classify: classify,
  levelOf: levelOf,
  stripZeroCounts: stripZeroCounts,
  signature: signature,
  parseText: parseText,
  parseJsonl: parseJsonl,
  parseTime: parseTime,
  readTail: readTail
};
