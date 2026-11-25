'use strict';
/*
 * Open Workbench · 消息中心（notify）：outbox 收件 + 规则分发 + 日报提醒 + 铃铛数据面
 *
 * 数据流：生产者（tools/fetch/dingtalk_realtime_todo.js / scripts/refresh.js diff / 提醒 tick / POST /notify/test）
 *   只写 data/notifications/outbox/<ts>-<pid>-<rand>.json（单消息单文件，免锁，与 dingtalk-events/ 同款）；
 *   桥内 processOutbox() 每 10s 收件：按 id 指纹去重 → data/notifications/inbox.json
 *   （全量保留，不设条数上限；桥是唯一写者，原子写）→ bus.emit('notify') 扇出 SSE（页内铃铛）→ 异步页外分发：
 *     dws chat +dm 单聊（chat.to 已配才发）· dws aitable record create 台账（aitable 六字段配齐才写）。
 *   免打扰 quietHours（本机时钟，可跨午夜）：页内照常入库+推 SSE，页外标 muted 不发；
 *   分发失败标 failed 记因，不自动重试（可经 /notify/test 验证通道后手工排查）。
 * 路由（挂 scripts/bridge.js，report.handle 之后；POST 在桥 switch 里）：
 *   GET  /notify/state   items 最近 50 + unread + 通道配置摘要 + outbox 积压数
 *   GET  /notify/items   全量明细（不封顶）· 供 msgcenter.html 端上筛选过滤
 *   POST /notify/read    {ids?:[...], all?:true, read?:false(还原未读)} 只动 read 位
 *   POST /notify/test    入队一条测试消息并立即收件分发（验通道）
 * 提醒：rules.reportReminder——北京时间到点（窗口 150 分钟内）、工作日、当日 outbox 未提交才触发，
 *   且日报通道本身已配置（tools/daily_report.json 合法）才提醒；指纹 rmd-daily-<日期> 每日至多一次。
 * 配置：tools/notifier.json（模板 notifier.json.example 入库）；未配置即降级——chat/aitable 缺配
 *   标 off 不发不写，页内铃铛不受影响。
 * 测试：OW_NOTIFY=off 整体关停轮询/定时器；OW_NOTIFY_DRYRUN=1 分发带 dws --dry-run（不真实发送）。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const config = require('../config');

const BATCH_LIMIT = 20;           /* 单轮收件上限：桥首启洪峰不阻塞事件循环 */
const REMINDER_GRACE_MIN = 150;   /* 提醒窗口：到点后当天内仍可补触发 */
const CHAT_TIMEOUT_MS = 30 * 1000;
const AITABLE_TIMEOUT_MS = 60 * 1000;
const ID_RE = /^[A-Za-z0-9:_\-.]{1,120}$/;
const LINK_RE = /^[A-Za-z0-9_-]+\.html(?:#[A-Za-z0-9:_-]{1,80})?$/;  /* 站内页；允许单段 hash 深链 */
const HM_RE = /^([01]?\d|2[0-3]):[0-5]\d$/;
const KINDS = ['dingtalk', 'lead', 'cust', 'reminder', 'reply', 'test'];
const KIND_T = { dingtalk: '钉钉', lead: '线索', cust: '客户', reminder: '提醒', reply: '待回复', test: '测试' };
const AITABLE_FIELDS = ['time', 'kind', 'title', 'summary', 'source', 'link'];
const PRIORITY_RANK = { high: 3, medium: 2, low: 1 };

let running = false;

function rootDir() { return process.env.OW_ROOT || path.join(__dirname, '..', '..', '..'); }
function dataDir(root) { return path.join(root || rootDir(), 'data', 'notifications'); }
function outboxDir(root) { return path.join(dataDir(root), 'outbox'); }
function inboxFile(root) { return path.join(dataDir(root), 'inbox.json'); }
function configFile(root) { return path.join(root || rootDir(), 'tools', 'notifier.json'); }
function dryRun() { return String(process.env.OW_NOTIFY_DRYRUN || '') === '1'; }

function readJson(fp) {
  try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; }
}
function atomicWrite(fp, content) {
  fs.mkdirSync(path.dirname(fp), { recursive: true, mode: 0o700 });
  const tmp = fp + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, fp);
}
const clean = (v, max) => String(v == null ? '' : v)
  .replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
function isoAt(v) {
  if (v != null) { const t = Date.parse(String(v)); if (isFinite(t)) return new Date(t).toISOString(); }
  return new Date().toISOString();
}

/* ---------------- 配置 ---------------- */
function loadConfig(root) {
  const raw = readJson(configFile(root));
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
}
/* 宽松校验：整包可缺省（未配置即降级），只拦非法值 */
function cfgError(cfg) {
  if (!cfg) return '';
  if (cfg.chat && cfg.chat.to != null && !clean(cfg.chat.to, 40)) return 'chat.to 不能为空（姓名/花名 ≤40 字）';
  const a = cfg.aitable;
  if (a && (a.baseId || a.tableId || (a.fields && Object.keys(a.fields).length))) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(a.baseId || '')) || !/^[A-Za-z0-9_-]{1,64}$/.test(String(a.tableId || '')))
      return 'aitable.baseId / tableId 不合法';
    const miss = AITABLE_FIELDS.filter(k => !(a.fields || {})[k]);
    if (miss.length) return 'aitable.fields 缺字段映射：' + miss.join(' / ');
  }
  const q = cfg.quietHours;
  if (q && ((q.start && !HM_RE.test(q.start)) || (q.end && !HM_RE.test(q.end)))) return 'quietHours 需 HH:MM 格式';
  const r = (cfg.rules || {}).reportReminder;
  if (r && r.at != null && !HM_RE.test(String(r.at))) return 'rules.reportReminder.at 需 HH:MM 格式';
  return '';
}
function aitableReady(cfg) {
  const a = (cfg || {}).aitable;
  if (!a || !/^[A-Za-z0-9_-]{1,64}$/.test(String(a.baseId || '')) || !/^[A-Za-z0-9_-]{1,64}$/.test(String(a.tableId || ''))) return false;
  return AITABLE_FIELDS.every(k => a.fields && a.fields[k]);
}
function channelsReady(cfg) {
  cfg = cfg || {};
  return {
    chat: !!(cfg.chat && clean(cfg.chat.to, 40)),
    aitable: aitableReady(cfg)
  };
}

/* 免打扰：本机时钟 HH:MM 窗口，start>end 视为跨午夜 */
function inQuiet(cfg, date) {
  const q = (cfg || {}).quietHours;
  if (!q || !q.start || !q.end) return false;
  const toMin = s => (HM_RE.test(s) ? Number(s.slice(0, s.indexOf(':'))) * 60 + Number(s.slice(s.indexOf(':') + 1)) : null);
  const s = toMin(q.start), e = toMin(q.end);
  if (s == null || e == null) return false;
  const d = date || new Date();
  const m = d.getHours() * 60 + d.getMinutes();
  return s <= e ? (m >= s && m < e) : (m >= s || m < e);
}

/* ---------------- 收件箱 ---------------- */
function readInbox(root) {
  const v = readJson(inboxFile(root));
  const items = v && Array.isArray(v.items) ? v.items.filter(it => it && ID_RE.test(String(it.id || ''))) : [];
  return { savedAt: (v && v.savedAt) || '', items: items };
}
function writeInbox(root, items) {
  atomicWrite(inboxFile(root), JSON.stringify({ savedAt: new Date().toISOString(), items: items }, null, 2) + '\n');
}
/* 钉钉条目的「打开」直落阿里钉会话：深链只在应答里附加，不写进收件箱（数值 cid 能不落盘就不落，
 * 与 /reply/candidates 附深链同口径）。反推规则住在 tools/fetch/dingtalk_today.js——通知 id 是它发的；
 * 快照缺失或反查不到就退回条目自带的页面 link，页面按钮照旧可用。
 * convId 同理只在应答里出现：消息明细靠它把钉钉条目关联回待回复候选（AI 建议回复入口）。 */
function dtLinkOf(root) {
  try {
    const dt = require('../../../tools/fetch/dingtalk_today');
    const idx = dt.notifyLinkIndex(path.join(root || rootDir(), 'data'));
    return id => {
      const link = dt.notifyLinkOf(idx, id);
      const convId = typeof dt.notifyConvOf === 'function' ? dt.notifyConvOf(idx, id) : '';
      return (link || convId) ? { link: link, convId: convId } : null;
    };
  } catch (e) { return () => null; }
}
function publicView(it, dtLink) {
  const deep = it.kind === 'dingtalk' && dtLink ? dtLink(it.id) : null;
  const v = { id: it.id, kind: it.kind, title: it.title, summary: it.summary || '', source: it.source || '',
    link: (deep && deep.link) || it.link || '', at: it.at, read: !!it.read, dispatch: it.dispatch || null };
  if (deep && deep.convId) v.convId = deep.convId;
  return v;
}

/* 消息规范化：白名单字段 + 长度截断；不合法返回 null（调用方按 .invalid 归档/拒绝入队） */
function normalizeIncoming(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = String(raw.id || '');
  if (!ID_RE.test(id)) return null;
  const title = clean(raw.title, 120);
  if (!title) return null;
  const kind = KINDS.indexOf(raw.kind) >= 0 ? raw.kind : 'test';
  const link = LINK_RE.test(String(raw.link || '')) ? String(raw.link) : '';
  return { id, kind, title, summary: clean(raw.summary, 300), source: clean(raw.source, 40), link,
    at: isoAt(raw.at), read: false, dispatch: null };
}

/* 生产者入口：单消息单文件落 outbox（时间戳前缀文件名即序） */
function enqueue(root, raw) {
  const item = normalizeIncoming(raw);
  if (!item) return { ok: false, note: '消息不合法（id / title 必填，格式见白名单）' };
  fs.mkdirSync(outboxDir(root), { recursive: true, mode: 0o700 });
  const fp = path.join(outboxDir(root),
    Date.now() + '-' + process.pid + '-' + Math.random().toString(36).slice(2, 6) + '.json');
  atomicWrite(fp, JSON.stringify(item));
  return { ok: true, id: item.id };
}

/* dingtalk_realtime_todo 的高优候选 → 消息（tools/ 侧生产者共用；id 用候选 id，天然幂等去重） */
function candidateNotifyOk(cfg, candidate) {
  const r = ((cfg || {}).rules || {}).dingtalkTodo;
  if (!r || r.enabled === false) return false;
  const min = PRIORITY_RANK[r.minPriority] || PRIORITY_RANK.high;
  return (PRIORITY_RANK[(candidate || {}).priority] || 0) >= min;
}
function enqueueCandidate(root, candidate, processedAt) {
  if (!candidate || !candidate.id) return { ok: false, note: '候选不完整' };
  return enqueue(root, {
    id: String(candidate.id),
    kind: 'dingtalk',
    title: candidate.title || candidate.customer || '钉钉候选',
    summary: [candidate.groupName ? '群：' + candidate.groupName : '', candidate.sender ? '发送人：' + candidate.sender : '']
      .filter(Boolean).join(' · '),
    source: '钉钉实时',
    link: 'dingtalk.html',
    at: candidate.sourceAt || processedAt
  });
}

/* ---------------- 页外分发 ---------------- */
function runDws(args, timeoutMs) {
  return new Promise(resolve => {
    const r = config.resolveBin(config.load().bins.dws || 'dws');
    if (!r.exists) return resolve({ err: new Error('未找到 dws CLI（config.json bins.dws）'), payload: null });
    execFile(r.resolved, args.concat(['--format', 'json']), { timeout: timeoutMs, cwd: rootDir(), maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        let payload = null;
        for (const s of [String(stdout || ''), String(stderr || '')]) {
          const a = s.indexOf('{'), b = s.lastIndexOf('}');
          if (a >= 0 && b > a) { try { payload = JSON.parse(s.slice(a, b + 1)); break; } catch (e) { /* 试下一段 */ } }
        }
        resolve({ err: err, payload: payload });
      });
  });
}
function dwsFail(payload) {
  const e = payload && payload.error;
  if (e && (typeof e !== 'object' || Object.keys(e).length)) return e;
  return payload && payload.success === false ? payload : null;
}
async function dwsChat(to, content, opt) {
  const args = ['chat', '+dm', '--to', String(to).slice(0, 40), '--content', String(content)];
  if (opt && opt.dryRun) args.push('--dry-run');
  const { err, payload } = await runDws(args, CHAT_TIMEOUT_MS);
  const fail = dwsFail(payload);
  if (fail) throw new Error(String((typeof fail === 'string' ? fail : (fail.message || fail.reason)) || payload.message || 'dws chat 发送失败'));
  if (err && !payload) throw new Error(String(err.message || err).split('\n')[0]);
  return payload;
}
function aitableCells(a, item) {
  const cells = {};
  const f = a.fields || {};
  if (f.time) cells[f.time] = item.at.replace('T', ' ').slice(0, 19);
  if (f.kind) cells[f.kind] = KIND_T[item.kind] || item.kind;
  if (f.title) cells[f.title] = item.title;
  if (f.summary) cells[f.summary] = item.summary || '';
  if (f.source) cells[f.source] = item.source || '';
  if (f.link && item.link) cells[f.link] = item.link;
  return cells;
}
async function aitableCreate(a, item, opt) {
  const args = ['aitable', 'record', 'create', '--base-id', String(a.baseId), '--table-id', String(a.tableId)];
  if (opt && opt.dryRun) args.push('--dry-run');
  const tmp = path.join(os.tmpdir(), 'sa-notify-' + process.pid + '-' + Date.now() + '.json');
  fs.writeFileSync(tmp, JSON.stringify([{ cells: aitableCells(a, item) }]), { encoding: 'utf8', mode: 0o600 });
  try {
    args.push('--records-file', tmp);
    const { err, payload } = await runDws(args, AITABLE_TIMEOUT_MS);
    const fail = dwsFail(payload);
    if (fail) throw new Error(String((typeof fail === 'string' ? fail : (fail.message || fail.reason)) || payload.message || 'dws aitable 写入失败'));
    if (err && !payload) throw new Error(String(err.message || err).split('\n')[0]);
    return payload;
  } finally { try { fs.unlinkSync(tmp); } catch (e) { /* 已删 */ } }
}
function chatText(item) {
  return '【Open Workbench·' + (KIND_T[item.kind] || '消息') + '】' + item.title + (item.summary ? '\n' + item.summary : '');
}
/* 按配置分发一条（就地改 item.dispatch）；页内 SSE 已由 processOutbox 先行扇出，与本函数成败无关 */
async function dispatchItem(item, o) {
  const cfg = o.cfg || {};
  const ready = channelsReady(cfg);
  const quiet = inQuiet(cfg, o.now);
  item.dispatch = {};
  const note = [];
  if (!ready.chat) item.dispatch.chat = 'off';
  else if (quiet) item.dispatch.chat = 'muted';
  else {
    try { await (o.deps || deps).dwsChat(cfg.chat.to, chatText(item), { dryRun: o.dryRun }); item.dispatch.chat = o.dryRun ? 'dryrun' : 'sent'; }
    catch (e) { item.dispatch.chat = 'failed'; note.push('chat: ' + clean(e.message || e, 120)); }
  }
  if (!ready.aitable) item.dispatch.aitable = 'off';
  else if (quiet) item.dispatch.aitable = 'muted';
  else {
    try { await (o.deps || deps).aitableCreate(cfg.aitable, item, { dryRun: o.dryRun }); item.dispatch.aitable = o.dryRun ? 'dryrun' : 'sent'; }
    catch (e) { item.dispatch.aitable = 'failed'; note.push('aitable: ' + clean(e.message || e, 120)); }
  }
  if (note.length) item.dispatch.note = note.join('；').slice(0, 200);
  return item;
}

/* ---------------- outbox 收件（桥内轮询；running 防重入） ---------------- */
async function processOutbox(opts) {
  if (running) return { ok: true, added: 0, skipped: true };
  running = true;
  try {
    const o = opts || {};
    const root = o.root || rootDir();
    let files = [];
    try { files = fs.readdirSync(outboxDir(root)).filter(f => f.endsWith('.json')).sort(); } catch (e) { return { ok: true, added: 0 }; }
    if (!files.length) return { ok: true, added: 0 };
    const cfg = o.cfg || loadConfig(root) || {};
    const inbox = readInbox(root);
    const seen = new Set(inbox.items.map(i => i.id));
    const fresh = [];
    for (const f of files) {
      if (fresh.length >= BATCH_LIMIT) break;
      const fp = path.join(outboxDir(root), f);
      const item = normalizeIncoming(readJson(fp));
      if (!item) { try { fs.renameSync(fp, fp + '.invalid'); } catch (e) { /* 保留现场 */ } continue; }
      try { fs.unlinkSync(fp); } catch (e) { /* 已被并发收走 */ }
      if (seen.has(item.id)) continue;   /* 重复指纹：文件已删，不入箱 */
      seen.add(item.id);
      fresh.push(item);
    }
    let added = 0;
    const dtLink = o.bus ? dtLinkOf(root) : null;
    for (const item of fresh) {
      inbox.items.unshift(item);
      added++;
      if (o.bus) { try { o.bus.emit('notify', publicView(item, dtLink)); } catch (e) { /* 扇出失败不阻断 */ } }
      await dispatchItem(item, { cfg: cfg, deps: o.deps, dryRun: o.dryRun != null ? o.dryRun : dryRun() });
      writeInbox(root, inbox.items);
    }
    return { ok: true, added: added, total: inbox.items.length };
  } finally { running = false; }
}

/* ---------------- 日报提醒（桥内每分钟 tick） ---------------- */
/* 北京日历日（与 scripts/report 同口径：恒 UTC+8） */
function bjNow(ms) { return new Date((ms || Date.now()) + 8 * 3600 * 1000); }
function bjDate(d) { const p = n => String(n).padStart(2, '0'); return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()); }
function reminderDue(cfg, nowMs) {
  const r = ((cfg || {}).rules || {}).reportReminder;
  if (!r || r.enabled === false) return null;
  const at = HM_RE.test(String(r.at || '')) ? String(r.at) : '19:00';
  const weekdays = Array.isArray(r.weekdays) && r.weekdays.length ? r.weekdays.filter(n => n >= 0 && n <= 6) : [1, 2, 3, 4, 5];
  const d = bjNow(nowMs);
  if (weekdays.indexOf(d.getUTCDay()) < 0) return null;
  const [ah, am] = at.split(':').map(Number);
  const nowMin = d.getUTCHours() * 60 + d.getUTCMinutes();
  if (nowMin < ah * 60 + am || nowMin > ah * 60 + am + REMINDER_GRACE_MIN) return null;
  return bjDate(d);
}
async function reminderTick(opts) {
  const o = opts || {};
  const root = o.root || rootDir();
  const cfg = o.cfg || loadConfig(root) || {};
  const day = reminderDue(cfg, o.nowMs);
  if (!day) return { ok: true, fired: false, reason: 'not_due' };
  const report = require('../report');
  const rp = report.load(root);
  const cfgErr = report.cfgError(rp);
  if (cfgErr) return { ok: true, fired: false, reason: 'report_unconfigured' };
  try {
    const ob = await (o.deps || deps).outboxToday(rp);
    if (ob && ob.n) return { ok: true, fired: false, reason: 'submitted' };
  } catch (e) { return { ok: true, fired: false, reason: 'outbox_check_failed' }; }
  const id = 'rmd-daily-' + day;
  if (readInbox(root).items.some(i => i.id === id)) return { ok: true, fired: false, reason: 'already' };
  /* observe 干跑：本会触发提醒时只记账 would_act，不入队不分发 */
  if (o.observe && o.observe.modeOf('report.reminder') === 'observe') {
    o.observe.wouldAct('report.reminder', '日报提交提醒（' + id + '）');
    return { ok: true, fired: false, reason: 'observe' };
  }
  const enq = enqueue(root, { id, kind: 'reminder', title: '今日日报还未提交', summary: '到点提醒 · 每日至多一次；打开日周报页查看与提交', source: '提醒', link: 'report.html' });
  if (!enq.ok) return { ok: false, fired: false, note: enq.note };
  const r = await processOutbox(Object.assign({}, o, { root: root, cfg: cfg }));
  return { ok: true, fired: true, id: id, added: r.added };
}

/* ---------------- 路由数据面 ---------------- */
function stateView(root) {
  root = root || rootDir();
  const cfg = loadConfig(root) || {};
  const inbox = readInbox(root);
  let pending = 0;
  try { pending = fs.readdirSync(outboxDir(root)).filter(f => f.endsWith('.json')).length; } catch (e) { /* 目录未建=0 */ }
  const dtLink = dtLinkOf(root);
  return {
    ok: true,
    unread: inbox.items.filter(i => !i.read).length,
    total: inbox.items.length,
    pending: pending,
    channels: channelsReady(cfg),
    quiet: inQuiet(cfg),
    items: inbox.items.slice(0, 50).map(it => publicView(it, dtLink))
  };
}
/* 明细页数据面：全量（inbox.json 不截断），端上筛选过滤由 msgcenter.html 负责 */
function itemsView(root) {
  root = root || rootDir();
  const inbox = readInbox(root);
  const dtLink = dtLinkOf(root);
  return {
    ok: true,
    savedAt: inbox.savedAt || '',
    total: inbox.items.length,
    unread: inbox.items.filter(i => !i.read).length,
    items: inbox.items.map(it => publicView(it, dtLink))
  };
}
function markRead(root, body) {
  const b = body || {};
  const inbox = readInbox(root);
  const want = b.read === false ? false : true;   /* read:false = 还原未读（详情页回标） */
  let n = 0;
  const flip = it => { if (!!it.read !== want) { it.read = want; n++; } };
  if (b.all === true) {
    inbox.items.forEach(flip);
  } else if (Array.isArray(b.ids)) {
    const wantIds = new Set(b.ids.filter(x => typeof x === 'string' && ID_RE.test(x)).slice(0, 200));
    inbox.items.forEach(it => { if (wantIds.has(it.id)) flip(it); });
  } else return { code: 400, obj: { ok: false, note: '参数不合法：需要 ids 数组或 all:true' } };
  if (n) writeInbox(root, inbox.items);
  return { code: 200, obj: { ok: true, marked: n, unread: inbox.items.filter(i => !i.read).length } };
}
async function actTest(opts) {
  const o = opts || {};
  const root = o.root || rootDir();
  const enq = enqueue(root, {
    id: 'test-' + Date.now(), kind: 'test', title: '测试通知',
    summary: '消息中心链路验证 · channels.chat=' + channelsReady(loadConfig(root) || {}).chat
      + ' · channels.aitable=' + channelsReady(loadConfig(root) || {}).aitable
      + (dryRun() ? ' · dry-run' : ''),
    source: '测试', link: 'index.html'
  });
  if (!enq.ok) return { code: 400, obj: { ok: false, note: enq.note } };
  const r = await processOutbox({ root: root, bus: o.bus, deps: o.deps, dryRun: o.dryRun });
  return { code: 200, obj: Object.assign({ ok: true, id: enq.id }, r) };
}

/* GET 路由（桥里 report.handle 之后接线；POST 走桥 switch） */
async function handle(ctx) {
  const { m, url, send } = ctx;
  if (!url.startsWith('/notify/')) return false;
  if (m === 'GET' && url === '/notify/state') { send(200, stateView()); return true; }
  if (m === 'GET' && url === '/notify/items') { send(200, itemsView()); return true; }
  return false;
}

/* ---------------- 常驻（桥 listening 时启动） ---------------- */
function start(opts) {
  if (String(process.env.OW_NOTIFY || '').toLowerCase() === 'off') return null;
  const o = opts || {};
  const root = o.root || rootDir();
  const ctx = { root: root, bus: o.bus, observe: o.observe };
  const poll = setInterval(() => { processOutbox(ctx).catch(() => { /* 下轮再试 */ }); }, o.pollMs || 10 * 1000);
  const tick = setInterval(() => { reminderTick(ctx).catch(() => { /* 下轮再试 */ }); }, o.tickMs || 60 * 1000);
  if (poll.unref) poll.unref();
  if (tick.unref) tick.unref();
  processOutbox(ctx).catch(() => { /* 首轮收积压 */ });
  return { stop() { clearInterval(poll); clearInterval(tick); } };
}

const deps = {
  dwsChat: dwsChat,
  aitableCreate: aitableCreate,
  /* 日报已提交判定（可被测试替换；包装一层避免与 report.deps 永久绑死） */
  outboxToday: cfg => require('../report').deps.outboxToday(cfg)
};

module.exports = {
  BATCH_LIMIT, REMINDER_GRACE_MIN, KINDS, KIND_T, AITABLE_FIELDS,
  rootDir, outboxDir, inboxFile, configFile, dryRun,
  loadConfig, cfgError, channelsReady, aitableReady, inQuiet,
  readInbox, writeInbox, publicView, dtLinkOf, normalizeIncoming, enqueue, candidateNotifyOk, enqueueCandidate,
  processOutbox, dispatchItem, chatText, aitableCells,
  bjNow, bjDate, reminderDue, reminderTick,
  stateView, itemsView, markRead, actTest, handle, start,
  dwsFail, deps,
  _reset() { running = false; }
};
