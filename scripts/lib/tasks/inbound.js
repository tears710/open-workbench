'use strict';
/*
 * Open Workbench · 入站任务 API 策略层（外部 Agent → OW_HOME/jobs.json）
 *
 * 队列本身见 scripts/lib/jobs.js（持久化 + 资源租约）；本模块只负责「外部能不能提」：
 *   - kind 白名单：默认取桥内已注册执行器的三类，未注册的 kind 提进来只会永远排队
 *   - 资源由 kind 推导，调用方不能自选（防止外部占住 refresh 等共享写资源）
 *   - 同 kind + ref 的活动任务去重，吸收 Agent 的重试风暴
 *   - 只暴露 agent: 前缀的任务，本机 /jobs 与页面任务不混入外部视野
 *
 * 凭据、正文都不进这里：ref 只是 ≤200 字的业务引用标签，结果结构由执行器回写。
 */
const KIND_RESOURCES = Object.freeze({
  'reply.triage.run': ['qodercli'],
  'crs.scan': ['dws'],
  'report.weekly': ['dws', 'qodercli']
});
const KINDS = Object.keys(KIND_RESOURCES);
const AGENT_PREFIX = 'agent:';
const ID_RE = /^job_[a-z0-9]{8,30}$/;
const MAX_REF = 200;

function clip(s, n) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

function agentName(v) {
  const s = String(v == null ? '' : v).replace(/[^\w.@\-\u4e00-\u9fa5]/g, '').slice(0, 28);
  return AGENT_PREFIX + (s || 'mcp');
}

function isAgentJob(j) { return !!j && String(j.by || '').indexOf(AGENT_PREFIX) === 0; }

function create(opts) {
  const o = opts || {};
  const store = o.store || null;
  const approvals = o.approvals || require('../approvals').create({ home: o.home || undefined });
  const confirmKinds = o.confirmKinds != null
    ? (typeof o.confirmKinds === 'function' ? o.confirmKinds : () => o.confirmKinds)
    : () => { const c = require('../config').load(); return (c.tasks && c.tasks.confirmKinds) || []; };

  function needConfirm(kind) {
    const list = confirmKinds() || [];
    return Array.isArray(list) && list.indexOf(kind) >= 0;
  }

  function submit(input) {
    if (!store) return { ok: false, code: 'disabled', note: '长任务队列未接线' };
    const i = input || {};
    const kind = String(i.kind == null ? '' : i.kind).trim();
    if (KINDS.indexOf(kind) < 0) {
      return { ok: false, code: 'bad_kind', note: '不在入站白名单：' + clip(kind, 40) + '（可选 ' + KINDS.join(' / ') + '）' };
    }
    const ref = i.ref == null || i.ref === '' ? null : clip(i.ref, MAX_REF) || null;
    const priority = [0, 1, 2].indexOf(i.priority) >= 0 ? i.priority : 1;
    const by = agentName(i.by);
    const dup = store.list({ limit: 100 }).filter(function (j) {
      return isAgentJob(j) && (j.state === 'queued' || j.state === 'running') &&
        j.kind === kind && (j.ref || null) === ref;
    })[0];
    if (dup) return { ok: true, job: dup, dedupe: true, note: '已有同 kind + ref 的活动任务' };
    /* 写类任务的人工确认：令牌绑 kind（签发时可再绑 ref / by），单次消费 */
    if (needConfirm(kind)) {
      const use = approvals.consume({ id: i.approval, kind: kind, ref: ref, by: by, usedBy: by });
      if (!use.ok) {
        return {
          ok: false, code: 'need_approval', reason: use.code, note: use.note,
          hint: '请操作者在终端签发：node scripts/approvals.js issue --kind ' + kind
            + (ref ? ' --ref "' + ref + '"' : '') + '，再把返回的 approval 传给 sa_task_submit'
        };
      }
    }
    const r = store.enqueue({ kind: kind, ref: ref, priority: priority, resources: KIND_RESOURCES[kind], by: by, confirm: true });
    if (!r || !r.ok) return { ok: false, code: (r && r.code) || 'enqueue_failed', note: (r && r.note) || '入队失败' };
    return { ok: true, job: r.job, dedupe: false };
  }

  function get(id) {
    if (!store) return { ok: false, code: 'disabled', note: '长任务队列未接线' };
    const s = String(id == null ? '' : id);
    if (!ID_RE.test(s)) return { ok: false, code: 'bad_id', note: '任务 id 不合法' };
    const job = store.get(s);
    if (!isAgentJob(job)) return { ok: false, code: 'not_found', note: '任务不存在' };
    return { ok: true, job: job };
  }

  function cancel(id, by) {
    if (!store) return { ok: false, code: 'disabled', note: '长任务队列未接线' };
    const s = String(id == null ? '' : id);
    if (!ID_RE.test(s)) return { ok: false, code: 'bad_id', note: '任务 id 不合法' };
    const job = store.get(s);
    if (!isAgentJob(job)) return { ok: false, code: 'not_found', note: '任务不存在' };
    const r = store.cancel(s, agentName(by));
    return r && r.ok ? { ok: true, job: r.job } : { ok: false, code: (r && r.code) || 'cancel_failed', note: (r && r.note) || '取消失败' };
  }

  function list(input) {
    if (!store) return { ok: false, code: 'disabled', note: '长任务队列未接线' };
    const i = input || {};
    const limit = Math.min(Math.max(Number(i.limit) || 20, 1), 50);
    const rows = store.list({ state: i.state, limit: 100 }).filter(isAgentJob).slice(0, limit);
    return { ok: true, jobs: rows, count: rows.length };
  }

  return { submit, get, cancel, list };
}

module.exports = { create, KINDS, KIND_RESOURCES, AGENT_PREFIX, ID_RE, agentName, isAgentJob };
