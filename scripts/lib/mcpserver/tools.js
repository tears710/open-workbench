'use strict';
/*
 * Open Workbench · MCP 服务工具目录（只读面 + 白名单任务面）
 *
 * live 工具由 livegw.schema().entries 运行时生成——registry 是单一事实源，新增数据面
 * 自动进目录（e2e 反向断言防漂移）；快照/KB/报告/元信息为手写静态工具。
 * kb/report/notify 经 ctx 合成调其既有 handle()（零模块改动）。
 * 任务面（scope: task）只开放 scripts/lib/tasks/inbound 的白名单 kind，
 * sync/凭据/auth/用户/连接器管理/任意写操作一律不进目录。
 *
 * 出站纪律：所有 note/错误串过 redact()；text ≤512KB，超限提示用 path 取子树。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const config = require('../config');
const userspace = require('../userspace');
const TASKS = require('../tasks/inbound');
const ROUTER = require('../router');
const COLLECTIONS = require('../collections');
const { SCOPES } = require('./keys');

const MAX_TEXT = 512 * 1024;
const EVAL_TIMEOUT_MS = 1000;
/* 可读快照：userspace.SNAPSHOT_FILES 的 .js 项 + EXTRA_FILES 的 .js 项（campaign/dingtalk-today）
 * + 桥内监控物化的日志审计快照（机器本地派生数据，直挂白名单；不入 userspace.EXTRA_FILES
 * ——那仓名单参与用户 profile 的归档/恢复/移除面，机器日志不该跟着 profile 走） */
const SNAP_JS = userspace.SNAPSHOT_FILES.map(x => x[0])
  .concat(userspace.EXTRA_FILES)
  .concat([path.join('data', 'logaudit.js')])
  .filter(fp => fp.endsWith('.js'));
/* 求值缓存：rel:mtimeMs → {globals}，文件变了自然换键 */
const SNAP_CACHE = new Map();
const SNAP_CACHE_CAP = 16;

function textResult(obj, isError) {
  let text;
  if (typeof obj === 'string') text = obj;
  else { try { text = JSON.stringify(obj); } catch (e) { text = String(obj); } }
  return {
    content: [{ type: 'text', text: text == null ? '' : String(text).slice(0, MAX_TEXT) }],
    isError: isError === true ? true : undefined
  };
}
/* 512KB 预算：整包超限时引导用 path 参数取子树，而不是硬截断 JSON */
function sized(obj) {
  const text = JSON.stringify(obj);
  if (text.length > MAX_TEXT) {
    return textResult({ ok: false, note: '结果超过 512KB，请用 path 参数点取子树（如 path="data.items"）' }, true);
  }
  return textResult(obj, false);
}

/* ---------------- 快照读取（vm 沙箱求值 data/*.js） ---------------- */
function evalSnapshot(root, rel) {
  const fp = path.join(root, rel);
  let st;
  try { st = fs.statSync(fp); } catch (e) { return { error: '文件不存在：' + rel + '（sa_snapshot_list 查看缺失项）' }; }
  if (st.size > 4 * 1024 * 1024) return { error: '文件超过 4MB，拒绝求值' };
  const key = rel + ':' + st.mtimeMs;
  let hit = SNAP_CACHE.get(key);
  if (!hit) {
    let src;
    try { src = fs.readFileSync(fp, 'utf8'); } catch (e) { return { error: '读取失败：' + String(e.message || e).slice(0, 120) }; }
    const sandbox = { window: {} };
    try {
      /* 只 eval 自产快照；context 无 require/process，1s 超时防死循环 */
      vm.runInContext(src, vm.createContext(sandbox), { timeout: EVAL_TIMEOUT_MS, filename: rel });
    } catch (e) { return { error: '求值失败：' + String(e.message || e).slice(0, 120) }; }
    const globals = {};
    for (const k of Object.keys(sandbox.window)) if (/^__/.test(k)) globals[k] = sandbox.window[k];
    hit = { globals };
    SNAP_CACHE.set(key, hit);
    while (SNAP_CACHE.size > SNAP_CACHE_CAP) SNAP_CACHE.delete(SNAP_CACHE.keys().next().value);
  }
  return { hit, mtime: new Date(st.mtimeMs).toISOString() };
}
function pickPath(value, dotPath) {
  const segs = String(dotPath || '').split('.').filter(Boolean);
  if (!segs.length) return { error: 'path 为空' };
  if (segs.length > 8) return { error: 'path 最多 8 段' };
  let cur = value;
  for (const s of segs) {
    if (!/^[\w-]{1,64}$/.test(s)) return { error: 'path 段不合法：' + s.slice(0, 32) };
    if (cur == null || typeof cur !== 'object') return { error: 'path 越界：' + s };
    if (!Object.prototype.hasOwnProperty.call(cur, s)) return { error: 'path 不存在：' + s };
    cur = cur[s];
  }
  return { value: cur === undefined ? null : cur };
}

/* ---------------- live 工具（registry 运行时生成） ---------------- */
function argSchema(args) {
  const properties = {};
  const required = [];
  for (const a of args || []) {
    const p = { type: a.type === 'number' ? 'number' : 'string' };
    if (a.desc) p.description = String(a.desc).slice(0, 120);
    if (a.max != null) { if (p.type === 'number') p.maximum = a.max; else p.maxLength = a.max; }
    if (a.min != null && p.type === 'number') p.minimum = a.min;
    if (a.pattern) p.pattern = String(a.pattern);
    if (a.def !== undefined && a.def !== null && a.def !== '') p.default = a.def;
    properties[a.name] = p;
    if (a.required) required.push(a.name);
  }
  properties.force = { type: 'boolean', description: 'true 时跳过缓存强制刷新（默认走缓存/回源）' };
  const s = { type: 'object', properties };
  if (required.length) s.required = required;
  return s;
}

function buildTools(deps) {
  const tools = [];

  /* ctx 合成（复用 kb/report/notify 既有 handle，redact 随 deps 注入） */
  function routeGet(mod, pathname, query) {
    const u = new URL('http://127.0.0.1' + pathname + (query ? '?' + query : ''));
    let res = null;
    const ctx = {
      m: 'GET', url: u.pathname, u, body: {},
      send: (code, obj) => { if (!res) res = { code, obj }; },
      redact: deps.redact
    };
    return Promise.resolve(mod.handle(ctx)).then(() => res || { code: 502, obj: { ok: false, note: '路由未应答' } });
  }

  /* —— live：每数据面一个工具 —— */
  const schema = deps.livegw.schema();
  for (const entry of schema.entries) {
    const id = entry.id;
    tools.push({
      name: 'sa_live_' + id.replace(/\./g, '_'),
      scope: 'live',
      description: String(entry.title || id) + '（live 数据面 ' + id + '，缓存 ' + Math.round((entry.ttlMs || 0) / 60000) + ' 分钟）',
      inputSchema: argSchema(entry.args),
      run: async (args) => {
        const a = args && typeof args === 'object' ? args : {};
        const rest = Object.assign({}, a);
        delete rest.force;
        const r = await deps.livegw.handle(id, rest, { cfg: deps.cfg(), force: a.force === true });
        const obj = r && r.obj ? r.obj : { ok: false, note: '无应答' };
        const note = typeof obj.note === 'string' ? deps.redact(obj.note) : obj.note;
        return textResult(Object.assign({}, obj, { note }), r.code !== 200 || obj.ok === false);
      }
    });
  }

  /* —— 快照 —— */
  tools.push({
    name: 'sa_snapshot_list',
    scope: 'snapshot',
    description: '列出全部静态快照文件（mtime / 字节 / 缺失标注），供 sa_snapshot_read 选择',
    inputSchema: { type: 'object', properties: {} },
    run: async () => {
      const rows = SNAP_JS.map(rel => {
        try {
          const st = fs.statSync(path.join(deps.root, rel));
          return { file: rel, mtime: new Date(st.mtimeMs).toISOString(), bytes: st.size };
        } catch (e) { return { file: rel, missing: true }; }
      });
      return textResult({ ok: true, files: rows, note: '缺失 = 未生成该快照' });
    }
  });
  tools.push({
    name: 'sa_collections',
    scope: 'snapshot',
    description: '统一数据目录 v1：核心快照 / CSV-JSON 连接器 / IM 待办 / 插件数据集（文件、行数、就位、schema 指针与插件签名来源，不含行内容）',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: COLLECTIONS.KINDS.slice(), description: '只看某一类（可选）' },
        present: { type: 'boolean', description: 'true 时只返回已就位的文件' }
      }
    },
    run: async (args) => {
      const home = deps.home || config.paths().home;
      const r = COLLECTIONS.list(Object.assign({ root: deps.root, home: home }, args || {}));
      return textResult(r, r.ok === false);
    }
  });
  tools.push({
    name: 'sa_snapshot_read',
    scope: 'snapshot',
    description: '读取指定快照文件（vm 沙箱求值 data/*.js 的 window.__X__）；path 点路径可取子树',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', enum: SNAP_JS.slice(), description: '快照相对路径' },
        path: { type: 'string', description: '点路径取子树（≤8 段，如 "user.openId"），大结果必用' }
      },
      required: ['file']
    },
    run: async (args) => {
      const file = String((args && args.file) || '');
      if (SNAP_JS.indexOf(file) < 0) {
        return textResult({ ok: false, note: '未知快照文件：' + file.slice(0, 60) + '，可用 sa_snapshot_list 查看' }, true);
      }
      const r = evalSnapshot(deps.root, file);
      if (r.error) return textResult({ ok: false, file, note: r.error }, true);
      const names = Object.keys(r.hit.globals);
      const value = names.length === 1 ? r.hit.globals[names[0]] : r.hit.globals;
      const base = { ok: true, file: r.file, mtime: r.mtime, globals: names };
      const p = args && args.path != null ? pickPath(value, String(args.path)) : null;
      if (p && p.error) return textResult(Object.assign({}, base, { ok: false, path: String(args.path), note: p.error }), true);
      if (p) return sized(Object.assign({}, base, { path: String(args.path), data: p.value }));
      return sized(Object.assign({}, base, { data: value === undefined ? null : value }));
    }
  });

  /* —— KB（ctx 合成） —— */
  const q = v => encodeURIComponent(String(v == null ? '' : v));
  tools.push({
    name: 'sa_kb_search',
    scope: 'kb',
    description: '跨已配置知识库源联邦检索（标题/正文命中片段）',
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string', description: '关键词（1-200 字）', minLength: 1, maxLength: 200 },
        sources: { type: 'array', items: { type: 'string' }, description: '限定源 id 列表（可选，sa_kb_sources 查看）' }
      },
      required: ['q']
    },
    run: async (args) => {
      const kw = String((args && args.q) || '').trim();
      const srcs = args && Array.isArray(args.sources) ? args.sources.map(x => String(x)).join(',') : '';
      const r = await routeGet(deps.kb, '/kb/search', 'q=' + q(kw) + (srcs ? '&sources=' + q(srcs) : ''));
      return textResult(r.obj, r.code !== 200 || r.obj.ok === false);
    }
  });
  tools.push({
    name: 'sa_kb_read',
    scope: 'kb',
    description: '读取知识库文档全文（按源 + 文档 id）',
    inputSchema: {
      type: 'object',
      properties: {
        source: { type: 'string', description: '知识库源 id（sa_kb_sources 查看）' },
        id: { type: 'string', description: '文档 id（sa_kb_search 命中项）' }
      },
      required: ['source', 'id']
    },
    run: async (args) => {
      const r = await routeGet(deps.kb, '/kb/read', 'source=' + q(args && args.source) + '&id=' + q(args && args.id));
      return textResult(r.obj, r.code !== 200 || r.obj.ok === false);
    }
  });
  tools.push({
    name: 'sa_kb_list',
    scope: 'kb',
    description: '列出知识库源内的节点/空间目录',
    inputSchema: {
      type: 'object',
      properties: {
        source: { type: 'string', description: '知识库源 id' },
        space: { type: 'string', description: '空间 id（部分源需要）' },
        parent: { type: 'string', description: '父节点 id（可选，逐层下钻）' }
      },
      required: ['source']
    },
    run: async (args) => {
      const a = args || {};
      let query = 'source=' + q(a.source);
      if (a.space != null && a.space !== '') query += '&space=' + q(a.space);
      if (a.parent != null && a.parent !== '') query += '&parent=' + q(a.parent);
      const r = await routeGet(deps.kb, '/kb/list', query);
      return textResult(r.obj, r.code !== 200 || r.obj.ok === false);
    }
  });
  tools.push({
    name: 'sa_kb_sources',
    scope: 'kb',
    description: '列出已配置的知识库源与可用性',
    inputSchema: { type: 'object', properties: {} },
    run: async () => {
      const r = await routeGet(deps.kb, '/kb/sources', '');
      return textResult(r.obj, r.code !== 200 || r.obj.ok === false);
    }
  });

  /* —— 日周报 / 通知（ctx 合成） —— */
  tools.push({
    name: 'sa_report_state',
    scope: 'report',
    description: '日周报通道状态（配置 / 最近产出）',
    inputSchema: { type: 'object', properties: {} },
    run: async () => {
      const r = await routeGet(deps.report, '/report/state', '');
      return textResult(r.obj, r.code !== 200 || r.obj.ok === false);
    }
  });
  tools.push({
    name: 'sa_report_weeklies',
    scope: 'report',
    description: '周报列表（节点 / 更新时间 / 链接）',
    inputSchema: { type: 'object', properties: {} },
    run: async () => {
      const r = await routeGet(deps.report, '/report/weeklies', '');
      return textResult(r.obj, r.code !== 200 || r.obj.ok === false);
    }
  });
  tools.push({
    name: 'sa_report_weekly',
    scope: 'report',
    description: '读取单篇周报全文（按 nodeId）',
    inputSchema: {
      type: 'object',
      properties: { node: { type: 'string', description: '周报 nodeId（sa_report_weeklies 命中项）' } },
      required: ['node']
    },
    run: async (args) => {
      const r = await routeGet(deps.report, '/report/weekly', 'node=' + q(args && args.node));
      return textResult(r.obj, r.code !== 200 || r.obj.ok === false);
    }
  });
  tools.push({
    name: 'sa_notify_state',
    scope: 'report',
    description: '通知通道状态',
    inputSchema: { type: 'object', properties: {} },
    run: async () => {
      const r = await routeGet(deps.notify, '/notify/state', '');
      return textResult(r.obj, r.code !== 200 || r.obj.ok === false);
    }
  });

  /* —— 元信息 —— */
  tools.push({
    name: 'sa_health_state',
    scope: 'meta',
    description: '工作台健康状态（快照健康 / 探针分组 / owner）',
    inputSchema: { type: 'object', properties: {} },
    run: async () => {
      const obj = await deps.healthState();
      return textResult(obj, obj && obj.ok === false);
    }
  });
  tools.push({
    name: 'sa_freshness',
    scope: 'meta',
    description: '数据新鲜度视图（快照 mtime + live 缓存 + 采集器状态）',
    inputSchema: { type: 'object', properties: {} },
    run: async () => {
      const obj = await deps.freshness();
      return textResult(obj, obj && obj.ok === false);
    }
  });
  tools.push({
    name: 'sa_router_plan',
    scope: 'meta',
    description: 'Router-Worker v0：按任务描述匹配白名单 Worker（只读规划，不执行；执行走 sa_task_submit）',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', minLength: 1, maxLength: ROUTER.MAX_TEXT, description: '任务描述（≤' + ROUTER.MAX_TEXT + ' 字；不落盘、不回显）' },
        limit: { type: 'integer', minimum: 1, maximum: ROUTER.MAX_LIMIT, default: 3 },
        capabilities: { type: 'array', items: { type: 'string' }, description: '调用方已知的能力标签（可选，命中加分）' }
      },
      required: ['text']
    },
    run: async (args) => {
      const a = args || {};
      const cfg = deps.cfg() || {};
      const off = (cfg.router && Array.isArray(cfg.router.off)) ? cfg.router.off : [];
      const svc = taskSvc();
      const r = ROUTER.plan({ text: a.text, limit: a.limit, capabilities: a.capabilities }, { off, queue: !!svc });
      return textResult(r, r.ok === false);
    }
  });

  /* —— 任务面（scope: task）：策略在 scripts/lib/tasks/inbound，桥内延迟接线 —— */
  function taskSvc() {
    const v = typeof deps.inbound === 'function' ? deps.inbound() : deps.inbound;
    return v && typeof v.submit === 'function' ? v : null;
  }
  tools.push({
    name: 'sa_task_submit',
    scope: 'task',
    description: '提交白名单长任务（' + TASKS.KINDS.join(' / ') + '）；同 kind + ref 的活动任务去重，返回 job.id 供轮询；写类任务可要求人工审批令牌',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: TASKS.KINDS.slice(), description: '任务类型（白名单）' },
        ref: { type: 'string', description: '业务引用标签（≤200 字），不要放消息正文' },
        priority: { type: 'integer', minimum: 0, maximum: 2, description: '0 高 / 1 中（默认）/ 2 低' },
        by: { type: 'string', description: '调用方名称，审计用（自动加 agent: 前缀）' },
        approval: { type: 'string', description: '人工审批令牌（tasks.confirmKinds 命中时必填）：node scripts/approvals.js issue --kind <kind> 签发，单次有效' }
      },
      required: ['kind']
    },
    run: async (args) => {
      const svc = taskSvc();
      if (!svc) return textResult({ ok: false, note: '任务面未接线（桥未启动或长任务队列关闭）' }, true);
      const r = svc.submit(args || {});
      return textResult(r, r.ok === false);
    }
  });
  tools.push({
    name: 'sa_task_get',
    scope: 'task',
    description: '按 id 查询本 key 提交过的长任务（状态 / 进度 / 结果）',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'job_ 开头，来自 sa_task_submit 的返回' } },
      required: ['id']
    },
    run: async (args) => {
      const svc = taskSvc();
      if (!svc) return textResult({ ok: false, note: '任务面未接线（桥未启动或长任务队列关闭）' }, true);
      const r = svc.get((args || {}).id);
      return textResult(r, r.ok === false);
    }
  });
  tools.push({
    name: 'sa_task_cancel',
    scope: 'task',
    description: '取消排队中 / 执行中的长任务（仅限 Agent 提交的任务）',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'job_ 开头的任务 id' },
        by: { type: 'string', description: '调用方名称，审计用' }
      },
      required: ['id']
    },
    run: async (args) => {
      const svc = taskSvc();
      if (!svc) return textResult({ ok: false, note: '任务面未接线（桥未启动或长任务队列关闭）' }, true);
      const a = args || {};
      const r = svc.cancel(a.id, a.by);
      return textResult(r, r.ok === false);
    }
  });
  tools.push({
    name: 'sa_task_list',
    scope: 'task',
    description: '列出本机 Agent 提交的长任务（默认 20 条，可按状态过滤）',
    inputSchema: {
      type: 'object',
      properties: {
        state: { type: 'string', enum: ['queued', 'running', 'done', 'failed', 'cancelled', 'stalled'] },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 }
      }
    },
    run: async (args) => {
      const svc = taskSvc();
      if (!svc) return textResult({ ok: false, note: '任务面未接线（桥未启动或长任务队列关闭）' }, true);
      const r = svc.list(args || {});
      return textResult(r, r.ok === false);
    }
  });

  tools.push({
    name: 'sa_catalog',
    scope: 'meta',
    description: '服务目录：live 数据面清单 / 快照文件清单 / scope 说明',
    inputSchema: { type: 'object', properties: {} },
    run: async () => {
      const entries = deps.livegw.schema().entries.map(e => ({
        id: e.id, tool: 'sa_live_' + e.id.replace(/\./g, '_'), title: e.title, ttlMs: e.ttlMs
      }));
      return textResult({
        ok: true,
        live: entries,
        snapshots: SNAP_JS,
        scopes: SCOPES.map(s => ({ scope: s, note: { live: '7 个 live 数据面', snapshot: '静态快照读取', kb: '知识库检索', report: '日周报/通知', meta: '健康与目录元信息', task: '白名单长任务（提交 / 查询 / 取消）' }[s] })),
        note: '只读数据面；写操作仅限 task scope 的白名单长任务'
      });
    }
  });

  return tools;
}

module.exports = { buildTools, SNAP_JS };
