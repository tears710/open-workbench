'use strict';
/*
 * Open Workbench · 数字分身预设（角色模板 + 本机目录默认项）
 *
 * 目标：把五步向导里需要人肉填写/勾选的内容提前算好——
 *   名称、简介、语气、升级规则、运行配置来自角色模板；
 *   可挂载目录从本机快照（案例 / 本体）自动发现并给出条目数。
 * 目录只声明引用，不复制数据；分级仍是 L1 案例、L2 事实，L3 需 owner 显式开启。
 * 预设不改变任何硬规则：入驻仍是内部群 + 仅 @ + 草稿放行。
 */
const ROLES = {
  presales: {
    label: '售前方案',
    defaultName: '售前方案助理',
    intro: '群里被 @ 时，按本机方案案例与客户档案给结论先行的建议；不报价、不承诺交付。',
    tone: '务实、结论先行，先给可落地步骤',
    escalation: '无引用或不确定时明确说明不知道，并 @ 值班人；报价 / 合同 / POC 类问题一律转人工。',
    mounts: [
      { kind: 'case', ref: 'case:all', name: '全部案例', sensitivity: 'L1' },
      { kind: 'fact', ref: 'fact:customer:*', name: '客户档案', sensitivity: 'L2' },
      { kind: 'tool', ref: 'case.search', name: '案例检索（只读）', sensitivity: 'L1' },
      { kind: 'tool', ref: 'fact.customer', name: '客户事实卡（只读）', sensitivity: 'L1' }
    ]
  },
  delivery: {
    label: '交付支持',
    defaultName: '交付支持助理',
    intro: '群里被 @ 时，按实践分享、技术沙龙与在途项目给出可复现的操作步骤；不承诺工期与验收时间。',
    tone: '按步骤、可复现，先给检查项再给原因',
    escalation: '超出挂载材料范围或涉及变更窗口时转人工，并 @ 值班人；工期 / 验收 / 合同类问题不直接回答。',
    mounts: [
      { kind: 'case', ref: 'case:type:实践分享', name: '实践分享案例', sensitivity: 'L1' },
      { kind: 'case', ref: 'case:type:技术沙龙', name: '技术沙龙案例', sensitivity: 'L1' },
      { kind: 'fact', ref: 'fact:opportunity:*', name: '在途项目', sensitivity: 'L2' },
      { kind: 'tool', ref: 'case.search', name: '案例检索（只读）', sensitivity: 'L1' }
    ]
  },
  product: {
    label: '产品答疑',
    defaultName: '产品答疑助理',
    intro: '群里被 @ 时，按本机产品材料与案例回答能力边界、接入方式与限制；不报价、不承诺可用性。',
    tone: '先结论后依据，讲清适用边界',
    escalation: '没有引用或问题超出材料时明确说不知道，并 @ 值班人；报价 / SLA / 试用环境类问题转人工。',
    mounts: [
      { kind: 'case', ref: 'case:all', name: '全部案例', sensitivity: 'L1' },
      { kind: 'fact', ref: 'fact:customer:*', name: '客户档案', sensitivity: 'L2' },
      { kind: 'tool', ref: 'case.search', name: '案例检索（只读）', sensitivity: 'L1' },
      { kind: 'tool', ref: 'fact.customer', name: '客户事实卡（只读）', sensitivity: 'L1' }
    ]
  },
  success: {
    label: '客户成功',
    defaultName: '客户成功助理',
    intro: '群里被 @ 时，按客户档案与在办任务同步进展与待办；不承诺结果、不替人拍板。',
    tone: '口语化、简短，先同步现状再给下一步',
    escalation: '涉及商务、投诉或需要拍板的事项立即转人工并 @ 值班人。',
    mounts: [
      { kind: 'fact', ref: 'fact:customer:*', name: '客户档案', sensitivity: 'L2' },
      { kind: 'fact', ref: 'fact:task:*', name: '在办任务', sensitivity: 'L2' },
      { kind: 'tool', ref: 'fact.customer', name: '客户事实卡（只读）', sensitivity: 'L1' }
    ]
  }
};

const GRADES = ['L1', 'L2', 'L3'];

function roleKeys() { return Object.keys(ROLES); }
function get(role) { return ROLES[String(role || '')] || null; }

function runtimeDefaults() {
  return {
    model: String(process.env.OW_TWIN_MODEL || '').trim() || 'auto',
    maxTurns: 6, timeoutMs: 20000, concurrency: 1,
    dailyTokenCap: Number(process.env.OW_TWIN_DAILY_TOKENS) || 50000, node: 'local'
  };
}
function behaviorOf(role) {
  const p = get(role);
  return {
    tone: p ? p.tone : '专业', language: 'zh', maxChars: 600, citeRequired: true,
    prohibited: ['quote', 'commit', 'poc'],
    escalation: p ? p.escalation : '不确定时转人工'
  };
}
function itemsOf(role, catalog) {
  const p = get(role);
  if (!p) return [];
  return p.mounts.map(function (m) {
    let count = null;
    if (m.kind !== 'tool' && m.kind !== 'kb' && catalog && typeof catalog.entriesFor === 'function') {
      try { count = catalog.entriesFor({ kind: m.kind, ref: m.ref, sensitivity: m.sensitivity, scope: {} }).length; } catch (e) { count = null; }
    }
    return { kind: m.kind, ref: m.ref, name: m.name, sensitivity: m.sensitivity, scope: {}, count: count };
  });
}
/* 能力声明：分级上限取目录项最高级（预设不含 L3，永远是 L2 以下） */
function capabilityOf(role, catalog) {
  const items = itemsOf(role, catalog).map(function (it) {
    return { kind: it.kind, ref: it.ref, name: it.name, sensitivity: it.sensitivity, scope: {} };
  });
  let top = 'L1';
  items.forEach(function (it) { if (GRADES.indexOf(it.sensitivity) > GRADES.indexOf(top)) top = it.sensitivity; });
  return { gradeCap: top === 'L3' ? 'L2' : top, allowL3: false, items: items };
}
function toolsOf(role) {
  return itemsOf(role).filter(function (it) { return it.kind === 'tool'; }).map(function (it) { return it.ref; });
}
function list(catalog) {
  return roleKeys().map(function (role) {
    const p = ROLES[role];
    const items = itemsOf(role, catalog);
    const stats = { L1: 0, L2: 0, L3: 0, entries: 0 };
    items.forEach(function (it) {
      stats[it.sensitivity] = (stats[it.sensitivity] || 0) + 1;
      if (it.count) stats.entries += it.count;
    });
    return {
      role: role, label: p.label, defaultName: p.defaultName, intro: p.intro,
      tone: p.tone, escalation: p.escalation, items: items, stats: stats
    };
  });
}
/* 名称冲突时自动加序号：同一角色建多个分身不需要人工改名 */
function uniqueName(base, taken) {
  const used = new Set((taken || []).map(function (n) { return String(n).toLowerCase(); }));
  const name = String(base || '').trim().slice(0, 60) || '数字分身';
  if (!used.has(name.toLowerCase())) return name;
  for (let i = 2; i < 100; i++) {
    const suffix = '（' + i + '）';
    const next = name.slice(0, 60 - suffix.length) + suffix;
    if (!used.has(next.toLowerCase())) return next;
  }
  return (name.slice(0, 54) + '-' + Date.now().toString(36)).slice(0, 60);
}

module.exports = { ROLES, roleKeys, get, runtimeDefaults, behaviorOf, itemsOf, capabilityOf, toolsOf, list, uniqueName };
