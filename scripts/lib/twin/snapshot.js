'use strict';
/*
 * Open Workbench · 分身脱敏快照（data/twins.js，页面离线只读）
 *
 * 只放元数据：名称、角色、状态、当前版本、在驻群数、挂载摘要（条目数 / 敏感级分布）。
 * 不含：问答与正文、挂载明细、群名、客户名、成员、凭据、QCA 资源 ID。
 * 文件在 data/ 白名单外（.gitignore: /data/* 且非 *.example），本机生成不入库。
 */
const fs = require('fs');
const path = require('path');
const store = require('./store');

function build() {
  const props = store.listProposals({ limit: 500 });
  const propCount = { pending: 0, approved: 0, rejected: 0 };
  props.forEach(p => { propCount[p.status] = (propCount[p.status] || 0) + 1; });
  const twins = store.listTwins().map(t => {
    const bindings = store.listBindings({ twinId: t.id }).filter(b => b.status !== 'left');
    const mounts = bindings.reduce((n, b) => n + store.listMounts(b.id).length, 0);
    const latest = store.getCapability(t.id, t.currentVersion || 'draft') || store.getCapability(t.id, 'draft');
    const sens = { L1: 0, L2: 0, L3: 0 };
    (latest ? latest.items : []).forEach(it => { sens[it.sensitivity] = (sens[it.sensitivity] || 0) + 1; });
    return {
      id: t.id, name: t.name, role: t.role, status: t.status,
      currentVersion: t.currentVersion || '', versionCount: t.versionCount,
      bindingCount: t.bindingCount, mountCount: mounts,
      capability: { itemCount: latest ? latest.items.length : 0, sensStats: sens },
      pendingProposals: props.filter(p => p.twinId === t.id && p.status === 'pending').length,
      updatedAt: new Date(t.updatedAt).toISOString()
    };
  });
  const groups = {};
  for (const b of store.listBindings()) {
    if (b.status === 'left') continue;
    groups[b.twinId] = (groups[b.twinId] || 0) + 1;
  }
  return {
    generatedAt: new Date().toISOString(),
    note: '脱敏元数据快照：不含问答正文、挂载明细、群名与凭据',
    twins: twins,
    groupCount: Object.keys(groups).reduce((n, k) => n + groups[k], 0),
    harness: { proposals: propCount }
  };
}

function write(root) {
  const doc = build();
  const fp = path.join(root || path.join(__dirname, '..', '..', '..'), 'data', 'twins.js');
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  fs.writeFileSync(fp, '// Open Workbench · 数字分身脱敏元数据快照（本机生成，不入库）\n'
    + 'window.__TWINS__ = ' + JSON.stringify(doc) + ';\n', { mode: 0o600 });
  return { file: fp, doc: doc };
}

module.exports = { build, write };
