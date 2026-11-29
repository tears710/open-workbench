'use strict';
/*
 * Open Workbench · /live 网关（数据面统一入口）
 *
 * handle(id, args) → HTTP 层直接落 {code, obj}；obj 统一包络：
 *   {ok, id, via: live|cache|stale|offline, at, ageMs, ttlMs, channel, data, note}
 * 降级链：新鲜缓存 → 上游 MCP（通道数组按序）→ 过期缓存（SWR 窗口内）→ 401/502。
 * 并发闸在缓存判新之后：新鲜命中不占令牌；同 key 并发合并一次上游调用。
 * /live 恒只读——写仍走 /sync-dry → /sync-confirm 两段式。
 */
const registryMod = require('./registry');
const cacheMod = require('./cache');
const gateMod = require('./gate');
const mcp = require('../mcp');
const mcpauth = require('./mcpauth');

function stable(v) {
  if (v == null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
}

function create(opts) {
  const o = opts || {};
  /* 数据面注册表 = 核心内置 + 已启用包声明（live[]）；包启停后 reload() 重建，无需重启桥 */
  const buildRegistry = () => {
    let extra = [];
    try { extra = require('../plugins').registry({}).live || []; } catch (e) { /* 插件目录不可读按空 */ }
    return registryMod.create(registryMod.defaults().concat(extra));
  };
  let registry = o.registry || buildRegistry();
  const cache = o.cache || cacheMod.create(o.cacheDir ? { dir: o.cacheDir } : {});
  const gate = o.gate || gateMod.create(o.gateOpts || {});
  const callTool = o.callTool || mcp.callTool;
  const getDef = o.getDef || ((name, cfg) => mcp.rawDef(name, cfg));
  const nowIso = () => new Date().toISOString();

  const env = (code, obj) => ({ code, obj: Object.assign({ id: obj.id }, obj, { at: nowIso() }) });

  /* 单通道执行：oauth 面 → 先取 Bearer 头；need_auth 直接终止整条链（同网关兜底通道意义不大） */
  async function execChannel(entry, ch, args, cfg, timeoutMs) {
    if (ch.type !== 'mcp') return { status: 'error', note: '通道类型暂不支持：' + ch.type };
    let headers = null;
    if (entry.auth === 'oauth') {
      const def = getDef(ch.server, cfg);
      if (!def || !def.url) return { status: 'unconfigured', note: ch.server + ' 未配置 url' };
      try { headers = await mcpauth.authHeaders(def.url); }
      catch (e) { return { status: 'unauthorized', note: String(e.message || e).slice(0, 160) }; }
    }
    /* paramKey：业务参数包进对象字段（如 okr-public 的 param），constArgs（toolKey）留在顶层 */
    const payload = ch.paramKey
      ? Object.assign({}, ch.constArgs || {}, { [ch.paramKey]: args })
      : Object.assign({}, ch.constArgs || {}, args);
    return callTool(ch.server, ch.tool, payload, { cfg, timeoutMs, headers });
  }

  async function handle(id, rawArgs, opts2) {
    const o2 = opts2 || {};
    const cfg = o2.cfg || o.cfg;
    const entry = registry.get(id);
    if (!entry) return env(404, { ok: false, via: 'offline', note: '未知数据面：' + String(id).slice(0, 60) });
    const c = registry.clean(id, rawArgs);
    if (!c.ok) return env(400, { ok: false, via: 'offline', id, note: c.note });
    const args = c.args;
    const ttl = entry.ttlMs || 60000;
    const swr = entry.swrMs || ttl * 6;
    const key = id + '|' + stable(args);
    const now = Date.now();

    const hit = cache.get(key);
    /* opts2.force（revalidate）：跳过新鲜缓存快捷返回，直打上游；令牌闸与 stale 兜底照常生效 */
    if (hit.hit && hit.fresh && !o2.force) {
      return env(200, { ok: true, id, via: 'cache', data: hit.entry.data, ageMs: now - hit.entry.at, ttlMs: ttl, note: hit.entry.note || undefined });
    }
    if (!gate.allow(id)) {
      if (hit.hit && now - hit.entry.at < swr) {
        return env(200, { ok: true, id, via: 'stale', data: hit.entry.data, ageMs: now - hit.entry.at, ttlMs: ttl, note: '超频限流，返回上次结果' });
      }
      return env(429, { ok: false, id, via: 'offline', note: '该数据面请求过于频繁，稍后再试' });
    }

    let r;
    try {
      r = await gate.singleflight(key, async () => {
        const notes = [];
        for (const ch of entry.channel) {
          const res = await execChannel(entry, ch, args, cfg, entry.budgetMs || 20000).catch(e => ({ status: 'error', note: String(e && e.message || e).slice(0, 160) }));
          if (res && res.status === 'ok') {
            const data = res.data != null ? res.data : { raw: res.text || '' };
            cache.set(key, data, ttl);
            return { ok: true, via: 'live', id, data, ttlMs: ttl, channel: 'mcp:' + ch.server + '/' + ch.tool, ms: res.ms };
          }
          notes.push(ch.server + '/' + ch.tool + ': ' + (res ? res.status + (res.note ? ' ' + res.note : '') : '无结果'));
          if (res && res.status === 'unauthorized') {
            return { ok: false, via: 'offline', id, code: 'need_auth', note: notes[notes.length - 1].slice(0, 300) };
          }
        }
        return { ok: false, via: 'offline', id, note: notes.join('；').slice(0, 300) };
      });
    } catch (e) {
      r = { ok: false, via: 'offline', id, note: String(e && e.message || e).slice(0, 200) };
    }

    if (r.ok) return env(200, Object.assign({ ageMs: 0 }, r));
    if (hit.hit && now - hit.entry.at < swr) {
      return env(200, { ok: true, id, via: 'stale', data: hit.entry.data, ageMs: now - hit.entry.at, ttlMs: ttl, note: '上游不可用，返回上次结果：' + (r.note || '').slice(0, 160) });
    }
    return env(r.code === 'need_auth' ? 401 : 502, r);
  }

  return {
    handle,
    schema: () => ({ ok: true, entries: registry.list() }),
    reload: () => { registry = buildRegistry(); return { ok: true, entries: registry.list() }; },
    cache
  };
}

module.exports = { create, stable };
