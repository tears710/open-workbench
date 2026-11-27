'use strict';
/*
 * Open Workbench · QoderWake 只读观测
 *
 * 把 CLI 的 channel/group/messages/runs/automation/memory/skill 读成「看得见」的摘要：
 * - 只读：所有调用走 client 的只读方法，不写任何东西；
 * - 缓存：默认 60s TTL，页面刷新不放大 CLI 压力；
 * - 正文不落库：messages 只在内存里按会话手动展开；memory 只解析计数与文件名，
 *   ROOT/路径/正文都不返回给上层。
 */
const DEF = Object.freeze({ ttlMs: 60000, messageLimit: 50 });

function parseLines(text) {
  const out = {};
  for (const line of String(text || '').split('\n')) {
    const m = /^([A-Z_]+):\s*(.*)$/.exec(line.trim());
    if (m) out[m[1].toLowerCase()] = m[2].trim();
  }
  return out;
}

/* memory show 是纯文本：头部 KV + `FILE: xxx` 分段。只取文件名/字数，不保留正文。 */
function parseMemory(text) {
  const head = parseLines(text);
  const files = [];
  let cur = null;
  for (const line of String(text || '').split('\n')) {
    const m = /^FILE:\s*(.+)$/.exec(line.trim());
    if (m) { cur = { name: m[1].trim().slice(0, 80), chars: 0 }; files.push(cur); continue; }
    if (cur && line.trim()) cur.chars += line.length;
  }
  return {
    parsed: !!(head.scope || files.length),
    scope: head.scope || '',
    label: head.label || '',
    view: head.view || '',
    files: files
  };
}

function parseLifecycle(text) {
  const kv = parseLines(text);
  const num = k => Number(kv[k]) || 0;
  return {
    parsed: !!kv.scope,
    scope: kv.scope || '',
    dailyFiles: num('daily_files'),
    blocks: num('blocks'),
    bytes: num('bytes'),
    expired: num('expired'),
    promoted: num('promoted'),
    stale: num('stale'),
    archived: num('archived')
  };
}

function create(opts) {
  const o = opts || {};
  const client = o.client;
  const now = typeof o.now === 'function' ? o.now : () => Date.now();
  const ttlMs = Number(o.ttlMs) || Number(o.cfg && (o.cfg.ttlMs || o.cfg.observeTtlMs)) || DEF.ttlMs;
  const log = o.log || { info() {}, warn() {} };

  if (!client) throw new Error('observe 需要 client');
  const cache = new Map();

  async function cached(key, loader) {
    const hit = cache.get(key);
    const at = now();
    if (hit && at - hit.at < ttlMs) return { value: hit.value, cached: true, at: hit.at };
    const value = await loader();
    cache.set(key, { value: value, at: at });
    return { value: value, cached: false, at: at };
  }

  async function channels(wakerId, o2) {
    const r = await cached('channels:' + (wakerId || ''), () => client.channelList(wakerId));
    return r.value.map(c => ({
      id: String((c && (c.channelId || c.id)) || '').trim(),
      provider: String((c && (c.provider || c.type)) || '').trim(),
      status: String((c && (c.status || c.state)) || '').trim()
    })).filter(c => c.id);
  }

  async function groups() {
    const r = await cached('groups', () => client.groupList());
    return r.value.map(g => ({
      id: String((g && (g.groupId || g.convId || g.id)) || '').trim(),
      name: String((g && (g.name || g.title)) || '').trim().slice(0, 80),
      memberCount: Number((g && (g.memberCount || (Array.isArray(g.members) && g.members.length))) || 0)
    })).filter(g => g.id);
  }

  async function automations(wakerId) {
    const r = await cached('automations:' + (wakerId || ''), () => client.automationList(wakerId));
    return r.value.map(a => ({
      id: String((a && (a.automationId || a.id)) || '').trim(),
      name: String((a && a.name) || '').trim().slice(0, 60),
      enabled: a && a.enabled !== false
    })).filter(a => a.id);
  }

  /* 正文只在这里短暂存在，调用方决定是否展示；任何持久化都禁止。 */
  async function messages(convId, o2) {
    const q = o2 || {};
    const limit = Math.max(1, Math.min(Number(q.limit) || DEF.messageLimit, 200));
    const list = await client.messagesList(convId, { limit: limit, afterSeq: q.afterSeq });
    return list.slice(-limit).map(m => ({
      seq: Number(m && (m.seq != null ? m.seq : m.sequence)) || 0,
      at: String((m && (m.createdAt || m.at || m.sentAt)) || '').trim(),
      sender: String((m && (m.senderName || m.sender || m.from)) || '').trim().slice(0, 40),
      text: String((m && (m.text || m.content)) || '')
    })).filter(m => m.seq);
  }

  async function runs(convId) {
    const list = await client.runsList(convId);
    return list.map(r => ({
      id: String((r && (r.runId || r.id)) || '').trim(),
      status: String((r && r.status) || '').trim(),
      startedAt: String((r && (r.startedAt || r.createdAt)) || '').trim(),
      ms: Number((r && (r.durationMs || r.ms)) || 0)
    })).filter(r => r.id);
  }

  /* memory 两段任一失败都记入 errors；失败结果不缓存，下次刷新会重试。 */
  async function memory(wakerId) {
    const key = 'memory:' + wakerId;
    const hit = cache.get(key);
    const at = now();
    if (hit && at - hit.at < ttlMs) {
      const v0 = hit.value;
      return { cached: true, at: hit.at, index: v0.index, lifecycle: v0.lifecycle, errors: [] };
    }
    const errors = [];
    const [show, life] = await Promise.all([
      client.memoryShow(wakerId).catch(e => { errors.push('memory show: ' + String(e && e.message || e).slice(0, 120)); return null; }),
      client.memoryLifecycle(wakerId).catch(e => { errors.push('memory lifecycle: ' + String(e && e.message || e).slice(0, 120)); return null; })
    ]);
    const value = {
      index: show ? parseMemory(show) : { parsed: false, files: [] },
      lifecycle: life ? parseLifecycle(life) : { parsed: false }
    };
    if (!errors.length) cache.set(key, { value: value, at: at });
    return { cached: false, at: at, index: value.index, lifecycle: value.lifecycle, errors: errors };
  }

  async function skills(wakerId) {
    const r = await cached('skills:' + wakerId, () => client.skillList(wakerId));
    const list = r.value;
    return {
      cached: r.cached,
      at: r.at,
      total: list.length,
      enabled: list.filter(s => s.enabled).length,
      mutable: list.filter(s => s.mutableByAgent).length,
      items: list.map(s => ({ id: s.id, name: s.name.slice(0, 60), enabled: s.enabled, source: s.source }))
    };
  }

  async function wakerDetail(wakerId) {
    const r = await cached('detail:' + wakerId, () => client.getWaker(wakerId));
    const raw = r.value || {};
    const w = (raw.waker && typeof raw.waker === 'object') ? raw.waker : {};
    return {
      cached: r.cached,
      at: r.at,
      observedAt: String(raw.observedAt || ''),
      scope: String(raw.scope || ''),
      notInspected: Array.isArray(raw.notInspected) ? raw.notInspected.slice(0, 12) : [],
      waker: {
        agentId: String(w.agentId || '').trim(),
        name: String(w.name || '').trim(),
        employeeType: String(w.employeeType || '').trim()
      },
      skillCount: Number(raw.skills && Array.isArray(raw.skills.data) && raw.skills.data.length) || 0
    };
  }

  async function overview(wakerId, o2) {
    const q = o2 || {};
    const id = String(wakerId || '').trim();
    if (!id) return { ok: false, code: 'no_waker', note: '未指定 wakerId' };
    const errors = [];
    const safe = async (fn, fallback) => { try { return await fn(); } catch (e) { errors.push(String(e && e.message || e).slice(0, 160)); return fallback; } };
    const [st, detail, chans, grps, autos, mem, sk] = await Promise.all([
      safe(() => client.status(), null),
      safe(() => wakerDetail(id), null),
      safe(() => channels(id), []),
      safe(() => groups(), []),
      safe(() => automations(id), []),
      safe(() => memory(id), null),
      safe(() => skills(id), null)
    ]);
    const notes = [];
    if (mem && mem.errors && mem.errors.length) errors.push.apply(errors, mem.errors);
    if (chans.length === 0) notes.push('QoderWake 里还没接入 IM 通道');
    if (grps.length === 0) notes.push('还没有群，仅观测本机 Waker 会话');
    if (st && !st.installed) notes.push('未安装 qoderwake');
    return {
      ok: errors.length === 0,
      wakerId: id,
      at: now(),
      status: st ? { installed: !!st.installed, running: !!st.running, version: st.version || '' } : null,
      waker: detail ? detail.waker : null,
      employeeType: detail ? detail.waker.employeeType : '',
      observedAt: detail ? detail.observedAt : '',
      counts: {
        channels: chans.length,
        groups: grps.length,
        automations: autos.length,
        skills: sk ? sk.total : (detail ? detail.skillCount : 0),
        memoryFiles: mem && mem.index ? (mem.index.files || []).length : 0
      },
      channels: chans,
      groups: grps.slice(0, 20),
      automations: autos.slice(0, 20),
      memory: mem ? { index: mem.index, lifecycle: mem.lifecycle } : null,
      skills: sk ? { total: sk.total, enabled: sk.enabled, mutable: sk.mutable } : null,
      notes: notes,
      errors: errors
    };
  }

  /* refresh：不传 key 清全部；只清与 wakerId/convId 相关的键。 */
  function refresh(prefix) {
    const p = String(prefix || '').trim();
    if (!p) { cache.clear(); return 0; }
    let n = 0;
    for (const k of Array.from(cache.keys())) {
      if (k.indexOf(p) > -1) { cache.delete(k); n++; }
    }
    return n;
  }

  function state() {
    return { ttlMs: ttlMs, keys: Array.from(cache.keys()), size: cache.size, at: now() };
  }

  return {
    overview,
    channels,
    groups,
    automations,
    messages,
    runs,
    memory,
    skills,
    wakerDetail,
    refresh,
    state
  };
}

module.exports = { create, parseMemory, parseLifecycle, DEF };
