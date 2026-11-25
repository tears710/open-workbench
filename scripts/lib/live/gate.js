'use strict';
/*
 * Open Workbench · /live 并发闸：同 key single-flight + 每数据面令牌桶
 *
 * 交互查询不走桥全局互斥 BUSY（那是 refresh / sync / login 这类长任务的）；
 * /live 只挡同类风暴：同 key 并发合并为一次上游调用，同数据面超频直接 429 口径拒绝。
 */
function create(opts) {
  const o = opts || {};
  const now = o.now || (() => Date.now());
  const capacity = Number(o.capacity) || 4;
  const refillPerSec = Number(o.refillPerSec) || 2;
  const inflight = new Map();
  const buckets = new Map();

  function singleflight(key, fn) {
    if (inflight.has(key)) return inflight.get(key);
    const p = Promise.resolve().then(fn).finally(() => { inflight.delete(key); });
    inflight.set(key, p);
    return p;
  }
  function allow(id) {
    const t = now();
    let b = buckets.get(id);
    if (!b) { b = { tokens: capacity, at: t }; buckets.set(id, b); }
    b.tokens = Math.min(capacity, b.tokens + ((t - b.at) / 1000) * refillPerSec);
    b.at = t;
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }
  return {
    singleflight,
    allow,
    get inflightCount() { return inflight.size; }
  };
}

module.exports = { create };
