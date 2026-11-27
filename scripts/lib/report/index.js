'use strict';
/*
 * 日周报管理（桥 /report 接口）：当日 AI 表格草稿的查看 / 修改保存 · 定时任务状态 · 提前触发 ·
 * 双周报正文编辑写回 · PPL 核对（CRM × 本期日报）· 云资源环比快照读取
 *
 * 数据面（全部在线，无快照）：
 *   本地 dws（钉钉授权）→ AI 表格「日报跟踪记录」当日记录读写 + 日志 outbox 已提交状态；
 *   钉钉文档空间 → 双周报文件夹目录 + 单篇正文（只读）＋ 正文覆盖写回（编辑）；
 *   本地鲲鹏 CRM（PP SDK cookie 通道）→ PPL 商务项目（refresh --only ppl 归一快照）；
 *   本机 tools/ 数据（cust_map / pool_records / entity_alias）→ PPL 核对客户词典；
 *   SSH → ECS QoderWake → automation detail（只读状态）/ run-now（提前触发初稿 / 提交 / 周报）。
 * 路由（挂 scripts/bridge.js；GET 走 handle(ctx)，POST 由桥用 locked 包 act(op, body)）：
 *   GET  /report/state        今日记录 + outbox 提交状态 + dws 授权态（日期取北京时区）
 *   GET  /report/automations  定时任务详情（60s 缓存，?fresh=1 绕过）
 *   GET  /report/weeklies     双周报历史目录（文档空间文件夹，5min 缓存，?fresh=1 绕过）
 *   GET  /report/weekly       单篇双周报正文 markdown + contentHash（node 必须命中目录，10min 缓存）
 *   GET  /report/ppl-review   本期（文档名周期）日报 × PPL 核对（10min 缓存，?fresh=1 绕过）
 *   GET  /report/cloud-metrics 云资源环比快照（tools/inbox/fbi_metrics.json，Qoder 会话取数后落盘）
 *   POST /report/save         白名单字段写回当日记录（recordId 冲突检查 → update → 回读校验）
 *   POST /report/draft        提前生成当日初稿（run-now 初稿触发器，5 分钟冷却）
 *   POST /report/send         提前提交日报（先查 outbox 防重复；run-now 提交触发器，5 分钟冷却）
 *   POST /report/weekly-save  双周报正文覆盖写回（baseHash 冲突检查 → 本地备份 → overwrite → 回读校验）
 *   POST /report/weekly-send  提前生成双周报（run-now 周报触发器，5 分钟冷却）
 *   POST /report/ppl-ai       本期 PPL 命中 × 双周报正文 → AI 逐条插入建议（显式触发、只读不改文档）
 *   POST /report/ppl-refresh  本机刷新鲲鹏 CRM PPL（refresh --only ppl，5 分钟冷却）
 * 护栏：写只收白名单字段与长度上限；日期恒为北京今日（防跨时区串日）；records 文件 0600 落 tmp 即删；
 *   SSH 远端命令为固定模板 + 正则校验后的配置值；提交逻辑不在本机重复实现——复用 ECS 定时任务里
 *   的完整链路（工作日判定 / outbox 去重 / 模板查找 / 收件人 / 群同步 / 回读校验）；
 *   周报写回只接受目录白名单内 node、≤ MD_MAX、保存前备份到 tools/weekly_backups/（留最近 20 份）。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const config = require('../config');
const ai = require('../ai');
const prompts = require('../prompts');
const persona = require('../persona');
const match = require('./ppl-match');

const WRITABLE = ['topic', 'followup', 'opportunity', 'risk', 'other'];
const READ_FIELDS = ['topic', 'dept', 'workStatus', 'date', 'followup', 'opportunity', 'risk', 'other'];
const MAX_TEXT = 4000;
const COOLDOWN_MS = 5 * 60 * 1000;
const AUTO_TTL = 60 * 1000;
const TRIGGER_RE = /^tr_[A-Za-z0-9]{6,40}$/;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const NODE_RE = /^[A-Za-z0-9]{16,64}$/;
const RATE_RE = /business error: success=false|RATE_LIMIT|限流|过于频繁|too frequent/i;
const HOST_RE = /^[A-Za-z0-9._-]+@[A-Za-z0-9.:-]+$/;
const WAKER_RE = /^[A-Za-z0-9_-]{4,40}$/;
const BIN_RE = /^[~/\w .:-]{3,200}$/;
const WEEKLY_TTL = 5 * 60 * 1000;
const DOC_TTL = 10 * 60 * 1000;
const MD_MAX = 200 * 1024;
const PPL_TTL = 10 * 60 * 1000;
const PPL_AI_TTL = 30 * 60 * 1000;
const PPL_AI_SECTIONS = ['ppl', 'key', 'api'];
const KEEP_BACKUPS = 20;

let LAST = {};
let AUTO_CACHE = { at: 0, data: null };
let WEEKLY_CACHE = { at: 0, data: null };
let DOC_CACHE = {};
let REVIEW_CACHE = {};
let PPL_AI_CACHE = {};

function objErr(msg, code) { return Object.assign(new Error(msg), { code }); }
function rootDir() { return process.env.OW_ROOT || path.join(__dirname, '..', '..', '..'); }
/* 北京日历日（与 ECS 定时任务同口径；恒按 UTC+8，防本机时区串日） */
function bjNow(ms) { return new Date((ms || Date.now()) + 8 * 3600 * 1000); }
function today(ms) { const d = bjNow(ms), p = n => String(n).padStart(2, '0'); return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()); }
function weekday(ms) { return bjNow(ms).getUTCDay(); }
function bjTime(ms) { const d = bjNow(ms), p = n => String(n).padStart(2, '0'); return p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()); }

function load(root) {
  const raw = config.readJson(path.join(root || rootDir(), 'tools', 'daily_report.json'));
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
}
function cfgError(cfg) {
  if (!cfg) return '未配置 tools/daily_report.json（复制 daily_report.json.example → daily_report.json 并填写）';
  if (!ID_RE.test(String(cfg.baseId || '')) || !ID_RE.test(String(cfg.tableId || ''))) return 'daily_report.json 缺少 baseId / tableId';
  const f = cfg.fields || {};
  const miss = READ_FIELDS.filter(k => !f[k] || !ID_RE.test(String(f[k].id || '')));
  if (miss.length) return 'daily_report.json 字段映射缺失：' + miss.join(' / ');
  return '';
}

/* ---------------- 子进程 ---------------- */
function runCmd(cmd, args, timeoutMs) {
  return new Promise(resolve => {
    execFile(cmd, args, { timeout: timeoutMs || 60000, cwd: rootDir(), env: config.childEnv(), maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => resolve({ ok: !err, code: err && err.code, out: String(stdout || ''), err: String(stderr || '') }));
  });
}
function jsonOf(text) {
  const s = String(text || '').trim();
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b < a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch (e) { return null; }
}
function lastLine(text) { return String(text || '').trim().split('\n').filter(Boolean).pop() || ''; }

/* dws v1.0.52.x 成功响应会带 error:{} 空对象——仅非空 error / success:false 才算失败 */
function dwsFail(payload) {
  const e = payload && payload.error;
  if (e && (typeof e !== 'object' || Object.keys(e).length)) return e;
  return payload && payload.success === false ? payload : null;
}

/* dws：错误分类 need_auth / no_enterprise / dws-error（页面据此给修复指引） */
async function dwsRunOf(args, timeoutMs) {
  const r = config.resolveBin(config.load().bins.dws || 'dws');
  if (!r.exists) throw objErr('未找到 dws CLI（config.json bins.dws 当前解析「' + r.resolved + '」）', 'no_bin');
  const res = await runCmd(r.resolved, args.concat(['--format', 'json']), timeoutMs);
  const payload = jsonOf(res.out) || jsonOf(res.err);
  if (!payload) throw objErr('dws 无 JSON 输出：' + lastLine(res.err || res.out).slice(0, 200), 'dws-error');
  const e = dwsFail(payload);
  if (e) {
    const msg = String((typeof e === 'string' ? e : (e.message || e.reason)) || payload.message || payload.reason || 'dws 调用失败');
    const code = /not_authenticated|未登录|auth login/i.test(msg) ? 'need_auth'
      : (/ENTERPRISE_NOT_AUTHORIZED/.test(msg) ? 'no_enterprise' : 'dws-error');
    throw objErr(msg, code);
  }
  return payload;
}
/* 钉钉 MCP 网关偶发「请求被限流」——CLI 侧呈现为 business error: success=false，隔 1.5s 重试一次可自愈 */
async function rateRetry(fn, sleepMs) {
  try { return await fn(); }
  catch (e) {
    if (!(e && e.code === 'dws-error' && RATE_RE.test(String(e.message || '')))) throw e;
    await new Promise(r => setTimeout(r, sleepMs == null ? 1500 : sleepMs));
    return await fn();
  }
}
function dwsRun(args, timeoutMs) { return rateRetry(() => dwsRunOf(args, timeoutMs)); }

/* ---------------- AI 表格当日记录 ---------------- */
function cellText(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  if (Array.isArray(v)) return v.map(cellText).filter(Boolean).join('，');
  if (typeof v === 'object') return String(v.text || v.name || v.value || v.link || '');
  return '';
}
function recordView(rec, cfg) {
  const c = (rec && rec.cells) || {}, f = cfg.fields;
  const t = k => cellText(c[f[k] && f[k].id]);
  return {
    recordId: String((rec && (rec.recordId || rec.id)) || ''),
    topic: t('topic'), dept: t('dept'), workStatus: t('workStatus'),
    followup: t('followup'), opportunity: t('opportunity'), risk: t('risk'), other: t('other'),
    modifiedAt: String((rec && (rec.lastModifiedTime || rec.modifiedAt)) || '')
  };
}
async function queryToday(cfg) {
  const filter = JSON.stringify({ operator: 'and', operands: [{ operator: 'date_eq', operands: [cfg.fields.date.id, today()] }] });
  const ids = READ_FIELDS.map(k => cfg.fields[k].id).join(',');
  const payload = await dwsRun(['aitable', 'record', 'query', '--base-id', cfg.baseId, '--table-id', cfg.tableId,
    '--filters', filter, '--field-ids', ids], 60000);
  const records = ((payload.data || {}).records || []).slice();
  records.sort((a, b) => String((b.lastModifiedTime || b.modifiedAt) || '').localeCompare(String((a.lastModifiedTime || a.modifiedAt) || '')));
  return records.length ? recordView(records[0], cfg) : null;
}
/* 保存只收白名单字段（其余一律丢弃）；空串 = 清空该字段 */
function sanitizeCells(cfg, raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  for (const k of WRITABLE) {
    if (!(k in raw)) continue;
    const v = raw[k];
    if (typeof v !== 'string' || v.length > MAX_TEXT || v.indexOf('\0') >= 0) return null;
    out[cfg.fields[k].id] = v;
  }
  return Object.keys(out).length ? out : null;
}
async function actSave(cfg, body) {
  const cells = sanitizeCells(cfg, body.cells);
  if (!cells) return { code: 400, obj: { ok: false, note: '没有可保存的内容（白名单：日报主题 / 关键阶段目标跟进 / 新方案·新商机拓展 / 重大问题·风险 / 其他，文本 ≤' + MAX_TEXT + ' 字）' } };
  const recordId = String(body.recordId || '');
  if (!ID_RE.test(recordId)) return { code: 400, obj: { ok: false, note: 'recordId 不合法' } };
  const fresh = await deps.queryToday(cfg);
  if (!fresh) return { code: 409, obj: { ok: false, code: 'no_record', note: '今日记录不存在（初稿每日 19:00 生成）——先点「立即生成初稿」，或直接改 AI 表格。' } };
  if (fresh.recordId !== recordId) return { code: 409, obj: { ok: false, code: 'conflict', note: '记录已被外部更新（可能初稿任务刚跑完），已为你刷新最新内容，请重新编辑。', record: fresh } };
  const tmp = path.join(os.tmpdir(), 'sa-report-' + process.pid + '-' + Date.now() + '.json');
  fs.writeFileSync(tmp, JSON.stringify([{ recordId: recordId, cells: cells }]), { encoding: 'utf8', mode: 0o600 });
  try {
    await deps.dwsRun(['aitable', 'record', 'update', '--base-id', cfg.baseId, '--table-id', cfg.tableId, '--records-file', tmp], 60000);
  } finally { try { fs.unlinkSync(tmp); } catch (e) { /* 已删 */ } }
  const after = await deps.queryToday(cfg);
  const sent = Object.keys(cells).map(k => [k, cells[k]]);
  const verified = !!after && sent.every(p => String(after[fieldKeyOf(cfg, p[0])] || '').trim() === p[1].trim());
  return { code: 200, obj: { ok: true, verified: verified, record: after } };
}
function fieldKeyOf(cfg, fieldId) {
  for (const k of READ_FIELDS) if (cfg.fields[k] && cfg.fields[k].id === fieldId) return k;
  return '';
}

/* ---------------- 日志 outbox（今日已提交状态） ---------------- */
function pick(obj, keys) { for (const k of keys) { const v = obj[k]; if (v != null && v !== '') return v; } return ''; }
function timeMs(v) {
  if (typeof v === 'number' && isFinite(v)) return v;
  const t = Date.parse(String(v || ''));
  return isFinite(t) ? t : 0;
}
async function outboxToday(cfg) {
  const args = ['report', 'outbox', 'list', '--cursor', '0', '--size', '20',
    '--start', today() + 'T00:00:00+08:00', '--end', today() + 'T23:59:59+08:00'];
  if (cfg.oa && cfg.oa.templateName) args.push('--template-name', String(cfg.oa.templateName).slice(0, 60));
  const payload = await deps.dwsRun(args, 30000);
  const rows = Array.isArray(payload.result) ? payload.result
    : Array.isArray((payload.data || {}).result) ? payload.data.result
    : Array.isArray(payload.data) ? payload.data : [];
  const items = rows.map(r => ({ title: String(pick(r, ['标题', 'title', 'subject'])).slice(0, 120), at: timeMs(pick(r, ['日期', 'date', 'createTime', 'time'])) }))
    .filter(x => x.at && today(x.at) === today())
    .sort((a, b) => b.at - a.at);
  return { n: items.length, items: items.slice(0, 5).map(x => ({ title: x.title, time: new Date(x.at).toISOString() })) };
}

/* ---------------- ECS QoderWake（SSH） ---------------- */
function remoteCfg(cfg) {
  const r = cfg.remote || {};
  if (!HOST_RE.test(String(r.host || ''))) throw objErr('daily_report.json remote.host 不合法（形如 root@主机）', 'config');
  if (!WAKER_RE.test(String(r.wakerId || '')) || !BIN_RE.test(String(r.bin || ''))) throw objErr('daily_report.json remote.bin / remote.wakerId 配置不完整', 'config');
  if (!r.key || !String(r.key).trim()) throw objErr('daily_report.json remote.key 未配置（SSH 私钥路径）', 'config');
  return r;
}
async function sshRun(rc, remoteCmd, timeoutMs) {
  const key = config.expand(rc.key);
  if (!fs.existsSync(key)) throw objErr('SSH 私钥不存在：' + rc.key + '（检查 remote.key）', 'no_key');
  return runCmd('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-i', key, rc.host, remoteCmd],
    timeoutMs || (Number(rc.timeoutMs) >= 10000 ? Number(rc.timeoutMs) : 60000));
}
async function runNow(cfg, trigger) {
  const rc = remoteCfg(cfg);
  if (!TRIGGER_RE.test(String(trigger || ''))) throw objErr('触发器 id 不合法', 'config');
  const res = await sshRun(rc, rc.bin + ' automation run-now --waker-id ' + rc.wakerId + ' --automation-id ' + trigger, Number(rc.timeoutMs) || 60000);
  const j = jsonOf(res.out);
  if (!res.ok && !j) throw objErr('SSH 触发失败：' + (lastLine(res.err || res.out) || String(res.code || '')).slice(0, 200), 'ssh');
  if (j && (j.error || j.ok === false)) throw objErr('远端拒绝触发：' + String((j.error && (j.error.message || j.error)) || j.message || '').slice(0, 200), 'remote');
  return { runId: String((j && j.runId) || ''), sessionId: String((j && (j.sessionId || j.primarySessionId)) || ''), raw: (res.out || '').trim().slice(0, 300) };
}
const AUTO_KEYS = ['TRIGGER_ID', 'NAME', 'ENABLED', 'KIND', 'CONDITION_SUMMARY', 'LAST_RUN_STATUS', 'LAST_RUN_AT', 'NEXT_RUN_AT'];
/* detail 输出为 KEY: value 文本块；TASK_DESCRIPTION 起为提示词正文，截断不回传（防正文里的
 * 类 KEY 行混入，也避免把提示词原文带出到页面） */
function parseDetail(text) {
  const o = {};
  for (const line of String(text || '').split('\n')) {
    if (/^TASK_DESCRIPTION:/.test(line)) break;
    const m = /^([A-Z_]+):\s?(.*)$/.exec(line);
    if (m && AUTO_KEYS.indexOf(m[1]) >= 0) o[m[1]] = m[2].trim();
  }
  return o;
}
async function automations(cfg, fresh) {
  if (!fresh && AUTO_CACHE.data && Date.now() - AUTO_CACHE.at < AUTO_TTL) return AUTO_CACHE.data;
  const rc = remoteCfg(cfg);
  const jobs = rc.jobs || {};
  const keys = ['draft', 'submit', 'weekly'].filter(k => jobs[k] && TRIGGER_RE.test(String(jobs[k].trigger || '')));
  if (!keys.length) throw objErr('daily_report.json remote.jobs 未配置任何触发器', 'config');
  const cmd = keys.map(k => rc.bin + ' automation detail --waker-id ' + rc.wakerId + ' --automation-id ' + jobs[k].trigger + ' --runs-limit 1').join('; echo "=====SA====="; ');
  const res = await sshRun(rc, cmd, 90000);
  const blocks = String(res.out).split('=====SA=====');
  if (!res.ok && !blocks[0].trim()) throw objErr('SSH 读取定时任务失败：' + (lastLine(res.err || res.out) || String(res.code || '')).slice(0, 200), 'ssh');
  const data = {
    ok: true, at: new Date().toISOString(),
    jobs: keys.map((k, i) => {
      const d = parseDetail(blocks[i] || '');
      return {
        key: k, id: jobs[k].trigger, name: jobs[k].name || d.NAME || k, enabled: d.ENABLED === 'true',
        cond: d.CONDITION_SUMMARY || '', lastStatus: d.LAST_RUN_STATUS || '', lastAt: d.LAST_RUN_AT || '', nextAt: d.NEXT_RUN_AT || ''
      };
    })
  };
  AUTO_CACHE = { at: Date.now(), data: data };
  return data;
}

/* ---------------- 双周报（钉钉文档空间「双周报」文件夹，只读） ---------------- */
function weeklyError(cfg) {
  const w = (cfg && cfg.weekly) || {};
  if (!NODE_RE.test(String(w.folderId || '')) || !NODE_RE.test(String(w.workspaceId || '')))
    return 'daily_report.json 未配置 weekly.folderId / weekly.workspaceId（钉钉文档空间「双周报」文件夹；见 daily_report.json.example）';
  return '';
}
function isoOf(ms) { const t = Number(ms); return isFinite(t) && t > 0 ? new Date(t).toISOString() : ''; }
function nodeUrl(n) { return String(n.docUrl || '').split('?')[0] || ('https://alidocs.dingtalk.com/i/nodes/' + n.nodeId); }
async function weeklies(cfg, fresh) {
  if (!fresh && WEEKLY_CACHE.data && Date.now() - WEEKLY_CACHE.at < WEEKLY_TTL) return WEEKLY_CACHE.data;
  const w = cfg.weekly || {};
  const payload = await deps.dwsRun(['drive', 'list', '--workspace', String(w.workspaceId), '--folder', String(w.folderId), '--limit', '50'], 60000);
  const nodes = ((payload.data || {}).nodes || payload.nodes || []);
  const items = nodes
    .filter(n => n && n.nodeType === 'file' && NODE_RE.test(String(n.nodeId || '')))
    .map(n => ({ name: String(n.name || '').slice(0, 80), nodeId: String(n.nodeId), url: nodeUrl(n), created: isoOf(n.createTime), updated: isoOf(n.updateTime) }))
    .sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
  const data = {
    ok: true, at: new Date().toISOString(),
    folder: { url: 'https://alidocs.dingtalk.com/i/nodes/' + String(w.folderId) },
    items: items, hasMore: !!payload.hasMore
  };
  WEEKLY_CACHE = { at: Date.now(), data: data };
  return data;
}
/* node 必须先命中目录清单（白名单）——页面传入的 id 不直接进命令行之外的读取面 */
function normMd(s) { return String(s == null ? '' : s).replace(/\r\n?/g, '\n'); }
function contentHash(s) { return crypto.createHash('sha256').update(normMd(s), 'utf8').digest('hex'); }
async function weeklyDoc(cfg, nodeId, fresh) {
  const id = String(nodeId || '');
  if (!NODE_RE.test(id)) throw objErr('node 参数不合法', 'config');
  const list = await deps.weeklies(cfg, false);
  const hit = (list.items || []).filter(x => x.nodeId === id)[0];
  if (!hit) throw objErr('该文档不在双周报目录中（只允许读取目录内文档）', 'config');
  const c = DOC_CACHE[id];
  if (!fresh && c && Date.now() - c.at < DOC_TTL) return c.data;
  const payload = await deps.dwsRun(['doc', 'read', '--node', id], 60000);
  const md = normMd((payload.data || {}).markdown || payload.markdown || '');
  const cut = md.slice(0, MD_MAX);
  const data = {
    ok: true, at: new Date().toISOString(), nodeId: id, name: hit.name, url: hit.url,
    markdown: cut, truncated: md.length > MD_MAX,
    editable: md.length <= MD_MAX, contentHash: contentHash(cut)
  };
  DOC_CACHE[id] = { at: Date.now(), data: data };
  return data;
}
/* 写回前把当前正文备份到 tools/weekly_backups/（每篇留最近 KEEP_BACKUPS 份，文件 0600） */
function backupDoc(nodeId, md, name) {
  const dir = path.join(rootDir(), 'tools', 'weekly_backups');
  fs.mkdirSync(dir, { recursive: true });
  const file = nodeId + '-' + new Date().toISOString().replace(/[:.]/g, '-') + '.md';
  fs.writeFileSync(path.join(dir, file), '# ' + String(name || nodeId) + '（写回前备份）\n\n' + normMd(md), { encoding: 'utf8', mode: 0o600 });
  const keep = fs.readdirSync(dir).filter(f => f.startsWith(nodeId + '-') && f.endsWith('.md')).sort().reverse();
  for (const f of keep.slice(KEEP_BACKUPS)) { try { fs.unlinkSync(path.join(dir, f)); } catch (e) { /* 已删 */ } }
  return path.join('tools', 'weekly_backups', file);
}
/* 覆盖写回：baseHash 冲突检查（外部改动 → 409 交给页面重编）→ 备份 → overwrite → 回读校验 */
async function actWeeklySave(cfg, body) {
  const nodeId = String((body || {}).node || '');
  if (!NODE_RE.test(nodeId)) return { code: 400, obj: { ok: false, note: 'node 参数不合法' } };
  const md = normMd(body.markdown);
  if (!md.trim()) return { code: 400, obj: { ok: false, note: '正文为空，已拒绝写回（如需清空文档请直接在钉钉文档操作）' } };
  if (md.length > MD_MAX) return { code: 400, obj: { ok: false, note: '正文超过 ' + Math.round(MD_MAX / 1024) + 'KB 上限' } };
  const fresh = await deps.weeklyDoc(cfg, nodeId, true);
  if (fresh.truncated) return { code: 400, obj: { ok: false, note: '文档正文超过读取上限，页面不支持整篇覆盖写回' } };
  if (contentHash(fresh.markdown) !== String(body.baseHash || '')) {
    return { code: 409, obj: { ok: false, code: 'conflict', note: '文档已被外部修改（可能定时任务刚跑完），已刷新最新正文，请重新编辑后保存。', doc: fresh } };
  }
  const backup = backupDoc(nodeId, fresh.markdown, fresh.name);
  const tmp = path.join(os.tmpdir(), 'sa-weekly-' + process.pid + '-' + Date.now() + '.md');
  fs.writeFileSync(tmp, md, { encoding: 'utf8', mode: 0o600 });
  try {
    await deps.dwsRun(['doc', 'update', '--node', nodeId, '--mode', 'overwrite', '--yes', '--content-file', tmp], 120000);
  } finally { try { fs.unlinkSync(tmp); } catch (e) { /* 已删 */ } }
  const after = await deps.weeklyDoc(cfg, nodeId, true);
  PPL_AI_CACHE = {}; /* 正文已变，旧的 AI 插入建议作废 */
  const exact = normMd(after.markdown).trim() === md.trim();
  const loose = !exact && normMd(after.markdown).replace(/\s+/g, ' ').trim() === md.replace(/\s+/g, ' ').trim();
  return { code: 200, obj: {
    ok: true, verified: exact, normalized: loose, backup: backup, doc: after,
    note: exact ? '已写回钉钉文档并通过回读校验'
      : (loose ? '已写回；回读与提交内容仅空白差异（钉钉格式归一化），视为通过' : '已写回，但回读内容与提交不一致，请到钉钉文档人工确认（本地备份已留）')
  } };
}

/* ---------------- 本地数据文件（PPL 快照 / 客户词典 / 别名表） ---------------- */
function readJsWindow(rel, name) {
  try {
    const raw = fs.readFileSync(path.join(rootDir(), rel), 'utf8');
    const m = raw.match(new RegExp('window\\.' + name + '\\s*=\\s*([\\s\\S]+?);?\\s*$'));
    return m ? JSON.parse(m[1]) : null;
  } catch (e) { return null; }
}
function loadPplSnapshot() {
  const d = readJsWindow(path.join('data', 'ppl.js'), '__PPL__');
  if (!d || !Array.isArray(d.rows)) return null;
  return { fetchedAt: String(d.fetchedAt || ''), status: String(d.status || ''), note: String(d.note || ''), total: Number(d.total) || d.rows.length, rows: d.rows };
}
function loadLexiconSrc() {
  const ppl = loadPplSnapshot();
  const pool = config.readJson(path.join(rootDir(), 'tools', 'inbox', 'pool_records.json'));
  const cm = config.readJson(path.join(rootDir(), 'tools', 'cust_map.json'));
  return {
    ppl: ppl ? ppl.rows : [],
    pool: Array.isArray(pool) ? pool : [],
    custs: (cm && Array.isArray(cm.custs)) ? cm.custs : [],
    alias: readJsWindow(path.join('data', 'entity_alias.js'), '__ENTITY_ALIAS__') || {}
  };
}

/* ---------------- 本期日报（OA outbox 区间拉取） ---------------- */
function cleanReportText(s) {
  return String(s || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"')
    .replace(/[；;]?\s*图片：\[\]/g, '')
    .replace(/[；;]?\s*附件：\[\]/g, '')
    .replace(/[；;，,\s]+$/, '')
    .trim();
}
function dateOfStr(v) {
  const s = String(v || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const t = timeMs(v);
  return t ? today(t) : '';
}
/* 区间日报：同一天多条（重提交）留最新一条；返回按日期倒序 */
async function periodReports(cfg, period) {
  const args = ['report', 'outbox', 'list', '--cursor', '0', '--size', '50',
    '--start', period.start + 'T00:00:00+08:00', '--end', period.end + 'T23:59:59+08:00'];
  if (cfg.oa && cfg.oa.templateName) args.push('--template-name', String(cfg.oa.templateName).slice(0, 60));
  const payload = await deps.dwsRun(args, 60000);
  const rows = Array.isArray(payload.result) ? payload.result
    : Array.isArray((payload.data || {}).result) ? payload.data.result
    : Array.isArray(payload.data) ? payload.data : [];
  const byDate = new Map();
  for (const r of rows) {
    const d = dateOfStr(pick(r, ['日期', 'date', '提交时间', 'createTime']));
    if (!d || !match.withinPeriod(d, period)) continue;
    const text = cleanReportText(pick(r, ['日志内容', '内容', 'content']));
    if (!text) continue;
    const at = timeMs(pick(r, ['日期', 'date', '提交时间', 'createTime']));
    const cur = byDate.get(d);
    if (!cur || at >= cur.at) byDate.set(d, { date: d, at: at, title: String(pick(r, ['标题', 'title'])).slice(0, 80), text: text });
  }
  return Array.from(byDate.values()).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

/* ---------------- PPL 核对（本期日报 × CRM PPL） ---------------- */
async function pplReview(cfg, nodeId, fresh) {
  const list = await deps.weeklies(cfg, false);
  const id = String(nodeId || '').trim() || String(((list.items || [])[0] || {}).nodeId || '');
  const hit = (list.items || []).filter(x => x.nodeId === id)[0];
  if (!hit) throw objErr(nodeId ? '该文档不在双周报目录中（只允许目录内文档）' : '双周报目录为空', 'config');
  const period = match.parsePeriod(hit.name);
  if (!period) throw objErr('文档名不是周期格式（YYYYMMDD-YYYYMMDD），无法确定核对区间：' + hit.name, 'config');
  const key = id + '@' + period.start;
  const c = REVIEW_CACHE[key];
  if (!fresh && c && Date.now() - c.at < PPL_TTL) return c.data;
  const src = loadLexiconSrc();
  const reports = await periodReports(cfg, period);
  const lex = match.buildLexicon(src);
  const data = {
    ok: true, at: new Date().toISOString(),
    node: { nodeId: id, name: hit.name, url: hit.url },
    ppl: { fetchedAt: (loadPplSnapshot() || {}).fetchedAt || '', total: src.ppl.length, status: src.ppl.length ? 'ok' : 'missing' },
    review: match.buildReview(period, reports, src.ppl, lex),
    note: '匹配口径：本期日报（钉钉日志）× CRM PPL（商务项目）客户词典（客户池 + 简称映射 + 别名表），按报告段落归属，歧义名不猜；摘要为节选，以原文为准'
  };
  REVIEW_CACHE[key] = { at: Date.now(), data: data };
  return data;
}
/* 本机刷新鲲鹏 CRM PPL（与手动 npm run refresh 同一脚本与锁） */
async function runPplRefresh() {
  const script = path.join(rootDir(), 'scripts', 'refresh.js');
  const res = await runCmd(process.execPath, [script, '--only', 'ppl'], 330000);
  const snap = loadPplSnapshot();
  if (!res.ok) throw objErr('PPL 刷新失败：' + lastLine(res.err || res.out).slice(0, 200), 'refresh');
  if (!snap || !snap.rows.length) throw objErr('刷新脚本已跑完但 data/ppl.js 无可用数据（详见终端输出）', 'refresh');
  REVIEW_CACHE = {};
  PPL_AI_CACHE = {};
  return { fetchedAt: snap.fetchedAt, status: snap.status, total: snap.rows.length, note: 'CRM PPL 快照已更新（' + (snap.fetchedAt || '') + '），核对将按新数据重新匹配' };
}

/* ---------------- PPL AI 插入建议 ----------------
 * 输入：当前双周报正文 + 本期 PPL 核对命中（客户 / 日报节选 / CRM 项目）。
 * 红线：AI 只产建议，正文由页面人工确认后再插入并保存；客户名必须命中核对清单，
 *       section / priority / 长度全部白名单校验，非法项直接丢弃（防模型编造客户或数字）。
 * 缓存：node + 正文 contentHash（30min）；保存写回 / 刷新 CRM 后整体失效。 */
function clipText(s, n) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}
function moneyText(n) {
  const v = Number(n);
  if (!isFinite(v) || v <= 0) return '金额未填';
  return v >= 10000 ? (v / 10000).toFixed(v >= 100000 ? 0 : 1) + '万' : String(v);
}
/* 素材段（不可信数据）在此拼装；指令段取自提示词注册表，设置页可改 */
function buildPplAiBody(doc, review, hits) {
  const rv = review.review || {};
  const period = rv.period || {};
  const lines = [];
  lines.push('');
  lines.push('【一、本期双周报现有正文（markdown，可能截断）】');
  lines.push('文档名：' + String(doc.name || '') + '；周期：' + (period.start || '') + ' → ' + (period.end || ''));
  const heads = String(doc.markdown || '').split('\n')
    .filter(function (l) { return /^#{1,6}\s/.test(l); }).slice(0, 30)
    .map(function (l) { return l.trim(); });
  if (heads.length) lines.push('现有小节：' + heads.join(' / '));
  lines.push('');
  lines.push(String(doc.markdown || '').slice(0, 14000));
  lines.push('');
  lines.push('【二、本页 PPL 核对命中的客户（必须逐条给结论）】');
  hits.forEach(function (h, i) {
    lines.push((i + 1) + '. ' + h.name + (h.full && h.full !== h.name ? '（' + h.full + '）' : '')
      + ' · 本期日报 ' + h.items.length + ' 条');
    h.items.slice(0, 3).forEach(function (x) {
      lines.push('   日报 ' + x.date + '：' + clipText(x.text, 140));
    });
    h.projects.slice(0, 4).forEach(function (p) {
      lines.push('   CRM PPL：' + p.name + '｜' + (p.stage || '—') + '｜' + moneyText(p.price)
        + '｜' + (p.created || '') + ' 建档' + (p.isNew ? '（本期新建）' : ''));
    });
  });
  lines.push('');
  return lines.join('\n');
}
function buildPplAiPrompt(doc, review, hits) {
  return prompts.get('report.ppl').render({}, buildPplAiBody(doc, review, hits));
}
/* AI 回包白名单校验：客户必须命中核对清单（短名或全名），section / priority / 长度越界即丢弃 */
function sanitizePplAi(raw, hits) {
  const byName = new Map();
  hits.forEach(function (h) {
    byName.set(h.name, h);
    if (h.full && h.full !== h.name) byName.set(h.full, h);
  });
  const seen = new Set(), out = [];
  (Array.isArray(raw) ? raw : []).forEach(function (it) {
    if (!it || typeof it !== 'object' || Array.isArray(it)) return;
    const h = byName.get(String(it.name || '').trim());
    if (!h || seen.has(h.name)) return;
    const action = it.action === 'insert' ? 'insert' : 'skip';
    const pr = Number(it.priority);
    const priority = pr === 1 || pr === 2 || pr === 3 ? pr : 2;
    const reason = clipText(it.reason, 200);
    let text = String(it.text == null ? '' : it.text).replace(/\r\n?/g, '\n').trim().slice(0, 600);
    if (action === 'insert' && !text) return; /* 让插却没有正文 = 无效项 */
    const section = action === 'insert'
      ? (PPL_AI_SECTIONS.indexOf(String(it.section || '')) >= 0 ? String(it.section) : 'ppl')
      : 'none';
    if (action === 'skip') text = '';
    /* 校验通过才占位：同客户后续若给出合法结论仍可采纳（前面的无效项不吞掉它） */
    seen.add(h.name);
    out.push({ name: h.name, action: action, section: section, priority: action === 'skip' ? 3 : priority, reason: reason, text: text });
  });
  return out;
}
async function pplAi(cfg, nodeId, fresh) {
  const list = await deps.weeklies(cfg, false);
  const id = String(nodeId || '').trim() || String(((list.items || [])[0] || {}).nodeId || '');
  const hit = (list.items || []).filter(function (x) { return x.nodeId === id; })[0];
  if (!hit) throw objErr(nodeId ? '该文档不在双周报目录中（只允许分析目录内文档）' : '双周报目录为空', 'config');
  const doc = await deps.weeklyDoc(cfg, id, !!fresh);
  const review = await deps.pplReview(cfg, id, !!fresh);
  const rv = review.review || {};
  const hits = rv.hits || [];
  const base = {
    ok: true, at: new Date().toISOString(), nodeId: id, name: doc.name, url: doc.url,
    contentHash: doc.contentHash, period: rv.period || {}, items: [],
    counts: { hits: hits.length, insert: 0, skip: 0, missing: hits.length }
  };
  if (!hits.length) return Object.assign(base, { model: '', note: '本期日报按客户词典未命中任何有 CRM PPL 的客户，无需 AI 分析' });
  const key = id + '@' + doc.contentHash;
  const c = PPL_AI_CACHE[key];
  if (!fresh && c && Date.now() - c.at < PPL_AI_TTL) return c.data;
  const eng = deps.aiEngines();
  if (!eng || !eng.any) {
    return Object.assign(base, {
      ok: false, code: 'unconfigured',
      note: '未配置 AI 通道：需要 QoderCLI（bins.qodercli，随 Qoder 安装）或配置 OW_LLM_API_KEY / credctl llm-api-key'
    });
  }
  const prompt = buildPplAiPrompt(doc, review, hits);
  const pctx = persona.contextSync(hits.slice(0, 12).map(h => h.name).join(' ') + ' 双周报 PPL 整理', {});
  const r = await deps.aiJson(prompt, { temperature: 0.2, timeoutMs: 180000, context: pctx });
  if (!r || !r.ok) {
    return Object.assign(base, { ok: false, code: 'ai', note: 'AI 调用失败：' + clipText((r && r.note) || '未知错误', 260) });
  }
  const items = sanitizePplAi(r.data && r.data.items, hits);
  const insert = items.filter(function (x) { return x.action === 'insert'; }).length;
  const data = Object.assign(base, {
    model: r.model || eng.model || '', engine: r.engine || '',
    items: items,
    counts: { hits: hits.length, insert: insert, skip: items.length - insert, missing: Math.max(0, hits.length - items.length) },
    note: items.length ? '' : '模型未给出可通过校验的建议（客户名不在清单或建议正文为空）'
  });
  if (Object.keys(PPL_AI_CACHE).length >= 24) PPL_AI_CACHE = {};
  PPL_AI_CACHE[key] = { at: Date.now(), data: data };
  return data;
}

/* ---------------- 云资源环比快照（tools/inbox/fbi_metrics.json，Qoder 会话按 fbi-dashboard-extract 取数后落盘） ---------------- */
function readCloudMetrics() {
  const raw = config.readJson(path.join(rootDir(), 'tools', 'fbi_metrics.json'));
  if (!raw || !Array.isArray(raw.metrics) || !raw.metrics.length) return null;
  const num = v => (v == null || v === '' || !isFinite(Number(v))) ? null : Number(v);
  const metrics = raw.metrics.filter(m => m && m.label != null).map(m => ({
    key: String(m.key || ''), label: String(m.label).slice(0, 60), unit: String(m.unit || '').slice(0, 20),
    latest: m.latest == null ? '' : String(m.latest).slice(0, 40), latestDay: String(m.latestDay || '').slice(0, 10),
    base: m.base == null ? '' : String(m.base).slice(0, 40), baseDay: String(m.baseDay || '').slice(0, 10),
    pct: num(m.pct), note: String(m.note || '').slice(0, 120)
  }));
  if (!metrics.length) return null;
  return {
    fetchedAt: String(raw.fetchedAt || ''), by: String(raw.by || ''), dataDate: String(raw.dataDate || '').slice(0, 10),
    scope: String(raw.scope || '').slice(0, 120), verify: String(raw.verify || '').slice(0, 60),
    note: String(raw.note || '').slice(0, 200), metrics: metrics
  };
}

/* ---------------- 冷却（防页面连点触发重复生成） ---------------- */
function cooldownLeft(op, nowMs) {
  const left = (LAST[op] || 0) + COOLDOWN_MS - (nowMs || Date.now());
  return left > 0 ? left : 0;
}

/* ---------------- POST 动作（桥侧 locked 调用） ---------------- */
function errCode(e) {
  if (e.code === 'need_auth') return 401;
  if (e.code === 'config') return 400;
  if (e.code === 'no_bin' || e.code === 'no_key') return 500;
  return 502;
}
async function act(op, body) {
  try {
    /* 周报 / PPL 动作与日报配置解耦：weekly-save 只要 weekly 段，ppl-refresh 不读 daily_report.json */
    if (op === 'weekly-save') {
      const cfg = load();
      const missing = weeklyError(cfg);
      if (missing) return { code: 200, obj: { ok: false, code: 'unconfigured', note: missing } };
      return await actWeeklySave(cfg, body || {});
    }
    if (op === 'ppl-refresh') {
      const left = cooldownLeft(op);
      if (left) return { code: 429, obj: { ok: false, code: 'cooldown', remainMs: left, note: '刚刷新过，' + Math.ceil(left / 1000) + ' 秒后可再试（防重复拉取）' } };
      const r = await deps.pplRefresh();
      LAST[op] = Date.now();
      return { code: 200, obj: Object.assign({ ok: true }, r) };
    }
    /* AI 只产插入建议：显式点击触发（自由出站 LLM 调用，不放进自动刷新） */
    if (op === 'ppl-ai') {
      const cfg = load();
      const missing = weeklyError(cfg);
      if (missing) return { code: 200, obj: { ok: false, code: 'unconfigured', note: missing } };
      const req = body || {};
      const nodeId = String(req.node || '');
      if (!NODE_RE.test(nodeId)) return { code: 400, obj: { ok: false, note: 'node 参数不合法' } };
      const fresh = req.fresh === true || req.fresh === 1 || String(req.fresh || '') === '1';
      return { code: 200, obj: await deps.pplAi(cfg, nodeId, fresh) };
    }
    /* 周报提前生成：与周五 17:00 定时任务同一 RunNow 通道，不在这里重写汇总逻辑 */
    if (op === 'weekly-send') {
      const cfg = load();
      const missing = cfgError(cfg) || weeklyError(cfg);
      if (missing) return { code: 200, obj: { ok: false, code: 'unconfigured', note: missing } };
      const job = ((cfg.remote || {}).jobs || {}).weekly;
      if (!job || !TRIGGER_RE.test(String(job.trigger || ''))) return { code: 400, obj: { ok: false, note: 'daily_report.json 未配置 weekly 触发器（remote.jobs.weekly）' } };
      const left = cooldownLeft(op);
      if (left) return { code: 429, obj: { ok: false, code: 'cooldown', remainMs: left, note: '刚触发过，' + Math.ceil(left / 1000) + ' 秒后可再试（防重复生成）' } };
      const r = await deps.runNow(cfg, job.trigger);
      LAST[op] = Date.now();
      return { code: 200, obj: Object.assign({ ok: true, job: 'weekly', note: '已触发双周报生成（远端汇总本期已提交日报并写入钉钉文档空间，约 1–3 分钟；生成后右侧目录会刷新）' }, r) };
    }
    const cfg = load();
    const missing = cfgError(cfg);
    if (missing) return { code: 200, obj: { ok: false, code: 'unconfigured', note: missing } };
    const jobKey = op === 'send' ? 'submit' : op;
    const job = ((cfg.remote || {}).jobs || {})[jobKey];
    if (op === 'draft' || op === 'send') {
      if (!job || !TRIGGER_RE.test(String(job.trigger || ''))) return { code: 400, obj: { ok: false, note: 'daily_report.json 未配置 ' + jobKey + ' 触发器' } };
      const left = cooldownLeft(op);
      if (left) return { code: 429, obj: { ok: false, code: 'cooldown', remainMs: left, note: '刚触发过，' + Math.ceil(left / 1000) + ' 秒后可再试（防重复生成 / 重复提交）' } };
    }
    if (op === 'save') return await actSave(cfg, body || {});
    if (op !== 'draft' && op !== 'send') return { code: 404, obj: { ok: false, note: '未知动作 ' + op } };
    if (op === 'send') {
      /* 先查 outbox：今日已有提交 → 不触发（ECS 侧另有同样口径的去重护栏，双保险） */
      const ob = await deps.outboxToday(cfg);
      if (ob.n) {
        return { code: 409, obj: { ok: false, code: 'already', submitted: ob, note: '今日 ' + bjTime(Date.parse(ob.items[0].time)) + ' 已提交过日报（' + (ob.items[0].title || '') + '），不重复发送。' } };
      }
    }
    const r = await deps.runNow(cfg, job.trigger);
    LAST[op] = Date.now();
    return { code: 200, obj: Object.assign({ ok: true, job: jobKey, note: op === 'draft'
      ? '已触发初稿生成（远端约 1–3 分钟把当日草稿写进 AI 表格），稍后刷新本页查看'
      : '已触发日报提交（远端自带工作日判定与去重护栏，约 1–3 分钟完成；在钉钉「日志」里可看到）' }, r) };
  } catch (e) {
    return { code: errCode(e), obj: { ok: false, code: e.code || 'error', note: String(e.message || e).slice(0, 300) } };
  }
}

/* ---------------- 路由（桥里在 kb.handle 之后接线；仅 GET 走这里） ----------------
 * ctx = { m, url, u, body, send(code, obj), redact(text) } */
async function handle(ctx) {
  const { m, url, u, send } = ctx;
  if (!url.startsWith('/report/')) return false;
  const fail = e => send(errCode(e), { ok: false, code: (e && e.code) || 'error', note: ctx.redact(String((e && e.message) || e)).slice(0, 300) });
  try {
    if (m === 'GET' && url === '/report/state') {
      const cfg = load();
      const missing = cfgError(cfg);
      if (missing) { send(200, { ok: false, code: 'unconfigured', note: missing }); return true; }
      const out = { ok: true, today: today(), weekday: weekday(), dws: { ok: true, note: '' }, record: null, recordNote: '', submitted: null, submittedNote: '' };
      try {
        out.record = await deps.queryToday(cfg);
        if (!out.record) out.recordNote = '今日尚无记录（初稿每日 19:00 自动生成，也可点「立即生成初稿」）';
      } catch (e) {
        out.dws = { ok: false, code: e.code || 'error', note: String(e.message || e).slice(0, 200), fix: e.code === 'need_auth' ? '终端运行 dws auth login 完成钉钉授权' : '' };
      }
      try { out.submitted = await deps.outboxToday(cfg); }
      catch (e) { out.submittedNote = String(e.message || e).slice(0, 200); }
      send(200, out); return true;
    }
    if (m === 'GET' && url === '/report/automations') {
      const cfg = load();
      const missing = cfgError(cfg);
      if (missing) { send(200, { ok: false, code: 'unconfigured', note: missing }); return true; }
      send(200, await deps.automations(cfg, String(u.searchParams.get('fresh') || '') === '1')); return true;
    }
    if (m === 'GET' && url === '/report/weeklies') {
      const cfg = load();
      const missing = weeklyError(cfg);
      if (missing) { send(200, { ok: false, code: 'unconfigured', note: missing }); return true; }
      send(200, await deps.weeklies(cfg, String(u.searchParams.get('fresh') || '') === '1')); return true;
    }
    if (m === 'GET' && url === '/report/weekly') {
      const cfg = load();
      const missing = weeklyError(cfg);
      if (missing) { send(200, { ok: false, code: 'unconfigured', note: missing }); return true; }
      send(200, await deps.weeklyDoc(cfg, u.searchParams.get('node') || '', String(u.searchParams.get('fresh') || '') === '1')); return true;
    }
    if (m === 'GET' && url === '/report/ppl-review') {
      const cfg = load();
      const missing = weeklyError(cfg);
      if (missing) { send(200, { ok: false, code: 'unconfigured', note: missing }); return true; }
      send(200, await deps.pplReview(cfg, u.searchParams.get('node') || '', String(u.searchParams.get('fresh') || '') === '1')); return true;
    }
    if (m === 'GET' && url === '/report/cloud-metrics') {
      const d = readCloudMetrics();
      send(200, d ? Object.assign({ ok: true }, d)
        : { ok: false, code: 'empty', note: '尚无云资源环比快照（tools/inbox/fbi_metrics.json）——在 Qoder 会话用 fbi-dashboard-extract 取数落盘后自动显示' });
      return true;
    }
    return false;
  } catch (e) { fail(e); return true; }
}

/* deps 可被测试替换（不触网、不跑子进程） */
const deps = {
  dwsRun: dwsRun, queryToday: queryToday, outboxToday: outboxToday, runNow: runNow, automations: automations,
  weeklies: weeklies, weeklyDoc: weeklyDoc, pplReview: pplReview, pplRefresh: runPplRefresh,
  pplAi: pplAi, aiJson: ai.askJson, aiEngines: ai.engines
};
module.exports = {
  WRITABLE, MAX_TEXT, COOLDOWN_MS, MD_MAX, PPL_AI_TTL, load, cfgError, weeklyError, today, weekday, bjTime, cellText, recordView, sanitizeCells,
  dwsFail, parseDetail, cooldownLeft, handle, act, weeklies, weeklyDoc, rateRetry, deps,
  normMd, contentHash, cleanReportText, periodReports, pplReview, pplAi, buildPplAiPrompt, sanitizePplAi, readCloudMetrics,
  _reset() { LAST = {}; AUTO_CACHE = { at: 0, data: null }; WEEKLY_CACHE = { at: 0, data: null }; DOC_CACHE = {}; REVIEW_CACHE = {}; PPL_AI_CACHE = {}; }
};
