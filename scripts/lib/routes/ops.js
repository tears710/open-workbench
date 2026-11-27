'use strict';
/* 桥的只读运维路由组：指标 / 健康快照 / 日志审计。
 * 依赖全部由桥注入，路由表是「方法 + 路径 → 处理函数」，与桥内 switch 行为保持一致；
 * 这样拆分后可单独用假依赖做单测，后续其它路由组可按同样的形状逐组搬出。 */

function create(ctx) {
  const routes = {
    /* 只给聚合计数与状态，不含路径 / 用户名 / cookie 等敏感字段 */
    'GET /metrics': function () {
      const upMs = Math.max(0, ctx.now() - Date.parse(ctx.startedAt));
      let stale = null, jobs = null;
      try {
        const r = ctx.staleReport();
        stale = { enabled: !!r.enabled, halted: !!r.halted, groups: (r.groups || []).length, due: Number(r.dueCount || 0) };
      } catch (e) { /* 巡检未启动时不挡指标 */ }
      try {
        const s = ctx.jobsState();
        jobs = {
          enabled: !!s.enabled, running: !!s.running, runs: Number(s.runs || 0), fails: Number(s.fails || 0),
          queued: Number(s.queued || 0), runningJobs: Number(s.runningJobs || 0),
          done: Number(s.done || 0), failed: Number(s.failed || 0), stalled: Number(s.stalled || 0)
        };
      } catch (e) { /* 队列未启动时不挡指标 */ }
      return {
        ok: true, service: 'open-workbench-bridge', version: ctx.version,
        startedAt: ctx.startedAt, uptimeSec: Math.floor(upMs / 1000),
        busy: ctx.busy(), port: ctx.port(), auth: ctx.auth(),
        actions: ctx.actions, stale, jobs, healthSnapshot: ctx.hasHealthSnapshot()
      };
    },

    /* 统一数据目录 v1：只回元数据（存在性 / 字节 / 行数），kind 枚举与 present 过滤交给 collections 校验 */
    'GET /collections': function (u) {
      return ctx.collections({
        kind: u.searchParams.get('kind') || '',
        present: u.searchParams.get('present') === 'true'
      });
    },

    'GET /health/state': function () {
      return {
        ok: true, snapshot: ctx.healthSnapshot(), groups: ctx.healthGroups(),
        cliSpecs: ctx.cliChecks().map(c => ({ k: c.k, name: c.name, ico: c.ico, fix: c.fix, fixCmd: c.fixCmd })),
        owner: ctx.owner()
      };
    },

    'GET /logs/audit': function (u) {
      const q = u.searchParams;
      const ms = ctx.logauditState();
      return ctx.logauditView({
        home: ctx.home(), root: ctx.root,
        hours: Number(q.get('hours')) || 24,
        maxEvents: Number(q.get('events')) || 400,
        selfPid: ctx.pid,
        monitor: ms ? { enabled: ms.enabled, intervalMs: ms.intervalMs, lastRunAt: ms.lastRunAt, lastError: ms.lastError } : null,
        bridge: { pid: ctx.pid, port: ctx.port(), startedAt: ctx.startedAt, version: ctx.version }
      });
    }
  };

  function handle(o) {
    const fn = routes[o.m + ' ' + o.url];
    if (!fn) return false;
    o.send(200, fn(o.u));
    return true;
  }

  return { handle, routes };
}

module.exports = { create };
