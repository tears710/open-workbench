'use strict';
/*
 * Open Workbench · CRS 自动报备编排（草稿构建 / 缺口扫描 / 宿主任务入口）
 *
 * 能力边界（用户 2026-10-28 拍板）：
 *   · 自动化到「草稿 + 人工确认提交」为止——系统自动抽字段、补 bpid/cid/uid、校验必填，
 *     人在页面上确认后入队；Qoder 宿主用合规模型调 crs_demand_mcp 执行 validate → save → submit。
 *   · 本机桥不直连 CRS（自持 token 恒 [403/1008]），所以这里没有网络调用；
 *     宿主结果经 tools/crs_jobs.js 或 POST /crs/job/result 回写。
 *   · 定时扫描只建草稿、绝不自动排队（crsAi 配置里没有自动确认开关）。
 * sfm 一单一模型：一个缺口一行草稿；同客户同模型用 fp 去重。
 */
const F = require('../../../assets/models/crs-file-model');
const CRSM = require('../../../assets/models/crs-model');
const store = require('./store');
const snap = require('./snapshots');

function cleanSourceRef(ref) {
  const r = ref && typeof ref === 'object' ? ref : {};
  return {
    replyId: String(r.replyId || '').slice(0, 32),
    gapKey: String(r.gapKey || '').slice(0, 40),
    model: String(r.model || '').slice(0, 60),
    group: String(r.group || '').slice(0, 60),
    at: String(r.at || '').slice(0, 40)
  };
}

/* 客户短名 → 全称 / 商务项目 / 已有报备单（UID 来源）。全部只读本机快照。 */
function resolveCustomer(root, input) {
  const i = input || {};
  const prof = snap.profiles(root);
  const keyIn = String(i.customerKey || '').trim();
  const nameIn = String(i.customerName || '').trim();
  let key = '';
  if (keyIn) key = prof[keyIn] ? keyIn : snap.shortOf(prof, keyIn);
  else if (nameIn) key = snap.shortOf(prof, nameIn);
  const full = (prof[key] && prof[key].pool) || nameIn || key;
  const rows = (snap.ppl(root).rows || []).filter(function (r) {
    if (!key) return false;
    const rk = snap.shortOf(prof, r.poolName || r.customerName);
    return rk === key || (full && r.customerName === full);
  });
  const pick = rows.slice().sort(function (a, b) {
    return String(b.expectedGaapStartDate || '').localeCompare(String(a.expectedGaapStartDate || ''));
  })[0] || null;
  const plans = (snap.crs(root).plans || []).filter(function (p) {
    if (full && p.customerName === full) return true;
    if (pick && String(p.bpid || '') === String(pick.projectId || '')) return true;
    return key ? snap.shortOf(prof, p.customerName) === key : false;
  }).sort(function (a, b) {
    return String(b.gmtModified || b.gmtCreate || '').localeCompare(String(a.gmtModified || a.gmtCreate || ''));
  });
  return { key: key, full: full, rows: rows, pick: pick, plan: plans[0] || null };
}

function composeForm(root, input, nowMs) {
  const i = input || {};
  const c = resolveCustomer(root, i);
  const text = String(i.text || '');
  const rule = text ? F.extract(text, nowMs) : {};
  const ai = i.crs && typeof i.crs === 'object' ? i.crs : {};
  const fields = F.mergeCrs(rule, ai);
  const explicit = i.form && typeof i.form === 'object' ? i.form : {};
  const form = F.normalizeForm(Object.assign({}, fields, {
    customerName: c.full,
    customerKey: c.key,
    bpid: c.pick ? c.pick.projectId : '',
    cid: c.pick ? c.pick.cid : '',
    uid: c.plan ? c.plan.uid : '',
    demandType: 'CRS'
  }, explicit));
  /* 场景只由结构化事实合成（规则层不抄群消息原文）；AI 块或人手填了就以填的为准 */
  if (!form.scenario) {
    const bits = [];
    if (form.reasonCategory) bits.push(form.reasonCategory);
    if (F.hasQuota(form)) bits.push('申请 ' + F.quotaText(form));
    if (form.expectedRampUpTime) bits.push('期望 ' + form.expectedRampUpTime + ' 上量');
    if (bits.length) form.scenario = F.clip(bits.join('；'), 120);
  }
  const warnings = F.warningsOf(form);
  if (c.rows.length > 1) warnings.unshift('客户有 ' + c.rows.length + ' 个商务项目，已默认取最近上量的一个，请核对 bpid');
  if (!c.pick) warnings.push('未匹配到商务项目（bpid），需手工补或让宿主按 CID 现查');
  if (!c.key) warnings.push('客户未建画像，暂按群内短名建草稿');
  return { form: form, ctx: c, warnings: warnings, gate: F.gate(form) };
}

function createDraft(root, input, opts) {
  const o = opts || {};
  const now = o.now || Date.now();
  const built = composeForm(root, input, now);
  const r = store.addDraft(built.form, {
    home: o.home, now: now, source: (input && input.source) || 'manual',
    sourceRef: cleanSourceRef(input && input.sourceRef),
    notes: (input && input.notes) || ''
  });
  if (!r.ok) return r;
  r.gate = built.gate;
  r.warnings = built.warnings;
  return r;
}

function updateDraft(id, patch, opts) {
  const r = store.updateDraft(id, patch, opts);
  if (r.ok) {
    r.gate = F.gate(r.draft.form);
    r.warnings = F.warningsOf(r.draft.form);
  }
  return r;
}

function queueDraft(id, opts) {
  return store.queueDraft(id, opts);
}

/* 定时扫描：从「群内模型诉求 − 有效报备单」的缺口建草稿。只建草稿，不排队。 */
function scan(root, opts) {
  const o = opts || {};
  const home = o.home;
  const max = Math.max(1, Math.min(Number(o.maxDrafts) || 5, 20));
  const prof = snap.profiles(root);
  const plans = snap.crs(root).plans || [];
  const keyOf = function (p) { return snap.shortOf(prof, p.customerName); };
  const todos = snap.todos(root), ops = snap.ops(root);
  const joined = CRSM.join(CRSM.demands({ todos: todos, ops: ops }), plans, keyOf);
  const taken = store.takenFps({ home: home });
  const out = { ok: true, gaps: joined.filter(function (j) { return j.gap; }).length, created: [], skipped: { no_model: 0, duplicate: 0, no_customer: 0 } };
  for (const j of joined) {
    if (out.created.length >= max) break;
    if (!j.gap) continue;
    const d = j.d || {};
    if (!d.model) { out.skipped.no_model += 1; continue; }
    if (!d.key) { out.skipped.no_customer += 1; continue; }
    const built = composeForm(root, {
      source: 'gap', customerKey: d.key, text: d.text || '', crs: { model: d.model }
    }, o.now || Date.now());
    const fp = F.fpOf(built.form);
    if (taken[fp]) { out.skipped.duplicate += 1; continue; }
    const r = createDraft(root, {
      source: 'gap', customerKey: d.key, text: d.text || '', crs: { model: d.model },
      sourceRef: { gapKey: d.key, model: d.model, group: d.group, at: d.at },
      notes: '自动扫描生成：' + (d.priority || '')
    }, { home: home, now: o.now });
    if (r.ok) {
      taken[fp] = 1;
      out.created.push({ id: r.draft.id, summary: F.summaryOf(r.draft), warnings: r.warnings });
    }
  }
  return out;
}

function view(root, opts) {
  const v = store.view(opts);
  v.scan = {
    auto: true,
    note: '定时扫描只建草稿；入队与提交必须人工确认'
  };
  return v;
}

module.exports = {
  resolveCustomer, composeForm, createDraft, updateDraft, queueDraft, scan, view,
  getDraft: store.getDraft,
  deleteDraft: store.deleteDraft,
  claim: store.claim,
  result: store.writeResult,
  fail: store.failJob,
  cancel: store.cancelJob,
  retry: store.requeueJob,
  stats: function (opts) { return store.stats(store.load(opts)); },
  file: store.file
};
