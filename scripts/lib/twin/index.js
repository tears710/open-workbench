'use strict';
/*
 * Open Workbench · 数字分身管理服务（本地桥 /twins /bindings /qa /bot 路由）
 *
 * 接口与 docs/business/twin-management-requirements.md §8.4 对齐；复用桥的 JSON 约定
 * （ctx.send(code, obj)）与鉴权边界（桥只接受本机回环 + X-Open-Workbench）。
 * 分身配置与审计只给 owner / 值班人看；凭据、QCA 资源 ID、问答正文都不出现在响应快照里。
 *
 * 注入点（测试用）：create({ root, store, catalog, qca, channel, now, log, appSecret })
 */
const path = require('path');

const storeMod = require('./store');
const policy = require('./policy');
const mountMod = require('./mount');
const catalogMod = require('./catalog');
const qcaMod = require('./qca');
const audit = require('./audit');
const dtMod = require('./channel/dingtalk');
const qaMod = require('./qa');
const snapshotMod = require('./snapshot');
const presetsMod = require('./presets');
const harnessMod = require('../harness');
const assembleMod = require('../waker/assemble');

function bodyOf(ctx) { return ctx && ctx.body && typeof ctx.body === 'object' ? ctx.body : {}; }
function pathOf(ctx) {
  if (ctx && ctx.u && typeof ctx.u.pathname === 'string') return ctx.u.pathname;
  return String((ctx && ctx.url) || '').split('?')[0];
}
function qp(ctx, k) {
  if (ctx && ctx.u && ctx.u.searchParams) return String(ctx.u.searchParams.get(k) || '');
  return '';
}
function jsonOut(o) { return JSON.parse(JSON.stringify(o)); }

function create(opts) {
  const o = opts || {};
  const root = o.root || path.join(__dirname, '..', '..', '..');
  const ST = o.store || storeMod;
  const catalog = o.catalog || catalogMod.create({ root: root });
  const qca = o.qca || qcaMod.client();
  const channel = o.channel || dtMod;
  const now = typeof o.now === 'function' ? o.now : (() => Date.now());
  const log = typeof o.log === 'function' ? o.log : null;
  const appSecret = o.appSecret != null ? o.appSecret : String(process.env.OW_DINGTALK_APP_SECRET || '');
  const harness = o.harness || harnessMod.create({ qcaClient: qca, wakerClient: o.wakerClient, log: log });
  const observe = o.observe || null;
  const assemble = o.assemble || assembleMod.create({
    contextFiles: (wakerId) => {
      const qw = harness.get('qoderwake');
      if (!qw || !qw.client || typeof qw.client.contextFiles !== 'function') throw Object.assign(new Error('QoderWake 不可用'), { code: 'cli_missing' });
      return qw.client.contextFiles(wakerId);
    },
    log: log
  });
  const qa = qaMod.create({ catalog: catalog, log: log });
  const assembleOff = () => (typeof o.assembleEnabled === 'function' ? o.assembleEnabled() === false : o.assembleEnabled === false);

  /* 草稿正文只留进程内存：待放行必须让人看到答案才能确认，但正文不落库、不进快照、
   * 不进日志（docs §6.5）。桥重启后内存丢失，页面按 answerHash 提示重新生成。 */
  const drafts = new Map();
  const DRAFT_TTL = 30 * 60 * 1000;
  function rememberDraft(qaId, text) {
    if (!qaId || !text) return;
    drafts.set(qaId, { text: String(text), at: now() });
    if (drafts.size > 500) {
      const first = drafts.keys().next();
      if (!first.done) drafts.delete(first.value);
    }
  }
  function draftOf(qaId) {
    const d = drafts.get(qaId);
    if (!d) return null;
    if (now() - d.at > DRAFT_TTL) { drafts.delete(qaId); return null; }
    return d;
  }

  function writeSnapshot() {
    if (o.snapshotOnWrite === false) return;
    try { snapshotMod.write(root); } catch (e) { if (log) log('twin.snapshot fail ' + (e && e.message || e)); }
  }
  function actorOf(ctx) { return String((ctx && ctx.actor) || ''); }
  function twinOf(id) { return ST.getTwin(String(id || '')); }
  function versionOf(twin, version) {
    if (!twin) return null;
    return ST.getVersion(twin.id, version || twin.currentVersion);
  }
  function capOf(twin, version) {
    if (!twin) return null;
    const v = version || twin.currentVersion;
    return (v && ST.getCapability(twin.id, v)) || ST.getCapability(twin.id, 'draft');
  }
  function deny(ctx, twin, manage) {
    const a = actorOf(ctx);
    return !(manage ? policy.canManage(a, twin) : policy.canView(a, twin));
  }
  function behaviorOf(twin, version) {
    if (version && version.policy && version.policy.behavior) return version.policy.behavior;
    return (twin && twin.draft && twin.draft.behavior) || {};
  }
  function runtimeOf(twin, version) {
    if (version && version.runtime && Object.keys(version.runtime).length) return version.runtime;
    return (twin && twin.draft && twin.draft.runtime) || {};
  }
  function systemVersion(twin) {
    const v = versionOf(twin, twin.currentVersion);
    if (v) return v;
    const cap = capOf(twin, 'draft');
    return {
      version: 'draft', model: runtimeOf(twin).model || 'auto', hash: cap ? cap.hash : 'draft',
      toolset: ((twin.draft && twin.draft.toolset) || []).filter(t => policy.TOOL_WHITELIST[t]),
      policy: { behavior: behaviorOf(twin) }, runtime: runtimeOf(twin)
    };
  }
  function mountBundle(binding, twin) {
    const cap = capOf(twin, binding.version);
    const mounts = ST.listMounts(binding.id);
    return { capability: cap, mounts: mounts, snapshot: ST.latestSnapshot(binding.id) };
  }
  function qaView(q) { return jsonOut(q); }

  /* ---------------- 预设落库与自动化（quick / complete 共用） ---------------- */
  function saveCapability(twin, cap, actor) {
    const v = policy.validateCapability(cap);
    if (!v.ok) return { ok: false, code: 'capability_invalid', errors: v.errors, note: v.errors.map(e => e.note).join('；') };
    const items = v.items.map(it => Object.assign({}, it, {
      id: 'ci_' + storeMod.sha(twin.id + '|' + it.kind + '|' + it.ref + '|' + JSON.stringify(it.scope), 12)
    }));
    const saved = ST.putCapability(twin.id, { gradeCap: v.gradeCap, allowL3: v.allowL3 === true, items: items });
    ST.updateTwin(twin.id, { draft: { allowL3: v.allowL3 === true } });
    audit.record({ kind: 'twin.capability_saved', twinId: twin.id, actor: actor, detail: { itemCount: items.length, gradeCap: v.gradeCap } });
    return { ok: true, capability: saved };
  }
  function publishTwin(twin, actor, opts) {
    const o2 = opts || {};
    const cap = ST.getCapability(twin.id, 'draft');
    if (!cap || !cap.items.length) return { ok: false, code: 'capability_missing', note: '请先声明上下文能力' };
    const behavior = (twin.draft && twin.draft.behavior) || {};
    const bv = policy.validateBehavior(behavior);
    if (!bv.ok) return { ok: false, code: 'behavior_invalid', note: bv.errors.join('；') };
    const runtime = (twin.draft && twin.draft.runtime) || {};
    const rv = policy.validateRuntime(runtime);
    if (!rv.ok) return { ok: false, code: 'runtime_invalid', note: rv.errors.join('；') };
    const requested = o2.version ? String(o2.version) : policy.nextVersion(twin.currentVersion, o2.bump || 'minor');
    if (!policy.versionParts(requested)) return { ok: false, code: 'version_invalid', note: '版本号需形如 v1.0' };
    if (ST.versionExists(twin.id, requested)) return { ok: false, code: 'version_exists', note: '版本已存在，版本发布后不可变' };
    const toolset = ((twin.draft && twin.draft.toolset) || []).filter(t => policy.TOOL_WHITELIST[t]);
    const v = ST.publishVersion({
      twinId: twin.id, version: requested, model: runtime.model || 'auto', system: '',
      toolset: toolset,
      policy: { behavior: behavior, allowL3: cap.allowL3 === true, gradeCap: cap.gradeCap, groupTypes: ['internal'] },
      runtime: runtime, createdBy: actor, status: 'published'
    });
    audit.record({ kind: 'twin.published', twinId: twin.id, actor: actor, detail: { version: v.version, hash: v.hash, itemCount: cap.items.length } });
    return { ok: true, version: v };
  }
  function bindTwin(twin, spec, actor) {
    const s = spec || {};
    const groupType = s.groupType === 'customer' ? 'customer' : 'internal';
    const bv = policy.validateBinding({
      convId: s.convId, groupType: groupType, mode: s.mode || 'draft', trigger: s.trigger || 'at',
      keywords: s.keywords, rateLimit: s.rateLimit, maxReplyChars: s.maxReplyChars, quietHours: s.quietHours
    });
    if (!bv.ok) return { ok: false, code: 'binding_invalid', note: bv.errors.join('；') };
    const version = String(s.version || twin.currentVersion || '');
    if (!ST.versionExists(twin.id, version)) return { ok: false, code: 'version_missing', note: '请先发布版本再入驻' };
    const cap = ST.getCapability(twin.id, version);
    const built = mountMod.build({ capability: cap, selection: s.items || [], groupType: groupType, catalog: catalog, at: now() });
    if (!built.ok) return { ok: false, code: 'mount_invalid', errors: built.errors, note: built.errors.map(e => e.note).join('；') };
    if (ST.getBindingByConv(String(s.convId))) return { ok: false, code: 'conv_already_bound', note: '该群已有生效绑定' };
    let b;
    try {
      b = ST.createBinding({
        twinId: twin.id, version: version, channel: 'dingtalk', convId: s.convId, convName: s.convName,
        custKeys: s.custKeys, groupType: groupType, mode: s.mode || 'draft', trigger: s.trigger || 'at',
        keywords: s.keywords, oncallUid: s.oncallUid || twin.oncallUid, quietHours: s.quietHours,
        rateLimit: s.rateLimit, maxReplyChars: s.maxReplyChars, harness: s.harness || 'qca'
      });
    } catch (e) {
      return { ok: false, code: 'conv_already_bound', note: '该群已有生效绑定' };
    }
    ST.insertMounts(b.id, built.mounts, now());
    const snap = ST.insertSnapshot({
      bindingId: b.id, configHash: built.configHash, itemCount: built.stats.itemCount,
      charCount: built.stats.charCount, sensStats: built.stats.sensStats, createdBy: actor, createdAt: now()
    });
    audit.record({ kind: 'binding.created', twinId: twin.id, bindingId: b.id, actor: actor, detail: { version: version, itemCount: built.mounts.length, configHash: built.configHash } });
    return {
      ok: true, binding: b,
      mount: { items: built.mounts.map(x => ({ itemId: x.itemId, mountMode: x.mountMode, scope: x.scope })), snapshot: snap }
    };
  }
  /* 预设能力项 → 入驻默认挂载（L1 物化、L2 取数），与 dry-run 口径一致 */
  function defaultMounts(cap, groupType) {
    return ((cap && cap.items) || []).filter(it => it.sensitivity !== 'L3' || cap.allowL3 === true).map(it => ({
      itemId: it.id, mountMode: it.sensitivity === 'L1' ? 'materialize' : 'live', scope: {}
    }));
  }
  /* 客户群（挂客户 key 或带 customer 标签）：P0 只允许内部群入驻，列表里标出来 */
  function isCustomerConv(c) {
    if (!c) return false;
    if (Array.isArray(c.custKeys) && c.custKeys.length) return true;
    return (Array.isArray(c.tags) ? c.tags : []).indexOf('customer') >= 0;
  }
  function groupOptions(limit) {
    const snap = catalogMod.readSnap(root, 'dingtalk', '__DINGTALK__') || {};
    const convs = (Array.isArray(snap.conversations) ? snap.conversations : []).filter(c => c && !c.single);
    const byConv = new Map(ST.listBindings().filter(b => b.status !== 'left').map(b => [String(b.convId), b]));
    const rows = convs.map(c => {
      const b = byConv.get(String(c.id)) || null;
      return {
        convId: String(c.id), name: String(c.name || ''), memberCount: Number(c.memberCount) || 0,
        customer: isCustomerConv(c), bound: !!b, boundTwinId: b ? b.twinId : ''
      };
    });
    rows.sort((a, b) => Number(a.customer) - Number(b.customer) || Number(a.bound) - Number(b.bound) || b.memberCount - a.memberCount);
    return { groups: rows.slice(0, Math.max(1, Math.min(200, Number(limit) || 60))), total: rows.length, status: snap.status || 'unconfigured' };
  }
  function createTwinFromRole(B, role, actor) {
    const p = presetsMod.get(role);
    if (!p) return { ok: false, code: 'role_invalid', note: '角色非受控枚举' };
    const rawName = String(B.name || '').trim();
    const taken = ST.listTwins().filter(t => t.status !== 'offline').map(t => t.name);
    const name = rawName || presetsMod.uniqueName(p.defaultName, taken);
    if (!name || name.length > 60 || /[\0\r\n<>]/.test(name)) return { ok: false, code: 'name_invalid', note: '名称必填且不超过 60 字' };
    if (taken.some(n => n.toLowerCase() === name.toLowerCase())) return { ok: false, code: 'name_conflict', note: '名称与现有分身冲突' };
    const intro = String(B.intro == null ? p.intro : B.intro).trim();
    const t = ST.createTwin({
      name: name, role: role, intro: intro, ownerUid: B.ownerUid || actor, oncallUid: B.oncallUid || '',
      draft: { behavior: presetsMod.behaviorOf(role), runtime: presetsMod.runtimeDefaults(), toolset: presetsMod.toolsOf(role) }
    });
    audit.record({ kind: 'twin.created', twinId: t.id, actor: actor, detail: { role: role, mode: 'quick' } });
    const saved = saveCapability(t, presetsMod.capabilityOf(role, catalog), actor);
    return { ok: true, twin: ST.getTwin(t.id), capability: saved.ok ? saved.capability : null, capabilityError: saved.ok ? null : saved };
  }
  /* 一键补全：只填空缺，不覆盖人工已改的口径 / 运行配置 */
  function fillTwinDraft(twin, actor) {
    const dr = twin.draft || {};
    const filled = [];
    const baseBehavior = presetsMod.behaviorOf(twin.role);
    const curBehavior = dr.behavior && typeof dr.behavior === 'object' ? dr.behavior : {};
    const behavior = Object.assign({}, baseBehavior, curBehavior);
    const proh = Array.isArray(behavior.prohibited) ? behavior.prohibited.slice() : [];
    policy.PROHIBITED_KEYS.forEach(k => { if (proh.indexOf(k) < 0) proh.push(k); });
    behavior.prohibited = proh;
    behavior.citeRequired = true;
    if (!Object.keys(curBehavior).length) filled.push('behavior');
    const baseRuntime = presetsMod.runtimeDefaults();
    const curRuntime = dr.runtime && typeof dr.runtime === 'object' ? dr.runtime : {};
    const runtime = Object.assign({}, baseRuntime, curRuntime);
    if (!Object.keys(curRuntime).length) filled.push('runtime');
    const curTools = Array.isArray(dr.toolset) ? dr.toolset.filter(t => policy.TOOL_WHITELIST[t]) : [];
    const toolset = curTools.length ? curTools : presetsMod.toolsOf(twin.role);
    if (!curTools.length) filled.push('toolset');
    let cap = ST.getCapability(twin.id, 'draft');
    if (!cap || !cap.items.length) {
      const saved = saveCapability(twin, presetsMod.capabilityOf(twin.role, catalog), actor || '');
      if (!saved.ok) return { ok: false, code: saved.code, note: saved.note, capabilityError: saved };
      cap = saved.capability;
      filled.push('capability');
    }
    ST.updateTwin(twin.id, { draft: { behavior: behavior, runtime: runtime, toolset: toolset } });
    return { ok: true, filled: filled, capability: cap, twin: ST.getTwin(twin.id) };
  }

  async function ingest(ctx, d) {
    const msg = d && d.msg ? d.msg : {};
    const binding = d && d.binding ? d.binding : null;
    /* dry-run 不要求绑定：试问是首次发布前的必经步骤（还没有群可绑），
     * 挂载取当前能力声明的最小集；绑定存在时再按该绑定的实际挂载走。 */
    const twin = (d && d.twin) || (binding ? twinOf(binding.twinId) : null);
    if (!twin) return { ok: false, code: binding ? 'twin_missing' : 'no_binding', state: 'skipped' };
    if (d.dryRun) {
      const version = d.version || systemVersion(twin);
      const cap = d.capability || capOf(twin, version.version);
      const mounts = d.mounts || (cap ? cap.items.filter(it => it.sensitivity !== 'L3' || cap.allowL3 === true).map(it => ({
        itemId: it.id, mountMode: it.sensitivity === 'L1' ? 'materialize' : 'live', scope: {}, item: it
      })) : []);
      const qcaUse = (qca && qca.configured) ? qca : qcaMod.fake(() => ({
        answer: '（dry-run 模拟）已按授权挂载检索到相关材料；接入 QCA 后请用真实模型复核。'
      }));
      const r = await qa.run({
        binding: { id: 'dryrun', status: 'active', groupType: 'internal', maxReplyChars: d.maxChars || 600 },
        twin: twin, version: version, capability: cap, mounts: mounts,
        qca: qcaUse, query: d.question, dryRun: true, timeoutMs: d.timeoutMs
      });
      const snap = d.snapshot || null;
      const row = ST.createQa({
        bindingId: d.bindingId || 'dryrun', twinId: twin.id, msgId: null,
        questionHash: storeMod.sha(String(d.question || ''), 32), state: r.state,
        answerHash: r.answer ? storeMod.sha(r.answer, 32) : '', citations: r.citations,
        toolCalls: audit.toolCalls(r.toolCalls), mountSnapshotId: snap ? snap.id : '',
        latencyMs: r.latencyMs, tokens: r.tokens, handoffReason: r.handoffReason || '', at: now()
      });
      audit.record({
        kind: 'qa.dryrun', twinId: twin.id, bindingId: d.bindingId || '', actor: actorOf(ctx),
        detail: { state: r.state, reason: r.reason || '', mock: !!(qcaUse && qcaUse.fake), citations: audit.citations(r.citations) }
      });
      return {
        ok: r.state === 'draft' || r.state === 'dryrun', qaId: row.id, state: r.state,
        reason: r.reason || '', handoffReason: r.handoffReason || '',
        answer: r.answer || '', citations: audit.citations(r.citations),
        mock: !!(qcaUse && qcaUse.fake), latencyMs: r.latencyMs
      };
    }

    /* 群消息：触发 / 静默 / 速率 / 接管静默 / 去重 */
    if (!policy.triggered(binding, msg)) return { ok: true, state: 'skipped', reason: 'not_triggered' };
    if (policy.inQuietHours(binding.quietHours, new Date(now()))) return { ok: true, state: 'skipped', reason: 'quiet_hours' };
    const rate = Number(binding.rateLimit) || 0;
    if (rate && ST.countQaSince(binding.id, now() - 60000) >= rate) return { ok: true, state: 'skipped', reason: 'rate_limited' };
    if (ST.activeHandoff(binding.id)) return { ok: true, state: 'skipped', reason: 'handoff_active' };
    if (msg.msgId) {
      const seen = ST.getQaByMsg(binding.id, msg.msgId);
      if (seen) return { ok: true, state: seen.state, qaId: seen.id, duplicate: true };
    }
    const version = versionOf(twin, binding.version);
    if (!version) return { ok: false, code: 'version_missing', state: 'skipped' };
    const bundle = mountBundle(binding, twin);
    const backendId = binding.harness || 'qca';
    const session = ST.getSession(binding.id);
    /* 会话按后端隔离：绑定换 Harness 后旧会话 ID 不可复用 */
    const reuseSession = session && session.cloudSessionId && (session.backend || 'qca') === backendId ? session.cloudSessionId : '';
    const r = await qa.run({
      binding: binding, twin: twin, version: version, capability: bundle.capability, mounts: bundle.mounts,
      harness: harness.forBinding(binding), qca: qca,
      query: msg.text, sessionId: reuseSession, timeoutMs: (runtimeOf(twin, version).timeoutMs) || 20000
    });
    const row = ST.createQa({
      bindingId: binding.id, twinId: twin.id, msgId: msg.msgId || null,
      questionHash: storeMod.sha(String(msg.text || ''), 32), state: r.state,
      answerHash: r.answer ? storeMod.sha(r.answer, 32) : '', citations: r.citations,
      toolCalls: audit.toolCalls(r.toolCalls), mountSnapshotId: bundle.snapshot ? bundle.snapshot.id : '',
      latencyMs: r.latencyMs, tokens: r.tokens, handoffReason: r.handoffReason || '', at: now()
    });
    if (row && r.state === 'draft' && r.answer) rememberDraft(row.id, r.answer);
    if (r.sessionId) {
      ST.putSession(binding.id, {
        cloudSessionId: r.sessionId, cloudAgentId: r.agentId || '', cloudEnvId: r.envId || '',
        lastEventId: '', lastActiveAt: now(), state: r.state === 'draft' ? 'active' : 'active',
        backend: binding.harness || 'qca'
      });
    }
    if (r.reason === 'qca_error' || r.code === 'qca_error') {
      const streak = (binding.failStreak || 0) + 1;
      if (streak >= 3) {
        ST.updateBinding(binding.id, { status: 'paused', failStreak: streak });
        audit.record({ kind: 'binding.auto_paused', twinId: twin.id, bindingId: binding.id, detail: { streak: streak, reason: 'qca_error' } });
      } else {
        ST.updateBinding(binding.id, { failStreak: streak });
      }
    } else if (binding.failStreak) {
      ST.updateBinding(binding.id, { failStreak: 0 });
    }
    audit.record({
      kind: 'qa.received', twinId: twin.id, bindingId: binding.id, actor: '',
      detail: {
        state: r.state, reason: r.reason || '', tags: r.tags || [], mountSnapshotId: bundle.snapshot ? bundle.snapshot.id : '',
        citations: audit.citations(r.citations), latencyMs: r.latencyMs
      }
    });
    return { ok: true, state: r.state, qaId: row.id, reason: r.reason || '', handoffReason: r.handoffReason || '' };
  }

  async function handle(ctx) {
    const send = ctx.send;
    const m = String(ctx.m || 'GET').toUpperCase();
    const p = pathOf(ctx);
    if (!/^\/(twins|bindings|qa|groups|bot\/dingtalk|harness|proposals)/.test(p)) return false;
    const B = bodyOf(ctx), A = actorOf(ctx);
    const seg = p.split('/').filter(Boolean);
    const ok = (obj) => send(200, Object.assign({ ok: true }, obj || {}));
    const err = (code, obj) => send(code, Object.assign({ ok: false }, obj || {}));

    try {
      /* ---------------- Harness 观测（只读） ---------------- */
      if (m === 'GET' && p === '/harness/backends') {
        return ok({ backends: await harness.listStatus(), default: 'qca' });
      }
      if (m === 'GET' && p === '/harness/observe') {
        if (!observe) return err(503, { code: 'observe_unavailable', note: '观测服务未接入' });
        const wakerId = qp(ctx, 'wakerId');
        const kind = qp(ctx, 'kind');
        if (qp(ctx, 'refresh') === '1') observe.refresh(wakerId || '');
        if (kind === 'messages') {
          const convId = qp(ctx, 'convId');
          if (!convId) return err(400, { code: 'conv_missing', note: '请指定 convId' });
          return ok({ convId: convId, messages: await observe.messages(convId, { limit: Number(qp(ctx, 'limit')) || 50 }) });
        }
        if (kind === 'runs') {
          const convId = qp(ctx, 'convId');
          if (!convId) return err(400, { code: 'conv_missing', note: '请指定 convId' });
          return ok({ convId: convId, runs: await observe.runs(convId) });
        }
        return ok({ observation: await observe.overview(wakerId) });
      }

      /* ---------------- 分身 ---------------- */
      if (m === 'GET' && p === '/twins') {
        const twins = ST.listTwins().filter(t => !deny(ctx, t, false));
        return ok({ twins: twins, groups: ST.listBindings().filter(b => b.status !== 'left' && !deny(ctx, twinOf(b.twinId), false)).length });
      }
      if (m === 'POST' && p === '/twins') {
        const name = String(B.name || '').trim();
        const role = String(B.role || '').trim();
        if (!name || name.length > 60 || /[\0\r\n<>]/.test(name)) return err(400, { note: '名称必填且不超过 60 字' });
        if (policy.ROLES.indexOf(role) < 0) return err(400, { note: '角色非受控枚举' });
        if (ST.listTwins().some(t => t.name.toLowerCase() === name.toLowerCase() && t.status !== 'offline')) return err(409, { code: 'name_conflict', note: '名称与现有分身冲突' });
        const t = ST.createTwin({ name: name, role: role, intro: B.intro, avatar: B.avatar, ownerUid: B.ownerUid || A, oncallUid: B.oncallUid, draft: B.draft });
        audit.record({ kind: 'twin.created', twinId: t.id, actor: A, detail: { role: t.role } });
        writeSnapshot();
        return ok({ twin: t });
      }

      /* 快速创建所需的全部默认值：角色模板、本机目录条目数、可入驻群、运行默认 */
      if (m === 'GET' && p === '/twins/options') {
        return ok({
          presets: presetsMod.list(catalog),
          defaults: { runtime: presetsMod.runtimeDefaults(), behavior: presetsMod.behaviorOf('') },
          groups: groupOptions(60),
          tools: policy.TOOL_WHITELIST
        });
      }
      /* 一步建好：模板 → 能力声明 → 发布 v1.0 →（可选）入驻内部群 */
      if (m === 'POST' && p === '/twins/quick') {
        const role = String(B.role || '').trim();
        const made = createTwinFromRole(B, role, A);
        if (!made.ok) return err(made.code === 'name_conflict' ? 409 : 400, { code: made.code, note: made.note });
        let published = null;
        if (B.publish !== false) {
          const pr = publishTwin(made.twin, A, { version: 'v1.0' });
          if (!pr.ok) return err(409, { code: pr.code, note: '分身已创建，但发布失败：' + pr.note, twin: ST.getTwin(made.twin.id) });
          published = pr.version;
        }
        let bound = null, boundMount = null;
        if (B.convId && published) {
          const cap = ST.getCapability(made.twin.id, published.version);
          const br = bindTwin(ST.getTwin(made.twin.id), {
            convId: B.convId, convName: B.convName, groupType: 'internal', mode: 'draft', trigger: 'at',
            rateLimit: Number(B.rateLimit) || 6, maxReplyChars: Number(B.maxReplyChars) || 600,
            items: defaultMounts(cap, 'internal')
          }, A);
          if (!br.ok) return err(409, { code: br.code, note: '分身已发布，但入驻失败：' + br.note, twin: ST.getTwin(made.twin.id), version: published.version });
          bound = br.binding;
          boundMount = br.mount;
        }
        writeSnapshot();
        return ok({
          twin: ST.getTwin(made.twin.id),
          version: published ? { version: published.version, hash: published.hash, publishedAt: published.publishedAt } : null,
          binding: bound,
          mount: boundMount,
          capability: ST.getCapability(made.twin.id, 'draft')
        });
      }

      const tm = /^\/twins\/([^/]+)(\/.*)?$/.exec(p);
      if (tm) {
        const id = decodeURIComponent(tm[1]);
        const tail = tm[2] || '';
        const twin = twinOf(id);
        if (!twin) return err(404, { note: '分身不存在' });

        if (tail === '/harness' && m === 'GET') {
          if (deny(ctx, twin, false)) return err(403, { code: 'forbidden', note: '无权查看该分身' });
          const bindingId = qp(ctx, 'bindingId') || String(B.bindingId || '');
          const b = bindingId ? ST.getBinding(bindingId) : null;
          if (bindingId && (!b || b.twinId !== twin.id)) return err(404, { note: '绑定不存在' });
          const backend = String((b && b.harness) || 'qca');
          const h = harness.get(backend);
          const obs = (b && ST.getObservation('binding', b.id, backend)) || ST.getObservation('twin', twin.id, backend);
          return ok({
            twinId: twin.id, bindingId: b ? b.id : '', backend: backend,
            harness: h ? h.describe() : null,
            observation: obs ? { status: obs.status, fetchedAt: obs.fetchedAt, ttlMs: obs.ttlMs, hash: obs.hash, payload: obs.payload } : null
          });
        }
        if (tail === '/proposals' && m === 'GET') {
          if (deny(ctx, twin, false)) return err(403, { code: 'forbidden', note: '无权查看该分身' });
          return ok({ proposals: ST.listProposals({ twinId: twin.id, status: String(qp(ctx, 'status') || '') || undefined, limit: 100 }) });
        }
        if (tail === '/proposals/compile' && m === 'POST') {
          if (deny(ctx, twin, true)) return err(403, { code: 'forbidden', note: '仅所有者可生成装配提案' });
          if (assembleOff()) return err(409, { code: 'assemble_disabled', note: '装配提案已关闭' });
          const kind = ['identity', 'persona', 'bible'].indexOf(B.kind) >= 0 ? String(B.kind) : 'persona';
          let binding = null;
          if (B.bindingId) {
            binding = ST.getBinding(B.bindingId);
            if (!binding || binding.twinId !== twin.id) return err(404, { note: '绑定不存在' });
          }
          const version = binding ? versionOf(twin, binding.version) : versionOf(twin);
          if (!version) return err(409, { code: 'version_missing', note: '请先发布版本' });
          const wakerId = String(B.wakerId || '').trim();
          if (!wakerId) return err(400, { code: 'waker_missing', note: '请指定 Waker（agentId）' });
          const r = await assemble.compile({ wakerId: wakerId, twin: twin, version: version, binding: binding, kind: kind });
          if (!r.ok) return err(r.code === 'waker_missing' ? 400 : 409, { code: r.code, note: r.note });
          const prop = ST.createProposal({
            twinId: twin.id, bindingId: binding ? binding.id : '', backend: 'qoderwake', kind: r.kind,
            baseHash: r.baseHash,
            target: {
              file: r.file, baseHash: r.baseHash, targetHash: r.targetHash, wakerId: r.wakerId,
              lines: r.target.lines, chars: r.target.chars, baseFound: r.baseFound,
              warnings: r.warnings, unsupported: r.unsupported
            },
            diff: { added: r.diff.added, removed: r.diff.removed, ops: r.diff.ops.length },
            createdBy: A
          });
          audit.record({
            kind: 'proposal.compiled', twinId: twin.id, bindingId: binding ? binding.id : '', actor: A,
            detail: { proposalId: prop.id, kind: r.kind, file: r.file, added: r.diff.added, removed: r.diff.removed }
          });
          return ok({ proposal: prop, file: r.file, diff: r.diff.ops, warnings: r.warnings, unsupported: r.unsupported });
        }

        if (m === 'GET' && !tail) {
          if (deny(ctx, twin, false)) return err(403, { code: 'forbidden', note: '无权查看该分身配置' });
          const versions = ST.listVersions(twin.id);
          const cap = capOf(twin, 'draft');
          const bindings = ST.listBindings({ twinId: twin.id }).filter(b => !deny(ctx, twin, false));
          return ok({
            twin: twin, versions: versions.map(v => ({
              version: v.version, hash: v.hash, model: v.model, publishedAt: v.publishedAt, createdBy: v.createdBy
            })),
            capability: cap, bindings: bindings, metrics: { qa24h: twin.qa24h, bindingCount: twin.bindingCount }
          });
        }
        if (m === 'PATCH' && !tail) {
          if (deny(ctx, twin, true)) return err(403, { code: 'forbidden', note: '仅所有者可编辑分身' });
          if (B.name != null) {
            const name = String(B.name).trim();
            if (!name || name.length > 60 || /[\0\r\n<>]/.test(name)) return err(400, { note: '名称不合法' });
            if (ST.listTwins().some(t => t.id !== twin.id && t.name.toLowerCase() === name.toLowerCase() && t.status !== 'offline')) return err(409, { code: 'name_conflict', note: '名称与现有分身冲突' });
          }
          if (B.role != null && policy.ROLES.indexOf(B.role) < 0) return err(400, { note: '角色非受控枚举' });
          if (B.draft && B.draft.behavior) {
            const bv = policy.validateBehavior(B.draft.behavior);
            if (!bv.ok) return err(400, { code: 'behavior_invalid', note: bv.errors.join('；') });
          }
          if (B.draft && B.draft.runtime) {
            const rv = policy.validateRuntime(B.draft.runtime);
            if (!rv.ok) return err(400, { code: 'runtime_invalid', note: rv.errors.join('；') });
          }
          if (B.draft && B.draft.toolset) {
            const bad = B.draft.toolset.filter(t => !policy.TOOL_WHITELIST[t]);
            if (bad.length) return err(400, { code: 'tool_not_allowed', note: '工具不在只读白名单：' + bad.join(', ') });
          }
          const next = ST.updateTwin(twin.id, {
            name: B.name, role: B.role, intro: B.intro, avatar: B.avatar,
            ownerUid: B.ownerUid, oncallUid: B.oncallUid, draft: B.draft
          });
          audit.record({ kind: 'twin.updated', twinId: twin.id, actor: A, detail: {} });
          writeSnapshot();
          return ok({ twin: next });
        }
        if (m === 'DELETE' && !tail) {
          if (deny(ctx, twin, true)) return err(403, { code: 'forbidden', note: '仅所有者可删除分身' });
          if (ST.listBindings({ twinId: twin.id }).some(b => b.status === 'active')) return err(409, { code: 'binding_active', note: '仍有生效绑定，请先退群' });
          ST.deleteTwin(twin.id);
          audit.record({ kind: 'twin.deleted', actor: A, detail: { twinId: twin.id } });
          writeSnapshot();
          return ok({ deleted: true });
        }

        if (tail === '/context' && m === 'GET') {
          if (deny(ctx, twin, false)) return err(403, { code: 'forbidden', note: '无权查看能力声明' });
          return ok({ capability: ST.getCapability(twin.id, 'draft') });
        }
        if (tail === '/context' && m === 'PUT') {
          if (deny(ctx, twin, true)) return err(403, { code: 'forbidden', note: '仅所有者可编辑能力声明' });
          const saved = saveCapability(twin, B.capability, A);
          if (!saved.ok) return err(400, { code: 'capability_invalid', errors: saved.errors, note: saved.note });
          writeSnapshot();
          return ok({ capability: saved.capability });
        }
        if (tail === '/context/preview' && m === 'GET') {
          if (deny(ctx, twin, false)) return err(403, { code: 'forbidden', note: '无权查看能力声明' });
          const cap = ST.getCapability(twin.id, 'draft');
          if (!cap) return ok({ capability: null, availability: [] });
          const snaps = catalog.loads ? catalog.loads() : {};
          const availability = cap.items.map(it => {
            let status = 'unknown', note = '';
            if (it.kind === 'tool') { status = policy.TOOL_WHITELIST[it.ref] ? 'ok' : 'blocked'; note = policy.TOOL_WHITELIST[it.ref] || '工具不在白名单'; }
            else if (it.kind === 'case') { status = snaps.cases ? (snaps.cases.status || 'ok') : 'unconfigured'; note = snaps.cases ? '' : '案例快照未生成'; }
            else if (it.kind === 'fact') { status = snaps.ontology ? 'ok' : 'unconfigured'; note = snaps.ontology ? '' : '本体快照未生成'; }
            else if (it.kind === 'kb') { status = 'index_pending'; note = 'P0 未建知识索引：检索为空时明确说不知道'; }
            else if (it.kind === 'group') { status = 'memory_only'; note = '群消息只在内存流转'; }
            else { status = 'ok'; }
            return { itemId: it.id, ref: it.ref, kind: it.kind, sensitivity: it.sensitivity, status: status, note: note };
          });
          const stats = { L1: 0, L2: 0, L3: 0 };
          cap.items.forEach(it => { stats[it.sensitivity] = (stats[it.sensitivity] || 0) + 1; });
          return ok({ capability: { gradeCap: cap.gradeCap, allowL3: !!twin.draft.allowL3, itemCount: cap.items.length, sensStats: stats, hash: cap.hash }, availability: availability });
        }
        if (tail === '/test' && m === 'POST') {
          if (deny(ctx, twin, false)) return err(403, { code: 'forbidden', note: '无权试问该分身' });
          const question = String(B.question || '').trim();
          if (!question || question.length > 1000) return err(400, { note: '试问内容必填且不超过 1000 字' });
          let binding = null;
          if (B.bindingId) {
            binding = ST.getBinding(B.bindingId);
            if (!binding || binding.twinId !== twin.id) return err(404, { note: '绑定不存在' });
          }
          if (binding) {
            const version = versionOf(twin, binding.version);
            if (!version) return err(409, { code: 'version_missing', note: '绑定版本不存在' });
            const b = mountBundle(binding, twin);
            const r = await ingest(ctx, {
              dryRun: true, question: question, binding: binding, bindingId: binding.id, twin: twin,
              version: version, capability: b.capability, mounts: b.mounts, snapshot: b.snapshot,
              maxChars: binding.maxReplyChars
            });
            return ok(r);
          }
          const r = await ingest(ctx, { dryRun: true, question: question, twin: twin, version: systemVersion(twin), capability: capOf(twin, 'draft') });
          return ok(r);
        }
        if (tail === '/complete' && m === 'POST') {
          if (deny(ctx, twin, true)) return err(403, { code: 'forbidden', note: '仅所有者可补全配置' });
          const filled = fillTwinDraft(twin, A);
          if (!filled.ok) return err(400, { code: filled.code, note: filled.note });
          let published = null;
          if (B.publish !== false) {
            const pr = publishTwin(filled.twin, A, { bump: 'minor' });
            if (!pr.ok) return err(409, { code: pr.code, note: pr.note, filled: filled.filled });
            published = pr.version;
          }
          let bound = null;
          if (B.convId && published) {
            const br = bindTwin(filled.twin, {
              convId: B.convId, convName: B.convName, groupType: 'internal', mode: 'draft', trigger: 'at',
              rateLimit: Number(B.rateLimit) || 6, maxReplyChars: Number(B.maxReplyChars) || 600,
              items: defaultMounts(filled.capability, 'internal')
            }, A);
            if (!br.ok) return err(409, { code: br.code, note: '配置已补全，但入驻失败：' + br.note, version: published ? published.version : '' });
            bound = br.binding;
          }
          writeSnapshot();
          return ok({
            filled: filled.filled, twin: ST.getTwin(twin.id),
            version: published ? { version: published.version, hash: published.hash, publishedAt: published.publishedAt } : null,
            binding: bound
          });
        }
        if (tail === '/publish' && m === 'POST') {
          if (deny(ctx, twin, true)) return err(403, { code: 'forbidden', note: '仅所有者可发布分身' });
          const pr = publishTwin(twin, A, { version: B.version, bump: B.bump });
          if (!pr.ok) return err(pr.code === 'capability_missing' || pr.code === 'version_exists' ? 409 : 400, { code: pr.code, note: pr.note });
          writeSnapshot();
          return ok({ version: { version: pr.version.version, hash: pr.version.hash, publishedAt: pr.version.publishedAt } });
        }
        if (tail === '/rollback' && m === 'POST') {
          if (deny(ctx, twin, true)) return err(403, { code: 'forbidden', note: '仅所有者可回滚' });
          const version = String(B.version || '');
          if (!ST.versionExists(twin.id, version)) return err(404, { code: 'version_missing', note: '目标版本不存在' });
          ST.updateTwin(twin.id, { currentVersion: version, status: 'published' });
          audit.record({ kind: 'twin.rollback', twinId: twin.id, actor: A, detail: { version: version } });
          writeSnapshot();
          return ok({ currentVersion: version });
        }
        if (tail === '/qa' && m === 'GET') {
          if (deny(ctx, twin, false)) return err(403, { code: 'forbidden', note: '无权查看问答与审计' });
          const rows = ST.listQa({
            twinId: twin.id, bindingId: qp(ctx, 'bindingId'), state: qp(ctx, 'state'),
            from: Number(qp(ctx, 'from')) || 0, to: Number(qp(ctx, 'to')) || 0, limit: Number(qp(ctx, 'limit')) || 100
          });
          return ok({ qa: rows.map(function (q) {
            const d = q.state === 'draft' ? draftOf(q.id) : null;
            return Object.assign(qaView(q), { draft: d ? { text: d.text, at: d.at, memoryOnly: true } : null });
          }) });
        }
        if (tail === '/audit' && m === 'GET') {
          if (deny(ctx, twin, false)) return err(403, { code: 'forbidden', note: '无权查看审计' });
          return ok({ events: audit.list({
            twinId: twin.id, bindingId: qp(ctx, 'bindingId'), kind: qp(ctx, 'kind'),
            from: Number(qp(ctx, 'from')) || 0, to: Number(qp(ctx, 'to')) || 0, limit: Number(qp(ctx, 'limit')) || 100
          }) });
        }
        return err(404, { note: '未知分身接口' });
      }

      /* ---------------- 群目录 ---------------- */
      if (m === 'GET' && p === '/groups') {
        const snap = catalogMod.readSnap(root, 'dingtalk', '__DINGTALK__') || {};
        const convs = (Array.isArray(snap.conversations) ? snap.conversations : []).filter(c => c && !c.single);
        const bindings = ST.listBindings();
        const byConv = new Map(bindings.filter(b => b.status !== 'left').map(b => [b.convId, b]));
        const rows = convs.map(c => {
          const b = byConv.get(String(c.id));
          const twin = b ? twinOf(b.twinId) : null;
          const snapshot = b ? ST.latestSnapshot(b.id) : null;
          return {
            convId: String(c.id), name: String(c.name || ''), memberCount: Number(c.memberCount) || 0,
            customer: isCustomerConv(c),
            tags: c.tags || [], binding: b ? {
              id: b.id, twinId: b.twinId, twinName: twin ? twin.name : '', version: b.version,
              mode: b.mode, trigger: b.trigger, status: b.status,
              mount: snapshot ? { itemCount: snapshot.itemCount, charCount: snapshot.charCount, sensStats: snapshot.sensStats } : null
            } : null
          };
        });
        for (const b of bindings) {
          if (b.status === 'left' || rows.some(r => r.convId === b.convId)) continue;
          const twin = twinOf(b.twinId);
          if (deny(ctx, twin, false)) continue;
          rows.push({ convId: b.convId, name: b.convName || '（目录外群）', memberCount: 0, tags: [], binding: {
            id: b.id, twinId: b.twinId, twinName: twin ? twin.name : '', version: b.version,
            mode: b.mode, trigger: b.trigger, status: b.status, mount: null
          } });
        }
        return ok({ groups: rows.filter(r => !r.binding || !deny(ctx, twinOf(r.binding.twinId), false)), ledger: { status: snap.status || 'unconfigured', at: snap._fetchedAt || '' } });
      }

      /* ---------------- 绑定 ---------------- */
      if (m === 'GET' && p === '/bindings') {
        const rows = ST.listBindings({ twinId: qp(ctx, 'twinId') }).filter(b => !deny(ctx, twinOf(b.twinId), false)).map(b => {
          const snap = ST.latestSnapshot(b.id);
          return Object.assign({}, b, { mount: snap ? { itemCount: snap.itemCount, charCount: snap.charCount, sensStats: snap.sensStats, configHash: snap.configHash } : null });
        });
        return ok({ bindings: rows });
      }
      if (m === 'POST' && p === '/bindings') {
        const twin = twinOf(B.twinId);
        if (!twin) return err(404, { note: '分身不存在' });
        if (deny(ctx, twin, true)) return err(403, { code: 'forbidden', note: '仅所有者可入驻群' });
        const br = bindTwin(twin, {
          convId: B.convId, convName: B.convName, custKeys: B.custKeys, groupType: B.groupType,
          mode: B.mode, trigger: B.trigger, keywords: B.keywords, oncallUid: B.oncallUid,
          quietHours: B.quietHours, rateLimit: B.rateLimit, maxReplyChars: B.maxReplyChars,
          version: B.version, items: B.items || []
        }, A);
        if (!br.ok) {
          const code = br.code === 'conv_already_bound' || br.code === 'version_missing' ? 409 : 400;
          return err(code, { code: br.code, errors: br.errors, note: br.note });
        }
        writeSnapshot();
        return ok({ binding: br.binding, mount: br.mount });
      }

      const bm = /^\/bindings\/([^/]+)(\/.*)?$/.exec(p);
      if (bm) {
        const id = decodeURIComponent(bm[1]);
        const tail = bm[2] || '';
        const b = ST.getBinding(id);
        if (!b) return err(404, { note: '绑定不存在' });
        const twin = twinOf(b.twinId);
        if (!twin) return err(404, { note: '分身不存在' });

        if (m === 'GET' && !tail) {
          if (deny(ctx, twin, false)) return err(403, { code: 'forbidden', note: '无权查看该绑定' });
          const cap = capOf(twin, b.version);
          return ok({
            binding: b, capability: cap ? { gradeCap: cap.gradeCap, itemCount: cap.items.length } : null,
            mounts: ST.listMounts(b.id), snapshot: ST.latestSnapshot(b.id), session: ST.getSession(b.id)
          });
        }
        if (m === 'PATCH' && !tail) {
          if (deny(ctx, twin, true)) return err(403, { code: 'forbidden', note: '仅所有者可调整绑定' });
          const patch = {};
          if (B.mode != null) {
            if (policy.MODES.indexOf(B.mode) < 0) return err(409, { code: 'auto_not_whitelisted', note: 'P0 仅支持草稿放行；自动回复需白名单' });
            patch.mode = B.mode;
          }
          if (B.trigger != null) {
            if (policy.TRIGGERS.indexOf(B.trigger) < 0) return err(400, { note: '触发方式非法' });
            if (B.trigger === 'keyword' && !(B.keywords || b.keywords || []).length) return err(400, { note: '关键词触发需配置关键词' });
            patch.trigger = B.trigger;
          }
          if (B.keywords != null) patch.keywords = B.keywords;
          if (B.oncallUid != null) patch.oncallUid = B.oncallUid;
          if (B.quietHours != null) {
            if (B.quietHours && !policy.quietWindow(B.quietHours)) return err(400, { note: '静默时段格式应为 HH:MM-HH:MM' });
            patch.quietHours = B.quietHours;
          }
          if (B.rateLimit != null) patch.rateLimit = B.rateLimit;
          if (B.maxReplyChars != null) patch.maxReplyChars = B.maxReplyChars;
          if (B.status != null) {
            if (['active', 'paused'].indexOf(B.status) < 0) return err(400, { code: 'status_invalid', note: '状态仅支持 active / paused，退群请用 DELETE' });
            patch.status = B.status;
            if (B.status === 'active') patch.failStreak = 0;
          }
          if (B.version != null) {
            const version = String(B.version);
            if (!ST.versionExists(twin.id, version)) return err(404, { code: 'version_missing', note: '目标版本不存在' });
            const cap = ST.getCapability(twin.id, version);
            const ids = new Set((cap ? cap.items : []).map(it => it.id));
            const missing = ST.listMounts(b.id).filter(mt => !ids.has(mt.itemId));
            if (missing.length) return err(409, { code: 'mount_incompatible', note: '新版本缺少现有挂载项，请先调整挂载：' + missing.map(x => x.itemId).join(', ') });
            patch.version = version;
          }
          const next = ST.updateBinding(b.id, patch);
          audit.record({ kind: 'binding.updated', twinId: twin.id, bindingId: b.id, actor: A, detail: { status: next.status, mode: next.mode, version: next.version } });
          writeSnapshot();
          return ok({ binding: next });
        }
        if (m === 'DELETE' && !tail) {
          if (deny(ctx, twin, true)) return err(403, { code: 'forbidden', note: '仅所有者可退群' });
          ST.updateBinding(b.id, { status: 'left' });
          const all = ST.listMounts(b.id);
          ST.revokeMounts(b.id, all.map(x => x.itemId), now());
          ST.lockThread(b.id, 'left', now());
          audit.record({ kind: 'binding.left', twinId: twin.id, bindingId: b.id, actor: A, detail: { revoked: all.length } });
          writeSnapshot();
          return ok({ status: 'left', revoked: all.length });
        }

        if (tail === '/mount' && m === 'GET') {
          if (deny(ctx, twin, false)) return err(403, { code: 'forbidden', note: '无权查看挂载' });
          return ok({ mounts: ST.listMounts(b.id), snapshot: ST.latestSnapshot(b.id), capability: capOf(twin, b.version) });
        }
        if (tail === '/mount' && m === 'PUT') {
          if (deny(ctx, twin, true)) return err(403, { code: 'forbidden', note: '仅所有者可调整挂载' });
          if (b.status === 'left') return err(409, { code: 'binding_left', note: '已退群，无法调整挂载' });
          const cap = ST.getCapability(twin.id, b.version);
          const built = mountMod.build({ capability: cap, selection: B.items || [], groupType: b.groupType, catalog: catalog, at: now() });
          if (!built.ok) return err(400, { code: 'mount_invalid', errors: built.errors, note: built.errors.map(e => e.note).join('；') });
          const current = ST.listMounts(b.id);
          ST.revokeMounts(b.id, current.map(x => x.itemId), now());
          ST.insertMounts(b.id, built.mounts, now());
          const snap = ST.insertSnapshot({
            bindingId: b.id, configHash: built.configHash, itemCount: built.stats.itemCount,
            charCount: built.stats.charCount, sensStats: built.stats.sensStats, createdBy: A, createdAt: now()
          });
          audit.record({ kind: 'binding.mount_updated', twinId: twin.id, bindingId: b.id, actor: A, detail: { itemCount: built.mounts.length, configHash: built.configHash } });
          writeSnapshot();
          return ok({ mounts: ST.listMounts(b.id), snapshot: snap });
        }
        if (tail === '/mount/preview' && m === 'POST') {
          if (deny(ctx, twin, false)) return err(403, { code: 'forbidden', note: '无权预览挂载' });
          const cap = ST.getCapability(twin.id, b.version);
          const built = mountMod.build({ capability: cap, selection: B.items || [], groupType: b.groupType, catalog: catalog, at: now() });
          if (!built.ok) return err(400, { code: 'mount_invalid', errors: built.errors, note: built.errors.map(e => e.note).join('；') });
          return ok({ preview: built.stats, items: built.mounts.map(x => ({ itemId: x.itemId, ref: x.item.ref, sensitivity: x.item.sensitivity, mountMode: x.mountMode })) });
        }
        if (tail === '/mount/revoke' && m === 'POST') {
          if (deny(ctx, twin, true)) return err(403, { code: 'forbidden', note: '仅所有者可撤销挂载' });
          const ids = (Array.isArray(B.itemIds) ? B.itemIds : []).map(String);
          if (!ids.length) return err(400, { note: '请指定要撤销的挂载项' });
          ST.revokeMounts(b.id, ids, now());
          const remaining = ST.listMounts(b.id);
          const stats = { L1: 0, L2: 0, L3: 0 };
          let chars = 0;
          const cap = ST.getCapability(twin.id, b.version);
          for (const mt of remaining) {
            const it = cap ? cap.items.find(x => x.id === mt.itemId) : null;
            if (it) { stats[it.sensitivity] = (stats[it.sensitivity] || 0) + 1; chars += Number(it.charCount) || 0; }
          }
          const snap = ST.insertSnapshot({ bindingId: b.id, configHash: storeMod.sha(remaining.map(x => x.itemId).sort().join(',')), itemCount: remaining.length, charCount: chars, sensStats: stats, createdBy: A, createdAt: now() });
          audit.record({ kind: 'binding.mount_revoked', twinId: twin.id, bindingId: b.id, actor: A, detail: { revoked: ids } });
          writeSnapshot();
          return ok({ revoked: ids, mounts: remaining, snapshot: snap });
        }
        if (tail === '/health' && m === 'GET') {
          if (deny(ctx, twin, false)) return err(403, { code: 'forbidden', note: '无权查看健康' });
          const session = ST.getSession(b.id);
          const last = ST.listQa({ bindingId: b.id, limit: 1 })[0] || null;
          return ok({
            bindingId: b.id, status: b.status, failStreak: b.failStreak,
            session: session ? { state: session.state, lastActiveAt: session.lastActiveAt, hasSession: !!session.cloudSessionId } : null,
            lastQaAt: last ? last.createdAt : null,
            mounts: ST.listMounts(b.id).length, snapshot: ST.latestSnapshot(b.id)
          });
        }
        return err(404, { note: '未知绑定接口' });
      }

      /* ---------------- 问答动作 ---------------- */
      const qm = /^\/qa\/([^/]+)\/(send|takeover|ignore|release)$/.exec(p);
      if (qm && m === 'POST') {
        const q = ST.getQa(decodeURIComponent(qm[1]));
        if (!q) return err(404, { note: '问答记录不存在' });
        const b = ST.getBinding(q.bindingId);
        const twin = b ? twinOf(b.twinId) : null;
        if (!twin) return err(404, { note: '绑定或分身不存在' });
        if (deny(ctx, twin, false)) return err(403, { code: 'forbidden', note: '无权操作该问答' });
        const action = qm[2];
        if (action === 'send') {
          if (q.state !== 'draft') return err(409, { code: 'not_draft', note: '仅草稿可放行（当前 ' + q.state + '）' });
          if (b.status !== 'active') return err(409, { code: 'binding_inactive', note: '绑定未生效，不能发送' });
          if (ST.activeHandoff(b.id)) return err(409, { code: 'handoff_active', note: '线程处于人工接管中' });
          const text = String(B.text || (draftOf(q.id) || {}).text || '').trim();
          if (!text) return err(400, { code: 'no_text', note: '没有可发送的正文：本地桥重启后草稿正文已丢失，请让分身重新生成' });
          const hit = policy.checkIntercept(text);
          if (hit.hit) {
            ST.updateQa(q.id, { state: 'intercepted', handoffReason: 'policy' });
            audit.record({ kind: 'qa.intercepted', twinId: twin.id, bindingId: b.id, actor: A, detail: { tags: hit.tags, on: 'send' } });
            return err(409, { code: 'policy_intercept', note: '口径拦截：' + hit.note });
          }
          const out = await channel.send({ convId: b.convId, convName: b.convName, text: policy.ensureDisclosure(text), fp: q.id });
          if (!out.ok) {
            audit.record({ kind: 'qa.send_failed', twinId: twin.id, bindingId: b.id, actor: A, detail: { code: out.code } });
            return err(out.code === 'already_sent' || out.code === 'busy' ? 409 : 502, { code: out.code, note: out.note });
          }
          ST.updateQa(q.id, { state: 'sent', answerHash: storeMod.sha(text, 32) });
          drafts.delete(q.id);
          audit.record({ kind: 'qa.sent', twinId: twin.id, bindingId: b.id, actor: A, detail: { messageId: out.messageId || '', aiTag: out.aiTag === true, chars: out.chars } });
          return ok({ state: 'sent', messageId: out.messageId || '', aiTag: out.aiTag === true, delivery: out.delivery || '' });
        }
        if (action === 'takeover') {
          if (q.state !== 'draft') return err(409, { code: 'not_draft', note: '仅草稿可接管' });
          const reason = String(B.reason || '').trim();
          if (!reason || reason.length > 40) return err(400, { note: '接管原因必填（≤40 字）' });
          ST.updateQa(q.id, { state: 'handoff', handoffReason: reason });
          ST.lockThread(b.id, 'handoff', now());
          audit.record({ kind: 'qa.takeover', twinId: twin.id, bindingId: b.id, actor: A, detail: { reason: reason } });
          return ok({ state: 'handoff', reason: reason });
        }
        if (action === 'ignore') {
          if (q.state !== 'draft') return err(409, { code: 'not_draft', note: '仅草稿可忽略' });
          ST.updateQa(q.id, { state: 'ignored' });
          drafts.delete(q.id);
          audit.record({ kind: 'qa.ignored', twinId: twin.id, bindingId: b.id, actor: A, detail: {} });
          return ok({ state: 'ignored' });
        }
        if (action === 'release') {
          if (q.state !== 'handoff') return err(409, { code: 'not_handoff', note: '仅接管中的问答可交还' });
          ST.updateQa(q.id, { state: 'handoff_released' });
          ST.lockThread(b.id, 'active', now());
          audit.record({ kind: 'qa.released', twinId: twin.id, bindingId: b.id, actor: A, detail: {} });
          return ok({ state: 'handoff_released' });
        }
        return err(404, { note: '未知问答动作' });
      }

      /* ---------------- 装配提案（审批 / 写回） ---------------- */
      const pm = /^\/proposals\/([^/]+)(\/.*)?$/.exec(p);
      if (pm) {
        const pid = decodeURIComponent(pm[1]);
        const ptail = pm[2] || '';
        const prop = ST.getProposal(pid);
        if (!prop) return err(404, { note: '提案不存在' });
        const ptwin = twinOf(prop.twinId);
        if (!ptwin) return err(404, { note: '提案所属分身不存在' });
        if (m === 'GET' && !ptail) {
          if (deny(ctx, ptwin, false)) return err(403, { code: 'forbidden', note: '无权查看该提案' });
          return ok({ proposal: prop });
        }
        if (m === 'POST' && (ptail === '/approve' || ptail === '/reject')) {
          if (deny(ctx, ptwin, true)) return err(403, { code: 'forbidden', note: '仅所有者可审批装配提案' });
          if (prop.status !== 'pending') return err(409, { code: 'not_pending', note: '提案已处理，不能重复审批' });
          const approving = ptail === '/approve';
          if (approving && B.confirm !== true) return err(400, { code: 'confirm_required', note: '批准需显式 confirm:true' });
          const next = ST.updateProposal(prop.id, {
            status: approving ? 'approved' : 'rejected', decidedAt: now(), decidedBy: A,
            applyResult: { applied: false, reason: 'phase1_readonly' }
          });
          audit.record({
            kind: approving ? 'proposal.approved' : 'proposal.rejected',
            twinId: ptwin.id, bindingId: prop.bindingId || '', actor: A,
            detail: { proposalId: prop.id, kind: prop.kind, file: (prop.target && prop.target.file) || '', applied: false }
          });
          writeSnapshot();
          return ok({ proposal: next, applied: false, note: '首期只审批不写回' });
        }
        if (m === 'POST' && (ptail === '/apply' || ptail === '/rollback')) {
          if (deny(ctx, ptwin, true)) return err(403, { code: 'forbidden', note: '仅所有者可操作装配提案' });
          audit.record({ kind: 'proposal.apply_blocked', twinId: ptwin.id, bindingId: prop.bindingId || '', actor: A, detail: { proposalId: prop.id, action: ptail.slice(1) } });
          return err(409, { code: 'apply_disabled', note: '首期不写回 QoderWake；仅审批与查看' });
        }
        return err(404, { note: '未知提案动作' });
      }

      /* ---------------- 钉钉回调 ---------------- */
      if (m === 'POST' && p === '/bot/dingtalk/callback') {
        const head = (ctx && ctx.headers) || {};
        const sign = dtMod.verifySign({ timestamp: head['x-dingtalk-timestamp'] || B.timestamp, sign: head['x-dingtalk-sign'] || B.sign }, { appSecret: appSecret, now: now() });
        if (!sign.ok) return err(sign.code === 'not_configured' ? 503 : 401, { code: sign.code, note: sign.code === 'not_configured' ? '钉钉应用密钥未配置，回调入口关闭' : '回调验签失败' });
        const msg = dtMod.parseCallback(B);
        const b = ST.getBindingByConv(msg.convId);
        if (!b) return ok({ state: 'ignored', reason: 'no_binding' });
        const r = await ingest(ctx, { msg: msg, binding: b });
        return send(r.ok ? 200 : 409, r);
      }

      return err(404, { note: '未知分身接口' });
    } catch (e) {
      if (log) log('twin.handle error ' + (e && e.code || e && e.name || 'error') + ' ' + p);
      const redact = typeof ctx.redact === 'function' ? ctx.redact : (s => String(s));
      return err(500, { code: (e && e.code) || 'error', note: redact(String((e && e.message) || e)).slice(0, 300) });
    }
  }

  return { handle: handle, create: create, ingest: ingest, store: ST, catalog: catalog, qca: qca, harness: harness, channel: channel };
}

let def = null;
/* 桥单例：handle（HTTP 面）与 twinfeed（事件面）必须共用同一实例——drafts Map 是
 * create() 实例私有的，分实例会让事件产生的草稿在页面放行时找不到正文。
 * opts 只在首次创建时生效（测试可先以注入件播种单例，再走 handle / twinfeed 验证同实例）。 */
function getDefault(opts) {
  if (!def) def = create(opts && typeof opts === 'object' ? opts : { root: opts });
  return def;
}
function handle(ctx) {
  return getDefault({ root: ctx && ctx.root }).handle(ctx);
}
function resetDefault() { def = null; }

module.exports = { handle, create, getDefault, resetDefault };
