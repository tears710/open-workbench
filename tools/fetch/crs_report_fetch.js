#!/usr/bin/env node
/*
 * Open Workbench · CRS MaaS（百炼 SFM）资源报备快照（零依赖，npm run refresh -- --only crs）
 *
 * 通道：宿主侧产出 → 本站归一。CRS 报备只有 Qoder 宿主的托管 OAuth 调得动 crs_demand_mcp
 *       （本机自持 token 一律 [403/1008] 禁止访问，2026-10-15 实测），因此原始单据由宿主侧
 *       （Qoder 定时任务 / 数字员工）产出，本脚本只做裁剪、校验与归一。
 *       口径 = crs-sfm-demand-my-tracked（本人 SA/BTE 跟进客户）。两种用法：
 *         node tools/fetch/crs_report_fetch.js --ingest <MCP 原始返回文件> […]  裁剪写 inbox 后再归一
 *         node tools/fetch/crs_report_fetch.js                                 只归一现有 inbox
 *       MCP 返回体量大（单页 10 万字符级）会被宿主截断落盘，--ingest 直接吃那个文件，
 *       避免让 Agent 逐字转写；inbox 契约见 tools/crs_reports.json.example。
 * 产物：tools/inbox/crs_reports.json（inbox，--ingest 时写）+ data/crs_reports.js（window.__CRS_REPORTS__，原子写）
 * 降级：inbox 缺失 → 非 0 退出且不写快照（refresh 标 unconfigured，页面整块隐藏）；
 *       inbox 过期（crs.staleDays，默认 3 天）或窗口内行数腰斩 → 写快照但标 degraded，保留数据可见性；
 *       行数腰斩若能由「窗口起点后移 ＋ 上游 total 已拉全」解释，只记说明、不标 degraded（见 shrinkCheck）。
 * 红线：全程只读——不保存、不提交、不撤回、不取消任何报备单；写操作只在 CRS 前端由人执行。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const MODEL = require('../../assets/models/crs-model');

const ROOT = path.join(__dirname, '..', '..');
const DATA = path.join(ROOT, 'data');
const INBOX = path.join(ROOT, 'tools', 'inbox', 'crs_reports.json');
const SCOPE_DESC = '本人作为 SA / BTE 跟进的客户所提报备单（crs-sfm-demand-my-tracked）';
/* 报备单详情页（大客户接洽平台）。{id} 由页面替换为 demandPlanId；
 * tools/lifecycle.json 的 crs.detailUrl 可覆盖，置为空字符串即关掉外链（只读看板不出链接）。 */
const DEFAULT_DETAIL_URL = 'https://crs.example.com/ro/sfmResourceApprovalDetail?demandPlanId={id}&lang=zh';
const STALE_DAYS = 3;

/* ---------------- 基础工具 ---------------- */
function nowStamp() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  const tz = -d.getTimezoneOffset(), sg = tz >= 0 ? '+' : '-', ah = p(Math.floor(Math.abs(tz) / 60)), am = p(Math.abs(tz) % 60);
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}${sg}${ah}:${am}`;
}
function atomicWrite(fp, content) {
  const tmp = fp + '.tmp';
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, fp);
}
function readJson(fp) {
  try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; }
}
function fail(code, message) {
  process.stdout.write(JSON.stringify({ ok: false, code, message }) + '\n');
  process.exit(1);
}
function num(v) { const n = Number(v); return v == null || v === '' || !isFinite(n) ? null : n; }
function clip(s, n) { const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '…' : t; }
/* epoch ms → 本地日期（上游给毫秒时间戳，页面只做日粒度展示） */
function day(ms) {
  const n = Number(ms);
  if (!isFinite(n) || n <= 0) return '';
  const d = new Date(n), p = x => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function labelOf(v) {
  if (!v || typeof v !== 'object') return '';
  return String(v.desc || v.code || '');
}

/* 个人配置（可选）：tools/lifecycle.json 的 crs 段 */
function crsConfig() {
  const lc = readJson(path.join(ROOT, 'tools', 'lifecycle.json')) || {};
  const c = lc.crs && typeof lc.crs === 'object' ? lc.crs : {};
  const tpl = typeof c.detailUrl === 'string' ? c.detailUrl.trim() : DEFAULT_DETAIL_URL;
  return {
    detailUrl: tpl,
    staleDays: Math.max(1, Math.min(num(c.staleDays) || STALE_DAYS, 90)),
    /* 腰斩护栏：inbox 行数不足上轮快照的这个比例即标 degraded（拉取降级不静默覆盖） */
    shrinkRatio: Math.max(0.1, Math.min(num(c.shrinkRatio) || 0.5, 1))
  };
}

/* ---------------- inbox 归一 ---------------- */
/* inbox 容忍三种形状：{rows:[…]} / {plans:[…]} / 顶层裸数组（宿主侧产出方口径可能微调） */
function inboxRows(inbox) {
  if (Array.isArray(inbox)) return inbox;
  if (!inbox || typeof inbox !== 'object') return [];
  for (const k of ['rows', 'plans', 'data']) if (Array.isArray(inbox[k])) return inbox[k];
  return [];
}

/* ---------------- --ingest：MCP 原始返回 → inbox 裁剪 ----------------
 * 白名单裁剪：只留页面与归一需要的字段，把单页 10 万字符级的返回压到 KB 级；
 * 部门路径 / 工号 / 审批人一类身份字段一律不进 inbox（页面不消费，落盘无益）。 */
const PLAN_KEEP = ['demandPlanId', 'demandId', 'deliveryPlanId', 'bpid', 'cid', 'customerName', 'accountId',
  'demandName', 'approvalStatus', 'approvalStatusDesc', 'approvalNodeStatus', 'deliveryStatus',
  'deliveryStatusDesc', 'gmtCreate', 'gmtModified'];
const ITEM_KEEP = ['uid', 'model', 'resourceType', 'resourceTypeDesc', 'rateLimitType', 'rpmRequestValue',
  'tpmRequestValue', 'concurrencyRequestValue', 'queueTaskNumRequestValue', 'estimatedDailyTokens',
  'reasonCategory', 'customerScenario', 'expectedRampUpTime', 'quotaStartTime', 'quotaExpireTime'];

function trimKeep(src, keys) {
  const out = {};
  for (const k of keys) if (src && src[k] !== undefined && src[k] !== null) out[k] = src[k];
  return out;
}
function trimCode(v) { return v && typeof v === 'object' ? trimKeep(v, ['code', 'desc']) : undefined; }
function trimPlan(row) {
  const p = trimKeep(row, PLAN_KEEP);
  const items = Array.isArray(row.sfmDemandItemList) ? row.sfmDemandItemList.filter(Boolean) : [];
  /* sfm 一单一模型：只留首个子单；多子单是异常单据，用 itemCount 保住线索 */
  p.sfmDemandItemList = items.slice(0, 1).map(function (it) {
    const t = trimKeep(it, ITEM_KEEP);
    const site = trimCode(it.site), region = trimCode(it.region);
    if (site) t.site = site;
    if (region) t.region = region;
    return t;
  });
  if (items.length > 1) p.itemCount = items.length;
  return p;
}

/* MCP 返回包络：{traceId, data:{data:[…], total, pageNum, pageSize}, code, success, message}；
 * 也容忍顶层裸数组与 {rows:[…]}（宿主侧产出方口径可能微调） */
function envelopeRows(payload) {
  let v = payload;
  for (let i = 0; i < 4 && v && typeof v === 'object'; i += 1) {
    if (Array.isArray(v)) return { rows: v, total: null };
    if (Array.isArray(v.data)) return { rows: v.data, total: num(v.total) };
    v = v.data;
  }
  if (Array.isArray(v)) return { rows: v, total: null };
  if (Array.isArray(payload && payload.rows)) return { rows: payload.rows, total: num(payload.total) };
  return { rows: [], total: null };
}
function startDay(days) {
  const d = new Date(Date.now() - days * 86400000), p = x => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
/* 多份返回可合并（分页拉取时逐页落盘），按 demandPlanId 去重；outPath 仅供测试指向临时目录。
 * 失败一律抛带 code 的 Error（由 main 转成退出码），便于测试断言而不杀进程。 */
function ingest(files, days, outPath) {
  const seen = new Set(), rows = [];
  let total = null;
  for (const fp of files) {
    if (!fs.existsSync(fp)) throw Object.assign(new Error('找不到 MCP 返回文件：' + fp), { code: 'ingest_missing' });
    let payload;
    try { payload = JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) {
      throw Object.assign(new Error(path.basename(fp) + ' 不是合法 JSON：' + String(e.message || e).split('\n')[0]), { code: 'ingest_parse' });
    }
    if (payload && (payload.success === false || (payload.code != null && payload.code !== 0))) {
      throw Object.assign(new Error('上游返回失败：' + String(payload.message || payload.code)), { code: 'ingest_upstream' });
    }
    const got = envelopeRows(payload);
    if (got.total != null) total = Math.max(total || 0, got.total);
    for (const row of got.rows) {
      const t = trimPlan(row || {});
      if (t.demandPlanId == null || seen.has(String(t.demandPlanId))) continue;
      seen.add(String(t.demandPlanId));
      rows.push(t);
    }
  }
  if (!rows.length) throw Object.assign(new Error('MCP 返回里没有报备单行（data 数组为空或结构不符契约）'), { code: 'ingest_empty' });
  const inbox = {
    fetchedAt: nowStamp(),
    scope: 'tracked',
    window: { days: days, start: startDay(days) },
    total: total == null ? rows.length : total,
    source: 'Qoder 宿主 · crs_demand_mcp crs-sfm-demand-my-tracked（--ingest 白名单裁剪）',
    rows: rows
  };
  fs.mkdirSync(path.dirname(outPath || INBOX), { recursive: true });
  atomicWrite(outPath || INBOX, JSON.stringify(inbox, null, 1) + '\n');
  return inbox;
}

/* 一张报备单 → 一行精简记录。sfm 一单一模型，多子单只取首个并记 itemCount（异常单据可见但不猜）。 */
function normPlan(row) {
  const r = row && typeof row === 'object' ? row : {};
  const items = Array.isArray(r.sfmDemandItemList) ? r.sfmDemandItemList.filter(Boolean) : [];
  const it = items[0] || {};
  return {
    demandPlanId: num(r.demandPlanId),
    deliveryPlanId: String(r.deliveryPlanId || ''),
    demandId: num(r.demandId),
    bpid: r.bpid == null ? '' : String(r.bpid),
    cid: r.cid == null ? '' : String(r.cid),
    uid: String(it.uid || r.accountId || ''),
    customerName: String(r.customerName || ''),
    demandName: clip(r.demandName, 160),
    model: String(it.model || ''),
    resourceType: String(it.resourceType || ''),
    resourceTypeDesc: String(it.resourceTypeDesc || ''),
    region: labelOf(it.region),
    site: labelOf(it.site),
    rateLimitType: String(it.rateLimitType || ''),
    rpm: num(it.rpmRequestValue),
    tpm: num(it.tpmRequestValue),
    concurrency: num(it.concurrencyRequestValue),
    queueTask: num(it.queueTaskNumRequestValue),
    dailyTokens: num(it.estimatedDailyTokens),
    reasonCategory: String(it.reasonCategory || ''),
    scenario: clip(it.customerScenario, 120),
    rampUpAt: day(it.expectedRampUpTime) || day(it.quotaStartTime),
    quotaExpireAt: day(it.quotaExpireTime),
    approvalStatus: String(r.approvalStatus || ''),
    approvalStatusDesc: String(r.approvalStatusDesc || ''),
    approvalNodeStatus: String(r.approvalNodeStatus || ''),
    deliveryStatus: String(r.deliveryStatus || ''),
    deliveryStatusDesc: String(r.deliveryStatusDesc || ''),
    itemCount: num(r.itemCount) || items.length,
    gmtCreate: String(r.gmtCreate || ''),
    gmtModified: String(r.gmtModified || '')
  };
}

/* 状态归桶口径在 assets/models/crs-model.js（与页面共用一份，避免两边各拼一套 approvalStatus / deliveryStatus） */
function stateOf(p) { return MODEL.stateOf(p); }

/* 去重（分页边界可能重叠）+ 按最近变更倒序：页面首屏即最新动向 */
function buildPlans(rows) {
  const seen = new Set(), out = [];
  for (const row of rows || []) {
    const p = normPlan(row);
    if (p.demandPlanId == null) continue;
    const k = String(p.demandPlanId);
    if (seen.has(k)) continue;
    seen.add(k);
    p.state = stateOf(p);
    out.push(p);
  }
  out.sort((a, b) => String(b.gmtModified || b.gmtCreate).localeCompare(String(a.gmtModified || a.gmtCreate)));
  return out;
}

/* inbox 新鲜度：fetchedAt 缺失按「未知」处理（不算新鲜，也不判过期） */
function inboxAgeDays(inbox) {
  const at = Date.parse(String((inbox && inbox.fetchedAt) || ''));
  if (!isFinite(at)) return null;
  return (Date.now() - at) / 86400000;
}

function buildSnapshot(plans, meta) {
  return {
    fetchedAt: nowStamp(),
    status: meta.status,
    note: meta.note || '',
    source: meta.source || 'tools/inbox/crs_reports.json（宿主侧产出）→ tools/fetch/crs_report_fetch.js',
    scope: 'tracked',
    scopeDesc: SCOPE_DESC,
    window: meta.window || null,
    inboxFetchedAt: meta.inboxFetchedAt || '',
    inboxAgeDays: meta.inboxAgeDays == null ? null : Math.round(meta.inboxAgeDays * 10) / 10,
    total: meta.total == null ? plans.length : meta.total,
    count: plans.length,
    linkTemplate: meta.linkTemplate || '',
    plans
  };
}

/* 上一轮快照：只取行数与窗口起点（腰斩护栏要判断「窗口右移导致的自然淘汰」） */
function prevSnapshot() {
  const fp = path.join(DATA, 'crs_reports.js');
  try {
    const m = /window\.__CRS_REPORTS__\s*=\s*(\{[\s\S]*\});?\s*$/.exec(fs.readFileSync(fp, 'utf8'));
    const d = m ? JSON.parse(m[1]) : null;
    if (!d || !Array.isArray(d.plans)) return null;
    return { count: d.plans.length, windowStart: d.window && d.window.start ? String(d.window.start) : '' };
  } catch (e) { return null; }
}

/* 腰斩护栏：60 天滚动窗口每右移一天就淘汰一天的旧单，两次拉取间隔久时行数减半是正常现象。
 * 只有「窗口起点没后移」或「上游 total 没拉全」的锐减才判降级；信息不足时保守标 degraded（宁误报不漏报）。 */
function shrinkCheck(plansLen, cfg, prev, inbox) {
  if (!prev || !(prev.count > 0) || plansLen >= prev.count * cfg.shrinkRatio) return null;
  const pct = Math.round(cfg.shrinkRatio * 100);
  const win = inbox && inbox.window && inbox.window.start ? String(inbox.window.start) : '';
  const total = inbox && inbox.total != null ? num(inbox.total) : null;
  if (prev.windowStart && win && win > prev.windowStart && total != null && total <= plansLen) {
    return {
      status: 'ok',
      note: '行数较上轮少（' + plansLen + ' < ' + prev.count + '）：窗口起点 ' + prev.windowStart + ' → ' + win
        + '，上游 total ' + total + ' 已拉全，按窗口右移解释'
    };
  }
  return { status: 'degraded', note: '行数腰斩（' + plansLen + ' < 上轮 ' + prev.count + ' 的 ' + pct + '%），疑似上游降级' };
}

/* ---------------- 主流程 ---------------- */
function parseArgv(argv) {
  const opt = { files: [], days: 60 };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--ingest') {
      while (i + 1 < argv.length && argv[i + 1].indexOf('--') !== 0) { opt.files.push(argv[i + 1]); i += 1; }
    } else if (a === '--days') {
      const n = num(argv[i + 1]);
      if (n) { opt.days = Math.max(1, Math.min(Math.round(n), 365)); i += 1; }
    }
  }
  return opt;
}

function main(opt) {
  if (opt.files.length) {
    let inbox;
    try {
      inbox = ingest(opt.files, opt.days);
    } catch (e) {
      fail(e.code || 'ingest_error', String((e && e.message) || e).split('\n')[0]);
    }
    process.stderr.write('inbox 已写：tools/inbox/crs_reports.json · ' + inbox.rows.length + ' 单（窗口 ' + inbox.window.days + ' 天，上游 total ' + inbox.total + '）\n');
  }
  if (!fs.existsSync(INBOX)) {
    fail('unconfigured', '缺少 inbox tools/inbox/crs_reports.json —— 报备单只能由 Qoder 宿主调 crs_demand_mcp 产出'
      + '（本机自持 token 被 CRS 拒 403）；产出方式见 tools/prompts/qoderwake_crs_sync_prompt.txt');
  }
  const inbox = readJson(INBOX);
  if (!inbox) fail('invalid_inbox', 'tools/inbox/crs_reports.json 不是合法 JSON，保留旧快照');
  const cfg = crsConfig();
  const rows = inboxRows(inbox);
  if (!rows.length) fail('empty_inbox', 'inbox 无报备单行（rows/plans/data 均空），保留旧快照');
  const plans = buildPlans(rows);
  if (!plans.length) fail('shape', 'inbox 行缺 demandPlanId，结构不符契约，保留旧快照');

  const age = inboxAgeDays(inbox);
  const notes = [];
  let status = 'ok';
  if (age == null) notes.push('inbox 未标 fetchedAt，新鲜度未知');
  else if (age > cfg.staleDays) { status = 'degraded'; notes.push('inbox 已 ' + age.toFixed(1) + ' 天未更新（阈值 ' + cfg.staleDays + ' 天）'); }
  const prev = prevSnapshot();
  const shrink = shrinkCheck(plans.length, cfg, prev, inbox);
  if (shrink) {
    if (shrink.status === 'degraded') status = 'degraded';
    notes.push(shrink.note);
  }
  if (inbox.total != null && num(inbox.total) > plans.length) {
    notes.push('窗口内上游共 ' + inbox.total + ' 单，inbox 落盘 ' + plans.length + ' 单');
  }

  const snap = buildSnapshot(plans, {
    status,
    note: notes.join('；'),
    source: inbox.source || '',
    window: inbox.window || null,
    inboxFetchedAt: String(inbox.fetchedAt || ''),
    inboxAgeDays: age,
    total: num(inbox.total),
    linkTemplate: cfg.detailUrl
  });
  fs.mkdirSync(DATA, { recursive: true });
  atomicWrite(path.join(DATA, 'crs_reports.js'),
    '// Open Workbench · CRS MaaS 资源报备快照（npm run refresh -- --only crs 生成；只读，无凭据）\nwindow.__CRS_REPORTS__ = '
    + JSON.stringify(snap) + ';\n');

  /* 在途 = 未终结（草稿 / 审批中 / 已通过待交付 / 交付中）：页面据此排优先级 */
  const countOf = function (st) { return plans.filter(p => p.state === st).length; };
  process.stdout.write(JSON.stringify({
    ok: true, code: 'crs_reports_ok', status, count: plans.length, total: snap.total,
    open: plans.filter(p => MODEL.OPEN.indexOf(p.state) >= 0).length,
    draft: countOf('draft'), approving: countOf('approving'), delivered: countOf('delivered'),
    customers: new Set(plans.map(p => p.customerName).filter(Boolean)).size,
    models: new Set(plans.map(p => p.model).filter(Boolean)).size,
    inboxAgeDays: snap.inboxAgeDays, note: snap.note
  }) + '\n');
}

if (require.main === module) {
  try { main(parseArgv(process.argv.slice(2))); } catch (e) { fail('unexpected', String((e && e.message) || e).split('\n')[0]); }
}

module.exports = {
  inboxRows, normPlan, buildPlans, buildSnapshot, inboxAgeDays, envelopeRows, trimPlan, startDay,
  ingest, parseArgv, stateOf, day, crsConfig, shrinkCheck, prevSnapshot,
  DEFAULT_DETAIL_URL, SCOPE_DESC, INBOX, PLAN_KEEP, ITEM_KEEP
};
