'use strict';
/*
 * Open Workbench · /live 缓存层（内存 + data/live-cache/ 落盘暖启）
 *
 * 两层：进程内 Map（命中零 I/O）+ 落盘 JSON（桥重启后第一击不落空）。
 * 目录由调用方传（ROOT/data/live-cache，已 gitignore；与快照同级的个人数据口径）。
 * 条目只存 {at, ttl, data, note}——凭据永远不进缓存；写失败静默降级为纯内存。
 */
const fs = require('fs');
const path = require('path');

function readJson(fp) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; } }

function create(opts) {
  const o = opts || {};
  const dir = o.dir || null;
  const now = o.now || (() => Date.now());
  const mem = new Map();

  const fileFor = id => path.join(dir, encodeURIComponent(id) + '.json');
  function load(id) {
    const j = readJson(fileFor(id));
    return j && typeof j.at === 'number' && j.data !== undefined
      ? { at: j.at, ttl: j.ttl || 0, data: j.data, note: j.note || '' }
      : null;
  }
  function persist(fp, entry) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const tmp = fp + '.' + process.pid + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ at: entry.at, ttl: entry.ttl, data: entry.data, note: entry.note }), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, fp);
    } catch (e) { /* 落盘失败不阻塞响应 */ }
  }

  return {
    get(id) {
      const e = mem.get(id);
      if (e) return { hit: true, fresh: now() - e.at < e.ttl, entry: e };
      if (dir) {
        const e2 = load(id);
        if (e2) { mem.set(id, e2); return { hit: true, fresh: now() - e2.at < e2.ttl, entry: e2 }; }
      }
      return { hit: false, fresh: false, entry: null };
    },
    set(id, data, ttl, note) {
      const entry = { at: now(), ttl: Number(ttl) || 0, data, note: note || '' };
      mem.set(id, entry);
      if (dir) persist(fileFor(id), entry);
      return entry;
    },
    /* /freshness 用：内存 ∪ 落盘全量条目（内存优先），只出时间元数据不出 data */
    list() {
      const out = new Map();
      if (dir) {
        let names = [];
        try { names = fs.readdirSync(dir); } catch (e) { /* 目录不存在按空 */ }
        for (const name of names) {
          if (!/\.json$/.test(name) || /\.tmp$/.test(name)) continue;
          const j = readJson(path.join(dir, name));
          if (j && typeof j.at === 'number') out.set(decodeURIComponent(name.replace(/\.json$/, '')), j);
        }
      }
      mem.forEach((e, id) => out.set(id, e));
      const n = now();
      return Array.from(out.entries()).map(([id, e]) => ({ id, at: e.at, ttl: e.ttl || 0, ageMs: Math.max(0, n - e.at) }))
        .sort((a, b) => b.at - a.at);
    },
    clear() { mem.clear(); }
  };
}

module.exports = { create };
