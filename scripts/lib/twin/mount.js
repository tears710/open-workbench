'use strict';
/*
 * Open Workbench · 挂载（部署授权）与运行时取数
 *
 * 三层收窄：能力声明 ⊇ 部署授权 ⊇ 运行时上下文。
 *   build()   从能力声明里选子集 → 校验（policy.validateSelection）→ 生成挂载配置与 hash + 预览统计
 *   resolve() 运行时按绑定取数：绑定有效、挂载未撤销、有效期覆盖、目录项仍在版本包内
 * 撤销写 revoked_at，不依赖重新发布：下一次 resolve 就取不到。
 * 客户群与 L2/L3 物化的硬规则在 policy 层拦截，这里只做落库前的二次确认。
 */
const crypto = require('crypto');
const policy = require('./policy');

function sha(v, n) {
  return crypto.createHash('sha256').update(typeof v === 'string' ? v : JSON.stringify(v), 'utf8').digest('hex').slice(0, n || 16);
}
function mountHash(m) {
  return sha([m.itemId, m.mountMode, m.scope || {}].join('|'), 24);
}

function preview(d) {
  const o = d || {};
  const checked = policy.validateSelection({
    capability: o.capability, selection: o.selection, groupType: o.groupType
  });
  const stats = { L1: 0, L2: 0, L3: 0 };
  for (const m of checked.items) stats[m.item.sensitivity] = (stats[m.item.sensitivity] || 0) + 1;
  return {
    ok: checked.ok,
    errors: checked.errors,
    groupType: checked.groupType,
    items: checked.items.map(m => ({
      itemId: m.itemId, ref: m.item.ref, kind: m.item.kind, name: m.item.name,
      sensitivity: m.item.sensitivity, mountMode: m.mountMode, scope: m.scope
    })),
    sensStats: stats
  };
}

/* 挂载预览的字符量/条目数需要目录侧统计（catalog.measure）；传入则覆盖声明值 */
function build(d) {
  const o = d || {};
  const checked = policy.validateSelection({
    capability: o.capability, selection: o.selection, groupType: o.groupType
  });
  if (!checked.ok) return { ok: false, errors: checked.errors };
  const mounts = checked.items.map(m => ({
    itemId: m.itemId, mountMode: m.mountMode, scope: m.scope,
    effectiveFrom: m.effectiveFrom || (o.at || Date.now()),
    effectiveTo: m.effectiveTo || null,
    configHash: mountHash(m),
    item: m.item
  }));
  const sensStats = { L1: 0, L2: 0, L3: 0 };
  for (const m of mounts) sensStats[m.item.sensitivity] = (sensStats[m.item.sensitivity] || 0) + 1;
  let itemCount = mounts.length, charCount = mounts.reduce((n, m) => n + (Number(m.item.charCount) || 0), 0);
  if (o.catalog && typeof o.catalog.measure === 'function') {
    const measured = o.catalog.measure(mounts);
    itemCount = measured.itemCount;
    charCount = measured.charCount;
  }
  const configHash = sha(mounts.map(m => m.configHash).sort().join(','), 32);
  return { ok: true, mounts: mounts, configHash: configHash, stats: { itemCount: itemCount, charCount: charCount, sensStats: sensStats } };
}

/* 运行时解析：返回本次授权可用的目录项（带 mountMode 与 scope） */
function resolve(d) {
  const o = d || {};
  const binding = o.binding;
  const now = Number(o.now) || Date.now();
  if (!binding) return { ok: false, code: 'binding_missing', items: [] };
  if (binding.status !== 'active') return { ok: false, code: 'binding_inactive', items: [] };
  const cap = o.capability;
  if (!cap) return { ok: false, code: 'capability_missing', items: [] };
  const declared = new Map((cap.items || []).map(it => [it.id, it]));
  const items = [];
  for (const m of (o.mounts || [])) {
    if (!m || m.revokedAt) continue;
    if (m.effectiveFrom && Number(m.effectiveFrom) > now) continue;
    if (m.effectiveTo && Number(m.effectiveTo) <= now) continue;
    const item = declared.get(m.itemId);
    if (!item) continue; /* 版本包里已不存在的目录项不隐式放行 */
    if (binding.groupType === 'customer' && item.sensitivity === 'L3') continue;
    items.push({ itemId: m.itemId, mountMode: m.mountMode, scope: m.scope || {}, item: item });
  }
  return { ok: true, items: items, configHash: sha(items.map(m => mountHash(m)).sort().join(','), 32) };
}

module.exports = { preview, build, resolve, mountHash };
