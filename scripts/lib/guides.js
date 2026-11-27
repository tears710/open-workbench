'use strict';
/* Open Workbench · 指引执行器（bridge /guide/* 路由的后端分发）
 *
 * check 步：bin / dwsSession / file / cap / aitable-verify → {ok, state:'ok'|'fail', detail}
 * action 步：terminal（不执行，返回命令供页面展示）/ aitable-provision（需 body.confirm===true）/ refresh（经桥注入的 actRefresh）
 * 指引定义唯一来源：assets/models/guides-model.js（UMD，前后端共用）。
 */
const fs = require('fs');
const path = require('path');
const config = require('./config');
const provision = require('./aitable_provision');
const GUIDES = require('../../assets/models/guides-model');

function guideOf(id) { return GUIDES.guideOf(String(id || '').slice(0, 60)); }
function stepOf(g, stepId) { return g ? (g.steps || []).filter(s => s.id === stepId)[0] || null : null; }

function dwsSessionOk(cfg) {
  const r = provision.resolveDws(cfg);
  if (!r.exists) return { ok: false, detail: 'dws CLI 不存在：' + (r.resolved || 'dws') };
  try {
    const run = provision.makeRun(r.resolved);
    const p = run(['auth', 'status']);
    const d = (p && (p.data || p)) || {};
    const ok = d.authenticated === true || d.authenticated === 'true';
    return ok
      ? { ok: true, detail: '已授权' + (d.corp_name ? ' · ' + d.corp_name : '') + (d.user_name ? ' / ' + d.user_name : '') }
      : { ok: false, detail: '授权未完成或已过期：终端执行 dws auth login' };
  } catch (e) {
    return { ok: false, detail: String(e.message || e).slice(0, 200) };
  }
}

/* deps: { capsView } —— cap 检测需要实时能力判定（桥侧注入，测试可桩） */
function checkStep(guideId, stepId, deps) {
  const g = guideOf(guideId);
  if (!g) return { code: 404, obj: { ok: false, note: '未知指引：' + guideId } };
  const s = stepOf(g, stepId);
  if (!s || s.kind !== 'check') return { code: 404, obj: { ok: false, note: '指引「' + guideId + '」无检测步：' + stepId } };
  const c = s.check || {};
  const cfg = config.load();
  let r;
  if (c.type === 'bin') {
    const b = config.resolveBin(((cfg.bins || {})[c.name]) || config.defaults().bins[c.name] || c.name);
    r = b.exists ? { ok: true, detail: b.resolved } : { ok: false, detail: '未找到可执行文件：' + (b.resolved || c.name) };
  } else if (c.type === 'dwsSession') {
    r = dwsSessionOk(cfg);
  } else if (c.type === 'file') {
    const fp = String(c.path || '').startsWith('~') ? config.expand(c.path) : path.join(config.ROOT, String(c.path || ''));
    if (!fs.existsSync(fp)) r = { ok: false, detail: '文件不存在：' + c.path };
    else if (c.dot) {
      const j = config.readJson(fp) || {};
      const v = String(c.dot).split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), j);
      r = v ? { ok: true, detail: c.path + ' · ' + c.dot + ' 已配置' } : { ok: false, detail: c.path + ' 里 ' + c.dot + ' 为空' };
    } else r = { ok: true, detail: c.path + ' 存在' };
  } else if (c.type === 'cap') {
    const v = deps && deps.capsView ? deps.capsView() : null;
    const st = v && v.caps && v.caps[c.id] ? v.caps[c.id].state : 'unconfigured';
    r = st === 'ok' ? { ok: true, detail: '能力已就绪' } : { ok: false, detail: '能力未就绪（' + st + '），缺项见设置页 · 能力' };
  } else if (c.type === 'aitable-verify') {
    const results = (c.schemas || []).map(id => {
      const v = provision.verify(id, { cfg });
      return { id, ok: v.ok, note: v.note };
    });
    const bad = results.filter(x => !x.ok);
    r = bad.length
      ? { ok: false, detail: bad.map(x => x.id + '：' + x.note).join('；').slice(0, 300), results }
      : { ok: true, detail: '全部校验通过', results };
  } else {
    r = { ok: false, detail: '未知检测类型 ' + c.type };
  }
  return { code: 200, obj: { ok: true, guide: g.id, step: s.id, state: r.ok ? 'ok' : 'fail', detail: r.detail, results: r.results } };
}

/* deps: { capsView, actRefresh } */
async function actStep(guideId, stepId, body, deps) {
  const g = guideOf(guideId);
  if (!g) return { code: 404, obj: { ok: false, note: '未知指引：' + guideId } };
  const s = stepOf(g, stepId);
  if (!s || s.kind !== 'action') return { code: 404, obj: { ok: false, note: '指引「' + guideId + '」无动作步：' + stepId } };
  const a = s.action || {};
  if (a.type === 'terminal') {
    return { code: 200, obj: { ok: true, terminal: true, cmd: a.cmd, note: '请在本机终端执行后回来点「重新检测」' } };
  }
  if (a.type === 'aitable-provision') {
    if (s.needConfirm && !(body && body.confirm === true)) {
      return { code: 400, obj: { ok: false, needConfirm: true, note: '需要二次确认', confirm: s.confirm || '' } };
    }
    /* deps.provisionOpts：测试注入假 dws run / cfg；生产为空（真实 dws + 生效配置） */
    const r = provision.provision(a.schemas || [], (deps && deps.provisionOpts) || {});
    return { code: r.ok ? 200 : 502, obj: Object.assign({ ok: r.ok === true }, r) };
  }
  if (a.type === 'refresh') {
    if (!deps || typeof deps.actRefresh !== 'function') return { code: 500, obj: { ok: false, note: '桥未注入刷新能力' } };
    return deps.actRefresh(a.group || null);
  }
  return { code: 400, obj: { ok: false, note: '未知动作类型 ' + a.type } };
}

function defs() {
  return { ok: true, guides: GUIDES.guides.map(g => ({ id: g.id, t: g.t, d: g.d, kind: g.kind, steps: g.steps.length })) };
}

module.exports = { defs, checkStep, actStep, guideOf };
